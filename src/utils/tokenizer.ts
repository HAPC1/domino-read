const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'of',
  'to',
  'in',
  'and',
  'or',
  'for',
  'on',
  'with',
  'that',
  'this',
  '的',
  '了',
  '在',
  '是',
  '我',
  '有',
  '和',
  '就',
  '不',
  '人',
  '都',
  '一',
  '一个',
  '上',
  '也',
  '很',
  '到',
  '说',
  '要',
  '去',
  '你',
  '会',
  '着',
  '没有',
  '看',
  '好',
  '自己',
  '这',
  '那',
  '吗',
  '呢',
  '吧',
  '啊',
]);

export function tokenizeText(text: string): string[] {
  const normalized = text.toLowerCase().trim();
  if (!normalized) return [];

  const tokens: string[] = [];

  // Latin & numeric words
  const latinMatches = normalized.match(/[a-z0-9]{2,}/g);
  if (latinMatches) {
    for (const w of latinMatches) {
      if (!STOP_WORDS.has(w)) tokens.push(w);
    }
  }

  // CJK unigrams + bigrams for accurate Chinese phrase matching without heavy dictionaries
  const cjkSegments = normalized.match(/[\u4e00-\u9fff]+/g);
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      for (let i = 0; i < seg.length; i++) {
        const uni = seg[i];
        if (!STOP_WORDS.has(uni)) tokens.push(uni);
        if (i + 1 < seg.length) {
          const bi = seg.slice(i, i + 2);
          if (!STOP_WORDS.has(bi)) tokens.push(bi);
        }
      }
    }
  }

  return tokens;
}

export interface ScoredDoc<T> {
  item: T;
  score: number;
}

export function rankByBM25<T>(
  query: string,
  items: T[],
  getTokens: (item: T) => string[],
  topK = 4,
): ScoredDoc<T>[] {
  const queryTokens = Array.from(new Set(tokenizeText(query)));
  if (queryTokens.length === 0 || items.length === 0) return [];

  const docTokenLists = items.map((item) => getTokens(item));
  const totalDocs = items.length;
  const totalLen = docTokenLists.reduce((acc, t) => acc + t.length, 0);
  const avgDocLen = Math.max(1, totalLen / totalDocs);

  const docFreq = new Map<string, number>();
  for (const qt of queryTokens) {
    let df = 0;
    for (const tokens of docTokenLists) {
      if (tokens.includes(qt)) df++;
    }
    docFreq.set(qt, df);
  }

  const k1 = 1.5;
  const b = 0.75;
  const scored: ScoredDoc<T>[] = [];

  for (let i = 0; i < items.length; i++) {
    const tokens = docTokenLists[i];
    if (tokens.length === 0) continue;

    const tfMap = new Map<string, number>();
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    }

    let score = 0;
    for (const qt of queryTokens) {
      const tf = tfMap.get(qt) ?? 0;
      if (tf === 0) continue;
      const df = docFreq.get(qt) ?? 0;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      const denom = tf + k1 * (1 - b + b * (tokens.length / avgDocLen));
      score += idf * ((tf * (k1 + 1)) / denom);
    }

    if (score > 0) {
      scored.push({ item: items[i], score });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function rankHybridBM25AndVector<T>(
  query: string,
  items: T[],
  getTokens: (item: T) => string[],
  getEmbedding: (item: T) => number[] | undefined,
  queryEmbedding: number[] | null | undefined,
  topK = 4,
): ScoredDoc<T>[] {
  const bm25Results = rankByBM25(query, items, getTokens, items.length);
  const bm25Map = new Map<T, number>();
  let maxBm25 = 0;
  for (const r of bm25Results) {
    bm25Map.set(r.item, r.score);
    if (r.score > maxBm25) maxBm25 = r.score;
  }

  if (!queryEmbedding || queryEmbedding.length === 0) {
    return bm25Results.slice(0, topK);
  }

  const combined: ScoredDoc<T>[] = [];
  for (const item of items) {
    const rawBm25 = bm25Map.get(item) ?? 0;
    const normBm25 = maxBm25 > 0 ? rawBm25 / maxBm25 : 0;
    const emb = getEmbedding(item);
    const vecSim = emb ? Math.max(0, cosineSimilarity(queryEmbedding, emb)) : 0;
    const score = emb ? 0.55 * normBm25 + 0.45 * vecSim : normBm25;
    if (score > 0.05) {
      combined.push({ item, score });
    }
  }

  return combined.sort((a, b) => b.score - a.score).slice(0, topK);
}
