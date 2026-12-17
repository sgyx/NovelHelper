// 「正文结尾附带剧情状态」：写正文的同一条回复里，正文后面附一段【定稿资料】（剧情状态、本章摘要、变化依据），
// 定稿时直接从回复里拆出来，剧情状态不用再单独发一次请求。纯逻辑，不碰酒馆接口，方便单独测试。
//
// 为什么做成附在正文后面而不是另发请求：写正文时模型手里本来就有旧剧情状态（常驻条目）和刚写完的正文，
// 顺手更新最省事；单独请求还要把整章正文和旧状态再发一遍，多一次调用。
// 代价是写作模型要多做一件事，所以默认关，提示词里反复强调「先把正文写完、这段不影响正文」。
export const TAIL_MARK = '【定稿资料】';

// 标记要在行首（前面只允许 Markdown 粗体、标题、引用、分隔线这类符号），同一行后面可以跟别的
// （「【定稿资料】：」「【定稿资料】（归档用）」、和【剧情状态】挤在一行都有人写）。取最后一处：
// 正文句子中间引用到这几个字不会被误切。
const TAIL_RE = /(^|\n)[ \t#*>\-—=_~·]*【定稿资料】[ \t*：:]*/g;
// 模型漏写了【定稿资料】、直接接着写【剧情状态】……【本章摘要】的，也认：这两个标记都在行首、一前一后出现，
// 小说正文里几乎不可能有。
const STATE_LINE_RE = /(^|\n)[ \t#*>\-—=_~·]*【剧情状态】/g;

/** 拆成正文和定稿资料。没有标记时 tail 为 null，正文原样返回。 */
export function splitTail(text) {
    const raw = String(text ?? '');
    let at = -1;
    let end = -1;
    for (const match of raw.matchAll(TAIL_RE)) {
        at = match.index + match[1].length;
        end = match.index + match[0].length;
    }
    if (at < 0) {
        for (const match of raw.matchAll(STATE_LINE_RE)) {
            const start = match.index + match[1].length;
            if (/(^|\n)[ \t#*>]*【本章摘要】/.test(raw.slice(start))) {
                at = start;
                end = start;
            }
        }
    }
    if (at < 0) return { body: raw, tail: null };
    // 正文末尾常留着模型加的分隔线（---、***）；资料里标记两边的 **、### 会混进剧情状态，统一去掉
    const body = raw.slice(0, at).trimEnd().replace(/(?:\n[ \t]*[-—=_*~·]{3,}[ \t]*)+$/, '').trimEnd();
    const tail = raw.slice(end).trim()
        .replace(/^[ \t#*>]*(【(?:剧情状态|本章摘要|变化依据|完)】)[ \t*：:]*/gm, '$1');
    return { body, tail };
}

export function stripTail(text) {
    return splitTail(text).body;
}

/**
 * 注入到【本卷大纲·写作进度】末尾的规则（开关打开且有当前章节卡时）。
 * 放在注入里而不是输入框：重新生成（滑动换一版）、按审稿意见修改、压缩扩写都会带上，不用每条指令各写一遍；
 * 输入框里的指令只加一句「正文写完后按【定稿资料】的要求附上」。
 *
 * 剧情状态的规则是定稿任务（world-state.js 的 archiveInstructions）的精简版：这段离生成点很近，
 * 写太长会分走写正文的注意力，只留决定剧情状态质量的几条。
 */
export function tailRule(limit) {
    return `${TAIL_MARK}（作者开启了「正文结尾附带剧情状态」）
凡是给出本章完整正文的回复（以章号标题开头，包括修改、压缩、扩写后的版本），正文之后附一段定稿资料，供插件归档：
- 它不是正文，不计入字数。先当它不存在，按章节卡、篇幅和收章点把正文完整写完，写到收章点就停；正文的写法、篇幅、节奏都不要因为它改变。
- 正文写完后另起一行写「${TAIL_MARK}」，用平实的记录口吻依次写：
【剧情状态】以世界书里的「当前剧情状态」为旧状态（还没有就从本章写起），按本章正文更新，给出能整段替换它的完整文本：只写此刻的处境——接续点、时间、主要人物此刻在哪做什么、伤势和身体状况、谁知道什么、道具去向、伏笔与未解决事项。简短条目，约${limit}字以内；本章没出场的人物保留旧记录；人物的身份、实力、关系这类长期设定不写。
【本章摘要】100 字左右：本章发生了什么、留下什么悬念。
【变化依据】每处变化一行「变化｜正文原句」，原句逐字照抄，不超过 40 字。
- 最后单独一行写「【完】」。`;
}

// 输入框里的正文类指令都以「第一行写章号与章名作为标题，之后只输出……正文。」收尾（写本章、按审稿意见修改、压缩、扩写）
const OUTPUT_ONLY_RE = /之后只输出([^。]*?正文)。/;

/** 开关打开时，把指令里的「只输出正文」改成「输出正文，写完后附上定稿资料」，免得和注入的规则打架。 */
export function withTailHook(text) {
    return String(text ?? '').replace(OUTPUT_ONLY_RE, `之后输出$1；正文全部写完后，再按${TAIL_MARK}的要求附在最后。`);
}

/**
 * 聊天里这条用户消息是不是要求输出整章正文的指令（认章时用：它的回复一定是正文，可以放宽着认标题）。
 * 和 isChapterInstruction 的区别：发出去的指令可能已经加过钩子（「之后只输出正文。」变成「之后输出正文；正文全部写完后……」），
 * 只认没加钩子的写法会漏掉开着「正文结尾附带剧情状态」的那些。
 */
export function isChapterRequest(text) {
    const value = String(text ?? '');
    return value.includes('第一行写章号与章名作为标题') && /之后只?输出[^。；]*?正文[。；]/.test(value);
}

/** 这条指令是不是要输出整章正文的（只有这类才加钩子；排纲、重排这些不加）。 */
export function isChapterInstruction(text) {
    return OUTPUT_ONLY_RE.test(String(text ?? '')) && String(text).includes('第一行写章号与章名作为标题');
}
