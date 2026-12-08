import { useEffect, useRef, useState } from 'react';
import {
  BookMarked,
  Grid2x2,
  Layers,
  Library,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { useVirtualKeyboardOpen } from '../hooks/useVirtualKeyboardOpen';
import { playDominoClack } from '../services/sound';
import { type TabKey, useAppStore } from '../store/useAppStore';
import { preloadTab } from '../utils/tabPrefetch';
import { MysticGlyphIcon } from './MysticGlyphs';

interface DynamicIslandDockProps {
  todayWords: number;
  dailyGoal: number;
  hidden?: boolean;
}

const SPACES: Array<{ key: TabKey; label: string; icon: typeof Library }> = [
  { key: 'bookshelf', label: '书廊', icon: Library },
  { key: 'domino', label: '多米诺', icon: Grid2x2 },
  { key: 'cards', label: '灵感画廊', icon: Layers },
];

/**
 * Single floating "Dynamic Island" continuous-curvature capsule at bottom-center.
 * - Swipe horizontally on the collapsed capsule to glide between the 3 exhibition spaces.
 * - Tap to spring-expand in place for spaces, catalog drawer, theme, and settings.
 */
export function DynamicIslandDock({
  todayWords,
  dailyGoal,
  hidden = false,
}: DynamicIslandDockProps) {
  const {
    tab,
    setTab,
    darkMode,
    toggleDarkMode,
    shelfStatusLabel,
    setShelfCatalogOpen,
    cloudHasConflict,
  } = useAppStore();

  const [expanded, setExpanded] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const startXRef = useRef<number | null>(null);
  const swipedRef = useRef(false);
  const keyboardOpen = useVirtualKeyboardOpen();
  const effectiveHidden = hidden || keyboardOpen;

  useEffect(() => {
    if (effectiveHidden && expanded) {
      setExpanded(false);
    }
  }, [effectiveHidden, expanded]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const goalPct = Math.min(100, Math.round((todayWords / Math.max(1, dailyGoal)) * 100));

  const switchSpaceByDelta = (delta: number) => {
    const idx = SPACES.findIndex((s) => s.key === tab);
    const baseIdx = idx === -1 ? 0 : idx;
    const nextIdx = (baseIdx + delta + SPACES.length) % SPACES.length;
    playDominoClack(nextIdx + 2);
    setTab(SPACES[nextIdx].key);
  };

  const collapsedText =
    tab === 'bookshelf'
      ? shelfStatusLabel || '书廊'
      : tab === 'domino'
        ? `多米诺 · ${todayWords}/${dailyGoal}`
        : tab === 'cards'
          ? '灵感画廊'
          : tab === 'paper_ai'
            ? '实体书伴读'
            : tab === 'reader'
              ? `阅读 · ${todayWords}/${dailyGoal}`
              : '设置';

  return (
    <>
      {/* Subtle click-away backdrop when island is expanded */}
      {expanded && (
        <div
          className="fixed inset-0 z-40 bg-black/14 modal-backdrop-in"
          onClick={() => setExpanded(false)}
        />
      )}

      <div
        className={`fixed bottom-4 sm:bottom-6 inset-x-0 z-50 flex justify-center px-4 pointer-events-none transition-[transform,opacity] duration-300 ${
          effectiveHidden ? 'translate-y-24 opacity-0' : 'translate-y-0 opacity-100'
        }`}
        style={{ paddingBottom: 'var(--safe-bottom)' }}
      >
        {!expanded ? (
          /* Collapsed Single Dynamic Island Capsule (supports horizontal swipe to switch spaces) */
          <button
            key="island-collapsed"
            type="button"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              startXRef.current = e.clientX;
              swipedRef.current = false;
              try {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              } catch {
                // Ignore synthetic or ended pointers
              }
            }}
            onPointerMove={(e) => {
              if (startXRef.current === null) return;
              const dx = e.clientX - startXRef.current;
              setSwipeOffset(Math.max(-22, Math.min(22, dx * 0.45)));
              if (Math.abs(dx) > 36) {
                swipedRef.current = true;
                startXRef.current = null;
                setSwipeOffset(0);
                switchSpaceByDelta(dx < 0 ? 1 : -1);
              }
            }}
            onPointerUp={() => {
              startXRef.current = null;
              setSwipeOffset(0);
            }}
            onPointerCancel={() => {
              startXRef.current = null;
              setSwipeOffset(0);
            }}
            onClick={() => {
              if (swipedRef.current) {
                swipedRef.current = false;
                return;
              }
              playDominoClack(0);
              setExpanded(true);
              preloadTab('domino');
              preloadTab('cards');
            }}
            aria-label="展开灵动岛导航（左右滑动切换展厅）"
            className="pointer-events-auto spring-enter group flex items-center gap-2.5 pl-3.5 pr-4 h-11 rounded-full border backdrop-blur-md select-none touch-none active:scale-95 transition-transform duration-150"
            style={{
              transform: swipeOffset ? `translate3d(${swipeOffset}px, 0, 0)` : undefined,
              backgroundColor: 'color-mix(in srgb, var(--surface) 90%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow:
                '0 14px 34px -10px rgba(46, 38, 30, 0.2), 0 2px 6px rgba(46, 38, 30, 0.06), inset 0 1px 0 rgba(255, 252, 245, 0.78)',
            }}
          >
            {/* Contextual bold minimalist mystical glyph + status indicator */}
            <span
              className="inline-flex items-center justify-center shrink-0 transition-colors"
              style={{
                color: cloudHasConflict
                  ? 'var(--semantic-danger)'
                  : goalPct >= 100
                    ? 'var(--tint-matcha)'
                    : 'var(--text)',
              }}
            >
              <MysticGlyphIcon
                kind={
                  tab === 'bookshelf'
                    ? 'portal'
                    : tab === 'domino'
                      ? 'monolith'
                      : tab === 'cards' || tab === 'paper_ai'
                        ? 'oracle'
                        : 'eclipse'
                }
                size={15}
              />
            </span>

            <span className="text-xs font-medium tracking-[0.02em] tabular-nums whitespace-nowrap">
              {collapsedText}
            </span>

            {/* Subtle 3-space position indicator dots */}
            <span className="flex items-center gap-1 pl-1 opacity-55">
              {SPACES.map((s) => (
                <span
                  key={s.key}
                  className="rounded-full transition-all duration-200"
                  style={{
                    width: tab === s.key ? 10 : 4,
                    height: 4,
                    backgroundColor:
                      tab === s.key ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                />
              ))}
            </span>
          </button>
        ) : (
          /* Expanded Spring Squircle Island */
          <div
            key="island-expanded"
            className="pointer-events-auto modal-sheet-in w-full max-w-[360px] rounded-[28px] border backdrop-blur-md p-3.5 space-y-3"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow:
                '0 24px 54px -16px rgba(46, 38, 30, 0.28), 0 4px 12px rgba(46, 38, 30, 0.08), inset 0 1px 0 rgba(255, 252, 245, 0.82)',
            }}
          >
            {/* Header strip: DominoRead + Today's progress bar + close */}
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="inline-flex items-center justify-center shrink-0"
                  style={{
                    color:
                      goalPct >= 100 ? 'var(--tint-matcha)' : 'var(--text)',
                  }}
                >
                  <MysticGlyphIcon kind="monolith" size={16} />
                </span>
                <span className="font-editorial text-[13px] font-semibold tracking-[0.02em]">
                  DominoRead
                </span>
                <span
                  className="text-[11px] font-mono tabular-nums"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {todayWords}/{dailyGoal} 字
                </span>
              </div>

              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="收起灵动岛"
                className="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)] transition"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* 3 Full-Screen Exhibition Spaces */}
            <div className="grid grid-cols-3 gap-1.5">
              {SPACES.map((space) => {
                const Icon = space.icon;
                const active = tab === space.key;
                return (
                  <button
                    key={space.key}
                    type="button"
                    onPointerEnter={() => preloadTab(space.key)}
                    onFocus={() => preloadTab(space.key)}
                    onTouchStart={() => preloadTab(space.key)}
                    onClick={() => {
                      playDominoClack(1);
                      setTab(space.key);
                      setExpanded(false);
                    }}
                    className="py-2.5 px-2 rounded-[18px] flex flex-col items-center justify-center gap-1 text-xs transition-transform active:scale-95"
                    style={{
                      backgroundColor: active ? 'var(--text)' : 'var(--surface-2)',
                      color: active ? 'var(--surface)' : 'var(--text)',
                      fontWeight: active ? 600 : 500,
                    }}
                  >
                    <Icon className="w-4 h-4" strokeWidth={1.9} />
                    <span>{space.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Quick Contextual Actions */}
            <div className="grid grid-cols-4 gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
              <button
                type="button"
                onPointerEnter={() => preloadTab('paper_ai')}
                onFocus={() => preloadTab('paper_ai')}
                onTouchStart={() => preloadTab('paper_ai')}
                onClick={() => {
                  setTab('paper_ai');
                  setExpanded(false);
                }}
                className="py-2 rounded-[14px] flex flex-col items-center gap-1 text-[11px] hover:bg-[var(--surface-2)] transition"
                style={{
                  color: tab === 'paper_ai' ? 'var(--tint-lilac-ink)' : 'var(--text-muted)',
                }}
              >
                <BookMarked className="w-3.5 h-3.5" />
                <span>实体书</span>
              </button>

              <button
                type="button"
                onPointerEnter={() => preloadTab('bookshelf')}
                onFocus={() => preloadTab('bookshelf')}
                onTouchStart={() => preloadTab('bookshelf')}
                onClick={() => {
                  setTab('bookshelf');
                  setShelfCatalogOpen(true);
                  setExpanded(false);
                }}
                className="py-2 rounded-[14px] flex flex-col items-center gap-1 text-[11px] hover:bg-[var(--surface-2)] transition"
                style={{ color: 'var(--text-muted)' }}
              >
                <Search className="w-3.5 h-3.5" />
                <span>馆藏</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  toggleDarkMode();
                  playDominoClack(3);
                }}
                className="py-2 rounded-[14px] flex flex-col items-center gap-1 text-[11px] hover:bg-[var(--surface-2)] transition"
                style={{ color: 'var(--text-muted)' }}
              >
                {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{darkMode ? '浅色' : '暗黑'}</span>
              </button>

              <button
                type="button"
                onPointerEnter={() => preloadTab('settings')}
                onFocus={() => preloadTab('settings')}
                onTouchStart={() => preloadTab('settings')}
                onClick={() => {
                  setTab('settings');
                  setExpanded(false);
                }}
                className="relative py-2 rounded-[14px] flex flex-col items-center gap-1 text-[11px] hover:bg-[var(--surface-2)] transition"
                style={{
                  color: tab === 'settings' ? 'var(--text)' : 'var(--text-muted)',
                }}
              >
                <span className="relative inline-flex">
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  {cloudHasConflict && (
                    <span
                      className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-[#e05252]"
                      title="云端存在版本冲突待处理"
                    />
                  )}
                </span>
                <span>设置</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
