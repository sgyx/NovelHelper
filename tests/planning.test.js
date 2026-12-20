import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    isRetired, planExtendInstructions, buildPlanRequest, parsePlan, applyRestore, planInjection, outlineHasVolume, outlineVolumeRough,
} from '../planning.js';
import { FULL_CONTENT_FIELD, SNAPSHOT_INFO_TITLE } from '../history.js';
import { toChineseNumber } from '../volume-close.js';
import { makeBook, fakeApi, novelBook } from './fixtures/book.js';

/** 带两个退役条目的书：赵乾已停用，钱长老缩成一行（原文存在 FULL_CONTENT_FIELD）。 */
function retiredBook() {
    const book = novelBook({ outline: '主线\n\n第一卷：入门\n甲\n\n第二卷：大比\n乙' });
    book.entries[5].disable = true;
    book.entries[7] = { uid: 7, comment: '钱长老', content: '钱长老：外门长老，第二卷死于魔教之手。', key: ['钱长老'], [FULL_CONTENT_FIELD]: '外门执事长老，筑基后期，林远的引路人。' };
    return book;
}

describe('isRetired', () => {
    test('停用的或缩成一行的普通条目算退役', () => {
        const book = retiredBook();
        assert.equal(isRetired(book.entries[5]), true);
        assert.equal(isRetired(book.entries[7]), true);
        assert.equal(isRetired(book.entries[3]), false);
    });

    test('常驻、无名、系统条目、快照信息、卷回顾不算', () => {
        assert.equal(isRetired({ comment: '核心设定', constant: true, disable: true }), false);
        assert.equal(isRetired({ comment: '', disable: true }), false);
        assert.equal(isRetired({ comment: '当前剧情状态', disable: true }), false);
        assert.equal(isRetired({ comment: SNAPSHOT_INFO_TITLE, disable: true }), false);
        assert.equal(isRetired({ comment: '第二卷回顾', disable: true }), false);
        assert.equal(isRetired(null), false);
    });
});

describe('planExtendInstructions', () => {
    test('写明已写到第几卷，patch 模式要求按卷给出', () => {
        const patch = planExtendInstructions(5, { patch: true });
        assert.ok(patch.includes('已经写到第5卷'));
        assert.ok(patch.includes('第6卷起'));
        assert.ok(patch.includes('"volumes"'));
        const whole = planExtendInstructions(5);
        assert.ok(whole.includes('{"outline":""'));
        assert.ok(!whole.includes('早先的讨论'));
        assert.ok(planExtendInstructions(5, { earlier: true }).includes('早先的讨论'));
    });
});

describe('buildPlanRequest', () => {
    test('名单包含在用和退役条目并标状态；早先讨论超长时只留结尾', () => {
        const book = retiredBook();
        const earlier = `开头${'讨'.repeat(50000)}结尾`;
        const data = JSON.parse(buildPlanRequest(book, '作者：第三卷让赵乾回来。', 2, earlier));
        assert.equal(data.已写到, '第2卷');
        assert.equal(data.讨论记录, '作者：第三卷让赵乾回来。');
        assert.ok(data.早先的讨论.startsWith('（更早的部分省略）\n'));
        assert.ok(data.早先的讨论.endsWith('结尾'));
        assert.equal(data.早先的讨论.length, '（更早的部分省略）\n'.length + 40000);
        assert.equal(data.现有总纲, '主线\n\n第一卷：入门\n甲\n\n第二卷：大比\n乙');
        assert.equal(data.前情提要, '林远入宗。');
        const roster = Object.fromEntries(data.条目名单.map(item => [item.title, item.状态]));
        assert.deepEqual(roster, { 林远: '在用', 苏晴: '在用', 赵乾: '已停用', 钱长老: '已缩成一行' });
    });

    test('patch 模式下总纲带分段标记；没有早先讨论时不带这个字段；缺资料写「（没有）」', () => {
        const book = retiredBook();
        const data = JSON.parse(buildPlanRequest(book, '记录', 2, '', { patch: true }));
        assert.ok(data.现有总纲.includes('〔第1卷〕\n第一卷：入门'));
        assert.equal('早先的讨论' in data, false);
        const empty = JSON.parse(buildPlanRequest(makeBook([]), '记录', 1));
        assert.equal(empty.现有总纲, '（没有）');
        assert.equal(empty.前情提要, '（没有）');
        assert.equal(empty.当前剧情状态, '（没有）');
    });
});

describe('parsePlan', () => {
    test('整份总纲 + 新建 + 恢复 + 冲突', () => {
        const book = retiredBook();
        const reply = `\`\`\`json
${JSON.stringify({
        outline: '  第一卷……\n第三卷：重返宗门  ',
        created: [{ title: '魔教圣女', keywords: ['圣女', '魔', '月璃'], content: '魔教圣女月璃。', reason: '新人物' }],
        restore: [{ title: '钱长老', reason: '假死回归' }, { title: '赵乾', reason: '回归' }],
        conflicts: ['钱长老已死，需要交代如何复活', '', null],
    })}
\`\`\``;
        const plan = parsePlan(reply, book);
        assert.equal(plan.outline, '第一卷……\n第三卷：重返宗门');
        assert.equal(plan.outlinePatch, null);
        assert.deepEqual(plan.created, [{ type: 'create', title: '魔教圣女', before: '', content: '魔教圣女月璃。', keys: ['圣女', '月璃'], reason: '新人物' }]);
        assert.deepEqual(plan.restore, [
            { uid: 7, title: '钱长老', enable: false, full: '外门执事长老，筑基后期，林远的引路人。', before: '钱长老：外门长老，第二卷死于魔教之手。', reason: '假死回归' },
            { uid: 5, title: '赵乾', enable: true, full: '', before: '外门恶霸，与林远结怨。', reason: '回归' },
        ]);
        assert.deepEqual(plan.conflicts, ['钱长老已死，需要交代如何复活']);
        assert.deepEqual(plan.ignored, []);
    });

    test('patch 模式：outline 是对象时原样交给调用方', () => {
        const patch = { head: '', volumes: [{ volume: 3, content: '第三卷：重返' }], remove: [] };
        const plan = parsePlan(JSON.stringify({ outline: patch, created: [], restore: [], conflicts: [] }), retiredBook());
        assert.equal(plan.outline, '');
        assert.deepEqual(plan.outlinePatch, patch);
    });

    test('没有总纲（空字符串、缺字段、数组）就报错', () => {
        for (const outline of ['', '   ', undefined, ['第三卷']]) {
            assert.throws(() => parsePlan(JSON.stringify({ outline }), retiredBook()), /规划结果里没有总纲/);
        }
    });

    test('模型把按卷修改放错了地方：outline 直接给卷数组、写到最外层、包成字符串，都认成按卷修改', () => {
        const volumes = [{ volume: 3, content: '第三卷：重返' }];
        const book = retiredBook();
        assert.deepEqual(parsePlan(JSON.stringify({ outline: volumes, created: [] }), book).outlinePatch, { head: '', volumes, remove: [] });
        assert.deepEqual(parsePlan(JSON.stringify({ head: '', volumes, remove: [4], created: [] }), book).outlinePatch, { head: '', volumes, remove: [4] });
        const patch = { head: '新开头', volumes, remove: [] };
        assert.deepEqual(parsePlan(JSON.stringify({ outline: JSON.stringify(patch) }), book).outlinePatch, patch);
    });

    test('回复被截断但总纲已经写完：照样返回，missing 列出没拿到的部分', () => {
        const full = JSON.stringify({
            outline: { head: '', volumes: [{ volume: 3, content: '第三卷：重返' }], remove: [] },
            created: [{ title: '魔教圣女', keywords: ['月璃'], content: '魔教圣女月璃，' + '很长的设定'.repeat(20) }],
            restore: [], conflicts: [], threads: [],
        });
        const cut = full.slice(0, full.indexOf('很长的设定') + 30);
        const plan = parsePlan(cut, retiredBook());
        assert.deepEqual(plan.outlinePatch.volumes, [{ volume: 3, content: '第三卷：重返' }]);
        assert.deepEqual(plan.created, []);
        assert.deepEqual(plan.missing, ['新条目', '恢复退役条目', '冲突提醒', '故事线']);
        assert.deepEqual(parsePlan(full, retiredBook()).missing, []);
    });

    test('回复被截断、总纲没写完：报「写到一半就停了」而不是「没有总纲」', () => {
        const full = JSON.stringify({ outline: { head: '', volumes: [{ volume: 3, content: '第三卷：重返宗门，' + '内容'.repeat(50) }], remove: [] }, created: [] });
        const cut = full.slice(0, 80);
        assert.throws(() => parsePlan(cut, retiredBook()), error => /写到一半就停了/.test(error.message) && !/没有总纲/.test(error.message));
        // 总纲排在后面、前面的字段写完了：也说清楚是总纲没写完
        const late = `{"conflicts":[],"outline":"第三卷：重返宗门，${'内容'.repeat(50)}`;
        assert.throws(() => parsePlan(late, retiredBook()), /写到一半就停了.*总纲还没写完/);
    });

    test('不是 JSON 时报错', () => {
        assert.throws(() => parsePlan('我整理了一下讨论……', retiredBook()), /模型没有返回可读取的规划结果/);
        assert.throws(() => parsePlan('', retiredBook()), /模型没有返回可读取的规划结果/);
    });

    test('新建重名（含已退役的名字、同批重复）被忽略', () => {
        const reply = JSON.stringify({
            outline: '总纲',
            created: [{ title: '赵乾', content: 'x' }, { title: '新人', content: '一' }, { title: '新人', content: '二' }, { title: '无正文' }],
        });
        const plan = parsePlan(reply, retiredBook());
        assert.deepEqual(plan.created.map(item => item.content), ['一']);
        assert.deepEqual(plan.ignored, ['赵乾（已有同名条目）', '新人（已有同名条目）']);
    });

    test('restore 只认已退役条目；可以直接写字符串；同一条只恢复一次', () => {
        const reply = JSON.stringify({ outline: '总纲', restore: ['钱长老', { title: '林远' }, { title: '钱长老' }, { title: '查无此人' }, ''] });
        const plan = parsePlan(reply, retiredBook());
        assert.deepEqual(plan.restore.map(item => item.title), ['钱长老']);
        assert.deepEqual(plan.ignored, ['林远（不是已退役的条目）', '钱长老（不是已退役的条目）', '查无此人（不是已退役的条目）']);
    });

    test('created / restore / conflicts 缺失时为空数组', () => {
        const plan = parsePlan('{"outline":"总纲"}', retiredBook());
        assert.deepEqual([plan.created, plan.restore, plan.conflicts, plan.ignored], [[], [], [], []]);
    });
});

describe('applyRestore', () => {
    test('停用的重新启用；缩成一行的换回原文并删掉备份字段', () => {
        const book = retiredBook();
        const api = fakeApi();
        const plan = parsePlan(JSON.stringify({ outline: 'x', restore: ['钱长老', '赵乾'] }), book);
        const items = plan.restore.map(item => ({ ...item, content: item.full || item.before }));
        const result = applyRestore(book, items, api);
        assert.deepEqual(result.applied, ['钱长老（恢复）', '赵乾（恢复）']);
        assert.deepEqual(result.skipped, []);
        assert.equal(book.entries[7].content, '外门执事长老，筑基后期，林远的引路人。');
        assert.equal(FULL_CONTENT_FIELD in book.entries[7], false);
        assert.equal(book.entries[5].disable, false);
        assert.equal(book.entries[5].content, '外门恶霸，与林远结怨。');
        assert.deepEqual(api.calls.sync, [
            [7, 'content', '外门执事长老，筑基后期，林远的引路人。'],
            [5, 'enabled', true],
        ]);
    });

    test('界面上改过的 content 优先', () => {
        const book = retiredBook();
        const item = { uid: 7, title: '钱长老', before: book.entries[7].content, content: '钱长老假死脱身，隐居后山。' };
        applyRestore(book, [item], fakeApi());
        assert.equal(book.entries[7].content, '钱长老假死脱身，隐居后山。');
    });

    test('整理后被改过、条目不在了、改名了的跳过且不动', () => {
        const book = retiredBook();
        book.entries[7].content = '作者手改';
        book.entries[5].comment = '赵乾2';
        const result = applyRestore(book, [
            { uid: 7, title: '钱长老', before: '钱长老：外门长老，第二卷死于魔教之手。', content: '新' },
            { uid: 5, title: '赵乾', before: '外门恶霸，与林远结怨。' },
            { uid: 42, title: '没了', before: '' },
        ], fakeApi());
        assert.deepEqual(result.applied, []);
        assert.deepEqual(result.skipped, ['钱长老（整理后被改过）', '赵乾（条目已不存在）', '没了（条目已不存在）']);
        assert.ok(book.entries[7][FULL_CONTENT_FIELD]);
        assert.equal(book.entries[5].disable, true);
    });
});

describe('planInjection / outlineHasVolume', () => {
    test('注入里有总纲（去掉固定前缀）和退役名单', () => {
        const text = planInjection(retiredBook(), 2);
        assert.ok(text.includes('已经写完的第2卷'));
        assert.ok(text.includes('【全书总纲（原计划）】\n主线\n\n第一卷：入门'));
        assert.ok(!text.includes('【未来剧情规划】'));
        assert.ok(text.includes('赵乾（已停用）、钱长老（已缩成一行）'));
        assert.ok(!text.includes('【注意】'));
        assert.ok(planInjection(retiredBook(), 2, { reused: true }).includes('【注意】'));
    });

    test('没有总纲和退役条目时', () => {
        const text = planInjection(makeBook([]), 1);
        assert.ok(text.includes('（还没有总纲）'));
        assert.ok(!text.includes('已退役的条目'));
    });

    test('总纲里有没有下一卷：中文和阿拉伯数字都认', () => {
        const book = retiredBook();
        assert.equal(outlineHasVolume(book, 2, toChineseNumber), true);
        assert.equal(outlineHasVolume(book, 3, toChineseNumber), false);
        const arabic = novelBook({ outline: '第1卷\n第2卷\n第3卷' });
        assert.equal(outlineHasVolume(arabic, 3, toChineseNumber), true);
    });

    test('下一卷是不是粗纲：写着待细化或太短算，写全的不算，切不开的不判断', () => {
        const full = '目标｜站稳脚跟\n主线｜' + '入伍、结识、立功。'.repeat(20) + '\n支线｜维多利亚初遇\n写法｜以主角视角为主';
        const book = novelBook({ outline: `全书主线\n## 第1卷：入局\n${full}\n## 第2卷：上升\n范围｜1933–1936\n目标｜进入决策层\n支线｜待细化\n## 第3卷：大战\n范围｜1939\n主线｜开战` });
        assert.equal(outlineVolumeRough(book, 1), null);
        assert.equal(outlineVolumeRough(book, 2), '还有栏目写着「待细化」');
        assert.match(outlineVolumeRough(book, 3), /^除了标题只有 \d+ 字$/);
        assert.equal(outlineVolumeRough(book, 4), null);
        assert.equal(outlineVolumeRough(novelBook({ outline: '没有卷标题的一段总纲，待细化。' }), 1), null);
        assert.equal(outlineVolumeRough(makeBook([]), 2), null);
    });
});
