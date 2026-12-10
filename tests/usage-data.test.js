import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    addReply, addUsage, dayOf, emptyUsage, formatChars, messageChars, pruneUsage, rangeStart, readUsage, summarize,
} from '../usage-data.js';

describe('用量记录', () => {
    test('同一天同一本书同一步骤同一模型累加到一行；失败也算一次', () => {
        const store = emptyUsage();
        addUsage(store, { day: '2026-12-10', book: '栖迟', task: 'archive', model: 'gemini', inChars: 1000, outChars: 200 });
        addUsage(store, { day: '2026-12-10', book: '栖迟', task: 'archive', model: 'gemini', inChars: 500, failed: true });
        assert.deepEqual(store.rows['2026-12-10|栖迟|archive|gemini'], [2, 1500, 200, 1]);
        assert.equal(store.since, '2026-12-10');
    });

    test('书名、模型里的分隔符换掉，空的给默认名', () => {
        const store = emptyUsage();
        addUsage(store, { day: '2026-12-10', book: 'a|b', task: 'main', model: '' });
        assert.deepEqual(Object.keys(store.rows), ['2026-12-10|a｜b|main|（未知模型）']);
    });

    test('回复到了补字数；找不到那一笔就不动', () => {
        const store = emptyUsage();
        const key = { day: '2026-12-10', book: '栖迟', task: 'main', model: 'opus' };
        addUsage(store, { ...key, inChars: 9000 });
        addReply(store, { ...key, outChars: 3200 });
        addReply(store, { ...key, model: 'other', outChars: 99 });
        assert.deepEqual(store.rows['2026-12-10|栖迟|main|opus'], [1, 9000, 3200, 0]);
        assert.equal(Object.keys(store.rows).length, 1);
    });

    test('messageChars：字符串按长度，数组内容按 JSON，缺的当 0', () => {
        assert.equal(messageChars([{ content: '你好' }, { content: [{ type: 'text', text: 'a' }] }, {}]), 2 + JSON.stringify([{ type: 'text', text: 'a' }]).length);
        assert.equal(messageChars(null), 0);
    });

    test('readUsage：旧设置里没有或格式不对时给空的', () => {
        assert.deepEqual(readUsage(undefined), emptyUsage());
        assert.deepEqual(readUsage({ rows: 'x' }), emptyUsage());
    });
});

describe('裁剪与范围', () => {
    test('只留最近 keepDays 天，since 跟着更新', () => {
        const store = emptyUsage();
        addUsage(store, { day: '2026-09-01', book: 'a', task: 'main', model: 'm' });
        addUsage(store, { day: '2026-12-01', book: 'a', task: 'main', model: 'm' });
        assert.equal(pruneUsage(store, '2026-12-10', 30), 1);
        assert.equal(store.since, '2026-12-01');
    });

    test('rangeStart 按本地日期往前数，跨月也对', () => {
        assert.equal(rangeStart('today', '2026-12-10'), '2026-12-10');
        assert.equal(rangeStart('7', '2026-12-03'), '2026-11-27');
        assert.equal(rangeStart('all', '2026-12-10'), '');
        assert.match(dayOf(new Date(2026, 0, 5)), /^2026-01-05$/);
    });
});

describe('summarize', () => {
    const store = emptyUsage();
    addUsage(store, { day: '2026-12-09', book: '栖迟', task: 'main', model: 'opus', inChars: 9000, outChars: 3000 });
    addUsage(store, { day: '2026-12-10', book: '栖迟', task: 'archive', model: 'flash', inChars: 4000, outChars: 500 });
    addUsage(store, { day: '2026-12-10', book: '借设定', task: 'main', model: 'opus', inChars: 100, outChars: 100, failed: true });

    test('按步骤汇总，按字数从多到少；总计含失败数和全部作品名', () => {
        const result = summarize(store, { by: 'task' });
        assert.deepEqual(result.rows.map(row => [row.key, row.count, row.inChars]), [['main', 2, 9100], ['archive', 1, 4000]]);
        assert.deepEqual(result.total, { count: 3, inChars: 13100, outChars: 3600, failed: 1 });
        assert.deepEqual(result.books, ['借设定', '栖迟']);
    });

    test('按时间、作品筛选；按天分组时日期倒序', () => {
        assert.equal(summarize(store, { from: '2026-12-10', by: 'model' }).total.count, 2);
        assert.deepEqual(summarize(store, { book: '栖迟', by: 'day' }).rows.map(row => row.key), ['2026-12-10', '2026-12-09']);
    });
});

test('formatChars', () => {
    assert.equal(formatChars(9999), '9999');
    assert.equal(formatChars(12345), '1.2 万');
    assert.equal(formatChars(250000000), '2.50 亿');
});
