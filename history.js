// 回退与重写用到的纯逻辑：定稿日志的撤销计划、快照的命名与元数据、重写合并后旧对话的作废判断。
// 不碰酒馆接口，方便单独测试。
//
// 为什么卷内回退用「逐章日志」、跨卷重写用「卷末快照」两套东西：
// 卷内每次定稿只改剧情状态和本章涉及的几条条目，倒着撤销是精确的；
// 收卷会整段重写前情提要、退役条目，倒着推回去不可靠，只能靠收卷那一刻存下的整本快照。
import { OUTLINE_TITLE, RECAP_TITLE, STATE_TITLE } from './constants.js';
import { chapterNumberIn } from './volume.js';

export const SNAPSHOT_PREFIX = '〔快照〕';
export const SNAPSHOT_INFO_TITLE = '〔快照信息〕';
// 缩成一行的退役条目，原文存在条目的这个字段里；规划后续卷时「恢复条目」要用。
export const FULL_CONTENT_FIELD = 'novelWorkflowFull';

const titleOf = entry => String(entry?.comment ?? '').trim();

/* ───────────── 定稿日志 ───────────── */

/**
 * 一次定稿的撤销记录。lore 里每项是写回时真正落盘的改动：
 * update 记旧正文和新正文，create 记新条目的 uid（撤销时删掉）。
 * 新正文也要记：撤销前用它判断条目在这之后有没有被手动改过。
 */
export function journalRecord({ chapter, archivedBefore, summaryBefore, stateBefore, stateAfter, lore }) {
    return {
        chapter,
        at: new Date().toISOString(),
        archivedBefore,
        summaryBefore: summaryBefore ?? null,
        state: { before: stateBefore ?? null, after: stateAfter },
        lore: (lore ?? []).map(item => ({ type: item.type, uid: item.uid, title: item.title, before: item.before ?? '', after: item.after })),
    };
}

/**
 * 从第 from 章往后的撤销计划。按「第一次定稿到第 from 章（或更后）的那条记录」切开，
 * 它之后的记录全部撤销：哪怕中间重定稿过更早的章，也是建立在要作废的那几章之上。
 * 同一条目被多次改动时，目标是最早那次改动之前的正文，预期的当前正文是最后一次改动之后的。
 */
export function planUndo(journal, from, book) {
    const records = Array.isArray(journal) ? journal : [];
    const first = records.findIndex(record => record.chapter >= from);
    if (first < 0) return { first: -1, records: [], chapters: [], state: null, entries: [] };
    const undone = records.slice(first);
    const chapters = [...new Set(undone.map(record => record.chapter))].sort((a, b) => a - b);

    const stateEntry = Object.values(book.entries).find(entry => titleOf(entry) === STATE_TITLE) ?? null;
    const stateTarget = undone[0].state?.before ?? null;
    const stateExpected = undone.at(-1).state?.after ?? null;
    const stateCurrent = stateEntry ? String(stateEntry.content ?? '') : null;
    const state = {
        target: stateTarget,
        current: stateCurrent,
        conflict: stateExpected !== null && stateCurrent !== stateExpected,
        uid: stateEntry?.uid ?? null,
    };

    // 按「uid + 条目名」分组，不只按 uid：酒馆新建条目时会复用删掉的条目空出来的 uid。
    // 第 5 章改了「X」（uid 12）、作者手动删掉 X、第 6 章新建的「Y」又拿到 uid 12，只按 uid 会把两条记录并成一项，
    // 按 X 的名字判定「不存在」，Y 就不会被删掉。条目名在定稿改动里不会变（改名的改动会被跳过），可以放心当键
    const byUid = new Map();
    for (const record of undone) {
        for (const item of record.lore ?? []) {
            const key = `${item.uid}\u0000${item.title}`;
            if (!byUid.has(key)) byUid.set(key, { first: item, last: item });
            else byUid.get(key).last = item;
        }
    }
    const entries = [];
    for (const { first: earliest, last } of byUid.values()) {
        const uid = String(earliest.uid);
        const entry = book.entries[uid];
        const present = entry && titleOf(entry) === earliest.title;
        const action = earliest.type === 'create' ? 'delete' : 'restore';
        if (!present) {
            // 要删的已经不在了，什么都不用做；要恢复的不在了，只能提示
            entries.push({ uid, title: earliest.title, action, target: earliest.before, current: null, conflict: action === 'restore', missing: true });
            continue;
        }
        const current = String(entry.content ?? '');
        entries.push({ uid, title: earliest.title, action, target: earliest.before, current, conflict: current !== last.after, missing: false });
    }
    return { first, records: undone, chapters, state, entries };
}

/**
 * 执行撤销。picked 是要处理的 uid 集合（冲突项默认不勾），restoreState 决定剧情状态要不要回去。
 * state.target 为 null 表示那时还没有剧情状态条目：删掉它。
 */
export function applyUndo(book, plan, { picked, restoreState, stateOverride = null }, { syncOriginal, deleteEntry }) {
    const applied = [];
    const skipped = [];
    if (restoreState && plan.state) {
        const target = stateOverride ?? plan.state.target;
        const entry = plan.state.uid !== null ? book.entries[plan.state.uid] : null;
        if (target === null) {
            if (entry) {
                deleteEntry(book, entry.uid);
                applied.push(`${STATE_TITLE}（删除）`);
            }
        } else if (entry) {
            entry.content = target;
            syncOriginal(book, entry.uid, 'content', target);
            applied.push(STATE_TITLE);
        } else {
            skipped.push(`${STATE_TITLE}（条目不存在）`);
        }
    }
    for (const item of plan.entries) {
        if (!picked.has(String(item.uid)) || item.missing) continue;
        const entry = book.entries[item.uid];
        if (!entry || titleOf(entry) !== item.title) {
            skipped.push(`${item.title}（条目已不存在）`);
            continue;
        }
        if (item.action === 'delete') {
            deleteEntry(book, entry.uid);
            applied.push(`${item.title}（删除）`);
        } else {
            entry.content = item.target;
            syncOriginal(book, entry.uid, 'content', item.target);
            applied.push(item.title);
        }
    }
    return { applied, skipped };
}

/**
 * 没有日志的章节（这个版本之前定稿的）：第 from 章到最早一条日志之前。
 * 这一段只能靠 AI 倒推，所以单独算出来给界面提示。
 */
export function legacyRange(volume, from) {
    const archived = volume.archivedThrough;
    if (from > archived) return null;
    // 一条记录管的是「定稿前的进度之后」到它的章号：一次定稿多章时，前面几章也在这条记录里
    const logged = (volume.journal ?? []).filter(record => record.chapter >= from)
        .map(record => (Number.isInteger(record.archivedBefore) ? Math.min(record.chapter, record.archivedBefore + 1) : record.chapter));
    const firstLogged = logged.length ? Math.min(...logged) : archived + 1;
    // 日志从 from 往后连续覆盖 → 没有要倒推的
    if (firstLogged <= from) return null;
    return { from, to: firstLogged - 1 };
}

/** 历史版本里「截至第 N 章」的那一份剧情状态（倒推前先找现成的）。 */
export function stateFromHistory(history, chapter) {
    for (const item of [...(history ?? [])].reverse()) {
        const head = String(item?.content ?? '').split('\n', 1)[0];
        if (chapterNumberIn(head) === chapter) return item.content;
    }
    return null;
}

/** 回退后，本卷历史版本里「截至第 N 章及以后」的都作废：留着的话从历史恢复会把作废的剧情带回来。 */
export function trimHistory(history, lastKept) {
    return (history ?? []).filter(item => {
        const number = chapterNumberIn(String(item?.content ?? '').split('\n', 1)[0]);
        return number === null || number <= lastKept;
    });
}

/* ───────────── 快照 ───────────── */

export function volumeEndLabel(volume) {
    return volume > 0 ? `第${volume}卷末` : '开书时';
}

export function snapshotName(book, label) {
    return `${SNAPSHOT_PREFIX}${book}·${label}`;
}

export function isSnapshotName(name) {
    return String(name ?? '').startsWith(SNAPSHOT_PREFIX);
}

export function stamp(date = new Date()) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** 快照信息条目：停用状态，就算有人把快照绑到对话上也不会被发给模型。 */
export function snapshotInfo(book) {
    const entry = Object.values(book.entries).find(item => titleOf(item) === SNAPSHOT_INFO_TITLE);
    if (!entry) return null;
    try {
        return JSON.parse(entry.content);
    } catch {
        return null;
    }
}

/** 去掉快照信息条目后的条目副本，复制成工作副本或整本还原时用。 */
export function stripSnapshotInfo(data) {
    const copy = structuredClone(data);
    for (const [uid, entry] of Object.entries(copy.entries)) {
        if (titleOf(entry) === SNAPSHOT_INFO_TITLE) delete copy.entries[uid];
    }
    return copy;
}

/** 给快照数据加上信息条目。uid 取现有最大值 + 1，不和原条目撞。 */
export function withSnapshotInfo(data, meta) {
    const copy = stripSnapshotInfo(data);
    const uid = Math.max(-1, ...Object.keys(copy.entries).map(Number).filter(Number.isFinite)) + 1;
    copy.entries[uid] = {
        uid, comment: SNAPSHOT_INFO_TITLE, content: JSON.stringify(meta), key: [], keysecondary: [], constant: false,
        disable: true, position: 1, order: 0, displayIndex: uid, addMemo: true,
    };
    return copy;
}

/* ───────────── 重写本卷：选哪一卷、从哪取资料 ───────────── */

/**
 * 「重写本卷」能选哪几卷、默认选哪一卷。
 * 为什么不只认当前对话的卷号：那一卷的对话被删了（或作者就在最新一卷的对话里），原来就没法重写它，
 * 可它的起点快照还在服务器上，重写真正要的只是那份快照。所以按世界书判断写完了几卷（卷回顾、没作废的卷末快照），
 * 第 1 卷到最后一卷都能选。当前对话那一卷还没收卷时不列它：卷内重写走「回退到第 N 章」。
 * @param {{ volume?: number, closed?: boolean } | null} current 当前对话的卷数据（讨论对话没有卷号）
 * @param {number} written 按世界书算写完到第几卷
 * @returns {{ volumes: number[], preset: number | null }}
 */
export function rewriteChoices(current, written) {
    const own = Number.isInteger(current?.volume) && current.volume > 0 ? current.volume : null;
    const last = Math.max(Number.isInteger(written) ? written : 0, own && current.closed ? own : 0);
    const volumes = [];
    for (let number = 1; number <= last; number++) {
        if (number === own && !current.closed) continue;
        volumes.push(number);
    }
    const preset = own && current.closed && volumes.includes(own) ? own : volumes.at(-1) ?? null;
    return { volumes, preset };
}

/**
 * 重写第 k 卷要用到的原版信息。在第 k 卷自己的对话里打开，按对话里的卷数据取（和以前一样）；
 * 在别的对话里打开（那一卷的对话可能已经删了），只能从「第k卷末」快照的信息条目取，取不到的留空：
 * - 起始章号取不到时 startedKnown = false，弹窗让作者自己填。不能拿「第k-1卷末」的 lastChapter 顶：
 *   剧情模式每卷章号从 1 重编，那是上一卷的章数，不是这一卷的起点。
 * - 原版本卷目标只存在卷对话里，取不到就没有（排纲时写「没有记录」）。
 * - 上一卷结尾原文只给 AI 倒推起点用；有起点快照时开始重写用的是快照里记的结尾，不用这个。
 */
export function rewriteSource(k, current, endMeta) {
    const own = Boolean(current && current.role !== 'discussion' && current.volume === k && current.closed);
    if (own) {
        return {
            own, startedThrough: current.startedThrough ?? 0, startedKnown: true, originalLast: current.archivedThrough ?? null,
            originalGoal: current.goal ?? '', previousEnding: current.previousEnding ?? '',
        };
    }
    const started = endMeta?.startedThrough;
    const last = endMeta?.lastChapter;
    return {
        own,
        startedThrough: Number.isInteger(started) && started >= 0 ? started : 0,
        startedKnown: Number.isInteger(started) && started >= 0,
        originalLast: Number.isInteger(last) ? last : null,
        originalGoal: '',
        previousEnding: '',
    };
}

/* ───────────── 清理快照 ───────────── */

const CLEANUP_ORDER = { oneOff: 0, work: 1, stale: 2, volumeEnd: 3, start: 4 };

/**
 * 「清理快照」列出这本书的快照和重写工作副本，并给出默认勾不勾。
 * 默认勾的只有用完就没用的：回退前 / 重写前 / 体检前这类一次性备份、作废的卷末快照、没有对话在用的工作副本。
 * 卷末快照和「开书时」默认不勾：以后重写下一卷就从它出发，删了只能靠 AI 倒推起点。
 * 还有重写对话在用的工作副本锁住不让勾：删了那个对话就没书可写、也合并不了。
 *
 * 归属按「〔快照〕书名·」前缀认，但不能只看前缀：书《剑》和书《剑·外传》都在时，
 * 「〔快照〕剑·外传·第1卷末」两个前缀都对得上，清理《剑》不能把它删了。所以取前缀对得上的最长书名当主人。
 * @param {string[]} names 酒馆里全部世界书名
 * @param {string} book 主书名
 * @param {{ stale?: Set<string>, inUse?: Set<string> }} [state] 作废的卷末快照名、有对话在用的工作副本名
 */
export function cleanupItems(names, book, { stale = new Set(), inUse = new Set() } = {}) {
    const books = names.filter(name => !isSnapshotName(name) && !WORK_BOOK_RE.test(name));
    const owner = name => books.filter(item => name.startsWith(snapshotName(item, ''))).sort((a, b) => b.length - a.length)[0];
    const items = [];
    for (const name of names) {
        if (WORK_BOOK_RE.test(name)) {
            if (name.replace(WORK_BOOK_RE, '') !== book) continue;
            const busy = inUse.has(name);
            items.push({ name, kind: 'work', checked: !busy, locked: busy,
                note: busy ? '重写还没合并或放弃：先在那个重写对话里合并或放弃（放弃会自动删掉它）' : '重写工作副本，没有对话在用（已经合并或放弃）' });
            continue;
        }
        if (!isSnapshotName(name) || !name.startsWith(snapshotName(book, '')) || owner(name) !== book) continue;
        const label = name.slice(snapshotName(book, '').length);
        const volumeEnd = /^第(\d+)卷末$/.exec(label);
        if (volumeEnd && stale.has(name)) {
            items.push({ name, kind: 'stale', checked: true, locked: false, note: '改了结局的重写合并后作废，只剩翻看旧版用' });
        } else if (volumeEnd) {
            items.push({ name, kind: 'volumeEnd', checked: false, locked: false, note: `以后重写第 ${Number(volumeEnd[1]) + 1} 卷从这里出发，删了只能 AI 倒推起点` });
        } else if (label === volumeEndLabel(0)) {
            items.push({ name, kind: 'start', checked: false, locked: false, note: '以后重写第 1 卷从这里出发' });
        } else {
            items.push({ name, kind: 'oneOff', checked: true, locked: false, note: '动手前存的一次性备份，确认那次操作没问题就用不上了' });
        }
    }
    const volumeOf = item => Number(/第(\d+)卷末$/.exec(item.name)?.[1] ?? 0);
    return items.sort((a, b) => CLEANUP_ORDER[a.kind] - CLEANUP_ORDER[b.kind] || volumeOf(a) - volumeOf(b) || a.name.localeCompare(b.name));
}

/* ───────────── 重写合并后的旧对话 ───────────── */

/**
 * 合并记录存在全局设置里（按书名），每合并一次 epoch 加一。
 * 对话开卷时记下当时的 epoch；之后有合并覆盖了它的卷号，它就是旧版，只能看不能再定稿。
 * to = null 表示改了结局：从那一卷往后全部作废。
 */
export function supersededBy(registry, volume) {
    if (!registry || !Number.isInteger(volume?.volume)) return null;
    const epoch = Number.isInteger(volume.epoch) ? volume.epoch : 0;
    return (registry.merges ?? []).find(merge => merge.epoch > epoch && volume.volume >= merge.from && (merge.to === null || merge.to === undefined || volume.volume <= merge.to)) ?? null;
}

/* ───────────── 全局误开的世界书 ───────────── */

// 重写工作副本的书名后缀，和 rewrite.js 的 workBookName 对应
export const WORK_BOOK_RE = /·重写第\d+卷$/;

/** 第几卷末的快照都有哪些（卷号从大到小）。作废的要读快照信息才知道，留给调用方过滤。 */
export function volumeEndNumbers(names, book) {
    const prefix = snapshotName(book, '第');
    return names
        .filter(name => name.startsWith(prefix) && name.endsWith('卷末'))
        .map(name => Number(name.slice(prefix.length, -2)))
        .filter(number => Number.isInteger(number) && number > 0)
        .sort((a, b) => b - a);
}

/**
 * 全局开着的书会和本对话的作品世界书一起发给模型（酒馆只对「同一本」去重），
 * 快照、重写副本、别的小说世界书里的剧情事实会和本书的混在一起，模型分不清哪份是现在。
 * 返回一句说明；不会混淆的（写作规范之类）返回空字符串。
 */
export function strayBookLabel(name, data, current) {
    if (!name || name === current) return '';
    if (isSnapshotName(name)) return '快照，旧时间点的状态';
    if (WORK_BOOK_RE.test(name)) return '重写工作副本';
    if (current && WORK_BOOK_RE.test(current) && current.replace(WORK_BOOK_RE, '') === name) return '本书的主世界书，重写时带上会泄露后面各卷';
    const titles = new Set(Object.values(data?.entries ?? {}).map(titleOf));
    if ([STATE_TITLE, OUTLINE_TITLE, RECAP_TITLE].some(title => titles.has(title))) return current ? '另一部小说的世界书' : '小说世界书';
    return '';
}
