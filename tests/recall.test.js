import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    chapterSources, splitKeywords, keywordHits, pickByKeywords, buildLookupRequest, splitLookup, lookupNote,
} from '../recall.js';

const CHAT = [
    { is_user: false, mes: '欢迎' },
    { is_user: true, mes: '写第一章' },
    { is_user: false, mes: '第1章｜入门\n必达｜拜入青云宗' },                              // 排纲回复，不算
    { is_user: false, is_system: true, mes: '第1章 入门\n林远拜入青云宗，得到一块玉佩。' }, // 定稿后被隐藏，要算
    { is_user: false, mes: '第2章 结怨\n赵乾抢走了玉佩。玉佩上刻着「远」字。' },
    { is_user: false, mes: '第2章 结怨\n（改稿）赵乾抢走了玉佩。' },                      // 同一章的最后一版
    { is_user: false, is_system: true, extra: { type: 'narrator' }, mes: '第3章 旁白' },   // 真正的系统消息
    { is_user: false, mes: '没有章号的闲聊' },
];

describe('chapterSources', () => {
    test('不建分支回退时作废的旧章不算（查原文要的是现在这条故事线）', () => {
        const chat = [
            { is_user: false, mes: '第3章 新\n新的第三章', is_system: false },
            { is_user: false, mes: '第4章 旧\n回退前的第四章', is_system: true, extra: { novel_discarded: { toChapter: 4 } } },
        ];
        assert.deepEqual(chapterSources(chat).map(item => item.number), [3]);
    });

    test('每章取最后一版；隐藏的旧章节算，排纲回复和系统旁白不算', () => {
        const sources = chapterSources(CHAT);
        assert.deepEqual(sources.map(source => [source.number, source.index, source.hidden]), [[1, 3, true], [2, 5, false]]);
        assert.equal(sources[1].text, '第2章 结怨\n（改稿）赵乾抢走了玉佩。');
        assert.equal(sources[0].chars, [...sources[0].text].length);
    });

    test('空消息和 null 跳过', () => {
        assert.deepEqual(chapterSources([null, { mes: '' }, { mes: '   ' }]), []);
    });
});

describe('关键词', () => {
    test('空格、逗号、顿号、分号都算分隔，去重', () => {
        assert.deepEqual(splitKeywords(' 玉佩，赵乾、玉佩; 林远  '), ['玉佩', '赵乾', '林远']);
        assert.deepEqual(splitKeywords(''), []);
        assert.deepEqual(splitKeywords(null), []);
    });

    test('命中次数之和', () => {
        assert.equal(keywordHits('玉佩玉佩，赵乾', ['玉佩', '赵乾', '苏晴']), 3);
        assert.equal(keywordHits(null, ['玉佩']), 0);
    });

    test('按命中次数挑章，合计不超过预算但至少一章', () => {
        const sources = [
            { number: 1, text: '玉佩', chars: 400 },
            { number: 2, text: '玉佩玉佩玉佩', chars: 700 },
            { number: 3, text: '玉佩玉佩', chars: 400 },
            { number: 4, text: '无关', chars: 10 },
        ];
        assert.deepEqual([...pickByKeywords(sources, ['玉佩'], 1000)], [2]);
        assert.deepEqual([...pickByKeywords(sources, ['玉佩'], 1500)].sort(), [1, 2, 3]);
        assert.deepEqual([...pickByKeywords(sources, ['玉佩'], 100)], [2], '第一章再大也要选');
        assert.deepEqual([...pickByKeywords(sources, [])], []);
        assert.deepEqual([...pickByKeywords(sources, ['苏晴'])], []);
    });

    test('传入数好的命中次数，挑出来的和自己数的一样', () => {
        const sources = [
            { number: 1, text: '玉佩林岚', chars: 400 },
            { number: 2, text: '玉佩玉佩玉佩', chars: 700 },
            { number: 3, text: '林岚玉佩林岚', chars: 400 },
            { number: 4, text: '无关', chars: 10 },
        ];
        for (const words of [['玉佩'], ['林岚'], ['玉佩', '林岚'], ['无'], []]) {
            const counted = new Map(sources.map(source => [source.number, words.length ? keywordHits(source.text, words) : 0]));
            for (const budget of [100, 800, 1000, 1500, undefined]) {
                assert.deepEqual([...pickByKeywords(sources, words, budget, counted)], [...pickByKeywords(sources, words, budget)]);
            }
        }
    });
});

describe('buildLookupRequest / lookupNote', () => {
    test('请求里带问题和各章原文', () => {
        const data = JSON.parse(buildLookupRequest('玉佩上刻了什么？', [{ number: 2, text: '原文' }]));
        assert.deepEqual(data, { 问题: '玉佩上刻了什么？', 章节原文: [{ 章: '第2章', 正文: '原文' }] });
    });

    test('插进输入框的说明', () => {
        assert.equal(lookupNote('问', '答'), '【原文查证】以下是从已写章节原文里查到的细节，只用来保持前后一致，不是本章要写的情节，也不要整段照搬。\n问：问\n答：答');
    });
});

describe('splitLookup', () => {
    test('拆回答和依据，依据带章号', () => {
        const reply = `【回答】
玉佩上刻着「远」字。
【依据】
第2章：「玉佩上刻着「远」字。」
- 第 二 章｜“赵乾抢走了玉佩”
3. 找不到章号的一句`;
        const { answer, quotes } = splitLookup(reply);
        assert.equal(answer, '玉佩上刻着「远」字。');
        assert.deepEqual(quotes, [
            { number: 2, quote: '玉佩上刻着「远」字。' },
            { number: 2, quote: '赵乾抢走了玉佩' },
            { number: null, quote: '找不到章号的一句' },
        ]);
    });

    test('包在代码块里、没有【依据】段', () => {
        assert.deepEqual(splitLookup('```\n【回答】\n原文没有写到\n```'), { answer: '原文没有写到', quotes: [] });
        assert.deepEqual(splitLookup('直接回答'), { answer: '直接回答', quotes: [] });
        assert.deepEqual(splitLookup(null), { answer: '', quotes: [] });
    });
});
