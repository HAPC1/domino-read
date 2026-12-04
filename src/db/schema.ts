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
