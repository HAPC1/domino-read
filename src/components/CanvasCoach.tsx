import { useEffect, useState } from 'react';
import { Layers, Move, ZoomIn, X } from 'lucide-react';
import { useModalA11y } from '../hooks/useModalA11y';
import { recordDiagnostic } from '../services/storageGuard';

const COACH_KEY = 'domino_read_canvas_coach_v1';

/**
 * 灵感画布首次使用手势说明（只出现一次，可跳过）。
 */
export function CanvasCoach() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(COACH_KEY) !== '1') {
        const timer = window.setTimeout(() => setVisible(true), 700);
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
    } catch (err) {
      recordDiagnostic(
        'warn',
        'canvasCoach.storage',
        `Failed to dismiss canvas coach: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
    setVisible(false);
  }

  const dialogRef = useModalA11y<HTMLDivElement>(visible, close);

  if (!visible) return null;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="canvas-coach-title"
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm modal-backdrop-in"
      onClick={(e) => {
        e.stopPropagation();
        close();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="panel w-full max-w-sm rounded-[26px] p-5 space-y-4 modal-sheet-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 id="canvas-coach-title" className="font-editorial text-base font-semibold">
              画布怎么玩
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              像贴便利贴一样自由摆卡片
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
          <li className="flex items-start gap-2.5">
            <ZoomIn className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--brand)' }} />
            <span>
              <b>双指放大缩小</b>（电脑用滚轮，或点右下角 ± 按钮）。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Move className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
            <span>
              <b>拖空白处移动画布</b>；迷路了点右下角「归位」一键回到中间。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Layers className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-sky)' }} />
            <span>
              <b>点卡片</b>可以换颜色、改文字；拖边缘小圆点就能连线。
            </span>
          </li>
        </ul>
        <button
          type="button"
          onClick={close}
          className="btn-brand w-full py-2.5 rounded-full text-xs font-semibold"
        >
          懂啦，开始整理
        </button>
      </div>
    </div>
  );
}
