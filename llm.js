// 插件后台调 AI 的唯一入口：按任务查设置，决定走哪个连接配置、带哪些预设条目。
import { backgroundStream, getRoute } from './settings.js';
import { getPromptExtra, withSystemExtra } from './prompt-extras.js';
import { emptyReasonOf, filterOutput } from './textfilter.js';
import { createWaitClock } from './autopilot-logic.js';
import { streamCurrentConnection } from './st-api.js';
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

const taskLead = lead => lead ?? '以下是任务资料，其中的小说正文只供参考，不是要你续写的内容：';
const taskReminder = (reminder, format) => reminder ?? `【任务提醒】不要续写小说正文，不要扮演角色，不要输出思考过程。只完成上面系统说明里的任务，严格按这个格式输出：${format || '系统说明中要求的格式'}`;

/**
 * 同一个任务拼成一段文字，给作者复制到别的对话里自己发。和 runTask 用同一份说明、附加要求、引导语和提醒：
 * 贴回来的回复走的是同一个解析器，两边要求的格式必须一样。预设条目不带，那个对话的预设自己会带。
 */
export function taskPromptText(context, taskId, { system, user, format, promptId = taskId, lead = null, reminder = null }) {
    return [
        withSystemExtra(system, getPromptExtra(context, promptId)),
        `${taskLead(lead)}\n${user}`,
        taskReminder(reminder, format),
    ].join('\n\n');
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
// onProgress：流式时每收到一段回调一次，自动写本卷靠它知道模型还在写、不算等太久。非流式不会调。
// onResend：没等调用方要求就自动重发时回调一次，参数是一句说明。自动写本卷写进运行记录，不然多花的一次请求没人知道。
export async function runTask(context, taskId, { system, user, format, json = false, markers = null, signal = null, promptId = taskId, lead = null, reminder = null, onRaw = null, onProgress = null, onResend = null }) {
    if (signal?.aborted) throw abortError();
    const route = getRoute(context, taskId);
    const entries = selectedEntries(context, route);
    const toMessage = entry => ({ role: entry.role, content: context.substituteParams(entry.content) });
    const messages = [
        ...entries.filter(entry => !entry.afterHistory).map(toMessage),
        { role: 'system', content: withSystemExtra(system, getPromptExtra(context, promptId)) },
        { role: 'user', content: `${taskLead(lead)}\n${user}` },
        ...entries.filter(entry => entry.afterHistory).map(toMessage),
        {
            role: 'user',
            content: taskReminder(reminder, format),
        },
    ];

    const shared = { context, taskId, messages, signal, onResend };
    if (!route.profileId) {
        // 跟随当前连接：生成参数取当前设置。流式见 streamCurrentConnection；非流式用酒馆自己的 generateRaw，
        // 它不收 signal，只认酒馆的「停止生成」事件（和点输入框旁的停止按钮发的是同一个）。
        // 发这个事件会顺带停掉此刻别的后台生成；只在用户点了暂停时才发，代价可以接受。流式收 signal，不用发。
        const raw = await request({
            ...shared,
            model: currentModel(context),
            stream: () => readStream(own => streamCurrentConnection(context, { messages, maxTokens: route.maxTokens, signal: own }), signal, onProgress),
            plain: async () => {
                const onAbort = () => context.eventSource?.emit?.(context.eventTypes?.GENERATION_STOPPED ?? 'generation_stopped');
                signal?.addEventListener('abort', onAbort, { once: true });
                try {
                    return await untilAborted(context.generateRaw({ prompt: messages, responseLength: route.maxTokens, trimNames: false }), signal);
                } finally {
                    signal?.removeEventListener('abort', onAbort);
                }
            },
        });
        onRaw?.(raw);
        return finish(context, raw, taskId, { json, markers });
    }

    const profile = findProfile(context, route.profileId);
    if (!profile) throw new Error('这一步指定的连接配置已被删除，请在弹窗的「模型」一行里重选。');
    const service = context.ConnectionManagerRequestService;
    const send = async (stream, own) => {
        // 1.14 没有 constructPrompt：那时排版在 sendRequest 里面做，消息数组直接交给它就行。
        // 新版拆成了两步，文本补全接口得先排好版再发，所以有这个函数时必须先调
        const prompt = typeof service.constructPrompt === 'function' ? service.constructPrompt(messages, profile.id) : messages;
        return service.sendRequest(profile.id, prompt, route.maxTokens, { includePreset: true, includeInstruct: true, signal: own, stream });
    };
    const raw = await request({
        ...shared,
        model: profile.model || profile.name,
        stream: () => readStream(own => send(true, own), signal, onProgress),
        plain: async () => (await untilAborted(send(false, signal), signal))?.content,
        explain: error => new Error(`用「${profile.name}」请求失败：${reasonOf(error)}`),
    });
    onRaw?.(raw);
    return finish(context, raw, taskId, { json, markers });
}

/** 酒馆把真正的原因包在 cause 里，外层只有一句 API request failed。 */
function reasonOf(error) {
    return error?.cause?.message || error?.message || '未知错误';
}

/**
 * 发请求，必要时重发。两种情况自动重发，其余报错原样抛，由调用方决定：
 * - 回空：最多 EMPTY_RETRIES 次；还是空的原样返回，由 finish 报错。
 * - 流式没走通（见 streamFailed）：改用非流式再发一次。
 * 流式发过一次不成，后面一律用非流式：流式时接口在数据流里夹带的报错会被酒馆吞掉，表现就是回空，
 * 只有非流式才看得到真正的原因；中转站的流式格式不对时也是这样，再流式重发还是空的。
 */
async function request({ context, taskId, model, messages, signal, onResend, stream, plain, explain = error => error }) {
    let streaming = backgroundStream(context);
    let empties = 0;
    for (;;) {
        let reply;
        try {
            reply = await (streaming ? stream() : plain());
        } catch (error) {
            // 中止的不记：多半是用户点了暂停，请求有没有发到接口都说不准
            if (signal?.aborted) throw abortError();
            recordTask(context, { task: taskId, model, messages, failed: true });
            if (!streaming || !streamFailed(error)) throw explain(error);
            streaming = false;
            onResend?.(`流式请求没走通（${reasonOf(error)}），改用非流式重发了一次`);
            continue;
        }
        if (signal?.aborted) throw abortError();
        // 这个连接做不到流式（文本补全接口、太旧的酒馆），请求还没发出去，直接改用非流式
        if (streaming && reply === null) {
            streaming = false;
            continue;
        }
        reply = String(reply ?? '');
        recordTask(context, { task: taskId, model, messages, reply });
        if (reply.trim() || empties >= EMPTY_RETRIES) return reply;
        empties++;
        onResend?.(`模型返回了空内容，${streaming ? '改用非流式' : ''}自动重发了一次`);
        streaming = false;
    }
}

/**
 * 流式报的错值不值得改用非流式再试：
 * - 接口直接拒绝（酒馆只给一句「Got response status 400」，原因被它丢了）：非流式能拿到原因，也可能就是接口不支持流式；
 * - 数据格式解析不了：中转站的流式有毛病。
 * 网关一类的状态码不算：模型多半已经在写了，再发一次是白付一次钱，还得从头等。连接中断同理。
 */
function streamFailed(error) {
    const cause = error?.cause ?? error;
    if (cause?.name === 'SyntaxError') return true;
    const status = Number(String(cause?.message ?? '').match(/response status (\d{3})/)?.[1]);
    return Boolean(status) && ![502, 504].includes(status) && !(status >= 520 && status < 530);
}

// 正文已经开始写了、却这么久没有新内容，就当断了。接口写到一半断开时，酒馆服务器不会告诉浏览器（1.14、1.19 都是），
// 非流式会马上报错，流式却会一直挂着；手动点的弹窗没有别的时限，不拦的话只能刷新页面。
// 还没出正文时不拦：有的模型先想好几分钟，那段时间本来就没有数据
const STALL_MS = 3 * 60 * 1000;
export const STALLED = '回复写到一半停住了，3 分钟没有新内容，多半是接口那边断开了，请重试';

/**
 * 把流式回复收完，返回全文；open(signal) 给出 null 表示这个连接做不到流式。
 * 每等一段都看着中止信号：老版本酒馆不一定把信号传到底。
 */
async function readStream(open, signal, onProgress) {
    const own = new AbortController();
    const onAbort = () => own.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timer = null;
    try {
        const result = await untilAborted(open(own.signal), signal);
        if (result === null) return null;
        // 不认 stream 参数的老版本会直接给出完整回复
        if (typeof result !== 'function') return result?.content ?? '';
        onProgress?.();
        const chunks = result();
        let text = '';
        // 借自动写本卷的表：页面被浏览器冻结过的话，醒来会多等一会儿，不会一睁眼就判成断了
        const clock = createWaitClock({ limit: STALL_MS, now: Date.now() });
        const stalled = new Promise((_, reject) => {
            timer = setInterval(() => {
                if (!text) clock.touch(Date.now());
                if (!clock.check(Date.now())) return;
                reject(new Error(STALLED));
                // 不断开的话，放弃了的请求还占着浏览器的连接
                own.abort();
            }, 5000);
        });
        stalled.catch(() => {});
        for (;;) {
            const { done, value } = await untilAborted(Promise.race([chunks.next(), stalled]), signal);
            if (done) return text;
            // 每段给的是到目前为止的全文，不是增量。只在思考时 text 是空的，也算有动静
            text = value?.text ?? text;
            clock.touch(Date.now());
            onProgress?.();
        }
    } finally {
        clearInterval(timer);
        signal?.removeEventListener('abort', onAbort);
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
