// 改写原作：拿原作的大纲当底稿，在对话里和 AI 定怎么改，再按「导入已有大纲」那条路建书、一卷一卷重新写。
// 纯文本 + 纯逻辑，不碰酒馆接口。
// 注意和「重写本卷」（rewrite.js、volume.rewrite）不是一回事：那是重写自己已经收卷的某一卷。这里的标记一律叫 adapt，免得混。
//
// 为什么不另起一套流程：改写和「导入已有大纲」只差两点 —— 底稿是原作的大纲；讨论从「原作是这样，我想改成那样」开始。
// 讨论、落修改、按节归位、建书、开卷写章全是现成的。原作大纲有两种来法：别处做好的直接粘贴（导入大纲弹窗），
// 或者用续写的补档把原作分段读一遍，拼成底稿（assembleAdaptDraft）。
//
// 「从中间改」不做成选项：讨论里由 AI 问清楚要不要保留原作前面一段原文。定了的话，建书时模型顺带写出
// 保留部分的前情提要和剧情状态（ADAPT_BUILD_NOTE 的 keep），之后「开续写卷」从保留部分之后接着写，复用续写的开卷。

/** 讨论第一条消息里光标停的空位，和 plan-prompts.js 的 firstBlank 认的标题一致 */
export const ADAPT_BLANKS = '【想怎么改】\n\n【必须保留】\n\n【不想要】';

/** 建好底稿后填进输入框的第一条消息：原作大纲已经由插件附在每次请求里，这里只让作者说想怎么改 */
export function adaptMessage(title) {
    return [
        `【改写${title ? `《${title}》` : '原作'}】插件已经把原作的大纲附在每次请求里（不用再贴）。我想把这本书改写成另一个故事，正文会按定下的新大纲重新写。`,
        '先复述你理解的原作主线和主要人物关系，有不清楚的地方问我；然后听我说想怎么改。不要写正文。',
        '',
        ADAPT_BLANKS,
        '',
    ].join('\n');
}

// 底稿太长时要压缩：讨论时每次请求都附上底稿，落修改时也要整份发出去。3 万字在常见模型上还放得下，再长就撑上下文了
export const ADAPT_DRAFT_MAX = 30000;
// 压缩时每组送进去多少字的各段大纲：一组一次请求，太大一次写不完，太小请求数多
export const ADAPT_GROUP_CHARS = 20000;

const ARCHIVE_KEEP_RE = /^[\s#*>]*[二三五][、.．]\s*(人物|世界观|文风)/;
const ARCHIVE_HEAD_RE = /^[\s#*>]*[一二三四五六][、.．]/;

/**
 * 档案里拿进底稿的栏目：人物表、世界观与设定、文风要点。梗概和各段大纲重复，伏笔栏只是原作结尾时还没收的。
 * 认不出栏目（模型没按五栏写）时整份放进去，宁可长一点。
 */
export function archiveForDraft(archive) {
    const lines = String(archive ?? '').split('\n');
    const kept = [];
    let keep = false;
    let seen = false;
    for (const line of lines) {
        if (ARCHIVE_HEAD_RE.test(line)) {
            keep = ARCHIVE_KEEP_RE.test(line);
            seen = true;
        }
        if (keep) kept.push(line);
    }
    const text = (seen && kept.length ? kept : lines).join('\n').trim();
    return text;
}

// 人物表是原作结尾时的状态：照抄进人物条目的话，写第一卷时模型就知道谁后来死了（写作模型看不到未来）。
// 这句说明跟着底稿走，归位生成条目时模型能看到
const CAST_NOTE = '（这是原作结尾时的人物表。建人物条目时只写身份、性格、能力和初登场时的关系，原作后来的遭遇和结局留在总纲里，不写进条目。）';

/**
 * 补档的各段结果拼成底稿。用 Markdown 一级标题分节：导入大纲的 splitDraft 按标题切节，落修改按节替换。
 * parts：[{ range, outline }]（已经压缩过的一组也是这个样子）；archive：最后一段的档案
 */
export function assembleAdaptDraft({ title, parts, archive }) {
    const head = `# ${title ? `《${title}》` : ''}原作人物与世界观\n${CAST_NOTE}\n\n${archiveForDraft(archive)}`;
    const body = (parts ?? []).map(part => `# 原作 ${part.range}\n${String(part.outline ?? '').trim()}`);
    return [head, ...body].join('\n\n').trim();
}

const outlineChars = parts => (parts ?? []).reduce((sum, part) => sum + [...String(part.outline ?? '')].length, 0);

/**
 * 底稿要不要压缩、怎么分组。不超过 max 不压；超了按顺序把相邻几段并成一组（每组不超过 groupChars，至少一段），
 * 每组压到它在总量里所占的那一份。返回 null 表示不用压。
 */
export function adaptGroups(parts, { max = ADAPT_DRAFT_MAX, groupChars = ADAPT_GROUP_CHARS } = {}) {
    const total = outlineChars(parts);
    if (total <= max) return null;
    const ratio = max / total;
    const groups = [];
    let current = [];
    let size = 0;
    for (const part of parts) {
        const chars = [...String(part.outline ?? '')].length;
        if (current.length && size + chars > groupChars) {
            groups.push(current);
            current = [];
            size = 0;
        }
        current.push(part);
        size += chars;
    }
    if (current.length) groups.push(current);
    return groups.map(list => {
        const first = list[0];
        const last = list.at(-1);
        return {
            parts: list,
            range: list.length === 1 ? first.range : `${String(first.range).split(' ～ ')[0]} ～ ${String(last.range).split(' ～ ').at(-1)}`,
            target: Math.max(300, Math.floor(outlineChars(list) * ratio)),
        };
    });
}

/** 一组各段大纲压成一节的说明。只压缩不改写：这是讨论时逐卷定取舍的底子 */
export function adaptCompressInstructions(target) {
    return `下面是一部小说连续几部分的详细大纲。作者要改写这本书，这份整理是讨论时的底稿：原作是怎么写的。
把它们合并压缩成一份，${target} 字以内，按时间顺序写：发生的主要事件和结果；涉及的人物，以及处境、立场、关系、生死怎么变了；埋下和回收的伏笔、揭开的设定。
保留人名、地名、章节名和具体的结果，不要评价，不要替作者改写，不要推测大纲里没有的内容。只输出整理结果，不要标题。`;
}

/** 一组压缩用的内容 */
export function adaptCompressRequest(title, group) {
    return `《${title}》${group.range}的各部分大纲：\n\n${group.parts.map(part => `＝ ${part.range} ＝\n${String(part.outline ?? '').trim()}`).join('\n\n')}`;
}

/**
 * 改写的底稿落修改时，加在 DRAFT_REVISE_INSTRUCTIONS 后面的说明。
 * 底稿里「原作 …」那几节是原作怎么写的，建书时不进总纲（见 ADAPT_BUILD_NOTE），所以不用逐节改写它们：
 * 改了也是白花输出，还容易把原作的事实改乱。讨论定下的新分卷照常加在最后
 */
export const ADAPT_REVISE_NOTE = `另外，这份底稿是一部原作的大纲，作者在讨论里定了怎么改写：
- 标题以「原作」开头的节是原作的写法，只作参考，不要改写它们（建书时它们不进全书总纲）。
- 讨论里定下的改写后的分卷，照上面的规则加在最后；保留的原作情节也要在分卷里写出来，不要写「同原作」。
- 讨论里改了的人物设定，改在「原作人物与世界观」那一节里。`;

/**
 * 改写的底稿建书时，加在 DRAFT_BUILD_INSTRUCTIONS 后面的说明。
 * - 「原作 …」那几节标 skip：改写后的计划在讨论定下的分卷里，原作的写法放进总纲的话每次排纲都会带上，模型会照原作排；
 * - keep：讨论里定了保留原作前面一段原文时，模型写出保留部分的前情提要和剧情状态，插件据此建条目、让「开第一卷」从那之后接着写
 */
export const ADAPT_BUILD_NOTE = `另外，这份大纲是一部原作的大纲，作者在讨论里定了怎么改写，改写后的分卷在大纲最后：
- 标题以「原作」开头的节是原作的写法，map 标 skip：改写后的计划以分卷为准，原作的写法放进总纲会让排纲照着原作排。只有讨论里明确要保留、分卷里却没有写到的原作内容，才标 outline。
- 人物条目只写身份、性格、能力和初登场时的关系，不写原作后来的遭遇和结局（写作模型每章都可能看到条目，写进去就会提前写出后面的剧情）。
- keep：讨论里如果定了保留原作前面一段原文、从原作某一章之后才开始改写，返回 {"through":"原作保留到的那一章（章号和章名）","chapter":那一章的章号数字,"recap":"保留部分的前情提要，按时间顺序","state":"保留部分结束时的剧情状态：主要人物在哪、什么处境、彼此关系、悬而未决的事"}。从头改写、或者讨论里没定这件事，keep 返回 null。
JSON 里多一个 "keep" 字段。`;

/** 模型给的 keep：章号要是正整数，前情提要和剧情状态至少有一样，不然当作从头改写 */
export function parseAdaptKeep(value) {
    if (!value || typeof value !== 'object') return null;
    const chapter = Number.parseInt(value.chapter, 10);
    const recap = String(value.recap ?? '').trim();
    const state = String(value.state ?? '').trim();
    if (!Number.isInteger(chapter) || chapter <= 0 || (!recap && !state)) return null;
    return { through: String(value.through ?? '').trim() || `第${chapter}章`, chapter, recap, state };
}
