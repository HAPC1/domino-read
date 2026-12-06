import { cloud, CloudError } from '../lib/domino-cloud';
import { useAppStore } from '../store/useAppStore';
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

export function canUseAI(config: AIConfig): boolean {
  return Boolean(
    (config.apiKey?.trim() && config.baseUrl?.trim() && config.model?.trim()) ||
      cloud.loggedIn,
  );
}

function mapCloudAIError(err: unknown, timedOut: boolean, userAborted: boolean): Error {
  if (userAborted) {
    return new Error('已停止生成。');
  }
  if (timedOut) {
    return new Error('请求超时：公共 AI 响应过慢，请稍后重试。');
  }
  if (err instanceof CloudError) {
    if (err.status === 401) {
      useAppStore.getState().resetCloudState();
      return new Error('登录已失效，请前往「设置」重新登录云存档。');
    }
    if (err.code === 'AI_RATE_LIMIT') {
      return new Error('请求太频繁（每分钟最多 6 次），请稍后再试。');
    }
    if (err.code === 'AI_DAILY_LIMIT') {
      return new Error('今日公共 AI 额度已用完（每日 40 次），请明天再试或在设置里填自己的 Key。');
    }
    if (err.status === 429) {
      return new Error(err.message || '请求太频繁，请稍后再试。');
    }
    if (err.code === 'AI_EMPTY' || err.code === 'AI_TRUNCATED') {
      return new Error('公共 AI 未返回有效正文（本次不扣额度），请再试一次。');
    }
    if (err.code === 'AI_NOT_CONFIGURED') {
      return new Error('公共测试 AI 暂未配置，请在设置里填写自己的 API Key。');
    }
    if (err.code === 'AI_UPSTREAM' || err.status >= 500) {
      return new Error('公共 AI 服务暂时繁忙，请稍后再试。');
    }
    return new Error(err.message || `公共 AI 返回异常 (${err.status})`);
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new Error('请求已取消或超时。');
  }
  return new Error('网络异常，公共 AI 请求失败，请稍后重试。');
}

export async function requestChatCompletion(
  config: AIConfig,
  messages: ChatMessage[],
  timeoutMs = 30000,
  externalSignal?: AbortSignal,
): Promise<string | null> {
  if (!config.apiKey?.trim()) {
    if (!cloud.loggedIn) return null;
    const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
      externalSignal,
      timeoutMs,
    );
    try {
      const text = await cloud.chat(messages, { maxTokens: 2048, signal });
      return text.trim();
    } catch (err) {
      throw mapCloudAIError(err, isTimedOut(), isUserAborted());
    } finally {
      cleanup();
    }
  }

  if (!config.baseUrl || !config.model) {
    return null;
  }

  const endpoint = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
    externalSignal,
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

  try {
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(formatHttpError(res.status, errText));
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content?.trim() ?? '';
  } finally {
    cleanup();
  }
}

export async function requestChatCompletionStream(
  config: AIConfig,
  messages: ChatMessage[],
  options: StreamOptions,
): Promise<string | null> {
  if (!config.apiKey?.trim()) {
    if (!cloud.loggedIn) return null;
    const { signal, cleanup, isTimedOut, isUserAborted } = createCombinedSignal(
      options.signal,
      options.timeoutMs ?? 45000,
    );
    let accumulated = '';
    try {
      const text = await cloud.chat(messages, {
        maxTokens: 2048,
        signal,
        onDelta: (delta) => {
          accumulated += delta;
          options.onDelta(delta);
        },
      });
      return text.trim() || accumulated.trim();
    } catch (err) {
      if (isUserAborted() && accumulated.trim().length > 0) {
        return accumulated.trim();
      }
      throw mapCloudAIError(err, isTimedOut(), isUserAborted());
    } finally {
      cleanup();
    }
  }

  if (!config.baseUrl || !config.model) {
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

  const processSseLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return false;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') return true;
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
          void reader.cancel().catch(() => {});
          return fullText.trim();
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
    `请把以下围绕《${bookTitle}》（${chapterTitle}）的阅读对话提炼为一个“思考拼图”：`,
    '严格按以下格式输出（不要 Markdown 代码块）：',
    '标题：<不超过18字的主题标题>',
    '标签：<1到3个关键词，用逗号分隔>',
    '摘要：<1到2句精炼总结>',
    '洞察1：<核心洞察>',
    '洞察2：<核心洞察（可选）>',
    '',
    '【对话记录】',
    chatTurns
      .slice(-8)
      .map((t) => `${t.role === 'user' ? '我' : 'AI'}: ${t.content}`)
      .join('\n'),
  ].join('\n');

  let raw: string | null = null;
  try {
    raw = await requestChatCompletion(config, [
      {
        role: 'system',
        content: '你是一位精炼的阅读笔记提炼助手。',
      },
      { role: 'user', content: prompt },
    ]);
  } catch {
    return fallback;
  }

  if (!raw) return fallback;

  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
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
        .map((s) => s.trim())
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

  const prompt = [
    `请根据用户精读《${bookTitle}》过程中沉淀的 ${puzzles.length} 块思考拼图，撰写一份可作为书籍尾页（终章）的“书末大总结”：`,
    '要求：分条聚类核心收获、指出读者关注的主线问题、每条结论后用 [拼图#编号] 标注来源。',
    '',
    puzzles
      .map(
        (p, i) =>
          `[拼图#${i + 1}] ${p.topicTitle}\n摘要：${p.aiSummary}\n洞察：${p.insights.join('；')}`,
      )
      .join('\n\n'),
  ].join('\n');

  const raw = await requestChatCompletion(config, [
    {
      role: 'system',
      content: '你是一位注重逻辑溯源的阅读策展人，所有总结必须忠于用户自己的拼图思考。',
    },
    { role: 'user', content: prompt },
  ]);

  return raw || localFallback;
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
    '请从用户今天的阅读摘录与提问方式中，提炼 1~2 条稳定的“个人阅读画像/偏好”（不要包含具体书内事实，只总结用户的思考偏好、关注方向或提问习惯）：',
    '严格按以下格式输出（每行一条）：',
    '偏好：<用户偏好的表达方式或阅读视角>',
    '洞察：<用户长期关注的认知主题或思考习惯>',
    '',
    `【今日标题】${headline}`,
    `【今日摘录】${highlights.slice(0, 3).join('；') || '无'}`,
    `【用户提问】${userTurns.slice(-4).join('\n') || '无'}`,
  ].join('\n');

  let raw: string | null = null;
  try {
    raw = await requestChatCompletion(config, [
      {
        role: 'system',
        content: '你是一位精准提炼用户阅读偏好的助手，输出必须简短客观。',
      },
      { role: 'user', content: prompt },
    ]);
  } catch {
    return localFallback;
  }

  if (!raw) return localFallback;

  const items: DistilledMemoryItem[] = [];
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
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

  const endpoint = `${config.baseUrl.replace(/\/$/, '')}/embeddings`;
  const { signal, cleanup } = createCombinedSignal(undefined, timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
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
    `请为《${bookTitle}》的章节「${chapterTitle}」提炼一份精炼的“目录章节大纲”，帮助读者快速把握本章脉络：`,
    '严格按以下格式输出（不要多余客套或 Markdown 标题）：',
    '概括：<用 1 句话概括本章核心主旨，25~50 字>',
    '要点1：<本章关键论点/情节推进或核心概念，15~35 字>',
    '要点2：<本章关键论点/情节推进或核心概念，15~35 字>',
    '要点3：<本章关键论点/情节推进或核心概念，15~35 字>',
    '',
    '【章节正文节选】',
    excerpt,
  ].join('\n');

  const raw = await requestChatCompletion(
    config,
    [
      {
        role: 'system',
        content: '你是一位擅长提炼书籍目录结构的阅读助手，输出必须简洁准确、忠于原文。',
      },
      { role: 'user', content: prompt },
    ],
    35000,
    signal,
  );

  if (!raw) return fallback;

  let summary = '';
  const keyPoints: string[] = [];
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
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
