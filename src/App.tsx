import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookMarked,
  BookOpen,
  CheckCircle2,
  Cloud,
  Flame,
  Library,
  Sparkles,
  Trash2,
} from 'lucide-react';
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
import { registerAIAuthContext } from './services/ai';
import {
  cleanupLargeLocalImages,
  computeLocalCloudSummary,
  evaluateSyncResolution,
  isLocalDatabaseEmpty,
  refreshCloudLimits,
  type ConflictState,
} from './services/cloudSync';
import { playDominoClack } from './services/sound';
import {
  broadcastTabEvent,
  ensurePersistentStorage,
  getStorageQuotaInfo,
  recordDiagnostic,
  subscribeTabEvents,
  withCloudSyncLock,
} from './services/storageGuard';
import { CLOUD_LAST_SYNC_KEY, DEFAULT_DAILY_GOAL, useAppStore } from './store/useAppStore';
import type { BookRecord } from './types/domino';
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
const CloudConflictModal = lazy(() =>
  import('./components/CloudConflictModal').then((m) => ({
    default: m.CloudConflictModal,
  })),
);
const ModeOnboardingModal = lazy(() =>
  import('./components/ModeOnboardingModal').then((m) => ({
    default: m.ModeOnboardingModal,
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

// P1: Register AI auth callbacks without letting services/ai.ts import useAppStore
registerAIAuthContext({
  getCapabilities: () => useAppStore.getState().capabilities,
  onUnauthorized: () => useAppStore.getState().resetCloudState(),
});

export default function App() {
  const {
    tab,
    setTab,
    setActiveBookId,
    darkMode,
    lowPowerMode,
    aiConfig,
    immersiveReader,
    canvasLandscape,
    toastMessage,
    cloudLoggedIn,
    cloudMeta,
    cloudHasConflict,
    cloudOverBudget,
    indexingStatus,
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
  const [recentBook, setRecentBook] = useState<BookRecord | null>(null);
  const [bookCount, setBookCount] = useState(0);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [showGateway, setShowGateway] = useState(true);
  const [showCloudModal, setShowCloudModal] = useState(false);
  const [activeConflict, setActiveConflict] = useState<ConflictState | null>(null);
  const [conflictDismissedForRev, setConflictDismissedForRev] = useState<number | null>(null);
  const [cleaningImages, setCleaningImages] = useState(false);
  const bgSyncRunningRef = useRef(false);
  const localMutationSeqRef = useRef(0);
  const refreshStatsRef = useRef<(() => Promise<void>) | null>(null);

  const openConflictModal = useCallback(async () => {
    const store = useAppStore.getState();
    try {
      const [local, remote] = await Promise.all([
        computeLocalCloudSummary(),
        store.cloudMeta ? Promise.resolve(store.cloudMeta) : cloud.status(),
      ]);
      setActiveConflict({ local, remote });
    } catch {
      // ignore if offline
    }
  }, []);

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
            useAppStore.getState().showToast('这个账号已被停用，请联系管理员');
            return;
          }
        }
        const remote = await cloud.status();
        useAppStore.getState().setCloudMeta(remote);

        const localEmpty = await isLocalDatabaseEmpty();
        const decision = evaluateSyncResolution({
          remoteRev: remote.cloud_rev,
          syncedRev: cloud.syncedRev,
          localEmpty,
          cloudPending: useAppStore.getState().cloudPending,
        });

        // T1 + T2: NEVER auto-merge, NEVER silently overwrite non-empty local data!
        if (decision === 'conflict') {
          useAppStore.getState().setCloudHasConflict(true);
          return;
        }

        if (decision === 'auto_pull') {
          // Only reached when local DB is completely empty and cloud has data
          const {
            downloadAndApplyCloudSnapshot,
            hydrateCloudBooksAfterPull,
          } = await import('./services/cloudSync');
          const pulled = await downloadAndApplyCloudSnapshot();
          if (pulled) {
            if (pulled.syncedSettings) {
              useAppStore.getState().applySyncedSettings(pulled.syncedSettings);
            }
            useAppStore.getState().markCloudSynced(pulled);
            void refreshStatsRef.current?.();
            void hydrateCloudBooksAfterPull(undefined, (done, total, title) => {
              useAppStore
                .getState()
                .setIndexingStatus(done < total ? { active: true, done, total, title } : null);
            }).catch(() => undefined);
            broadcastTabEvent('cloud_synced', { cloudRev: pulled.cloud_rev, pulled: true });
            useAppStore.getState().showToast('已从云端同步你的书和笔记');
          }
          return;
        }

        if (decision !== 'upload_pending') {
          return;
        }

        const seqAtUploadStart = localMutationSeqRef.current;
        const { syncPendingBookContents, buildPreparedCloudSnapshot } = await import(
          './services/cloudSync'
        );
        await syncPendingBookContents();
        const currentStore = useAppStore.getState();
        const prepared = await buildPreparedCloudSnapshot({
          readingSkills: currentStore.readingSkills,
          dailyGoal: currentStore.aiConfig.dailyGoal,
        });

        // T3: Never fail silently when over budget after automatic extra-slim retry!
        if (prepared.overBudget) {
          useAppStore.getState().setCloudOverBudget(true);
          useAppStore
            .getState()
            .showToast('这次内容太多，没能上传，点「清理大图片」就能解决');
          return;
        }
        useAppStore.getState().setCloudOverBudget(false);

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
        // Preserve cloudPending if the user made new local edits while upload was in flight
        if (localMutationSeqRef.current !== seqAtUploadStart) {
          useAppStore.getState().setCloudPending(true);
        }
        broadcastTabEvent('cloud_synced', { cloudRev: res.cloud_rev });
      });
    } catch (err) {
      if (err instanceof CloudError && err.code === 'CONFLICT_REV') {
        if (err.cloud) useAppStore.getState().setCloudMeta(err.cloud);
        useAppStore.getState().setCloudHasConflict(true);
      } else if (err instanceof CloudError && err.status === 413 && err.code !== 'USER_QUOTA_EXCEEDED') {
        useAppStore.getState().setCloudOverBudget(true);
        useAppStore
          .getState()
          .showToast('这次内容太多，没能上传，点「清理大图片」再试试');
      } else if (err instanceof CloudError && err.code === 'USER_QUOTA_EXCEEDED') {
        useAppStore.getState().showToast(err.message || '云端空间已满，请先清理不用的书');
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
      if (cloud.loggedIn && useAppStore.getState().cloudPending && !useAppStore.getState().cloudHasConflict && !useAppStore.getState().cloudOverBudget) {
        window.setTimeout(() => {
          void runForegroundCloudSync(true);
        }, 600);
      }
    }
  }, []);

  // Automatically open the manual 2-choice Conflict Modal whenever conflict is detected
  useEffect(() => {
    if (!cloudHasConflict) {
      setActiveConflict(null);
      setConflictDismissedForRev(null);
      return;
    }
    const remoteRev = cloudMeta?.cloud_rev ?? -1;
    if (!activeConflict && conflictDismissedForRev !== remoteRev) {
      void openConflictModal();
    }
  }, [cloudHasConflict, cloudMeta?.cloud_rev, activeConflict, conflictDismissedForRev, openConflictModal]);

  useEffect(() => {
    let debounceTimer: number | null = null;
    const unsubscribeMutations = subscribeLocalMutations(() => {
      localMutationSeqRef.current += 1;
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
      void refreshCloudLimits();
      void runForegroundCloudSync(true);
    };
    const unsubscribeTabs = subscribeTabEvents((ev) => {
      if (ev.pulled) {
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
          .catch(() => undefined);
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

  // SSE 实时同步 —— 其他设备上传新版本后即时触发检查（严格遵循 T1/T2，不自动合并/不静默覆盖）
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
              attempt = 0;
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

  const refreshRecentBook = useCallback(async () => {
    try {
      const all = (await db.books.toArray()).filter((b) => !b.deletedAt);
      setBookCount(all.length);
      if (all.length === 0) {
        setRecentBook(null);
        return;
      }
      const sorted = [...all].sort(
        (a, b) => (b.lastReadAt ?? b.updatedAt ?? 0) - (a.lastReadAt ?? a.updatedAt ?? 0),
      );
      setRecentBook(sorted[0] ?? null);
    } catch {
      setRecentBook(null);
    }
  }, []);

  refreshStatsRef.current = async () => {
    await Promise.all([refreshTodayWords(), refreshRecentBook()]);
  };

  const triggerThreePreload = useCallback(() => {
    if (useAppStore.getState().lowPowerMode) return;
    void Promise.all([loadBookshelfView(), loadBookshelf3DCarousel()]).catch(() => undefined);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', darkMode ? '#151311' : '#f3f0ea');
    }
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.classList.toggle('low-power-mode', lowPowerMode);
  }, [lowPowerMode]);

  useEffect(() => {
    void refreshCloudLimits();
    void (async () => {
      try {
        if (isAlreadySeededFast()) {
          await Promise.all([ensureSeedData(), refreshTodayWords(), refreshRecentBook()]);
        } else {
          await ensureSeedData();
          await Promise.all([refreshTodayWords(), refreshRecentBook()]);
        }
        void ensurePersistentStorage();
        void getStorageQuotaInfo().then((quota) => {
          if (quota.nearLimit) {
            useAppStore
              .getState()
              .showToast('这台设备的存储快满啦，建议去设置导出备份或清理回收站');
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
            : '本地书库暂时打不开（请检查浏览器存储权限或退出无痕模式）',
        );
      } finally {
        setReady(true);
      }
    })();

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
  }, [refreshTodayWords, refreshRecentBook, triggerThreePreload]);

  const handleCleanupLargeImages = async () => {
    if (cleaningImages) return;
    setCleaningImages(true);
    try {
      const res = await cleanupLargeLocalImages();
      useAppStore.getState().setCloudOverBudget(false);
      useAppStore
        .getState()
        .showToast(
          res.cleanedCount > 0
            ? `已清理 ${res.cleanedCount} 张大图，正在重新同步…`
            : '正在重新尝试同步…',
        );
      await runForegroundCloudSync(true);
    } finally {
      setCleaningImages(false);
    }
  };

  const goal = aiConfig.dailyGoal || DEFAULT_DAILY_GOAL;
  const goalPct = Math.min(100, Math.round((todayWords / Math.max(1, goal)) * 100));

  const sharedOverlays = (
    <>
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

      {activeConflict && (
        <Suspense fallback={null}>
          <CloudConflictModal
            conflict={activeConflict}
            onCancel={() => {
              setConflictDismissedForRev(activeConflict.remote.cloud_rev);
              setActiveConflict(null);
            }}
            onResolved={async () => {
              setActiveConflict(null);
              await Promise.all([refreshTodayWords(), refreshRecentBook()]);
            }}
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

      {/* Unified Top Notification Stack (safe-area aware, auto-spaced, zero overlaps) */}
      {(cloudOverBudget ||
        (cloudHasConflict && !activeConflict && !cloudOverBudget) ||
        indexingStatus?.active ||
        toastMessage) && (
        <div
          className="fixed inset-x-0 z-[60] flex flex-col items-center gap-2 px-3 pointer-events-none"
          style={{ top: 'max(var(--safe-top), 12px)' }}
        >
          {/* T3: Non-silent Over-Budget Banner with 1-tap "清理大图片" action */}
          {cloudOverBudget && (
            <div
              className="pointer-events-auto max-w-[92vw] px-4 py-2.5 rounded-2xl border flex items-center gap-3 shadow-xl pop-reward"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--brand)',
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} />
              <span className="text-xs font-medium">这次内容太多，没能上传</span>
              <button
                type="button"
                disabled={cleaningImages}
                onClick={() => void handleCleanupLargeImages()}
                className="btn-brand px-3 py-1.5 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{cleaningImages ? '清理中…' : '清理大图片'}</span>
              </button>
            </div>
          )}

          {/* T1/T2: Persistent clickable conflict reminder if user dismissed modal */}
          {cloudHasConflict && !activeConflict && !cloudOverBudget && (
            <button
              type="button"
              onClick={() => void openConflictModal()}
              className="pointer-events-auto max-w-[92vw] px-4 py-2 rounded-full border flex items-center gap-2 text-xs font-semibold shadow-lg pop-reward"
              style={{
                backgroundColor: 'var(--brand)',
                color: 'var(--brand-ink)',
                borderColor: 'transparent',
              }}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>云端和本机内容不一样 · 点这里二选一</span>
            </button>
          )}

          {/* T9: Background search index progress pill */}
          {indexingStatus?.active && (
            <div
              className="pointer-events-auto max-w-[92vw] px-3.5 py-1.5 rounded-full text-[11px] font-medium border backdrop-blur-md flex items-center gap-2"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-muted)',
              }}
            >
              <Sparkles className="w-3.5 h-3.5 animate-pulse" style={{ color: 'var(--brand)' }} />
              <span>
                正在整理书内搜索 ({indexingStatus.done}/{indexingStatus.total})…
              </span>
            </div>
          )}

          {toastMessage && (
            <div
              className="pointer-events-auto max-w-[92vw] px-4 py-2 rounded-full text-xs font-medium backdrop-blur-xl pop-reward text-center"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--text) 92%, transparent)',
                color: 'var(--surface)',
                boxShadow: '0 8px 24px -6px rgba(24, 24, 27, 0.25)',
              }}
            >
              {toastMessage}
            </div>
          )}
        </div>
      )}
    </>
  );

  // Instant-Hook "Today's Reading Desk" Gateway (20-30 warm editorial + 10yo 1-tap clarity + 10% fast rhythm)
  if (showGateway) {
    const recentProgressPct =
      recentBook && recentBook.chapters?.length
        ? Math.min(
            100,
            Math.max(
              1,
              Math.round(((recentBook.lastChapterIndex + 1) / recentBook.chapters.length) * 100),
            ),
          )
        : 0;

    return (
      <div
        className="relative min-h-dvh w-full flex flex-col items-center justify-center p-5 sm:p-10 select-none overflow-hidden transition-colors duration-300"
        style={{
          paddingTop: 'max(var(--safe-top), 24px)',
          paddingBottom: 'max(var(--safe-bottom), 24px)',
        }}
      >
        <div className="gallery-window-light" aria-hidden="true" />

        <div className="relative z-10 w-full max-w-[540px] space-y-6 text-left">
          {/* Warm Editorial Header + Live Today Goal Chip */}
          <div className="flex items-center justify-between gap-3 view-stage-enter">
            <div className="flex items-center gap-3">
              <div
                className="w-11 h-11 rounded-2xl flex items-center justify-center border"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--brand)',
                  boxShadow: '0 8px 20px -10px rgba(34, 30, 26, 0.16)',
                }}
              >
                <MysticGlyphIcon kind="monolith" size={22} />
              </div>
              <div>
                <h1 className="font-editorial text-2xl sm:text-[28px] leading-tight font-semibold tracking-tight">
                  DominoRead
                </h1>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  点一下，马上开始今天的好奇心
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowCloudModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition active:scale-95"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border-strong)',
                color: cloudLoggedIn ? 'var(--tint-matcha-ink)' : 'var(--text)',
              }}
            >
              {cloudLoggedIn ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
              )}
              <span>{cloudLoggedIn ? '已同步' : '登录云端'}</span>
            </button>
          </div>

          {/* 10% Fast-Rhythm Live Today Goal Bar */}
          <div
            className="panel rounded-[24px] p-4 space-y-2.5 spring-enter"
            style={{ animationDelay: '30ms' }}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Flame
                  className="w-4 h-4"
                  style={{ color: goalPct >= 100 ? 'var(--tint-matcha)' : 'var(--brand)' }}
                />
                <span>{goalPct >= 100 ? '今日目标已达成！' : '今日阅读进度'}</span>
              </span>
              <span className="font-mono tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {todayWords.toLocaleString()} / {goal.toLocaleString()} 字（{goalPct}%）
              </span>
            </div>
            <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-2)' }}>
              <div
                className={`h-full rounded-full transition-all duration-500 ${goalPct > 0 && goalPct < 100 ? 'goal-bar-shine' : ''}`}
                style={{
                  width: `${Math.max(goalPct, todayWords > 0 ? 5 : 0)}%`,
                  backgroundColor: goalPct >= 100 ? 'var(--tint-matcha)' : 'var(--brand)',
                }}
              />
            </div>
          </div>

          {/* Primary 1-Tap Hero: Continue Last Book (0-second friction!) or Open Bookshelf */}
          {recentBook ? (
            <button
              type="button"
              onClick={() => {
                playDominoClack(2);
                setActiveBookId(recentBook.id);
                setTab('reader');
                setShowGateway(false);
              }}
              className="btn-brand w-full rounded-[26px] p-5 text-left flex items-center justify-between gap-4 spring-enter"
              style={{ animationDelay: '60ms' }}
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div
                  className="w-12 h-14 rounded-xl flex items-center justify-center shrink-0 overflow-hidden"
                  style={{ backgroundColor: 'var(--brand-chip-bg)' }}
                >
                  {recentBook.coverDataUrl || recentBook.cloudCoverDataUrl ? (
                    <img
                      src={recentBook.coverDataUrl || recentBook.cloudCoverDataUrl}
                      alt={recentBook.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <BookOpen className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--brand-ink-muted)' }}>接着上次继续读</div>
                  <div className="font-editorial text-lg font-semibold truncate">
                    《{recentBook.title}》
                  </div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--brand-ink-muted)' }}>
                    已读 {recentProgressPct}% · 点一下直接翻开
                  </div>
                </div>
              </div>
              <span
                className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--brand-chip-bg)' }}
              >
                <ArrowRight className="w-5 h-5" />
              </span>
            </button>
          ) : null}

          {/* Two Ultra-Clear Action Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <button
              type="button"
              onPointerEnter={triggerThreePreload}
              onTouchStart={triggerThreePreload}
              onClick={() => {
                playDominoClack(2);
                setTab('bookshelf');
                setShowGateway(false);
              }}
              className={`${recentBook ? 'panel' : 'btn-brand'} spotlight-card group rounded-[24px] p-5 flex flex-col justify-between min-h-[152px] text-left spring-enter`}
              style={{ animationDelay: '90ms' }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="w-10 h-10 rounded-xl flex items-center justify-center"
                  style={{
                    backgroundColor: recentBook ? 'var(--brand-soft)' : 'var(--brand-chip-bg)',
                    color: recentBook ? 'var(--brand)' : 'var(--brand-ink)',
                  }}
                >
                  <Library className="w-5 h-5" />
                </span>
                <span
                  className="text-[11px] font-medium px-2.5 py-0.5 rounded-full"
                  style={{
                    backgroundColor: recentBook ? 'var(--surface-2)' : 'var(--brand-chip-bg)',
                    color: recentBook ? 'var(--text-muted)' : 'var(--brand-ink)',
                  }}
                >
                  {bookCount > 0 ? `${bookCount} 本书` : '导入电子书'}
                </span>
              </div>
              <div className="space-y-1 pt-4">
                <div className="font-editorial text-lg font-semibold flex items-center justify-between">
                  <span>打开书架</span>
                  <ArrowRight className="w-4 h-4 opacity-75 transition-transform group-hover:translate-x-1" />
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: recentBook ? 'var(--text-muted)' : 'var(--brand-ink-muted)' }}
                >
                  翻书、划线、边读边问 AI
                </p>
              </div>
            </button>

            <button
              type="button"
              onPointerEnter={() => preloadTab('paper_ai')}
              onTouchStart={() => preloadTab('paper_ai')}
              onClick={() => {
                playDominoClack(4);
                setTab('paper_ai');
                setShowGateway(false);
              }}
              className="panel spotlight-card group rounded-[24px] p-5 flex flex-col justify-between min-h-[152px] text-left spring-enter"
              style={{ animationDelay: '130ms' }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="w-10 h-10 rounded-xl flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--tint-butter-soft)',
                    color: 'var(--tint-butter-ink)',
                  }}
                >
                  <BookMarked className="w-5 h-5" />
                </span>
                <span
                  className="text-[11px] font-medium px-2.5 py-0.5 rounded-full"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--text-muted)',
                  }}
                >
                  免导文件
                </span>
              </div>
              <div className="space-y-1 pt-4">
                <div className="font-editorial text-lg font-semibold flex items-center justify-between">
                  <span>读纸质书 · 问 AI</span>
                  <ArrowRight className="w-4 h-4 opacity-75 transition-transform group-hover:translate-x-1" />
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  手边看纸书，直接向 AI 提问并存卡片
                </p>
              </div>
            </button>
          </div>
        </div>

        {sharedOverlays}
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
              : 'flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 pt-6 pb-28'
        }
        style={
          !isFullViewportSpace
            ? { paddingTop: 'max(var(--safe-top), 20px)' }
            : undefined
        }
      >
        {initError ? (
          <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-4">
            <p className="text-sm font-semibold">本地书库暂时打不开</p>
            <p className="text-xs max-w-sm" style={{ color: 'var(--text-muted)' }}>
              {initError}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-brand px-5 py-2.5 rounded-full text-xs font-semibold"
            >
              重新加载
            </button>
          </div>
        ) : (
          <AppErrorBoundary
            key={tab}
            scope={
              tab === 'bookshelf'
                ? '书架'
                : tab === 'reader'
                  ? '阅读器'
                  : tab === 'paper_ai'
                    ? '纸质书伴读'
                    : tab === 'domino'
                      ? '阅读打卡'
                      : tab === 'cards'
                        ? '思考卡片'
                        : '设置'
            }
            onGoHome={tab !== 'bookshelf' ? () => setTab('bookshelf') : undefined}
          >
            <Suspense
              fallback={
                <div className="w-full h-[65dvh] flex items-center justify-center">
                  <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full panel-subtle text-xs font-medium opacity-75">
                    <span
                      className="w-2 h-2 rounded-full animate-pulse"
                      style={{ backgroundColor: 'var(--brand)' }}
                    />
                    <span>马上就好…</span>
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
                    onDataChanged={async () => {
                      await Promise.all([refreshTodayWords(), refreshRecentBook()]);
                    }}
                    onOpenCloudLogin={() => setShowCloudModal(true)}
                  />
                )}
              </div>
            </Suspense>
          </AppErrorBoundary>
        )}
      </main>

      <DynamicIslandDock
        todayWords={todayWords}
        dailyGoal={goal}
        hidden={isImmersive || tab === 'reader' || canvasLandscape}
      />

      {ready &&
        usageMode === 'local' &&
        !cloudLoggedIn &&
        !localBannerDismissed &&
        !isFullViewportSpace && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-20 max-w-[92vw] px-3.5 py-2 rounded-full text-[11px] flex items-center gap-2.5 backdrop-blur-md"
          style={{
            bottom: 'var(--dock-clearance)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 94%, transparent)',
            border: '1px solid var(--border-strong)',
            color: 'var(--text-muted)',
            boxShadow: 'var(--panel-shadow), var(--rim)',
          }}
        >
          <span>当前数据只存在这台设备里</span>
          <button
            type="button"
            onClick={() => setShowCloudModal(true)}
            className="font-semibold underline shrink-0"
            style={{ color: 'var(--brand)' }}
          >
            登录云端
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

      {sharedOverlays}
    </div>
  );
}
