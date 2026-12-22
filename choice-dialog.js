// 合并入口点开的选择窗：一句问题 + 几张卡片，点哪张就关掉窗口、返回它的 id。选项内容见 entry-choices.js。

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

/** 返回选中的 id；点取消返回 null */
export async function askChoice(getContext, { title, intro = '', items, note = '' }) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const root = el('section', 'novel-workflow-archive novel-workflow-choices');
    root.append(el('h3', '', title));
    if (intro) root.append(el('p', '', intro));
    let picked = null;
    for (const item of items) {
        const card = el('button', 'menu_button novel-workflow-choice');
        card.type = 'button';
        card.disabled = Boolean(item.disabled);
        const icon = el('i', `fa-solid fa-fw ${item.icon}`);
        icon.setAttribute('aria-hidden', 'true');
        const head = el('span', 'novel-workflow-choice-head');
        head.append(el('b', '', item.title), el('span', 'novel-workflow-choice-name', item.name));
        if (item.badge) head.append(el('span', 'novel-workflow-choice-badge', item.badge));
        // 点不了的写原因，不写功能说明：这时作者要知道的是去哪点
        card.append(icon, head, el('span', 'novel-workflow-choice-desc', item.disabled || item.desc));
        card.addEventListener('click', async () => {
            picked = item.id;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        });
        root.append(card);
    }
    if (note) root.append(el('p', 'novel-workflow-hint', note));
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { leftAlign: true, allowVerticalScrolling: true, okButton: '取消' });
    await popup.show();
    return picked;
}
