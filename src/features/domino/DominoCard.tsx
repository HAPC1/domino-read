import type { CSSProperties } from 'react';
import { memo, useRef } from 'react';
import { DEFAULT_DAILY_GOAL, type DominoTile } from '../../types/domino';
import { getPuzzleSliceStyle } from '../../utils/puzzle';

interface DominoCardProps {
  tile: DominoTile;
  rows: number;
  cols: number;
  dailyWordThreshold?: number;
  coverImageDataUrl?: string;
  cascadeDelayMs?: number;
  isToppling?: boolean;
  isHighlighted?: boolean;
  onClick: (tile: DominoTile) => void;
}

// Tiimo-inspired 5-color low-saturation ceramic tint rotation for lit/sealed tiles
const LIT_TINTS = [
  { dot: 'var(--tint-matcha)', soft: 'var(--tint-matcha-soft)', ink: 'var(--tint-matcha-ink)' },
  { dot: 'var(--tint-sky)', soft: 'var(--tint-sky-soft)', ink: 'var(--tint-sky-ink)' },
  { dot: 'var(--tint-butter)', soft: 'var(--tint-butter-soft)', ink: 'var(--tint-butter-ink)' },
  { dot: 'var(--tint-lilac)', soft: 'var(--tint-lilac-soft)', ink: 'var(--tint-lilac-ink)' },
  { dot: 'var(--tint-coral)', soft: 'var(--tint-coral-soft)', ink: 'var(--tint-coral-ink)' },
];

const PIP_COLORS = [
  'var(--tint-matcha)',
  'var(--tint-sky)',
  'var(--tint-lilac)',
  'var(--tint-coral)',
];

export const DominoCard = memo(function DominoCard({
  tile,
  rows,
  cols,
  dailyWordThreshold = DEFAULT_DAILY_GOAL,
  coverImageDataUrl,
  cascadeDelayMs = 0,
  isToppling = false,
  isHighlighted = false,
  onClick,
}: DominoCardProps) {
  const sceneRef = useRef<HTMLButtonElement | null>(null);

  const isLit = tile.status === 'lit' || tile.status === 'sealed';
  const isRest = tile.status === 'rest';
  const isDraft = tile.status === 'draft';
  const isMissed = tile.status === 'missed';
  const isLocked = tile.status === 'locked';

  const flipped = tile.isFlipped || tile.isToppled;
  const puzzleCount = tile.puzzleIds?.length ?? 0;
  const readingWords = tile.readingWords ?? 0;
  const wordProgressPct = Math.min(
    100,
    Math.round((readingWords / Math.max(100, dailyWordThreshold)) * 100),
  );
  const dayNum = String(tile.tileIndex + 1).padStart(2, '0');
  const tint = LIT_TINTS[tile.tileIndex % LIT_TINTS.length];

  const label = isLit
    ? tile.status === 'sealed'
      ? '已封存'
      : '已点亮'
    : isRest
      ? '休息日'
      : isDraft
        ? '今日'
        : isMissed
          ? '随时可补'
          : '待开启';

  const dotColor = isLit
    ? tint.dot
    : isRest
      ? 'var(--tint-sky)'
      : isDraft
        ? 'var(--tint-matcha)'
        : isMissed
          ? 'var(--tint-coral)'
          : 'var(--border-strong)';

  const frontBg = isLocked
    ? 'color-mix(in srgb, var(--surface-2) 88%, transparent)'
    : isRest
      ? 'var(--tint-sky-soft)'
      : isMissed
        ? 'color-mix(in srgb, var(--surface) 78%, transparent)'
        : 'var(--surface)';

  const frontBorder = isHighlighted
    ? 'var(--text)'
    : isLit
      ? 'var(--border-strong)'
      : isDraft
        ? 'var(--tint-matcha)'
        : isMissed
          ? 'var(--tint-coral)'
          : 'var(--border)';

  const visiblePips = Math.min(4, puzzleCount);

  // Zero-rerender pointer-tracked 3D ceramic tilt & specular glaze glint
  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === 'touch' || isToppling) return;
    const el = sceneRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const tiltY = (px - 0.5) * 14;
    const tiltX = (0.5 - py) * 14;
    el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
    el.style.setProperty('--tilt-x', `${tiltX.toFixed(2)}deg`);
    el.style.setProperty('--tilt-y', `${tiltY.toFixed(2)}deg`);
  }

  function handlePointerLeave() {
    const el = sceneRef.current;
    if (!el) return;
    el.style.setProperty('--tilt-x', '0deg');
    el.style.setProperty('--tilt-y', '0deg');
  }

  // Combine physical domino cascade pitch with pointer-tracked 3D tilt
  const flipTransform = flipped
    ? isToppling
      ? 'rotateY(180deg) rotateX(12deg) scale(0.95)'
      : 'rotateX(var(--tilt-x, 0deg)) rotateY(calc(180deg + var(--tilt-y, 0deg)))'
    : isHighlighted
      ? 'rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg)) translateY(-3px)'
      : 'rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg))';

  return (
    <button
      ref={sceneRef}
      type="button"
      onClick={() => onClick(tile)}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="domino-scene spring-enter relative aspect-[3/4] w-full text-left group focus:outline-none"
      style={
        {
          '--stagger': `${Math.min(tile.tileIndex * 20, 400)}ms`,
        } as CSSProperties
      }
    >
      <div
        className="domino-flipper relative w-full h-full"
        style={{
          transform: flipTransform,
          transitionDelay: `${cascadeDelayMs}ms`,
        }}
      >
        {/* Front Face — Matte Ceramic Domino Tile */}
        <div
          className={`domino-face absolute inset-0 rounded-[18px] p-2 sm:p-2.5 flex flex-col justify-between border overflow-hidden ${
            isMissed ? 'border-dashed' : ''
          } ${isLit || isDraft ? 'domino-tactile' : 'transition hover:opacity-95'}`}
          style={{
            backgroundColor: frontBg,
            borderColor: frontBorder,
            boxShadow: isHighlighted
              ? '0 0 0 2px var(--text), var(--tactile-depth)'
              : isLit
                ? 'var(--tactile-depth)'
                : isDraft
                  ? '0 0 0 1px color-mix(in srgb, var(--tint-matcha) 35%, transparent), var(--tactile-depth)'
                  : undefined,
          }}
        >
          {/* Specular ceramic glaze glint */}
          <div className="ceramic-glint" />

          {/* Top half: mono number + tactile ceramic status pip */}
          <div className="relative z-[3] flex items-center justify-between gap-1">
            <span
              className="text-[11px] font-mono font-semibold tabular-nums tracking-tight"
              style={{
                color: isLit
                  ? 'var(--text)'
                  : isDraft
                    ? 'var(--tint-matcha-ink)'
                    : 'var(--text-muted)',
                opacity: isLocked ? 0.55 : 1,
              }}
            >
              {dayNum}
            </span>
            <span className="relative flex items-center justify-center w-2.5 h-2.5 shrink-0">
              {isDraft && (
                <span
                  className="absolute inset-0 rounded-full animate-ping opacity-50"
                  style={{ backgroundColor: dotColor }}
                />
              )}
              <span
                className="relative w-2 h-2 rounded-full"
                style={{
                  backgroundColor: dotColor,
                  boxShadow: isLit ? `0 0 8px ${dotColor}` : undefined,
                }}
                title={label}
              />
            </span>
          </div>

          {/* Center ceramic divider + micro puzzle pips */}
          <div className="relative z-[3] space-y-1 my-0.5">
            {puzzleCount > 0 && (
              <div
                className="flex items-center gap-0.5"
                title={`当日凝聚 ${puzzleCount} 块思考拼图`}
              >
                {Array.from({ length: visiblePips }, (_, i) => (
                  <span
                    key={i}
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: PIP_COLORS[i % PIP_COLORS.length] }}
                  />
                ))}
                {puzzleCount > 4 && (
                  <span
                    className="text-[8px] font-mono leading-none ml-0.5"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    +{puzzleCount - 4}
                  </span>
                )}
              </div>
            )}
            <div
              className="w-full h-[1px] rounded-full"
              style={{
                backgroundColor: isLit ? tint.soft : 'var(--border)',
              }}
            />
          </div>

          {/* Bottom half: calm status, metric & goal progress bar */}
          <div className="relative z-[3] space-y-1">
            <div className="space-y-0.5">
              <div
                className="text-[10px] font-medium truncate"
                style={{
                  color: isLocked
                    ? 'var(--text-muted)'
                    : isMissed
                      ? 'var(--tint-coral-ink)'
                      : 'var(--text)',
                  opacity: isLocked ? 0.65 : 1,
                }}
              >
                {label}
              </div>
              <div
                className="text-[9px] font-mono tabular-nums truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {puzzleCount > 0 && readingWords > 0
                  ? `${puzzleCount}拼·${readingWords >= 1000 ? `${(readingWords / 1000).toFixed(1)}k` : readingWords}`
                  : puzzleCount > 0
                    ? `${puzzleCount} 拼图`
                    : readingWords > 0
                      ? `${readingWords} 字`
                      : tile.dateKey.slice(5)}
              </div>
            </div>

            {/* Word-goal progress bar */}
            {(isLit || isDraft || readingWords > 0) && (
              <div
                className="h-1 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: 'var(--surface-2)' }}
                title={`字数进度 ${wordProgressPct}% (${readingWords}/${dailyWordThreshold})`}
              >
                <div
                  className="h-full rounded-full transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  style={{
                    width:
                      isLit && wordProgressPct === 0
                        ? '100%'
                        : `${Math.min(100, Math.max(readingWords > 0 ? 14 : 0, isLit ? Math.max(100, wordProgressPct) : wordProgressPct))}%`,
                    backgroundColor: isLit ? tint.dot : 'var(--tint-matcha)',
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {/* Back Face — Puzzle Slice / Ceramic Glaze Milestone */}
        <div
          className="domino-face-back absolute inset-0 rounded-[18px] overflow-hidden border flex flex-col justify-between p-2 sm:p-2.5 domino-tactile"
          style={{
            borderColor: isHighlighted ? 'var(--text)' : 'var(--border-strong)',
            ...(coverImageDataUrl
              ? getPuzzleSliceStyle({
                  imageDataUrl: coverImageDataUrl,
                  tileIndex: tile.tileIndex,
                  rows,
                  cols,
                })
              : {
                  backgroundColor: tint.soft,
                }),
          }}
        >
          <div className="ceramic-glint" />
          {!coverImageDataUrl && (
            <>
              <div className="relative z-[3] flex items-center justify-between">
                <span
                  className="text-[10px] font-mono font-semibold tabular-nums"
                  style={{ color: tint.ink }}
                >
                  {dayNum}
                </span>
                {puzzleCount > 0 && (
                  <span
                    className="text-[9px] font-mono px-1.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--surface) 76%, transparent)',
                      color: tint.ink,
                    }}
                  >
                    {puzzleCount} 拼
                  </span>
                )}
              </div>
              <div
                className="relative z-[3] text-[9px] font-mono tabular-nums truncate"
                style={{ color: tint.ink, opacity: 0.85 }}
              >
                {tile.dateKey.slice(5)}
              </div>
            </>
          )}
        </div>
      </div>
    </button>
  );
});
