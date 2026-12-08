import { db, runWithoutDirtyTracking } from './schema';
import {
  ensureSeedData,
  getOrCreateTodaySnapshot,
  getOrCreateTodaySnapshotInTx,
  seedPublicDomainBooks,
} from './boot';
import type {
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  ChatTurnSnapshot,
  DominoTile,
  HighlightItem,
  Puzzle,
  ReadingPlan,
} from '../types/domino';
import { addDaysToDateKey, createId, formatDateKey } from '../utils/date';
import { tokenizeText } from '../utils/tokenizer';

export { ensureSeedData, getOrCreateTodaySnapshot, seedPublicDomainBooks };

async function syncReadingWordsToActiveDominoInTx(
  deltaWords: number,
  now: number,
): Promise<void> {
  const today = formatDateKey();
  const activePlans = await db.readingPlans
    .where('status')
    .equals('active')
    .toArray();

  for (const plan of activePlans) {
    if (plan.deletedAt || plan.archivedAt) continue;
    const tile = await db.dominoTiles
      .where('planId')
      .equals(plan.id)
      .and((t) => t.dateKey === today)
      .first();
    if (!tile) continue;

    const prevWords = tile.readingWords ?? 0;
    const nextWords = prevWords + deltaWords;
    const threshold = plan.dailyWordThreshold || 1500;

    let overflowDelta = 0;
    if (prevWords >= threshold) {
      overflowDelta = deltaWords;
    } else if (nextWords > threshold) {
      overflowDelta = nextWords - threshold;
    }

    const nextStatus =
      tile.status === 'sealed'
        ? 'sealed'
        : nextWords >= threshold || (tile.puzzleIds?.length ?? 0) > 0
          ? 'lit'
          : tile.status === 'locked'
            ? 'draft'
            : tile.status;

    await db.dominoTiles.update(tile.id, {
      readingWords: nextWords,
      status: nextStatus,
      updatedAt: now,
    });

    if (overflowDelta > 0) {
      await db.readingPlans.update(plan.id, {
        makeupWordPool: (plan.makeupWordPool || 0) + overflowDelta,
        updatedAt: now,
      });
    }
  }
}

export async function recordReadingWords(
  bookId: string,
  deltaWords: number,
): Promise<void> {
  if (deltaWords <= 0) return;
  const now = Date.now();
  await db.transaction(
    'rw',
    [db.dailyThoughtSnapshots, db.readingPlans, db.dominoTiles],
    async () => {
      const snap = await getOrCreateTodaySnapshotInTx();
      await db.dailyThoughtSnapshots.put({
        ...snap,
        bookIds: snap.bookIds.includes(bookId)
          ? snap.bookIds
          : [...snap.bookIds, bookId],
        readingWords: snap.readingWords + deltaWords,
        updatedAt: now,
      });
      await syncReadingWordsToActiveDominoInTx(deltaWords, now);
    },
  );
}

export async function recordReadingSeconds(
  bookId: string,
  deltaSeconds: number,
): Promise<void> {
  if (deltaSeconds <= 0) return;
  const now = Date.now();
  const today = formatDateKey();
  await db.transaction(
    'rw',
    [db.dailyThoughtSnapshots, db.readingPlans, db.dominoTiles],
    async () => {
      const snap = await getOrCreateTodaySnapshotInTx();
      await db.dailyThoughtSnapshots.put({
        ...snap,
        bookIds: snap.bookIds.includes(bookId)
          ? snap.bookIds
          : [...snap.bookIds, bookId],
        readingSeconds: (snap.readingSeconds ?? 0) + deltaSeconds,
        updatedAt: now,
      });

      const activePlans = await db.readingPlans
        .where('status')
        .equals('active')
        .toArray();
      for (const plan of activePlans) {
        if (plan.deletedAt || plan.archivedAt) continue;
        const tile = await db.dominoTiles
          .where('planId')
          .equals(plan.id)
          .and((t) => t.dateKey === today)
          .first();
        if (!tile) continue;
        await db.dominoTiles.update(tile.id, {
          readingSeconds: (tile.readingSeconds ?? 0) + deltaSeconds,
          updatedAt: now,
        });
      }
    },
  );
}

export async function syncReadingWordsToActiveDomino(
  deltaWords: number,
): Promise<void> {
  if (deltaWords <= 0) return;
  const now = Date.now();
  await db.transaction('rw', [db.readingPlans, db.dominoTiles], async () => {
    await syncReadingWordsToActiveDominoInTx(deltaWords, now);
  });
}

export async function savePuzzleAndLinkDomino(
  puzzle: Puzzle,
): Promise<void> {
  const now = Date.now();
  await db.transaction(
    'rw',
    [db.puzzles, db.userMemories, db.readingPlans, db.dominoTiles],
    async () => {
      await db.puzzles.put(puzzle);

      if (puzzle.tags.length > 0) {
        const memId = `mem_topic_${puzzle.bookId}_${puzzle.tags[0]}`;
        const existingMem = await db.userMemories.get(memId);
        const mergedSourceIds = Array.from(
          new Set([...(existingMem?.sourcePuzzleIds ?? []), puzzle.id]),
        );
        await db.userMemories.put({
          id: memId,
          category: 'topic',
          content: `在《${puzzle.bookTitle}》中关注主题：${puzzle.tags.join('、')}（${puzzle.topicTitle}）`,
          sourcePuzzleIds: mergedSourceIds,
          createdAt: existingMem?.createdAt ?? now,
          updatedAt: now,
        });
      }

      const activePlans = await db.readingPlans
        .where('status')
        .equals('active')
        .toArray();

      for (const plan of activePlans) {
        if (plan.deletedAt || plan.archivedAt) continue;
        const tile = await db.dominoTiles
          .where('planId')
          .equals(plan.id)
          .and((t) => t.dateKey === puzzle.dateKey)
          .first();
        if (!tile) continue;

        const nextPuzzleIds = Array.from(
          new Set([...(tile.puzzleIds ?? []), puzzle.id]),
        );
        await db.dominoTiles.update(tile.id, {
          puzzleIds: nextPuzzleIds,
          status: tile.status === 'sealed' ? 'sealed' : 'lit',
          updatedAt: now,
        });
      }
    },
  );
}

export function computePlanGrid(
  totalDaysInput: number,
  preferredCols?: number,
): { totalDays: number; rows: number; cols: number } {
  const totalDays = Math.max(3, Math.min(365, Math.round(totalDaysInput || 21)));
  let cols: number;
  if (preferredCols && preferredCols >= 3 && preferredCols <= 7) {
    cols = Math.min(totalDays, Math.round(preferredCols));
  } else if (totalDays <= 7) {
    cols = totalDays;
  } else if (totalDays === 30) {
    cols = 6;
  } else if (totalDays % 7 === 0) {
    cols = 7;
  } else if (totalDays % 6 === 0 && totalDays <= 36) {
    cols = 6;
  } else if (totalDays % 5 === 0 && totalDays <= 25) {
    cols = 5;
  } else {
    cols = 7;
  }
  const rows = Math.ceil(totalDays / cols);
  return { totalDays, rows, cols };
}

export async function createReadingPlanWithTiles(input: {
  title: string;
  totalDays: number;
  gridRows?: number;
  gridCols?: number;
  dailyWordThreshold: number;
  makeupWordThreshold?: number;
  allowRestDays: boolean;
  coverImageDataUrl?: string;
}): Promise<ReadingPlan> {
  const now = Date.now();
  const computed = computePlanGrid(input.totalDays, input.gridCols);
  const totalDays = computed.totalDays;
  const cols = input.gridCols ?? computed.cols;
  const rows = input.gridRows ?? Math.ceil(totalDays / cols);

  const plan: ReadingPlan = {
    id: createId('plan'),
    title: input.title.trim() || `${totalDays} 天精读多米诺`,
    gridRows: rows,
    gridCols: cols,
    totalTiles: totalDays,
    totalDays,
    allowRestDays: input.allowRestDays,
    revealMode: input.coverImageDataUrl ? 'puzzle_image' : 'custom_per_tile',
    coverImageDataUrl: input.coverImageDataUrl,
    dailyWordThreshold: Math.max(100, input.dailyWordThreshold),
    makeupWordThreshold: Math.max(300, input.makeupWordThreshold ?? input.dailyWordThreshold * 2),
    makeupWordPool: 0,
    dimensions: ['阅读字数', '思考拼图'],
    status: 'active',
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
  };

  const baseDate = new Date();
  const tiles: DominoTile[] = Array.from({ length: totalDays }, (_, idx) => {
    const dateKey = addDaysToDateKey(baseDate, idx);
    return {
      id: createId('tile'),
      planId: plan.id,
      tileIndex: idx,
      dateKey,
      status: idx === 0 ? 'draft' : 'locked',
      completedDimensions: [],
      puzzleIds: [],
      readingWords: 0,
      readingSeconds: 0,
      isToppled: false,
      isFlipped: false,
      createdAt: now,
      updatedAt: now,
    };
  });

  await db.transaction('rw', db.readingPlans, db.dominoTiles, async () => {
    await db.readingPlans.add(plan);
    await db.dominoTiles.bulkAdd(tiles);
  });

  return plan;
}

export async function updateReadingPlan(
  planId: string,
  updates: {
    title?: string;
    dailyWordThreshold?: number;
    makeupWordThreshold?: number;
    allowRestDays?: boolean;
    coverImageDataUrl?: string | undefined;
  },
): Promise<void> {
  const existing = await db.readingPlans.get(planId);
  if (!existing) return;
  const nextTitle =
    updates.title !== undefined
      ? updates.title.trim() || existing.title
      : existing.title;
  const nextDaily =
    updates.dailyWordThreshold !== undefined
      ? Math.max(100, Math.round(updates.dailyWordThreshold))
      : existing.dailyWordThreshold;
  const nextMakeup =
    updates.makeupWordThreshold !== undefined
      ? Math.max(300, Math.round(updates.makeupWordThreshold))
      : existing.makeupWordThreshold;
  const nextCover =
    'coverImageDataUrl' in updates
      ? updates.coverImageDataUrl
      : existing.coverImageDataUrl;

  await db.readingPlans.update(planId, {
    title: nextTitle,
    dailyWordThreshold: nextDaily,
    makeupWordThreshold: nextMakeup,
    allowRestDays: updates.allowRestDays ?? existing.allowRestDays,
    coverImageDataUrl: nextCover,
    revealMode: nextCover ? 'puzzle_image' : 'custom_per_tile',
    updatedAt: Date.now(),
  });
}

export async function archiveReadingPlan(
  planId: string,
  archive: boolean,
): Promise<void> {
  await db.readingPlans.update(planId, {
    archivedAt: archive ? Date.now() : null,
    updatedAt: Date.now(),
  });
}

export async function softDeleteReadingPlan(planId: string): Promise<void> {
  await db.readingPlans.update(planId, {
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export async function updatePuzzle(
  puzzleId: string,
  updates: {
    topicTitle: string;
    aiSummary: string;
    insights: string[];
    tags: string[];
  },
): Promise<Puzzle | null> {
  const existing = await db.puzzles.get(puzzleId);
  if (!existing) return null;

  const cleanTitle = updates.topicTitle.trim() || existing.topicTitle;
  const cleanSummary = updates.aiSummary.trim();
  const cleanInsights = updates.insights
    .map((s) => s.trim())
    .filter(Boolean);
  const cleanTags = Array.from(
    new Set(
      updates.tags
        .map((t) => t.trim().replace(/^#+/, ''))
        .filter(Boolean),
    ),
  );

  const tokens = tokenizeText(
    `${cleanTitle} ${existing.userAnchorQuote} ${cleanSummary} ${cleanInsights.join(' ')} ${cleanTags.join(' ')}`,
  );

  const next: Puzzle = {
    ...existing,
    topicTitle: cleanTitle,
    aiSummary: cleanSummary,
    insights: cleanInsights,
    tags: cleanTags,
    tokens,
    updatedAt: Date.now(),
  };

  await db.puzzles.put(next);
  return next;
}

export async function deletePuzzleAndUnlinkDomino(
  puzzleId: string,
): Promise<void> {
  await db.transaction(
    'rw',
    [db.puzzles, db.dominoTiles, db.canvasNodes, db.canvasEdges, db.userMemories],
    async () => {
      await db.puzzles.delete(puzzleId);
      const now = Date.now();
      const linkedTiles = await db.dominoTiles
        .filter((t) => Boolean(t.puzzleIds?.includes(puzzleId)))
        .toArray();
      for (const tile of linkedTiles) {
        const nextIds = (tile.puzzleIds ?? []).filter((id) => id !== puzzleId);
        await db.dominoTiles.update(tile.id, {
          puzzleIds: nextIds,
          updatedAt: now,
        });
      }

      const linkedNodes = await db.canvasNodes
        .where('puzzleId')
        .equals(puzzleId)
        .toArray();
      for (const node of linkedNodes) {
        await db.canvasNodes.update(node.id, { deletedAt: now, updatedAt: now });
        const attachedEdges = await db.canvasEdges
          .filter((e) => e.fromNodeId === node.id || e.toNodeId === node.id)
          .toArray();
        for (const edge of attachedEdges) {
          await db.canvasEdges.update(edge.id, { deletedAt: now, updatedAt: now });
        }
      }

      const linkedMemories = await db.userMemories
        .filter((m) => Boolean(m.sourcePuzzleIds?.includes(puzzleId)))
        .toArray();
      for (const mem of linkedMemories) {
        const remainingIds = (mem.sourcePuzzleIds ?? []).filter((id) => id !== puzzleId);
        if (remainingIds.length === 0 && mem.id.startsWith('mem_topic_')) {
          await db.userMemories.delete(mem.id);
        } else {
          await db.userMemories.update(mem.id, {
            sourcePuzzleIds: remainingIds,
            updatedAt: now,
          });
        }
      }
    },
  );
}

export async function deleteBookAndCleanup(bookId: string): Promise<void> {
  const now = Date.now();
  await db.transaction(
    'rw',
    [db.books, db.bookChunks, db.canvasNodes, db.canvasEdges],
    async () => {
      await db.books.delete(bookId);
      await db.bookChunks.where('bookId').equals(bookId).delete();
      const linkedBookNodes = await db.canvasNodes
        .where('bookId')
        .equals(bookId)
        .filter((n) => n.type === 'book' && !n.deletedAt)
        .toArray();
      for (const node of linkedBookNodes) {
        await db.canvasNodes.update(node.id, { deletedAt: now, updatedAt: now });
        const attachedEdges = await db.canvasEdges
          .filter((e) => e.fromNodeId === node.id || e.toNodeId === node.id)
          .toArray();
        for (const edge of attachedEdges) {
          await db.canvasEdges.update(edge.id, { deletedAt: now, updatedAt: now });
        }
      }
    },
  );
}

export async function appendHighlight(highlight: HighlightItem): Promise<void> {
  await db.transaction('rw', db.dailyThoughtSnapshots, async () => {
    const snap = await getOrCreateTodaySnapshotInTx();
    await db.dailyThoughtSnapshots.put({
      ...snap,
      bookIds: snap.bookIds.includes(highlight.bookId)
        ? snap.bookIds
        : [...snap.bookIds, highlight.bookId],
      highlights: [...snap.highlights, highlight],
      updatedAt: Date.now(),
    });
  });
}

export async function appendChatTurns(
  turns: ChatTurnSnapshot[],
): Promise<void> {
  await db.transaction('rw', db.dailyThoughtSnapshots, async () => {
    const snap = await getOrCreateTodaySnapshotInTx();
    const bookIdsToAdd = turns
      .map((t) => t.bookId)
      .filter((id): id is string => Boolean(id));
    const nextBookIds = Array.from(new Set([...snap.bookIds, ...bookIdsToAdd]));
    await db.dailyThoughtSnapshots.put({
      ...snap,
      bookIds: nextBookIds,
      aiChatSnapshot: [...snap.aiChatSnapshot, ...turns],
      updatedAt: Date.now(),
    });
  });
}

/**
 * Stamps unsealed chat turns of the specified book in today's (and yesterday's for midnight-spanning chats)
 * snapshot with the saved puzzleId so active conversations stay cleanly isolated per book.
 */
export async function sealChatTurnsIntoPuzzle(
  bookId: string,
  puzzleId: string,
): Promise<void> {
  const today = formatDateKey();
  const yesterday = addDaysToDateKey(new Date(), -1);
  await db.transaction('rw', db.dailyThoughtSnapshots, async () => {
    const snaps = await db.dailyThoughtSnapshots
      .where('dateKey')
      .anyOf([today, yesterday])
      .toArray();
    const now = Date.now();
    for (const snap of snaps) {
      let changed = false;
      const nextTurns = snap.aiChatSnapshot.map((t) => {
        if (!t.puzzleId && t.bookId === bookId) {
          changed = true;
          return { ...t, puzzleId };
        }
        return t;
      });
      if (changed) {
        await db.dailyThoughtSnapshots.update(snap.id, {
          aiChatSnapshot: nextTurns,
          updatedAt: now,
        });
      }
    }
  });
}

export async function saveSnapshotDetail(
  id: string,
  updates: {
    headline: string;
    aiSummary: string;
    userReflection: string;
    sealed: boolean;
  },
): Promise<void> {
  const now = Date.now();
  await db.transaction(
    'rw',
    [db.dailyThoughtSnapshots, db.readingPlans, db.dominoTiles],
    async () => {
      const snap = await db.dailyThoughtSnapshots.get(id);
      await db.dailyThoughtSnapshots.update(id, {
        headline: updates.headline,
        aiSummary: updates.aiSummary,
        userReflection: updates.userReflection,
        sealed: updates.sealed,
        updatedAt: now,
      });
      if (updates.sealed && snap?.dateKey) {
        const activePlans = await db.readingPlans
          .where('status')
          .equals('active')
          .toArray();
        const activePlanIds = new Set(
          activePlans
            .filter((p) => !p.deletedAt && !p.archivedAt)
            .map((p) => p.id),
        );
        const dayTiles = await db.dominoTiles
          .where('dateKey')
          .equals(snap.dateKey)
          .toArray();
        for (const t of dayTiles) {
          if (!activePlanIds.has(t.planId)) continue;
          const hasActivity =
            (t.readingWords ?? 0) > 0 || (t.puzzleIds?.length ?? 0) > 0;
          if (t.status === 'lit' || (t.status === 'draft' && hasActivity)) {
            await db.dominoTiles.update(t.id, {
              status: 'sealed',
              updatedAt: now,
            });
          }
        }
      }
    },
  );
}

export async function saveDistilledUserMemories(
  items: Array<{ category: 'preference' | 'insight' | 'topic'; content: string }>,
  sourcePuzzleIds: string[] = [],
): Promise<void> {
  if (items.length === 0) return;
  const existing = await db.userMemories.toArray();
  const now = Date.now();

  for (const item of items) {
    const trimmed = item.content.trim();
    if (!trimmed) continue;
    const dup = existing.find((e) => e.content === trimmed);
    if (dup) {
      await db.userMemories.update(dup.id, { updatedAt: now });
      continue;
    }
    await db.userMemories.add({
      id: createId('mem'),
      category: item.category,
      content: trimmed,
      sourcePuzzleIds,
      createdAt: now,
      updatedAt: now,
    });
  }
}

export interface BookHighlightEntry extends HighlightItem {
  snapshotId: string;
  dateKey: string;
}

export async function getHighlightsByBook(
  bookId: string,
): Promise<BookHighlightEntry[]> {
  const snapshots = await db.dailyThoughtSnapshots.toArray();
  const list: BookHighlightEntry[] = [];
  for (const snap of snapshots) {
    for (const h of snap.highlights) {
      if (h.bookId === bookId) {
        list.push({
          ...h,
          snapshotId: snap.id,
          dateKey: snap.dateKey,
        });
      }
    }
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

export async function removeHighlightFromSnapshot(
  snapshotId: string,
  highlightId: string,
): Promise<void> {
  const snap = await db.dailyThoughtSnapshots.get(snapshotId);
  if (!snap) return;
  await db.dailyThoughtSnapshots.update(snapshotId, {
    highlights: snap.highlights.filter((h) => h.id !== highlightId),
    updatedAt: Date.now(),
  });
}

export async function loadGlobalCanvasState(): Promise<{
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  strokes: CanvasStrokeRecord[];
}> {
  const [allNodes, allEdges, allStrokes] = await Promise.all([
    db.canvasNodes.toArray(),
    db.canvasEdges.toArray(),
    db.canvasStrokes.toArray(),
  ]);
  return {
    nodes: allNodes.filter((n) => !n.deletedAt),
    edges: allEdges.filter((e) => !e.deletedAt),
    strokes: allStrokes.filter((s) => !s.deletedAt),
  };
}

/**
 * Ensures every saved Puzzle is represented as a first-class Meta-Component node
 * on the single global infinite canvas, migrating any legacy localStorage coordinates.
 */
export async function syncPuzzlesToGlobalCanvas(
  puzzles: Puzzle[],
): Promise<{
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  strokes: CanvasStrokeRecord[];
}> {
  const state = await loadGlobalCanvasState();
  const existingPuzzleIds = new Set(
    state.nodes
      .filter((n) => n.type === 'puzzle' && n.puzzleId)
      .map((n) => n.puzzleId as string),
  );

  // Also check soft-deleted puzzle nodes so explicitly removed puzzle cards aren't silently resurrected unless missing altogether
  const allDbNodes = await db.canvasNodes.toArray();
  const allTrackedPuzzleIds = new Set(
    allDbNodes
      .filter((n) => n.type === 'puzzle' && n.puzzleId)
      .map((n) => n.puzzleId as string),
  );

  let legacyPos: Record<string, { x: number; y: number }> = {};
  try {
    const raw = localStorage.getItem('domino_read_mindmap_pos_v1');
    if (raw) legacyPos = JSON.parse(raw) as Record<string, { x: number; y: number }>;
  } catch {
    // ignore
  }

  const missing = puzzles.filter(
    (p) => !existingPuzzleIds.has(p.id) && !allTrackedPuzzleIds.has(p.id),
  );
  if (missing.length === 0) return state;

  const now = Date.now();
  const maxZ = state.nodes.reduce((mx, n) => Math.max(mx, n.zIndex || 10), 10);
  const created: CanvasNodeRecord[] = [];
  const totalCount = state.nodes.length + missing.length;

  missing.forEach((p, idx) => {
    let x = 0;
    let y = 0;
    if (legacyPos[p.id]) {
      x = legacyPos[p.id].x - 560;
      y = legacyPos[p.id].y - 340;
    } else if (totalCount <= 6 && state.nodes.length === 0) {
      // Centered balanced constellation around world origin (0, 0)
      const angle =
        -Math.PI / 2 + (idx / Math.max(1, missing.length)) * Math.PI * 2;
      const rx = missing.length === 1 ? 0 : 280;
      const ry = missing.length === 1 ? 0 : 175;
      x = Math.round(Math.cos(angle) * rx - 134);
      y = Math.round(Math.sin(angle) * ry - 90);
    } else {
      const col = (state.nodes.length + idx) % 4;
      const row = Math.floor((state.nodes.length + idx) / 4);
      x = Math.round(-460 + col * 310 + (row % 2 === 1 ? 45 : 0));
      y = Math.round(-220 + row * 230);
    }

    created.push({
      id: createId('cnode'),
      type: 'puzzle',
      puzzleId: p.id,
      bookId: p.bookId,
      bookTitle: p.bookTitle,
      title: p.topicTitle,
      x,
      y,
      width: 268,
      rotation: 0,
      zIndex: maxZ + idx + 1,
      tone: 'auto',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
  });

  if (created.length > 0) {
    await db.canvasNodes.bulkPut(created);
  }

  return {
    ...state,
    nodes: [...state.nodes, ...created],
  };
}

export async function upsertCanvasNode(node: CanvasNodeRecord): Promise<void> {
  await db.canvasNodes.put({ ...node, updatedAt: Date.now() });
}

export async function softDeleteCanvasNode(nodeId: string): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', [db.canvasNodes, db.canvasEdges], async () => {
    await db.canvasNodes.update(nodeId, { deletedAt: now, updatedAt: now });
    const attached = await db.canvasEdges
      .filter((e) => e.fromNodeId === nodeId || e.toNodeId === nodeId)
      .toArray();
    for (const e of attached) {
      await db.canvasEdges.update(e.id, { deletedAt: now, updatedAt: now });
    }
  });
}

export async function upsertCanvasEdge(edge: CanvasEdgeRecord): Promise<void> {
  await db.canvasEdges.put({ ...edge, updatedAt: Date.now() });
}

export async function softDeleteCanvasEdge(edgeId: string): Promise<void> {
  const now = Date.now();
  await db.canvasEdges.update(edgeId, { deletedAt: now, updatedAt: now });
}

export async function upsertCanvasStroke(
  stroke: CanvasStrokeRecord,
): Promise<void> {
  await db.canvasStrokes.put({ ...stroke, updatedAt: Date.now() });
}

export async function softDeleteCanvasStroke(strokeId: string): Promise<void> {
  const now = Date.now();
  await db.canvasStrokes.update(strokeId, { deletedAt: now, updatedAt: now });
}

export async function clearAllCanvasStrokes(): Promise<void> {
  const now = Date.now();
  const strokes = await db.canvasStrokes.toArray();
  for (const s of strokes) {
    if (!s.deletedAt) {
      await db.canvasStrokes.update(s.id, { deletedAt: now, updatedAt: now });
    }
  }
}

export async function clearAllLocalData(): Promise<void> {
  await runWithoutDirtyTracking(async () => {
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
      },
    );
  });
}
