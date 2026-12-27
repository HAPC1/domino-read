import type { CSSProperties } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  BookOpenCheck,
  Check,
  CheckCircle2,
  Download,
  ImagePlus,
  Layers,
  RotateCw,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import { generateBookSummaryFromPuzzles } from '../../services/ai';
import { playDominoClack, playPuzzleDropThud } from '../../services/sound';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord, Puzzle } from '../../types/domino';
import { formatDateTime } from '../../utils/date';
import { downloadPosterDataUrl, exportBookEpiloguePoster } from '../../utils/poster';
import { useModalA11y } from '../../hooks/useModalA11y';
import { compressAndCropPlanImage, getPuzzleSliceStyle } from '../../utils/puzzle';

interface BookEpiloguePuzzlePageProps {
  book: BookRecord;
  puzzles: Puzzle[];
  onBackToBook: () => void;
  onBookUpdated: () => Promise<void>;
  onToast: (msg: string) => void;
}

const MORANDI_PALETTES = [
  {
    name: '抹茶晨雾',
    colors: [
      '#e6efe9', '#cfe1d5', '#8fb89d', '#d8e8dd',
      '#b6d2bf', '#7aa78a', '#eaf2ed', '#c2dac9',
      '#9bc2a8', '#ddebe1', '#aacab4', '#6d9b7e',
      '#eff5f1', '#cadfce', '#a2c6ae', '#83ae92',
    ],
  },
  {
    name: '晴空雾蓝',
    colors: [
      '#e5eef6', '#cde0f0', '#8ab4d8', '#d6e6f3',
      '#b3cfe8', '#72a1ca', '#ebf2f8', '#c0d9ee',
      '#98bee0', '#dce9f4', '#a7c8e5', '#6594be',
      '#eef4f9', '#c7dced', '#9fc2e2', '#7da9cf',
    ],
  },
  {
    name: '奶油暖米',
    colors: [
      '#f6f0df', '#efe3c2', '#e6c982', '#f2e8ce',
      '#ead8a6', '#d8b766', '#f8f4e8', '#ecdfba',
      '#e1c57d', '#f4ebd4', '#e8d49c', '#cfa953',
      '#faf6ed', '#eee1be', '#e4ca89', '#d7b86a',
    ],
  },
  {
    name: '柔雾蜜桃',
    colors: [
      '#f5e7e4', '#ecd2cc', '#dfa197', '#f0dcd7',
      '#e6bfb7', '#d18a7f', '#f8eeec', '#eac9c2',
      '#dc9d92', '#f3e2de', '#e4b7ae', '#c87e73',
      '#faf2f0', '#edd0ca', '#e0a99f', '#d39085',
    ],
  },
  {
    name: '五色莫兰迪',
    colors: [
      '#8fb89d', '#8ab4d8', '#e6c982', '#b5a8d5',
      '#dfa197', '#a8ccb4', '#a5c6e3', '#edd69d',
      '#c7bce0', '#e8b9b1', '#7ca78c', '#79a5cb',
      '#dcc078', '#a495c9', '#d49186', '#bfd8c7',
    ],
  },
];

function computeAdaptiveGridSize(puzzleCount: number): 2 | 3 | 4 {
  if (puzzleCount <= 4) return 2;
  if (puzzleCount <= 9) return 3;
  return 4;
}

function makeShuffledOrder(tileCount: number): number[] {
  const arr = Array.from({ length: tileCount }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  if (arr.length >= 2 && arr.every((v, idx) => v === idx)) {
    [arr[0], arr[1]] = [arr[1], arr[0]];
  }
  return arr;
}

export function BookEpiloguePuzzlePage({
  book,
  puzzles,
  onBackToBook,
  onBookUpdated,
  onToast,
}: BookEpiloguePuzzlePageProps) {
  const { aiConfig } = useAppStore();

  const adaptiveGridSize = useMemo(
    () => computeAdaptiveGridSize(puzzles.length),
    [puzzles.length],
  );
  const [gridOverride, setGridOverride] = useState<2 | 3 | 4 | null>(() => {
    if (
      book.epilogueGridSize === 2 ||
      book.epilogueGridSize === 3 ||
      book.epilogueGridSize === 4
    ) {
      return book.epilogueGridSize;
    }
    return null;
  });

  const gridSize: 2 | 3 | 4 = gridOverride ?? adaptiveGridSize;
  const tileCount = gridSize * gridSize;

  const [mode, setMode] = useState<'flip' | 'play'>('flip');
  const [flippedSet, setFlippedSet] = useState<Set<number>>(() => new Set());
  const [cascadingFlip, setCascadingFlip] = useState(false);
  const [dropCycle, setDropCycle] = useState(0);
  const [selectedPuzzle, setSelectedPuzzle] = useState<Puzzle | null>(null);

  // Interactive swap-puzzle game state
  const [boardOrder, setBoardOrder] = useState<number[]>(() =>
    makeShuffledOrder(tileCount),
  );
  const [pickedSlot, setPickedSlot] = useState<number | null>(null);
  const [snappedSlots, setSnappedSlots] = useState<Set<number>>(() => new Set());
  const [lockedInSlots, setLockedInSlots] = useState<Set<number>>(() => new Set());
  const [justSolved, setJustSolved] = useState(false);

  // Embedded Book Summary state (bidirectional with CardsView)
  const [summaryDraft, setSummaryDraft] = useState(book.bookSummary ?? '');
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [summaryProgress, setSummaryProgress] = useState<{ done: number; total: number } | null>(null);
  const [savingSummary, setSavingSummary] = useState(false);
  const [posterPreview, setPosterPreview] = useState<{ dataUrl: string; filename: string } | null>(null);
  const posterDialogRef = useModalA11y<HTMLDivElement>(!!posterPreview, () => setPosterPreview(null));

  useEffect(() => {
    setSummaryDraft(book.bookSummary ?? '');
  }, [book.id, book.bookSummary]);

  // Staggered ceramic thud sound when collected puzzle tiles drop into recessed slots
  useEffect(() => {
    if (mode !== 'flip') return;
    const count = Math.min(puzzles.length, tileCount);
    if (count === 0) return;
    const timers: number[] = [];
    for (let i = 0; i < count; i++) {
      timers.push(
        window.setTimeout(() => {
          playPuzzleDropThud(i);
        }, 145 + i * 75),
      );
    }
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [mode, dropCycle, tileCount, puzzles.length, book.id]);

  // Keep game board length synced when adaptive or selected gridSize changes
  useEffect(() => {
    setBoardOrder(makeShuffledOrder(tileCount));
    setPickedSlot(null);
    setFlippedSet(new Set());
    setSnappedSlots(new Set());
    setJustSolved(false);
  }, [tileCount, book.id]);

  const paletteIdx = book.epiloguePaletteIndex ?? 4;
  const activePalette = MORANDI_PALETTES[paletteIdx % MORANDI_PALETTES.length];
  const isSolved = useMemo(
    () =>
      boardOrder.length === tileCount &&
      boardOrder.every((tileIdx, slotIdx) => tileIdx === slotIdx),
    [boardOrder, tileCount],
  );

  const summaryDirty = summaryDraft !== (book.bookSummary ?? '');
  const allFlipped = flippedSet.size >= tileCount;

  function handleTileGlintMove(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === 'touch') return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * 100;
    const py = ((e.clientY - rect.top) / rect.height) * 100;
    el.style.setProperty('--mx', `${px.toFixed(1)}%`);
    el.style.setProperty('--my', `${py.toFixed(1)}%`);
  }

  function handleCascadeFlipAll() {
    setCascadingFlip(true);
    const shouldOpen = !allFlipped;
    if (shouldOpen) {
      setFlippedSet(new Set(Array.from({ length: tileCount }, (_, i) => i)));
    } else {
      setFlippedSet(new Set());
    }
    Array.from({ length: tileCount }, (_, idx) => {
      window.setTimeout(() => playDominoClack(idx), idx * 55);
    });
    window.setTimeout(() => setCascadingFlip(false), tileCount * 55 + 480);
  }

  async function handleSelectGridSize(next: 2 | 3 | 4 | null) {
    setGridOverride(next);
    const resolved = next ?? adaptiveGridSize;
    await db.books.update(book.id, {
      epilogueGridSize: next ?? undefined,
      updatedAt: Date.now(),
    });
    await onBookUpdated();
    playDominoClack(resolved);
  }

  async function handleUploadImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressAndCropPlanImage(file, gridSize, gridSize);
      await db.books.update(book.id, {
        epilogueImageDataUrl: dataUrl,
        epilogueGridSize: gridSize,
        updatedAt: Date.now(),
      });
      await onBookUpdated();
      playDominoClack(3);
      onToast(`已导入本书专属 ${gridSize}×${gridSize} 终章拼图底图`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      e.target.value = '';
    }
  }

  async function handleSelectPalette(idx: number) {
    await db.books.update(book.id, {
      epiloguePaletteIndex: idx,
      epilogueImageDataUrl: undefined,
      updatedAt: Date.now(),
    });
    await onBookUpdated();
    playDominoClack(idx);
  }

  async function handleClearImage() {
    await db.books.update(book.id, {
      epilogueImageDataUrl: undefined,
      updatedAt: Date.now(),
    });
    await onBookUpdated();
    onToast('已切回默认莫兰迪色盘');
  }

  function handleSwapSlot(slotIdx: number) {
    if (pickedSlot === null) {
      setPickedSlot(slotIdx);
      playDominoClack(1);
      return;
    }
    if (pickedSlot === slotIdx) {
      setPickedSlot(null);
      return;
    }
    const fromSlot = pickedSlot;
    const next = [...boardOrder];
    [next[fromSlot], next[slotIdx]] = [next[slotIdx], next[fromSlot]];
    setBoardOrder(next);
    setPickedSlot(null);
    setSnappedSlots(new Set([fromSlot, slotIdx]));
    const newlyLocked = new Set<number>();
    if (next[slotIdx] === slotIdx) newlyLocked.add(slotIdx);
    if (next[fromSlot] === fromSlot) newlyLocked.add(fromSlot);
    setLockedInSlots(newlyLocked);

    window.setTimeout(() => {
      setSnappedSlots(new Set());
      setLockedInSlots(new Set());
    }, 520);

    playPuzzleDropThud(newlyLocked.size > 0 ? 5 : 2);

    if (next.every((v, i) => v === i)) {
      setJustSolved(true);
      // Play rising ceramic celebratory chord
      [2, 4, 5, 7].forEach((note, idx) => {
        window.setTimeout(() => playDominoClack(note), idx * 95);
      });
      const now = Date.now();
      void db.books
        .update(book.id, {
          epilogueSolvedAt: now,
          epilogueGridSize: gridSize,
          updatedAt: now,
        })
        .then(() => onBookUpdated());
      onToast('终章拼图已完整拼成！已记录完成时刻');
    }
  }

  async function handleGenerateSummary() {
    setGeneratingSummary(true);
    setSummaryProgress({ done: 0, total: 0 });
    try {
      const generated = await generateBookSummaryFromPuzzles(
        aiConfig,
        book.title,
        puzzles,
        (done, total) => setSummaryProgress({ done, total }),
      );
      setSummaryDraft(generated);
      await db.books.update(book.id, {
        bookSummary: generated,
        updatedAt: Date.now(),
      });
      await onBookUpdated();
      playDominoClack(5);
      onToast('已根据本书拼图生成并保存书末大总结');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '生成书末总结失败');
    } finally {
      setGeneratingSummary(false);
      setSummaryProgress(null);
    }
  }

  async function handleSaveSummary() {
    setSavingSummary(true);
    try {
      await db.books.update(book.id, {
        bookSummary: summaryDraft,
        updatedAt: Date.now(),
      });
      await onBookUpdated();
      onToast('书末总结已保存并同步至思考卡片页');
    } finally {
      setSavingSummary(false);
    }
  }

  async function handleExportPoster() {
    if (summaryDirty) {
      await db.books.update(book.id, {
        bookSummary: summaryDraft,
        updatedAt: Date.now(),
      });
      await onBookUpdated();
    }
    const tags = Array.from(new Set(puzzles.flatMap((p) => p.tags)));
    const result = exportBookEpiloguePoster({
      title: book.title,
      author: book.author,
      totalChars: book.totalChars,
      puzzleCount: puzzles.length,
      tags,
      summary: summaryDraft,
    });
    if (result) {
      setPosterPreview(result);
      onToast('海报已生成，可在预览中保存到相册');
    } else {
      onToast('海报导出失败，请重试');
    }
  }

  const gridColClass =
    gridSize === 2
      ? 'grid-cols-2'
      : gridSize === 4
        ? 'grid-cols-4'
        : 'grid-cols-3';

  return (
    <div
      className="relative w-full h-dvh overflow-y-auto px-5 sm:px-10 py-6 pb-20 flex flex-col items-center"
      style={{
        paddingTop: 'max(var(--safe-top), 20px)',
        backgroundColor: 'var(--paper-bg, var(--bg))',
        color: 'var(--paper-fg, var(--text))',
      }}
    >
      {/* Palette-Matched Ambient Gallery Light Field */}
      <div
        className="pointer-events-none fixed -top-24 left-1/2 -translate-x-1/2 w-[520px] h-[300px] rounded-full blur-3xl ambient-aura opacity-45"
        style={{
          background: `radial-gradient(circle, ${activePalette.colors[2]}55 0%, ${activePalette.colors[0]}33 55%, transparent 78%)`,
        }}
      />

      <div className="relative z-[1] w-full max-w-3xl space-y-6">
        {/* Top bar */}
        <div className="spring-enter flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToBook}
            className="btn-ghost px-3.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>回到正文</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {/* Adaptive grid size indicator / selector */}
            <div
              className="inline-flex p-0.5 rounded-full border text-[11px]"
              style={{
                backgroundColor: 'var(--surface-2)',
                borderColor: 'var(--border)',
              }}
              title="按本书拼图数量自动匹配网格，也可手动切换"
            >
              <button
                type="button"
                onClick={() => void handleSelectGridSize(null)}
                className="px-2.5 py-1 rounded-full transition"
                style={
                  gridOverride === null
                    ? {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--text)',
                        fontWeight: 600,
                      }
                    : { color: 'var(--text-muted)' }
                }
              >
                自动({adaptiveGridSize}×{adaptiveGridSize})
              </button>
              {([2, 3, 4] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => void handleSelectGridSize(sz)}
                  className="px-2 py-1 rounded-full font-mono transition"
                  style={
                    gridOverride === sz
                      ? {
                          backgroundColor: 'var(--surface)',
                          color: 'var(--text)',
                          fontWeight: 600,
                        }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  {sz}×{sz}
                </button>
              ))}
            </div>

            <div
              className="inline-flex p-1 rounded-full border"
              style={{
                backgroundColor: 'var(--surface-2)',
                borderColor: 'var(--border)',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  playDominoClack(1);
                  setMode('flip');
                }}
                className="px-3.5 py-1 rounded-full text-xs transition"
                style={
                  mode === 'flip'
                    ? {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--text)',
                        fontWeight: 600,
                      }
                    : { color: 'var(--text-muted)' }
                }
              >
                翻面欣赏
              </button>
              <button
                type="button"
                onClick={() => {
                  playDominoClack(3);
                  setMode('play');
                }}
                className="px-3.5 py-1 rounded-full text-xs transition"
                style={
                  mode === 'play'
                    ? {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--text)',
                        fontWeight: 600,
                      }
                    : { color: 'var(--text-muted)' }
                }
              >
                动手拼图
              </button>
            </div>
          </div>
        </div>

        {/* Title & Book Epilogue Header */}
        <div
          className="spring-enter text-center space-y-1.5"
          style={{ '--stagger': '50ms' } as CSSProperties}
        >
          <div
            className="text-[11px] font-mono uppercase tracking-[0.2em]"
            style={{ color: 'var(--text-muted)' }}
          >
            EPILOGUE PUZZLE · {gridSize}×{gridSize} 终章仪式
          </div>
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight">
            《{book.title}》
          </h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            已凝聚 {puzzles.length} 块思考拼图
            {puzzles.length > tileCount
              ? `（当前网格展示前 ${tileCount} 块代表拼图）`
              : ` · 适配 ${gridSize}×${gridSize} 陶瓷拼图墙`}
            {book.epilogueSolvedAt
              ? ` · 拼合完成于 ${formatDateTime(book.epilogueSolvedAt)}`
              : ''}
          </p>
        </div>

        {/* Main Double-Bezel Museum Ceramic Puzzle Board (2×2 / 3×3 / 4×4) */}
        <div
          className="spring-enter max-w-md mx-auto w-full space-y-3"
          style={{ '--stagger': '100ms' } as CSSProperties}
        >
          <div className="bezel-tray rounded-[30px]">
            <div className="bezel-core relative rounded-[22px] p-3 sm:p-3.5 overflow-hidden">
              {mode === 'flip' ? (
                <div
                  key={`flip-${book.id}-${gridSize}-${dropCycle}`}
                  className={`grid ${gridColClass} gap-2.5`}
                >
                  {Array.from({ length: tileCount }, (_, idx) => {
                    const puzzle = puzzles[idx];
                    const isLit = Boolean(puzzle);
                    const isFlipped = flippedSet.has(idx);
                    const tileColor = activePalette.colors[idx % activePalette.colors.length];

                    return (
                      <div
                        key={idx}
                        className="relative aspect-square rounded-[16px]"
                        style={{
                          backgroundColor: 'color-mix(in srgb, var(--surface-2) 72%, transparent)',
                          boxShadow: 'inset 0 2px 6px rgba(24, 24, 27, 0.06)',
                        }}
                      >
                        {/* Expanding Lock-in Halo Ring as collected ceramic piece lands */}
                        {isLit && (
                          <motion.div
                            initial={{ scale: 0.72, opacity: 0 }}
                            animate={{ scale: [0.72, 1.12, 1.2], opacity: [0, 0.55, 0] }}
                            transition={{
                              delay: 0.14 + idx * 0.075,
                              duration: 0.55,
                              ease: 'easeOut',
                            }}
                            className="pointer-events-none absolute inset-0 rounded-[16px] border-2"
                            style={{ borderColor: tileColor }}
                          />
                        )}

                        <motion.button
                          type="button"
                          initial={
                            isLit
                              ? {
                                  y: -74,
                                  scale: 1.12,
                                  rotate: idx % 2 === 0 ? -3.5 : 3.5,
                                  opacity: 0,
                                }
                              : { scale: 0.96, opacity: 0 }
                          }
                          animate={{ y: 0, scale: 1, rotate: 0, opacity: 1 }}
                          transition={
                            isLit
                              ? {
                                  type: 'spring',
                                  stiffness: 430,
                                  damping: 22,
                                  mass: 1.2,
                                  delay: idx * 0.075,
                                }
                              : { duration: 0.3, delay: idx * 0.025 }
                          }
                          whileTap={{ scale: 0.96 }}
                          onPointerMove={handleTileGlintMove}
                          onClick={() => {
                            playDominoClack(idx);
                            setFlippedSet((prev) => {
                              const next = new Set(prev);
                              if (next.has(idx)) next.delete(idx);
                              else next.add(idx);
                              return next;
                            });
                            if (puzzle) setSelectedPuzzle(puzzle);
                          }}
                          className="domino-scene relative w-full h-full text-left group focus:outline-none"
                        >
                          <div
                            className="domino-flipper relative w-full h-full"
                            style={{
                              transform: isFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
                              transitionDelay: cascadingFlip ? `${idx * 55}ms` : '0ms',
                            }}
                          >
                            {/* Front Ceramic Face */}
                            <div
                              className={`domino-face absolute inset-0 rounded-[16px] overflow-hidden border p-2.5 flex flex-col justify-between ${
                                isLit ? 'domino-tactile' : 'border-dashed opacity-75 hover:opacity-95'
                              }`}
                              style={{
                                backgroundColor: isLit ? 'var(--surface)' : 'var(--surface-2)',
                                borderColor: isLit ? 'var(--border-strong)' : 'var(--border)',
                              }}
                            >
                              <div className="ceramic-glint" />
                              <div className="relative z-[3] flex items-center justify-between">
                                <span className="text-[10px] font-mono opacity-65">
                                  {String(idx + 1).padStart(2, '0')}
                                </span>
                                <span
                                  className="w-2 h-2 rounded-full"
                                  style={{
                                    backgroundColor: isLit ? tileColor : 'var(--border-strong)',
                                    boxShadow: isLit ? `0 0 8px ${tileColor}` : undefined,
                                  }}
                                />
                              </div>
                              <div
                                className={`relative z-[3] ${gridSize === 4 ? 'text-[10px]' : 'text-[11px]'} font-medium line-clamp-2 leading-snug`}
                              >
                                {puzzle ? puzzle.topicTitle : '待凝聚拼图'}
                              </div>
                            </div>

                            {/* Back Artwork Slice / Luminous Morandi Glaze */}
                            <div
                              className="domino-face-back absolute inset-0 rounded-[16px] overflow-hidden border p-2.5 flex flex-col justify-between domino-tactile"
                              style={
                                book.epilogueImageDataUrl
                                  ? {
                                      ...getPuzzleSliceStyle({
                                        imageDataUrl: book.epilogueImageDataUrl,
                                        tileIndex: idx,
                                        rows: gridSize,
                                        cols: gridSize,
                                      }),
                                      borderColor: 'var(--border-strong)',
                                    }
                                  : {
                                      backgroundColor: tileColor,
                                      borderColor: 'var(--border-strong)',
                                      color: '#18181b',
                                    }
                              }
                            >
                              <div className="ceramic-glint" />
                              {!book.epilogueImageDataUrl && (
                                <>
                                  <div className="relative z-[3] flex items-center justify-between">
                                    <span className="text-[10px] font-mono font-semibold text-black/55">
                                      {String(idx + 1).padStart(2, '0')}
                                    </span>
                                    <Sparkles className="w-3 h-3 text-black/45" />
                                  </div>
                                  <div
                                    className={`relative z-[3] ${gridSize === 4 ? 'text-[10px]' : 'text-[11px]'} font-semibold line-clamp-2 leading-snug text-black/80`}
                                  >
                                    {puzzle ? puzzle.topicTitle : '终章留白'}
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        </motion.button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* Interactive Magnetic Lift & Slam-Drop Puzzle Game with Seamless Fusion on Solve */
                <div className={`relative ${justSolved ? 'epilogue-celebrate' : ''}`}>
                  {isSolved && <div className="epilogue-sheen-sweep" />}
                  <div
                    className={`grid ${gridColClass} transition-all duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      isSolved ? 'gap-0 rounded-[16px] overflow-hidden' : 'gap-2'
                    }`}
                  >
                    {boardOrder.map((origTileIdx, slotIdx) => {
                      const isPicked = pickedSlot === slotIdx;
                      const isCorrect = origTileIdx === slotIdx;
                      const isSnapped = snappedSlots.has(slotIdx);
                      const isNewlyLocked = lockedInSlots.has(slotIdx);
                      const tileColor =
                        activePalette.colors[origTileIdx % activePalette.colors.length];

                      return (
                        <motion.button
                          key={`slot-${slotIdx}`}
                          layout
                          type="button"
                          onPointerMove={handleTileGlintMove}
                          onClick={() => handleSwapSlot(slotIdx)}
                          animate={
                            isPicked
                              ? { y: -10, scale: 1.08, rotate: -1.5, zIndex: 20 }
                              : isSnapped
                                ? { y: [-24, 2, 0], scale: [1.08, 0.96, 1], rotate: 0, zIndex: 5 }
                                : { y: 0, scale: 1, rotate: 0, zIndex: 1 }
                          }
                          transition={
                            isSnapped
                              ? { duration: 0.34, ease: [0.22, 1.32, 0.36, 1] }
                              : { type: 'spring', stiffness: 460, damping: 26, mass: 1.1 }
                          }
                          className={`group relative aspect-square overflow-hidden flex items-center justify-center ${
                            isSolved
                              ? 'rounded-none border-0'
                              : 'rounded-[16px] border-2 domino-tactile'
                          }`}
                          style={{
                            ...(book.epilogueImageDataUrl
                              ? getPuzzleSliceStyle({
                                  imageDataUrl: book.epilogueImageDataUrl,
                                  tileIndex: origTileIdx,
                                  rows: gridSize,
                                  cols: gridSize,
                                })
                              : { backgroundColor: tileColor }),
                            borderColor: isSolved
                              ? 'transparent'
                              : isPicked
                                ? 'var(--text)'
                                : isCorrect
                                  ? 'var(--tint-matcha)'
                                  : 'transparent',
                            boxShadow: isPicked
                              ? '0 22px 38px -10px rgba(24, 24, 27, 0.32), 0 0 0 2px var(--text)'
                              : undefined,
                          }}
                        >
                          <div className="ceramic-glint" />
                          {isNewlyLocked && !isSolved && (
                            <motion.span
                              initial={{ scale: 0.7, opacity: 0.85 }}
                              animate={{ scale: 1.35, opacity: 0 }}
                              transition={{ duration: 0.45, ease: 'easeOut' }}
                              className="pointer-events-none absolute inset-0 rounded-[16px] border-4"
                              style={{ borderColor: 'var(--tint-matcha)' }}
                            />
                          )}
                          {!book.epilogueImageDataUrl && (
                            <span
                              className={`relative z-[3] ${gridSize === 4 ? 'text-xs' : 'text-sm'} font-mono font-semibold text-black/60`}
                            >
                              {String(origTileIdx + 1).padStart(2, '0')}
                            </span>
                          )}
                        </motion.button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Board Sub-Controls (Cascade Flip All & Replay Drop in Flip Mode / Shuffle & Solved Banner in Play Mode) */}
          {mode === 'flip' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1">
              <span style={{ color: 'var(--text-muted)' }}>
                轻点陶瓷翻面看洞察，或重放拼图落槽仪式
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDropCycle((c) => c + 1)}
                  className="btn-ghost px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1 shrink-0"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>重放落槽</span>
                </button>
                <button
                  type="button"
                  onClick={handleCascadeFlipAll}
                  className="btn-ghost px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1.5 shrink-0"
                >
                  <RotateCw className="w-3 h-3" />
                  <span>{allFlipped ? '全部合上' : '级联翻开'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {isSolved && (
                <div
                  className="epilogue-celebrate rounded-2xl px-4 py-3 border flex items-center justify-between gap-2 text-xs"
                  style={{
                    backgroundColor: 'var(--tint-matcha-soft)',
                    borderColor: 'var(--tint-matcha)',
                    color: 'var(--tint-matcha-ink)',
                  }}
                >
                  <div className="flex items-center gap-2 font-medium">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      终章拼图无缝拼合完成！
                      {book.epilogueSolvedAt
                        ? ` (${formatDateTime(book.epilogueSolvedAt)})`
                        : ''}
                    </span>
                  </div>
                  <Sparkles className="w-4 h-4 shrink-0" />
                </div>
              )}

              <div className="flex items-center justify-between text-xs px-1">
                <span style={{ color: 'var(--text-muted)' }}>
                  {isSolved
                    ? '拼图已无缝融合，可导出终章海报留念'
                    : '点击提起一块陶瓷，再点击目标位置磁吸交换'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setBoardOrder(makeShuffledOrder(tileCount));
                    setPickedSlot(null);
                    setJustSolved(false);
                    playDominoClack(2);
                  }}
                  className="btn-ghost px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1 shrink-0"
                >
                  <Shuffle className="w-3 h-3" />
                  <span>重新打乱</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Selected Puzzle Detail Preview */}
        <AnimatePresence mode="wait">
          {mode === 'flip' && selectedPuzzle && (
            <motion.div
              key={selectedPuzzle.id}
              initial={{ y: -14, opacity: 0, scale: 0.98 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 8, opacity: 0, scale: 0.98 }}
              transition={{ type: 'spring', stiffness: 420, damping: 28 }}
              className="panel rounded-[22px] p-4 max-w-md mx-auto space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold flex items-center gap-1.5 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--tint-lilac)' }} />
                  <span className="truncate">{selectedPuzzle.topicTitle}</span>
                </div>
                <span
                  className="text-[10px] font-mono shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {selectedPuzzle.dateKey}
                </span>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {selectedPuzzle.aiSummary}
              </p>
              {selectedPuzzle.insights.length > 0 && (
                <ul className="text-[11px] list-disc pl-4 space-y-0.5 pt-1">
                  {selectedPuzzle.insights.slice(0, 3).map((ins, i) => (
                    <li key={i}>{ins}</li>
                  ))}
                </ul>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Embedded Book Summary Panel (Bidirectional with CardsView) */}
        <div
          className="spring-enter panel rounded-[24px] p-4 sm:p-5 max-w-md mx-auto space-y-3"
          style={{ '--stagger': '160ms' } as CSSProperties}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <BookOpenCheck className="w-4 h-4" style={{ color: 'var(--tint-matcha)' }} />
              <h3 className="text-xs font-semibold">本书终章大总结（同步至尾页海报）</h3>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={generatingSummary}
                onClick={() => void handleGenerateSummary()}
                className="btn-primary px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Sparkles className="w-3 h-3" />
                <span>
                  {generatingSummary
                    ? summaryProgress && summaryProgress.total > 1
                      ? `正在提炼 ${summaryProgress.done}/${summaryProgress.total} 批…`
                      : '生成中…'
                    : 'AI 生成'}
                </span>
              </button>
              <button
                type="button"
                disabled={savingSummary || !summaryDirty}
                onClick={() => void handleSaveSummary()}
                className="btn-ghost px-2.5 py-1 rounded-full text-[11px] inline-flex items-center gap-1 disabled:opacity-45"
              >
                <Check className="w-3 h-3" />
                <span>保存</span>
              </button>
            </div>
          </div>

          <textarea
            rows={4}
            value={summaryDraft}
            onChange={(e) => setSummaryDraft(e.target.value)}
            placeholder="点击「AI 生成」基于本书所有拼图聚类提炼书末总结，或亲手写下你的读后感，导出海报时自动印入尾页..."
            className="input-field w-full px-3 py-2.5 rounded-xl text-xs leading-relaxed"
          />
        </div>

        {/* Custom Image Upload + 5 Default Morandi Palettes + Export Poster */}
        <div
          className="spring-enter panel rounded-[24px] p-4 sm:p-5 max-w-md mx-auto space-y-4"
          style={{ '--stagger': '210ms' } as CSSProperties}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium">自定义底图或默认色盘</span>
            <div className="flex items-center gap-1.5">
              <label className="btn-ghost px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5" />
                <span>{book.epilogueImageDataUrl ? '更换图片' : '导入自定义图'}</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleUploadImage(e)}
                  className="hidden"
                />
              </label>
              {book.epilogueImageDataUrl && (
                <button
                  type="button"
                  onClick={() => void handleClearImage()}
                  className="btn-ghost p-1.5 rounded-full"
                  title="移除自定义图"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            {MORANDI_PALETTES.map((p, idx) => (
              <button
                key={p.name}
                type="button"
                onClick={() => void handleSelectPalette(idx)}
                className="flex-1 py-2 px-1.5 rounded-[14px] border text-center space-y-1.5 transition-all duration-200 active:scale-95 min-w-0"
                style={{
                  borderColor:
                    !book.epilogueImageDataUrl && paletteIdx === idx
                      ? 'var(--text)'
                      : 'var(--border)',
                  backgroundColor: 'var(--surface-2)',
                }}
              >
                <div className="flex items-center justify-center gap-0.5">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: p.colors[0] }} />
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: p.colors[2] }} />
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: p.colors[4] }} />
                </div>
                <div className="text-[10px] truncate">{p.name}</div>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleExportPoster()}
            className="btn-primary group w-full py-2.5 rounded-full text-xs font-medium inline-flex items-center justify-center gap-2"
          >
            <Layers className="w-3.5 h-3.5 transition-transform duration-300 group-hover:-translate-y-0.5" />
            <span>导出终章纪念海报 PNG</span>
          </button>
        </div>
      </div>

      {posterPreview && (
        <div
          ref={posterDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="epilogue-poster-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm"
          onClick={() => setPosterPreview(null)}
        >
          <div
            className="panel w-full max-w-sm rounded-[26px] p-4 space-y-3 max-h-[92dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id="epilogue-poster-title" className="text-sm font-semibold">
                终章纪念海报已生成
              </h3>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setPosterPreview(null)}
                className="w-8 h-8 rounded-full inline-flex items-center justify-center btn-ghost"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div
              className="rounded-2xl overflow-hidden border"
              style={{ borderColor: 'var(--border)' }}
            >
              <img
                src={posterPreview.dataUrl}
                alt={`《${book.title}》终章纪念海报`}
                className="w-full h-auto block"
              />
            </div>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              手机端可长按图片保存到相册；点下方按钮可直接下载 PNG。
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadPosterDataUrl(posterPreview.dataUrl, posterPreview.filename)
                }
                className="btn-primary flex-1 py-2.5 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>保存图片</span>
              </button>
              <button
                type="button"
                onClick={() => setPosterPreview(null)}
                className="btn-ghost px-4 py-2.5 rounded-full text-xs"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
