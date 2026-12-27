import MiniSearch from 'minisearch';
import { db, runWithoutDirtyTracking } from '../db/schema.ts';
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
} from '../utils/tokenizer.ts';
import {
  buildBookChunks,
  type RagWorkerResponse,
} from '../workers/ragWorker.ts';
import { requestEmbeddings } from './ai.ts';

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

interface CachedBookSearchIndex {
  signature: string;
  miniSearch: MiniSearch<{ id: string; text: string; chapterTitle: string; chapterIndex: number }>;
  chunkMap: Map<string, BookChunk>;
}

const bookSearchIndexCache = new Map<string, CachedBookSearchIndex>();

function getOrBuildBookMiniSearch(
  bookId: string,
  chunks: BookChunk[],
): CachedBookSearchIndex {
  const signature = `${chunks.length}:${chunks[0]?.id ?? ''}:${chunks[chunks.length - 1]?.id ?? ''}`;
  const cached = bookSearchIndexCache.get(bookId);
  if (cached && cached.signature === signature) {
    return cached;
  }

  const miniSearch = new MiniSearch<{
    id: string;
    text: string;
    chapterTitle: string;
    chapterIndex: number;
  }>({
    fields: ['text', 'chapterTitle'],
    storeFields: ['chapterIndex'],
    tokenize: (str) => tokenizeText(str),
    searchOptions: {
      boost: { chapterTitle: 1.8, text: 1.0 },
      fuzzy: 0.15,
      prefix: true,
    },
  });

  const chunkMap = new Map<string, BookChunk>();
  const docs = chunks.map((c) => {
    chunkMap.set(c.id, c);
    return {
      id: c.id,
      text: c.text,
      chapterTitle: c.chapterTitle,
      chapterIndex: c.chapterIndex,
    };
  });
  miniSearch.addAll(docs);

  const entry: CachedBookSearchIndex = { signature, miniSearch, chunkMap };
  if (bookSearchIndexCache.size >= 8) {
    const oldest = bookSearchIndexCache.keys().next().value;
    if (oldest) bookSearchIndexCache.delete(oldest);
  }
  bookSearchIndexCache.set(bookId, entry);
  return entry;
}

export async function indexBookInBackground(
  book: BookRecord,
  aiConfig?: AIConfig,
): Promise<number> {
  if (activeIndexing.has(book.id)) return 0;
  activeIndexing.add(book.id);

  try {
    await runWithoutDirtyTracking(async () => {
      await db.books.update(book.id, { ragStatus: 'indexing' });
    });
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

    await runWithoutDirtyTracking(async () => {
      await db.transaction('rw', db.bookChunks, db.books, async () => {
        const stillExists = await db.books.get(book.id);
        if (!stillExists || stillExists.deletedAt) return;
        await db.bookChunks.where('bookId').equals(book.id).delete();
        if (chunks.length > 0) {
          await db.bookChunks.bulkPut(chunks);
        }
        await db.books.update(book.id, {
          ragStatus: 'ready',
          updatedAt: Date.now(),
        });
      });
    });

    bookSearchIndexCache.delete(book.id);
    return chunks.length;
  } catch (err) {
    await runWithoutDirtyTracking(async () => {
      await db.books.update(book.id, { ragStatus: 'error' }).catch(() => {});
    });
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
  maxChapterIndex?: number,
): Promise<BookChunk[]> {
  const allChunks = await db.bookChunks.where('bookId').equals(bookId).toArray();
  const chunks =
    typeof maxChapterIndex === 'number'
      ? allChunks.filter((c) => c.chapterIndex <= maxChapterIndex)
      : allChunks;
  if (chunks.length === 0) return [];

  // Primary path: MiniSearch (MIT) BM25 + prefix + fuzzy index powered by Intl.Segmenter Chinese tokenizer
  if (!queryEmbedding || queryEmbedding.length === 0) {
    const idx = getOrBuildBookMiniSearch(bookId, allChunks);
    const hits = idx.miniSearch.search(query, {
      filter:
        typeof maxChapterIndex === 'number'
          ? (res) => Number(res.chapterIndex ?? 0) <= maxChapterIndex
          : undefined,
    });
    if (hits.length > 0) {
      const matched: BookChunk[] = [];
      for (const h of hits) {
        const chunk = idx.chunkMap.get(String(h.id));
        if (chunk) matched.push(chunk);
        if (matched.length >= topK) break;
      }
      if (matched.length > 0) return matched;
    }
  }

  // Hybrid vector + BM25 fallback (or when MiniSearch returns 0 hits)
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
  const puzzles = (await db.puzzles.toArray()).filter((p) => !p.deletedAt);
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

export interface RelatedPuzzleMatch {
  puzzle: Puzzle;
  sharedTags: string[];
  isCrossBook: boolean;
  score: number;
}

/**
 * Finds related historical puzzles via local BM25 + optional Embedding hybrid ranking,
 * prioritizing cross-book collisions while gracefully falling back to same-book echoes.
 */
export function findRelatedCrossBookPuzzles(
  target: Puzzle,
  allPuzzles: Puzzle[],
  topK = 3,
): RelatedPuzzleMatch[] {
  const candidates = allPuzzles.filter((p) => p.id !== target.id && !p.deletedAt);
  if (candidates.length === 0) return [];

  const query = [
    target.topicTitle,
    target.aiSummary,
    target.tags.join(' '),
    target.insights.join(' '),
    target.userAnchorQuote,
  ]
    .filter(Boolean)
    .join(' ');

  const ranked = rankHybridBM25AndVector(
    query,
    candidates,
    getPuzzleTokens,
    (p) => p.embedding,
    target.embedding ?? null,
    candidates.length,
  );

  const scoreMap = new Map<string, number>();
  let maxScore = 0;
  for (const r of ranked) {
    scoreMap.set(r.item.id, r.score);
    if (r.score > maxScore) maxScore = r.score;
  }

  const targetTagSet = new Set(target.tags.map((t) => t.toLowerCase()));
  const scored: RelatedPuzzleMatch[] = [];

  for (const cand of candidates) {
    const rawScore = scoreMap.get(cand.id) ?? 0;
    const normScore = maxScore > 0 ? rawScore / maxScore : 0;
    const sharedTags = cand.tags.filter((t) => targetTagSet.has(t.toLowerCase()));
    const isCrossBook = cand.bookId !== target.bookId;
    const tagBonus = sharedTags.length * 0.35;
    const crossBookBonus = isCrossBook ? 0.25 : 0;
    const totalScore = normScore + tagBonus + crossBookBonus;

    if (rawScore > 0 || sharedTags.length > 0) {
      scored.push({
        puzzle: cand,
        sharedTags,
        isCrossBook,
        score: totalScore,
      });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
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
  maxChapterIndex?: number,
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
    searchBookChunks(bookId, query, bookLimit, queryEmbedding, maxChapterIndex),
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
