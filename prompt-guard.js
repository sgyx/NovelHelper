// 给「放在提示词里」的注入兜底。
// 酒馆（Chat Completion）把位置为 IN_PROMPT 的扩展注入挂在 Main Prompt 旁边：
// 预设的提示词顺序里压根没有 Main Prompt 这一项时（有些第三方预设就是这样，关掉不算，关掉酒馆会补一个空的），
// 这些注入被静默丢掉 —— 不报错，聊天记录照常发出去，AI 只是看不到底稿，回一句「还没导入底稿」。
// 不能改成 IN_CHAT 绕开：那样底稿就成了聊天记录里的一条，讨论长了按预算从最早的消息裁，最先被裁掉的就是它。
// 所以注入方式不变，只在请求组好之后检查一遍，缺了才补。

/** 消息内容转成文本：多模态消息的 content 是数组 */
function contentText(message) {
    const content = message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : String(part?.text ?? '')).join('\n');
    return '';
}

/**
 * 认一段注入用它的第一行开头：整段比对不行，酒馆会替换宏、合并相邻的系统消息。
 * 第一行都是插件自己写的标题（【作者导入的大纲底稿】……），不含宏。
 */
export function injectionProbe(text) {
    const firstLine = String(text ?? '').trim().split('\n')[0].trim();
    return firstLine.slice(0, 60);
}

/**
 * 请求里缺了哪段就补哪段，插在开头的系统消息后面（它是背景资料，和挂在 Main Prompt 旁边时的位置一致）。
 * 直接改 chat 数组（酒馆的事件就是让扩展这样改的），返回补了几段。
 */
export function ensureInjections(chat, texts) {
    if (!Array.isArray(chat)) return 0;
    const all = chat.map(contentText).join('\n');
    const missing = texts.map(text => String(text ?? '').trim()).filter(text => {
        const probe = injectionProbe(text);
        return probe && !all.includes(probe);
    });
    if (!missing.length) return 0;
    let at = chat.findIndex(message => message?.role !== 'system');
    if (at < 0) at = chat.length;
    chat.splice(at, 0, { role: 'system', content: missing.join('\n\n') });
    return missing.length;
}
