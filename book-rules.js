// 本书固定要求：作者对这一本书每卷都要重复交代的要求（每章多少字、推进节奏、主角别太强……）。
//
// 分两栏，因为两类要求该出现的地方不同：
// - 排纲要求：只在开卷排纲 / 重排大纲时带上。「每卷要有一段扮猪吃虎」这类要求排纲时会落到某几章的章节卡上，
//   写到那几章时章节卡本来就会注入；要是每章写正文都再提醒一遍，模型反而会章章都往这上面写。
// - 正文要求：每章写正文都带上，只放每一章都成立的写法约束（能力分寸、对白风格）。默认留空。
//
// 存在作品世界书里一个停用条目：跟着这本书走（换书互不影响），整本书备份自然带上；
// 停用是为了不让酒馆把它当普通条目每次发出去——两栏各自只在该出现的地方由插件插进去。
//
// 纯逻辑，不碰酒馆接口，方便单独测试；弹窗在 book-rules-dialog.js。

export const BOOK_RULES_TITLE = '〔本书要求〕';
const PLAN_MARK = '【排纲要求】';
const WRITE_MARK = '【正文要求】';

function titleOf(entry) {
    return String(entry?.comment ?? '').trim();
}

export function findRulesEntry(book) {
    return Object.values(book?.entries ?? {}).find(entry => titleOf(entry) === BOOK_RULES_TITLE) ?? null;
}

/**
 * 条目正文 → 两栏。作者也可能在酒馆的世界书界面里直接改这个条目：
 * 标记行前后有空格照认；一个标记都没有时整段当排纲要求（排纲是这个功能的主要用处）。
 */
export function parseRules(content) {
    const text = String(content ?? '').replace(/\r\n?/g, '\n');
    const lines = text.split('\n');
    const parts = { plan: [], write: [] };
    let current = null;
    let marked = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed === PLAN_MARK) { current = 'plan'; marked = true; continue; }
        if (trimmed === WRITE_MARK) { current = 'write'; marked = true; continue; }
        if (current) parts[current].push(line);
    }
    if (!marked) return { plan: text.trim(), write: '' };
    return { plan: parts.plan.join('\n').trim(), write: parts.write.join('\n').trim() };
}

export function readRules(book) {
    const entry = findRulesEntry(book);
    return entry ? parseRules(entry.content) : { plan: '', write: '' };
}

export function formatRules({ plan = '', write = '' } = {}) {
    return `${PLAN_MARK}\n${String(plan).trim()}\n\n${WRITE_MARK}\n${String(write).trim()}`;
}

/**
 * 把两栏写进世界书数据（原地改）。两栏都空就删掉条目，不留一个空壳。
 * createEntry 是酒馆的新建条目函数（带默认字段）；测试里不传，退回手拼最少的字段。
 * 返回 'created' | 'updated' | 'removed' | 'unchanged'。
 */
export function applyRules(book, rules, { createEntry, syncOriginal } = {}) {
    const plan = String(rules?.plan ?? '').trim();
    const write = String(rules?.write ?? '').trim();
    const entry = findRulesEntry(book);
    if (!plan && !write) {
        if (!entry) return 'unchanged';
        delete book.entries[entry.uid];
        return 'removed';
    }
    const content = formatRules({ plan, write });
    if (entry) {
        if (entry.content === content && entry.disable) return 'unchanged';
        entry.content = content;
        entry.disable = true;
        syncOriginal?.(book, entry.uid, 'content', content);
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
 * 整本替换时（重写本卷选了改结局）保留目标书现在的要求：工作副本是从旧快照复制的，
 * 里面的要求停在快照那一刻，直接整本换上去，作者之后改过的要求就悄悄退回旧版了。
 */
export function keepRules(next, current) {
    const copy = structuredClone(next);
    for (const entry of Object.values(copy.entries ?? {})) {
        if (titleOf(entry) === BOOK_RULES_TITLE) delete copy.entries[entry.uid];
    }
    const kept = findRulesEntry(current);
    if (kept) {
        const uid = Math.max(-1, ...Object.keys(copy.entries).map(Number).filter(Number.isFinite)) + 1;
        copy.entries[uid] = { ...structuredClone(kept), uid, displayIndex: uid };
    }
    return copy;
}

/**
 * 排纲指令里插入排纲要求：放在第一个「空行 + 【」（作者要填的卷号、调整等栏目）之前，
 * 插进输入框后作者看得到、这一卷想临时改也能直接在输入框里改。
 */
export function withPlanRules(text, plan) {
    const rules = String(plan ?? '').trim();
    if (!rules) return text;
    const block = '【本书排纲要求】作者对每一卷的固定要求。排章节卡时逐条落实：情节类要求写进相应章节的必达或重场，'
        + `篇幅、节奏类要求体现在字数和章节安排上，不要只写进本卷目标；和本卷的主线或调整冲突时，以调整为准。\n${rules}`;
    const at = text.indexOf('\n\n【');
    return at >= 0 ? `${text.slice(0, at)}\n\n${block}${text.slice(at)}` : `${text}\n\n${block}`;
}

/** 写正文时跟章节卡一起注入的那段。章节卡或本章补充另有安排时以它们为准：卡是作者为这一章专门定的。 */
export function writeRulesBlock(write) {
    const rules = String(write ?? '').trim();
    if (!rules) return '';
    return `【本书正文要求】作者对整本书写法的固定要求，每章都要遵守；当前章节卡或本章补充明确另有安排时，以章节卡和补充为准。\n${rules}`;
}
