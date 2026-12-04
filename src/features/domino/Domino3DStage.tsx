import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { playDominoClack, playDominoToppleHit } from '../../services/sound';
import type { DominoTile, ReadingPlan } from '../../types/domino';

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
}

// Teenage Engineering × Nordic Ceramic tactile matte palette (calibrated studio contrast)
const CERAMIC_PALETTE = [
  { body: '#e5efe8', accent: '#4f8c66', ink: '#16281d', backBg: '#e4eee7' }, // Sage Ceramic
  { body: '#e2ecf5', accent: '#4d82b0', ink: '#162838', backBg: '#e3edf6' }, // Mist Sky
  { body: '#f5eedc', accent: '#c09032', ink: '#35280d', backBg: '#f6efde' }, // Warm Ochre
  { body: '#ebe6f5', accent: '#826fb0', ink: '#261e3c', backBg: '#ece8f5' }, // Soft Lilac
  { body: '#f5e4de', accent: '#d86138', ink: '#3c1b11', backBg: '#f5e7e3' }, // TE Terracotta
];

const TE_SIGNAL_ORANGE = '#e85d2a';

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

  // Small Teenage Engineering signal-orange hardware square
  ctx.fillStyle = TE_SIGNAL_ORANGE;
  ctx.fillRect(14, 30, 18, 18);

  // Swiss industrial serial imprint
  ctx.fillStyle = darkMode ? 'rgba(244,244,245,0.48)' : 'rgba(24,24,27,0.46)';
  ctx.font = '700 26px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    `DR-${String(totalTiles).padStart(2, '0')}  //  ${String(litCount).padStart(2, '0')} LIT`,
    48,
    48,
  );

  // Micro calibration ticks on the right
  ctx.fillStyle = darkMode ? 'rgba(244,244,245,0.22)' : 'rgba(24,24,27,0.22)';
  for (let i = 0; i < 8; i++) {
    ctx.fillRect(360 + i * 16, 32, 3, i % 4 === 0 ? 18 : 10);
  }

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

  // Crisp tonal separation between locked stone keycaps and elevated porcelain lit tiles
  ctx.fillStyle = isLit
    ? darkMode
      ? '#2b2d33'
      : '#fdfcf9'
    : isRest
      ? darkMode
        ? '#1f2b36'
        : '#dfe9f3'
      : isDraft
        ? darkMode
          ? '#2a2b30'
          : '#ffffff'
        : darkMode
          ? '#232429'
          : '#dad7cf';
  ctx.fillRect(0, 0, w, h);

  // Precision inset hairline frame
  ctx.strokeStyle = isLit
    ? darkMode
      ? 'rgba(255,255,255,0.14)'
      : 'rgba(24,24,27,0.12)'
    : isDraft
      ? `${TE_SIGNAL_ORANGE}88`
      : darkMode
        ? 'rgba(255,255,255,0.08)'
        : 'rgba(24,24,27,0.11)';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  // Anodized color bar along top edge
  if (isLit) {
    ctx.fillStyle = palette.accent;
    ctx.fillRect(18, 18, w - 36, 16);
  } else if (isDraft) {
    ctx.fillStyle = TE_SIGNAL_ORANGE;
    ctx.fillRect(18, 18, w - 36, 14);
  } else if (isMissed) {
    ctx.fillStyle = '#d46e5e';
    ctx.fillRect(18, 18, 84, 12);
  }

  // High-contrast Swiss Mono Day Number
  const dayStr = String(tile.tileIndex + 1).padStart(2, '0');
  ctx.fillStyle = isLit || isDraft
    ? darkMode
      ? '#f4f4f5'
      : '#161618'
    : darkMode
      ? 'rgba(244,244,245,0.48)'
      : 'rgba(24,24,27,0.52)';
  ctx.font = '700 68px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(dayStr, 34, 110);

  // Tactile hardware status LED dot (top right)
  const ledColor = isLit
    ? palette.accent
    : isDraft
      ? TE_SIGNAL_ORANGE
      : isRest
        ? '#5b90bd'
        : isMissed
          ? '#d46e5e'
          : darkMode
            ? 'rgba(255,255,255,0.22)'
            : 'rgba(24,24,27,0.22)';

  ctx.fillStyle = darkMode ? 'rgba(0,0,0,0.42)' : 'rgba(24,24,27,0.12)';
  ctx.beginPath();
  ctx.arc(w - 52, 78, 16, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = ledColor;
  ctx.beginPath();
  ctx.arc(w - 52, 78, 10, 0, Math.PI * 2);
  ctx.fill();

  // Center precision domino divider groove
  ctx.fillStyle = darkMode ? 'rgba(255,255,255,0.14)' : 'rgba(24,24,27,0.16)';
  ctx.fillRect(34, 214, w - 68, 2.5);

  // Micro puzzle ceramic pips above the divider
  const puzzleCount = tile.puzzleIds?.length ?? 0;
  if (puzzleCount > 0) {
    const pipColors = ['#4f8c66', '#4d82b0', '#826fb0', TE_SIGNAL_ORANGE];
    const shown = Math.min(5, puzzleCount);
    for (let i = 0; i < shown; i++) {
      ctx.fillStyle = pipColors[i % pipColors.length];
      ctx.beginPath();
      ctx.arc(44 + i * 26, 182, 8.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (puzzleCount > 5) {
      ctx.fillStyle = darkMode ? '#d4d4d8' : '#52525b';
      ctx.font = '600 20px ui-monospace, monospace';
      ctx.fillText(`+${puzzleCount - 5}`, 44 + shown * 26, 189);
    }
  } else if (!isLocked) {
    ctx.fillStyle = darkMode ? 'rgba(255,255,255,0.34)' : 'rgba(24,24,27,0.36)';
    ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(tile.dateKey.slice(5), 34, 188);
  }

  // Lower half status label & hardware metrics
  const label = isLit
    ? tile.status === 'sealed'
      ? 'SEALED · 已封存'
      : 'LIT · 已点亮'
    : isRest
      ? 'REST · 休息日'
      : isDraft
        ? 'TODAY · 今日'
        : isMissed
          ? 'MAKEUP · 可补签'
          : tile.dateKey.slice(5);

  ctx.fillStyle = isLocked
    ? darkMode
      ? 'rgba(244,244,245,0.38)'
      : 'rgba(24,24,27,0.44)'
    : isDraft
      ? TE_SIGNAL_ORANGE
      : darkMode
        ? '#f4f4f5'
        : '#1f1f23';
  ctx.font = '600 24px "PingFang SC", -apple-system, sans-serif';
  ctx.fillText(label, 34, 276);

  const words = tile.readingWords ?? 0;
  if (!isLocked) {
    ctx.fillStyle = darkMode ? '#a1a1aa' : '#52525b';
    ctx.font = '600 23px ui-monospace, SFMono-Regular, Menlo, monospace';
    const metric =
      puzzleCount > 0
        ? `${words} W · ${puzzleCount} P`
        : words > 0
          ? `${words} 字`
          : `GOAL ${dailyThreshold}`;
    ctx.fillText(metric, 34, 322);

    // 10-segment hardware progress bar
    const segCount = 10;
    const segGap = 6;
    const totalBarW = w - 68;
    const segW = (totalBarW - segGap * (segCount - 1)) / segCount;
    const pct = isLit
      ? 1
      : Math.min(1, Math.max(words > 0 ? 0.1 : 0, words / Math.max(100, dailyThreshold)));
    const filledSegs = Math.round(pct * segCount);

    for (let s = 0; s < segCount; s++) {
      ctx.fillStyle =
        s < filledSegs
          ? isLit
            ? palette.accent
            : TE_SIGNAL_ORANGE
          : darkMode
            ? 'rgba(255,255,255,0.1)'
            : 'rgba(24,24,27,0.12)';
      ctx.fillRect(34 + s * (segW + segGap), h - 62, segW, 14);
    }
  } else {
    // Blind-debossed tactile dot matrix on locked keycap
    ctx.fillStyle = darkMode ? 'rgba(255,255,255,0.16)' : 'rgba(24,24,27,0.18)';
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.arc(44 + i * 24, h - 54, 4.5, 0, Math.PI * 2);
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

    ctx.fillStyle = palette.accent;
    ctx.fillRect(0, 0, w, 20);

    ctx.strokeStyle = `${palette.accent}66`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2 - 14, 72, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = palette.ink;
    ctx.font = '700 64px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(tile.tileIndex + 1).padStart(2, '0'), w / 2, h / 2 + 8);

    ctx.font = '500 24px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = `${palette.ink}aa`;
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
}: Domino3DStageProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (toppleTrigger > 0) controllerRef.current?.startTopple();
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

    // Seamless Studio Cyclorama Scene
    const scene = new THREE.Scene();
    const bgHex = darkMode ? 0x111114 : 0xf2f0eb;
    scene.background = new THREE.Color(bgHex);

    const FOV_DEG = 28; // Telephoto product-studio focal length (zero awkward perspective skew)
    let viewW = container.clientWidth || 640;
    let viewH = container.clientHeight || 420;
    const camera = new THREE.PerspectiveCamera(FOV_DEG, viewW / viewH, 0.1, 140);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(viewW, viewH);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = darkMode ? 1.02 : 0.96;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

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

    // Sculpted Architectural Studio Lighting (clear tonal separation & directional shadows)
    const hemi = new THREE.HemisphereLight(
      darkMode ? 0xd2d8e6 : 0xffffff,
      darkMode ? 0x141519 : 0xcbc7be,
      darkMode ? 0.48 : 0.45,
    );
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(
      darkMode ? 0xfff2e2 : 0xfffcf6,
      darkMode ? 1.48 : 1.32,
    );
    keyLight.position.set(-7.5, 16, 9.5);
    keyLight.castShadow = true;
    const shadowRes = window.innerWidth < 768 ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 48;
    const shadowSpan = Math.max(rows, cols) * 1.15 + 4.5;
    keyLight.shadow.camera.left = -shadowSpan;
    keyLight.shadow.camera.right = shadowSpan;
    keyLight.shadow.camera.top = shadowSpan;
    keyLight.shadow.camera.bottom = -shadowSpan;
    keyLight.shadow.bias = -0.00035;
    keyLight.shadow.radius = 3.2;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(
      darkMode ? 0x7da7cf : 0xe4edf7,
      darkMode ? 0.5 : 0.34,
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

    // 1. Seamless Infinite Shadow-Receiving Studio Floor
    const infiniteFloorGeo = new THREE.PlaneGeometry(140, 140);
    const infiniteFloorMat = new THREE.ShadowMaterial({
      opacity: darkMode ? 0.45 : 0.16,
    });
    const infiniteFloor = new THREE.Mesh(infiniteFloorGeo, infiniteFloorMat);
    infiniteFloor.rotation.x = -Math.PI / 2;
    infiniteFloor.position.y = -0.17;
    infiniteFloor.receiveShadow = true;
    scene.add(infiniteFloor);

    // 2. Two-Tier Teenage Engineering Anodized Field Tray Plinth
    const deckW = boardW + 1.38;
    const deckD = boardD + 1.48;
    const deckCenterZ = 0.14;

    const deckGeo = new RoundedBoxGeometry(deckW, 0.16, deckD, 4, 0.06);
    const deckMat = new THREE.MeshStandardMaterial({
      color: darkMode ? 0x1d1e22 : 0xdedbd3,
      roughness: 0.7,
      metalness: 0.12,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.position.set(0, -0.085, deckCenterZ);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    scene.add(deckMesh);

    // Precision inset inner bedplate creating a clean machined rim around the domino array
    const bedGeo = new RoundedBoxGeometry(
      boardW + 0.62,
      0.016,
      boardD + 0.58,
      3,
      0.02,
    );
    const bedMat = new THREE.MeshStandardMaterial({
      color: darkMode ? 0x15161a : 0xd2cfc6,
      roughness: 0.85,
      metalness: 0.06,
    });
    const bedMesh = new THREE.Mesh(bedGeo, bedMat);
    bedMesh.position.set(0, -0.004, deckCenterZ - 0.04);
    bedMesh.receiveShadow = true;
    scene.add(bedMesh);

    // Silk-screened Teenage Engineering hardware badge on front-left rim of plinth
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

    // Precision machined recessed socket under every domino slot
    const socketGeo = new RoundedBoxGeometry(
      tileW + 0.08,
      0.016,
      tileD + 0.08,
      2,
      0.008,
    );
    const socketMat = new THREE.MeshStandardMaterial({
      color: darkMode ? 0x0e0f12 : 0xc0bcb2,
      roughness: 0.92,
      metalness: 0.04,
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

    const createdTextures: THREE.Texture[] = [badgeTex];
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

      // Distinct tonal contrast: bright ceramic lit tiles vs cool matte chalk-grey locked keycaps
      const bodyHex = isLit
        ? darkMode
          ? '#303239'
          : palette.body
        : isDraft
          ? darkMode
            ? '#2f3137'
            : '#ffffff'
          : isRest
            ? darkMode
              ? '#212d39'
              : '#dce7f2'
            : darkMode
              ? '#24252a'
              : '#d7d4cc';

      const bodyMat = new THREE.MeshStandardMaterial({
        color: bodyHex,
        roughness: isLit ? 0.34 : isLocked ? 0.72 : 0.4,
        metalness: isLit ? 0.04 : 0.02,
      });

      const frontTex = drawLaserEtchedFront(tile, plan.dailyWordThreshold, darkMode);
      const backTex = drawBackArtworkPlate(tile, rows, cols, null);
      createdTextures.push(frontTex, backTex);

      const frontMat = new THREE.MeshStandardMaterial({
        map: frontTex,
        roughness: isLocked ? 0.68 : 0.42,
        metalness: 0.02,
      });

      const backMat = new THREE.MeshStandardMaterial({
        map: backTex,
        roughness: 0.36,
        metalness: 0.03,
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
      pickableMeshes.push(bodyMesh, frontPlate, backPlate);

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
          const updatedTex = drawBackArtworkPlate(item.tile, rows, cols, img);
          createdTextures.push(updatedTex);
          item.backMat.map = updatedTex;
          item.backMat.needsUpdate = true;
        }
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
      },
      setPreset: (preset) => {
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
      },
    };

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
      }
    });
    ro.observe(container);

    let rafId = 0;
    let prevTs = performance.now();

    function animate(nowTs: number) {
      rafId = window.requestAnimationFrame(animate);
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
      for (const item of items) {
        const goalLift = animMode === 'idle' && item.index === hoveredIdx ? 0.13 : 0;
        item.hoverLift += (goalLift - item.hoverLift) * Math.min(1, dt * 16);
        item.pivot.position.y = item.baseY + item.hoverLift;
      }

      // Silky critically-damped camera interpolation
      const damp = Math.min(1, dt * (animMode === 'toppling' ? 4.4 : 7.8));
      camState.azimuth += (camGoal.azimuth - camState.azimuth) * damp;
      camState.polar += (camGoal.polar - camState.polar) * damp;
      camState.radius += (camGoal.radius - camState.radius) * damp;
      camState.targetX += (camGoal.targetX - camState.targetX) * damp;
      camState.targetY += (camGoal.targetY - camState.targetY) * damp;
      camState.targetZ += (camGoal.targetZ - camState.targetZ) * damp;

      const sinP = Math.sin(camState.polar);
      camera.position.set(
        camState.targetX + camState.radius * sinP * Math.sin(camState.azimuth),
        camState.targetY + camState.radius * Math.cos(camState.polar),
        camState.targetZ + camState.radius * sinP * Math.cos(camState.azimuth),
      );
      camera.lookAt(camState.targetX, camState.targetY, camState.targetZ);

      renderer.render(scene, camera);
    }

    rafId = window.requestAnimationFrame(animate);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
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
    </div>
  );
}
