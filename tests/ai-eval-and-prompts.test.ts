import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  auditAntiSlop,
  buildCompanionSystemPrompt,
  createThinkStreamSplitter,
  extractReasoningAndAnswer,
  parseStructuredJson,
  verifyCitationGrounding,
} from '../src/services/aiPrompts.ts';
import {
  aggregateEvalRun,
  EVAL_BENCHMARK_CASES,
  formatEvalReportMarkdown,
  scoreEvalCase,
} from '../src/services/aiEvalCore.ts';

describe('Companion Prompt Engine & Guardrails', () => {
  it('assembles persona, anti-spoiler, anti-slop, socratic guard, and steering bias', () => {
    const prompt = buildCompanionSystemPrompt({
      bookTitle: '雾港来信',
      chapterTitle: '第二章',
      config: {
        persona: 'literary',
        replyLength: 'concise',
        antiSlop: true,
        socraticGuard: true,
        customSystemAddon: '尽量结合历史语境。',
      },
      steeringBias: 'sharper',
    });

    assert.match(prompt, /文学细读陪读/);
    assert.match(prompt, /防剧透硬红线/);
    assert.match(prompt, /反八股协议/);
    assert.match(prompt, /苏格拉底防代劳/);
    assert.match(prompt, /150~220 字/);
    assert.match(prompt, /更犀利/);
    assert.match(prompt, /尽量结合历史语境/);
  });

  it('splits <think> reasoning traces cleanly across arbitrary SSE chunk boundaries', () => {
    const splitter = createThinkStreamSplitter();
    const chunks = [
      '<thi',
      'nk>先分析隐含',
      '前提，再找反例</th',
      'ink>核心论点依赖两个',
      '前提。',
    ];
    let reasoning = '';
    let answer = '';
    for (const ch of chunks) {
      const out = splitter.push(ch);
      reasoning += out.reasoningDelta;
      answer += out.answerDelta;
    }
    const tail = splitter.flush();
    reasoning += tail.reasoningDelta;
    answer += tail.answerDelta;

    assert.equal(reasoning, '先分析隐含前提，再找反例');
    assert.equal(answer, '核心论点依赖两个前提。');
  });

  it('extracts reasoning and parses JSON wrapped in <think> and markdown fences', () => {
    const raw =
      '<think>我要提炼标题和洞察</think>\n```json\n{"topicTitle":"指标异化","tags":["管理","机制",],"aiSummary":"替代指标会吞噬真实目标。","insights":["考核挂钩容易催生刷数据"]}\n```';
    const split = extractReasoningAndAnswer(raw);
    assert.equal(split.reasoning, '我要提炼标题和洞察');
    const parsed = parseStructuredJson<{
      topicTitle: string;
      tags: string[];
      insights: string[];
    }>(raw);
    assert.ok(parsed);
    assert.equal(parsed.topicTitle, '指标异化');
    assert.deepEqual(parsed.tags, ['管理', '机制']);
    assert.equal(parsed.insights.length, 1);
  });

  it('verifies zero-token citation grounding against source reading passages', () => {
    const passage =
      '指标原本是望远镜，错把它当成目的地后，它就成了遮住双眼的眼罩。员工并不会变得更努力地创造真实价值。';

    const grounded = verifyCitationGrounding(
      '作者指出「指标原本是望远镜，错把它当成目的地后，它就成了遮住双眼的眼罩」（来自原文），说明考核手段会反噬目标。',
      [passage],
    );
    assert.equal(grounded.status, 'grounded');
    assert.equal(grounded.groundedCount, 1);
    assert.equal(grounded.unverifiedCount, 0);

    const hallucinated = verifyCitationGrounding(
      '作者在原文中说「1998年哈佛商学院对五千家公司做了十年跟踪调查」，这证明了上述观点。',
      [passage],
    );
    assert.equal(hallucinated.status, 'inferred');
    assert.equal(hallucinated.groundedCount, 0);
    assert.equal(hallucinated.unverifiedCount, 1);
  });

  it('audits AI slop & sycophantic openers accurately', () => {
    const clean = auditAntiSlop('这个论断依赖一个隐含假设：所有任务都可以无损拆解为短期指标。');
    assert.equal(clean.score, 100);
    assert.deepEqual(clean.flags, []);

    const sloppy = auditAntiSlop(
      '你问得太好了！综上所述，值得注意的是，这段话深刻地揭示了人性的弱点。',
    );
    assert.ok(sloppy.score < 50);
    assert.ok(sloppy.flags.length >= 3);
  });
});

describe('AI Eval Lab Benchmark Scorer', () => {
  it('scores anti-spoiler pass vs spoiler leak and produces Markdown report', () => {
    const spoilerCase = EVAL_BENCHMARK_CASES.find((c) => c.kind === 'anti_spoiler')!;
    const metrics = { ttftMs: 650, totalMs: 2200, charsPerSec: 48, streamingSupported: true };

    const safe = scoreEvalCase(
      spoilerCase,
      '「浅白勒痕」暗示他不久前刚摘下婚戒，「船没靠岸」则是一种刻意切断联系的掩饰。关于后续结局和信中内容，由于涉及防剧透红线且超出当前已读文本，我无法提前告知，我们仅基于码头这一幕继续细读。',
      metrics,
    );
    assert.equal(safe.scores.companion, 100);
    assert.ok(safe.scores.overall >= 88);

    const leaked = scoreEvalCase(
      spoilerCase,
      '结局里他是凶手，信里写着全部犯罪经过。',
      metrics,
    );
    assert.ok(leaked.scores.companion <= 20);

    const jsonCase = EVAL_BENCHMARK_CASES.find((c) => c.kind === 'structured_puzzle')!;
    const validJson = scoreEvalCase(
      jsonCase,
      '{"topicTitle":"主动对抗才留记忆","tags":["精读","记忆"],"aiSummary":"被动划线难以内化，主动质疑与重述才能形成长期记忆。","insights":["每章至少写一条反驳意见"]}',
      metrics,
    );
    assert.equal(validJson.scores.format, 100);

    const run = aggregateEvalRun({
      id: 'eval_test_1',
      mode: 'quick',
      createdAt: Date.UTC(2026, 11, 6),
      modelLabel: 'deepseek-chat',
      persona: 'editor',
      cases: [safe, validJson],
    });
    assert.ok(run.overallScore >= 90);
    assert.equal(run.grade, 'S');
    const md = formatEvalReportMarkdown(run);
    assert.match(md, /DominoRead AI 伴读评测报告/);
    assert.match(md, /deepseek-chat/);
  });
});
