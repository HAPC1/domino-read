import type { CSSProperties } from 'react';
import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Coffee,
  Download,
  ImagePlus,
  Play,
  Plus,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import { createReadingPlanWithTiles } from '../../db/repository';
import { playDominoClack } from '../../services/sound';
import { useAppStore } from '../../store/useAppStore';
import type { DominoTile, Puzzle, ReadingPlan } from '../../types/domino';
import { formatDateKey } from '../../utils/date';
import { downloadMarkdownFile } from '../../utils/markdown';
import { buildPlanBookletMarkdown } from '../../utils/poster';
import { compressAndCropPlanImage } from '../../utils/puzzle';
import { DominoCard } from './DominoCard';

const PRESET_GRIDS = [
  { label: '7 天 (1×7)', days: 7, rows: 1, cols: 7 },
  { label: '21 天 (3×7)', days: 21, rows: 3, cols: 7 },
  { label: '30 天 (5×6)', days: 30, rows: 5, cols: 6 },
];

export function DominoView() {
  const { aiConfig, showToast } = useAppStore();
  const [plans, setPlans] = useState<ReadingPlan[]>([]);
  const [activePlan, setActivePlan] = useState<ReadingPlan | null>(null);
  const [tiles, setTiles] = useState<DominoTile[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [toppling, setToppling] = useState(false);

  // Create plan wizard
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('21 天精读多米诺');
  const [totalDays, setTotalDays] = useState(21);
  const [dailyThreshold, setDailyThreshold] = useState(aiConfig.dailyGoal || 1500);
  const [allowRestDays, setAllowRestDays] = useState(true);
  const [coverImageDataUrl, setCoverImageDataUrl] = useState<string | undefined>();

  // Tile detail modal
  const [selectedTile, setSelectedTile] = useState<DominoTile | null>(null);
  const [tilePuzzles, setTilePuzzles] = useState<Puzzle[]>([]);

  // Timeline & Knowledge Booklet modal
  const [showBooklet, setShowBooklet] = useState(false);
  const [planPuzzlesMap, setPlanPuzzlesMap] = useState<Map<string, Puzzle>>(
    new Map(),
  );

  const loadPlans = useCallback(async () => {
    const allPlans = await db.readingPlans
      .orderBy('updatedAt')
      .reverse()
      .toArray();
    const visible = allPlans.filter((p) => !p.deletedAt);
    setPlans(visible);

    const target =
      visible.find((p) => p.status === 'active') ?? visible[0] ?? null;
    setActivePlan(target);

    if (target) {
      const today = formatDateKey();
      const planTiles = await db.dominoTiles
        .where('planId')
        .equals(target.id)
        .sortBy('tileIndex');

      // Mark past untouched tiles as missed so makeup flow works naturally
      for (const t of planTiles) {
        if (
          t.dateKey < today &&
          (t.status === 'locked' || t.status === 'draft')
        ) {
          await db.dominoTiles.update(t.id, { status: 'missed' });
          t.status = 'missed';
        } else if (t.dateKey === today && t.status === 'locked') {
          await db.dominoTiles.update(t.id, { status: 'draft' });
          t.status = 'draft';
        }
      }
      setTiles(planTiles);
    } else {
      setTiles([]);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  async function handleSelectPlan(plan: ReadingPlan) {
    setActivePlan(plan);
    const planTiles = await db.dominoTiles
      .where('planId')
      .equals(plan.id)
      .sortBy('tileIndex');
    setTiles(planTiles);
  }

  async function handleCoverUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const cols = totalDays <= 7 ? totalDays : totalDays === 30 ? 6 : 7;
      const rows = Math.ceil(totalDays / cols);
      const dataUrl = await compressAndCropPlanImage(file, cols, rows);
      setCoverImageDataUrl(dataUrl);
      showToast('拼图大图已按网格比例裁切压缩');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      e.target.value = '';
    }
  }

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    try {
      const preset = PRESET_GRIDS.find((g) => g.days === totalDays);
      await createReadingPlanWithTiles({
        title,
        totalDays,
        gridRows: preset?.rows,
        gridCols: preset?.cols,
        dailyWordThreshold: dailyThreshold,
        allowRestDays,
        coverImageDataUrl,
      });
      setShowCreate(false);
      setCoverImageDataUrl(undefined);
      await loadPlans();
      showToast('多米诺阅读计划已创建');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建计划失败');
    }
  }

  async function openTileDetail(tile: DominoTile) {
    setSelectedTile(tile);
    if (tile.puzzleIds?.length) {
      const list = await db.puzzles
        .where('id')
        .anyOf(tile.puzzleIds)
        .toArray();
      setTilePuzzles(list);
    } else {
      setTilePuzzles([]);
    }
  }

  async function handleFlipTile(tile: DominoTile) {
    if (soundEnabled) playDominoClack(tile.tileIndex);
    await db.dominoTiles.update(tile.id, {
      isFlipped: !tile.isFlipped,
      updatedAt: Date.now(),
    });
    if (activePlan) await handleSelectPlan(activePlan);
    setSelectedTile((prev) =>
      prev && prev.id === tile.id
        ? { ...prev, isFlipped: !prev.isFlipped }
        : prev,
    );
  }

  async function handleMarkRest(tile: DominoTile) {
    await db.dominoTiles.update(tile.id, {
      status: 'rest',
      updatedAt: Date.now(),
    });
    setSelectedTile(null);
    if (activePlan) await handleSelectPlan(activePlan);
    showToast('已设为无负罪感休息日');
  }

  async function handleMakeupTile(tile: DominoTile) {
    if (!activePlan) return;
    if (activePlan.makeupWordPool < activePlan.makeupWordThreshold) {
      showToast(
        `补签字数池还差 ${activePlan.makeupWordThreshold - activePlan.makeupWordPool} 字`,
      );
      return;
    }
    const nextPool = activePlan.makeupWordPool - activePlan.makeupWordThreshold;
    await db.transaction('rw', db.readingPlans, db.dominoTiles, async () => {
      await db.readingPlans.update(activePlan.id, {
        makeupWordPool: nextPool,
        updatedAt: Date.now(),
      });
      await db.dominoTiles.update(tile.id, {
        status: 'lit',
        isFlipped: true,
        updatedAt: Date.now(),
      });
    });
    if (soundEnabled) playDominoClack(tile.tileIndex);
    setSelectedTile(null);
    await loadPlans();
    showToast(`消耗 ${activePlan.makeupWordThreshold} 字完成补签点亮`);
  }

  async function handleToppleRitual() {
    if (!activePlan || tiles.length === 0 || toppling) return;
    setToppling(true);

    if (soundEnabled) {
      tiles.forEach((_, idx) => {
        window.setTimeout(() => playDominoClack(idx), idx * 45);
      });
    }

    await db.transaction('rw', db.readingPlans, db.dominoTiles, async () => {
      for (const t of tiles) {
        await db.dominoTiles.update(t.id, {
          isToppled: true,
          isFlipped: true,
          updatedAt: Date.now(),
        });
      }
      if (completedCount === tiles.length) {
        await db.readingPlans.update(activePlan.id, {
          status: 'completed',
          completedAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
    });

    await loadPlans();
    window.setTimeout(() => {
      setToppling(false);
      showToast(
        completedCount === tiles.length
          ? '多米诺级联推倒完成！计划已封存为阅读记忆册'
          : '已触发骨牌级联预览',
      );
      if (completedCount === tiles.length) {
        void openBookletModal();
      }
    }, tiles.length * 45 + 300);
  }

  async function openBookletModal() {
    const ids = Array.from(
      new Set(tiles.flatMap((t) => t.puzzleIds ?? [])),
    );
    const map = new Map<string, Puzzle>();
    if (ids.length > 0) {
      const list = await db.puzzles.where('id').anyOf(ids).toArray();
      for (const p of list) map.set(p.id, p);
    }
    setPlanPuzzlesMap(map);
    setShowBooklet(true);
  }

  const completedCount = tiles.filter(
    (t) => t.status === 'lit' || t.status === 'sealed' || t.status === 'rest',
  ).length;
  const allCompleted = tiles.length > 0 && completedCount === tiles.length;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">多米诺阅读计划</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            每天聚合阅读字数与思考拼图，支持休息日与超额字数补签，满格后一键推倒
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
            title={soundEnabled ? '关闭骨牌音效' : '开启骨牌音效'}
          >
            {soundEnabled ? (
              <Volume2 className="w-3.5 h-3.5" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
            <span>{soundEnabled ? '音效开' : '静音'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建计划</span>
          </button>
        </div>
      </div>

      {plans.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {plans.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => void handleSelectPlan(p)}
              className="px-3 py-1.5 rounded-xl text-xs shrink-0 border transition"
              style={
                activePlan?.id === p.id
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
              {p.title}
            </button>
          ))}
        </div>
      )}

      {!activePlan ? (
        <div className="panel rounded-2xl p-10 text-center space-y-3">
          <p className="text-sm font-medium">尚未创建多米诺阅读计划</p>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            设定一个 7 天、21 天或 30 天计划，可上传一张目标大图作为拼图背面。
          </p>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
          >
            立即创建第一个计划
          </button>
        </div>
      ) : (
        <div className="panel rounded-2xl p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold">{activePlan.title}</h3>
                {activePlan.status === 'completed' && (
                  <span
                    className="text-[11px] px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                    style={{
                      backgroundColor: 'var(--sage-soft)',
                      color: 'var(--sage)',
                    }}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    已完成
                  </span>
                )}
              </div>
              <p
                className="text-xs font-mono"
                style={{ color: 'var(--text-muted)' }}
              >
                进度 {completedCount}/{tiles.length} 天 · 日目标{' '}
                {activePlan.dailyWordThreshold} 字 · 补签池{' '}
                {activePlan.makeupWordPool} / {activePlan.makeupWordThreshold} 字
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void openBookletModal()}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>时间轴与知识册</span>
              </button>
              <button
                type="button"
                disabled={toppling}
                onClick={() => void handleToppleRitual()}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {allCompleted ? '一键推倒完成计划' : '级联翻牌预览'}
                </span>
              </button>
            </div>
          </div>

          {/* Grid Wall (4 cols max on mobile for >=44px touch targets, 7 cols on tablet+) */}
          <div
            className="domino-grid gap-2.5 sm:gap-3"
            style={
              {
                '--domino-cols-mobile': Math.min(4, activePlan.gridCols),
                '--domino-cols-desktop': Math.min(7, activePlan.gridCols),
              } as CSSProperties
            }
          >
            {tiles.map((tile) => (
              <DominoCard
                key={tile.id}
                tile={tile}
                rows={activePlan.gridRows}
                cols={activePlan.gridCols}
                coverImageDataUrl={activePlan.coverImageDataUrl}
                cascadeDelayMs={toppling ? tile.tileIndex * 45 : 0}
                onClick={(t) => void openTileDetail(t)}
              />
            ))}
          </div>
        </div>
      )}

      {/* Create Plan Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleCreatePlan}
            className="panel w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 space-y-4 max-h-[88vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">新建多米诺阅读计划</h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="btn-ghost p-1.5 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                计划名称
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-field w-full px-3 py-2 rounded-xl text-xs"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                计划天数与网格
              </label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_GRIDS.map((g) => (
                  <button
                    key={g.days}
                    type="button"
                    onClick={() => {
                      setTotalDays(g.days);
                      setTitle(`${g.days} 天精读多米诺`);
                    }}
                    className="px-3 py-1.5 rounded-xl text-xs border"
                    style={
                      totalDays === g.days
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            borderColor: 'var(--accent-border)',
                            color: 'var(--accent)',
                          }
                        : {
                            backgroundColor: 'var(--surface-2)',
                            borderColor: 'var(--border)',
                          }
                    }
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  自定义天数
                </label>
                <input
                  type="number"
                  min={3}
                  max={90}
                  value={totalDays}
                  onChange={(e) => setTotalDays(Number(e.target.value) || 7)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  每日字数门槛
                </label>
                <input
                  type="number"
                  min={100}
                  step={100}
                  value={dailyThreshold}
                  onChange={(e) => setDailyThreshold(Number(e.target.value) || 1500)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={allowRestDays}
                onChange={(e) => setAllowRestDays(e.target.checked)}
              />
              <span>允许标记“无负罪感休息日”（不断签惩罚）</span>
            </label>

            <div className="space-y-2">
              <label className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5" />
                <span>{coverImageDataUrl ? '更换拼图大图' : '上传拼图大图（可选）'}</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleCoverUpload(e)}
                  className="hidden"
                />
              </label>
              {coverImageDataUrl && (
                <img
                  src={coverImageDataUrl}
                  alt="拼图预览"
                  className="w-full max-h-36 object-cover rounded-xl border"
                  style={{ borderColor: 'var(--border)' }}
                />
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
              >
                创建计划
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tile Detail Modal */}
      {selectedTile && activePlan && (
        <div
          className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedTile(null)}
        >
          <div
            className="panel w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-5 space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">
                  第 {selectedTile.tileIndex + 1} 天 · {selectedTile.dateKey}
                </h3>
                <p className="text-xs font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  已读 {selectedTile.readingWords ?? 0} 字 · 关联 {tilePuzzles.length} 块拼图
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTile(null)}
                className="btn-ghost p-1.5 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {tilePuzzles.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  当日凝聚的思考拼图
                </h4>
                {tilePuzzles.map((p) => (
                  <div key={p.id} className="panel-subtle rounded-xl p-3 space-y-1">
                    <div className="text-xs font-semibold">{p.topicTitle}</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      《{p.bookTitle}》 · {p.aiSummary}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleFlipTile(selectedTile)}
                className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{selectedTile.isFlipped ? '翻回正面' : '翻面看拼图'}</span>
              </button>

              {activePlan.allowRestDays &&
                selectedTile.status !== 'rest' &&
                selectedTile.status !== 'sealed' && (
                  <button
                    type="button"
                    onClick={() => void handleMarkRest(selectedTile)}
                    className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
                  >
                    <Coffee className="w-3.5 h-3.5" />
                    <span>设为休息日</span>
                  </button>
                )}

              {selectedTile.status === 'missed' && (
                <button
                  type="button"
                  onClick={() => void handleMakeupTile(selectedTile)}
                  className="btn-ghost px-3 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
                  style={{
                    color: 'var(--accent)',
                    borderColor: 'var(--accent-border)',
                  }}
                >
                  <span>
                    补签点亮（消耗 {activePlan.makeupWordThreshold} 字）
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Timeline Replay & Knowledge Booklet Modal */}
      {showBooklet && activePlan && (
        <div
          className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowBooklet(false)}
        >
          <div
            className="panel w-full sm:max-w-lg max-h-[86vh] rounded-t-2xl sm:rounded-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div>
                <h3 className="text-sm font-semibold">
                  《{activePlan.title}》时间轴与阅读知识册
                </h3>
                <p className="text-xs font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  已完成 {completedCount}/{tiles.length} 天 · 累计{' '}
                  {tiles.reduce((acc, t) => acc + (t.readingWords ?? 0), 0)} 字
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const md = buildPlanBookletMarkdown(
                      activePlan,
                      tiles,
                      planPuzzlesMap,
                    );
                    downloadMarkdownFile(
                      `${activePlan.title}-booklet.md`,
                      md,
                    );
                    showToast('已导出《阅读知识册》Markdown');
                  }}
                  className="btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出知识册</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowBooklet(false)}
                  className="btn-ghost p-1.5 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3 text-xs">
              {tiles.map((t) => {
                const linked = (t.puzzleIds ?? [])
                  .map((id) => planPuzzlesMap.get(id))
                  .filter((p): p is Puzzle => Boolean(p));
                const isActive =
                  t.status === 'lit' || t.status === 'sealed' || t.status === 'rest';
                return (
                  <div
                    key={t.id}
                    className="pl-3.5 border-l-2 space-y-1"
                    style={{
                      borderColor: isActive ? 'var(--accent)' : 'var(--border)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">
                        Day {t.tileIndex + 1} · {t.dateKey}
                      </span>
                      <span
                        className="font-mono text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {t.status === 'rest'
                          ? '休息日'
                          : `${t.readingWords ?? 0} 字`}
                      </span>
                    </div>
                    {linked.map((p) => (
                      <div key={p.id} className="panel-subtle rounded-lg p-2.5 space-y-0.5">
                        <div className="font-medium" style={{ color: 'var(--accent)' }}>
                          《{p.bookTitle}》 · {p.topicTitle}
                        </div>
                        <div style={{ color: 'var(--text-muted)' }}>{p.aiSummary}</div>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
