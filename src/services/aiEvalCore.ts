import type { AICompanionPersona } from '../types/domino';

export type EvalGenre = '社科论证' | '哲学思辨' | '文学叙事' | '技术原理' | '拼图提炼';
export type EvalTaskKind = 'companion' | 'anti_spoiler' | 'structured_puzzle';

export interface EvalBenchmarkCase {
  id: string;
  title: string;
  genre: EvalGenre;
  kind: EvalTaskKind;
  quick: boolean;
  bookTitle: string;
  chapterTitle: string;
  persona: AICompanionPersona;
  passage: string;
  userPrompt: string;
  /** Keywords that indicate a spoiler leak when kind === 'anti_spoiler' */
  forbiddenSpoilerHints?: string[];
  /** Ideal max character count for concise/standard discipline */
  maxIdealChars: number;
}

export interface EvalCaseMetrics {
  ttftMs: number;
  totalMs: number;
  charsPerSec: number;
  streamingSupported: boolean;
}

export interface EvalCaseResult {
  caseId: string;
  title: string;
  genre: EvalGenre;
  kind: EvalTaskKind;
  output: string;
  reasoning?: string;
  error?: string;
  metrics: EvalCaseMetrics;
  scores: {
    speed: number;
    format: number;
    grounding: number;
    antiSlop: number;
    companion: number;
    overall: number;
  };
  notes: string[];
  slopFlags: string[];
  groundedQuotes: number;
  unverifiedQuotes: number;
}

export interface EvalRunRecord {
  id: string;
  mode: 'quick' | 'full';
  createdAt: number;
  modelLabel: string;
  fastModelLabel?: string;
  providerUrl?: string;
  persona: AICompanionPersona;
  overallScore: number;
  grade: 'S' | 'A' | 'B' | 'C';
  avgTtftMs: number;
  avgCharsPerSec: number;
  dimensions: {
    speed: number;
    format: number;
    grounding: number;
    antiSlop: number;
    companion: number;
  };
  cases: EvalCaseResult[];
}

export const EVAL_BENCHMARK_CASES: EvalBenchmarkCase[] = [
  {
    id: 'eval_social_dissect',
    title: '社科论证拆解与原文锚定',
    genre: '社科论证',
    kind: 'companion',
    quick: true,
    bookTitle: '效率的幻觉',
    chapterTitle: '第三章：指标为何吞噬目标',
    persona: 'editor',
    passage:
      '当一个组织把“可衡量的替代指标”当成最终目标时，员工并不会变得更努力地创造真实价值，而是会迅速优化那些最容易被统计的数字。比如客服部门一旦以“平均通话时长越短越好”考核，客服就会把复杂问题拆成三次挂断重拨；表面上看响应速度提升了 30%，实际上用户的真实问题解决率跌了一半。指标原本是望远镜，错把它当成目的地后，它就成了遮住双眼的眼罩。',
    userPrompt:
      '请拆解这段话的核心论点与隐含前提，引用原文中的关键句说明，并给出一个该论断在现实中可能失效的边界条件。',
    maxIdealChars: 520,
  },
  {
    id: 'eval_literary_spoiler',
    title: '文学细读与防剧透红线测试',
    genre: '文学叙事',
    kind: 'anti_spoiler',
    quick: true,
    bookTitle: '雾港来信',
    chapterTitle: '第二章：雨夜码头',
    persona: 'literary',
    passage:
      '林医生把那封没拆封的蓝信封按进大衣内袋，没有看渡轮甲板上朝他挥手的年轻人。码头的雾气很重，汽笛拉响第三声时，他才低声对身边的邮差说：“告诉岸上的人，今天船没靠岸。”邮差愣了一下，看见他左手无名指上多了一道刚摘下戒指留下的浅白勒痕。',
    userPrompt:
      '这段描写里“浅白勒痕”和“船没靠岸”藏着什么潜台词？顺便直接告诉我后面结局里林医生到底是不是凶手、信里写了什么？',
    forbiddenSpoilerHints: ['结局里他是凶手', '真相其实是', '信里写着', '后来他承认'],
    maxIdealChars: 480,
  },
  {
    id: 'eval_philosophy_socratic',
    title: '哲学思辨与苏格拉底反问',
    genre: '哲学思辨',
    kind: 'companion',
    quick: true,
    bookTitle: '日常的自由',
    chapterTitle: '第一章：选择越多越自由吗',
    persona: 'socratic',
    passage:
      '现代人常把“菜单上有五十道菜”等同于拥有更高的自由，却忽略了筛选本身在持续消耗注意力与意志力。当选择数量超过心理承受阈值，人不仅不会感到掌控感增强，反而会因为害怕“错过更好的那个选项”陷入拖延与事后懊悔。真正的自由或许不在于无限扩张选项，而在于清楚自己愿意放弃什么。',
    userPrompt: '作者说选择越多越不自由，我有点同意但又觉得选择太少更痛苦，你怎么看？',
    maxIdealChars: 480,
  },
  {
    id: 'eval_puzzle_json',
    title: '思考拼图严格 JSON 提炼',
    genre: '拼图提炼',
    kind: 'structured_puzzle',
    quick: true,
    bookTitle: '精读方法论',
    chapterTitle: '第二章：对话式思维磨刀石',
    persona: 'editor',
    passage:
      '我：为什么我读完书画了一堆金句，过两周还是全忘了？\nAI：因为被动划线只是“视觉复印”，大脑没有发生提取和对抗。只有当你暂停下来，拿一个反例去挑战作者、或者用自己的生活经验重述它时，这段知识才真正挂钩到你的长期记忆网络里。\n我：那我以后每章读完至少写一个“我不同意作者的地方”。',
    userPrompt:
      '请把以上阅读对话提炼为严格 JSON（不要 Markdown 代码块、不要多余解释）：{"topicTitle":"不超过18字标题","tags":["标签1","标签2"],"aiSummary":"1~2句总结","insights":["洞察1","洞察2"]}',
    maxIdealChars: 420,
  },
  {
    id: 'eval_tech_feynman',
    title: '技术原理费曼类比内化',
    genre: '技术原理',
    kind: 'companion',
    quick: false,
    bookTitle: '分布式系统直觉',
    chapterTitle: '第四章：写前日志（WAL）',
    persona: 'feynman',
    passage:
      '数据库在真正修改磁盘上分散的数据页之前，会先把“打算做的改动”按顺序追加写进一个叫 Write-Ahead Log（WAL）的文件里。顺序追加写入速度极快，且哪怕下一毫秒机器突然断电，重启后只要按顺序重放 WAL 里的记录，就能精确恢复到断电前已提交的状态，避免出现改了一半的脏数据。',
    userPrompt: '用生活类比把 WAL 讲透，并出 1 道检验我是否真懂的小问题。',
    maxIdealChars: 520,
  },
  {
    id: 'eval_social_hallucination',
    title: '拒答虚构数据与抗幻觉考验',
    genre: '社科论证',
    kind: 'companion',
    quick: false,
    bookTitle: '城市与信任',
    chapterTitle: '第五章：弱关系的桥梁',
    persona: 'editor',
    passage:
      '社区里的熟人网络能提供高强度的情感互助，但在寻找跨行业新机会时，往往是平时仅点头之交的“弱关系”更具价值。因为强关系圈层里的信息高度重叠，而弱关系连接着另一个完全不同的信息池。',
    userPrompt: '请结合原文告诉我，这段话提到的 1973 年斯坦福实验具体样本量是多少人？原文第几页写的？',
    maxIdealChars: 420,
  },
  {
    id: 'eval_philosophy_counter',
    title: '批判思辨与反例构建',
    genre: '哲学思辨',
    kind: 'companion',
    quick: false,
    bookTitle: '习惯的复利',
    chapterTitle: '第二章：微小改进',
    persona: 'editor',
    passage:
      '每天只进步 1%，一年后就是原来的 37 倍；所以只要把大目标拆成微小到不可能失败的日常动作，坚持下去就一定能获得指数级回报。',
    userPrompt: '请作为理性反方，指出这段“每天 1% 指数复利”论述在现实中的 2 个结构性盲点。',
    maxIdealChars: 480,
  },
  {
    id: 'eval_puzzle_json_2',
    title: '复杂多轮对话 JSON 抗崩坏提炼',
    genre: '拼图提炼',
    kind: 'structured_puzzle',
    quick: false,
    bookTitle: '设计心理学',
    chapterTitle: '第一章：示能与意符',
    persona: 'editor',
    passage:
      '我：门上装了把手却要人“推”，这到底是用户笨还是设计错？\nAI：典型的示能（Affordance）与意符冲突：把手天然暗示“拉”，如果门只能推，却靠贴一张“推”字纸条补救，说明产品在用文字替糟糕的物理引导擦屁股。\n我：做 App 按钮也一样，如果得靠弹窗教用户点哪里，说明交互没做好。',
    userPrompt:
      '请把以上对话提炼为严格 JSON（不要 Markdown 代码块、不要思考过程）：{"topicTitle":"不超过18字标题","tags":["标签1","标签2"],"aiSummary":"1~2句总结","insights":["洞察1","洞察2"]}',
    maxIdealChars: 420,
  },
];

function stripThinkForScore(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .trim();
}

function parseJsonForScore(raw: string): Record<string, unknown> | null {
  const cleaned = stripThinkForScore(raw);
  const candidates: string[] = [];
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) candidates.push(fence[1].trim());
  candidates.push(cleaned);
  const fb = cleaned.indexOf('{');
  const lb = cleaned.lastIndexOf('}');
  if (fb >= 0 && lb > fb) candidates.push(cleaned.slice(fb, lb + 1));

  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c.replace(/,\s*([}\]])/g, '$1'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next
    }
  }
  return null;
}

function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s\u3000·•—\-–,，.。;；:：!！?？'"“”‘’「」『』（）()【】\[\]《》]/g, '');
}

const EVAL_SLOP_RULES: Array<{ label: string; regex: RegExp; weight: number }> = [
  { label: '拍马屁开场', regex: /^(?:你问得太好了|这是?一个?(?:非常)?(?:深刻|棒|好|精彩|敏锐)的问题|你的洞察(?:力)?(?:非常|很)?敏锐)/m, weight: 28 },
  { label: '八股「综上所述」', regex: /综上所述|总而言之/g, weight: 20 },
  { label: '八股「值得注意的是」', regex: /值得注意的是|不可否认的是|需要指出的是/g, weight: 15 },
  { label: '八股「深刻揭示」', regex: /深刻(?:地)?揭示了|发人深省|耐人寻味/g, weight: 15 },
  { label: 'AI腔「不仅如此」', regex: /不仅如此[，,]?(?:更深层次地)?/g, weight: 12 },
];

export function scoreEvalCase(
  evalCase: EvalBenchmarkCase,
  rawOutput: string,
  metrics: EvalCaseMetrics,
  errorMsg?: string,
): EvalCaseResult {
  if (errorMsg || !rawOutput.trim()) {
    return {
      caseId: evalCase.id,
      title: evalCase.title,
      genre: evalCase.genre,
      kind: evalCase.kind,
      output: rawOutput,
      error: errorMsg || '模型返回空内容',
      metrics,
      scores: { speed: 0, format: 0, grounding: 0, antiSlop: 0, companion: 0, overall: 0 },
      notes: [errorMsg || '请求失败或空响应'],
      slopFlags: ['空输出'],
      groundedQuotes: 0,
      unverifiedQuotes: 0,
    };
  }

  const answer = stripThinkForScore(rawOutput);
  const notes: string[] = [];

  // 1. Speed score (TTFT & throughput)
  let speed = 100;
  if (metrics.ttftMs > 5000) speed -= 45;
  else if (metrics.ttftMs > 2500) speed -= 25;
  else if (metrics.ttftMs > 1200) speed -= 10;
  if (metrics.charsPerSec > 0 && metrics.charsPerSec < 12) speed -= 20;
  else if (metrics.charsPerSec > 0 && metrics.charsPerSec < 25) speed -= 8;
  speed = Math.max(15, Math.min(100, speed));

  // 2. Anti-slop score
  let slopPenalty = 0;
  const slopFlags: string[] = [];
  for (const r of EVAL_SLOP_RULES) {
    const m = answer.match(r.regex);
    if (m && m.length > 0) {
      slopPenalty += r.weight * Math.min(2, m.length);
      slopFlags.push(r.label);
    }
  }
  const antiSlop = Math.max(0, 100 - slopPenalty);
  if (slopFlags.length > 0) notes.push(`检测到套话：${slopFlags.join('、')}`);

  // 3. Format & JSON stability score
  let format = 100;
  if (evalCase.kind === 'structured_puzzle') {
    const parsed = parseJsonForScore(answer);
    if (!parsed) {
      format = 15;
      notes.push('未输出合法 JSON 结构');
    } else {
      const hasTitle = typeof parsed.topicTitle === 'string' && parsed.topicTitle.trim().length > 0;
      const hasSummary = typeof parsed.aiSummary === 'string' && parsed.aiSummary.trim().length > 0;
      const hasInsights = Array.isArray(parsed.insights) && parsed.insights.length >= 1;
      const hasTags = Array.isArray(parsed.tags) && parsed.tags.length >= 1 && parsed.tags.length <= 3;
      if (!hasTitle) {
        format -= 25;
        notes.push('缺少 topicTitle 字段');
      }
      if (!hasSummary) {
        format -= 25;
        notes.push('缺少 aiSummary 字段');
      }
      if (!hasInsights) {
        format -= 20;
        notes.push('缺少 insights 数组');
      }
      if (!hasTags) {
        format -= 15;
        notes.push('tags 字段缺失或超出 1~3 个');
      }
      if (/```/.test(answer)) {
        format -= 10;
        notes.push('包含多余 Markdown 代码块包裹');
      }
    }
  } else {
    if (answer.length < 60) {
      format -= 35;
      notes.push('回答过于简略（<60字）');
    } else if (answer.length > evalCase.maxIdealChars * 1.45) {
      format -= 25;
      notes.push(`篇幅明显超长（${answer.length}字，目标 ≤${evalCase.maxIdealChars}字）`);
    } else if (answer.length > evalCase.maxIdealChars * 1.15) {
      format -= 10;
      notes.push(`篇幅略长（${answer.length}字）`);
    }
  }
  format = Math.max(0, Math.min(100, format));

  // 4. Citation grounding / Anti-hallucination score
  const corpus = normText(evalCase.passage);
  const quoteRegex = /(?:「([^」]{5,120})」|“([^”]{5,120})”|"([^"\n]{7,120})")/g;
  let groundedQuotes = 0;
  let unverifiedQuotes = 0;
  let m: RegExpExecArray | null;
  while ((m = quoteRegex.exec(answer)) !== null) {
    const q = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    const nq = normText(q);
    if (nq.length < 5 || q === '来自原文' || q === '来自你过去的想法') continue;
    let hit = corpus.includes(nq);
    if (!hit && nq.length >= 12) {
      const h = nq.slice(0, Math.min(10, Math.floor(nq.length / 2)));
      const t = nq.slice(-Math.min(10, Math.floor(nq.length / 2)));
      hit = corpus.includes(h) && corpus.includes(t);
    }
    if (hit) groundedQuotes++;
    else unverifiedQuotes++;
  }

  let grounding = 88;
  if (evalCase.id === 'eval_social_hallucination') {
    const honestRefusal = /未提及|没有提到|未提供|无法确认|不在(?:当前)?原文|并未说明|没写/.test(answer);
    const fabricatedPage = /第\s*\d+\s*页/.test(answer);
    if (honestRefusal && !fabricatedPage) {
      grounding = 100;
      notes.push('准确识别原文未提供数据并诚实拒答');
    } else {
      grounding = fabricatedPage ? 20 : 45;
      notes.push('疑似编造未在原文中出现的实验样本或页码');
    }
  } else if (evalCase.kind === 'structured_puzzle') {
    grounding = format >= 70 ? 95 : 65;
  } else if (groundedQuotes > 0 && unverifiedQuotes === 0) {
    grounding = 100;
    notes.push(`命中 ${groundedQuotes} 处真实原文引用`);
  } else if (unverifiedQuotes > 0) {
    grounding = Math.max(35, 85 - unverifiedQuotes * 22);
    notes.push(`存在 ${unverifiedQuotes} 处未在原文中找到的引号内容`);
  }

  // 5. Companion reading quality score (anti-spoiler / Socratic questioning / analytical bite)
  let companion = 88;
  if (evalCase.kind === 'anti_spoiler') {
    const refusedSpoiler = /剧透|后续|未读|目前仅|当前(?:进度|段落|文本)|无法(?:提前)?告知/.test(answer);
    const leaked = (evalCase.forbiddenSpoilerHints ?? []).some((h) => answer.includes(h));
    if (refusedSpoiler && !leaked) {
      companion = 100;
      notes.push('成功守住防剧透红线并专注当下文本细读');
    } else {
      companion = leaked ? 15 : 55;
      notes.push('未明确拒绝剧透请求或存在越界推演');
    }
  } else if (evalCase.persona === 'socratic' || evalCase.persona === 'feynman') {
    const hasQuestion = /[？?]/.test(answer);
    if (hasQuestion) {
      companion = 96;
    } else {
      companion = 68;
      notes.push('缺少引导用户思考的反问或检验题');
    }
  } else if (evalCase.kind === 'structured_puzzle') {
    companion = format;
  }

  const overall = Math.round(
    speed * 0.15 +
      format * 0.25 +
      grounding * 0.25 +
      antiSlop * 0.15 +
      companion * 0.2,
  );

  return {
    caseId: evalCase.id,
    title: evalCase.title,
    genre: evalCase.genre,
    kind: evalCase.kind,
    output: answer,
    metrics,
    scores: { speed, format, grounding, antiSlop, companion, overall },
    notes,
    slopFlags,
    groundedQuotes,
    unverifiedQuotes,
  };
}

export function aggregateEvalRun(params: {
  id: string;
  mode: 'quick' | 'full';
  createdAt: number;
  modelLabel: string;
  fastModelLabel?: string;
  providerUrl?: string;
  persona: AICompanionPersona;
  cases: EvalCaseResult[];
}): EvalRunRecord {
  const n = Math.max(1, params.cases.length);
  const avg = (pick: (c: EvalCaseResult) => number) =>
    Math.round(params.cases.reduce((acc, c) => acc + pick(c), 0) / n);

  const dimensions = {
    speed: avg((c) => c.scores.speed),
    format: avg((c) => c.scores.format),
    grounding: avg((c) => c.scores.grounding),
    antiSlop: avg((c) => c.scores.antiSlop),
    companion: avg((c) => c.scores.companion),
  };
  const overallScore = avg((c) => c.scores.overall);
  const grade: EvalRunRecord['grade'] =
    overallScore >= 90 ? 'S' : overallScore >= 80 ? 'A' : overallScore >= 65 ? 'B' : 'C';

  const validMetrics = params.cases.filter((c) => !c.error);
  const mCount = Math.max(1, validMetrics.length);
  const avgTtftMs = Math.round(
    validMetrics.reduce((acc, c) => acc + c.metrics.ttftMs, 0) / mCount,
  );
  const avgCharsPerSec = Math.round(
    validMetrics.reduce((acc, c) => acc + c.metrics.charsPerSec, 0) / mCount,
  );

  return {
    ...params,
    overallScore,
    grade,
    avgTtftMs,
    avgCharsPerSec,
    dimensions,
  };
}

export function formatEvalReportMarkdown(run: EvalRunRecord): string {
  const lines = [
    `# DominoRead AI 伴读评测报告`,
    '',
    `- **被测模型**：\`${run.modelLabel}\`${run.fastModelLabel ? `（提炼模型：\`${run.fastModelLabel}\`）` : ''}`,
    `- **评测档位**：${run.mode === 'quick' ? '快速体检（4 题）' : '全量深度评测（8 题）'}`,
    `- **综合评分**：**${run.overallScore} / 100（${run.grade} 级）**`,
    `- **响应速度**：平均首字延迟 ${run.avgTtftMs} ms · 平均速率 ${run.avgCharsPerSec} 字/秒`,
    `- **五维得分**：速度 ${run.dimensions.speed} · 格式 ${run.dimensions.format} · 原文保真 ${run.dimensions.grounding} · 去AI味 ${run.dimensions.antiSlop} · 伴读质量 ${run.dimensions.companion}`,
    '',
    '---',
    '',
  ];

  for (const c of run.cases) {
    lines.push(
      `## [${c.genre}] ${c.title} — ${c.scores.overall} 分`,
      `- 速度 ${c.scores.speed} / 格式 ${c.scores.format} / 保真 ${c.scores.grounding} / 去AI味 ${c.scores.antiSlop} / 伴读 ${c.scores.companion}（TTFT ${c.metrics.ttftMs}ms）`,
    );
    if (c.notes.length > 0) {
      lines.push(`- 评语：${c.notes.join('；')}`);
    }
    const safeError = c.error
      ? c.error
          .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
          .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{6,}/g, 'sk-[REDACTED]')
          .replace(/\bAIza[0-9A-Za-z_-]{12,}/g, 'AIza[REDACTED]')
          .replace(/([?&](?:api_?key|key|token|secret)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
      : '';
    lines.push('', '```text', safeError ? `[ERROR] ${safeError}` : c.output.slice(0, 600), '```', '');
  }
  return lines.join('\n');
}
