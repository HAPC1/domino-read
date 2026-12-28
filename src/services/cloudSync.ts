import { db, runWithoutDirtyTracking } from '../db/schema.ts';
import {
  buildSnapshot,
  cloud,
  CloudError,
  decodeText,
  DEFAULT_CLOUD_LIMITS,
  deviceName,
  getCachedCloudLimits,
  setCachedCloudLimits,
  slimPayload,
  SNAPSHOT_SCHEMA_VERSION,
  SNAPSHOT_TABLES,
  summarizeSnapshot,
  type CloudLimits,
  type CloudMeta,
  type CloudSnapshot,
  type CloudSummary,
  type SnapshotPayload,
} from '../lib/domino-cloud.ts';
import type {
  BookChapter,
  BookRecord,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  CloudChapterManifestEntry,
  CloudSyncedSettings,
  DailyThoughtSnapshot,
  DominoTile,
  HighlightRecord,
  Puzzle,
  ReadingPlan,
  UserMemory,
} from '../types/domino';
import { createId, formatDateKey } from '../utils/date.ts';
import {
  isRecordWithId,
  sanitizeImageDataUrl,
  sanitizeReadingSkills,
  stripDangerousKeys,
} from '../utils/sanitize.ts';
import { splitTextToParagraphs, splitTxtByHeadings } from '../utils/textSplit.ts';
import { indexBookInBackground } from './rag.ts';
import { recordDiagnostic } from './storageGuard.ts';

export {
  cloud,
  CloudError,
  decodeText,
  DEFAULT_CLOUD_LIMITS,
  deviceName,
  getCachedCloudLimits,
  setCachedCloudLimits,
  SNAPSHOT_SCHEMA_VERSION,
  SNAPSHOT_TABLES,
  summarizeSnapshot,
  type CloudLimits,
  type CloudMeta,
  type CloudSnapshot,
  type CloudSummary,
  type SnapshotPayload,
};

export const MAX_CLOUD_COVER_CHARS = 45_000;

/** Reads current cloud limits (from server `/auth/config` cache, falling back to defaults). */
export function getCloudLimits(): CloudLimits {
  return getCachedCloudLimits();
}

export async function refreshCloudLimits(): Promise<CloudLimits> {
  try {
    const cfg = await cloud.authConfig();
    if (cfg.limits) {
      return setCachedCloudLimits(cfg.limits);
    }
  } catch {
    // keep cached/default limits when offline
  }
  return getCachedCloudLimits();
}

const coverCompressCache = new Map<string, string>();

/**
 * Compresses a book cover data URL into a compact JPEG (<= 260×360, <= 45 KB)
 * so it can travel inside `BookRecord.cloudCoverDataUrl` without bloating the cloud snapshot budget.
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
  pendingPayload?: SnapshotPayload;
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
 * when within the server-configured `max_book_bytes` limit.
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
  const { max_book_bytes } = getCloudLimits();
  if (byteLength > max_book_bytes) {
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
    let res: { attached: boolean; tooLarge: boolean; byteLength: number };
    try {
      res = await attachBookTextIfWithinLimit(book, text);
    } catch (err) {
      if (err instanceof CloudError && err.code === 'USER_QUOTA_EXCEEDED') {
        skippedTooLarge += 1;
        recordDiagnostic('warn', 'cloud.content', `Book ${book.id} skipped: cloud storage quota exceeded`);
        continue;
      }
      throw err;
    }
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
 * T2: Checks whether local IndexedDB has ZERO user content across all user tables
 * (books, puzzles, plans, highlights, canvas nodes/edges/strokes, memories).
 */
export async function isLocalDatabaseEmpty(): Promise<boolean> {
  const [books, puzzles, plans, highlights, snapshots, nodes, edges, strokes, memories] =
    await Promise.all([
      db.books.toArray(),
      db.puzzles.toArray(),
      db.readingPlans.toArray(),
      db.highlights.toArray(),
      db.dailyThoughtSnapshots.toArray(),
      db.canvasNodes.toArray(),
      db.canvasEdges.toArray(),
      db.canvasStrokes.toArray(),
      db.userMemories.count(),
    ]);
  const activeBooks = books.filter((b) => !b.deletedAt).length;
  const activePuzzles = puzzles.filter((p) => !p.deletedAt).length;
  const activePlans = plans.filter((p) => !p.deletedAt).length;
  const activeHighlights = highlights.filter((h) => !h.deletedAt).length;
  const activeSnapshots = snapshots.filter(
    (s) =>
      !s.deletedAt &&
      (s.readingWords > 0 ||
        (s.aiChatSnapshot?.length ?? 0) > 0 ||
        Boolean(s.userReflection?.trim()) ||
        Boolean(s.aiSummary?.trim()) ||
        (s.highlights?.length ?? 0) > 0),
  ).length;
  const activeCanvas =
    nodes.filter((n) => !n.deletedAt).length +
    edges.filter((e) => !e.deletedAt).length +
    strokes.filter((s) => !s.deletedAt).length;
  return (
    activeBooks === 0 &&
    activePuzzles === 0 &&
    activePlans === 0 &&
    activeHighlights === 0 &&
    activeSnapshots === 0 &&
    activeCanvas === 0 &&
    memories === 0
  );
}

/**
 * T1/T2: Evaluates cloud vs local sync decision strictly under v2.0 Constitution:
 * - Never auto-merges.
 * - Never silently overwrites non-empty local data when versions diverge.
 * - Only auto-pulls when local DB is completely empty and cloud has data (`cloud_rev > 0`).
 */
export function evaluateSyncResolution(params: {
  remoteRev: number;
  syncedRev: number;
  localEmpty: boolean;
  cloudPending: boolean;
}): 'in_sync' | 'auto_pull' | 'conflict' | 'upload_pending' {
  const { remoteRev, syncedRev, localEmpty, cloudPending } = params;
  if (remoteRev !== syncedRev) {
    if (localEmpty && remoteRev > 0) {
      return 'auto_pull';
    }
    return 'conflict';
  }
  if (cloudPending) {
    if (syncedRev > 0 && localEmpty) {
      return 'conflict';
    }
    return 'upload_pending';
  }
  return 'in_sync';
}

/**
 * 单机用户首次绑定空云端账号（cloud_rev === 0）时，立即首传本地书架与笔记。
 * 云端已有数据或本地为空时返回 uploaded: false（绝不静默覆盖）。
 */
export async function autoFirstUploadIfCloudEmpty(
  meta: CloudMeta,
  settings?: CloudSyncedSettings,
): Promise<{
  uploaded: boolean;
  books?: number;
  cloudRev?: number;
  skippedTooLarge?: number;
  overBudget?: boolean;
}> {
  if (!cloud.loggedIn || meta.cloud_rev !== 0) return { uploaded: false };

  const localEmpty = await isLocalDatabaseEmpty();
  if (localEmpty) {
    return { uploaded: false };
  }
  const activeBooksCount = (await db.books.toArray()).filter((b) => !b.deletedAt).length;

  const contentRes = await syncPendingBookContents();
  const prepared = await buildPreparedCloudSnapshot(settings);
  if (prepared.overBudget) {
    return {
      uploaded: false,
      skippedTooLarge: contentRes.skippedTooLarge,
      overBudget: true,
    };
  }

  const res = await cloud.upload({
    payload: prepared.payload,
    summary: prepared.summary,
    expectedRev: 0,
  });
  return {
    uploaded: true,
    books: activeBooksCount,
    cloudRev: res.cloud_rev,
    skippedTooLarge: contentRes.skippedTooLarge,
  };
}

/**
 * Computes accurate local summary using the single-source `summarizeSnapshot`.
 */
export async function computeLocalCloudSummary(): Promise<CloudSummary> {
  const [books, puzzles, readingPlans, dominoTiles] = await Promise.all([
    db.books.toArray(),
    db.puzzles.toArray(),
    db.readingPlans.toArray(),
    db.dominoTiles.toArray(),
  ]);
  return summarizeSnapshot({ books, puzzles, readingPlans, dominoTiles });
}

/**
 * T3 + T6 + T8: Builds and slims a cloud snapshot payload from the single-source `SNAPSHOT_TABLES`,
 * stamps `schemaVersion`, attaches synced settings (`readingSkills` & `dailyGoal` only — never appearance/BYOK),
 * and performs an automatic aggressive second-pass slim retry when over server `max_snapshot_bytes`.
 */
export async function buildPreparedCloudSnapshot(
  settings?: CloudSyncedSettings,
  maxBytesOverride?: number,
): Promise<{
  payload: SnapshotPayload;
  summary: CloudSummary;
  stripped: string[];
  bytes: number;
  overBudget: boolean;
  autoSlimmed: boolean;
}> {
  const maxSnapshotBytes = maxBytesOverride ?? getCloudLimits().max_snapshot_bytes;
  const { payload } = await buildSnapshot(db);
  payload.schemaVersion = SNAPSHOT_SCHEMA_VERSION;

  if (settings && (settings.readingSkills?.length || typeof settings.dailyGoal === 'number')) {
    const cleanSettings: CloudSyncedSettings = {};
    if (Array.isArray(settings.readingSkills) && settings.readingSkills.length > 0) {
      cleanSettings.readingSkills = settings.readingSkills;
    }
    if (
      typeof settings.dailyGoal === 'number' &&
      Number.isFinite(settings.dailyGoal) &&
      settings.dailyGoal >= 100
    ) {
      cleanSettings.dailyGoal = Math.round(settings.dailyGoal);
    }
    if (cleanSettings.readingSkills || cleanSettings.dailyGoal) {
      payload.settings = cleanSettings;
    }
  }

  const rawBooks = await Promise.all(
    ((payload.books as Array<Record<string, unknown>>) ?? []).map(async (b) => {
      const copy: Record<string, unknown> = { ...b };
      delete copy.fileBlob;

      // Preserve a compact <= 45 KB JPEG cover in `cloudCoverDataUrl`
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
        // Strip local-only EPUB inline illustrations; if chapter text is too large for inline snapshot (>512KB),
        // omit chapters so one oversized/unattached book never bricks cloud metadata & progress sync.
        const strippedChapters = (copy.chapters as BookChapter[]).map(
          ({ images: _omit, ...rest }) => rest,
        );
        if (utf8ByteLength(JSON.stringify(strippedChapters)) > 512 * 1024) {
          copy.chapters = [];
        } else {
          copy.chapters = strippedChapters;
        }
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

  const slim = slimPayload(payload, maxSnapshotBytes);
  let finalPayload = slim.payload as SnapshotPayload;
  let finalBytes = slim.bytes;
  let finalOverBudget = slim.overBudget;
  const stripped = [...slim.stripped];
  let autoSlimmed = false;

  // T3: Automatic extra-slim retry pass when over budget (always preserving contentKey & cloudChapterManifest)
  if (finalOverBudget) {
    autoSlimmed = true;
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
        if (typeof v === 'string' && v.startsWith('data:') && v.length > 512) {
          delete rec[field];
          stripped.push(`${prefix}:${String(rec.id ?? '?')}:${field}`);
        }
      }
    };
    stripHeavyDataUrl(finalPayload.readingPlans as unknown[], 'coverImageDataUrl', 'plan');
    stripHeavyDataUrl(finalPayload.dominoTiles as unknown[], 'customImageDataUrl', 'tile');
    stripHeavyDataUrl(finalPayload.canvasNodes as unknown[], 'imageDataUrl', 'canvas');
    stripHeavyDataUrl(finalPayload.books as unknown[], 'cloudCoverDataUrl', 'book');
    stripHeavyDataUrl(finalPayload.books as unknown[], 'epilogueImageDataUrl', 'book');

    finalBytes = utf8ByteLength(JSON.stringify(finalPayload));
    finalOverBudget = finalBytes > maxSnapshotBytes;

    // Second aggressive slim pass: trim non-essential verbose fields (long summaries, ink strokes, old chat logs)
    // while keeping contentKey, highlights, puzzles, and progress intact.
    if (finalOverBudget) {
      for (const item of (finalPayload.books as Array<Record<string, unknown>>) ?? []) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.bookSummary === 'string' && item.bookSummary.length > 1200) {
          item.bookSummary = item.bookSummary.slice(0, 1200);
          stripped.push(`book:${String(item.id ?? '?')}:bookSummary`);
        }
        if (item.inkAnnotations) {
          delete item.inkAnnotations;
          stripped.push(`book:${String(item.id ?? '?')}:inkAnnotations`);
        }
        if (Array.isArray(item.chapters) && item.chapters.length > 0) {
          item.chapters = [];
          stripped.push(`book:${String(item.id ?? '?')}:chapters`);
        }
      }
      for (const item of (finalPayload.puzzles as Array<Record<string, unknown>>) ?? []) {
        if (!item || typeof item !== 'object') continue;
        if (Array.isArray(item.rawChatTurns) && item.rawChatTurns.length > 6) {
          item.rawChatTurns = item.rawChatTurns.slice(-6);
          stripped.push(`puzzle:${String(item.id ?? '?')}:rawChatTurns`);
        }
      }
      finalBytes = utf8ByteLength(JSON.stringify(finalPayload));
      finalOverBudget = finalBytes > maxSnapshotBytes;
    }
  }

  if (stripped.length > 0) {
    recordDiagnostic('info', 'cloud.slim', `Trimmed ${stripped.length} heavy fields for sync`);
  }

  const summary = await computeLocalCloudSummary();
  return {
    payload: finalPayload,
    summary,
    stripped,
    bytes: finalBytes,
    overBudget: finalOverBudget,
    autoSlimmed,
  };
}

/**
 * T3: One-tap user action ("清理大图片") that clears heavy local inline images
 * (raw covers, epilogue custom art, plan covers, custom tile photos) while keeping
 * compact thumbnails and all books/notes/highlights intact.
 */
export async function cleanupLargeLocalImages(): Promise<{ cleanedCount: number }> {
  let cleanedCount = 0;
  await db.transaction(
    'rw',
    [db.books, db.readingPlans, db.dominoTiles, db.canvasNodes],
    async () => {
      const [books, plans, tiles, nodes] = await Promise.all([
        db.books.toArray(),
        db.readingPlans.toArray(),
        db.dominoTiles.toArray(),
        db.canvasNodes.toArray(),
      ]);
      const now = Date.now();

      for (const b of books) {
        const patch: Partial<BookRecord> = {};
        if (b.coverDataUrl && b.coverDataUrl.length > MAX_CLOUD_COVER_CHARS) {
          patch.coverDataUrl = b.cloudCoverDataUrl;
          cleanedCount += 1;
        }
        if (b.epilogueImageDataUrl && b.epilogueImageDataUrl.length > 4096) {
          patch.epilogueImageDataUrl = undefined;
          cleanedCount += 1;
        }
        if (Object.keys(patch).length > 0) {
          await db.books.update(b.id, { ...patch, updatedAt: now });
        }
      }
      for (const p of plans) {
        if (p.coverImageDataUrl && p.coverImageDataUrl.length > 4096) {
          await db.readingPlans.update(p.id, { coverImageDataUrl: undefined, updatedAt: now });
          cleanedCount += 1;
        }
      }
      for (const t of tiles) {
        if (t.customImageDataUrl && t.customImageDataUrl.length > 4096) {
          await db.dominoTiles.update(t.id, { customImageDataUrl: undefined, updatedAt: now });
          cleanedCount += 1;
        }
      }
      for (const n of nodes) {
        if (n.imageDataUrl && n.imageDataUrl.length > 4096) {
          await db.canvasNodes.update(n.id, { imageDataUrl: undefined, updatedAt: now });
          cleanedCount += 1;
        }
      }
    },
  );
  return { cleanedCount };
}

export interface DownloadedCloudSnapshot extends CloudSnapshot {
  syncedSettings?: CloudSyncedSettings;
}

/**
 * Extracts normalized `readingSkills` and `dailyGoal` from a cloud snapshot payload
 * (never extracts appearance/font/lineHeight/BYOK).
 */
export function extractSyncedSettingsFromPayload(
  rawPayload: Record<string, unknown>,
): CloudSyncedSettings | undefined {
  const rawSettings = rawPayload.settings;
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    return undefined;
  }
  const rec = rawSettings as Record<string, unknown>;
  const readingSkills = sanitizeReadingSkills(rec.readingSkills);
  const dailyGoal =
    typeof rec.dailyGoal === 'number' && Number.isFinite(rec.dailyGoal) && rec.dailyGoal >= 100
      ? Math.round(rec.dailyGoal)
      : undefined;
  if (!readingSkills && !dailyGoal) return undefined;
  return { readingSkills, dailyGoal };
}

/**
 * Downloads and applies a cloud snapshot atomically in ONE Dexie transaction across
 * all v6 tables (including highlights & canvas), normalizing legacy v1 snapshots without
 * `schemaVersion` or standalone `highlights`, and returning synced settings (`readingSkills`, `dailyGoal`).
 */
export async function downloadAndApplyCloudSnapshot(): Promise<DownloadedCloudSnapshot | null> {
  const snap = await cloud.download();
  if (!snap) return null;

  const rawPayload = stripDangerousKeys(
    (snap.payload && typeof snap.payload === 'object' ? snap.payload : {}) as Record<
      string,
      unknown
    >,
  );
  const syncedSettings = extractSyncedSettingsFromPayload(rawPayload);

  await runWithoutDirtyTracking(async () => {
    await db.transaction(
      'rw',
      [
        db.books,
        db.bookChunks,
        db.readingPlans,
        db.dominoTiles,
        db.dailyThoughtSnapshots,
        db.highlights,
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
              ragStatus: canKeepLocalChapters ? prev?.ragStatus : 'pending',
              coverDataUrl: safeCover,
              cloudCoverDataUrl:
                safeCloudCover ?? sanitizeImageDataUrl(prev?.cloudCoverDataUrl),
              epilogueImageDataUrl: safeEpilogue,
              readChunkIds: Array.isArray(b.readChunkIds) ? b.readChunkIds : [],
              awardedPageKeys: Array.isArray(b.awardedPageKeys)
                ? b.awardedPageKeys
                : prev?.awardedPageKeys,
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

        const sanitizedSnaps: DailyThoughtSnapshot[] = [];
        if (Array.isArray(rawPayload.dailyThoughtSnapshots)) {
          for (const item of rawPayload.dailyThoughtSnapshots) {
            if (!isRecordWithId(item)) continue;
            const s = item as unknown as DailyThoughtSnapshot;
            sanitizedSnaps.push({
              ...s,
              bookIds: Array.isArray(s.bookIds) ? s.bookIds : [],
              highlights: Array.isArray(s.highlights) ? s.highlights : [],
              aiChatSnapshot: Array.isArray(s.aiChatSnapshot) ? s.aiChatSnapshot : [],
              deletedAt: s.deletedAt ?? null,
            });
          }
          await db.dailyThoughtSnapshots.clear();
          if (sanitizedSnaps.length > 0) {
            await db.dailyThoughtSnapshots.bulkPut(sanitizedSnaps);
          }
        }

        // T5 + T6: Restore standalone highlights table (with legacy snapshot-embedded fallback)
        if (Array.isArray(rawPayload.highlights) || sanitizedSnaps.length > 0) {
          const hlMap = new Map<string, HighlightRecord>();
          if (Array.isArray(rawPayload.highlights)) {
            for (const item of rawPayload.highlights) {
              if (!isRecordWithId(item)) continue;
              const h = item as unknown as HighlightRecord;
              hlMap.set(h.id, {
                ...h,
                dateKey:
                  typeof h.dateKey === 'string' && h.dateKey
                    ? h.dateKey
                    : formatDateKey(new Date(h.createdAt || Date.now())),
                deletedAt: h.deletedAt ?? null,
              });
            }
          }
          for (const s of sanitizedSnaps) {
            for (const h of s.highlights ?? []) {
              if (h?.id && !hlMap.has(h.id)) {
                hlMap.set(h.id, {
                  ...h,
                  dateKey: s.dateKey || formatDateKey(new Date(h.createdAt || Date.now())),
                  snapshotId: s.id,
                  deletedAt: null,
                });
              }
            }
          }
          await db.highlights.clear();
          if (hlMap.size > 0) {
            await db.highlights.bulkPut(Array.from(hlMap.values()));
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
              deletedAt: p.deletedAt ?? null,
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
  return { ...snap, syncedSettings };
}

/**
 * T9: Rebuilds missing local RAG search indexes (`bookChunks`) for active books
 * with bounded concurrency (<= 2) in the background without blocking UI.
 */
export async function rebuildMissingBookIndexes(
  onProgress?: (done: number, total: number, title: string) => void,
): Promise<{ indexed: number; total: number }> {
  const activeBooks = (await db.books.toArray()).filter(
    (b) => !b.deletedAt && Array.isArray(b.chapters) && b.chapters.length > 0,
  );
  if (activeBooks.length === 0) return { indexed: 0, total: 0 };

  const missing: BookRecord[] = [];
  for (const book of activeBooks) {
    const chunkCount = await db.bookChunks.where('bookId').equals(book.id).count();
    if (chunkCount === 0) {
      missing.push(book);
    }
  }

  const total = missing.length;
  if (total === 0) return { indexed: 0, total: 0 };

  let indexed = 0;
  let done = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < missing.length) {
      const idx = cursor++;
      const book = missing[idx];
      try {
        await indexBookInBackground(book);
        indexed += 1;
      } catch (err) {
        recordDiagnostic(
          'warn',
          'rag.autoIndex',
          `Index rebuild failed for ${book.id}: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      } finally {
        done += 1;
        onProgress?.(done, total, book.title);
      }
    }
  };

  const concurrency = Math.min(2, total);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { indexed, total };
}

/**
 * Downloads and reconstructs chapters for any active local book whose text was omitted
 * from the cloud snapshot (`chapters.length === 0 && contentKey`), then automatically
 * schedules background book search indexing (T9, concurrency <= 2).
 */
let activeHydrationPromise: Promise<{ hydrated: number; failed: number; total: number }> | null =
  null;

export async function hydrateCloudBooksAfterPull(
  onProgress?: (done: number, total: number, title: string) => void,
  onIndexProgress?: (done: number, total: number, title: string) => void,
  opts?: { skipIndex?: boolean },
): Promise<{ hydrated: number; failed: number; total: number }> {
  if (!cloud.loggedIn) return { hydrated: 0, failed: 0, total: 0 };
  if (activeHydrationPromise) return activeHydrationPromise;

  activeHydrationPromise = (async () => {
  const allBooks = await db.books.toArray();
  const pending = allBooks.filter(
    (b) =>
      !b.deletedAt &&
      (!Array.isArray(b.chapters) || b.chapters.length === 0) &&
      typeof b.contentKey === 'string' &&
      b.contentKey.length > 0,
  );
  const total = pending.length;

  let hydrated = 0;
  let failed = 0;
  let done = 0;
  let cursor = 0;

  if (total > 0) {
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
              ragStatus: 'pending',
            });
          });
          hydrated += 1;
        } catch (err) {
          recordDiagnostic(
            'warn',
            'cloud.hydrate',
            `Hydrate failed for ${book.id}: ${err instanceof Error ? err.message : 'unknown'}`,
          );
          failed += 1;
        } finally {
          done += 1;
          onProgress?.(done, total, book.title);
        }
      }
    };

    const concurrency = Math.min(3, total);
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  // T9: Non-blocking automatic index rebuild for synced books missing bookChunks
  if (!opts?.skipIndex) {
    void rebuildMissingBookIndexes(onIndexProgress).catch(() => undefined);
  }

  return { hydrated, failed, total };
  })();

  try {
    return await activeHydrationPromise;
  } finally {
    activeHydrationPromise = null;
  }
}

export function formatCloudTimestamp(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return '刚刚';
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return '刚刚';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatCloudErrorMessage(err: unknown): string {
  if (err instanceof CloudError) {
    if (err.code === 'USER_QUOTA_EXCEEDED') {
      return '云端书架空间快满啦，可以先清理不用的书，或者把资料导出到本机保存';
    }
    if (err.status === 413) {
      return '这次内容太多，没能上传，可以到设置里点「清理大图片」再试试';
    }
    if (err.status === 429) {
      const sec = Number(err.extra?.retry_after_sec ?? 60);
      const wait = Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 60;
      return `点得有点快啦，请等 ${wait} 秒后再试`;
    }
    if (err.status === 401) return '登录过期了，请重新登录一下';
    return err.message || '云同步暂时没连上，稍后会自动再试';
  }
  return '网络开小差了，稍后会自动再试';
}
