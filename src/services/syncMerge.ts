import type {
  BookBookmark,
  BookRecord,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  ChatTurnSnapshot,
  DailyThoughtSnapshot,
  DominoTile,
  HighlightItem,
  Puzzle,
  ReadingPlan,
  TileStatus,
  UserMemory,
} from '../types/domino';

const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i;

function sanitizeImageDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 10 * 1024 * 1024) return undefined;
  return SAFE_RASTER_DATA_URL_RE.test(trimmed) ? trimmed : undefined;
}

const TILE_STATUS_RANK: Record<TileStatus, number> = {
  missed: 0,
  locked: 1,
  draft: 1,
  rest: 2,
  lit: 3,
  sealed: 4,
};

function ts(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function unionStrings(a?: string[], b?: string[]): string[] {
  const out = new Set<string>();
  if (Array.isArray(a)) {
    for (const s of a) if (typeof s === 'string' && s) out.add(s);
  }
  if (Array.isArray(b)) {
    for (const s of b) if (typeof s === 'string' && s) out.add(s);
  }
  return Array.from(out);
}

function mergeBookmarks(
  a?: BookBookmark[],
  b?: BookBookmark[],
): BookBookmark[] | undefined {
  const map = new Map<string, BookBookmark>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item?.id) continue;
      const prev = map.get(item.id);
      if (!prev || ts(item.createdAt) >= ts(prev.createdAt)) {
        map.set(item.id, item);
      }
    }
  }
  if (map.size === 0) return undefined;
  return Array.from(map.values()).sort((x, y) => ts(y.createdAt) - ts(x.createdAt));
}

function mergeHighlights(a?: HighlightItem[], b?: HighlightItem[]): HighlightItem[] {
  const map = new Map<string, HighlightItem>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item?.id) continue;
      const prev = map.get(item.id);
      if (!prev) {
        map.set(item.id, item);
      } else {
        // Prefer whichever version has a note or W3C context anchors
        map.set(item.id, {
          ...prev,
          ...item,
          note: item.note || prev.note,
          prefix: item.prefix || prev.prefix,
          suffix: item.suffix || prev.suffix,
          paragraphIndex: item.paragraphIndex ?? prev.paragraphIndex,
        });
      }
    }
  }
  return Array.from(map.values()).sort((x, y) => ts(x.createdAt) - ts(y.createdAt));
}

function mergeChatTurns(
  a?: ChatTurnSnapshot[],
  b?: ChatTurnSnapshot[],
): ChatTurnSnapshot[] {
  const map = new Map<string, ChatTurnSnapshot>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const turn of list) {
      if (!turn || typeof turn.content !== 'string') continue;
      const key = `${turn.role}:${ts(turn.timestamp)}:${turn.content.slice(0, 48)}`;
      const prev = map.get(key);
      if (!prev || (!prev.puzzleId && turn.puzzleId)) {
        map.set(key, turn);
      }
    }
  }
  return Array.from(map.values()).sort((x, y) => ts(x.timestamp) - ts(y.timestamp));
}

function mergeByIdLWW<T extends { id: string; updatedAt?: number; createdAt?: number }>(
  local: T[],
  remote: T[],
  customMerge?: (older: T, newer: T) => T,
): T[] {
  const map = new Map<string, T>();
  for (const item of remote) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of local) {
    if (!item?.id) continue;
    const other = map.get(item.id);
    if (!other) {
      map.set(item.id, item);
      continue;
    }
    const localTs = ts(item.updatedAt ?? item.createdAt);
    const otherTs = ts(other.updatedAt ?? other.createdAt);
    const [older, newer] = localTs >= otherTs ? [other, item] : [item, other];
    map.set(item.id, customMerge ? customMerge(older, newer) : newer);
  }
  return Array.from(map.values());
}

export interface SnapshotTables {
  books?: BookRecord[];
  readingPlans?: ReadingPlan[];
  dominoTiles?: DominoTile[];
  dailyThoughtSnapshots?: DailyThoughtSnapshot[];
  puzzles?: Puzzle[];
  userMemories?: UserMemory[];
  canvasNodes?: CanvasNodeRecord[];
  canvasEdges?: CanvasEdgeRecord[];
  canvasStrokes?: CanvasStrokeRecord[];
}

/**
 * Deterministic CRDT-inspired merge between local and cloud snapshots.
 * Guarantees neither device's books, highlights, AI chats, puzzles, or lit dominoes are lost.
 */
export function mergeCloudAndLocalSnapshots(
  local: SnapshotTables,
  remote: SnapshotTables,
): Required<SnapshotTables> {
  const books = mergeByIdLWW<BookRecord>(
    Array.isArray(local.books) ? local.books : [],
    Array.isArray(remote.books) ? remote.books : [],
    (older, newer) => {
      const newerChapters = Array.isArray(newer.chapters) ? newer.chapters : [];
      const olderChapters = Array.isArray(older.chapters) ? older.chapters : [];
      const canKeepOlderChapters =
        newerChapters.length === 0 &&
        olderChapters.length > 0 &&
        (!newer.contentKey || !older.contentKey || newer.contentKey === older.contentKey);

      const safeCloudCover =
        sanitizeImageDataUrl(newer.cloudCoverDataUrl) ??
        sanitizeImageDataUrl(older.cloudCoverDataUrl);
      const safeCover =
        sanitizeImageDataUrl(newer.coverDataUrl) ??
        safeCloudCover ??
        sanitizeImageDataUrl(older.coverDataUrl);

      const readMoreRecently =
        ts(newer.lastReadAt) >= ts(older.lastReadAt) ? newer : older;

      return {
        ...older,
        ...newer,
        chapters: canKeepOlderChapters ? olderChapters : newerChapters,
        fileBlob: newer.fileBlob ?? older.fileBlob,
        coverDataUrl: safeCover,
        cloudCoverDataUrl: safeCloudCover,
        epilogueImageDataUrl:
          sanitizeImageDataUrl(newer.epilogueImageDataUrl) ??
          sanitizeImageDataUrl(older.epilogueImageDataUrl),
        readChunkIds: unionStrings(older.readChunkIds, newer.readChunkIds),
        bookmarks: mergeBookmarks(older.bookmarks, newer.bookmarks),
        chapterOutlines:
          older.chapterOutlines || newer.chapterOutlines
            ? { ...(older.chapterOutlines ?? {}), ...(newer.chapterOutlines ?? {}) }
            : undefined,
        lastChapterIndex: readMoreRecently.lastChapterIndex,
        lastPageIndex: readMoreRecently.lastPageIndex,
        lastParagraphIndex: readMoreRecently.lastParagraphIndex,
        lastScrollTop: readMoreRecently.lastScrollTop,
        lastReadAt: Math.max(ts(older.lastReadAt), ts(newer.lastReadAt)) || undefined,
        updatedAt: Math.max(ts(older.updatedAt), ts(newer.updatedAt)),
      };
    },
  );

  const readingPlans = mergeByIdLWW<ReadingPlan>(
    Array.isArray(local.readingPlans) ? local.readingPlans : [],
    Array.isArray(remote.readingPlans) ? remote.readingPlans : [],
    (older, newer) => ({
      ...older,
      ...newer,
      coverImageDataUrl:
        sanitizeImageDataUrl(newer.coverImageDataUrl) ??
        sanitizeImageDataUrl(older.coverImageDataUrl),
      updatedAt: Math.max(ts(older.updatedAt), ts(newer.updatedAt)),
    }),
  );

  // Merge dominoTiles by unique compound key (planId + tileIndex) so Dexie &[planId+tileIndex] never collides
  const tileMap = new Map<string, DominoTile>();
  for (const list of [
    Array.isArray(remote.dominoTiles) ? remote.dominoTiles : [],
    Array.isArray(local.dominoTiles) ? local.dominoTiles : [],
  ]) {
    for (const tile of list) {
      if (!tile?.id) continue;
      const pairKey = `${tile.planId}:${tile.tileIndex}`;
      const prev = tileMap.get(pairKey);
      if (!prev) {
        tileMap.set(pairKey, tile);
        continue;
      }
      const [older, newer] =
        ts(tile.updatedAt) >= ts(prev.updatedAt) ? [prev, tile] : [tile, prev];
      const bestStatus =
        (TILE_STATUS_RANK[newer.status] ?? 0) >= (TILE_STATUS_RANK[older.status] ?? 0)
          ? newer.status
          : older.status;
      tileMap.set(pairKey, {
        ...older,
        ...newer,
        status: bestStatus,
        completedDimensions: unionStrings(
          older.completedDimensions,
          newer.completedDimensions,
        ),
        puzzleIds: unionStrings(older.puzzleIds, newer.puzzleIds),
        readingWords: Math.max(ts(older.readingWords), ts(newer.readingWords)),
        readingSeconds: Math.max(ts(older.readingSeconds), ts(newer.readingSeconds)),
        autoReadSeconds:
          Math.max(ts(older.autoReadSeconds), ts(newer.autoReadSeconds)) || undefined,
        isFlipped: Boolean(older.isFlipped || newer.isFlipped),
        isToppled: Boolean(older.isToppled || newer.isToppled),
        customImageDataUrl:
          sanitizeImageDataUrl(newer.customImageDataUrl) ??
          sanitizeImageDataUrl(older.customImageDataUrl),
        updatedAt: Math.max(ts(older.updatedAt), ts(newer.updatedAt)),
      });
    }
  }
  const dominoTiles = Array.from(tileMap.values());

  // Merge dailyThoughtSnapshots by dateKey so highlights & AI chats from both devices survive
  const snapByDate = new Map<string, DailyThoughtSnapshot>();
  for (const list of [
    Array.isArray(remote.dailyThoughtSnapshots) ? remote.dailyThoughtSnapshots : [],
    Array.isArray(local.dailyThoughtSnapshots) ? local.dailyThoughtSnapshots : [],
  ]) {
    for (const snap of list) {
      if (!snap?.id) continue;
      const key = snap.dateKey || snap.id;
      const prev = snapByDate.get(key);
      if (!prev) {
        snapByDate.set(key, snap);
        continue;
      }
      const [older, newer] =
        ts(snap.updatedAt) >= ts(prev.updatedAt) ? [prev, snap] : [snap, prev];
      snapByDate.set(key, {
        ...older,
        ...newer,
        bookIds: unionStrings(older.bookIds, newer.bookIds),
        highlights: mergeHighlights(older.highlights, newer.highlights),
        aiChatSnapshot: mergeChatTurns(older.aiChatSnapshot, newer.aiChatSnapshot),
        readingWords: Math.max(ts(older.readingWords), ts(newer.readingWords)),
        readingSeconds: Math.max(ts(older.readingSeconds), ts(newer.readingSeconds)),
        headline: newer.headline?.trim() || older.headline || '',
        aiSummary: newer.aiSummary?.trim() || older.aiSummary || '',
        userReflection: newer.userReflection?.trim() || older.userReflection || '',
        sealed: Boolean(older.sealed || newer.sealed),
        updatedAt: Math.max(ts(older.updatedAt), ts(newer.updatedAt)),
      });
    }
  }
  const dailyThoughtSnapshots = Array.from(snapByDate.values());

  const puzzles = mergeByIdLWW<Puzzle>(
    Array.isArray(local.puzzles) ? local.puzzles : [],
    Array.isArray(remote.puzzles) ? remote.puzzles : [],
  );

  const userMemories = mergeByIdLWW<UserMemory>(
    Array.isArray(local.userMemories) ? local.userMemories : [],
    Array.isArray(remote.userMemories) ? remote.userMemories : [],
    (older, newer) => ({
      ...older,
      ...newer,
      sourcePuzzleIds: unionStrings(older.sourcePuzzleIds, newer.sourcePuzzleIds),
      updatedAt: Math.max(ts(older.updatedAt), ts(newer.updatedAt)),
    }),
  );

  const canvasNodes = mergeByIdLWW<CanvasNodeRecord>(
    Array.isArray(local.canvasNodes) ? local.canvasNodes : [],
    Array.isArray(remote.canvasNodes) ? remote.canvasNodes : [],
    (older, newer) => ({
      ...older,
      ...newer,
      imageDataUrl:
        sanitizeImageDataUrl(newer.imageDataUrl) ??
        sanitizeImageDataUrl(older.imageDataUrl),
      updatedAt: Math.max(ts(older.updatedAt), ts(newer.updatedAt)),
    }),
  );

  const canvasEdges = mergeByIdLWW<CanvasEdgeRecord>(
    Array.isArray(local.canvasEdges) ? local.canvasEdges : [],
    Array.isArray(remote.canvasEdges) ? remote.canvasEdges : [],
  );

  const canvasStrokes = mergeByIdLWW<CanvasStrokeRecord>(
    Array.isArray(local.canvasStrokes) ? local.canvasStrokes : [],
    Array.isArray(remote.canvasStrokes) ? remote.canvasStrokes : [],
  );

  return {
    books,
    readingPlans,
    dominoTiles,
    dailyThoughtSnapshots,
    puzzles,
    userMemories,
    canvasNodes,
    canvasEdges,
    canvasStrokes,
  };
}
