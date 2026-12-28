// 「故事线」弹窗：查看、修改故事线表；已经在写的书可以让 AI 从总纲、前情提要、人物条目里整理一份。
// 表的格式和各处怎么用它见 threads.js。
import { METADATA_KEY, createWorldInfoEntry, setWIOriginalDataValue } from './st-api.js';
import { activeBook, findState, readBook } from './world-state.js';
import { saveBookData } from './snapshot.js';
import { findProfile, runTask } from './llm.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { readVolume } from './volume.js';
import { isLoreEntry } from './lore.js';
import { findByTitle, findOutlineEntry, stripOutlinePrefix } from './volume-close.js';
import { volumeReviews } from './rewind.js';
import { RECAP_TITLE } from './constants.js';
import { WORK_BOOK_RE } from './history.js';
import {
    EXTRACT_THREADS_INSTRUCTIONS, MAX_ACTIVE, THREADS_TITLE, activeCount, applyThreads, formatThreads, isCold, jsonList, lastLabel,
    mergeThreads, parseThreads, readThreads, statusOf,
} from './threads.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

const titleOf = entry => String(entry?.comment ?? '').trim();

/** 整理故事线的请求资料：总纲是计划（走向从这里摘），前情提要和剧情状态是事实（进度从这里写） */
export function buildExtractRequest(book, written) {
    const lore = Object.values(book.entries ?? {}).filter(isLoreEntry)
        .map(entry => ({ title: titleOf(entry), content: String(entry.content ?? '') }));
    return JSON.stringify({
        已写到: written ? `第${written}卷` : '还没写完任何一卷',
        全书总纲: stripOutlinePrefix(findOutlineEntry(book)?.content ?? '') || '（没有）',
        前情提要: findByTitle(book, RECAP_TITLE)?.content || '（没有）',
        当前剧情状态: findState(book)?.content || '（没有）',
        人物条目: lore,
        已有的故事线表: formatThreads(readThreads(book)) || '（没有）',
    });
}

export async function showThreadsDialog({ getContext, notice, onSaved }) {
    const context = getContext();
    const current = activeBook(context);
    if (!current || !context.chatMetadata?.[METADATA_KEY]) {
        throw new Error('当前对话还没绑定作品世界书。先「新建小说世界书」或在面板状态区「世界书」那一行点「选择」选一本，再打开故事线。');
    }
    const book = current.name;
    const saved = await readBook(context, book);
    const volume = readVolume(context);
    // 冷落按「正在写 / 要开的是第几卷」算。讨论对话没有卷号，按已收卷的卷数往后推一卷
    const reviewed = Math.max(0, ...volumeReviews(saved).map(item => item.volume));
    const atVolume = volume.volume ?? reviewed + 1;

    const root = el('div', 'novel-workflow-book-rules novel-workflow-threads');
    root.append(el('h3', '', '故事线'));
    root.append(el('p', 'novel-workflow-hint',
        `《${book}》的主线、感情线、配角线、单元故事各走到了哪一步。开卷排纲时自动带上，好让支线和配角戏排进章节；`
        + '写正文时只带本章章节卡「线索」栏提到的那几条的进度。进度在收卷时按本卷摘要更新，最后推进到第几章由插件按章节卡算。'
        + `存在作品世界书的停用条目「${THREADS_TITLE}」里，备份会一起带上。`));
    if (WORK_BOOK_RE.test(book)) {
        root.append(el('p', 'novel-workflow-hint', '这是重写用的工作副本：这里的故事线只属于重写这一版，合并重写时跟着整本换到主书。'));
    }

    const summary = el('p', 'novel-workflow-hint');
    summary.setAttribute('role', 'status');
    const list = el('ul', 'novel-workflow-threads-list');
    const fieldBox = el('label', 'novel-workflow-book-rules-field');
    const area = el('textarea', 'text_pole');
    area.rows = 14;
    area.placeholder = '【唐棠与方寸】\n类型｜感情\n人物｜唐棠、方寸\n走向｜先斗嘴，第七卷在一起\n状态｜进行中\n进度｜结成看戏联盟，开始斗嘴\n最后推进｜第4卷第12章';
    area.value = formatThreads(readThreads(saved));
    fieldBox.append(el('b', '', '故事线表'), el('span', 'novel-workflow-hint',
        '每条线以「【线名】」开头，下面是类型、人物、走向（计划）、状态（进行中 / 暂停至第N卷 / 已了结）、进度（已经写出来的事实）。线名就是章节卡「线索」栏里用的名字，改名后旧卡上的线索就对不上了。'), area);

    const extractActions = el('div', 'novel-workflow-actions');
    const extractButton = el('button', 'menu_button', 'AI 整理');
    extractButton.type = 'button';
    const extractStatus = el('span', 'novel-workflow-hint');
    extractStatus.setAttribute('role', 'status');
    const dropButton = el('button', 'menu_button', '不用这次整理的');
    dropButton.type = 'button';
    dropButton.title = '丢掉整理结果，文本框换回现在存着的故事线表';
    dropButton.hidden = true;
    extractActions.append(extractButton, dropButton, extractStatus);
    const picker = buildRoutePicker(getContext, ['threads'], { busy: () => busy });
    const extractBox = el('div', 'novel-workflow-section');
    extractBox.append(el('h4', '', 'AI 整理'), el('span', 'novel-workflow-hint',
        '从全书总纲、前情提要、剧情状态和人物条目里整理出故事线。已经在写、还没有故事线表的书先用它；已有的表会保留线名，只补充和更正。整理结果先放进上面的文本框，核对后再保存。'),
    picker.root, extractActions);
    const raw = rawOutputBox().place(extractStatus);

    const actions = el('div', 'novel-workflow-actions');
    const saveButton = el('button', 'menu_button', '保存');
    saveButton.type = 'button';
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    actions.append(saveButton, status);
    root.append(summary, list, fieldBox, actions, extractBox);

    let base = area.value.trim();
    let busy = false;
    let warned = false;
    const dirty = () => area.value.trim() !== base;
    // 整理过、还没保存：框里的内容（连同手改）存进对话，关掉弹窗再打开接着核对
    let extracted = false;
    const keeper = createKeeper({
        getContext, kind: 'threads', busy: () => busy,
        collect: () => extracted && dirty() ? { tableKey: sourceKey(base), text: area.value } : null,
    });

    function render() {
        const threads = parseThreads(area.value);
        list.replaceChildren();
        for (const thread of threads) {
            const kind = statusOf(thread).kind;
            const parts = [thread.type, thread.status, thread.last ? `最后推进 ${lastLabel(thread.last)}` : ''].filter(Boolean);
            const item = el('li', '', `${thread.name}　`);
            item.append(el('span', 'novel-workflow-hint', parts.join(' · ')));
            if (isCold(thread, atVolume)) {
                const tag = el('span', 'novel-workflow-hint', '　已超过一卷没推进');
                tag.dataset.tone = 'warn';
                item.append(tag);
            }
            if (kind === 'done') item.dataset.done = 'true';
            list.append(item);
        }
        const active = activeCount(threads);
        summary.textContent = threads.length
            ? `共 ${threads.length} 条，进行中 ${active} 条${active > MAX_ACTIVE ? `，超过了建议的 ${MAX_ACTIVE} 条：排纲时模型照顾不过来，会每条都只带一笔，可以把相近的合并，或者把暂时不写的改成「暂停至第N卷」` : ''}。`
            : '还没有故事线。新建小说世界书时会按讨论自动生成；已经在写的书用下面的「AI 整理」。';
        summary.dataset.tone = active > MAX_ACTIVE ? 'warn' : '';
        saveButton.disabled = busy || !dirty();
        extractButton.disabled = dropButton.disabled = busy;
        dropButton.hidden = !extracted;
        picker.refresh();
    }
    area.addEventListener('input', () => {
        warned = false;
        render();
    });
    render();

    extractButton.addEventListener('click', () => void keeper.run(async () => {
        if (busy) return '';
        busy = true;
        render();
        const live = getContext();
        extractStatus.textContent = `正在用${routeLabel(live, 'threads')}整理…`;
        raw.clear();
        try {
            const data = await readBook(live, book);
            const response = await runTask(live, 'threads', {
                system: EXTRACT_THREADS_INSTRUCTIONS,
                user: buildExtractRequest(data, reviewed),
                json: true,
                format: '只输出一个 JSON 对象：{"threads":[…]}，不要任何其他文字。',
                onRaw: raw.capture(),
            });
            const [updates] = jsonList(response, 'threads');
            if (!updates.length) throw new Error('模型没有整理出任何故事线，请重试。');
            // 以文本框里现在的为底（作者可能刚改过），模型给的按线名合并
            const merged = mergeThreads(parseThreads(area.value), updates);
            area.value = formatThreads(merged.threads);
            warned = false;
            extractStatus.textContent = `整理好了：新增 ${merged.added.length} 条${merged.changed.length ? `，更新 ${merged.changed.length} 条` : ''}。核对后点「保存」。`;
            extracted = true;
            await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '整理失败，请重试。';
            extractStatus.textContent = raw.hint(message);
            return message;
        } finally {
            busy = false;
            render();
        }
    }));

    dropButton.addEventListener('click', async () => {
        if (busy) return;
        extracted = false;
        area.value = base;
        extractStatus.textContent = '已换回现在存着的故事线表。';
        render();
        await keeper.clear();
    });

    function restore(saved) {
        // 之后表又改过（收卷、手改）：上次整理的是旧表，填回来再保存会把后来的进度冲掉
        if (saved.tableKey !== sourceKey(base)) {
            keeper.drop();
            extractStatus.textContent = '上次整理之后故事线表又改过，那份结果已经过时，没有采用。';
            return;
        }
        area.value = String(saved.text ?? '');
        extracted = true;
        extractStatus.textContent = `已恢复上次整理的结果（${savedTime(saved)}），还没保存，没有重新请求。核对后点「保存」。`;
    }

    saveButton.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        render();
        status.textContent = '保存中…';
        try {
            const live = getContext();
            if (activeBook(live)?.name !== book) throw new Error('对话或世界书已经切换，请重新打开。');
            // 保存前重读：弹窗开着时可能收了卷、定了稿，拿旧数据整本写回会冲掉那些改动
            const data = await readBook(live, book);
            const threads = parseThreads(area.value);
            if (area.value.trim() && !threads.length) throw new Error('没有认出任何一条线：每条要以单独一行「【线名】」开头。');
            const result = applyThreads(data, threads, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            if (result !== 'unchanged') await saveBookData(live, book, data);
            area.value = formatThreads(threads);
            base = area.value.trim();
            extracted = false;
            await keeper.clear();
            status.textContent = result === 'removed' ? `已清空，删掉了「${THREADS_TITLE}」条目。` : '已保存。';
            onSaved?.();
        } catch (error) {
            status.textContent = error.message || '保存失败。';
            notice(error.message || '保存故事线失败。', 'error');
        } finally {
            busy = false;
            render();
        }
    });

    const { Popup, POPUP_TYPE } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true,
        leftAlign: true,
        allowVerticalScrolling: true,
        okButton: '关闭',
        onClosing: () => {
            if (busy) return false;
            // AI 整理过的会存下来，下次打开还在，不用拦
            if (!dirty() || warned || extracted) return true;
            warned = true;
            status.textContent = '还没保存：点「保存」，或再点一次「关闭」放弃修改。';
            return false;
        },
    });
    void keeper.open({ lock: value => { busy = value; render(); }, note: text => { extractStatus.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}
