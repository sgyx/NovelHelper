// 扩展的全局设置（存在酒馆的 extension_settings 里，跟着酒馆设置走，不跟对话走）。
// 每个任务用哪个连接配置（在各弹窗的「模型」一行里改）、篇幅上限和几个开关（面板底部「设置」）。

export const SETTINGS_KEY = 'novelWritingWorkflow';

/**
 * 插件里所有会调 AI 的任务。
 * - kind 'main'：发生在聊天对话里（写本章、开卷排纲），插件不自己发请求，
 *   只能在插入指令前把酒馆的当前连接切过去。
 * - kind 'side'：插件自己在后台发请求（不进聊天记录），可以单独指定连接配置，
 *   且不影响界面上正在用的连接。
 * 加新任务：往这里追加，再在用到它的弹窗里放一个 buildRoutePicker（route-picker.js）。
 * 没有统一的模型设置菜单，弹窗里不放的话，用户就没地方给这一步选模型、调预设条目和回复长度。
 */
export const TASKS = [
    {
        id: 'main',
        kind: 'main',
        label: '正文：开卷排纲、写本章',
        hint: '在聊天里生成。设了配置就在插入指令前切过去；选「不切换」则用你当前的连接。建议最强的模型。',
    },
    {
        id: 'buildBook',
        kind: 'side',
        label: '生成作品世界书',
        hint: '每部小说一次，包括「整理定案」和「生成条目」两步，决定世界书质量，建议用强模型。',
        maxTokens: 8192,
    },
    {
        id: 'archive',
        kind: 'side',
        label: '定稿：剧情状态与本章摘要',
        hint: '每章一次，偏事实整理，Sonnet 这一档通常够用。',
        maxTokens: 8192,
    },
    {
        id: 'lore',
        kind: 'side',
        label: '定稿：人物与设定条目',
        hint: '每章一次，和剧情状态同时发出；只发本章提到的条目。Sonnet 这一档通常够用。',
        maxTokens: 8192,
    },
    {
        id: 'continueChunk',
        kind: 'side',
        label: '续写补档：逐段整理原作',
        hint: '方式 A 全书每段一次，方式 B 只跑最后几章；每段带着滚动档案。建议用上下文大、读得准的模型。',
        maxTokens: 16384,
    },
    {
        // 1.22.0 重做的原作加料沿用 1.20 以前的路由 id：用过旧版的人选好的模型接着用
        id: 'spice',
        kind: 'side',
        label: '原作加料',
        hint: '整段一次，按意见重写、自己再加一处时只发那一处附近。要写正文，用写正文的强模型，预设要能破限。',
        maxTokens: 12288,
    },
    {
        id: 'voiceRead',
        kind: 'side',
        label: '文风：通读参照小说',
        hint: '可选，作者点了才跑：参照小说均匀取几段，每段一次，最后合成一份笔记。偏阅读理解，上下文大、读得准的便宜模型就够。',
        maxTokens: 4096,
    },
    {
        id: 'voiceMerge',
        kind: 'side',
        label: '文风：合并新旧文风、找重复',
        hint: '可选，整合进世界书时点了才发：合并新旧两份文风，列出冲突，找正文要求里重复的行。建议用强模型。',
        maxTokens: 4096,
    },
    {
        id: 'review',
        kind: 'side',
        label: '独立审稿',
        hint: '每章可选。建议用和写正文不同的模型，换个视角更容易挑出问题。',
        maxTokens: 8192,
    },
    {
        id: 'lookup',
        kind: 'side',
        label: '查原文：按问题查已写章节',
        hint: '按需使用，只发勾选章节的原文。偏阅读理解，上下文大、读得准的便宜模型就够。',
        maxTokens: 4096,
    },
    {
        id: 'closeVolume',
        kind: 'side',
        label: '收卷：卷回顾、前情提要、总纲修订',
        hint: '每卷一次，决定长期记忆的质量，建议用强模型。',
        maxTokens: 12288,
    },
    {
        id: 'retire',
        kind: 'side',
        label: '收卷：退役条目',
        hint: '每卷一次，和上一项同时发出；只给条目摘录。Sonnet 这一档通常够用。',
        maxTokens: 8192,
    },
    {
        id: 'threads',
        kind: 'side',
        label: '故事线：整理与收卷更新',
        hint: '整理故事线时一次；收卷时和收卷整理同时发出，按本卷摘要更新各线进度。Sonnet 这一档通常够用。',
        maxTokens: 8192,
    },
    {
        id: 'plan',
        kind: 'side',
        label: '规划后续卷：整理进总纲',
        hint: '每次扩展计划一次，通读规划讨论，追加新卷、补新人物设定。建议用强模型。',
        maxTokens: 12288,
    },
    {
        id: 'rewind',
        kind: 'side',
        label: '回退与重写：AI 倒推世界书',
        hint: '只在没有留底的旧章节、旧卷上用：把剧情状态和条目倒回到更早的时间点。建议用强模型。',
        maxTokens: 12288,
    },
];

/** 篇幅控制。数值都是「字」，按中文字符数算。 */
export const LIMITS = [
    { id: 'stateLimit', label: '剧情状态字数上限', hint: '定稿时要求模型把状态控制在这个字数内，超了就压掉已了结的线索。', min: 300, step: 100, fallback: 1500 },
    { id: 'constantLimit', label: '常驻条目总字数预算', hint: '作品世界书里所有蓝灯条目加起来的建议上限，超了面板会标黄提醒。', min: 500, step: 500, fallback: 3000 },
    { id: 'recapLimit', label: '前情提要字数上限', hint: '收卷时整体重写的全书前情，常驻发送，越短越省。', min: 200, step: 100, fallback: 1000 },
    { id: 'reviewLimit', label: '卷回顾字数上限', hint: '每卷一条，不常驻，提到卷名时才调出。', min: 300, step: 100, fallback: 1500 },
    { id: 'keepChapters', label: '定稿后保留最近几章可见', hint: '更早的章节会被隐藏（不发给 AI，聊天里仍可查看和取消隐藏）。剧情状态替代了它们的作用。', min: 1, step: 1, fallback: 2 },
];

export const PRESET_MODES = ['preset', 'custom', 'none'];

const DEFAULTS = {
    // 总开关（1.32.0），默认开。酒馆是一个人什么卡都玩，关掉后插件在所有对话里都不插手，见 pluginOn
    enabled: true,
    // taskId → { profileId: '' 表示跟随当前连接 / 不切换, presetMode, presetEntries: [identifier], maxTokens }
    // presetMode：preset = 预设里启用的条目全带（默认，破限才生效）；custom = 只带勾选的；none = 都不带。
    routes: {},
    limits: {},
    // 用酒馆正则插件清理正文和模型输出，默认开。
    useRegex: true,
    // 输入框上方显示「写作助手 / 下一步 / 本章字数」快捷按钮，默认开。
    showChips: true,
    // 开卷排纲、重排、排一批、空白章节卡先弹窗分栏填写再插进输入框（fill-dialog.js，1.13.4），默认开。
    // 关掉就照旧整条插进输入框：习惯直接在输入框里改的人不用多点一下
    fillForm: true,
    // 写正文时在同一条回复的正文后面附上剧情状态、本章摘要（【定稿资料】），定稿时直接取，剧情状态不再单独请求。默认关。
    stateInReply: false,
    // 字数自动校准（length-calibration.js）：模型章章写超时自动给告诉它的字数打折扣。可选功能，默认关（1.13.2）：
    // 它会改写作模型看到的字数、写短了还会重写，不是每个人都要
    lengthCalibration: false,
    // 文风（本书设置的【文风】栏）注入在深度 1（和章节卡、正文要求一起）还是深度 2（单独一条，挨着通用的正文写法提醒）。
    // 默认 1；哪个效果好要作者实测，所以给开关（见 doc/craft/book_style_requirement.md「写正文时」）
    voiceDepth: 1,
    // 后台请求（审稿、定稿、收卷等）用流式接收，默认开（1.30.0）。非流式要等模型全部写完才有数据，
    // 中间几分钟连接上什么都没有，手机网络和云服务器的网关会把它悄悄断掉，插件就永远等不到回复。
    // 留着非流式给流式有毛病的中转站用
    backgroundStream: true,
    // 自动写本卷时每章先独立审稿、按意见改一轮再定稿（自动写作弹窗里的勾选框）
    autoReview: true,
    // 续写补档：按模型记「单次最多发多少字」{ 模型名: { cap, ok, learned } }，做法同 AI 大纲。
    caps: {},
    // 重写合并记录，按书名：{ epoch, merges: [{ epoch, from, to, at }] }。见 history.js 的 supersededBy。
    books: {},
    // 提示词附加要求，按提示词 id：{ review: '……' }。只能追加、不能改默认内容，原因见 prompt-extras.js。
    promptExtras: {},
};

export function getSettings(context) {
    const all = context.extensionSettings;
    if (!all[SETTINGS_KEY] || typeof all[SETTINGS_KEY] !== 'object') all[SETTINGS_KEY] = structuredClone(DEFAULTS);
    const settings = all[SETTINGS_KEY];
    if (!settings.routes || typeof settings.routes !== 'object') settings.routes = {};
    if (!settings.limits || typeof settings.limits !== 'object') settings.limits = {};
    if (!settings.caps || typeof settings.caps !== 'object') settings.caps = {};
    if (!settings.books || typeof settings.books !== 'object') settings.books = {};
    if (!settings.promptExtras || typeof settings.promptExtras !== 'object') settings.promptExtras = {};
    // 0.10.1 的按模型字数校准已撤掉（字数主要看预设），清掉它留下的记录，免得设置里一直挂着没人用的数据
    delete settings.calibration;
    delete settings.autoCalibrate;
    return settings;
}

/**
 * 总开关开没开。关着时：不往请求里加任何内容、不弹提示、不记用量、快捷按钮和定稿图标都收起来，面板只剩开关这一行。
 * 只认明确的 false：老用户的设置里没有这一项，升级后必须还是开着的。
 * 全局一个、不按角色或对话记：要的就是「这阵子不写书，别出现」，按对话记反而每个新对话都要关一次。
 */
export function pluginOn(context) {
    return getSettings(context).enabled !== false;
}

/** 后台请求用不用流式。所有步骤共用一个开关：十几个步骤各设一遍太麻烦，个别接口流式不通时 llm.js 会自动改用非流式重发 */
export function backgroundStream(context) {
    return getSettings(context).backgroundStream !== false;
}

/** 字数自动校准开没开。关着时写正文按卡上字数原样提示，不记录、不调整、不重写（各卷存的比例留着，再打开接着用） */
export function lengthCalibrationOn(context) {
    return getSettings(context).lengthCalibration === true;
}

/** 某本书的重写合并记录。存在全局设置里而不是世界书里：不想往作品世界书里塞一条不给模型看的条目。 */
export function bookRegistry(context, name) {
    const saved = getSettings(context).books[name];
    return {
        epoch: Number.isInteger(saved?.epoch) ? saved.epoch : 0,
        merges: Array.isArray(saved?.merges) ? saved.merges : [],
        // 文风（1.26.0）：{ baseline 第一次校准时本书正文的统计, reference 最近插入的参照书统计, hinted 提醒过校准 }。
        // 放在这里而不是对话里：校准对话、卷对话都要读，整本备份也带（backup-data.js 的 registry）
        voice: saved?.voice && typeof saved.voice === 'object' && !Array.isArray(saved.voice) ? saved.voice : {},
    };
}

/** 改这本书的文风记录（浅合并）。只动 voice，epoch 和合并记录原样留着 */
export function saveVoiceRecord(context, name, patch) {
    const registry = bookRegistry(context, name);
    getSettings(context).books[name] = { ...registry, voice: { ...registry.voice, ...patch } };
    context.saveSettingsDebounced();
}

/** 记一次合并，返回新的 epoch。to = null 表示改了结局，from 往后的卷全部作废。 */
export function recordMerge(context, name, from, to) {
    const registry = bookRegistry(context, name);
    const epoch = registry.epoch + 1;
    // 整份写回时带上别的字段（文风记录）：只写 epoch 和 merges 的话，合并一次重写就把它们冲掉了
    getSettings(context).books[name] = { ...registry, epoch, merges: [...registry.merges, { epoch, from, to, at: new Date().toISOString() }] };
    context.saveSettingsDebounced();
    return epoch;
}

/**
 * 剧情模式的定稿频率：每 N 章定稿一次。1 = 每章定稿（默认）。
 * 给有成本考虑的人用：攒几章一起定稿，剧情状态和人物条目各只请求一次，请求数降到 1/N。
 * 代价是攒着的那几章里剧情状态停在上一次定稿时（上文里有正文，短期影响不大）。
 */
export const FINALIZE_EVERY = [1, 2, 3, 5];

export function finalizeEvery(context) {
    const value = Number(getSettings(context).finalizeEvery);
    return FINALIZE_EVERY.includes(value) ? value : 1;
}

export function getLimit(context, id) {
    const spec = LIMITS.find(item => item.id === id);
    const value = Number(getSettings(context).limits[id]);
    return Number.isFinite(value) && value >= spec.min ? Math.round(value) : spec.fallback;
}

export function saveLimit(context, id, value) {
    getSettings(context).limits[id] = value;
    context.saveSettingsDebounced();
}

export function getRoute(context, taskId) {
    const task = TASKS.find(item => item.id === taskId);
    const saved = getSettings(context).routes[taskId] ?? {};
    const presetEntries = Array.isArray(saved.presetEntries) ? saved.presetEntries.filter(id => typeof id === 'string') : [];
    // 0.8.0 之前没有 presetMode：当时勾过条目的算「只带勾选的」，没勾的（旧默认）改成跟随预设。
    const presetMode = PRESET_MODES.includes(saved.presetMode) ? saved.presetMode : presetEntries.length ? 'custom' : 'preset';
    return {
        profileId: typeof saved.profileId === 'string' ? saved.profileId : '',
        presetMode,
        presetEntries,
        maxTokens: Number(saved.maxTokens) > 0 ? Number(saved.maxTokens) : task?.maxTokens ?? 4096,
    };
}

export function saveRoute(context, taskId, route) {
    getSettings(context).routes[taskId] = route;
    context.saveSettingsDebounced();
}
