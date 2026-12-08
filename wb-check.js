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

export const SOURCE_TITLE = '〔来源〕';

export const CATEGORIES = {
    setting: { label: '设定', action: 'keep', note: '人物、地点、势力、世界规则：原样保留' },
    engine: { label: '玩法引擎', action: 'disable', note: '变量、状态栏、输出格式、扮演规则、插画提示：写小说用不上，还会把正文带成扮演格式。停用后留在书里，想要可以再打开' },
    style: { label: '写作要求', action: 'migrate', note: '文风、基调、对话格式：整理进本书设置的正文要求，原条目停用' },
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
    [/(审查|自检|逐项检查|校验)/, '审查流程'],
    [/\{\{user\}\}.{0,10}(的行动|的选择|的输入|发言)/, '围绕玩家行动'],
];
const ENGINE_TITLE = /(变量|状态栏|面板|输出格式|回复格式|插画|CG|好感|审查|引擎|系统提示|破限|jailbreak|NSFW|指令)/i;
// 写作要求：文风、基调、叙事和对话的写法。有引擎强信号的不算（那是在控制输出流程）
const STYLE_SIGNAL = /(文风|基调|叙事风格|写作风格|行文|笔触|人称|描写要求|对话格式|对白格式|语言风格|节奏控制|叙述视角)/;
const SECRET_SIGNAL = /(隐情|秘密|真实身份|真相|不为人知|暗中|伏笔|其实是|隐藏身份|身世之谜)/;
const DIVIDER_TITLE = /^[\s=\-─—_#*~·•<>\[\]【】()（）|]*$|^[=\-─—_#*~]{2,}|(开始|结束|start|end)[\s=\-─—_#*~\]】]*$/i;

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
    if (chars(content.trim()) <= 20 && (DIVIDER_TITLE.test(title) || !content.trim())) {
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
export function keywordIssues(entries, plan) {
    const kept = entries.filter(entry => isTriggered(entry, plan[entry.uid]));
    const bodies = entries.map(entry => text(entry.content));
    const share = new Map();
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
            if (!share.has(key)) share.set(key, bodies.filter(body => body.includes(key)).length);
            const count = share.get(key);
            if (count >= COMMON_MIN && count / Math.max(1, bodies.length) >= COMMON_SHARE) {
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

/** 每条的默认处理：按分类来；按关键词触发、没有关键词的常驻条目不能改成触发 */
export function defaultPlan(entries) {
    const plan = {};
    for (const entry of entries) plan[entry.uid] = CATEGORIES[classifyEntry(entry).category].action;
    return plan;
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
export function buildCopy(source, plan, { protagonist = '', removedKeys = {}, sourceName = '', at = new Date().toISOString() } = {}) {
    const data = { entries: {} };
    const imported = [];
    for (const entry of Object.values(source?.entries ?? {})) {
        const action = plan[entry.uid] ?? 'keep';
        if (action === 'drop') continue;
        const copy = structuredClone(entry);
        copy.content = replaceUser(copy.content, protagonist);
        const removed = removedKeys[entry.uid];
        let keys = (Array.isArray(copy.key) ? copy.key : []).map(key => replaceUser(key, protagonist));
        if (removed?.size) {
            keys = keys.filter(key => !removed.has(text(key).trim()));
            if (!keys.length && titleOf(copy)) keys = [titleOf(copy)];
        }
        copy.key = keys;
        if (Array.isArray(copy.keysecondary)) copy.keysecondary = copy.keysecondary.map(key => replaceUser(key, protagonist));
        copy.comment = replaceUser(copy.comment, protagonist);
        if (action === 'disable' || action === 'migrate') copy.disable = true;
        if (action === 'trigger') copy.constant = false;
        if (action === 'keep' && copy.constant && !copy.disable && Number(copy.position) === 4) copy.position = 1;
        data.entries[copy.uid] = copy;
        imported.push(copy.uid);
    }
    const uid = Math.max(-1, ...Object.keys(data.entries).map(Number).filter(Number.isFinite)) + 1;
    data.entries[uid] = {
        uid, displayIndex: uid, comment: SOURCE_TITLE, key: [], keysecondary: [], constant: false, disable: true, addMemo: true,
        position: 1, order: 0, content: formatSource({ name: sourceName, at, imported }),
    };
    return data;
}

/** 〔来源〕条目的正文。人能看懂，插件也能读回 */
export function formatSource({ name, at, imported }) {
    return [
        `原书：${name || '（未知）'}`,
        `导入时间：${at}`,
        `原书带来的条目编号：${imported.join(',')}`,
        '这条是插件记的来源，停用状态，不会发给模型；请不要删除。',
    ].join('\n');
}

export function readSource(content) {
    const value = text(content);
    const name = value.match(/^原书：(.*)$/m)?.[1]?.trim() ?? '';
    const at = value.match(/^导入时间：(.*)$/m)?.[1]?.trim() ?? '';
    const ids = value.match(/^原书带来的条目编号：(.*)$/m)?.[1] ?? '';
    return { name, at, imported: ids.split(',').map(Number).filter(Number.isInteger) };
}

/** 写作要求类条目整理成本书设置用的指令。只返回正文要求和节奏建议，不编造原文没有的东西 */
export const STYLE_MIGRATE_INSTRUCTIONS = `作者要用一本现成的世界书（原本是给角色扮演写的）来写小说。下面是其中讲文风、基调、对话写法的条目。请把它们整理成写小说用的「正文要求」：
- 只保留对写小说正文有用的要求：文风、基调、叙事节奏、描写和对白的写法、需要避免的写法；
- 去掉扮演专用的部分：对玩家（{{user}}）的称呼、互动规则、输出格式标签、变量和状态栏、审查流程；
- 改成第三人称小说的说法；原文没有的要求不要加；每条一行，合计不超过 600 字。
只返回 JSON：{"write":"整理后的正文要求，每条一行","pace":"紧凑、张弛、舒缓三选一，原文看不出来就留空"}`;
