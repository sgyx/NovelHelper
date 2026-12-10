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
 * 截断的回复配不上，返回 null。
 */
function balancedFrom(text, start) {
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
    return null;
}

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

/** 在一段文字里按顺序试每个开括号（最多试 30 个，防止超长正文里到处是括号拖慢） */
function searchIn(text, open) {
    let tried = 0;
    for (let at = text.indexOf(open); at >= 0 && tried < 30; at = text.indexOf(open, at + 1), tried++) {
        const piece = balancedFrom(text, at);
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
    const close = open === '[' ? ']' : '}';
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start >= 0 && end > start) {
        const loose = tryParse(text.slice(start, end + 1));
        if (loose.ok && fits(loose.value, open)) return loose.value;
    }
    throw new Error(FAIL);
}
