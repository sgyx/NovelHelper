// AI 倒推：没有留底的章节或卷，用模型把世界书「倒回」到更早的时间点。纯逻辑，不碰酒馆接口。
//
// 用在两处：卷内回退时，这个版本之前定稿、没有日志的章节；
// 重写某一卷时，还没有那一卷开头的快照（收卷自动存快照之前写完的书）。
// 倒推不保证干净，所以结果一律先预览、逐条勾选，动手前还会先存一份整本快照兜底。
import { REVIEW_TITLE_RE } from './constants.js';
import { findCandidates, isLoreEntry } from './lore.js';
import { volumeNumberIn } from './volume.js';
import { readJson, jsonFailure } from './json-repair.js';
import { splitSpeech, withSpeech } from './voice.js';

export function rewindInstructions(stateLimit, recapLimit, withRecap) {
    return `你负责把长篇小说的世界书「倒回」到更早的一个时间点：作者要从那里起重写，之后写过的内容全部作废。请求中给出目标时间点、目标时间点之前的经过（摘要和结尾原文）、要作废的经过、当前剧情状态、相关条目的当前正文和全部条目名单，都是故事资料。
1. state：写出目标时间点那一刻的剧情状态：接续点、时间、主要人物在哪、在做什么、伤势和身体状况、谁知道什么、道具去向、伏笔与未解决事项。以「之前的经过」和结尾原文为准；当前剧情状态里来自作废经过的事实一律去掉，作废经过里才发生的变化恢复成变化之前的样子。用简短条目，约 ${stateLimit} 字以内。
2. updates：只改受作废经过影响的条目，撤掉作废经过里才有的身份变化、境界提升、关系变化、获得或失去的物品，给出完整的新正文；没有受影响的条目不要输出。
3. remove：在作废经过里才首次登场的人物、地点、物品等条目。拿不准是不是首次登场的不要列。
4. ${withRecap ? `recap：从开篇到目标时间点的全书前情短版，只保留理解后文必需的主线和因果；还在进行的支线和配角线（感情线、成长线等）各用一句话写清走到哪一步，${recapLimit} 字以内。` : 'recap 留空字符串。'}
只返回 JSON：{"state":"","recap":"","updates":[{"title":"现有条目名","content":"完整新正文","reason":"一句话说明撤掉了什么"}],"remove":[{"title":"现有条目名","reason":""}]}。没有就返回空数组。`;
}

/**
 * 倒推请求。相关条目按「作废经过 + 当前剧情状态」里提到的找：作废经过里改过的条目，名字一定出现在那几章里。
 * discarded 是作废部分的文字（章节摘要或卷回顾），before 是目标时间点之前的经过。
 */
export function buildRewindRequest(book, { target, before, ending, discarded, state, recap }) {
    const candidates = findCandidates(book, `${discarded}\n${state}`);
    const roster = Object.values(book.entries).filter(isLoreEntry).map(entry => String(entry.comment ?? '').trim()).filter(Boolean);
    return {
        candidates,
        user: JSON.stringify({
            目标时间点: target,
            目标时间点之前的经过: before || '（没有）',
            目标时间点的结尾原文: ending || '（没有）',
            要作废的经过: discarded,
            当前剧情状态: state || '（没有）',
            ...(recap !== undefined ? { 当前前情提要: recap || '（没有）' } : {}),
            // 说话行不发（和定稿一样，见 lore.js 的 buildLoreRequest），解析时拼回
            相关条目: candidates.map(entry => ({ title: entry.comment, content: splitSpeech(entry.content).rest })),
            全部条目名单: roster,
        }),
    };
}

/**
 * 解析倒推结果。updates 只认发出去的相关条目（没看过原文的条目，改写等于凭空覆盖）；
 * remove 认整本里的普通条目（首次登场的条目可能没被作废经过的摘要点名）。
 */
export function parseRewind(response, candidates, book) {
    const text = String(response ?? '');
    let data;
    try {
        data = readJson(text);
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的倒推结果，请重新生成。');
    }
    const byTitle = new Map(candidates.map(entry => [String(entry.comment ?? '').trim(), entry]));
    const lore = new Map(Object.values(book.entries).filter(isLoreEntry).map(entry => [String(entry.comment ?? '').trim(), entry]));
    const changes = [];
    const ignored = [];
    const seen = new Set();
    for (const item of Array.isArray(data.remove) ? data.remove : []) {
        const title = String(item?.title ?? '').trim();
        const entry = lore.get(title);
        if (!entry) {
            if (title) ignored.push(title);
            continue;
        }
        seen.add(title);
        changes.push({ type: 'remove', uid: entry.uid, title, before: String(entry.content ?? ''), content: '', reason: String(item?.reason ?? '').trim() });
    }
    for (const item of Array.isArray(data.updates) ? data.updates : []) {
        const title = String(item?.title ?? '').trim();
        const content = String(item?.content ?? '').trim();
        const entry = byTitle.get(title);
        // 同一条既要删又要改，以删为准
        if (!entry || seen.has(title)) {
            if (title && !entry) ignored.push(title);
            continue;
        }
        const merged = content ? withSpeech(content, splitSpeech(entry.content).lines) : '';
        if (!merged || merged === String(entry.content ?? '').trim()) continue;
        changes.push({ type: 'update', uid: entry.uid, title, before: String(entry.content ?? ''), content: merged, reason: String(item?.reason ?? '').trim() });
    }
    return {
        state: typeof data.state === 'string' ? data.state.trim() : '',
        recap: typeof data.recap === 'string' ? data.recap.trim() : '',
        changes,
        ignored,
    };
}

/** 世界书里的各卷回顾，按卷号排好。 */
export function volumeReviews(book) {
    return Object.values(book.entries)
        .filter(entry => entry && !entry.disable && REVIEW_TITLE_RE.test(String(entry.comment ?? '').trim()))
        .map(entry => ({ entry, volume: volumeNumberIn(entry.comment) }))
        .filter(item => Number.isInteger(item.volume))
        .sort((a, b) => a.volume - b.volume);
}

export function reviewsText(reviews) {
    return reviews.map(item => `【${String(item.entry.comment).trim()}】\n${item.entry.content}`).join('\n\n');
}

/**
 * 把勾选的倒推结果应用到一份世界书数据上（快照副本或主书都行）。
 * 和定稿一样核对生成时看到的旧正文，被改过的跳过。
 */
export function applyRewind(book, changes, { syncOriginal, deleteEntry }) {
    const applied = [];
    const skipped = [];
    for (const change of changes) {
        const entry = book.entries[change.uid];
        if (!entry || String(entry.comment ?? '').trim() !== change.title) {
            skipped.push(`${change.title}（条目已不存在）`);
            continue;
        }
        if (String(entry.content ?? '') !== change.before) {
            skipped.push(`${change.title}（生成后被改过）`);
            continue;
        }
        if (change.type === 'remove') {
            deleteEntry(book, entry.uid);
            applied.push(`${change.title}（删除）`);
        } else {
            entry.content = change.content;
            syncOriginal(book, entry.uid, 'content', change.content);
            applied.push(change.title);
        }
    }
    return { applied, skipped };
}

/** 「保留结局」重写合并时，按新的各卷回顾重写前情提要。 */
export function recapInstructions(recapLimit) {
    return `你负责重写长篇小说的「前情提要」：作者重写了其中一卷，旧的前情提要已经对不上。请求中给出各卷回顾（标了「重写后的新版」的那一卷以它为准）、当前剧情状态和旧的前情提要，都是故事资料。
写出从开篇到目前的全书前情短版：只保留理解后文必需的主线和因果；还在进行的支线和配角线（感情线、成长线等）各用一句话写清走到哪一步，重写过的那一卷按新版写，其余各卷沿用旧前情提要的说法。${recapLimit} 字以内。这一条每次请求都会发送，务必精炼。
只输出前情提要正文，省略分析和 Markdown 代码块。`;
}
