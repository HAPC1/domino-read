import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Copy, Download, Home, RotateCcw } from 'lucide-react';
import { buildDiagnosticReport, recordDiagnostic } from '../services/storageGuard';

interface AppErrorBoundaryProps {
  scope: string;
  children: ReactNode;
  onGoHome?: () => void;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  feedback: string | null;
}

export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    feedback: null,
  };

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || '页面渲染出现意外异常',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const stackSnippet = (info.componentStack || '').trim().slice(0, 180);
    recordDiagnostic(
      'error',
      `boundary:${this.props.scope}`,
      `${error?.message || 'Unknown error'} ${stackSnippet}`,
    );
  }

  private handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '', feedback: null });
  };

  private handleEmergencyBackup = async () => {
    try {
      const { exportLocalBackup, downloadBackupFile } = await import('../utils/backup');
      const payload = await exportLocalBackup();
      downloadBackupFile(payload);
      this.setState({ feedback: '已导出本地完整 JSON 备份，数据安全无损' });
    } catch (err) {
      this.setState({
        feedback:
          err instanceof Error
            ? `导出失败：${err.message}`
            : '导出备份失败，请尝试刷新后重试',
      });
    }
  };

  private handleCopyDiag = async () => {
    try {
      const [report, { copyTextSafely }] = await Promise.all([
        buildDiagnosticReport(),
        import('../utils/clipboard'),
      ]);
      const copied = await copyTextSafely(report);
      this.setState({
        feedback: copied
          ? '已复制脱敏诊断报告到剪贴板'
          : '复制失败，请尝试刷新后在设置页导出备份',
      });
    } catch {
      this.setState({ feedback: '复制失败，请手动刷新页面' });
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="w-full min-h-[70dvh] flex items-center justify-center p-6"
        style={{
          paddingTop: 'max(var(--safe-top), 24px)',
          paddingBottom: 'max(var(--safe-bottom), 24px)',
        }}
      >
        <div
          className="panel w-full max-w-md rounded-[28px] p-6 space-y-5 text-center shadow-xl border"
          style={{ borderColor: 'var(--border-strong)' }}
        >
          <div
            className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center"
            style={{
              backgroundColor: 'var(--tint-coral-soft)',
              color: 'var(--tint-coral-ink)',
            }}
          >
            <AlertTriangle className="w-6 h-6" />
          </div>

          <div className="space-y-1.5">
            <h2 className="text-base font-semibold tracking-tight">
              「{this.props.scope}」遇到了一点意外
            </h2>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              你的本地藏书、拼图与手账数据均安全保存在 IndexedDB 中，不会因此丢失。
            </p>
            {this.state.errorMessage && (
              <p
                className="text-[11px] font-mono rounded-xl px-3 py-2 text-left break-words mt-2"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--text-muted)',
                }}
              >
                {this.state.errorMessage}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="btn-primary px-4 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重试恢复</span>
            </button>

            {this.props.onGoHome && (
              <button
                type="button"
                onClick={() => {
                  this.handleRetry();
                  this.props.onGoHome?.();
                }}
                className="btn-ghost px-3.5 py-2 rounded-full text-xs inline-flex items-center gap-1.5"
              >
                <Home className="w-3.5 h-3.5" />
                <span>返回书廊</span>
              </button>
            )}
          </div>

          <div
            className="pt-3 border-t flex flex-wrap items-center justify-center gap-2"
            style={{ borderColor: 'var(--border)' }}
          >
            <button
              type="button"
              onClick={() => void this.handleEmergencyBackup()}
              className="px-3 py-1.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--tint-matcha-ink)' }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出急救备份</span>
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopyDiag()}
              className="px-3 py-1.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <Copy className="w-3.5 h-3.5" />
              <span>复制诊断报告</span>
            </button>
          </div>

          {this.state.feedback && (
            <p className="text-[11px] font-medium" style={{ color: 'var(--tint-sky-ink)' }}>
              {this.state.feedback}
            </p>
          )}
        </div>
      </div>
    );
  }
}
