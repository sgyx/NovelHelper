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
    let text = String(raw ?? '');
    const pairs = [
        ...extraPairs.filter(([open, close]) => open && close),
        ...THINK_TAGS.map(tag => [`<${tag}>`, `</${tag}>`]),
    ];
    for (const [open, close] of pairs) {
        text = text.replace(new RegExp(`${escape(open)}[\\s\\S]*?${escape(close)}`, 'gi'), '');
    }
    for (const [open, close] of pairs) {
        const closeRe = new RegExp(escape(close), 'gi');
        const matches = [...text.matchAll(closeRe)];
        if (matches.length && !new RegExp(escape(open), 'i').test(text)) {
            const last = matches.at(-1);
            text = text.slice(last.index + last[0].length);
        }
        const openAtStart = new RegExp(`^\\s*${escape(open)}`, 'i');
        if (openAtStart.test(text)) text = '';
    }
    // 预设常用的 HTML 注释（状态栏、备注）也不该进世界书。
    text = text.replace(/<!--[\s\S]*?-->/g, '');
    // 有的预设要求把正式回答包在 <content> 里：有就只取里面的。
    // keepShell：找正文结尾的【定稿资料】时不剥外壳 —— 模型常把它写在 </content> 后面，剥了就没了。
    if (keepShell) return text.trim();
    const wrapped = [...text.matchAll(/<content>([\s\S]*?)<\/content>/gi)];
    if (wrapped.length) text = wrapped.at(-1)[1];
    return text.trim();
}
