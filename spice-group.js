// 原作加料 · 一组按顺序推进的改动（暗线）：原文基本不动，在几处空档里插入一串有先后进展的戏。纯逻辑，弹窗在 spice-dialog.js。
//
// 为什么位置不让模型读全书去挑：五百万字读一遍要几十上百次请求，而暗线要的只是「这几个人在哪些地方碰得上面」。
// 这件事本地按名字就能找全（同一段里出现两个人以上），模型只需要从这张清单里挑几处、说清每处推进到哪一步。
// 挑出来的位置就是清单上那一处原文的后面，存原文偏移，和作者自己点位置走同一条路（atRequest / proseResult，模型只写正文）。
//
// 组里的几处按书里的先后写，后一处要知道前一处写了什么，所以：
// - 每处写之前带上设定、整张阶段表、前面几处的记录（groupBlock）；
// - 前一处没写成（或者作者没勾），后面的先挂着（groupGate），不然后一处是接着一场不存在的戏写的；
// - 前一处重写过，后面已经写好的标出来（groupStale），让作者决定要不要跟着重写。
import { END_RULE, takeEnd } from './endmark.js';
import { paraAt, paraText, percentAt } from './spice-pick.js';
import { sectionAt } from './spice.js';

/* ---- 这几个人在哪些地方碰得上面 ---- */

// 两处同段出现隔得不到这么远，算同一场戏：两人说话常常隔着几段旁白，每段都列一处，清单会长几倍
export const MEET_GAP = 1500;
// 发给模型的清单最多这么多处。再多一次请求装不下，挑起来也看不过来；多了就均匀取
export const MEET_MAX = 150;
// 同段的最后一段后面，紧挨着（中间空白不超过这么多字）的段落提到其中一个人，也算这场戏
const TAIL_GAP = 300;
const SNIPPET_CHARS = 80;
export const DEFAULT_STEPS = 5;

/**
 * 几个人同时出现的地方。一段里出现了其中至少两个（只写了一个名字就是这个人出现的地方）算一次，
 * 同一章里隔得近的几段并成一处。返回 [{ first, last, start, end, paras, section, snippet }]，按书里的先后。
 * first / last 是段号，start / end 是原文偏移（从第一段开头到最后一段结尾）；paras 是几个人同段的段数。
 * last 是新内容接在后面的那一段。
 */
export function meetings(text, index, sections, names, { gap = MEET_GAP } = {}) {
    const list = [...new Set((names ?? []).filter(Boolean))];
    if (!list.length || !index?.count) return [];
    const need = Math.min(2, list.length);
    // 每段出现了哪几个名字。用 indexOf 在全文上找，再换算成段号：比逐段 includes 快得多（几百万字十几万段）
    const seen = new Map();
    list.forEach((name, n) => {
        for (let pos = text.indexOf(name); pos >= 0; pos = text.indexOf(name, pos + name.length)) {
            const para = paraAt(index, pos);
            if (pos >= index.ends[para]) continue;
            const bits = seen.get(para) ?? 0;
            seen.set(para, bits | (1 << Math.min(n, 30)));
        }
    });
    const count = bits => {
        let total = 0;
        for (let rest = bits; rest; rest &= rest - 1) total++;
        return total;
    };
    const paras = [...seen.entries()].filter(([, bits]) => count(bits) >= need).map(([para]) => para).sort((a, b) => a - b);
    const scenes = [];
    // 不跨章并：上一章结尾和下一章开头隔得再近也是两场戏，并起来新内容会接在下一章里，读着像上一章的事
    const chapter = para => sectionAt(sections, index.starts[para])?.start ?? 0;
    for (const para of paras) {
        const previous = scenes.at(-1);
        if (previous && index.starts[para] - index.ends[previous.last] <= gap && chapter(para) === chapter(previous.last)) {
            previous.last = para;
            previous.end = index.ends[para];
            previous.paras++;
            continue;
        }
        scenes.push({ first: para, last: para, start: index.starts[para], end: index.ends[para], paras: 1 });
    }
    // 两人同段的最后一段后面，常常还有一两段只点了一个人的名字（「林风说去镇上了。」），那还是这场戏：
    // 接在同段的最后一段后面写，会把一问一答从中间切开。紧挨着的、提到其中任何一个人的段落并进来
    scenes.forEach((scene, i) => {
        const stop = scenes[i + 1]?.first ?? index.count;
        for (let next = scene.last + 1; next < stop && seen.has(next) && index.starts[next] - index.ends[scene.last] <= TAIL_GAP
            && chapter(next) === chapter(scene.last); next++) {
            scene.last = next;
            scene.end = index.ends[next];
        }
    });
    for (const scene of scenes) {
        scene.section = sectionAt(sections, scene.start)?.title ?? '';
        scene.snippet = snippetOf(text, index, scene.first, list);
    }
    return scenes;
}

/** 一处的摘句：第一段里从第一个名字前一点开始，取 80 字左右。 */
function snippetOf(text, index, para, names) {
    const body = paraText(text, index, para);
    const first = Math.min(...names.map(name => body.indexOf(name)).filter(at => at >= 0));
    const from = Number.isFinite(first) ? Math.max(0, first - 20) : 0;
    const piece = body.slice(from, from + SNIPPET_CHARS);
    return `${from > 0 ? '…' : ''}${piece}${from + SNIPPET_CHARS < body.length ? '…' : ''}`;
}

/** 清单太长时均匀取 max 处（头尾都留着）。返回原清单里的下标。 */
export function sampleMeetings(count, max = MEET_MAX) {
    if (count <= max) return Array.from({ length: count }, (_, i) => i);
    const picked = new Set();
    for (let i = 0; i < max; i++) picked.add(Math.round((i * (count - 1)) / (max - 1)));
    return [...picked].sort((a, b) => a - b);
}

/* ---- 让模型排一张阶段表 ---- */

export const PLAN_INSTRUCTIONS = `你在帮作者给一部已经写完的小说加一条「暗线」：原文一字不改，只在几处空档里插入新的戏，这几场戏按顺序推进一件原文里没写的事。
请求里给出作者想加的暗线、涉及的人物，以及这几个人在原文里同时出现的地方（每处一行：编号｜章名｜全书百分比｜原文摘句）。新的戏会接在你挑中的那一处原文后面。
你要做两件事：
1. 把作者的想法整理成一份设定：这条暗线是什么；从什么状态开始，最后走到哪里；按原文的情况谁知道、谁不知道；哪些事不能碰。
2. 从清单里挑出要插戏的几处（写编号），每处一句话说清这一场推进到哪一步（从什么状态到什么状态）。
挑的原则：
- 按书里的先后一步步推进，不跳步，也不要在头几处就把事情写完。
- 原文其余部分一字不改，所以暗线到结尾都不能公开：原文里的其他人不能知道，原文后面写到的人物关系和事件不能被推翻。最后一步也要停在原文接得住的地方。
- 挑摘句里这几个人有机会单独相处、或者事后能私下碰面的地方；正在打斗、众人围观的不挑。
- 处与处之间隔开一些，不要挤在同一章里。
输出格式（标记单独一行，原样照抄）：
〓设定〓
<几句话的设定>
〓阶段〓
<编号>｜<这一场推进到哪一步>
<编号>｜<这一场推进到哪一步>
${END_RULE}`;
export const PLAN_FORMAT = '按系统说明，先写〓设定〓和设定，再写〓阶段〓，每处一行「编号｜这一场推进到哪一步」，最后写【完】。';
export const PLAN_LEAD = '以下是任务资料：作者想加的暗线，和这几个人在原文里同时出现的地方。按系统说明整理设定、排出阶段：';
export const PLAN_REMINDER = `【任务提醒】不要续写小说，不要扮演角色，不要输出思考过程。只按系统说明的格式输出：${PLAN_FORMAT}`;
export const PLAN_MARKERS = ['〓设定〓', '〓阶段〓'];

/** 排阶段表的请求。picked 是 sampleMeetings 给的下标，清单按它从 1 编号。 */
export function planRequest({ title, text, want, names, scenes, picked, steps = DEFAULT_STEPS }) {
    const rows = picked.map((at, i) => {
        const scene = scenes[at];
        return `${i + 1}｜${scene.section}｜全书 ${percentAt(text.length, scene.start)}%｜${scene.snippet}`;
    });
    return [
        `《${title}》`,
        `【作者想加的暗线】\n${String(want ?? '').trim()}`,
        names?.length ? `【涉及的人物】${names.join('、')}` : '',
        `【大约分几步】${steps} 处左右（按情节需要可以多一两处、少一两处）`,
        `【这几个人同时出现的地方】按书里的先后${picked.length < scenes.length ? `；一共 ${scenes.length} 处，这里均匀列出其中 ${picked.length} 处` : `，共 ${scenes.length} 处`}\n${rows.join('\n')}`,
    ].filter(Boolean).join('\n\n');
}

const PLAN_MARK_RE = /(?:^|\n)[ \t　#*>]*〓\s*(设定|阶段)\s*〓[ \t*]*/g;
const STEP_RE = /^[\s#*>-]*(?:第\s*)?(\d+)\s*处?[\s*]*[｜|:：.、)）]\s*(.+?)\s*$/;

/**
 * 拆阶段表：{ setting, steps: [{ n, step }]（n 是清单上的编号，按编号排）, complete, missing }。
 * 编号超出清单的不认；同一个编号写了两行的按第一行。没写〓阶段〓标记时退回在整段回复里找「编号｜…」的行。
 */
export function parsePlan(raw, count) {
    const { text, complete } = takeEnd(raw);
    const marks = [...text.matchAll(PLAN_MARK_RE)];
    const part = name => {
        const mark = marks.find(item => item[1] === name);
        if (!mark) return null;
        const next = marks.find(item => item.index > mark.index);
        return text.slice(mark.index + mark[0].length, next?.index ?? text.length).trim();
    };
    const setting = part('设定') ?? '';
    const body = part('阶段') ?? text;
    const steps = [];
    const used = new Set();
    for (const line of body.split('\n')) {
        const match = line.match(STEP_RE);
        if (!match) continue;
        const n = Number(match[1]);
        const step = match[2].replace(/^[*_]+|[*_]+$/g, '').trim();
        if (n < 1 || n > count || used.has(n) || !step) continue;
        used.add(n);
        steps.push({ n, step });
    }
    steps.sort((a, b) => a.n - b.n);
    return { setting, steps, complete, missing: !steps.length };
}

/* ---- 组里的一处 ---- */

/**
 * 组里的一处加进队列的条目：接在这一处最后一段的后面写。
 * id 是「组 id - 段落起点」，不用 p<start>：作者自己在同一段上点的那一处、组里的这一处可以同时存在，互不覆盖。
 */
export function groupSpot({ text, index, sections, scene, step, group, target }) {
    const start = index.starts[scene.last];
    return {
        id: `${group}-${start}`, pos: start, at: { start, end: index.ends[scene.last] }, replace: false,
        sectionTitle: sectionAt(sections, start)?.title ?? '', snippet: paraText(text, index, scene.last).slice(0, 40),
        want: '', target, status: 'pending', note: '', result: null,
        group, step: String(step ?? '').trim(),
    };
}

/** 一组里的各处，按书里的先后。 */
export function groupMembers(spots, group) {
    return spots.filter(spot => spot.group === group).sort((a, b) => a.pos - b.pos);
}

// 写成了、而且勾着：后面几处是接着它写的。没勾等于作者不要这一场，后面的就没了着落
const usable = spot => Boolean(spot.result?.patches?.[0]?.edit && spot.result.patches[0].on);

/** 这一处前面有没有还没写成（或没勾）的。有就返回 { order（组里第几处，从 1 起）, spot }，没有返回 null。 */
export function groupGate(spots, spot) {
    const members = groupMembers(spots, spot.group);
    const at = members.indexOf(spot);
    for (let i = 0; i < at; i++) {
        if (!usable(members[i])) return { order: i + 1, spot: members[i] };
    }
    return null;
}

/** 这一处写好之后，前面又重写过（或换过版本）的几处，组里的序号。这一处还没写返回空数组。 */
export function groupStale(spots, spot) {
    const written = spot.result?.at;
    if (!written || !spot.result.patches?.[0]?.edit) return [];
    const members = groupMembers(spots, spot.group);
    const at = members.indexOf(spot);
    return members.slice(0, at).flatMap((other, i) => (other.result?.at > written ? [i + 1] : []));
}

// 前面几处写了什么：有记录用记录，没有记录（模型没写）退回正文开头
const RECORD_FALLBACK = 200;

/**
 * 写组里一处时多带的资料：设定、整张阶段表（标出这一处）、前面几处写了什么、这一处推进到哪一步。
 * percentOf：位置 → 全书百分比（要全书字数，由调用方给）。
 */
export function groupBlock({ group, spots, spot, percentOf }) {
    const members = groupMembers(spots, spot.group);
    const at = members.indexOf(spot);
    const table = members.map((member, i) => {
        const mark = i === at ? '  ← 这一处' : i < at ? '（已写）' : '';
        return `第 ${i + 1} 处（${member.sectionTitle} · 全书 ${percentOf(member.pos)}%）：${member.step || '（没写）'}${mark}`;
    });
    const records = members.slice(0, at).filter(usable).map(member => {
        const index = members.indexOf(member) + 1;
        const log = String(member.result.log ?? '').trim();
        const content = String(member.result.patches[0].content ?? '').replace(/\s+/g, ' ').trim();
        return `第 ${index} 处：${log || `${content.slice(0, RECORD_FALLBACK)}${content.length > RECORD_FALLBACK ? '……' : ''}`}`;
    });
    return [
        `【这条暗线的设定】（作者定的，算数）\n${String(group?.setting || group?.want || '').trim()}`,
        `【阶段表】这条暗线一共 ${members.length} 处，按书里的先后\n${table.join('\n')}`,
        records.length ? `【这条暗线前面几处已经写了什么】\n${records.join('\n')}` : '',
        `【这一处推进到哪一步】\n${spot.step || '（阶段表里这一处没写：按设定，比前一处往前推进一步。）'}\n这一处只写到这一步：阶段表里后面几处的事不要提前写。原文其余部分不改，所以这条暗线不能被原文里的其他人发现，也不能推翻原文后面写到的事；这场戏结束时，人物要回到【位置之后的原文】第一段的状态，原文能原样接下去。`,
    ].filter(Boolean).join('\n\n');
}
