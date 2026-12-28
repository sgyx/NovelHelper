// 「整理进总纲」弹窗：规划讨论对话里用，通读讨论 → 修订总纲、新建条目、恢复退役条目，逐项确认后写回。
import { createWorldInfoEntry, setWIOriginalDataValue } from './st-api.js';
import { OUTLINE_PREFIX } from './constants.js';
import { assertSameChat, readBook } from './world-state.js';
import { applyLoreChanges, diffSentences } from './lore.js';
import { findProfile, runTask } from './llm.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { readVolume, writeVolume } from './volume.js';
import { messageText } from './textfilter.js';
import { discussionTranscript } from './discussion.js';
import { attachmentNote, loadAttachments } from './attachments.js';
import { findOutlineEntry, stripOutlinePrefix } from './volume-close.js';
import { fillOutlineEntry } from './continuation.js';
import { applyRestore, buildPlanImportRequest, buildPlanRequest, parsePlan, planExtendInstructions, planImportInstructions } from './planning.js';
import { analyzeImport, mergeImport, rangeText } from './plan-import.js';
import { readTextFile } from './draft-dialog.js';
import { saveBookData } from './snapshot.js';
import { lostVolumes, mergePlanOutline, splitOutline } from './outline-patch.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { applyThreads, findThreadsEntry, formatThreads, mergeThreads, parseThreads, readThreads } from './threads.js';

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

/** 起点下拉框里一条消息的样子：带上酒馆消息左上角的编号（#N），对着聊天记录好找。 */
function startLabel(context, chat, index) {
    const text = String(messageText(context, chat[index]) ?? '').replace(/\s+/g, ' ').trim();
    return `#${index} ${chat[index].is_user ? '作者' : 'AI'}：${text.length > 28 ? `${text.slice(0, 28)}…` : text}`;
}

/** 能当起点的消息：没隐藏、有字的。最近的放前面，漏点「规划后续卷」时要找的那条通常就在最后几轮里。 */
function startCandidates(context, chat) {
    const list = [];
    for (let index = chat.length - 1; index >= 0 && list.length < 60; index--) {
        const message = chat[index];
        if (message.is_system || (index === 0 && !message.is_user)) continue;
        if (String(messageText(context, message) ?? '').trim()) list.push(index);
    }
    return list;
}

export async function showPlanExtendDialog({ getContext, notice, target }) {
    const context = getContext();
    const volume = readVolume(context);
    const written = volume.continuation?.lastVolume ?? 0;
    const textOf = message => messageText(context, message);
    // 在开书讨论对话里接着规划时，planFrom 之后才是本次讨论；之前的只作参考，免得开书时的废案被当成新定案。
    // 起点能在下面改：先聊完才想起点「规划后续卷」的话，刚聊的那段全落在起点之前，整理时只会被当作参考
    const reused = Number.isInteger(volume.continuation?.planFrom);
    let from = reused ? volume.continuation.planFrom : 0;
    let transcript;
    let earlier;
    // 消息上的附件要另外取内容（见 attachments.js）。整段对话取一次，本次讨论和早先参考两段都按消息对象查
    let attached = await loadAttachments(context);
    function measure() {
        transcript = discussionTranscript(context.chat, textOf, { from, files: attached.files });
        earlier = from ? discussionTranscript(context.chat, textOf, { to: from, files: attached.files }) : { text: '', count: 0, attachments: 0 };
    }
    measure();

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>整理进总纲</h3>
        <div class="novel-workflow-actions">
            <label><input type="radio" name="novel-plan-mode" value="discuss" checked> 整理本对话的讨论</label>
            <label><input type="radio" name="novel-plan-mode" value="import"> 导入写好的后续卷大纲</label>
        </div>
        <div data-import hidden>
            <p class="novel-workflow-hint">在别处（别的模型）写好了第 ${written + 1} 卷往后的大纲：插件按「第N卷」标题切卷，<b>原文写进总纲</b>，不改写、不压缩。已写完的第 ${written} 卷及以前不动，总纲里已有的同卷号整段替换。AI 只做配套的事：对照已写的剧情列出冲突，补新人物条目，更新故事线。全部预览确认后才写回。</p>
            <div class="novel-workflow-actions">
                <button data-pick type="button" class="menu_button">选择文件…</button>
                <span class="novel-workflow-hint">.md 或 .txt，UTF-8 和 GBK 编码都认；也可以直接粘贴到下面的框里。每卷单独一行「第N卷」开头的标题。</span>
                <input data-file type="file" hidden accept=".md,.markdown,.txt,text/plain,text/markdown">
            </div>
            <textarea data-import-text class="text_pole" rows="8" placeholder="## 第${written + 1}卷：卷名&#10;……"></textarea>
            <p data-import-note class="novel-workflow-hint"></p>
            <label data-beyond-wrap class="novel-workflow-history-row" hidden><input data-beyond type="checkbox"> <span data-beyond-label></span></label>
            <label class="novel-workflow-history-row"><input data-import-check type="checkbox" checked> <span>让 AI 对照已写的剧情查冲突，并补新人物条目、更新故事线（多一次请求；不勾就只写总纲）</span></label>
        </div>
        <p data-discuss-hint class="novel-workflow-hint">AI 通读本对话里的规划讨论<span data-scope></span>：已写完的第 ${written} 卷及以前不改，总纲里已有但还没写的卷按讨论改写，新卷追加在后面；
        把定下的新人物、新地点建成条目（只写登场前就成立的设定），恢复决定回归的退役条目，并列出和已写事实冲突、旧安排被推翻却还没定下替代的地方。全部预览确认后才写回。</p>
        <div data-from class="novel-workflow-plan-from" hidden>
            <label><b>本次讨论从这里算起</b><select data-from-select class="text_pole"></select></label>
            <span class="novel-workflow-hint">这条及以后的消息按本次定案整理，前面的只作参考。先聊完才点「规划后续卷」的话，往前选到这次开始聊后续卷的那条。</span>
        </div>
        <div class="novel-workflow-actions">
            <button data-run type="button" class="menu_button">整理</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>
        <div data-raw></div>
        <div data-conflicts></div>
        <div data-results></div>
        <div class="novel-workflow-actions">
            <button data-save type="button" class="menu_button" disabled>写回世界书</button>
            <span data-save-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const runButton = $('[data-run]');
    const saveButton = $('[data-save]');
    const status = $('[data-status]');
    const saveStatus = $('[data-save-status]');
    const results = $('[data-results]');
    const conflictsBox = $('[data-conflicts]');
    const raw = rawOutputBox();
    $('[data-raw]').replaceWith(raw.element);
    // 回复截断、只拿到前面几部分：总纲照样能用，但没拿到的要说清楚，不然作者以为讨论里没有新人物、没有冲突
    const missingNote = plan => (plan.missing?.length
        ? ` 注意：模型的回复写到一半停了（多半撞上了最大长度），没拿到${plan.missing.join('、')}；要的话把「模型」一行下的最大长度调大后重新整理。`
        : '');
    const scope = $('[data-scope]');
    const fromSelect = $('[data-from-select]');
    const importBox = $('[data-import]');
    const importText = $('[data-import-text]');
    const importNote = $('[data-import-note]');
    const importCheck = $('[data-import-check]');
    const fileInput = $('[data-file]');
    const beyondWrap = $('[data-beyond-wrap]');
    const beyondCheck = $('[data-beyond]');
    const beyondLabel = $('[data-beyond-label]');
    let mode = 'discuss';
    // 起点改了还没存（见 saveFrom）
    let fromDirty = false;
    // 现有总纲：判断导入稿哪几卷是替换、哪几卷是新加。开弹窗时读一次，点「预览导入」时再按最新的读
    let currentOutline = '';
    let importInfo = analyzeImport('', '', written);
    function analyze() {
        importInfo = analyzeImport(importText.value, currentOutline, written);
        importNote.textContent = importInfo.note;
        importNote.dataset.tone = importInfo.tone;
        // 默认不勾：只重写了前几卷、后面的旧卷还要的情况也常见，删错了要手动从快照里找回来
        beyondWrap.hidden = !importInfo.beyond.length;
        if (importInfo.beyond.length) {
            beyondLabel.textContent = `写回时删掉总纲里的第 ${rangeText(importInfo.beyond)} 卷（导入稿只写到第 ${importInfo.volumes.at(-1).volume} 卷；导入稿是完整的新分卷时勾上）`;
        }
        refresh();
    }

    function showCounts() {
        scope.textContent = from ? '（从下面选的起点算起，前面的讨论只作参考）' : '';
        const note = attachmentNote(attached);
        status.textContent = transcript.count
            ? `本次 ${transcript.count} 条讨论${earlier.count ? `，另有 ${earlier.count} 条早先的讨论作参考` : ''}。${note}`
            : (reused && earlier.count
                ? '起点之后还没有讨论：已经聊过后续卷的话，在上面把起点往前选到开始聊的那条。'
                : '本对话还没有新的讨论内容：先和 AI 聊聊后面几卷想怎么写。');
    }

    // 只有「在原来的讨论对话里接着规划」才有起点可选；新开的规划对话整段都是本次讨论
    if (reused) {
        $('[data-from]').hidden = false;
        const candidates = startCandidates(context, context.chat);
        // 原来记的位置是点按钮那一刻的消息数，多半不正好落在某条消息上（比如之后还没聊），单独列一项
        if (!candidates.includes(from)) {
            const after = discussionTranscript(context.chat, textOf, { from }).count;
            fromSelect.append(new Option(`点「规划后续卷」之后（${after ? `${after} 条` : '还没有消息'}）`, String(from)));
        }
        for (const index of candidates) fromSelect.append(new Option(startLabel(context, context.chat, index), String(index)));
        fromSelect.append(new Option('从对话开头算起（开书时的讨论也按定案整理）', '0'));
        fromSelect.value = String(from);
        fromSelect.addEventListener('change', () => {
            from = Number.parseInt(fromSelect.value, 10) || 0;
            fromDirty = true;
            measure();
            showCounts();
            if (outlineRow) status.textContent += ' 起点改了，重新点「整理」才会按新的范围整理。';
            refresh();
        });
    }
    showCounts();

    // 起点要存下来：关掉弹窗再开、或者下次再整理，都按这次选的起点；状态区「接着前面的讨论」也按它判断。
    // 不在每次改下拉框时存：存一次就是把整个讨论对话上传一遍（saveMetadata），来回挑起点会连着传好几次。
    // 改成点「整理」时、写回时（和 planned 一起存）、关弹窗时存，最后落盘的仍是作者最后选的那个
    async function saveFrom() {
        if (!fromDirty) return '';
        try {
            const live = getContext();
            assertSameChat(target, live);
            const saved = readVolume(live);
            if (saved.continuation) await writeVolume(live, { ...saved, continuation: { ...saved.continuation, planFrom: from } });
            fromDirty = false;
            return '';
        } catch (error) {
            return `起点没存下（这次整理照样按它算）：${error.message}`;
        }
    }

    for (const radio of root.querySelectorAll('input[name="novel-plan-mode"]')) {
        radio.addEventListener('change', () => {
            if (!radio.checked || busy) return;
            mode = radio.value;
            importBox.hidden = mode !== 'import';
            $('[data-discuss-hint]').hidden = mode === 'import';
            $('[data-from]').hidden = mode === 'import' || !reused;
            // 换了模式，上一次的预览作废：不然整理的结果和导入的结果会被混着写回
            results.replaceChildren();
            conflictsBox.replaceChildren();
            outlineRow = null;
            generated = null;
            if (mode === 'import') {
                status.textContent = '选文件或粘贴后点「预览导入」。';
                loadOutline();
                analyze();
            } else showCounts();
            refresh();
        });
    }
    // 粘贴几十万字的大纲后每敲一个字都整份切卷对比会顿，停手 300ms 再算；
    // 失焦时立刻补算，点「预览导入」前按钮的可用状态已经是最新的（预览本身也会按框里最新的文字重算）
    let analyzeTimer = null;
    const flushAnalyze = () => {
        if (analyzeTimer === null) return;
        clearTimeout(analyzeTimer);
        analyzeTimer = null;
        analyze();
    };
    importText.addEventListener('input', () => {
        clearTimeout(analyzeTimer);
        analyzeTimer = setTimeout(() => {
            analyzeTimer = null;
            analyze();
        }, 300);
    });
    importText.addEventListener('blur', flushAnalyze);
    $('[data-pick]').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const picked = fileInput.files?.[0];
        if (!picked) return;
        try {
            importText.value = await readTextFile(picked);
            status.textContent = `已读入「${picked.name}」。`;
        } catch (error) {
            status.textContent = `读取失败：${error.message || error}`;
        }
        // 清掉选择，同一个文件改过之后再选一次也能触发 change
        fileInput.value = '';
        clearTimeout(analyzeTimer);
        analyzeTimer = null;
        analyze();
    });
    // 现有总纲只有导入模式用得上（判断导入稿哪几卷是替换）：第一次切到导入时才读，只整理讨论的不多读一次整本书
    let outlineLoading = null;
    function loadOutline() {
        outlineLoading ??= readBook(context, target.name).then(book => {
            currentOutline = stripOutlinePrefix(findOutlineEntry(book)?.content ?? '');
            if (importText.value.trim()) analyze();
        }).catch(() => {});
    }

    let busy = false;
    let saving = false;
    let outlineBefore = null;
    let outlineRow = null;
    let createRows = [];
    let restoreRows = [];
    let threadsRow = null;
    let threadsBefore = null;
    // 这次整理的结果（模型的回复和当时的情况），关掉弹窗再打开靠它重新画出来
    let generated = null;
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !saving });

    const picker = buildRoutePicker(getContext, ['plan'], { busy: () => busy });
    runButton.parentElement.before(picker.root);

    function refresh() {
        picker.refresh();
        fromSelect.disabled = busy;
        importText.disabled = busy;
        runButton.textContent = mode === 'import' ? '预览导入' : '整理';
        runButton.disabled = busy || (mode === 'import' ? !importInfo.volumes.length : !transcript.count);
        saveButton.disabled = busy || !outlineRow;
    }

    function row({ title, badge, before, after, checked, note, keys, tone = '' }) {
        const box = el('div', 'novel-workflow-change');
        const head = el('label', 'novel-workflow-change-head');
        const toggle = el('input');
        toggle.type = 'checkbox';
        toggle.checked = checked;
        head.append(toggle, el('b', '', title), el('span', 'novel-workflow-badge', badge));
        if (note) {
            const hint = el('span', 'novel-workflow-hint', note);
            if (tone) hint.dataset.tone = tone;
            head.append(hint);
        }
        box.append(head);
        let keysInput = null;
        if (keys) {
            keysInput = el('input', 'text_pole');
            keysInput.value = keys.join('、');
            keysInput.title = '触发关键词，用「、」分隔；只用全名和独特的别名';
            const label = el('label', '', '关键词');
            label.append(keysInput);
            box.append(label);
        }
        let diff = null;
        if (before) {
            diff = el('pre', 'novel-workflow-diff');
            renderDiff(diff, before, after);
            box.append(diff);
        }
        const field = el('textarea', 'text_pole');
        field.rows = badge === '总纲' || badge === '故事线' ? 10 : 3;
        field.value = after;
        if (diff) {
            // 总纲几万字时每敲一个字重算对比会顿，停手 300ms 再算，结果和每次都算一样
            let timer = null;
            field.addEventListener('input', () => {
                clearTimeout(timer);
                timer = setTimeout(() => renderDiff(diff, before, field.value), 300);
            });
        }
        box.append(field);
        results.append(box);
        return { toggle, field, keysInput, title, filled: after, filledKeys: keysInput?.value ?? '' };
    }

    /** 冲突与待定：整理和导入共用 */
    function renderConflicts(plan, hint = '这些不会自动改世界书。要改已经写出来的事实，得用「重写本卷」或「回退到第 N 章」；只是计划没交代清楚、或者推翻了旧安排还没定新的，回对话里讨论清楚再整理一次。') {
        results.replaceChildren();
        conflictsBox.replaceChildren();
        if (plan.conflicts.length) {
            const warn = el('div', 'novel-workflow-section');
            warn.dataset.tone = 'warn';
            warn.append(el('h4', '', '冲突与待定'));
            const list = el('ul');
            for (const item of plan.conflicts) list.append(el('li', '', item));
            warn.append(list, el('p', 'novel-workflow-hint', hint));
            conflictsBox.append(warn);
        }
    }

    /** 总纲、故事线、新建、恢复几行预览：整理和导入共用，写回也走同一段 */
    function renderRows(book, plan, oldOutline, after, notes, warn) {
        outlineRow = row({ title: '全书总纲', badge: '总纲', before: oldOutline, after, checked: !warn, note: notes.join('；'), tone: warn ? 'warn' : '' });
        // 故事线：只在模型给了变化时出一行。表还没有的书，讨论里定下的线照样可以建出来
        threadsBefore = findThreadsEntry(book)?.content ?? null;
        const oldThreads = readThreads(book);
        const threadChange = mergeThreads(oldThreads, plan.threads);
        threadsRow = threadChange.changed.length || threadChange.added.length
            ? row({
                title: '故事线', badge: '故事线', before: formatThreads(oldThreads), after: formatThreads(threadChange.threads), checked: true,
                note: [threadChange.added.length ? `新增 ${threadChange.added.join('、')}` : '', threadChange.changed.length ? `改了 ${threadChange.changed.join('、')}` : ''].filter(Boolean).join('；'),
            })
            : null;
        createRows = plan.created.map(change => ({ change, ...row({ title: change.title, badge: '新建', before: '', after: change.content, checked: true, note: change.reason, keys: change.keys }) }));
        restoreRows = plan.restore.map(item => ({ item, ...row({
            title: item.title, badge: '恢复', before: item.before, after: item.full || item.before, checked: true,
            note: [item.enable ? '重新启用' : '', item.full ? '换回缩写前的原文' : '', item.reason].filter(Boolean).join('；'),
        }) }));
    }

    const allRows = () => [outlineRow, threadsRow, ...createRows, ...restoreRows].filter(Boolean);
    const contentKeys = book => ({ outline: sourceKey(findOutlineEntry(book)?.content ?? ''), threads: sourceKey(findThreadsEntry(book)?.content ?? '') });

    /** 导入模式的预览：刚检查完的，或者上次关弹窗前存下的。response 为空 = 没让 AI 检查 */
    function renderImport(made, book) {
        outlineBefore = findOutlineEntry(book)?.content ?? '';
        const oldOutline = stripOutlinePrefix(outlineBefore);
        currentOutline = oldOutline;
        const info = analyzeImport(made.importText, oldOutline, written);
        if (!info.volumes.length) throw new Error(info.note || '没有能导入的卷。');
        const merged = mergeImport(oldOutline, info.volumes, written, { remove: made.beyond ? info.beyond : [] });
        const plan = made.response === null
            ? { created: [], restore: [], conflicts: [], threads: [], ignored: [] }
            : parsePlan(made.response, book, { outline: false });
        renderConflicts(plan, '这些不会自动改世界书，也不会改导入的大纲。要改大纲，在下面的总纲框里直接改，或者先写回、再在这个对话里讨论后点「整理」；要改已经写出来的事实，得用「重写本卷」或「回退到第 N 章」。');
        renderRows(book, plan, oldOutline, merged.text, merged.notes, merged.warn);
        return made.response !== null
            ? `检查完成：${plan.conflicts.length} 处冲突、${plan.created.length} 个新条目、${plan.restore.length} 个恢复${plan.ignored.length ? `；忽略了：${plan.ignored.join('、')}` : ''}。逐项核对后写回。${missingNote(plan)}`
            : '没让 AI 检查，只写总纲。核对后写回。';
    }

    /** 导入模式：大纲原文由插件合并进总纲，模型只做配套检查（可以不勾） */
    async function runImport() {
        busy = true;
        refresh();
        const live = getContext();
        try {
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            const info = analyzeImport(importText.value, stripOutlinePrefix(findOutlineEntry(book)?.content ?? ''), written);
            if (!info.volumes.length) throw new Error(info.note || '没有能导入的卷。');
            const made = { mode: 'import', written, importText: importText.value, beyond: beyondCheck.checked, response: null, keys: contentKeys(book) };
            raw.clear();
            if (importCheck.checked) {
                status.textContent = `正在用${routeLabel(live, 'plan')}对照已写的剧情检查…`;
                made.response = String(await runTask(live, 'plan', {
                    system: planImportInstructions(written, info.volumes[0].volume),
                    user: buildPlanImportRequest(book, info.volumes.map(item => item.content).join('\n\n'), written),
                    json: true,
                    format: '只输出一个 JSON 对象：{"created":[…],"restore":[…],"conflicts":[…],"threads":[…]}，不要任何其他文字，不要复述大纲。',
                    onRaw: raw.capture(),
                }));
                assertSameChat(target, getContext());
            }
            status.textContent = renderImport(made, book);
            generated = made;
            // 没让 AI 检查的没花钱，重新点一下就有，不占对话的地方
            if (made.response !== null) await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '导入失败，请重试。';
            status.textContent = raw.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }

    /** 整理讨论的预览：刚整理完的，或者上次关弹窗前存下的 */
    function renderDiscuss(made, book) {
        outlineBefore = findOutlineEntry(book)?.content ?? '';
        const oldOutline = stripOutlinePrefix(outlineBefore);
        const plan = parsePlan(made.response, book);
        renderConflicts(plan);
        const merged = plan.outlinePatch ? mergePlanOutline(oldOutline, plan.outlinePatch, written) : null;
        let after = plan.outline;
        const notes = [];
        let warn = false;
        if (merged) {
            after = merged.text;
            if (merged.headChanged) notes.push('改了总纲开头');
            if (merged.changed.length) notes.push(`改写第 ${merged.changed.join('、')} 卷`);
            if (merged.added.length) notes.push(`新增第 ${merged.added.join('、')} 卷`);
            if (merged.removed.length) notes.push(`删掉第 ${merged.removed.join('、')} 卷`);
            if (!notes.length) notes.push('总纲没有变化');
            notes.push('其余各卷逐字保留');
            if (merged.ignored.length) notes.push(`模型还写了已写完的第 ${merged.ignored.join('、')} 卷，没有采用`);
            if (merged.rescuedBlocks.length) notes.push(`删掉的末卷后面的【${merged.rescuedBlocks.join('】【')}】是全书性的段落，已挪到新的最后一卷后面，不需要的话在下面删掉`);
            if (merged.keptBlocks.length) notes.push(`模型改末卷时没带上末尾的【${merged.keptBlocks.join('】【')}】，已原样保留，不需要的话在下面删掉`);
            if (merged.shrunk.length) notes.push(`第 ${merged.shrunk.join('、')} 卷的新写法比原来短了四成以上，可能丢了内容，请对照核对`);
            warn = merged.removed.length > 0 || merged.shrunk.length > 0;
        } else if (plan.outlinePatch) {
            // 总纲切不开却拿到了按卷修改：只能把新写的卷接在原总纲后面，交给作者在文本框里整理
            const volumes = (plan.outlinePatch.volumes ?? []).map(item => String(item?.content ?? '').trim()).filter(Boolean);
            after = [String(plan.outlinePatch.head ?? '').trim() || oldOutline, ...volumes].filter(Boolean).join('\n\n');
            notes.push('原总纲没有「第N卷」标题，新写的卷接在了后面，请在文本框里整理后再写回');
            warn = true;
        } else {
            const lost = oldOutline ? lostVolumes(oldOutline, after) : [];
            if (lost.length) {
                notes.push(`新总纲里没有了第 ${lost.join('、')} 卷（旧总纲里有），写回会把它们的计划弄丢；请补回文本框再勾选`);
                warn = true;
            }
        }
        renderRows(book, plan, oldOutline, after, notes, warn);
        return `整理完成：${plan.created.length} 个新条目、${plan.restore.length} 个恢复${plan.ignored.length ? `；忽略了：${plan.ignored.join('、')}` : ''}。逐项核对后写回。${missingNote(plan)}`;
    }

    async function runDiscuss() {
        busy = true;
        refresh();
        const live = getContext();
        status.textContent = `正在用${routeLabel(live, 'plan')}整理…`;
        raw.clear();
        let fromNote = '';
        try {
            assertSameChat(target, live);
            fromNote = await saveFrom();
            // 弹窗开着时可能刚传了附件，或者上次没读到的这次能读到了
            attached = await loadAttachments(live);
            measure();
            const book = await readBook(live, target.name);
            // 总纲能按卷切开：模型只写改哪几卷、加哪几卷，插件合并，没提到的卷逐字保留；切不开（或还没有总纲）才整份输出
            const oldOutline = stripOutlinePrefix(findOutlineEntry(book)?.content ?? '');
            const patch = Boolean(splitOutline(oldOutline));
            const response = String(await runTask(live, 'plan', {
                system: planExtendInstructions(written, { earlier: Boolean(earlier.count), patch }),
                user: buildPlanRequest(book, transcript.text, written, earlier.text, { patch }),
                json: true,
                format: patch
                    ? '只输出一个 JSON 对象：{"outline":{"head":"","volumes":[…],"remove":[…]},"created":[…],"restore":[…],"conflicts":[…],"threads":[…]}，不要任何其他文字。'
                    : '只输出一个 JSON 对象：{"outline":"","created":[…],"restore":[…],"conflicts":[…],"threads":[…]}，不要任何其他文字。',
                onRaw: raw.capture(),
            }));
            assertSameChat(target, getContext());
            const made = { mode: 'discuss', written, from, count: transcript.count, response, keys: contentKeys(book) };
            const done = renderDiscuss(made, book);
            generated = made;
            status.textContent = `${done}${fromNote ? ` ${fromNote}` : ''}`;
            await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '整理失败，请重试。';
            status.textContent = raw.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }
    runButton.addEventListener('click', () => void keeper.run(mode === 'import' ? runImport : runDiscuss));

    const keeper = createKeeper({
        getContext, kind: 'plan', busy: () => busy,
        collect: () => generated && generated.response !== null ? {
            ...generated,
            // 按条目名记：恢复时重新解析，行数可能因为世界书变了而不同。没改过的只记勾选，不把整份总纲再存一份
            edits: Object.fromEntries(allRows().map(item => [item.title, {
                checked: item.toggle.checked,
                ...(item.field.value !== item.filled ? { text: item.field.value } : {}),
                ...(item.keysInput && item.keysInput.value !== item.filledKeys ? { keys: item.keysInput.value } : {}),
            }])),
        } : null,
    });

    /** 恢复上次关掉前的结果：按现在的世界书重新解析合并，再套上作者手改的内容 */
    async function restore(saved) {
        // 又写完一卷了：上次整理时还算「后续」的卷现在不能动，那份结果用不上
        if (saved.written !== written) {
            keeper.drop();
            return;
        }
        const book = await readBook(getContext(), target.name);
        const { edits = {}, book: _book, at: _at, ...made } = saved;
        if (made.mode === 'import') {
            const radio = root.querySelector('input[name="novel-plan-mode"][value="import"]');
            // 切模式的监听在忙的时候不动，这里直接摆成导入的样子
            radio.checked = true;
            mode = 'import';
            importBox.hidden = false;
            $('[data-discuss-hint]').hidden = true;
            $('[data-from]').hidden = true;
            importText.value = made.importText;
            beyondCheck.checked = made.beyond;
            importCheck.checked = true;
            currentOutline = stripOutlinePrefix(findOutlineEntry(book)?.content ?? '');
            analyze();
        }
        const done = made.mode === 'import' ? renderImport(made, book) : renderDiscuss(made, book);
        generated = made;
        const keys = contentKeys(book);
        const moved = [];
        for (const item of allRows()) {
            const name = item === outlineRow ? 'outline' : item === threadsRow ? 'threads' : '';
            // 旧内容变了：手改是在旧底子上改的，套回去会把后来的修改盖掉
            if (name && keys[name] !== made.keys?.[name]) {
                moved.push(item.title);
                continue;
            }
            const edit = edits[item.title];
            if (!edit) continue;
            if (typeof edit.text === 'string') {
                item.field.value = edit.text;
                item.field.dispatchEvent(new Event('input'));
            }
            if (item.keysInput && typeof edit.keys === 'string') item.keysInput.value = edit.keys;
            item.toggle.checked = Boolean(edit.checked);
        }
        const notes = [`已恢复上次关闭前的结果（${savedTime(saved)}），没有重新请求`];
        if (made.mode === 'discuss' && (made.count !== transcript.count || made.from !== from)) notes.push('之后讨论又有变化，新定下的内容要重新点「整理」才会算进来');
        if (moved.length) notes.push(`${moved.join('、')}在整理之后被改过，已按现在的内容重新合并，重新核对`);
        status.textContent = `${notes.join('；')}。${done}`;
    }

    saveButton.addEventListener('click', async () => {
        if (!outlineRow || busy) return;
        busy = saving = true;
        refresh();
        saveStatus.textContent = '正在写回…';
        try {
            const live = getContext();
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            const report = [];
            if (outlineRow.toggle.checked && outlineRow.field.value.trim()) {
                let entry = findOutlineEntry(book);
                if (entry && outlineBefore !== null && String(entry.content ?? '') !== outlineBefore) throw new Error('全书总纲在整理之后被改过，请重新整理。');
                if (!entry) {
                    entry = createWorldInfoEntry('', book);
                    if (!entry) throw new Error('无法创建全书总纲条目。');
                }
                const content = `${OUTLINE_PREFIX}${outlineRow.field.value.trim()}`;
                fillOutlineEntry(entry, content);
                setWIOriginalDataValue(book, entry.uid, 'content', content);
                report.push('总纲');
            }
            const created = applyLoreChanges(book, createRows.filter(item => item.toggle.checked).map(item => ({
                ...item.change,
                content: item.field.value.trim(),
                keys: item.keysInput.value.split(/[、,，\s]+/).map(key => key.trim()).filter(Boolean),
            })).filter(change => change.content), { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            const restored = applyRestore(book, restoreRows.filter(item => item.toggle.checked).map(item => ({ ...item.item, content: item.field.value.trim() })), { syncOriginal: setWIOriginalDataValue });
            report.push(...created.applied, ...restored.applied);
            const skipped = [...created.skipped, ...restored.skipped];
            if (threadsRow?.toggle.checked && threadsRow.field.value.trim()) {
                if ((findThreadsEntry(book)?.content ?? null) !== threadsBefore) {
                    skipped.push('故事线（整理之后被改过）');
                } else {
                    const threads = parseThreads(threadsRow.field.value);
                    if (threads.length) {
                        applyThreads(book, threads, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
                        report.push('故事线');
                    }
                }
            }
            if (!report.length) throw new Error(skipped.length ? `没有写入任何内容：${skipped.join('、')}` : '没有勾选要写入的内容。');
            assertSameChat(target, getContext());
            await saveBookData(live, target.name, book);
            const volume = readVolume(getContext());
            // 写回了就清掉存着的结果：下面写卷数据会一起保存，不写卷数据的单独存一次
            if (volume.continuation) keeper.drop();
            else await keeper.clear();
            // 没存的起点跟着这一次一起存，省一次整对话上传
            if (volume.continuation) {
                await writeVolume(getContext(), { ...volume, continuation: { ...volume.continuation, planned: true, ...(fromDirty ? { planFrom: from } : {}) } });
                fromDirty = false;
            }
            notice(`已写回：${report.join('、')}${skipped.length ? `；跳过：${skipped.join('、')}` : ''}。下一步点「开第 ${written + 1} 卷」。`, skipped.length ? 'warning' : 'success');
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            saveStatus.textContent = error.message || '写回失败。';
        } finally {
            busy = saving = false;
            refresh();
        }
    });

    refresh();
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { status.textContent = text; }, restore });
    await popup.show();
    clearTimeout(analyzeTimer);
    void keeper.close();
    // 关弹窗时兜底：改了起点却没点「整理」也没写回的，照样存上
    const fromError = await saveFrom();
    if (fromError) notice(fromError.replace('（这次整理照样按它算）', ''), 'warning');
}
