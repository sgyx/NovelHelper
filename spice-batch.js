// 原作加料 · 成批：把扫描出来的一类场面一处处补上。纯逻辑，不碰酒馆接口和页面，方便单独测试。弹窗在 spice-dialog.js。
//
// 为什么扫描命中的也由本地定位置：以前扫描出来的地方把整章发给模型，让它输出「在哪句话之后插入」，
// 靠模型逐字抄一句原文来定位，抄错一个字这一处就作废；几十处一起跑时总有几处这样丢掉。
// 扫描本来就知道场面词和一笔带过的那句话在哪，位置直接按它算（存原文偏移），模型只写正文，
// 和作者自己点位置走的是同一条路（spice-pick.js 的 atRequest / proseResult）。算出来的位置在候选列表里写明，
// 不对的可以「到正文里点」自己定。
//
// 成批跑和一处处点的区别在于没人盯着：一处被拦、一处写得太短不能让后面几十处都停下，
// 而密钥失效、余额用完这类再跑也没用的要立刻停。这些规则放在这里（failureKind / resultTrouble），有单测。
import { classifyError, quotaDelay } from './autopilot-logic.js';
import { isBlockedError, isGenericError } from './chunking.js';
import { DEFAULT_TARGET, paraAt, percentAt, posAtPercent } from './spice-pick.js';
import { SKIP_RANGE, sectionAt } from './spice.js';

/* ---- 扫描命中的位置 ---- */

const STOP_RE = /[。！？!?…]/;
// 句末标点后面跟着的引号、括号算在这一句里
const CLOSE_RE = /[”’」』）)"']/;
const SPACE_RE = /\s/;

/**
 * pos 所在的那句话在原文里的范围（不出它所在的段）。
 * start 跳过了句首的空白（段首缩进留在原文里）；rawStart 是上一句结束的地方。
 * first / last：这句是不是它那一段的第一句 / 最后一句。
 */
export function sentenceAt(text, index, pos) {
    const para = paraAt(index, pos);
    const paraStart = index.starts[para];
    const paraEnd = index.ends[para];
    let rawStart = paraStart;
    let end = paraEnd;
    for (let i = paraStart; i < paraEnd; i++) {
        if (!STOP_RE.test(text[i])) continue;
        let stop = i + 1;
        while (stop < paraEnd && (STOP_RE.test(text[stop]) || CLOSE_RE.test(text[stop]))) stop++;
        if (pos < stop) {
            end = stop;
            break;
        }
        rawStart = stop;
        i = stop - 1;
    }
    let start = rawStart;
    while (start < end && SPACE_RE.test(text[start])) start++;
    return { start, end, rawStart, para, first: !text.slice(paraStart, rawStart).trim(), last: !text.slice(end, paraEnd).trim() };
}

// 「到了第二天」这类说法：前一晚的事在它前面就结束了，要加的内容放在它所在那句话之前。
// 只用来定位置，和跳过词那一栏无关（那一栏作者可以改，这里要的是「时间跳走了」这个意思）
const JUMP_RE = /翌日|次日|第二[天日]|隔[天日]|[次翌]晨|天[亮明]|清晨|一早|醒来|日上三竿/;

/**
 * 扫描出来的一处落在原文哪里。返回一条和 pickedSpot 同样结构的条目（id 也是 p<start>），多了：
 * - scan：{ words, skip, kind, where }，这一处是怎么找到的；
 * - elided：要换掉的那句里一笔带过的说法（只有 where === 'replace' 时有）。
 * 三种放法（where）：
 * - replace：有一笔带过的说法（一夜无话、一番……之后），把它所在的那句话换掉。只换这一句，不换整段：
 *   同一段里常常还有别的事（「拜堂成亲，送入洞房」），整段换掉就得让模型把它们重写一遍；
 * - before：后面有「翌日」「第二天」这类，接在它所在那句话的前一句后面。那句话里要是还带着场面词
 *   （「两人入了洞房，第二天才起身」），它自己就是一笔带过的那句，按 replace 处理；
 * - after：都没有，接在最后一个命中的词所在的那一段后面。
 */
export function scanSpot({ text, index, sections, candidate, target = DEFAULT_TARGET }) {
    const limit = Math.min(candidate.section?.end ?? text.length, candidate.lastPos + SKIP_RANGE);
    const strong = (candidate.skipHits ?? []).find(hit => hit.strong);
    let at = null;
    let where = 'after';
    let elided = '';
    if (strong) {
        const sentence = sentenceAt(text, index, strong.pos);
        at = { start: sentence.start, end: sentence.end };
        where = 'replace';
        elided = text.slice(strong.pos, strong.pos + strong.length);
    } else {
        const jump = JUMP_RE.exec(text.slice(candidate.pos, limit));
        if (jump) {
            const sentence = sentenceAt(text, index, candidate.pos + jump.index);
            const hits = candidate.hits?.length ? candidate.hits : [candidate.pos];
            if (hits.some(hit => hit >= sentence.rawStart && hit < sentence.end)) {
                at = { start: sentence.start, end: sentence.end };
                where = 'replace';
                [elided] = jump;
            } else if (!sentence.first) {
                const previous = sentenceAt(text, index, sentence.rawStart - 1);
                at = { start: previous.start, end: previous.end };
                where = 'before';
            } else if (sentence.para > 0) {
                at = { start: index.starts[sentence.para - 1], end: index.ends[sentence.para - 1] };
                where = 'before';
            }
        }
    }
    if (!at) {
        const last = Math.max(candidate.lastPos, ...(candidate.skipHits ?? []).map(hit => hit.pos));
        const para = paraAt(index, Math.min(last, text.length - 1));
        at = { start: index.starts[para], end: index.ends[para] };
    }
    const spot = {
        id: `p${at.start}`, pos: at.start, at, replace: where === 'replace',
        sectionTitle: sectionAt(sections, at.start)?.title ?? '',
        snippet: text.slice(at.start, at.end).replace(/\s+/g, ' ').trim().slice(0, 40),
        want: '', target, status: 'pending', note: '', result: null,
        scan: { words: candidate.words ?? [], skip: candidate.skip ?? [], kind: candidate.kind ?? 'plain', where },
    };
    if (elided) spot.elided = elided;
    return spot;
}

/* ---- 让模型先筛一遍 ---- */

export const TRIAGE_BEFORE = 600;
export const TRIAGE_AFTER = 400;
// 一个候选的片段最多这么长：场面词连着出现一千多字的那种，只取开头这一截
const TRIAGE_SPAN = 2000;
// 一批发多少字、最多几个。按字数算不按个数：片段长短差得多
export const TRIAGE_BUDGET = 10000;
export const TRIAGE_MAX = 10;

/** 筛选时给模型看的那一截原文：命中处之前 600 字、最后一个命中之后 400 字，不出这一章。 */
export function triageRange(text, candidate) {
    const sectionStart = candidate.section?.start ?? 0;
    const sectionEnd = candidate.section?.end ?? text.length;
    const last = Math.max(candidate.lastPos ?? candidate.pos, ...(candidate.skipHits ?? []).map(hit => hit.pos));
    const start = Math.max(sectionStart, candidate.pos - TRIAGE_BEFORE);
    return [start, Math.min(sectionEnd, last + TRIAGE_AFTER, start + TRIAGE_SPAN)];
}

/** 把候选分成几批，每批不超过 budget 字、max 个。 */
export function triageBatches(text, candidates, { budget = TRIAGE_BUDGET, max = TRIAGE_MAX } = {}) {
    const batches = [];
    let current = [];
    let used = 0;
    for (const candidate of candidates) {
        const [start, end] = triageRange(text, candidate);
        const size = end - start;
        if (current.length && (used + size > budget || current.length >= max)) {
            batches.push(current);
            current = [];
            used = 0;
        }
        current.push(candidate);
        used += size;
    }
    if (current.length) batches.push(current);
    return batches;
}

export const TRIAGE_INSTRUCTIONS = `你在帮作者筛选一部小说里「一笔带过」的地方：原文提到某场戏要发生、或者刚刚发生，却没有把过程写出来（一句「一夜无话」、一句「一番苦战之后」就跳过去了）。作者打算把这些地方补写出来。
下面给你若干个原文片段，都是按词在本地找到的，其中不少只是碰巧出现了这个词。逐个判断：
- 是：这里确实有一场戏被略过了，而且是【作者想补的】那一类；
- 否：只是提到这个词（回忆、比喻、别人嘴里的话、成语、景物），或者这场戏原文已经展开写过了，或者不是作者想补的那一类；
- 拿不准：片段太短看不出来。
每个片段输出一行，格式是「编号｜是 / 否 / 拿不准｜这场戏里的人物」，人物用顿号分开，写原文里的名字；判「否」的人物写「无」。
不要解释，不要输出别的内容，每个编号都要有一行。`;
export const TRIAGE_FORMAT = '每个片段一行：编号｜是 / 否 / 拿不准｜人物。例：3｜是｜林风、苏晴';
export const TRIAGE_LEAD = '以下是任务资料：作者想补的内容，和若干个原文片段。按系统说明逐个判断：';
export const TRIAGE_REMINDER = `【任务提醒】不要续写小说，不要扮演角色，不要输出思考过程。只按这个格式输出，每个编号一行：${TRIAGE_FORMAT}`;

/** 一批候选的筛选请求。片段从 1 开始编号，顺序就是 batch 的顺序。 */
export function triageRequest({ title, text, want, batch }) {
    const blocks = batch.map((candidate, i) => {
        const [start, end] = triageRange(text, candidate);
        const found = [
            candidate.words?.length ? `提到「${candidate.words.join('、')}」` : '',
            candidate.skip?.length ? `后面有「${candidate.skip.join('、')}」` : '',
        ].filter(Boolean).join('，');
        return `＝${i + 1}＝（${candidate.section?.title ?? ''}${found ? `；${found}` : ''}）\n${text.slice(start, end).trim()}`;
    });
    return [
        `《${title}》`,
        `【作者想补的】\n${String(want ?? '').trim() || '（没写：原文略过去、没有展开写的场面都算。）'}`,
        `【片段】共 ${batch.length} 个\n\n${blocks.join('\n\n')}`,
    ].join('\n\n');
}

const VERDICTS = { 是: 'yes', 否: 'no', 拿不准: 'unsure', 不确定: 'unsure' };
const NO_NAME_RE = /^(?:无|没有|不明|未知|不详|暂无)$/;

/**
 * 拆筛选结果。返回 { verdicts: [{ verdict: 'yes'|'no'|'unsure', names: [...] } | null, ...]（下标 = 编号 - 1）, missing: [下标...] }。
 * 编号超出范围的行不认；同一个编号写了两行的按第一行。
 */
export function parseTriage(raw, count) {
    const verdicts = Array.from({ length: count }, () => null);
    for (const line of String(raw ?? '').split('\n')) {
        const match = line.match(/^[\s＝=#*>-]*(\d+)[\s＝=*]*[｜|:：.、)）\s]\s*(是|否|拿不准|不确定)\s*(?:[｜|:：，,\s]\s*(.*))?$/);
        if (!match) continue;
        const at = Number(match[1]) - 1;
        if (at < 0 || at >= count || verdicts[at]) continue;
        const names = String(match[3] ?? '').split(/[、，,;；\s/｜|]+/).map(name => name.replace(/[。.（）()「」“”]/g, '').trim())
            .filter(name => name && name.length <= 8 && !NO_NAME_RE.test(name)).slice(0, 6);
        verdicts[at] = { verdict: VERDICTS[match[2]], names: VERDICTS[match[2]] === 'no' ? [] : names };
    }
    return { verdicts, missing: verdicts.flatMap((item, i) => (item ? [] : [i])) };
}

/* ---- 成批跑的规则 ---- */

// 连着这么多处没写成就停：多半是模型或预设的问题（被拦、不按格式写），接着跑只会一处处白白失败
export const STOP_AFTER = 3;
// 同一处连着限流这么多次就停：每次都按报错里的时间等过了还不行，多半是额度用完了
export const QUOTA_STRIKES = 3;

/**
 * 一次请求失败该怎么办。toasts 是这次请求期间酒馆弹出的报错提示：走自定义地址、中转站时抛出来的错误
 * 常常只有「Bad Request」，真正的原因只在提示里。
 * - blocked：被模型按内容拦下。这一处跳过，接着写下一处（换一处未必也被拦）；
 * - fatal：密钥、余额、模型名、请求太长这类，换哪一处都一样，立刻停；
 * - quota：限流，等 wait 秒再试这一处；
 * - other：别的（网络抖动、接口只回了一句没头没尾的错）。这一处跳过，接着写下一处。
 * 被拦要排在 fatal 前面判：classifyError 把「提示词被拦截」也归在 fatal（自动写本卷里重发没用），这里要的是跳过。
 */
export function failureKind(message, toasts = []) {
    const text = String(message ?? '') || '生成失败';
    const full = [text, ...toasts].join('\n');
    if (isBlockedError(full)) return { kind: 'blocked', note: `被模型按内容拦下了：换一个模型，或换个预设再试（${full.replace(/\s+/g, ' ').slice(0, 80)}）` };
    if (isGenericError(text)) return { kind: 'other', note: `接口只回了「${text.split('：').pop()}」，没说原因：常见是内容被拦，也可能是请求太长。换个模型或预设，再单独重试这一处` };
    const type = classifyError(full);
    if (type.kind === 'fatal') return { kind: 'fatal', note: `${type.label}。${type.advice}` };
    if (type.kind === 'quota') return { kind: 'quota', note: '接口限流', wait: quotaDelay(full) };
    return { kind: 'other', note: text };
}

/**
 * 请求成功了，但写出来的用不了或者存疑：
 * - missing：回复里拆不出正文（没有标记、是空的）；
 * - refusal：很短，读着像拒绝；
 * - short：比要的字数少得多。
 * 没问题返回空字符串。查后文「不用改」、长度差太多（length）不算在这里：那两种重写一遍也不会变好。
 */
export function resultTrouble(result) {
    const patch = result?.patches?.[0];
    if (!patch) return 'missing';
    if (patch.same) return '';
    if (!patch.edit) return 'missing';
    return patch.doubt === 'refusal' || patch.doubt === 'short' ? patch.doubt : '';
}

/** 自动重写那一次附在请求最后的话：说清上一次为什么没法用。 */
export function retryNudge(trouble) {
    if (trouble === 'missing') return '【格式提醒】上一次的回复里没有〓正文〓这个标记，分不出哪部分是正文，没法采用。这一次第一行就写〓正文〓，下面直接写正文。';
    if (trouble === 'refusal' || trouble === 'short') return '【提醒】上一次写出来的太短、或者没有写出正文，没法采用。这一次按上面的要求和篇幅，把正文完整写出来。';
    return '';
}

/** 没写成、而且换一处多半也一样的（计入「连着几处没写成就停」）。写短了不算：那一处照样有内容，只是没勾。 */
export const countsAsFailure = trouble => trouble === 'missing' || trouble === 'refusal';

/** 两次里留哪一次：第二次能用就用第二次；第二次连正文都没有而第一次有，留第一次。 */
export function betterResult(first, second) {
    return !second?.patches?.[0]?.edit && first?.patches?.[0]?.edit ? first : second;
}

/* ---- 导出 ---- */

export const MARK_OPEN = '〔加料〕';
export const MARK_CLOSE = '〔加料完〕';

/**
 * 给新写的内容加上可见标记：开头「〔加料〕」、结尾「〔加料完〕」，都贴着正文写在同一段里，不另起一段
 * （另起一段就要管缩进和段间空行，各本书排法不一样）。删掉的地方没有新内容，不加。
 * 在阅读器里搜「〔加料〕」就能一处处跳着看。
 */
export function markEdits(edits) {
    return edits.map(edit => {
        if (!edit.insert.trim()) return edit;
        const lead = edit.insert.match(/^\s*/)[0];
        const tail = edit.insert.match(/\s*$/)[0];
        return { ...edit, insert: `${lead}${MARK_OPEN}${edit.insert.slice(lead.length, edit.insert.length - tail.length)}${MARK_CLOSE}${tail}` };
    });
}

/**
 * 原书读到百分之几，在加料版里是百分之几。加料版导进阅读器是一本新书，进度不会跟过来，照这个数跳过去接着读。
 * 和 applyEdits 一样，重叠的改动只算先出现的那处。正好插在读到的位置上的不算在前面：那是还没读的新内容。
 */
export function mapPercent(total, edits, percent) {
    const pos = posAtPercent(total, percent);
    let reach = 0;
    let before = 0;
    let grown = 0;
    for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
        if (edit.start < reach) continue;
        reach = Math.max(reach, edit.end);
        const delta = edit.insert.length - (edit.end - edit.start);
        grown += delta;
        if (edit.end < pos || (edit.end === pos && edit.end > edit.start)) before += delta;
    }
    return percentAt(total + grown, pos + before);
}
