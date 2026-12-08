import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { slimPayload } from '../src/lib/domino-cloud.ts';
import { sanitizeImageDataUrl } from '../src/utils/sanitize.ts';
import {
  isLikelyChapterHeading,
  splitTextToParagraphs,
  splitTxtByHeadings,
} from '../src/utils/textSplit.ts';

describe('Cloud Book Import & Sync Regression Tests', () => {
  it('slimPayload strips raw coverDataUrl > 2KB but preserves compact cloudCoverDataUrl', () => {
    const hugeCover = `data:image/jpeg;base64,${'A'.repeat(120_000)}`;
    const compactCloudCover = `data:image/jpeg;base64,${'B'.repeat(18_000)}`;

    const payload = {
      books: [
        {
          id: 'book_1',
          title: '三体',
          coverDataUrl: hugeCover,
          cloudCoverDataUrl: compactCloudCover,
          chapters: [],
        },
      ],
    };

    const res = slimPayload(payload, 8 * 1024 * 1024);
    const outBook = res.payload.books[0] as Record<string, unknown>;

    assert.equal(outBook.coverDataUrl, undefined, 'oversized coverDataUrl should be stripped');
    assert.equal(
      outBook.cloudCoverDataUrl,
      compactCloudCover,
      'compact cloudCoverDataUrl must survive slimPayload',
    );
    assert.equal(res.overBudget, false);
    assert.equal(
      sanitizeImageDataUrl(outBook.cloudCoverDataUrl as string),
      compactCloudCover,
      'restored cloudCoverDataUrl must pass image sanitization',
    );
  });

  it('isLikelyChapterHeading recognizes Chinese & English headings and rejects dates/sentences', () => {
    const validHeadings = [
      '第一章 科学边界',
      '第12回 风雪山神庙',
      '卷一 初始之地',
      '一、时间的秩序',
      '（一）序幕',
      '(2) 第二幕',
      '1. 现代性的开端',
      '03 逃离引力井',
      'Chapter 1: The Dawn',
      'Part II — The Collapse',
      'Section 4 Methods',
      'Prologue',
      'Epilogue: Looking Back',
      '序言',
      '前言：为什么写这本书',
      '后记',
      '番外 归途',
    ];

    for (const h of validHeadings) {
      assert.equal(isLikelyChapterHeading(h), true, `expected heading to match: "${h}"`);
    }

    const nonHeadings = [
      '2024.05.01',
      '2024-12-08 晴',
      '2025年3月1日',
      '第一章其实并不是故事的真正开始。',
      '1. 他推开门，发现屋内空无一人！',
      'Chapter 1 was the longest night of his life.',
      '这是一段超过五十六个字符的普通叙述段落，绝对不应该被错误识别为章节标题从而导致目录错乱和正文被切碎。',
    ];

    for (const line of nonHeadings) {
      assert.equal(isLikelyChapterHeading(line), false, `expected non-heading to be rejected: "${line}"`);
    }
  });

  it('splitTxtByHeadings builds clean ordered chapters without dropping preface or body text', () => {
    const raw = [
      '献给所有在深夜里依然保持思考的人。',
      '第一章 起点',
      '那是十月里一个微凉的清晨。',
      '街角咖啡馆刚刚拉起卷帘门。',
      '第二章 转折',
      '信封里只有一张泛黄的车票。',
      '2024.05.01',
      '他决定登上北行的列车。',
      '后记',
      '感谢每一位读到这里的读者。',
    ].join('\n\n');

    const paragraphs = splitTextToParagraphs(raw);
    const chapters = splitTxtByHeadings(paragraphs);

    assert.equal(chapters.length, 4);
    assert.equal(chapters[0].title, '导言 / 卷首');
    assert.deepEqual(chapters[0].paragraphs, ['献给所有在深夜里依然保持思考的人。']);

    assert.equal(chapters[1].title, '第一章 起点');
    assert.equal(chapters[1].paragraphs.length, 2);

    assert.equal(chapters[2].title, '第二章 转折');
    // Date line '2024.05.01' must remain inside Chapter 2 rather than spawning a fake chapter!
    assert.equal(chapters[2].paragraphs.length, 3);
    assert.equal(chapters[2].paragraphs[1], '2024.05.01');

    assert.equal(chapters[3].title, '后记');
    assert.deepEqual(chapters[3].paragraphs, ['感谢每一位读到这里的读者。']);
  });

  it('preserves full chapter content across build + manifest round-trip even when headings are non-standard', () => {
    // Simulate chapters whose titles do NOT match CHAPTER_HEADING_RE (e.g. literary essays)
    const chapters = [
      { id: 'ch_alpha', title: '风起青萍之末', paragraphs: ['第一段文字内容。', '第二段文字内容。'] },
      { id: 'ch_beta', title: '月落乌啼霜满天', paragraphs: ['第三段文字内容。', '第四段文字内容。', '第五段文字内容。'] },
      { id: 'ch_gamma', title: '山雨欲来风满楼', paragraphs: ['第六段文字内容。'] },
    ];

    // Replicate buildBookTextAndManifest serialization contract
    const sections: string[] = [];
    const manifest: Array<{
      id: string;
      title: string;
      emittedParagraphCount: number;
      prependedTitle: boolean;
    }> = [];
    for (const ch of chapters) {
      const prependedTitle = ch.paragraphs[0] !== ch.title;
      const sectionText = prependedTitle
        ? `${ch.title}\n\n${ch.paragraphs.join('\n\n')}`
        : ch.paragraphs.join('\n\n');
      sections.push(sectionText);
      manifest.push({
        id: ch.id,
        title: ch.title,
        emittedParagraphCount: splitTextToParagraphs(sectionText).length,
        prependedTitle,
      });
    }

    const serialized = sections.join('\n\n');
    const flat = splitTextToParagraphs(serialized);
    const expectedTotal = manifest.reduce((sum, m) => sum + m.emittedParagraphCount, 0);
    assert.equal(flat.length, expectedTotal, 'manifest emittedParagraphCount must exactly match serialized paragraphs');

    // Reconstruct using manifest boundaries
    let cursor = 0;
    const restored = manifest.map((entry) => {
      let slice = flat.slice(cursor, cursor + entry.emittedParagraphCount);
      cursor += entry.emittedParagraphCount;
      if (entry.prependedTitle && slice.length > 1 && slice[0] === entry.title) {
        slice = slice.slice(1);
      }
      return { id: entry.id, title: entry.title, paragraphs: slice };
    });

    assert.deepEqual(restored, chapters);
  });
});
