import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImport, mergeImport, rangeText } from '../plan-import.js';
import { buildPlanImportRequest, parsePlan, planImportInstructions } from '../planning.js';

const OUTLINE = `全书主线：卓逸之在慕尼黑发家。

## 第1卷：留学
第一卷计划。

## 第2卷：股市
第二卷计划。

## 第3卷：崩盘
第三卷计划。

## 第4卷：粗纲
待细化。

第4卷之后：待定`;

const IMPORTED = `# 后半部大纲（别的模型写的）
说明：这份接在第三卷后面。

## 第4卷：风起
${'第四卷原文，细节很多。'.repeat(30)}

## 第5卷：入局
${'第五卷原文。'.repeat(20)}

## 第6卷：终章
第六卷原文。
【暗线】格利希的报社。`;

describe('rangeText', () => {
    test('连续卷号合成区间', () => {
        assert.equal(rangeText([5, 4, 6, 9]), '4～6、9');
        assert.equal(rangeText([3]), '3');
    });
});

describe('analyzeImport：看导入稿能导进哪几卷', () => {
    test('认出卷、区分替换和新加、说明第一卷之前的文字不写进去', () => {
        const info = analyzeImport(IMPORTED, OUTLINE, 3);
        assert.deepEqual(info.volumes.map(item => item.volume), [4, 5, 6]);
        assert.deepEqual(info.replaced, [4]);
        assert.deepEqual(info.added, [5, 6]);
        assert.ok(info.volumes[0].content.startsWith('## 第4卷：风起'));
        assert.ok(info.volumes[2].content.endsWith('【暗线】格利希的报社。'));
        assert.ok(info.note.includes('认出第 4～6 卷，按原文写进总纲'));
        assert.ok(info.note.includes('总纲里原有的第 4 卷会被导入稿替换'));
        assert.ok(info.note.includes('第一卷标题之前还有约'));
        assert.equal(info.tone, '');
    });

    test('导入稿含已写完的卷：不导入那几卷', () => {
        const info = analyzeImport(`## 第2卷：股市\n改过的第二卷\n\n## 第4卷：风起\n第四卷`, OUTLINE, 3);
        assert.deepEqual(info.skipped, [2]);
        assert.deepEqual(info.volumes.map(item => item.volume), [4]);
        assert.ok(info.note.includes('第 2 卷已经写完'));
    });

    test('全是已写完的卷 / 没有卷标题 / 空：不能导入', () => {
        assert.equal(analyzeImport('## 第1卷\n甲\n## 第2卷\n乙', OUTLINE, 3).volumes.length, 0);
        assert.ok(analyzeImport('## 第1卷\n甲', OUTLINE, 3).note.includes('都已经写完了'));
        const none = analyzeImport('卷四：风起\n一些内容', OUTLINE, 3);
        assert.equal(none.volumes.length, 0);
        assert.equal(none.tone, 'warn');
        assert.ok(none.note.includes('没认出卷标题'));
        assert.equal(analyzeImport('  ', OUTLINE, 3).note, '');
    });

    test('卷号跳了、总纲里也没有中间的卷：标黄提醒', () => {
        const info = analyzeImport('## 第6卷：终章\n内容', '## 第1卷\n甲', 3);
        assert.deepEqual(info.gap, [4, 5]);
        assert.equal(info.tone, 'warn');
        assert.ok(info.note.includes('中间的第 4～5 卷总纲里也没有'));
        // 总纲里有中间的卷就不算缺
        assert.deepEqual(analyzeImport('## 第5卷：入局\n内容', OUTLINE, 3).gap, []);
    });
});

describe('mergeImport：原文合并进总纲', () => {
    test('已写完的卷和开头逐字不动，第 4 卷整段换成导入原文，新卷接在后面，去掉旧的「之后待定」', () => {
        const info = analyzeImport(IMPORTED, OUTLINE, 3);
        const merged = mergeImport(OUTLINE, info.volumes, 3);
        assert.ok(merged.text.startsWith('全书主线：卓逸之在慕尼黑发家。\n\n## 第1卷：留学\n第一卷计划。'));
        assert.ok(merged.text.includes('## 第3卷：崩盘\n第三卷计划。'));
        assert.ok(!merged.text.includes('待细化'));
        assert.ok(!merged.text.includes('第4卷之后：待定'));
        for (const item of info.volumes) assert.ok(merged.text.includes(item.content), `第${item.volume}卷要逐字在`);
        assert.ok(merged.text.indexOf('## 第4卷：风起') < merged.text.indexOf('## 第5卷：入局'));
        assert.ok(!merged.text.includes('后半部大纲'), '第一卷之前的说明不写进去');
        assert.ok(merged.notes.includes('新增第 5～6 卷'));
        assert.ok(merged.notes.includes('替换第 4 卷'));
        assert.equal(merged.warn, false);
    });

    test('导入稿比原来的卷短很多：提醒核对', () => {
        const longOld = `## 第1卷\n甲\n\n## 第4卷：风起\n${'原来很详细的第四卷。'.repeat(40)}`;
        const merged = mergeImport(longOld, [{ volume: 4, content: '## 第4卷：风起\n短。' }], 3);
        assert.equal(merged.warn, true);
        assert.ok(merged.notes.some(note => note.includes('短了四成以上')));
    });

    test('还没有总纲 / 总纲没有卷标题：接在后面', () => {
        const volumes = [{ volume: 4, content: '## 第4卷：风起\n内容' }];
        const fresh = mergeImport('', volumes, 3);
        assert.equal(fresh.text, '## 第4卷：风起\n内容');
        assert.equal(fresh.warn, false);
        const flat = mergeImport('只有一段主线，没有分卷', volumes, 3);
        assert.equal(flat.text, '只有一段主线，没有分卷\n\n## 第4卷：风起\n内容');
        assert.equal(flat.warn, true);
    });
});

describe('配套检查：模型不碰大纲', () => {
    const book = { entries: {
        1: { uid: 1, comment: '全书总纲', key: ['全书总纲'], content: OUTLINE, constant: true },
        2: { uid: 2, comment: '卓逸之', key: ['卓逸之'], content: '主角', constant: false },
    } };

    test('指令说明大纲原文由插件写、不要改写复述，只返回四部分', () => {
        const text = planImportInstructions(3, 4);
        assert.ok(text.includes('第4卷起的后续大纲，要接在已经写完的第3卷后面'));
        assert.ok(text.includes('不用、也不要改写或复述大纲'));
        assert.ok(text.includes('导入的第一卷开头接不上第3卷末的局面'));
        assert.ok(text.includes('大纲没写的不要编'));
        assert.ok(!text.includes('"outline"'));
    });

    test('请求带导入的大纲和背景资料，不带讨论记录', () => {
        const data = JSON.parse(buildPlanImportRequest(book, '## 第4卷：风起\n内容', 3));
        assert.equal(data.已写到, '第3卷');
        assert.equal(data.导入的大纲, '## 第4卷：风起\n内容');
        assert.ok('现有总纲' in data && '条目名单' in data && '故事线表' in data);
        assert.ok(!('讨论记录' in data));
        assert.equal(Object.keys(data)[1], '导入的大纲');
    });

    test('解析结果不要求总纲；重名条目照样忽略', () => {
        const plan = parsePlan(JSON.stringify({ created: [{ title: '卓逸之', content: '重名' }, { title: '格利希', keywords: ['格利希'], content: '记者', reason: '第4卷登场' }], conflicts: ['第5卷让死去的人出场'], threads: [] }), book, { outline: false });
        assert.deepEqual(plan.created.map(item => item.title), ['格利希']);
        assert.deepEqual(plan.conflicts, ['第5卷让死去的人出场']);
        assert.equal(plan.outline, '');
        assert.throws(() => parsePlan('{"created":[]}', book), /没有总纲/);
    });
});

describe('全书性设定改动的去处', () => {
    test('整理进总纲：定下的全书性设定改动也写进总纲开头（按卷合并和整份两种都有）', async () => {
        const { planExtendInstructions } = await import('../planning.js');
        assert.ok(planExtendInstructions(3, { patch: true }).includes('除了写进相关的卷，也写进开头的设定部分，保留开头原有的内容'));
        assert.ok(planExtendInstructions(3).includes('除了写进相关的卷，也写进总纲开头的设定部分'));
    });

    test('剧情状态压缩时不删本卷新确立的设定变化', async () => {
        const source = (await import('node:fs')).readFileSync(new URL('../world-state.js', import.meta.url), 'utf8');
        assert.ok(source.includes('也不要删本卷新确立、之后一直起作用的设定变化'));
    });
});

describe('开书和导入大纲：和现实不同的地方进核心设定', () => {
    test('foundation 末尾列和现实、真实历史不同的清单，照现实写的书不用列', async () => {
        const { FOUNDATION_RULE } = await import('../book-workflow.js');
        assert.ok(FOUNDATION_RULE.includes('书的世界和现实或真实历史不一样的地方'));
        assert.ok(FOUNDATION_RULE.includes('被改掉或不会发生的历史事件'));
        assert.ok(FOUNDATION_RULE.includes('完全照现实写的书不用列'));
        const { DRAFT_BUILD_INSTRUCTIONS } = await import('../draft.js');
        assert.ok(DRAFT_BUILD_INSTRUCTIONS.includes('书的世界和现实或真实历史不一样的地方'), '导入大纲建书也用这条');
    });
});

describe('导入稿只写到前面几卷：总纲里排在后面的旧卷', () => {
    const LONG = `全书主线：旧。

## 第1卷：留学
第一卷计划。

## 第2卷：旧二
旧二。

## 第3卷：旧三
旧三。

## 第4卷：旧四
旧四。

## 第5卷：旧五
旧五。

【暗线】报社是幌子。

【结局】主角留在柏林。

第5卷之后：待定`;
    const NEW = `## 第2卷：新二\n新二原文。\n\n## 第3卷：新三\n新三原文。`;

    test('认出排在导入稿最后一卷之后的旧卷，提醒勾选删除', () => {
        const info = analyzeImport(NEW, LONG, 1);
        assert.deepEqual(info.beyond, [4, 5]);
        assert.equal(info.tone, 'warn');
        assert.match(info.note, /总纲里还有第 4～5 卷，导入稿只写到第 3 卷/);
    });

    test('导入稿写到总纲最后一卷或更后面时不提醒', () => {
        const info = analyzeImport(`${NEW}\n\n## 第4卷：新四\n新四。\n\n## 第5卷：新五\n新五。\n\n## 第6卷：新六\n新六。`, LONG, 1);
        assert.deepEqual(info.beyond, []);
        assert.doesNotMatch(info.note, /总纲里还有/);
    });

    test('已写完的卷不算「后面的旧卷」', () => {
        const info = analyzeImport('## 第5卷：新五\n新五。', LONG, 4);
        assert.deepEqual(info.beyond, []);
    });

    test('不勾删除：旧卷原样留着', () => {
        const info = analyzeImport(NEW, LONG, 1);
        const merged = mergeImport(LONG, info.volumes, 1);
        assert.ok(merged.text.includes('## 第4卷：旧四'));
        assert.ok(merged.text.includes('## 第5卷：旧五'));
    });

    test('勾了删除：旧卷和旧的「之后待定」一起删，末卷后的【暗线】【结局】挪到新末卷后面', () => {
        const info = analyzeImport(NEW, LONG, 1);
        const merged = mergeImport(LONG, info.volumes, 1, { remove: info.beyond });
        assert.ok(!merged.text.includes('旧四'));
        assert.ok(!merged.text.includes('旧五'));
        assert.ok(!merged.text.includes('第5卷之后：待定'));
        assert.ok(merged.text.includes('## 第1卷：留学\n第一卷计划。'), '已写完的卷不动');
        assert.ok(merged.text.indexOf('新三原文。') < merged.text.indexOf('【暗线】报社是幌子。'));
        assert.ok(merged.text.includes('【结局】主角留在柏林。'));
        assert.ok(merged.notes.includes('删掉第 4～5 卷'));
        assert.ok(merged.notes.some(note => note.includes('【暗线】【结局】')));
    });
});
