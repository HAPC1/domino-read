import { db, runWithoutDirtyTracking } from '../db/schema';
import {
  buildSnapshot,
  cloud,
  CloudError,
  decodeText,
  deviceName,
  slimPayload,
  type CloudMeta,
  type CloudSnapshot,
  type CloudSummary,
} from '../lib/domino-cloud';
import type {
  BookChapter,
  BookRecord,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  CloudChapterManifestEntry,
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
  UserMemory,
} from '../types/domino';
import { createId } from '../utils/date';
import { sanitizeImageDataUrl, stripDangerousKeys } from '../utils/sanitize';
import { splitTextToParagraphs, splitTxtByHeadings } from '../utils/textSplit';
import { mergeCloudAndLocalSnapshots, type SnapshotTables } from './syncMerge';

export {
  cloud,
  CloudError,
  decodeText,
  deviceName,
  type CloudMeta,
  type CloudSnapshot,
  type CloudSummary,
};

export const MAX_BOOK_TEXT_BYTES = 50 * 1024 * 1024;
export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
export const MAX_CLOUD_COVER_CHARS = 45_000;

const coverCompressCache = new Map<string, string>();

/**
 * Compresses a book cover data URL into a compact JPEG (<= 260×360, <= 45 KB)
 * so it can travel inside `BookRecord.cloudCoverDataUrl` without being stripped
 * by `slimPayload`'s `coverDataUrl > 2KB` rule or bloating the 8 MB snapshot budget.
 */
export async function compressCoverForCloud(
  coverDataUrl: string | undefined,
): Promise<string | undefined> {
  const safe = sanitizeImageDataUrl(coverDataUrl);
  if (!safe) return undefined;
  if (!safe.startsWith('data:')) {
    return safe.length <= 2048 ? safe : undefined;
  }
  if (safe.length <= 42_000) {
    return safe;
  }
  const cached = coverCompressCache.get(safe);
  if (cached) return cached;

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return undefined;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Cover decode failed'));
      el.src = safe;
    });

    const natW = img.naturalWidth || img.width || 260;
    const natH = img.naturalHeight || img.height || 360;
    const attempts: Array<{ maxW: number; maxH: number; quality: number }> = [
      { maxW: 260, maxH: 360, quality: 0.74 },
      { maxW: 210, maxH: 290, quality: 0.58 },
      { maxW: 160, maxH: 224, quality: 0.48 },
    ];

    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.maxW / natW, attempt.maxH / natH);
      const w = Math.max(1, Math.round(natW * scale));
      const h = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const out = canvas.toDataURL('image/jpeg', attempt.quality);
      if (out.startsWith('data:image/jpeg') && out.length <= MAX_CLOUD_COVER_CHARS) {
        if (coverCompressCache.size >= 64) {
          const oldest = coverCompressCache.keys().next().value;
          if (oldest) coverCompressCache.delete(oldest);
        }
        coverCompressCache.set(safe, out);
        return out;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function normalizeHeadingKey(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface ConflictState {
  local: CloudSummary;
  remote: CloudMeta;
  pendingPayload?: Record<string, unknown[]>;
}

/**
 * Serializes a book's chapters into plain UTF-8 text suitable for cloud content upload,
 * while optionally returning a compact chapter manifest preserving original chapter IDs and boundaries.
 */
const INLINE_IMG_MARKER_RE = /^\[\[IMG:([^\]|]+)(?:\|([^\]]*))?\]\]$/;

export function buildBookTextAndManifest(
  book: Pick<BookRecord, 'chapters'>,
): { text: string; manifest: CloudChapterManifestEntry[] } {
  if (!Array.isArray(book.chapters) || book.chapters.length === 0) {
    return { text: '', manifest: [] };
  }
  const sections: string[] = [];
  const manifest: CloudChapterManifestEntry[] = [];
  for (const ch of book.chapters) {
    const paras = Array.isArray(ch.paragraphs)
      ? ch.paragraphs
          .map((p) => p.trim())
          .filter((p) => p.length > 0 && !INLINE_IMG_MARKER_RE.test(p))
      : [];
    if (paras.length === 0) continue;
    const title = ch.title?.trim() || '正文';
    const prependedTitle = Boolean(ch.title?.trim() && paras[0] !== ch.title.trim());
    const sectionText = prependedTitle
      ? `${ch.title.trim()}\n\n${paras.join('\n\n')}`
      : paras.join('\n\n');
    sections.push(sectionText);
    manifest.push({
      id: ch.id || createId('ch'),
      title,
      emittedParagraphCount: splitTextToParagraphs(sectionText).length,
      prependedTitle,
    });
  }
  return { text: sections.join('\n\n').trim(), manifest };
}

/**
 * Serializes a book's chapters into plain UTF-8 text suitable for cloud content upload.
 */
export function extractBookPlainText(book: Pick<BookRecord, 'chapters'>): string {
  return buildBookTextAndManifest(book).text;
}

/**
 * Reconstructs BookChapter[] from downloaded plain UTF-8 text on a new device.
 * When `manifest` is present and matches the flat paragraph count, original chapter IDs
 * and exact chapter boundaries are restored so outlines, bookmarks, progress, and citations stay intact.
 */
export function rebuildChaptersFromText(
  text: string,
  manifest?: CloudChapterManifestEntry[],
): BookChapter[] {
  const paragraphs = splitTextToParagraphs(text);
  if (paragraphs.length === 0) {
    return [{ id: createId('ch'), title: '正文', paragraphs: ['（空文档）'], charCount: 0 }];
  }

  if (Array.isArray(manifest) && manifest.length > 0) {
    const totalExpected = manifest.reduce(
      (sum, entry) =>
        sum + (typeof entry?.emittedParagraphCount === 'number' && entry.emittedParagraphCount > 0
          ? entry.emittedParagraphCount
          : 0),
      0,
    );
    if (totalExpected === paragraphs.length) {
      const rebuilt: BookChapter[] = [];
      let cursor = 0;
      for (const entry of manifest) {
        const count = entry.emittedParagraphCount;
        let slice = paragraphs.slice(cursor, cursor + count);
        cursor += count;
        if (entry.prependedTitle && slice.length > 1 && slice[0] === entry.title) {
          slice = slice.slice(1);
        }
        const charCount = slice.reduce((acc, p) => acc + p.length, 0);
        rebuilt.push({
          id: typeof entry.id === 'string' && entry.id.trim() ? entry.id : createId('ch'),
          title: typeof entry.title === 'string' && entry.title.trim() ? entry.title : '正文',
          paragraphs: slice.length > 0 ? slice : ['（空章节）'],
          charCount,
        });
      }
      if (rebuilt.length > 0) return rebuilt;
    }

    // Level 2: Title-anchored sequential alignment fallback when paragraph counts shifted slightly
    // (e.g. legacy TXT uploads or minor whitespace normalization differences across devices).
    if (manifest.length >= 2) {
      const anchors: Array<{ manifestIdx: number; paraIdx: number }> = [];
      let searchFrom = 0;
      for (let mIdx = 0; mIdx < manifest.length; mIdx += 1) {
        const titleKey = normalizeHeadingKey(manifest[mIdx]?.title ?? '');
        if (!titleKey) continue;
        let found = -1;
        for (let pIdx = searchFrom; pIdx < paragraphs.length; pIdx += 1) {
          const pKey = normalizeHeadingKey(paragraphs[pIdx]);
          if (
            pKey === titleKey ||
            (titleKey.length >= 2 &&
              pKey.startsWith(titleKey) &&
              pKey.length <= titleKey.length + 12)
          ) {
            found = pIdx;
            break;
          }
        }
        if (found >= 0) {
          anchors.push({ manifestIdx: mIdx, paraIdx: found });
          searchFrom = found + 1;
        }
      }

      const requiredMatches = Math.max(2, Math.ceil(manifest.length * 0.5));
      if (anchors.length >= requiredMatches) {
        const aligned: BookChapter[] = [];
        if (anchors[0].paraIdx > 0) {
          const leadingSlice = paragraphs.slice(0, anchors[0].paraIdx);
          const leadingEntry = anchors[0].manifestIdx > 0 ? manifest[0] : null;
          aligned.push({
            id:
              leadingEntry && typeof leadingEntry.id === 'string' && leadingEntry.id.trim()
                ? leadingEntry.id
                : createId('ch'),
            title:
              leadingEntry && typeof leadingEntry.title === 'string' && leadingEntry.title.trim()
                ? leadingEntry.title
                : '序言',
            paragraphs: leadingSlice,
            charCount: leadingSlice.reduce((acc, p) => acc + p.length, 0),
          });
        }
        for (let k = 0; k < anchors.length; k += 1) {
          const { manifestIdx, paraIdx } = anchors[k];
          const entry = manifest[manifestIdx];
          const endIdx = k + 1 < anchors.length ? anchors[k + 1].paraIdx : paragraphs.length;
          let slice = paragraphs.slice(paraIdx, endIdx);
          const titleKey = normalizeHeadingKey(entry.title ?? '');
          if (slice.length > 1 && titleKey && normalizeHeadingKey(slice[0]) === titleKey) {
            slice = slice.slice(1);
          }
          aligned.push({
            id: typeof entry.id === 'string' && entry.id.trim() ? entry.id : createId('ch'),
            title: typeof entry.title === 'string' && entry.title.trim() ? entry.title : '正文',
            paragraphs: slice.length > 0 ? slice : ['（空章节）'],
            charCount: slice.reduce((acc, p) => acc + p.length, 0),
          });
        }
        if (aligned.length > 0) return aligned;
      }
    }
  }

  const chapters = splitTxtByHeadings(paragraphs);
  return chapters.length > 0
    ? chapters
    : [{ id: createId('ch'), title: '正文', paragraphs, charCount: text.length }];
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Attaches plain text to a book record and uploads it via content-addressed endpoint
 * when within the 15 MB UTF-8 limit.
 */
export async function attachBookTextIfWithinLimit(
  book: Pick<BookRecord, 'id' | 'contentKey'>,
  text: string,
): Promise<{ attached: boolean; tooLarge: boolean; byteLength: number }> {
  const trimmed = text.trim();
  if (!trimmed) {
    return { attached: false, tooLarge: false, byteLength: 0 };
  }
  const byteLength = utf8ByteLength(trimmed);
  if (byteLength > MAX_BOOK_TEXT_BYTES) {
    return { attached: false, tooLarge: true, byteLength };
  }
  await cloud.attachBookContent(book, trimmed);
  return { attached: true, tooLarge: false, byteLength };
}

/**
 * Verifies & uploads local books' plain text via content-addressed HEAD+PUT deduplication.
 * Every non-deleted book with local chapters is checked (even if it already has a `contentKey`),
 * so server DB rebuilds, account switches, or legacy raw-TXT uploads self-heal automatically.
 */
export async function syncPendingBookContents(): Promise<{
  uploaded: number;
  skippedTooLarge: number;
}> {
  if (!cloud.loggedIn) return { uploaded: 0, skippedTooLarge: 0 };

  const books = (await db.books.toArray()).filter((b) => !b.deletedAt);
  let uploaded = 0;
  let skippedTooLarge = 0;

  for (const book of books) {
    if (!Array.isArray(book.chapters) || book.chapters.length === 0) continue;
    const { text, manifest } = buildBookTextAndManifest(book);
    if (!text) continue;
    const prevKey = book.contentKey;
    const prevManifestLen = book.cloudChapterManifest?.length ?? 0;
    const res = await attachBookTextIfWithinLimit(book, text);
    if (res.tooLarge) {
      skippedTooLarge += 1;
      continue;
    }
    if (res.attached && book.contentKey) {
      const keyChanged = book.contentKey !== prevKey;
      const manifestChanged = manifest.length > 0 && manifest.length !== prevManifestLen;
      if (keyChanged || manifestChanged) {
        await runWithoutDirtyTracking(async () => {
          await db.books.update(book.id, {
            contentKey: book.contentKey,
            cloudChapterManifest: manifest.length > 0 ? manifest : undefined,
          });
        });
      }
      if (keyChanged || !prevKey) {
        uploaded += 1;
      }
    }
  }

  return { uploaded, skippedTooLarge };
}

/**
 * v1.8 P0：单机用户首次绑定空云端账号（cloud_rev === 0）时，立即静默首传本地书架与笔记。
 * 云端已有数据或本地为空时返回 uploaded: false（不覆盖、不上传空快照）。
 */
export async function autoFirstUploadIfCloudEmpty(meta: CloudMeta): Promise<{
  uploaded: boolean;
  books?: number;
  cloudRev?: number;
  skippedTooLarge?: number;
}> {
  if (!cloud.loggedIn || meta.cloud_rev !== 0) return { uploaded: false };

  const [allBooks, puzzleCount, planCount] = await Promise.all([
    db.books.toArray(),
    db.puzzles.count(),
    db.readingPlans.count(),
  ]);
  const activeBooks = allBooks.filter((b) => !b.deletedAt);
  if (activeBooks.length === 0 && puzzleCount === 0 && planCount === 0) {
    return { uploaded: false };
  }

  const contentRes = await syncPendingBookContents();
  const prepared = await buildPreparedCloudSnapshot();
  if (prepared.overBudget) {
    return { uploaded: false, skippedTooLarge: contentRes.skippedTooLarge };
  }

  const res = await cloud.upload({
    payload: prepared.payload,
    summary: prepared.summary,
    expectedRev: 0,
  });
  return {
    uploaded: true,
    books: activeBooks.length,
    cloudRev: res.cloud_rev,
    skippedTooLarge: contentRes.skippedTooLarge,
  };
}

/**
 * Computes accurate local summary aligned with the product glossary and current Dexie v5 schema.
 * Excludes soft-deleted books and tiles belonging to soft-deleted plans or uncompleted future days.
 */
export async function computeLocalCloudSummary(): Promise<CloudSummary> {
  const [allBooks, allPuzzles, allPlans, allTiles] = await Promise.all([
    db.books.toArray(),
    db.puzzles.toArray(),
    db.readingPlans.toArray(),
    db.dominoTiles.toArray(),
  ]);

  const activeBooks = allBooks.filter((b) => !b.deletedAt);
  const validPlanIds = new Set(allPlans.filter((p) => !p.deletedAt).map((p) => p.id));
  const completedStatuses = new Set(['lit', 'sealed', 'rest']);
  const days = new Set(
    allTiles
      .filter(
        (t) =>
          validPlanIds.has(t.planId) &&
          completedStatuses.has(t.status) &&
          typeof t.dateKey === 'string' &&
          t.dateKey.length > 0,
      )
      .map((t) => t.dateKey),
  );
  const chars = activeBooks.reduce(
    (sum, b) => sum + (typeof b.totalChars === 'number' ? b.totalChars : 0),
    0,
  );
  const notes = allPuzzles.filter(
    (p) => Boolean(p.aiSummary?.trim() || p.userAnchorQuote?.trim() || p.insights?.length),
  ).length;

  return {
    books: activeBooks.length,
    puzzles: allPuzzles.length,
    dominoDays: days.size,
    notes,
    chars,
  };
}

/**
 * Builds and slims a cloud snapshot payload while preserving v5 Inspiration Canvas tables,
 * compact chapter manifests, and stripping large local-only blobs/chapters/covers so 20+ books stay under 8 MB.
 */
export async function buildPreparedCloudSnapshot(): Promise<{
  payload: Record<string, unknown[]>;
  summary: CloudSummary;
  stripped: string[];
  bytes: number;
  overBudget: boolean;
}> {
  const { payload } = await buildSnapshot(db);

  // Include v5 Inspiration Canvas tables without mutating domino-cloud.ts internals
  const [canvasNodes, canvasEdges, canvasStrokes] = await Promise.all([
    db.canvasNodes.toArray(),
    db.canvasEdges.toArray(),
    db.canvasStrokes.toArray(),
  ]);
  payload.canvasNodes = canvasNodes;
  payload.canvasEdges = canvasEdges;
  payload.canvasStrokes = canvasStrokes;

  const rawBooks = await Promise.all(
    ((payload.books as Array<Record<string, unknown>>) ?? []).map(async (b) => {
      const copy: Record<string, unknown> = { ...b };
      delete copy.fileBlob;

      // Preserve a compact <= 45 KB JPEG cover in `cloudCoverDataUrl` so `slimPayload`
      // does not strip book covers across devices.
      if (!copy.deletedAt) {
        const sourceCover =
          typeof copy.coverDataUrl === 'string' && copy.coverDataUrl
            ? copy.coverDataUrl
            : typeof copy.cloudCoverDataUrl === 'string' && copy.cloudCoverDataUrl
              ? copy.cloudCoverDataUrl
              : undefined;
        if (sourceCover) {
          const compactCover = await compressCoverForCloud(sourceCover);
          if (compactCover) {
            copy.cloudCoverDataUrl = compactCover;
          } else {
            delete copy.cloudCoverDataUrl;
          }
        }
      } else {
        delete copy.cloudCoverDataUrl;
      }

      if (typeof copy.contentKey === 'string' && copy.contentKey.length > 0) {
        // Preserve compact chapter manifest so other devices reconstruct exact chapter IDs/boundaries
        if (Array.isArray(copy.chapters) && copy.chapters.length > 0) {
          const { manifest } = buildBookTextAndManifest({
            chapters: copy.chapters as BookChapter[],
          });
          if (manifest.length > 0) {
            copy.cloudChapterManifest = manifest;
          }
        }
        // Text is stored separately in cloud book_contents; omit full chapter paragraphs in snapshot
        copy.chapters = [];
      } else if (Array.isArray(copy.chapters) && copy.chapters.length > 0) {
        // Strip local-only EPUB inline illustrations so they never bloat the 8 MB cloud snapshot
        copy.chapters = (copy.chapters as BookChapter[]).map(({ images: _omit, ...rest }) => rest);
      }
      if (
        typeof copy.epilogueImageDataUrl === 'string' &&
        copy.epilogueImageDataUrl.startsWith('data:') &&
        copy.epilogueImageDataUrl.length > 2048
      ) {
        delete copy.epilogueImageDataUrl;
      }
      return copy;
    }),
  );
  payload.books = rawBooks;

  // Use the real 8 MB snapshot ceiling instead of domino-cloud's 6 MB default so 6-8 MB
  // snapshots keep plan covers and canvas stickers intact.
  const slim = slimPayload(payload as Record<string, any[]>, MAX_SNAPSHOT_BYTES);
  let finalPayload = slim.payload;
  let finalBytes = slim.bytes;
  let finalOverBudget = slim.overBudget;
  const stripped = [...slim.stripped];

  // If non-book inline data: images (large stickers / plan covers / tile custom art) still push
  // snapshot past the 8 MB limit, strip oversized inline data URLs cleanly so sync never locks up with 413.
  if (finalOverBudget) {
    const stripHeavyDataUrl = (
      rows: unknown[] | undefined,
      field: string,
      prefix: string,
    ) => {
      if (!Array.isArray(rows)) return;
      for (const item of rows) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const v = rec[field];
        if (typeof v === 'string' && v.startsWith('data:') && v.length > 2048) {
          delete rec[field];
          stripped.push(`${prefix}:${String(rec.id ?? '?')}:${field}`);
        }
      }
    };
    stripHeavyDataUrl(finalPayload.readingPlans, 'coverImageDataUrl', 'plan');
    stripHeavyDataUrl(finalPayload.dominoTiles, 'customImageDataUrl', 'tile');
    stripHeavyDataUrl(finalPayload.canvasNodes, 'imageDataUrl', 'canvas');
    finalBytes = utf8ByteLength(JSON.stringify(finalPayload));
    finalOverBudget = finalBytes > MAX_SNAPSHOT_BYTES;

    // Last resort: only strip compact book covers if snapshot STILL exceeds 8 MB.
    if (finalOverBudget) {
      stripHeavyDataUrl(finalPayload.books, 'cloudCoverDataUrl', 'book');
      finalBytes = utf8ByteLength(JSON.stringify(finalPayload));
      finalOverBudget = finalBytes > MAX_SNAPSHOT_BYTES;
    }
  }

  if (stripped.length > 0) {
    console.info('剔除大图以保云快照体积:', stripped);
  }

  const summary = await computeLocalCloudSummary();
  return {
    payload: finalPayload,
    summary,
    stripped,
    bytes: finalBytes,
    overBudget: finalOverBudget,
  };
}

function isRecordWithId(row: unknown): row is Record<string, unknown> & { id: string } {
  return Boolean(
    row &&
      typeof row === 'object' &&
      !Array.isArray(row) &&
      typeof (row as Record<string, unknown>).id === 'string' &&
      ((row as Record<string, unknown>).id as string).trim().length > 0,
  );
}

/**
 * Downloads and applies a cloud snapshot atomically in ONE Dexie transaction across
 * all core + v5 Canvas tables, preserving local-only book blobs/chapters/covers/stickers
 * when stripped from cloud payload, sanitizing untrusted image URLs, and only updating
 * `syncedRev` AFTER the single transaction commits.
 */
export async function downloadAndApplyCloudSnapshot(): Promise<CloudSnapshot | null> {
  const snap = await cloud.download();
  if (!snap) return null;

  const rawPayload = stripDangerousKeys(
    (snap.payload && typeof snap.payload === 'object' ? snap.payload : {}) as Record<
      string,
      unknown
    >,
  );

  await runWithoutDirtyTracking(async () => {
    await db.transaction(
      'rw',
      [
        db.books,
        db.bookChunks,
        db.readingPlans,
        db.dominoTiles,
        db.dailyThoughtSnapshots,
        db.puzzles,
        db.userMemories,
        db.canvasNodes,
        db.canvasEdges,
        db.canvasStrokes,
      ],
      async () => {
        const [localBooks, localPlans, localTiles, localCanvasNodes] = await Promise.all([
          db.books.toArray(),
          db.readingPlans.toArray(),
          db.dominoTiles.toArray(),
          db.canvasNodes.toArray(),
        ]);

        const localBookById = new Map(localBooks.map((b) => [b.id, b]));
        const localPlanById = new Map(localPlans.map((p) => [p.id, p]));
        const localTileById = new Map(localTiles.map((t) => [t.id, t]));
        const localNodeById = new Map(localCanvasNodes.map((n) => [n.id, n]));

        if (Array.isArray(rawPayload.books)) {
          const sanitizedBooks: BookRecord[] = [];
          for (const item of rawPayload.books) {
            if (!isRecordWithId(item)) continue;
            const b = item as unknown as BookRecord;
            const prev = localBookById.get(b.id);
            const incomingChapters = Array.isArray(b.chapters) ? b.chapters : [];
            const canKeepLocalChapters =
              incomingChapters.length === 0 &&
              Boolean(prev?.chapters?.length) &&
              (!b.contentKey || !prev?.contentKey || b.contentKey === prev.contentKey);
            const safeCloudCover = sanitizeImageDataUrl(b.cloudCoverDataUrl);
            const safeCover =
              sanitizeImageDataUrl(b.coverDataUrl) ??
              safeCloudCover ??
              sanitizeImageDataUrl(prev?.coverDataUrl);
            const safeEpilogue =
              sanitizeImageDataUrl(b.epilogueImageDataUrl) ??
              sanitizeImageDataUrl(prev?.epilogueImageDataUrl);
            sanitizedBooks.push({
              ...b,
              chapters: canKeepLocalChapters ? prev!.chapters : incomingChapters,
              fileBlob: prev?.fileBlob,
              coverDataUrl: safeCover,
              cloudCoverDataUrl:
                safeCloudCover ?? sanitizeImageDataUrl(prev?.cloudCoverDataUrl),
              epilogueImageDataUrl: safeEpilogue,
              readChunkIds: Array.isArray(b.readChunkIds) ? b.readChunkIds : [],
              bookmarks: Array.isArray(b.bookmarks) ? b.bookmarks : undefined,
              deletedAt: b.deletedAt ?? null,
            });
          }
          await db.books.clear();
          if (sanitizedBooks.length > 0) {
            await db.books.bulkPut(sanitizedBooks);
          }

          // Prune orphan bookChunks for removed or soft-deleted books
          const keepBookIds = new Set(
            sanitizedBooks.filter((b) => !b.deletedAt).map((b) => b.id),
          );
          const allChunks = await db.bookChunks.toArray();
          const orphanChunkIds = allChunks
            .filter((c) => !keepBookIds.has(c.bookId))
            .map((c) => c.id);
          if (orphanChunkIds.length > 0) {
            await db.bookChunks.bulkDelete(orphanChunkIds);
          }
        }

        if (Array.isArray(rawPayload.readingPlans)) {
          const sanitizedPlans: ReadingPlan[] = [];
          for (const item of rawPayload.readingPlans) {
            if (!isRecordWithId(item)) continue;
            const p = item as unknown as ReadingPlan;
            const prev = localPlanById.get(p.id);
            sanitizedPlans.push({
              ...p,
              coverImageDataUrl:
                sanitizeImageDataUrl(p.coverImageDataUrl) ??
                sanitizeImageDataUrl(prev?.coverImageDataUrl),
              archivedAt: p.archivedAt ?? null,
              deletedAt: p.deletedAt ?? null,
            });
          }
          await db.readingPlans.clear();
          if (sanitizedPlans.length > 0) {
            await db.readingPlans.bulkPut(sanitizedPlans);
          }
        }

        if (Array.isArray(rawPayload.dominoTiles)) {
          const sanitizedTiles: DominoTile[] = [];
          for (const item of rawPayload.dominoTiles) {
            if (!isRecordWithId(item)) continue;
            const t = item as unknown as DominoTile;
            const prev = localTileById.get(t.id);
            sanitizedTiles.push({
              ...t,
              puzzleIds: Array.isArray(t.puzzleIds) ? t.puzzleIds : [],
              customImageDataUrl:
                sanitizeImageDataUrl(t.customImageDataUrl) ??
                sanitizeImageDataUrl(prev?.customImageDataUrl),
            });
          }
          await db.dominoTiles.clear();
          if (sanitizedTiles.length > 0) {
            await db.dominoTiles.bulkPut(sanitizedTiles);
          }
        }

        if (Array.isArray(rawPayload.dailyThoughtSnapshots)) {
          const sanitizedSnaps: DailyThoughtSnapshot[] = [];
          for (const item of rawPayload.dailyThoughtSnapshots) {
            if (!isRecordWithId(item)) continue;
            const s = item as unknown as DailyThoughtSnapshot;
            sanitizedSnaps.push({
              ...s,
              bookIds: Array.isArray(s.bookIds) ? s.bookIds : [],
              highlights: Array.isArray(s.highlights) ? s.highlights : [],
              aiChatSnapshot: Array.isArray(s.aiChatSnapshot) ? s.aiChatSnapshot : [],
            });
          }
          await db.dailyThoughtSnapshots.clear();
          if (sanitizedSnaps.length > 0) {
            await db.dailyThoughtSnapshots.bulkPut(sanitizedSnaps);
          }
        }

        if (Array.isArray(rawPayload.puzzles)) {
          const sanitizedPuzzles: Puzzle[] = [];
          for (const item of rawPayload.puzzles) {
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
          await db.puzzles.clear();
          if (sanitizedPuzzles.length > 0) {
            await db.puzzles.bulkPut(sanitizedPuzzles);
          }
        }

        if (Array.isArray(rawPayload.userMemories)) {
          const sanitizedMems: UserMemory[] = [];
          for (const item of rawPayload.userMemories) {
            if (!isRecordWithId(item)) continue;
            const m = item as unknown as UserMemory;
            sanitizedMems.push({
              ...m,
              sourcePuzzleIds: Array.isArray(m.sourcePuzzleIds) ? m.sourcePuzzleIds : [],
            });
          }
          await db.userMemories.clear();
          if (sanitizedMems.length > 0) {
            await db.userMemories.bulkPut(sanitizedMems);
          }
        }

        if (Array.isArray(rawPayload.canvasNodes)) {
          const sanitizedNodes: CanvasNodeRecord[] = [];
          for (const item of rawPayload.canvasNodes) {
            if (!isRecordWithId(item)) continue;
            const n = item as unknown as CanvasNodeRecord;
            const prev = localNodeById.get(n.id);
            sanitizedNodes.push({
              ...n,
              imageDataUrl:
                sanitizeImageDataUrl(n.imageDataUrl) ??
                sanitizeImageDataUrl(prev?.imageDataUrl),
              deletedAt: n.deletedAt ?? null,
            });
          }
          await db.canvasNodes.clear();
          if (sanitizedNodes.length > 0) {
            await db.canvasNodes.bulkPut(sanitizedNodes);
          }
        }

        if (Array.isArray(rawPayload.canvasEdges)) {
          const sanitizedEdges: CanvasEdgeRecord[] = [];
          for (const item of rawPayload.canvasEdges) {
            if (!isRecordWithId(item)) continue;
            const e = item as unknown as CanvasEdgeRecord;
            sanitizedEdges.push({
              ...e,
              deletedAt: e.deletedAt ?? null,
            });
          }
          await db.canvasEdges.clear();
          if (sanitizedEdges.length > 0) {
            await db.canvasEdges.bulkPut(sanitizedEdges);
          }
        }

        if (Array.isArray(rawPayload.canvasStrokes)) {
          const sanitizedStrokes: CanvasStrokeRecord[] = [];
          for (const item of rawPayload.canvasStrokes) {
            if (!isRecordWithId(item)) continue;
            const s = item as unknown as CanvasStrokeRecord;
            sanitizedStrokes.push({
              ...s,
              points: Array.isArray(s.points) ? s.points : [],
              deletedAt: s.deletedAt ?? null,
            });
          }
          await db.canvasStrokes.clear();
          if (sanitizedStrokes.length > 0) {
            await db.canvasStrokes.bulkPut(sanitizedStrokes);
          }
        }
      },
    );
  });

  // Record syncedRev ONLY after the single atomic transaction commits
  cloud.setSyncedRev(snap.cloud_rev);
  return snap;
}

/**
 * Downloads and reconstructs chapters for any active local book whose text was omitted
 * from the cloud snapshot (`chapters.length === 0 && contentKey`).
 * Runs with bounded concurrency (3) inside `runWithoutDirtyTracking` so hydration never marks local state dirty.
 */
export async function hydrateCloudBooksAfterPull(
  onProgress?: (done: number, total: number, title: string) => void,
): Promise<{ hydrated: number; failed: number; total: number }> {
  if (!cloud.loggedIn) return { hydrated: 0, failed: 0, total: 0 };

  const allBooks = await db.books.toArray();
  const pending = allBooks.filter(
    (b) =>
      !b.deletedAt &&
      (!Array.isArray(b.chapters) || b.chapters.length === 0) &&
      typeof b.contentKey === 'string' &&
      b.contentKey.length > 0,
  );
  const total = pending.length;
  if (total === 0) return { hydrated: 0, failed: 0, total: 0 };

  let hydrated = 0;
  let failed = 0;
  let done = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < pending.length) {
      const idx = cursor++;
      const book = pending[idx];
      try {
        const rawText = await cloud.fetchBookText(book);
        if (!rawText) {
          failed += 1;
          continue;
        }
        const rebuilt = rebuildChaptersFromText(rawText, book.cloudChapterManifest);
        const totalChars =
          rebuilt.reduce((acc, ch) => acc + ch.charCount, 0) ||
          book.totalChars ||
          rawText.length;
        const lastChapterIndex = Math.min(
          Math.max(0, book.lastChapterIndex ?? 0),
          Math.max(0, rebuilt.length - 1),
        );
        await runWithoutDirtyTracking(async () => {
          await db.books.update(book.id, {
            chapters: rebuilt,
            totalChars,
            lastChapterIndex,
          });
        });
        hydrated += 1;
      } catch {
        failed += 1;
      } finally {
        done += 1;
        onProgress?.(done, total, book.title);
      }
    }
  };

  const concurrency = Math.min(3, total);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { hydrated, failed, total };
}

/**
 * Downloads the latest cloud snapshot, performs a lossless CRDT-inspired merge with local IndexedDB,
 * writes the merged tables atomically, hydrates any newly merged cloud book texts, and uploads
 * the merged result back to cloud (advancing cloud_rev without losing either device's notes/books).
 */
export async function mergeCloudAndLocalAndUpload(
  onProgress?: (label: string) => void,
): Promise<{ cloudRev: number; updatedAt: number; summary: CloudSummary } | null> {
  onProgress?.('正在拉取云端快照...');
  const snap = await cloud.download();
  if (!snap) return null;

  const remotePayload = stripDangerousKeys(
    (snap.payload && typeof snap.payload === 'object' ? snap.payload : {}) as Record<
      string,
      unknown
    >,
  ) as SnapshotTables;

  onProgress?.('正在智能合并双端书籍、高亮与拼图...');
  await runWithoutDirtyTracking(async () => {
    await db.transaction(
      'rw',
      [
        db.books,
        db.bookChunks,
        db.readingPlans,
        db.dominoTiles,
        db.dailyThoughtSnapshots,
        db.puzzles,
        db.userMemories,
        db.canvasNodes,
        db.canvasEdges,
        db.canvasStrokes,
      ],
      async () => {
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

        const merged = mergeCloudAndLocalSnapshots(
          {
            books,
            readingPlans,
            dominoTiles,
            dailyThoughtSnapshots,
            puzzles,
            userMemories,
            canvasNodes,
            canvasEdges,
            canvasStrokes,
          },
          remotePayload,
        );

        await Promise.all([
          db.books.clear(),
          db.readingPlans.clear(),
          db.dominoTiles.clear(),
          db.dailyThoughtSnapshots.clear(),
          db.puzzles.clear(),
          db.userMemories.clear(),
          db.canvasNodes.clear(),
          db.canvasEdges.clear(),
          db.canvasStrokes.clear(),
        ]);

        if (merged.books.length > 0) await db.books.bulkPut(merged.books);
        if (merged.readingPlans.length > 0) await db.readingPlans.bulkPut(merged.readingPlans);
        if (merged.dominoTiles.length > 0) await db.dominoTiles.bulkPut(merged.dominoTiles);
        if (merged.dailyThoughtSnapshots.length > 0) {
          await db.dailyThoughtSnapshots.bulkPut(merged.dailyThoughtSnapshots);
        }
        if (merged.puzzles.length > 0) await db.puzzles.bulkPut(merged.puzzles);
        if (merged.userMemories.length > 0) await db.userMemories.bulkPut(merged.userMemories);
        if (merged.canvasNodes.length > 0) await db.canvasNodes.bulkPut(merged.canvasNodes);
        if (merged.canvasEdges.length > 0) await db.canvasEdges.bulkPut(merged.canvasEdges);
        if (merged.canvasStrokes.length > 0) await db.canvasStrokes.bulkPut(merged.canvasStrokes);
      },
    );
  });

  await hydrateCloudBooksAfterPull((done, total, title) => {
    onProgress?.(`正在补拉合并后正文 (${done}/${total})《${title}》`);
  });

  onProgress?.('正在校验并上传合并后存档...');
  await syncPendingBookContents();
  const prepared = await buildPreparedCloudSnapshot();
  if (prepared.overBudget) {
    throw new CloudError(
      413,
      `合并后存档 ${(prepared.bytes / 1048576).toFixed(1)} MB 超过 8 MB 上限，请先精简数据`,
      'PAYLOAD_TOO_LARGE',
    );
  }

  const res = await cloud.upload({
    payload: prepared.payload,
    summary: prepared.summary,
    expectedRev: snap.cloud_rev,
    force: false,
  });

  return {
    cloudRev: res.cloud_rev,
    updatedAt: res.updated_at,
    summary: prepared.summary,
  };
}

export function formatCloudTimestamp(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return '刚刚';
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return '未知时间';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatCloudErrorMessage(err: unknown): string {
  if (err instanceof CloudError) {
    if (err.code === 'USER_QUOTA_EXCEEDED') {
      const used = Number(err.extra?.used_bytes ?? 0);
      const limit = Number(err.extra?.limit_bytes ?? 0);
      const mb = (n: number) => `${(n / 1024 / 1024).toFixed(0)} MB`;
      return limit > 0
        ? `云端正文空间已满（已用 ${mb(used)} / 上限 ${mb(limit)}），请删除不用的书或改用本地备份`
        : '云端正文空间已满，请删除不用的书或改用本地备份';
    }
    if (err.status === 413) return err.message || '存档超过服务端大小限制，请先精简数据';
    if (err.status === 429) {
      const sec = Number(err.extra?.retry_after_sec ?? 60);
      const wait = Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 60;
      return `尝试过于频繁，请 ${wait} 秒后再试`;
    }
    if (err.status === 401) return '登录已失效，请重新登录';
    return err.message || '云同步请求失败';
  }
  return '网络异常，稍后重试';
}
