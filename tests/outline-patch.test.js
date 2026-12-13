import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    headingNumber, splitOutline, segmentedOutline, parseOutlineRevision, mergeOutline,
    volumesMentioned, lostVolumes, mergePlanOutline,
} from '../outline-patch.js';

// 一份典型的总纲：开头的全书主线 + 五卷 + 末尾的【暗线】【结局】尾段
const OUTLINE = `全书主线：林远从外门弟子一路成长为青云宗宗主。
核心冲突：正魔两道的百年恩怨。

## 第一卷：入门
林远拜入青云宗外门，结识苏晴，与赵乾结怨。
收卷状态：林远炼气三层。

## 第二卷：大比
宗门大比，林远击败赵乾夺魁，进入内门。

## 第三卷：下山
林远下山历练，卷入魔教阴谋。
第一卷里埋下的玉佩在这一卷揭开来历。

## 第四卷：魔劫
魔教攻山，苏晴重伤。

## 第五卷：归宗
林远回宗平乱。

【暗线】宗主是魔教卧底（未揭示，第五卷揭开）

【结局】林远继任宗主，与苏晴携手。`;

const sectionText = (split, number) => split.sections.find(section => section.number === number).lines.join('\n');

describe('headingNumber', () => {
    test('认 Markdown 标题、加粗、括号前缀和中文/阿拉伯数字', () => {
        assert.equal(headingNumber('## 第一卷：入门'), 1);
        assert.equal(headingNumber('**第12卷 风云再起**'), 12);
        assert.equal(headingNumber('【第三卷】下山'), 3);
        assert.equal(headingNumber('（第二十一卷）'), 21);
        assert.equal(headingNumber('> 第 4 卷'), 4);
        assert.equal(headingNumber('「第五卷」'), 5);
        assert.equal(headingNumber('第两卷'), 2);
    });

    test('以句号/问号/省略号收尾的句子不算标题', () => {
        assert.equal(headingNumber('第三卷里林远终于明白了真相。'), null);
        assert.equal(headingNumber('第三卷会不会太长？'), null);
        assert.equal(headingNumber('第三卷……'), null);
    });

    test('超过 60 个字的行不算标题', () => {
        assert.equal(headingNumber(`第三卷${'长'.repeat(60)}`), null);
        assert.equal(headingNumber(`第三卷${'长'.repeat(50)}`), 3);
    });

    test('「第N卷之后：待定」是收尾说明，不是标题', () => {
        assert.equal(headingNumber('第8卷之后：待定'), null);
        assert.equal(headingNumber('## 第八卷之后：待定'), null);
    });

    test('行首不是「第N卷」的不算；空值安全', () => {
        assert.equal(headingNumber('回顾第三卷'), null);
        assert.equal(headingNumber('第三章 夜探'), null);
        assert.equal(headingNumber(''), null);
        assert.equal(headingNumber(null), null);
        assert.equal(headingNumber(undefined), null);
    });
});

describe('splitOutline', () => {
    test('切出 head 和各卷，尾段落在最后一卷', () => {
        const split = splitOutline(OUTLINE);
        assert.deepEqual(split.sections.map(section => section.number), [1, 2, 3, 4, 5]);
        assert.deepEqual(split.head, ['全书主线：林远从外门弟子一路成长为青云宗宗主。', '核心冲突：正魔两道的百年恩怨。', '']);
        assert.match(sectionText(split, 5), /【暗线】宗主是魔教卧底/);
        assert.match(sectionText(split, 5), /【结局】林远继任宗主/);
    });

    test('切分不丢字：head + 各段拼回去等于原文', () => {
        const split = splitOutline(OUTLINE);
        const joined = [...split.head, ...split.sections.flatMap(section => section.lines)].join('\n');
        assert.equal(joined, OUTLINE);
    });

    test('卷号只往后走：正文里以「第一卷」开头的回顾行不开新段', () => {
        const split = splitOutline(OUTLINE);
        assert.equal(split.sections.length, 5);
        assert.match(sectionText(split, 3), /第一卷里埋下的玉佩/);
    });

    test('卷号倒退的标题行并进当前段；同号标题算延续', () => {
        const split = splitOutline('第二卷：甲\n内容甲\n第一卷：回顾\n第二卷（续）\n内容乙\n第三卷：丙');
        assert.deepEqual(split.sections.map(section => section.number), [2, 3]);
        assert.deepEqual(split.sections[0].lines, ['第二卷：甲', '内容甲', '第一卷：回顾', '第二卷（续）', '内容乙']);
    });

    test('一个卷标题都没有时返回 null', () => {
        assert.equal(splitOutline('全书只有一个大概的方向，还没分卷。'), null);
        assert.equal(splitOutline(''), null);
        assert.equal(splitOutline(null), null);
    });

    test('Windows 换行统一成 \\n', () => {
        const split = splitOutline('主线\r\n第一卷\r\n内容\r\n第二卷\r\n内容2');
        assert.deepEqual(split.sections[0].lines, ['第一卷', '内容']);
    });

    test('「第N卷之后：待定」留在上一卷里', () => {
        const split = splitOutline('第七卷：终战\n决战魔尊。\n第七卷之后：待定');
        assert.equal(split.sections.length, 1);
        assert.deepEqual(split.sections[0].lines, ['第七卷：终战', '决战魔尊。', '第七卷之后：待定']);
    });
});

describe('segmentedOutline', () => {
    test('每卷前加「〔第N卷〕」，head 在最前', () => {
        const text = segmentedOutline(OUTLINE);
        assert.ok(text.startsWith('全书主线：'));
        for (const n of [1, 2, 3, 4, 5]) assert.ok(text.includes(`〔第${n}卷〕\n## 第`), `缺第${n}卷分段`);
        // 尾段在第五卷分段里，模型改第五卷时才知道要带上
        assert.ok(text.indexOf('〔第5卷〕') < text.indexOf('【暗线】'));
    });

    test('切不开时原样返回', () => {
        assert.equal(segmentedOutline('没有分卷'), '没有分卷');
        assert.equal(segmentedOutline(null), '');
    });

    test('没有 head 时不留空段', () => {
        assert.equal(segmentedOutline('第一卷\n甲\n第二卷\n乙'), '〔第1卷〕\n第一卷\n甲\n\n〔第2卷〕\n第二卷\n乙');
    });
});

describe('parseOutlineRevision', () => {
    test('拆出「本卷完成」说明和各卷新写法', () => {
        const { note, revised } = parseOutlineRevision(`本卷完成：林远提前进入内门，赵乾没有死。
〔第3卷〕
## 第三卷：下山
林远带着赵乾下山。

〔第五卷〕
林远回宗，赵乾倒戈。`);
        assert.equal(note, '林远提前进入内门，赵乾没有死。');
        assert.deepEqual([...revised.keys()], [3, 5]);
        assert.equal(revised.get(3), '## 第三卷：下山\n林远带着赵乾下山。');
        assert.equal(revised.get(5), '林远回宗，赵乾倒戈。');
    });

    test('「与计划一致」且没有分卷修订', () => {
        const { note, revised } = parseOutlineRevision('本卷完成：与计划一致');
        assert.equal(note, '与计划一致');
        assert.equal(revised.size, 0);
    });

    test('允许加粗、Markdown 前缀和半角冒号', () => {
        const { note, revised } = parseOutlineRevision('**本卷完成**: 主线照旧。\n**〔第 4 卷〕**\n魔教攻山推迟。');
        assert.equal(note, '主线照旧。');
        assert.equal(revised.get(4), '魔教攻山推迟。');
    });

    test('分隔行必须独占一行：句子里提到〔第4卷〕不算', () => {
        const { revised } = parseOutlineRevision('本卷完成：按〔第4卷〕的安排推进。');
        assert.equal(revised.size, 0);
    });

    test('空的分卷段被丢掉', () => {
        const { revised } = parseOutlineRevision('本卷完成：略\n〔第4卷〕\n\n〔第5卷〕\n新写法');
        assert.deepEqual([...revised.keys()], [5]);
    });

    test('独占一行的【第N卷】也认（模型常把〔〕写成【】）；句子里的【第4卷】不认', () => {
        assert.equal(parseOutlineRevision('本卷完成：略\n【第4卷】\n新写法').revised.get(4), '新写法');
        assert.equal(parseOutlineRevision('本卷完成：按【第4卷】的安排推进。').revised.size, 0);
    });

    test('〔〕里带卷名、后面跟冒号的分隔行都认', () => {
        const { note, revised } = parseOutlineRevision('本卷完成：略\n〔第三卷 转〕\n三\n〔第十二卷：风起〕：\n十二\n**〔第3卷〕**：\n再三');
        assert.equal(note, '略');
        assert.equal(revised.get(12), '十二');
        assert.equal(revised.get(3), '再三');
    });

    test('忘了写分隔行、直接写卷标题时，按卷标题分段，不并进说明', () => {
        const { note, revised, loose } = parseOutlineRevision('本卷完成：赵乾没死。\n## 第四卷 合\n新四卷');
        assert.equal(note, '赵乾没死。');
        assert.equal(revised.get(4), '## 第四卷 合\n新四卷');
        assert.deepEqual(loose, [4]);
    });

    test('说明里「第三卷的决战推迟了」这种句子不当卷标题', () => {
        const { note, revised } = parseOutlineRevision('本卷完成：略\n第三卷的决战推迟到第四卷');
        assert.equal(revised.size, 0);
        assert.match(note, /第三卷的决战/);
    });

    test('说明过长时给提醒', () => {
        const { warnings } = parseOutlineRevision(`本卷完成：${Array.from({ length: 10 }, (_, i) => `第 ${i} 行`).join('\n')}`);
        assert.equal(warnings.length, 1);
    });

    test('没写「本卷完成：」时整段前文都是说明', () => {
        assert.equal(parseOutlineRevision('林远提前突破。').note, '林远提前突破。');
        assert.equal(parseOutlineRevision('').note, '');
        assert.equal(parseOutlineRevision(null).note, '');
    });
});

describe('mergeOutline（收卷）', () => {
    test('本卷标「（已完成）」并附「实际写成」，后续卷按修订整段替换，没提到的逐字保留', () => {
        const result = mergeOutline(OUTLINE, `本卷完成：林远在大比中落败，靠奇遇进入内门。
〔第3卷〕
## 第三卷：下山
林远为雪耻下山，卷入魔教阴谋，结识魔教圣女。`, 2);
        const split = splitOutline(result.text);
        assert.equal(result.foundClosing, true);
        assert.deepEqual(result.changed, [3]);
        assert.deepEqual(result.ignored, []);
        assert.equal(split.sections[1].lines[0], '## 第二卷：大比（已完成）');
        assert.ok(sectionText(split, 2).includes('实际写成：林远在大比中落败，靠奇遇进入内门。'));
        // 第三卷沿用原标题行，正文替换
        assert.equal(split.sections[2].lines[0], '## 第三卷：下山');
        assert.ok(sectionText(split, 3).includes('结识魔教圣女'));
        assert.ok(!sectionText(split, 3).includes('玉佩'));
        // 第一、四、五卷和 head 逐字保留
        const old = splitOutline(OUTLINE);
        for (const n of [1, 4, 5]) assert.equal(sectionText(split, n), sectionText(old, n));
        assert.ok(result.text.startsWith('全书主线：林远从外门弟子一路成长为青云宗宗主。\n核心冲突'));
    });

    test('「与计划一致」不加「实际写成」', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：与计划一致', 1);
        assert.ok(!result.text.includes('实际写成'));
        assert.ok(result.text.includes('## 第一卷：入门（已完成）'));
        assert.equal(result.note, '与计划一致');
    });

    test('「与原计划一致」也不加', () => {
        assert.ok(!mergeOutline(OUTLINE, '本卷完成：与原计划一致。', 1).text.includes('实际写成'));
    });

    test('标题里已有「已完成」不重复加', () => {
        const old = '第一卷：入门（已完成）\n甲\n\n第二卷：大比\n乙';
        const result = mergeOutline(old, '本卷完成：与计划一致', 1);
        assert.ok(!result.text.includes('（已完成）（已完成）'));
    });

    test('本卷及之前的卷、总纲里没有的卷：给了也不收，记进 ignored', () => {
        const result = mergeOutline(OUTLINE, `本卷完成：与计划一致
〔第1卷〕
改写第一卷
〔第3卷〕
改写第三卷
〔第9卷〕
凭空补一卷`, 3);
        assert.deepEqual(result.ignored.sort((a, b) => a - b), [1, 3, 9]);
        assert.deepEqual(result.changed, []);
        assert.ok(!result.text.includes('改写第一卷'));
        assert.ok(!result.text.includes('改写第三卷'));
        assert.ok(!result.text.includes('凭空补一卷'));
        assert.ok(result.text.includes('林远拜入青云宗外门'));
    });

    test('已写完的卷永远不变（除本卷加标记外）', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：变了\n〔第2卷〕\n乱改\n〔第4卷〕\n第四卷新写法', 3);
        const split = splitOutline(result.text);
        const old = splitOutline(OUTLINE);
        assert.equal(sectionText(split, 1), sectionText(old, 1));
        assert.equal(sectionText(split, 2), sectionText(old, 2));
    });

    test('修订里重复写的卷标题被去掉，用原标题行', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：略\n〔第4卷〕\n**第四卷：魔劫降临**\n\n魔教提前攻山。', 3);
        const split = splitOutline(result.text);
        assert.deepEqual(split.sections[3].lines.slice(0, 2), ['## 第四卷：魔劫', '魔教提前攻山。']);
        assert.ok(!result.text.includes('魔劫降临'));
    });

    test('修订只有一行卷标题时等于没改', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：略\n〔第4卷〕\n第四卷：魔劫', 3);
        assert.deepEqual(result.changed, []);
        assert.ok(result.text.includes('魔教攻山，苏晴重伤。'));
    });

    test('改最后一卷时模型漏掉的尾段原样补回', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：略\n〔第5卷〕\n林远回宗，正魔决战。', 4);
        assert.deepEqual(result.keptBlocks, ['暗线', '结局']);
        assert.ok(result.text.includes('林远回宗，正魔决战。'));
        assert.ok(result.text.includes('【暗线】宗主是魔教卧底'));
        assert.ok(result.text.includes('【结局】林远继任宗主'));
    });

    test('模型改写了尾段的不重复补', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：略\n〔第5卷〕\n林远回宗。\n\n【暗线】宗主其实是被胁迫的。', 4);
        assert.deepEqual(result.keptBlocks, ['结局']);
        assert.equal(result.text.match(/【暗线】/g).length, 1);
        assert.ok(result.text.includes('宗主其实是被胁迫的'));
    });

    test('新写法比原来短很多时记进 shrunk', () => {
        const old = `第一卷\n甲\n\n第二卷\n${'林远历经种种磨难，'.repeat(10)}`;
        const result = mergeOutline(old, '本卷完成：略\n〔第2卷〕\n林远成功。', 1);
        assert.deepEqual(result.shrunk, [2]);
        const ok = mergeOutline(old, `本卷完成：略\n〔第2卷〕\n${'林远历经种种考验，'.repeat(9)}`, 1);
        assert.deepEqual(ok.shrunk, []);
    });

    test('收的卷不在总纲里：foundClosing = false，其余照常', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：略', 7);
        assert.equal(result.foundClosing, false);
        assert.ok(!result.text.includes('（已完成）'));
    });

    test('旧总纲切不开返回 null', () => {
        assert.equal(mergeOutline('没有分卷的总纲', '本卷完成：略', 1), null);
    });

    test('卷后的空行留在原地，相邻卷之间仍有空行', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：略\n〔第3卷〕\n新第三卷', 2);
        assert.ok(result.text.includes('新第三卷\n\n## 第四卷：魔劫'));
    });

    test('收最后一卷时「实际写成」不该混进【结局】尾段', () => {
        const result = mergeOutline(OUTLINE, '本卷完成：林远没有继任，而是云游四方。', 5);
        assert.ok(result.text.includes('林远回宗平乱。\n实际写成：林远没有继任，而是云游四方。\n\n【暗线】'), result.text);
        assert.ok(result.text.endsWith('【结局】林远继任宗主，与苏晴携手。'), result.text);
    });
});

describe('volumesMentioned / lostVolumes', () => {
    test('标题和正文里的「第N卷」都算，中文数字和阿拉伯数字等价', () => {
        assert.deepEqual([...volumesMentioned('第一卷：甲\n第 2 卷\n回顾第十卷的伏笔')].sort((a, b) => a - b), [1, 2, 10]);
    });

    test('整份替换后丢了哪几卷', () => {
        const next = '## 第一卷：入门\n…\n## 第二卷：大比\n…\n## 第三卷：下山\n…\n## 第五卷：归宗';
        assert.deepEqual(lostVolumes(OUTLINE, next), [4]);
    });

    test('改成另一种数字写法不算丢', () => {
        assert.deepEqual(lostVolumes('第一卷\n第二卷', '第1卷\n第2卷'), []);
    });

    test('结果按卷号排序；空值安全', () => {
        assert.deepEqual(lostVolumes('第十卷 第三卷 第一卷', ''), [1, 3, 10]);
        assert.deepEqual(lostVolumes(null, null), []);
    });
});

describe('mergePlanOutline（规划后续卷）', () => {
    const OLD = `全书主线：林远成长为宗主。

## 第一卷：入门
林远入宗。

## 第二卷：大比
大比夺魁。

## 第三卷：下山
下山历练。

第三卷之后：待定`;

    test('已写的卷不动；未写的卷整段替换；新卷追加并去掉旧的「之后：待定」', () => {
        const result = mergePlanOutline(OLD, {
            volumes: [
                { volume: 1, content: '乱改第一卷' },
                { volume: 3, content: '## 第三卷：入魔\n林远被逐出师门，堕入魔道。' },
                { volume: 4, content: '林远在魔教站稳脚跟。\n第四卷之后：待定' },
            ],
        }, 2);
        assert.deepEqual(result.ignored, [1]);
        assert.deepEqual(result.changed, [3]);
        assert.deepEqual(result.added, [4]);
        assert.equal(result.text, `全书主线：林远成长为宗主。

## 第一卷：入门
林远入宗。

## 第二卷：大比
大比夺魁。

## 第三卷：入魔
林远被逐出师门，堕入魔道。

## 第四卷
林远在魔教站稳脚跟。
第四卷之后：待定`);
    });

    test('新写法第一行是本卷标题时用新标题（卷名可能改了），否则沿用旧标题', () => {
        const renamed = mergePlanOutline(OLD, { volumes: [{ volume: 3, content: '第三卷：江湖\n闯荡江湖。' }] }, 2);
        assert.ok(renamed.text.includes('第三卷：江湖\n闯荡江湖。'));
        assert.ok(!renamed.text.includes('## 第三卷：下山'));
        const kept = mergePlanOutline(OLD, { volumes: [{ volume: 3, content: '闯荡江湖。' }] }, 2);
        assert.ok(kept.text.includes('## 第三卷：下山\n闯荡江湖。'));
    });

    test('新卷标题照着已有卷的样子起：中文数字 + 同样的 Markdown 前缀', () => {
        const result = mergePlanOutline(OLD, { volumes: [{ volume: 12, content: '后期剧情' }] }, 3);
        assert.ok(result.text.includes('## 第十二卷\n后期剧情'));
    });

    test('已有卷用阿拉伯数字时新卷也用阿拉伯数字', () => {
        const result = mergePlanOutline('第1卷 起\n甲\n\n第2卷 承\n乙', { volumes: [{ volume: 3, content: '丙' }] }, 2);
        assert.ok(result.text.endsWith('第3卷\n丙'));
    });

    test('volume 可以是数字、数字字符串或「第N卷」', () => {
        const result = mergePlanOutline(OLD, { volumes: [{ volume: '4', content: '甲' }, { volume: '第五卷', content: '乙' }, { volume: 6, content: '丙' }] }, 3);
        assert.deepEqual(result.added, [4, 5, 6]);
    });

    test('新卷按卷号插入，不管 patch 里的顺序', () => {
        const result = mergePlanOutline(OLD, { volumes: [{ volume: 5, content: '五' }, { volume: 4, content: '四' }] }, 3);
        assert.ok(result.text.indexOf('## 第四卷') < result.text.indexOf('## 第五卷'));
    });

    test('空 content、无法识别的卷号被跳过', () => {
        const result = mergePlanOutline(OLD, { volumes: [{ volume: 4, content: '   ' }, { volume: 'abc', content: '甲' }, null, { content: '乙' }] }, 3);
        assert.deepEqual(result.added, []);
        assert.deepEqual(result.changed, []);
    });

    test('remove：删掉未写的卷；已写的卷删不掉；同时给了新写法的以新写法为准', () => {
        const old = '第一卷\n甲\n\n第二卷\n乙\n\n第三卷\n丙\n\n第四卷\n丁';
        const result = mergePlanOutline(old, { volumes: [{ volume: 3, content: '丙改' }], remove: [1, 3, 4] }, 2);
        assert.deepEqual(result.removed, [4]);
        assert.deepEqual(result.ignored, [1]);
        assert.deepEqual(result.changed, [3]);
        assert.equal(result.text, '第一卷\n甲\n\n第二卷\n乙\n\n第三卷\n丙改');
    });

    test('head 非空时替换开头，相同则不算改动', () => {
        const changed = mergePlanOutline(OLD, { head: '全书主线：林远亦正亦邪。' }, 3);
        assert.equal(changed.headChanged, true);
        assert.ok(changed.text.startsWith('全书主线：林远亦正亦邪。\n\n## 第一卷'));
        const same = mergePlanOutline(OLD, { head: ' 全书主线：林远成长为宗主。 ' }, 3);
        assert.equal(same.headChanged, false);
        assert.equal(mergePlanOutline(OLD, { head: '' }, 3).headChanged, false);
    });

    test('空 patch 不改任何卷的内容', () => {
        const result = mergePlanOutline(OLD, {}, 3);
        assert.equal(result.text, OLD);
        assert.deepEqual([result.changed, result.added, result.removed, result.ignored], [[], [], [], []]);
        assert.equal(mergePlanOutline(OLD, null, 3).text, OLD);
    });

    test('写到第 N 卷时，给第 N 卷之前的新卷号（总纲里没有）也不收', () => {
        const result = mergePlanOutline('第三卷\n丙\n\n第四卷\n丁', { volumes: [{ volume: 1, content: '补第一卷' }] }, 3);
        assert.deepEqual(result.ignored, [1]);
        assert.ok(!result.text.includes('补第一卷'));
    });

    test('追加新卷时末卷后面的【暗线】【结局】挪到新的末尾', () => {
        const old = '第一卷\n甲\n\n第二卷\n乙\n\n【暗线】师父是魔尊（未揭示）\n\n【结局】正魔和解。';
        const result = mergePlanOutline(old, { volumes: [{ volume: 3, content: '丙' }] }, 2);
        assert.equal(result.text, '第一卷\n甲\n\n第二卷\n乙\n\n第三卷\n丙\n\n【暗线】师父是魔尊（未揭示）\n\n【结局】正魔和解。');
    });

    test('卷内紧挨着正文写的【暗线】不挪（那是这一卷自己的）', () => {
        const old = '第一卷\n甲\n\n第二卷\n乙\n【暗线】乙卷的伏笔';
        const result = mergePlanOutline(old, { volumes: [{ volume: 3, content: '丙' }] }, 2);
        assert.equal(result.text, '第一卷\n甲\n\n第二卷\n乙\n【暗线】乙卷的伏笔\n\n第三卷\n丙');
    });

    test('改写末卷时模型漏掉的尾段补回来', () => {
        const old = '第一卷\n甲\n\n第二卷\n乙\n\n【结局】正魔和解。';
        const result = mergePlanOutline(old, { volumes: [{ volume: 2, content: '乙改' }] }, 1);
        assert.deepEqual(result.keptBlocks, ['结局']);
        assert.equal(result.text, '第一卷\n甲\n\n第二卷\n乙改\n\n【结局】正魔和解。');
    });

    test('改写末卷 + 追加新卷：尾段补回后挪到新末尾', () => {
        const old = '第一卷\n甲\n\n第二卷\n乙\n\n【结局】正魔和解。';
        const result = mergePlanOutline(old, { volumes: [{ volume: 2, content: '乙改' }, { volume: 3, content: '丙' }] }, 1);
        assert.equal(result.text, '第一卷\n甲\n\n第二卷\n乙改\n\n第三卷\n丙\n\n【结局】正魔和解。');
    });

    test('新写法明显变短记进 shrunk', () => {
        const old = `第一卷\n甲\n\n第二卷\n${'乙卷的详细安排，'.repeat(10)}`;
        assert.deepEqual(mergePlanOutline(old, { volumes: [{ volume: 2, content: '乙' }] }, 1).shrunk, [2]);
    });

    test('旧总纲切不开返回 null', () => {
        assert.equal(mergePlanOutline('没有卷', { volumes: [{ volume: 1, content: 'x' }] }, 0), null);
    });

    test('删掉末卷时它后面的【暗线】【结局】不该静默丢失', () => {
        const old = '第一卷\n甲\n\n第二卷\n乙\n\n第三卷\n丙\n\n【结局】正魔和解。';
        const result = mergePlanOutline(old, { volumes: [{ volume: 2, content: '乙丙合为一卷' }], remove: [3] }, 1);
        assert.equal(result.text, '第一卷\n甲\n\n第二卷\n乙丙合为一卷\n\n【结局】正魔和解。');
        assert.deepEqual(result.removed, [3]);
        assert.deepEqual(result.rescuedBlocks, ['结局']);
    });

    test('照着加粗标题起的新卷标题应当成对闭合', () => {
        const result = mergePlanOutline('**第1卷 风云**\n甲\n\n**第2卷 再起**\n乙', { volumes: [{ volume: 3, content: '丙' }] }, 1);
        assert.match(result.text, /^\*\*第3卷\*\*$/m);
        // 不加粗的标题不受影响
        assert.match(mergePlanOutline('## 第1卷 风云\n甲', { volumes: [{ volume: 2, content: '乙' }] }, 0).text, /^## 第2卷$/m);
    });
});

describe('卷标题识别收紧', () => {
    test('「第一卷～第三卷：少年篇」这类范围写法不算标题', () => {
        assert.equal(headingNumber('第一卷～第三卷：少年篇'), null);
        assert.equal(headingNumber('## 第1卷-第3卷'), null);
        assert.equal(headingNumber('## 第一卷 起'), 1);
    });

    test('Markdown 卷标题的总纲里，「第九卷伏笔：玉佩」这种正文短行不开新段', () => {
        const split = splitOutline('## 第八卷 风\n八卷内容\n第九卷伏笔：玉佩\n## 第九卷 雨\n九卷内容');
        assert.deepEqual(split.sections.map(section => [section.number, section.lines.length]), [[8, 3], [9, 2]]);
    });

    test('Markdown 总纲里加粗写的卷标题照样认', () => {
        const split = splitOutline('## 第一卷 风\n内容\n**第二卷**\n内容');
        assert.deepEqual(split.sections.map(section => section.number), [1, 2]);
    });

    test('纯文本总纲不加这道限制', () => {
        const split = splitOutline('第一卷风起\n内容\n第二卷云涌\n内容');
        assert.deepEqual(split.sections.map(section => section.number), [1, 2]);
    });
});

describe('mergeOutline：分隔行走样', () => {
    const OLD = '# 总纲\n## 第二卷 承\n二卷内容\n## 第三卷 转\n三卷内容\n## 第四卷 合\n四卷内容';

    test('〔第三卷 转〕、【第4卷】都按卷替换，不贴进已完成的卷', () => {
        const merged = mergeOutline(OLD, '本卷完成：赵乾没死。\n〔第三卷 转〕：\n新三卷\n【第4卷】\n新四卷', 2);
        assert.deepEqual(merged.changed, [3, 4]);
        assert.match(merged.text, /## 第二卷 承（已完成）\n二卷内容\n实际写成：赵乾没死。\n## 第三卷 转\n新三卷\n## 第四卷 合\n新四卷/);
        assert.deepEqual(merged.warnings, []);
    });

    test('忘写分隔行：按卷标题替换并提醒', () => {
        const merged = mergeOutline(OLD, '本卷完成：赵乾没死。\n## 第三卷 转\n新三卷', 2);
        assert.deepEqual(merged.changed, [3]);
        assert.equal(merged.warnings.length, 1);
        assert.doesNotMatch(merged.text, /实际写成：[^\n]*新三卷/);
    });

    test('以本卷标题开头的说明并回「实际写成」', () => {
        const merged = mergeOutline(OLD, '第二卷：如期完成，赵乾没死\n〔第3卷〕\n新三卷', 2);
        assert.equal(merged.note, '如期完成，赵乾没死');
        assert.deepEqual(merged.changed, [3]);
        assert.deepEqual(merged.ignored, []);
        assert.deepEqual(merged.warnings, []);
    });
});

describe('末卷尾段后面还跟着「第N卷之后：待定」', () => {
    const OLD = ['全书主线：复仇。', '', '## 第一卷 起', '第一卷内容。', '', '## 第二卷 承', '第二卷内容，写得比较长一些。',
        '', '【暗线】师父是幕后黑手。', '', '【结局】主角放下仇恨。', '', '第2卷之后：待定'].join('\n');

    test('收卷只替换末卷：模型没带的【暗线】【结局】和待定行原样补回', () => {
        const merged = mergeOutline(OLD, '本卷完成：与计划一致\n〔第2卷〕\n第二卷新写法，内容改成这样那样。', 1);
        assert.deepEqual(merged.keptBlocks, ['暗线', '结局']);
        assert.match(merged.text, /第二卷新写法[\s\S]*【暗线】师父是幕后黑手。\n\n【结局】主角放下仇恨。\n\n第2卷之后：待定$/);
    });

    test('整理进总纲只替换末卷：同样补回', () => {
        const merged = mergePlanOutline(OLD, { volumes: [{ volume: 2, content: '第二卷新写法，改了很多很多。' }] }, 1);
        assert.deepEqual(merged.keptBlocks, ['暗线', '结局']);
        assert.match(merged.text, /改了很多很多。\n\n【暗线】[\s\S]*【结局】主角放下仇恨。\n\n第2卷之后：待定$/);
    });

    test('模型自己写了待定行就不重复补', () => {
        const merged = mergePlanOutline(OLD, { volumes: [{ volume: 2, content: '第二卷新写法。\n\n【暗线】改了。\n\n【结局】也改了。\n\n第2卷之后：待定' }] }, 1);
        assert.deepEqual(merged.keptBlocks, []);
        assert.equal(merged.text.match(/第2卷之后/g).length, 1);
    });

    test('收末卷：「实际写成」放在尾段和待定行之前', () => {
        const merged = mergeOutline(OLD, '本卷完成：主角提前下山。', 2);
        assert.match(merged.text, /第二卷内容，写得比较长一些。\n实际写成：主角提前下山。\n\n【暗线】/);
        assert.match(merged.text, /第2卷之后：待定$/);
    });

    test('追加新卷时旧待定行照旧去掉，尾段挪到新末卷后面', () => {
        const merged = mergePlanOutline(OLD, { volumes: [{ volume: 3, content: '第三卷内容。\n第3卷之后：待定' }] }, 1);
        assert.doesNotMatch(merged.text, /第2卷之后/);
        assert.match(merged.text, /## 第三卷\n第三卷内容。\n第3卷之后：待定\n\n【暗线】[\s\S]*【结局】主角放下仇恨。$/);
    });
});

describe('「第N卷」开头的小节标题和短句不是卷标题', () => {
    test('比卷标题低一级的 Markdown 小节「### 第九卷伏笔安排」不切出假卷', () => {
        const text = ['## 第八卷 风起', '第八卷内容。', '### 第九卷伏笔安排', '玉佩要在第九卷揭开。', '第八卷其余内容。', '', '## 第九卷 云涌', '第九卷内容。'].join('\n');
        const split = splitOutline(text);
        assert.deepEqual(split.sections.map(section => [section.number, section.lines[0]]), [[8, '## 第八卷 风起'], [9, '## 第九卷 云涌']]);
        assert.ok(split.sections[0].lines.includes('第八卷其余内容。'));
    });

    test('低一级的小节就算像标题也不算卷：卷标题有自己的一级', () => {
        const text = ['## 第一卷 起', '### 第二卷 的铺垫', '内容。', '## 第二卷 承', '内容。', '## 第三卷 转', '内容。'].join('\n');
        assert.deepEqual(splitOutline(text).sections.map(section => section.lines[0]), ['## 第一卷 起', '## 第二卷 承', '## 第三卷 转']);
    });

    test('卷标题本来就用 ### 写的照常切', () => {
        const text = ['# 全书', '### 第一卷 起', '内容。', '### 第二卷 承', '内容。'].join('\n');
        assert.deepEqual(splitOutline(text).sections.map(section => section.number), [1, 2]);
    });

    test('卷号后面直接接「的」或伏笔、安排这类说明词，不算标题', () => {
        assert.equal(headingNumber('第二卷的决战推迟了'), null);
        assert.equal(headingNumber('## 第九卷伏笔安排'), null);
        assert.equal(headingNumber('第三卷剧情要点'), null);
        const plain = ['第一卷 起', '第二卷的决战推迟了', '第一卷其余内容', '第二卷 承', '第二卷内容'].join('\n');
        assert.deepEqual(splitOutline(plain).sections.map(section => section.lines[0]), ['第一卷 起', '第二卷 承']);
    });

    test('卷名紧贴卷号的标题照认', () => {
        assert.equal(headingNumber('第一卷潜龙在渊'), 1);
        assert.equal(headingNumber('## 第三卷中原风云'), 3);
        assert.equal(headingNumber('第二卷：伏笔'), 2);
    });
});
