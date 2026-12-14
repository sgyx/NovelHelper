// 老酒馆（1.15.0 以前）没有 /api/worldinfo/list：列世界书名单要退回 /api/settings/get 的 world_names，
// 否则新建世界书、备份在老酒馆上一律报「HTTP 404」。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { listCharacterChats, needsMetadataFallback, worldRequest } from '../world-state.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const context = { getRequestHeaders: () => ({}) };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('新酒馆：直接用 /list 的结果', async () => {
    const calls = [];
    globalThis.fetch = async url => {
        calls.push(url);
        return json(200, [{ file_id: '甲', name: '甲' }]);
    };
    assert.deepEqual(await worldRequest(context, 'list', {}), [{ file_id: '甲', name: '甲' }]);
    assert.deepEqual(calls, ['/api/worldinfo/list']);
});

test('老酒馆 /list 404：改用设置里的 world_names，形状和 /list 一样', async () => {
    globalThis.fetch = async url => (url === '/api/worldinfo/list'
        ? json(404, null)
        : json(200, { settings: '{}', world_names: ['甲', '乙'] }));
    const list = await worldRequest(context, 'list', {});
    assert.deepEqual(list.map(item => item.file_id), ['甲', '乙']);
});

test('两头都取不到：报列出失败并提示更新酒馆', async () => {
    globalThis.fetch = async () => json(404, null);
    await assert.rejects(worldRequest(context, 'list', {}), /列出世界书失败.*更新/);
});

test('/list 的其他错误不兜底，按原样报', async () => {
    globalThis.fetch = async () => json(500, null);
    await assert.rejects(worldRequest(context, 'list', {}), /列出世界书失败（HTTP 500）/);
});

test('报错写清是哪种操作', async () => {
    globalThis.fetch = async () => json(403, null);
    await assert.rejects(worldRequest(context, 'edit', {}), /世界书保存失败（HTTP 403）/);
    await assert.rejects(worldRequest(context, 'get', {}), /世界书读取失败（HTTP 403）/);
});

// 对话列表：原版酒馆认 metadata: true、直接返回每个对话的 chat_metadata；TauriTavern 不认，
// 返回的列表里没有 chat_metadata，整本备份会静默漏掉全部卷对话 —— 这时要逐个读对话的文件头补上。

const character = { name: '写手', avatar: '写手.png' };

test('原版酒馆：列表带元数据就只发一次请求，结果原样返回', async () => {
    const calls = [];
    const list = [
        { file_name: '剑 第1卷.jsonl', chat_metadata: { world_info: '剑' } },
        { file_name: '空对话.jsonl' },
    ];
    globalThis.fetch = async (url, options) => {
        calls.push([url, JSON.parse(options.body)]);
        return json(200, list);
    };
    assert.deepEqual(await listCharacterChats(context, character, { metadata: true }), list);
    assert.deepEqual(calls, [['/api/characters/chats', { avatar_url: '写手.png', metadata: true }]]);
});

test('TauriTavern：列表没有元数据时逐个读对话文件头补上，空对话保持不带', async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        calls.push([url, body.file_name]);
        if (url === '/api/characters/chats') return json(200, [{ file_name: '剑 第1卷.jsonl' }, { file_name: '空对话.jsonl' }]);
        if (body.file_name === '剑 第1卷') return json(200, [{ chat_metadata: { world_info: '剑' } }, { mes: '正文' }]);
        return json(200, []);
    };
    const progress = [];
    const chats = await listCharacterChats(context, character, { metadata: true, onProgress: text => progress.push(text) });
    assert.deepEqual(chats, [
        { file_name: '剑 第1卷.jsonl', chat_metadata: { world_info: '剑' } },
        { file_name: '空对话.jsonl' },
    ]);
    // 读对话要不带 .jsonl 的名字
    assert.deepEqual(calls.slice(1), [['/api/chats/get', '剑 第1卷'], ['/api/chats/get', '空对话']]);
    assert.equal(progress.length, 2);
});

test('不要元数据时不兜底，也不在请求里带 metadata', async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push([url, JSON.parse(options.body)]);
        return json(200, [{ file_name: '剑 第1卷.jsonl' }]);
    };
    assert.deepEqual(await listCharacterChats(context, character), [{ file_name: '剑 第1卷.jsonl' }]);
    assert.deepEqual(calls, [['/api/characters/chats', { avatar_url: '写手.png' }]]);
});

test('兜底时某个对话读失败：报错而不是跳过（跳过等于静默漏备份）', async () => {
    globalThis.fetch = async url => (url === '/api/characters/chats'
        ? json(200, [{ file_name: '坏.jsonl' }])
        : json(500, null));
    await assert.rejects(listCharacterChats(context, character, { metadata: true }), /读取对话「坏」的信息失败（HTTP 500）/);
});

test('角色没有对话目录（原版回 { error: true }）：当成没有对话', async () => {
    globalThis.fetch = async () => json(200, { error: true });
    assert.deepEqual(await listCharacterChats(context, character, { metadata: true }), []);
});

test('needsMetadataFallback：只在非空且一项都没带元数据时为真', () => {
    assert.equal(needsMetadataFallback([]), false);
    assert.equal(needsMetadataFallback([{ file_name: 'a' }, { file_name: 'b', chat_metadata: {} }]), false);
    assert.equal(needsMetadataFallback([{ file_name: 'a' }, { file_name: 'b' }]), true);
});
