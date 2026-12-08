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
        assert.deepEqual(readSource(formatSource({ name: 'a', at: 'b', imported: [1, 2] })), { name: 'a', at: 'b', imported: [1, 2] });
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
