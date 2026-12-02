import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  BookOpenText,
  Grid2x2,
  Layers,
  Library,
  Moon,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { ensureSeedData, getOrCreateTodaySnapshot } from './db/repository';
import { CardsView } from './features/cards/CardsView';
import { DominoView } from './features/domino/DominoView';
import { BookshelfView } from './features/reader/BookshelfView';
import { ReaderView } from './features/reader/ReaderView';
import { SettingsView } from './features/settings/SettingsView';
import { type TabKey, useAppStore } from './store/useAppStore';

export default function App() {
  const {
    tab,
    setTab,
    darkMode,
    toggleDarkMode,
    aiConfig,
    immersiveReader,
    toastMessage,
  } = useAppStore();
  const isImmersive = tab === 'reader' && immersiveReader;
  const [todayWords, setTodayWords] = useState(0);
  const [ready, setReady] = useState(false);

  const refreshTodayWords = useCallback(async () => {
    const snap = await getOrCreateTodaySnapshot();
    setTodayWords(snap.readingWords);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    void (async () => {
      await ensureSeedData();
      await refreshTodayWords();
      setReady(true);
    })();
  }, [refreshTodayWords]);

  const navItems: Array<{ key: TabKey; label: string; icon: typeof Library }> = [
    { key: 'bookshelf', label: '书架', icon: Library },
    { key: 'reader', label: '阅读', icon: BookOpen },
    { key: 'domino', label: '多米诺', icon: Grid2x2 },
    { key: 'cards', label: '胶囊', icon: Layers },
    { key: 'settings', label: '设置', icon: SlidersHorizontal },
  ];

  return (
    <div className="min-h-dvh flex flex-col">
      <header
        className={`sticky top-0 z-30 border-b backdrop-blur-xl transition-all duration-200 ${
          isImmersive ? 'hidden' : ''
        }`}
        style={{
          paddingTop: 'var(--safe-top)',
          backgroundColor: 'color-mix(in srgb, var(--bg) 82%, transparent)',
          borderColor: 'var(--border)',
        }}
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent)',
              }}
            >
              <BookOpenText className="w-4 h-4" />
            </div>
            <div className="flex items-baseline gap-2.5 min-w-0">
              <h1 className="text-sm font-semibold tracking-tight truncate">
                DominoRead
              </h1>
              <span
                className="hidden sm:inline text-[11px] truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                本地精读 · 思考胶囊
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] sm:text-xs border tabular-nums"
              style={{
                backgroundColor: 'var(--surface)',
                borderColor: 'var(--border)',
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--accent)' }}
              />
              <span className="hidden sm:inline" style={{ color: 'var(--text-muted)' }}>
                今日
              </span>
              <span className="font-mono font-medium">
                {todayWords} / {aiConfig.dailyGoal || 1500}
                <span className="hidden sm:inline"> 字</span>
              </span>
            </div>

            <button
              type="button"
              onClick={toggleDarkMode}
              aria-label={darkMode ? '切换为浅色模式' : '切换为暗黑模式'}
              className="btn-ghost px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs inline-flex items-center gap-1.5"
            >
              {darkMode ? (
                <>
                  <Sun className="w-3.5 h-3.5" />
                  <span>浅色</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5" />
                  <span>暗黑</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <main
        className={`flex-1 max-w-6xl w-full mx-auto ${
          isImmersive ? 'px-2 sm:px-6 py-2 sm:py-4 pb-4' : 'px-4 sm:px-6 py-5 pb-24'
        }`}
      >
        {ready && tab === 'bookshelf' && <BookshelfView />}
        {ready && tab === 'reader' && (
          <ReaderView onWordsUpdated={refreshTodayWords} />
        )}
        {ready && tab === 'domino' && <DominoView />}
        {ready && tab === 'cards' && <CardsView />}
        {ready && tab === 'settings' && (
          <SettingsView onDataChanged={refreshTodayWords} />
        )}
      </main>

      <div
        className={`fixed bottom-0 sm:bottom-4 inset-x-0 z-30 flex justify-center pointer-events-none transition-all duration-200 ${
          isImmersive ? 'translate-y-24 opacity-0' : ''
        }`}
        style={{ paddingBottom: 'var(--safe-bottom)' }}
      >
        <nav
          className="pointer-events-auto w-full sm:w-auto sm:min-w-[420px] sm:rounded-2xl border-t sm:border backdrop-blur-xl grid grid-cols-5 px-1.5 py-1.5"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--surface) 86%, transparent)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--panel-shadow)',
          }}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(item.key)}
                className="min-h-[48px] py-1.5 px-2 rounded-xl text-[11px] flex flex-col items-center justify-center gap-1 transition active:scale-95 whitespace-nowrap"
                style={{
                  color: active ? 'var(--accent)' : 'var(--text-muted)',
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  fontWeight: active ? 600 : 400,
                }}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {toastMessage && (
        <div
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full text-xs font-medium border shadow-xl"
          style={{
            backgroundColor: 'var(--surface-3)',
            borderColor: 'var(--accent-border)',
            color: 'var(--text)',
          }}
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
