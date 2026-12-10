import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeForMatch, quoteFound, evidenceList, checkEvidence, parseChangeBasis, reviewQuotes, futureEchoes,
    MIN_QUOTE_CHARS, EVIDENCE_LABELS,
} from '../evidence.js';

const SOURCE = `林远在演武场上一掌击退赵乾。赵乾捂着胸口，恨恨道：“林远，你给我等着！”
苏晴远远看着，没有说话……她转身走进了藏经阁。`;

describe('normalizeForMatch', () => {
    test('去掉空白和全半角标点', () => {
        assert.equal(normalizeForMatch('“林远，你给我等着！” '), '林远你给我等着');
        assert.equal(normalizeForMatch('a, b. c!'), 'abc');
        assert.equal(normalizeForMatch('【剧情】《书》（注）——…～'), '剧情书注');
        assert.equal(normalizeForMatch(null), '');
    });
});

describe('quoteFound', () => {
    test('逐字引用与换了标点的引用都算找到', () => {
        assert.equal(quoteFound('林远在演武场上一掌击退赵乾。', SOURCE), true);
        assert.equal(quoteFound('"林远, 你给我等着!"', SOURCE), true);
        assert.equal(quoteFound('「林远，你给我等着」', SOURCE), true);
    });

    test('省略号截短的长句：各段按顺序出现即可', () => {
        assert.equal(quoteFound('林远在演武场上……赵乾捂着胸口', SOURCE), true);
        assert.equal(quoteFound('林远在演武场上...恨恨道', SOURCE), true);
        // 顺序反了不算
        assert.equal(quoteFound('赵乾捂着胸口……林远在演武场上', SOURCE), false);
    });

    test('编造的句子找不到', () => {
        assert.equal(quoteFound('林远突破到筑基期', SOURCE), false);
    });

    test(`去标点后不足 ${MIN_QUOTE_CHARS} 个字不算依据`, () => {
        assert.equal(quoteFound('林远', SOURCE), false);
        assert.equal(quoteFound('“说话”。', SOURCE), false);
        assert.equal(quoteFound('没有说话', SOURCE), true);
        assert.equal(quoteFound('', SOURCE), false);
    });

    test('source 已规范化时传 normalized', () => {
        assert.equal(quoteFound('你给我等着！', normalizeForMatch(SOURCE), { normalized: true }), true);
    });
});

describe('evidenceList', () => {
    test('数组、单个字符串、缺失都统一成字符串数组', () => {
        assert.deepEqual(evidenceList(['甲', ' 乙 ', '', '甲', 3, null]), ['甲', '乙']);
        assert.deepEqual(evidenceList('  一句  '), ['一句']);
        assert.deepEqual(evidenceList(undefined), []);
        assert.deepEqual(evidenceList({ a: 1 }), []);
    });

    test('上限', () => {
        assert.deepEqual(evidenceList(['1', '2', '3', '4', '5', '6']), ['1', '2', '3', '4', '5']);
        assert.deepEqual(evidenceList(['1', '2', '3'], 2), ['1', '2']);
    });
});

describe('checkEvidence', () => {
    test('全部找到 = verified', () => {
        const result = checkEvidence(['林远在演武场上一掌击退赵乾', '她转身走进了藏经阁'], SOURCE);
        assert.equal(result.status, 'verified');
        assert.equal(result.trusted, true);
        assert.deepEqual(result.items.map(item => item.found), [true, true]);
    });

    test('部分找到 = partial，仍默认信任', () => {
        const result = checkEvidence(['林远在演武场上一掌击退赵乾', '林远突破到筑基期'], SOURCE);
        assert.equal(result.status, 'partial');
        assert.equal(result.trusted, true);
    });

    test('都找不到 = unverified；没给 = missing；两者都不信任', () => {
        assert.deepEqual([checkEvidence(['编造的一句话'], SOURCE).status, checkEvidence(['编造的一句话'], SOURCE).trusted], ['unverified', false]);
        assert.deepEqual([checkEvidence([], SOURCE).status, checkEvidence(undefined, SOURCE).trusted], ['missing', false]);
    });

    test('每种状态都有界面文字', () => {
        for (const status of ['verified', 'partial', 'unverified', 'missing']) assert.equal(typeof EVIDENCE_LABELS[status], 'string');
    });
});

describe('parseChangeBasis', () => {
    test('每行「变化｜原句」，原句去引号；列表符号去掉', () => {
        const rows = parseChangeBasis(`- 林远与赵乾结仇｜「林远，你给我等着！」
2. 苏晴进入藏经阁 | “她转身走进了藏经阁。”
只有原句没有变化说明`);
        assert.deepEqual(rows, [
            { change: '林远与赵乾结仇', quote: '林远，你给我等着！' },
            { change: '苏晴进入藏经阁', quote: '她转身走进了藏经阁。' },
            { change: '', quote: '只有原句没有变化说明' },
        ]);
    });

    test('「无」和空段返回空数组', () => {
        assert.deepEqual(parseChangeBasis('无'), []);
        assert.deepEqual(parseChangeBasis('无。'), []);
        assert.deepEqual(parseChangeBasis('\n\n'), []);
        assert.deepEqual(parseChangeBasis(null), []);
    });
});

describe('reviewQuotes', () => {
    test('只认「位置」栏的引文', () => {
        const review = `1. 位置：「林远在演武场上一掌击退赵乾」
问题：赵乾在设定里是「筑基期」，不该被一掌击退。
2. 位置｜“苏晴远远看着”
3. 位置: "她转身走进了藏经阁"
4. 位置：「林远在演武场上一掌击退赵乾」`;
        assert.deepEqual(reviewQuotes(review), ['林远在演武场上一掌击退赵乾', '苏晴远远看着', '她转身走进了藏经阁']);
    });

    test('没有位置栏返回空', () => {
        assert.deepEqual(reviewQuotes('整体不错，可以定稿。'), []);
        assert.deepEqual(reviewQuotes(undefined), []);
    });
});

describe('futureEchoes', () => {
    const future = ['苏晴在第九章被魔教掳走，林远独闯魔窟', '收章：林远发现宗主才是魔教卧底'];

    test('审稿意见照抄了后续安排里够长的小句', () => {
        const review = '建议在结尾暗示：林远发现宗主才是魔教卧底。';
        assert.deepEqual(futureEchoes(review, future), ['林远发现宗主才是魔教卧底']);
    });

    test('短小句不算（默认至少 8 个字）', () => {
        assert.deepEqual(futureEchoes('林远独闯魔窟很精彩', future), []);
        assert.deepEqual(futureEchoes('林远独闯魔窟很精彩', future, { minChars: 6 }), ['林远独闯魔窟']);
    });

    test('标点差异不影响', () => {
        assert.deepEqual(futureEchoes('苏晴在第九章被魔教掳走！', future), ['苏晴在第九章被魔教掳走']);
    });

    test('上限与空意见', () => {
        const many = Array.from({ length: 8 }, (_, i) => `第${i}个很长很长的后续安排小句`);
        assert.equal(futureEchoes(many.join('，'), many, { max: 3 }).length, 3);
        assert.deepEqual(futureEchoes('', future), []);
        assert.deepEqual(futureEchoes('。，', future), []);
    });
});

describe('依据格式走样', () => {
    test('全角数字、全角字母和半角等价；⋯ ‥ 也当省略号', () => {
        assert.equal(quoteFound('他走进３号房', '他走进3号房，坐下。'), true);
        assert.equal(quoteFound('ＡＢ组的人', 'AB组的人来了'), true);
        assert.equal(quoteFound('林远在演武场上⋯⋯赵乾捂着胸口', SOURCE), true);
        assert.equal(quoteFound('林远在演武场上‥赵乾捂着胸口', SOURCE), true);
    });

    test('「变化：「原句」」「变化——“原句”」', () => {
        assert.deepEqual(parseChangeBasis('林远与赵乾结仇：「林远，你给我等着！」\n苏晴离开——“她转身走进了藏经阁。”'), [
            { change: '林远与赵乾结仇', quote: '林远，你给我等着！' },
            { change: '苏晴离开', quote: '她转身走进了藏经阁。' },
        ]);
    });

    test('一行几对引号逐对拆开，各自核对', () => {
        assert.deepEqual(parseChangeBasis('结仇｜「林远，你给我等着！」「恨恨道」'), [
            { change: '结仇', quote: '林远，你给我等着！' },
            { change: '结仇', quote: '恨恨道' },
        ]);
    });

    test('没有引号时按第一个冒号或破折号分开', () => {
        assert.deepEqual(parseChangeBasis('苏晴进藏经阁：她转身走进了藏经阁'), [{ change: '苏晴进藏经阁', quote: '她转身走进了藏经阁' }]);
    });

    test('变化说明里带引号、用竖线分隔时以竖线为准', () => {
        assert.deepEqual(parseChangeBasis('林远得到「玄铁剑」｜「一掌击退赵乾」'), [{ change: '林远得到「玄铁剑」', quote: '一掌击退赵乾' }]);
    });
});
