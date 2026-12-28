import { Cloud, HardDrive, Lock, ShieldCheck } from 'lucide-react';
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
        backgroundColor: 'rgba(20, 18, 16, 0.44)',
        paddingTop: 'max(var(--safe-top), 16px)',
        paddingBottom: 'max(var(--safe-bottom), 16px)',
      }}
    >
      <div
        className="w-full max-w-md rounded-[28px] p-5 sm:p-6 space-y-5 shadow-2xl max-h-[92dvh] overflow-y-auto modal-sheet-in"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--border-strong)',
        }}
      >
        <div className="space-y-2">
          <div
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold"
            style={{
              backgroundColor: 'var(--brand-soft)',
              color: 'var(--brand)',
            }}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>先选一种阅读方式</span>
          </div>
          <h2 id="mode-onboarding-title" className="font-editorial text-xl font-semibold tracking-tight">
            欢迎来到 DominoRead
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            不用纠结，选一个顺手的就行，以后随时可以在「设置」里切换。
          </p>
        </div>

        <div className="space-y-3">
          <button
            type="button"
            onClick={onSelectCloud}
            className="w-full text-left rounded-2xl p-4 transition-all active:scale-[0.985] cursor-pointer"
            style={{
              backgroundColor: 'var(--brand-soft)',
              border: '1.5px solid var(--brand)',
            }}
          >
            <div className="flex items-start gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                style={{
                  backgroundColor: 'var(--brand)',
                  color: 'var(--brand-ink)',
                }}
              >
                <Cloud className="w-5 h-5" />
              </div>
              <div className="space-y-1 flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">云端账号同步</span>
                  <span
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                    style={{
                      backgroundColor: 'var(--brand)',
                      color: 'var(--brand-ink)',
                    }}
                  >
                    推荐
                  </span>
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  换手机、平板或电脑都能接着读，自带云端 AI 陪你聊书。
                </p>
                <ul className="pt-1 space-y-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <li>· 书架、划线、拼图、画布和打卡自动跨设备同步</li>
                  <li>· 登录即可直接问 AI，不用自己找密钥</li>
                  <li>· 两台设备内容不同时，弹出二选一绝不偷偷覆盖</li>
                </ul>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onSelectLocal}
            className="w-full text-left rounded-2xl p-4 transition-all hover:bg-[var(--surface-2)] active:scale-[0.985] cursor-pointer"
            style={{
              backgroundColor: 'var(--surface-2)',
              border: '1px solid var(--border-strong)',
            }}
          >
            <div className="flex items-start gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                style={{
                  backgroundColor: 'var(--surface)',
                  color: 'var(--text)',
                }}
              >
                <HardDrive className="w-5 h-5" />
              </div>
              <div className="space-y-1 flex-1 min-w-0">
                <div className="text-sm font-semibold">先在本机直接读</div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  不用注册，打开就能看书和记笔记；资料只存在当前这台设备里。
                </p>
                <ul className="pt-1 space-y-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <li>· 离线可用全部阅读、划线、画布与打卡功能</li>
                  <li>· 记得偶尔去「设置」导出备份，换设备也能导入</li>
                  <li>· 以后再登录云端时，本机内容会安全保留给你选</li>
                </ul>
              </div>
            </div>
          </button>
        </div>

        {/* T11: Plain-language privacy notice */}
        <div
          className="rounded-2xl p-3 flex items-start gap-2 text-[11px] leading-relaxed"
          style={{
            backgroundColor: 'var(--surface-2)',
            color: 'var(--text-muted)',
          }}
        >
          <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
          <p>
            <strong style={{ color: 'var(--text)' }}>隐私说明：</strong>
            云端模式下，书正文与对话会存到云端服务器，并发送给云端 AI 用于回答；不会用于训练。本地模式下数据不出设备。
          </p>
        </div>
      </div>
    </div>
  );
}
