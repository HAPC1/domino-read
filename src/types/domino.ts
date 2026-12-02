export type BookFormat = 'epub' | 'txt';
export type PlanRevealMode = 'puzzle_image' | 'custom_per_tile';
export type PlanStatus = 'active' | 'completed';
export type TileStatus = 'locked' | 'rest' | 'missed' | 'draft' | 'lit' | 'sealed';
export type RagStatus = 'pending' | 'indexing' | 'ready' | 'error';

export interface BookChapter {
  id: string;
  title: string;
  paragraphs: string[];
  charCount: number;
}

export interface BookRecord {
  id: string;
  title: string;
  author?: string;
  format: BookFormat;
  fileBlob?: Blob;
  chapters: BookChapter[];
  coverDataUrl?: string;
  totalChars: number;
  lastChapterIndex: number;
  readChunkIds: string[];
  ragStatus?: RagStatus;
  bookSummary?: string;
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
  note?: string;
  createdAt: number;
}

export interface ReadingSkill {
  id: string;
  name: string;
  prompt: string;
  isBuiltin?: boolean;
}

export interface ChatTurnSnapshot {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  citations?: PuzzleCitation[];
  memorySources?: Array<{ puzzleId: string; topicTitle: string; dateKey: string }>;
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
}

export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  embeddingModel?: string;
  dailyGoal: number;
}

export interface BackupPayload {
  schemaVersion: number;
  exportedAt: number;
  booksMeta: Omit<BookRecord, 'fileBlob'>[];
  readingPlans: ReadingPlan[];
  dominoTiles: DominoTile[];
  dailyThoughtSnapshots: DailyThoughtSnapshot[];
  puzzles?: Puzzle[];
  userMemories?: UserMemory[];
  readingSkills?: ReadingSkill[];
}
