import type { DominoTile } from '../../types/domino';
import { getPuzzleSliceStyle } from '../../utils/puzzle';

interface DominoCardProps {
  tile: DominoTile;
  rows: number;
  cols: number;
  coverImageDataUrl?: string;
  cascadeDelayMs?: number;
  onClick: (tile: DominoTile) => void;
}

const STATUS_META: Record<
  DominoTile['status'],
  { label: string; dotColor: string }
> = {
  locked: { label: '待开启', dotColor: 'var(--border-strong)' },
  draft: { label: '今日', dotColor: 'var(--accent)' },
  lit: { label: '已点亮', dotColor: 'var(--sage)' },
  sealed: { label: '已封存', dotColor: 'var(--sage)' },
  rest: { label: '休息日', dotColor: '#789ebe' },
  missed: { label: '可补签', dotColor: '#c48686' },
};

export function DominoCard({
  tile,
  rows,
  cols,
  coverImageDataUrl,
  cascadeDelayMs = 0,
  onClick,
}: DominoCardProps) {
  const meta = STATUS_META[tile.status] ?? STATUS_META.locked;
  const isLit =
    tile.status === 'lit' || tile.status === 'sealed' || tile.status === 'rest';
  const flipped = tile.isFlipped || tile.isToppled;
  const puzzleCount = tile.puzzleIds?.length ?? 0;

  return (
    <button
      type="button"
      onClick={() => onClick(tile)}
      className="relative aspect-[3/4] w-full text-left group focus:outline-none"
      style={{ perspective: '1000px' }}
    >
      <div
        className="relative w-full h-full transition-transform duration-500"
        style={{
          transformStyle: 'preserve-3d',
          transform: flipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
          transitionDelay: `${cascadeDelayMs}ms`,
        }}
      >
        {/* Front Face */}
        <div
          className="absolute inset-0 rounded-xl p-2 flex flex-col justify-between border transition"
          style={{
            backfaceVisibility: 'hidden',
            backgroundColor: isLit ? 'var(--surface-2)' : 'var(--surface)',
            borderColor: isLit ? 'var(--accent-border)' : 'var(--border)',
          }}
        >
          <div className="flex items-center justify-between gap-1">
            <span
              className="text-[10px] font-mono font-semibold"
              style={{ color: isLit ? 'var(--accent)' : 'var(--text-muted)' }}
            >
              D{tile.tileIndex + 1}
            </span>
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: meta.dotColor }}
              title={meta.label}
            />
          </div>

          <div className="space-y-0.5">
            <div className="text-[10px] font-medium truncate">{meta.label}</div>
            <div
              className="text-[9px] font-mono truncate"
              style={{ color: 'var(--text-muted)' }}
            >
              {tile.dateKey.slice(5)}
            </div>
          </div>

          <div
            className="text-[9px] font-mono truncate"
            style={{ color: 'var(--text-muted)' }}
          >
            {puzzleCount > 0
              ? `${puzzleCount} 拼图`
              : (tile.readingWords ?? 0) > 0
                ? `${tile.readingWords} 字`
                : '—'}
          </div>
        </div>

        {/* Back Face (Puzzle Slice / Milestone) */}
        <div
          className="absolute inset-0 rounded-xl overflow-hidden border flex flex-col justify-end p-2"
          style={{
            backfaceVisibility: 'hidden',
            transform: 'rotateY(180deg)',
            borderColor: 'var(--accent-border)',
            ...(coverImageDataUrl
              ? getPuzzleSliceStyle({
                  imageDataUrl: coverImageDataUrl,
                  tileIndex: tile.tileIndex,
                  rows,
                  cols,
                })
              : {
                  background:
                    'linear-gradient(145deg, var(--accent-soft), var(--surface-3))',
                }),
          }}
        >
          {!coverImageDataUrl && (
            <div className="text-[10px] font-mono font-semibold" style={{ color: 'var(--accent)' }}>
              D{tile.tileIndex + 1} · {tile.dateKey.slice(5)}
            </div>
          )}
        </div>
      </div>
    </button>
  );
}
