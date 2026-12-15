// 改编原作第一屏「想怎么改，一句话」：提词、数命中、按分布给建议。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { HERE_MAX, ROUTE_WORD_LIMIT, clusterHits, parseRouteWords, probeRequest, routeAdvice, wantsReroute, wordCounts } from '../spice-route.js';

describe('提词', () => {
    test('去掉编号、引号、标点，去重，最多五个', () => {
        assert.deepEqual(parseRouteWords('1. 「林风」 2、苏晴，洞房 林风'), ['林风', '苏晴', '洞房']);
        assert.equal(parseRouteWords('甲 乙 丙 丁 戊 己 庚').length, ROUTE_WORD_LIMIT);
    });

    test('整句抄回来的不要', () => {
        assert.deepEqual(parseRouteWords('林风和苏晴洞房那一晚写细一点吧好不好'), []);
    });

    test('代码块包着也认', () => {
        assert.deepEqual(parseRouteWords('```\n赵虎 玉佩\n```'), ['赵虎', '玉佩']);
    });
});

describe('数命中', () => {
    test('每个词数一遍，数到上限就停', () => {
        const text = '林风林风苏晴'.repeat(3);
        assert.deepEqual(wordCounts(text, ['林风', '苏晴', '赵虎']), [
            { word: '林风', count: 6, capped: false }, { word: '苏晴', count: 3, capped: false }, { word: '赵虎', count: 0, capped: false },
        ]);
        assert.deepEqual(wordCounts(text, ['林风'], 4), [{ word: '林风', count: 4, capped: true }]);
    });
});

describe('给建议', () => {
    const hit = (pos, title) => ({ pos, title, percent: 0, snippet: '' });

    test('像改走向的话：结局、没死、赢了', () => {
        for (const sentence of ['让赵虎最后没死', '改个结局', '让魔教赢', '两人最后在一起']) assert.ok(wantsReroute(sentence), sentence);
        for (const sentence of ['洞房那一晚写细一点', '把打斗都写出来']) assert.ok(!wantsReroute(sentence), sentence);
    });

    test('同一章里、或者离得很近的并成一处', () => {
        const clusters = clusterHits([hit(5000, '第3章'), hit(100, '第1章'), hit(150, '第1章'), hit(90000, '第9章')], 100000);
        assert.deepEqual(clusters.map(c => c.hits.length), [2, 1, 1]);
        assert.equal(clusters[0].first.pos, 100);
        // 不同章但前后不到全书 1%：也算一处（章末和下一章开头说的常是同一件事）
        assert.equal(clusterHits([hit(1000, '第1章'), hit(1500, '第2章')], 100000).length, 1);
    });

    test('一两处：就在这里改；散在好几处：不是改一处的事；没搜到：none', () => {
        assert.equal(routeAdvice({ sentence: '写细', hits: [hit(100, '第1章'), hit(120, '第1章')], total: 2, textLength: 100000 }).kind, 'here');
        const spread = [hit(100, '第1章'), hit(30000, '第3章'), hit(60000, '第6章')];
        assert.equal(routeAdvice({ sentence: '写细', hits: spread, total: 3, textLength: 100000 }).kind, 'spread');
        assert.equal(HERE_MAX, 2);
        assert.equal(routeAdvice({ sentence: '写细', hits: [], total: 0, textLength: 100000 }).kind, 'none');
    });

    test('只列了一部分命中（总数更多）就不可能是一两处', () => {
        assert.equal(routeAdvice({ sentence: '写细', hits: [hit(100, '第1章')], total: 300, textLength: 100000 }).kind, 'spread');
    });

    test('改走向的话不管命中怎么分布都带 reroute', () => {
        const advice = routeAdvice({ sentence: '让赵虎最后没死', hits: [hit(100, '第1章')], total: 1, textLength: 100000 });
        assert.equal(advice.kind, 'here');
        assert.equal(advice.reroute, true);
    });
});

test('试写的请求：没写要求时说明照原文往下写', () => {
    const body = probeRequest({ title: '玉佩记', want: '', excerpt: '原文一段' });
    assert.ok(body.startsWith('《玉佩记》'));
    assert.ok(body.includes('照原文的风格往下写'));
    assert.ok(body.endsWith('原文一段'));
});
