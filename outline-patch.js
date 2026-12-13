// 收卷时的总纲修订：按卷切开总纲，模型只写要改的那几卷，没提到的卷原样保留。纯逻辑，不碰酒馆接口。
//
// 为什么不再让模型输出整份新总纲：0.12.1 之前收卷是「整份替换」，用户收第 7 卷时第 8 卷的计划整段没了
// （第 6 卷末的快照里还在）。让模型复述一整份长总纲，它会压缩、改写、漏掉后面的卷，提示词里写「不必改的不要改」也拦不住。
// 现在旧文字由插件逐字保留，模型只能「替换某一卷」，删不掉、也压缩不了它没提到的卷。
import { parseNumber } from './volume.js';
import { toChineseNumber } from './volume-close.js';

const NUMBER = '[\\d零〇一二三四五六七八九十百千两]+';
// 卷标题行：行首（允许 Markdown 标题、加粗、括号）就是「第N卷」，整行不长，也不以句号收尾。
// 正文里以「第三卷……」开头的句子一般更长或以句号结束，不会被当成标题。
const HEAD_RE = new RegExp(`^[ \\t#*>【\\[（(「]*第\\s*(${NUMBER})\\s*卷`);
// 模型输出里「要改这一卷」的分隔行。插件发出去的是〔第N卷〕（不用【】：【】是收卷回复里三大段的标记）。
// 但模型常顺手在〔〕里带上卷名（〔第三卷 转〕〔第十二卷：风起〕）、后面跟冒号，或者写成独占一行的【第N卷】；
// 认不出时整段新写法会被当成「本卷完成」的说明，贴进已完成的那一卷，以后再也改不动，所以都要认。
// 独占一行的【第N卷】不会和三大段标记（【卷回顾】【前情提要】【总纲修订】）混：那几个是按名字找的。
const PATCH_RE = new RegExp(`^[ \\t#*>]*(?:〔\\s*第\\s*(${NUMBER})\\s*卷[^〕\\n]{0,30}〕|【\\s*第\\s*(${NUMBER})\\s*卷\\s*】)[ \\t*:：]*$`);
// 「第一卷～第三卷：少年篇」是几卷合起来的说明，不是第一卷的标题；当成标题会把真正的「## 第一卷」挤成续行
const RANGE_RE = new RegExp(`^[ \\t#*>【\\[（(「]*第\\s*${NUMBER}\\s*卷\\s*[～~至到—–-]+\\s*第?\\s*${NUMBER}\\s*卷`);
// 「像标题」：卷号后面紧跟行尾、空白或标点，而不是接着说话（「第九卷伏笔：玉佩」「第三卷的决战推迟了」）
const TITLE_LIKE_RE = new RegExp(`^[ \\t#*>【\\[（(「]*第\\s*${NUMBER}\\s*卷(?:$|[\\s:：、·.,，*】\\]）)」｜|（(—–-])`);
// 卷号后面直接接着说明词（「第九卷伏笔安排」「第三卷剧情要点」「第二卷的决战推迟了」）：这是在说某一卷的事，不是那一卷的标题。
// 当成标题会提前切出一个假卷，真正的卷标题反而被当成续行，之后按卷替换会把夹在中间的上一卷内容一起换掉。
// 只认紧贴卷号的这几个词：卷名紧贴卷号的标题（「第一卷潜龙在渊」）很常见，不能一律要求卷号后面有空格或标点
const META_RE = new RegExp(`^[ \\t#*>【\\[（(「]*第\\s*${NUMBER}\\s*卷(?:的|伏笔|安排|计划|大纲|要点|节奏|设计|说明|备注|补充|总结|回顾|剧情|主线|开头|结尾|收尾|前半|后半|中段)`);
// 「本卷完成」说明超过这么多行，多半是混进了没认出来的分卷新写法，要提醒作者看一眼
const NOTE_MAX_LINES = 8;

/** 分隔行的卷号；不是分隔行返回 null */
export function patchNumber(line) {
    const match = String(line ?? '').match(PATCH_RE);
    return match ? parseNumber(match[1] ?? match[2]) : null;
}

export function headingNumber(line) {
    const text = String(line ?? '').trim();
    if (!text || [...text].length > 60 || /[。！？…]$/.test(text)) return null;
    // 「第8卷之后：待定」是收尾说明，不是卷标题；当成标题会切出一个不存在的第 8 卷
    if (new RegExp(`^[ \\t#*>]*第\\s*${NUMBER}\\s*卷之后`).test(text)) return null;
    if (RANGE_RE.test(text) || META_RE.test(text)) return null;
    const match = text.match(HEAD_RE);
    return match ? parseNumber(match[1]) : null;
}

const titleLike = line => TITLE_LIKE_RE.test(String(line ?? '').trim());

/** Markdown 卷标题最常用的那一级；并列时取浅的 */
function volumeLevel(lines) {
    const counts = new Map();
    for (const line of lines) {
        const level = mdLevel(line);
        if (level !== null && headingNumber(line) !== null) counts.set(level, (counts.get(level) ?? 0) + 1);
    }
    let best = null;
    for (const [level, count] of counts) {
        if (best === null || count > counts.get(best) || (count === counts.get(best) && level < best)) best = level;
    }
    return best;
}

/**
 * 按卷标题切开总纲。返回 { head, sections: [{ number, lines }] }，head 是第一个卷标题之前的部分（全书主线、设定等）。
 * 卷号只往后走：正文里以「第三卷」开头的回顾句出现在第 8 卷段落中间时，不会被当成新的一段。
 * 同一卷号再出现一次标题，算同一段的延续。一个卷标题都没有时返回 null（只能整份替换）。
 */
export function splitOutline(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const head = [];
    const sections = [];
    // 总纲用 Markdown 标题写卷名时，正文里「第九卷伏笔：玉佩」这种短行也像标题，会提前开出第 9 段，
    // 之后整段替换第 9 卷就会把真正的「## 第九卷」连同夹在中间的第 8 卷内容一起换掉。
    // 所以有 Markdown 卷标题的总纲里，不是 Markdown 标题的行还得「像标题」（卷号后面紧跟空白或标点）才算。
    // 纯文本总纲不加这道限制：那种总纲里卷标题本来就没有统一样式，收紧了反而切不开。
    const markdown = lines.some(line => headingNumber(line) !== null && mdLevel(line) !== null);
    // 卷标题有自己的一级（多数卷标题用的那一级）：比它深的 Markdown 小节（「## 第八卷」里的「### 第九卷 的铺垫」）是卷内的小节，
    // 就算写得像标题也不算新的一卷。按「多数」不按「最浅」：有一行误写成「# 第九卷」时，不至于把其余卷标题全降成小节
    const level = markdown ? volumeLevel(lines) : null;
    for (const line of lines) {
        let number = headingNumber(line);
        if (number !== null && markdown && mdLevel(line) === null && !titleLike(line)) number = null;
        if (number !== null && level !== null && mdLevel(line) !== null && mdLevel(line) > level) number = null;
        const current = sections.at(-1);
        if (number !== null && (!current || number > current.number)) sections.push({ number, lines: [line] });
        else if (current) current.lines.push(line);
        else head.push(line);
    }
    return sections.length ? { head, sections } : null;
}

/**
 * 发给模型的总纲：在每一卷前面加上插件的分段标记「〔第N卷〕」。
 * 模型给某一卷新写法时会整段替换插件切出来的那一段，所以要让它看见切分的边界：
 * 比如最后一卷后面跟着的【暗线】【结局】段落，在插件看来属于最后一卷，模型改最后一卷时就得把它们一起带上，
 * 不然整段替换会把它们丢掉。
 */
export function segmentedOutline(text) {
    const split = splitOutline(text);
    if (!split) return String(text ?? '');
    const blocks = split.sections.map(section => `〔第${section.number}卷〕\n${section.lines.join('\n').trim()}`);
    return [split.head.join('\n').trim(), ...blocks].filter(Boolean).join('\n\n');
}

/** 收卷回复里【总纲修订】那一段：「本卷完成：…」的说明 + 若干「〔第N卷〕」开头的整卷新写法。 */
export function parseOutlineRevision(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    // 分段的起点：分隔行；以及第一个分隔行之前、「像标题」的卷标题行 ——
    // 模型忘了写〔〕直接写「## 第四卷 …」时，那是它想给的新写法，不能当成「本卷完成」的说明贴进已完成的卷。
    // 第一个分隔行之后的卷标题不算起点：模型常在新写法开头再写一遍卷标题。
    const marks = [];
    let patched = false;
    lines.forEach((line, at) => {
        const patch = patchNumber(line);
        if (patch !== null) {
            marks.push({ at, number: patch, skip: 1 });
            patched = true;
            return;
        }
        if (patched) return;
        const heading = titleLike(line) ? headingNumber(line) : null;
        // 同一卷连着写两遍标题（「第四卷」再「## 第四卷 风起」）算同一段
        if (heading !== null && marks.at(-1)?.number !== heading) marks.push({ at, number: heading, skip: 0, loose: true });
    });
    const noteEnd = marks.length ? marks[0].at : lines.length;
    const note = lines.slice(0, noteEnd).join('\n').replace(/^[\s*#>]*本卷完成[\s*]*[:：]\s*/, '').trim();
    const revised = new Map();
    marks.forEach((mark, index) => {
        const end = index + 1 < marks.length ? marks[index + 1].at : lines.length;
        const body = lines.slice(mark.at + mark.skip, end).join('\n').trim();
        if (mark.number !== null && body) revised.set(mark.number, body);
    });
    const warnings = [];
    // 没写分隔行、按卷标题认出来的卷：提醒交给 mergeOutline 去说（它知道哪一卷是本卷，本卷那段会并回说明）
    const loose = marks.filter(mark => mark.loose).map(mark => mark.number);
    if (note.split('\n').filter(line => line.trim()).length > NOTE_MAX_LINES) {
        warnings.push(`「本卷完成」的说明有 ${note.split('\n').filter(line => line.trim()).length} 行，偏长，可能混进了没认出来的分卷新写法，请看一眼本卷末尾的「实际写成」。`);
    }
    return { note, revised, warnings, loose };
}

function splitTrailing(lines) {
    let end = lines.length;
    while (end > 1 && !lines[end - 1].trim()) end--;
    return { core: lines.slice(0, end), trailing: lines.slice(end) };
}

const visibleLength = lines => lines.join('').replace(/\s/g, '').length;

const MD_HEADING_RE = /^\s{0,3}(#{1,6})\s+\S/;
const mdLevel = line => String(line ?? '').match(MD_HEADING_RE)?.[1].length ?? null;

/**
 * 一卷分段里跟在后面的附录：卷标题是 Markdown 标题时，之后第一个「和卷标题同级或更高、又不是卷标题」的 Markdown 标题
 * （卷是「## 第二卷」，附录是「## 配角支线」「# 附录」）起，到分段结束都算附录。比卷标题低一级的（「### 尾声」）是这一卷自己的。
 * 为什么要单拎出来：总纲按「第N卷」标题切卷，附录夹在哪一卷后面就落进哪一卷；整段替换那一卷时模型多半只写这一卷的剧情，
 * 附录就被一起换掉了。附录短的话「新写法短了四成」的提醒也拦不住。拎出来以后，换卷只换前面那段，附录原样接回去。
 * 卷标题不是 Markdown 标题（纯文本总纲）时不拆：「一、」「1.」这类行在卷的正文里常常就是列表，分不清是不是附录。
 */
function splitAppendix(lines) {
    const level = mdLevel(lines[0]);
    if (level === null) return { own: lines, appendix: [] };
    const at = lines.findIndex((line, index) => index > 0 && headingNumber(line) === null && mdLevel(line) !== null && mdLevel(line) <= level);
    return at < 0 ? { own: lines, appendix: [] } : { own: lines.slice(0, at), appendix: lines.slice(at) };
}

/** 模型的新写法里如果照抄了旧附录（提示词让它连分段里的东西一起写），从照抄的那个附录标题起去掉，附录用插件保留的原文 */
function dropAppendixEcho(body, appendix) {
    const titles = new Set(appendix.filter(line => mdLevel(line) !== null).map(line => line.trim()));
    if (!titles.size) return body;
    const at = body.findIndex(line => titles.has(line.trim()));
    return at < 0 ? body : body.slice(0, at);
}

/** 换完的一卷后面接回附录，中间空一行 */
function withAppendix(lines, appendix) {
    if (!appendix.length) return lines;
    const core = splitTrailing(lines).core;
    return [...core, '', ...appendix];
}

/**
 * 把修订合进旧总纲。closing 是本次收卷的卷号：
 * - 本卷：标题后加「（已完成）」，有出入时在段末加一行「实际写成：…」；
 * - 之后的卷：模型给了新写法的整段替换（保留原标题行），没给的逐字保留；
 * - 本卷及之前的卷、总纲里没有的卷：模型给了也不收（不许补卷、不许改已写完的卷）。
 * 返回 null 表示旧总纲切不开（没有卷标题），由调用方退回整份替换。
 */
export function mergeOutline(oldText, revisionText, closing) {
    const split = splitOutline(oldText);
    if (!split) return null;
    const parsed = parseOutlineRevision(revisionText);
    const { revised, warnings } = parsed;
    let { note } = parsed;
    // 没写分隔行、以本卷标题开头的那段（「第三卷：主线如期完成……」）其实是本卷的说明，不是新写法：并回说明里
    if (parsed.loose.includes(closing) && revised.has(closing)) {
        const body = revised.get(closing).split('\n');
        if (headingNumber(body[0]) === closing) {
            const rest = body[0].replace(new RegExp(`^[ \\t#*>【\\[（(「]*第\\s*${NUMBER}\\s*卷[^:：]*[:：]?\\s*`), '');
            body[0] = rest;
        }
        note = [note, body.join('\n').trim()].filter(Boolean).join('\n');
        revised.delete(closing);
    }
    const guessed = parsed.loose.filter(number => number !== closing && revised.has(number));
    if (guessed.length) warnings.push(`总纲修订里第 ${guessed.join('、')} 卷没写分隔行〔第N卷〕，按卷标题认成了这几卷的新写法，请核对。`);
    const changed = [];
    const shrunk = [];
    const keptBlocks = [];
    let foundClosing = false;
    const sections = split.sections.map(section => {
        const { own, appendix } = splitAppendix(section.lines);
        const { core, trailing } = splitTrailing(own);
        if (section.number === closing) {
            foundClosing = true;
            // 「实际写成」要放在本卷正文末尾、【暗线】【结局】这类全书尾段之前：
            // 贴在尾段后面的话，以后规划新卷挪尾段时，这一行会跟着【结局】一起挪到新末卷后面
            const cut = trailingBlockStart(core);
            const [title, ...rest] = core.slice(0, cut);
            const marked = /已完成/.test(title) ? title : `${title.replace(/\s+$/, '')}（已完成）`;
            const extra = note && !/^与(原)?计划一致/.test(note) ? [`实际写成：${note}`] : [];
            return withAppendix([marked, ...rest, ...extra, ...core.slice(cut), ...trailing], appendix);
        }
        if (section.number > closing && revised.has(section.number)) {
            let body = revised.get(section.number).split('\n');
            // 模型常在新写法里再写一遍卷标题，去掉，用原来的标题行
            if (headingNumber(body[0]) === section.number) body = body.slice(1);
            while (body.length && !body[0].trim()) body.shift();
            body = dropAppendixEcho(body, appendix);
            if (!body.length) return section.lines;
            changed.push(section.number);
            if (section.number === split.sections.at(-1).number) {
                const keep = keepTrailingBlocks(own, body);
                body = keep.lines;
                keptBlocks.push(...keep.kept);
            }
            if (visibleLength(body) < visibleLength(core.slice(1)) * 0.6) shrunk.push(section.number);
            return withAppendix([core[0], ...body, ...trailing], appendix);
        }
        return section.lines;
    });
    const known = new Set(split.sections.map(section => section.number));
    const ignored = [...revised.keys()].filter(number => number <= closing || !known.has(number));
    const text = [...split.head, ...sections.flat()].join('\n').trim();
    return { text, note, changed, shrunk, ignored, keptBlocks, foundClosing, warnings };
}

/** 总纲里出现过的卷号（标题行或正文里的「第N卷」都算）。整份替换时用来查「新总纲把哪一卷弄丢了」。 */
export function volumesMentioned(text) {
    const found = new Set();
    for (const match of String(text ?? '').matchAll(new RegExp(`第\\s*(${NUMBER})\\s*卷`, 'g'))) {
        const number = parseNumber(match[1]);
        if (number !== null) found.add(number);
    }
    return found;
}

export function lostVolumes(oldText, newText) {
    const after = volumesMentioned(newText);
    return [...volumesMentioned(oldText)].filter(number => !after.has(number)).sort((a, b) => a - b);
}

// 「第8卷之后：待定」这类收尾行：追加了新卷以后它就过时了（新卷里会另写一行新的）
const AFTER_RE = new RegExp(`^[ \\t#*>]*第\\s*${NUMBER}\\s*卷之后`);

function volumeNumberOf(value) {
    if (Number.isInteger(value)) return value;
    const match = String(value ?? '').match(new RegExp(NUMBER));
    return match ? parseNumber(match[0]) : null;
}

/** 新卷的标题照着已有卷标题的样子起：同样的 Markdown 前缀、同样用中文或阿拉伯数字。 */
function newHeading(lastHeading, number) {
    const match = String(lastHeading ?? '').match(new RegExp(`^([ \\t#*>【\\[（(「]*)第\\s*(${NUMBER})\\s*卷`));
    const prefix = match ? match[1].replace(/[【\[（(「]/g, '') : '';
    const chinese = match && !/^\d+$/.test(match[2]);
    // 加粗标题「**第2卷 再起**」：前缀照抄了 **，结尾也要补上，否则新标题的加粗不闭合
    const bold = prefix.match(/(\*\*|__)\s*$/)?.[1] ?? '';
    const suffix = bold && String(lastHeading).trim().endsWith(bold) ? bold : '';
    return `${prefix}第${chinese ? toChineseNumber(number) : number}卷${suffix}`;
}

// 尾段：空行隔开、以【】开头的段落（【暗线】【结局】这类全书性的说明）
const BLOCK_RE = /^[ \t#*>]*【([^】]{1,20})】/;

// 尾段里还可能有一段「第N卷之后：待定」，常常排在【暗线】【结局】后面。也算尾段：
// 不算的话从末尾往前找时第一段就不是【】开头，整组尾段都认不出来，只替换末卷时会被模型的新写法一起换掉
const isTrailingHead = line => BLOCK_RE.test(line) || AFTER_RE.test(line);

/** 返回尾段开始的行号（lines 已去掉末尾空行；等于 lines.length 表示没有尾段）。标题所在的第一段永远不算。 */
function trailingBlockStart(lines) {
    let cut = lines.length;
    while (cut > 1) {
        let start = cut;
        while (start > 0 && lines[start - 1].trim()) start--;
        if (start <= 1 || !isTrailingHead(lines[start])) break;
        cut = start - 1;
        while (cut > 1 && !lines[cut - 1].trim()) cut--;
    }
    return cut;
}

/** 尾段按段拆开，去掉段前空行。 */
function blockParagraphs(lines) {
    const paragraphs = [];
    for (const line of lines) {
        if (!line.trim()) {
            if (paragraphs.at(-1)?.length) paragraphs.push([]);
        } else {
            if (!paragraphs.length) paragraphs.push([]);
            paragraphs.at(-1).push(line);
        }
    }
    return paragraphs.filter(paragraph => paragraph.length);
}

/**
 * 整段替换最后一卷时，旧段里的尾段（【暗线】【结局】）模型没带上的，原样补回去。
 * 提示词要求它连尾段一起写，但它常常只写这一卷的剧情；尾段是全书性的，一丢就静默没了。
 * 按【】里的名字判断带没带：模型改写了【暗线】的内容也算带上了，不重复补。返回补回的名字。
 */
function keepTrailingBlocks(oldLines, body) {
    const core = splitTrailing(oldLines).core;
    const labels = new Set(body.map(line => line.match(BLOCK_RE)?.[1]).filter(Boolean));
    const hasAfter = body.some(line => AFTER_RE.test(line));
    const kept = [];
    const extra = [];
    for (const paragraph of blockParagraphs(core.slice(trailingBlockStart(core)))) {
        const label = paragraph[0].match(BLOCK_RE)?.[1];
        // 「第N卷之后：待定」：新写法里自己写了就用它的，没写就照旧接在最后；不算进补回的名单（不是作者要核对的内容）
        if (!label) {
            if (!hasAfter) extra.push('', ...paragraph);
            continue;
        }
        if (labels.has(label)) continue;
        kept.push(label);
        extra.push('', ...paragraph);
    }
    return { lines: [...splitTrailing(body).core, ...extra], kept };
}

/**
 * 总纲末尾常有【暗线】【结局】这类全书性的段落，切分时它们落在最后一卷里。在后面追加新卷时要把它们挪到新的末尾：
 * 留在原地的话，它们夹在旧末卷和新卷之间，一直算旧末卷的内容，那一卷写完后就再也改不动了（已写的卷不收修改）。
 * 只挪空行隔开、以【】开头的尾段；卷内正文里紧挨着写的【暗线】不动，那是这一卷自己的。
 */
function moveTrailingBlocks(sections, lastKnown) {
    const fromIndex = sections.findIndex(section => section.number === lastKnown);
    if (fromIndex < 0 || fromIndex === sections.length - 1) return;
    const lines = splitTrailing(sections[fromIndex].lines).core;
    const cut = trailingBlockStart(lines);
    if (cut === lines.length) return;
    const moved = blockParagraphs(lines.slice(cut)).flatMap(paragraph => ['', ...paragraph]);
    sections[fromIndex] = { ...sections[fromIndex], lines: lines.slice(0, cut) };
    const last = sections.at(-1);
    sections[sections.length - 1] = { ...last, lines: [...splitTrailing(last.lines).core, ...moved] };
}

/**
 * 规划后续卷的总纲合并。patch = { head, volumes: [{ volume, content }], remove: [卷号] }，written = 已写到第几卷：
 * - 第 written 卷及以前：一律不动（模型写了也不收）；
 * - 已有、还没写的卷：给了新写法的整段替换（新写法第一行是这一卷的标题就用新标题，卷名可能改了），要删的删掉；
 * - 没有的卷：按卷号插进去，追加新卷时去掉旧的「第N卷之后：待定」；
 * - head 非空时替换总纲开头（第一卷之前的全书主线等）。
 * 返回 null 表示旧总纲切不开（没有卷标题），由调用方退回整份替换。
 */
export function mergePlanOutline(oldText, patch, written) {
    const split = splitOutline(oldText);
    if (!split) return null;
    const items = new Map();
    for (const item of Array.isArray(patch?.volumes) ? patch.volumes : []) {
        const number = volumeNumberOf(item?.volume);
        const content = String(item?.content ?? '').trim();
        if (number !== null && content) items.set(number, content);
    }
    const remove = new Set((Array.isArray(patch?.remove) ? patch.remove : []).map(volumeNumberOf).filter(number => number !== null));
    const result = { changed: [], added: [], removed: [], ignored: [], shrunk: [], keptBlocks: [], rescuedBlocks: [], headChanged: false };
    const known = new Set(split.sections.map(section => section.number));
    const lastKnown = split.sections.at(-1).number;
    let rescued = [];
    const orphanAppendix = [];

    let sections = [];
    for (const section of split.sections) {
        const { number } = section;
        if (number <= written) {
            if (items.has(number) || remove.has(number)) result.ignored.push(number);
            sections.push({ number, lines: section.lines });
            continue;
        }
        if (remove.has(number) && !items.has(number)) {
            result.removed.push(number);
            // 删掉的卷后面挂着的附录（配角支线这类）不是这一卷的，接到前一段后面留着
            const { appendix } = splitAppendix(section.lines);
            if (appendix.length) {
                if (sections.length) sections[sections.length - 1] = { ...sections.at(-1), lines: withAppendix(sections.at(-1).lines, appendix) };
                else orphanAppendix.push(...appendix);
            }
            // 删的是末卷时，挂在它后面的【暗线】【结局】是全书性的段落，不能跟着这一卷一起删掉：留下来挪到新的末卷后面
            if (number === lastKnown) {
                // 「第N卷之后：待定」常常排在【暗线】【结局】后面，不先去掉的话尾段认不出来，暗线会跟着这一卷一起被删
                const lines = splitTrailing(section.lines.filter(line => !AFTER_RE.test(line))).core;
                const cut = trailingBlockStart(lines);
                if (cut < lines.length) {
                    rescued = blockParagraphs(lines.slice(cut)).flatMap(paragraph => ['', ...paragraph]);
                    result.rescuedBlocks.push(...blockParagraphs(lines.slice(cut)).map(paragraph => paragraph[0].match(BLOCK_RE)[1]));
                }
            }
            continue;
        }
        if (items.has(number)) {
            const { own, appendix } = splitAppendix(section.lines);
            const { core, trailing } = splitTrailing(own);
            const body = items.get(number).split('\n');
            const heading = headingNumber(body[0]) === number ? body.shift() : core[0];
            while (body.length && !body[0].trim()) body.shift();
            result.changed.push(number);
            let lines = dropAppendixEcho(body, appendix);
            if (number === lastKnown) {
                const keep = keepTrailingBlocks(own, lines);
                lines = keep.lines;
                result.keptBlocks.push(...keep.kept);
            }
            if (visibleLength(lines) < visibleLength(core.slice(1)) * 0.6) result.shrunk.push(number);
            sections.push({ number, lines: withAppendix([heading, ...lines, ...trailing], appendix) });
            continue;
        }
        sections.push({ number, lines: section.lines });
    }
    const lastHeading = split.sections.at(-1).lines[0];
    for (const [number, content] of [...items].sort((a, b) => a[0] - b[0])) {
        if (known.has(number)) continue;
        if (number <= written) {
            result.ignored.push(number);
            continue;
        }
        const body = content.split('\n');
        const heading = headingNumber(body[0]) === number ? body.shift() : newHeading(lastHeading, number);
        while (body.length && !body[0].trim()) body.shift();
        result.added.push(number);
        sections.push({ number, lines: [heading, ...body] });
    }
    if (result.added.length) {
        sections = sections.map(section => ({ ...section, lines: section.lines.filter(line => !AFTER_RE.test(line) || section.number === Math.max(...result.added)) }));
    }
    sections.sort((a, b) => a.number - b.number);
    moveTrailingBlocks(sections, lastKnown);
    if (rescued.length && sections.length) {
        const last = sections.at(-1);
        sections[sections.length - 1] = { ...last, lines: [...splitTrailing(last.lines).core, ...rescued] };
    }
    // 段与段之间至少空一行：追加的新卷、被替换的段可能没带结尾空行
    const blocks = sections.map(section => splitTrailing(section.lines).core.join('\n'));
    let head = split.head.join('\n').trim();
    const newHead = String(patch?.head ?? '').trim();
    if (newHead && newHead !== head) {
        head = newHead;
        result.headChanged = true;
    }
    // 第一卷就被删了、前面没有卷可以挂的附录，放回总纲开头
    if (orphanAppendix.length) head = [head, orphanAppendix.join('\n').trim()].filter(Boolean).join('\n\n');
    result.text = [head, ...blocks].filter(Boolean).join('\n\n');
    return result;
}
