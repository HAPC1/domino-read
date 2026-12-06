/**
 * Shared Canvas 2D renderer for DominoRead's Aesop-Nordic Bold Minimalist
 * Mystical Symbols (sculpture-weight geometric celestial & architectural glyphs).
 * Used across 3D Book Covers, Book Spines, and 3D Terracotta/Ceramic Dominoes.
 */

export type MysticGlyphKind =
  | 'eclipse'
  | 'portal'
  | 'oracle'
  | 'monolith'
  | 'cairn'
  | 'solstice';

export const MYSTIC_GLYPH_ORDER: MysticGlyphKind[] = [
  'eclipse',
  'portal',
  'oracle',
  'monolith',
  'cairn',
  'solstice',
];

export function pickMysticGlyph(seed: number): MysticGlyphKind {
  return MYSTIC_GLYPH_ORDER[Math.abs(seed) % MYSTIC_GLYPH_ORDER.length];
}

/**
 * Draws a bold, sculptural minimalist mystical symbol centered at (cx, cy)
 * within a bounding box of `size × size` pixels.
 * Designed for crisp legibility at both hero scale (140px) and colophon scale (24px).
 */
export function drawMysticGlyphCanvas(
  ctx: CanvasRenderingContext2D,
  kind: MysticGlyphKind,
  cx: number,
  cy: number,
  size: number,
  color: string,
  secondaryColor?: string,
): void {
  const r = size * 0.48;
  const accent = secondaryColor ?? color;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  switch (kind) {
    case 'eclipse': {
      // Bold crescent moon embracing a solid vertical monolith & lone star pip
      const moonR = r * 0.74;
      ctx.beginPath();
      ctx.arc(-r * 0.12, 0, moonR, Math.PI * 0.28, Math.PI * 1.72, false);
      ctx.arc(r * 0.14, 0, moonR * 0.72, Math.PI * 1.62, Math.PI * 0.38, true);
      ctx.closePath();
      ctx.fill();

      // Solid sculptural vertical pillar
      ctx.fillRect(r * 0.36, -r * 0.76, r * 0.24, r * 1.52);

      // Lone celestial pip
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(r * 0.04, 0, r * 0.14, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'portal': {
      // Heavy architectural Nordic arch framing a floating dark-sun orb & plinth line
      const archW = r * 1.24;
      const archR = archW / 2;
      const thick = r * 0.22;

      ctx.lineWidth = thick;
      ctx.beginPath();
      ctx.moveTo(-archR + thick / 2, r * 0.78);
      ctx.lineTo(-archR + thick / 2, -r * 0.12);
      ctx.arc(0, -r * 0.12, archR - thick / 2, Math.PI, 0, false);
      ctx.lineTo(archR - thick / 2, r * 0.78);
      ctx.stroke();

      // Heavy threshold bar
      ctx.fillRect(-r * 0.82, r * 0.66, r * 1.64, r * 0.16);

      // Inner suspended celestial disc
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(0, -r * 0.12, r * 0.21, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'oracle': {
      // Sculptural 4-point mystic star nested inside a bold split horizon ring
      const outer = r * 0.88;
      const inner = r * 0.22;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4 - Math.PI / 2;
        const rad = i % 2 === 0 ? outer : inner;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Heavy outer broken orbit arcs
      ctx.lineWidth = r * 0.11;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, Math.PI * 0.18, Math.PI * 0.34);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, Math.PI * 0.66, Math.PI * 0.82);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, Math.PI * 1.18, Math.PI * 1.34);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.72, Math.PI * 1.66, Math.PI * 1.82);
      ctx.stroke();
      break;
    }

    case 'monolith': {
      // DominoRead signature: offset twin geometric slabs + carved celestial pips
      const slabW = r * 0.56;
      const slabH = r * 1.28;
      // Left upright stone slab
      ctx.fillRect(-r * 0.64, -slabH / 2 - r * 0.1, slabW, slabH);
      // Right lowered heavy outline slab
      ctx.lineWidth = r * 0.15;
      ctx.strokeRect(r * 0.08, -slabH / 2 + r * 0.16, slabW, slabH - r * 0.08);
      // Heavy center bar across right slab
      ctx.fillRect(r * 0.08, r * 0.12, slabW, r * 0.12);
      // Top pip on right slab
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(r * 0.08 + slabW / 2, -r * 0.18, r * 0.11, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'cairn': {
      // Zen balanced stone cairn: solid base semi-circle, thick horizon bar, suspended orb
      // Top solid full orb
      ctx.beginPath();
      ctx.arc(0, -r * 0.54, r * 0.28, 0, Math.PI * 2);
      ctx.fill();

      // Middle wide solid lintel bar
      ctx.fillRect(-r * 0.68, -r * 0.12, r * 1.36, r * 0.22);

      // Lower heavy half-circle stone pedestal
      ctx.beginPath();
      ctx.arc(0, r * 0.76, r * 0.6, Math.PI, 0, false);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'solstice': {
      // Bold bisected solar disc: left solid hemisphere, right heavy ring + central axis
      const discR = r * 0.72;
      // Left solid half
      ctx.beginPath();
      ctx.arc(0, 0, discR, Math.PI / 2, (Math.PI * 3) / 2, false);
      ctx.closePath();
      ctx.fill();

      // Right heavy half-ring
      ctx.lineWidth = r * 0.16;
      ctx.beginPath();
      ctx.arc(0, 0, discR - r * 0.08, -Math.PI / 2, Math.PI / 2, false);
      ctx.stroke();

      // Extended vertical meridian spine
      ctx.fillRect(-r * 0.065, -r * 0.92, r * 0.13, r * 1.84);

      // Right inner pip
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(r * 0.3, 0, r * 0.12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }

  ctx.restore();
}
