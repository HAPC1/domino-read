import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Clock,
  Download,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { playDominoClack } from '../../services/sound';
import type {
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../../types/domino';
import { formatDateTime, formatDurationMinutes } from '../../utils/date';

interface DominoReplayModalProps {
  plan: ReadingPlan;
  tiles: DominoTile[];
  puzzlesById: Map<string, Puzzle>;
  snapshotsByDate: Map<string, DailyThoughtSnapshot>;
  bookTitlesById: Map<string, string>;
  initialSoundEnabled: boolean;
  onClose: () => void;
  onExportPoster: () => void;
  onExportMarkdown: () => void;
}

const SPEEDS = [0.75, 1, 1.5, 2] as const;

const DOT_PALETTE = [
  'var(--tint-matcha)',
  'var(--tint-sky)',
  'var(--tint-butter)',
  'var(--tint-lilac)',
  'var(--tint-coral)',
];

export function DominoReplayModal({
  plan,
  tiles,
  puzzlesById,
  snapshotsByDate,
  bookTitlesById,
  initialSoundEnabled,
  onClose,
  onExportPoster,
  onExportMarkdown,
}: DominoReplayModalProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [soundOn, setSoundOn] = useState(initialSoundEnabled);
  const railRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const speed = SPEEDS[speedIdx];
  const currentTile = tiles[currentIndex] ?? tiles[0];

  // Auto-advance timer when playing
  useEffect(() => {
    if (!playing || tiles.length <= 1) return;
    const intervalMs = Math.round(1400 / speed);
    const timer = window.setInterval(() => {
      setCurrentIndex((prev) => {
        if (prev >= tiles.length - 1) {
          setPlaying(false);
          return prev;
        }
        const next = prev + 1;
        if (soundOn) playDominoClack(next);
        return next;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [playing, speed, soundOn, tiles.length]);

  // Smoothly scroll the filmstrip domino rail to keep active tile centered
  useEffect(() => {
    const el = railRefs.current[currentIndex];
    if (el) {
      el.scrollIntoView({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
  }, [currentIndex]);

  const planStats = useMemo(() => {
    let totalWords = 0;
    let totalSeconds = 0;
    const puzzleSet = new Set<string>();
    for (const t of tiles) {
      const snap = snapshotsByDate.get(t.dateKey);
      totalWords += Math.max(t.readingWords ?? 0, snap?.readingWords ?? 0);
      totalSeconds += Math.max(t.readingSeconds ?? 0, snap?.readingSeconds ?? 0);
      for (const pid of t.puzzleIds ?? []) puzzleSet.add(pid);
    }
    return { totalWords, totalSeconds, totalPuzzles: puzzleSet.size };
  }, [tiles, snapshotsByDate]);

  if (!currentTile) return null;

  const currentSnap = snapshotsByDate.get(currentTile.dateKey);
  const dayPuzzles = (currentTile.puzzleIds ?? [])
    .map((id) => puzzlesById.get(id))
    .filter((p): p is Puzzle => Boolean(p));

  const dayWords = Math.max(
    currentTile.readingWords ?? 0,
    currentSnap?.readingWords ?? 0,
  );
  const daySeconds = Math.max(
    currentTile.readingSeconds ?? 0,
    currentSnap?.readingSeconds ?? 0,
  );

  const dayBookTitles = Array.from(
    new Set([
      ...(currentSnap?.bookIds ?? [])
        .map((id) => bookTitlesById.get(id))
        .filter((t): t is string => Boolean(t)),
      ...dayPuzzles.map((p) => p.bookTitle),
    ]),
  );

  const statusText =
    currentTile.status === 'sealed'
      ? '已封存'
      : currentTile.status === 'lit'
        ? '已点亮'
        : currentTile.status === 'rest'
          ? '休息日'
          : currentTile.status === 'missed'
            ? '待补签'
            : currentTile.status === 'draft'
              ? '进行中'
              : '未开启';

  function handleTogglePlay() {
    if (!playing) {
      if (currentIndex >= tiles.length - 1) {
        setCurrentIndex(0);
        if (soundOn) playDominoClack(0);
      } else if (soundOn) {
        playDominoClack(currentIndex);
      }
      setPlaying(true);
    } else {
      setPlaying(false);
    }
  }

  function stepTo(idx: number) {
    const clamped = Math.max(0, Math.min(tiles.length - 1, idx));
    setCurrentIndex(clamped);
    if (soundOn) playDominoClack(clamped);
  }

  const activeMoodSoft = [
    'var(--tint-matcha-soft)',
    'var(--tint-sky-soft)',
    'var(--tint-butter-soft)',
    'var(--tint-lilac-soft)',
    'var(--tint-coral-soft)',
  ][currentIndex % 5];

  return (
    <div
      className="modal-backdrop-in fixed inset-0 z-50 bg-black/50 backdrop-blur-lg flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="modal-sheet-in panel relative w-full sm:max-w-2xl max-h-[90vh] rounded-t-[30px] sm:rounded-[30px] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Dynamic Cinema Mood Aura shifting with each day */}
        <div
          className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-[420px] h-[220px] rounded-full blur-3xl transition-colors duration-700"
          style={{
            background: `radial-gradient(circle, ${activeMoodSoft} 0%, transparent 72%)`,
          }}
        />

        {/* Header */}
        <div
          className="relative z-[1] px-5 py-4 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--tint-matcha)' }} />
              <h3 className="text-sm font-semibold truncate">
                《{plan.title}》胶片时间轴回放
              </h3>
            </div>
            <p
              className="text-[11px] font-mono tabular-nums mt-0.5 truncate"
              style={{ color: 'var(--text-muted)' }}
            >
              共 {tiles.length} 天 · 累计 {planStats.totalWords} 字 · {planStats.totalPuzzles} 块拼图 ·{' '}
              {formatDurationMinutes(planStats.totalSeconds)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost p-1.5 rounded-lg shrink-0"
            aria-label="关闭回放"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Interactive Domino Filmstrip Rail */}
        <div
          className="px-5 py-3 border-b overflow-x-auto"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-2)' }}
        >
          <div className="flex items-center gap-2 min-w-max py-1">
            {tiles.map((t, idx) => {
              const isCurrent = idx === currentIndex;
              const isPassed = idx < currentIndex;
              const isLit = t.status === 'lit' || t.status === 'sealed';
              const isRest = t.status === 'rest';
              const color = DOT_PALETTE[idx % DOT_PALETTE.length];
              const pCount = t.puzzleIds?.length ?? 0;

              return (
                <button
                  key={t.id}
                  ref={(el) => {
                    railRefs.current[idx] = el;
                  }}
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    stepTo(idx);
                  }}
                  className="w-12 h-16 rounded-xl border flex flex-col items-center justify-between py-1.5 px-1 transition-all duration-500 ease-[cubic-bezier(0.22,1.2,0.36,1)] shrink-0"
                  style={{
                    backgroundColor: isCurrent
                      ? 'var(--surface)'
                      : isLit
                        ? 'var(--surface)'
                        : isRest
                          ? 'var(--tint-sky-soft)'
                          : 'transparent',
                    borderColor: isCurrent
                      ? 'var(--text)'
                      : isLit
                        ? 'var(--border-strong)'
                        : 'var(--border)',
                    boxShadow: isCurrent
                      ? `0 8px 20px -6px ${color}, 0 0 0 1px var(--text)`
                      : isLit
                        ? 'var(--tactile-depth-pressed)'
                        : undefined,
                    transform: isCurrent
                      ? 'translateY(-4px) scale(1.08)'
                      : isPassed
                        ? 'rotate(-16deg) translateY(3px) scale(0.93)'
                        : 'translateY(0) scale(0.98)',
                    opacity: isCurrent ? 1 : isPassed ? 0.68 : 0.88,
                  }}
                >
                  <span className="text-[10px] font-mono font-semibold tabular-nums">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{
                      backgroundColor: isLit
                        ? color
                        : isRest
                          ? 'var(--tint-sky)'
                          : 'var(--border-strong)',
                    }}
                  />
                  <span
                    className="text-[9px] font-mono tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {pCount > 0 ? `${pCount}拼` : t.dateKey.slice(8)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Day Stage with Choreographed Cinema Slide Transition */}
        <div className="relative z-[1] flex-1 overflow-y-auto p-5">
          <div key={currentTile.id} className="replay-stage-enter space-y-4">
          <div className="panel-subtle rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className="text-xs font-mono font-semibold px-2.5 py-0.5 rounded-full"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-ink)',
                  }}
                >
                  Day {currentTile.tileIndex + 1} / {tiles.length}
                </span>
                <span className="text-sm font-semibold font-mono tabular-nums">
                  {currentTile.dateKey}
                </span>
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full"
                  style={{
                    backgroundColor: 'var(--surface)',
                    color: 'var(--text-muted)',
                  }}
                >
                  {statusText}
                </span>
              </div>
              {currentTile.updatedAt > 0 && (
                <span
                  className="text-[10px] font-mono tabular-nums"
                  style={{ color: 'var(--text-muted)' }}
                >
                  记录于 {formatDateTime(currentTile.updatedAt)}
                </span>
              )}
            </div>

            {/* Day headline if available */}
            {currentSnap?.headline && (
              <h4 className="text-base font-semibold tracking-tight">
                {currentSnap.headline}
              </h4>
            )}

            {/* Day numeric metrics */}
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
              <span className="inline-flex items-center gap-1">
                <BookOpen className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
                <span>{dayWords} 字</span>
              </span>
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                <Clock className="w-3.5 h-3.5" style={{ color: 'var(--tint-sky)' }} />
                <span>{formatDurationMinutes(daySeconds)}</span>
              </span>
              <span style={{ color: 'var(--text-muted)' }}>
                拼图 {dayPuzzles.length} 块
              </span>
            </div>

            {/* Books read that day */}
            {dayBookTitles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {dayBookTitles.map((bt) => (
                  <span
                    key={bt}
                    className="text-[11px] px-2.5 py-0.5 rounded-full border"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                    }}
                  >
                    《{bt}》
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Day Puzzles & Quotes */}
          {dayPuzzles.length > 0 ? (
            <div className="space-y-2.5">
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                当日思考拼图与金句
              </div>
              {dayPuzzles.map((p, i) => (
                <div
                  key={p.id}
                  className="panel rounded-2xl p-4 space-y-2"
                  style={{
                    borderLeft: `3px solid ${DOT_PALETTE[i % DOT_PALETTE.length]}`,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">{p.topicTitle}</span>
                    <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                      《{p.bookTitle}》
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {p.aiSummary}
                  </p>
                  {p.insights.length > 0 && (
                    <blockquote
                      className="text-xs px-3 py-2 rounded-xl leading-relaxed"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        color: 'var(--text)',
                      }}
                    >
                      “{p.insights[0]}”
                    </blockquote>
                  )}
                </div>
              ))}
            </div>
          ) : currentSnap?.highlights.length ? (
            <div className="space-y-2">
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                当日摘录金句
              </div>
              {currentSnap.highlights.slice(0, 2).map((h) => (
                <blockquote
                  key={h.id}
                  className="panel-subtle rounded-xl p-3.5 text-xs leading-relaxed"
                >
                  “{h.text}”
                </blockquote>
              ))}
            </div>
          ) : (
            <div
              className="panel-subtle rounded-2xl p-6 text-center text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              {currentTile.status === 'rest'
                ? '这一天选择了无负罪感休息日，让节奏舒缓呼吸。'
                : '这一天尚无保存的拼图金句，静待阅读沉淀。'}
            </div>
          )}
          </div>
        </div>

        {/* Playback Transport Controls & Export Actions */}
        <div
          className="px-5 py-3.5 border-t space-y-3"
          style={{
            borderColor: 'var(--border)',
            backgroundColor: 'var(--surface-2)',
          }}
        >
          {/* Scrubber slider */}
          <input
            type="range"
            min={0}
            max={Math.max(0, tiles.length - 1)}
            value={currentIndex}
            onChange={(e) => {
              setPlaying(false);
              stepTo(Number(e.target.value));
            }}
            className="w-full accent-[var(--accent)] cursor-pointer"
            aria-label="时间轴进度"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Transport Buttons */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  stepTo(0);
                }}
                className="btn-ghost p-2 rounded-xl"
                title="从头开始"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  stepTo(currentIndex - 1);
                }}
                disabled={currentIndex === 0}
                className="btn-ghost p-2 rounded-xl disabled:opacity-40"
                title="前一天"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleTogglePlay}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              >
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{playing ? '暂停' : currentIndex >= tiles.length - 1 ? '重播' : '播放'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  stepTo(currentIndex + 1);
                }}
                disabled={currentIndex >= tiles.length - 1}
                className="btn-ghost p-2 rounded-xl disabled:opacity-40"
                title="后一天"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
                className="btn-ghost px-2.5 py-2 rounded-xl text-[11px] font-mono tabular-nums"
                title="切换播放倍速"
              >
                {speed}x
              </button>
              <button
                type="button"
                onClick={() => setSoundOn((s) => !s)}
                className="btn-ghost p-2 rounded-xl"
                title={soundOn ? '静音' : '开启骨牌音效'}
              >
                {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              </button>
            </div>

            {/* Export Poster & Booklet */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onExportMarkdown}
                className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>知识册 MD</span>
              </button>
              <button
                type="button"
                onClick={onExportPoster}
                className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>结业海报 PNG</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
