// 导出本卷正文的弹窗：列出找到的各章，确认文件名后下载 txt。只读，不改对话也不改世界书。
import { isDiscarded, readVolume } from './volume.js';
import { messageText } from './textfilter.js';
import { countChars } from './wordcount.js';
import { buildVolumeText, chapterBody, exportFileName, missingNumbers, pickChapters } from './volume-export.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * 用浏览器下载，不走酒馆服务器：文件直接存到这台电脑的下载目录。
 * UTF-8 不加 BOM：常见阅读器都能认，加了 BOM 的话有些软件会把它当成第一个字显示出来。
 */
function download(text, fileName) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function showExportDialog({ getContext, notice, target }) {
    const context = getContext();
    const volume = readVolume(context);
    // 文字按「页面上看到的正文」取（过正则、去思考、去掉附带的定稿资料），和定稿、字数统计用的是同一份
    const messages = context.chat
        .map((message, index) => ({ message, index }))
        // 不建分支回退时作废的旧章不导出：新写到第 7 章时，旧的第 8～10 章还留在对话里
        .filter(({ message }) => !message.is_user && !isDiscarded(message))
        .map(({ message, index }) => ({ index, text: messageText(context, message) }));
    const all = pickChapters(messages);

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>导出本卷正文</h3>
        <p class="novel-workflow-hint">把这个对话里写的正文按章号排好，导出成一个 txt（UTF-8）。每章取最后一版：按审稿意见改过、压缩扩写过的取改后的，定稿时被隐藏的章节也算。只认第一行是章号标题的回复。</p>
        <p data-summary></p>
        <label class="novel-workflow-history-row"><input data-archived type="checkbox"> <span data-archived-label></span></label>
        <details><summary>各章明细</summary><div data-list class="novel-workflow-evidence"></div></details>
        <label>文件名<input data-name class="text_pole"></label>
        <div class="novel-workflow-actions">
            <button data-download type="button" class="menu_button">下载 txt</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const archivedBox = $('[data-archived]');
    const nameInput = $('[data-name]');
    const summary = $('[data-summary]');
    const list = $('[data-list]');
    const downloadButton = $('[data-download]');
    const status = $('[data-status]');

    const unarchived = all.filter(chapter => chapter.number > volume.archivedThrough).length;
    $('[data-archived-label]').textContent = `只导出已定稿的章（定稿到第 ${volume.archivedThrough} 章${unarchived ? `，有 ${unarchived} 章还没定稿` : ''}）`;
    archivedBox.disabled = !unarchived;
    // 文件名用户改过就不再跟着勾选框自动变
    let nameEdited = false;
    nameInput.addEventListener('input', () => {
        nameEdited = true;
    });

    const chosen = () => (archivedBox.checked ? all.filter(chapter => chapter.number <= volume.archivedThrough) : all);

    function render() {
        const chapters = chosen();
        const total = chapters.reduce((sum, chapter) => sum + countChars(chapter.text), 0);
        const missing = missingNumbers(chapters);
        summary.textContent = chapters.length
            ? `${chapters.length} 章（第 ${chapters[0].number}–${chapters.at(-1).number} 章），共约 ${total} 字${missing.length ? `；中间缺第 ${missing.join('、')} 章（没写，或第一行没有章号标题）` : ''}`
            : '没有找到可导出的正文（回复第一行要是「第N章」这样的标题）。';
        summary.dataset.tone = missing.length || !chapters.length ? 'warn' : '';
        summary.className = missing.length || !chapters.length ? 'novel-workflow-hint' : '';
        list.replaceChildren();
        for (const chapter of chapters) {
            const heading = chapterBody(chapter.text).split('\n', 1)[0];
            const line = el('div', 'novel-workflow-quote');
            line.append(el('span', '', heading));
            const notes = [`约 ${countChars(chapter.text)} 字`, chapter.number <= volume.archivedThrough ? '已定稿' : '未定稿'];
            if (chapter.versions > 1) notes.push(`共 ${chapter.versions} 版，取最后一版`);
            line.append(el('span', 'novel-workflow-hint', ` · ${notes.join(' · ')}`));
            list.append(line);
        }
        if (!nameEdited) nameInput.value = exportFileName({ book: target.name, volume: volume.volume, chapters });
        downloadButton.disabled = !chapters.length;
    }
    archivedBox.addEventListener('change', render);

    downloadButton.addEventListener('click', () => {
        const chapters = chosen();
        if (!chapters.length) return;
        let name = nameInput.value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || exportFileName({ book: target.name, volume: volume.volume, chapters });
        if (!/\.txt$/i.test(name)) name += '.txt';
        download(buildVolumeText(chapters), name);
        status.textContent = `已下载「${name}」（${chapters.length} 章）。`;
        notice(`已导出 ${chapters.length} 章到「${name}」。`, 'success');
    });

    render();
    const { Popup, POPUP_TYPE } = getContext();
    await new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' }).show();
}
