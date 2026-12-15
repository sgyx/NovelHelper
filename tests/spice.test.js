import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    bookSections, sectionAt, scanCandidates, regionFor, nameExcerpts, logFor, spotRequest, parsePatches, cleanAnchor,
    locate, paragraphStyle, editFor, resolvePatches, applyEdits, changeList, spicedFileName, wholeLimit, continueRequest,
    LARGE_REPLACE, WHOLE_DEFAULT, resumeMode, jobEdits,
} from '../spice.js';
import { cutAt, cutAtChapter, cutChoices } from '../chunking.js';

/** 造一本书：第 5 章里有一段一笔带过的洞房。 */
function makeBook(chapters = 8) {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 风起\n`;
        for (let p = 0; p < 5; p++) text += `　　林风和苏晴走在第${i}章第${p}段的山道上，说了几句话。\n`;
        if (i === 5) text += '　　当夜两人拜堂成亲，入了洞房。红烛摇曳，一夜无话。\n　　翌日清晨，苏晴早早起身。\n';
    }
    return text;
}

describe('章节与扫描', () => {
    test('分章首尾相接、覆盖全文', () => {
        const text = makeBook();
        const sections = bookSections(text);
        assert.equal(sections.length, 8);
        assert.equal(sections[0].start, 0);
        assert.equal(sections.at(-1).end, text.length);
        for (let i = 1; i < sections.length; i++) assert.equal(sections[i].start, sections[i - 1].end);
        assert.equal(sectionAt(sections, text.indexOf('洞房')).title, '第5章 风起');
    });

    test('没有章节标题时按字数分段，覆盖全文', () => {
        const text = '　　一段很长的正文。\n'.repeat(2000);
        const sections = bookSections(text);
        assert.ok(sections.length > 1);
        assert.equal(sections.at(-1).end, text.length);
        assert.match(sections[0].title, /^第 0～/);
    });

    test('开篇够长时单独算一节', () => {
        const text = `${'　　作品简介里的一段话。\n'.repeat(60)}${makeBook()}`;
        const sections = bookSections(text);
        assert.equal(sections[0].title, '开篇');
        assert.equal(sections[1].title, '第1章 风起');
    });

    test('扫描：场面词后面紧跟跳过词的加分，并给出片段', () => {
        const text = makeBook();
        const sections = bookSections(text);
        const { candidates } = scanCandidates(text, sections);
        assert.equal(candidates.length, 1);
        const [hit] = candidates;
        assert.deepEqual(hit.words, ['洞房']);
        assert.ok(hit.skip.includes('一夜无话'));
        assert.equal(hit.score, 3);
        assert.match(hit.snippet, /入了洞房/);
    });

    test('跳过词不跨章算', () => {
        let text = makeBook();
        text = text.replace('红烛摇曳，一夜无话。\n　　翌日清晨，苏晴早早起身。\n', '\n');
        const sections = bookSections(text);
        const { candidates } = scanCandidates(text, sections, { skipWords: ['第6章'] });
        assert.deepEqual(candidates[0].skip, []);
    });
});

describe('就地资料', () => {
    test('短章整章发，长章按位置取节选', () => {
        const text = makeBook();
        const sections = bookSections(text);
        const short = regionFor(text, sections[4], text.indexOf('洞房'));
        assert.deepEqual([short.start, short.end, short.trimmed], [sections[4].start, sections[4].end, false]);
        const long = `第1章 长\n${'　　很长的一段话写在这里。\n'.repeat(3000)}`;
        const ls = bookSections(`${long}第2章 a\n1\n第3章 b\n1\n第4章 c\n1\n第5章 d\n1\n`);
        const pos = 20000;
        const region = regionFor(long, ls[0], pos, 8000);
        assert.ok(region.trimmed);
        assert.ok(region.start <= pos && pos < region.end);
        assert.ok(region.end - region.start <= 8000);
    });

    test('人物摘录只取加料点之前、按时间排、不超预算', () => {
        const text = makeBook();
        const sections = bookSections(text);
        const before = text.indexOf('当夜');
        const excerpts = nameExcerpts(text, sections, ['林风', '苏晴'], before, 200);
        assert.ok(excerpts.length >= 2);
        assert.ok(excerpts.reduce((sum, item) => sum + item.text.length, 0) <= 200);
        assert.equal(excerpts[0].section, '第1章 风起');
        assert.ok(excerpts.every(item => !item.text.includes('当夜')));
        assert.deepEqual(nameExcerpts(text, sections, [], before), []);
    });

    test('已加料记录：只带勾选过的别处，按书中顺序', () => {
        const spots = [
            { id: 'a', pos: 100, sectionTitle: '第1章', result: { log: '一', patches: [{ on: true }] } },
            { id: 'b', pos: 500, sectionTitle: '第5章', result: { log: '五', patches: [{ on: true }] } },
            { id: 'c', pos: 300, sectionTitle: '第3章', result: { log: '三', patches: [{ on: false }] } },
            { id: 'd', pos: 900, sectionTitle: '第9章', result: { log: '九', patches: [{ on: true }] } },
        ];
        assert.equal(logFor(spots, spots[1]), '- 第1章：一\n- 第9章：九');
    });

    test('请求里有要求、人物、本章和下文开头', () => {
        const text = makeBook();
        const sections = bookSections(text);
        const pos = text.indexOf('洞房');
        const spot = { id: 'x', pos, snippet: '入了洞房', want: '写细' };
        const region = regionFor(text, sectionAt(sections, pos), pos);
        const request = spotRequest({ title: '书', text, sections, spot, region, globalWant: '贴原文', names: ['林风', '苏晴'], log: '' });
        assert.match(request, /【作者的要求】\n贴原文\n这一处：写细/);
        assert.match(request, /【本章：第5章 风起】/);
        assert.match(request, /【下文开头：第6章 风起】/);
        assert.match(request, /【作者标出的位置】/);
        assert.doesNotMatch(request, /【已加料记录】/);
    });

    test('接着写的请求带上已写的末尾', () => {
        const request = continueRequest('资料', '甲'.repeat(5000), 100);
        assert.ok(request.startsWith('资料'));
        assert.match(request, /甲{100}\n/);
        assert.doesNotMatch(request, /甲{101}/);
    });
});

describe('解析与定位', () => {
    test('拆出插入、替换和记录，判断完整', () => {
        const raw = '〓替换〓\n原句：红烛摇曳，一夜无话。\n内容：\n红烛摇曳。\n他握住她的手。\n\n**〓插入〓**\n位置：「翌日清晨，苏晴早早起身。」之后\n内容：她回头看了一眼。\n〓记录〓\n洞房写出来了。\n【完】';
        const parsed = parsePatches(raw.replace('**〓插入〓**', '〓插入〓'));
        assert.equal(parsed.complete, true);
        assert.equal(parsed.log, '洞房写出来了。');
        assert.deepEqual(parsed.patches.map(p => [p.type, p.anchor]), [['replace', '红烛摇曳，一夜无话。'], ['insert', '翌日清晨，苏晴早早起身。']]);
        assert.equal(parsed.patches[0].content, '红烛摇曳。\n他握住她的手。');
        assert.equal(parsed.patches[1].content, '她回头看了一眼。');
        assert.equal(parsePatches('〓插入〓\n位置：一句\n内容：甲').complete, false);
    });

    test('缺字段的块标成坏的', () => {
        const parsed = parsePatches('〓插入〓\n内容：只有内容\n【完】');
        assert.equal(parsed.patches[0].broken, true);
    });

    test('清理原句外面的引号和「之后」', () => {
        assert.equal(cleanAnchor('「他推开门。」之后'), '他推开门。');
        assert.equal(cleanAnchor('“他推开门。”'), '他推开门。');
        assert.equal(cleanAnchor('他推开门。'), '他推开门。');
        assert.equal(cleanAnchor('「好。」她说。'), '「好。」她说。');
    });

    test('定位不看标点和全半角，句末标点和引号算进去', () => {
        const text = '　　他说：「今晚别走了。」她低下头。\n';
        const found = locate(text, '他说“今晚别走了”');
        assert.equal(text.slice(found.start, found.end), '他说：「今晚别走了。」');
        assert.equal(found.count, 1);
        assert.equal(locate(text, '她抬起头来看着他').error, '原文里找不到这句话');
        assert.equal(locate(text, '她低').error, '原句太短，没法确定位置');
    });

    test('省略号截短的原句也能定位；重复出现的标出次数', () => {
        const text = '　　红烛摇曳，帐幔低垂，两人相对无言。\n　　红烛摇曳，帐幔低垂，两人相对无言。\n';
        const found = locate(text, '红烛摇曳……相对无言');
        assert.equal(found.start, 2);
        assert.equal(found.count, 2);
    });

    test('段落样式：缩进和空行', () => {
        assert.deepEqual(paragraphStyle('　　甲。\n　　乙。\n　　丙。\n'), { indent: '　　', sep: '\n' });
        assert.deepEqual(paragraphStyle('甲。\n\n乙。\n\n丙。\n'), { indent: '', sep: '\n\n' });
    });
});

describe('落成改动与合成', () => {
    const text = '　　当夜入了洞房。红烛摇曳，一夜无话。\n　　翌日清晨，她早早起身。\n';

    test('插在句中：把这段拆开，新内容自成段落', () => {
        const edit = editFor(text, { type: 'insert', anchor: '当夜入了洞房', content: '新的一段。\n又一段。' });
        const out = applyEdits(text, [edit]).text;
        assert.equal(out, '　　当夜入了洞房。\n　　新的一段。\n　　又一段。\n　　红烛摇曳，一夜无话。\n　　翌日清晨，她早早起身。\n');
    });

    test('原句只摘了半句：挪到句末再插，不把一句话劈开', () => {
        const edit = editFor(text, { type: 'insert', anchor: '入了洞房。红烛摇曳', content: '新。' });
        assert.equal(edit.snapped, true);
        assert.equal(applyEdits(text, [edit]).text, '　　当夜入了洞房。红烛摇曳，一夜无话。\n　　新。\n　　翌日清晨，她早早起身。\n');
    });

    test('插在段末：接在这段后面，不拆段', () => {
        const edit = editFor(text, { type: 'insert', anchor: '翌日清晨，她早早起身', content: '尾声。' });
        assert.equal(applyEdits(text, [edit]).text, `${text.trimEnd()}\n　　尾声。\n`);
    });

    test('替换句中的一句：前后断开成段', () => {
        const edit = editFor(text, { type: 'replace', anchor: '红烛摇曳，一夜无话。', content: '红烛摇曳。\n帐中低语。' });
        assert.equal(edit.removed, '红烛摇曳，一夜无话。'.length);
        const out = applyEdits(text, [edit]).text;
        assert.equal(out, '　　当夜入了洞房。\n　　红烛摇曳。\n　　帐中低语。\n　　翌日清晨，她早早起身。\n');
    });

    test('替换整段保留原缩进', () => {
        const edit = editFor(text, { type: 'replace', anchor: '翌日清晨，她早早起身。', content: '天亮了。' });
        assert.equal(applyEdits(text, [edit]).text, '　　当夜入了洞房。红烛摇曳，一夜无话。\n　　天亮了。\n');
    });

    test('改写到结尾：起点之后全部换掉', () => {
        const edit = editFor(text, { type: 'reroute', anchor: '红烛摇曳，一夜无话', content: '她没有留下。\n故事到此。' });
        assert.equal(applyEdits(text, [edit]).text, '　　当夜入了洞房。\n　　她没有留下。\n　　故事到此。\n');
    });

    test('resolvePatches：换算到全书坐标；对不上、没允许改走向、大段替换都不勾', () => {
        const offset = 1000;
        const long = '甲'.repeat(LARGE_REPLACE + 10);
        const region = `　　${long}。\n${text}`;
        const result = resolvePatches(region, [
            { type: 'insert', anchor: '当夜入了洞房', content: '新。' },
            { type: 'insert', anchor: '不存在的一句话啊', content: '新。' },
            { type: 'reroute', anchor: '红烛摇曳，一夜无话', content: '改。' },
            { type: 'replace', anchor: long, content: '短。' },
        ], { offset });
        assert.equal(result[0].on, true);
        assert.equal(result[0].edit.start, region.indexOf('当夜入了洞房') + '当夜入了洞房。'.length + offset);
        assert.equal(result[1].on, false);
        assert.ok(result[1].error);
        assert.equal(result[2].on, false);
        assert.equal(result[3].on, false);
        assert.ok(result[3].warn.some(w => w.includes('默认不勾')));
    });

    test('合成：重叠的只用先出现的，原文其余部分不变', () => {
        const base = '0123456789';
        const result = applyEdits(base, [
            { start: 2, end: 5, insert: 'A' },
            { start: 4, end: 6, insert: 'B' },
            { start: 8, end: 8, insert: 'C' },
            { start: 8, end: 8, insert: 'D' },
        ]);
        assert.equal(result.text, '01A567CD89');
        assert.equal(result.skipped.length, 1);
        assert.equal(result.skipped[0].insert, 'B');
    });

    test('改动清单和文件名', () => {
        const book = makeBook();
        const sections = bookSections(book);
        const at = book.indexOf('一夜无话');
        const lines = changeList(sections, [{ start: at, end: at + 4, insert: '\n　　甲乙丙' }, { start: at, end: at, insert: '\n　　丁' }]);
        assert.deepEqual(lines, ['第5章 风起：换掉原文 4 字，写成 3 字', '第5章 风起：插入 1 字']);
        assert.equal(spicedFileName('a/b'), 'a_b（加料版）.txt');
        assert.equal(spicedFileName(''), '小说（加料版）.txt');
    });

    test('整本上限：没记过上限用默认，记过的留三成', () => {
        assert.equal(wholeLimit(0), WHOLE_DEFAULT);
        assert.equal(wholeLimit(100000), 70000);
        assert.equal(wholeLimit(10_000_000), 200000);
    });
});

describe('续写只用到第几章', () => {
    test('按标题章号截，取到下一个标题之前', () => {
        const text = makeBook();
        const result = cutAtChapter(text, 3);
        assert.equal(result.title, '第3章 风起');
        assert.ok(result.text.includes('第3章第4段'));
        assert.ok(!result.text.includes('第4章'));
        assert.ok(result.text.endsWith('\n'));
        assert.equal(result.repeated, false);
    });

    test('找不到、没章节时报错；章号重复时提醒', () => {
        assert.ok(cutAtChapter(makeBook(), 99).error);
        assert.ok(cutAtChapter('没有章节的一段话', 1).error);
        const twice = `${makeBook(5)}第二卷 新篇\n${makeBook(5)}`;
        assert.equal(cutAtChapter(twice, 2).repeated, true);
    });
});

describe('续写只用到哪里（按位置截）', () => {
    // 两卷，章号每卷从 1 重编
    const twoVolumes = () => `第一卷 旧事\n${makeBook(5)}第二卷 新篇\n${makeBook(6).replace('一夜无话', '一夜长谈')}`;

    test('章号：截到这一章末尾，和按章截的结果一字不差（旧进度的指纹不变）', () => {
        const text = makeBook();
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
        const text = makeBook();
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
        const text = makeBook().trimEnd();
        const { choices } = cutChoices(text, '8');
        assert.equal(cutAt(text, choices[0].end), text);
    });

    test('找不到时报错；空输入什么都不返回', () => {
        assert.ok(cutChoices(makeBook(), '没有这句话').error);
        assert.deepEqual(cutChoices(makeBook(), '  '), { choices: [] });
    });
});

describe('接回整本进度、书又超过整本上限', () => {
    const job = {
        mode: 'whole',
        spots: [{ result: { patches: [{ on: true, edit: { start: 1, end: 1, text: '逐处' } }] } }],
        whole: { result: { patches: [{ on: true, edit: { start: 0, end: 0, text: '整本' } }] } },
    };

    test('超过上限时退回逐处，导出的也是逐处的改动', () => {
        assert.equal(resumeMode(job, false), 'spots');
        assert.equal(resumeMode(job, true), 'whole');
        assert.equal(resumeMode({ ...job, mode: 'spots' }, true), 'spots');
        assert.deepEqual(jobEdits({ ...job, mode: resumeMode(job, false) }).map(edit => edit.text), ['逐处']);
        assert.deepEqual(jobEdits(job).map(edit => edit.text), ['整本']);
    });

    test('没勾的、没算出位置的改动不导出', () => {
        const spots = [{ result: { patches: [{ on: false, edit: { text: 'a' } }, { on: true, edit: null }, { on: true, edit: { text: 'b' } }] } }, { result: null }];
        assert.deepEqual(jobEdits({ mode: 'spots', spots, whole: {} }).map(edit => edit.text), ['b']);
        assert.deepEqual(jobEdits({ mode: 'whole', spots, whole: { result: null } }), []);
    });
});
