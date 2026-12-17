// 章节字数：从大纲里认目标字数、数正文字数、生成篇幅要求和压缩指令。纯逻辑，不碰酒馆接口。
//
// 为什么要专门做：模型数不清自己写了多少字，大纲里写「约6000字」，实际常常写到 9000。
// 只把数字夹在重场描述里，模型基本看不见；所以要把它单独拎出来，在离生成点最近的地方给出上下限，
// 并按重场分配（模型对「这一段约 2000 字」的把握比对「全章 6000 字」准得多），写完再数一遍。

// 允许上下浮动一成；超过一成半才提醒，免得每章都亮黄灯。
export const TOLERANCE = 0.1;
export const ALERT = 0.15;
// 小于 500 或大于 5 万的数字多半不是章节字数（「3字诀」「10万字的长篇」）。
const MIN_WORDS = 500;
const MAX_WORDS = 50000;

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000 };
const CN_NUMBER = '[零〇一二三四五六七八九十百千两万]+';
const AR_NUMBER = '\\d+(?:\\.\\d+)?\\s*[千kK万wW]?';
const NUMBER_RE = new RegExp(`(${AR_NUMBER}|${CN_NUMBER})`);

function chineseBelowWan(text) {
    let total = 0;
    let digit = 0;
    for (const char of text) {
        if (char in CN_DIGITS) digit = CN_DIGITS[char];
        else if (char in CN_UNITS) {
            total += (digit || 1) * CN_UNITS[char];
            digit = 0;
        } else return null;
    }
    return total + digit;
}

/** 「6000」「6千」「6k」「0.6万」「六千」「六千五」都认。认不出返回 null。 */
function toNumber(raw) {
    const text = String(raw ?? '').replace(/\s+/g, '');
    const arabic = text.match(/^(\d+(?:\.\d+)?)([千kK万wW]?)$/);
    if (arabic) {
        const scale = { 千: 1000, k: 1000, K: 1000, 万: 10000, w: 10000, W: 10000 }[arabic[2]] ?? 1;
        return Math.round(Number(arabic[1]) * scale);
    }
    if (!new RegExp(`^${CN_NUMBER}$`).test(text)) return null;
    const [high, low = ''] = text.split('万');
    if (text.includes('万')) {
        const wan = high ? chineseBelowWan(high) : 1;
        // 「一万二」是 12000，不是 10002
        const rest = /^[一二三四五六七八九两]$/.test(low) ? CN_DIGITS[low] * 1000 : low ? chineseBelowWan(low) : 0;
        return wan === null || rest === null ? null : wan * 10000 + rest;
    }
    // 「六千五」口语里是 6500：末位单独一个数字时，按上一个单位的十分之一算。
    const spoken = text.match(/^(.*[千百])([一二三四五六七八九两])$/);
    if (spoken) {
        const base = chineseBelowWan(spoken[1]);
        const unit = CN_UNITS[spoken[1].at(-1)] / 10;
        return base === null ? null : base + CN_DIGITS[spoken[2]] * unit;
    }
    return chineseBelowWan(text);
}

function plausible(value) {
    return Number.isFinite(value) && value >= MIN_WORDS && value <= MAX_WORDS ? value : null;
}

/**
 * 认数字之前先归一：全角数字（６０００）NFKC 成半角，千分位逗号（6,000）去掉。
 * 不归一时这两种写法认不出，大纲明明写了字数，界面却说「没写目标字数」，写本章也不注入篇幅要求。
 */
function prepNumbers(text) {
    return String(text ?? '').normalize('NFKC').replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1');
}

/** 「字数｜约6000」这一栏：取第一个数字，带不带「字」都行。 */
export function parseWords(text) {
    const match = prepNumbers(text).match(NUMBER_RE);
    return match ? plausible(toNumber(match[1])) : null;
}

/**
 * 旧格式的大纲把字数写在「重场与目标字数」里，和重场描述混在一起。
 * 有「全章 / 本章 / 目标字数 / 合计」这类字样的，取它后面的数；
 * 否则只有一个「N字」时才认 —— 出现好几个又没说哪个是全章（多半是各重场的配额），宁可不认也不瞎猜。
 */
export function wordsFromScene(scene) {
    const text = prepNumbers(scene);
    const keyed = text.match(new RegExp(`(?:目标字数|总字数|全章|本章|合计|共计|总计|共)[^\\d零〇一二三四五六七八九十百千两万]{0,6}(${AR_NUMBER}|${CN_NUMBER})\\s*字`));
    if (keyed) return plausible(toNumber(keyed[1]));
    const all = [...text.matchAll(new RegExp(`(${AR_NUMBER}|${CN_NUMBER})\\s*字`, 'g'))]
        .map(match => plausible(toNumber(match[1])))
        .filter(value => value !== null);
    if (all.length) return all.length === 1 ? all[0] : null;
    // 旧模板那一栏叫「重场与目标字数」，模型常常只填个数：「3000」「冲突戏 约3000」。
    // 末尾单独的数字按字数算；数字后面还有别的字（「3000年前」）就不认。
    const bare = text.trim().match(new RegExp(`(?:^|[\\s，,；;、：:])约?\\s*(${AR_NUMBER}|${CN_NUMBER})$`));
    return bare ? plausible(toNumber(bare[1])) : null;
}

/** 章节卡的目标字数。新卡有 words 字段；之前存的卡只有 scene，现场从里面认。 */
export function cardWords(card) {
    if (!card) return null;
    if (Number.isFinite(card.words) && card.words > 0) return card.words;
    return wordsFromScene(card.scene);
}

const round100 = value => Math.round(value / 100) * 100;

export function wordRange(words) {
    return { low: round100(words * (1 - TOLERANCE)), high: round100(words * (1 + TOLERANCE)) };
}

// 去掉正文前的章号标题行：标题不算正文字数。
// 括号包着的标题（【第1章】）和 volume.js 的 leadingChapter 一致，也不算字数
const HEADING_RE = /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*[【「『《〖\[（(]?\s*(?:第\s*\S{1,8}\s*卷\s*)?第\s*\S{1,8}\s*章/;

/**
 * 正文字数，口径和常见写作软件一致：不算空白，汉字、字母、数字、标点各算一个。
 * Markdown 的强调和标题符号、分隔线不算；第一行是章号标题时不算。
 */
export function countChars(text) {
    const lines = String(text ?? '').split('\n');
    const first = lines.findIndex(line => line.trim());
    if (first >= 0 && lines[first].trim().length <= 40 && HEADING_RE.test(lines[first])) lines.splice(first, 1);
    const body = lines
        .filter(line => !/^\s*(?:[-*_=]\s*){3,}$/.test(line))
        .join('')
        .replace(/[*#>_~`]/g, '')
        .replace(/\s+/g, '');
    return [...body].length;
}

/**
 * 写本章时注入的篇幅要求。
 *
 * 0.9.2 的写法全是刹车（「写到收章点就停」「不要为凑字数添描写」「过场不超过两成」「按重场配额分配」），
 * 模型从写超一半直接变成只写一千来字。更糟的是配额和过场上限叠在一起会自相矛盾：
 * 排纲时重场配额合计常常只有全章一半，再加两成过场上限，等于让模型最多写七成。
 * 所以现在以全章字数为准，配额只当比例参考；先说怎么把重场写足（往长里推），再给上限，两头都有。
 *
 * 往长里推的方向只点对白交锋、人物的反应和念头、局面变化，不点「动作过程」「环境细节」：
 * 这段注入在深度 1，比作者文风世界书的提醒更靠后、权重更高，点了这两样，模型就拿走位、开门下楼、
 * 窗外夜雨把字数撑满，作者在世界书里写的「动作只写有用的」整个被压住（真机上一卷走位动作多了五成）。
 * 只说「不靠它们凑字数」而不禁掉：场面需要的动作和环境照样能写，题材里写景是看点的也不受影响。
 */
export function lengthRule(words) {
    if (!words) return '';
    const { low, high } = wordRange(words);
    return `【篇幅】本章目标约${words}字（${low}～${high}字，不含标题），以全章字数为准；章节卡「重场」里标的字数只是各重场之间的比例参考。重场要写足：用对白交锋、人物的反应和念头、局面一步步的变化把冲突展开，不要一两句话带过；过场简写，不靠走位、环境描写和小动作凑字数。不要只写个梗概就收章，也不要超过${high}字；收章点之后不再往下写。`;
}

/** 写完后的比对。tone 和面板一致：ok / warn。 */
export function lengthCheck(count, words) {
    if (!words) return { ratio: null, over: false, under: false, tone: 'ok', note: '大纲没写目标字数' };
    const ratio = count / words - 1;
    const percent = Math.round(Math.abs(ratio) * 100);
    if (ratio > ALERT) return { ratio, over: true, under: false, tone: 'warn', note: `超出 ${percent}%` };
    if (ratio < -ALERT) return { ratio, over: false, under: true, tone: 'warn', note: `少 ${percent}%` };
    return { ratio, over: false, under: false, tone: 'ok', note: Math.abs(ratio) <= TOLERANCE ? '在范围内' : (ratio > 0 ? `略多 ${percent}%` : `略少 ${percent}%`) };
}

/**
 * 压缩、扩写、按审稿补足时说清「以这里的字数为准」：开了字数校准时，注入的章节卡和【篇幅】里是打过折扣的数
 * （见 length-calibration.js），和这里的真实目标对不上，不说的话模型会往小的那个数压。
 */
export const LENGTH_PRIORITY = '字数以这里为准，章节卡和【篇幅】里写的字数不用管。';

/**
 * 扩写指令。只许在已有情节里加厚，不许加事件：扩写之后还要定稿归档，多出来的情节会写进剧情状态，
 * 和大纲后面的章节对不上。加厚的方向和 lengthRule 一致，不点动作过程和环境：扩写是凑字数最直接的地方，
 * 点了它们，补进来的几乎全是走位和写景。
 */
export function expandPrompt(label, count, words) {
    const { low, high } = wordRange(words);
    return `把上面的${label}扩写到约${words}字（${low}～${high}字，现在约${count}字）。${LENGTH_PRIORITY}只在现有情节里加厚：重场的对白交锋、人物的反应和念头、局面一步步的变化；不靠走位、环境描写和小动作凑字数，不新增情节事件，不改人物知情和道具去向，收章点不变。第一行写章号与章名作为标题，之后只输出扩写后的完整正文。`;
}

/**
 * 压缩指令。删减顺序写明白：不写的话模型常常先砍对白和重场，过场反而留着。
 * 情节、知情、道具去向不许动 —— 压缩之后还要定稿归档，事实变了剧情状态就对不上。
 */
export function compressPrompt(label, count, words) {
    const { low, high } = wordRange(words);
    return `把上面的${label}压缩到约${words}字（${low}～${high}字，现在约${count}字）。${LENGTH_PRIORITY}删减顺序：过场和赶路、重复的环境与动作描写、反复的心理独白、解释性的旁白。必达事件、关键对白、伏笔和收章点都保留，不改情节、人物知情和道具去向。第一行写章号与章名作为标题，之后只输出压缩后的完整正文。`;
}
