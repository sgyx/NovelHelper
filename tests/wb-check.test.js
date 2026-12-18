import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SOURCE_TITLE, buildCopy, canTrigger, classifyEntry, defaultPlan, estimateLoad, formatSource, keywordIssues, readSource, summarize, worldBudget,
} from '../wb-check.js';

let next = 0;
const entry = (fields) => ({ uid: next++, comment: '', content: '', key: [], keysecondary: [], constant: false, disable: false, position: 0, order: 100, ...fields });

// 几种常见写法的书，各取几条：扮演卡带变量引擎的、纯设定的、角色卡附带的小书
const person = entry({ comment: '沈清', key: ['沈清', '清儿'], content: '沈清：天衍宗大师姐，剑修，冷面心软。隐情：她其实是魔尊之女。见到{{user}}时会板着脸。' });
const place = entry({ comment: '天衍宗', key: ['天衍宗'], content: '天衍宗：东洲第一剑宗，山门在云岫峰。宗门弟子三千。' });
const variables = entry({ comment: '[mvu_update]变量更新规则', constant: true, position: 4, content: '每轮回复末尾用 <UpdateVariable> 输出 JSONPatch，更新 stat_data。' });
const plotTagged = entry({ comment: '[mvu_plot]天衍宗大比', key: ['大比'], content: '每十年一次的宗门大比，前十名入内门。' });
const status = entry({ comment: '状态栏', constant: true, position: 4, content: '每次回复末尾必须输出状态栏：时间、地点、好感度。按以下格式输出。' });
const engineRule = entry({ comment: '世界引擎', constant: true, position: 4, content: '审查流程在生成前完成，不得输出推理过程，只输出结论。' });
const roleplay = entry({ comment: '系统提示', constant: true, content: '你扮演{{char}}，以第二人称和{{user}}互动。' });
const styleEntry = entry({ comment: '故事基调', constant: true, content: '轻喜剧，严肃剧情之后要有日常缓冲；对白多用短句。' });
const dialogueFormat = entry({ comment: '对话格式', constant: true, position: 4, content: '所有角色发言单独成段，格式为【人名】：“内容”。' });
const divider = entry({ comment: '====角色设定====_开始', constant: true, content: '' });
const divider2 = entry({ comment: '----', constant: true, content: '---' });
const off = entry({ comment: '旧版人设', disable: true, content: '弃用' });
const overview = entry({ comment: '世界观总览', constant: true, content: '东洲五宗并立。'.repeat(300) });
const ejs = entry({ comment: '动态', content: '<% if (getvar("好感") > 50) { %>她会笑<% } %>' });
const constWithKeys = entry({ comment: '修炼境界', constant: true, key: ['境界', '筑基'], content: '炼气、筑基、金丹……' });
const red = entry({ comment: '红', key: ['红', '剑灵'], content: '红：残损的上古剑灵。' });
const all = [person, place, variables, plotTagged, status, engineRule, roleplay, styleEntry, dialogueFormat, divider, divider2, off, overview, ejs, constWithKeys, red];

describe('逐条分类', () => {
    test('设定照常保留，带 {{user}}、秘密的只是提醒', () => {
        const result = classifyEntry(person);
        assert.equal(result.category, 'setting');
        assert.equal(result.flags.user, true);
        assert.equal(result.flags.secret, true);
        assert.equal(classifyEntry(place).category, 'setting');
    });

    test('[mvu_update] 是变量引擎，[mvu_plot] 标的是正常剧情条目', () => {
        assert.equal(classifyEntry(variables).category, 'engine');
        assert.equal(classifyEntry(plotTagged).category, 'setting');
    });

    test('状态栏、审查流程、要求扮演、脚本都算引擎', () => {
        for (const item of [status, engineRule, roleplay, ejs]) assert.equal(classifyEntry(item).category, 'engine', item.comment);
        assert.ok(classifyEntry(roleplay).flags.char);
    });

    test('文风、基调、对话格式算写作要求', () => {
        assert.equal(classifyEntry(styleEntry).category, 'style');
        assert.equal(classifyEntry(dialogueFormat).category, 'style');
    });

    test('分隔标记和空条目、原书停用的', () => {
        assert.equal(classifyEntry(divider).category, 'divider');
        assert.equal(classifyEntry(divider2).category, 'divider');
        assert.equal(classifyEntry(off).category, 'off');
    });

    test('常驻太长的提醒', () => {
        assert.equal(classifyEntry(overview).flags.longConstant, true);
        assert.equal(classifyEntry(overview).category, 'setting');
    });

    test('拿不准的一律当设定：标题带「规则」的世界规则不误判', () => {
        const rules = entry({ comment: '战力体系规则', constant: true, content: '炼气、筑基、金丹、元婴，每个大境界之间差距悬殊。' });
        assert.equal(classifyEntry(rules).category, 'setting');
    });
});

describe('默认处理和关键词检查', () => {
    test('默认处理按分类', () => {
        const plan = defaultPlan(all);
        assert.equal(plan[person.uid], 'keep');
        assert.equal(plan[variables.uid], 'disable');
        assert.equal(plan[styleEntry.uid], 'migrate');
        assert.equal(plan[divider.uid], 'drop');
        assert.equal(plan[off.uid], 'keep');
    });

    test('只有带关键词的常驻条目能改成触发', () => {
        assert.equal(canTrigger(constWithKeys), true);
        assert.equal(canTrigger(overview), false);
        assert.equal(canTrigger(place), false);
    });

    test('单字关键词；书里到处都在用的词算常见词，条目自己的名字不算', () => {
        const filler = Array.from({ length: 10 }, (_, i) => entry({ comment: `弟子${i}`, key: [`弟子${i}`], content: `天衍宗的弟子${i}，住在宗门里。` }));
        const generic = entry({ comment: '宗门规矩', key: ['宗门', '门规'], content: '宗门的规矩。' });
        const book = [...all, ...filler, generic];
        const issues = keywordIssues(book, defaultPlan(book));
        assert.ok(issues.some(issue => issue.key === '红' && issue.kind === 'single'));
        assert.ok(issues.some(issue => issue.key === '宗门' && issue.kind === 'common'));
        assert.ok(!issues.some(issue => issue.key === '天衍宗'), '「天衍宗」是条目自己的名字');
        assert.ok(!issues.some(issue => issue.title === '[mvu_update]变量更新规则'), '停用的不查');
    });
});

describe('负担估算', () => {
    test('常驻前后、按中位数估一章、贴正文试算（删掉的关键词不算）', () => {
        const plan = defaultPlan(all);
        const load = estimateLoad(all, plan, { sample: '红色的晚霞下，天衍宗的山门' });
        assert.ok(load.before > load.constant, '停用引擎、迁走写作要求之后常驻变少');
        assert.equal(load.constant, [...overview.content].length + [...constWithKeys.content].length);
        assert.deepEqual(load.sample.hits.map(hit => hit.title).sort(), ['天衍宗', '红']);
        const trimmed = estimateLoad(all, plan, { sample: '红色的晚霞', removedKeys: { [red.uid]: new Set(['红']) } });
        assert.equal(trimmed.sample.hits.length, 0);
    });

    test('改成触发的条目不再算常驻', () => {
        const plan = { ...defaultPlan(all), [constWithKeys.uid]: 'trigger' };
        assert.equal(estimateLoad(all, plan).constant, [...overview.content].length);
    });

    test('酒馆预算：百分比乘上下文，有上限取上限；取不到给 null', () => {
        assert.equal(worldBudget({ world_info_budget: 25 }, 32000), 8000);
        assert.equal(worldBudget({ world_info_budget: 25, world_info_budget_cap: 5000 }, 32000), 5000);
        assert.equal(worldBudget(null, 32000), null);
    });
});

describe('复制成新书', () => {
    const source = { entries: Object.fromEntries(all.map(item => [item.uid, structuredClone(item)])) };

    test('按处理方式复制，原书数据不动', () => {
        const before = JSON.stringify(source);
        const plan = { ...defaultPlan(all), [constWithKeys.uid]: 'trigger' };
        const data = buildCopy(source, plan, { protagonist: '林远', removedKeys: { [red.uid]: new Set(['红']) }, sourceName: '东洲志', at: 'T' });
        assert.equal(JSON.stringify(source), before);
        assert.equal(data.entries[divider.uid], undefined, '分隔条目不复制');
        assert.equal(data.entries[variables.uid].disable, true);
        assert.equal(data.entries[styleEntry.uid].disable, true, '迁入本书设置的原条目停用');
        assert.equal(data.entries[constWithKeys.uid].constant, false);
        assert.match(data.entries[person.uid].content, /见到林远时/);
        assert.deepEqual(data.entries[red.uid].key, ['剑灵']);
        assert.equal(data.entries[off.uid].disable, true, '原书停用的仍然停用');
    });

    test('关键词删光了退回条目名；常驻插在聊天深处的挪到角色设定之后', () => {
        const deep = entry({ comment: '世界总述', constant: true, position: 4, content: '这是世界总述。' });
        const lonely = entry({ comment: '小镇', key: ['镇'], content: '一个小镇。' });
        const src = { entries: { [deep.uid]: deep, [lonely.uid]: lonely } };
        const data = buildCopy(src, defaultPlan([deep, lonely]), { removedKeys: { [lonely.uid]: new Set(['镇']) } });
        assert.equal(data.entries[deep.uid].position, 1);
        assert.deepEqual(data.entries[lonely.uid].key, ['小镇']);
    });

    test('〔来源〕条目记下原书和带来的条目，停用，能读回', () => {
        const data = buildCopy(source, defaultPlan(all), { sourceName: '东洲志', at: '2026-12-08' });
        const sourceEntry = Object.values(data.entries).find(item => item.comment === SOURCE_TITLE);
        assert.equal(sourceEntry.disable, true);
        const info = readSource(sourceEntry.content);
        assert.equal(info.name, '东洲志');
        assert.equal(info.at, '2026-12-08');
        assert.ok(info.imported.includes(person.uid));
        assert.ok(!info.imported.includes(divider.uid));
        assert.deepEqual(readSource(formatSource({ name: 'a', at: 'b', imported: [1, 2] })), { name: 'a', at: 'b', protagonist: '', imported: [1, 2] });
        assert.deepEqual(readSource(formatSource({ name: 'a', at: 'b', imported: [], protagonist: '林远' })), { name: 'a', at: 'b', protagonist: '林远', imported: [] }, '空名单不能读成第 0 条');
    });

    test('汇总：各类条数和提醒名单，分隔条目不进提醒', () => {
        const { groups, flagged } = summarize(all);
        assert.equal(groups.engine.length, 5);
        assert.equal(groups.style.length, 2);
        assert.equal(groups.divider.length, 2);
        assert.ok(flagged.user.includes('沈清'));
        assert.ok(flagged.char.includes('系统提示'));
        assert.ok(flagged.longConstant.includes('世界观总览'));
    });
});

import {
    RECENT_MARK, discussionContext, fromBookForSave, importedUids, insertSecrets, parseSecretSplit, readFromBook, secretCandidates, splitRecent, withRecent,
} from '../wb-check.js';
import { buildLoreRequest, parseLoreResponse, RECENT_LIMIT } from '../lore.js';
import { promptSetFor, PLAN_PROMPT_SETS } from '../plan-prompts.js';
import { secretsBlock } from '../draft.js';

describe('原书条目的近况段', () => {
    test('拆开和拼回；没有近况不留标记', () => {
        const content = withRecent('沈清：大师姐。\n', '已结丹，和林远结盟');
        assert.equal(content, `沈清：大师姐。\n\n${RECENT_MARK}\n已结丹，和林远结盟`);
        assert.deepEqual(splitRecent(content), { base: '沈清：大师姐。', recent: '已结丹，和林远结盟' });
        assert.equal(withRecent('设定', ''), '设定');
        assert.deepEqual(splitRecent('只有设定'), { base: '只有设定', recent: '' });
    });

    const book = (() => {
        const imported = { uid: 0, comment: '沈清', key: ['沈清'], content: '沈清：天衍宗大师姐，剑修，冷面心软。'.repeat(8) };
        const own = { uid: 1, comment: '林远', key: ['林远'], content: '林远：主角。' };
        const source = { uid: 2, comment: SOURCE_TITLE, key: [], disable: true, content: formatSource({ name: '东洲志', at: 'T', imported: [0] }) };
        return { entries: { 0: imported, 1: own, 2: source } };
    })();

    test('〔来源〕读出原书条目编号；没有这条就是空的', () => {
        assert.deepEqual([...importedUids(book)], [0]);
        assert.equal(importedUids({ entries: {} }).size, 0);
    });

    test('定稿请求里原书条目只给原书设定和近况，自己的条目照旧', () => {
        const { user } = buildLoreRequest(book, '沈清和林远并肩下山。', '第1章');
        const items = JSON.parse(user).本章涉及的现有条目;
        const shen = items.find(item => item.title === '沈清');
        assert.equal(shen.原书条目, true);
        assert.equal(shen.近况, '（还没有）');
        assert.equal(shen.content, undefined);
        assert.ok(items.find(item => item.title === '林远').content);
    });

    test('模型给的近况拼回原书设定；带了标记取标记之后；整条重写的不采用', () => {
        const candidates = [book.entries[0], book.entries[1]];
        const base = book.entries[0].content;
        const ok = parseLoreResponse(JSON.stringify({ updates: [{ title: '沈清', content: '已结丹', reason: '突破', evidence: ['结丹'] }] }), candidates, book);
        assert.equal(ok.changes[0].content, withRecent(base, '已结丹'));
        assert.equal(ok.changes[0].recentOnly, true);
        const marked = parseLoreResponse(JSON.stringify({ updates: [{ title: '沈清', content: `${base}\n${RECENT_MARK}\n与林远结盟` }] }), candidates, book);
        assert.equal(marked.changes[0].content, withRecent(base, '与林远结盟'));
        const rewritten = parseLoreResponse(JSON.stringify({ updates: [{ title: '沈清', content: '改写'.repeat(RECENT_LIMIT) }] }), candidates, book);
        assert.equal(rewritten.changes.length, 0);
        assert.match(rewritten.ignored[0], /只能改近况/);
    });
});

describe('剧情模式：在现成世界书上开书讨论', () => {
    const src = {
        entries: {
            0: { uid: 0, comment: '世界总述', constant: true, key: [], content: '东洲五宗并立，{{user}}出身寒门。' },
            1: { uid: 1, comment: '沈清', key: ['沈清'], content: '沈清：大师姐。隐情：她是魔尊之女。' },
            2: { uid: 2, comment: '天衍宗', key: ['天衍宗'], content: '东洲第一剑宗。' },
            3: { uid: 3, comment: '变量', constant: true, key: [], content: 'stat_data' },
            4: { uid: 4, comment: '红', key: ['红', '剑灵'], content: '残损剑灵。' },
        },
    };
    const state = readFromBook(fromBookForSave({ source: '东洲志', protagonist: '林远', plan: { 3: 'disable' }, removedKeys: { 4: new Set(['红']) }, style: '', voice: '短句为主', pace: '' }));
    assert.equal(state.voice, '短句为主');
    assert.equal(readFromBook({ source: '旧' }).voice, '', '1.27.0 之前的体检结果没有文风，按空的');

    test('体检结果存成 JSON 再读回，删掉的关键词转回集合', () => {
        assert.equal(state.source, '东洲志');
        assert.ok(state.removedKeys[4].has('红'));
        assert.equal(readFromBook({ source: '' }), null);
        assert.equal(readFromBook(null), null);
    });

    test('讨论时带：常驻全文（主角名换好）、全部条目名、最近提到的条目全文；停用的、删掉的关键词不算', () => {
        const text = discussionContext(src, state, '沈清什么时候出场？红色的旗子');
        assert.match(text, /东洲五宗并立，林远出身寒门/);
        assert.doesNotMatch(text, /stat_data/);
        assert.match(text, /【全部条目】沈清、天衍宗、红/);
        assert.match(text, /【讨论里提到的条目】\n【沈清】/);
        assert.doesNotMatch(text, /残损剑灵/, '「红」已经删掉，不该因为「红色」带上');
        const capped = discussionContext(src, state, '沈清 天衍宗', { cap: 20 });
        assert.match(capped, /【沈清】/);
        assert.doesNotMatch(capped, /东洲第一剑宗/);
    });

    test('秘密拆分：只拆要保留、按关键词触发的；解析时对上条目名，压缩过的标出来', () => {
        const copy = buildCopy(src, state.plan, { protagonist: '林远' });
        assert.deepEqual(secretCandidates(Object.values(copy.entries)).map(entry => entry.comment), ['沈清']);
        const items = parseSecretSplit(JSON.stringify({ items: [
            { title: '沈清', surface: '沈清：大师姐。另有隐情，见总纲。', secrets: [{ text: '沈清是魔尊之女', kind: '读者未知', reveal: '第三卷' }] },
            { title: '不存在', surface: 'x', secrets: [{ text: 'y' }] },
            { title: '天衍宗', surface: '东洲第一剑宗。', secrets: [] },
            { title: '天衍宗', surface: '东洲第一剑宗。', secrets: [{ text: '没改条目的不算' }] },
        ] }), [src.entries[1], src.entries[2]]);
        assert.equal(items.length, 1);
        assert.equal(items[0].uid, 1);
        assert.equal(items[0].shrunk, false);
        assert.throws(() => parseSecretSplit('不是 JSON', []), /没有返回可读取/);
    });

    test('信息差插在第一卷之前；已有标注就接在后面', () => {
        const block = secretsBlock([{ text: '沈清是魔尊之女', kind: '读者未知', reveal: '第三卷' }]);
        const outline = '【未来剧情规划】以下为作者确认的大纲。\n全书主线：……\n\n## 第一卷：入门\n……';
        const merged = insertSecrets(outline, block);
        assert.ok(merged.indexOf('【信息差标注】') < merged.indexOf('## 第一卷'));
        const again = insertSecrets(merged, secretsBlock([{ text: '林远身世', kind: '角色未知' }]));
        assert.equal(again.match(/【信息差标注】/g).length, 1);
        assert.match(again, /- 沈清是魔尊之女｜读者未知｜第三卷揭开\n- 林远身世｜角色未知/);
        assert.match(insertSecrets('没有分卷的总纲', block), /没有分卷的总纲\n\n【信息差标注】/);
    });

    test('建书前用「现成世界书开书」那套规划提示词，建好后回到普通开书讨论', () => {
        assert.equal(promptSetFor({ fromBook: { source: 'a' }, cards: [] }), 'worldbook');
        assert.equal(promptSetFor({ fromBook: { source: 'a' }, role: 'discussion', cards: [] }), 'newbook');
        assert.deepEqual(PLAN_PROMPT_SETS.worldbook.items.map(item => item.key), ['wbPitch', 'wbCast', 'skeleton', 'critique', 'digest']);
    });
});

import { applyInPlace, applySecretSplits, applySourceUpdate, compareSource, inferProtagonist, isPluginEntry, protectKeyEntries } from '../wb-check.js';

describe('体检已经绑定的书', () => {
    const book = () => ({
        entries: {
            0: { uid: 0, comment: '当前剧情状态', constant: true, key: [], content: '截至第3章' },
            1: { uid: 1, comment: '全书总纲', key: ['【全书总纲】'], content: '总纲' },
            2: { uid: 2, comment: '〔本书设置〕', disable: true, key: [], content: '【正文要求】\n对白多' },
            3: { uid: 3, comment: '状态栏', constant: true, position: 4, key: [], content: '每次回复末尾必须输出状态栏：时间、地点、好感度。按以下格式输出。' },
            4: { uid: 4, comment: '红', key: ['红', '剑灵'], content: '剑灵，常和{{user}}斗嘴。' },
            5: { uid: 5, comment: '====', key: [], content: '' },
            6: { uid: 6, comment: '核心设定', constant: true, key: [], content: '东洲' },
            7: { uid: 7, comment: '第一卷回顾', constant: true, key: [], content: '回顾' },
        },
    });

    test('插件自己的条目认得出来，不参与体检', () => {
        const data = book();
        assert.deepEqual(Object.values(data.entries).filter(isPluginEntry).map(entry => entry.uid), [0, 1, 2, 6, 7]);
    });

    test('就地应用：停用、删关键词、删分隔条目、换 {{user}}；插件条目不动', () => {
        const data = book();
        const plan = { 3: 'disable', 4: 'keep', 5: 'drop', 0: 'drop' };
        const counts = applyInPlace(data, plan, { protagonist: '林远', removedKeys: { 4: new Set(['红']) } });
        assert.equal(data.entries[3].disable, true);
        assert.deepEqual(data.entries[4].key, ['剑灵']);
        assert.match(data.entries[4].content, /和林远斗嘴/);
        assert.equal(data.entries[5], undefined);
        assert.ok(data.entries[0], '插件条目即使方案里写了删也不动');
        assert.deepEqual(counts, { disable: 1, migrate: 0, trigger: 0, drop: 1, keys: 1 });
    });

    test('主角名不填就不替换 {{user}}', () => {
        const data = book();
        applyInPlace(data, {}, {});
        assert.match(data.entries[4].content, /\{\{user\}\}/);
    });

    test('老书补上关键条目不受预算限制；停用的、已经设过的不算', () => {
        const data = book();
        data.entries[6].ignoreBudget = true;
        assert.equal(protectKeyEntries(data), 2);
        assert.equal(data.entries[0].ignoreBudget, true);
        assert.equal(data.entries[1].ignoreBudget, true);
        assert.equal(data.entries[3].ignoreBudget, undefined);
        assert.equal(protectKeyEntries(data), 0);
    });
});

describe('原书出了新版本', () => {
    const work = () => ({
        entries: {
            0: { uid: 0, comment: '沈清', key: ['沈清'], content: withRecent('沈清：大师姐，常和林远斗嘴。', '已结丹') },
            1: { uid: 1, comment: '天衍宗', key: ['天衍宗'], content: '东洲第一剑宗。' },
            2: { uid: 2, comment: '旧地名', key: ['旧地名'], content: '已经被作者删了的地方。' },
            3: { uid: 3, comment: '林远', key: ['林远'], content: '主角，自己加的。' },
            9: { uid: 9, comment: SOURCE_TITLE, disable: true, key: [], content: formatSource({ name: '东洲志', at: 'T', imported: [0, 1, 2], protagonist: '林远' }) },
        },
    });
    const newer = {
        entries: {
            10: { uid: 10, comment: '沈清', key: ['沈清'], content: '沈清：大师姐，剑修，常和{{user}}斗嘴。' },
            11: { uid: 11, comment: '天衍宗', key: ['天衍宗'], content: '东洲第一剑宗。' },
            12: { uid: 12, comment: '新秘境', key: ['新秘境'], content: '新加的秘境。' },
            13: { uid: 13, comment: '变量', constant: true, key: [], content: 'stat_data 更新规则' },
            14: { uid: 14, comment: '====', key: [], content: '' },
        },
    };

    test('对比：新加的、内容不同的（{{user}} 按主角名换好再比，近况不算）、新版没有了的', () => {
        const diff = compareSource(work(), newer);
        assert.deepEqual(diff.added.map(item => [item.title, item.category, item.action]), [['新秘境', 'setting', 'keep'], ['变量', 'engine', 'disable']]);
        assert.deepEqual(diff.changed.map(item => item.title), ['沈清']);
        assert.equal(diff.changed[0].after, '沈清：大师姐，剑修，常和林远斗嘴。');
        assert.equal(diff.changed[0].imported, true);
        assert.deepEqual(diff.removed, ['旧地名']);
    });

    test('合并：新条目编号往后排、按分类停用、记进〔来源〕；换成新版时近况保留', () => {
        const data = work();
        const diff = compareSource(data, newer);
        const done = applySourceUpdate(data, newer, { added: diff.added, changed: diff.changed }, { sourceName: '东洲志 v2' });
        assert.deepEqual(done, { added: 2, changed: 1 });
        assert.equal(data.entries[0].content, withRecent('沈清：大师姐，剑修，常和林远斗嘴。', '已结丹'));
        const added = Object.values(data.entries).filter(entry => ['新秘境', '变量'].includes(entry.comment));
        assert.ok(added.every(entry => entry.uid > 9));
        assert.equal(added.find(entry => entry.comment === '变量').disable, true);
        const info = readSource(data.entries[9].content);
        assert.equal(info.name, '东洲志 v2');
        assert.equal(info.protagonist, '林远');
        assert.ok(added.every(entry => info.imported.includes(entry.uid)));
        assert.equal(newer.entries[10].content.includes('{{user}}'), true, '新版原书不动');
    });
});

describe('〔来源〕没记主角名时反推', () => {
    test('从带 {{user}} 的同名条目对出名字，对比时照样换好', () => {
        const work = { entries: {
            0: { uid: 0, comment: '沈清', key: ['沈清'], content: '沈清：大师姐，常和林远斗嘴，护着林远。' },
            1: { uid: 1, comment: '变量', disable: true, key: [], content: '旧的变量规则' },
            9: { uid: 9, comment: SOURCE_TITLE, disable: true, key: [], content: formatSource({ name: '东洲志', at: 'T', imported: [0, 1] }) },
        } };
        const source = { entries: {
            0: { uid: 0, comment: '沈清', key: ['沈清'], content: '沈清：大师姐，常和{{user}}斗嘴，护着{{user}}。' },
            1: { uid: 1, comment: '变量', constant: true, key: [], content: '新的变量规则' },
        } };
        assert.equal(inferProtagonist(work, source), '林远');
        const diff = compareSource(work, source);
        assert.equal(diff.changed.length, 0, '只是 {{user}} 换了名字，不算改过');
        assert.equal(diff.hiddenChanges, 1, '停用的条目改了只计数');
        assert.equal(inferProtagonist({ entries: {} }, source), '');
    });
});

import { IMPORTED_FIELD, classifyEntry as classify } from '../wb-check.js';

describe('审查后的修正', () => {
    test('原书条目在条目上打标记：删掉一条后新条目占了它的编号，也不会被当成原书条目', () => {
        const src = { entries: { 0: { uid: 0, comment: '甲', key: ['甲'], content: '甲的设定' }, 1: { uid: 1, comment: '乙', key: ['乙'], content: '乙的设定' } } };
        const book = buildCopy(src, {}, {});
        assert.equal(book.entries[1][IMPORTED_FIELD], true);
        applyInPlace(book, { 1: 'drop' }, {});
        assert.deepEqual(readSource(Object.values(book.entries).find(entry => entry.comment === SOURCE_TITLE).content).imported, [0], '删掉的也从〔来源〕名单里去掉');
        book.entries[1] = { uid: 1, comment: '王五', key: ['王五'], content: '定稿时新建的人物' };
        assert.deepEqual([...importedUids(book)], [0]);
    });

    test('原书里和插件同名的条目复制时改名', () => {
        const src = { entries: { 0: { uid: 0, comment: '人设', constant: true, key: [], content: '原书的人设' }, 1: { uid: 1, comment: '核心设定', constant: true, key: [], content: '原书的核心设定' } } };
        const book = buildCopy(src, {}, {});
        assert.deepEqual([book.entries[0].comment, book.entries[1].comment], ['人设（原书）', '核心设定（原书）']);
        assert.equal(isPluginEntry(book.entries[0]), false);
        const diff = compareSource(book, src);
        assert.equal(diff.added.length, 0, '对比时按改过的名字配对');
    });

    test('剧情模式按编号记的处理方式要对上条目名；对不上、没记过的按分类默认处理', () => {
        const src = { entries: {
            0: { uid: 0, comment: '甲', key: ['甲'], content: '甲的设定' },
            1: { uid: 1, comment: '状态栏', constant: true, position: 4, key: [], content: '每次回复末尾必须输出状态栏，按以下格式输出。' },
        } };
        const book = buildCopy(src, { 0: 'disable', 1: 'keep' }, { titles: { 0: '原来是别的条目', 1: '状态栏' } });
        assert.equal(book.entries[0].disable, undefined, '编号对不上名字：按默认保留');
        assert.equal(book.entries[1].disable, undefined, '名字对得上：按记下的保留');
        const fresh = buildCopy(src, {}, { titles: {} });
        assert.equal(fresh.entries[1].disable, true, '没记过的引擎条目按默认停用');
    });

    test('分隔条目只看正文：空的、只有符号、只有一个括号标签；短的正经条目不算', () => {
        const cases = [['====核心规则====_开始', '[核心规则]\n', 'divider'], ['x', '\n[/世界观]\n', 'divider'], ['----', '', 'divider'], ['', '</core>', 'divider'],
            ['末日开始', '丧尸爆发的第一天。', 'setting'], ['Friend', 'A loyal dog.', 'setting'], ['', '苏晴：女主，十八岁，剑修。', 'setting']];
        for (const [comment, content, expected] of cases) assert.equal(classify({ uid: 0, comment, content, key: [] }).category, expected, `${comment}|${content}`);
    });

    test('「宗门审查制度」「系统指令」这类标题不算引擎', () => {
        assert.equal(classify({ uid: 0, comment: '宗门审查制度', key: ['审查'], content: '弟子每年接受一次审查，不合格者逐出山门。' }).category, 'setting');
        assert.equal(classify({ uid: 0, comment: '系统指令', key: ['系统'], content: '主角的金手指系统会发布任务，完成后奖励积分。' }).category, 'setting');
    });

    test('体检自己的书时不挪常驻条目的位置', () => {
        const book = { entries: { 0: { uid: 0, comment: '世界总述', constant: true, position: 4, key: [], content: '世界总述。' } } };
        applyInPlace(book, { 0: 'keep' }, {});
        assert.equal(book.entries[0].position, 4);
    });

    test('删关键词按原书写法比：含 {{user}} 的关键词也能删', () => {
        const src = { entries: { 0: { uid: 0, comment: '师父', key: ['{{user}}的师父', '玄清'], content: '玄清。' } } };
        const book = buildCopy(src, {}, { protagonist: '林远', removedKeys: { 0: new Set(['{{user}}的师父']) } });
        assert.deepEqual(book.entries[0].key, ['玄清']);
    });

    test('关键词统计可以复用：传同一个 Map，第二次不重扫', () => {
        const filler = Array.from({ length: 10 }, (_, i) => ({ uid: i + 1, comment: `弟子${i}`, key: [`弟子${i}`], content: '宗门里的弟子。' }));
        const generic = { uid: 0, comment: '门规', key: ['宗门'], content: '宗门的规矩。' };
        const entries = [generic, ...filler];
        const share = new Map();
        keywordIssues(entries, defaultPlan(entries), share);
        assert.equal(share.get('宗门'), 11);
        share.set('宗门', 0);
        assert.equal(keywordIssues(entries, defaultPlan(entries), share).some(issue => issue.key === '宗门'), false, '用的是传进来的统计');
    });
});

describe('定稿时原书条目的近况（审查后）', () => {
    const base = '沈清：天衍宗大师姐，剑修，冷面心软，最护短。';
    const book = {
        entries: {
            0: { uid: 0, comment: '沈清', key: ['沈清'], content: base, [IMPORTED_FIELD]: true },
            9: { uid: 9, comment: SOURCE_TITLE, disable: true, key: [], content: formatSource({ name: '东洲志', at: 'T', imported: [0] }) },
        },
    };
    const parse = content => parseLoreResponse(JSON.stringify({ updates: [{ title: '沈清', content }] }), [book.entries[0]], book);

    test('「【近况】：……」写在同一行也认', () => {
        assert.equal(parse('【近况】：已结丹').changes[0].content, withRecent(base, '已结丹'));
        assert.deepEqual(splitRecent(`${base}\n【近况】：已结丹`), { base, recent: '已结丹' });
    });

    test('模型把原书设定也抄了一遍：只留多出来的，不会在近况里重复', () => {
        assert.equal(parse(`${base}已结丹，和林远结盟。`).changes[0].content, withRecent(base, '已结丹，和林远结盟。'));
        assert.equal(parse(base).changes.length, 0, '只抄了原书设定、没有新内容');
    });
});

describe('applySecretSplits', () => {
    const base = () => ({ entries: {
        1: { uid: 1, comment: '林凡', content: '林凡，宗门弟子。隐情：其实是魔尊转世。' },
        2: { uid: 2, comment: '苏晴', content: '苏晴，师姐。' },
    } });
    const item = (uid, before, surface, extra = {}) => ({ uid, title: `条目${uid}`, before, surface, secrets: [{ text: '秘密' }], ...extra });

    test('正文和拆分时一样才套上，前后空白不算差别', () => {
        const book = base();
        const { applied, stale } = applySecretSplits(book, [item(1, '  林凡，宗门弟子。隐情：其实是魔尊转世。\n', '林凡，宗门弟子。另有隐情，见总纲。')]);
        assert.equal(applied.length, 1);
        assert.equal(stale.length, 0);
        assert.equal(book.entries[1].content, '林凡，宗门弟子。另有隐情，见总纲。');
    });

    test('重新体检后正文变了（换了主角名）、条目没了：不套，列进 stale，副本不动', () => {
        const book = base();
        const { applied, stale } = applySecretSplits(book, [
            item(1, '叶尘，宗门弟子。隐情：其实是魔尊转世。', '叶尘，宗门弟子。另有隐情。'),
            item(9, '不存在', '表面'),
        ]);
        assert.equal(applied.length, 0);
        assert.deepEqual(stale.map(entry => entry.uid), [1, 9]);
        assert.match(book.entries[1].content, /魔尊转世/);
    });

    test('取消勾选的既不套也不算过期', () => {
        const { applied, stale } = applySecretSplits(base(), [item(2, '变了', '表面', { accepted: false })]);
        assert.deepEqual([applied.length, stale.length], [0, 0]);
    });
});
