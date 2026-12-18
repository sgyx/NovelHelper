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
// 哪本书都高频的常用词：拿三本真实网文数过，不去掉的话前二十个里一半是它们，作者的口头禅反而挤不进来
const COMMON_WORDS = new Set(['自己', '出来', '起来', '时候', '然后', '已经', '过来', '下来', '看看', '觉得', '可以', '感觉', '如果', '知道', '现在', '什么', '怎么', '因为', '所以', '但是', '只是', '还是', '就是', '不是', '一下', '一样', '这样', '那样', '这里', '那里', '时间', '东西', '事情', '回来', '进来', '出去', '下去', '上去', '起身', '看着', '看见', '听到', '想到', '开始', '为什么', '没有', '似乎', '仿佛', '忽然', '突然', '终于', '一直', '应该', '可能', '真的', '其实', '不过', '虽然', '而且', '一个', '一边', '之后', '以后', '之前', '之间', '这么', '那么', '多少', '有点', '一点']);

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

/** 引号里的台词片段（不嵌套，配不上的开引号算到段尾）。list 是这一段拆好的字（chars(paragraph)） */
function quotes(list) {
    const found = [];
    let open = -1;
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
        // 这一段只拆一次字，数字数、找引号、取两段引号之间的叙述都用它。原来每两段引号之间都把整段重新拆一遍，
        // 很少换行的 txt 一段就是几万字、几百句台词，参照统计成了平方级，手机上卡几秒
        const all = chars(para);
        for (let index = 0; index < all.length; index++) {
            const char = all[index];
            if (/\s/.test(char)) continue;
            total += 1;
            if (char === '！' || char === '!') exclaim += 1;
            else if (char === '？' || char === '?') question += 1;
        }
        ellipsis += (para.match(/…+|\.{3,}/g) ?? []).length;
        const found = quotes(all);
        for (const quote of found) {
            dialogue += chars(quote.text).length;
            lines += 1;
            // 称呼开头：「老张，……」「师父！……」。第一个逗号、叹号前只有两到四个字，
            // 而且不以语气词收尾（「坐吧，」「好啊，」不是称呼）。只是估计，给作者和模型一个大概
            if (/^[^，,！!？?。…]{2,4}[，,！!]/.test(quote.text.trim()) && !/^[^，,！!]*[吧吗呢啊呀了啦哦嘛][，,！!]/.test(quote.text.trim())) vocative += 1;
        }
        // 一句台词中间插了动作或「他说」：同一段里两段引号之间夹着不是空白的叙述
        for (let index = 1; index < found.length; index++) {
            const between = all.slice(found[index - 1].end + 1, found[index].start).join('').trim();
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

/**
 * 判断一个 2～4 字片段和哪个人名有包含关系（人名包含它，或它包含人名），结果和逐个 includes 完全一致。
 * 以前 frequentGrams 对每个片段都把全部人名 includes 两遍：一卷约 60 万个片段、人物条目五百来条的书就是几亿次比较，
 * 手机上打开收卷弹窗卡十几秒。改成查表：片段最多 4 个字（按 UTF-16 最多 8 位），
 * 「人名包含片段」= 片段在某个人名的子串表里；「片段包含人名」= 片段自己的某个子串就是一个人名。子串都按 UTF-16 切，和 includes 同一口径
 */
export function nameMatcher(names) {
    const parts = new Set();
    for (const name of names) {
        for (let start = 0; start < name.length; start++) {
            for (let end = start + 1; end <= Math.min(name.length, start + 8); end++) parts.add(name.slice(start, end));
        }
    }
    const whole = new Set(names);
    return key => {
        if (!names.length) return false;
        if (key.length <= 8 && parts.has(key)) return true;
        if (key.length > 8) return names.some(name => name.includes(key) || key.includes(name));
        for (let start = 0; start < key.length; start++) {
            for (let end = start + 1; end <= key.length; end++) if (whole.has(key.slice(start, end))) return true;
        }
        return false;
    };
}

/** 高频 2～4 字片段。只在汉字连写的地方切，不跨标点；含虚词的、被更长片段几乎全包含的去掉 */
export function frequentGrams(text, { top = GRAM_TOP, sample = GRAM_SAMPLE, exclude = [] } = {}) {
    // 本书人名（校准时数本书正文用）：人名永远排在最前面，挤掉真正的口头禅
    const names = exclude.map(name => String(name ?? '').trim()).filter(name => [...name].length >= 2);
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
    // 先把人名从正文里挖掉再数：只排除含人名的片段的话，「林舟站在」会剩下「舟站」这种半截
    for (const name of [...names].sort((x, y) => y.length - x.length)) picked = picked.split(name).join('\n');
    const touchesName = nameMatcher(names);
    const counts = new Map();
    for (const run of picked.split(/[^\p{Script=Han}]+/u)) {
        const list = [...run];
        for (let n = 2; n <= 4; n++) {
            for (let index = 0; index + n <= list.length; index++) {
                const gram = list.slice(index, index + n);
                if (gram.some(char => FUNCTION_CHARS.has(char))) continue;
                const key = gram.join('');
                if (COMMON_WORDS.has(key)) continue;
                if (touchesName(key)) continue;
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
export function refStats(text, { exclude = [] } = {}) {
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
        grams: frequentGrams(text, { exclude }),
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

/** 一段文字的三个分类指标：台词占比、平均句长、每千字叹号问号省略号 */
function kindMetrics(text) {
    const f = features(text);
    return {
        share: f.total ? f.dialogue / f.total : 0,
        average: f.sentences.length ? f.sentences.reduce((sum, n) => sum + n, 0) / f.sentences.length : 0,
        marks: f.total ? ((f.exclaim + f.question + f.ellipsis) / f.total) * 1000 : 0,
    };
}

/**
 * 单独一段文字（作者粘贴的样段）算哪一类：没有同一本书的别的段落可比，只能用固定门槛。
 * 门槛按三本真实网文定的：叹号问号省略号每千字的中位数从 2.7 到 15.6 都有，低于 25 的不算情绪重。
 */
export function sampleKind(text) {
    const { share, average, marks } = kindMetrics(text);
    if (share >= 0.45) return '对话';
    if (marks >= 25) return '情绪';
    if (share <= 0.12 && average >= 22) return '叙述描写';
    if (average <= 13 && share < 0.3) return '动作';
    return '混合';
}

const quantile = (values, p) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0;
};

/**
 * 一批候选段落在这本书里各算哪一类：和同一本书的别的段落比，不用固定门槛。
 * 为什么：各书差别太大，《我家老婆来自一千年前》叹号问号省略号每千字中位数 15.6，《铁与玫瑰》只有 2.7；
 * 固定门槛下前者六成段落都成了「情绪」，后者一段都没有。比本书大多数段落都突出的，才算那一类。
 */
export function relativeKinds(texts) {
    const metrics = texts.map(kindMetrics);
    const shareHigh = Math.max(0.3, quantile(metrics.map(item => item.share), 0.75));
    const shareLow = Math.min(0.15, quantile(metrics.map(item => item.share), 0.25));
    const marksHigh = Math.max(5, quantile(metrics.map(item => item.marks), 0.8));
    const shortLine = quantile(metrics.map(item => item.average), 0.25);
    const longLine = quantile(metrics.map(item => item.average), 0.5);
    return metrics.map(({ share, average, marks }) => {
        // 用严格大于：一本书里很多段一模一样（每段都这么多叹号）时，等于分位数不算突出
        if (share > shareHigh) return '对话';
        if (marks > marksHigh) return '情绪';
        if (share <= shareLow && average >= longLine) return '叙述描写';
        if (average <= shortLine && share < shareHigh) return '动作';
        return '混合';
    });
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
            candidates.push({ ...window, zone: zone.label, kind: '', text: body });
        }
    }
    // 候选少于 6 段时比不出分布，退回固定门槛
    const kinds = candidates.length >= 6 ? relativeKinds(candidates.map(item => item.text)) : candidates.map(item => sampleKind(item.text));
    candidates.forEach((item, index) => { item.kind = kinds[index]; });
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
export function sampleMessage({ title, rangeLabel = '', batch = 1, stats = null, samples = [], notes = '' }) {
    const read = PLAN_PROMPT_SETS.voice.items.find(item => item.key === 'read').text;
    const head = [
        `【参照书】《${title || '参照书'}》${rangeLabel ? `，${rangeLabel}` : ''}${samples.length ? `，第 ${batch} 批样段` : ''}`,
        '下面是插件从这本书里数出来的统计和挑出来的原文样段，只用来看写法，不要把它的情节、人物搬进本书。',
    ];
    const blocks = [head.join('\n')];
    if (stats) blocks.push(`【统计】\n${statsText(stats)}`);
    // 通读笔记（模型分段读过整个范围写的）：样段只有几千字，笔记补上样段没覆盖到的写法
    if (String(notes ?? '').trim()) blocks.push(`【通读笔记】模型分段读过这个范围后写的，引的例子来自原文。\n${String(notes).trim()}`);
    samples.forEach((sample, index) => {
        const label = [sample.name || sample.kind, sample.where].filter(Boolean).join('，');
        blocks.push(`【样段${index + 1}${label ? `（${label}）` : ''}】\n${sample.text.trim()}`);
    });
    blocks.push(read);
    return blocks.join('\n\n');
}

/**
 * 收卷时本卷用得最多的词串（第三期）：去掉本书人名和常用词，只列给作者看。
 * 不写进每章的注入：把用滥的字写进去会不会反而提醒了模型，还没验证（见方案「还没定的」）。
 * texts 是本卷各章正文，names 是本书人物条目名。返回 [{ gram, count, perTenThousand }]。
 */
export function volumeGrams(texts, names = [], top = 15) {
    return frequentGrams(texts.join('\n'), { exclude: names, top });
}

/* ---- 校准：本书正文和参照书、第一次校准比 ---- */

// 对比的几项。只挑有方向感、作者看得懂的；句长分布、高频词串单独列
const COMPARE_ROWS = [
    ['sentence', '平均句长', '字'],
    ['paragraph', '平均段长', '字'],
    ['dialogue', '台词占全文', '%'],
    ['split', '台词中间插动作或「他说」', '%'],
    ['vocative', '以称呼开头的台词', '%'],
    ['tagged', '用「说 / 道」引出的台词', '%'],
    ['exclaim', '每千字叹号', '个'],
    ['question', '每千字问号', '个'],
    ['ellipsis', '每千字省略号', '处'],
];

/**
 * 几份统计并排：本书这几章、参照书、第一次校准。缺哪份就不出那一列。
 * 只摆数，不下结论：哪项该像参照书、哪项是本书有意不同，作者和模型读正文再定（文档：只说有没有变，不说是哪一层起的作用）。
 */
export function compareStats({ current, reference = null, baseline = null }) {
    const columns = [
        { label: '本书这几章', stats: current },
        reference?.stats ? { label: `参照书《${reference.title || '参照书'}》`, stats: reference.stats } : null,
        baseline?.stats ? { label: '第一次校准时', stats: baseline.stats } : null,
    ].filter(Boolean);
    const lines = COMPARE_ROWS.map(([key, label, unit]) => `${label}：${columns.map(column => `${column.label} ${column.stats?.[key] ?? '—'}${unit}`).join('｜')}`);
    if (current?.grams?.length) lines.push(`本书这几章的高频词串（每万字，人名没排除）：${current.grams.slice(0, 12).map(item => `${item.gram} ${item.perTenThousand}`).join('、')}`);
    return lines.join('\n');
}

/**
 * 校准对话的第一条消息：最近几章正文 + 统计对比，末尾接「对照正文」（插入时插件再附上本书现在的要求）。
 * chapters 是 [{ title, text }]，text 已经是导出用的章节正文（chapterBody）。
 */
export function calibrationMessage({ label = '', chapters = [], comparison = '', firstTime = false, contrast = '' }) {
    const blocks = [
        `【本书最近几章】${label ? `${label}，` : ''}插件附上的正文，只用来对照文风，不要续写。`,
        ...chapters.map(chapter => `【${chapter.title}】\n${chapter.text.trim()}`),
    ];
    if (comparison) {
        blocks.push(`【统计对比】${firstTime ? '这是第一次校准：这几章的数记为基线，以后校准拿来比。' : ''}\n${comparison}`);
    }
    if (contrast) blocks.push(contrast);
    return blocks.join('\n\n');
}

/* ---- 模型通读（可选，花钱） ---- */

export const READ_DEFAULT_SEGMENTS = 6;
export const READ_NOTES_LIMIT = 2000;

/** 一段送多少字：记过模型上限的按上限留一半给提示词和回复，没记过按 2 万字 */
export function readSegmentChars(cap) {
    return cap > 0 ? Math.max(5000, Math.min(40000, Math.floor(cap * 0.5))) : 20000;
}

/**
 * 在范围里均匀取 count 段，每段约 size 字，在段落边界截。范围比 count × size 还小时整个范围按 size 首尾相接切。
 * 返回 [{ start, end }]。
 */
export function readSegments(text, { start = 0, end = String(text ?? '').length, count = READ_DEFAULT_SEGMENTS, size = 20000 } = {}) {
    const source = String(text ?? '');
    const limit = Math.min(end, source.length);
    const span = limit - start;
    if (span <= 0 || count < 1 || size < 1) return [];
    const snap = at => {
        if (at <= start || at >= limit) return Math.min(Math.max(at, start), limit);
        const nl = source.indexOf('\n', at);
        return nl < 0 || nl >= limit ? limit : nl + 1;
    };
    const segments = [];
    if (span <= count * size) {
        for (let at = start; at < limit;) {
            const stop = snap(at + size);
            segments.push({ start: at, end: stop });
            at = stop;
        }
        return segments;
    }
    for (let index = 0; index < count; index++) {
        const from = snap(start + Math.floor(((span - size) * index) / Math.max(1, count - 1)));
        const stop = snap(from + size);
        if (segments.length && from < segments.at(-1).end) continue;
        segments.push({ start: from, end: stop });
    }
    return segments;
}

export const READ_INSTRUCTIONS = `你在帮作者研究一本参照小说的写法。请求里给出书名、这是第几段（全书均匀取的几段之一）和这一段原文。
只写这一段的写法观察，不复述剧情：
- 叙述离人物多近（贴着谁想、隔一层看、远远地讲），视角怎么切换；
- 对话怎么起头、怎么收，台词和动作怎么搭配，人物说话各有什么区别；
- 幽默、紧张、情绪从哪里来（人物嘴里、叙述里、场面安排）；
- 详略怎么分：哪些一笔带过、哪些写足；句子长短、段落长短的习惯；
- 反复出现的手法、句式、口头禅。
每条观察后面括号里引一句原文作例子（逐字照抄，不超过 30 字）。600 字以内。`;

export function readRequest({ title, index, total, text }) {
    return JSON.stringify({ 书名: title || '参照书', 第几段: `第 ${index} 段，共 ${total} 段`, 原文: text });
}

export const NOTES_INSTRUCTIONS = `你在帮作者研究一本参照小说的写法。请求里是对这本书均匀取的几段分别写的写法观察。
把它们合成一份参照书笔记，给作者定自己那本书的文风时参考：
- 按方面分条：叙述距离与视角、对话、幽默与情绪、详略与节奏、句子与段落、反复出现的手法。
- 几段都有的写成这本书的固定写法；只在个别段出现的注明「只在某些段落」。前后段写法明显不同的（比如开头几章和后面不一样）单独说。
- 保留观察里引的原文例子，每条最多一个。
- 不复述剧情，不加观察里没有的东西。
${READ_NOTES_LIMIT} 字以内。`;

export function notesRequest({ title, observations }) {
    return JSON.stringify({ 书名: title || '参照书', 各段观察: observations.map((text, index) => ({ 段: index + 1, 观察: text })) });
}
