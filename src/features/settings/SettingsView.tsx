import { useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { requestChatCompletion } from '../../services/ai';
import { useAppStore } from '../../store/useAppStore';
import type { BackupPayload } from '../../types/domino';
import {
  downloadBackupFile,
  exportLocalBackup,
  importLocalBackup,
} from '../../utils/backup';

export function SettingsView() {
  const { aiConfig, setAIConfig, showToast } = useAppStore();
  const [baseUrl, setBaseUrl] = useState(aiConfig.baseUrl);
  const [apiKey, setApiKey] = useState(aiConfig.apiKey);
  const [model, setModel] = useState(aiConfig.model);
  const [dailyGoal, setDailyGoal] = useState(aiConfig.dailyGoal);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');

  function handleSaveAI(e: React.FormEvent) {
    e.preventDefault();
    setAIConfig({
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      model: model.trim(),
      dailyGoal: Math.max(100, Number(dailyGoal) || 1500),
    });
    showToast('AI 与阅读配置已保存');
  }

  async function handleTestAI() {
    if (!apiKey.trim()) {
      showToast('请先填写 API Key');
      return;
    }
    showToast('正在测试连接...');
    try {
      const reply = await requestChatCompletion(
        {
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          dailyGoal,
        },
        [{ role: 'user', content: '回复 OK' }],
      );
      showToast(`连接成功：${(reply || 'OK').slice(0, 24)}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '连接失败');
    }
  }

  async function handleExport() {
    const payload = await exportLocalBackup();
    downloadBackupFile(payload);
    showToast('本地 JSON 备份包已导出');
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text()) as BackupPayload;
      await importLocalBackup(payload, importMode);
      showToast('本地备份已恢复');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败');
    } finally {
      e.target.value = '';
    }
  }

  return (
    <section className="space-y-5 max-w-2xl">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold tracking-tight">设置与本地备份</h2>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          纯本地运行，BYOK 模型密钥与备份数据完全归你掌控
        </p>
      </div>

      <form onSubmit={handleSaveAI} className="panel rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">BYOK AI 接口</h3>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            直连 OpenAI / DeepSeek / Gemini 等兼容端点；留空时保持本地体验模式。
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Base URL
          </label>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
            className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            API Key
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-..."
            className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              模型名称
            </label>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-4o-mini / deepseek-chat"
              className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              每日阅读目标（字）
            </label>
            <input
              type="number"
              min={100}
              step={100}
              value={dailyGoal}
              onChange={(e) => setDailyGoal(Number(e.target.value) || 1500)}
              className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button type="submit" className="btn-primary px-4 py-2 rounded-xl text-xs font-medium">
            保存设置
          </button>
          <button
            type="button"
            onClick={() => void handleTestAI()}
            className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
          >
            测试连接
          </button>
        </div>
      </form>

      <div className="panel rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">本地 JSON 备份包</h3>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            防 iOS 清理缓存，并通过 AirDrop / iCloud 在手机和平板之间迁移全部思考卡片。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出备份</span>
          </button>
          <select
            value={importMode}
            onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}
            className="input-field px-3 py-2 rounded-xl text-xs"
          >
            <option value="merge">导入模式：合并</option>
            <option value="replace">导入模式：覆盖</option>
          </select>
          <label className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>导入恢复</span>
            <input
              type="file"
              accept=".json"
              onChange={(e) => void handleImport(e)}
              className="hidden"
            />
          </label>
        </div>
      </div>
    </section>
  );
}
