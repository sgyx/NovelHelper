import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { attachedMessages, discussionTranscript, splitDigest, futurePlan, buildReviewRequest, reviewContext, reviewLength, revisionPrompt, REVIEW_INSTRUCTIONS } from '../discussion.js';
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
        assert.ok(plan.text.startsWith('【全书总纲·各卷计划】\n第一卷：入门'));
        assert.ok(!plan.text.includes('【未来剧情规划】'));
        assert.ok(plan.text.includes('【本卷后续章节卡】\n第5章 夜探｜必达：潜入藏经阁｜收章：被发现\n第6章｜必达：被罚面壁｜收章：偶得秘籍'));
        assert.deepEqual(plan.sources, ['潜入藏经阁', '被发现', '藏经阁内交手', '被罚面壁', '偶得秘籍']);
        assert.equal(plan.cards, 2);
        assert.equal(plan.hasOutline, true);
        assert.equal(plan.setting, '');
    });

    test('全书设定（第一卷之前）单独完整给出；已写完的卷不带，本卷及以后带', () => {
        const head = `全书主线：架空历史。\n【被改变的历史事件】1931 年某事件不会发生。${'时间线。'.repeat(20000)}`;
        const book = novelBook({ outline: `${head}\n\n## 第1卷：留学\n已写完的第一卷\n\n## 第2卷：股市\n本卷计划\n\n## 第3卷：崩盘\n后面的计划` });
        const plan = futurePlan(book, { volume: 2, cards: [] }, 1);
        assert.equal(plan.setting, head, '8 万字的设定原样带上，不截');
        assert.ok(plan.setting.includes('1931 年某事件不会发生'));
        assert.ok(plan.text.startsWith('【全书总纲·本卷及以后的计划】\n## 第2卷：股市'));
        assert.ok(plan.text.includes('## 第3卷：崩盘'));
        assert.ok(!plan.text.includes('已写完的第一卷'));
        assert.ok(!plan.text.includes('被改变的历史事件'), '设定不再混在后续安排里');
    });

    test('太长的截断并注明；没分卷的总纲整份当后续安排，并说明里面的设定也算数', () => {
        const long = futurePlan(novelBook({ outline: `${'设'.repeat(105000)}\n\n## 第1卷\n计划` }), { volume: 1, cards: [] }, null);
        assert.ok(long.setting.endsWith('……（后面还有，没带）'));
        assert.equal(long.setting.length, 100000 + '\n……（后面还有，没带）'.length);
        assert.equal(long.settingCut, 5000);
        const flat = futurePlan(makeBook([{ comment: '全书总纲', content: '纲'.repeat(30000) }]), null, null);
        assert.equal(flat.setting, '');
        assert.ok(flat.text.startsWith('【全书总纲】（没有分卷，已写完的部分也在里面，只看还没写到的部分；里面写的全书设定和对历史的改动同样算本书设定）'));
        assert.ok(flat.text.endsWith('……（后面还有，没带）'));
    });

    test('chapter 为 null 时不带章节卡；没有总纲也没有卡时为空', () => {
        assert.equal(futurePlan(makeBook([]), volume, null).text, '');
        assert.deepEqual(futurePlan(makeBook([]), undefined, 1), { text: '', setting: '', settingCut: 0, sources: [], cards: 0, hasOutline: false });
    });
});

describe('reviewContext：审稿的衔接资料', () => {
    const reply = (number, body) => ({ is_user: false, mes: `第${number}章 标题${number}\n${body}` });
    const volume = {
        cards: [{ number: 1, title: '一' }, { number: 2, title: '二' }, { number: 3, title: '三' }, { number: 4, title: '四' }, { number: 5, title: '五' }],
        summaries: { 1: '甲入城', 2: '甲遇乙', 3: '乙离开' },
        archivedThrough: 3, startedThrough: 0, previousEnding: '上一卷的结尾原文',
    };

    test('上一章结尾取本对话里上一章的最后一版，不带标题行', () => {
        const chat = [reply(3, '旧版第三章'), { is_user: true, mes: '按意见修改' }, reply(3, '第三章改后版本，结尾停在门口。')];
        const context = reviewContext({ chat, volume, number: 4 });
        assert.equal(context.previousEnding, '第三章改后版本，结尾停在门口。');
        assert.equal(context.pending, '');
    });

    test('本卷第一章：上一章在上一卷对话里，用开卷时带过来的结尾', () => {
        assert.equal(reviewContext({ chat: [], volume, number: 1 }).previousEnding, '上一卷的结尾原文');
        // 不是第一章、对话里又找不到上一章的，不瞎拿
        assert.equal(reviewContext({ chat: [], volume, number: 3 }).previousEnding, '');
    });

    test('前几章摘要只取本章之前的', () => {
        const context = reviewContext({ chat: [], volume, number: 3 });
        assert.equal(context.recent, '第1章 一：甲入城\n第2章 二：甲遇乙');
    });

    test('攒章定稿：带上定稿之后、本章之前写完的章节，并写明剧情状态停在哪', () => {
        const chat = [reply(3, '三'), reply(4, '第四章：乙回来了。'), reply(5, '第五章正文')];
        const context = reviewContext({ chat, volume, number: 5 });
        assert.deepEqual(context.pendingChapters, [4]);
        assert.ok(context.pending.startsWith('剧情状态只更新到第 3 章，下面这几章已经写完、还没定稿'));
        assert.ok(context.pending.includes('【第4章】\n第四章：乙回来了。'));
        assert.ok(!context.pending.includes('第五章正文'), '本章不算');
    });

    test('未定稿的章节太长：从近到远取，远的截掉前面', () => {
        const long = { ...volume, archivedThrough: 1 };
        const chat = [reply(2, '远'.repeat(10000)), reply(3, '近'.repeat(10000))];
        const context = reviewContext({ chat, volume: long, number: 4 });
        assert.deepEqual(context.pendingChapters, [2, 3]);
        assert.ok(context.pending.includes('近'.repeat(10000)));
        assert.ok(context.pending.includes('……（前面省略）'));
    });

    test('认不出章号时什么都不带', () => {
        assert.deepEqual(reviewContext({ chat: [], volume, number: null }), { previousEnding: '', recent: '', pending: '', pendingChapters: [] });
    });

    test('写进审稿请求', () => {
        const data = JSON.parse(buildReviewRequest(novelBook(), '正文', '卡', [], '', { previousEnding: '门口', recent: '第1章：甲', pending: '剧情状态只更新到第 1 章' }).user);
        assert.equal(data.上一章结尾, '门口');
        assert.equal(data.本卷前几章摘要, '第1章：甲');
        assert.equal(data.还没定稿的章节, '剧情状态只更新到第 1 章');
        const bare = JSON.parse(buildReviewRequest(novelBook(), '正文', '卡').user);
        assert.ok(!('上一章结尾' in bare) && !('还没定稿的章节' in bare));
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
        assert.ok(!('全书设定与时间线' in data));
        const withSetting = JSON.parse(buildReviewRequest(novelBook(), '正文', '卡', [], '', { setting: '【被改变的历史事件】某事不会发生' }).user);
        assert.equal(withSetting.全书设定与时间线, '【被改变的历史事件】某事不会发生');
        assert.ok(Object.keys(withSetting).indexOf('全书设定与时间线') < Object.keys(withSetting).indexOf('章节卡'));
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

describe('reviewLength：审稿的字数插件数好给模型', () => {
    const body = '第1卷第10章 华尔街的牛市泡沫\n\n' + '卓逸之放下咖啡杯，起身走到柜台前。\n\n'.repeat(200);
    const card = '章号｜第10章\n必达｜下单\n字数｜约3400字\n收章｜格利希';

    test('数正文（不算标题行和空白），和章节卡的字数比', () => {
        const length = reviewLength(body, card);
        assert.equal(length.count, 3400);
        assert.equal(length.words, 3400);
        assert.equal(length.text, '本章正文实测 3400 字（插件数的：不算空白和章号标题行），章节卡要求约 3400 字，在范围内。');
    });

    test('多出一成七：标超出；没写字数的卡照样给实测', () => {
        const longer = body + '多'.repeat(578);
        const length = reviewLength(longer, card);
        assert.equal(length.count, 3978);
        assert.ok(length.text.endsWith('章节卡要求约 3400 字，超出 17%（只查偏短，长了不算问题）。'));
        assert.equal(length.check.under, false);
        assert.ok(reviewLength(body.slice(0, 2600), card).text.includes('少 '));
        assert.ok(!reviewLength(body.slice(0, 2600), card).text.includes('长了不算'));
        assert.equal(reviewLength(body, '必达｜下单').text, '本章正文实测 3400 字（插件数的：不算空白和章号标题行），章节卡没写目标字数。');
    });

    test('审稿只查偏短：长了不提、不建议压缩；补的地方不用从别处删', () => {
        assert.ok(REVIEW_INSTRUCTIONS.includes('只查偏短：实测比章节卡的字数少一成半以上算一个问题'));
        assert.ok(REVIEW_INSTRUCTIONS.includes('正文比章节卡长不算问题，不提篇幅，也不要建议删减压缩'));
        assert.ok(REVIEW_INSTRUCTIONS.includes('要补的地方直接说补什么，不用从别处删出篇幅'));
        assert.ok(!REVIEW_INSTRUCTIONS.includes('从哪里删出篇幅'));
    });

    test('写进审稿请求；指令要求以实测为准、不报分场字数', () => {
        const data = JSON.parse(buildReviewRequest(makeBook([]), body, card).user);
        assert.ok(data.篇幅.startsWith('本章正文实测 3400 字'));
        assert.ok(REVIEW_INSTRUCTIONS.includes('以请求里「篇幅」一栏的实测字数为准，不要自己数或估算'));
        assert.ok(REVIEW_INSTRUCTIONS.includes('不要写某一场、某一段有多少字'));
    });
});

describe('revisionPrompt', () => {
    test('原稿偏短：要求补足到范围内', () => {
        const prompt = revisionPrompt('1. 位置：「……」', 6000, 4800);
        assert.ok(prompt.includes('原稿约4800字，比章节卡的约6000字短，改完全章要补足到5400～6600字'));
        assert.ok(prompt.includes('不加新事件，不改收章点'));
        assert.ok(prompt.endsWith('【审稿意见】\n1. 位置：「……」'));
        assert.ok(prompt.includes('第一行写章号与章名作为标题，之后只输出修改后的完整正文。'));
    });

    test('原稿不短（包括更长）：不设上限，也不要求从别处删', () => {
        for (const count of [5400, 6000, 9000, null]) {
            const prompt = revisionPrompt('意见', 6000, count);
            assert.ok(prompt.includes('意见要补的地方直接补，不用从别处删'), String(count));
            assert.ok(!prompt.includes('控制在'));
            assert.ok(!prompt.includes('补足'));
        }
    });

    test('改稿守住：全章统一改、新写的不编细节、书里设定优先、存疑写笼统、前后道具动作接得上', () => {
        const prompt = revisionPrompt('意见', 6000, 6000);
        assert.ok(prompt.includes('不要顺手润色'));
        assert.ok(prompt.includes('全章提到的地方一起改'));
        assert.ok(prompt.includes('只写有把握的；拿不准的写得笼统些，不要为了显得具体编造细节'));
        assert.ok(prompt.includes('意见里点名的具体事实也要先想一想对不对'));
        assert.ok(prompt.includes('不要把作者有意这样写的设定改回现实常识、真实历史或同类作品的惯例'));
        assert.ok(prompt.includes('核心设定、人物条目里写的，以及审稿意见里引用的本书设定'));
        assert.ok(!prompt.includes('全书总纲开头'), '改稿模型看不到总纲开头，不拿它当依据');
        assert.ok(prompt.includes('意见标了「存疑」的：不要换成另一个具体说法'));
        assert.ok(prompt.includes('书里写明的设定不算存疑，照书里写'));
        assert.ok(prompt.includes('前一句递出的是什么，后一句推辞、接过的就是什么'));
        assert.ok(prompt.indexOf('前后一致') < prompt.indexOf('第一行写章号'));
    });

    test('审稿分必查和次查；设定按「以现实为底的部分 / 书里自造的部分」核对，任何题材都套得上', () => {
        const text = REVIEW_INSTRUCTIONS;
        assert.ok(text.includes('审稿的标准是本书自己的设定和计划，不是同类作品的惯例'));
        assert.ok(!text.includes('审稿只守两条线'), '开头不再和后面的查项打架');
        assert.ok(text.indexOf('必查四项') < text.indexOf('次查两项'));
        assert.ok(text.includes('书里写明的设定（作品设定、全书设定与时间线、本书正文要求、人物条目）优先于现实常识、真实历史和同类作品的惯例'));
        assert.ok(text.includes('书中以现实为底的部分（真实的地理、历史、科技、社会常识），按现实和正文所在的时间点核对'));
        assert.ok(text.includes('书里自己造的部分（体系、种族、超自然规则、虚构的地理和历史），按书里已有的设定核对'));
        assert.ok(text.includes('都查内部尺度前后一致：实力和等级') && text.includes('钱和物价，距离和赶路时间，时间流逝'));
        assert.ok(text.includes('用语符合书里世界的时代感'));
        assert.ok(text.includes('拿不准的（包括分不清是不是作者有意这样设定的）标「存疑」'));
        assert.ok(!text.includes('罢工'), '不放某一本书的例子');
    });

    test('审稿新增人物、衔接、重复、攒章、常见毛病几项', () => {
        const text = REVIEW_INSTRUCTIONS;
        assert.ok(text.includes('称呼按人物条目里的「称呼」和此刻的关系'));
        assert.ok(text.includes('人物不为推动剧情做出不合自身认知和处境的事'));
        assert.ok(text.includes('单一视角的书里不写其他人物的内心'));
        assert.ok(text.includes('开头接不接得上「上一章结尾」'));
        assert.ok(text.includes('和「本卷前几章摘要」比，有没有重复已经写过的情节'));
        assert.ok(text.includes('这几章里发生的变化以它们为准，不算和剧情状态矛盾'));
        assert.ok(text.includes('同样的句式、比喻、动作描写反复出现'));
        assert.ok(text.includes('不要替作者编具体事实'));
        assert.ok(text.includes('写明全章提到的地方一起改'));
    });

    test('「全书设定与时间线」里的暗线也不许复述进意见', () => {
        assert.ok(REVIEW_INSTRUCTIONS.includes('以及「全书设定与时间线」里标注「未揭示」「读者未知」的暗线和真相，都不要复述进意见'));
    });

    test('没有目标字数', () => {
        assert.ok(revisionPrompt('意见').includes('改完的篇幅和原稿大致相当。'));
    });
});
