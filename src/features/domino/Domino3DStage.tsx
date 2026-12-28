import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { playDominoClack, playDominoToppleHit } from '../../services/sound';
import type { DominoTile, ReadingPlan } from '../../types/domino';
import { drawMysticGlyphCanvas, pickMysticGlyph } from '../../utils/mysticGlyphs';

interface Domino3DStageProps {
  plan: ReadingPlan;
  tiles: DominoTile[];
  darkMode: boolean;
  soundEnabled: boolean;
  toppleTrigger: number;
  resetTrigger: number;
  cameraPresetRequest?: { mode: 'iso' | 'overhead'; seq: number } | null;
  onCameraModeChange?: (mode: 'iso' | 'overhead' | 'cinema') => void;
  onHoverInfoChange?: (info: string | null) => void;
  onSelectTile: (tile: DominoTile) => void;
  onToppleComplete?: () => void;
  onWebGLUnavailable?: () => void;
}

// Aesop Nordic Terracotta, Eucalyptus Ceramic, Walnut & Matte Stoneware Palette
const CERAMIC_PALETTE = [
  {
    body: '#9c5c47',
    faceLight: '#f6f0e7',
    faceDark: '#2b241f',
    accent: '#914d38',
    ink: '#241b16',
    backBg: '#efe6db',
  }, // Warm Terracotta Clay
  {
    body: '#394f42',
    faceLight: '#f4f2ec',
    faceDark: '#212924',
    accent: '#2e4538',
    ink: '#1d2620',
    backBg: '#eaece7',
  }, // Deep Eucalyptus Stoneware
  {
    body: '#886243',
    faceLight: '#f6f1e7',
    faceDark: '#2a221c',
    accent: '#785233',
    ink: '#281f16',
    backBg: '#efe7db',
  }, // Smoked Walnut Ochre
  {
    body: '#334254',
    faceLight: '#f3f2ee',
    faceDark: '#1f242c',
    accent: '#283647',
    ink: '#1b232d',
    backBg: '#e8ebee',
  }, // Nordic Slate Indigo
  {
    body: '#d8cfc0',
    faceLight: '#faf7f1',
    faceDark: '#282521',
    accent: '#302c28',
    ink: '#1d1a17',
    backBg: '#f1ece2',
  }, // Raw Bone Porcelain
];

const TERRACOTTA_SEAL = '#a5523b';
const SERIF_FONT =
  '"Iowan Old Style", "Palatino Linotype", "Songti SC", "Noto Serif SC", "STSong", Georgia, serif';
const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace';

/** Procedural fine speckled stoneware / travertine ceramic bump map */
function createStonewareBumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  let seed = 88421;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  for (let i = 0; i < 3600; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.6 + rand() * 1.6;
    const v = Math.round(92 + rand() * 76);
    ctx.fillStyle = `rgba(${v}, ${v}, ${v}, 0.28)`;
    ctx.fillRect(x, y, r, r);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

/** Procedural hand-oiled Scandinavian walnut wood grain texture for the plinth tray */
function createWalnutWoodTextures(darkMode: boolean): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = w;
  bCanvas.height = h;
  const bCtx = bCanvas.getContext('2d')!;

  ctx.fillStyle = darkMode ? '#2b221b' : '#6b513b';
  ctx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);

  let seed = 42197;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  // Organic horizontal walnut wood fibers
  for (let y = 0; y < h; y += 2) {
    const wave = Math.sin(y * 0.085) * 0.5 + 0.5;
    const darkStreak = rand() > 0.64;
    ctx.fillStyle = darkStreak
      ? `rgba(24, 15, 9, ${darkMode ? 0.24 : 0.17})`
      : `rgba(176, 138, 102, ${(darkMode ? 0.05 : 0.13) * wave})`;
    ctx.fillRect(0, y, w, 1.8);

    const bv = darkStreak ? 102 : 146;
    bCtx.fillStyle = `rgba(${bv}, ${bv}, ${bv}, 0.35)`;
    bCtx.fillRect(0, y, w, 1.5);
  }

  // Subtle cathedral grain arcs
  for (let i = 0; i < 18; i++) {
    const cx = rand() * w;
    const cy = rand() * h;
    const rx = 80 + rand() * 160;
    const ry = 8 + rand() * 20;
    ctx.strokeStyle = `rgba(28, 18, 11, ${darkMode ? 0.16 : 0.12})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 2);

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 2);

  return { map, bumpMap };
}

/** Paint delicate stoneware & cotton-paper grain onto tile faces */
function paintCeramicFaceGrain(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  seedInit: number,
  darkMode: boolean,
) {
  let seed = seedInit || 77;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < 520; i++) {
    const x = rand() * w;
    const y = rand() * h;
    ctx.fillStyle = darkMode
      ? `rgba(246, 238, 224, ${0.02 + rand() * 0.03})`
      : `rgba(68, 52, 38, ${0.025 + rand() * 0.035})`;
    ctx.fillRect(x, y, 1.6, 1.6);
  }
}

function drawPlinthBadge(
  totalTiles: number,
  litCount: number,
  darkMode: boolean,
): THREE.CanvasTexture {
  const w = 512;
  const h = 96;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  const ink = darkMode ? 'rgba(236, 224, 204, 0.62)' : 'rgba(248, 240, 226, 0.78)';
  const accent = darkMode ? '#d5b98f' : '#ecd9b8';

  // Carved bold minimalist monolith sigil on walnut rim
  drawMysticGlyphCanvas(ctx, 'monolith', 34, 46, 36, accent, ink);

  // Quiet Nordic editorial counter
  ctx.fillStyle = ink;
  ctx.font = `500 24px ${SERIF_FONT}`;
  ctx.fillText(
    `${String(litCount).padStart(2, '0')} / ${String(totalTiles).padStart(2, '0')}`,
    68,
    54,
  );

  // Small celestial separator & quiet label
  ctx.fillStyle = accent;
  ctx.font = `500 18px ${MONO_FONT}`;
  ctx.fillText('✦  LIT', 176, 53);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawLaserEtchedFront(
  tile: DominoTile,
  dailyThreshold: number,
  darkMode: boolean,
): THREE.CanvasTexture {
  const w = 320;
  const h = 448;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const isLit = tile.status === 'lit' || tile.status === 'sealed';
  const isRest = tile.status === 'rest';
  const isDraft = tile.status === 'draft';
  const isMissed = tile.status === 'missed';
  const isLocked = tile.status === 'locked';
  const palette = CERAMIC_PALETTE[tile.tileIndex % CERAMIC_PALETTE.length];

  // Warm stoneware & unbleached cotton porcelain face contrast
  ctx.fillStyle = isLit
    ? darkMode
      ? palette.faceDark
      : palette.faceLight
    : isRest
      ? darkMode
        ? '#1e242a'
        : '#e6e8e4'
      : isDraft
        ? darkMode
          ? '#2b2520'
          : '#fbf8f2'
        : darkMode
          ? '#211e1b'
          : '#ded8cd';
  ctx.fillRect(0, 0, w, h);

  paintCeramicFaceGrain(ctx, w, h, tile.tileIndex * 97 + 13, darkMode);

  // Subtle letterpress blind-deboss hairline frame
  ctx.strokeStyle = darkMode
    ? 'rgba(244, 234, 218, 0.1)'
    : 'rgba(46, 36, 26, 0.13)';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(20, 20, w - 40, h - 40);

  // Subtle top glaze inlay bar on lit / today tiles
  if (isLit) {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(20, 20, w - 40, 11);
  } else if (isDraft) {
    ctx.fillStyle = TERRACOTTA_SEAL;
    ctx.fillRect(20, 20, w - 40, 11);
  } else if (isMissed) {
    ctx.fillStyle = '#a35648';
    ctx.fillRect(20, 20, 76, 9);
  }

  // Editorial Serif Day Number (top-left, letterpress deboss feel)
  const dayStr = String(tile.tileIndex + 1).padStart(2, '0');
  const numColor =
    isLit || isDraft
      ? darkMode
        ? '#f2eadc'
        : '#1d1a17'
      : darkMode
        ? 'rgba(238, 228, 212, 0.42)'
        : 'rgba(34, 28, 22, 0.44)';
  ctx.font = `600 66px ${SERIF_FONT}`;
  ctx.fillStyle = darkMode ? 'rgba(0,0,0,0.4)' : 'rgba(255,253,248,0.72)';
  ctx.fillText(dayStr, 34, 112 + (darkMode ? -1.5 : 1.5));
  ctx.fillStyle = numColor;
  ctx.fillText(dayStr, 34, 112);

  // Bold Sculptural Minimalist Mystical Glyph (top-right focal emblem!)
  const glyphKind = isRest
    ? 'eclipse'
    : isDraft
      ? 'oracle'
      : pickMysticGlyph(tile.tileIndex);
  const glyphColor = isLit
    ? darkMode
      ? '#dfc7a2'
      : palette.accent
    : isDraft
      ? TERRACOTTA_SEAL
      : isRest
        ? darkMode
          ? '#9db0bd'
          : '#526575'
        : isMissed
          ? '#a35648'
          : darkMode
            ? 'rgba(238, 228, 212, 0.18)'
            : 'rgba(42, 34, 26, 0.18)';

  drawMysticGlyphCanvas(ctx, glyphKind, w - 70, 92, 54, glyphColor);

  // Classic carved ceramic domino center trench
  ctx.fillStyle = darkMode ? 'rgba(0,0,0,0.38)' : 'rgba(42, 34, 26, 0.16)';
  ctx.fillRect(34, 212, w - 68, 2);
  ctx.fillStyle = darkMode ? 'rgba(255,248,236,0.08)' : 'rgba(255,253,248,0.72)';
  ctx.fillRect(34, 214, w - 68, 1.5);

  // Ceramic glaze puzzle pips above center trench
  const puzzleCount = tile.puzzleIds?.length ?? 0;
  if (puzzleCount > 0) {
    const pipColors = ['#914d38', '#2e4538', '#785233', '#283647'];
    const shown = Math.min(5, puzzleCount);
    for (let i = 0; i < shown; i++) {
      ctx.fillStyle = pipColors[i % pipColors.length];
      ctx.beginPath();
      ctx.arc(44 + i * 26, 180, 7.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (puzzleCount > 5) {
      ctx.fillStyle = darkMode ? '#d6ccbc' : '#574e44';
      ctx.font = `500 18px ${MONO_FONT}`;
      ctx.fillText(`+${puzzleCount - 5}`, 44 + shown * 26, 186);
    }
  } else if (!isLocked) {
    ctx.fillStyle = darkMode ? 'rgba(238,228,212,0.38)' : 'rgba(46,38,30,0.4)';
    ctx.font = `500 17px ${MONO_FONT}`;
    ctx.fillText(tile.dateKey.slice(5), 34, 186);
  }

  // Lower half editorial status label
  const label = isLit
    ? tile.status === 'sealed'
      ? '已封存'
      : '已点亮'
    : isRest
      ? '休整日'
      : isDraft
        ? '今日 · 刻录中'
        : isMissed
          ? '可补记'
          : tile.dateKey.slice(5);

  ctx.fillStyle = isLocked
    ? darkMode
      ? 'rgba(238,228,212,0.36)'
      : 'rgba(42,34,26,0.42)'
    : isDraft
      ? TERRACOTTA_SEAL
      : darkMode
        ? '#efe7da'
        : '#221e1a';
  ctx.font = `600 25px ${SERIF_FONT}`;
  ctx.fillText(label, 34, 278);

  const words = tile.readingWords ?? 0;
  if (!isLocked) {
    ctx.fillStyle = darkMode ? '#a89f92' : '#6c6257';
    ctx.font = `500 20px ${MONO_FONT}`;
    const metric =
      puzzleCount > 0
        ? `${words} 字 · ${puzzleCount} 拼图`
        : words > 0
          ? `${words} 字`
          : `目标 ${dailyThreshold}`;
    ctx.fillText(metric, 34, 322);

    // Minimalist carved ink progress rule (replaces industrial 10-segment LED bar)
    const barW = w - 68;
    const pct = isLit
      ? 1
      : Math.min(1, Math.max(words > 0 ? 0.08 : 0, words / Math.max(100, dailyThreshold)));

    ctx.fillStyle = darkMode
      ? 'rgba(238, 228, 212, 0.12)'
      : 'rgba(42, 34, 26, 0.12)';
    ctx.fillRect(34, h - 58, barW, 8);

    ctx.fillStyle = isLit
      ? darkMode
        ? '#dfc7a2'
        : palette.accent
      : TERRACOTTA_SEAL;
    ctx.fillRect(34, h - 58, Math.max(8, barW * pct), 8);
  } else {
    // Minimal blind-debossed ceramic dot line on unglazed locked stoneware
    ctx.fillStyle = darkMode ? 'rgba(238,228,212,0.16)' : 'rgba(42,34,26,0.18)';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(44 + i * 26, h - 54, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawBackArtworkPlate(
  tile: DominoTile,
  rows: number,
  cols: number,
  coverImg: HTMLImageElement | null,
): THREE.CanvasTexture {
  const w = 320;
  const h = 448;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const palette = CERAMIC_PALETTE[tile.tileIndex % CERAMIC_PALETTE.length];

  if (coverImg && coverImg.width > 0 && coverImg.height > 0) {
    const r = Math.floor(tile.tileIndex / cols);
    const c = tile.tileIndex % cols;
    const sw = coverImg.width / cols;
    const sh = coverImg.height / rows;
    ctx.drawImage(coverImg, c * sw, r * sh, sw, sh, 0, 0, w, h);
  } else {
    ctx.fillStyle = palette.backBg;
    ctx.fillRect(0, 0, w, h);
    paintCeramicFaceGrain(ctx, w, h, tile.tileIndex * 31 + 7, false);

    // Subtle inset hairline
    ctx.strokeStyle = 'rgba(42, 34, 26, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(18, 18, w - 36, h - 36);

    // Sculptural bold mystical symbol centered on stoneware backplate
    const glyphKind = pickMysticGlyph(tile.tileIndex);
    drawMysticGlyphCanvas(ctx, glyphKind, w / 2, h / 2 - 42, 134, palette.accent, palette.ink);

    // Serif day number & date at foot
    ctx.fillStyle = palette.ink;
    ctx.font = `600 44px ${SERIF_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(String(tile.tileIndex + 1).padStart(2, '0'), w / 2, h - 86);

    ctx.font = `500 18px ${MONO_FONT}`;
    ctx.fillStyle = `${palette.ink}99`;
    ctx.fillText(tile.dateKey.slice(5), w / 2, h - 46);
    ctx.textAlign = 'left';
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function Domino3DStage({
  plan,
  tiles,
  darkMode,
  soundEnabled,
  toppleTrigger,
  resetTrigger,
  cameraPresetRequest,
  onCameraModeChange,
  onHoverInfoChange,
  onSelectTile,
  onToppleComplete,
  onWebGLUnavailable,
}: Domino3DStageProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const onWebGLUnavailableRef = useRef(onWebGLUnavailable);
  onWebGLUnavailableRef.current = onWebGLUnavailable;

  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const onSelectTileRef = useRef(onSelectTile);
  onSelectTileRef.current = onSelectTile;

  const onToppleCompleteRef = useRef(onToppleComplete);
  onToppleCompleteRef.current = onToppleComplete;

  const onCameraModeChangeRef = useRef(onCameraModeChange);
  onCameraModeChangeRef.current = onCameraModeChange;

  const onHoverInfoChangeRef = useRef(onHoverInfoChange);
  onHoverInfoChangeRef.current = onHoverInfoChange;

  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;

  const visualSignature = tiles
    .map(
      (t) =>
        `${t.id}:${t.status}:${t.readingWords ?? 0}:${t.puzzleIds?.length ?? 0}`,
    )
    .join('|');

  const controllerRef = useRef<{
    startTopple: () => void;
    startReset: () => void;
    setPreset: (preset: 'iso' | 'overhead') => void;
  } | null>(null);
  const lastHandledToppleRef = useRef(0);
  const toppleTriggerRef = useRef(toppleTrigger);
  toppleTriggerRef.current = toppleTrigger;

  useEffect(() => {
    if (toppleTrigger > 0 && toppleTrigger !== lastHandledToppleRef.current && controllerRef.current) {
      lastHandledToppleRef.current = toppleTrigger;
      controllerRef.current.startTopple();
    }
  }, [toppleTrigger]);

  useEffect(() => {
    if (resetTrigger > 0) controllerRef.current?.startReset();
  }, [resetTrigger]);

  useEffect(() => {
    if (cameraPresetRequest) {
      controllerRef.current?.setPreset(cameraPresetRequest.mode);
    }
  }, [cameraPresetRequest]);

  useEffect(() => {
    const container = mountRef.current;
    const currentTiles = tilesRef.current;
    if (!container || currentTiles.length === 0) return;

    const rows = Math.max(1, plan.gridRows || Math.ceil(currentTiles.length / 7));
    const cols = Math.max(1, plan.gridCols || Math.min(7, currentTiles.length));

    // Aesop Pale Nordic Gallery Plaster Cyclorama
    const scene = new THREE.Scene();
    const bgHex = darkMode ? 0x151311 : 0xf2efe8;
    scene.background = new THREE.Color(bgHex);

    const FOV_DEG = 28; // Telephoto product-studio focal length (zero awkward perspective skew)
    let viewW = container.clientWidth || 640;
    let viewH = container.clientHeight || 420;
    const camera = new THREE.PerspectiveCamera(FOV_DEG, viewW / viewH, 0.1, 140);

    const isTouchOrCompact =
      window.innerWidth < 900 ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: coarse)').matches);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isTouchOrCompact,
        alpha: false,
        powerPreference: 'default',
        preserveDrawingBuffer: true,
      });
    } catch {
      onWebGLUnavailableRef.current?.();
      return;
    }
    renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, isTouchOrCompact ? 1.5 : 2),
    );
    renderer.setSize(viewW, viewH);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = darkMode ? 1.02 : 0.96;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      onWebGLUnavailableRef.current?.();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

    // Controlled Studio PMREM Environment (silky edge sheen without white blowout)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    if ('environmentIntensity' in scene) {
      (scene as THREE.Scene & { environmentIntensity: number }).environmentIntensity =
        darkMode ? 0.42 : 0.36;
    }
    roomEnv.dispose();
    pmrem.dispose();

    // Warm Nordic Gallery Architectural Daylight (matching 3D bookshelf skylight)
    const hemi = new THREE.HemisphereLight(
      darkMode ? 0xe5dac8 : 0xfffbf4,
      darkMode ? 0x1b1713 : 0xd4cbbd,
      darkMode ? 0.5 : 0.54,
    );
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(
      darkMode ? 0xffefd8 : 0xfff7ea,
      darkMode ? 1.52 : 1.38,
    );
    keyLight.position.set(-7.5, 16, 9.5);
    keyLight.castShadow = true;
    const shadowRes = isTouchOrCompact ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 48;
    const shadowSpan = Math.max(rows, cols) * 1.15 + 4.5;
    keyLight.shadow.camera.left = -shadowSpan;
    keyLight.shadow.camera.right = shadowSpan;
    keyLight.shadow.camera.top = shadowSpan;
    keyLight.shadow.camera.bottom = -shadowSpan;
    keyLight.shadow.bias = -0.00035;
    keyLight.shadow.radius = 3.6;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(
      darkMode ? 0xb59a7a : 0xf2e8d9,
      darkMode ? 0.44 : 0.34,
    );
    rimLight.position.set(10, 8, -9);
    scene.add(rimLight);

    // Physical sculpted slab proportions
    const tileW = 0.88;
    const tileH = 1.24;
    const tileD = 0.21;
    const stepX = 1.06;
    const stepZ = 1.14;
    const boardW = (cols - 1) * stepX + tileW;
    const boardD = (rows - 1) * stepZ + tileH;

    // Shared procedural surface maps: oiled walnut wood + matte stoneware ceramic
    const walnutTex = createWalnutWoodTextures(darkMode);
    const stonewareBumpTex = createStonewareBumpTexture();

    // 1. Seamless Infinite Shadow-Receiving Gallery Floor
    const infiniteFloorGeo = new THREE.PlaneGeometry(140, 140);
    const infiniteFloorMat = new THREE.ShadowMaterial({
      opacity: darkMode ? 0.48 : 0.14,
    });
    const infiniteFloor = new THREE.Mesh(infiniteFloorGeo, infiniteFloorMat);
    infiniteFloor.rotation.x = -Math.PI / 2;
    infiniteFloor.position.y = -0.17;
    infiniteFloor.receiveShadow = true;
    scene.add(infiniteFloor);

    // 2. Hand-Oiled Scandinavian Walnut Wood Tray Plinth
    const deckW = boardW + 1.38;
    const deckD = boardD + 1.48;
    const deckCenterZ = 0.14;

    const deckGeo = new RoundedBoxGeometry(deckW, 0.16, deckD, 4, 0.055);
    const deckMat = new THREE.MeshStandardMaterial({
      map: walnutTex.map,
      bumpMap: walnutTex.bumpMap,
      bumpScale: 0.014,
      roughness: 0.68,
      metalness: 0.03,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.position.set(0, -0.085, deckCenterZ);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    scene.add(deckMesh);

    // Inset Pale Travertine / Raw Stone Bedplate inside Walnut Frame
    const bedGeo = new RoundedBoxGeometry(
      boardW + 0.62,
      0.016,
      boardD + 0.58,
      3,
      0.02,
    );
    const bedMat = new THREE.MeshStandardMaterial({
      color: darkMode ? 0x1c1814 : 0xd2c7b6,
      bumpMap: stonewareBumpTex,
      bumpScale: 0.014,
      roughness: 0.92,
      metalness: 0.02,
    });
    const bedMesh = new THREE.Mesh(bedGeo, bedMat);
    bedMesh.position.set(0, -0.004, deckCenterZ - 0.04);
    bedMesh.receiveShadow = true;
    scene.add(bedMesh);

    // Engraved Nordic monolith sigil & quiet counter on front-left walnut rim
    const litCount = currentTiles.filter(
      (t) => t.status === 'lit' || t.status === 'sealed',
    ).length;
    const badgeTex = drawPlinthBadge(currentTiles.length, litCount, darkMode);
    const badgeGeo = new THREE.PlaneGeometry(1.72, 0.32);
    const badgeMat = new THREE.MeshBasicMaterial({
      map: badgeTex,
      transparent: true,
    });
    const badgeMesh = new THREE.Mesh(badgeGeo, badgeMat);
    badgeMesh.rotation.x = -Math.PI / 2;
    badgeMesh.position.set(
      -deckW / 2 + 1.06,
      -0.002,
      deckCenterZ + deckD / 2 - 0.22,
    );
    scene.add(badgeMesh);

    // Carved stone recessed socket under every domino slot
    const socketGeo = new RoundedBoxGeometry(
      tileW + 0.08,
      0.016,
      tileD + 0.08,
      2,
      0.008,
    );
    const socketMat = new THREE.MeshStandardMaterial({
      color: darkMode ? 0x13110e : 0xd2c9b9,
      bumpMap: stonewareBumpTex,
      bumpScale: 0.01,
      roughness: 0.94,
      metalness: 0.01,
    });

    // Shared sculpted RoundedBox domino body & flush plates
    const fullBodyGeo = new RoundedBoxGeometry(tileW, tileH, tileD, 4, 0.055);
    const lockedBodyGeo = new RoundedBoxGeometry(
      tileW,
      tileH * 0.8,
      tileD,
      4,
      0.05,
    );
    const frontPlateFullGeo = new THREE.PlaneGeometry(tileW - 0.11, tileH - 0.11);
    const frontPlateLockedGeo = new THREE.PlaneGeometry(
      tileW - 0.11,
      tileH * 0.8 - 0.11,
    );
    const backPlateFullGeo = new THREE.PlaneGeometry(tileW - 0.08, tileH - 0.08);
    const backPlateLockedGeo = new THREE.PlaneGeometry(
      tileW - 0.08,
      tileH * 0.8 - 0.08,
    );

    const createdTextures: THREE.Texture[] = [
      badgeTex,
      walnutTex.map,
      walnutTex.bumpMap,
      stonewareBumpTex,
    ];
    const createdMaterials: THREE.Material[] = [badgeMat];

    interface DominoItem {
      tile: DominoTile;
      index: number;
      row: number;
      col: number;
      pivot: THREE.Group;
      backMat: THREE.MeshStandardMaterial;
      baseY: number;
      angle: number;
      hoverLift: number;
      fallStartTime: number;
      clacked: boolean;
    }

    const items: DominoItem[] = [];
    const pickableMeshes: THREE.Object3D[] = [];

    const offsetX = ((cols - 1) * stepX) / 2;
    const offsetZ = ((rows - 1) * stepZ) / 2;
    const FALLEN_ANGLE = Math.PI * 0.468;

    currentTiles.forEach((tile, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const x = c * stepX - offsetX;
      const z = r * stepZ - offsetZ;

      const socket = new THREE.Mesh(socketGeo, socketMat);
      socket.position.set(x, 0.005, z);
      socket.receiveShadow = true;
      scene.add(socket);

      const isLit = tile.status === 'lit' || tile.status === 'sealed';
      const isRest = tile.status === 'rest';
      const isDraft = tile.status === 'draft';
      const isLocked = tile.status === 'locked';
      const palette = CERAMIC_PALETTE[tile.tileIndex % CERAMIC_PALETTE.length];

      const effectiveH = isLocked ? tileH * 0.8 : tileH;
      const bodyGeo = isLocked ? lockedBodyGeo : fullBodyGeo;
      const baseY = isDraft ? 0.03 : 0;

      // Tactile stoneware contrast: glazed terracotta/eucalyptus/walnut lit tiles vs raw limestone locked tiles
      const bodyHex = isLit
        ? palette.body
        : isDraft
          ? darkMode
            ? '#382c24'
            : '#f5efe4'
          : isRest
            ? darkMode
              ? '#242b30'
              : '#dfe2dd'
            : darkMode
              ? '#26221e'
              : '#dcd6ca';

      const bodyMat = new THREE.MeshStandardMaterial({
        color: bodyHex,
        bumpMap: stonewareBumpTex,
        bumpScale: isLocked ? 0.015 : 0.009,
        roughness: isLit ? 0.56 : isLocked ? 0.88 : 0.64,
        metalness: 0.02,
      });

      const frontTex = drawLaserEtchedFront(tile, plan.dailyWordThreshold, darkMode);
      const backTex = plan.coverImageDataUrl
        ? null
        : drawBackArtworkPlate(tile, rows, cols, null);
      createdTextures.push(frontTex);
      if (backTex) createdTextures.push(backTex);

      const frontMat = new THREE.MeshStandardMaterial({
        map: frontTex,
        bumpMap: stonewareBumpTex,
        bumpScale: 0.007,
        roughness: isLocked ? 0.84 : 0.64,
        metalness: 0.02,
      });

      const backMat = new THREE.MeshStandardMaterial({
        color: plan.coverImageDataUrl ? new THREE.Color(palette.backBg) : 0xffffff,
        map: backTex,
        bumpMap: stonewareBumpTex,
        bumpScale: 0.007,
        roughness: 0.58,
        metalness: 0.02,
      });

      createdMaterials.push(bodyMat, frontMat, backMat);

      const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
      bodyMesh.position.y = effectiveH / 2;
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      bodyMesh.userData = { tileIndex: idx };

      const frontPlate = new THREE.Mesh(
        isLocked ? frontPlateLockedGeo : frontPlateFullGeo,
        frontMat,
      );
      frontPlate.position.set(0, effectiveH / 2, tileD / 2 + 0.002);
      frontPlate.userData = { tileIndex: idx };

      const backPlate = new THREE.Mesh(
        isLocked ? backPlateLockedGeo : backPlateFullGeo,
        backMat,
      );
      backPlate.position.set(0, effectiveH / 2, -tileD / 2 - 0.002);
      backPlate.rotation.x = Math.PI;
      backPlate.userData = { tileIndex: idx };

      const pivot = new THREE.Group();
      pivot.position.set(x, baseY, z);
      pivot.add(bodyMesh, frontPlate, backPlate);

      const initiallyFallen = Boolean(tile.isToppled || tile.isFlipped);
      const initAngle = initiallyFallen ? FALLEN_ANGLE : 0;
      pivot.rotation.x = initAngle;

      scene.add(pivot);
      pickableMeshes.push(bodyMesh);

      items.push({
        tile,
        index: idx,
        row: r,
        col: c,
        pivot,
        backMat,
        baseY,
        angle: initAngle,
        hoverLift: 0,
        fallStartTime: 0,
        clacked: false,
      });
    });

    // Load cover image onto back artwork plates if configured
    let disposed = false;
    if (plan.coverImageDataUrl) {
      const img = new Image();
      img.onload = () => {
        if (disposed) return;
        for (const item of items) {
          const prevTex = item.backMat.map;
          const updatedTex = drawBackArtworkPlate(item.tile, rows, cols, img);
          createdTextures.push(updatedTex);
          item.backMat.color.setHex(0xffffff);
          item.backMat.map = updatedTex;
          item.backMat.needsUpdate = true;
          if (prevTex && prevTex !== updatedTex) {
            prevTex.dispose();
          }
        }
        wakeLoop();
      };
      img.src = plan.coverImageDataUrl;
    }

    // Exact Frustum-Aware Framing + Vertical Optical Offset (clears bottom console cleanly!)
    const ISO_AZIMUTH = -0.17; // Refined ~9.7° hardware-catalog turn (balanced left/right, crisp side bevels)
    const ISO_POLAR = 0.84; // Clean 45° elevation

    function computeFitRadius(w: number, h: number, mode: 'iso' | 'overhead') {
      const aspect = Math.max(0.45, w / Math.max(1, h));
      const tanHalfV = Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));
      const tanHalfH = tanHalfV * aspect;

      if (mode === 'overhead') {
        const fitW = (deckW * 0.54) / (tanHalfH * 0.82);
        const fitD = (deckD * 0.56) / (tanHalfV * 0.72);
        return Math.max(fitW, fitD) + 0.8;
      }

      const projW =
        deckW * Math.cos(Math.abs(ISO_AZIMUTH)) +
        deckD * Math.sin(Math.abs(ISO_AZIMUTH));
      const projH =
        deckD * Math.cos(ISO_POLAR) + (tileH + 0.35) * Math.sin(ISO_POLAR);

      const fitW = (projW * 0.52) / (tanHalfH * 0.78);
      const fitH = (projH * 0.54) / (tanHalfV * 0.62);
      return Math.max(fitW, fitH) + deckD * 0.34;
    }

    function applyCameraOpticalOffset(w: number, h: number) {
      // Shift visual optical center UP by ~7.5% of screen height so the entire plinth
      // floats serenely above the bottom console + Dynamic Island without ever clipping.
      const shiftY = Math.round(h * (w < 640 ? 0.09 : 0.075));
      camera.aspect = w / Math.max(1, h);
      camera.setViewOffset(w, h, 0, shiftY, w, h);
      camera.updateProjectionMatrix();
    }

    applyCameraOpticalOffset(viewW, viewH);

    let isoRadius = computeFitRadius(viewW, viewH, 'iso');
    let overheadRadius = computeFitRadius(viewW, viewH, 'overhead');
    let activePreset: 'iso' | 'overhead' = 'iso';

    const camState = {
      azimuth: ISO_AZIMUTH,
      polar: ISO_POLAR,
      radius: isoRadius,
      targetX: 0,
      targetY: 0.32,
      targetZ: deckCenterZ,
    };
    const camGoal = { ...camState };

    type AnimMode = 'idle' | 'toppling' | 'resetting';
    let animMode: AnimMode = 'idle';
    let animElapsed = 0;
    let waveEndTime = 1.6;
    let completionNotified = false;

    controllerRef.current = {
      startTopple: () => {
        animMode = 'toppling';
        animElapsed = 0;
        completionNotified = false;
        onCameraModeChangeRef.current?.('cinema');

        for (const item of items) {
          item.angle = 0;
          item.pivot.rotation.x = 0;
          item.clacked = false;
          item.fallStartTime = 0.62 + item.row * 0.23 + item.col * 0.042;
        }
        const lastStart = items.reduce(
          (mx, it) => Math.max(mx, it.fallStartTime),
          0.62,
        );
        waveEndTime = lastStart + 0.58;
        wakeLoop();
      },
      startReset: () => {
        animMode = 'resetting';
        animElapsed = 0;
        activePreset = 'iso';
        onCameraModeChangeRef.current?.('iso');
        camGoal.azimuth = ISO_AZIMUTH;
        camGoal.polar = ISO_POLAR;
        camGoal.radius = isoRadius;
        camGoal.targetX = 0;
        camGoal.targetY = 0.32;
        camGoal.targetZ = deckCenterZ;

        const maxIdx = Math.max(1, items.length - 1);
        for (const item of items) {
          item.fallStartTime = ((maxIdx - item.index) / maxIdx) * 0.45;
          item.clacked = false;
        }
        wakeLoop();
      },
      setPreset: (preset) => {
        if (animMode === 'toppling') return;
        animMode = 'idle';
        activePreset = preset;
        onCameraModeChangeRef.current?.(preset);
        if (preset === 'overhead') {
          camGoal.azimuth = 0;
          camGoal.polar = 0.06;
          camGoal.radius = overheadRadius;
          camGoal.targetX = 0;
          camGoal.targetY = 0;
          camGoal.targetZ = deckCenterZ + 0.08;
        } else {
          camGoal.azimuth = ISO_AZIMUTH;
          camGoal.polar = ISO_POLAR;
          camGoal.radius = isoRadius;
          camGoal.targetX = 0;
          camGoal.targetY = 0.32;
          camGoal.targetZ = deckCenterZ;
        }
        wakeLoop();
      },
    };

    // If topple was triggered right as lazy Domino3DStage mounted, start it now that WebGL is ready
    if (toppleTriggerRef.current > 0 && toppleTriggerRef.current !== lastHandledToppleRef.current) {
      lastHandledToppleRef.current = toppleTriggerRef.current;
      controllerRef.current.startTopple();
    }

    // Locked-angle interaction (hover elevation + click tile; NO free dragging/zooming)
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2(-9, -9);
    let downX = 0;
    let downY = 0;
    let hoveredIdx = -1;
    const domEl = renderer.domElement;

    function updatePointerNdc(clientX: number, clientY: number) {
      const rect = domEl.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    }

    function onPointerDown(e: PointerEvent) {
      if (e.button !== 0) return;
      downX = e.clientX;
      downY = e.clientY;
    }

    function onPointerMove(e: PointerEvent) {
      if (e.pointerType === 'touch' || animMode !== 'idle') return;
      updatePointerNdc(e.clientX, e.clientY);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(pickableMeshes, false);
      const nextIdx =
        hits.length > 0 ? Number(hits[0].object.userData.tileIndex ?? -1) : -1;
      if (nextIdx !== hoveredIdx) {
        hoveredIdx = nextIdx;
        domEl.style.cursor = nextIdx >= 0 ? 'pointer' : 'default';
        if (nextIdx >= 0 && items[nextIdx]) {
          const t = items[nextIdx].tile;
          onHoverInfoChangeRef.current?.(
            `DAY ${String(t.tileIndex + 1).padStart(2, '0')} · ${t.dateKey} · ${t.readingWords ?? 0} 字`,
          );
        } else {
          onHoverInfoChangeRef.current?.(null);
        }
        wakeLoop();
      }
    }

    function onPointerUp(e: PointerEvent) {
      if (e.button !== 0) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) < 10) {
        updatePointerNdc(e.clientX, e.clientY);
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(pickableMeshes, false);
        if (hits.length > 0) {
          const hitIdx = Number(hits[0].object.userData.tileIndex ?? -1);
          const item = items[hitIdx];
          if (item) {
            if (soundEnabledRef.current) playDominoClack(item.index);
            onSelectTileRef.current(item.tile);
          }
        }
      }
    }

    function onPointerLeave() {
      if (hoveredIdx !== -1) {
        hoveredIdx = -1;
        domEl.style.cursor = 'default';
        onHoverInfoChangeRef.current?.(null);
        wakeLoop();
      }
    }

    domEl.style.cursor = 'default';
    domEl.addEventListener('pointerdown', onPointerDown);
    domEl.addEventListener('pointermove', onPointerMove);
    domEl.addEventListener('pointerup', onPointerUp);
    domEl.addEventListener('pointerleave', onPointerLeave);

    const ro = new ResizeObserver(() => {
      viewW = container.clientWidth || 640;
      viewH = container.clientHeight || 420;
      applyCameraOpticalOffset(viewW, viewH);
      renderer.setSize(viewW, viewH);
      isoRadius = computeFitRadius(viewW, viewH, 'iso');
      overheadRadius = computeFitRadius(viewW, viewH, 'overhead');
      if (animMode === 'idle') {
        camGoal.radius = activePreset === 'overhead' ? overheadRadius : isoRadius;
        camState.radius = camGoal.radius;
      }
      renderer.render(scene, camera);
      wakeLoop();
    });
    ro.observe(container);

    let rafId = 0;
    let prevTs = performance.now();

    function wakeLoop() {
      if (disposed || document.hidden || rafId !== 0) return;
      prevTs = performance.now();
      rafId = window.requestAnimationFrame(animate);
    }

    function animate(nowTs: number) {
      rafId = 0;
      if (disposed || document.hidden) {
        return;
      }
      const dt = Math.min(0.05, (nowTs - prevTs) / 1000);
      prevTs = nowTs;

      if (animMode === 'toppling') {
        animElapsed += dt;

        // 3-Stage Cinematic Camera Choreography
        if (animElapsed < 0.65) {
          camGoal.azimuth = -0.44;
          camGoal.polar = 1.15;
          camGoal.radius = isoRadius * 0.88;
          camGoal.targetX = -boardW * 0.1;
          camGoal.targetY = 0.42;
          camGoal.targetZ = deckCenterZ - boardD * 0.18;
        } else if (animElapsed < waveEndTime) {
          const p = Math.min(
            1,
            (animElapsed - 0.65) / Math.max(0.3, waveEndTime - 0.65),
          );
          const easeP = 1 - Math.pow(1 - p, 2);
          camGoal.azimuth = -0.44 + easeP * 0.68;
          camGoal.polar = 1.15 - easeP * 0.24;
          camGoal.radius = isoRadius * (0.88 + easeP * 0.14);
          camGoal.targetX = -boardW * 0.1 * (1 - easeP);
          camGoal.targetY = 0.42 - easeP * 0.24;
          camGoal.targetZ = deckCenterZ - boardD * 0.18 + easeP * (boardD * 0.42);
        } else {
          camGoal.azimuth = 0;
          camGoal.polar = 0.06;
          camGoal.radius = overheadRadius;
          camGoal.targetX = 0;
          camGoal.targetY = 0;
          camGoal.targetZ = deckCenterZ + 0.08;

          if (!completionNotified && animElapsed > waveEndTime + 1.15) {
            completionNotified = true;
            animMode = 'idle';
            activePreset = 'overhead';
            onCameraModeChangeRef.current?.('overhead');
            onToppleCompleteRef.current?.();
          }
        }

        for (const item of items) {
          const localT = animElapsed - item.fallStartTime;
          if (localT <= 0) continue;

          if (!item.clacked) {
            item.clacked = true;
            if (soundEnabledRef.current) {
              playDominoToppleHit(item.index);
            }
          }

          const fallDuration = 0.34;
          if (localT < fallDuration) {
            const u = localT / fallDuration;
            item.angle = FALLEN_ANGLE * Math.pow(u, 2.2);
          } else {
            const bt = localT - fallDuration;
            const bounce = Math.exp(-bt * 16) * Math.sin(bt * 34) * 0.065;
            item.angle = Math.min(FALLEN_ANGLE + 0.02, FALLEN_ANGLE - Math.abs(bounce));
          }
          item.pivot.rotation.x = item.angle;
        }
      } else if (animMode === 'resetting') {
        animElapsed += dt;
        let allUp = true;
        for (const item of items) {
          const localT = animElapsed - item.fallStartTime;
          if (localT < 0) {
            allUp = false;
            continue;
          }
          const riseDuration = 0.38;
          if (localT < riseDuration) {
            allUp = false;
            const u = localT / riseDuration;
            const backOut = 1 - Math.pow(1 - u, 3);
            const overshoot = Math.sin(u * Math.PI) * -0.07;
            item.angle = FALLEN_ANGLE * (1 - backOut) + overshoot;
            item.pivot.rotation.x = item.angle;
            if (!item.clacked && u > 0.35) {
              item.clacked = true;
              if (soundEnabledRef.current && item.index % 2 === 0) {
                playDominoClack(item.index);
              }
            }
          } else {
            item.angle = 0;
            item.pivot.rotation.x = 0;
          }
        }
        if (allUp && animElapsed > 0.95) {
          animMode = 'idle';
        }
      }

      // Crisp hardware hover elevation
      let maxHoverDelta = 0;
      for (const item of items) {
        const goalLift = animMode === 'idle' && item.index === hoveredIdx ? 0.13 : 0;
        const diff = goalLift - item.hoverLift;
        if (Math.abs(diff) > maxHoverDelta) maxHoverDelta = Math.abs(diff);
        item.hoverLift += diff * Math.min(1, dt * 16);
        item.pivot.position.y = item.baseY + item.hoverLift;
      }

      // Silky critically-damped camera interpolation
      const damp = Math.min(1, dt * (animMode === 'toppling' ? 4.4 : 7.8));
      const dAz = camGoal.azimuth - camState.azimuth;
      const dPo = camGoal.polar - camState.polar;
      const dRa = camGoal.radius - camState.radius;
      const dTx = camGoal.targetX - camState.targetX;
      const dTy = camGoal.targetY - camState.targetY;
      const dTz = camGoal.targetZ - camState.targetZ;
      const maxCamDelta = Math.max(
        Math.abs(dAz),
        Math.abs(dPo),
        Math.abs(dRa),
        Math.abs(dTx),
        Math.abs(dTy),
        Math.abs(dTz),
      );
      camState.azimuth += dAz * damp;
      camState.polar += dPo * damp;
      camState.radius += dRa * damp;
      camState.targetX += dTx * damp;
      camState.targetY += dTy * damp;
      camState.targetZ += dTz * damp;

      const settled =
        animMode === 'idle' && maxHoverDelta < 0.0006 && maxCamDelta < 0.0006;
      if (settled) {
        camState.azimuth = camGoal.azimuth;
        camState.polar = camGoal.polar;
        camState.radius = camGoal.radius;
        camState.targetX = camGoal.targetX;
        camState.targetY = camGoal.targetY;
        camState.targetZ = camGoal.targetZ;
        for (const item of items) {
          item.hoverLift = item.index === hoveredIdx ? 0.13 : 0;
          item.pivot.position.y = item.baseY + item.hoverLift;
        }
      }

      const sinP = Math.sin(camState.polar);
      camera.position.set(
        camState.targetX + camState.radius * sinP * Math.sin(camState.azimuth),
        camState.targetY + camState.radius * Math.cos(camState.polar),
        camState.targetZ + camState.radius * sinP * Math.cos(camState.azimuth),
      );
      camera.lookAt(camState.targetX, camState.targetY, camState.targetZ);

      renderer.render(scene, camera);

      // On-demand rendering: sleep at 0fps when camera & hover animations have settled!
      if (!settled && !disposed && !document.hidden) {
        rafId = window.requestAnimationFrame(animate);
      }
    }

    const onVisibilityChange = () => {
      if (!document.hidden) {
        wakeLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    wakeLoop();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      ro.disconnect();
      domEl.removeEventListener('pointerdown', onPointerDown);
      domEl.removeEventListener('pointermove', onPointerMove);
      domEl.removeEventListener('pointerup', onPointerUp);
      domEl.removeEventListener('pointerleave', onPointerLeave);
      infiniteFloorGeo.dispose();
      infiniteFloorMat.dispose();
      deckGeo.dispose();
      deckMat.dispose();
      bedGeo.dispose();
      bedMat.dispose();
      badgeGeo.dispose();
      socketGeo.dispose();
      socketMat.dispose();
      fullBodyGeo.dispose();
      lockedBodyGeo.dispose();
      frontPlateFullGeo.dispose();
      frontPlateLockedGeo.dispose();
      backPlateFullGeo.dispose();
      backPlateLockedGeo.dispose();
      envTarget.dispose();
      createdTextures.forEach((t) => t.dispose());
      createdMaterials.forEach((m) => m.dispose());
      renderer.dispose();
    };
  }, [
    plan.id,
    plan.gridRows,
    plan.gridCols,
    plan.coverImageDataUrl,
    plan.dailyWordThreshold,
    visualSignature,
    darkMode,
  ]);

  return (
    <div className="relative w-full h-dvh overflow-hidden select-none touch-none">
      <div ref={mountRef} className="w-full h-full" />
      {/* Whisper-light Naoshima gallery sunlight kissing the domino stage */}
      <div
        className="gallery-window-light opacity-50"
        aria-hidden="true"
      />
    </div>
  );
}
