import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookMarked,
  Check,
  Mic,
  MicOff,
  Plus,
  Puzzle as PuzzleIcon,
  Sparkles,
  Square,
} from 'lucide-react';
import { useVirtualKeyboardOpen } from '../../hooks/useVirtualKeyboardOpen';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import {
  PuzzleDropSealOverlay,
  type SealedPuzzleCeremony,
} from '../../components/PuzzleDropSealOverlay';
import { db } from '../../db/schema';
import {
  appendChatTurns,
  getOrCreateTodaySnapshot,
  recordReadingWords,
  savePuzzleAndLinkDomino,
  sealChatTurnsIntoPuzzle,
} from '../../db/repository';
import {
  createAITurnId,
  distillPuzzleFromChat,
  requestChatCompletionStream,
  requestEmbeddings,
} from '../../services/ai';
import { buildCompanionSystemPrompt } from '../../services/aiPrompts';
import { playDominoClack } from '../../services/sound';
import { DEFAULT_DAILY_GOAL, useAppStore } from '../../store/useAppStore';
import type { BookRecord, ChatTurnSnapshot } from '../../types/domino';
import { createId, formatDateKey, formatTimeOnly } from '../../utils/date';
import { tokenizeText } from '../../utils/tokenizer';

interface PaperBookAIViewProps {
  onWordsUpdated: () => Promise<void>;
}

/**
 * Physical Book Companion ("实体书伴读 · 直接问 AI"):
 * Zero EPUB required. Readers reading paper/Kindle books can ask their BYOK AI
 * directly (leveraging web-search-enabled APIs), log paper reading words, and
 * save discussions straight into Puzzles & today's Domino tile.
 */
export function PaperBookAIView({ onWordsUpdated }: PaperBookAIViewProps) {
  const {
    aiConfig,
    readingSkills,
    setTab,
    showToast,
    continuationQuote,
    setContinuationQuote,
  } = useAppStore();
  const keyboardOpen = useVirtualKeyboardOpen();
  const [bookTitle, setBookTitle] = useState('');
  const [recentBooks, setRecentBooks] = useState<BookRecord[]>([]);
  const [chatHistory, setChatHistory] = useState<ChatTurnSnapshot[]>([]);
  const [streamingContent, setStreamingContent] = useState('');
  const [input, setInput] = useState('');
  const [interimVoice, setInterimVoice] = useState('');
  const [sending, setSending] = useState(false);

  const voice = useVoiceInput({
    onTranscript: (text) => setInput((prev) => (prev ? `${prev} ${text}` : text)),
    onInterim: setInterimVoice,
    onError: (msg) => showToast(msg),
  });
  const [savingPuzzle, setSavingPuzzle] = useState(false);
  const [sealedCeremony, setSealedCeremony] =
    useState<SealedPuzzleCeremony | null>(null);
  const [customWords, setCustomWords] = useState(String(DEFAULT_DAILY_GOAL));
  const [loggedToday, setLoggedToday] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const recentBooksRef = useRef<BookRecord[]>([]);
  recentBooksRef.current = recentBooks;

  const activePaperKey = `paper_title:${(bookTitle.trim() || '实体书随记').toLowerCase()}`;

  // Consume cross-view continuationQuote (e.g. "续聊" from canvas ai_chat card)
  useEffect(() => {
    if (continuationQuote) {
      setInput((prev) => (prev ? `${prev}\n${continuationQuote}` : continuationQuote));
      setContinuationQuote(null);
    }
  }, [continuationQuote, setContinuationQuote]);

  useEffect(() => {
    void (async () => {
      const books = await db.books.orderBy('updatedAt').reverse().toArray();
      setRecentBooks(books.filter((b) => !b.deletedAt));
    })();
    return () => abortRef.current?.abort();
  }, []);

  // Isolate active paper chat per book title and exclude already-sealed puzzle turns
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snap = await getOrCreateTodaySnapshot();
      if (cancelled) return;
      const matchedBook = recentBooksRef.current.find(
        (b) => b.title.toLowerCase() === (bookTitle.trim() || '实体书随记').toLowerCase(),
      );
      const validBookIds = new Set(
        [activePaperKey, matchedBook?.id].filter((id): id is string => Boolean(id)),
      );
      const filtered = snap.aiChatSnapshot.filter(
        (t) => !t.puzzleId && t.bookId && validBookIds.has(t.bookId),
      );
      setChatHistory(filtered.slice(-16));
    })();
    return () => {
      cancelled = true;
    };
  }, [activePaperKey, bookTitle]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: streamingContent ? 'auto' : 'smooth' });
  }, [chatHistory, streamingContent]);

  async function ensurePaperBookRecord(titleInput: string): Promise<BookRecord> {
    const clean = titleInput.trim() || '实体书随记';
    const existing = recentBooks.find(
      (b) => b.title.toLowerCase() === clean.toLowerCase(),
    );
    if (existing) return existing;

    const now = Date.now();
    const created: BookRecord = {
      id: createId('paper'),
      title: clean,
      author: '实体书伴读',
      format: 'txt',
      chapters: [
        {
          id: 'paper_ch_0',
          title: '实体书阅读记录',
          charCount: 0,
          paragraphs: [
            `本书为实体书伴读记录《${clean}》。你可以随时在「实体书伴读」中向 AI 提问，并将思考凝聚为拼图与终章纪念墙。`,
          ],
        },
      ],
      totalChars: 0,
      lastChapterIndex: 0,
      readChunkIds: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    await db.books.put(created);
    setRecentBooks((prev) => [created, ...prev]);
    return created;
  }

  async function handleLogPaperWords(amount: number) {
    if (amount <= 0) return;
    const book = await ensurePaperBookRecord(bookTitle);
    await recordReadingWords(book.id, amount);
    await onWordsUpdated();
    setLoggedToday(true);
    playDominoClack(3);
    showToast(`已记录《${book.title}》实体阅读 +${amount} 字，并同步点亮今日多米诺`);
  }

  async function sendQuestion(promptText: string, label?: string) {
    const q = promptText.trim();
    if (!q || sending) return;

    const currentTitle = bookTitle.trim() || '当前正在读的实体书';
    const userContent = label
      ? `【实体书《${currentTitle}》· ${label}】\n${q}`
      : bookTitle.trim()
        ? `【实体书《${currentTitle}》】${q}`
        : q;

    const userTurn: ChatTurnSnapshot = {
      role: 'user',
      content: userContent,
      timestamp: Date.now(),
      bookId: activePaperKey,
    };
    const nextHistory = [...chatHistory, userTurn];
    setChatHistory(nextHistory);
    if (!label) setInput('');
    setSending(true);
    setStreamingContent('');

    const controller = new AbortController();
    abortRef.current = controller;

    const systemPrompt = buildCompanionSystemPrompt({
      bookTitle: currentTitle,
      pageLabel: '实体纸质书伴读（未导入全文）',
      config: aiConfig,
    });

    let accumulated = '';
    const turnId = createAITurnId('paper');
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
        },
      );

      const finalText =
        liveReply !== null
          ? liveReply || accumulated || '（模型返回为空）'
          : `（本地体验模式）已收到你关于《${currentTitle}》的思考。\n\n登录后可直接使用云端内置 AI，或在底部灵动岛进入「设置」填入自己的 API Key，即可直接针对任意实体书深度问答，并一键「存为拼图」同步点亮今日多米诺。`;

      const assistantTurn: ChatTurnSnapshot = {
        role: 'assistant',
        content: finalText,
        timestamp: Date.now(),
        bookId: activePaperKey,
      };
      setChatHistory((prev) => [...prev, assistantTurn]);
      setStreamingContent('');
      await appendChatTurns([userTurn, assistantTurn]);
    } catch (err) {
      const errTurn: ChatTurnSnapshot = {
        role: 'assistant',
        content: err instanceof Error ? err.message : '请求失败',
        timestamp: Date.now(),
      };
      setChatHistory((prev) => [...prev, errTurn]);
      setStreamingContent('');
    } finally {
      setSending(false);
      abortRef.current = null;
    }
  }

  async function handleSavePuzzle() {
    if (chatHistory.length === 0 || savingPuzzle) return;
    setSavingPuzzle(true);
    try {
      const book = await ensurePaperBookRecord(bookTitle);
      const recentTurns = chatHistory.slice(-6);
      const distilled = await distillPuzzleFromChat(
        aiConfig,
        book.title,
        '实体书伴读',
        recentTurns,
        createAITurnId('puzzle'),
      );
      const tokens = tokenizeText(
        `${distilled.topicTitle} ${distilled.aiSummary} ${distilled.insights.join(' ')} ${distilled.tags.join(' ')}`,
      );
      let embedding: number[] | undefined;
      if (aiConfig.apiKey.trim() && aiConfig.embeddingModel?.trim()) {
        const vecs = await requestEmbeddings(aiConfig, [
          `${distilled.topicTitle}\n${distilled.aiSummary}`,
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
        chapterIndex: 0,
        topicTitle: distilled.topicTitle,
        userAnchorQuote:
          recentTurns.find((t) => t.role === 'user')?.content.slice(0, 120) || '',
        aiSummary: distilled.aiSummary,
        insights: distilled.insights,
        citations: [],
        tags: [...distilled.tags, '实体书'],
        rawChatTurns: recentTurns,
        tokens,
        embedding,
        createdAt: now,
        updatedAt: now,
      });
      await sealChatTurnsIntoPuzzle(activePaperKey, puzzleId);
      await sealChatTurnsIntoPuzzle(book.id, puzzleId);
      setChatHistory([]);
      await onWordsUpdated();
      setSealedCeremony({
        id: puzzleId,
        topicTitle: distilled.topicTitle,
        bookTitle: book.title,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存拼图失败');
    } finally {
      setSavingPuzzle(false);
    }
  }

  return (
    <section
      className="w-full h-dvh max-w-3xl mx-auto flex flex-col px-3 sm:px-6 gap-3 overflow-hidden"
      style={{
        paddingTop: 'max(var(--safe-top), 14px)',
        paddingBottom: keyboardOpen
          ? 'max(var(--safe-bottom), 10px)'
          : 'var(--dock-clearance)',
      }}
    >
      <PuzzleDropSealOverlay
        ceremony={sealedCeremony}
        onDone={() => setSealedCeremony(null)}
      />
      {/* Calm Header & Paper Book Selector */}
      <div className="panel rounded-[26px] p-4 sm:p-5 space-y-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookMarked className="w-4 h-4" style={{ color: 'var(--tint-matcha)' }} />
            <h2 className="text-sm sm:text-base font-semibold tracking-tight">
              纸质书伴读 · 问 AI
            </h2>
          </div>
          <button
            type="button"
            disabled={savingPuzzle || chatHistory.length === 0}
            onClick={() => void handleSavePuzzle()}
            className="px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40 transition shrink-0"
            style={{
              backgroundColor: 'var(--tint-matcha-soft)',
              color: 'var(--tint-matcha-ink)',
            }}
          >
            <PuzzleIcon className="w-3.5 h-3.5" />
            <span>{savingPuzzle ? '提炼中…' : '存为拼图'}</span>
          </button>
        </div>

        {/* Book title input + quick word logger */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={bookTitle}
            onChange={(e) => setBookTitle(e.target.value)}
            placeholder="输入正在读的纸质书名…"
            className="input-field flex-1 min-w-[160px] px-3.5 py-2 rounded-[14px] text-xs"
          />
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min={100}
              step={100}
              value={customWords}
              onChange={(e) => setCustomWords(e.target.value)}
              className="input-field w-20 px-2.5 py-2 rounded-[14px] text-xs font-mono text-center"
              title="本次实体书阅读字数估算"
            />
            <button
              type="button"
              onClick={() => void handleLogPaperWords(Number(customWords) || 1000)}
              className="btn-ghost px-3 py-2 rounded-[14px] text-xs inline-flex items-center gap-1 shrink-0"
            >
              {loggedToday ? (
                <Check className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              <span>记入骨牌</span>
            </button>
          </div>
        </div>

        {/* Quick pick from existing books */}
        {recentBooks.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {recentBooks.slice(0, 6).map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setBookTitle(b.title)}
                className="px-2.5 py-1 rounded-full text-[11px] shrink-0 border transition"
                style={
                  bookTitle === b.title
                    ? {
                        backgroundColor: 'var(--text)',
                        color: 'var(--surface)',
                        borderColor: 'var(--text)',
                      }
                    : {
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-muted)',
                      }
                }
              >
                《{b.title}》
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Chat Panel */}
      <div className="panel rounded-[26px] flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* Reading Skills Bar */}
        <div
          className="px-4 py-2.5 border-b flex items-center gap-1.5 overflow-x-auto shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          {readingSkills.map((skill) => (
            <button
              key={skill.id}
              type="button"
              disabled={sending}
              title={skill.description ? `${skill.description} — ${skill.prompt}` : skill.prompt}
              onClick={() => void sendQuestion(skill.prompt, skill.name)}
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

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5 text-xs">
          {chatHistory.length === 0 && !streamingContent && (
            <div className="py-12 text-center space-y-2">
              <Sparkles
                className="w-6 h-6 mx-auto opacity-60"
                style={{ color: 'var(--tint-lilac)' }}
              />
              <p className="text-sm font-medium">手边读纸质书，随时开口聊</p>
              <p
                className="text-xs max-w-sm mx-auto leading-relaxed"
                style={{ color: 'var(--text-muted)' }}
              >
                输入书名和你的疑惑、某段摘抄或反驳，AI 结合联网与知识陪你拆解；聊完一键「存为拼图」，同样沉淀进你的知识画廊与多米诺计划。
              </p>
            </div>
          )}

          {chatHistory.map((turn, idx) => (
            <div
              key={idx}
              className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className="max-w-[88%] rounded-[18px] px-4 py-2.5 leading-relaxed whitespace-pre-wrap"
                style={
                  turn.role === 'user'
                    ? { backgroundColor: 'var(--text)', color: 'var(--surface)' }
                    : { backgroundColor: 'var(--surface-2)', color: 'var(--text)' }
                }
              >
                {turn.content}
              </div>
              {turn.timestamp > 0 && (
                <span
                  className="text-[10px] font-mono tabular-nums mt-1 px-1"
                  style={{ color: 'var(--text-muted)', opacity: 0.7 }}
                >
                  {formatTimeOnly(turn.timestamp)}
                </span>
              )}
            </div>
          ))}

          {sending && !streamingContent && (
            <div
              className="max-w-[88%] rounded-[18px] px-4 py-2.5 leading-relaxed inline-flex items-center gap-2"
              style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
            >
              <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
              <span>正在思考中…</span>
            </div>
          )}

          {streamingContent && (
            <div
              className="max-w-[88%] rounded-[18px] px-4 py-2.5 leading-relaxed whitespace-pre-wrap"
              style={{ backgroundColor: 'var(--surface-2)' }}
            >
              {streamingContent}
              <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle animate-pulse" style={{ backgroundColor: 'var(--accent)' }} />
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            voice.stop();
            const combined = `${input} ${interimVoice}`.trim();
            setInterimVoice('');
            void sendQuestion(combined);
          }}
          className="p-3.5 border-t flex items-center gap-2 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <button
            type="button"
            onClick={voice.toggle}
            aria-label={voice.listening ? '停止语音输入' : '语音输入'}
            title={voice.listening ? '点击停止语音输入' : '点击语音提问'}
            className={`w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0 border transition ${
              voice.listening ? 'animate-pulse' : 'btn-ghost'
            }`}
            style={
              voice.listening
                ? {
                    backgroundColor: 'var(--tint-coral-soft)',
                    borderColor: 'var(--tint-coral)',
                    color: 'var(--tint-coral-ink)',
                  }
                : undefined
            }
          >
            {voice.listening ? (
              <MicOff className="w-4 h-4" />
            ) : (
              <Mic className="w-4 h-4" />
            )}
          </button>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              interimVoice
                ? `正在识别：${interimVoice}`
                : voice.listening
                  ? '正在聆听你的声音…'
                  : '输入或语音说出你在纸质书里看到的观点或疑问…'
            }
            className="input-field flex-1 px-4 py-2.5 rounded-full text-xs"
          />
          {sending ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="btn-ghost w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() && !interimVoice.trim()}
              className="btn-primary w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0 disabled:opacity-35"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
