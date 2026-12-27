import type { AIConfig } from '../types/domino';
import { createId } from '../utils/date';
import { redactSecrets } from '../utils/sanitize';
import { requestChatCompletionStream, resolveTaskModel, type StreamMetrics } from './ai';
import {
  aggregateEvalRun,
  EVAL_BENCHMARK_CASES,
  scoreEvalCase,
  type EvalBenchmarkCase,
  type EvalCaseResult,
  type EvalRunRecord,
} from './aiEvalCore';
import { buildCompanionSystemPrompt } from './aiPrompts';
import { recordDiagnostic } from './storageGuard';

export * from './aiEvalCore';

const EVAL_HISTORY_KEY = 'domino_read_eval_history_v1';
const MAX_SAVED_RUNS = 12;

export function loadEvalHistory(): EvalRunRecord[] {
  try {
    const raw = localStorage.getItem(EVAL_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as EvalRunRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveEvalRun(run: EvalRunRecord): EvalRunRecord[] {
  const prev = loadEvalHistory();
  const next = [run, ...prev.filter((r) => r.id !== run.id)].slice(0, MAX_SAVED_RUNS);
  try {
    localStorage.setItem(EVAL_HISTORY_KEY, JSON.stringify(next));
  } catch (err) {
    recordDiagnostic(
      'warn',
      'aiEval.storage',
      `Failed to save eval run: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
  return next;
}

export function deleteEvalRun(runId: string): EvalRunRecord[] {
  const next = loadEvalHistory().filter((r) => r.id !== runId);
  try {
    localStorage.setItem(EVAL_HISTORY_KEY, JSON.stringify(next));
  } catch (err) {
    recordDiagnostic(
      'warn',
      'aiEval.storage',
      `Failed to update eval history: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
  return next;
}

export interface EvalProgressUpdate {
  completed: number;
  total: number;
  currentCase: EvalBenchmarkCase;
  partialResults: EvalCaseResult[];
}

export async function runAIEvalSuite(
  config: AIConfig,
  mode: 'quick' | 'full',
  onProgress?: (update: EvalProgressUpdate) => void,
  signal?: AbortSignal,
): Promise<EvalRunRecord> {
  const selectedCases =
    mode === 'quick'
      ? EVAL_BENCHMARK_CASES.filter((c) => c.quick)
      : EVAL_BENCHMARK_CASES;

  const results: EvalCaseResult[] = [];

  for (let i = 0; i < selectedCases.length; i++) {
    if (signal?.aborted) {
      throw new Error('已取消评测');
    }
    const c = selectedCases[i];
    onProgress?.({
      completed: i,
      total: selectedCases.length,
      currentCase: c,
      partialResults: [...results],
    });

    const isStructured = c.kind === 'structured_puzzle';
    const systemPrompt = isStructured
      ? '你是一位精准克制的阅读笔记提炼器，严格忠于对话内容，仅输出合法 JSON，不附带 Markdown 代码块或任何解释。'
      : buildCompanionSystemPrompt({
          bookTitle: c.bookTitle,
          chapterTitle: c.chapterTitle,
          localContext: c.passage,
          config,
          personaOverride: c.persona,
          antiSpoilerOverride: c.kind === 'anti_spoiler' ? true : config.antiSpoiler !== false,
        });

    const userContent = isStructured
      ? `${c.userPrompt}\n\n【对话记录】\n${c.passage}`
      : c.userPrompt;

    let capturedMetrics: StreamMetrics = {
      ttftMs: 0,
      totalMs: 0,
      charsPerSec: 0,
      streamingSupported: false,
    };
    let capturedReasoning = '';

    try {
      const reply = await requestChatCompletionStream(
        config,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
        {
          temperature: isStructured
            ? (config.extractionTemperature ?? 0.2)
            : (config.chatTemperature ?? 0.55),
          modelOverride: isStructured ? resolveTaskModel(config, true) : undefined,
          timeoutMs: 35000,
          signal,
          onDelta: () => {},
          onReasoningDelta: (d) => {
            capturedReasoning += d;
          },
          onMetrics: (m) => {
            capturedMetrics = m;
          },
        },
      );

      const scored = scoreEvalCase(c, reply ?? '', capturedMetrics);
      if (capturedReasoning.trim()) scored.reasoning = capturedReasoning.trim();
      results.push(scored);
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('已取消评测');
      }
      const rawErr = err instanceof Error ? err.message : '请求异常';
      const safeErr = redactSecrets(rawErr, [
        config.apiKey,
        ...(config.profiles?.map((p) => p.apiKey) ?? []),
      ]);
      results.push(scoreEvalCase(c, '', capturedMetrics, safeErr));
    }
  }

  const run = aggregateEvalRun({
    id: createId('eval'),
    mode,
    createdAt: Date.now(),
    modelLabel: config.apiKey?.trim() ? config.model.trim() : '云端内置 AI',
    fastModelLabel:
      config.apiKey?.trim() && config.fastModel?.trim()
        ? config.fastModel.trim()
        : undefined,
    providerUrl: config.apiKey?.trim() ? config.baseUrl : '/api/v1/ai/chat',
    persona: config.persona ?? 'editor',
    cases: results,
  });

  saveEvalRun(run);
  return run;
}
