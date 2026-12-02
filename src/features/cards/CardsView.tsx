import { useCallback, useEffect, useState } from 'react';
import {
  BookOpenCheck,
  Check,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Layers,
  MessageSquarePlus,
  Pencil,
  Plus,
  Puzzle as PuzzleIcon,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import {
  saveDistilledUserMemories,
  saveSnapshotDetail,
} from '../../db/repository';
import {
  distillUserPreferences,
  generateBookSummaryFromPuzzles,
  summarizeDailyThought,
} from '../../services/ai';
import { useAppStore } from '../../store/useAppStore';
import type {
  BookRecord,
  DailyThoughtSnapshot,
  HighlightColor,
  Puzzle,
  UserMemory,
} from '../../types/domino';
import { createId } from '../../utils/date';
import {
  allSnapshotsToMarkdown,
  downloadMarkdownFile,
  snapshotToMarkdown,
} from '../../utils/markdown';
import {
  exportBookEpiloguePoster,
  exportQuoteSharePoster,
} from '../../utils/poster';

const HL_BORDER_COLOR: Record<HighlightColor, string> = {
  amber: '#c7a87b',
  sage: '#7fa88c',
  sky: '#789ebe',
  rose: '#c48686',
};

export function CardsView() {
  const { aiConfig, setContinuationQuote, setTab, showToast } = useAppStore();
  const [viewMode, setViewMode] = useState<'daily' | 'puzzles' | 'memory'>('daily');

  // Daily snapshots state
  const [cards, setCards] = useState<DailyThoughtSnapshot[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<DailyThoughtSnapshot | null>(null);
  const [headline, setHeadline] = useState('');
  const [summary, setSummary] = useState('');
  const [reflection, setReflection] = useState('');
  const [digesting, setDigesting] = useState(false);

  // Puzzles & Book Summary state
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [filterBookId, setFilterBookId] = useState<string>('all');
  const [selectedPuzzle, setSelectedPuzzle] = useState<Puzzle | null>(null);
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
    const [cardList, bookList, puzzleList, memList] = await Promise.all([
      db.dailyThoughtSnapshots.orderBy('dateKey').reverse().toArray(),
      db.books.toArray(),
      db.puzzles.orderBy('createdAt').reverse().toArray(),
      db.userMemories.orderBy('updatedAt').reverse().toArray(),
    ]);
    setCards(cardList);
    const activeBooks = bookList.filter((b) => !b.deletedAt);
    setBooks(activeBooks);
    setPuzzles(puzzleList);
    setMemories(memList);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (filterBookId === 'all') {
      setBookSummaryDraft('');
    } else {
      const b = books.find((item) => item.id === filterBookId);
      setBookSummaryDraft(b?.bookSummary ?? '');
    }
  }, [filterBookId, books]);

  function openDetail(card: DailyThoughtSnapshot) {
    setSelected(card);
    setHeadline(card.headline);
    setSummary(card.aiSummary);
    setReflection(card.userReflection);
  }

  async function handleDigest() {
    if (!selected) return;
    setDigesting(true);
    try {
      const res = await summarizeDailyThought(
        aiConfig,
        selected.highlights.map((h) => h.text),
        selected.aiChatSnapshot,
      );
      if (res) {
        setHeadline(res.headline);
        setSummary(res.summary);
      } else {
        setHeadline(
          selected.highlights[0]?.text.slice(0, 18) || '今日精读与对话复盘',
        );
        setSummary(
          `• 今日累计阅读 ${selected.readingWords} 字，记录 ${selected.highlights.length} 条摘录\n• 与 AI 完成 ${Math.floor(selected.aiChatSnapshot.length / 2)} 轮深度对话\n• 填入个人 API Key 后可由大模型自动提炼`,
        );
      }
      showToast('提炼完成，可微调后点击封存');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提炼失败');
    } finally {
      setDigesting(false);
    }
  }

  async function handleSave() {
    if (!selected) return;
    const snapCopy = selected;
    const savedHeadline = headline.trim() || `${selected.dateKey} 思考卡片`;
    await saveSnapshotDetail(selected.id, {
      headline: savedHeadline,
      aiSummary: summary,
      userReflection: reflection,
      sealed: true,
    });
    setSelected(null);
    await loadAll();
    showToast('今日思考卡片已封存');

    // Async User RAG preference distillation on daily settlement
    void distillUserPreferences(
      aiConfig,
      savedHeadline,
      snapCopy.highlights.map((h) => h.text),
      snapCopy.aiChatSnapshot,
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
    const book = books.find((b) => b.id === filterBookId);
    if (!book) return;
    const bookPuzzles = puzzles.filter((p) => p.bookId === book.id);
    setGeneratingBookSummary(true);
    try {
      const res = await generateBookSummaryFromPuzzles(
        aiConfig,
        book.title,
        bookPuzzles,
      );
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

  const filteredPuzzles = puzzles.filter((p) => {
    if (filterBookId !== 'all' && p.bookId !== filterBookId) return false;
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

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2.5 w-full sm:w-auto">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <h2 className="text-lg font-semibold tracking-tight">思考胶囊</h2>
            <div
              className="grid grid-cols-3 sm:inline-flex rounded-xl p-1 border w-full sm:w-auto"
              style={{
                backgroundColor: 'var(--surface-2)',
                borderColor: 'var(--border)',
              }}
            >
              <button
                type="button"
                onClick={() => setViewMode('daily')}
                className="px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs inline-flex items-center justify-center gap-1 transition whitespace-nowrap"
                style={
                  viewMode === 'daily'
                    ? {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--accent)',
                        fontWeight: 600,
                      }
                    : { color: 'var(--text-muted)' }
                }
              >
                <Layers className="w-3 h-3 shrink-0" />
                <span>每日卡片</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('puzzles')}
                className="px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs inline-flex items-center justify-center gap-1 transition whitespace-nowrap"
                style={
                  viewMode === 'puzzles'
                    ? {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--accent)',
                        fontWeight: 600,
                      }
                    : { color: 'var(--text-muted)' }
                }
              >
                <PuzzleIcon className="w-3 h-3 shrink-0" />
                <span>拼图 ({puzzles.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('memory')}
                className="px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs inline-flex items-center justify-center gap-1 transition whitespace-nowrap"
                style={
                  viewMode === 'memory'
                    ? {
                        backgroundColor: 'var(--surface)',
                        color: 'var(--accent)',
                        fontWeight: 600,
                      }
                    : { color: 'var(--text-muted)' }
                }
              >
                <UserCheck className="w-3 h-3 shrink-0" />
                <span>画像 ({memories.length})</span>
              </button>
            </div>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {viewMode === 'daily'
              ? '每天的阅读字数、摘录与 AI 对话快照永久留在本地，点击可离线回顾或续聊'
              : viewMode === 'puzzles'
                ? '围绕书籍主题凝聚的思考拼图单元，支持聚类生成可编辑的书末大总结'
                : '第三层用户 RAG：管理 AI 记住的阅读偏好与长期认知，仅作启发不充当书内事实'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-56">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、摘录或主题..."
              className="input-field pl-8 pr-3 py-2 rounded-xl text-xs w-full"
              style={{ backgroundColor: 'var(--surface)' }}
            />
          </div>
          {viewMode === 'daily' && (
            <button
              type="button"
              onClick={() => {
                downloadMarkdownFile(
                  `domino-read-cards-${new Date().toISOString().slice(0, 10)}.md`,
                  allSnapshotsToMarkdown(filteredCards),
                );
                showToast(`已导出 ${filteredCards.length} 张卡片为 Markdown`);
              }}
              className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出 MD</span>
            </button>
          )}
        </div>
      </div>

      {viewMode === 'daily' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredCards.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => openDetail(card)}
              className="panel rounded-2xl p-5 text-left space-y-3 transition hover:-translate-y-0.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-xs font-mono font-medium"
                  style={{ color: 'var(--accent)' }}
                >
                  {card.dateKey}
                </span>
                <span
                  className="text-[11px] px-2.5 py-0.5 rounded-full font-medium"
                  style={
                    card.sealed
                      ? {
                          backgroundColor: 'var(--sage-soft)',
                          color: 'var(--sage)',
                        }
                      : {
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent)',
                        }
                  }
                >
                  {card.sealed ? '已封存' : '记录中'}
                </span>
              </div>

              <h3 className="text-sm font-semibold line-clamp-1">
                {card.headline || '未命名思考卡片'}
              </h3>
              <p
                className="text-xs line-clamp-2 leading-relaxed"
                style={{ color: 'var(--text-muted)' }}
              >
                {card.aiSummary ||
                  card.userReflection ||
                  '点击查看当日摘录与 AI 对话快照...'}
              </p>
              <div
                className="flex items-center gap-4 text-[11px] font-mono pt-2 border-t"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                <span>{card.readingWords} 字</span>
                <span>摘录 {card.highlights.length}</span>
                <span>对话 {Math.floor(card.aiChatSnapshot.length / 2)} 轮</span>
              </div>
            </button>
          ))}
        </div>
      ) : viewMode === 'memory' ? (
        <div className="space-y-4">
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
                          <p className="text-xs leading-relaxed">{m.content}</p>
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
          {/* Book Filter */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setFilterBookId('all')}
              className="px-3 py-1.5 rounded-xl text-xs shrink-0 border transition"
              style={
                filterBookId === 'all'
                  ? {
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent-border)',
                      color: 'var(--accent)',
                      fontWeight: 600,
                    }
                  : {
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                      color: 'var(--text-muted)',
                    }
              }
            >
              全部书籍
            </button>
            {books.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setFilterBookId(b.id)}
                className="px-3 py-1.5 rounded-xl text-xs shrink-0 border transition max-w-[180px] truncate"
                style={
                  filterBookId === b.id
                    ? {
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent-border)',
                        color: 'var(--accent)',
                        fontWeight: 600,
                      }
                    : {
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-muted)',
                      }
                }
              >
                {b.title}
              </button>
            ))}
          </div>

          {/* End-of-book Summary Panel when a book is selected */}
          {filterBookId !== 'all' && (
            <div className="panel rounded-2xl p-5 space-y-3">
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
                      exportBookEpiloguePoster({
                        title: b.title,
                        author: b.author,
                        totalChars: b.totalChars,
                        puzzleCount: bookPuzzles.length,
                        tags,
                        summary: bookSummaryDraft,
                      });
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

          {/* Per-Book Highlights Aggregation & Export */}
          {filterBookId !== 'all' && (() => {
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
                          className="text-[10px] font-mono"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {h.dateKey}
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
              <p className="text-sm font-medium">暂无思考拼图</p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                在阅读器 AI 面板完成一轮讨论后，点击右上角「存为拼图」即可在此按书聚类查看。
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredPuzzles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPuzzle(p)}
                  className="panel rounded-2xl p-5 text-left space-y-2.5 transition hover:-translate-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-[11px] font-medium truncate"
                      style={{ color: 'var(--accent)' }}
                    >
                      《{p.bookTitle}》
                    </span>
                    <span
                      className="text-[11px] font-mono shrink-0"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {p.dateKey}
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold line-clamp-1">{p.topicTitle}</h3>
                  <p
                    className="text-xs line-clamp-2 leading-relaxed"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {p.aiSummary}
                  </p>
                  {p.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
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
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Daily Snapshot Detail Modal */}
      {selected && (
        <div className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4">
          <div className="panel w-full md:max-w-xl max-h-[88vh] rounded-t-2xl md:rounded-2xl flex flex-col overflow-hidden">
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
              <div className="space-y-1.5">
                <label
                  className="text-xs font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  一句话核心标题
                </label>
                <input
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  className="input-field w-full px-3 py-2 rounded-xl text-sm"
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
                  <button
                    type="button"
                    disabled={digesting}
                    onClick={() => void handleDigest()}
                    className="btn-primary px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>{digesting ? '提炼中...' : 'AI 提炼'}</span>
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs leading-relaxed"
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
                  onChange={(e) => setReflection(e.target.value)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs leading-relaxed"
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
                      className="text-xs pl-3 py-2 rounded-r-xl leading-relaxed"
                      style={{
                        borderLeft: `2px solid ${HL_BORDER_COLOR[h.color || 'amber']}`,
                        backgroundColor: 'var(--surface-2)',
                      }}
                    >
                      {h.text}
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
                    try {
                      await navigator.clipboard.writeText(md);
                      showToast('已复制 Markdown 到剪贴板');
                    } catch {
                      downloadMarkdownFile(`card-${selected.dateKey}.md`, md);
                      showToast('已下载单卡 Markdown');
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
              <button
                type="button"
                onClick={() => void handleSave()}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
              >
                保存并封存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Puzzle Detail Modal */}
      {selectedPuzzle && (
        <div
          className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={() => setSelectedPuzzle(null)}
        >
          <div
            className="panel w-full md:max-w-xl max-h-[88vh] rounded-t-2xl md:rounded-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">
                  {selectedPuzzle.topicTitle}
                </h3>
                <p
                  className="text-xs mt-0.5 truncate"
                  style={{ color: 'var(--text-muted)' }}
                >
                  《{selectedPuzzle.bookTitle}》 · {selectedPuzzle.dateKey}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPuzzle(null)}
                className="btn-ghost p-1.5 rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs leading-relaxed">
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

              {selectedPuzzle.rawChatTurns.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-medium" style={{ color: 'var(--text-muted)' }}>
                    原始对话记录（防压缩丢失）
                  </div>
                  <div className="panel-subtle rounded-xl p-3.5 space-y-2 max-h-48 overflow-y-auto">
                    {selectedPuzzle.rawChatTurns.map((t, i) => (
                      <div key={i}>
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
          </div>
        </div>
      )}
    </section>
  );
}
