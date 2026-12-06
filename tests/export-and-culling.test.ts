import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSmartSnap,
  computeWorldViewport,
  isNodeVisibleInViewport,
  isStrokeVisibleInViewport,
} from '../src/features/cards/canvasStyles.ts';
import { buildReadingNotesMarkdown } from '../src/utils/markdownExport.ts';

describe('Canvas Viewport Culling Geometry', () => {
  it('culls off-screen cards while keeping visible and overscan-margin cards mounted', () => {
    const vp = computeWorldViewport(
      { panX: 0, panY: 0, zoom: 1 },
      { w: 1000, h: 700 },
      200,
    );
    assert.equal(vp.minX, -200);
    assert.equal(vp.maxX, 1200);

    const visibleNode = {
      id: 'n_in',
      type: 'note' as const,
      x: 400,
      y: 250,
      width: 260,
      zIndex: 12,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    const farOffscreenNode = {
      ...visibleNode,
      id: 'n_out',
      x: 4500,
      y: 3800,
    };

    assert.equal(isNodeVisibleInViewport(visibleNode, vp), true);
    assert.equal(isNodeVisibleInViewport(farOffscreenNode, vp), false);
  });

  it('culls off-screen ink strokes cleanly', () => {
    const vp = computeWorldViewport(
      { panX: 0, panY: 0, zoom: 1 },
      { w: 800, h: 600 },
      100,
    );
    assert.equal(
      isStrokeVisibleInViewport(
        [
          { x: 100, y: 100, p: 0.5 },
          { x: 200, y: 200, p: 0.5 },
        ],
        vp,
      ),
      true,
    );
    assert.equal(
      isStrokeVisibleInViewport(
        [
          { x: 2500, y: 2500, p: 0.5 },
          { x: 2600, y: 2600, p: 0.5 },
        ],
        vp,
      ),
      false,
    );
  });

  it('snaps dragged card edges & centers to neighboring cards and emits smart guides', () => {
    const anchor = {
      id: 'n_anchor',
      type: 'note' as const,
      x: 200,
      y: 100,
      width: 240,
      height: 160,
      zIndex: 12,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    const snapped = computeSmartSnap(
      { x: 204, y: 310, w: 240, h: 160 },
      [anchor],
      new Set(['n_drag']),
      7,
    );
    assert.equal(snapped.snappedX, 200);
    assert.equal(snapped.snappedY, 310);
    assert.equal(snapped.guides.length, 1);
    assert.equal(snapped.guides[0].orientation, 'v');
    assert.equal(snapped.guides[0].pos, 200);

    // Outside threshold -> no snapping
    const free = computeSmartSnap(
      { x: 245, y: 310, w: 240, h: 160 },
      [anchor],
      new Set(['n_drag']),
      7,
    );
    assert.equal(free.snappedX, 245);
    assert.equal(free.guides.length, 0);
  });
});

describe('Human-Readable Markdown Notes Export', () => {
  it('generates Obsidian/Notion-ready Markdown grouped by book with frontmatter and quotes', () => {
    const md = buildReadingNotesMarkdown({
      exportedAt: Date.UTC(2026, 11, 6, 12, 0, 0),
      books: [
        {
          id: 'b1',
          title: '思考，快与慢',
          author: '丹尼尔·卡尼曼',
          format: 'txt',
          chapters: [],
          totalChars: 120000,
          lastChapterIndex: 0,
          readChunkIds: [],
          createdAt: 1000,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      puzzles: [
        {
          id: 'p1',
          bookId: 'b1',
          bookTitle: '思考，快与慢',
          chapterIndex: 0,
          dateKey: '2026-12-06',
          topicTitle: '直觉为什么经常偷懒',
          userAnchorQuote: '系统一运行得又快又自动，几乎不费力气。',
          aiSummary: '人们倾向于用简单问题替代复杂判断。',
          insights: ['警惕第一反应的确认偏误', '重要决策主动切到系统二'],
          citations: [
            {
              bookId: 'b1',
              chapterIndex: 0,
              chapterTitle: '第一章：系统一与系统二',
              paragraphIndex: 2,
              quote: '系统一运行得又快又自动，几乎不费力气。',
              anchor: 'ch0_p2',
            },
          ],
          rawChatTurns: [],
          tags: ['认知心理学', '决策'],
          createdAt: 2000,
          updatedAt: 2000,
        },
      ],
      snapshots: [
        {
          id: 's1',
          tileId: 't1',
          dateKey: '2026-12-06',
          bookIds: ['b1'],
          readingWords: 1850,
          readingSeconds: 900,
          headline: '慢思考才是真正的复利',
          highlights: [
            {
              id: 'h1',
              bookId: 'b1',
              bookTitle: '思考，快与慢',
              text: '系统一运行得又快又自动。',
              createdAt: 2000,
            },
          ],
          aiChatSnapshot: [],
          createdAt: 2000,
          updatedAt: 2000,
        },
      ],
    });

    assert.match(md, /^---[\s\S]*source: "DominoRead"[\s\S]*puzzles_count: 1[\s\S]*---/);
    assert.match(md, /## 《思考，快与慢》 — 丹尼尔·卡尼曼/);
    assert.match(md, /### 直觉为什么经常偷懒/);
    assert.match(md, /#认知心理学 #决策/);
    assert.match(md, /> 系统一运行得又快又自动，几乎不费力气。/);
    assert.match(md, /- 警惕第一反应的确认偏误/);
    assert.match(md, /## 每日思考卡片档案/);
    assert.match(md, /慢思考才是真正的复利/);
  });
});
