import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookMarked,
  Check,
  ChevronLeft,
  Highlighter,
  List,
  Puzzle as PuzzleIcon,
  Sparkles,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import {
  appendChatTurns,
  appendHighlight,
  type BookHighlightEntry,
  getHighlightsByBook,
  getOrCreateTodaySnapshot,
  recordReadingWords,
  removeHighlightFromSnapshot,
  savePuzzleAndLinkDomino,
} from '../../db/repository';
import {
  distillPuzzleFromChat,
  requestChatCompletionStream,
  requestEmbeddings,
} from '../../services/ai';
import { indexBookInBackground, routeAndRetrieve } from '../../services/rag';
import { useAppStore } from '../../store/useAppStore';
import type {
  BookRecord,
  ChatTurnSnapshot,
  HighlightColor,
  PuzzleCitation,
} from '../../types/domino';
import { createId, formatDateKey } from '../../utils/date';
import { tokenizeText } from '../../utils/tokenizer';

interface ReaderViewProps {
  onWordsUpdated: () => Promise<void>;
}

const HIGHLIGHT_COLORS: Array<{
  key: HighlightColor;
  label: string;
  swatch: string;
}> = [
  { key: 'amber', label: '砂金', swatch: '#c7a87b' },
  { key: 'sage', label: '鼠尾草', swatch: '#7fa88c' },
  { key: 'sky', label: '雾蓝', swatch: '#789ebe' },
  { key: 'rose', label: '枯玫瑰', swatch: '#c48686' },
];

function renderParagraphWithHighlights(
  paragraph: string,
  highlights: BookHighlightEntry[],
  onClickHighlight: (entry: BookHighlightEntry) => void,
): React.ReactNode {
  if (highlights.length === 0) return paragraph;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let keyIdx = 0;

  while (cursor < paragraph.length) {
    let bestMatch: {
      start: number;
      end: number;
      entry: BookHighlightEntry;
    } | null = null;

    for (const h of highlights) {
      if (!h.text || h.text.length < 2) continue;
      const idx = paragraph.indexOf(h.text, cursor);
      if (idx !== -1) {
        if (
          !bestMatch ||
          idx < bestMatch.start ||
          (idx === bestMatch.start && h.text.length > bestMatch.entry.text.length)
        ) {
          bestMatch = { start: idx, end: idx + h.text.length, entry: h };
        }
      }
    }

    if (!bestMatch) {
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

export function ReaderView({ onWordsUpdated }: ReaderViewProps) {
  const {
    activeBookId,
    setActiveBookId,
    setTab,
    fontSize,
    setFontSize,
    fontStyle,
    toggleFontStyle,
    aiConfig,
    readingSkills,
    continuationQuote,
    setContinuationQuote,
    showToast,
  } = useAppStore();

  const [book, setBook] = useState<BookRecord | null>(null);
  const [bookHighlights, setBookHighlights] = useState<BookHighlightEntry[]>([]);
  const [selectedQuote, setSelectedQuote] = useState('');
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('amber');
  const [inspectedHighlight, setInspectedHighlight] =
    useState<BookHighlightEntry | null>(null);
  const [showToc, setShowToc] = useState(false);
  const [showTypography, setShowTypography] = useState(false);

  const [activeQuoteForAI, setActiveQuoteForAI] = useState('');
  const [showMobileAI, setShowMobileAI] = useState(false);
  const [chatHistory, setChatHistory] = useState<ChatTurnSnapshot[]>([]);
  const [streamingContent, setStreamingContent] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [sending, setSending] = useState(false);
  const [savingPuzzle, setSavingPuzzle] = useState(false);
  const [unsavedTurns, setUnsavedTurns] = useState(0);
  const [dismissArchivePrompt, setDismissArchivePrompt] = useState(false);
  const [pendingScrollPara, setPendingScrollPara] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const loadBookAndTodayChat = useCallback(async () => {
    const target = activeBookId
      ? await db.books.get(activeBookId)
      : await db.books.toCollection().first();
    if (target) {
      setBook(target);
      if (target.id !== activeBookId) setActiveBookId(target.id);
      const hls = await getHighlightsByBook(target.id);
      setBookHighlights(hls);
      if (target.ragStatus !== 'ready' && target.ragStatus !== 'indexing') {
        void indexBookInBackground(target, aiConfig).then(async () => {
          const updated = await db.books.get(target.id);
          if (updated) setBook(updated);
        });
      }
    } else {
      setBook(null);
      setBookHighlights([]);
    }
    const todaySnap = await getOrCreateTodaySnapshot();
    setChatHistory(todaySnap.aiChatSnapshot);
  }, [activeBookId, setActiveBookId]);

  useEffect(() => {
    void loadBookAndTodayChat();
  }, [loadBookAndTodayChat]);

  useEffect(() => {
    if (continuationQuote) {
      setActiveQuoteForAI(continuationQuote);
      setContinuationQuote(null);
      setShowMobileAI(true);
    }
  }, [continuationQuote, setContinuationQuote]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatHistory, streamingContent]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const chapterIndex = book
    ? Math.max(0, Math.min(book.chapters.length - 1, book.lastChapterIndex || 0))
    : 0;
  const currentChapter = book?.chapters[chapterIndex];

  const chapterHighlights = useMemo(() => {
    if (!currentChapter) return [];
    return bookHighlights.filter(
      (h) => !h.chapterId || h.chapterId === currentChapter.id,
    );
  }, [bookHighlights, currentChapter]);

  useEffect(() => {
    if (pendingScrollPara === null) return;
    const el = document.getElementById(`para-${pendingScrollPara}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setPendingScrollPara(null);
    }
  }, [pendingScrollPara, chapterIndex]);

  if (!book) {
    return (
      <div className="panel rounded-2xl p-10 text-center space-y-3">
        <p className="text-sm font-medium">书架暂无书籍</p>
        <button
          type="button"
          onClick={() => setTab('bookshelf')}
          className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
        >
          前往书架导入
        </button>
      </div>
    );
  }

  const progressPct = Math.round(
    ((chapterIndex + 1) / Math.max(1, book.chapters.length)) * 100,
  );

  async function navigateChapter(nextIdx: number) {
    if (!book) return;
    const prevChapter = book.chapters[chapterIndex];
    const nextChunks = [...book.readChunkIds];
    if (prevChapter && !nextChunks.includes(prevChapter.id)) {
      nextChunks.push(prevChapter.id);
      await recordReadingWords(book.id, prevChapter.charCount);
      await onWordsUpdated();
      showToast(`已累计 +${prevChapter.charCount} 字到今日阅读`);
    }
    const bounded = Math.max(0, Math.min(book.chapters.length - 1, nextIdx));
    await db.books.update(book.id, {
      lastChapterIndex: bounded,
      readChunkIds: nextChunks,
      updatedAt: Date.now(),
    });
    setSelectedQuote('');
    setInspectedHighlight(null);
    setShowToc(false);
    if (unsavedTurns >= 2) {
      setDismissArchivePrompt(false);
    }
    await loadBookAndTodayChat();
    if (pendingScrollPara === null) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  async function jumpToCitation(c: PuzzleCitation) {
    setShowMobileAI(false);
    if (c.chapterIndex !== chapterIndex) {
      setPendingScrollPara(c.paragraphIndex);
      await navigateChapter(c.chapterIndex);
    } else {
      const el = document.getElementById(`para-${c.paragraphIndex}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    showToast(`已定位到「${c.chapterTitle}」`);
  }

  function handleSelection() {
    const txt = window.getSelection()?.toString().trim() ?? '';
    if (txt.length >= 2) {
      setSelectedQuote(txt);
      setInspectedHighlight(null);
    }
  }

  async function handleSaveHighlight(colorOverride?: HighlightColor) {
    if (!selectedQuote || !book || !currentChapter) return;
    const chosenColor = colorOverride ?? highlightColor;
    await appendHighlight({
      id: createId('hl'),
      bookId: book.id,
      bookTitle: book.title,
      chapterId: currentChapter.id,
      color: chosenColor,
      text: selectedQuote,
      createdAt: Date.now(),
    });
    setSelectedQuote('');
    window.getSelection()?.removeAllRanges();
    await loadBookAndTodayChat();
    showToast('已高亮并保存到今日思考卡片');
  }

  async function handleDeleteHighlight(entry: BookHighlightEntry) {
    await removeHighlightFromSnapshot(entry.snapshotId, entry.id);
    setInspectedHighlight(null);
    await loadBookAndTodayChat();
    showToast('已移除该条高亮');
  }

  async function sendAIMessage(promptText: string, displayLabel?: string) {
    const q = promptText.trim();
    if (!q || sending || !book) return;

    const userContent = activeQuoteForAI
      ? `【引用原文】${activeQuoteForAI}\n\n【${displayLabel || '提问'}】${q}`
      : displayLabel
        ? `【${displayLabel} · ${currentChapter?.title ?? ''}】${q}`
        : q;

    const userTurn: ChatTurnSnapshot = {
      role: 'user',
      content: userContent,
      timestamp: Date.now(),
    };

    const nextHistory = [...chatHistory, userTurn];
    setChatHistory(nextHistory);
    if (!displayLabel) setChatInput('');
    setActiveQuoteForAI('');
    setSending(true);
    setStreamingContent('');

    const controller = new AbortController();
    abortRef.current = controller;

    const retrieval = await routeAndRetrieve(book.id, q, aiConfig);
    const chapterExcerpt = (currentChapter?.paragraphs.join('\n') ?? '').slice(
      0,
      900,
    );
    const ragBookBlock = retrieval.bookHits
      .map(
        (h, i) =>
          `[原文#${i + 1} · ${h.chapterTitle}] ${h.text.slice(0, 260)}`,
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

    const systemPrompt = [
      `你正在陪用户精读《${book.title}》，当前位于「${currentChapter?.title ?? '正文'}」。`,
      '请给出克制、敏锐且有启发性的回答。若引用书中内容请标注「来自原文」，若结合用户过往拼图请标注「来自你过去的想法」，严禁把个人偏好当成书内事实。',
      ragBookBlock ? `\n【书 RAG 召回原文】\n${ragBookBlock}` : '',
      ragPuzzleBlock ? `\n【对话记忆 RAG 召回】\n${ragPuzzleBlock}` : '',
      userMemBlock ? `\n【用户阅读画像（仅作启发参考）】\n${userMemBlock}` : '',
      chapterExcerpt ? `\n【当前章节片段】\n${chapterExcerpt}` : '',
    ].join('\n');

    let accumulated = '';
    try {
      const liveReply = await requestChatCompletionStream(
        aiConfig,
        [
          { role: 'system', content: systemPrompt },
          ...nextHistory.slice(-10).map((t) => ({ role: t.role, content: t.content })),
        ],
        {
          signal: controller.signal,
          onDelta: (delta) => {
            accumulated += delta;
            setStreamingContent(accumulated);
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
                : '对话结束后可点击右上角「存为拼图」沉淀到本书知识拼图墙，或在「设置备份」填入 API Key 接入真实大模型。',
            ].join('\n\n');

      const assistantTurn: ChatTurnSnapshot = {
        role: 'assistant',
        content: finalText,
        timestamp: Date.now(),
        citations: retrieval.citations.slice(0, 3),
        memorySources: retrieval.puzzleHits.slice(0, 2).map((p) => ({
          puzzleId: p.id,
          topicTitle: p.topicTitle,
          dateKey: p.dateKey,
        })),
      };
      setChatHistory((prev) => [...prev, assistantTurn]);
      setStreamingContent('');
      setUnsavedTurns((n) => n + 2);
      await appendChatTurns([userTurn, assistantTurn]);
    } catch (err) {
      if (accumulated.trim().length > 0) {
        const partialTurn: ChatTurnSnapshot = {
          role: 'assistant',
          content: `${accumulated.trim()}\n\n[已中断]`,
          timestamp: Date.now(),
        };
        setChatHistory((prev) => [...prev, partialTurn]);
        await appendChatTurns([userTurn, partialTurn]);
      } else {
        const errTurn: ChatTurnSnapshot = {
          role: 'assistant',
          content: err instanceof Error ? err.message : '请求失败',
          timestamp: Date.now(),
        };
        setChatHistory((prev) => [...prev, errTurn]);
      }
      setStreamingContent('');
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void sendAIMessage(chatInput);
  }

  async function handleSaveAsPuzzle() {
    if (!book || chatHistory.length === 0 || savingPuzzle) return;
    setSavingPuzzle(true);
    try {
      const recentTurns = chatHistory.slice(-6);
      const distilled = await distillPuzzleFromChat(
        aiConfig,
        book.title,
        currentChapter?.title ?? '正文',
        recentTurns,
      );
      const collectedCitations: PuzzleCitation[] = [];
      for (const turn of recentTurns) {
        if (turn.citations) {
          for (const c of turn.citations) {
            if (!collectedCitations.some((x) => x.anchor === c.anchor)) {
              collectedCitations.push(c);
            }
          }
        }
      }
      const firstUserQuote =
        recentTurns.find((t) => t.role === 'user')?.content.slice(0, 120) ?? '';
      const puzzleSearchText = `${distilled.topicTitle} ${firstUserQuote} ${distilled.aiSummary} ${distilled.insights.join(' ')} ${distilled.tags.join(' ')}`;
      const tokens = tokenizeText(puzzleSearchText);
      const embRes = await requestEmbeddings(aiConfig, [puzzleSearchText.slice(0, 800)]);
      const now = Date.now();
      await savePuzzleAndLinkDomino({
        id: createId('puz'),
        bookId: book.id,
        bookTitle: book.title,
        dateKey: formatDateKey(),
        chapterIndex,
        topicTitle: distilled.topicTitle,
        userAnchorQuote: firstUserQuote,
        aiSummary: distilled.aiSummary,
        insights: distilled.insights,
        citations: collectedCitations,
        tags: distilled.tags,
        rawChatTurns: recentTurns,
        tokens,
        embedding: embRes?.[0],
        createdAt: now,
        updatedAt: now,
      });
      setUnsavedTurns(0);
      setDismissArchivePrompt(false);
      showToast(`已保存拼图「${distilled.topicTitle}」并同步到今日骨牌`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存拼图失败');
    } finally {
      setSavingPuzzle(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_368px] gap-5 items-start">
      <div className="space-y-3.5 min-w-0">
        {/* Toolbar */}
        <div className="panel rounded-2xl px-3.5 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setTab('bookshelf')}
                className="btn-ghost px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs inline-flex items-center gap-1 shrink-0"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>书架</span>
              </button>
              <span
                className="text-xs font-medium truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {book.title}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowToc(true)}
                className="btn-ghost px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs inline-flex items-center gap-1"
              >
                <List className="w-3.5 h-3.5" />
                <span className="tabular-nums">
                  {chapterIndex + 1}/{book.chapters.length}
                </span>
              </button>

              {/* Mobile Typography Toggle */}
              <button
                type="button"
                aria-label="排版设置"
                onClick={() => setShowTypography((v) => !v)}
                className="sm:hidden btn-ghost p-2 min-h-[38px] min-w-[38px] rounded-lg inline-flex items-center justify-center"
                style={
                  showTypography
                    ? {
                        color: 'var(--accent)',
                        borderColor: 'var(--accent-border)',
                      }
                    : undefined
                }
              >
                <Type className="w-3.5 h-3.5" />
              </button>

              {/* Tablet / Desktop Inline Typography Controls */}
              <div className="hidden sm:flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleFontStyle}
                  className="btn-ghost px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs"
                >
                  {fontStyle === 'serif' ? '宋体' : '黑体'}
                </button>
                <div
                  className="inline-flex rounded-lg overflow-hidden border"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <button
                    type="button"
                    aria-label="减小字号"
                    onClick={() => setFontSize(fontSize - 1)}
                    className="px-2.5 py-1.5 min-h-[38px] text-xs hover:opacity-80"
                    style={{ backgroundColor: 'var(--surface-2)' }}
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    aria-label="增大字号"
                    onClick={() => setFontSize(fontSize + 1)}
                    className="px-2.5 py-1.5 min-h-[38px] text-xs border-l hover:opacity-80"
                    style={{
                      backgroundColor: 'var(--surface-2)',
                      borderColor: 'var(--border)',
                    }}
                  >
                    A+
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowMobileAI(true)}
                className="lg:hidden btn-primary px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs font-medium inline-flex items-center gap-1"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>AI</span>
              </button>
            </div>
          </div>

          {/* Mobile Expandable Typography Bar */}
          {showTypography && (
            <div
              className="sm:hidden pt-2 border-t flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                onClick={toggleFontStyle}
                className="btn-ghost px-3 py-1.5 min-h-[38px] rounded-lg text-xs"
              >
                字体：{fontStyle === 'serif' ? '宋体（衬线）' : '黑体（无衬线）'}
              </button>
              <div
                className="inline-flex items-center rounded-lg overflow-hidden border"
                style={{ borderColor: 'var(--border)' }}
              >
                <button
                  type="button"
                  aria-label="减小字号"
                  onClick={() => setFontSize(fontSize - 1)}
                  className="px-3 py-1.5 min-h-[38px] text-xs"
                  style={{ backgroundColor: 'var(--surface-2)' }}
                >
                  A-
                </button>
                <span className="px-2.5 text-xs font-mono tabular-nums">
                  {fontSize}
                </span>
                <button
                  type="button"
                  aria-label="增大字号"
                  onClick={() => setFontSize(fontSize + 1)}
                  className="px-3 py-1.5 min-h-[38px] text-xs border-l"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    borderColor: 'var(--border)',
                  }}
                >
                  A+
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Selection Bar (Bottom thumb-zone on mobile, sticky top on tablet+) */}
        {selectedQuote && (
          <div
            className="fixed bottom-[78px] inset-x-3 z-30 sm:sticky sm:top-16 sm:bottom-auto sm:inset-x-auto panel rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            style={{ borderColor: 'var(--accent-border)' }}
          >
            <p
              className="text-xs truncate min-w-0 sm:flex-1"
              style={{ color: 'var(--text-muted)' }}
            >
              已选：{selectedQuote}
            </p>
            <div className="flex items-center justify-between sm:justify-end gap-1.5 flex-wrap shrink-0">
              <div
                className="flex items-center gap-1 px-1.5 py-1 rounded-lg border"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--surface-2)',
                }}
              >
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    aria-label={`选择${c.label}高亮`}
                    title={`${c.label}高亮`}
                    onClick={() => {
                      setHighlightColor(c.key);
                      void handleSaveHighlight(c.key);
                    }}
                    className="w-4 h-4 rounded-full transition-transform hover:scale-110"
                    style={{
                      backgroundColor: c.swatch,
                      outline:
                        highlightColor === c.key
                          ? '2px solid var(--text)'
                          : 'none',
                      outlineOffset: '1px',
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => void handleSaveHighlight()}
                className="btn-primary px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1"
              >
                <Highlighter className="w-3.5 h-3.5" />
                <span>摘录</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveQuoteForAI(selectedQuote);
                  setSelectedQuote('');
                  setShowMobileAI(true);
                }}
                className="btn-ghost px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1"
                style={{ color: 'var(--accent)', borderColor: 'var(--accent-border)' }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>问 AI</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedQuote('')}
                className="p-1.5 rounded-lg text-xs hover:opacity-80"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Inspected Inline Highlight Action Bar */}
        {inspectedHighlight && !selectedQuote && (
          <div
            className="fixed bottom-[78px] inset-x-3 z-30 sm:sticky sm:top-16 sm:bottom-auto sm:inset-x-auto panel rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"
            style={{ borderColor: 'var(--accent-border)' }}
          >
            <p
              className="text-xs truncate flex-1"
              style={{ color: 'var(--text-muted)' }}
            >
              摘录（{inspectedHighlight.dateKey}）：{inspectedHighlight.text}
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setActiveQuoteForAI(inspectedHighlight.text);
                  setInspectedHighlight(null);
                  setShowMobileAI(true);
                }}
                className="btn-ghost px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1"
                style={{ color: 'var(--accent)', borderColor: 'var(--accent-border)' }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>追问</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteHighlight(inspectedHighlight)}
                className="btn-ghost px-2 py-1.5 rounded-lg text-xs inline-flex items-center gap-1"
                style={{ color: '#d47a7a' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectedHighlight(null)}
                className="p-1.5 rounded-lg text-xs hover:opacity-80"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Reading Article */}
        <article
          onMouseUp={handleSelection}
          onTouchEnd={handleSelection}
          className="panel rounded-2xl overflow-hidden"
        >
          <div className="h-[2px] w-full" style={{ backgroundColor: 'var(--surface-2)' }}>
            <div
              className="h-full transition-all duration-300"
              style={{ width: `${progressPct}%`, backgroundColor: 'var(--accent)' }}
            />
          </div>

          <div className="px-6 py-7 sm:px-10 sm:py-9 max-w-[66ch] mx-auto space-y-6">
            <div
              className="pb-4 border-b flex items-baseline justify-between gap-3"
              style={{ borderColor: 'var(--border)' }}
            >
              <h2 className="text-lg sm:text-xl font-semibold tracking-tight leading-snug">
                {currentChapter?.title}
              </h2>
              <span
                className="text-[11px] font-mono shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                本节 {currentChapter?.charCount ?? 0} 字
              </span>
            </div>

            <div
              className={`reading-body space-y-5 leading-[1.95] ${
                fontStyle === 'serif' ? 'font-serif-reading' : ''
              }`}
              style={{ fontSize: `${fontSize}px` }}
            >
              {currentChapter?.paragraphs.map((p, idx) => (
                <p key={idx} id={`para-${idx}`} className="indent-7">
                  {renderParagraphWithHighlights(
                    p,
                    chapterHighlights,
                    setInspectedHighlight,
                  )}
                </p>
              ))}
            </div>

            <div
              className="pt-6 border-t flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                disabled={chapterIndex === 0}
                onClick={() => void navigateChapter(chapterIndex - 1)}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1 disabled:opacity-35"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>上一节</span>
              </button>
              <span
                className="text-xs font-mono"
                style={{ color: 'var(--text-muted)' }}
              >
                {chapterIndex + 1} / {book.chapters.length}
              </span>
              <button
                type="button"
                disabled={chapterIndex >= book.chapters.length - 1}
                onClick={() => void navigateChapter(chapterIndex + 1)}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-35"
              >
                <span>读完本节 · 下一节</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </article>
      </div>

      {/* AI Panel (Bottom Sheet with Backdrop on Mobile, Sticky Split-Pane on Tablet+) */}
      <div
        className={
          showMobileAI
            ? 'fixed inset-0 z-40 bg-black/65 backdrop-blur-xs flex items-end lg:static lg:inset-auto lg:bg-transparent lg:backdrop-blur-none lg:block'
            : 'hidden lg:block'
        }
        onClick={() => {
          if (showMobileAI) setShowMobileAI(false);
        }}
      >
        <aside
          onClick={(e) => e.stopPropagation()}
          className="flex flex-col panel w-full rounded-t-2xl lg:rounded-2xl overflow-hidden lg:sticky lg:top-20 h-[84dvh] lg:h-[76vh]"
          style={{ paddingBottom: 'var(--safe-bottom)' }}
        >
          <div className="lg:hidden flex justify-center pt-2 pb-0.5 shrink-0">
            <span
              className="w-9 h-1 rounded-full"
              style={{ backgroundColor: 'var(--border-strong)' }}
            />
          </div>
        <div
          className="px-4 py-3.5 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-6 h-6 rounded-md flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <Sparkles className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="text-xs font-semibold">AI 思考伙伴</h3>
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded font-mono"
                  style={{
                    backgroundColor:
                      book.ragStatus === 'ready'
                        ? 'var(--sage-soft)'
                        : 'var(--surface-2)',
                    color:
                      book.ragStatus === 'ready'
                        ? 'var(--sage)'
                        : 'var(--text-muted)',
                  }}
                >
                  {book.ragStatus === 'ready' ? '书RAG就绪' : '索引中'}
                </span>
              </div>
              <p
                className="text-[11px] truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {aiConfig.apiKey
                  ? `${aiConfig.model} · 流式直连`
                  : '本地 RAG 体验模式'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {chatHistory.length > 0 && (
              <button
                type="button"
                disabled={savingPuzzle || sending}
                onClick={() => void handleSaveAsPuzzle()}
                className="btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-45"
                style={{
                  color: 'var(--accent)',
                  borderColor: 'var(--accent-border)',
                }}
                title="将当前话题提炼保存为一颗拼图（Puzzle）"
              >
                <PuzzleIcon className="w-3 h-3" />
                <span>{savingPuzzle ? '提炼中...' : '存为拼图'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowMobileAI(false)}
              className="lg:hidden btn-ghost p-1.5 rounded-lg text-xs"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {activeQuoteForAI && (
          <div
            className="px-4 py-2.5 border-b text-xs flex items-start justify-between gap-2"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--border)',
            }}
          >
            <div
              className="pl-2.5 border-l-2 line-clamp-2"
              style={{ borderColor: 'var(--accent)' }}
            >
              {activeQuoteForAI}
            </div>
            <button
              type="button"
              onClick={() => setActiveQuoteForAI('')}
              className="text-[11px] shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              移除
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs leading-relaxed">
          {chatHistory.length === 0 && !streamingContent ? (
            <div
              className="p-4 rounded-xl border border-dashed text-xs leading-relaxed"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--text-muted)',
              }}
            >
              划选左侧任意段落点击「问 AI」，或点击下方快捷阅读技能直接提问。每轮对话会自动沉淀进今天的思考卡片。
            </div>
          ) : (
            <>
              {chatHistory.map((turn, idx) => (
                <div
                  key={idx}
                  className={
                    turn.role === 'user'
                      ? 'ml-7 px-3.5 py-2.5 rounded-2xl rounded-br-md font-medium whitespace-pre-wrap'
                      : 'mr-4 px-3.5 py-2.5 rounded-2xl rounded-bl-md whitespace-pre-wrap'
                  }
                  style={
                    turn.role === 'user'
                      ? {
                          backgroundColor: 'var(--accent-soft)',
                          border: '1px solid var(--accent-border)',
                        }
                      : {
                          backgroundColor: 'var(--surface-2)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-reading)',
                        }
                  }
                >
                  <div>{turn.content}</div>
                  {turn.role === 'assistant' &&
                    ((turn.citations?.length ?? 0) > 0 ||
                      (turn.memorySources?.length ?? 0) > 0) && (
                      <div
                        className="mt-2.5 pt-2 border-t flex flex-wrap gap-1.5"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        {turn.citations?.map((c) => (
                          <button
                            key={c.anchor}
                            type="button"
                            onClick={() => void jumpToCitation(c)}
                            className="px-2 py-0.5 rounded-md text-[10px] inline-flex items-center gap-1 transition hover:opacity-80"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              color: 'var(--accent)',
                              border: '1px solid var(--accent-border)',
                            }}
                            title={`跳转原文：${c.quote}`}
                          >
                            <BookMarked className="w-2.5 h-2.5" />
                            <span>来自原文 · {c.chapterTitle.slice(0, 14)}</span>
                          </button>
                        ))}
                        {turn.memorySources?.map((m) => (
                          <span
                            key={m.puzzleId}
                            className="px-2 py-0.5 rounded-md text-[10px] inline-flex items-center gap-1"
                            style={{
                              backgroundColor: 'var(--sage-soft)',
                              color: 'var(--sage)',
                            }}
                          >
                            <span>
                              来自你过去的想法 · {m.topicTitle.slice(0, 12)}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              ))}
              {sending && (
                <div
                  className="mr-4 px-3.5 py-2.5 rounded-2xl rounded-bl-md whitespace-pre-wrap"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--accent-border)',
                    color: 'var(--text-reading)',
                  }}
                >
                  {streamingContent || '正在思考...'}
                </div>
              )}
              <div ref={chatEndRef} />
            </>
          )}
        </div>

        {/* Topic-shift / Long-chat Auto-Archive Prompt */}
        {unsavedTurns >= 4 && !dismissArchivePrompt && !sending && (
          <div
            className="mx-3 mb-2 px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-[11px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
            }}
          >
            <span className="truncate">话题已有较多讨论，要保存为拼图吗？</span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={savingPuzzle}
                onClick={() => void handleSaveAsPuzzle()}
                className="btn-primary px-2 py-1 rounded-lg text-[10px] font-medium"
              >
                存为拼图
              </button>
              <button
                type="button"
                onClick={() => setDismissArchivePrompt(true)}
                className="p-1 rounded-lg hover:opacity-80"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}

        {/* Reading Skills Bar */}
        <div
          className="px-3 pt-2.5 pb-1 border-t flex items-center gap-1.5 overflow-x-auto"
          style={{ borderColor: 'var(--border)' }}
        >
          {readingSkills.map((skill) => (
            <button
              key={skill.id}
              type="button"
              disabled={sending}
              onClick={() => void sendAIMessage(skill.prompt, skill.name)}
              className="btn-ghost px-2.5 py-1 rounded-full text-[11px] shrink-0 disabled:opacity-45"
              title={skill.prompt}
            >
              {skill.name}
            </button>
          ))}
        </div>

        <form
          onSubmit={handleFormSubmit}
          className="p-3 pt-2 flex items-center gap-2"
          style={{ backgroundColor: 'var(--surface-2)' }}
        >
          <input
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="针对原文提问，或写下你的思考..."
            className="input-field flex-1 px-3 py-2 rounded-xl text-xs"
            style={{ backgroundColor: 'var(--surface)' }}
          />
          {sending ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="btn-ghost p-2 rounded-xl shrink-0"
              style={{ color: 'var(--accent)', borderColor: 'var(--accent-border)' }}
              title="停止生成"
            >
              <Square className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="submit"
              className="btn-primary p-2 rounded-xl shrink-0"
              title="发送"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
          )}
        </form>
        </aside>
      </div>

      {/* TOC Drawer */}
      {showToc && (
        <div
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowToc(false)}
        >
          <div
            className="panel w-full sm:max-w-md max-h-[80vh] rounded-t-2xl sm:rounded-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">{book.title}</h3>
                <p
                  className="text-xs mt-0.5 font-mono"
                  style={{ color: 'var(--text-muted)' }}
                >
                  共 {book.chapters.length} 节 · 已读 {book.readChunkIds.length} 节
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowToc(false)}
                className="btn-ghost p-1.5 rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-1">
              {book.chapters.map((ch, idx) => {
                const isCurrent = idx === chapterIndex;
                const isRead = book.readChunkIds.includes(ch.id);
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => void navigateChapter(idx)}
                    className="w-full px-3.5 py-2.5 rounded-xl text-left flex items-center justify-between gap-3 transition"
                    style={
                      isCurrent
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            border: '1px solid var(--accent-border)',
                          }
                        : {
                            backgroundColor: 'transparent',
                          }
                    }
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span
                        className="text-xs font-mono shrink-0 w-6"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {idx + 1}.
                      </span>
                      <span
                        className="text-xs truncate"
                        style={{
                          fontWeight: isCurrent ? 600 : 400,
                          color: isCurrent ? 'var(--accent)' : 'var(--text)',
                        }}
                      >
                        {ch.title}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className="text-[11px] font-mono"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {ch.charCount} 字
                      </span>
                      {isRead && (
                        <Check
                          className="w-3.5 h-3.5"
                          style={{ color: 'var(--sage)' }}
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
