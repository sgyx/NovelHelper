// 查原文的纯逻辑：从聊天里找出各章正文、按关键词数命中、拼请求、拆回答。不碰酒馆接口，方便单独测试。
//
// 为什么需要：定稿后旧章节会被隐藏，写作模型只看得到摘要和剧情状态。摘要丢掉的细节
// （某件道具长什么样、某句台词原话怎么说）就再也找不回来，写到后面容易前后对不上。
// 这里按作者的问题，把选中章节的原文单独发给一个模型去查，答案再由作者决定要不要插进输入框。
import { isDiscarded, leadingChapter, parseNumber, parseOutline } from './volume.js';
import { findMark } from './endmark.js';

export const LOOKUP_INSTRUCTIONS = `你负责替作者查证长篇小说已写章节的原文。请求里给出若干章原文和作者的问题。
只依据给出的原文回答：不要推测，不要补充原文没写的内容，不要按你对后续剧情的猜测作答。原文前后说法不一致时，把几处都列出来并注明章号。
先直接回答问题；再列出依据，每条逐字摘录原文一句（不超过 60 字，不要改写或拼接），注明出自第几章。原文里找不到答案的，明确写「原文没有写到」，不要编。
按下面的格式输出，省略分析和 Markdown 代码块：
【回答】
（回答正文）
【依据】
第N章：「原文摘句」`;

// 选中章节合计超过这个字数就提醒：多数模型上下文放得下，但越长越容易漏看
export const LOOKUP_WARN_CHARS = 60000;

/**
 * 本对话里每一章的正文（同一章有多版时取最后一版，也就是定稿那版）。
 * 已隐藏的旧章节要算进来 —— 查原文就是为了它们；但真正的系统消息（旁白、注释，带 extra.type）不算。
 * 排纲回复的开头也可能是「第N章」，按章节卡格式认出来的跳过。
 */
export function chapterSources(chat, textOf = message => message.mes) {
    const byNumber = new Map();
    chat.forEach((message, index) => {
        if (!message || message.is_user) return;
        if (message.is_system && message.extra?.type) return;
        // 不建分支回退时作废的旧章：查原文要的是现在这条故事线上的正文
        if (isDiscarded(message)) return;
        const text = String(textOf(message) ?? '').trim();
        if (!text || parseOutline(text).cards.length) return;
        const number = leadingChapter(text);
        if (number === null) return;
        byNumber.set(number, { number, text, index, hidden: Boolean(message.is_system), chars: [...text].length });
    });
    return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/** 关键词拆分：空格、逗号、顿号都算分隔。 */
export function splitKeywords(input) {
    return [...new Set(String(input ?? '').split(/[\s,，、;；]+/).map(word => word.trim()).filter(Boolean))];
}

/** 每个关键词在正文里出现的次数之和。 */
export function keywordHits(text, keywords) {
    const source = String(text ?? '');
    return keywords.reduce((sum, word) => sum + source.split(word).length - 1, 0);
}

/**
 * 按关键词预选章节：命中次数多的优先，合计不超过 budget 字（至少选一章）。
 * 不全选命中的章：主角名这类词每章都命中，全选等于把整卷原文发出去。
 */
export function pickByKeywords(sources, keywords, budget = LOOKUP_WARN_CHARS, counted = null) {
    if (!keywords.length) return new Set();
    // counted：调用方已经数好的各章命中次数（章号 → 次数）。查原文弹窗要显示每章命中几次，数一遍两处共用
    const ranked = sources.map(source => ({ source, hits: counted?.get(source.number) ?? keywordHits(source.text, keywords) }))
        .filter(item => item.hits > 0)
        .sort((a, b) => b.hits - a.hits || a.source.number - b.source.number);
    const picked = new Set();
    let total = 0;
    for (const { source } of ranked) {
        if (picked.size && total + source.chars > budget) continue;
        picked.add(source.number);
        total += source.chars;
    }
    return picked;
}

export function buildLookupRequest(question, sources) {
    return JSON.stringify({
        问题: question,
        章节原文: sources.map(source => ({ 章: `第${source.number}章`, 正文: source.text })),
    });
}

/**
 * 拆回答：【依据】下面每行「第N章：「摘句」」。认不出章号的依据也留着（number = null），
 * 核对时就在全部选中的章里找。
 */
export function splitLookup(response) {
    const text = String(response ?? '').replace(/^```[^\n]*\n|\n```\s*$/g, '').trim();
    const basisAt = findMark(text, '【依据】', { last: true });
    const answerAt = text.indexOf('【回答】');
    const answer = (basisAt >= 0 ? text.slice(0, basisAt) : text).replace(answerAt >= 0 ? '【回答】' : '', '').trim();
    const quotes = [];
    if (basisAt >= 0) {
        for (const raw of text.slice(basisAt + 4).split('\n')) {
            const line = raw.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim();
            if (!line) continue;
            const match = line.match(/^第\s*([\d零〇一二三四五六七八九十百千两]+)\s*章\s*[：:｜|]?\s*(.+)$/);
            const quote = (match ? match[2] : line).trim().replace(/^[「“"『]+|[」”"』]+$/g, '').trim();
            if (quote) quotes.push({ number: match ? parseNumber(match[1]) : null, quote });
        }
    }
    return { answer, quotes };
}

/** 插进输入框的文字。写明来历和用法：不说的话写作模型可能把它当成本章要写的情节。 */
export function lookupNote(question, answer) {
    return `【原文查证】以下是从已写章节原文里查到的细节，只用来保持前后一致，不是本章要写的情节，也不要整段照搬。
问：${question}
答：${answer}`;
}
