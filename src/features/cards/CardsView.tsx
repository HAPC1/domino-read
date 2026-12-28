import type { CSSProperties } from 'react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  BookOpenCheck,
  Bot,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Frame,
  GitBranch,
  Grid2x2,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  LayoutGrid,
  ListTree,
  Lock,
  MessageSquarePlus,
  Pencil,
  PenTool,
  Plus,
  Quote,
  Search,
  Sparkles,
  StickyNote,
  Tag,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import {
  clearAllCanvasStrokes,
  deletePuzzleAndUnlinkDomino,
  getAllActiveHighlights,
  saveDistilledUserMemories,
  saveSnapshotDetail,
  softDeleteCanvasEdge,
  softDeleteCanvasNode,
  softDeleteCanvasStroke,
  syncPuzzlesToGlobalCanvas,
  updatePuzzle,
  upsertCanvasEdge,
  upsertCanvasNode,
  upsertCanvasStroke,
} from '../../db/repository';
import {
  createAITurnId,
  distillUserPreferences,
  generateBookSummaryFromPuzzles,
  summarizeDailyThought,
} from '../../services/ai';
import type {
  AssetDropSuggestion,
  CanvasAdvisorResult,
  FrameClusterSuggestion,
  LinkSuggestion,
} from '../../services/canvasAdvisor';
import { findRelatedCrossBookPuzzles } from '../../services/rag';
import { playDominoClack, playPuzzleDropThud } from '../../services/sound';
import { recordDiagnostic } from '../../services/storageGuard';
import { useAppStore } from '../../store/useAppStore';
import type {
  BookRecord,
  CanvasEdgeRecord,
  CanvasNodeRecord,
  CanvasStrokeRecord,
  DailyThoughtSnapshot,
  DominoTile,
  HighlightColor,
  Puzzle,
  ReadingPlan,
  UserMemory,
} from '../../types/domino';
import { copyTextSafely } from '../../utils/clipboard';
import { createId, formatDateTime, formatRelativeTime, formatTimeOnly } from '../../utils/date';
import {
  allSnapshotsToMarkdown,
  downloadMarkdownFile,
  snapshotToMarkdown,
} from '../../utils/markdown';
import {
  downloadPosterDataUrl,
  exportBookEpiloguePoster,
  exportQuoteSharePoster,
} from '../../utils/poster';
import { getPuzzleArtifactStyle } from './canvasStyles';
import type { AssetPickerTab } from './CanvasOverlays';

const AssetLibraryModal = lazy(() =>
  import('./CanvasOverlays').then((m) => ({ default: m.AssetLibraryModal })),
);
const CanvasAdvisorDrawer = lazy(() =>
  import('./CanvasOverlays').then((m) => ({ default: m.CanvasAdvisorDrawer })),
);
import {
  cloneCanvasSnapshot,
  createHistoryStack,
  diffCanvasSnapshots,
  pushHistoryEntry,
  redoHistoryStack,
  undoHistoryStack,
  type CanvasSnapshot,
} from './canvasHistory';
import {
  InspirationCanvas,
  type CanvasLens,
  type InspirationCanvasHandle,
} from './InspirationCanvas';

const HL_BORDER_COLOR: Record<HighlightColor, string> = {
  amber: '#e6c982',
  sage: '#8fb89d',
  sky: '#8ab4d8',
  rose: '#dfa197',
};

export function CardsView() {
  const {
    aiConfig,
    darkMode,
    setActiveBookId,
    setContinuationQuote,
    setPendingReaderJump,
    setTab,
    showToast,
  } = useAppStore();
  const [viewMode, setViewMode] = useState<'daily' | 'puzzles' | 'memory'>('puzzles');
  const [minimalBrowse, setMinimalBrowse] = useState(true);

  // Daily snapshots state
  const [cards, setCards] = useState<DailyThoughtSnapshot[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<DailyThoughtSnapshot | null>(null);
  const [headline, setHeadline] = useState('');
  const [summary, setSummary] = useState('');
  const [reflection, setReflection] = useState('');
  const [digesting, setDigesting] = useState(false);

  // Puzzles, Domino Tiles & Global Meta-Component Canvas state
  const canvasRef = useRef<InspirationCanvasHandle | null>(null);
  const stickerInputRef = useRef<HTMLInputElement | null>(null);
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [dominoPlans, setDominoPlans] = useState<ReadingPlan[]>([]);
  const [dominoTiles, setDominoTiles] = useState<DominoTile[]>([]);
  const [canvasNodes, setCanvasNodes] = useState<CanvasNodeRecord[]>([]);
  const [canvasEdges, setCanvasEdges] = useState<CanvasEdgeRecord[]>([]);
  const [canvasStrokes, setCanvasStrokes] = useState<CanvasStrokeRecord[]>([]);
  const canvasStateRef = useRef<CanvasSnapshot>({ nodes: [], edges: [], strokes: [] });
  canvasStateRef.current = {
    nodes: canvasNodes,
    edges: canvasEdges,
    strokes: canvasStrokes,
  };
  const canvasHistoryRef = useRef(createHistoryStack<CanvasSnapshot>(40));
  const canvasPersistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueCanvasPersist = useCallback((task: () => Promise<void>) => {
    canvasPersistQueueRef.current = canvasPersistQueueRef.current
      .then(() => task())
      .catch(() => {
        // Keep queue alive if an individual write fails
      });
  }, []);
  const [canvasHistoryMeta, setCanvasHistoryMeta] = useState({
    canUndo: false,
    canRedo: false,
  });
  const [undoBannerText, setUndoBannerText] = useState<string | null>(null);
  const undoBannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (undoBannerTimerRef.current) {
        window.clearTimeout(undoBannerTimerRef.current);
        undoBannerTimerRef.current = null;
      }
    };
  }, []);
  const [canvasLens, setCanvasLens] = useState<CanvasLens>('collage');
  const [canvasEditMode, setCanvasEditMode] = useState(false);
  const [filterBookId, setFilterBookId] = useState<string>('all');
  const [filterTag, setFilterTag] = useState<string>('all');
  const [puzzleLayout, setPuzzleLayout] = useState<'canvas' | 'latest' | 'chapter' | 'topic'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'latest' : 'canvas',
  );
  const [activePopover, setActivePopover] = useState<'none' | 'add' | 'books' | 'tags' | 'search' | 'export'>('none');
  const [savingCard, setSavingCard] = useState(false);
  const selectedIdRef = useRef<string | null>(null);
  const filterBookIdRef = useRef<string>('all');
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetPickerTab, setAssetPickerTab] = useState<AssetPickerTab>('books');

  // Optional AI Collage & Theme Frame Advisor state
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorLoading, setAdvisorLoading] = useState(false);
  const [advisorResult, setAdvisorResult] = useState<CanvasAdvisorResult | null>(null);
  const [adoptedSuggestions, setAdoptedSuggestions] = useState<Set<string>>(new Set());
  const [dismissedSuggestions, setDismissedSuggestions] = useState<Set<string>>(new Set());

  const [showBookSummaryPanel, setShowBookSummaryPanel] = useState(false);
  const [compactDensity, setCompactDensity] = useState<boolean>(() => {
    try {
      return localStorage.getItem('domino_cards_density_v1') === 'compact';
    } catch {
      return false;
    }
  });
  const [selectedPuzzle, setSelectedPuzzle] = useState<Puzzle | null>(null);
  const [editingPuzzle, setEditingPuzzle] = useState(false);
  const [editPuzzleTitle, setEditPuzzleTitle] = useState('');
  const [editPuzzleSummary, setEditPuzzleSummary] = useState('');
  const [editPuzzleInsights, setEditPuzzleInsights] = useState('');
  const [editPuzzleTags, setEditPuzzleTags] = useState('');
  const [confirmDeletePuzzle, setConfirmDeletePuzzle] = useState(false);
  const [bookSummaryDraft, setBookSummaryDraft] = useState('');
  const [generatingBookSummary, setGeneratingBookSummary] = useState(false);

  // User Memory (User RAG) state
  const [memories, setMemories] = useState<UserMemory[]>([]);
  const [newMemCategory, setNewMemCategory] = useState<'preference' | 'insight' | 'topic'>('preference');
  const [newMemContent, setNewMemContent] = useState('');
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editingMemText, setEditingMemText] = useState('');
  const [distillingMemory, setDistillingMemory] = useState(false);

  const loadAll = useCallback(async () => {
    const [cardList, bookList, puzzleList, memList, planList, tileList, activeHighlights] =
      await Promise.all([
        db.dailyThoughtSnapshots.orderBy('dateKey').reverse().toArray(),
        db.books.toArray(),
        db.puzzles.orderBy('createdAt').reverse().toArray(),
        db.userMemories.orderBy('updatedAt').reverse().toArray(),
        db.readingPlans.toArray(),
        db.dominoTiles.toArray(),
        getAllActiveHighlights(),
      ]);
    const hlByDate = new Map<string, typeof activeHighlights>();
    for (const h of activeHighlights) {
      const arr = hlByDate.get(h.dateKey) ?? [];
      arr.push(h);
      hlByDate.set(h.dateKey, arr);
    }
    const activeCards = cardList
      .filter((c) => !c.deletedAt)
      .map((c) => ({
        ...c,
        highlights: hlByDate.get(c.dateKey) ?? [],
      }));
    setCards(activeCards);
    const activeBooks = bookList.filter((b) => !b.deletedAt);
    const activePuzzles = puzzleList.filter((p) => !p.deletedAt);
    setBooks(activeBooks);
    setPuzzles(activePuzzles);
    setMemories(memList);
    const activePlans = planList.filter((p) => !p.deletedAt);
    const activePlanIds = new Set(activePlans.map((p) => p.id));
    setDominoPlans(activePlans);
    setDominoTiles(tileList.filter((t) => activePlanIds.has(t.planId)));

    const syncedCanvas = await syncPuzzlesToGlobalCanvas(activePuzzles);
    canvasStateRef.current = {
      nodes: syncedCanvas.nodes,
      edges: syncedCanvas.edges,
      strokes: syncedCanvas.strokes,
    };
    setCanvasNodes(syncedCanvas.nodes);
    setCanvasEdges(syncedCanvas.edges);
    setCanvasStrokes(syncedCanvas.strokes);
  }, []);

  const syncHistoryMeta = useCallback(() => {
    setCanvasHistoryMeta({
      canUndo: canvasHistoryRef.current.past.length > 0,
      canRedo: canvasHistoryRef.current.future.length > 0,
    });
  }, []);

  const showUndoBanner = useCallback((text: string) => {
    setUndoBannerText(text);
    if (undoBannerTimerRef.current) {
      window.clearTimeout(undoBannerTimerRef.current);
    }
    undoBannerTimerRef.current = window.setTimeout(() => {
      setUndoBannerText(null);
      undoBannerTimerRef.current = null;
    }, 5500);
  }, []);

  const recordCanvasHistory = useCallback(
    (label: string, coalesceKey?: string) => {
      canvasHistoryRef.current = pushHistoryEntry(
        canvasHistoryRef.current,
        cloneCanvasSnapshot(canvasStateRef.current),
        label,
        { coalesceKey },
      );
      syncHistoryMeta();
    },
    [syncHistoryMeta],
  );

  const persistCanvasDiff = useCallback(
    async (fromSnap: CanvasSnapshot, toSnap: CanvasSnapshot) => {
      const diff = diffCanvasSnapshots(fromSnap, toSnap);
      const now = Date.now();
      await db.transaction(
        'rw',
        [db.canvasNodes, db.canvasEdges, db.canvasStrokes],
        async () => {
          for (const n of diff.nodesToUpsert) {
            await db.canvasNodes.put({ ...n, deletedAt: null, updatedAt: now });
          }
          for (const id of diff.nodeIdsToDelete) {
            await db.canvasNodes.update(id, { deletedAt: now, updatedAt: now });
          }
          for (const e of diff.edgesToUpsert) {
            await db.canvasEdges.put({ ...e, deletedAt: null, updatedAt: now });
          }
          for (const id of diff.edgeIdsToDelete) {
            await db.canvasEdges.update(id, { deletedAt: now, updatedAt: now });
          }
          for (const s of diff.strokesToUpsert) {
            await db.canvasStrokes.put({ ...s, deletedAt: null, updatedAt: now });
          }
          for (const id of diff.strokeIdsToDelete) {
            await db.canvasStrokes.update(id, { deletedAt: now, updatedAt: now });
          }
        },
      );
    },
    [],
  );

  const handleUndoCanvas = useCallback(() => {
    const current = cloneCanvasSnapshot(canvasStateRef.current);
    const { nextStack, restored } = undoHistoryStack(canvasHistoryRef.current, current);
    if (!restored) return;
    canvasHistoryRef.current = nextStack;
    syncHistoryMeta();
    setUndoBannerText(null);
    canvasStateRef.current = restored.snapshot;
    setCanvasNodes(restored.snapshot.nodes);
    setCanvasEdges(restored.snapshot.edges);
    setCanvasStrokes(restored.snapshot.strokes);
    enqueueCanvasPersist(() => persistCanvasDiff(current, restored.snapshot));
    showToast(`已撤销：${restored.label}`);
  }, [enqueueCanvasPersist, persistCanvasDiff, showToast, syncHistoryMeta]);

  const handleRedoCanvas = useCallback(() => {
    const current = cloneCanvasSnapshot(canvasStateRef.current);
    const { nextStack, restored } = redoHistoryStack(canvasHistoryRef.current, current);
    if (!restored) return;
    canvasHistoryRef.current = nextStack;
    syncHistoryMeta();
    setUndoBannerText(null);
    canvasStateRef.current = restored.snapshot;
    setCanvasNodes(restored.snapshot.nodes);
    setCanvasEdges(restored.snapshot.edges);
    setCanvasStrokes(restored.snapshot.strokes);
    enqueueCanvasPersist(() => persistCanvasDiff(current, restored.snapshot));
    showToast(`已重做：${restored.label}`);
  }, [enqueueCanvasPersist, persistCanvasDiff, showToast, syncHistoryMeta]);

  // Global Canvas Meta-Component CRUD Handlers (synchronous ref + serialized Dexie queue + Undo stack)
  const handleUpsertCanvasNode = useCallback(
    (node: CanvasNodeRecord) => {
      const prevNodes = canvasStateRef.current.nodes;
      const idx = prevNodes.findIndex((n) => n.id === node.id);
      const exists = idx >= 0;
      recordCanvasHistory(
        exists ? '修改卡片' : '新增卡片',
        exists ? `node:${node.id}` : undefined,
      );
      const nextNodes = exists
        ? prevNodes.map((n, i) => (i === idx ? node : n))
        : [...prevNodes, node];
      canvasStateRef.current = { ...canvasStateRef.current, nodes: nextNodes };
      setCanvasNodes(nextNodes);
      enqueueCanvasPersist(() => upsertCanvasNode(node));
    },
    [enqueueCanvasPersist, recordCanvasHistory],
  );

  const handleBatchMoveCanvasNodes = useCallback(
    (updates: Array<{ id: string; x: number; y: number }>) => {
      if (updates.length === 0) return;
      recordCanvasHistory(updates.length > 1 ? '移动画框与卡片' : '移动卡片');
      const map = new Map(updates.map((u) => [u.id, u]));
      const now = Date.now();
      const movedNodes: CanvasNodeRecord[] = [];
      const nextNodes = canvasStateRef.current.nodes.map((n) => {
        const u = map.get(n.id);
        if (!u) return n;
        const next = { ...n, x: u.x, y: u.y, updatedAt: now };
        movedNodes.push(next);
        return next;
      });
      canvasStateRef.current = { ...canvasStateRef.current, nodes: nextNodes };
      setCanvasNodes(nextNodes);
      if (movedNodes.length > 0) {
        enqueueCanvasPersist(async () => {
          await db.canvasNodes.bulkPut(movedNodes);
        });
      }
    },
    [enqueueCanvasPersist, recordCanvasHistory],
  );

  const handleDeleteCanvasNode = useCallback(
    (nodeId: string) => {
      recordCanvasHistory('移除画布卡片');
      const nextNodes = canvasStateRef.current.nodes.filter((n) => n.id !== nodeId);
      const nextEdges = canvasStateRef.current.edges.filter(
        (e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId,
      );
      canvasStateRef.current = {
        ...canvasStateRef.current,
        nodes: nextNodes,
        edges: nextEdges,
      };
      setCanvasNodes(nextNodes);
      setCanvasEdges(nextEdges);
      enqueueCanvasPersist(() => softDeleteCanvasNode(nodeId));
      showUndoBanner('已从画幕移除该元组件');
    },
    [enqueueCanvasPersist, recordCanvasHistory, showUndoBanner],
  );

  const handleUpsertCanvasEdge = useCallback(
    (edge: CanvasEdgeRecord) => {
      const prevEdges = canvasStateRef.current.edges;
      const idx = prevEdges.findIndex((e) => e.id === edge.id);
      const exists = idx >= 0;
      recordCanvasHistory(
        exists ? '编辑思路连线' : '新建思路连线',
        exists ? `edge:${edge.id}` : undefined,
      );
      const nextEdges = exists
        ? prevEdges.map((e, i) => (i === idx ? edge : e))
        : [...prevEdges, edge];
      canvasStateRef.current = { ...canvasStateRef.current, edges: nextEdges };
      setCanvasEdges(nextEdges);
      enqueueCanvasPersist(() => upsertCanvasEdge(edge));
    },
    [enqueueCanvasPersist, recordCanvasHistory],
  );

  const handleDeleteCanvasEdge = useCallback(
    (edgeId: string) => {
      recordCanvasHistory('删除思路连线');
      const nextEdges = canvasStateRef.current.edges.filter((e) => e.id !== edgeId);
      canvasStateRef.current = { ...canvasStateRef.current, edges: nextEdges };
      setCanvasEdges(nextEdges);
      enqueueCanvasPersist(() => softDeleteCanvasEdge(edgeId));
      showUndoBanner('已删除思路连线');
    },
    [enqueueCanvasPersist, recordCanvasHistory, showUndoBanner],
  );

  const handleUpsertCanvasStroke = useCallback(
    (stroke: CanvasStrokeRecord) => {
      const prevStrokes = canvasStateRef.current.strokes;
      const idx = prevStrokes.findIndex((s) => s.id === stroke.id);
      const exists = idx >= 0;
      recordCanvasHistory(exists ? '调整手绘笔迹' : '手绘批注');
      const nextStrokes = exists
        ? prevStrokes.map((s, i) => (i === idx ? stroke : s))
        : [...prevStrokes, stroke];
      canvasStateRef.current = { ...canvasStateRef.current, strokes: nextStrokes };
      setCanvasStrokes(nextStrokes);
      enqueueCanvasPersist(() => upsertCanvasStroke(stroke));
    },
    [enqueueCanvasPersist, recordCanvasHistory],
  );

  const handleDeleteCanvasStroke = useCallback(
    (strokeId: string) => {
      recordCanvasHistory('擦除手绘笔迹');
      const nextStrokes = canvasStateRef.current.strokes.filter((s) => s.id !== strokeId);
      canvasStateRef.current = { ...canvasStateRef.current, strokes: nextStrokes };
      setCanvasStrokes(nextStrokes);
      enqueueCanvasPersist(() => softDeleteCanvasStroke(strokeId));
    },
    [enqueueCanvasPersist, recordCanvasHistory],
  );

  const handleClearAllCanvasStrokes = useCallback(() => {
    if (canvasStateRef.current.strokes.length === 0) return;
    recordCanvasHistory('清空全部手写批注');
    canvasStateRef.current = { ...canvasStateRef.current, strokes: [] };
    setCanvasStrokes([]);
    enqueueCanvasPersist(() => clearAllCanvasStrokes());
    showUndoBanner('已清空画幕手写批注');
  }, [enqueueCanvasPersist, recordCanvasHistory, showUndoBanner]);

  const handleDropMetaAsset = useCallback(
    (payload: Partial<CanvasNodeRecord>, toastText: string) => {
      const center = canvasRef.current?.getViewportCenterWorld() ?? { x: 0, y: 0 };
      const now = Date.now();
      const maxZ = canvasNodes.reduce((mx, n) => Math.max(mx, n.zIndex || 12), 12);
      const jitterX = Math.round((Math.random() - 0.5) * 60);
      const jitterY = Math.round((Math.random() - 0.5) * 50);
      const width = payload.width ?? 260;
      const newNode: CanvasNodeRecord = {
        id: createId('cnode'),
        type: payload.type ?? 'note',
        x: Math.round(center.x - width / 2 + jitterX),
        y: Math.round(center.y - 95 + jitterY),
        width,
        height: payload.height,
        rotation: 0,
        zIndex: payload.type === 'frame' ? 1 : maxZ + 1,
        puzzleId: payload.puzzleId,
        bookId: payload.bookId,
        bookTitle: payload.bookTitle,
        tileId: payload.tileId,
        planId: payload.planId,
        title: payload.title,
        content: payload.content,
        caption: payload.caption,
        chatTurns: payload.chatTurns,
        imageDataUrl: payload.imageDataUrl,
        stickerFrame: payload.stickerFrame,
        tone: payload.tone ?? 'cream',
        fontStyle: payload.fontStyle,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      handleUpsertCanvasNode(newNode);
      setCanvasEditMode(true);
      playPuzzleDropThud(2);
      showToast(toastText);
      window.setTimeout(() => {
        canvasRef.current?.focusNode(newNode.id);
      }, 60);
    },
    [canvasNodes, handleUpsertCanvasNode, showToast],
  );

  const handleUpdatePuzzleInline = useCallback(
    (
      puzzleId: string,
      updates: { topicTitle: string; aiSummary: string; tags: string[] },
    ) => {
      setPuzzles((prev) =>
        prev.map((p) => (p.id === puzzleId ? { ...p, ...updates } : p)),
      );
      const target = puzzles.find((p) => p.id === puzzleId);
      if (target) {
        void updatePuzzle(puzzleId, {
          topicTitle: updates.topicTitle,
          aiSummary: updates.aiSummary,
          insights: target.insights,
          tags: updates.tags,
        });
      }
    },
    [puzzles],
  );

  const runCanvasAdvisor = useCallback(async () => {
    setAdvisorLoading(true);
    try {
      const { generateCanvasCollageSuggestions } = await import(
        '../../services/canvasAdvisor'
      );
      const res = await generateCanvasCollageSuggestions({
        aiConfig,
        nodes: canvasNodes,
        edges: canvasEdges,
        puzzles,
        books,
        tiles: dominoTiles,
        plans: dominoPlans,
        snapshots: cards,
      });
      setAdvisorResult(res);
      setAdoptedSuggestions(new Set());
      setDismissedSuggestions(new Set());
    } catch {
      showToast('生成画幕建议失败，请稍后重试');
    } finally {
      setAdvisorLoading(false);
    }
  }, [aiConfig, canvasNodes, canvasEdges, puzzles, books, dominoTiles, dominoPlans, cards, showToast]);

  const handleToggleAdvisor = useCallback(() => {
    setAdvisorOpen((prev) => {
      const next = !prev;
      if (next) {
        void runCanvasAdvisor();
      }
      return next;
    });
  }, [runCanvasAdvisor]);

  const handleAdoptFrameSuggestion = useCallback(
    (s: FrameClusterSuggestion) => {
      const now = Date.now();
      const frameNode: CanvasNodeRecord = {
        id: createId('cnode'),
        type: 'frame',
        x: s.bounds.x,
        y: s.bounds.y,
        width: s.bounds.width,
        height: s.bounds.height,
        zIndex: 1,
        title: s.title,
        tone: s.tone,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      handleUpsertCanvasNode(frameNode);
      setAdoptedSuggestions((prev) => new Set(prev).add(s.id));
      playDominoClack(3);
      showToast(`已生成主题画框「${s.title}」（未打乱现有贴纸）`);
    },
    [handleUpsertCanvasNode, showToast],
  );

  const handleAdoptLinkSuggestion = useCallback(
    (s: LinkSuggestion) => {
      const now = Date.now();
      const edge: CanvasEdgeRecord = {
        id: createId('cedge'),
        fromNodeId: s.fromNodeId,
        toNodeId: s.toNodeId,
        label: s.label,
        style: s.isCrossBook ? 'dashed' : 'solid',
        color: s.isCrossBook ? 'lilac' : 'sage',
        directed: true,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      handleUpsertCanvasEdge(edge);
      setAdoptedSuggestions((prev) => new Set(prev).add(s.id));
      playDominoClack(5);
      showToast(`已建立连线「${s.label}」（切至「思路」模式即可查看）`);
    },
    [handleUpsertCanvasEdge, showToast],
  );

  const handleAdoptAssetSuggestion = useCallback(
    (s: AssetDropSuggestion) => {
      handleDropMetaAsset(s.payload, `已将「${s.title}」放入画幕`);
      setAdoptedSuggestions((prev) => new Set(prev).add(s.id));
    },
    [handleDropMetaAsset],
  );

  const handleOpenBookFromCanvas = useCallback(
    (bookId: string) => {
      setActiveBookId(bookId);
      setTab('reader');
    },
    [setActiveBookId, setTab],
  );

  const handleContinueChatFromCanvas = useCallback(
    (node: CanvasNodeRecord) => {
      const snippet =
        node.chatTurns
          ?.slice(-2)
          .map((t) => `${t.role === 'user' ? '问' : '答'}：${t.content.slice(0, 120)}`)
          .join('\n') || node.title || '';
      if (node.bookId && books.some((b) => b.id === node.bookId)) {
        setActiveBookId(node.bookId);
        setContinuationQuote(snippet);
        setTab('reader');
      } else {
        setContinuationQuote(snippet);
        setTab('paper_ai');
      }
      showToast('已载入该对话上下文，可继续深度探讨');
    },
    [books, setActiveBookId, setContinuationQuote, setTab, showToast],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (filterBookId === 'all') {
      setBookSummaryDraft('');
      setPuzzleLayout((prev) => (prev === 'chapter' ? 'latest' : prev));
    } else {
      const b = books.find((item) => item.id === filterBookId);
      setBookSummaryDraft(b?.bookSummary ?? '');
    }
    setFilterTag('all');
  }, [filterBookId, books]);

  function openPuzzleDetail(puzzle: Puzzle) {
    setSelectedPuzzle(puzzle);
    setEditingPuzzle(false);
    setConfirmDeletePuzzle(false);
    setEditPuzzleTitle(puzzle.topicTitle);
    setEditPuzzleSummary(puzzle.aiSummary);
    setEditPuzzleInsights(puzzle.insights.join('\n'));
    setEditPuzzleTags(puzzle.tags.join(', '));
  }

  async function handleSavePuzzleEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPuzzle) return;
    const parsedInsights = editPuzzleInsights
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedTags = editPuzzleTags
      .split(/[,，、\s]+/)
      .map((t) => t.trim().replace(/^#+/, ''))
      .filter(Boolean);

    const updated = await updatePuzzle(selectedPuzzle.id, {
      topicTitle: editPuzzleTitle,
      aiSummary: editPuzzleSummary,
      insights: parsedInsights,
      tags: parsedTags,
    });
    if (updated) {
      setSelectedPuzzle(updated);
      setEditingPuzzle(false);
      await loadAll();
      showToast('思考拼图已更新并同步检索索引');
    }
  }

  async function handleDeletePuzzle() {
    if (!selectedPuzzle) return;
    await deletePuzzleAndUnlinkDomino(selectedPuzzle.id);
    // Reset canvas undo stack so Ctrl+Z cannot resurrect a card pointing to the deleted puzzle
    canvasHistoryRef.current = createHistoryStack<CanvasSnapshot>(40);
    syncHistoryMeta();
    setUndoBannerText(null);
    setSelectedPuzzle(null);
    setEditingPuzzle(false);
    setConfirmDeletePuzzle(false);
    await loadAll();
    showToast('已移入回收站，随时可在设置里恢复');
  }

  function handleJumpToSource(
    bookId: string,
    chapterIndex: number,
    paragraphIndex: number,
    quote?: string,
  ) {
    const exists = books.some((b) => b.id === bookId);
    if (!exists) {
      showToast('该书暂不在本地书架中（可能为实体书记录或已移除）');
      return;
    }
    setActiveBookId(bookId);
    setPendingReaderJump({
      bookId,
      chapterIndex: Math.max(0, chapterIndex),
      paragraphIndex: Math.max(0, paragraphIndex),
      quote,
    });
    setSelectedPuzzle(null);
    setTab('reader');
  }

  function openDetail(card: DailyThoughtSnapshot) {
    setSelected(card);
    setHeadline(card.headline);
    setSummary(card.aiSummary);
    setReflection(card.userReflection);
  }

  selectedIdRef.current = selected?.id ?? null;
  filterBookIdRef.current = filterBookId;

  async function handleDigest() {
    if (!selected || selected.sealed) return;
    const targetCardId = selected.id;
    const snapWords = selected.readingWords;
    const snapHighlights = selected.highlights;
    const snapChat = selected.aiChatSnapshot;
    setDigesting(true);
    try {
      const res = await summarizeDailyThought(
        aiConfig,
        snapHighlights.map((h) => h.text),
        snapChat,
        createAITurnId('digest'),
      );
      if (selectedIdRef.current !== targetCardId) return;
      if (res) {
        setHeadline(res.headline);
        setSummary(res.summary);
      } else {
        setHeadline(
          snapHighlights[0]?.text.slice(0, 18) || '今日精读与对话复盘',
        );
        setSummary(
          `• 今日累计阅读 ${snapWords} 字，记录 ${snapHighlights.length} 条摘录\n• 与 AI 完成 ${Math.floor(snapChat.length / 2)} 轮深度对话`,
        );
      }
      showToast('提炼完成，微调后点「保存并封存」就行');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提炼失败');
    } finally {
      setDigesting(false);
    }
  }

  async function handleSave() {
    if (!selected || savingCard) return;
    if (selected.sealed) {
      showToast('这张卡片已经封存啦，标题、摘要和感想已锁定');
      return;
    }
    setSavingCard(true);
    const snapCopy = selected;
    const savedHeadline = headline.trim() || `${selected.dateKey} 思考卡片`;
    try {
      await saveSnapshotDetail(selected.id, {
        headline: savedHeadline,
        aiSummary: summary,
        userReflection: reflection,
        sealed: true,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败');
      setSavingCard(false);
      return;
    }
    setSelected(null);
    await loadAll();
    setSavingCard(false);
    showToast('今日思考卡片已封存');

    // Async User RAG preference distillation on daily settlement (with single turn_id)
    void distillUserPreferences(
      aiConfig,
      savedHeadline,
      snapCopy.highlights.map((h) => h.text),
      snapCopy.aiChatSnapshot,
      createAITurnId('seal'),
    )
      .then(async (items) => {
        if (items.length > 0) {
          await saveDistilledUserMemories(items);
          await loadAll();
        }
      })
      .catch(() => {});
  }

  async function handleAddMemory(e: React.FormEvent) {
    e.preventDefault();
    const content = newMemContent.trim();
    if (!content) return;
    const now = Date.now();
    await db.userMemories.add({
      id: createId('mem'),
      category: newMemCategory,
      content,
      sourcePuzzleIds: [],
      createdAt: now,
      updatedAt: now,
    });
    setNewMemContent('');
    await loadAll();
    showToast('已添加到个人画像记忆');
  }

  async function handleSaveMemoryEdit(id: string) {
    const content = editingMemText.trim();
    if (!content) return;
    await db.userMemories.update(id, { content, updatedAt: Date.now() });
    setEditingMemId(null);
    setEditingMemText('');
    await loadAll();
    showToast('已更新画像记忆');
  }

  async function handleDeleteMemory(id: string) {
    await db.userMemories.delete(id);
    await loadAll();
    showToast('已移除该条记忆');
  }

  async function handleDistillMemoriesNow() {
    const latestCard = cards[0];
    if (!latestCard) {
      showToast('暂无可提炼的阅读记录');
      return;
    }
    setDistillingMemory(true);
    try {
      const items = await distillUserPreferences(
        aiConfig,
        latestCard.headline,
        latestCard.highlights.map((h) => h.text),
        latestCard.aiChatSnapshot,
      );
      if (items.length > 0) {
        await saveDistilledUserMemories(items);
        await loadAll();
        showToast(`已提炼 ${items.length} 条个人画像`);
      } else {
        showToast('近期记录较少，可手动添加偏好');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提炼失败');
    } finally {
      setDistillingMemory(false);
    }
  }

  async function handleGenerateBookSummary() {
    if (filterBookId === 'all') return;
    const targetBookId = filterBookId;
    const book = books.find((b) => b.id === targetBookId);
    if (!book) return;
    const bookPuzzles = puzzles.filter((p) => p.bookId === book.id);
    setGeneratingBookSummary(true);
    try {
      const res = await generateBookSummaryFromPuzzles(
        aiConfig,
        book.title,
        bookPuzzles,
      );
      if (filterBookIdRef.current !== targetBookId) return;
      setBookSummaryDraft(res);
      showToast('已聚类生成书末大总结，可编辑后保存');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '生成失败');
    } finally {
      setGeneratingBookSummary(false);
    }
  }

  async function handleSaveBookSummary() {
    if (filterBookId === 'all') return;
    await db.books.update(filterBookId, {
      bookSummary: bookSummaryDraft,
      updatedAt: Date.now(),
    });
    await loadAll();
    showToast('书末总结已保存至本地书库');
  }

  const filteredCards = cards.filter((c) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    const hay = [
      c.dateKey,
      c.headline,
      c.aiSummary,
      c.userReflection,
      ...c.highlights.map((h) => h.text),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  const bookScopedPuzzles = useMemo(
    () =>
      filterBookId === 'all'
        ? puzzles
        : puzzles.filter((p) => p.bookId === filterBookId),
    [puzzles, filterBookId],
  );

  const tagStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of bookScopedPuzzles) {
      for (const t of p.tags) {
        const clean = t.trim();
        if (!clean) continue;
        counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [bookScopedPuzzles]);

  const filteredPuzzles = useMemo(() => {
    return bookScopedPuzzles.filter((p) => {
      if (filterTag !== 'all' && !p.tags.includes(filterTag)) return false;
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return [
        p.topicTitle,
        p.bookTitle,
        p.aiSummary,
        p.userAnchorQuote,
        ...p.insights,
        ...p.tags,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [bookScopedPuzzles, filterTag, query]);

  const chapterGroupedPuzzles = useMemo(() => {
    if (filterBookId === 'all') return [];
    const activeBook = books.find((b) => b.id === filterBookId);
    const groups = new Map<number, Puzzle[]>();
    for (const p of filteredPuzzles) {
      const chIdx = Math.max(0, p.chapterIndex ?? 0);
      const list = groups.get(chIdx) ?? [];
      list.push(p);
      groups.set(chIdx, list);
    }
    return Array.from(groups.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([chapterIndex, items]) => ({
        chapterIndex,
        chapterTitle:
          activeBook?.chapters[chapterIndex]?.title ||
          items[0]?.citations[0]?.chapterTitle ||
          `第 ${chapterIndex + 1} 章`,
        items: items.sort((a, b) => a.createdAt - b.createdAt),
      }));
  }, [filteredPuzzles, filterBookId, books]);

  const topicGroupedPuzzles = useMemo(() => {
    const groups = new Map<string, { items: Puzzle[]; bookIds: Set<string> }>();
    for (const p of filteredPuzzles) {
      const tags = p.tags.length > 0 ? p.tags : ['未分类灵感'];
      for (const tag of tags) {
        const entry = groups.get(tag) ?? { items: [], bookIds: new Set<string>() };
        entry.items.push(p);
        entry.bookIds.add(p.bookId);
        groups.set(tag, entry);
      }
    }
    return Array.from(groups.entries())
      .map(([tag, data]) => ({
        tag,
        items: data.items,
        bookCount: data.bookIds.size,
      }))
      .sort((a, b) => {
        if (a.tag === '未分类灵感') return 1;
        if (b.tag === '未分类灵感') return -1;
        if (b.bookCount !== a.bookCount) return b.bookCount - a.bookCount;
        return b.items.length - a.items.length;
      });
  }, [filteredPuzzles]);

  const relatedPuzzles = useMemo(() => {
    if (!selectedPuzzle) return [];
    return findRelatedCrossBookPuzzles(selectedPuzzle, puzzles, 3);
  }, [selectedPuzzle, puzzles]);

  function handleSpotlightMove(e: React.PointerEvent<HTMLElement>) {
    if (e.pointerType === 'touch') return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`);
    el.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`);
  }

  const isCanvasActive =
    viewMode === 'puzzles' && puzzleLayout === 'canvas' && !showBookSummaryPanel;
  const handleEnterCanvasEditMode = useCallback(() => setCanvasEditMode(true), []);

  return (
    <section
      className={`relative w-full h-dvh overflow-hidden ${compactDensity ? 'cards-compact' : ''}`}
    >
      {/* Subtle Ambient Morandi Light Field (only mounted in list views, pure gradient without blur-3xl) */}
      {!isCanvasActive && (
        <div
          className="pointer-events-none fixed -top-20 left-1/2 -translate-x-1/2 w-[620px] h-[320px] rounded-full opacity-80 -z-10"
          style={{
            background:
              viewMode === 'puzzles'
                ? 'radial-gradient(circle, var(--tint-lilac-soft) 0%, var(--tint-butter-soft) 48%, transparent 74%)'
                : 'radial-gradient(circle, var(--tint-butter-soft) 0%, var(--tint-matcha-soft) 48%, transparent 74%)',
          }}
        />
      )}

      {/* Hidden Multi-Image Picker for Local Image Stickers (IndexedDB Canvas-compressed) */}
      <input
        ref={stickerInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            void canvasRef.current?.importStickerFiles(files);
          }
          e.target.value = '';
        }}
      />

      {/* Edge-to-Edge Global Infinite Meta-Component Canvas (Default Flagship Workspace) */}
      {viewMode === 'puzzles' && puzzleLayout === 'canvas' && !showBookSummaryPanel ? (
        <InspirationCanvas
          ref={canvasRef}
          nodes={canvasNodes}
          edges={canvasEdges}
          strokes={canvasStrokes}
          puzzles={puzzles}
          books={books}
          tiles={dominoTiles}
          plans={dominoPlans}
          darkMode={darkMode}
          lens={canvasLens}
          editMode={canvasEditMode}
          filterBookId={filterBookId}
          filterTag={filterTag}
          searchQuery={query}
          onUpsertNode={handleUpsertCanvasNode}
          onBatchMoveNodes={handleBatchMoveCanvasNodes}
          onDeleteNode={handleDeleteCanvasNode}
          onUpsertEdge={handleUpsertCanvasEdge}
          onDeleteEdge={handleDeleteCanvasEdge}
          onUpsertStroke={handleUpsertCanvasStroke}
          onDeleteStroke={handleDeleteCanvasStroke}
          onClearAllStrokes={handleClearAllCanvasStrokes}
          onUpdatePuzzleInline={handleUpdatePuzzleInline}
          onOpenPuzzleDetail={openPuzzleDetail}
          onOpenBook={handleOpenBookFromCanvas}
          onContinueChat={handleContinueChatFromCanvas}
          onEnterEditMode={handleEnterCanvasEditMode}
          canUndo={canvasHistoryMeta.canUndo}
          canRedo={canvasHistoryMeta.canRedo}
          onUndo={handleUndoCanvas}
          onRedo={handleRedoCanvas}
          onToast={showToast}
        />
      ) : (
      <div
        className="w-full h-dvh overflow-y-auto px-4 sm:px-8 lg:px-12 pb-52"
        style={{ paddingTop: 'max(var(--safe-top), 24px)' }}
      >
      {viewMode === 'daily' ? (
        <div
          className={
            filteredCards.length <= 4
              ? 'max-w-5xl mx-auto min-h-[calc(100dvh-200px)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 content-center'
              : 'columns-1 sm:columns-2 lg:columns-3 xl:columns-4 gap-4'
          }
        >
          {filteredCards.map((card, idx) => {
            const dotPalette = [
              'var(--tint-matcha)',
              'var(--tint-sky)',
              'var(--tint-butter)',
              'var(--tint-lilac)',
              'var(--tint-coral)',
            ];
            const dotColor = dotPalette[idx % dotPalette.length];
            const firstQuote = card.highlights[0]?.text;

            return (
              <button
                key={card.id}
                type="button"
                onClick={() => openDetail(card)}
                onPointerMove={handleSpotlightMove}
                className="panel spotlight-card spring-enter break-inside-avoid mb-4 w-full rounded-[24px] p-5 sm:p-6 text-left space-y-3"
                style={{ '--stagger': `${Math.min(idx * 32, 320)}ms` } as CSSProperties}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: dotColor }}
                  />
                  {!minimalBrowse && (
                    <span
                      className="text-[11px] font-mono tabular-nums"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {card.dateKey}
                    </span>
                  )}
                </div>

                <h3 className="text-[15px] font-semibold tracking-tight leading-snug">
                  {card.headline || '未命名思考卡片'}
                </h3>

                <p
                  className="text-xs leading-relaxed"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {firstQuote ||
                    card.aiSummary ||
                    card.userReflection ||
                    '点击展开当日摘录与 AI 对话快照'}
                </p>

                {!minimalBrowse && (
                  <div
                    className="flex items-center gap-3 text-[11px] font-mono tabular-nums pt-2.5 border-t"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                  >
                    <span>{card.readingWords} 字</span>
                    <span>摘录 {card.highlights.length}</span>
                    <span>对话 {Math.floor(card.aiChatSnapshot.length / 2)} 轮</span>
                    <span className="ml-auto">{formatRelativeTime(card.updatedAt)}</span>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      ) : viewMode === 'memory' ? (
        <div className="space-y-4 max-w-3xl mx-auto">
          <div className="panel rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold">AI 对我的阅读画像记忆</h3>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  每次提问时会自动保留核心偏好并按 BM25 相关性筛选，绝不污染书内事实检索。
                </p>
              </div>
              <button
                type="button"
                disabled={distillingMemory}
                onClick={() => void handleDistillMemoriesNow()}
                className="btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{distillingMemory ? '提炼中...' : '从近期思考提炼'}</span>
              </button>
            </div>

            <form onSubmit={handleAddMemory} className="flex flex-wrap sm:flex-nowrap gap-2 pt-1">
              <select
                value={newMemCategory}
                onChange={(e) =>
                  setNewMemCategory(
                    e.target.value as 'preference' | 'insight' | 'topic',
                  )
                }
                className="input-field px-3 py-2 rounded-xl text-xs"
              >
                <option value="preference">阅读偏好</option>
                <option value="insight">认知洞察</option>
                <option value="topic">关注主题</option>
              </select>
              <input
                value={newMemContent}
                onChange={(e) => setNewMemContent(e.target.value)}
                placeholder="例如：回答请多用反方视角，少用空泛总结..."
                className="input-field flex-1 min-w-[180px] px-3 py-2 rounded-xl text-xs"
              />
              <button
                type="submit"
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加</span>
              </button>
            </form>
          </div>

          {memories.length === 0 ? (
            <div className="panel rounded-2xl p-10 text-center space-y-2">
              <p className="text-sm font-medium">暂无个人画像记忆</p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                封存每日卡片或保存拼图时会自动提炼；你也可以在上方手动添加一条表达偏好。
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {memories
                .filter((m) =>
                  !query.trim()
                    ? true
                    : m.content.toLowerCase().includes(query.toLowerCase()),
                )
                .map((m) => {
                  const catLabel =
                    m.category === 'preference'
                      ? '偏好'
                      : m.category === 'insight'
                        ? '洞察'
                        : '主题';
                  const isEditing = editingMemId === m.id;
                  return (
                    <div
                      key={m.id}
                      className="panel rounded-2xl px-4 py-3.5 flex items-start justify-between gap-3"
                    >
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <span
                          className="inline-block text-[10px] px-2 py-0.5 rounded-full font-medium"
                          style={{
                            backgroundColor:
                              m.category === 'preference'
                                ? 'var(--accent-soft)'
                                : 'var(--sage-soft)',
                            color:
                              m.category === 'preference'
                                ? 'var(--accent)'
                                : 'var(--sage)',
                          }}
                        >
                          {catLabel}
                        </span>
                        {isEditing ? (
                          <div className="flex items-center gap-2">
                            <input
                              value={editingMemText}
                              onChange={(e) => setEditingMemText(e.target.value)}
                              className="input-field flex-1 px-2.5 py-1.5 rounded-lg text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveMemoryEdit(m.id)}
                              className="btn-primary p-1.5 rounded-lg"
                              title="保存"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingMemId(null)}
                              className="btn-ghost p-1.5 rounded-lg"
                              title="取消"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <p className="text-xs leading-relaxed">{m.content}</p>
                            <div
                              className="text-[10px] font-mono tabular-nums"
                              style={{ color: 'var(--text-muted)', opacity: 0.75 }}
                            >
                              更新于 {formatDateTime(m.updatedAt)}
                            </div>
                          </div>
                        )}
                      </div>
                      {!isEditing && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMemId(m.id);
                              setEditingMemText(m.content);
                            }}
                            className="p-1.5 rounded-lg text-xs hover:opacity-80"
                            style={{ color: 'var(--text-muted)' }}
                            title="编辑"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(m.id)}
                            className="p-1.5 rounded-lg text-xs hover:opacity-80"
                            style={{ color: '#d47a7a' }}
                            title="删除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* End-of-book Summary Panel (toggled via bottom console pill so gallery stays full-screen) */}
          {filterBookId !== 'all' && showBookSummaryPanel && (
            <div className="panel spring-enter rounded-[26px] p-5 max-w-3xl mx-auto space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BookOpenCheck className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  <h3 className="text-sm font-semibold">书末大总结（终章 · 可编辑）</h3>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={generatingBookSummary}
                    onClick={() => void handleGenerateBookSummary()}
                    className="btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      {generatingBookSummary ? '聚类生成中...' : 'AI 聚类生成'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveBookSummary()}
                    className="btn-ghost px-3 py-1.5 rounded-xl text-xs"
                  >
                    保存总结
                  </button>
                  {bookSummaryDraft.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        const b = books.find((item) => item.id === filterBookId);
                        downloadMarkdownFile(
                          `${b?.title || 'book'}-summary.md`,
                          bookSummaryDraft,
                        );
                        showToast('已导出书末总结 Markdown');
                      }}
                      className="btn-ghost p-1.5 rounded-xl text-xs"
                      title="导出书末总结 MD"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const b = books.find((item) => item.id === filterBookId);
                      if (!b) return;
                      const bookPuzzles = puzzles.filter((p) => p.bookId === b.id);
                      const tags = Array.from(
                        new Set(bookPuzzles.flatMap((p) => p.tags)),
                      );
                      const exported = exportBookEpiloguePoster({
                        title: b.title,
                        author: b.author,
                        totalChars: b.totalChars,
                        puzzleCount: bookPuzzles.length,
                        tags,
                        summary: bookSummaryDraft,
                      });
                      if (exported) {
                        downloadPosterDataUrl(exported.dataUrl, exported.filename);
                      }
                      showToast('已生成并下载书籍尾页插画海报 PNG');
                    }}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                    title="生成书籍尾页（终章）插画海报 PNG"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>尾页海报</span>
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                value={bookSummaryDraft}
                onChange={(e) => setBookSummaryDraft(e.target.value)}
                placeholder="点击「AI 聚类生成」，将本书所有思考拼图汇整为可编辑的书末大总结..."
                className="input-field w-full px-3 py-2.5 rounded-xl text-xs leading-relaxed"
              />
            </div>
          )}

          {/* Per-Book Highlights Aggregation & Export (shown with Book Summary panel) */}
          {filterBookId !== 'all' && showBookSummaryPanel && (() => {
            const bookHighlights = cards.flatMap((c) =>
              c.highlights
                .filter((h) => h.bookId === filterBookId)
                .map((h) => ({ ...h, dateKey: c.dateKey })),
            );
            const activeBook = books.find((b) => b.id === filterBookId);
            if (bookHighlights.length === 0) return null;
            return (
              <div className="panel rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    本书全部划线（{bookHighlights.length}）
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const md = [
                        `# 《${activeBook?.title || '书籍'}》全部划线与摘录`,
                        '',
                        ...bookHighlights.map(
                          (h) => `> ${h.text}\n> —— ${h.dateKey}\n`,
                        ),
                      ].join('\n');
                      downloadMarkdownFile(
                        `${activeBook?.title || 'book'}-highlights.md`,
                        md,
                      );
                      showToast(`已导出 ${bookHighlights.length} 条本书划线`);
                    }}
                    className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出划线 MD</span>
                  </button>
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {bookHighlights.map((h) => (
                    <div
                      key={h.id}
                      className="panel-subtle rounded-xl p-3 flex items-start justify-between gap-3 text-xs"
                      style={{
                        borderLeft: `3px solid ${HL_BORDER_COLOR[h.color || 'amber']}`,
                      }}
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <p className="leading-relaxed">{h.text}</p>
                        <span
                          className="text-[10px] font-mono tabular-nums"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {formatDateTime(h.createdAt) || h.dateKey}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          exportQuoteSharePoster({
                            quote: h.text,
                            bookTitle: activeBook?.title,
                            dateKey: h.dateKey,
                            note: h.note,
                          });
                          showToast('已生成并下载金句分享图 PNG');
                        }}
                        className="btn-ghost p-1.5 rounded-lg shrink-0"
                        title="生成金句分享图"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {filteredPuzzles.length === 0 ? (
            <div className="panel rounded-2xl p-10 text-center space-y-2">
              <p className="text-sm font-medium">暂无匹配的思考拼图</p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                在阅读器 AI 面板完成一轮讨论后，点击右上角「存为拼图」即可在此按书、按章节与主题聚类查看。
              </p>
              <button
                type="button"
                onClick={() => setTab('bookshelf')}
                className="btn-primary px-4 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 mt-1"
              >
                <span>去书廊开始阅读</span>
              </button>
            </div>
          ) : puzzleLayout === 'chapter' && filterBookId !== 'all' ? (
            <div className="space-y-5">
              {chapterGroupedPuzzles.map((group) => (
                <div key={group.chapterIndex} className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="text-[10px] font-mono px-2 py-0.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: 'var(--tint-sky-soft)',
                          color: 'var(--tint-sky-ink)',
                        }}
                      >
                        Ch.{group.chapterIndex + 1}
                      </span>
                      <h4 className="text-xs font-semibold truncate">
                        {group.chapterTitle}
                      </h4>
                    </div>
                    <span
                      className="text-[11px] font-mono shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {group.items.length} 块拼图
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {group.items.map((p, idx) => {
                      const dotPalette = [
                        'var(--tint-lilac)',
                        'var(--tint-sky)',
                        'var(--tint-matcha)',
                        'var(--tint-coral)',
                        'var(--tint-butter)',
                      ];
                      return (
                        <motion.button
                          key={`${filterBookId}-${filterTag}-${p.id}`}
                          type="button"
                          initial={{ y: -36, scale: 1.05, opacity: 0 }}
                          animate={{ y: 0, scale: 1, opacity: 1 }}
                          transition={{
                            type: 'spring',
                            stiffness: 420,
                            damping: 24,
                            mass: 1.15,
                            delay: Math.min(idx * 0.05, 0.35),
                          }}
                          whileTap={{ scale: 0.975, y: 1 }}
                          onClick={() => {
                            playPuzzleDropThud(idx);
                            openPuzzleDetail(p);
                          }}
                          onPointerMove={handleSpotlightMove}
                          className="panel spotlight-card w-full rounded-[22px] p-4 sm:p-5 text-left space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: dotPalette[idx % dotPalette.length] }}
                            />
                            <span
                              className="text-[10px] font-mono tabular-nums"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {formatDateTime(p.createdAt) || p.dateKey}
                            </span>
                          </div>
                          <h3 className="text-sm font-semibold tracking-tight leading-snug">
                            {p.topicTitle}
                          </h3>
                          <p
                            className="text-xs leading-relaxed line-clamp-3"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {p.aiSummary}
                          </p>
                          {p.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {p.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="text-[10px] px-2 py-0.5 rounded-full"
                                  style={{
                                    backgroundColor: 'var(--surface-2)',
                                    color: 'var(--text-muted)',
                                  }}
                                >
                                  #{tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </motion.button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : puzzleLayout === 'topic' ? (
            <div className="space-y-5">
              {topicGroupedPuzzles.map((group) => (
                <div key={group.tag} className="panel rounded-[24px] p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs font-semibold px-2.5 py-1 rounded-full"
                        style={{
                          backgroundColor:
                            group.bookCount > 1
                              ? 'var(--tint-lilac-soft)'
                              : 'var(--surface-2)',
                          color:
                            group.bookCount > 1
                              ? 'var(--tint-lilac-ink)'
                              : 'var(--text)',
                        }}
                      >
                        #{group.tag}
                      </span>
                      {group.bookCount > 1 && (
                        <span
                          className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                          style={{
                            backgroundColor: 'var(--tint-matcha-soft)',
                            color: 'var(--tint-matcha-ink)',
                          }}
                        >
                          横跨 {group.bookCount} 本书
                        </span>
                      )}
                    </div>
                    <span
                      className="text-[11px] font-mono tabular-nums"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {group.items.length} 块拼图
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {group.items.map((p, itemIdx) => (
                      <motion.button
                        key={`${group.tag}_${filterBookId}_${filterTag}_${p.id}`}
                        type="button"
                        initial={{ y: -32, scale: 1.045, opacity: 0 }}
                        animate={{ y: 0, scale: 1, opacity: 1 }}
                        transition={{
                          type: 'spring',
                          stiffness: 420,
                          damping: 25,
                          mass: 1.12,
                          delay: Math.min(itemIdx * 0.045, 0.32),
                        }}
                        whileTap={{ scale: 0.975, y: 1 }}
                        onClick={() => {
                          playPuzzleDropThud(itemIdx);
                          openPuzzleDetail(p);
                        }}
                        onPointerMove={handleSpotlightMove}
                        className="panel-subtle spotlight-card rounded-2xl p-3.5 text-left space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate font-medium" style={{ color: 'var(--text-muted)' }}>
                            《{p.bookTitle}》
                          </span>
                          <span
                            className="font-mono text-[10px] shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {p.dateKey}
                          </span>
                        </div>
                        <div className="text-xs font-semibold leading-snug">
                          {p.topicTitle}
                        </div>
                        <p
                          className="text-[11px] leading-relaxed line-clamp-2"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {p.aiSummary}
                        </p>
                      </motion.button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div
              className={
                filteredPuzzles.length <= 4
                  ? 'max-w-5xl mx-auto min-h-[calc(100dvh-220px)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 content-center'
                  : 'columns-1 sm:columns-2 lg:columns-3 xl:columns-4 gap-4'
              }
            >
              {filteredPuzzles.map((p, idx) => {
                const artifact = getPuzzleArtifactStyle(p, idx);
                const bg = darkMode ? artifact.bgDark : artifact.bgLight;
                const border = darkMode ? artifact.borderDark : artifact.borderLight;
                const ink = darkMode ? artifact.inkDark : artifact.inkLight;
                return (
                  <motion.button
                    key={`${filterBookId}-${filterTag}-${p.id}`}
                    type="button"
                    initial={{ y: -38, scale: 1.05, opacity: 0 }}
                    animate={{ y: 0, scale: 1, opacity: 1 }}
                    transition={{
                      type: 'spring',
                      stiffness: 420,
                      damping: 24,
                      mass: 1.15,
                      delay: Math.min(idx * 0.045, 0.35),
                    }}
                    whileTap={{ scale: 0.975, y: 1 }}
                    onClick={() => {
                      playPuzzleDropThud(idx);
                      openPuzzleDetail(p);
                    }}
                    onPointerMove={handleSpotlightMove}
                    className={`spotlight-card break-inside-avoid ${
                      filteredPuzzles.length <= 4 ? '' : 'mb-4'
                    } w-full rounded-[24px] border p-5 sm:p-6 text-left flex flex-col justify-between space-y-3`}
                    style={{
                      backgroundColor: bg,
                      borderColor: border,
                      color: ink,
                      boxShadow: darkMode
                        ? '0 12px 30px -12px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.06)'
                        : '0 10px 26px -12px rgba(24,24,27,0.09), inset 0 1px 0 rgba(255,255,255,0.85)',
                    }}
                  >
                    <div className="space-y-2.5">
                      {artifact.variant === 'specimen' && (
                        <div
                          className="w-10 h-1 rounded-full"
                          style={{ backgroundColor: artifact.accent }}
                        />
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium truncate opacity-70">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: artifact.accent }}
                          />
                          <span className="truncate">《{p.bookTitle}》</span>
                        </span>
                        {!minimalBrowse && (
                          <span className="text-[11px] font-mono tabular-nums shrink-0 opacity-60">
                            {formatDateTime(p.createdAt) || p.dateKey}
                          </span>
                        )}
                      </div>
                      <h3
                        className={`tracking-tight leading-snug ${
                          artifact.variant === 'editorial'
                            ? 'font-serif-reading text-[17px] font-semibold'
                            : 'text-[15px] font-semibold'
                        }`}
                      >
                        {p.topicTitle}
                      </h3>
                      <p className="text-xs leading-relaxed opacity-75">
                        {p.insights[0] || p.aiSummary}
                      </p>
                    </div>
                    {!minimalBrowse && p.tags.length > 0 && (
                      <div
                        className="flex flex-wrap gap-1 pt-2 border-t"
                        style={{ borderColor: border }}
                      >
                        {p.tags.map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] font-mono px-2 py-0.5 rounded-full"
                            style={{
                              backgroundColor: darkMode
                                ? 'rgba(255,255,255,0.08)'
                                : 'rgba(24,24,27,0.06)',
                            }}
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </motion.button>
                );
              })}
            </div>
          )}
        </div>
      )}
      </div>
      )}

      {/* Single Unified Bottom-Centered Gallery Console cleanly clearing Dynamic Island */}
      <div
        className="pointer-events-none fixed inset-x-0 z-20 flex flex-col items-center gap-2.5 px-2.5 sm:px-4"
        style={{ bottom: 'var(--dock-clearance)' }}
      >
        {/* Meta-Component Creator Popover (+ 元件) */}
        {viewMode === 'puzzles' && puzzleLayout === 'canvas' && activePopover === 'add' && (
          <div
            className="pointer-events-auto flex items-center gap-1 px-2.5 py-1.5 rounded-full border backdrop-blur-2xl max-w-full overflow-x-auto no-scrollbar shadow-lg"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow: 'var(--panel-shadow), var(--rim)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setCanvasLens('collage');
                setCanvasEditMode(true);
                canvasRef.current?.createNoteAtCenter();
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <StickyNote className="w-3.5 h-3.5" style={{ color: '#c09032' }} />
              <span>便签</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCanvasLens('collage');
                setCanvasEditMode(true);
                setActivePopover('none');
                stickerInputRef.current?.click();
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <ImagePlus className="w-3.5 h-3.5" style={{ color: '#e85d2a' }} />
              <span>贴纸图</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCanvasLens('collage');
                setCanvasEditMode(true);
                canvasRef.current?.createFrameAtCenter();
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <Frame className="w-3.5 h-3.5" style={{ color: '#826fb0' }} />
              <span>区域框</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCanvasLens('collage');
                setCanvasEditMode(true);
                canvasRef.current?.createQuoteAtCenter();
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <Quote className="w-3.5 h-3.5" style={{ color: '#548c6a' }} />
              <span>金句</span>
            </button>

            <span className="w-[1px] h-4 bg-[var(--border-strong)] mx-0.5 shrink-0" />

            <button
              type="button"
              onClick={() => {
                setAssetPickerTab('books');
                setAssetPickerOpen(true);
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <BookOpen className="w-3.5 h-3.5" style={{ color: '#c28a3d' }} />
              <span>书封锚点</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAssetPickerTab('chats');
                setAssetPickerOpen(true);
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <Bot className="w-3.5 h-3.5" style={{ color: '#4d82b0' }} />
              <span>AI 聊天</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAssetPickerTab('dominoes');
                setAssetPickerOpen(true);
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <Grid2x2 className="w-3.5 h-3.5" style={{ color: '#4f8c66' }} />
              <span>骨牌卡</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAssetPickerTab('puzzles');
                setAssetPickerOpen(true);
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" style={{ color: '#826fb0' }} />
              <span>拼图库</span>
            </button>
          </div>
        )}

        {/* Transient Popover (only shown when explicitly toggled: Search / Books / Tags) */}
        {activePopover === 'search' && (
          <div className="pointer-events-auto relative w-64 sm:w-80">
            <Search
              className="w-3.5 h-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索画幕卡片、思考或摘录..."
              autoFocus
              onBlur={() => {
                if (!query.trim()) setActivePopover('none');
              }}
              className="input-field pl-9 pr-4 py-2 rounded-full text-xs w-full backdrop-blur-2xl shadow-lg"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
                borderColor: 'var(--border-strong)',
              }}
            />
          </div>
        )}

        {viewMode === 'puzzles' && activePopover === 'books' && (
          <div
            className="pointer-events-auto flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border backdrop-blur-2xl max-w-full overflow-x-auto no-scrollbar shadow-lg"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 90%, transparent)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setFilterBookId('all');
                setShowBookSummaryPanel(false);
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition shrink-0"
              style={{
                backgroundColor: filterBookId === 'all' ? 'var(--text)' : 'transparent',
                color: filterBookId === 'all' ? 'var(--surface)' : 'var(--text-muted)',
              }}
            >
              全部书籍
            </button>
            {books.map((b) => {
              const active = filterBookId === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    setFilterBookId(b.id);
                    setActivePopover('none');
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition shrink-0 max-w-[160px] truncate"
                  style={{
                    backgroundColor: active ? 'var(--text)' : 'transparent',
                    color: active ? 'var(--surface)' : 'var(--text-muted)',
                  }}
                >
                  {b.title}
                </button>
              );
            })}
          </div>
        )}

        {viewMode === 'puzzles' && activePopover === 'tags' && tagStats.length > 0 && (
          <div
            className="pointer-events-auto flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border backdrop-blur-2xl max-w-full overflow-x-auto no-scrollbar shadow-lg"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 90%, transparent)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setFilterTag('all');
                setActivePopover('none');
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition shrink-0"
              style={{
                backgroundColor: filterTag === 'all' ? 'var(--text)' : 'transparent',
                color: filterTag === 'all' ? 'var(--surface)' : 'var(--text-muted)',
              }}
            >
              全部标签
            </button>
            {tagStats.map(([tag, count]) => {
              const active = filterTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    setFilterTag((prev) => (prev === tag ? 'all' : tag));
                    setActivePopover('none');
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition shrink-0"
                  style={{
                    backgroundColor: active ? 'var(--tint-lilac-soft)' : 'transparent',
                    color: active ? 'var(--tint-lilac-ink)' : 'var(--text-muted)',
                  }}
                >
                  #{tag}
                  <span className="ml-1 opacity-65 font-mono text-[10px]">{count}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Export Popover rendered outside overflow-x-auto console bar so it never clips on tablet/desktop */}
        {viewMode === 'puzzles' && puzzleLayout !== 'canvas' && activePopover === 'export' && (
          <div
            className="pointer-events-auto w-56 rounded-2xl border p-1.5 space-y-0.5 backdrop-blur-2xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 96%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow: 'var(--panel-shadow), var(--rim)',
            }}
          >
            <button
              type="button"
              disabled={!bookSummaryDraft.trim()}
              onClick={() => {
                const b = books.find((item) => item.id === filterBookId);
                if (!bookSummaryDraft.trim()) return;
                downloadMarkdownFile(
                  `${b?.title || 'book'}-summary.md`,
                  bookSummaryDraft,
                );
                showToast('已导出书末总结 Markdown');
                setActivePopover('none');
              }}
              className="w-full text-left px-2.5 py-2 rounded-xl text-[11.5px] hover:bg-[var(--surface-2)] disabled:opacity-40"
            >
              导出书末总结 Markdown
            </button>
            <button
              type="button"
              onClick={() => {
                const allHighlights = cards.flatMap((c) =>
                  c.highlights
                    .filter((h) => filterBookId === 'all' || h.bookId === filterBookId)
                    .map((h) => ({ ...h, dateKey: c.dateKey })),
                );
                if (allHighlights.length === 0) {
                  showToast('当前筛选下没有划线可导出');
                  return;
                }
                const activeBook = books.find((item) => item.id === filterBookId);
                const md = [
                  `# 《${activeBook?.title || '全部书籍'}》划线摘录`,
                  '',
                  ...allHighlights.map(
                    (h) => `> ${h.text}\n> —— ${h.dateKey}\n`,
                  ),
                ].join('\n');
                downloadMarkdownFile(
                  `${activeBook?.title || 'all-books'}-highlights.md`,
                  md,
                );
                showToast(`已导出 ${allHighlights.length} 条划线`);
                setActivePopover('none');
              }}
              className="w-full text-left px-2.5 py-2 rounded-xl text-[11.5px] hover:bg-[var(--surface-2)]"
            >
              导出划线 Markdown
            </button>
            <button
              type="button"
              disabled={filterBookId === 'all'}
              onClick={() => {
                const b = books.find((item) => item.id === filterBookId);
                if (!b) return;
                const bookPuzzles = puzzles.filter((item) => item.bookId === b.id);
                const tags = Array.from(new Set(bookPuzzles.flatMap((item) => item.tags)));
                const exported = exportBookEpiloguePoster({
                  title: b.title,
                  author: b.author,
                  totalChars: b.totalChars,
                  puzzleCount: bookPuzzles.length,
                  tags,
                  summary: bookSummaryDraft,
                });
                if (exported) downloadPosterDataUrl(exported.dataUrl, exported.filename);
                showToast('已生成并下载书籍尾页插画海报 PNG');
                setActivePopover('none');
              }}
              className="w-full text-left px-2.5 py-2 rounded-xl text-[11.5px] hover:bg-[var(--surface-2)] disabled:opacity-40"
            >
              导出尾页海报 PNG（先选一本书）
            </button>
          </div>
        )}

        {/* Responsive Console Bar: 2 tidy wrapped rows on narrow phones (zero clipping), single fused pill on tablet/desktop */}
        <div
          className="pointer-events-auto flex flex-wrap sm:flex-nowrap items-center justify-center gap-1 px-2 py-1.5 rounded-[22px] sm:rounded-full border backdrop-blur-xl max-w-[96vw] sm:max-w-full sm:overflow-x-auto no-scrollbar"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--panel-shadow), var(--rim)',
          }}
        >
          <div className="flex items-center gap-3 px-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                playDominoClack(0);
                setViewMode('daily');
                setActivePopover('none');
                setAdvisorOpen(false);
              }}
              className="relative py-1 text-xs sm:text-sm tracking-tight transition-all duration-300"
              style={{
                color: viewMode === 'daily' ? 'var(--text)' : 'var(--text-muted)',
                fontWeight: viewMode === 'daily' ? 600 : 400,
                opacity: viewMode === 'daily' ? 1 : 0.65,
              }}
            >
              每日
              {viewMode === 'daily' && (
                <motion.span
                  layoutId="cards-gallery-indicator"
                  transition={{ type: 'spring', stiffness: 500, damping: 32 }}
                  className="absolute bottom-0 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--tint-matcha)' }}
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                playDominoClack(2);
                setViewMode('puzzles');
                setActivePopover('none');
              }}
              className="relative py-1 text-xs sm:text-sm tracking-tight transition-all duration-300"
              style={{
                color: viewMode === 'puzzles' ? 'var(--text)' : 'var(--text-muted)',
                fontWeight: viewMode === 'puzzles' ? 600 : 400,
                opacity: viewMode === 'puzzles' ? 1 : 0.65,
              }}
            >
              灵感
              <span className="text-[10px] font-mono ml-0.5 opacity-60">
                {canvasNodes.length || puzzles.length}
              </span>
              {viewMode === 'puzzles' && (
                <motion.span
                  layoutId="cards-gallery-indicator"
                  transition={{ type: 'spring', stiffness: 500, damping: 32 }}
                  className="absolute bottom-0 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--tint-lilac)' }}
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                playDominoClack(4);
                setViewMode('memory');
                setActivePopover('none');
                setAdvisorOpen(false);
              }}
              className="relative py-1 text-xs sm:text-sm tracking-tight transition-all duration-300"
              style={{
                color: viewMode === 'memory' ? 'var(--text)' : 'var(--text-muted)',
                fontWeight: viewMode === 'memory' ? 600 : 400,
                opacity: viewMode === 'memory' ? 1 : 0.65,
              }}
            >
              画像
              <span className="text-[10px] font-mono ml-0.5 opacity-60">{memories.length}</span>
              {viewMode === 'memory' && (
                <motion.span
                  layoutId="cards-gallery-indicator"
                  transition={{ type: 'spring', stiffness: 500, damping: 32 }}
                  className="absolute bottom-0 left-1/2 -translate-x-1/2 w-4 h-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--tint-sky)' }}
                />
              )}
            </button>
          </div>

          <span
            className="hidden sm:inline-block w-[1px] h-5 shrink-0 mx-0.5"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />

          {/* Canvas Studio Tools (3 Lenses + Add Meta-Component + Optional AI Advisor + Switch to List) */}
          {viewMode === 'puzzles' && puzzleLayout === 'canvas' && !showBookSummaryPanel ? (
            <>
              {/* 3-Lens Hardware Toggle: 画幕(拼贴) · 批注(手绘智能连线) · 思路(纯连线聚焦) */}
              <div
                className="inline-flex p-0.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    playDominoClack(1);
                    setCanvasLens('collage');
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] transition inline-flex items-center gap-1"
                  style={
                    canvasLens === 'collage'
                      ? { backgroundColor: 'var(--text)', color: 'var(--surface)', fontWeight: 600 }
                      : { color: 'var(--text-muted)' }
                  }
                  title="画幕模式：展示全部卡片、贴纸与手绘，默认隐藏连线"
                >
                  <span>拼贴</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playDominoClack(2);
                    setCanvasLens('annotate');
                    setCanvasEditMode(true);
                    setActivePopover('none');
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] transition inline-flex items-center gap-1"
                  style={
                    canvasLens === 'annotate'
                      ? { backgroundColor: 'var(--brand)', color: 'var(--brand-ink)', fontWeight: 600 }
                      : { color: 'var(--text-muted)' }
                  }
                  title="批注模式：手绘笔迹，连结两张内容卡自动识别转为思路连线"
                >
                  <PenTool className="w-3 h-3" />
                  <span>批注</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playDominoClack(3);
                    setCanvasLens('thinking');
                    setActivePopover('none');
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] transition inline-flex items-center gap-1"
                  style={
                    canvasLens === 'thinking'
                      ? { backgroundColor: 'var(--tint-lilac)', color: 'var(--brand-ink)', fontWeight: 600 }
                      : { color: 'var(--text-muted)' }
                  }
                  title="思路模式：隐去贴纸与装饰笔迹，纯净聚焦全部思路连线"
                >
                  <GitBranch className="w-3 h-3" />
                  <span>思路</span>
                  {canvasEdges.length > 0 && (
                    <span className="text-[9.5px] font-mono opacity-80">
                      {canvasEdges.length}
                    </span>
                  )}
                </button>
              </div>

              {/* Edit Mode vs Browse Mode Toggle */}
              <button
                type="button"
                onClick={() => {
                  playDominoClack(1);
                  setCanvasEditMode((prev) => {
                    const next = !prev;
                    if (!next && canvasLens === 'annotate') {
                      setCanvasLens('collage');
                    }
                    return next;
                  });
                }}
                className="h-8 px-2.5 rounded-full text-[11px] font-semibold whitespace-nowrap inline-flex items-center gap-1 transition active:scale-95 shrink-0"
                style={
                  canvasEditMode
                    ? { backgroundColor: 'var(--tint-matcha)', color: 'var(--brand-ink)' }
                    : { backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }
                }
                title={
                  canvasEditMode
                    ? '当前为编辑模式：可拖拽卡片、自由调整尺寸、固定卡片或连线；点击切回浏览模式'
                    : '当前为浏览模式：防误触拖拽；点击进入画布编辑模式'
                }
              >
                {canvasEditMode ? (
                  <>
                    <Pencil className="w-3 h-3" />
                    <span>编辑中</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3 h-3" />
                    <span>编辑</span>
                  </>
                )}
              </button>

              {/* + Add Meta-Component Button */}
              <button
                type="button"
                onClick={() =>
                  setActivePopover((p) => (p === 'add' ? 'none' : 'add'))
                }
                className="h-8 px-2.5 rounded-full text-[11px] font-semibold whitespace-nowrap inline-flex items-center gap-1 transition active:scale-95 shrink-0"
                style={{
                  backgroundColor:
                    activePopover === 'add' ? 'var(--text)' : 'var(--surface-2)',
                  color: activePopover === 'add' ? 'var(--surface)' : 'var(--text)',
                }}
                title="向画幕添加元组件（便签/贴纸/画框/书封/AI聊天/骨牌卡）"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>元件</span>
              </button>

              {/* Optional AI Collage & Frame Clustering Advisor */}
              <button
                type="button"
                onClick={handleToggleAdvisor}
                className="h-8 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition active:scale-95 shrink-0"
                style={{
                  backgroundColor: advisorOpen
                    ? 'var(--tint-lilac-soft)'
                    : 'transparent',
                  color: advisorOpen ? 'var(--tint-lilac-ink)' : 'var(--text-muted)',
                }}
                title="可选 AI 拼贴与主题画框聚类建议"
              >
                <Sparkles className="w-3.5 h-3.5" style={{ color: '#e85d2a' }} />
                <span className="hidden sm:inline">建议</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setActivePopover((p) => (p === 'books' ? 'none' : 'books'))
                }
                className="h-8 px-2 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition shrink-0 max-w-[96px]"
                style={{
                  backgroundColor:
                    activePopover === 'books' || filterBookId !== 'all'
                      ? 'var(--surface-2)'
                      : 'transparent',
                  color: 'var(--text-muted)',
                }}
                title="按书籍高亮筛选"
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" />
                {filterBookId !== 'all' && (
                  <span className="truncate">
                    {books.find((b) => b.id === filterBookId)?.title}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setPuzzleLayout('latest');
                  setActivePopover('none');
                  setAdvisorOpen(false);
                }}
                className="h-8 px-2.5 rounded-full text-[11px] font-medium hover:bg-[var(--surface-2)] inline-flex items-center gap-1 transition shrink-0"
                style={{ color: 'var(--text-muted)' }}
                title="切至藏品清单 / 按章复盘 / 书末总结"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">清单</span>
              </button>
            </>
          ) : viewMode === 'puzzles' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowBookSummaryPanel(false);
                  setPuzzleLayout('canvas');
                  setActivePopover('none');
                }}
                className="h-8 px-2.5 rounded-full text-[11px] font-semibold whitespace-nowrap inline-flex items-center gap-1 transition shrink-0"
                style={{ backgroundColor: 'var(--text)', color: 'var(--surface)' }}
                title="返回无限全局画幕"
              >
                <Frame className="w-3 h-3" />
                <span>回画布</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setActivePopover((p) => (p === 'books' ? 'none' : 'books'))
                }
                className="h-8 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition shrink-0 max-w-[110px]"
                style={{
                  backgroundColor:
                    activePopover === 'books' || filterBookId !== 'all'
                      ? 'var(--surface-2)'
                      : 'transparent',
                  color: 'var(--text)',
                }}
                title="按书籍筛选拼图"
              >
                <BookOpen className="w-3 h-3 shrink-0" />
                <span className="truncate">
                  {filterBookId === 'all'
                    ? '书目'
                    : books.find((b) => b.id === filterBookId)?.title || '书目'}
                </span>
              </button>

              {tagStats.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setActivePopover((p) => (p === 'tags' ? 'none' : 'tags'))
                  }
                  className="h-8 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition shrink-0"
                  style={{
                    backgroundColor:
                      activePopover === 'tags' || filterTag !== 'all'
                        ? 'var(--tint-lilac-soft)'
                        : 'transparent',
                    color:
                      activePopover === 'tags' || filterTag !== 'all'
                        ? 'var(--tint-lilac-ink)'
                        : 'var(--text-muted)',
                  }}
                  title="按主题标签筛选"
                >
                  <Tag className="w-3 h-3" />
                  <span>{filterTag !== 'all' ? `#${filterTag}` : '标签'}</span>
                </button>
              )}

              {filterBookId !== 'all' && (
                <button
                  type="button"
                  onClick={() => setShowBookSummaryPanel((v) => !v)}
                  className="h-8 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition shrink-0"
                  style={{
                    backgroundColor: showBookSummaryPanel
                      ? 'var(--tint-matcha-soft)'
                      : 'transparent',
                    color: showBookSummaryPanel
                      ? 'var(--tint-matcha-ink)'
                      : 'var(--text-muted)',
                  }}
                  title="展开/收起本书终章大总结与划线"
                >
                  <BookOpenCheck className="w-3 h-3" />
                  <span>总结</span>
                </button>
              )}

              <div
                className="inline-flex p-0.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <button
                  type="button"
                  onClick={() => setPuzzleLayout('latest')}
                  className="px-2 py-1 rounded-full text-[11px] transition"
                  style={
                    puzzleLayout === 'latest'
                      ? { backgroundColor: 'var(--text)', color: 'var(--surface)', fontWeight: 600 }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  画廊
                </button>
                {filterBookId !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setPuzzleLayout('chapter')}
                    className="px-2 py-1 rounded-full text-[11px] transition inline-flex items-center gap-0.5"
                    style={
                      puzzleLayout === 'chapter'
                        ? { backgroundColor: 'var(--text)', color: 'var(--surface)', fontWeight: 600 }
                        : { color: 'var(--text-muted)' }
                    }
                  >
                    <ListTree className="w-3 h-3" />
                    <span>章</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPuzzleLayout('topic')}
                  className="px-2 py-1 rounded-full text-[11px] transition inline-flex items-center gap-0.5"
                  style={
                    puzzleLayout === 'topic'
                      ? { backgroundColor: 'var(--text)', color: 'var(--surface)', fontWeight: 600 }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  <Layers className="w-3 h-3" />
                  <span>主题</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setCompactDensity((prev) => {
                    const next = !prev;
                    try {
                      localStorage.setItem('domino_cards_density_v1', next ? 'compact' : 'cozy');
                    } catch (err) {
                      recordDiagnostic(
                        'warn',
                        'cards.storage',
                        `Failed to persist card density: ${err instanceof Error ? err.message : 'unknown'}`,
                      );
                    }
                    return next;
                  });
                }}
                className="px-2 py-1 rounded-full text-[11px] border shrink-0"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: compactDensity ? 'var(--accent-soft)' : 'transparent',
                  color: compactDensity ? 'var(--accent)' : 'var(--text-muted)',
                }}
                title="切换卡片密度（紧凑 / 宽松）"
              >
                {compactDensity ? '紧凑' : '宽松'}
              </button>

              <button
                type="button"
                onClick={() => setActivePopover((p) => (p === 'export' ? 'none' : 'export'))}
                className="px-2 py-1 rounded-full text-[11px] border inline-flex items-center gap-1 shrink-0"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: activePopover === 'export' ? 'var(--surface-2)' : 'transparent',
                  color: activePopover === 'export' ? 'var(--text)' : 'var(--text-muted)',
                }}
              >
                <Download className="w-3 h-3" />
                <span>导出</span>
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={() =>
              setActivePopover((p) => (p === 'search' ? 'none' : 'search'))
            }
            aria-label="搜索灵感"
            className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
            style={{
              backgroundColor:
                activePopover === 'search' || query.trim()
                  ? 'var(--surface-2)'
                  : 'transparent',
            }}
          >
            <Search className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
          </button>

          {(viewMode === 'daily' || (viewMode === 'puzzles' && puzzleLayout !== 'canvas')) && (
            <button
              type="button"
              onClick={() => setMinimalBrowse((v) => !v)}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center shrink-0 transition active:scale-95"
              title={minimalBrowse ? '切至详情模式' : '切至极简模式'}
            >
              {minimalBrowse ? (
                <Eye className="w-3.5 h-3.5" />
              ) : (
                <EyeOff className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {viewMode === 'daily' && !minimalBrowse && (
            <button
              type="button"
              onClick={() => {
                downloadMarkdownFile(
                  `domino-read-cards-${new Date().toISOString().slice(0, 10)}.md`,
                  allSnapshotsToMarkdown(filteredCards),
                );
                showToast(`已导出 ${filteredCards.length} 张卡片为 Markdown`);
              }}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center shrink-0 transition active:scale-95"
              title="导出全部卡片为 Markdown"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Meta-Component Asset Library Picker Modal (lazily mounted only when open — zero idle useMemo sorts) */}
      {assetPickerOpen && (
        <Suspense fallback={null}>
          <AssetLibraryModal
            open={assetPickerOpen}
            initialTab={assetPickerTab}
            books={books}
            puzzles={puzzles}
            tiles={dominoTiles}
            plans={dominoPlans}
            snapshots={cards}
            canvasNodes={canvasNodes}
            onClose={() => setAssetPickerOpen(false)}
            onDropAsset={handleDropMetaAsset}
            onFocusNode={(nodeId) => {
              setPuzzleLayout('canvas');
              window.setTimeout(() => canvasRef.current?.focusNode(nodeId), 60);
            }}
          />
        </Suspense>
      )}

      {/* Optional Opt-In AI Collage & Frame Clustering Advisor Drawer (lazily mounted only when open) */}
      {advisorOpen && viewMode === 'puzzles' && puzzleLayout === 'canvas' && (
        <Suspense fallback={null}>
          <CanvasAdvisorDrawer
            open={true}
            loading={advisorLoading}
            result={advisorResult}
            adoptedIds={adoptedSuggestions}
            dismissedIds={dismissedSuggestions}
            onClose={() => setAdvisorOpen(false)}
            onRefresh={() => void runCanvasAdvisor()}
            onAdoptFrame={handleAdoptFrameSuggestion}
            onAdoptLink={handleAdoptLinkSuggestion}
            onAdoptAsset={handleAdoptAssetSuggestion}
            onDismiss={(id) =>
              setDismissedSuggestions((prev) => new Set(prev).add(id))
            }
          />
        </Suspense>
      )}

      {/* Daily Snapshot Detail Modal */}
      {selected && (
        <div
          className="modal-backdrop-in fixed inset-0 z-[55] bg-black/35 backdrop-blur-md flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setSelected(null)}
        >
          <div
            className="modal-sheet-in panel w-full md:max-w-xl max-h-[88dvh] rounded-t-[28px] md:rounded-[28px] flex flex-col overflow-hidden"
            style={{ paddingBottom: 'var(--safe-bottom)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border)' }}
            >
              <div>
                <h3 className="text-sm font-semibold">
                  {selected.dateKey} 思考卡片
                </h3>
                <p
                  className="text-xs mt-0.5 font-mono"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {selected.readingWords} 字 · {selected.highlights.length} 摘录 ·{' '}
                  {Math.floor(selected.aiChatSnapshot.length / 2)} 轮对话
                  {selected.updatedAt ? ` · 更新于 ${formatDateTime(selected.updatedAt)}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="btn-ghost p-1.5 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {selected.sealed && (
                <div
                  className="rounded-2xl px-3.5 py-2.5 text-xs flex items-center gap-2 border"
                  style={{
                    backgroundColor: 'var(--tint-matcha-soft)',
                    borderColor: 'var(--border)',
                    color: 'var(--tint-matcha-ink)',
                  }}
                >
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>这张卡片已封存（标题、摘要和感想已锁定）；你仍然可以在书里继续新增划线。</span>
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  一句话核心标题
                </label>
                <input
                  value={headline}
                  disabled={Boolean(selected.sealed)}
                  onChange={(e) => setHeadline(e.target.value)}
                  className="input-field w-full px-3 py-2 rounded-xl text-sm disabled:opacity-70"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    className="text-xs font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    AI 思考摘要
                  </label>
                  {!selected.sealed && (
                    <button
                      type="button"
                      disabled={digesting}
                      onClick={() => void handleDigest()}
                      className="btn-brand px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>{digesting ? '提炼中...' : 'AI 提炼'}</span>
                    </button>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={summary}
                  disabled={Boolean(selected.sealed)}
                  onChange={(e) => setSummary(e.target.value)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs leading-relaxed disabled:opacity-70"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  个人复盘笔记
                </label>
                <textarea
                  rows={2}
                  value={reflection}
                  disabled={Boolean(selected.sealed)}
                  onChange={(e) => setReflection(e.target.value)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs leading-relaxed disabled:opacity-70"
                />
              </div>

              {selected.highlights.length > 0 && (
                <div className="space-y-2">
                  <h4
                    className="text-xs font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    当日摘录
                  </h4>
                  {selected.highlights.map((h) => (
                    <blockquote
                      key={h.id}
                      className="text-xs pl-3 py-2 rounded-r-xl leading-relaxed space-y-1"
                      style={{
                        borderLeft: `2px solid ${HL_BORDER_COLOR[h.color || 'amber']}`,
                        backgroundColor: 'var(--surface-2)',
                      }}
                    >
                      <p>{h.text}</p>
                      {h.createdAt > 0 && (
                        <div
                          className="text-[10px] font-mono tabular-nums"
                          style={{ color: 'var(--text-muted)', opacity: 0.75 }}
                        >
                          {formatTimeOnly(h.createdAt)}
                        </div>
                      )}
                    </blockquote>
                  ))}
                </div>
              )}

              {selected.aiChatSnapshot.length > 0 && (
                <div className="space-y-2">
                  <h4
                    className="text-xs font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    当日 AI 对话快照（只读）
                  </h4>
                  <div className="panel-subtle rounded-xl p-3.5 space-y-2.5 max-h-44 overflow-y-auto text-xs leading-relaxed">
                    {selected.aiChatSnapshot.map((t, i) => (
                      <div key={i}>
                        {t.timestamp > 0 && (
                          <span
                            className="text-[10px] font-mono tabular-nums mr-1.5"
                            style={{ color: 'var(--text-muted)', opacity: 0.7 }}
                          >
                            {formatTimeOnly(t.timestamp)}
                          </span>
                        )}
                        <span
                          className="font-semibold"
                          style={{ color: 'var(--accent)' }}
                        >
                          {t.role === 'user' ? '我：' : 'AI：'}
                        </span>
                        <span className="whitespace-pre-wrap">{t.content}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div
              className="px-5 py-3.5 border-t flex flex-wrap items-center justify-between gap-2"
              style={{
                borderColor: 'var(--border)',
                backgroundColor: 'var(--surface-2)',
              }}
            >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setContinuationQuote(
                      `回顾 ${selected.dateKey}「${headline}」：${summary || reflection}`,
                    );
                    setSelected(null);
                    setTab('reader');
                  }}
                  className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
                  style={{ backgroundColor: 'var(--surface)' }}
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  <span>续聊</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const md = snapshotToMarkdown({
                      ...selected,
                      headline: headline.trim() || selected.headline,
                      aiSummary: summary,
                      userReflection: reflection,
                    });
                    const copied = await copyTextSafely(md);
                    if (copied) {
                      showToast('已复制 Markdown 到剪贴板');
                    } else {
                      downloadMarkdownFile(`card-${selected.dateKey}.md`, md);
                      showToast('剪贴板受限，已改为直接下载单卡 Markdown');
                    }
                  }}
                  className="btn-ghost px-2.5 py-2 rounded-xl text-xs inline-flex items-center gap-1"
                  style={{ backgroundColor: 'var(--surface)' }}
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制 MD</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const md = snapshotToMarkdown({
                      ...selected,
                      headline: headline.trim() || selected.headline,
                      aiSummary: summary,
                      userReflection: reflection,
                    });
                    downloadMarkdownFile(`card-${selected.dateKey}.md`, md);
                    showToast(`已导出 ${selected.dateKey} Markdown`);
                  }}
                  className="btn-ghost p-2 rounded-xl text-xs"
                  style={{ backgroundColor: 'var(--surface)' }}
                  title="下载单卡 .md 文件"
                >
                  <FileText className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const quoteText =
                      selected.highlights[0]?.text ||
                      summary ||
                      headline ||
                      '今日阅读思考沉淀';
                    exportQuoteSharePoster({
                      quote: quoteText,
                      bookTitle: selected.highlights[0]?.bookTitle,
                      dateKey: selected.dateKey,
                      note: reflection || headline,
                    });
                    showToast('已生成并下载思考胶囊分享图 PNG');
                  }}
                  className="btn-ghost px-2.5 py-2 rounded-xl text-xs inline-flex items-center gap-1"
                  style={{ backgroundColor: 'var(--surface)' }}
                  title="保存分享图 PNG"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>分享图</span>
                </button>
              </div>
              {selected.sealed ? (
                <span
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1"
                  style={{
                    backgroundColor: 'var(--tint-matcha-soft)',
                    color: 'var(--tint-matcha-ink)',
                  }}
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>已封存</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  className="btn-brand px-4 py-2 rounded-xl text-xs font-semibold"
                >
                  保存并封存
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Puzzle Detail Modal (Editable, Citation Jump-to-Source & Cross-Book Collisions) */}
      {selectedPuzzle && (
        <div
          className="modal-backdrop-in fixed inset-0 z-[55] bg-black/45 backdrop-blur-md flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setSelectedPuzzle(null)}
        >
          <div
            key={selectedPuzzle.id}
            className="modal-sheet-in panel w-full md:max-w-xl max-h-[88dvh] rounded-t-[28px] md:rounded-[28px] flex flex-col overflow-hidden"
            style={{ paddingBottom: 'var(--safe-bottom)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">
                  {editingPuzzle ? '编辑思考拼图' : selectedPuzzle.topicTitle}
                </h3>
                <p
                  className="text-xs mt-0.5 truncate font-mono"
                  style={{ color: 'var(--text-muted)' }}
                >
                  《{selectedPuzzle.bookTitle}》 · {formatDateTime(selectedPuzzle.updatedAt || selectedPuzzle.createdAt) || selectedPuzzle.dateKey}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (!editingPuzzle) {
                      setEditPuzzleTitle(selectedPuzzle.topicTitle);
                      setEditPuzzleSummary(selectedPuzzle.aiSummary);
                      setEditPuzzleInsights(selectedPuzzle.insights.join('\n'));
                      setEditPuzzleTags(selectedPuzzle.tags.join(', '));
                    }
                    setEditingPuzzle((v) => !v);
                    setConfirmDeletePuzzle(false);
                  }}
                  className="btn-ghost p-1.5 rounded-lg"
                  title={editingPuzzle ? '取消编辑' : '编辑拼图'}
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPuzzle(null)}
                  className="btn-ghost p-1.5 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {editingPuzzle ? (
              <form
                onSubmit={handleSavePuzzleEdit}
                className="flex-1 overflow-y-auto p-5 space-y-3.5 text-xs"
              >
                <div className="space-y-1">
                  <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                    拼图标题
                  </label>
                  <input
                    value={editPuzzleTitle}
                    onChange={(e) => setEditPuzzleTitle(e.target.value)}
                    className="input-field w-full px-3 py-2 rounded-xl text-xs"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                    思考摘要
                  </label>
                  <textarea
                    rows={3}
                    value={editPuzzleSummary}
                    onChange={(e) => setEditPuzzleSummary(e.target.value)}
                    className="input-field w-full px-3 py-2 rounded-xl text-xs leading-relaxed"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                    关键洞察（每行一条）
                  </label>
                  <textarea
                    rows={3}
                    value={editPuzzleInsights}
                    onChange={(e) => setEditPuzzleInsights(e.target.value)}
                    placeholder="每行输入一条核心观点或思考收获..."
                    className="input-field w-full px-3 py-2 rounded-xl text-xs leading-relaxed"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                    主题标签（逗号或空格分隔）
                  </label>
                  <input
                    value={editPuzzleTags}
                    onChange={(e) => setEditPuzzleTags(e.target.value)}
                    placeholder="例如：认知偏差, 精读方法, 决策"
                    className="input-field w-full px-3 py-2 rounded-xl text-xs"
                  />
                </div>

                <div
                  className="pt-3 border-t flex items-center justify-between gap-2"
                  style={{ borderColor: 'var(--border)' }}
                >
                  {!confirmDeletePuzzle ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePuzzle(true)}
                      className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                      style={{ color: 'var(--tint-coral-ink)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>删除拼图</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleDeletePuzzle()}
                        className="px-3 py-1.5 rounded-xl text-xs font-medium text-white"
                        style={{ backgroundColor: 'var(--semantic-danger)' }}
                      >
                        确认移入回收站（1 块拼图，可恢复）
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePuzzle(false)}
                        className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
                      >
                        取消
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingPuzzle(false)}
                      className="btn-ghost px-3 py-1.5 rounded-xl text-xs"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="btn-primary px-4 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>保存修改</span>
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <>
                <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs leading-relaxed">
                  {selectedPuzzle.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedPuzzle.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            setFilterTag(tag);
                            setSelectedPuzzle(null);
                          }}
                          className="text-[11px] px-2.5 py-0.5 rounded-full transition hover:opacity-80"
                          style={{
                            backgroundColor: 'var(--tint-lilac-soft)',
                            color: 'var(--tint-lilac-ink)',
                          }}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                      拼图摘要
                    </div>
                    <p>{selectedPuzzle.aiSummary}</p>
                  </div>

                  {selectedPuzzle.insights.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                        关键洞察
                      </div>
                      <ul className="space-y-1 list-disc pl-4">
                        {selectedPuzzle.insights.map((ins, i) => (
                          <li key={i}>{ins}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Original Source Citations & One-Click Jump to ReaderView */}
                  {(selectedPuzzle.citations.length > 0 ||
                    books.some((b) => b.id === selectedPuzzle.bookId)) && (
                    <div className="space-y-2">
                      <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                        原文引用与溯源
                      </div>
                      {selectedPuzzle.citations.length > 0 ? (
                        <div className="space-y-2">
                          {selectedPuzzle.citations.map((c, idx) => (
                            <div
                              key={idx}
                              className="panel-subtle rounded-xl p-3 flex items-start justify-between gap-3"
                            >
                              <div className="space-y-1 min-w-0 flex-1">
                                <div
                                  className="text-[11px] font-medium flex items-center gap-1.5"
                                  style={{ color: 'var(--tint-sky-ink)' }}
                                >
                                  <BookOpen className="w-3 h-3 shrink-0" />
                                  <span className="truncate">
                                    {c.chapterTitle || `第 ${c.chapterIndex + 1} 章`}
                                  </span>
                                </div>
                                {c.quote && (
                                  <p
                                    className="text-[11px] leading-relaxed line-clamp-3"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    “{c.quote}”
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  handleJumpToSource(
                                    c.bookId || selectedPuzzle.bookId,
                                    c.chapterIndex,
                                    c.paragraphIndex,
                                    c.quote,
                                  )
                                }
                                className="btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] inline-flex items-center gap-1 shrink-0"
                                style={{ backgroundColor: 'var(--surface)' }}
                              >
                                <span>回跳原文</span>
                                <ArrowUpRight className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            handleJumpToSource(
                              selectedPuzzle.bookId,
                              selectedPuzzle.chapterIndex ?? 0,
                              0,
                            )
                          }
                          className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>
                            前往《{selectedPuzzle.bookTitle}》第{' '}
                            {(selectedPuzzle.chapterIndex ?? 0) + 1} 章原文
                          </span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}

                  {selectedPuzzle.rawChatTurns.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                        原始对话记录（防压缩丢失）
                      </div>
                      <div className="panel-subtle rounded-xl p-3.5 space-y-2 max-h-48 overflow-y-auto">
                        {selectedPuzzle.rawChatTurns.map((t, i) => (
                          <div key={i}>
                            {t.timestamp > 0 && (
                              <span
                                className="text-[10px] font-mono tabular-nums mr-1.5"
                                style={{ color: 'var(--text-muted)', opacity: 0.7 }}
                              >
                                {formatTimeOnly(t.timestamp)}
                              </span>
                            )}
                            <span
                              className="font-semibold"
                              style={{ color: 'var(--accent)' }}
                            >
                              {t.role === 'user' ? '我：' : 'AI：'}
                            </span>
                            <span className="whitespace-pre-wrap">{t.content}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Cross-book Related Puzzle Collisions (BM25 + Embedding) */}
                  {relatedPuzzles.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-muted)' }}>
                        <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--tint-lilac)' }} />
                        <span>跨书观点碰撞 · 相似思考推荐</span>
                      </div>
                      <div className="space-y-2">
                        {relatedPuzzles.map((match) => (
                          <button
                            key={match.puzzle.id}
                            type="button"
                            onClick={() => openPuzzleDetail(match.puzzle)}
                            className="w-full panel-subtle rounded-xl p-3 text-left space-y-1.5 hover:opacity-95 transition"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className="text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0"
                                  style={
                                    match.isCrossBook
                                      ? {
                                          backgroundColor: 'var(--tint-lilac-soft)',
                                          color: 'var(--tint-lilac-ink)',
                                        }
                                      : {
                                          backgroundColor: 'var(--tint-sky-soft)',
                                          color: 'var(--tint-sky-ink)',
                                        }
                                  }
                                >
                                  {match.isCrossBook ? '跨书碰撞' : '同书呼应'}
                                </span>
                                <span
                                  className="text-[11px] truncate"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  《{match.puzzle.bookTitle}》
                                </span>
                              </div>
                              <span
                                className="text-[10px] font-mono shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {match.puzzle.dateKey}
                              </span>
                            </div>
                            <div className="text-xs font-semibold">
                              {match.puzzle.topicTitle}
                            </div>
                            <p
                              className="text-[11px] line-clamp-2"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {match.puzzle.aiSummary}
                            </p>
                            {match.sharedTags.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {match.sharedTags.map((t) => (
                                  <span
                                    key={t}
                                    className="text-[10px] px-1.5 py-0.5 rounded-full"
                                    style={{
                                      backgroundColor: 'var(--surface)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    #{t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div
                  className="px-5 py-3 border-t flex items-center justify-between gap-2"
                  style={{
                    borderColor: 'var(--border)',
                    backgroundColor: 'var(--surface-2)',
                  }}
                >
                  {!confirmDeletePuzzle ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePuzzle(true)}
                      className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                      style={{ color: 'var(--tint-coral-ink)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>删除</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleDeletePuzzle()}
                        className="px-3 py-1.5 rounded-xl text-xs font-medium text-white"
                        style={{ backgroundColor: 'var(--semantic-danger)' }}
                      >
                        确认移入回收站（1 块拼图，可恢复）
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePuzzle(false)}
                        className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
                      >
                        取消
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditPuzzleTitle(selectedPuzzle.topicTitle);
                        setEditPuzzleSummary(selectedPuzzle.aiSummary);
                        setEditPuzzleInsights(selectedPuzzle.insights.join('\n'));
                        setEditPuzzleTags(selectedPuzzle.tags.join(', '));
                        setEditingPuzzle(true);
                      }}
                      className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                      style={{ backgroundColor: 'var(--surface)' }}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>编辑</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        exportQuoteSharePoster({
                          quote:
                            selectedPuzzle.insights[0] ||
                            selectedPuzzle.aiSummary ||
                            selectedPuzzle.topicTitle,
                          bookTitle: selectedPuzzle.bookTitle,
                          dateKey: selectedPuzzle.dateKey,
                          note: selectedPuzzle.topicTitle,
                        });
                        showToast('已生成并下载拼图金句分享图 PNG');
                      }}
                      className="btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1"
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>分享图</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {undoBannerText && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-full border backdrop-blur-2xl flex items-center gap-2.5 text-xs font-medium"
          style={{
            top: 'calc(max(var(--safe-top), 14px) + 46px)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--panel-shadow), var(--rim)',
          }}
        >
          <span>{undoBannerText}</span>
          <button
            type="button"
            onClick={handleUndoCanvas}
            className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 transition active:scale-95"
            style={{ backgroundColor: 'var(--brand)', color: 'var(--brand-ink)' }}
          >
            <Undo2 className="w-3 h-3" />
            <span>撤销</span>
          </button>
          <button
            type="button"
            onClick={() => setUndoBannerText(null)}
            className="p-0.5 rounded-full hover:bg-[var(--surface-2)] opacity-60 hover:opacity-100"
            aria-label="关闭撤回提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </section>
  );
}
