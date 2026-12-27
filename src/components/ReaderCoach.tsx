import { useEffect, useState } from 'react';
import { Eye, Highlighter, Sparkles, X } from 'lucide-react';
import { useModalA11y } from '../hooks/useModalA11y';
import { recordDiagnostic } from '../services/storageGuard';

const COACH_KEY = 'domino_read_reader_coach_v1';

/**
 * 阅读器首次使用引导（只出现一次，可跳过；面向 10 岁小孩的 3 步直白说明）。
 */
export function ReaderCoach() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(COACH_KEY) !== '1') {
        const timer = window.setTimeout(() => setVisible(true), 700);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // localStorage 不可用时直接跳过引导
    }
    return undefined;
  }, []);

  function close() {
    try {
      localStorage.setItem(COACH_KEY, '1');
    } catch (err) {
      recordDiagnostic(
        'warn',
        'readerCoach.storage',
        `Failed to dismiss reader coach: ${err instanceof Error ? err.message : 'unknown'}`,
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
      aria-labelledby="reader-coach-title"
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm modal-backdrop-in"
      onClick={close}
    >
      <div
        className="panel w-full max-w-sm rounded-[26px] p-5 space-y-4 modal-sheet-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 id="reader-coach-title" className="font-editorial text-base font-semibold">
              阅读小贴士
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              3 个动作，10 秒就能顺手读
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
            <Eye className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--brand)' }} />
            <span>
              <b>点屏幕中间</b>：打开目录、字体和进度；<b>点两边</b>直接翻页。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Highlighter
              className="w-4 h-4 shrink-0 mt-0.5"
              style={{ color: 'var(--tint-butter-ink)' }}
            />
            <span>
              <b>长按或划一句</b>：可以划线收藏、写想法，或者直接问 AI。
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Sparkles className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
            <span>
              <b>存成拼图</b>：和 AI 聊完点「存为拼图」，自动记进思考卡片。
            </span>
          </li>
        </ul>
        <button
          type="button"
          onClick={close}
          className="btn-brand w-full py-2.5 rounded-full text-xs font-semibold"
        >
          懂啦，开始看书
        </button>
      </div>
    </div>
  );
}
