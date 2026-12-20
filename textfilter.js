// 用酒馆正则插件里的脚本（含预设自带的）清理正文和模型输出，再去掉思考标签等。
//
// 用预设时，回复里常混着预设要求的东西：状态栏、小总结、思维链、格式外壳。预设作者一般会配套写正则：
// 「仅提示词」的脚本在发给模型前去掉它们，「仅显示」的脚本在页面上把它们藏起来或渲染成卡片。
// 你在页面上看到的正文 = 两类都处理过的结果，这里按同样的口径取，而不是自己去猜每个预设的格式。
// （这和「AI 大纲」扩展踩过的坑一致：只用仅提示词脚本时，被显示正则藏掉的状态栏还会混进结果。）
import { cleanModelOutput, emptyReason } from './clean.js';
import { getSettings } from './settings.js';
import { chapterReplyText, isDiscarded, leadingChapter, parseOutline } from './volume.js';
import { isChapterRequest, splitTail, stripTail } from './archive-tail.js';

let engine = null;

/**
 * 动态加载正则引擎。用静态 import 的话，酒馆版本不同、路径变了，整个扩展都会加载失败；
 * 动态加载失败时只是少了正则这一步，其余照常。
 */
export async function loadRegexEngine() {
    try {
        engine = await import('../../regex/engine.js');
    } catch (error) {
        engine = null;
        console.warn('[novel-writing-workflow] 没能加载酒馆正则引擎，正文清理只做内置的思考标签处理。', error);
    }
}

export function regexStatus(context) {
    if (!engine) return 'missing';
    if (context.extensionSettings.disabledExtensions?.includes('regex')) return 'disabled';
    return getSettings(context).useRegex === false ? 'off' : 'on';
}

function regexOn(context) {
    return regexStatus(context) === 'on';
}

function reasoningPairs(context) {
    const reasoning = context.powerUserSettings?.reasoning;
    return reasoning ? [[reasoning.prefix, reasoning.suffix]] : [];
}

function applyRegex(text, options) {
    try {
        return engine.getRegexedString(text, engine.regex_placement.AI_OUTPUT, options);
    } catch (error) {
        console.warn('[novel-writing-workflow] 正则处理失败，跳过。', error);
        return text;
    }
}

/**
 * 消息原文按酒馆页面上的口径过一遍「仅显示」正则后是不是空了（blank-reply.js 用来区分「正则藏光」和「HTML 吞了」）。
 * 不看插件自己的「用酒馆正则」开关：要回答的是酒馆页面为什么空，页面上的正则开没开只看酒馆。
 * depth 传 0：只查最后一条回复，酒馆画它时用的也是 0，带深度限制的脚本才能和页面一致。
 */
export function hiddenByDisplayRegex(context, text) {
    if (!engine || context.extensionSettings?.disabledExtensions?.includes('regex')) return false;
    try {
        return !String(engine.getRegexedString(String(text ?? ''), engine.regex_placement.AI_OUTPUT, { isMarkdown: true, depth: 0 }) ?? '').trim();
    } catch {
        return false;
    }
}

// 仅显示的正则常把状态栏换成一整块 HTML 卡片。块级元素整块去掉（连同里面的数值），
// 剩下的标签只去标签留文字。只认 ASCII 标签名：小说里「<系统提示>」这类中文尖括号是正文，不能删。
// 块内容里不许再出现同名开始标签：每轮只去最里层的块，外层下一轮再去。
// 直接写非贪婪的 <div>…</div> 会从外层开头匹配到内层的结束标签，外层里内层之后的文字（卡片的数值）就漏下了
const HTML_BLOCK_RE = /<(div|details|table|style|script|section|aside|iframe|svg|button|form|select|textarea|ul|ol|figure|nav|header|footer)\b[^>]*>(?:(?!<\1\b)[\s\S])*?<\/\1\s*>/gi;
const HTML_TAG_RE = /<\/?[a-zA-Z][\w-]*(?:\s[^<>]*)?\/?>/g;

export function stripHtml(text) {
    let out = String(text ?? '');
    // 由里往外一层一层去，重复到不再变化（上限防病态输入）
    for (let i = 0; i < 30; i++) {
        const next = out.replace(HTML_BLOCK_RE, '');
        if (next === out) break;
        out = next;
    }
    return out.replace(/<br\s*\/?>/gi, '\n').replace(HTML_TAG_RE, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 统一的清理管线。fresh = 刚从接口拿到、还没经过任何正则的文字（聊天里的消息在保存时已跑过普通脚本）。
 * 顺序：普通脚本 → 仅提示词脚本 → 思考标签/注释/内容外壳 → 仅显示脚本 → 去掉 HTML 卡片。
 * 思考标签要在显示正则和去 HTML 之前处理：去 HTML 会把 <think> 标签抹掉、只留下里面的思考内容。
 * 不走 Markdown 渲染：那样剧情状态里的「- 」列表符号、序号都会丢。
 */
function pipeline(context, raw, { fresh, keepHtml = false }) {
    let text = String(raw ?? '');
    const useRegex = regexOn(context);
    if (useRegex && fresh) text = applyRegex(text, {});
    if (useRegex) text = applyRegex(text, { isPrompt: true });
    text = cleanModelOutput(text, reasoningPairs(context));
    if (useRegex) text = applyRegex(text, { isMarkdown: true });
    return keepHtml ? text.trim() : stripHtml(text);
}

/**
 * 聊天里已有的 AI 消息，取「页面上看到的正文」。用于识别章号、取定稿正文、整理讨论记录等所有读聊天的地方。
 * 回的是写正文指令的，再按 chapterReplyText 整理成第一行就是章号标题（去掉正则没去掉的预设前缀、没写标题的按指令补上），
 * 这样认章、定稿、整理、导出、查原文、字数都用同一份；放在这里而不是各处认章的地方，是因为那些地方只拿得到文字。
 */
export function messageText(context, message, at = null) {
    if (message?.is_user) return userText(message);
    // 正文后面附带的【定稿资料】不算正文：字数、审稿、查原文、收卷节选、定稿正文都只要前面的正文
    const text = visibleText(context, message);
    // at：调用方循环里已经知道的下标。不传就 indexOf 找 —— 在循环里逐条调用时整体是 O(n²)，
    // 大对话里每找一次「最近一章」就是几十万次比较。传了也核对一下确实是这条，对不上照旧去找
    const index = Number.isInteger(at) && context.chat?.[at] === message ? at : context.chat?.indexOf(message) ?? -1;
    if (index < 0) return text;
    const asked = requestBefore(context.chat, index);
    if (!asked) return text;
    return chapterReplyText(text, asked.text, () => previousChapter(context, asked.index));
}

/**
 * 一次操作里反复取消息正文时用：每条消息只清理一次，下标一次算好。
 * 定稿、回退、审稿要按章各扫一遍对话（draftRangeFor 每章一次、hideEndFor、字数样本、衔接资料），
 * 以前每扫一遍都把每条消息重新过一遍正文清理（酒馆正则、思考标签、去 HTML），还要 indexOf 找下标，章多的卷是几十遍。
 * 只在一次操作内用、用完就扔：作者改了正则或消息之后，下一次操作重新建，不会读到旧结果。
 * 消息正文跟隐藏与否（is_system）无关，所以操作中途打隐藏标记不影响缓存
 */
export function textReader(context) {
    const chat = context.chat ?? [];
    const positions = new Map(chat.map((message, index) => [message, index]));
    const memo = new Map();
    return message => {
        if (memo.has(message)) return memo.get(message);
        const text = messageText(context, message, positions.get(message) ?? null);
        memo.set(message, text);
        return text;
    };
}

const userText = message => cleanModelOutput(String(message?.mes ?? ''), []);
const visibleText = (context, message) => stripTail(pipeline(context, message?.mes, { fresh: false }));

/** 这条回复之前最近的用户消息（隐藏的也算：定稿会把指令和正文一起隐藏），是写正文的指令才返回 */
function requestBefore(chat, index) {
    for (let i = index - 1; i >= 0; i--) {
        if (!chat[i]?.is_user) continue;
        const text = userText(chat[i]);
        return isChapterRequest(text) ? { index: i, text } : null;
    }
    return null;
}

/**
 * 指令之前最近一条认得出章号的 AI 回复的章号（按意见修改的指令只说「本章」）。
 * 那条回复也按它自己的指令放宽着认（上一稿可能也没写标题），但不再往前找「本章」，免得改了几轮就一路递归回去
 */
function previousChapter(context, before) {
    for (let i = before - 1; i >= 0; i--) {
        const message = context.chat[i];
        if (message.is_user || isDiscarded(message)) continue;
        const text = chapterReplyText(visibleText(context, message), requestBefore(context.chat, i)?.text ?? null);
        if (parseOutline(text).cards.length) continue;
        const number = leadingChapter(text);
        if (number !== null) return number;
    }
    return null;
}

/**
 * 回复里附带的【定稿资料】原文。从原始消息里取、只去思考标签，不过正则：
 * 作者为了不看到这段而加的「仅显示」折叠规则会把它变成 HTML 卡片，过了显示正则就整块没了。
 */
export function tailText(context, message) {
    if (!message || message.is_user) return null;
    return splitTail(cleanModelOutput(String(message.mes ?? ''), reasoningPairs(context), { keepShell: true })).tail;
}

/**
 * 后台任务刚返回的文字。
 * - json：JSON 任务不过正则，给正文写的替换规则可能弄坏 JSON；预设外壳都在花括号外面，解析时本来就会丢掉。
 * - markers：结果要靠这些标记拆分时，处理完标记不见了（有的显示正则会把标记也改掉），
 *   就退回只做思考标签清理的版本 —— 和「AI 大纲」拆分段回复时先看显示正文、拆不出再看原始回复是一个道理。
 */
export function filterOutput(context, raw, { json = false, markers = null } = {}) {
    const basic = cleanModelOutput(String(raw ?? ''), reasoningPairs(context));
    if (json) return basic;
    const text = pipeline(context, raw, { fresh: true });
    if (markers?.length && !markers.some(mark => text.includes(mark)) && markers.some(mark => basic.includes(mark))) return basic;
    return text;
}

/**
 * filterOutput 清空了非空回复时是哪一种（见 clean.js 的 emptyReason）；要和 filterOutput 用同一组推理格式分隔符。
 * 后面步骤清空的再分两种：去 HTML 卡片之前还有字 = 'html'（正文整段包在卡片标签里，关酒馆正则也没用），
 * 否则 = 'regex'（酒馆正则清空的）。两种的办法不同，混成一句作者会去关正则、关了照样空。
 */
export function emptyReasonOf(context, raw) {
    const reason = emptyReason(raw, reasoningPairs(context));
    if (reason !== 'filtered') return reason;
    return pipeline(context, raw, { fresh: true, keepHtml: true }) ? 'html' : 'regex';
}

/**
 * 最近一条正文回复（以章号开头）。先按正则和思考标签清理：回复开头若是状态栏或思维链，直接认章号会认不出来。
 * 排纲回复不算：它的开头也可能就是「第N章」。number 给了就只找那一章。
 */
export function latestChapterReply(context, number = null) {
    for (let i = context.chat.length - 1; i >= 0; i--) {
        const message = context.chat[i];
        if (message.is_user || message.is_system) continue;
        const text = messageText(context, message, i);
        if (parseOutline(text).cards.length) continue;
        const found = leadingChapter(text);
        if (found !== null && (number === null || found === number)) return { text, number: found, index: i, tail: tailText(context, message) };
    }
    return null;
}
