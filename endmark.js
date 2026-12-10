// 结束标记：判断按标记拆分的文本任务有没有被最大长度截断。纯逻辑，不碰酒馆接口，方便单独测试。
//
// 为什么需要：JSON 任务被截断会解析失败、直接报错；但剧情状态、收卷三段、续写分段档案这类
// 「按标记拆段」的文本任务被截断时，只是最后一段悄悄变短，照样能拆、能写回 ——
// 收卷时最后一段是总纲修订，截断了就是一份残缺的总纲。
// 酒馆的 generateRaw / 连接配置请求都不告诉插件 finish_reason，只能让模型写完时自己落一个标记，
// 没看到标记就当作可能被截断。模型偶尔会漏写，所以只提醒、取消默认勾选，不拦。
export const END_MARK = '【完】';
export const END_RULE = `全部写完后，最后单独一行写「${END_MARK}」。`;

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 找按标记拆段用的分段标记（【卷回顾】【剧情状态】这类）的位置，优先认写在行首的。
 * 为什么：内容里顺带提到标记名时（卷回顾里写「她读到的【前情提要】」），按第一次出现的位置切，
 * 会从句子中间切开，后半段错位进下一个字段。提示词要求标记单独一行，模型照做时标记总在行首；
 * 行首（前面只有空白、#、*、>）一个都找不到时，才退回到任意位置，兼容把标记接在一句话后面的模型。
 * last：取最后一个（【未定】【变化依据】这类收尾的段）。返回标记本身的下标，找不到返回 -1。
 */
export function findMark(text, mark, { last = false } = {}) {
    const source = String(text ?? '');
    const re = new RegExp(`(?:^|\\n)[ \\t\u3000#*>]*${escapeRe(mark)}`, 'g');
    let found = -1;
    for (const match of source.matchAll(re)) {
        found = match.index + match[0].length - mark.length;
        if (!last) break;
    }
    if (found >= 0) return found;
    return last ? source.lastIndexOf(mark) : source.indexOf(mark);
}

// 标记后面允许跟一点收尾（代码块的 ```、句号、空白），再多就不算「写在最后」
const TAIL_SLACK = 12;

/**
 * 去掉结束标记，返回正文和是否完整。
 * 标记出现在中间（模型写完标记又接着写了一大段）不算完整，但标记本身照样去掉，免得混进世界书。
 */
export function takeEnd(text) {
    const raw = String(text ?? '');
    const at = raw.lastIndexOf(END_MARK);
    // 模型常把标记加粗（**【完】**）或当标题（### 【完】）：标记两边的 *、#、> 也算收尾，不然 ** 会留在最后一段里
    const tail = at >= 0 ? raw.slice(at + END_MARK.length).replace(/[\s`。.*#>]/g, '') : '';
    const complete = at >= 0 && tail.length <= TAIL_SLACK;
    const body = complete ? raw.slice(0, at).replace(/[ \t#*>]*$/, '') : raw;
    return { text: body.split(END_MARK).join('').trimEnd(), complete };
}

/** 一段文字里几个标记谁排在最后：截断只会伤到最后一段。返回标记本身，一个都没有时返回 null。 */
export function lastSection(text, marks) {
    let best = null;
    let bestAt = -1;
    for (const mark of marks) {
        const at = String(text ?? '').lastIndexOf(mark);
        if (at > bestAt) {
            best = mark;
            bestAt = at;
        }
    }
    return best;
}
