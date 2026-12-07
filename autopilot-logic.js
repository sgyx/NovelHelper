// 自动写本卷的纯逻辑：运行记录的读写格式、审稿结论的判断、去掉照抄后续章节卡的意见、重试间隔。
// 不碰酒馆接口，方便单独用 node 测。
import { normalizeForMatch } from './evidence.js';

// 运行记录单独一个对话元数据键：刷新页面、断线后再点「开始」要能接着跑（审过的稿不重审、改过的不重改）。
// 不放进本卷数据：回退、重写这些流程会整份复制或改写本卷数据，运行记录不该跟着走。
export const RUN_KEY = 'novel_writing_workflow_autopilot';
// 有意为之：模型请求类问题自动重试，连续出错这么多次就停
export const MAX_ERRORS = 10;
// 正文短于这个字数就当作没写成（被拦截、只回了一句报错、中途断了）。这不是字数控制：
// 字数偏多偏少都照常往下走，只拦明显不是一章正文的回复。
export const MIN_REPLY_CHARS = 200;
const LOG_LIMIT = 300;

export function emptyRun() {
    return { until: null, review: true, pending: null, reviews: {}, revised: {}, log: [], lastStop: null };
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
        log: Array.isArray(saved.log) ? saved.log.slice(-LOG_LIMIT) : [],
        lastStop: saved.lastStop && typeof saved.lastStop === 'object' ? saved.lastStop : null,
    };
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

/** 第 n 次连续出错后等几秒再试：越错越慢，接口限流时别一直撞；最多半分钟。 */
export function retryDelay(errors) {
    return Math.min(5 * Math.max(1, errors), 30);
}
