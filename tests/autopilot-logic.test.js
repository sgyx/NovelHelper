import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyRun, readRun, appendLog, parseVerdict, dropEchoLines, hasIssues, retryDelay, VERDICT_LABELS,
} from '../autopilot-logic.js';

describe('readRun', () => {
    test('没存过、存的不是对象时给空记录', () => {
        assert.deepEqual(readRun(undefined), emptyRun());
        assert.deepEqual(readRun('x'), emptyRun());
    });

    test('字段类型不对时逐个退回默认', () => {
        const run = readRun({ until: '9', review: 'no', pending: { kind: 'write' }, reviews: [], revised: null, log: {}, lastStop: 'x' });
        assert.deepEqual(run, { ...emptyRun(), review: true });
    });

    test('合法值保留；review 只有明确 false 才关；日志只留最后 300 条', () => {
        const log = Array.from({ length: 350 }, (_, i) => ({ i }));
        const run = readRun({ until: 12, review: false, pending: { kind: 'revise', chapter: 5, baseLength: 3 }, reviews: { 5: 'ok' }, revised: { 5: true }, log, lastStop: { reason: '出错' } });
        assert.equal(run.until, 12);
        assert.equal(run.review, false);
        assert.deepEqual(run.pending, { kind: 'revise', chapter: 5, baseLength: 3 });
        assert.deepEqual(run.reviews, { 5: 'ok' });
        assert.equal(run.log.length, 300);
        assert.deepEqual(run.log[0], { i: 50 });
        assert.deepEqual(run.lastStop, { reason: '出错' });
    });
});

describe('appendLog', () => {
    test('追加带时间戳的条目，不改原数组，最多 300 条', () => {
        const log = [{ msg: 'a' }];
        const next = appendLog(log, { msg: 'b' });
        assert.equal(log.length, 1);
        assert.equal(next[1].msg, 'b');
        assert.ok(!Number.isNaN(Date.parse(next[1].at)));
        assert.equal(appendLog(Array(300).fill({}), { msg: 'c' }).length, 300);
    });
});

describe('parseVerdict', () => {
    test('看最后三行的总体判断', () => {
        assert.equal(parseVerdict('1. 问题……\n\n总体判断：可以定稿'), 'ok');
        assert.equal(parseVerdict('意见\n**小改后定稿**'), 'minor');
        assert.equal(parseVerdict('意见\n总体判断：需要重写\n（以上仅供参考）'), 'rewrite');
    });

    test('正文中间出现的「需要重写这一段」不算', () => {
        assert.equal(parseVerdict('1. 第二段需要重写。\n2. a\n3. b\n4. c\n可以定稿'), 'ok');
    });

    test('「小改后定稿」里也有「定稿」：按小改算', () => {
        assert.equal(parseVerdict('总体判断：小改后定稿，不必重写'), 'minor');
    });

    test('没写判断', () => {
        assert.equal(parseVerdict('只有意见没有结论'), 'unknown');
        assert.equal(parseVerdict(''), 'unknown');
        assert.equal(VERDICT_LABELS.unknown, '没写总体判断');
    });
});

describe('dropEchoLines', () => {
    test('删掉照抄后续章节卡的行（忽略标点）', () => {
        const review = '1. 位置：「林远翻墙」\n建议：提前写出苏晴被魔教掳走，林远独闯魔窟。\n2. 节奏偏快\n总体判断：小改后定稿';
        const result = dropEchoLines(review, ['苏晴被魔教掳走', '']);
        assert.equal(result.dropped, 1);
        assert.equal(result.text, '1. 位置：「林远翻墙」\n2. 节奏偏快\n总体判断：小改后定稿');
    });

    test('没有照抄时原样', () => {
        assert.deepEqual(dropEchoLines(' 意见 ', []), { text: ' 意见 ', dropped: 0 });
        assert.deepEqual(dropEchoLines(null, null), { text: '', dropped: 0 });
    });
});

describe('hasIssues', () => {
    test('只剩总体判断时没有具体意见', () => {
        assert.equal(hasIssues('总体判断：可以定稿'), false);
        assert.equal(hasIssues('\n可以定稿\n'), false);
        assert.equal(hasIssues('短\n可以定稿'), false, '不足 10 个字');
    });

    test('有具体意见', () => {
        assert.equal(hasIssues('1. 位置：「林远翻墙」，翻墙动作过于轻松\n小改后定稿'), true);
    });
});

describe('retryDelay', () => {
    test('越错越慢，最多 30 秒', () => {
        assert.deepEqual([0, 1, 2, 5, 6, 100].map(retryDelay), [5, 5, 10, 25, 30, 30]);
    });
});
