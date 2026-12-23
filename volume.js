// 本卷大纲与写作进度。存在卷对话自己的 chat_metadata 里：一卷一个对话，大纲天然跟着这一卷走，
// 也不占世界书。每次请求只注入「当前章 + 后两章预告」，不依赖大纲那条消息还在不在上下文里。

import { cardWords, countChars, lengthRule, parseWords } from './wordcount.js';
import { activeFactor, readCalibration, recordSamples, toldWords, writerCard } from './length-calibration.js';
import { OUTLINE_KEY } from './constants.js';
import { getLimit, getSettings, lengthCalibrationOn, pluginOn } from './settings.js';
import { isChapterRequest, tailRule } from './archive-tail.js';
import { voiceBlock, writeRulesBlock } from './book-rules.js';
import { writeThreadsBlock } from './threads.js';

export const VOLUME_KEY = 'novel_writing_workflow';
export const INJECT_KEY = 'novel-writing-workflow-outline';
// 只交给酒馆世界书扫描、不发给模型的那一份注入，见 scanText
export const SCAN_INJECT_KEY = 'novel-writing-workflow-scan';
// 文风放深度 2 时单独用的注入键（设置里「文风放在哪」）。深度 1 时【文风】并在本卷注入里，这个键是空的
export const VOICE_INJECT_KEY = 'novel-writing-workflow-voice';
const FIELDS = [
    ['承接', 'carry'],
    ['必达', 'must'],
    // 「重场与目标字数」（旧模板）也含「字数」，要让它先匹配到重场
    ['重场', 'scene'],
    ['字数', 'words'],
    ['收章', 'end'],
    // 本章推进哪几条故事线（threads.js）。可空：没有故事线表的书、只推主线的章都不写
    ['线索', 'thread'],
];
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000 };
const NUMBER = '[\\d零〇一二三四五六七八九十百千两]+';

/** 「第十二章」「第 12 章」里的数字。认不出返回 null。 */
export function parseNumber(text) {
    const raw = String(text ?? '').trim();
    if (/^\d+$/.test(raw)) return Number(raw);
    if (!raw || [...raw].some(char => !(char in DIGITS) && !(char in UNITS))) return null;
    let total = 0;
    let digit = 0;
    for (const char of raw) {
        if (char in DIGITS) digit = DIGITS[char];
        else {
            // 「十二」开头省略了「一」。
            total += (digit || 1) * UNITS[char];
            digit = 0;
        }
    }
    return total + digit;
}

// 不建分支回退时，回退点之后的旧消息还留在这个对话里，只是隐藏了。打上这个标记：
// 导出 txt、查原文、攒章定稿取正文、收卷找正文节选都跳过它们，不然新写到第 7 章时，旧的第 8～10 章会被当成现在的正文。
// 只靠「隐藏」区分不了：定稿也会隐藏旧章节，而那些正文是要算的
export const DISCARDED_FLAG = 'novel_discarded';

export function isDiscarded(message) {
    return Boolean(message?.extra?.[DISCARDED_FLAG]);
}

/** 文本里最后一个「第N章」的章号，用来认「第二卷第7章」这类写法里的章。 */
export function chapterNumberIn(text) {
    const matches = [...String(text ?? '').matchAll(new RegExp(`第\\s*(${NUMBER})\\s*章`, 'g'))];
    return matches.length ? parseNumber(matches.at(-1)[1]) : null;
}

export function volumeNumberIn(text) {
    const match = String(text ?? '').match(new RegExp(`第\\s*(${NUMBER})\\s*卷`));
    return match ? parseNumber(match[1]) : null;
}

// 「第7章」后面紧跟这些字的是在说这一章（「第7章的节奏有点赶」「第7章写得不错」），不是标题。
// 只收虚词和标点：「第7章中秋」这种不带分隔的真标题宁可认成标题，漏认正文比把讨论当正文代价大
const NOT_TITLE_NEXT = /^[的得了是也还都就写，,。、？?！!]/;
// 句号不会出现在标题里；问号、叹号标题里也有（「第7章 你是谁？」），但那时「章」后面总有空格或冒号隔开，
// 「第7章有什么问题？」这种紧贴着的才是在提问
const FULL_STOP = /。/;
const EXCLAIM = /[？?！!]/;
const TITLE_GAP = /^[\s:：*、.．-]/;
const CLOSE_BRACKET = /^[】」』》〗\]）)]/;
// 空行、分隔线（---、***、===）不算行：模型常在开场白和标题之间隔一条分隔线，算进三行里标题就落到第四行了
const BLANK_OR_RULE = /^\s*(?:(?:[-*_=]\s*){3,})?$/;
// 只有标签的行（<status>、</div>）也不算：预设要求的状态栏外壳，正则没去掉时常剩下这种行。只认 ASCII 标签名，「<系统提示>」是正文
const TAG_ONLY = /^\s*(?:<\/?[a-zA-Z][\w-]*(?:\s[^<>]*)?\/?>\s*)+$/;
// 代码块连同里面的内容都不算：有的预设把状态栏写在 ``` 里
const FENCE = /^\s*```/;
// 标题外面包一层括号（【第1章】、「第一章」、《第1章 章名》）是模型常见写法
const OPEN_BRACKET = '[【「『《〖\\[（(]?';
// 后面紧跟「｜」的是章节卡（「第13章｜大比开幕」），不是正文标题：排纲回复的第三行常常就是第一张卡
const HEADING_RE = new RegExp(`^\\s*(?:#{1,6}\\s*)?(?:\\*\\*)?\\s*${OPEN_BRACKET}\\s*(?:第\\s*${NUMBER}\\s*卷\\s*)?第\\s*(${NUMBER})\\s*章(?!\\s*[】」』》〗\\]）)]?\\s*[｜|])`);

/** 前 limit 个算数的行 { line, offset }（offset 是这一行在原文里的起点）。整条正文可能上万字、整段对话逐条都要认，凑够就停 */
function meaningfulLines(text, limit) {
    const lines = [];
    let offset = 0;
    let fenced = false;
    for (const line of text.split('\n')) {
        const start = offset;
        offset += line.length + 1;
        if (FENCE.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced || BLANK_OR_RULE.test(line) || TAG_ONLY.test(line)) continue;
        lines.push({ line, offset: start });
        if (lines.length === limit) break;
    }
    return lines;
}

/**
 * 以「第N章」开头的一行像不像标题，像就返回章号。
 * loose：已经知道这条回复是正文（回的是写正文的指令），只拦虚词（在聊这一章）和章节卡，句号、问号叹号、长度放宽到 80 字
 * （模型常把标题和第一句写在同一行）。
 */
function headingNumber(line, loose = false) {
    const match = line.match(HEADING_RE);
    if (!match) return null;
    const rest = line.slice(match[0].length);
    // 括号收尾（「【第7章】你是谁？」）本身就把章号和后文隔开了；虚词照样看括号后面（「【第7章】的节奏」仍是聊天）
    const closed = CLOSE_BRACKET.test(rest);
    const after = closed ? rest.slice(1) : rest;
    const plain = line.replace(/[*#]/g, '').trim();
    if (NOT_TITLE_NEXT.test(after)) return null;
    if (loose) return [...plain].length > 80 ? null : parseNumber(match[1]);
    if (FULL_STOP.test(plain) || [...plain].length > 50) return null;
    if (EXCLAIM.test(plain) && rest && !closed && !TITLE_GAP.test(rest)) return null;
    return parseNumber(match[1]);
}

/**
 * 回复开头是不是章节标题（允许 Markdown 标题、加粗、括号、「第二卷」前缀）。返回章号或 null。
 * 只看前三个算数的行（空行、分隔线、只有标签的行、代码块不算）里第一个以「第N章」开头的行，而且这一行得像标题：
 * 短、没有句末标点、「章」后面不是「的」这类虚词。
 * 不这样卡的话，聊天里一句「第7章有点赶……」会被当成第 7 章的一个版本，定稿时把真正的正文藏掉。
 * 回的是写正文指令的回复，textfilter.js 的 messageText 会先用 chapterReplyText 放宽着认、把标题挪到第一行，再交给这里。
 */
export function leadingChapter(text) {
    for (const { line } of meaningfulLines(String(text ?? ''), 3)) {
        if (HEADING_RE.test(line)) return headingNumber(line);
    }
    return null;
}

// 写正文指令的回复里，标题可以在前多少个算数的行里（前面是预设的状态栏、小总结、开场白）
export const LOOSE_LINES = 15;
// 没写标题时按指令补章号，正文至少要有这么多字：几句话的回复多半是拒绝或报错，不是正文
const MIN_BODY_CHARS = 200;
const NAMED_CHAPTER = new RegExp(`(?:第\\s*${NUMBER}\\s*卷\\s*)?第\\s*${NUMBER}\\s*章`);

/**
 * 写正文指令（写本章、压缩、扩写、按意见修改）的回复：把「页面上看到的正文」整理成第一行就是章号标题。
 * - 标题在前 LOOSE_LINES 行里就认（放宽的标题规则），标题前面的东西去掉：那是预设的状态栏、开场白这类没被正则去掉的前缀，
 *   不该算进定稿正文、导出和字数；前缀比后面的正文还长就不认（不像前缀）。标题本身过不了严格规则（带句号、太长）的，前面补一行「第N章」。
 * - 没有标题、正文又够长的，按指令补一行「第N章」：指令第一句里写了章号的（写本章、压缩、扩写）用它，
 *   第一句说「本章」「上面」的（按意见修改）用 previous（指令之前最近一章）。
 * 不是写正文指令的回复原样返回：聊天、审稿意见照旧只按 leadingChapter 的严格规则认。
 * 只在拿到的文字上整理，不改聊天记录。
 */
export function chapterReplyText(text, instruction, previous = null) {
    const raw = String(text ?? '');
    if (!isChapterRequest(instruction)) return raw;
    for (const { line, offset } of meaningfulLines(raw, LOOSE_LINES)) {
        if (!HEADING_RE.test(line)) continue;
        const number = headingNumber(line, true);
        const body = raw.slice(offset);
        if (number === null || offset > body.length) break;
        return headingNumber(line) === null ? `第${number}章\n\n${body}` : body;
    }
    if (countChars(raw) < MIN_BODY_CHARS) return raw;
    const first = String(instruction).split('。')[0];
    let named = first.match(NAMED_CHAPTER)?.[0].replace(/\s+/g, '') ?? null;
    if (!named && /本章|上面/.test(first)) {
        // previous 可以是函数：往回找上一章要过正则，只在真用得到时才算
        const number = typeof previous === 'function' ? previous() : previous;
        if (number !== null && number !== undefined) named = `第${number}章`;
    }
    return named ? `${named}\n\n${raw.replace(/^(?:[ \t]*\r?\n)+/, '')}` : raw;
}

/**
 * 给正文补上章号标题（手动「记为写完」时用）。开头几行里已有认得出的章号标题（章号写错了）就换掉那一行，否则加在最前面。
 * 为什么要改消息本身而不是另记一个「这条是第几章」：整理、导出、查原文、审稿、写下一章带前文都靠 leadingChapter 从正文认章，
 * 只改进度的话这些地方还是找不到这一章。
 * 只去掉开头的空行，不 trimStart：第一行常有全角缩进，trimStart 会连它一起去掉。
 */
export function withChapterHeading(text, heading) {
    const raw = String(text ?? '');
    for (const { line, offset } of meaningfulLines(raw, 3)) {
        if (headingNumber(line) !== null) return `${raw.slice(0, offset)}${heading}${raw.slice(offset + line.length)}`;
    }
    return `${heading}\n\n${raw.replace(/^(?:[ \t]*\r?\n)+/, '')}`;
}

function cleanLine(line) {
    return line.replace(/\*\*/g, '').replace(/^\s*(?:#{1,6}|[-*•>]|\d+[.、])\s*/, '').trim();
}

// 章节卡前面的几栏。本卷目标只取一行（旧行为）；写法和安排可以写好几行，一直读到下一栏或第一张卡
const HEAD_FIELDS = [
    ['本卷目标', 'goal'],
    ['本卷写法', 'style'],
    ['本卷安排', 'arrange'],
    ['暂留', 'hold'],
];
const HEAD_LABELS = HEAD_FIELDS.map(([label]) => label).join('|');
// 带【】的照认；不带括号的要紧跟分隔符或空格，免得「本卷安排得很紧」这种句子被当成栏目
const HEAD_RE = new RegExp(`^(?:【(${HEAD_LABELS})】|(${HEAD_LABELS})(?=[\\s｜|:：]))\\s*[｜|:：]?\\s*(.*)$`);
const EMPTY_HEAD = /^(?:无|没有|暂无)[。.]?$/;

/**
 * 把排纲回复解析成章节卡。格式按「开卷排纲」模板约定，但对模型常见的走样宽容：
 * Markdown 标题、加粗、全角/半角分隔符、「必达事件」这类加长的字段名都认。
 * 一张卡至少要有章号和「必达」，否则不算（防止把正文里提到的「第三章」当成卡）。
 */
export function parseOutline(text) {
    const rawLines = String(text ?? '').split('\n');
    const lines = rawLines.map(cleanLine);
    const cards = [];
    const head = { goal: '', style: [], arrange: [] };
    let headField = null;
    let current = null;
    let lastField = null;
    const headRe = new RegExp(`^第\\s*(${NUMBER})\\s*章\\s*(?:[｜|:：\\s]\\s*(.*))?$`);
    const isField = line => {
        const field = line.match(/^([^｜|:：]{1,10})[｜|:：]/);
        return Boolean(field && FIELDS.some(([label]) => field[1].includes(label)));
    };
    // 【本卷安排】里常有「第3章：主线节点……」这种行，长得和卡头一样。
    // 只有后面几行里紧跟着承接、必达这类字段的，才是真的卡头
    const isCardHead = index => {
        for (let next = index + 1; next < Math.min(lines.length, index + 4); next++) {
            if (!lines[next]) continue;
            return isField(lines[next]);
        }
        return false;
    };
    lines.forEach((line, index) => {
        if (!line) {
            // 空行结束字段续写：否则大纲后面的「以上供参考」之类会被拼进最后一章的收章。
            lastField = null;
            return;
        }
        if (!current) {
            const headMatch = line.match(HEAD_RE);
            if (headMatch) {
                const label = headMatch[1] ?? headMatch[2];
                headField = HEAD_FIELDS.find(([name]) => name === label)[1];
                const value = headMatch[3].trim();
                if (headField === 'goal') {
                    head.goal = value;
                    headField = null;
                } else if (headField !== 'hold' && value) {
                    head[headField].push(value);
                }
                return;
            }
        }
        const cardHead = line.match(headRe);
        if (cardHead && parseNumber(cardHead[1]) !== null && (current || !headField || isCardHead(index))) {
            current = { number: parseNumber(cardHead[1]), title: (cardHead[2] ?? '').trim(), carry: '', must: '', scene: '', words: '', end: '', thread: '' };
            cards.push(current);
            lastField = null;
            headField = null;
            return;
        }
        if (!current) {
            // 写法、安排的续行保留原样（列表符号、缩进），存下来作者在本卷大纲里看到的还是模型排的样子
            if (headField && headField !== 'hold') head[headField].push(rawLines[index].trimEnd());
            return;
        }
        const field = line.match(/^([^｜|:：]{1,10})[｜|:：]\s*(.*)$/);
        const key = field && FIELDS.find(([label]) => field[1].includes(label));
        // 「重场一：…」「重场2：…」这类逐条写法：字段名带了序号，是同一栏的下一条，接在后面而不是整栏覆盖
        const numbered = key && new RegExp(`^${key[0]}\\s*(?:${NUMBER}|[①-⑳])`).test(field[1].trim());
        if (key && !(numbered && lastField === key[1])) {
            current[key[1]] = numbered ? line : field[2].trim();
            lastField = key[1];
        } else if (key) {
            current[key[1]] = current[key[1]] ? `${current[key[1]]}\n${line}` : line;
        } else if (lastField) {
            // 字段内容换行续写的情况。
            current[lastField] += `\n${line}`;
        }
    });
    // 字数栏解析成数字；没有字数栏的旧格式从重场描述里认，认不出就是 null（不限制篇幅）。
    for (const card of cards) {
        card.words = parseWords(card.words) ?? cardWords({ scene: card.scene });
        if (EMPTY_HEAD.test(card.thread.trim())) card.thread = '';
    }
    const seen = new Set();
    const block = items => {
        const value = items.join('\n').trim();
        return EMPTY_HEAD.test(value) ? '' : value;
    };
    return {
        goal: head.goal,
        style: block(head.style),
        arrange: block(head.arrange),
        cards: cards.filter(card => card.must && !seen.has(card.number) && seen.add(card.number)).sort((a, b) => a.number - b.number),
    };
}

// summaries：章号 → 本章摘要，第三期收卷时拿来写卷回顾。
// stateHistory：定稿覆盖剧情状态之前的旧版本，最多留 STATE_HISTORY 份，用来回滚。
export const STATE_HISTORY = 5;

// style：本卷写法（视角、详略、年代细节），写这一卷每章都注入。arrange：本卷安排（章数、主线节点、各支线落在哪几章），
// 只是排卡时的分配草稿，存着给作者在本卷大纲里看、回退重排时参考，不注入正文。
// closed：已收卷。previousEnding：上一卷最后一章的结尾原文，开新卷时带过来，写第一章时注入。
// startedThrough：开卷时的进度。续写卷从原作最后一章算起（比如 12），不是 0。
// journal：本卷每次定稿的撤销记录（见 history.js），卷内回退靠它精确撤销。
// rolledBack：这个对话已经回退过、在分支里接着写了，这里只剩旧版，不能再定稿。
// replanFrom：回退时选了「从第 N 章起重排大纲」，新大纲保存前「下一步」一直提示重排。
// rewrite：重写某一卷的对话才有，见 rewrite.js。epoch：开卷时这本书的合并次数，见 history.js 的 supersededBy。
export function emptyVolume() {
    return {
        volume: null, light: false, goal: '', style: '', arrange: '', cards: [], archivedThrough: 0, writtenThrough: 0, tidiedThrough: 0, summaries: {}, stateHistory: [], closed: false, previousEnding: '',
        role: '', continuation: null, borrowed: null, draft: null, newBook: null, fromBook: null, startedThrough: 0, journal: [], rolledBack: null, replanFrom: null, rewrite: null, epoch: 0,
        lengthCalibration: null, styleChat: null,
    };
}

export function readVolume(context) {
    const saved = context.chatMetadata?.[VOLUME_KEY];
    if (!saved || typeof saved !== 'object') return emptyVolume();
    return {
        volume: Number.isInteger(saved.volume) ? saved.volume : null,
        // 轻量模式的一段（light.js）：volume 记的是第几段，不是卷，章节标题不带卷号
        light: saved.light === true,
        goal: typeof saved.goal === 'string' ? saved.goal : '',
        style: typeof saved.style === 'string' ? saved.style : '',
        arrange: typeof saved.arrange === 'string' ? saved.arrange : '',
        cards: Array.isArray(saved.cards) ? saved.cards : [],
        archivedThrough: Number.isInteger(saved.archivedThrough) ? saved.archivedThrough : 0,
        // 剧情模式攒几章一起定稿时（设置里的定稿频率）：写完、记为写完但还没定稿到第几章。永远 ≥ archivedThrough 才有意义
        writtenThrough: Number.isInteger(saved.writtenThrough) ? saved.writtenThrough : 0,
        // 轻量模式：整理到第几章（light.js）。剧情模式不用
        tidiedThrough: Number.isInteger(saved.tidiedThrough) ? saved.tidiedThrough : 0,
        summaries: saved.summaries && typeof saved.summaries === 'object' && !Array.isArray(saved.summaries) ? saved.summaries : {},
        stateHistory: Array.isArray(saved.stateHistory) ? saved.stateHistory : [],
        closed: saved.closed === true,
        previousEnding: typeof saved.previousEnding === 'string' ? saved.previousEnding : '',
        // role = 'discussion'：开书讨论的对话，不在这里写正文。
        role: saved.role === 'discussion' ? 'discussion' : '',
        // 续写讨论对话才有：{ title, lastVolume, lastChapter, lastChapterTitle, ending, planned }
        continuation: saved.continuation && typeof saved.continuation === 'object' ? saved.continuation : null,
        // 只借设定开新书的讨论对话才有：{ title, names, style, styleSample }。names 是原作人物名单，
        // 新建世界书时拿来查条目里有没有混进原作人物；style / styleSample 用来加「原作文风样本」条目（没勾就是空）
        borrowed: saved.borrowed && typeof saved.borrowed === 'object' ? saved.borrowed : null,
        // 导入已有大纲的讨论对话才有：{ title, text, source, importedAt }，见 draft.js
        draft: saved.draft && typeof saved.draft === 'object' && typeof saved.draft.text === 'string' ? saved.draft : null,
        // 「新建小说世界书」弹窗的中间结果（定案资料、生成的条目），建好书就删，见 newbook-state.js
        newBook: saved.newBook && typeof saved.newBook === 'object' ? saved.newBook : null,
        // 用现成世界书开书（剧情模式）的讨论对话才有：体检结果，建书时按它复制原书，见 wb-check.js 的 readFromBook
        fromBook: saved.fromBook && typeof saved.fromBook === 'object' && typeof saved.fromBook.source === 'string' ? saved.fromBook : null,
        startedThrough: Number.isInteger(saved.startedThrough) ? saved.startedThrough : 0,
        journal: Array.isArray(saved.journal) ? saved.journal : [],
        rolledBack: saved.rolledBack && typeof saved.rolledBack === 'object' ? saved.rolledBack : null,
        replanFrom: Number.isInteger(saved.replanFrom) ? saved.replanFrom : null,
        rewrite: saved.rewrite && typeof saved.rewrite === 'object' ? saved.rewrite : null,
        epoch: Number.isInteger(saved.epoch) ? saved.epoch : 0,
        // 字数自动校准（length-calibration.js）：{ auto, factor, samples }。原样存，读的时候由 readCalibration 归一
        lengthCalibration: saved.lengthCalibration && typeof saved.lengthCalibration === 'object' ? saved.lengthCalibration : null,
        // 文风对话才有（role 仍是 discussion，借现成的「讨论对话里不能写正文、不能回退」）：{ book, kind, from, refs }，见 voice-chat.js。
        // 不叫 style：style 是上面的「本卷写法」，是字符串
        styleChat: saved.styleChat && typeof saved.styleChat === 'object' && typeof saved.styleChat.book === 'string' ? saved.styleChat : null,
    };
}

export async function writeVolume(context, volume) {
    context.updateChatMetadata({ [VOLUME_KEY]: withoutClosedJournal(volume) });
    await context.saveMetadata();
}

/**
 * 收过卷的卷不再留撤销记录（作者 2026-12-18 定的）：它只给卷内「回退到第 N 章」用，而收卷后 rollback.js 直接拒绝卷内回退、
 * 也没有入口把卷改回未收卷，重写本卷用的是快照。每章一条、存改前改后全文，一卷 0.4～1.2MB，这个卷对话以后每次保存都要带着上传。
 * 放在写卷数据的出口统一清：收卷时清掉，以前收过卷的老卷对话下次写卷数据时也顺手清掉
 */
export function withoutClosedJournal(volume) {
    return volume?.closed && Array.isArray(volume.journal) && volume.journal.length ? { ...volume, journal: [] } : volume;
}

/**
 * 写到第几章了：定稿到的和「写完还没定稿」的取大。
 * 攒几章一起定稿时，写完的章还没定稿，下一张卡要从写完的后面算，不然会一直停在同一章
 */
export function progressThrough(volume) {
    return Math.max(volume.archivedThrough ?? 0, volume.writtenThrough ?? 0);
}

export function nextCard(volume) {
    const through = progressThrough(volume);
    return volume.cards.find(card => card.number > through) ?? null;
}

/** 写完了还没定稿的那几章 { from, to }，没有返回 null */
export function unfinalized(volume) {
    const written = volume.writtenThrough ?? 0;
    return written > volume.archivedThrough ? { from: volume.archivedThrough + 1, to: written } : null;
}

/**
 * 一次定稿多章时模型按章分开写的摘要：每行「第N章：…」。
 * 认不出按章分的写法时，整段算在最后一章上（总比丢了好，收卷时其余几章会提示没有摘要）
 */
export function batchSummaries(text, from, to) {
    const result = {};
    let current = null;
    for (const line of String(text ?? '').split('\n')) {
        // 模型常把章号加粗、加列表符号，或照着定稿章节名带上卷号（「第二卷第5章：」），这些都要认
        const match = line.match(new RegExp(`^[\\s*#>•-]*(?:第\\s*${NUMBER}\\s*卷\\s*)?第\\s*(${NUMBER})\\s*章[\\s*]*[｜|:：]?[\\s*]*(.*)$`));
        const number = match ? parseNumber(match[1]) : null;
        if (number !== null && number >= from && number <= to) {
            current = number;
            result[current] = match[2].replace(/\*\*/g, '').trim();
        } else if (current !== null && line.trim()) {
            result[current] = `${result[current]}\n${line.trim()}`.trim();
        }
    }
    if (!Object.keys(result).length && String(text ?? '').trim()) result[to] = String(text).trim();
    return result;
}

/** 聊天里第 from～to 章的正文，同一章取最后一版。已隐藏的消息也算（定稿前可能被别的插件或手动藏了） */
export function chapterTexts(chat, from, to, textOf = message => message.mes) {
    const chapters = new Map();
    for (const message of chat ?? []) {
        if (message.is_user || isDiscarded(message)) continue;
        const text = String(textOf(message) ?? '');
        const number = leadingChapter(text);
        if (number === null || number < from || number > to || parseOutline(text).cards.length) continue;
        // 后来的版本比已有的短一半以上，多半是聊这一章的回复而不是重写稿，不拿它顶掉正文
        const before = chapters.get(number);
        if (!before || text.length >= before.length / 2) chapters.set(number, text);
    }
    return [...chapters.entries()].sort((a, b) => a[0] - b[0]).map(([number, text]) => ({ number, text }));
}

/**
 * 聊天里第 from～to 章各自的初稿：最后一个由「写本章」指令（含字数还原后的重写）写出来的版本。
 * 字数校准要的是「按这个字数写，模型写出来多少」，按审稿意见改过、手动压缩扩写过的版本不算 ——
 * 尤其是压缩：拿压缩后的字数去校准，会以为模型写得不长，下一章又放宽。
 * 认法：这一版前面最近的一条用户消息里有「章节卡写」（写本章的两种指令都有，修改 / 压缩 / 扩写指令都没有）。
 * 一版都认不出时（作者自己写的指令）退回第一版。短于同章最长一版一半的不算版本（和 chapterTexts 同一个判断）。
 */
const WRITE_INSTRUCTION_RE = /章节卡写/;

export function draftChapterTexts(chat, from, to, textOf = message => message.mes) {
    const versions = new Map();
    let lastUser = '';
    for (const message of chat ?? []) {
        if (message.is_user) {
            lastUser = String(textOf(message) ?? '');
            continue;
        }
        if (isDiscarded(message)) continue;
        const text = String(textOf(message) ?? '');
        const number = leadingChapter(text);
        if (number === null || number < from || number > to || parseOutline(text).cards.length) continue;
        versions.set(number, [...(versions.get(number) ?? []), { text, draft: WRITE_INSTRUCTION_RE.test(lastUser) }]);
    }
    return [...versions.entries()].sort((a, b) => a[0] - b[0]).map(([number, items]) => {
        const longest = Math.max(...items.map(item => item.text.length));
        const valid = items.filter(item => item.text.length >= longest / 2);
        return { number, text: (valid.filter(item => item.draft).at(-1) ?? valid[0]).text };
    });
}

/**
 * 进度往前走的时候（定稿、记为写完）把这几章的初稿字数记进字数校准，返回新的卷数据。
 * 没有目标字数的章不记。各处推进进度都要调它，漏了一处那条路上校准就不动。
 * on：设置里的「字数自动校准」开没开（lengthCalibrationOn）。关着时原样返回：不记，也不动存着的比例。
 */
export function withLengthSamples(volume, chat, from, to, textOf = message => message.mes, on = false) {
    if (!on || !(from <= to)) return volume;
    const items = draftChapterTexts(chat, from, to, textOf).map(({ number, text }) => ({
        chapter: number,
        target: cardWords(volume.cards.find(card => card.number === number)),
        actual: countChars(text),
    }));
    const before = readCalibration(volume);
    const after = recordSamples(before, items);
    return after === before ? volume : { ...volume, lengthCalibration: after };
}

export function chapterLabel(volume, card) {
    const prefix = volume.volume && !volume.light ? `第${volume.volume}卷` : '';
    return `${prefix}第${card.number}章${card.title ? ` ${card.title}` : ''}`;
}

function cardFields(card) {
    const words = cardWords(card);
    return [
        `承接｜${card.carry}`,
        `必达｜${card.must}`,
        `重场｜${card.scene}`,
        ...(words ? [`字数｜约${words}字`] : []),
        `收章｜${card.end}`,
        ...(card.thread ? [`线索｜${card.thread}`] : []),
    ];
}

export function formatCard(volume, card) {
    return [`章号｜${chapterLabel(volume, card)}`, ...cardFields(card)].join('\n');
}

/** 存好的章节卡写回「开卷排纲」的格式，供「本卷大纲」弹窗编辑后再解析回来。 */
export function outlineText(volume) {
    const blocks = volume.cards.map(card => [`第${card.number}章｜${card.title}`, ...cardFields(card)].join('\n'));
    return [
        [
            volume.goal ? `【本卷目标】${volume.goal}` : '',
            volume.style ? `【本卷写法】${volume.style}` : '',
            volume.arrange ? `【本卷安排】\n${volume.arrange}` : '',
        ].filter(Boolean).join('\n'),
        ...blocks,
    ].filter(Boolean).join('\n\n');
}

/** 上一卷结尾只在本卷还没定稿任何章节时注入：排纲和写第一章需要衔接，之后就是浪费上下文。 */
function endingBlock(volume) {
    // 比的是「开卷时的进度」而不是 0：续写卷一开始进度就是原作最后一章
    if (!volume.previousEnding || progressThrough(volume) > volume.startedThrough) return '';
    return `【上一卷结尾原文节选】（仅用于衔接文风和情节，不要复述）\n${volume.previousEnding}`;
}

/**
 * 「保留结局」的重写卷：本卷必须收在原版卷末的局面。只在排纲和最后两章注入 ——
 * 中间各章带着它没用，还每次多占一千多字。
 */
function rewriteTargetBlock(volume) {
    const rewrite = volume.rewrite;
    if (!rewrite || rewrite.mode !== 'keep' || rewrite.merged || !rewrite.targetEnd) return '';
    const card = nextCard(volume);
    const remaining = card ? volume.cards.filter(item => item.number >= card.number).length : 0;
    if (volume.cards.length && (!card || remaining > 2)) return '';
    return `【重写目标·本卷结局】这是第${rewrite.volume}卷的重写，过程可以和原版完全不同，但本卷最后要收在下面这个局面（人物位置、关系、知情、道具去向以它为准），后面各卷照原样接着它写：\n${rewrite.targetEnd}`;
}

/** 每次请求都注入的内容。后两章只给必达和收章，并明确是预告，防止模型抢写后面的情节。 */
/** extra：开关打开时附在章节卡后面的【定稿资料】规则；只在有当前章节卡（真要写正文）时才带。 */
/** factor：写正文时告诉模型的字数按几成给（activeFactor，字数自动校准关着就是 1） */
export function injectionText(volume, extra = '', factor = 1) {
    const card = nextCard(volume);
    const ending = endingBlock(volume);
    const target = rewriteTargetBlock(volume);
    if (!volume.cards.length) return [ending, target].filter(Boolean).join('\n\n');
    const head = `【本卷大纲·写作进度】${volume.volume && !volume.light ? `第${volume.volume}卷　` : ''}${volume.goal ? `本卷目标：${volume.goal}` : ''}`.trim();
    if (!card) return `${head}\n本卷大纲中的章节已全部定稿。`;
    const later = volume.cards.filter(item => item.number > card.number).slice(0, 2)
        .map(item => `第${item.number}章${item.title ? ` ${item.title}` : ''}｜必达：${item.must}｜收章：${item.end}`);
    return [
        ...(ending ? [ending, ''] : []),
        head,
        // 本卷写法每章都要：视角、详略这类要求不在章节卡上，只带一次的话写到中间就忘了
        ...(volume.style ? [`本卷写法：${volume.style}`] : []),
        // 轻量模式不定稿，写完一章就记为写完
        volume.light
            ? volume.archivedThrough ? `已写到第${volume.archivedThrough}章。` : '还没有写完的章节。'
            : [
                volume.archivedThrough ? `已定稿至第${volume.archivedThrough}章。` : '本卷尚未定稿任何章节。',
                unfinalized(volume) ? `第${unfinalized(volume).from}～${unfinalized(volume).to}章已写完、还没定稿（剧情状态停在定稿那一章，这几章的事以上文为准）。` : '',
            ].join(''),
        '当前章节卡：',
        // 写作模型看到的字数按校准打过折扣（卡上、审稿、面板仍是真实目标），见 length-calibration.js
        formatCard(volume, writerCard(card, cardWords(card), factor)),
        ...(cardWords(card) ? [lengthRule(toldWords(cardWords(card), factor))] : []),
        ...(later.length ? ['后续预告（仅供铺垫，不要提前写出）：', ...later] : []),
        ...(target ? ['', target] : []),
        ...(extra ? ['', extra] : []),
    ].join('\n');
}

/**
 * 保存大纲时和旧卡合并：从第 N 章起重排的回复只有第 N 章往后的卡，
 * 前面已定稿的卡要留着 —— 收卷写卷回顾按卡取各章摘要，进度显示也按卡数算。
 */
export function mergeCards(oldCards, newCards, through) {
    if (!newCards.length) return oldCards;
    const start = Math.min(...newCards.map(card => card.number));
    // through 要传 progressThrough（写完没定稿的也算）：攒几章一起定稿时第 6～8 章写完还没定稿，
    // 这时从第 9 章重排，只按已定稿留卡会把 6～8 章的卡丢掉，收卷时这几章的摘要就静默缺了
    const kept = (oldCards ?? []).filter(card => card.number < start && card.number <= through);
    return [...kept, ...newCards].sort((a, b) => a.number - b.number);
}

// 本书正文要求和文风（book-rules.js）。存在世界书里、读要异步，而注入要在切对话的那一刻同步设好，
// 所以由面板刷新读到后放在这里；换了书先清空，免得上一本书的要求跟进别的对话。
// 两样放在一个函数里设：分开设的话，哪处清空时漏了文风，上一本书的文风就跟进了别的对话
let writeRules = '';
let voiceRules = '';

export function setWriteRules(text, voice = '') {
    writeRules = String(text ?? '').trim();
    voiceRules = String(voice ?? '').trim();
}

// 故事线表（threads.js），和正文要求一样由面板刷新读到后放这里。跟着对话绑的书走（重写时是工作副本：进度属于剧情）
let threads = [];

export function setThreads(list) {
    threads = Array.isArray(list) ? list : [];
}

/**
 * 交给酒馆世界书扫描的文字：只有当前这一章的章节卡。
 *
 * 为什么要单独一份：本卷注入（INJECT_KEY）不参与世界书扫描，酒馆只拿聊天里最近几条消息（上一章正文）去对关键词，
 * 这一章才进场、上一章没出现的人就调不出人物条目，称呼、职务、关系全靠模型猜。
 * 为什么不直接让本卷注入参与扫描：那一份里还有后两章预告、故事线和本书正文要求。预告里的人这一章不出场；
 * 故事线和正文要求每章都一样，里面提到的条目会变成事实上的常驻，世界书越大每章带的无关条目越多。
 *
 * 总纲的关键词必须去掉：酒馆把参与扫描的注入拼给每一条条目去对，不看条目自己的 scanDepth，
 * 章节卡里万一写了「【全书总纲】」，整份总纲（后面各卷的计划）就会发给写作模型。
 * 章号那一行也不带：「第N卷第M章」里的「第N卷」是卷回顾条目的关键词，重写本卷时工作副本里留着本卷旧版的回顾，
 * 带上就每章都把旧版剧情调出来。卡上别的栏写到「第7卷」是作者自己要提那一卷，照常让它触发。
 */
export function scanText(volume) {
    const card = volume?.cards?.length ? nextCard(volume) : null;
    if (!card) return '';
    return [card.title, ...cardFields(card)].filter(Boolean).join('\n').split(OUTLINE_KEY).join('');
}

export function applyInjection(context, volume) {
    // 总开关关着：三份注入一起撤掉。挡在这里而不只挡在 index.js 的刷新里：设注入的地方不止一处，都走这个函数
    if (!pluginOn(context)) {
        context.setExtensionPrompt(INJECT_KEY, '', 1, 1);
        context.setExtensionPrompt(SCAN_INJECT_KEY, '', -1, 0);
        context.setExtensionPrompt(VOICE_INJECT_KEY, '', 1, 2);
        return;
    }
    // getContext() 没有暴露这两个枚举，只能写数值：IN_CHAT = 1，SYSTEM = 0（见酒馆 script.js）。
    // 放在聊天记录倒数第 1 条之前（深度 1），离生成点近、模型最看得见；文本为空时等于撤掉注入。
    // 定稿资料的规则要放最后：它管的是回复末尾怎么写
    // 文风放深度 1（默认）：并在本卷注入里、正文要求前面；放深度 2：单独一个注入键，和作者通用的
    // 「正文写法提醒」（世界书深度 2 条目）同一条消息、排在它后面（酒馆按键名排序，customDepthWI_ 在前）。哪个好要实测
    const voiceDepth2 = getSettings(context).voiceDepth === 2;
    const extra = [
        writeThreadsBlock(threads, nextCard(volume)),
        // 文风在正文要求前面：正文要求是作者的硬要求，离生成点越近越管用。都只在有当前章节卡时带（见 injectionText）
        voiceDepth2 ? '' : voiceBlock(voiceRules),
        writeRulesBlock(writeRules),
        getSettings(context).stateInReply ? tailRule(getLimit(context, 'stateLimit')) : '',
    ].filter(Boolean).join('\n\n');
    context.setExtensionPrompt(INJECT_KEY, injectionText(volume, extra, activeFactor(volume, lengthCalibrationOn(context))), 1, 1, false, 0);
    // 位置 NONE = -1：酒馆按位置取注入拼请求时取不到它，所以不会发给模型；scan = true 让它参与世界书扫描。
    // 和本卷注入放在同一处设：两份必须同进同退，否则换了对话还拿上一卷的章节卡调条目
    context.setExtensionPrompt(SCAN_INJECT_KEY, scanText(volume), -1, 0, true, 0);
    // 深度 2 的文风和本卷注入同进同退：只在有当前章节卡时带；scan 必须是 false，否则文风里写到的名字会把条目调出来
    const card = volume.cards.length ? nextCard(volume) : null;
    context.setExtensionPrompt(VOICE_INJECT_KEY, voiceDepth2 && card ? voiceBlock(voiceRules) : '', 1, 2, false, 0);
}

/**
 * 回退后从第 from 章起重排大纲的指令。带上【全书总纲】让总纲条目被调出；
 * 前面已定稿章节只给摘要（剧情状态已经倒回到第 from-1 章，常驻发送）。
 */
export function replanPrompt(volume, from) {
    const done = volume.cards.filter(card => card.number < from && card.number > volume.startedThrough)
        .map(card => `第${card.number}章${card.title ? ` ${card.title}` : ''}：${String(volume.summaries?.[card.number] ?? '').trim() || card.must}`);
    return `${OUTLINE_KEY}
本卷从第${from}章起重新排纲：第${from}章往后原来的章节已经作废。参考世界书里的总纲、剧情状态（已倒回第${from - 1}章结束时）和下面的已定稿章节摘要，按本卷目标和【调整】重新排第${from}章到本卷结束的章节卡，章号从第${from}章起编。
原本卷安排里还没写到的支线和配角线，调整没提到的照样排进去，不要只剩主线。
篇幅随戏剧分量安排：「字数」写全章目标字数；「重场」逐个写出重场并标注约多少字，重场加上过场大致等于全章字数。
严格按下面的格式输出，不要改字段名，不要用表格，每章之间空一行：
【本卷目标】一两句话（沿用原目标，或按调整修改）
【本卷安排】第${from}章往后的安排：每条一行，以线名开头，写主线节点和各支线落在哪几章
第${from}章｜章名
承接｜
必达｜
重场｜
字数｜
收章｜
线索｜

【原本卷目标】${volume.goal || '（没有）'}

【原本卷安排】
${volume.arrange || '（没有）'}

【已定稿章节摘要】
${done.join('\n') || '（本卷还没有已定稿章节）'}

【调整】`;
}
