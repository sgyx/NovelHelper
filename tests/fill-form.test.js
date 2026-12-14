import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { applyValues, buildFilled, editableValues, hasInput, parseFillForm } from '../fill-form.js';
import { batchPrompt } from '../light.js';
import { emptyVolume, replanPrompt } from '../volume.js';
import { withChatExtra } from '../prompt-extras.js';
import { withPlanRules } from '../book-rules.js';

// 和 index.js 的「开卷排纲」模板同一种结构：说明正文里有以【本卷主线或调整】开头的句子，
// 格式样例里有【暂留】，末尾才是作者要填的四栏
const OUTLINE = `【全书总纲】
参考世界书里的总纲，为指定卷制定分章大纲。
【本卷主线或调整】是作者最新的决定，优先于总纲。
严格按下面的格式输出全卷：
【本卷目标】一两句话
【暂留】本卷不处理的前卷事项，没有就写「无」
第1章｜章名
承接｜
必达｜
收章｜

【卷号】

【本卷章数】

【本卷主线或调整】

【上卷结尾或补充资料】`;

const names = form => form.slots.map(slot => slot.name);

describe('parseFillForm', () => {
    test('开卷排纲：只拆末尾四栏，说明正文里同名的句子留在正文', () => {
        const form = parseFillForm(OUTLINE);
        assert.deepEqual(names(form), ['卷号', '本卷章数', '本卷主线或调整', '上卷结尾或补充资料']);
        assert.ok(form.head.includes('【本卷主线或调整】是作者最新的决定'));
        assert.ok(form.head.endsWith('收章｜'));
        assert.ok(form.slots.every(slot => slot.value === ''));
    });

    test('没改就拼回，和原文一样', () => {
        assert.equal(buildFilled(parseFillForm(OUTLINE)), OUTLINE);
    });

    test('填了的值按原格式拼回：卷号、章数写在同一行，多行栏另起一行', () => {
        const form = parseFillForm(OUTLINE);
        const values = { 卷号: '第3卷', 本卷章数: '20', 本卷主线或调整: '主角进京。\n结识女二。', 上卷结尾或补充资料: '' };
        const filled = buildFilled({ ...form, slots: form.slots.map(slot => ({ ...slot, value: values[slot.name] })) });
        assert.ok(filled.endsWith('【卷号】第3卷\n\n【本卷章数】20\n\n【本卷主线或调整】\n主角进京。\n结识女二。\n\n【上卷结尾或补充资料】'));
        // 拼回的文字再拆一次还是同样的值
        const again = parseFillForm(filled);
        assert.equal(again.slots[0].value, '第3卷');
        assert.equal(again.slots[2].value, '主角进京。\n结识女二。');
    });

    test('预填的卷号、【章号】说明、重写说明都认得', () => {
        const text = OUTLINE.replace('【卷号】', '【章号】已写到第40章，本卷从第41章开始编号。\n\n【卷号】第2卷')
            .replace('\n【本卷主线或调整】\n', '\n【重写说明】这是第2卷的重写。\n\n【本卷主线或调整】\n');
        const form = parseFillForm(text);
        assert.deepEqual(names(form), ['卷号', '本卷章数', '重写说明', '本卷主线或调整', '上卷结尾或补充资料']);
        assert.equal(form.slots[0].value, '第2卷');
        assert.equal(form.slots[2].value, '这是第2卷的重写。');
        // 【章号】是给模型的说明，不拆出来，留在正文末尾
        assert.ok(form.head.endsWith('本卷从第41章开始编号。'));
        assert.equal(buildFilled(form), text);
    });

    test('附加要求、本书设置插在栏目前面，不会被当成栏目', () => {
        const text = withChatExtra(withPlanRules(OUTLINE, { plan: '每章 3000 字' }), '前三章节奏快');
        const form = parseFillForm(text);
        assert.deepEqual(names(form), ['卷号', '本卷章数', '本卷主线或调整', '上卷结尾或补充资料']);
        assert.ok(form.head.includes('【作者的附加要求】前三章节奏快'));
        assert.ok(form.head.includes('每章 3000 字'));
        assert.equal(buildFilled(form), text);
    });

    test('重排：只有【调整】一栏，前面的原目标、摘要留在正文', () => {
        const volume = { ...emptyVolume(), volume: 2, goal: '进京', cards: [{ number: 1, title: '出发', must: '离家' }] };
        const text = replanPrompt(volume, 2);
        const form = parseFillForm(text);
        assert.deepEqual(names(form), ['调整']);
        assert.ok(form.head.includes('【已定稿章节摘要】'));
        const filled = buildFilled({ ...form, slots: [{ ...form.slots[0], value: '女二提前登场' }] });
        assert.ok(filled.endsWith('【调整】\n女二提前登场'));
    });

    test('排一批：只有【接下来想看什么】一栏', () => {
        const text = batchPrompt({ from: 5, looks: { wants: [{ text: '比武', done: false }], used: '' }, words: 3000 });
        const form = parseFillForm(text);
        assert.deepEqual(names(form), ['接下来想看什么']);
        assert.ok(form.head.includes('【每章字数】约 3000 字'));
        assert.ok(buildFilled({ ...form, slots: [{ ...form.slots[0], value: '想看擂台' }] }).endsWith('【接下来想看什么】\n想看擂台'));
    });

    test('标题后的括号是提示，不当成已填的值', () => {
        const text = '按章节卡写第3章，之后只输出正文。\n\n【本章补充或调整】（可选；和章节卡冲突时以这里为准）\n';
        const form = parseFillForm(text);
        assert.equal(form.slots[0].hint, '（可选；和章节卡冲突时以这里为准）');
        assert.equal(form.slots[0].value, '');
        assert.ok(buildFilled({ ...form, slots: [{ ...form.slots[0], value: '多写对白' }] })
            .endsWith('【本章补充或调整】（可选；和章节卡冲突时以这里为准）\n多写对白'));
    });

    test('空白章节卡：每项拆成一个输入框，拼回还是「名｜值」', () => {
        const text = '按下面的章节卡写正文，之后只输出正文。\n\n【章节卡】\n章号｜\n承接｜\n必达｜\n重场｜\n字数｜\n收章｜';
        const form = parseFillForm(text);
        assert.deepEqual(form.slots[0].fields.map(field => field.name), ['章号', '承接', '必达', '重场', '字数', '收章']);
        assert.equal(buildFilled(form), text);
        const fields = form.slots[0].fields.map(field => ({ ...field, value: field.name === '章号' ? '第1章 出发' : '' }));
        assert.ok(buildFilled({ ...form, slots: [{ ...form.slots[0], fields }] }).includes('【章节卡】\n章号｜第1章 出发\n承接｜'));
    });

    test('章节卡里有一行不是「名｜值」就整栏当普通文本框', () => {
        const form = parseFillForm('写正文。\n\n【章节卡】\n章号｜第1章\n随便写的一段');
        assert.equal(form.slots[0].fields, null);
        assert.equal(form.slots[0].value, '章号｜第1章\n随便写的一段');
    });

    test('没有可填的栏目返回 null（照旧整条插入）', () => {
        assert.equal(parseFillForm('按审稿意见修改本章，之后只输出正文。'), null);
        assert.equal(parseFillForm('说明\n\n【已用的花样】\n（还没有）'), null);
        assert.equal(parseFillForm(''), null);
    });
});

describe('取消后带回填过的内容', () => {
    test('同名栏带回，空的不盖掉预填，只读说明不动', () => {
        const form = parseFillForm(OUTLINE.replace('【卷号】', '【卷号】第2卷'));
        const restored = applyValues(form, { 卷号: '', 本卷主线或调整: '进京', 重写说明: 'x' });
        assert.equal(restored.slots[0].value, '第2卷');
        assert.equal(restored.slots[2].value, '进京');
    });

    test('章节卡的项对不上就不带', () => {
        const form = parseFillForm('写。\n\n【章节卡】\n章号｜\n承接｜');
        assert.equal(applyValues(form, { 章节卡: [{ name: '章号', value: '1' }] }).slots[0].fields[0].value, '');
        assert.equal(applyValues(form, { 章节卡: [{ name: '章号', value: '1' }, { name: '承接', value: '接上' }] }).slots[0].fields[1].value, '接上');
    });

    test('editableValues 跳过只读说明；hasInput 判断有没有填过', () => {
        const form = parseFillForm('说明\n\n【卷号】\n\n【重写说明】重写\n\n【本卷主线或调整】');
        const values = editableValues(form);
        assert.deepEqual(Object.keys(values), ['卷号', '本卷主线或调整']);
        assert.equal(hasInput(values), false);
        assert.equal(hasInput({ ...values, 卷号: '第1卷' }), true);
        assert.equal(hasInput({ 章节卡: [{ name: '章号', value: ' ' }] }), false);
    });
});
