import { db } from './schema';
import type {
  BookRecord,
  ChatTurnSnapshot,
  DailyThoughtSnapshot,
  HighlightItem,
} from '../types/domino';
import { addDaysToDateKey, createId, formatDateKey } from '../utils/date';

export async function ensureSeedData(): Promise<void> {
  const count = await db.books.count();
  if (count > 0) return;

  const now = Date.now();
  const today = formatDateKey();
  const yesterday = addDaysToDateKey(new Date(), -1);

  const sampleBook: BookRecord = {
    id: 'book_sample_1',
    title: '精读方法论（内置示例书）',
    author: 'DominoRead Sample',
    format: 'txt',
    chapters: [
      {
        id: 'ch_0',
        title: '第一章：为什么我们总是读完就忘',
        charCount: 380,
        paragraphs: [
          '大多数人把阅读当成一条单向的传送带：眼睛扫过文字，大脑产生短暂的“我懂了”的错觉，合上书三天后却只剩下一团模糊的印象。',
          '真正留在大脑里的，从来不是你被动划下的十段金句，而是你在停顿的那一刻，用自己的语言向作者提出的一个尖锐问题。',
          '试着用鼠标或手指选中上面这句话，点击“摘录”或“问 AI”，感受边读、边聊、边沉淀为当日思考卡片的完整流程。',
        ],
      },
      {
        id: 'ch_1',
        title: '第二章：把 AI 变成对话式思维磨刀石',
        charCount: 410,
        paragraphs: [
          '传统阅读器里的笔记往往散落在不同书籍的角落，很难形成复利。当你把 AI 接入阅读上下文后，它不应该替你“总结全文跳过阅读”，而应该在你卡壳或产生分歧时充当反方辩手。',
          '每天阅读结束后，把当天的摘录与几轮关键追问封存成一张不可变的思考卡片。几周之后再回头翻看，你看到的不是书本大纲，而是那一天真实的自己是如何思考的。',
        ],
      },
      {
        id: 'ch_2',
        title: '第三章：纯本地优先与长期数据主权',
        charCount: 350,
        paragraphs: [
          '你的私人书库、批注与思考轨迹是最长寿的个人资产。纯本地存储加上一键 JSON 备份包，意味着哪怕没有云端服务器，你也能在手机和平板之间自由迁移全部思考卡片。',
          '你可以随时回到“书架”导入自己的 .epub 或 .txt 电子书开始真实精读。',
        ],
      },
    ],
    totalChars: 1140,
    lastChapterIndex: 0,
    readChunkIds: ['ch_0'],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  const yesterdaySnap: DailyThoughtSnapshot = {
    id: createId('snap'),
    tileId: `core_${yesterday}`,
    dateKey: yesterday,
    bookIds: [sampleBook.id],
    readingWords: 1680,
    readingSeconds: 900,
    headline: '好问题比标准答案更能撬动理解',
    highlights: [
      {
        id: 'hl_seed_1',
        bookId: sampleBook.id,
        bookTitle: sampleBook.title,
        text: '真正留在大脑里的，从来不是你被动划下的十段金句，而是你在停顿的那一刻，用自己的语言向作者提出的一个尖锐问题。',
        createdAt: now - 86400000,
      },
    ],
    aiSummary:
      '• 被动划线容易制造理解错觉\n• 结合个人场景向文本提问，记忆留存率显著提高\n• 每日封存快照可避免历史思考散落',
    aiChatSnapshot: [
      {
        role: 'user',
        content: '为什么我经常划了很多线，过一周还是全忘了？',
        timestamp: now - 86400000,
      },
      {
        role: 'assistant',
        content:
          '因为划线属于低认知负荷的“识别动作”，而提问与复述才是高负荷的“提取重构”。建议每划一段，顺手补一句“这和我的什么经历冲突或印证”。',
        timestamp: now - 86400000,
      },
    ],
    userReflection: '明天精读时先写下 1 个反问再继续翻页。',
    sealed: true,
    createdAt: now - 86400000,
    updatedAt: now - 86400000,
  };

  const todaySnap: DailyThoughtSnapshot = {
    id: createId('snap'),
    tileId: `core_${today}`,
    dateKey: today,
    bookIds: [sampleBook.id],
    readingWords: 380,
    readingSeconds: 180,
    headline: `${today} 阅读思考记录`,
    highlights: [],
    aiSummary: '',
    aiChatSnapshot: [],
    userReflection: '',
    sealed: false,
    createdAt: now,
    updatedAt: now,
  };

  await db.transaction(
    'rw',
    db.books,
    db.dailyThoughtSnapshots,
    async () => {
      await db.books.add(sampleBook);
      await db.dailyThoughtSnapshots.bulkAdd([yesterdaySnap, todaySnap]);
    },
  );
}

export async function getOrCreateTodaySnapshot(): Promise<DailyThoughtSnapshot> {
  const today = formatDateKey();
  const existing = await db.dailyThoughtSnapshots
    .where('dateKey')
    .equals(today)
    .first();
  if (existing) return existing;

  const now = Date.now();
  const created: DailyThoughtSnapshot = {
    id: createId('snap'),
    tileId: `core_${today}`,
    dateKey: today,
    bookIds: [],
    readingWords: 0,
    readingSeconds: 0,
    headline: `${today} 阅读思考记录`,
    highlights: [],
    aiSummary: '',
    aiChatSnapshot: [],
    userReflection: '',
    sealed: false,
    createdAt: now,
    updatedAt: now,
  };
  await db.dailyThoughtSnapshots.add(created);
  return created;
}

export async function recordReadingWords(
  bookId: string,
  deltaWords: number,
): Promise<void> {
  if (deltaWords <= 0) return;
  const snap = await getOrCreateTodaySnapshot();
  await db.dailyThoughtSnapshots.put({
    ...snap,
    bookIds: snap.bookIds.includes(bookId)
      ? snap.bookIds
      : [...snap.bookIds, bookId],
    readingWords: snap.readingWords + deltaWords,
    updatedAt: Date.now(),
  });
}

export async function appendHighlight(highlight: HighlightItem): Promise<void> {
  const snap = await getOrCreateTodaySnapshot();
  await db.dailyThoughtSnapshots.put({
    ...snap,
    bookIds: snap.bookIds.includes(highlight.bookId)
      ? snap.bookIds
      : [...snap.bookIds, highlight.bookId],
    highlights: [...snap.highlights, highlight],
    updatedAt: Date.now(),
  });
}

export async function appendChatTurns(
  turns: ChatTurnSnapshot[],
): Promise<void> {
  const snap = await getOrCreateTodaySnapshot();
  await db.dailyThoughtSnapshots.put({
    ...snap,
    aiChatSnapshot: [...snap.aiChatSnapshot, ...turns],
    updatedAt: Date.now(),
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
  await db.dailyThoughtSnapshots.update(id, {
    headline: updates.headline,
    aiSummary: updates.aiSummary,
    userReflection: updates.userReflection,
    sealed: updates.sealed,
    updatedAt: Date.now(),
  });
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

export async function clearAllLocalData(): Promise<void> {
  await db.transaction(
    'rw',
    db.books,
    db.readingPlans,
    db.dominoTiles,
    db.dailyThoughtSnapshots,
    async () => {
      await Promise.all([
        db.books.clear(),
        db.readingPlans.clear(),
        db.dominoTiles.clear(),
        db.dailyThoughtSnapshots.clear(),
      ]);
    },
  );
}
