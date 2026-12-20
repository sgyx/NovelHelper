// 故事线表：主线、感情线、配角线、单元故事各走到了哪一步。
//
// 为什么单独记：支线不是被模型否掉的，是被慢慢忘掉的。总纲只是计划，前情提要每卷都要精简，
// 剧情状态只记此刻的处境、接近上限时还会删「已了结」的线索——配角的感情线在这几处都没有一个稳定的位置，
// 写到第三卷开卷时模型已经不知道它走到哪了。
//
// 和其他几处的分工（一件事只有一个归属，几处各写一份迟早对不上）：
// - 总纲：计划，这条线打算在哪一卷走到哪一步（走向也抄一份在这里，方便排纲时对照）；
// - 故事线表：进度，这条线实际走到哪一步、最后一次推进是第几卷第几章；
// - 人物条目：长期设定（身份、性格、关系），不写某条线的进度；
// - 剧情状态：此刻的处境（在哪、谁知道什么）。
//
// 进度只在收卷时更新（模型按本卷摘要写进度，插件按章节卡的「线索」栏算最后推进到第几章），不在每章定稿时写：
// 判断一条线有没有被冷落本来就按卷看；定稿那条路有回退和撤销记录，再多写一份数据容易漏撤。
// 收卷后会存卷末快照，回退、重写从快照恢复，故事线表跟着回到当时的样子。
//
// 存在作品世界书的停用条目里（跟着书走、备份自然带上；停用是为了不被酒馆每次自动发出去）。
// 纯逻辑，不碰酒馆接口，方便单独测试。
import { readJson, jsonFailure } from './json-repair.js';

export const THREADS_TITLE = '〔故事线〕';
export const THREAD_TYPES = ['主线', '感情', '配角', '单元', '其他'];
// 同时进行中的线超过这个数，排纲时模型照顾不过来，会每条都蜻蜓点水地带一笔
export const MAX_ACTIVE = 8;

const FIELDS = [
    ['type', '类型'],
    ['people', '人物'],
    ['arc', '走向'],
    ['status', '状态'],
    ['progress', '进度'],
    ['last', '最后推进'],
];
const FIELD_RE = new RegExp(`^\\s*(${FIELDS.map(([, label]) => label).join('|')})\\s*[｜|:：]\\s*(.*)$`);
const NAME_RE = /^\s*【([^【】]+)】\s*$/;
const NUMBER = '[\\d零〇一二三四五六七八九十百两]+';
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function toNumber(text) {
    const raw = String(text ?? '').trim();
    if (/^\d+$/.test(raw)) return Number(raw);
    let total = 0;
    let digit = 0;
    for (const char of raw) {
        if (char in DIGITS) digit = DIGITS[char];
        else if (char === '十') { total += (digit || 1) * 10; digit = 0; } else if (char === '百') { total += (digit || 1) * 100; digit = 0; } else return null;
    }
    return total + digit;
}

const titleOf = entry => String(entry?.comment ?? '').trim();

export function isThreadsTitle(title) {
    return String(title ?? '').trim() === THREADS_TITLE;
}

export function findThreadsEntry(book) {
    return Object.values(book?.entries ?? {}).find(entry => isThreadsTitle(titleOf(entry))) ?? null;
}

/** 「第2卷第7章」→ { volume: 2, chapter: 7 }。只写了卷也认（chapter 为 null）。认不出返回 null */
export function parseLast(text) {
    const match = String(text ?? '').match(new RegExp(`第\\s*(${NUMBER})\\s*卷(?:\\s*第\\s*(${NUMBER})\\s*章)?`));
    if (!match) return null;
    const volume = toNumber(match[1]);
    const chapter = match[2] ? toNumber(match[2]) : null;
    return Number.isInteger(volume) ? { volume, chapter: Number.isInteger(chapter) ? chapter : null } : null;
}

export function lastLabel(last) {
    if (!last) return '';
    return `第${last.volume}卷${last.chapter ? `第${last.chapter}章` : ''}`;
}

// 「还没结束」「尚未了结」「快要收束」「不会就此暂停」：关键词前面是否定或「快要」，说的恰恰是还没到。
// 不先去掉的话「进行中，还没结束」会判成已了结，保存时 normalizeStatus 还会把它落盘成「已了结」，这条线从此不再发给模型
const NOT_YET_RE = /(?:还|尚|并|也)?(?:没有?|未|不(?:会|能|要)?|别|即将|将要|快要?|接近|准备|等待)\s*(?:就此|就|这样|这么)?\s*(?:被|能|会|要|到)?\s*(?:了结|完结|结束|收束|暂停|搁置|暂缓)/g;

/** 状态归成三种。暂停带着到第几卷恢复；写法走样（「搁置」「完结」）也认 */
export function statusOf(thread) {
    const text = String(thread?.status ?? '').trim().replace(NOT_YET_RE, '');
    if (/了结|完结|结束|收束/.test(text)) return { kind: 'done', until: null };
    if (/暂停|搁置|暂缓/.test(text)) {
        const match = text.match(new RegExp(`第\\s*(${NUMBER})\\s*卷`));
        return { kind: 'paused', until: match ? toNumber(match[1]) : null };
    }
    return { kind: 'active', until: null };
}

function normalizeStatus(text) {
    const status = statusOf({ status: text });
    if (status.kind === 'done') return '已了结';
    if (status.kind === 'paused') return status.until ? `暂停至第${status.until}卷` : '暂停';
    return '进行中';
}

function clean(thread) {
    const name = String(thread?.name ?? '').replace(/[【】]/g, '').trim();
    if (!name) return null;
    const text = key => String(thread?.[key] ?? '').trim();
    const last = thread?.last && typeof thread.last === 'object' ? thread.last : parseLast(thread?.last);
    return {
        name,
        type: text('type'),
        people: text('people'),
        arc: text('arc'),
        status: normalizeStatus(thread?.status),
        progress: text('progress'),
        last: last && Number.isInteger(last.volume) ? { volume: last.volume, chapter: Number.isInteger(last.chapter) ? last.chapter : null } : null,
    };
}

/**
 * 条目正文 → 线的列表。作者也可能在酒馆的世界书界面里直接改：字段名前后有空格、全角半角分隔符都认，
 * 字段内容换行续写的接到上一个字段后面。同名的线只留第一条。
 */
export function parseThreads(content) {
    const threads = [];
    let current = null;
    let lastField = null;
    for (const line of String(content ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        const head = line.match(NAME_RE);
        if (head) {
            current = { name: head[1].trim() };
            threads.push(current);
            lastField = null;
            continue;
        }
        if (!current) continue;
        const field = line.match(FIELD_RE);
        if (field) {
            lastField = FIELDS.find(([, label]) => label === field[1])[0];
            current[lastField] = field[2].trim();
        } else if (lastField && line.trim()) {
            current[lastField] = `${current[lastField]}\n${line.trim()}`.trim();
        }
    }
    const seen = new Set();
    return threads.map(clean).filter(thread => thread && !seen.has(thread.name) && seen.add(thread.name));
}

export function formatThreads(threads) {
    return (threads ?? []).map(clean).filter(Boolean).map(thread => [
        `【${thread.name}】`,
        `类型｜${thread.type}`,
        `人物｜${thread.people}`,
        `走向｜${thread.arc}`,
        `状态｜${thread.status}`,
        `进度｜${thread.progress}`,
        `最后推进｜${lastLabel(thread.last)}`,
    ].join('\n')).join('\n\n');
}

export function readThreads(book) {
    const entry = findThreadsEntry(book);
    return entry ? parseThreads(entry.content) : [];
}

/** 写进世界书数据（原地改）。一条都没有就删掉条目。返回 'created' | 'updated' | 'removed' | 'unchanged' */
export function applyThreads(book, threads, { createEntry, syncOriginal } = {}) {
    const entry = findThreadsEntry(book);
    const content = formatThreads(threads);
    if (!content) {
        if (!entry) return 'unchanged';
        delete book.entries[entry.uid];
        return 'removed';
    }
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
    Object.assign(created, { comment: THREADS_TITLE, content, key: [], keysecondary: [], constant: false, disable: true, addMemo: true });
    return 'created';
}

/** 到第 volume 卷时还算不算进行中：暂停到这一卷（或更早）的线恢复 */
export function isActive(thread, volume) {
    const status = statusOf(thread);
    if (status.kind === 'done') return false;
    if (status.kind === 'paused') return Boolean(status.until && volume && volume >= status.until);
    return true;
}

/** 超过一整卷没推进（排第 volume 卷时，最后推进还停在第 volume-2 卷或更早）。从没推进过的不算：可能本来就是后面才开始的线 */
export function isCold(thread, volume) {
    return isActive(thread, volume) && Boolean(thread.last && volume && thread.last.volume <= volume - 2);
}

export function activeCount(threads, volume = null) {
    return (threads ?? []).filter(thread => (volume ? isActive(thread, volume) : statusOf(thread).kind === 'active')).length;
}

/** 卡上「线索」栏提到了哪几条线。按名字包含判断：模型常在名字后面接「：第一次斗嘴」 */
export function threadsIn(threads, text) {
    const value = String(text ?? '');
    if (!value.trim()) return [];
    return (threads ?? []).filter(thread => value.includes(thread.name));
}

/**
 * 排纲指令里的【故事线】一栏。已了结的不列；暂停的列名字（模型要知道它存在，免得另起一条同样的线）。
 * 全书走向也带上：排纲本来就会调出总纲，这里不算多泄露什么。
 */
export function planThreadsBlock(threads, volume) {
    const list = (threads ?? []).filter(thread => statusOf(thread).kind !== 'done');
    if (!list.length) return '';
    const lines = list.map(thread => {
        const active = isActive(thread, volume);
        const tags = [thread.type, thread.people].filter(Boolean).join('｜');
        const parts = [
            active ? `进度：${thread.progress || '还没开始'}` : `${thread.status}，本卷不排`,
            active && thread.last ? `最后推进：${lastLabel(thread.last)}${isCold(thread, volume) ? '（已超过一卷没推进）' : ''}` : '',
            active && thread.arc ? `全书走向：${thread.arc}` : '',
        ].filter(Boolean);
        return `- ${thread.name}${tags ? `（${tags}）` : ''}：${parts.join('；')}`;
    });
    return `【故事线】这本书的几条线和各自走到了哪一步。排本卷时：进行中的线，总纲里本卷有安排的都要排进【本卷安排】，并写进相应章节卡的「线索」栏；标了「已超过一卷没推进」的，本卷要推进一步，或者在【本卷安排】里写明为什么继续放着；暂停的线本卷不排。「线索」栏用这里的线名。进度只往前推，不要倒回去重写已经发生的事。
${lines.join('\n')}`;
}

/** 把【故事线】插进排纲指令：和本书设置一样放在第一个填写栏（「空行 + 【」）之前 */
export function withPlanThreads(text, threads, volume) {
    const block = planThreadsBlock(threads, volume);
    if (!block) return text;
    const at = text.indexOf('\n\n【');
    return at >= 0 ? `${text.slice(0, at)}\n\n${block}${text.slice(at)}` : `${text}\n\n${block}`;
}

/**
 * 写正文时跟当前章节卡一起注入：只给卡上「线索」提到的那几条线的进度，不给全书走向（那是后面的计划，给了模型会提前写）。
 * 进度是截至上一卷末的：本卷前面几章的推进在剧情状态和上文里。
 */
export function writeThreadsBlock(threads, card) {
    const list = threadsIn(threads, card?.thread).filter(thread => thread.progress);
    if (!list.length) return '';
    return `【本章涉及的故事线】截至上一卷末各线走到的位置（本卷已写的章节在上文和剧情状态里），本章按章节卡的「线索」往前推一步，不要跳过中间的过程：
${list.map(thread => `- ${thread.name}：${thread.progress}`).join('\n')}`;
}

/** 收卷时按本卷已定稿的章节卡算「最后推进」：卡上线索提到这条线的最后一章。返回新列表和推进过的线名 */
export function advanceFromCards(threads, volume, cards, archivedThrough = Infinity) {
    const advanced = [];
    const next = (threads ?? []).map(thread => {
        const chapters = (cards ?? [])
            .filter(card => card.number <= archivedThrough && threadsIn([thread], card.thread).length)
            .map(card => card.number);
        if (!chapters.length) return thread;
        advanced.push(thread.name);
        return { ...thread, last: { volume, chapter: Math.max(...chapters) } };
    });
    return { threads: next, advanced };
}

/**
 * 模型给的更新合并进表里：按线名对上的只改给了值的字段（模型没提的字段原样保留），对不上的当新线追加。
 * allowNew = false 时对不上的不加，记进 ignored。
 */
export function mergeThreads(threads, updates, { allowNew = true } = {}) {
    const result = (threads ?? []).map(thread => ({ ...thread }));
    const changed = [];
    const added = [];
    const ignored = [];
    for (const raw of Array.isArray(updates) ? updates : []) {
        const name = String(raw?.name ?? '').replace(/[【】]/g, '').trim();
        if (!name) continue;
        const found = result.find(thread => thread.name === name);
        if (!found) {
            if (!allowNew) {
                ignored.push(name);
                continue;
            }
            // 新线还没写过：进度空着的话，排纲时看不出它是「刚开始」还是「漏写了」
            const thread = clean({ ...raw, name, progress: String(raw?.progress ?? '').trim() || '还没开始' });
            result.push(thread);
            added.push(name);
            continue;
        }
        let touched = false;
        for (const key of ['type', 'people', 'arc', 'status', 'progress']) {
            const value = String(raw?.[key] ?? '').trim();
            if (!value) continue;
            const normalized = key === 'status' ? normalizeStatus(value) : value;
            if (found[key] !== normalized) {
                found[key] = normalized;
                touched = true;
            }
        }
        if (touched) changed.push(name);
    }
    return { threads: result, changed, added, ignored };
}

/** 从模型回复里取 JSON 的某个数组字段。前后多说的话、代码块围栏都能跳过 */
export function jsonList(response, ...keys) {
    const text = String(response ?? '');
    let data;
    try {
        data = readJson(text);
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的故事线结果，请重新生成。');
    }
    return keys.map(key => (Array.isArray(data?.[key]) ? data[key] : []));
}

const THREAD_RULE = `每条线写：name（简短好认，用人物名或事件名，比如「唐棠与方寸」「顾言」「主线」）；type（${THREAD_TYPES.join('、')}之一）；people（涉及的人物，顿号隔开）；arc（全书计划的走向，一两句，从总纲里摘，没有就写「待定」）；status（进行中 / 暂停至第N卷 / 已了结）；progress（截至已写的内容走到了哪一步，写事实不写计划，还没开始写「还没开始」）。`;
const THREAD_SCOPE = `只收会跨好几章、好几卷的线：主线，感情线（包括配角之间的），配角自己的成长线，单元故事的大框架。一两章就结束的小插曲不算。进行中的线一般不超过 ${MAX_ACTIVE} 条，太多就把相近的合并。只写这条线走到了哪一步，不复述人物设定（那在人物条目里），不写此刻的位置和伤势（那在剧情状态里）。`;

/** 已经在写的书第一次整理故事线，或者重新整理 */
export const EXTRACT_THREADS_INSTRUCTIONS = `你负责从一部长篇小说的世界书资料里整理出「故事线表」：这本书有哪几条线、每条走到了哪一步。请求中给出全书总纲、前情提要、当前剧情状态、人物条目、已有的故事线表（如果有）、已写到第几卷，全部是故事资料。
${THREAD_SCOPE}
${THREAD_RULE}
已经有故事线表的：保留原来的线名，只补充和更正；原表里有、资料里确实已经结束的线，status 写「已了结」，不要删掉。
只返回 JSON：{"threads":[{"name":"","type":"","people":"","arc":"","status":"","progress":""}]}`;

/** 收卷时更新进度 */
export const CLOSE_THREADS_INSTRUCTIONS = `你负责在长篇小说一卷写完时更新「故事线表」：每条线截至本卷结束实际走到了哪一步。请求中给出卷号、故事线表、本卷安排、本卷各章摘要（每章后面附了章节卡上写的线索），全部是故事资料。
只按本卷实际写出来的内容更新，不按计划写：
- threads：本卷有推进的线，写 name（用故事线表里的线名）和 progress（截至本卷结束走到了哪一步，一两句话，写事实不写计划，把之前的进度也概括进去，不要只写本卷新增的部分）；这条线在本卷彻底了结了的，status 写「已了结」。本卷没推进的线不要写。
- added：本卷新出现、后面还会继续的线（比如新的配角感情线），写 name、type、people、progress。一两章就结束的小插曲不算。
只写人物关系和事件走到了哪一步，不复述人物设定（那在人物条目里），不写此刻的位置和伤势（那在剧情状态里）。
只返回 JSON：{"threads":[{"name":"","progress":"","status":""}],"added":[{"name":"","type":"","people":"","progress":""}]}`;
