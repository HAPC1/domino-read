import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import { playDominoClack } from '../../services/sound';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord } from '../../types/domino';
import { formatRelativeTime } from '../../utils/date';

interface Bookshelf3DCarouselProps {
  books: BookRecord[];
  activeBookId: string | null;
  darkMode: boolean;
  onOpenBook: (book: BookRecord) => void;
  onSelectBook?: (book: BookRecord) => void;
}

// Low-saturation Nordic / Tiimo hardcover palette + dynamic ambient gallery backdrops
const BOOK_PALETTES = [
  {
    cover: '#e6efe9',
    spine: '#8fb89d',
    ink: '#1e3527',
    spineInk: '#ffffff',
    ambientLight: '#edf4ef',
    ambientDark: '#131a16',
  }, // Matcha
  {
    cover: '#e5eef6',
    spine: '#8ab4d8',
    ink: '#1e3447',
    spineInk: '#ffffff',
    ambientLight: '#ecf2f7',
    ambientDark: '#13181e',
  }, // Sky
  {
    cover: '#f5efe0',
    spine: '#dcc079',
    ink: '#3d3113',
    spineInk: '#2f250d',
    ambientLight: '#f6f2e7',
    ambientDark: '#1b1812',
  }, // Butter
  {
    cover: '#f4e6e3',
    spine: '#d99a90',
    ink: '#47221d',
    spineInk: '#ffffff',
    ambientLight: '#f6ecea',
    ambientDark: '#1c1414',
  }, // Coral
  {
    cover: '#ebe7f4',
    spine: '#afa1cf',
    ink: '#2c2345',
    spineInk: '#ffffff',
    ambientLight: '#f0edf6',
    ambientDark: '#17151e',
  }, // Lilac
  {
    cover: '#ededeb',
    spine: '#4a4a50',
    ink: '#18181b',
    spineInk: '#f4f4f5',
    ambientLight: '#f2f2ef',
    ambientDark: '#151517',
  }, // Slate
];

function getBookPalette(id: string, indexFallback = 0) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return BOOK_PALETTES[(hash + indexFallback) % BOOK_PALETTES.length];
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

/** 100% cross-browser rounded rect (safe on older iPadOS Safari & Android WebViews) */
function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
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

function createProceduralCoverTexture(
  book: BookRecord,
  palette: (typeof BOOK_PALETTES)[number],
  compact: boolean,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const scale = compact ? 0.65 : 1;
  canvas.width = Math.round(512 * scale);
  canvas.height = Math.round(740 * scale);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.scale(scale, scale);

    ctx.fillStyle = palette.cover;
    ctx.fillRect(0, 0, 512, 740);

    const grad = ctx.createLinearGradient(0, 0, 512, 740);
    grad.addColorStop(0, 'rgba(255,255,255,0.34)');
    grad.addColorStop(1, 'rgba(24,24,27,0.045)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 740);

    const crease = ctx.createLinearGradient(0, 0, 26, 0);
    crease.addColorStop(0, 'rgba(24,24,27,0.13)');
    crease.addColorStop(0.45, 'rgba(24,24,27,0.03)');
    crease.addColorStop(1, 'rgba(24,24,27,0)');
    ctx.fillStyle = crease;
    ctx.fillRect(0, 0, 26, 740);

    // Top-right minimal domino badge (Stripe Press corner mark motif)
    ctx.fillStyle = palette.spine;
    drawRoundedRect(ctx, 512 - 86, 40, 46, 62, 10);
    ctx.fill();
    ctx.fillStyle = palette.spineInk;
    ctx.beginPath();
    ctx.arc(512 - 63, 59, 4.5, 0, Math.PI * 2);
    ctx.arc(512 - 63, 83, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = palette.ink;
    ctx.globalAlpha = 0.52;
    ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(book.format.toUpperCase(), 54, 78);
    ctx.globalAlpha = 1;

    ctx.fillStyle = palette.ink;
    ctx.font = '700 44px "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif';
    const titleLines = wrapText(ctx, book.title, 392, 4);
    let y = 178;
    for (const line of titleLines) {
      ctx.fillText(line, 54, y);
      y += 60;
    }

    ctx.fillStyle = palette.spine;
    ctx.globalAlpha = 0.85;
    drawRoundedRect(ctx, 54, y + 24, 96, 10, 5);
    ctx.fill();
    ctx.globalAlpha = 0.35;
    drawRoundedRect(ctx, 54, y + 48, 52, 10, 5);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.fillStyle = palette.ink;
    ctx.globalAlpha = 0.72;
    ctx.font = '500 24px "PingFang SC", -apple-system, sans-serif';
    ctx.fillText(book.author || 'DominoRead 本地藏书', 54, 740 - 72);
    ctx.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function createSpineTexture(
  book: BookRecord,
  palette: (typeof BOOK_PALETTES)[number],
  compact: boolean,
  anisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const scale = compact ? 0.65 : 1;
  canvas.width = Math.round(160 * scale);
  canvas.height = Math.round(740 * scale);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.scale(scale, scale);

    ctx.fillStyle = palette.spine;
    ctx.fillRect(0, 0, 160, 740);

    // Subtle cylindrical spine shading + crisp physical hinge creases
    const grad = ctx.createLinearGradient(0, 0, 160, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0.22)');
    grad.addColorStop(0.08, 'rgba(255,255,255,0.16)');
    grad.addColorStop(0.22, 'rgba(255,255,255,0.06)');
    grad.addColorStop(0.84, 'rgba(0,0,0,0.03)');
    grad.addColorStop(0.94, 'rgba(0,0,0,0.14)');
    grad.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 160, 740);

    ctx.save();
    ctx.translate(80, 104);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = palette.spineInk;
    ctx.globalAlpha = 0.72;
    ctx.font = '500 18px "PingFang SC", -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const shortAuthor = (book.author || book.format.toUpperCase()).slice(0, 12);
    ctx.fillText(shortAuthor, 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(80, 382);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = palette.spineInk;
    ctx.globalAlpha = 0.96;
    ctx.font = '600 28px "PingFang SC", -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const shortTitle =
      book.title.length > 16 ? `${book.title.slice(0, 15)}…` : book.title;
    ctx.fillText(shortTitle, 0, 0);
    ctx.restore();

    ctx.fillStyle = palette.spineInk;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(80, 740 - 74, 5, 0, Math.PI * 2);
    ctx.arc(71, 740 - 52, 4, 0, Math.PI * 2);
    ctx.arc(89, 740 - 52, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function createPageEdgeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#f3f1ea';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let x = 3; x < canvas.width; x += 5) {
      ctx.fillStyle = x % 10 === 0 ? 'rgba(24,24,27,0.065)' : 'rgba(24,24,27,0.025)';
      ctx.fillRect(x, 0, 1.2, canvas.height);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftShadowTexture(darkMode: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 64, 12, 128, 64, 122);
    const alpha = darkMode ? 0.45 : 0.14;
    grad.addColorStop(0, `rgba(24, 24, 27, ${alpha})`);
    grad.addColorStop(0.55, `rgba(24, 24, 27, ${alpha * 0.4})`);
    grad.addColorStop(1, 'rgba(24, 24, 27, 0)');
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

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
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

    const hemiLight = new THREE.HemisphereLight(
      0xffffff,
      darkMode ? 0x1e1e22 : 0xe5e5e0,
      darkMode ? 1.1 : 1.38,
    );
    hemiLight.position.set(0, 9, 2);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfffdf8, darkMode ? 1.25 : 1.38);
    keyLight.position.set(3.8, 7.2, 6.8);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xeef4ff, darkMode ? 0.45 : 0.55);
    rimLight.position.set(-4.8, 3.2, -3.5);
    scene.add(rimLight);

    // Baked ultra-light studio floor contact shadow
    const shadowTex = createSoftShadowTexture(darkMode);
    const floorGeo = new THREE.PlaneGeometry(14, 4.6);
    const floorMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -bookH / 2 - 0.04, 0.2);
    scene.add(floor);

    const pageTex = createPageEdgeTexture();
    const disposables: Array<{ dispose: () => void }> = [
      shadowTex,
      floorGeo,
      floorMat,
      pageTex,
    ];
    const bookMeshes: THREE.Mesh[] = [];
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
        let frontTex: THREE.Texture = createProceduralCoverTexture(
          book,
          palette,
          isTouchOrCompact,
          maxAnisotropy,
        );

        const frontMat = new THREE.MeshStandardMaterial({
          map: frontTex,
          roughness: 0.68,
          metalness: 0.04,
        });

        const spineMat = new THREE.MeshStandardMaterial({
          map: spineTex,
          roughness: 0.72,
          metalness: 0.04,
        });
        const backMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(palette.spine).multiplyScalar(0.86),
          roughness: 0.78,
          metalness: 0.03,
        });

        if (book.coverDataUrl) {
          textureLoader.load(book.coverDataUrl, (loaded) => {
            if (isDisposed) {
              loaded.dispose();
              return;
            }
            loaded.colorSpace = THREE.SRGBColorSpace;
            loaded.anisotropy = maxAnisotropy;
            frontTex.dispose();
            frontTex = loaded;
            frontMat.map = loaded;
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
          roughness: 0.9,
          metalness: 0,
        });

        const mats = [pageMat, spineMat, pageMat, pageMat, frontMat, backMat];
        const mesh = new THREE.Mesh(geo, mats);
        mesh.userData = { bookIndex: idx };

        const offset = idx - focusedRef.current;
        if (offset === 0) {
          mesh.position.set(0, 0.04, 0.85);
          mesh.rotation.set(0, 0, 0);
        } else if (offset < 0) {
          mesh.position.set(
            -centerSideGap + (offset + 1) * spineGap,
            0,
            -0.2 - Math.abs(offset) * 0.035,
          );
          mesh.rotation.set(0, Math.PI / 2 - 0.13, 0);
        } else {
          mesh.position.set(
            centerSideGap + (offset - 1) * spineGap,
            0,
            -0.2 - Math.abs(offset) * 0.035,
          );
          mesh.rotation.set(0, Math.PI / 2 + 0.13, 0);
        }

        scene.add(mesh);
        bookMeshes.push(mesh);
        disposables.push(
          geo,
          spineTex,
          frontTex,
          frontMat,
          spineMat,
          backMat,
          pageMat,
        );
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
      // Snappy yet silky damping (balanced between Family restraint & Not Boring spring)
      const alpha = 1 - Math.exp(-9.5 * dt);
      const active = focusedRef.current;
      const isOpening = openingRef.current;
      let maxDelta = 0;

      for (let i = 0; i < bookMeshes.length; i++) {
        const mesh = bookMeshes[i];
        const offset = i - active;

        let tx = 0;
        let ty = 0;
        let tz = 0;
        let rx = 0;
        let ry = 0;

        if (offset === 0) {
          tx = 0;
          ty = isOpening ? 0.08 : 0.04;
          tz = isOpening ? 2.6 : 0.85;
          rx = isOpening ? 0 : hoverTiltX;
          ry = isOpening ? -0.18 : hoverTiltY;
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
      const delta =
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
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
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      updateCameraDistance(w, h);
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
      renderer.setSize(w, h, false);
      wakeLoop();
    };

    const resumeTimers: number[] = [];
    const scheduleResumeSync = () => {
      syncViewport();
      resumeTimers.push(window.setTimeout(syncViewport, 120));
      resumeTimers.push(window.setTimeout(syncViewport, 360));
    };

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

  const activeBook = books[focusedIndex];
  const prevBook = focusedIndex > 0 ? books[focusedIndex - 1] : null;
  const nextBook = focusedIndex < books.length - 1 ? books[focusedIndex + 1] : null;
  const pct = activeBook
    ? Math.min(
        100,
        Math.round(
          (activeBook.readChunkIds.length / Math.max(1, activeBook.chapters.length)) * 100,
        ),
      )
    : 0;

  if (!activeBook) return null;
  const activePalette = getBookPalette(activeBook.id, focusedIndex);

  return (
    <div
      className={`relative w-full h-dvh overflow-hidden select-none transition-all duration-700 ease-out ${
        opening ? 'opacity-0' : 'opacity-100'
      }`}
      style={{
        backgroundColor: darkMode
          ? activePalette.ambientDark
          : activePalette.ambientLight,
        backgroundImage: darkMode
          ? 'radial-gradient(ellipse 80% 65% at 50% 48%, rgba(255,255,255,0.06) 0%, transparent 100%)'
          : 'radial-gradient(ellipse 80% 65% at 50% 48%, rgba(255,255,255,0.78) 0%, transparent 100%)',
      }}
    >
      {/* Stripe Press Top Horizontal Title Rail (left faded · center crisp · right faded) */}
      <div
        className="absolute top-0 inset-x-0 z-20 px-6 sm:px-10 flex items-baseline justify-between gap-6 pointer-events-none"
        style={{ paddingTop: 'max(var(--safe-top), 22px)' }}
      >
        <button
          type="button"
          disabled={!prevBook}
          onClick={() => goTo(focusedIndex - 1)}
          className="pointer-events-auto hidden md:block text-base font-medium truncate max-w-[26%] transition-opacity duration-300 hover:opacity-75 disabled:opacity-0 text-left"
          style={{ color: 'var(--text-muted)', opacity: prevBook ? 0.35 : 0 }}
        >
          {prevBook?.title || ''}
        </button>

        <div className="flex-1 text-center min-w-0">
          <h1 className="text-lg sm:text-2xl font-semibold tracking-tight truncate">
            {activeBook.title}
          </h1>
          <p
            className="text-[11px] font-mono tabular-nums mt-1 truncate"
            style={{ color: 'var(--text-muted)' }}
          >
            {activeBook.author || '本地藏书'}
            {activeBook.category ? ` · ${activeBook.category}` : ''}
            {` · ${activeBook.chapters.length} 节 · ${pct}%`}
            {` · 最近 ${formatRelativeTime(activeBook.lastReadAt ?? activeBook.updatedAt)}`}
          </p>
        </div>

        <button
          type="button"
          disabled={!nextBook}
          onClick={() => goTo(focusedIndex + 1)}
          className="pointer-events-auto hidden md:block text-base font-medium truncate max-w-[26%] transition-opacity duration-300 hover:opacity-75 disabled:opacity-0 text-right"
          style={{ color: 'var(--text-muted)', opacity: nextBook ? 0.35 : 0 }}
        >
          {nextBook?.title || ''}
        </button>
      </div>

      {/* Full-Viewport 3D Cinema Stage */}
      <div className="relative w-full h-full">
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

        {/* Centered Frosted Pill Floating Over Active Cover (Stripe Press "+ Open book +" homage) */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20">
          <button
            type="button"
            onClick={() => triggerOpenBook(activeBook)}
            className="pointer-events-auto mt-14 px-4 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 backdrop-blur-xl border transition-all duration-200 hover:scale-105 active:scale-95"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--text) 76%, transparent)',
              borderColor: 'rgba(255, 255, 255, 0.18)',
              color: 'var(--surface)',
              boxShadow: '0 10px 28px -8px rgba(24, 24, 27, 0.35)',
            }}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>{pct > 0 ? '继续阅读' : '打开阅读'}</span>
          </button>
        </div>

        {/* Whisper-light Edge Arrows for Desktop / Tablet Tap */}
        {books.length > 1 && (
          <>
            <button
              type="button"
              disabled={focusedIndex === 0}
              onClick={() => goTo(focusedIndex - 1)}
              aria-label="上一本书"
              className="hidden sm:inline-flex absolute left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full items-center justify-center border backdrop-blur-md transition hover:scale-105 active:scale-95 disabled:opacity-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 74%, transparent)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={focusedIndex === books.length - 1}
              onClick={() => goTo(focusedIndex + 1)}
              aria-label="下一本书"
              className="hidden sm:inline-flex absolute right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full items-center justify-center border backdrop-blur-md transition hover:scale-105 active:scale-95 disabled:opacity-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--surface) 74%, transparent)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
