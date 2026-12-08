import Dexie, { type EntityTable } from 'dexie';
import type {
  BookChunk,
  BookRecord,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
  UserMemory,
} from '../types/domino';

export class DominoReadDB extends Dexie {
  books!: EntityTable<BookRecord, 'id'>;
  bookChunks!: EntityTable<BookChunk, 'id'>;
  puzzles!: EntityTable<Puzzle, 'id'>;
  userMemories!: EntityTable<UserMemory, 'id'>;
  readingPlans!: EntityTable<ReadingPlan, 'id'>;
  dominoTiles!: EntityTable<DominoTile, 'id'>;
  dailyThoughtSnapshots!: EntityTable<DailyThoughtSnapshot, 'id'>;
  canvasNodes!: EntityTable<CanvasNodeRecord, 'id'>;
  canvasEdges!: EntityTable<CanvasEdgeRecord, 'id'>;
  canvasStrokes!: EntityTable<CanvasStrokeRecord, 'id'>;

  constructor() {
    super('DominoReadDB');

    this.version(1).stores({
      books: 'id, format, updatedAt, deletedAt',
      readingPlans: 'id, status, updatedAt, deletedAt',
      dominoTiles: 'id, &[planId+tileIndex], planId, dateKey, status',
      dailyThoughtSnapshots: 'id, tileId, dateKey, createdAt',
    });

    this.version(2).stores({
      books: 'id, format, ragStatus, updatedAt, deletedAt',
      bookChunks: 'id, bookId, chapterIndex',
      puzzles: 'id, bookId, dateKey, chapterIndex, createdAt',
      userMemories: 'id, category, updatedAt',
      readingPlans: 'id, status, updatedAt, deletedAt',
      dominoTiles: 'id, &[planId+tileIndex], planId, dateKey, status',
      dailyThoughtSnapshots: 'id, tileId, dateKey, createdAt',
    });

    this.version(3).stores({
      books: 'id, format, category, ragStatus, lastReadAt, updatedAt, deletedAt',
      bookChunks: 'id, bookId, chapterIndex',
      puzzles: 'id, bookId, dateKey, chapterIndex, createdAt',
      userMemories: 'id, category, updatedAt',
      readingPlans: 'id, status, updatedAt, deletedAt',
      dominoTiles: 'id, &[planId+tileIndex], planId, dateKey, status',
      dailyThoughtSnapshots: 'id, tileId, dateKey, createdAt',
    });

    this.version(4).stores({
      books: 'id, format, category, ragStatus, lastReadAt, updatedAt, deletedAt',
      bookChunks: 'id, bookId, chapterIndex',
      puzzles: 'id, bookId, dateKey, chapterIndex, *tags, createdAt',
      userMemories: 'id, category, updatedAt',
      readingPlans: 'id, status, archivedAt, updatedAt, deletedAt',
      dominoTiles: 'id, &[planId+tileIndex], planId, dateKey, status',
      dailyThoughtSnapshots: 'id, tileId, dateKey, createdAt',
    });

    this.version(5).stores({
      books: 'id, format, category, ragStatus, lastReadAt, updatedAt, deletedAt',
      bookChunks: 'id, bookId, chapterIndex',
      puzzles: 'id, bookId, dateKey, chapterIndex, *tags, createdAt',
      userMemories: 'id, category, updatedAt',
      readingPlans: 'id, status, archivedAt, updatedAt, deletedAt',
      dominoTiles: 'id, &[planId+tileIndex], planId, dateKey, status',
      dailyThoughtSnapshots: 'id, tileId, dateKey, createdAt',
      canvasNodes: 'id, type, puzzleId, bookId, tileId, updatedAt, deletedAt',
      canvasEdges: 'id, fromNodeId, toNodeId, updatedAt, deletedAt',
      canvasStrokes: 'id, tool, updatedAt, deletedAt',
    });
  }
}

export const db = new DominoReadDB();

let suppressDirtyDepth = 0;
let dirtyQueued = false;
const mutationListeners = new Set<() => void>();

function notifyLocalMutation(): void {
  if (suppressDirtyDepth > 0 || dirtyQueued) return;
  dirtyQueued = true;
  queueMicrotask(() => {
    dirtyQueued = false;
    for (const listener of mutationListeners) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  });
}

/**
 * Executes a DB operation (e.g. initial seed, cloud pull, clear-all) without marking
 * local state as dirty (`cloudPending`).
 */
export async function runWithoutDirtyTracking<T>(fn: () => Promise<T>): Promise<T> {
  suppressDirtyDepth += 1;
  try {
    return await fn();
  } finally {
    suppressDirtyDepth = Math.max(0, suppressDirtyDepth - 1);
  }
}

export function subscribeLocalMutations(listener: () => void): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

const SYNCED_TABLES = [
  db.books,
  db.readingPlans,
  db.dominoTiles,
  db.dailyThoughtSnapshots,
  db.puzzles,
  db.userMemories,
  db.canvasNodes,
  db.canvasEdges,
  db.canvasStrokes,
] as const;

for (const table of SYNCED_TABLES) {
  table.hook('creating', () => {
    notifyLocalMutation();
  });
  table.hook('updating', () => {
    notifyLocalMutation();
  });
  table.hook('deleting', () => {
    notifyLocalMutation();
  });
}
