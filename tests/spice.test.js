// spice.js（原作加料，1.22.0 重做）：分章、补丁的解析与定位、落成改动与合成、范围与请求、只写一处。
// 解析、定位、合成这几组从旧版（1.20.2）的单测里留下来，规则没变。
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    bookSections, sectionAt, parsePatches, cleanAnchor, locate, paragraphStyle, editFor, resolvePatches, applyEdits, changeList, spicedFileName,
    wholeLimit, LARGE_REPLACE, WHOLE_DEFAULT, rangeOf, rangeRequest, spotRequest, spotPatch, locateIn, itemEdits, rangeText, changesText,
    SPOT_INSTRUCTIONS, SPICE_INSTRUCTIONS, nameExcerpts, forgetExcerpts,
} from '../spice.js';
import { cutChoices } from '../chunking.js';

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

describe('分章', () => {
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

    test('resolvePatches：换算到全书坐标；对不上、大段替换都不勾', () => {
        const offset = 1000;
        const long = '甲'.repeat(LARGE_REPLACE + 10);
        const region = `　　${long}。\n${text}`;
        const result = resolvePatches(region, [
            { type: 'insert', anchor: '当夜入了洞房', content: '新。' },
            { type: 'insert', anchor: '不存在的一句话啊', content: '新。' },
            { type: 'replace', anchor: long, content: '短。' },
        ], { offset });
        assert.equal(result[0].on, true);
        assert.equal(result[0].edit.start, region.indexOf('当夜入了洞房') + '当夜入了洞房。'.length + offset);
        assert.equal(result[1].on, false);
        assert.ok(result[1].error);
        assert.equal(result[2].on, false);
        assert.ok(result[2].warn.some(w => w.includes('默认不勾')));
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

describe('加料范围与请求', () => {
    const text = makeBook();
    const sections = bookSections(text);

    test('从第 4 章到第 6 章：起点是第 4 章开头，终点是第 6 章末尾', () => {
        const from = cutChoices(text, '4').choices[0];
        const to = cutChoices(text, '6').choices[0];
        const range = rangeOf(text, sections, from, to);
        assert.ok(text.slice(range.start).startsWith('第4章 风起'));
        assert.ok(text.slice(0, range.end).endsWith('第6章第4段的山道上，说了几句话。\n'));
        assert.equal(range.first, '第4章 风起');
        assert.equal(range.last, '第6章 风起');
    });

    test('都不填就是全文；反过来填报错', () => {
        const all = rangeOf(text, sections, null, null);
        assert.equal(all.start, 0);
        assert.equal(all.end, text.length);
        const from = cutChoices(text, '6').choices[0];
        const to = cutChoices(text, '2').choices[0];
        assert.ok(rangeOf(text, sections, from, to).error);
    });

    test('整段请求带前文结尾、范围原文、下文开头和人物摘录（只取范围之前的）', () => {
        const range = rangeOf(text, sections, cutChoices(text, '5').choices[0], cutChoices(text, '5').choices[0]);
        const request = rangeRequest({ title: '风起', text, sections, range, want: '洞房写出来', names: '林风 苏晴' });
        assert.match(request, /【作者的要求】\n洞房写出来/);
        assert.match(request, /【涉及的人物】林风、苏晴/);
        assert.match(request, /【前文结尾】/);
        assert.match(request, /【加料范围：第5章 风起】\n第5章 风起/);
        assert.match(request, /【下文开头】\n第6章/);
        const excerpts = request.slice(request.indexOf('【相关人物'), request.indexOf('【前文结尾】'));
        assert.doesNotMatch(excerpts, /第5章第/);
    });

    test('提示词：整段的只许摘范围里的句子；只写一处的只给一个插入块的格式', () => {
        assert.match(SPICE_INSTRUCTIONS, /只在【加料范围】里动笔/);
        assert.doesNotMatch(SPOT_INSTRUCTIONS, /可以有多处/);
        assert.match(SPOT_INSTRUCTIONS, /〓插入〓/);
    });
});

describe('只写一处', () => {
    const text = makeBook();
    const sections = bookSections(text);
    const range = { start: 0, end: text.length };

    test('自己再加一处：在范围里找作者贴的句子，找不到报错', () => {
        const found = locateIn(text, range, '入了洞房，红烛摇曳');
        assert.equal(text.slice(found.start, found.end), '入了洞房。红烛摇曳，一夜无话。', '贴了半句也挪到句末');
        assert.ok(locateIn(text, { start: 0, end: 50 }, '入了洞房。红烛摇曳').error.includes('加料范围'));
    });

    test('放在插件定的位置，不按模型抄的「位置」找', () => {
        const anchor = '一夜无话。';
        const start = text.indexOf(anchor);
        const spot = { type: 'insert', anchor, start, end: start + anchor.length };
        const parsed = parsePatches('〓插入〓\n位置：模型抄错了的一句话\n内容：\n帐中低语。\n〓记录〓\n写了。\n【完】');
        const item = spotPatch(text, spot, parsed);
        assert.equal(item.on, true);
        const out = applyEdits(text, itemEdits([item])).text;
        assert.ok(out.includes('一夜无话。\n　　帐中低语。\n　　翌日清晨'));
    });

    test('回复里没有标记：报错，不猜', () => {
        const spot = { type: 'insert', anchor: 'x', start: 0, end: 1 };
        assert.ok(spotPatch(text, spot, parsePatches('我不能写这个。')).error.includes('没有〓插入〓'));
    });

    test('按意见重写的请求带上一稿和意见，只发那一处附近', () => {
        const anchor = '一夜无话。';
        const start = text.indexOf(anchor);
        const request = spotRequest({ title: '风起', text, sections, spot: { type: 'insert', anchor, start, end: start + anchor.length }, want: '写细', names: '', redo: { draft: '上一稿', feedback: '再慢一点' } });
        assert.match(request, /【写在这里】写在这句之后：「一夜无话。」/);
        assert.match(request, /【上一稿】\n上一稿/);
        assert.match(request, /【作者对上一稿的意见】\n再慢一点/);
    });
});

describe('导出', () => {
    const text = makeBook();
    const sections = bookSections(text);

    test('只导出这一段、只导出改动；没勾的不算', () => {
        const at = text.indexOf('一夜无话。') + '一夜无话。'.length;
        const items = [
            { on: true, edit: { start: at, end: at, insert: '\n　　新的一段。' } },
            { on: false, edit: { start: 10, end: 10, insert: '不要' } },
            { on: true, error: '找不到' },
        ];
        const edits = itemEdits(items);
        assert.equal(edits.length, 1);
        const range = rangeOf(text, sections, cutChoices(text, '5').choices[0], cutChoices(text, '5').choices[0]);
        const part = rangeText(text, range, edits);
        assert.ok(part.startsWith('第5章 风起'));
        assert.ok(part.includes('一夜无话。\n　　新的一段。'));
        assert.ok(!part.includes('第6章'));
        const changes = changesText(text, sections, edits, '风起');
        assert.match(changes, /共 1 处/);
        assert.match(changes, /第 1 处 · 第5章 风起/);
        assert.match(changes, /新的一段。/);
    });
});

// 1.27.2：nameExcerpts 改成查记下的人名位置，拿原写法逐项对照
describe('nameExcerpts：和原写法一致', () => {
    const EXCERPT_PARA = 320;
    function paragraphAround(text, pos, limit = EXCERPT_PARA) {
        let start = text.lastIndexOf('\n', pos - 1) + 1;
        let end = text.indexOf('\n', pos);
        if (end < 0) end = text.length;
        if (end - start > limit) {
            start = Math.max(start, pos - Math.floor(limit / 2));
            end = Math.min(end, start + limit);
        }
        return { start, end };
    }
    function oldNameExcerpts(text, sections, names, before, budget = 8000) {
        const list = (names ?? []).filter(Boolean);
        if (!list.length || before <= 0) return [];
        const source = String(text ?? '').slice(0, before);
        const paras = new Map();
        const firsts = [];
        for (const name of list) {
            let at = source.indexOf(name);
            if (at >= 0) firsts.push(at);
            while (at >= 0) {
                const para = paragraphAround(source, at);
                const key = para.start;
                const entry = paras.get(key) ?? { ...para, names: new Set() };
                entry.names.add(name);
                paras.set(key, entry);
                at = source.indexOf(name, para.end);
            }
        }
        const all = [...paras.values()].sort((a, b) => a.start - b.start);
        if (!all.length) return [];
        const together = list.length > 1 ? all.filter(para => para.names.size > 1) : all;
        const pool = together.length ? together : all;
        const picked = new Map();
        let used = 0;
        const take = para => {
            if (picked.has(para.start)) return true;
            const size = para.end - para.start;
            if (used + size > budget) return false;
            picked.set(para.start, para);
            used += size;
            return true;
        };
        for (const pos of firsts) {
            const para = all.find(item => item.start <= pos && pos < item.end);
            if (para) take(para);
        }
        for (let i = pool.length - 1; i >= 0 && used < budget * 0.6; i--) take(pool[i]);
        const rest = pool.filter(para => !picked.has(para.start));
        const slots = Math.max(1, Math.floor((budget - used) / EXCERPT_PARA));
        const step = rest.length / slots;
        for (let i = 0; i < slots && i * step < rest.length; i++) take(rest[Math.floor(i * step)]);
        return [...picked.values()].sort((a, b) => a.start - b.start).map(para => ({
            section: sectionAt(sections, para.start)?.title ?? '',
            text: source.slice(para.start, para.end).trim(),
        }));
    }

    test('随机原文、人名（互相重叠、名字跨过加料点）、加料点、预算', () => {
        let seed = 3;
        const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const pieces = ['林风', '苏晴', '林', '风风', '说了几句话。', '\n', '　　', '山道上，', '第一章 起\n', 'x'.repeat(400), '林风林风'];
        for (let round = 0; round < 600; round++) {
            const text = Array.from({ length: Math.floor(random() * 80) }, () => pieces[Math.floor(random() * pieces.length)]).join('');
            const sections = bookSections(text);
            const names = [['林风'], ['林风', '苏晴'], ['风风', '林'], ['林风', '', '苏晴', '风']][round % 4];
            // 同一份原文连着问好几个加料点（走缓存），偶尔换书
            if (round % 5 === 0) forgetExcerpts();
            for (const before of [0, -3, Math.floor(random() * text.length), text.length, text.length + 50, Math.floor(random() * text.length) + 0.5]) {
                for (const budget of [8000, 700, 100]) {
                    assert.deepEqual(nameExcerpts(text, sections, names, before, budget), oldNameExcerpts(text, sections, names, before, budget), JSON.stringify([text, names, before, budget]));
                }
            }
        }
    });

    test('换了书不会用上一本的位置', () => {
        const a = '林风来了。\n苏晴也来了。\n林风和苏晴说话。\n';
        const b = '没有这两个人。\n林风只在这里。\n';
        for (const text of [a, b, a, `${b}`]) {
            assert.deepEqual(nameExcerpts(text, bookSections(text), ['林风', '苏晴'], text.length), oldNameExcerpts(text, bookSections(text), ['林风', '苏晴'], text.length));
        }
    });
});
