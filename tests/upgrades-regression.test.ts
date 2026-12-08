import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import MiniSearch from 'minisearch';

import {
  ChapterOutlineSchema,
  DailyDigestSchema,
  DistilledPuzzleSchema,
  UserPreferencesSchema,
} from '../src/services/aiSchemas.ts';
import {
  captureTextQuoteContext,
  findTextQuoteInParagraph,
} from '../src/utils/textAnchor.ts';
import { tokenizeText } from '../src/utils/tokenizer.ts';

describe('Open-Source Upgrades Regression Suite', () => {
  it('W3C TextQuoteSelector disambiguates duplicate phrases and recovers fuzzy drift via diff-match-patch', () => {
    const para =
      '春天来临时，一切都在生长。夏天来临时，一切都在生长，而夜晚的风格外温柔。';
    const quote = '一切都在生长';
    const secondIdx = para.lastIndexOf(quote);
    assert.ok(secondIdx > para.indexOf(quote));

    // Capture context around the SECOND occurrence
    const ctx = captureTextQuoteContext(para, quote, secondIdx);
    assert.ok(ctx.prefix?.includes('夏天来临时'));
    assert.ok(ctx.suffix?.includes('而夜晚的风'));

    // Must resolve to the SECOND occurrence, NOT the first!
    const found = findTextQuoteInParagraph(
      para,
      { quote, prefix: ctx.prefix, suffix: ctx.suffix, paragraphIndex: 3 },
      0,
      3,
    );
    assert.deepEqual(found, { start: secondIdx, end: secondIdx + quote.length });

    // Must NOT match an unrelated paragraph index
    const wrongPara = findTextQuoteInParagraph(
      para,
      { quote, prefix: ctx.prefix, suffix: ctx.suffix, paragraphIndex: 3 },
      0,
      7,
    );
    assert.equal(wrongPara, null);

    // Fuzzy recovery when minor punctuation/footnote symbol changed across EPUB re-parse
    const driftedPara =
      '春天来临时，一切都在生长。夏天来临时，一切都在生长[1]，而夜晚的风格外温柔。';
    const fuzzy = findTextQuoteInParagraph(
      driftedPara,
      {
        quote: '一切都在生长，而夜晚',
        prefix: ctx.prefix,
        suffix: '的风格外温柔',
        paragraphIndex: 3,
      },
      0,
      3,
    );
    assert.ok(fuzzy !== null, 'diff-match-patch should recover minor footnote drift');
    assert.ok(fuzzy!.start >= secondIdx - 2 && fuzzy!.start <= secondIdx + 2);
  });

  it('Intl.Segmenter + MiniSearch accurately retrieves Chinese proper nouns', () => {
    const tokens = tokenizeText('罗辑作为面壁者提出黑暗森林威慑理论');
    assert.ok(tokens.includes('罗辑'), `expected 罗辑 in ${JSON.stringify(tokens)}`);
    assert.ok(
      tokens.includes('黑暗') || tokens.includes('黑暗森林'),
      `expected 黑暗/黑暗森林 in ${JSON.stringify(tokens)}`,
    );

    const ms = new MiniSearch<{ id: string; text: string; chapterTitle: string }>({
      fields: ['text', 'chapterTitle'],
      tokenize: (str) => tokenizeText(str),
      searchOptions: { boost: { chapterTitle: 1.8 }, fuzzy: 0.15, prefix: true },
    });

    ms.addAll([
      { id: 'c1', chapterTitle: '第一章 科学边界', text: '汪淼开始观察宇宙背景辐射的闪烁现象。' },
      { id: 'c2', chapterTitle: '第二章 面壁计划', text: '罗辑被联合国选为面壁者，最终悟出黑暗森林法则。' },
      { id: 'c3', chapterTitle: '第三章 末日之战', text: '水滴探测器摧毁了人类联合舰队。' },
    ]);

    const hits = ms.search('罗辑 黑暗森林');
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].id, 'c2');
  });

  it('zod AI schemas normalize partial model outputs and reject malformed structures cleanly', () => {
    const puzzleRes = DistilledPuzzleSchema.safeParse({
      topicTitle: '  黑暗森林公理  ',
      tags: ['#科幻', '博弈论', 42],
      insights: ['宇宙文明的生存链条', ''],
    });
    assert.equal(puzzleRes.success, true);
    if (puzzleRes.success) {
      assert.equal(puzzleRes.data.topicTitle, '黑暗森林公理');
      assert.deepEqual(puzzleRes.data.tags, ['科幻', '博弈论', '42']);
      assert.deepEqual(puzzleRes.data.insights, ['宇宙文明的生存链条']);
    }

    const prefsRes = UserPreferencesSchema.safeParse({
      items: [
        { category: 'preference', content: '喜欢反直觉的社会学视角' },
        { category: 'unknown_value', content: '关注第一性原理' },
      ],
    });
    assert.equal(prefsRes.success, true);
    if (prefsRes.success) {
      assert.equal(prefsRes.data.items[0].category, 'preference');
      assert.equal(prefsRes.data.items[1].category, 'insight');
    }

    const outlineRes = ChapterOutlineSchema.safeParse({
      summary: '介绍宇宙社会学的两条基本公理。',
      keyPoints: ['生存是文明的第一需要', '猜疑链与技术爆炸'],
    });
    assert.equal(outlineRes.success, true);

    const badDigest = DailyDigestSchema.safeParse({ headline: 12345 });
    assert.equal(badDigest.success, false);
  });

  it('fake-indexeddb + Dexie persists W3C highlight anchors and cloudCoverDataUrl intact', async () => {
    const testDb = new Dexie(`domino_test_${Date.now()}`);
    testDb.version(1).stores({
      books: 'id, updatedAt',
      dailyThoughtSnapshots: 'id, dateKey',
    });

    const compactCover = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
    await testDb.table('books').put({
      id: 'b_test_1',
      title: '三体',
      coverDataUrl: compactCover,
      cloudCoverDataUrl: compactCover,
      updatedAt: Date.now(),
    });

    await testDb.table('dailyThoughtSnapshots').put({
      id: 'snap_1',
      dateKey: '2026-12-08',
      highlights: [
        {
          id: 'hl_1',
          bookId: 'b_test_1',
          bookTitle: '三体',
          text: '给岁月以文明',
          prefix: '不是给文明以岁月，而是',
          suffix: '。',
          paragraphIndex: 12,
          createdAt: Date.now(),
        },
      ],
    });

    const restoredBook = await testDb.table('books').get('b_test_1');
    const restoredSnap = await testDb.table('dailyThoughtSnapshots').get('snap_1');

    assert.equal(restoredBook.cloudCoverDataUrl, compactCover);
    assert.equal(restoredSnap.highlights[0].prefix, '不是给文明以岁月，而是');
    assert.equal(restoredSnap.highlights[0].paragraphIndex, 12);

    testDb.close();
  });
});
