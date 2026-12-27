import { useEffect, useState } from 'react';
import { Eye, Highlighter, Sparkles, X } from 'lucide-react';

const COACH_KEY = 'domino_read_reader_coach_v1';

/**
 * v1.9：阅读器首次使用引导（只出现一次，可跳过）。
 * 说明三个核心但不易发现的交互：点中间唤出 HUD、划词摘录/问 AI、AI 对话存为拼图。
 */
export function ReaderCoach() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(COACH_KEY) !== '1') {
        const timer = window.setTimeout(() => setVisible(true), 900);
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
      aria-labelledby="reader-coach-title"
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
      onClick={close}
    >
      <div
        className="panel w-full max-w-sm rounded-[26px] p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 id="reader-coach-title" className="text-sm font-semibold">
              阅读小贴士
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              三个常用动作，30 秒就会了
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
            <Eye className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-sky)' }} />
            <span>
              <b>点屏幕中间</b>：唤出菜单（目录、书签、搜索、亮度、排版与进度）；点两侧翻页。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <Highlighter
              className="w-4 h-4 shrink-0 mt-0.5"
              style={{ color: 'var(--tint-butter-ink)' }}
            />
            <span>
              <b>长按或划词</b>：选中句段后可高亮、写笔记，或直接问 AI。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <Sparkles className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-lilac)' }} />
            <span>
              <b>AI 伴读</b>：对话里选择 1 轮以上可「存为拼图」，把思考沉淀成书末拼图碎片。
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
