import { db } from '../db/schema.ts';
import type {
  BackupPayload,
  BookRecord,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  DailyThoughtSnapshot,
  DominoTile,
  HighlightRecord,
  Puzzle,
  ReadingPlan,
  ReadingSkill,
  UserMemory,
} from '../types/domino';
import { formatDateKey } from '../utils/date.ts';
import {
  isRecordWithId,
  sanitizeImageDataUrl,
  sanitizeReadingSkills,
  stripDangerousKeys,
} from '../utils/sanitize.ts';
import { recordDiagnostic } from './storageGuard.ts';

export const BACKUP_SCHEMA_VERSION = 7;
const SUPPORTED_VERSIONS = new Set([1, 2, 3, 4, 5, 6, 7]);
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
  dailyGoal?: number,
): Promise<BackupPayload> {
  const [
    books,
    readingPlans,
    dominoTiles,
    dailyThoughtSnapshots,
    highlights,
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
    db.highlights.toArray(),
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
    highlights,
    puzzles,
    userMemories,
    canvasNodes,
    canvasEdges,
    canvasStrokes,
    ...(readingSkills ? { readingSkills } : {}),
    ...(typeof dailyGoal === 'number' && dailyGoal > 0 ? { dailyGoal } : {}),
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
  } catch (err) {
    recordDiagnostic(
      'warn',
      'backup.storage',
      `Failed to persist last backup timestamp: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
}

function validateOptionalArray(raw: unknown, fieldName: string): unknown[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`备份文件字段 "${fieldName}" 格式无效，已中止导入。`);
  }
  return raw;
}

export async function importLocalBackup(
  rawPayload: BackupPayload,
  mode: 'merge' | 'replace' = 'merge',
): Promise<{ readingSkills?: ReadingSkill[]; dailyGoal?: number }> {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new Error('备份文件版本不受支持或格式无效。');
  }

  const payload = stripDangerousKeys(rawPayload) as BackupPayload;
  if (!SUPPORTED_VERSIONS.has(payload.schemaVersion)) {
    throw new Error('备份文件版本不受支持或格式无效。');
  }

  const booksRaw = validateOptionalArray(payload.booksMeta, 'booksMeta');
  const plansRaw = validateOptionalArray(payload.readingPlans, 'readingPlans');
  const tilesRaw = validateOptionalArray(payload.dominoTiles, 'dominoTiles');
  const snapsRaw = validateOptionalArray(
    payload.dailyThoughtSnapshots,
    'dailyThoughtSnapshots',
  );
  const highlightsRaw = validateOptionalArray(payload.highlights, 'highlights');
  const puzzlesRaw = validateOptionalArray(payload.puzzles, 'puzzles');
  const memoriesRaw = validateOptionalArray(payload.userMemories, 'userMemories');
  const nodesRaw = validateOptionalArray(payload.canvasNodes, 'canvasNodes');
  const edgesRaw = validateOptionalArray(payload.canvasEdges, 'canvasEdges');
  const strokesRaw = validateOptionalArray(payload.canvasStrokes, 'canvasStrokes');

  // Guard replace mode against truncated/empty JSON files (e.g. {"schemaVersion": 6})
  if (mode === 'replace') {
    const hasCoreStructure =
      booksRaw !== undefined &&
      plansRaw !== undefined &&
      tilesRaw !== undefined &&
      snapsRaw !== undefined;
    if (!hasCoreStructure) {
      throw new Error('备份文件缺少核心数据表，已拒绝覆盖本地数据。');
    }
  }

  const sanitizedSkills = sanitizeReadingSkills(payload.readingSkills);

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
      db.highlights,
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
          db.highlights.clear(),
          db.canvasNodes.clear(),
          db.canvasEdges.clear(),
          db.canvasStrokes.clear(),
        ]);
      }

      if (booksRaw?.length) {
        const existingBooks = mode === 'merge' ? await db.books.toArray() : [];
        const existingById = new Map<string, BookRecord>(
          existingBooks.map((b) => [b.id, b]),
        );

        const sanitizedBooks: BookRecord[] = [];
        const changedBookIds: string[] = [];
        for (const item of booksRaw) {
          if (!isRecordWithId(item)) continue;
          const meta = item as unknown as BookRecord;
          const prev = existingById.get(meta.id);
          const incomingChapters = Array.isArray(meta.chapters) ? meta.chapters : [];
          const keepLocalChapters =
            mode === 'merge' &&
            incomingChapters.length === 0 &&
            Boolean(prev?.chapters?.length);
          const safeCloudCover =
            sanitizeImageDataUrl(meta.cloudCoverDataUrl) ??
            (mode === 'merge' ? sanitizeImageDataUrl(prev?.cloudCoverDataUrl) : undefined);
          sanitizedBooks.push({
            ...meta,
            chapters: keepLocalChapters ? prev!.chapters : incomingChapters,
            ragStatus: keepLocalChapters ? prev?.ragStatus : 'pending',
            coverDataUrl:
              sanitizeImageDataUrl(meta.coverDataUrl) ??
              safeCloudCover ??
              (mode === 'merge' ? sanitizeImageDataUrl(prev?.coverDataUrl) : undefined),
            cloudCoverDataUrl: safeCloudCover,
            epilogueImageDataUrl:
              sanitizeImageDataUrl(meta.epilogueImageDataUrl) ??
              (mode === 'merge'
                ? sanitizeImageDataUrl(prev?.epilogueImageDataUrl)
                : undefined),
            readChunkIds: Array.isArray(meta.readChunkIds) ? meta.readChunkIds : [],
            bookmarks: Array.isArray(meta.bookmarks) ? meta.bookmarks : undefined,
            deletedAt: meta.deletedAt ?? null,
          });
          if (!keepLocalChapters || meta.deletedAt) {
            changedBookIds.push(meta.id);
          }
        }
        if (sanitizedBooks.length > 0) {
          await db.books.bulkPut(sanitizedBooks);
        }
        // Prune stale/orphan bookChunks for books whose chapters changed or were soft-deleted
        if (mode === 'merge' && changedBookIds.length > 0) {
          const staleSet = new Set(changedBookIds);
          const allChunks = await db.bookChunks.toArray();
          const staleChunkIds = allChunks
            .filter((c) => staleSet.has(c.bookId))
            .map((c) => c.id);
          if (staleChunkIds.length > 0) {
            await db.bookChunks.bulkDelete(staleChunkIds);
          }
        }
      }

      if (plansRaw?.length) {
        const sanitizedPlans: ReadingPlan[] = [];
        for (const item of plansRaw) {
          if (!isRecordWithId(item)) continue;
          const plan = item as unknown as ReadingPlan;
          sanitizedPlans.push({
            ...plan,
            coverImageDataUrl: sanitizeImageDataUrl(plan.coverImageDataUrl),
            archivedAt: plan.archivedAt ?? null,
            deletedAt: plan.deletedAt ?? null,
          });
        }
        if (sanitizedPlans.length > 0) {
          await db.readingPlans.bulkPut(sanitizedPlans);
        }
      }

      if (tilesRaw?.length) {
        // Resolve unique compound index &[planId+tileIndex] collisions safely in merge mode
        const existingTileByPair = new Map<string, DominoTile>();
        if (mode === 'merge') {
          const existingTiles = await db.dominoTiles.toArray();
          for (const t of existingTiles) {
            existingTileByPair.set(`${t.planId}:${t.tileIndex}`, t);
          }
        }
        const sanitizedTiles: DominoTile[] = [];
        const collidingIdsToDelete: string[] = [];
        const seenPairs = new Set<string>();
        for (const item of tilesRaw) {
          if (!isRecordWithId(item)) continue;
          const tile = item as unknown as DominoTile;
          const pairKey = `${tile.planId}:${tile.tileIndex}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);

          const conflict = existingTileByPair.get(pairKey);
          if (conflict && conflict.id !== tile.id) {
            collidingIdsToDelete.push(conflict.id);
          }
          sanitizedTiles.push({
            ...tile,
            puzzleIds: Array.isArray(tile.puzzleIds) ? tile.puzzleIds : [],
            customImageDataUrl: sanitizeImageDataUrl(tile.customImageDataUrl),
          });
        }
        if (collidingIdsToDelete.length > 0) {
          await db.dominoTiles.bulkDelete(collidingIdsToDelete);
        }
        if (sanitizedTiles.length > 0) {
          await db.dominoTiles.bulkPut(sanitizedTiles);
        }
      }

      if (snapsRaw?.length) {
        const existingByDate = new Map<string, DailyThoughtSnapshot>();
        if (mode === 'merge') {
          for (const ex of await db.dailyThoughtSnapshots.toArray()) {
            existingByDate.set(ex.dateKey || ex.id, ex);
          }
        }
        const sanitizedSnaps: DailyThoughtSnapshot[] = [];
        for (const item of snapsRaw) {
          if (!isRecordWithId(item)) continue;
          const s = item as unknown as DailyThoughtSnapshot;
          const incomingHighlights = Array.isArray(s.highlights) ? s.highlights : [];
          const incomingChats = Array.isArray(s.aiChatSnapshot) ? s.aiChatSnapshot : [];
          const incomingBookIds = Array.isArray(s.bookIds) ? s.bookIds : [];
          const existing = mode === 'merge' ? existingByDate.get(s.dateKey || s.id) : undefined;
          if (existing) {
            const hlMap = new Map(existing.highlights.map((h) => [h.id, h]));
            for (const h of incomingHighlights) {
              if (h?.id) hlMap.set(h.id, { ...hlMap.get(h.id), ...h });
            }
            const chatMap = new Map(
              existing.aiChatSnapshot.map((c) => [
                `${c.role}:${c.timestamp}:${c.content.slice(0, 48)}`,
                c,
              ]),
            );
            for (const c of incomingChats) {
              if (c && typeof c.content === 'string') {
                chatMap.set(`${c.role}:${c.timestamp}:${c.content.slice(0, 48)}`, c);
              }
            }
            sanitizedSnaps.push({
              ...existing,
              ...s,
              id: existing.id,
              bookIds: Array.from(new Set([...existing.bookIds, ...incomingBookIds])),
              highlights: Array.from(hlMap.values()),
              aiChatSnapshot: Array.from(chatMap.values()).sort(
                (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
              ),
              readingWords: Math.max(existing.readingWords || 0, s.readingWords || 0),
              readingSeconds: Math.max(existing.readingSeconds || 0, s.readingSeconds || 0),
              sealed: Boolean(existing.sealed || s.sealed),
            });
          } else {
            sanitizedSnaps.push({
              ...s,
              bookIds: incomingBookIds,
              highlights: incomingHighlights,
              aiChatSnapshot: incomingChats,
            });
          }
        }
        if (sanitizedSnaps.length > 0) {
          await db.dailyThoughtSnapshots.bulkPut(sanitizedSnaps);
        }
      }

      // T5: Restore standalone highlights table + hydrate any legacy snapshot-embedded highlights
      const sanitizedHighlightsMap = new Map<string, HighlightRecord>();
      if (highlightsRaw?.length) {
        for (const item of highlightsRaw) {
          if (!isRecordWithId(item)) continue;
          const h = item as unknown as HighlightRecord;
          sanitizedHighlightsMap.set(h.id, {
            ...h,
            dateKey: typeof h.dateKey === 'string' && h.dateKey ? h.dateKey : formatDateKey(new Date(h.createdAt || Date.now())),
            deletedAt: h.deletedAt ?? null,
          });
        }
      }
      if (snapsRaw?.length) {
        for (const item of snapsRaw) {
          if (!isRecordWithId(item)) continue;
          const s = item as unknown as DailyThoughtSnapshot;
          if (!Array.isArray(s.highlights)) continue;
          for (const h of s.highlights) {
            if (h?.id && !sanitizedHighlightsMap.has(h.id)) {
              sanitizedHighlightsMap.set(h.id, {
                ...h,
                dateKey: s.dateKey || formatDateKey(new Date(h.createdAt || Date.now())),
                snapshotId: s.id,
                deletedAt: null,
              });
            }
          }
        }
      }
      if (sanitizedHighlightsMap.size > 0) {
        await db.highlights.bulkPut(Array.from(sanitizedHighlightsMap.values()));
      }

      if (puzzlesRaw?.length) {
        const sanitizedPuzzles: Puzzle[] = [];
        for (const item of puzzlesRaw) {
          if (!isRecordWithId(item)) continue;
          const p = item as unknown as Puzzle;
          sanitizedPuzzles.push({
            ...p,
            tags: Array.isArray(p.tags) ? p.tags : [],
            insights: Array.isArray(p.insights) ? p.insights : [],
            citations: Array.isArray(p.citations) ? p.citations : [],
            rawChatTurns: Array.isArray(p.rawChatTurns) ? p.rawChatTurns : [],
            tokens: Array.isArray(p.tokens) ? p.tokens : [],
          });
        }
        if (sanitizedPuzzles.length > 0) {
          await db.puzzles.bulkPut(sanitizedPuzzles);
        }
      }

      if (memoriesRaw?.length) {
        const sanitizedMems: UserMemory[] = [];
        for (const item of memoriesRaw) {
          if (!isRecordWithId(item)) continue;
          const m = item as unknown as UserMemory;
          sanitizedMems.push({
            ...m,
            sourcePuzzleIds: Array.isArray(m.sourcePuzzleIds) ? m.sourcePuzzleIds : [],
          });
        }
        if (sanitizedMems.length > 0) {
          await db.userMemories.bulkPut(sanitizedMems);
        }
      }

      if (nodesRaw?.length) {
        const sanitizedNodes: CanvasNodeRecord[] = [];
        for (const item of nodesRaw) {
          if (!isRecordWithId(item)) continue;
          const n = item as unknown as CanvasNodeRecord;
          sanitizedNodes.push({
            ...n,
            imageDataUrl: sanitizeImageDataUrl(n.imageDataUrl),
            deletedAt: n.deletedAt ?? null,
          });
        }
        if (sanitizedNodes.length > 0) {
          await db.canvasNodes.bulkPut(sanitizedNodes);
        }
      }

      if (edgesRaw?.length) {
        const sanitizedEdges: CanvasEdgeRecord[] = [];
        for (const item of edgesRaw) {
          if (!isRecordWithId(item)) continue;
          const e = item as unknown as CanvasEdgeRecord;
          sanitizedEdges.push({
            ...e,
            deletedAt: e.deletedAt ?? null,
          });
        }
        if (sanitizedEdges.length > 0) {
          await db.canvasEdges.bulkPut(sanitizedEdges);
        }
      }

      if (strokesRaw?.length) {
        const sanitizedStrokes: CanvasStrokeRecord[] = [];
        for (const item of strokesRaw) {
          if (!isRecordWithId(item)) continue;
          const s = item as unknown as CanvasStrokeRecord;
          sanitizedStrokes.push({
            ...s,
            points: Array.isArray(s.points) ? s.points : [],
            deletedAt: s.deletedAt ?? null,
          });
        }
        if (sanitizedStrokes.length > 0) {
          await db.canvasStrokes.bulkPut(sanitizedStrokes);
        }
      }
    },
  );

  const dailyGoal =
    typeof payload.dailyGoal === 'number' && Number.isFinite(payload.dailyGoal) && payload.dailyGoal >= 100
      ? Math.round(payload.dailyGoal)
      : undefined;

  return { readingSkills: sanitizedSkills, dailyGoal };
}
