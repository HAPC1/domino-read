import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Film,
  Flame,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { playDominoClack } from '../../services/sound';
import type { DominoTile, ReadingPlan } from '../../types/domino';
import { formatDateKey } from '../../utils/date';
import { getPuzzleSliceStyle } from '../../utils/puzzle';

interface MobileDominoGalleryProps {
  plan: ReadingPlan;
  tiles: DominoTile[];
  darkMode: boolean;
  soundEnabled: boolean;
  completedCount: number;
  completionPct: number;
  totalPlanWords: number;
  totalPlanPuzzles: number;
  allCompleted: boolean;
  onToggleSound: () => void;
  onOpenPlansDrawer: () => void;
  onSwitchTo3D: () => void;
  onOpenReplay: () => void;
  onOpenBooklet: () => void;
  onEditPlan: () => void;
  onCreatePlan: () => void;
  onSelectTile: (tile: DominoTile) => void;
  onToppleRitual: () => void;
}

const SLAB_GLAZES = [
  {
    bg: 'linear-gradient(155deg, #324a3d 0%, #1f3027 100%)',
    border: 'rgba(218, 196, 152, 0.34)',
    ink: '#f6f1e6',
    muted: 'rgba(246, 241, 230, 0.68)',
    accent: '#dfc48c',
  }, // Deep Eucalyptus
  {
    bg: 'linear-gradient(155deg, #975440 0%, #6d3728 100%)',
    border: 'rgba(245, 217, 184, 0.32)',
    ink: '#fbf4ea',
    muted: 'rgba(251, 244, 234, 0.72)',
    accent: '#f0cfa4',
  }, // Warm Terracotta
  {
    bg: 'linear-gradient(155deg, #2d3e52 0%, #1c2836 100%)',
    border: 'rgba(216, 200, 166, 0.32)',
    ink: '#f3f1eb',
    muted: 'rgba(243, 241, 235, 0.68)',
    accent: '#dec89b',
  }, // Archival Indigo
  {
    bg: 'linear-gradient(155deg, #7d593c 0%, #563b25 100%)',
    border: 'rgba(242, 220, 184, 0.34)',
    ink: '#faf3e8',
    muted: 'rgba(250, 243, 232, 0.7)',
    accent: '#edd2a4',
  }, // Smoked Walnut Ochre
];

function formatShortDate(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length === 3) return `${parts[1]}.${parts[2]}`;
  return dateKey;
}

function getStatusMeta(status: DominoTile['status'], isToday: boolean) {
  if (status === 'sealed') return { label: '已封存', tone: '#dfc48c' };
  if (status === 'lit') return { label: '已点亮', tone: '#9ad1ad' };
  if (status === 'rest') return { label: '休整日', tone: '#c7b89e' };
  if (status === 'missed') return { label: '待补签', tone: '#e28f82' };
  if (isToday || status === 'draft') return { label: '今日进行中', tone: '#e5b869' };
  return { label: '待解锁', tone: 'rgba(130, 120, 108, 0.65)' };
}

export function MobileDominoGallery({
  plan,
  tiles,
  darkMode,
  soundEnabled,
  completedCount,
  completionPct,
  totalPlanWords,
  totalPlanPuzzles,
  allCompleted,
  onToggleSound,
  onOpenPlansDrawer,
  onSwitchTo3D,
  onOpenReplay,
  onOpenBooklet,
  onEditPlan,
  onCreatePlan,
  onSelectTile,
  onToppleRitual,
}: MobileDominoGalleryProps) {
  const today = formatDateKey();

  const defaultIndex = useMemo(() => {
    const todayIdx = tiles.findIndex((t) => t.dateKey === today);
    if (todayIdx >= 0) return todayIdx;
    for (let i = tiles.length - 1; i >= 0; i -= 1) {
      if (tiles[i].status === 'lit' || tiles[i].status === 'sealed') return i;
    }
    return 0;
  }, [tiles, today]);

  const [focusedIdx, setFocusedIdx] = useState(defaultIndex);
  const [flipped, setFlipped] = useState(false);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setFocusedIdx(defaultIndex);
    setFlipped(false);
  }, [plan.id, defaultIndex]);

  const safeIdx = Math.max(0, Math.min(tiles.length - 1, focusedIdx));
  const activeTile = tiles[safeIdx];
  if (!activeTile) return null;

  const isLit = activeTile.status === 'lit' || activeTile.status === 'sealed';
  const isToday = activeTile.dateKey === today;
  const glaze = SLAB_GLAZES[activeTile.tileIndex % SLAB_GLAZES.length];
  const statusMeta = getStatusMeta(activeTile.status, isToday);
  const dayWords = activeTile.readingWords ?? 0;
  const dayPuzzles = activeTile.puzzleIds?.length ?? 0;
  const dayPct = Math.min(
    100,
    Math.round((dayWords / Math.max(1, plan.dailyWordThreshold)) * 100),
  );

  const goIndex = (next: number) => {
    const bounded = Math.max(0, Math.min(tiles.length - 1, next));
    if (bounded === safeIdx) return;
    setFocusedIdx(bounded);
    setFlipped(false);
    if (soundEnabled) playDominoClack(bounded % 12);
  };

  const puzzleSliceStyle = plan.coverImageDataUrl
    ? getPuzzleSliceStyle({
        imageDataUrl: plan.coverImageDataUrl,
        tileIndex: activeTile.tileIndex,
        rows: plan.gridRows,
        cols: plan.gridCols,
      })
    : undefined;

  const trayCols = Math.max(3, Math.min(7, plan.gridCols || 6));

  return (
    <div
      className="w-full h-dvh overflow-y-auto select-none"
      style={{
        background: darkMode
          ? 'radial-gradient(ellipse 90% 55% at 50% 8%, rgba(196, 165, 118, 0.11) 0%, #141210 58%, #0d0b0a 100%)'
          : 'radial-gradient(ellipse 95% 55% at 50% 4%, rgba(255, 252, 245, 0.96) 0%, #f1ebe0 56%, #e6ddd0 100%)',
        paddingTop: 'max(var(--safe-top), 12px)',
        paddingBottom: 'calc(var(--dock-clearance) + 28px)',
      }}
    >
      <div className="max-w-md mx-auto px-4 space-y-5">
        {/* 1. Editorial Masthead */}
        <header className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              if (soundEnabled) playDominoClack(1);
              onOpenPlansDrawer();
            }}
            className="flex items-center gap-2.5 min-w-0 py-1 pr-2 rounded-full active:scale-[0.98] transition"
          >
            <div className="relative w-10 h-10 shrink-0 flex items-center justify-center">
              <svg className="w-10 h-10 -rotate-90" viewBox="0 0 36 36">
                <circle
                  cx="18"
                  cy="18"
                  r="14.5"
                  fill="none"
                  stroke={darkMode ? 'rgba(255,255,255,0.1)' : 'rgba(42,32,22,0.1)'}
                  strokeWidth="2.8"
                />
                <circle
                  cx="18"
                  cy="18"
                  r="14.5"
                  fill="none"
                  stroke={allCompleted ? '#6ea680' : '#b8864b'}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeDasharray={91.1}
                  strokeDashoffset={91.1 * (1 - completionPct / 100)}
                />
              </svg>
              <span className="absolute text-[10px] font-mono font-semibold tabular-nums">
                {completionPct}%
              </span>
            </div>
            <div className="text-left min-w-0">
              <div className="font-editorial text-base font-semibold tracking-tight flex items-center gap-1 truncate">
                <span className="truncate">{plan.title}</span>
                <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-60" />
              </div>
              <div
                className="text-[11px] font-mono tabular-nums truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {completedCount}/{tiles.length} 天 · {totalPlanWords.toLocaleString()} 字 · {totalPlanPuzzles} 拼图
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleSound}
              aria-label={soundEnabled ? '关闭音效' : '开启音效'}
              className="hit-expand w-9 h-9 rounded-full border inline-flex items-center justify-center transition active:scale-95"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 78%, transparent)',
                borderColor: 'var(--border)',
              }}
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 opacity-55" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (soundEnabled) playDominoClack(2);
                onSwitchTo3D();
              }}
              aria-label="切换 3D 沙盘"
              className="hit-expand h-9 px-3 rounded-full border inline-flex items-center gap-1 text-[11px] font-medium transition active:scale-95"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 84%, transparent)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <Box className="w-3.5 h-3.5" />
              <span>3D</span>
            </button>
            <button
              type="button"
              onClick={onCreatePlan}
              aria-label="新建计划"
              className="hit-expand w-9 h-9 rounded-full border inline-flex items-center justify-center transition active:scale-95"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 78%, transparent)',
                borderColor: 'var(--border)',
              }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* 2. Hero Tactile Physical Domino Spotlight */}
        <section
          className="relative flex flex-col items-center pt-1 pb-1"
          onTouchStart={(e) => {
            const t = e.touches[0];
            if (!t) return;
            swipeStartRef.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchMove={(e) => {
            const start = swipeStartRef.current;
            const t = e.touches[0];
            if (!start || !t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) > Math.abs(dy)) {
              setTilt({
                x: Math.max(-8, Math.min(8, -dy * 0.06)),
                y: Math.max(-14, Math.min(14, dx * 0.09)),
              });
            }
          }}
          onTouchEnd={(e) => {
            const start = swipeStartRef.current;
            swipeStartRef.current = null;
            setTilt({ x: 0, y: 0 });
            if (!start) return;
            const t = e.changedTouches[0];
            if (!t) return;
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.2) {
              goIndex(dx < 0 ? safeIdx + 1 : safeIdx - 1);
            }
          }}
        >
          {/* Side Prev/Next Arrows */}
          <button
            type="button"
            disabled={safeIdx === 0}
            onClick={() => goIndex(safeIdx - 1)}
            aria-label="前一天"
            className="absolute left-0 top-[134px] z-10 w-9 h-9 rounded-full border backdrop-blur-md inline-flex items-center justify-center disabled:opacity-20 active:scale-90 transition"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 76%, transparent)',
              borderColor: 'var(--border)',
            }}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={safeIdx >= tiles.length - 1}
            onClick={() => goIndex(safeIdx + 1)}
            aria-label="后一天"
            className="absolute right-0 top-[134px] z-10 w-9 h-9 rounded-full border backdrop-blur-md inline-flex items-center justify-center disabled:opacity-20 active:scale-90 transition"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 76%, transparent)',
              borderColor: 'var(--border)',
            }}
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          {/* 3D Flippable Ceramic Domino Monolith */}
          <div style={{ perspective: '1100px' }}>
            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                if (soundEnabled) playDominoClack(flipped ? 2 : 5);
                setFlipped((v) => !v);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setFlipped((v) => !v);
                }
              }}
              className="relative w-[224px] h-[288px] cursor-pointer"
              style={{
                transformStyle: 'preserve-3d',
                transform: `rotateX(${tilt.x}deg) rotateY(${(flipped ? 180 : 0) + tilt.y}deg)`,
                transition:
                  tilt.x === 0 && tilt.y === 0
                    ? 'transform 0.58s cubic-bezier(0.22, 1, 0.36, 1)'
                    : 'none',
              }}
            >
              {/* FRONT FACE */}
              <div
                className="absolute inset-0 rounded-[24px] p-5 flex flex-col justify-between overflow-hidden"
                style={{
                  backfaceVisibility: 'hidden',
                  WebkitBackfaceVisibility: 'hidden',
                  background: isLit
                    ? glaze.bg
                    : isToday || activeTile.status === 'draft'
                      ? darkMode
                        ? 'linear-gradient(155deg, #2b251f 0%, #1d1915 100%)'
                        : 'linear-gradient(155deg, #fffdf8 0%, #f3eadc 100%)'
                      : darkMode
                        ? 'linear-gradient(155deg, #211e1a 0%, #181613 100%)'
                        : 'linear-gradient(155deg, #f5efe4 0%, #e7dfd1 100%)',
                  color: isLit ? glaze.ink : 'var(--text)',
                  border: `1.5px solid ${
                    isLit
                      ? glaze.border
                      : isToday
                        ? 'rgba(212, 160, 74, 0.65)'
                        : 'var(--border-strong)'
                  }`,
                  boxShadow: darkMode
                    ? '0 26px 48px -18px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 250, 240, 0.14)'
                    : '0 26px 46px -18px rgba(58, 42, 26, 0.28), 0 6px 14px -6px rgba(58, 42, 26, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.65)',
                }}
              >
                {/* Specular diagonal ceramic sheen */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-10 opacity-30"
                  style={{
                    background:
                      'linear-gradient(125deg, transparent 35%, rgba(255,255,255,0.22) 48%, transparent 62%)',
                  }}
                />

                {/* Top row: Day # + Status Pill */}
                <div className="relative flex items-start justify-between gap-2">
                  <div>
                    <div
                      className="text-[10px] font-mono tracking-[0.22em] uppercase"
                      style={{ color: isLit ? glaze.muted : 'var(--text-muted)' }}
                    >
                      DAY {String(activeTile.tileIndex + 1).padStart(2, '0')}
                    </div>
                    <div className="font-editorial text-2xl font-semibold tracking-tight leading-tight mt-0.5">
                      {formatShortDate(activeTile.dateKey)}
                    </div>
                  </div>
                  <span
                    className="px-2.5 py-1 rounded-full text-[10px] font-medium tracking-wide inline-flex items-center gap-1"
                    style={{
                      backgroundColor: isLit
                        ? 'rgba(255, 252, 244, 0.14)'
                        : 'var(--surface-2)',
                      color: isLit ? glaze.accent : 'var(--text)',
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: statusMeta.tone }}
                    />
                    {statusMeta.label}
                  </span>
                </div>

                {/* Middle: Center Domino Divider & Reading Progress */}
                <div className="relative space-y-3 my-auto">
                  <div
                    className="w-full h-px opacity-25"
                    style={{ backgroundColor: isLit ? glaze.accent : 'var(--text)' }}
                  />
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between">
                      <span className="font-mono text-2xl font-semibold tabular-nums tracking-tight">
                        {dayWords.toLocaleString()}
                        <span className="text-[11px] font-sans font-normal ml-1 opacity-75">
                          字
                        </span>
                      </span>
                      <span
                        className="text-[11px] font-mono tabular-nums"
                        style={{ color: isLit ? glaze.muted : 'var(--text-muted)' }}
                      >
                        目标 {plan.dailyWordThreshold}
                      </span>
                    </div>
                    <div
                      className="w-full h-1.5 rounded-full overflow-hidden"
                      style={{
                        backgroundColor: isLit
                          ? 'rgba(255,255,255,0.16)'
                          : 'rgba(0,0,0,0.08)',
                      }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${dayPct}%`,
                          backgroundColor: isLit ? glaze.accent : '#5a8f6b',
                        }}
                      />
                    </div>
                  </div>

                  {activeTile.dailyDigest ? (
                    <p
                      className="text-[11.5px] leading-relaxed line-clamp-2"
                      style={{ color: isLit ? glaze.muted : 'var(--text-muted)' }}
                    >
                      “{activeTile.dailyDigest}”
                    </p>
                  ) : (
                    <div
                      className="flex items-center gap-2 text-[11px]"
                      style={{ color: isLit ? glaze.muted : 'var(--text-muted)' }}
                    >
                      {dayPuzzles > 0 ? (
                        <>
                          <Sparkles className="w-3.5 h-3.5 shrink-0" />
                          <span>已沉淀 {dayPuzzles} 块思考拼图</span>
                        </>
                      ) : isToday ? (
                        <>
                          <Flame className="w-3.5 h-3.5 shrink-0" style={{ color: '#d49a45' }} />
                          <span>今日阅读达标即可点亮骨牌</span>
                        </>
                      ) : (
                        <span>翻至背面查看专属拼图切片</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Bottom whisper hint */}
                <div
                  className="relative flex items-center justify-between text-[10px] font-mono opacity-65 pt-2 border-t"
                  style={{
                    borderColor: isLit ? 'rgba(255,255,255,0.14)' : 'var(--border)',
                  }}
                >
                  <span>#{activeTile.tileIndex + 1}/{tiles.length}</span>
                  <span>轻触翻面 ↻</span>
                </div>
              </div>

              {/* BACK FACE (Puzzle Artwork Slice) */}
              <div
                className="absolute inset-0 rounded-[24px] overflow-hidden flex flex-col justify-between p-4"
                style={{
                  backfaceVisibility: 'hidden',
                  WebkitBackfaceVisibility: 'hidden',
                  transform: 'rotateY(180deg)',
                  backgroundColor: '#241a13',
                  backgroundImage: puzzleSliceStyle?.backgroundImage,
                  backgroundSize: puzzleSliceStyle?.backgroundSize,
                  backgroundPosition: puzzleSliceStyle?.backgroundPosition,
                  border: '1.5px solid rgba(226, 200, 154, 0.45)',
                  boxShadow:
                    '0 26px 48px -18px rgba(26, 18, 12, 0.48), inset 0 1px 0 rgba(255, 248, 232, 0.25)',
                }}
              >
                {!puzzleSliceStyle && (
                  <div
                    className="absolute inset-0 flex items-center justify-center opacity-20"
                    style={{
                      background:
                        'radial-gradient(circle at 50% 45%, #dfc48c 0%, transparent 65%)',
                    }}
                  >
                    <Sparkles className="w-16 h-16 text-[#f5e7cc]" />
                  </div>
                )}
                <div className="relative flex items-center justify-between">
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-mono bg-black/45 text-[#f6efe2] backdrop-blur-md">
                    拼图块 {String(activeTile.tileIndex + 1).padStart(2, '0')}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-black/45 text-[#dfc48c] backdrop-blur-md">
                    {isLit ? '已显影' : '未点亮'}
                  </span>
                </div>
                <div className="relative p-2.5 rounded-2xl bg-black/45 backdrop-blur-md text-[#f7f1e5] text-[11px] flex items-center justify-between">
                  <span className="truncate">{plan.title}</span>
                  <span className="font-mono opacity-80 shrink-0">再点翻回</span>
                </div>
              </div>
            </div>
          </div>

          {/* Ground Contact Shadow under Hero Slab */}
          <div
            aria-hidden="true"
            className="w-40 h-3 rounded-full mt-3 blur-md"
            style={{
              backgroundColor: darkMode
                ? 'rgba(0,0,0,0.65)'
                : 'rgba(68, 48, 30, 0.22)',
            }}
          />

          {/* 3. Direct Hero Action Strip */}
          <div className="flex items-center justify-center gap-2 mt-3 w-full">
            <button
              type="button"
              onClick={() => {
                if (soundEnabled) playDominoClack(3);
                onSelectTile(activeTile);
              }}
              className="btn-primary px-4.5 py-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 shadow-md active:scale-95 transition"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isLit ? '查看当日卡片' : '打卡 / 详情'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (soundEnabled) playDominoClack(2);
                setFlipped((v) => !v);
              }}
              className="btn-ghost px-3.5 py-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1 active:scale-95 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>翻面</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (soundEnabled) playDominoClack(6);
                onToppleRitual();
              }}
              className="btn-ghost px-3.5 py-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1 active:scale-95 transition"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>推倒</span>
            </button>
          </div>
        </section>

        {/* 4. High-Contrast Hand-Oiled Dark Walnut Domino Tray */}
        <section
          className="rounded-[26px] p-3.5 space-y-3"
          style={{
            background: darkMode
              ? 'linear-gradient(155deg, #2a1e16 0%, #19120d 100%)'
              : 'linear-gradient(155deg, #4b3525 0%, #2e1f15 100%)',
            border: '1px solid rgba(224, 194, 146, 0.24)',
            boxShadow:
              '0 18px 38px -14px rgba(24, 16, 10, 0.45), inset 0 1px 0 rgba(255, 240, 214, 0.14)',
          }}
        >
          <div className="flex items-center justify-between px-1 text-[#efe5d5]">
            <div className="flex items-center gap-1.5 text-[11px] font-medium">
              <span className="w-2 h-2 rounded-full bg-[#7db88e]" />
              <span>胡桃木拼图盘 · 共 {tiles.length} 块</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenReplay}
                className="hit-expand px-2.5 py-1.5 rounded-full text-[11px] bg-white/10 hover:bg-white/15 inline-flex items-center gap-1 transition"
              >
                <Film className="w-3 h-3" />
                <span>回放</span>
              </button>
              <button
                type="button"
                onClick={onOpenBooklet}
                className="hit-expand px-2.5 py-1.5 rounded-full text-[11px] bg-white/10 hover:bg-white/15 inline-flex items-center gap-1 transition"
              >
                <BookOpen className="w-3 h-3" />
                <span>册子</span>
              </button>
              <button
                type="button"
                onClick={onEditPlan}
                aria-label="编辑计划"
                className="hit-expand w-7 h-7 rounded-full bg-white/10 hover:bg-white/15 inline-flex items-center justify-center transition"
              >
                <Pencil className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Recessed Stone Socket Grid */}
          <div
            className="grid gap-1.5 p-2 rounded-[18px]"
            style={{
              gridTemplateColumns: `repeat(${trayCols}, minmax(0, 1fr))`,
              backgroundColor: 'rgba(12, 8, 5, 0.42)',
              boxShadow: 'inset 0 2px 8px rgba(0,0,0,0.45)',
            }}
          >
            {tiles.map((tile, idx) => {
              const tileLit = tile.status === 'lit' || tile.status === 'sealed';
              const tileToday = tile.dateKey === today;
              const tileMissed = tile.status === 'missed';
              const selected = idx === safeIdx;
              const tileGlaze = SLAB_GLAZES[tile.tileIndex % SLAB_GLAZES.length];
              const sliceBg =
                tileLit && plan.coverImageDataUrl
                  ? getPuzzleSliceStyle({
                      imageDataUrl: plan.coverImageDataUrl,
                      tileIndex: tile.tileIndex,
                      rows: plan.gridRows,
                      cols: plan.gridCols,
                    })
                  : undefined;

              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={() => {
                    if (selected) {
                      onSelectTile(tile);
                    } else {
                      goIndex(idx);
                    }
                  }}
                  className="relative aspect-[3/4] rounded-[10px] flex flex-col items-center justify-between p-1.5 transition-transform duration-200 active:scale-95 overflow-hidden"
                  style={{
                    background: sliceBg
                      ? undefined
                      : tileLit
                        ? tileGlaze.bg
                        : tileToday
                          ? 'linear-gradient(155deg, #fffaf0 0%, #f1e3c8 100%)'
                          : tileMissed
                            ? 'linear-gradient(155deg, #4b2d28 0%, #36201c 100%)'
                            : 'linear-gradient(155deg, #e7dfd1 0%, #d4c9b7 100%)',
                    backgroundImage: sliceBg?.backgroundImage,
                    backgroundSize: sliceBg?.backgroundSize,
                    backgroundPosition: sliceBg?.backgroundPosition,
                    color: tileLit
                      ? '#faf5eb'
                      : tileMissed
                        ? '#f2b8ad'
                        : '#2a2119',
                    transform: selected ? 'translateY(-2px) scale(1.04)' : undefined,
                    boxShadow: selected
                      ? '0 0 0 2px #f4d699, 0 8px 16px -4px rgba(0,0,0,0.6)'
                      : tileToday
                        ? '0 0 0 1.5px rgba(229, 184, 105, 0.85), 0 3px 6px rgba(0,0,0,0.35)'
                        : '0 2px 5px rgba(0,0,0,0.38), inset 0 1px 0 rgba(255,255,255,0.28)',
                  }}
                >
                  <span
                    className={`text-[10px] font-mono font-semibold tabular-nums leading-none ${
                      sliceBg ? 'px-1 py-0.5 rounded bg-black/45 text-white' : ''
                    }`}
                  >
                    {String(tile.tileIndex + 1).padStart(2, '0')}
                  </span>

                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{
                      backgroundColor: tileLit
                        ? '#dfc48c'
                        : tileToday
                          ? '#d49a45'
                          : tileMissed
                            ? '#e28f82'
                            : 'rgba(42, 33, 25, 0.18)',
                    }}
                  />
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
