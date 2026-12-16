// 续写补档的纯逻辑：读原文、认章节、切段、滚动档案、拆回复、超长识别。
//
// 切段、滚动档案、两个标记、超长报错识别、按模型记上限，都照搬「AI 大纲」扩展（novel-outline-batch）
// 已经在用户预设下跑通的做法（见 NovelReading 仓库 doc/business/ai_outline.md「超长的书：分段总结」）。
// 和那边的区别：那边要的是查阅用的大纲，这里要的是续写资料，所以档案多一栏「文风要点」，
// 最后也不合并成一份大纲，而是转成世界书条目、前情提要和剧情状态。
import { parseNumber } from './volume.js';
import { readJson } from './json-repair.js';

export const MARK_OUTLINE = '〓本段大纲〓';
export const MARK_ARCHIVE = '〓更新档案〓';
export const MIN_CHUNK = 5000;
export const DEFAULT_CHUNK = 60000;
/** 档案占的比例：每段请求 = 档案 + 正文，上限里要给越写越长的档案留地方。 */
export const ARCHIVE_RESERVE = 0.3;
const MIN_CAP = 10000;
const LEARN_MIN_REQUEST = 50000;
const LEARN_MIN_CAP = 30000;

const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n));

/**
 * 只认 UTF-8 / UTF-16 / GB18030（含 GBK），国内常见 txt 都能读对。
 * 为什么不用「UTF-8 严格解码，失败就 GB18030」：网上下载的 UTF-8 txt 常在末尾截掉半个汉字或夹一两个坏字节，
 * 严格解码会因为这一个字节把整本按 GB18030 解成乱码（「绗竴绔」），界面只显示「认出 0 章」，照跑就白花一整轮补档的钱。
 * 所以按 UTF-8 宽松解码数替换符：只有零星几个（一本书里占比极低）仍按 UTF-8；多了才是真的 GBK 文件。
 * 导入大纲（draft-dialog.js）也用这个，两处规则一致。
 */
const REPLACEMENT_RE = /\uFFFD/g;
const countReplacements = text => (text.match(REPLACEMENT_RE) || []).length;

export function decode(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(buffer), charset: 'UTF-16LE' };
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(buffer), charset: 'UTF-16BE' };
    const utf8 = new TextDecoder('utf-8').decode(buffer);
    const bad = countReplacements(utf8);
    // 「≤3 个」只对够长的文本成立：短短一句 GBK 按 UTF-8 解也就两三个替换符，不加长度条件会被当成 UTF-8
    if (!bad || bad / utf8.length < 0.0001 || (bad <= 3 && utf8.length >= 3000)) return { text: utf8, charset: 'UTF-8' };
    const gb = new TextDecoder('gb18030').decode(buffer);
    // GB18030 几乎什么字节都能映射，替换符一般比 UTF-8 少得多；两边都很多（多半不是文本文件）时取少的那个
    return countReplacements(gb) <= bad ? { text: gb, charset: 'GB18030' } : { text: utf8, charset: 'UTF-8' };
}

/** 断点续跑用的书的指纹。不用 crypto.subtle：云酒馆走 http 时那不是安全上下文，取不到。 */
export function hashText(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return `${(h >>> 0).toString(16)}-${text.length}`;
}

const CHAPTER_RE = new RegExp(
    '^[ \\t\\u3000]*('
    + '第[ \\t\\u3000]*[0-9０-９零〇一二两三四五六七八九十百千万]+[ \\t\\u3000]*[章回节卷集部篇幕][^\\n]{0,40}'
    + '|(?:序章|序言|楔子|引子|尾声|终章|后记|番外|外传|完本感言|完结感言|作者的话|写在最后|写在后面|上架感言|新书推荐|新书预告)[^\\n]{0,40}'
    + '|Chapter[ \\t]+\\d+[^\\n]{0,40}'
    + ')[ \\t\\u3000]*$', 'gim');

// 不是故事正文的部分：后记、作者的话、完本感言、番外这类。续写要从故事最后一章的结尾接，不能接在作者的话或番外后面
const NON_STORY_RE = /^(?:后记|番外|外传|完本感言|完结感言|作者的话|写在最后|写在后面|上架感言|新书推荐|新书预告)/;

const toHalf = text => text.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));

/**
 * 同一章的标题去掉章号、空白和「【第一更！】」这类括号注，剩下的章名。比较「是不是又写了一遍同一章的标题」用。
 * 只有章号没有章名（「第三章」）时返回空串。
 */
function chapterName(title) {
    return toHalf(title)
        .replace(/^(?:第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[卷集部篇][ \t\u3000]*)?第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节]/, '')
        .replace(/[【（(\[][^】）)\]]*[】）)\]]/g, '')
        // 只留文字和数字：重写的那行标点常对不上（「再见小医仙.」「底牌，三色火莲！」和「底牌 三色火莲」）
        .replace(/[^\p{L}\p{N}]/gu, '');
}

// 一章标题里「第几章」那一截，比较夹在中间的行用
const NUMBER_PART_RE = /第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节]/;

// 夹在中间的重写行去掉章号和章名后最多还剩几个字（书名、「vip」这类）；正文里提到「第三章」的句子剩下的远比这多
const TITLE_LINE_REST = 8;

/**
 * 夹在章节标题和它的重写行之间的那几行，是不是也只是在重写这一章的标题（「斗破苍穹  第三百零三章  加老的实力」这种带书名的）：
 * 最多三行，每行写着同一个章号或同一个章名，去掉它们以后只剩几个字。有一行是正文就不算重复。
 */
function onlyTitleLines(gap, prev) {
    const name = chapterName(prev.title);
    const number = toHalf(prev.title).match(NUMBER_PART_RE)?.[0].replace(/\s+/g, '') ?? '';
    const lines = gap.split('\n').map(line => line.trim()).filter(Boolean);
    return lines.length <= 3 && lines.every(line => {
        let plain = toHalf(line).replace(/[^\p{L}\p{N}]/gu, '');
        const numberPlain = number.replace(/[^\p{L}\p{N}]/gu, '');
        if (!(numberPlain && plain.includes(numberPlain)) && !(name && plain.includes(name))) return false;
        if (numberPlain) plain = plain.replace(numberPlain, '');
        if (name) plain = plain.replace(name, '');
        return [...plain].length <= TITLE_LINE_REST;
    });
}

/**
 * 紧跟在上一个章节标题后面（中间只有空白）、说的又是同一章的那一行：网上下载的 txt 常在正文开头把章名再写一两遍
 * （「第八百章 换丹集会【第一更！】」下面缩进着「第八百章 换丹集会」），不去掉的话一本 1600 多章的书认出 4000 多章，
 * 按章号截、「最后几章」、切段的边界都跟着错（截到「第120章」会只截到它标题那一行）。
 * 同一章：章号相同，或者章名相同（重写的那行章号偶尔写错，比如「第一千五百六十八章 搜寻」下面跟着「第一千五百章搜寻」）。
 * 中间只能是空白，或者同样在重写这一章标题的短行（`onlyTitleLines`）；中间有正文、或者上一个是卷标题的都不算
 * （「第一卷 xx」下面紧跟「第一章 xx」是正常的）。
 */
function repeatsPrevious(text, prev, chapter) {
    if (!prev || prev.volume !== null || chapter.volume !== null) return false;
    if (!onlyTitleLines(text.slice(prev.end, chapter.pos), prev)) return false;
    if (chapter.number !== null && chapter.number === prev.number) return true;
    const name = chapterName(chapter.title);
    return Boolean(name) && name === chapterName(prev.title);
}

/** 章节标题的位置。认出来的不到 5 个就当作没有章节（免得把正文里偶然一句「第三章」当成分界）。 */
export function findChapters(text) {
    const out = [];
    // 上一个认出来的标题（含被当成重复跳过的那行）：连着重复两遍时，第三行要和第二行比空白
    let prev = null;
    for (const m of text.matchAll(CHAPTER_RE)) {
        const title = m[1].trim();
        // 「第一卷 第三章 标题」一行既写卷又写章：算一章（卷号记在 inVolume），只有卷名的行才算卷标题。
        // 以前先认行首的「第N卷」，这种书整本一章都认不出来
        const chapter = toHalf(title).match(/^(?:第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷集部篇][ \t\u3000]*)?第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节]/);
        const volume = chapter ? null : toHalf(title).match(/^第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷集部篇]/);
        const found = {
            pos: m.index,
            title,
            number: chapter ? parseNumber(chapter[2].replace(/万/g, '')) : null,
            volume: volume ? parseNumber(volume[1]) : null,
            inVolume: chapter?.[1] ? parseNumber(chapter[1]) : null,
        };
        const repeated = repeatsPrevious(text, prev, found);
        // 跳过的那行也记成「上一个」（但比章号章名时仍用真正那一章的）：标题写三遍时第三行才能接着认出来
        prev = repeated ? { ...prev, end: m.index + m[0].length } : { ...found, end: m.index + m[0].length };
        if (!repeated) out.push(found);
    }
    return out.length >= 5 ? out : [];
}

/**
 * 只用到第 n 章：截掉第 n 章之后的全部内容。续写弹窗 1.18.0 起改用 cutChoices / cutAt（按位置截），
 * 这个函数留着当单测里的对照：按章号截出来的和按位置截出来的必须一字不差，旧进度的指纹才不变。
 * 按标题里的章号找，不按第几个标题数：书里常夹着序章、番外、卷标题，数出来的和作者说的「第 120 章」对不上。
 * 同一个章号出现多次（分卷后章号重新从 1 编）时取第一个，并返回 repeated 让界面提醒。
 * 返回 { text, title, repeated } 或 { error }。
 */
export function cutAtChapter(text, n) {
    const chapters = findChapters(text);
    if (!chapters.length) return { error: '这本书没认出章节标题，没法按章截。' };
    const hits = chapters.filter(c => c.volume === null && c.number === n);
    if (!hits.length) return { error: `没找到标题是「第${n}章」的一章。` };
    const chapter = hits[0];
    const next = chapters.find(c => c.pos > chapter.pos);
    return { text: next ? text.slice(0, next.pos).replace(/\s+$/, '\n') : text, title: chapter.title, repeated: hits.length > 1 };
}

/* ---- 只用到哪里：按位置截 ---- */

const PERCENT_RE = /^(\d+(?:\.\d+)?)\s*[%％]$/;
// 粘贴一句原文时，去掉标点后至少这么长才做「标点对不上也算」的查找：短了到处都能对上
const CUT_FUZZY_MIN = 8;
const CUT_FUZZY_MAX = 60;
const CUT_LIMIT = 20;
const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 「只用到哪里」能对上的地方：{ choices: [{ end, at, title, percent, how }], error }。
 * query 可以是章号（纯数字，按标题里的「第 N 章」找）、章名里的字、全书百分比（「43.5%」）、粘贴的一句原文。
 * end 是截断的位置：落在 at 所在那一章的末尾（下一个标题之前），不截在章中间 ——
 * 续写和改走向都从「上一章写完」接着往下排章号，截在半章里，章号和接续的原文都对不上。
 * 认不出章节的书没有章末可言，落在 at 所在那一段的末尾。
 * 同一个章号出现几次（分卷后章号重编）、一句话出现几次，各列一条，按书里的先后，让作者自己挑；同一章里的几处只列一条。
 */
export function cutChoices(text, query, { limit = CUT_LIMIT } = {}) {
    const source = String(text ?? '');
    const input = String(query ?? '').trim();
    if (!input || !source) return { choices: [] };
    const { chapters, real, endAfter, titleAt, percentOf } = locator(source);
    const choices = [];
    const add = (at, how, title = null) => {
        const end = endAfter(at);
        title ??= titleAt(Math.min(at, end - 1));
        if (choices.some(choice => choice.end === end)) return;
        choices.push({ end, at, title, percent: percentOf(end), how });
    };
    const percent = input.match(PERCENT_RE);
    if (percent) {
        const value = Math.min(100, Math.max(0, Number(percent[1])));
        add(Math.min(source.length - 1, Math.floor((source.length * value) / 100)), 'percent');
        return { choices };
    }
    if (/^\d+$/.test(input)) {
        if (!real.length) return { choices, error: '这本书没认出章节标题，没法按章号截：填全书百分比（如 43.5%），或者粘贴一句原文。' };
        const n = Number(input);
        for (const chapter of real.filter(c => c.number === n)) {
            if (choices.length >= limit) break;
            // 分卷后章号重编的书，光写「第 3 章」分不清是哪一卷的：带上它前面最近的卷标题
            const volume = chapters.filter(c => c.volume !== null && c.pos < chapter.pos).at(-1);
            add(chapter.pos, 'chapter', volume && chapter.inVolume === null ? `${volume.title} · ${chapter.title}` : chapter.title);
        }
        return choices.length ? { choices } : { choices, error: `没找到标题是「第${n}章」的一章。` };
    }
    for (const chapter of real) {
        if (choices.length >= limit) break;
        if (chapter.title.includes(input)) add(chapter.pos, 'title', chapter.title);
    }
    if (choices.length) return { choices };
    for (let at = source.indexOf(input); at >= 0 && choices.length < limit; at = source.indexOf(input, at + input.length)) add(at, 'sentence');
    if (choices.length) return { choices };
    // 从阅读器里手抄的句子，标点和空格常常对不上：字与字之间允许夹几个非文字的字符
    const chars = [...input.replace(/[^\p{L}\p{N}]/gu, '')];
    if (chars.length >= CUT_FUZZY_MIN) {
        const re = new RegExp(chars.slice(0, CUT_FUZZY_MAX).map(escapeRe).join('[^\\p{L}\\p{N}]{0,6}'), 'gu');
        for (const match of source.matchAll(re)) {
            if (choices.length >= limit) break;
            add(match.index, 'sentence');
        }
    }
    return choices.length ? { choices } : { choices, error: '没找到。可以填章号、章名里的字、全书百分比（如 43.5%），或者粘贴一句原文。' };
}

/**
 * 截在 at 这个位置所在那一章的末尾，和 cutChoices 的一条同样的形状。改走向「分岔在这一段之前」用：
 * 补档的段多半从章节标题处开始，传段首前一个字，截到的就是上一章的末尾，正好是段的边界（不用补读一截）。
 */
export function cutChoiceAt(text, at) {
    const source = String(text ?? '');
    if (!source) return null;
    const { endAfter, titleAt, percentOf } = locator(source);
    const pos = Math.max(0, Math.min(at, source.length - 1));
    const end = endAfter(pos);
    return { end, at: pos, title: titleAt(Math.min(pos, end - 1)), percent: percentOf(end), how: 'position' };
}

/** cutChoices 和 cutChoiceAt 共用的定位规则：截在哪（章末 / 段末）、那一处叫什么、在全书百分之几。 */
function locator(source) {
    const chapters = findChapters(source);
    const real = chapters.filter(c => c.volume === null);
    const endAfter = at => {
        if (!chapters.length) {
            const nl = source.indexOf('\n', at);
            return nl < 0 ? source.length : nl;
        }
        const end = chapters.find(c => c.pos > at)?.pos ?? source.length;
        // 落在卷标题那一行上（百分比、一句卷名）：截到卷标题之前，不然末尾挂着一个空的卷标题，续写会以为新的一卷开始了
        const head = chapters.filter(c => c.pos < end).at(-1);
        return head && head.volume !== null && head.pos > 0 ? head.pos : end;
    };
    const titleAt = at => {
        const chapter = real.filter(c => c.pos <= at).at(-1);
        if (chapter) return chapter.title;
        const start = source.lastIndexOf('\n', at - 1) + 1;
        const line = source.slice(start, endAfter(at)).trim();
        return `「${line.slice(0, 20)}${line.length > 20 ? '…' : ''}」这一段`;
    };
    const percentOf = at => Math.round((at / source.length) * 1000) / 10;
    return { chapters, real, endAfter, titleAt, percentOf };
}

/**
 * 截到 end 为止，末尾空白换成一个换行。和 cutAtChapter 截出来的一字不差：同一处截出来的文字一样，指纹才一样，
 * 旧进度（按章号截的）换成按位置截之后还认得出来。截到全书末尾就是原文本身（不补换行，不然和「全书」成了两本书）。
 */
export function cutAt(text, end) {
    const source = String(text ?? '');
    return end >= source.length ? source : source.slice(0, end).replace(/\s*$/, '\n');
}

/** 从结尾往前截一段，尽量从段落开头截，免得开头是半句话。 */
export function tailOf(text, length) {
    const chars = [...String(text ?? '').trim()];
    if (chars.length <= length) return chars.join('');
    const tail = chars.slice(-length).join('');
    const cut = tail.indexOf('\n');
    return cut > 0 && cut < length / 3 ? tail.slice(cut + 1) : tail;
}

/**
 * 原作的基本信息：最后一章（标题、章号、正文）、最后一卷的卷号、结尾原文、文风样本。
 * 文风样本取倒数第二章的开头一段：最后一章的结尾已经作为「上一卷结尾」单独带着，两者不重复。
 */
export function bookInfo(fullText, { endingChars = 1200, sampleChars = 1500, end = null } = {}) {
    // end：改走向的分岔点。章节在整本上认、再只留分岔点之前的：分岔点很靠前时，前面那一截不到 5 个标题，
    // 单独拿那一截去认会整本认不出章节，续写的章号、最后一章、结尾全空
    const text = end === null ? fullText : cutAt(fullText, end);
    const all = findChapters(fullText);
    const chapters = end === null ? all : all.filter(c => c.pos < text.length);
    const real = chapters.filter(c => c.volume === null);
    // 最后一章取故事正文的最后一章：txt 末尾常跟着后记、完本感言、番外，拿它们当「原作结尾」，续写就从作者的话或番外接着写了
    const story = real.filter(c => !NON_STORY_RE.test(c.title));
    const last = story.at(-1) ?? real.at(-1) ?? null;
    // 最后一章的正文截到下一个标题之前：认不出标题的感言（比如只写了「感谢大家」）没办法，认得出的不算进结尾
    const next = last ? chapters.find(c => c.pos > last.pos) : null;
    const lastText = last ? text.slice(last.pos, next ? next.pos : undefined) : text.slice(-20000);
    const before = (story.length ? story : real).at(-2);
    const sampleSource = before ? text.slice(before.pos, last.pos) : text.slice(Math.max(0, text.length - 8000), Math.max(0, text.length - 3000));
    const volumes = chapters.filter(c => c.volume !== null);
    const numbered = (story.length ? story : real).filter(c => c.number !== null);
    return {
        chars: text.length,
        chapterCount: real.length,
        chapters: real,
        lastChapterTitle: last?.title ?? '',
        lastChapterNumber: numbered.at(-1)?.number ?? (real.length || null),
        lastVolume: volumes.at(-1)?.volume ?? real.findLast(c => c.inVolume !== null)?.inVolume ?? null,
        // 每卷章号重编：续写卷从第 1 章编起（见 continuation.js 创建并绑定时的 lastChapter）
        // 按整本认：分岔在第一卷里时，分岔点之前还没出现过重编，但新写的一卷照原作的编法也该从 1 起
        renumbered: renumbersByVolume(all),
        ending: tailOf(lastText, endingChars),
        styleSample: [...sampleSource.trim()].slice(0, sampleChars).join(''),
    };
}

/**
 * 把 text 从 from 开始切成每段不超过 size 字的若干段（只记位置），照搬 AI 大纲的 makeChunks：
 * 尽量切在章节标题前、一章就超过 size 时退而求其次切在换行处；各段尽量一样大。
 */
export function makeChunks(text, size, from = 0, firstIdx = 1) {
    const len = text.length;
    const chapters = findChapters(text);
    const chunks = [];
    let s = from;
    while (s < len) {
        let e;
        if (len - s <= size) {
            e = len;
        } else {
            const even = Math.ceil((len - s) / Math.ceil((len - s) / size));
            const hi = s + size;
            const want = s + even;
            let best = -1;
            for (const c of chapters) {
                if (c.pos <= s) continue;
                if (c.pos > hi) break;
                if (best < 0 || Math.abs(c.pos - want) < Math.abs(best - want)) best = c.pos;
            }
            if (best < 0 || best - s < even * 0.5) {
                // 换行离段首太近（标题后面紧跟一大段不换行的正文时，落在标题行末尾）会切出只有几个字的一段，宁可硬切
                const tooClose = at => at <= s || at - s < even * 0.3;
                let nl = text.lastIndexOf('\n', want);
                if (tooClose(nl)) nl = text.lastIndexOf('\n', hi - 1);
                e = tooClose(nl) ? safeCut(text, hi) : nl + 1;
            } else {
                e = best;
            }
        }
        if (text.slice(s, e).trim()) {
            const inside = chapters.filter(c => c.pos >= s && c.pos < e);
            const a = inside[0]?.title;
            const b = inside.at(-1)?.title;
            const range = !a ? `第 ${wan(s)}～${wan(e)} 字` : (a === b ? a : `${a} ～ ${b}`);
            chunks.push({ idx: firstIdx + chunks.length, start: s, end: e, chars: e - s, range, status: 'pending' });
        }
        s = e;
    }
    return chunks;
}

/** 硬切时别把一对代理字符（扩展区生僻字、emoji）切开：孤立的半个字符发给接口可能被直接 400 拒掉 */
function safeCut(text, at) {
    const code = text.charCodeAt(at - 1);
    return code >= 0xD800 && code <= 0xDBFF ? at - 1 : at;
}

/**
 * 方式 B 只补最后几章：从故事正文倒数第 n 章的标题处开始。认不出章节时退回最后 6 万字。
 * 番外、后记、完本感言不算章：书末跟着十几篇番外时，按全部标题数会从「番外3」开始补，
 * 正文最后几章一章都没进档案，而续写的接续点（bookInfo）取的却是正文最后一章，两边对不上。
 * 起点之后的番外照样在补档范围里（一直补到文末），只是不占「最后 n 章」的名额。
 */
export function tailStart(text, lastChapters) {
    const chapters = findChapters(text).filter(c => c.volume === null);
    const story = chapters.filter(c => !NON_STORY_RE.test(c.title));
    const pool = story.length ? story : chapters;
    if (pool.length) return pool[Math.max(0, pool.length - lastChapters)].pos;
    return Math.max(0, text.length - DEFAULT_CHUNK);
}

/* ---- 超长识别（照搬 AI 大纲：宁可漏认也不错认） ---- */

const TOO_LONG_RE = new RegExp([
    'token count', 'maximum number of tokens', 'maximum context', 'context[ _-]?(length|window)',
    '(prompt|input|content|message).{0,20}too (long|large)', '(request|payload|body|entity).{0,20}too large',
    'too many tokens', 'token limit', 'tokens?.{0,30}exceed', 'exceed.{0,40}tokens?', '\\b413\\b',
    '超长', '过长', '太长', '超出.{0,12}(上下文|长度|限制|token)', '(上下文|长度|token).{0,12}(超出|超过|超限)',
].join('|'), 'i');
const NOT_TOO_LONG_RE = /rate.?limit|per.?min|quota|max_tokens|completion tokens|output tokens|频率|限流|配额|\b429\b/i;
export const isTooLongError = message => !!message && TOO_LONG_RE.test(message) && !NOT_TOO_LONG_RE.test(message);

/**
 * 只有 HTTP 状态文字、没有具体原因的报错。酒馆后端转发「OpenAI 兼容」接口（自定义地址、中转站）的失败时，
 * 只回一个 statusText（比如 Bad Request），接口的原话只打在酒馆服务器的控制台里，扩展拿不到。
 * 分段请求本来就大，这种报错多半是内容太长，调用方可以按「可能超长」切小再试，但不能据此记上限。
 */
const GENERIC_ERROR_RE = /^(bad request|payload too large|request entity too large|response not ok|unknown error occurred|internal server error|api request failed|\d{3})$/i;
export function isGenericError(message) {
    const reason = String(message ?? '').split('：').pop().trim();
    return GENERIC_ERROR_RE.test(reason) || /\b413\b/.test(reason);
}

/**
 * 模型方按内容拦下的报错（Gemini 的 PROHIBITED_CONTENT、RECITATION 这类）。
 * 和超长、网络错误不同：同一段原文发给同一个模型，重试几次结果一样，只白等；要换模型或跳过。
 */
const BLOCKED_RE = /PROHIBITED_CONTENT|blockReason|block_reason|\b(SAFETY|RECITATION|BLOCKLIST|SPII)\b|content[_ ]filter|内容.{0,6}(拦截|屏蔽|违规)/i;
export const isBlockedError = message => !!message && BLOCKED_RE.test(message);

/** 从报错里读「上限 / 实际」的比例，读不出来返回 null。规则见 AI 大纲的 limitRatio。 */
export function limitRatio(message) {
    const text = String(message ?? '');
    const nums = [];
    for (const m of text.matchAll(/[\w.,]+/g)) {
        const t = m[0].replace(/[.,]+$/, '');
        if (!/^(\d{1,3}(,\d{3})+|\d{4,9})$/.test(t)) continue;
        const n = Number(t.replace(/,/g, ''));
        if (n >= 1000) nums.push({ n, at: m.index, end: m.index + t.length });
    }
    if (nums.length < 2) return null;
    const used = Math.max(...nums.map(x => x.n));
    const below = nums.filter(x => x.n < used && x.n >= used * 0.2);
    if (!below.length) return null;
    const LIMIT_WORD = /max|limit|allow|上限|最大|最多|限制/i;
    const named = below.filter(x => LIMIT_WORD.test(text.slice(Math.max(0, x.at - 40), x.at)) || LIMIT_WORD.test(text.slice(x.end, x.end + 12)));
    return Math.max(...(named.length ? named : below).map(x => x.n)) / used;
}

/**
 * 接口拒了一次 chars 字的请求：算出这个模型新的「单次最多发多少字」，不记时返回 0。
 * entry = { cap, ok }，原地修改。两道防误判的闸照搬 AI 大纲：不到 5 万字被拒不记；记下的数不低于 3 万、不低于成功过的一半。
 */
export function learnCap(entry, chars, error) {
    if (chars < LEARN_MIN_REQUEST) return 0;
    const ok = entry.ok || 0;
    const ratio = limitRatio(error);
    let cap = ratio ? chars * ratio * 0.9 : Math.max(chars * 0.6, Math.min(ok, chars * 0.9));
    cap = Math.max(LEARN_MIN_CAP, Math.floor(ok * 0.5), Math.floor(cap));
    if (entry.cap > 0) cap = Math.min(cap, entry.cap);
    entry.cap = cap;
    entry.learned = true;
    return cap;
}

export function chunkCharsForCap(cap) {
    return cap > 0 ? Math.max(MIN_CHUNK, Math.floor(Math.max(MIN_CAP, cap) * (1 - ARCHIVE_RESERVE))) : DEFAULT_CHUNK;
}

/* ---- 每段的提示词、拼消息、拆回复 ---- */

export const CHUNK_INSTRUCTIONS = `你在为续写一部已有的长篇小说整理资料。原文太长，分成几部分依次整理，每次给你「档案」（到上一部分为止的情况）和这一部分的「正文」。
请输出两段内容。每段开头单独一行写标记，标记要原样照抄：

${MARK_OUTLINE}
只为【正文】这一部分写详细大纲：按章节顺序，写清楚发生了什么、谁做了什么、结果如何。不要重复【档案】里已有的内容。

${MARK_ARCHIVE}
在【档案】的基础上，结合这一部分正文，输出一份更新后的完整档案（要整份重写，不是只写变化；【档案】为空就从头建立）。包含以下五栏：
一、故事至今梗概：按时间顺序。越早的部分越概括，最近的部分保留细节。
二、人物表：每人写明姓名、别名或称号、身份、性格、当前状态与所在位置、实力或处境、与其他人物的关系；已退场的注明结局。
三、世界观与设定：势力、地点、力量体系、重要物品和规则。
四、未回收的伏笔与未解决的冲突：新出现的加进来，已经回收或解决的删掉。
五、文风要点：叙事视角和人称、句式长短、对白风格、常用的描写手法和节奏，供续写模仿。

只依据原文，不要推测后续，不要编造结局。全部写完后，最后单独一行写「【完】」。`;

/** 一段要发出去的内容：档案在前、正文在后。 */
export function composeChunkBody(title, chunk, total, chunkText, archive) {
    return `《${title}》\n\n【档案：本书到上一部分为止的情况】\n\n${archive || '（这是第一部分，还没有档案）'}\n\n`
        + `【正文：第 ${chunk.idx}/${total} 部分（${chunk.range}）】\n\n${chunkText}`;
}

/**
 * 方式 B 的起始档案：用户贴的全书大纲。说清楚它不是档案格式，免得模型照抄。
 * until：截过的书（只用到某处、改走向的分岔点）截到的那一章。贴的大纲一般是全书的，不说的话截掉的剧情会进档案，
 * 再进世界书的人物和剧情状态，续写时模型就知道了「后来」的事
 */
export function seedArchive(outline, until = '') {
    if (!outline) return '';
    const cut = until ? `这次只用到「${until}」为止：大纲里在那之后的内容不算，不要写进档案。` : '';
    return `（以下是这本书的全书大纲，作为档案的起点。${cut}请在此基础上，结合正文建立完整的五栏档案。）\n\n${outline}`;
}

/**
 * 某一段开跑时带的档案：第一段用起始档案（方式 B 是贴的大纲），之后用上一段整理出的档案。
 * 上一段的结果读不到（被「丢弃」、清了浏览器数据）时抛错，不拿空档案接着跑：
 * 空档案跑下去不会报错（「档案变短」的检查拿 0 字比也不触发），要到第三步才发现，中间每一段的钱都白花了。
 */
export function archiveForChunk(prev, record, seed) {
    if (!prev) return seed;
    const archive = record?.split?.archive;
    if (typeof archive === 'string') return archive;
    throw new Error(`第 ${prev.idx} 段的整理结果不在浏览器里了（可能被丢弃，或者清过浏览器数据），没法接着往下补档。点「从头重来」重新补。`);
}

function lastMark(text, mark) {
    const name = mark.replace(/〓/g, '');
    let hit = null;
    for (const m of text.matchAll(new RegExp(`^[^\\n〓]{0,10}〓\\s*${name}\\s*〓[^\\n]*$`, 'gm'))) hit = m;
    return hit;
}

const tidy = t => String(t ?? '').replace(/\n{3,}/g, '\n\n').trim();

/** 拆成 { outline, archive }，拆不出来返回 null。取每个标记最后一次出现的位置，两段先后不强求。 */
export function splitReply(text) {
    const t = String(text ?? '');
    const a = lastMark(t, MARK_ARCHIVE);
    if (!a) return null;
    const o = lastMark(t, MARK_OUTLINE);
    const aEnd = a.index + a[0].length;
    let outline;
    let archive;
    if (o && o.index > a.index) {
        archive = t.slice(aEnd, o.index);
        outline = t.slice(o.index + o[0].length);
    } else {
        outline = t.slice(o ? o.index + o[0].length : 0, a.index);
        archive = t.slice(aEnd);
    }
    outline = tidy(outline);
    archive = tidy(archive);
    return outline && archive ? { outline, archive } : null;
}

/** 三条可疑检查（照搬 AI 大纲）：档案坏了，后面每一段都会跟着坏，所以要停下来让人看一眼。 */
export function doubtsOf(split, previousLength) {
    const doubts = [];
    if (split.outline.length < 100) doubts.push(`本段大纲只有 ${split.outline.length} 字`);
    if (!split.archive.includes('伏笔')) doubts.push('档案里没有「伏笔」那一栏，可能被回复长度截断了');
    if (previousLength > 0 && split.archive.length < previousLength * 0.6) doubts.push(`档案从 ${previousLength} 字缩到 ${split.archive.length} 字，可能只写了变化、没有整份重写`);
    return doubts;
}

/* ---- 补档完成后：转成世界书 ---- */

/** 生成世界书时给模型的资料：最终档案 + 最近几段的详细大纲（剧情状态要靠它们写准）+ 方式 B 的全书大纲。 */
export function composeMaterial({ title, archive, parts, outline, lastChapterTitle, fork = false, until = '' }) {
    const recent = parts.slice(-3).map(p => `＝ 第 ${p.idx} 部分（${p.range}）＝\n${p.outline}`).join('\n\n');
    // 改走向：资料只到分岔点。说明「原作后面还有、但不算」，模型才不会把档案外它自己知道的原作剧情写进人物和状态
    const head = fork
        ? `《${title}》已有的整理资料，截至原作的${lastChapterTitle ? `「${lastChapterTitle}」` : '分岔点'}。作者要从这里起改写后面的剧情：把这里当作原作的结尾，后面的原作剧情一律不算。下面不是小说原文。`
        : `《${title}》已有的整理资料，截至原作最后一章${lastChapterTitle ? `（${lastChapterTitle}）` : ''}。下面不是小说原文。`;
    return [
        head,
        outline ? `━━━━ 全书大纲${until ? `（作者贴的整本大纲，只用到「${until}」为止，之后的内容不算）` : ''} ━━━━\n${outline}` : '',
        `━━━━ 全书档案 ━━━━\n${archive}`,
        recent ? `━━━━ 最近几部分的详细大纲 ━━━━\n${recent}` : '',
    ].filter(Boolean).join('\n\n');
}

export function continueBuildInstructions(recapLimit, stateLimit) {
    return `你负责把一部已有长篇小说的整理资料，转成续写用的世界书。资料截至原作最后一章，包括全书档案（梗概、人物表、设定、伏笔、文风要点）和最近几部分的详细大纲。
只返回 JSON：{"foundation":"","lore":[{"title":"","keywords":[""],"content":""}],"recap":"","state":"","style":""}
foundation：核心前提、稳定的世界规则、题材基调，每项一两句，全文 800 字以内（每次请求都会发送，具体设定放进 lore）。
lore：主要人物、地点、势力、力量体系、重要物品。每条只写截至原作结尾、会持续一段时间的状态（身份、实力境界、立场、人际关系、对主要人物的称呼（原作结尾时的叫法，分场合的分开写）、持有的重要物品、长期目标），过去的经历压成一两句因果；此刻在哪、在做什么、伤势、信息差写进 state，不写进条目。已死亡或退场的，只有后文可能被提起时才建，一行写明结局。keywords 只用全名和独特的别名，不用单字和泛称。每条 300 字以内。
recap：从开篇到原作结尾的全书前情，${recapLimit} 字以内，只保留理解后文必需的主线和因果；还在进行的支线和配角线（感情线、成长线等）各用一句话写清走到哪一步。
state：截至原作最后一章「此刻的处境」，用简短条目写接续点、时间、主要人物此刻在哪、在做什么、伤势、谁知道什么（信息差）、道具去向、未回收的伏笔与未解决的冲突，${stateLimit} 字以内。身份、实力、立场、关系这类长期设定已经写在 lore 里，state 不重复。
style：原作的文风要点，200 字以内。
只依据资料，不要推测后续。`;
}

/** 解析转成世界书的结果。不要求每个字段都有，缺的留空由用户在预览里补。 */
export function parseContinuation(response) {
    const text = String(response ?? '');
    let data;
    try {
        data = readJson(text);
    } catch {
        throw new Error('模型没有返回可读取的世界书结构，请重新生成。');
    }
    const str = value => (typeof value === 'string' ? value.trim() : '');
    const lore = (Array.isArray(data.lore) ? data.lore : [])
        .filter(item => str(item?.title) && str(item?.content))
        .map(item => {
            const title = str(item.title);
            const keys = [...new Set((Array.isArray(item.keywords) ? item.keywords : []).filter(k => typeof k === 'string').map(k => k.trim()).filter(k => [...k].length >= 2))];
            return { title, content: str(item.content), keys: keys.length ? keys : [title] };
        });
    return { foundation: str(data.foundation), lore, recap: str(data.recap), state: str(data.state), style: str(data.style) };
}

/** 续写讨论之后，把讨论里定下的续写方向整理成总纲。 */
export const PLAN_INSTRUCTIONS = `你负责把作者和 AI 关于「续写一部已有小说」的讨论，整理成续写部分的全书总纲。世界书里已经有原作的设定、前情和截至原作结尾的剧情状态，总纲只写原作之后的计划。
判断标准：作者明确同意、采纳，或者后来的讨论以它为前提继续推进的，算定案；被否定、被替换、作者没有回应的不算；前后矛盾以最后确认的为准。作者作为附件上传的资料（标着「【附件《文件名》开始】」）和作者自己说的话同等对待。
按卷写：每卷的主线目标、关键节点、承接原作的哪些伏笔、收卷时的状态。没有定下的部分写「待定」，不要自己补；讨论没说续写到哪一卷结束，就在最后写一行「第N卷之后：待定」，不要替作者补结局。
只输出总纲正文，省略分析和 Markdown 代码块。`;

/* ---- 只借设定开新书：从补档资料里提取纯设定 ---- */

// 提取结果里的分节标题。核心机制和题材元素分开：换题材时要知道哪些是骨架（留）、哪些是外皮（先改）
export const BORROW_SECTIONS = ['核心机制', '题材元素', '世界规则', '体系', '地理', '势力与组织', '历史与世界级事件', '隐藏真相'];
export const BORROW_CAST = '【原作人物】';
export const BORROW_STYLE = '【文风要点】';
// 填进输入框的素材标题。整理定案的补充说明靠这几个字认出「这条是素材」，改了要一起改 DIGEST 的说明
export const BORROW_HEAD = '【借用设定素材';

/**
 * 提取设定的系统说明。keepCast：原作人物保留作背景；withStyle：顺带写文风要点（建世界书时可加文风样本条目）。
 * 为什么不直接复用续写的「生成条目」：那条要的是「截至原作结尾的当前情况」，人物、前情、剧情状态全是原作剧情，
 * 借设定开新书时正好一样都不要；而且这里的结果只是素材，后面还要按新题材改造，所以出成一整段可读的文字，不拆条目。
 */
export function borrowInstructions({ keepCast = false, withStyle = false } = {}) {
    const cast = keepCast
        ? `原作人物可以保留作背景（传说、前辈、势力首领），但不当主角：放进单独一节「${BORROW_CAST}」，每人一行，只写身份和在这个世界里的地位，不写原作里的经历。其他各节照常写。`
        : `其他各节不写任何原作人物的名字：要提到时换成身份（比如「某宗宗主」「第一位通关者」）。最后单独一节「${BORROW_CAST}」，只列原作里有名有姓的人物名字，用顿号隔开，不写别的（插件用它检查有没有漏掉的名字，不会发给后面的讨论）。`;
    const style = withStyle ? `再单独一节「${BORROW_STYLE}」，200 字以内，写原作的叙述视角、句式、节奏、对白特点。` : '';
    return `你负责从一部已有长篇小说的整理资料里提取世界设定，作者要借这套设定写一本新书：人物和主线全部重新设计，题材和风格也可能改。
只要世界本身，不要原作的故事：不写主角经历、剧情进展、人物关系的变化。
按下面几节输出，每节标题单独一行，用【】括起来，资料里没有的节写「（资料里没有）」：
【核心机制】这套设定真正的骨架，换了题材也可能保留的部分（比如无限流的主空间、副本、任务与奖励、强化、死亡规则；修仙的境界与资源；等等，按原作取舍）
【题材元素】属于原题材的外皮：气氛、怪物或敌人的种类、场景风格、常见桥段。作者换题材时首先要改这一节
【世界规则】世界怎么运转，铁律，能力或优势的代价与限制
【体系】力量、等级、身份或社会体系，晋升条件和限制
【地理】主要地域、场所和它们的特点
【势力与组织】按原作开篇时的格局写：势力、立场、彼此的关系；原作期间的变化不写在这里
【历史与世界级事件】世界的来历；原作期间发生的世界级大事也写在这里，标明「原作期间」
【隐藏真相】原作后期才揭开的设定，标明是在什么程度上揭开的
${cast}
${style}
具体到能直接拿来用：保留名词、数字、规则和代价，不要写「神秘的力量」这种空话，不要润色成小说语言。只依据资料，不要推测，也不要替作者改造。`;
}

/** 提取设定用的资料：档案（设定栏是主要依据）+ 开头两段的大纲（开篇格局要靠它们）+ 最后一段的大纲 + 方式 B 的全书大纲。 */
export function composeBorrowMaterial({ title, archive, parts, outline }) {
    const pick = parts.length <= 3 ? parts : [...parts.slice(0, 2), parts.at(-1)];
    const outlines = pick.map(p => `＝ 第 ${p.idx} 部分（${p.range}）＝\n${p.outline}`).join('\n\n');
    return [
        `《${title}》的整理资料。下面不是小说原文。`,
        outline ? `━━━━ 全书大纲 ━━━━\n${outline}` : '',
        `━━━━ 全书档案（截至原作结尾） ━━━━\n${archive}`,
        outlines ? `━━━━ 开头和结尾几部分的详细大纲 ━━━━\n${outlines}` : '',
    ].filter(Boolean).join('\n\n');
}

const sectionAt = (text, title) => {
    const match = String(text).match(new RegExp(`^[ \\t#*>]*${title.replace(/[【】]/g, m => `\\${m}`)}[ \\t*]*`, 'm'));
    return match ? match.index : -1;
};

/**
 * 拆提取结果：{ setting, names, style }。不拿 JSON：几千字的设定塞进 JSON 字符串，模型很容易把引号和换行写坏。
 * keepCast 时【原作人物】是给讨论看的背景，留在设定里；不留时那一节只是检查用的名单，从设定里拿掉。
 */
export function parseBorrow(response, { keepCast = false } = {}) {
    let text = String(response ?? '').replace(/^```[^\n]*\n|\n```\s*$/g, '').trim();
    const first = Math.min(...BORROW_SECTIONS.map(title => sectionAt(text, `【${title}】`)).filter(at => at >= 0));
    if (!Number.isFinite(first)) throw new Error('模型没有按格式输出（找不到【核心机制】【世界规则】这些分节），可能是预设里的写作类条目压过了任务：点开第三步「模型」一行下的「预设条目与回复长度」，改成「只带勾选的」、只留破限再试。');
    text = text.slice(first);
    let style = '';
    const styleAt = sectionAt(text, BORROW_STYLE);
    if (styleAt >= 0) {
        const rest = text.slice(styleAt);
        const next = sectionAt(rest.slice(BORROW_STYLE.length), BORROW_CAST);
        const end = next >= 0 ? styleAt + BORROW_STYLE.length + next : text.length;
        style = text.slice(styleAt, end).replace(/^[^】]*】/, '').trim();
        text = (text.slice(0, styleAt) + text.slice(end)).trim();
    }
    let names = [];
    const castAt = sectionAt(text, BORROW_CAST);
    if (castAt >= 0 && !keepCast) {
        const list = text.slice(castAt).replace(/^[^】]*】/, '');
        names = [...new Set(list.split(/[、,，;；\s]+/).map(name => name.replace(/[（(].*$/, '').trim()).filter(name => [...name].length >= 2 && [...name].length <= 8 && !/[【】]/.test(name)))];
        text = text.slice(0, castAt).trim();
    }
    return { setting: text.replace(/\n{3,}/g, '\n\n').trim(), names, style };
}

/** 文字里还出现了哪些原作人物的名字（按名单逐个找，名单里两个字以下的早已滤掉）。 */
export function leakedNames(text, names) {
    const value = String(text ?? '');
    return (names ?? []).filter(name => value.includes(name));
}

/** 填进输入框的素材消息。cursor 停在【新的题材与风格】下面，作者先写方向再发。 */
export function borrowMessage(title, setting) {
    return [
        `${BORROW_HEAD}·《${title}》】下面是从原作提取的设定，只是素材、不是定案：要按我的新方向改造，没确认保留的部分不算数。人物和主线全部重新设计，不沿用原作的主角、剧情和核心冲突。`,
        '',
        setting,
        '',
        '【新的题材与风格】',
        '',
        '【我的想法】',
        '',
    ].join('\n');
}

/* ---- 从中间改走向：补档读全书，分岔点之前的做成世界书，之后的整理成讨论用的参考素材 ---- */

// 「原作此后的走向」原样拼起来不超过这么多字就不再压缩；超过了多一次请求压到 FORK_AFTER_TARGET 以内。
// 它要作为一条消息留在讨论对话里，每一轮讨论都会发出去，太长会把讨论本身挤掉
export const FORK_AFTER_MAX = 12000;
export const FORK_AFTER_TARGET = 10000;
// 填进输入框的素材标题。整理续写方向时靠这几个字认出「这条是参考」，改了要一起改 FORK_PLAN_NOTE 和 plan-prompts.js 的改走向模板
export const FORK_HEAD = '【原作此后的走向';

/**
 * 按分岔点把补档的各段分成三份：before 整段都在分岔点之前（它们的档案可以直接用）；
 * straddle 是分岔点落在中间的那一段（要补读它开头到分岔点的一截，才有「截至分岔点」的档案）；
 * after 整段都在分岔点之后。parts 要带 start / end（原文偏移）。
 */
export function forkParts(parts, end) {
    const list = parts ?? [];
    return {
        before: list.filter(p => p.end <= end),
        straddle: list.find(p => p.start < end && p.end > end) ?? null,
        after: list.filter(p => p.start >= end),
    };
}

/** 分岔点之后各段的大纲拼成一份。跨分岔点的那一段说清楚：它前半已经发生，模型才不会把那几件事当成「可以改」的后文。 */
export function forkAfterText({ straddle, after }, forkTitle) {
    const label = p => `＝ 第 ${p.idx} 部分（${p.range}）＝`;
    return [
        straddle ? `${label(straddle)}（这一部分到${forkTitle ? `「${forkTitle}」` : '分岔点'}为止的内容在分岔点之前，已经发生，只看后面的）\n${straddle.outline}` : '',
        ...after.map(p => `${label(p)}\n${p.outline}`),
    ].filter(Boolean).join('\n\n');
}

/** 「原作此后的走向」太长时压缩用的说明。只压缩，不评价、不改写：这是讨论时拿来逐项定取舍的底子。 */
export function forkAfterInstructions(limit = FORK_AFTER_TARGET) {
    return `下面是一部小说从某一处（分岔点）往后各部分的详细大纲。作者要从分岔点起改写后面的剧情，这份整理是讨论时的参考：原作后面是怎么写的。
把它压缩到 ${limit} 字以内，按时间顺序分成若干阶段，每个阶段一个小标题，下面写：发生的主要事件和结果；涉及的人物，以及他们的处境、立场、关系、生死怎么变了；回收了哪些伏笔、揭开了哪些设定。
越往后越概括也可以，但每个阶段的结果都要留下。保留人名、地名、具体的结果，不要评价，不要替作者改写，不要推测大纲里没有的内容。只输出整理结果。`;
}

/** 填进输入框的改走向素材。光标停在【想怎么改】下面，作者先写要改什么再发。 */
export function forkMessage(title, forkTitle, after) {
    return [
        `${FORK_HEAD}·《${title}》】原作在${forkTitle ? `「${forkTitle}」` : '分岔点'}之后是这样写的。这只是参考素材，不是定案：我要从这里起改写后面的剧情，讨论里逐项确认保留、改造还是删掉，没确认的不算数。世界书里的人物、前情和剧情状态都截至分岔点。`,
        '',
        after,
        '',
        '【想怎么改】',
        '',
        '【必须保留】',
        '',
        '【不想要】',
        '',
    ].join('\n');
}

/** 改走向的讨论整理成总纲时，加在 PLAN_INSTRUCTIONS 后面的说明。 */
export const FORK_PLAN_NOTE = `这是从原作中间改走向的讨论：世界书里的人物、前情、剧情状态截至分岔点，总纲只写分岔点之后的新计划。
讨论最前面那条「${FORK_HEAD}…】」是原作后面的写法，只是参考：讨论里确认保留或改造过的才写进总纲；保留的也要把事件写出来，不许写「同原作」；讨论里没提到的原作情节不写。`;

/**
 * 建书时存进世界书的「原作后文参考」条目正文。条目只在排纲 / 重排时调出（见 constants.js 的 FORK_REF_KEY），
 * 所以正文开头把用法说全：它不是计划，总纲才是。
 */
export function forkRefContent(title, forkTitle, after) {
    const text = String(after ?? '').trim();
    if (!text) return '';
    return `《${title}》原作在${forkTitle ? `「${forkTitle}」` : '分岔点'}之后是这样写的。这本书从那里起改写，这里只是参考，不是计划：以全书总纲为准。\n\n${text}`;
}

/**
 * 排纲 / 重排指令里加的那一行：行首就是条目的关键词，世界书靠它调出原作后文参考。
 * 插在第一个「空行 + 【」之前（作者要填的栏目前面），和本书设置、故事线同一个位置。
 */
export function withPlanForkRef(text, has) {
    if (!has) return text;
    const block = `${FORK_REF_LINE}这本书是从原作中间改走向写的，世界书里附上了原作在分岔点之后的写法（「原作后文参考」）。`
        + '它只是参考：全书总纲里本卷保留或改造的原作情节，可以照它补细节（过程、人物的反应、结果），文字要重新写；'
        + '总纲没收的原作情节不要排进来；前面各卷已经写过的部分不要重排；和全书总纲或【本卷主线或调整】冲突时，以它们为准。';
    const at = text.indexOf('\n\n【');
    return at >= 0 ? `${text.slice(0, at)}\n\n${block}${text.slice(at)}` : `${text}\n\n${block}`;
}
// 和 constants.js 的 FORK_REF_KEY 是同一个字符串：这一行在指令里，世界书按它触发。chunking.js 不引 constants.js，单测里对一遍
export const FORK_REF_LINE = '【原作后文参考】';

/**
 * 方式 B 的改走向：没有各段大纲，原作此后的走向只能从作者贴的全书大纲里摘。
 * 全书大纲的写法千差万别，本地分不出哪里是分岔点，交给模型摘：一次请求，顺带压到字数以内。
 */
export function forkOutlineInstructions(forkTitle, limit = FORK_AFTER_TARGET) {
    return `下面是一部小说的全书大纲。作者要从${forkTitle ? `「${forkTitle}」` : '分岔点'}起改写后面的剧情，需要一份参考：原作在那之后是怎么写的。
只摘出${forkTitle ? `「${forkTitle}」` : '分岔点'}之后的部分（那一章本身和之前的都不要），整理到 ${limit} 字以内：按时间顺序分成若干阶段，每个阶段一个小标题，下面写发生的主要事件和结果；涉及的人物，以及他们的处境、立场、关系、生死怎么变了；回收了哪些伏笔、揭开了哪些设定。
大纲里找不到这一章、分不清前后时，第一行写「（没找到分岔点，下面是全书大纲的整理）」，再整理全书。保留人名、地名、具体的结果，不要评价，不要替作者改写，不要推测大纲里没有的内容。只输出整理结果。`;
}

/**
 * 分卷后章号重编的书（每卷都从第 1 章编起）：新写的一卷也该从第 1 章编，不接着上一章的章号。
 * 认法：卷标题之后出现的章号比卷标题之前最后一章的章号小。只看分岔点（或全书结尾）之前的章节。
 */
export function renumbersByVolume(chapters) {
    let last = null;
    let sawVolume = false;
    for (const chapter of chapters ?? []) {
        if (chapter.volume !== null) {
            sawVolume = true;
            continue;
        }
        if (chapter.number === null) continue;
        if (last !== null && (sawVolume || chapter.inVolume !== null) && chapter.number < last) return true;
        last = chapter.number;
        sawVolume = false;
    }
    return false;
}

/**
 * 在各段大纲里找想改的事：几个词用空格隔开，一段里出现的词越多越靠前，同样多按书里的先后。
 * 每段带出最多 3 行含词的句子。大纲是模型按情节写的，比原文短得多，按人名、事件名搜比搜原文准。
 */
export function searchOutlines(parts, query, { lines = 3 } = {}) {
    const words = [...new Set(String(query ?? '').split(/[\s,，、;；]+/).map(w => w.trim()).filter(Boolean))];
    if (!words.length) return [];
    const hits = [];
    for (const part of parts ?? []) {
        const outline = String(part.outline ?? '');
        const found = words.filter(word => outline.includes(word));
        if (!found.length) continue;
        const picked = outline.split('\n').map(line => line.trim()).filter(line => line && found.some(word => line.includes(word))).slice(0, lines);
        hits.push({ part, words: found, lines: picked });
    }
    return hits.sort((a, b) => b.words.length - a.words.length || a.part.idx - b.part.idx);
}
