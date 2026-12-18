// 本书文风（可选功能）的纯逻辑：从文风对话里取【文风小结】、整合前的本地检查、找【正文要求】里疑似重复的条目。
// 不碰酒馆接口，方便单独测试；弹窗在 voice-dialog.js，方案见 doc/craft/book_style_requirement.md。
//
// 文风存在〔本书设置〕的【文风】栏（book-rules.js 的 voice），写正文时每章都发。所以这里的检查都围着「常驻」说话：
// 写进去的东西每一章都会被模型看到，未来剧情、具体人物、重话进了这一栏，害处比出现在一次讨论里大得多。
import { findMark } from './endmark.js';

export const VOICE_START = '【文风小结】';
export const VOICE_END = '【文风小结完】';
// 小结模板里写的上限；超了只提醒，不拦（作者自己写长一点也是他的事）
export const VOICE_LIMIT = 800;

/**
 * 从一条回复里取成对标记中间的小结。标记在回复哪个位置都认（开头有「好的，以下是……」也行），
 * 取最后一对：模型有时先写一版、又说「修改后如下」再写一版。没有成对的返回 null。
 */
export function summaryIn(text) {
    const source = String(text ?? '').replace(/\r\n?/g, '\n');
    const start = findMark(source, VOICE_START, { last: true });
    if (start < 0) return null;
    const from = start + VOICE_START.length;
    const end = source.indexOf(VOICE_END, from);
    if (end < 0) return null;
    const body = source.slice(from, end).trim();
    return body || null;
}

/**
 * 在对话里找最后一份小结。messages 是 [{ text, user, hidden }]，按对话顺序。
 * 跳过作者自己的消息：「文风小结」那条提示词里就写着这两个标记（告诉模型格式），不能把模板当成小结。
 * 跳过隐藏的消息：作者隐藏一条回复，就是不要它了。
 * 返回 { text, index }，index 是消息下标；没找到返回 null。
 */
export function latestSummary(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let index = list.length - 1; index >= 0; index--) {
        const message = list[index];
        if (!message || message.user || message.hidden) continue;
        const text = summaryIn(message.text);
        if (text) return { text, index };
    }
    return null;
}

// 重话：喊得越重越容易被过度执行（见 doc/craft/book_style_requirement.md「本书层里不能写的」）
const STRONG_RE = /严禁|绝不|绝对不|必须|铁律|务必/;
// 指向未来的写法：常驻的文风每章都发，写了后面的走向就等于把总纲泄给写作模型。
// 不查年份：历史文满篇年份，查了每句都中
const FUTURE_RES = [
    { re: /第[0-9０-９一二三四五六七八九十百零两]+卷/, label: '卷号' },
    { re: /后来|最终|日后|最后会|将来/, label: '以后的事' },
    { re: /从[^。！？；\n]{1,24}到[^。！？；\n]{1,24}/, label: '变化轨迹' },
    { re: /逐渐|渐渐|慢慢变|直到/, label: '变化轨迹' },
];

/** 按句子切：常见句末标点、分号和换行。保留原文（高亮时要能在原文里找到） */
export function sentencesOf(text) {
    // 句末标点留在句子里：预览高亮时要拿句子回原文里原样找
    const result = [];
    let current = '';
    for (const char of String(text ?? '')) {
        if (char === '\n') {
            result.push(current);
            current = '';
            continue;
        }
        current += char;
        if ('。！？!?；;'.includes(char)) {
            result.push(current);
            current = '';
        }
    }
    result.push(current);
    return result.map(item => item.trim()).filter(Boolean);
}

/**
 * 整合前的本地检查，只提醒不拦。names 是本书人物条目名：核心设定递归会把后面才登场的人物带进文风对话，
 * 名字进了每章都发的【文风】，等于每章提醒模型这个人；小结模板也写明了不点名人物。
 * 返回 { count, over, items: [{ sentence, reasons }] }。
 */
export function checkVoice(text, { names = [] } = {}) {
    const source = String(text ?? '').trim();
    const count = [...source.replace(/\s/g, '')].length;
    const people = [...new Set(names.map(name => String(name ?? '').trim()).filter(name => [...name].length >= 2))];
    const items = [];
    for (const sentence of sentencesOf(source)) {
        const reasons = [];
        if (STRONG_RE.test(sentence)) reasons.push('重话');
        for (const { re, label } of FUTURE_RES) {
            if (re.test(sentence) && !reasons.includes(label)) reasons.push(label);
        }
        const named = people.filter(name => sentence.includes(name));
        if (named.length) reasons.push(`点名人物：${named.join('、')}`);
        if (reasons.length) items.push({ sentence, reasons });
    }
    return { count, over: count > VOICE_LIMIT, items };
}

// 【正文要求】里明显在说口吻、腔调的词。对话、描写、叙述这类词太宽，正文要求几乎每条都会中，先不算
const VOICE_WORD_RE = /文风|口吻|语气|腔调|笔调|基调|风格|幽默|吐槽|句式|长句|短句|文笔|语感/;

function bigrams(text) {
    const chars = [...String(text ?? '').replace(/[\s\p{P}]/gu, '')];
    const set = new Set();
    for (let index = 0; index < chars.length - 1; index++) set.add(chars[index] + chars[index + 1]);
    return set;
}

/**
 * 【正文要求】里和新【文风】可能重复的行：建书时文风多半已经写进了正文要求（SETTINGS_RULE 让它收文风），
 * 整合后两处都写就是同一件事每章说两遍。只标出来让作者手删，插件不删：误标了删错是作者的正文要求。
 * 一行算疑似重复：说的是口吻类的事，或者和新文风的字面重合多（两字片段一半以上在文风里出现过）。
 * 返回 [{ index, line, reason }]，index 是第几行（从 0 起，空行也算一行，方便原样删）。
 */
export function overlapLines(write, voice) {
    const voiceGrams = bigrams(voice);
    const lines = String(write ?? '').replace(/\r\n?/g, '\n').split('\n');
    const result = [];
    lines.forEach((line, index) => {
        const text = line.trim();
        if (!text) return;
        if (VOICE_WORD_RE.test(text)) {
            result.push({ index, line, reason: '说的是口吻、文风' });
            return;
        }
        const grams = bigrams(text);
        if (grams.size < 4 || !voiceGrams.size) return;
        let shared = 0;
        for (const gram of grams) if (voiceGrams.has(gram)) shared += 1;
        if (shared / grams.size >= 0.5) result.push({ index, line, reason: '和新文风说的差不多' });
    });
    return result;
}

/** 删掉作者勾选的行（index 来自 overlapLines），其余原样拼回 */
export function dropLines(write, indexes) {
    const drop = new Set(indexes);
    return String(write ?? '').replace(/\r\n?/g, '\n').split('\n').filter((_, index) => !drop.has(index)).join('\n').trim();
}

/* ---- 整合时和参照样段逐字比对 ---- */

// 连着这么多个字和样段一样，就当是抄进来的：例句、口头禅抄进每章都发的文风，模型会照着反复写
export const COPY_MIN = 12;

/**
 * 从对话里插过的参照消息里取样段原文（voice-ref.js 的 sampleMessage 拼的格式：【样段N（…）】下一行起到下一个【…】块）。
 * messages 同 latestSummary。只看作者发出去的那几条（参照是作者插入、作者发送的）。
 */
export function sampleTexts(messages) {
    const texts = [];
    for (const message of Array.isArray(messages) ? messages : []) {
        if (!message?.user) continue;
        const text = String(message.text ?? '');
        if (!text.startsWith('【参照书】')) continue;
        for (const match of text.matchAll(/(?:^|\n)【样段\d+[^】\n]*】\n([\s\S]*?)(?=\n\n【|$)/g)) texts.push(match[1]);
    }
    return texts;
}

/** 文风里和样段连着 COPY_MIN 个字以上一样的片段（去掉空白比）。返回片段列表，按出现先后，不重复 */
export function copiedSpans(voice, sources, min = COPY_MIN) {
    const chars = [...String(voice ?? '').replace(/\s/g, '')];
    const pool = sources.map(text => String(text ?? '').replace(/\s/g, '')).filter(Boolean);
    if (!pool.length || chars.length < min) return [];
    const spans = [];
    let index = 0;
    while (index + min <= chars.length) {
        const seed = chars.slice(index, index + min).join('');
        const hit = pool.find(text => text.includes(seed));
        if (!hit) {
            index += 1;
            continue;
        }
        // 往后扩到不再一样为止，整段算一处
        let end = index + min;
        while (end < chars.length && hit.includes(chars.slice(index, end + 1).join(''))) end += 1;
        // 首尾的标点不算（去掉空白后上一句的句号会连进来），显示给作者时只留句子本身
        const span = chars.slice(index, end).join('').replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
        if ([...span].length >= min) spans.push(span);
        index = end;
    }
    return spans;
}

/* ---- 整合时让模型合并新旧文风、找正文要求里的重复（花钱，作者点了才发） ---- */

const MERGED_MARK = '〓合并后的文风〓';
const CONFLICT_MARK = '〓冲突〓';
const DUP_MARK = '〓正文要求里重复的行〓';
export const MERGE_MARKERS = [MERGED_MARK, CONFLICT_MARK, DUP_MARK];

export const MERGE_INSTRUCTIONS = `你在帮作者整理一本小说的文风说明。这份说明每章写正文时都会发给写作模型。
请求里有：现在的文风（可能是空的）、新的文风小结、本书正文要求（带行号）。
1. 把新旧两份合成一份：两边一致的合成一条；新的补充了的照新的；两边说法冲突的，照新的写进合并稿，同时在「冲突」里逐条列出两边各怎么说，让作者自己看要不要改回去。
2. 合并稿只写这本书和通用写法规范不同的写法；不写剧情走向和人物以后的变化，不点名具体人物，不写例句，不用「严禁、绝不、必须」这类重话；800 字以内。
3. 找出正文要求里和合并稿说的是同一件事的行（口吻、句子、对话写法这类），写行号。只是情节、能力、设定类的要求不算重复。`;

export const MERGE_FORMAT = `${MERGED_MARK}
（合并后的文风全文）
${CONFLICT_MARK}
每条一行，写明新旧各怎么说；没有就写「无」
${DUP_MARK}
行号，用逗号隔开；没有就写「无」`;

export function mergeRequest({ old, fresh, write }) {
    const lines = String(write ?? '').replace(/\r\n?/g, '\n').split('\n');
    return JSON.stringify({
        现在的文风: String(old ?? '').trim() || '（空）',
        新的文风小结: String(fresh ?? '').trim(),
        本书正文要求: lines.map((line, index) => (line.trim() ? `${index + 1}｜${line}` : '')).filter(Boolean).join('\n') || '（空）',
    });
}

/**
 * 读回合并结果。行号按请求里的 1 起算，换成 overlapLines 用的 0 起下标；超出范围的丢掉。
 * 没有「合并后的文风」标记时返回 null：模型没按格式写，不能拿整段回复去替换作者的文风。
 */
export function parseMerge(raw, write) {
    const text = String(raw ?? '').replace(/\r\n?/g, '\n');
    const at = findMark(text, MERGED_MARK);
    if (at < 0) return null;
    const conflictAt = findMark(text, CONFLICT_MARK);
    const dupAt = findMark(text, DUP_MARK);
    const cut = (from, ...ends) => {
        const stops = ends.filter(end => end > from);
        return text.slice(from, stops.length ? Math.min(...stops) : text.length).replace(/【完】\s*$/, '').trim();
    };
    const merged = cut(at + MERGED_MARK.length, conflictAt, dupAt);
    if (!merged) return null;
    const conflictText = conflictAt >= 0 ? cut(conflictAt + CONFLICT_MARK.length, dupAt) : '';
    const conflicts = conflictText.split('\n').map(line => line.replace(/^[-*•\d.、\s]+/, '').trim()).filter(line => line && !/^无[。.]?$/.test(line));
    const lines = String(write ?? '').replace(/\r\n?/g, '\n').split('\n');
    const dupText = dupAt >= 0 ? cut(dupAt + DUP_MARK.length) : '';
    // 空行、越界的行号丢掉：请求里空行没列，模型说的行号对不上就不算
    const dups = [...new Set([...dupText.matchAll(/\d+/g)].map(match => Number(match[0]) - 1))].filter(index => index >= 0 && index < lines.length && lines[index].trim());
    return { merged, conflicts, dups };
}
