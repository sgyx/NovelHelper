// 「导入已有大纲」弹窗：选文件或粘贴，看一眼分节结果，存进当前对话。为什么这样做见 draft.js。
import { METADATA_KEY } from './st-api.js';
import { activeChat } from './world-state.js';
import { readVolume, writeVolume } from './volume.js';
import { draftVolumeCheck, splitDraft } from './draft.js';
import { decode } from './chunking.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const charCount = text => [...String(text ?? '')].length;
const MODE_NOTES = {
    markdown: '按 Markdown 标题（#、##、###）分节',
    plain: '没有 Markdown 标题，按「第一卷」「一、」「【人物】」这类独占一行的标题分节',
    chunk: '没认出标题，按段落大约每 1500 字分一节。有标题的话分节更准，修改时也更省',
};

/**
 * 读文本文件。编码识别和「续写已有小说」共用 chunking.js 的 decode：
 * 国内常见的 txt 大纲多是 GBK 存的，记事本存成「Unicode」的是 UTF-16，两处各写一套规则迟早不一致。
 */
export async function readTextFile(file) {
    return decode(await file.arrayBuffer()).text.replace(/^\uFEFF/, '');
}

/** 第一个一级标题或文件名当书名候选 */
function guessTitle(text, fileName) {
    const heading = String(text).match(/^\s*#\s+(.+)$/m)?.[1]?.replace(/[《》]/g, '').trim();
    if (heading && charCount(heading) <= 20) return heading;
    return String(fileName ?? '').replace(/\.[^.]+$/, '').trim();
}

export async function showDraftDialog({ getContext, notice, onImported }) {
    const context = getContext();
    const chat = activeChat(context);
    const volume = readVolume(context);
    // 和借设定一样只在「还不属于任何作品」的对话里导入：绑了书、在写某一卷、续写或借设定的对话，底稿会和那边的数据混在一起
    if (context.chatMetadata?.[METADATA_KEY] || volume.volume != null || volume.cards.length || volume.continuation || volume.borrowed) {
        throw new Error('这个对话已经属于某部作品了。新开一个对话再导入大纲（导入后在那个对话里讨论修改，再新建小说世界书）。');
    }

    const root = el('div', 'novel-workflow-book-rules novel-workflow-draft');
    root.append(el('h3', '', '导入已有大纲'));
    root.append(el('p', 'novel-workflow-hint',
        '已经写好了整份大纲（比如用别的模型写的），想直接拿来建书、在上面改几处时用。导入后底稿原样存在这个对话里，讨论时每次请求都会带上它；'
        + '要改的地方在对话里说，输入框上方「规划提示词」里有导入大纲专用的几步。定下来后点「新建小说世界书」：先把讨论里的修改落到底稿上，'
        + '再按节归位——分卷大纲这些计划原文放进全书总纲（不重写、不压缩），写作规范进本书设置，人物拆成条目，人物戏份整理成故事线。'));
    if (volume.draft) {
        const note = el('p', 'novel-workflow-hint', `这个对话已经导入过《${volume.draft.title || '未命名'}》（约 ${charCount(volume.draft.text)} 字）。再导入会替换它。`);
        note.dataset.tone = 'warn';
        root.append(note);
    }

    // 酒馆全局把 input[type=file] 设成 display:none，原生的选文件控件看不见，只能用自己的按钮代点
    const fileRow = el('div', 'novel-workflow-book-rules-field');
    const file = el('input');
    file.type = 'file';
    file.hidden = true;
    file.accept = '.md,.markdown,.txt,text/plain,text/markdown';
    const pickButton = el('button', 'menu_button', '选择文件…');
    pickButton.type = 'button';
    pickButton.addEventListener('click', () => file.click());
    const pickRow = el('div', 'novel-workflow-actions');
    pickRow.append(pickButton, el('span', 'novel-workflow-hint', '.md 或 .txt，UTF-8 和 GBK 编码都认；也可以直接粘贴到下面的框里。'), file);
    fileRow.append(el('b', '', '选文件'), pickRow);
    const titleRow = el('label', 'novel-workflow-book-rules-field');
    const title = el('input', 'text_pole');
    titleRow.append(el('b', '', '书名（可以先不填）'), title);
    const textRow = el('label', 'novel-workflow-book-rules-field');
    const area = el('textarea', 'text_pole');
    area.rows = 12;
    area.placeholder = '也可以直接把大纲粘贴到这里。';
    textRow.append(el('b', '', '大纲原文'), el('span', 'novel-workflow-hint', '导入的就是这里的内容，可以先删掉不想要的部分。'), area);
    const summary = el('p', 'novel-workflow-hint');
    summary.setAttribute('role', 'status');
    const volumeNote = el('p', 'novel-workflow-hint');
    const outlineList = el('details');
    const sectionsList = el('ol', 'novel-workflow-draft-sections');
    outlineList.append(el('summary', '', '分节结果'), sectionsList);
    const actions = el('div', 'novel-workflow-actions');
    const importButton = el('button', 'menu_button', '导入');
    importButton.type = 'button';
    const removeButton = el('button', 'menu_button', '移除已导入的底稿');
    removeButton.type = 'button';
    removeButton.hidden = !volume.draft;
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    actions.append(importButton, removeButton, status);
    root.append(fileRow, titleRow, textRow, summary, volumeNote, outlineList, actions);

    if (volume.draft) {
        area.value = volume.draft.text;
        title.value = volume.draft.title ?? '';
    }
    let source = volume.draft?.source ?? '';
    let busy = false;

    function render() {
        const text = area.value;
        sectionsList.replaceChildren();
        if (!text.trim()) {
            summary.textContent = '还没有内容。';
            volumeNote.textContent = '';
            importButton.disabled = true;
            return;
        }
        const { mode, sections } = splitDraft(text);
        for (const section of sections) sectionsList.append(el('li', '', `${section.title}（${charCount(section.text.trim())} 字）`));
        summary.textContent = `约 ${charCount(text)} 字，${MODE_NOTES[mode]}，共 ${sections.length} 节。`;
        summary.dataset.tone = mode === 'chunk' ? 'warn' : '';
        const check = draftVolumeCheck(text);
        volumeNote.textContent = check.note;
        volumeNote.dataset.tone = check.tone;
        importButton.disabled = busy;
    }
    area.addEventListener('input', render);
    render();

    file.addEventListener('change', async () => {
        const picked = file.files?.[0];
        if (!picked) return;
        try {
            const text = await readTextFile(picked);
            area.value = text;
            source = picked.name;
            if (!title.value.trim()) title.value = guessTitle(text, picked.name);
            status.textContent = `已读入「${picked.name}」。`;
        } catch (error) {
            status.textContent = `读取失败：${error.message || error}`;
        }
        // 清掉选择，同一个文件改过之后再选一次也能触发 change
        file.value = '';
        render();
    });

    importButton.addEventListener('click', async () => {
        const text = area.value.trim();
        if (!text || busy) return;
        busy = true;
        render();
        try {
            const live = getContext();
            const now = activeChat(live);
            if (now.avatar !== chat.avatar || now.chatId !== chat.chatId) throw new Error('对话已切换，请在要导入的对话里重新打开。');
            const draft = { title: title.value.trim(), text, source, importedAt: Date.now() };
            // 新建世界书弹窗里按旧底稿生成的中间结果一起清掉（见 newbook-state.js）
            await writeVolume(live, { ...readVolume(live), draft, newBook: null });
            notice(`已导入${draft.title ? `《${draft.title}》` : '大纲'}。要改的地方在对话里说；不用改的话直接点「新建小说世界书」。`, 'success');
            onImported?.();
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '导入失败。';
        } finally {
            busy = false;
            render();
        }
    });

    removeButton.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        try {
            const live = getContext();
            await writeVolume(live, { ...readVolume(live), draft: null, newBook: null });
            notice('已移除这个对话里的大纲底稿。', 'success');
            onImported?.();
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '移除失败。';
        } finally {
            busy = false;
        }
    });

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    await popup.show();
}
