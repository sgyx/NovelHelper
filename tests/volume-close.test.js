import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    toChineseNumber, reviewTitle, reviewKeys, closeInstructions, findOutlineEntry, findByTitle, stripOutlinePrefix,
    collectSummaries, parseClose, buildRetireRequest, parseRetire, applyClose, endingOf, MAX_RETIRE_CANDIDATES,
} from '../volume-close.js';
import { OUTLINE_PREFIX, RECAP_TITLE } from './fixtures/constants.js';
import { FULL_CONTENT_FIELD } from '../history.js';
import { makeBook, fakeApi, novelBook } from './fixtures/book.js';

describe('toChineseNumber / reviewTitle / reviewKeys', () => {
    test('1–99 转中文', () => {
        const cases = { 1: '一', 9: '九', 10: '十', 11: '十一', 20: '二十', 21: '二十一', 99: '九十九' };
        for (const [n, text] of Object.entries(cases)) assert.equal(toChineseNumber(Number(n)), text);
    });

    test('范围外和非整数原样转字符串', () => {
        assert.equal(toChineseNumber(0), '0');
        assert.equal(toChineseNumber(100), '100');
        assert.equal(toChineseNumber(2.5), '2.5');
        assert.equal(toChineseNumber(-3), '-3');
    });

    test('卷回顾的标题和关键词同时认两种数字', () => {
        assert.equal(reviewTitle(3), '第3卷回顾');
        assert.deepEqual(reviewKeys(3), ['第3卷回顾', '第3卷', '第三卷']);
        assert.deepEqual(reviewKeys(100), ['第100卷回顾', '第100卷'], '转不了中文时去重');
    });
});

describe('closeInstructions', () => {
    test('带字数上限；patch 模式用按卷修订的规则', () => {
        const whole = closeInstructions(1500, 800);
        assert.ok(whole.includes('1500 字以内'));
        assert.ok(whole.includes('800 字以内'));
        assert.ok(whole.includes('输出修订后的完整总纲正文'));
        assert.ok(whole.trimEnd().endsWith('「【完】」。'));
        const patch = closeInstructions(1500, 800, { patchOutline: true });
        assert.ok(patch.includes('〔第N卷〕'));
        assert.ok(!patch.includes('输出修订后的完整总纲正文'));
    });
});

describe('找条目', () => {
    test('总纲条目按标题或【全书总纲】关键词找', () => {
        const book = novelBook();
        assert.equal(findOutlineEntry(book).uid, 1);
        const byKey = makeBook([{ comment: '大纲（作者版）', key: ['【全书总纲】'] }]);
        assert.equal(findOutlineEntry(byKey).uid, 0);
        assert.equal(findOutlineEntry(makeBook([{ comment: '林远' }])), null);
    });

    test('按标题找（忽略首尾空白）', () => {
        const book = makeBook([{ comment: ' 前情提要 ' }]);
        assert.equal(findByTitle(book, RECAP_TITLE).uid, 0);
        assert.equal(findByTitle(book, '不存在'), null);
    });

    test('去掉总纲固定开头，只去一次、只去开头', () => {
        assert.equal(stripOutlinePrefix(`${OUTLINE_PREFIX}第一卷`), '第一卷');
        assert.equal(stripOutlinePrefix('第一卷'), '第一卷');
        assert.equal(stripOutlinePrefix(`前面${OUTLINE_PREFIX}`), `前面${OUTLINE_PREFIX}`);
        assert.equal(stripOutlinePrefix(null), '');
    });
});

describe('collectSummaries', () => {
    const volume = {
        archivedThrough: 3,
        cards: [{ number: 1, title: '入门' }, { number: 2, title: '' }, { number: 3, title: '夜探' }, { number: 4, title: '未写' }],
        summaries: { 1: '林远拜入青云宗。', 3: '  ' },
    };

    test('有摘要用摘要，没有的退回正文开头节选并标明；未定稿的章不收', () => {
        const chat = [
            { is_user: true, mes: '写第二章' },
            { is_user: false, mes: '第2章\n林远   第一次\n见到苏晴。' },
            { is_user: false, mes: '第2章 改稿\n林远再次见到苏晴。' },
        ];
        const { text, missing } = collectSummaries(volume, chat);
        assert.deepEqual(missing, [2, 3]);
        assert.equal(text, [
            '第1章 入门：林远拜入青云宗。',
            '第2章（无摘要，以下为正文开头节选）：第2章 改稿 林远再次见到苏晴。',
            '第3章 夜探（无摘要，也找不到正文）：',
        ].join('\n'));
    });

    test('节选截到 300 字；可以自定义取文字的方法', () => {
        const chat = [{ is_user: false, text: `第2章\n${'字'.repeat(400)}` }];
        const { text } = collectSummaries({ ...volume, archivedThrough: 2 }, chat, message => message.text);
        const line = text.split('\n')[1];
        assert.equal(line.length, '第2章（无摘要，以下为正文开头节选）：'.length + 300);
    });

    test('找正文节选时跳过作废的旧章', () => {
        const chat = [
            { is_user: false, mes: '第2章 新稿\n新的第二章。' },
            { is_user: false, mes: '第2章 旧稿\n回退前的第二章。', extra: { novel_discarded: { toChapter: 2 } } },
        ];
        const { text } = collectSummaries({ archivedThrough: 2, cards: [{ number: 2, title: '' }], summaries: {} }, chat);
        assert.match(text, /新的第二章/);
    });

    test('卡被重排换掉、摘要还在的章也收（按章节卡和摘要的章号并集）', () => {
        const replanned = { archivedThrough: 4, cards: [{ number: 1, title: '入门' }, { number: 4, title: '新卡' }], summaries: { 1: '甲', 2: '乙', 3: '丙', 4: '丁' } };
        const { text, missing } = collectSummaries(replanned, []);
        assert.deepEqual(missing, []);
        assert.equal(text, ['第1章 入门：甲', '第2章：乙', '第3章：丙', '第4章 新卡：丁'].join('\n'));
    });
});

describe('parseClose', () => {
    test('拆三段', () => {
        const reply = `【卷回顾】
林远在大比中夺魁，进入内门。
【前情提要】
林远入宗、夺魁。
【总纲修订】
本卷完成：与计划一致
【完】`;
        assert.deepEqual(parseClose(reply), {
            review: '林远在大比中夺魁，进入内门。',
            recap: '林远入宗、夺魁。',
            outline: '本卷完成：与计划一致\n【完】',
        });
    });

    test('段落顺序打乱也能拆；前面的客套话丢掉', () => {
        const reply = '好的，收卷整理如下：\n【前情提要】\n提要\n【卷回顾】\n回顾\n【总纲修订】\n修订';
        assert.deepEqual(parseClose(reply), { review: '回顾', recap: '提要', outline: '修订' });
    });

    test('每段外面包的代码块：结尾的 ``` 去掉了', () => {
        const reply = '【卷回顾】\n回顾内容\n```\n【前情提要】\n提要内容\n```';
        assert.deepEqual(parseClose(reply), { review: '回顾内容', recap: '提要内容', outline: '' });
    });

    test('每段外面包的代码块整个去掉', () => {
        const reply = '【卷回顾】\n```\n回顾内容\n```\n【前情提要】\n```markdown\n提要内容\n```\n【总纲修订】\n```\n修订内容\n```';
        assert.deepEqual(parseClose(reply), { review: '回顾内容', recap: '提要内容', outline: '修订内容' });
    });

    test('整个回复包在代码块里', () => {
        const reply = '```\n【卷回顾】\n回顾\n【前情提要】\n提要\n【总纲修订】\n修订\n```';
        assert.deepEqual(parseClose(reply), { review: '回顾', recap: '提要', outline: '修订' });
    });

    test('缺段留空', () => {
        assert.deepEqual(parseClose('【卷回顾】只有回顾'), { review: '只有回顾', recap: '', outline: '' });
        assert.deepEqual(parseClose('完全没有标记的回复'), { review: '', recap: '', outline: '' });
        assert.deepEqual(parseClose(null), { review: '', recap: '', outline: '' });
    });

    test('同行内容也收', () => {
        assert.deepEqual(parseClose('【卷回顾】回顾【前情提要】提要【总纲修订】修订'), { review: '回顾', recap: '提要', outline: '修订' });
    });
});

describe('buildRetireRequest', () => {
    test('只列普通条目，本卷没提到的排前面，正文只给摘录', () => {
        const book = novelBook();
        book.entries[4].content = '苏'.repeat(200);
        const chat = [
            { is_user: true, mes: '赵乾和苏晴都写进去' },
            { is_user: false, mes: '林远修炼了一整天。' },
        ];
        const { candidates, user } = buildRetireRequest(book, chat, '状态', '摘要');
        assert.deepEqual(candidates.map(entry => entry.comment), ['苏晴', '赵乾', '林远']);
        const data = JSON.parse(user);
        assert.equal(data.当前剧情状态, '状态');
        assert.equal(data.本卷各章摘要, '摘要');
        assert.deepEqual(data.条目清单.map(item => item.本卷提到), [false, false, true]);
        assert.equal(data.条目清单[0].excerpt.length, 120);
        assert.deepEqual(data.条目清单[2].keywords, ['林远', '林师弟']);
    });

    test('正则关键词（/…/）不参与「提到」判断', () => {
        const book = makeBook([{ comment: '甲乙', key: ['/林/'] }]);
        const { user } = buildRetireRequest(book, [{ mes: '林远' }], '', '');
        assert.equal(JSON.parse(user).条目清单[0].本卷提到, false);
    });

    test(`最多 ${MAX_RETIRE_CANDIDATES} 条`, () => {
        const entries = Array.from({ length: MAX_RETIRE_CANDIDATES + 5 }, (_, i) => ({ comment: `人物${i}` }));
        assert.equal(buildRetireRequest(makeBook(entries), [], '', '').candidates.length, MAX_RETIRE_CANDIDATES);
    });
});

describe('parseRetire', () => {
    const book = novelBook();
    const candidates = [book.entries[3], book.entries[4], book.entries[5]];

    test('shrink / disable；缩写为空的 shrink 改成 disable；未知动作按 shrink', () => {
        const reply = `\`\`\`json
{"retire":[
 {"title":"赵乾","action":"shrink","content":"赵乾：外门恶霸，第二卷死于宗门大比。","reason":"已死"},
 {"title":"苏晴","action":"disable","content":"","reason":"远走他乡"},
 {"title":"林远","action":"shrink","content":"  ","reason":"误判"}
]}
\`\`\``;
        const { items, ignored } = parseRetire(reply, candidates);
        assert.deepEqual(ignored, []);
        assert.deepEqual(items, [
            { uid: 5, title: '赵乾', action: 'shrink', before: '外门恶霸，与林远结怨。', content: '赵乾：外门恶霸，第二卷死于宗门大比。', reason: '已死' },
            { uid: 4, title: '苏晴', action: 'disable', before: '内门师姐，冷面。', content: '', reason: '远走他乡' },
            { uid: 3, title: '林远', action: 'disable', before: '青云宗外门弟子，炼气三层。', content: '', reason: '误判' },
        ]);
        const odd = parseRetire('{"retire":[{"title":"赵乾","action":"delete","content":"一行"}]}', candidates);
        assert.equal(odd.items[0].action, 'shrink');
    });

    test('不在候选里的条目忽略', () => {
        const { items, ignored } = parseRetire('{"retire":[{"title":"核心设定","action":"disable"},{"title":""}]}', candidates);
        assert.deepEqual(items, []);
        assert.deepEqual(ignored, ['核心设定']);
    });

    test('空数组、缺字段都没有退役项', () => {
        assert.deepEqual(parseRetire('{"retire":[]}', candidates), { items: [], ignored: [] });
        assert.deepEqual(parseRetire('{}', candidates), { items: [], ignored: [] });
    });

    test('不是 JSON 报错', () => {
        for (const bad of ['没有可以退役的条目。', '', '{"retire":[}']) {
            assert.throws(() => parseRetire(bad, candidates), /模型没有返回可读取的退役名单/);
        }
    });
});

describe('applyClose', () => {
    test('新建卷回顾、更新前情提要和总纲、退役条目', () => {
        const book = novelBook();
        const api = fakeApi();
        const result = applyClose(book, {
            volume: 2,
            review: '第二卷回顾内容',
            reviewBefore: '',
            recap: '新前情提要',
            recapBefore: '林远入宗。',
            outline: '第一卷（已完成）',
            outlineBefore: book.entries[1].content,
            retire: [
                { uid: 5, title: '赵乾', action: 'shrink', before: '外门恶霸，与林远结怨。', content: '赵乾：第二卷死于大比。' },
                { uid: 4, title: '苏晴', action: 'disable', before: '内门师姐，冷面。', content: '' },
            ],
        }, api);
        assert.deepEqual(result.skipped, []);
        assert.deepEqual(result.applied, ['第2卷回顾（新建）', '前情提要', '全书总纲', '赵乾（缩成一行）', '苏晴（停用）']);
        const review = Object.values(book.entries).find(entry => entry.comment === '第2卷回顾');
        assert.deepEqual(review.key, ['第2卷回顾', '第2卷', '第二卷']);
        assert.equal(review.constant, false);
        assert.equal(review.excludeRecursion, true);
        assert.equal(book.entries[2].content, '新前情提要');
        assert.equal(book.entries[1].content, `${OUTLINE_PREFIX}第一卷（已完成）`);
        assert.equal(book.entries[5].content, '赵乾：第二卷死于大比。');
        assert.equal(book.entries[5][FULL_CONTENT_FIELD], '外门恶霸，与林远结怨。', '原文留底');
        assert.equal(book.entries[4].disable, true);
        assert.ok(api.calls.sync.some(([uid, field, value]) => uid === 4 && field === 'enabled' && value === false));
    });

    test('已缩过一次的条目再缩，保留最早那份完整原文', () => {
        const book = novelBook();
        book.entries[5][FULL_CONTENT_FIELD] = '最早的完整设定';
        applyClose(book, { retire: [{ uid: 5, title: '赵乾', action: 'shrink', before: '外门恶霸，与林远结怨。', content: '一行' }] }, fakeApi());
        assert.equal(book.entries[5][FULL_CONTENT_FIELD], '最早的完整设定');
    });

    test('生成后被改过的各项都跳过', () => {
        const book = novelBook();
        book.entries[8] = { uid: 8, comment: '第2卷回顾', content: '作者写的回顾' };
        const result = applyClose(book, {
            volume: 2, review: '新回顾', reviewBefore: '',
            recap: '新提要', recapBefore: '旧的不一样',
            outline: '新总纲', outlineBefore: '旧的不一样',
            retire: [{ uid: 5, title: '赵乾', action: 'disable', before: '不一样', content: '' }, { uid: 77, title: '鬼', action: 'disable', before: '' }],
        }, fakeApi());
        assert.deepEqual(result.applied, []);
        assert.deepEqual(result.skipped, [
            '第2卷回顾（生成后被手动改过）', '前情提要（生成后被手动改过）', '全书总纲（生成后被手动改过）',
            '赵乾（生成后被手动改过）', '鬼（条目已不存在）',
        ]);
        assert.equal(book.entries[8].content, '作者写的回顾');
        assert.equal(book.entries[5].disable, false);
    });

    test('前情提要：原来没有就新建（常驻）；生成时有、现在没了就跳过', () => {
        const book = makeBook([]);
        const created = applyClose(book, { recap: '提要', recapBefore: '' }, fakeApi());
        assert.deepEqual(created.applied, ['前情提要（新建）']);
        assert.equal(Object.values(book.entries)[0].constant, true);
        const gone = applyClose(makeBook([]), { recap: '提要', recapBefore: '旧提要' }, fakeApi());
        assert.deepEqual(gone.skipped, ['前情提要（条目已不存在）']);
    });

    test('没有总纲条目、无法新建条目时跳过', () => {
        const result = applyClose(makeBook([]), { volume: 1, review: '回顾', reviewBefore: '', outline: '总纲', outlineBefore: '' }, fakeApi({ failCreate: true }));
        assert.deepEqual(result.skipped, ['第1卷回顾（无法创建条目）', '全书总纲（条目不存在）']);
    });

    test('空计划什么都不做', () => {
        assert.deepEqual(applyClose(novelBook(), {}, fakeApi()), { applied: [], skipped: [] });
    });
});

describe('endingOf', () => {
    test('不超长时原样（去首尾空白）', () => {
        assert.equal(endingOf('  林远转身离去。  '), '林远转身离去。');
    });

    test('超长时从段落开头截', () => {
        const text = `${'前文'.repeat(100)}\n${'末'.repeat(25)}`;
        assert.equal(endingOf(text, 30), '末'.repeat(25));
    });

    test('换行太靠后（超过三分之一）就不按段落截', () => {
        const text = `${'字'.repeat(50)}${'尾'.repeat(10)}\n最后`;
        const result = endingOf(text, 30);
        assert.equal([...result].length, 30);
    });

    test('按字符而不是 UTF-16 码元截', () => {
        const result = endingOf('😀'.repeat(10), 4);
        assert.equal(result, '😀😀😀😀');
    });
});
