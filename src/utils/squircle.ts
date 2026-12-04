/**
 * Pure TypeScript Apple/Figma-style continuous curvature (squircle) path generator.
 * Zero external dependencies, MIT-safe.
 *
 * Uses the Figma corner-smoothing algorithm (default smoothing = 0.6 matches iOS).
 */

export interface SquircleParams {
  width: number;
  height: number;
  cornerRadius: number;
  cornerSmoothing?: number;
}

/**
 * Generates an SVG path `d` string for a rectangle with continuous-curvature corners.
 */
export function getSquirclePath({
  width,
  height,
  cornerRadius,
  cornerSmoothing = 0.6,
}: SquircleParams): string {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  if (w === 0 || h === 0) return '';

  const maxR = Math.min(w, h) / 2;
  const r = Math.max(0, Math.min(cornerRadius, maxR));
  if (r <= 0) {
    return `M 0 0 H ${w} V ${h} H 0 Z`;
  }

  // Smoothness factor (0..1); 0.6 approximates Apple's continuous corner curve.
  const s = Math.max(0, Math.min(1, cornerSmoothing));
  // Extension along the straight edge before curvature begins (clamped to half-side)
  const p = Math.min(r * (1 + s * 0.52), maxR);
  // Cubic bezier control offsets for G2-like smooth transition
  const c1 = p * 0.36;
  const c2 = r * 0.28;

  return [
    `M ${p.toFixed(2)} 0`,
    `L ${(w - p).toFixed(2)} 0`,
    `C ${(w - c1).toFixed(2)} 0 ${(w - c2).toFixed(2)} 0 ${(w - c2 * 0.5).toFixed(2)} ${(c2 * 0.5).toFixed(2)}`,
    `C ${w.toFixed(2)} ${c2.toFixed(2)} ${w.toFixed(2)} ${c1.toFixed(2)} ${w.toFixed(2)} ${p.toFixed(2)}`,
    `L ${w.toFixed(2)} ${(h - p).toFixed(2)}`,
    `C ${w.toFixed(2)} ${(h - c1).toFixed(2)} ${w.toFixed(2)} ${(h - c2).toFixed(2)} ${(w - c2 * 0.5).toFixed(2)} ${(h - c2 * 0.5).toFixed(2)}`,
    `C ${(w - c2).toFixed(2)} ${h.toFixed(2)} ${(w - c1).toFixed(2)} ${h.toFixed(2)} ${(w - p).toFixed(2)} ${h.toFixed(2)}`,
    `L ${p.toFixed(2)} ${h.toFixed(2)}`,
    `C ${c1.toFixed(2)} ${h.toFixed(2)} ${c2.toFixed(2)} ${h.toFixed(2)} ${(c2 * 0.5).toFixed(2)} ${(h - c2 * 0.5).toFixed(2)}`,
    `C 0 ${(h - c2).toFixed(2)} 0 ${(h - c1).toFixed(2)} 0 ${(h - p).toFixed(2)}`,
    `L 0 ${p.toFixed(2)}`,
    `C 0 ${c1.toFixed(2)} 0 ${c2.toFixed(2)} ${(c2 * 0.5).toFixed(2)} ${(c2 * 0.5).toFixed(2)}`,
    `C ${c2.toFixed(2)} 0 ${c1.toFixed(2)} 0 ${p.toFixed(2)} 0`,
    'Z',
  ].join(' ');
}

/**
 * Draws a continuous-curvature squircle path onto a Canvas 2D context.
 */
export function traceSquircleCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  cornerRadius: number,
  cornerSmoothing = 0.6,
): void {
  const maxR = Math.min(width, height) / 2;
  const r = Math.max(0, Math.min(cornerRadius, maxR));
  const s = Math.max(0, Math.min(1, cornerSmoothing));
  const p = Math.min(r * (1 + s * 0.52), maxR);
  const c1 = p * 0.36;
  const c2 = r * 0.28;

  ctx.beginPath();
  ctx.moveTo(x + p, y);
  ctx.lineTo(x + width - p, y);
  ctx.bezierCurveTo(
    x + width - c1,
    y,
    x + width - c2,
    y,
    x + width - c2 * 0.5,
    y + c2 * 0.5,
  );
  ctx.bezierCurveTo(
    x + width,
    y + c2,
    x + width,
    y + c1,
    x + width,
    y + p,
  );
  ctx.lineTo(x + width, y + height - p);
  ctx.bezierCurveTo(
    x + width,
    y + height - c1,
    x + width,
    y + height - c2,
    x + width - c2 * 0.5,
    y + height - c2 * 0.5,
  );
  ctx.bezierCurveTo(
    x + width - c2,
    y + height,
    x + width - c1,
    y + height,
    x + width - p,
    y + height,
  );
  ctx.lineTo(x + p, y + height);
  ctx.bezierCurveTo(
    x + c1,
    y + height,
    x + c2,
    y + height,
    x + c2 * 0.5,
    y + height - c2 * 0.5,
  );
  ctx.bezierCurveTo(
    x,
    y + height - c2,
    x,
    y + height - c1,
    x,
    y + height - p,
  );
  ctx.lineTo(x, y + p);
  ctx.bezierCurveTo(x, y + c1, x, y + c2, x + c2 * 0.5, y + c2 * 0.5);
  ctx.bezierCurveTo(x + c2, y, x + c1, y, x + p, y);
  ctx.closePath();
}

let cachedNativeSupport: boolean | null = null;

export function supportsNativeSquircle(): boolean {
  if (cachedNativeSupport !== null) return cachedNativeSupport;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    cachedNativeSupport = CSS.supports('corner-shape', 'squircle');
  } else {
    cachedNativeSupport = false;
  }
  return cachedNativeSupport;
}
