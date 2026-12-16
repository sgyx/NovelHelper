// 续写「只用到哪里」截过的书：bookInfo 按整本认章节、贴的大纲只用到截点、每卷重编章号的书新卷从第 1 章编。
// （1.21.0 删掉「从中间改走向」和旧的「改编原作」时，从原来的 fork.test.js / fork-ref.test.js / spice.test.js 里留下的、和它们无关的部分）
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { bookInfo, composeMaterial, cutAt, cutAtChapter, cutChoices, findChapters, renumbersByVolume, seedArchive } from '../chunking.js';
import { promptSetFor } from '../plan-prompts.js';

function makeBook(chapters = 8, tag = '') {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 ${tag}风起${i}\n`;
        for (let p = 0; p < 5; p++) text += `　　林风和苏晴走在${tag}第${i}章第${p}段的山道上，说了几句话。\n`;
    }
    return text;
}

describe('bookInfo 只算到某个位置', () => {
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

describe('贴的全书大纲只用到截点', () => {
    test('起始档案和生成条目的资料都标明贴的大纲只用到截到的那一章', () => {
        assert.ok(seedArchive('全书大纲', '第12章 夜雨').includes('只用到「第12章 夜雨」为止'));
        assert.ok(!seedArchive('全书大纲').includes('只用到'), '没截过的书照旧');
        assert.equal(seedArchive(''), '');
        const material = composeMaterial({ title: '书', archive: '档', parts: [], outline: '大纲', until: '第12章 夜雨', lastChapterTitle: '第12章 夜雨' });
        assert.ok(material.includes('━━━━ 全书大纲（作者贴的整本大纲，只用到「第12章 夜雨」为止，之后的内容不算） ━━━━'));
        assert.ok(!composeMaterial({ title: '书', archive: '档', parts: [], outline: '大纲' }).includes('只用到'));
    });
});

describe('每卷重编章号的书：新卷从第 1 章编', () => {
    const volumes = `第一卷 旧事\n${makeBook(6, '甲')}第二卷 新篇\n${makeBook(6, '乙')}第三卷 远行\n${makeBook(6, '丙')}`;

    test('卷标题后章号回到 1：认作重编', () => {
        assert.equal(renumbersByVolume(findChapters(volumes)), true);
        assert.equal(bookInfo(volumes).renumbered, true);
    });

    test('分卷但章号连着编、或者不分卷：不算重编', () => {
        let text = '';
        let n = 1;
        for (const name of ['第一卷 旧事', '第二卷 新篇']) {
            text += `${name}\n`;
            for (let i = 0; i < 4; i++, n++) text += `第${n}章 风起${n}\n　　正文。\n`;
        }
        assert.equal(renumbersByVolume(findChapters(text)), false);
        assert.equal(bookInfo(makeBook(8)).renumbered, false);
    });

    test('「第一卷 第三章」写在一行的也认得', () => {
        let text = '';
        for (const v of ['一', '二']) for (let i = 1; i <= 4; i++) text += `第${v}卷 第${i}章 标题\n　　正文。\n`;
        assert.equal(renumbersByVolume(findChapters(text)), true);
    });

    test('截在第一卷里：按整本认，新写的一卷照原作的编法也从第 1 章起', () => {
        const first = cutChoices(volumes, '4').choices[0];
        const info = bookInfo(volumes, { end: first.end });
        assert.equal(info.renumbered, true);
        assert.equal(info.lastVolume, 1);
    });

    test('卷标题前的序章、番外没有章号，不打断判断', () => {
        const text = `楔子\n　　开头。\n${volumes}`;
        assert.equal(renumbersByVolume(findChapters(text)), true);
    });
});

describe('续写讨论的规划提示词', () => {
    test('续写讨论用后续卷那套，卷对话不给', () => {
        assert.equal(promptSetFor({ cards: [], role: 'discussion', continuation: { title: 'x' } }), 'extend');
        assert.equal(promptSetFor({ cards: [], volume: 3, continuation: { title: 'x' } }), null);
    });
});

/** 截断用的书：第 5 章里有一段洞房（原句截断的用例要用到） */
function makeCutBook(chapters = 8) {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 风起\n`;
        for (let p = 0; p < 5; p++) text += `　　林风和苏晴走在第${i}章第${p}段的山道上，说了几句话。\n`;
        if (i === 5) text += '　　当夜两人拜堂成亲，入了洞房。红烛摇曳，一夜无话。\n　　翌日清晨，苏晴早早起身。\n';
    }
    return text;
}

describe('续写只用到第几章', () => {
    test('按标题章号截，取到下一个标题之前', () => {
        const text = makeCutBook();
        const result = cutAtChapter(text, 3);
        assert.equal(result.title, '第3章 风起');
        assert.ok(result.text.includes('第3章第4段'));
        assert.ok(!result.text.includes('第4章'));
        assert.ok(result.text.endsWith('\n'));
        assert.equal(result.repeated, false);
    });

    test('找不到、没章节时报错；章号重复时提醒', () => {
        assert.ok(cutAtChapter(makeCutBook(), 99).error);
        assert.ok(cutAtChapter('没有章节的一段话', 1).error);
        const twice = `${makeCutBook(5)}第二卷 新篇\n${makeCutBook(5)}`;
        assert.equal(cutAtChapter(twice, 2).repeated, true);
    });
});

describe('续写只用到哪里（按位置截）', () => {
    // 两卷，章号每卷从 1 重编
    const twoVolumes = () => `第一卷 旧事\n${makeCutBook(5)}第二卷 新篇\n${makeCutBook(6).replace('一夜无话', '一夜长谈')}`;

    test('章号：截到这一章末尾，和按章截的结果一字不差（旧进度的指纹不变）', () => {
        const text = makeCutBook();
        const { choices } = cutChoices(text, '3');
        assert.equal(choices.length, 1);
        assert.equal(choices[0].how, 'chapter');
        assert.equal(choices[0].title, '第3章 风起');
        assert.equal(cutAt(text, choices[0].end), cutAtChapter(text, 3).text);
    });

    test('分卷后章号重编：每一卷的那一章各列一条，带上卷名', () => {
        const text = twoVolumes();
        const { choices } = cutChoices(text, '2');
        assert.deepEqual(choices.map(choice => choice.title), ['第一卷 旧事 · 第2章 风起', '第二卷 新篇 · 第2章 风起']);
        assert.ok(choices[0].end < choices[1].end);
        assert.ok(cutAt(text, choices[1].end).includes('第二卷 新篇'));
    });

    test('章名里的字、粘贴的一句原文：都截到那一章末尾', () => {
        const text = twoVolumes();
        const sentence = cutChoices(text, '一夜长谈');
        assert.equal(sentence.choices.length, 1);
        assert.equal(sentence.choices[0].how, 'sentence');
        const cut = cutAt(text, sentence.choices[0].end);
        assert.ok(cut.includes('一夜长谈'));
        assert.ok(!cut.includes('第6章'));
        assert.ok(cut.endsWith('苏晴早早起身。\n'));
        assert.equal(cutChoices(text, '风起').choices.length, 11);
    });

    test('标点、空格对不上的原句也找得到', () => {
        const text = makeCutBook();
        const { choices } = cutChoices(text, '当夜两人 拜堂成亲 入了洞房！红烛摇曳');
        assert.equal(choices.length, 1);
        assert.equal(choices[0].title, '第5章 风起');
    });

    test('百分比：落在卷标题上时截到卷标题之前，不留一个空的卷标题', () => {
        const text = twoVolumes();
        const volumeAt = text.indexOf('第二卷 新篇');
        const percent = Math.ceil(((volumeAt + 2) / text.length) * 1000) / 10;
        const { choices } = cutChoices(text, `${percent}%`);
        assert.equal(choices[0].how, 'percent');
        assert.equal(choices[0].end, volumeAt);
        assert.ok(!cutAt(text, choices[0].end).includes('第二卷'));
    });

    test('认不出章节的书：章号报错，原句截到那一段末尾', () => {
        const text = '　　第一段说了些话。\n　　第二段里他终于开口了。\n　　第三段。\n';
        assert.ok(cutChoices(text, '3').error);
        const { choices } = cutChoices(text, '终于开口');
        assert.equal(cutAt(text, choices[0].end), '　　第一段说了些话。\n　　第二段里他终于开口了。\n');
        assert.match(choices[0].title, /^「第二段里他终于开口了。」这一段$/);
    });

    test('截到最后一章就是全书原文，不多一个换行', () => {
        const text = makeCutBook().trimEnd();
        const { choices } = cutChoices(text, '8');
        assert.equal(cutAt(text, choices[0].end), text);
    });

    test('找不到时报错；空输入什么都不返回', () => {
        assert.ok(cutChoices(makeCutBook(), '没有这句话').error);
        assert.deepEqual(cutChoices(makeCutBook(), '  '), { choices: [] });
    });
});
