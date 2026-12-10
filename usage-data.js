// 请求用量统计的纯逻辑：记一笔、按条件汇总、清掉太旧的。不碰酒馆接口，方便单独用 node 测。
//
// 为什么记「字数」不记 token：插件发后台请求走的 generateRaw / 连接配置，两条路都拿不到接口回的 usage；
// 正文在聊天里生成，酒馆也不把 usage 交给扩展。字数是插件自己能准确数出来的，token 只在弹窗里按当前分词器估一个比例。
//
// 存法：一个扁平对象，键是「日期|书名|步骤|模型」，值是 [次数, 发送字数, 回复字数, 失败次数]。
// 扁平是为了好合并、好裁剪；按天分是为了能看「今天 / 最近 7 天」花了多少。

export const KEEP_DAYS = 90;
const SEP = '|';

export function emptyUsage() {
    return { since: null, rows: {} };
}

/** 读设置里存的用量，格式不对就当空的（旧版本没有这一项） */
export function readUsage(saved) {
    if (!saved || typeof saved !== 'object' || !saved.rows || typeof saved.rows !== 'object') return emptyUsage();
    return { since: typeof saved.since === 'string' ? saved.since : null, rows: saved.rows };
}

/** 本地日期 YYYY-MM-DD。按本地时区算「今天」，不然晚上 8 点以后的请求会算到明天去 */
export function dayOf(date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const clean = value => String(value ?? '').replaceAll(SEP, '｜').trim();

/** 发送内容的字数：消息数组里每条的正文加起来（多模态的数组内容按 JSON 算，图片不会出现在这里） */
export function messageChars(messages) {
    let total = 0;
    for (const message of Array.isArray(messages) ? messages : []) {
        const content = message?.content;
        total += typeof content === 'string' ? content.length : content ? JSON.stringify(content).length : 0;
    }
    return total;
}

/** 记一笔。原地改 store 并返回它；failed = 请求失败（照样算一次，失败的请求多半也计了输入） */
export function addUsage(store, { day = dayOf(), book, task, model, inChars = 0, outChars = 0, failed = false }) {
    const key = [day, clean(book) || '（未绑定作品）', clean(task) || 'other', clean(model) || '（未知模型）'].join(SEP);
    const row = Array.isArray(store.rows[key]) ? store.rows[key] : [0, 0, 0, 0];
    row[0] += 1;
    row[1] += Math.max(0, Number(inChars) || 0);
    row[2] += Math.max(0, Number(outChars) || 0);
    row[3] += failed ? 1 : 0;
    store.rows[key] = row;
    if (!store.since || day < store.since) store.since = day;
    return store;
}

/** 正文回复到了：把回复字数加到最近记的那一笔上（请求时还不知道回复多长） */
export function addReply(store, { day = dayOf(), book, task, model, outChars = 0 }) {
    const key = [day, clean(book) || '（未绑定作品）', clean(task) || 'other', clean(model) || '（未知模型）'].join(SEP);
    const row = store.rows[key];
    if (!Array.isArray(row)) return store;
    row[2] += Math.max(0, Number(outChars) || 0);
    return store;
}

/** 去掉 keepDays 天以前的。返回去掉了几条 */
export function pruneUsage(store, today = dayOf(), keepDays = KEEP_DAYS) {
    const [y, m, d] = today.split('-').map(Number);
    const cutoff = dayOf(new Date(y, m - 1, d - keepDays + 1));
    let removed = 0;
    for (const key of Object.keys(store.rows)) {
        if (key.split(SEP)[0] < cutoff) {
            delete store.rows[key];
            removed++;
        }
    }
    const days = Object.keys(store.rows).map(key => key.split(SEP)[0]).sort();
    store.since = days[0] ?? null;
    return removed;
}

/** 某个范围的起始日期：today / 7 / 30 / all */
export function rangeStart(range, today = dayOf()) {
    if (range === 'all') return '';
    if (range === 'today') return today;
    const [y, m, d] = today.split('-').map(Number);
    return dayOf(new Date(y, m - 1, d - Number(range) + 1));
}

/**
 * 按条件汇总。by：'task' | 'model' | 'book' | 'day'。
 * 返回 { rows: [{ key, count, inChars, outChars, failed }]（按发送字数从多到少，day 按日期倒序）, total, books }
 */
export function summarize(store, { from = '', book = '', by = 'task' } = {}) {
    const index = { day: 0, book: 1, task: 2, model: 3 }[by] ?? 2;
    const groups = new Map();
    const total = { count: 0, inChars: 0, outChars: 0, failed: 0 };
    const books = new Set();
    for (const [key, row] of Object.entries(store.rows)) {
        const parts = key.split(SEP);
        books.add(parts[1]);
        if (from && parts[0] < from) continue;
        if (book && parts[1] !== book) continue;
        const name = parts[index];
        const group = groups.get(name) ?? { key: name, count: 0, inChars: 0, outChars: 0, failed: 0 };
        group.count += row[0];
        group.inChars += row[1];
        group.outChars += row[2];
        group.failed += row[3];
        groups.set(name, group);
        total.count += row[0];
        total.inChars += row[1];
        total.outChars += row[2];
        total.failed += row[3];
    }
    const rows = [...groups.values()].sort(by === 'day' ? (a, b) => (a.key < b.key ? 1 : -1) : (a, b) => b.inChars + b.outChars - (a.inChars + a.outChars));
    return { rows, total, books: [...books].sort() };
}

/** 12345 → 「1.2 万」，给表格用 */
export function formatChars(n) {
    if (n >= 100000000) return `${(n / 100000000).toFixed(2)} 亿`;
    if (n >= 10000) return `${(n / 10000).toFixed(1)} 万`;
    return String(Math.round(n));
}
