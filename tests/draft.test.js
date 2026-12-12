import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DRAFT_BUILD_INSTRUCTIONS, DRAFT_REVISE_INSTRUCTIONS, assembleOutline, draftForModel, draftInjection, joinDraft, mergeDraft, parseDraftMap, readJson, readRevision,
    reviseRange, revisionStatus, revisionSummary, secretsBlock, splitDraft, DRAFT_REVISE_AGAIN_NOTE,
} from '../draft.js';
import { splitOutline } from '../outline-patch.js';
import { promptSetFor, PLAN_PROMPT_SETS, firstBlank } from '../plan-prompts.js';
import { draftVolumeCheck } from '../draft.js';

const sample = [
    '# 栖迟 大纲',
    '> 本文件是设定与大纲。',
    '',
    '## 一、写作规范',
    '- 纯爱，HE',
    '- 不写总结性感悟句',
    '',
    '## 二、人物',
    '### 沈知微',
    '安静、倔强。',
    '',
    '## 三、分卷大纲',
    '### 第一卷：同学',
    '从互相看不顺眼到说得上话。',
    '',
    '### 第二卷：最好的三年',
    '只差一层窗户纸。',
    '',
    '## 四、给写作AI的使用建议',
    '先按卷生成细纲。',
].join('\n');

describe('splitDraft', () => {
    test('按 Markdown 标题分节，拼回去和原文一字不差', () => {
        const { mode, sections } = splitDraft(sample);
        assert.equal(mode, 'markdown');
        assert.deepEqual(sections.map(section => section.title), ['栖迟 大纲', '一、写作规范', '二、人物', '沈知微', '三、分卷大纲', '第一卷：同学', '第二卷：最好的三年', '四、给写作AI的使用建议']);
        assert.equal(joinDraft(sections), sample);
        assert.deepEqual(sections.map(section => section.id), [1, 2, 3, 4, 5, 6, 7, 8]);
    });

    test('没有 Markdown 标题时按「第一卷」「一、」这类标题分', () => {
        const { mode, sections } = splitDraft('一、设定\n现代都市\n\n第一卷 同学\n小学六年\n\n第二卷 初中\n三年');
        assert.equal(mode, 'plain');
        assert.deepEqual(sections.map(section => section.title), ['一、设定', '第一卷 同学', '第二卷 初中']);
    });

    test('句子不当标题：「一、」开头但很长的行不切', () => {
        const long = `一、${'很长的一句话'.repeat(12)}`;
        assert.equal(splitDraft(`${long}\n内容\n${long}\n内容`).mode, 'chunk');
    });

    test('什么标题都没有时按段落凑，只在空行处断', () => {
        const paragraph = '这是一段话。'.repeat(150);
        const { mode, sections } = splitDraft(`${paragraph}\n\n${paragraph}\n\n短的`);
        assert.equal(mode, 'chunk');
        assert.equal(sections.length, 2);
        assert.equal(joinDraft(sections), `${paragraph}\n\n${paragraph}\n\n短的`);
    });

    test('CRLF 统一成 LF', () => {
        assert.equal(joinDraft(splitDraft('# 甲\r\n内容\r\n# 乙\r\n内容').sections), '# 甲\n内容\n# 乙\n内容');
    });

    test('发给模型的版本带节号', () => {
        const { sections } = splitDraft(sample);
        assert.match(draftForModel(sections), /^〔节1〕\n# 栖迟 大纲[\s\S]*\n\n〔节6〕\n### 第一卷：同学/);
    });
});

describe('mergeDraft', () => {
    const { sections } = splitDraft(sample);

    test('只替换改了的节，其余逐字保留；模型带的节号标记去掉', () => {
        const merged = mergeDraft(sections, { changes: [{ id: 6, content: '〔节6〕\n### 第一卷：同学\n从互相看不顺眼到说得上话。王浩加入。' }] });
        const text = joinDraft(merged.sections);
        assert.deepEqual(merged.changed, [6]);
        assert.match(text, /### 第一卷：同学\n从互相看不顺眼到说得上话。王浩加入。\n\n### 第二卷：最好的三年/);
        assert.equal(text.replace('王浩加入。', ''), sample.replace('说得上话。\n\n### 第二卷', '说得上话。\n\n### 第二卷'));
        assert.doesNotMatch(text, /〔节/);
    });

    test('新增、删除、对不上的节号', () => {
        const merged = mergeDraft(sections, {
            added: [{ after: 7, content: '### 第三卷：十年\n断联。' }, { after: 0, content: '# 前言' }, { after: 99, content: 'x' }],
            removed: [8, 42],
            changes: [{ id: 99, content: 'x' }],
        });
        const text = joinDraft(merged.sections);
        assert.equal(merged.added, 2);
        assert.deepEqual(merged.removed, [8]);
        assert.equal(merged.ignored.length, 2);
        assert.ok(text.startsWith('# 前言\n'));
        assert.match(text, /只差一层窗户纸。\n\n### 第三卷：十年\n断联。\n$/);
        assert.doesNotMatch(text, /使用建议/);
        assert.deepEqual(merged.sections.map(section => section.id), merged.sections.map((_, index) => index + 1));
    });

    test('改完明显变短的节标出来', () => {
        const merged = mergeDraft(sections, { changes: [{ id: 2, content: '## 一、写作规范' }] });
        assert.deepEqual(merged.shrunk, [2]);
    });

    test('什么都没改时原样返回', () => {
        const merged = mergeDraft(sections, {});
        assert.equal(joinDraft(merged.sections), sample);
        assert.deepEqual(merged.changed, []);
    });
});

describe('归位与拼总纲', () => {
    const { sections } = splitDraft(sample);
    const map = parseDraftMap([
        { id: 1, to: ['skip'] },
        { id: 2, to: ['settings'], note: '写作规范' },
        { id: 3, to: 'outline' },
        { id: 4, to: ['lore'] },
        { id: 5, to: ['outline'] },
        { id: 6, to: ['outline', 'threads'] },
        { id: 7, to: ['outline', 'skip'] },
        { id: 8, to: ['nowhere'] },
        { id: 99, to: ['outline'] },
    ], sections);

    test('认不出的去处丢掉；skip 和别的去处一起出现时以别的为准；对不上的节号忽略', () => {
        assert.deepEqual(map.get(3).to, ['outline']);
        assert.deepEqual(map.get(7).to, ['outline']);
        assert.equal(map.has(8), false);
        assert.equal(map.has(99), false);
        assert.equal(map.get(2).note, '写作规范');
    });

    test('总纲用原文拼：outline 的节加上没归位的节；卷后面的附录挪到第一卷之前', () => {
        const outline = assembleOutline(sections, map);
        assert.equal(outline, [
            '## 二、人物', '## 三、分卷大纲', '## 四、给写作AI的使用建议\n先按卷生成细纲。',
            '### 第一卷：同学\n从互相看不顺眼到说得上话。', '### 第二卷：最好的三年\n只差一层窗户纸。',
        ].join('\n\n'));
        // 拼出来的总纲收卷、规划时还能按卷切开，最后一卷不再带着附录
        const split = splitOutline(outline);
        assert.deepEqual(split.sections.map(section => section.number), [1, 2]);
        assert.doesNotMatch(split.sections.at(-1).lines.join('\n'), /使用建议/);
        assert.match(split.head.join('\n'), /使用建议/);
    });

    test('卷后面没有附录时保持原文的排版', () => {
        const only = splitDraft('# 书\n设定\n\n## 第一卷：甲\n一\n\n## 第二卷：乙\n二').sections;
        assert.equal(assembleOutline(only, new Map()), '# 书\n设定\n\n## 第一卷：甲\n一\n\n## 第二卷：乙\n二');
    });

    const volumesOf = outline => splitOutline(outline).sections.map(section => [section.number, section.lines.join('\n')]);

    test('附录夹在两卷中间也挪到开头，它下面的小节一起挪', () => {
        const text = [
            '# 书', '设定', '', '## 五、分卷', '### 第一卷：甲', '一', '',
            '## 六、配角支线', '### 支线一：唐棠', '斗嘴', '#### 第一阶段', '室友', '',
            '### 第二卷：乙', '二',
        ].join('\n');
        const { sections: all } = splitDraft(text);
        const outline = assembleOutline(all, new Map());
        const [[, first], [, second]] = volumesOf(outline);
        assert.doesNotMatch(first, /配角支线|唐棠|第一阶段/);
        assert.match(second, /^### 第二卷：乙\n二$/);
        assert.match(splitOutline(outline).head.join('\n'), /## 六、配角支线[\s\S]*### 支线一：唐棠[\s\S]*#### 第一阶段/);
    });

    test('比卷标题低一级的小节是这一卷自己的，留在原处（最后一卷也一样）', () => {
        const text = ['### 第一卷：甲', '一', '#### 一二年级', '同桌', '', '### 第二卷：乙', '二', '#### 尾声', '收尾', '', '## 七、篇幅比例', '各卷比例'].join('\n');
        const { sections: all } = splitDraft(text);
        const outline = assembleOutline(all, new Map());
        const [[, first], [, second]] = volumesOf(outline);
        assert.match(first, /#### 一二年级/);
        assert.match(second, /#### 尾声\n收尾$/);
        assert.match(splitOutline(outline).head.join('\n'), /七、篇幅比例/);
    });

    test('纯文本大纲：「一、」比「第N卷」高一级，「【】」比它低一级', () => {
        const text = ['一、设定', '现代都市', '', '第一卷 同学', '小学', '【本卷看点】', '班费', '', '二、配角', '唐棠', '', '第二卷 初中', '三年'].join('\n');
        const { mode, sections: all } = splitDraft(text);
        assert.equal(mode, 'plain');
        const outline = assembleOutline(all, new Map());
        const [[, first]] = volumesOf(outline);
        assert.match(first, /【本卷看点】/);
        assert.doesNotMatch(first, /二、配角/);
        assert.match(splitOutline(outline).head.join('\n'), /二、配角\n唐棠/);
    });

    test('附录本来就在第一卷之前的不动', () => {
        const text = ['## 一、人物', '唐棠', '', '## 二、分卷', '### 第一卷：甲', '一', '', '### 第二卷：乙', '二'].join('\n');
        assert.equal(assembleOutline(splitDraft(text).sections, new Map()), text);
    });

    test('信息差标注插在第一个卷标题之前，不会被当成最后一卷的内容', () => {
        const outline = assembleOutline(sections, map, [{ text: '纸条的真相', kind: '角色未知', reveal: '第六卷' }, { text: '' }]);
        assert.match(outline, /【信息差标注】[^\n]*\n- 纸条的真相｜角色未知｜第六卷揭开\n\n### 第一卷：同学/);
        assert.match(splitOutline(outline).head.join('\n'), /信息差标注/);
    });

    test('信息差的种类认不出时按「角色未知」', () => {
        assert.match(secretsBlock([{ text: '甲', kind: '读者也不知道' }, { text: '乙', kind: '?' }]), /甲｜读者未知\n- 乙｜角色未知/);
        assert.equal(secretsBlock([]), '');
    });

    test('提示词说明总纲用原文、不要复述，并复用新建世界书的规则', () => {
        assert.match(DRAFT_BUILD_INSTRUCTIONS, /不用、也不要复述原文/);
        assert.match(DRAFT_BUILD_INSTRUCTIONS, /settings 是本书设置/);
        assert.match(DRAFT_BUILD_INSTRUCTIONS, /那些内容在总纲原文里已经有了/);
        assert.doesNotMatch(DRAFT_BUILD_INSTRUCTIONS, /写进 outline 对应的卷/);
    });
});

describe('讨论时', () => {
    test('底稿注入带书名，没有底稿时为空', () => {
        assert.match(draftInjection({ title: '栖迟', text: sample }), /^【作者导入的大纲底稿】[^\n]*《栖迟》[^\n]*\n# 栖迟 大纲/);
        assert.equal(draftInjection(null), '');
    });

    test('导入了底稿的对话用「导入大纲」这套规划提示词，光标停在【要改的地方】下面', () => {
        assert.equal(promptSetFor({ volume: null, cards: [], draft: { text: 'x' } }), 'draft');
        assert.equal(promptSetFor({ volume: 1, cards: [], draft: { text: 'x' } }), null);
        const edit = PLAN_PROMPT_SETS.draft.items.find(item => item.key === 'draftEdit').text;
        assert.equal(edit.slice(firstBlank(edit)), '');
    });

    test('分卷提示词：落在底稿已有节点上、引用不照抄、卷标题能被总纲切分认出', () => {
        const keys = PLAN_PROMPT_SETS.draft.items.map(item => item.key);
        assert.deepEqual(keys, ['draftReview', 'draftVolumes', 'draftSpice', 'draftEdit', 'draftFill']);
        const text = PLAN_PROMPT_SETS.draft.items.find(item => item.key === 'draftVolumes').text;
        assert.match(text, /「## 第N卷：卷名」/);
        assert.match(text, /范围｜/);
        assert.match(text, /不漏不重/);
        assert.match(text, /引用底稿而不照抄/);
        assert.equal(text.slice(firstBlank(text)), '\n【必须保留】\n\n【不想要】');
        // 按提示词写出来的分卷放在底稿最后，总纲能按卷切开，前面的设定节都留在开头
        const outline = ['## 一、作品概述', '穿越到 1928 年。', '## 十二、完整时间线', '### 1928 年', '入伍。', '### 1933 年', '上台。',
            '## 第1卷：入局', '范围｜时间线 1928–1932 年', '目标｜站稳脚跟', '## 第2卷：上升', '范围｜时间线 1933–1936 年'].join('\n');
        const split = splitOutline(outline);
        assert.deepEqual(split.sections.map(section => section.number), [1, 2]);
        assert.ok(split.head.join('\n').includes('### 1933 年'));
    });

    test('加料提示词：先给加法再整卷写出，原句保留', () => {
        const text = PLAN_PROMPT_SETS.draft.items.find(item => item.key === 'draftSpice').text;
        assert.match(text, /2～3 种加法/);
        assert.match(text, /等我选定以后/);
        assert.match(text, /原句逐字保留/);
        assert.match(text, /没涉及的卷不要输出/);
        assert.ok(firstBlank(text) !== null);
    });

    test('导入时检查分卷：认得出 / 写法不对 / 没分卷', () => {
        const ok = draftVolumeCheck('# 书\n## 设定\n略\n## 第1卷：入局\n目标｜x\n## 第2卷：上升\n目标｜y');
        assert.deepEqual(ok.volumes, [1, 2]);
        assert.equal(ok.tone, '');
        assert.match(ok.note, /第 1～2 卷/);
        const other = draftVolumeCheck('## 设定\n略\n## 卷一 入局\n目标\n## 卷二 上升');
        assert.equal(other.tone, 'warn');
        assert.match(other.note, /「## 卷一 入局」/);
        assert.match(draftVolumeCheck('## 第一部 风起\n略').note, /认不出/);
        assert.match(draftVolumeCheck('## 第十一部分 被改变的事件\n略').note, /没有分卷大纲/);
        const none = draftVolumeCheck('## 一、作品概述\n穿越。\n## 十二、完整时间线\n### 1928 年\n入伍。');
        assert.equal(none.tone, 'warn');
        assert.match(none.note, /「分卷」/);
        // 正文里顺口提到「第三卷」的长句不算卷标题，也不误报写法不对
        assert.match(draftVolumeCheck('## 设定\n这一段写到第三卷时主角会回来，届时再说明全部的来龙去脉和代价。').note, /没有分卷大纲/);
    });

    test('落修改的指令：分卷放在最后一节后面', () => {
        assert.match(DRAFT_REVISE_INSTRUCTIONS, /分卷大纲.*一律放在底稿最后一节后面/);
    });

    test('readJson 跳过前后的话', () => {
        assert.deepEqual(readJson('好的：\n```json\n{"map":[]}\n```'), { map: [] });
        assert.throws(() => readJson('[1,2]'));
    });
});

describe('第一步结果存进底稿', () => {
    test('没存过、存的是空的都当没有', () => {
        assert.equal(readRevision({ text: '原稿' }), null);
        assert.equal(readRevision({ text: '原稿', revised: { text: '  ' } }), null);
        assert.equal(readRevision(null), null);
    });

    test('缺字段的按默认补齐，before 缺了用原稿', () => {
        const revision = readRevision({ text: '原稿', revised: { text: '改后', open: ['分歧', '', null], count: '3' } });
        assert.deepEqual(revision, { text: '改后', before: '原稿', open: ['分歧'], notes: '', tone: '', count: 3, through: null, at: 0, edited: false });
    });

    test('讨论时带落过修改的版本，并说明前面的修改已经落上去了', () => {
        const plain = draftInjection({ title: '书', text: '原稿内容' });
        assert.match(plain, /原稿内容$/);
        assert.doesNotMatch(plain, /已经把作者确认过的修改落上去了/);
        const revised = draftInjection({ title: '书', text: '原稿内容', revised: { text: '## 第1卷：入局\n改后内容', through: 5 } });
        assert.match(revised, /已经把作者确认过的修改落上去了/);
        assert.match(revised, /改后内容$/);
        assert.doesNotMatch(revised, /原稿内容/);
    });

    test('再落修改：through 之前的讨论只作参考，没落过就整段', () => {
        assert.deepEqual(reviseRange(null, 10), { from: 0, earlier: false });
        assert.deepEqual(reviseRange(readRevision({ text: '原', revised: { text: '改', count: 3 } }), 10), { from: 0, earlier: false });
        assert.deepEqual(reviseRange(readRevision({ text: '原', revised: { text: '改', through: 6 } }), 10), { from: 6, earlier: true });
        // 落修改之后删过消息：起点不超过现在的对话长度
        assert.deepEqual(reviseRange(readRevision({ text: '原', revised: { text: '改', through: 12 } }), 8), { from: 8, earlier: true });
        assert.equal(readRevision({ text: '原', revised: { text: '改', through: '6' } }).through, null);
        assert.match(DRAFT_REVISE_AGAIN_NOTE, /不要按它再改一遍、再加一遍/);
    });

    test('合并结果的说明', () => {
        const base = { changed: [2, 5], added: 1, removed: [], ignored: [], shrunk: [] };
        assert.deepEqual(revisionSummary(base, 0), { notes: '改了第 2、5 节；新增 1 处；其余逐字保留。', tone: '', touched: true });
        const warn = revisionSummary({ ...base, shrunk: [5] }, 2);
        assert.equal(warn.tone, 'warn');
        assert.match(warn.notes, /第 5 节改完比原来短了四成以上/);
        assert.match(warn.notes, /没定论的事项单独列在上面/);
        const none = revisionSummary({ changed: [], added: 0, removed: [], ignored: [], shrunk: [] });
        assert.equal(none.touched, false);
        assert.match(none.notes, /底稿原样保留/);
    });

    test('重开弹窗时的说明：讨论之后有新消息要提醒再落一次', () => {
        const revision = readRevision({ text: '原稿', revised: { text: '改后', notes: '改了第 2 节；其余逐字保留。', count: 6 } });
        assert.equal(revisionStatus(revision, 6), '已用上次落好的修改：改了第 2 节；其余逐字保留。');
        assert.match(revisionStatus(revision, 9), /又多了 3 条消息/);
        const edited = readRevision({ text: '原稿', revised: { text: '手改', edited: true } });
        assert.match(revisionStatus(edited, 4), /^还没把讨论里的修改落到底稿上；大纲框里手改过的内容也已保存；讨论里定了要改的话/);
        assert.equal(revisionStatus(null, 3), '');
    });
});
