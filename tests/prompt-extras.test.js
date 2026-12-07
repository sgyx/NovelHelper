// 提示词附加要求：只追加、不改默认内容；聊天指令里插在作者要填的栏目之前。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROMPT_ITEMS, getPromptExtra, savePromptExtra, withChatExtra, withSystemExtra } from '../prompt-extras.js';

function fakeContext(extras) {
    let saved = 0;
    return {
        extensionSettings: { novelWritingWorkflow: { promptExtras: extras } },
        saveSettingsDebounced: () => { saved++; },
        get saved() { return saved; },
    };
}

test('每条提示词的 id 唯一，都有说明', () => {
    const ids = PROMPT_ITEMS.map(item => item.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const item of PROMPT_ITEMS) assert.ok(item.label && item.where, item.id);
});

test('没写附加要求时原样返回', () => {
    assert.equal(withSystemExtra('系统说明', ''), '系统说明');
    assert.equal(withChatExtra('指令\n\n【卷号】', ''), '指令\n\n【卷号】');
});

test('后台任务的附加要求接在系统说明后面，并强调格式不变', () => {
    const text = withSystemExtra('只输出 JSON。', '多记伏笔。');
    assert.ok(text.startsWith('只输出 JSON。\n\n【作者的附加要求】'));
    assert.match(text, /输出格式仍严格按上面的要求/);
    assert.ok(text.endsWith('\n多记伏笔。'));
});

test('聊天指令的附加要求插在第一个填写栏目之前', () => {
    const instruction = '按章节卡写第3章。第一行写章号与章名作为标题，之后只输出正文。\n\n【本章补充或调整】（可选）\n';
    const text = withChatExtra(instruction, '对白多用短句。');
    assert.equal(text, '按章节卡写第3章。第一行写章号与章名作为标题，之后只输出正文。\n\n【作者的附加要求】对白多用短句。\n\n【本章补充或调整】（可选）\n');
    // 格式块里单换行的【本卷目标】不是填写栏，不能插在那里
    const outline = '严格按格式：\n【本卷目标】一两句话\n收章｜\n\n【卷号】\n\n【本卷主线或调整】';
    assert.ok(withChatExtra(outline, '前三章节奏要快。').includes('收章｜\n\n【作者的附加要求】前三章节奏要快。\n\n【卷号】'));
    assert.equal(withChatExtra('没有栏目的指令', '补一句'), '没有栏目的指令\n\n【作者的附加要求】补一句');
});

test('读写附加要求：去掉首尾空白，清空就删掉这一项', () => {
    const context = fakeContext({ review: '  看文风  ', bad: 3 });
    assert.equal(getPromptExtra(context, 'review'), '看文风');
    assert.equal(getPromptExtra(context, 'bad'), '');
    assert.equal(getPromptExtra(context, 'lore'), '');
    savePromptExtra(context, 'lore', ' 写清来由 ');
    assert.equal(context.extensionSettings.novelWritingWorkflow.promptExtras.lore, '写清来由');
    savePromptExtra(context, 'review', '   ');
    assert.equal('review' in context.extensionSettings.novelWritingWorkflow.promptExtras, false);
    assert.equal(context.saved, 2);
});

test('旧设置里没有 promptExtras 也能用', () => {
    const context = { extensionSettings: { novelWritingWorkflow: { routes: {} } }, saveSettingsDebounced() {} };
    assert.equal(getPromptExtra(context, 'review'), '');
    savePromptExtra(context, 'review', '看文风');
    assert.equal(getPromptExtra(context, 'review'), '看文风');
});
