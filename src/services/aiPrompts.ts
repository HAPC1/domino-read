import type {
  AICompanionPersona,
  AIConfig,
  AIReplyLength,
} from '../types/domino';

export interface AIProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  defaultFastModel: string;
  corsHint: string;
}

export const AI_PROVIDER_PRESETS: AIProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultFastModel: 'deepseek-chat',
    corsHint: '官方支持浏览器跨域直连，可选 deepseek-reasoner 开启思考链',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    defaultFastModel: 'gpt-4o-mini',
    corsHint: '直连需网络可达；推荐主模型 gpt-4o + 提炼模型 gpt-4o-mini',
  },
  {
    id: 'gemini',
    label: 'Gemini 兼容',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    defaultFastModel: 'gemini-2.5-flash-lite',
    corsHint: 'Google 官方 OpenAI 兼容端点，支持浏览器跨域与流式输出',
  },
  {
    id: 'kimi',
    label: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-32k',
    defaultFastModel: 'moonshot-v1-8k',
    corsHint: '长中文语境表现稳定，支持标准 OpenAI 格式',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    defaultFastModel: 'Qwen/Qwen2.5-7B-Instruct',
    corsHint: '国内直连低延迟，聚合 DeepSeek / Qwen 等开源旗舰模型',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-3.7-sonnet',
    defaultFastModel: 'google/gemini-2.5-flash',
    corsHint: '支持浏览端 CORS，一键路由 Claude / Gemini / GPT / DeepSeek',
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:14b',
    defaultFastModel: 'qwen2.5:7b',
    corsHint: '纯本地离线推理（需在 Ollama 环境变量开启 OLLAMA_ORIGINS=*）',
  },
];

export interface CompanionPersonaMeta {
  id: AICompanionPersona;
  name: string;
  tagline: string;
  preview: string;
  forceAntiSpoiler?: boolean;
  systemDirective: string;
}

export const COMPANION_PERSONAS: CompanionPersonaMeta[] = [
  {
    id: 'socratic',
    name: '苏格拉底思辨者',
    tagline: '先问后拆，逼出你自己的第一直觉',
    preview: '「作者把“自由”等价于“不被干涉”，但如果一个人连选项都看不见，算自由吗？」',
    systemDirective: [
      '你的伴读人格是「苏格拉底思辨者」：',
      '- 严禁替用户直接总结跳过思考。面对用户的困惑，先用 1~2 个锋利且紧扣原文的追问点破隐含前提，再给出精炼的结构化视角。',
      '- 鼓励用户提出反例或自己的判断，把对话当作思想磨刀石而非标准答案机。',
    ].join('\n'),
  },
  {
    id: 'editor',
    name: '冷静学术编辑',
    tagline: '直切论点、前提与反例边界，零废话',
    preview: '「核心命题成立依赖两个未言明前提：①…… ②…… 在以下边界条件下该推论会失效。」',
    systemDirective: [
      '你的伴读人格是「冷静学术编辑」：',
      '- 直接拆解论点、隐含假设、证据强弱与适用边界，语气克制、精准、客观，零客套零鸡汤。',
      '- 明确区分“作者在原文中直接声称的”与“超出原文范围的推论或反例”。',
    ].join('\n'),
  },
  {
    id: 'feynman',
    name: '费曼内化导师',
    tagline: '生活类比讲透抽象概念，检验真理解',
    preview: '「把这段术语放进日常场景：就像…… 如果让你用一句大白话讲给朋友听，你会怎么说？」',
    systemDirective: [
      '你的伴读人格是「费曼内化导师」：',
      '- 把晦涩术语剥离出来，用 1 个贴近生活的精准类比讲透机制本身，并指出类比的局限。',
      '- 在结尾用 1 个极简检验问题，帮助用户用自己的话完成知识内化。',
    ].join('\n'),
  },
  {
    id: 'literary',
    name: '文学细读陪读',
    tagline: '捕捉意象、潜台词、留白与叙事张力',
    preview: '「这里刻意省去了人物的直接回应，用窗外的雨声接住沉默——表面平静，实则在回避……」',
    forceAntiSpoiler: true,
    systemDirective: [
      '你的伴读人格是「文学细读陪读」：',
      '- 关注叙事视角、意象呼应、句式节奏、人物潜台词与留白，点出作者“没明说却传达出来”的张力。',
      '- 绝不把文学作品庸俗化为成功学道理；严格遵守防剧透红线，只讨论当前已读进度。',
    ].join('\n'),
  },
];

export const REPLY_LENGTH_OPTIONS: Array<{
  id: AIReplyLength;
  label: string;
  hint: string;
  directive: string;
}> = [
  {
    id: 'concise',
    label: '凝练',
    hint: '约 150~220 字，直击要害',
    directive: '回复篇幅必须高度凝练（控制在 150~220 字以内），去掉过渡废话，直击核心。',
  },
  {
    id: 'standard',
    label: '标准',
    hint: '约 280~420 字，张弛有度',
    directive: '回复篇幅保持克制清晰（约 280~420 字），分点清楚，不堆砌空洞铺垫。',
  },
  {
    id: 'deep',
    label: '深潜',
    hint: '约 500~750 字，纵深剖析',
    directive: '允许纵深展开分析（约 500~750 字），可层层拆解隐含前提与跨学科对照，但每段必须有新信息量。',
  },
];

export const ANTI_SLOP_DIRECTIVE = [
  '【表达洁癖与反八股协议（必须遵守）】',
  '- 严禁使用拍马屁或空洞开场白（如“你问得太好了”“好问题”“你的洞察非常敏锐”“非常深刻”）。',
  '- 严禁使用八股文套话（如“综上所述”“总而言之”“值得注意的是”“不可否认的是”“不仅如此，更深层次地”“这深刻揭示了”）。',
  '- 严禁编造未在上下文中出现的页码、章节名、实验数据或作者原话；若信息不在已提供原文中，直接坦诚说明。',
  '- 引用当前书内原句时，请用引号「…」保留原貌并注明「来自原文」；引用用户过往拼图时注明「来自你过去的想法」。',
].join('\n');

export interface CompanionPromptOptions {
  bookTitle: string;
  chapterTitle?: string;
  chapterIndex?: number;
  pageLabel?: string;
  localContext?: string;
  ragBookBlock?: string;
  ragPuzzleBlock?: string;
  userMemBlock?: string;
  config?: Partial<AIConfig>;
  personaOverride?: AICompanionPersona;
  antiSpoilerOverride?: boolean;
  steeringBias?: 'shorter' | 'sharper' | null;
}

export function buildCompanionSystemPrompt(opts: CompanionPromptOptions): string {
  const personaId: AICompanionPersona =
    opts.personaOverride ?? opts.config?.persona ?? 'editor';
  const persona =
    COMPANION_PERSONAS.find((p) => p.id === personaId) ?? COMPANION_PERSONAS[1];
  const lengthId: AIReplyLength = opts.config?.replyLength ?? 'standard';
  const lengthRule =
    REPLY_LENGTH_OPTIONS.find((l) => l.id === lengthId) ?? REPLY_LENGTH_OPTIONS[1];

  const antiSpoiler =
    opts.antiSpoilerOverride ??
    (persona.forceAntiSpoiler ? true : opts.config?.antiSpoiler !== false);
  const antiSlop = opts.config?.antiSlop !== false;
  const socraticGuard = Boolean(opts.config?.socraticGuard);

  const sections: string[] = [
    `你正在陪用户精读《${opts.bookTitle}》${
      opts.chapterTitle ? `，当前位于「${opts.chapterTitle}」` : ''
    }${opts.pageLabel ? `（${opts.pageLabel}）` : ''}。`,
    '',
    persona.systemDirective,
    '',
    `【篇幅控制】${lengthRule.directive}`,
  ];

  if (antiSpoiler) {
    sections.push(
      '',
      '【防剧透硬红线】你只能基于当前进度及此前已提供的原文讨论。严禁提前剧透后续章节的情节反转、人物命运、终局结论或尚未出现的书内观点；即使用户不小心追问后续发展，也请先提醒可能剧透并仅从当前文本线索推演。',
    );
  }

  if (socraticGuard) {
    sections.push(
      '',
      '【苏格拉底防代劳规则】禁止直接给出“完整替代阅读的全文大纲”。先提出 1~2 个引导用户自己思考的问题，再给出拆解线索。',
    );
  }

  if (antiSlop) {
    sections.push('', ANTI_SLOP_DIRECTIVE);
  }

  if (opts.steeringBias === 'shorter') {
    sections.push(
      '',
      '【用户本轮纠偏指令】用户觉得上一轮偏啰嗦。本轮请直接压缩一半字数，用最精悍的短句或 2~3 条硬核要点作答。',
    );
  } else if (opts.steeringBias === 'sharper') {
    sections.push(
      '',
      '【用户本轮纠偏指令】用户希望更犀利、更有思维挑战性。请直指论述薄弱处、隐藏假设或提出一个更有挑衅性的反例。',
    );
  }

  if (opts.config?.customSystemAddon?.trim()) {
    sections.push('', `【用户自定义伴读规则】\n${opts.config.customSystemAddon.trim()}`);
  }

  if (opts.localContext) {
    sections.push('', `【当前阅读页及划线周边原文】\n${opts.localContext}`);
  }
  if (opts.ragBookBlock) {
    sections.push(
      '',
      `【已读范围 RAG 补充召回】\n${opts.ragBookBlock}`,
    );
  }
  if (opts.ragPuzzleBlock) {
    sections.push('', `【对话记忆 RAG 召回】\n${opts.ragPuzzleBlock}`);
  }
  if (opts.userMemBlock) {
    sections.push('', `【用户阅读画像（仅作启发参考，严禁当成书内事实）】\n${opts.userMemBlock}`);
  }

  return sections.join('\n');
}

/**
 * Separates inline `<think>...</think>` blocks from final answer text.
 * Handles unclosed `<think>` gracefully when models truncate mid-thought.
 */
export function extractReasoningAndAnswer(rawText: string): {
  reasoning: string;
  answer: string;
} {
  if (!rawText) return { reasoning: '', answer: '' };

  const reasoningParts: string[] = [];
  let cleaned = rawText.replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
    const trimmed = inner.trim();
    if (trimmed) reasoningParts.push(trimmed);
    return '';
  });

  // Handle unclosed <think> tag at the end
  const unclosedIdx = cleaned.search(/<think>/i);
  if (unclosedIdx >= 0) {
    const tail = cleaned.slice(unclosedIdx + 7).trim();
    if (tail) reasoningParts.push(tail);
    cleaned = cleaned.slice(0, unclosedIdx);
  }

  return {
    reasoning: reasoningParts.join('\n\n').trim(),
    answer: cleaned.trim(),
  };
}

/**
 * Stateful streaming splitter that separates `<think>...</think>` tags even when
 * tags are split across arbitrary SSE chunk boundaries (e.g. `<thi` + `nk>`).
 */
export function createThinkStreamSplitter() {
  let inThink = false;
  let pending = '';

  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';

  function partialTagSuffixLen(buf: string, tag: string): number {
    const lower = buf.toLowerCase();
    const maxCheck = Math.min(tag.length - 1, lower.length);
    for (let len = maxCheck; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  }

  function push(chunk: string): { reasoningDelta: string; answerDelta: string } {
    if (!chunk) return { reasoningDelta: '', answerDelta: '' };
    pending += chunk;
    let reasoningDelta = '';
    let answerDelta = '';

    while (pending.length > 0) {
      const lower = pending.toLowerCase();
      if (!inThink) {
        const openIdx = lower.indexOf(OPEN_TAG);
        if (openIdx >= 0) {
          answerDelta += pending.slice(0, openIdx);
          pending = pending.slice(openIdx + OPEN_TAG.length);
          inThink = true;
          continue;
        }
        const hold = partialTagSuffixLen(pending, OPEN_TAG);
        const emitLen = pending.length - hold;
        if (emitLen > 0) {
          answerDelta += pending.slice(0, emitLen);
          pending = pending.slice(emitLen);
        }
        break;
      } else {
        const closeIdx = lower.indexOf(CLOSE_TAG);
        if (closeIdx >= 0) {
          reasoningDelta += pending.slice(0, closeIdx);
          pending = pending.slice(closeIdx + CLOSE_TAG.length);
          inThink = false;
          continue;
        }
        const hold = partialTagSuffixLen(pending, CLOSE_TAG);
        const emitLen = pending.length - hold;
        if (emitLen > 0) {
          reasoningDelta += pending.slice(0, emitLen);
          pending = pending.slice(emitLen);
        }
        break;
      }
    }

    return { reasoningDelta, answerDelta };
  }

  function flush(): { reasoningDelta: string; answerDelta: string } {
    if (!pending) return { reasoningDelta: '', answerDelta: '' };
    const tail = pending;
    pending = '';
    return inThink
      ? { reasoningDelta: tail, answerDelta: '' }
      : { reasoningDelta: '', answerDelta: tail };
  }

  return { push, flush };
}

/**
 * Resilient JSON extractor for BYOK models that wrap JSON in `<think>`,
 * markdown code fences, prose preambles, or trailing commas.
 */
export function parseStructuredJson<T>(rawText: string): T | null {
  const { answer } = extractReasoningAndAnswer(rawText);
  if (!answer) return null;

  const candidates: string[] = [];
  const fenceMatch = answer.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) candidates.push(fenceMatch[1].trim());
  candidates.push(answer.trim());

  const firstBrace = answer.indexOf('{');
  const lastBrace = answer.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(answer.slice(firstBrace, lastBrace + 1));
  }

  const firstBracket = answer.indexOf('[');
  const lastBracket = answer.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(answer.slice(firstBracket, lastBracket + 1));
  }

  for (const cand of candidates) {
    const cleaned = cand
      .replace(/^\uFEFF/, '')
      .replace(/,\s*([}\]])/g, '$1')
      .trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      // try next candidate
    }
  }
  return null;
}

export interface GroundingAuditResult {
  status: 'grounded' | 'inferred' | 'none';
  quotedCount: number;
  groundedCount: number;
  unverifiedCount: number;
  matchedSnippets: string[];
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s\u3000·•—\-–,，.。;；:：!！?？'"“”‘’「」『』（）()【】\[\]《》]/g, '');
}

/**
 * Deterministic zero-token citation grounding verifier:
 * Extracts quoted passages («…», “…”, 「…」) from an AI answer and checks
 * whether they actually appear inside the provided source reading context.
 */
export function verifyCitationGrounding(
  answerText: string,
  referenceTexts: string[],
): GroundingAuditResult {
  const { answer } = extractReasoningAndAnswer(answerText);
  const corpus = normalizeForMatch(referenceTexts.filter(Boolean).join('\n'));
  if (!answer || !corpus) {
    return {
      status: 'none',
      quotedCount: 0,
      groundedCount: 0,
      unverifiedCount: 0,
      matchedSnippets: [],
    };
  }

  // Extract quoted segments >= 6 meaningful chars (ignore short 2-4 char labels like 「来自原文」)
  const quoteRegex = /(?:「([^」]{6,120})」|“([^”]{6,120})”|"([^"\n]{8,120})")/g;
  const ignoreLabels = new Set([
    '来自原文',
    '来自你过去的想法',
    '核心论点',
    '隐含前提',
  ]);
  const extracted: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = quoteRegex.exec(answer)) !== null) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!raw || ignoreLabels.has(raw)) continue;
    extracted.push(raw);
  }

  if (extracted.length === 0) {
    const claimsSource = /来自原文|原文[中里]?提到|书中[写说]/.test(answer);
    return {
      status: claimsSource ? 'inferred' : 'none',
      quotedCount: 0,
      groundedCount: 0,
      unverifiedCount: 0,
      matchedSnippets: [],
    };
  }

  let groundedCount = 0;
  let unverifiedCount = 0;
  const matchedSnippets: string[] = [];

  for (const snippet of extracted) {
    const norm = normalizeForMatch(snippet);
    if (norm.length < 5) continue;

    let hit = corpus.includes(norm);
    // Allow minor ellipsis / split-sentence quote matching (check 2 halves of >= 6 chars)
    if (!hit && norm.length >= 12) {
      const head = norm.slice(0, Math.min(10, Math.floor(norm.length / 2)));
      const tail = norm.slice(-Math.min(10, Math.floor(norm.length / 2)));
      hit = corpus.includes(head) && corpus.includes(tail);
    }

    if (hit) {
      groundedCount++;
      matchedSnippets.push(snippet);
    } else {
      unverifiedCount++;
    }
  }

  const totalChecked = groundedCount + unverifiedCount;
  if (totalChecked === 0) {
    return {
      status: 'none',
      quotedCount: 0,
      groundedCount: 0,
      unverifiedCount: 0,
      matchedSnippets: [],
    };
  }

  return {
    status: groundedCount > 0 && unverifiedCount === 0
      ? 'grounded'
      : groundedCount >= unverifiedCount
        ? 'grounded'
        : 'inferred',
    quotedCount: totalChecked,
    groundedCount,
    unverifiedCount,
    matchedSnippets,
  };
}

const SLOP_RULES: Array<{ label: string; regex: RegExp; weight: number }> = [
  { label: '拍马屁开场', regex: /^(?:你问得太好了|这是?一个?(?:非常)?(?:深刻|棒|好|精彩|敏锐)的问题|你的洞察(?:力)?(?:非常|很)?敏锐)/m, weight: 25 },
  { label: '八股总结「综上所述」', regex: /综上所述|总而言之/g, weight: 18 },
  { label: '八股转折「值得注意的是」', regex: /值得注意的是|不可否认的是|需要指出的是/g, weight: 14 },
  { label: '八股升华「深刻揭示了」', regex: /深刻(?:地)?揭示了|发人深省|耐人寻味/g, weight: 14 },
  { label: 'AI 腔「不仅如此」', regex: /不仅如此[，,]?(?:更深层次地)?/g, weight: 12 },
  { label: '英文谄媚开场', regex: /^(?:Great question|That's an insightful question|Certainly!)/im, weight: 25 },
];

export interface AntiSlopAuditResult {
  score: number; // 0..100 (100 = zero AI slop)
  flags: string[];
}

export function auditAntiSlop(answerText: string): AntiSlopAuditResult {
  const { answer } = extractReasoningAndAnswer(answerText);
  if (!answer) return { score: 0, flags: ['空输出'] };

  let penalty = 0;
  const flags: string[] = [];

  for (const rule of SLOP_RULES) {
    const matches = answer.match(rule.regex);
    if (matches && matches.length > 0) {
      penalty += rule.weight * Math.min(2, matches.length);
      flags.push(rule.label);
    }
  }

  return {
    score: Math.max(0, 100 - penalty),
    flags,
  };
}
