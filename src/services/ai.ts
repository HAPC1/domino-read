import type { AIConfig, ChatTurnSnapshot } from '../types/domino';

export interface DailyDigestResult {
  headline: string;
  summary: string;
}

export async function requestChatCompletion(
  config: AIConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
): Promise<string | null> {
  if (!config.baseUrl || !config.apiKey || !config.model) {
    return null;
  }

  const endpoint = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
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
    });
  } catch {
    throw new Error(
      '网络请求失败：请检查网络连接，或确认所填 AI 接口支持浏览器 CORS 跨域访问。',
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`AI 接口返回异常 (${res.status}): ${errText.slice(0, 160)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content?.trim() ?? '';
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
