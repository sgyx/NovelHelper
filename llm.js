// 插件后台调 AI 的唯一入口：按任务查设置，决定走哪个连接配置、带哪些预设条目。
import { getRoute } from './settings.js';
import { getPromptExtra, withSystemExtra } from './prompt-extras.js';
import { emptyReasonOf, filterOutput } from './textfilter.js';
import { currentModel, recordTask } from './usage.js';

// 回空不报错的话，下游会把空串当成「没意见 / 没变化」：自动写本卷就因此把空审稿当成通过直接定稿了。
// 措辞里不带「过滤」「超时」这类词：自动写本卷按报错文字分类，这句要落到默认的「可重试」。
export const EMPTY_REPLY = '模型返回了空内容（多半是接口偶发问题），已自动重试过一次，请再试一次；总是这样的话换个模型';
/** 回空时自动重发几次。空回复多是接口偶发（Gemini 尤其常见），重发一般就有了；只多一次，免得接口真出问题时白等 */
export const EMPTY_RETRIES = 1;

// 回复非空、清理后没正文的三种报错（见 clean.js 的 emptyReason），各给各的解决办法。
// 措辞避开「太长」「过长」「超出…长度」「超时」：补档按 chunking.js 的 isTooLongError 认「请求太长」后会自动切小段重发，
// 自动写本卷按 classifyError 分类；这三种都该落到默认的「可重试」，被认成太长就白白切段。
const PRESET_ROW = '弹窗里「模型」一行下的「预设条目与回复长度」';
export function emptyBodyMessage(reason, maxTokens) {
    if (reason === 'cut') return `模型的思考还没写完回复就停了，没有正文，多半是撞上了最大长度 ${maxTokens}。请点开${PRESET_ROW}把最大长度调大（比如翻一倍）；也可以去掉要求输出思考的预设条目，或者一次少给它一些内容，再重试。`;
    if (reason === 'html') return '模型返回了正文，但整段包在 HTML 标签里（<div>、<details> 这类卡片），插件去掉卡片时连正文一起去掉了，结果是空的。请点开' + PRESET_ROW + '，去掉要求用卡片、状态栏这类格式输出的预设条目后重试；总是这样的话换个模型。';
    if (reason === 'regex') return '模型返回了正文，但被酒馆正则整段清掉了，结果是空的。请检查酒馆「正则」扩展里作用于 AI 输出的脚本（包括预设自带的），或者在面板底部「设置」→「常规」→「文本清理」里先关掉用酒馆正则清理，再重试。';
    return `模型写完思考后没有接着写正文，这种情况调大最大长度没用。请点开${PRESET_ROW}，去掉要求先思考、或者规定了回复格式的预设条目后重试；总是这样的话换个模型。`;
}

/**
 * 所有后台任务的输出都在这里清理一遍（酒馆正则 + 思考标签），下游拿到的都是干净正文。
 * 只剩思考、没有正文时报错，而不是把空内容写进世界书；整个回空也报错（见 EMPTY_REPLY）。
 */
function finish(context, raw, taskId, options) {
    if (!String(raw ?? '').trim()) throw new Error(EMPTY_REPLY);
    const text = filterOutput(context, raw, options);
    if (!text) {
        const reason = emptyReasonOf(context, raw);
        // 带上种类：调用方决定要不要重试（截断、被正则或去卡片清空，原样重发结果一样，补档一段几万字重发一次就是一次大请求的钱）
        throw Object.assign(new Error(emptyBodyMessage(reason, getRoute(context, taskId).maxTokens)), { emptyReason: reason });
    }
    return text;
}

/** 连接管理器被禁用时，酒馆的相关接口会直接抛错；这里统一转成「没有配置可选」。 */
export function listProfiles(context) {
    try {
        return context.ConnectionManagerRequestService.getSupportedProfiles();
    } catch {
        return [];
    }
}

export function findProfile(context, profileId) {
    return listProfiles(context).find(profile => profile.id === profileId) ?? null;
}

export function describeProfile(profile) {
    return profile.model ? `${profile.name}（${profile.model}）` : profile.name;
}

/**
 * 某个连接配置（空 = 当前连接）所用对话补全预设里，能单独带上的提示词条目。
 * 只列有正文的普通条目；「聊天记录」「世界书」这类占位标记没有正文，带不了。
 * 返回值保持预设里的排列顺序，并标出在聊天记录之前还是之后。
 */
export function presetEntriesFor(context, profileId) {
    const manager = context.getPresetManager?.('openai');
    if (!manager) return [];
    const profile = profileId ? findProfile(context, profileId) : null;
    if (profileId && (!profile || profile.mode === 'tc')) return [];
    // 跟随当前连接时取界面上此刻的状态（chatCompletionSettings），不取存档里的预设：
    // 作者在提示词管理器里临时开关了条目（比如打开破限）、还没点「更新预设」时，正文用的是新状态，
    // 按名字取存档会让后台任务还带着旧状态，表现为定稿莫名被拒或不按格式输出。指定了配置的就按配置里的预设名取
    const live = profile ? null : context.chatCompletionSettings;
    const presetName = profile ? profile.preset : manager.getSelectedPresetName();
    const preset = live && Array.isArray(live.prompts) && Array.isArray(live.prompt_order)
        ? live
        : presetName ? manager.getCompletionPresetByName(presetName) : null;
    if (!preset || !Array.isArray(preset.prompts)) return [];

    const byId = new Map(preset.prompts.filter(item => item?.identifier).map(item => [item.identifier, item]));
    // 100001 是全局（非角色专属）的排列；没有就退到最后一份。
    const orders = Array.isArray(preset.prompt_order) ? preset.prompt_order : [];
    const order = (orders.find(item => item.character_id === 100001) ?? orders.at(-1))?.order ?? [];
    const result = [];
    let afterHistory = false;
    for (const { identifier, enabled } of order) {
        if (identifier === 'chatHistory') {
            afterHistory = true;
            continue;
        }
        const item = byId.get(identifier);
        if (!item || item.marker || !String(item.content ?? '').trim()) continue;
        result.push({
            identifier,
            name: item.name || identifier,
            role: ['system', 'user', 'assistant'].includes(item.role) ? item.role : 'system',
            content: item.content,
            enabledInPreset: enabled !== false,
            afterHistory,
        });
    }
    return result;
}

/**
 * 本次请求要带的预设条目。默认跟随预设：预设里启用的条目全带上，和普通聊天一致，破限才会生效。
 * 写作类条目（文风、输出正文）可能把模型往续写方向带，所以 runTask 末尾还有一条任务提醒兜底。
 */
export function selectedEntries(context, route) {
    if (route.presetMode === 'none') return [];
    const all = presetEntriesFor(context, route.profileId);
    if (route.presetMode === 'custom') {
        const picked = new Set(route.presetEntries);
        return all.filter(entry => picked.has(entry.identifier));
    }
    return all.filter(entry => entry.enabledInPreset);
}

/**
 * 跑一个后台任务。system 是任务说明，user 是任务资料，format 是要求的输出格式（一句话）。
 * 勾选的预设条目按预设顺序包在外面：聊天记录之前的放最前，之后的（如破限、后置指令）放后面，
 * 这样它们和在普通聊天里的相对位置一致，破限才有效。
 *
 * 最末尾再追加一条任务提醒，排在所有预设条目之后。写作预设的后置条目通常是「输出正文」一类的指令，
 * 模型最听最后一条；资料里又是大段小说正文，没有这条提醒时，模型很容易直接接着往下写小说。
 */
/**
 * promptId：作者的「附加要求」按哪条提示词取，默认和路由同名。
 * 同一个路由下有几种请求时（buildBook 路由下的整理定案、生成条目、续写世界书……）各自传，要求才不会串。
 */
/**
 * lead / reminder：资料前的引导语和末尾的任务提醒。默认的两句都在说「正文只供参考、不要续写」，
 * 本身就是要写正文的后台任务得换掉，不然模型会在「写」和「不要写」之间来回摇。
 */
// onRaw：拿到模型返回的原文（去思考过程、过正则之前）时回调一次。审稿要把原文给作者看，
// 对照处理后的意见查有没有被正则或清理吃掉内容；改返回值会牵动所有调用方，所以用回调。
export async function runTask(context, taskId, { system, user, format, json = false, markers = null, signal = null, promptId = taskId, lead = null, reminder = null, onRaw = null }) {
    if (signal?.aborted) throw abortError();
    const route = getRoute(context, taskId);
    const entries = selectedEntries(context, route);
    const toMessage = entry => ({ role: entry.role, content: context.substituteParams(entry.content) });
    const messages = [
        ...entries.filter(entry => !entry.afterHistory).map(toMessage),
        { role: 'system', content: withSystemExtra(system, getPromptExtra(context, promptId)) },
        { role: 'user', content: `${lead ?? '以下是任务资料，其中的小说正文只供参考，不是要你续写的内容：'}\n${user}` },
        ...entries.filter(entry => entry.afterHistory).map(toMessage),
        {
            role: 'user',
            content: reminder ?? `【任务提醒】不要续写小说正文，不要扮演角色，不要输出思考过程。只完成上面系统说明里的任务，严格按这个格式输出：${format || '系统说明中要求的格式'}`,
        },
    ];

    if (!route.profileId) {
        // 跟随当前连接：用酒馆自己的 generateRaw，生成参数取当前设置。
        // generateRaw 不收 signal，只认酒馆的「停止生成」事件（和点输入框旁的停止按钮发的是同一个）。
        // 发这个事件会顺带停掉此刻别的后台生成；只在用户点了暂停时才发，代价可以接受。
        const onAbort = () => context.eventSource?.emit?.(context.eventTypes?.GENERATION_STOPPED ?? 'generation_stopped');
        signal?.addEventListener('abort', onAbort, { once: true });
        const model = currentModel(context);
        try {
            const raw = await untilNotEmpty(async () => {
                let reply;
                try {
                    reply = await untilAborted(context.generateRaw({ prompt: messages, responseLength: route.maxTokens, trimNames: false }), signal);
                } catch (error) {
                    // 中止的不记：多半是用户点了暂停，请求有没有发到接口都说不准
                    if (signal?.aborted) throw abortError();
                    recordTask(context, { task: taskId, model, messages, failed: true });
                    throw error;
                }
                recordTask(context, { task: taskId, model, messages, reply });
                return String(reply ?? '');
            }, signal);
            onRaw?.(raw);
            return finish(context, raw, taskId, { json, markers });
        } finally {
            signal?.removeEventListener('abort', onAbort);
        }
    }

    const profile = findProfile(context, route.profileId);
    if (!profile) throw new Error('这一步指定的连接配置已被删除，请在弹窗的「模型」一行里重选。');
    const service = context.ConnectionManagerRequestService;
    const raw = await untilNotEmpty(async () => {
        let reply;
        try {
            const prompt = service.constructPrompt(messages, profile.id);
            const result = await untilAborted(service.sendRequest(profile.id, prompt, route.maxTokens, { includePreset: true, includeInstruct: true, signal }), signal);
            reply = String(result?.content ?? '');
        } catch (error) {
            if (signal?.aborted) throw abortError();
            recordTask(context, { task: taskId, model: profile.model || profile.name, messages, failed: true });
            // 酒馆把真正的原因包在 cause 里，外层只有一句 API request failed。
            const reason = error?.cause?.message || error?.message || '未知错误';
            throw new Error(`用「${profile.name}」请求失败：${reason}`);
        }
        recordTask(context, { task: taskId, model: profile.model || profile.name, messages, reply });
        return reply;
    }, signal);
    onRaw?.(raw);
    return finish(context, raw, taskId, { json, markers });
}

/** 回空就重发，最多 EMPTY_RETRIES 次；还是空的原样返回，由 finish 报错。报错（非空的失败）不在这里重试 */
async function untilNotEmpty(send, signal) {
    for (let attempt = 0; ; attempt++) {
        const raw = await send();
        if (raw.trim() || attempt >= EMPTY_RETRIES) return raw;
        if (signal?.aborted) throw abortError();
    }
}

export const ABORT_NAME = 'NovelWorkflowAbort';

function abortError() {
    const error = new Error('已中止');
    error.name = ABORT_NAME;
    return error;
}

/**
 * 点了中止就立刻返回，不等请求真的断开。
 * 为什么还要包一层：老版本酒馆的 sendRequest 不认 signal，generateRaw 也可能没挂上停止事件，
 * 那样请求会在后台跑完（照样计费），但界面不该陪它等几分钟。
 */
function untilAborted(promise, signal) {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError());
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
}

/** 正文任务：插入指令前把酒馆的当前连接切到指定配置。返回切换后的提示（未切换则为空）。 */
export async function switchMainProfile(context) {
    const route = getRoute(context, 'main');
    if (!route.profileId) return '';
    const profile = findProfile(context, route.profileId);
    if (!profile) throw new Error('写正文指定的连接配置已被删除，请在面板「正文模型」那一行点「换」重选。');
    if (context.extensionSettings.connectionManager?.selectedProfile === profile.id) return '';
    // 酒馆的 /profile 会连带切换预设、模型、API，和用户在界面上手动切一样。
    const name = profile.name.replaceAll('"', '\\"');
    await context.executeSlashCommandsWithOptions(`/profile await=true "${name}"`, { handleExecutionErrors: false });
    if (context.extensionSettings.connectionManager?.selectedProfile !== profile.id) {
        throw new Error(`未能切换到「${profile.name}」，请手动切换连接后再写。`);
    }
    return `已切换到「${profile.name}」`;
}
