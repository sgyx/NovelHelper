// 老酒馆（1.15.0 以前）没有 /api/worldinfo/list：列世界书名单要退回 /api/settings/get 的 world_names，
// 否则新建世界书、备份在老酒馆上一律报「HTTP 404」。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { worldRequest } from '../world-state.js';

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
