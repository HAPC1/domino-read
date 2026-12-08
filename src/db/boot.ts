import { db, runWithoutDirtyTracking } from './schema';
import type { BookRecord, DailyThoughtSnapshot } from '../types/domino';
import { addDaysToDateKey, createId, formatDateKey } from '../utils/date';

export const PD_SEED_FLAG = 'domino_read_pd_books_seeded_v1';

export function isAlreadySeededFast(): boolean {
  try {
    return localStorage.getItem(PD_SEED_FLAG) === '1';
  } catch {
    return false;
  }
}

export async function seedPublicDomainBooks(force = false): Promise<number> {
  if (!force && isAlreadySeededFast()) {
    return 0;
  }

  const { buildPublicDomainBooks } = await import('./publicDomainBooks');
  const now = Date.now();
  const candidates = buildPublicDomainBooks(now);
  let added = 0;

  await db.transaction('rw', db.books, async () => {
    for (const book of candidates) {
      const exists = await db.books.get(book.id);
      if (!exists) {
        await db.books.put(book);
        added++;
      }
    }
  });

  try {
    localStorage.setItem(PD_SEED_FLAG, '1');
  } catch {
    // ignore
  }
  return added;
}

export async function ensureSeedData(): Promise<void> {
  await runWithoutDirtyTracking(async () => {
    const count = await db.books.count();
    if (count > 0) {
      await seedPublicDomainBooks(false);
      return;
    }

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

    await seedPublicDomainBooks(true);
  });
}

export async function getOrCreateTodaySnapshotInTx(): Promise<DailyThoughtSnapshot> {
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

export async function getOrCreateTodaySnapshot(): Promise<DailyThoughtSnapshot> {
  const today = formatDateKey();
  // Fast read-only path avoids opening an 'rw' lock on every read when today's snapshot exists
  const existing = await db.dailyThoughtSnapshots
    .where('dateKey')
    .equals(today)
    .first();
  if (existing) return existing;
  return db.transaction('rw', db.dailyThoughtSnapshots, async () =>
    getOrCreateTodaySnapshotInTx(),
  );
}
