// endmark.js（结束标记）与 archive-tail.js（正文后附带的【定稿资料】）
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { takeEnd, lastSection, END_MARK, END_RULE } from '../endmark.js';
import { splitTail, stripTail, tailRule, withTailHook, isChapterInstruction, TAIL_MARK } from '../archive-tail.js';
import { compressPrompt, expandPrompt } from '../wordcount.js';
import { revisionPrompt } from '../discussion.js';

describe('takeEnd', () => {
    test('结尾有标记 = 完整，标记去掉', () => {
        assert.deepEqual(takeEnd('【剧情状态】\n林远在山门。\n【完】'), { text: '【剧情状态】\n林远在山门。', complete: true });
    });

    test('标记后面允许跟代码块收尾、句号和空白', () => {
        assert.equal(takeEnd('正文\n【完】。\n```\n').complete, true);
        assert.equal(takeEnd('正文\n【完】').text, '正文');
    });

    test('没有标记 = 可能被截断，正文原样', () => {
        assert.deepEqual(takeEnd('【总纲修订】\n第三卷：林远下'), { text: '【总纲修订】\n第三卷：林远下', complete: false });
    });

    test('标记后面又写了一大段：不算完整，但标记照样去掉', () => {
        const result = takeEnd('甲\n【完】\n然后我又补充一段很长很长很长的说明文字。');
        assert.equal(result.complete, false);
        assert.equal(result.text, '甲\n\n然后我又补充一段很长很长很长的说明文字。');
    });

    test('多个标记都去掉，只看最后一个是否在结尾', () => {
        assert.deepEqual(takeEnd('甲【完】乙\n【完】'), { text: '甲乙', complete: true });
    });

    test('空值', () => {
        assert.deepEqual(takeEnd(null), { text: '', complete: false });
        assert.ok(END_RULE.includes(END_MARK));
    });
});

describe('lastSection', () => {
    test('几个标记里谁排在最后', () => {
        const marks = ['【卷回顾】', '【前情提要】', '【总纲修订】'];
        assert.equal(lastSection('【卷回顾】a【总纲修订】b【前情提要】c', marks), '【前情提要】');
        assert.equal(lastSection('【卷回顾】a', marks), '【卷回顾】');
        assert.equal(lastSection('没有', marks), null);
        assert.equal(lastSection(null, marks), null);
    });
});

describe('splitTail', () => {
    const body = '第5章 夜探\n\n林远翻进藏经阁。';

    test('拆出正文和定稿资料，资料里标记两边的 Markdown 符号去掉', () => {
        const reply = `${body}\n\n---\n\n**【定稿资料】**\n### 【剧情状态】\n林远在藏经阁。\n**【本章摘要】**：林远夜探。\n【变化依据】\n林远进阁｜林远翻进藏经阁。\n【完】`;
        const { body: text, tail } = splitTail(reply);
        assert.equal(text, body, '正文末尾的分隔线也去掉');
        assert.equal(tail, '【剧情状态】\n林远在藏经阁。\n【本章摘要】林远夜探。\n【变化依据】\n林远进阁｜林远翻进藏经阁。\n【完】');
    });

    test('标记后面同一行跟着别的文字', () => {
        const { tail } = splitTail(`${body}\n【定稿资料】：【剧情状态】林远在藏经阁。`);
        assert.equal(tail, '【剧情状态】林远在藏经阁。');
    });

    test('取最后一处标记；正文句子中间提到的不切', () => {
        const reply = `第5章\n他想起师父说的【定稿资料】。\n\n【定稿资料】\n【剧情状态】甲`;
        const { body: text, tail } = splitTail(reply);
        assert.equal(text, '第5章\n他想起师父说的【定稿资料】。');
        assert.equal(tail, '【剧情状态】甲');
    });

    test('漏写【定稿资料】但有行首的【剧情状态】…【本章摘要】也认', () => {
        const { body: text, tail } = splitTail(`${body}\n\n【剧情状态】\n林远在藏经阁。\n【本章摘要】\n夜探。`);
        assert.equal(text, body);
        assert.equal(tail, '【剧情状态】\n林远在藏经阁。\n【本章摘要】\n夜探。');
    });

    test('只有【剧情状态】没有【本章摘要】不切', () => {
        const reply = `${body}\n【剧情状态】林远在藏经阁。`;
        assert.deepEqual(splitTail(reply), { body: reply, tail: null });
    });

    test('没有标记时正文原样', () => {
        assert.deepEqual(splitTail(body), { body, tail: null });
        assert.deepEqual(splitTail(null), { body: '', tail: null });
        assert.equal(stripTail(`${body}\n【定稿资料】\n甲`), body);
    });
});

describe('tailRule / withTailHook / isChapterInstruction', () => {
    test('规则里带标记和字数上限', () => {
        const rule = tailRule(800);
        assert.ok(rule.startsWith(TAIL_MARK));
        assert.ok(rule.includes('约800字以内'));
        assert.ok(rule.includes('【完】'));
    });

    test('正文类指令加钩子，其余不动', () => {
        for (const prompt of [compressPrompt('本章', 9000, 6000), expandPrompt('本章', 3000, 6000), revisionPrompt('意见', 6000)]) {
            assert.equal(isChapterInstruction(prompt), true);
            const hooked = withTailHook(prompt);
            assert.ok(hooked.includes(`正文；正文全部写完后，再按${TAIL_MARK}的要求附在最后。`), hooked);
            assert.ok(!hooked.includes('之后只输出'));
        }
        const outline = '按格式排出本卷章节卡。';
        assert.equal(isChapterInstruction(outline), false);
        assert.equal(withTailHook(outline), outline);
        assert.equal(isChapterInstruction('之后只输出完整正文。'), false, '没有「第一行写章号」不算');
        assert.equal(withTailHook(null), '');
    });
});

describe('加粗、标题样式的标记', () => {
    test('takeEnd：**【完】**、### 【完】也算完整，修饰符不留在正文里', () => {
        assert.deepEqual(takeEnd('林远在山门。\n**【完】**'), { text: '林远在山门。', complete: true });
        assert.deepEqual(takeEnd('林远在山门。\n### 【完】'), { text: '林远在山门。', complete: true });
    });

    test('splitArchive：标记两边的 **、#、冒号不进剧情状态和摘要', async () => {
        const { splitArchive } = await import('../world-state.js');
        const parts = splitArchive('**【剧情状态】**\n- 林远在山门\n## 【本章摘要】：林远下山。\n**【变化依据】**：\n林远下山｜「他走下山去」');
        assert.equal(parts.state.trim(), '- 林远在山门');
        assert.equal(parts.summary, '林远下山。');
        assert.equal(parts.basis, '林远下山｜「他走下山去」');
        assert.equal(parts.marked, true);
    });

    test('splitArchive：「【剧情状态】：」同一行接内容时冒号去掉', async () => {
        const { splitArchive } = await import('../world-state.js');
        assert.equal(splitArchive('【剧情状态】：林远在山门').state, '林远在山门');
    });
});
