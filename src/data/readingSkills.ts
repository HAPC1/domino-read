import type { ReadingSkill } from '../types/domino';

export type ReadingSkillCategory =
  | '精读拆解'
  | '批判思辨'
  | '费曼内化'
  | '文学叙事'
  | '行动联结';

export interface CuratedReadingSkill extends ReadingSkill {
  category: ReadingSkillCategory;
  description: string;
  defaultEnabled?: boolean;
}

export const READING_SKILL_CATEGORIES: ReadingSkillCategory[] = [
  '精读拆解',
  '批判思辨',
  '费曼内化',
  '文学叙事',
  '行动联结',
];

/**
 * Curated reading skills grounded in classic reading & thinking frameworks
 * (Adler's How to Read a Book, Feynman Technique, Socratic Questioning,
 * Zettelkasten atomic notes, literary close reading, and actionable transfer).
 */
export const CURATED_READING_SKILLS: CuratedReadingSkill[] = [
  // 精读拆解
  {
    id: 'skill_dissect',
    name: '拆解论证',
    category: '精读拆解',
    description: '提炼核心论点、隐含前提与论证逻辑链',
    prompt: '请拆解这段内容的核心论点、隐含前提与论证逻辑，用 3 条简洁要点呈现。',
    isBuiltin: true,
    defaultEnabled: true,
  },
  {
    id: 'skill_explain',
    name: '通俗解释',
    category: '费曼内化',
    description: '用贴近生活的类比把复杂概念讲透',
    prompt: '请用通俗易懂的语言和一个贴近生活的类比，帮我真正理解这段话。',
    isBuiltin: true,
    defaultEnabled: true,
  },
  {
    id: 'skill_counter',
    name: '反方质疑',
    category: '批判思辨',
    description: '站在理性反方寻找盲点、边界与反例',
    prompt: '请站在理性反方立场，指出这段观点可能存在的盲点、适用边界或反例。',
    isBuiltin: true,
    defaultEnabled: true,
  },
  {
    id: 'skill_context',
    name: '联系上下文',
    category: '精读拆解',
    description: '厘清当前段落与全章结构的承接关系',
    prompt: '请结合当前章节上下文，说明这段话在整章结构中起到了什么承上启下的作用。',
    isBuiltin: true,
    defaultEnabled: true,
  },
  {
    id: 'skill_golden_quote',
    name: '核心金句',
    category: '精读拆解',
    description: '提炼最值得摘录的洞见并点明其价值',
    prompt: '请从当前内容中提炼 1–2 句最值得收藏的核心洞察，并用一句话解释它为什么重要。',
    isBuiltin: true,
    defaultEnabled: true,
  },
  {
    id: 'skill_action',
    name: '行动迁移',
    category: '行动联结',
    description: '把书中观点转化为本周可验证的小行动',
    prompt: '请结合这段内容，给我 1 个具体的现实应用场景和 1 个本周就能验证的微小行动建议（避免空泛鸡汤）。',
    isBuiltin: true,
    defaultEnabled: true,
  },

  // 扩展精选技能（可在技能库一键启用）
  {
    id: 'skill_glossary',
    name: '概念词典',
    category: '精读拆解',
    description: '界定核心术语的内涵、误区与相互关系',
    prompt: '请识别这段话中的核心概念或专业术语，分别给出清晰的定义、常见误区以及它们之间的关系。',
    isBuiltin: true,
  },
  {
    id: 'skill_socratic',
    name: '苏格拉底追问',
    category: '批判思辨',
    description: '用 3 个层层递进的问题倒逼深度思考',
    prompt: '请化身为苏格拉底，不要直接给结论，而是针对这段内容向我提出 3 个层层递进、直击本质的追问。',
    isBuiltin: true,
  },
  {
    id: 'skill_first_principles',
    name: '第一性原理',
    category: '批判思辨',
    description: '剥离经验类比，还原最底层的公理假设',
    prompt: '请用第一性原理剥离这段论述中的经验包装与类比，还原它最底层的假设或公理是什么。',
    isBuiltin: true,
  },
  {
    id: 'skill_era_audit',
    name: '时代与立场审计',
    category: '批判思辨',
    description: '识别作者时代局限、隐含立场与过期假设',
    prompt: '请分析作者写下这段话时可能隐含的立场、时代背景或行业假设；如果放到今天，哪些前提已经发生变化？',
    isBuiltin: true,
  },
  {
    id: 'skill_feynman_quiz',
    name: '费曼考官',
    category: '费曼内化',
    description: '出 2 道理解自测题，检验是否真读懂',
    prompt: '请基于当前内容扮演「费曼考官」，出 2 道能检验我是否真正理解（而非死记硬背）的思考题，等我回答后再点评。',
    isBuiltin: true,
  },
  {
    id: 'skill_zettelkasten',
    name: '原子卡片笔记',
    category: '费曼内化',
    description: '压缩成可直接沉淀的卢曼永久笔记卡片',
    prompt: '请把这段内容浓缩成一张标准的「卡片笔记（Zettelkasten）」：包含 1 个精准标题、1 段用自己话重述的核心观点（不超过 120 字）以及 2 个可关联的思考标签。',
    isBuiltin: true,
  },
  {
    id: 'skill_literary_close',
    name: '文学细读',
    category: '文学叙事',
    description: '赏析意象、叙事节奏、留白与修辞张力',
    prompt: '请从文学细读的角度，赏析这段文字的意象选择、叙事视角、节奏留白或修辞张力，点出作者「没明说却传达出来」的情绪。',
    isBuiltin: true,
  },
  {
    id: 'skill_character_motive',
    name: '人物动机侧写',
    category: '文学叙事',
    description: '剖析人物行为背后的潜台词与内心矛盾',
    prompt: '请结合上下文剖析这段中核心人物的潜台词、真实动机与内心矛盾：TA 表面在做什么，深层真正在回避或渴望什么？',
    isBuiltin: true,
  },
  {
    id: 'skill_metaphor',
    name: '隐喻与时代镜像',
    category: '文学叙事',
    description: '挖掘情节与描写背后的象征系统与困境',
    prompt: '请解读这段情节或描写在全书中的象征意义，它映射了怎样的社会结构或人性困境？',
    isBuiltin: true,
  },
  {
    id: 'skill_cross_book',
    name: '跨书观点碰撞',
    category: '行动联结',
    description: '结合过往拼图寻找共鸣、补充或认知冲突',
    prompt: '请结合我过去在其他书或拼图中记录的想法，看看这段观点和我之前的认知有哪些共鸣、补充或冲突？',
    isBuiltin: true,
  },
  {
    id: 'skill_retell_30s',
    name: '30 秒口语转述',
    category: '行动联结',
    description: '生成在读书会或饭桌上自然转述的讲稿',
    prompt: '如果我要在饭桌或读书会上用 30 秒向朋友转述这段内容，请帮我写出一段自然、口语化、有记忆点的转述稿。',
    isBuiltin: true,
  },
];

export const DEFAULT_ACTIVE_READING_SKILLS: ReadingSkill[] = CURATED_READING_SKILLS
  .filter((s) => s.defaultEnabled)
  .map(({ defaultEnabled: _omit, ...skill }) => skill);
