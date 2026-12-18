// 参照小说（定文风的可选一步）的纯逻辑：本地统计、挑样段、拼成插进对话的消息。不碰酒馆接口，方便单独测试；
// 弹窗在 voice-dialog.js，方案见 doc/craft/book_style_requirement.md「三、参照小说」。
//
// 为什么不整本发给模型：长篇几百万字放不进一次请求，每轮都带又贵又会冲掉别的内容；小众书模型也不熟，
// 不能靠它的记忆。所以分两样：整个范围都数一遍的统计（不花钱，补样段的偏差），和几千字的样段（让模型看到真实的句子）。
// 长篇靠「换一批」分几轮读，作者每轮取舍，等于自己控制的通读。
import { PLAN_PROMPT_SETS } from './plan-prompts.js';

const QUOTE_OPEN = '“「『"';
const QUOTE_CLOSE = '”」』"';
const SENTENCE_END = '。！？!?…';
// 样段的大小：短了看不出段落节奏，长了一批放不下几段
export const SAMPLE_MIN = 800;
export const SAMPLE_MAX = 1500;
export const BATCH_CHARS = 6000;
// 高频词串最多数这么多字：几百万字逐字切 2～4 字片段，浏览器会卡住；均匀取的这些字已经够看出口头禅
const GRAM_SAMPLE = 200000;
const GRAM_TOP = 20;
// 虚词、代词：含这些字的片段几乎都是「他说」「了一」这种，不是作者的口头禅
const FUNCTION_CHARS = new Set([...'的了是在我他她你它们着也就都而和与这那一不个有么吗呢吧啊之其被把给说道又还很没']);

const chars = text => [...String(text ?? '')];
const isHan = char => /\p{Script=Han}/u.test(char);

/** 段落：按换行切，去掉空行 */
export function paragraphs(text) {
    return String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
}

/** 句子长度（字数，不算空白）：按句末标点切，连续的标点（「！？」「……」）算一处 */
function sentenceLengths(text) {
    const lengths = [];
    let current = 0;
    let ended = false;
    for (const char of String(text ?? '')) {
        if (/\s/.test(char)) continue;
        if (SENTENCE_END.includes(char)) {
            ended = true;
            continue;
        }
        if (ended && current) {
            lengths.push(current);
            current = 0;
        }
        ended = false;
        if (!QUOTE_OPEN.includes(char) && !QUOTE_CLOSE.includes(char)) current += 1;
    }
    if (current) lengths.push(current);
    return lengths;
}

/** 引号里的台词片段（不嵌套，配不上的开引号算到段尾） */
function quotes(paragraph) {
    const found = [];
    let open = -1;
    const list = chars(paragraph);
    list.forEach((char, index) => {
        if (open < 0 && QUOTE_OPEN.includes(char)) open = index;
        else if (open >= 0 && QUOTE_CLOSE.includes(char) && index > open) {
            found.push({ start: open, end: index, text: list.slice(open + 1, index).join('') });
            open = -1;
        }
    });
    return found;
}

/** 一段文字的几项特征，统计和挑样段共用 */
export function features(text) {
    const paras = paragraphs(text);
    let total = 0;
    let dialogue = 0;
    let lines = 0;
    let split = 0;
    let vocative = 0;
    let tagged = 0;
    let exclaim = 0;
    let question = 0;
    let ellipsis = 0;
    for (const para of paras) {
        const list = chars(para).filter(char => !/\s/.test(char));
        total += list.length;
        for (const char of list) {
            if (char === '！' || char === '!') exclaim += 1;
            else if (char === '？' || char === '?') question += 1;
        }
        ellipsis += (para.match(/…+|\.{3,}/g) ?? []).length;
        const found = quotes(para);
        for (const quote of found) {
            dialogue += chars(quote.text).length;
            lines += 1;
            // 称呼开头：「老张，……」「师父！……」。第一个逗号、叹号前只有两到四个字，
            // 而且不以语气词收尾（「坐吧，」「好啊，」不是称呼）。只是估计，给作者和模型一个大概
            if (/^[^，,！!？?。…]{2,4}[，,！!]/.test(quote.text.trim()) && !/^[^，,！!]*[吧吗呢啊呀了啦哦嘛][，,！!]/.test(quote.text.trim())) vocative += 1;
        }
        // 一句台词中间插了动作或「他说」：同一段里两段引号之间夹着不是空白的叙述
        for (let index = 1; index < found.length; index++) {
            const between = chars(para).slice(found[index - 1].end + 1, found[index].start).join('').trim();
            if (between && !/^[，,。]$/.test(between)) split += 1;
        }
        // 用「说 / 道」引出台词：引号前紧挨着「说：」「道，」，或者引号后接着「他说」「笑道」
        tagged += (para.match(/[说道][：:，,]?\s*[“「『"]/g) ?? []).length;
        tagged += (para.match(/[”」』"][^。！？\n“「『"]{0,6}[说道][。，,：:]/g) ?? []).length;
    }
    const sentences = sentenceLengths(paras.join('\n'));
    return { total, paragraphs: paras.length, dialogue, lines, split, vocative, tagged, exclaim, question, ellipsis, sentences };
}

const per = (count, base, unit) => (base ? Math.round((count / base) * unit * 10) / 10 : 0);
const percent = (count, base) => (base ? Math.round((count / base) * 100) : 0);

/** a、b 首尾重叠两个字以上时接成一条（谁在前都行），接不上返回空串 */
function joinGrams(a, b) {
    const x = [...a];
    const y = [...b];
    for (let k = Math.min(x.length, y.length) - 1; k >= 2; k--) {
        if (x.slice(-k).join('') === y.slice(0, k).join('')) return x.join('') + y.slice(k).join('');
        if (y.slice(-k).join('') === x.slice(0, k).join('')) return y.join('') + x.slice(k).join('');
    }
    return '';
}

/** 高频 2～4 字片段。只在汉字连写的地方切，不跨标点；含虚词的、被更长片段几乎全包含的去掉 */
export function frequentGrams(text, { top = GRAM_TOP, sample = GRAM_SAMPLE } = {}) {
    const source = String(text ?? '');
    // 太长时均匀取几段，不只取开头：开头几章的写法常常和后面不一样
    let picked = source;
    if (source.length > sample) {
        const pieces = 10;
        const size = Math.floor(sample / pieces);
        picked = Array.from({ length: pieces }, (_, index) => {
            const start = Math.floor(((source.length - size) * index) / (pieces - 1));
            return source.slice(start, start + size);
        }).join('\n');
    }
    const counts = new Map();
    for (const run of picked.split(/[^\p{Script=Han}]+/u)) {
        const list = [...run];
        for (let n = 2; n <= 4; n++) {
            for (let index = 0; index + n <= list.length; index++) {
                const gram = list.slice(index, index + n);
                if (gram.some(char => FUNCTION_CHARS.has(char))) continue;
                const key = gram.join('');
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }
        }
    }
    const han = [...picked].filter(isHan).length || 1;
    const ranked = [...counts.entries()].filter(([, count]) => count >= 3).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
    const result = [];
    for (const [gram, count] of ranked) {
        // 「拉开车门」出现 30 次，「拉开车」「开车门」也各 30 次：只留最长的那个
        if (result.some(item => item.gram.includes(gram) && item.count >= count * 0.8)) continue;
        // 更长的说法（「风从北面山口灌进来」）切成 4 字会冒出一串首尾相接的片段：
        // 和已经留下的某个片段首尾重叠两个字以上、次数又差不多的，算同一句话，接成一条
        const joined = result.find(item => Math.abs(item.count - count) <= count * 0.2 && joinGrams(item.gram, gram));
        if (joined) {
            joined.gram = joinGrams(joined.gram, gram);
            continue;
        }
        const shorter = result.findIndex(item => gram.includes(item.gram) && count >= item.count * 0.8);
        if (shorter >= 0) result.splice(shorter, 1);
        result.push({ gram, count, perTenThousand: per(count, han, 10000) });
        if (result.length >= top * 2) break;
    }
    return result.slice(0, top);
}

/** 本地统计：对整个范围数一遍。结果给作者看，也原样插进对话给模型当客观依据 */
export function refStats(text) {
    const f = features(text);
    const lengths = f.sentences;
    const count = lengths.length || 1;
    const buckets = [
        ['10 字以内', lengths.filter(n => n <= 10).length],
        ['11～25 字', lengths.filter(n => n > 10 && n <= 25).length],
        ['26～50 字', lengths.filter(n => n > 25 && n <= 50).length],
        ['50 字以上', lengths.filter(n => n > 50).length],
    ];
    return {
        chars: f.total,
        sentence: Math.round(lengths.reduce((sum, n) => sum + n, 0) / count),
        buckets: buckets.map(([label, n]) => ({ label, percent: percent(n, lengths.length) })),
        paragraph: f.paragraphs ? Math.round(f.total / f.paragraphs) : 0,
        dialogue: percent(f.dialogue, f.total),
        split: percent(f.split, f.lines),
        vocative: percent(f.vocative, f.lines),
        tagged: percent(f.tagged, f.lines),
        exclaim: per(f.exclaim, f.total, 1000),
        question: per(f.question, f.total, 1000),
        ellipsis: per(f.ellipsis, f.total, 1000),
        grams: frequentGrams(text),
    };
}

/** 统计写成几行：给作者看的和插进对话的是同一份 */
export function statsText(stats) {
    const lines = [
        `统计范围约 ${stats.chars} 字。`,
        `平均句长 ${stats.sentence} 字；句子长短分布：${stats.buckets.map(item => `${item.label} ${item.percent}%`).join('，')}。`,
        `平均段长 ${stats.paragraph} 字。`,
        `台词占全文 ${stats.dialogue}%；台词中间插了动作或「他说」的占台词的 ${stats.split}%；以称呼开头的台词占 ${stats.vocative}%；用「说 / 道」引出的台词占 ${stats.tagged}%。`,
        `每千字：叹号 ${stats.exclaim} 个，问号 ${stats.question} 个，省略号 ${stats.ellipsis} 处。`,
    ];
    if (stats.grams?.length) lines.push(`高频词串（每万字出现次数，人名没排除）：${stats.grams.map(item => `${item.gram} ${item.perTenThousand}`).join('、')}。`);
    return lines.join('\n');
}

/** 一段文字算哪一类样段。规则先用简单指标，实测分不开再改（见文档「还没定的」） */
export function sampleKind(text) {
    const f = features(text);
    const share = f.total ? f.dialogue / f.total : 0;
    const average = f.sentences.length ? f.sentences.reduce((sum, n) => sum + n, 0) / f.sentences.length : 0;
    const marks = f.total ? ((f.exclaim + f.question + f.ellipsis) / f.total) * 1000 : 0;
    if (share >= 0.45) return '对话';
    if (marks >= 12) return '情绪';
    if (share <= 0.15 && average >= 22) return '叙述描写';
    if (average <= 14) return '动作';
    return '混合';
}

/**
 * 从 start 往后按段落凑一段 SAMPLE_MIN～SAMPLE_MAX 字，在段落边界截。返回 { start, end }（原文下标）。
 * 起点先挪到下一段的开头：不从半段话开始。
 */
function windowAt(text, start, limit) {
    let from = start;
    if (from > 0 && text[from - 1] !== '\n') {
        const nl = text.indexOf('\n', from);
        if (nl < 0 || nl >= limit) return null;
        from = nl + 1;
    }
    while (from < limit && /\s/.test(text[from])) from += 1;
    let end = from;
    let size = 0;
    while (end < limit && size < SAMPLE_MIN) {
        let nl = text.indexOf('\n', end);
        if (nl < 0 || nl > limit) nl = limit;
        const next = text.slice(end, nl).replace(/\s/g, '').length;
        if (size && size + next > SAMPLE_MAX) break;
        size += next;
        end = Math.min(limit, nl + 1);
    }
    if (size < SAMPLE_MIN / 2) return null;
    return { start: from, end: end > from && text[end - 1] === '\n' ? end - 1 : end };
}

/** 作者指定的一段：从 at 所在那一段的开头起凑一段。原文里找不到或凑不出返回 null */
export function sampleAt(text, at) {
    const source = String(text ?? '');
    if (!Number.isInteger(at) || at < 0 || at >= source.length) return null;
    const start = source.lastIndexOf('\n', at) + 1;
    const window = windowAt(source, start, source.length);
    if (!window) return null;
    const body = source.slice(window.start, window.end);
    return { ...window, kind: sampleKind(body), text: body };
}

/** 简单的伪随机（同一批号结果固定）：「换一批」靠批号变，测试也能复现 */
function random(seed) {
    let value = (seed * 2654435761) % 4294967296 || 1;
    return () => {
        value = (value * 1664525 + 1013904223) % 4294967296;
        return value / 4294967296;
    };
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;

/**
 * 挑一批样段：范围分成前、中、后三部分，每部分轮流要不同类型，凑到 BATCH_CHARS 字左右。
 * avoid 是以前插入过的样段（[{ start, end }]），不再挑重叠的；batch 是第几批，决定从哪些位置下手。
 * 范围太小、都挑过了，返回的会少于预期，弹窗按实际数量显示。
 */
export function pickSamples(text, { start = 0, end = String(text ?? '').length, avoid = [], batch = 1, budget = BATCH_CHARS } = {}) {
    const source = String(text ?? '');
    const limit = Math.min(end, source.length);
    if (limit - start < SAMPLE_MIN / 2) return [];
    const next = random(batch);
    const zones = ['前', '中', '后'].map((label, index) => ({
        label,
        start: start + Math.floor(((limit - start) * index) / 3),
        end: start + Math.floor(((limit - start) * (index + 1)) / 3),
    }));
    // 每部分取一些候选：位置按批号打散，算出类型，之后按类型轮流挑
    const candidates = [];
    for (const zone of zones) {
        const span = zone.end - zone.start;
        const tries = Math.max(1, Math.min(12, Math.floor(span / SAMPLE_MAX)));
        for (let index = 0; index < tries; index++) {
            const at = zone.start + Math.floor(next() * Math.max(1, span - SAMPLE_MIN));
            const window = windowAt(source, at, zone.end);
            if (!window) continue;
            if (avoid.some(item => overlaps(item, window)) || candidates.some(item => overlaps(item, window))) continue;
            const body = source.slice(window.start, window.end);
            candidates.push({ ...window, zone: zone.label, kind: sampleKind(body), text: body });
        }
    }
    const picked = [];
    const wanted = ['对话', '叙述描写', '动作', '情绪', '混合'];
    let total = 0;
    for (let round = 0; round < 4 && total < budget; round++) {
        for (const zone of zones) {
            if (total >= budget) break;
            const pool = candidates.filter(item => item.zone === zone.label && !picked.includes(item));
            if (!pool.length) continue;
            const have = new Set(picked.map(item => item.kind));
            const choice = wanted.map(kind => pool.find(item => item.kind === kind && !have.has(kind))).find(Boolean) ?? pool[0];
            picked.push(choice);
            total += choice.text.replace(/\s/g, '').length;
        }
    }
    return picked.sort((a, b) => a.start - b.start);
}

/**
 * 插进对话的那条消息：书名、范围、第几批、统计、各样段，末尾接「读参照」的要求。
 * 写明这些是参照原文：模型要拿它们学写法，不是把情节搬进本书。
 */
export function sampleMessage({ title, rangeLabel = '', batch = 1, stats = null, samples = [] }) {
    const read = PLAN_PROMPT_SETS.voice.items.find(item => item.key === 'read').text;
    const head = [
        `【参照书】《${title || '参照书'}》${rangeLabel ? `，${rangeLabel}` : ''}${samples.length ? `，第 ${batch} 批样段` : ''}`,
        '下面是插件从这本书里数出来的统计和挑出来的原文样段，只用来看写法，不要把它的情节、人物搬进本书。',
    ];
    const blocks = [head.join('\n')];
    if (stats) blocks.push(`【统计】\n${statsText(stats)}`);
    samples.forEach((sample, index) => {
        const label = [sample.name || sample.kind, sample.where].filter(Boolean).join('，');
        blocks.push(`【样段${index + 1}${label ? `（${label}）` : ''}】\n${sample.text.trim()}`);
    });
    blocks.push(read);
    return blocks.join('\n\n');
}
