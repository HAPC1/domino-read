import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Cloud } from 'lucide-react';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { DynamicIslandDock } from './components/DynamicIslandDock';
import { MysticGlyphIcon } from './components/MysticGlyphs';
import {
  ensureSeedData,
  getOrCreateTodaySnapshot,
  isAlreadySeededFast,
} from './db/boot';
import { db, subscribeLocalMutations } from './db/schema';
import { cloud, CloudError, deviceName } from './lib/domino-cloud';
import { playDominoClack } from './services/sound';
import {
  broadcastTabEvent,
  ensurePersistentStorage,
  formatBytesCompact,
  getStorageQuotaInfo,
  recordDiagnostic,
  subscribeTabEvents,
  withCloudSyncLock,
} from './services/storageGuard';
import { CLOUD_LAST_SYNC_KEY, useAppStore } from './store/useAppStore';
import {
  loadBookshelf3DCarousel,
  loadBookshelfView,
  loadCardsView,
  loadDominoView,
  loadPaperBookAIView,
  loadReaderView,
  loadSettingsView,
  preloadTab,
} from './utils/tabPrefetch';

const CloudLoginModal = lazy(() =>
  import('./components/CloudLoginModal').then((m) => ({
    default: m.CloudLoginModal,
  })),
);
const ModeOnboardingModal = lazy(() =>
  import('./components/ModeOnboardingModal').then((m) => ({
    default: m.ModeOnboardingModal,
  })),
);
const AdminView = lazy(() =>
  import('./features/admin/AdminView').then((m) => ({
    default: m.AdminView,
  })),
);
const BookshelfView = lazy(() =>
  loadBookshelfView().then((m) => ({ default: m.BookshelfView })),
);
const ReaderView = lazy(() =>
  loadReaderView().then((m) => ({ default: m.ReaderView })),
);
const PaperBookAIView = lazy(() =>
  loadPaperBookAIView().then((m) => ({ default: m.PaperBookAIView })),
);
const DominoView = lazy(() =>
  loadDominoView().then((m) => ({ default: m.DominoView })),
);
const CardsView = lazy(() =>
  loadCardsView().then((m) => ({ default: m.CardsView })),
);
const SettingsView = lazy(() =>
  loadSettingsView().then((m) => ({ default: m.SettingsView })),
);

export default function App() {
  const {
    tab,
    setTab,
    darkMode,
    aiConfig,
    immersiveReader,
    toastMessage,
    cloudLoggedIn,
    cloudMeta,
    cloudHasConflict,
    usageMode,
    localBannerDismissed,
    setUsageMode,
    dismissLocalBanner,
  } = useAppStore();
  const isImmersive = tab === 'reader' && immersiveReader;
  const isFullViewportSpace =
    tab === 'bookshelf' ||
    tab === 'reader' ||
    tab === 'paper_ai' ||
    tab === 'domino' ||
    tab === 'cards';
  const [todayWords, setTodayWords] = useState(0);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [showGateway, setShowGateway] = useState(true);
  const [showCloudModal, setShowCloudModal] = useState(false);
  const [threePreloaded, setThreePreloaded] = useState(false);
  const bgSyncRunningRef = useRef(false);

  const runForegroundCloudSync = useCallback(async (forceCheck = false) => {
    if (!cloud.loggedIn || bgSyncRunningRef.current) return;
    const store = useAppStore.getState();
    let lastSyncAt = 0;
    try {
      lastSyncAt = Number(localStorage.getItem(CLOUD_LAST_SYNC_KEY) ?? '0') || 0;
    } catch {
      lastSyncAt = 0;
    }
    const elapsedMs = Date.now() - lastSyncAt;
    if (!forceCheck && !store.cloudPending && elapsedMs <= 5 * 60 * 1000) {
      return;
    }

    bgSyncRunningRef.current = true;
    try {
      await withCloudSyncLock(async () => {
        try {
          const caps = await cloud.capabilities();
          useAppStore.getState().setCapabilities(caps);
        } catch (err) {
          if (err instanceof CloudError && err.code === 'ACCOUNT_DISABLED') {
            cloud.logout();
            useAppStore.getState().resetCloudState();
            useAppStore.getState().showToast('账号已被停用，请联系管理员');
            return;
          }
        }
        const remote = await cloud.status();
        useAppStore.getState().setCloudMeta(remote);

        if (remote.cloud_rev !== cloud.syncedRev) {
          const [bookCount, puzzleCount, planCount] = await Promise.all([
            db.books.count(),
            db.puzzles.count(),
            db.readingPlans.count(),
          ]);
          const localEmpty = bookCount === 0 && puzzleCount === 0 && planCount === 0;
          const hasLocalChanges = useAppStore.getState().cloudPending && !localEmpty;

          const {
            downloadAndApplyCloudSnapshot,
            hydrateCloudBooksAfterPull,
            mergeCloudAndLocalAndUpload,
          } = await import('./services/cloudSync');

          if (!hasLocalChanges && remote.cloud_rev > 0) {
            // 另一台设备更新了云端，本机无未同步改动 → 自动静默拉取最新云端数据
            const pulled = await downloadAndApplyCloudSnapshot();
            if (pulled) {
              useAppStore.getState().markCloudSynced(pulled);
              void hydrateCloudBooksAfterPull().catch(() => undefined);
              broadcastTabEvent('cloud_synced', { cloudRev: pulled.cloud_rev, pulled: true });
              useAppStore.getState().showToast('已自动同步云端最新数据');
            }
            return;
          }

          if (hasLocalChanges && remote.cloud_rev > 0) {
            // 双方都有改动 → 自动双向智能合并并上传
            const merged = await mergeCloudAndLocalAndUpload();
            if (merged) {
              useAppStore.getState().markCloudSynced({
                cloud_rev: merged.cloudRev,
                device_name: deviceName(),
                updated_at: merged.updatedAt,
                summary: merged.summary,
              });
              void hydrateCloudBooksAfterPull().catch(() => undefined);
              broadcastTabEvent('cloud_synced', { cloudRev: merged.cloudRev });
              useAppStore.getState().showToast('已自动合并跨设备数据');
            }
            return;
          }

          useAppStore.getState().setCloudHasConflict(true);
          return;
        }

        // Only upload in background when local mutations actually marked state dirty;
        // prevents freshly opened/re-seeded devices from overwriting newer cloud snapshots.
        if (!useAppStore.getState().cloudPending) {
          return;
        }

        // Extra safety guard against silent cloud wipe after browser IndexedDB eviction
        if (cloud.syncedRev > 0) {
          const [bookCount, puzzleCount, planCount] = await Promise.all([
            db.books.count(),
            db.puzzles.count(),
            db.readingPlans.count(),
          ]);
          if (bookCount === 0 && puzzleCount === 0 && planCount === 0) {
            useAppStore.getState().setCloudHasConflict(true);
            return;
          }
        }

        const { syncPendingBookContents, buildPreparedCloudSnapshot } = await import(
          './services/cloudSync'
        );
        await syncPendingBookContents();
        const prepared = await buildPreparedCloudSnapshot();
        if (prepared.overBudget) return;

        const res = await cloud.upload({
          payload: prepared.payload,
          summary: prepared.summary,
          expectedRev: cloud.syncedRev,
        });
        useAppStore.getState().markCloudSynced({
          cloud_rev: res.cloud_rev,
          device_name: deviceName(),
          updated_at: res.updated_at,
          summary: prepared.summary,
        });
        broadcastTabEvent('cloud_synced', { cloudRev: res.cloud_rev });
      });
    } catch (err) {
      if (err instanceof CloudError && err.code === 'CONFLICT_REV') {
        if (err.cloud) useAppStore.getState().setCloudMeta(err.cloud);
        useAppStore.getState().setCloudHasConflict(true);
      } else if (err instanceof CloudError && err.status === 401) {
        useAppStore.getState().resetCloudState();
      } else {
        recordDiagnostic(
          'warn',
          'cloud.bgSync',
          err instanceof Error ? err.message : 'Background sync deferred',
        );
        useAppStore.getState().setCloudPending(true);
      }
    } finally {
      bgSyncRunningRef.current = false;
    }
  }, []);

  useEffect(() => {
    let debounceTimer: number | null = null;
    const unsubscribeMutations = subscribeLocalMutations(() => {
      if (cloud.loggedIn) {
        useAppStore.getState().setCloudPending(true);
        if (debounceTimer !== null) {
          window.clearTimeout(debounceTimer);
        }
        debounceTimer = window.setTimeout(() => {
          debounceTimer = null;
          void runForegroundCloudSync(true);
        }, 1500);
      }
      broadcastTabEvent('data_changed');
    });
    return () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      unsubscribeMutations();
    };
  }, [runForegroundCloudSync]);

  useEffect(() => {
    if (ready && cloudLoggedIn && cloud.loggedIn) {
      void runForegroundCloudSync(true);
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runForegroundCloudSync(true);
      }
    };
    const onOnline = () => {
      void runForegroundCloudSync(true);
    };
    const unsubscribeTabs = subscribeTabEvents((ev) => {
      if (ev.pulled) {
        // Another tab performed a full cloud restore or replace-mode backup import;
        // reload so stale React state in this tab can never overwrite fresh IndexedDB data.
        window.location.reload();
        return;
      }
      if (ev.type === 'data_changed') {
        void getOrCreateTodaySnapshot()
          .then((snap) => setTodayWords(snap.readingWords))
          .catch(() => undefined);
        return;
      }
      if (ev.type === 'cloud_synced' && cloud.loggedIn) {
        void cloud
          .status()
          .then((meta) => {
            useAppStore.getState().setCloudMeta(meta);
            useAppStore.getState().setCloudHasConflict(meta.cloud_rev !== cloud.syncedRev);
          })
          .catch(() => {
            // ignore offline tab broadcast refresh
          });
      }
    });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      unsubscribeTabs();
    };
  }, [ready, cloudLoggedIn, runForegroundCloudSync]);

  // v1.8.1：SSE 实时同步 —— 其他设备上传新快照后 1~2 秒内自动拉取/合并
  useEffect(() => {
    if (!ready || !cloudLoggedIn || !cloud.loggedIn) return;
    const controller = new AbortController();
    let stopped = false;

    const onCloudEvent = (ev: { type?: string; cloud_rev?: number }) => {
      if (ev.type !== 'hello' && ev.type !== 'cloud_rev') return;
      if (typeof ev.cloud_rev !== 'number') return;
      if (ev.cloud_rev === cloud.syncedRev) return;
      void runForegroundCloudSync(true);
    };

    const run = async () => {
      let attempt = 0;
      while (!stopped && !controller.signal.aborted) {
        const attemptController = new AbortController();
        const onAbort = () => attemptController.abort();
        controller.signal.addEventListener('abort', onAbort, { once: true });
        try {
          await cloud.subscribeCloudEvents({
            signal: attemptController.signal,
            onEvent: (ev) => {
              attempt = 0; // 收到事件说明连接正常，重置重连退避
              useAppStore.getState().setRealtimeConnected(true);
              onCloudEvent(ev);
            },
          });
        } catch (err) {
          if (stopped || controller.signal.aborted) break;
          if (err instanceof CloudError && err.status === 401) {
            cloud.logout();
            useAppStore.getState().resetCloudState();
            break;
          }
          // 网络断开/超时：走下方退避重连
        } finally {
          controller.signal.removeEventListener('abort', onAbort);
          useAppStore.getState().setRealtimeConnected(false);
        }
        if (stopped || controller.signal.aborted) break;
        attempt += 1;
        const delay =
          Math.min(30000, 1000 * Math.pow(2, Math.min(attempt, 5))) +
          Math.floor(Math.random() * 400);
        await new Promise((r) => window.setTimeout(r, delay));
      }
    };
    void run();

    return () => {
      stopped = true;
      controller.abort();
    };
  }, [ready, cloudLoggedIn, runForegroundCloudSync]);

  const refreshTodayWords = useCallback(async () => {
    const snap = await getOrCreateTodaySnapshot();
    setTodayWords((prev) => (prev === snap.readingWords ? prev : snap.readingWords));
  }, []);

  const triggerThreePreload = useCallback(() => {
    void Promise.all([loadBookshelfView(), loadBookshelf3DCarousel()])
      .then(() => setThreePreloaded(true))
      .catch(() => setThreePreloaded(true));
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', darkMode ? '#151311' : '#f3f0ea');
    }
  }, [darkMode]);

  useEffect(() => {
    void (async () => {
      try {
        // Returning users run seed verification & today snapshot read in parallel
        if (isAlreadySeededFast()) {
          await Promise.all([ensureSeedData(), refreshTodayWords()]);
        } else {
          await ensureSeedData();
          await refreshTodayWords();
        }
        // Request persistent storage & check browser quota safely in background
        void ensurePersistentStorage();
        void getStorageQuotaInfo().then((quota) => {
          if (quota.nearLimit) {
            useAppStore
              .getState()
              .showToast(
                `本地存储已使用 ${Math.round(quota.ratio * 100)}%（${formatBytesCompact(quota.usageBytes)}），建议前往设置导出备份`,
              );
          }
        });
      } catch (err) {
        recordDiagnostic(
          'error',
          'db.init',
          err instanceof Error ? err.message : 'IndexedDB initialization failed',
        );
        setInitError(
          err instanceof Error
            ? err.message
            : '本地数据库初始化失败（请检查浏览器存储权限或退出无痕模式）',
        );
      } finally {
        setReady(true);
      }
    })();

    // Defer 535 kB Three.js chunk preload until browser is idle (or user hovers the 3D Bookshelf card)
    const idleApi = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let timerId: number | null = null;
    if (typeof idleApi.requestIdleCallback === 'function') {
      idleId = idleApi.requestIdleCallback(() => triggerThreePreload(), { timeout: 1400 });
    } else {
      timerId = window.setTimeout(() => triggerThreePreload(), 650);
    }
    return () => {
      if (idleId !== null && typeof idleApi.cancelIdleCallback === 'function') {
        idleApi.cancelIdleCallback(idleId);
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [refreshTodayWords, triggerThreePreload]);

  const goal = aiConfig.dailyGoal || 1500;

  const handleGatewaySpotlight = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'touch') return;
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`);
    e.currentTarget.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`);
  };

  if (showGateway) {
    return (
      <div
        className="relative min-h-dvh w-full flex flex-col items-center justify-center p-5 sm:p-10 select-none overflow-hidden transition-colors duration-300"
        style={{
          paddingTop: 'max(var(--safe-top), 24px)',
          paddingBottom: 'max(var(--safe-bottom), 24px)',
        }}
      >
        {/* Quiet Naoshima Nordic Natural Window Sunlight */}
        <div className="gallery-window-light" aria-hidden="true" />

        {/* Pale Nordic Skylight Ambient Wash (pure radial gradient, zero GPU blur-3xl) */}
        <div
          className="pointer-events-none absolute top-[10%] left-1/2 -translate-x-1/2 w-[700px] h-[360px] rounded-full z-0 opacity-85"
          style={{
            background:
              'radial-gradient(circle, rgba(255, 253, 248, 0.72) 0%, var(--tint-matcha-soft) 45%, transparent 74%)',
          }}
        />

        <div className="relative z-10 w-full max-w-[650px] space-y-9 sm:space-y-10 text-center">
          {/* Bold Minimalist Monolith Totem & Aesop Nordic Wordmark */}
          <div className="space-y-4 view-stage-enter">
            {/* Sculptural Heavy Minimalist Monolith Brand Sigil */}
            <div className="inline-flex flex-col items-center gap-3">
              <div
                className="w-14 h-14 rounded-[18px] flex items-center justify-center border"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text)',
                  boxShadow:
                    '0 12px 28px -12px rgba(34, 30, 26, 0.16), inset 0 1px 0 rgba(255, 254, 250, 0.9)',
                }}
              >
                <MysticGlyphIcon kind="monolith" size={32} />
              </div>
            </div>

            <div className="space-y-2.5">
              <h1 className="font-editorial letterpress-ink text-3xl sm:text-[42px] leading-none font-normal tracking-[0.04em]">
                DominoRead
              </h1>
              <div className="flex items-center justify-center gap-3.5 pt-0.5">
                <span
                  className="text-[11px] opacity-40"
                  aria-hidden="true"
                >
                  ◐
                </span>
                <p
                  className="text-xs sm:text-[13px] tracking-[0.14em]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  选择此刻的阅读方式
                </p>
                <span
                  className="text-[11px] opacity-40"
                  aria-hidden="true"
                >
                  ✦
                </span>
              </div>
            </div>
          </div>

          {/* Dual Gateway Cards: Pale Nordic Stone Trays × Bold Mystical Symbols */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5 text-left">
            <div className="bezel-tray rounded-[30px] spring-enter">
              <button
                type="button"
                onPointerEnter={triggerThreePreload}
                onFocus={triggerThreePreload}
                onTouchStart={triggerThreePreload}
                onPointerMove={handleGatewaySpotlight}
                onClick={() => {
                  playDominoClack(2);
                  setTab('bookshelf');
                  setShowGateway(false);
                }}
                className="bezel-core spotlight-card group w-full rounded-[24px] p-6 sm:p-7 flex flex-col justify-between min-h-[222px] text-left relative"
              >
                <div className="relative z-[3] flex items-start justify-between gap-3">
                  {/* Bold Architectural Portal Glyph */}
                  <div
                    className="w-12 h-12 rounded-[15px] flex items-center justify-center transition-transform duration-300 group-hover:scale-105"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-ink)',
                      boxShadow: '0 10px 22px -10px rgba(34, 41, 36, 0.5)',
                    }}
                  >
                    <MysticGlyphIcon kind="portal" size={26} />
                  </div>

                  <div className="flex flex-col items-end gap-1.5">
                    <span
                      className="font-editorial text-xs tracking-[0.18em]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      I
                    </span>
                    <span
                      className="text-[10px] font-mono px-2.5 py-0.5 rounded-full inline-flex items-center gap-1.5 border"
                      style={{
                        backgroundColor: threePreloaded
                          ? 'var(--tint-matcha-soft)'
                          : 'var(--surface-2)',
                        borderColor: 'var(--border)',
                        color: threePreloaded
                          ? 'var(--tint-matcha-ink)'
                          : 'var(--text-muted)',
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          backgroundColor: threePreloaded
                            ? 'var(--tint-matcha)'
                            : 'var(--tint-butter)',
                        }}
                      />
                      {threePreloaded ? '3D 已就绪' : '铺陈中…'}
                    </span>
                  </div>
                </div>

                {/* Quiet Nordic Hairline Rule */}
                <div
                  className="relative z-[3] w-full h-px my-4"
                  style={{ backgroundColor: 'var(--border)' }}
                />

                <div className="relative z-[3] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-editorial letterpress-ink text-[20px] font-semibold tracking-[0.02em]">
                      进入 3D 书廊
                    </span>
                    <span
                      className="w-8 h-8 rounded-full flex items-center justify-center border transition-all duration-300 group-hover:translate-x-1"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <ArrowRight className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                    </span>
                  </div>
                  <p className="text-xs leading-[1.72]" style={{ color: 'var(--text-muted)' }}>
                    沉浸式双页电子书精读、划词覆对页伴读与终章拼图
                  </p>
                </div>
              </button>
            </div>

            <div
              className="bezel-tray rounded-[30px] spring-enter"
              style={{ animationDelay: '70ms' }}
            >
              <button
                type="button"
                onPointerEnter={() => preloadTab('paper_ai')}
                onFocus={() => preloadTab('paper_ai')}
                onTouchStart={() => preloadTab('paper_ai')}
                onPointerMove={handleGatewaySpotlight}
                onClick={() => {
                  playDominoClack(4);
                  setTab('paper_ai');
                  setShowGateway(false);
                }}
                className="bezel-core spotlight-card group w-full rounded-[24px] p-6 sm:p-7 flex flex-col justify-between min-h-[222px] text-left relative"
              >
                <div className="relative z-[3] flex items-start justify-between gap-3">
                  {/* Bold Celestial Oracle Star Glyph */}
                  <div
                    className="w-12 h-12 rounded-[15px] flex items-center justify-center transition-transform duration-300 group-hover:scale-105"
                    style={{
                      backgroundColor: '#96613d',
                      color: '#faf6ef',
                      boxShadow: '0 10px 22px -10px rgba(150, 97, 61, 0.45)',
                    }}
                  >
                    <MysticGlyphIcon kind="oracle" size={26} />
                  </div>

                  <div className="flex flex-col items-end gap-1.5">
                    <span
                      className="font-editorial text-xs tracking-[0.18em]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      II
                    </span>
                    <span
                      className="text-[10px] font-mono px-2.5 py-0.5 rounded-full border"
                      style={{
                        backgroundColor: 'var(--tint-butter-soft)',
                        borderColor: 'var(--border)',
                        color: 'var(--tint-butter-ink)',
                      }}
                    >
                      免导电子书
                    </span>
                  </div>
                </div>

                {/* Quiet Nordic Hairline Rule */}
                <div
                  className="relative z-[3] w-full h-px my-4"
                  style={{ backgroundColor: 'var(--border)' }}
                />

                <div className="relative z-[3] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-editorial letterpress-ink text-[20px] font-semibold tracking-[0.02em]">
                      实体书 · 直接问 AI
                    </span>
                    <span
                      className="w-8 h-8 rounded-full flex items-center justify-center border transition-all duration-300 group-hover:translate-x-1"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--border)',
                      }}
                    >
                      <ArrowRight className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                    </span>
                  </div>
                  <p className="text-xs leading-[1.72]" style={{ color: 'var(--text-muted)' }}>
                    边读纸质书边联网问答，一键存为思考拼图并点亮今日多米诺
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* Direct Cloud Sync Entry & Quiet Mystic Symbol Cadence */}
          <div
            className="flex flex-col items-center justify-center gap-4 pt-1 spring-enter"
            style={{ animationDelay: '130ms' }}
          >
            <button
              type="button"
              onClick={() => setShowCloudModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition-all hover:opacity-90 active:scale-[0.98]"
              style={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--border-strong)',
                color: cloudLoggedIn ? 'var(--tint-matcha-ink)' : 'var(--text)',
                boxShadow:
                  '0 8px 22px -12px rgba(34, 30, 26, 0.2), inset 0 1px 0 rgba(255, 254, 250, 0.85)',
              }}
            >
              {cloudLoggedIn ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--tint-sky-ink)' }} />
              )}
              <span>
                {cloudLoggedIn
                  ? `云存档已连接${cloudMeta?.updated_at ? ` · ${new Date(cloudMeta.updated_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} 已同步` : ''}`
                  : '云存档登录 · 多设备同步'}
              </span>
              {cloudHasConflict && (
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: 'var(--tint-coral)' }}
                  title="云端与本地版本不一致"
                />
              )}
            </button>

            <div
              className="inline-flex items-center gap-5 opacity-30"
              style={{ color: 'var(--text)' }}
              aria-hidden="true"
            >
              <MysticGlyphIcon kind="eclipse" size={14} />
              <MysticGlyphIcon kind="cairn" size={14} />
              <MysticGlyphIcon kind="solstice" size={14} />
            </div>
          </div>
        </div>

        {showCloudModal && (
          <Suspense fallback={null}>
            <CloudLoginModal
              open={showCloudModal}
              onClose={() => setShowCloudModal(false)}
              onGoToSettings={() => {
                setTab('settings');
                setShowGateway(false);
              }}
            />
          </Suspense>
        )}

        {ready && usageMode === 'unset' && !cloudLoggedIn && (
          <Suspense fallback={null}>
            <ModeOnboardingModal
              open
              onSelectLocal={() => {
                setUsageMode('local');
              }}
              onSelectCloud={() => {
                setUsageMode('cloud');
                setShowCloudModal(true);
              }}
            />
          </Suspense>
        )}

        {toastMessage && (
          <div
            className="fixed top-6 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-full text-xs font-medium backdrop-blur-xl"
            style={{
              marginTop: 'var(--safe-top)',
              backgroundColor: 'color-mix(in srgb, var(--text) 92%, transparent)',
              color: 'var(--surface)',
              boxShadow: '0 8px 24px -6px rgba(24, 24, 27, 0.25)',
            }}
          >
            {toastMessage}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-dvh w-full flex flex-col relative overflow-x-clip">
      <main
        className={
          isFullViewportSpace
            ? 'w-full h-dvh overflow-hidden'
            : isImmersive
              ? 'flex-1 w-full max-w-4xl mx-auto px-2 sm:px-6 py-2 sm:py-4 pb-6'
              : 'flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 pt-6 pb-24'
        }
        style={
          !isFullViewportSpace
            ? { paddingTop: 'max(var(--safe-top), 20px)' }
            : undefined
        }
      >
        {initError ? (
          <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-4">
            <p className="text-sm font-semibold">本地存储暂不可用</p>
            <p className="text-xs max-w-sm" style={{ color: 'var(--text-muted)' }}>
              {initError}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-primary px-5 py-2 rounded-full text-xs font-medium"
            >
              重新加载
            </button>
          </div>
        ) : (
          <AppErrorBoundary
            key={tab}
            scope={
              tab === 'bookshelf'
                ? '3D 书廊'
                : tab === 'reader'
                  ? '电子书阅读器'
                  : tab === 'paper_ai'
                    ? '实体书伴读'
                    : tab === 'domino'
                      ? '多米诺计划'
                      : tab === 'cards'
                        ? '灵感画布与思考卡片'
                        : tab === 'admin'
                          ? '管理后台'
                          : '设置与备份'
            }
            onGoHome={tab !== 'bookshelf' ? () => setTab('bookshelf') : undefined}
          >
            <Suspense
              fallback={
                <div className="w-full h-[65dvh] flex items-center justify-center">
                  <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full panel-subtle text-xs font-medium opacity-75">
                    <span
                      className="w-2 h-2 rounded-full animate-pulse"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                    <span>展厅加载中…</span>
                  </div>
                </div>
              }
            >
              <div
                key={tab}
                className={
                  isFullViewportSpace ? 'w-full h-full view-stage-enter' : 'w-full view-stage-enter'
                }
              >
                {ready && tab === 'bookshelf' && <BookshelfView />}
                {ready && tab === 'reader' && (
                  <ReaderView onWordsUpdated={refreshTodayWords} />
                )}
                {ready && tab === 'paper_ai' && (
                  <PaperBookAIView onWordsUpdated={refreshTodayWords} />
                )}
                {ready && tab === 'domino' && <DominoView />}
                {ready && tab === 'cards' && <CardsView />}
                {ready && tab === 'settings' && (
                  <SettingsView
                    onDataChanged={refreshTodayWords}
                    onOpenCloudLogin={() => setShowCloudModal(true)}
                  />
                )}
                {ready && tab === 'admin' && <AdminView />}
              </div>
            </Suspense>
          </AppErrorBoundary>
        )}
      </main>

      <DynamicIslandDock
        todayWords={todayWords}
        dailyGoal={goal}
        hidden={isImmersive || tab === 'reader'}
      />

      {ready && usageMode === 'local' && !cloudLoggedIn && !localBannerDismissed && tab !== 'reader' && (
        <div
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] px-3.5 py-2 rounded-full text-[11px] flex items-center gap-2.5 shadow-lg backdrop-blur-md"
          style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--line-subtle)',
            color: 'var(--text-muted)',
          }}
        >
          <span>当前为纯本地单机模式，清除浏览器缓存会丢失数据</span>
          <button
            type="button"
            onClick={() => setShowCloudModal(true)}
            className="font-semibold underline shrink-0"
            style={{ color: 'var(--accent)' }}
          >
            绑定云端
          </button>
          <button
            type="button"
            onClick={dismissLocalBanner}
            className="opacity-60 hover:opacity-100 shrink-0"
            aria-label="关闭提示"
          >
            ✕
          </button>
        </div>
      )}

      {showCloudModal && (
        <Suspense fallback={null}>
          <CloudLoginModal
            open={showCloudModal}
            onClose={() => setShowCloudModal(false)}
            onGoToSettings={() => setTab('settings')}
          />
        </Suspense>
      )}

      {ready && usageMode === 'unset' && !cloudLoggedIn && (
        <Suspense fallback={null}>
          <ModeOnboardingModal
            open
            onSelectLocal={() => setUsageMode('local')}
            onSelectCloud={() => {
              setUsageMode('cloud');
              setShowCloudModal(true);
            }}
          />
        </Suspense>
      )}

      {toastMessage && (
        <div
          className="fixed top-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full text-xs font-medium backdrop-blur-xl"
          style={{
            marginTop: 'var(--safe-top)',
            backgroundColor: 'color-mix(in srgb, var(--text) 92%, transparent)',
            color: 'var(--surface)',
            boxShadow: '0 8px 24px -6px rgba(24, 24, 27, 0.25)',
          }}
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
