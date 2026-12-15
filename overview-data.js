// 「总览」弹窗用的纯逻辑：把卷数据和世界书整理成只读展示用的结构。不碰酒馆接口，方便单独测试。
//
// 为什么单独做一个只读总览：大纲在「本卷大纲」（那是编辑用的，有保存按钮）、剧情状态要进定稿弹窗展开看、
// 人物条目和总纲要去世界书编辑器、本章摘要根本没有地方看。写作途中想核对一下前情，得在几个地方来回切。
import { OUTLINE_KEY, OUTLINE_TITLE, RECAP_TITLE, REVIEW_TITLE_RE, STATE_TITLE, isForkRefEntry } from './constants.js';
import { FULL_CONTENT_FIELD, SNAPSHOT_INFO_TITLE, supersededBy } from './history.js';
import { isRulesTitle } from './book-rules.js';
import { isThreadsTitle } from './threads.js';
import { cardWords } from './wordcount.js';
import { nextCard, readVolume, volumeNumberIn, VOLUME_KEY } from './volume.js';
import { stripOutlinePrefix } from './volume-close.js';

const titleOf = entry => String(entry?.comment ?? '').trim();

/** 本卷每章一行：已定稿的给本章摘要（定稿时存的），没定稿的给必达。 */
export function chapterRows(volume) {
    const next = nextCard(volume);
    return volume.cards.map(card => {
        const done = card.number <= volume.archivedThrough;
        const summary = String(volume.summaries?.[card.number] ?? '').trim();
        return {
            number: card.number,
            title: card.title ?? '',
            done,
            current: card === next,
            words: cardWords(card),
            // 早期版本定稿的章节没有摘要，退回必达，免得那一行是空的
            text: done && summary ? summary : card.must ?? '',
            textKind: done && summary ? 'summary' : 'must',
        };
    });
}

function entryStatus(entry) {
    if (entry.disable) return '已停用';
    if (entry[FULL_CONTENT_FIELD]) return '已缩成一行';
    if (entry.constant) return '常驻';
    return '在用';
}

const STATUS_ORDER = { 常驻: 0, 在用: 1, 已缩成一行: 2, 已停用: 3 };

/**
 * 世界书拆成几块：总纲、前情提要、剧情状态、各卷回顾、其余条目。
 * 「其余条目」包括常驻的核心设定和已退役的人物，各自标状态；快照信息、带总纲关键词的条目不列。
 */
export function bookParts(book) {
    const entries = Object.values(book?.entries ?? {}).filter(Boolean);
    const find = title => entries.find(entry => titleOf(entry) === title);
    const reviews = entries
        .filter(entry => !entry.disable && REVIEW_TITLE_RE.test(titleOf(entry)))
        .map(entry => ({ volume: volumeNumberIn(titleOf(entry)), title: titleOf(entry), content: String(entry.content ?? '') }))
        .filter(item => Number.isInteger(item.volume))
        .sort((a, b) => a.volume - b.volume);
    const skip = new Set([STATE_TITLE, OUTLINE_TITLE, RECAP_TITLE, SNAPSHOT_INFO_TITLE]);
    const lore = entries
        .filter(entry => {
            const title = titleOf(entry);
            if (!title || skip.has(title) || isRulesTitle(title) || isThreadsTitle(title) || isForkRefEntry(entry) || REVIEW_TITLE_RE.test(title)) return false;
            return !(Array.isArray(entry.key) && entry.key.includes(OUTLINE_KEY));
        })
        .map(entry => ({
            title: titleOf(entry),
            status: entryStatus(entry),
            keys: (Array.isArray(entry.key) ? entry.key : []).filter(key => key && key !== OUTLINE_KEY),
            content: String(entry.content ?? ''),
            // 缩成一行的条目，原文还留着：总览里一并给出，方便判断要不要让这个人回归
            full: entry[FULL_CONTENT_FIELD] ? String(entry[FULL_CONTENT_FIELD]) : '',
        }))
        .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.title.localeCompare(b.title, 'zh'));
    return {
        outline: stripOutlinePrefix(find(OUTLINE_TITLE)?.content ?? '').trim(),
        recap: String(find(RECAP_TITLE)?.content ?? '').trim(),
        state: String(find(STATE_TITLE)?.content ?? '').trim(),
        reviews,
        lore,
    };
}

/**
 * 从同一角色的全部对话里，挑出这本书各卷「现在算数」的那个卷对话。
 * chats：酒馆 /api/characters/chats（带 metadata）返回的列表。
 * 同一卷可能有好几个对话：回退前的旧版、被重写合并作废的旧版、放弃的重写、开了两次的……
 * 先去掉只留作参考的，剩下的取定稿最多、最近改过的那个；其余的计数，界面上提一句。
 */
export function pickVolumeChats(chats, book, registry) {
    const byVolume = new Map();
    for (const chat of Array.isArray(chats) ? chats : []) {
        const meta = chat?.chat_metadata;
        if (!meta || meta.world_info !== book || !meta[VOLUME_KEY]) continue;
        const volume = readVolume({ chatMetadata: meta });
        if (volume.role === 'discussion' || !Number.isInteger(volume.volume) || !volume.cards.length) continue;
        const stale = Boolean(volume.rolledBack || volume.rewrite?.abandoned || supersededBy(registry, volume));
        const list = byVolume.get(volume.volume) ?? [];
        list.push({ id: String(chat.file_id ?? String(chat.file_name ?? '').replace(/\.jsonl$/i, '')), volume, stale, lastMes: Number(chat.last_mes) || 0 });
        byVolume.set(volume.volume, list);
    }
    const result = [];
    for (const [number, list] of byVolume) {
        const live = list.filter(item => !item.stale);
        const pool = live.length ? live : list;
        pool.sort((a, b) => b.volume.archivedThrough - a.volume.archivedThrough || b.lastMes - a.lastMes);
        result.push({ number, chat: pool[0].id, volume: pool[0].volume, onlyStale: !live.length, others: list.length - 1 });
    }
    return result.sort((a, b) => a.number - b.number);
}
