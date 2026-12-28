import pRetry, { AbortError } from 'p-retry';
import type { z } from 'zod';
import {
  cloud,
  CloudError,
  createAITurnId,
  type UserCapabilities,
} from '../lib/domino-cloud.ts';
import type { AIConfig, ChatTurnSnapshot } from '../types/domino';
import { redactSecrets, validateAIBaseUrl } from '../utils/sanitize.ts';

export { createAITurnId };

/**
 * P1: Decoupled runtime hooks registered by App boot so `services/ai.ts`
 * never imports `store/useAppStore` directly.
 */
interface AIAuthContextProvider {
  getCapabilities: () => UserCapabilities | null;
  onUnauthorized: () => void;
}

let aiAuthContext: AIAuthContextProvider = {
  getCapabilities: () => null,
  onUnauthorized: () => {},
};

export function registerAIAuthContext(provider: AIAuthContextProvider): void {
  aiAuthContext = provider;
}
import {
  createThinkStreamSplitter,
  extractReasoningAndAnswer,
  parseStructuredJson,
} from './aiPrompts.ts';
import {
  ChapterOutlineSchema,
  DailyDigestSchema,
  DistilledPuzzleSchema,
  UserPreferencesSchema,
} from './aiSchemas.ts';

export interface DailyDigestResult {
  headline: string;
  summary: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamMetrics {
  ttftMs: number;
  totalMs: number;
  charsPerSec: number;
  reasoningMs?: number;
  streamingSupported: boolean;
}

export interface StreamOptions {
  onDelta: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onMetrics?: (metrics: StreamMetrics) => void;
  temperature?: number;
  modelOverride?: string;
  turnId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface CompletionExtraOptions {
  temperature?: number;
  useFastModel?: boolean;
  maxTokens?: number;
  turnId?: string;
}

function collectConfigSecrets(config: AIConfig): string[] {
  const secrets: string[] = [];
  if (config.apiKey?.trim()) secrets.push(config.apiKey.trim());
  if (Array.isArray(config.profiles)) {
    for (const p of config.profiles) {
      if (p?.apiKey?.trim()) secrets.push(p.apiKey.trim());
    }
  }
  return secrets;
}

function getValidatedEndpoint(config: AIConfig, suffix: string): string {
  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin : undefined;
  const check = validateAIBaseUrl(config.baseUrl, currentOrigin);
  if (!check.valid || !check.normalized) {
    throw new Error(check.reason || '模型接口 Base URL 无效，请检查设置。');
  }
  return `${check.normalized}${suffix}`;
}

function formatHttpError(
  status: number,
  errText: string,
  knownSecrets?: string[],
): string {
  const snippet = redactSecrets(errText, knownSecrets)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  if (status === 401) {
    return `认证失败 (401)：请检查 API Key 是否正确或已过期。${snippet ? `(${snippet})` : ''}`;
  }
  if (status === 403) {
    return `访问被拒绝 (403)：当前 API Key 无权访问该模型或接口。${snippet ? `(${snippet})` : ''}`;
  }
  if (status === 404) {
    return `接口或模型未找到 (404)：请检查 Base URL（是否缺少 /v1）及模型名称是否正确。`;
  }
  if (status === 429) {
    return `请求过于频繁或额度不足 (429)：请稍后重试或检查账户余额。`;
  }
  if (status >= 500) {
    return `模型服务暂时异常 (${status})：请稍后重试。`;
  }
  return `AI 接口返回异常 (${status})${snippet ? `: ${snippet}` : ''}`;
}

function buildFetchError(err: unknown, timedOut: boolean, userAborted: boolean): Error {
  if (userAborted) {
    return new Error('已停止生成。');
  }
  if (timedOut) {
    return new Error('请求超时：模型响应过慢，请检查网络或更换响应更快的模型。');
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new Error('请求已取消或超时。');
  }
  return new Error(
    '网络请求失败：请检查网络连接，或确认所填 Base URL 支持浏览器 CORS 跨域访问（部分官方接口需经支持 CORS 的网关）。',
  );
}

function createCombinedSignal(
  externalSignal?: AbortSignal,
  timeoutMs = 45000,
): {
  signal: AbortSignal;
  cleanup: () => void;
  isTimedOut: () => boolean;
  isUserAborted: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  let userAborted = false;

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => {
    userAborted = true;
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      userAborted = true;
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
    isTimedOut: () => timedOut,
    isUserAborted: () => userAborted,
  };
}

class AIRequestError extends Error {
  status?: number;
  code?: string;
  nonRetryable: boolean;
  constructor(message: string, opts?: { status?: number; code?: string; nonRetryable?: boolean }) {
    super(message);
    this.name = 'AIRequestError';
    this.status = opts?.status;
    this.code = opts?.code;
    this.nonRetryable = Boolean(opts?.nonRetryable);
  }
}

function hasCompleteByokConfig(config: AIConfig, useFastModel = false): boolean {
  return Boolean(
    config.apiKey?.trim() && config.baseUrl?.trim() && resolveTaskModel(config, useFastModel),
  );
}

export function canUseAI(config: AIConfig): boolean {
  return hasCompleteByokConfig(config, false) || cloud.loggedIn;
}

function mapCloudAIError(err: unknown, timedOut: boolean, userAborted: boolean): Error {
  if (userAborted) {
    return new AIRequestError('已停止生成。', { nonRetryable: true });
  }
  if (timedOut) {
    return new Error('请求超时：云端内置 AI 响应过慢，请稍后重试。');
  }
  if (err instanceof CloudError) {
    if (err.status === 401) {
      aiAuthContext.onUnauthorized();
      return new AIRequestError('登录过期了，请到「设置」重新登录。', {
        status: 401,
        code: err.code,
        nonRetryable: true,
      });
    }
    if (err.code === 'AI_RATE_LIMIT') {
      return new AIRequestError('问得太快啦，稍等几秒再试。', {
        status: 429,
        code: err.code,
        nonRetryable: true,
      });
    }
    if (err.code === 'AI_DAILY_LIMIT') {
      const caps = aiAuthContext.getCapabilities();
      const canByok = Boolean(caps?.features?.allow_byok || caps?.features?.is_admin);
      return new AIRequestError(
        canByok
          ? '今天的 AI 次数用完啦，明天 00:00 会恢复，也可以在设置里填自己的模型接口。'
          : '今天的 AI 次数用完啦，明天 00:00 会自动恢复；需要更多可以找管理员。',
        { status: 429, code: err.code, nonRetryable: true },
      );
    }
    if (err.status === 429) {
      return new AIRequestError(err.message || '问得太快啦，稍后再试。', {
        status: 429,
        code: err.code,
        nonRetryable: true,
      });
    }
    if (err.code === 'AI_EMPTY' || err.code === 'AI_TRUNCATED') {
      return new Error('AI 刚刚走神没说出话，再点一次试试吧。');
    }
    if (err.code === 'AI_NOT_CONFIGURED') {
      const caps = aiAuthContext.getCapabilities();
      const canByok = Boolean(caps?.features?.allow_byok || caps?.features?.is_admin);
      return new AIRequestError(
        canByok
          ? '云端 AI 还没配好，你可以在设置里填自己的模型接口。'
          : '云端 AI 还没配好，请联系管理员开启。',
        { status: 503, code: err.code, nonRetryable: true },
      );
    }
    if (err.code === 'AI_UPSTREAM' || err.status >= 500) {
      return new Error('云端内置 AI 服务暂时繁忙，请稍后再试。');
    }
    return new AIRequestError(err.message || `云端内置 AI 返回异常 (${err.status})`, {
      status: err.status,
      code: err.code,
      nonRetryable: err.status >= 400 && err.status < 500,
    });
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new Error('请求已取消或超时。');
  }
  return new Error('网络异常，云端内置 AI 请求失败，请稍后重试。');
}

export function resolveTaskModel(config: AIConfig, useFastModel = false): string {
  if (useFastModel && config.fastModel?.trim()) {
    return config.fastModel.trim();
  }
  return config.model.trim();
}

export function resolveCloudTaskModel(config: AIConfig, useFastModel = false): string | undefined {
  if (useFastModel && config.cloudFastModel?.trim()) {
    return config.cloudFastModel.trim();
  }
  if (config.cloudModel?.trim()) {
    return config.cloudModel.trim();
  }
  return undefined;
}

export async function requestChatCompletion(
  config: AIConfig,
  messages: ChatMessage[],
  timeoutMs = 30000,
  externalSignal?: AbortSignal,
  extra?: CompletionExtraOptions,
): Promise<string | null> {
  if (!hasCompleteByokConfig(config, extra?.useFastModel)) {
    if (!cloud.loggedIn) return null;
    const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
      externalSignal,
      timeoutMs,
    );
    try {
      const text = await cloud.chat(messages, {
        maxTokens: extra?.maxTokens ?? 2048,
        model: resolveCloudTaskModel(config, extra?.useFastModel),
        turnId: extra?.turnId,
        signal,
      });
      return extractReasoningAndAnswer(text).answer;
    } catch (err) {
      throw mapCloudAIError(err, isTimedOut(), isUserAborted());
    } finally {
      cleanup();
    }
  }

  const targetModel = resolveTaskModel(config, extra?.useFastModel);
  if (!config.baseUrl || !targetModel) {
    return null;
  }

  const endpoint = getValidatedEndpoint(config, '/chat/completions');
  const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
    externalSignal,
    timeoutMs,
  );

  const temperature =
    extra?.temperature ??
    (extra?.useFastModel
      ? (config.extractionTemperature ?? 0.2)
      : (config.chatTemperature ?? 0.55));

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: targetModel,
        messages,
        temperature,
        ...(extra?.maxTokens ? { max_tokens: extra.maxTokens } : {}),
      }),
      signal,
    });
  } catch (err) {
    cleanup();
    throw buildFetchError(err, isTimedOut(), isUserAborted());
  }

  try {
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new AIRequestError(formatHttpError(res.status, errText, collectConfigSecrets(config)), {
        status: res.status,
        nonRetryable: res.status >= 400 && res.status < 500 && res.status !== 408,
      });
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content ?? '';
    return extractReasoningAndAnswer(rawContent).answer;
  } finally {
    cleanup();
  }
}

export async function requestChatCompletionStream(
  config: AIConfig,
  messages: ChatMessage[],
  options: StreamOptions,
): Promise<string | null> {
  const startedAt = performance.now();
  let firstTokenAt: number | null = null;
  let reasoningStartAt: number | null = null;
  let reasoningEndAt: number | null = null;
  const splitter = createThinkStreamSplitter();

  const emitAnswerDelta = (d: string) => {
    if (!d) return;
    if (firstTokenAt === null) firstTokenAt = performance.now();
    if (reasoningStartAt !== null && reasoningEndAt === null) {
      reasoningEndAt = performance.now();
    }
    options.onDelta(d);
  };

  const emitReasoningDelta = (d: string) => {
    if (!d) return;
    if (firstTokenAt === null) firstTokenAt = performance.now();
    if (reasoningStartAt === null) reasoningStartAt = performance.now();
    options.onReasoningDelta?.(d);
  };

  const finalizeMetrics = (answerLen: number, streamingSupported: boolean) => {
    const totalMs = Math.max(1, Math.round(performance.now() - startedAt));
    const ttftMs =
      firstTokenAt !== null ? Math.max(1, Math.round(firstTokenAt - startedAt)) : totalMs;
    const genSec = Math.max(0.05, (totalMs - Math.min(ttftMs, totalMs * 0.8)) / 1000);
    const charsPerSec = Math.round(answerLen / genSec);
    const reasoningMs =
      reasoningStartAt !== null
        ? Math.max(1, Math.round((reasoningEndAt ?? performance.now()) - reasoningStartAt))
        : undefined;
    options.onMetrics?.({
      ttftMs,
      totalMs,
      charsPerSec,
      reasoningMs,
      streamingSupported,
    });
  };

  if (!hasCompleteByokConfig(config, false)) {
    if (!cloud.loggedIn) return null;
    const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
      options.signal,
      options.timeoutMs ?? 45000,
    );
    let accumulatedAnswer = '';
    try {
      const text = await cloud.chat(messages, {
        maxTokens: 2048,
        model: resolveCloudTaskModel(config, false),
        turnId: options.turnId,
        signal,
        onDelta: (delta) => {
          const { reasoningDelta, answerDelta } = splitter.push(delta);
          if (reasoningDelta) emitReasoningDelta(reasoningDelta);
          if (answerDelta) {
            accumulatedAnswer += answerDelta;
            emitAnswerDelta(answerDelta);
          }
        },
      });
      const tail = splitter.flush();
      if (tail.reasoningDelta) emitReasoningDelta(tail.reasoningDelta);
      if (tail.answerDelta) {
        accumulatedAnswer += tail.answerDelta;
        emitAnswerDelta(tail.answerDelta);
      }
      const finalAns = accumulatedAnswer.trim() || extractReasoningAndAnswer(text).answer;
      finalizeMetrics(finalAns.length, true);
      return finalAns;
    } catch (err) {
      if (isUserAborted() && accumulatedAnswer.trim().length > 0) {
        finalizeMetrics(accumulatedAnswer.trim().length, true);
        return accumulatedAnswer.trim();
      }
      throw mapCloudAIError(err, isTimedOut(), isUserAborted());
    } finally {
      cleanup();
    }
  }

  const targetModel = options.modelOverride?.trim() || config.model?.trim();
  if (!config.baseUrl || !targetModel) {
    return null;
  }

  const endpoint = getValidatedEndpoint(config, '/chat/completions');
  const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
    options.signal,
    options.timeoutMs ?? 45000,
  );

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: targetModel,
        messages,
        temperature: options.temperature ?? config.chatTemperature ?? 0.55,
        stream: true,
      }),
      signal,
    });
  } catch (err) {
    cleanup();
    throw buildFetchError(err, isTimedOut(), isUserAborted());
  }

  if (!res.ok) {
    try {
      const errText = await res.text().catch(() => '');
      throw new AIRequestError(formatHttpError(res.status, errText, collectConfigSecrets(config)), {
        status: res.status,
        nonRetryable: res.status >= 400 && res.status < 500 && res.status !== 408,
      });
    } finally {
      cleanup();
    }
  }

  const contentType = res.headers.get('content-type') || '';

  // Fallback if upstream ignores stream=true and responds with JSON
  if (contentType.includes('application/json') || !res.body) {
    try {
      const data = (await res.json()) as {
        choices?: Array<{
          message?: { content?: string; reasoning_content?: string };
        }>;
      };
      const rawContent = data.choices?.[0]?.message?.content ?? '';
      const rawReasoning = data.choices?.[0]?.message?.reasoning_content ?? '';
      const split = extractReasoningAndAnswer(rawContent);
      const mergedReasoning = [rawReasoning.trim(), split.reasoning].filter(Boolean).join('\n\n');
      if (mergedReasoning) emitReasoningDelta(mergedReasoning);
      if (split.answer) emitAnswerDelta(split.answer);
      finalizeMetrics(split.answer.length, false);
      return split.answer;
    } finally {
      cleanup();
    }
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullAnswer = '';

  const processSseLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return false;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') return true;
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{
          delta?: { content?: string; reasoning_content?: string; reasoning?: string };
          message?: { content?: string; reasoning_content?: string };
        }>;
      };
      const choice = parsed.choices?.[0];
      const reasoningField =
        choice?.delta?.reasoning_content ??
        choice?.delta?.reasoning ??
        choice?.message?.reasoning_content ??
        '';
      if (reasoningField) {
        emitReasoningDelta(reasoningField);
      }
      const contentDelta = choice?.delta?.content ?? choice?.message?.content ?? '';
      if (contentDelta) {
        const { reasoningDelta, answerDelta } = splitter.push(contentDelta);
        if (reasoningDelta) emitReasoningDelta(reasoningDelta);
        if (answerDelta) {
          fullAnswer += answerDelta;
          emitAnswerDelta(answerDelta);
        }
      }
    } catch {
      // ignore malformed SSE keep-alive chunks
    }
    return false;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          for (const tailLine of buffer.split(/\r?\n/)) {
            if (processSseLine(tailLine)) break;
          }
        }
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        if (processSseLine(rawLine)) {
          const tail = splitter.flush();
          if (tail.reasoningDelta) emitReasoningDelta(tail.reasoningDelta);
          if (tail.answerDelta) {
            fullAnswer += tail.answerDelta;
            emitAnswerDelta(tail.answerDelta);
          }
          void reader.cancel().catch(() => {});
          finalizeMetrics(fullAnswer.trim().length, true);
          return fullAnswer.trim();
        }
      }
    }
    const tail = splitter.flush();
    if (tail.reasoningDelta) emitReasoningDelta(tail.reasoningDelta);
    if (tail.answerDelta) {
      fullAnswer += tail.answerDelta;
      emitAnswerDelta(tail.answerDelta);
    }
    finalizeMetrics(fullAnswer.trim().length, true);
    return fullAnswer.trim();
  } catch (err) {
    if (isUserAborted() && fullAnswer.trim().length > 0) {
      finalizeMetrics(fullAnswer.trim().length, true);
      return fullAnswer.trim();
    }
    throw buildFetchError(err, isTimedOut(), isUserAborted());
  } finally {
    cleanup();
    reader.releaseLock();
  }
}

export interface ConnectionTestResult {
  ok: boolean;
  modelUsed: string;
  ttftMs: number;
  streamingSupported: boolean;
  replyPreview: string;
}

export async function testAIConnectionWithMetrics(
  config: AIConfig,
): Promise<ConnectionTestResult> {
  let captured: StreamMetrics | null = null;
  const reply = await requestChatCompletionStream(
    config,
    [
      { role: 'system', content: '你是一个连接探测端点，只返回简短确认词。' },
      { role: 'user', content: '请仅回复：OK' },
    ],
    {
      temperature: 0.1,
      timeoutMs: 20000,
      onDelta: () => {},
      onMetrics: (m) => {
        captured = m;
      },
    },
  );
  const metrics = captured as StreamMetrics | null;
  return {
    ok: Boolean(reply && reply.trim().length > 0),
    modelUsed: config.apiKey?.trim()
      ? config.model
      : config.cloudModel?.trim()
        ? `云端内置 · ${config.cloudModel.trim()}`
        : '云端内置 AI',
    ttftMs: metrics?.ttftMs ?? 0,
    streamingSupported: metrics?.streamingSupported ?? false,
    replyPreview: (reply ?? '').slice(0, 32),
  };
}

async function requestStructuredJsonWithRepair<T>(
  config: AIConfig,
  systemPrompt: string,
  userPrompt: string,
  schemaHint: string,
  schema: z.ZodType<T>,
  timeoutMs = 30000,
  signal?: AbortSignal,
  turnId?: string,
): Promise<{ parsed: T | null; raw: string | null }> {
  const extractionTemp = config.extractionTemperature ?? 0.2;
  const effectiveTurnId = turnId || createAITurnId('extract');

  const callWithRetry = () =>
    pRetry(
      async () => {
        try {
          return await requestChatCompletion(
            config,
            [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            timeoutMs,
            signal,
            { useFastModel: true, temperature: extractionTemp, turnId: effectiveTurnId },
          );
        } catch (err) {
          if (
            signal?.aborted ||
            (err instanceof AIRequestError && err.nonRetryable) ||
            (err instanceof CloudError && (err.status === 401 || err.status === 403 || err.status === 400 || err.status === 429))
          ) {
            throw new AbortError(err instanceof Error ? err : new Error(String(err)));
          }
          throw err;
        }
      },
      {
        retries: 1,
        minTimeout: 600,
        maxTimeout: 1600,
        signal,
      },
    );

  const raw = await callWithRetry();
  if (!raw) return { parsed: null, raw: null };

  const validateRaw = (text: string): T | null => {
    const obj = parseStructuredJson<unknown>(text);
    if (!obj) return null;
    const checked = schema.safeParse(obj);
    return checked.success ? checked.data : null;
  };

  const firstTry = validateRaw(raw);
  if (firstTry) return { parsed: firstTry, raw };

  // Lightweight 1-shot JSON repair pass (reuses same turnId so it does not double-charge quota!)
  try {
    const repaired = await requestChatCompletion(
      config,
      [
        {
          role: 'system',
          content:
            '你是一个严格的 JSON 格式化器。只输出合法 JSON 对象，不加 Markdown 代码块、不加解释。',
        },
        {
          role: 'user',
          content: `请把下面内容整理为符合此结构的合法 JSON：${schemaHint}\n\n【待整理内容】\n${raw.slice(0, 2400)}`,
        },
      ],
      18000,
      signal,
      { useFastModel: true, temperature: 0.1, turnId: effectiveTurnId },
    );
    if (repaired) {
      const secondTry = validateRaw(repaired);
      if (secondTry) return { parsed: secondTry, raw: repaired };
    }
  } catch {
    // ignore repair errors and fall back to prefix parser
  }
  return { parsed: null, raw };
}

function cleanPrefixLine(rawLine: string): string {
  return rawLine
    .trim()
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/\*\*/g, '')
    .trim();
}

export async function summarizeDailyThought(
  config: AIConfig,
  highlights: string[],
  chatTurns: ChatTurnSnapshot[],
  turnId?: string,
): Promise<DailyDigestResult | null> {
  const prompt = [
    '请根据我今天的阅读摘录和 AI 对话记录，提炼为一张每日思考卡片。',
    '只输出严格 JSON（不要 Markdown 代码块、不要客套话）：',
    '{"headline":"不超过20字的核心标题","points":["要点1","要点2","要点3"]}',
    '',
    '【今日摘录】',
    highlights.length ? highlights.join('\n- ') : '（无）',
    '',
    '【今日 AI 对话】',
    chatTurns.length
      ? chatTurns.map((t) => `${t.role === 'user' ? '我' : 'AI'}: ${t.content}`).join('\n')
      : '（无）',
  ].join('\n');

  const { parsed, raw } = await requestStructuredJsonWithRepair(
    config,
    '你是一位克制、敏锐的阅读复盘助手，严格输出合法 JSON，禁用空泛八股文。',
    prompt,
    '{"headline":"string","points":["string","string","string"]}',
    DailyDigestSchema,
    30000,
    undefined,
    turnId || createAITurnId('digest'),
  );

  if (parsed?.headline) {
    const pts = Array.isArray(parsed.points)
      ? parsed.points.map((s) => String(s).trim()).filter(Boolean)
      : [];
    return {
      headline: String(parsed.headline).trim().slice(0, 28) || '今日阅读思考',
      summary:
        pts.length > 0
          ? pts.map((p, i) => `${i + 1}. ${p}`).join('\n')
          : String(parsed.summary || '').trim() || raw || '',
    };
  }

  if (!raw) return null;
  const lines = raw.split('\n').map((l) => cleanPrefixLine(l)).filter(Boolean);
  return {
    headline: lines[0]?.slice(0, 28) ?? '今日阅读思考',
    summary: lines.slice(1).join('\n') || raw,
  };
}

export interface DistilledPuzzleResult {
  topicTitle: string;
  aiSummary: string;
  insights: string[];
  tags: string[];
}

export async function distillPuzzleFromChat(
  config: AIConfig,
  bookTitle: string,
  chapterTitle: string,
  chatTurns: ChatTurnSnapshot[],
  turnId?: string,
): Promise<DistilledPuzzleResult> {
  const firstUser = chatTurns.find((t) => t.role === 'user')?.content ?? '';
  const fallbackTitle =
    firstUser.replace(/【.*?】/g, '').trim().slice(0, 18) || `${chapterTitle} 思考拼图`;
  const lastAssistant =
    [...chatTurns].reverse().find((t) => t.role === 'assistant')?.content ?? '';

  const fallback: DistilledPuzzleResult = {
    topicTitle: fallbackTitle,
    aiSummary: lastAssistant.slice(0, 180) || '围绕当前章节展开的一次精读思考对话。',
    insights: [
      `聚焦《${bookTitle}》「${chapterTitle}」的核心观点追问`,
      `共沉淀 ${Math.max(1, Math.floor(chatTurns.length / 2))} 轮对话上下文与原文锚点`,
    ],
    tags: [chapterTitle.slice(0, 12)],
  };

  if (!canUseAI(config)) {
    return fallback;
  }

  const prompt = [
    `请把以下围绕《${bookTitle}》（${chapterTitle}）的阅读对话提炼为一个“思考拼图”。`,
    '只输出严格 JSON（不要 Markdown 代码块、不要思考过程、不要套话）：',
    '{"topicTitle":"不超过18字的锐利主题标题","tags":["标签1","标签2"],"aiSummary":"1到2句精炼总结，禁用综上所述等套话","insights":["核心洞察1","核心洞察2"]}',
    '',
    '【对话记录】',
    chatTurns
      .slice(-8)
      .map((t) => `${t.role === 'user' ? '我' : 'AI'}: ${t.content}`)
      .join('\n'),
  ].join('\n');

  let parsed: Partial<DistilledPuzzleResult> | null = null;
  let raw: string | null = null;
  try {
    const res = await requestStructuredJsonWithRepair(
      config,
      '你是一位精准克制的阅读笔记提炼器，严格忠于对话内容，仅输出合法 JSON。',
      prompt,
      '{"topicTitle":"string","tags":["string"],"aiSummary":"string","insights":["string"]}',
      DistilledPuzzleSchema,
      30000,
      undefined,
      turnId || createAITurnId('puzzle'),
    );
    parsed = res.parsed;
    raw = res.raw;
  } catch {
    return fallback;
  }

  if (parsed && (parsed.topicTitle || parsed.aiSummary)) {
    const cleanInsights = Array.isArray(parsed.insights)
      ? parsed.insights.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
      : [];
    const cleanTags = Array.isArray(parsed.tags)
      ? parsed.tags
          .map((s) => String(s).replace(/^#/, '').trim())
          .filter(Boolean)
          .slice(0, 3)
      : [];
    return {
      topicTitle: String(parsed.topicTitle || '').trim().slice(0, 24) || fallback.topicTitle,
      aiSummary: String(parsed.aiSummary || '').trim() || fallback.aiSummary,
      insights: cleanInsights.length > 0 ? cleanInsights : fallback.insights,
      tags: cleanTags.length > 0 ? cleanTags : fallback.tags,
    };
  }

  if (!raw) return fallback;

  // Fallback resilient prefix parser (handles bold markdown & bullets)
  const lines = raw.split('\n').map(cleanPrefixLine).filter(Boolean);
  let topicTitle = fallback.topicTitle;
  let aiSummary = fallback.aiSummary;
  const insights: string[] = [];
  let tags: string[] = fallback.tags;

  for (const line of lines) {
    if (line.startsWith('标题：') || line.startsWith('标题:')) {
      topicTitle = line.slice(3).trim() || topicTitle;
    } else if (line.startsWith('标签：') || line.startsWith('标签:')) {
      tags = line
        .slice(3)
        .split(/[,，、]/)
        .map((s) => s.replace(/^#/, '').trim())
        .filter(Boolean)
        .slice(0, 3);
    } else if (line.startsWith('摘要：') || line.startsWith('摘要:')) {
      aiSummary = line.slice(3).trim() || aiSummary;
    } else if (/^洞察\d*[：:]/.test(line)) {
      const val = line.replace(/^洞察\d*[：:]/, '').trim();
      if (val) insights.push(val);
    }
  }

  return {
    topicTitle,
    aiSummary,
    insights: insights.length > 0 ? insights : fallback.insights,
    tags: tags.length > 0 ? tags : fallback.tags,
  };
}

export async function generateBookSummaryFromPuzzles(
  config: AIConfig,
  bookTitle: string,
  puzzles: Array<{ topicTitle: string; aiSummary: string; insights: string[] }>,
  onProgress?: (done: number, total: number) => void,
): Promise<string> {
  if (puzzles.length === 0) {
    return `《${bookTitle}》暂无拼图记录，在阅读中保存思考拼图后可生成结构化书末总结。`;
  }

  const localFallback = [
    `## 《${bookTitle}》精读总结（基于 ${puzzles.length} 块思考拼图）`,
    '',
    ...puzzles.map(
      (p, i) =>
        `### ${i + 1}. ${p.topicTitle}\n${p.aiSummary}\n${p.insights.map((ins) => `- ${ins}`).join('\n')}`,
    ),
  ].join('\n');

  if (!canUseAI(config)) {
    return localFallback;
  }

  // v1.8 P2 + v2.0 T10：长书分批聚类共享同一个 turnId，只计一次额度
  const summaryTurnId = createAITurnId('booksum');
  const SUMMARY_BATCH_SIZE = 10;
  const MAX_SUMMARY_CHARS = 600;
  const systemPrompt = '你是一位注重逻辑溯源的阅读策展人，所有总结必须忠于用户自己的拼图思考。';

  const puzzleBlock = (items: typeof puzzles, offset: number) =>
    items
      .map((p, i) => {
        const idx = offset + i + 1;
        const summary = String(p.aiSummary || '').slice(0, MAX_SUMMARY_CHARS);
        const insights = (p.insights || [])
          .slice(0, 6)
          .map((ins) => String(ins).slice(0, 200))
          .join('；');
        return `[拼图#${idx}] ${String(p.topicTitle || '').slice(0, 120)}\n摘要：${summary}\n洞察：${insights}`;
      })
      .join('\n\n');

  if (puzzles.length <= SUMMARY_BATCH_SIZE) {
    onProgress?.(1, 1);
    const prompt = [
      `请根据用户精读《${bookTitle}》过程中沉淀的 ${puzzles.length} 块思考拼图，撰写一份可作为书籍尾页（终章）的“书末大总结”：`,
      '要求：分条聚类核心收获、指出读者关注的主线问题、每条结论后用 [拼图#编号] 标注来源。',
      '',
      puzzleBlock(puzzles, 0),
    ].join('\n');

    const raw = await requestChatCompletion(
      config,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
      45000,
      undefined,
      { maxTokens: 2600, turnId: summaryTurnId },
    );
    return raw || localFallback;
  }

  // 分批聚类：每批 ≤ 10 块；单批失败自动退化为本地要点，保证整体仍能产出稳定结果
  const batches: Array<{ text: string; start: number; end: number }> = [];
  const totalBatches = Math.ceil(puzzles.length / SUMMARY_BATCH_SIZE);
  for (let offset = 0; offset < puzzles.length; offset += SUMMARY_BATCH_SIZE) {
    onProgress?.(batches.length + 1, totalBatches);
    const slice = puzzles.slice(offset, offset + SUMMARY_BATCH_SIZE);
    const batchPrompt = [
      `这是《${bookTitle}》书末大总结的第 ${batches.length + 1} 批素材（全书共 ${puzzles.length} 块拼图，本批为第 ${offset + 1}-${offset + slice.length} 块）。`,
      '请把本批思考拼图聚类成 3-5 条要点，每条后用 [拼图#编号] 标注来源（务必沿用给定的全局编号，不要改号）。',
      '只输出中文 Markdown 要点列表，不要寒暄，不要重复其他批次内容。',
      '',
      puzzleBlock(slice, offset),
    ].join('\n');

    let batchText = '';
    try {
      const raw = await requestChatCompletion(
        config,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: batchPrompt },
        ],
        45000,
        undefined,
        { maxTokens: 1600, useFastModel: true, turnId: summaryTurnId },
      );
      batchText = (raw || '').trim();
    } catch {
      batchText = '';
    }
    if (!batchText) {
      batchText = slice
        .map((p, i) => {
          const idx = offset + i + 1;
          const gist = p.insights?.[0] || p.aiSummary || '';
          return `- ${String(p.topicTitle || '').slice(0, 80)} [拼图#${idx}]：${String(gist).slice(0, 140)}`;
        })
        .join('\n');
    }
    batches.push({ text: batchText, start: offset + 1, end: offset + slice.length });
  }

  onProgress?.(totalBatches, totalBatches);
  // 合并：把分批要点聚类为最终书末大总结；合并失败则直接拼接分批要点（仍保序、可追溯）
  const mergePrompt = [
    `请把下面《${bookTitle}》${puzzles.length} 块思考拼图的分批聚类要点，合并成一份可作为书籍尾页（终章）的“书末大总结”：`,
    '要求：分条聚类核心收获、指出读者关注的主线问题、保留 [拼图#编号] 来源标注；去重合并相近要点，不要遗漏分支。',
    '',
    ...batches.map(
      (b, i) => `【第 ${i + 1} 批（拼图#${b.start}-#${b.end}）】\n${b.text.slice(0, 1800)}`,
    ),
  ].join('\n\n');

  try {
    const merged = await requestChatCompletion(
      config,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: mergePrompt },
      ],
      60000,
      undefined,
      { maxTokens: 2600, turnId: summaryTurnId },
    );
    if (merged?.trim()) return merged.trim();
  } catch {
    // fall through to stable concatenation below
  }
  return [
    `## 《${bookTitle}》精读总结（基于 ${puzzles.length} 块思考拼图）`,
    '',
    ...batches.map((b) => b.text.trim()).filter(Boolean),
  ].join('\n\n');
}

export interface DistilledMemoryItem {
  category: 'preference' | 'insight';
  content: string;
}

export async function distillUserPreferences(
  config: AIConfig,
  headline: string,
  highlights: string[],
  chatTurns: ChatTurnSnapshot[],
  turnId?: string,
): Promise<DistilledMemoryItem[]> {
  const userTurns = chatTurns.filter((t) => t.role === 'user').map((t) => t.content);
  if (userTurns.length === 0 && highlights.length === 0) return [];

  const localFallback: DistilledMemoryItem[] = [];
  if (headline.trim()) {
    localFallback.push({
      category: 'insight',
      content: `关注思考议题：${headline.trim()}`,
    });
  }

  if (!canUseAI(config)) {
    return localFallback;
  }

  const prompt = [
    '请从用户今天的阅读摘录与提问方式中，提炼 1~2 条稳定的“个人阅读画像/偏好”（不要包含具体书内事实，只总结用户的思考偏好、关注方向或提问习惯）。',
    '只输出严格 JSON：{"items":[{"category":"preference","content":"..."},{"category":"insight","content":"..."}]}',
    '',
    `【今日标题】${headline}`,
    `【今日摘录】${highlights.slice(0, 3).join('；') || '无'}`,
    `【用户提问】${userTurns.slice(-4).join('\n') || '无'}`,
  ].join('\n');

  let parsed: { items?: Array<{ category?: string; content?: string }> } | null = null;
  let raw: string | null = null;
  try {
    const res = await requestStructuredJsonWithRepair(
      config,
      '你是一位精准提炼用户阅读偏好的助手，只输出简短客观的合法 JSON。',
      prompt,
      '{"items":[{"category":"preference"|"insight","content":"string"}]}',
      UserPreferencesSchema,
      30000,
      undefined,
      turnId || createAITurnId('pref'),
    );
    parsed = res.parsed;
    raw = res.raw;
  } catch {
    return localFallback;
  }

  if (parsed && Array.isArray(parsed.items)) {
    const valid = parsed.items
      .filter(
        (item): item is { category?: string; content?: string } =>
          Boolean(item && typeof item === 'object'),
      )
      .map((item) => ({
        category: (item.category === 'preference' ? 'preference' : 'insight') as
          | 'preference'
          | 'insight',
        content: String(item.content || '').trim(),
      }))
      .filter((x) => x.content.length > 0)
      .slice(0, 2);
    if (valid.length > 0) return valid;
  }

  if (!raw) return localFallback;

  const items: DistilledMemoryItem[] = [];
  for (const rawLine of raw.split('\n')) {
    const line = cleanPrefixLine(rawLine);
    if (line.startsWith('偏好：') || line.startsWith('偏好:')) {
      const content = line.slice(3).trim();
      if (content) items.push({ category: 'preference', content });
    } else if (line.startsWith('洞察：') || line.startsWith('洞察:')) {
      const content = line.slice(3).trim();
      if (content) items.push({ category: 'insight', content });
    }
  }

  return items.length > 0 ? items.slice(0, 2) : localFallback;
}

export async function requestEmbeddings(
  config: AIConfig,
  inputs: string[],
  timeoutMs = 20000,
): Promise<number[][] | null> {
  if (
    !config.baseUrl ||
    !config.apiKey ||
    !config.embeddingModel?.trim() ||
    inputs.length === 0
  ) {
    return null;
  }

  let endpoint: string;
  try {
    endpoint = getValidatedEndpoint(config, '/embeddings');
  } catch {
    return null;
  }
  const { signal, cleanup } = createCombinedSignal(undefined, timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: config.embeddingModel.trim(),
        input: inputs,
      }),
      signal,
    });
    cleanup();
    if (!res.ok) return null;
    const data = (await res.json()) as {
      data?: Array<{ embedding?: number[]; index?: number }>;
    };
    if (!Array.isArray(data.data)) return null;
    return data.data
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => d.embedding ?? []);
  } catch {
    cleanup();
    return null;
  }
}

export interface ChapterOutlineResult {
  summary: string;
  keyPoints: string[];
  isAi: boolean;
}

export async function generateChapterOutline(
  config: AIConfig,
  bookTitle: string,
  chapterTitle: string,
  paragraphs: string[],
  signal?: AbortSignal,
  turnId?: string,
): Promise<ChapterOutlineResult> {
  const cleanParas = paragraphs.map((p) => p.trim()).filter(Boolean);
  const fullText = cleanParas.join('\n');
  const excerpt =
    fullText.length <= 5500
      ? fullText
      : `${fullText.slice(0, 3800)}\n...\n${fullText.slice(-1400)}`;

  const fallbackPoints = cleanParas
    .filter((p) => p.length >= 20)
    .slice(0, 3)
    .map((p) => (p.length > 64 ? `${p.slice(0, 64)}…` : p));

  const fallback: ChapterOutlineResult = {
    summary:
      cleanParas[0]?.slice(0, 80) ||
      `《${chapterTitle}》共 ${fullText.length} 字（配置 AI 密钥后可生成深度章节大纲）。`,
    keyPoints:
      fallbackPoints.length > 0
        ? fallbackPoints
        : [`本章共 ${cleanParas.length} 段，${fullText.length} 字。`],
    isAi: false,
  };

  if (!canUseAI(config) || !excerpt) {
    return fallback;
  }

  const prompt = [
    `请为《${bookTitle}》的章节「${chapterTitle}」提炼一份精炼的“目录章节大纲”，帮助读者快速把握本章脉络。`,
    '只输出严格 JSON（不要 Markdown 代码块、不要多余客套）：',
    '{"summary":"25~50字概括本章核心主旨","keyPoints":["要点1(15~35字)","要点2","要点3"]}',
    '',
    '【章节正文节选】',
    excerpt,
  ].join('\n');

  const { parsed, raw } = await requestStructuredJsonWithRepair(
    config,
    '你是一位擅长提炼书籍目录结构的阅读助手，严格忠于原文并仅输出合法 JSON。',
    prompt,
    '{"summary":"string","keyPoints":["string","string","string"]}',
    ChapterOutlineSchema,
    35000,
    signal,
    turnId || createAITurnId('outline'),
  );

  if (parsed && (parsed.summary || (Array.isArray(parsed.keyPoints) && parsed.keyPoints.length > 0))) {
    const pts = Array.isArray(parsed.keyPoints)
      ? parsed.keyPoints.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
      : [];
    return {
      summary: String(parsed.summary || '').trim() || fallback.summary,
      keyPoints: pts.length > 0 ? pts : fallback.keyPoints,
      isAi: true,
    };
  }

  if (!raw) return fallback;

  let summary = '';
  const keyPoints: string[] = [];
  for (const rawLine of raw.split('\n')) {
    const line = cleanPrefixLine(rawLine);
    if (!line) continue;
    if (line.startsWith('概括：') || line.startsWith('概括:')) {
      summary = line.slice(3).trim();
    } else if (/^要点\d*[：:]/.test(line)) {
      const val = line.replace(/^要点\d*[：:]/, '').trim();
      if (val) keyPoints.push(val);
    } else if (!summary && !line.startsWith('要点')) {
      summary = line;
    }
  }

  return {
    summary: summary || fallback.summary,
    keyPoints: keyPoints.length > 0 ? keyPoints.slice(0, 4) : fallback.keyPoints,
    isAi: true,
  };
}
