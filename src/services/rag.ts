import { db } from '../db/schema';
import type {
  BookChunk,
  BookRecord,
  Puzzle,
  PuzzleCitation,
  UserMemory,
} from '../types/domino';
import { rankByBM25, tokenizeText } from '../utils/tokenizer';
import {
  buildBookChunks,
  type RagWorkerResponse,
} from '../workers/ragWorker';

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

export async function indexBookInBackground(book: BookRecord): Promise<number> {
  if (activeIndexing.has(book.id)) return 0;
  activeIndexing.add(book.id);

  try {
    await db.books.update(book.id, { ragStatus: 'indexing' });
    const chunks = await runWorkerChunking(book);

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
): Promise<BookChunk[]> {
  const chunks = await db.bookChunks.where('bookId').equals(bookId).toArray();
  if (chunks.length === 0) return [];
  const ranked = rankByBM25(query, chunks, (c) => c.tokens, topK);
  return ranked.map((r) => r.item);
}

export async function searchPuzzles(
  query: string,
  topK = 3,
): Promise<Puzzle[]> {
  const puzzles = await db.puzzles.toArray();
  if (puzzles.length === 0) return [];
  const ranked = rankByBM25(
    query,
    puzzles,
    (p) =>
      tokenizeText(
        `${p.topicTitle} ${p.userAnchorQuote} ${p.aiSummary} ${p.insights.join(' ')} ${p.tags.join(' ')}`,
      ),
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

  // Always keep up to 2 explicit reading/reply preferences as stable persona anchors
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
  bookHits: BookChunk[];
  puzzleHits: Puzzle[];
  userMemories: UserMemory[];
  citations: PuzzleCitation[];
}

export async function routeAndRetrieve(
  bookId: string,
  query: string,
): Promise<RetrievalContext> {
  const [bookHits, puzzleHits, userMemories] = await Promise.all([
    searchBookChunks(bookId, query, 4),
    searchPuzzles(query, 3),
    searchUserMemories(query, 5),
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
    bookHits,
    puzzleHits,
    userMemories,
    citations,
  };
}
