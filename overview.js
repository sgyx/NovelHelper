// 「总览」弹窗：只读查看本卷各章进度与摘要、剧情状态、人物条目，以及全书总纲、各卷回顾、各卷逐章大纲。
// 只看不改：没有保存按钮，免得想核对一下前情时误把大纲改掉。
import { activeBook, readBook } from './world-state.js';
import { readVolume } from './volume.js';
import { bookRegistry } from './settings.js';
import { bookParts, chapterRows, pickVolumeChats } from './overview-data.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** 可折叠的一块。open：默认展开。 */
function block(title, body, { open = false, note = '' } = {}) {
    const details = el('details', 'novel-workflow-overview-block');
    details.open = open;
    const summary = el('summary');
    summary.append(el('b', '', title));
    if (note) summary.append(el('span', 'novel-workflow-hint', ` ${note}`));
    details.append(summary);
    if (typeof body === 'string') details.append(el('pre', 'novel-workflow-overview-text', body || '（空）'));
    else details.append(body);
    return details;
}

function chapterTable(volume) {
    const rows = chapterRows(volume);
    const table = el('table', 'novel-workflow-outline-table');
    const head = el('tr');
    for (const label of ['章', '章名', '状态', '内容']) head.append(el('th', '', label));
    table.append(head);
    for (const row of rows) {
        const tr = el('tr');
        // 已定稿的行不变灰：总览里已定稿的摘要正是要看的内容
        tr.dataset.current = String(row.current);
        const status = row.done ? '已定稿' : row.current ? '▶ 下一章' : '未写';
        const text = row.textKind === 'summary' ? row.text : `必达：${row.text}`;
        for (const value of [`第${row.number}章`, row.title, status, text]) tr.append(el('td', '', value));
        tr.lastChild.dataset.kind = row.textKind;
        table.append(tr);
    }
    return table;
}

function volumeHeading(volume) {
    const done = volume.cards.filter(card => card.number <= volume.archivedThrough).length;
    return `${volume.volume ? `第${volume.volume}卷 · ` : ''}已定稿 ${done}/${volume.cards.length} 章${volume.closed ? ' · 已收卷' : ''}`;
}

function loreList(lore) {
    const box = el('div', 'novel-workflow-overview-lore');
    if (!lore.length) {
        box.append(el('p', 'novel-workflow-hint', '还没有人物与设定条目。'));
        return box;
    }
    for (const item of lore) {
        const details = el('details');
        const summary = el('summary');
        summary.append(el('b', '', item.title), el('span', 'novel-workflow-badge', item.status));
        if (item.keys.length) summary.append(el('span', 'novel-workflow-hint', ` ${item.keys.join('、')}`));
        details.append(summary, el('pre', 'novel-workflow-overview-text', item.content || '（空）'));
        if (item.full) details.append(el('p', 'novel-workflow-hint', '缩成一行之前的原文：'), el('pre', 'novel-workflow-overview-text', item.full));
        box.append(details);
    }
    return box;
}

/** 读这个角色的全部对话（只读第一行的元数据），挑出各卷现在算数的卷对话。酒馆版本太旧不支持时返回 null。 */
async function loadVolumeChats(context, bookName) {
    const character = context.characters[context.characterId];
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ avatar_url: character.avatar, metadata: true }),
    });
    if (!response.ok) throw new Error(`读取对话列表失败（HTTP ${response.status}）。`);
    const data = await response.json();
    const chats = Array.isArray(data) ? data : Object.values(data ?? {});
    if (chats.length && !chats.some(chat => chat && 'chat_metadata' in chat)) return null;
    return pickVolumeChats(chats, bookName, bookRegistry(context, bookName));
}

export async function showOverviewDialog({ getContext }) {
    const context = getContext();
    const target = activeBook(context);
    if (!target) throw new Error('这个对话还没有作品世界书，没有可看的内容。');
    const book = await readBook(context, target.name);
    const parts = bookParts(book);
    const volume = readVolume(context);

    const root = el('section', 'novel-workflow-archive novel-workflow-overview');
    root.append(el('h3', '', `总览 · ${target.name}`));
    const tabs = el('div', 'novel-workflow-overview-tabs');
    tabs.setAttribute('role', 'tablist');
    const pages = {};
    const buttons = {};
    for (const [id, label] of [['volume', '本卷'], ['book', '全书']]) {
        const button = el('button', 'menu_button', label);
        button.type = 'button';
        button.setAttribute('role', 'tab');
        buttons[id] = button;
        pages[id] = el('div', 'novel-workflow-overview-page');
        pages[id].setAttribute('role', 'tabpanel');
        tabs.append(button);
    }
    const show = id => {
        for (const key of Object.keys(pages)) {
            pages[key].hidden = key !== id;
            buttons[key].setAttribute('aria-selected', String(key === id));
            buttons[key].classList.toggle('novel-workflow-tab-active', key === id);
        }
    };
    root.append(tabs, pages.volume, pages.book);

    /* ── 本卷 ── */
    const isVolumeChat = volume.role !== 'discussion' && volume.cards.length > 0;
    if (isVolumeChat) {
        const head = el('p', 'novel-workflow-overview-head', volumeHeading(volume));
        pages.volume.append(head);
        if (volume.goal) pages.volume.append(el('p', 'novel-workflow-hint', `本卷目标：${volume.goal}`));
        pages.volume.append(block('各章', chapterTable(volume), { open: true, note: '已定稿的写本章摘要，没写的写必达' }));
    } else {
        pages.volume.append(el('p', 'novel-workflow-hint', volume.role === 'discussion'
            ? '这是讨论对话，没有本卷大纲；下面是世界书里写到现在的状态。各卷的逐章大纲在「全书」页。'
            : '这个对话还没有保存本卷大纲；下面是世界书里写到现在的状态。'));
    }
    pages.volume.append(
        block('当前剧情状态', parts.state || '还没有剧情状态（第一次定稿时创建）。', { open: true }),
        block('人物与设定条目', loreList(parts.lore), { note: `${parts.lore.length} 条` }),
    );

    /* ── 全书 ── */
    pages.book.append(
        block('全书总纲', parts.outline || '世界书里没有全书总纲。', { open: true, note: '作者的计划；收卷修订、规划后续卷会改它' }),
        block('前情提要', parts.recap || '还没有前情提要（第一次收卷时生成）。'),
    );
    const volumesBox = el('div', 'novel-workflow-overview-volumes');
    const volumesHead = el('div', 'novel-workflow-actions');
    const loadButton = el('button', 'menu_button', '读取各卷逐章大纲');
    loadButton.type = 'button';
    loadButton.title = '各卷的章节卡存在各自的卷对话里，要把这本书的对话都读一遍';
    const loadStatus = el('span', 'novel-workflow-hint');
    loadStatus.setAttribute('role', 'status');
    volumesHead.append(el('b', '', '各卷'), loadButton, loadStatus);
    volumesBox.append(volumesHead);
    const volumeList = el('div');
    volumesBox.append(volumeList);
    pages.book.append(volumesBox);

    // 先按卷回顾列出已收卷的各卷；读了对话以后再把逐章大纲补进去（没收卷的卷也会出现）
    function renderVolumes(found = null) {
        volumeList.replaceChildren();
        const numbers = new Set(parts.reviews.map(item => item.volume));
        for (const item of found ?? []) numbers.add(item.number);
        if (!numbers.size) {
            volumeList.append(el('p', 'novel-workflow-hint', found ? '没找到这本书的卷对话，也还没有卷回顾。' : '还没有收卷过的卷。点上面的按钮可以读取各卷对话里的逐章大纲。'));
            return;
        }
        for (const number of [...numbers].sort((a, b) => a - b)) {
            const review = parts.reviews.find(item => item.volume === number);
            const chat = found?.find(item => item.number === number);
            const body = el('div');
            if (review) body.append(el('p', 'novel-workflow-hint', '卷回顾（收卷时写的，这一卷实际写了什么）：'), el('pre', 'novel-workflow-overview-text', review.content || '（空）'));
            if (chat) {
                body.append(el('p', 'novel-workflow-hint', `逐章大纲（来自对话「${chat.chat}」${chat.others ? `；另有 ${chat.others} 个旧版对话没列出` : ''}${chat.onlyStale ? '；这一卷只剩回退或重写前的旧版对话' : ''}）：`));
                if (chat.volume.goal) body.append(el('p', 'novel-workflow-hint', `本卷目标：${chat.volume.goal}`));
                body.append(chapterTable(chat.volume));
            } else if (found) {
                body.append(el('p', 'novel-workflow-hint', '没找到这一卷的卷对话（可能在别的角色下，或者已删除）。'));
            }
            const note = chat ? volumeHeading(chat.volume).replace(/^第\d+卷 · /, '') : review ? '已收卷' : '';
            volumeList.append(block(`第${number}卷`, body, { note, open: number === volume.volume }));
        }
    }
    renderVolumes();

    loadButton.addEventListener('click', async () => {
        loadButton.disabled = true;
        loadStatus.textContent = '正在读取…';
        try {
            const found = await loadVolumeChats(getContext(), target.name);
            if (!found) {
                loadStatus.textContent = '这个酒馆版本读不到其他对话的数据，只能切到那一卷的对话里点「本卷大纲」看。';
                return;
            }
            renderVolumes(found);
            loadStatus.textContent = `找到 ${found.length} 卷的卷对话。`;
        } catch (error) {
            loadStatus.textContent = error.message || '读取失败。';
        } finally {
            loadButton.disabled = false;
        }
    });

    for (const [id, button] of Object.entries(buttons)) button.addEventListener('click', () => show(id));
    show('volume');

    const { Popup, POPUP_TYPE } = context;
    await new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' }).show();
}
