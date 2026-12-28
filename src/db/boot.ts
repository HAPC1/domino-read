import { db, runWithoutDirtyTracking } from './schema.ts';
import { recordDiagnostic } from '../services/storageGuard.ts';
import type { DailyThoughtSnapshot } from '../types/domino';
import { createId, formatDateKey } from '../utils/date.ts';

export const PD_SEED_FLAG = 'domino_read_pd_books_seeded_v1';

export function isAlreadySeededFast(): boolean {
  try {
    return localStorage.getItem(PD_SEED_FLAG) === '1';
  } catch {
    return false;
  }
}

export async function seedPublicDomainBooks(force = false): Promise<number> {
  if (!force && isAlreadySeededFast()) {
    return 0;
  }

  const { buildPublicDomainBooks } = await import('./publicDomainBooks');
  const now = Date.now();
  const candidates = buildPublicDomainBooks(now);
  let added = 0;

  await db.transaction('rw', db.books, async () => {
    for (const book of candidates) {
      const exists = await db.books.get(book.id);
      if (!exists) {
        await db.books.put(book);
        added++;
      }
    }
  });

  try {
    localStorage.setItem(PD_SEED_FLAG, '1');
  } catch (err) {
    recordDiagnostic(
      'warn',
      'db.boot',
      `Failed to persist seed flag: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
  return added;
}

/**
 * 个人独享模式：首次打开不再自动灌入示例书与 6 本公版演示书，
 * 避免新设备登录云存档同步前混入多余书籍。需要公版书可在「设置」手动恢复。
 */
export async function ensureSeedData(): Promise<void> {
  // Recover any books left stuck in `ragStatus === 'indexing'` from an interrupted reload/tab close
  try {
    const stuck = await db.books.filter((b) => b.ragStatus === 'indexing').toArray();
    if (stuck.length > 0) {
      await runWithoutDirtyTracking(async () => {
        for (const b of stuck) {
          await db.books.update(b.id, { ragStatus: 'pending' });
        }
      });
    }
  } catch {
    // Non-fatal recovery
  }
}

export async function getOrCreateTodaySnapshotInTx(): Promise<DailyThoughtSnapshot> {
  const today = formatDateKey();
  const existing = await db.dailyThoughtSnapshots
    .where('dateKey')
    .equals(today)
    .filter((s) => !s.deletedAt)
    .first();
  if (existing) return existing;

  const now = Date.now();
  const created: DailyThoughtSnapshot = {
    id: createId('snap'),
    tileId: `core_${today}`,
    dateKey: today,
    bookIds: [],
    readingWords: 0,
    readingSeconds: 0,
    headline: `${today} 阅读思考记录`,
    highlights: [],
    aiSummary: '',
    aiChatSnapshot: [],
    userReflection: '',
    sealed: false,
    createdAt: now,
    updatedAt: now,
  };
  await db.dailyThoughtSnapshots.add(created);
  return created;
}

export async function getOrCreateTodaySnapshot(): Promise<DailyThoughtSnapshot> {
  const today = formatDateKey();
  // Fast read-only path avoids opening an 'rw' lock on every read when today's snapshot exists
  const existing = await db.dailyThoughtSnapshots
    .where('dateKey')
    .equals(today)
    .filter((s) => !s.deletedAt)
    .first();
  if (existing) return existing;
  return db.transaction('rw', db.dailyThoughtSnapshots, async () =>
    getOrCreateTodaySnapshotInTx(),
  );
}
