import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import { playDominoClack } from '../../services/sound';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord } from '../../types/domino';
import { formatRelativeTime } from '../../utils/date';
import { drawMysticGlyphCanvas, pickMysticGlyph } from '../../utils/mysticGlyphs';

interface Bookshelf3DCarouselProps {
  books: BookRecord[];
  activeBookId: string | null;
  darkMode: boolean;
  onOpenBook: (book: BookRecord) => void;
  onSelectBook?: (book: BookRecord) => void;
}

// Editorial Paper Craft & Archival Clothbound Palette (Kinfolk × Aesop × Penguin Clothbound)
interface BookPalette {
  cover: string;
  spine: string;
  ink: string;
  spineInk: string;
  foil: string;
  paperLabel: string;
  labelInk: string;
  ambientLight: string;
  ambientDark: string;
  isLightCover?: boolean;
}

const BOOK_PALETTES: BookPalette[] = [
  {
    cover: '#2b3d33',
    spine: '#202e26',
    ink: '#f2ece0',
    spineInk: '#f2ece0',
    foil: '#dcc9a3',
    paperLabel: '#f6f2ea',
    labelInk: '#1d241f',
    ambientLight: '#f1efe9',
    ambientDark: '#141715',
  }, // Deep Eucalyptus Moss Linen
  {
    cover: '#966540',
    spine: '#794f2f',
    ink: '#faf4ea',
    spineInk: '#faf4ea',
    foil: '#f0dfc4',
    paperLabel: '#f8f4ec',
    labelInk: '#2f2116',
    ambientLight: '#f4f0e8',
    ambientDark: '#181411',
  }, // Raw Caramel Kraft Cloth
  {
    cover: '#263547',
    spine: '#1c2836',
    ink: '#f0e9dc',
    spineInk: '#f0e9dc',
    foil: '#dfd0b2',
    paperLabel: '#f5f2ec',
    labelInk: '#1b2531',
    ambientLight: '#eff0ec',
    ambientDark: '#121519',
  }, // Nordic Slate Indigo
  {
    cover: '#ebe5d9',
    spine: '#2e2a26',
    ink: '#1d1a17',
    spineInk: '#f1ebe0',
    foil: '#7d6245',
    paperLabel: '#f8f5ef',
    labelInk: '#1d1a17',
    ambientLight: '#f3f0ea',
    ambientDark: '#171513',
    isLightCover: true,
  }, // Pale Cotton Plaster (Espresso Spine)
  {
    cover: '#8c4e3f',
    spine: '#6d3b2f',
    ink: '#f8f0e6',
    spineInk: '#f8f0e6',
    foil: '#ecd8bc',
    paperLabel: '#f7f2ea',
    labelInk: '#331d17',
    ambientLight: '#f3efea',
    ambientDark: '#1a1412',
  }, // Smoked Terracotta Clay
  {
    cover: '#32302d',
    spine: '#242220',
    ink: '#efe9dd',
    spineInk: '#efe9dd',
    foil: '#d8c5a3',
    paperLabel: '#f6f2eb',
    labelInk: '#1e1c1a',
    ambientLight: '#f1efe9',
    ambientDark: '#141312',
  }, // Basalt Stone Charcoal
];

function hashBookId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function getBookPalette(id: string, indexFallback = 0): BookPalette {
  return BOOK_PALETTES[(hashBookId(id) + indexFallback) % BOOK_PALETTES.length];
}

const SERIF_FONT =
  '"Iowan Old Style", "Palatino Linotype", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif';
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';

/**
 * Generates a shared seamless cross-hatch woven linen / cotton-rag bump map
 * so raking museum light reveals authentic fabric warp & weft threads.
 */
function createLinenBumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);

    // Deterministic LCG PRNG for organic cotton-linen irregularity
    let seed = 133791;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    // Warp (horizontal) & weft (vertical) interlaced linen threads
    for (let y = 0; y < size; y += 3) {
      const shade = Math.round(118 + rand() * 24);
      ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, 0.52)`;
      ctx.fillRect(0, y, size, 1.5);
    }
    for (let x = 0; x < size; x += 3) {
      const shade = Math.round(112 + rand() * 30);
      ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, 0.48)`;
      ctx.fillRect(x, 0, 1.5, size);
    }

    // Subtle slub threads (natural linen thickening) & cotton flecks
    for (let i = 0; i < 650; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const isHoriz = rand() > 0.5;
      const len = 3 + Math.floor(rand() * 14);
      const v = rand() > 0.5 ? 168 : 92;
      ctx.fillStyle = `rgba(${v}, ${v}, ${v}, 0.24)`;
      if (isHoriz) ctx.fillRect(x, y, len, 1);
      else ctx.fillRect(x, y, 1, len);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.2, 4.6);
  return tex;
}

/** Paint subtle cloth fibers & organic paper warmth onto a 2D canvas */
function paintWovenClothGrain(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  seedInit: number,
  isLight: boolean,
) {
  let seed = seedInit || 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  ctx.save();
  // Fine horizontal/vertical weave sheen
  for (let y = 0; y < h; y += 4) {
    ctx.fillStyle = isLight
      ? `rgba(74, 58, 42, ${0.014 + rand() * 0.018})`
      : `rgba(255, 248, 236, ${0.016 + rand() * 0.02})`;
    ctx.fillRect(0, y, w, 1);
  }
  for (let x = 0; x < w; x += 5) {
    ctx.fillStyle = isLight
      ? `rgba(64, 50, 36, ${0.01 + rand() * 0.014})`
      : `rgba(0, 0, 0, ${0.025 + rand() * 0.028})`;
    ctx.fillRect(x, 0, 1, h);
  }
  // Tiny cotton rag specks
  for (let i = 0; i < 420; i++) {
    const x = rand() * w;
    const y = rand() * h;
    ctx.fillStyle =
      rand() > 0.5
        ? isLight
          ? 'rgba(90, 72, 52, 0.05)'
          : 'rgba(255, 248, 235, 0.055)'
        : 'rgba(0, 0, 0, 0.05)';
    ctx.fillRect(x, y, 1.4, 1.4);
  }
  ctx.restore();
}

/** Draw letterpress-debossed text (1px inner dark depression + crisp ink/foil face) */
function drawLetterpressText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  darkBase: boolean,
) {
  ctx.save();
  ctx.fillStyle = darkBase ? 'rgba(0, 0, 0, 0.42)' : 'rgba(255, 252, 245, 0.72)';
  ctx.fillText(text, x, y + (darkBase ? -1.2 : 1.2));
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

const ROMAN_NUMERALS = [
  'I',
  'II',
  'III',
  'IV',
  'V',
  'VI',
  'VII',
  'VIII',
  'IX',
  'X',
  'XI',
  'XII',
];

function toRoman(n: number): string {
  return ROMAN_NUMERALS[n % ROMAN_NUMERALS.length] ?? String(n + 1).padStart(2, '0');
}

/**
 * Samples the left edge of a real book cover image (where a physical hardcover
 * wraps onto the spine) to generate a bespoke matching spine color & contrast ink.
 */
function sampleSpineFromCoverImage(
  img: HTMLImageElement,
): { spine: string; spineInk: string; backColor: string } | null {
  try {
    const c = document.createElement('canvas');
    c.width = 24;
    c.height = 36;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 24, 36);
    // Sample left 4px strip (wrap edge)
    const data = ctx.getImageData(0, 2, 4, 32).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      count++;
    }
    if (count === 0) return null;
    r = Math.round(r / count);
    g = Math.round(g / count);
    b = Math.round(b / count);

    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const spineInk = luminance > 0.62 ? '#18181b' : '#f8f8f6';
    const spine = `rgb(${r}, ${g}, ${b})`;
    const backColor = `rgb(${Math.max(0, Math.round(r * 0.84))}, ${Math.max(
      0,
      Math.round(g * 0.84),
    )}, ${Math.max(0, Math.round(b * 0.84))})`;
    return { spine, spineInk, backColor };
  } catch {
    return null;
  }
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines) return lines;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

function createProceduralCoverTextures(
  book: BookRecord,
  palette: BookPalette,
  bookNumber: number,
  compact: boolean,
  anisotropy: number,
): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const scale = compact ? 0.65 : 1;
  const w = 512;
  const h = 740;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');

  // Paired roughness map: matte woven linen = #ececec (~0.92), bold symbol/foil = #343434 (~0.20)
  const rCanvas = document.createElement('canvas');
  rCanvas.width = Math.round(w * scale);
  rCanvas.height = Math.round(h * scale);
  const rCtx = rCanvas.getContext('2d');

  if (ctx && rCtx) {
    ctx.scale(scale, scale);
    rCtx.scale(scale, scale);

    const hash = hashBookId(book.id);
    const layoutVariant = (hash + bookNumber) % 3;
    const glyphKind = pickMysticGlyph(hash + bookNumber);
    const darkCloth = !palette.isLightCover;
    const roman = toRoman(bookNumber);

    // 1. Base woven bookcloth fill & pale Nordic skylight falloff
    ctx.fillStyle = palette.cover;
    ctx.fillRect(0, 0, w, h);

    rCtx.fillStyle = '#ececec';
    rCtx.fillRect(0, 0, w, h);

    paintWovenClothGrain(ctx, w, h, hash, !darkCloth);

    const lightGrad = ctx.createLinearGradient(0, 0, w, h);
    lightGrad.addColorStop(
      0,
      darkCloth ? 'rgba(255,252,244,0.1)' : 'rgba(255,254,250,0.42)',
    );
    lightGrad.addColorStop(0.55, 'rgba(0,0,0,0)');
    lightGrad.addColorStop(
      1,
      darkCloth ? 'rgba(0,0,0,0.22)' : 'rgba(54,44,34,0.07)',
    );
    ctx.fillStyle = lightGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. Physical French-groove hinge crease along spine edge
    const hinge = ctx.createLinearGradient(0, 0, 34, 0);
    hinge.addColorStop(0, 'rgba(0,0,0,0.34)');
    hinge.addColorStop(0.32, 'rgba(0,0,0,0.1)');
    hinge.addColorStop(0.54, 'rgba(0,0,0,0.24)');
    hinge.addColorStop(0.64, 'rgba(255,250,240,0.14)');
    hinge.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = hinge;
    ctx.fillRect(0, 0, 34, h);

    const contentCx = (34 + w) / 2;

    if (layoutVariant === 0) {
      // STYLE 0: Nordic Monolith Monograph — Huge Bold Sculptural Mystical Symbol + Minimal Editorial Foot
      // Top quiet Roman folio mark & format
      ctx.font = `500 13px ${MONO_FONT}`;
      ctx.fillStyle = palette.foil;
      ctx.globalAlpha = 0.72;
      ctx.textAlign = 'left';
      ctx.fillText(roman, 62, 64);
      ctx.textAlign = 'right';
      ctx.fillText(book.format.toUpperCase(), w - 44, 64);
      ctx.globalAlpha = 1;

      // Commanding centered sculptural bold mystical symbol with subtle deboss shadow
      drawMysticGlyphCanvas(
        ctx,
        glyphKind,
        contentCx,
        244 - 2,
        178,
        darkCloth ? 'rgba(0,0,0,0.34)' : 'rgba(255,252,246,0.7)',
      );
      drawMysticGlyphCanvas(
        ctx,
        glyphKind,
        contentCx,
        244,
        178,
        darkCloth ? palette.foil : palette.ink,
        darkCloth ? palette.ink : palette.foil,
      );
      // Satin sheen on the bold glyph
      drawMysticGlyphCanvas(rCtx, glyphKind, contentCx, 244, 178, '#363636', '#363636');

      // Single stark Nordic hairline rule
      ctx.fillStyle = palette.foil;
      ctx.globalAlpha = 0.36;
      ctx.fillRect(62, 404, w - 106, 1.2);
      ctx.globalAlpha = 1;

      // Editorial Serif Title left-aligned (Aesop gallery quietness)
      ctx.textAlign = 'left';
      ctx.font = `600 40px ${SERIF_FONT}`;
      rCtx.textAlign = 'left';
      rCtx.font = `600 40px ${SERIF_FONT}`;
      rCtx.fillStyle = '#3a3a3a';
      const lines = wrapText(ctx, book.title, w - 110, 3);
      let ty = 468;
      for (const line of lines) {
        drawLetterpressText(ctx, line, 62, ty, palette.ink, darkCloth);
        rCtx.fillText(line, 62, ty);
        ty += 54;
      }

      // Quiet author footer
      ctx.font = `500 20px ${SERIF_FONT}`;
      ctx.fillStyle = palette.foil;
      ctx.globalAlpha = 0.8;
      ctx.fillText((book.author || 'DominoRead').slice(0, 24), 62, h - 52);
      ctx.globalAlpha = 1;
    } else if (layoutVariant === 1) {
      // STYLE 1: Aesop Apothecary Cotton Band × Embossed Upper Mystical Totem
      // Upper quiet linen field with sculptural bold mystical glyph
      drawMysticGlyphCanvas(
        ctx,
        glyphKind,
        contentCx,
        186 - 2,
        136,
        darkCloth ? 'rgba(0,0,0,0.32)' : 'rgba(255,252,246,0.68)',
      );
      drawMysticGlyphCanvas(
        ctx,
        glyphKind,
        contentCx,
        186,
        136,
        darkCloth ? palette.foil : palette.ink,
        darkCloth ? palette.ink : palette.foil,
      );
      drawMysticGlyphCanvas(rCtx, glyphKind, contentCx, 186, 136, '#363636', '#363636');

      // Clean Aesop-inspired pale unbleached cotton horizontal band (zero ornate borders)
      const by = 336;
      const bh = 278;
      ctx.save();
      ctx.shadowColor = 'rgba(18, 14, 10, 0.24)';
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 5;
      ctx.fillStyle = palette.paperLabel;
      ctx.fillRect(0, by, w, bh);
      ctx.restore();

      // Re-apply subtle spine hinge shadow across cotton band
      const bandCrease = ctx.createLinearGradient(0, 0, 34, 0);
      bandCrease.addColorStop(0, 'rgba(30,22,14,0.22)');
      bandCrease.addColorStop(0.54, 'rgba(30,22,14,0.12)');
      bandCrease.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bandCrease;
      ctx.fillRect(0, by, 34, bh);

      rCtx.fillStyle = '#dcdcdc';
      rCtx.fillRect(0, by, w, bh);

      // Clean Roman index + format top of band
      ctx.textAlign = 'left';
      ctx.font = `500 13px ${MONO_FONT}`;
      ctx.fillStyle = 'rgba(34, 30, 26, 0.52)';
      ctx.fillText(`${roman}  ·  ${book.format.toUpperCase()}`, 62, by + 44);

      // Single thin Swiss-Nordic rule inside band
      ctx.fillStyle = 'rgba(34, 30, 26, 0.16)';
      ctx.fillRect(62, by + 62, w - 106, 1);

      // Crisp dark ink Serif Title
      ctx.font = `600 38px ${SERIF_FONT}`;
      const lines = wrapText(ctx, book.title, w - 112, 3);
      let ty = by + 118;
      for (const line of lines) {
        drawLetterpressText(ctx, line, 62, ty, palette.labelInk, false);
        ty += 50;
      }

      // Author at band bottom
      ctx.font = `500 19px ${SERIF_FONT}`;
      ctx.fillStyle = 'rgba(34, 30, 26, 0.66)';
      ctx.fillText((book.author || 'DominoRead').slice(0, 24), 62, by + bh - 28);
    } else {
      // STYLE 2: Split Pale Stone Plinth × Pitch-Ink Bold Mystical Symbol (Architectural Contrast)
      const splitY = 408;

      // Upper pale raw cotton plaster field
      ctx.fillStyle = palette.paperLabel;
      ctx.fillRect(0, 0, w, splitY);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, splitY);
      ctx.clip();
      paintWovenClothGrain(ctx, w, h, hash + 51, true);
      ctx.restore();
      rCtx.fillStyle = '#dddddd';
      rCtx.fillRect(0, 0, w, splitY);

      // Re-apply left hinge shading over upper plaster half
      const topCrease = ctx.createLinearGradient(0, 0, 34, 0);
      topCrease.addColorStop(0, 'rgba(30,22,14,0.2)');
      topCrease.addColorStop(0.54, 'rgba(30,22,14,0.1)');
      topCrease.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = topCrease;
      ctx.fillRect(0, 0, 34, splitY);

      // Pitch-ink sculptural bold mystical symbol dominating the pale upper canvas
      drawMysticGlyphCanvas(
        ctx,
        glyphKind,
        contentCx,
        208,
        168,
        '#1c1a18',
        palette.cover === '#eae1d1' ? '#8f6942' : palette.cover,
      );
      drawMysticGlyphCanvas(rCtx, glyphKind, contentCx, 208, 168, '#464646', '#464646');

      // Lower deep linen title plinth (always high contrast even for light-cover palette)
      const lowerBg = darkCloth ? palette.cover : '#2b2724';
      const lowerInk = darkCloth ? palette.ink : '#f3ece0';
      const lowerSub = darkCloth ? palette.foil : '#d5c09b';
      ctx.fillStyle = lowerBg;
      ctx.fillRect(0, splitY, w, h - splitY);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, splitY, w, h - splitY);
      ctx.clip();
      paintWovenClothGrain(ctx, w, h, hash + 91, false);
      ctx.restore();
      ctx.fillStyle = hinge;
      ctx.fillRect(0, splitY, 34, h - splitY);

      // Minimal Roman index top-right of lower plinth
      ctx.textAlign = 'right';
      ctx.font = `500 14px ${MONO_FONT}`;
      ctx.fillStyle = lowerSub;
      ctx.globalAlpha = 0.72;
      ctx.fillText(roman, w - 44, splitY + 46);
      ctx.globalAlpha = 1;

      // Crisp left-aligned serif title
      ctx.textAlign = 'left';
      ctx.font = `600 38px ${SERIF_FONT}`;
      rCtx.textAlign = 'left';
      rCtx.font = `600 38px ${SERIF_FONT}`;
      rCtx.fillStyle = '#3a3a3a';
      const lines = wrapText(ctx, book.title, w - 116, 3);
      let ty = splitY + 96;
      for (const line of lines) {
        drawLetterpressText(ctx, line, 62, ty, lowerInk, true);
        rCtx.fillText(line, 62, ty);
        ty += 52;
      }

      ctx.font = `500 19px ${SERIF_FONT}`;
      ctx.fillStyle = lowerSub;
      ctx.globalAlpha = 0.82;
      ctx.fillText((book.author || 'DominoRead').slice(0, 24), 62, h - 46);
      ctx.globalAlpha = 1;
    }

    ctx.textAlign = 'left';
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.anisotropy = anisotropy;

  return { map, roughnessMap };
}

function createSpineTexture(
  book: BookRecord,
  palette: BookPalette,
  compact: boolean,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const scale = compact ? 0.65 : 1;
  const w = 160;
  const h = 740;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.scale(scale, scale);
    const hash = hashBookId(book.id);
    const glyphKind = pickMysticGlyph(hash);

    ctx.fillStyle = palette.spine;
    ctx.fillRect(0, 0, w, h);

    paintWovenClothGrain(ctx, w, h, hash + 19, false);

    // Cylindrical book-spine shading + crisp hinge shoulders
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0.34)');
    grad.addColorStop(0.1, 'rgba(255,250,242,0.14)');
    grad.addColorStop(0.28, 'rgba(255,250,242,0.05)');
    grad.addColorStop(0.8, 'rgba(0,0,0,0.04)');
    grad.addColorStop(0.92, 'rgba(0,0,0,0.18)');
    grad.addColorStop(1, 'rgba(0,0,0,0.36)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle woven cotton headband strips at very top & bottom edges
    ctx.fillStyle = 'rgba(244, 238, 228, 0.2)';
    ctx.fillRect(10, 0, w - 20, 10);
    ctx.fillRect(10, h - 10, w - 20, 10);

    // Vertical author imprint (quiet Nordic upper spine)
    ctx.save();
    ctx.translate(80, 106);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = palette.foil;
    ctx.globalAlpha = 0.72;
    ctx.font = `500 15px ${SERIF_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const shortAuthor = (book.author || book.format.toUpperCase()).slice(0, 12);
    ctx.fillText(shortAuthor, 0, 0);
    ctx.restore();

    // Vertical editorial serif title with subtle letterpress deboss
    ctx.save();
    ctx.translate(80, 368);
    ctx.rotate(Math.PI / 2);
    ctx.font = `600 26px ${SERIF_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const shortTitle =
      book.title.length > 16 ? `${book.title.slice(0, 15)}…` : book.title;
    drawLetterpressText(ctx, shortTitle, 0, 0, palette.spineInk, true);
    ctx.restore();

    // Bold minimalist mystical symbol stamped cleanly at spine foot
    drawMysticGlyphCanvas(
      ctx,
      glyphKind,
      80,
      h - 72,
      46,
      palette.foil,
      palette.spineInk,
    );
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function createPageEdgeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Warm unbleached cotton page-block
    ctx.fillStyle = '#ece4d4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle edge aging towards front/back covers
    const edgeGrad = ctx.createLinearGradient(0, 0, canvas.width, 0);
    edgeGrad.addColorStop(0, 'rgba(64, 50, 36, 0.16)');
    edgeGrad.addColorStop(0.14, 'rgba(255, 250, 240, 0.08)');
    edgeGrad.addColorStop(0.86, 'rgba(255, 250, 240, 0.08)');
    edgeGrad.addColorStop(1, 'rgba(64, 50, 36, 0.16)');
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Layered signatures / page striations
    for (let x = 2; x < canvas.width; x += 3) {
      const strong = x % 12 === 0;
      ctx.fillStyle = strong
        ? 'rgba(58, 46, 34, 0.11)'
        : 'rgba(58, 46, 34, 0.04)';
      ctx.fillRect(x, 0, strong ? 1.3 : 0.9, canvas.height);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftShadowTexture(darkMode: boolean, tight = false): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      128,
      64,
      tight ? 8 : 14,
      128,
      64,
      tight ? 118 : 124,
    );
    const alpha = darkMode ? (tight ? 0.58 : 0.36) : tight ? 0.24 : 0.11;
    // Warm architectural umber contact shadow (never cold pure black)
    grad.addColorStop(0, `rgba(42, 32, 22, ${alpha})`);
    grad.addColorStop(0.45, `rgba(42, 32, 22, ${alpha * 0.48})`);
    grad.addColorStop(1, 'rgba(42, 32, 22, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 128);
  }
  return new THREE.CanvasTexture(canvas);
}

/**
 * Pure CSS 3D (preserve-3d) Cinema-Scale Fallback Carousel.
 * Automatically activates if WebGL is unavailable or loses context on any tablet/WebView.
 */
function Css3DFallbackStage({
  books,
  focusedIndex,
  onFocus,
  onOpenBook,
}: {
  books: BookRecord[];
  focusedIndex: number;
  onFocus: (idx: number) => void;
  onOpenBook: (book: BookRecord) => void;
}) {
  const touchStartX = useRef<number | null>(null);

  return (
    <div
      className="relative w-full h-full flex items-center justify-center overflow-hidden touch-pan-y"
      style={{ perspective: '1400px' }}
      onPointerDown={(e) => {
        touchStartX.current = e.clientX;
      }}
      onPointerUp={(e) => {
        if (touchStartX.current === null) return;
        const dx = e.clientX - touchStartX.current;
        touchStartX.current = null;
        if (dx > 40) onFocus(focusedIndex - 1);
        else if (dx < -40) onFocus(focusedIndex + 1);
      }}
    >
      <div
        className="relative w-full h-full flex items-center justify-center"
        style={{ transformStyle: 'preserve-3d' }}
      >
        {books.map((book, idx) => {
          const offset = idx - focusedIndex;
          if (Math.abs(offset) > 5) return null;
          const palette = getBookPalette(book.id);
          const isCenter = offset === 0;
          const tx = isCenter
            ? 0
            : offset < 0
              ? -185 + (offset + 1) * 74
              : 185 + (offset - 1) * 74;

          return (
            <button
              key={book.id}
              type="button"
              onClick={() => (isCenter ? onOpenBook(book) : onFocus(idx))}
              className="absolute transition-all duration-500 ease-out focus:outline-none"
              style={{
                width: isCenter ? 'min(62vw, 290px)' : '66px',
                height: 'min(64dvh, 430px)',
                transform: `translate3d(${tx}px, 0px, ${isCenter ? 50 : -Math.abs(offset) * 16}px) rotateY(${
                  isCenter ? 0 : offset < 0 ? 16 : -16
                }deg)`,
                zIndex: 20 - Math.abs(offset),
              }}
            >
              {isCenter ? (
                <div
                  className="w-full h-full rounded-[16px] overflow-hidden border flex flex-col justify-between p-6 text-left"
                  style={{
                    backgroundColor: palette.cover,
                    color: palette.ink,
                    borderColor: 'var(--border-strong)',
                    boxShadow: '0 28px 54px -18px rgba(24,24,27,0.22)',
                  }}
                >
                  {book.coverDataUrl ? (
                    <img
                      src={book.coverDataUrl}
                      alt={book.title}
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  ) : (
                    <>
                      <div className="space-y-3">
                        <span className="text-[11px] font-mono uppercase opacity-55">
                          {book.format}
                        </span>
                        <div className="text-xl font-bold leading-snug line-clamp-3">
                          {book.title}
                        </div>
                      </div>
                      <div className="flex items-end justify-between gap-2">
                        <span className="text-xs opacity-70 truncate">
                          {book.author || '本地藏书'}
                        </span>
                        <span
                          className="w-7 h-4 rounded-[5px] shrink-0"
                          style={{ backgroundColor: palette.spine }}
                        />
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div
                  className="w-full h-full rounded-[10px] flex flex-col items-center justify-between py-5 px-1.5 overflow-hidden border"
                  style={{
                    backgroundColor: palette.spine,
                    color: palette.spineInk,
                    borderColor: 'rgba(0,0,0,0.08)',
                    boxShadow: '0 14px 28px -12px rgba(24,24,27,0.2)',
                  }}
                >
                  <span className="text-[10px] font-mono opacity-65">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span
                    className="text-xs font-semibold tracking-wide truncate max-h-[65%]"
                    style={{ writingMode: 'vertical-rl' }}
                  >
                    {book.title}
                  </span>
                  <span className="w-2 h-2 rounded-full bg-current opacity-80" />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function Bookshelf3DCarousel({
  books,
  activeBookId,
  darkMode,
  onOpenBook,
  onSelectBook,
}: Bookshelf3DCarouselProps) {
  const { setShelfStatusLabel } = useAppStore();
  const initialIdx = Math.max(
    0,
    books.findIndex((b) => b.id === activeBookId),
  );
  const [focusedIndex, setFocusedIndex] = useState(initialIdx);
  const [useCssFallback, setUseCssFallback] = useState(false);
  const [opening, setOpening] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef(focusedIndex);
  const openingRef = useRef(opening);
  const booksRef = useRef(books);
  const onOpenBookRef = useRef(onOpenBook);
  const onSelectBookRef = useRef(onSelectBook);
  const wakeLoopRef = useRef<() => void>(() => {});
  const openTimerRef = useRef<number | null>(null);

  focusedRef.current = focusedIndex;
  openingRef.current = opening;
  booksRef.current = books;
  onOpenBookRef.current = onOpenBook;
  onSelectBookRef.current = onSelectBook;

  useEffect(() => {
    return () => {
      if (openTimerRef.current) {
        window.clearTimeout(openTimerRef.current);
      }
    };
  }, []);

  // Sync live index into Dynamic Island status label
  useEffect(() => {
    if (books.length > 0) {
      const idx = Math.min(focusedIndex + 1, books.length);
      setShelfStatusLabel(
        `书廊 · ${String(idx).padStart(2, '0')}/${String(books.length).padStart(2, '0')}`,
      );
    } else {
      setShelfStatusLabel('书廊');
    }
  }, [focusedIndex, books.length, setShelfStatusLabel]);

  useEffect(() => {
    if (focusedIndex >= books.length && books.length > 0) {
      setFocusedIndex(books.length - 1);
    }
  }, [books.length, focusedIndex]);

  const triggerOpenBook = useCallback((book: BookRecord) => {
    if (openingRef.current) return;
    playDominoClack(6);
    setOpening(true);
    openingRef.current = true;
    wakeLoopRef.current();
    if (openTimerRef.current) window.clearTimeout(openTimerRef.current);
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      onOpenBookRef.current(book);
    }, 290);
  }, []);

  const goTo = useCallback(
    (nextIdx: number) => {
      if (books.length === 0 || openingRef.current) return;
      const clamped = Math.max(0, Math.min(books.length - 1, nextIdx));
      if (clamped !== focusedRef.current) {
        playDominoClack(clamped);
        setFocusedIndex(clamped);
        wakeLoopRef.current();
        onSelectBookRef.current?.(books[clamped]);
      }
    },
    [books],
  );

  // Keyboard navigation (ignore when any dialog is open or focus is inside an interactive control)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) {
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(activeEl.tagName) ||
          activeEl.isContentEditable ||
          activeEl.getAttribute('role') === 'button')
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goTo(focusedRef.current - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goTo(focusedRef.current + 1);
      } else if (e.key === 'Enter') {
        const cur = booksRef.current[focusedRef.current];
        if (cur) triggerOpenBook(cur);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goTo, triggerOpenBook]);

  // Three.js full-viewport cinema-scale scene
  useEffect(() => {
    if (useCssFallback) return;
    const container = containerRef.current;
    if (!container || books.length === 0) return;

    const isTouchOrCompact =
      window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 1024;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isTouchOrCompact,
        alpha: true,
        powerPreference: 'default',
        preserveDrawingBuffer: true,
      });
    } catch {
      setUseCssFallback(true);
      return;
    }

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 100);

    // Cinema-scale framing: centered book fills ~64%–70% of viewport height
    const bookW = 2.18;
    const bookH = 3.16;
    const updateCameraDistance = (w: number, h: number) => {
      const aspect = w / Math.max(1, h);
      // Calculate exact distance so bookH occupies ~65% of screen height
      const fovRad = (camera.fov * Math.PI) / 180;
      const idealZForHeight = bookH / (2 * Math.tan(fovRad / 2) * 0.64) + 0.85;
      // On narrow portrait phones, ensure full centered cover width still fits cleanly
      const idealZForWidth =
        aspect < 0.75
          ? bookW / (2 * Math.tan(fovRad / 2) * aspect * 0.62) + 0.85
          : 0;
      camera.position.set(0, 0.12, Math.max(idealZForHeight, idealZForWidth));
      camera.lookAt(0, -0.02, 0);
    };
    updateCameraDistance(width, height);

    const maxDpr = isTouchOrCompact ? 1.5 : 2;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = darkMode ? 0.98 : 1.06;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const maxAnisotropy = Math.min(
      isTouchOrCompact ? 2 : 6,
      renderer.capabilities.getMaxAnisotropy(),
    );

    // Soft architectural IBL so satin foil stamping & linen weave catch warm skylight
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmremGenerator.fromScene(roomEnv, 0.045);
    scene.environment = envRT.texture;
    scene.environmentIntensity = darkMode ? 0.28 : 0.44;
    roomEnv.dispose();
    pmremGenerator.dispose();

    const hemiLight = new THREE.HemisphereLight(
      0xfff9ef,
      darkMode ? 0x201c18 : 0xdccfb9,
      darkMode ? 0.92 : 1.24,
    );
    hemiLight.position.set(0, 9, 2);
    scene.add(hemiLight);

    // Warm afternoon museum clerestory key light (angled from upper-left to match window slats)
    const keyLight = new THREE.DirectionalLight(0xfff3de, darkMode ? 1.32 : 1.54);
    keyLight.position.set(-4.2, 7.6, 6.4);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xf3e8d8, darkMode ? 0.42 : 0.46);
    rimLight.position.set(4.8, 3.0, -3.6);
    scene.add(rimLight);

    // Wide ambient plinth wash beneath the row
    const shadowTex = createSoftShadowTexture(darkMode, false);
    const floorGeo = new THREE.PlaneGeometry(14.5, 4.8);
    const floorMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -bookH / 2 - 0.045, 0.2);
    scene.add(floor);

    // Shared tight contact shadow texture + woven linen bump maps
    const contactShadowTex = createSoftShadowTexture(darkMode, true);
    const contactShadowGeo = new THREE.PlaneGeometry(2.55, 1.05);
    const contactShadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
    });

    const linenBumpCoverTex = createLinenBumpTexture();
    const linenBumpSpineTex = linenBumpCoverTex.clone();
    linenBumpSpineTex.repeat.set(1.1, 4.6);
    linenBumpSpineTex.needsUpdate = true;

    const pageTex = createPageEdgeTexture();
    const disposables: Array<{ dispose: () => void }> = [
      envRT,
      shadowTex,
      floorGeo,
      floorMat,
      contactShadowTex,
      contactShadowGeo,
      contactShadowMat,
      linenBumpCoverTex,
      linenBumpSpineTex,
      pageTex,
    ];
    const bookMeshes: THREE.Mesh[] = [];
    const bookShadowMeshes: THREE.Mesh[] = [];
    const textureLoader = new THREE.TextureLoader();
    let isDisposed = false;

    const spineGap = 0.68;
    const centerSideGap = 1.84;

    try {
      books.forEach((book, idx) => {
        const palette = getBookPalette(book.id, idx);
        const thickness = Math.max(
          0.38,
          Math.min(0.6, 0.38 + (book.totalChars / 180000) * 0.22),
        );

        const geo = new THREE.BoxGeometry(bookW, bookH, thickness);
        let spineTex = createSpineTexture(
          book,
          palette,
          isTouchOrCompact,
          maxAnisotropy,
        );
        // Skip expensive 512x740 procedural cover + roughness canvas baking when coverDataUrl is present
        let frontTex: THREE.Texture | null = null;
        let frontRoughTex: THREE.Texture | null = null;
        if (!book.coverDataUrl) {
          const proceduralCover = createProceduralCoverTextures(
            book,
            palette,
            idx,
            isTouchOrCompact,
            maxAnisotropy,
          );
          frontTex = proceduralCover.map;
          frontRoughTex = proceduralCover.roughnessMap;
        }

        const frontMat = new THREE.MeshStandardMaterial({
          color: book.coverDataUrl ? new THREE.Color(palette.cover) : 0xffffff,
          map: frontTex,
          roughnessMap: frontRoughTex,
          bumpMap: linenBumpCoverTex,
          bumpScale: book.coverDataUrl ? 0.009 : 0.018,
          roughness: book.coverDataUrl ? 0.72 : 0.96,
          metalness: book.coverDataUrl ? 0.04 : 0.14,
        });

        const spineMat = new THREE.MeshStandardMaterial({
          map: spineTex,
          bumpMap: linenBumpSpineTex,
          bumpScale: 0.017,
          roughness: 0.86,
          metalness: 0.08,
        });
        const backMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(palette.spine).multiplyScalar(0.88),
          bumpMap: linenBumpCoverTex,
          bumpScale: 0.016,
          roughness: 0.9,
          metalness: 0.04,
        });

        if (book.coverDataUrl) {
          textureLoader.load(book.coverDataUrl, (loaded) => {
            if (isDisposed) {
              loaded.dispose();
              return;
            }
            loaded.colorSpace = THREE.SRGBColorSpace;
            loaded.anisotropy = maxAnisotropy;
            frontTex?.dispose();
            frontRoughTex?.dispose();
            frontRoughTex = null;
            frontTex = loaded;
            frontMat.color.setHex(0xffffff);
            frontMat.map = loaded;
            frontMat.roughnessMap = null;
            frontMat.roughness = 0.72;
            frontMat.metalness = 0.04;
            frontMat.bumpScale = 0.009;
            frontMat.needsUpdate = true;
            disposables.push(loaded);

            // Auto-match physical spine & back cover color to the real cover art!
            const imgEl = loaded.image as HTMLImageElement | undefined;
            if (imgEl) {
              const sampled = sampleSpineFromCoverImage(imgEl);
              if (sampled) {
                const matchedSpineTex = createSpineTexture(
                  book,
                  { ...palette, spine: sampled.spine, spineInk: sampled.spineInk },
                  isTouchOrCompact,
                  maxAnisotropy,
                );
                spineTex.dispose();
                spineTex = matchedSpineTex;
                spineMat.map = matchedSpineTex;
                spineMat.needsUpdate = true;
                backMat.color = new THREE.Color(sampled.backColor);
                backMat.needsUpdate = true;
                disposables.push(matchedSpineTex);
              }
            }
            wakeLoopRef.current();
          });
        }
        const pageMat = new THREE.MeshStandardMaterial({
          map: pageTex,
          roughness: 0.94,
          metalness: 0,
        });

        const mats = [pageMat, spineMat, pageMat, pageMat, frontMat, backMat];
        const mesh = new THREE.Mesh(geo, mats);
        mesh.userData = { bookIndex: idx };

        const contactShadow = new THREE.Mesh(contactShadowGeo, contactShadowMat);
        contactShadow.rotation.x = -Math.PI / 2;

        const offset = idx - focusedRef.current;
        if (offset === 0) {
          mesh.position.set(0, 0.04, 0.85);
          mesh.rotation.set(0, 0, 0);
          contactShadow.position.set(0, -bookH / 2 - 0.025, 0.85);
          contactShadow.scale.set(1.06, 1.0, 1);
        } else if (offset < 0) {
          const sx = -centerSideGap + (offset + 1) * spineGap;
          const sz = -0.2 - Math.abs(offset) * 0.035;
          mesh.position.set(sx, 0, sz);
          mesh.rotation.set(0, Math.PI / 2 - 0.13, 0);
          contactShadow.position.set(sx, -bookH / 2 - 0.025, sz);
          contactShadow.scale.set(0.42, 1.85, 1);
        } else {
          const sx = centerSideGap + (offset - 1) * spineGap;
          const sz = -0.2 - Math.abs(offset) * 0.035;
          mesh.position.set(sx, 0, sz);
          mesh.rotation.set(0, Math.PI / 2 + 0.13, 0);
          contactShadow.position.set(sx, -bookH / 2 - 0.025, sz);
          contactShadow.scale.set(0.42, 1.85, 1);
        }

        scene.add(contactShadow);
        scene.add(mesh);
        bookMeshes.push(mesh);
        bookShadowMeshes.push(contactShadow);
        disposables.push(
          geo,
          spineTex,
          frontMat,
          spineMat,
          backMat,
          pageMat,
        );
        if (frontTex) disposables.push(frontTex);
        if (frontRoughTex) disposables.push(frontRoughTex);
      });
    } catch {
      for (const item of disposables) item.dispose();
      renderer.dispose();
      setUseCssFallback(true);
      return;
    }

    const dom = renderer.domElement;
    const onContextLost = (e: Event) => {
      e.preventDefault();
      setUseCssFallback(true);
    };
    dom.addEventListener('webglcontextlost', onContextLost);

    let rafId = 0;
    let isRunning = false;
    let lastTime = performance.now();
    let hoverTiltX = 0;
    let hoverTiltY = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      // Snappy yet silky damping (balanced between editorial poise & tactile spring)
      const alpha = 1 - Math.exp(-9.5 * dt);
      const active = focusedRef.current;
      const isOpening = openingRef.current;
      let maxDelta = 0;

      for (let i = 0; i < bookMeshes.length; i++) {
        const mesh = bookMeshes[i];
        const shadowMesh = bookShadowMeshes[i];
        const offset = i - active;

        let tx = 0;
        let ty = 0;
        let tz = 0;
        let rx = 0;
        let ry = 0;
        let shScaleX = 0.42;
        let shScaleY = 1.85;

        if (offset === 0) {
          tx = 0;
          ty = isOpening ? 0.08 : 0.04;
          tz = isOpening ? 2.6 : 0.85;
          rx = isOpening ? 0 : hoverTiltX;
          ry = isOpening ? -0.18 : hoverTiltY;
          shScaleX = 1.06;
          shScaleY = 1.0;
        } else if (offset < 0) {
          tx = -centerSideGap + (offset + 1) * spineGap - (isOpening ? 0.8 : 0);
          ty = 0;
          tz = -0.2 - Math.abs(offset) * 0.035;
          rx = 0;
          ry = Math.PI / 2 - 0.13;
        } else {
          tx = centerSideGap + (offset - 1) * spineGap + (isOpening ? 0.8 : 0);
          ty = 0;
          tz = -0.2 - Math.abs(offset) * 0.035;
          rx = 0;
          ry = Math.PI / 2 + 0.13;
        }

        const dx = tx - mesh.position.x;
        const dy = ty - mesh.position.y;
        const dz = tz - mesh.position.z;
        const drx = rx - mesh.rotation.x;
        const dry = ry - mesh.rotation.y;

        mesh.position.x += dx * alpha;
        mesh.position.y += dy * alpha;
        mesh.position.z += dz * alpha;
        mesh.rotation.x += drx * alpha;
        mesh.rotation.y += dry * alpha;

        if (shadowMesh) {
          shadowMesh.position.x = mesh.position.x + 0.08;
          shadowMesh.position.z = mesh.position.z + 0.05;
          shadowMesh.scale.x += (shScaleX - shadowMesh.scale.x) * alpha;
          shadowMesh.scale.y += (shScaleY - shadowMesh.scale.y) * alpha;
        }

        maxDelta = Math.max(
          maxDelta,
          Math.abs(dx),
          Math.abs(dy),
          Math.abs(dz),
          Math.abs(drx),
          Math.abs(dry),
        );
      }

      renderer.render(scene, camera);

      if (maxDelta > 0.0008) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        isRunning = false;
      }
    };

    const wakeLoop = () => {
      if (!isRunning) {
        isRunning = true;
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };
    wakeLoopRef.current = wakeLoop;
    wakeLoop();

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let isPointerDown = false;
    let pointerStartX = 0;
    let dragged = false;

    const getCanvasCoords = (clientX: number, clientY: number) => {
      const rect = dom.getBoundingClientRect();
      return {
        x: ((clientX - rect.left) / rect.width) * 2 - 1,
        y: -((clientY - rect.top) / rect.height) * 2 + 1,
      };
    };

    const onPointerDown = (e: PointerEvent) => {
      isPointerDown = true;
      pointerStartX = e.clientX;
      dragged = false;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!isTouchOrCompact) {
        const coords = getCanvasCoords(e.clientX, e.clientY);
        hoverTiltY = coords.x * 0.13;
        hoverTiltX = -coords.y * 0.055;
        wakeLoop();
      }

      if (isPointerDown) {
        const dx = e.clientX - pointerStartX;
        if (Math.abs(dx) > 36) {
          dragged = true;
          pointerStartX = e.clientX;
          if (dx > 0) goTo(focusedRef.current - 1);
          else goTo(focusedRef.current + 1);
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!isPointerDown) return;
      isPointerDown = false;
      if (dragged) return;

      const coords = getCanvasCoords(e.clientX, e.clientY);
      pointerNdc.set(coords.x, coords.y);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(bookMeshes, false);
      if (hits.length > 0) {
        const hitIdx = hits[0].object.userData.bookIndex as number;
        if (hitIdx === focusedRef.current) {
          const target = booksRef.current[hitIdx];
          if (target) triggerOpenBook(target);
        } else {
          goTo(hitIdx);
        }
      }
    };

    const onPointerLeave = () => {
      isPointerDown = false;
      if (hoverTiltX !== 0 || hoverTiltY !== 0) {
        hoverTiltX = 0;
        hoverTiltY = 0;
        wakeLoop();
      }
    };

    let wheelLock = 0;
    const onWheel = (e: WheelEvent) => {
      const unitScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * unitScale;
      const dy = e.deltaY * unitScale;
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (Math.abs(delta) < 12) return;
      e.preventDefault();
      const now = performance.now();
      if (now - wheelLock < 200) return;
      wheelLock = now;
      if (delta > 0) goTo(focusedRef.current + 1);
      else goTo(focusedRef.current - 1);
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerLeave);
    dom.addEventListener('pointerleave', onPointerLeave);
    dom.addEventListener('wheel', onWheel, { passive: false });

    const syncViewport = () => {
      if (isDisposed) return;
      const w = Math.round(container.clientWidth || window.innerWidth);
      const h = Math.round(container.clientHeight || window.innerHeight);
      if (w <= 0 || h <= 0) return;
      const dynamicMaxDpr = w < 1024 ? 1.5 : 2;
      camera.aspect = w / h;
      updateCameraDistance(w, h);
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dynamicMaxDpr));
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      // Render immediately so resizing never leaves a cleared blank WebGL buffer
      renderer.render(scene, camera);
      wakeLoop();
    };

    const resumeTimers: number[] = [];
    const scheduleResumeSync = () => {
      syncViewport();
      resumeTimers.push(window.setTimeout(syncViewport, 120));
      resumeTimers.push(window.setTimeout(syncViewport, 360));
    };

    // Sync again after initial mount / view-stage-enter transition settles
    resumeTimers.push(window.setTimeout(syncViewport, 60));
    resumeTimers.push(window.setTimeout(syncViewport, 240));

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        scheduleResumeSync();
      }
    };

    const ro = new ResizeObserver(() => syncViewport());
    ro.observe(container);
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', scheduleResumeSync);
    window.addEventListener('pageshow', scheduleResumeSync);
    window.addEventListener('focus', scheduleResumeSync);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.visualViewport?.addEventListener('resize', syncViewport);

    return () => {
      isDisposed = true;
      window.cancelAnimationFrame(rafId);
      resumeTimers.forEach((id) => window.clearTimeout(id));
      ro.disconnect();
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', scheduleResumeSync);
      window.removeEventListener('pageshow', scheduleResumeSync);
      window.removeEventListener('focus', scheduleResumeSync);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.visualViewport?.removeEventListener('resize', syncViewport);
      dom.removeEventListener('webglcontextlost', onContextLost);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerLeave);
      dom.removeEventListener('pointerleave', onPointerLeave);
      dom.removeEventListener('wheel', onWheel);
      for (const item of disposables) item.dispose();
      renderer.dispose();
    };
  }, [books, darkMode, goTo, triggerOpenBook, useCssFallback]);

  const safeIndex = books.length > 0 ? Math.min(Math.max(0, focusedIndex), books.length - 1) : 0;
  const activeBook = books[safeIndex];
  const prevBook = safeIndex > 0 ? books[safeIndex - 1] : null;
  const nextBook = safeIndex < books.length - 1 ? books[safeIndex + 1] : null;
  const isCloudTextPending = Boolean(
    activeBook &&
      (!activeBook.chapters || activeBook.chapters.length === 0) &&
      activeBook.contentKey,
  );
  const pct =
    activeBook && activeBook.chapters.length > 0
      ? Math.min(
          100,
          Math.round(
            (activeBook.readChunkIds.length / Math.max(1, activeBook.chapters.length)) * 100,
          ),
        )
      : 0;

  if (!activeBook) return null;
  const activePalette = getBookPalette(activeBook.id, safeIndex);

  return (
    <div
      className={`relative w-full h-dvh overflow-hidden select-none transition-[background-color,opacity] duration-700 ease-out ${
        opening ? 'opacity-0' : 'opacity-100'
      }`}
      style={{
        backgroundColor: darkMode
          ? activePalette.ambientDark
          : activePalette.ambientLight,
        backgroundImage: darkMode
          ? 'radial-gradient(ellipse 80% 60% at 28% 18%, rgba(235,214,178,0.08) 0%, transparent 72%)'
          : 'radial-gradient(ellipse 84% 62% at 26% 18%, rgba(255,252,244,0.82) 0%, transparent 74%)',
      }}
    >
      {/* Travertine Museum Shelf Plinth Horizon */}
      <div className="gallery-plinth-horizon" aria-hidden="true" />

      {/* Naoshima Museum Natural Clerestory Window Sunlight Projection */}
      <div className="gallery-window-light" aria-hidden="true" />

      {/* Editorial Top Horizontal Title Rail (clears floating Import pill on mobile/Split View) */}
      <div
        className="absolute top-[52px] md:top-0 inset-x-0 z-20 px-5 sm:px-10 md:px-12 flex items-baseline justify-between gap-4 sm:gap-6 pointer-events-none"
        style={{ paddingTop: 'max(var(--safe-top), 14px)' }}
      >
        <button
          type="button"
          disabled={!prevBook}
          onClick={() => goTo(focusedIndex - 1)}
          className="pointer-events-auto hidden md:block font-editorial text-base font-normal truncate max-w-[26%] transition-opacity duration-300 hover:opacity-75 disabled:opacity-0 text-left"
          style={{ color: 'var(--text-muted)', opacity: prevBook ? 0.42 : 0 }}
        >
          {prevBook?.title || ''}
        </button>

        <div className="flex-1 text-center min-w-0">
          <h1 className="font-editorial letterpress-ink text-xl sm:text-[26px] font-semibold tracking-[0.02em] truncate">
            {activeBook.title}
          </h1>
          <p
            className="text-[11px] font-mono tabular-nums mt-1.5 tracking-[0.03em] truncate"
            style={{ color: 'var(--text-muted)' }}
          >
            {activeBook.author || '本地藏书'}
            {activeBook.category ? ` · ${activeBook.category}` : ''}
            {isCloudTextPending
              ? ' · 云端正文待同步'
              : ` · ${activeBook.chapters.length} 节 · ${pct}%`}
            {` · 最近 ${formatRelativeTime(activeBook.lastReadAt ?? activeBook.updatedAt)}`}
          </p>
        </div>

        <button
          type="button"
          disabled={!nextBook}
          onClick={() => goTo(focusedIndex + 1)}
          className="pointer-events-auto hidden md:block font-editorial text-base font-normal truncate max-w-[26%] transition-opacity duration-300 hover:opacity-75 disabled:opacity-0 text-right"
          style={{ color: 'var(--text-muted)', opacity: nextBook ? 0.42 : 0 }}
        >
          {nextBook?.title || ''}
        </button>
      </div>

      {/* Full-Viewport 3D Cinema Stage */}
      <div className="relative z-10 w-full h-full">
        {useCssFallback ? (
          <Css3DFallbackStage
            books={books}
            focusedIndex={focusedIndex}
            onFocus={goTo}
            onOpenBook={triggerOpenBook}
          />
        ) : (
          <div
            ref={containerRef}
            className="w-full h-full cursor-grab active:cursor-grabbing touch-pan-y"
          />
        )}

        {/* Archival Cloth Pill positioned cleanly below the 3D cover rim so it never obscures cover typography */}
        <div
          className="pointer-events-none absolute inset-x-0 flex justify-center z-20"
          style={{ bottom: 'var(--dock-clearance-2)' }}
        >
          <button
            type="button"
            onClick={() => triggerOpenBook(activeBook)}
            className="pointer-events-auto px-4.5 py-2.5 rounded-full text-xs font-medium tracking-[0.06em] inline-flex items-center gap-2 backdrop-blur-xl border transition-all duration-300 hover:scale-[1.04] active:scale-95"
            style={{
              backgroundColor: darkMode
                ? 'rgba(232, 222, 204, 0.9)'
                : 'rgba(38, 52, 43, 0.88)',
              borderColor: darkMode
                ? 'rgba(255, 250, 240, 0.4)'
                : 'rgba(238, 226, 202, 0.28)',
              color: darkMode ? '#181512' : '#f7f1e5',
              boxShadow:
                '0 14px 32px -10px rgba(26, 21, 16, 0.42), inset 0 1px 0 rgba(255, 250, 238, 0.22)',
            }}
          >
            <BookOpen className="w-3.5 h-3.5" strokeWidth={1.7} />
            <span>
              {isCloudTextPending ? '拉取并阅读' : pct > 0 ? '继续阅读' : '打开阅读'}
            </span>
          </button>
        </div>

        {/* Whisper-light Cotton-Frosted Edge Arrows for Desktop / Tablet Tap */}
        {books.length > 1 && (
          <>
            <button
              type="button"
              disabled={focusedIndex === 0}
              onClick={() => goTo(focusedIndex - 1)}
              aria-label="上一本书"
              className="hidden sm:inline-flex absolute left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full items-center justify-center border backdrop-blur-md transition hover:scale-105 active:scale-95 disabled:opacity-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 78%, transparent)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text)',
                boxShadow: '0 8px 20px -10px rgba(46, 38, 30, 0.2)',
              }}
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              disabled={focusedIndex === books.length - 1}
              onClick={() => goTo(focusedIndex + 1)}
              aria-label="下一本书"
              className="hidden sm:inline-flex absolute right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full items-center justify-center border backdrop-blur-md transition hover:scale-105 active:scale-95 disabled:opacity-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 78%, transparent)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text)',
                boxShadow: '0 8px 20px -10px rgba(46, 38, 30, 0.2)',
              }}
            >
              <ChevronRight className="w-4 h-4" strokeWidth={1.7} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
