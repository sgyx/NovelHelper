/**
 * 从模型回复里取 JSON（纯逻辑，不引用酒馆模块，可以直接用 node 测）。
 *
 * 为什么不再用「第一个 { 到最后一个 }」：预设常在 JSON 后面附状态栏（`<状态栏>{时间:夜}</状态栏>`），
 * 最后一个 } 落在状态栏里，截出来的片段永远解析失败；而建书、续写转世界书都是大请求，失败一次就白付一次钱。
 * 所以按括号配对取「第一个完整的对象」，解析不过再做两种最常见的修复：
 * 字符串里原样换行（几百字的总纲、设定很容易出现）和尾逗号。
 */

/** 解析失败时抛出的错误：各调用方会换成自己的提示文字，这里的文字只用于调试 */
const FAIL = 'no json';

/**
 * 回复写到一半就停了（JSON 开了头、没收尾）时的报错。调用方要原样抛给作者（见 jsonFailure），
 * 不能换成「没有返回可读取的结果」：那样作者只会原样重试，撞上同一个最大长度，再白付一次钱。
 * 措辞避开「太长」「超出…长度」「超时」：chunking.js 的 isTooLongError、自动写本卷的 classifyError 按报错文字分类，
 * 这种要落到默认的「可重试」。
 */
export const TRUNCATED_JSON = '模型的回复写到一半就停了，结果不完整（多半是撞上了最大长度）。请点开弹窗里「模型」一行下的「预设条目与回复长度」，把最大长度调大（比如翻一倍）后重试';

/** catch 里用：截断的报错原样抛，其余换成调用方自己的提示 */
export function jsonFailure(error, message) {
    return error?.truncated ? error : new Error(message);
}

const truncatedError = () => Object.assign(new Error(TRUNCATED_JSON), { truncated: true });

/** 代码块里的内容优先：```json … ``` 外面的话常常也带花括号（举例、状态栏） */
function fencedBlocks(text) {
    const blocks = [];
    const re = /```[a-zA-Z]*[ \t]*\n?([\s\S]*?)```/g;
    let match;
    while ((match = re.exec(text))) blocks.push(match[1]);
    return blocks;
}

/**
 * 从 start（一个 { 或 [）开始按括号配对，跳过字符串里的括号，返回配对完整的那一段。
 * 截断的回复配不上，返回 null。cut 传了数组时，走到文末还没配完（而不是括号对不上）就往里放一个 true。
 */
function balancedFrom(text, start, cut = null) {
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
        else if (ch === '}' || ch === ']') {
            // 括号对不上（模型写坏了）：别硬配，交给后面的兜底
            if (stack.pop() !== ch) return null;
            if (!stack.length) return text.slice(start, i + 1);
        }
    }
    cut?.push(true);
    return null;
}

// 像 JSON 的开头：{" 、[{ 、[" 。说明文字里的「{title}」「{时间:夜」不算，免得一个没配上的花括号被当成截断
const JSON_START_RE = /^[{[]\s*["{[]/;

/**
 * 两种修复，都只在字符串外 / 字符串内各自生效，不会误改正文里的逗号和换行：
 * 1. 字符串里的原样控制字符（换行、制表）转义；
 * 2. 字符串外 `,` 后面紧跟 } 或 ] 的尾逗号删掉。
 */
export function repairJson(source) {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (inString) {
            if (escaped) {
                escaped = false;
                out += ch;
            } else if (ch === '\\') {
                escaped = true;
                out += ch;
            } else if (ch === '"') {
                inString = false;
                out += ch;
            } else if (ch.charCodeAt(0) < 0x20) {
                out += ch === '\n' ? '\\n' : ch === '\r' ? '\\r' : ch === '\t' ? '\\t' : `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
            } else {
                out += ch;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
        } else if (ch === ',') {
            let j = i + 1;
            while (j < source.length && /\s/.test(source[j])) j++;
            if (source[j] === '}' || source[j] === ']') continue;
            out += ch;
        } else {
            out += ch;
        }
    }
    return out;
}

function tryParse(candidate) {
    try {
        return { ok: true, value: JSON.parse(candidate) };
    } catch {
        try {
            return { ok: true, value: JSON.parse(repairJson(candidate)) };
        } catch {
            return { ok: false };
        }
    }
}

function fits(value, open) {
    return open === '[' ? Array.isArray(value) : Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 在一段文字里按顺序试每个开括号（最多试 30 个，防止超长正文里到处是括号拖慢）。
 * 遇到一个像 JSON、却到文末都没配完的开头就停（返回 cutAt）：后面的开括号都在它里面，
 * 以前会接着往里找，拿里面第一个完整的小对象当结果 —— 整理进总纲的回复被截断时，拿到的是 outline 的值
 * {head, volumes, remove}，于是报「规划结果里没有总纲」，作者怎么重试都一样。
 */
function searchIn(text, open) {
    let tried = 0;
    for (let at = text.indexOf(open); at >= 0 && tried < 30; at = text.indexOf(open, at + 1), tried++) {
        const cut = [];
        const piece = balancedFrom(text, at, cut);
        if (cut.length && JSON_START_RE.test(text.slice(at, at + 40))) return { ok: false, cutAt: at };
        if (!piece) continue;
        const result = tryParse(piece);
        if (result.ok && fits(result.value, open)) return result;
    }
    return { ok: false };
}

/**
 * 取模型回复里的 JSON。open = '{' 取对象（默认），'[' 取数组。取不到抛错，调用方换成自己的提示。
 * 顺序：代码块里 → 全文按括号配对 → 旧的「第一个开括号到最后一个闭括号」（截断后多出闭括号这类配不上的情况）。
 */
export function readJson(response, { open = '{' } = {}) {
    const text = String(response ?? '');
    for (const block of fencedBlocks(text)) {
        const result = searchIn(block, open);
        if (result.ok) return result.value;
    }
    const result = searchIn(text, open);
    if (result.ok) return result.value;
    if (result.cutAt !== undefined) throw truncatedError();
    const close = open === '[' ? ']' : '}';
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start >= 0 && end > start) {
        const loose = tryParse(text.slice(start, end + 1));
        if (loose.ok && fits(loose.value, open)) return loose.value;
    }
    throw new Error(FAIL);
}

/**
 * 截断的对象里，取已经写完的顶层字段：退到顶层最后一个逗号，补上右括号再解析。
 * 写到一半的那个字段整个不要（半截的数组、半句话都不能当结果用）。
 * 为什么要捡：整理进总纲这类大请求，最贵的总纲写在最前面、已经写完了，只是后面的新条目、故事线没写完，
 * 整个丢掉就得再付一次大请求的钱。返回 null 表示没有一个写完的字段。
 */
function salvageObject(text, start) {
    const stack = [];
    let inString = false;
    let escaped = false;
    let lastComma = -1;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{' || ch === '[') stack.push(ch);
        else if (ch === '}' || ch === ']') stack.pop();
        else if (ch === ',' && stack.length === 1) lastComma = i;
    }
    if (lastComma < 0) return null;
    const result = tryParse(`${text.slice(start, lastComma)}}`);
    return result.ok && fits(result.value, '{') ? result.value : null;
}

/**
 * 和 readJson 一样取对象，但回复被截断时不报错，而是返回已经写完的顶层字段：{ value, truncated }。
 * truncated 为 true 时调用方必须告诉作者哪些部分没拿到。一个字段都没写完的，照样抛截断的报错。
 */
export function readPartialJson(response) {
    const text = String(response ?? '');
    try {
        return { value: readJson(text), truncated: false };
    } catch (error) {
        if (!error?.truncated) throw error;
    }
    const at = searchIn(text, '{').cutAt;
    const value = at === undefined ? null : salvageObject(text, at);
    if (!value) throw truncatedError();
    return { value, truncated: true };
}
