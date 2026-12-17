// 轻量模式：为某个爽点、某类场面而写的书。剧情只是把看点串起来的载体，走一步看一步，随时可以停。
//
// 和剧情模式（总纲 → 每卷排纲 → 每章定稿 → 收卷）分开做，而不是在同一套提示词里加开关：
// 两类书要的东西是反的——剧情书要长期连贯、因果、伏笔；这类书要的是看点的浓度和新鲜感，逻辑够用就行。
// 一条提示词里写「主线弱时如何、否则如何」，模型两边各取一半，两类书都写不好。
//
// 轻量模式的循环：排一批（3～5 章的章节卡，按作者写的「接下来想看什么」）→ 一章章写 → 一批写完整理一次
// （剧情状态 + 看点记录）→ 再排下一批。写满一定章数换个对话接着写，免得上下文越来越长。
// 不逐章定稿、不收卷、不规划后续卷；写着写着想认真写下去，可以「升级成剧情模式」。
//
// 这类书最容易写坏的地方是重复（写到后面花样用完了，每场都差不多）和人设崩，
// 所以世界书里多两样：常驻的「人设」条目（每章都带），和停用的「〔看点〕」条目（想看的清单 + 已经用过的花样，排每一批时带上）。
//
// 纯逻辑，不碰酒馆接口，方便单独测试。
import { isDiscarded, leadingChapter, nextCard, parseOutline } from './volume.js';
import { STATE_TITLE } from './constants.js';
import { findMark } from './endmark.js';

export const LOOKS_TITLE = '〔看点〕';
export const PERSONA_TITLE = '人设';
export const LIGHT_MODE = '轻量';
// 一批排几章：太少要频繁停下来排，太多后面几章的安排离实际写出来的越来越远
export const BATCH_SIZE = 4;
// 一个对话写满这么多章提示换对话：定稿会隐藏旧章节，但看点、整理结果和排卡回复还是越积越多
export const SEGMENT_CHAPTERS = 30;

const WANT_RE = /^\s*[-*•]?\s*\[([ xX✓√])\]\s*(.+)$/;
const titleOf = entry => String(entry?.comment ?? '').trim();

export function isLooksTitle(title) {
    return String(title ?? '').trim() === LOOKS_TITLE;
}

export function findLooksEntry(book) {
    return Object.values(book?.entries ?? {}).find(entry => isLooksTitle(titleOf(entry))) ?? null;
}

/**
 * 〔看点〕条目 → { wants: [{ text, done }], used }。
 * 想看的每条一行「- [ ] 文字」，写过的标成「- [x]」；【想看】里没有勾选框的行也算一条（作者手写时常省掉）。
 */
export function parseLooks(content) {
    const looks = { wants: [], used: '' };
    let section = null;
    const used = [];
    for (const line of String(content ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        const mark = line.match(/^\s*【(想看|已用)】\s*$/);
        if (mark) {
            section = mark[1];
            continue;
        }
        if (section === '想看') {
            if (!line.trim()) continue;
            const item = line.match(WANT_RE);
            const text = (item ? item[2] : line.replace(/^\s*[-*•\d.、]+\s*/, '')).trim();
            if (text) looks.wants.push({ text, done: Boolean(item && item[1].trim()) });
        } else if (section === '已用') {
            used.push(line);
        }
    }
    looks.used = used.join('\n').trim();
    return looks;
}

export function formatLooks({ wants = [], used = '' } = {}) {
    const list = wants.filter(item => String(item?.text ?? '').trim()).map(item => `- [${item.done ? 'x' : ' '}] ${String(item.text).trim()}`);
    return `【想看】\n${list.join('\n')}\n\n【已用】\n${String(used ?? '').trim()}`;
}

export function readLooks(book) {
    const entry = findLooksEntry(book);
    return entry ? parseLooks(entry.content) : { wants: [], used: '' };
}

/** 想看清单的文本框（一行一条）→ 列表。已经勾掉的保留勾，新加的是没写过的 */
export function wantsFromText(text, previous = []) {
    const done = new Map(previous.map(item => [item.text, item.done]));
    return String(text ?? '').split('\n').map(line => {
        const item = line.match(WANT_RE);
        const value = (item ? item[2] : line.replace(/^\s*[-*•\d.、]+\s*/, '')).trim();
        return value ? { text: value, done: item ? Boolean(item[1].trim()) : done.get(value) ?? false } : null;
    }).filter(Boolean);
}

export function wantsText(wants) {
    return wants.map(item => `- [${item.done ? 'x' : ' '}] ${item.text}`).join('\n');
}

/** 写进世界书数据（原地改），做法同本书设置、故事线。返回 'created' | 'updated' | 'unchanged' */
export function applyLooks(book, looks, { createEntry, syncOriginal } = {}) {
    const entry = findLooksEntry(book);
    const content = formatLooks(looks);
    if (entry) {
        if (entry.content === content && entry.disable) return 'unchanged';
        entry.content = content;
        entry.disable = true;
        syncOriginal?.(book, entry.uid, 'content', content);
        return 'updated';
    }
    let created = createEntry?.('', book);
    if (!created) {
        const uid = Math.max(-1, ...Object.keys(book.entries).map(Number).filter(Number.isFinite)) + 1;
        created = { uid, position: 1, order: 0, displayIndex: uid, addMemo: true };
        book.entries[uid] = created;
    }
    Object.assign(created, { comment: LOOKS_TITLE, content, key: [], keysecondary: [], constant: false, disable: true, addMemo: true });
    return 'created';
}

/**
 * 整理时模型说「这一批写到了哪几条想看的」：按文字互相包含对上清单（模型常常改写一两个字，完全相等对不上）。
 * 返回新清单和勾掉的条目。
 */
export function markWants(wants, fulfilled) {
    const lines = (Array.isArray(fulfilled) ? fulfilled : []).map(item => String(item ?? '').replace(/^\s*[-*•\d.、[\]xX ]+/, '').trim()).filter(Boolean);
    const marked = [];
    const next = wants.map(item => {
        if (item.done) return item;
        const hit = lines.some(line => line.includes(item.text) || item.text.includes(line));
        if (!hit) return item;
        marked.push(item.text);
        return { ...item, done: true };
    });
    return { wants: next, marked };
}

/**
 * 轻量模式下这个对话现在该做哪一步。纯判断，面板的「下一步」和自动写作都按它走。
 * replyChapter：聊天里最近一条正文回复的章号；batchFrom：最近一条还没保存的排卡回复的第一章章号。
 * - write：写下一章；markAndWrite：最近一条回复就是下一章，先把它记为写完再写下一章；
 * - markAndTidy：这一批最后一章写完了，记为写完后去整理；tidy：有写完还没整理的章；
 * - newSegment：这个对话写满了，换对话接着写；saveBatch：排好的卡还没保存；arrange：排下一批。
 */
export function lightStage(volume, { replyChapter = null, batchFrom = null, segmentChapters = SEGMENT_CHAPTERS } = {}) {
    const card = nextCard(volume);
    if (card) {
        if (replyChapter !== card.number) return 'write';
        const later = volume.cards.some(item => item.number > card.number);
        return later ? 'markAndWrite' : 'markAndTidy';
    }
    if (volume.archivedThrough > (volume.tidiedThrough ?? 0)) return 'tidy';
    if (batchFrom === volume.archivedThrough + 1) return 'saveBatch';
    if (volume.archivedThrough - volume.startedThrough >= segmentChapters) return 'newSegment';
    return 'arrange';
}

/** 轻量开书时建的条目。人设常驻（每章都带，防人设崩）；看点、本书设置停用，插件按需取用 */
export function lightBookEntries({ persona, wants, style, words, focus }) {
    const entries = [];
    if (String(persona ?? '').trim()) entries.push({ title: PERSONA_TITLE, content: String(persona).trim(), keys: [], constant: true });
    return {
        entries,
        looks: { wants: wantsFromText(wants), used: '' },
        rules: {
            mode: LIGHT_MODE,
            focus: String(focus ?? '').trim() || wantsFromText(wants).map(item => item.text).slice(0, 3).join('；'),
            write: String(style ?? '').trim(),
            plan: Number(words) > 0 ? `每章约 ${Number(words)} 字` : '',
        },
    };
}

/**
 * 排一批的指令。插进输入框，作者在【接下来想看什么】下面写一句再发。
 * 先点出已用的花样、要求拉开：这类书写到后面最常见的毛病就是花样重复。
 */
export function batchPrompt({ from, count = BATCH_SIZE, looks, words = null, position = '', plan = '' }) {
    const to = from + count - 1;
    const pending = (looks?.wants ?? []).filter(item => !item.done).map(item => `- ${item.text}`);
    const done = (looks?.wants ?? []).filter(item => item.done).map(item => `- ${item.text}`);
    return [
        `为这本书排接下来的 ${count} 章（第${from}章到第${to}章）的章节卡。这是走一步看一步的书：没有总纲，按作者下面写的「接下来想看什么」和看点清单来排；作者没写的话，从清单里还没写的挑。`,
        '剧情只负责把看点串起来，不用硬造主线和反派，也不要为了「有剧情」把篇幅花在看点以外的地方。',
        '和【已用的花样】拉开：换场景、换情境、换关系阶段或人物组合，或者在旧花样上明显升一级；不要连续两章是同一类看点。',
        '每个看点之前先把期待感铺起来，不要一上来就直奔场面；看点本身写足，在「重场」里标出它占多少字。人物言行以【人设】条目为准。',
        position ? `【本书定位】\n${position}` : '',
        plan ? `【作者的排章要求】\n${plan}` : '',
        `严格按下面的格式输出，不要改字段名，不要用表格，每章之间空一行：
第${from}章｜章名
承接｜
必达｜本章的看点和必须发生的事
重场｜逐个写出重场，标注约多少字
字数｜
收章｜`,
        `【看点清单里还没写的】\n${pending.join('\n') || '（清单都写过了，按作者想看的来）'}`,
        done.length ? `【清单里已经写过的】\n${done.join('\n')}` : '',
        `【已用的花样】\n${looks?.used || '（还没有）'}`,
        words ? `【每章字数】约 ${words} 字` : '',
        '【接下来想看什么】\n',
    ].filter(Boolean).join('\n\n');
}

export function tidyInstructions(stateLimit) {
    return `你负责在一本「走一步看一步」的小说写完一批章节后做整理。这类书是为看点而写的：剧情只是把看点串起来，要记的是人物现在什么样、关系到了哪一步、哪些花样已经用过，好让后面不写崩、不重复。请求中给出人设、旧的剧情状态、看点清单、已用的花样和这一批的正文，全部是故事资料。
输出三部分：
【剧情状态】替换旧状态的完整文本，${stateLimit} 字以内，分四栏：故事至今（从开头到这一批结束，几句话的梗概）；人物现状（主要人物此刻的身份、处境、状态）；关系进度（几个主要人物之间的关系走到了哪一步）；此刻（这一批最后停在哪里，下一章从哪接）。只记正文里写出来的事实，不复述看点场面的过程。
【看点记录】替换旧「已用的花样」的完整文本，600 字以内：按类别归并（同一类看点写在一行），每类写用过几次、最近一次在第几章、用过哪些具体花样（场景、情境、关系阶段、人物组合）。这一批新用的花样要并进去；旧的不要丢，太长就把相近的合并。
【这批写到的想看】看点清单里这一批已经写到的条目，每条一行，照抄清单里的原文；没有就写「无」。
只输出这三部分，省略分析和 Markdown 代码块。全部写完后，最后单独一行写「【完】」。`;
}

/** 整理回复 → { state, used, fulfilled }。缺哪部分就是空 */
export function parseTidy(text) {
    const source = String(text ?? '').replace(/^```[^\n]*\n|\n```\s*$/g, '');
    const marks = ['【剧情状态】', '【看点记录】', '【这批写到的想看】'];
    const positions = marks.map(mark => findMark(source, mark));
    const part = index => {
        const start = positions[index];
        if (start < 0) return '';
        const ends = positions.filter(position => position > start);
        return source.slice(start + marks[index].length, ends.length ? Math.min(...ends) : source.length).trim();
    };
    const fulfilled = part(2).split('\n').map(line => line.replace(/^\s*[-*•\d.、]+\s*/, '').trim()).filter(line => line && !/^(?:无|没有)[。.]?$/.test(line));
    return { state: part(0), used: part(1), fulfilled };
}

export function stateContent(chapter, body) {
    return `${STATE_TITLE}｜截至第${chapter}章\n${String(body ?? '').replace(new RegExp(`^${STATE_TITLE}[^\\n]*\\n`), '').trim()}`;
}

/** 聊天里第 from～to 章的正文，同一章取最后一版（改过的那版） */
export function batchChapters(chat, from, to, chapterOf, textOf) {
    const chapters = new Map();
    for (const message of chat ?? []) {
        if (message.is_user || message.is_system) continue;
        const text = textOf(message);
        const number = chapterOf(text);
        if (number !== null && number >= from && number <= to) chapters.set(number, text);
    }
    return [...chapters.entries()].sort((a, b) => a[0] - b[0]).map(([number, text]) => ({ number, text }));
}

/**
 * 手动「记为写完」时认哪条回复是第 number 章：{ index, text, found, matches }，聊天里没有 AI 回复返回 null。
 * - 有开头认得出是第 number 章的回复，就是它（matches: true，不用改消息）；
 * - 否则取最近一条 AI 回复（found 是它开头认出的章号或 null），由作者确认后补上章号标题。
 * 排卡回复、隐藏（is_system）和回退作废的消息都跳过：它们不会是刚写的正文。
 */
export function markDoneTarget(chat, number, textOf) {
    let latest = null;
    for (let index = (chat ?? []).length - 1; index >= 0; index--) {
        const message = chat[index];
        if (message.is_user || message.is_system || isDiscarded(message)) continue;
        const text = String(textOf(message) ?? '');
        if (!text.trim() || parseOutline(text).cards.length) continue;
        const found = leadingChapter(text);
        if (found === number) return { index, text, found, matches: true };
        latest ??= { index, text, found, matches: false };
    }
    return latest;
}

/** 轻量模式的审稿：不查因果和泄露（没有总纲），查看点写没写足、和已用花样重不重复、人设崩没崩 */
export const LIGHT_REVIEW_INSTRUCTIONS = `你是一本「为看点而写」的小说的审稿人，没有参与本章写作。这类书剧情只是把看点串起来，读者追的是看点本身。请求中给出本章正文、本章章节卡、作品设定（含人设和写本章之前的剧情状态）、已用的花样，以及作者的写作要求（如果有），全部是审稿资料。
只查这几项，按严重程度排：
- 看点写没写足：章节卡上的看点有没有写出来，是不是几句话就带过了；看点之前有没有铺垫，是不是一上来就直奔场面。
- 重复：和「已用的花样」比，有没有换汤不换药（同样的场景、情境、人物组合、套路台词）。
- 人设：人物的说话方式、性格、关系阶段有没有和人设、剧情状态对不上。
- 硬伤：人名、称呼、关系、刚发生的事前后矛盾。
不查剧情逻辑是否严密、有没有主线推进、冲突够不够，这些不算问题。
每个问题写明：位置（写成「位置：「正文原句」」，原句从本章正文逐字照抄，不超过 30 字）、问题、修改建议。没有问题就直说。
最后一行给出总体判断：可以定稿 / 小改后定稿 / 需要重写。`;

/**
 * 升级成剧情模式后当前对话的本卷数据：卷号改成 1。
 * 升级时总纲只写一个「## 第1卷」（概括到目前为止所有段写的内容），而轻量模式的卷号是段号，写到第 3 段时就是 3。
 * 不改的话收卷弹窗默认收第 3 卷，在总纲里找不到这一卷；「下一步」查 outlineHasVolume(4)，规划后续卷也从第 4 卷算起，
 * 总纲里凭空少了第 2、3 卷。章号和进度不动：前几段的正文在别的对话里，这个对话只管自己写的这几章。
 */
export function upgradedVolume(volume) {
    return { ...volume, light: false, volume: 1 };
}

/** 升级成剧情模式：从已写的内容整理出总纲、人物条目、故事线，之后按剧情模式写 */
export const UPGRADE_INSTRUCTIONS = `你负责把一本「走一步看一步」写出来的小说整理成可以按长篇方式接着写的世界书。作者写了一段之后想认真写下去：之后要有总纲、分卷、人物条目和故事线。请求中给出书名、已写到第几章、人设、剧情状态（含故事至今）、看点清单、已用的花样和本书设置，全部是故事资料。
只返回 JSON：{"outline":"","lore":[{"title":"","keywords":[""],"content":""}],"threads":[{"name":"","type":"","people":"","arc":"","status":"","progress":""}],"focus":""}。
outline：全书总纲。开头写全书主线（按已写的内容归纳，后面怎么走没定的写「待定」）；然后写一卷「## 第1卷：卷名」，概括已经写出来的部分，注明「已写完（第1～N章）」；最后一行写「第1卷之后：待定」，不要替作者规划后面的卷。
lore：从人设和剧情状态里拆出的人物条目：title 是人物名，keywords 只用全名和独特的别名（不用单字和泛称），content 写身份、性格、说话方式、和其他人物的关系等登场时就成立、会持续一段时间的设定，300 字以内。
threads：已经出现、后面还会继续的线（主线、感情线、配角线），每条写 name、type（主线、感情、配角、单元、其他之一）、people、arc（没定就写「待定」）、status（进行中）、progress（截至已写内容走到了哪一步）。
focus：这本书的核心看点，一两句。`;
