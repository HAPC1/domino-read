import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Download,
  FlaskConical,
  GitCompareArrows,
  Play,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { AIConfig } from '../types/domino';
import { formatDateKey } from '../utils/date';
import { downloadMarkdownFile } from '../utils/markdownExport';
import { canUseAI } from '../services/ai';
import {
  deleteEvalRun,
  formatEvalReportMarkdown,
  loadEvalHistory,
  runAIEvalSuite,
  type EvalProgressUpdate,
  type EvalRunRecord,
} from '../services/aiEval';

interface AIEvalLabModalProps {
  open: boolean;
  config: AIConfig;
  autoRunMode?: 'quick' | 'full' | null;
  onClose: () => void;
  onToast: (msg: string) => void;
  onRunSaved?: (run: EvalRunRecord) => void;
}

const DIM_LABELS: Array<{ key: keyof EvalRunRecord['dimensions']; label: string }> = [
  { key: 'speed', label: '响应速度' },
  { key: 'format', label: '格式稳定' },
  { key: 'grounding', label: '原文保真' },
  { key: 'antiSlop', label: '去 AI 味' },
  { key: 'companion', label: '伴读质量' },
];

export function AIEvalLabModal({
  open,
  config,
  autoRunMode = null,
  onClose,
  onToast,
  onRunSaved,
}: AIEvalLabModalProps) {
  const [history, setHistory] = useState<EvalRunRecord[]>(() => loadEvalHistory());
  const [selectedId, setSelectedId] = useState<string | null>(() => loadEvalHistory()[0]?.id ?? null);
  const [compareId, setCompareId] = useState<string>('');
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<EvalProgressUpdate | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      autoTriggeredRef.current = false;
      return;
    }
    const fresh = loadEvalHistory();
    setHistory(fresh);
    if (!selectedId && fresh[0]) setSelectedId(fresh[0].id);
  }, [open, selectedId]);

  const activeRun = history.find((r) => r.id === selectedId) ?? history[0] ?? null;
  const compareRun = compareId ? history.find((r) => r.id === compareId) ?? null : null;

  async function handleStartEval(mode: 'quick' | 'full') {
    if (!canUseAI(config)) {
      onToast('请先填写可用的 API Key 或登录云存档以使用公共测试 AI');
      return;
    }
    if (running) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setProgress(null);

    try {
      const run = await runAIEvalSuite(
        config,
        mode,
        (u) => setProgress(u),
        ctrl.signal,
      );
      const fresh = loadEvalHistory();
      setHistory(fresh);
      setSelectedId(run.id);
      onRunSaved?.(run);
      onToast(`评测完成 · ${run.modelLabel} 综合 ${run.overallScore} 分（${run.grade} 级）`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '评测中断');
    } finally {
      abortRef.current = null;
      setRunning(false);
      setProgress(null);
    }
  }

  useEffect(() => {
    if (open && autoRunMode && !autoTriggeredRef.current && !running) {
      autoTriggeredRef.current = true;
      void handleStartEval(autoRunMode);
    }
  }, [open, autoRunMode, running]);

  if (!open) return null;

  const gradeColor = (grade: EvalRunRecord['grade']) =>
    grade === 'S'
      ? '#4f8c66'
      : grade === 'A'
        ? '#3b76a8'
        : grade === 'B'
          ? '#c27629'
          : '#c94646';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 backdrop-blur-md"
      style={{
        backgroundColor: 'rgba(15, 23, 42, 0.42)',
        paddingTop: 'max(var(--safe-top), 14px)',
        paddingBottom: 'max(var(--safe-bottom), 14px)',
      }}
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div
        className="w-full max-w-3xl max-h-[88dvh] rounded-[28px] border shadow-2xl flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--tint-lilac-soft)',
                color: 'var(--tint-lilac-ink)',
              }}
            >
              <FlaskConical className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight truncate">
                AI 伴读评测实验室（Eval Lab）
              </h2>
              <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                当前被测：{config.apiKey?.trim() ? config.model : '公共测试 AI'}
                {config.apiKey?.trim() && config.fastModel?.trim()
                  ? ` · 提炼分流 ${config.fastModel.trim()}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {running ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--semantic-danger)', color: '#fff' }}
              >
                <Square className="w-3 h-3" />
                <span>停止评测</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleStartEval('quick')}
                  className="btn-primary px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Play className="w-3 h-3" />
                  <span>4 题快速体检</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartEval('full')}
                  className="btn-ghost px-3 py-1.5 rounded-full text-xs font-medium"
                >
                  8 题全量评测
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                if (running) abortRef.current?.abort();
                onClose();
              }}
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--surface-2)]"
              aria-label="关闭评测实验室"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Live Progress Banner */}
          {running && (
            <div
              className="rounded-2xl p-4 space-y-2 border"
              style={{
                backgroundColor: 'var(--surface-2)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <div className="flex items-center justify-between text-xs font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 animate-pulse" style={{ color: 'var(--semantic-focus)' }} />
                  <span>
                    {progress
                      ? `正在测第 ${progress.completed + 1}/${progress.total} 题：${progress.currentCase.title}`
                      : '正在初始化评测样本…'}
                  </span>
                </span>
                <span className="font-mono tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {progress ? `${Math.round((progress.completed / progress.total) * 100)}%` : '0%'}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full overflow-hidden bg-black/10 dark:bg-white/10">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: progress
                      ? `${Math.max(8, Math.round((progress.completed / progress.total) * 100))}%`
                      : '8%',
                    backgroundColor: 'var(--semantic-focus)',
                  }}
                />
              </div>
            </div>
          )}

          {/* History Selector + Model A vs Model B Compare */}
          {history.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {history.slice(0, 6).map((r) => {
                  const active = activeRun?.id === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setSelectedId(r.id)}
                      className="px-2.5 py-1 rounded-full text-[11px] font-mono inline-flex items-center gap-1.5 border transition"
                      style={{
                        backgroundColor: active ? 'var(--text)' : 'var(--surface-2)',
                        color: active ? 'var(--surface)' : 'var(--text)',
                        borderColor: active ? 'var(--text)' : 'var(--border)',
                      }}
                    >
                      <span className="truncate max-w-[110px]">{r.modelLabel}</span>
                      <span className="font-bold">{r.overallScore}</span>
                    </button>
                  );
                })}
              </div>

              {history.length >= 2 && (
                <div className="flex items-center gap-1.5 text-xs">
                  <GitCompareArrows className="w-3.5 h-3.5 opacity-60" />
                  <select
                    value={compareId}
                    onChange={(e) => setCompareId(e.target.value)}
                    className="input-field px-2.5 py-1 rounded-xl text-[11px]"
                  >
                    <option value="">对比另一份记录…</option>
                    {history
                      .filter((r) => r.id !== activeRun?.id)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.modelLabel} ({r.overallScore}分 · {new Date(r.createdAt).toLocaleDateString()})
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Active Run Summary */}
          {activeRun ? (
            <div className="space-y-4">
              <div
                className="rounded-2xl p-4 sm:p-5 border space-y-4"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  borderColor: 'var(--border)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className="w-12 h-12 rounded-2xl flex flex-col items-center justify-center font-mono text-white shadow-sm shrink-0"
                      style={{ backgroundColor: gradeColor(activeRun.grade) }}
                    >
                      <span className="text-lg font-bold leading-none">{activeRun.grade}</span>
                      <span className="text-[10px] opacity-90">{activeRun.overallScore}</span>
                    </div>
                    <div>
                      <div className="text-sm font-semibold font-mono">
                        {activeRun.modelLabel}
                        {compareRun && (
                          <span className="text-xs font-normal ml-2" style={{ color: 'var(--text-muted)' }}>
                            vs {compareRun.modelLabel}（{activeRun.overallScore - compareRun.overallScore >= 0 ? '+' : ''}
                            {activeRun.overallScore - compareRun.overallScore} 分）
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        平均首字 {activeRun.avgTtftMs}ms · {activeRun.avgCharsPerSec} 字/秒 ·{' '}
                        {activeRun.mode === 'quick' ? '快速 4 题' : '全量 8 题'} ·{' '}
                        {new Date(activeRun.createdAt).toLocaleString()}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const md = formatEvalReportMarkdown(activeRun);
                        downloadMarkdownFile(
                          `domino-eval-${activeRun.modelLabel.replace(/[^a-zA-Z0-9_-]/g, '_')}-${formatDateKey()}.md`,
                          md,
                        );
                        onToast('已导出评测报告 Markdown');
                      }}
                      className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] inline-flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      <span>导出报告</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = deleteEvalRun(activeRun.id);
                        setHistory(next);
                        setSelectedId(next[0]?.id ?? null);
                        if (compareId === activeRun.id) setCompareId('');
                      }}
                      className="btn-ghost p-1.5 rounded-xl"
                      style={{ color: 'var(--semantic-danger)' }}
                      title="删除此条评测历史"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* 5-Dimension Progress Bars */}
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
                  {DIM_LABELS.map(({ key, label }) => {
                    const val = activeRun.dimensions[key];
                    const cmpVal = compareRun?.dimensions[key];
                    const diff = typeof cmpVal === 'number' ? val - cmpVal : null;
                    return (
                      <div
                        key={key}
                        className="rounded-xl p-2.5 space-y-1.5"
                        style={{ backgroundColor: 'var(--surface)' }}
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span style={{ color: 'var(--text-muted)' }}>{label}</span>
                          <span className="font-mono font-semibold tabular-nums">
                            {val}
                            {diff !== null && (
                              <span
                                className="ml-1 text-[10px]"
                                style={{
                                  color: diff >= 0 ? '#4f8c66' : 'var(--semantic-danger)',
                                }}
                              >
                                {diff >= 0 ? `+${diff}` : diff}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full overflow-hidden bg-black/10 dark:bg-white/10">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${val}%`,
                              backgroundColor:
                                val >= 85 ? '#4f8c66' : val >= 65 ? '#c27629' : '#c94646',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Per-Case Breakdown */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold px-1" style={{ color: 'var(--text-muted)' }}>
                  逐题实测明细（点击展开真实输出与扣分点）
                </h3>
                {activeRun.cases.map((c) => {
                  const isOpen = expandedCaseId === c.caseId;
                  return (
                    <div
                      key={c.caseId}
                      className="rounded-2xl border overflow-hidden"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedCaseId(isOpen ? null : c.caseId)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-[var(--surface-2)] transition"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                            style={{ backgroundColor: 'var(--surface-2)' }}
                          >
                            {c.genre}
                          </span>
                          <span className="text-xs font-medium truncate">{c.title}</span>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0 font-mono text-xs tabular-nums">
                          <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                            {c.metrics.ttftMs}ms
                          </span>
                          <span
                            className="font-semibold"
                            style={{
                              color:
                                c.scores.overall >= 85
                                  ? '#4f8c66'
                                  : c.scores.overall >= 65
                                    ? '#c27629'
                                    : '#c94646',
                            }}
                          >
                            {c.scores.overall}分
                          </span>
                          {isOpen ? (
                            <ChevronUp className="w-3.5 h-3.5 opacity-60" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
                          )}
                        </div>
                      </button>

                      {isOpen && (
                        <div
                          className="px-4 pb-4 pt-2 border-t space-y-2.5 text-xs"
                          style={{
                            borderColor: 'var(--border)',
                            backgroundColor: 'var(--surface-2)',
                          }}
                        >
                          <div className="flex flex-wrap gap-1.5 text-[10.5px] font-mono">
                            <span>速度 {c.scores.speed}</span>
                            <span>· 格式 {c.scores.format}</span>
                            <span>· 保真 {c.scores.grounding}</span>
                            <span>· 去AI味 {c.scores.antiSlop}</span>
                            <span>· 伴读 {c.scores.companion}</span>
                          </div>
                          {c.notes.length > 0 && (
                            <div className="text-[11px]" style={{ color: 'var(--tint-sky-ink)' }}>
                              诊断：{c.notes.join('；')}
                            </div>
                          )}
                          <div
                            className="rounded-xl p-3 text-[11.5px] leading-relaxed whitespace-pre-wrap max-h-56 overflow-y-auto"
                            style={{ backgroundColor: 'var(--surface)' }}
                          >
                            {c.error ? `【错误】${c.error}` : c.output}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-medium">尚无伴读评测记录</p>
              <p className="text-xs max-w-md mx-auto leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                点击右上角「4 题快速体检」即可用真实社科、哲学、文学（含防剧透陷阱）与拼图 JSON 样本实测当前 BYOK 模型的真实伴读水平，并支持多模型横向对比。
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
