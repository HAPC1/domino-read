export type BookFormat = 'epub' | 'txt' | 'pdf';
export type PlanRevealMode = 'puzzle_image' | 'custom_per_tile';
export type PlanStatus = 'active' | 'completed';
export type TileStatus = 'locked' | 'rest' | 'missed' | 'draft' | 'lit' | 'sealed';
export type RagStatus = 'pending' | 'indexing' | 'ready' | 'error';

export interface BookChapter {
  id: string;
  title: string;
  paragraphs: string[];
  charCount: number;
  /** Local-only compressed inline EPUB illustrations keyed by token ID (e.g. `img_0`), omitted from cloud snapshots */
  images?: Record<string, string>;
}

export interface CloudChapterManifestEntry {
  id: string;
  title: string;
  emittedParagraphCount: number;
  prependedTitle: boolean;
}

export interface BookChapterOutline {
  chapterId: string;
  chapterIndex: number;
  summary: string;
  keyPoints: string[];
  generatedAt: number;
}

export interface BookBookmark {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  pageIndex: number;
  snippet: string;
  createdAt: number;
}

export interface InkStrokePoint {
  /** Normalized 0..1 x coordinate within the annotation canvas */
  nx: number;
  /** Normalized 0..1 y coordinate within the annotation canvas */
  ny: number;
  pressure: number;
}

export interface InkStrokeRecord {
  points: InkStrokePoint[];
  color: string;
  colorKey: HighlightColor;
  tool: 'pen' | 'marker';
}

export interface BookRecord {
  id: string;
  title: string;
  author?: string;
  category?: string;
  format: BookFormat;
  /** Deterministic content key (`sha256:<hex>`) for cloud book text sync */
  contentKey?: string;
  /** Compact chapter boundaries/IDs preserved across devices when full chapters are stored in cloud content */
  cloudChapterManifest?: CloudChapterManifestEntry[];
  fileBlob?: Blob;
  chapters: BookChapter[];
  coverDataUrl?: string;
  /** Compact compressed cover thumbnail (<= 48 KB) preserved in cloud snapshots */
  cloudCoverDataUrl?: string;
  totalChars: number;
  lastChapterIndex: number;
  /** Exact paginated spread/page index within lastChapterIndex */
  lastPageIndex?: number;
  /** Paragraph index anchor for resolution-independent resume jump */
  lastParagraphIndex?: number;
  /** Exact vertical scrollTop offset when reading in scroll mode */
  lastScrollTop?: number;
  /** Timestamp of the user's most recent reading activity on this book */
  lastReadAt?: number;
  /** Saved bookmarks for quick jump-back */
  bookmarks?: BookBookmark[];
  /** Persisted freehand touch/pencil strokes keyed by `${chapterIndex}_${pageIndex}` */
  inkAnnotations?: Record<string, InkStrokeRecord[]>;
  /** AI-generated chapter outlines keyed by chapterId */
  chapterOutlines?: Record<string, BookChapterOutline>;
  readChunkIds: string[];
  /** Persisted idempotent page credit keys (`chapterIdx_pageIdx`) so reopening never double-counts words */
  awardedPageKeys?: string[];
  ragStatus?: RagStatus;
  bookSummary?: string;
  /** Optional custom image uploaded for the end-of-book puzzle page */
  epilogueImageDataUrl?: string;
  /** Optional default Morandi palette index for the end-of-book puzzle page */
  epiloguePaletteIndex?: number;
  /** Persisted adaptive grid size (2, 3, or 4) for the end-of-book puzzle page */
  epilogueGridSize?: number;
  /** Timestamp when the user solved the interactive epilogue puzzle */
  epilogueSolvedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface BookChunk {
  id: string;
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  text: string;
  anchor: string;
  tokens: string[];
  embedding?: number[];
}

export interface PuzzleCitation {
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  quote: string;
  anchor: string;
  sourceType?: 'book' | 'puzzle';
}

export interface Puzzle {
  id: string;
  bookId: string;
  bookTitle: string;
  dateKey: string;
  chapterIndex: number;
  topicTitle: string;
  userAnchorQuote: string;
  aiSummary: string;
  insights: string[];
  citations: PuzzleCitation[];
  tags: string[];
  rawChatTurns: ChatTurnSnapshot[];
  tokens?: string[];
  embedding?: number[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface UserMemory {
  id: string;
  category: 'preference' | 'insight' | 'topic';
  content: string;
  sourcePuzzleIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ReadingPlan {
  id: string;
  title: string;
  gridRows: number;
  gridCols: number;
  totalTiles: number;
  totalDays?: number;
  allowRestDays?: boolean;
  revealMode: PlanRevealMode;
  coverImageDataUrl?: string;
  dailyWordThreshold: number;
  makeupWordThreshold: number;
  makeupWordPool: number;
  dimensions: string[];
  status: PlanStatus;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
  archivedAt?: number | null;
  deletedAt?: number | null;
}

export interface DominoTile {
  id: string;
  planId: string;
  tileIndex: number;
  dateKey: string;
  status: TileStatus;
  completedDimensions: string[];
  puzzleIds?: string[];
  readingWords?: number;
  readingSeconds?: number;
  /** Seconds spent in auto-turn / auto-scroll mode (tracked separately for honest reading stats) */
  autoReadSeconds?: number;
  dailyDigest?: string;
  isToppled?: boolean;
  customBgColor?: string;
  customImageDataUrl?: string;
  isFlipped: boolean;
  createdAt: number;
  updatedAt: number;
}

export type HighlightColor = 'amber' | 'sage' | 'sky' | 'rose';

export interface HighlightItem {
  id: string;
  bookId: string;
  bookTitle: string;
  chapterId?: string;
  color?: HighlightColor;
  text: string;
  /** W3C Web Annotation TextQuoteSelector context (<= 32 chars before quote) for drift-free re-anchoring */
  prefix?: string;
  /** W3C Web Annotation TextQuoteSelector context (<= 32 chars after quote) for drift-free re-anchoring */
  suffix?: string;
  /** Optional paragraph index hint inside the chapter for fast disambiguation */
  paragraphIndex?: number;
  note?: string;
  createdAt: number;
}

export interface HighlightRecord extends HighlightItem {
  dateKey: string;
  snapshotId?: string;
  deletedAt?: number | null;
}

export interface ReadingSkill {
  id: string;
  name: string;
  prompt: string;
  isBuiltin?: boolean;
  category?: string;
  description?: string;
}

export interface ChatTurnSnapshot {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  /** Associates the chat turn with a specific book to keep conversations isolated per book */
  bookId?: string;
  /** Populated once this turn has been sealed into a saved Puzzle */
  puzzleId?: string;
  citations?: PuzzleCitation[];
  memorySources?: Array<{ puzzleId: string; topicTitle: string; dateKey: string }>;
  /** Optional reasoning trace from DeepSeek-R1 / QwQ / o-series models */
  reasoning?: string;
  reasoningMs?: number;
  /** Live response telemetry (TTFT & throughput) */
  ttftMs?: number;
  charsPerSec?: number;
  /** Deterministic zero-token citation grounding audit */
  groundingStatus?: 'grounded' | 'inferred' | 'none';
  groundedCount?: number;
}

export type AICompanionPersona = 'socratic' | 'editor' | 'feynman' | 'literary';
export type AIReplyLength = 'concise' | 'standard' | 'deep';

export interface AIModelProfile {
  id: string;
  name: string;
  providerId?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  fastModel?: string;
  embeddingModel?: string;
}

export interface DailyThoughtSnapshot {
  id: string;
  tileId: string;
  dateKey: string;
  bookIds: string[];
  readingWords: number;
  readingSeconds: number;
  headline: string;
  highlights: HighlightItem[];
  aiSummary: string;
  aiChatSnapshot: ChatTurnSnapshot[];
  userReflection: string;
  sealed?: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Optional lighter/faster model for background extraction (puzzle distill, daily digest, memory) */
  fastModel?: string;
  /** Built-in cloud AI model override when apiKey is empty */
  cloudModel?: string;
  /** Built-in cloud AI fast model override for lightweight tasks */
  cloudFastModel?: string;
  embeddingModel?: string;
  dailyGoal: number;
  /** Reading companion persona & guardrails */
  persona?: AICompanionPersona;
  replyLength?: AIReplyLength;
  antiSpoiler?: boolean;
  antiSlop?: boolean;
  socraticGuard?: boolean;
  collapseReasoning?: boolean;
  chatTemperature?: number;
  extractionTemperature?: number;
  customSystemAddon?: string;
  /** Saved BYOK model profiles for 1-click switching & Eval Lab comparison */
  profiles?: AIModelProfile[];
  activeProfileId?: string;
}

export type CanvasNodeType =
  | 'puzzle'
  | 'note'
  | 'sticker'
  | 'frame'
  | 'quote'
  | 'ai_chat'
  | 'domino'
  | 'book';

export type CanvasCardTone =
  | 'auto'
  | 'cream'
  | 'sage'
  | 'sky'
  | 'lilac'
  | 'butter'
  | 'coral'
  | 'ink';

export type StickerFrameStyle = 'cutout' | 'polaroid' | 'tape' | 'rounded';
export type CanvasEdgeStyle = 'solid' | 'dashed' | 'dotted';
export type CanvasEdgeColor = 'ink' | 'lilac' | 'sage' | 'coral' | 'sky' | 'amber';
export type CanvasInkTool = 'pen' | 'highlighter' | 'arrow';

export interface CanvasNodeRecord {
  id: string;
  type: CanvasNodeType;
  x: number;
  y: number;
  width: number;
  height?: number;
  scale?: number;
  rotation?: number;
  zIndex: number;
  /** References Puzzle.id when type === 'puzzle' */
  puzzleId?: string;
  /** Optional book association (for book hub, puzzle, quote, ai_chat, note) */
  bookId?: string;
  bookTitle?: string;
  /** References DominoTile.id when type === 'domino' */
  tileId?: string;
  planId?: string;
  /** Inline or cached title / content / caption */
  title?: string;
  content?: string;
  caption?: string;
  /** Snapshot turns for AI Chat Thread Card (offline immutable readable) */
  chatTurns?: ChatTurnSnapshot[];
  /** Local Canvas-compressed sticker dataUrl (IndexedDB only, never localStorage) */
  imageDataUrl?: string;
  stickerFrame?: StickerFrameStyle;
  tone?: CanvasCardTone;
  fontStyle?: 'sans' | 'serif' | 'mono';
  collapsed?: boolean;
  flipped?: boolean;
  /** When true, card position/size/rotation are pinned and protected from accidental drag/resize */
  locked?: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface CanvasEdgeRecord {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  label?: string;
  style: CanvasEdgeStyle;
  color: CanvasEdgeColor;
  directed?: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface CanvasStrokePoint {
  x: number;
  y: number;
  p?: number;
}

export interface CanvasStrokeRecord {
  id: string;
  tool: CanvasInkTool;
  color: string;
  width: number;
  points: CanvasStrokePoint[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface BackupPayload {
  schemaVersion: number;
  exportedAt: number;
  booksMeta: Omit<BookRecord, 'fileBlob'>[];
  readingPlans: ReadingPlan[];
  dominoTiles: DominoTile[];
  dailyThoughtSnapshots: DailyThoughtSnapshot[];
  highlights?: HighlightRecord[];
  puzzles?: Puzzle[];
  userMemories?: UserMemory[];
  readingSkills?: ReadingSkill[];
  dailyGoal?: number;
  canvasNodes?: CanvasNodeRecord[];
  canvasEdges?: CanvasEdgeRecord[];
  canvasStrokes?: CanvasStrokeRecord[];
}

export interface CloudSyncedSettings {
  readingSkills?: ReadingSkill[];
  dailyGoal?: number;
}

export const DEFAULT_DAILY_GOAL = 1500;
