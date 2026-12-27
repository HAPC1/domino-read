import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import 'fake-indexeddb/auto';

// Minimal localStorage mock for Node test environment
const lsStore = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
    setItem: (k: string, v: string) => {
      lsStore.set(k, String(v));
    },
    removeItem: (k: string) => {
      lsStore.delete(k);
    },
    clear: () => {
      lsStore.clear();
    },
  },
  configurable: true,
});

import { db } from '../src/db/schema.ts';
import {
  appendHighlight,
  awardPageWordsIdempotent,
  deleteBookAndCleanup,
  getBookDeleteImpact,
  getHighlightsByDate,
  listTrashItems,
  purgeBookPermanently,
  removeHighlightFromSnapshot,
  restoreTrashItem,
  saveSnapshotDetail,
} from '../src/db/repository.ts';
import {
  SNAPSHOT_SCHEMA_VERSION,
  SNAPSHOT_TABLES,
  buildPreparedCloudSnapshot,
  evaluateSyncResolution,
  extractSyncedSettingsFromPayload,
  isLocalDatabaseEmpty,
} from '../src/services/cloudSync.ts';

async function clearAllTables() {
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

describe('DominoRead v2.0 Sync Safety, Idempotency, Highlights & Trash Contract', () => {
  beforeEach(async () => {
    lsStore.clear();
    await clearAllTables();
  });

  it('1) non-empty local DB + remote rev != syncedRev always resolves to conflict (never auto-pull)', () => {
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 3,
        syncedRev: 0,
        localEmpty: false,
        cloudPending: false,
      }),
      'conflict',
    );
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 3,
        syncedRev: 1,
        localEmpty: false,
        cloudPending: true,
      }),
      'conflict',
    );
    assert.equal(
      evaluateSyncResolution({
        remoteRev: 3,
        syncedRev: 0,
        localEmpty: true,
        cloudPending: false,
      }),
      'auto_pull',
    );
  });

  it('2) isLocalDatabaseEmpty includes highlights, canvas nodes/edges/strokes, and userMemories', async () => {
    assert.equal(await isLocalDatabaseEmpty(), true);

    await db.highlights.put({
      id: 'hl_only_1',
      bookId: 'b1',
      bookTitle: '测试书',
      text: '独立划线存在即非空',
      dateKey: '2026-12-28',
      createdAt: 100,
      deletedAt: null,
    });
    assert.equal(await isLocalDatabaseEmpty(), false);

    // Soft-deleted highlight should count as empty
    await db.highlights.update('hl_only_1', { deletedAt: Date.now() });
    assert.equal(await isLocalDatabaseEmpty(), true);

    // Canvas node makes local DB non-empty
    await db.canvasNodes.put({
      id: 'cn_only_1',
      type: 'note',
      x: 0,
      y: 0,
      width: 200,
      height: 120,
      title: '灵感',
      content: '画布内容',
      rotation: 0,
      zIndex: 1,
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });
    assert.equal(await isLocalDatabaseEmpty(), false);
  });

  it('3) buildPreparedCloudSnapshot auto-slims oversized images on retry while keeping contentKey, and flags overBudget when still too large', async () => {
    await db.books.put({
      id: 'b_big',
      title: '图文大书',
      format: 'epub',
      contentKey: 'sha256:keep_me_intact',
      cloudCoverDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(3000),
      chapters: [{ id: 'ch_1', title: '第一章', paragraphs: ['正文内容'], charCount: 4 }],
      totalChars: 4,
      lastChapterIndex: 0,
      readChunkIds: [],
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });

    // Budget tight enough to trigger automatic extra-slim pass, but large enough to succeed after stripping cover
    const autoSlimmed = await buildPreparedCloudSnapshot(undefined, 1200);
    assert.equal(autoSlimmed.autoSlimmed, true);
    assert.equal(autoSlimmed.overBudget, false);
    const slimBooks = autoSlimmed.payload.books as Array<Record<string, unknown>>;
    assert.equal(slimBooks[0].contentKey, 'sha256:keep_me_intact');
    assert.equal(slimBooks[0].cloudCoverDataUrl, undefined);

    // Impossible budget (100 bytes) must surface overBudget: true so UI can alert + offer cleanup button
    const stillOver = await buildPreparedCloudSnapshot(undefined, 100);
    assert.equal(stillOver.overBudget, true);
    assert.equal(stillOver.autoSlimmed, true);
  });

  it('4) awardPageWordsIdempotent persists page credits so refresh/reopen never double-counts words', async () => {
    await db.books.put({
      id: 'b_words',
      title: '字数幂等测试',
      format: 'txt',
      chapters: [{ id: 'ch_alpha', title: '第一章', paragraphs: ['一段话'], charCount: 300 }],
      totalChars: 300,
      lastChapterIndex: 0,
      readChunkIds: [],
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });

    const first = await awardPageWordsIdempotent('b_words', 'ch_alpha_0', 120, 'ch_alpha');
    assert.deepEqual(first, { awarded: true, wordsAdded: 120 });

    // Simulate reload / reopening the exact same page
    const second = await awardPageWordsIdempotent('b_words', 'ch_alpha_0', 120, 'ch_alpha');
    assert.deepEqual(second, { awarded: false, wordsAdded: 0 });

    const bookAfter = await db.books.get('b_words');
    assert.deepEqual(bookAfter?.awardedPageKeys, ['ch_alpha_0']);

    // New page in same chapter does count
    const nextPage = await awardPageWordsIdempotent('b_words', 'ch_alpha_1', 150, 'ch_alpha');
    assert.deepEqual(nextPage, { awarded: true, wordsAdded: 150 });

    const snaps = await db.dailyThoughtSnapshots.toArray();
    assert.equal(snaps[0]?.readingWords, 270);
  });

  it('5) snapshot payload carries schemaVersion=2 and single-source SNAPSHOT_TABLES (including canvas + highlights)', async () => {
    const prepared = await buildPreparedCloudSnapshot();
    assert.equal(prepared.payload.schemaVersion, SNAPSHOT_SCHEMA_VERSION);
    assert.equal(prepared.payload.schemaVersion, 2);
    for (const table of SNAPSHOT_TABLES) {
      assert.ok(
        Array.isArray(prepared.payload[table]),
        `expected snapshot payload to contain table array "${table}"`,
      );
    }
  });

  it('6) standalone highlights table queries by date, supports legacy fallback, and sealed daily cards freeze headline/aiSummary/userReflection while still allowing new highlights', async () => {
    // Seed a legacy daily card with embedded highlight & sealed = false
    await db.dailyThoughtSnapshots.put({
      id: 'snap_seal_1',
      tileId: 'core_2026-12-28',
      dateKey: '2026-12-28',
      bookIds: ['b_seal'],
      readingWords: 1500,
      readingSeconds: 600,
      headline: '旧标题',
      highlights: [
        {
          id: 'hl_legacy_1',
          bookId: 'b_seal',
          bookTitle: '小王子',
          text: '真正重要的东西用眼睛是看不见的',
          createdAt: 100,
        },
      ],
      aiSummary: '初始摘要',
      aiChatSnapshot: [],
      userReflection: '初始感想',
      sealed: false,
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });

    // Seal the card
    await saveSnapshotDetail('snap_seal_1', {
      headline: '封存后的标题',
      aiSummary: '封存后的摘要',
      userReflection: '封存后的感想',
      sealed: true,
    });

    // Attempting to mutate frozen fields on a sealed card MUST throw
    await assert.rejects(
      () =>
        saveSnapshotDetail('snap_seal_1', {
          headline: '篡改标题',
          aiSummary: '封存后的摘要',
          userReflection: '封存后的感想',
          sealed: true,
        }),
      /封存/,
    );

    // Adding a new highlight to the SAME sealed date MUST succeed (writes to standalone highlights table)
    await appendHighlight(
      {
        id: 'hl_after_seal',
        bookId: 'b_seal',
        bookTitle: '小王子',
        text: '你为玫瑰花花费的时间让它变得如此重要',
        createdAt: 200,
      },
      '2026-12-28',
    );

    const dayHighlights = await getHighlightsByDate('2026-12-28');
    assert.equal(dayHighlights.length, 2);
    assert.deepEqual(
      dayHighlights.map((h) => h.id),
      ['hl_legacy_1', 'hl_after_seal'],
    );

    // Soft-deleting a highlight removes it from active list and places it in trash
    await removeHighlightFromSnapshot('snap_seal_1', 'hl_after_seal');
    const afterRemove = await getHighlightsByDate('2026-12-28');
    assert.equal(afterRemove.length, 1);
    const trash = await listTrashItems();
    assert.equal(trash.highlights.length, 1);
    assert.equal(trash.highlights[0]?.id, 'hl_after_seal');
  });

  it('7) readingSkills and dailyGoal enter snapshot settings while appearance/BYOK stay local', async () => {
    const prepared = await buildPreparedCloudSnapshot({
      readingSkills: [{ id: 'sk_custom', name: '拆解论点', prompt: '列出核心论点' }],
      dailyGoal: 2200,
    });
    const settings = prepared.payload.settings as Record<string, unknown>;
    assert.ok(settings);
    assert.equal(settings.dailyGoal, 2200);
    assert.equal((settings.readingSkills as Array<{ id: string }>)[0]?.id, 'sk_custom');
    // Must not carry local-only appearance or BYOK keys
    assert.equal(settings.apiKey, undefined);
    assert.equal(settings.baseUrl, undefined);
    assert.equal(settings.fontSize, undefined);
    assert.equal(settings.darkMode, undefined);

    const extracted = extractSyncedSettingsFromPayload(prepared.payload);
    assert.equal(extracted?.dailyGoal, 2200);
    assert.equal(extracted?.readingSkills?.[0]?.name, '拆解论点');
  });

  it('8) unified soft-delete -> recycle bin restore -> permanent purge cascades puzzles, highlights, and cloud book content', async () => {
    await db.books.put({
      id: 'b_del',
      title: '待清理之书',
      format: 'txt',
      contentKey: 'sha256:book_del_key',
      chapters: [{ id: 'ch_1', title: '第一章', paragraphs: ['内容'], charCount: 2 }],
      totalChars: 2,
      lastChapterIndex: 0,
      readChunkIds: [],
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });
    await db.puzzles.put({
      id: 'pz_del',
      bookId: 'b_del',
      bookTitle: '待清理之书',
      chapterIndex: 0,
      chapterTitle: '第一章',
      dateKey: '2026-12-28',
      topicTitle: '相关拼图',
      userAnchorQuote: '',
      aiSummary: '摘要',
      insights: [],
      citations: [],
      rawChatTurns: [],
      tags: [],
      tokens: [],
      createdAt: 100,
      updatedAt: 100,
      deletedAt: null,
    });
    await appendHighlight(
      {
        id: 'hl_del',
        bookId: 'b_del',
        bookTitle: '待清理之书',
        text: '书内划线',
        createdAt: 100,
      },
      '2026-12-28',
    );

    const impact = await getBookDeleteImpact('b_del');
    assert.deepEqual(impact, { puzzleCount: 1, highlightCount: 1 });

    // Soft-delete puts book into recycle bin without losing data
    await deleteBookAndCleanup('b_del');
    const trash = await listTrashItems();
    assert.equal(trash.books.length, 1);
    assert.equal(trash.books[0]?.id, 'b_del');

    // Restore brings it back
    await restoreTrashItem('book', 'b_del');
    assert.equal((await listTrashItems()).books.length, 0);
    assert.equal((await db.books.get('b_del'))?.deletedAt, null);

    // Soft-delete again, then permanently purge with cloud content deletion callback
    await deleteBookAndCleanup('b_del');
    const deletedCloudKeys: string[] = [];
    const purgeRes = await purgeBookPermanently('b_del', {
      deleteCloudContent: async (k) => {
        deletedCloudKeys.push(k);
      },
    });
    assert.deepEqual(purgeRes, { deletedPuzzles: 1, deletedHighlights: 1 });
    assert.deepEqual(deletedCloudKeys, ['sha256:book_del_key']);
    assert.equal(await db.books.get('b_del'), undefined);
    assert.equal(await db.puzzles.get('pz_del'), undefined);
    assert.equal(await db.highlights.get('hl_del'), undefined);
  });
});
