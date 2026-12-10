// 「备份与恢复」弹窗：把一本书的世界书（含快照、重写副本）、全部讨论和卷对话、合并记录打包成一个 json 文件，
// 换电脑、换酒馆、误删世界书时用它整本恢复。哪些东西算这本书的、文件格式和校验见 backup-data.js。
import { METADATA_KEY, updateWorldInfoList } from './st-api.js';
import { activeBook, worldRequest } from './world-state.js';
import { saveBookData } from './snapshot.js';
import { bookRegistry, getSettings } from './settings.js';
import {
    backupFileName, baseBookName, buildBackup, chatFileName, describeBackup, parseBackup, relatedBookNames, relatedChats, restoreConflicts,
} from './backup-data.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function download(text, fileName) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    // 立刻回收会让部分浏览器下载到空文件，留一会儿
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function extensionVersion() {
    try {
        const response = await fetch(new URL('./manifest.json', import.meta.url), { cache: 'no-store' });
        return String((await response.json()).version ?? '');
    } catch {
        return '';
    }
}

/** 这个角色下的全部对话（带第一行的元数据）。 */
async function listChats(context, avatar) {
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ avatar_url: avatar, metadata: true }),
    });
    if (!response.ok) throw new Error(`读取对话列表失败（HTTP ${response.status}）。`);
    const data = await response.json();
    return Array.isArray(data) ? data : Object.values(data ?? {});
}

async function readChat(context, character, fileName) {
    const response = await fetch('/api/chats/get', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        cache: 'no-store',
        body: JSON.stringify({ ch_name: character.name, file_name: chatFileName(fileName), avatar_url: character.avatar }),
    });
    if (!response.ok) throw new Error(`读取对话「${chatFileName(fileName)}」失败（HTTP ${response.status}）。`);
    const messages = await response.json();
    if (!Array.isArray(messages) || !messages.length) throw new Error(`对话「${chatFileName(fileName)}」是空的或读不出来。`);
    return messages;
}

function currentCharacter(context) {
    if (context.groupId) throw new Error('群聊里用不了：请在单人聊天里操作。');
    const character = context.characters?.[context.characterId];
    if (!character) throw new Error('先打开一个角色的聊天。');
    return character;
}

/** 导出：读齐三处数据，打包下载。返回导出的摘要文字。 */
export async function exportBook(getContext, onProgress = () => {}) {
    const context = getContext();
    const character = currentCharacter(context);
    const target = activeBook(context);
    if (!target) throw new Error('这个对话还没有绑定作品世界书，不知道要备份哪本书。');
    const book = baseBookName(target.name);
    // 先把当前对话落盘：刚生成、刚改的消息可能还在防抖里没写进文件
    await context.saveChat?.();

    onProgress('正在读取世界书…');
    const allNames = (await worldRequest(context, 'list', {})).map(item => item.file_id);
    if (!allNames.includes(book)) throw new Error(`找不到主世界书「${book}」。`);
    const names = relatedBookNames(allNames, book);
    const worldBooks = [];
    for (const name of names) worldBooks.push({ name, data: await worldRequest(context, 'get', { name }) });

    onProgress('正在读取对话…');
    const chats = relatedChats(await listChats(context, character.avatar), names, METADATA_KEY);
    const chatData = [];
    for (const [index, chat] of chats.entries()) {
        onProgress(`正在读取对话 ${index + 1}/${chats.length}…`);
        chatData.push({ fileName: chat.file_name, messages: await readChat(context, character, chat.file_name) });
    }

    const backup = buildBackup({
        book,
        character,
        worldBooks,
        chats: chatData,
        registry: bookRegistry(context, book),
        extensionVersion: await extensionVersion(),
    });
    download(JSON.stringify(backup), backupFileName(book));
    const info = describeBackup(backup);
    return `已导出《${book}》：${info.books} 本世界书（含 ${info.snapshots} 份快照或副本），${info.chats} 个对话，共 ${info.messages} 条消息。`;
}

/** 恢复：世界书 → 对话 → 合并记录。中途失败时报告已经写了哪些，方便作者判断。 */
async function restoreBook(getContext, backup, onProgress) {
    const context = getContext();
    const character = currentCharacter(context);
    const done = [];
    try {
        for (const [index, item] of backup.worldBooks.entries()) {
            onProgress(`正在写入世界书 ${index + 1}/${backup.worldBooks.length}…`);
            // 要走 saveBookData（顺带刷新酒馆的世界书编辑器）：编辑器正开着这本书时，它手里还是恢复前的旧对象，
            // 之后在编辑器里随手改一个字段就会把旧版本整本存回去，恢复等于白做
            await saveBookData(context, item.name, item.data);
            done.push(`世界书「${item.name}」`);
        }
        try {
            await updateWorldInfoList();
        } catch (error) {
            console.warn('[novel-writing-workflow] 世界书列表刷新失败。', error);
        }
        const current = context.chatId;
        let reloadCurrent = false;
        for (const [index, item] of backup.chats.entries()) {
            onProgress(`正在写入对话 ${index + 1}/${backup.chats.length}…`);
            const response = await fetch('/api/chats/save', {
                method: 'POST',
                headers: context.getRequestHeaders(),
                // force：同名对话直接覆盖。不加的话酒馆会拿文件里的完整性标记比对，备份里的旧标记必然对不上，被拒绝
                body: JSON.stringify({ ch_name: character.name, file_name: item.fileName, chat: item.messages, avatar_url: character.avatar, force: true }),
            });
            if (!response.ok) throw new Error(`写入对话「${item.fileName}」失败（HTTP ${response.status}）。`);
            done.push(`对话「${item.fileName}」`);
            if (item.fileName === current) reloadCurrent = true;
        }
        getSettings(context).books[backup.book] = backup.registry;
        context.saveSettingsDebounced();
        // 覆盖了正开着的对话：界面上还是旧内容，接着操作会把旧内容存回去，必须重新载入
        if (reloadCurrent) await context.reloadCurrentChat?.();
    } catch (error) {
        const written = done.length ? `已经写入：${done.join('、')}。` : '还没有写入任何内容。';
        throw new Error(`${error.message || '恢复失败。'}${written}可以修好问题后用同一个备份再恢复一次（会覆盖这些）。`);
    }
}

export async function showBackupDialog({ getContext, notice }) {
    const context = getContext();
    const target = activeBook(context);
    const book = target ? baseBookName(target.name) : '';

    const root = el('section', 'novel-workflow-archive novel-workflow-backup');
    root.innerHTML = `
        <h3>备份与恢复</h3>
        <p class="novel-workflow-hint">把一本书打包成一个文件：世界书（含快照和重写副本）、开书 / 规划讨论和各卷对话（正文、大纲、进度、撤销记录都在里面）、重写合并记录。
        换电脑、换酒馆、误删时用它整本恢复。文件里有全部正文，请自己保管好。</p>
        <div class="novel-workflow-routes">
            <div class="novel-workflow-route">
                <b>导出这本书</b>
                <span data-export-info class="novel-workflow-hint"></span>
                <div class="novel-workflow-actions">
                    <button data-export type="button" class="menu_button">导出整本书</button>
                    <span data-export-status role="status" aria-live="polite"></span>
                </div>
            </div>
            <div class="novel-workflow-route">
                <b>从备份恢复</b>
                <span class="novel-workflow-hint">恢复到当前这个角色下：世界书和对话按备份里的名字写回，同名的会被覆盖。之后从角色的聊天列表里打开各卷对话即可接着写。</span>
                <div class="novel-workflow-actions">
                    <button data-pick type="button" class="menu_button">选择备份文件…</button>
                    <input data-file type="file" accept=".json,application/json" hidden>
                    <span data-pick-status role="status" aria-live="polite"></span>
                </div>
                <div data-preview hidden></div>
            </div>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const exportButton = $('[data-export]');
    const exportStatus = $('[data-export-status]');
    const pickButton = $('[data-pick]');
    const fileInput = $('[data-file]');
    const pickStatus = $('[data-pick-status]');
    const preview = $('[data-preview]');
    let busy = false;

    $('[data-export-info]').textContent = book
        ? `当前对话绑定的是《${book}》${target.name !== book ? `（重写副本「${target.name}」，会连同主书一起导出）` : ''}。会导出这个角色下所有绑定这本书的对话。`
        : '当前对话没有绑定作品世界书。到这本书的任意一个讨论或卷对话里再点导出。';
    exportButton.disabled = !book;

    function setBusy(value) {
        busy = value;
        exportButton.disabled = busy || !book;
        pickButton.disabled = busy;
        for (const button of preview.querySelectorAll('button')) button.disabled = busy;
    }

    exportButton.addEventListener('click', async () => {
        if (busy) return;
        setBusy(true);
        try {
            const message = await exportBook(getContext, text => { exportStatus.textContent = text; });
            exportStatus.textContent = message;
            notice(message, 'success');
        } catch (error) {
            exportStatus.textContent = error.message || '导出失败。';
        } finally {
            setBusy(false);
        }
    });

    pickButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        preview.hidden = true;
        preview.replaceChildren();
        pickStatus.textContent = '正在读取…';
        try {
            const live = getContext();
            const character = currentCharacter(live);
            const backup = parseBackup(await file.text());
            const existingBooks = (await worldRequest(live, 'list', {})).map(item => item.file_id);
            const existingChats = (await listChats(live, character.avatar)).map(chat => chat.file_name).filter(Boolean);
            const conflicts = restoreConflicts(backup, existingBooks, existingChats);
            pickStatus.textContent = '';
            renderPreview(backup, conflicts, character);
        } catch (error) {
            pickStatus.textContent = error.message || '读取备份失败。';
        }
    });

    function renderPreview(backup, conflicts, character) {
        const info = describeBackup(backup);
        const when = backup.exportedAt ? new Date(backup.exportedAt).toLocaleString() : '未知时间';
        preview.append(
            el('p', '', `《${backup.book}》 · ${when} 导出${backup.extensionVersion ? `（扩展 v${backup.extensionVersion}）` : ''}`),
            el('p', 'novel-workflow-hint', `${info.books} 本世界书（含 ${info.snapshots} 份快照或副本，主书 ${info.entries} 个条目），${info.chats} 个对话，共 ${info.messages} 条消息。恢复到角色「${character.name}」${backup.character.name && backup.character.name !== character.name ? `（备份时是「${backup.character.name}」，消息上显示的名字不变）` : ''}。`),
        );
        const overwrite = [...conflicts.worldBooks.map(name => `世界书「${name}」`), ...conflicts.chats.map(name => `对话「${name}」`)];
        let confirm = null;
        if (overwrite.length) {
            const warn = el('div', 'novel-workflow-section');
            warn.dataset.tone = 'warn';
            // 一句话说清规模，明细收起来：同一本书恢复一次常常要覆盖几十项，全列出来会把「恢复」按钮挤出屏幕
            const counts = [conflicts.worldBooks.length ? `${conflicts.worldBooks.length} 本世界书` : '', conflicts.chats.length ? `${conflicts.chats.length} 个对话` : ''].filter(Boolean).join('、');
            warn.append(el('b', '', `会覆盖现有的 ${counts}（同名的那些）。`));
            const details = el('details');
            details.append(el('summary', '', '查看是哪些'));
            const list = el('ul');
            for (const text of overwrite) list.append(el('li', '', text));
            details.append(list);
            const label = el('label', 'novel-workflow-change-head');
            confirm = el('input');
            confirm.type = 'checkbox';
            label.append(confirm, el('span', '', '我知道会覆盖这些（想留着现在的版本，先在当前对话里导出一份）'));
            warn.append(details, label);
            preview.append(warn);
        }
        const actions = el('div', 'novel-workflow-actions');
        const restoreButton = el('button', 'menu_button', '恢复');
        restoreButton.type = 'button';
        const status = el('span');
        status.setAttribute('role', 'status');
        actions.append(restoreButton, status);
        preview.append(actions);
        preview.hidden = false;
        const sync = () => { restoreButton.disabled = busy || Boolean(confirm && !confirm.checked); };
        confirm?.addEventListener('change', sync);
        sync();

        restoreButton.addEventListener('click', async () => {
            if (busy || (confirm && !confirm.checked)) return;
            setBusy(true);
            try {
                await restoreBook(getContext, backup, text => { status.textContent = text; });
                const message = `已恢复《${backup.book}》：${info.books} 本世界书、${info.chats} 个对话。从角色「${character.name}」的聊天列表里打开对话接着写。`;
                status.textContent = message;
                notice(message, 'success');
                restoreButton.remove();
                confirm?.closest('label')?.remove();
            } catch (error) {
                status.textContent = error.message || '恢复失败。';
            } finally {
                setBusy(false);
                sync();
            }
        });
    }

    const { Popup, POPUP_TYPE } = context;
    // 写到一半关掉弹窗，请求照样在跑但看不到进度和结果，所以忙的时候不让关
    await new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !busy }).show();
}
