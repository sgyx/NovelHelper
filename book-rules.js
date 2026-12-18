// 本书设置：这本书的定位（核心看点、节奏、结构），以及作者每卷都要重复交代的要求。
//
// 定位决定后面几处提示词往哪边使劲：同一套排纲指令，爽文要的是主线推进快、隔几章一次回报，
// 慢热言情要的是大部分篇幅给人物关系和日常。不按题材分版本（题材列不全，也框住作者），
// 而是让作者用自己的话写「核心看点」，再从两个小选项里挑节奏和结构。
//
// 要求分两栏，因为两类要求该出现的地方不同：
// - 排纲要求：只在开卷排纲 / 重排大纲时带上。「每卷要有一段扮猪吃虎」这类要求排纲时会落到某几章的章节卡上，
//   写到那几章时章节卡本来就会注入；要是每章写正文都再提醒一遍，模型反而会章章都往这上面写。
// - 正文要求：每章写正文都带上，只放每一章都成立的写法约束（能力分寸、对白风格）。默认留空。
//
// 存在作品世界书里一个停用条目：跟着这本书走（换书互不影响），整本书备份自然带上；
// 停用是为了不让酒馆把它当普通条目每次发出去——各部分只在该出现的地方由插件插进去。
// 1.1.0 时条目叫「〔本书要求〕」，只有两栏；旧条目照读，保存时改成新名字。
//
// 纯逻辑，不碰酒馆接口，方便单独测试；弹窗在 book-rules-dialog.js。

export const BOOK_RULES_TITLE = '〔本书设置〕';
const LEGACY_TITLE = '〔本书要求〕';

export const PACES = ['紧凑', '张弛', '舒缓'];
// 模式：空 = 剧情模式（默认，老书都是）；轻量 = 走一步看一步的书，见 light.js
export const MODES = ['轻量'];
export const STRUCTURES = ['长线', '单元', '混合'];

// 顺序就是写进条目的顺序。单行的栏目标记和值写在同一行，多行的标记独占一行
const SECTIONS = [
    // optional：空的时候不写这一行。模式只有轻量书才有，剧情书的条目里不多一行
    { key: 'mode', mark: '模式', inline: true, optional: true },
    { key: 'focus', mark: '核心看点' },
    { key: 'pace', mark: '节奏', inline: true },
    { key: 'structure', mark: '结构', inline: true },
    { key: 'plan', mark: '排纲要求' },
    { key: 'write', mark: '正文要求' },
    // 文风（可选功能）：有内容就算这本书启用了文风，空着不写这一行，没用这个功能的书条目一字不变。
    // bare：只认独占一行的「【文风】」。老书【正文要求】里可能有「【文风】轻松」这种行，
    // 它排在正文要求后面、按顺序会被当成新栏目划走，作者的正文要求就悄悄少了一行
    { key: 'voice', mark: '文风', optional: true, bare: true },
];
const MARK_RE = new RegExp(`^\\s*【(${SECTIONS.map(section => section.mark).join('|')})】(.*)$`);
const KEYS = SECTIONS.map(section => section.key);
// 单行栏目的合法取值（模式见下面的 MODES）
const OPTIONS = { pace: PACES, structure: STRUCTURES, mode: MODES };

function titleOf(entry) {
    return String(entry?.comment ?? '').trim();
}

/** 新旧两个名字都算本书设置。别的流程（退役、总览）跳过它时也用这个判断。 */
export function isRulesTitle(title) {
    const text = String(title ?? '').trim();
    return text === BOOK_RULES_TITLE || text === LEGACY_TITLE;
}

export function findRulesEntry(book) {
    return Object.values(book?.entries ?? {}).find(entry => isRulesTitle(titleOf(entry))) ?? null;
}

function emptyRules() {
    return Object.fromEntries(KEYS.map(key => [key, '']));
}

/** 只认列出的选项：作者在世界书界面里手改成别的字，按没设处理，不把怪值塞进提示词 */
function pick(value, options) {
    const text = String(value ?? '').trim();
    return options.includes(text) ? text : '';
}

function normalize(rules) {
    const result = emptyRules();
    for (const key of KEYS) result[key] = String(rules?.[key] ?? '').trim();
    result.pace = pick(result.pace, PACES);
    result.structure = pick(result.structure, STRUCTURES);
    result.mode = pick(result.mode, MODES);
    return result;
}

/**
 * 条目正文 → 各栏。作者也可能在酒馆的世界书界面里直接改这个条目：
 * 标记前后有空格照认；一个标记都没有时整段当排纲要求（1.1.0 之前手写的、或者只写了一段话的）。
 *
 * 要求正文里可能自己就有「【节奏】前三卷慢，后面快」这种行，长得和栏目标记一样。只认两种情况当标记：
 * 按固定顺序往后走的（写回时就是这个顺序，排纲要求里冒出来的【节奏】是倒回去了，算正文）；
 * 节奏、结构、模式这种单行栏目，值要是合法选项或者空着（「【节奏】前三卷慢」不是选项，算正文）。
 * 不这样的话，那几行会被当成节奏栏、又因为不是合法选项被丢掉，保存一次就悄悄没了。
 */
export function parseRules(content) {
    const text = String(content ?? '').replace(/\r\n?/g, '\n');
    const parts = Object.fromEntries(KEYS.map(key => [key, []]));
    let current = null;
    let order = -1;
    let marked = false;
    for (const line of text.split('\n')) {
        const match = line.match(MARK_RE);
        const index = match ? SECTIONS.findIndex(section => section.mark === match[1]) : -1;
        const section = SECTIONS[index];
        const value = match ? match[2].trim() : '';
        const validInline = !section?.inline || !value || pick(value, OPTIONS[section.key]) === value;
        const validBare = !section?.bare || !value;
        if (match && index > order && validInline && validBare) {
            current = section.key;
            order = index;
            marked = true;
            if (value) parts[current].push(match[2]);
            continue;
        }
        if (current) parts[current].push(line);
    }
    if (!marked) return normalize({ plan: text });
    return normalize(Object.fromEntries(KEYS.map(key => [key, parts[key].join('\n')])));
}

export function readRules(book) {
    const entry = findRulesEntry(book);
    return entry ? parseRules(entry.content) : emptyRules();
}

export function formatRules(rules = {}) {
    const value = normalize(rules);
    return SECTIONS.filter(({ key, optional }) => !optional || value[key])
        .map(({ key, mark, inline }) => (inline ? `【${mark}】${value[key]}` : `【${mark}】\n${value[key]}`)).join('\n\n');
}

export function isLight(rules) {
    return normalize(rules).mode === '轻量';
}

export function hasRules(rules) {
    const value = normalize(rules);
    return KEYS.some(key => value[key]);
}

/**
 * 把各栏写进世界书数据（原地改）。全部为空就删掉条目，不留一个空壳。
 * createEntry 是酒馆的新建条目函数（带默认字段）；测试里不传，退回手拼最少的字段。
 * 返回 'created' | 'updated' | 'removed' | 'unchanged'。
 */
export function applyRules(book, rules, { createEntry, syncOriginal } = {}) {
    const entry = findRulesEntry(book);
    if (!hasRules(rules)) {
        if (!entry) return 'unchanged';
        delete book.entries[entry.uid];
        return 'removed';
    }
    const content = formatRules(rules);
    if (entry) {
        if (entry.content === content && entry.disable && titleOf(entry) === BOOK_RULES_TITLE) return 'unchanged';
        entry.content = content;
        entry.comment = BOOK_RULES_TITLE;
        entry.disable = true;
        syncOriginal?.(book, entry.uid, 'content', content);
        syncOriginal?.(book, entry.uid, 'comment', BOOK_RULES_TITLE);
        return 'updated';
    }
    let created = createEntry?.('', book);
    if (!created) {
        const uid = Math.max(-1, ...Object.keys(book.entries).map(Number).filter(Number.isFinite)) + 1;
        created = { uid, position: 1, order: 0, displayIndex: uid, addMemo: true };
        book.entries[uid] = created;
    }
    Object.assign(created, { comment: BOOK_RULES_TITLE, content, key: [], keysecondary: [], constant: false, disable: true, addMemo: true });
    return 'created';
}

/**
 * 世界书体检整理出的写作要求并进本书设置：规则接在正文要求后面，口吻类进文风（1.27.0 起分开），
 * 节奏只在没设时填。已经有的同一段不再重复加（同一次体检结果可能落两次：体检时一次、建书时一次）。
 */
export function mergeMigrated(rules, { style = '', voice = '', pace = '' } = {}) {
    const value = normalize(rules);
    const add = (old, text) => (!text || old.includes(text) ? old : [old, text].filter(Boolean).join('\n'));
    value.write = add(value.write, String(style ?? '').trim());
    value.voice = add(value.voice, String(voice ?? '').trim());
    if (!value.pace && PACES.includes(pace)) value.pace = pace;
    return value;
}

/**
 * 弹窗保存时只写作者改过的栏：opened 是打开弹窗时读到的，edited 是现在表单里的，latest 是保存前重读的。
 * 不这样的话，弹窗开着时别处写进来的内容（文风对话「整合进世界书」写的【文风】）会被表单里的旧值整份冲掉。
 */
export function changedRules(latest, opened, edited) {
    const now = normalize(latest);
    const before = normalize(opened);
    const after = normalize(edited);
    return Object.fromEntries(KEYS.map(key => [key, after[key] !== before[key] ? after[key] : now[key]]));
}

/**
 * 整本替换时（重写本卷选了改结局）保留目标书现在的设置：工作副本是从旧快照复制的，
 * 里面的设置停在快照那一刻，直接整本换上去，作者之后改过的设置就悄悄退回旧版了。
 */
export function keepRules(next, current) {
    const copy = structuredClone(next);
    for (const entry of Object.values(copy.entries ?? {})) {
        if (isRulesTitle(titleOf(entry))) delete copy.entries[entry.uid];
    }
    const kept = findRulesEntry(current);
    if (kept) {
        const uid = Math.max(-1, ...Object.keys(copy.entries).map(Number).filter(Number.isFinite)) + 1;
        copy.entries[uid] = { ...structuredClone(kept), uid, displayIndex: uid };
    }
    return copy;
}

// 节奏落到排纲上就是「主线章节占多少」。只说「节奏放慢、多写支线」模型照样把主线一路推完，给出比例才压得住
const PACE_RULES = {
    紧凑: '主线推进的章节约占七成，每两三章要有一次明显的进展或回报；支线穿插在主线章节里，不单独拖慢节奏。',
    张弛: '主线推进的章节约占一半；紧张的段落之后安排缓冲，用支线、配角戏、日常和人物关系的细节填充。',
    舒缓: '主线推进的章节约占三成，大部分篇幅给人物关系、日常、支线和配角戏；不要求每卷都有大反转、大高潮，一卷里有一两件有分量的事就够。',
};
const STRUCTURE_RULES = {
    单元: '本书按单元组织（副本、案件、地图等）：每个单元有自己的起因、高潮和收尾，单元之间安排过渡或休整的章节，主线在单元之间慢慢推进。',
    混合: '长线主线之中穿插相对独立的单元故事，单元要和主线或人物线有关联。',
};

/** 定位三项连成几行，排纲、审稿共用。都没设返回空串 */
export function positionText(rules) {
    const value = normalize(rules);
    return [
        value.focus ? `核心看点：${value.focus}` : '',
        value.pace ? `节奏：${value.pace}。${PACE_RULES[value.pace]}` : '',
        STRUCTURE_RULES[value.structure] ? `结构：${value.structure}。${STRUCTURE_RULES[value.structure]}` : '',
    ].filter(Boolean).join('\n');
}

/**
 * 排纲指令里插入定位和排纲要求：放在第一个「空行 + 【」（作者要填的卷号、调整等栏目）之前，
 * 插进输入框后作者看得到、这一卷想临时改也能直接在输入框里改。
 * rules 是 readRules 的结果；传字符串时当作只有排纲要求（兼容旧调用）。
 */
export function withPlanRules(text, rules) {
    const value = normalize(typeof rules === 'string' ? { plan: rules } : rules);
    const blocks = [];
    const position = positionText(value);
    if (position) {
        blocks.push(`【本书定位】排章节时按它分配篇幅；和本卷的主线或调整冲突时，以调整为准。\n${position}`);
    }
    if (value.plan) {
        blocks.push('【本书排纲要求】作者对每一卷的固定要求。排章节卡时逐条落实：情节类要求写进相应章节的必达或重场，'
            + `篇幅、节奏类要求体现在字数和章节安排上，不要只写进本卷目标；和本卷的主线或调整冲突时，以调整为准。\n${value.plan}`);
    }
    if (!blocks.length) return text;
    const block = blocks.join('\n\n');
    const at = text.indexOf('\n\n【');
    return at >= 0 ? `${text.slice(0, at)}\n\n${block}${text.slice(at)}` : `${text}\n\n${block}`;
}

/** 写正文时跟章节卡一起注入的那段。章节卡或本章补充另有安排时以它们为准：卡是作者为这一章专门定的。 */
export function writeRulesBlock(write) {
    const rules = String(write ?? '').trim();
    if (!rules) return '';
    return `【本书正文要求】作者对整本书写法的固定要求，每章都要遵守；当前章节卡或本章补充明确另有安排时，以章节卡和补充为准。\n${rules}`;
}

/**
 * 本书文风，写正文时跟章节卡一起注入（放在正文要求前面：正文要求是作者的硬要求，离生成点越近越管用）。
 * 冲突时的先后写进包装：本书文风只压过通用的写法规范（写作角色主世界书），不压过这一章专门的安排。
 */
export function voiceBlock(voice) {
    const text = String(voice ?? '').trim();
    if (!text) return '';
    return `【本书文风】这本书自己的写法。和通用的写法规范冲突时以它为准；当前章节卡或本章补充明确另有安排时，以章节卡和补充为准。\n${text}`;
}
