import { useEffect, useState } from 'react';
import { Layers, Move, ZoomIn, X } from 'lucide-react';

const COACH_KEY = 'domino_read_canvas_coach_v1';

/**
 * v1.9：灵感画布首次使用手势说明（只出现一次，可跳过）。
 */
export function CanvasCoach() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(COACH_KEY) !== '1') {
        const timer = window.setTimeout(() => setVisible(true), 900);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // ignore
    }
    return undefined;
  }, []);

  function close() {
    try {
      localStorage.setItem(COACH_KEY, '1');
    } catch {
      // ignore
    }
    setVisible(false);
  }

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="canvas-coach-title"
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
      onClick={(e) => {
        e.stopPropagation();
        close();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="panel w-full max-w-sm rounded-[26px] p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 id="canvas-coach-title" className="text-sm font-semibold">
              画布手势小贴士
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              四个手势，自由摆放你的思考
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="关闭引导"
            className="w-8 h-8 rounded-full inline-flex items-center justify-center btn-ghost"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <ul className="space-y-2.5 text-xs leading-relaxed">
          <li className="flex items-start gap-2">
            <ZoomIn className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-sky)' }} />
            <span>
              <b>双指缩放</b>（桌面滚轮或右下角 ± 按钮）：放大缩小画幕。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <Move className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
            <span>
              <b>拖拽空白处</b>：平移画布；右下角「总览归位」一键回到全貌。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <Layers className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-lilac)' }} />
            <span>
              <b>点击卡片</b>：出现操作栏；「排版编辑」可改配色、缩放、旋转、图层，手机上更多工具收在「更多」里。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="w-4 h-4 shrink-0 mt-0.5 text-center leading-4">✎</span>
            <span>
              <b>连线</b>：拖拽卡片边缘的小圆点到另一张卡片，建立思路连线。
            </span>
          </li>
        </ul>
        <button
          type="button"
          onClick={close}
          className="btn-primary w-full py-2.5 rounded-full text-xs font-medium"
        >
          知道了
        </button>
      </div>
    </div>
  );
}
