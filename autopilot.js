// 自动写本卷：按本卷大纲一章接一章地「写正文 →（审稿 → 按意见改一轮）→ 定稿」，写到指定章或本卷最后一章停，不自动收卷。
//
// 每一步都和手动点按钮走同一套代码：写正文用同一条写本章指令（发进聊天，走酒馆自己的生成，预设、破限、注入照常生效）；
// 审稿用 review.js 的 runReview；定稿用 finalize.js 的 requestState / requestLore / writeFinalize，
// 撤销记录、隐藏旧章节和手动定稿完全一样，跑完发现哪章不对，可以用「回退到第 N 章」退回去。
//
// 定下的规则：条目全部写入（依据对不上的也写，只在记录里标出来）；字数不管；
// 模型请求类的问题自动重试，连续出错到弹窗里设的次数（默认 10）停止；认得出重试也没用的报错（key 无效、提示词被拦截、
// 每日额度用完……，见 autopilot-logic.js 的 classifyError）直接停；其他问题（切了对话、世界书读写失败、剧情状态被别处改过）也直接停。
//
// 每一轮都按「对话里现在是什么样」决定下一步（下一张没定稿的卡、它有没有正文、审过没有），不记「做到第几步」：
// 中途停下、刷新页面、甚至手动补写了一章，再点开始都能接着跑。
import { isSendPress } from './st-api.js';
import { assertSameChat, chapterFromHeading, findState, readBook, activeBook } from './world-state.js';
import { VOLUME_KEY, applyInjection, chapterLabel, chapterTexts, formatCard, nextCard, readVolume, unfinalized, withLengthSamples, writeVolume } from './volume.js';
import { needsRewrite, raiseFactor, readCalibration } from './length-calibration.js';
import { latestChapterReply, messageText, textReader } from './textfilter.js';
import { buildLoreRequest, parseLoreResponse } from './lore.js';
import { parseStateReply, requestLore, requestState, writeFinalize } from './finalize.js';
import { runReview } from './review.js';
import { revisionPrompt } from './discussion.js';
import { checkEvidence, futureEchoes } from './evidence.js';
import { cardWords, countChars } from './wordcount.js';
import { finalizeEvery, getLimit, getSettings, lengthCalibrationOn } from './settings.js';
import { getPromptExtra, withChatExtra } from './prompt-extras.js';
import { ABORT_NAME } from './llm.js';
import { buildRoutePicker } from './route-picker.js';
import { keepAliveState, onKeepAliveChange, startKeepAlive, stopKeepAlive } from './keepalive.js';
import { notificationSupport, notifyDone, prepareNotify } from './notify.js';
import {
    MAX_ERRORS, MAX_ERRORS_RANGE, MIN_REPLY_CHARS, QUOTA_STRIKES, REVIEW_LOG_LIMIT, RUN_KEY, SAVE_MS, TIMEOUT_STRIKES, VERDICT_LABELS, WAIT_MINUTES, WAIT_MINUTES_RANGE,
    appendLog, appendReviewLog, clampMaxErrors, clampWaitMinutes, classifyError, createWaitClock, describeReply, dropEchoLines,
    hasIssues, looksLikeReview, parseVerdict, pendingStillOurs, quotaDelay, readRun, retryDelay, reviewFits, revisedFits, sentKey, streamBreakReason, textKey,
} from './autopilot-logic.js';

const STOP_NAME = 'NovelAutopilotStop';

/**
 * 模型那一侧的问题：重试能解决的（请求失败、回空、格式不对、截断、没写章号标题）。
 * kind = quota 是限流，timeout 是等太久没有回复，resend 是作者点了「重发这一步」；
 * wait 是报错里写的建议等待秒数；label 是分类名，写进运行记录。
 */
class RetryableError extends Error {
    constructor(message, { kind = 'retry', wait = null, label = '' } = {}) {
        super(message);
        this.kind = kind;
        this.wait = wait;
        this.label = label;
    }
}

/**
 * 收集这段时间酒馆弹出的报错提示。酒馆处理 Gemini 等接口的报错时，抛出来的错误常常只有一句
 * 「Got response status 500」（它自己解析报错的 try 把异常吞了），真正的原因只在右上角的报错提示里。
 * 几个请求同时进行时（定稿的两部分是并行的）共用一个钩子，最后一个结束时才还原，不会互相覆盖。
 */
const toastSinks = new Set();
let realToastError = null;

export function captureToasts() {
    const toastr = globalThis.toastr;
    if (!toastr || typeof toastr.error !== 'function') return () => [];
    if (!toastSinks.size) {
        realToastError = toastr.error;
        toastr.error = function (message, title, ...rest) {
            for (const sink of toastSinks) sink.push([title, message].filter(Boolean).map(String).join('：'));
            return realToastError.call(this, message, title, ...rest);
        };
    }
    const texts = [];
    toastSinks.add(texts);
    let released = false;
    return () => {
        if (!released) {
            released = true;
            toastSinks.delete(texts);
            if (!toastSinks.size && realToastError) {
                toastr.error = realToastError;
                realToastError = null;
            }
        }
        return texts;
    };
}

/**
 * 记住这段时间最后一个打印到控制台的错误对象。流式写到一半出错时，酒馆只 console.error 一下就当没事，
 * 不抛错也不弹提示，除了控制台没有别的地方能知道原因。原来的打印照常进行。
 */
function captureConsoleError() {
    const real = console.error;
    let last = null;
    const hook = function (...args) {
        last = args.find(item => item instanceof Error) ?? last;
        return real.apply(this, args);
    };
    console.error = hook;
    return {
        last: () => last,
        // 中间又有别人包了一层的话不能还原，会把它的那层拆掉；留着只是多转一次手
        release: () => { if (console.error === hook) console.error = real; },
    };
}

/** 把报错原文（加上同时弹出的提示）分类：重试没用的直接抛普通错误让循环停下，其余抛可重试的。
 * received（实际收到的内容）只附在后面、不参与分类：小说正文里写到「令牌已过期」会被当成接口报错直接停下 */
function modelError(message, toasts = [], received = '') {
    const full = [message, ...toasts].filter(Boolean).join('\n');
    const type = classifyError(full);
    // 提示里的原文可能很长（带着文档链接），记录里留前面一段就够看出是什么错
    const detail = full.replace(/\s+/g, ' ').trim().slice(0, 200).replace(/[。.！!？?\s]+$/, '');
    if (type.kind === 'fatal') return new Error(`${type.label}，重试也没用：${detail}。${type.advice}`);
    // 有报错提示时记提示原文：只写「Got response status 429」看不出是什么错
    return new RetryableError(`${toasts.length ? detail : message || detail}${received ? `。${received}` : ''}`, { kind: type.kind, wait: type.kind === 'quota' ? quotaDelay(full) : null, label: type.label });
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 等酒馆存东西、切连接，最多等 ms。到点抛普通错误让自动写作停下，不重试：
 * 不知道服务器那边写成了没有，重来一遍可能把同一章的变化叠两次。
 * 连接悄悄断掉时这些请求和模型请求一样会永远没有结果，不设时限就一直停在那里，也不提醒作者。
 */
function within(work, message, ms = SAVE_MS) {
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
    return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const SAVE_STUCK = '酒馆保存对话一直没有结果，多半是和酒馆服务器的连接断了。请刷新页面，再点「开始」接着跑（写好的正文会接着用，写到一半的会清掉重来）';
const SWITCH_STUCK = '切换写正文用的连接一直没有结果。请刷新页面，确认顶部「API 连接」能连上，再点「开始」';

function stopError() {
    const error = new Error('已停止');
    error.name = STOP_NAME;
    return error;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * deps 由 index.js 传进来（这些函数在 index.js 里，autopilot 不反过来引用它，免得循环依赖）：
 * - buildInstruction(volume, card)：写本章指令（和点「写本章」插进输入框的完全一样）
 * - prepareMain(text)：按设置加「附带定稿资料」的钩子、切到写正文用的连接；切换失败要抛错
 * - assertWritable(context)：回退过的旧对话、被合并作废的旧卷不能写
 * - onChange()：刷新面板状态
 * - setProgress(text | null)：输入框上方的进度按钮
 */
const MANUAL_STOP = '已手动停止';
const SWITCH_STOP = '切换了对话，已停止';
// 这两种是作者自己的操作引起的，人就在跟前，不用提醒
const ST_STOP = '在酒馆里点了停止生成，自动写作也停下了';
const USER_STOPS = new Set([MANUAL_STOP, SWITCH_STOP, ST_STOP]);

export function createAutopilot({ getContext, notice, buildInstruction, prepareMain, assertWritable, onChange, setProgress, isLight = () => false }) {
    let running = false;
    let controller = null;
    let stopReason = '';
    let target = null;
    let run = null;
    let phase = '';
    let mainBusy = false;
    // 定稿两部分一成一败时，成功的那部分留着，重试只补失败的那部分（和定稿弹窗的「只重试这部分」一个道理）
    let finalizeCache = null;
    const listeners = new Set();

    // 正在等的东西（模型回复、出错后的间隔）。作者点「重发这一步」时逐个叫停；空的说明现在没有能重发的
    const waits = new Set();

    const signal = () => controller?.signal;
    const changed = () => listeners.forEach(listener => listener());
    const waitLimit = () => clampWaitMinutes(getSettings(getContext()).autopilotWaitMinutes) * 60 * 1000;

    let stage = { card: null, text: '', at: 0, minutes: 0 };

    function setPhase(card, text) {
        stage = { card, text, at: Date.now(), minutes: 0 };
        showPhase();
    }

    /** 等了几分钟写在进度上：不写的话，正常的慢和卡住了看起来一模一样 */
    function showPhase() {
        const { card, text, minutes } = stage;
        phase = `第 ${card.number} 章 · ${text}${minutes ? `（已经 ${minutes} 分钟）` : ''}`;
        setProgress(`自动 第${card.number}/${run.until}章·${text}${minutes ? ` ${minutes}分` : ''}`);
        changed();
    }

    /** 分钟数变了才重画：弹窗每次重画都会把运行记录整块换掉 */
    function tickPhase() {
        if (!stage.card) return;
        const minutes = Math.floor((Date.now() - stage.at) / 60000);
        if (minutes === stage.minutes) return;
        stage.minutes = minutes;
        showPhase();
    }

    /**
     * 等 work 结束，同时看表。返回为什么不等了：'done' 结束了（成功失败都算）/ 'stopped' 自动写作被停止 /
     * 'resend' 作者点了重发 / 'interrupted' 作者点了酒馆的停止键 / 其余见 createWaitClock。
     * 用定时看表而不是一个长定时器：页面被冻结时定时器也停着，醒来要按真实过去的时间算。
     */
    function watch(work, clock, onWait = () => {}) {
        return new Promise(resolve => {
            const finish = why => {
                clearInterval(timer);
                waits.delete(skip);
                signal()?.removeEventListener('abort', onAbort);
                resolve(why);
                changed();
            };
            // 点「重发」时正文其实已经收全了：不能删掉重写，只跳过没结束的收尾（由表来判断）
            const skip = () => {
                const why = clock.skip();
                if (why) finish(why);
            };
            const onAbort = () => finish('stopped');
            const timer = setInterval(() => {
                const why = clock.check(Date.now());
                if (why) finish(why);
            }, 2000);
            waits.add(skip);
            onWait(finish);
            if (signal()?.aborted) return onAbort();
            signal()?.addEventListener('abort', onAbort, { once: true });
            work.then(() => finish('done'), () => finish('done'));
            changed();
        });
    }

    /** 没等到回复：超时的算一次出错，作者点的重发不算 */
    function waitError(why) {
        if (why === 'resend') return new RetryableError('按你的要求重发这一步', { kind: 'resend' });
        const minutes = Math.round(waitLimit() / 60000);
        return new RetryableError(`等了 ${minutes} 分钟没有收到回复，放弃这次请求重发。接口后台要是显示已经返回了，就是浏览器和酒馆服务器之间的连接断了`, { kind: 'timeout', label: '等太久' });
    }

    async function saveRun(patch = {}) {
        if (stageRun(patch)) await within(getContext().saveMetadata(), SAVE_STUCK);
    }

    /**
     * 只改运行记录（内存和对话元数据），不保存：跟着紧接着必然发生的那次保存一起落盘。
     * 每次 saveMetadata 都要把整个卷对话（几 MB）上传一遍，以前一章下来插件自己要存十来次。
     * 用在两种地方：酒馆马上会自己存（发消息时酒馆先存一次对话，1.14、1.19 都是），或者下一步插件本来就要存。
     * 返回这次是不是写进了目标对话（切走了对话就只改内存）
     */
    function stageRun(patch = {}) {
        run = { ...run, ...patch };
        const context = getContext();
        // 切走了对话就不往别的对话里写运行记录
        const here = Boolean(target && activeBook(context)?.chatId === target.chatId);
        if (here) context.updateChatMetadata({ [RUN_KEY]: run });
        changed();
        return here;
    }

    /**
     * 运行记录只改内存，跟下一次 saveRun 一起存：每次 saveMetadata 都要把整个聊天上传一遍，
     * 一章写下来记十来条，卷写到后半手机上每章要传几十 MB。停下时 lastStop 那次保存会把它带上。
     */
    async function log(text, tone = '', chapter = null) {
        run = { ...run, log: appendLog(run.log, { text, tone, chapter }) };
        changed();
    }

    function sleep(seconds) {
        return new Promise((resolve, reject) => {
            const done = () => {
                clearTimeout(timer);
                waits.delete(done);
                resolve();
                changed();
            };
            const timer = setTimeout(done, seconds * 1000);
            waits.add(done);
            changed();
            signal()?.addEventListener('abort', () => {
                clearTimeout(timer);
                waits.delete(done);
                reject(stopError());
            }, { once: true });
        });
    }

    /** 停止生成后酒馆要过一会儿才解锁；没解锁就删消息、发下一条，会被它当成「正在生成」拒掉。 */
    async function waitIdle() {
        for (let i = 0; i < 75 && isSendPress(); i++) await new Promise(resolve => setTimeout(resolve, 200));
    }

    /** 删到只剩 length 条：失败或停下时，把这一步发出去的指令和半截回复一起撤掉，下次从干净的状态重发。 */
    async function trimTo(length) {
        const context = getContext();
        // 切走了对话就一条都不能删：这时的 chat 是别的对话。留下的半截由 pending 记着，回到这个对话再开始时清理
        if (activeBook(context)?.chatId !== target?.chatId) return 0;
        let removed = 0;
        while (context.chat.length > length && removed < 20) {
            await context.deleteLastMessage();
            removed++;
        }
        if (removed) await within(context.saveChat(), SAVE_STUCK);
        return removed;
    }

    /**
     * 包住一次后台模型调用：被停止就转成停止，其余错误都算模型那一侧的、可以重试。
     * call 收到的三样都要传给请求（runTask 的同名参数）：
     * - signal 只管这一次：停止、等太久、点重发都会中止它。不传的话，放弃了的请求还占着浏览器的连接
     *   （浏览器对同一个网站最多开 6 个，攒满了后面的请求全都发不出去）；
     * - onProgress：流式又来了一段，重新计时。不传的话，写得久的回复会被当成等太久；
     * - onResend：runTask 自己重发了一次。写进记录，不然作者只看到接口后台多了一次请求。
     */
    async function model(name, call) {
        const release = captureToasts();
        const own = new AbortController();
        try {
            const clock = createWaitClock({ limit: waitLimit(), now: Date.now() });
            const chapter = stage.card?.number ?? null;
            const work = call({
                signal: own.signal,
                onProgress: () => clock.touch(Date.now()),
                onResend: text => void log(`${name}：${text}`, 'warn', chapter),
            });
            const why = await watch(work, clock);
            if (why !== 'done') {
                own.abort();
                work.catch(() => {});
                throw why === 'stopped' ? stopError() : waitError(why);
            }
            return await work;
        } catch (error) {
            if (error?.name === STOP_NAME) throw error;
            if (signal()?.aborted || error?.name === ABORT_NAME) throw stopError();
            if (error instanceof RetryableError) throw error;
            throw modelError(error?.message || String(error), release());
        } finally {
            release();
        }
    }

    function checkReply(context, number, baseLength) {
        const reply = latestChapterReply(context, number);
        if (!reply || reply.index < baseLength) {
            const last = context.chat.slice(baseLength).findLast(message => !message.is_user && !message.is_system);
            if (!last) return { reason: '模型没有回复' };
            const received = describeReply({ raw: last.mes, visible: messageText(context, last), reasoning: last.extra?.reasoning });
            // 写错了章号和根本认不出章号是两回事：前者是模型跑偏了章，后者多半是回的不是正文（拒绝、报错、只写了说明）
            const other = latestChapterReply(context);
            if (other && other.index >= baseLength) return { reason: `回复写成了第 ${other.number} 章，不是第 ${number} 章` };
            return { reason: `回复开头认不出第 ${number} 章的章号标题，看起来不是一章正文（可能是拒绝、报错或说明文字）`, received };
        }
        const count = countChars(reply.text);
        if (count < MIN_REPLY_CHARS) return { reason: `回复只有 ${count} 字，不像一章正文（可能被拦截或中途断了）`, received: describeReply({ raw: reply.text, visible: reply.text }) };
        return { reply, count };
    }

    /**
     * 把一条指令发进聊天并等它生成完。用酒馆自己的 generate：和用户按发送键一样，预设、世界书、本卷注入全都照常带上。
     * 不合格（没回、回错章、太短）就把这一步发的指令和回复一起删掉再抛可重试的错，下一轮从头重发，不在半截上接着补。
     */
    async function sendAndCheck(kind, card, text) {
        const context = getContext();
        const composer = document.getElementById('send_textarea');
        if (!composer) throw new Error('找不到酒馆的输入框。');
        // 酒馆没连上接口时 generate 直接返回、什么都不发，只会表现成「模型没有回复」，这里先说清楚
        if (context.onlineStatus === 'no_connection') throw new RetryableError('酒馆显示没有连接到接口（顶部「API 连接」里点连接，或切一次连接配置）');
        const baseLength = context.chat.length;
        // 不单独存：酒馆把这条指令作为用户消息发出去时会先存一次对话，pending 跟着它落盘。
        // 刷新页面、断线时磁盘上照样有 pending，recoverPending 照常清理半截；没发出去就失败的，下面各分支会清掉并保存
        stageRun({ pending: { kind, chapter: card.number, baseLength, sent: sentKey(text) } });
        let failure = null;
        // 生成中途被停下、但不是自动写作自己停的：多半是作者点了酒馆输入框旁的停止键。
        // 这时聊天里留着半截正文，开头有章号、也过了 200 字，不拦的话会被当成完整一章拿去审稿、定稿
        let interrupted = false;
        let gaveUp = false;
        let endWait = null;
        const onStopped = () => {
            if (signal()?.aborted || gaveUp) return;
            interrupted = true;
            endWait?.('interrupted');
        };
        const { eventSource, eventTypes } = context;
        // generate 要等正文收全、别的扩展处理完、对话存好才返回，哪一段都可能卡住，靠这几个事件知道走到了哪一段。
        // 收全的那一下要排在最前面听：酒馆逐个等监听器，前面有扩展卡住的话后面的收不到；画完的那一下反过来，排在最后才说明扩展都处理完了
        const clock = createWaitClock({ limit: waitLimit(), now: Date.now() });
        const isReply = id => Number(id) >= baseLength && !getContext().chat[id]?.is_user;
        let streamed = false;
        let swallowed = null;
        const errors = captureConsoleError();
        const watched = [
            ['GENERATION_STOPPED', 'on', onStopped],
            ['GENERATION_STARTED', 'on', (type, _options, dryRun) => { if (!dryRun && type !== 'quiet') clock.restart(Date.now()); }],
            ['STREAM_TOKEN_RECEIVED', 'on', () => {
                streamed = true;
                clock.touch(Date.now());
            }],
            ['MESSAGE_RECEIVED', 'makeFirst', id => {
                if (!isReply(id)) return;
                clock.receive(Date.now());
                // 流式出错时酒馆打印完错误紧接着就发这个事件，趁现在取：晚了会被别的扩展处理消息时的报错盖掉
                swallowed = errors.last();
            }],
            ['CHARACTER_MESSAGE_RENDERED', 'makeLast', id => { if (isReply(id)) clock.rendered(Date.now()); }],
        ].filter(([name]) => eventTypes?.[name]);
        for (const [name, how, listener] of watched) (eventSource[how] ?? eventSource.on).call(eventSource, eventTypes[name], listener);
        let why = 'done';
        mainBusy = true;
        const release = captureToasts();
        try {
            composer.value = text;
            composer.dispatchEvent(new Event('input', { bubbles: true }));
            const generation = Promise.resolve(context.generate('normal'));
            why = await watch(generation, clock, finish => { endWait = finish; });
            if (why === 'done') {
                const result = await generation;
                // 流式写到一半连接断了，酒馆只在控制台记一笔，不抛错，返回值是空的；正常写完返回的是正文
                if (streamed && result === undefined && !interrupted && !signal()?.aborted) failure = new Error(streamBreakReason(swallowed));
            } else {
                generation.catch(() => {});
                if (why === 'timeout' || why === 'resend') {
                    gaveUp = true;
                    context.stopGeneration();
                }
                // 停下以后酒馆还要收尾（把半截写进聊天、存一次），等它做完再删消息；它自己卡住了就不陪它
                if (why !== 'settled' && why !== 'save') await Promise.race([generation.catch(() => {}), delay(15000)]);
            }
        } catch (error) {
            failure = error;
        } finally {
            for (const [name, , listener] of watched) eventSource.removeListener(eventTypes[name], listener);
            mainBusy = false;
            release();
            errors.release();
            // 没发出去的时候指令会留在输入框里；不清掉的话，下次重发或用户手动发消息都会把它带上
            composer.value = '';
            composer.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (signal()?.aborted) {
            await waitIdle();
            await trimTo(baseLength);
            await saveRun({ pending: null });
            throw stopError();
        }
        if (interrupted) {
            await waitIdle();
            await trimTo(baseLength);
            await saveRun({ pending: null });
            stopReason = ST_STOP;
            throw stopError();
        }
        if (gaveUp) {
            await waitIdle();
            await trimTo(baseLength);
            await saveRun({ pending: null });
            throw waitError(why);
        }
        // 正文已经在聊天里、但对话没存上：接着定稿的话，世界书写了、进度却存不下来，刷新后会把同一章再定稿一遍。
        // 只能停下；pending 留着不清，刷新后按磁盘上有没有这一章决定接着用还是重写
        if (why === 'save') throw new Error(SAVE_STUCK);
        if (why === 'settled') await log('正文已经收全，但别的扩展处理这条消息一直没结束，不等它了，接着往下走', 'warn', card.number);
        const result = checkReply(getContext(), card.number, baseLength);
        // 生成报了错（断网、接口中途出错）：就算聊天里已经有一段带章号的文字，也是半截，删掉重写，不拿去定稿
        if (!result.reply || failure) {
            await waitIdle();
            await trimTo(baseLength);
            await saveRun({ pending: null });
            const reason = failure ? `生成失败${result.reply ? '（已经写出来的半截删掉了）' : ''}：${failure?.message || failure?.error?.message || '酒馆报错'}` : result.reason;
            throw modelError(reason, release(), failure ? '' : result.received);
        }
        // 成功了只在内存里清掉，下一次保存（审稿记录、定稿）一起落盘。刷新页面落在这中间时磁盘上还留着 pending：
        // recoverPending 先 checkReply，回复合格就只清记录、不删消息，结果一样
        stageRun({ pending: null });
        return result;
    }

    /** 上次停在一次发送的半路（刷新了页面、断线）：回复合格就留着，不合格就删掉那一步发的消息。 */
    async function recoverPending(context) {
        const pending = run.pending;
        if (!pending) return;
        if (context.chat.length > pending.baseLength && !checkReply(context, pending.chapter, pending.baseLength).reply) {
            if (pendingStillOurs(context.chat, pending)) {
                await trimTo(pending.baseLength);
                await log(`第 ${pending.chapter} 章上次${pending.kind === 'write' ? '写' : '改'}到一半停了，已删掉半截的消息重来`, 'warn', pending.chapter);
            } else {
                // 之后对话又有了别的变化（手动写过、定稿过、回退过），对不上就一条都不删
                await log(`第 ${pending.chapter} 章上次停在半路的记录已经对不上现在的对话，没有删任何消息`, 'warn', pending.chapter);
            }
        }
        await saveRun({ pending: null });
    }

    async function writeStep(volume, card) {
        setPhase(card, '写正文');
        const text = await within(prepareMain(buildInstruction(volume, card)), SWITCH_STUCK);
        const before = getContext().chat.length;
        const { count } = await sendAndCheck('write', card, text);
        await log(`写完（约 ${count} 字）`, '', card.number);
        // 作者定的规则：打着字数折扣还写得比目标短，就往回加一档、删掉这一版重写（下一轮 step 发现没有正文就会重写）。
        // 每章只重写一次：不然一档档往上加，一章能重写五次；重写完还短的，定稿时按记录再加一档给下一章
        const context = getContext();
        const current = readVolume(context);
        const calibration = readCalibration(current);
        const words = cardWords(card);
        const key = String(card.number);
        if (lengthCalibrationOn(context) && needsRewrite(calibration, count, words) && !run.lengthRewrites[key]) {
            const factor = raiseFactor(calibration.factor);
            const next = { ...current, lengthCalibration: { ...calibration, factor } };
            // 卷数据、运行记录先改内存，删消息那次保存一起带上（以前这里连着存三次）；没删掉消息时自己存一次
            context.updateChatMetadata({ [VOLUME_KEY]: next });
            applyInjection(context, next);
            stageRun({ lengthRewrites: { ...run.lengthRewrites, [key]: true } });
            if (!await trimTo(before)) await within(getContext().saveMetadata(), SAVE_STUCK);
            await log(`只写了约 ${count} 字，比目标 ${words} 字短：字数比例从 ${Math.round(calibration.factor * 100)}% 调到 ${Math.round(factor * 100)}%，删掉这一版重写`, 'warn', card.number);
        }
    }

    async function reviewStep(volume, card, reply) {
        const key = String(card.number);
        // 审稿意见只对审的那一版正文有效：回退、手动重新生成之后正文换了，旧意见作废重审
        let saved = reviewFits(run.reviews[key], reply.text) ? run.reviews[key] : null;
        if (!saved) {
            setPhase(card, '审稿');
            const result = await model('审稿', hooks => runReview(getContext(), target, reply.text, formatCard(volume, card), hooks));
            if (!looksLikeReview(result.text)) {
                const head = result.text.replace(/\s+/g, ' ').slice(0, 40);
                throw new RetryableError(`审稿回复不像审稿意见（没有总体判断，也没列问题）：「${head}」`);
            }
            const verdict = parseVerdict(result.text);
            const cleaned = dropEchoLines(result.text, futureEchoes(result.text, result.futureSources));
            saved = { text: cleaned.text, verdict, dropped: cleaned.dropped, hash: textKey(reply.text), at: new Date().toISOString() };
            // 审稿记录先改内存：没问题时紧接着存 revised 那次一起落盘；要改时发修改指令那一下酒馆会存对话，也带上了
            stageRun({
                reviews: { ...run.reviews, [key]: saved },
                reviewLog: appendReviewLog(run.reviewLog, { chapter: card.number, verdict, sent: cleaned.text, raw: result.raw, dropped: cleaned.dropped }),
            });
            await log(`审稿：${VERDICT_LABELS[verdict]}${cleaned.dropped ? `；去掉了 ${cleaned.dropped} 行照抄后续章节卡的意见` : ''}${result.warnings?.length ? `；${result.warnings.join('；')}` : ''}`, verdict === 'rewrite' || result.warnings?.length ? 'warn' : '', card.number);
        }
        if (saved.verdict === 'ok' || !hasIssues(saved.text)) {
            await saveRun({ revised: { ...run.revised, [key]: textKey(reply.text) } });
            await log('审稿没有要改的，直接定稿', '', card.number);
            return;
        }
        setPhase(card, '按审稿意见修改');
        const text = await within(prepareMain(withChatExtra(revisionPrompt(saved.text, cardWords(card), countChars(reply.text)), getPromptExtra(getContext(), 'revise'))), SWITCH_STUCK);
        const { count, reply: revisedReply } = await sendAndCheck('revise', card, text);
        await saveRun({ revised: { ...run.revised, [key]: textKey(revisedReply.text) } });
        await log(`已按审稿意见改完（约 ${count} 字）`, '', card.number);
    }

    /** batch：{ from, to } 时一次定稿多章（设置里的定稿频率），reply.text 是这几章接在一起的正文，card 是最后一章 */
    async function finalizeStep(volume, card, reply, batch = null) {
        setPhase(card, batch ? `定稿第${batch.from}～${batch.to}章` : '定稿');
        const context = getContext();
        const book = await readBook(context, target.name);
        const original = findState(book);
        const oldState = original?.content ?? '';
        const chapterName = batch ? chapterLabel(volume, { ...card, title: '' }) : chapterFromHeading(reply.text) || chapterLabel(volume, { ...card, title: '' });
        const manuscript = reply.text.trim();
        // 正文或旧状态变了（比如手动改过正文），缓存的半份结果就不能用了
        const key = JSON.stringify([card.number, manuscript, oldState]);
        if (finalizeCache?.key !== key) finalizeCache = { key, state: null, lore: null };
        const cache = finalizeCache;

        // 开了「正文结尾附带剧情状态」：先用回复里附的那段，拆不出来或不完整才单独请求
        // 一起定稿几章时不用：结尾那段是逐章写的，拿最后一章的当整批的剧情状态会漏掉前面几章的摘要
        if (!cache.state && !batch && getSettings(context).stateInReply && reply.tail) {
            try {
                const parsed = parseStateReply(reply.tail, chapterName);
                if (parsed.complete) cache.state = { ...parsed, fromTail: true };
            } catch {
                // 拆不出来就当没有，下面照常请求
            }
        }
        const { candidates, user } = buildLoreRequest(book, manuscript, chapterName);
        const jobs = [];
        if (!cache.state) {
            jobs.push(model('剧情状态', hooks => requestState(context, { chapterName, manuscript, oldState, batch, ...hooks })).then(raw => {
                let parsed;
                try {
                    parsed = parseStateReply(raw, chapterName);
                } catch (error) {
                    throw new RetryableError(`剧情状态：${error.message}`);
                }
                if (!parsed.complete) throw new RetryableError('剧情状态的回复末尾没有【完】，可能被最大长度截断');
                cache.state = parsed;
            }));
        }
        if (!cache.lore) {
            jobs.push(model('人物条目', hooks => requestLore(context, user, hooks)).then(raw => {
                try {
                    cache.lore = parseLoreResponse(raw, candidates, book);
                } catch (error) {
                    throw new RetryableError(`人物条目：${error.message}`);
                }
            }));
        }
        const settled = await Promise.allSettled(jobs);
        const failed = settled.find(item => item.status === 'rejected');
        if (failed) throw failed.reason;

        // 有意为之：条目全部写入。依据对不上正文的照样写，只在记录里点出来，跑完可以对着记录去核对
        const changes = cache.lore.changes;
        const doubtful = changes.filter(change => !checkEvidence(change.evidence, manuscript).trusted).map(change => change.title);
        assertSameChat(target, getContext());
        setPhase(card, '定稿写回');
        const result = await within(writeFinalize(getContext, {
            target, original, oldState, chapterName,
            content: cache.state.state,
            summary: cache.state.summary,
            picked: changes,
            hide: true,
            keepChapters: getLimit(context, 'keepChapters'),
            batchFrom: batch?.from ?? null,
        }), `第 ${card.number} 章定稿写回世界书、保存对话一直没有结果，多半是和酒馆服务器的连接断了。请刷新页面看一下：剧情状态已经写到这一章、「本卷大纲」里的「已定稿至」却没到的话，先把它改成第 ${card.number} 章，再点「开始」；两边都没到就直接点「开始」`);
        finalizeCache = null;
        // 世界书写好了、本卷进度没记上：再跑一轮会把同一章重新定稿一遍（变化叠两次），只能停下让作者处理
        if (!result.volumeSaved) {
            await log(`定稿：${result.report.join('；')}`, 'warn', card.number);
            throw new Error(`第 ${card.number} 章的定稿已写进世界书，但本卷进度没保存上，自动写作先停下。${result.report.at(-1)}`);
        }
        // 定稿了就清掉这几章的审稿记录：以后回退到这章重写，新写的那版要重新审，不能被「审过了」跳过
        const reviews = { ...run.reviews };
        const revised = { ...run.revised };
        const lengthRewrites = { ...run.lengthRewrites };
        for (let number = batch ? batch.from : card.number; number <= card.number; number++) {
            delete reviews[String(number)];
            delete revised[String(number)];
            delete lengthRewrites[String(number)];
        }
        // 不单独存：下面 writeFinalize 写完世界书后会把整个对话（连同这份运行记录）存一次。
        // 它没走到保存那步时（写世界书失败、切了对话），内存里也已经清掉了，和以前先存再失败时下一轮看到的一样
        stageRun({ reviews, revised, lengthRewrites });
        const notes = [...result.report];
        if (cache.state.fromTail) notes.unshift('剧情状态取自正文结尾的定稿资料');
        if (!changes.length) notes.push(`条目没有改动（本章涉及 ${candidates.length} 个现有条目）`);
        if (doubtful.length) notes.push(`依据对不上正文、照样写入的条目：${doubtful.join('、')}`);
        await log(`${batch ? `一起定稿第 ${batch.from}～${batch.to} 章` : '定稿'}：${notes.join('；')}`, doubtful.length || result.skipped.length ? 'warn' : '', card.number);
        onChange();
    }

    /** 写完还没定稿的几章一起定稿：正文从聊天里按章取（每章最后一版） */
    async function finalizeWaiting(volume, waiting) {
        const context = getContext();
        const chapters = chapterTexts(context.chat, waiting.from, waiting.to, textReader(context));
        if (!chapters.length) throw new Error(`聊天里找不到第 ${waiting.from}～${waiting.to} 章的正文，没法定稿。在「本卷大纲」里把进度改对再开始。`);
        const last = chapters.at(-1).number;
        const card = volume.cards.find(item => item.number === last) ?? { number: last, title: '' };
        const batch = chapters.length > 1 ? { from: chapters[0].number, to: last } : null;
        await finalizeStep(volume, card, { text: chapters.map(item => item.text.trim()).join('\n\n'), tail: null }, batch);
    }

    /** 攒章定稿：写完（审完改完）先记为写完，攒够了在下一轮一起定稿 */
    async function markWrittenStep(volume, card, every) {
        const context = getContext();
        const current = readVolume(context);
        // 记为写完时就记字数校准：攒章时下一章马上要写，等到定稿才调就晚了几章
        if (card.number > (current.writtenThrough ?? 0)) {
            await within(writeVolume(context, withLengthSamples({ ...current, writtenThrough: card.number }, context.chat, card.number, card.number, textReader(context), lengthCalibrationOn(context))), SAVE_STUCK);
        }
        await log(`记为写完，每 ${every} 章一起定稿`, '', card.number);
        onChange();
    }

    /** 轻量模式不定稿（light.js）：写完（审完改完）就记为写完，整理留到这一批写完 */
    async function markStep(volume, card) {
        const context = getContext();
        const current = readVolume(context);
        if (card.number > current.archivedThrough) {
            // 只改内存，和下面清审稿记录那次一起存（以前连着存两次）
            context.updateChatMetadata({ [VOLUME_KEY]: withLengthSamples({ ...current, archivedThrough: card.number }, context.chat, card.number, card.number, textReader(context), lengthCalibrationOn(context)) });
        }
        const chapterKey = String(card.number);
        const { [chapterKey]: _review, ...reviews } = run.reviews;
        const { [chapterKey]: _revised, ...revised } = run.revised;
        const { [chapterKey]: _rewrite, ...lengthRewrites } = run.lengthRewrites;
        await saveRun({ reviews, revised, lengthRewrites });
        await log('记为写完', '', card.number);
        onChange();
    }

    /** 做一步。返回字符串表示正常跑完（说明为什么停），返回 undefined 表示接着下一轮。 */
    async function step() {
        const context = getContext();
        assertSameChat(target, context);
        assertWritable(context);
        const volume = readVolume(context);
        const card = nextCard(volume);
        const light = isLight();
        const every = light ? 1 : finalizeEvery(context);
        // 攒着没定稿的章：攒够了、本卷写完了、或者要停在指定章了，先一起定稿再说
        const waiting = light ? null : unfinalized(volume);
        const stopping = !card || card.number > run.until;
        if (waiting && (stopping || waiting.to - waiting.from + 1 >= every)) return void await finalizeWaiting(volume, waiting);
        if (!card) return light ? '这一批写完了，停在「整理并排下一批」之前' : '本卷章节卡都已定稿，停在收卷之前，请手动收卷';
        if (card.number > run.until) return `已写到第 ${run.until} 章`;
        await recoverPending(context);
        const reply = latestChapterReply(getContext(), card.number);
        if (!reply) return void await writeStep(volume, card);
        if (run.review && !revisedFits(run.revised[String(card.number)], reply.text)) return void await reviewStep(volume, card, reply);
        if (light) return void await markStep(volume, card);
        if (every > 1) return void await markWrittenStep(volume, card, every);
        await finalizeStep(volume, card, reply);
    }

    async function loop() {
        let errors = 0;
        let quota = 0;
        let timeouts = 0;
        let finished = '';
        while (!signal()?.aborted) {
            try {
                const done = await step();
                errors = 0;
                quota = 0;
                timeouts = 0;
                if (done) {
                    finished = done;
                    break;
                }
            } catch (error) {
                if (signal()?.aborted || error?.name === STOP_NAME) break;
                if (!(error instanceof RetryableError)) {
                    stopReason = `出错停止：${error?.message || error}`;
                    break;
                }
                // 作者自己点的重发：不算出错，也不等
                if (error.kind === 'resend') {
                    await log(error.message);
                    continue;
                }
                errors++;
                timeouts = error.kind === 'timeout' ? timeouts + 1 : 0;
                quota = error.kind === 'quota' ? quota + 1 : 0;
                const wait = error.kind === 'quota' ? error.wait ?? 60 : retryDelay(errors);
                await log(`出错（连续第 ${errors} 次${error.label ? `，${error.label}` : ''}）：${error.message}`, 'warn');
                if (quota >= Math.min(QUOTA_STRIKES, run.maxErrors)) {
                    stopReason = `连续 ${quota} 次限流，每次都按报错里的时间等过了还是不行，多半是今天的额度用完了。等额度重置或者换一个 key / 模型再开始`;
                    break;
                }
                if (timeouts >= Math.min(TIMEOUT_STRIKES, run.maxErrors)) {
                    stopReason = `连续 ${timeouts} 次等了 ${Math.round(waitLimit() / 60000)} 分钟都没有收到回复，先停下，免得一直重复花钱。接口后台显示要更久才写完的，把弹窗里「最多等几分钟」调大；显示早就返回了的，是浏览器和酒馆服务器之间的连接不稳，写正文可以打开酒馆的流式输出`;
                    break;
                }
                if (errors >= run.maxErrors) {
                    stopReason = `连续出错 ${run.maxErrors} 次，已停止`;
                    break;
                }
                if (wait > 10) await log(`${wait} 秒后重试`, '');
                try {
                    await sleep(wait);
                } catch {
                    break;
                }
            }
        }
        return finished;
    }

    function validate(context, until, card) {
        const book = activeBook(context);
        if (!book) throw new Error('这个对话还没有绑作品世界书。');
        assertWritable(context);
        const volume = readVolume(context);
        if (volume.role === 'discussion') throw new Error('这是讨论对话，请在卷对话里自动写作。');
        if (!volume.cards.length) throw new Error('还没有保存本卷大纲，先排纲并保存。');
        if (volume.replanFrom) throw new Error(`回退时选了从第 ${volume.replanFrom} 章起重排大纲，先保存重排的大纲。`);
        // 章都写完了、只剩攒着没定稿的几章：也可以开始，跑一轮把它们定稿就停
        if (!card && !unfinalized(volume)) throw new Error('本卷章节卡都已定稿，没有可以自动写的章了。');
        if (card && (!Number.isInteger(until) || until < card.number)) throw new Error(`「写到第几章」不能小于下一章（第 ${card.number} 章）。`);
        if (isSendPress()) throw new Error('酒馆正在生成，等它结束再开始。');
        return book;
    }

    async function start({ until, review, maxErrors = MAX_ERRORS }) {
        if (running) return;
        const context = getContext();
        const card = nextCard(readVolume(context));
        target = validate(context, until, card);
        run = { ...readRun(context.chatMetadata?.[RUN_KEY]), until, review, maxErrors: clampMaxErrors(maxErrors) };
        running = true;
        // 后台保活要在第一个 await 之前开始：浏览器只认点击「开始」这一下触发的播放，等过一个 await 就不算了
        const keepAlive = getSettings(context).autopilotKeepAlive !== false;
        if (keepAlive) startKeepAlive();
        // 通知权限也只能在点「开始」这一下里申请，理由同上
        const remind = getSettings(context).autopilotNotify !== false;
        if (remind) prepareNotify();
        stopReason = '';
        finalizeCache = null;
        stage = { card: null, text: '', at: 0, minutes: 0 };
        const ticker = setInterval(tickPhase, 5000);
        controller = new AbortController();
        const every = isLight() ? 1 : finalizeEvery(context);
        await log(`开始：${card ? `从第 ${card.number} 章写到第 ${until} 章` : '把写完还没定稿的几章定稿'}，${review ? '每章先审稿' : '不审稿'}${every > 1 ? `，每 ${every} 章一起定稿` : ''}，连续出错 ${run.maxErrors} 次停`);
        let finished = '';
        try {
            finished = await loop();
        } catch (error) {
            stopReason = `出错停止：${error?.message || error}`;
        } finally {
            clearInterval(ticker);
            if (keepAlive) stopKeepAlive();
            running = false;
            mainBusy = false;
            controller = null;
            phase = '';
            setProgress(null);
            const reason = finished || stopReason || '已停止';
            try {
                // 先记日志再存：log 只改内存，这次 saveRun 把整段运行记录一起写下去
                await log(reason, finished ? '' : 'warn');
                // 只等一会儿：多半就是因为存不上才停的，这里再等几分钟，提醒就迟迟弹不出来
                await within(saveRun({ lastStop: { reason, at: new Date().toISOString() } }), SAVE_STUCK, 20000);
            } catch (error) {
                console.warn('[novel-writing-workflow] 保存自动写作记录失败。', error);
            }
            notice(`自动写作：${reason}`, finished ? 'success' : 'warning');
            if (remind && !USER_STOPS.has(stopReason)) void notifyDone({ title: finished ? '自动写作已写完' : '自动写作停下了', body: reason, ok: Boolean(finished) });
            onChange();
            changed();
        }
    }

    function stop(reason = MANUAL_STOP) {
        if (!running) return;
        stopReason = reason;
        controller?.abort();
        // 正在聊天里生成正文：停掉酒馆的生成（等同点输入框旁的停止按钮），半截的回复由 sendAndCheck 删掉
        if (mainBusy) getContext().stopGeneration();
        changed();
    }

    /** 作者点「重发这一步」：不等现在这次了，马上重来（出错后正在等间隔的话，不等了直接重试） */
    function resend() {
        for (const skip of [...waits]) skip();
    }

    const { eventSource, eventTypes } = getContext();
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        if (running && activeBook(getContext())?.chatId !== target?.chatId) stop(SWITCH_STOP);
    });

    return {
        start,
        stop,
        resend,
        canResend: () => running && waits.size > 0,
        isRunning: () => running,
        phase: () => phase,
        stopReason: () => stopReason,
        savedRun: () => readRun(getContext().chatMetadata?.[RUN_KEY]),
        currentRun: () => run,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

/** 设置和运行记录弹窗：没在跑时设置并开始，跑着时看进度、停止。关掉弹窗不影响运行。 */
export async function showAutopilotDialog({ getContext, notice, autopilot }) {
    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>自动写本卷</h3>
        <p class="novel-workflow-hint">从下一章开始按本卷大纲自动往下写：写正文 →（独立审稿 → 按意见改一轮）→ 定稿（剧情状态和人物条目全部写入，并隐藏旧章节）→ 下一章。写到指定的章或本卷最后一章就停，不自动收卷。</p>
        <p class="novel-workflow-hint">模型那边的偶发问题（过载、超时、回空、格式不对、被截断）自动重试，连续出错到下面设的次数停止；接口后台显示已经返回、这里还在等的，点「重发这一步」；限流按报错里写的时间等了再试，连续 ${QUOTA_STRIKES} 次限流就停。重试也没用的报错（key 无效、地区不支持、模型名不存在、请求太长、提示词被拦截、每日额度用完）直接停，并说明怎么改。字数不检查。</p>
        <p class="novel-workflow-hint" data-tone="warn">运行时不要在这个对话里手动发消息、改消息或切换对话。这个弹窗可以关掉，进度显示在输入框上方。每章定稿都有撤销记录，跑完发现哪章不对，用「回退到第 N 章」从那里重来。</p>
        <div class="novel-workflow-limit">
            <span>写到第几章</span><input data-until type="number" class="text_pole" min="1">
            <span class="novel-workflow-hint" data-until-hint></span>
        </div>
        <div class="novel-workflow-limit">
            <span>连续出错几次停止</span><input data-max-errors type="number" class="text_pole" min="${MAX_ERRORS_RANGE[0]}" max="${MAX_ERRORS_RANGE[1]}" step="1">
            <span class="novel-workflow-hint">${MAX_ERRORS_RANGE[0]}～${MAX_ERRORS_RANGE[1]}，默认 ${MAX_ERRORS}</span>
        </div>
        <div class="novel-workflow-limit">
            <span>最多等几分钟</span><input data-wait type="number" class="text_pole" min="${WAIT_MINUTES_RANGE[0]}" max="${WAIT_MINUTES_RANGE[1]}" step="1">
            <span class="novel-workflow-hint">${WAIT_MINUTES_RANGE[0]}～${WAIT_MINUTES_RANGE[1]}，默认 ${WAIT_MINUTES}。这么久没收到回复就放弃重发，连续 ${TIMEOUT_STRIKES} 次就停；流式输出只要还在出字就不算</span>
        </div>
        <label class="novel-workflow-history-row"><input data-review type="checkbox"> <span>每章定稿前先独立审稿，按意见让写作模型改一轮</span></label>
        <label class="novel-workflow-history-row"><input data-keepalive type="checkbox"> <span>后台保活：运行期间播放无声音频，切到别的应用或锁屏时网页不会被冻结</span></label>
        <p class="novel-workflow-hint" data-keepalive-note hidden></p>
        <label class="novel-workflow-history-row"><input data-notify type="checkbox"> <span>跑完或出错停下时提醒（系统通知、提示音、手机震动；手动点停止或切换对话不提醒）</span></label>
        <p class="novel-workflow-hint" data-notify-note hidden></p>
        <p class="novel-workflow-hint">正文在聊天里写：「写正文」选了配置的，每章发出前会把酒馆的连接切过去，不切换就用当前连接。审稿和定稿单独发请求，各用自己选的模型。跑的时候也能换，从下一章起生效。</p>
        <div class="novel-workflow-actions">
            <button data-start type="button" class="menu_button">开始</button>
            <button data-stop type="button" class="menu_button" hidden>停止</button>
            <button data-resend type="button" class="menu_button" title="接口后台显示已经返回、这里还在等的时候用：放弃现在这次请求，马上重发" hidden>重发这一步</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>
        <details data-log-box open><summary>运行记录</summary><div data-log class="novel-workflow-evidence"></div></details>
        <details data-reviews-box><summary>审稿记录（最近 ${REVIEW_LOG_LIMIT} 次）</summary>
            <p class="novel-workflow-hint">每次审稿的模型原文，和处理后的意见（去掉思考过程、过酒馆正则、删掉照抄后续章节卡的行；按意见修改时交给写作模型的就是它）。定稿后也留着，可以回头对照。</p>
            <div data-reviews></div>
        </details>`;
    const $ = selector => root.querySelector(selector);
    const untilInput = $('[data-until]');
    const reviewBox = $('[data-review]');
    const maxErrorsInput = $('[data-max-errors]');
    const keepAliveBox = $('[data-keepalive]');
    const keepAliveNote = $('[data-keepalive-note]');
    const startButton = $('[data-start]');
    const stopButton = $('[data-stop]');
    const resendButton = $('[data-resend]');
    const waitInput = $('[data-wait]');
    const status = $('[data-status]');
    const logBox = $('[data-log]');
    const reviewsBox = $('[data-reviews]');
    const picker = buildRoutePicker(getContext, ['main', 'review', 'archive', 'lore'], { busy: () => false });
    startButton.parentElement.before(picker.root);

    const context = getContext();
    const volume = readVolume(context);
    const card = nextCard(volume);
    const last = volume.cards.at(-1)?.number ?? null;
    const saved = autopilot.savedRun();
    untilInput.value = String(saved.until && card && saved.until >= card.number && saved.until <= (last ?? saved.until) ? saved.until : last ?? '');
    $('[data-until-hint]').textContent = card ? `下一章是第 ${card.number} 章，本卷大纲到第 ${last} 章` : '本卷章节卡都已定稿';
    reviewBox.checked = getSettings(context).autoReview !== false;
    keepAliveBox.checked = getSettings(context).autopilotKeepAlive !== false;
    keepAliveBox.addEventListener('change', () => {
        getSettings(getContext()).autopilotKeepAlive = keepAliveBox.checked;
        getContext().saveSettingsDebounced();
    });
    const notifyBox = $('[data-notify]');
    const notifyNote = $('[data-notify-note]');
    notifyBox.checked = getSettings(context).autopilotNotify !== false;
    const renderNotifyNote = () => {
        const support = notificationSupport();
        notifyNote.hidden = !notifyBox.checked || support.ok;
        notifyNote.textContent = support.reason;
    };
    renderNotifyNote();
    notifyBox.addEventListener('change', () => {
        getSettings(getContext()).autopilotNotify = notifyBox.checked;
        getContext().saveSettingsDebounced();
        renderNotifyNote();
    });
    // 存在设置里：换一个对话、换一本书都沿用上次填的
    maxErrorsInput.value = String(clampMaxErrors(getSettings(context).autopilotMaxErrors));
    maxErrorsInput.addEventListener('change', () => {
        const value = clampMaxErrors(maxErrorsInput.value);
        maxErrorsInput.value = String(value);
        getSettings(getContext()).autopilotMaxErrors = value;
        getContext().saveSettingsDebounced();
    });
    // 跑着的时候也能改：正等着的这次还按原来的，从下一次请求起生效
    waitInput.value = String(clampWaitMinutes(getSettings(context).autopilotWaitMinutes));
    waitInput.addEventListener('change', () => {
        const value = clampWaitMinutes(waitInput.value);
        waitInput.value = String(value);
        getSettings(getContext()).autopilotWaitMinutes = value;
        getContext().saveSettingsDebounced();
    });
    reviewBox.addEventListener('change', () => {
        getSettings(getContext()).autoReview = reviewBox.checked;
        getContext().saveSettingsDebounced();
    });

    function renderLog() {
        const entries = (autopilot.currentRun() ?? autopilot.savedRun()).log.slice(-80).reverse();
        logBox.replaceChildren();
        if (!entries.length) {
            logBox.append(el('span', 'novel-workflow-hint', '还没有运行过。'));
            return;
        }
        for (const entry of entries) {
            const line = el('div', 'novel-workflow-quote');
            if (entry.tone === 'warn') line.dataset.found = 'no';
            const time = entry.at ? new Date(entry.at).toLocaleTimeString() : '';
            line.append(el('span', 'novel-workflow-hint', `${time} `));
            if (entry.chapter) line.append(el('b', '', `第${entry.chapter}章 `));
            line.append(el('span', '', entry.text));
            logBox.append(line);
        }
    }

    // 只在多了新记录时重画：运行中每一步都会调 render，整块重画会把作者正展开看的那条收起来
    let reviewsKey = null;
    function renderReviews() {
        const list = (autopilot.currentRun() ?? autopilot.savedRun()).reviewLog ?? [];
        const key = list.map(item => item.at).join('|');
        if (key === reviewsKey) return;
        reviewsKey = key;
        reviewsBox.replaceChildren();
        if (!list.length) {
            reviewsBox.append(el('span', 'novel-workflow-hint', '还没有审稿记录。'));
            return;
        }
        for (const item of [...list].reverse()) {
            const box = el('details');
            const time = item.at ? new Date(item.at).toLocaleString() : '';
            box.append(el('summary', '', `第${item.chapter}章　${VERDICT_LABELS[item.verdict] ?? ''}　${time}`));
            const same = item.raw.trim() === item.sent.trim();
            const field = (label, value) => {
                const wrap = el('label', '', label);
                const area = el('textarea', 'text_pole');
                area.rows = 8;
                area.readOnly = true;
                area.value = value;
                wrap.append(area);
                return wrap;
            };
            if (same) box.append(field('模型原文（处理后没有变化）', item.raw));
            else {
                box.append(field(`处理后的意见${item.dropped ? `（删掉了 ${item.dropped} 行照抄后续章节卡的）` : ''}`, item.sent));
                box.append(field('模型原文', item.raw || '（没有记下原文）'));
            }
            reviewsBox.append(box);
        }
    }

    function render() {
        renderReviews();
        const running = autopilot.isRunning();
        startButton.hidden = running;
        stopButton.hidden = !running;
        resendButton.hidden = !autopilot.canResend();
        untilInput.disabled = reviewBox.disabled = maxErrorsInput.disabled = keepAliveBox.disabled = notifyBox.disabled = running;
        // 保活出了问题（被别的 app 抢了音频、浏览器不让播）才显示，平时不占地方
        const keepAlive = keepAliveState();
        keepAliveNote.hidden = !(running && keepAlive.on && keepAlive.problem);
        keepAliveNote.textContent = keepAlive.problem;
        keepAliveNote.dataset.tone = 'warn';
        picker.refresh();
        if (running) status.textContent = `运行中：${autopilot.phase() || '准备中'}`;
        else {
            const stop = autopilot.savedRun().lastStop;
            status.textContent = stop ? `上次：${stop.reason}（${new Date(stop.at).toLocaleString()}）` : '';
        }
        renderLog();
    }

    startButton.addEventListener('click', () => {
        const until = Number(untilInput.value);
        // 不 await：跑起来以后这个弹窗随时可以关，循环在后台继续
        autopilot.start({ until, review: reviewBox.checked, maxErrors: clampMaxErrors(maxErrorsInput.value) }).catch(error => {
            status.textContent = error.message || '无法开始。';
            notice(error.message || '无法开始自动写作。', 'error');
        });
        render();
    });
    stopButton.addEventListener('click', () => {
        autopilot.stop();
        status.textContent = '正在停止…';
    });
    resendButton.addEventListener('click', () => autopilot.resend());

    const unsubscribe = autopilot.subscribe(render);
    const unsubscribeKeepAlive = onKeepAliveChange(render);
    render();
    const { Popup, POPUP_TYPE } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    try {
        await popup.show();
    } finally {
        unsubscribe();
        unsubscribeKeepAlive();
    }
}
