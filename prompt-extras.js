// 提示词「附加要求」：作者在默认提示词后面追加自己的要求（审稿更看重文风、定稿多记哪些细节……）。
//
// 为什么只能追加、不能整段改写：默认提示词里写着输出格式（JSON 字段、〓标记〓、章节卡字段名），
// 插件靠这些格式把回复读回来写进世界书。整段可改的话，删掉一句格式说明就会读不出来，
// 而且是在写回世界书那一刻才出错，作者很难想到是自己改提示词改坏的。
// 追加的要求放在默认内容之后，并写明「冲突时以这里为准，但输出格式不变」，覆盖了想调风格、调侧重的绝大多数需要。
//
// 纯逻辑，不碰酒馆接口，方便单独测试；设置弹窗里的编辑界面在 prompt-dialog.js。
import { getSettings } from './settings.js';

/**
 * 可加要求的提示词。id 是 runTask 的 promptId（后台任务）或聊天指令的名字。
 * 同一个模型路由下的几种请求分开列（比如「整理定案」和「生成条目」都走 buildBook 路由）：
 * 给定案整理加的要求，不该混进拆条目的请求里。
 */
export const PROMPT_GROUPS = [
    {
        title: '写作（在聊天里生成）',
        items: [
            { id: 'writeChapter', label: '写本章', where: '写本章指令（含自动写本卷）。要求会插在指令里、「本章补充或调整」之前，插进输入框时就能看到。', placeholder: '例：对白多用短句；每章结尾留一个小钩子。' },
            { id: 'revise', label: '按审稿意见修改', where: '独立审稿后「插入输入框」的修改指令，以及自动写本卷里的修改一轮。', placeholder: '例：修改时不要动人物对白的语气。' },
            { id: 'outline', label: '开卷排纲', where: '开卷排纲指令。要求会插在格式说明之后、卷号等填写栏之前。', placeholder: '例：每卷前三章节奏要快，尽早进入主线冲突。' },
        ],
    },
    {
        title: '开书',
        items: [
            { id: 'digest', label: '整理定案', where: '新建小说世界书第一步：从整段讨论里挑出已确认的方案。', placeholder: '例：讨论里提到但我没明确否定的设想，也列进「未定」。' },
            { id: 'voiceRead', label: '文风：通读参照小说', where: '文风对话的参照小说「模型通读」：每段的写法观察，以及最后合成笔记。', placeholder: '例：特别留意对话里人物之间怎么互相称呼。' },
            { id: 'voiceMerge', label: '文风：合并新旧文风', where: '整合进世界书时「让模型合并、找重复」：合并新旧文风、列冲突、找正文要求里重复的行。', placeholder: '例：合并稿按「叙述 / 对话 / 节奏」分三段写。' },
            { id: 'buildBook', label: '生成世界书条目', where: '新建小说世界书第二步：把定案资料拆成核心设定、人物等条目和全书总纲。', placeholder: '例：人物条目里写上口头禅和说话习惯。' },
        ],
    },
    {
        title: '每章与每卷',
        items: [
            { id: 'archive', label: '剧情状态与本章摘要', where: '定稿归档时更新「当前剧情状态」和写本章摘要。', placeholder: '例：剧情状态里单独记一栏「各方势力当前动向」。' },
            { id: 'lore', label: '人物条目', where: '定稿归档时改写本章涉及的人物、地点等条目，以及新建条目。', placeholder: '例：人物实力变化要写明是因为哪件事。' },
            { id: 'review', label: '独立审稿', where: '独立审稿（含自动写本卷里的审稿）。', placeholder: '例：特别留意战斗场面有没有交代清楚空间位置。' },
            { id: 'closeVolume', label: '收卷整理', where: '收卷时生成卷回顾、重写前情提要、修订总纲。', placeholder: '例：卷回顾里列出本卷埋下、还没回收的伏笔。' },
            { id: 'retire', label: '退役条目', where: '收卷时挑出可以缩成一行或停用的条目。', placeholder: '例：反派阵营的人物一律先缩成一行，不要停用。' },
            { id: 'threads', label: '故事线', where: '「故事线」弹窗里的 AI 整理，以及收卷时按本卷摘要更新各线进度。', placeholder: '例：每个配角的感情线单独算一条，不要合并。' },
            { id: 'lookup', label: '查原文', where: '查原文：按问题从勾选章节的原文里查证。', placeholder: '例：引用原文时带上前后各一句。' },
        ],
    },
    {
        title: '规划、续写与改写',
        items: [
            { id: 'plan', label: '整理进总纲', where: '规划后续卷后，把讨论整理进全书总纲、新建条目、恢复退役条目。', placeholder: '例：新卷的计划写到每卷主要冲突和结局局面即可，不要细到章。' },
            { id: 'continueChunk', label: '逐段整理原作', where: '续写已有小说：把原作分段整理成大纲和档案。', placeholder: '例：档案里的人物表按出场先后排列。' },
            { id: 'continueBuild', label: '生成续写世界书', where: '续写已有小说：用整理好的档案生成续写用的世界书。', placeholder: '' },
            { id: 'continuePlan', label: '整理续写讨论', where: '续写讨论对话里，把关于续写方向的讨论整理成续写计划。', placeholder: '' },
            { id: 'borrowBuild', label: '借设定开新书', where: '只借另一部小说的设定开新书时，从原作档案里取设定素材。', placeholder: '' },
            { id: 'spice', label: '原作加料', where: '原作加料：整段加料、按意见重写、自己再加一处都带上。', placeholder: '例：对白多一些；心理描写写细。' },
            { id: 'adaptDraft', label: '压缩原作大纲（改写原作）', where: '改写原作「从原作建立大纲」：补档出来的各段大纲加起来太长时，相邻几段合并压缩成一节。', placeholder: '' },
            { id: 'rewind', label: 'AI 倒推世界书', where: '回退到第 N 章、重写本卷时，用 AI 把剧情状态和条目倒推回去。', placeholder: '' },
            { id: 'recap', label: '重写前情提要', where: '合并重写的卷时重新生成前情提要。', placeholder: '' },
        ],
    },
];

export const PROMPT_ITEMS = PROMPT_GROUPS.flatMap(group => group.items);

/** 一条提示词的附加要求，没写返回空字符串。 */
export function getPromptExtra(context, id) {
    const value = getSettings(context).promptExtras?.[id];
    return typeof value === 'string' ? value.trim() : '';
}

export function savePromptExtra(context, id, text) {
    const settings = getSettings(context);
    const extras = { ...(settings.promptExtras ?? {}) };
    const value = String(text ?? '').trim();
    if (value) extras[id] = value;
    else delete extras[id];
    settings.promptExtras = extras;
    context.saveSettingsDebounced();
}

/** 后台任务：追加在系统说明末尾。 */
export function withSystemExtra(system, extra) {
    if (!extra) return system;
    return `${system}\n\n【作者的附加要求】以下是作者补充的要求，和上面冲突时以这里为准；但输出格式仍严格按上面的要求，不要因此增减字段或标记。\n${extra}`;
}

/**
 * 聊天指令：插在第一个「空行 + 【」之前——那里是作者要填的栏目（卷号、本章补充、审稿意见……），
 * 要求放在栏目前面，作者在输入框里一眼能看到，又不会被当成栏目内容。找不到就接在最后。
 */
export function withChatExtra(text, extra) {
    if (!extra) return text;
    const block = `【作者的附加要求】${extra}`;
    const at = text.indexOf('\n\n【');
    return at >= 0 ? `${text.slice(0, at)}\n\n${block}${text.slice(at)}` : `${text}\n\n${block}`;
}
