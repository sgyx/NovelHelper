// 原作加料：在一段原文里加几段（通常是把一笔带过的场面写出来），原文其余部分一字不动，导出加料后的文本。
// 纯逻辑，不碰酒馆接口，方便单独测试；弹窗在 spice-dialog.js。
//
// 1.22.0 重做（方案见 doc/continuation/adapt_redesign.md「一、加料」）：只给作者圈定的一段原文加料，不读全书、不建书、不讨论。
// 旧版（1.14–1.20，1.21.0 删掉）想一个弹窗管所有改法，作者看不懂；这里只剩一条路：整段发出去 → 逐条勾选 → 不满意的单独重写 → 导出。
//
// 为什么让模型输出补丁（在哪句后面插入、把哪句换掉）而不是整段重写：
// 整段重写时模型会顺手改字、漏段、把原文压短，几千字里改了哪儿人眼很难对出来。
// 补丁只说「在原文哪句话之后加什么」，插件在原文里找到那句话再插进去，没被改的原文保证一字不变；
// 找不到的锚点（模型改了字、编了一句）默认不勾，作者看一眼就知道。
import { findChapters } from './chunking.js';
import { normalizeForMatch } from './evidence.js';
import { END_RULE, takeEnd } from './endmark.js';

/* ---- 章节 ---- */

// 认不出章节（短篇、没写标题的 txt）时按这个字数切成「段」，结果卡片和改动清单里的位置都按段写
const SECTION_CHARS = 6000;
// 开篇（第一个标题之前）超过这么多字才单独算一节，不然多半只是书名、作者、简介
const PREFACE_MIN = 300;

/**
 * 全书分成若干节：[{ idx, title, start, end }]，首尾相接、覆盖全文。
 * 只按章分，不按卷分：卷标题那一行归进上一章的末尾，不影响定位。
 */
export function bookSections(text) {
    const source = String(text ?? '');
    const found = findChapters(source).filter(chapter => chapter.volume === null);
    const sections = [];
    if (found.length) {
        if (found[0].pos >= PREFACE_MIN) sections.push({ title: '开篇', start: 0, end: found[0].pos });
        found.forEach((chapter, i) => sections.push({
            title: chapter.title,
            // 标题里的章号（汉字章号也已换成数字）
            number: chapter.number,
            start: i === 0 && found[0].pos < PREFACE_MIN ? 0 : chapter.pos,
            end: found[i + 1]?.pos ?? source.length,
        }));
    } else {
        let start = 0;
        while (start < source.length) {
            let end = Math.min(source.length, start + SECTION_CHARS);
            if (end < source.length) {
                const nl = source.lastIndexOf('\n', end);
                if (nl > start + SECTION_CHARS / 2) end = nl + 1;
            }
            sections.push({ title: '', start, end });
            start = end;
        }
        const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n));
        for (const section of sections) section.title = `第 ${wan(section.start)}～${wan(section.end)} 字`;
    }
    return sections.map((section, idx) => ({ idx, ...section }));
}

/** pos 落在哪一节（二分）。 */
export function sectionAt(sections, pos) {
    let lo = 0;
    let hi = sections.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (sections[mid].start <= pos) lo = mid;
        else hi = mid - 1;
    }
    return sections[lo] ?? null;
}

function paragraphAround(text, pos, limit = EXCERPT_PARA) {
    let start = text.lastIndexOf('\n', pos - 1) + 1;
    let end = text.indexOf('\n', pos);
    if (end < 0) end = text.length;
    if (end - start > limit) {
        start = Math.max(start, pos - Math.floor(limit / 2));
        end = Math.min(end, start + limit);
    }
    return { start, end };
}

// 人名在原文里出现的位置（含互相重叠的），同一份原文按名字记住。
// 加料每发一次请求都要在加料点之前找一遍这几个人名：几百万字的书每个名字从头 indexOf 到加料点，
// 一处一处写、按意见重写时同样的扫描一遍遍重来。位置只和原文、名字有关，和加料点无关，记下来就行。
// 只留一份原文的；换了书就清掉，弹窗关掉时 forgetExcerpts 放掉，不让整本原文一直占着内存
let excerptCache = { text: null, names: new Map() };

export function forgetExcerpts() {
    excerptCache = { text: null, names: new Map() };
}

function positionsOf(text, name) {
    if (excerptCache.text !== text) excerptCache = { text, names: new Map() };
    let list = excerptCache.names.get(name);
    if (!list) {
        list = [];
        for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) list.push(at);
        excerptCache.names.set(name, list);
    }
    return list;
}

/** 和 source.indexOf(name, from) 一样（source 是全文的开头一截，长 limit）：from 之后第一处、整个名字落在 limit 之内 */
function nextAt(positions, name, from, limit) {
    let lo = 0;
    let hi = positions.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (positions[mid] < from) lo = mid + 1;
        else hi = mid;
    }
    return lo < positions.length && positions[lo] + name.length <= limit ? positions[lo] : -1;
}

/**
 * 前文里这几个人的原文摘录（按时间顺序），给模型认人物关系用：在 before 之前按名字找段落。
 * 挑法：每个名字第一次出场那段；几个名字同段出现的优先（两人之间的事才是加料要接的）；
 * 预算的六成给离加料点最近的，剩下的在更早的里面均匀取 —— 关系是一步步走过来的，只给最近的会漏掉起点。
 */
export function nameExcerpts(text, sections, names, before, budget = EXCERPT_BUDGET) {
    const list = (names ?? []).filter(Boolean);
    if (!list.length || before <= 0) return [];
    const full = String(text ?? '');
    const source = full.slice(0, before);
    const paras = new Map();
    const firsts = [];
    for (const name of list) {
        // 原来是 source.indexOf(name, …)；换成查记下的位置，结果一样（tests/spice.test.js 拿原写法对照）
        const positions = positionsOf(full, name);
        let at = nextAt(positions, name, 0, source.length);
        if (at >= 0) firsts.push(at);
        while (at >= 0) {
            const para = paragraphAround(source, at);
            const key = para.start;
            const entry = paras.get(key) ?? { ...para, names: new Set() };
            entry.names.add(name);
            paras.set(key, entry);
            at = nextAt(positions, name, para.end, source.length);
        }
    }
    const all = [...paras.values()].sort((a, b) => a.start - b.start);
    if (!all.length) return [];
    const together = list.length > 1 ? all.filter(para => para.names.size > 1) : all;
    const pool = together.length ? together : all;
    const picked = new Map();
    let used = 0;
    const take = para => {
        if (picked.has(para.start)) return true;
        const size = para.end - para.start;
        if (used + size > budget) return false;
        picked.set(para.start, para);
        used += size;
        return true;
    };
    for (const pos of firsts) {
        const para = all.find(item => item.start <= pos && pos < item.end);
        if (para) take(para);
    }
    for (let i = pool.length - 1; i >= 0 && used < budget * 0.6; i--) take(pool[i]);
    const rest = pool.filter(para => !picked.has(para.start));
    const slots = Math.max(1, Math.floor((budget - used) / EXCERPT_PARA));
    const step = rest.length / slots;
    for (let i = 0; i < slots && i * step < rest.length; i++) take(rest[Math.floor(i * step)]);
    return [...picked.values()].sort((a, b) => a.start - b.start).map(para => ({
        section: sectionAt(sections, para.start)?.title ?? '',
        text: source.slice(para.start, para.end).trim(),
    }));
}

/* ---- 范围与资料 ---- */

const BEFORE_CHARS = 1500;
const AFTER_CHARS = 1200;
export const EXCERPT_BUDGET = 8000;
const EXCERPT_PARA = 320;
// 按意见重写、自己再加一处时只发那一处附近：整段再发一遍太贵，而改一处用不着整段
const NEAR_BEFORE = 4000;
const NEAR_AFTER = 2000;

// 一次能发出去的默认上限（字）。没记过模型上限时按这个；记过的按模型上限留三成给回复和提示词
export const WHOLE_DEFAULT = 80000;
export const WHOLE_HARD = 200000;

export function wholeLimit(cap) {
    return cap > 0 ? Math.min(WHOLE_HARD, Math.floor(cap * 0.7)) : WHOLE_DEFAULT;
}

/**
 * 「从 __ 到 __」落成原文里的范围。from / to 是 cutChoices 的结果（截到那一章末尾的位置）：
 * 起点取 from 那一处所在那一节的开头，终点取 to 那一处的末尾。都没填就是全文。
 */
export function rangeOf(text, sections, from, to) {
    const length = String(text ?? '').length;
    const start = from ? sectionAt(sections, from.at)?.start ?? 0 : 0;
    const end = to ? to.end : length;
    if (end <= start) return { error: '「到」那一处在「从」那一处前面，换一下' };
    return { start, end, first: sectionAt(sections, start)?.title ?? '', last: sectionAt(sections, Math.max(start, end - 1))?.title ?? '' };
}

/* ---- 提示词 ---- */

const PATCH_FORMAT = `输出格式（标记单独一行，原样照抄）：
〓插入〓
位置：<原文里的一句话，逐字照抄；新内容放在这句话之后>
内容：
<新写的正文，可以有多段>

〓替换〓
原句：<要换掉的原文，逐字照抄，可以是连续的几句，但不能跨段>
内容：
<换成的正文>

可以有多处〓插入〓、〓替换〓，按在原文里的先后顺序写。「位置」「原句」必须逐字照抄原文里真实存在的句子：不要改字、不要概括、不要用省略号截短；短于十个字的句子连同前一句一起摘，免得在原文里出现不止一次。`;

const CRAFT = `怎么写：
- 新内容要和前后原文接得上：人物的身份、称呼、性格、彼此的关系和此刻的处境，以原文为准；写完之后的局面要接得上原文的下文（下文写到的事、人物的神态和称呼不能被新内容推翻）。
- 文风贴原文：叙述视角、句子长短、对白习惯、用词的年代感都学原文，不要换成另一种腔调；段落长短也和原文相近。
- 不要复述原文已经写了的内容，也不要替原作补写和作者要求无关的情节。
- 加进去的内容不能和后文冲突：后文默认成立的事（谁什么时候才认识谁、第一次发生在哪里、秘密在哪里才揭开）不能被新内容提前推翻。
- 替换只用来换掉一笔带过的那一两句（比如「一夜无话」「次日清晨」之前那句），不要大段换掉原文。`;

export const SPICE_INSTRUCTIONS = `你在给一部已经写完的小说「加料」：按作者的要求，在一段原文里把一笔带过的场面写出来，或者加进作者要的情节。原文其余部分一字不改。
请求中给出：作者的要求、相关人物在前文里的原文摘录（按时间顺序，中间省略了很多）、前文结尾、要加料的这一段原文（【加料范围】）、下文开头。
只在【加料范围】里动笔，「位置」「原句」只能摘【加料范围】里的句子。作者要的地方可能不止一处，每一处都写。
${CRAFT}

${PATCH_FORMAT}

最后写：
〓记录〓
<一两句话：这次在哪里加了什么>
${END_RULE}`;

/**
 * 只写一处（按意见重写、作者自己指了位置）：位置已经定了，插件会放到作者指的地方，
 * 模型抄的位置只是让格式一致，不按它找（见 spotPatch）。
 */
export const SPOT_INSTRUCTIONS = `你在给一部已经写完的小说「加料」：在原文的一个指定位置写一段新内容。原文其余部分一字不改。
请求中给出：作者的要求、相关人物在前文里的原文摘录、这个位置前后的原文、【写在这里】标出的位置（有【上一稿】的话，还有作者对上一稿的意见）。
${CRAFT}

只写这一处，用一个〓插入〓（作者要换掉原句时用〓替换〓），「位置」「原句」照抄【写在这里】里给的那句：
${PATCH_FORMAT.split('\n\n可以有多处')[0]}

最后写：
〓记录〓
<一句话：写了什么>
${END_RULE}`;

export const SPICE_FORMAT = '按系统说明，用〓插入〓 / 〓替换〓写出要加进原文的内容，最后写〓记录〓和【完】。';
export const SPICE_LEAD = '以下是任务资料：作者的要求和原作正文。原作正文是要加料的底本，按系统说明在里面加内容：';
export const SPICE_REMINDER = `【任务提醒】不要扮演角色，不要输出思考过程，不要把原文从头抄一遍。只按系统说明的格式输出：${SPICE_FORMAT}`;
export const SPICE_MARKERS = ['〓插入〓', '〓替换〓', '〓记录〓'];

function namesOf(names) {
    return [...new Set(String(names ?? '').split(/[\s,，、;；/]+/).map(name => name.trim()).filter(Boolean))];
}

function contextBlocks({ title, text, sections, want, names, start }) {
    const list = namesOf(names);
    const excerpts = nameExcerpts(text, sections, list, start);
    return [
        `《${title || '原作'}》`,
        `【作者的要求】\n${String(want ?? '').trim() || '（作者没写具体要求：把一笔带过的场面完整写出来。）'}`,
        list.length ? `【涉及的人物】${list.join('、')}` : '',
        excerpts.length ? `【相关人物在前文的原文摘录】（按时间顺序，只是摘录）\n${excerpts.map(item => `＝${item.section}＝\n${item.text}`).join('\n\n')}` : '',
    ];
}

/** 整段加料的请求：要求、人物摘录、前文结尾、整段原文、下文开头。 */
export function rangeRequest({ title, text, sections, range, want, names }) {
    const before = text.slice(Math.max(0, range.start - BEFORE_CHARS), range.start).trim();
    const after = text.slice(range.end, range.end + AFTER_CHARS).trim();
    const label = range.first && range.last && range.first !== range.last ? `${range.first} ～ ${range.last}` : range.first || '';
    return [
        ...contextBlocks({ title, text, sections, want, names, start: range.start }),
        before ? `【前文结尾】\n${before}` : '',
        `【加料范围${label ? `：${label}` : ''}】\n${text.slice(range.start, range.end).trim()}`,
        after ? `【下文开头】\n${after}` : '',
    ].filter(Boolean).join('\n\n');
}

/**
 * 只写一处的请求。spot：{ type, anchor, start, end }（anchor 在原文 start～end）；
 * redo：{ draft, feedback } 按意见重写；extra：作者给这一处单写的要求。
 */
export function spotRequest({ title, text, sections, spot, want, names, extra = '', redo = null }) {
    const from = Math.max(0, spot.start - NEAR_BEFORE);
    const to = Math.min(text.length, spot.end + NEAR_AFTER);
    const how = spot.type === 'replace' ? `把这句换掉：「${spot.anchor}」` : `写在这句之后：「${spot.anchor}」`;
    return [
        ...contextBlocks({ title, text, sections, want: [want, extra ? `这一处：${extra}` : ''].filter(Boolean).join('\n'), names, start: from }),
        `【这个位置前后的原文】\n${text.slice(from, to).trim()}`,
        `【写在这里】${how}`,
        redo?.draft ? `【上一稿】\n${redo.draft}` : '',
        redo?.feedback ? `【作者对上一稿的意见】\n${redo.feedback}` : '',
    ].filter(Boolean).join('\n\n');
}

/** 回复被截断后接着写的请求：带上已经写出的末尾，让模型从断处接下去。 */
export function continueRequest(material, written, tailChars = 3000) {
    const tail = [...String(written ?? '')].slice(-tailChars).join('');
    return `${material}\n\n【你上一次的回复在这里断了（只给出末尾部分）】\n${tail}\n\n【接着写】从断开的地方直接接下去：不要重复已经写出的部分，不要加说明；如果断在〓标记〓的内容中间，就接着写那段内容。写完后照常补上〓记录〓和最后的【完】。`;
}

/* ---- 解析回复 ---- */

const MARK_RE = /^[ \t\u3000#*>]*〓\s*(插入|替换|记录)\s*〓[ \t*]*$/gm;
const TYPE = { 插入: 'insert', 替换: 'replace' };

/** 「位置：「……」之后」这类写法里摘出原句本身。比对时标点会去掉，这里只需要去掉引号外的话。 */
export function cleanAnchor(line) {
    let anchor = String(line ?? '').trim();
    anchor = anchor.replace(/^[*_`]+|[*_`]+$/g, '').trim();
    anchor = anchor.replace(/([」”"』])\s*(之后|以后|后面|后|这句|那句)?\s*[。，,]?$/, '$1');
    const pairs = { '「': '」', '“': '”', '"': '"', '『': '』' };
    const close = pairs[anchor[0]];
    if (close && anchor.endsWith(close) && anchor.length > 2) anchor = anchor.slice(1, -1).trim();
    return anchor;
}

function fieldOf(block, names) {
    const re = new RegExp(`^[ \\t\u3000*]*(?:${names.join('|')})[*]*\\s*[:：]\\s*(.*)$`, 'm');
    const match = block.match(re);
    return match ? { value: match[1], index: match.index, length: match[0].length } : null;
}

/**
 * 拆回复：{ patches: [{ type, anchor, content }], log, complete, missing }。
 * 每个块里「位置 / 原句」取那一行，「内容：」之后全部算新正文（「内容：」同一行后面有字也算第一段）。
 * missing：连一个标记都没有 —— 那不是被截断，是没按格式写（多半被预设带去写别的了），不用接着要。
 */
export function parsePatches(raw) {
    const { text, complete } = takeEnd(raw);
    const marks = [...text.matchAll(MARK_RE)];
    const patches = [];
    let log = '';
    marks.forEach((mark, i) => {
        const body = text.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? text.length);
        if (mark[1] === '记录') {
            log = body.trim();
            return;
        }
        const type = TYPE[mark[1]];
        const anchorField = fieldOf(body, type === 'insert' ? ['位置', '原句'] : ['原句', '位置']);
        const contentField = fieldOf(body, ['内容', '新内容', '正文']);
        if (!anchorField || !contentField) {
            patches.push({ type, anchor: anchorField ? cleanAnchor(anchorField.value) : '', content: '', broken: true });
            return;
        }
        const content = body.slice(contentField.index + contentField.length - contentField.value.length).trim();
        patches.push({ type, anchor: cleanAnchor(anchorField.value), content });
    });
    return { patches, log, complete: complete || Boolean(log), missing: !marks.length };
}

/* ---- 在原文里定位 ---- */

/**
 * 去标点后的文字，以及每个字在原文里的起止位置。比对规则和 evidence.js 的 normalizeForMatch 一致
 * （模型摘句时常换掉引号、全半角），但定位要落回原文，所以逐字处理、记下位置。
 */
export function indexNormalized(text) {
    const source = String(text ?? '');
    let norm = '';
    const starts = [];
    const ends = [];
    for (let i = 0; i < source.length;) {
        const cp = source.codePointAt(i);
        const ch = String.fromCodePoint(cp);
        const n = normalizeForMatch(ch);
        for (const c of n) {
            norm += c;
            starts.push(i);
            ends.push(i + ch.length);
        }
        i += ch.length;
    }
    return { norm, starts, ends };
}

// 定位后往外扩：句末的标点和收尾引号算这句话的一部分，插在它们后面
const TRAIL_RE = /[。！？!?…⋯~～—」』”’）)\]】]/;
const MIN_ANCHOR = 6;
const SENTENCE_END_RE = /[。！？!?…⋯」』”]/;
// 半句原句往后找句末最多找这么远，再远就不挪了（多半是一大段没有句号的文字）
const SNAP_LIMIT = 200;

/**
 * 原句在 text 里的位置：{ start, end, count } 或 { error }。count > 1 表示原文里出现了不止一次（取第一处）。
 * 模型偶尔用省略号截短原句：按省略号拆开、各段依次出现也算找到。
 */
export function locate(text, anchor, index = indexNormalized(text)) {
    const parts = String(anchor ?? '').split(/[…⋯‥]+|\.{3,}/).map(normalizeForMatch).filter(Boolean);
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    if (!length) return { error: '没给原句' };
    if (length < MIN_ANCHOR) return { error: '原句太短，没法确定位置' };
    const find = from => {
        let at = index.norm.indexOf(parts[0], from);
        if (at < 0) return null;
        const first = at;
        let cursor = at + parts[0].length;
        for (const part of parts.slice(1)) {
            at = index.norm.indexOf(part, cursor);
            if (at < 0) return null;
            cursor = at + part.length;
        }
        return { first, last: cursor - 1 };
    };
    const hit = find(0);
    if (!hit) return { error: '原文里找不到这句话' };
    let count = 1;
    for (let again = find(hit.first + 1); again && count < 3; again = find(again.first + 1)) count++;
    let start = index.starts[hit.first];
    let end = index.ends[hit.last];
    while (end < text.length && TRAIL_RE.test(text[end])) end++;
    // 收尾引号带进来了，开头的引号也带上，免得替换后留下半个引号
    if (/[」』”’]/.test(text[end - 1]) && start > 0 && /[「『“‘]/.test(text[start - 1])) start--;
    return { start, end, count };
}

/** 原文的段落样式：段首缩进（最常见的那种）、段与段之间空不空行。新内容照这个排。 */
export function paragraphStyle(text) {
    const lines = String(text ?? '').split('\n').slice(0, 400);
    const indents = new Map();
    let blank = 0;
    let breaks = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        const indent = line.match(/^[ \t\u3000]*/)[0];
        indents.set(indent, (indents.get(indent) ?? 0) + 1);
        if (i + 1 < lines.length) {
            breaks++;
            if (!lines[i + 1].trim()) blank++;
        }
    }
    const indent = [...indents.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return { indent, sep: breaks && blank / breaks > 0.5 ? '\n\n' : '\n' };
}

export function paragraphsOf(content) {
    return String(content ?? '').replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
}

/**
 * 插入点挪到句末：只摘了半句（停在逗号前）时，插在这半句后面会把一句话劈开，下一段以「，」开头。
 * 往后找句末标点，越过收尾引号；一大段没有句号的文字（超过 SNAP_LIMIT）就不挪了。
 */
export function snapEnd(text, end) {
    if (SENTENCE_END_RE.test(text[end - 1] ?? '')) return end;
    const lineEnd = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
    const rest = text.slice(end, Math.min(lineEnd, end + SNAP_LIMIT));
    const stop = rest.search(SENTENCE_END_RE);
    if (stop < 0 && lineEnd > end + SNAP_LIMIT) return end;
    let at = stop >= 0 ? end + stop + 1 : lineEnd;
    while (at < text.length && TRAIL_RE.test(text[at])) at++;
    return at;
}

/**
 * 把一个补丁落成对原文的一处改动 { start, end, insert }（坐标相对 text）。
 * 段落处理：插在句中就把这段拆开，新内容自成几段；替换掉整段时保留原来的缩进。
 */
export function editFor(text, patch, { style = paragraphStyle(text), index } = {}) {
    if (patch.broken) return { error: '这一处没按格式写（缺「位置」或「内容」）' };
    const lines = paragraphsOf(patch.content);
    if (!lines.length) return { error: '内容是空的' };
    const found = locate(text, patch.anchor, index);
    if (found.error) return { error: found.error };
    let start;
    let end;
    let snapped = false;
    if (patch.type === 'insert') {
        end = snapEnd(text, found.end);
        start = end;
        snapped = end !== found.end;
    }
    else ({ start, end } = found);
    const placed = layoutEdit(text, { start, end, type: patch.type }, lines, style);
    return { ...placed, removed: placed.end - placed.start, count: found.count, snapped };
}

/**
 * 位置已经确定（start、end 相对 text）时，把新内容排成一处改动 { start, end, insert, added }。
 * 替换时 start 要落在段首缩进之后（缩进留在原文里），不然换完这一段就没缩进了。
 */
export function layoutEdit(text, { start, end, type }, lines, style) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const atParaStart = !text.slice(lineStart, start).trim();
    const lineEnd = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
    const atParaEnd = !text.slice(end, lineEnd).trim();
    // 插在段末：越过段末的空白（原文常带行尾空格）再插，新段落前面就不会挂着几个空格
    if (type === 'insert' && atParaEnd) start = end = lineEnd;
    const joiner = style.sep + style.indent;
    const body = lines.join(joiner);
    let insert = (atParaStart && type !== 'insert' ? '' : joiner) + body;
    if (!atParaEnd) insert += joiner;
    return { start, end, insert, added: body.replace(/\s/g, '').length };
}

// 替换掉的原文超过这么多字，默认不勾：提示词要求只换一笔带过的一两句，换掉大段多半是模型在重写原文
export const LARGE_REPLACE = 200;

/**
 * 一次回复的全部补丁落到原文上：每个补丁带 edit（绝对坐标）或 error，以及默认勾不勾（on）和提醒（warn）。
 * offset 是 text 在全书里的起点：只在加料范围里定位（模型只能摘范围里的句子），再换算回全书。漏传的话改动落到全书开头附近，不报错。
 */
export function resolvePatches(text, patches, { offset = 0 } = {}) {
    const style = paragraphStyle(text);
    const index = indexNormalized(text);
    return patches.map(patch => {
        const edit = editFor(text, patch, { style, index });
        if (edit.error) return { ...patch, error: edit.error, on: false };
        const warn = [];
        if (edit.count > 1) warn.push('原句在原文里出现了不止一次，放在了第一处');
        if (edit.snapped) warn.push('原句只摘了半句，挪到了这句话的句末');
        if (patch.type === 'replace' && edit.removed > LARGE_REPLACE) warn.push(`换掉了原文 ${edit.removed} 字，默认不勾`);
        const on = !(patch.type === 'replace' && edit.removed > LARGE_REPLACE);
        return { ...patch, edit: { start: edit.start + offset, end: edit.end + offset, insert: edit.insert }, removed: edit.removed, added: edit.added, warn, on };
    });
}

/* ---- 合成 ---- */

/**
 * 把勾选的改动合进原文。edits：[{ start, end, insert, label }]。
 * 互相重叠的（两处都想换掉同一段）只用先出现的那处，其余放进 skipped，让作者知道哪处没进去。
 * 同一位置的几处插入按给出的顺序排。
 */
export function applyEdits(text, edits) {
    const ordered = edits.map((edit, order) => ({ ...edit, order })).sort((a, b) => a.start - b.start || a.order - b.order);
    const applied = [];
    const skipped = [];
    let reach = 0;
    for (const edit of ordered) {
        if (edit.start < reach) {
            skipped.push(edit);
            continue;
        }
        applied.push(edit);
        reach = Math.max(reach, edit.end);
    }
    let out = '';
    let cursor = 0;
    for (const edit of applied) {
        out += text.slice(cursor, edit.start) + edit.insert;
        cursor = edit.end;
    }
    out += text.slice(cursor);
    return { text: out, applied, skipped };
}

/** 改动清单：每处一行「第x章 标题：插入 n 字 / 换掉原文 m 字，写成 n 字」。 */
export function changeList(sections, applied) {
    return applied.map(edit => {
        const where = sectionAt(sections, edit.start)?.title ?? '';
        const removed = edit.end - edit.start;
        // 字数不算换行和段首缩进：插一段和拆成三段插，读起来是一样多的字
        const added = edit.insert.replace(/\s/g, '').length;
        const what = removed ? (added ? `换掉原文 ${removed} 字，写成 ${added} 字` : `删掉原文 ${removed} 字`) : `插入 ${added} 字`;
        return `${where}：${what}${edit.label ? `（${edit.label}）` : ''}`;
    });
}

/** 「书名（加料版）.txt」，文件名里不能有的字符换成下划线。 */
export function spicedFileName(title, suffix = '加料版') {
    return `${String(title ?? '').trim() || '小说'}（${suffix}）.txt`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
}

/**
 * 只写一处时，位置是插件定的（作者贴的那句、或者上一稿的位置），不按模型抄的「位置」找：
 * 模型抄错一个字这一处就作废，而作者已经指明了地方。anchor 必须在 text 的 start～end。
 */
export function spotPatch(text, spot, parsed) {
    const patch = parsed.patches.find(item => !item.broken && item.content.trim());
    if (!patch) return { error: parsed.missing ? '回复里没有〓插入〓这类标记，拆不出正文（多半被预设带去写别的了）' : '回复里没写出内容' };
    const lines = paragraphsOf(patch.content);
    const style = paragraphStyle(text);
    const placed = layoutEdit(text, { start: spot.type === 'insert' ? spot.end : spot.start, end: spot.end, type: spot.type }, lines, style);
    return {
        type: spot.type, anchor: spot.anchor, content: patch.content, on: true, warn: [],
        edit: { start: placed.start, end: placed.end, insert: placed.insert }, removed: placed.end - placed.start, added: placed.added,
    };
}

/** 作者贴的一句原文在加料范围里的位置，给「我自己再加一处」用：{ start, end, count } 或 { error }。 */
export function locateIn(text, range, sentence) {
    const slice = text.slice(range.start, range.end);
    const found = locate(slice, sentence);
    if (found.error) return { error: found.error === '原文里找不到这句话' ? '加料范围里找不到这句话' : found.error };
    // 插在作者贴的那句之后：贴了半句也挪到句末，和模型摘半句时一样，不把一句话劈开
    return { start: found.start + range.start, end: snapEnd(text, found.end + range.start), count: found.count };
}

/** 要合进原文的改动：勾上的、算出了位置的，按在原文里的先后 */
export function itemEdits(items) {
    return (items ?? []).filter(item => item.on && item.edit).map(item => ({ ...item.edit, label: item.label ?? '' }));
}

/** 只导出加料范围那一段：范围里的改动合进那一段原文 */
export function rangeText(text, range, edits) {
    const inside = edits.filter(edit => edit.start >= range.start && edit.end <= range.end)
        .map(edit => ({ ...edit, start: edit.start - range.start, end: edit.end - range.start }));
    return applyEdits(text.slice(range.start, range.end), inside).text;
}

/** 只导出改动：每处写在哪一章、接在哪句后面，再附上新写的内容，方便对着原书读 */
export function changesText(text, sections, edits, title) {
    const lines = [`《${title || '原作'}》加料的改动（共 ${edits.length} 处）`];
    for (const [i, edit] of [...edits].sort((a, b) => a.start - b.start).entries()) {
        const where = sectionAt(sections, edit.start)?.title ?? '';
        const before = text.slice(Math.max(0, edit.start - 60), edit.start).replace(/\s+/g, ' ').trim();
        const replaced = edit.end > edit.start ? `\n换掉的原文：${text.slice(edit.start, edit.end).trim()}` : '';
        lines.push(`\n＝ 第 ${i + 1} 处 · ${where} ＝\n接在：……${before}${replaced}\n\n${edit.insert.trim()}`);
    }
    return `${lines.join('\n')}\n`;
}
