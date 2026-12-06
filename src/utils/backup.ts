import { db } from '../db/schema';
import type {
  BackupPayload,
  BookRecord,
  ReadingSkill,
} from '../types/domino';
import { formatDateKey } from './date';

export const BACKUP_SCHEMA_VERSION = 6;
const SUPPORTED_VERSIONS = new Set([1, 2, 3, 4, 5, 6]);
const LAST_BACKUP_KEY = 'domino_read_last_backup_at';

export function getDaysSinceLastBackup(): number | null {
  try {
    const raw = localStorage.getItem(LAST_BACKUP_KEY);
    if (!raw) return null;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return null;
    return Math.max(0, Math.floor((Date.now() - ts) / 86400000));
  } catch {
    return null;
  }
}

export async function exportLocalBackup(
  readingSkills?: ReadingSkill[],
): Promise<BackupPayload> {
  const [
    books,
    readingPlans,
    dominoTiles,
    dailyThoughtSnapshots,
    puzzles,
    userMemories,
    canvasNodes,
    canvasEdges,
    canvasStrokes,
  ] = await Promise.all([
    db.books.toArray(),
    db.readingPlans.toArray(),
    db.dominoTiles.toArray(),
    db.dailyThoughtSnapshots.toArray(),
    db.puzzles.toArray(),
    db.userMemories.toArray(),
    db.canvasNodes.toArray(),
    db.canvasEdges.toArray(),
    db.canvasStrokes.toArray(),
  ]);

  const booksMeta = books.map(({ fileBlob: _omit, ...meta }) => ({
    ...meta,
    ragStatus: meta.ragStatus === 'ready' ? 'pending' : meta.ragStatus,
  }));

  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: Date.now(),
    booksMeta,
    readingPlans,
    dominoTiles,
    dailyThoughtSnapshots,
    puzzles,
    userMemories,
    canvasNodes,
    canvasEdges,
    canvasStrokes,
    ...(readingSkills ? { readingSkills } : {}),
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
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  try {
    localStorage.setItem(LAST_BACKUP_KEY, String(Date.now()));
  } catch {
    // ignore
  }
}

export async function importLocalBackup(
  payload: BackupPayload,
  mode: 'merge' | 'replace' = 'merge',
): Promise<{ readingSkills?: ReadingSkill[] }> {
  if (!payload || !SUPPORTED_VERSIONS.has(payload.schemaVersion)) {
    throw new Error('备份文件版本不受支持或格式无效。');
  }

  await db.transaction(
    'rw',
    [
      db.books,
      db.bookChunks,
      db.puzzles,
      db.userMemories,
      db.readingPlans,
      db.dominoTiles,
      db.dailyThoughtSnapshots,
      db.canvasNodes,
      db.canvasEdges,
      db.canvasStrokes,
    ],
    async () => {
      if (mode === 'replace') {
        await Promise.all([
          db.books.clear(),
          db.bookChunks.clear(),
          db.puzzles.clear(),
          db.userMemories.clear(),
          db.readingPlans.clear(),
          db.dominoTiles.clear(),
          db.dailyThoughtSnapshots.clear(),
          db.canvasNodes.clear(),
          db.canvasEdges.clear(),
          db.canvasStrokes.clear(),
        ]);
      }

      if (payload.booksMeta?.length) {
        if (mode === 'merge') {
          const existingBooks = await db.books.toArray();
          const blobById = new Map<string, Blob>();
          for (const b of existingBooks) {
            if (b.fileBlob) blobById.set(b.id, b.fileBlob);
          }
          const mergedBooks: BookRecord[] = payload.booksMeta.map((meta) => ({
            ...meta,
            fileBlob: blobById.get(meta.id),
          }));
          await db.books.bulkPut(mergedBooks);
        } else {
          await db.books.bulkPut(payload.booksMeta as BookRecord[]);
        }
      }

      if (payload.readingPlans?.length) {
        await db.readingPlans.bulkPut(
          payload.readingPlans.map((plan) => ({
            ...plan,
            archivedAt: plan.archivedAt ?? null,
            deletedAt: plan.deletedAt ?? null,
          })),
        );
      }
      if (payload.dominoTiles?.length) {
        await db.dominoTiles.bulkPut(payload.dominoTiles);
      }
      if (payload.dailyThoughtSnapshots?.length) {
        await db.dailyThoughtSnapshots.bulkPut(payload.dailyThoughtSnapshots);
      }
      if (payload.puzzles?.length) {
        await db.puzzles.bulkPut(
          payload.puzzles.map((p) => ({
            ...p,
            tags: Array.isArray(p.tags) ? p.tags : [],
            insights: Array.isArray(p.insights) ? p.insights : [],
            citations: Array.isArray(p.citations) ? p.citations : [],
            rawChatTurns: Array.isArray(p.rawChatTurns) ? p.rawChatTurns : [],
          })),
        );
      }
      if (payload.userMemories?.length) {
        await db.userMemories.bulkPut(payload.userMemories);
      }
      if (payload.canvasNodes?.length) {
        await db.canvasNodes.bulkPut(
          payload.canvasNodes.map((n) => ({
            ...n,
            deletedAt: n.deletedAt ?? null,
          })),
        );
      }
      if (payload.canvasEdges?.length) {
        await db.canvasEdges.bulkPut(
          payload.canvasEdges.map((e) => ({
            ...e,
            deletedAt: e.deletedAt ?? null,
          })),
        );
      }
      if (payload.canvasStrokes?.length) {
        await db.canvasStrokes.bulkPut(
          payload.canvasStrokes.map((s) => ({
            ...s,
            points: Array.isArray(s.points) ? s.points : [],
            deletedAt: s.deletedAt ?? null,
          })),
        );
      }
    },
  );

  return { readingSkills: payload.readingSkills };
}
