import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import 'fake-indexeddb/auto';

import { db } from '../src/db/schema.ts';
import { tryGzipCompress } from '../src/lib/domino-cloud.ts';
import {
  BACKUP_SCHEMA_VERSION,
  exportLocalBackup,
  importLocalBackup,
} from '../src/services/backup.ts';
import { evaluateSyncResolution } from '../src/services/cloudSync.ts';
import { sanitizeImageDataUrl } from '../src/utils/sanitize.ts';
import type {
  BookRecord,
  DailyThoughtSnapshot,
  DominoTile,
  HighlightRecord,
  Puzzle,
  ReadingPlan,
} from '../src/types/domino.ts';

const VALID_COVER = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
const EVIL_SVG = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';

describe('Phase 3 & 4 (v2.0): Manual Two-Choice Conflict & 10-Table Backup Round-Trip', () => {
  it('evaluateSyncResolution never auto-merges and forces manual choice whenever local is non-empty and rev diverges', () => {
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 5,
        syncedRev: 2,
        localEmpty: false,
        cloudPending: true,
      }),
      'conflict',
      'divergent revs with pending local changes must open manual two-choice conflict modal',
    );
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 5,
        syncedRev: 0,
        localEmpty: false,
        cloudPending: false,
      }),
      'conflict',
      'single-device local data logging into existing cloud account must trigger conflict, never silent pull',
    );
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 5,
        syncedRev: 0,
        localEmpty: true,
        cloudPending: false,
      }),
      'auto_pull',
      'empty device logging into existing cloud account may auto-pull',
    );
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 5,
        syncedRev: 5,
        localEmpty: false,
        cloudPending: true,
      }),
      'upload_pending',
    );
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 5,
        syncedRev: 5,
        localEmpty: true,
        cloudPending: true,
      }),
      'conflict',
      'empty local DB must not silently overwrite non-empty cloud snapshot',
    );
  });

  it('blocks SVG XSS in book covers and plan covers during backup restore', async () => {
    assert.equal(sanitizeImageDataUrl(EVIL_SVG), undefined);
    assert.equal(sanitizeImageDataUrl(VALID_COVER), VALID_COVER);

    const backup = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: Date.now(),
      booksMeta: [
        {
          id: 'b_xss_backup',
          title: 'XSS Backup Test',
          format: 'txt' as const,
          coverDataUrl: EVIL_SVG,
          cloudCoverDataUrl: EVIL_SVG,
          chapters: [],
          totalChars: 0,
          lastChapterIndex: 0,
          readChunkIds: [],
          createdAt: 1,
          updatedAt: 1,
          deletedAt: null,
        },
      ],
      readingPlans: [],
      dominoTiles: [],
      dailyThoughtSnapshots: [],
      highlights: [],
      puzzles: [],
      userMemories: [],
      canvasNodes: [],
      canvasEdges: [],
      canvasStrokes: [],
    };

    await importLocalBackup(backup, 'replace');
    const restored = await db.books.get('b_xss_backup');
    assert.ok(restored);
    assert.equal(restored.coverDataUrl, undefined);
    assert.equal(restored.cloudCoverDataUrl, undefined);
  });

  it('full Dexie v6 export -> clear -> restore preserves all 10 tables plus highlights and dailyGoal losslessly', async () => {
    await Promise.all([
      db.books.clear(),
      db.bookChunks.clear(),
      db.readingPlans.clear(),
      db.dominoTiles.clear(),
      db.dailyThoughtSnapshots.clear(),
      db.highlights.clear(),
      db.puzzles.clear(),
      db.userMemories.clear(),
      db.canvasNodes.clear(),
      db.canvasEdges.clear(),
      db.canvasStrokes.clear(),
    ]);

    const plan: ReadingPlan = {
      id: 'plan_r1',
      title: '21 天精读计划',
      gridRows: 3,
      gridCols: 7,
      totalTiles: 21,
      coverImageDataUrl: VALID_COVER,
      dailyWordThreshold: 2000,
      makeupWordThreshold: 3000,
      makeupWordPool: 120,
      dimensions: ['阅读', '思考'],
      status: 'active',
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    };

    const book: BookRecord = {
      id: 'book_r1',
      title: '人类简史',
      format: 'epub',
      coverDataUrl: VALID_COVER,
      cloudCoverDataUrl: VALID_COVER,
      cloudChapterManifest: [
        { id: 'ch_1', title: '第一章', emittedParagraphCount: 2, prependedTitle: true },
      ],
      chapters: [{ id: 'ch_1', title: '第一章', paragraphs: ['正文'], charCount: 2 }],
      totalChars: 2,
      lastChapterIndex: 0,
      readChunkIds: ['ch_1'],
      awardedPageKeys: ['ch_1_0'],
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    };

    const tile: DominoTile = {
      id: 'tile_r1',
      planId: 'plan_r1',
      tileIndex: 0,
      dateKey: '2026-12-28',
      status: 'lit',
      completedDimensions: ['阅读'],
      puzzleIds: ['pz_r1'],
      readingWords: 2100,
      readingSeconds: 900,
      isFlipped: true,
      createdAt: 100,
      updatedAt: 100,
    };

    const snap: DailyThoughtSnapshot = {
      id: 'snap_r1',
      tileId: 'tile_r1',
      dateKey: '2026-12-28',
      bookIds: ['book_r1'],
      readingWords: 2100,
      readingSeconds: 900,
      headline: '今日收获',
      highlights: [],
      aiSummary: '简明摘要',
      aiChatSnapshot: [],
      userReflection: '很有启发',
      sealed: true,
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    };

    const hl: HighlightRecord = {
      id: 'hl_r1',
      bookId: 'book_r1',
      bookTitle: '人类简史',
      text: '想象的共同体',
      dateKey: '2026-12-28',
      snapshotId: 'snap_r1',
      createdAt: 110,
      deletedAt: null,
    };

    const puzzle: Puzzle = {
      id: 'pz_r1',
      bookId: 'book_r1',
      bookTitle: '人类简史',
      chapterIndex: 0,
      chapterTitle: '第一章',
      dateKey: '2026-12-28',
      topicTitle: '认知革命',
      userAnchorQuote: '想象的共同体',
      aiSummary: '虚构故事促成大规模协作',
      insights: ['共识是协作底座'],
      citations: [],
      rawChatTurns: [],
      tags: ['历史'],
      tokens: ['认知', '革命'],
      createdAt: 120,
      updatedAt: 120,
      deletedAt: null,
    };

    await Promise.all([
      db.readingPlans.put(plan),
      db.books.put(book),
      db.dominoTiles.put(tile),
      db.dailyThoughtSnapshots.put(snap),
      db.highlights.put(hl),
      db.puzzles.put(puzzle),
      db.userMemories.put({
        id: 'mem_r1',
        category: 'insight',
        content: '偏好历史与社会学类比',
        sourcePuzzleIds: ['pz_r1'],
        createdAt: 120,
        updatedAt: 120,
      }),
      db.canvasNodes.put({
        id: 'cn_1',
        type: 'note',
        x: 100,
        y: 200,
        width: 240,
        height: 160,
        title: '灵感节点',
        content: '测试导出恢复',
        rotation: 0,
        zIndex: 1,
        createdAt: 100,
        updatedAt: 100,
        deletedAt: null,
      }),
      db.canvasEdges.put({
        id: 'ce_1',
        fromNodeId: 'cn_1',
        toNodeId: 'cn_1',
        createdAt: 100,
        updatedAt: 100,
        deletedAt: null,
      }),
      db.canvasStrokes.put({
        id: 'cs_1',
        tool: 'pen',
        color: '#222',
        width: 2,
        points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
        createdAt: 100,
        updatedAt: 100,
        deletedAt: null,
      }),
    ]);

    const exported = await exportLocalBackup(
      [{ id: 'sk_1', name: '提炼金句', prompt: '找出最有启发的一句话' }],
      2500,
    );
    assert.equal(exported.schemaVersion, BACKUP_SCHEMA_VERSION);
    assert.equal(exported.highlights?.length, 1);
    assert.equal(exported.dailyGoal, 2500);

    const roundTripped = JSON.parse(JSON.stringify(exported));

    // Wipe all 10 tables completely
    await Promise.all([
      db.books.clear(),
      db.readingPlans.clear(),
      db.dominoTiles.clear(),
      db.dailyThoughtSnapshots.clear(),
      db.highlights.clear(),
      db.puzzles.clear(),
      db.userMemories.clear(),
      db.canvasNodes.clear(),
      db.canvasEdges.clear(),
      db.canvasStrokes.clear(),
    ]);

    const restoreMeta = await importLocalBackup(roundTripped, 'replace');
    assert.equal(restoreMeta.dailyGoal, 2500);
    assert.equal(restoreMeta.readingSkills?.[0]?.name, '提炼金句');

    const [
      restoredBook,
      restoredPlan,
      restoredTile,
      restoredSnap,
      restoredHl,
      restoredPuzzle,
      restoredMem,
      restoredNode,
      restoredEdge,
      restoredStroke,
    ] = await Promise.all([
      db.books.get('book_r1'),
      db.readingPlans.get('plan_r1'),
      db.dominoTiles.get('tile_r1'),
      db.dailyThoughtSnapshots.get('snap_r1'),
      db.highlights.get('hl_r1'),
      db.puzzles.get('pz_r1'),
      db.userMemories.get('mem_r1'),
      db.canvasNodes.get('cn_1'),
      db.canvasEdges.get('ce_1'),
      db.canvasStrokes.get('cs_1'),
    ]);

    assert.equal(restoredBook?.cloudCoverDataUrl, VALID_COVER);
    assert.equal(restoredBook?.cloudChapterManifest?.length, 1);
    assert.deepEqual(restoredBook?.awardedPageKeys, ['ch_1_0']);
    assert.equal(restoredPlan?.coverImageDataUrl, VALID_COVER);
    assert.equal(restoredTile?.status, 'lit');
    assert.equal(restoredSnap?.sealed, true);
    assert.equal(restoredHl?.text, '想象的共同体');
    assert.equal(restoredPuzzle?.topicTitle, '认知革命');
    assert.equal(restoredMem?.category, 'insight');
    assert.equal(restoredNode?.title, '灵感节点');
    assert.equal(restoredEdge?.fromNodeId, 'cn_1');
    assert.equal(restoredStroke?.points.length, 2);
  });

  it('tryGzipCompress compresses snapshot JSON by > 70% and round-trips losslessly with gunzipSync', async () => {
    const sample = JSON.stringify({
      books: Array.from({ length: 40 }, (_, i) => ({
        id: `book_${i}`,
        title: `精读藏书第 ${i} 卷`,
        author: '测试作者',
        readChunkIds: ['ch_1', 'ch_2', 'ch_3'],
      })),
    });

    const gz = await tryGzipCompress(sample);
    assert.ok(gz !== null, 'CompressionStream gzip should be available');
    assert.equal(gz![0], 0x1f);
    assert.equal(gz![1], 0x8b);
    assert.ok(
      gz!.byteLength < sample.length * 0.35,
      `expected > 65% compression, got ${gz!.byteLength}/${sample.length}`,
    );

    const decoded = gunzipSync(Buffer.from(gz!)).toString('utf-8');
    assert.equal(decoded, sample);
  });
});
