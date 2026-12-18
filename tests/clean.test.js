// clean.js（去思考过程 / 格式外壳）与 textfilter.js 里不依赖酒馆正则引擎的部分。
// 测试里不调用 loadRegexEngine，正则引擎状态是 'missing'，管线只走内置清理。
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { cleanModelOutput, emptyReason } from '../clean.js';
import { stripHtml, regexStatus, messageText, tailText, filterOutput, latestChapterReply } from '../textfilter.js';

describe('cleanModelOutput', () => {
    test('成对的思考标签整段删，不区分大小写', () => {
        assert.equal(cleanModelOutput('<think>先想想{花括号}</think>\n{"updates":[]}'), '{"updates":[]}');
        assert.equal(cleanModelOutput('<THINKING>x</THINKING>正文'), '正文');
        assert.equal(cleanModelOutput('<思考>中文标签</思考>正文<reasoning>r</reasoning>'), '正文');
    });

    test('开头被吃掉、只剩结束标记的：删到最后一个结束标记', () => {
        assert.equal(cleanModelOutput('思考写了一半</think>\n正式回答'), '正式回答');
    });

    test('开头有开始标记却没结束（被截断）：全部删掉', () => {
        assert.equal(cleanModelOutput('  <think>一直在想，没写完'), '');
    });

    test('正文中间没闭合的开始标记不动', () => {
        assert.equal(cleanModelOutput('正文<think>残留'), '正文<think>残留');
    });

    test('额外的成对分隔符（酒馆推理格式）', () => {
        assert.equal(cleanModelOutput('<|begin|>推理<|end|>回答', [['<|begin|>', '<|end|>']]), '回答');
        assert.equal(cleanModelOutput('回答', [['', '']]), '回答', '空分隔符忽略');
    });

    test('HTML 注释去掉；<content> 外壳只取里面（多个取最后一个）', () => {
        assert.equal(cleanModelOutput('<!-- 状态栏 -->\n<content>正文一</content>\n<content>正文二</content>尾巴'), '正文二');
    });

    test('keepShell 时不剥 <content>（【定稿资料】常写在外面）', () => {
        assert.equal(cleanModelOutput('<content>正文</content>\n【定稿资料】', [], { keepShell: true }), '<content>正文</content>\n【定稿资料】');
    });

    test('空值', () => {
        assert.equal(cleanModelOutput(null), '');
    });
});

describe('stripHtml', () => {
    test('块级卡片整块删，行内标签只去标签', () => {
        const text = '正文第一段<br>第二段\n<div class="status"><span>HP 100</span></div>\n<b>加粗</b>&nbsp;结束';
        assert.equal(stripHtml(text), '正文第一段\n第二段\n\n加粗 结束');
    });

    test('不同名的嵌套块整块去掉', () => {
        assert.equal(stripHtml('前<details><div>内</div>外</details>后'), '前后');
    });

    test('嵌套的同名块也去干净（连同外层块里的数值）', () => {
        assert.equal(stripHtml('前<div class="card"><div>HP</div>数值 100</div>后'), '前后');
    });

    test('中文尖括号内容是正文，不能删', () => {
        assert.equal(stripHtml('<系统提示>任务完成</系统提示>'), '<系统提示>任务完成</系统提示>');
    });

    test('多余空行压成一个', () => {
        assert.equal(stripHtml('甲\n\n\n\n乙'), '甲\n\n乙');
        assert.equal(stripHtml(null), '');
    });
});

const context = (chat = []) => ({ chat, extensionSettings: {}, powerUserSettings: { reasoning: { prefix: '<|r|>', suffix: '<|/r|>' } } });

describe('textfilter（没有正则引擎）', () => {
    test('没加载正则引擎时状态是 missing', () => {
        assert.equal(regexStatus(context()), 'missing');
    });

    test('messageText：AI 消息去思考、去 HTML、去【定稿资料】；用户消息只去思考', () => {
        const ai = { mes: '<|r|>推理<|/r|><think>想</think>第5章 夜探\n<div>状态栏</div>\n林远翻墙。\n\n【定稿资料】\n【剧情状态】甲' };
        assert.equal(messageText(context(), ai), '第5章 夜探\n\n林远翻墙。');
        assert.equal(messageText(context(), { is_user: true, mes: '<think>x</think><b>保留标签</b>' }), '<b>保留标签</b>');
    });

    test('tailText：从原始消息取【定稿资料】，不剥 <content> 外壳', () => {
        const message = { mes: '<content>第5章\n正文</content>\n【定稿资料】\n【剧情状态】林远在阁中。' };
        assert.equal(tailText(context(), message), '【剧情状态】林远在阁中。');
        assert.equal(tailText(context(), { is_user: true, mes: '【定稿资料】x' }), null);
        assert.equal(tailText(context(), null), null);
    });

    test('filterOutput：JSON 任务只做基础清理（不去 HTML）', () => {
        assert.equal(filterOutput(context(), '<think>x</think>{"a":"<b>b</b>"}', { json: true }), '{"a":"<b>b</b>"}');
        assert.equal(filterOutput(context(), '<think>x</think>甲<b>乙</b>'), '甲乙');
    });

    test('latestChapterReply：找最近一条正文回复，跳过排纲回复、用户和隐藏消息', () => {
        const chat = [
            { mes: '第4章 结怨\n正文四' },
            { mes: '第5章 夜探\n正文五（初稿）' },
            { mes: '第5章 夜探\n正文五（改稿）\n【定稿资料】\n【剧情状态】甲' },
            { is_system: true, mes: '第6章 隐藏的' },
            { mes: '第6章｜受罚\n必达｜被罚面壁' },
            { mes: '第6章\n必达｜被罚面壁' },
            { is_user: true, mes: '第7章 用户写的' },
        ];
        const found = latestChapterReply(context(chat));
        assert.deepEqual(found, { text: '第5章 夜探\n正文五（改稿）', number: 5, index: 2, tail: '【剧情状态】甲' });
        assert.equal(latestChapterReply(context(chat), 4).index, 0);
        assert.equal(latestChapterReply(context(chat), 9), null);
        assert.equal(latestChapterReply(context([])), null);
    });

    test('回写正文指令的回复：标题前的预设前缀、没写标题都能认，聊天回复不受影响', () => {
        const ask = '按【本卷大纲·写作进度】里的当前章节卡写第3章 雨夜。第一行写章号与章名作为标题，之后只输出正文。';
        const body = '　　雨下了一整夜。'.repeat(30);
        const chat = [
            { mes: `第2章 旧事\n${body}` },
            { is_user: true, mes: ask },
            { mes: `<span>时间：子时</span>\n<span>地点：客栈</span>\n<span>天气：雨</span>\n<span>好感：60</span>\n\n第3章 雨夜\n${body}` },
        ];
        assert.equal(messageText(context(chat), chat[2]), `第3章 雨夜\n${body}`);
        assert.equal(latestChapterReply(context(chat)).number, 3);
        chat[2] = { mes: body };
        assert.equal(latestChapterReply(context(chat)).number, 3);
        // 指令和回复都被定稿隐藏了也照样认
        chat[1] = { ...chat[1], is_system: true };
        assert.equal(latestChapterReply(context(chat)).number, 3);
        // 之后聊一句，回复不是正文：不认，最近一章还是第 3 章
        chat.push({ is_user: true, mes: '第3章写得怎么样？' }, { mes: '第3章写得不错，建议把雨夜那段写细。' });
        assert.equal(latestChapterReply(context(chat)).index, 2);
        // 按意见修改：指令只说「本章」，按指令之前那一章算
        chat.push({ is_user: true, mes: '按下面的审稿意见修改本章。第一行写章号与章名作为标题，之后只输出修改后的完整正文。' }, { mes: body });
        assert.equal(latestChapterReply(context(chat)).index, 6);
        assert.equal(latestChapterReply(context(chat)).number, 3);
    });

    test('messageText 传下标：和不传时结果一样；下标对不上这条消息时照旧自己去找', () => {
        const ask = '按【本卷大纲·写作进度】里的当前章节卡写第3章 雨夜。第一行写章号与章名作为标题，之后只输出正文。';
        const body = '　　雨下了一整夜。'.repeat(30);
        const chat = [{ mes: `第2章 旧事\n${body}` }, { is_user: true, mes: ask }, { mes: body }];
        const ctx = context(chat);
        const plain = messageText(ctx, chat[2]);
        assert.ok(plain.startsWith('第3章'), '没写标题的正文按指令补上了章号');
        assert.equal(messageText(ctx, chat[2], 2), plain);
        assert.equal(messageText(ctx, chat[2], 0), plain, '传错的下标不能让它按别的位置认章');
        assert.equal(messageText(ctx, chat[2], 'x'), plain);
    });
});

describe('emptyReason：清理后没正文时是哪一种', () => {
    test('开始标记没结束（思考写到一半停了）算截断', () => {
        assert.equal(emptyReason('<think>一直在想，没写完'), 'cut');
        assert.equal(emptyReason('<think>想完了</think>\n<thinking>又开始想'), 'cut', '前一段闭合、后一段没闭合');
        assert.equal(emptyReason('<|begin|>推理到一半', [['<|begin|>', '<|end|>']]), 'cut', '酒馆推理格式的分隔符');
    });

    test('思考闭合了、后面没写正文', () => {
        assert.equal(emptyReason('<think>想完了</think>\n'), 'thinking');
        assert.equal(emptyReason('开头被吃掉</think>'), 'thinking');
        assert.equal(emptyReason('<think>想完了</think><!-- 状态栏 --><content></content>'), 'thinking', '只剩注释和空外壳');
    });

    test('内置清理后还有字，是后面的步骤清空的', () => {
        assert.equal(emptyReason('<think>想完了</think>正文'), 'filtered');
        assert.equal(emptyReason('<div>整段包在卡片里</div>'), 'filtered');
    });
});

import { textReader } from '../textfilter.js';
import { test as readerTest } from 'node:test';
import readerAssert from 'node:assert/strict';

readerTest('textReader：和逐条 messageText 结果一样，同一条消息只算一次', () => {
    const ask = '按【本卷大纲·写作进度】里的当前章节卡写第3章 雨夜。第一行写章号与章名作为标题，之后只输出正文。';
    const body = '　　雨下了一整夜。'.repeat(30);
    const chat = [{ mes: `第2章 旧事\n${body}` }, { is_user: true, mes: ask }, { mes: body }, { mes: '<think>想想</think>第3章 雨夜\n正文' }];
    const ctx = { chat, extensionSettings: {}, powerUserSettings: { reasoning: {} } };
    const read = textReader(ctx);
    for (const message of chat) readerAssert.equal(read(message), messageText(ctx, message));
    readerAssert.equal(read(chat[2]), read(chat[2]));
});
