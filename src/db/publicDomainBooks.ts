import type { BookRecord } from '../types/domino';

export function buildPublicDomainBooks(now: number): BookRecord[] {
  const books: Array<
    Omit<BookRecord, 'totalChars' | 'lastChapterIndex' | 'readChunkIds' | 'createdAt' | 'updatedAt' | 'deletedAt'> & {
      offsetMs: number;
    }
  > = [
    {
      id: 'book_pd_daodejing',
      title: '道德经（精选）',
      author: '老子 · 公版经典',
      format: 'txt',
      offsetMs: 60000,
      chapters: [
        {
          id: 'ddj_ch_0',
          title: '第一章：道可道，非常道',
          charCount: 168,
          paragraphs: [
            '道可道，非常道；名可名，非常名。无名天地之始，有名万物之母。故常无欲，以观其妙；常有欲，以观其徼。此两者，同出而异名，同谓之玄。玄之又玄，众妙之门。',
            '天下皆知美之为美，斯恶已；皆知善之为善，斯不善已。故有无相生，难易相成，长短相形，高下相倾，音声相和，前后相随。是以圣人处无为之事，行不言之教。',
          ],
        },
        {
          id: 'ddj_ch_1',
          title: '第八章：上善若水',
          charCount: 156,
          paragraphs: [
            '上善若水。水善利万物而不争，处众人之所恶，故几于道。居善地，心善渊，与善仁，言善信，正善治，事善能，动善时。夫唯不争，故无尤。',
            '持而盈之，不如其已；揣而锐之，不可长保。金玉满堂，莫之能守；富贵而骄，自遗其咎。功遂身退，天之道也。',
          ],
        },
        {
          id: 'ddj_ch_2',
          title: '第三十三章：知人者智，自知者明',
          charCount: 132,
          paragraphs: [
            '知人者智，自知者明。胜人者有力，自胜者强。知足者富，强行者有志。不失其所者久，死而不亡者寿。',
            '合抱之木，生于毫末；九层之台，起于累土；千里之行，始于足下。',
          ],
        },
      ],
    },
    {
      id: 'book_pd_zhuangzi',
      title: '庄子 · 内篇（精选）',
      author: '庄周 · 公版经典',
      format: 'txt',
      offsetMs: 50000,
      chapters: [
        {
          id: 'zz_ch_0',
          title: '逍遥游（节选）',
          charCount: 260,
          paragraphs: [
            '北冥有鱼，其名为鲲。鲲之大，不知其几千里也；化而为鸟，其名为鹏。鹏之背，不知其几千里也；怒而飞，其翼若垂天之云。是鸟也，海运则将徙于南冥。南冥者，天池也。',
            '《齐谐》者，志怪者也。《谐》之言曰：“鹏之徙于南冥也，水击三千里，抟扶摇而上者九万里，去以六月息者也。”野马也，尘埃也，生物之以息相吹也。天之苍苍，其正色邪？其远而无所至极邪？其视下也，亦若是则已矣。',
          ],
        },
        {
          id: 'zz_ch_1',
          title: '养生主 · 庖丁解牛',
          charCount: 240,
          paragraphs: [
            '吾生也有涯，而知也无涯。以有涯随无涯，殆已！已而为知者，殆而已矣！为善无近名，为恶无近刑，缘督以为经，可以保身，可以全生，可以养亲，可以尽年。',
            '庖丁释刀对曰：“臣之所好者道也，进乎技矣。始臣之解牛之时，所见无非牛者。三年之后，未尝见全牛也。方今之时，臣以神遇而不以目视，官知止而神欲行。”',
          ],
        },
      ],
    },
    {
      id: 'book_pd_sunzi',
      title: '孙子兵法（精选）',
      author: '孙武 · 公版经典',
      format: 'txt',
      offsetMs: 40000,
      chapters: [
        {
          id: 'sz_ch_0',
          title: '始计第一',
          charCount: 220,
          paragraphs: [
            '孙子曰：兵者，国之大事，死生之地，存亡之道，不可不察也。故经之以五事，校之以计，而索其情：一曰道，二曰天，三曰地，四曰将，五曰法。',
            '夫未战而庙算胜者，得算多也；未战而庙算不胜者，得算少也。多算胜，少算不胜，而况于无算乎！吾以此观之，胜负见矣。',
          ],
        },
        {
          id: 'sz_ch_1',
          title: '谋攻第三',
          charCount: 215,
          paragraphs: [
            '夫用兵之法，全国为上，破国次之；全军为上，破军次之。是故百战百胜，非善之善者也；不战而屈人之兵，善之善者也。',
            '故曰：知彼知己，百战不殆；不知彼而知己，一胜一负；不知彼，不知己，每战必殆。',
          ],
        },
        {
          id: 'sz_ch_2',
          title: '军形第四',
          charCount: 185,
          paragraphs: [
            '昔之善战者，先为不可胜，以待敌之可胜。不可胜在己，可胜在敌。故善战者，能为不可胜，不能使敌之必可胜。故曰：胜可知，而不可为。',
            '善战者之胜也，无智名，无勇功。故其战胜不忒。不忒者，其所措必胜，胜已败者也。',
          ],
        },
      ],
    },
    {
      id: 'book_pd_meditations',
      title: 'Meditations（沉思录）',
      author: 'Marcus Aurelius · 公版经典',
      format: 'txt',
      offsetMs: 30000,
      chapters: [
        {
          id: 'med_ch_0',
          title: 'Book II — On Morning Reflection',
          charCount: 420,
          paragraphs: [
            'Begin the morning by saying to thyself, I shall meet with the busybody, the ungrateful, arrogant, deceitful, envious, unsocial. All these things happen to them by reason of their ignorance of what is good and evil.',
            'Remember how long thou hast been putting off these things, and how often thou hast received an opportunity from the gods, and yet dost not use it. Thou must now at last perceive of what universe thou art a part.',
          ],
        },
        {
          id: 'med_ch_1',
          title: 'Book IV — The Inner Citadel',
          charCount: 460,
          paragraphs: [
            'Men seek retreats for themselves, houses in the country, sea-shores, and mountains; and thou too art wont to desire such things very much. But this is altogether a mark of the most common sort of men, for it is in thy power whenever thou shalt choose to retire into thyself.',
            'For nowhere either with more quiet or more freedom from trouble does a man retire than into his own soul, particularly when he has within him such thoughts that by looking into them he is immediately in perfect tranquillity.',
          ],
        },
        {
          id: 'med_ch_2',
          title: 'Book VIII — On Action and Perception',
          charCount: 380,
          paragraphs: [
            'If thou art pained by any external thing, it is not this thing that disturbs thee, but thy own judgment about it. And it is in thy power to wipe out this judgment now.',
            'The impediment to action advances action. What stands in the way becomes the way.',
          ],
        },
      ],
    },
    {
      id: 'book_pd_walden',
      title: 'Walden（瓦尔登湖）',
      author: 'Henry David Thoreau · 公版经典',
      format: 'txt',
      offsetMs: 20000,
      chapters: [
        {
          id: 'wal_ch_0',
          title: 'Where I Lived, and What I Lived For',
          charCount: 490,
          paragraphs: [
            'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.',
            'Simplicity, simplicity, simplicity! I say, let your affairs be as two or three, and not a hundred or a thousand; instead of a million count half a dozen, and keep your accounts on your thumb-nail.',
          ],
        },
        {
          id: 'wal_ch_1',
          title: 'Reading — Deliberate Study',
          charCount: 470,
          paragraphs: [
            'Books must be read as deliberately and reservedly as they were written. It is not enough even to be able to speak the language of that nation by which they are written, for there is a memorable interval between the spoken and the written language.',
            'How many a man has dated a new era in his life from the reading of a book. The book exists for us perchance which will explain our miracles and reveal new ones.',
          ],
        },
      ],
    },
    {
      id: 'book_pd_of_studies',
      title: 'Of Studies（论读书）',
      author: 'Francis Bacon · 公版经典',
      format: 'txt',
      offsetMs: 10000,
      chapters: [
        {
          id: 'bac_ch_0',
          title: 'Of Studies (1625)',
          charCount: 520,
          paragraphs: [
            'Studies serve for delight, for ornament, and for ability. Their chief use for delight is in privateness and retiring; for ornament, is in discourse; and for ability, is in the judgment and disposition of business.',
            'Read not to contradict and confute; nor to believe and take for granted; nor to find talk and discourse; but to weigh and consider.',
            'Some books are to be tasted, others to be swallowed, and some few to be chewed and digested; that is, some books are to be read only in parts; others to be read, but not curiously; and some few to be read wholly, and with diligence and attention.',
            'Reading maketh a full man; conference a ready man; and writing an exact man.',
          ],
        },
      ],
    },
  ];

  return books.map(({ offsetMs, ...b }) => {
    const totalChars = b.chapters.reduce((acc, ch) => acc + ch.charCount, 0);
    return {
      ...b,
      totalChars,
      lastChapterIndex: 0,
      readChunkIds: [],
      createdAt: now - offsetMs,
      updatedAt: now - offsetMs,
      deletedAt: null,
    };
  });
}
