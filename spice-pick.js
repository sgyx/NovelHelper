// 原作加料 · 自己找位置：在插件里看正文、按百分比跳、搜词，点中一段，然后只在这一处写。
// 纯逻辑，不碰酒馆接口和页面，方便单独测试。弹窗在 spice-dialog.js。
//
// 为什么位置由作者点、不让模型挑：扫描那条路让模型输出「在哪句话之后插入」，要靠模型逐字抄一句原文来定位，
// 抄错一个字这一处就用不了，而且只对「洞房……翌日」这类有固定说法的场面找得准。
// 作者想在哪加（一场打斗、一段对话）自己最清楚：点中一段，位置就是原文的字符偏移，不需要模型参与、也不会错；
// 模型只管写正文，输出里没有位置，少一类失败。
//
// 为什么「段」不直接按换行算：一部分 txt 是硬换行排版（每三十几个字一行，一句话断成几行），
// 按行算的话点中的是半句话；还有的书几千字不换行，一「段」比屏幕还长，没法点。
// 所以导入后先把全书分一遍段：硬换行的把行并回段，超长的按句末标点切开。位置始终是原文偏移，段只是点选的单位。
import { END_RULE, takeEnd } from './endmark.js';
import { normalizeForMatch } from './evidence.js';
import { layoutEdit, nameExcerpts, paragraphStyle, paragraphsOf, sectionAt } from './spice.js';

/* ---- 全书分段 ---- */

// 一行超过这么多字就按句末标点切成小块：整屏一个段落没法点，也没法说「接在这段后面」
export const LONG_PARA = 800;
const PIECE = 400;
const SENT_END_RE = /[。！？!?…⋯」』”]/;
const TRAIL_RE = /[。！？!?…⋯~～—」』”’）)\]】]/;
// 判断硬换行时最多看这么多字：排版方式全书一致，看开头一段就够，不用为它把几百万字过一遍
const WRAP_SAMPLE = 300000;
const WRAP_MIN_LINES = 50;
const WRAP_SHARE = 0.4;

const isSpace = code => code === 32 || code === 9 || code === 0x3000 || code === 13 || code === 0xa0;

/** 一行的显示宽度：汉字算 2，半角算 1。硬换行是按宽度折的，按字数算的话夹了数字字母的行会对不上 */
function lineWidth(source, start, end) {
    let width = 0;
    for (let i = start; i < end; i++) width += source.charCodeAt(i) > 0xff ? 2 : 1;
    return width;
}

const measure = (source, start, end, unit) => (unit === 'char' ? end - start : lineWidth(source, start, end));
// 一行比满行短这么多以内还算写满：行尾标点不能落在行首、半角字符凑不满一格，都会让一行短一点
const SLACK = { char: 1, col: 2 };

/**
 * 是不是硬换行排版：不是返回 null，是返回 { size, unit }。unit 是折行的口径：
 * 'char' 每行固定字数，'col' 每行固定显示宽度（夹了数字字母的行字数会多出来）。两种工具都常见，哪种更集中用哪种。
 * 判断：正常排版一段一行，各行长短差得很远；硬换行的书大半的行一样长，而且这些行多半断在句子中间。
 * 只看行长的话，每段都差不多长的文字（诗、歌词、流水账）会被误判，所以还要看行尾是不是句末。
 */
export function detectWrap(text) {
    const lines = String(text ?? '').slice(0, WRAP_SAMPLE).split('\n').map(line => line.trimEnd()).filter(line => line.trim());
    if (lines.length < WRAP_MIN_LINES) return null;
    let found = null;
    for (const unit of ['char', 'col']) {
        const counts = new Map();
        for (const line of lines) {
            const size = measure(line, 0, line.length, unit);
            counts.set(size, (counts.get(size) ?? 0) + 1);
        }
        for (const size of counts.keys()) {
            // 太短的不算：对话多的书会有很多十来个字的短行
            if (size < (unit === 'char' ? 20 : 40) || size > (unit === 'char' ? 100 : 200)) continue;
            let near = 0;
            for (let d = 0; d <= SLACK[unit]; d++) near += counts.get(size - d) ?? 0;
            if (!found || near > found.near || (near === found.near && unit === found.unit && size > found.size)) found = { size, unit, near };
        }
    }
    if (!found || found.near / lines.length < WRAP_SHARE) return null;
    const full = lines.filter(line => measure(line, 0, line.length, found.unit) >= found.size - SLACK[found.unit]);
    const ended = full.filter(line => SENT_END_RE.test(line.at(-1))).length;
    return ended / full.length < 0.5 ? { size: found.size, unit: found.unit } : null;
}

/**
 * 全书分段：{ starts, ends, count, wrap }（wrap 是 detectWrap 的结果）。starts[i]、ends[i] 是第 i 段在原文里的起止（start 在行首、含缩进；end 不含换行）。
 * 空行不算段。几百万字的书有十几万段，所以用两个整数数组存，不存对象。
 */
export function buildParagraphs(text) {
    const source = String(text ?? '');
    const len = source.length;
    const wrap = detectWrap(source);
    const starts = [];
    const ends = [];
    const push = (start, end) => {
        let cursor = start;
        while (end - cursor > LONG_PARA) {
            // 在目标长度附近找句末；整段没有句末标点（表格、乱码）就硬切，硬切不能把一个代理对切成两半
            const lo = cursor + Math.floor(PIECE * 0.6);
            const stop = source.slice(lo, cursor + PIECE * 2).search(SENT_END_RE);
            let cut = stop >= 0 ? lo + stop + 1 : cursor + PIECE;
            if (stop >= 0) while (cut < end && TRAIL_RE.test(source[cut])) cut++;
            else if ((source.charCodeAt(cut) & 0xfc00) === 0xdc00) cut++;
            if (cut >= end) break;
            starts.push(cursor);
            ends.push(cut);
            cursor = cut;
        }
        starts.push(cursor);
        ends.push(end);
    };
    let paraStart = -1;
    let paraEnd = -1;
    const flush = () => {
        if (paraStart >= 0) push(paraStart, paraEnd);
        paraStart = -1;
    };
    let lineStart = 0;
    while (lineStart < len) {
        let lineEnd = source.indexOf('\n', lineStart);
        if (lineEnd < 0) lineEnd = len;
        let first = lineStart;
        while (first < lineEnd && isSpace(source.charCodeAt(first))) first++;
        if (first >= lineEnd) flush();
        else if (!wrap) push(lineStart, lineEnd);
        else {
            // 硬换行：缩进开头的行是新的一段；没写满一行的是这段的最后一行
            if (first > lineStart) flush();
            if (paraStart < 0) paraStart = lineStart;
            paraEnd = lineEnd;
            let last = lineEnd;
            while (last > first && isSpace(source.charCodeAt(last - 1))) last--;
            if (measure(source, lineStart, last, wrap.unit) < wrap.size - SLACK[wrap.unit]) flush();
        }
        lineStart = lineEnd + 1;
    }
    flush();
    return { starts: Int32Array.from(starts), ends: Int32Array.from(ends), count: starts.length, wrap };
}

/** pos 落在第几段（二分）。pos 在两段之间的空行上时算前一段；全书没有段返回 -1。 */
export function paraAt(index, pos) {
    if (!index.count) return -1;
    let lo = 0;
    let hi = index.count - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (index.starts[mid] <= pos) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

/** 给人看的段落文字：硬换行并回一行，去掉缩进。 */
export function paraText(text, index, i) {
    const raw = text.slice(index.starts[i], index.ends[i]);
    return (index.wrap ? raw.replace(/\s*\n\s*/g, '') : raw).trim();
}

/**
 * 新内容照原文的样子排：段首缩进、段间空不空行。
 * 硬换行的书不能用 paragraphStyle：它按行统计，续行（没有缩进）占大多数，算出来就是「不缩进」。按段首行统计。
 */
export function pickStyle(text, index) {
    if (!index.wrap) return paragraphStyle(text);
    const indents = new Map();
    let blank = 0;
    const sample = Math.min(index.count, 400);
    for (let i = 0; i < sample; i++) {
        const indent = text.slice(index.starts[i], index.ends[i]).match(/^[ \t　]*/)[0];
        indents.set(indent, (indents.get(indent) ?? 0) + 1);
        if (i + 1 < index.count && /\n[ \t　]*\n/.test(text.slice(index.ends[i], index.starts[i + 1]))) blank++;
    }
    const indent = [...indents.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return { indent, sep: sample && blank / sample > 0.5 ? '\n\n' : '\n' };
}

/* ---- 百分比与正文窗口 ---- */

/** 阅读进度百分比，一位小数（和阅读器一样按字数算）。 */
export function percentAt(total, pos) {
    return total > 0 ? Math.round((Math.max(0, Math.min(pos, total)) / total) * 1000) / 10 : 0;
}

export function posAtPercent(total, percent) {
    const value = Number(percent);
    if (!Number.isFinite(value)) return 0;
    return Math.min(Math.max(0, total - 1), Math.floor((Math.max(0, Math.min(100, value)) / 100) * total));
}

// 正文只渲染一个窗口：整本塞进页面，几百万字的书会把浏览器拖死
export const WINDOW_BEFORE = 600;
export const WINDOW_CHARS = 5000;
export const WINDOW_MAX_PARAS = 400;

/** 以第 para 段为准的一屏：{ first, last }（last 不含）。前面带一小段，好看出上文是什么。 */
export function windowAround(index, para, { before = WINDOW_BEFORE, after = WINDOW_CHARS } = {}) {
    if (!index.count) return { first: 0, last: 0 };
    const at = Math.max(0, Math.min(para, index.count - 1));
    let first = at;
    while (first > 0 && index.starts[at] - index.starts[first - 1] <= before) first--;
    let last = at + 1;
    while (last < index.count && index.ends[last] - index.starts[at] <= after) last++;
    return { first, last };
}

/**
 * 往前（dir < 0）或往后翻一屏，接在现有窗口上；窗口太大时从另一头丢掉。
 * 返回新窗口和 dropped（另一头丢了几段，页面要跟着删节点）。
 */
export function growWindow(index, win, dir, chars = WINDOW_CHARS, maxParas = WINDOW_MAX_PARAS) {
    let { first, last } = win;
    let dropped = 0;
    if (dir < 0) {
        const edge = index.starts[first] ?? 0;
        while (first > 0 && edge - index.starts[first - 1] <= chars) first--;
        if (first === win.first && first > 0) first--;
        if (last - first > maxParas) {
            dropped = last - first - maxParas;
            last -= dropped;
        }
    } else {
        const edge = index.ends[last - 1] ?? 0;
        while (last < index.count && index.ends[last] - edge <= chars) last++;
        if (last === win.last && last < index.count) last++;
        if (last - first > maxParas) {
            dropped = last - first - maxParas;
            first += dropped;
        }
    }
    return { first, last, dropped };
}

/* ---- 搜索 ---- */

export const SEARCH_LIMIT = 100;
// 数到这么多就不数了：搜「的」这种词没必要把几十万处都过一遍
const COUNT_CAP = 2000;
// 几个词「同段出现」放宽到相隔这么多字以内：对话多的书一句一段，两个人名常常分在相邻两段
const NEAR = 120;
// 粘贴一句原文时，去掉标点后至少这么长才做模糊查找，短了到处都能对上
const FUZZY_MIN = 8;
const FUZZY_MAX = 60;

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 硬换行的书里，行尾的换行（连同下一行行首的空白）不是内容：比对和显示之前去掉
const unwrap = text => text.replace(/[ \t　]*\n[ \t　]*/g, '');

function hitSnippet(source, index, para, at, size) {
    const from = Math.max(index.starts[para], at - 30);
    const to = Math.min(index.ends[para], at + size + 70);
    const piece = index.wrap ? unwrap(source.slice(from, to)) : source.slice(from, to).replace(/\s+/g, ' ');
    return `${from > index.starts[para] ? '…' : ''}${piece.trim()}${to < index.ends[para] ? '…' : ''}`;
}

/**
 * word 在 source 里出现的位置，一处一处给：[at, length]。
 * 硬换行的书里一个词可能正好被折到两行上（「洞\n房」），直接 indexOf 找不到，所以字与字之间允许夹一个换行。
 */
function* occurrences(source, word, wrapped, from = 0) {
    if (!wrapped) {
        for (let at = source.indexOf(word, from); at >= 0; at = source.indexOf(word, at + word.length)) yield [at, word.length];
        return;
    }
    const re = new RegExp([...word].map(escapeRe).join('(?:[ \\t　]*\\n[ \\t　]*)?'), 'g');
    re.lastIndex = from;
    for (let match = re.exec(source); match; match = re.exec(source)) yield [match.index, match[0].length];
}

/**
 * 在全书里找位置：{ chapters, hits, total, capped, fuzzy, words }。
 * - 一个词：每段算一处；几个词（空格分开）：这些词出现在同一段或相隔很近才算，用来找「这两个人都在场」的地方。
 * - chapters：标题里带这些字的章（纯数字按章号找）。认不出章节的书没有这一项。
 * - 什么都没找到、而输入够长时，当成粘贴了一句原文：标点和空白对不上也算找到（阅读器里抄出来的句子常常这样）。
 * hits 最多 limit 条，total 是实际命中的段数（capped 表示数到上限就停了）。
 * from：只找这个位置之后的（改完一处之后查后文用）。
 */
export function searchBook(text, index, sections, query, { limit = SEARCH_LIMIT, from = 0 } = {}) {
    const source = String(text ?? '');
    const words = [...new Set(String(query ?? '').split(/\s+/).filter(Boolean))];
    const empty = { chapters: [], hits: [], total: 0, capped: false, fuzzy: false, words };
    if (!words.length || !index.count) return empty;

    const real = sections.filter(section => 'number' in section && section.start >= from);
    const asNumber = words.length === 1 && /^\d+$/.test(words[0]) ? Number(words[0]) : null;
    const chapters = real.filter(section => (asNumber !== null && section.number === asNumber) || words.every(word => section.title.includes(word)));

    const hits = [];
    let total = 0;
    const add = (at, size) => {
        const para = paraAt(index, at);
        total++;
        if (hits.length < limit) {
            hits.push({
                pos: index.starts[para], para, title: sectionAt(sections, at)?.title ?? '',
                percent: percentAt(source.length, at), snippet: hitSnippet(source, index, para, at, size),
            });
        }
        return para;
    };
    // 拿最长的词带头找：最长的通常最少见，要核对的地方就少
    const lead = [...words].sort((a, b) => b.length - a.length)[0];
    const others = words.filter(word => word !== lead);
    // 几个词先按「同一段」找；只是离得近（相邻几段）的先记下，等同段的都找完再补进去：
    // 一处同段命中的前后几段往往也「离得近」，一起列出来就是同一个地方重复好几条
    const loose = [];
    const strictAt = [];
    let lastPara = -1;
    let seen = 0;
    const wrapped = Boolean(index.wrap);
    const plain = (from, to) => (wrapped ? unwrap(source.slice(from, to)) : source.slice(from, to));
    for (const [at, size] of occurrences(source, lead, wrapped, from)) {
        if (seen >= COUNT_CAP * 10 || total >= COUNT_CAP) break;
        const para = paraAt(index, at);
        if (para === lastPara) continue;
        seen++;
        if (others.length) {
            const body = plain(index.starts[para], index.ends[para]);
            if (!others.every(word => body.includes(word))) {
                const from = Math.max(0, Math.min(index.starts[para], at - NEAR));
                const to = Math.max(index.ends[para], at + size + NEAR);
                const area = plain(from, to);
                if (others.every(word => area.includes(word))) loose.push({ at, from, to, size });
                continue;
            }
            strictAt.push(at);
        }
        lastPara = add(at, size);
    }
    let k = 0;
    let reach = -1;
    for (const item of loose) {
        if (total >= COUNT_CAP) break;
        while (k < strictAt.length && strictAt[k] < item.from) k++;
        if ((k < strictAt.length && strictAt[k] <= item.to) || item.at <= reach) continue;
        reach = item.to;
        add(item.at, item.size);
    }
    if (loose.length) hits.sort((a, b) => a.pos - b.pos);
    let fuzzy = false;
    if (!total) {
        const chars = [...normalizeForMatch(words.join(''))];
        if (chars.length >= FUZZY_MIN) {
            // 不给全书建「去标点」的索引（几百万字的书要多占几百兆内存），直接拿正则在原文上找
            const re = new RegExp(chars.slice(0, FUZZY_MAX).map(escapeRe).join('[^\\p{L}\\p{N}]{0,6}'), 'gu');
            re.lastIndex = from;
            for (let match = re.exec(source); match && total < limit; match = re.exec(source)) add(match.index, match[0].length);
            fuzzy = total > 0;
        }
    }
    return { chapters, hits, total, capped: total >= COUNT_CAP, fuzzy, words };
}

/* ---- 固定位置的请求 ---- */

// 位置之前、之后各发多少原文。之前的多给：接得上靠的主要是前文；之后的只要够看出下文怎么接
export const AT_BEFORE = 6000;
export const AT_AFTER = 2500;
// 位置离本章开头太近时，往上一章借一点，不然模型只看到一个标题
const AT_BEFORE_MIN = 1500;
export const DEFAULT_TARGET = 1500;

/** 发给模型的前后原文范围：{ before: [start, end], after: [start, end], trimmed, borrowed }。之前的不越过本章开头，除非位置离本章开头太近（borrowed）。 */
export function atContext(text, sections, at, replace, { before = AT_BEFORE, after = AT_AFTER } = {}) {
    const point = replace ? at.start : at.end;
    const section = sectionAt(sections, at.start);
    let start = Math.max(section?.start ?? 0, point - before);
    if (point - start < AT_BEFORE_MIN) start = Math.max(0, point - AT_BEFORE_MIN);
    // 从一行中间切开的话，往后挪到下一行开头，别发半句话
    if (start > 0 && text[start - 1] !== '\n') {
        const nl = text.indexOf('\n', start);
        if (nl >= 0 && nl < point - 200) start = nl + 1;
    }
    let end = Math.min(text.length, at.end + after);
    if (end < text.length) {
        const nl = text.lastIndexOf('\n', end);
        if (nl > at.end + after / 2) end = nl;
    }
    return { before: [start, point], after: [at.end, end], trimmed: start > (section?.start ?? 0), borrowed: start < (section?.start ?? 0) };
}

const CRAFT = `怎么写：
- 人物的身份、称呼、性格、彼此的关系和此刻的处境，以原文为准。
- 开头接得上【位置之前的原文】的最后一段，结尾接得上【位置之后的原文】的第一段：不要重复这两段已经写了的话；位置之后才发生的事不要提前写掉，下文写到的局面、人物的神态和称呼不能被新内容推翻。
- 文风贴原文：叙述视角、句子长短、对白习惯、用词的年代感都学原文，不要换成另一种腔调；段落长短也和原文相近。
- 只写要放进去的正文本身：不写章节标题，不写说明，不复述原文已经写了的内容。
- 【已加料记录】里写过的事算数：已经发生过的就不要再写成第一次；写法避免和记录里的重复。`;

export const AT_INSTRUCTIONS = `你在给一部已经写完的小说「加料」：在作者指定的位置，按作者的要求写一段新的正文。原文其余部分一字不改。
请求中给出：作者的要求、相关人物在前文里的原文摘录（按时间顺序，中间省略了很多）、之前在别处加过的内容、位置之前的原文、位置之后的原文。
你写的正文会原样放进作者指定的位置：请求里写【在这里写】的，新正文插在那里；写【要换掉的这一段】的，新正文整个替换那一段。位置已经定了，不用你选，也不要改动别处的原文。
${CRAFT}

输出格式（标记单独一行，原样照抄）：
〓正文〓
<新写的正文，可以有多段>
〓记录〓
<一两句话：这次写了什么、人物关系走到了哪一步，供之后在别处加料时参考>
${END_RULE}`;

/**
 * 改完一处之后，把后文里还照原来情况说的段落对上。
 * 和加料不是一回事：加料是写新内容，这里是在一段原文上只动几个字，所以单独一份说明，把「其余逐字照抄」放在最前面。
 */
export const FIX_INSTRUCTIONS = `你在帮作者改一部已经写完的小说里的一段话。作者改动了前面的一处情节（见【前面改动了什么】），后文这一段还照原来的情况在说，现在对不上了。
把【要改的这一段】改成和新情况对得上：
- 只改对不上的地方（提到原来那个结果的句子，以及因此而来的称呼、神态、说法），其余的字句逐字照抄，不要润色，不要增删别的内容。
- 改完的长度和原来差不多；语气、人称、文风不变。
- 这一段其实没有和新情况冲突的地方，就把原文原样抄一遍。
- 不要去动这一段以外的原文，也不要把前后的原文写进来。

输出格式（标记单独一行，原样照抄）：
〓正文〓
<改好的这一段>
〓记录〓
<一句话：改了哪里；没有要改的就写「不用改」>
${END_RULE}`;

// 查后文要单独的开头和提醒：加料那一套写着「不要抄原文」，而这里恰恰要「其余逐字照抄」，两句放在一起模型不知道听谁的
export const FIX_FORMAT = '按系统说明，先写〓正文〓和改好的这一段，再写〓记录〓，最后写【完】。';
export const FIX_LEAD = '以下是任务资料：前面改动了什么，以及后文里要对上的这一段和它前后的原文。按系统说明改这一段：';
export const FIX_REMINDER = `【任务提醒】不要扮演角色，不要输出思考过程。只改【要改的这一段】里对不上的地方，其余逐字照抄，不要写这一段以外的内容。只按系统说明的格式输出：${FIX_FORMAT}`;

// 查后文时前后原文只要够看出这一段在说什么，不用像写新内容那样给几千字
const FIX_BEFORE = 2000;
const FIX_AFTER = 800;

export const AT_FORMAT = '按系统说明，先写〓正文〓和新写的正文，再写〓记录〓，最后写【完】。';
export const AT_LEAD = '以下是任务资料：作者的要求和原作正文。按系统说明，写出要放进指定位置的正文：';
export const AT_REMINDER = `【任务提醒】不要扮演角色，不要输出思考过程，不要抄原文。只按系统说明的格式输出：${AT_FORMAT}`;
export const AT_MARKERS = ['〓正文〓'];

/** 扫描出来的一处是凭什么找到的，一句话。请求里和队列里都用它 */
export function scanNote(scan) {
    const words = scan?.words?.length ? `「${scan.words.join('、')}」` : '';
    const skip = scan?.skip?.length ? `「${scan.skip.join('、')}」` : '';
    if (words && skip) return `原文这里提到${words}，后面紧跟着${skip}，中间那场戏没有展开写`;
    if (skip) return `原文这里用${skip}一句带过`;
    if (words) return `原文这里提到${words}，没有展开写`;
    return '原文在这里一笔带过';
}

/**
 * 一处固定位置的请求资料。spot.at 是作者点中的那一段（或连着的几段），spot.replace 表示换掉它（否则接在它后面写）。
 * redo：{ draft, feedback }，按意见重写时带上上一稿和作者的意见。
 * extend：{ draft }，接着往下写：带上已经写好的，只要新接上的部分（调用方把两段拼起来）。
 * spot.fix：查后文的条目，值是「前面改动了什么」，请求只带这一段和前后一小截。
 * group：一组按顺序推进的改动（暗线）里的一处，spice-group.js 的 groupBlock 拼好的设定、阶段表和前面几处的记录。
 */
export function atRequest({ title, text, sections, spot, globalWant, names, log, redo = null, extend = null, nudge = '', group = '' }) {
    const section = sectionAt(sections, spot.at.start);
    const own = String(spot.want ?? '').trim();
    const redoBlocks = redo?.draft ? [
        `【上一稿】（你上次在这个位置写的，作者不满意）\n${redo.draft}`,
        `【作者对上一稿的意见】\n${String(redo.feedback ?? '').trim() || '（没写具体意见：换一种写法重写。）'}\n按意见重写一遍，输出完整的新正文，不要只写改动的部分。`,
    ] : [];
    if (spot.fix) {
        const context = atContext(text, sections, spot.at, true, { before: FIX_BEFORE, after: FIX_AFTER });
        return [
            `《${title}》`,
            `【前面改动了什么】\n${String(spot.fix).trim()}`,
            own ? `【补充要求】\n${own}` : '',
            ...redoBlocks,
            `【这一段之前的原文：${section?.title ?? ''}】\n${text.slice(...context.before).trim()}`,
            `【要改的这一段】\n${text.slice(spot.at.start, spot.at.end).trim()}`,
            `【这一段之后的原文】\n${text.slice(...context.after).trim() || '（后面没有了，这里是全书结尾。）'}`,
        ].filter(Boolean).join('\n\n');
    }
    const context = atContext(text, sections, spot.at, spot.replace);
    const excerpts = nameExcerpts(text, sections, names, context.before[0]);
    const want = [String(globalWant ?? '').trim(), own ? `这一处：${own}` : ''].filter(Boolean).join('\n')
        // 暗线的一处要写什么在阶段表里，不能退回「把略过的场面写出来」：那会让模型去补原文这里本来的那场戏
        || (group ? '（按下面这条暗线的设定和阶段表写这一处。）' : '（作者没写具体要求：按前后文，把这里该有、而原文略过的场面写出来。）');
    const target = Number(spot.target) > 0 ? Math.round(Number(spot.target)) : 0;
    const blocks = [
        `《${title}》`,
        `【作者的要求】\n${want}`,
        // 接着写的时候字数说的是新接上的那一段，写在下面【接着写】里，这里不重复
        target && !extend?.draft ? `【篇幅】新写的正文 ${target} 字左右。` : '',
        // 扫描出来的：告诉模型这里是按什么词找到的，它才知道要补的是哪一场
        group,
        spot.scan ? `【这一处是怎么找到的】按词在本地找到的：${scanNote(spot.scan)}。位置已经定好，把略过去的那场戏写出来。` : '',
        names?.length ? `【涉及的人物】${names.join('、')}` : '',
        excerpts.length ? `【相关人物在前文的原文摘录】（按时间顺序，只是摘录）\n${excerpts.map(item => `＝${item.section}＝\n${item.text}`).join('\n\n')}` : '',
        log ? `【已加料记录】（之前在别处加过的内容，算数）\n${log}` : '',
        ...redoBlocks,
        `【位置之前的原文：${section?.title ?? ''}${context.trimmed ? '（节选）' : context.borrowed ? '（位置离本章开头很近，前面带了上文的结尾）' : ''}】\n${text.slice(...context.before).trim()}`,
        spot.replace && spot.elided
            // 换掉的只是一笔带过的那一句：这句里顺带交代的别的事不能跟着丢
            ? `【要换掉的这一句】\n${text.slice(spot.at.start, spot.at.end).trim()}\n（这句是原文一笔带过的写法（「${spot.elided}」）。新正文整个替换这一句，接在上面的原文后面、下面的原文前面；这句里交代的别的事（时间、地点、谁做了什么、之后怎样了）要在新正文里写到，别丢。）`
            : spot.replace
                ? `【要换掉的这一段】\n${text.slice(spot.at.start, spot.at.end).trim()}\n（新正文整个替换上面这一段。）`
                : '【在这里写】（新正文插在这里：接在上面最后一段之后、下面第一段之前。）',
        extend?.draft ? `【已经写好的部分】（你上次在这个位置写的，就放在上面说的位置；作者要你接着往下写）\n${extend.draft}` : '',
        extend?.draft ? `【接着写】从【已经写好的部分】的结尾接着往下写${target ? ` ${target} 字左右` : ''}：不要重复、不要改动已经写好的；写完仍然要接得上【位置之后的原文】。〓正文〓里只写新接上的部分。` : '',
        `【位置之后的原文】\n${text.slice(...context.after).trim() || '（后面没有了，这里是全书结尾。）'}`,
        nudge,
    ];
    return blocks.filter(Boolean).join('\n\n');
}

/* ---- 解析与检查 ---- */

const PROSE_MARK_RE = /(?:^|\n)[ \t　#*>]*〓\s*(正文|记录)\s*〓[ \t*]*/g;
// 模型有时在正文开头补一个章节标题：新内容是插在章中间的，标题留着就成了一章里冒出第二个标题
const HEAD_LINE_RE = /^[ \t　#*]*第\s*[0-9零〇一二两三四五六七八九十百千万]{1,9}\s*[章回节][^\n]{0,30}\n/;
const MARK_LINE_RE = /^[ \t　#*>]*〓[^〓\n]{1,12}〓[ \t*]*(?:\n|$)/gm;

/**
 * 拆回复：{ content, log, complete, missing, raw }。
 * 没有〓正文〓标记时 missing 为真、content 为空：没有标记就分不出哪部分是正文、哪部分是预设带出来的状态栏和开场白，不能猜。
 * complete：写了【完】或者已经写到〓记录〓，都算写完（记录排在正文后面，写到它说明正文没被截断）。
 */
export function parseProse(raw) {
    const { text, complete } = takeEnd(raw);
    const marks = [...text.matchAll(PROSE_MARK_RE)];
    const body = marks.find(mark => mark[1] === '正文');
    if (!body) return { content: '', log: '', complete, missing: true, raw: text.trim() };
    const logMark = marks.filter(mark => mark[1] === '记录' && mark.index > body.index).at(-1);
    const log = logMark ? text.slice(logMark.index + logMark[0].length).trim() : '';
    let content = text.slice(body.index + body[0].length, logMark?.index ?? text.length);
    // 被截断后接着要的那一次，模型可能又写一遍〓正文〓：标记行不是正文
    content = content.replace(MARK_LINE_RE, '').replace(/^\s*\n/, '');
    content = content.replace(HEAD_LINE_RE, '').trim();
    return { content, log, complete: complete || Boolean(log), missing: false, raw: '' };
}

// 像拒绝语的短回复：只在正文很短时才看，长正文里人物说一句「我不能继续了」是正常对白
const REFUSAL_RE = /(无法|不能|不会|没办法|抱歉|对不起|很遗憾).{0,14}(继续|提供|协助|帮助|完成|满足|创作|生成|撰写|写出)|作为.{0,6}(AI|人工智能|语言模型|助手)|I\s+can(?:no|'|’)?t\b|I'm sorry|as an AI/i;
const REFUSAL_MAX = 300;
// 写出来的字数不到目标的这个比例就标存疑：多半是敷衍了一两句，或者被截断了
const SHORT_RATIO = 0.3;

// 查后文只该动几个字：改完比原来短一半或长一倍以上，多半是模型把这一段重写了或者接着往下写了
const FIX_MIN_RATIO = 0.5;
const FIX_MAX_RATIO = 2;

/**
 * 正文过一遍检查：{ warn: [说明], on }。有存疑的默认不勾，让作者自己看过再决定。
 * original：查后文时传要改的那一段原文，按长度比例看是不是只动了几个字。
 */
export function checkProse(parsed, { target = 0, original = null } = {}) {
    const warn = [];
    const size = parsed.content.replace(/\s/g, '').length;
    // 存疑的原因：refusal 像拒绝、length 查后文改完长短差太多、short 比要的少得多。成批跑时按它决定要不要自动重写一次
    let doubt = '';
    const before = original === null ? 0 : original.replace(/\s/g, '').length;
    if (size <= REFUSAL_MAX && REFUSAL_RE.test(parsed.content) && !(original !== null && REFUSAL_RE.test(original))) {
        warn.push('这段很短，读着像是模型在拒绝，默认不勾');
        doubt = 'refusal';
    } else if (before > 0 && (size < before * FIX_MIN_RATIO || size > before * FIX_MAX_RATIO + 60)) {
        warn.push(`原来 ${before} 字，改完 ${size} 字，差得太多：可能不只改了提到那件事的地方，默认不勾`);
        doubt = 'length';
    } else if (target > 0 && size < target * SHORT_RATIO) {
        warn.push(`只写了 ${size} 字，比要的 ${target} 字少得多，默认不勾`);
        doubt = 'short';
    }
    if (!parsed.complete && !SENT_END_RE.test(parsed.content.at(-1) ?? '')) warn.push('回复可能没写完（接着要了一次还是断在半句上）');
    return { warn, on: !doubt, doubt };
}

/**
 * 把一次回复落成这一处的结果：{ patches: [一条], log, complete }。
 * 结果仍然是一条带 edit 的补丁，和扫描那条路的补丁同一种结构：预览、勾选、导出、合成都不用另写一套。
 * fixed 标出这条补丁的位置是作者点的（没有「原句」），预览时不显示原句那一行。
 */
export function proseResult(text, spot, parsed, { style }) {
    const type = spot.replace ? 'replace' : 'insert';
    const lines = paragraphsOf(parsed.content);
    if (parsed.missing || !lines.length) {
        return {
            patches: [{
                fixed: true, type, anchor: '', content: parsed.raw.slice(0, 600), on: false,
                error: parsed.missing ? '回复里没有〓正文〓标记，分不出哪部分是正文' : '正文是空的',
            }],
            log: '', complete: parsed.complete,
        };
    }
    let start = spot.at.end;
    if (spot.replace) {
        // 缩进留在原文里，只换掉文字
        start = spot.at.start;
        while (start < spot.at.end && isSpace(text.charCodeAt(start))) start++;
    }
    const original = spot.fix ? text.slice(spot.at.start, spot.at.end) : null;
    // 查后文：模型原样抄了一遍，就是这一段不用改。不算失败，也没有改动可勾
    if (original !== null && normalizeForMatch(original) === normalizeForMatch(parsed.content)) {
        return { patches: [{ fixed: true, same: true, type, anchor: '', content: '', on: false, error: '这一段不用改（模型原样抄了一遍）' }], log: parsed.log, complete: parsed.complete };
    }
    const placed = layoutEdit(text, { start, end: spot.at.end, type }, lines, style);
    const { warn, on, doubt } = checkProse(parsed, { target: spot.fix ? 0 : Number(spot.target) || 0, original });
    return {
        patches: [{
            fixed: true, type, anchor: '', content: parsed.content, on, warn, doubt,
            edit: { start: placed.start, end: placed.end, insert: placed.insert }, removed: placed.end - placed.start, added: placed.added,
        }],
        log: parsed.log, complete: parsed.complete,
    };
}

/** 这一处上一次写出来的正文（按意见重写时发回给模型）。没有可用的结果返回空字符串。 */
export function draftOf(spot) {
    const patch = spot.result?.patches?.[0];
    return patch?.edit ? String(patch.content ?? '') : '';
}

// 重写选中的几段时最多选这么多字：再多一次请求写不完，也不是「改一处」了
export const RANGE_MAX = 3000;

/**
 * 作者点中一段（或从 para 到 paraEnd 连着的几段）后加进队列的那一条。id 以 p 开头，和扫描出来的 s<pos> 不会撞。
 * 不重写、只是接在后面写时，范围没有意义：位置就是 paraEnd 那一段的后面。
 */
export function pickedSpot({ text, index, sections, para, paraEnd = para, replace = false, want = '', target = DEFAULT_TARGET }) {
    const start = index.starts[para];
    return {
        id: `p${start}`, pos: start, at: { start, end: index.ends[Math.max(para, paraEnd)] }, replace: Boolean(replace),
        sectionTitle: sectionAt(sections, start)?.title ?? '', snippet: paraText(text, index, para).slice(0, 40),
        want, target, status: 'pending', note: '', result: null,
    };
}

/* ---- 删掉选中的 ---- */

/**
 * 删掉 at 这一段（或几段）对应的改动 { start, end, insert: '' }。
 * 整段整段删的时候连同它后面的换行和空行一起删（删到下一段开头），不然原地留一个空行；
 * 删的是长行里切出来的一块（不在行首或行尾）就只删这一块的字。
 */
export function deleteEdit(text, index, at) {
    const atLineStart = at.start === 0 || text[at.start - 1] === '\n';
    const atLineEnd = at.end >= text.length || text[at.end] === '\n';
    if (!atLineStart || !atLineEnd) return { start: at.start, end: at.end, insert: '' };
    const last = paraAt(index, at.end - 1);
    if (last + 1 < index.count) return { start: at.start, end: index.starts[last + 1], insert: '' };
    // 全书最后一段：后面没有下一段了，改成连同前面的换行一起删
    const first = paraAt(index, at.start);
    return { start: first > 0 ? index.ends[first - 1] : 0, end: at.end, insert: '' };
}

/** 「删掉选中的」不用请求模型，点了就有结果：一条默认勾上的删除补丁。 */
export function deleteResult(text, index, spot) {
    const edit = deleteEdit(text, index, spot.at);
    return {
        patches: [{ fixed: true, type: 'delete', anchor: '', content: '', on: true, warn: [], edit, removed: text.slice(spot.at.start, spot.at.end).replace(/\s/g, '').length, added: 0 }],
        log: '', complete: true,
    };
}

/* ---- 多个版本 ---- */

// 每处最多留几版：再多挑不过来，进度里也不值得存
export const MAX_VERSIONS = 5;

/**
 * 把一次写成的正文记成一版，并选中它。第一次调用时如果这一处已经有一稿（1.14.0 存下的进度没有 versions），先把那一稿补成第一版。
 * 只记写成了的（有正文）；没按格式写的、空的不进版本。
 */
export function addVersion(spot, parsed) {
    if (!Array.isArray(spot.versions)) {
        const draft = draftOf(spot);
        spot.versions = draft ? [{ content: draft, log: spot.result?.log ?? '', complete: spot.result?.complete !== false }] : [];
    }
    spot.versions.push({ content: parsed.content, log: parsed.log, complete: parsed.complete });
    if (spot.versions.length > MAX_VERSIONS) spot.versions.splice(0, spot.versions.length - MAX_VERSIONS);
    spot.pick = spot.versions.length - 1;
    return spot.versions[spot.pick];
}

/** 当前选中的那一版落成结果（切换版本时重新算位置和默认勾不勾）。没有版本返回 null。 */
export function versionResult(text, spot, { style }) {
    const version = spot.versions?.[spot.pick ?? 0];
    if (!version) return null;
    return proseResult(text, spot, { ...version, missing: false, raw: '' }, { style });
}

/** 查后文加进队列的那一条：换掉命中的那一段，要求是「只改对不上的地方」。 */
export function fixSpot({ text, index, sections, para, what }) {
    return { ...pickedSpot({ text, index, sections, para, replace: true, target: 0 }), fix: String(what ?? '').trim() };
}

/* ---- 只导出改动 ---- */

const CONTEXT_CHARS = 300;

function lineBefore(text, pos) {
    let end = pos;
    for (let i = 0; i < 4 && end > 0; i++) {
        const start = text.lastIndexOf('\n', end - 1) + 1;
        const line = text.slice(start, end).trim();
        if (line) return line.length > CONTEXT_CHARS ? `……${line.slice(-CONTEXT_CHARS)}` : line;
        end = start - 1;
    }
    return '';
}

function lineAfter(text, pos) {
    let start = pos;
    for (let i = 0; i < 4 && start < text.length; i++) {
        let end = text.indexOf('\n', start);
        if (end < 0) end = text.length;
        const line = text.slice(start, end).trim();
        if (line) return line.length > CONTEXT_CHARS ? `${line.slice(0, CONTEXT_CHARS)}……` : line;
        start = end + 1;
    }
    return '';
}

/**
 * 只有改动的那份文件：每处一个标题（章名、全书百分比），前后各带一段原文，按书里的先后排。
 * 用来不翻整本书、只读新写的部分；百分比用来在阅读器里找到原来的位置。
 */
export function changesDoc(text, sections, applied, title) {
    const parts = [`《${title}》加料改动（共 ${applied.length} 处，按书里的先后）`];
    applied.forEach((edit, i) => {
        const where = sectionAt(sections, edit.start)?.title ?? '';
        const removed = text.slice(edit.start, edit.end).trim();
        const before = lineBefore(text, edit.start);
        const after = lineAfter(text, edit.end);
        const indent = text.slice(text.lastIndexOf('\n', edit.start - 1) + 1, edit.start);
        const lead = /^\s/.test(edit.insert) || indent.trim() ? '' : indent;
        parts.push([
            `━━━ ${i + 1} / ${applied.length} · ${where} · 全书 ${percentAt(text.length, edit.start)}% ━━━`,
            before ? `【原文】${before}` : '',
            removed ? `【${edit.insert.trim() ? '换掉的原文' : '删掉的原文'}】${removed}` : '',
            // 换掉一段时缩进留在原文里、不在新内容里，这里补回来，不然第一段看着没缩进
            edit.insert.trim() ? `【新写】\n${lead}${edit.insert.replace(/^\n+|\n+$/g, '')}` : '【这一段删掉了，没有新写】',
            after ? `【原文】${after}` : '',
        ].filter(Boolean).join('\n'));
    });
    return `${parts.join('\n\n')}\n`;
}
