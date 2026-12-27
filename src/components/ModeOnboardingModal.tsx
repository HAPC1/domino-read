import { Cloud, HardDrive, ShieldCheck } from 'lucide-react';
import { useModalA11y } from '../hooks/useModalA11y';

interface ModeOnboardingModalProps {
  open: boolean;
  onSelectLocal: () => void;
  onSelectCloud: () => void;
}

export function ModeOnboardingModal({
  open,
  onSelectLocal,
  onSelectCloud,
}: ModeOnboardingModalProps) {
  const dialogRef = useModalA11y<HTMLDivElement>(open);
  if (!open) return null;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="mode-onboarding-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md"
      style={{
        backgroundColor: 'rgba(15, 23, 42, 0.42)',
        paddingTop: 'max(var(--safe-top), 16px)',
        paddingBottom: 'max(var(--safe-bottom), 16px)',
      }}
    >
      <div
        className="w-full max-w-md rounded-3xl p-5 sm:p-6 space-y-5 shadow-2xl max-h-[92dvh] overflow-y-auto"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--line-subtle)',
        }}
      >
        <div className="space-y-1.5">
          <div
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--tint-sky-soft)',
              color: 'var(--tint-sky-ink)',
            }}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>选择你的阅读空间模式</span>
          </div>
          <h2 id="mode-onboarding-title" className="text-lg font-semibold tracking-tight">
            欢迎来到 DominoRead
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            你可以先不注册直接单机阅读，也可以登录云端账号享受多端同步与内置 AI 伴读。模式随时可在设置中切换。
          </p>
        </div>

        <div className="space-y-3">
          <button
            type="button"
            onClick={onSelectCloud}
            className="w-full text-left rounded-2xl p-4 transition-all hover:opacity-95 cursor-pointer"
            style={{
              backgroundColor: 'var(--tint-sky-soft)',
              border: '1px solid var(--tint-sky-ink)',
            }}
          >
            <div className="flex items-start gap-3">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--tint-sky-ink)',
                }}
              >
                <Cloud className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  云端账号同步（推荐）
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  支持手机、平板与电脑多端同步书架、阅读进度与思考卡片，并直接使用内置云端 AI 伴读。
                </p>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onSelectLocal}
            className="w-full text-left rounded-2xl p-4 transition-all hover:opacity-95 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              border: '1px solid var(--line-subtle)',
            }}
          >
            <div className="flex items-start gap-3">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--text-muted)',
                }}
              >
                <HardDrive className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  仅本地单机使用
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  免登录离线使用，数据仅保存在当前浏览器（清除缓存可能丢失，建议定期导出 JSON 备份）。
                </p>
              </div>
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
