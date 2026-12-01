import Dexie, { type EntityTable } from 'dexie';
import type {
  BookRecord,
  DailyThoughtSnapshot,
  DominoTile,
  ReadingPlan,
} from '../types/domino';

export class DominoReadDB extends Dexie {
  books!: EntityTable<BookRecord, 'id'>;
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
  }
}

export const db = new DominoReadDB();
