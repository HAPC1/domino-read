import { db } from '../db/schema';
import type { BackupPayload } from '../types/domino';
import { formatDateKey } from './date';

export const BACKUP_SCHEMA_VERSION = 1;

export async function exportLocalBackup(): Promise<BackupPayload> {
  const [books, readingPlans, dominoTiles, dailyThoughtSnapshots] =
    await Promise.all([
      db.books.toArray(),
      db.readingPlans.toArray(),
      db.dominoTiles.toArray(),
      db.dailyThoughtSnapshots.toArray(),
    ]);

  const booksMeta = books.map(({ fileBlob: _omit, ...meta }) => meta);

  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: Date.now(),
    booksMeta,
    readingPlans,
    dominoTiles,
    dailyThoughtSnapshots,
  };
}

export function downloadBackupFile(payload: BackupPayload): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `domino-read-backup-${formatDateKey()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importLocalBackup(
  payload: BackupPayload,
  mode: 'merge' | 'replace' = 'merge',
): Promise<void> {
  if (!payload || payload.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error('备份文件版本不受支持或格式无效。');
  }

  await db.transaction(
    'rw',
    db.readingPlans,
    db.dominoTiles,
    db.dailyThoughtSnapshots,
    async () => {
      if (mode === 'replace') {
        await Promise.all([
          db.readingPlans.clear(),
          db.dominoTiles.clear(),
          db.dailyThoughtSnapshots.clear(),
        ]);
      }

      if (payload.readingPlans?.length) {
        await db.readingPlans.bulkPut(payload.readingPlans);
      }
      if (payload.dominoTiles?.length) {
        await db.dominoTiles.bulkPut(payload.dominoTiles);
      }
      if (payload.dailyThoughtSnapshots?.length) {
        await db.dailyThoughtSnapshots.bulkPut(payload.dailyThoughtSnapshots);
      }
    },
  );
}
