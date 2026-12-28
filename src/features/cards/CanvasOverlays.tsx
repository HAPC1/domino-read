import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Bot,
  Check,
  Frame,
  Grid2x2,
  Link2,
  MapPin,
  Plus,
  Quote,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AssetDropSuggestion,
  CanvasAdvisorResult,
  FrameClusterSuggestion,
  LinkSuggestion,
} from '../../services/canvasAdvisor';
import type {
  BookRecord,
  CanvasNodeRecord,
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../../types/domino';

export type AssetPickerTab = 'books' | 'chats' | 'dominoes' | 'quotes' | 'puzzles';

interface AssetLibraryModalProps {
  open: boolean;
  initialTab: AssetPickerTab;
  books: BookRecord[];
  puzzles: Puzzle[];
  tiles: DominoTile[];
  plans: ReadingPlan[];
  snapshots: DailyThoughtSnapshot[];
  canvasNodes: CanvasNodeRecord[];
  onClose: () => void;
  onDropAsset: (payload: Partial<CanvasNodeRecord>, toastText: string) => void;
  onFocusNode: (nodeId: string) => void;
}

export function AssetLibraryModal({
  open,
  initialTab,
  books,
  puzzles,
  tiles,
  plans,
  snapshots,
  canvasNodes,
  onClose,
  onDropAsset,
  onFocusNode,
}: AssetLibraryModalProps) {
  const [tab, setTab] = useState<AssetPickerTab>(initialTab);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const planMap = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);

  const chatEntries = useMemo(() => {
    const list: Array<{
      id: string;
      title: string;
      bookId?: string;
      bookTitle?: string;
      subtitle: string;
      turns: Puzzle['rawChatTurns'];
    }> = [];

    for (const p of puzzles) {
      if (p.rawChatTurns.length >= 2) {
        list.push({
          id: `pchat_${p.id}`,
          title: `AI 对话 · ${p.topicTitle}`,
          bookId: p.bookId,
          bookTitle: p.bookTitle,
          subtitle: `《${p.bookTitle}》 · ${Math.ceil(p.rawChatTurns.length / 2)} 轮 · ${p.dateKey}`,
          turns: p.rawChatTurns,
        });
      }
    }

    for (const s of snapshots) {
      if (s.aiChatSnapshot.length >= 2) {
        list.push({
          id: `schat_${s.id}`,
          title: `每日 AI 复盘 · ${s.dateKey}`,
          bookId: s.bookIds[0],
          subtitle: `${s.headline || '当日伴读记录'} · ${Math.ceil(s.aiChatSnapshot.length / 2)} 轮`,
          turns: s.aiChatSnapshot.slice(-8),
        });
      }
    }
    return list;
  }, [puzzles, snapshots]);

  const highlightEntries = useMemo(() => {
    return snapshots.flatMap((s) =>
      s.highlights.map((h) => ({ ...h, dateKey: s.dateKey })),
    );
  }, [snapshots]);

  const sortedTiles = useMemo(() => {
    return [...tiles].sort((a, b) => {
      const score = (st: DominoTile['status']) =>
        st === 'sealed' ? 3 : st === 'lit' ? 2 : st === 'draft' ? 1 : 0;
      const diff = score(b.status) - score(a.status);
      return diff !== 0 ? diff : b.updatedAt - a.updatedAt;
    });
  }, [tiles]);

  if (!open) return null;

  const tabs: Array<{ id: AssetPickerTab; label: string; icon: typeof BookOpen }> = [
    { id: 'books', label: '书封锚点', icon: BookOpen },
    { id: 'chats', label: 'AI 聊天卡', icon: Bot },
    { id: 'dominoes', label: '骨牌卡', icon: Grid2x2 },
    { id: 'quotes', label: '书摘金句', icon: Quote },
    { id: 'puzzles', label: '思考拼图', icon: Sparkles },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="panel rounded-[26px] w-full max-w-xl max-h-[82vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div>
            <h3 className="text-sm font-semibold">放入阅读元组件到画幕</h3>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              所有卡片均自带便携节点接口，可在画幕自由拼贴与跨书连线
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[var(--surface-2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Picker Tabs */}
        <div
          className="px-4 py-2.5 border-b flex items-center gap-1.5 overflow-x-auto no-scrollbar"
          style={{ borderColor: 'var(--border)' }}
        >
          {tabs.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition shrink-0"
                style={{
                  backgroundColor: active ? 'var(--text)' : 'var(--surface-2)',
                  color: active ? 'var(--surface)' : 'var(--text-muted)',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {/* 1. Books -> Book Hub Cards */}
          {tab === 'books' &&
            (books.length === 0 ? (
              <p className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                书架暂时为空，先导入一本电子书或创建纸书记录吧。
              </p>
            ) : (
              books.map((b) => {
                const existing = canvasNodes.find(
                  (n) => n.type === 'book' && n.bookId === b.id,
                );
                return (
                  <div
                    key={b.id}
                    className="panel-subtle rounded-2xl p-3 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="w-10 h-14 rounded-lg overflow-hidden border shrink-0 flex items-center justify-center text-[10px] font-serif-reading"
                        style={{
                          borderColor: 'var(--border)',
                          backgroundColor: 'var(--surface)',
                        }}
                      >
                        {b.coverDataUrl ? (
                          <img
                            src={b.coverDataUrl}
                            alt={b.title}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <BookOpen className="w-4 h-4 opacity-40" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">《{b.title}》</div>
                        <div
                          className="text-[11px] truncate"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {b.author || '本地藏书'} · {b.chapters.length} 章
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {existing && (
                        <button
                          type="button"
                          onClick={() => {
                            onFocusNode(existing.id);
                            onClose();
                          }}
                          className="btn-ghost px-2.5 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1"
                        >
                          <MapPin className="w-3 h-3" />
                          <span>定位</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onDropAsset(
                            {
                              type: 'book',
                              bookId: b.id,
                              bookTitle: b.title,
                              title: b.title,
                              content: b.author || '',
                              width: 244,
                              tone: 'cream',
                            },
                            `已将《${b.title}》书封锚点放入画幕`,
                          );
                          onClose();
                        }}
                        className="btn-primary px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        <span>{existing ? '再放一张' : '放入画幕'}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            ))}

          {/* 2. AI Chat History Cards */}
          {tab === 'chats' &&
            (chatEntries.length === 0 ? (
              <p className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                暂无可放入的 AI 对话记录，在阅读器与 AI 聊几句即可随时贴上画幕。
              </p>
            ) : (
              chatEntries.map((item) => (
                <div
                  key={item.id}
                  className="panel-subtle rounded-2xl p-3.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-semibold truncate">{item.title}</div>
                    <div
                      className="text-[11px] truncate"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {item.subtitle}
                    </div>
                    <p
                      className="text-[11px] line-clamp-2 opacity-75"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {item.turns[item.turns.length - 1]?.content}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onDropAsset(
                        {
                          type: 'ai_chat',
                          bookId: item.bookId,
                          bookTitle: item.bookTitle,
                          title: item.title,
                          chatTurns: item.turns.slice(0, 8),
                          width: 296,
                          tone: 'sky',
                        },
                        `已将「${item.title}」放入画幕`,
                      );
                      onClose();
                    }}
                    className="btn-primary px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3 h-3" />
                    <span>放入</span>
                  </button>
                </div>
              ))
            ))}

          {/* 3. Domino Tile Cards */}
          {tab === 'dominoes' &&
            (sortedTiles.length === 0 ? (
              <p className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                暂无多米诺骨牌记录，先去多米诺页面开启一个阅读计划吧。
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {sortedTiles.slice(0, 30).map((t) => {
                  const pl = planMap.get(t.planId);
                  const isLit = t.status === 'lit' || t.status === 'sealed';
                  return (
                    <div
                      key={t.id}
                      className="panel-subtle rounded-2xl p-3 flex items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              backgroundColor: isLit
                                ? '#4f8c66'
                                : t.status === 'draft'
                                  ? '#e85d2a'
                                  : '#a1a1aa',
                            }}
                          />
                          <span className="font-mono text-xs font-bold">
                            DAY {String(t.tileIndex + 1).padStart(2, '0')}
                          </span>
                          <span
                            className="text-[10px] font-mono"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {t.dateKey.slice(5)}
                          </span>
                        </div>
                        <div
                          className="text-[11px] truncate mt-0.5"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {pl?.title || '计划'} · {t.readingWords ?? 0} 字
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onDropAsset(
                            {
                              type: 'domino',
                              tileId: t.id,
                              planId: t.planId,
                              title: `DAY ${String(t.tileIndex + 1).padStart(2, '0')}`,
                              width: 208,
                              tone: 'sage',
                            },
                            `已将 Day ${String(t.tileIndex + 1).padStart(2, '0')} 骨牌卡放入画幕`,
                          );
                          onClose();
                        }}
                        className="btn-primary px-2.5 py-1 rounded-full text-[11px] shrink-0"
                      >
                        放入
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}

          {/* 4. Book Highlight Quotes */}
          {tab === 'quotes' &&
            (highlightEntries.length === 0 ? (
              <p className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                暂无书内划线摘录，在阅读器划词保存后即可在此一键贴成衬线体金句卡。
              </p>
            ) : (
              highlightEntries.map((h) => (
                <div
                  key={h.id}
                  className="panel-subtle rounded-2xl p-3.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="font-serif-reading text-xs leading-relaxed line-clamp-3">
                      “{h.text}”
                    </p>
                    <div
                      className="text-[10.5px] font-mono"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      《{h.bookTitle}》 · {h.dateKey}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onDropAsset(
                        {
                          type: 'quote',
                          bookId: h.bookId,
                          bookTitle: h.bookTitle,
                          title: `《${h.bookTitle}》`,
                          content: h.text,
                          width: 274,
                          tone: 'cream',
                          fontStyle: 'serif',
                        },
                        '已将书摘金句卡放入画幕',
                      );
                      onClose();
                    }}
                    className="btn-primary px-3 py-1.5 rounded-full text-[11px] shrink-0"
                  >
                    放入
                  </button>
                </div>
              ))
            ))}

          {/* 5. Saved Puzzles (Locate or Re-add to Canvas) */}
          {tab === 'puzzles' &&
            (puzzles.length === 0 ? (
              <p className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                暂无思考拼图，在阅读器 AI 伴读点击「存为拼图」后会自动出现在画幕上。
              </p>
            ) : (
              puzzles.map((p) => {
                const existing = canvasNodes.find(
                  (n) => n.type === 'puzzle' && n.puzzleId === p.id,
                );
                return (
                  <div
                    key={p.id}
                    className="panel-subtle rounded-2xl p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{p.topicTitle}</div>
                      <div
                        className="text-[11px] truncate"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        《{p.bookTitle}》 · {p.dateKey}
                      </div>
                    </div>
                    {existing ? (
                      <button
                        type="button"
                        onClick={() => {
                          onFocusNode(existing.id);
                          onClose();
                        }}
                        className="btn-ghost px-3 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1 shrink-0"
                      >
                        <MapPin className="w-3 h-3" />
                        <span>定位到画幕</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onDropAsset(
                            {
                              type: 'puzzle',
                              puzzleId: p.id,
                              bookId: p.bookId,
                              bookTitle: p.bookTitle,
                              title: p.topicTitle,
                              width: 268,
                              tone: 'auto',
                            },
                            `已将拼图「${p.topicTitle}」放回画幕`,
                          );
                          onClose();
                        }}
                        className="btn-primary px-3 py-1.5 rounded-full text-[11px] shrink-0"
                      >
                        放回画幕
                      </button>
                    )}
                  </div>
                );
              })
            ))}
        </div>
      </div>
    </div>
  );
}

interface CanvasAdvisorDrawerProps {
  open: boolean;
  loading: boolean;
  result: CanvasAdvisorResult | null;
  adoptedIds: Set<string>;
  dismissedIds: Set<string>;
  onClose: () => void;
  onRefresh: () => void;
  onAdoptFrame: (s: FrameClusterSuggestion) => void;
  onAdoptLink: (s: LinkSuggestion) => void;
  onAdoptAsset: (s: AssetDropSuggestion) => void;
  onDismiss: (id: string) => void;
}

export function CanvasAdvisorDrawer({
  open,
  loading,
  result,
  adoptedIds,
  dismissedIds,
  onClose,
  onRefresh,
  onAdoptFrame,
  onAdoptLink,
  onAdoptAsset,
  onDismiss,
}: CanvasAdvisorDrawerProps) {
  if (!open) return null;

  const visibleFrames = (result?.frames ?? []).filter((f) => !dismissedIds.has(f.id));
  const visibleLinks = (result?.links ?? []).filter((l) => !dismissedIds.has(l.id));
  const visibleAssets = (result?.assets ?? []).filter((a) => !dismissedIds.has(a.id));

  return (
    <div
      className="fixed right-3 sm:right-5 z-40 w-[min(370px,calc(100vw-24px))] max-h-[calc(100dvh-232px)] panel rounded-[26px] border shadow-2xl flex flex-col overflow-hidden backdrop-blur-2xl"
      style={{
        top: 'calc(max(var(--safe-top), 14px) + 46px)',
        borderColor: 'var(--border-strong)',
      }}
    >
      <div
        className="px-4 py-3.5 border-b flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} />
          <div className="min-w-0">
            <h3 className="text-xs font-semibold truncate">AI 拼贴与梳理建议</h3>
            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {loading
                ? '正在分析画幕内容与跨书关联...'
                : result?.usedAI
                  ? 'AI 整理建议 · 逐条采纳，绝不私自改动贴纸'
                  : '本地整理建议 · 逐条采纳，绝不私自改动贴纸'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="p-1.5 rounded-full hover:bg-[var(--surface-2)] disabled:opacity-40"
            title="重新生成建议"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[var(--surface-2)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {loading ? (
          <div className="py-10 text-center space-y-2">
            <Sparkles className="w-5 h-5 mx-auto animate-pulse" style={{ color: '#e85d2a' }} />
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              正在发掘可归类的主题画框与跨书线索…
            </p>
          </div>
        ) : visibleFrames.length === 0 &&
          visibleLinks.length === 0 &&
          visibleAssets.length === 0 ? (
          <div className="py-8 text-center space-y-1.5">
            <p className="text-xs font-medium">当前画幕已经梳理得很清晰啦</p>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              多放入几张跨书拼图、便签或骨牌卡后再点右上角刷新即可获得新灵感。
            </p>
          </div>
        ) : (
          <>
            {/* 1. Featured: Theme Frame Clustering Suggestions */}
            {visibleFrames.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                  <Frame className="w-3.5 h-3.5" style={{ color: '#826fb0' }} />
                  <span>主题画框聚类建议（不打乱贴纸）</span>
                </div>
                {visibleFrames.map((f) => {
                  const adopted = adoptedIds.has(f.id);
                  return (
                    <div
                      key={f.id}
                      className="panel-subtle rounded-2xl p-3 space-y-2 border"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">{f.title}</span>
                        <span className="text-[10px] font-mono opacity-60">
                          {f.nodeIds.length} 张卡片
                        </span>
                      </div>
                      <p
                        className="text-[11px] leading-relaxed"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {f.reason}
                      </p>
                      <div className="flex items-center justify-end gap-1.5 pt-0.5">
                        {!adopted && (
                          <button
                            type="button"
                            onClick={() => onDismiss(f.id)}
                            className="px-2.5 py-1 rounded-full text-[11px] hover:bg-[var(--surface-2)]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            忽略
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={adopted}
                          onClick={() => onAdoptFrame(f)}
                          className="btn-primary px-3 py-1 rounded-full text-[11px] inline-flex items-center gap-1 disabled:opacity-55"
                        >
                          {adopted ? (
                            <>
                              <Check className="w-3 h-3" />
                              <span>已生成画框</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3 h-3" />
                              <span>采纳画框</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 2. Cross-Book Link Suggestions */}
            {visibleLinks.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                  <Link2 className="w-3.5 h-3.5" style={{ color: '#4f8c66' }} />
                  <span>跨书思路连线建议</span>
                </div>
                {visibleLinks.map((l) => {
                  const adopted = adoptedIds.has(l.id);
                  return (
                    <div
                      key={l.id}
                      className="panel-subtle rounded-2xl p-3 space-y-1.5 border"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="text-xs font-medium leading-snug">
                        「{l.fromTitle.slice(0, 12)}」
                        <span
                          className="mx-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono"
                          style={{
                            backgroundColor: 'var(--tint-lilac-soft)',
                            color: 'var(--tint-lilac-ink)',
                          }}
                        >
                          {l.label}
                        </span>
                        「{l.toTitle.slice(0, 12)}」
                      </div>
                      <p
                        className="text-[11px] leading-relaxed"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {l.reason}
                      </p>
                      <div className="flex items-center justify-end gap-1.5">
                        {!adopted && (
                          <button
                            type="button"
                            onClick={() => onDismiss(l.id)}
                            className="px-2.5 py-1 rounded-full text-[11px] hover:bg-[var(--surface-2)]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            忽略
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={adopted}
                          onClick={() => onAdoptLink(l)}
                          className="btn-primary px-3 py-1 rounded-full text-[11px] inline-flex items-center gap-1 disabled:opacity-55"
                        >
                          {adopted ? (
                            <>
                              <Check className="w-3 h-3" />
                              <span>已连线</span>
                            </>
                          ) : (
                            <>
                              <Link2 className="w-3 h-3" />
                              <span>采纳连线</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 3. Missing Reading Artifacts Suggestions */}
            {visibleAssets.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                  <Sparkles className="w-3.5 h-3.5" style={{ color: '#e85d2a' }} />
                  <span>可补入画幕的阅读素材</span>
                </div>
                {visibleAssets.map((a) => {
                  const adopted = adoptedIds.has(a.id);
                  return (
                    <div
                      key={a.id}
                      className="panel-subtle rounded-2xl p-3 space-y-1.5 border"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div className="text-xs font-semibold">{a.title}</div>
                      <p
                        className="text-[11px] leading-relaxed"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {a.reason}
                      </p>
                      <div className="flex items-center justify-end gap-1.5">
                        {!adopted && (
                          <button
                            type="button"
                            onClick={() => onDismiss(a.id)}
                            className="px-2.5 py-1 rounded-full text-[11px] hover:bg-[var(--surface-2)]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            忽略
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={adopted}
                          onClick={() => onAdoptAsset(a)}
                          className="btn-primary px-3 py-1 rounded-full text-[11px] inline-flex items-center gap-1 disabled:opacity-55"
                        >
                          {adopted ? (
                            <>
                              <Check className="w-3 h-3" />
                              <span>已放入</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3 h-3" />
                              <span>放入画幕</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
