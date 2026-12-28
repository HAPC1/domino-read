import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  Highlighter,
  PenTool,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { playDominoClack } from '../../services/sound';
import type {
  HighlightColor,
  InkStrokePoint,
  InkStrokeRecord,
} from '../../types/domino';

interface RecognizedSentence {
  text: string;
  side: 'left' | 'right';
  colorKey: HighlightColor;
}

interface TouchAnnotationLayerProps {
  active: boolean;
  pageKey: string;
  savedStrokes: InkStrokeRecord[];
  onStrokesChange: (pageKey: string, strokes: InkStrokeRecord[]) => void;
  onExit: () => void;
  onEnterAI: (sentence: string, selectionSide: 'left' | 'right') => void;
  onSaveHighlight: (sentence: string, colorKey: HighlightColor) => void;
}

const INK_COLORS: Array<{
  key: HighlightColor;
  label: string;
  pen: string;
  marker: string;
}> = [
  { key: 'amber', label: '奶油黄', pen: '#c9a24b', marker: 'rgba(230, 201, 130, 0.36)' },
  { key: 'sage', label: '抹茶绿', pen: '#5c9170', marker: 'rgba(143, 184, 157, 0.34)' },
  { key: 'sky', label: '雾霾蓝', pen: '#5485b0', marker: 'rgba(138, 180, 216, 0.34)' },
  { key: 'rose', label: '蜜桃粉', pen: '#c47165', marker: 'rgba(223, 161, 151, 0.36)' },
];

function findSentenceForStroke(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): { text: string; side: 'left' | 'right' } | null {
  const paras = Array.from(
    document.querySelectorAll<HTMLElement>('[id^="para-"]'),
  );
  if (paras.length === 0) return null;

  const probeTop = minY - 28;
  const probeBottom = maxY + 10;
  const probeLeft = minX - 12;
  const probeRight = maxX + 12;
  const strokeMidX = (minX + maxX) / 2;

  let bestSentence = '';
  let bestScore = 0;

  for (const para of paras) {
    const pRect = para.getBoundingClientRect();
    if (
      pRect.width === 0 ||
      pRect.height === 0 ||
      pRect.bottom < probeTop ||
      pRect.top > probeBottom ||
      pRect.right < probeLeft ||
      pRect.left > probeRight
    ) {
      continue;
    }

    const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
    const segments: Array<{ node: Text; start: number; end: number }> = [];
    let fullText = '';
    let n: Node | null = walker.nextNode();
    while (n) {
      const tNode = n as Text;
      const val = tNode.nodeValue ?? '';
      if (val && !tNode.parentElement?.closest('button')) {
        segments.push({
          node: tNode,
          start: fullText.length,
          end: fullText.length + val.length,
        });
        fullText += val;
      }
      n = walker.nextNode();
    }

    if (fullText.trim().length < 2) continue;

    const sentenceRanges: Array<{ start: number; end: number; text: string }> = [];
    const re = /[^。！？!?.…；;\n]+[。！？!?.…；;]?/g;
    let m: RegExpExecArray | null = re.exec(fullText);
    while (m) {
      const s = m[0].trim();
      if (s.length >= 2) {
        sentenceRanges.push({
          start: m.index,
          end: m.index + m[0].length,
          text: s,
        });
      }
      m = re.exec(fullText);
    }

    if (sentenceRanges.length === 0) {
      sentenceRanges.push({ start: 0, end: fullText.length, text: fullText.trim() });
    }

    const range = document.createRange();
    for (const sr of sentenceRanges) {
      const startSeg = segments.find((sg) => sr.start >= sg.start && sr.start < sg.end);
      const endSeg = segments.find((sg) => sr.end > sg.start && sr.end <= sg.end);
      if (!startSeg || !endSeg) continue;

      try {
        range.setStart(startSeg.node, sr.start - startSeg.start);
        range.setEnd(endSeg.node, sr.end - endSeg.start);
        const rects = Array.from(range.getClientRects());
        let overlapArea = 0;
        for (const r of rects) {
          const ox = Math.max(0, Math.min(r.right, probeRight) - Math.max(r.left, probeLeft));
          const oy = Math.max(0, Math.min(r.bottom, probeBottom) - Math.max(r.top, probeTop));
          overlapArea += ox * oy;
        }
        if (overlapArea > bestScore) {
          bestScore = overlapArea;
          bestSentence = sr.text;
        }
      } catch {
        // ignore range boundary edge cases
      }
    }
  }

  if (!bestSentence || bestScore < 40) return null;
  return {
    text: bestSentence,
    side: strokeMidX < window.innerWidth / 2 ? 'left' : 'right',
  };
}

export const TouchAnnotationLayer = memo(function TouchAnnotationLayer({
  active,
  pageKey,
  savedStrokes,
  onStrokesChange,
  onExit,
  onEnterAI,
  onSaveHighlight,
}: TouchAnnotationLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<'pen' | 'marker'>('marker');
  const [colorKey, setColorKey] = useState<HighlightColor>('amber');
  const [recognized, setRecognized] = useState<RecognizedSentence | null>(null);

  const drawingRef = useRef<InkStrokeRecord | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activeColorDef =
    INK_COLORS.find((c) => c.key === colorKey) ?? INK_COLORS[0];

  const redraw = useCallback(
    (strokes: InkStrokeRecord[], liveStroke?: InkStrokeRecord | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;

      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const all = liveStroke ? [...strokes, liveStroke] : strokes;
      for (const st of all) {
        if (st.points.length < 2) continue;
        ctx.beginPath();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = st.color;
        ctx.lineWidth = st.tool === 'marker' ? 14 : 2.8;

        ctx.moveTo(st.points[0].nx * w, st.points[0].ny * h);
        for (let i = 1; i < st.points.length - 1; i++) {
          const x1 = st.points[i].nx * w;
          const y1 = st.points[i].ny * h;
          const x2 = st.points[i + 1].nx * w;
          const y2 = st.points[i + 1].ny * h;
          ctx.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
        }
        const last = st.points[st.points.length - 1];
        ctx.lineTo(last.nx * w, last.ny * h);
        ctx.stroke();
      }
      ctx.restore();
    },
    [],
  );

  useEffect(() => {
    redraw(savedStrokes);
  }, [savedStrokes, redraw, active]);

  useEffect(() => {
    const onResize = () => redraw(savedStrokes);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [savedStrokes, redraw]);

  useEffect(() => {
    setRecognized(null);
  }, [pageKey]);

  const canvasRectRef = useRef<DOMRect | null>(null);
  const redrawRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (redrawRafRef.current !== null) {
        window.cancelAnimationFrame(redrawRafRef.current);
        redrawRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!active) {
      if (redrawRafRef.current !== null) {
        window.cancelAnimationFrame(redrawRafRef.current);
        redrawRafRef.current = null;
      }
      activePointerIdRef.current = null;
      drawingRef.current = null;
      canvasRectRef.current = null;
    }
  }, [active]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active || activePointerIdRef.current !== null) return;
    e.preventDefault();
    e.stopPropagation();
    activePointerIdRef.current = e.pointerId;
    const rect = e.currentTarget.getBoundingClientRect();
    canvasRectRef.current = rect;
    const pt: InkStrokePoint = {
      nx: (e.clientX - rect.left) / Math.max(1, rect.width),
      ny: (e.clientY - rect.top) / Math.max(1, rect.height),
      pressure: e.pressure || 0.5,
    };
    const stroke: InkStrokeRecord = {
      points: [pt],
      color: tool === 'marker' ? activeColorDef.marker : activeColorDef.pen,
      colorKey,
      tool,
    };
    drawingRef.current = stroke;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic/cancelled pointer events may reject capture
    }
    setRecognized(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    const rect = canvasRectRef.current ?? e.currentTarget.getBoundingClientRect();
    drawingRef.current.points.push({
      nx: (e.clientX - rect.left) / Math.max(1, rect.width),
      ny: (e.clientY - rect.top) / Math.max(1, rect.height),
      pressure: e.pressure || 0.5,
    });
    if (redrawRafRef.current === null) {
      redrawRafRef.current = window.requestAnimationFrame(() => {
        redrawRafRef.current = null;
        redraw(savedStrokes, drawingRef.current);
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    if (redrawRafRef.current !== null) {
      window.cancelAnimationFrame(redrawRafRef.current);
      redrawRafRef.current = null;
    }
    activePointerIdRef.current = null;
    const finished = drawingRef.current;
    drawingRef.current = null;
    if (!finished || finished.points.length < 2) return;

    const nextStrokes = [...savedStrokes, finished];
    onStrokesChange(pageKey, nextStrokes);
    redraw(nextStrokes);

    const rect = e.currentTarget.getBoundingClientRect();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of finished.points) {
      const vx = rect.left + p.nx * rect.width;
      const vy = rect.top + p.ny * rect.height;
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
    }

    if (Math.hypot(maxX - minX, maxY - minY) >= 24) {
      const hit = findSentenceForStroke(minX, maxX, minY, maxY);
      if (hit) {
        playDominoClack(2);
        setRecognized({
          text: hit.text,
          side: hit.side,
          colorKey: finished.colorKey,
        });
      }
    }
  };

  const handleUndo = () => {
    if (savedStrokes.length === 0) return;
    onStrokesChange(pageKey, savedStrokes.slice(0, -1));
    setRecognized(null);
    playDominoClack(0);
  };

  const handleClear = () => {
    if (savedStrokes.length === 0) return;
    onStrokesChange(pageKey, []);
    setRecognized(null);
    playDominoClack(0);
  };

  if (!active && savedStrokes.length === 0) return null;

  return (
    <>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={(e) => {
          if (activePointerIdRef.current === e.pointerId) {
            activePointerIdRef.current = null;
            drawingRef.current = null;
            redraw(savedStrokes);
          }
        }}
        className={`fixed inset-0 w-full h-full z-20 ${
          active ? 'pointer-events-auto touch-none cursor-crosshair' : 'pointer-events-none'
        }`}
      />

      {/* Smart Sentence Recognition → Auto-Prompt to Enter AI Companion */}
      {active && recognized && (
        <div
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-40 panel rounded-[22px] p-3.5 w-[92vw] max-w-md space-y-2.5 backdrop-blur-2xl shadow-2xl"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 94%, transparent)',
            color: 'var(--text)',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div
                className="text-[10px] font-medium inline-flex items-center gap-1"
                style={{ color: 'var(--tint-lilac-ink)' }}
              >
                <Sparkles className="w-3 h-3" />
                <span>已识别笔迹对应句段 · 是否进入 AI 伴读？</span>
              </div>
              <p className="text-xs line-clamp-2 leading-relaxed">
                「{recognized.text}」
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRecognized(null)}
              className="p-1 rounded-full hover:bg-[var(--surface-2)] shrink-0"
              aria-label="忽略"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => {
                const target = recognized;
                setRecognized(null);
                onEnterAI(target.text, target.side);
              }}
              className="btn-primary flex-1 py-1.5 px-3 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>进入 AI 伴读</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const target = recognized;
                setRecognized(null);
                onSaveHighlight(target.text, target.colorKey);
              }}
              className="btn-ghost py-1.5 px-3 rounded-full text-xs inline-flex items-center gap-1"
            >
              <Check className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
              <span>存为高亮</span>
            </button>
          </div>
        </div>
      )}

      {/* Compact Floating Pen Toolbar Pill */}
      {active && (
        <div
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 px-3 py-2 rounded-full border backdrop-blur-2xl flex items-center gap-1.5 shadow-xl max-w-[94vw] overflow-x-auto"
          style={{
            marginBottom: 'var(--safe-bottom)',
            backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text)',
          }}
        >
          <button
            type="button"
            onClick={() => setTool('marker')}
            className="p-1.5 rounded-full transition"
            style={{
              backgroundColor: tool === 'marker' ? 'var(--surface-2)' : 'transparent',
            }}
            title="荧光笔（涂抹/下划线）"
          >
            <Highlighter className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setTool('pen')}
            className="p-1.5 rounded-full transition"
            style={{
              backgroundColor: tool === 'pen' ? 'var(--surface-2)' : 'transparent',
            }}
            title="细钢笔（圈画/批注）"
          >
            <PenTool className="w-4 h-4" />
          </button>

          <span className="w-[1px] h-4 mx-0.5 shrink-0" style={{ backgroundColor: 'var(--border-strong)' }} />

          {INK_COLORS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setColorKey(c.key)}
              title={c.label}
              className="w-5 h-5 rounded-full shrink-0 border-2 transition"
              style={{
                backgroundColor: c.pen,
                borderColor: colorKey === c.key ? 'var(--text)' : 'transparent',
                transform: colorKey === c.key ? 'scale(1.15)' : undefined,
              }}
            />
          ))}

          <span className="w-[1px] h-4 mx-0.5 shrink-0" style={{ backgroundColor: 'var(--border-strong)' }} />

          <button
            type="button"
            disabled={savedStrokes.length === 0}
            onClick={handleUndo}
            className="p-1.5 rounded-full hover:bg-[var(--surface-2)] disabled:opacity-30 transition"
            title="撤销上一笔"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={savedStrokes.length === 0}
            onClick={handleClear}
            className="p-1.5 rounded-full hover:bg-[var(--surface-2)] disabled:opacity-30 transition"
            title="清空本页笔迹"
          >
            <Eraser className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onExit}
            className="ml-1 px-3 py-1 rounded-full text-xs font-medium btn-primary shrink-0"
          >
            完成
          </button>
        </div>
      )}
    </>
  );
});
