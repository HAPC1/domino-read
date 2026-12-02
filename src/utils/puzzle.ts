import type { CSSProperties } from 'react';

export interface PuzzleSliceStyleInput {
  imageDataUrl: string;
  tileIndex: number;
  rows: number;
  cols: number;
}

export function getPuzzleSliceStyle({
  imageDataUrl,
  tileIndex,
  rows,
  cols,
}: PuzzleSliceStyleInput): CSSProperties {
  const row = Math.floor(tileIndex / cols);
  const col = tileIndex % cols;
  const posX = cols > 1 ? (col / (cols - 1)) * 100 : 50;
  const posY = rows > 1 ? (row / (rows - 1)) * 100 : 50;

  return {
    backgroundImage: `url(${imageDataUrl})`,
    backgroundSize: `${cols * 100}% ${rows * 100}%`,
    backgroundPosition: `${posX}% ${posY}%`,
    backgroundRepeat: 'no-repeat',
  };
}

export async function compressAndCropPlanImage(
  file: File,
  cols: number,
  rows: number,
  maxEdge = 1600,
): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('解析图片失败'));
    el.src = dataUrl;
  });

  const targetRatio = cols / Math.max(1, rows);
  const srcRatio = img.width / Math.max(1, img.height);

  let sx = 0;
  let sy = 0;
  let sw = img.width;
  let sh = img.height;

  if (srcRatio > targetRatio) {
    sw = img.height * targetRatio;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / targetRatio;
    sy = (img.height - sh) / 2;
  }

  let outW = sw;
  let outH = sh;
  if (Math.max(outW, outH) > maxEdge) {
    if (outW >= outH) {
      outH = Math.round((outH * maxEdge) / outW);
      outW = maxEdge;
    } else {
      outW = Math.round((outW * maxEdge) / outH);
      outH = maxEdge;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(outW));
  canvas.height = Math.max(1, Math.round(outH));
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;

  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}
