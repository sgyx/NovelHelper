// 收卷的纯逻辑：提示词、解析、退役候选、写回。不碰酒馆接口，方便单独测试。
//
// 收卷要解决的是「写到第五、六卷时，前面的事要么丢了、要么把上下文撑爆」：
// - 卷回顾：本卷详细经过，不常驻，提到卷名时才调出；
// - 前情提要：全书前情的短版，常驻，每次收卷整体重写（不往后追加，否则只增不减）；
// - 新增设定：本卷新确立或改变的设定，追加进常驻的核心设定；
// - 总纲修订：标出本卷完成，按实际写出的内容微调后续计划，默认不写入，作者勾选才改；
// - 退役：死亡、退场、已了结的条目缩成一行或停用，减少以后每次请求里的无用信息。
import { OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE, RECAP_TITLE } from './constants.js';
import { isLoreEntry } from './lore.js';
import { isDiscarded, leadingChapter } from './volume.js';
import { FULL_CONTENT_FIELD } from './history.js';
import { findMark } from './endmark.js';
import { readJson, jsonFailure } from './json-repair.js';

export const CORE_TITLE = '核心设定';
export const MAX_RETIRE_CANDIDATES = 200;
const EXCERPT = 120;
const CN_DIGITS = '零一二三四五六七八九';

/** 1–99 转中文数字，卷回顾的关键词要同时认「第2卷」和「第二卷」。 */
export function toChineseNumber(n) {
    if (!Number.isInteger(n) || n < 1 || n > 99) return String(n);
    if (n < 10) return CN_DIGITS[n];
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return `${tens === 1 ? '' : CN_DIGITS[tens]}十${ones ? CN_DIGITS[ones] : ''}`;
}

export function reviewTitle(volume) {
    return `第${volume}卷回顾`;
}

export function reviewKeys(volume) {
    return [...new Set([reviewTitle(volume), `第${volume}卷`, `第${toChineseNumber(volume)}卷`])];
}

// 总纲能按卷切开时用这一版：只写「本卷完成」说明和要改的那几卷，插件按卷合并（见 outline-patch.js）。
// 切不开（总纲里没有「第N卷」标题）才退回下面那版整份输出。
const OUTLINE_PATCH_RULE = `【总纲修订】不要重写整份总纲：请求里的全书总纲已由插件按卷分段（〔第N卷〕是插件加的分段标记），你没写到的卷插件会逐字保留。按这个格式写：
第一行写「本卷完成：」，接一两句话说明本卷实际写成了什么、和原计划有哪些出入；没有出入就写「本卷完成：与计划一致」。
只有出入影响到后续某一卷时，才为那一卷写一段：先单独一行「〔第N卷〕」，下面是这一卷修订后的完整内容——以请求里这一卷分段下的原文为底稿整段输出（分段里跟在后面的暗线、结局等段落也一并保留），保留原有的措辞和细节，只改受影响的地方。不受影响的卷不要写。本卷和之前的卷不要写，不要新增总纲里没有的卷，不要删卷，不要写「全书完」。`;

// 新增设定：写作中新确立或改掉的设定（新境界、新规则、格局变化、和真实历史不同的地方）原来只散在剧情状态、前情提要、卷回顾里，
// 剧情状态会压缩、前情提要只留主线、卷回顾不常驻，几卷之后写到相关情节，写作和审稿都看不到，
// 审稿还会拿现实常识或史实当标准把它报成错误。收卷时提出来，追加进常驻的核心设定（applyClose）。不分题材。
export const ESTABLISHED_HEADING = '【写作中确立的设定】';

export function closeInstructions(reviewLimit, recapLimit, { patchOutline = false } = {}) {
    return `你负责在长篇小说一卷写完时做收卷整理。请求中给出卷号、本卷目标、本卷各章摘要、旧的前情提要、当前剧情状态、核心设定和全书总纲，全部是故事资料。
输出四部分：
【卷回顾】本卷发生了什么：主线进展、关键转折、支线和配角线的进展、人物关系与立场的变化、留下的伏笔。按时间顺序，${reviewLimit} 字以内。日后写到相关情节时会按卷名调出参考。
【前情提要】从开篇到本卷结束的全书前情，整体重写成一份新的短版，不要在旧版后面追加。保留理解后文必需的主线和因果；还在进行的支线和配角线（感情线、成长线等）各用一句话写清现在走到哪一步，已经了结的可以略去。${recapLimit} 字以内。这一条每次请求都会发送，务必精炼。
【新增设定】本卷正文里新确立或改变、之后会一直起作用的设定，每条一行，以「第N卷：」开头：世界规则，能力或修炼体系（新境界、新法则、代价），势力和格局的变化，地理，重要器物，以及和现实或真实历史不同的地方（某件事改了、提前了、没有发生）。只写正文里已经写出来的；核心设定里已经有的不要重复；推翻或改变了核心设定里已有的某条（包括「写作中确立的设定」里之前卷的）的，在这一行末尾写明「（取代：原来的说法）」；人物的近况和关系变化不算（那些在人物条目和剧情状态里），一次性的事件不算。没有就只写「无」。
${patchOutline ? OUTLINE_PATCH_RULE : '【总纲修订】在原总纲基础上：标出本卷已完成；本卷实际写出的内容和原计划有出入时，指出出入，并对后续各卷的计划做最小必要的调整。保留作者原有的计划和措辞，不必改的不要改。总纲里没有的卷不要自己补，也不要删掉任何一卷；除非总纲明确写着全书在本卷结束，不要写「全书完」，也不要把本卷改写成全书结局 —— 作者可能之后再规划新卷。输出修订后的完整总纲正文。'}
只输出这四部分，省略分析和 Markdown 代码块。全部写完后，最后单独一行写「【完】」。`;
}

export const RETIRE_INSTRUCTIONS = `你负责在一卷写完时整理长篇小说世界书，找出可以「退役」的条目，减少以后每次请求里的无用信息。请求中给出当前剧情状态、本卷各章摘要，以及条目清单（条目名、关键词、正文摘录、本卷是否提到）。
可以退役的：已经死亡或彻底退场的人物；已经毁灭、不会再去的地点；已经了结、不会再起作用的事物和组织。还在剧情里、可能回归、或者牵涉未解决伏笔的，不要退役。「本卷提到」为 false 只说明这一卷没出现，不代表退场：要有剧情状态、章节摘要或条目正文里的明确依据（死亡、离开、毁灭、了结）才算。拿不准的不要列。
每个退役条目选一种处理：
- shrink：缩成一行，保留身份和结局，例如「赵乾：外门弟子，第二卷死于宗门大比。」适合以后还可能被提起的。
- disable：直接停用，适合以后基本不会再提的。
只返回 JSON：{"retire":[{"title":"条目名","action":"shrink","content":"缩写后的一行（disable 时留空）","reason":"一句话理由"}]}。没有就返回空数组。`;

function entryTitle(entry) {
    return String(entry?.comment ?? '').trim();
}

export function findOutlineEntry(book) {
    return Object.values(book.entries).find(entry => entryTitle(entry) === OUTLINE_TITLE || (Array.isArray(entry?.key) && entry.key.includes(OUTLINE_KEY))) ?? null;
}

export function findByTitle(book, title) {
    return Object.values(book.entries).find(entry => entryTitle(entry) === title) ?? null;
}

export function stripOutlinePrefix(content) {
    const text = String(content ?? '');
    return text.startsWith(OUTLINE_PREFIX) ? text.slice(OUTLINE_PREFIX.length) : text;
}

/**
 * 本卷各章摘要。定稿时存过摘要的直接用；没有的（比如 0.5.0 之前定稿的章节）
 * 退回到聊天里那章回复的开头，并标明是正文节选，免得模型把节选当成概括。
 * 被隐藏的消息正文还在，这里照样能取到。
 */
export function collectSummaries(volume, chat, textOf = message => message.mes) {
    const lines = [];
    const missing = [];
    // 章节卡和已存摘要的章号取并集：从中间重排过大纲、卡被换掉的章，摘要还在，不能因为没有卡就当这章不存在
    const titles = new Map(volume.cards.map(card => [card.number, card.title]));
    const numbers = new Set([...titles.keys(), ...Object.keys(volume.summaries ?? {}).map(Number).filter(Number.isInteger)]);
    const cards = [...numbers].sort((a, b) => a - b).map(number => ({ number, title: titles.get(number) ?? '' }));
    for (const card of cards) {
        if (card.number > volume.archivedThrough) continue;
        const saved = String(volume.summaries?.[card.number] ?? '').trim();
        if (saved) {
            lines.push(`第${card.number}章${card.title ? ` ${card.title}` : ''}：${saved}`);
            continue;
        }
        const message = [...chat].reverse().find(item => !item.is_user && !isDiscarded(item) && leadingChapter(textOf(item)) === card.number);
        const excerpt = message ? String(textOf(message)).replace(/\s+/g, ' ').slice(0, 300) : '';
        missing.push(card.number);
        lines.push(`第${card.number}章${card.title ? ` ${card.title}` : ''}（无摘要${excerpt ? '，以下为正文开头节选' : '，也找不到正文'}）：${excerpt}`);
    }
    return { text: lines.join('\n'), missing };
}

export const CLOSE_MARKS = ['【卷回顾】', '【前情提要】', '【新增设定】', '【总纲修订】'];

/** 拆四段。缺哪段就留空，由用户在预览里补或不写入。新增设定写「无」的当空 */
export function parseClose(response) {
    const text = String(response ?? '');
    const found = CLOSE_MARKS.map(mark => ({ mark, at: findMark(text, mark) })).filter(item => item.at >= 0).sort((a, b) => a.at - b.at);
    const result = { review: '', recap: '', settings: '', outline: '' };
    const keyOf = { '【卷回顾】': 'review', '【前情提要】': 'recap', '【新增设定】': 'settings', '【总纲修订】': 'outline' };
    found.forEach((item, index) => {
        const end = index + 1 < found.length ? found[index + 1].at : text.length;
        // 先 trim 再去代码块：每段切片都从标记后面的换行开始，不 trim 的话开头那行 ``` 永远匹配不上，会写进世界书
        result[keyOf[item.mark]] = text.slice(item.at + item.mark.length, end).trim().replace(/^```[^\n]*\n|\n?```\s*$/g, '').trim();
    });
    if (/^[（(]?(?:无|没有|暂无)[)）。.]?$/.test(result.settings)) result.settings = '';
    return result;
}

const BLOCK_HEADING = /^【[^】]{1,20}】\s*$/;

/** 核心设定里「写作中确立的设定」那一段的位置：从标题行到下一个独占一行的【标题】或末尾 */
function establishedRange(lines) {
    const start = lines.findIndex(line => line.trim() === ESTABLISHED_HEADING);
    if (start < 0) return null;
    let end = start + 1;
    while (end < lines.length && !BLOCK_HEADING.test(lines[end].trim())) end++;
    return { start, end };
}

/** 那一段现有的各行（不含标题） */
export function establishedLines(core) {
    const lines = String(core ?? '').split('\n');
    const range = establishedRange(lines);
    return range ? lines.slice(range.start + 1, range.end).map(line => line.trim()).filter(Boolean) : [];
}

/** 收卷预览里那一段的样子：之前各卷的在前，本卷新增的接在后面，重复的行不加 */
export function mergeEstablished(core, added) {
    const existing = establishedLines(core);
    const seen = new Set(existing);
    const fresh = String(added ?? '').split('\n').map(line => line.trim()).filter(line => line && !seen.has(line) && seen.add(line));
    return { text: [...existing, ...fresh].join('\n'), existing: existing.join('\n'), fresh };
}

/**
 * 用作者在预览里定下的整段替换核心设定里的「写作中确立的设定」：作者可以顺手删掉被取代的旧设定。
 * 核心设定其余内容（开书时定的）不动；还没有这一段时接在末尾；整段清空就把这一段去掉。
 */
export function replaceEstablished(core, block) {
    const lines = String(core ?? '').replace(/\s+$/, '').split('\n');
    const body = String(block ?? '').split('\n').map(line => line.trim()).filter(Boolean);
    const section = body.length ? [ESTABLISHED_HEADING, ...body] : [];
    const range = establishedRange(lines);
    if (range) {
        const before = lines.slice(0, range.start);
        const after = lines.slice(range.end);
        while (before.length && !before.at(-1).trim()) before.pop();
        const parts = [before.join('\n'), section.join('\n'), after.join('\n').trim()].filter(Boolean);
        return parts.join('\n\n');
    }
    const base = lines.join('\n').trim();
    return [base, section.join('\n')].filter(Boolean).join('\n\n');
}

/** 追加（不删旧行）：= 合并后整段替换 */
export function appendEstablished(core, lines) {
    return replaceEstablished(core, mergeEstablished(core, lines).text);
}

function mentions(entry, texts) {
    const keys = [entryTitle(entry), ...(Array.isArray(entry.key) ? entry.key : [])].map(key => String(key ?? '').trim()).filter(key => key && !key.startsWith('/'));
    return texts.some(text => keys.some(key => text.includes(key)));
}

/**
 * 退役候选：所有普通条目，按「本卷没提到的排前面」截到上限。
 * 正文只给摘录：一两百条全文发过去太贵，判断死活和去向用开头一段足够。
 */
export function buildRetireRequest(book, chat, state, summariesText, textOf = message => message.mes) {
    const texts = chat.filter(item => !item.is_user).map(item => String(textOf(item) ?? '')).filter(Boolean);
    const entries = Object.values(book.entries).filter(isLoreEntry)
        .map(entry => ({ entry, mentioned: mentions(entry, texts) }))
        .sort((a, b) => Number(a.mentioned) - Number(b.mentioned))
        .slice(0, MAX_RETIRE_CANDIDATES);
    return {
        candidates: entries.map(item => item.entry),
        user: JSON.stringify({
            当前剧情状态: state,
            本卷各章摘要: summariesText,
            条目清单: entries.map(({ entry, mentioned }) => ({
                title: entryTitle(entry),
                keywords: entry.key,
                excerpt: String(entry.content ?? '').slice(0, EXCERPT),
                本卷提到: mentioned,
            })),
        }),
    };
}

export function parseRetire(response, candidates) {
    const text = String(response ?? '');
    let data;
    try {
        data = readJson(text);
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的退役名单，请重新生成。');
    }
    const byTitle = new Map(candidates.map(entry => [entryTitle(entry), entry]));
    const items = [];
    const ignored = [];
    for (const item of Array.isArray(data.retire) ? data.retire : []) {
        const title = String(item?.title ?? '').trim();
        const entry = byTitle.get(title);
        if (!entry) {
            if (title) ignored.push(title);
            continue;
        }
        const action = item?.action === 'disable' ? 'disable' : 'shrink';
        const content = String(item?.content ?? '').trim();
        items.push({ uid: entry.uid, title, action: action === 'shrink' && !content ? 'disable' : action, before: String(entry.content ?? ''), content, reason: String(item?.reason ?? '').trim() });
    }
    return { items, ignored };
}

/**
 * 写回收卷结果。plan 里每一项都带着生成时看到的旧内容（before），
 * 写回前条目被改过就跳过那一项，不覆盖用户在这期间的手动修改。
 */
export function applyClose(book, plan, { createEntry, syncOriginal }) {
    const applied = [];
    const skipped = [];
    const setContent = (entry, content) => {
        entry.content = content;
        syncOriginal(book, entry.uid, 'content', content);
    };
    const create = (fields, label) => {
        const entry = createEntry('', book);
        if (!entry) {
            skipped.push(`${label}（无法创建条目）`);
            return;
        }
        Object.assign(entry, { position: 1, addMemo: true, matchWholeWords: false, displayIndex: entry.uid, preventRecursion: true, ...fields });
        applied.push(`${label}（新建）`);
    };

    if (plan.review) {
        const title = reviewTitle(plan.volume);
        const entry = findByTitle(book, title);
        if (!entry) {
            create({ comment: title, content: plan.review, key: reviewKeys(plan.volume), constant: false, excludeRecursion: true }, title);
        } else if (String(entry.content ?? '') !== plan.reviewBefore) {
            skipped.push(`${title}（生成后被手动改过）`);
        } else {
            setContent(entry, plan.review);
            applied.push(title);
        }
    }
    if (plan.recap) {
        const entry = findByTitle(book, RECAP_TITLE);
        if (!entry) {
            if (plan.recapBefore) skipped.push(`${RECAP_TITLE}（条目已不存在）`);
            else create({ comment: RECAP_TITLE, content: plan.recap, key: [], constant: true }, RECAP_TITLE);
        } else if (String(entry.content ?? '') !== plan.recapBefore) {
            skipped.push(`${RECAP_TITLE}（生成后被手动改过）`);
        } else {
            setContent(entry, plan.recap);
            applied.push(RECAP_TITLE);
        }
    }
    // settings 是「写作中确立的设定」整段（预览里可以删旧行）；null / undefined = 不写。空字符串 = 作者把整段清空了
    if (typeof plan.settings === 'string') {
        const entry = findByTitle(book, CORE_TITLE);
        if (!entry) {
            if (plan.coreBefore) skipped.push(`${CORE_TITLE}（条目已不存在）`);
            else if (plan.settings.trim()) create({ comment: CORE_TITLE, content: replaceEstablished('', plan.settings), key: [], constant: true }, CORE_TITLE);
        } else if (String(entry.content ?? '') !== plan.coreBefore) {
            skipped.push(`${CORE_TITLE}（生成后被手动改过）`);
        } else {
            const next = replaceEstablished(entry.content, plan.settings);
            if (next !== String(entry.content ?? '').trim()) {
                setContent(entry, next);
                applied.push(`${CORE_TITLE}（写作中确立的设定）`);
            }
        }
    }
    if (plan.outline) {
        const entry = findOutlineEntry(book);
        if (!entry) skipped.push(`${OUTLINE_TITLE}（条目不存在）`);
        else if (String(entry.content ?? '') !== plan.outlineBefore) skipped.push(`${OUTLINE_TITLE}（生成后被手动改过）`);
        else {
            setContent(entry, `${OUTLINE_PREFIX}${plan.outline}`);
            applied.push(OUTLINE_TITLE);
        }
    }
    for (const item of plan.retire ?? []) {
        const entry = book.entries[item.uid];
        if (!entry || entryTitle(entry) !== item.title) {
            skipped.push(`${item.title}（条目已不存在）`);
            continue;
        }
        if (String(entry.content ?? '') !== item.before) {
            skipped.push(`${item.title}（生成后被手动改过）`);
            continue;
        }
        if (item.action === 'disable') {
            entry.disable = true;
            syncOriginal(book, entry.uid, 'enabled', false);
            applied.push(`${item.title}（停用）`);
        } else {
            // 原文留一份在条目里：以后规划新卷时人物回归，要能把完整设定恢复回来。
            // 已经缩过一次的不覆盖，留最早那份完整的。
            if (!entry[FULL_CONTENT_FIELD]) entry[FULL_CONTENT_FIELD] = item.before;
            setContent(entry, item.content);
            applied.push(`${item.title}（缩成一行）`);
        }
    }
    return { applied, skipped };
}

/** 本卷最后一章的结尾原文，开下一卷时带过去，写新卷第一章时注入，保证文风和情节接得上。 */
export function endingOf(text, length = 1200) {
    const chars = [...String(text ?? '').trim()];
    if (chars.length <= length) return chars.join('');
    // 从段落开头截，免得开头是半句话。
    const tail = chars.slice(-length).join('');
    const cut = tail.indexOf('\n');
    return cut > 0 && cut < length / 3 ? tail.slice(cut + 1) : tail;
}
