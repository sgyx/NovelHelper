// 1.20.2：正文开头把章名再写一两遍的 txt（网上下载的常见），重复的那几行不算新的一章。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { bookInfo, cutChoices, findChapters, makeChunks, tailStart } from '../chunking.js';

const body = n => `　　这是第${n}章的正文，萧炎走在山道上。\n　　又是一段正文。\n`;

function book(heading) {
    let text = '';
    for (let i = 1; i <= 8; i++) text += heading(i) + body(i);
    return text;
}

describe('章名在正文开头重写的行不算新的一章', () => {
    test('标题下面缩进着同一个标题（带【第一更！】这类注、空格多少不同）', () => {
        const text = book(i => `第${i}章  风起${i} 【第一更！】\n\n    第${i}章 风起${i}\n\n`);
        const chapters = findChapters(text);
        assert.equal(chapters.length, 8);
        assert.ok(chapters.every(c => !/^\s/.test(text[c.pos])), '留下的是顶格的那一行');
    });

    test('连着重写两遍、末尾多个句点、标点不一样', () => {
        const text = book(i => `第${i}章 测验，神秘人！\n\n    第${i}章 测验 神秘人.\n\n    第${i}章测验。神秘人\n\n`);
        assert.equal(findChapters(text).length, 8);
    });

    test('重写那行的章号写错了，但章名一样', () => {
        const text = book(i => `第${i + 100}章 搜寻${i}\n\n    第${i + 50}章搜寻${i}\n\n`);
        assert.deepEqual(findChapters(text).map(c => c.number), [101, 102, 103, 104, 105, 106, 107, 108]);
    });

    test('中间夹着带书名的重写行也算', () => {
        const text = book(i => `第${i}章 加老${i}\n\n    斗破苍穹  第${i}章  加老${i}\n\n    第${i}章加老${i}\n\n`);
        assert.equal(findChapters(text).length, 8);
    });

    test('中间有正文、或者上一个是卷标题的，照常算', () => {
        // 两章同名但中间有正文：都是章
        const text = book(i => `第${i}章 同名\n`);
        assert.equal(findChapters(text).length, 8);
        const volumes = `第一卷 开端\n第一章 开端\n${body(1)}${book(i => `第${i + 1}章 风起\n`)}`;
        const found = findChapters(volumes);
        assert.equal(found[0].volume, 1);
        assert.equal(found[1].number, 1);
    });

    test('正文里提到同一个章号的句子不算重写行：两章同名时照样分开', () => {
        let text = '';
        for (let i = 1; i <= 8; i++) text += `第${i}章 风起\n　　林风和苏晴走在第${i}章第1段的山道上，说了几句话。\n`;
        assert.equal(findChapters(text).length, 8);
    });

    test('只有章号的标题后面紧跟下一章（空章）不当重复', () => {
        let text = '';
        for (let i = 1; i <= 8; i++) text += `第${i}章\n\n${i === 3 ? '' : body(i)}`;
        assert.equal(findChapters(text).length, 8);
    });

    test('按章号截截在整章末尾，不会只截到标题那一行；最后几章、切段都按真正的章算', () => {
        const text = book(i => `第${i}章 风起${i}\n\n    第${i}章 风起${i}\n\n`);
        const choices = cutChoices(text, '3').choices;
        assert.equal(choices.length, 1);
        assert.ok(text.slice(0, choices[0].end).includes('这是第3章的正文'));
        assert.equal(bookInfo(text).chapterCount, 8);
        assert.equal(text.slice(tailStart(text, 2)).match(/^第\d+章/m)[0], '第7章');
        for (const chunk of makeChunks(text, 300)) assert.ok(!/^\s+第\d+章/.test(text.slice(chunk.start)), '段不从重写的那行开始');
    });
});
