// 按结构解析文本的几处边界情况：内容里出现和结构标记长得一样的东西时，不能被切错、不能被吞掉
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { findMark } from '../endmark.js';
import { parseClose } from '../volume-close.js';
import { splitArchive } from '../world-state.js';
import { splitDigest } from '../discussion.js';
import { parseTidy } from '../light.js';
import { mergeOutline, mergePlanOutline, splitOutline } from '../outline-patch.js';
import { bookInfo } from '../chunking.js';
import { formatRules, parseRules } from '../book-rules.js';
import { outlineHasVolume } from '../planning.js';

describe('按标记拆模型回复：只认行首的标记', () => {
    test('findMark 优先行首，找不到才退回任意位置', () => {
        const text = '前面提到【甲】一下\n【甲】正文';
        assert.equal(findMark(text, '【甲】'), text.lastIndexOf('【甲】'));
        assert.equal(findMark('好的。【甲】接在句子后面', '【甲】'), 3);
        assert.equal(findMark('**【甲】**\n【甲】', '【甲】', { last: true }), 8);
        assert.equal(findMark('没有', '【甲】'), -1);
    });

    test('收卷：卷回顾里提到【前情提要】不会被切开', () => {
        const parts = parseClose('【卷回顾】她读到奶奶写的【前情提要】一样的日记。\n【前情提要】全书前情。\n【总纲修订】本卷完成：与计划一致');
        assert.equal(parts.review, '她读到奶奶写的【前情提要】一样的日记。');
        assert.equal(parts.recap, '全书前情。');
    });

    test('定稿：剧情状态里提到【本章摘要】', () => {
        const parts = splitArchive('【剧情状态】\n- 她把【本章摘要】写进了日记\n【本章摘要】\n摘要\n【变化依据】\n无');
        assert.match(parts.state, /写进了日记/);
        assert.equal(parts.summary, '摘要');
    });

    test('整理定案、轻量整理照样按行首切', () => {
        assert.equal(splitDigest('【定案】\n定稿里写着【未定】二字的牌子\n【未定】\n无').settled, '定稿里写着【未定】二字的牌子');
        assert.equal(parseTidy('【剧情状态】\n墙上贴着【看点记录】\n【看点记录】\n雨天：1 次').state, '墙上贴着【看点记录】');
    });
});

describe('总纲按卷合并：卷后面的 Markdown 附录原样保留', () => {
    const outline = ['全书主线', '', '## 第一卷：甲', '目标｜一', '', '## 第二卷：乙', '目标｜二', '### 尾声', '收尾', '', '## 配角支线', '唐棠×方寸：第二卷在一起'].join('\n');

    test('收卷改写最后一卷：附录还在、不重复，卷自己的小节跟着换掉', () => {
        const merged = mergeOutline(outline, '本卷完成：与计划一致\n〔第2卷〕\n## 第二卷：乙\n目标｜二（改）', 1);
        assert.match(merged.text, /## 第二卷：乙（?[^\n]*\n目标｜二（改）\n\n## 配角支线\n唐棠×方寸/);
        assert.doesNotMatch(merged.text, /### 尾声/, '卷自己的小节属于这一卷，跟着新写法换掉');
        assert.deepEqual(merged.shrunk, []);
    });

    test('模型照抄了附录时不重复', () => {
        const merged = mergeOutline(outline, '本卷完成：与计划一致\n〔第2卷〕\n## 第二卷：乙\n目标｜二（改）\n\n## 配角支线\n唐棠×方寸：被模型改了', 1);
        assert.equal(merged.text.match(/## 配角支线/g).length, 1);
        assert.match(merged.text, /第二卷在一起/);
    });

    test('收卷标完成时「实际写成」写在附录之前', () => {
        const merged = mergeOutline(outline, '本卷完成：主角提前离开', 2);
        assert.match(merged.text, /实际写成：主角提前离开\n\n## 配角支线/);
    });

    test('规划后续卷：改写、删掉带附录的卷，附录都留着', () => {
        const changed = mergePlanOutline(outline, { head: '', volumes: [{ volume: 2, content: '## 第二卷：乙\n新计划' }], remove: [] }, 1);
        assert.match(changed.text, /新计划\n\n## 配角支线/);
        const removed = mergePlanOutline(outline, { head: '', volumes: [], remove: [2] }, 1);
        assert.match(removed.text, /## 第一卷：甲[\s\S]*## 配角支线/);
        assert.doesNotMatch(removed.text, /## 第二卷/);
    });

    test('纯文本总纲不拆附录（「一、」这类行在卷正文里常是列表）', () => {
        const plain = ['第一卷 甲', '一、开端', '二、高潮', '', '第二卷 乙', '一、开端'].join('\n');
        const merged = mergePlanOutline(plain, { head: '', volumes: [{ volume: 2, content: '第二卷 乙\n新计划' }], remove: [] }, 1);
        assert.doesNotMatch(splitOutline(merged.text).sections.at(-1).lines.join('\n'), /一、开端/);
    });
});

describe('续写：原作结尾取故事正文的最后一章', () => {
    const body = Array.from({ length: 6 }, (_, i) => `第${i + 1}章 标题\n正文${i + 1}。`).join('\n\n');
    for (const tail of ['后记\n感谢大家。', '完本感言\n感谢大家。', '番外一 多年以后\n孩子长大了。', '作者的话\n新书见。']) {
        test(`末尾是「${tail.split('\n')[0]}」`, () => {
            const info = bookInfo(`${body}\n\n第7章 大结局\n两人重逢，故事结束。\n\n${tail}`);
            assert.equal(info.lastChapterTitle, '第7章 大结局');
            assert.equal(info.lastChapterNumber, 7);
            assert.match(info.ending, /故事结束。$/);
        });
    }

    test('尾声、终章是故事正文，照常当最后一章', () => {
        const info = bookInfo(`${body}\n\n尾声\n多年后他们又见面了。`);
        assert.equal(info.lastChapterTitle, '尾声');
        assert.match(info.ending, /又见面了。$/);
    });
});

describe('本书设置：要求正文里像标记的行不被吞掉', () => {
    test('排纲要求里的【节奏】【结构】行原样留着', () => {
        const rules = { pace: '舒缓', plan: '每章 3000 字\n【节奏】前三卷慢，后面快\n【结构】每卷一个副本', write: '对白短句' };
        const back = parseRules(formatRules(rules));
        assert.equal(back.plan, rules.plan);
        assert.equal(back.pace, '舒缓');
        assert.equal(back.write, '对白短句');
    });

    test('单行栏目只认合法取值，不合法的算正文', () => {
        assert.equal(parseRules('【核心看点】\n甜\n【节奏】很慢的那种').focus, '甜\n【节奏】很慢的那种');
        assert.equal(parseRules('【节奏】张弛').pace, '张弛');
    });
});

describe('收卷后判断总纲里有没有下一卷', () => {
    const book = text => ({ entries: { 0: { uid: 0, comment: '全书总纲', key: ['【全书总纲】'], content: text } } });
    const zh = n => ['', '一', '二', '三', '四'][n];

    test('只看卷标题行，正文里顺带提到的不算', () => {
        const text = '## 第一卷：甲\n一\n## 第二卷：乙\n第二卷之后：待定\n番外设想：第三卷可以写他们的孩子';
        assert.equal(outlineHasVolume(book(text), 3, zh), false);
        assert.equal(outlineHasVolume(book(`${text}\n## 第三卷：丙\n计划`), 3, zh), true);
    });

    test('切不开卷的总纲退回看正文', () => {
        assert.equal(outlineHasVolume(book('后面打算写第三卷'), 3, zh), true);
    });
});
