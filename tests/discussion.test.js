import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { attachedMessages, discussionTranscript, splitDigest, futurePlan, buildReviewRequest, revisionPrompt } from '../discussion.js';
import { makeBook, novelBook } from './fixtures/book.js';

const CHAT = [
    { is_user: false, mes: '你好，我是你的写作助手！' },          // 0：角色卡自带的问候
    { is_user: true, mes: '我想写一本修仙小说，主角叫林远。' },     // 1
    { is_user: false, mes: '好的，主角可以是外门弟子。' },          // 2
    { is_user: true, is_system: true, mes: '（跑题，已隐藏）' },     // 3
    { is_user: true, mes: '  ' },                                   // 4：空消息
    { is_user: false, mes: '女主苏晴是内门师姐。' },                // 5
    { is_user: true, mes: '可以，就这么定。' },                     // 6
];

describe('discussionTranscript 附件', () => {
    const upload = { is_user: true, mes: '这是我在别处写好的大纲，看看', extra: { files: [{ url: '/user/files/1_a.txt', name: '大纲.md' }] } };
    const onlyFile = { is_user: true, mes: '', extra: { files: [{ url: '/user/files/2_b.txt', name: '人物.md' }] } };
    const chat = [{ is_user: false, mes: '问候' }, upload, { is_user: false, mes: '收到' }, onlyFile];
    const files = new Map([[upload, [{ name: '大纲.md', text: '第一卷：入门\n第二卷：下山' }]], [onlyFile, [{ name: '人物.md', text: '林远：外门弟子' }]]]);

    test('附件内容拼在这条消息正文前面，带文件名标题', () => {
        const { text, count, attachments } = discussionTranscript(chat, undefined, { files });
        assert.equal(count, 3);
        assert.equal(attachments, 2);
        assert.ok(text.startsWith('作者：【附件《大纲.md》开始】\n第一卷：入门\n第二卷：下山\n【附件《大纲.md》结束】\n这是我在别处写好的大纲，看看'));
    });

    test('只有附件、没打字的消息也算一条讨论', () => {
        const { text } = discussionTranscript(chat, undefined, { files });
        assert.ok(text.endsWith('作者：【附件《人物.md》开始】\n林远：外门弟子\n【附件《人物.md》结束】'));
    });

    test('不传 files 时和以前一样（附件读不到，空消息跳过）', () => {
        const { text, count, attachments } = discussionTranscript(chat);
        assert.equal(count, 2);
        assert.equal(attachments, 0);
        assert.ok(!text.includes('附件'));
    });

    test('附件内容是空白的不算', () => {
        const blank = new Map([[onlyFile, [{ name: '空.md', text: '  \n ' }]]]);
        assert.equal(discussionTranscript(chat, undefined, { files: blank }).count, 2);
    });

    test('from / to 窗口外的附件不拼', () => {
        assert.equal(discussionTranscript(chat, undefined, { files, from: 2 }).attachments, 1);
    });

    test('attachedMessages：只列讨论范围里、带链接或自带文字的附件', () => {
        const hidden = { is_user: true, is_system: true, mes: 'x', extra: { files: [{ url: '/u/c', name: 'c' }] } };
        const broken = { is_user: true, mes: 'y', extra: { files: [null, { name: '没链接' }] } };
        const greeting = { is_user: false, mes: '问候', extra: { files: [{ url: '/u/g', name: 'g' }] } };
        const list = attachedMessages([greeting, upload, hidden, broken, onlyFile]);
        assert.deepEqual(list.map(item => item.message), [upload, onlyFile]);
        assert.deepEqual(attachedMessages([greeting, upload, onlyFile], { from: 2 }).map(item => item.message), [onlyFile]);
    });
});

describe('discussionTranscript', () => {
    test('跳过开头问候、隐藏消息和空消息，按「作者 / AI」标注', () => {
        const { text, count } = discussionTranscript(CHAT);
        assert.equal(count, 4);
        assert.equal(text, '作者：我想写一本修仙小说，主角叫林远。\n\nAI：好的，主角可以是外门弟子。\n\nAI：女主苏晴是内门师姐。\n\n作者：可以，就这么定。');
    });

    test('第 0 条是作者发的就不跳', () => {
        const { count, text } = discussionTranscript([{ is_user: true, mes: '开场就是作者' }, { is_user: false, mes: '回复' }]);
        assert.equal(count, 2);
        assert.ok(text.startsWith('作者：开场就是作者'));
    });

    test('from / to 窗口：只取 [from, to)', () => {
        assert.equal(discussionTranscript(CHAT, undefined, { from: 5 }).text, 'AI：女主苏晴是内门师姐。\n\n作者：可以，就这么定。');
        assert.equal(discussionTranscript(CHAT, undefined, { from: 1, to: 3 }).count, 2);
        assert.equal(discussionTranscript(CHAT, undefined, { from: 6, to: 6 }).count, 0);
    });

    test('窗口不从 0 开始时，第 0 条问候本来就在窗口外', () => {
        assert.equal(discussionTranscript(CHAT, undefined, { from: 0, to: 1 }).count, 0);
    });

    test('自定义取文字的方法（清理过的显示正文）', () => {
        const chat = [{ is_user: false, mes: 'x' }, { is_user: true, mes: '<think>想</think>正文', clean: '正文' }];
        assert.equal(discussionTranscript(chat, message => message.clean).text, '作者：正文');
    });

    test('textOf 返回 null 不报错', () => {
        assert.equal(discussionTranscript([{}, { is_user: true }], () => null).count, 0);
    });

    test('空对话', () => {
        assert.deepEqual(discussionTranscript([]), { text: '', count: 0, attachments: 0 });
    });
});

describe('splitDigest', () => {
    test('拆「定案 / 未定」', () => {
        const result = splitDigest('【定案】\n核心设定：修仙。\n主要人物：林远。\n【未定】\n女主是谁还没定。');
        assert.deepEqual(result, { settled: '核心设定：修仙。\n主要人物：林远。', open: '女主是谁还没定。', marked: true });
    });

    test('「无」算没有未定事项', () => {
        assert.equal(splitDigest('【定案】\n甲\n【未定】\n无').open, '');
        assert.equal(splitDigest('【定案】\n甲\n【未定】\n无。').open, '');
    });

    test('包在代码块里', () => {
        assert.deepEqual(splitDigest('```markdown\n【定案】\n甲\n【未定】\n乙\n```'), { settled: '甲', open: '乙', marked: true });
    });

    test('只有【定案】', () => {
        assert.deepEqual(splitDigest('好的。\n【定案】\n甲'), { settled: '甲', open: '', marked: true });
    });

    test('只有【未定】：前面的都算定案', () => {
        assert.deepEqual(splitDigest('甲\n【未定】\n乙'), { settled: '甲', open: '乙', marked: true });
    });

    test('正文里提到【未定】时取最后一处', () => {
        const result = splitDigest('【定案】\n规则：标为【未定】的不写进世界书。\n【未定】\n乙');
        assert.equal(result.settled, '规则：标为【未定】的不写进世界书。');
        assert.equal(result.open, '乙');
    });

    test('没有标记：整段当定案，marked = false', () => {
        assert.deepEqual(splitDigest(' 整理结果 '), { settled: '整理结果', open: '', marked: false });
        assert.deepEqual(splitDigest(null), { settled: '', open: '', marked: false });
    });
});

describe('futurePlan', () => {
    const volume = { cards: [
        { number: 5, title: '夜探', must: '潜入藏经阁', end: '被发现', scene: '藏经阁内交手' },
        { number: 6, title: '', must: '被罚面壁', end: '偶得秘籍', scene: '' },
        { number: 4, title: '已写', must: '旧', end: '旧', scene: '旧' },
    ] };

    test('总纲（去掉固定开头）+ 本章之后的章节卡；sources 只来自章节卡', () => {
        const plan = futurePlan(novelBook(), volume, 4);
        assert.ok(plan.text.startsWith('【全书总纲】（已写完的卷也在里面，只看本卷及以后还没写到的部分）\n第一卷：入门'));
        assert.ok(!plan.text.includes('【未来剧情规划】'));
        assert.ok(plan.text.includes('【本卷后续章节卡】\n第5章 夜探｜必达：潜入藏经阁｜收章：被发现\n第6章｜必达：被罚面壁｜收章：偶得秘籍'));
        assert.deepEqual(plan.sources, ['潜入藏经阁', '被发现', '藏经阁内交手', '被罚面壁', '偶得秘籍']);
        assert.equal(plan.cards, 2);
        assert.equal(plan.hasOutline, true);
    });

    test('总纲截到 2 万字', () => {
        const book = makeBook([{ comment: '全书总纲', content: '纲'.repeat(30000) }]);
        const plan = futurePlan(book, null, null);
        assert.equal(plan.text.length, '【全书总纲】（已写完的卷也在里面，只看本卷及以后还没写到的部分）\n'.length + 20000);
    });

    test('chapter 为 null 时不带章节卡；没有总纲也没有卡时为空', () => {
        assert.equal(futurePlan(makeBook([]), volume, null).text, '');
        assert.deepEqual(futurePlan(makeBook([]), undefined, 1), { text: '', sources: [], cards: 0, hasOutline: false });
    });
});

describe('buildReviewRequest', () => {
    test('带常驻条目、本章提到的条目、章节卡、后续安排和正文', () => {
        const { related, user } = buildReviewRequest(novelBook(), '林远与赵乾交手。', '必达｜交手', ['不要用网络用语'], '【全书总纲】…');
        const data = JSON.parse(user);
        assert.equal(related, 2);
        assert.deepEqual(data.作品设定.map(item => item.title), ['当前剧情状态', '前情提要', '核心设定']);
        assert.deepEqual(data.本章涉及的条目.map(item => item.title), ['林远', '赵乾']);
        assert.deepEqual(data.写作规范, ['不要用网络用语']);
        assert.equal(data.章节卡, '必达｜交手');
        assert.equal(data.后续安排, '【全书总纲】…');
        assert.equal(data.本章正文, '林远与赵乾交手。');
    });

    test('缺省项写成说明文字；空的常驻条目不发', () => {
        const book = makeBook([{ comment: '空常驻', content: '  ', constant: true }]);
        const data = JSON.parse(buildReviewRequest(book, '正文', '').user);
        assert.deepEqual(data.作品设定, []);
        assert.equal(data.写作规范, '（没有）');
        assert.equal(data.章节卡, '（无章节卡）');
        assert.equal(data.后续安排, '（没有）');
    });
});

describe('revisionPrompt', () => {
    test('有目标字数时写明范围', () => {
        const prompt = revisionPrompt('1. 位置：「……」', 6000);
        assert.ok(prompt.includes('约6000字（5400～6600字）'));
        assert.ok(prompt.endsWith('【审稿意见】\n1. 位置：「……」'));
        assert.ok(prompt.includes('第一行写章号与章名作为标题，之后只输出修改后的完整正文。'));
    });

    test('没有目标字数', () => {
        assert.ok(revisionPrompt('意见').includes('改完的篇幅和原稿大致相当。'));
    });
});
