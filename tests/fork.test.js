// 从中间改走向（续写的第三种用途）的纯逻辑：分岔点定位、按分岔点分段、原作后文、讨论素材、模板选择。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    FORK_HEAD, FORK_PLAN_NOTE, bookInfo, composeMaterial, cutAt, cutChoiceAt, cutChoices, findChapters, forkAfterInstructions,
    forkAfterText, forkMessage, forkParts, makeChunks, searchOutlines,
} from '../chunking.js';
import { PLAN_PROMPT_SETS, firstBlank, promptSetFor } from '../plan-prompts.js';
import { chatTitle } from '../chatname.js';

function makeBook(chapters = 8, tag = '') {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 ${tag}风起${i}\n`;
        for (let p = 0; p < 5; p++) text += `　　林风和苏晴走在${tag}第${i}章第${p}段的山道上，说了几句话。\n`;
    }
    return text;
}

describe('分岔点：定位与章节信息', () => {
    test('cutChoiceAt：传段首前一个字，截在上一章末尾，正好是段的边界', () => {
        const text = makeBook(12);
        const chapters = findChapters(text);
        const fifth = chapters[4];
        const choice = cutChoiceAt(text, fifth.pos - 1);
        assert.equal(choice.end, fifth.pos);
        assert.equal(choice.title, '第4章 风起4');
        assert.equal(choice.how, 'position');
        // 和按章号找到的是同一处
        assert.equal(cutChoices(text, '4').choices[0].end, choice.end);
    });

    test('bookInfo 的 end：章节在整本上认，分岔点很靠前（前面不到 5 个标题）也认得出最后一章', () => {
        const text = makeBook(12);
        const end = findChapters(text)[3].pos;
        const short = cutAt(text, end);
        assert.equal(bookInfo(short).lastChapterTitle, '', '单独拿前三章去认：不到 5 个标题，认不出');
        const info = bookInfo(text, { end });
        assert.equal(info.lastChapterTitle, '第3章 风起3');
        assert.equal(info.lastChapterNumber, 3);
        assert.equal(info.chapterCount, 3);
        assert.equal(info.chars, short.length);
        assert.ok(info.ending.includes('第3章第4段'));
        assert.ok(!info.ending.includes('第4章'));
    });

    test('bookInfo 的 end：分卷后章号重编时卷号取分岔点之前的最后一卷', () => {
        const text = `第一卷 旧事\n${makeBook(6, '甲')}第二卷 新篇\n${makeBook(6, '乙')}第三卷 远行\n${makeBook(6, '丙')}`;
        const second = cutChoices(text, '3').choices[1];
        assert.equal(second.title, '第二卷 新篇 · 第3章 乙风起3');
        const info = bookInfo(text, { end: second.end });
        assert.equal(info.lastVolume, 2);
        assert.equal(info.lastChapterNumber, 3);
        assert.equal(info.lastChapterTitle, '第3章 乙风起3');
    });
});

describe('按分岔点分段', () => {
    const parts = [
        { idx: 1, start: 0, end: 100, range: 'a', outline: '一', archive: 'A1' },
        { idx: 2, start: 100, end: 200, range: 'b', outline: '二', archive: 'A2' },
        { idx: 3, start: 200, end: 300, range: 'c', outline: '三', archive: 'A3' },
    ];

    test('落在段的边界上：没有跨分岔点的段，不用补读', () => {
        const split = forkParts(parts, 200);
        assert.deepEqual(split.before.map(p => p.idx), [1, 2]);
        assert.equal(split.straddle, null);
        assert.deepEqual(split.after.map(p => p.idx), [3]);
    });

    test('落在段中间：那一段单独拿出来（前一段的档案 + 补读那一截）', () => {
        const split = forkParts(parts, 150);
        assert.deepEqual(split.before.map(p => p.idx), [1]);
        assert.equal(split.straddle.idx, 2);
        assert.deepEqual(split.after.map(p => p.idx), [3]);
    });

    test('落在第一段里：前面没有整段，补读从开头起', () => {
        const split = forkParts(parts, 50);
        assert.deepEqual(split.before, []);
        assert.equal(split.straddle.idx, 1);
    });

    test('和 makeChunks 切出来的段配合：分岔在某段之前时正好是段的边界', () => {
        const text = makeBook(30);
        const chunks = makeChunks(text, 900);
        assert.ok(chunks.length >= 3);
        const choice = cutChoiceAt(text, chunks[2].start - 1);
        assert.equal(choice.end, chunks[2].start);
        const split = forkParts(chunks, choice.end);
        assert.equal(split.straddle, null);
        assert.equal(split.before.length, 2);
    });

    test('原作此后的走向：跨分岔点的那一段说明前半已经发生', () => {
        const after = forkAfterText(forkParts(parts, 150), '第9章 夜雨');
        assert.match(after, /^＝ 第 2 部分（b）＝（这一部分到「第9章 夜雨」为止的内容在分岔点之前，已经发生/);
        assert.match(after, /＝ 第 3 部分（c）＝\n三$/);
        assert.equal(forkAfterText(forkParts(parts, 300), 'x'), '');
    });
});

describe('改走向的资料和素材', () => {
    test('生成条目的资料：说明资料只到分岔点、后面的原作剧情不算', () => {
        const fork = composeMaterial({ title: '玉佩记', archive: '档案', parts: [], outline: '', lastChapterTitle: '第3章 下山', fork: true });
        assert.match(fork, /截至原作的「第3章 下山」/);
        assert.match(fork, /后面的原作剧情一律不算/);
        const plain = composeMaterial({ title: '玉佩记', archive: '档案', parts: [], outline: '', lastChapterTitle: '第3章 下山' });
        assert.match(plain, /截至原作最后一章（第3章 下山）/);
    });

    test('填进输入框的素材：带标题、参考说明，光标停在【想怎么改】下面', () => {
        const message = forkMessage('玉佩记', '第3章 下山', '原作后来……');
        assert.ok(message.startsWith(`${FORK_HEAD}·《玉佩记》】`));
        assert.match(message, /只是参考素材，不是定案/);
        const at = firstBlank(message);
        assert.equal(message.slice(at - '【想怎么改】\n'.length, at), '【想怎么改】\n');
        assert.ok(FORK_PLAN_NOTE.includes(FORK_HEAD));
        assert.match(forkAfterInstructions(8000), /8000 字以内/);
    });

    test('在各段大纲里搜：词多的段在前，带出含词的句子', () => {
        const parts = [
            { idx: 1, outline: '林风下山。\n遇到苏晴。' },
            { idx: 2, outline: '林风与赵虎比武，林风败。\n赵虎得意。' },
            { idx: 3, outline: '苏晴离开。' },
        ];
        const hits = searchOutlines(parts, '林风 赵虎');
        assert.deepEqual(hits.map(hit => hit.part.idx), [2, 1]);
        assert.deepEqual(hits[0].words, ['林风', '赵虎']);
        assert.deepEqual(hits[0].lines, ['林风与赵虎比武，林风败。', '赵虎得意。']);
        assert.deepEqual(searchOutlines(parts, '  '), []);
        assert.deepEqual(searchOutlines(parts, '不存在'), []);
    });
});

describe('改走向的讨论对话', () => {
    test('规划提示词用改走向那一套，其余续写讨论仍是后续卷那套', () => {
        assert.equal(promptSetFor({ cards: [], role: 'discussion', continuation: { kind: 'fork' } }), 'fork');
        assert.equal(promptSetFor({ cards: [], role: 'discussion', continuation: { title: 'x' } }), 'extend');
        assert.equal(promptSetFor({ cards: [], volume: 3, continuation: { kind: 'fork' } }), null);
        const items = PLAN_PROMPT_SETS.fork.items;
        assert.deepEqual(items.map(item => item.key), ['forkImpact', 'forkTriage', 'forkVolumes', 'forkCheck']);
        assert.match(items[1].text, /保留.*改造.*删除.*新增/s);
        // 定案里的分卷标题格式要和整理进总纲认的一致
        assert.match(items[3].text, /「## 第N卷：卷名」/);
        assert.ok(firstBlank(items[0].text) !== null);
    });

    test('对话名是「书名 改走向讨论」', () => {
        assert.equal(chatTitle({ book: '玉佩记', kind: 'fork' }), '玉佩记 改走向讨论');
    });
});
