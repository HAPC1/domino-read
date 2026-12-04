import { findRelatedCrossBookPuzzles } from './rag';
import type {
  AIConfig,
  BookRecord,
  CanvasCardTone,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../types/domino';
import { createId } from '../utils/date';

export interface FrameClusterSuggestion {
  id: string;
  kind: 'frame';
  title: string;
  reason: string;
  tone: CanvasCardTone;
  nodeIds: string[];
  bounds: { x: number; y: number; width: number; height: number };
}

export interface LinkSuggestion {
  id: string;
  kind: 'edge';
  fromNodeId: string;
  toNodeId: string;
  fromTitle: string;
  toTitle: string;
  label: string;
  reason: string;
  isCrossBook: boolean;
}

export interface AssetDropSuggestion {
  id: string;
  kind: 'asset';
  assetType: 'domino' | 'ai_chat' | 'book' | 'quote' | 'note';
  title: string;
  subtitle: string;
  reason: string;
  payload: Partial<CanvasNodeRecord>;
}

export interface CanvasAdvisorResult {
  usedAI: boolean;
  frames: FrameClusterSuggestion[];
  links: LinkSuggestion[];
  assets: AssetDropSuggestion[];
}

function getNodeLabel(
  node: CanvasNodeRecord,
  puzzleMap: Map<string, Puzzle>,
  bookMap: Map<string, BookRecord>,
  tileMap: Map<string, DominoTile>,
): string {
  if (node.type === 'puzzle' && node.puzzleId) {
    return puzzleMap.get(node.puzzleId)?.topicTitle || node.title || '思考拼图';
  }
  if (node.type === 'book' && node.bookId) {
    return `《${bookMap.get(node.bookId)?.title || node.bookTitle || '书籍'}》`;
  }
  if (node.type === 'domino' && node.tileId) {
    const t = tileMap.get(node.tileId);
    return t ? `骨牌 Day ${String(t.tileIndex + 1).padStart(2, '0')}` : node.title || '骨牌卡';
  }
  return node.title || node.content?.slice(0, 18) || node.caption || '灵感卡片';
}

function getNodeBookId(
  node: CanvasNodeRecord,
  puzzleMap: Map<string, Puzzle>,
): string | undefined {
  if (node.type === 'puzzle' && node.puzzleId) {
    return puzzleMap.get(node.puzzleId)?.bookId;
  }
  return node.bookId;
}

function computeFrameBounds(
  nodes: CanvasNodeRecord[],
): { x: number; y: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const w = n.width || 260;
    const h = n.height || (n.type === 'book' ? 190 : n.type === 'domino' ? 210 : 185);
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w);
    maxY = Math.max(maxY, n.y + h);
  }
  return {
    x: Math.round(minX - 44),
    y: Math.round(minY - 66),
    width: Math.max(360, Math.round(maxX - minX + 88)),
    height: Math.max(280, Math.round(maxY - minY + 112)),
  };
}

function buildLocalSuggestions(input: {
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  puzzles: Puzzle[];
  books: BookRecord[];
  tiles: DominoTile[];
  plans: ReadingPlan[];
  snapshots: DailyThoughtSnapshot[];
}): {
  frames: FrameClusterSuggestion[];
  links: LinkSuggestion[];
  assets: AssetDropSuggestion[];
} {
  const { nodes, edges, puzzles, books, tiles, plans, snapshots } = input;
  const puzzleMap = new Map(puzzles.map((p) => [p.id, p]));
  const bookMap = new Map(books.map((b) => [b.id, b]));
  const tileMap = new Map(tiles.map((t) => [t.id, t]));

  const contentNodes = nodes.filter(
    (n) => !n.deletedAt && n.type !== 'sticker' && n.type !== 'frame',
  );
  const existingFrames = nodes.filter((n) => !n.deletedAt && n.type === 'frame');
  const existingFrameTitles = new Set(
    existingFrames.map((f) => (f.title || '').trim().toLowerCase()),
  );

  // 1. Theme Frame Clustering Suggestions (never disturbs stickers or cards!)
  const frames: FrameClusterSuggestion[] = [];
  const tones: CanvasCardTone[] = ['lilac', 'sage', 'sky', 'butter', 'coral'];

  // 1a. Group puzzle nodes by shared tags
  const tagGroups = new Map<string, CanvasNodeRecord[]>();
  const puzzleNodes = contentNodes.filter((n) => n.type === 'puzzle' && n.puzzleId);
  for (const node of puzzleNodes) {
    const p = node.puzzleId ? puzzleMap.get(node.puzzleId) : undefined;
    if (!p) continue;
    for (const tag of p.tags) {
      const clean = tag.trim();
      if (!clean) continue;
      const arr = tagGroups.get(clean) ?? [];
      arr.push(node);
      tagGroups.set(clean, arr);
    }
  }

  const sortedTags = Array.from(tagGroups.entries())
    .filter(([, arr]) => arr.length >= 2)
    .sort((a, b) => b[1].length - a[1].length);

  for (const [tag, groupNodes] of sortedTags.slice(0, 2)) {
    const title = `主题画框 · #${tag}`;
    if (existingFrameTitles.has(title.toLowerCase())) continue;
    const distinctBooks = new Set(
      groupNodes.map((n) => getNodeBookId(n, puzzleMap)).filter(Boolean),
    );
    frames.push({
      id: createId('sug_frame'),
      kind: 'frame',
      title,
      reason:
        distinctBooks.size > 1
          ? `将横跨 ${distinctBooks.size} 本书、共享 #${tag} 的 ${groupNodes.length} 张卡片轻柔圈入主题画框（不移动现有贴纸）`
          : `将围绕 #${tag} 的 ${groupNodes.length} 张思考卡片归类为一个主题区（保持原位不打乱）`,
      tone: tones[frames.length % tones.length],
      nodeIds: groupNodes.map((n) => n.id),
      bounds: computeFrameBounds(groupNodes),
    });
  }

  // 1b. Group by book if >= 2 content cards share a book and not already covered
  const bookGroups = new Map<string, CanvasNodeRecord[]>();
  for (const n of contentNodes) {
    const bId = getNodeBookId(n, puzzleMap);
    if (!bId) continue;
    const arr = bookGroups.get(bId) ?? [];
    arr.push(n);
    bookGroups.set(bId, arr);
  }
  for (const [bookId, groupNodes] of bookGroups.entries()) {
    if (frames.length >= 3) break;
    if (groupNodes.length < 2) continue;
    const book = bookMap.get(bookId);
    const title = book ? `《${book.title}》精读区` : '同书思考区';
    if (existingFrameTitles.has(title.toLowerCase())) continue;
    const alreadyCovered = frames.some(
      (f) =>
        f.nodeIds.length === groupNodes.length &&
        groupNodes.every((gn) => f.nodeIds.includes(gn.id)),
    );
    if (alreadyCovered) continue;
    frames.push({
      id: createId('sug_frame'),
      kind: 'frame',
      title,
      reason: `把属于《${book?.title || '本书'}》的 ${groupNodes.length} 张元组件轻轻框选成独立阅读展区`,
      tone: tones[frames.length % tones.length],
      nodeIds: groupNodes.map((n) => n.id),
      bounds: computeFrameBounds(groupNodes),
    });
  }

  // 1c. Fallback: if user has >=2 cards on canvas and zero tag/book clusters yet, suggest one unified synthesis frame
  if (frames.length === 0 && contentNodes.length >= 2) {
    const sample = contentNodes.slice(0, 6);
    frames.push({
      id: createId('sug_frame'),
      kind: 'frame',
      title: '核心思想拼贴区',
      reason: `为画幕上现有的 ${sample.length} 张核心内容卡片生成底层区域画框，便于后续拓展专题`,
      tone: 'sage',
      nodeIds: sample.map((n) => n.id),
      bounds: computeFrameBounds(sample),
    });
  }

  // 2. Cross-Book & Semantic Thinking Link Suggestions
  const existingPairSet = new Set<string>();
  for (const e of edges) {
    if (e.deletedAt) continue;
    existingPairSet.add([e.fromNodeId, e.toNodeId].sort().join('::'));
  }

  const links: LinkSuggestion[] = [];
  const puzzleNodeByPuzzleId = new Map<string, CanvasNodeRecord>();
  for (const n of puzzleNodes) {
    if (n.puzzleId) puzzleNodeByPuzzleId.set(n.puzzleId, n);
  }

  const onCanvasPuzzles = puzzleNodes
    .map((n) => (n.puzzleId ? puzzleMap.get(n.puzzleId) : undefined))
    .filter((p): p is Puzzle => Boolean(p));

  for (const p of onCanvasPuzzles) {
    const fromNode = puzzleNodeByPuzzleId.get(p.id);
    if (!fromNode) continue;
    const related = findRelatedCrossBookPuzzles(p, onCanvasPuzzles, 2);
    for (const rel of related) {
      const toNode = puzzleNodeByPuzzleId.get(rel.puzzle.id);
      if (!toNode || toNode.id === fromNode.id) continue;
      const pairKey = [fromNode.id, toNode.id].sort().join('::');
      if (existingPairSet.has(pairKey)) continue;
      existingPairSet.add(pairKey);

      links.push({
        id: createId('sug_edge'),
        kind: 'edge',
        fromNodeId: fromNode.id,
        toNodeId: toNode.id,
        fromTitle: getNodeLabel(fromNode, puzzleMap, bookMap, tileMap),
        toTitle: getNodeLabel(toNode, puzzleMap, bookMap, tileMap),
        label: rel.sharedTags[0]
          ? `#${rel.sharedTags[0]}`
          : rel.isCrossBook
            ? '跨书呼应'
            : '思想递进',
        reason: rel.isCrossBook
          ? `来自《${p.bookTitle}》与《${rel.puzzle.bookTitle}》的跨书语义共振`
          : `同书《${p.bookTitle}》中的相关主题脉络`,
        isCrossBook: rel.isCrossBook,
      });
      if (links.length >= 4) break;
    }
    if (links.length >= 4) break;
  }

  // Also suggest linking Book Hub cards or Domino cards to matching Puzzles
  const bookHubNodes = contentNodes.filter((n) => n.type === 'book' && n.bookId);
  for (const bNode of bookHubNodes) {
    const matchPuzzle = puzzleNodes.find(
      (pn) => getNodeBookId(pn, puzzleMap) === bNode.bookId,
    );
    if (!matchPuzzle) continue;
    const pairKey = [bNode.id, matchPuzzle.id].sort().join('::');
    if (existingPairSet.has(pairKey)) continue;
    existingPairSet.add(pairKey);
    links.push({
      id: createId('sug_edge'),
      kind: 'edge',
      fromNodeId: bNode.id,
      toNodeId: matchPuzzle.id,
      fromTitle: getNodeLabel(bNode, puzzleMap, bookMap, tileMap),
      toTitle: getNodeLabel(matchPuzzle, puzzleMap, bookMap, tileMap),
      label: '源起本书',
      reason: '把书籍封面锚点与本书的核心拼图连成知识树',
      isCrossBook: false,
    });
  }

  const dominoNodes = contentNodes.filter((n) => n.type === 'domino' && n.tileId);
  for (const dNode of dominoNodes) {
    const tile = dNode.tileId ? tileMap.get(dNode.tileId) : undefined;
    if (!tile) continue;
    const sameDayPuzzle = puzzleNodes.find((pn) => {
      const p = pn.puzzleId ? puzzleMap.get(pn.puzzleId) : undefined;
      return p && p.dateKey === tile.dateKey;
    });
    if (!sameDayPuzzle) continue;
    const pairKey = [dNode.id, sameDayPuzzle.id].sort().join('::');
    if (existingPairSet.has(pairKey)) continue;
    existingPairSet.add(pairKey);
    links.push({
      id: createId('sug_edge'),
      kind: 'edge',
      fromNodeId: dNode.id,
      toNodeId: sameDayPuzzle.id,
      fromTitle: getNodeLabel(dNode, puzzleMap, bookMap, tileMap),
      toTitle: getNodeLabel(sameDayPuzzle, puzzleMap, bookMap, tileMap),
      label: '同日产出',
      reason: `该骨牌（${tile.dateKey}）与这张拼图诞生于同一天`,
      isCrossBook: false,
    });
  }

  // 3. Missing Treasure Asset Drop Suggestions (Book Hub / Lit Domino / AI Chat / Highlight Quote)
  const assets: AssetDropSuggestion[] = [];
  const onCanvasBookIds = new Set(
    nodes.filter((n) => !n.deletedAt && n.type === 'book').map((n) => n.bookId),
  );
  const onCanvasTileIds = new Set(
    nodes.filter((n) => !n.deletedAt && n.type === 'domino').map((n) => n.tileId),
  );
  const onCanvasChatTitles = new Set(
    nodes.filter((n) => !n.deletedAt && n.type === 'ai_chat').map((n) => n.title),
  );

  // Suggest adding a Book Hub card for a book that already has puzzles on the canvas
  for (const b of books) {
    if (onCanvasBookIds.has(b.id)) continue;
    const count = onCanvasPuzzles.filter((p) => p.bookId === b.id).length;
    if (count > 0 || books.length <= 3) {
      assets.push({
        id: createId('sug_asset'),
        kind: 'asset',
        assetType: 'book',
        title: `书籍封面锚点 · 《${b.title}》`,
        subtitle: b.author || '本地书架藏书',
        reason:
          count > 0
            ? `画幕上已有本书的 ${count} 张拼图，放上书封锚点可作为视觉与连线枢纽`
            : '将书架藏书放上画幕作为跨书拼贴起点',
        payload: {
          type: 'book',
          bookId: b.id,
          bookTitle: b.title,
          title: b.title,
          content: b.author || '',
          width: 224,
          tone: 'cream',
        },
      });
      break;
    }
  }

  // Suggest adding a lit/sealed Domino milestone card
  const litTile = tiles.find(
    (t) =>
      (t.status === 'lit' || t.status === 'sealed') && !onCanvasTileIds.has(t.id),
  );
  if (litTile) {
    const plan = plans.find((pl) => pl.id === litTile.planId);
    assets.push({
      id: createId('sug_asset'),
      kind: 'asset',
      assetType: 'domino',
      title: `骨牌卡 · Day ${String(litTile.tileIndex + 1).padStart(2, '0')} (${litTile.dateKey})`,
      subtitle: `${plan?.title || '阅读计划'} · ${litTile.readingWords ?? 0} 字`,
      reason: '把已点亮的阅读里程碑骨牌贴到画幕上，可双面翻转查看拼图切片并连线当日灵感',
      payload: {
        type: 'domino',
        tileId: litTile.id,
        planId: litTile.planId,
        title: `DAY ${String(litTile.tileIndex + 1).padStart(2, '0')}`,
        width: 210,
        tone: 'sage',
      },
    });
  }

  // Suggest adding an AI Chat Thread Card if a puzzle or snapshot has rich dialogue
  const richPuzzle = puzzles.find(
    (p) =>
      p.rawChatTurns.length >= 2 &&
      !onCanvasChatTitles.has(`AI 对话 · ${p.topicTitle}`),
  );
  if (richPuzzle) {
    assets.push({
      id: createId('sug_asset'),
      kind: 'asset',
      assetType: 'ai_chat',
      title: `AI 聊天卡 · ${richPuzzle.topicTitle}`,
      subtitle: `《${richPuzzle.bookTitle}》· ${Math.ceil(richPuzzle.rawChatTurns.length / 2)} 轮对话`,
      reason: '将这段精选 AI 伴读对话以气泡卡形态贴上画幕，支持随时展开或回阅读器续聊',
      payload: {
        type: 'ai_chat',
        bookId: richPuzzle.bookId,
        bookTitle: richPuzzle.bookTitle,
        title: `AI 对话 · ${richPuzzle.topicTitle}`,
        chatTurns: richPuzzle.rawChatTurns.slice(0, 6),
        width: 292,
        tone: 'sky',
      },
    });
  } else {
    const snapWithHighlight = snapshots.find((s) => s.highlights.length > 0);
    const hl = snapWithHighlight?.highlights[0];
    if (hl) {
      assets.push({
        id: createId('sug_asset'),
        kind: 'asset',
        assetType: 'quote',
        title: `金句摘录 · 《${hl.bookTitle}》`,
        subtitle: hl.text.slice(0, 32),
        reason: '将你的高光书摘转化为编排衬线体金句卡，与相关拼图互相印证',
        payload: {
          type: 'quote',
          bookId: hl.bookId,
          bookTitle: hl.bookTitle,
          title: `《${hl.bookTitle}》`,
          content: hl.text,
          width: 268,
          tone: 'cream',
          fontStyle: 'serif',
        },
      });
    }
  }

  return { frames, links, assets };
}

export async function generateCanvasCollageSuggestions(input: {
  aiConfig: AIConfig;
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  puzzles: Puzzle[];
  books: BookRecord[];
  tiles: DominoTile[];
  plans: ReadingPlan[];
  snapshots: DailyThoughtSnapshot[];
}): Promise<CanvasAdvisorResult> {
  const local = buildLocalSuggestions(input);
  const { aiConfig, nodes, puzzles, books, tiles } = input;

  const contentNodes = nodes.filter(
    (n) => !n.deletedAt && n.type !== 'sticker' && n.type !== 'frame',
  );

  // If no BYOK key or too few cards, return instant local BM25/clustering intelligence
  if (!aiConfig.apiKey.trim() || contentNodes.length < 2) {
    return { usedAI: false, ...local };
  }

  const puzzleMap = new Map(puzzles.map((p) => [p.id, p]));
  const bookMap = new Map(books.map((b) => [b.id, b]));
  const tileMap = new Map(tiles.map((t) => [t.id, t]));
  const nodeById = new Map(contentNodes.map((n) => [n.id, n]));

  const compactNodes = contentNodes.slice(0, 18).map((n) => {
    const p = n.puzzleId ? puzzleMap.get(n.puzzleId) : undefined;
    return {
      id: n.id,
      type: n.type,
      book: p?.bookTitle || n.bookTitle || '',
      title: getNodeLabel(n, puzzleMap, bookMap, tileMap),
      summary: (p?.aiSummary || n.content || '').slice(0, 90),
      tags: p?.tags ?? [],
    };
  });

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 16000);
    const endpoint = `${aiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`;

    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aiConfig.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: aiConfig.model,
        temperature: 0.4,
        messages: [
          {
            role: 'system',
            content:
              '你是阅读画幕策展顾问。请分析画幕上的阅读元组件，严格输出纯 JSON（不含 markdown 代码块）：{"frames":[{"title":"简短诗意主题名(<=10字)","reason":"一句话说明","nodeIds":["id1","id2"]}],"links":[{"fromId":"id1","toId":"id2","label":"关系词(2-5字如互为印证/观点碰撞)","reason":"一句话说明"}]}。要求：frames 最多 3 个，每个至少包含 2 个存在的 nodeIds；links 最多 3 条，优先发现跨书思维关联。',
          },
          {
            role: 'user',
            content: JSON.stringify(compactNodes),
          },
        ],
      }),
    });
    window.clearTimeout(timer);

    if (!res.ok) {
      return { usedAI: false, ...local };
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = data.choices?.[0]?.message?.content?.trim() || '';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { usedAI: false, ...local };

    const parsed = JSON.parse(jsonMatch[0]) as {
      frames?: Array<{ title?: string; reason?: string; nodeIds?: string[] }>;
      links?: Array<{
        fromId?: string;
        toId?: string;
        label?: string;
        reason?: string;
      }>;
    };

    const tones: CanvasCardTone[] = ['lilac', 'sage', 'sky', 'butter', 'coral'];
    const aiFrames: FrameClusterSuggestion[] = [];
    for (const f of parsed.frames ?? []) {
      const validNodes = (f.nodeIds ?? [])
        .map((id) => nodeById.get(id))
        .filter((n): n is CanvasNodeRecord => Boolean(n));
      if (validNodes.length < 2 || !f.title?.trim()) continue;
      aiFrames.push({
        id: createId('sug_frame'),
        kind: 'frame',
        title: f.title.trim().slice(0, 16),
        reason:
          f.reason?.trim() ||
          `AI 建议将这 ${validNodes.length} 张关联卡片归入同一主题区域画框`,
        tone: tones[aiFrames.length % tones.length],
        nodeIds: validNodes.map((n) => n.id),
        bounds: computeFrameBounds(validNodes),
      });
    }

    const existingPairs = new Set(
      input.edges
        .filter((e) => !e.deletedAt)
        .map((e) => [e.fromNodeId, e.toNodeId].sort().join('::')),
    );
    const aiLinks: LinkSuggestion[] = [];
    for (const l of parsed.links ?? []) {
      if (!l.fromId || !l.toId || l.fromId === l.toId) continue;
      const fromN = nodeById.get(l.fromId);
      const toN = nodeById.get(l.toId);
      if (!fromN || !toN) continue;
      const pairKey = [fromN.id, toN.id].sort().join('::');
      if (existingPairs.has(pairKey)) continue;
      existingPairs.add(pairKey);

      const bA = getNodeBookId(fromN, puzzleMap);
      const bB = getNodeBookId(toN, puzzleMap);
      aiLinks.push({
        id: createId('sug_edge'),
        kind: 'edge',
        fromNodeId: fromN.id,
        toNodeId: toN.id,
        fromTitle: getNodeLabel(fromN, puzzleMap, bookMap, tileMap),
        toTitle: getNodeLabel(toN, puzzleMap, bookMap, tileMap),
        label: (l.label || '跨书关联').trim().slice(0, 8),
        reason: l.reason?.trim() || 'AI 发现这两张卡片存在深层思想联系',
        isCrossBook: Boolean(bA && bB && bA !== bB),
      });
    }

    return {
      usedAI: true,
      frames: aiFrames.length > 0 ? aiFrames : local.frames,
      links: aiLinks.length > 0 ? aiLinks : local.links,
      assets: local.assets,
    };
  } catch {
    return { usedAI: false, ...local };
  }
}
