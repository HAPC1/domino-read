import { useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Link2,
  Maximize2,
  MessageSquarePlus,
  Minus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Quote,
  RefreshCw,
  RotateCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  BookRecord,
  CanvasCardTone,
  CanvasNodeRecord,
  DominoTile,
  Puzzle,
  ReadingPlan,
  StickerFrameStyle,
} from '../../types/domino';
import { getPuzzleSliceStyle } from '../../utils/puzzle';
import {
  CARD_TONES,
  getPuzzleArtifactStyle,
  isContentMetaNode,
} from './canvasStyles';

export type PortSide = 'top' | 'right' | 'bottom' | 'left';
export type ResizeAxis = 'both' | 'x' | 'y';

interface CanvasNodeCardProps {
  node: CanvasNodeRecord;
  puzzle?: Puzzle;
  book?: BookRecord;
  tile?: DominoTile;
  plan?: ReadingPlan;
  darkMode: boolean;
  lens: 'collage' | 'annotate' | 'thinking';
  editMode: boolean;
  isSelected: boolean;
  isDragging: boolean;
  isDimmed: boolean;
  isLinkSource: boolean;
  isLinkTargetHover: boolean;
  isHighlightedPulse: boolean;
  onSelect: (nodeId: string) => void;
  onStartDrag: (e: React.PointerEvent<HTMLElement>, node: CanvasNodeRecord) => void;
  onStartResize: (
    e: React.PointerEvent<HTMLElement>,
    node: CanvasNodeRecord,
    axis?: ResizeAxis,
  ) => void;
  onStartRotate: (e: React.PointerEvent<HTMLElement>, node: CanvasNodeRecord) => void;
  onStartPortLink: (
    e: React.PointerEvent<HTMLElement>,
    node: CanvasNodeRecord,
    side: PortSide,
  ) => void;
  onTapConnectTarget: (node: CanvasNodeRecord) => void;
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNodeRecord>) => void;
  onUpdatePuzzleInline?: (
    puzzleId: string,
    updates: { topicTitle: string; aiSummary: string; tags: string[] },
  ) => void;
  onDeleteNode: (nodeId: string) => void;
  onOpenPuzzleDetail?: (puzzle: Puzzle) => void;
  onOpenBook?: (bookId: string) => void;
  onContinueChat?: (node: CanvasNodeRecord) => void;
  onHoverChange?: (nodeId: string | null) => void;
}

const TONE_KEYS: Array<Exclude<CanvasCardTone, 'auto'>> = [
  'cream',
  'sage',
  'sky',
  'lilac',
  'butter',
  'coral',
  'ink',
];

const STICKER_FRAMES: Array<{ id: StickerFrameStyle; label: string }> = [
  { id: 'cutout', label: '无框贴纸' },
  { id: 'polaroid', label: '拍立得' },
  { id: 'tape', label: '胶带' },
  { id: 'rounded', label: '圆角' },
];

export function CanvasNodeCard({
  node,
  puzzle,
  book,
  tile,
  plan,
  darkMode,
  lens,
  editMode,
  isSelected,
  isDragging,
  isDimmed,
  isLinkSource,
  isLinkTargetHover,
  isHighlightedPulse,
  onSelect,
  onStartDrag,
  onStartResize,
  onStartRotate,
  onStartPortLink,
  onTapConnectTarget,
  onUpdateNode,
  onUpdatePuzzleInline,
  onDeleteNode,
  onOpenPuzzleDetail,
  onOpenBook,
  onContinueChat,
  onHoverChange,
}: CanvasNodeCardProps) {
  const [inlineEditing, setInlineEditing] = useState(false);
  const [hovered, setHovered] = useState(false);

  const isFrame = node.type === 'frame';
  const isSticker = node.type === 'sticker';
  const isContent = isContentMetaNode(node);

  // Decorative image stickers gracefully vanish in Thinking Lens so only pure knowledge & links remain
  if (lens === 'thinking' && isSticker) {
    return null;
  }

  // Resolve visual tone / surface colors
  let bg = darkMode ? '#1d1d21' : '#ffffff';
  let border = darkMode ? 'rgba(255,255,255,0.12)' : 'rgba(24,24,27,0.1)';
  let ink = darkMode ? '#f4f4f5' : '#18181b';
  let accent = '#548c6a';
  let variant: 'editorial' | 'ceramic' | 'specimen' = 'ceramic';

  if (node.type === 'puzzle' && puzzle && (!node.tone || node.tone === 'auto')) {
    const art = getPuzzleArtifactStyle(puzzle, 0);
    bg = darkMode ? art.bgDark : art.bgLight;
    border = darkMode ? art.borderDark : art.borderLight;
    ink = darkMode ? art.inkDark : art.inkLight;
    accent = art.accent;
    variant = art.variant;
  } else {
    const toneKey: Exclude<CanvasCardTone, 'auto'> =
      node.tone && node.tone !== 'auto'
        ? node.tone
        : node.type === 'quote'
          ? 'cream'
          : node.type === 'ai_chat'
            ? 'sky'
            : node.type === 'domino'
              ? 'sage'
              : node.type === 'book'
                ? 'cream'
                : node.type === 'frame'
                  ? 'lilac'
                  : 'butter';
    const t = CARD_TONES[toneKey];
    bg = darkMode ? t.bgDark : t.bgLight;
    border = darkMode ? t.borderDark : t.borderLight;
    ink = darkMode ? t.inkDark : t.inkLight;
    accent = t.accent;
  }

  const showPortablePorts =
    editMode &&
    isContent &&
    lens !== 'annotate' &&
    (lens === 'thinking' || hovered || isSelected || isLinkSource || isLinkTargetHover);

  const isLocked = Boolean(node.locked);
  const canEditCard = editMode && !isLocked;

  const fontClass =
    node.fontStyle === 'serif' || (node.type === 'puzzle' && variant === 'editorial') || node.type === 'quote'
      ? 'font-serif-reading'
      : node.fontStyle === 'mono'
        ? 'font-mono'
        : '';

  const nodeScale = node.scale ?? 1;
  const baseW = node.width || 268;
  const baseH = node.height;

  const stepScale = (delta: number) => {
    const next = Math.min(1.85, Math.max(0.65, Number((nodeScale + delta).toFixed(2))));
    onUpdateNode(node.id, { scale: next });
  };

  // Stop canvas drag when typing in inputs
  const stopProp = (e: React.SyntheticEvent) => e.stopPropagation();

  // ---------------- 1. SECTION FRAME META-COMPONENT ----------------
  if (isFrame) {
    const frameBaseW = Math.max(180, node.width || 480);
    const frameBaseH = Math.max(120, node.height || 300);
    return (
      <div
        data-canvas-node={node.id}
        onPointerDown={(e) => {
          if (lens === 'annotate' || !editMode) return;
          onSelect(node.id);
          onStartDrag(e, node);
        }}
        className="absolute top-0 left-0 rounded-[28px] border-2 transition-colors select-none"
        style={{
          transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
          width: frameBaseW,
          height: frameBaseH,
          zIndex: isSelected ? 4 : Math.min(3, Math.max(1, node.zIndex || 1)),
          backgroundColor: darkMode
            ? `color-mix(in srgb, ${accent} 10%, transparent)`
            : `color-mix(in srgb, ${accent} 7%, transparent)`,
          borderColor: isSelected
            ? accent
            : darkMode
              ? `color-mix(in srgb, ${accent} 34%, transparent)`
              : `color-mix(in srgb, ${accent} 28%, transparent)`,
          borderStyle: lens === 'thinking' ? 'solid' : 'dashed',
          pointerEvents: lens === 'annotate' ? 'none' : 'auto',
        }}
      >
        {/* Frame Header Pill (draggable handle + inline title edit) */}
        <div
          className={`flex items-center justify-between gap-2 px-4 pt-3 pb-1 ${
            canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: accent }}
            />
            {inlineEditing && canEditCard ? (
              <input
                value={node.title || ''}
                autoFocus
                onPointerDown={stopProp}
                onChange={(e) => onUpdateNode(node.id, { title: e.target.value })}
                onBlur={() => setInlineEditing(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Escape') setInlineEditing(false);
                }}
                className="bg-transparent border-b text-xs font-semibold outline-none w-44"
                style={{ borderColor: accent, color: ink }}
              />
            ) : (
              <span
                onDoubleClick={(e) => {
                  if (!canEditCard) return;
                  e.stopPropagation();
                  setInlineEditing(true);
                }}
                className="text-xs font-semibold tracking-tight truncate px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                style={{
                  backgroundColor: darkMode
                    ? 'rgba(24,24,28,0.72)'
                    : 'rgba(255,255,255,0.78)',
                  color: darkMode ? '#f4f4f5' : '#27272a',
                }}
              >
                {isLocked && <Pin className="w-2.5 h-2.5 shrink-0 opacity-75" style={{ color: accent }} />}
                <span>{node.title || '主题区域画框'}</span>
              </span>
            )}
          </div>

          {editMode && isSelected && (
            <div
              onPointerDown={stopProp}
              className="flex items-center gap-1 px-2 py-1 rounded-full border backdrop-blur-xl shadow-md"
              style={{
                backgroundColor: darkMode ? 'rgba(24,24,28,0.92)' : 'rgba(255,255,255,0.94)',
                borderColor: 'var(--border-strong)',
              }}
            >
              {TONE_KEYS.slice(0, 6).map((tk) => (
                <button
                  key={tk}
                  type="button"
                  onClick={() => onUpdateNode(node.id, { tone: tk })}
                  className="w-3.5 h-3.5 rounded-full border transition hover:scale-110"
                  style={{
                    backgroundColor: CARD_TONES[tk].accent,
                    borderColor: node.tone === tk ? 'var(--text)' : 'transparent',
                  }}
                  title={CARD_TONES[tk].label}
                />
              ))}
              <button
                type="button"
                onClick={() => onUpdateNode(node.id, { locked: !isLocked })}
                className="p-1 rounded-full hover:bg-[var(--surface-2)]"
                style={{ color: isLocked ? '#e85d2a' : undefined }}
                title={isLocked ? '取消固定画框' : '固定画框位置与尺寸'}
              >
                {isLocked ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
              </button>
              <button
                type="button"
                onClick={() => setInlineEditing(true)}
                className="p-1 rounded-full hover:bg-[var(--surface-2)]"
                title="重命名画框"
              >
                <Pencil className="w-3 h-3" />
              </button>
              {!isLocked && (
                <button
                  type="button"
                  onClick={() => onDeleteNode(node.id)}
                  className="p-1 rounded-full hover:bg-red-500/10"
                  style={{ color: '#d64545' }}
                  title="删除画框（保留内部卡片）"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Frame Edge & Corner Resize Handles */}
        {canEditCard && isSelected && (
          <>
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartResize(e, node, 'x');
              }}
              className="absolute top-1/2 -right-1.5 -translate-y-1/2 w-2.5 h-10 rounded-full cursor-ew-resize opacity-85 hover:opacity-100 shadow-sm"
              style={{ backgroundColor: accent }}
              title="拖拽调整画框宽度"
            />
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartResize(e, node, 'y');
              }}
              className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-10 h-2.5 rounded-full cursor-ns-resize opacity-85 hover:opacity-100 shadow-sm"
              style={{ backgroundColor: accent }}
              title="拖拽调整画框高度"
            />
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartResize(e, node, 'both');
              }}
              className="absolute -bottom-2 -right-2 w-5 h-5 rounded-full flex items-center justify-center cursor-nwse-resize opacity-90 hover:opacity-100 shadow-md"
              style={{ backgroundColor: accent, color: '#fff' }}
              title="拖拽自由调整画框大小"
            >
              <Maximize2 className="w-2.5 h-2.5" />
            </div>
          </>
        )}
      </div>
    );
  }

  // ---------------- 2. LOCAL IMAGE STICKER META-COMPONENT ----------------
  if (isSticker) {
    const frameStyle = node.stickerFrame || 'cutout';
    const rot = node.rotation ?? 0;

    return (
      <div
        data-canvas-node={node.id}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={(e) => {
          if (lens === 'annotate' || !editMode) return;
          onSelect(node.id);
          onStartDrag(e, node);
        }}
        className="absolute top-0 left-0 select-none group"
        style={{
          transform: `translate3d(${node.x}px, ${node.y}px, 0) rotate(${rot}deg)`,
          width: node.width || 210,
          zIndex: isDragging ? 90 : isSelected ? 65 : Math.max(12, node.zIndex || 15),
          pointerEvents: lens === 'annotate' ? 'none' : 'auto',
        }}
      >
        {isLocked && (
          <span
            className="pointer-events-none absolute top-1.5 right-1.5 z-30 w-5 h-5 rounded-full flex items-center justify-center shadow-sm backdrop-blur-md"
            style={{
              backgroundColor: 'rgba(24,24,27,0.65)',
              color: '#fff',
            }}
            title="已固定贴纸"
          >
            <Pin className="w-2.5 h-2.5" />
          </span>
        )}

        {/* Context Floating Toolbar above selected sticker */}
        {editMode && isSelected && (
          <div
            onPointerDown={stopProp}
            className="absolute -top-11 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-1 rounded-full border backdrop-blur-2xl shadow-lg whitespace-nowrap z-50"
            style={{
              backgroundColor: darkMode ? 'rgba(24,24,28,0.94)' : 'rgba(255,255,255,0.96)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            {STICKER_FRAMES.map((sf) => (
              <button
                key={sf.id}
                type="button"
                onClick={() => onUpdateNode(node.id, { stickerFrame: sf.id })}
                className="px-2 py-0.5 rounded-full text-[10px] font-medium transition"
                style={{
                  backgroundColor:
                    frameStyle === sf.id ? 'var(--text)' : 'transparent',
                  color: frameStyle === sf.id ? 'var(--surface)' : 'var(--text-muted)',
                }}
              >
                {sf.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => onUpdateNode(node.id, { locked: !isLocked })}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              style={{ color: isLocked ? '#e85d2a' : undefined }}
              title={isLocked ? '取消固定贴纸' : '固定贴纸'}
            >
              {isLocked ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
            </button>
            {!isLocked && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateNode(node.id, { rotation: ((rot + 15 + 180) % 360) - 180 })
                  }
                  className="p-1 rounded-full hover:bg-[var(--surface-2)]"
                  title="旋转 15°"
                >
                  <RotateCw className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteNode(node.id)}
                  className="p-1 rounded-full hover:bg-red-500/10"
                  style={{ color: '#d64545' }}
                  title="删除贴纸"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </>
            )}
          </div>
        )}

        {/* Washi Tape strip for 'tape' frame */}
        {frameStyle === 'tape' && (
          <div
            className="pointer-events-none absolute -top-2.5 left-1/2 -translate-x-1/2 w-16 h-5 rounded-xs z-20 -rotate-2"
            style={{
              backgroundColor: darkMode
                ? 'rgba(230, 201, 130, 0.34)'
                : 'rgba(224, 198, 140, 0.62)',
              backdropFilter: 'blur(2px)',
              boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
            }}
          />
        )}

        <div
          className={`relative ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'} transition-shadow ${
            frameStyle === 'polaroid'
              ? 'p-2.5 pb-7 rounded-[6px] border'
              : frameStyle === 'tape'
                ? 'p-1.5 rounded-[12px] border'
                : frameStyle === 'rounded'
                  ? 'rounded-[20px] overflow-hidden border'
                  : ''
          }`}
          style={{
            backgroundColor:
              frameStyle === 'polaroid'
                ? darkMode
                  ? '#252420'
                  : '#fdfcf8'
                : frameStyle === 'tape'
                  ? darkMode
                    ? '#232327'
                    : '#ffffff'
                  : 'transparent',
            borderColor:
              frameStyle === 'cutout'
                ? 'transparent'
                : isSelected
                  ? '#e85d2a'
                  : border,
            boxShadow:
              frameStyle === 'cutout'
                ? 'none'
                : isSelected
                  ? '0 18px 40px -10px rgba(24,24,27,0.28), 0 0 0 2px #e85d2a'
                  : '0 14px 28px -12px rgba(24,24,27,0.2)',
          }}
        >
          {node.imageDataUrl && (
            <img
              src={node.imageDataUrl}
              alt={node.caption || '本地贴纸'}
              draggable={false}
              className={`w-full block pointer-events-none ${
                baseH && baseH > 40 ? 'object-cover' : 'h-auto'
              } ${
                frameStyle === 'rounded'
                  ? 'rounded-[18px]'
                  : frameStyle === 'tape'
                    ? 'rounded-[8px]'
                    : frameStyle === 'polaroid'
                      ? 'rounded-[3px]'
                      : ''
              }`}
              style={{
                height: baseH && baseH > 40 ? baseH : undefined,
                filter:
                  frameStyle === 'cutout'
                    ? isSelected
                      ? 'drop-shadow(0 12px 18px rgba(0,0,0,0.28)) drop-shadow(0 0 2px #e85d2a)'
                      : 'drop-shadow(0 10px 14px rgba(0,0,0,0.18))'
                    : undefined,
              }}
            />
          )}

          {frameStyle === 'polaroid' && (
            <div className="mt-2 px-1" onPointerDown={stopProp}>
              <input
                value={node.caption ?? ''}
                disabled={!editMode}
                onChange={(e) => onUpdateNode(node.id, { caption: e.target.value })}
                placeholder="写一句贴纸注脚..."
                className="w-full bg-transparent text-[11px] font-serif-reading text-center outline-none placeholder:opacity-40"
                style={{ color: darkMode ? '#e4e4e7' : '#3f3f46' }}
              />
            </div>
          )}
        </div>

        {/* Resize & Rotate Knobs when selected in edit mode */}
        {canEditCard && isSelected && (
          <>
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartResize(e, node, 'both');
              }}
              className="absolute -bottom-2 -right-2 w-5 h-5 rounded-full flex items-center justify-center cursor-nwse-resize shadow-md"
              style={{ backgroundColor: '#18181b', color: '#fff' }}
              title="自由拖拽调整贴纸尺寸"
            >
              <Maximize2 className="w-2.5 h-2.5" />
            </div>
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartRotate(e, node);
              }}
              className="absolute -bottom-2 -left-2 w-5 h-5 rounded-full flex items-center justify-center cursor-grab shadow-md"
              style={{ backgroundColor: '#e85d2a', color: '#fff' }}
              title="拖拽旋转角度"
            >
              <RotateCw className="w-2.5 h-2.5" />
            </div>
          </>
        )}
      </div>
    );
  }

  // ---------------- 3. CONTENT META-COMPONENTS (Puzzle / Note / Quote / AI Chat / Domino / Book Hub) ----------------
  const rot = node.rotation ?? 0;
  const scaleFactor = (isDragging ? 1.03 : isHighlightedPulse ? 1.04 : 1) * nodeScale;
  const hasExplicitHeight = Boolean(baseH && baseH > 40);

  return (
    <div
      data-canvas-node={node.id}
      onPointerEnter={() => {
        setHovered(true);
        onHoverChange?.(node.id);
      }}
      onPointerLeave={() => {
        setHovered(false);
        onHoverChange?.(null);
      }}
      onPointerDown={(e) => {
        if (lens === 'annotate' || !editMode) return;
        onSelect(node.id);
        onTapConnectTarget(node);
        onStartDrag(e, node);
      }}
      className={`absolute top-0 left-0 rounded-[22px] border select-none group flex flex-col justify-between ${
        hasExplicitHeight ? 'overflow-hidden' : ''
      }`}
      style={{
        transformOrigin: 'top left',
        transform: `translate3d(${node.x}px, ${node.y}px, 0) rotate(${isDragging ? 0 : rot}deg) scale(${scaleFactor})`,
        opacity: isDimmed ? 0.34 : 1,
        transition: isDragging
          ? 'box-shadow 0.16s ease'
          : 'opacity 0.22s ease, box-shadow 0.2s ease',
        width: baseW,
        height: hasExplicitHeight ? baseH : undefined,
        backgroundColor: bg,
        borderColor: isLinkTargetHover
          ? '#e85d2a'
          : isSelected || isLinkSource || isHighlightedPulse
            ? accent
            : border,
        color: ink,
        zIndex: isDragging ? 95 : isSelected ? 70 : hovered ? 45 : Math.max(10, node.zIndex || 12),
        pointerEvents: lens === 'annotate' ? 'none' : 'auto',
        boxShadow: isLinkTargetHover
          ? '0 0 0 3px rgba(232,93,42,0.45), 0 20px 44px -14px rgba(24,24,27,0.28)'
          : isHighlightedPulse
            ? `0 0 0 3px ${accent}, 0 22px 48px -12px rgba(24,24,27,0.3)`
            : isDragging
              ? '0 24px 48px -12px rgba(24,24,27,0.28)'
              : isSelected
                ? `0 18px 38px -14px rgba(24,24,27,0.24), 0 0 0 1.5px ${accent}`
                : darkMode
                  ? '0 10px 26px -10px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.06)'
                  : '0 10px 24px -12px rgba(24,24,27,0.12), 0 2px 5px rgba(24,24,27,0.04), inset 0 1px 0 rgba(255,255,255,0.85)',
      }}
    >
      {/* Pinned Badge */}
      {isLocked && (
        <span
          className="pointer-events-none absolute top-2.5 right-2.5 z-30 w-5 h-5 rounded-full flex items-center justify-center border"
          style={{
            backgroundColor: darkMode ? 'rgba(24,24,28,0.75)' : 'rgba(255,255,255,0.85)',
            borderColor: border,
            color: '#e85d2a',
          }}
          title="已固定卡片位置与尺寸"
        >
          <Pin className="w-2.5 h-2.5" />
        </span>
      )}

      {/* Context Floating Micro-Toolbar above selected card */}
      {editMode && isSelected && (
        <div
          onPointerDown={stopProp}
          className="absolute -top-11 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-1 rounded-full border backdrop-blur-2xl shadow-lg whitespace-nowrap z-50"
          style={{
            backgroundColor: darkMode ? 'rgba(24,24,28,0.95)' : 'rgba(255,255,255,0.97)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          {/* Tone Swatches */}
          {TONE_KEYS.map((tk) => (
            <button
              key={tk}
              type="button"
              onClick={() => onUpdateNode(node.id, { tone: tk })}
              className="w-3.5 h-3.5 rounded-full border transition hover:scale-115"
              style={{
                backgroundColor: CARD_TONES[tk].swatch,
                borderColor:
                  node.tone === tk ? '#e85d2a' : 'rgba(24,24,27,0.2)',
              }}
              title={CARD_TONES[tk].label}
            />
          ))}

          <span className="w-[1px] h-3.5 mx-0.5 bg-[var(--border-strong)]" />

          {/* Proportional Scale Stepper (尺度大小调节) */}
          <div className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded-full bg-black/5 dark:bg-white/10">
            <button
              type="button"
              onClick={() => stepScale(-0.15)}
              className="p-0.5 rounded-full hover:bg-[var(--surface-2)]"
              title="缩小整体尺度"
            >
              <Minus className="w-2.5 h-2.5" />
            </button>
            <button
              type="button"
              onClick={() => onUpdateNode(node.id, { scale: 1, width: 268, height: undefined })}
              className="px-1 text-[10px] font-mono tabular-nums hover:opacity-75"
              title="点击重置为标准尺寸与自适应高度"
            >
              {Math.round(nodeScale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => stepScale(0.15)}
              className="p-0.5 rounded-full hover:bg-[var(--surface-2)]"
              title="放大整体尺度"
            >
              <Plus className="w-2.5 h-2.5" />
            </button>
          </div>

          <span className="w-[1px] h-3.5 mx-0.5 bg-[var(--border-strong)]" />

          {/* Pin / Lock Card Position & Size */}
          <button
            type="button"
            onClick={() => onUpdateNode(node.id, { locked: !isLocked })}
            className="px-2 py-0.5 rounded-full text-[10px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)]"
            style={{ color: isLocked ? '#e85d2a' : undefined }}
            title={isLocked ? '取消固定卡片' : '固定卡片位置与尺寸'}
          >
            {isLocked ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
            <span>{isLocked ? '已固定' : '固定'}</span>
          </button>

          {/* Quick Connect Button */}
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartPortLink(e, node, 'right');
            }}
            className="px-2 py-0.5 rounded-full text-[10px] font-medium inline-flex items-center gap-1 hover:bg-[var(--surface-2)]"
            title="拉出跨书/思路连线"
          >
            <Link2 className="w-3 h-3" style={{ color: '#e85d2a' }} />
            <span>连线</span>
          </button>

          {/* Inline Edit Toggle (for puzzle/note/quote/ai_chat) */}
          {(node.type === 'note' ||
            node.type === 'quote' ||
            node.type === 'puzzle' ||
            node.type === 'ai_chat') && (
            <button
              type="button"
              onClick={() => setInlineEditing((v) => !v)}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              style={{ color: inlineEditing ? '#e85d2a' : undefined }}
              title={inlineEditing ? '完成编辑' : '原位编辑'}
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}

          {/* Open Full Puzzle Detail */}
          {node.type === 'puzzle' && puzzle && onOpenPuzzleDetail && (
            <button
              type="button"
              onClick={() => onOpenPuzzleDetail(puzzle)}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              title="打开拼图完整详情与原文引用"
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}

          {/* Flip Domino Tile */}
          {node.type === 'domino' && (
            <button
              type="button"
              onClick={() => onUpdateNode(node.id, { flipped: !node.flipped })}
              className="p-1 rounded-full hover:bg-[var(--surface-2)]"
              title="翻转骨牌看背面拼图"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          )}

          {/* Delete Meta-Component (blocked when pinned) */}
          {!isLocked && (
            <button
              type="button"
              onClick={() => onDeleteNode(node.id)}
              className="p-1 rounded-full hover:bg-red-500/10"
              style={{ color: '#d64545' }}
              title={node.type === 'puzzle' ? '从画幕移除（保留原拼图记录）' : '删除此元组件'}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      )}

      {/* 4-Side Portable Magnetic Connection Ports (便携节点链接) */}
      {showPortablePorts && (
        <>
          {(
            [
              { side: 'top', cls: '-top-2 left-1/2 -translate-x-1/2' },
              { side: 'right', cls: 'top-1/2 -right-2 -translate-y-1/2' },
              { side: 'bottom', cls: '-bottom-2 left-1/2 -translate-x-1/2' },
              { side: 'left', cls: 'top-1/2 -left-2 -translate-y-1/2' },
            ] as const
          ).map(({ side, cls }) => (
            <button
              key={side}
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartPortLink(e, node, side);
              }}
              className={`absolute ${cls} w-4 h-4 rounded-full border-2 flex items-center justify-center transition-transform hover:scale-135 cursor-crosshair z-40 shadow-sm`}
              style={{
                backgroundColor: isLinkSource ? '#e85d2a' : darkMode ? '#1c1c20' : '#ffffff',
                borderColor: lens === 'thinking' || isLinkSource ? '#e85d2a' : accent,
              }}
              title="拖出或点击以建立便携节点连线"
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor: isLinkSource ? '#ffffff' : lens === 'thinking' ? '#e85d2a' : accent,
                }}
              />
            </button>
          ))}
        </>
      )}

      {/* ---------------- CARD BODY BY META-COMPONENT TYPE ---------------- */}

      {/* A. PUZZLE META-COMPONENT */}
      {node.type === 'puzzle' && (
        <div
          className={`p-4 flex flex-col justify-between space-y-2.5 ${
            hasExplicitHeight ? 'h-full overflow-y-auto' : ''
          } ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (puzzle && onOpenPuzzleDetail) onOpenPuzzleDetail(puzzle);
          }}
        >
          {variant === 'specimen' && (!node.tone || node.tone === 'auto') && (
            <div
              className="w-10 h-1 rounded-full"
              style={{ backgroundColor: accent }}
            />
          )}

          <div className="flex items-center justify-between gap-2 text-[10px] font-mono opacity-65">
            <span className="truncate inline-flex items-center gap-1.5">
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: accent }}
              />
              <span className="truncate">
                《{puzzle?.bookTitle || node.bookTitle || '思考拼图'}》
              </span>
            </span>
            <span className="shrink-0">{puzzle?.dateKey.slice(5) || ''}</span>
          </div>

          {inlineEditing && puzzle ? (
            <div className="space-y-2" onPointerDown={stopProp}>
              <input
                value={puzzle.topicTitle}
                onChange={(e) =>
                  onUpdatePuzzleInline?.(puzzle.id, {
                    topicTitle: e.target.value,
                    aiSummary: puzzle.aiSummary,
                    tags: puzzle.tags,
                  })
                }
                className="w-full bg-black/5 dark:bg-white/10 rounded-lg px-2 py-1 text-xs font-semibold outline-none"
              />
              <textarea
                rows={3}
                value={puzzle.aiSummary}
                onChange={(e) =>
                  onUpdatePuzzleInline?.(puzzle.id, {
                    topicTitle: puzzle.topicTitle,
                    aiSummary: e.target.value,
                    tags: puzzle.tags,
                  })
                }
                className="w-full bg-black/5 dark:bg-white/10 rounded-lg px-2 py-1 text-[11px] leading-relaxed outline-none resize-none"
              />
            </div>
          ) : (
            <>
              <h3 className={`leading-snug tracking-tight font-semibold text-[14px] ${fontClass}`}>
                {puzzle?.topicTitle || node.title || '思考拼图'}
              </h3>
              <p
                className={`text-[11.5px] leading-relaxed opacity-78 ${
                  hasExplicitHeight ? '' : 'line-clamp-4'
                }`}
              >
                {puzzle?.insights[0] || puzzle?.aiSummary || node.content || ''}
              </p>
            </>
          )}

          <div
            className="flex items-center justify-between gap-1.5 pt-2 border-t"
            style={{ borderColor: border }}
          >
            <div className="flex flex-wrap gap-1 min-w-0">
              {(puzzle?.tags ?? []).slice(0, 3).map((t) => (
                <span
                  key={t}
                  className="text-[9.5px] font-mono px-1.5 py-0.5 rounded-full"
                  style={{
                    backgroundColor: darkMode
                      ? 'rgba(255,255,255,0.08)'
                      : 'rgba(24,24,27,0.06)',
                  }}
                >
                  #{t}
                </span>
              ))}
            </div>
            <Sparkles className="w-3 h-3 shrink-0 opacity-45" style={{ color: accent }} />
          </div>
        </div>
      )}

      {/* B. FREE NOTE META-COMPONENT */}
      {node.type === 'note' && (
        <div
          className={`p-4 space-y-2 ${
            hasExplicitHeight ? 'h-full overflow-y-auto' : ''
          } ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
          onDoubleClick={(e) => {
            if (!editMode) return;
            e.stopPropagation();
            setInlineEditing(true);
          }}
        >
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono opacity-55">
            <span>NOTE · 便签</span>
            {node.bookTitle && <span className="truncate">《{node.bookTitle}》</span>}
          </div>
          {inlineEditing ? (
            <div className="space-y-1.5" onPointerDown={stopProp}>
              <input
                value={node.title ?? ''}
                placeholder="便签标题（可选）"
                onChange={(e) => onUpdateNode(node.id, { title: e.target.value })}
                className="w-full bg-transparent border-b pb-0.5 text-sm font-semibold outline-none"
                style={{ borderColor: border }}
              />
              <textarea
                rows={4}
                autoFocus
                value={node.content ?? ''}
                placeholder="写下你的想法、跨书联想或灵感..."
                onChange={(e) => onUpdateNode(node.id, { content: e.target.value })}
                className={`w-full bg-transparent text-xs leading-relaxed outline-none resize-none ${fontClass}`}
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              {node.title && (
                <h4 className={`text-sm font-semibold leading-snug ${fontClass}`}>
                  {node.title}
                </h4>
              )}
              <p className={`text-xs leading-relaxed whitespace-pre-wrap opacity-85 ${fontClass}`}>
                {node.content || '双击编辑便签内容...'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* C. EDITORIAL QUOTE META-COMPONENT */}
      {node.type === 'quote' && (
        <div
          className={`p-5 space-y-2.5 ${
            hasExplicitHeight ? 'h-full overflow-y-auto' : ''
          } ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
          onDoubleClick={(e) => {
            if (!editMode) return;
            e.stopPropagation();
            setInlineEditing(true);
          }}
        >
          <Quote className="w-5 h-5 opacity-35" style={{ color: accent }} />
          {inlineEditing ? (
            <div className="space-y-2" onPointerDown={stopProp}>
              <textarea
                rows={3}
                autoFocus
                value={node.content ?? ''}
                placeholder="输入摘录金句..."
                onChange={(e) => onUpdateNode(node.id, { content: e.target.value })}
                className="w-full bg-transparent font-serif-reading text-sm leading-relaxed outline-none resize-none"
              />
              <input
                value={node.title ?? ''}
                placeholder="出处（如《沉思录》）"
                onChange={(e) => onUpdateNode(node.id, { title: e.target.value })}
                className="w-full bg-transparent border-t pt-1.5 text-[11px] font-mono outline-none"
                style={{ borderColor: border }}
              />
            </div>
          ) : (
            <>
              <blockquote className="font-serif-reading text-[14px] leading-relaxed tracking-wide">
                “{node.content || '双击填入你最触动的一句书摘…'}”
              </blockquote>
              <div
                className="text-[11px] font-mono opacity-60 pt-2 border-t flex items-center justify-between"
                style={{ borderColor: border }}
              >
                <span className="truncate">—— {node.title || node.bookTitle || '书海摘录'}</span>
              </div>
            </>
          )}
        </div>
      )}

      {/* D. AI CHAT THREAD META-COMPONENT */}
      {node.type === 'ai_chat' && (
        <div
          className={`p-4 space-y-2.5 ${
            hasExplicitHeight ? 'h-full overflow-y-auto' : ''
          } ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
                style={{ backgroundColor: `${accent}24`, color: accent }}
              >
                <Bot className="w-3 h-3" />
              </span>
              <span className="text-[11px] font-semibold truncate">
                {node.title || 'AI 伴读对话'}
              </span>
            </div>
            <button
              type="button"
              onPointerDown={stopProp}
              onClick={() => onUpdateNode(node.id, { collapsed: !node.collapsed })}
              className="p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
              title={node.collapsed ? '展开对话气泡' : '收起预览'}
            >
              {node.collapsed ? (
                <ChevronDown className="w-3.5 h-3.5 opacity-65" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5 opacity-65" />
              )}
            </button>
          </div>

          {node.bookTitle && (
            <div className="text-[10px] font-mono opacity-55 truncate">
              源自《{node.bookTitle}》
            </div>
          )}

          {!node.collapsed && (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5 text-[11px] leading-relaxed">
              {(node.chatTurns ?? []).slice(0, 6).map((turn, idx) => (
                <div
                  key={idx}
                  className={`rounded-xl px-2.5 py-1.5 ${
                    turn.role === 'user' ? 'ml-4' : 'mr-2'
                  }`}
                  style={{
                    backgroundColor:
                      turn.role === 'user'
                        ? darkMode
                          ? 'rgba(255,255,255,0.1)'
                          : 'rgba(24,24,27,0.07)'
                        : darkMode
                          ? 'rgba(255,255,255,0.04)'
                          : 'rgba(255,255,255,0.72)',
                  }}
                >
                  <span className="text-[9px] font-mono uppercase opacity-50 block mb-0.5">
                    {turn.role === 'user' ? '我' : 'AI 伴读'}
                  </span>
                  <p className="line-clamp-4 whitespace-pre-wrap">{turn.content}</p>
                </div>
              ))}
              {(!node.chatTurns || node.chatTurns.length === 0) && (
                <p className="text-[11px] opacity-60">暂无对话轮次</p>
              )}
            </div>
          )}

          <div
            className="flex items-center justify-between pt-2 border-t text-[10px]"
            style={{ borderColor: border }}
          >
            <span className="font-mono opacity-55">
              {Math.ceil((node.chatTurns?.length ?? 0) / 2)} 轮问答
            </span>
            {onContinueChat && (
              <button
                type="button"
                onPointerDown={stopProp}
                onClick={() => onContinueChat(node)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium transition hover:opacity-85"
                style={{
                  backgroundColor: `${accent}20`,
                  color: accent,
                }}
              >
                <MessageSquarePlus className="w-3 h-3" />
                <span>续聊</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* E. DOMINO TILE META-COMPONENT (Miniature Teenage Engineering Flippable Tile) */}
      {node.type === 'domino' && (
        <div
          className={`p-3.5 ${
            hasExplicitHeight ? 'h-full overflow-y-auto' : ''
          } ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onUpdateNode(node.id, { flipped: !node.flipped });
          }}
        >
          {node.flipped ? (
            /* Back Face: Artwork Slice / Milestone Emblem */
            <div
              className="rounded-[15px] overflow-hidden relative flex flex-col items-center justify-center text-center p-4"
              style={{
                minHeight: 196,
                backgroundColor: darkMode ? '#1e2822' : '#e4eee7',
                ...(plan?.coverImageDataUrl && tile
                  ? getPuzzleSliceStyle({
                      imageDataUrl: plan.coverImageDataUrl,
                      tileIndex: tile.tileIndex,
                      rows: plan.gridRows || 3,
                      cols: plan.gridCols || 7,
                    })
                  : {}),
              }}
            >
              {!plan?.coverImageDataUrl && (
                <>
                  <div
                    className="w-14 h-14 rounded-full border-2 flex items-center justify-center font-mono text-xl font-bold mb-2"
                    style={{ borderColor: accent, color: ink }}
                  >
                    {tile ? String(tile.tileIndex + 1).padStart(2, '0') : '01'}
                  </div>
                  <div className="text-[11px] font-mono opacity-75">
                    {tile?.dateKey || ''}
                  </div>
                  <div className="text-[10px] opacity-60 mt-1">
                    {plan?.title || '多米诺里程碑'}
                  </div>
                </>
              )}
              <button
                type="button"
                onPointerDown={stopProp}
                onClick={() => onUpdateNode(node.id, { flipped: false })}
                className="absolute bottom-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-mono backdrop-blur-md"
                style={{
                  backgroundColor: 'rgba(24,24,27,0.65)',
                  color: '#fff',
                }}
              >
                翻回正面
              </button>
            </div>
          ) : (
            /* Front Face: Teenage Engineering Industrial Ceramic Domino */
            <div
              className="rounded-[15px] border p-3.5 flex flex-col justify-between"
              style={{
                minHeight: 196,
                borderColor: darkMode ? 'rgba(255,255,255,0.12)' : 'rgba(24,24,27,0.1)',
                backgroundColor: darkMode ? '#24252a' : '#fdfcf9',
                color: darkMode ? '#f4f4f5' : '#18181b',
              }}
            >
              <div>
                <div
                  className="w-full h-1.5 rounded-full mb-2.5"
                  style={{
                    backgroundColor:
                      tile?.status === 'lit' || tile?.status === 'sealed'
                        ? accent
                        : '#e85d2a',
                  }}
                />
                <div className="flex items-start justify-between">
                  <span className="font-mono text-3xl font-bold tracking-tight leading-none">
                    {tile ? String(tile.tileIndex + 1).padStart(2, '0') : '01'}
                  </span>
                  <span
                    className="w-3 h-3 rounded-full mt-1"
                    style={{
                      backgroundColor:
                        tile?.status === 'lit' || tile?.status === 'sealed'
                          ? accent
                          : '#e85d2a',
                      boxShadow: `0 0 0 3px ${accent}25`,
                    }}
                  />
                </div>
                <div className="flex items-center gap-1 mt-3">
                  {Array.from({
                    length: Math.min(5, tile?.puzzleIds?.length ?? 0),
                  }).map((_, i) => (
                    <span
                      key={i}
                      className="w-2 h-2 rounded-full"
                      style={{
                        backgroundColor: ['#4f8c66', '#4d82b0', '#826fb0', '#e85d2a'][
                          i % 4
                        ],
                      }}
                    />
                  ))}
                </div>
              </div>

              <div
                className="border-t pt-2.5 mt-3 space-y-1"
                style={{ borderColor: 'rgba(128,128,128,0.22)' }}
              >
                <div className="text-[11px] font-semibold">
                  {tile?.status === 'sealed'
                    ? 'SEALED · 已封存'
                    : tile?.status === 'lit'
                      ? 'LIT · 已点亮'
                      : 'DOMINO · 骨牌'}
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono opacity-65">
                  <span>{tile?.dateKey || ''}</span>
                  <span>{tile?.readingWords ?? 0} 字</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* F. BOOK HUB ANCHOR META-COMPONENT (书籍封面锚点卡) */}
      {node.type === 'book' && (
        <div
          className={`p-3.5 flex items-stretch gap-3 ${
            hasExplicitHeight ? 'h-full overflow-y-auto' : ''
          } ${canEditCard ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (node.bookId && onOpenBook) onOpenBook(node.bookId);
          }}
        >
          {/* Mini Physical Book Cover */}
          <div
            className="w-16 shrink-0 rounded-[10px] overflow-hidden border flex flex-col justify-between p-2 relative"
            style={{
              minHeight: 96,
              backgroundColor: book?.coverDataUrl
                ? undefined
                : darkMode
                  ? '#262520'
                  : '#ede7da',
              borderColor: border,
              boxShadow: 'inset 3px 0 0 rgba(0,0,0,0.08)',
            }}
          >
            {book?.coverDataUrl ? (
              <img
                src={book.coverDataUrl}
                alt={book.title}
                draggable={false}
                className="absolute inset-0 w-full h-full object-cover pointer-events-none"
              />
            ) : (
              <>
                <BookOpen className="w-3.5 h-3.5 opacity-45" style={{ color: accent }} />
                <span className="font-serif-reading text-[10px] font-semibold leading-tight line-clamp-3">
                  {book?.title || node.title || '书籍'}
                </span>
              </>
            )}
          </div>

          <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
            <div className="space-y-1">
              <div className="text-[9.5px] font-mono uppercase tracking-wider opacity-55">
                BOOK HUB · 书目锚点
              </div>
              <h4 className="font-serif-reading text-sm font-semibold leading-snug line-clamp-2">
                《{book?.title || node.title || '书籍'}》
              </h4>
              {(book?.author || node.content) && (
                <p className="text-[11px] opacity-65 truncate">
                  {book?.author || node.content}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              <span className="text-[10px] font-mono opacity-60">
                {book
                  ? `${Math.min(
                      100,
                      Math.round(
                        ((book.lastChapterIndex + 1) /
                          Math.max(1, book.chapters.length)) *
                          100,
                      ),
                    )}%`
                  : '书架藏书'}
              </span>
              {node.bookId && onOpenBook && (
                <button
                  type="button"
                  onPointerDown={stopProp}
                  onClick={() => onOpenBook(node.bookId!)}
                  className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-medium transition hover:opacity-85"
                  style={{
                    backgroundColor: `${accent}20`,
                    color: accent,
                  }}
                >
                  <span>去阅读</span>
                  <ArrowUpRight className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edge & Corner Resize Handles (width / height / both when selected in edit mode & unlocked) */}
      {canEditCard && isSelected && (
        <>
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartResize(e, node, 'x');
            }}
            className="absolute top-1/2 -right-2 -translate-y-1/2 w-3 h-10 rounded-full cursor-ew-resize shadow-sm z-40 opacity-85 hover:opacity-100"
            style={{ backgroundColor: accent }}
            title="向右拖拽调整宽度"
          />
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartResize(e, node, 'y');
            }}
            className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-10 h-3 rounded-full cursor-ns-resize shadow-sm z-40 opacity-85 hover:opacity-100"
            style={{ backgroundColor: accent }}
            title="向下拖拽调整高度"
          />
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartResize(e, node, 'both');
            }}
            className="absolute -bottom-2 -right-2 w-5 h-5 rounded-full flex items-center justify-center cursor-nwse-resize shadow-md z-40"
            style={{ backgroundColor: accent, color: '#fff' }}
            title="自由拖拽调整卡片宽高尺寸"
          >
            <Maximize2 className="w-2.5 h-2.5" />
          </div>
          <span
            className="pointer-events-none absolute -bottom-6 right-0 px-1.5 py-0.5 rounded text-[9.5px] font-mono tabular-nums shadow-xs"
            style={{
              backgroundColor: darkMode ? 'rgba(24,24,28,0.86)' : 'rgba(255,255,255,0.9)',
              color: 'var(--text-muted)',
            }}
          >
            {Math.round(baseW)} × {baseH ? Math.round(baseH) : '自适应'}
          </span>
        </>
      )}
    </div>
  );
}
