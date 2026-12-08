import type {
  CanvasCardTone,
  CanvasEdgeColor,
  CanvasNodeRecord,
  CanvasStrokePoint,
  Puzzle,
} from '../../types/domino';

export type ArtifactVariant = 'editorial' | 'ceramic' | 'specimen';

export interface PuzzleArtifactStyle {
  variant: ArtifactVariant;
  bgLight: string;
  bgDark: string;
  borderLight: string;
  borderDark: string;
  accent: string;
  inkLight: string;
  inkDark: string;
  tiltDeg: number;
}

const ARTIFACT_THEMES: PuzzleArtifactStyle[] = [
  {
    variant: 'editorial',
    bgLight: '#fbf8f1',
    bgDark: '#1e1d1a',
    borderLight: 'rgba(120, 96, 62, 0.16)',
    borderDark: 'rgba(230, 201, 130, 0.18)',
    accent: '#c88c42',
    inkLight: '#241f18',
    inkDark: '#f3ede2',
    tiltDeg: -0.7,
  },
  {
    variant: 'ceramic',
    bgLight: '#eaf3ed',
    bgDark: '#18221c',
    borderLight: 'rgba(95, 148, 115, 0.22)',
    borderDark: 'rgba(143, 184, 157, 0.22)',
    accent: '#548c6a',
    inkLight: '#192b20',
    inkDark: '#e4f0e8',
    tiltDeg: 0.6,
  },
  {
    variant: 'specimen',
    bgLight: '#ffffff',
    bgDark: '#1c1c20',
    borderLight: 'rgba(24, 24, 27, 0.1)',
    borderDark: 'rgba(255, 255, 255, 0.12)',
    accent: '#e85d2a',
    inkLight: '#18181b',
    inkDark: '#f4f4f5',
    tiltDeg: -0.4,
  },
  {
    variant: 'ceramic',
    bgLight: '#e8f0f7',
    bgDark: '#172029',
    borderLight: 'rgba(90, 141, 184, 0.22)',
    borderDark: 'rgba(138, 180, 216, 0.22)',
    accent: '#4f83b0',
    inkLight: '#182b3b',
    inkDark: '#e3edf6',
    tiltDeg: 0.5,
  },
  {
    variant: 'ceramic',
    bgLight: '#f0ebf8',
    bgDark: '#1d1a26',
    borderLight: 'rgba(139, 122, 184, 0.22)',
    borderDark: 'rgba(181, 168, 213, 0.22)',
    accent: '#8370b5',
    inkLight: '#281f3d',
    inkDark: '#ece8f6',
    tiltDeg: -0.5,
  },
];

export function getPuzzleArtifactStyle(
  puzzle: Puzzle,
  fallbackIdx = 0,
): PuzzleArtifactStyle {
  let hash = 0;
  for (let i = 0; i < puzzle.id.length; i++) {
    hash = (hash * 31 + puzzle.id.charCodeAt(i)) >>> 0;
  }
  return ARTIFACT_THEMES[(hash + fallbackIdx) % ARTIFACT_THEMES.length];
}

export interface ToneStyle {
  id: CanvasCardTone;
  label: string;
  swatch: string;
  bgLight: string;
  bgDark: string;
  borderLight: string;
  borderDark: string;
  inkLight: string;
  inkDark: string;
  accent: string;
}

export const CARD_TONES: Record<Exclude<CanvasCardTone, 'auto'>, ToneStyle> = {
  cream: {
    id: 'cream',
    label: '宣纸白',
    swatch: '#f7f3e8',
    bgLight: '#fbf8f1',
    bgDark: '#1e1d1a',
    borderLight: 'rgba(120, 96, 62, 0.16)',
    borderDark: 'rgba(230, 201, 130, 0.18)',
    inkLight: '#241f18',
    inkDark: '#f3ede2',
    accent: '#c28a3d',
  },
  sage: {
    id: 'sage',
    label: '抹茶陶',
    swatch: '#b8d4c1',
    bgLight: '#eaf3ed',
    bgDark: '#18221c',
    borderLight: 'rgba(84, 140, 106, 0.24)',
    borderDark: 'rgba(143, 184, 157, 0.24)',
    inkLight: '#182a1f',
    inkDark: '#e4f0e8',
    accent: '#4f8c66',
  },
  sky: {
    id: 'sky',
    label: '雾霭蓝',
    swatch: '#b6d0e6',
    bgLight: '#e8f1f8',
    bgDark: '#17202a',
    borderLight: 'rgba(79, 131, 176, 0.24)',
    borderDark: 'rgba(138, 180, 216, 0.24)',
    inkLight: '#172a3a',
    inkDark: '#e3edf6',
    accent: '#4d82b0',
  },
  lilac: {
    id: 'lilac',
    label: '浅丁香',
    swatch: '#ccc2e3',
    bgLight: '#f0ebf8',
    bgDark: '#1d1a26',
    borderLight: 'rgba(131, 112, 181, 0.24)',
    borderDark: 'rgba(181, 168, 213, 0.24)',
    inkLight: '#261e3c',
    inkDark: '#ece8f6',
    accent: '#826fb0',
  },
  butter: {
    id: 'butter',
    label: '暖黄油',
    swatch: '#ebd8a7',
    bgLight: '#f8f2df',
    bgDark: '#232018',
    borderLight: 'rgba(192, 144, 50, 0.24)',
    borderDark: 'rgba(230, 201, 130, 0.24)',
    inkLight: '#33280e',
    inkDark: '#f5eed9',
    accent: '#c09032',
  },
  coral: {
    id: 'coral',
    label: '陶土橙',
    swatch: '#e8b6a7',
    bgLight: '#f9ece7',
    bgDark: '#261b18',
    borderLight: 'rgba(232, 93, 42, 0.22)',
    borderDark: 'rgba(232, 130, 95, 0.25)',
    inkLight: '#3a1a10',
    inkDark: '#f7e6e0',
    accent: '#e85d2a',
  },
  ink: {
    id: 'ink',
    label: '石墨黑',
    swatch: '#27272c',
    bgLight: '#202125',
    bgDark: '#141418',
    borderLight: 'rgba(255, 255, 255, 0.14)',
    borderDark: 'rgba(255, 255, 255, 0.16)',
    inkLight: '#f4f4f5',
    inkDark: '#f4f4f5',
    accent: '#e85d2a',
  },
};

export const EDGE_COLORS: Record<
  CanvasEdgeColor,
  { label: string; light: string; dark: string }
> = {
  lilac: { label: '丁香紫', light: '#816eb5', dark: '#b5a8d5' },
  sage: { label: '鼠尾草', light: '#4f8a65', dark: '#8fb89d' },
  coral: { label: 'TE 橙', light: '#e85d2a', dark: '#f08259' },
  sky: { label: '雾蓝', light: '#4b83b8', dark: '#8ab4d8' },
  amber: { label: '赭黄', light: '#c09032', dark: '#e6c982' },
  ink: { label: '墨灰', light: '#52525b', dark: '#a1a1aa' },
};

export const INK_COLORS = [
  { id: 'red', label: '批注红', hex: '#d64545' },
  { id: 'orange', label: 'TE 信号橙', hex: '#e85d2a' },
  { id: 'ink', label: '碳素墨', hex: '#232328' },
  { id: 'sage', label: '抹茶绿', hex: '#4f8a65' },
  { id: 'sky', label: '钴蓝', hex: '#4a82b5' },
  { id: 'lilac', label: '浅丁香', hex: '#8370b5' },
  { id: 'amber', label: '荧光黄', hex: '#e0b03b' },
];

export const EDGE_RELATION_PRESETS = [
  '互为印证',
  '观点冲突',
  '跨书呼应',
  '灵感延展',
  '因果推演',
  '同日产出',
];

export function estimateNodeSize(node: CanvasNodeRecord): { w: number; h: number } {
  const s = node.scale ?? 1;
  const w = node.width || 268;
  let baseH: number;
  if (node.height && node.height > 40) {
    baseH = node.height;
  } else {
    switch (node.type) {
      case 'frame':
        return {
          w: Math.max(180, w) * s,
          h: Math.max(120, node.height || 300) * s,
        };
      case 'sticker':
        baseH = node.height && node.height > 40 ? node.height : Math.round(w * 0.85);
        break;
      case 'domino':
        baseH = Math.round(w * 1.24);
        break;
      case 'book':
        baseH = 192;
        break;
      case 'ai_chat':
        baseH = node.collapsed ? 116 : 240;
        break;
      case 'quote':
        baseH = 170;
        break;
      case 'note':
        baseH = 158;
        break;
      default:
        baseH = 184;
        break;
    }
  }
  return { w: w * s, h: baseH * s };
}

export function isContentMetaNode(node: CanvasNodeRecord): boolean {
  return node.type !== 'sticker' && node.type !== 'frame';
}

export function getPortAnchor(
  node: CanvasNodeRecord,
  otherCenter: { x: number; y: number },
): { x: number; y: number } {
  const { w, h } = estimateNodeSize(node);
  const cx = node.x + w / 2;
  const cy = node.y + h / 2;
  const dx = otherCenter.x - cx;
  const dy = otherCenter.y - cy;

  if (Math.abs(dx) * h > Math.abs(dy) * w) {
    return dx >= 0 ? { x: node.x + w, y: cy } : { x: node.x, y: cy };
  }
  return dy >= 0 ? { x: cx, y: node.y + h } : { x: cx, y: node.y };
}

export function buildSmoothStrokePath(points: CanvasStrokePoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.1).toFixed(1)} ${(p.y + 0.1).toFixed(1)}`;
  }
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    d += ` Q ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function computeArrowHeadPath(
  points: CanvasStrokePoint[],
  size = 13,
): string {
  if (points.length < 2) return '';
  const tip = points[points.length - 1];
  // Walk back slightly for stable tangent angle
  let prev = points[points.length - 2];
  for (let i = points.length - 2; i >= 0; i--) {
    if (Math.hypot(tip.x - points[i].x, tip.y - points[i].y) >= 12) {
      prev = points[i];
      break;
    }
  }
  const angle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
  const spread = Math.PI / 6;
  const x1 = tip.x - size * Math.cos(angle - spread);
  const y1 = tip.y - size * Math.sin(angle - spread);
  const x2 = tip.x - size * Math.cos(angle + spread);
  const y2 = tip.y - size * Math.sin(angle + spread);
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${tip.x.toFixed(1)} ${tip.y.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

export function findNearestContentNodeAtPoint(
  point: { x: number; y: number },
  nodes: CanvasNodeRecord[],
  padding = 38,
): CanvasNodeRecord | null {
  let best: CanvasNodeRecord | null = null;
  let bestDist = Infinity;

  for (const n of nodes) {
    if (!isContentMetaNode(n) || n.deletedAt) continue;
    const { w, h } = estimateNodeSize(n);
    const inExpandedBox =
      point.x >= n.x - padding &&
      point.x <= n.x + w + padding &&
      point.y >= n.y - padding &&
      point.y <= n.y + h + padding;
    if (!inExpandedBox) continue;

    // Distance to box edge (0 if strictly inside)
    const dx = Math.max(n.x - point.x, 0, point.x - (n.x + w));
    const dy = Math.max(n.y - point.y, 0, point.y - (n.y + h));
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      best = n;
    }
  }
  return best;
}

export function hitTestStroke(
  point: { x: number; y: number },
  strokePoints: CanvasStrokePoint[],
  tolerance = 14,
): boolean {
  for (let i = 0; i < strokePoints.length; i++) {
    if (Math.hypot(point.x - strokePoints[i].x, point.y - strokePoints[i].y) <= tolerance) {
      return true;
    }
  }
  return false;
}

export interface WorldViewportRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function computeWorldViewport(
  cam: { panX: number; panY: number; zoom: number },
  viewSize: { w: number; h: number },
  overscanPx = 360,
): WorldViewportRect {
  const safeZoom = Math.max(0.2, cam.zoom);
  const padWorld = overscanPx / safeZoom;
  return {
    minX: -cam.panX / safeZoom - padWorld,
    minY: -cam.panY / safeZoom - padWorld,
    maxX: (viewSize.w - cam.panX) / safeZoom + padWorld,
    maxY: (viewSize.h - cam.panY) / safeZoom + padWorld,
  };
}

export function isNodeVisibleInViewport(
  node: CanvasNodeRecord,
  viewport: WorldViewportRect,
): boolean {
  const { w, h } = estimateNodeSize(node);
  // Generous rotation margin so tilted cards never pop at edges
  const rotMargin = node.rotation ? Math.max(w, h) * 0.25 : 0;
  return (
    node.x + w + rotMargin >= viewport.minX &&
    node.x - rotMargin <= viewport.maxX &&
    node.y + h + rotMargin >= viewport.minY &&
    node.y - rotMargin <= viewport.maxY
  );
}

export function isStrokeVisibleInViewport(
  points: CanvasStrokePoint[],
  viewport: WorldViewportRect,
  margin = 40,
): boolean {
  if (points.length === 0) return false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return (
    maxX + margin >= viewport.minX &&
    minX - margin <= viewport.maxX &&
    maxY + margin >= viewport.minY &&
    minY - margin <= viewport.maxY
  );
}

export interface SmartAlignmentGuide {
  orientation: 'v' | 'h';
  pos: number;
  start: number;
  end: number;
}

/**
 * Compute Apple Freeform / Figma-style edge & center-line magnetic snap guides
 * while dragging a card across the journal canvas.
 */
export function computeSmartSnap(
  draggingBox: { x: number; y: number; w: number; h: number },
  otherNodes: CanvasNodeRecord[],
  excludeIds: Set<string>,
  threshold = 7,
): { snappedX: number; snappedY: number; guides: SmartAlignmentGuide[] } {
  const dragXs = [
    { offset: 0, val: draggingBox.x },
    { offset: draggingBox.w / 2, val: draggingBox.x + draggingBox.w / 2 },
    { offset: draggingBox.w, val: draggingBox.x + draggingBox.w },
  ];
  const dragYs = [
    { offset: 0, val: draggingBox.y },
    { offset: draggingBox.h / 2, val: draggingBox.y + draggingBox.h / 2 },
    { offset: draggingBox.h, val: draggingBox.y + draggingBox.h },
  ];

  let bestDx: { dist: number; delta: number; guidePos: number; refMinY: number; refMaxY: number } | null = null;
  let bestDy: { dist: number; delta: number; guidePos: number; refMinX: number; refMaxX: number } | null = null;

  for (const n of otherNodes) {
    if (excludeIds.has(n.id) || n.deletedAt) continue;
    const sz = estimateNodeSize(n);
    const refXs = [n.x, n.x + sz.w / 2, n.x + sz.w];
    const refYs = [n.y, n.y + sz.h / 2, n.y + sz.h];

    for (const dxItem of dragXs) {
      for (const rx of refXs) {
        const dist = Math.abs(rx - dxItem.val);
        if (dist <= threshold && (!bestDx || dist < bestDx.dist)) {
          bestDx = {
            dist,
            delta: rx - dxItem.val,
            guidePos: rx,
            refMinY: n.y,
            refMaxY: n.y + sz.h,
          };
        }
      }
    }

    for (const dyItem of dragYs) {
      for (const ry of refYs) {
        const dist = Math.abs(ry - dyItem.val);
        if (dist <= threshold && (!bestDy || dist < bestDy.dist)) {
          bestDy = {
            dist,
            delta: ry - dyItem.val,
            guidePos: ry,
            refMinX: n.x,
            refMaxX: n.x + sz.w,
          };
        }
      }
    }
  }

  const snappedX = bestDx ? Math.round(draggingBox.x + bestDx.delta) : Math.round(draggingBox.x);
  const snappedY = bestDy ? Math.round(draggingBox.y + bestDy.delta) : Math.round(draggingBox.y);
  const guides: SmartAlignmentGuide[] = [];

  if (bestDx) {
    guides.push({
      orientation: 'v',
      pos: bestDx.guidePos,
      start: Math.min(snappedY, bestDx.refMinY) - 24,
      end: Math.max(snappedY + draggingBox.h, bestDx.refMaxY) + 24,
    });
  }
  if (bestDy) {
    guides.push({
      orientation: 'h',
      pos: bestDy.guidePos,
      start: Math.min(snappedX, bestDy.refMinX) - 24,
      end: Math.max(snappedX + draggingBox.w, bestDy.refMaxX) + 24,
    });
  }

  return { snappedX, snappedY, guides };
}
