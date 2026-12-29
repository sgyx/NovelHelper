import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_KEY } from '../settings.js';
import { EMPTY_REPLY, EMPTY_RETRIES, emptyBodyMessage, runTask, taskPromptText } from '../llm.js';
import { classifyError, looksLikeReview } from '../autopilot-logic.js';
import { isTooLongError } from '../chunking.js';

// 只带 runTask 用得到的那几样；预设条目走 none，免得去读酒馆的预设
function fakeContext(replies) {
    const sent = [];
    return {
        sent,
        extensionSettings: { [SETTINGS_KEY]: { routes: { review: { presetMode: 'none' } } } },
        substituteParams: text => text,
        generateRaw: async options => {
            sent.push(options);
            return replies.shift() ?? '';
        },
        saveSettingsDebounced() {},
    };
}

const task = { system: '审稿', user: '正文', format: '逐条' };

test('回空自动重发一次，第二次有内容就用第二次的', async () => {
    const context = fakeContext(['', '一、问题\n总体判断：小改后定稿']);
    const text = await runTask(context, 'review', task);
    assert.equal(context.sent.length, 2);
    assert.match(text, /小改后定稿/);
});

test('只有空白也算回空', async () => {
    const context = fakeContext(['  \n ', '总体判断：可以定稿']);
    assert.match(await runTask(context, 'review', task), /可以定稿/);
    assert.equal(context.sent.length, 2);
});

test('重发后还是空就报错，不把空串交给下游', async () => {
    const context = fakeContext(['', '']);
    await assert.rejects(runTask(context, 'review', task), error => error.message === EMPTY_REPLY);
    assert.equal(context.sent.length, 1 + EMPTY_RETRIES);
});

test('第一次就有内容时不重发', async () => {
    const context = fakeContext(['总体判断：可以定稿']);
    await runTask(context, 'review', task);
    assert.equal(context.sent.length, 1);
});

test('onRaw 拿到的是有内容的那一次', async () => {
    const context = fakeContext(['', '原文']);
    let raw = null;
    await runTask(context, 'review', { ...task, onRaw: value => { raw = value; } });
    assert.equal(raw, '原文');
});

test('回空的报错在自动写本卷里算可重试', () => {
    assert.equal(classifyError(EMPTY_REPLY).kind, 'retry');
});

test('没有总体判断也没列问题的回复不算审稿意见', () => {
    assert.equal(looksLikeReview('好的'), false);
    assert.equal(looksLikeReview(''), false);
    assert.equal(looksLikeReview('总体判断：可以定稿'), true);
    assert.equal(looksLikeReview('1. 第三段：「他笑了」，人物前文刚哭完，情绪转得太突然，建议补一句过渡'), true);
});

test('指定了连接配置时回空同样重发', async () => {
    const replies = ['', '总体判断：可以定稿'];
    let calls = 0;
    const context = {
        extensionSettings: { [SETTINGS_KEY]: { routes: { review: { presetMode: 'none', profileId: 'p1' } } } },
        substituteParams: text => text,
        saveSettingsDebounced() {},
        ConnectionManagerRequestService: {
            getSupportedProfiles: () => [{ id: 'p1', name: '审稿配置' }],
            constructPrompt: messages => messages,
            sendRequest: async () => { calls++; return { content: replies.shift() }; },
        },
    };
    assert.match(await runTask(context, 'review', task), /可以定稿/);
    assert.equal(calls, 2);
});

test('只剩思考：按截断、思考完没写、被去卡片清空分开报（测试里没有正则引擎，被正则清空的走不到）', async () => {
    const reasons = [
        ['<think>一直在想', 'cut', /思考还没写完.*最大长度 \d+/],
        ['<think>想完了</think>', 'thinking', /调大最大长度没用/],
        ['<div>整段卡片</div>', 'html', /HTML 标签里/],
    ];
    for (const [reply, reason, pattern] of reasons) {
        const context = fakeContext([reply]);
        await assert.rejects(runTask(context, 'review', task), error => pattern.test(error.message) && error.emptyReason === reason, reason);
        assert.equal(context.sent.length, 1, '非空就不重发');
    }
});

test('三种报错在自动写本卷里都算可重试，补档也不当成请求太长', () => {
    for (const reason of ['cut', 'thinking', 'html', 'regex']) {
        const message = emptyBodyMessage(reason, 16384);
        assert.equal(classifyError(message).kind, 'retry', reason);
        assert.equal(classifyError(message).label, '', reason);
        assert.equal(isTooLongError(message), false, reason);
    }
});

test('复制到别的对话用的提示词和后台请求发的是同一份', async () => {
    const context = fakeContext(['第一条意见']);
    context.extensionSettings[SETTINGS_KEY].promptExtras = { review: '多看人物' };
    await runTask(context, 'review', task);
    const sent = context.sent[0].prompt.map(message => message.content).join('\n\n');
    assert.equal(taskPromptText(context, 'review', task), sent);
    assert.match(sent, /多看人物/);
});
