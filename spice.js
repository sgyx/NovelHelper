// 原作加料：在一本已经写完的书上，把一笔带过的场面写出来（长篇，一处一处来），
// 或者整本发给模型加情节、改走向（短篇）。原文其余部分一字不动。纯逻辑，不碰酒馆接口，方便单独测试。
//
// 为什么长篇不先整本补档：正经连载动辄几百万字，逐段补一遍档要几十上百次大请求，
// 而「洞房那一处写出来」真正要的只是这一章、前后几段原文、这几个人在前文里是什么关系。
// 所以每处只拼一份「就地资料」：本章（太长就取节选）、前文结尾、下文开头，
// 再在本地按人名检索前文、挑出这几个人的关键段落原文。检索在浏览器里做，不花钱，
// 每处的请求只有一两万字，和书有多长无关。
//
// 为什么让模型输出补丁（在哪句后面插入、把哪句换掉）而不是整章重写：
// 整章重写时模型会顺手改字、漏段、把原文压短，几千字里改了哪儿人眼很难对出来。
// 补丁只说「在原文哪句话之后加什么」，插件在原文里找到那句话再插进去，没被改的原文保证一字不变；
// 找不到的锚点（模型改了字、编了一句）默认不勾，作者看一眼就知道。
import { findChapters } from './chunking.js';
import { normalizeForMatch } from './evidence.js';
import { END_RULE, takeEnd } from './endmark.js';

/* ---- 章节 ---- */

// 认不出章节（短篇、没写标题的 txt）时按这个字数切成「段」，扫描结果和就地资料都按段算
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
            // 标题里的章号（汉字章号也已换成数字），「指定一章」按它找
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

/* ---- 找加料点 ---- */

// 场面词：这类场面本身。跳过词：原文常用来把场面一笔带过的写法，紧跟在场面词后面出现时，多半就是要加料的地方
export const DEFAULT_SCENE_WORDS = ['洞房', '圆房', '花烛', '合卺', '交杯', '春宵', '初夜', '侍寝', '云雨', '缠绵', '温存', '宽衣', '解带', '共枕', '同榻', '同床', '罗帐', '床帐', '纱帐', '帐幔', '鸳鸯'];
// 跳过词：只有跟在场面词后面才算「一笔带过」的说法。单独出现太常见（一本书里「翌日」能有几百处），不能单独算
export const DEFAULT_SKIP_WORDS = ['拉灯', '熄了灯', '吹熄', '吹灭', '红烛', '翌日', '次日', '第二天', '天亮', '天明', '清晨'];
// 一笔带过的说法：单独出现就算，附近没有场面词也列出来（打斗、赶路这类没有固定场面词的也靠它找）。
// * 代表几个字：「一番*之后」能对上「一番云雨之后」「一番苦战之后」
export const DEFAULT_STRONG_WORDS = ['一夜无话', '一夜无眠', '此处省略', '不可描述', '按下不表', '暂且不表', '略过不提', '不必细说', '不必细表', '不再赘述', '一番*之后', '一番*过后'];
// 跳过词要在场面词之后这么多字以内才算「一笔带过」
export const SKIP_RANGE = 600;
// 同一章里离得这么近的命中算同一处
const CLUSTER_RANGE = 1500;
// 场面词落在一章最后这么多字里：写到这儿就换章了，多半是略过去了。只对真正的章算
const TAIL_RANGE = 300;
// 单独出现的一笔带过的说法，离得这么近的算同一处（同一句话里连用两个的情况）
const STRONG_MERGE = 200;
export const MAX_CANDIDATES = 300;
// * 最多代表这么多字，而且不跨标点
const WILDCARD = '[^\\s，。！？；：、,.!?;:“”‘’「」『』（）()]{1,10}';

export function splitWords(text) {
    return [...new Set(String(text ?? '').split(/[\s,，、;；|｜]+/).map(word => word.trim()).filter(word => [...word].length >= 2))];
}

function allHits(text, words) {
    const hits = [];
    for (const word of words) {
        if (word.includes('*')) {
            // 带 * 的词：* 换成「几个不是标点的字」。命中记的是原文里实际的那几个字
            const pattern = word.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join(WILDCARD);
            if (!word.replace(/\*/g, '')) continue;
            for (const match of text.matchAll(new RegExp(pattern, 'g'))) hits.push({ pos: match.index, word: match[0], length: match[0].length });
            continue;
        }
        let at = text.indexOf(word);
        while (at >= 0) {
            hits.push({ pos: at, word, length: word.length });
            at = text.indexOf(word, at + word.length);
        }
    }
    return hits.sort((a, b) => a.pos - b.pos);
}

/** pos 是不是落在这一章的标题行里 */
function inHeading(text, section, pos) {
    const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
    if (lineStart > section.start + 2) return false;
    const lineEnd = text.indexOf('\n', pos);
    return text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd).trim() === section.title;
}

/** 命中处前后的一小段原文，用来在列表里认出是哪一场。不跨段落太多：遇到换行就收住。 */
export function snippetAround(text, pos, { before = 50, after = 110, limit = text.length } = {}) {
    let start = Math.max(0, pos - before);
    const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
    if (lineStart > start) start = lineStart;
    // 不越过本章结尾：片段会写进请求里当「作者标出的位置」，带上下一章的标题会让模型以为位置在下一章
    let end = Math.min(limit, pos + after);
    const lineEnd = text.indexOf('\n', pos + 20);
    if (lineEnd >= 0 && lineEnd < end && lineEnd - pos > 40) end = lineEnd;
    return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

/**
 * 在全书里找「一笔带过」的地方。三种算更像的（kind）：
 * - skip：场面词后面 SKIP_RANGE 字以内跟着跳过词或一笔带过的说法；
 * - tail：场面词落在一章的最后 TAIL_RANGE 字里（只对认出来的章算，按字数切的伪分节不算）；
 * - strong：一笔带过的说法单独出现，附近没有场面词。
 * 其余的场面词命中是 plain（只是提到了这个词）。
 * 每条带 skipHits（后面那些词的位置，strong 标出是不是一笔带过的说法）和 lastPos，定具体位置时要用。
 * 超过 MAX_CANDIDATES 时先丢 plain 的：以前是先截断再过滤，词太泛时真正的加料点会被挤出列表。
 */
export function scanCandidates(text, sections, { sceneWords = DEFAULT_SCENE_WORDS, skipWords = DEFAULT_SKIP_WORDS, strongWords = DEFAULT_STRONG_WORDS } = {}) {
    const source = String(text ?? '');
    const scene = allHits(source, sceneWords);
    const strongSet = new Set(strongWords);
    // 旧进度里跳过词那一栏还留着「一夜无话」这些：两栏都有的按一笔带过的说法算，不重复命中
    // 章名里的词不算（「第十二章 洞房花烛」）：那是在说这一章写的是什么，不是正文里的一处，也定不出位置
    const inBody = hit => {
        const section = sectionAt(sections, hit.pos);
        return !(section && 'number' in section && inHeading(source, section, hit.pos));
    };
    const skips = [
        ...allHits(source, skipWords.filter(word => !strongSet.has(word))).map(hit => ({ ...hit, strong: false })),
        ...allHits(source, strongWords).map(hit => ({ ...hit, strong: true })),
    ].filter(inBody).sort((a, b) => a.pos - b.pos);
    const clusters = [];
    for (const hit of scene) {
        if (!inBody(hit)) continue;
        const section = sectionAt(sections, hit.pos);
        const last = clusters.at(-1);
        if (last && last.section === section && hit.pos - last.lastPos <= CLUSTER_RANGE) {
            last.words.add(hit.word);
            last.lastPos = hit.pos;
            last.hits.push(hit.pos);
            continue;
        }
        clusters.push({ pos: hit.pos, lastPos: hit.pos, hits: [hit.pos], section, words: new Set([hit.word]) });
    }
    let k = 0;
    const used = new Set();
    const result = clusters.map(cluster => {
        while (k < skips.length && skips[k].pos < cluster.pos) k++;
        const skipHits = [];
        for (let j = k; j < skips.length && skips[j].pos <= cluster.lastPos + SKIP_RANGE; j++) {
            if (skips[j].pos >= cluster.section.end) break;
            skipHits.push(skips[j]);
            used.add(skips[j]);
        }
        const skip = [...new Set(skipHits.map(hit => hit.word))];
        const tail = 'number' in cluster.section && cluster.section.end - cluster.lastPos <= TAIL_RANGE;
        return {
            pos: cluster.pos,
            lastPos: cluster.lastPos,
            hits: cluster.hits,
            section: cluster.section,
            words: [...cluster.words],
            skip,
            skipHits,
            kind: skip.length ? 'skip' : tail ? 'tail' : 'plain',
            score: cluster.words.size + (skip.length ? 2 : 0),
            snippet: snippetAround(source, cluster.pos, { limit: cluster.section.end }),
        };
    });
    // 没挂在任何场面词后面的「一笔带过的说法」：各算一处
    let lone = null;
    for (const hit of skips) {
        if (!hit.strong || used.has(hit)) continue;
        const section = sectionAt(sections, hit.pos);
        if (lone && lone.section === section && hit.pos - lone.lastPos <= STRONG_MERGE) {
            lone.lastPos = hit.pos;
            lone.skipHits.push(hit);
            if (!lone.skip.includes(hit.word)) lone.skip.push(hit.word);
            continue;
        }
        lone = {
            pos: hit.pos, lastPos: hit.pos, hits: [], section, words: [], skip: [hit.word], skipHits: [hit], kind: 'strong', score: 2,
            snippet: snippetAround(source, hit.pos, { limit: section?.end ?? source.length }),
        };
        result.push(lone);
    }
    result.sort((a, b) => a.pos - b.pos);
    if (result.length <= MAX_CANDIDATES) return { candidates: result, truncated: 0 };
    const likely = result.filter(item => item.kind !== 'plain');
    const room = Math.max(0, MAX_CANDIDATES - likely.length);
    const kept = new Set([...likely.slice(0, MAX_CANDIDATES), ...result.filter(item => item.kind === 'plain').slice(0, room)]);
    return { candidates: result.filter(item => kept.has(item)), truncated: result.length - kept.size };
}

export const MAX_REGION = 16000;
const BEFORE_CHARS = 1500;
const AFTER_CHARS = 1200;
export const EXCERPT_BUDGET = 8000;
const EXCERPT_PARA = 320;
const LOG_BUDGET = 3000;

/** 发给模型的「本章」范围：整章，或者章太长时以 pos 为中心取 MAX_REGION 字，边界落在换行处。 */
export function regionFor(text, section, pos = section.start, max = MAX_REGION) {
    if (section.end - section.start <= max) return { start: section.start, end: section.end, trimmed: false };
    let start = Math.max(section.start, Math.min(pos - Math.floor(max * 0.4), section.end - max));
    let end = Math.min(section.end, start + max);
    // 起点往后挪到下一个换行（不往前挪：往前会超出 max），挪的距离小于加料点前留的余量，pos 一定还在范围里
    const nlStart = text.indexOf('\n', start);
    if (start > section.start && nlStart >= 0 && nlStart - start < Math.min(2000, max * 0.3)) start = nlStart + 1;
    const nlEnd = text.lastIndexOf('\n', end);
    if (nlEnd > start + max / 2) end = nlEnd + 1;
    return { start, end, trimmed: true };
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

/**
 * 前文里这几个人的原文摘录（按时间顺序），给模型认人物关系用：在 before 之前按名字找段落。
 * 挑法：每个名字第一次出场那段；几个名字同段出现的优先（两人之间的事才是加料要接的）；
 * 预算的六成给离加料点最近的，剩下的在更早的里面均匀取 —— 关系是一步步走过来的，只给最近的会漏掉起点。
 */
export function nameExcerpts(text, sections, names, before, budget = EXCERPT_BUDGET) {
    const list = (names ?? []).filter(Boolean);
    if (!list.length || before <= 0) return [];
    const source = String(text ?? '').slice(0, before);
    const paras = new Map();
    const firsts = [];
    for (const name of list) {
        let at = source.indexOf(name);
        if (at >= 0) firsts.push(at);
        while (at >= 0) {
            const para = paragraphAround(source, at);
            const key = para.start;
            const entry = paras.get(key) ?? { ...para, names: new Set() };
            entry.names.add(name);
            paras.set(key, entry);
            at = source.indexOf(name, para.end);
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

/** 别处已经加过的内容，按在书里的先后排；太长时留离这一处最近的。 */
export function logFor(spots, current, budget = LOG_BUDGET) {
    const others = spots
        .filter(spot => spot.id !== current.id && spot.result?.log && spot.result.patches?.some(patch => patch.on))
        .map(spot => ({ pos: spot.pos, line: `- ${spot.sectionTitle}：${spot.result.log}` }))
        .sort((a, b) => Math.abs(a.pos - current.pos) - Math.abs(b.pos - current.pos));
    const kept = [];
    let used = 0;
    for (const item of others) {
        if (used + item.line.length > budget) break;
        kept.push(item);
        used += item.line.length;
    }
    return kept.sort((a, b) => a.pos - b.pos).map(item => item.line).join('\n');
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
- 不要复述原文已经写了的内容，也不要替原作补写和作者要求无关的情节。`;

/** 长篇一处一处加料。 */
export const SPOT_INSTRUCTIONS = `你在给一部已经写完的小说「加料」：原文在某处一笔带过的场面（或者作者指定的地方），按作者的要求写出来，加进原文。原文其余部分一字不改。
请求中给出：作者的要求、相关人物在前文里的原文摘录（按时间顺序，中间省略了很多）、之前在别处加过的内容、前文结尾、要加料的这一章（【本章】）、下文开头。
只在【本章】里动笔，「位置」「原句」只能摘【本章】里的句子。
${CRAFT}
- 【已加料记录】里写过的事算数：已经发生过的就不要再写成第一次；写法和花样避免和记录里的重复。
- 替换只用来换掉一笔带过的那一两句（比如「一夜无话」「次日清晨」之前那句），不要大段换掉原文。

${PATCH_FORMAT}

最后写：
〓记录〓
<一两句话：这次写了什么、人物关系走到了哪一步，供之后在别处加料时参考>
${END_RULE}`;

/** 短篇整本：加情节、加场面，可选从某处起改走向。 */
export function wholeInstructions({ reroute = false } = {}) {
    const rerouteFormat = reroute ? `

作者允许改走向：如果要求需要从某处起改变后面的故事，用
〓改写到结尾〓
起点：<原文里的一句话，逐字照抄；从这句（含）起到全文结尾全部换掉>
内容：
<从这里开始的新正文，一直写到新的结尾>
〓改写到结尾〓最多一处，放在所有〓插入〓、〓替换〓之后；起点之后的原文全部作废，所以起点之后不要再写别的〓插入〓、〓替换〓。只是加一段情节、后文照旧接得上的，不要用它。` : '';
    return `你在给一部已经写完的小说加情节：按作者的要求，把新的场面或情节写进原文。请求中给出作者的要求和全文。原文其余部分一字不改。
${CRAFT}
- 加进去的内容不能和后文冲突：后文默认成立的事（谁什么时候才认识谁、第一次发生在哪里、秘密在哪里才揭开）不能被新内容提前推翻。
- 替换只用来换掉一笔带过的那一两句，不要大段换掉原文。

${PATCH_FORMAT}${rerouteFormat}

最后写：
〓记录〓
<一两句话：这次在哪里加了什么>
${END_RULE}`;
}

export const SPICE_FORMAT = '按系统说明，用〓插入〓 / 〓替换〓（作者允许时还有〓改写到结尾〓）写出要加进原文的内容，最后写〓记录〓和【完】。';
export const SPICE_LEAD = '以下是任务资料：作者的要求和原作正文。原作正文是要加料的底本，按系统说明在里面加内容：';
export const SPICE_REMINDER = `【任务提醒】不要扮演角色，不要输出思考过程，不要把原文从头抄一遍。只按系统说明的格式输出：${SPICE_FORMAT}`;

function wantText(globalWant, spotWant) {
    return [String(globalWant ?? '').trim(), String(spotWant ?? '').trim() ? `这一处：${String(spotWant).trim()}` : ''].filter(Boolean).join('\n') || '（作者没写具体要求：把这一处一笔带过的场面完整写出来。）';
}

/**
 * 一处加料的请求资料。region 是发给模型的【本章】范围（regionFor 的结果）。
 * 加料点附近的原句单独标出来：一章里可能有好几处像的地方，模型要知道作者指的是哪一处。
 */
export function spotRequest({ title, text, sections, spot, region, globalWant, names, log }) {
    const section = sectionAt(sections, spot.pos);
    const before = text.slice(Math.max(0, region.start - BEFORE_CHARS), region.start).trim();
    const after = text.slice(region.end, region.end + AFTER_CHARS).trim();
    const nextSection = sectionAt(sections, region.end);
    const excerpts = nameExcerpts(text, sections, names, region.start);
    const blocks = [
        `《${title}》`,
        `【作者的要求】\n${wantText(globalWant, spot.want)}`,
        names?.length ? `【涉及的人物】${names.join('、')}` : '',
        excerpts.length ? `【相关人物在前文的原文摘录】（按时间顺序，只是摘录）\n${excerpts.map(item => `＝${item.section}＝\n${item.text}`).join('\n\n')}` : '',
        log ? `【已加料记录】（之前在别处加过的内容，算数）\n${log}` : '',
        before ? `【前文结尾】\n${before}` : '',
        `【本章：${section?.title ?? ''}${region.trimmed ? '（节选）' : ''}】\n${text.slice(region.start, region.end).trim()}`,
        spot.snippet ? `【作者标出的位置】在【本章】「${spot.snippet}」附近。` : '',
        after ? `【下文开头${nextSection && nextSection !== section ? `：${nextSection.title}` : ''}】\n${after}` : '',
    ];
    return blocks.filter(Boolean).join('\n\n');
}

export function wholeRequest({ title, text, want }) {
    return [`《${title}》`, `【作者的要求】\n${String(want ?? '').trim() || '（作者没写具体要求）'}`, `【全文】\n${String(text ?? '').trim()}`].join('\n\n');
}

/** 回复被截断后接着写的请求：带上已经写出的末尾，让模型从断处接下去。 */
export function continueRequest(material, written, tailChars = 3000) {
    const tail = [...String(written ?? '')].slice(-tailChars).join('');
    return `${material}\n\n【你上一次的回复在这里断了（只给出末尾部分）】\n${tail}\n\n【接着写】从断开的地方直接接下去：不要重复已经写出的部分，不要加说明；如果断在〓标记〓的内容中间，就接着写那段内容。写完后照常补上〓记录〓和最后的【完】。`;
}

/* ---- 解析回复 ---- */

const MARK_RE = /^[ \t\u3000#*>]*〓\s*(插入|替换|改写到结尾|记录)\s*〓[ \t*]*$/gm;
const TYPE = { 插入: 'insert', 替换: 'replace', 改写到结尾: 'reroute' };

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
 * 拆回复：{ patches: [{ type, anchor, content }], log, complete }。
 * 每个块里「位置 / 原句 / 起点」取那一行，「内容：」之后全部算新正文（「内容：」同一行后面有字也算第一段）。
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
        const anchorField = fieldOf(body, type === 'insert' ? ['位置', '原句'] : type === 'replace' ? ['原句', '位置'] : ['起点', '原句', '位置']);
        const contentField = fieldOf(body, ['内容', '新内容', '正文']);
        if (!anchorField || !contentField) {
            patches.push({ type, anchor: anchorField ? cleanAnchor(anchorField.value) : '', content: '', broken: true });
            return;
        }
        const content = body.slice(contentField.index + contentField.length - contentField.value.length).trim();
        patches.push({ type, anchor: cleanAnchor(anchorField.value), content });
    });
    return { patches, log, complete };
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
        start = end = found.end;
        // 模型只摘了半句（停在逗号前）时，插在这半句后面会把一句话劈开，下一段以「，」开头。挪到这句话的句末
        if (!SENTENCE_END_RE.test(text[end - 1] ?? '')) {
            const lineEnd = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
            const rest = text.slice(end, Math.min(lineEnd, end + SNAP_LIMIT));
            const stop = rest.search(SENTENCE_END_RE);
            if (stop >= 0 || lineEnd <= end + SNAP_LIMIT) {
                end = stop >= 0 ? end + stop + 1 : lineEnd;
                while (end < text.length && TRAIL_RE.test(text[end])) end++;
                start = end;
                snapped = end !== found.end;
            }
        }
    }
    else if (patch.type === 'replace') ({ start, end } = found);
    else {
        start = found.start;
        end = text.length;
    }
    const placed = layoutEdit(text, { start, end, type: patch.type }, lines, style);
    return { ...placed, removed: placed.end - placed.start, count: found.count, snapped };
}

/**
 * 位置已经确定（start、end 相对 text）时，把新内容排成一处改动 { start, end, insert, added }。
 * 从 editFor 里拆出来：作者自己点中位置的那条路（spice-pick.js）不经过「找原句」，但段落怎么接要和补丁完全一样，
 * 两处各写一份的话，缩进和空行的处理迟早会对不上。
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
    if (type === 'reroute') insert += '\n';
    else if (!atParaEnd) insert += joiner;
    return { start, end, insert, added: body.replace(/\s/g, '').length };
}

// 替换掉的原文超过这么多字，默认不勾：提示词要求只换一笔带过的一两句，换掉大段多半是模型在重写原文
export const LARGE_REPLACE = 200;

/**
 * 一次回复的全部补丁落到原文上：每个补丁带 edit（绝对坐标）或 error，以及默认勾不勾（on）和提醒（warn）。
 * offset 是 text 在全书里的起点（就地资料只发了本章，定位在本章里做，再换算回全书）。
 */
export function resolvePatches(text, patches, { offset = 0, allowReroute = false } = {}) {
    const style = paragraphStyle(text);
    const index = indexNormalized(text);
    return patches.map(patch => {
        if (patch.type === 'reroute' && !allowReroute) return { ...patch, error: '没允许改走向，这一处不能用', on: false };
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

/* ---- 短篇整本 ---- */

// 整本能一次发出去的默认上限（字）。没记过模型上限时按这个；记过的按模型上限留三成给回复和提示词
export const WHOLE_DEFAULT = 80000;
export const WHOLE_HARD = 200000;

export function wholeLimit(cap) {
    return cap > 0 ? Math.min(WHOLE_HARD, Math.floor(cap * 0.7)) : WHOLE_DEFAULT;
}

/**
 * 接回进度时实际用哪种模式。存下的是整本、但这本书现在超过了整本上限（换了上限更小的模型）时只能逐处。
 * 进度里的 mode 要跟着改，不能只改界面上的单选框：导出和「勾了几处」都按进度里的 mode 取改动，
 * 只改单选框的话界面显示逐处，导出的却是整本那份补丁。
 */
export function resumeMode(job, wholeAllowed) {
    return job?.mode === 'whole' && wholeAllowed ? 'whole' : 'spots';
}

/** 要合进原文的改动：按进度里的模式取整本或逐处的结果，只要勾上的、算出了位置的 */
export function jobEdits(job) {
    const usable = patches => (patches ?? []).filter(patch => patch.on && patch.edit);
    if (job?.mode === 'whole') return usable(job.whole?.result?.patches).map(patch => ({ ...patch.edit, label: '整本' }));
    return (job?.spots ?? []).flatMap(spot => usable(spot.result?.patches).map(patch => ({ ...patch.edit })));
}
