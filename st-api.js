// 扩展用到的酒馆「内部」函数，全部经过这一个文件。
//
// 为什么要收拢：这些函数不在酒馆承诺稳定的 getContext() 里，而是直接从 world-info.js、script.js 等内部文件导入的。
// 以前十几处静态 import 散在各个文件里，酒馆哪天改了一个名字，浏览器加载模块时就整体失败——
// 扩展面板直接消失，用户看不到任何提示，也不知道为什么。
// 现在：用动态 import 逐个文件加载，加载不到或缺了某个函数都不会让扩展起不来；
// 能用 getContext() 或斜杠命令顶替的自动顶替；顶替不了的，用到时报一句能看懂的错，
// 启动时 compatibilityProblems() 还会把缺的能力列在面板上。
//
// 规则：别的文件不要再直接 import '../../../xxx.js'，需要新的内部函数就加在这里，并写好缺失时怎么办。
// 这个文件在 Node 里也能加载（内部文件都加载失败、全部走顶替），所以纯逻辑文件依赖它也不妨碍跑单测。

async function load(path) {
    try {
        return await import(path);
    } catch (error) {
        // Node 里跑单测时一定走到这里，不打日志免得刷屏
        if (typeof window !== 'undefined') console.warn(`[novel-writing-workflow] 加载酒馆模块 ${path} 失败。`, error);
        return {};
    }
}

const [script, worldInfo, chats, bookmarks, utils, openai] = await Promise.all([
    load('../../../../script.js'),
    load('../../../world-info.js'),
    load('../../../chats.js'),
    load('../../../bookmarks.js'),
    load('../../../utils.js'),
    load('../../../openai.js'),
]);

function context() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

/** 顶替不了的能力：缺了就报这句。写清楚是哪一步用不了、怎么办，而不是一句「xxx is not a function」。 */
function missing(feature) {
    return new Error(`当前酒馆版本缺少「${feature}」用到的功能，这一步用不了。请把酒馆更新到 1.19 或更新的版本；已经是新版的话，请到扩展的 GitHub 仓库报告这个问题。`);
}

/* ───────────── 世界书 ───────────── */

// 酒馆里这是常量 'world_info'；万一改名，取不到时用老名字，对话绑定世界书的读写照常
export const METADATA_KEY = worldInfo.METADATA_KEY ?? 'world_info';

/**
 * 在世界书数据里新建一个条目（带酒馆的默认字段）。字段模板不对外导出，没法自己拼，只能用酒馆的。
 * 返回新条目；失败返回 undefined（和酒馆原函数一致）。
 */
export function createWorldInfoEntry(name, data) {
    if (typeof worldInfo.createWorldInfoEntry !== 'function') throw missing('新建世界书条目');
    return worldInfo.createWorldInfoEntry(name, data);
}

/** 同步条目的「原始数据」（角色卡内嵌世界书导出时用）。缺了只影响导出成角色卡，不影响写作，直接跳过。 */
export function setWIOriginalDataValue(data, uid, key, value) {
    if (typeof worldInfo.setWIOriginalDataValue === 'function') worldInfo.setWIOriginalDataValue(data, uid, key, value);
}

export async function deleteWorldInfoEntry(data, uid, options = {}) {
    if (typeof worldInfo.deleteWorldInfoEntry === 'function') return worldInfo.deleteWorldInfoEntry(data, uid, options);
    // 原函数做的事就是删掉这个键（外加刷新编辑器界面），界面稍后保存时会刷新
    delete data?.entries?.[uid];
}

/** 删一整本世界书。原函数还会刷新列表；顶替时直接调后端接口再刷新列表。 */
export async function deleteWorldInfo(name) {
    if (typeof worldInfo.deleteWorldInfo === 'function') return worldInfo.deleteWorldInfo(name);
    const live = context();
    const response = await fetch('/api/worldinfo/delete', {
        method: 'POST',
        headers: live.getRequestHeaders(),
        body: JSON.stringify({ name }),
    });
    if (response.ok) await live.updateWorldInfoList?.();
    return response.ok;
}

/**
 * 酒馆的世界书缓存：我们直接写后端之后要把新内容塞进缓存，否则酒馆接下来拿旧缓存发给模型。
 * 缺了缓存对象就什么都不做——酒馆下次自己读文件时会拿到新内容，只是可能晚一轮。
 */
export const worldInfoCache = {
    set(name, data) {
        worldInfo.worldInfoCache?.set?.(name, data);
        rememberWrite(name, data);
    },
};

// 插件刚写回服务器的整本书（所有写回入口写成功后都会调上面的 worldInfoCache.set，见 CLAUDE.md「世界书整本写回」）。
// 面板刷新几秒内要读的正是刚写的这本时直接用它：弹窗存完书，事件触发一次刷新、关弹窗的 onSaved 又来一次，
// 以前两次都去服务器整本下载刚写进去的内容。只留几秒：再久就可能是别的设备改过的，照旧问服务器
const RECENT_MS = 3000;
const recentWrites = new Map();
function rememberWrite(name, data) {
    const now = Date.now();
    for (const [key, item] of recentWrites) if (now - item.at > RECENT_MS) recentWrites.delete(key);
    if (name && data?.entries) recentWrites.set(name, { data, at: now });
}

/** 这本书几秒内刚由插件写回过就返回那份数据，否则 null */
export function recentlyWritten(name, now = Date.now()) {
    const item = recentWrites.get(name);
    return item && now - item.at <= RECENT_MS ? item.data : null;
}

/**
 * 这个页面知道的世界书名单（酒馆前端的 world_names，打开页面、新建删除世界书时刷新），不发请求。
 * 取不到返回 null，调用方退回问服务器。只能用在「列给作者看、少一本也无妨」的地方：
 * 别的设备、别的标签页刚建的书这里看不到，要判断会不会覆盖、该不该删的地方仍然问服务器（见 snapshot.js 的 bookNames）。
 */
export function worldNames() {
    const live = context();
    if (typeof live?.getWorldInfoNames === 'function') {
        const names = live.getWorldInfoNames();
        if (Array.isArray(names)) return names;
    }
    return Array.isArray(worldInfo.world_names) ? [...worldInfo.world_names] : null;
}

export async function updateWorldInfoList() {
    const live = context();
    if (typeof live?.updateWorldInfoList === 'function') return live.updateWorldInfoList();
    if (typeof worldInfo.updateWorldInfoList === 'function') return worldInfo.updateWorldInfoList();
}

export async function loadWorldInfo(name) {
    const live = context();
    if (typeof live?.loadWorldInfo === 'function') return live.loadWorldInfo(name);
    if (typeof worldInfo.loadWorldInfo === 'function') return worldInfo.loadWorldInfo(name);
    throw missing('读取世界书');
}

/** 酒馆世界书的全局设置（预算百分比、上限、扫描深度等）。世界书体检估算预算用；取不到返回 null，只是少一条提醒。 */
export function worldInfoSettings() {
    try {
        return typeof worldInfo.getWorldInfoSettings === 'function' ? worldInfo.getWorldInfoSettings() : null;
    } catch {
        return null;
    }
}

/** 全局开着的世界书名单（检查「全局误开的书」用）。取不到就当没有：只是少一条提醒。 */
export function selectedWorldInfo() {
    return Array.isArray(worldInfo.selected_world_info) ? [...worldInfo.selected_world_info] : [];
}

/** 打开酒馆「给本对话选世界书」的界面。 */
export async function assignLorebookToChat() {
    if (typeof worldInfo.assignLorebookToChat !== 'function') throw missing('给对话选世界书（可以改用聊天输入框旁「世界书」按钮手动选）');
    return worldInfo.assignLorebookToChat({ shiftKey: true, altKey: false });
}

/* ───────────── 对话 ───────────── */

/** 酒馆是否正在发送 / 生成。取不到内部状态时看页面上的生成标记。 */
export function isSendPress() {
    if (typeof script.is_send_press === 'boolean') return script.is_send_press;
    return Boolean(globalThis.document?.body?.dataset?.generating);
}

/** 新开一个空对话（不删当前对话）。 */
export async function doNewChat() {
    // 没有对应的斜杠命令可顶替
    if (typeof script.doNewChat !== 'function') throw missing('新开对话（开卷、规划、重写都要新开对话）');
    return script.doNewChat({ deleteCurrentChat: false });
}

/**
 * 只在内存里隐藏 / 取消隐藏几段消息，不保存：和酒馆的 hideChatMessageRange 做同样的事（设 is_system、同步页面上那条消息的属性、
 * 刷新滑动按钮），只是少了最后那次保存。酒馆原函数每调一次就把整个对话上传一遍：定稿隐藏旧版本和旧章是两三段、
 * 回退时每章一段，章多的卷要传几十次。调用方把要隐藏的几段一起标好，再连同卷数据只 saveChat 一次。
 * ranges：[[start, end], ...]，end 省略时等于 start。下标越界的跳过（和原函数一样）。
 */
export function markMessagesHidden(context, ranges, unhide = false) {
    const chat = context?.chat ?? [];
    const hide = !unhide;
    for (const [start, end = start] of ranges) {
        for (let id = start; id <= end; id++) {
            const message = chat[id];
            if (!message) continue;
            message.is_system = hide;
            globalThis.document?.querySelector?.(`.mes[mesid="${id}"]`)?.setAttribute('is_system', String(hide));
        }
    }
    // 只影响滑动按钮的显示（最后一条被藏时），取不到就算了
    try {
        if (typeof script.refreshSwipeButtons === 'function') script.refreshSwipeButtons();
    } catch {
        // 忽略
    }
}

/** 隐藏 / 取消隐藏一段消息（不再发给模型，聊天里仍可见）。原函数缺了就用酒馆自带的 /hide、/unhide 命令。 */
export async function hideChatMessageRange(start, end, unhide) {
    if (typeof chats.hideChatMessageRange === 'function') return chats.hideChatMessageRange(start, end, unhide);
    const live = context();
    if (typeof live?.executeSlashCommandsWithOptions !== 'function') throw missing('隐藏旧章节');
    await live.executeSlashCommandsWithOptions(`/${unhide ? 'unhide' : 'hide'} ${start}-${end}`, { handleParserErrors: true, handleExecutionErrors: true });
}

/** 从第 mesId 条消息建一个分支对话，返回新对话名。 */
export async function branchChat(mesId) {
    if (typeof bookmarks.branchChat !== 'function') throw missing('回退时建分支对话');
    return bookmarks.branchChat(mesId);
}

/* ───────────── 后台请求 ───────────── */

/**
 * 用酒馆当前的连接发一次流式请求，返回「产出数据的函数」（和 ChatCompletionService.sendRequest 流式时一样）；
 * 这个连接或这版酒馆做不到时返回 null，调用方改用 generateRaw。
 *
 * 为什么绕一圈：generateRaw 把请求类型写死成 quiet，酒馆对 quiet 一律不走流式，也没有参数能改。
 * 自己拼请求参数又会漏掉各家接口的特殊处理（1.14 里这段还没有单独的函数可调）。
 * 所以让酒馆照常拼：sendOpenAIRequest 发请求之前会把拼好的参数交给 CHAT_COMPLETION_SETTINGS_READY 的监听器，
 * 在那里抄一份，同时中止它手里的信号，它自己那次请求就发不出去；再把抄下来的参数改成流式发出去。
 */
// sendOpenAIRequest 能从参数传进来只为单测：Node 里加载不到酒馆的文件
export async function streamCurrentConnection(live, { messages, maxTokens, signal = null }, sendOpenAIRequest = openai.sendOpenAIRequest) {
    const { eventSource, eventTypes, ChatCompletionService: service } = live;
    const ready = eventTypes?.CHAT_COMPLETION_SETTINGS_READY;
    if (live.mainApi !== 'openai' || !ready || typeof sendOpenAIRequest !== 'function' || typeof service?.sendRequest !== 'function'
        || typeof eventSource?.makeFirst !== 'function' || typeof eventSource.makeLast !== 'function') return null;

    // 下面两步和 generateRaw 一样：替换宏，再让别的扩展有机会改提示词
    const prompt = { chat: messages.map(item => ({ ...item, content: live.substituteParams(item.content) })), dryRun: false };
    if (eventTypes.CHAT_COMPLETION_PROMPT_READY) await eventSource.emit(eventTypes.CHAT_COMPLETION_PROMPT_READY, prompt);
    if (signal?.aborted) return null;

    // 定稿会同时发两个请求，酒馆自己也可能正在发，得认出哪一份参数是这一次的。
    // 分成一头一尾两个监听器：有的扩展会在这个事件里把消息整个换掉（合并消息的那类），排在它们后面就认不出来了；
    // 抄参数又必须排在最后，才带得上它们的改动
    let ours = null;
    let captured = null;
    const stop = new AbortController();
    const recognize = data => {
        if (!ours && Array.isArray(data?.messages) && data.messages.some(item => prompt.chat.includes(item))) ours = data;
    };
    const capture = data => {
        if (captured || !ours || data !== ours) return;
        captured = { ...data, stream: true };
        stop.abort();
    };
    eventSource.makeFirst(ready, recognize);
    eventSource.makeLast(ready, capture);
    try {
        await sendOpenAIRequest('quiet', prompt.chat, stop.signal);
    } catch (error) {
        // 抄到了才是我们自己中止的；没抄到就是真出错（比如反向代理没配好），原样抛
        if (!captured) throw error;
    } finally {
        eventSource.removeListener(ready, recognize);
        eventSource.removeListener(ready, capture);
    }
    if (!captured) {
        console.warn('[novel-writing-workflow] 没拿到酒馆拼好的请求参数，这次改用非流式。');
        return null;
    }
    // 回复长度只改这一份参数，不动酒馆的全局设置：generateRaw 是临时改全局再还原，两个请求同时发会互相盖掉
    captured['max_completion_tokens' in captured ? 'max_completion_tokens' : 'max_tokens'] = maxTokens;
    return service.sendRequest(captured, true, signal);
}

/* ───────────── 工具 ───────────── */

/**
 * 把书名变成能当文件名的样子。原函数走服务器（和酒馆存世界书时的规则完全一致）；
 * 顶替时只去掉各系统都不允许的字符，大多数书名两种结果一样。
 */
export async function getSanitizedFilename(name) {
    if (typeof utils.getSanitizedFilename === 'function') return utils.getSanitizedFilename(name);
    return String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 200);
}

/* ───────────── 宿主识别 ───────────── */

/**
 * 跑在哪个酒馆里。TauriTavern（第三方的原生 App 版酒馆）会在页面上挂 window.__TAURITAVERN__；原版没有，返回空串。
 * 只用来在面板版本号旁标一下、方便用户报问题时说清环境。兼容处理一律按「接口实际返回了什么」判断，
 * 不按这里分支：TauriTavern 修好了某个接口，扩展就该自动走回原路，而不是一直绕。
 */
export function hostName() {
    const host = globalThis.__TAURITAVERN__;
    return host && typeof host === 'object' ? 'TauriTavern' : '';
}

/* ───────────── 启动自检 ───────────── */

/**
 * 缺了就有功能用不了的能力（有顶替的不算）。返回给面板显示，空数组表示一切正常。
 * 只检查「有没有」，不调用，不会有副作用。
 */
export function compatibilityProblems() {
    const live = context();
    const checks = [
        [typeof worldInfo.createWorldInfoEntry === 'function', '新建世界书条目（新建世界书、定稿、收卷、规划都会用到）'],
        [typeof worldInfo.assignLorebookToChat === 'function', '给对话选世界书（状态区「世界书」的「选择」；可改用输入框旁的世界书按钮）'],
        [typeof bookmarks.branchChat === 'function', '回退到第 N 章时建分支对话'],
        [typeof script.doNewChat === 'function', '新开对话（开卷、规划、重写）'],
        [typeof live?.ConnectionManagerRequestService?.sendRequest === 'function', '按连接配置给各步骤单独选模型（只能跟随当前连接）'],
        [typeof live?.generateRaw === 'function', '后台单独发请求（审稿、定稿、收卷等）'],
        [typeof live?.Popup === 'function', '弹窗'],
    ];
    return checks.filter(([ok]) => !ok).map(([, label]) => label);
}
