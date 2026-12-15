import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits, bookSections, changeList, jobEdits } from '../spice.js';
import {
    LONG_PARA, MAX_VERSIONS, addVersion, atContext, atRequest, buildParagraphs, changesDoc, checkProse, deleteEdit, deleteResult, draftOf, fixSpot,
    growWindow, paraAt, paraText, parseProse, detectWrap, percentAt, pickStyle, pickedSpot, posAtPercent, proseResult, searchBook, versionResult,
    windowAround,
} from '../spice-pick.js';

/** 造一本书：每章 6 段，第 5 章里有一段一笔带过的洞房。 */
function makeBook(chapters = 8, wedding = 5) {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 风起\n`;
        for (let p = 0; p < 6; p++) text += `　　林风和苏晴走在第${i}章第${p}段的山道上，说了几句话。\n`;
        if (i === wedding) text += '　　当夜两人拜堂成亲，入了洞房。红烛摇曳，一夜无话。\n　　翌日清晨，苏晴早早起身。\n';
    }
    return text;
}

/** 把一段话按每行 width 个字硬换行，段首缩进两个全角空格。 */
function hardWrap(paragraphs, width = 35) {
    return paragraphs.map(para => {
        const body = `　　${para}`;
        const lines = [];
        for (let i = 0; i < body.length; i += width) lines.push(body.slice(i, i + width));
        return lines.join('\n');
    }).join('\n');
}

describe('全书分段', () => {
    test('一行一段，空行不算，起止落在行首和行尾', () => {
        const text = '第1章 开头\n\n　　第一段。\n　　第二段。\n\n\n　　第三段。';
        const index = buildParagraphs(text);
        assert.equal(index.count, 4);
        assert.equal(index.wrap, null);
        assert.deepEqual([...Array(4).keys()].map(i => paraText(text, index, i)), ['第1章 开头', '第一段。', '第二段。', '第三段。']);
        assert.equal(text[index.starts[1]], '　');
        assert.equal(text[index.ends[1]], '\n');
        assert.equal(index.ends[3], text.length);
    });

    test('超长的一行按句末切开，各块首尾相接、不丢字', () => {
        const sentence = '他走了很远的路，终于看见了那座城。';
        const text = `　　${sentence.repeat(200)}\n　　短的一段。`;
        const index = buildParagraphs(text);
        assert.ok(index.count > 5);
        const lineEnd = text.indexOf('\n');
        let cursor = 0;
        for (let i = 0; i < index.count - 1; i++) {
            assert.equal(index.starts[i], cursor);
            assert.ok(index.ends[i] - index.starts[i] <= LONG_PARA);
            // 每块都收在句号上
            assert.equal(text[index.ends[i] - 1], '。');
            cursor = index.ends[i];
        }
        assert.equal(cursor, lineEnd);
        assert.equal(paraText(text, index, index.count - 1), '短的一段。');
    });

    test('没有句末标点的超长行硬切，不把代理对切成两半', () => {
        const text = '𠀀'.repeat(1500);
        const index = buildParagraphs(text);
        assert.ok(index.count > 1);
        for (let i = 0; i < index.count; i++) {
            assert.equal(text.charCodeAt(index.starts[i]) & 0xfc00, 0xd800);
        }
        assert.equal(index.ends[index.count - 1], text.length);
    });

    test('硬换行的书把行并回段', () => {
        const paras = Array.from({ length: 40 }, (_, i) => `这是第${i}段，${'林风和苏晴沿着山道一路往上走，谁也没有先开口说话。'.repeat(4)}结束了。`);
        const text = hardWrap(paras);
        assert.deepEqual(detectWrap(text), { size: 35, unit: 'char' });
        const index = buildParagraphs(text);
        assert.equal(index.count, 40);
        assert.equal(paraText(text, index, 3), paras[3]);
        // 位置落在段中间那几行上，也认得出是哪一段
        const middle = text.indexOf('这是第7段') + 60;
        assert.equal(paraAt(index, middle), 7);
        assert.deepEqual(pickStyle(text, index), { indent: '　　', sep: '\n' });
    });

    test('按显示宽度折行的也认（夹了半角字符的行字数会多）', () => {
        const paras = Array.from({ length: 40 }, (_, i) => `这是第${i}段，${'林风和苏晴沿着山道一路往上走，谁也没有先开口说话。'.repeat(4)}结束了。`);
        const text = paras.map(para => {
            const lines = [];
            let line = '';
            let width = 0;
            for (const ch of `　　${para}`) {
                const w = ch.charCodeAt(0) > 0xff ? 2 : 1;
                if (width + w > 72) {
                    lines.push(line);
                    line = '';
                    width = 0;
                }
                line += ch;
                width += w;
            }
            lines.push(line);
            return lines.join('\n');
        }).join('\n');
        assert.equal(detectWrap(text).unit === 'col' || detectWrap(text).unit === 'char', true);
        const index = buildParagraphs(text);
        assert.equal(index.count, 40);
        assert.equal(paraText(text, index, 11), paras[11]);
    });

    test('正常排版的书不会被当成硬换行，哪怕每段差不多长', () => {
        assert.equal(detectWrap(makeBook(30)), null);
        assert.equal(buildParagraphs(makeBook(30)).wrap, null);
    });

    test('按位置找段：空行算前一段，越界不出错', () => {
        const text = '甲段。\n\n乙段。\n丙段。';
        const index = buildParagraphs(text);
        assert.equal(paraAt(index, 0), 0);
        assert.equal(paraAt(index, 4), 0);
        assert.equal(paraAt(index, text.indexOf('乙')), 1);
        assert.equal(paraAt(index, 9999), 2);
        assert.equal(paraAt(buildParagraphs(''), 0), -1);
    });
});

describe('百分比与窗口', () => {
    test('百分比和位置互相换算', () => {
        assert.equal(percentAt(1000, 432), 43.2);
        assert.equal(percentAt(0, 0), 0);
        assert.equal(posAtPercent(1000, 43.2), 432);
        assert.equal(posAtPercent(1000, 100), 999);
        assert.equal(posAtPercent(1000, -5), 0);
        assert.equal(posAtPercent(1000, 'abc'), 0);
    });

    test('窗口以点中的段为准，前面带一小段；往前往后翻接得上', () => {
        const text = makeBook(200);
        const index = buildParagraphs(text);
        const para = Math.floor(index.count / 2);
        const win = windowAround(index, para);
        assert.ok(win.first < para && para < win.last);
        assert.ok(index.starts[para] - index.starts[win.first] <= 700);
        const forward = growWindow(index, win, 1, 1000);
        assert.equal(forward.first, win.first);
        assert.ok(forward.last > win.last);
        const back = growWindow(index, win, -1, 1000);
        assert.equal(back.last, win.last);
        assert.ok(back.first < win.first);
    });

    test('窗口太大时从另一头丢掉', () => {
        const text = makeBook(200);
        const index = buildParagraphs(text);
        let win = windowAround(index, 0);
        let dropped = 0;
        for (let i = 0; i < 20; i++) {
            win = growWindow(index, win, 1, 5000, 300);
            dropped += win.dropped;
            assert.ok(win.last - win.first <= 300);
        }
        assert.ok(dropped > 0);
        assert.equal(win.first, dropped);
    });

    test('翻到头就不动了', () => {
        const text = makeBook(2);
        const index = buildParagraphs(text);
        const all = { first: 0, last: index.count };
        assert.deepEqual(growWindow(index, all, 1), { ...all, dropped: 0 });
        assert.deepEqual(growWindow(index, all, -1), { ...all, dropped: 0 });
    });
});

describe('搜索', () => {
    const text = makeBook();
    const index = buildParagraphs(text);
    const sections = bookSections(text);

    test('一个词：每段一处，带章名、百分比和摘句', () => {
        const result = searchBook(text, index, sections, '洞房');
        assert.equal(result.total, 1);
        assert.equal(result.hits[0].title, '第5章 风起');
        assert.match(result.hits[0].snippet, /入了洞房/);
        assert.equal(result.hits[0].pos, index.starts[result.hits[0].para]);
        assert.ok(result.hits[0].percent > 50 && result.hits[0].percent < 70);
    });

    test('两个词要同段出现', () => {
        assert.equal(searchBook(text, index, sections, '苏晴 翌日').total, 1);
        assert.equal(searchBook(text, index, sections, '洞房 第2章').total, 0);
        // 顺序无关
        assert.equal(searchBook(text, index, sections, '翌日 苏晴').hits[0].title, '第5章 风起');
    });

    test('相邻两段里的两个词也算（对话多的书一句一段）', () => {
        const book = '「你来了。」林风说。\n「嗯。」\n苏晴放下手里的剑。\n' + '无关的一段。\n'.repeat(40) + '林风一个人走了。';
        const result = searchBook(book, buildParagraphs(book), bookSections(book), '林风 苏晴');
        assert.equal(result.total, 1);
    });

    test('章名和章号', () => {
        assert.deepEqual(searchBook(text, index, sections, '3').chapters.map(s => s.title), ['第3章 风起']);
        assert.equal(searchBook(text, index, sections, '风起').chapters.length, 8);
        // 认不出章节的书没有章名这一项
        const plain = '　　一段很长的正文。\n'.repeat(2000);
        assert.equal(searchBook(plain, buildParagraphs(plain), bookSections(plain), '第').chapters.length, 0);
    });

    test('命中太多时只列前面的，数量照实报', () => {
        const result = searchBook(text, index, sections, '山道', { limit: 10 });
        assert.equal(result.hits.length, 10);
        assert.equal(result.total, 48);
        assert.equal(result.capped, false);
    });

    test('粘贴一句原文：标点对不上也找得到', () => {
        const result = searchBook(text, index, sections, '当夜两人拜堂成亲,入了洞房.红烛摇曳');
        assert.equal(result.fuzzy, true);
        assert.equal(result.hits[0].title, '第5章 风起');
        // 太短的不做模糊查找
        assert.equal(searchBook(text, index, sections, '红烛,摇曳').total, 0);
    });

    test('硬换行的书：词正好被折到两行上也找得到，摘句里不带换行', () => {
        const filler = '林风和苏晴沿着山道一路往上走，谁也没有先开口说话。'.repeat(4);
        const paras = Array.from({ length: 60 }, (_, i) => `这是第${i}段，${filler}结束了。`);
        // 第 30 段：缩进 2 字 + 32 字之后是「洞房」，每行 35 字，正好折在「洞」和「房」中间
        paras[30] = `${'当夜两人拜过了天地高堂又对拜过，被众人簇拥着送进了后院的那一间新'}洞房，${filler}结束了。`;
        const book = hardWrap(paras, 35);
        assert.ok(book.includes('洞\n房') && !book.includes('洞房'));
        const bookIndex = buildParagraphs(book);
        assert.ok(bookIndex.wrap);
        const result = searchBook(book, bookIndex, bookSections(book), '洞房');
        assert.equal(result.total, 1);
        assert.equal(result.hits[0].para, 30);
        assert.doesNotMatch(result.hits[0].snippet, /\n/);
        assert.match(result.hits[0].snippet, /新洞房，/);
        assert.equal(searchBook(book, bookIndex, bookSections(book), '洞房 当夜两人').total, 1);
    });

    test('空的查询什么都不返回', () => {
        assert.equal(searchBook(text, index, sections, '   ').total, 0);
    });
});

describe('固定位置的请求', () => {
    const text = makeBook(60, 40);
    const index = buildParagraphs(text);
    const sections = bookSections(text);
    const para = paraAt(index, text.indexOf('当夜两人'));

    test('接在这段后面：之前的原文收在这一段，之后的从下一段起', () => {
        const spot = pickedSpot({ text, index, sections, para, want: '把这一晚写出来', target: 2000 });
        assert.equal(spot.id, `p${index.starts[para]}`);
        assert.equal(spot.sectionTitle, '第40章 风起');
        const material = atRequest({ title: '测试', text, sections, spot, globalWant: '文风贴原文', names: ['林风', '苏晴'], log: '' });
        const before = material.slice(material.indexOf('【位置之前的原文'), material.indexOf('【在这里写】'));
        const after = material.slice(material.indexOf('【位置之后的原文】'));
        assert.match(before, /一夜无话。\s*$/);
        assert.match(after, /^【位置之后的原文】\n翌日清晨/);
        assert.match(material, /这一处：把这一晚写出来/);
        assert.match(material, /【篇幅】新写的正文 2000 字左右/);
        assert.match(material, /【相关人物在前文的原文摘录】/);
        assert.doesNotMatch(material, /【上一稿】/);
    });

    test('换掉这一段：这一段单独列出，不在之前的原文里', () => {
        const spot = pickedSpot({ text, index, sections, para, replace: true });
        const material = atRequest({ title: '测试', text, sections, spot, globalWant: '', names: [], log: '' });
        const before = material.slice(material.indexOf('【位置之前的原文'), material.indexOf('【要换掉的这一段】'));
        assert.doesNotMatch(before, /一夜无话/);
        assert.match(material, /【要换掉的这一段】\n当夜两人拜堂成亲/);
        assert.doesNotMatch(material, /【在这里写】/);
        assert.match(material, /作者没写具体要求/);
    });

    test('按意见重写带上上一稿和意见', () => {
        const spot = pickedSpot({ text, index, sections, para });
        const material = atRequest({ title: '测试', text, sections, spot, globalWant: '', names: [], log: '- 第2章：写过一次', redo: { draft: '上次写的正文。', feedback: '对白太少' } });
        assert.match(material, /【上一稿】[^\n]*\n上次写的正文。/);
        assert.match(material, /【作者对上一稿的意见】\n对白太少/);
        assert.match(material, /【已加料记录】/);
    });

    test('位置离本章开头太近时往上一章借一点；长章只取节选', () => {
        const first = paraAt(index, text.indexOf('第40章'));
        const near = atContext(text, sections, { start: index.starts[first], end: index.ends[first] }, false);
        assert.ok(near.before[0] < sections[39].start);
        assert.equal(near.borrowed, true);
        // 认出来的标题不到 5 个会当成没有章节，所以后面垫几章
        const long = `第1章 很长的一章\n${'　　很长的一章里的一段话，写了又写。\n'.repeat(2000)}${[2, 3, 4, 5, 6].map(n => `第${n}章 短\n　　完。\n`).join('')}`;
        const longIndex = buildParagraphs(long);
        const mid = Math.floor(longIndex.count / 2);
        const context = atContext(long, bookSections(long), { start: longIndex.starts[mid], end: longIndex.ends[mid] }, false);
        assert.equal(context.trimmed, true);
        assert.ok(context.before[1] - context.before[0] <= 6000);
        assert.equal(long[context.before[0] - 1], '\n');
        assert.ok(context.after[1] - context.after[0] <= 2500);
    });
});

describe('解析与检查', () => {
    test('拆出正文和记录', () => {
        const parsed = parseProse('好的。\n〓正文〓\n　　她低下头。\n\n　　他没说话。\n〓记录〓\n写了洞房，两人圆房。\n【完】');
        assert.equal(parsed.content, '她低下头。\n\n　　他没说话。');
        assert.equal(parsed.log, '写了洞房，两人圆房。');
        assert.equal(parsed.complete, true);
        assert.equal(parsed.missing, false);
    });

    test('没有正文标记就不认', () => {
        const parsed = parseProse('她低下头，没有说话。\n【完】');
        assert.equal(parsed.missing, true);
        assert.equal(parsed.content, '');
        assert.match(parsed.raw, /她低下头/);
    });

    test('标记被加粗、带空格、正文开头多写了章节标题都认', () => {
        const parsed = parseProse('**〓 正文 〓**\n第五章 洞房\n她低下头。\n### 〓记录〓\n记了一句。');
        assert.equal(parsed.content, '她低下头。');
        assert.equal(parsed.log, '记了一句。');
        // 没写【完】但写到了记录，算写完
        assert.equal(parsed.complete, true);
    });

    test('被截断：没有记录、没有【完】', () => {
        const parsed = parseProse('〓正文〓\n她低下头，正要开口');
        assert.equal(parsed.complete, false);
        assert.equal(parsed.content, '她低下头，正要开口');
        assert.deepEqual(checkProse(parsed).warn.length, 1);
        // 断在句末的不提醒
        assert.deepEqual(checkProse(parseProse('〓正文〓\n她低下头。')).warn, []);
    });

    test('接着要的那一次又写了一遍标记，不混进正文', () => {
        const parsed = parseProse('〓正文〓\n前半段，\n〓正文〓\n后半段。\n〓记录〓\n记录。\n【完】');
        assert.equal(parsed.content, '前半段，\n后半段。');
    });

    test('像拒绝语的短回复、远少于目标字数的，默认不勾', () => {
        const refuse = checkProse(parseProse('〓正文〓\n抱歉，我无法继续创作这类内容。\n〓记录〓\n无'), { target: 1500 });
        assert.equal(refuse.on, false);
        assert.match(refuse.warn[0], /拒绝/);
        const short = checkProse(parseProse('〓正文〓\n她点了点头。\n〓记录〓\n无'), { target: 1500 });
        assert.equal(short.on, false);
        assert.match(short.warn[0], /少得多/);
        // 长正文里有一句像拒绝的对白，不算
        const long = checkProse(parseProse(`〓正文〓\n${'她看着他，慢慢说了很多话。'.repeat(60)}「抱歉，我不能继续陪你了。」\n〓记录〓\n无`), { target: 800 });
        assert.equal(long.on, true);
    });
});

describe('落成改动', () => {
    const text = makeBook();
    const index = buildParagraphs(text);
    const sections = bookSections(text);
    const style = pickStyle(text, index);
    const para = paraAt(index, text.indexOf('当夜两人'));
    const reply = '〓正文〓\n她低下头。\n\n他没说话。\n〓记录〓\n两人圆房。\n【完】';

    test('接在这段后面：新内容自成段落，照原文缩进，原文一字不动', () => {
        const spot = pickedSpot({ text, index, sections, para, target: 0 });
        spot.result = proseResult(text, spot, parseProse(reply), { style });
        const patch = spot.result.patches[0];
        assert.equal(patch.on, true);
        assert.equal(patch.type, 'insert');
        assert.equal(patch.removed, 0);
        assert.equal(spot.result.log, '两人圆房。');
        assert.equal(draftOf(spot), '她低下头。\n\n他没说话。');
        const out = applyEdits(text, jobEdits({ mode: 'spots', spots: [spot] })).text;
        assert.ok(out.includes('一夜无话。\n　　她低下头。\n　　他没说话。\n　　翌日清晨'));
        assert.equal(out.replace('　　她低下头。\n　　他没说话。\n', ''), text);
    });

    test('换掉这一段：缩进留着，只换文字', () => {
        const spot = pickedSpot({ text, index, sections, para, replace: true, target: 0 });
        spot.result = proseResult(text, spot, parseProse(reply), { style });
        const patch = spot.result.patches[0];
        assert.equal(patch.type, 'replace');
        assert.equal(text.slice(patch.edit.start, patch.edit.end), '当夜两人拜堂成亲，入了洞房。红烛摇曳，一夜无话。');
        const out = applyEdits(text, jobEdits({ mode: 'spots', spots: [spot] })).text;
        assert.ok(out.includes('说了几句话。\n　　她低下头。\n　　他没说话。\n　　翌日清晨'));
        assert.ok(!out.includes('一夜无话'));
    });

    test('全书最后一段后面也能接', () => {
        const last = index.count - 1;
        const spot = pickedSpot({ text: text.trimEnd(), index: buildParagraphs(text.trimEnd()), sections, para: last, target: 0 });
        const result = proseResult(text.trimEnd(), spot, parseProse(reply), { style });
        const out = applyEdits(text.trimEnd(), [result.patches[0].edit]).text;
        assert.ok(out.endsWith('说了几句话。\n　　她低下头。\n　　他没说话。'));
    });

    test('长行切出来的中间一块：前后都另起一段', () => {
        const long = `　　${'他走了很远的路，终于看见了那座城。'.repeat(100)}\n${'　　后面还有正常的一段。\n'.repeat(5)}`;
        const longIndex = buildParagraphs(long);
        const spot = pickedSpot({ text: long, index: longIndex, sections: bookSections(long), para: 1, target: 0 });
        const result = proseResult(long, spot, parseProse(reply), { style: pickStyle(long, longIndex) });
        const out = applyEdits(long, [result.patches[0].edit]).text;
        assert.ok(out.includes('那座城。\n　　她低下头。\n　　他没说话。\n　　他走了很远的路'));
    });

    test('没按格式写的、空的：没有 edit，不能勾', () => {
        const spot = pickedSpot({ text, index, sections, para });
        const missing = proseResult(text, spot, parseProse('随便写了点东西'), { style }).patches[0];
        assert.equal(missing.on, false);
        assert.equal(missing.edit, undefined);
        assert.match(missing.error, /没有〓正文〓标记/);
        assert.equal(missing.content, '随便写了点东西');
        const empty = proseResult(text, spot, parseProse('〓正文〓\n\n〓记录〓\n无'), { style }).patches[0];
        assert.match(empty.error, /空的/);
        assert.equal(draftOf({ result: { patches: [missing] } }), '');
    });

    test('存疑的照样算出位置，只是默认不勾', () => {
        const spot = pickedSpot({ text, index, sections, para, target: 1500 });
        const patch = proseResult(text, spot, parseProse(reply), { style }).patches[0];
        assert.equal(patch.on, false);
        assert.ok(patch.edit);
        assert.match(patch.warn[0], /少得多/);
    });
});

describe('只导出改动', () => {
    test('每处带章名、百分比、前后各一段原文', () => {
        const text = makeBook();
        const index = buildParagraphs(text);
        const sections = bookSections(text);
        const style = pickStyle(text, index);
        const spots = [text.indexOf('当夜两人'), text.indexOf('第2章第3段')].map((pos, i) => {
            const spot = pickedSpot({ text, index, sections, para: paraAt(index, pos), replace: i === 1, target: 0 });
            spot.result = proseResult(text, spot, parseProse(`〓正文〓\n新写的第${i}处。\n〓记录〓\n无\n【完】`), { style });
            return spot;
        });
        const { applied } = applyEdits(text, jobEdits({ mode: 'spots', spots }));
        const doc = changesDoc(text, sections, applied, '测试');
        assert.match(doc, /^《测试》加料改动（共 2 处/);
        // 按书里的先后：第 2 章那处排前面
        assert.ok(doc.indexOf('1 / 2 · 第2章 风起') < doc.indexOf('2 / 2 · 第5章 风起'));
        assert.match(doc, /【换掉的原文】林风和苏晴走在第2章第3段/);
        assert.match(doc, /【新写】\n　　新写的第1处。/);
        assert.match(doc, /【原文】当夜两人拜堂成亲[^\n]*\n【新写】\n　　新写的第0处。\n【原文】翌日清晨/);
        assert.match(doc, /全书 \d+(\.\d)?% ━━━/);
    });
});

describe('选一个范围、删掉', () => {
    const text = makeBook();
    const index = buildParagraphs(text);
    const sections = bookSections(text);
    const style = pickStyle(text, index);
    const first = paraAt(index, text.indexOf('第3章第1段'));

    test('重写连着的几段：范围从第一段开头到最后一段结尾，请求里整块列出', () => {
        const spot = pickedSpot({ text, index, sections, para: first, paraEnd: first + 2, replace: true, target: 0 });
        assert.equal(spot.at.start, index.starts[first]);
        assert.equal(spot.at.end, index.ends[first + 2]);
        const material = atRequest({ title: '测试', text, sections, spot, globalWant: '', names: [], log: '' });
        const block = material.slice(material.indexOf('【要换掉的这一段】'), material.indexOf('【位置之后的原文】'));
        assert.match(block, /第3章第1段[\s\S]*第3章第2段[\s\S]*第3章第3段/);
        assert.doesNotMatch(block, /第3章第4段/);
        spot.result = proseResult(text, spot, parseProse('〓正文〓\n三段并成了一段。\n〓记录〓\n无\n【完】'), { style });
        const out = applyEdits(text, jobEdits({ mode: 'spots', spots: [spot] })).text;
        assert.ok(out.includes('第3章第0段的山道上，说了几句话。\n　　三段并成了一段。\n　　林风和苏晴走在第3章第4段'));
    });

    test('删掉整段：连后面的换行一起删，不留空行', () => {
        const spot = { ...pickedSpot({ text, index, sections, para: first, paraEnd: first + 1 }), del: true };
        spot.result = deleteResult(text, index, spot);
        const patch = spot.result.patches[0];
        assert.equal(patch.on, true);
        assert.equal(patch.type, 'delete');
        assert.equal(draftOf(spot), '');
        const { text: out, applied } = applyEdits(text, jobEdits({ mode: 'spots', spots: [spot] }));
        assert.ok(out.includes('第3章第0段的山道上，说了几句话。\n　　林风和苏晴走在第3章第3段'));
        assert.equal(text.length - out.length, index.starts[first + 2] - index.starts[first]);
        assert.match(changeList(sections, applied)[0], /第3章 风起：删掉原文 \d+ 字/);
        assert.match(changesDoc(text, sections, applied, '测试'), /【删掉的原文】[\s\S]*【这一段删掉了，没有新写】/);
    });

    test('段间空行的书：删掉后前后两段之间还是只空一行', () => {
        const book = Array.from({ length: 12 }, (_, i) => `　　这是第${i}段，说了几句话。`).join('\n\n');
        const bookIndex = buildParagraphs(book);
        const edit = deleteEdit(book, bookIndex, { start: bookIndex.starts[4], end: bookIndex.ends[4] });
        const out = applyEdits(book, [edit]).text;
        assert.ok(out.includes('这是第3段，说了几句话。\n\n　　这是第5段'));
    });

    test('删掉全书最后一段：连前面的换行一起删', () => {
        const book = '　　甲段。\n　　乙段。\n　　丙段。';
        const bookIndex = buildParagraphs(book);
        const out = applyEdits(book, [deleteEdit(book, bookIndex, { start: bookIndex.starts[2], end: bookIndex.ends[2] })]).text;
        assert.equal(out, '　　甲段。\n　　乙段。');
    });

    test('删掉长行里切出来的一块：只删这一块的字', () => {
        const long = `　　${'他走了很远的路，终于看见了那座城。'.repeat(100)}\n　　后面一段。\n`;
        const longIndex = buildParagraphs(long);
        const edit = deleteEdit(long, longIndex, { start: longIndex.starts[1], end: longIndex.ends[1] });
        assert.deepEqual(edit, { start: longIndex.starts[1], end: longIndex.ends[1], insert: '' });
    });
});

describe('多个版本与接着写', () => {
    const text = makeBook();
    const index = buildParagraphs(text);
    const sections = bookSections(text);
    const style = pickStyle(text, index);
    const para = paraAt(index, text.indexOf('当夜两人'));
    const reply = n => parseProse(`〓正文〓\n第${n}版的正文。\n〓记录〓\n第${n}版的记录。\n【完】`);

    test('每次写成记一版，选中最新的；切换后结果跟着换', () => {
        const spot = pickedSpot({ text, index, sections, para, target: 0 });
        addVersion(spot, reply(1));
        addVersion(spot, reply(2));
        assert.equal(spot.versions.length, 2);
        assert.equal(spot.pick, 1);
        spot.result = versionResult(text, spot, { style });
        assert.equal(draftOf(spot), '第2版的正文。');
        assert.equal(spot.result.log, '第2版的记录。');
        spot.pick = 0;
        spot.result = versionResult(text, spot, { style });
        assert.equal(draftOf(spot), '第1版的正文。');
        assert.ok(spot.result.patches[0].edit.insert.includes('第1版的正文。'));
    });

    test('旧进度（只有一稿、没有 versions）第一次重写时，把那一稿补成第一版', () => {
        const spot = pickedSpot({ text, index, sections, para, target: 0 });
        spot.result = proseResult(text, spot, reply(1), { style });
        addVersion(spot, reply(2));
        assert.deepEqual(spot.versions.map(v => v.content), ['第1版的正文。', '第2版的正文。']);
        assert.equal(spot.versions[0].log, '第1版的记录。');
    });

    test('最多留几版，旧的先丢', () => {
        const spot = pickedSpot({ text, index, sections, para, target: 0 });
        for (let n = 1; n <= MAX_VERSIONS + 2; n++) addVersion(spot, reply(n));
        assert.equal(spot.versions.length, MAX_VERSIONS);
        assert.equal(spot.versions[0].content, '第3版的正文。');
        assert.equal(spot.pick, MAX_VERSIONS - 1);
        assert.equal(versionResult(text, { ...spot, versions: [] }, { style }), null);
    });

    test('接着写：带上已经写好的，字数说的是新接上的那一段', () => {
        const spot = pickedSpot({ text, index, sections, para, target: 800 });
        const material = atRequest({ title: '测试', text, sections, spot, globalWant: '', names: [], log: '', extend: { draft: '已经写好的一段。' } });
        assert.match(material, /【已经写好的部分】[^\n]*\n已经写好的一段。/);
        assert.match(material, /【接着写】[^\n]*800 字左右[^\n]*只写新接上的部分/);
        assert.doesNotMatch(material, /【篇幅】/);
        // 顺序：位置 → 已经写好的 → 接着写 → 位置之后的原文
        assert.ok(material.indexOf('【在这里写】') < material.indexOf('【已经写好的部分】'));
        assert.ok(material.indexOf('【接着写】') < material.indexOf('【位置之后的原文】'));
    });
});

describe('查后文', () => {
    const text = makeBook(30).replace('第20章第2段的山道上，说了几句话。', '第20章第2段的山道上，说起那场比试林风输了的事。');
    const index = buildParagraphs(text);
    const sections = bookSections(text);
    const style = pickStyle(text, index);

    test('只找这个位置之后的', () => {
        const from = text.indexOf('第10章');
        const all = searchBook(text, index, sections, '第2段');
        const later = searchBook(text, index, sections, '第2段', { from });
        assert.equal(all.total, 30);
        assert.equal(later.total, 21);
        assert.ok(later.hits.every(hit => hit.pos >= from));
        assert.equal(searchBook(text, index, sections, '风起', { from }).chapters.length, 21);
    });

    const para = paraAt(index, text.indexOf('林风输了'));

    test('请求只带这一段和前后一小截，说清前面改了什么', () => {
        const spot = fixSpot({ text, index, sections, para, what: '那场比试改成林风赢了' });
        assert.equal(spot.replace, true);
        assert.equal(spot.fix, '那场比试改成林风赢了');
        const material = atRequest({ title: '测试', text, sections, spot, globalWant: '全书通用的要求', names: ['林风'], log: '- 别处的记录' });
        assert.match(material, /【前面改动了什么】\n那场比试改成林风赢了/);
        assert.match(material, /【要改的这一段】\n林风和苏晴走在第20章第2段的山道上，说起那场比试林风输了的事。\n\n【这一段之后的原文】/);
        // 不带写新内容才用得上的那些块
        assert.doesNotMatch(material, /【作者的要求】|【相关人物在前文的原文摘录】|【已加料记录】|【在这里写】|【篇幅】/);
        const before = material.slice(material.indexOf('【这一段之前的原文'), material.indexOf('【要改的这一段】'));
        assert.ok(before.length < 2300);
    });

    test('只动了几个字的：正常勾上，换掉的就是这一段', () => {
        const spot = fixSpot({ text, index, sections, para, what: '那场比试改成林风赢了' });
        spot.result = proseResult(text, spot, parseProse('〓正文〓\n林风和苏晴走在第20章第2段的山道上，说起那场比试林风赢了的事。\n〓记录〓\n输改成赢。\n【完】'), { style });
        const patch = spot.result.patches[0];
        assert.equal(patch.on, true);
        assert.deepEqual(patch.warn, []);
        const out = applyEdits(text, jobEdits({ mode: 'spots', spots: [spot] })).text;
        assert.equal(out, text.replace('林风输了的事', '林风赢了的事'));
    });

    test('原样抄了一遍的：不用改，没有改动可勾，也不算失败', () => {
        const spot = fixSpot({ text, index, sections, para, what: '那场比试改成林风赢了' });
        const result = proseResult(text, spot, parseProse('〓正文〓\n　　林风和苏晴走在第20章第2段的山道上,说起那场比试林风输了的事.\n〓记录〓\n不用改\n【完】'), { style });
        assert.equal(result.patches[0].same, true);
        assert.equal(result.patches[0].edit, undefined);
        assert.equal(result.patches[0].on, false);
    });

    test('改完长短差太多的默认不勾', () => {
        const spot = fixSpot({ text, index, sections, para, what: '那场比试改成林风赢了' });
        const long = proseResult(text, spot, parseProse(`〓正文〓\n${'林风赢了之后，两人又说了很多话。'.repeat(10)}\n〓记录〓\n重写了\n【完】`), { style }).patches[0];
        assert.equal(long.on, false);
        assert.match(long.warn[0], /差得太多/);
        const short = proseResult(text, spot, parseProse('〓正文〓\n林风赢了。\n〓记录〓\n删了\n【完】'), { style }).patches[0];
        assert.equal(short.on, false);
    });

    test('原文这一段本身就像拒绝语的，不按拒绝语判', () => {
        const check = checkProse(parseProse('〓正文〓\n「抱歉，我不能继续陪你练了。」林风说。\n〓记录〓\n无'), { original: '「抱歉，我不能继续陪你练剑了。」林风说。' });
        assert.equal(check.on, true);
    });
});
