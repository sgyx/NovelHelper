// 自动写本卷的纯逻辑：运行记录的读写格式、审稿结论的判断、去掉照抄后续章节卡的意见、重试间隔。
// 不碰酒馆接口，方便单独用 node 测。
import { normalizeForMatch } from './evidence.js';

// 运行记录单独一个对话元数据键：刷新页面、断线后再点「开始」要能接着跑（审过的稿不重审、改过的不重改）。
// 不放进本卷数据：回退、重写这些流程会整份复制或改写本卷数据，运行记录不该跟着走。
export const RUN_KEY = 'novel_writing_workflow_autopilot';
// 模型请求类问题自动重试，连续出错这么多次就停。默认值；弹窗里可以改（存在设置里），范围 MIN～MAX
export const MAX_ERRORS = 10;
export const MAX_ERRORS_RANGE = [1, 50];
// 连续限流这么多次就停：每次都按报错里写的时间等过了还限流，多半是当天的额度用完了，再等也没用
export const QUOTA_STRIKES = 3;
// 一次请求最多等几分钟没有动静就放弃重发。默认值；弹窗里可以改（存在设置里）
export const WAIT_MINUTES = 10;
export const WAIT_MINUTES_RANGE = [2, 60];
// 连续等超时这么多次就停：每次放弃的请求多半已经计费了，模型真要写这么久的话再重发也是白花钱，得让作者把上限调大
export const TIMEOUT_STRIKES = 3;
// 正文已经收全、酒馆还在收尾（别的扩展在处理这条消息）最多再等多久。有的扩展会在这时候自己调一次模型，留够它跑完的时间
export const SETTLE_MS = 3 * 60 * 1000;
// 酒馆存对话、存世界书、切连接最多等多久：几 MB 的对话在手机网络上也该传完了
export const SAVE_MS = 5 * 60 * 1000;
// 正文短于这个字数就当作没写成（被拦截、只回了一句报错、中途断了）。这不是字数控制：
// 字数偏多偏少都照常往下走，只拦明显不是一章正文的回复。
export const MIN_REPLY_CHARS = 200;
const LOG_LIMIT = 300;
// 审稿记录：定稿后 reviews 里那章就清掉了（见 autopilot.js 的 finalizeStep），作者想回头对照审稿原文就没处看。
// 另存最近几次，原文截长：带思考过程的回复可能很长，整份存在聊天元数据里会把聊天文件撑大
export const REVIEW_LOG_LIMIT = 10;
const REVIEW_RAW_LIMIT = 30000;

export function emptyRun() {
    return { until: null, review: true, pending: null, reviews: {}, revised: {}, lengthRewrites: {}, log: [], reviewLog: [], lastStop: null };
}

export function readRun(saved) {
    if (!saved || typeof saved !== 'object') return emptyRun();
    const plain = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    return {
        until: Number.isInteger(saved.until) ? saved.until : null,
        review: saved.review !== false,
        // 正在进行的发送：{ kind: 'write' | 'revise', chapter, baseLength }。中途刷新页面时，再开始先把半截的消息清掉
        pending: saved.pending && typeof saved.pending === 'object' && Number.isInteger(saved.pending.baseLength) ? saved.pending : null,
        reviews: plain(saved.reviews),
        revised: plain(saved.revised),
        // 字数校准写短重写过的章（章号 → true）：每章只重写一次，重写完还短就照常往下走，下一章再按记录调
        lengthRewrites: plain(saved.lengthRewrites),
        log: Array.isArray(saved.log) ? saved.log.slice(-LOG_LIMIT) : [],
        reviewLog: Array.isArray(saved.reviewLog) ? saved.reviewLog.filter(item => item && typeof item === 'object').slice(-REVIEW_LOG_LIMIT) : [],
        lastStop: saved.lastStop && typeof saved.lastStop === 'object' ? saved.lastStop : null,
    };
}

/**
 * 正文的指纹（FNV-1a，够用来认「是不是同一版正文」，不用于安全）。
 * 审稿结果、「改过一轮」都和正文绑在一起：回退、手动重新生成、swipe 之后正文换了，旧的审稿意见不能拿去改新正文。
 */
export function textKey(text) {
    const value = String(text ?? '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${value.length}:${hash.toString(36)}`;
}

/** 这条审稿记录还对得上现在的正文吗。没记指纹的是旧版本留下的，照旧认 */
export function reviewFits(saved, text) {
    return Boolean(saved) && (!saved.hash || saved.hash === textKey(text));
}

/** 这一章现在这版正文是不是已经按审稿改过（或审过没要改的）。旧版本记的是 true，照旧认 */
export function revisedFits(mark, text) {
    return mark === true || (typeof mark === 'string' && mark === textKey(text));
}

/**
 * 上次停在半路的那次发送，现在聊天末尾的还是不是它留下的。只有确定是才删：
 * 页面被杀后 pending 会留下来，之后作者手动写了、定稿了好几章（旧章还被隐藏了），
 * 只看「消息变多了、找不到第 N 章」就从末尾删，会把后来写好的正文删掉。
 * 要求：指令那条还在 baseLength 上且内容对得上、后面最多一条回复、中间没有隐藏消息。
 */
export function pendingStillOurs(chat, pending) {
    if (!pending || !pending.sent) return false;
    const tail = (chat ?? []).slice(pending.baseLength);
    if (!tail.length || tail.length > 2) return false;
    const [instruction] = tail;
    if (!instruction?.is_user) return false;
    if (tail.some(message => message.is_system)) return false;
    return sentKey(instruction.mes) === pending.sent;
}

/** 记在 pending 里的指令指纹：只取开头一段、去掉空白差异（酒馆发送时会 trim） */
export function sentKey(text) {
    return textKey(String(text ?? '').replace(/\s+/g, '').slice(0, 300));
}

/** 记一次审稿：sent 是处理后的意见（去掉照抄后续章节卡的行，按意见修改时交给写作模型的就是它），raw 是模型原文 */
export function appendReviewLog(list, { chapter, verdict, sent, raw, dropped = 0 }) {
    const text = String(raw ?? '');
    const entry = {
        at: new Date().toISOString(), chapter, verdict, sent: String(sent ?? ''), dropped,
        raw: text.length > REVIEW_RAW_LIMIT ? `${text.slice(0, REVIEW_RAW_LIMIT)}\n……（后面还有 ${text.length - REVIEW_RAW_LIMIT} 字，没存）` : text,
    };
    return [...(Array.isArray(list) ? list : []), entry].slice(-REVIEW_LOG_LIMIT);
}

export function appendLog(log, entry) {
    return [...log, { at: new Date().toISOString(), ...entry }].slice(-LOG_LIMIT);
}

/**
 * 审稿最后一行的总体判断（提示词要求写「可以定稿 / 小改后定稿 / 需要重写」）。
 * 只看最后三行：模型偶尔会在判断后面再补一句；正文中间的意见里也可能出现「需要重写这一段」，不能算。
 */
export function parseVerdict(text) {
    const lines = String(text ?? '').split('\n').map(line => line.trim()).filter(Boolean);
    const tail = lines.slice(-3).join('\n');
    if (/需要重写/.test(tail)) return 'rewrite';
    if (/小改/.test(tail)) return 'minor';
    if (/可以定稿/.test(tail)) return 'ok';
    return 'unknown';
}

export const VERDICT_LABELS = { ok: '可以定稿', minor: '小改后定稿', rewrite: '需要重写', unknown: '没写总体判断' };

/**
 * 去掉照抄了后续章节卡的行。手动审稿时会弹确认框让作者删；自动时没人看，直接删掉那几行，
 * 免得把后面的剧情原样交给写作模型（它本来只看得到后两章的必达和收章）。
 */
export function dropEchoLines(text, echoes) {
    const keys = (echoes ?? []).map(echo => normalizeForMatch(echo)).filter(Boolean);
    if (!keys.length) return { text: String(text ?? ''), dropped: 0 };
    const lines = String(text ?? '').split('\n');
    const kept = lines.filter(line => {
        const normalized = normalizeForMatch(line);
        return !keys.some(key => normalized.includes(key));
    });
    return { text: kept.join('\n').trim(), dropped: lines.length - kept.length };
}

/** 去掉总体判断那一行之后还剩不剩具体意见：只剩一句「可以定稿」就不用改了。 */
export function hasIssues(text) {
    const rest = String(text ?? '').split('\n')
        .filter(line => line.trim() && !/总体判断|可以定稿|小改后定稿|需要重写/.test(line));
    return rest.join('').replace(/\s/g, '').length >= 10;
}

/**
 * 回复算不算一份审稿意见：有总体判断，或者列了问题。两样都没有（「好的」、半句话、被截在开头）时
 * 不能当成「没有要改的」直接定稿 —— 那等于没审，要重审。
 */
export function looksLikeReview(text) {
    return parseVerdict(text) !== 'unknown' || hasIssues(text);
}

/** 第 n 次连续出错后等几秒再试：越错越慢，接口限流时别一直撞；最多半分钟。 */
export function retryDelay(errors) {
    return Math.min(5 * Math.max(1, errors), 30);
}

/** 弹窗里填的重试次数：认不出或超范围就退回默认值 / 夹到范围内 */
export function clampMaxErrors(value) {
    const number = Number.parseInt(value, 10);
    if (!Number.isInteger(number)) return MAX_ERRORS;
    return Math.min(MAX_ERRORS_RANGE[1], Math.max(MAX_ERRORS_RANGE[0], number));
}

/** 弹窗里填的「最多等几分钟」：认不出就用默认值，超范围夹到范围内 */
export function clampWaitMinutes(value) {
    const number = Number.parseInt(value, 10);
    if (!Number.isInteger(number)) return WAIT_MINUTES;
    return Math.min(WAIT_MINUTES_RANGE[1], Math.max(WAIT_MINUTES_RANGE[0], number));
}

// 两次看表隔了这么久，说明页面被浏览器冻结过；醒来后再给这么久，别一睁眼就把正要到的回复判成超时
const FROZEN_MS = 30 * 1000;
const WAKE_GRACE_MS = 30 * 1000;

/**
 * 等一次请求时看的表：什么时候该不等了、为什么。
 *
 * 为什么要有：浏览器到酒馆服务器这一段的连接可能悄悄断掉（手机网络、云服务器中间的网关会丢掉几分钟没有数据的连接，
 * 两头都不通知）。模型那边写完了、接口后台也显示返回了，浏览器却永远收不到，酒馆的 fetch 没有时限，会一直等下去。
 * 插件看不到接口那一头，只能按「多久没有动静」判断。
 *
 * - touch：有动静（流式又来了字），重新计时，所以流式写得再久也不会误判；
 * - receive：正文收全了，酒馆开始收尾（依次等各个扩展处理完，再保存对话）；
 * - rendered：扩展都处理完了，剩下保存对话；
 * - restart：又开始了一次生成（工具调用、自动重新生成），前面的作废。
 * - skip：作者点了「重发这一步」。还没收到回复才是重发；正文已经收全就只跳过收尾；正在存对话时不理会。
 * check 返回 null（接着等）/ 'timeout' 没等到回复 / 'settled' 正文已经有了、卡在别的扩展上 / 'save' 卡在保存对话上。
 */
export function createWaitClock({ limit, settle = SETTLE_MS, save = SAVE_MS, now }) {
    let state = 'waiting';
    let since = now;
    let seen = now;
    const enter = (next, at) => {
        state = next;
        since = at;
    };
    const limits = { waiting: [limit, 'timeout'], received: [settle, 'settled'], rendered: [save, 'save'] };
    return {
        touch(at) { if (state === 'waiting') since = at; },
        receive(at) { if (state === 'waiting') enter('received', at); },
        rendered(at) { if (state === 'received') enter('rendered', at); },
        restart(at) { enter('waiting', at); },
        skip() { return { waiting: 'resend', received: 'settled', rendered: null }[state]; },
        check(at) {
            const [max, why] = limits[state];
            if (at - seen > FROZEN_MS) since = Math.max(since, at - max + WAKE_GRACE_MS);
            seen = at;
            return at - since >= max ? why : null;
        },
    };
}

/**
 * 报错分类，主要针对 Gemini（AI Studio / Vertex 的报错原文，以及酒馆转述的那几句）。
 * 酒馆抛出来的错误常常只有一句「Got response status 500」，真正的原因在它弹的报错提示里，
 * 所以调用方会把那段时间弹出的提示文字也一起传进来。
 * 返回 { kind, label, advice }：
 * - fatal：重试没用，直接停（key 无效、地区不支持、模型不存在、请求太长、提示词被拦截、参数不对、每日额度用完）；
 * - quota：限流，按报错里写的时间等了再试，连续几次还限流就停；
 * - retry：偶发问题（过载、500、超时、断网、输出被安全过滤、回复不像正文），照常重试。
 * 规则按先后匹配：同一段文字里既有包装用的「status 500」又有「API key not valid」时，要先认出后者。
 */
const ERROR_RULES = [
    { kind: 'fatal', label: 'API key 无效或没有权限', re: /API key not valid|API_KEY_INVALID|API key expired|reported as leaked|has been suspended|PERMISSION_DENIED|\b(?:status|code)\D{0,3}40[13]\b|\b40[13] (?:Unauthorized|Forbidden)\b|unauthori[sz]ed|invalid[ _]api[ _]key|incorrect api key/i, advice: '检查连接配置里的 key 是否正确、有没有过期或被封，换一个 key 再开始。' },
    // 中转站（OneAPI / NewAPI 这类）的中文报错：令牌和余额问题重试没用
    { kind: 'fatal', label: '中转站的令牌无效或余额不足', re: /无效的令牌|令牌.{0,6}(?:无效|过期|已被禁用|不存在)|未提供令牌|余额不足|额度已用尽|额度不足|用户额度/, advice: '去中转站检查令牌和余额，充值或换一个令牌再开始。' },
    { kind: 'fatal', label: '所在地区不支持 Gemini', re: /User location is not supported|location is not supported/i, advice: '换一个支持的地区的代理或节点，再开始。' },
    { kind: 'fatal', label: '模型名不存在', re: /is not found for API version|is not supported for generateContent|model[^\n]{0,40}(?:not found|does not exist)|\bNOT_FOUND\b|\b(?:status|code)\D{0,3}404\b/i, advice: '检查连接配置里选的模型名是不是写错了、或者已经下线了。' },
    { kind: 'fatal', label: '请求太长，超过了模型上限', re: /input token count[^\n]*exceeds|exceeds the maximum number of tokens|context[ _]length|prompt is too long|request (?:entity )?too large|\b(?:status|code)\D{0,3}413\b/i, advice: '在设置里调小「定稿后保留最近几章」或常驻条目的字数，或者换上下文更大的模型。' },
    { kind: 'fatal', label: '提示词被 Gemini 拦截', re: /Prompt was blocked|blockReason|block_reason|PROHIBITED_CONTENT/i, advice: '同样的内容重发多半还是被拦。可以换个模型，或者改一下这一章的章节卡和最近的正文再开始。' },
    { kind: 'fatal', label: '今天的额度用完了', re: /PerDay|per[ _-]?day|daily (?:limit|quota)/i, advice: '等额度重置（Gemini 免费额度一般在太平洋时间零点重置），或者换一个 key / 模型。' },
    { kind: 'fatal', label: '请求参数不对', re: /INVALID_ARGUMENT|FAILED_PRECONDITION|\b(?:status|code)\D{0,3}400\b|\b400 Bad Request\b/i, advice: '多半是最大回复长度超过了模型上限、或者预设里有这个模型不支持的参数。在弹窗的「模型」一行下调一下再开始。' },
    { kind: 'quota', label: 'Gemini 限流', re: /RESOURCE_EXHAUSTED|exceeded your current quota|quota exceeded|rate[ _-]?limit|too many requests|\b(?:status|code)\D{0,3}429\b|\b429\b/i, advice: '' },
    { kind: 'retry', label: '模型暂时不可用', re: /负载已饱和|上游.{0,6}(?:错误|超时|繁忙|失败)|请稍后再试|overloaded|UNAVAILABLE|\b(?:status|code)\D{0,3}5\d\d\b|\b50[0234]\b|INTERNAL|DEADLINE_EXCEEDED|timed? ?out|ECONNRESET|ETIMEDOUT|fetch failed|network|socket hang up/i, advice: '' },
    { kind: 'retry', label: '输出被过滤', re: /Candidate text empty|finishReason|\bSAFETY\b|RECITATION/i, advice: '' },
];

/**
 * 认不出是一章正文时，说清实际收到了什么：半截回复马上就要删掉，不记下来作者没有别处可看。
 * 接口刚出几个字就正常收尾的话，酒馆当成写完了，不报任何错，只有从字数和开头才看得出是断了。
 * raw 是酒馆存下的原文，visible 是清理（正则、思考标签）之后的，reasoning 是消息上的思考块。
 */
export function describeReply({ raw = '', visible = '', reasoning = '' } = {}) {
    const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
    const source = flat(raw);
    const thought = flat(reasoning);
    // 「...」是酒馆流式开始前的占位，不是模型的回复
    if (!source || source === '...') {
        return thought ? `只收到思考（约 ${thought.length} 字），没有正文：接口中途断开，或者思考把最大回复长度用完了` : '收到的回复是空的，接口没给正文就结束了';
    }
    const shown = flat(visible);
    if (!shown) return `收到约 ${source.length} 字，但按正则和思考标签清理之后是空的，原文开头「${source.slice(0, 60)}」`;
    if (shown.length < MIN_REPLY_CHARS) return `只收到约 ${shown.length} 字就结束了，多半是接口中途断开或拒绝，内容「${shown.slice(0, 80)}」`;
    return `收到约 ${shown.length} 字，开头「${shown.slice(0, 60)}」`;
}

/**
 * 流式写到一半断了，为什么断：酒馆把这个错误吞掉，只打印到控制台，手机上根本看不到，所以由插件写进运行记录。
 * 只翻译认得准的几种，原文一律附上：接口在数据流里夹带的报错会出现在原文里，classifyError 靠它认出 key 无效、限流。
 */
export function streamBreakReason(error) {
    const text = [error?.name, error?.message].filter(Boolean).join(': ');
    if (!text) return '流式输出中途断了，酒馆没有给出原因';
    let why = '';
    if (error.name === 'SyntaxError') why = '接口发来的一段数据不是酒馆认得的格式';
    // 酒馆往 chat[messageId] 里写字时那条消息已经没了：Chrome / Firefox 和 Safari 的说法不同
    else if (error.name === 'TypeError' && /reading '(?:mes|extra|swipes)'|chat\[messageId\]/.test(text)) why = '正在写的那条消息不见了，多半是别的扩展或操作在这时重新加载了对话';
    else if (error.name === 'AbortError') why = '请求被别的扩展或酒馆自己取消了';
    else if (/network|failed to fetch|load failed|connection/i.test(text)) why = '浏览器和酒馆服务器之间的连接断了';
    return `流式输出中途断了${why ? `，${why}` : ''}（${text}）`;
}

export function classifyError(text) {
    const value = String(text ?? '');
    for (const rule of ERROR_RULES) {
        if (rule.re.test(value)) return { kind: rule.kind, label: rule.label, advice: rule.advice };
    }
    return { kind: 'retry', label: '', advice: '' };
}

/** 报错里写的「Please retry in 35.1s」「retryDelay: 35s」：按它等，比自己猜的准。认不出返回 null */
export function retryAfterSeconds(text) {
    const match = String(text ?? '').match(/retry (?:in|after) (\d+(?:\.\d+)?)\s*s|retryDelay\W{0,4}(\d+(?:\.\d+)?)s/i);
    if (!match) return null;
    return Math.ceil(Number(match[1] ?? match[2]));
}

/** 限流时等多久：报错里写了就按它（多等两秒），没写等一分钟；最多两分钟 */
export function quotaDelay(text) {
    const after = retryAfterSeconds(text);
    return Math.min(after ? after + 2 : 60, 120);
}
