import Dexie, { type EntityTable } from 'dexie';
import type {
  BookChunk,
  BookRecord,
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
  }
}

export const db = new DominoReadDB();
