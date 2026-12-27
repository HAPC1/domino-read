import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Image as ImageIcon,
  List,
  MessageCircle,
  Mic,
  MicOff,
  Moon,
  Pause,
  PenTool,
  Play,
  Puzzle as PuzzleIcon,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { MysticGlyphIcon } from '../../components/MysticGlyphs';
import { ReaderCoach } from '../../components/ReaderCoach';
import { pickMysticGlyph } from '../../utils/mysticGlyphs';
import {
  PuzzleDropSealOverlay,
  type SealedPuzzleCeremony,
} from '../../components/PuzzleDropSealOverlay';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { db } from '../../db/schema';
import {
  appendChatTurns,
  appendHighlight,
  awardPageWordsIdempotent,
  type BookHighlightEntry,
  getHighlightsByBook,
  getOrCreateTodaySnapshot,
  recordReadingSeconds,
  recordReadingWords,
  removeHighlightFromSnapshot,
  savePuzzleAndLinkDomino,
  sealChatTurnsIntoPuzzle,
} from '../../db/repository';
import {
  createAITurnId,
  distillPuzzleFromChat,
  generateChapterOutline,
  requestChatCompletionStream,
  requestEmbeddings,
  type StreamMetrics,
} from '../../services/ai';
import {
  buildCompanionSystemPrompt,
  COMPANION_PERSONAS,
  verifyCitationGrounding,
} from '../../services/aiPrompts';
import { cloud, CloudError, rebuildChaptersFromText } from '../../services/cloudSync';
import { indexBookInBackground, routeAndRetrieve } from '../../services/rag';
import { playDominoClack, playPageTurnSound } from '../../services/sound';
import { copyTextSafely } from '../../utils/clipboard';
import { buildBookChunks } from '../../workers/ragWorker';
import {
  type PageMode,
  type PaperTheme,
  useAppStore,
} from '../../store/useAppStore';
import type {
  BookBookmark,
  BookChapterOutline,
  BookRecord,
  ChatTurnSnapshot,
  HighlightColor,
  InkStrokeRecord,
  Puzzle,
  PuzzleCitation,
} from '../../types/domino';
import {
  createId,
  formatDateKey,
  formatDateTime,
  formatTimeOnly,
} from '../../utils/date';
import {
  captureTextQuoteContext,
  findTextQuoteInParagraph,
} from '../../utils/textAnchor';
import { sanitizeImageDataUrl } from '../../utils/sanitize';
import { tokenizeText } from '../../utils/tokenizer';
import { VirtualScrollParagraphs } from './VirtualScrollParagraphs';

const BookEpiloguePuzzlePage = lazy(() =>
  import('./BookEpiloguePuzzlePage').then((m) => ({
    default: m.BookEpiloguePuzzlePage,
  })),
);
const TouchAnnotationLayer = lazy(() =>
  import('./TouchAnnotationLayer').then((m) => ({
    default: m.TouchAnnotationLayer,
  })),
);

const EMPTY_STROKES: InkStrokeRecord[] = [];

interface ReaderViewProps {
  onWordsUpdated: () => Promise<void>;
}

const HIGHLIGHT_COLORS: Array<{
  key: HighlightColor;
  label: string;
  swatch: string;
}> = [
  { key: 'amber', label: '奶油黄', swatch: '#e6c982' },
  { key: 'sage', label: '抹茶绿', swatch: '#8fb89d' },
  { key: 'sky', label: '雾霾蓝', swatch: '#8ab4d8' },
  { key: 'rose', label: '蜜桃粉', swatch: '#dfa197' },
];

const PAPER_THEMES: Array<{
  key: PaperTheme;
  label: string;
  bg: string;
  fg: string;
}> = [
  { key: 'snow', label: '纯棉白', bg: '#FAF8F4', fg: '#1C1A18' },
  { key: 'fog', label: '宣纸石', bg: '#F1EDE5', fg: '#24211E' },
  { key: 'sage', label: '尤加利', bg: '#E7ECE6', fg: '#1F2A23' },
  { key: 'parchment', label: '温润宣', bg: '#EFE6D5', fg: '#29221B' },
  { key: 'ink', label: '静夜墨', bg: '#151311', fg: '#E6DFD4' },
];

const PAGE_MODES: Array<{ key: PageMode; label: string }> = [
  { key: 'curl', label: '仿真卷页' },
  { key: 'slide', label: '覆盖平移' },
  { key: 'scroll', label: '上下滚动' },
];

const SPREAD_GAP = 64;
const SINGLE_GAP = 32;

function getNowClock(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function extractHighlightSegments(rawText: string): string[] {
  const cleaned = rawText.replace(/\u00a0/g, ' ').trim();
  if (!cleaned) return [];
  if (!/[\r\n]/.test(cleaned)) return [cleaned];
  return cleaned
    .split(/\r?\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

interface CompiledHighlightSegment {
  text: string;
  firstToken: string;
  regex: RegExp | null;
}

interface CompiledHighlight {
  entry: BookHighlightEntry;
  segments: CompiledHighlightSegment[];
}

function compileChapterHighlights(
  highlights: BookHighlightEntry[],
): CompiledHighlight[] {
  const compiled: CompiledHighlight[] = [];
  for (const h of highlights) {
    if (!h.text || h.text.trim().length < 2) continue;
    const rawSegs = extractHighlightSegments(h.text);
    const segments: CompiledHighlightSegment[] = [];
    for (const seg of rawSegs) {
      const trimmed = seg.trim();
      if (trimmed.length < 2) continue;
      const parts = trimmed.split(/\s+/).filter(Boolean);
      const firstToken = parts[0] || trimmed.slice(0, 2);
      let regex: RegExp | null = null;
      if (parts.length > 1) {
        try {
          const escapedParts = parts.map((part) =>
            part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          );
          regex = new RegExp(escapedParts.join('\\s*'));
        } catch {
          regex = null;
        }
      }
      segments.push({ text: seg, firstToken, regex });
    }
    if (segments.length > 0) {
      compiled.push({ entry: h, segments });
    }
  }
  return compiled;
}

function findCompiledSegmentRangeInParagraph(
  paragraph: string,
  segment: CompiledHighlightSegment,
  fromIndex: number,
): { start: number; end: number } | null {
  const exactIdx = paragraph.indexOf(segment.text, fromIndex);
  if (exactIdx !== -1) {
    return { start: exactIdx, end: exactIdx + segment.text.length };
  }

  // Fast literal pre-check: skip regex execution completely if the first token isn't even present
  if (!segment.regex) return null;
  if (segment.firstToken.length >= 2 && paragraph.indexOf(segment.firstToken, fromIndex) === -1) {
    return null;
  }

  const slice = fromIndex === 0 ? paragraph : paragraph.slice(fromIndex);
  const match = segment.regex.exec(slice);
  if (match && match[0].length >= 2) {
    const start = fromIndex + match.index;
    return { start, end: start + match[0].length };
  }
  return null;
}

function renderParagraphWithHighlights(
  paragraph: string,
  compiledHighlights: CompiledHighlight[],
  onClickHighlight: (entry: BookHighlightEntry) => void,
  paragraphIndex?: number,
): React.ReactNode {
  if (compiledHighlights.length === 0) return paragraph;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < paragraph.length) {
    let bestMatch: {
      start: number;
      end: number;
      entry: BookHighlightEntry;
    } | null = null;

    for (const ch of compiledHighlights) {
      for (const seg of ch.segments) {
        const range =
          findTextQuoteInParagraph(
            paragraph,
            {
              quote: seg.text,
              prefix: ch.entry.prefix,
              suffix: ch.entry.suffix,
              paragraphIndex: ch.entry.paragraphIndex,
            },
            cursor,
            paragraphIndex,
          ) ??
          (typeof ch.entry.paragraphIndex === 'number' &&
          typeof paragraphIndex === 'number' &&
          ch.entry.paragraphIndex !== paragraphIndex
            ? null
            : findCompiledSegmentRangeInParagraph(paragraph, seg, cursor));
        if (range) {
          const matchLen = range.end - range.start;
          if (
            !bestMatch ||
            range.start < bestMatch.start ||
            (range.start === bestMatch.start &&
              matchLen > bestMatch.end - bestMatch.start)
          ) {
            bestMatch = { start: range.start, end: range.end, entry: ch.entry };
          }
        }
      }
    }

    if (!bestMatch) {
      if (cursor === 0) return paragraph;
      nodes.push(paragraph.slice(cursor));
      break;
    }

    if (bestMatch.start > cursor) {
      nodes.push(paragraph.slice(cursor, bestMatch.start));
    }

    const matchedEntry = bestMatch.entry;
    const colorClass = `hl-${matchedEntry.color || 'amber'}`;
    nodes.push(
      <mark
        key={`hl-${keyIdx++}-${matchedEntry.id}`}
        className={`hl-mark ${colorClass}`}
        onClick={(e) => {
          e.stopPropagation();
          onClickHighlight(matchedEntry);
        }}
        title="点击查看或管理此高亮"
      >
        {paragraph.slice(bestMatch.start, bestMatch.end)}
      </mark>,
    );

    cursor = bestMatch.end;
  }

  return nodes;
}

export const ReaderView = memo(function ReaderView({ onWordsUpdated }: ReaderViewProps) {
  const {
    activeBookId,
    setActiveBookId,
    setTab,
    darkMode,
    toggleDarkMode,
    fontSize,
    setFontSize,
    fontStyle,
    toggleFontStyle,
    lineHeight,
    setLineHeight,
    paragraphGap,
    setParagraphGap,
    pageMarginX,
    setPageMarginX,
    pageMode,
    setPageMode,
    paperTheme,
    setPaperTheme,
    readerBrightness,
    setReaderBrightness,
    eyeCareWarmth,
    toggleEyeCareWarmth,
    twoPageSpread,
    toggleTwoPageSpread,
    showParaBubbles,
    toggleShowParaBubbles,
    aiConfig,
    readingSkills,
    continuationQuote,
    setContinuationQuote,
    pendingReaderJump,
    setPendingReaderJump,
    showToast,
    capabilities,
  } = useAppStore(
    useShallow((s) => ({
      activeBookId: s.activeBookId,
      setActiveBookId: s.setActiveBookId,
      setTab: s.setTab,
      darkMode: s.darkMode,
      toggleDarkMode: s.toggleDarkMode,
      fontSize: s.fontSize,
      setFontSize: s.setFontSize,
      fontStyle: s.fontStyle,
      toggleFontStyle: s.toggleFontStyle,
      lineHeight: s.lineHeight,
      setLineHeight: s.setLineHeight,
      paragraphGap: s.paragraphGap,
      setParagraphGap: s.setParagraphGap,
      pageMarginX: s.pageMarginX,
      setPageMarginX: s.setPageMarginX,
      pageMode: s.pageMode,
      setPageMode: s.setPageMode,
      paperTheme: s.paperTheme,
      setPaperTheme: s.setPaperTheme,
      readerBrightness: s.readerBrightness,
      setReaderBrightness: s.setReaderBrightness,
      eyeCareWarmth: s.eyeCareWarmth,
      toggleEyeCareWarmth: s.toggleEyeCareWarmth,
      twoPageSpread: s.twoPageSpread,
      toggleTwoPageSpread: s.toggleTwoPageSpread,
      showParaBubbles: s.showParaBubbles,
      toggleShowParaBubbles: s.toggleShowParaBubbles,
      aiConfig: s.aiConfig,
      readingSkills: s.readingSkills,
      continuationQuote: s.continuationQuote,
      setContinuationQuote: s.setContinuationQuote,
      pendingReaderJump: s.pendingReaderJump,
      setPendingReaderJump: s.setPendingReaderJump,
      showToast: s.showToast,
      capabilities: s.capabilities,
    })),
  );

  // v1.8 P2：普通用户且开启每日限额时，在 AI 抽屉顶部显示今日剩余次数
  const cloudRemaining =
    capabilities && capabilities.role === 'user' && capabilities.ai.daily_limit > 0
      ? Math.max(0, capabilities.ai.daily_limit - capabilities.ai.daily_used)
      : null;

  const refreshCloudCapabilities = useCallback(() => {
    if (!cloud.loggedIn) return;
    void cloud
      .capabilities()
      .then((caps) => useAppStore.getState().setCapabilities(caps))
      .catch(() => undefined);
  }, []);

  const [book, setBook] = useState<BookRecord | null>(null);
  const [bookHighlights, setBookHighlights] = useState<BookHighlightEntry[]>([]);
  const [bookPuzzles, setBookPuzzles] = useState<Puzzle[]>([]);
  const [clockText, setClockText] = useState(getNowClock);

  // Viewport & responsive 2-page spread state
  const [isWideViewport, setIsWideViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : false,
  );
  const [isPhoneViewport, setIsPhoneViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [pageWidth, setPageWidth] = useState(0);
  const [pageHeight, setPageHeight] = useState(0);
  const [curlAnim, setCurlAnim] = useState<'next' | 'prev' | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  // WeRead-style 2-level HUD & drawers
  const [showHud, setShowHud] = useState(false);
  const [hydratingCloudText, setHydratingCloudText] = useState(false);
  const [hudPanel, setHudPanel] = useState<'progress' | 'brightness' | 'typography'>('progress');
  const [showToc, setShowToc] = useState(false);
  const [tocTab, setTocTab] = useState<'chapters' | 'bookmarks' | 'highlights' | 'puzzles'>('chapters');
  const [tocReversed, setTocReversed] = useState(false);
  const [showBookSearch, setShowBookSearch] = useState(false);
  const [bookSearchQuery, setBookSearchQuery] = useState('');
  const [showEpilogue, setShowEpilogue] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const [annotateMode, setAnnotateMode] = useState(false);

  // Auto-Reading (Readest / WeRead style): timed page-turn & smooth rAF auto-scroll
  const [autoReadMode, setAutoReadMode] = useState<'off' | 'page' | 'scroll'>('off');
  const [autoPageSec, setAutoPageSec] = useState(12);
  const [autoScrollSpeed, setAutoScrollSpeed] = useState(48);
  const [autoPaused, setAutoPaused] = useState(false);
  const [autoResetSeq, setAutoResetSeq] = useState(0);
  const autoScrollCarryRef = useRef(0);
  const selectedQuoteMetaRef = useRef<{ paragraphIndex?: number; charOffset?: number }>({});
  const [expandedOutlineIds, setExpandedOutlineIds] = useState<Set<string>>(new Set());
  const [generatingOutlineIds, setGeneratingOutlineIds] = useState<Set<string>>(new Set());
  const [batchOutlineProgress, setBatchOutlineProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const outlineAbortRef = useRef<AbortController | null>(null);

  // Citation jump return anchor ("↩ 返回第 X 章")
  const [returnAnchor, setReturnAnchor] = useState<{
    chapterIndex: number;
    pageIndex: number;
    chapterTitle: string;
  } | null>(null);

  // Selection, highlight & private paragraph bubble state
  const [selectedQuote, setSelectedQuote] = useState('');
  const [selectionSide, setSelectionSide] = useState<'left' | 'right'>('left');
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('amber');
  const [inspectedHighlight, setInspectedHighlight] =
    useState<BookHighlightEntry | null>(null);
  const [showNoteComposer, setShowNoteComposer] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [inspectedBubble, setInspectedBubble] = useState<{
    notes: BookHighlightEntry[];
    puzzles: Puzzle[];
  } | null>(null);

  // Smart Page-Over AI Companion state ('left' | 'right' | 'float' | 'bottom' | null) + drag resize
  const [aiPanelSide, setAiPanelSide] = useState<'left' | 'right' | 'float' | 'bottom' | null>(null);

  useEffect(() => {
    if (aiPanelSide) refreshCloudCapabilities();
  }, [aiPanelSide, refreshCloudCapabilities]);
  const [aiWidthPct, setAiWidthPct] = useState(48);
  const [aiHeightVh, setAiHeightVh] = useState(66);
  const resizingRef = useRef<{
    axis: 'x' | 'y';
    startPos: number;
    startVal: number;
    invert: boolean;
  } | null>(null);
  const [activeQuoteForAI, setActiveQuoteForAI] = useState('');
  const [chatHistory, setChatHistory] = useState<ChatTurnSnapshot[]>([]);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [bookPersonaOverride, setBookPersonaOverride] = useState<
    'socratic' | 'editor' | 'feynman' | 'literary' | null
  >(null);
  const [bookAntiSpoilerOverride, setBookAntiSpoilerOverride] = useState<boolean | null>(
    null,
  );
  const [steeringBias, setSteeringBias] = useState<'shorter' | 'sharper' | null>(null);

  useEffect(() => {
    setBookPersonaOverride(null);
    setBookAntiSpoilerOverride(null);
    setSteeringBias(null);
    setStreamingReasoning('');
  }, [activeBookId]);
  const [chatInput, setChatInput] = useState('');
  const [interimChatVoice, setInterimChatVoice] = useState('');
  const [sending, setSending] = useState(false);

  const aiVoice = useVoiceInput({
    onTranscript: (text) =>
      setChatInput((prev) => (prev ? `${prev} ${text}` : text)),
    onInterim: setInterimChatVoice,
    onError: (msg) => showToast(msg),
  });

  const noteVoice = useVoiceInput({
    onTranscript: (text) =>
      setNoteDraft((prev) => (prev ? `${prev} ${text}` : text)),
    onError: (msg) => showToast(msg),
  });
  const [savingPuzzle, setSavingPuzzle] = useState(false);
  const [sealedCeremony, setSealedCeremony] =
    useState<SealedPuzzleCeremony | null>(null);
  const [unsavedTurns, setUnsavedTurns] = useState(0);
  const [pendingScrollTarget, setPendingScrollTarget] = useState<{
    chapterIndex: number;
    paraIndex: number;
  } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeTocRowRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    lockedAxis: 'x' | 'y' | null;
  } | null>(null);
  const justSwipedRef = useRef(false);
  const swipeResetTimerRef = useRef<number | null>(null);
  const awardedPagesRef = useRef<Set<string>>(new Set());
  const awardedWordsByChapterRef = useRef<Map<string, number>>(new Map());
  const pendingLastPageRef = useRef(false);
  const pendingRestorePageRef = useRef<number | null>(null);
  const pendingRestoreParaRef = useRef<number | null>(null);
  const hasRestoredInitialPosRef = useRef(false);
  const visibleParaAnchorRef = useRef<number | null>(null);
  const hydratedBookIdRef = useRef<string | null>(null);
  const loadedChatBookIdRef = useRef<string | null>(null);
  const [fontsVersion, setFontsVersion] = useState(0);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Live clock tick (every 30s)
  useEffect(() => {
    const id = window.setInterval(() => setClockText(getNowClock()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Track viewport breakpoints (phone < 640px, 2-page spread >= 900px)
  useEffect(() => {
    const onResize = () => {
      setIsWideViewport(window.innerWidth >= 900);
      setIsPhoneViewport(window.innerWidth < 640);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Auto-scroll active chapter into center when opening TOC drawer (WeRead behavior)
  useEffect(() => {
    if (!showToc || tocTab !== 'chapters') return;
    const raf = window.requestAnimationFrame(() => {
      activeTocRowRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [showToc, tocTab]);

  const loadBookAndTodayChat = useCallback(async () => {
    const requestedBookId = activeBookId;
    let target = requestedBookId
      ? await db.books.get(requestedBookId)
      : undefined;
    if (target?.deletedAt) {
      target = undefined;
    }
    if (!target) {
      target = await db.books.filter((b) => !b.deletedAt).first();
    }
    if (target) {
      setBook(target);
      if (target.id !== requestedBookId) setActiveBookId(target.id);
      if (hydratedBookIdRef.current !== target.id) {
        hydratedBookIdRef.current = target.id;
        hasRestoredInitialPosRef.current = false;
        visibleParaAnchorRef.current = null;
        pendingRestorePageRef.current =
          typeof target.lastPageIndex === 'number' && target.lastPageIndex >= 0
            ? target.lastPageIndex
            : 0;
        pendingRestoreParaRef.current =
          typeof target.lastParagraphIndex === 'number' && target.lastParagraphIndex >= 0
            ? target.lastParagraphIndex
            : null;
      }

      const needsChapters =
        !Array.isArray(target.chapters) ||
        target.chapters.length === 0 ||
        target.chapters.every((c) => c.paragraphs.length === 0);

      if (cloud.loggedIn && needsChapters) {
        if (target.contentKey) {
          setHydratingCloudText(true);
          try {
            const text = await cloud.fetchBookText(target);
            if (useAppStore.getState().activeBookId !== target.id) return;
            if (text) {
              const chapters = rebuildChaptersFromText(text, target.cloudChapterManifest);
              const now = Date.now();
              target = { ...target, chapters, ragStatus: 'pending', updatedAt: now };
              await db.books.update(target.id, {
                chapters,
                ragStatus: 'pending',
                updatedAt: now,
              });
              setBook(target);
              const targetId = target.id;
              const chunks = buildBookChunks(targetId, target.chapters);
              await db.transaction('rw', db.bookChunks, async () => {
                await db.bookChunks.where('bookId').equals(targetId).delete();
                if (chunks.length > 0) {
                  await db.bookChunks.bulkPut(chunks);
                }
              });
            } else {
              showToast('这本书云端没有正文，请重新导入文件');
            }
          } catch (err) {
            if (err instanceof CloudError && err.status === 401) {
              useAppStore.getState().resetCloudState();
              showToast('云存档登录已失效，请重新登录');
            } else {
              showToast('云端正文拉取失败，请检查网络后重试');
            }
          } finally {
            setHydratingCloudText(false);
          }
        } else {
          showToast('这本书云端没有正文，请重新导入文件');
        }
      }

      const [hls, pzs] = await Promise.all([
        getHighlightsByBook(target.id),
        db.puzzles.where('bookId').equals(target.id).reverse().toArray(),
      ]);
      if (useAppStore.getState().activeBookId !== target.id) return;
      setBookHighlights(hls);
      setBookPuzzles(pzs);

      // Only hydrate chatHistory from IndexedDB when switching to a different book;
      // never overwrite in-session / streaming AI messages on page turns or highlight saves.
      if (loadedChatBookIdRef.current !== target.id) {
        loadedChatBookIdRef.current = target.id;
        const todaySnap = await getOrCreateTodaySnapshot();
        if (useAppStore.getState().activeBookId !== target.id) return;
        const activeBookTurns = todaySnap.aiChatSnapshot.filter(
          (t) => t.bookId === target!.id && !t.puzzleId,
        );
        setChatHistory(activeBookTurns);
        setUnsavedTurns(activeBookTurns.length);
      }
      if (
        target.chapters.some((c) => c.paragraphs.length > 0) &&
        target.ragStatus !== 'ready' &&
        target.ragStatus !== 'indexing'
      ) {
        const currentTarget = target;
        void indexBookInBackground(currentTarget, aiConfig).then(async () => {
          if (useAppStore.getState().activeBookId !== currentTarget.id) return;
          const updated = await db.books.get(currentTarget.id);
          if (updated && useAppStore.getState().activeBookId === currentTarget.id) {
            setBook(updated);
          }
        });
      }
    } else {
      loadedChatBookIdRef.current = null;
      setBook(null);
      setBookHighlights([]);
      setBookPuzzles([]);
      setChatHistory([]);
      setUnsavedTurns(0);
    }
  }, [activeBookId, aiConfig, setActiveBookId, showToast]);

  useEffect(() => {
    void loadBookAndTodayChat();
  }, [loadBookAndTodayChat]);

  useEffect(() => {
    return () => {
      if (scrollSaveTimerRef.current) {
        window.clearTimeout(scrollSaveTimerRef.current);
      }
      resizeCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (continuationQuote) {
      setActiveQuoteForAI(continuationQuote);
      setContinuationQuote(null);
      setAiPanelSide('right');
    }
  }, [continuationQuote, setContinuationQuote]);

  // Periodic active reading duration tracker (every 30s when page is visible)
  useEffect(() => {
    if (!book?.id) return;
    const bookId = book.id;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void recordReadingSeconds(bookId, 30);
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [book?.id]);

  // Handle cross-view jump-to-source from Puzzle citations
  useEffect(() => {
    if (!pendingReaderJump || !book || book.id !== pendingReaderJump.bookId) {
      return;
    }
    const targetChapter = Math.max(
      0,
      Math.min(book.chapters.length - 1, pendingReaderJump.chapterIndex),
    );
    const targetPara = Math.max(0, pendingReaderJump.paragraphIndex);
    setShowEpilogue(false);
    setAiPanelSide(null);
    setShowToc(false);
    setShowBookSearch(false);
    setShowHud(false);
    setPendingReaderJump(null);
    setPendingScrollTarget({
      chapterIndex: targetChapter,
      paraIndex: targetPara,
    });
    if (targetChapter !== (book.lastChapterIndex || 0)) {
      const ch = book.chapters[targetChapter];
      const nextRead =
        ch && !book.readChunkIds.includes(ch.id)
          ? [...book.readChunkIds, ch.id]
          : book.readChunkIds;
      const now = Date.now();
      void db.books
        .update(book.id, {
          lastChapterIndex: targetChapter,
          lastPageIndex: 0,
          lastReadAt: now,
          readChunkIds: nextRead,
          updatedAt: now,
        })
        .then(() => {
          setBook((prev) =>
            prev && prev.id === book.id
              ? {
                  ...prev,
                  lastChapterIndex: targetChapter,
                  lastPageIndex: 0,
                  lastReadAt: now,
                  readChunkIds: nextRead,
                  updatedAt: now,
                }
              : prev,
          );
        });
    }
    showToast(`已回跳至「${book.chapters[targetChapter]?.title || `第 ${targetChapter + 1} 章`}」`);
  }, [pendingReaderJump, book, setPendingReaderJump, showToast]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({
      behavior: streamingContent ? 'auto' : 'smooth',
    });
  }, [chatHistory, streamingContent]);

  // Suppress full-screen body::after grain layer during reading for pure GPU fast-path
  useEffect(() => {
    document.body.classList.add('reader-active');
    return () => {
      document.body.classList.remove('reader-active');
    };
  }, []);

  // Re-measure pagination once web fonts finish loading (skip if already loaded)
  useEffect(() => {
    let active = true;
    const fonts = (
      document as Document & { fonts?: { status?: string; ready: Promise<unknown> } }
    ).fonts;
    if (fonts?.ready && fonts.status !== 'loaded') {
      void fonts.ready.then(() => {
        if (active) setFontsVersion((v) => v + 1);
      });
    }
    return () => {
      active = false;
    };
  }, []);

  const curlTimerRef = useRef<number | null>(null);
  const [curlSeq, setCurlSeq] = useState(0);
  const instantJumpRef = useRef(true);
  const [sliderChapterDraft, setSliderChapterDraft] = useState<number | null>(null);
  const pendingWordsRef = useRef<{ bookId: string; words: number }>({
    bookId: '',
    words: 0,
  });
  const wordsFlushTimerRef = useRef<number | null>(null);
  const progressFlushRef = useRef<(() => void) | null>(null);

  const flushPendingWords = useCallback(async () => {
    if (wordsFlushTimerRef.current !== null) {
      window.clearTimeout(wordsFlushTimerRef.current);
      wordsFlushTimerRef.current = null;
    }
    const { bookId, words } = pendingWordsRef.current;
    if (!bookId || words <= 0) return;
    pendingWordsRef.current = { bookId: '', words: 0 };
    try {
      await recordReadingWords(bookId, words);
      await onWordsUpdated();
    } catch {
      // ignore transient IDB flush error
    }
  }, [onWordsUpdated]);

  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden') {
        progressFlushRef.current?.();
        void flushPendingWords();
      }
    };
    const onPageHide = () => {
      progressFlushRef.current?.();
      void flushPendingWords();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      progressFlushRef.current?.();
      void flushPendingWords();
      if (curlTimerRef.current !== null) {
        window.clearTimeout(curlTimerRef.current);
        curlTimerRef.current = null;
      }
      if (swipeResetTimerRef.current !== null) {
        window.clearTimeout(swipeResetTimerRef.current);
        swipeResetTimerRef.current = null;
      }
      abortRef.current?.abort();
      outlineAbortRef.current?.abort();
    };
  }, [flushPendingWords]);

  const isSpreadActive =
    isWideViewport && twoPageSpread && pageMode !== 'scroll';
  const columnGap = isSpreadActive ? SPREAD_GAP : SINGLE_GAP;
  const effectiveMarginX = isPhoneViewport ? Math.min(pageMarginX, 22) : pageMarginX;

  const chapterIndex = book
    ? Math.max(0, Math.min(book.chapters.length - 1, book.lastChapterIndex || 0))
    : 0;
  const currentChapter = book?.chapters[chapterIndex];

  const chapterHighlights = useMemo(() => {
    if (!currentChapter || !book) return [];
    const chapterIds = new Set(book.chapters.map((c) => c.id));
    return bookHighlights.filter(
      (h) => !h.chapterId || h.chapterId === currentChapter.id || !chapterIds.has(h.chapterId),
    );
  }, [book, bookHighlights, currentChapter]);

  const compiledChapterHighlights = useMemo(
    () => compileChapterHighlights(chapterHighlights),
    [chapterHighlights],
  );

  const chapterPuzzlesByPara = useMemo(() => {
    const map = new Map<number, Puzzle[]>();
    for (const p of bookPuzzles) {
      if (p.chapterIndex !== chapterIndex) continue;
      for (const c of p.citations) {
        const list = map.get(c.paragraphIndex);
        if (list) {
          if (!list.includes(p)) list.push(p);
        } else {
          map.set(c.paragraphIndex, [p]);
        }
      }
    }
    return map;
  }, [bookPuzzles, chapterIndex]);

  const handleInspectHighlight = useCallback((entry: BookHighlightEntry) => {
    setInspectedHighlight(entry);
    setSelectedQuote('');
  }, []);

  const renderSingleParagraph = useCallback(
    (para: string, pIdx: number) => {
      const imgMatch = /^\[\[IMG:([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(para.trim());
      if (imgMatch) {
        const imgId = imgMatch[1];
        const alt = imgMatch[2]?.trim() || '';
        const safeSrc = sanitizeImageDataUrl(currentChapter?.images?.[imgId]);
        if (!safeSrc) return null;
        return (
          <figure
            key={pIdx}
            id={`para-${pIdx}`}
            className="my-4 flex flex-col items-center gap-1.5 break-inside-avoid select-none"
          >
            <img
              src={safeSrc}
              alt={alt || '书内插图'}
              loading="lazy"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxImage({ src: safeSrc, alt: alt || '书内插图' });
              }}
              className="max-w-full max-h-[44dvh] w-auto object-contain rounded-xl border cursor-zoom-in transition hover:opacity-95"
              style={{ borderColor: 'var(--paper-border)' }}
            />
            {alt && (
              <figcaption
                className="text-[11px] text-center leading-snug max-w-[88%]"
                style={{ color: 'var(--paper-muted)' }}
              >
                {alt}
              </figcaption>
            )}
          </figure>
        );
      }

      const notedHighlights = chapterHighlights.filter((h) => Boolean(h.note));
      const paraNotes =
        notedHighlights.length > 0
          ? notedHighlights.filter((h) => para.includes(h.text))
          : [];
      const paraPuzzles = chapterPuzzlesByPara.get(pIdx) ?? [];
      const hasBubble =
        showParaBubbles && (paraNotes.length > 0 || paraPuzzles.length > 0);

      return (
        <p
          key={pIdx}
          id={`para-${pIdx}`}
          className={pageMode === 'scroll' ? 'reader-scroll-para' : undefined}
          style={{ textIndent: '2em', marginBottom: `${paragraphGap}em` }}
        >
          {renderParagraphWithHighlights(
            para,
            compiledChapterHighlights,
            handleInspectHighlight,
            pIdx,
          )}
          {hasBubble && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setInspectedBubble({ notes: paraNotes, puzzles: paraPuzzles });
              }}
              className="inline-flex items-center gap-0.5 ml-1.5 px-1.5 py-0.5 rounded-full align-middle text-[10px] font-mono select-none transition hover:opacity-80"
              style={{
                textIndent: 0,
                backgroundColor: 'var(--tint-matcha-soft)',
                color: 'var(--tint-matcha-ink)',
              }}
              title="查看我的想法与拼图"
            >
              <MessageCircle className="w-2.5 h-2.5" />
              <span>{paraNotes.length + paraPuzzles.length}</span>
            </button>
          )}
        </p>
      );
    },
    [
      chapterHighlights,
      chapterPuzzlesByPara,
      compiledChapterHighlights,
      currentChapter?.images,
      handleInspectHighlight,
      pageMode,
      paragraphGap,
      showParaBubbles,
    ],
  );

  // Memoize the entire chapter body so pageIndex, curlAnim, clockText, HUD, and AI streaming
  // do ZERO paragraph/highlight work during page flips!
  const renderedChapterParagraphs = useMemo(() => {
    if (!currentChapter) return null;
    return currentChapter.paragraphs.map((para, pIdx) =>
      renderSingleParagraph(para, pIdx),
    );
  }, [currentChapter, renderSingleParagraph]);

  // Per-chapter marker counts for the 3-in-1 TOC drawer
  const chapterMarkerCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of bookHighlights) {
      if (h.chapterId) {
        map.set(h.chapterId, (map.get(h.chapterId) ?? 0) + 1);
      }
    }
    if (book) {
      for (const p of bookPuzzles) {
        const ch = book.chapters[p.chapterIndex];
        if (ch) {
          map.set(ch.id, (map.get(ch.id) ?? 0) + 1);
        }
      }
    }
    return map;
  }, [book, bookHighlights, bookPuzzles]);

  const bookSearchHits = useMemo(() => {
    const q = bookSearchQuery.trim().toLowerCase();
    if (!book || q.length < 1) return [];
    const hits: Array<{
      chapterIndex: number;
      chapterTitle: string;
      paragraphIndex: number;
      snippet: string;
    }> = [];
    for (let ci = 0; ci < book.chapters.length; ci++) {
      const ch = book.chapters[ci];
      for (let pi = 0; pi < ch.paragraphs.length; pi++) {
        const text = ch.paragraphs[pi];
        const idx = text.toLowerCase().indexOf(q);
        if (idx !== -1) {
          const start = Math.max(0, idx - 18);
          const end = Math.min(text.length, idx + q.length + 42);
          hits.push({
            chapterIndex: ci,
            chapterTitle: ch.title,
            paragraphIndex: pi,
            snippet: `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`,
          });
          if (hits.length >= 30) return hits;
        }
      }
    }
    return hits;
  }, [book, bookSearchQuery]);

  // Sync iOS/iPadOS Safari selection handle drags into selectedQuote reliably
  useEffect(() => {
    let timer: number | null = null;
    const onSelectionChange = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
        const anchorNode = sel.anchorNode;
        if (!anchorNode || !articleRef.current?.contains(anchorNode)) return;
        const txt = sel.toString().replace(/\u00a0/g, ' ').trim();
        if (txt.length >= 2) {
          setSelectedQuote(txt);
          setInspectedHighlight(null);
          setInspectedBubble(null);
          setShowHud(false);
          setHudPanel('progress');
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          const midX = rect.left + rect.width / 2;
          setSelectionSide(midX < window.innerWidth / 2 ? 'left' : 'right');
        }
      }, 90);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, []);

  // Measure paginated viewport width & height via rAF-coalesced ResizeObserver
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || pageMode === 'scroll') return;

    let rafId: number | null = null;
    const applySize = () => {
      rafId = null;
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      if (w > 0) setPageWidth((prev) => (prev === w ? prev : w));
      if (h > 0) setPageHeight((prev) => (prev === h ? prev : h));
    };
    const scheduleSize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(applySize);
    };
    applySize();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(scheduleSize);
      ro.observe(el);
      return () => {
        ro.disconnect();
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }
    window.addEventListener('resize', scheduleSize);
    return () => {
      window.removeEventListener('resize', scheduleSize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [pageMode, isSpreadActive, book?.id]);

  // O(log P) binary search over monotonic paragraph positions (replaces 400+ linear getBoundingClientRect scans)
  const findFirstVisibleParagraphIndex = useCallback(
    (currentPageIdx: number, step: number): number | null => {
      const count = currentChapter?.paragraphs.length ?? 0;
      if (count === 0) return null;
      if (pageMode === 'scroll') {
        const container = scrollContainerRef.current;
        if (!container) return null;
        const threshold = container.getBoundingClientRect().top + 8;
        let lo = 0;
        let hi = count - 1;
        let ans = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const el = document.getElementById(`para-${mid}`);
          if (!el) {
            lo = mid + 1;
            continue;
          }
          if (el.getBoundingClientRect().bottom > threshold) {
            ans = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        return ans;
      }
      const track = trackRef.current;
      if (!track || step <= 0) return null;
      const trackLeft = track.getBoundingClientRect().left;
      const pageStartOffset = currentPageIdx * step - 8;
      let lo = 0;
      let hi = count - 1;
      let ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const el = document.getElementById(`para-${mid}`);
        if (!el) {
          lo = mid + 1;
          continue;
        }
        const offsetFromTrackStart = el.getBoundingClientRect().left - trackLeft;
        if (offsetFromTrackStart >= pageStartOffset) {
          ans = mid;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
      return ans;
    },
    [currentChapter, pageMode],
  );

  // Recompute totalPages synchronously before paint via useLayoutEffect (zero backward-switch flash)
  useLayoutEffect(() => {
    if (pageMode === 'scroll' || !trackRef.current || pageWidth <= 0) {
      if (pageMode === 'scroll') {
        setTotalPages(1);
        setPageIndex(0);
      }
      return;
    }
    const track = trackRef.current;
    const step = pageWidth + columnGap;
    const computed = Math.max(
      1,
      Math.round((track.scrollWidth + columnGap) / step),
    );
    setTotalPages((prev) => (prev === computed ? prev : computed));

    const resolveParaPage = (paraIdx: number): number | null => {
      const el = document.getElementById(`para-${paraIdx}`);
      if (!el) return null;
      const trackRect = track.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const offsetFromTrackStart = elRect.left - trackRect.left;
      return Math.max(
        0,
        Math.min(computed - 1, Math.floor(Math.max(0, offsetFromTrackStart) / step)),
      );
    };

    if (pendingLastPageRef.current) {
      pendingLastPageRef.current = false;
      hasRestoredInitialPosRef.current = true;
      instantJumpRef.current = true;
      setPageIndex(computed - 1);
    } else if (!hasRestoredInitialPosRef.current) {
      const paraPage =
        pendingRestoreParaRef.current !== null && pendingRestoreParaRef.current > 0
          ? resolveParaPage(pendingRestoreParaRef.current)
          : null;
      const fallbackPage = pendingRestorePageRef.current ?? 0;
      const restoreIdx =
        paraPage !== null
          ? paraPage
          : Math.max(0, Math.min(computed - 1, fallbackPage));
      hasRestoredInitialPosRef.current = true;
      pendingRestorePageRef.current = null;
      pendingRestoreParaRef.current = null;
      instantJumpRef.current = true;
      setPageIndex(restoreIdx);
    } else if (visibleParaAnchorRef.current !== null && visibleParaAnchorRef.current > 0) {
      const anchoredPage = resolveParaPage(visibleParaAnchorRef.current);
      instantJumpRef.current = true;
      if (anchoredPage !== null) {
        setPageIndex(anchoredPage);
      } else {
        setPageIndex((prev) => Math.min(prev, computed - 1));
      }
    } else {
      setPageIndex((prev) => Math.min(prev, computed - 1));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pageMode,
    pageWidth,
    pageHeight,
    columnGap,
    isSpreadActive,
    currentChapter?.id,
    fontSize,
    fontStyle,
    lineHeight,
    paragraphGap,
    effectiveMarginX,
    chapterHighlights.length,
    showParaBubbles,
    fontsVersion,
  ]);

  // Debounce paginated progress persistence AFTER page-turn animation settles (650ms + immediate flush on hide/unmount)
  useEffect(() => {
    if (!book || pageMode === 'scroll' || !hasRestoredInitialPosRef.current || pageWidth <= 0) {
      return;
    }
    const bookId = book.id;
    const step = pageWidth + columnGap;
    let saved = false;
    const persistNow = () => {
      if (saved) return;
      saved = true;
      const visPara =
        findFirstVisibleParagraphIndex(pageIndex, step) ??
        visibleParaAnchorRef.current ??
        0;
      visibleParaAnchorRef.current = visPara;
      void db.books.update(bookId, {
        lastPageIndex: pageIndex,
        lastParagraphIndex: visPara,
        lastReadAt: Date.now(),
      });
    };
    progressFlushRef.current = persistNow;
    const timer = window.setTimeout(persistNow, 650);
    return () => {
      window.clearTimeout(timer);
      if (progressFlushRef.current === persistNow) {
        progressFlushRef.current = null;
      }
    };
  }, [book?.id, pageIndex, pageMode, pageWidth, columnGap, findFirstVisibleParagraphIndex]);

  // Restore scrollTop (or paragraph anchor) in scroll mode on book/chapter open
  useEffect(() => {
    if (pageMode !== 'scroll' || !book || !scrollContainerRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      if (typeof book.lastScrollTop === 'number' && book.lastScrollTop > 0) {
        container.scrollTop = book.lastScrollTop;
        hasRestoredInitialPosRef.current = true;
      } else if (typeof book.lastParagraphIndex === 'number' && book.lastParagraphIndex > 0) {
        const el = document.getElementById(`para-${book.lastParagraphIndex}`);
        if (el) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        hasRestoredInitialPosRef.current = true;
      } else {
        hasRestoredInitialPosRef.current = true;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pageMode, book?.id, currentChapter?.id]);

  // Jump to paragraph only when the target chapter is actually mounted & layout is ready
  useEffect(() => {
    if (!pendingScrollTarget || pendingScrollTarget.chapterIndex !== chapterIndex) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const el = document.getElementById(`para-${pendingScrollTarget.paraIndex}`);
      if (!el) return;
      if (pageMode === 'scroll') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('reader-jump-flash');
        void el.offsetWidth;
        el.classList.add('reader-jump-flash');
        setPendingScrollTarget(null);
      } else if (trackRef.current && pageWidth > 0) {
        const step = pageWidth + columnGap;
        const computedTotal = Math.max(
          1,
          Math.round((trackRef.current.scrollWidth + columnGap) / step),
        );
        const trackRect = trackRef.current.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const offsetFromTrackStart = elRect.left - trackRect.left;
        const targetPage = Math.max(
          0,
          Math.min(computedTotal - 1, Math.floor(Math.max(0, offsetFromTrackStart) / step)),
        );
        setPageIndex(targetPage);
        el.classList.remove('reader-jump-flash');
        void el.offsetWidth;
        el.classList.add('reader-jump-flash');
        setPendingScrollTarget(null);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pendingScrollTarget, chapterIndex, pageMode, pageWidth, columnGap, totalPages, pageIndex]);

  const turnPageRef = useRef<(delta: 1 | -1) => Promise<void>>(async () => {});

  // Auto-Reading engine: (1) Timed page-turn via setTimeout chain, (2) Smooth rAF auto-scroll
  // Respects all iOS safeguards: pauses on visibilitychange, selection, HUD, TOC, AI panel, annotation, or epilogue.
  const isAutoReadBlocked =
    autoPaused ||
    showHud ||
    showToc ||
    showBookSearch ||
    Boolean(aiPanelSide) ||
    Boolean(selectedQuote) ||
    showNoteComposer ||
    annotateMode ||
    showEpilogue;

  useEffect(() => {
    if (autoReadMode !== 'page' || isAutoReadBlocked || !book) return;
    if (document.visibilityState === 'hidden') return;

    let timer: number | null = null;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (document.visibilityState === 'hidden') return;
        void turnPageRef.current(1);
      }, Math.max(3, autoPageSec) * 1000);
    };
    schedule();

    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      } else if (timer === null) {
        schedule();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [autoReadMode, isAutoReadBlocked, autoPageSec, pageIndex, chapterIndex, autoResetSeq, book]);

  useEffect(() => {
    if (autoReadMode !== 'scroll' || isAutoReadBlocked || !book) return;
    let rafId = 0;
    let lastTime = performance.now();
    autoScrollCarryRef.current = 0;

    const tick = (now: number) => {
      const container = scrollContainerRef.current;
      if (document.visibilityState === 'hidden' || !container) {
        lastTime = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      // Clamp delta to 100ms so returning from iOS background/lock-screen never jumps a whole page
      const deltaMs = Math.min(100, Math.max(0, now - lastTime));
      lastTime = now;
      autoScrollCarryRef.current += (autoScrollSpeed * deltaMs) / 1000;
      const stepPx = Math.floor(autoScrollCarryRef.current);
      if (stepPx >= 1) {
        autoScrollCarryRef.current -= stepPx;
        const maxTop = container.scrollHeight - container.clientHeight;
        if (container.scrollTop + stepPx >= maxTop - 2) {
          if (chapterIndex < book.chapters.length - 1) {
            void navigateChapter(chapterIndex + 1);
            return;
          }
          setAutoReadMode('off');
          showToast('已自动滚动至全书末尾');
          return;
        }
        container.scrollTop += stepPx;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [autoReadMode, isAutoReadBlocked, autoScrollSpeed, chapterIndex, book, showToast]);

  // Keyboard shortcuts for pagination & Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if (e.key === 'Escape') {
        setAutoReadMode('off');
        setAnnotateMode(false);
        setAiPanelSide(null);
        setShowToc(false);
        setShowBookSearch(false);
        setHudPanel('progress');
        setShowHud(false);
        setSelectedQuote('');
        setInspectedHighlight(null);
        setInspectedBubble(null);
      } else if (
        pageMode !== 'scroll' &&
        !showToc &&
        !showBookSearch &&
        !showEpilogue &&
        !annotateMode
      ) {
        if (e.key === 'ArrowRight' || e.key === ' ') {
          e.preventDefault();
          void turnPageRef.current(1);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          void turnPageRef.current(-1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pageMode, showToc, showBookSearch, showEpilogue, annotateMode]);

  if (!book) {
    return (
      <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-4">
        <p className="text-sm font-medium">书廊暂无书籍</p>
        <button
          type="button"
          onClick={() => setTab('bookshelf')}
          className="btn-primary px-5 py-2.5 rounded-full text-xs font-medium"
        >
          返回 3D 书廊
        </button>
      </div>
    );
  }

  if (book.chapters.length === 0 || book.chapters.every((c) => c.paragraphs.length === 0)) {
    return (
      <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-4">
        <p className="text-sm font-medium">
          {hydratingCloudText ? '正在从云端拉取正文...' : '这本书当前设备暂无正文'}
        </p>
        {!hydratingCloudText && (
          <p className="text-xs max-w-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {book.contentKey
              ? '正文可能还在同步中，点下面按钮可以再下载一次；如果还是没有，可以在这台设备重新导入这本书。'
              : '这本书的正文还没有传到云端，请在这台设备重新导入原文件。'}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {!hydratingCloudText && book.contentKey && (
            <button
              type="button"
              onClick={() => void loadBookAndTodayChat()}
              className="btn-primary px-5 py-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重新从云端拉取正文</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('bookshelf')}
            className={
              !hydratingCloudText && book.contentKey
                ? 'btn-ghost px-5 py-2.5 rounded-full text-xs font-medium'
                : 'btn-primary px-5 py-2.5 rounded-full text-xs font-medium'
            }
          >
            返回 3D 书廊
          </button>
        </div>
      </div>
    );
  }

  const effectivePaperClass =
    paperTheme === 'auto'
      ? darkMode
        ? 'paper-ink'
        : 'paper-fog'
      : `paper-${paperTheme}`;

  const progressPct = Math.round(
    ((chapterIndex + 1) / Math.max(1, book.chapters.length)) * 100,
  );

  async function navigateChapter(nextIdx: number, opts?: { targetPageIndex?: number }) {
    if (!book) return;
    if (scrollSaveTimerRef.current) {
      window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
    const prevChapter = book.chapters[chapterIndex];
    const nextChunks = [...book.readChunkIds];
    let remainingWordsToAward = 0;
    if (prevChapter && !nextChunks.includes(prevChapter.id)) {
      nextChunks.push(prevChapter.id);
      const alreadyAwarded =
        awardedWordsByChapterRef.current.get(prevChapter.id) ?? 0;
      remainingWordsToAward = Math.max(0, prevChapter.charCount - alreadyAwarded);
      awardedWordsByChapterRef.current.delete(prevChapter.id);
    }

    const bounded = Math.max(0, Math.min(book.chapters.length - 1, nextIdx));
    const targetPage =
      typeof opts?.targetPageIndex === 'number'
        ? Math.max(0, opts.targetPageIndex)
        : 0;
    const now = Date.now();
    const bookId = book.id;

    // Update UI synchronously FIRST (zero 80-350ms IDB stall before chapter paints!)
    instantJumpRef.current = true;
    visibleParaAnchorRef.current = null;
    pendingRestoreParaRef.current = null;
    if (typeof opts?.targetPageIndex === 'number') {
      pendingRestorePageRef.current = targetPage;
      hasRestoredInitialPosRef.current = false;
    } else {
      pendingRestorePageRef.current = null;
      hasRestoredInitialPosRef.current = true;
    }
    setBook((prev) =>
      prev && prev.id === bookId
        ? {
            ...prev,
            lastChapterIndex: bounded,
            lastPageIndex: targetPage,
            lastParagraphIndex: 0,
            lastScrollTop: 0,
            lastReadAt: now,
            readChunkIds: nextChunks,
            updatedAt: now,
          }
        : prev,
    );
    setSelectedQuote('');
    setInspectedHighlight(null);
    setInspectedBubble(null);
    setShowToc(false);
    setSliderChapterDraft(null);
    setDragOffsetX(0);
    setPageIndex(targetPage);

    // Flush batched page words + remaining chapter words & persist chapter in background
    if (remainingWordsToAward > 0) {
      pendingWordsRef.current = {
        bookId,
        words:
          (pendingWordsRef.current.bookId === bookId
            ? pendingWordsRef.current.words
            : 0) + remainingWordsToAward,
      };
    }
    void flushPendingWords();
    void db.books.update(bookId, {
      lastChapterIndex: bounded,
      lastPageIndex: targetPage,
      lastParagraphIndex: 0,
      lastScrollTop: 0,
      lastReadAt: now,
      readChunkIds: nextChunks,
      updatedAt: now,
    });
  }

  function triggerCurlAnimation(dir: 'next' | 'prev') {
    if (pageMode !== 'curl') return;
    if (curlTimerRef.current !== null) {
      window.clearTimeout(curlTimerRef.current);
    }
    setCurlAnim(dir);
    setCurlSeq((s) => s + 1);
    curlTimerRef.current = window.setTimeout(() => {
      curlTimerRef.current = null;
      setCurlAnim(null);
    }, 370);
  }

  function awardCurrentPageWords(targetPageIdx: number) {
    if (!book || !currentChapter || totalPages <= 0) return;
    if (book.readChunkIds.includes(currentChapter.id)) return;
    const key = `${currentChapter.id}_${targetPageIdx}`;
    if (awardedPagesRef.current.has(key) || book.awardedPageKeys?.includes(key)) return;
    awardedPagesRef.current.add(key);

    const alreadyAwarded =
      awardedWordsByChapterRef.current.get(currentChapter.id) ?? 0;
    const rawPerPage = Math.max(
      10,
      Math.round(currentChapter.charCount / Math.max(1, totalPages)),
    );
    const delta = Math.max(0, Math.min(rawPerPage, currentChapter.charCount - alreadyAwarded));
    if (delta <= 0) return;

    awardedWordsByChapterRef.current.set(
      currentChapter.id,
      alreadyAwarded + delta,
    );
    // T7: Persist page-level word credits idempotently in Dexie so refresh/reopen never double-counts
    const bookId = book.id;
    const chapterId = currentChapter.id;
    void awardPageWordsIdempotent(bookId, key, delta, chapterId)
      .then((res) => {
        if (res.awarded) {
          setBook((prev) =>
            prev && prev.id === bookId
              ? {
                  ...prev,
                  awardedPageKeys: prev.awardedPageKeys?.includes(key)
                    ? prev.awardedPageKeys
                    : [...(prev.awardedPageKeys ?? []), key],
                }
              : prev,
          );
          void onWordsUpdated();
        }
      })
      .catch(() => undefined);
  }

  async function turnPage(delta: 1 | -1) {
    if (!book) return;
    setSelectedQuote('');
    setInspectedHighlight(null);
    setInspectedBubble(null);
    setShowNoteComposer(false);
    instantJumpRef.current = false;

    if (delta === 1) {
      if (pageIndex < totalPages - 1) {
        const nextPage = pageIndex + 1;
        setPageIndex(nextPage);
        triggerCurlAnimation('next');
        playPageTurnSound();
        awardCurrentPageWords(nextPage);
      } else if (chapterIndex < book.chapters.length - 1) {
        triggerCurlAnimation('next');
        playPageTurnSound();
        void navigateChapter(chapterIndex + 1);
      } else {
        playDominoClack(6);
        setShowEpilogue(true);
      }
      return;
    }

    if (pageIndex > 0) {
      setPageIndex(pageIndex - 1);
      triggerCurlAnimation('prev');
      playPageTurnSound();
    } else if (chapterIndex > 0) {
      pendingLastPageRef.current = true;
      triggerCurlAnimation('prev');
      playPageTurnSound();
      void navigateChapter(chapterIndex - 1);
    } else {
      showToast('已是全书第一页');
    }
  }
  turnPageRef.current = turnPage;

  function handleArticleClick(e: React.MouseEvent<HTMLElement>) {
    if (justSwipedRef.current) return;
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel.length >= 2) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, mark, a, input, select')) return;

    if (inspectedHighlight || inspectedBubble || showNoteComposer) {
      setInspectedHighlight(null);
      setInspectedBubble(null);
      setShowNoteComposer(false);
      return;
    }
    if (showHud) {
      setShowHud(false);
      setHudPanel('progress');
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

    if (pageMode === 'scroll') {
      if (relX >= 0.22 && relX <= 0.78) {
        setShowHud(true);
      }
      return;
    }

    // When Page-Over AI is docked left/right on tablet, map tap zones to the exposed half!
    if (aiPanelSide === 'right' && isWideViewport) {
      const exposedWidth = Math.max(0.24, 1 - aiWidthPct / 100);
      const localRel = relX / exposedWidth;
      if (localRel < 0.32) {
        void turnPage(-1);
      } else if (localRel > 0.68) {
        void turnPage(1);
      } else {
        setShowHud(true);
      }
      return;
    }

    if (aiPanelSide === 'left' && isWideViewport) {
      const startX = aiWidthPct / 100;
      const exposedWidth = Math.max(0.24, 1 - startX);
      const localRel = (relX - startX) / exposedWidth;
      if (localRel < 0.32) {
        void turnPage(-1);
      } else if (localRel > 0.68) {
        void turnPage(1);
      } else {
        setShowHud(true);
      }
      return;
    }

    if (relX < 0.3) {
      void turnPage(-1);
    } else if (relX > 0.7) {
      void turnPage(1);
    } else {
      setShowHud(true);
    }
  }

  function handleTouchStart(e: React.TouchEvent<HTMLElement>) {
    if (
      e.touches.length !== 1 ||
      pageMode === 'scroll' ||
      showHud ||
      showToc ||
      showBookSearch ||
      annotateMode ||
      Boolean(aiPanelSide)
    ) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      lockedAxis: null,
    };
  }

  function handleTouchMove(e: React.TouchEvent<HTMLElement>) {
    const start = touchStartRef.current;
    if (!start || pageMode === 'scroll' || showHud || e.touches.length !== 1) return;
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel.length >= 2) {
      touchStartRef.current = null;
      if (dragOffsetX !== 0) setDragOffsetX(0);
      return;
    }
    const touch = e.touches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    if (start.lockedAxis === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.25) {
        start.lockedAxis = 'x';
      } else {
        start.lockedAxis = 'y';
        return;
      }
    }

    if (start.lockedAxis === 'x') {
      const atVeryFirst = chapterIndex === 0 && pageIndex === 0;
      const atVeryLast =
        book !== null &&
        chapterIndex >= book.chapters.length - 1 &&
        pageIndex >= totalPages - 1;
      let offset = dx;
      if ((atVeryFirst && dx > 0) || (atVeryLast && dx < 0)) {
        offset = dx * 0.28;
      }
      const maxOffset = pageWidth > 0 ? pageWidth * 0.85 : 320;
      setDragOffsetX(Math.max(-maxOffset, Math.min(maxOffset, offset)));
    }
  }

  function handleTouchCancel() {
    touchStartRef.current = null;
    if (dragOffsetX !== 0) setDragOffsetX(0);
  }

  function handleTouchEnd(e: React.TouchEvent<HTMLElement>) {
    handleSelection();
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (dragOffsetX !== 0) setDragOffsetX(0);

    if (pageMode === 'scroll' || !start || showHud) return;
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel.length >= 2) return;

    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const elapsed = Math.max(1, Date.now() - start.time);
    const velocity = Math.abs(dx) / elapsed;

    const isHorizontalSwipe =
      start.lockedAxis === 'x' ||
      (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.25);

    if (isHorizontalSwipe) {
      justSwipedRef.current = true;
      if (swipeResetTimerRef.current !== null) {
        window.clearTimeout(swipeResetTimerRef.current);
      }
      swipeResetTimerRef.current = window.setTimeout(() => {
        justSwipedRef.current = false;
        swipeResetTimerRef.current = null;
      }, 220);

      const threshold = Math.max(46, pageWidth * 0.16);
      if (Math.abs(dx) > threshold || (Math.abs(dx) > 24 && velocity > 0.35)) {
        void turnPage(dx < 0 ? 1 : -1);
      }
    }
  }

  function captureSelectionMeta(selection: Selection | null) {
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const startNode = range.startContainer;
    const el =
      startNode.nodeType === Node.ELEMENT_NODE
        ? (startNode as Element)
        : startNode.parentElement;
    const pEl = el?.closest('p[id^="para-"]');
    if (!pEl) {
      selectedQuoteMetaRef.current = {};
      return;
    }
    const paraIdx = Number.parseInt(pEl.id.slice(5), 10);
    if (!Number.isFinite(paraIdx)) {
      selectedQuoteMetaRef.current = {};
      return;
    }
    let charOffset: number | undefined;
    try {
      const preRange = document.createRange();
      preRange.selectNodeContents(pEl);
      preRange.setEnd(range.startContainer, range.startOffset);
      charOffset = preRange.toString().length;
    } catch {
      charOffset = undefined;
    }
    selectedQuoteMetaRef.current = { paragraphIndex: paraIdx, charOffset };
  }

  function handleSelection() {
    const selection = window.getSelection();
    const txt = selection?.toString().trim() ?? '';
    if (txt.length >= 2) {
      captureSelectionMeta(selection);
      setSelectedQuote(txt);
      setInspectedHighlight(null);
      setInspectedBubble(null);
      setShowHud(false);
      setHudPanel('progress');

      // Detect whether selection occurred on the left or right half for Smart Page-Over AI
      if (selection && selection.rangeCount > 0) {
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        const midX = rect.left + rect.width / 2;
        setSelectionSide(midX < window.innerWidth / 2 ? 'left' : 'right');
      }
    }
  }

  function openSmartAI(quoteText?: string, forceSide?: 'left' | 'right') {
    if (quoteText) {
      setActiveQuoteForAI(quoteText);
    }
    const targetSide: 'left' | 'right' =
      forceSide ??
      (isSpreadActive
        ? selectionSide === 'left'
          ? 'right'
          : 'left'
        : 'right');
    setAiPanelSide(targetSide);
    setSelectedQuote('');
    setInspectedHighlight(null);
    setShowHud(false);
    setHudPanel('progress');
    window.getSelection()?.removeAllRanges();
    playDominoClack(2);
  }

  async function jumpToLocation(targetChapterIdx: number, paraIdx: number) {
    setAiPanelSide(null);
    setShowToc(false);
    setShowBookSearch(false);
    setShowHud(false);
    setPendingScrollTarget({ chapterIndex: targetChapterIdx, paraIndex: paraIdx });
    if (targetChapterIdx !== chapterIndex) {
      await navigateChapter(targetChapterIdx);
    }
  }

  async function jumpToCitation(c: PuzzleCitation) {
    // Keep AI card open for dual-page comparison & save return anchor!
    if (!returnAnchor && currentChapter) {
      setReturnAnchor({
        chapterIndex,
        pageIndex,
        chapterTitle: currentChapter.title,
      });
    }
    setPendingScrollTarget({
      chapterIndex: c.chapterIndex,
      paraIndex: c.paragraphIndex,
    });
    if (c.chapterIndex !== chapterIndex) {
      await navigateChapter(c.chapterIndex);
    }
    showToast(`已对照「${c.chapterTitle}」，点顶部胶囊可一键返回`);
  }

  async function handleSaveHighlight(colorOverride?: HighlightColor, noteText?: string) {
    if (!selectedQuote || !book || !currentChapter) return;
    const chosenColor = colorOverride ?? highlightColor;
    const cleanQuote = selectedQuote.replace(/\u00a0/g, ' ').trim();
    if (cleanQuote.length < 2) return;
    const meta = selectedQuoteMetaRef.current;
    const targetPara =
      typeof meta.paragraphIndex === 'number'
        ? currentChapter.paragraphs[meta.paragraphIndex]
        : undefined;
    const quoteCtx = targetPara
      ? captureTextQuoteContext(targetPara, cleanQuote, meta.charOffset)
      : {};
    await appendHighlight({
      id: createId('hl'),
      bookId: book.id,
      bookTitle: book.title,
      chapterId: currentChapter.id,
      color: chosenColor,
      text: cleanQuote,
      prefix: quoteCtx.prefix,
      suffix: quoteCtx.suffix,
      paragraphIndex: meta.paragraphIndex,
      note: noteText?.trim() || undefined,
      createdAt: Date.now(),
    });
    selectedQuoteMetaRef.current = {};
    setSelectedQuote('');
    setShowNoteComposer(false);
    setNoteDraft('');
    window.getSelection()?.removeAllRanges();
    playDominoClack(1);
    setBookHighlights(await getHighlightsByBook(book.id));
    showToast(noteText?.trim() ? '已保存划线与想法' : '已高亮并收入今日思考');
  }

  async function handleDeleteHighlight(entry: BookHighlightEntry) {
    if (!book) return;
    await removeHighlightFromSnapshot(entry.snapshotId, entry.id);
    setInspectedHighlight(null);
    setBookHighlights(await getHighlightsByBook(book.id));
    showToast('已移除该条高亮');
  }

  async function sendAIMessage(promptText: string, displayLabel?: string) {
    const q = promptText.trim();
    if (!q || sending || !book) return;

    const quotedText = activeQuoteForAI.trim();
    const userContent = quotedText
      ? `【引用原文】${quotedText}\n\n【${displayLabel || '提问'}】${q}`
      : displayLabel
        ? `【${displayLabel} · ${currentChapter?.title ?? ''}】${q}`
        : q;

    const userTurn: ChatTurnSnapshot = {
      role: 'user',
      content: userContent,
      timestamp: Date.now(),
      bookId: book.id,
    };

    const nextHistory = [...chatHistory, userTurn];
    setChatHistory(nextHistory);
    if (!displayLabel) setChatInput('');
    setActiveQuoteForAI('');
    setSending(true);
    setStreamingContent('');
    setStreamingReasoning('');

    const controller = new AbortController();
    abortRef.current = controller;

    const effectivePersona = bookPersonaOverride ?? aiConfig.persona ?? 'editor';
    const effectiveAntiSpoiler =
      bookAntiSpoilerOverride ??
      (effectivePersona === 'literary' ? true : aiConfig.antiSpoiler !== false);

    // Include the underlined/quoted phrase in RAG retrieval; hard-filter future chapters when Anti-Spoiler is ON!
    const ragQuery = quotedText ? `${quotedText} ${q}` : q;
    const retrieval = await routeAndRetrieve(
      book.id,
      ragQuery,
      aiConfig,
      effectiveAntiSpoiler ? chapterIndex : undefined,
    );

    // Build exact local reading context anchored on the underlined quote OR the currently visible page!
    let localContext = '';
    if (currentChapter && currentChapter.paragraphs.length > 0) {
      const paras = currentChapter.paragraphs;
      let anchorIdx = -1;

      if (quotedText) {
        const needle = quotedText.slice(0, 24);
        anchorIdx = paras.findIndex((p) => p.includes(needle));
      }

      if (anchorIdx === -1) {
        // Fallback: detect the first paragraph currently visible inside the reading viewport
        const domParas = Array.from(
          document.querySelectorAll<HTMLElement>('[id^="para-"]'),
        );
        for (const el of domParas) {
          const r = el.getBoundingClientRect();
          if (
            r.width > 0 &&
            r.height > 0 &&
            r.right > 20 &&
            r.left < window.innerWidth - 20 &&
            r.bottom > 20 &&
            r.top < window.innerHeight - 20
          ) {
            const parsed = Number(el.id.replace('para-', ''));
            if (!Number.isNaN(parsed)) {
              anchorIdx = parsed;
              break;
            }
          }
        }
      }

      if (anchorIdx === -1) {
        // Secondary fallback: estimate paragraph position by current page ratio
        const ratio = pageIndex / Math.max(1, totalPages);
        anchorIdx = Math.floor(ratio * paras.length);
      }

      const startIdx = Math.max(0, anchorIdx - 2);
      const endIdx = Math.min(paras.length, anchorIdx + 8);
      localContext = paras.slice(startIdx, endIdx).join('\n\n').slice(0, 2600);
    }

    const ragBookBlock = retrieval.bookHits
      .map(
        (h, i) =>
          `[原文#${i + 1} · ${h.chapterTitle}] ${h.text.slice(0, 280)}`,
      )
      .join('\n');
    const ragPuzzleBlock = retrieval.puzzleHits
      .map(
        (p, i) =>
          `[过去思考#${i + 1} · ${p.dateKey} · ${p.topicTitle}] ${p.aiSummary}`,
      )
      .join('\n');
    const userMemBlock = retrieval.userMemories
      .map((m) => `- ${m.content}`)
      .join('\n');

    const systemPrompt = buildCompanionSystemPrompt({
      bookTitle: book.title,
      chapterTitle: currentChapter?.title ?? '正文',
      chapterIndex,
      pageLabel: `第 ${pageIndex + 1}/${totalPages} 屏`,
      localContext,
      ragBookBlock,
      ragPuzzleBlock,
      userMemBlock,
      config: aiConfig,
      personaOverride: effectivePersona,
      antiSpoilerOverride: effectiveAntiSpoiler,
      steeringBias,
    });
    const usedBias = steeringBias;
    if (usedBias) setSteeringBias(null);

    let accumulated = '';
    let accumulatedReasoning = '';
    let liveMetrics: StreamMetrics | null = null;
    const turnId = createAITurnId('chat');
    try {
      const liveReply = await requestChatCompletionStream(
        aiConfig,
        [
          { role: 'system', content: systemPrompt },
          ...nextHistory.slice(-10).map((t) => ({ role: t.role, content: t.content })),
        ],
        {
          signal: controller.signal,
          turnId,
          onDelta: (delta) => {
            accumulated += delta;
            setStreamingContent(accumulated);
          },
          onReasoningDelta: (delta) => {
            accumulatedReasoning += delta;
            setStreamingReasoning(accumulatedReasoning);
          },
          onMetrics: (m) => {
            liveMetrics = m;
          },
        },
      );

      const topQuote = retrieval.bookHits[0]?.text.slice(0, 80);
      const finalText =
        liveReply !== null
          ? liveReply || accumulated || '（模型返回内容为空）'
          : [
              '（本地 RAG 体验回复）',
              topQuote
                ? `已从书内检索到相关原文（${retrieval.bookHits[0].chapterTitle}）：“${topQuote}…”`
                : '这段内容的核心张力在于“被动接收”与“主动重构”。',
              retrieval.puzzleHits[0]
                ? `关联到你过去的思考「${retrieval.puzzleHits[0].topicTitle}」（${retrieval.puzzleHits[0].dateKey}）。`
                : '对话结束后可点击右上角「存为拼图」沉淀到本书知识拼图墙；登录后可直接使用云端内置 AI，或在设置里填自己的 Key。',
            ].join('\n\n');

      const grounding = verifyCitationGrounding(finalText, [
        localContext,
        ...retrieval.bookHits.map((h) => h.text),
      ]);
      const capturedMetrics = liveMetrics as StreamMetrics | null;

      const assistantTurn: ChatTurnSnapshot = {
        role: 'assistant',
        content: finalText,
        timestamp: Date.now(),
        bookId: book.id,
        citations: retrieval.citations.slice(0, 3),
        memorySources: retrieval.puzzleHits.slice(0, 2).map((p) => ({
          puzzleId: p.id,
          topicTitle: p.topicTitle,
          dateKey: p.dateKey,
        })),
        ...(accumulatedReasoning.trim()
          ? {
              reasoning: accumulatedReasoning.trim(),
              reasoningMs: capturedMetrics?.reasoningMs,
            }
          : {}),
        ...(capturedMetrics
          ? {
              ttftMs: capturedMetrics.ttftMs,
              charsPerSec: capturedMetrics.charsPerSec,
            }
          : {}),
        groundingStatus: grounding.status,
        groundedCount: grounding.groundedCount,
      };
      setChatHistory((prev) => [...prev, assistantTurn]);
      setStreamingContent('');
      setStreamingReasoning('');
      setUnsavedTurns((n) => n + 2);
      await appendChatTurns([userTurn, assistantTurn]);
      refreshCloudCapabilities();
    } catch (err) {
      if (accumulated.trim().length > 0) {
        const partialTurn: ChatTurnSnapshot = {
          role: 'assistant',
          content: `${accumulated.trim()}\n\n[已中断]`,
          timestamp: Date.now(),
          bookId: book.id,
          ...(accumulatedReasoning.trim()
            ? { reasoning: accumulatedReasoning.trim() }
            : {}),
        };
        setChatHistory((prev) => [...prev, partialTurn]);
        await appendChatTurns([userTurn, partialTurn]);
      } else {
        const errTurn: ChatTurnSnapshot = {
          role: 'assistant',
          content: err instanceof Error ? err.message : '请求失败',
          timestamp: Date.now(),
          bookId: book.id,
        };
        setChatHistory((prev) => [...prev, errTurn]);
      }
      setStreamingContent('');
      setStreamingReasoning('');
    } finally {
      setSending(false);
      abortRef.current = null;
    }
  }

  async function handleSavePuzzle() {
    if (!book || chatHistory.length === 0 || savingPuzzle) return;
    setSavingPuzzle(true);
    try {
      const recentTurns = chatHistory.slice(-6);
      const distilled = await distillPuzzleFromChat(
        aiConfig,
        book.title,
        currentChapter?.title ?? '正文',
        recentTurns,
        createAITurnId('puzzle'),
      );
      const citations = recentTurns
        .flatMap((t) => t.citations ?? [])
        .slice(0, 3);
      const tokens = tokenizeText(
        `${distilled.topicTitle} ${distilled.aiSummary} ${distilled.insights.join(' ')} ${distilled.tags.join(' ')}`,
      );
      let embedding: number[] | undefined;
      if (aiConfig.apiKey.trim() && aiConfig.embeddingModel?.trim()) {
        const vecs = await requestEmbeddings(aiConfig, [
          `${distilled.topicTitle}\n${distilled.aiSummary}\n${distilled.insights.join('\n')}`,
        ]);
        embedding = vecs?.[0];
      }
      const now = Date.now();
      const puzzleId = createId('pzl');
      await savePuzzleAndLinkDomino({
        id: puzzleId,
        bookId: book.id,
        bookTitle: book.title,
        dateKey: formatDateKey(),
        chapterIndex,
        topicTitle: distilled.topicTitle,
        userAnchorQuote:
          activeQuoteForAI ||
          recentTurns.find((t) => t.role === 'user')?.content.slice(0, 120) ||
          '',
        aiSummary: distilled.aiSummary,
        insights: distilled.insights,
        citations,
        tags: distilled.tags,
        rawChatTurns: recentTurns,
        tokens,
        embedding,
        createdAt: now,
        updatedAt: now,
      });
      // Seal active book turns in daily snapshot & clear active chat for a clean new topic
      await sealChatTurnsIntoPuzzle(book.id, puzzleId);
      setChatHistory([]);
      setUnsavedTurns(0);
      setActiveQuoteForAI('');
      const nextCount = bookPuzzles.length + 1;
      setSealedCeremony({
        id: puzzleId,
        topicTitle: distilled.topicTitle,
        bookTitle: book.title,
        puzzleCount: nextCount,
      });
      await loadBookAndTodayChat();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存拼图失败');
    } finally {
      setSavingPuzzle(false);
    }
  }

  const singleColumnWidth =
    isSpreadActive && pageWidth > 0
      ? Math.max(200, Math.floor((pageWidth - SPREAD_GAP) / 2))
      : pageWidth;

  const currentPageKey = `${chapterIndex}_${pageIndex}`;
  const currentBookmarks = book.bookmarks ?? [];
  const existingPageBookmark = currentBookmarks.find(
    (bm) => bm.chapterIndex === chapterIndex && bm.pageIndex === pageIndex,
  );

  async function handleToggleBookmark() {
    if (!book || !currentChapter) return;
    let nextBookmarks: BookBookmark[];
    if (existingPageBookmark) {
      nextBookmarks = currentBookmarks.filter((bm) => bm.id !== existingPageBookmark.id);
      showToast('已移除当前页书签');
    } else {
      const snippet =
        currentChapter.paragraphs[0]?.slice(0, 48) || currentChapter.title;
      nextBookmarks = [
        {
          id: createId('bm'),
          chapterIndex,
          chapterTitle: currentChapter.title,
          pageIndex,
          snippet,
          createdAt: Date.now(),
        },
        ...currentBookmarks,
      ];
      playDominoClack(4);
      showToast('已添加书签');
    }
    setBook({ ...book, bookmarks: nextBookmarks });
    await db.books.update(book.id, {
      bookmarks: nextBookmarks,
      updatedAt: Date.now(),
    });
  }

  async function handleDeleteBookmark(bmId: string) {
    if (!book) return;
    const nextBookmarks = currentBookmarks.filter((bm) => bm.id !== bmId);
    setBook({ ...book, bookmarks: nextBookmarks });
    await db.books.update(book.id, {
      bookmarks: nextBookmarks,
      updatedAt: Date.now(),
    });
    showToast('已删除书签');
  }

  async function handleJumpToBookmark(bm: BookBookmark) {
    setShowToc(false);
    setShowHud(false);
    if (bm.chapterIndex !== chapterIndex) {
      await navigateChapter(bm.chapterIndex, { targetPageIndex: bm.pageIndex });
    } else {
      setPageIndex(Math.max(0, Math.min(totalPages - 1, bm.pageIndex)));
    }
    playDominoClack(2);
    showToast(`已跳至书签「${bm.chapterTitle}」`);
  }

  function handlePageStrokesChange(key: string, strokes: InkStrokeRecord[]) {
    if (!book) return;
    const nextMap: Record<string, InkStrokeRecord[]> = {
      ...(book.inkAnnotations ?? {}),
    };
    if (strokes.length === 0) {
      delete nextMap[key];
    } else {
      nextMap[key] = strokes;
    }
    setBook({ ...book, inkAnnotations: nextMap });
    void db.books.update(book.id, {
      inkAnnotations: nextMap,
      updatedAt: Date.now(),
    });
  }

  async function handleGenerateChapterOutline(chIdx: number, force = false) {
    if (!book) return;
    const ch = book.chapters[chIdx];
    if (!ch) return;
    const existing = book.chapterOutlines?.[ch.id];
    if (existing && !force) {
      setExpandedOutlineIds((prev) => {
        const next = new Set(prev);
        if (next.has(ch.id)) next.delete(ch.id);
        else next.add(ch.id);
        return next;
      });
      return;
    }

    setGeneratingOutlineIds((prev) => new Set(prev).add(ch.id));
    try {
      const res = await generateChapterOutline(
        aiConfig,
        book.title,
        ch.title,
        ch.paragraphs,
      );
      const outline: BookChapterOutline = {
        chapterId: ch.id,
        chapterIndex: chIdx,
        summary: res.summary,
        keyPoints: res.keyPoints,
        generatedAt: Date.now(),
      };
      const latestBook = (await db.books.get(book.id)) ?? book;
      const nextOutlines: Record<string, BookChapterOutline> = {
        ...(latestBook.chapterOutlines ?? {}),
        [ch.id]: outline,
      };
      await db.books.update(book.id, {
        chapterOutlines: nextOutlines,
        updatedAt: Date.now(),
      });
      setBook((prev) =>
        prev && prev.id === book.id
          ? { ...prev, chapterOutlines: nextOutlines }
          : prev,
      );
      setExpandedOutlineIds((prev) => new Set(prev).add(ch.id));
      showToast(
        res.isAi
          ? `已生成「${ch.title}」AI 大纲`
          : `已生成「${ch.title}」本地摘要（配置 AI 密钥可深度提炼）`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '生成章节大纲失败');
    } finally {
      setGeneratingOutlineIds((prev) => {
        const next = new Set(prev);
        next.delete(ch.id);
        return next;
      });
    }
  }

  async function handleBatchGenerateOutlines() {
    if (!book) return;
    if (batchOutlineProgress) {
      outlineAbortRef.current?.abort();
      outlineAbortRef.current = null;
      setBatchOutlineProgress(null);
      showToast('已停止批量生成大纲');
      return;
    }

    const targets = book.chapters
      .map((ch, idx) => ({ ch, idx }))
      .filter(({ ch }) => !book.chapterOutlines?.[ch.id]);

    if (targets.length === 0) {
      showToast('本书全部章节均已有大纲');
      return;
    }

    const controller = new AbortController();
    outlineAbortRef.current = controller;
    setBatchOutlineProgress({ current: 0, total: targets.length });

    let workingOutlines: Record<string, BookChapterOutline> = {
      ...(book.chapterOutlines ?? {}),
    };
    let generatedCount = 0;

    try {
      for (let i = 0; i < targets.length; i++) {
        if (controller.signal.aborted) break;
        const { ch, idx } = targets[i];
        setBatchOutlineProgress({ current: i + 1, total: targets.length });
        setGeneratingOutlineIds((prev) => new Set(prev).add(ch.id));

        try {
          const res = await generateChapterOutline(
            aiConfig,
            book.title,
            ch.title,
            ch.paragraphs,
            controller.signal,
          );
          const outline: BookChapterOutline = {
            chapterId: ch.id,
            chapterIndex: idx,
            summary: res.summary,
            keyPoints: res.keyPoints,
            generatedAt: Date.now(),
          };
          workingOutlines = { ...workingOutlines, [ch.id]: outline };
          generatedCount++;

          await db.books.update(book.id, {
            chapterOutlines: workingOutlines,
            updatedAt: Date.now(),
          });
          setBook((prev) =>
            prev && prev.id === book.id
              ? { ...prev, chapterOutlines: workingOutlines }
              : prev,
          );
          setExpandedOutlineIds((prev) => new Set(prev).add(ch.id));
        } finally {
          setGeneratingOutlineIds((prev) => {
            const next = new Set(prev);
            next.delete(ch.id);
            return next;
          });
        }
      }
      if (!controller.signal.aborted && generatedCount > 0) {
        showToast(`已完成 ${generatedCount} 章目录大纲生成`);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        showToast(err instanceof Error ? err.message : '批量生成大纲中断');
      }
    } finally {
      outlineAbortRef.current = null;
      setBatchOutlineProgress(null);
    }
  }

  const totalDisplayPages = isSpreadActive ? totalPages * 2 : totalPages;
  const leftPageNum = isSpreadActive ? pageIndex * 2 + 1 : pageIndex + 1;
  const rightPageNum = Math.min(totalDisplayPages, pageIndex * 2 + 2);

  const currentSavedStrokes = book.inkAnnotations?.[currentPageKey] ?? EMPTY_STROKES;
  const shouldMountAnnotationLayer = annotateMode || currentSavedStrokes.length > 0;

  if (showEpilogue) {
    return (
      <div className={effectivePaperClass}>
        <Suspense
          fallback={
            <div className="fixed inset-0 flex items-center justify-center text-xs opacity-60">
              正在准备终章拼图页…
            </div>
          }
        >
          <BookEpiloguePuzzlePage
            book={book}
            puzzles={bookPuzzles}
            onBackToBook={() => setShowEpilogue(false)}
            onBookUpdated={loadBookAndTodayChat}
            onToast={showToast}
          />
        </Suspense>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 overflow-hidden flex flex-col select-text transition-colors duration-250 ${effectivePaperClass}`}
      style={{
        backgroundColor: 'var(--paper-bg)',
        color: 'var(--paper-fg)',
      }}
    >
      <ReaderCoach />
      {/* Touch / Apple Pencil Freehand Annotation Layer (lazily mounted only when active or page has ink) */}
      {shouldMountAnnotationLayer && (
        <Suspense fallback={null}>
          <TouchAnnotationLayer
            active={annotateMode}
            pageKey={currentPageKey}
            savedStrokes={currentSavedStrokes}
            onStrokesChange={handlePageStrokesChange}
            onExit={() => setAnnotateMode(false)}
            onEnterAI={(sentence, side) => {
              setAnnotateMode(false);
              const oppositeSide: 'left' | 'right' = isSpreadActive
                ? side === 'left'
                  ? 'right'
                  : 'left'
                : 'right';
              openSmartAI(sentence, oppositeSide);
            }}
            onSaveHighlight={async (sentence, colorKey) => {
              if (!currentChapter) return;
              const cleanSentence = sentence.replace(/\u00a0/g, ' ').trim();
              if (cleanSentence.length < 2) return;
              await appendHighlight({
                id: createId('hl'),
                bookId: book.id,
                bookTitle: book.title,
                chapterId: currentChapter.id,
                color: colorKey,
                text: cleanSentence,
                createdAt: Date.now(),
              });
              playDominoClack(3);
              setBookHighlights(await getHighlightsByBook(book.id));
              showToast('已将识别句段存为高亮');
            }}
          />
        </Suspense>
      )}

      {/* Software Brightness Dim & Eye-Care Warmth Overlay (pure composite opacity, zero 9999px shadow) */}
      <PuzzleDropSealOverlay
        ceremony={sealedCeremony}
        onDone={() => setSealedCeremony(null)}
      />
      {eyeCareWarmth && (
        <div
          className="fixed inset-0 z-30 pointer-events-none"
          style={{ backgroundColor: 'rgba(255, 210, 140, 0.14)' }}
        />
      )}
      {readerBrightness < 100 && (
        <div
          className="fixed inset-0 z-30 pointer-events-none"
          style={{
            backgroundColor: `rgba(0, 0, 0, ${((100 - readerBrightness) / 145).toFixed(3)})`,
          }}
        />
      )}

      {/* Whisper-light Header (Chapter Title on left, breathing room on right) */}
      <div
        className="px-6 sm:px-12 pb-2 flex items-center justify-between text-[11px] shrink-0 select-none"
        style={{
          paddingTop: 'max(var(--safe-top), 14px)',
          color: 'var(--paper-muted)',
          opacity: 0.72,
        }}
      >
        <span className="truncate max-w-[65%]">
          {currentChapter?.title || book.title}
        </span>
        <span className="hidden sm:inline font-mono tabular-nums text-[10px]">
          {book.title}
        </span>
      </div>

      {/* One-Tap Return Anchor Pill after jumping to an AI citation */}
      {returnAnchor && (
        <div
          className="fixed top-4 left-1/2 -translate-x-1/2 z-40"
          style={{ marginTop: 'var(--safe-top)' }}
        >
          <button
            type="button"
            onClick={async () => {
              const target = returnAnchor;
              setReturnAnchor(null);
              if (target.chapterIndex !== chapterIndex) {
                await navigateChapter(target.chapterIndex);
              }
              setPageIndex(target.pageIndex);
              playDominoClack(2);
            }}
            className="px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border backdrop-blur-xl shadow-lg transition hover:scale-105 active:scale-95"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            <Undo2 className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
            <span className="truncate max-w-[180px]">返回「{returnAnchor.chapterTitle}」</span>
          </button>
        </div>
      )}

      {/* Main Full-Screen Reading Surface (2-Page Spread on Tablet Landscape / 1-Page on Phone) */}
      <article
        ref={articleRef}
        onClick={handleArticleClick}
        onMouseUp={handleSelection}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        className="relative flex-1 min-h-0 py-2 overflow-hidden"
        style={{
          paddingLeft: `${effectiveMarginX}px`,
          paddingRight: `${effectiveMarginX}px`,
          touchAction: 'pan-y',
        }}
      >
        {/* Tactile Center Book-Spine Binding Gutter Shadow in 2-Page Spread Mode */}
        {isSpreadActive && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-2 left-1/2 -translate-x-1/2 w-16 z-10 reader-spread-gutter"
          >
            {/* Whisper-fine sewn spine centerline */}
            <div
              className="absolute inset-y-6 left-1/2 -translate-x-1/2 w-px opacity-30"
              style={{ backgroundColor: 'var(--paper-border)' }}
            />
          </div>
        )}

        {/* Curl Animation Overlay (keyed by curlSeq so rapid flips restart smoothly) */}
        {curlAnim && pageMode === 'curl' && (
          <div
            key={curlSeq}
            className={`pointer-events-none absolute inset-0 z-10 ${
              curlAnim === 'next' ? 'page-curl-next' : 'page-curl-prev'
            }`}
            style={{ backgroundColor: 'var(--paper-bg)' }}
          />
        )}

        {pageMode === 'scroll' ? (
          /* Vertical Scroll Mode */
          <div
            ref={scrollContainerRef}
            onScroll={(e) => {
              const top = e.currentTarget.scrollTop;
              if (scrollSaveTimerRef.current) {
                window.clearTimeout(scrollSaveTimerRef.current);
              }
              scrollSaveTimerRef.current = window.setTimeout(() => {
                const visPara = findFirstVisibleParagraphIndex(0, 0) ?? 0;
                visibleParaAnchorRef.current = visPara;
                void db.books.update(book.id, {
                  lastScrollTop: Math.round(top),
                  lastParagraphIndex: visPara,
                  lastReadAt: Date.now(),
                });
              }, 350);
            }}
            className="h-full overflow-y-auto max-w-2xl mx-auto pb-20 pr-1"
          >
            <div className="mb-7 space-y-2.5">
              <div
                className="inline-flex items-center gap-2.5 opacity-60"
                style={{ color: 'var(--paper-fg)' }}
              >
                <MysticGlyphIcon kind={pickMysticGlyph(chapterIndex)} size={16} />
                <span className="text-[10px] font-mono tracking-[0.22em] uppercase">
                  CH · {String(chapterIndex + 1).padStart(2, '0')}
                </span>
              </div>
              <h2
                className={`text-xl sm:text-2xl font-semibold tracking-tight ${
                  fontStyle === 'serif' ? 'font-serif-reading' : 'font-editorial'
                }`}
              >
                {currentChapter?.title}
              </h2>
              <div
                className="w-10 h-px opacity-45"
                style={{ backgroundColor: 'var(--paper-fg)' }}
              />
            </div>
            <div
              className={fontStyle === 'serif' ? 'font-serif-reading' : ''}
              style={{ fontSize: `${fontSize}px`, lineHeight }}
            >
              {currentChapter && currentChapter.paragraphs.length > 120 ? (
                <VirtualScrollParagraphs
                  scrollElementRef={scrollContainerRef}
                  count={currentChapter.paragraphs.length}
                  estimateSize={Math.round(fontSize * lineHeight * 3.4)}
                  renderItem={(idx) =>
                    renderSingleParagraph(currentChapter.paragraphs[idx], idx)
                  }
                />
              ) : (
                renderedChapterParagraphs
              )}
            </div>
            <div className="mt-10 pt-6 border-t flex items-center justify-between" style={{ borderColor: 'var(--paper-border)' }}>
              <button
                type="button"
                disabled={chapterIndex === 0}
                onClick={() => void navigateChapter(chapterIndex - 1)}
                className="btn-ghost px-4 py-2 rounded-full text-xs disabled:opacity-35"
              >
                上一章
              </button>
              <button
                type="button"
                disabled={chapterIndex >= book.chapters.length - 1}
                onClick={() => void navigateChapter(chapterIndex + 1)}
                className="btn-primary px-4 py-2 rounded-full text-xs disabled:opacity-35"
              >
                下一章
              </button>
            </div>
          </div>
        ) : (
          /* Paginated 2-Page Spread / 1-Page Mode */
          <div ref={viewportRef} className="w-full h-full overflow-hidden">
            <div
              ref={trackRef}
              className={`h-full ${fontStyle === 'serif' ? 'font-serif-reading' : ''}`}
              style={{
                columnWidth: singleColumnWidth > 0 ? `${singleColumnWidth}px` : 'auto',
                columnGap: `${columnGap}px`,
                columnFill: 'auto',
                fontSize: `${fontSize}px`,
                lineHeight,
                transform:
                  pageWidth > 0
                    ? `translate3d(${-(pageIndex * (pageWidth + columnGap)) + dragOffsetX}px, 0, 0)`
                    : undefined,
                transition:
                  dragOffsetX !== 0 || instantJumpRef.current || pageMode === 'curl'
                    ? 'none'
                    : 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)',
                willChange: pageMode === 'slide' || dragOffsetX !== 0 ? 'transform' : undefined,
              }}
            >
              <div className="mb-6 space-y-2 break-after-avoid">
                <div
                  className="inline-flex items-center gap-2 opacity-60"
                  style={{ color: 'var(--paper-fg)' }}
                >
                  <MysticGlyphIcon kind={pickMysticGlyph(chapterIndex)} size={15} />
                  <span className="text-[10px] font-mono tracking-[0.22em] uppercase">
                    CH · {String(chapterIndex + 1).padStart(2, '0')}
                  </span>
                </div>
                <h2 className="font-editorial text-xl sm:text-2xl font-semibold tracking-tight break-after-avoid">
                  {currentChapter?.title}
                </h2>
                <div
                  className="w-9 h-px opacity-40"
                  style={{ backgroundColor: 'var(--paper-fg)' }}
                />
              </div>
              {renderedChapterParagraphs}
            </div>
          </div>
        )}
      </article>

      {/* Whisper-light Footer (WeRead-style page numbers & clock, zero ads/coins) */}
      <div
        className="px-6 sm:px-12 pt-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums shrink-0 select-none"
        style={{
          paddingBottom: 'max(var(--safe-bottom), 12px)',
          color: 'var(--paper-muted)',
          opacity: 0.65,
        }}
      >
        {isSpreadActive ? (
          <>
            <span>
              {leftPageNum}/{totalDisplayPages}
            </span>
            <div className="flex items-center justify-between w-[calc(50%-32px)]">
              <span>
                {rightPageNum}/{totalDisplayPages}
              </span>
              <span>{clockText}</span>
            </div>
          </>
        ) : (
          <>
            <span>
              {pageMode === 'scroll'
                ? `${progressPct}%`
                : `${pageIndex + 1}/${totalPages}`}
            </span>
            <span>{clockText}</span>
          </>
        )}
      </div>

      {/* Whisper-light Floating Auto-Reading Control Pill */}
      {autoReadMode !== 'off' && !showHud && !selectedQuote && !aiPanelSide && (
        <div
          className="fixed bottom-11 left-1/2 -translate-x-1/2 z-30 px-2.5 py-1.5 rounded-full border backdrop-blur-2xl shadow-lg flex items-center gap-1.5 text-[11px] max-w-[calc(100vw-24px)]"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 90%, transparent)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setAutoPaused((p) => !p)}
            aria-label={autoPaused ? '继续自动阅读' : '暂停自动阅读'}
            className="w-7 h-7 rounded-full inline-flex items-center justify-center transition hover:bg-[var(--surface-2)]"
            style={{ color: 'var(--tint-matcha-ink)' }}
          >
            {autoPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => {
              if (autoReadMode === 'page') {
                setAutoPageSec((s) => Math.min(60, s + 2));
                setAutoResetSeq((v) => v + 1);
              } else {
                setAutoScrollSpeed((s) => Math.max(20, s - 12));
              }
            }}
            className="px-2 py-1 rounded-full hover:bg-[var(--surface-2)] font-mono"
            title="减速"
          >
            慢
          </button>

          <span className="font-mono tabular-nums px-1 opacity-80 whitespace-nowrap">
            {autoReadMode === 'page' ? `${autoPageSec}s/页` : `${autoScrollSpeed}px/s`}
          </span>

          <button
            type="button"
            onClick={() => {
              if (autoReadMode === 'page') {
                setAutoPageSec((s) => Math.max(4, s - 2));
                setAutoResetSeq((v) => v + 1);
              } else {
                setAutoScrollSpeed((s) => Math.min(160, s + 12));
              }
            }}
            className="px-2 py-1 rounded-full hover:bg-[var(--surface-2)] font-mono"
            title="加速"
          >
            快
          </button>

          <button
            type="button"
            onClick={() => setAutoReadMode('off')}
            aria-label="退出自动阅读"
            className="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ==================================================================== */}
      {/* Crisp 1-Row Floating Highlight Capsule (on text selection)           */}
      {/* ==================================================================== */}
      {selectedQuote && !showNoteComposer && (
        <div
          className="fixed bottom-8 left-1/2 -translate-x-1/2 z-40 px-2.5 py-2 rounded-full border backdrop-blur-2xl flex items-center gap-1.5 shadow-xl max-w-[calc(100vw-20px)] overflow-x-auto no-scrollbar"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => {
                setHighlightColor(c.key);
                void handleSaveHighlight(c.key);
              }}
              aria-label={`用${c.label}高亮`}
              title={c.label}
              className="w-6 h-6 rounded-full shrink-0 transition hover:scale-110 active:scale-95 border border-black/10"
              style={{ backgroundColor: c.swatch }}
            />
          ))}

          <span className="w-[1px] h-4 mx-0.5 shrink-0" style={{ backgroundColor: 'var(--border-strong)' }} />

          <button
            type="button"
            onClick={() => openSmartAI(selectedQuote)}
            className="px-2.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1 shrink-0 hover:bg-[var(--surface-2)] transition"
          >
            <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--tint-lilac)' }} />
            <span>问 AI</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNoteComposer(true)}
            className="px-2.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1 shrink-0 hover:bg-[var(--surface-2)] transition"
          >
            <MessageCircle className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
            <span>想法</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const quoteText = selectedQuote;
              const bookTitle = book.title;
              setSelectedQuote('');
              window.getSelection()?.removeAllRanges();
              void import('../../utils/poster').then(({ exportQuoteSharePoster }) => {
                exportQuoteSharePoster({
                  quote: quoteText,
                  bookTitle,
                  dateKey: formatDateKey(),
                });
                showToast('已生成 Ins 风金句分享图');
              });
            }}
            className="px-2.5 py-1 rounded-full text-xs inline-flex items-center gap-1 shrink-0 hover:bg-[var(--surface-2)] transition"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>出图</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const quoteToCopy = selectedQuote;
              setSelectedQuote('');
              window.getSelection()?.removeAllRanges();
              void copyTextSafely(quoteToCopy).then((ok) => {
                showToast(ok ? '已复制原文' : '复制失败，请手动复制');
              });
            }}
            className="p-1.5 rounded-full shrink-0 hover:bg-[var(--surface-2)] transition"
            title="复制"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Quick Note Composer */}
      {selectedQuote && showNoteComposer && (
        <div
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 w-[92vw] max-w-md panel rounded-[24px] p-4 space-y-3 backdrop-blur-2xl"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
            color: 'var(--text)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">写下此刻想法</span>
            <button
              type="button"
              onClick={() => {
                setShowNoteComposer(false);
                setNoteDraft('');
              }}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[11px] line-clamp-2 pl-2.5 border-l-2" style={{ borderColor: 'var(--tint-matcha)', color: 'var(--text-muted)' }}>
            {selectedQuote}
          </p>
          <textarea
            rows={2}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="这段话触发了你什么联想或反问？"
            autoFocus
            className="input-field w-full px-3 py-2 rounded-[14px] text-xs"
          />
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setHighlightColor(c.key)}
                  className="w-5 h-5 rounded-full border transition"
                  style={{
                    backgroundColor: c.swatch,
                    transform: highlightColor === c.key ? 'scale(1.15)' : undefined,
                    borderColor: highlightColor === c.key ? 'var(--text)' : 'transparent',
                  }}
                />
              ))}
              <button
                type="button"
                onClick={noteVoice.toggle}
                aria-label="语音速记想法"
                title={noteVoice.listening ? '停止语音速记' : '语音速记想法'}
                className={`ml-1 p-1.5 rounded-full border transition ${
                  noteVoice.listening ? 'animate-pulse' : 'btn-ghost'
                }`}
                style={
                  noteVoice.listening
                    ? {
                        backgroundColor: 'var(--tint-coral-soft)',
                        borderColor: 'var(--tint-coral)',
                        color: 'var(--tint-coral-ink)',
                      }
                    : undefined
                }
              >
                {noteVoice.listening ? (
                  <MicOff className="w-3.5 h-3.5" />
                ) : (
                  <Mic className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                noteVoice.stop();
                void handleSaveHighlight(highlightColor, noteDraft);
              }}
              className="btn-primary px-4 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1"
            >
              <Check className="w-3.5 h-3.5" />
              <span>保存</span>
            </button>
          </div>
        </div>
      )}

      {/* Existing Highlight Inspector Pill */}
      {inspectedHighlight && (
        <div
          className="fixed bottom-8 left-1/2 -translate-x-1/2 z-40 panel rounded-[22px] p-3.5 w-[92vw] max-w-sm space-y-2.5 backdrop-blur-2xl"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 94%, transparent)',
            color: 'var(--text)',
          }}
        >
          <p className="text-xs line-clamp-2 leading-relaxed">{inspectedHighlight.text}</p>
          {inspectedHighlight.note && (
            <p className="text-[11px] px-2.5 py-1.5 rounded-[12px]" style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}>
              💭 {inspectedHighlight.note}
            </p>
          )}
          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openSmartAI(inspectedHighlight.text)}
                className="btn-ghost px-2.5 py-1 rounded-full text-[11px] inline-flex items-center gap-1"
              >
                <Sparkles className="w-3 h-3" style={{ color: 'var(--tint-lilac)' }} />
                <span>问 AI</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const text = inspectedHighlight.text;
                  const note = inspectedHighlight.note;
                  const bookTitle = book.title;
                  void import('../../utils/poster').then(({ exportQuoteSharePoster }) => {
                    exportQuoteSharePoster({
                      quote: text,
                      bookTitle,
                      dateKey: formatDateKey(),
                      note,
                    });
                    showToast('已生成金句分享图');
                  });
                }}
                className="btn-ghost px-2.5 py-1 rounded-full text-[11px] inline-flex items-center gap-1"
              >
                <ImageIcon className="w-3 h-3" />
                <span>出图</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleDeleteHighlight(inspectedHighlight)}
              className="px-2.5 py-1 rounded-full text-[11px] inline-flex items-center gap-1"
              style={{ color: 'var(--tint-coral-ink)', backgroundColor: 'var(--tint-coral-soft)' }}
            >
              <Trash2 className="w-3 h-3" />
              <span>删除</span>
            </button>
          </div>
        </div>
      )}

      {/* Private Paragraph-End Bubble Popover */}
      {inspectedBubble && (
        <div
          className="fixed bottom-8 left-1/2 -translate-x-1/2 z-40 panel rounded-[24px] p-4 w-[92vw] max-w-md space-y-3 backdrop-blur-2xl max-h-[55dvh] overflow-y-auto"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
            color: 'var(--text)',
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">我的段落思考痕迹</span>
            <button
              type="button"
              onClick={() => setInspectedBubble(null)}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {inspectedBubble.notes.map((n) => (
            <div key={n.id} className="panel-subtle rounded-[16px] p-3 space-y-1">
              <p className="text-[11px] line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                “{n.text}”
              </p>
              <p className="text-xs leading-relaxed">{n.note}</p>
            </div>
          ))}
          {inspectedBubble.puzzles.map((p) => (
            <div key={p.id} className="panel-subtle rounded-[16px] p-3 space-y-1">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <PuzzleIcon className="w-3 h-3" style={{ color: 'var(--tint-lilac)' }} />
                <span>{p.topicTitle}</span>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {p.aiSummary}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* ==================================================================== */}
      {/* WeRead-Style 2-Level Reading Control HUD (Tap Center 1/3)            */}
      {/* ==================================================================== */}
      {showHud && (
        <>
          {/* Top Frosted Bar */}
          <div
            className="fixed top-0 inset-x-0 z-40 border-b backdrop-blur-2xl px-4 sm:px-8 py-3 flex items-center justify-between gap-3"
            style={{
              paddingTop: 'max(var(--safe-top), 12px)',
              backgroundColor: 'color-mix(in srgb, var(--surface) 90%, transparent)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            <button
              type="button"
              onClick={() => setTab('bookshelf')}
              className="inline-flex items-center gap-1 text-xs font-medium hover:opacity-75 transition whitespace-nowrap shrink-0"
            >
              <ChevronLeft className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">返回书廊</span>
              <span className="sm:hidden">书廊</span>
            </button>

            <span className="text-xs font-semibold truncate min-w-0 flex-1 text-center px-1">
              {book.title}
            </span>

            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleToggleBookmark()}
                aria-label={existingPageBookmark ? '移除书签' : '添加书签'}
                title={existingPageBookmark ? '移除当前页书签' : '为当前页添加书签'}
                className="w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 hover:bg-[var(--surface-2)] transition"
                style={{
                  color: existingPageBookmark ? 'var(--tint-butter-ink)' : 'var(--text)',
                  backgroundColor: existingPageBookmark
                    ? 'var(--tint-butter-soft)'
                    : undefined,
                }}
              >
                <Bookmark
                  className="w-4 h-4"
                  fill={existingPageBookmark ? 'currentColor' : 'none'}
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  setAnnotateMode((v) => !v);
                  setShowHud(false);
                  setHudPanel('progress');
                  playDominoClack(2);
                }}
                aria-label="触屏批注模式"
                className="px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 transition whitespace-nowrap shrink-0"
                style={{
                  backgroundColor: annotateMode
                    ? 'var(--tint-matcha-soft)'
                    : 'var(--surface-2)',
                  color: annotateMode ? 'var(--tint-matcha-ink)' : 'var(--text)',
                }}
              >
                <PenTool className="w-3.5 h-3.5 shrink-0" />
                <span>批注</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowBookSearch(true);
                  setShowHud(false);
                }}
                aria-label="书内搜索"
                className="w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 hover:bg-[var(--surface-2)] transition"
              >
                <Search className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => openSmartAI(undefined, 'right')}
                aria-label="打开 AI 伴读"
                className="px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                style={{
                  backgroundColor: 'var(--tint-lilac-soft)',
                  color: 'var(--tint-lilac-ink)',
                }}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">AI 伴读</span>
                <span className="sm:hidden">AI</span>
              </button>
            </div>
          </div>

          {/* Bottom Frosted 2-Level WeRead Console */}
          <div
            className="fixed bottom-0 inset-x-0 z-40 border-t backdrop-blur-2xl rounded-t-[26px] shadow-2xl"
            style={{
              paddingBottom: 'max(var(--safe-bottom), 10px)',
              backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Floating Chapter Preview Pill while dragging the progress slider */}
            {hudPanel === 'progress' && sliderChapterDraft !== null && (
              <div
                className="pointer-events-none absolute -top-14 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full border backdrop-blur-2xl shadow-lg flex items-center gap-2 max-w-[88vw]"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--surface) 96%, transparent)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text)',
                }}
              >
                <span className="text-xs font-medium truncate">
                  {book.chapters[sliderChapterDraft]?.title || `第 ${sliderChapterDraft + 1} 章`}
                </span>
                <span
                  className="text-[11px] font-mono tabular-nums shrink-0"
                  style={{ color: 'var(--tint-matcha-ink)' }}
                >
                  {Math.round(((sliderChapterDraft + 1) / Math.max(1, book.chapters.length)) * 100)}%
                </span>
              </div>
            )}

            {/* Level 2A: Dedicated Brightness & Eye-Care Sheet */}
            {hudPanel === 'brightness' ? (
              <div className="max-w-2xl mx-auto px-5 pt-5 pb-4 space-y-4">
                <div className="flex items-center gap-3">
                  <Sun className="w-4 h-4 shrink-0 opacity-60" />
                  <input
                    type="range"
                    min={40}
                    max={100}
                    value={readerBrightness}
                    onChange={(e) => setReaderBrightness(Number(e.target.value))}
                    className="flex-1 accent-[var(--text)]"
                  />
                  <span
                    className="text-xs font-mono tabular-nums w-10 text-right shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {readerBrightness}%
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={toggleEyeCareWarmth}
                    className="min-h-[44px] px-4 rounded-2xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition active:scale-[0.98]"
                    style={
                      eyeCareWarmth
                        ? {
                            backgroundColor: 'var(--tint-butter-soft)',
                            borderColor: 'var(--tint-butter)',
                            color: 'var(--tint-butter-ink)',
                          }
                        : {
                            backgroundColor: 'var(--surface-2)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }
                    }
                  >
                    <Eye className="w-4 h-4" />
                    <span>{eyeCareWarmth ? '护眼暖光 · 开' : '护眼暖光 · 关'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={toggleDarkMode}
                    className="min-h-[44px] px-4 rounded-2xl border text-xs font-medium inline-flex items-center justify-center gap-2 transition active:scale-[0.98]"
                    style={
                      darkMode
                        ? {
                            backgroundColor: 'var(--tint-lilac-soft)',
                            borderColor: 'var(--tint-lilac)',
                            color: 'var(--tint-lilac-ink)',
                          }
                        : {
                            backgroundColor: 'var(--surface-2)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }
                    }
                  >
                    {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                    <span>{darkMode ? '切换日间纸面' : '切换静夜模式'}</span>
                  </button>
                </div>
              </div>
            ) : hudPanel === 'typography' ? (
              /* Level 2B: WeRead-Style Typography, 5 Paper Swatches & Page-Turn Sheet */
              <div className="max-w-2xl mx-auto px-4 sm:px-5 pt-4 pb-3 space-y-3.5 max-h-[56dvh] overflow-y-auto">
                {/* Font Size + Serif/Sans */}
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] w-8 shrink-0" style={{ color: 'var(--text-muted)' }}>
                    字号
                  </span>
                  <div className="flex-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setFontSize(fontSize - 1)}
                      className="btn-ghost flex-1 min-h-[38px] rounded-full text-xs font-semibold"
                    >
                      A-
                    </button>
                    <span className="text-xs font-mono tabular-nums w-8 text-center">
                      {Math.round(fontSize)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setFontSize(fontSize + 1)}
                      className="btn-ghost flex-1 min-h-[38px] rounded-full text-xs font-semibold"
                    >
                      A+
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={toggleFontStyle}
                    className="btn-ghost px-3 min-h-[38px] rounded-full text-[11px] shrink-0"
                  >
                    {fontStyle === 'serif' ? '衬线宋体' : '现代无衬线'}
                  </button>
                </div>

                {/* 5 Circular WeRead Paper Swatches with Checkmark & Label */}
                <div className="flex items-start gap-2.5">
                  <span className="text-[11px] w-8 shrink-0 pt-2.5" style={{ color: 'var(--text-muted)' }}>
                    背景
                  </span>
                  <div className="flex-1 grid grid-cols-5 gap-1.5">
                    {PAPER_THEMES.map((t) => {
                      const active = paperTheme === t.key;
                      return (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => setPaperTheme(t.key)}
                          title={t.label}
                          className="flex flex-col items-center gap-1 py-0.5 transition active:scale-95"
                        >
                          <span
                            className="w-9 h-9 rounded-full border-2 inline-flex items-center justify-center transition"
                            style={{
                              backgroundColor: t.bg,
                              color: t.fg,
                              borderColor: active ? 'var(--tint-matcha)' : 'var(--border-strong)',
                              boxShadow: active ? '0 0 0 2px var(--tint-matcha-soft)' : undefined,
                            }}
                          >
                            {active && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                          </span>
                          <span
                            className="text-[10px] leading-none"
                            style={{
                              color: active ? 'var(--text)' : 'var(--text-muted)',
                              fontWeight: active ? 600 : 400,
                            }}
                          >
                            {t.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Page Turn Mode + 2-Page Spread Toggle */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-[11px] w-8 shrink-0" style={{ color: 'var(--text-muted)' }}>
                    翻页
                  </span>
                  <div
                    className="flex-1 flex items-center gap-1 p-1 rounded-full"
                    style={{ backgroundColor: 'var(--surface-2)' }}
                  >
                    {PAGE_MODES.map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setPageMode(m.key)}
                        className="flex-1 py-1.5 rounded-full text-[11px] transition"
                        style={
                          pageMode === m.key
                            ? {
                                backgroundColor: 'var(--surface)',
                                color: 'var(--text)',
                                fontWeight: 600,
                                boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                              }
                            : { color: 'var(--text-muted)' }
                        }
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {isWideViewport && pageMode !== 'scroll' && (
                    <button
                      type="button"
                      onClick={toggleTwoPageSpread}
                      className="btn-ghost px-3 py-1.5 rounded-full text-[11px] shrink-0"
                    >
                      {twoPageSpread ? '双页跨屏' : '单页居中'}
                    </button>
                  )}
                </div>

                {/* Continuous Stepless Sliders: Line Height, Paragraph Gap, Page Margin + Bubbles */}
                <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] w-8 shrink-0" style={{ color: 'var(--text-muted)' }}>
                      行距
                    </span>
                    <input
                      type="range"
                      min={1.4}
                      max={2.4}
                      step={0.05}
                      value={lineHeight}
                      onChange={(e) => setLineHeight(Number(e.target.value))}
                      className="flex-1 accent-[var(--text)]"
                    />
                    <span className="text-[11px] font-mono tabular-nums w-9 text-right" style={{ color: 'var(--text-muted)' }}>
                      {lineHeight.toFixed(2)}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-[11px] w-8 shrink-0" style={{ color: 'var(--text-muted)' }}>
                      段距
                    </span>
                    <input
                      type="range"
                      min={0.4}
                      max={2.0}
                      step={0.1}
                      value={paragraphGap}
                      onChange={(e) => setParagraphGap(Number(e.target.value))}
                      className="flex-1 accent-[var(--text)]"
                    />
                    <span className="text-[11px] font-mono tabular-nums w-9 text-right" style={{ color: 'var(--text-muted)' }}>
                      {paragraphGap.toFixed(1)}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-[11px] w-8 shrink-0" style={{ color: 'var(--text-muted)' }}>
                      边距
                    </span>
                    <input
                      type="range"
                      min={16}
                      max={isPhoneViewport ? 28 : 72}
                      step={2}
                      value={isPhoneViewport ? Math.min(pageMarginX, 28) : pageMarginX}
                      onChange={(e) => setPageMarginX(Number(e.target.value))}
                      className="flex-1 accent-[var(--text)]"
                    />
                    <button
                      type="button"
                      onClick={toggleShowParaBubbles}
                      className="px-2.5 py-1 rounded-full text-[10px] border shrink-0 transition"
                      style={
                        showParaBubbles
                          ? {
                              backgroundColor: 'var(--tint-matcha-soft)',
                              borderColor: 'var(--tint-matcha)',
                              color: 'var(--tint-matcha-ink)',
                            }
                          : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
                      }
                    >
                      想法气泡
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* Level 1: Clean Chapter Progress Slider */
              <div className="max-w-2xl mx-auto px-4 sm:px-5 pt-4 pb-2 space-y-2">
                <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <span className="truncate max-w-[75%]">
                    {sliderChapterDraft !== null
                      ? book.chapters[sliderChapterDraft]?.title || currentChapter?.title
                      : currentChapter?.title}
                  </span>
                  <span className="font-mono tabular-nums">
                    {chapterIndex + 1}/{book.chapters.length} · {progressPct}%
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={chapterIndex === 0}
                    onClick={() => void navigateChapter(chapterIndex - 1)}
                    className="w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)] disabled:opacity-30"
                    aria-label="上一章"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, book.chapters.length - 1)}
                    value={sliderChapterDraft ?? chapterIndex}
                    onChange={(e) => setSliderChapterDraft(Number(e.target.value))}
                    onPointerUp={() => {
                      if (sliderChapterDraft !== null && sliderChapterDraft !== chapterIndex) {
                        void navigateChapter(sliderChapterDraft);
                      } else {
                        setSliderChapterDraft(null);
                      }
                    }}
                    onTouchEnd={() => {
                      if (sliderChapterDraft !== null && sliderChapterDraft !== chapterIndex) {
                        void navigateChapter(sliderChapterDraft);
                      } else {
                        setSliderChapterDraft(null);
                      }
                    }}
                    onKeyUp={() => {
                      if (sliderChapterDraft !== null && sliderChapterDraft !== chapterIndex) {
                        void navigateChapter(sliderChapterDraft);
                      }
                    }}
                    className="flex-1 accent-[var(--text)]"
                  />
                  <button
                    type="button"
                    disabled={chapterIndex >= book.chapters.length - 1}
                    onClick={() => void navigateChapter(chapterIndex + 1)}
                    className="w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)] disabled:opacity-30"
                    aria-label="下一章"
                  >
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>

                {/* Auto-Reading Quick Strip (WeRead / Readest style: Timed Page-Turn & Smooth Auto-Scroll) */}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    自动阅读
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (autoReadMode === 'page') {
                          setAutoReadMode('off');
                        } else {
                          if (pageMode === 'scroll') setPageMode('slide');
                          setAutoPaused(false);
                          setAutoReadMode('page');
                          setShowHud(false);
                          showToast(`已开启定时翻页（每 ${autoPageSec} 秒）`);
                        }
                      }}
                      className="px-2.5 py-1 rounded-full text-[11px] border inline-flex items-center gap-1 transition"
                      style={
                        autoReadMode === 'page'
                          ? {
                              backgroundColor: 'var(--tint-matcha-soft)',
                              borderColor: 'var(--tint-matcha)',
                              color: 'var(--tint-matcha-ink)',
                            }
                          : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
                      }
                    >
                      <Play className="w-3 h-3" />
                      <span>定时翻页</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (autoReadMode === 'scroll') {
                          setAutoReadMode('off');
                        } else {
                          if (pageMode !== 'scroll') setPageMode('scroll');
                          setAutoPaused(false);
                          setAutoReadMode('scroll');
                          setShowHud(false);
                          showToast('已开启丝滑自动滚动');
                        }
                      }}
                      className="px-2.5 py-1 rounded-full text-[11px] border inline-flex items-center gap-1 transition"
                      style={
                        autoReadMode === 'scroll'
                          ? {
                              backgroundColor: 'var(--tint-matcha-soft)',
                              borderColor: 'var(--tint-matcha)',
                              color: 'var(--tint-matcha-ink)',
                            }
                          : { borderColor: 'var(--border)', color: 'var(--text-muted)' }
                      }
                    >
                      <ArrowUpDown className="w-3 h-3" />
                      <span>自动滚动</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Bottom 4 Action Icons (目录 / AI 伴读 / 亮度 / 排版 — 48px touch targets) */}
            <div
              className="max-w-2xl mx-auto grid grid-cols-4 pt-1 border-t"
              style={{ borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                onClick={() => {
                  setShowToc(true);
                  setShowHud(false);
                  setHudPanel('progress');
                }}
                className="min-h-[48px] py-2 flex flex-col items-center justify-center gap-1 text-[11px] active:scale-95 transition"
                style={{ color: 'var(--text-muted)' }}
              >
                <List className="w-4 h-4" />
                <span>目录</span>
              </button>
              <button
                type="button"
                onClick={() => openSmartAI(undefined, 'right')}
                className="min-h-[48px] py-2 flex flex-col items-center justify-center gap-1 text-[11px] active:scale-95 transition"
                style={{ color: 'var(--text-muted)' }}
              >
                <Sparkles className="w-4 h-4" />
                <span>AI 伴读</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setHudPanel((prev) => (prev === 'brightness' ? 'progress' : 'brightness'))
                }
                className="min-h-[48px] py-2 flex flex-col items-center justify-center gap-1 text-[11px] active:scale-95 transition"
                style={{
                  color: hudPanel === 'brightness' ? 'var(--text)' : 'var(--text-muted)',
                  fontWeight: hudPanel === 'brightness' ? 600 : 400,
                }}
              >
                {darkMode ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                <span>亮度</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setHudPanel((prev) => (prev === 'typography' ? 'progress' : 'typography'))
                }
                className="min-h-[48px] py-2 flex flex-col items-center justify-center gap-1 text-[11px] active:scale-95 transition"
                style={{
                  color: hudPanel === 'typography' ? 'var(--text)' : 'var(--text-muted)',
                  fontWeight: hudPanel === 'typography' ? 600 : 400,
                }}
              >
                <Type className="w-4 h-4" />
                <span>排版</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* ==================================================================== */}
      {/* Resizable & Shape-Switchable Page-Over AI Companion Card             */}
      {/* ==================================================================== */}
      {aiPanelSide && (() => {
        const isBottomSheet = !isWideViewport || aiPanelSide === 'bottom';
        const isFloatCard = isWideViewport && aiPanelSide === 'float';
        const isLeftDock = isWideViewport && aiPanelSide === 'left';
        const isRightDock = isWideViewport && aiPanelSide === 'right';

        const startResize = (
          e: React.PointerEvent,
          axis: 'x' | 'y',
          invert: boolean,
        ) => {
          e.preventDefault();
          e.stopPropagation();
          resizingRef.current = {
            axis,
            startPos: axis === 'x' ? e.clientX : e.clientY,
            startVal: axis === 'x' ? aiWidthPct : aiHeightVh,
            invert,
          };
          const onMove = (ev: PointerEvent) => {
            const st = resizingRef.current;
            if (!st) return;
            if (st.axis === 'x') {
              const deltaPct =
                ((ev.clientX - st.startPos) / Math.max(1, window.innerWidth)) *
                100 *
                (st.invert ? -1 : 1);
              setAiWidthPct(Math.max(32, Math.min(76, Math.round(st.startVal + deltaPct))));
            } else {
              const deltaVh =
                ((st.startPos - ev.clientY) / Math.max(1, window.innerHeight)) * 100;
              setAiHeightVh(Math.max(38, Math.min(88, Math.round(st.startVal + deltaVh))));
            }
          };
          const cleanupResize = () => {
            resizingRef.current = null;
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            resizeCleanupRef.current = null;
          };
          const onUp = () => cleanupResize();
          resizeCleanupRef.current?.();
          resizeCleanupRef.current = cleanupResize;
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
        };

        return (
          <aside
            className={`fixed z-40 panel backdrop-blur-2xl flex flex-col overflow-hidden ${
              isBottomSheet
                ? 'inset-x-0 bottom-0 rounded-t-[28px]'
                : isFloatCard
                  ? 'top-14 left-1/2 -translate-x-1/2 rounded-[28px]'
                  : isRightDock
                    ? 'top-5 bottom-5 right-5 rounded-[28px]'
                    : 'top-5 bottom-5 left-5 rounded-[28px]'
            }`}
            style={{
              width: isBottomSheet
                ? '100%'
                : isFloatCard
                  ? `${Math.min(68, Math.max(38, aiWidthPct))}vw`
                  : `${aiWidthPct}vw`,
              height: isBottomSheet
                ? `${aiHeightVh}dvh`
                : isFloatCard
                  ? `${aiHeightVh}dvh`
                  : undefined,
              backgroundColor: 'color-mix(in srgb, var(--surface) 93%, transparent)',
              color: 'var(--text)',
              boxShadow: '0 24px 60px -16px rgba(24, 24, 27, 0.24)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Interactive Resize Handle */}
            {isBottomSheet && (
              <div
                onPointerDown={(e) => startResize(e, 'y', false)}
                className="w-full py-2 flex justify-center cursor-ns-resize touch-none shrink-0"
                title="上下拖动调整高度"
              >
                <span className="w-10 h-1 rounded-full" style={{ backgroundColor: 'var(--border-strong)' }} />
              </div>
            )}
            {(isRightDock || isLeftDock) && (
              <div
                onPointerDown={(e) => startResize(e, 'x', isRightDock)}
                className={`absolute inset-y-0 w-3 z-20 cursor-ew-resize touch-none flex items-center justify-center ${
                  isRightDock ? 'left-0' : 'right-0'
                }`}
                title="左右拖动调整宽度"
              >
                <span className="w-1 h-12 rounded-full opacity-40 hover:opacity-90 transition" style={{ backgroundColor: 'var(--text-muted)' }} />
              </div>
            )}

            {/* AI Header with Shape Switcher */}
            <div
              className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--tint-lilac)' }} />
                <span className="text-sm font-semibold truncate">AI 伴读</span>
                {isWideViewport && (
                  <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full text-[10px]" style={{ backgroundColor: 'var(--surface-2)' }}>
                    {(
                      [
                        { k: 'left', l: '左页' },
                        { k: 'right', l: '右页' },
                        { k: 'float', l: '浮窗' },
                        { k: 'bottom', l: '底部' },
                      ] as const
                    ).map((s) => (
                      <button
                        key={s.k}
                        type="button"
                        onClick={() => setAiPanelSide(s.k)}
                        className="px-2 py-0.5 rounded-full transition"
                        style={
                          aiPanelSide === s.k
                            ? { backgroundColor: 'var(--surface)', color: 'var(--text)', fontWeight: 600 }
                            : { color: 'var(--text-muted)' }
                        }
                      >
                        {s.l}
                      </button>
                    ))}
                  </div>
                )}
                {cloudRemaining !== null && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-mono shrink-0"
                    style={{
                      backgroundColor: cloudRemaining <= 3 ? 'var(--tint-coral-soft)' : 'var(--surface-2)',
                      color: cloudRemaining <= 3 ? 'var(--tint-coral-ink)' : 'var(--text-muted)',
                    }}
                    title="今日云端 AI 剩余次数（普通用户限额）"
                  >
                    今日剩余 {cloudRemaining} 次
                  </span>
                )}
              </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {bookPuzzles.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setTocTab('puzzles');
                    setShowToc(true);
                  }}
                  className="px-2.5 py-1.5 rounded-full text-[11px] font-mono inline-flex items-center gap-1 transition hover:opacity-85"
                  style={{
                    backgroundColor: 'var(--tint-lilac-soft)',
                    color: 'var(--tint-lilac-ink)',
                  }}
                  title="查看本书已封存的历史思考拼图"
                >
                  <span>已封存 {bookPuzzles.length}</span>
                </button>
              )}
              <button
                type="button"
                disabled={savingPuzzle || chatHistory.length === 0}
                onClick={() => void handleSavePuzzle()}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40 transition"
                style={{
                  backgroundColor:
                    unsavedTurns >= 2 ? 'var(--tint-matcha-soft)' : 'var(--surface-2)',
                  color:
                    unsavedTurns >= 2 ? 'var(--tint-matcha-ink)' : 'var(--text)',
                }}
              >
                <PuzzleIcon className="w-3.5 h-3.5" />
                <span>{savingPuzzle ? '提炼中…' : '存为拼图'}</span>
              </button>
              <button
                type="button"
                onClick={() => setAiPanelSide(null)}
                aria-label="收起 AI 伴读"
                className="w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Per-Book Companion Persona & Anti-Spoiler Quick Strip */}
          <div
            className="px-4 py-1.5 border-b flex items-center justify-between gap-2 overflow-x-auto no-scrollbar shrink-0"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-2)' }}
          >
            <div className="flex items-center gap-1 shrink-0">
              {COMPANION_PERSONAS.map((p) => {
                const cur = bookPersonaOverride ?? aiConfig.persona ?? 'editor';
                const active = cur === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setBookPersonaOverride(p.id);
                      if (p.forceAntiSpoiler) setBookAntiSpoilerOverride(true);
                    }}
                    className="px-2 py-0.5 rounded-full text-[10.5px] font-medium transition shrink-0"
                    style={
                      active
                        ? { backgroundColor: 'var(--text)', color: 'var(--surface)' }
                        : { color: 'var(--text-muted)' }
                    }
                    title={p.tagline}
                  >
                    {p.name.slice(0, 4)}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() =>
                setBookAntiSpoilerOverride((prev) => {
                  const cur = prev ?? (aiConfig.antiSpoiler !== false);
                  return !cur;
                })
              }
              className="px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 border transition"
              style={{
                borderColor:
                  (bookAntiSpoilerOverride ?? (aiConfig.antiSpoiler !== false))
                    ? 'var(--tint-matcha)'
                    : 'var(--border)',
                color:
                  (bookAntiSpoilerOverride ?? (aiConfig.antiSpoiler !== false))
                    ? 'var(--tint-matcha-ink)'
                    : 'var(--text-muted)',
              }}
              title="防剧透模式：RAG 仅召回当前章节及之前的原文"
            >
              {(bookAntiSpoilerOverride ?? (aiConfig.antiSpoiler !== false))
                ? '防剧透 ✓'
                : '防剧透 关'}
            </button>
          </div>

          {/* Reading Skills Quick Pills */}
          <div className="px-4 py-2.5 border-b flex items-center gap-1.5 overflow-x-auto shrink-0" style={{ borderColor: 'var(--border)' }}>
            {readingSkills.map((skill) => (
              <button
                key={skill.id}
                type="button"
                disabled={sending}
                title={skill.description ? `${skill.description} — ${skill.prompt}` : skill.prompt}
                onClick={() => void sendAIMessage(skill.prompt, skill.name)}
                className="px-3 py-1 rounded-full text-[11px] font-medium shrink-0 border transition hover:opacity-85 disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                }}
              >
                {skill.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setTab('settings')}
              title="前往设置管理或启用更多阅读技能"
              className="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 border border-dashed transition hover:opacity-85"
              style={{
                borderColor: 'var(--border)',
                color: 'var(--text-muted)',
              }}
            >
              + 技能库
            </button>
          </div>

          {/* Chat Stream */}
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5 text-xs">
            {chatHistory.length === 0 && !streamingContent && (
              <div className="py-10 text-center space-y-2">
                <p className="text-sm font-medium">随时向这本书提问</p>
                <p className="text-xs max-w-xs mx-auto" style={{ color: 'var(--text-muted)' }}>
                  点击上方快捷技能，或直接输入问题；回答会自动检索本书原文与你过去的思考拼图。
                </p>
              </div>
            )}

            {chatHistory.map((turn, idx) => {
              const isLatestAssistant =
                turn.role === 'assistant' && idx === chatHistory.length - 1;
              return (
                <div
                  key={idx}
                  className={`flex flex-col ${
                    turn.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  {turn.role === 'assistant' && turn.reasoning && (
                    <details
                      open={aiConfig.collapseReasoning === false}
                      className="max-w-[90%] mb-1.5 rounded-2xl border px-3 py-1.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <summary className="cursor-pointer select-none font-medium">
                        思考过程
                        {turn.reasoningMs
                          ? ` · ${(turn.reasoningMs / 1000).toFixed(1)}s`
                          : ''}
                      </summary>
                      <div className="mt-1.5 pt-1.5 border-t whitespace-pre-wrap leading-relaxed max-h-40 overflow-y-auto" style={{ borderColor: 'var(--border)' }}>
                        {turn.reasoning}
                      </div>
                    </details>
                  )}

                  <div
                    className="max-w-[90%] rounded-[18px] px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap"
                    style={
                      turn.role === 'user'
                        ? {
                            backgroundColor: 'var(--text)',
                            color: 'var(--surface)',
                          }
                        : {
                            backgroundColor: 'var(--surface-2)',
                            color: 'var(--text)',
                          }
                    }
                  >
                    {turn.content}
                  </div>

                  {/* Timestamp + Telemetry + Zero-Token Citation Grounding Badge */}
                  <div className="flex flex-wrap items-center gap-2 mt-1 px-1 text-[10px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {turn.timestamp > 0 && (
                      <span className="opacity-75">{formatTimeOnly(turn.timestamp)}</span>
                    )}
                    {turn.role === 'assistant' && turn.ttftMs && (
                      <span className="opacity-75">
                        首字 {(turn.ttftMs / 1000).toFixed(1)}s
                        {turn.charsPerSec ? ` · ${turn.charsPerSec}字/s` : ''}
                      </span>
                    )}
                    {turn.role === 'assistant' && turn.groundingStatus === 'grounded' && (
                      <span
                        className="px-1.5 py-0.5 rounded-full font-sans font-medium"
                        style={{
                          backgroundColor: 'var(--tint-matcha-soft)',
                          color: 'var(--tint-matcha-ink)',
                        }}
                        title="回答中引用的句子已在当前书段上下文中核验命中"
                      >
                        原文锚定 ✓{turn.groundedCount ? ` (${turn.groundedCount})` : ''}
                      </span>
                    )}
                    {turn.role === 'assistant' && turn.groundingStatus === 'inferred' && (
                      <span
                        className="px-1.5 py-0.5 rounded-full font-sans"
                        style={{
                          backgroundColor: 'var(--tint-butter-soft)',
                          color: 'var(--tint-butter-ink)',
                        }}
                        title="回答包含较多模型推论或未在当前段落逐字命中的引述"
                      >
                        含推论参考
                      </span>
                    )}
                  </div>

                  {/* 1-Tap Live Micro-Steering Pills on Latest Assistant Turn */}
                  {isLatestAssistant && !sending && (
                    <div className="flex items-center gap-1.5 mt-1.5 px-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSteeringBias('shorter');
                          showToast('已标记：下一轮回答将更精简凝练');
                        }}
                        className="px-2 py-0.5 rounded-full text-[10px] border transition hover:bg-[var(--surface-2)]"
                        style={{
                          borderColor:
                            steeringBias === 'shorter'
                              ? 'var(--semantic-focus)'
                              : 'var(--border)',
                          color:
                            steeringBias === 'shorter'
                              ? 'var(--semantic-focus)'
                              : 'var(--text-muted)',
                        }}
                      >
                        再简短点
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSteeringBias('sharper');
                          showToast('已标记：下一轮将更犀利地挑战前提');
                        }}
                        className="px-2 py-0.5 rounded-full text-[10px] border transition hover:bg-[var(--surface-2)]"
                        style={{
                          borderColor:
                            steeringBias === 'sharper'
                              ? 'var(--semantic-focus)'
                              : 'var(--border)',
                          color:
                            steeringBias === 'sharper'
                              ? 'var(--semantic-focus)'
                              : 'var(--text-muted)',
                        }}
                      >
                        更犀利些
                      </button>
                    </div>
                  )}

                  {turn.citations && turn.citations.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {turn.citations.map((c, ci) => (
                        <button
                          key={ci}
                          type="button"
                          onClick={() => void jumpToCitation(c)}
                          className="text-[10px] px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 transition hover:opacity-80"
                          style={{
                            backgroundColor: 'var(--tint-sky-soft)',
                            color: 'var(--tint-sky-ink)',
                          }}
                        >
                          <BookOpen className="w-2.5 h-2.5" />
                          <span className="truncate max-w-[160px]">{c.chapterTitle}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {sending && !streamingContent && !streamingReasoning && (
              <div
                className="max-w-[90%] rounded-[18px] px-3.5 py-2.5 leading-relaxed inline-flex items-center gap-2"
                style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
                <span>正在检索原文与思考中…</span>
              </div>
            )}

            {streamingReasoning && (
              <details
                open={!streamingContent}
                className="max-w-[90%] rounded-2xl border px-3 py-1.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-muted)',
                }}
              >
                <summary className="cursor-pointer select-none font-medium">
                  {streamingContent ? '思考过程（已完成）' : '深度思考中…'}
                </summary>
                <div className="mt-1.5 pt-1.5 border-t whitespace-pre-wrap leading-relaxed max-h-36 overflow-y-auto" style={{ borderColor: 'var(--border)' }}>
                  {streamingReasoning}
                </div>
              </details>
            )}

            {streamingContent && (
              <div
                className="max-w-[90%] rounded-[18px] px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                {streamingContent}
                <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Quoted Excerpt + Input Bar (with Voice Input) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              aiVoice.stop();
              const combined = `${chatInput} ${interimChatVoice}`.trim();
              setInterimChatVoice('');
              void sendAIMessage(combined);
            }}
            className="p-3.5 border-t space-y-2 shrink-0"
            style={{
              borderColor: 'var(--border)',
              paddingBottom: isWideViewport ? '14px' : 'max(var(--safe-bottom), 14px)',
            }}
          >
            {activeQuoteForAI && (
              <div
                className="px-3 py-1.5 rounded-[12px] text-[11px] flex items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--tint-butter-soft)',
                  color: 'var(--tint-butter-ink)',
                }}
              >
                <span className="truncate">引用：{activeQuoteForAI}</span>
                <button
                  type="button"
                  onClick={() => setActiveQuoteForAI('')}
                  className="shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={aiVoice.toggle}
                aria-label={aiVoice.listening ? '停止语音输入' : '语音提问'}
                title={aiVoice.listening ? '点击停止语音' : '点击语音提问'}
                className={`w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0 border transition ${
                  aiVoice.listening ? 'animate-pulse' : 'btn-ghost'
                }`}
                style={
                  aiVoice.listening
                    ? {
                        backgroundColor: 'var(--tint-coral-soft)',
                        borderColor: 'var(--tint-coral)',
                        color: 'var(--tint-coral-ink)',
                      }
                    : undefined
                }
              >
                {aiVoice.listening ? (
                  <MicOff className="w-4 h-4" />
                ) : (
                  <Mic className="w-4 h-4" />
                )}
              </button>
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={
                  interimChatVoice
                    ? `正在识别：${interimChatVoice}`
                    : aiVoice.listening
                      ? '正在聆听…'
                      : '针对当前书页打字或语音提问…'
                }
                className="input-field flex-1 px-3.5 py-2 rounded-full text-xs"
              />
              {sending ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="btn-ghost w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0"
                  title="停止生成"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!chatInput.trim() && !interimChatVoice.trim()}
                  className="btn-primary w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0 disabled:opacity-35"
                  title="发送"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              )}
            </div>
          </form>
        </aside>
        );
      })()}

      {/* ==================================================================== */}
      {/* WeRead-Style Horizontal Full-Width Bottom-Up TOC Sheet               */}
      {/* ==================================================================== */}
      {showToc && (
        <div
          className="fixed inset-0 z-50 bg-black/22 backdrop-blur-[2px] flex flex-col justify-end"
          onClick={() => setShowToc(false)}
        >
          <div
            className="panel w-full h-[86dvh] rounded-t-[28px] flex flex-col overflow-hidden backdrop-blur-2xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 96%, transparent)',
              color: 'var(--text)',
              boxShadow: '0 -16px 48px -12px rgba(24, 24, 27, 0.16)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Top Book Identity Row + Search Pill (matching mobile & iPad WeRead layout) */}
            <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 pt-4 sm:pt-5 pb-3 space-y-3.5 shrink-0">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {book.coverDataUrl ? (
                    <img
                      src={book.coverDataUrl}
                      alt={book.title}
                      className="w-11 h-14 rounded-[10px] object-cover border shrink-0"
                      style={{ borderColor: 'var(--border)' }}
                    />
                  ) : (
                    <div
                      className="w-11 h-14 rounded-[10px] shrink-0 flex items-end justify-end p-1.5"
                      style={{ backgroundColor: 'var(--tint-matcha-soft)' }}
                    >
                      <span className="w-3 h-2 rounded-[3px]" style={{ backgroundColor: 'var(--tint-matcha)' }} />
                    </div>
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <h3 className="text-base font-semibold tracking-tight truncate">
                      {book.title}
                    </h3>
                    <p className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                      {book.author || '本地精读藏书'} · 已读 {progressPct}% · 共 {book.chapters.length} 章
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setShowToc(false);
                    setShowBookSearch(true);
                  }}
                  className="px-3.5 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5 shrink-0 transition hover:opacity-85"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>搜全文</span>
                </button>
              </div>

              {/* Tabs Row: 目录 · 划线 · 拼图 · 终章拼图 + 正序/倒序 */}
              <div className="flex items-center justify-between gap-2 sm:gap-4 border-b pb-2.5" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-baseline gap-3.5 sm:gap-6 text-sm overflow-x-auto no-scrollbar whitespace-nowrap min-w-0 py-0.5">
                  <button
                    type="button"
                    onClick={() => setTocTab('chapters')}
                    style={{
                      fontWeight: tocTab === 'chapters' ? 600 : 400,
                      color: tocTab === 'chapters' ? 'var(--text)' : 'var(--text-muted)',
                    }}
                  >
                    目录
                    <span className="text-xs font-mono ml-1 opacity-60">{book.chapters.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTocTab('bookmarks')}
                    style={{
                      fontWeight: tocTab === 'bookmarks' ? 600 : 400,
                      color: tocTab === 'bookmarks' ? 'var(--text)' : 'var(--text-muted)',
                    }}
                  >
                    书签
                    <span className="text-xs font-mono ml-1 opacity-60">{currentBookmarks.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTocTab('highlights')}
                    style={{
                      fontWeight: tocTab === 'highlights' ? 600 : 400,
                      color: tocTab === 'highlights' ? 'var(--text)' : 'var(--text-muted)',
                    }}
                  >
                    划线
                    <span className="text-xs font-mono ml-1 opacity-60">{bookHighlights.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTocTab('puzzles')}
                    style={{
                      fontWeight: tocTab === 'puzzles' ? 600 : 400,
                      color: tocTab === 'puzzles' ? 'var(--text)' : 'var(--text-muted)',
                    }}
                  >
                    拼图
                    <span className="text-xs font-mono ml-1 opacity-60">{bookPuzzles.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToc(false);
                      setShowEpilogue(true);
                    }}
                    className="text-xs px-2.5 py-0.5 rounded-full transition"
                    style={{
                      backgroundColor: 'var(--tint-matcha-soft)',
                      color: 'var(--tint-matcha-ink)',
                    }}
                  >
                    终章拼图页 →
                  </button>
                </div>

                {tocTab === 'chapters' && (
                  <button
                    type="button"
                    onClick={() => setTocReversed((r) => !r)}
                    className="text-xs inline-flex items-center gap-1 shrink-0 transition hover:opacity-80"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" />
                    <span>{tocReversed ? '倒序' : '正序'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Full-Width Scrollable Content */}
            <div className="flex-1 overflow-y-auto">
              <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-2">
                {tocTab === 'chapters' && (() => {
                  const outlinesMap = book.chapterOutlines ?? {};
                  const generatedCount = book.chapters.filter((c) => Boolean(outlinesMap[c.id])).length;
                  const allExpanded =
                    generatedCount > 0 &&
                    book.chapters.every(
                      (c) => !outlinesMap[c.id] || expandedOutlineIds.has(c.id),
                    );
                  return (
                    <>
                      {/* AI Chapter Outline Toolbar */}
                      <div
                        className="py-2.5 mb-1 border-b flex flex-wrap items-center justify-between gap-2"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                          <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha-ink)' }} />
                          <span>AI 章节大纲</span>
                          <span className="font-mono tabular-nums text-[11px] opacity-80">
                            {generatedCount}/{book.chapters.length}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleGenerateChapterOutline(chapterIndex, true)}
                            disabled={generatingOutlineIds.has(book.chapters[chapterIndex]?.id || '')}
                            className="px-2.5 py-1 rounded-full text-[11px] font-medium transition hover:opacity-85 disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--surface-2)',
                              color: 'var(--text)',
                            }}
                          >
                            {generatingOutlineIds.has(book.chapters[chapterIndex]?.id || '')
                              ? '生成当前章…'
                              : '生成当前章'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleBatchGenerateOutlines()}
                            className="px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition hover:opacity-85"
                            style={{
                              backgroundColor: batchOutlineProgress
                                ? 'var(--tint-coral-soft)'
                                : 'var(--tint-matcha-soft)',
                              color: batchOutlineProgress
                                ? 'var(--tint-coral-ink)'
                                : 'var(--tint-matcha-ink)',
                            }}
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>
                              {batchOutlineProgress
                                ? `停止 (${batchOutlineProgress.current}/${batchOutlineProgress.total})`
                                : generatedCount > 0 && generatedCount < book.chapters.length
                                  ? '补全全书大纲'
                                  : 'AI 生成全书大纲'}
                            </span>
                          </button>
                          {generatedCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                if (allExpanded) {
                                  setExpandedOutlineIds(new Set());
                                } else {
                                  setExpandedOutlineIds(
                                    new Set(
                                      book.chapters
                                        .filter((c) => Boolean(outlinesMap[c.id]))
                                        .map((c) => c.id),
                                    ),
                                  );
                                }
                              }}
                              className="px-2 py-1 rounded-full text-[11px] transition hover:opacity-80"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {allExpanded ? '全部收起' : '全部展开'}
                            </button>
                          )}
                        </div>
                      </div>

                      {(tocReversed
                        ? [...book.chapters].map((ch, idx) => ({ ch, idx })).reverse()
                        : book.chapters.map((ch, idx) => ({ ch, idx }))
                      ).map(({ ch, idx }) => {
                        const active = idx === chapterIndex;
                        const markCount = chapterMarkerCounts.get(ch.id) ?? 0;
                        const outline = outlinesMap[ch.id];
                        const isExpanded = Boolean(outline && expandedOutlineIds.has(ch.id));
                        const isGenerating = generatingOutlineIds.has(ch.id);

                        return (
                          <div
                            key={ch.id}
                            ref={active ? activeTocRowRef : undefined}
                            className="border-b"
                            style={{ borderColor: 'var(--border)' }}
                          >
                            <div className="min-h-[48px] py-2.5 flex items-center justify-between gap-3">
                              <button
                                type="button"
                                onClick={() => void navigateChapter(idx)}
                                className="flex-1 min-w-0 text-left text-sm flex items-center gap-2 transition hover:opacity-80"
                                style={{
                                  color: active ? 'var(--tint-matcha-ink)' : 'var(--text)',
                                  fontWeight: active ? 600 : 400,
                                }}
                              >
                                {active && (
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{ backgroundColor: 'var(--tint-matcha)' }}
                                  />
                                )}
                                <span className="truncate">{ch.title}</span>
                              </button>
                              <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums text-xs">
                                {markCount > 0 && (
                                  <span
                                    className="inline-flex items-center gap-1 text-[11px]"
                                    style={{ color: 'var(--tint-matcha-ink)' }}
                                  >
                                    <span
                                      className="w-1.5 h-1.5 rounded-full"
                                      style={{ backgroundColor: 'var(--tint-matcha)' }}
                                    />
                                    {markCount}
                                  </span>
                                )}
                                <span style={{ color: 'var(--text-muted)' }}>
                                  {ch.charCount} 字
                                </span>
                                <button
                                  type="button"
                                  disabled={isGenerating}
                                  onClick={() => void handleGenerateChapterOutline(idx)}
                                  className="px-2 py-0.5 rounded-full text-[11px] font-sans inline-flex items-center gap-1 transition hover:opacity-85 disabled:opacity-50"
                                  style={{
                                    backgroundColor: outline
                                      ? 'var(--tint-matcha-soft)'
                                      : 'var(--surface-2)',
                                    color: outline
                                      ? 'var(--tint-matcha-ink)'
                                      : 'var(--text-muted)',
                                  }}
                                  title={outline ? '查看或收起章节大纲' : '生成本章 AI 大纲'}
                                >
                                  <Sparkles className="w-2.5 h-2.5" />
                                  <span>
                                    {isGenerating ? '生成中' : outline ? '大纲' : 'AI 大纲'}
                                  </span>
                                  {outline &&
                                    (isExpanded ? (
                                      <ChevronDown className="w-3 h-3" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3" />
                                    ))}
                                </button>
                              </div>
                            </div>

                            {isExpanded && outline && (
                              <div
                                className="mb-3 ml-2 pl-3.5 pr-3 py-2.5 rounded-[14px] space-y-2 text-xs"
                                style={{
                                  backgroundColor: 'var(--surface-2)',
                                  borderLeft: '2px solid var(--tint-matcha)',
                                }}
                              >
                                <p className="font-medium leading-relaxed">{outline.summary}</p>
                                {outline.keyPoints.length > 0 && (
                                  <ul
                                    className="space-y-1 text-[11px] leading-relaxed"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {outline.keyPoints.map((pt, pi) => (
                                      <li key={pi} className="flex items-start gap-1.5">
                                        <span className="mt-1 w-1 h-1 rounded-full shrink-0 bg-current opacity-60" />
                                        <span>{pt}</span>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                                <div
                                  className="pt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <span>生成于 {formatDateTime(outline.generatedAt)}</span>
                                  <div className="flex items-center gap-2 font-sans">
                                    <button
                                      type="button"
                                      disabled={isGenerating}
                                      onClick={() => void handleGenerateChapterOutline(idx, true)}
                                      className="inline-flex items-center gap-1 hover:opacity-80 disabled:opacity-50"
                                    >
                                      <RefreshCw className="w-2.5 h-2.5" />
                                      <span>重新生成</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void navigateChapter(idx)}
                                      className="font-medium hover:opacity-80"
                                      style={{ color: 'var(--tint-matcha-ink)' }}
                                    >
                                      进入阅读 →
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </>
                  );
                })()}

                {tocTab === 'bookmarks' &&
                  (currentBookmarks.length === 0 ? (
                    <p className="text-center text-xs py-16" style={{ color: 'var(--text-muted)' }}>
                      本书暂无书签，阅读时点屏幕中央 → 顶栏书签图标即可插签
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 py-2">
                      {currentBookmarks.map((bm) => (
                        <div
                          key={bm.id}
                          onClick={() => void handleJumpToBookmark(bm)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              void handleJumpToBookmark(bm);
                            }
                          }}
                          className="panel-subtle rounded-[18px] p-4 text-left flex items-start justify-between gap-3 cursor-pointer hover:opacity-90 transition"
                        >
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-xs font-semibold">
                              <Bookmark
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--tint-butter)' }}
                                fill="currentColor"
                              />
                              <span className="truncate">{bm.chapterTitle}</span>
                              <span
                                className="text-[10px] font-mono shrink-0"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                P{bm.pageIndex + 1}
                              </span>
                            </div>
                            <p
                              className="text-[11px] line-clamp-2 leading-relaxed"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {bm.snippet}
                            </p>
                            <div
                              className="text-[10px] font-mono tabular-nums"
                              style={{ color: 'var(--text-muted)', opacity: 0.75 }}
                            >
                              {formatDateTime(bm.createdAt)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteBookmark(bm.id);
                            }}
                            className="p-1.5 rounded-full hover:bg-[var(--surface)] shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                            title="删除书签"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}

                {tocTab === 'highlights' &&
                  (bookHighlights.length === 0 ? (
                    <p className="text-center text-xs py-16" style={{ color: 'var(--text-muted)' }}>
                      本书暂无划线，划选正文即可高亮并写想法
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 py-2">
                      {bookHighlights.map((h) => {
                        const chIdx = Math.max(
                          0,
                          book.chapters.findIndex((c) => c.id === h.chapterId),
                        );
                        const pIdx = Math.max(
                          0,
                          book.chapters[chIdx]?.paragraphs.findIndex((p) =>
                            p.includes(h.text),
                          ) ?? 0,
                        );
                        return (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() => void jumpToLocation(chIdx, pIdx)}
                            className="panel-subtle rounded-[18px] p-4 text-left space-y-1.5 hover:opacity-90 transition"
                          >
                            <p className="text-xs line-clamp-3 leading-relaxed">{h.text}</p>
                            {h.note && (
                              <p className="text-[11px]" style={{ color: 'var(--tint-matcha-ink)' }}>
                                💭 {h.note}
                              </p>
                            )}
                            <div
                              className="text-[10px] font-mono tabular-nums"
                              style={{ color: 'var(--text-muted)', opacity: 0.75 }}
                            >
                              {formatDateTime(h.createdAt)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ))}

                {tocTab === 'puzzles' &&
                  (bookPuzzles.length === 0 ? (
                    <p className="text-center text-xs py-16" style={{ color: 'var(--text-muted)' }}>
                      本书暂无拼图，在 AI 伴读聊完点击「存为拼图」即可凝聚
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 py-2">
                      {bookPuzzles.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            void jumpToLocation(
                              p.chapterIndex,
                              p.citations[0]?.paragraphIndex ?? 0,
                            )
                          }
                          className="panel-subtle rounded-[18px] p-4 text-left space-y-1.5 hover:opacity-90 transition"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold truncate">{p.topicTitle}</span>
                            <span
                              className="text-[10px] font-mono tabular-nums shrink-0"
                              style={{ color: 'var(--text-muted)', opacity: 0.8 }}
                            >
                              {formatDateTime(p.createdAt)}
                            </span>
                          </div>
                          <p className="text-[11px] line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                            {p.aiSummary}
                          </p>
                        </button>
                      ))}
                    </div>
                  ))}
              </div>
            </div>

            {/* Anchored Bottom Bar (matching WeRead bottom anchor strip) */}
            <div
              className="border-t shrink-0"
              style={{
                borderColor: 'var(--border)',
                paddingBottom: 'max(var(--safe-bottom), 8px)',
              }}
            >
              <div className="max-w-2xl mx-auto grid grid-cols-4 pt-2">
                <button
                  type="button"
                  onClick={() => setShowToc(false)}
                  className="py-2 flex flex-col items-center gap-1 text-[11px] font-semibold"
                >
                  <List className="w-4 h-4" />
                  <span>目录</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowToc(false);
                    openSmartAI(undefined, 'right');
                  }}
                  className="py-2 flex flex-col items-center gap-1 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Sparkles className="w-4 h-4" />
                  <span>AI 伴读</span>
                </button>
                <button
                  type="button"
                  onClick={toggleDarkMode}
                  className="py-2 flex flex-col items-center gap-1 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                  <span>{darkMode ? '日间' : '夜间'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowToc(false);
                    setShowHud(true);
                    setHudPanel('typography');
                  }}
                  className="py-2 flex flex-col items-center gap-1 text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Type className="w-4 h-4" />
                  <span>排版</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Inline Illustration Zoom Lightbox */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex flex-col items-center justify-center p-4 gap-3"
          onClick={() => setLightboxImage(null)}
        >
          <img
            src={lightboxImage.src}
            alt={lightboxImage.alt}
            className="max-w-full max-h-[82dvh] object-contain rounded-2xl shadow-2xl"
          />
          {lightboxImage.alt && (
            <p className="text-xs text-white/80 text-center max-w-md px-2">
              {lightboxImage.alt}
            </p>
          )}
          <span className="text-[11px] text-white/50 font-mono">轻触任意处关闭</span>
        </div>
      )}

      {/* ==================================================================== */}
      {/* In-Book Search Modal                                                 */}
      {/* ==================================================================== */}
      {showBookSearch && (
        <div
          className="fixed inset-0 z-50 bg-black/25 backdrop-blur-sm flex items-start justify-center p-4 pt-16"
          onClick={() => setShowBookSearch(false)}
        >
          <div
            className="panel w-full max-w-lg rounded-[26px] p-4 space-y-3 max-h-[75dvh] flex flex-col backdrop-blur-2xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 95%, transparent)',
              color: 'var(--text)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type="search"
                value={bookSearchQuery}
                onChange={(e) => setBookSearchQuery(e.target.value)}
                placeholder="搜索本书关键词…"
                autoFocus
                className="flex-1 bg-transparent text-sm focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowBookSearch(false)}
                className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-1.5">
              {bookSearchQuery.trim() && bookSearchHits.length === 0 && (
                <p className="text-center text-xs py-8" style={{ color: 'var(--text-muted)' }}>
                  未找到包含「{bookSearchQuery}」的段落
                </p>
              )}
              {bookSearchHits.map((hit, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => void jumpToLocation(hit.chapterIndex, hit.paragraphIndex)}
                  className="w-full panel-subtle rounded-[14px] p-3 text-left space-y-1 hover:opacity-90 transition"
                >
                  <div className="text-[10px] font-mono" style={{ color: 'var(--text-muted)' }}>
                    {hit.chapterTitle}
                  </div>
                  <div className="text-xs line-clamp-2">{hit.snippet}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
