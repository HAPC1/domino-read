import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cloneCanvasSnapshot,
  createHistoryStack,
  diffCanvasSnapshots,
  pushHistoryEntry,
  redoHistoryStack,
  undoHistoryStack,
  type CanvasSnapshot,
} from '../src/features/cards/canvasHistory.ts';

function makeNode(id: string, x = 0, y = 0, title = 'Card') {
  return {
    id,
    type: 'note' as const,
    x,
    y,
    width: 240,
    zIndex: 12,
    title,
    content: 'hello',
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
  };
}

function makeEdge(id: string, fromNodeId: string, toNodeId: string) {
  return {
    id,
    fromNodeId,
    toNodeId,
    label: '关联',
    style: 'solid' as const,
    color: 'sage' as const,
    directed: true,
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
  };
}

function makeStroke(id: string) {
  return {
    id,
    tool: 'pen' as const,
    color: '#d64545',
    width: 3,
    points: [
      { x: 0, y: 0, p: 0.5 },
      { x: 20, y: 30, p: 0.5 },
    ],
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
  };
}

describe('Canvas Undo/Redo History Engine', () => {
  it('supports undo, redo, and clears redo branch on new mutation', () => {
    const s0: CanvasSnapshot = { nodes: [makeNode('n1', 10, 20)], edges: [], strokes: [] };
    const s1: CanvasSnapshot = { nodes: [makeNode('n1', 100, 200)], edges: [], strokes: [] };
    const s2: CanvasSnapshot = {
      nodes: [makeNode('n1', 100, 200), makeNode('n2', 300, 400)],
      edges: [makeEdge('e1', 'n1', 'n2')],
      strokes: [],
    };

    let stack = createHistoryStack<CanvasSnapshot>(10);
    stack = pushHistoryEntry(stack, cloneCanvasSnapshot(s0), '移动卡片', { now: 1000 });
    stack = pushHistoryEntry(stack, cloneCanvasSnapshot(s1), '新增卡片', { now: 2000 });

    const u1 = undoHistoryStack(stack, cloneCanvasSnapshot(s2), 3000);
    assert.ok(u1.restored);
    assert.equal(u1.restored.label, '新增卡片');
    assert.equal(u1.restored.snapshot.nodes.length, 1);
    assert.equal(u1.nextStack.past.length, 1);
    assert.equal(u1.nextStack.future.length, 1);

    const r1 = redoHistoryStack(u1.nextStack, cloneCanvasSnapshot(s1), 3500);
    assert.ok(r1.restored);
    assert.equal(r1.restored.snapshot.nodes.length, 2);
    assert.equal(r1.restored.snapshot.edges.length, 1);

    // Undo once, then make a brand-new edit -> future must be cleared
    const u2 = undoHistoryStack(r1.nextStack, cloneCanvasSnapshot(s2), 4000);
    const branched = pushHistoryEntry(u2.nextStack, cloneCanvasSnapshot(s1), '新建分支', {
      now: 5000,
    });
    assert.equal(branched.future.length, 0);
  });

  it('coalesces rapid edits with the same coalesceKey into a single undo step', () => {
    const initial: CanvasSnapshot = { nodes: [makeNode('n1', 0, 0, 'A')], edges: [], strokes: [] };
    const mid: CanvasSnapshot = { nodes: [makeNode('n1', 0, 0, 'AB')], edges: [], strokes: [] };
    const final: CanvasSnapshot = { nodes: [makeNode('n1', 0, 0, 'ABC')], edges: [], strokes: [] };

    let stack = createHistoryStack<CanvasSnapshot>(20);
    stack = pushHistoryEntry(stack, initial, '修改卡片', {
      coalesceKey: 'node:n1',
      now: 1000,
    });
    stack = pushHistoryEntry(stack, mid, '修改卡片', {
      coalesceKey: 'node:n1',
      now: 1400,
    });
    assert.equal(stack.past.length, 1);

    const undone = undoHistoryStack(stack, final, 1800);
    assert.equal(undone.restored?.snapshot.nodes[0].title, 'A');
  });

  it('enforces maxSize bound on history stack', () => {
    let stack = createHistoryStack<CanvasSnapshot>(3);
    for (let i = 0; i < 6; i++) {
      stack = pushHistoryEntry(
        stack,
        { nodes: [makeNode(`n${i}`)], edges: [], strokes: [] },
        `op-${i}`,
        { now: i * 2000 },
      );
    }
    assert.equal(stack.past.length, 3);
    assert.equal(stack.past[0].label, 'op-3');
    assert.equal(stack.past[2].label, 'op-5');
  });

  it('computes exact DB upsert and soft-delete diffs across nodes, edges, and strokes', () => {
    const before: CanvasSnapshot = {
      nodes: [makeNode('n1', 10, 10), makeNode('n2', 50, 50)],
      edges: [makeEdge('e1', 'n1', 'n2')],
      strokes: [makeStroke('s1')],
    };
    const after: CanvasSnapshot = {
      nodes: [makeNode('n1', 99, 10), makeNode('n3', 80, 80)],
      edges: [],
      strokes: [makeStroke('s1'), makeStroke('s2')],
    };

    const diff = diffCanvasSnapshots(before, after);
    assert.deepEqual(
      diff.nodesToUpsert.map((n) => n.id).sort(),
      ['n1', 'n3'],
    );
    assert.deepEqual(diff.nodeIdsToDelete, ['n2']);
    assert.deepEqual(diff.edgeIdsToDelete, ['e1']);
    assert.deepEqual(diff.edgesToUpsert, []);
    assert.deepEqual(
      diff.strokesToUpsert.map((s) => s.id),
      ['s2'],
    );
    assert.deepEqual(diff.strokeIdsToDelete, []);
  });
});
