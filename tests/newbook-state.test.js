import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFor, digestStatus, readNewBook } from '../newbook-state.js';

describe('新建世界书弹窗的中间结果', () => {
    test('没存过、类型不对时给空值', () => {
        assert.deepEqual(readNewBook(null), { split: null, name: '', material: '', open: '', count: 0, build: null });
        assert.deepEqual(readNewBook({ name: 3, material: [], build: { source: '资料', specs: [] } }), { split: null, name: '', material: '', open: '', count: 0, build: null });
    });

    test('条目里坏掉的项丢掉，缺的字段补上', () => {
        const state = readNewBook({ build: { source: '资料', specs: [null, { title: '沈知微', content: 5 }, { content: '没标题' }], map: [[1, { to: ['outline'] }], 'x'], at: 9 } });
        assert.deepEqual(state.build, { source: '资料', specs: [{ title: '沈知微', keys: [], content: '5' }], map: [[1, { to: ['outline'] }]], keep: null, at: 9 });
    });

    test('只有资料没变时才恢复条目', () => {
        const state = readNewBook({ build: { source: '## 第一卷\n资料\n', specs: [{ title: '总纲', content: 'x' }] } });
        assert.ok(buildFor(state, '## 第一卷\n资料'));
        assert.equal(buildFor(state, '## 第一卷\n资料改过'), null);
        assert.equal(buildFor(readNewBook(null), '资料'), null);
    });

    test('重开时整理定案那一行的说明', () => {
        assert.equal(digestStatus(readNewBook({ material: '定案', count: 4 }), 4), '已用上次整理的定案资料。');
        assert.match(digestStatus(readNewBook({ material: '定案', open: '分歧', count: 4 }), 7), /没有定论的事项列在上面；之后讨论里又多了 3 条消息/);
        // 手贴的资料（没整理过）不说「上次整理的」
        assert.equal(digestStatus(readNewBook({ material: '手贴的' }), 4), '');
    });
});
