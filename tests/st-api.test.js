// 酒馆内部模块全部加载不到时（Node 里正是这样）st-api.js 也要能加载：
// 这保证了酒馆改名、挪文件时扩展不会整体起不来，只是少几个功能。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../st-api.js';

test('内部模块都加载不到时照样能导入，常量有兜底', () => {
    assert.equal(api.METADATA_KEY, 'world_info');
    assert.equal(api.isSendPress(), false);
    assert.deepEqual(api.selectedWorldInfo(), []);
    api.worldInfoCache.set('书', { entries: {} });
    api.setWIOriginalDataValue({}, 0, 'content', '');
});

test('页面上的世界书名单：优先 getContext().getWorldInfoNames，取不到返回 null 让调用方问服务器', () => {
    const saved = globalThis.SillyTavern;
    try {
        delete globalThis.SillyTavern;
        assert.equal(api.worldNames(), null);
        globalThis.SillyTavern = { getContext: () => ({ getWorldInfoNames: () => ['甲', '乙'] }) };
        assert.deepEqual(api.worldNames(), ['甲', '乙']);
        globalThis.SillyTavern = { getContext: () => ({}) };
        assert.equal(api.worldNames(), null);
    } finally {
        if (saved === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = saved;
    }
});

test('顶替不了的能力，用到时报一句能看懂的错', () => {
    assert.throws(() => api.createWorldInfoEntry('书', { entries: {} }), /当前酒馆版本缺少「新建世界书条目」/);
});

test('删条目在缺原函数时直接删键', async () => {
    const data = { entries: { 1: {}, 2: {} } };
    await api.deleteWorldInfoEntry(data, 1);
    assert.deepEqual(Object.keys(data.entries), ['2']);
});

test('文件名清理的兜底：去掉各系统都不允许的字符', async () => {
    assert.equal(await api.getSanitizedFilename(' 剑:来?/第一部. '), '剑来第一部');
});

test('自检列出缺的能力', () => {
    const problems = api.compatibilityProblems();
    assert.ok(problems.length >= 5);
    assert.ok(problems.some(text => text.includes('新建世界书条目')));
});

test('宿主识别：有 window.__TAURITAVERN__ 才认作 TauriTavern', () => {
    const saved = globalThis.__TAURITAVERN__;
    try {
        delete globalThis.__TAURITAVERN__;
        assert.equal(api.hostName(), '');
        globalThis.__TAURITAVERN__ = { abiVersion: 1, api: {} };
        assert.equal(api.hostName(), 'TauriTavern');
        globalThis.__TAURITAVERN__ = true;
        assert.equal(api.hostName(), '');
    } finally {
        if (saved === undefined) delete globalThis.__TAURITAVERN__;
        else globalThis.__TAURITAVERN__ = saved;
    }
});

test('刚写回的书几秒内能直接取到，过期就不给', () => {
    const data = { entries: { 1: { comment: '甲' } } };
    api.worldInfoCache.set('刚写的书', data);
    assert.equal(api.recentlyWritten('刚写的书'), data);
    assert.equal(api.recentlyWritten('刚写的书', Date.now() + 10000), null);
    assert.equal(api.recentlyWritten('没写过的书'), null);
});

test('只在内存里批量隐藏：设 is_system、越界跳过、可以取消隐藏，不调用保存', () => {
    const chat = [{ mes: 'a' }, { mes: 'b' }, { mes: 'c' }, { mes: 'd' }];
    let saved = 0;
    const context = { chat, saveChat: () => { saved += 1; } };
    api.markMessagesHidden(context, [[0, 1], [3], [9, 12]]);
    assert.deepEqual(chat.map(message => Boolean(message.is_system)), [true, true, false, true]);
    api.markMessagesHidden(context, [[1, 3]], true);
    assert.deepEqual(chat.map(message => Boolean(message.is_system)), [true, false, false, false]);
    assert.equal(saved, 0);
});
