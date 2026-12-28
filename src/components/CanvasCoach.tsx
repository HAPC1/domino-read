import { useEffect, useState } from 'react';
import { GitBranch, Layers, Pencil, Plus, ZoomIn, X } from 'lucide-react';
import { useModalA11y } from '../hooks/useModalA11y';
import { recordDiagnostic } from '../services/storageGuard';

const COACH_KEY = 'domino_read_canvas_coach_v1';

interface CanvasCoachProps {
  forceOpen?: boolean;
  onCloseForce?: () => void;
}

/**
 * 灵感画布快速上手指引（首次自动弹出一次，也可随时点 ? 按钮重看）。
 */
export function CanvasCoach({ forceOpen = false, onCloseForce }: CanvasCoachProps) {
  const [autoVisible, setAutoVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(COACH_KEY) !== '1') {
        const timer = window.setTimeout(() => setAutoVisible(true), 700);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // ignore
    }
    return undefined;
  }, []);

  const visible = autoVisible || forceOpen;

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
    setAutoVisible(false);
    onCloseForce?.();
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
            <Plus className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--brand)' }} />
            <span>
              <b>放卡片</b>：双击空白处建便签，或点下方「+ 元件」放入拼图、书封、贴纸和 AI 聊天。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Pencil className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
            <span>
              <b>防误触编辑</b>：默认浏览防碰乱，点下方「编辑」即可自由拖位、改尺寸和换颜色。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <GitBranch className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-lilac)' }} />
            <span>
              <b>画线串思路</b>：切「批注」手绘连两张卡自动变连线，切「思路」纯净看知识网。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <ZoomIn className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-sky)' }} />
            <span>
              <b>缩放与归位</b>：双指缩放（电脑用滚轮），迷路了点「归位」一键回到所有卡片中间。
            </span>
          </li>
        </ul>
        <div
          className="rounded-xl px-3 py-2 text-[11px] flex items-center gap-2"
          style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
        >
          <Layers className="w-3.5 h-3.5 shrink-0" />
          <span>随时可以点缩放条上的「?」再看一遍这个小抄。</span>
        </div>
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
