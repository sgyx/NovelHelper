// 「分栏填写」弹窗：开卷排纲、重排、排一批、空白章节卡这些带填写栏的指令，先在这里一栏一栏填，
// 再拼回原格式插进输入框。拆分和拼回的规则在 fill-form.js（有单测），这里只管界面。
import { FILL_SLOTS, CARD_ROWS, applyValues, buildFilled, editableValues, hasInput } from './fill-form.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// 取消时填过的内容按「对话 + 指令名」留着，下次打开带回来：写了半天主线点错了取消，不该全没了。
// 只放内存：刷新页面就没了，够用；存进设置的话每次取消都要写一遍酒馆设置文件
const drafts = new Map();

function textInput(spec, value, rows) {
    const input = rows > 1 ? el('textarea', 'text_pole') : el('input', 'text_pole');
    if (rows > 1) input.rows = rows;
    else input.type = 'text';
    input.placeholder = spec.placeholder ?? '';
    input.value = value;
    return input;
}

/**
 * 返回拼好的指令；作者取消返回 null。draftKey 一般是「对话 id + 指令名」。
 * 用 CONFIRM 型弹窗：要「插入」和「取消」两个按钮，TEXT 型只有一个关闭按钮，分不清是填完了还是不要了。
 */
export async function showFillDialog({ getContext, title, form, draftKey = '' }) {
    const context = getContext();
    const start = applyValues(form, draftKey ? drafts.get(draftKey) : null);
    const root = el('section', 'novel-workflow-archive novel-workflow-fill');
    root.append(el('h3', '', title));
    root.append(el('p', 'novel-workflow-hint', '分栏填好后点「插入输入框」，会按原来的格式拼进指令，插进去后还能再改，确认后自己发送。空着的栏照原样留空。'));

    const readers = [];
    for (const slot of start.slots) {
        const spec = FILL_SLOTS[slot.name] ?? {};
        const box = el('div', 'novel-workflow-fill-field');
        if (spec.info) {
            box.append(el('b', '', slot.name), el('p', 'novel-workflow-hint', slot.value));
            root.append(box);
            readers.push(() => slot);
            continue;
        }
        box.append(el('b', '', slot.name));
        if (slot.hint) box.append(el('span', 'novel-workflow-hint', slot.hint.replace(/^（|）$/g, '')));
        if (slot.fields) {
            const grid = el('div', 'novel-workflow-fill-card');
            const inputs = slot.fields.map(field => {
                const label = el('label', 'novel-workflow-fill-card-row');
                const input = textInput({}, field.value, CARD_ROWS[field.name] ?? 1);
                label.append(el('span', '', field.name), input);
                grid.append(label);
                return input;
            });
            box.append(grid);
            readers.push(() => ({ ...slot, fields: slot.fields.map((field, index) => ({ name: field.name, value: inputs[index].value })) }));
        } else {
            const input = textInput(spec, slot.value, spec.inline ? 1 : (spec.rows ?? 4));
            box.append(input);
            readers.push(() => ({ ...slot, value: input.value }));
        }
        root.append(box);
    }

    // 说明正文放在最后、默认折起：作者要改的只有上面几栏，正文太长，摊开的话栏目被挤到看不见的地方
    const head = el('details', 'novel-workflow-fill-head');
    head.append(el('summary', '', '查看指令正文（插入后在输入框里也能改）'), el('pre', 'novel-workflow-overview-text', start.head));
    root.append(head);

    const read = () => ({ ...start, slots: readers.map(reader => reader()) });
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '插入输入框', cancelButton: '取消',
    });
    // 光标放进第一个空着的栏：打开就能打字。弹窗自己会把焦点放到按钮上，所以等它显示出来再挪
    setTimeout(() => {
        const inputs = [...root.querySelectorAll('input, textarea')];
        (inputs.find(input => !input.value.trim()) ?? inputs[0])?.focus();
    }, 0);
    const result = await popup.show();
    const filled = read();
    const values = editableValues(filled);
    if (result !== POPUP_RESULT.AFFIRMATIVE) {
        if (draftKey) {
            if (hasInput(values)) drafts.set(draftKey, values);
            else drafts.delete(draftKey);
        }
        return null;
    }
    if (draftKey) drafts.delete(draftKey);
    return buildFilled(filled);
}
