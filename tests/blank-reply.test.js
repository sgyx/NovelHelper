// blank-reply.js：对话回复显示为空时判断原因、给出提示，以及事件接线的过滤条件。
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { blankReplyNotice, blankReplyReason, watchBlankReplies } from '../blank-reply.js';
import { hiddenByDisplayRegex } from '../textfilter.js';

describe('blankReplyReason', () => {
    test('页面上有字就不报', () => {
        assert.equal(blankReplyReason({ shown: '第1章 雨夜', mes: '第1章 雨夜' }), null);
    });

    test('原文有字、页面空：按正则是否藏光分开', () => {
        assert.equal(blankReplyReason({ shown: '  \n', mes: '正文', hiddenByRegex: true }), 'regex');
        assert.equal(blankReplyReason({ shown: '', mes: '<!-- 正文', hiddenByRegex: false }), 'html');
    });

    test('读不到页面时原文有字就不报，免得误报', () => {
        assert.equal(blankReplyReason({ shown: null, mes: '正文' }), null);
    });

    test('原文空、有思考块：按思考来源分开', () => {
        assert.equal(blankReplyReason({ shown: '', mes: '', reasoning: '想了很多', reasoningType: 'parsed' }), 'parsed');
        assert.equal(blankReplyReason({ shown: '', mes: '', reasoning: '想了很多', reasoningType: 'model' }), 'thinking');
        assert.equal(blankReplyReason({ shown: null, mes: '', reasoning: '想了很多' }), 'thinking');
    });

    test('原文和思考都空，或只有流式占位', () => {
        assert.equal(blankReplyReason({ shown: '', mes: '' }), 'empty');
        assert.equal(blankReplyReason({ shown: '...', mes: '...' }), null);
        assert.equal(blankReplyReason({ shown: '', mes: '...' }), 'empty');
        assert.equal(blankReplyReason({ shown: null, mes: '  ' }), 'empty');
    });
});

describe('blankReplyNotice', () => {
    test('每种原因都有提示，且都说是空回复', () => {
        for (const reason of ['regex', 'html', 'parsed', 'thinking', 'empty']) {
            assert.match(blankReplyNotice(reason), /这条回复在对话里是空的/);
        }
        assert.equal(blankReplyNotice('其他'), '');
    });

    test('只在开着「去掉不完整的句子」时才提这个开关', () => {
        assert.doesNotMatch(blankReplyNotice('empty'), /不完整的句子/);
        assert.match(blankReplyNotice('empty', { trimSentences: true }), /不完整的句子/);
    });
});

test('正则引擎没加载时，hiddenByDisplayRegex 一律当没藏', () => {
    assert.equal(hiddenByDisplayRegex({ extensionSettings: {} }, '正文'), false);
});

describe('watchBlankReplies', () => {
    function setup({ chat, metadata = { world_info: '书' }, trimSentences = false } = {}) {
        const handlers = {};
        const eventTypes = { CHARACTER_MESSAGE_RENDERED: 'rendered', GENERATION_STARTED: 'started', GENERATION_STOPPED: 'stopped' };
        const context = {
            chat,
            chatMetadata: metadata,
            powerUserSettings: { trim_sentences: trimSentences },
            getCurrentChatId: () => 'c1',
            eventSource: { on: (type, fn) => { handlers[type] = fn; } },
            eventTypes,
        };
        const notes = [];
        watchBlankReplies(() => context, {
            shouldCheck: ctx => !!ctx.chatMetadata?.world_info,
            hiddenByRegex: () => false,
            notify: message => notes.push(message),
        });
        const emit = (type, ...args) => handlers[eventTypes[type]]?.(...args);
        return { notes, emit, context };
    }

    test('最后一条空回复提示一次，同一条再画一次不重复提示', () => {
        const { notes, emit } = setup({ chat: [{ is_user: true, mes: '写第1章' }, { mes: '', extra: { reasoning: '想', reasoning_type: 'model' } }] });
        emit('CHARACTER_MESSAGE_RENDERED', 1, 'normal');
        emit('CHARACTER_MESSAGE_RENDERED', 1, 'normal');
        assert.equal(notes.length, 1);
        assert.match(notes[0], /只返回了思考/);
    });

    test('作者点了停止、不是最后一条、首条消息、别的对话都不提示', () => {
        const chat = [{ is_user: true, mes: '写' }, { mes: '' }];
        const stopped = setup({ chat });
        stopped.emit('GENERATION_STARTED', 'normal', {}, false);
        stopped.emit('GENERATION_STOPPED');
        stopped.emit('CHARACTER_MESSAGE_RENDERED', 1, 'normal');
        assert.equal(stopped.notes.length, 0);
        stopped.emit('GENERATION_STARTED', 'normal', {}, false);
        stopped.emit('CHARACTER_MESSAGE_RENDERED', 1, 'normal');
        assert.equal(stopped.notes.length, 1);

        const older = setup({ chat: [{ mes: '' }, { mes: '有字' }] });
        older.emit('CHARACTER_MESSAGE_RENDERED', 0, 'normal');
        assert.equal(older.notes.length, 0);

        const greeting = setup({ chat: [{ mes: '' }] });
        greeting.emit('CHARACTER_MESSAGE_RENDERED', 0, 'first_message');
        assert.equal(greeting.notes.length, 0);

        const other = setup({ chat: [{ mes: '' }], metadata: {} });
        other.emit('CHARACTER_MESSAGE_RENDERED', 0, 'normal');
        assert.equal(other.notes.length, 0);
    });

    test('完全空的回复按设置决定提不提「去掉不完整的句子」', () => {
        const { notes, emit } = setup({ chat: [{ mes: '' }], trimSentences: true });
        emit('CHARACTER_MESSAGE_RENDERED', 0, 'swipe');
        assert.match(notes[0], /不完整的句子/);
    });
});
