import { useEffect, useState } from 'react';
import {
  BookMarked,
  Flame,
  Grid2x2,
  Layers,
  Library,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useVirtualKeyboardOpen } from '../hooks/useVirtualKeyboardOpen';
import { playDominoClack } from '../services/sound';
import { type TabKey, useAppStore } from '../store/useAppStore';
import { preloadTab } from '../utils/tabPrefetch';

interface DynamicIslandDockProps {
  todayWords: number;
  dailyGoal: number;
  hidden?: boolean;
}

const PRIMARY_TABS: Array<{ key: TabKey; label: string; icon: typeof Library }> = [
  { key: 'bookshelf', label: '书架', icon: Library },
  { key: 'domino', label: '打卡', icon: Grid2x2 },
  { key: 'cards', label: '卡片', icon: Layers },
  { key: 'settings', label: '设置', icon: SlidersHorizontal },
];

/**
 * v2.0 Direct 4-Tab Floating Capsule Dock:
 * - Zero hidden gestures: all 4 core spaces visible in 1 tap (10yo UX clarity).
 * - Warm terracotta active pill & live today-goal micro-progress badge (20-30 refined taste + 10% fast rhythm).
 * - Optional quick-tools popover for 实体书 / 找书 / 切换昼夜 without cluttering the main bar.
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
    setShelfCatalogOpen,
    cloudHasConflict,
    cloudOverBudget,
  } = useAppStore();

  const [quickOpen, setQuickOpen] = useState(false);
  const keyboardOpen = useVirtualKeyboardOpen();
  const effectiveHidden = hidden || keyboardOpen;

  useEffect(() => {
    if (effectiveHidden && quickOpen) {
      setQuickOpen(false);
    }
  }, [effectiveHidden, quickOpen]);

  useEffect(() => {
    if (!quickOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickOpen]);

  const goalPct = Math.min(100, Math.round((todayWords / Math.max(1, dailyGoal)) * 100));
  const hasSettingsAlert = cloudHasConflict || cloudOverBudget;

  return (
    <>
      {quickOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/14 modal-backdrop-in"
          onClick={() => setQuickOpen(false)}
        />
      )}

      <div
        className={`fixed bottom-3.5 sm:bottom-5 inset-x-0 z-50 flex flex-col items-center gap-2 px-3 pointer-events-none transition-[transform,opacity] duration-250 ${
          effectiveHidden ? 'translate-y-24 opacity-0' : 'translate-y-0 opacity-100'
        }`}
        style={{ paddingBottom: 'var(--safe-bottom)' }}
      >
        {/* Quick Utilities Popover (opened only when tapping the live goal pill) */}
        {quickOpen && (
          <div
            className="pointer-events-auto pop-reward w-full max-w-[332px] rounded-[24px] border backdrop-blur-md p-3 space-y-2.5"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 96%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow:
                '0 20px 44px -14px rgba(46, 38, 30, 0.25), inset 0 1px 0 rgba(255, 252, 245, 0.8)',
            }}
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold">今日阅读进度</span>
              <span
                className="text-xs font-mono tabular-nums font-semibold"
                style={{ color: goalPct >= 100 ? 'var(--tint-matcha)' : 'var(--brand)' }}
              >
                {todayWords.toLocaleString()} / {dailyGoal.toLocaleString()} 字
              </span>
            </div>
            <div
              className="h-2 rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--surface-2)' }}
            >
              <div
                className={`h-full rounded-full transition-all duration-300 ${goalPct > 0 && goalPct < 100 ? 'goal-bar-shine' : ''}`}
                style={{
                  width: `${Math.max(goalPct, todayWords > 0 ? 6 : 0)}%`,
                  backgroundColor: goalPct >= 100 ? 'var(--tint-matcha)' : 'var(--brand)',
                }}
              />
            </div>
            <div className="grid grid-cols-3 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  playDominoClack(2);
                  setTab('paper_ai');
                  setQuickOpen(false);
                }}
                className="py-2.5 px-2 rounded-2xl flex flex-col items-center gap-1 text-[11px] font-medium hover:bg-[var(--surface-2)] active:scale-95 transition"
                style={{
                  backgroundColor: tab === 'paper_ai' ? 'var(--brand-soft)' : 'var(--surface-2)',
                  color: tab === 'paper_ai' ? 'var(--brand)' : 'var(--text)',
                }}
              >
                <BookMarked className="w-4 h-4" />
                <span>纸质书问AI</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  playDominoClack(1);
                  setTab('bookshelf');
                  setShelfCatalogOpen(true);
                  setQuickOpen(false);
                }}
                className="py-2.5 px-2 rounded-2xl flex flex-col items-center gap-1 text-[11px] font-medium hover:bg-[var(--surface-2)] active:scale-95 transition"
                style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text)' }}
              >
                <Search className="w-4 h-4" />
                <span>找书 / 导入</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  toggleDarkMode();
                  playDominoClack(3);
                }}
                className="py-2.5 px-2 rounded-2xl flex flex-col items-center gap-1 text-[11px] font-medium hover:bg-[var(--surface-2)] active:scale-95 transition"
                style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text)' }}
              >
                {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                <span>{darkMode ? '浅色模式' : '夜间模式'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Always-Visible Direct 4-Tab Dock + Compact Today Progress Chip */}
        <nav
          aria-label="主导航"
          className="pointer-events-auto flex items-center gap-1 p-1.5 rounded-full border backdrop-blur-md select-none max-w-full"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
            borderColor: 'var(--border-strong)',
            boxShadow:
              '0 14px 36px -10px rgba(46, 38, 30, 0.22), 0 2px 6px rgba(46, 38, 30, 0.06), inset 0 1px 0 rgba(255, 252, 245, 0.78)',
          }}
        >
          {PRIMARY_TABS.map((item) => {
            const Icon = item.icon;
            const active =
              tab === item.key || (item.key === 'bookshelf' && tab === 'paper_ai');
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onPointerEnter={() => preloadTab(item.key)}
                onFocus={() => preloadTab(item.key)}
                onTouchStart={() => preloadTab(item.key)}
                onClick={() => {
                  playDominoClack(1);
                  setTab(item.key);
                  setQuickOpen(false);
                }}
                className="relative flex items-center gap-1.5 px-3 sm:px-3.5 h-10 rounded-full text-xs transition-all duration-150 active:scale-95 whitespace-nowrap"
                style={{
                  backgroundColor: active ? 'var(--brand)' : 'transparent',
                  color: active ? 'var(--brand-ink)' : 'var(--text-muted)',
                  fontWeight: active ? 600 : 500,
                }}
              >
                <span className="relative inline-flex">
                  <Icon className="w-4 h-4 shrink-0" strokeWidth={active ? 2.1 : 1.8} />
                  {item.key === 'settings' && hasSettingsAlert && (
                    <span
                      className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full ring-2 ring-[var(--surface)]"
                      style={{ backgroundColor: 'var(--semantic-danger)' }}
                      title="有需要处理的同步提醒"
                    />
                  )}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}

          <div
            className="w-px h-5 mx-0.5 shrink-0"
            style={{ backgroundColor: 'var(--border-strong)' }}
            aria-hidden="true"
          />

          {/* Compact Today Goal & Quick Tools Trigger */}
          <button
            type="button"
            onClick={() => {
              playDominoClack(0);
              setQuickOpen((v) => !v);
            }}
            aria-label="查看今日进度和快捷工具"
            aria-expanded={quickOpen}
            className="flex items-center gap-1 pl-2.5 pr-3 h-10 rounded-full text-[11px] font-semibold tabular-nums transition-all active:scale-95 whitespace-nowrap"
            style={{
              backgroundColor: quickOpen
                ? 'var(--surface-3)'
                : goalPct >= 100
                  ? 'var(--tint-matcha-soft)'
                  : 'var(--surface-2)',
              color:
                goalPct >= 100
                  ? 'var(--tint-matcha-ink)'
                  : todayWords > 0
                    ? 'var(--brand)'
                    : 'var(--text-muted)',
            }}
          >
            <Flame className="w-3.5 h-3.5 shrink-0" />
            <span>{goalPct >= 100 ? '已达标' : `${goalPct}%`}</span>
          </button>
        </nav>
      </div>
    </>
  );
}
