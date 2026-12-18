// 清理后台任务的模型输出：去掉思考过程、预设要求的格式外壳。
//
// 来源有两种：预设条目要求模型先写思考再作答（勾选了「附带预设条目」时），
// 或者模型 / 中转把思考直接放在正文里返回。剧情状态、条目都是要写进世界书的，
// 思考内容混进去会每次请求都发出去，下次定稿又被当成「旧状态」喂回模型，越积越多。
// JSON 类任务也受影响：思考里常有花括号，会让「取第一个 { 到最后一个 }」解析失败。

const THINK_TAGS = ['think', 'thinking', 'reasoning', 'thought', 'thoughts', '思考', '思维链'];

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * extraPairs：额外的成对分隔符，例如酒馆「推理格式」里设置的前缀和后缀。
 * 处理顺序：成对的块整段删 → 只剩结束标记的（开头被吃掉了）删到最后一个结束标记 →
 * 开头有开始标记却一直没结束的（多半是思考写到一半被截断）从标记删到结尾。
 */
export function cleanModelOutput(raw, extraPairs = [], { keepShell = false } = {}) {
    let { text } = stripThinking(raw, extraPairs);
    // 预设常用的 HTML 注释（状态栏、备注）也不该进世界书。
    text = text.replace(/<!--[\s\S]*?-->/g, '');
    // 有的预设要求把正式回答包在 <content> 里：有就只取里面的。
    // keepShell：找正文结尾的【定稿资料】时不剥外壳 —— 模型常把它写在 </content> 后面，剥了就没了。
    if (keepShell) return text.trim();
    const wrapped = [...text.matchAll(/<content>([\s\S]*?)<\/content>/gi)];
    if (wrapped.length) text = wrapped.at(-1)[1];
    return text.trim();
}

// 每对分隔符要用的四个正则。以前每条消息、每对分隔符都现编一遍（约 30 对），读聊天时每条消息都要过一次，
// 大对话里一次刷新就是几万次编译。缓存只存正则本身：全局正则在 replace / matchAll 里不带状态（replace 从头开始、matchAll 复制一份），
// 另外两个不带 g，test 也不留 lastIndex
const pairRegexCache = new Map();
function pairRegexes(open, close) {
    const key = `${open}\u0000${close}`;
    let found = pairRegexCache.get(key);
    if (!found) {
        found = {
            block: new RegExp(`${escape(open)}[\\s\\S]*?${escape(close)}`, 'gi'),
            close: new RegExp(escape(close), 'gi'),
            open: new RegExp(escape(open), 'i'),
            openAtStart: new RegExp(`^\\s*${escape(open)}`, 'i'),
        };
        pairRegexCache.set(key, found);
    }
    return found;
}

/** 去思考的那几步。cut = 开头有开始标记却一直没结束、整段删掉了 —— 思考没写完回复就停了 */
function stripThinking(raw, extraPairs) {
    let text = String(raw ?? '');
    let cut = false;
    const pairs = [
        ...extraPairs.filter(([open, close]) => open && close),
        ...THINK_TAGS.map(tag => [`<${tag}>`, `</${tag}>`]),
    ];
    for (const [open, close] of pairs) {
        text = text.replace(pairRegexes(open, close).block, '');
    }
    for (const [open, close] of pairs) {
        const re = pairRegexes(open, close);
        const matches = [...text.matchAll(re.close)];
        if (matches.length && !re.open.test(text)) {
            const last = matches.at(-1);
            text = text.slice(last.index + last[0].length);
        }
        if (re.openAtStart.test(text)) {
            text = '';
            cut = true;
        }
    }
    return { text, cut };
}

/**
 * 回复非空、清理后却没剩正文时，是哪一种：三种的解决办法完全不同，混成一句「可能被截断」作者只能挨个试。
 * - cut：思考没写完就停了，多半是撞上最大长度，调大才有用；
 * - thinking：思考写完了（或只剩注释、空的 <content>），后面没写正文，调大没用，要去掉要求思考的条目或换模型；
 * - filtered：内置清理后还有字，是后面的步骤（酒馆正则、去 HTML 卡片）清空的；textfilter.js 的 emptyReasonOf 再分是哪一步。
 * 只看文字判断：两条路拿到的都只是回复文字，拿不到接口的 finish_reason。
 */
export function emptyReason(raw, extraPairs = []) {
    if (cleanModelOutput(raw, extraPairs)) return 'filtered';
    return stripThinking(raw, extraPairs).cut ? 'cut' : 'thinking';
}
