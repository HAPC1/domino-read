import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, BookMarked, CheckCircle2, Cloud, Library } from 'lucide-react';
import { CloudLoginModal } from './components/CloudLoginModal';
import { DynamicIslandDock } from './components/DynamicIslandDock';
import { ensureSeedData, getOrCreateTodaySnapshot } from './db/repository';
import {
  buildPreparedCloudSnapshot,
  cloud,
  CloudError,
  deviceName,
  syncPendingBookContents,
} from './services/cloudSync';
import { playDominoClack } from './services/sound';
import { CLOUD_LAST_SYNC_KEY, useAppStore } from './store/useAppStore';

const BookshelfView = lazy(() =>
  import('./features/reader/BookshelfView').then((m) => ({ default: m.BookshelfView })),
);
const ReaderView = lazy(() =>
  import('./features/reader/ReaderView').then((m) => ({ default: m.ReaderView })),
);
const PaperBookAIView = lazy(() =>
  import('./features/paper/PaperBookAIView').then((m) => ({ default: m.PaperBookAIView })),
);
const DominoView = lazy(() =>
  import('./features/domino/DominoView').then((m) => ({ default: m.DominoView })),
);
const CardsView = lazy(() =>
  import('./features/cards/CardsView').then((m) => ({ default: m.CardsView })),
);
const SettingsView = lazy(() =>
  import('./features/settings/SettingsView').then((m) => ({ default: m.SettingsView })),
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
  } = useAppStore();
  const isImmersive = tab === 'reader' && immersiveReader;
  const isFullViewportSpace =
    tab === 'bookshelf' || tab === 'reader' || tab === 'domino' || tab === 'cards';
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
      const remote = await cloud.status();
      useAppStore.getState().setCloudMeta(remote);

      if (remote.cloud_rev !== cloud.syncedRev) {
        useAppStore.getState().setCloudHasConflict(true);
        return;
      }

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
    } catch (err) {
      if (err instanceof CloudError && err.code === 'CONFLICT_REV') {
        if (err.cloud) useAppStore.getState().setCloudMeta(err.cloud);
        useAppStore.getState().setCloudHasConflict(true);
      } else if (err instanceof CloudError && err.status === 401) {
        useAppStore.getState().resetCloudState();
      } else {
        useAppStore.getState().setCloudPending(true);
      }
    } finally {
      bgSyncRunningRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (ready && cloud.loggedIn) {
      void runForegroundCloudSync(true);
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runForegroundCloudSync(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [ready, runForegroundCloudSync]);

  const refreshTodayWords = useCallback(async () => {
    const snap = await getOrCreateTodaySnapshot();
    setTodayWords(snap.readingWords);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', darkMode ? '#111112' : '#f7f7f5');
    }
  }, [darkMode]);

  useEffect(() => {
    void (async () => {
      try {
        await ensureSeedData();
        await refreshTodayWords();
      } catch (err) {
        setInitError(
          err instanceof Error
            ? err.message
            : '本地数据库初始化失败（请检查浏览器存储权限或退出无痕模式）',
        );
      } finally {
        setReady(true);
      }
    })();

    // Silently preload BookshelfView + Three.js 3D Gallery chunk during the entry screen
    void Promise.all([
      import('./features/reader/BookshelfView'),
      import('./features/reader/Bookshelf3DCarousel'),
    ])
      .then(() => setThreePreloaded(true))
      .catch(() => setThreePreloaded(true));
  }, [refreshTodayWords]);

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
        className="relative min-h-dvh w-full flex flex-col items-center justify-center p-6 sm:p-10 select-none overflow-hidden transition-colors duration-300"
        style={{
          paddingTop: 'max(var(--safe-top), 24px)',
          paddingBottom: 'max(var(--safe-bottom), 24px)',
        }}
      >
        {/* Ambient Morandi Light Field */}
        <div
          className="pointer-events-none absolute top-1/4 left-1/2 -translate-x-1/2 w-[620px] h-[340px] rounded-full blur-3xl ambient-aura -z-10"
          style={{
            background:
              'radial-gradient(circle, var(--tint-matcha-soft) 0%, var(--tint-lilac-soft) 50%, transparent 76%)',
          }}
        />

        <div className="w-full max-w-xl space-y-8 text-center">
          {/* Minimal Breathing Domino Signature */}
          <motion.div
            initial={{ y: -14, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28 }}
            className="space-y-3"
          >
            <div className="inline-flex items-center justify-center gap-2">
              <span
                className="w-2.5 h-2.5 rounded-full animate-pulse"
                style={{ backgroundColor: 'var(--tint-matcha)' }}
              />
              <span
                className="w-2.5 h-2.5 rounded-full animate-pulse"
                style={{
                  backgroundColor: 'var(--tint-sky)',
                  animationDelay: '180ms',
                }}
              />
              <span
                className="w-2.5 h-2.5 rounded-full animate-pulse"
                style={{
                  backgroundColor: 'var(--tint-coral)',
                  animationDelay: '360ms',
                }}
              />
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
              DominoRead
            </h1>
            <p className="text-xs sm:text-sm" style={{ color: 'var(--text-muted)' }}>
              选择此刻的阅读方式
            </p>
          </motion.div>

          {/* Dual Gateway Cards: Double-Bezel Machined Ceramic Trays */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-left">
            <motion.div
              initial={{ y: 24, opacity: 0, scale: 0.96 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              transition={{ type: 'spring', stiffness: 380, damping: 26, delay: 0.08 }}
              className="bezel-tray rounded-[32px]"
            >
              <button
                type="button"
                onPointerMove={handleGatewaySpotlight}
                onClick={() => {
                  playDominoClack(2);
                  setTab('bookshelf');
                  setShowGateway(false);
                }}
                className="bezel-core spotlight-card group w-full rounded-[24px] p-5 sm:p-6 space-y-4 flex flex-col justify-between min-h-[192px] text-left"
              >
                <div className="relative z-[3] flex items-center justify-between">
                  <div
                    className="w-10 h-10 rounded-[14px] flex items-center justify-center transition-transform duration-300 group-hover:scale-105"
                    style={{
                      backgroundColor: 'var(--tint-matcha-soft)',
                      color: 'var(--tint-matcha-ink)',
                    }}
                  >
                    <Library className="w-5 h-5" />
                  </div>
                  <span
                    className="text-[10px] font-mono px-2.5 py-0.5 rounded-full inline-flex items-center gap-1"
                    style={{
                      backgroundColor: threePreloaded
                        ? 'var(--tint-matcha-soft)'
                        : 'var(--surface-2)',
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
                    {threePreloaded ? '3D 已就绪' : '预热中…'}
                  </span>
                </div>

                <div className="relative z-[3] space-y-1.5">
                  <div className="text-base font-semibold tracking-tight flex items-center justify-between gap-2">
                    <span>进入 3D 书廊</span>
                    <span
                      className="w-7 h-7 rounded-full flex items-center justify-center transition-transform duration-300 group-hover:translate-x-1"
                      style={{ backgroundColor: 'var(--surface-2)' }}
                    >
                      <ArrowRight className="w-3.5 h-3.5 opacity-75" />
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    沉浸式双页电子书精读、划词覆对页伴读与终章拼图
                  </p>
                </div>
              </button>
            </motion.div>

            <motion.div
              initial={{ y: 24, opacity: 0, scale: 0.96 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              transition={{ type: 'spring', stiffness: 380, damping: 26, delay: 0.15 }}
              className="bezel-tray rounded-[32px]"
            >
              <button
                type="button"
                onPointerMove={handleGatewaySpotlight}
                onClick={() => {
                  playDominoClack(4);
                  setTab('paper_ai');
                  setShowGateway(false);
                }}
                className="bezel-core spotlight-card group w-full rounded-[24px] p-5 sm:p-6 space-y-4 flex flex-col justify-between min-h-[192px] text-left"
              >
                <div className="relative z-[3] flex items-center justify-between">
                  <div
                    className="w-10 h-10 rounded-[14px] flex items-center justify-center transition-transform duration-300 group-hover:scale-105"
                    style={{
                      backgroundColor: 'var(--tint-lilac-soft)',
                      color: 'var(--tint-lilac-ink)',
                    }}
                  >
                    <BookMarked className="w-5 h-5" />
                  </div>
                  <span
                    className="text-[10px] font-mono px-2.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    免导电子书
                  </span>
                </div>

                <div className="relative z-[3] space-y-1.5">
                  <div className="text-base font-semibold tracking-tight flex items-center justify-between gap-2">
                    <span>实体书 · 直接问 AI</span>
                    <span
                      className="w-7 h-7 rounded-full flex items-center justify-center transition-transform duration-300 group-hover:translate-x-1"
                      style={{ backgroundColor: 'var(--surface-2)' }}
                    >
                      <ArrowRight className="w-3.5 h-3.5 opacity-75" />
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    边读纸质书边联网问答，一键存为思考拼图并点亮今日多米诺
                  </p>
                </div>
              </button>
            </motion.div>
          </div>

          {/* Direct Cloud Sync Entry on Gateway */}
          <motion.div
            initial={{ y: 12, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28, delay: 0.22 }}
            className="flex flex-wrap items-center justify-center gap-3 pt-1"
          >
            <button
              type="button"
              onClick={() => setShowCloudModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium transition-all hover:opacity-90 active:scale-[0.98]"
              style={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--line-subtle)',
                color: cloudLoggedIn ? 'var(--tint-matcha-ink)' : 'var(--text)',
                boxShadow: '0 6px 20px -10px rgba(24, 24, 27, 0.16)',
              }}
            >
              {cloudLoggedIn ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--tint-sky-ink)' }} />
              )}
              <span>
                {cloudLoggedIn
                  ? `云存档已连接${cloudMeta ? ` · rev ${cloudMeta.cloud_rev}` : ''}`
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
          </motion.div>
        </div>

        <CloudLoginModal
          open={showCloudModal}
          onClose={() => setShowCloudModal(false)}
          onGoToSettings={() => {
            setTab('settings');
            setShowGateway(false);
          }}
        />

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
          <Suspense fallback={null}>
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
              <SettingsView onDataChanged={refreshTodayWords} />
            )}
          </Suspense>
        )}
      </main>

      <DynamicIslandDock
        todayWords={todayWords}
        dailyGoal={goal}
        hidden={isImmersive || tab === 'reader'}
      />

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
