import { useCallback, useEffect, useState } from 'react';
import {
  Copy,
  Download,
  FileText,
  MessageSquarePlus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import { saveSnapshotDetail } from '../../db/repository';
import { summarizeDailyThought } from '../../services/ai';
import { useAppStore } from '../../store/useAppStore';
import type { DailyThoughtSnapshot, HighlightColor } from '../../types/domino';
import {
  allSnapshotsToMarkdown,
  downloadMarkdownFile,
  snapshotToMarkdown,
} from '../../utils/markdown';

const HL_BORDER_COLOR: Record<HighlightColor, string> = {
  amber: '#c7a87b',
  sage: '#7fa88c',
  sky: '#789ebe',
  rose: '#c48686',
};

export function CardsView() {
  const { aiConfig, setContinuationQuote, setTab, showToast } = useAppStore();
  const [cards, setCards] = useState<DailyThoughtSnapshot[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<DailyThoughtSnapshot | null>(null);
  const [headline, setHeadline] = useState('');
  const [summary, setSummary] = useState('');
  const [reflection, setReflection] = useState('');
  const [digesting, setDigesting] = useState(false);

  const loadCards = useCallback(async () => {
    const list = await db.dailyThoughtSnapshots
      .orderBy('dateKey')
      .reverse()
      .toArray();
    setCards(list);
  }, []);

  useEffect(() => {
    void loadCards();
  }, [loadCards]);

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
    await saveSnapshotDetail(selected.id, {
      headline: headline.trim() || `${selected.dateKey} 思考卡片`,
      aiSummary: summary,
      userReflection: reflection,
      sealed: true,
    });
    setSelected(null);
    await loadCards();
    showToast('今日思考卡片已封存');
  }

  const filtered = cards.filter((c) => {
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

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">每日思考卡片</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            每天的阅读字数、摘录与 AI 对话快照永久留在本地，点击可离线回顾或续聊
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-60">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、摘录或复盘..."
              className="input-field pl-8 pr-3 py-2 rounded-xl text-xs w-full"
              style={{ backgroundColor: 'var(--surface)' }}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              downloadMarkdownFile(
                `domino-read-cards-${new Date().toISOString().slice(0, 10)}.md`,
                allSnapshotsToMarkdown(filtered),
              );
              showToast(`已导出 ${filtered.length} 张卡片为 Markdown`);
            }}
            className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 MD</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((card) => (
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
                  title="复制 Markdown（兼容 Obsidian / Notion）"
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
    </section>
  );
}
