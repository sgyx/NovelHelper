// 「本书要求」弹窗：两个文本框（排纲要求 / 正文要求）+ 保存。规则和为什么分两栏见 book-rules.js。
import { METADATA_KEY, createWorldInfoEntry, setWIOriginalDataValue } from './st-api.js';
import { activeBook, readBook } from './world-state.js';
import { saveBookData } from './snapshot.js';
import { baseBookName } from './backup-data.js';
import { applyRules, readRules } from './book-rules.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function field(title, hint, placeholder, value) {
    const box = el('label', 'novel-workflow-book-rules-field');
    const area = el('textarea', 'text_pole');
    area.rows = 5;
    area.placeholder = placeholder;
    area.value = value;
    box.append(el('b', '', title), el('span', 'novel-workflow-hint', hint), area);
    return { box, area };
}

export async function showBookRulesDialog({ getContext, notice, onSaved }) {
    const context = getContext();
    const current = activeBook(context);
    // 只认对话绑定的作品书：没绑时 activeBook 会退回角色自带的世界书，那可能是别人角色卡里的书，不能往里写
    if (!current || !context.chatMetadata?.[METADATA_KEY]) {
        throw new Error('当前对话还没绑定作品世界书。先「新建小说世界书」或用「本卷世界书」选一本，再设本书要求。');
    }
    // 重写本卷时对话绑的是工作副本；要求一律存在主书里，重写、合并、换卷都读同一份
    const book = baseBookName(current.name);
    const saved = readRules(await readBook(context, book));

    const root = el('div', 'novel-workflow-book-rules');
    root.append(el('h3', '', '本书要求'));
    root.append(el('p', 'novel-workflow-hint',
        `《${book}》每卷都要交代的固定要求，写一次就行。存在作品世界书的停用条目「〔本书要求〕」里，跟着这本书走，整本书备份会一起带上。`));
    const plan = field('排纲要求',
        '每次「开卷排纲」自动填进指令（插进输入框后能看到，这一卷想临时改就在输入框里改）。排纲时会落实到具体章节的章节卡上，写正文时不再单独提醒。',
        '例：每章 3000 字左右；每个副本按副本自己的规则和剧情推进，前期多吃亏、靠摸清规则翻盘；每卷安排一段扮猪吃虎。',
        saved.plan);
    const write = field('正文要求（可不填）',
        '每章写正文时跟章节卡一起发给模型（不显示在输入框里）。只写每一章都适用的；某几章才需要的情节写在排纲要求里，让它进章节卡。',
        '例：主角能力有上限，靠信息和算计赢，不靠数值碾压；对白多用短句。',
        saved.write);
    const actions = el('div', 'novel-workflow-actions');
    const saveButton = el('button', 'menu_button', '保存');
    saveButton.type = 'button';
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    actions.append(saveButton, status);
    root.append(plan.box, write.box, actions);

    let base = { plan: saved.plan.trim(), write: saved.write.trim() };
    let busy = false;
    let warned = false;
    const dirty = () => plan.area.value.trim() !== base.plan || write.area.value.trim() !== base.write;
    const sync = () => {
        saveButton.disabled = busy || !dirty();
        warned = false;
    };
    plan.area.addEventListener('input', sync);
    write.area.addEventListener('input', sync);
    sync();

    saveButton.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        sync();
        status.textContent = '保存中…';
        try {
            const live = getContext();
            const now = activeBook(live);
            if (!now || baseBookName(now.name) !== book) throw new Error('对话或世界书已经切换，请重新打开。');
            // 保存前重读一遍：弹窗开着的时候定稿等操作可能已经改过这本书，拿旧数据整本写回会把那些改动冲掉
            const data = await readBook(live, book);
            const rules = { plan: plan.area.value, write: write.area.value };
            const result = applyRules(data, rules, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            if (result !== 'unchanged') await saveBookData(live, book, data);
            base = { plan: rules.plan.trim(), write: rules.write.trim() };
            status.textContent = result === 'removed' ? '已清空，删掉了「〔本书要求〕」条目。' : '已保存。';
            onSaved?.();
        } catch (error) {
            status.textContent = error.message || '保存失败。';
            notice(error.message || '保存本书要求失败。', 'error');
        } finally {
            busy = false;
            sync();
        }
    });

    const { Popup, POPUP_TYPE } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true,
        leftAlign: true,
        allowVerticalScrolling: true,
        okButton: '关闭',
        // 改了没保存就点关闭：拦一次并说明，再点一次才放弃，免得写了半天一下子没了
        onClosing: () => {
            if (busy) return false;
            if (!dirty() || warned) return true;
            warned = true;
            status.textContent = '还没保存：点「保存」，或再点一次「关闭」放弃修改。';
            return false;
        },
    });
    await popup.show();
}
