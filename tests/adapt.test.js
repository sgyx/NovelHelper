// adapt.js（改写原作）：底稿拼法、压缩分组、建书时的 keep
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    ADAPT_BLANKS, ADAPT_BUILD_NOTE, adaptCompressRequest, adaptGroups, adaptMessage, archiveForDraft, assembleAdaptDraft, parseAdaptKeep,
} from '../adapt.js';
import { splitDraft } from '../draft.js';
import { firstBlank } from '../plan-prompts.js';

const ARCHIVE = [
    '一、故事至今梗概：林风入门、下山、成亲。',
    '二、人物表：',
    '林风：主角，剑修。',
    '苏晚：女主，林风之妻。',
    '三、世界观与设定：九州，宗门林立。',
    '四、未回收的伏笔与未解决的冲突：玉佩来历。',
    '五、文风要点：第三人称，短句。',
].join('\n');

describe('archiveForDraft', () => {
    test('只留人物表、世界观、文风三栏', () => {
        const text = archiveForDraft(ARCHIVE);
        assert.match(text, /人物表/);
        assert.match(text, /苏晚/);
        assert.match(text, /世界观/);
        assert.match(text, /文风/);
        assert.doesNotMatch(text, /梗概/);
        assert.doesNotMatch(text, /伏笔/);
    });

    test('带 Markdown 装饰的栏目标题也认', () => {
        const text = archiveForDraft('## 一、梗概\nA\n## **二、人物表**\nB\n### 四、伏笔\nC');
        assert.equal(text, '## **二、人物表**\nB');
    });

    test('认不出栏目时整份放进去', () => {
        assert.equal(archiveForDraft('林风是主角。\n苏晚是女主。'), '林风是主角。\n苏晚是女主。');
    });
});

describe('assembleAdaptDraft', () => {
    const parts = [
        { range: '第1章 入门 ～ 第20章 下山', outline: '林风入门。' },
        { range: '第21章 成亲 ～ 第40章 别离', outline: '林风与苏晚成亲。' },
    ];

    test('按 Markdown 一级标题分节，导入大纲能切开', () => {
        const draft = assembleAdaptDraft({ title: '剑心', parts, archive: ARCHIVE });
        const { mode, sections } = splitDraft(draft);
        assert.equal(mode, 'markdown');
        assert.equal(sections.length, 3);
        assert.match(sections[0].text, /《剑心》原作人物与世界观/);
        assert.match(sections[1].text, /^# 原作 第1章 入门 ～ 第20章 下山/);
        assert.match(sections[2].text, /成亲/);
    });

    test('人物表前写明只写初登场的状态', () => {
        const draft = assembleAdaptDraft({ title: '剑心', parts, archive: ARCHIVE });
        assert.match(draft, /初登场/);
    });
});

describe('adaptGroups', () => {
    const part = (i, chars) => ({ range: `第${i * 10 + 1}章 ～ 第${i * 10 + 10}章`, outline: '字'.repeat(chars) });

    test('不超过上限不压缩', () => {
        assert.equal(adaptGroups([part(0, 1000), part(1, 1000)], { max: 5000 }), null);
    });

    test('超了按顺序分组，每组压到所占的那一份', () => {
        const parts = [part(0, 6000), part(1, 6000), part(2, 6000), part(3, 6000)];
        const groups = adaptGroups(parts, { max: 12000, groupChars: 12000 });
        assert.equal(groups.length, 2);
        assert.deepEqual(groups.map(g => g.parts.length), [2, 2]);
        assert.equal(groups[0].target, 6000);
        assert.equal(groups[0].range, '第1章 ～ 第20章');
        assert.equal(groups[1].range, '第21章 ～ 第40章');
    });

    test('单段就超过一组的大小也自成一组，不丢段', () => {
        const parts = [part(0, 30000), part(1, 100)];
        const groups = adaptGroups(parts, { max: 10000, groupChars: 20000 });
        assert.equal(groups.flatMap(g => g.parts).length, 2);
        assert.equal(groups[0].parts.length, 1);
    });

    test('压缩请求带上每段的范围', () => {
        const [group] = adaptGroups([part(0, 6000), part(1, 6000)], { max: 1000, groupChars: 20000 });
        const request = adaptCompressRequest('剑心', group);
        assert.match(request, /《剑心》/);
        assert.match(request, /＝ 第1章 ～ 第10章 ＝/);
        assert.match(request, /＝ 第11章 ～ 第20章 ＝/);
    });
});

describe('parseAdaptKeep', () => {
    test('从中间改：章号和前情提要都在', () => {
        const keep = parseAdaptKeep({ through: '第300章 进京', chapter: '300', recap: '前情', state: '状态' });
        assert.deepEqual(keep, { through: '第300章 进京', chapter: 300, recap: '前情', state: '状态' });
    });

    test('从头改写、章号不对、内容全空都当作没有', () => {
        assert.equal(parseAdaptKeep(null), null);
        assert.equal(parseAdaptKeep({ chapter: 0, recap: 'x' }), null);
        assert.equal(parseAdaptKeep({ chapter: 'abc', recap: 'x' }), null);
        assert.equal(parseAdaptKeep({ chapter: 12, recap: ' ', state: '' }), null);
    });

    test('没写 through 时用章号兜底', () => {
        assert.equal(parseAdaptKeep({ chapter: 12, state: 's' }).through, '第12章');
    });

    test('建书说明里要求返回 keep 字段', () => {
        assert.match(ADAPT_BUILD_NOTE, /"keep"/);
    });
});

describe('adaptMessage', () => {
    test('光标落在【想怎么改】下面', () => {
        const message = adaptMessage('剑心');
        assert.match(message, /《剑心》/);
        assert.ok(message.includes(ADAPT_BLANKS));
        const at = firstBlank(message);
        assert.ok(at !== null);
        assert.equal(message.slice(at - '【想怎么改】\n'.length, at), '【想怎么改】\n');
    });
});

describe('改写的底稿在别处怎么认', () => {
    const draft = { title: '剑心', text: '# 原作 第1章～第20章\nA\n# 原作 第21章～第40章\nB', adapt: { title: '剑心' } };

    test('规划提示词用改写那一套；普通导入大纲照旧；保留了前面一段的建书后按续写讨论', async () => {
        const { promptSetFor, PLAN_PROMPT_SETS } = await import('../plan-prompts.js');
        assert.equal(promptSetFor({ cards: [], draft }), 'adapt');
        assert.equal(promptSetFor({ cards: [], draft: { title: 'x', text: 'y' } }), 'draft');
        assert.equal(promptSetFor({ cards: [], role: 'discussion', draft, continuation: { kind: 'adapt', lastChapter: 300 } }), 'extend');
        // 从头改写的书建好后（没有 continuation）：和普通导入大纲一样，不再给建书之前那套
        assert.equal(promptSetFor({ cards: [], role: 'discussion', draft }), 'draft');
        const items = PLAN_PROMPT_SETS.adapt.items;
        assert.deepEqual(items.map(item => item.key), ['adaptRetell', 'adaptIdea', 'adaptTriage', 'adaptVolumes', 'adaptCheck']);
        // 从头改还是保留前面一段：在讨论里问，不做成选项
        assert.match(items[1].text, /保留原作前面一段/);
        // 分卷标题格式要和建书时切卷认的一致；保留了前面一段的从第一卷编
        assert.match(items[3].text, /「## 第N卷：卷名」/);
        assert.match(items[3].text, /从「第一卷」编起/);
        assert.ok(firstBlank(items[1].text) !== null);
    });

    test('讨论注入写明这是原作的大纲、要改写，不说「以底稿为准」', async () => {
        const { draftInjection } = await import('../draft.js');
        const text = draftInjection(draft);
        assert.ok(text.startsWith('【原作大纲】'));
        assert.match(text, /《剑心》/);
        assert.doesNotMatch(text, /作者导入的大纲底稿/);
        assert.ok(draftInjection({ title: 'x', text: 'y' }).startsWith('【作者导入的大纲底稿】'));
    });

    test('新建世界书的中间结果留着 keep，坏的丢掉', async () => {
        const { readNewBook } = await import('../newbook-state.js');
        const specs = [{ title: '核心设定', content: 'x', keys: [] }];
        const keep = { through: '第300章 进京', chapter: 300, recap: 'r', state: 's' };
        assert.deepEqual(readNewBook({ build: { source: 'a', specs, keep } }).build.keep, keep);
        assert.equal(readNewBook({ build: { source: 'a', specs, keep: { chapter: '300' } } }).build.keep, null);
        assert.equal(readNewBook({ build: { source: 'a', specs } }).build.keep, null);
    });
});
