// 1.20.0 改走向的后续：原作后文参考条目（排纲时调出）、方式 B 的改走向、每卷重编章号时新卷从第 1 章编。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    FORK_REF_LINE, bookInfo, composeMaterial, cutChoices, findChapters, forkOutlineInstructions, forkRefContent, renumbersByVolume,
    seedArchive, withPlanForkRef,
} from '../chunking.js';
import { FORK_REF_KEY, FORK_REF_TITLE, BUDGET_EXEMPT_TITLES, isForkRefEntry } from '../constants.js';
import { isLoreEntry } from '../lore.js';
import { isPluginEntry } from '../wb-check.js';
import { isRetired } from '../planning.js';
import { proposedEntries } from '../book-workflow.js';
import { parseFillForm } from '../fill-form.js';
import * as FIXED from './fixtures/constants.js';

function makeBook(chapters, tag = '') {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 ${tag}风起${i}\n`;
        for (let p = 0; p < 3; p++) text += `　　林风和苏晴走在${tag}第${i}章第${p}段的山道上。\n`;
    }
    return text;
}

describe('原作后文参考：排纲时才调出', () => {
    test('指令里的标记和世界书条目的关键词是同一个字符串，而且不能改（已经写进用户的世界书）', () => {
        assert.equal(FORK_REF_LINE, FORK_REF_KEY);
        assert.equal(FORK_REF_KEY, FIXED.FORK_REF_KEY);
        assert.equal(FORK_REF_TITLE, FIXED.FORK_REF_TITLE);
    });

    test('有条目时插在作者要填的栏目前面，分栏填写照样拆得出栏目', () => {
        const template = '【全书总纲】\n排纲说明\n【本卷目标】一两句话\n\n【卷号】\n\n【本卷主线或调整】\n';
        const text = withPlanForkRef(template, true);
        assert.ok(text.includes(`\n\n${FORK_REF_KEY}这本书是从原作中间改走向写的`));
        assert.ok(text.indexOf(FORK_REF_KEY) < text.indexOf('【卷号】'));
        const form = parseFillForm(text);
        assert.deepEqual(form.slots.map(slot => slot.name), ['卷号', '本卷主线或调整']);
        assert.ok(form.head.includes(FORK_REF_KEY));
    });

    test('没有条目时指令不变', () => {
        const template = '【全书总纲】\n说明\n\n【卷号】\n';
        assert.equal(withPlanForkRef(template, false), template);
    });

    test('条目正文：说明只是参考、以总纲为准；没有后文就不建', () => {
        const content = forkRefContent('玉佩记', '第12章 夜雨', '阶段一：……');
        assert.ok(content.startsWith('《玉佩记》原作在「第12章 夜雨」之后'));
        assert.ok(content.includes('以全书总纲为准'));
        assert.ok(content.endsWith('阶段一：……'));
        assert.equal(forkRefContent('玉佩记', '第12章', '  '), '');
    });

    test('它是插件条目：不当人物条目更新、不算退役、体检不碰、预算不挤、建书时不许模型占用这个名字', () => {
        const entry = { comment: FORK_REF_TITLE, key: [FORK_REF_KEY], content: '……', constant: false, disable: false };
        assert.ok(isForkRefEntry(entry));
        assert.ok(isForkRefEntry({ comment: '作者改过的名字', key: [FORK_REF_KEY] }), '改了名字靠关键词也认得');
        assert.equal(isLoreEntry(entry), false);
        assert.equal(isRetired({ ...entry, disable: true }), false);
        assert.equal(isPluginEntry(entry), true);
        assert.ok(BUDGET_EXEMPT_TITLES.includes(FORK_REF_TITLE));
        const reply = JSON.stringify({ foundation: '设定', lore: [{ title: FORK_REF_TITLE, keywords: ['x'], content: '偷占名字' }], outline: '' });
        assert.throws(() => proposedEntries(reply));
    });
});

describe('方式 B 的改走向', () => {
    test('起始档案和生成条目的资料都标明贴的大纲只用到分岔点', () => {
        assert.ok(seedArchive('全书大纲', '第12章 夜雨').includes('只用到「第12章 夜雨」为止'));
        assert.ok(!seedArchive('全书大纲').includes('只用到'), '没截过的书照旧');
        assert.equal(seedArchive(''), '');
        const material = composeMaterial({ title: '书', archive: '档', parts: [], outline: '大纲', until: '第12章 夜雨', lastChapterTitle: '第12章 夜雨', fork: true });
        assert.ok(material.includes('━━━━ 全书大纲（作者贴的整本大纲，只用到「第12章 夜雨」为止，之后的内容不算） ━━━━'));
        assert.ok(!composeMaterial({ title: '书', archive: '档', parts: [], outline: '大纲' }).includes('只用到'));
    });

    test('从全书大纲里摘后文的说明：只要分岔点之后的，找不到分岔点要说出来', () => {
        const text = forkOutlineInstructions('第12章 夜雨', 8000);
        assert.ok(text.includes('只摘出「第12章 夜雨」之后的部分'));
        assert.ok(text.includes('8000 字以内'));
        assert.ok(text.includes('没找到分岔点'));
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

    test('分岔在第一卷里：按整本认，新写的一卷照原作的编法也从第 1 章起', () => {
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
