// 重写已经收卷的某一卷。在世界书副本上重写，主世界书全程不动，写完再合并回去。
//
// 为什么要副本：世界书里存的是「写到现在为止」的状态，第 3 卷的事实已经混进了剧情状态和人物条目。
// 重写第 2 卷时，模型必须站在第 1 卷刚结束的时间点，否则会提前知道第 3 卷发生的事。
// 所以从「第 1 卷末」快照复制一本工作副本，新开一个对话绑定它，排纲、写章、定稿、收卷都照常，只改副本。
//
// 两种模式：
// - 保留结局：只改过程，本卷最后收在原版卷末的局面，后面各卷原样不动。合并时只换卷回顾、加新条目、重写前情提要。
// - 改结局：后面各卷接不上了。合并时主世界书整本换成副本，之后的旧卷对话标成旧版，从这里接着开下一卷。
import { doNewChat, createWorldInfoEntry, setWIOriginalDataValue } from './st-api.js';
import { RECAP_TITLE, STATE_TITLE } from './constants.js';
import { activeChat, assertNovelBook, assertSameChat, findState, listCharacterChats, readBook } from './world-state.js';
import { bindBook, nameCurrentChat } from './book-workflow.js';
import { applyLoreChanges, diffSentences, isLoreEntry } from './lore.js';
import { findProfile, runTask } from './llm.js';
import { bookRegistry, getLimit, getRoute, recordMerge } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { VOLUME_KEY, emptyVolume, readVolume, writeVolume } from './volume.js';
import { pruneSamples, readCalibration } from './length-calibration.js';
import { latestChapterReply } from './textfilter.js';
import { endingOf, findByTitle, reviewTitle } from './volume-close.js';
import { rewriteChoices, rewriteSource, stamp, stripSnapshotInfo, volumeEndLabel, volumeEndNumbers } from './history.js';
import { keepRules } from './book-rules.js';
import {
    applyRewind, buildRewindRequest, parseRewind, recapInstructions, reviewsText, rewindInstructions, volumeReviews,
} from './rewind.js';
import {
    bookNames, deleteBook, findVolumeEnd, markLaterStale, readSnapshot, saveBookData, saveSnapshot, writeNewBook,
} from './snapshot.js';

/**
 * 有没有对话还在用这份工作副本（没放弃的重写对话）。读不到对话列表时当作在用：宁可挡住也不删错。
 * chats：调用方已经读好的对话列表（带元数据）。清理快照一次要查好几份副本，每份都让酒馆把这个角色的全部对话
 * 从头读一遍太重，所以读一次传进来；读失败时传 []，和这里读失败一样当作在用。
 */
export async function copyInUse(context, work, chats = null) {
    try {
        const character = context.characters[context.characterId];
        // 读失败会抛错，落到下面的 catch，同样当作在用
        chats ??= await listCharacterChats(context, character, { metadata: true });
        if (!chats.some(chat => chat && 'chat_metadata' in chat)) return true;
        return chats.some(chat => {
            const rewrite = chat?.chat_metadata?.[VOLUME_KEY]?.rewrite;
            return rewrite?.work === work && !rewrite.abandoned;
        });
    } catch {
        return true;
    }
}

async function confirmPopup(context, text) {
    if (typeof context.callGenericPopup === 'function' && context.POPUP_TYPE) {
        return Boolean(await context.callGenericPopup(text, context.POPUP_TYPE.CONFIRM));
    }
    return window.confirm(text);
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function renderDiff(target, before, after) {
    target.replaceChildren();
    for (const part of diffSentences(before, after)) {
        target.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
    }
}

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

const titleOf = entry => String(entry?.comment ?? '').trim();

export function workBookName(book, volume) {
    return `${book}·重写第${volume}卷`;
}

/** 勾选 + 新旧对比 + 可编辑的一行。 */
function changeRow(box, { title, badge, before, after, checked, note, editable = true }) {
    const row = el('div', 'novel-workflow-change');
    const head = el('label', 'novel-workflow-change-head');
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.checked = checked;
    head.append(toggle, el('b', '', title), el('span', 'novel-workflow-badge', badge));
    if (note) head.append(el('span', 'novel-workflow-hint', note));
    row.append(head);
    const diff = el('pre', 'novel-workflow-diff');
    renderDiff(diff, before ?? '', after ?? '');
    row.append(diff);
    let field = null;
    if (editable) {
        field = el('textarea', 'text_pole');
        field.rows = 3;
        field.value = after ?? '';
        field.addEventListener('input', () => renderDiff(diff, before ?? '', field.value));
        row.append(field);
    }
    box.append(row);
    return { toggle, field, row };
}

/* ───────────── 开始重写 ───────────── */

/** 按世界书算写完到第几卷：卷回顾和没作废的卷末快照取大的（和 index.js 的 writtenSoFar 同一个判断）。 */
async function writtenVolumes(context, book, data, names) {
    const fromReviews = Math.max(0, ...volumeReviews(data).map(item => item.volume));
    for (const number of volumeEndNumbers(names, book)) {
        if (number <= fromReviews) break;
        if (await findVolumeEnd(context, book, number, names)) return number;
    }
    return fromReviews;
}

/**
 * 弹窗里换了卷号就关掉重开一个：整个弹窗的文案、起点快照、目标结局都跟着卷号走，
 * 原地重算要把每一处都改成可变的，重开最不容易漏。仍在同一次 runSide 里，不会和别的弹窗并发。
 */
export async function showRewriteDialog(options) {
    let pick = null;
    for (;;) {
        pick = await rewriteDialogFor(options, pick);
        if (!pick) return;
    }
}

async function rewriteDialogFor({ getContext, notice, target }, pick) {
    const context = getContext();
    const volume = readVolume(context);
    // 没合并的重写对话绑的是工作副本，从这里开会拿副本当主书再复制一份；先合并或放弃
    if (volume.rewrite && !volume.rewrite.merged) throw new Error('这个对话正在重写：先在这里合并或放弃，再重写别的卷。');
    if (volume.rolledBack) throw new Error('这个对话已经回退过，只剩旧版本。');
    const book = target.name;
    const names = await bookNames(context);
    const main = await readBook(context, book);
    const { volumes, preset } = rewriteChoices(volume, await writtenVolumes(context, book, main, names));
    if (!volumes.length) {
        throw new Error(Number.isInteger(volume.volume) && !volume.closed
            ? '本卷还没收卷，这本书也还没有收卷过的卷。卷内重写用「回退到第 N 章」（选第一章就是整卷推倒重来）；要用快照重写整卷，先收卷。'
            : '这本书还没有收卷过的卷（世界书里没有卷回顾，也没有卷末快照）：重写本卷只能重写已收卷的卷。');
    }
    const k = volumes.includes(pick) ? pick : preset;
    const end = await findVolumeEnd(context, book, k, names);
    const source = rewriteSource(k, volume, end?.meta);
    const work = workBookName(book, k);
    // 这一卷开不了重写时不直接抛错，照样打开弹窗、只禁用「开始重写」：
    // 默认选中的卷正好卡住时（比如有个在用的工作副本），抛错就连换别的卷的机会都没有了
    let blocked = '';
    if (names.includes(work)) {
        if (await copyInUse(context, work)) {
            blocked = `已经有工作副本「${work}」：到它的重写对话里继续或合并；要重来，先在那个对话里放弃重写。`;
        } else {
            // 没有任何对话在用这份副本：上次「开始重写」复制完副本、新对话却没开成（或没绑上）留下的。
            // 不处理的话会一直被上面那句挡住，而它说的重写对话根本不存在
            const ok = await confirmPopup(context, `发现上次开始重写时中途失败留下的工作副本「${work}」，没有任何对话在用它。删掉它重新开始？`);
            if (ok) await deleteBook(context, work);
            else blocked = `没有删除「${work}」。要重写第 ${k} 卷，需要先删掉这份残留的工作副本（也可以在面板底部「备份与导出」→「清理快照」里删）。`;
        }
    }
    const stateLimit = getLimit(context, 'stateLimit');
    const recapLimit = getLimit(context, 'recapLimit');

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>重写第 ${k} 卷</h3>
        <label>重写第几卷<select data-pick class="text_pole"></select></label>
        <p data-pick-hint class="novel-workflow-hint"></p>
        <p class="novel-workflow-hint">从「${volumeEndLabel(k - 1)}」的快照复制一本工作副本，新开一个对话绑定它来重写。重写期间主世界书一个字都不改；
        写完、收卷之后，在重写对话里点「合并重写」才写回。中途不想要了，放弃即可，什么都不受影响。</p>
        <label data-started-wrap hidden>第 ${k} 卷之前已经写到第几章 <span class="novel-workflow-hint">快照里没记，请自己填：每卷章号从第 1 章重新编的填 0，章号接着上一卷往下数的填上一卷最后一章的章号</span><input data-started class="text_pole" type="number" min="0" step="1"></label>
        <div class="novel-workflow-section">
            <h4>起点 <span data-start-status class="novel-workflow-hint"></span></h4>
            <div data-rebuild hidden>
                <p class="novel-workflow-hint">这本书在装快照功能之前就写过了第 ${k - 1 > 0 ? `${k - 1} 卷` : ' 1 卷'}，没有起点快照。可以让 AI 用现有世界书和各卷回顾倒推出来：
                去掉第 ${k} 卷及以后的事实，生成那时的剧情状态和前情提要。结果先预览，确认后存成快照。不保证完全干净，可以逐条改。</p>
                <div class="novel-workflow-actions">
                    <button data-rewind type="button" class="menu_button">AI 倒推起点</button>
                    <span data-rewind-status role="status" aria-live="polite"></span>
                </div>
                <div data-rewind-rows></div>
                <div class="novel-workflow-actions"><button data-save-start type="button" class="menu_button" hidden>存为起点快照</button></div>
            </div>
        </div>
        <div class="novel-workflow-section">
            <h4>重写方式</h4>
            <label class="novel-workflow-history-row"><input type="radio" name="novel-rewrite-mode" value="keep" checked>
                <span><b>保留结局，只改过程</b>：第 ${k} 卷最后仍收在原来的局面，后面各卷原样不动</span></label>
            <label class="novel-workflow-history-row"><input type="radio" name="novel-rewrite-mode" value="change">
                <span><b>改结局</b>：后面各卷接不上了，合并后从新的第 ${k} 卷结尾重新写第 ${k + 1} 卷，旧的后续卷对话只留作参考</span></label>
            <label data-target-wrap>目标结局 <span data-target-hint class="novel-workflow-hint"></span>
                <textarea data-target class="text_pole" rows="6"></textarea></label>
        </div>
        <div class="novel-workflow-actions">
            <button data-start type="button" class="menu_button">开始重写</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const startStatus = $('[data-start-status]');
    const rebuildBox = $('[data-rebuild]');
    const rewindButton = $('[data-rewind]');
    const rewindStatus = $('[data-rewind-status]');
    const raw = rawOutputBox().place(rewindStatus);
    const rewindRowsBox = $('[data-rewind-rows]');
    const saveStartButton = $('[data-save-start]');
    const targetField = $('[data-target]');
    const targetWrap = $('[data-target-wrap]');
    const startButton = $('[data-start]');
    const status = $('[data-status]');
    const mode = () => root.querySelector('input[name="novel-rewrite-mode"]:checked').value;
    const pickSelect = $('[data-pick]');
    const startedWrap = $('[data-started-wrap]');
    const startedField = $('[data-started]');

    for (const number of volumes) pickSelect.append(new Option(`第 ${number} 卷${number === volume.volume ? '（本对话）' : ''}`, String(number)));
    pickSelect.value = String(k);
    pickSelect.disabled = volumes.length < 2;
    $('[data-pick-hint]').textContent = source.own
        ? '在这本书的任何一个对话里都能打开重写；选别的卷时，起点、目标结局和章号都从快照里取。'
        : `不在第 ${k} 卷自己的对话里（那一卷的对话删了也没关系）：起点、目标结局和章号从快照里取；原版的本卷目标只记在那一卷的对话里，这里取不到，排纲时在【本卷主线或调整】里写清楚这一卷要怎么写。`;
    // 起始章号只有本卷对话和卷末快照里有；都取不到时让作者填，填错了新章号会和前后卷接不上
    startedField.value = String(source.startedThrough);
    startedWrap.hidden = source.startedKnown;
    const startedThrough = () => {
        if (source.startedKnown) return source.startedThrough;
        const value = Number(startedField.value);
        return Number.isInteger(value) && value >= 0 ? value : null;
    };

    let start = await findVolumeEnd(context, book, k - 1, names);
    let busy = false;
    let switchTo = null;
    let rewind = null;
    let rewindRows = [];
    let stateField = null;
    let recapField = null;
    // 倒推的模型回复和当时的请求指纹：世界书没变就能接着用
    let generated = null;

    // 目标结局：本卷卷末快照里的剧情状态最准；没有快照就用本卷回顾
    const endState = end ? findState(end.data)?.content : '';
    const review = findByTitle(main, reviewTitle(k))?.content ?? '';
    targetField.value = endState || review;
    $('[data-target-hint]').textContent = endState
        ? `取自「${end.name}」的剧情状态，可修改；会在排纲和最后两章注入`
        : review ? `没有第 ${k} 卷的卷末快照，暂用「${reviewTitle(k)}」，建议改成卷末那一刻的局面` : '没有快照也没有卷回顾，请自己写本卷结束时的局面';

    const picker = buildRoutePicker(getContext, ['rewind'], { busy: () => busy });
    rewindButton.parentElement.before(picker.root);

    function refresh() {
        picker.refresh();
        startStatus.textContent = start ? `「${start.name}」${start.meta.rebuilt ? '（AI 倒推重建）' : ''}` : '没有起点快照';
        startStatus.dataset.tone = start ? 'ok' : 'warn';
        rebuildBox.hidden = Boolean(start);
        targetWrap.hidden = mode() !== 'keep';
        rewindButton.disabled = busy;
        saveStartButton.disabled = busy;
        pickSelect.disabled = busy || volumes.length < 2;
        startButton.disabled = busy || Boolean(blocked) || !start || startedThrough() === null || (mode() === 'keep' && !targetField.value.trim());
    }
    root.querySelectorAll('input[name="novel-rewrite-mode"]').forEach(input => input.addEventListener('change', refresh));
    targetField.addEventListener('input', refresh);
    startedField.addEventListener('input', refresh);
    pickSelect.addEventListener('change', async () => {
        if (busy) return;
        switchTo = Number(pickSelect.value);
        await popup.complete(POPUP_RESULT.CANCELLED);
    });

    /** 倒推请求。恢复上次结果时也拼一遍、比指纹：请求一样，说明世界书和各卷回顾都没变 */
    function rewindRequest(data) {
        const reviews = volumeReviews(data);
        const state = findState(data)?.content ?? '';
        const stateHead = state.split('\n', 1)[0];
        return buildRewindRequest(data, {
            target: k - 1 > 0 ? `第${k - 1}卷结束时` : '开书时（第一卷还没开写）',
            before: reviewsText(reviews.filter(item => item.volume < k)),
            ending: source.previousEnding,
            discarded: `${reviewsText(reviews.filter(item => item.volume >= k))}\n\n（另：当前剧情状态是「${stateHead}」，可能比上面的回顾更新；凡是晚于目标时间点的事实都要去掉。）`,
            state,
            recap: findByTitle(data, RECAP_TITLE)?.content ?? '',
        });
    }

    function showRewind(response, candidates, data) {
        const state = findState(data)?.content ?? '';
        const reviews = volumeReviews(data);
        rewind = parseRewind(response, candidates, data);
        if (!rewind.state) throw new Error('模型没有给出起点的剧情状态，请重新倒推。');
        rewindRowsBox.replaceChildren();
        stateField = changeRow(rewindRowsBox, { title: STATE_TITLE, badge: '倒推', before: state, after: `${STATE_TITLE}｜截至${volumeEndLabel(k - 1)}\n${rewind.state}`, checked: true }).field;
        recapField = changeRow(rewindRowsBox, { title: RECAP_TITLE, badge: '倒推', before: findByTitle(data, RECAP_TITLE)?.content ?? '', after: rewind.recap, checked: true }).field;
        rewindRows = rewind.changes.map(change => ({ change, ...changeRow(rewindRowsBox, { title: change.title, badge: change.type === 'remove' ? '删除' : '修改', before: change.before, after: change.content, checked: true, note: change.reason, editable: change.type === 'update' }) }));
        const later = reviews.filter(item => item.volume >= k).map(item => titleOf(item.entry));
        rewindStatus.textContent = `倒推完成：${rewind.changes.length} 处条目改动${later.length ? `；存快照时会去掉${later.join('、')}` : ''}。逐条核对后存为起点快照。`;
        saveStartButton.hidden = false;
    }

    const edited = (name, row) => [name, { checked: row.toggle.checked, ...(row.field && row.field.value !== row.filled ? { text: row.field.value } : {}) }];
    const keeper = createKeeper({
        // 起点是哪一卷的就存哪一卷的：换个卷号打开，不会把这一份当成那一卷的
        getContext, kind: `rewriteStart${k}`, busy: () => busy,
        collect: () => generated && rewind ? {
            ...generated, state: stateField.value, recap: recapField.value,
            edits: Object.fromEntries(rewindRows.map(row => edited(row.change.title, { ...row, filled: row.change.content }))),
        } : null,
    });

    async function restore(saved) {
        // 起点快照已经有了，用不着倒推
        if (start) return;
        const data = await readBook(getContext(), book);
        const request = rewindRequest(data);
        if (sourceKey(request.user) !== saved.key) {
            rewindStatus.textContent = '上次倒推之后世界书又变了，那份结果不能用了，要重新倒推。';
            return;
        }
        showRewind(saved.response, request.candidates, data);
        generated = { key: saved.key, response: saved.response };
        const put = (field, text) => {
            if (!field || typeof text !== 'string' || field.value === text) return;
            field.value = text;
            field.dispatchEvent(new Event('input'));
        };
        put(stateField, saved.state);
        put(recapField, saved.recap);
        for (const row of rewindRows) {
            const edit = saved.edits?.[row.change.title];
            if (!edit) continue;
            row.toggle.checked = Boolean(edit.checked);
            put(row.field, edit.text);
        }
        rewindStatus.textContent = `已恢复上次倒推的结果（${savedTime(saved)}），没有重新请求。${rewindStatus.textContent}`;
    }

    rewindButton.addEventListener('click', () => void keeper.run(async () => {
        busy = true;
        refresh();
        const live = getContext();
        rewindStatus.textContent = `正在用${routeLabel(live, 'rewind')}倒推…`;
        raw.clear();
        try {
            assertSameChat(target, live);
            const data = await readBook(live, book);
            const request = rewindRequest(data);
            const response = String(await runTask(live, 'rewind', { system: rewindInstructions(stateLimit, recapLimit, true), user: request.user, json: true, format: '只输出一个 JSON 对象：{"state":"","recap":"","updates":[…],"remove":[…]}，不要任何其他文字。', onRaw: raw.capture() }));
            showRewind(response, request.candidates, data);
            generated = { key: sourceKey(request.user), response };
            await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '倒推失败，请重试。';
            rewindStatus.textContent = raw.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }));

    saveStartButton.addEventListener('click', async () => {
        if (!rewind) return;
        busy = true;
        refresh();
        try {
            const live = getContext();
            assertSameChat(target, live);
            const data = await readBook(live, book);
            const sync = () => {};
            const removeEntry = (copy, uid) => { delete copy.entries[uid]; };
            applyRewind(data, rewindRows.filter(row => row.toggle.checked).map(row => ({ ...row.change, content: row.field ? row.field.value.trim() : '' })), { syncOriginal: sync, deleteEntry: removeEntry });
            const stateEntry = findState(data);
            if (stateEntry && stateField.value.trim()) stateEntry.content = stateField.value.trim();
            const recapEntry = findByTitle(data, RECAP_TITLE);
            if (recapEntry) recapEntry.content = recapField.value.trim();
            // 第 k 卷及以后的卷回顾在那个时间点还不存在，留着的话提到卷名就会把「未来」调出来
            for (const item of volumeReviews(data)) if (item.volume >= k) delete data.entries[item.entry.uid];
            const name = await saveSnapshot(live, book, volumeEndLabel(k - 1), { kind: 'volumeEnd', rebuilt: true, volume: k - 1, ending: source.previousEnding }, data);
            start = await readSnapshot(live, name);
            await keeper.clear();
            notice(`起点快照「${name}」已存好。`, 'success');
        } catch (error) {
            rewindStatus.textContent = error.message || '保存失败。';
        } finally {
            busy = false;
            refresh();
        }
    });

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });

    startButton.addEventListener('click', async () => {
        if (!start || busy) return;
        const firstBefore = startedThrough();
        if (firstBefore === null) return;
        busy = true;
        refresh();
        let opened = false;
        let copied = false;
        try {
            const live = getContext();
            assertSameChat(target, live);
            if (document.body.dataset?.generating) throw new Error('本轮回复生成完毕后再开始。');
            status.textContent = '正在复制工作副本…';
            const data = stripSnapshotInfo(start.data);
            assertNovelBook(data);
            await writeNewBook(live, work, data);
            copied = true;
            const rewrite = {
                source: book, volume: k, mode: mode(), work, startSnapshot: start.name,
                targetEnd: mode() === 'keep' ? targetField.value.trim() : '',
                originalGoal: source.originalGoal, originalLast: source.originalLast, originalChat: source.own ? target.chatId : null, merged: false,
            };
            await live.saveChat();
            await doNewChat();
            const next = activeChat(getContext());
            if (next.avatar !== target.avatar || next.chatId === target.chatId) throw new Error('酒馆未能打开新的重写对话。');
            opened = true;
            // 卷数据和绑书一起写、只存一次（见 bindBook 的 extra）
            await bindBook(getContext, next, work, { [VOLUME_KEY]: {
                ...emptyVolume(),
                volume: k,
                previousEnding: start.meta.ending ?? '',
                startedThrough: firstBefore,
                archivedThrough: firstBefore,
                epoch: bookRegistry(getContext(), book).epoch,
                rewrite,
                // 折扣沿用（同一个写作模型）；这一卷的旧样本作废，重写的章要重新记
                lengthCalibration: pruneSamples(readCalibration(volume), firstBefore + 1),
            } });
            const renameNote = await nameCurrentChat(getContext, { book, kind: 'rewrite', volume: k }, { saved: true });
            if (renameNote) notice(renameNote, 'warning');
            notice(`已开重写对话，绑定工作副本「${work}」。点「开卷排纲」开始重写第 ${k} 卷。`, 'success');
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            // 副本建好了、新对话没开成：删掉副本，不然下次会被「已经有工作副本」挡住
            let cleanup = '';
            if (copied && !opened) {
                try {
                    await deleteBook(getContext(), work);
                } catch {
                    cleanup = `（工作副本「${work}」没删掉，下次开始重写时会提示清理）`;
                }
            }
            status.textContent = opened
                ? `新对话已创建，但没能设好：${error.message}。回到原来的对话重新点「重写本卷」、选同一卷，会提示清掉这次留下的工作副本。`
                : `${error.message || '开始重写失败。'}${cleanup}`;
        } finally {
            busy = false;
            refresh();
        }
    });

    if (blocked) status.textContent = blocked;
    refresh();
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { rewindStatus.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
    return switchTo;
}

/* ───────────── 合并或放弃 ───────────── */

export async function showRewriteMergeDialog({ getContext, notice, target }) {
    const context = getContext();
    const volume = readVolume(context);
    const rewrite = volume.rewrite;
    if (!rewrite) throw new Error('这不是重写对话。');
    if (rewrite.merged) throw new Error('这次重写已经合并过了。');
    if (rewrite.abandoned) throw new Error('这次重写已经放弃了。');
    const k = rewrite.volume;
    const source = rewrite.source;
    const recapLimit = getLimit(context, 'recapLimit');

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>合并重写：第 ${k} 卷</h3>
        <p data-intro class="novel-workflow-hint"></p>
        <div data-rows></div>
        <div data-recap class="novel-workflow-section" hidden>
            <div class="novel-workflow-actions">
                <button data-gen-recap type="button" class="menu_button">重新生成前情提要</button>
                <span data-recap-status role="status" aria-live="polite"></span>
            </div>
            <div data-recap-row></div>
        </div>
        <label class="novel-workflow-history-row"><input data-delete type="checkbox" checked>
            <span>合并后删除工作副本「${rewrite.work}」</span></label>
        <div class="novel-workflow-actions">
            <button data-merge type="button" class="menu_button">合并到「${source}」</button>
            <button data-abandon type="button" class="menu_button">放弃这次重写</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const rowsBox = $('[data-rows]');
    const mergeButton = $('[data-merge]');
    const abandonButton = $('[data-abandon]');
    const status = $('[data-status]');
    const recapBox = $('[data-recap]');
    const recapStatus = $('[data-recap-status]');

    let busy = false;
    // 写回进行中不许关弹窗；和 busy 分开：写完要先放开它，popup.complete 才关得掉
    let saving = false;
    let done = false;
    let rows = [];
    let reviewRow = null;
    let recapRow = null;
    let main = null;
    let work = null;
    const ready = volume.closed;

    if (!ready) {
        $('[data-intro]').textContent = `重写还没写完：写完本卷、收卷之后才能合并（合并要用新的第 ${k} 卷回顾）。不想要了可以放弃：删掉工作副本「${rewrite.work}」，主世界书不受影响。`;
        mergeButton.hidden = true;
        $('[data-delete]').closest('label').hidden = true;
    } else if (rewrite.mode === 'change') {
        $('[data-intro]').textContent = `改结局：主世界书「${source}」会整本换成重写后的版本（换之前先存一份快照）。第 ${k} 卷往后原来的各卷对话会标成旧版，只能看不能再定稿；`
            + `之后在这个对话里「开下一卷」，从新的第 ${k} 卷结尾重新写第 ${k + 1} 卷。第 ${k + 1} 卷往后的卷末快照会标成作废。`;
    } else {
        $('[data-intro]').textContent = `保留结局：剧情状态保持现在的进度不动，只把重写的结果并进主世界书「${source}」：换掉第 ${k} 卷回顾、加上重写中新出现的条目、`
            + '按新的各卷回顾重写前情提要。重写中改过的已有条目默认不勾 —— 主书里的版本已经包含了后面各卷的变化，要合并的话改好再勾。合并前先存一份快照。';
        main = await readBook(context, source);
        work = await readBook(context, rewrite.work);
        const start = await readSnapshot(context, rewrite.startSnapshot);
        const startByTitle = new Map(Object.values(start?.data.entries ?? {}).map(entry => [titleOf(entry), entry]));
        const mainByTitle = new Map(Object.values(main.entries).map(entry => [titleOf(entry), entry]));
        const newReview = findByTitle(work, reviewTitle(k))?.content ?? '';
        const oldReview = findByTitle(main, reviewTitle(k))?.content ?? '';
        if (newReview) reviewRow = changeRow(rowsBox, { title: reviewTitle(k), badge: oldReview ? '替换' : '新建', before: oldReview, after: newReview, checked: true });
        for (const entry of Object.values(work.entries).filter(isLoreEntry)) {
            const title = titleOf(entry);
            const content = String(entry.content ?? '');
            const inMain = mainByTitle.get(title);
            if (!inMain) {
                rows.push({ change: { type: 'create', title, before: '', content, keys: entry.key ?? [title] }, ...changeRow(rowsBox, { title, badge: '新建', before: '', after: content, checked: true, note: '重写中新出现的条目' }) });
            } else if (startByTitle.has(title) && String(startByTitle.get(title).content ?? '') !== content && String(inMain.content ?? '') !== content) {
                rows.push({ change: { type: 'update', uid: inMain.uid, title, before: String(inMain.content ?? ''), content, keys: inMain.key }, ...changeRow(rowsBox, { title, badge: '修改', before: String(inMain.content ?? ''), after: content, checked: false, note: '重写中改过；左边是主书现在的版本' }) });
            }
        }
        if (!rows.length && !reviewRow) rowsBox.append(el('p', 'novel-workflow-hint', '没有要合并的条目。'));
        recapBox.hidden = false;
    }

    // 重新生成前情提要走的是收卷那一项
    const picker = buildRoutePicker(getContext, ['closeVolume'], { busy: () => busy });
    $('[data-gen-recap]').parentElement.before(picker.root);

    function refresh() {
        picker.refresh();
        mergeButton.disabled = busy || done;
        abandonButton.disabled = busy || done;
        $('[data-gen-recap]').disabled = busy;
    }

    /** 重新生成前情提要用到的旧内容的指纹：主书后来又变了，上次写的就不算数 */
    const recapKey = () => sourceKey([RECAP_TITLE, reviewTitle(k)].map(title => findByTitle(main, title)?.content ?? '').concat(
        findState(main)?.content ?? '', volumeReviews(main).map(item => item.entry.content), findByTitle(work, reviewTitle(k))?.content ?? '',
    ).join('\n'));
    function showRecap(recap) {
        $('[data-recap-row]').replaceChildren();
        recapRow = changeRow($('[data-recap-row]'), { title: RECAP_TITLE, badge: '重写', before: findByTitle(main, RECAP_TITLE)?.content ?? '', after: recap, checked: true });
    }
    const keeper = createKeeper({
        getContext, kind: 'rewriteRecap', busy: () => busy,
        // 卷回顾是生成前情提要的底稿，改过的一起存
        collect: () => recapRow ? { key: recapKey(), recap: recapRow.field.value, checked: recapRow.toggle.checked, review: reviewRow?.field.value ?? null } : null,
    });
    function restore(saved) {
        if (!main || !work) return;
        if (saved.key !== recapKey()) {
            recapStatus.textContent = '上次重新生成前情提要之后世界书又变了，那一份不能用了，需要的话重新生成。';
            return;
        }
        showRecap(String(saved.recap ?? ''));
        recapRow.toggle.checked = Boolean(saved.checked);
        if (reviewRow && typeof saved.review === 'string' && saved.review !== reviewRow.field.value) {
            reviewRow.field.value = saved.review;
            reviewRow.field.dispatchEvent(new Event('input'));
        }
        recapStatus.textContent = `已恢复上次重新生成的前情提要（${savedTime(saved)}），没有重新请求。核对后合并。`;
    }

    $('[data-gen-recap]').addEventListener('click', () => void keeper.run(async () => {
        busy = true;
        refresh();
        const live = getContext();
        recapStatus.textContent = `正在用${routeLabel(live, 'closeVolume')}生成…`;
        try {
            const reviews = volumeReviews(main).filter(item => item.volume !== k).map(item => ({ volume: item.volume, text: `【${titleOf(item.entry)}】\n${item.entry.content}` }));
            if (reviewRow) reviews.push({ volume: k, text: `【${reviewTitle(k)}（重写后的新版）】\n${reviewRow.field.value.trim()}` });
            reviews.sort((a, b) => a.volume - b.volume);
            const recap = String(await runTask(live, 'closeVolume', { promptId: 'recap',
                system: recapInstructions(recapLimit),
                user: JSON.stringify({ 各卷回顾: reviews.map(item => item.text).join('\n\n'), 当前剧情状态: findState(main)?.content ?? '', 旧的前情提要: findByTitle(main, RECAP_TITLE)?.content ?? '' }),
                format: '只输出前情提要正文。',
            })).trim();
            showRecap(recap);
            recapStatus.textContent = '核对后合并。';
            await keeper.save();
            return '';
        } catch (error) {
            return recapStatus.textContent = error.message || '生成失败。';
        } finally {
            busy = false;
            refresh();
        }
    }));

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !saving });

    abandonButton.addEventListener('click', async () => {
        if (busy || done) return;
        const ok = await Popup.show.confirm('放弃重写', `删掉工作副本「${rewrite.work}」，这个重写对话保留但不再参与流程。主世界书不受影响。确定吗？`);
        if (!ok) return;
        busy = saving = true;
        refresh();
        try {
            const live = getContext();
            assertSameChat(target, live);
            keeper.drop();
            await writeVolume(live, { ...readVolume(live), rewrite: { ...rewrite, abandoned: true } });
            const names = await bookNames(live);
            if (names.includes(rewrite.work)) await deleteBook(live, rewrite.work);
            notice('已放弃这次重写，工作副本已删除。', 'success');
            done = true;
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '放弃失败。';
        } finally {
            busy = saving = false;
            refresh();
        }
    });

    mergeButton.addEventListener('click', async () => {
        if (busy || done) return;
        busy = saving = true;
        refresh();
        const report = [];
        try {
            let live = getContext();
            assertSameChat(target, live);
            const current = await readBook(live, source);
            const snapshot = await saveSnapshot(live, source, `重写第${k}卷前·${stamp()}`, { kind: 'beforeMerge', volume: k }, current);
            report.push(`合并前的主世界书存成了「${snapshot}」`);
            const working = await readBook(live, rewrite.work);
            const ending = endingOf(latestChapterReply(live)?.text ?? '');
            let merged;
            if (rewrite.mode === 'change') {
                merged = keepRules(working, current);
                await saveBookData(live, source, merged);
                const stale = await markLaterStale(live, source, k + 1);
                if (stale) report.push(`第 ${k + 1} 卷往后的 ${stale} 份卷末快照标成了作废`);
            } else {
                merged = current;
                if (reviewRow?.toggle.checked) {
                    const entry = findByTitle(merged, reviewTitle(k));
                    const content = reviewRow.field.value.trim();
                    if (entry) {
                        entry.content = content;
                        setWIOriginalDataValue(merged, entry.uid, 'content', content);
                    } else {
                        const fresh = findByTitle(working, reviewTitle(k));
                        const created = createWorldInfoEntry('', merged);
                        Object.assign(created, { ...structuredClone(fresh), uid: created.uid, displayIndex: created.uid, content });
                    }
                    report.push(`换上了新的${reviewTitle(k)}`);
                }
                const picked = rows.filter(row => row.toggle.checked).map(row => ({ ...row.change, content: row.field.value.trim() })).filter(change => change.content);
                const lore = applyLoreChanges(merged, picked, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
                if (lore.applied.length) report.push(`合并了 ${lore.applied.length} 个条目`);
                if (lore.skipped.length) report.push(`跳过：${lore.skipped.join('、')}`);
                if (recapRow?.toggle.checked) {
                    const entry = findByTitle(merged, RECAP_TITLE);
                    if (entry) {
                        entry.content = recapRow.field.value.trim();
                        setWIOriginalDataValue(merged, entry.uid, 'content', entry.content);
                        report.push('重写了前情提要');
                    }
                }
                await saveBookData(live, source, merged);
                // 在别的对话里开的重写、卷末快照又没记章数时，原版章数不知道，就不比了
                const originalCount = Number.isInteger(rewrite.originalLast) ? rewrite.originalLast - volume.startedThrough : null;
                const newCount = volume.archivedThrough - volume.startedThrough;
                if (originalCount !== null && originalCount !== newCount) report.push(`注意：原第 ${k} 卷 ${originalCount} 章，重写后 ${newCount} 章，后面各卷如果章号接着往下数会对不上`);
            }
            // 新的卷末快照：以后重写第 k+1 卷，从这里出发
            await saveSnapshot(live, source, volumeEndLabel(k), {
                kind: 'volumeEnd', volume: k, startedThrough: volume.startedThrough, lastChapter: volume.archivedThrough, ending,
            }, rewrite.mode === 'change' ? merged : working);
            const epoch = recordMerge(live, source, k, rewrite.mode === 'change' ? null : k);
            const chat = activeChat(live);
            // 换绑之前清：换绑之后认不出这份结果是这本书的
            keeper.drop();
            await bindBook(getContext, chat, source);
            live = getContext();
            await writeVolume(live, { ...readVolume(live), epoch, rewrite: { ...rewrite, merged: true, mergedAt: new Date().toISOString() } });
            if ($('[data-delete]').checked) {
                try {
                    await deleteBook(live, rewrite.work);
                    report.push('工作副本已删除');
                } catch (error) {
                    report.push(error.message);
                }
            }
            notice(`重写已合并：${report.join('；')}。`, 'success');
            // 合并已经落盘：就算弹窗没关掉，也不能再点一次（第二次会拿主书当工作副本再合并一遍）
            done = true;
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = `${error.message || '合并失败。'}${report.length ? `（已完成：${report.join('；')}）` : ''}`;
        } finally {
            busy = saving = false;
            refresh();
        }
    });

    refresh();
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { recapStatus.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}

