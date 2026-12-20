// 世界书体检：拿别人写好的世界书（多半是给角色扮演用的）来写小说之前，先把它整理成写小说能用的样子。
//
// 这类书一般是「扎实的设定 + 一套扮演引擎」：人物、地点、势力、规则写得很细，同时夹着变量更新、状态栏、
// 输出格式、审查流程、插画提示这些只对扮演有用的条目，还有以 {{user}}（玩家）为中心的写法。
// 直接拿来写小说会出三类问题：引擎条目把正文带成扮演格式；常驻条目太多太长，每章请求都带；
// 关键词是按聊天短消息设计的，小说一章几千字，单字、常见词关键词几乎章章命中，挤爆世界书预算。
//
// 所以分三步：逐条分类给建议（作者可以改）→ 检查关键词 → 按建议复制成一本新书（原书不动）。
// 分类全靠本地规则，不花钱；规则宁可保守：拿不准的一律当「设定」保留，引擎类要有明确信号才判。
// 判错了也不丢东西：引擎类默认是「停用」，留在书里随时能打开。
//
// 纯逻辑，不碰酒馆接口，方便单独测试；弹窗在 wb-check-dialog.js。

import { BUDGET_EXEMPT_TITLES, OUTLINE_KEY, STYLE_TITLE } from './constants.js';
import { BOOK_RULES_TITLE, isRulesTitle } from './book-rules.js';
import { THREADS_TITLE } from './threads.js';
import { LOOKS_TITLE } from './light.js';
import { SNAPSHOT_INFO_TITLE } from './history.js';
import { readJson, jsonFailure } from './json-repair.js';

export const SOURCE_TITLE = '〔来源〕';
// 原书带来的条目在条目本身打这个标记。只靠〔来源〕里记的编号不可靠：原书条目被删掉以后，
// 酒馆新建条目总是取最小的空号，下一条新人物正好占上这个号，就被当成原书条目了
export const IMPORTED_FIELD = 'novelWorkflowImported';

// 插件自己管的条目：体检已经绑定的书时不参与分类和关键词检查（它们的写法是插件定的，不是扮演卡）
const PLUGIN_TITLES = new Set([...BUDGET_EXEMPT_TITLES, STYLE_TITLE, BOOK_RULES_TITLE, THREADS_TITLE, LOOKS_TITLE, SNAPSHOT_INFO_TITLE, SOURCE_TITLE]);

export const CATEGORIES = {
    setting: { label: '设定', action: 'keep', note: '人物、地点、势力、世界规则：原样保留' },
    engine: { label: '玩法引擎', action: 'disable', note: '变量、状态栏、输出格式、扮演规则、插画提示：写小说用不上，还会把正文带成扮演格式。停用后留在书里，想要可以再打开' },
    style: { label: '写作要求', action: 'migrate', note: '文风、基调、对话格式：整理进本书设置（规则进正文要求，口吻进文风），原条目停用' },
    divider: { label: '分隔和空条目', action: 'drop', note: '「====开始====」这类给编辑器分区用的条目，没有内容，不复制' },
    off: { label: '原书就停用的', action: 'keep', note: '原书里本来就是停用的，照原样复制，仍然停用' },
};
export const CATEGORY_ORDER = ['setting', 'engine', 'style', 'divider', 'off'];

export const ACTIONS = {
    keep: '保留',
    trigger: '改成按关键词触发',
    disable: '停用',
    migrate: '迁入本书设置',
    drop: '不复制',
};

// 常驻条目超过这么多字就提醒：它每章都带，一条就顶好几个人物条目
export const LONG_CONSTANT = 1500;
// 关键词在全书多少比例的条目正文里出现，就算「常见词」：书里到处都在说的词，小说正文里也到处都是
const COMMON_SHARE = 0.12;
const COMMON_MIN = 6;
// 估算「一章提到几个条目」时用的个数
export const TYPICAL_HITS = 5;

const text = value => String(value ?? '');
const titleOf = entry => text(entry?.comment).trim();
const chars = value => [...text(value)].length;

// 引擎类的信号。strong 命中一个就算；weak 要两个，或者一个再加上「常驻 + 插在聊天深处」
const STRONG_ENGINE = [
    [/<%[\s\S]*?%>/, '含脚本（<% %>）'],
    [/\{\{\s*(getvar|setvar|addvar|incvar|getglobalvar|setglobalvar)\b/i, '读写变量'],
    [/\b(getvar|setvar|_\.set|_\.get)\s*\(/, '读写变量'],
    [/\b(stat_data|JSONPatch|UpdateVariable|StatusPlaceholder|initvar)\b/i, '变量系统'],
    // 只认 [mvu_update]：那是专门给变量更新用的。[mvu_plot] 标的是正常的剧情、设定条目，不能当引擎
    [/\[mvu_update\]/i, '变量系统（MVU）'],
    [/(思维链|<thinking>|不得输出.{0,12}(推理|思考|过程)|只输出.{0,8}(结论|结果))/, '控制模型输出的过程'],
    [/(你|AI|模型|助手).{0,6}(扮演|饰演)|扮演\s*\{\{char\}\}|作为\s*\{\{char\}\}/, '要求模型扮演角色'],
];
const WEAK_ENGINE = [
    [/(状态栏|状态面板|属性面板|面板显示)/, '状态栏'],
    [/(输出格式|回复格式|格式要求|必须输出|按以下格式|输出模板)/, '规定输出格式'],
    [/(好感度|好感值|数值变化|属性值|经验值)/, '数值机制'],
    [/(插画|生图|绘图|图片提示|CG\b|立绘)/i, '插画提示'],
    [/(审查流程|七重审查|自检|逐项检查)/, '审查流程'],
    [/\{\{user\}\}.{0,10}(的行动|的选择|的输入|发言)/, '围绕玩家行动'],
];
// 不放「审查」「指令」「系统」：系统流小说、「宗门审查制度」这类标题是正经设定
const ENGINE_TITLE = /(变量|状态栏|面板|输出格式|回复格式|插画|CG|好感|世界引擎|系统提示|破限|jailbreak|NSFW)/i;
// 写作要求：文风、基调、叙事和对话的写法。有引擎强信号的不算（那是在控制输出流程）
const STYLE_SIGNAL = /(文风|基调|叙事风格|写作风格|行文|笔触|人称|描写要求|对话格式|对白格式|语言风格|节奏控制|叙述视角)/;
const SECRET_SIGNAL = /(隐情|秘密|真实身份|真相|不为人知|暗中|伏笔|其实是|隐藏身份|身世之谜)/;
// 分隔条目只看正文：空的、只有符号的、只有一个「[核心规则]」「</core>」这种括号标签的。
// 不看标题：「末日开始」「Friend」这种短标题的正经条目不能被当成分隔条目删掉
const DIVIDER_BODY = /^(?:[^\p{L}\p{N}]*|[\[<【]\/?[^\]>】\n]{1,30}[\]>】])$/u;

function signals(rules, value) {
    return rules.filter(([pattern]) => pattern.test(value)).map(([, reason]) => reason);
}

/**
 * 一条条目归哪一类、为什么。flags 是不改变分类、但要提醒作者的事。
 * 「插在聊天深处」（position 4）的常驻条目，在扮演卡里几乎都是给模型下指令的。
 */
export function classifyEntry(entry) {
    const title = titleOf(entry);
    const content = text(entry?.content);
    const flags = {
        user: /\{\{user\}\}/i.test(content),
        char: /\{\{char\}\}/i.test(content),
        macro: /\{\{(?!\s*(user|char)\s*\}\})[^{}]+\}\}/i.test(content),
        secret: SECRET_SIGNAL.test(content),
        longConstant: Boolean(entry?.constant) && !entry?.disable && chars(content) > LONG_CONSTANT,
    };
    if (entry?.disable) return { category: 'off', reasons: ['原书停用'], flags };
    if (DIVIDER_BODY.test(content.trim())) {
        return { category: 'divider', reasons: [content.trim() ? '分隔标记' : '没有内容'], flags };
    }
    const strong = [...new Set(signals(STRONG_ENGINE, `${title}\n${content}`))];
    if (strong.length) return { category: 'engine', reasons: strong, flags };
    const weak = [...new Set(signals(WEAK_ENGINE, `${title}\n${content}`))];
    const atDepth = Boolean(entry?.constant) && Number(entry?.position) === 4;
    const titled = ENGINE_TITLE.test(title);
    if (STYLE_SIGNAL.test(title) || (STYLE_SIGNAL.test(content) && !weak.length && !titled && atDepth)) {
        return { category: 'style', reasons: ['写的是文风、基调或对话写法'], flags };
    }
    if (weak.length >= 2 || (weak.length && (atDepth || titled)) || (titled && atDepth)) {
        return { category: 'engine', reasons: weak.length ? weak : ['标题像扮演规则，且常驻插在聊天深处'], flags };
    }
    return { category: 'setting', reasons: [], flags };
}

/** 去掉【】[]、序号这类装饰后的条目名 */
function bareTitle(entry) {
    return titleOf(entry).replace(/[\[【(（][^\]】)）]*[\]】)）]/g, '').replace(/^[\s\d.、:：·\-—]+/, '').trim();
}

/** 能拿来匹配正文的关键词（跳过正则和空的） */
function plainKeys(entry) {
    return (Array.isArray(entry?.key) ? entry.key : []).map(key => text(key).trim()).filter(key => key && !/^\/.*\/[a-z]*$/i.test(key));
}

/**
 * 关键词检查：单字关键词（几乎章章误触发），以及「常见词」——在全书很多条目正文里都出现的词，
 * 小说正文里也到处都是。用书自己的内容判断，不用固定词表：修仙书里的「宗门」、都市书里的「公司」都能认出来。
 * 只看要保留、按关键词触发的条目。
 */
export function keywordIssues(entries, plan, share = new Map()) {
    // share：关键词 → 在多少条正文里出现。正文不随处理方式变，弹窗里同一本书传同一个 Map，改下拉框时不用重扫
    const kept = entries.filter(entry => isTriggered(entry, plan[entry.uid]));
    let bodies = null;
    const issues = [];
    for (const entry of kept) {
        const name = bareTitle(entry);
        for (const key of plainKeys(entry)) {
            if (chars(key) === 1) {
                issues.push({ uid: entry.uid, title: titleOf(entry), key, kind: 'single' });
                continue;
            }
            // 条目自己的名字（「天剑宗」条目的「天剑宗」）出现得多是因为它重要，不是常见词
            if (key === name || (chars(key) >= 3 && name.includes(key))) continue;
            if (!share.has(key)) {
                bodies ??= entries.map(entry => text(entry.content));
                share.set(key, bodies.filter(body => body.includes(key)).length);
            }
            const count = share.get(key);
            if (count >= COMMON_MIN && count / Math.max(1, entries.length) >= COMMON_SHARE) {
                issues.push({ uid: entry.uid, title: titleOf(entry), key, kind: 'common', count });
            }
        }
    }
    return issues;
}

function isTriggered(entry, action) {
    if (action === 'trigger') return true;
    return action === 'keep' && !entry.disable && !entry.constant;
}

/** 每条的默认处理：按分类来 */
export function defaultAction(entry) {
    return CATEGORIES[classifyEntry(entry).category].action;
}

export function defaultPlan(entries) {
    const plan = {};
    for (const entry of entries) plan[entry.uid] = defaultAction(entry);
    return plan;
}

/**
 * 这一条按哪种处理。titles（编号 → 体检时的条目名）给了的话要对上名字才算：剧情模式体检完到建书可能隔了几天，
 * 原书要是重新导入过，同一个编号可能已经是别的条目。对不上的、方案里没有的（原书后来新加的）按分类默认处理。
 */
function actionFor(entry, plan, titles) {
    const known = plan[entry.uid];
    if (known && (!titles || titles[entry.uid] === undefined || titles[entry.uid] === titleOf(entry))) return known;
    return defaultAction(entry);
}

/** 原书条目和插件条目同名（原书里也有「人设」「核心设定」）：复制时改名，免得被当成插件的条目、和插件建的撞名 */
function importedTitle(title) {
    return PLUGIN_TITLES.has(title) || isRulesTitle(title) ? `${title}（原书）` : title;
}

/** 这条能不能改成按关键词触发：常驻、要保留、自己带着关键词 */
export function canTrigger(entry) {
    return Boolean(entry?.constant) && plainKeys(entry).length > 0;
}

/**
 * 处理之后的负担估算（字数，中文大约一字一个 token）。
 * - constant：常驻条目，每章都带；
 * - typical：一章提到 TYPICAL_HITS 个人物地点时，大约再多带多少（按触发条目的中位数算）；
 * - sample：给了一段正文时，按关键词实际会触发哪些、一共多少字。
 * removedKeys：作者勾了要删的关键词（uid → Set），估算时按删掉以后算。
 */
export function estimateLoad(entries, plan, { sample = '', removedKeys = {} } = {}) {
    const after = entry => {
        const action = plan[entry.uid];
        if (action === 'drop' || action === 'disable' || action === 'migrate') return null;
        if (entry.disable) return null;
        return action === 'trigger' ? 'triggered' : entry.constant ? 'constant' : 'triggered';
    };
    let constant = 0;
    let before = 0;
    const triggered = [];
    for (const entry of entries) {
        if (entry.constant && !entry.disable) before += chars(entry.content);
        const kind = after(entry);
        if (kind === 'constant') constant += chars(entry.content);
        if (kind === 'triggered') triggered.push(entry);
    }
    const sizes = triggered.map(entry => chars(entry.content)).sort((a, b) => a - b);
    const median = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;
    const result = { before, constant, typical: median * Math.min(TYPICAL_HITS, sizes.length), median, triggeredCount: triggered.length, sample: null };
    const body = text(sample);
    if (body.trim()) {
        const hits = [];
        for (const entry of triggered) {
            const removed = removedKeys[entry.uid];
            const keys = plainKeys(entry).filter(key => !removed?.has(key));
            const hit = keys.find(key => body.includes(key));
            if (hit) hits.push({ title: titleOf(entry), key: hit, size: chars(entry.content) });
        }
        hits.sort((a, b) => b.size - a.size);
        result.sample = { hits, total: hits.reduce((sum, item) => sum + item.size, 0) };
    }
    return result;
}

/** 酒馆的世界书预算（token）：上下文长度 × 预算百分比，有上限就取上限。取不到设置返回 null */
export function worldBudget(settings, maxContext) {
    const percent = Number(settings?.world_info_budget);
    const context = Number(maxContext);
    if (!(percent > 0) || !(context > 0)) return null;
    const budget = Math.round(percent * context / 100);
    const cap = Number(settings?.world_info_budget_cap);
    return cap > 0 ? Math.min(budget, cap) : budget;
}

/** 体检汇总：各类多少条、各种提醒涉及哪些条目 */
export function summarize(entries) {
    const groups = Object.fromEntries(CATEGORY_ORDER.map(key => [key, []]));
    const flagged = { user: [], char: [], macro: [], secret: [], longConstant: [] };
    for (const entry of entries) {
        const result = classifyEntry(entry);
        groups[result.category].push({ entry, ...result });
        for (const flag of Object.keys(flagged)) {
            if (result.flags[flag] && result.category !== 'divider') flagged[flag].push(titleOf(entry) || `#${entry.uid}`);
        }
    }
    return { groups, flagged };
}

function replaceUser(value, name) {
    return name ? text(value).replace(/\{\{\s*user\s*\}\}/gi, name) : text(value);
}

/**
 * 按处理方案复制成新书的数据（原书数据不动）。
 * - drop 的不复制；disable / migrate 的停用；trigger 的取消常驻；
 * - {{user}} 换成主角名（条目正文和关键词都换），{{char}} 不动、交给作者看；
 * - 删掉作者勾了的关键词，一个不剩时退回用条目名；
 * - 保留下来的常驻条目如果插在聊天深处（扮演卡常这么放），挪到角色设定之后，和插件自己的条目放一起；
 * - 加一条停用的〔来源〕条目，记下原书名和哪些条目是原书带来的（以后定稿、收卷时要区别对待）。
 * 条目编号沿用原书的，顺序和原书一致。
 */
export function buildCopy(source, plan, { protagonist = '', removedKeys = {}, sourceName = '', at = new Date().toISOString(), titles = null } = {}) {
    const data = { entries: {} };
    const imported = [];
    for (const entry of Object.values(source?.entries ?? {})) {
        const action = actionFor(entry, plan, titles);
        if (action === 'drop') continue;
        const copy = structuredClone(entry);
        const sameEntry = !titles || titles[entry.uid] === undefined || titles[entry.uid] === titleOf(entry);
        transformEntry(copy, action, { protagonist, removed: sameEntry ? removedKeys[entry.uid] : null, movePosition: true });
        copy.comment = importedTitle(titleOf(copy)) || copy.comment;
        copy[IMPORTED_FIELD] = true;
        data.entries[copy.uid] = copy;
        imported.push(copy.uid);
    }
    const uid = Math.max(-1, ...Object.keys(data.entries).map(Number).filter(Number.isFinite)) + 1;
    data.entries[uid] = {
        uid, displayIndex: uid, comment: SOURCE_TITLE, key: [], keysecondary: [], constant: false, disable: true, addMemo: true,
        position: 1, order: 0, content: formatSource({ name: sourceName, at, imported, protagonist }),
    };
    return data;
}

/**
 * 按处理方式改一条条目（原地改）。复制原书和体检已绑定的书共用。
 * 删关键词按原书里的写法比（勾选时看到的就是原写法），删完再换 {{user}}。
 * movePosition：复制时把插在聊天深处的常驻设定挪到角色设定之后；体检自己的书时不挪，那是作者自己定的位置。
 */
function transformEntry(entry, action, { protagonist = '', removed = null, movePosition = false } = {}) {
    entry.content = replaceUser(entry.content, protagonist);
    let keys = Array.isArray(entry.key) ? entry.key : [];
    if (removed?.size) {
        keys = keys.filter(key => !removed.has(text(key).trim()));
        if (!keys.length && titleOf(entry)) keys = [titleOf(entry)];
    }
    entry.key = keys.map(key => replaceUser(key, protagonist));
    if (Array.isArray(entry.keysecondary)) entry.keysecondary = entry.keysecondary.map(key => replaceUser(key, protagonist));
    entry.comment = replaceUser(entry.comment, protagonist);
    if (action === 'disable' || action === 'migrate') entry.disable = true;
    if (action === 'trigger') entry.constant = false;
    if (movePosition && action === 'keep' && entry.constant && !entry.disable && Number(entry.position) === 4) entry.position = 1;
}

/** 〔来源〕条目的正文。人能看懂，插件也能读回 */
export function formatSource({ name, at, imported, protagonist = '' }) {
    return [
        `原书：${name || '（未知）'}`,
        `导入时间：${at}`,
        protagonist ? `主角：${protagonist}` : '',
        `原书带来的条目编号：${imported.join(',')}`,
        '这条是插件记的来源，停用状态，不会发给模型；请不要删除。',
    ].filter(Boolean).join('\n');
}

export function readSource(content) {
    const value = text(content);
    const name = value.match(/^原书：(.*)$/m)?.[1]?.trim() ?? '';
    const at = value.match(/^导入时间：(.*)$/m)?.[1]?.trim() ?? '';
    const protagonist = value.match(/^主角：(.*)$/m)?.[1]?.trim() ?? '';
    const ids = value.match(/^原书带来的条目编号：(.*)$/m)?.[1] ?? '';
    return { name, at, protagonist, imported: ids.split(',').map(id => id.trim()).filter(Boolean).map(Number).filter(Number.isInteger) };
}

/* ───────────── 体检已经绑定的书（第三期） ───────────── */

/** 插件自己管的条目（剧情状态、总纲、本书设置……），体检不碰 */
export function isPluginEntry(entry) {
    const title = titleOf(entry);
    return PLUGIN_TITLES.has(title) || /^第.+卷回顾$/.test(title) || (Array.isArray(entry?.key) && entry.key.includes('【全书总纲】'));
}

/**
 * 把体检结果直接用在已经绑定的书上（原地改，调用方先存快照）。
 * 和复制时一样处理，只是「不复制」变成删掉这一条。protagonist 为空就不替换 {{user}}。
 */
export function applyInPlace(book, plan, { protagonist = '', removedKeys = {} } = {}) {
    const counts = { disable: 0, migrate: 0, trigger: 0, drop: 0, keys: 0 };
    const dropped = [];
    for (const entry of Object.values(book?.entries ?? {})) {
        if (!entry || isPluginEntry(entry)) continue;
        const action = plan[entry.uid] ?? 'keep';
        if (action === 'drop') {
            delete book.entries[entry.uid];
            counts.drop++;
            dropped.push(entry.uid);
            continue;
        }
        const removed = removedKeys[entry.uid];
        const before = JSON.stringify(entry.key ?? []);
        // 原书本来就停用的、作者自己停用的，「保留」就是保持停用
        transformEntry(entry, action, { protagonist, removed });
        if (JSON.stringify(entry.key) !== before) counts.keys++;
        if (action in counts) counts[action]++;
    }
    // 删掉的原书条目从〔来源〕的名单里去掉（老书只靠名单认原书条目，见 importedUids）
    const info = sourceInfo(book);
    if (dropped.length && info.entry) {
        info.entry.content = formatSource({ ...info, imported: [...info.imported].filter(uid => !dropped.includes(uid)) });
    }
    return counts;
}

/** 插件的关键条目设成不受世界书预算限制（1.8.0 之前建的书没有这个设置）；返回改了几条 */
export function protectKeyEntries(book) {
    let changed = 0;
    for (const entry of Object.values(book?.entries ?? {})) {
        const title = titleOf(entry);
        const key = BUDGET_EXEMPT_TITLES.includes(title) || (Array.isArray(entry?.key) && entry.key.includes('【全书总纲】'));
        if (key && !entry.disable && !entry.ignoreBudget) {
            entry.ignoreBudget = true;
            changed++;
        }
    }
    return changed;
}

/* ───────────── 原书出了新版本（第三期） ───────────── */

/**
 * 原书作者更新了世界书，和这本书里从原书带来的条目对比。按条目名配对（新版的条目编号多半和旧版对不上）：
 * - added：新版有、这本书里没有的（分隔和空条目不算）；
 * - changed：两边都有、原书设定那一段不一样的（{{user}} 按导入时的主角名换好再比，近况段不参与比较）；
 * - removed：这本书里从原书带来、新版里已经没有的（只提示，不删）。
 * 没法分清「原书改了」和「我在这本书里改过」（导入时没存旧版原文），所以 changed 默认不勾，让作者看对比决定。
 */
export function compareSource(work, source) {
    const info = sourceInfo(work);
    const protagonist = info.protagonist || inferProtagonist(work, source);
    const fix = value => replaceUser(value, protagonist);
    const workEntries = Object.values(work?.entries ?? {}).filter(Boolean);
    const byTitle = new Map(workEntries.filter(entry => !isPluginEntry(entry)).map(entry => [titleOf(entry), entry]));
    const sourceEntries = Object.values(source?.entries ?? {}).filter(Boolean);
    // 原书条目复制时和插件条目同名的改过名（见 importedTitle），配对时按改过的名字找
    const sourceTitles = new Set(sourceEntries.map(entry => importedTitle(fix(titleOf(entry)))));
    const imported = importedUids(work);
    const added = [];
    const changed = [];
    let hiddenChanges = 0;
    for (const entry of sourceEntries) {
        const title = importedTitle(fix(titleOf(entry)));
        if (!title) continue;
        const mine = byTitle.get(title);
        if (!mine) {
            const { category } = classifyEntry(entry);
            if (category !== 'divider') added.push({ entry, title, category, action: CATEGORIES[category].action });
            continue;
        }
        const { base, recent } = splitRecent(mine.content);
        const next = fix(entry.content).replace(/\s+$/, '');
        if (next === base) continue;
        // 这本书里停用的（体检时停掉的扮演规则这类）换不换新版都不起作用，不列出来，只记个数
        if (mine.disable) {
            hiddenChanges++;
            continue;
        }
        changed.push({ uid: mine.uid, title, before: base, after: next, recent, imported: imported.has(mine.uid) });
    }
    const removed = workEntries.filter(entry => imported.has(entry.uid) && !sourceTitles.has(titleOf(entry))).map(entry => titleOf(entry));
    return { added, changed, removed, hiddenChanges, protagonist };
}

/**
 * 〔来源〕里没记主角名（作者手改过这条）时，拿两边同名、原书里带 {{user}} 的条目反推：
 * 原书「……{{user}}……」和这本书对上前后文，中间那段就是当时换上的名字。
 */
export function inferProtagonist(work, source) {
    const mine = new Map(Object.values(work?.entries ?? {}).filter(Boolean).map(entry => [titleOf(entry), text(entry.content)]));
    for (const entry of Object.values(source?.entries ?? {})) {
        const raw = text(entry?.content);
        const at = raw.search(/\{\{\s*user\s*\}\}/i);
        const ours = mine.get(titleOf(entry));
        if (at < 0 || !ours) continue;
        const before = raw.slice(0, at);
        const after = raw.slice(at).replace(/^\{\{\s*user\s*\}\}/i, '').split(/\{\{\s*user\s*\}\}/i)[0].slice(0, 12);
        if (!ours.startsWith(before)) continue;
        const rest = ours.slice(before.length);
        const end = after ? rest.indexOf(after) : -1;
        const name = end > 0 ? rest.slice(0, end) : '';
        if (name && chars(name) <= 12 && !/\n/.test(name)) return name;
    }
    return '';
}

function sourceInfo(book) {
    const entry = Object.values(book?.entries ?? {}).find(item => titleOf(item) === SOURCE_TITLE);
    const info = entry ? readSource(entry.content) : { name: '', at: '', protagonist: '', imported: [] };
    return { ...info, imported: new Set(info.imported), entry };
}

/**
 * 把选中的新版内容合并进这本书（原地改，调用方先存快照）。
 * - added：复制新条目（按分类的默认处理：引擎类停用、写作要求停用），编号接着往后排，记进〔来源〕；
 * - changed：原书设定换成新版，近况段保留；关键词、触发方式不动（作者可能体检时改过）。
 * createEntry 是酒馆的新建条目函数（带默认字段），测试里不传就手拼。
 */
export function applySourceUpdate(work, source, { added = [], changed = [] }, { createEntry, sourceName = '' } = {}) {
    const info = sourceInfo(work);
    info.protagonist ||= inferProtagonist(work, source);
    const fix = value => replaceUser(value, info.protagonist);
    const imported = [...info.imported];
    let next = Math.max(-1, ...Object.keys(work.entries).map(Number).filter(Number.isFinite)) + 1;
    for (const item of added) {
        const copy = structuredClone(item.entry);
        transformEntry(copy, item.action ?? 'keep', { protagonist: info.protagonist, movePosition: true });
        copy.comment = importedTitle(titleOf(copy)) || copy.comment;
        copy[IMPORTED_FIELD] = true;
        let target = createEntry?.('', work);
        if (!target) {
            target = { uid: next };
            work.entries[next] = target;
        }
        const uid = target.uid;
        Object.assign(target, copy, { uid, displayIndex: uid });
        next = Math.max(next, uid + 1);
        imported.push(uid);
    }
    for (const item of changed) {
        const entry = work.entries[item.uid];
        if (!entry) continue;
        entry.content = withRecent(fix(item.after), splitRecent(entry.content).recent);
    }
    const content = formatSource({
        name: sourceName || info.name, at: new Date().toISOString(), protagonist: info.protagonist, imported,
    });
    if (info.entry) info.entry.content = content;
    else {
        work.entries[next] = { uid: next, displayIndex: next, comment: SOURCE_TITLE, key: [], keysecondary: [], constant: false, disable: true, addMemo: true, position: 1, order: 0, content };
    }
    return { added: added.length, changed: changed.length };
}

/** 写作要求类条目整理成本书设置用的指令。只返回正文要求和节奏建议，不编造原文没有的东西 */
export const STYLE_MIGRATE_INSTRUCTIONS = `作者要用一本现成的世界书（原本是给角色扮演写的）来写小说。下面是其中讲文风、基调、对话写法的条目。请把它们整理成写小说用的两部分：
- write（正文要求）：每章都要守的规则，比如视角和人称、需要避免的写法、对白格式、描写的尺度；
- voice（文风）：这本书的口吻，比如腔调、叙述离主角多近、幽默从哪来、句子和节奏、描写偏好；
- 只保留对写小说正文有用的要求；去掉扮演专用的部分：对玩家（{{user}}）的称呼、互动规则、输出格式标签、变量和状态栏、审查流程；
- 改成第三人称小说的说法；原文没有的要求不要加；不用「严禁、必须」这类重话；两部分各自每条一行，合计不超过 600 字。分不清放哪边的放 write。
只返回 JSON：{"write":"整理后的正文要求，每条一行","voice":"整理后的文风，每条一行，原文没讲口吻就留空","pace":"紧凑、张弛、舒缓三选一，原文看不出来就留空"}`;

/** 书里的〔来源〕条目记着哪些条目是原书带来的；没有这条（不是用现成世界书开的书）返回空集合 */
export function importedUids(book) {
    const entries = Object.values(book?.entries ?? {}).filter(Boolean);
    const flagged = entries.filter(entry => entry[IMPORTED_FIELD]).map(entry => entry.uid);
    if (flagged.length) return new Set(flagged);
    // 1.9.0 之前的书条目上没有标记，退回用〔来源〕里的名单
    const source = entries.find(item => titleOf(item) === SOURCE_TITLE);
    return new Set(source ? readSource(source.content).imported : []);
}

// 原书条目的「近况」段：定稿时人物有了长期变化，不重写原书作者写的设定（每章重写一遍，几十章下来细节会被慢慢压缩掉），
// 只在条目末尾维护这一段。段落标记独占一行，插件只改标记之后的部分。
export const RECENT_MARK = '【近况】';

/** 条目正文拆成原书设定和近况 */
export function splitRecent(content) {
    const value = text(content);
    // 标记要在行首；后面可以直接跟冒号和内容（模型常写成「【近况】：已结丹」），也可以换行再写
    const match = value.match(new RegExp(`(?:^|\\n)[ \\t]*${RECENT_MARK}[ \\t]*[：:]?[ \\t]*\\n?`));
    if (!match) return { base: value.replace(/\s+$/, ''), recent: '' };
    return { base: value.slice(0, match.index).replace(/\s+$/, ''), recent: value.slice(match.index + match[0].length).trim() };
}

/** 原书设定 + 新近况拼回条目正文；近况为空就不留标记 */
export function withRecent(base, recent) {
    const body = text(base).replace(/\s+$/, '');
    const tail = text(recent).trim();
    return tail ? `${body}\n\n${RECENT_MARK}\n${tail}` : body;
}

/* ───────────── 剧情模式：在现成世界书上开书讨论（第二期） ───────────── */

/**
 * 体检结果存在讨论对话里（volume.fromBook），建书时才按它复制原书。
 * removedKeys 存成数组（对话元数据要能存成 JSON），用的时候转回 Set。
 */
export function readFromBook(saved) {
    if (!saved || typeof saved !== 'object' || typeof saved.source !== 'string' || !saved.source) return null;
    const plan = saved.plan && typeof saved.plan === 'object' ? saved.plan : {};
    const removed = saved.removedKeys && typeof saved.removedKeys === 'object' ? saved.removedKeys : {};
    return {
        source: saved.source,
        protagonist: text(saved.protagonist).trim(),
        plan: Object.fromEntries(Object.entries(plan).filter(([, action]) => action in ACTIONS)),
        removedKeys: Object.fromEntries(Object.entries(removed).map(([uid, keys]) => [uid, new Set(Array.isArray(keys) ? keys.map(String) : [])])),
        style: text(saved.style).trim(),
        // 体检整理出的口吻类要求（1.27.0），建书时进本书设置的【文风】；之前的体检结果没有，按空的
        voice: text(saved.voice).trim(),
        pace: text(saved.pace).trim(),
        at: text(saved.at),
        // 编号 → 体检时的条目名：建书时对一下，原书重新导入过、编号对不上的按默认处理（见 actionFor）
        titles: saved.titles && typeof saved.titles === 'object' ? saved.titles : null,
    };
}

export function fromBookForSave({ source, protagonist, plan, removedKeys, style, voice = '', pace, titles = null, at = new Date().toISOString() }) {
    return {
        source, protagonist, plan, style, voice, pace, at, titles,
        removedKeys: Object.fromEntries(Object.entries(removedKeys ?? {}).map(([uid, keys]) => [uid, [...keys]]).filter(([, keys]) => keys.length)),
    };
}

// 讨论时带的设定：常驻的全带（建书后它们本来就每章都带）；其余只给条目名，讨论里最近提到的再带全文，有上限
export const DISCUSS_CAP = 8000;

/**
 * 开书讨论时每次请求带上的设定资料。不把整本书塞进去（两百条十几万字）：
 * 常驻设定全文 + 全部条目名 + 最近几条消息里提到的条目全文（按提到的先后，超过上限就停）。
 * {{user}} 按体检时填的主角名换好，和建书后看到的一样。
 */
export function discussionContext(source, state, recentText, { cap = DISCUSS_CAP, title = '' } = {}) {
    const entries = Object.values(source?.entries ?? {}).filter(Boolean);
    const action = entry => actionFor(entry, state.plan, state.titles);
    const kept = entries.filter(entry => (action(entry) === 'keep' || action(entry) === 'trigger') && !entry.disable);
    const fix = value => replaceUser(value, state.protagonist);
    const constant = kept.filter(entry => entry.constant && action(entry) !== 'trigger');
    const triggered = kept.filter(entry => !constant.includes(entry));
    const recent = text(recentText);
    const mentioned = [];
    let used = 0;
    for (const entry of triggered) {
        const removed = state.removedKeys[entry.uid];
        const keys = [titleOf(entry), ...plainKeys(entry)].map(fix).filter(key => key && chars(key) >= 2 && !removed?.has(key));
        if (!keys.some(key => recent.includes(key))) continue;
        const body = fix(entry.content);
        if (used + chars(body) > cap) break;
        used += chars(body);
        mentioned.push(`【${fix(titleOf(entry))}】\n${body}`);
    }
    return [
        `【现成世界书《${title || state.source}》】这个对话在这本世界书的设定上开一本新书${state.protagonist ? `，主角是${state.protagonist}` : ''}。`
        + '下面是书里的设定，建书时会原样复制过去，讨论里不用重写；讨论只定这本书讲什么故事：主线、分卷、人物在故事里的位置、需要新加的人物和设定。设定里写的是原书的情况，和讨论定下的冲突时以讨论为准。',
        constant.length ? `【常驻设定】\n${constant.map(entry => `【${fix(titleOf(entry))}】\n${fix(entry.content)}`).join('\n\n')}` : '',
        `【全部条目】${triggered.map(entry => fix(titleOf(entry))).filter(Boolean).join('、')}`,
        mentioned.length ? `【讨论里提到的条目】\n${mentioned.join('\n\n')}` : '',
    ].filter(Boolean).join('\n\n');
}

/** 整理定案时的补充说明：书里已有的设定不用整理 */
export const WB_DIGEST_NOTE = `补充：这个对话是在一本现成世界书的设定上开新书，书里已有的设定（请求前面那段资料）建书时会原样复制，不用整理进定案。定案只写讨论里定下的：本书定位、主角、原书人物在这本书里的位置、新加的人物和设定、对原书设定的改动、全书主线、信息差、分卷。`;

/** 生成条目时的补充说明：只补缺的 */
export const WB_BUILD_NOTE = `补充：这本书建在一本现成的世界书上，原书的设定条目会原样复制过去，请求里的「已有条目」是它们的名单。只生成缺的部分：
- lore 只写定案里新出现的人物和设定；已有条目名单里有的一律不写（定案改了某个已有人物的设定，写进 outline 对应的卷，不要重写条目）；
- foundation 只在定案改动了世界的核心规则时写改动的部分，否则留空（原书的常驻设定会原样保留）；
- settings、outline、threads 照常写，threads 里的人物可以用原书人物。`;

/** 带秘密的原书条目：要保留、按关键词触发的（常驻的不拆：那多半是世界总述，拆了容易出错） */
export const SECRET_BATCH = 30;

/**
 * 带秘密的原书条目。entries 是已经按体检结果复制好的副本（停用、改触发都做过了），
 * 所以只看：原书带来的、启用的、按关键词触发的（常驻的不拆：那多半是世界总述，拆了容易出错）。
 * 一次请求最多拆 SECRET_BATCH 条，多的分几次拆（弹窗里接着点）。
 */
export function secretCandidates(entries) {
    return entries.filter(entry => entry?.[IMPORTED_FIELD] && !entry.disable && !entry.constant && SECRET_SIGNAL.test(text(entry.content)));
}

export const SECRET_SPLIT_INSTRUCTIONS = `作者要用一本现成的世界书写小说。下面这些条目里写了隐藏的真相（隐情、真实身份、不为人知的过去等）。写小说时人物一出场整条条目就会发给模型，真相很容易被提前写出来。请把每条拆成两部分：
- surface：条目改写后的正文。去掉需要隐藏的真相，其余逐字保留，不要润色、不要压缩；人物表面上的样子、别人看得到的言行都留着，可以留一句「另有隐情，见总纲」这种不泄露内容的提示。
- secrets：拆出来的真相，每条 {"text":"一句话写清是什么事","kind":"读者未知" 或 "角色未知","reveal":"第几卷揭开"}。「读者未知」是读者和角色都不知道；「角色未知」是读者已经知道、只是故事里的人不知道。什么时候揭开按请求里的全书总纲判断，总纲里没安排的写「未定」。
条目里的真相如果其实是人人皆知的设定、不需要隐藏，就不要拆，这一条不输出。
只返回 JSON：{"items":[{"title":"条目名","surface":"","secrets":[{"text":"","kind":"","reveal":""}]}]}`;

/** 解析秘密拆分：对上条目名；改写后比原文短太多的（多半被压缩了）标出来 */
export function parseSecretSplit(response, candidates) {
    const source = text(response);
    let data;
    try {
        data = readJson(source);
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的结果，请重试。');
    }
    const byTitle = new Map(candidates.map(entry => [titleOf(entry), entry]));
    const items = [];
    for (const item of Array.isArray(data?.items) ? data.items : []) {
        const entry = byTitle.get(text(item?.title).trim());
        const surface = text(item?.surface).trim();
        const secrets = (Array.isArray(item?.secrets) ? item.secrets : []).filter(secret => text(secret?.text).trim());
        if (!entry || !surface || !secrets.length) continue;
        const before = text(entry.content);
        // 说拆了、条目却一个字没改：真相还留在条目里，拆了等于没拆
        if (surface === before.trim()) continue;
        items.push({ uid: entry.uid, title: titleOf(entry), before, surface, secrets, shrunk: chars(surface) < chars(before) * 0.5 });
    }
    return items;
}

/**
 * 把勾上的秘密拆分套到副本上。只套「条目现在的正文和拆分时看到的一样」的：
 * 拆完之后又重新体检过（换了主角名，{{user}} 换出来的字不同了）、或者原书改过，
 * 照旧把按旧正文写的表面设定盖上去，新书里就混进旧名字、旧设定，而且不报错。对不上的跳过，交给作者重新拆。
 * 原地改 base，返回 { applied, stale }（都是拆分项）。
 */
export function applySecretSplits(base, items) {
    const applied = [];
    const stale = [];
    for (const item of items ?? []) {
        if (item.accepted === false) continue;
        const entry = base?.entries?.[item.uid];
        if (!entry || text(entry.content).trim() !== text(item.before).trim()) {
            stale.push(item);
            continue;
        }
        entry.content = item.surface;
        applied.push(item);
    }
    return { applied, stale };
}

/** 信息差标注插进总纲：放在第一卷之前（和导入大纲一样，见 draft.js 的 assembleOutline），总纲里已有一段就接在它后面 */
export function insertSecrets(outline, block) {
    const body = text(outline);
    const addition = text(block).trim();
    if (!addition) return body;
    const existing = body.match(/【信息差标注】[^\n]*\n((?:- [^\n]*\n?)*)/);
    if (existing) {
        const lines = addition.split('\n').filter(line => line.startsWith('- ')).join('\n');
        const at = existing.index + existing[0].length;
        return `${body.slice(0, at).replace(/\n?$/, '\n')}${lines}\n${body.slice(at)}`;
    }
    const volume = body.match(/(^|\n)(#{1,6}\s*)?第[一二三四五六七八九十百零〇\d]+卷/);
    if (!volume) return `${body.replace(/\s+$/, '')}\n\n${addition}`;
    const at = volume.index + volume[1].length;
    return `${body.slice(0, at)}${addition}\n\n${body.slice(at)}`;
}
