// 清理快照：一本书写久了，回退前、重写前、体检前的整本备份越攒越多，酒馆的世界书列表只能一本本点开删。
// 这里按书列出它的快照和重写工作副本，默认勾上用完就没用的，作者核对后一次删掉。
// 哪些默认勾、哪些锁住的规则在 history.js 的 cleanupItems（纯逻辑，有单测）；这里只管读状态、显示和删除。
import { WORK_BOOK_RE, cleanupItems, isSnapshotName, snapshotName } from './history.js';
import { bookNames, deleteBook, readSnapshot } from './snapshot.js';
import { copyInUse } from './rewrite.js';
import { listCharacterChats } from './world-state.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** 这个角色的对话列表（带元数据），读失败给空列表：copyInUse 拿到空列表当作「在用」，和它自己读失败一样 */
function chatList(context) {
    return listCharacterChats(context, context.characters[context.characterId], { metadata: true }).catch(() => []);
}

/**
 * 读出「作废」和「在用」两种只看名字看不出来的状态：
 * 卷末快照作废记在快照自己的信息条目里，要一本本读；工作副本在不在用要读对话列表。
 */
async function loadItems(context, book) {
    const names = await bookNames(context);
    const stale = new Set();
    const inUse = new Set();
    const prefix = snapshotName(book, '');
    // 对话列表只在真有工作副本时读、而且只读一次（见 copyInUse）
    let chats = null;
    for (const name of names) {
        if (isSnapshotName(name) && name.startsWith(prefix) && /第\d+卷末$/.test(name)) {
            const found = await readSnapshot(context, name, names);
            if (found?.meta?.stale) stale.add(name);
        } else if (WORK_BOOK_RE.test(name) && name.replace(WORK_BOOK_RE, '') === book) {
            chats ??= await chatList(context);
            if (await copyInUse(context, name, chats)) inUse.add(name);
        }
    }
    return cleanupItems(names, book, { stale, inUse });
}

export async function showCleanupDialog({ getContext, notice, book }) {
    const context = getContext();
    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>清理快照</h3>
        <p class="novel-workflow-hint">列出这本书的快照和重写工作副本。默认勾上的是用完就没用的：回退前、重写前、体检前存的一次性备份，改结局后作废的卷末快照，没有对话在用的工作副本。
        卷末快照和「开书时」默认不勾：以后重写下一卷要从它出发，删了只能靠 AI 倒推起点。主世界书不在这里，不会被删。删掉的世界书找不回来，拿不准的先在酒馆的世界书界面里导出。</p>
        <div data-list class="novel-workflow-history"></div>
        <div class="novel-workflow-actions">
            <button data-delete type="button" class="menu_button">删除勾选的</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    // 书名走 textContent：书名是作者起的，不能拼进 innerHTML
    root.querySelector('h3').textContent = `清理快照：${book}`;
    const list = root.querySelector('[data-list]');
    const deleteButton = root.querySelector('[data-delete]');
    const status = root.querySelector('[data-status]');
    let rows = [];
    let busy = false;

    function refresh() {
        const picked = rows.filter(row => row.toggle.checked).length;
        deleteButton.textContent = picked ? `删除勾选的 ${picked} 本` : '删除勾选的';
        deleteButton.disabled = busy || !picked;
        rows.forEach(row => { row.toggle.disabled = busy || row.item.locked; });
    }

    function render(items) {
        list.replaceChildren();
        rows = items.map(item => {
            const label = el('label', 'novel-workflow-history-row');
            const toggle = el('input');
            toggle.type = 'checkbox';
            toggle.checked = item.checked;
            toggle.disabled = item.locked;
            toggle.addEventListener('change', refresh);
            const text = el('span');
            text.append(el('b', '', item.name), el('br'), el('span', 'novel-workflow-hint', item.note));
            label.append(toggle, text);
            list.append(label);
            return { item, toggle };
        });
        if (!items.length) list.append(el('p', 'novel-workflow-hint', '这本书没有快照，也没有重写工作副本。'));
        refresh();
    }

    status.textContent = '正在读取…';
    render(await loadItems(context, book));
    status.textContent = '';

    deleteButton.addEventListener('click', async () => {
        const picked = rows.filter(row => row.toggle.checked && !row.item.locked).map(row => row.item);
        if (!picked.length || busy) return;
        const keepers = picked.filter(item => item.kind === 'volumeEnd' || item.kind === 'start').length;
        const ok = await context.callGenericPopup(
            `删除 ${picked.length} 本世界书？删了找不回来。${keepers ? `其中 ${keepers} 本是卷末快照或「开书时」，删了以后重写对应的卷只能靠 AI 倒推起点。` : ''}`,
            context.POPUP_TYPE.CONFIRM,
        );
        if (!ok) return;
        busy = true;
        refresh();
        const done = [];
        const failed = [];
        try {
            const live = getContext();
            // 弹窗可能开了很久：删之前按现在的名单和对话再核一遍，别人刚开了重写对话的副本不能删
            const names = new Set(await bookNames(live));
            const chats = picked.some(item => item.kind === 'work') ? await chatList(live) : null;
            for (const item of picked) {
                status.textContent = `正在删除 ${done.length + failed.length + 1} / ${picked.length}…`;
                if (!names.has(item.name)) continue;
                if (item.kind === 'work' && await copyInUse(live, item.name, chats)) {
                    failed.push(`${item.name}（有重写对话在用）`);
                    continue;
                }
                try {
                    await deleteBook(live, item.name);
                    done.push(item.name);
                } catch (error) {
                    failed.push(`${item.name}（${error.message}）`);
                }
            }
            notice(`删除了 ${done.length} 本世界书${failed.length ? `；没删：${failed.join('、')}` : ''}。`, failed.length ? 'warning' : 'success');
            status.textContent = '正在重新读取…';
            render(await loadItems(getContext(), book));
            status.textContent = '';
        } catch (error) {
            status.textContent = `${error.message || '删除失败。'}${done.length ? `（已删 ${done.length} 本）` : ''}`;
        } finally {
            busy = false;
            refresh();
        }
    });

    const { Popup, POPUP_TYPE } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !busy });
    await popup.show();
}
