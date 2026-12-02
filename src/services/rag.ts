import { db } from '../db/schema';
import type {
  AIConfig,
  BookChunk,
  BookRecord,
  Puzzle,
  PuzzleCitation,
  UserMemory,
} from '../types/domino';
import {
  rankByBM25,
  rankHybridBM25AndVector,
  tokenizeText,
} from '../utils/tokenizer';
import {
  buildBookChunks,
  type RagWorkerResponse,
} from '../workers/ragWorker';
import { requestEmbeddings } from './ai';

export type QueryIntent = 'book_fact' | 'past_thought' | 'hybrid';

export function classifyQueryIntent(query: string): QueryIntent {
  const q = query.trim();
  const pastThoughtRe =
    /(我以前|过去|之前|上次|昨天|前几天|我的想法|我曾经|拼图|复盘|回顾|思考过|习惯|偏好)/;
  const bookFactRe =
    /(作者|书中|原文|第[一二三四五六七八九十0-9]+[章节]|这段|这句话|解释|定义|核心论点|为什么|怎么说)/;

  const hitsPast = pastThoughtRe.test(q);
  const hitsBook = bookFactRe.test(q);

  if (hitsPast && !hitsBook) return 'past_thought';
  if (hitsBook && !hitsPast) return 'book_fact';
  return 'hybrid';
}

function runWorkerChunking(book: BookRecord): Promise<BookChunk[]> {
  return new Promise((resolve) => {
    if (typeof Worker === 'undefined') {
      resolve(buildBookChunks(book.id, book.chapters));
      return;
    }

    try {
      const worker = new Worker(
        new URL('../workers/ragWorker.ts', import.meta.url),
        { type: 'module' },
      );
      worker.onmessage = (e: MessageEvent<RagWorkerResponse>) => {
        worker.terminate();
        resolve(e.data.chunks);
      };
      worker.onerror = () => {
        worker.terminate();
        resolve(buildBookChunks(book.id, book.chapters));
      };
      worker.postMessage({ bookId: book.id, chapters: book.chapters });
    } catch {
      resolve(buildBookChunks(book.id, book.chapters));
    }
  });
}

const activeIndexing = new Set<string>();

export async function indexBookInBackground(
  book: BookRecord,
  aiConfig?: AIConfig,
): Promise<number> {
  if (activeIndexing.has(book.id)) return 0;
  activeIndexing.add(book.id);

  try {
    await db.books.update(book.id, { ragStatus: 'indexing' });
    const chunks = await runWorkerChunking(book);

    // Optional BYOK embedding generation in batches of 20
    if (
      aiConfig?.embeddingModel?.trim() &&
      aiConfig?.apiKey?.trim() &&
      chunks.length > 0
    ) {
      const batchSize = 20;
      for (let i = 0; i < chunks.length; i += batchSize) {
        const batch = chunks.slice(i, i + batchSize);
        const vectors = await requestEmbeddings(
          aiConfig,
          batch.map((c) => c.text.slice(0, 800)),
        );
        if (vectors && vectors.length === batch.length) {
          batch.forEach((c, idx) => {
            if (vectors[idx]?.length) c.embedding = vectors[idx];
          });
        }
      }
    }

    await db.transaction('rw', db.bookChunks, db.books, async () => {
      await db.bookChunks.where('bookId').equals(book.id).delete();
      if (chunks.length > 0) {
        await db.bookChunks.bulkPut(chunks);
      }
      await db.books.update(book.id, {
        ragStatus: 'ready',
        updatedAt: Date.now(),
      });
    });

    return chunks.length;
  } catch (err) {
    await db.books.update(book.id, { ragStatus: 'error' }).catch(() => {});
    throw err;
  } finally {
    activeIndexing.delete(book.id);
  }
}

export async function searchBookChunks(
  bookId: string,
  query: string,
  topK = 4,
  queryEmbedding?: number[] | null,
): Promise<BookChunk[]> {
  const chunks = await db.bookChunks.where('bookId').equals(bookId).toArray();
  if (chunks.length === 0) return [];
  const ranked = rankHybridBM25AndVector(
    query,
    chunks,
    (c) => c.tokens,
    (c) => c.embedding,
    queryEmbedding,
    topK,
  );
  return ranked.map((r) => r.item);
}

export function getPuzzleTokens(p: Puzzle): string[] {
  if (p.tokens && p.tokens.length > 0) return p.tokens;
  return tokenizeText(
    `${p.topicTitle} ${p.userAnchorQuote} ${p.aiSummary} ${p.insights.join(' ')} ${p.tags.join(' ')}`,
  );
}

export async function searchPuzzles(
  query: string,
  topK = 3,
  queryEmbedding?: number[] | null,
): Promise<Puzzle[]> {
  const puzzles = await db.puzzles.toArray();
  if (puzzles.length === 0) return [];
  const ranked = rankHybridBM25AndVector(
    query,
    puzzles,
    getPuzzleTokens,
    (p) => p.embedding,
    queryEmbedding,
    topK,
  );
  return ranked.map((r) => r.item);
}

export async function searchUserMemories(
  query: string,
  topK = 4,
): Promise<UserMemory[]> {
  const all = await db.userMemories.orderBy('updatedAt').reverse().toArray();
  if (all.length === 0) return [];

  const preferences = all.filter((m) => m.category === 'preference').slice(0, 2);
  const pool = all.filter((m) => !preferences.some((p) => p.id === m.id));

  const ranked = rankByBM25(
    query,
    pool,
    (m) => tokenizeText(`${m.category} ${m.content}`),
    Math.max(1, topK - preferences.length),
  ).map((r) => r.item);

  return [...preferences, ...ranked];
}

export interface RetrievalContext {
  intent: QueryIntent;
  bookHits: BookChunk[];
  puzzleHits: Puzzle[];
  userMemories: UserMemory[];
  citations: PuzzleCitation[];
}

export async function routeAndRetrieve(
  bookId: string,
  query: string,
  aiConfig?: AIConfig,
): Promise<RetrievalContext> {
  const intent = classifyQueryIntent(query);

  let queryEmbedding: number[] | null = null;
  if (aiConfig?.embeddingModel?.trim() && aiConfig?.apiKey?.trim()) {
    const res = await requestEmbeddings(aiConfig, [query.slice(0, 500)]);
    queryEmbedding = res?.[0] ?? null;
  }

  const bookLimit = intent === 'book_fact' ? 5 : intent === 'past_thought' ? 2 : 4;
  const puzzleLimit = intent === 'past_thought' ? 4 : intent === 'book_fact' ? 1 : 3;
  const memLimit = intent === 'past_thought' ? 4 : intent === 'book_fact' ? 2 : 3;

  const [bookHits, puzzleHits, userMemories] = await Promise.all([
    searchBookChunks(bookId, query, bookLimit, queryEmbedding),
    searchPuzzles(query, puzzleLimit, queryEmbedding),
    searchUserMemories(query, memLimit),
  ]);

  const citations: PuzzleCitation[] = bookHits.map((chunk) => ({
    bookId: chunk.bookId,
    chapterIndex: chunk.chapterIndex,
    chapterTitle: chunk.chapterTitle,
    paragraphIndex: chunk.paragraphIndex,
    quote: chunk.text.slice(0, 110),
    anchor: chunk.anchor,
    sourceType: 'book',
  }));

  return {
    intent,
    bookHits,
    puzzleHits,
    userMemories,
    citations,
  };
}
