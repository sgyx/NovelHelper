// 「本书设置」弹窗：定位（核心看点 / 节奏 / 结构）+ 两栏要求（排纲 / 正文）+ 保存。各栏用在哪、为什么这样分见 book-rules.js。
import { METADATA_KEY, createWorldInfoEntry, setWIOriginalDataValue } from './st-api.js';
import { activeBook, readBook } from './world-state.js';
import { saveBookData } from './snapshot.js';
import { baseBookName } from './backup-data.js';
import { PACES, STRUCTURES, applyRules, readRules } from './book-rules.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function field(title, hint, placeholder, value, rows = 5) {
    const box = el('label', 'novel-workflow-book-rules-field');
    const area = el('textarea', 'text_pole');
    area.rows = rows;
    area.placeholder = placeholder;
    area.value = value;
    box.append(el('b', '', title), el('span', 'novel-workflow-hint', hint), area);
    return { box, input: area };
}

function choice(title, options, notes, value) {
    const box = el('label', 'novel-workflow-book-rules-choice');
    const select = el('select', 'text_pole');
    select.append(new Option('不设', ''));
    for (const option of options) select.append(new Option(`${option}：${notes[option]}`, option));
    select.value = value;
    box.append(el('b', '', title), select);
    return { box, input: select };
}

const PACE_NOTES = { 紧凑: '主线约占七成，隔两三章一次回报', 张弛: '主线约占一半，紧张之后有缓冲', 舒缓: '主线约占三成，篇幅多给关系和日常' };
const STRUCTURE_NOTES = { 长线: '一条主线贯穿', 单元: '副本、案件、地图一段一段来', 混合: '主线里穿插单元故事' };

export async function showBookRulesDialog({ getContext, notice, onSaved }) {
    const context = getContext();
    const current = activeBook(context);
    // 只认对话绑定的作品书：没绑时 activeBook 会退回角色自带的世界书，那可能是别人角色卡里的书，不能往里写
    if (!current || !context.chatMetadata?.[METADATA_KEY]) {
        throw new Error('当前对话还没绑定作品世界书。先「新建小说世界书」或用「本卷世界书」选一本，再打开本书设置。');
    }
    // 重写本卷时对话绑的是工作副本；设置一律存在主书里，重写、合并、换卷都读同一份
    const book = baseBookName(current.name);
    const saved = readRules(await readBook(context, book));

    const root = el('div', 'novel-workflow-book-rules');
    root.append(el('h3', '', '本书设置'));
    root.append(el('p', 'novel-workflow-hint',
        `《${book}》的定位和每卷都要交代的固定要求，写一次就行。新建小说世界书时会按讨论的定案自动填好，这里可以随时改。`
        + '存在作品世界书的停用条目「〔本书设置〕」里，跟着这本书走，整本书备份会一起带上。'));

    const position = el('div', 'novel-workflow-section');
    position.append(el('h4', '', '定位'), el('span', 'novel-workflow-hint', '开卷排纲按它分配主线和支线的篇幅，审稿也按它判断（比如舒缓的书不把「冲突不够」当问题）。'));
    const focus = field('核心看点', '读者（或者你自己）追这本书图什么，用自己的话写。',
        '例：两人从互相嫌弃到离不开，感情一点点变近的过程；或者：副本里靠摸清规则、利用漏洞反杀。', saved.focus, 3);
    const row = el('div', 'novel-workflow-book-rules-row');
    const pace = choice('节奏', PACES, PACE_NOTES, saved.pace);
    const structure = choice('结构', STRUCTURES, STRUCTURE_NOTES, saved.structure);
    row.append(pace.box, structure.box);
    position.append(focus.box, row);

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
    root.append(position, plan.box, write.box, actions);

    const inputs = { focus: focus.input, pace: pace.input, structure: structure.input, plan: plan.input, write: write.input };
    // 模式不在这个弹窗里改（轻量书升级成剧情模式有单独的按钮），但保存时要原样带上，不然一保存就丢了
    const values = () => ({ mode: saved.mode, ...Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.trim()])) });
    let base = values();
    let busy = false;
    let warned = false;
    const dirty = () => Object.entries(values()).some(([key, value]) => value !== base[key]);
    const sync = () => {
        saveButton.disabled = busy || !dirty();
        warned = false;
    };
    for (const input of Object.values(inputs)) {
        input.addEventListener('input', sync);
        input.addEventListener('change', sync);
    }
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
            const rules = values();
            const result = applyRules(data, rules, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            if (result !== 'unchanged') await saveBookData(live, book, data);
            base = rules;
            status.textContent = result === 'removed' ? '已清空，删掉了「〔本书设置〕」条目。' : '已保存。';
            onSaved?.();
        } catch (error) {
            status.textContent = error.message || '保存失败。';
            notice(error.message || '保存本书设置失败。', 'error');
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
