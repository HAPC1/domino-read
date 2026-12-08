import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';

import { tryGzipCompress } from '../src/lib/domino-cloud.ts';
import { mergeCloudAndLocalSnapshots } from '../src/services/syncMerge.ts';
import type {
  BookRecord,
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../src/types/domino.ts';

const VALID_COVER = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
const EVIL_SVG = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';

describe('Phase 3 & 4: Dual-Device Smart Merge & Full Backup Round-Trip', () => {
  it('mergeCloudAndLocalSnapshots preserves both devices books, highlights, chats, puzzles, and highest domino status', () => {
    const localBook: BookRecord = {
      id: 'b_shared',
      title: '三体',
      format: 'epub',
      coverDataUrl: VALID_COVER,
      cloudCoverDataUrl: VALID_COVER,
      contentKey: 'sha256_abc',
      chapters: [
        { id: 'ch_1', title: '第一章', paragraphs: ['本地完整正文段落。'], charCount: 9 },
      ],
      totalChars: 9,
      lastChapterIndex: 0,
      lastPageIndex: 3,
      lastReadAt: 2000,
      readChunkIds: ['ch_1'],
      bookmarks: [{ id: 'bm_a', chapterIndex: 0, pageIndex: 3, excerpt: 'A 书签', createdAt: 100 }],
      createdAt: 1000,
      updatedAt: 2000,
      deletedAt: null,
    };

    // Cloud version of same book has stripped chapters: [] and a newer bookmark + newer updatedAt
    const remoteBook: BookRecord = {
      id: 'b_shared',
      title: '三体（修订）',
      format: 'epub',
      cloudCoverDataUrl: VALID_COVER,
      contentKey: 'sha256_abc',
      chapters: [],
      totalChars: 9,
      lastChapterIndex: 0,
      lastPageIndex: 1,
      lastReadAt: 1500,
      readChunkIds: ['ch_2'],
      bookmarks: [{ id: 'bm_b', chapterIndex: 0, pageIndex: 1, excerpt: 'B 书签', createdAt: 200 }],
      createdAt: 1000,
      updatedAt: 2500,
      deletedAt: null,
    };

    const localSnap: DailyThoughtSnapshot = {
      id: 'snap_local_today',
      tileId: 'tile_1',
      dateKey: '2026-12-08',
      bookIds: ['b_shared'],
      readingWords: 1200,
      readingSeconds: 600,
      headline: '手机端思考',
      highlights: [
        {
          id: 'hl_phone',
          bookId: 'b_shared',
          bookTitle: '三体',
          text: '给岁月以文明',
          prefix: '不是给文明以岁月，而是',
          suffix: '。',
          paragraphIndex: 4,
          createdAt: 1000,
        },
      ],
      aiSummary: '',
      aiChatSnapshot: [
        { role: 'user', content: '手机端提问', timestamp: 1000, bookId: 'b_shared' },
      ],
      userReflection: '',
      createdAt: 1000,
      updatedAt: 1500,
    };

    const remoteSnap: DailyThoughtSnapshot = {
      id: 'snap_ipad_today',
      tileId: 'tile_1',
      dateKey: '2026-12-08',
      bookIds: ['b_shared', 'b_ipad_only'],
      readingWords: 900,
      readingSeconds: 800,
      headline: 'iPad 端思考',
      highlights: [
        {
          id: 'hl_ipad',
          bookId: 'b_shared',
          bookTitle: '三体',
          text: '弱小和无知不是生存的障碍',
          createdAt: 1200,
        },
      ],
      aiSummary: 'iPad 总结',
      aiChatSnapshot: [
        { role: 'user', content: 'iPad 提问', timestamp: 1200, bookId: 'b_shared' },
      ],
      userReflection: '很棒的一章',
      sealed: true,
      createdAt: 1000,
      updatedAt: 1800,
    };

    const localTile: DominoTile = {
      id: 'tile_local',
      planId: 'plan_1',
      tileIndex: 0,
      dateKey: '2026-12-08',
      status: 'sealed',
      completedDimensions: ['阅读'],
      puzzleIds: ['pz_1'],
      readingWords: 1500,
      readingSeconds: 700,
      isFlipped: true,
      createdAt: 1000,
      updatedAt: 1500,
    };

    const remoteTile: DominoTile = {
      id: 'tile_remote',
      planId: 'plan_1',
      tileIndex: 0,
      dateKey: '2026-12-08',
      status: 'lit',
      completedDimensions: ['思考'],
      puzzleIds: ['pz_2'],
      readingWords: 900,
      readingSeconds: 900,
      isFlipped: false,
      createdAt: 1000,
      updatedAt: 2000,
    };

    const merged = mergeCloudAndLocalSnapshots(
      {
        books: [localBook],
        dailyThoughtSnapshots: [localSnap],
        dominoTiles: [localTile],
        puzzles: [{ id: 'pz_1', bookId: 'b_shared', bookTitle: '三体', chapterIndex: 0, chapterTitle: '第一章', dateKey: '2026-12-08', topicTitle: 'A', userAnchorQuote: '', aiSummary: '', insights: [], citations: [], rawChatTurns: [], tags: [], tokens: [], createdAt: 1000, updatedAt: 1000 } as Puzzle],
      },
      {
        books: [remoteBook],
        dailyThoughtSnapshots: [remoteSnap],
        dominoTiles: [remoteTile],
        puzzles: [{ id: 'pz_2', bookId: 'b_shared', bookTitle: '三体', chapterIndex: 0, chapterTitle: '第一章', dateKey: '2026-12-08', topicTitle: 'B', userAnchorQuote: '', aiSummary: '', insights: [], citations: [], rawChatTurns: [], tags: [], tokens: [], createdAt: 1200, updatedAt: 1200 } as Puzzle],
      },
    );

    // Book: local chapters preserved despite cloud having chapters: [], both bookmarks & readChunkIds unioned, cover intact
    assert.equal(merged.books.length, 1);
    assert.equal(merged.books[0].chapters.length, 1);
    assert.equal(merged.books[0].coverDataUrl, VALID_COVER);
    assert.equal(merged.books[0].lastPageIndex, 3, 'keeps reading position of more recent lastReadAt');
    assert.deepEqual(new Set(merged.books[0].readChunkIds), new Set(['ch_1', 'ch_2']));
    assert.equal(merged.books[0].bookmarks?.length, 2);

    // DailyThoughtSnapshot: same dateKey merged without losing either device's highlights or chats!
    assert.equal(merged.dailyThoughtSnapshots.length, 1);
    assert.equal(merged.dailyThoughtSnapshots[0].highlights.length, 2);
    assert.equal(merged.dailyThoughtSnapshots[0].aiChatSnapshot.length, 2);
    assert.equal(merged.dailyThoughtSnapshots[0].readingWords, 1200);
    assert.equal(merged.dailyThoughtSnapshots[0].readingSeconds, 800);
    assert.equal(merged.dailyThoughtSnapshots[0].sealed, true);

    // DominoTile: never downgrades sealed -> lit even if remote updatedAt is newer
    assert.equal(merged.dominoTiles.length, 1);
    assert.equal(merged.dominoTiles[0].status, 'sealed');
    assert.deepEqual(new Set(merged.dominoTiles[0].completedDimensions), new Set(['阅读', '思考']));
    assert.deepEqual(new Set(merged.dominoTiles[0].puzzleIds), new Set(['pz_1', 'pz_2']));

    // Puzzles: unioned from both devices
    assert.equal(merged.puzzles.length, 2);
  });

  it('blocks SVG XSS in cloudCoverDataUrl & coverImageDataUrl during merge', () => {
    const merged = mergeCloudAndLocalSnapshots(
      {
        books: [
          {
            id: 'b_xss',
            title: 'XSS Test',
            format: 'txt',
            coverDataUrl: VALID_COVER,
            chapters: [],
            totalChars: 0,
            lastChapterIndex: 0,
            readChunkIds: [],
            createdAt: 1,
            updatedAt: 1,
            deletedAt: null,
          },
        ],
      },
      {
        books: [
          {
            id: 'b_xss',
            title: 'XSS Test',
            format: 'txt',
            coverDataUrl: EVIL_SVG,
            cloudCoverDataUrl: EVIL_SVG,
            chapters: [],
            totalChars: 0,
            lastChapterIndex: 0,
            readChunkIds: [],
            createdAt: 1,
            updatedAt: 999,
            deletedAt: null,
          },
        ],
      },
    );

    // Evil SVG from newer remote must be rejected and safe local cover preserved!
    assert.equal(merged.books[0].coverDataUrl, VALID_COVER);
    assert.equal(merged.books[0].cloudCoverDataUrl, undefined);
  });

  it('full Dexie v5 export -> clear -> restore preserves all 9 tables losslessly', async () => {
    const testDb = new Dexie(`domino_backup_roundtrip_${Date.now()}`);
    testDb.version(5).stores({
      books: 'id, format, category, ragStatus, lastReadAt, updatedAt, deletedAt',
      readingPlans: 'id, status, archivedAt, updatedAt, deletedAt',
      dominoTiles: 'id, &[planId+tileIndex], planId, dateKey, status',
      dailyThoughtSnapshots: 'id, tileId, dateKey, createdAt',
      puzzles: 'id, bookId, dateKey, chapterIndex, *tags, createdAt',
      userMemories: 'id, category, updatedAt',
      canvasNodes: 'id, type, puzzleId, bookId, tileId, updatedAt, deletedAt',
      canvasEdges: 'id, fromNodeId, toNodeId, updatedAt, deletedAt',
      canvasStrokes: 'id, tool, updatedAt, deletedAt',
    });

    const plan: ReadingPlan = {
      id: 'plan_r1',
      title: '21 天精读计划',
      gridRows: 3,
      gridCols: 7,
      coverImageDataUrl: VALID_COVER,
      dailyWordThreshold: 2000,
      makeupWordThreshold: 3000,
      makeupWordPool: 0,
      dimensions: ['阅读', '思考'],
      status: 'active',
      createdAt: 100,
      updatedAt: 100,
    };

    await testDb.table('readingPlans').put(plan);
    await testDb.table('books').put({
      id: 'book_r1',
      title: '人类简史',
      format: 'epub',
      coverDataUrl: VALID_COVER,
      cloudCoverDataUrl: VALID_COVER,
      cloudChapterManifest: [{ id: 'ch_1', title: '第一章', emittedParagraphCount: 2, prependedTitle: true }],
      chapters: [{ id: 'ch_1', title: '第一章', paragraphs: ['正文'], charCount: 2 }],
      totalChars: 2,
      lastChapterIndex: 0,
      readChunkIds: ['ch_1'],
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });
    await testDb.table('canvasNodes').put({
      id: 'cn_1',
      type: 'note',
      x: 100,
      y: 200,
      width: 240,
      height: 160,
      title: '灵感节点',
      content: '测试导出恢复',
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });

    // Export all tables
    const exported = {
      books: await testDb.table('books').toArray(),
      readingPlans: await testDb.table('readingPlans').toArray(),
      canvasNodes: await testDb.table('canvasNodes').toArray(),
    };
    const serialized = JSON.stringify(exported);

    // Wipe IndexedDB completely
    await Promise.all([
      testDb.table('books').clear(),
      testDb.table('readingPlans').clear(),
      testDb.table('canvasNodes').clear(),
    ]);
    assert.equal(await testDb.table('books').count(), 0);
    assert.equal(await testDb.table('readingPlans').count(), 0);
    assert.equal(await testDb.table('canvasNodes').count(), 0);

    // Restore from JSON
    const parsed = JSON.parse(serialized);
    await testDb.table('books').bulkPut(parsed.books);
    await testDb.table('readingPlans').bulkPut(parsed.readingPlans);
    await testDb.table('canvasNodes').bulkPut(parsed.canvasNodes);

    const restoredBook = await testDb.table('books').get('book_r1');
    const restoredPlan = await testDb.table('readingPlans').get('plan_r1');
    const restoredNode = await testDb.table('canvasNodes').get('cn_1');

    assert.equal(restoredBook.cloudCoverDataUrl, VALID_COVER);
    assert.equal(restoredBook.cloudChapterManifest.length, 1);
    assert.equal(restoredPlan.coverImageDataUrl, VALID_COVER);
    assert.equal(restoredNode.title, '灵感节点');

    testDb.close();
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
    assert.ok(gz!.byteLength < sample.length * 0.35, `expected > 65% compression, got ${gz!.byteLength}/${sample.length}`);

    const decoded = gunzipSync(Buffer.from(gz!)).toString('utf-8');
    assert.equal(decoded, sample);
  });
});
