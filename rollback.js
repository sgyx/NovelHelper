// 卷内回退：从本卷第 N 章起整段重写。
// 退回四样东西：剧情状态、第 N 章往后定稿时改过或新建的条目、本卷摘要和进度、聊天记录。
// 前情提要和卷回顾只在收卷时写，卷中间没动过，所以不用管；已收卷的卷不在这里回退（走「重写本卷」）。
import { deleteWorldInfoEntry, setWIOriginalDataValue, markMessagesHidden, branchChat } from './st-api.js';
import { STATE_TITLE } from './constants.js';
import { activeChat, assertSameChat, findState, readBook } from './world-state.js';
import { diffSentences } from './lore.js';
import { findProfile, runTask } from './llm.js';
import { getLimit, getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { DISCARDED_FLAG, VOLUME_KEY, isDiscarded, readVolume, writeVolume } from './volume.js';
import { pruneSamples, readCalibration } from './length-calibration.js';
import { latestChapterReply, messageText, textReader } from './textfilter.js';
import { draftRangeFor, hideEndFor, rollbackCut } from './finalize.js';
import { endingOf } from './volume-close.js';
import { applyUndo, legacyRange, planUndo, stamp, stateFromHistory, trimHistory } from './history.js';
import { applyRewind, buildRewindRequest, parseRewind, rewindInstructions } from './rewind.js';
import { saveBookData, saveSnapshot } from './snapshot.js';
import { nameCurrentChat } from './book-workflow.js';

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

const deleteEntry = (book, uid) => deleteWorldInfoEntry(book, uid, { silent: true });

/** 一章的摘要；没存摘要的退回正文开头节选（这个版本之前定稿的章节可能没有摘要）。 */
function chapterDigest(context, volume, number) {
    const saved = String(volume.summaries?.[number] ?? '').trim();
    const title = volume.cards.find(card => card.number === number)?.title;
    const head = `第${number}章${title ? ` ${title}` : ''}`;
    if (saved) return `${head}：${saved}`;
    const reply = latestChapterReply(context, number);
    return `${head}（无摘要，以下为正文开头节选）：${reply ? reply.text.replace(/\s+/g, ' ').slice(0, 300) : '找不到正文'}`;
}

/** 要撤销的第一条定稿记录是从第几章起定稿的（一次定稿多章时比 n 小）。没有记录就是 n */
export function batchStartFor(plan, n) {
    const first = plan?.records?.[0];
    return first && Number.isInteger(first.archivedBefore) ? Math.min(n, first.archivedBefore + 1) : n;
}

function range(from, to) {
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);
}

/**
 * 回退后重新计算隐藏：先全部取消隐藏，再按「保留最近 keep 章」从头藏起，旧草稿也重新藏掉。
 * 分支对话复制了原对话的隐藏标记，那时藏到的是第 10 章附近，直接用的话第 1、2 章正文会是隐藏的。
 * 只在内存里改（markMessagesHidden），由调用方连同卷数据保存一次：以前每章旧版本一段、每段都把整个对话上传一遍，
 * 章多的卷一次回退要传几十次。每一步标完再算下一步，和以前一样：draftRangeFor / hideEndFor 看得到前面刚藏的
 */
function rehide(context, lastKept, keep, startedThrough) {
    const chat = context.chat;
    const textOf = textReader(context);
    if (chat.length) markMessagesHidden(context, [[0, chat.length - 1]], true);
    for (const number of range(startedThrough + 1, lastKept)) {
        const drafts = draftRangeFor(chat, number, textOf);
        if (drafts) markMessagesHidden(context, [drafts]);
    }
    const end = lastKept > startedThrough ? hideEndFor(chat, lastKept - keep + 1, textOf) : -1;
    if (end >= 0) markMessagesHidden(context, [[0, end]]);
    // 上一次不建分支回退时作废的旧章：上面先全部取消了隐藏，要重新藏回去，不然会被当成上下文发给模型
    markMessagesHidden(context, discardedRanges(chat));
}

/** 连续的作废消息合成一段 [起, 止]，一段只调一次隐藏（每次都要保存整个聊天） */
function discardedRanges(chat) {
    const ranges = [];
    chat.forEach((message, index) => {
        if (!isDiscarded(message)) return;
        const last = ranges.at(-1);
        if (last && last[1] === index - 1) last[1] = index;
        else ranges.push([index, index]);
    });
    return ranges;
}

export async function showRollbackDialog({ getContext, notice, target, onReplan }) {
    const context = getContext();
    const volume = readVolume(context);
    if (volume.role === 'discussion') throw new Error('这是讨论对话，没有可回退的章节。');
    if (volume.rolledBack) throw new Error('这个对话已经回退过，旧版本只供参考。请到回退后的分支对话里操作。');
    if (volume.closed) throw new Error('本卷已收卷（卷回顾和前情提要都已改写），卷内回退不再准确。请用「重写本卷」。');
    if (volume.archivedThrough <= volume.startedThrough) throw new Error('本卷还没有定稿的章节，不需要回退。直接改正文或重写即可。');
    const keep = getLimit(context, 'keepChapters');
    const stateLimit = getLimit(context, 'stateLimit');

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>回退到第 N 章</h3>
        <p class="novel-workflow-hint">从选中的章节起整段重写：剧情状态、这几章定稿时改过或新建的人物条目、本卷摘要和进度都退回去。
        只是改文笔、不改剧情事实的话，不用回退，直接改那一章正文就行。动手前会先把整本世界书存一份快照，后悔了可以整本还原。</p>
        <label>从第几章起重写<select data-from class="text_pole"></select></label>
        <p data-summary class="novel-workflow-hint"></p>
        <div data-legacy class="novel-workflow-section" hidden>
            <h4>没有留底的章节</h4>
            <p data-legacy-hint class="novel-workflow-hint"></p>
            <div class="novel-workflow-actions">
                <button data-rewind type="button" class="menu_button">AI 倒推这几章</button>
                <span data-rewind-status role="status" aria-live="polite"></span>
            </div>
        </div>
        <div data-rows></div>
        <label class="novel-workflow-history-row"><input data-branch type="checkbox" checked>
            <span>在新的分支对话里接着写（推荐）：旧对话原样保留、标为已回退；不勾则在本对话里隐藏第 N 章往后的消息</span></label>
        <label class="novel-workflow-history-row"><input data-replan type="checkbox">
            <span>从第 N 章起重新排纲（不勾则保留原来的章节卡，可在「本卷大纲」里手改）</span></label>
        <div class="novel-workflow-actions">
            <button data-run type="button" class="menu_button">回退</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const fromSelect = $('[data-from]');
    const rowsBox = $('[data-rows]');
    const legacyBox = $('[data-legacy]');
    const rewindButton = $('[data-rewind]');
    const rewindStatus = $('[data-rewind-status]');
    const raw = rawOutputBox().place(rewindStatus);
    const runButton = $('[data-run]');
    const status = $('[data-status]');

    for (const number of range(volume.startedThrough + 1, volume.archivedThrough).reverse()) {
        const title = volume.cards.find(card => card.number === number)?.title;
        fromSelect.append(new Option(`第${number}章${title ? ` ${title}` : ''}`, String(number)));
    }

    let book = await readBook(context, target.name);
    let busy = false;
    let saving = false;
    // 当前选择下的计划；rows 是界面上每一行的勾选状态
    let plan = null;
    let legacy = null;
    let historyState = null;
    let rewindResult = null;
    // 倒推的模型回复和当时的请求指纹：同一个起点、世界书没变就能接着用
    let generated = null;
    let simulated = null;
    let stateRow = null;
    let undoRows = [];
    let rewindRows = [];
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !saving,
    });

    const from = () => Number(fromSelect.value);

    /** 精确撤销之后的世界书（只在内存里），AI 倒推要以它为起点。 */
    function simulate() {
        const copy = structuredClone(book);
        if (plan.first >= 0) {
            applyUndo(copy, plan, { picked: new Set(plan.entries.filter(item => !item.conflict).map(item => String(item.uid))), restoreState: true }, {
                syncOriginal: () => {}, deleteEntry: (data, uid) => { delete data.entries[uid]; },
            });
        }
        return copy;
    }

    /** 回退后剧情状态应该是什么：精确撤销的目标 → 历史版本 → AI 倒推。返回 undefined 表示还不知道。 */
    function targetState() {
        if (legacy) return historyState ?? rewindResult?.state ?? undefined;
        return plan.state ? plan.state.target : undefined;
    }

    function changeRow({ title, badge, before, after, checked, note, editable }) {
        const row = el('div', 'novel-workflow-change');
        const head = el('label', 'novel-workflow-change-head');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = checked;
        head.append(box, el('b', '', title), el('span', 'novel-workflow-badge', badge));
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
        rowsBox.append(row);
        return { box, field, row };
    }

    function render() {
        rowsBox.replaceChildren();
        undoRows = [];
        rewindRows = [];
        stateRow = null;
        const current = findState(book);
        const goal = targetState();
        if (goal !== undefined) {
            const conflict = !legacy && plan.state?.conflict;
            stateRow = changeRow({
                title: STATE_TITLE,
                badge: goal === null ? '删除' : '退回',
                before: current?.content ?? '',
                after: goal ?? '',
                checked: true,
                editable: goal !== null && (legacy || conflict),
                note: conflict ? '定稿之后被改过（比如从历史版本恢复过），下面是退回后的内容，可修改' : legacy ? (historyState ? '用的是定稿历史里存下的那一版' : 'AI 倒推的结果，请核对') : '',
            });
        } else {
            rowsBox.append(el('p', 'novel-workflow-hint', `${STATE_TITLE}：要先「AI 倒推这几章」才知道退回后的内容。`));
        }
        for (const item of plan.entries) {
            if (item.missing && item.action === 'delete') continue;
            const note = item.missing ? '条目已经不在了，无法恢复' : item.conflict ? '定稿之后被手动改过，默认不动；勾选则按下面的内容覆盖' : '';
            const row = changeRow({ title: item.title, badge: item.action === 'delete' ? '删除' : '恢复', before: item.current ?? '', after: item.action === 'delete' ? '' : item.target, checked: !item.conflict && !item.missing, note });
            if (item.missing) row.box.disabled = true;
            undoRows.push({ item, ...row });
        }
        for (const change of rewindResult?.changes ?? []) {
            const row = changeRow({ title: change.title, badge: change.type === 'remove' ? '倒推·删除' : '倒推·修改', before: change.before, after: change.content, checked: true, editable: change.type === 'update', note: change.reason });
            rewindRows.push({ change, ...row });
        }
        if (!plan.entries.length && !rewindResult?.changes.length) rowsBox.append(el('p', 'novel-workflow-hint', '没有要退回的人物与设定条目。'));
        refresh();
    }

    function recompute() {
        const n = from();
        plan = planUndo(volume.journal, n, book);
        legacy = legacyRange(volume, n);
        historyState = legacy ? stateFromHistory(volume.stateHistory, n - 1) : null;
        rewindResult = null;
        generated = null;
        simulated = null;
        const count = volume.archivedThrough - n + 1;
        // 第 n 章是和前面几章一起定稿的：世界书只能整批退回去，那几章回退后变成「写完了还没定稿」，之后和新写的章一起再定稿
        const batchStart = batchStartFor(plan, n);
        $('[data-summary]').textContent = `作废第 ${n}–${volume.archivedThrough} 章（共 ${count} 章），回退后从第 ${n} 章重新写。`
            + (batchStart < n ? `第 ${batchStart < n - 1 ? `${batchStart}～${n - 1}` : batchStart} 章当初和第 ${n} 章是一起定稿的，世界书只能整批退回第 ${batchStart} 章之前；这部分正文留着，回退后算「写完还没定稿」，之后会和新写的章一起再定稿。` : '');
        legacyBox.hidden = !legacy;
        if (legacy) {
            $('[data-legacy-hint]').textContent = `第 ${legacy.from}–${legacy.to} 章是装这个版本之前定稿的，没有留底，条目没法精确撤销。`
                + `${historyState ? `剧情状态在定稿历史里找到了第 ${n - 1} 章那一版，直接用它；` : ''}点下面的按钮让 AI 对照这几章的摘要，找出要撤掉的条目内容${historyState ? '' : '和退回后的剧情状态'}。不保证完全干净，回退前存的快照可以兜底。`;
            rewindStatus.textContent = '';
        }
        render();
    }

    // 只有「AI 倒推」要请求模型，模型行放在那个按钮上面（这一块只在有没留底的章节时才出现）
    const picker = buildRoutePicker(getContext, ['rewind'], { busy: () => busy });
    rewindButton.parentElement.before(picker.root);

    function refresh() {
        picker.refresh();
        fromSelect.disabled = busy;
        rewindButton.disabled = busy;
        runButton.disabled = busy || targetState() === undefined;
        runButton.textContent = `回退到第 ${from()} 章`;
    }

    fromSelect.addEventListener('change', () => {
        // 换起点会清掉这一版的预览，手改过的先存下（存的是换之前那个起点的）
        void keeper.save();
        recompute();
        const saved = keeper.read();
        if (saved?.from === from()) void resume();
    });

    /** 倒推请求。恢复上次结果时也拼一遍、比指纹：请求一样，说明世界书、摘要和起点都没变 */
    function rewindRequest(live) {
        simulated = simulate();
        const n = from();
        const previous = n - 1 > volume.startedThrough ? latestChapterReply(live, n - 1)?.text : null;
        return buildRewindRequest(simulated, {
            target: n - 1 > volume.startedThrough ? `第${volume.volume ?? ''}卷第${n - 1}章结束时` : `第${volume.volume ?? ''}卷开头（还没写任何章节）`,
            before: range(volume.startedThrough + 1, n - 1).map(number => chapterDigest(live, volume, number)).join('\n'),
            ending: previous ? endingOf(previous) : volume.previousEnding,
            discarded: range(legacy.from, legacy.to).map(number => chapterDigest(live, volume, number)).join('\n'),
            state: findState(simulated)?.content ?? '',
        });
    }

    function applyResponse(response, candidates) {
        const n = from();
        const parsed = parseRewind(response, candidates, simulated);
        if (!historyState && !parsed.state) throw new Error('模型没有给出退回后的剧情状态，请重新倒推。');
        if (!historyState) parsed.state = `${STATE_TITLE}｜截至${n - 1 > volume.startedThrough ? `第${volume.volume ? `${volume.volume}卷第` : ''}${n - 1}章` : '本卷开头'}\n${parsed.state.replace(new RegExp(`^${STATE_TITLE}[^\\n]*\\n`), '')}`;
        rewindResult = parsed;
        rewindStatus.textContent = `倒推完成：${parsed.changes.length} 处条目改动${parsed.ignored.length ? `（忽略了不认识的：${parsed.ignored.join('、')}）` : ''}，逐条核对。`;
        render();
    }

    const keeper = createKeeper({
        getContext, kind: 'rollback', busy: () => busy,
        collect: () => generated && rewindResult ? {
            ...generated,
            state: stateRow?.field && stateRow.field.value !== rewindResult.state ? stateRow.field.value : null,
            edits: Object.fromEntries(rewindRows.map(row => [row.change.title, {
                checked: row.box.checked, ...(row.field && row.field.value !== row.change.content ? { text: row.field.value } : {}),
            }])),
        } : null,
    });

    function restore(saved) {
        const wanted = String(saved.from);
        if (![...fromSelect.options].some(option => option.value === wanted)) return;
        if (fromSelect.value !== wanted) {
            fromSelect.value = wanted;
            recompute();
        }
        if (!legacy) return;
        const request = rewindRequest(getContext());
        if (sourceKey(request.user) !== saved.key) {
            rewindStatus.textContent = '上次倒推之后世界书或章节摘要又变了，那份结果不能用了，要重新倒推。';
            return;
        }
        applyResponse(saved.response, request.candidates);
        generated = { from: saved.from, key: saved.key, response: saved.response };
        if (stateRow?.field && typeof saved.state === 'string') {
            stateRow.field.value = saved.state;
            stateRow.field.dispatchEvent(new Event('input'));
        }
        for (const row of rewindRows) {
            const edit = saved.edits?.[row.change.title];
            if (!edit) continue;
            row.box.checked = Boolean(edit.checked);
            if (row.field && typeof edit.text === 'string') {
                row.field.value = edit.text;
                row.field.dispatchEvent(new Event('input'));
            }
        }
        rewindStatus.textContent = `已恢复上次倒推的结果（${savedTime(saved)}），没有重新请求。${rewindStatus.textContent}`;
    }
    const resume = () => keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { rewindStatus.textContent = text; }, restore });

    rewindButton.addEventListener('click', () => void keeper.run(async () => {
        busy = true;
        refresh();
        const live = getContext();
        rewindStatus.textContent = `正在用${routeLabel(live, 'rewind')}倒推…`;
        raw.clear();
        try {
            assertSameChat(target, live);
            book = await readBook(live, target.name);
            plan = planUndo(volume.journal, from(), book);
            const request = rewindRequest(live);
            const response = String(await runTask(live, 'rewind', { system: rewindInstructions(stateLimit, 0, false), user: request.user, json: true, format: '只输出一个 JSON 对象：{"state":"","recap":"","updates":[…],"remove":[…]}，不要任何其他文字。', onRaw: raw.capture() }));
            assertSameChat(target, getContext());
            applyResponse(response, request.candidates);
            generated = { from: from(), key: sourceKey(request.user), response };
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

    runButton.addEventListener('click', async () => {
        const n = from();
        const goal = stateRow?.field ? stateRow.field.value.trim() : targetState();
        if (goal === undefined || busy) return;
        busy = saving = true;
        refresh();
        status.textContent = '正在存快照…';
        const report = [];
        try {
            let live = getContext();
            assertSameChat(target, live);
            // 下面按打开弹窗时的撤销记录退：这期间又定稿过（别的弹窗、自动写作），新定稿那章改的条目不在旧记录里，会漏退
            const now = readVolume(live);
            if (now.archivedThrough !== volume.archivedThrough || now.journal.length !== volume.journal.length) {
                throw new Error('打开回退弹窗之后本卷又定稿过，回退范围已经变了。请关掉弹窗重新打开。');
            }
            const current = await readBook(live, target.name);
            const snapshot = await saveSnapshot(live, target.name, `第${volume.volume ?? ''}卷第${n}章回退前·${stamp()}`, { kind: 'beforeRollback', volume: volume.volume, chapter: n }, current);
            report.push(`回退前的整本世界书存成了「${snapshot}」`);

            status.textContent = '正在退回世界书…';
            const fresh = planUndo(volume.journal, n, current);
            const picked = new Set(undoRows.filter(row => row.box.checked).map(row => String(row.item.uid)));
            const undo = applyUndo(current, fresh, { picked, restoreState: false }, { syncOriginal: setWIOriginalDataValue, deleteEntry });
            const rewind = applyRewind(current, rewindRows.filter(row => row.box.checked).map(row => ({ ...row.change, content: row.field ? row.field.value.trim() : row.change.content })), { syncOriginal: setWIOriginalDataValue, deleteEntry });
            if (stateRow?.box.checked) {
                const entry = findState(current);
                if (goal === null) {
                    if (entry) deleteEntry(current, entry.uid);
                } else if (entry) {
                    entry.content = goal;
                    setWIOriginalDataValue(current, entry.uid, 'content', goal);
                }
            }
            assertSameChat(target, getContext());
            await saveBookData(live, target.name, current);
            // 世界书已经退回去了，倒推的结果用掉了；清掉的状态跟着下面几次保存落盘，也不会被复制进分支
            keeper.drop();
            const applied = [...undo.applied, ...rewind.applied];
            report.push(`退回了${stateRow?.box.checked ? '剧情状态' : ''}${applied.length ? `${stateRow?.box.checked ? '和' : ''} ${applied.length} 个条目` : ''}`);
            const skipped = [...undo.skipped, ...rewind.skipped];
            if (skipped.length) report.push(`跳过：${skipped.join('、')}`);

            const replan = $('[data-replan]').checked;
            // 一起定稿的一批里退到中间：定稿进度只能退到这一批的起点，起点到第 n-1 章算写完没定稿
            const batchStart = batchStartFor(fresh, n);
            const next = {
                ...volume,
                archivedThrough: Math.min(n - 1, batchStart - 1),
                writtenThrough: n - 1,
                summaries: Object.fromEntries(Object.entries(volume.summaries).filter(([key]) => Number(key) < n)),
                journal: fresh.first >= 0 ? volume.journal.slice(0, fresh.first) : volume.journal.filter(record => record.chapter < n),
                stateHistory: trimHistory(volume.stateHistory, n - 1),
                replanFrom: replan ? n : null,
                rolledBack: null,
                closed: false,
                // 第 n 章往后要重写：旧字数样本作废，不然重写的章因为「记过了」不再记
                lengthCalibration: pruneSamples(readCalibration(volume), n),
            };

            status.textContent = '正在处理聊天记录…';
            const textOf = textReader(live);
            const cut = rollbackCut(live.chat, n, textOf);
            let branched = false;
            if ($('[data-branch]').checked && cut >= 0) {
                // 先给旧对话打上「已回退」：分支会复制这份数据，进了分支再整体覆盖成回退后的进度。
                await writeVolume(live, { ...volume, rolledBack: { at: new Date().toISOString(), toChapter: n } });
                const oldChat = activeChat(live).chatId;
                const name = await branchChat(cut);
                live = getContext();
                if (!name || activeChat(live).chatId === oldChat) {
                    // 分支没建成：撤掉旧对话上的标记，改在原对话里隐藏
                    await writeVolume(live, volume);
                    report.push('没能建分支，改为在本对话里隐藏第 N 章往后的消息');
                } else {
                    branched = true;
                }
            }
            // 卷数据、重新隐藏、作废标记都先在内存里改好，最后只保存一次整个对话（以前这里要传几十次）。
            // 写入顺序不变：世界书已经写好、旧对话的「已回退」标记在建分支前已经存了，这里只是分支里（或原对话里）的最后一步
            live.updateChatMetadata({ [VOLUME_KEY]: next });
            if (cut >= 0) rehide(live, n - 1, keep, volume.startedThrough);
            else report.push(`聊天里找不到第 ${n} 章的回复，消息没有改动`);
            const hiddenNote = [];
            if (!branched && cut >= 0) {
                // 不建分支时作废的那几章还在本对话里，藏起来：不发给模型，也不会被认成最近一章。
                // 光藏还不够：导出 txt、查原文、攒章定稿都会把隐藏的正文算进来（定稿隐藏的旧章节本来就该算），
                // 所以再打上作废标记，它们认标记跳过
                const discarded = { at: new Date().toISOString(), toChapter: n };
                for (let index = cut + 1; index < live.chat.length; index++) {
                    const message = live.chat[index];
                    message.extra = { ...(message.extra ?? {}), [DISCARDED_FLAG]: discarded };
                }
                markMessagesHidden(live, [[cut + 1, live.chat.length - 1]]);
                hiddenNote.push(`已隐藏第 ${n} 章往后的消息`);
            }
            await live.saveChat();
            report.push(...hiddenNote);
            if (branched) {
                // 改名放在分支里的数据都写完之后：改名后对话 id 会变
                const renameNote = await nameCurrentChat(getContext, { book: target.name, kind: 'branch', volume: volume.volume, chapter: n }, { saved: true });
                report.push(`已在分支对话「${getContext().chatId}」里接着写，旧对话保留为已回退${renameNote ? `（${renameNote}）` : ''}`);
            }

            notice(`已回退到第 ${n} 章：${report.join('；')}。`, skipped.length ? 'warning' : 'success');
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            if (replan) await onReplan?.(n);
        } catch (error) {
            status.textContent = `${error.message || '回退失败。'}${report.length ? `（已完成：${report.join('；')}）` : ''}`;
        } finally {
            busy = saving = false;
            refresh();
        }
    });

    recompute();
    void resume();
    await popup.show();
    void keeper.close();
}
