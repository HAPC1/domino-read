import type { CSSProperties } from 'react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coffee,
  Compass,
  Download,
  Eye,
  Film,
  Grid2x2,
  Image as ImageIcon,
  ImagePlus,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db } from '../../db/schema';
import {
  archiveReadingPlan,
  computePlanGrid,
  createReadingPlanWithTiles,
  softDeleteReadingPlan,
  updateReadingPlan,
} from '../../db/repository';
import { playDominoClack } from '../../services/sound';
import { DEFAULT_DAILY_GOAL, useAppStore } from '../../store/useAppStore';
import type {
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../../types/domino';
import {
  formatDateKey,
  formatDateTime,
  formatDurationMinutes,
} from '../../utils/date';
import { downloadMarkdownFile } from '../../utils/markdown';
import { compressAndCropPlanImage } from '../../utils/puzzle';
import { DominoCard } from './DominoCard';
import { MobileDominoGallery } from './MobileDominoGallery';

const Domino3DStage = lazy(() =>
  import('./Domino3DStage').then((m) => ({ default: m.Domino3DStage })),
);
const DominoReplayModal = lazy(() =>
  import('./DominoReplayModal').then((m) => ({ default: m.DominoReplayModal })),
);

const PRESET_GRIDS = [
  { label: '7 天 (1×7)', days: 7, cols: 7 },
  { label: '14 天 (2×7)', days: 14, cols: 7 },
  { label: '21 天 (3×7)', days: 21, cols: 7 },
  { label: '30 天 (5×6)', days: 30, cols: 6 },
  { label: '100 天 (15×7)', days: 100, cols: 7 },
];

export function DominoView() {
  const { aiConfig, darkMode, lowPowerMode, showToast } = useAppStore();
  const [plans, setPlans] = useState<ReadingPlan[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [activePlan, setActivePlan] = useState<ReadingPlan | null>(null);
  const [tiles, setTiles] = useState<DominoTile[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [toppling, setToppling] = useState(false);
  const [stageMode, setStageMode] = useState<'3d' | '2d'>('3d');
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );
  const [mobileForce3D, setMobileForce3D] = useState(false);

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [toppleTrigger, setToppleTrigger] = useState(0);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [hasToppled3D, setHasToppled3D] = useState(false);
  const [cameraMode3D, setCameraMode3D] = useState<'iso' | 'overhead' | 'cinema'>('iso');
  const [cameraPresetReq, setCameraPresetReq] = useState<{
    mode: 'iso' | 'overhead';
    seq: number;
  } | null>(null);
  const [hoverInfo3D, setHoverInfo3D] = useState<string | null>(null);
  const [showPlansDrawer, setShowPlansDrawer] = useState(false);

  // Create plan wizard
  const [showCreate, setShowCreate] = useState(false);
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(false);
  const [title, setTitle] = useState('21 天精读多米诺');
  const [totalDays, setTotalDays] = useState(21);
  const [customCols, setCustomCols] = useState<number | undefined>(undefined);
  const [dailyThreshold, setDailyThreshold] = useState(aiConfig.dailyGoal || DEFAULT_DAILY_GOAL);
  const [makeupThreshold, setMakeupThreshold] = useState((aiConfig.dailyGoal || DEFAULT_DAILY_GOAL) * 2);
  const [allowRestDays, setAllowRestDays] = useState(true);
  const [coverImageDataUrl, setCoverImageDataUrl] = useState<string | undefined>();

  // Edit plan modal
  const [showEditPlan, setShowEditPlan] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDailyThreshold, setEditDailyThreshold] = useState(DEFAULT_DAILY_GOAL);
  const [editMakeupThreshold, setEditMakeupThreshold] = useState(3000);
  const [editAllowRestDays, setEditAllowRestDays] = useState(true);
  const [editCoverImage, setEditCoverImage] = useState<string | undefined>();
  const [confirmDeletePlan, setConfirmDeletePlan] = useState(false);

  // Tile detail modal
  const [selectedTile, setSelectedTile] = useState<DominoTile | null>(null);
  const [tilePuzzles, setTilePuzzles] = useState<Puzzle[]>([]);
  const [tileSnapshot, setTileSnapshot] = useState<DailyThoughtSnapshot | null>(null);
  const [tileBookTitles, setTileBookTitles] = useState<string[]>([]);
  const [expandedPuzzleId, setExpandedPuzzleId] = useState<string | null>(null);

  // Timeline Booklet & Replay modal shared context
  const [showBooklet, setShowBooklet] = useState(false);
  const [showReplay, setShowReplay] = useState(false);
  const [planPuzzlesMap, setPlanPuzzlesMap] = useState<Map<string, Puzzle>>(
    new Map(),
  );
  const [planSnapshotsMap, setPlanSnapshotsMap] = useState<
    Map<string, DailyThoughtSnapshot>
  >(new Map());
  const [bookTitlesMap, setBookTitlesMap] = useState<Map<string, string>>(
    new Map(),
  );

  const computedGrid = useMemo(
    () => computePlanGrid(totalDays, customCols),
    [totalDays, customCols],
  );

  const reconcilePlanTiles = useCallback(async (planId: string) => {
    const today = formatDateKey();
    const planTiles = await db.dominoTiles
      .where('planId')
      .equals(planId)
      .sortBy('tileIndex');

    const now = Date.now();
    const updates: Array<{ id: string; status: DominoTile['status'] }> = [];
    for (const t of planTiles) {
      if (
        t.dateKey < today &&
        (t.status === 'locked' || t.status === 'draft')
      ) {
        updates.push({ id: t.id, status: 'missed' });
        t.status = 'missed';
        t.updatedAt = now;
      } else if (t.dateKey === today && t.status === 'locked') {
        updates.push({ id: t.id, status: 'draft' });
        t.status = 'draft';
        t.updatedAt = now;
      }
    }
    if (updates.length > 0) {
      await db.transaction('rw', db.dominoTiles, async () => {
        for (const u of updates) {
          await db.dominoTiles.update(u.id, { status: u.status, updatedAt: now });
        }
      });
    }
    return planTiles;
  }, []);

  const loadPlans = useCallback(
    async (preferredPlanId?: string | null) => {
      const allPlans = await db.readingPlans
        .orderBy('updatedAt')
        .reverse()
        .toArray();
      const nonDeleted = allPlans.filter((p) => !p.deletedAt);
      setPlans(nonDeleted);

      const unarchived = nonDeleted.filter((p) => !p.archivedAt);
      const pool = unarchived.length > 0 ? unarchived : nonDeleted;

      let target: ReadingPlan | null = null;
      if (preferredPlanId) {
        target = nonDeleted.find((p) => p.id === preferredPlanId) ?? null;
      }
      if (!target) {
        target =
          pool.find((p) => p.status === 'active') ?? pool[0] ?? null;
      }
      setActivePlan(target);

      if (target) {
        const planTiles = await reconcilePlanTiles(target.id);
        setTiles(planTiles);
      } else {
        setTiles([]);
      }
    },
    [reconcilePlanTiles],
  );

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const activePlansList = useMemo(
    () => plans.filter((p) => !p.archivedAt),
    [plans],
  );
  const archivedPlansList = useMemo(
    () => plans.filter((p) => Boolean(p.archivedAt)),
    [plans],
  );

  async function handleSelectPlan(plan: ReadingPlan) {
    setActivePlan(plan);
    setConfirmDeletePlan(false);
    const planTiles = await reconcilePlanTiles(plan.id);
    setTiles(planTiles);
  }

  async function handleCoverUpload(
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'create' | 'edit',
  ) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const cols = target === 'edit' && activePlan ? activePlan.gridCols : computedGrid.cols;
      const rows = target === 'edit' && activePlan ? activePlan.gridRows : computedGrid.rows;
      const dataUrl = await compressAndCropPlanImage(file, cols, rows);
      if (target === 'edit') {
        setEditCoverImage(dataUrl);
      } else {
        setCoverImageDataUrl(dataUrl);
      }
      showToast(`拼图大图已按 ${rows}×${cols} 网格比例裁切压缩`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '图片处理失败');
    } finally {
      e.target.value = '';
    }
  }

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await createReadingPlanWithTiles({
        title,
        totalDays: computedGrid.totalDays,
        gridRows: computedGrid.rows,
        gridCols: computedGrid.cols,
        dailyWordThreshold: dailyThreshold,
        makeupWordThreshold: makeupThreshold,
        allowRestDays,
        coverImageDataUrl,
      });
      setShowCreate(false);
      setCoverImageDataUrl(undefined);
      setCustomCols(undefined);
      await loadPlans(created.id);
      showToast('多米诺阅读计划已创建');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建计划失败');
    }
  }

  function openEditModal(plan: ReadingPlan) {
    setEditTitle(plan.title);
    setEditDailyThreshold(plan.dailyWordThreshold);
    setEditMakeupThreshold(plan.makeupWordThreshold);
    setEditAllowRestDays(plan.allowRestDays ?? true);
    setEditCoverImage(plan.coverImageDataUrl);
    setConfirmDeletePlan(false);
    setShowEditPlan(true);
  }

  async function handleSavePlanEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!activePlan) return;
    try {
      await updateReadingPlan(activePlan.id, {
        title: editTitle,
        dailyWordThreshold: editDailyThreshold,
        makeupWordThreshold: editMakeupThreshold,
        allowRestDays: editAllowRestDays,
        coverImageDataUrl: editCoverImage,
      });
      setShowEditPlan(false);
      await loadPlans(activePlan.id);
      showToast('计划设置已更新');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存计划失败');
    }
  }

  async function handleToggleArchivePlan(plan: ReadingPlan) {
    const nextArchive = !plan.archivedAt;
    await archiveReadingPlan(plan.id, nextArchive);
    await loadPlans(nextArchive ? null : plan.id);
    showToast(nextArchive ? '已归档该计划，可在「已归档」查看' : '已取消归档并恢复显示');
  }

  async function handleSoftDeletePlan(plan: ReadingPlan) {
    await softDeleteReadingPlan(plan.id);
    setShowEditPlan(false);
    setConfirmDeletePlan(false);
    await loadPlans(null);
    showToast('计划已移到回收站，随时可以在设置里恢复');
  }

  async function openTileDetail(tile: DominoTile) {
    setSelectedTile(tile);
    setExpandedPuzzleId(null);

    const [linkedById, sameDayPuzzles, snapshot, allBooks] = await Promise.all([
      tile.puzzleIds?.length
        ? db.puzzles
            .where('id')
            .anyOf(tile.puzzleIds)
            .filter((p) => !p.deletedAt)
            .toArray()
        : Promise.resolve([] as Puzzle[]),
      db.puzzles
        .where('dateKey')
        .equals(tile.dateKey)
        .filter((p) => !p.deletedAt)
        .toArray(),
      db.dailyThoughtSnapshots
        .where('dateKey')
        .equals(tile.dateKey)
        .filter((s) => !s.deletedAt)
        .first(),
      db.books.filter((b) => !b.deletedAt).toArray(),
    ]);

    const puzzleMap = new Map<string, Puzzle>();
    for (const p of linkedById) puzzleMap.set(p.id, p);
    for (const p of sameDayPuzzles) puzzleMap.set(p.id, p);
    const mergedPuzzles = Array.from(puzzleMap.values()).sort(
      (a, b) => b.createdAt - a.createdAt,
    );

    const bookMap = new Map<string, string>();
    for (const b of allBooks) bookMap.set(b.id, b.title);

    const bookTitles = Array.from(
      new Set([
        ...(snapshot?.bookIds ?? [])
          .map((id) => bookMap.get(id))
          .filter((t): t is string => Boolean(t)),
        ...mergedPuzzles.map((p) => p.bookTitle),
      ]),
    );

    setTilePuzzles(mergedPuzzles);
    setTileSnapshot(snapshot ?? null);
    setTileBookTitles(bookTitles);
  }

  async function handleFlipTile(tile: DominoTile) {
    if (soundEnabled) playDominoClack(tile.tileIndex);
    const nextFlipped = !(tile.isFlipped || tile.isToppled);
    await db.dominoTiles.update(tile.id, {
      isFlipped: nextFlipped,
      isToppled: nextFlipped ? tile.isToppled : false,
      updatedAt: Date.now(),
    });
    if (activePlan) await handleSelectPlan(activePlan);
    setSelectedTile((prev) =>
      prev && prev.id === tile.id
        ? {
            ...prev,
            isFlipped: nextFlipped,
            isToppled: nextFlipped ? prev.isToppled : false,
          }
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

  const makeupBusyRef = useRef(false);
  const topplePlanIdRef = useRef<string | null>(null);

  async function handleMakeupTile(tile: DominoTile) {
    if (!activePlan || makeupBusyRef.current) return;
    makeupBusyRef.current = true;
    const planId = activePlan.id;
    try {
      const outcome = await db.transaction(
        'rw',
        db.readingPlans,
        db.dominoTiles,
        async () => {
          const freshPlan = await db.readingPlans.get(planId);
          const freshTile = await db.dominoTiles.get(tile.id);
          if (!freshPlan || !freshTile || freshTile.status !== 'missed') {
            return { ok: false as const, reason: 'already_lit' as const };
          }
          const threshold = freshPlan.makeupWordThreshold || 2500;
          const pool = freshPlan.makeupWordPool || 0;
          if (pool < threshold) {
            return { ok: false as const, reason: 'insufficient' as const, lacking: threshold - pool };
          }
          const now = Date.now();
          await db.readingPlans.update(planId, {
            makeupWordPool: pool - threshold,
            updatedAt: now,
          });
          await db.dominoTiles.update(tile.id, {
            status: 'lit',
            isFlipped: true,
            updatedAt: now,
          });
          return { ok: true as const, threshold };
        },
      );

      if (!outcome.ok) {
        if (outcome.reason === 'insufficient') {
          showToast(`补签字数池还差 ${outcome.lacking} 字`);
        }
        return;
      }

      if (soundEnabled) playDominoClack(tile.tileIndex);
      setSelectedTile(null);
      await loadPlans(planId);
      showToast(`消耗 ${outcome.threshold} 字完成补签点亮`);
    } finally {
      makeupBusyRef.current = false;
    }
  }

  async function loadPlanContextMaps(planTiles: DominoTile[]) {
    const ids = Array.from(
      new Set(planTiles.flatMap((t) => t.puzzleIds ?? [])),
    );
    const dateKeys = Array.from(new Set(planTiles.map((t) => t.dateKey)));

    const [pList, sList, allBooks] = await Promise.all([
      ids.length > 0
        ? db.puzzles
            .where('id')
            .anyOf(ids)
            .filter((p) => !p.deletedAt)
            .toArray()
        : Promise.resolve([]),
      dateKeys.length > 0
        ? db.dailyThoughtSnapshots
            .where('dateKey')
            .anyOf(dateKeys)
            .filter((s) => !s.deletedAt)
            .toArray()
        : Promise.resolve([]),
      db.books.filter((b) => !b.deletedAt).toArray(),
    ]);

    const pMap = new Map<string, Puzzle>();
    for (const p of pList) pMap.set(p.id, p);

    const sMap = new Map<string, DailyThoughtSnapshot>();
    for (const s of sList) sMap.set(s.dateKey, s);

    const bMap = new Map<string, string>();
    for (const b of allBooks) bMap.set(b.id, b.title);

    setPlanPuzzlesMap(pMap);
    setPlanSnapshotsMap(sMap);
    setBookTitlesMap(bMap);
    return { pMap, sMap, bMap };
  }

  async function openBookletModal() {
    await loadPlanContextMaps(tiles);
    setShowBooklet(true);
  }

  async function openReplayModal() {
    await loadPlanContextMaps(tiles);
    setShowReplay(true);
  }

  async function handleToppleRitual() {
    if (!activePlan || tiles.length === 0 || toppling) return;
    setToppling(true);

    if (stageMode === '3d' && !lowPowerMode) {
      // Launch uninterrupted 3-stage Three.js cinematic camera + physical gravity cascade!
      topplePlanIdRef.current = activePlan.id;
      setHasToppled3D(true);
      setToppleTrigger((n) => n + 1);
      return;
    }

    if (soundEnabled) {
      tiles.forEach((_, idx) => {
        window.setTimeout(() => playDominoClack(idx), Math.min(idx * 45, 2200));
      });
    }

    const isFullCompletion = completedCount === tiles.length;
    const allFlippedInPreview = tiles.every((t) => t.isFlipped || t.isToppled);
    const nextPreviewFlipped = isFullCompletion ? true : !allFlippedInPreview;

    await db.transaction('rw', db.readingPlans, db.dominoTiles, async () => {
      for (const t of tiles) {
        await db.dominoTiles.update(t.id, {
          isToppled: isFullCompletion ? true : false,
          isFlipped: nextPreviewFlipped,
          updatedAt: Date.now(),
        });
      }
      if (isFullCompletion) {
        await db.readingPlans.update(activePlan.id, {
          status: 'completed',
          completedAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
    });

    await loadPlans(activePlan.id);
    window.setTimeout(() => {
      setToppling(false);
      showToast(
        isFullCompletion
          ? '多米诺级联推倒完成！为你开启胶片时间轴回放'
          : '已触发骨牌级联预览',
      );
      if (isFullCompletion) {
        void openReplayModal();
      }
    }, Math.min(tiles.length * 45, 2200) + 320);
  }

  async function handle3DToppleComplete() {
    setToppling(false);
    if (!activePlan || tiles.length === 0) return;
    if (topplePlanIdRef.current && topplePlanIdRef.current !== activePlan.id) return;
    const isFullCompletion = tiles.length > 0 && completedCount === tiles.length;
    if (isFullCompletion) {
      await db.transaction('rw', db.readingPlans, db.dominoTiles, async () => {
        for (const t of tiles) {
          await db.dominoTiles.update(t.id, {
            isToppled: true,
            isFlipped: true,
            updatedAt: Date.now(),
          });
        }
        await db.readingPlans.update(activePlan.id, {
          status: 'completed',
          completedAt: Date.now(),
          updatedAt: Date.now(),
        });
      });
      await loadPlans(activePlan.id);
      showToast('多米诺 3D 推倒仪式完成！已为你开启胶片时间轴回放');
      void openReplayModal();
    } else {
      showToast('3D 推倒运镜预览完成，可点击「扶起复原」继续阅读');
    }
  }

  function handle3DResetStandUp() {
    setHasToppled3D(false);
    setResetTrigger((n) => n + 1);
  }

  const completedCount = tiles.filter(
    (t) => t.status === 'lit' || t.status === 'sealed' || t.status === 'rest',
  ).length;
  const allCompleted = tiles.length > 0 && completedCount === tiles.length;
  const completionPct =
    tiles.length > 0 ? Math.round((completedCount / tiles.length) * 100) : 0;
  const totalPlanWords = tiles.reduce((acc, t) => acc + (t.readingWords ?? 0), 0);
  const totalPlanPuzzles = new Set(tiles.flatMap((t) => t.puzzleIds ?? [])).size;

  const displayedPlans = showArchived ? archivedPlansList : activePlansList;

  return (
    <section className="relative w-full h-dvh overflow-hidden">
      {/* Main Full-Viewport Frameless 3D Domino Exhibition Stage (Mirrors 3D Bookshelf) */}
      {!activePlan ? (
        <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-4">
          <div className="space-y-1.5">
            <span
              className="text-[10px] font-mono uppercase tracking-[0.2em]"
              style={{ color: 'var(--text-muted)' }}
            >
              DOMINO EXHIBITION
            </span>
            <p className="text-lg font-semibold tracking-tight">
              尚未创建多米诺阅读计划
            </p>
            <p className="text-xs max-w-xs mx-auto" style={{ color: 'var(--text-muted)' }}>
              设定一个 7 天、21 天、30 天或自定义天数的立体骨牌计划，可上传一张目标大图作为推倒全貌。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="btn-primary px-5 py-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>创建第一个多米诺计划</span>
          </button>
        </div>
      ) : isMobileViewport && !mobileForce3D ? (
        <MobileDominoGallery
          plan={activePlan}
          tiles={tiles}
          darkMode={darkMode}
          soundEnabled={soundEnabled}
          completedCount={completedCount}
          completionPct={completionPct}
          totalPlanWords={totalPlanWords}
          totalPlanPuzzles={totalPlanPuzzles}
          allCompleted={allCompleted}
          onToggleSound={() => setSoundEnabled((v) => !v)}
          onOpenPlansDrawer={() => setShowPlansDrawer(true)}
          onSwitchTo3D={() => {
            setStageMode('3d');
            setMobileForce3D(true);
          }}
          onOpenReplay={() => void openReplayModal()}
          onOpenBooklet={() => void openBookletModal()}
          onEditPlan={() => openEditModal(activePlan)}
          onCreatePlan={() => setShowCreate(true)}
          onSelectTile={(t) => void openTileDetail(t)}
          onToppleRitual={() => {
            setStageMode('3d');
            setMobileForce3D(true);
            window.setTimeout(() => {
              void handleToppleRitual();
            }, 320);
          }}
        />
      ) : stageMode === '3d' && !lowPowerMode ? (
        <Suspense
          fallback={
            <div className="w-full h-dvh flex items-center justify-center">
              <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-full panel-subtle text-xs font-medium opacity-75">
                <span
                  className="w-2 h-2 rounded-full animate-pulse"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
                <span>正在布置 3D 多米诺展台…</span>
              </div>
            </div>
          }
        >
          <Domino3DStage
            plan={activePlan}
            tiles={tiles}
            darkMode={darkMode}
            soundEnabled={soundEnabled}
            toppleTrigger={toppleTrigger}
            resetTrigger={resetTrigger}
            cameraPresetRequest={cameraPresetReq}
            onCameraModeChange={setCameraMode3D}
            onHoverInfoChange={setHoverInfo3D}
            onSelectTile={(t) => void openTileDetail(t)}
            onToppleComplete={() => void handle3DToppleComplete()}
            onWebGLUnavailable={() => {
              setToppling(false);
              setStageMode('2d');
              showToast('当前设备 WebGL 受限，已自动切换至 2D 骨牌墙');
            }}
          />
        </Suspense>
      ) : (
        /* Full-Viewport Scrollable 2D Ceramic Wall Fallback */
        <div className="w-full h-dvh overflow-y-auto px-4 sm:px-8 lg:px-12 pt-8 sm:pt-12 pb-52">
          <div className="max-w-5xl mx-auto">
            <div
              className="domino-grid gap-2.5 sm:gap-3.5"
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
                  dailyWordThreshold={activePlan.dailyWordThreshold}
                  coverImageDataUrl={activePlan.coverImageDataUrl}
                  cascadeDelayMs={toppling ? Math.min(tile.tileIndex * 42, 2100) : 0}
                  isToppling={toppling}
                  onClick={(t) => void openTileDetail(t)}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Back-to-Gallery pill when viewing 3D sandbox on phone */}
      {activePlan && isMobileViewport && mobileForce3D && (
        <div
          className="fixed left-4 z-30"
          style={{ top: 'max(var(--safe-top), 14px)' }}
        >
          <button
            type="button"
            onClick={() => {
              playDominoClack(1);
              setMobileForce3D(false);
            }}
            className="px-3.5 py-2 rounded-full border backdrop-blur-xl text-xs font-medium inline-flex items-center gap-1.5 shadow-md active:scale-95 transition"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 88%, transparent)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            <Grid2x2 className="w-3.5 h-3.5" />
            <span>返回骨牌殿堂</span>
          </button>
        </div>
      )}

      {/* Single Unified Bottom-Centered Console above Dynamic Island Dock */}
      {activePlan && (!isMobileViewport || mobileForce3D) && (
        <div
          className="pointer-events-none fixed inset-x-0 z-20 flex flex-col items-center gap-2 px-3 sm:px-4"
          style={{ bottom: 'var(--dock-clearance)' }}
        >
          {/* Subtle Hover Whisper Pill (3D Stage) */}
          {stageMode === '3d' && hoverInfo3D && (
            <div
              className="px-3 py-1 rounded-full text-[11px] font-mono tabular-nums backdrop-blur-xl border"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 84%, transparent)',
                borderColor: 'var(--border-strong)',
              }}
            >
              {hoverInfo3D}
            </div>
          )}

          {/* ONE Single Fused Frosted Capsule */}
          <div
            className="pointer-events-auto flex items-center gap-1 p-1.5 rounded-full border backdrop-blur-2xl max-w-full overflow-x-auto no-scrollbar"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 84%, transparent)',
              borderColor: 'var(--border-strong)',
              boxShadow: '0 10px 30px -10px rgba(24, 24, 27, 0.16)',
            }}
          >
            {/* Plan Switcher Pill */}
            <button
              type="button"
              onClick={() => {
                playDominoClack(1);
                setShowPlansDrawer(true);
              }}
              className="flex items-center gap-2 pl-1 pr-2 py-0.5 rounded-full hover:bg-[var(--surface-2)] transition shrink-0"
              title="切换、归档或管理多米诺计划"
            >
              <div className="relative w-7 h-7 shrink-0 flex items-center justify-center">
                <svg className="w-7 h-7 -rotate-90" viewBox="0 0 36 36">
                  <circle
                    cx="18"
                    cy="18"
                    r="14"
                    fill="none"
                    stroke="var(--surface-2)"
                    strokeWidth="3.2"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r="14"
                    fill="none"
                    stroke={allCompleted ? 'var(--tint-matcha)' : 'var(--tint-sky)'}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeDasharray={87.96}
                    strokeDashoffset={87.96 * (1 - completionPct / 100)}
                  />
                </svg>
                <span className="absolute text-[8px] font-mono font-semibold tabular-nums">
                  {completionPct}%
                </span>
              </div>
              <div className="text-left max-w-[104px] sm:max-w-[140px]">
                <div className="text-[11px] font-semibold tracking-tight truncate flex items-center gap-0.5">
                  <span className="truncate">{activePlan.title}</span>
                  <ChevronDown className="w-3 h-3 shrink-0 opacity-55" />
                </div>
                <div
                  className="text-[9px] font-mono tabular-nums truncate"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {completedCount}/{tiles.length}天 · {totalPlanWords}字 · {totalPlanPuzzles}拼
                </div>
              </div>
            </button>

            {activePlan.makeupWordThreshold > 0 && (
              <span
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[10px] shrink-0 border"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-2)' }}
                title={`补签池 ${activePlan.makeupWordPool} / ${activePlan.makeupWordThreshold} 字：每日阅读自动蓄满，可兑换补签`}
              >
                <span style={{ color: 'var(--text-muted)' }}>补签池</span>
                <span
                  className="relative w-10 h-1.5 rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--border-strong)' }}
                >
                  <span
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (activePlan.makeupWordPool / activePlan.makeupWordThreshold) * 100,
                        ),
                      )}%`,
                      backgroundColor: 'var(--tint-butter-ink)',
                    }}
                  />
                </span>
                <span className="font-mono tabular-nums">
                  {activePlan.makeupWordPool}/{activePlan.makeupWordThreshold}
                </span>
              </span>
            )}

            <span
              className="w-[1px] h-5 shrink-0 mx-0.5"
              style={{ backgroundColor: 'var(--border-strong)' }}
            />

            {/* Camera Angle Presets (45° / Overhead) when in 3D mode */}
            {stageMode === '3d' && (
              <>
                <div
                  className="inline-flex p-0.5 rounded-full shrink-0"
                  style={{ backgroundColor: 'var(--surface-2)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      playDominoClack(1);
                      setCameraPresetReq((prev) => ({
                        mode: 'iso',
                        seq: (prev?.seq ?? 0) + 1,
                      }));
                    }}
                    className="px-2 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition"
                    style={
                      cameraMode3D === 'iso'
                        ? { backgroundColor: 'var(--text)', color: 'var(--surface)' }
                        : { color: 'var(--text-muted)' }
                    }
                    title="45° 建筑视角"
                  >
                    <Compass className="w-3 h-3" />
                    <span>45°</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playDominoClack(3);
                      setCameraPresetReq((prev) => ({
                        mode: 'overhead',
                        seq: (prev?.seq ?? 0) + 1,
                      }));
                    }}
                    className="px-2 py-1 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition"
                    style={
                      cameraMode3D === 'overhead'
                        ? { backgroundColor: 'var(--text)', color: 'var(--surface)' }
                        : { color: 'var(--text-muted)' }
                    }
                    title="垂直俯拍全貌"
                  >
                    <Eye className="w-3 h-3" />
                    <span>俯拍</span>
                  </button>
                </div>

                <span
                  className="w-[1px] h-5 shrink-0 mx-0.5"
                  style={{ backgroundColor: 'var(--border-strong)' }}
                />
              </>
            )}

            {/* Compact Icon Utilities */}
            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
              title={soundEnabled ? '关闭骨牌音效' : '开启骨牌音效'}
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 opacity-60" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                playDominoClack(2);
                setStageMode((m) => (m === '3d' ? '2d' : '3d'));
              }}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
              title={stageMode === '3d' ? '切换为 2D 卡片墙' : '切换为 3D 立体骨牌台'}
            >
              {stageMode === '3d' ? (
                <Grid2x2 className="w-3.5 h-3.5" />
              ) : (
                <Box className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void openReplayModal()}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
              title="时间轴胶片回放"
            >
              <Film className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void openBookletModal()}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
              title="阅读知识册与结业海报"
            >
              <BookOpen className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => openEditModal(activePlan)}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
              title="编辑当前计划"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="w-8 h-8 rounded-full hover:bg-[var(--surface-2)] inline-flex items-center justify-center transition active:scale-95 shrink-0"
              title="新建多米诺计划"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <span
              className="w-[1px] h-5 shrink-0 mx-0.5"
              style={{ backgroundColor: 'var(--border-strong)' }}
            />

            {/* Stand-Up Reset (when toppled) + Primary Topple CTA */}
            {stageMode === '3d' && hasToppled3D && !toppling && (
              <button
                type="button"
                onClick={handle3DResetStandUp}
                className="h-8 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap inline-flex items-center gap-1 transition shrink-0"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--text)',
                }}
                title="弹性扶起复原"
              >
                <RotateCcw className="w-3 h-3" />
                <span>扶起</span>
              </button>
            )}

            <button
              type="button"
              disabled={toppling}
              onClick={() => void handleToppleRitual()}
              className="btn-primary group pl-3 pr-1.5 py-1 rounded-full text-xs font-medium whitespace-nowrap inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
            >
              <span>
                {toppling
                  ? '推倒中…'
                  : allCompleted
                    ? '一键推倒'
                    : stageMode === '3d'
                      ? '推倒运镜'
                      : '级联翻牌'}
              </span>
              <span
                className="w-6 h-6 rounded-full flex items-center justify-center transition-transform duration-300 group-hover:translate-x-0.5"
                style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}
              >
                <Play className="w-3 h-3 fill-current" />
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Frosted Glass Plans Switcher & Archive Drawer (Mirrors Bookshelf Catalog Drawer) */}
      {showPlansDrawer && (
        <div
          className="modal-backdrop-in fixed inset-0 z-50 bg-black/25 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-6"
          onClick={() => setShowPlansDrawer(false)}
        >
          <div
            className="modal-sheet-in panel w-full sm:max-w-lg max-h-[82dvh] rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden backdrop-blur-2xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div>
                <h3 className="text-sm font-semibold tracking-tight">多米诺阅读计划</h3>
                <p className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  进行中 {activePlansList.length} · 已归档 {archivedPlansList.length}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {archivedPlansList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((v) => !v)}
                    className="btn-ghost px-2.5 py-1.5 rounded-full text-[11px] inline-flex items-center gap-1"
                  >
                    <Archive className="w-3 h-3" />
                    <span>{showArchived ? '看进行中' : `已归档(${archivedPlansList.length})`}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowPlansDrawer(false);
                    setShowCreate(true);
                  }}
                  className="btn-primary px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>新建</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPlansDrawer(false)}
                  className="btn-ghost w-8 h-8 rounded-full inline-flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {displayedPlans.length === 0 ? (
                <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {showArchived ? '暂无已归档计划' : '暂无进行中的计划'}
                </div>
              ) : (
                displayedPlans.map((p) => {
                  const isCurrent = activePlan?.id === p.id;
                  return (
                    <div
                      key={p.id}
                      className="panel-subtle rounded-2xl p-3.5 flex items-center justify-between gap-3"
                      style={{
                        borderColor: isCurrent ? 'var(--text)' : 'var(--border)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void handleSelectPlan(p);
                          setHasToppled3D(false);
                          setShowPlansDrawer(false);
                        }}
                        className="flex-1 min-w-0 text-left space-y-0.5"
                      >
                        <div className="text-xs font-semibold flex items-center gap-1.5 truncate">
                          <span className="truncate">{p.title}</span>
                          {p.status === 'completed' && (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--sage)' }} />
                          )}
                        </div>
                        <div
                          className="text-[11px] font-mono tabular-nums"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {p.totalTiles} 天 ({p.gridRows}×{p.gridCols}) · 日目标 {p.dailyWordThreshold} 字 · 补签池 {p.makeupWordPool}/{p.makeupWordThreshold}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setShowPlansDrawer(false);
                            void handleSelectPlan(p).then(() => openEditModal(p));
                          }}
                          className="btn-ghost p-1.5 rounded-full"
                          title="编辑"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleArchivePlan(p)}
                          className="btn-ghost p-1.5 rounded-full"
                          title={p.archivedAt ? '取消归档' : '归档'}
                        >
                          {p.archivedAt ? (
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          ) : (
                            <Archive className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Plan Modal */}
      {showCreate && (
        <div
          className="modal-backdrop-in fixed inset-0 z-[55] bg-black/35 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowCreate(false)}
        >
          <form
            onSubmit={handleCreatePlan}
            onClick={(e) => e.stopPropagation()}
            className="modal-sheet-in panel w-full sm:max-w-md rounded-t-[28px] sm:rounded-[28px] p-5 sm:p-6 space-y-4 max-h-[88dvh] overflow-y-auto"
            style={{ paddingBottom: 'max(var(--safe-bottom), 20px)' }}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-editorial text-base font-semibold">新建阅读打卡计划</h3>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  选个轻松的天数，每天读一点就能点亮一块骨牌
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="关闭新建计划"
                className="btn-ghost p-1.5 rounded-full"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                1. 选一个打卡节奏
              </label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_GRIDS.map((g) => {
                  const active = totalDays === g.days && customCols === undefined;
                  return (
                    <button
                      key={g.days}
                      type="button"
                      onClick={() => {
                        setTotalDays(g.days);
                        setCustomCols(undefined);
                        setTitle(`${g.days} 天阅读打卡`);
                      }}
                      className="px-3 py-1.5 rounded-full text-xs border transition active:scale-95"
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--brand)',
                              borderColor: 'var(--brand)',
                              color: 'var(--brand-ink)',
                              fontWeight: 600,
                            }
                          : {
                              backgroundColor: 'var(--surface-2)',
                              borderColor: 'var(--border)',
                            }
                      }
                    >
                      {g.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                2. 给计划起个名字
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-field w-full px-3.5 py-2.5 rounded-xl text-xs"
                required
              />
            </div>

            {/* Progressive disclosure: hide advanced grid/threshold/cover knobs behind a 1-tap toggle */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowAdvancedCreate((v) => !v)}
                className="text-xs font-medium inline-flex items-center gap-1 transition hover:opacity-80"
                style={{ color: 'var(--text-muted)' }}
              >
                {showAdvancedCreate ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
                <span>
                  {showAdvancedCreate
                    ? '收起更多自定义'
                    : `更多自定义（每日 ${dailyThreshold} 字 · 拼图大图）`}
                </span>
              </button>
            </div>

            {showAdvancedCreate && (
              <div
                className="space-y-3.5 pt-2 border-t pop-reward"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      自定义天数 (3–365)
                    </label>
                    <input
                      type="number"
                      min={3}
                      max={365}
                      value={totalDays}
                      onChange={(e) => setTotalDays(Number(e.target.value) || 7)}
                      className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      每行列数（自动 {computedGrid.rows}×{computedGrid.cols}）
                    </label>
                    <select
                      value={customCols ?? ''}
                      onChange={(e) =>
                        setCustomCols(e.target.value ? Number(e.target.value) : undefined)
                      }
                      className="input-field w-full px-3 py-2 rounded-xl text-xs"
                    >
                      <option value="">自动（{computedGrid.rows} 行 × {computedGrid.cols} 列）</option>
                      {[4, 5, 6, 7].map((c) => (
                        <option key={c} value={c}>
                          {c} 列（{Math.ceil(computedGrid.totalDays / c)} 行 × {c} 列）
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      每日字数门槛
                    </label>
                    <input
                      type="number"
                      min={100}
                      step={100}
                      value={dailyThreshold}
                      onChange={(e) => {
                        const val = Number(e.target.value) || DEFAULT_DAILY_GOAL;
                        setDailyThreshold(val);
                      }}
                      className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      补签门槛（字）
                    </label>
                    <input
                      type="number"
                      min={300}
                      step={100}
                      value={makeupThreshold}
                      onChange={(e) => setMakeupThreshold(Number(e.target.value) || 3000)}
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
                      onChange={(e) => void handleCoverUpload(e, 'create')}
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
              </div>
            )}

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
                className="btn-brand px-5 py-2 rounded-xl text-xs font-semibold"
              >
                创建计划
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Plan Modal */}
      {showEditPlan && activePlan && (
        <div
          className="modal-backdrop-in fixed inset-0 z-[55] bg-black/35 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowEditPlan(false)}
        >
          <form
            onSubmit={handleSavePlanEdit}
            onClick={(e) => e.stopPropagation()}
            className="modal-sheet-in panel w-full sm:max-w-md rounded-t-[28px] sm:rounded-[28px] p-5 sm:p-6 space-y-4 max-h-[88dvh] overflow-y-auto"
            style={{ paddingBottom: 'max(var(--safe-bottom), 20px)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">编辑计划设置</h3>
              <button
                type="button"
                onClick={() => setShowEditPlan(false)}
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
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="input-field w-full px-3 py-2 rounded-xl text-xs"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  每日字数门槛
                </label>
                <input
                  type="number"
                  min={100}
                  step={100}
                  value={editDailyThreshold}
                  onChange={(e) => setEditDailyThreshold(Number(e.target.value) || DEFAULT_DAILY_GOAL)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  补签字数门槛
                </label>
                <input
                  type="number"
                  min={300}
                  step={100}
                  value={editMakeupThreshold}
                  onChange={(e) => setEditMakeupThreshold(Number(e.target.value) || 3000)}
                  className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={editAllowRestDays}
                onChange={(e) => setEditAllowRestDays(e.target.checked)}
              />
              <span>允许标记“无负罪感休息日”</span>
            </label>

            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <label className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1.5 cursor-pointer">
                  <ImagePlus className="w-3.5 h-3.5" />
                  <span>{editCoverImage ? '更换拼图大图' : '上传拼图大图'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handleCoverUpload(e, 'edit')}
                    className="hidden"
                  />
                </label>
                {editCoverImage && (
                  <button
                    type="button"
                    onClick={() => setEditCoverImage(undefined)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
                  >
                    清除大图
                  </button>
                )}
              </div>
              {editCoverImage && (
                <img
                  src={editCoverImage}
                  alt="计划拼图预览"
                  className="w-full max-h-32 object-cover rounded-xl border"
                  style={{ borderColor: 'var(--border)' }}
                />
              )}
            </div>

            {/* Danger zone: Archive & Soft Delete */}
            <div
              className="pt-3 border-t flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              {!confirmDeletePlan ? (
                <button
                  type="button"
                  onClick={() => setConfirmDeletePlan(true)}
                  className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                  style={{ color: 'var(--tint-coral-ink)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除计划</span>
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleSoftDeletePlan(activePlan)}
                    className="px-3 py-1.5 rounded-xl text-xs font-medium text-white"
                    style={{ backgroundColor: 'var(--semantic-danger)' }}
                  >
                    确认移入回收站（含 {activePlan.totalTiles} 天记录）
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeletePlan(false)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
                  >
                    取消
                  </button>
                </div>
              )}

              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={() => setShowEditPlan(false)}
                  className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
                >
                  保存修改
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Enhanced Tile Detail Modal */}
      {selectedTile && activePlan && (() => {
        const displayWords = Math.max(
          selectedTile.readingWords ?? 0,
          tileSnapshot?.readingWords ?? 0,
        );
        const displaySeconds = Math.max(
          selectedTile.readingSeconds ?? 0,
          tileSnapshot?.readingSeconds ?? 0,
        );
        const displayTimestamp =
          selectedTile.updatedAt || tileSnapshot?.updatedAt || selectedTile.createdAt;

        return (
          <div
            className="modal-backdrop-in fixed inset-0 z-[55] bg-black/35 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
            onClick={() => setSelectedTile(null)}
          >
            <div
              className="modal-sheet-in panel w-full sm:max-w-md rounded-t-[28px] sm:rounded-[28px] p-5 sm:p-6 space-y-4 max-h-[86dvh] overflow-y-auto"
              style={{ paddingBottom: 'max(var(--safe-bottom), 20px)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">
                    第 {selectedTile.tileIndex + 1} 天 · {selectedTile.dateKey}
                  </h3>
                  <div
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span>已读 {displayWords} 字</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatDurationMinutes(displaySeconds)}
                    </span>
                    <span>{tilePuzzles.length} 块拼图</span>
                  </div>
                  {displayTimestamp > 0 && (
                    <div
                      className="text-[10px] font-mono tabular-nums"
                      style={{ color: 'var(--text-muted)', opacity: 0.8 }}
                    >
                      点亮/更新于 {formatDateTime(displayTimestamp)}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTile(null)}
                  className="btn-ghost p-1.5 rounded-lg shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Books read on this day */}
              {tileBookTitles.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    当日阅读书目
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {tileBookTitles.map((bt) => (
                      <span
                        key={bt}
                        className="text-[11px] px-2.5 py-1 rounded-full border inline-flex items-center gap-1"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          borderColor: 'var(--border)',
                        }}
                      >
                        <BookOpen className="w-3 h-3" style={{ color: 'var(--tint-matcha)' }} />
                        <span>《{bt}》</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Daily Snapshot Headline/Reflection excerpt if present */}
              {tileSnapshot?.headline && (
                <div className="panel-subtle rounded-xl p-3 space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    当日思考卡片
                  </div>
                  <div className="text-xs font-semibold">{tileSnapshot.headline}</div>
                  {(tileSnapshot.userReflection || tileSnapshot.aiSummary) && (
                    <p
                      className="text-[11px] leading-relaxed line-clamp-3"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {tileSnapshot.userReflection || tileSnapshot.aiSummary}
                    </p>
                  )}
                </div>
              )}

              {/* Linked Puzzles with Click-to-Expand Insight Preview */}
              {tilePuzzles.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    当日凝聚的思考拼图（点击展开洞察）
                  </h4>
                  {tilePuzzles.map((p) => {
                    const isExpanded = expandedPuzzleId === p.id;
                    return (
                      <div
                        key={p.id}
                        className="panel-subtle rounded-xl overflow-hidden transition"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedPuzzleId(isExpanded ? null : p.id)
                          }
                          className="w-full p-3 text-left flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-xs font-semibold">{p.topicTitle}</div>
                            <div
                              className="text-[11px] line-clamp-2"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              《{p.bookTitle}》 · {p.aiSummary}
                            </div>
                          </div>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-60" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-60" />
                          )}
                        </button>

                        {isExpanded && (
                          <div
                            className="px-3 pb-3 pt-2 border-t space-y-2 text-[11px]"
                            style={{ borderColor: 'var(--border)' }}
                          >
                            {p.insights.length > 0 && (
                              <ul className="space-y-1 list-disc pl-4 leading-relaxed">
                                {p.insights.map((ins, idx) => (
                                  <li key={idx}>{ins}</li>
                                ))}
                              </ul>
                            )}
                            {p.userAnchorQuote && (
                              <div
                                className="px-2.5 py-1.5 rounded-lg italic"
                                style={{
                                  backgroundColor: 'var(--surface)',
                                  color: 'var(--text-muted)',
                                }}
                              >
                                “{p.userAnchorQuote}”
                              </div>
                            )}
                            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                              <div className="flex flex-wrap gap-1">
                                {p.tags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="text-[10px] px-2 py-0.5 rounded-full"
                                    style={{
                                      backgroundColor: 'var(--surface)',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    #{tag}
                                  </span>
                                ))}
                              </div>
                              <span
                                className="text-[10px] font-mono tabular-nums"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {formatDateTime(p.createdAt)}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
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
        );
      })()}

      {/* Timeline & Knowledge Booklet Modal */}
      {showBooklet && activePlan && (
        <div
          className="modal-backdrop-in fixed inset-0 z-[55] bg-black/35 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowBooklet(false)}
        >
          <div
            className="modal-sheet-in panel w-full sm:max-w-lg max-h-[86dvh] rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden"
            style={{ paddingBottom: 'var(--safe-bottom)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">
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
                    void import('../../utils/poster').then(({ exportPlanGraduationPoster }) => {
                      exportPlanGraduationPoster({
                        plan: activePlan,
                        tiles,
                        puzzlesById: planPuzzlesMap,
                        snapshotsByDate: planSnapshotsMap,
                      });
                      showToast('已生成计划结业长图海报 PNG');
                    });
                  }}
                  className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
                  title="导出计划结业长图海报 PNG"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>海报</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void import('../../utils/poster').then(({ buildPlanBookletMarkdown }) => {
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
                    });
                  }}
                  className="btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>MD</span>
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
                const snap = planSnapshotsMap.get(t.dateKey);
                const isActive =
                  t.status === 'lit' || t.status === 'sealed' || t.status === 'rest';
                const daySecs = Math.max(
                  t.readingSeconds ?? 0,
                  snap?.readingSeconds ?? 0,
                );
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
                          : `${Math.max(t.readingWords ?? 0, snap?.readingWords ?? 0)} 字${daySecs >= 60 ? ` · ${formatDurationMinutes(daySecs)}` : ''}`}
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

      {/* Domino Filmstrip Timeline Replay Modal */}
      {showReplay && activePlan && (
        <Suspense fallback={null}>
          <DominoReplayModal
            plan={activePlan}
            tiles={tiles}
            puzzlesById={planPuzzlesMap}
            snapshotsByDate={planSnapshotsMap}
            bookTitlesById={bookTitlesMap}
            initialSoundEnabled={soundEnabled}
            onClose={() => setShowReplay(false)}
            onExportPoster={() => {
              void import('../../utils/poster').then(({ exportPlanGraduationPoster }) => {
                exportPlanGraduationPoster({
                  plan: activePlan,
                  tiles,
                  puzzlesById: planPuzzlesMap,
                  snapshotsByDate: planSnapshotsMap,
                });
                showToast('已生成并下载计划结业长图海报 PNG');
              });
            }}
            onExportMarkdown={() => {
              void import('../../utils/poster').then(({ buildPlanBookletMarkdown }) => {
                const md = buildPlanBookletMarkdown(
                  activePlan,
                  tiles,
                  planPuzzlesMap,
                );
                downloadMarkdownFile(`${activePlan.title}-booklet.md`, md);
                showToast('已导出《阅读知识册》Markdown');
              });
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
