import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  Highlighter,
  Sparkles,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import {
  appendChatTurns,
  appendHighlight,
  getOrCreateTodaySnapshot,
  recordReadingWords,
} from '../../db/repository';
import { requestChatCompletion } from '../../services/ai';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord, ChatTurnSnapshot } from '../../types/domino';
import { createId } from '../../utils/date';

interface ReaderViewProps {
  onWordsUpdated: () => Promise<void>;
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
    continuationQuote,
    setContinuationQuote,
    showToast,
  } = useAppStore();

  const [book, setBook] = useState<BookRecord | null>(null);
  const [selectedQuote, setSelectedQuote] = useState('');
  const [activeQuoteForAI, setActiveQuoteForAI] = useState('');
  const [showMobileAI, setShowMobileAI] = useState(false);
  const [chatHistory, setChatHistory] = useState<ChatTurnSnapshot[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sending, setSending] = useState(false);

  const loadBookAndTodayChat = useCallback(async () => {
    const target = activeBookId
      ? await db.books.get(activeBookId)
      : await db.books.toCollection().first();
    if (target) {
      setBook(target);
      if (target.id !== activeBookId) setActiveBookId(target.id);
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

  const chapterIndex = Math.max(
    0,
    Math.min(book.chapters.length - 1, book.lastChapterIndex || 0),
  );
  const currentChapter = book.chapters[chapterIndex];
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
    await loadBookAndTodayChat();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleSelection() {
    const txt = window.getSelection()?.toString().trim() ?? '';
    if (txt.length >= 2) setSelectedQuote(txt);
  }

  async function handleSaveHighlight() {
    if (!selectedQuote || !book) return;
    await appendHighlight({
      id: createId('hl'),
      bookId: book.id,
      bookTitle: book.title,
      text: selectedQuote,
      createdAt: Date.now(),
    });
    setSelectedQuote('');
    showToast('已保存到今日思考卡片摘录');
  }

  async function handleSendAI(e: React.FormEvent) {
    e.preventDefault();
    const q = chatInput.trim();
    if (!q || sending || !book) return;

    const userTurn: ChatTurnSnapshot = {
      role: 'user',
      content: activeQuoteForAI ? `【引用原文】${activeQuoteForAI}\n\n【提问】${q}` : q,
      timestamp: Date.now(),
    };

    const nextHistory = [...chatHistory, userTurn];
    setChatHistory(nextHistory);
    setChatInput('');
    setActiveQuoteForAI('');
    setSending(true);

    try {
      const liveReply = await requestChatCompletion(aiConfig, [
        {
          role: 'system',
          content: `你正在陪用户精读《${book.title}》，请给出克制、敏锐且有启发性的回答。`,
        },
        ...nextHistory.map((t) => ({ role: t.role, content: t.content })),
      ]);

      const assistantTurn: ChatTurnSnapshot = {
        role: 'assistant',
        content:
          liveReply ??
          '（本地体验回复）这段内容的核心张力在于“被动接收”与“主动重构”——可以把刚才的追问写进今日思考卡片，或在「设置备份」填入 API Key 接入真实模型。',
        timestamp: Date.now(),
      };
      setChatHistory((prev) => [...prev, assistantTurn]);
      await appendChatTurns([userTurn, assistantTurn]);
    } catch (err) {
      const errTurn: ChatTurnSnapshot = {
        role: 'assistant',
        content: err instanceof Error ? err.message : '请求失败',
        timestamp: Date.now(),
      };
      setChatHistory((prev) => [...prev, errTurn]);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_368px] gap-5 items-start">
      <div className="space-y-3.5 min-w-0">
        {/* Toolbar */}
        <div className="panel rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setTab('bookshelf')}
              className="btn-ghost px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1 shrink-0"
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

          <div className="flex items-center gap-1.5 flex-wrap">
            <select
              value={chapterIndex}
              onChange={(e) => void navigateChapter(Number(e.target.value) || 0)}
              className="input-field max-w-[140px] sm:max-w-[180px] px-2.5 py-1.5 rounded-lg text-xs"
            >
              {book.chapters.map((ch, i) => (
                <option key={ch.id} value={i}>
                  {ch.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={toggleFontStyle}
              className="btn-ghost px-2.5 py-1.5 rounded-lg text-xs"
            >
              {fontStyle === 'serif' ? '宋体' : '黑体'}
            </button>
            <div
              className="inline-flex rounded-lg overflow-hidden border"
              style={{ borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                onClick={() => setFontSize(fontSize - 1)}
                className="px-2 py-1.5 text-xs hover:opacity-80"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                A-
              </button>
              <button
                type="button"
                onClick={() => setFontSize(fontSize + 1)}
                className="px-2 py-1.5 text-xs border-l hover:opacity-80"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                }}
              >
                A+
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowMobileAI(true)}
              className="lg:hidden btn-primary px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI</span>
            </button>
          </div>
        </div>

        {/* Selection Bar */}
        {selectedQuote && (
          <div
            className="sticky top-16 z-20 panel rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3"
            style={{ borderColor: 'var(--accent-border)' }}
          >
            <p
              className="text-xs truncate flex-1"
              style={{ color: 'var(--text-muted)' }}
            >
              已选：{selectedQuote}
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleSaveHighlight}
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
                <p key={idx} className="indent-7">
                  {p}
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

      {/* AI Panel */}
      <aside
        className={`${
          showMobileAI
            ? 'fixed inset-x-3 bottom-20 z-30 flex'
            : 'hidden lg:flex'
        } flex-col panel rounded-2xl overflow-hidden lg:sticky lg:top-20 h-[76vh]`}
      >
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
              <h3 className="text-xs font-semibold">AI 思考伙伴</h3>
              <p
                className="text-[11px] truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {aiConfig.apiKey
                  ? `已接入 ${aiConfig.model} · 自动存快照`
                  : '本地体验模式 · 可在设置填入 API Key'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowMobileAI(false)}
            className="lg:hidden btn-ghost p-1.5 rounded-lg text-xs"
          >
            <X className="w-3.5 h-3.5" />
          </button>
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
          {chatHistory.length === 0 ? (
            <div
              className="p-4 rounded-xl border border-dashed text-xs leading-relaxed"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--text-muted)',
              }}
            >
              划选左侧任意段落点击「问 AI」，或在下方直接输入思考。每轮对话会自动沉淀进今天的思考卡片。
            </div>
          ) : (
            chatHistory.map((turn, idx) => (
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
                {turn.content}
              </div>
            ))
          )}
        </div>

        <form
          onSubmit={handleSendAI}
          className="p-3 border-t flex items-center gap-2"
          style={{
            borderColor: 'var(--border)',
            backgroundColor: 'var(--surface-2)',
          }}
        >
          <input
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="针对原文提问，或写下你的思考..."
            className="input-field flex-1 px-3 py-2 rounded-xl text-xs"
            style={{ backgroundColor: 'var(--surface)' }}
          />
          <button
            type="submit"
            disabled={sending}
            className="btn-primary p-2 rounded-xl shrink-0 disabled:opacity-50"
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        </form>
      </aside>
    </div>
  );
}
