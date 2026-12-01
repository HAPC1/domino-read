import type { AIConfig, ChatTurnSnapshot } from '../types/domino';

export interface DailyDigestResult {
  headline: string;
  summary: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamOptions {
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function formatHttpError(status: number, errText: string): string {
  const snippet = errText.replace(/\s+/g, ' ').trim().slice(0, 140);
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

export async function requestChatCompletion(
  config: AIConfig,
  messages: ChatMessage[],
  timeoutMs = 30000,
): Promise<string | null> {
  if (!config.baseUrl || !config.apiKey || !config.model) {
    return null;
  }

  const endpoint = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
    undefined,
    timeoutMs,
  );

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.7,
      }),
      signal,
    });
  } catch (err) {
    cleanup();
    throw buildFetchError(err, isTimedOut(), isUserAborted());
  }

  cleanup();

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(formatHttpError(res.status, errText));
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content?.trim() ?? '';
}

export async function requestChatCompletionStream(
  config: AIConfig,
  messages: ChatMessage[],
  options: StreamOptions,
): Promise<string | null> {
  if (!config.baseUrl || !config.apiKey || !config.model) {
    return null;
  }

  const endpoint = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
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
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.7,
        stream: true,
      }),
      signal,
    });
  } catch (err) {
    cleanup();
    throw buildFetchError(err, isTimedOut(), isUserAborted());
  }

  if (!res.ok) {
    cleanup();
    const errText = await res.text().catch(() => '');
    throw new Error(formatHttpError(res.status, errText));
  }

  const contentType = res.headers.get('content-type') || '';

  // Fallback if upstream ignores stream=true and responds with JSON
  if (contentType.includes('application/json') || !res.body) {
    try {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (text) options.onDelta(text);
      return text;
    } finally {
      cleanup();
    }
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          return fullText.trim();
        }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
            }>;
          };
          const delta =
            parsed.choices?.[0]?.delta?.content ??
            parsed.choices?.[0]?.message?.content ??
            '';
          if (delta) {
            fullText += delta;
            options.onDelta(delta);
          }
        } catch {
          // ignore malformed SSE keep-alive chunks
        }
      }
    }
    return fullText.trim();
  } catch (err) {
    if (isUserAborted() && fullText.trim().length > 0) {
      return fullText.trim();
    }
    throw buildFetchError(err, isTimedOut(), isUserAborted());
  } finally {
    cleanup();
    reader.releaseLock();
  }
}

export async function summarizeDailyThought(
  config: AIConfig,
  highlights: string[],
  chatTurns: ChatTurnSnapshot[],
): Promise<DailyDigestResult | null> {
  const prompt = [
    '请根据我今天的阅读摘录和 AI 对话记录，提炼为一张每日思考卡片：',
    '1. 第一行输出一句不超过 20 字的卡片标题（不要加序号或引号）。',
    '2. 随后用 3 条简洁要点总结今天的核心洞察。',
    '',
    '【今日摘录】',
    highlights.length ? highlights.join('\n- ') : '（无）',
    '',
    '【今日 AI 对话】',
    chatTurns.length
      ? chatTurns.map((t) => `${t.role === 'user' ? '我' : 'AI'}: ${t.content}`).join('\n')
      : '（无）',
  ].join('\n');

  const raw = await requestChatCompletion(config, [
    {
      role: 'system',
      content: '你是一位克制、敏锐的阅读复盘助手，擅长提炼精准的思考卡片。',
    },
    { role: 'user', content: prompt },
  ]);

  if (!raw) return null;
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  return {
    headline: lines[0] ?? '今日阅读思考',
    summary: lines.slice(1).join('\n') || raw,
  };
}
