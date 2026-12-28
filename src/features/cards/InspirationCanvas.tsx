import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpToLine,
  BookOpen,
  Compass,
  Copy,
  Eraser,
  ExternalLink,
  HelpCircle,
  Highlighter,
  Link2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  MoreHorizontal,
  Pencil,
  PenTool,
  Pin,
  PinOff,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Smartphone,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useVirtualKeyboardOpen } from '../../hooks/useVirtualKeyboardOpen';
import { CanvasCoach } from '../../components/CanvasCoach';
import { playDominoClack, playPuzzleDropThud } from '../../services/sound';
import { useAppStore } from '../../store/useAppStore';
import type {
  BookRecord,
  CanvasEdgeColor,
  CanvasEdgeRecord,
  CanvasEdgeStyle,
  CanvasInkTool,
  CanvasNodeRecord,
  CanvasStrokePoint,
  CanvasStrokeRecord,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../../types/domino';
import { createId } from '../../utils/date';
import { compressStickerImage } from '../../utils/puzzle';
import {
  CanvasNodeCard,
  STICKER_FRAMES,
  TONE_KEYS,
  type PortSide,
  type ResizeAxis,
} from './CanvasNodeCard';
import {
  buildSmoothStrokePath,
  CARD_TONES,
  computeArrowHeadPath,
  computeSmartSnap,
  computeWorldViewport,
  EDGE_COLORS,
  EDGE_RELATION_PRESETS,
  estimateNodeSize,
  findNearestContentNodeAtPoint,
  getPortAnchor,
  hitTestStroke,
  INK_COLORS,
  isContentMetaNode,
  isNodeVisibleInViewport,
  isStrokeVisibleInViewport,
  type SmartAlignmentGuide,
} from './canvasStyles';

// Screen Orientation API 的 lock/unlock 在 Safari 上缺实现，TS 的 DOM 类型也没有
type LockableScreenOrientation = ScreenOrientation & {
  lock?: (orientation: 'landscape' | 'portrait') => Promise<void>;
  unlock?: () => void;
};

export type CanvasLens = 'collage' | 'annotate' | 'thinking';

export interface InspirationCanvasHandle {
  getViewportCenterWorld: () => { x: number; y: number };
  createNoteAtCenter: () => void;
  createQuoteAtCenter: () => void;
  createFrameAtCenter: () => void;
  importStickerFiles: (files: FileList | File[], dropWorld?: { x: number; y: number }) => Promise<void>;
  focusNode: (nodeId: string) => void;
  fitAll: () => void;
}

interface InspirationCanvasProps {
  nodes: CanvasNodeRecord[];
  edges: CanvasEdgeRecord[];
  strokes: CanvasStrokeRecord[];
  puzzles: Puzzle[];
  books: BookRecord[];
  tiles: DominoTile[];
  plans: ReadingPlan[];
  darkMode: boolean;
  lens: CanvasLens;
  editMode: boolean;
  filterBookId: string;
  filterTag: string;
  searchQuery: string;
  onUpsertNode: (node: CanvasNodeRecord) => void;
  onBatchMoveNodes: (updates: Array<{ id: string; x: number; y: number }>) => void;
  onDeleteNode: (nodeId: string) => void;
  onUpsertEdge: (edge: CanvasEdgeRecord) => void;
  onDeleteEdge: (edgeId: string) => void;
  onUpsertStroke: (stroke: CanvasStrokeRecord) => void;
  onDeleteStroke: (strokeId: string) => void;
  onClearAllStrokes: () => void;
  onUpdatePuzzleInline: (
    puzzleId: string,
    updates: { topicTitle: string; aiSummary: string; tags: string[] },
  ) => void;
  onOpenPuzzleDetail: (puzzle: Puzzle) => void;
  onOpenBook: (bookId: string) => void;
  onContinueChat: (node: CanvasNodeRecord) => void;
  onEnterEditMode?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onToast: (msg: string) => void;
}

interface SmartLinkCandidate {
  strokeId: string;
  fromNode: CanvasNodeRecord;
  toNode: CanvasNodeRecord;
  fromLabel: string;
  toLabel: string;
  midWorld: { x: number; y: number };
  directed: boolean;
  isCrossBook: boolean;
}

export const InspirationCanvas = forwardRef<
  InspirationCanvasHandle,
  InspirationCanvasProps
>(function InspirationCanvas(
  {
    nodes,
    edges,
    strokes,
    puzzles,
    books,
    tiles,
    plans,
    darkMode,
    lens,
    editMode,
    filterBookId,
    filterTag,
    searchQuery,
    onUpsertNode,
    onBatchMoveNodes,
    onDeleteNode,
    onUpsertEdge,
    onDeleteEdge,
    onUpsertStroke,
    onDeleteStroke,
    onClearAllStrokes,
    onUpdatePuzzleInline,
    onOpenPuzzleDetail,
    onOpenBook,
    onContinueChat,
    onEnterEditMode,
    canUndo = false,
    canRedo = false,
    onUndo,
    onRedo,
    onToast,
  },
  ref,
) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewSize, setViewSize] = useState({ w: 1200, h: 780 });

  // Phone-landscape canvas mode: rotate the whole stage 90° instead of relying on
  // screen.orientation.lock (iOS Safari rejects it). Pointer math is remapped below.
  const [landscape, setLandscape] = useState(false);
  const [windowSize, setWindowSize] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 390,
    h: typeof window !== 'undefined' ? window.innerHeight : 844,
  }));
  const [isPhonePortrait, setIsPhonePortrait] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      window.innerHeight > window.innerWidth,
  );
  const landscapeActive = landscape && isPhonePortrait;
  const landscapeRef = useRef(landscapeActive);
  landscapeRef.current = landscapeActive;
  const windowSizeRef = useRef(windowSize);
  windowSizeRef.current = windowSize;

  // Camera state: world (0,0) initially maps to viewport upper-center
  const [cam, setCam] = useState({ panX: 600, panY: 360, zoom: 1 });
  const camRef = useRef(cam);
  camRef.current = cam;
  const didAutoFitRef = useRef(false);

  // Selection & hover states
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [inlineEditingNodeId, setInlineEditingNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedStrokeId, setSelectedStrokeId] = useState<string | null>(null);
  const [showMoreEditTools, setShowMoreEditTools] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [pulseNodeId, setPulseNodeId] = useState<string | null>(null);
  const [isManipulating, setIsManipulating] = useState(false);
  const [smartGuides, setSmartGuides] = useState<SmartAlignmentGuide[]>([]);
  const keyboardOpen = useVirtualKeyboardOpen();

  // Annotation / Ink tool state
  const [inkMode, setInkMode] = useState<CanvasInkTool | 'eraser'>('pen');
  const [inkColor, setInkColor] = useState('#d64545');
  const [inkWidth, setInkWidth] = useState(3.5);
  const [activeDraftStroke, setActiveDraftStroke] = useState<{
    tool: CanvasInkTool;
    color: string;
    width: number;
    points: CanvasStrokePoint[];
  } | null>(null);
  const [smartLinkCandidate, setSmartLinkCandidate] =
    useState<SmartLinkCandidate | null>(null);

  // Portable node-linking state (drag wire OR tap-to-connect)
  const [linkingWire, setLinkingWire] = useState<{
    fromNodeId: string;
    startWorld: { x: number; y: number };
    cursorWorld: { x: number; y: number };
    hoverTargetId: string | null;
    isDrag: boolean;
  } | null>(null);

  // Local optimistic drag positions for 60fps smooth dragging without DB spam
  const [liveNodeOverrides, setLiveNodeOverrides] = useState<
    Record<string, { x?: number; y?: number; width?: number; height?: number; rotation?: number }>
  >({});
  const liveNodeOverridesRef = useRef(liveNodeOverrides);
  liveNodeOverridesRef.current = liveNodeOverrides;
  const [liveStrokeDelta, setLiveStrokeDelta] = useState<{
    id: string;
    dx: number;
    dy: number;
  } | null>(null);
  const liveStrokeDeltaRef = useRef(liveStrokeDelta);
  liveStrokeDeltaRef.current = liveStrokeDelta;

  useEffect(() => {
    if (!editMode) {
      setInlineEditingNodeId(null);
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
      setLinkingWire(null);
      setLiveNodeOverrides({});
    }
  }, [editMode]);

  useEffect(() => {
    if (!selectedNodeId) {
      setInlineEditingNodeId(null);
    } else if (inlineEditingNodeId && inlineEditingNodeId !== selectedNodeId) {
      setInlineEditingNodeId(null);
    }
  }, [selectedNodeId, inlineEditingNodeId]);

  // Maps for O(1) lookup
  const puzzleMap = useMemo(() => new Map(puzzles.map((p) => [p.id, p])), [puzzles]);
  const bookMap = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);
  const tileMap = useMemo(() => new Map(tiles.map((t) => [t.id, t])), [tiles]);
  const planMap = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);

  const effectiveNodes = useMemo(
    () =>
      nodes.map((n) => {
        const ov = liveNodeOverrides[n.id];
        return ov ? { ...n, ...ov } : n;
      }),
    [nodes, liveNodeOverrides],
  );
  const effectiveNodeMap = useMemo(
    () => new Map(effectiveNodes.map((n) => [n.id, n])),
    [effectiveNodes],
  );

  const getNodeDisplayName = useCallback(
    (n: CanvasNodeRecord) => {
      if (n.type === 'puzzle' && n.puzzleId) {
        return puzzleMap.get(n.puzzleId)?.topicTitle || n.title || '思考拼图';
      }
      if (n.type === 'book' && n.bookId) {
        return `《${bookMap.get(n.bookId)?.title || n.title || '书籍'}》`;
      }
      if (n.type === 'domino' && n.tileId) {
        const t = tileMap.get(n.tileId);
        return t ? `Day ${String(t.tileIndex + 1).padStart(2, '0')}` : '骨牌卡';
      }
      return n.title || n.content?.slice(0, 14) || '灵感卡片';
    },
    [puzzleMap, bookMap, tileMap],
  );

  const getNodeBookId = useCallback(
    (n: CanvasNodeRecord) => {
      if (n.type === 'puzzle' && n.puzzleId) {
        return puzzleMap.get(n.puzzleId)?.bookId;
      }
      return n.bookId;
    },
    [puzzleMap],
  );

  // Measure viewport
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.max(320, el.clientWidth);
      // 横屏模式下容器高度 = 竖屏宽度（约 390），不能按竖屏的 460 下限夹
      const h = Math.max(landscapeRef.current ? 260 : 460, el.clientHeight);
      setViewSize({ w, h });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track window size / phone-portrait for the canvas landscape mode
  useEffect(() => {
    const update = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setWindowSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      setIsPhonePortrait(w < 768 && h > w);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  // Never leave the browser orientation locked or dock hidden after leaving the canvas
  useEffect(() => {
    useAppStore.getState().setCanvasLandscape(landscapeActive);
    return () => {
      useAppStore.getState().setCanvasLandscape(false);
    };
  }, [landscapeActive]);

  useEffect(
    () => () => {
      try {
        (screen.orientation as LockableScreenOrientation | undefined)?.unlock?.();
      } catch {
        // iOS Safari may not implement it; the CSS rotation is the real mechanism
      }
    },
    [],
  );

  // Screen <-> canvas-local coordinates. In landscape the stage is rendered with
  // translate3d(viewportW, 0, 0) rotate(90deg), so local x = screen y and
  // local y = viewportW - screen x.
  const clientToLocal = useCallback((clientX: number, clientY: number) => {
    if (landscapeRef.current) {
      return { lx: clientY, ly: windowSizeRef.current.w - clientX };
    }
    const rect = viewportRef.current?.getBoundingClientRect();
    return { lx: clientX - (rect?.left ?? 0), ly: clientY - (rect?.top ?? 0) };
  }, []);

  const localToClient = useCallback((lx: number, ly: number) => {
    if (landscapeRef.current) {
      return { x: windowSizeRef.current.w - ly, y: lx };
    }
    const rect = viewportRef.current?.getBoundingClientRect();
    return { x: (rect?.left ?? 0) + lx, y: (rect?.top ?? 0) + ly };
  }, []);

  // Pointer deltas in a rotated stage: dx/屏幕 → dy/画布，dy/屏幕 → -dx/画布
  const toLocalDelta = useCallback(
    (dx: number, dy: number) => (landscapeRef.current ? { dx: dy, dy: -dx } : { dx, dy }),
    [],
  );

  const clientToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const { lx, ly } = clientToLocal(clientX, clientY);
      const { panX, panY, zoom } = camRef.current;
      return {
        x: (lx - panX) / zoom,
        y: (ly - panY) / zoom,
      };
    },
    [clientToLocal],
  );

  const fitAll = useCallback(() => {
    const targetNodes = effectiveNodes.filter(
      (n) => lens !== 'thinking' || n.type !== 'sticker',
    );
    const w = viewportRef.current?.clientWidth || viewSize.w;
    const h = viewportRef.current?.clientHeight || viewSize.h;
    const usableH = Math.max(260, h - 170);

    if (targetNodes.length === 0) {
      setCam({ panX: w / 2, panY: usableH / 2 + 24, zoom: 1 });
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of targetNodes) {
      const sz = estimateNodeSize(n);
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + sz.w);
      maxY = Math.max(maxY, n.y + sz.h);
    }

    const contentW = Math.max(260, maxX - minX + 120);
    const contentH = Math.max(220, maxY - minY + 120);
    const zoom = Math.min(1.08, Math.max(0.42, Math.min((w - 64) / contentW, usableH / contentH)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setCam({
      panX: w / 2 - cx * zoom,
      panY: usableH / 2 + 20 - cy * zoom,
      zoom,
    });
  }, [effectiveNodes, lens, viewSize.w, viewSize.h]);

  // Phone landscape: rotate the stage 90° and (best-effort) lock orientation.
  // iOS Safari rejects lock(); the CSS rotation is what actually makes it work.
  const toggleLandscape = useCallback(() => {
    const next = !landscape;
    try {
      const orientation = screen.orientation as LockableScreenOrientation | undefined;
      if (next) {
        void orientation?.lock?.('landscape')?.catch(() => {});
      } else {
        orientation?.unlock?.();
      }
    } catch {
      // ignore: lock is a progressive enhancement
    }
    setLandscape(next);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => fitAll());
    });
    onToast(next ? '已开启横屏大画布浏览' : '已退出横屏');
  }, [landscape, fitAll, onToast]);

  // Initial auto-fit once nodes load
  useEffect(() => {
    if (!didAutoFitRef.current && nodes.length > 0 && viewSize.w > 320) {
      didAutoFitRef.current = true;
      fitAll();
    } else if (!didAutoFitRef.current && nodes.length === 0 && viewSize.w > 320) {
      setCam({ panX: viewSize.w / 2, panY: (viewSize.h - 150) / 2, zoom: 1 });
    }
  }, [nodes.length, viewSize.w, viewSize.h, fitAll]);

  const getViewportCenterWorld = useCallback(() => {
    const w = viewportRef.current?.clientWidth || viewSize.w;
    const h = viewportRef.current?.clientHeight || viewSize.h;
    const { panX, panY, zoom } = camRef.current;
    return {
      x: Math.round((w / 2 - panX) / zoom),
      y: Math.round(((h - 150) / 2 - panY) / zoom),
    };
  }, [viewSize.w, viewSize.h]);

  const nextTopZ = useCallback(
    () => nodes.reduce((mx, n) => Math.max(mx, n.zIndex || 12), 12) + 1,
    [nodes],
  );

  const createNoteAt = useCallback(
    (worldX: number, worldY: number) => {
      const now = Date.now();
      const node: CanvasNodeRecord = {
        id: createId('cnode'),
        type: 'note',
        x: Math.round(worldX - 125),
        y: Math.round(worldY - 75),
        width: 250,
        rotation: 0,
        zIndex: nextTopZ(),
        title: '',
        content: '',
        tone: 'butter',
        fontStyle: 'sans',
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      onUpsertNode(node);
      setSelectedNodeId(node.id);
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
      playPuzzleDropThud(2);
    },
    [nextTopZ, onUpsertNode],
  );

  const createQuoteAtCenter = useCallback(() => {
    const c = getViewportCenterWorld();
    const now = Date.now();
    const node: CanvasNodeRecord = {
      id: createId('cnode'),
      type: 'quote',
      x: c.x - 135,
      y: c.y - 80,
      width: 270,
      rotation: 0,
      zIndex: nextTopZ(),
      title: '书海摘录',
      content: '双击填入你最触动的一句原文金句…',
      tone: 'cream',
      fontStyle: 'serif',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    onUpsertNode(node);
    setSelectedNodeId(node.id);
    playPuzzleDropThud(3);
  }, [getViewportCenterWorld, nextTopZ, onUpsertNode]);

  const createFrameAtCenter = useCallback(() => {
    const c = getViewportCenterWorld();
    const now = Date.now();
    const node: CanvasNodeRecord = {
      id: createId('cnode'),
      type: 'frame',
      x: c.x - 240,
      y: c.y - 165,
      width: 480,
      height: 330,
      zIndex: 1,
      title: '新建主题区域',
      tone: 'lilac',
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    onUpsertNode(node);
    setSelectedNodeId(node.id);
    playDominoClack(2);
  }, [getViewportCenterWorld, onUpsertNode]);

  const importStickerFiles = useCallback(
    async (files: FileList | File[], dropWorld?: { x: number; y: number }) => {
      const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
      if (list.length === 0) return;

      const base = dropWorld ?? getViewportCenterWorld();
      const baseZ = nextTopZ();

      for (let i = 0; i < list.length; i++) {
        try {
          const compressed = await compressStickerImage(list[i], 1024);
          const aspect = compressed.width / Math.max(1, compressed.height);
          const initW = Math.min(260, Math.max(150, Math.round(210 * Math.min(1.25, aspect))));
          const now = Date.now();
          const node: CanvasNodeRecord = {
            id: createId('cnode'),
            type: 'sticker',
            x: Math.round(base.x - initW / 2 + i * 36),
            y: Math.round(base.y - (initW / Math.max(0.5, aspect)) / 2 + i * 28),
            width: initW,
            rotation: ((i % 2 === 0 ? -1 : 1) * (2 + (i % 3) * 2)),
            zIndex: baseZ + i,
            imageDataUrl: compressed.dataUrl,
            stickerFrame: compressed.hasAlphaHint ? 'cutout' : 'polaroid',
            caption: '',
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          };
          onUpsertNode(node);
          setSelectedNodeId(node.id);
          playPuzzleDropThud(i);
        } catch (err) {
          onToast(err instanceof Error ? err.message : '导入贴纸失败');
        }
      }
      onToast(`已将 ${list.length} 张本地贴纸贴上画幕`);
    },
    [getViewportCenterWorld, nextTopZ, onUpsertNode, onToast],
  );

  const focusNode = useCallback(
    (nodeId: string) => {
      const target = effectiveNodeMap.get(nodeId);
      if (!target) return;
      const w = viewportRef.current?.clientWidth || viewSize.w;
      const h = viewportRef.current?.clientHeight || viewSize.h;
      const sz = estimateNodeSize(target);
      const nextZoom = Math.max(0.85, Math.min(1.15, camRef.current.zoom));
      setCam({
        panX: w / 2 - (target.x + sz.w / 2) * nextZoom,
        panY: (h - 150) / 2 - (target.y + sz.h / 2) * nextZoom,
        zoom: nextZoom,
      });
      setSelectedNodeId(nodeId);
      setPulseNodeId(nodeId);
      window.setTimeout(() => {
        setPulseNodeId((cur) => (cur === nodeId ? null : cur));
      }, 1800);
    },
    [effectiveNodeMap, viewSize.w, viewSize.h],
  );

  useImperativeHandle(
    ref,
    () => ({
      getViewportCenterWorld,
      createNoteAtCenter: () => {
        const c = getViewportCenterWorld();
        createNoteAt(c.x, c.y);
      },
      createQuoteAtCenter,
      createFrameAtCenter,
      importStickerFiles,
      focusNode,
      fitAll,
    }),
    [
      getViewportCenterWorld,
      createNoteAt,
      createQuoteAtCenter,
      createFrameAtCenter,
      importStickerFiles,
      focusNode,
      fitAll,
    ],
  );

  // Clipboard Paste image sticker support (Ctrl+V / Cmd+V)
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea') return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void importStickerFiles(imageFiles);
      }
    }
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [importStickerFiles]);

  // Keyboard shortcuts (Escape / Delete / Ctrl+Z for strokes)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = document.activeElement?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (e.key === 'Escape') {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
        setSelectedStrokeId(null);
        setLinkingWire(null);
        setSmartLinkCandidate(null);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!editMode) return;
        if (selectedEdgeId) {
          onDeleteEdge(selectedEdgeId);
          setSelectedEdgeId(null);
        } else if (selectedStrokeId) {
          onDeleteStroke(selectedStrokeId);
          setSelectedStrokeId(null);
        } else if (selectedNodeId) {
          const targetNode = nodes.find((n) => n.id === selectedNodeId);
          if (targetNode?.locked) {
            onToast('该卡片已固定，请先取消固定后再删除');
            return;
          }
          onDeleteNode(selectedNodeId);
          setSelectedNodeId(null);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) {
          if (onRedo && canRedo) {
            e.preventDefault();
            onRedo();
          }
        } else if (onUndo && canUndo) {
          e.preventDefault();
          onUndo();
        } else if (lens === 'annotate' && strokes.length > 0) {
          e.preventDefault();
          const last = strokes[strokes.length - 1];
          if (last) onDeleteStroke(last.id);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (onRedo && canRedo) {
          e.preventDefault();
          onRedo();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    editMode,
    lens,
    strokes,
    nodes,
    selectedNodeId,
    selectedEdgeId,
    selectedStrokeId,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onDeleteNode,
    onDeleteEdge,
    onDeleteStroke,
    onToast,
  ]);

  // Helper: create a thinking edge cleanly
  const createThinkingEdge = useCallback(
    (
      fromNodeId: string,
      toNodeId: string,
      opts?: { label?: string; directed?: boolean; color?: CanvasEdgeColor },
    ) => {
      if (fromNodeId === toNodeId) return;
      const dup = edges.find(
        (e) =>
          (e.fromNodeId === fromNodeId && e.toNodeId === toNodeId) ||
          (e.fromNodeId === toNodeId && e.toNodeId === fromNodeId),
      );
      if (dup) {
        setSelectedEdgeId(dup.id);
        onToast('这两张卡片之间已有思路连线');
        return;
      }
      const nA = effectiveNodeMap.get(fromNodeId);
      const nB = effectiveNodeMap.get(toNodeId);
      const bA = nA ? getNodeBookId(nA) : undefined;
      const bB = nB ? getNodeBookId(nB) : undefined;
      const isCrossBook = Boolean(bA && bB && bA !== bB);
      const now = Date.now();
      const edge: CanvasEdgeRecord = {
        id: createId('cedge'),
        fromNodeId,
        toNodeId,
        label: opts?.label ?? (isCrossBook ? '跨书呼应' : ''),
        style: isCrossBook ? 'dashed' : 'solid',
        color: opts?.color ?? (isCrossBook ? 'lilac' : 'sage'),
        directed: opts?.directed ?? true,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      onUpsertEdge(edge);
      playDominoClack(5);
      if (lens === 'thinking') {
        setSelectedEdgeId(edge.id);
      } else {
        onToast(
          isCrossBook
            ? '已建立跨书思路连线（切换至「思路」模式即可聚焦查看与编辑关系）'
            : '已建立节点连线（切至「思路」模式查看全部连线）',
        );
      }
    },
    [edges, effectiveNodeMap, getNodeBookId, onUpsertEdge, lens, onToast],
  );

  // ---------------- POINTER GESTURE CONTROLLERS ----------------
  const interactionRef = useRef<
    | { kind: 'none' }
    | {
        kind: 'pan';
        startClientX: number;
        startClientY: number;
        origPanX: number;
        origPanY: number;
      }
    | {
        kind: 'pan_or_tap';
        startClientX: number;
        startClientY: number;
        origPanX: number;
        origPanY: number;
        panned: boolean;
      }
    | {
        kind: 'drag_node';
        nodeId: string;
        startClientX: number;
        startClientY: number;
        origX: number;
        origY: number;
        carriedChildren: Array<{ id: string; origX: number; origY: number }>;
        moved: boolean;
      }
    | {
        kind: 'resize_node';
        nodeId: string;
        nodeType: CanvasNodeRecord['type'];
        axis: ResizeAxis;
        scale: number;
        startClientX: number;
        startClientY: number;
        origW: number;
        origH: number;
      }
    | {
        kind: 'rotate_node';
        nodeId: string;
        centerClientX: number;
        centerClientY: number;
        startAngle: number;
        origRot: number;
      }
    | {
        kind: 'drag_stroke';
        strokeId: string;
        startClientX: number;
        startClientY: number;
        moved: boolean;
      }
    | {
        kind: 'draw_ink';
        tool: CanvasInkTool;
        color: string;
        width: number;
        points: CanvasStrokePoint[];
      }
    | { kind: 'erase_ink' }
  >({ kind: 'none' });

  // Pinch-to-zoom tracking for touch devices
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    midWorld: { x: number; y: number };
  } | null>(null);

  // Memoize committed stroke SVG paths so panning/zooming/dragging never recomputes smooth paths
  const strokeGeometryMap = useMemo(() => {
    const map = new Map<string, { pathD: string; arrowD: string }>();
    for (const stroke of strokes) {
      const pathD = buildSmoothStrokePath(stroke.points);
      const arrowD =
        stroke.tool === 'arrow'
          ? computeArrowHeadPath(stroke.points, Math.max(12, stroke.width * 3.5))
          : '';
      map.set(stroke.id, { pathD, arrowD });
    }
    return map;
  }, [strokes]);

  const handleSelectCanvasNode = useCallback((id: string) => {
    setSelectedNodeId(id);
    setSelectedEdgeId(null);
    setSelectedStrokeId(null);
  }, []);

  const handleThinkingHoverChange = useCallback((id: string | null) => {
    setHoveredNodeId(id);
  }, []);

  const safeCapturePointer = useCallback(
    (el: Element | null | undefined, pointerId: number) => {
      try {
        el?.setPointerCapture(pointerId);
      } catch {
        // Ignore synthetic, cancelled, or ended pointer events
      }
    },
    [],
  );

  // Attach native non-passive wheel listener so e.preventDefault() reliably blocks browser page zoom/scroll
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const handleNativeWheel = (e: WheelEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const scrollEl = targetEl?.closest('.overflow-y-auto') as HTMLElement | null;
      if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight + 2 && !e.ctrlKey) return;
      e.preventDefault();

      // Normalize Firefox line-mode (deltaMode=1) & page-mode (deltaMode=2) wheel units
      const scaleUnit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const normalizedDeltaY = e.deltaY * scaleUnit;
      const zoomSpeed = e.ctrlKey ? 0.0065 : 0.0014;

      const { lx: mx, ly: my } = clientToLocal(e.clientX, e.clientY);

      setCam((prev) => {
        const factor = Math.exp(-normalizedDeltaY * zoomSpeed);
        const nextZoom = Math.min(2.0, Math.max(0.35, prev.zoom * factor));
        const wx = (mx - prev.panX) / prev.zoom;
        const wy = (my - prev.panY) / prev.zoom;
        return {
          zoom: nextZoom,
          panX: mx - wx * nextZoom,
          panY: my - wy * nextZoom,
        };
      });
    };
    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleNativeWheel);
    };
  }, [clientToLocal]);

  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      // Track multi-touch pinch zoom
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchesRef.current.size === 2) {
          const pts = Array.from(activeTouchesRef.current.values());
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          const midX = (pts[0].x + pts[1].x) / 2;
          const midY = (pts[0].y + pts[1].y) / 2;
          pinchStartRef.current = {
            dist: Math.max(10, dist),
            zoom: camRef.current.zoom,
            midWorld: clientToWorld(midX, midY),
          };
          interactionRef.current = { kind: 'none' };
          setActiveDraftStroke(null);
          return;
        }
      }

      // Annotation lens: draw ink or scrub eraser directly over world coordinates (only in editMode)
      if (lens === 'annotate' && editMode) {
        safeCapturePointer(e.currentTarget, e.pointerId);
        const pt = clientToWorld(e.clientX, e.clientY);
        setSmartLinkCandidate(null);
        if (inkMode === 'eraser') {
          interactionRef.current = { kind: 'erase_ink' };
          for (const s of strokes) {
            if (hitTestStroke(pt, s.points, 16 / camRef.current.zoom)) {
              onDeleteStroke(s.id);
              break;
            }
          }
          return;
        }
        const startPt: CanvasStrokePoint = {
          x: Math.round(pt.x * 10) / 10,
          y: Math.round(pt.y * 10) / 10,
          p: e.pressure || 0.5,
        };
        const width = inkMode === 'highlighter' ? Math.max(16, inkWidth * 4.5) : inkWidth;
        interactionRef.current = {
          kind: 'draw_ink',
          tool: inkMode,
          color: inkColor,
          width,
          points: [startPt],
        };
        setActiveDraftStroke({
          tool: inkMode,
          color: inkColor,
          width,
          points: [startPt],
        });
        return;
      }

      // Clicking blank background deselects and starts smooth canvas pan
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setSelectedStrokeId(null);
      setLinkingWire(null);
      safeCapturePointer(e.currentTarget, e.pointerId);
      interactionRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: camRef.current.panX,
        origPanY: camRef.current.panY,
      };
    },
    [editMode, lens, inkMode, inkColor, inkWidth, clientToWorld, strokes, onDeleteStroke],
  );

  const handleStartNodeDrag = useCallback(
    (e: React.PointerEvent<HTMLElement>, node: CanvasNodeRecord) => {
      if (lens === 'annotate') return;

      // Track multi-touch so pinching on top of cards zooms smoothly
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchesRef.current.size === 2) {
          e.stopPropagation();
          const pts = Array.from(activeTouchesRef.current.values());
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          const midX = (pts[0].x + pts[1].x) / 2;
          const midY = (pts[0].y + pts[1].y) / 2;
          pinchStartRef.current = {
            dist: Math.max(10, dist),
            zoom: camRef.current.zoom,
            midWorld: clientToWorld(midX, midY),
          };
          interactionRef.current = { kind: 'none' };
          setDraggingNodeId(null);
          return;
        }
      }

      // CRITICAL: always stop bubbling to canvas background so tapping locked/browse cards keeps them selected!
      e.stopPropagation();
      if (linkingWire && !linkingWire.isDrag) return;

      // In browse mode or on locked cards: tap keeps selected & opens secondary bar, while dragging pans canvas!
      if (!editMode || node.locked) {
        safeCapturePointer(viewportRef.current, e.pointerId);
        interactionRef.current = {
          kind: 'pan_or_tap',
          startClientX: e.clientX,
          startClientY: e.clientY,
          origPanX: camRef.current.panX,
          origPanY: camRef.current.panY,
          panned: false,
        };
        return;
      }

      safeCapturePointer(viewportRef.current, e.pointerId);

      // If dragging a Section Frame, collect unlocked non-frame nodes inside its rectangle to move harmoniously!
      const carriedChildren: Array<{ id: string; origX: number; origY: number }> = [];
      if (node.type === 'frame') {
        const fSize = estimateNodeSize(node);
        for (const other of effectiveNodes) {
          if (other.id === node.id || other.type === 'frame' || other.locked) continue;
          const os = estimateNodeSize(other);
          const cx = other.x + os.w / 2;
          const cy = other.y + os.h / 2;
          if (
            cx >= node.x &&
            cx <= node.x + fSize.w &&
            cy >= node.y &&
            cy <= node.y + fSize.h
          ) {
            carriedChildren.push({ id: other.id, origX: other.x, origY: other.y });
          }
        }
      }

      interactionRef.current = {
        kind: 'drag_node',
        nodeId: node.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: node.x,
        origY: node.y,
        carriedChildren,
        moved: false,
      };
      setDraggingNodeId(node.id);
    },
    [editMode, lens, linkingWire, effectiveNodes, clientToWorld],
  );

  const handleStartNodeResize = useCallback(
    (
      e: React.PointerEvent<HTMLElement>,
      node: CanvasNodeRecord,
      axis: ResizeAxis = 'both',
    ) => {
      if (!editMode) return;
      if (node.locked) {
        onToast('该卡片已固定，请先取消固定后再调整尺寸');
        return;
      }
      e.stopPropagation();
      safeCapturePointer(viewportRef.current, e.pointerId);
      const scale = node.scale ?? 1;
      const unscaled = estimateNodeSize({ ...node, scale: 1 });
      interactionRef.current = {
        kind: 'resize_node',
        nodeId: node.id,
        nodeType: node.type,
        axis,
        scale,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origW: node.width || unscaled.w,
        origH: node.height && node.height > 40 ? node.height : unscaled.h,
      };
    },
    [editMode, onToast],
  );

  const handleStartNodeRotate = useCallback(
    (e: React.PointerEvent<HTMLElement>, node: CanvasNodeRecord) => {
      if (!editMode || node.locked) return;
      e.stopPropagation();
      safeCapturePointer(viewportRef.current, e.pointerId);
      const sz = estimateNodeSize(node);
      const { panX, panY, zoom } = camRef.current;
      const center = localToClient(
        panX + (node.x + sz.w / 2) * zoom,
        panY + (node.y + sz.h / 2) * zoom,
      );
      const centerClientX = center.x;
      const centerClientY = center.y;
      const startAngle = Math.atan2(
        e.clientY - centerClientY,
        e.clientX - centerClientX,
      );
      interactionRef.current = {
        kind: 'rotate_node',
        nodeId: node.id,
        centerClientX,
        centerClientY,
        startAngle,
        origRot: node.rotation ?? 0,
      };
    },
    [editMode, localToClient],
  );

  const handleStartPortLink = useCallback(
    (e: React.PointerEvent<HTMLElement>, node: CanvasNodeRecord, side: PortSide) => {
      e.stopPropagation();
      safeCapturePointer(viewportRef.current, e.pointerId);
      const sz = estimateNodeSize(node);
      const startWorld =
        side === 'top'
          ? { x: node.x + sz.w / 2, y: node.y }
          : side === 'bottom'
            ? { x: node.x + sz.w / 2, y: node.y + sz.h }
            : side === 'left'
              ? { x: node.x, y: node.y + sz.h / 2 }
              : { x: node.x + sz.w, y: node.y + sz.h / 2 };

      setSelectedEdgeId(null);
      setLinkingWire({
        fromNodeId: node.id,
        startWorld,
        cursorWorld: clientToWorld(e.clientX, e.clientY),
        hoverTargetId: null,
        isDrag: true,
      });
    },
    [clientToWorld],
  );

  const handleTapConnectTarget = useCallback(
    (node: CanvasNodeRecord) => {
      if (linkingWire && !linkingWire.isDrag && linkingWire.fromNodeId !== node.id) {
        createThinkingEdge(linkingWire.fromNodeId, node.id);
        setLinkingWire(null);
      }
    },
    [linkingWire, createThinkingEdge],
  );

  const handleViewportPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Pinch zoom update
      if (e.pointerType === 'touch' && activeTouchesRef.current.has(e.pointerId)) {
        activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchesRef.current.size === 2 && pinchStartRef.current) {
          const pts = Array.from(activeTouchesRef.current.values());
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          const midX = (pts[0].x + pts[1].x) / 2;
          const midY = (pts[0].y + pts[1].y) / 2;
          const { lx, ly } = clientToLocal(midX, midY);
          const ps = pinchStartRef.current;
          const nextZoom = Math.min(2.0, Math.max(0.35, ps.zoom * (dist / ps.dist)));
          setCam({
            zoom: nextZoom,
            panX: lx - ps.midWorld.x * nextZoom,
            panY: ly - ps.midWorld.y * nextZoom,
          });
          return;
        }
      }

      // Live portable linking wire drag
      if (linkingWire?.isDrag) {
        const wPt = clientToWorld(e.clientX, e.clientY);
        const target = findNearestContentNodeAtPoint(wPt, effectiveNodes, 18);
        const hoverId =
          target && target.id !== linkingWire.fromNodeId ? target.id : null;
        setLinkingWire((prev) =>
          prev ? { ...prev, cursorWorld: wPt, hoverTargetId: hoverId } : null,
        );
        return;
      }

      const act = interactionRef.current;
      if (act.kind === 'none') return;

      if (act.kind === 'pan') {
        const { dx, dy } = toLocalDelta(
          e.clientX - act.startClientX,
          e.clientY - act.startClientY,
        );
        setCam((prev) => ({
          ...prev,
          panX: act.origPanX + dx,
          panY: act.origPanY + dy,
        }));
        return;
      }

      if (act.kind === 'pan_or_tap') {
        const { dx, dy } = toLocalDelta(
          e.clientX - act.startClientX,
          e.clientY - act.startClientY,
        );
        if (!act.panned && Math.hypot(dx, dy) > 6) {
          act.panned = true;
        }
        if (act.panned) {
          setCam((prev) => ({
            ...prev,
            panX: act.origPanX + dx,
            panY: act.origPanY + dy,
          }));
        }
        return;
      }

      if (act.kind === 'drag_node') {
        const { dx, dy } = toLocalDelta(
          (e.clientX - act.startClientX) / camRef.current.zoom,
          (e.clientY - act.startClientY) / camRef.current.zoom,
        );
        if (!act.moved && Math.hypot(dx, dy) > 4) {
          act.moved = true;
          setIsManipulating(true);
        }
        if (!act.moved) return;

        const targetNode = nodes.find((n) => n.id === act.nodeId);
        const rawX = act.origX + dx;
        const rawY = act.origY + dy;
        let finalX = Math.round(rawX);
        let finalY = Math.round(rawY);

        if (targetNode) {
          const sz = estimateNodeSize(targetNode);
          const exclude = new Set([act.nodeId, ...act.carriedChildren.map((c) => c.id)]);
          const snap = computeSmartSnap(
            { x: rawX, y: rawY, w: sz.w, h: sz.h },
            nodes,
            exclude,
            7 / Math.max(0.5, camRef.current.zoom),
          );
          finalX = snap.snappedX;
          finalY = snap.snappedY;
          setSmartGuides(snap.guides);
        }

        const snappedDx = finalX - act.origX;
        const snappedDy = finalY - act.origY;

        setLiveNodeOverrides((prev) => {
          const next = {
            ...prev,
            [act.nodeId]: {
              x: finalX,
              y: finalY,
            },
          };
          for (const ch of act.carriedChildren) {
            next[ch.id] = {
              x: Math.round(ch.origX + snappedDx),
              y: Math.round(ch.origY + snappedDy),
            };
          }
          return next;
        });
        return;
      }

      if (act.kind === 'resize_node') {
        setIsManipulating(true);
        const factor = camRef.current.zoom * (act.nodeType === 'frame' ? 1 : act.scale);
        const rawDelta = toLocalDelta(
          (e.clientX - act.startClientX) / factor,
          (e.clientY - act.startClientY) / factor,
        );
        const rawDx = rawDelta.dx;
        const rawDy = rawDelta.dy;
        const targetNode = effectiveNodes.find((n) => n.id === act.nodeId);
        const rad = (((targetNode?.rotation ?? 0) * Math.PI) / 180);
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const dx = rawDx * cos + rawDy * sin;
        const dy = -rawDx * sin + rawDy * cos;

        const minW = act.nodeType === 'frame' ? 180 : act.nodeType === 'sticker' ? 48 : 130;
        const maxW = act.nodeType === 'frame' ? 2400 : 1200;
        const minH = act.nodeType === 'frame' ? 120 : act.nodeType === 'sticker' ? 48 : 72;
        const maxH = act.nodeType === 'frame' ? 2000 : 1400;

        const patch: { width?: number; height?: number } = {};
        if (act.axis === 'x' || act.axis === 'both') {
          patch.width = Math.max(minW, Math.min(maxW, Math.round(act.origW + dx)));
        }
        if (act.axis === 'y' || act.axis === 'both') {
          patch.height = Math.max(minH, Math.min(maxH, Math.round(act.origH + dy)));
        }

        setLiveNodeOverrides((prev) => ({
          ...prev,
          [act.nodeId]: { ...prev[act.nodeId], ...patch },
        }));
        return;
      }

      if (act.kind === 'rotate_node') {
        setIsManipulating(true);
        const curAngle = Math.atan2(
          e.clientY - act.centerClientY,
          e.clientX - act.centerClientX,
        );
        const deltaDeg = ((curAngle - act.startAngle) * 180) / Math.PI;
        const nextRot = Math.round(act.origRot + deltaDeg);
        setLiveNodeOverrides((prev) => ({
          ...prev,
          [act.nodeId]: { rotation: nextRot },
        }));
        return;
      }

      if (act.kind === 'drag_stroke') {
        const { dx, dy } = toLocalDelta(
          (e.clientX - act.startClientX) / camRef.current.zoom,
          (e.clientY - act.startClientY) / camRef.current.zoom,
        );
        if (!act.moved && Math.hypot(dx, dy) > 4) act.moved = true;
        if (act.moved) {
          setLiveStrokeDelta({ id: act.strokeId, dx, dy });
        }
        return;
      }

      if (act.kind === 'erase_ink') {
        const pt = clientToWorld(e.clientX, e.clientY);
        for (const s of strokes) {
          if (hitTestStroke(pt, s.points, 18 / camRef.current.zoom)) {
            onDeleteStroke(s.id);
            break;
          }
        }
        return;
      }

      if (act.kind === 'draw_ink') {
        const pt = clientToWorld(e.clientX, e.clientY);
        const last = act.points[act.points.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 3 / camRef.current.zoom) {
          act.points.push({
            x: Math.round(pt.x * 10) / 10,
            y: Math.round(pt.y * 10) / 10,
            p: e.pressure || 0.5,
          });
          setActiveDraftStroke({
            tool: act.tool,
            color: act.color,
            width: act.width,
            points: [...act.points],
          });
        }
      }
    },
    [linkingWire, clientToWorld, clientToLocal, toLocalDelta, effectiveNodes, strokes, onDeleteStroke],
  );

  const handleViewportPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.delete(e.pointerId);
        if (activeTouchesRef.current.size < 2) {
          pinchStartRef.current = null;
        }
      }

      try {
        viewportRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      // Finish portable node wire drag
      if (linkingWire?.isDrag) {
        const wPt = clientToWorld(e.clientX, e.clientY);
        const distDragged = Math.hypot(
          wPt.x - linkingWire.startWorld.x,
          wPt.y - linkingWire.startWorld.y,
        );
        const target = findNearestContentNodeAtPoint(wPt, effectiveNodes, 24);
        if (target && target.id !== linkingWire.fromNodeId) {
          createThinkingEdge(linkingWire.fromNodeId, target.id);
          setLinkingWire(null);
        } else if (distDragged < 10) {
          // User tapped port instead of dragging -> enter tap-to-connect mode (iPad/iPhone friendly!)
          setLinkingWire((prev) => (prev ? { ...prev, isDrag: false } : null));
          onToast('请点击另一张目标卡片以完成连线（按 Esc 或点空白取消）');
        } else {
          setLinkingWire(null);
        }
        return;
      }

      const act = interactionRef.current;
      interactionRef.current = { kind: 'none' };
      setIsManipulating(false);
      setSmartGuides([]);

      if (act.kind === 'drag_node') {
        setDraggingNodeId(null);
        if (act.moved) {
          const ov = liveNodeOverridesRef.current[act.nodeId];
          const { dx: fallbackDx, dy: fallbackDy } = toLocalDelta(
            (e.clientX - act.startClientX) / camRef.current.zoom,
            (e.clientY - act.startClientY) / camRef.current.zoom,
          );
          const finalX = ov?.x ?? Math.round(act.origX + fallbackDx);
          const finalY = ov?.y ?? Math.round(act.origY + fallbackDy);
          const deltaX = finalX - act.origX;
          const deltaY = finalY - act.origY;
          const batch = [
            {
              id: act.nodeId,
              x: finalX,
              y: finalY,
            },
            ...act.carriedChildren.map((ch) => ({
              id: ch.id,
              x: Math.round(ch.origX + deltaX),
              y: Math.round(ch.origY + deltaY),
            })),
          ];
          onBatchMoveNodes(batch);
          playPuzzleDropThud(2);
        }
        setLiveNodeOverrides({});
        return;
      }

      if (act.kind === 'resize_node') {
        const ov = liveNodeOverridesRef.current[act.nodeId];
        const orig = nodes.find((n) => n.id === act.nodeId);
        if (orig && ov) {
          onUpsertNode({
            ...orig,
            ...(ov.width ? { width: ov.width } : {}),
            ...(ov.height ? { height: ov.height } : {}),
          });
        }
        setLiveNodeOverrides({});
        return;
      }

      if (act.kind === 'rotate_node') {
        const ov = liveNodeOverridesRef.current[act.nodeId];
        const orig = nodes.find((n) => n.id === act.nodeId);
        if (orig && ov && typeof ov.rotation === 'number') {
          onUpsertNode({ ...orig, rotation: ov.rotation });
        }
        setLiveNodeOverrides({});
        return;
      }

      if (act.kind === 'drag_stroke') {
        const delta = liveStrokeDeltaRef.current;
        if (act.moved && delta) {
          const orig = strokes.find((s) => s.id === act.strokeId);
          if (orig) {
            onUpsertStroke({
              ...orig,
              points: orig.points.map((pt) => ({
                ...pt,
                x: Math.round((pt.x + delta.dx) * 10) / 10,
                y: Math.round((pt.y + delta.dy) * 10) / 10,
              })),
            });
          }
        }
        setLiveStrokeDelta(null);
        return;
      }

      if (act.kind === 'draw_ink') {
        setActiveDraftStroke(null);
        if (act.points.length >= 2) {
          const now = Date.now();
          const newStroke: CanvasStrokeRecord = {
            id: createId('cstroke'),
            tool: act.tool,
            color: act.color,
            width: act.width,
            points: act.points,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          };
          onUpsertStroke(newStroke);

          // SMART ANNOTATION-TO-CARD LINK DETECTION!
          // If the user draws a pen or arrow line bridging Content Card A -> Content Card B,
          // offer 1-click conversion into a persistent Thinking Connection!
          if (act.tool === 'pen' || act.tool === 'arrow') {
            const firstPt = act.points[0];
            const lastPt = act.points[act.points.length - 1];
            const span = Math.hypot(lastPt.x - firstPt.x, lastPt.y - firstPt.y);
            if (span >= 42) {
              const fromNode = findNearestContentNodeAtPoint(firstPt, effectiveNodes, 42);
              const toNode = findNearestContentNodeAtPoint(lastPt, effectiveNodes, 42);
              if (fromNode && toNode && fromNode.id !== toNode.id) {
                const alreadyLinked = edges.some(
                  (ed) =>
                    (ed.fromNodeId === fromNode.id && ed.toNodeId === toNode.id) ||
                    (ed.fromNodeId === toNode.id && ed.toNodeId === fromNode.id),
                );
                if (!alreadyLinked) {
                  const midIdx = Math.floor(act.points.length / 2);
                  const midPt = act.points[midIdx] || {
                    x: (firstPt.x + lastPt.x) / 2,
                    y: (firstPt.y + lastPt.y) / 2,
                  };
                  const bA = getNodeBookId(fromNode);
                  const bB = getNodeBookId(toNode);
                  setSmartLinkCandidate({
                    strokeId: newStroke.id,
                    fromNode,
                    toNode,
                    fromLabel: getNodeDisplayName(fromNode),
                    toLabel: getNodeDisplayName(toNode),
                    midWorld: { x: midPt.x, y: midPt.y },
                    directed: act.tool === 'arrow',
                    isCrossBook: Boolean(bA && bB && bA !== bB),
                  });
                }
              }
            }
          }
        }
      }
    },
    [
      linkingWire,
      clientToWorld,
      effectiveNodes,
      createThinkingEdge,
      onToast,
      onBatchMoveNodes,
      liveNodeOverrides,
      nodes,
      onUpsertNode,
      liveStrokeDelta,
      strokes,
      onUpsertStroke,
      edges,
      getNodeBookId,
      getNodeDisplayName,
      toLocalDelta,
    ],
  );

  // Filter / Search highlight logic (softly dim non-matching cards instead of breaking spatial coordinates)
  const hasActiveFilter =
    filterBookId !== 'all' || filterTag !== 'all' || searchQuery.trim().length > 0;

  const matchingNodeIds = useMemo(() => {
    if (!hasActiveFilter) return null;
    const set = new Set<string>();
    const q = searchQuery.trim().toLowerCase();
    for (const n of nodes) {
      if (n.type === 'frame' || n.type === 'sticker') continue;
      const p = n.puzzleId ? puzzleMap.get(n.puzzleId) : undefined;
      const nBookId = p?.bookId ?? n.bookId;
      if (filterBookId !== 'all' && nBookId !== filterBookId) continue;
      if (filterTag !== 'all') {
        if (!p || !p.tags.includes(filterTag)) continue;
      }
      if (q) {
        const hay = [
          n.title,
          n.content,
          n.bookTitle,
          p?.topicTitle,
          p?.aiSummary,
          ...(p?.tags ?? []),
          ...(p?.insights ?? []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      set.add(n.id);
    }
    return set;
  }, [hasActiveFilter, nodes, puzzleMap, filterBookId, filterTag, searchQuery]);

  // Devouring Details Hover Focus Set in Thinking Lens
  const thinkingFocusIds = useMemo(() => {
    if (lens !== 'thinking' || !hoveredNodeId) return null;
    const set = new Set<string>([hoveredNodeId]);
    for (const e of edges) {
      if (e.fromNodeId === hoveredNodeId) set.add(e.toNodeId);
      if (e.toNodeId === hoveredNodeId) set.add(e.fromNodeId);
    }
    return set;
  }, [lens, hoveredNodeId, edges]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? effectiveNodeMap.get(selectedNodeId) ?? null : null),
    [selectedNodeId, effectiveNodeMap],
  );

  const selectedEdge = useMemo(
    () => (selectedEdgeId ? edges.find((e) => e.id === selectedEdgeId) ?? null : null),
    [selectedEdgeId, edges],
  );

  const selectedStroke = useMemo(
    () => (selectedStrokeId ? strokes.find((s) => s.id === selectedStrokeId) ?? null : null),
    [selectedStrokeId, strokes],
  );

  // Compute screen coordinates for floating Edge Inspector, Smart Link Pill & Card Secondary Toolbar
  const worldToScreen = useCallback(
    (wx: number, wy: number) => ({
      x: cam.panX + wx * cam.zoom,
      y: cam.panY + wy * cam.zoom,
    }),
    [cam],
  );

  const selectedNodeScreenBox = useMemo(() => {
    if (!selectedNode || lens === 'annotate') return null;
    const sz = estimateNodeSize(selectedNode);
    const tl = worldToScreen(selectedNode.x, selectedNode.y);
    return {
      left: tl.x,
      top: tl.y,
      right: tl.x + sz.w * cam.zoom,
      bottom: tl.y + sz.h * cam.zoom,
      cx: tl.x + (sz.w * cam.zoom) / 2,
    };
  }, [selectedNode, lens, worldToScreen, cam.zoom]);

  const updateSelectedNode = useCallback(
    (id: string, patch: Partial<CanvasNodeRecord>) => {
      const orig = nodes.find((x) => x.id === id);
      if (orig) onUpsertNode({ ...orig, ...patch });
    },
    [nodes, onUpsertNode],
  );

  const duplicateCanvasNode = useCallback(
    (node: CanvasNodeRecord) => {
      const now = Date.now();
      const copy: CanvasNodeRecord = {
        ...node,
        id: createId('cnode'),
        x: Math.round(node.x + 28),
        y: Math.round(node.y + 28),
        zIndex: nextTopZ(),
        locked: false,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      onUpsertNode(copy);
      setSelectedNodeId(copy.id);
      playDominoClack(2);
      onToast('已复制卡片到画布');
    },
    [nextTopZ, onUpsertNode, onToast],
  );

  const selectedEdgeMidScreen = useMemo(() => {
    if (!selectedEdge || lens !== 'thinking') return null;
    const fromN = effectiveNodeMap.get(selectedEdge.fromNodeId);
    const toN = effectiveNodeMap.get(selectedEdge.toNodeId);
    if (!fromN || !toN) return null;
    const fs = estimateNodeSize(fromN);
    const ts = estimateNodeSize(toN);
    const a = getPortAnchor(fromN, { x: toN.x + ts.w / 2, y: toN.y + ts.h / 2 });
    const b = getPortAnchor(toN, { x: fromN.x + fs.w / 2, y: fromN.y + fs.h / 2 });
    const mx = (a.x + b.x) / 2 - (b.y - a.y) * 0.12;
    const my = (a.y + b.y) / 2 + (b.x - a.x) * 0.12;
    return worldToScreen(mx, my);
  }, [selectedEdge, lens, effectiveNodeMap, worldToScreen]);

  const dotStep = Math.max(12, 26 * cam.zoom);

  // Viewport culling for 300+ node heavy journal canvases (always keep active/interacted nodes mounted)
  const worldViewport = useMemo(
    () => computeWorldViewport(cam, viewSize, 360),
    [cam, viewSize],
  );

  const pinnedMountIds = useMemo(() => {
    const ids = new Set<string>();
    if (selectedNodeId) ids.add(selectedNodeId);
    if (draggingNodeId) ids.add(draggingNodeId);
    if (pulseNodeId) ids.add(pulseNodeId);
    if (inlineEditingNodeId) ids.add(inlineEditingNodeId);
    if (linkingWire?.fromNodeId) ids.add(linkingWire.fromNodeId);
    if (linkingWire?.hoverTargetId) ids.add(linkingWire.hoverTargetId);
    return ids;
  }, [
    selectedNodeId,
    draggingNodeId,
    pulseNodeId,
    inlineEditingNodeId,
    linkingWire,
  ]);

  const visibleFrameNodes = useMemo(
    () =>
      effectiveNodes.filter(
        (n) =>
          n.type === 'frame' &&
          (pinnedMountIds.has(n.id) || isNodeVisibleInViewport(n, worldViewport)),
      ),
    [effectiveNodes, pinnedMountIds, worldViewport],
  );

  const visibleCardNodes = useMemo(
    () =>
      effectiveNodes.filter(
        (n) =>
          n.type !== 'frame' &&
          (pinnedMountIds.has(n.id) || isNodeVisibleInViewport(n, worldViewport)),
      ),
    [effectiveNodes, pinnedMountIds, worldViewport],
  );

  const visibleStrokes = useMemo(
    () =>
      strokes.length <= 30
        ? strokes
        : strokes.filter(
            (s) =>
              s.id === selectedStrokeId ||
              isStrokeVisibleInViewport(s.points, worldViewport),
          ),
    [strokes, selectedStrokeId, worldViewport],
  );

  const handleViewportPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.delete(e.pointerId);
        if (activeTouchesRef.current.size < 2) {
          pinchStartRef.current = null;
        }
      }
      try {
        viewportRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      interactionRef.current = { kind: 'none' };
      setIsManipulating(false);
      setDraggingNodeId(null);
      setSmartGuides([]);
      setLiveNodeOverrides({});
      setLiveStrokeDelta(null);
      setActiveDraftStroke(null);
      setLinkingWire(null);
    },
    [],
  );

  return (
    <div
      ref={viewportRef}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handleViewportPointerMove}
      onPointerUp={handleViewportPointerUp}
      onPointerCancel={handleViewportPointerCancel}
      onDoubleClick={(e) => {
        if (lens === 'annotate' || !editMode) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-canvas-node]')) return;
        const wPt = clientToWorld(e.clientX, e.clientY);
        createNoteAt(wPt.x, wPt.y);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          const wPt = clientToWorld(e.clientX, e.clientY);
          void importStickerFiles(e.dataTransfer.files, wPt);
        }
      }}
      className={`${
        landscapeActive
          ? 'fixed top-0 left-0 z-[70] overflow-hidden select-none touch-none'
          : 'relative w-full h-dvh overflow-hidden select-none touch-none'
      }`}
      style={{
        ...(landscapeActive
          ? {
              width: `${windowSize.h}px`,
              height: `${windowSize.w}px`,
              transform: `translate3d(${windowSize.w}px, 0, 0) rotate(90deg)`,
              transformOrigin: 'top left',
            }
          : {}),
        cursor:
          lens === 'annotate'
            ? inkMode === 'eraser'
              ? 'cell'
              : 'crosshair'
            : linkingWire
              ? 'crosshair'
              : 'grab',
        backgroundColor:
          lens === 'thinking'
            ? darkMode
              ? '#111216'
              : '#f1f2f5'
            : darkMode
              ? '#141417'
              : '#f6f5f0',
        transition: 'background-color 0.3s ease',
      }}
    >
      <CanvasCoach forceOpen={coachOpen} onCloseForce={() => setCoachOpen(false)} />
      {/* GPU-composited infinite dot grid (translate3d instead of full-viewport backgroundPosition repaint) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-16 z-0"
        style={{
          backgroundImage: darkMode
            ? `radial-gradient(circle, rgba(255,255,255,${lens === 'thinking' ? 0.1 : 0.085}) 1px, transparent 1px)`
            : `radial-gradient(circle, rgba(24,24,27,${lens === 'thinking' ? 0.13 : 0.1}) 1px, transparent 1px)`,
          backgroundSize: `${dotStep}px ${dotStep}px`,
          transform: `translate3d(${cam.panX % dotStep}px, ${cam.panY % dotStep}px, 0)`,
          willChange: 'transform',
        }}
      />

      {/* Landscape-mode dedicated 1-tap exit pill (always reachable, never covered by bottom dock) */}
      {landscapeActive && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={toggleLandscape}
          className="fixed z-30 h-9 px-3.5 rounded-full border backdrop-blur-md text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition"
          style={{
            top: '14px',
            left: 'max(var(--safe-top), 14px)',
            backgroundColor: 'var(--text)',
            color: 'var(--surface)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--panel-shadow)',
          }}
          title="退出横屏"
          aria-label="退出横屏"
        >
          <Minimize2 className="w-3.5 h-3.5" />
          <span>退出横屏</span>
        </button>
      )}

      {/* Subtle Mode & Lens Status Indicator (Quiet Chrome: hidden while manipulating so backdrop-blur stops compositing) */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`fixed left-1/2 -translate-x-1/2 z-20 px-3 sm:px-3.5 py-1.5 rounded-full border backdrop-blur-md text-[11px] font-medium flex items-center gap-2 shadow-sm pointer-events-none ${
          landscapeActive ? 'max-w-[calc(100%-260px)]' : 'max-w-[calc(100vw-24px)]'
        } transition-opacity duration-150 ${
          isManipulating || Boolean(activeDraftStroke) ? 'opacity-0 invisible' : 'opacity-100'
        }`}
        style={{
          top: landscapeActive ? '14px' : 'max(var(--safe-top), 14px)',
          backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <span
          className="w-2 h-2 rounded-full shrink-0"
          style={{
            backgroundColor:
              lens === 'thinking'
                ? '#816eb5'
                : lens === 'annotate'
                  ? '#e85d2a'
                  : editMode
                    ? '#4f8c66'
                    : 'var(--text-muted)',
          }}
        />
        <span className="truncate hidden sm:inline">
          {lens === 'thinking'
            ? `思路模式 · ${editMode ? '编辑中（可连线/调位）' : '浏览中'} · ${edges.length} 条连线`
            : lens === 'annotate'
              ? '批注模式 · 自由手绘批注，连接两张卡片可一键转为思路连线'
              : editMode
                ? '画布编辑模式 · 选中卡片可拖拽、自由调整尺寸或固定位置'
                : '画布浏览模式 · 拖拽平移，点击下方「编辑」自由排版'}
        </span>
        <span className="truncate sm:hidden">
          {lens === 'thinking'
            ? `思路模式 · ${edges.length} 连线`
            : lens === 'annotate'
              ? '批注手绘模式'
              : editMode
                ? '编辑中 · 拖拽排版'
                : '画布浏览 · 双指缩放'}
        </span>
      </div>

      {/* ---------------- TRANSFORMED INFINITE WORLD LAYER ---------------- */}
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          transform: `translate3d(${cam.panX}px, ${cam.panY}px, 0) scale(${cam.zoom})`,
          willChange: 'transform',
        }}
      >
        {/* 1. Section Frames (Bottom Layer z=1..4, viewport-culled) */}
        {visibleFrameNodes.map((node) => (
            <CanvasNodeCard
              key={node.id}
              node={node}
              darkMode={darkMode}
              lens={lens}
              editMode={editMode}
              isSelected={selectedNodeId === node.id}
              isDragging={draggingNodeId === node.id}
              isDimmed={false}
              isLinkSource={false}
              isLinkTargetHover={false}
              isHighlightedPulse={pulseNodeId === node.id}
              isInlineEditing={inlineEditingNodeId === node.id}
              onSetInlineEditing={(editing) =>
                setInlineEditingNodeId(editing ? node.id : null)
              }
              onSelect={handleSelectCanvasNode}
              onStartDrag={handleStartNodeDrag}
              onStartResize={handleStartNodeResize}
              onStartRotate={handleStartNodeRotate}
              onStartPortLink={handleStartPortLink}
              onTapConnectTarget={handleTapConnectTarget}
              onUpdateNode={updateSelectedNode}
            />
          ))}

        {/* 2. Thinking Connection Lines SVG Layer (ONLY visible in Thinking Lens OR active drag wire!) */}
        <svg
          width="1"
          height="1"
          className="absolute top-0 left-0 overflow-visible pointer-events-none"
          style={{ zIndex: 28 }}
        >
          <defs>
            {Object.entries(EDGE_COLORS).map(([key, val]) => (
              <marker
                key={key}
                id={`edge-arrow-${key}`}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path
                  d="M 1 1.5 L 8.5 5 L 1 8.5 z"
                  fill={darkMode ? val.dark : val.light}
                />
              </marker>
            ))}
          </defs>

          {lens === 'thinking' &&
            edges.map((edge) => {
              const fromN = effectiveNodeMap.get(edge.fromNodeId);
              const toN = effectiveNodeMap.get(edge.toNodeId);
              if (!fromN || !toN) return null;

              const fs = estimateNodeSize(fromN);
              const ts = estimateNodeSize(toN);
              const a = getPortAnchor(fromN, {
                x: toN.x + ts.w / 2,
                y: toN.y + ts.h / 2,
              });
              const b = getPortAnchor(toN, {
                x: fromN.x + fs.w / 2,
                y: fromN.y + fs.h / 2,
              });

              const mx = (a.x + b.x) / 2;
              const my = (a.y + b.y) / 2;
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const cx = mx - dy * 0.13;
              const cy = my + dx * 0.13;

              const colorDef = EDGE_COLORS[edge.color] ?? EDGE_COLORS.lilac;
              const strokeHex = darkMode ? colorDef.dark : colorDef.light;
              const isSelected = selectedEdgeId === edge.id;
              const isHoveredMatch =
                !hoveredNodeId ||
                edge.fromNodeId === hoveredNodeId ||
                edge.toNodeId === hoveredNodeId;

              const bA = getNodeBookId(fromN);
              const bB = getNodeBookId(toN);
              const isCrossBook = Boolean(bA && bB && bA !== bB);

              const dashArray =
                edge.style === 'dashed'
                  ? '7 5'
                  : edge.style === 'dotted'
                    ? '2 6'
                    : undefined;

              const pathD = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
              const pillText = edge.label?.trim()
                ? isCrossBook
                  ? `⇄ ${edge.label.trim()}`
                  : edge.label.trim()
                : isCrossBook
                  ? '⇄ 跨书'
                  : '';

              return (
                <g
                  key={edge.id}
                  style={{
                    opacity: isSelected ? 1 : isHoveredMatch ? 0.92 : 0.18,
                    transition: 'opacity 0.22s ease',
                  }}
                >
                  {/* Wide invisible click hitbox */}
                  <path
                    d={pathD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={18}
                    style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedEdgeId(edge.id);
                      setSelectedNodeId(null);
                      setSelectedStrokeId(null);
                    }}
                  />
                  <path
                    d={pathD}
                    fill="none"
                    stroke={strokeHex}
                    strokeWidth={isSelected ? 3 : 2}
                    strokeDasharray={dashArray}
                    strokeLinecap="round"
                    markerEnd={
                      edge.directed ? `url(#edge-arrow-${edge.color || 'lilac'})` : undefined
                    }
                  />
                  {/* Midpoint dot / clickable relationship badge */}
                  <g
                    transform={`translate(${cx.toFixed(1)}, ${cy.toFixed(1)})`}
                    style={{ pointerEvents: 'all', cursor: 'pointer' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedEdgeId(edge.id);
                      setSelectedNodeId(null);
                    }}
                  >
                    {pillText ? (
                      <>
                        <rect
                          x={-Math.max(36, pillText.length * 6.5 + 14)}
                          y={-12}
                          width={Math.max(72, pillText.length * 13 + 28)}
                          height={24}
                          rx={12}
                          fill={darkMode ? '#1c1d22' : '#ffffff'}
                          stroke={strokeHex}
                          strokeWidth={isSelected ? 2 : 1.2}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={10.5}
                          fontWeight={600}
                          fill={darkMode ? '#f4f4f5' : '#27272a'}
                        >
                          {pillText}
                        </text>
                      </>
                    ) : (
                      <circle
                        cx={0}
                        cy={0}
                        r={isSelected ? 6 : 4}
                        fill={darkMode ? '#1c1d22' : '#ffffff'}
                        stroke={strokeHex}
                        strokeWidth={2}
                      />
                    )}
                  </g>
                </g>
              );
            })}

          {/* Live Magnetic Drag Wire when connecting portable ports (works in ANY lens!) */}
          {linkingWire && (
            <path
              d={`M ${linkingWire.startWorld.x} ${linkingWire.startWorld.y} Q ${(linkingWire.startWorld.x + linkingWire.cursorWorld.x) / 2} ${linkingWire.startWorld.y} ${linkingWire.cursorWorld.x} ${linkingWire.cursorWorld.y}`}
              fill="none"
              stroke="#e85d2a"
              strokeWidth={2.5}
              strokeDasharray="6 4"
              strokeLinecap="round"
            />
          )}
        </svg>

        {/* 3. All Non-Frame Meta-Component Cards (viewport-culled for 300+ card smoothness) */}
        {visibleCardNodes.map((node) => {
            const isDimmedByFilter = Boolean(
              matchingNodeIds &&
                isContentMetaNode(node) &&
                !matchingNodeIds.has(node.id),
            );
            const isDimmedByThinkingHover = Boolean(
              thinkingFocusIds && !thinkingFocusIds.has(node.id),
            );
            return (
              <CanvasNodeCard
                key={node.id}
                node={node}
                puzzle={node.puzzleId ? puzzleMap.get(node.puzzleId) : undefined}
                book={node.bookId ? bookMap.get(node.bookId) : undefined}
                tile={node.tileId ? tileMap.get(node.tileId) : undefined}
                plan={node.planId ? planMap.get(node.planId) : undefined}
                darkMode={darkMode}
                lens={lens}
                editMode={editMode}
                isSelected={selectedNodeId === node.id}
                isDragging={draggingNodeId === node.id}
                isDimmed={isDimmedByFilter || isDimmedByThinkingHover}
                isLinkSource={linkingWire?.fromNodeId === node.id}
                isLinkTargetHover={linkingWire?.hoverTargetId === node.id}
                isHighlightedPulse={pulseNodeId === node.id}
                isInlineEditing={inlineEditingNodeId === node.id}
                onSetInlineEditing={(editing) =>
                  setInlineEditingNodeId(editing ? node.id : null)
                }
                onSelect={handleSelectCanvasNode}
                onStartDrag={handleStartNodeDrag}
                onStartResize={handleStartNodeResize}
                onStartRotate={handleStartNodeRotate}
                onStartPortLink={handleStartPortLink}
                onTapConnectTarget={handleTapConnectTarget}
                onUpdateNode={updateSelectedNode}
                onUpdatePuzzleInline={onUpdatePuzzleInline}
                onOpenPuzzleDetail={onOpenPuzzleDetail}
                onOpenBook={onOpenBook}
                onContinueChat={onContinueChat}
                onHoverChange={lens === 'thinking' ? handleThinkingHoverChange : undefined}
              />
            );
          })}

        {/* 4. Freehand Ink & Annotation Strokes Layer (HIDDEN in Thinking Lens so only pure thinking lines stay!) */}
        {lens !== 'thinking' && (
          <svg
            width="1"
            height="1"
            className="absolute top-0 left-0 overflow-visible pointer-events-none"
            style={{ zIndex: 80 }}
          >
            {visibleStrokes.map((stroke) => {
              const delta =
                liveStrokeDelta && liveStrokeDelta.id === stroke.id
                  ? liveStrokeDelta
                  : null;
              const geom = strokeGeometryMap.get(stroke.id);
              const pathD = geom?.pathD ?? buildSmoothStrokePath(stroke.points);
              const arrowD = geom?.arrowD ?? '';
              const isSelected = selectedStrokeId === stroke.id;
              const opacity = stroke.tool === 'highlighter' ? 0.34 : 0.92;

              return (
                <g
                  key={stroke.id}
                  transform={delta ? `translate(${delta.dx}, ${delta.dy})` : undefined}
                >
                  {/* Clickable / draggable stroke hit area in Collage Edit mode */}
                  {lens === 'collage' && editMode && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={Math.max(18, stroke.width + 12)}
                      strokeLinecap="round"
                      style={{ pointerEvents: 'stroke', cursor: 'grab' }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedStrokeId(stroke.id);
                        setSelectedNodeId(null);
                        setSelectedEdgeId(null);
                        safeCapturePointer(viewportRef.current, e.pointerId);
                        interactionRef.current = {
                          kind: 'drag_stroke',
                          strokeId: stroke.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          moved: false,
                        };
                      }}
                    />
                  )}
                  {isSelected && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke="#e85d2a"
                      strokeWidth={stroke.width + 6}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={0.28}
                    />
                  )}
                  <path
                    d={pathD}
                    fill="none"
                    stroke={stroke.color}
                    strokeWidth={stroke.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={opacity}
                    style={{
                      mixBlendMode:
                        stroke.tool === 'highlighter' && !darkMode ? 'multiply' : 'normal',
                    }}
                  />
                  {arrowD && (
                    <path
                      d={arrowD}
                      fill="none"
                      stroke={stroke.color}
                      strokeWidth={stroke.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={opacity}
                    />
                  )}
                </g>
              );
            })}

            {/* Active live stroke currently being drawn */}
            {activeDraftStroke && (
              <g>
                <path
                  d={buildSmoothStrokePath(activeDraftStroke.points)}
                  fill="none"
                  stroke={activeDraftStroke.color}
                  strokeWidth={activeDraftStroke.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={activeDraftStroke.tool === 'highlighter' ? 0.34 : 0.94}
                />
                {activeDraftStroke.tool === 'arrow' &&
                  activeDraftStroke.points.length >= 2 && (
                    <path
                      d={computeArrowHeadPath(
                        activeDraftStroke.points,
                        Math.max(12, activeDraftStroke.width * 3.5),
                      )}
                      fill="none"
                      stroke={activeDraftStroke.color}
                      strokeWidth={activeDraftStroke.width}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
              </g>
            )}
          </svg>
        )}

        {/* 5. Magnetic Smart Alignment Guides (Apple Freeform / Figma snap feedback during card drag) */}
        {smartGuides.length > 0 && (
          <svg
            width="1"
            height="1"
            className="absolute top-0 left-0 overflow-visible pointer-events-none"
            style={{ zIndex: 98 }}
          >
            {smartGuides.map((g, idx) => {
              const sw = Math.max(1, 1.25 / Math.max(0.4, cam.zoom));
              const dash = `${4 / Math.max(0.4, cam.zoom)} ${3 / Math.max(0.4, cam.zoom)}`;
              return g.orientation === 'v' ? (
                <line
                  key={`v-${idx}`}
                  x1={g.pos}
                  y1={g.start}
                  x2={g.pos}
                  y2={g.end}
                  stroke="var(--semantic-focus)"
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  opacity={0.85}
                />
              ) : (
                <line
                  key={`h-${idx}`}
                  x1={g.start}
                  y1={g.pos}
                  x2={g.end}
                  y2={g.pos}
                  stroke="var(--semantic-focus)"
                  strokeWidth={sw}
                  strokeDasharray={dash}
                  opacity={0.85}
                />
              );
            })}
          </svg>
        )}
      </div>

      {/* ---------------- FLOATING CONTEXT POPOVERS (SCREEN SPACE) ---------------- */}

      {/* 0. Unified Screen-Space Card / Sticker / Frame Secondary Toolbar (Never clipped, never zoomed tiny!) */}
      {selectedNode && selectedNodeScreenBox && (() => {
        const isLocked = Boolean(selectedNode.locked);
        const isSticker = selectedNode.type === 'sticker';
        const isFrame = selectedNode.type === 'frame';
        const isContent = isContentMetaNode(selectedNode);
        const nodeScale = selectedNode.scale ?? 1;
        const rot = selectedNode.rotation ?? 0;
        const linkedPuzzle = selectedNode.puzzleId
          ? puzzleMap.get(selectedNode.puzzleId)
          : undefined;
        const maxZ = nodes.reduce((mx, n) => Math.max(mx, n.zIndex || 12), 12);
        const placeAbove = selectedNodeScreenBox.top > 132;
        const barTop = placeAbove
          ? Math.max(58, selectedNodeScreenBox.top - 10)
          : Math.min(viewSize.h - 196, Math.max(66, selectedNodeScreenBox.bottom + 10));
        const anchorLeft =
          viewSize.w < 768
            ? viewSize.w / 2
            : Math.max(240, Math.min(viewSize.w - 240, selectedNodeScreenBox.cx));
        const isEditingThis = inlineEditingNodeId === selectedNode.id;

        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            className={`fixed z-40 -translate-x-1/2 ${
              placeAbove ? '-translate-y-full' : ''
            } max-w-[94vw] overflow-x-auto no-scrollbar px-2.5 py-1.5 rounded-full border backdrop-blur-2xl shadow-xl flex items-center gap-1 transition-opacity duration-150 ${
              isManipulating || Boolean(activeDraftStroke)
                ? 'opacity-0 pointer-events-none'
                : 'opacity-100'
            }`}
            style={{
              left: anchorLeft,
              top: barTop,
              backgroundColor: darkMode
                ? 'rgba(22,22,26,0.95)'
                : 'rgba(255,255,255,0.97)',
              borderColor: isLocked ? 'var(--semantic-lock)' : 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            {/* Pin / Unlock Toggle — ALWAYS visible when locked, or in Edit Mode */}
            {(isLocked || editMode) && (
              <button
                type="button"
                onClick={() => {
                  updateSelectedNode(selectedNode.id, { locked: !isLocked });
                  onToast(isLocked ? '已解锁卡片，可自由移动与调整尺寸' : '已固定卡片位置与尺寸');
                }}
                className="px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 transition shrink-0"
                style={
                  isLocked
                    ? { backgroundColor: 'var(--semantic-lock)', color: '#ffffff' }
                    : { backgroundColor: 'var(--surface-2)', color: 'var(--text)' }
                }
                title={isLocked ? '点击解锁卡片' : '固定卡片防误触'}
              >
                {isLocked ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                <span>{isLocked ? '已固定·解锁' : '固定'}</span>
              </button>
            )}

            {!editMode ? (
              <>
                <span
                  className="px-2 py-0.5 text-[11px] font-medium truncate max-w-[130px] shrink-0"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {getNodeDisplayName(selectedNode)}
                </span>

                {onEnterEditMode && (
                  <button
                    type="button"
                    onClick={() => {
                      playDominoClack(1);
                      onEnterEditMode();
                    }}
                    className="px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 transition active:scale-95"
                    style={{ backgroundColor: '#4f8c66', color: '#ffffff' }}
                    title="进入画布编辑模式，调整配色、尺寸与位置"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>排版编辑</span>
                  </button>
                )}

                {(selectedNode.type === 'note' ||
                  selectedNode.type === 'quote' ||
                  selectedNode.type === 'puzzle' ||
                  selectedNode.type === 'frame') &&
                  onEnterEditMode && (
                    <button
                      type="button"
                      onClick={() => {
                        onEnterEditMode();
                        setInlineEditingNodeId(selectedNode.id);
                      }}
                      className="px-2 py-1 rounded-full text-[11px] font-medium hover:bg-[var(--surface-2)] inline-flex items-center gap-1 shrink-0"
                      title="直接编辑卡片文字"
                    >
                      <span>改字</span>
                    </button>
                  )}
              </>
            ) : (
              <>
                {/* Tone / Sticker Frame Picker */}
                {isSticker ? (
                  <div className="inline-flex items-center gap-0.5 shrink-0">
                    {STICKER_FRAMES.map((sf) => {
                      const active = (selectedNode.stickerFrame || 'cutout') === sf.id;
                      return (
                        <button
                          key={sf.id}
                          type="button"
                          onClick={() =>
                            updateSelectedNode(selectedNode.id, { stickerFrame: sf.id })
                          }
                          className="px-2 py-0.5 rounded-full text-[10.5px] font-medium transition shrink-0"
                          style={{
                            backgroundColor: active ? 'var(--text)' : 'transparent',
                            color: active ? 'var(--surface)' : 'var(--text-muted)',
                          }}
                        >
                          {sf.label}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-1 px-1 shrink-0">
                    {(isFrame ? TONE_KEYS.slice(0, 6) : TONE_KEYS).map((tk) => (
                      <button
                        key={tk}
                        type="button"
                        onClick={() => updateSelectedNode(selectedNode.id, { tone: tk })}
                        className="w-4 h-4 rounded-full border transition hover:scale-115 shrink-0"
                        style={{
                          backgroundColor: isFrame
                            ? CARD_TONES[tk].accent
                            : CARD_TONES[tk].swatch,
                          borderColor:
                            selectedNode.tone === tk
                              ? '#e85d2a'
                              : 'rgba(24,24,27,0.22)',
                        }}
                        title={CARD_TONES[tk].label}
                      />
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowMoreEditTools((v) => !v)}
                  className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                  title="缩放、旋转与图层（手机端收纳在此）"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                  <span>{showMoreEditTools ? '收起工具' : '更多'}</span>
                </button>

                {!isFrame && !isLocked && (!isPhonePortrait || showMoreEditTools) && (
                  <>
                    <span className="w-[1px] h-4 bg-[var(--border-strong)] mx-0.5 shrink-0" />

                    {/* Proportional Scale Stepper */}
                    <div className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded-full bg-black/5 dark:bg-white/10 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedNode(selectedNode.id, {
                            scale: Math.max(0.65, Number((nodeScale - 0.15).toFixed(2))),
                          })
                        }
                        className="p-0.5 rounded-full hover:bg-[var(--surface-2)]"
                        title="缩小尺度"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedNode(selectedNode.id, {
                            scale: 1,
                            width: isSticker ? 210 : 268,
                            height: undefined,
                          })
                        }
                        className="px-1 text-[10.5px] font-mono tabular-nums hover:opacity-75"
                        title="点击重置标准尺寸与自适应高度"
                      >
                        {Math.round(nodeScale * 100)}%
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedNode(selectedNode.id, {
                            scale: Math.min(1.85, Number((nodeScale + 0.15).toFixed(2))),
                          })
                        }
                        className="p-0.5 rounded-full hover:bg-[var(--surface-2)]"
                        title="放大尺度"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Quick Rotate (-15° / 0° / +15°) */}
                    <div className="inline-flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedNode(selectedNode.id, {
                            rotation: ((rot - 15 + 540) % 360) - 180,
                          })
                        }
                        className="p-1 rounded-full hover:bg-[var(--surface-2)]"
                        title="逆时针旋转 15°"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                      {rot !== 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedNode(selectedNode.id, { rotation: 0 })
                          }
                          className="px-1 text-[10px] font-mono tabular-nums rounded-full hover:bg-[var(--surface-2)]"
                          title="点击归零角度"
                        >
                          {rot}°
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedNode(selectedNode.id, {
                            rotation: ((rot + 15 + 540) % 360) - 180,
                          })
                        }
                        className="p-1 rounded-full hover:bg-[var(--surface-2)]"
                        title="顺时针旋转 15°"
                      >
                        <RotateCw className="w-3 h-3" />
                      </button>
                    </div>
                  </>
                )}

                {!isFrame && (!isPhonePortrait || showMoreEditTools) && (
                  <>
                    <span className="w-[1px] h-4 bg-[var(--border-strong)] mx-0.5 shrink-0" />
                    <button
                      type="button"
                      onClick={() => {
                        updateSelectedNode(selectedNode.id, { zIndex: maxZ + 1 });
                        onToast('已置于最顶层');
                      }}
                      className="p-1 rounded-full hover:bg-[var(--surface-2)] shrink-0"
                      title="置顶图层"
                    >
                      <ArrowUpToLine className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        updateSelectedNode(selectedNode.id, { zIndex: 5 });
                        onToast('已置于底层');
                      }}
                      className="p-1 rounded-full hover:bg-[var(--surface-2)] shrink-0"
                      title="置底图层"
                    >
                      <ArrowDownToLine className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}

                {isContent && (
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      handleStartPortLink(e, selectedNode, 'right');
                    }}
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                    title="拖拽或点击建立思路连线"
                  >
                    <Link2 className="w-3 h-3" style={{ color: '#e85d2a' }} />
                    <span>连线</span>
                  </button>
                )}

                {(selectedNode.type === 'note' ||
                  selectedNode.type === 'quote' ||
                  selectedNode.type === 'puzzle' ||
                  selectedNode.type === 'frame') && (
                  <button
                    type="button"
                    onClick={() =>
                      setInlineEditingNodeId(isEditingThis ? null : selectedNode.id)
                    }
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                    style={
                      isEditingThis
                        ? { backgroundColor: 'var(--brand)', color: 'var(--brand-ink)' }
                        : undefined
                    }
                    title={isEditingThis ? '完成文字编辑' : '原位编辑文字'}
                  >
                    <Pencil className="w-3 h-3" />
                    <span>{isEditingThis ? '完成' : '编辑'}</span>
                  </button>
                )}

                {(selectedNode.type === 'note' ||
                  selectedNode.type === 'quote' ||
                  selectedNode.type === 'sticker') && (
                  <button
                    type="button"
                    onClick={() => duplicateCanvasNode(selectedNode)}
                    className="p-1 rounded-full hover:bg-[var(--surface-2)] shrink-0"
                    title="快速复制一份"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}

            {/* Shared Contextual Actions (work in both Browse & Edit mode) */}
            {selectedNode.type === 'puzzle' && linkedPuzzle && (
              <button
                type="button"
                onClick={() => onOpenPuzzleDetail(linkedPuzzle)}
                className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                title="打开拼图完整详情与原文引用"
              >
                <ExternalLink className="w-3 h-3" />
                <span>详情</span>
              </button>
            )}
            {selectedNode.type === 'book' && selectedNode.bookId && (
              <button
                type="button"
                onClick={() => onOpenBook(selectedNode.bookId!)}
                className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                title="前往阅读这本书"
              >
                <BookOpen className="w-3 h-3" />
                <span>阅读</span>
              </button>
            )}
            {selectedNode.type === 'ai_chat' && (
              <button
                type="button"
                onClick={() => onContinueChat(selectedNode)}
                className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                title="基于此对话继续追问"
              >
                <MessageSquarePlus className="w-3 h-3" />
                <span>续聊</span>
              </button>
            )}
            {selectedNode.type === 'domino' && (
              <button
                type="button"
                onClick={() =>
                  updateSelectedNode(selectedNode.id, {
                    flipped: !selectedNode.flipped,
                  })
                }
                className="px-2 py-0.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)] shrink-0"
                title="翻转骨牌查看背面拼图"
              >
                <RefreshCw className="w-3 h-3" />
                <span>翻面</span>
              </button>
            )}

            {editMode && !isLocked && (
              <button
                type="button"
                onClick={() => {
                  onDeleteNode(selectedNode.id);
                  setSelectedNodeId(null);
                }}
                className="p-1 rounded-full hover:bg-red-500/10 shrink-0"
                style={{ color: 'var(--semantic-danger)' }}
                title={
                  selectedNode.type === 'puzzle'
                    ? '从画幕移除（保留原拼图记录）'
                    : isFrame
                      ? '删除画框（保留内部卡片）'
                      : '删除此卡片'
                }
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              className="p-1 rounded-full hover:bg-[var(--surface-2)] shrink-0 opacity-65 hover:opacity-100"
              title="收起卡片操作栏"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })()}

      {/* A. Smart Annotation-to-Card Link Prompt (when drawing a stroke between 2 cards!) */}
      {smartLinkCandidate && lens === 'annotate' && (() => {
        const pos = worldToScreen(
          smartLinkCandidate.midWorld.x,
          smartLinkCandidate.midWorld.y,
        );
        const clampedX = Math.max(170, Math.min(viewSize.w - 170, pos.x));
        const clampedY = Math.max(84, Math.min(viewSize.h - 210, pos.y));
        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed z-40 -translate-x-1/2 -translate-y-full px-3 py-2 rounded-2xl border backdrop-blur-2xl shadow-xl flex flex-wrap items-center gap-2 max-w-[92vw]"
            style={{
              left: clampedX,
              top: clampedY - 12,
              backgroundColor: darkMode
                ? 'rgba(24,24,28,0.95)'
                : 'rgba(255,255,255,0.97)',
              borderColor: '#e85d2a',
            }}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: '#e85d2a' }} />
            <span className="text-[11px] font-medium">
              手绘连接「{smartLinkCandidate.fromLabel.slice(0, 10)}」⇄「
              {smartLinkCandidate.toLabel.slice(0, 10)}」
            </span>
            <button
              type="button"
              onClick={() => {
                createThinkingEdge(
                  smartLinkCandidate.fromNode.id,
                  smartLinkCandidate.toNode.id,
                  {
                    directed: smartLinkCandidate.directed,
                    label: smartLinkCandidate.isCrossBook ? '跨书呼应' : '手绘关联',
                    color: smartLinkCandidate.isCrossBook ? 'lilac' : 'coral',
                  },
                );
                onDeleteStroke(smartLinkCandidate.strokeId);
                setSmartLinkCandidate(null);
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold transition active:scale-95"
              style={{ backgroundColor: '#e85d2a', color: '#fff' }}
            >
              转为思路连线
            </button>
            <button
              type="button"
              onClick={() => setSmartLinkCandidate(null)}
              className="px-2 py-1 rounded-full text-[11px] hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--text-muted)' }}
            >
              仅留手绘
            </button>
          </div>
        );
      })()}

      {/* B. Selected Thinking Edge Inspector (Thinking Lens) */}
      {selectedEdge && selectedEdgeMidScreen && lens === 'thinking' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed z-40 -translate-x-1/2 p-3 rounded-2xl border backdrop-blur-2xl shadow-xl space-y-2.5 w-72 max-w-[92vw]"
          style={{
            left: Math.max(150, Math.min(viewSize.w - 150, selectedEdgeMidScreen.x)),
            top: Math.max(70, Math.min(viewSize.h - 250, selectedEdgeMidScreen.y + 18)),
            backgroundColor: darkMode
              ? 'rgba(22,22,26,0.96)'
              : 'rgba(255,255,255,0.97)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold inline-flex items-center gap-1">
              <Link2 className="w-3.5 h-3.5" style={{ color: '#816eb5' }} />
              <span>编辑思路连线</span>
            </span>
            <button
              type="button"
              onClick={() => setSelectedEdgeId(null)}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <input
            value={selectedEdge.label ?? ''}
            onChange={(e) =>
              onUpsertEdge({ ...selectedEdge, label: e.target.value })
            }
            placeholder="输入关系词（如：互为印证、反驳）"
            className="input-field w-full px-2.5 py-1.5 rounded-xl text-xs"
          />

          <div className="flex flex-wrap gap-1">
            {EDGE_RELATION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onUpsertEdge({ ...selectedEdge, label: preset })}
                className="px-2 py-0.5 rounded-full text-[10px] border transition"
                style={{
                  borderColor:
                    selectedEdge.label === preset
                      ? 'var(--text)'
                      : 'var(--border)',
                  backgroundColor:
                    selectedEdge.label === preset
                      ? 'var(--text)'
                      : 'transparent',
                  color:
                    selectedEdge.label === preset
                      ? 'var(--surface)'
                      : 'var(--text-muted)',
                }}
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
            {/* Colors */}
            <div className="flex items-center gap-1">
              {(Object.keys(EDGE_COLORS) as CanvasEdgeColor[]).map((ck) => (
                <button
                  key={ck}
                  type="button"
                  onClick={() => onUpsertEdge({ ...selectedEdge, color: ck })}
                  className="w-4 h-4 rounded-full border transition hover:scale-110"
                  style={{
                    backgroundColor: darkMode
                      ? EDGE_COLORS[ck].dark
                      : EDGE_COLORS[ck].light,
                    borderColor:
                      selectedEdge.color === ck ? 'var(--text)' : 'transparent',
                  }}
                  title={EDGE_COLORS[ck].label}
                />
              ))}
            </div>

            {/* Line style + Arrow + Delete */}
            <div className="flex items-center gap-1">
              {(['solid', 'dashed', 'dotted'] as CanvasEdgeStyle[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => onUpsertEdge({ ...selectedEdge, style: st })}
                  className="px-1.5 py-0.5 rounded-lg text-[10px]"
                  style={{
                    backgroundColor:
                      selectedEdge.style === st ? 'var(--surface-2)' : 'transparent',
                    fontWeight: selectedEdge.style === st ? 600 : 400,
                  }}
                >
                  {st === 'solid' ? '实' : st === 'dashed' ? '虚' : '点'}
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  onUpsertEdge({
                    ...selectedEdge,
                    directed: !selectedEdge.directed,
                  })
                }
                className="p-1 rounded-lg"
                style={{
                  backgroundColor: selectedEdge.directed
                    ? 'var(--surface-2)'
                    : 'transparent',
                }}
                title="开关方向箭头"
              >
                <ArrowRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteEdge(selectedEdge.id);
                  setSelectedEdgeId(null);
                }}
                className="p-1 rounded-lg hover:bg-red-500/10"
                style={{ color: '#d64545' }}
                title="删除此连线"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* C. Selected Ink Stroke Mini-Bar (Collage Mode — move, recolor, or delete a stroke!) */}
      {selectedStroke && lens === 'collage' && (() => {
        const mid =
          selectedStroke.points[Math.floor(selectedStroke.points.length / 2)] ?? {
            x: 0,
            y: 0,
          };
        const pos = worldToScreen(mid.x, mid.y);
        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed z-40 -translate-x-1/2 -translate-y-full px-2.5 py-1.5 rounded-full border backdrop-blur-2xl shadow-lg flex items-center gap-1.5"
            style={{
              left: Math.max(120, Math.min(viewSize.w - 120, pos.x)),
              top: Math.max(64, Math.min(viewSize.h - 180, pos.y - 16)),
              backgroundColor: darkMode
                ? 'rgba(24,24,28,0.95)'
                : 'rgba(255,255,255,0.96)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <span className="text-[10px] font-mono opacity-60 pr-1">手绘笔迹</span>
            <button
              type="button"
              onClick={() => {
                if (selectedStroke.points.length === 0) return;
                const xs = selectedStroke.points.map((p) => p.x);
                const ys = selectedStroke.points.map((p) => p.y);
                const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
                const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
                onUpsertStroke({
                  ...selectedStroke,
                  width: Math.max(1.5, Number((selectedStroke.width * 0.85).toFixed(1))),
                  points: selectedStroke.points.map((p) => ({
                    ...p,
                    x: Math.round((cx + (p.x - cx) * 0.85) * 10) / 10,
                    y: Math.round((cy + (p.y - cy) * 0.85) * 10) / 10,
                  })),
                });
              }}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              title="缩小笔迹尺度"
            >
              <Minus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (selectedStroke.points.length === 0) return;
                const xs = selectedStroke.points.map((p) => p.x);
                const ys = selectedStroke.points.map((p) => p.y);
                const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
                const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
                onUpsertStroke({
                  ...selectedStroke,
                  width: Math.min(36, Number((selectedStroke.width * 1.18).toFixed(1))),
                  points: selectedStroke.points.map((p) => ({
                    ...p,
                    x: Math.round((cx + (p.x - cx) * 1.18) * 10) / 10,
                    y: Math.round((cy + (p.y - cy) * 1.18) * 10) / 10,
                  })),
                });
              }}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              title="放大笔迹尺度"
            >
              <Plus className="w-3 h-3" />
            </button>
            <span className="w-[1px] h-3.5 bg-[var(--border-strong)] mx-0.5" />
            {INK_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() =>
                  onUpsertStroke({ ...selectedStroke, color: c.hex })
                }
                className="w-3.5 h-3.5 rounded-full border"
                style={{
                  backgroundColor: c.hex,
                  borderColor:
                    selectedStroke.color === c.hex ? 'var(--text)' : 'transparent',
                }}
                title={c.label}
              />
            ))}
            <button
              type="button"
              onClick={() => {
                onDeleteStroke(selectedStroke.id);
                setSelectedStrokeId(null);
              }}
              className="p-1 rounded-full hover:bg-red-500/10 ml-0.5"
              style={{ color: '#d64545' }}
              title="删除笔迹"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        );
      })()}

      {/* D. Slim Ink Palette Floating Above Bottom Console when in Annotation Lens */}
      {lens === 'annotate' && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className={`fixed left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full border backdrop-blur-md shadow-lg max-w-[94vw] overflow-x-auto no-scrollbar transition-opacity duration-150 ${
            activeDraftStroke ? 'opacity-15 pointer-events-none' : 'opacity-100'
          }`}
          style={{
            bottom: 'var(--dock-clearance-2)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--panel-shadow), var(--rim)',
          }}
        >
          {(
            [
              { id: 'pen', label: '钢笔', icon: PenTool },
              { id: 'highlighter', label: '荧光', icon: Highlighter },
              { id: 'arrow', label: '箭头', icon: ArrowRight },
              { id: 'eraser', label: '橡皮', icon: Eraser },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = inkMode === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setInkMode(id)}
                className="px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition shrink-0"
                style={{
                  backgroundColor: active ? 'var(--text)' : 'transparent',
                  color: active ? 'var(--surface)' : 'var(--text-muted)',
                }}
              >
                <Icon className="w-3 h-3" />
                <span>{label}</span>
              </button>
            );
          })}

          <span className="w-[1px] h-4 bg-[var(--border-strong)] mx-0.5 shrink-0" />

          {INK_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setInkColor(c.hex);
                if (inkMode === 'eraser') setInkMode('pen');
              }}
              className="w-4 h-4 rounded-full border shrink-0 transition hover:scale-115"
              style={{
                backgroundColor: c.hex,
                borderColor: inkColor === c.hex ? 'var(--text)' : 'rgba(0,0,0,0.15)',
                transform: inkColor === c.hex ? 'scale(1.18)' : undefined,
              }}
              title={c.label}
            />
          ))}

          <span className="w-[1px] h-4 bg-[var(--border-strong)] mx-0.5 shrink-0" />

          {[2, 3.5, 6].map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setInkWidth(w)}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0"
              style={{
                backgroundColor: inkWidth === w ? 'var(--surface-2)' : 'transparent',
              }}
              title={`粗细 ${w}`}
            >
              <span
                className="rounded-full"
                style={{
                  width: Math.max(4, w * 1.8),
                  height: Math.max(4, w * 1.8),
                  backgroundColor: inkColor,
                }}
              />
            </button>
          ))}

          {strokes.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => {
                  const last = strokes[strokes.length - 1];
                  if (last) onDeleteStroke(last.id);
                }}
                className="p-1.5 rounded-full hover:bg-[var(--surface-2)] shrink-0"
                title="撤销上一笔 (Ctrl+Z)"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onClearAllStrokes}
                className="p-1.5 rounded-full hover:bg-red-500/10 shrink-0"
                style={{ color: '#d64545' }}
                title="清空全部手写笔迹"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      )}

      {/* E. Minimal Hardware Undo/Redo + Zoom & Recenter Pill (top-right on narrow mobile & landscape so bottom console & dock stay 100% clear; bottom-right on tablet/desktop) */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className={`fixed z-20 flex items-center gap-0.5 px-1.5 py-1 rounded-full border backdrop-blur-md text-[10.5px] font-mono tabular-nums ${
          landscapeActive
            ? ''
            : 'right-3 sm:right-5 top-[54px] md:top-auto md:bottom-[20px]'
        } transition-opacity duration-150 ${
          keyboardOpen || isManipulating || Boolean(activeDraftStroke)
            ? 'opacity-0 pointer-events-none'
            : 'opacity-100'
        }`}
        style={{
          ...(landscapeActive
            ? {
                top: '14px',
                right: 'max(var(--safe-bottom), 14px)',
              }
            : {
                marginTop: 'var(--safe-top)',
                marginBottom: 'var(--safe-bottom)',
              }),
          backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--panel-shadow), var(--rim)',
        }}
      >
        {onUndo && (
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            className="hit-expand w-7 h-7 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center disabled:opacity-30 transition"
            title="撤销上一步 (Ctrl/Cmd+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
        )}
        {onRedo && (
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            className="hit-expand w-7 h-7 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center disabled:opacity-30 transition"
            title="重做 (Ctrl/Cmd+Shift+Z)"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        )}
        {(onUndo || onRedo) && (
          <span className="w-[1px] h-3.5 bg-[var(--border-strong)] mx-0.5" />
        )}
        <button
          type="button"
          onClick={() =>
            setCam((p) => ({ ...p, zoom: Math.max(0.35, Number((p.zoom - 0.15).toFixed(2))) }))
          }
          className="hit-expand w-7 h-7 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center"
          title="缩小画幕"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <span className="px-1.5 opacity-75">{Math.round(cam.zoom * 100)}%</span>
        <button
          type="button"
          onClick={() =>
            setCam((p) => ({ ...p, zoom: Math.min(2.0, Number((p.zoom + 0.15).toFixed(2))) }))
          }
          className="hit-expand w-7 h-7 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center"
          title="放大画幕"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={fitAll}
          className="hit-expand w-7 h-7 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center"
          title="总览归位"
        >
          <Compass className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setCoachOpen(true)}
          className="hit-expand w-7 h-7 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center"
          title="画布怎么玩"
          aria-label="查看画布使用指引"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </button>
        {isPhonePortrait && !landscapeActive && (
          <button
            type="button"
            onClick={toggleLandscape}
            className="hit-expand h-7 px-2 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center gap-1"
            title="横屏浏览"
            aria-label="横屏浏览"
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span className="text-[10px]">横屏</span>
          </button>
        )}
      </div>

      {/* Empty Canvas Gentle Invitation with 1-Tap Quick Starters */}
      {nodes.length === 0 && (
        <div
          className={`pointer-events-none fixed inset-0 flex flex-col items-center justify-center text-center px-6 ${
            landscapeActive ? 'pb-6' : 'pb-24'
          }`}
        >
          <p className="font-editorial text-base font-semibold tracking-tight">
            灵感画布已就绪
          </p>
          <p
            className="text-xs max-w-xs mt-1.5 leading-relaxed"
            style={{ color: 'var(--text-muted)' }}
          >
            像贴便利贴一样把读书便签、金句、书封和 AI 思考拼图摆在一起。
          </p>
          <div
            className="pointer-events-auto mt-4 flex flex-wrap items-center justify-center gap-2"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                const c = getViewportCenterWorld();
                createNoteAt(c.x, c.y);
              }}
              className="btn-brand px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>写第一张便签</span>
            </button>
            <button
              type="button"
              onClick={() => setCoachOpen(true)}
              className="btn-ghost px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 active:scale-95 transition"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 88%, transparent)',
              }}
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span>画布怎么玩</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
