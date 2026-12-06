import { db } from '../db/schema';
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
import type { BookChapter, BookRecord } from '../types/domino';
import { createId } from '../utils/date';
import { splitTextToParagraphs, splitTxtByHeadings } from '../utils/epub';

export {
  cloud,
  CloudError,
  decodeText,
  deviceName,
  type CloudMeta,
  type CloudSnapshot,
  type CloudSummary,
};

export const MAX_BOOK_TEXT_BYTES = 15 * 1024 * 1024;
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const CANVAS_TABLES = ['canvasNodes', 'canvasEdges', 'canvasStrokes'] as const;

export interface ConflictState {
  local: CloudSummary;
  remote: CloudMeta;
  pendingPayload?: Record<string, unknown[]>;
}

/**
 * Serializes a book's chapters into plain UTF-8 text suitable for cloud content upload.
 */
export function extractBookPlainText(book: Pick<BookRecord, 'chapters'>): string {
  if (!Array.isArray(book.chapters) || book.chapters.length === 0) return '';
  const sections: string[] = [];
  for (const ch of book.chapters) {
    const paras = Array.isArray(ch.paragraphs)
      ? ch.paragraphs.map((p) => p.trim()).filter(Boolean)
      : [];
    if (paras.length === 0) continue;
    const title = ch.title?.trim();
    if (title && paras[0] !== title) {
      sections.push(`${title}\n\n${paras.join('\n\n')}`);
    } else {
      sections.push(paras.join('\n\n'));
    }
  }
  return sections.join('\n\n').trim();
}

/**
 * Reconstructs BookChapter[] from downloaded plain UTF-8 text on a new device.
 */
export function rebuildChaptersFromText(text: string): BookChapter[] {
  const paragraphs = splitTextToParagraphs(text);
  if (paragraphs.length === 0) {
    return [{ id: createId('ch'), title: '正文', paragraphs: ['（空文档）'], charCount: 0 }];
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
 * Serially uploads local books that lack `contentKey` (respecting server concurrency limit of 8).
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
    if (book.contentKey) continue;
    const text = extractBookPlainText(book);
    if (!text) continue;
    const res = await attachBookTextIfWithinLimit(book, text);
    if (res.tooLarge) {
      skippedTooLarge += 1;
      continue;
    }
    if (res.attached && book.contentKey) {
      await db.books.update(book.id, {
        contentKey: book.contentKey,
        updatedAt: Date.now(),
      });
      uploaded += 1;
    }
  }

  return { uploaded, skippedTooLarge };
}

/**
 * Computes accurate local summary aligned with the product glossary and current Dexie v5 schema.
 */
export async function computeLocalCloudSummary(): Promise<CloudSummary> {
  const [allBooks, allPuzzles, allTiles] = await Promise.all([
    db.books.toArray(),
    db.puzzles.toArray(),
    db.dominoTiles.toArray(),
  ]);

  const activeBooks = allBooks.filter((b) => !b.deletedAt);
  const days = new Set(
    allTiles
      .map((t) => t.dateKey)
      .filter((k): k is string => typeof k === 'string' && k.length > 0),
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
 * Builds and slims a cloud snapshot payload while preserving v5 Inspiration Canvas tables
 * and stripping large local-only blobs/chapters/covers so 20+ books stay under the 8 MB limit.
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

  const rawBooks = ((payload.books as Array<Record<string, unknown>>) ?? []).map((b) => {
    const copy: Record<string, unknown> = { ...b };
    delete copy.fileBlob;
    if (typeof copy.contentKey === 'string' && copy.contentKey.length > 0) {
      // Text is stored separately in cloud book_contents; omit full chapter paragraphs in snapshot
      copy.chapters = [];
    }
    if (
      typeof copy.epilogueImageDataUrl === 'string' &&
      copy.epilogueImageDataUrl.startsWith('data:') &&
      copy.epilogueImageDataUrl.length > 2048
    ) {
      delete copy.epilogueImageDataUrl;
    }
    return copy;
  });
  payload.books = rawBooks;

  const slim = slimPayload(payload as Record<string, any[]>);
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

/**
 * Applies cloud snapshot using `cloud.downloadAndApply(db)` so `syncedRev` is only recorded
 * after the core IndexedDB transaction succeeds, then restores v5 Canvas tables atomically
 * (rolling back `syncedRev` if canvas table persistence throws).
 */
export async function downloadAndApplyCloudSnapshot(): Promise<CloudSnapshot | null> {
  const prevRev = cloud.syncedRev;
  const snap = await cloud.downloadAndApply(db);
  if (!snap) return null;

  const payload = (snap.payload ?? {}) as Record<string, unknown>;
  const hasCanvasData = CANVAS_TABLES.some((t) => Array.isArray(payload[t]));
  if (hasCanvasData) {
    try {
      await db.transaction(
        'rw',
        [db.canvasNodes, db.canvasEdges, db.canvasStrokes],
        async () => {
          if (Array.isArray(payload.canvasNodes)) {
            await db.canvasNodes.clear();
            if (payload.canvasNodes.length > 0) {
              await db.canvasNodes.bulkPut(payload.canvasNodes as never[]);
            }
          }
          if (Array.isArray(payload.canvasEdges)) {
            await db.canvasEdges.clear();
            if (payload.canvasEdges.length > 0) {
              await db.canvasEdges.bulkPut(payload.canvasEdges as never[]);
            }
          }
          if (Array.isArray(payload.canvasStrokes)) {
            await db.canvasStrokes.clear();
            if (payload.canvasStrokes.length > 0) {
              await db.canvasStrokes.bulkPut(payload.canvasStrokes as never[]);
            }
          }
        },
      );
    } catch (err) {
      // Roll back syncedRev so next sync never silently overwrites cloud with partial state
      cloud.setSyncedRev(prevRev);
      throw err;
    }
  }

  return snap;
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
    if (err.status === 413) return err.message || '存档超过服务端大小限制，请先精简数据';
    if (err.status === 401) return '登录已失效，请重新登录';
    return err.message || '云同步请求失败';
  }
  return '网络异常，稍后重试';
}
