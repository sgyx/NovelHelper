// 导出本卷正文为 txt：每章取对话里最后一版，按章号排好拼起来。纯逻辑（不碰酒馆接口），弹窗在 export-dialog.js。
import { leadingChapter, parseOutline } from './volume.js';

/**
 * 从对话消息里挑出每章的最终版。messages 是 [{ index, text }]（已排除用户消息、文字已清理过）。
 * 同一章出现多次（初稿、按审稿意见改过的、压缩扩写过的）取最后一次：定稿时取的也是最后一版，
 * 前面的版本定稿时会被隐藏，但隐藏的消息照样在对话里，所以这里不看隐藏与否。
 * 排纲回复的开头也可能是「第1章」，按章节卡格式能解析出卡的不算正文。
 */
export function pickChapters(messages) {
    const latest = new Map();
    for (const message of messages) {
        const number = leadingChapter(message.text);
        if (number === null) continue;
        if (parseOutline(message.text).cards.length) continue;
        const versions = (latest.get(number)?.versions ?? 0) + 1;
        latest.set(number, { number, index: message.index, text: message.text, versions });
    }
    return [...latest.values()].sort((a, b) => a.number - b.number);
}

/**
 * 一章的导出文字：从章号标题那一行开始（前面混进来的状态栏之类丢掉），
 * 标题去掉 Markdown 的 #、加粗符号，正文末尾模型加的分隔线去掉，多余空行压成一个。
 */
export function chapterBody(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    let start = lines.findIndex(line => leadingChapter(line) !== null);
    if (start < 0) start = 0;
    const [title, ...rest] = lines.slice(start);
    const heading = title.replace(/^\s*(?:#{1,6}\s*)?/, '').replace(/\*\*/g, '').trim();
    const body = rest.map(line => line.replace(/\s+$/, '')).join('\n')
        .replace(/(?:\n[ \t]*[-—=_*~·]{3,}[ \t]*)+\s*$/, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return body ? `${heading}\n\n${body}` : heading;
}

/** 整卷：章与章之间空两行，阅读器按「第N章」分章时不会把上一章的尾巴算进下一章。 */
export function buildVolumeText(chapters) {
    return `${chapters.map(chapter => chapterBody(chapter.text)).join('\n\n\n')}\n`;
}

/** 起止之间缺的章号（没写，或者写了但第一行没有章号标题、认不出来）。 */
export function missingNumbers(chapters) {
    if (chapters.length < 2) return [];
    const have = new Set(chapters.map(chapter => chapter.number));
    const missing = [];
    for (let n = chapters[0].number; n <= chapters.at(-1).number; n++) if (!have.has(n)) missing.push(n);
    return missing;
}

/** 「书名 第3卷（第1-30章）.txt」。文件名里不能有的字符换成下划线（Windows 上 \/:*?"<>| 都不行）。 */
export function exportFileName({ book, volume, chapters }) {
    const name = String(book ?? '').trim() || '小说';
    const vol = Number.isInteger(volume) && volume > 0 ? ` 第${volume}卷` : '';
    const first = chapters[0]?.number;
    const last = chapters.at(-1)?.number;
    const range = first === undefined ? '' : first === last ? `（第${first}章）` : `（第${first}-${last}章）`;
    return `${name}${vol}${range}.txt`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
}
