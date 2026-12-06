import type {
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
} from '../../types/domino';

export interface CanvasSnapshot {
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  strokes: CanvasStrokeRecord[];
}

export interface HistoryEntry<T> {
  snapshot: T;
  label: string;
  coalesceKey?: string;
  at: number;
}

export interface HistoryStack<T> {
  past: HistoryEntry<T>[];
  future: HistoryEntry<T>[];
  maxSize: number;
}

export interface CanvasSnapshotDiff {
  nodesToUpsert: CanvasNodeRecord[];
  nodeIdsToDelete: string[];
  edgesToUpsert: CanvasEdgeRecord[];
  edgeIdsToDelete: string[];
  strokesToUpsert: CanvasStrokeRecord[];
  strokeIdsToDelete: string[];
}

export function createHistoryStack<T>(maxSize = 40): HistoryStack<T> {
  return { past: [], future: [], maxSize };
}

export function cloneCanvasSnapshot(snap: CanvasSnapshot): CanvasSnapshot {
  return {
    nodes: snap.nodes.map((n) => ({ ...n })),
    edges: snap.edges.map((e) => ({ ...e })),
    strokes: snap.strokes.map((s) => ({ ...s })),
  };
}

/**
 * Push the state BEFORE a mutation onto `past`.
 * Rapid edits with the same `coalesceKey` within `coalesceWindowMs` keep the
 * earliest pre-edit snapshot so typing a sentence undoes cleanly in one step.
 */
export function pushHistoryEntry<T>(
  stack: HistoryStack<T>,
  previousSnapshot: T,
  label: string,
  options?: { coalesceKey?: string; now?: number; coalesceWindowMs?: number },
): HistoryStack<T> {
  const now = options?.now ?? Date.now();
  const coalesceKey = options?.coalesceKey;
  const windowMs = options?.coalesceWindowMs ?? 900;

  if (coalesceKey && stack.past.length > 0) {
    const top = stack.past[stack.past.length - 1];
    if (top.coalesceKey === coalesceKey && now - top.at <= windowMs) {
      const updatedTop: HistoryEntry<T> = { ...top, at: now, label };
      return {
        ...stack,
        past: [...stack.past.slice(0, -1), updatedTop],
        future: [],
      };
    }
  }

  const nextPast = [
    ...stack.past,
    { snapshot: previousSnapshot, label, coalesceKey, at: now },
  ];
  const boundedPast =
    nextPast.length > stack.maxSize
      ? nextPast.slice(nextPast.length - stack.maxSize)
      : nextPast;

  return {
    ...stack,
    past: boundedPast,
    future: [],
  };
}

export function undoHistoryStack<T>(
  stack: HistoryStack<T>,
  currentSnapshot: T,
  now = Date.now(),
): {
  nextStack: HistoryStack<T>;
  restored: HistoryEntry<T> | null;
} {
  if (stack.past.length === 0) {
    return { nextStack: stack, restored: null };
  }
  const target = stack.past[stack.past.length - 1];
  const nextPast = stack.past.slice(0, -1);
  const nextFuture = [
    ...stack.future,
    { snapshot: currentSnapshot, label: target.label, at: now },
  ].slice(-stack.maxSize);

  return {
    nextStack: { ...stack, past: nextPast, future: nextFuture },
    restored: target,
  };
}

export function redoHistoryStack<T>(
  stack: HistoryStack<T>,
  currentSnapshot: T,
  now = Date.now(),
): {
  nextStack: HistoryStack<T>;
  restored: HistoryEntry<T> | null;
} {
  if (stack.future.length === 0) {
    return { nextStack: stack, restored: null };
  }
  const target = stack.future[stack.future.length - 1];
  const nextFuture = stack.future.slice(0, -1);
  const nextPast = [
    ...stack.past,
    { snapshot: currentSnapshot, label: target.label, at: now },
  ].slice(-stack.maxSize);

  return {
    nextStack: { ...stack, past: nextPast, future: nextFuture },
    restored: target,
  };
}

export function diffCanvasSnapshots(
  fromSnap: CanvasSnapshot,
  toSnap: CanvasSnapshot,
): CanvasSnapshotDiff {
  const fromNodes = new Map(fromSnap.nodes.map((n) => [n.id, n]));
  const toNodes = new Map(toSnap.nodes.map((n) => [n.id, n]));
  const nodesToUpsert: CanvasNodeRecord[] = [];
  const nodeIdsToDelete: string[] = [];

  for (const [id, nextNode] of toNodes) {
    const prevNode = fromNodes.get(id);
    if (!prevNode || JSON.stringify(prevNode) !== JSON.stringify(nextNode)) {
      nodesToUpsert.push({ ...nextNode, deletedAt: null });
    }
  }
  for (const id of fromNodes.keys()) {
    if (!toNodes.has(id)) nodeIdsToDelete.push(id);
  }

  const fromEdges = new Map(fromSnap.edges.map((e) => [e.id, e]));
  const toEdges = new Map(toSnap.edges.map((e) => [e.id, e]));
  const edgesToUpsert: CanvasEdgeRecord[] = [];
  const edgeIdsToDelete: string[] = [];

  for (const [id, nextEdge] of toEdges) {
    const prevEdge = fromEdges.get(id);
    if (!prevEdge || JSON.stringify(prevEdge) !== JSON.stringify(nextEdge)) {
      edgesToUpsert.push({ ...nextEdge, deletedAt: null });
    }
  }
  for (const id of fromEdges.keys()) {
    if (!toEdges.has(id)) edgeIdsToDelete.push(id);
  }

  const fromStrokes = new Map(fromSnap.strokes.map((s) => [s.id, s]));
  const toStrokes = new Map(toSnap.strokes.map((s) => [s.id, s]));
  const strokesToUpsert: CanvasStrokeRecord[] = [];
  const strokeIdsToDelete: string[] = [];

  for (const [id, nextStroke] of toStrokes) {
    const prevStroke = fromStrokes.get(id);
    if (!prevStroke || JSON.stringify(prevStroke) !== JSON.stringify(nextStroke)) {
      strokesToUpsert.push({ ...nextStroke, deletedAt: null });
    }
  }
  for (const id of fromStrokes.keys()) {
    if (!toStrokes.has(id)) strokeIdsToDelete.push(id);
  }

  return {
    nodesToUpsert,
    nodeIdsToDelete,
    edgesToUpsert,
    edgeIdsToDelete,
    strokesToUpsert,
    strokeIdsToDelete,
  };
}
