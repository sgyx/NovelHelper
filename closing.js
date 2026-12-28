// 收卷弹窗：卷回顾、前情提要、总纲修订（closeVolume 任务）和退役名单（retire 任务）并行生成，
// 逐项确认后一次写回世界书。
import { createWorldInfoEntry, setWIOriginalDataValue, worldInfoCache } from './st-api.js';
import { RECAP_TITLE } from './constants.js';
import { assertSameChat, findState, readBook, worldRequest } from './world-state.js';
import { diffSentences, isLoreEntry } from './lore.js';
import { isDiscarded } from './volume.js';
import { chapterBody, pickChapters } from './volume-export.js';
import { volumeGrams } from './voice-ref.js';
import { readRules } from './book-rules.js';
import { baseBookName } from './backup-data.js';
import { importedUids } from './wb-check.js';
import { findProfile, runTask } from './llm.js';
import { END_RULE, lastSection, takeEnd } from './endmark.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { getLimit, getRoute } from './settings.js';
import { readVolume, writeVolume } from './volume.js';
import { latestChapterReply, messageText } from './textfilter.js';
import {
    CLOSE_MARKS, CORE_TITLE, RETIRE_INSTRUCTIONS, mergeEstablished, applyClose, buildRetireRequest, closeInstructions, collectSummaries, endingOf, findByTitle, findOutlineEntry,
    parseClose, parseRetire, reviewTitle, stripOutlinePrefix,
} from './volume-close.js';
import { saveSnapshot } from './snapshot.js';
import { lostVolumes, mergeOutline, segmentedOutline, splitOutline } from './outline-patch.js';
import { volumeEndLabel } from './history.js';
import {
    CLOSE_THREADS_INSTRUCTIONS, advanceFromCards, applyThreads, findThreadsEntry, formatThreads, jsonList, mergeThreads, parseThreads, readThreads,
} from './threads.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const charCount = text => [...String(text ?? '')].length;

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

function renderDiff(target, before, after) {
    target.replaceChildren();
    for (const part of diffSentences(before, after)) {
        target.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
    }
}

/** 一个可勾选、可编辑的预览块；有旧内容时显示新旧对比。 */
function section(title, hint, checked) {
    const box = el('div', 'novel-workflow-section');
    const head = el('label', 'novel-workflow-change-head');
    const toggle = el('input');
    toggle.type = 'checkbox';
    toggle.checked = checked;
    const count = el('span', 'novel-workflow-hint');
    head.append(toggle, el('b', '', title), count);
    const note = el('span', 'novel-workflow-hint', hint);
    const diff = el('pre', 'novel-workflow-diff');
    diff.hidden = true;
    const field = el('textarea', 'text_pole');
    field.rows = 6;
    box.append(head, note, diff, field);
    // hint / checked 留着：重新生成时 fill() 要把上一次的截断提醒和取消勾选恢复回来
    return { box, toggle, field, diff, count, note, hint, checked, title, filled: '' };
}

export async function showClosingDialog({ getContext, notice, target }) {
    const context = getContext();
    const volume = readVolume(context);
    const reviewLimit = getLimit(context, 'reviewLimit');
    const recapLimit = getLimit(context, 'recapLimit');
    const summaries = collectSummaries(volume, context.chat, message => messageText(context, message));

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>收卷</h3>
        <p class="novel-workflow-hint">把这一卷整理进世界书：卷回顾（不常驻，提到卷名时调出）、前情提要（常驻，整体重写）、
        总纲修订（默认不写入）、退役条目（默认全部勾选，不想退役的取消勾选）。全部预览确认后才写回。</p>
        <div class="novel-workflow-route-row">
            <label>卷号<input data-volume class="text_pole" type="number" min="1" step="1"></label>
        </div>
        <label>本卷各章摘要 <span data-sum-hint class="novel-workflow-hint"></span>
            <textarea data-summaries class="text_pole" rows="6"></textarea>
        </label>
        <div class="novel-workflow-actions">
            <button data-generate type="button" class="menu_button">生成收卷整理</button>
            <span data-gen-status role="status" aria-live="polite"></span>
        </div>
        <div data-results></div>
        <details data-grams hidden><summary>本卷用得最多的词串（只是统计）</summary>
            <p class="novel-workflow-hint">本卷各章正文里重复最多的词串，去掉了本书人名和常用词，后面是每万字出现几次。只给你看，不发给模型：用滥的动作、口头禅可以在「校准文风」时提出来改。</p>
            <p data-gram-list></p>
        </details>
        <div class="novel-workflow-actions">
            <button data-save type="button" class="menu_button" disabled>写回世界书</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const volumeInput = $('[data-volume]');
    const summaryField = $('[data-summaries]');
    const results = $('[data-results]');
    const generateButton = $('[data-generate]');
    // 在弹窗里直接换整理 / 退役两个任务的模型，不用去顶部 API 连接切
    const picker = buildRoutePicker(getContext, ['closeVolume', 'retire', 'threads'], { busy: () => busy });
    generateButton.parentElement.before(picker.root);
    const saveButton = $('[data-save]');
    const genStatus = $('[data-gen-status]');
    const status = $('[data-status]');
    // 收卷三个请求一起发，各自的原文分段放：哪一部分「模型没有给出」时，对照这里看是没写、写错标记还是被截断
    const raw = rawOutputBox().place(genStatus);

    volumeInput.value = volume.volume ?? '';
    // 只对填了文风的书（第三期都只对启用文风的书）；读书失败就不显示，不挡收卷
    async function showVolumeGrams() {
        try {
            const data = await readBook(context, baseBookName(target.name));
            if (!readRules(data).voice) return;
            const texts = pickChapters((context.chat ?? [])
                .map((message, index) => ({ message, index }))
                .filter(({ message }) => !message.is_user && !isDiscarded(message))
                .map(({ message, index }) => ({ index, text: messageText(context, message, index) })))
                .map(item => chapterBody(item.text).split('\n').slice(1).join('\n'));
            const names = Object.values(data.entries).filter(isLoreEntry).map(entry => String(entry.comment ?? '').trim());
            const grams = volumeGrams(texts, names);
            if (!grams.length) return;
            $('[data-gram-list]').textContent = grams.map(item => `${item.gram} ${item.perTenThousand}`).join('、');
            $('[data-grams]').hidden = false;
        } catch (error) {
            console.warn('[novel-writing-workflow] 统计本卷高频词串失败', error);
        }
    }
    summaryField.value = summaries.text;
    void showVolumeGrams();
    $('[data-sum-hint]').textContent = summaries.missing.length
        ? `第 ${summaries.missing.join('、')} 章没有定稿摘要，暂用正文开头代替，建议改成一两句概括`
        : '来自每章定稿时存下的摘要，可修改';
    $('[data-sum-hint]').dataset.tone = summaries.missing.length ? 'warn' : '';
    genStatus.textContent = volume.cards.length && volume.archivedThrough < volume.cards.at(-1).number
        ? `本卷大纲还有章节没定稿（已定稿至第 ${volume.archivedThrough} 章），也可以先收卷。`
        : '';

    const review = section('卷回顾', '新建或更新本卷的回顾条目，用卷名触发，不常驻。', true);
    const recap = section(RECAP_TITLE, '常驻条目，整体替换旧的前情提要。', true);
    const settingsPart = section('新增设定', '框里是常驻的「核心设定」里「【写作中确立的设定】」这一整段：之前各卷记下的在前，本卷新增的接在后面。写正文和审稿都会看到它。不对的、不算设定的（人物近况、一次性事件）删掉；被本卷取代的旧设定（新行末尾写着「取代：……」）也顺手删掉。写入时整段替换这一段，核心设定其他内容不动。', true);
    const outline = section('全书总纲修订', '作者确认的计划，默认不改；核对对比后勾选才写入。', false);
    // 故事线：进度由模型按本卷摘要写，「最后推进」由插件按章节卡的线索栏算（见 threads.js 开头为什么在收卷时更新）
    const threadsPart = section('故事线', '各条线截至本卷结束走到了哪一步；「最后推进」按本卷章节卡的「线索」栏算。', true);
    threadsPart.field.rows = 10;
    let threadsBefore = null;
    const retireBox = el('div', 'novel-workflow-section');
    const retireStatus = el('span', 'novel-workflow-hint');
    const retireList = el('div');
    const retireHead = el('h4', '', '退役条目 ');
    retireHead.append(retireStatus);
    retireBox.append(retireHead, retireList);

    let busy = false;
    let saving = false;
    let ready = false;
    let before = { review: '', recap: '', core: '', outline: '' };
    // 这次生成的结果（模型的三份回复 + 当时的卷号、摘要和旧内容指纹），关掉弹窗再打开靠它重新画出来
    let generated = null;
    /** @type {{item: object, box: HTMLInputElement, action: HTMLSelectElement, field: HTMLTextAreaElement}[]} */
    let retireRows = [];
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !saving,
    });

    function refresh() {
        picker.refresh();
        generateButton.disabled = busy;
        volumeInput.disabled = summaryField.disabled = busy;
        saveButton.disabled = busy || !ready;
        review.count.textContent = ready ? `${charCount(review.field.value)} / ${reviewLimit} 字` : '';
        recap.count.textContent = ready ? `${charCount(recap.field.value)} / ${recapLimit} 字` : '';
        recap.count.dataset.tone = ready && charCount(recap.field.value) > recapLimit ? 'warn' : '';
    }

    for (const part of [review, recap, settingsPart, outline, threadsPart]) {
        part.field.addEventListener('input', () => {
            if (!part.diff.hidden) renderDiff(part.diff, part.diffBefore, part.field.value);
            refresh();
        });
    }

    function renderRetire(items, ignored, imported = new Set()) {
        retireRows = [];
        retireList.replaceChildren();
        retireStatus.textContent = items.length
            ? `模型建议 ${items.length} 条，默认全部勾选；还要用的取消勾选。${ignored.length ? `忽略了不认识的：${ignored.join('、')}` : ''}`
            : '没有建议退役的条目。';
        for (const item of items) {
            const row = el('div', 'novel-workflow-change');
            const head = el('label', 'novel-workflow-change-head');
            const box = el('input');
            box.type = 'checkbox';
            // 默认全勾（作者定的）：提示词只让模型列有明确退场依据的，逐条勾太费事。
            // 勾错了也能找回：停用的条目还在书里，缩成一行的留着原文
            box.checked = true;
            const action = el('select', 'text_pole');
            action.append(new Option('缩成一行', 'shrink'), new Option('停用', 'disable'));
            action.value = item.action;
            action.style.width = 'auto';
            head.append(box, el('b', '', item.title), action);
            // 原书条目（用现成世界书开的书）：退役前多看一眼，原书作者写的设定停用或缩写了，回归时要从原文恢复
            if (imported.has(item.uid)) head.append(el('span', 'novel-workflow-badge', '原书条目'));
            if (item.reason) head.append(el('span', 'novel-workflow-hint', item.reason));
            const field = el('textarea', 'text_pole');
            field.rows = 2;
            field.value = item.content;
            field.placeholder = '缩写后的一行';
            const old = el('details');
            old.append(el('summary', '', '原内容'), el('pre', 'novel-workflow-diff', item.before));
            const sync = () => { field.hidden = action.value === 'disable'; };
            action.addEventListener('change', sync);
            sync();
            row.append(head, field, old);
            retireList.append(row);
            retireRows.push({ item, box, action, field });
        }
    }

    function fill(part, text, old) {
        part.note.textContent = part.hint;
        delete part.note.dataset.tone;
        part.toggle.checked = part.checked;
        part.field.value = text;
        part.filled = text;
        part.diffBefore = old;
        part.diff.hidden = !old;
        if (old) renderDiff(part.diff, old, text);
        part.toggle.disabled = !text;
        if (!text) {
            part.toggle.checked = false;
            part.note.textContent = '模型没有给出这一部分。';
        }
    }

    const basisKey = () => {
        const now = readVolume(getContext());
        return `${now.archivedThrough}|${sourceKey(collectSummaries(now, getContext().chat, message => messageText(getContext(), message)).text)}`;
    };
    const oldContents = (book, number) => ({
        review: findByTitle(book, reviewTitle(number))?.content ?? '',
        recap: findByTitle(book, RECAP_TITLE)?.content ?? '',
        core: findByTitle(book, CORE_TITLE)?.content ?? '',
        outline: findOutlineEntry(book)?.content ?? '',
    });
    const contentKeys = (book, number) => {
        const old = oldContents(book, number);
        return { review: sourceKey(old.review), recap: sourceKey(old.recap), settings: sourceKey(old.core), outline: sourceKey(old.outline), threads: sourceKey(findThreadsEntry(book)?.content ?? '') };
    };
    // 存档里的名字 → 预览块；作者手改的内容和勾选按这个名字存取
    const parts = { review, recap, settings: settingsPart, outline, threads: threadsPart };

    /** 把模型的回复（刚生成的，或者上次关弹窗前存下的）对着 book 解析、画出预览 */
    function render(made, book, candidates) {
        const number = made.number;
        before = oldContents(book, number);
        const outlineEntry = findOutlineEntry(book);
        const oldOutline = stripOutlinePrefix(before.outline);
        const patchOutline = Boolean(splitOutline(oldOutline));
        // 生成时还没有故事线表的，没请求过这一项，恢复时就算表已经建了也没有内容可预览
        const oldThreads = made.threads ? readThreads(book) : [];
        threadsBefore = findThreadsEntry(book)?.content ?? null;
        ready = false;
        results.replaceChildren(review.box, recap.box, settingsPart.box, outline.box, ...(oldThreads.length ? [threadsPart.box] : []), retireBox);
        const problems = [];
        let closeOk = false;
        if (made.close.error === undefined) {
            const end = takeEnd(made.close.text);
            const written = parseClose(end.text);
            fill(review, written.review, before.review);
            fill(recap, written.recap, before.recap);
            // 整段编辑：之前各卷的 + 本卷新增的。没有新增时照样可以在这里删改旧的，只是默认不勾
            const established = mergeEstablished(before.core, written.settings);
            fill(settingsPart, established.text, established.existing);
            if (!established.fresh.length) {
                settingsPart.toggle.checked = false;
                settingsPart.note.textContent = established.text
                    ? '本卷没有新增设定。要删改之前各卷记下的，在框里改完再勾上。'
                    : '本卷没有新增设定（或模型没写这一部分）。';
            } else if (established.existing) {
                settingsPart.note.textContent = `${settingsPart.hint}（本卷新增 ${established.fresh.length} 条）`;
            }
            let outlineNote = '';
            let outlineWarn = false;
            if (patchOutline && written.outline) {
                const merged = mergeOutline(oldOutline, written.outline, number);
                fill(outline, merged.text, oldOutline);
                const notes = [`按卷合并：${merged.foundClosing ? `第 ${number} 卷标为已完成` : `总纲里没找到第 ${number} 卷，没有标完成`}`];
                notes.push(merged.changed.length ? `改了第 ${merged.changed.join('、')} 卷` : '后续各卷没有改');
                notes.push('其余各卷逐字保留');
                if (merged.ignored.length) notes.push(`模型还写了第 ${merged.ignored.join('、')} 卷（已写完的卷或总纲里没有的卷），没有采用`);
                if (merged.keptBlocks.length) notes.push(`模型改末卷时没带上末尾的【${merged.keptBlocks.join('】【')}】，已原样保留，不需要的话在下面删掉`);
                if (merged.shrunk.length) {
                    notes.push(`第 ${merged.shrunk.join('、')} 卷的新写法比原来短了四成以上，可能丢了内容，请对照下方对比核对`);
                    outlineWarn = true;
                }
                // 模型没写〔第N卷〕分隔行、按卷标题认出来的段，或者「本卷完成」说明写得太长：内容没丢，但要人看一眼
                if (merged.warnings?.length) {
                    notes.push(...merged.warnings);
                    outlineWarn = true;
                }
                outlineNote = `${notes.join('；')}。勾选后才写入。`;
            } else {
                fill(outline, written.outline, oldOutline);
                const lost = written.outline ? lostVolumes(oldOutline, written.outline) : [];
                if (lost.length) {
                    outlineNote = `新总纲里没有了第 ${lost.join('、')} 卷（旧总纲里有），整份写回会把这几卷的计划弄丢。请把它们补回下面的文本框再勾选，或者不写入总纲。`;
                    outlineWarn = true;
                }
            }
            if (outlineNote) {
                outline.note.textContent = outlineNote;
                if (outlineWarn) outline.note.dataset.tone = 'warn';
            }
            // 没看到结束标记 = 可能被截断。截断只伤最后一段，把它取消勾选：
            // 最后一段通常是总纲修订，残缺的总纲写回去，后面每一卷排纲都跟着缺
            if (!end.complete) {
                const marks = { '【卷回顾】': [review, '卷回顾'], '【前情提要】': [recap, '前情提要'], '【新增设定】': [settingsPart, '新增设定'], '【总纲修订】': [outline, '总纲修订'] };
                const last = marks[lastSection(end.text, Object.keys(marks))];
                if (last && last[0].field.value) {
                    last[0].toggle.checked = false;
                    last[0].note.textContent = '回复末尾没有结束标记【完】，这一段可能被截断了，已取消勾选。核对完整后再勾上。';
                    last[0].note.dataset.tone = 'warn';
                }
                problems.push(`回复末尾没有结束标记【完】，可能被最大长度截断${last ? `，最后一段「${last[1]}」已取消勾选` : ''}；不全就点开上面「模型」一行下的「预设条目与回复长度」，调大「收卷整理」的最大长度后重新生成`);
            }
            if (!outlineEntry) {
                outline.toggle.checked = false;
                outline.toggle.disabled = true;
                outline.note.textContent = '世界书里没有全书总纲条目，修订结果仅供参考。';
            }
            closeOk = ready = Boolean(written.review || written.recap || written.settings || written.outline);
            if (!ready) problems.push('整理结果里没有找到【卷回顾】【前情提要】【总纲修订】标记，请重新生成');
        } else {
            problems.push(`整理生成失败：${made.close.error}`);
        }
        if (oldThreads.length) {
            // 模型失败也照样按章节卡记最后推进：这一步不靠模型，进度文字留着旧的
            let base = oldThreads;
            let modelNote = '';
            let modelFailed = false;
            if (made.threads?.error === undefined) {
                try {
                    const [updates, added] = jsonList(made.threads?.text, 'threads', 'added');
                    const updated = mergeThreads(oldThreads, updates, { allowNew: false });
                    const grown = mergeThreads(updated.threads, added);
                    base = grown.threads;
                    modelNote = [
                        updated.changed.length ? `更新了 ${updated.changed.join('、')}` : '模型没有更新任何一条的进度',
                        grown.added.length ? `新增 ${grown.added.join('、')}` : '',
                        updated.ignored.length ? `模型写了表里没有的线名 ${updated.ignored.join('、')}，没有采用` : '',
                    ].filter(Boolean).join('；');
                } catch (error) {
                    modelNote = error.message;
                    modelFailed = true;
                }
            } else {
                modelNote = `故事线进度生成失败：${made.threads.error}；进度文字保留原样`;
                modelFailed = true;
            }
            const advanced = advanceFromCards(base, number, volume.cards, volume.archivedThrough);
            fill(threadsPart, formatThreads(advanced.threads), formatThreads(oldThreads));
            threadsPart.note.textContent = `${modelNote}。${advanced.advanced.length
                ? `按章节卡记了 ${advanced.advanced.join('、')} 的最后推进。`
                : '本卷章节卡上没有写线索，最后推进没有变化。'}`;
            if (modelFailed) threadsPart.note.dataset.tone = 'warn';
            if (threadsPart.field.value) ready = true;
        }
        if (made.retire.error === undefined) {
            try {
                const { items, ignored } = parseRetire(made.retire.text, candidates);
                renderRetire(items, ignored, importedUids(book));
                if (items.length) ready = true;
            } catch (error) {
                retireStatus.textContent = error.message;
            }
        } else {
            retireStatus.textContent = `退役名单生成失败：${made.retire.error}`;
        }
        return { problems, closeOk };
    }

    const keeper = createKeeper({
        getContext, kind: 'closing', busy: () => busy,
        collect: () => generated && {
            ...generated,
            summaries: summaryField.value,
            // 没改过的只记勾选，不把整段（总纲几万字）再存一份
            edits: Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, {
                checked: part.toggle.checked, ...(part.field.value !== part.filled ? { text: part.field.value } : {}),
            }])),
            retireEdits: Object.fromEntries(retireRows.map(row => [row.item.title, { checked: row.box.checked, action: row.action.value, content: row.field.value }])),
        },
    });

    /** 恢复上次关掉前的结果：按现在的世界书重新解析，生成之后没改过的几项再套上作者手改的内容 */
    async function restore(saved) {
        const book = await readBook(getContext(), target.name);
        const { edits = {}, retireEdits = {}, book: _book, at: _at, ...made } = saved;
        volumeInput.value = made.number;
        const { problems } = render(made, book, Object.values(book.entries).filter(isLoreEntry));
        generated = made;
        const keys = contentKeys(book, made.number);
        const moved = [];
        for (const [name, part] of Object.entries(parts)) {
            if (name === 'threads' && (!made.threads || !readThreads(book).length)) continue;
            if (keys[name] !== made.keys?.[name]) {
                // 旧内容变了：手改是在旧底子上改的，套回去会把后来的修改盖掉
                if (part.field.value) moved.push(part.title);
                continue;
            }
            const edit = edits[name];
            if (!edit) continue;
            if (typeof edit.text === 'string') {
                part.field.value = edit.text;
                if (!part.diff.hidden) renderDiff(part.diff, part.diffBefore, part.field.value);
            }
            part.toggle.checked = edit.checked && !part.toggle.disabled;
        }
        const changedEntries = [];
        for (const row of retireRows) {
            const edit = retireEdits[row.item.title];
            if (made.retireKeys?.[row.item.title] !== sourceKey(row.item.before)) {
                row.box.checked = false;
                changedEntries.push(row.item.title);
                continue;
            }
            if (!edit) continue;
            row.box.checked = Boolean(edit.checked);
            row.action.value = edit.action;
            row.field.value = String(edit.content ?? '');
            row.action.dispatchEvent(new Event('change'));
        }
        const notes = [`已恢复上次关闭前的结果（${savedTime(saved)}），没有重新请求`, ...problems];
        if (made.basis === basisKey()) summaryField.value = made.summaries;
        else notes.push('生成之后本卷的定稿或章节摘要又变了，这份结果没算进去，建议重新生成');
        if (moved.length) notes.push(`${moved.join('、')}在生成之后被改过，已按现在的内容重新合并，重新核对`);
        if (changedEntries.length) notes.push(`退役条目 ${changedEntries.join('、')} 在生成之后被改过，已取消勾选`);
        genStatus.textContent = `${notes.join('；')}。`;
        genStatus.dataset.tone = notes.length > 1 ? 'warn' : '';
    }

    async function generate() {
        const number = Number.parseInt(volumeInput.value, 10);
        if (!Number.isInteger(number) || number < 1) {
            genStatus.textContent = '请填写卷号。';
            volumeInput.focus();
            return '';
        }
        busy = true;
        ready = false;
        refresh();
        const live = getContext();
        genStatus.textContent = `正在生成：整理用${routeLabel(live, 'closeVolume')}，退役名单用${routeLabel(live, 'retire')}…`;
        raw.clear();
        try {
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            const state = findState(book)?.content ?? '';
            before = oldContents(book, number);
            // 总纲能按卷切开：模型只写要改的卷，插件合并；切不开才让它整份输出（写回前查有没有丢卷）
            const oldOutline = stripOutlinePrefix(before.outline);
            const patchOutline = Boolean(splitOutline(oldOutline));
            const retireRequest = buildRetireRequest(book, live.chat, state, summaryField.value, message => messageText(live, message));
            const oldThreads = readThreads(book);
            const cardThreads = volume.cards.filter(card => card.number <= volume.archivedThrough && card.thread)
                .map(card => `第${card.number}章${card.title ? ` ${card.title}` : ''}：${card.thread}`);
            const [closeResult, retireResult, threadsResult] = await Promise.allSettled([
                runTask(live, 'closeVolume', {
                    system: closeInstructions(reviewLimit, recapLimit, { patchOutline }),
                    user: JSON.stringify({
                        卷号: `第${number}卷`,
                        本卷目标: volume.goal,
                        本卷各章摘要: summaryField.value,
                        旧的前情提要: before.recap,
                        当前剧情状态: state,
                        核心设定: before.core || '（没有）',
                        全书总纲: patchOutline ? segmentedOutline(oldOutline) : oldOutline,
                    }),
                    format: `依次写「【卷回顾】」「【前情提要】」「【新增设定】」「【总纲修订】」四个标记，每个标记下面写对应内容。${END_RULE}`,
                    markers: CLOSE_MARKS,
                    onRaw: raw.capture('卷回顾、前情提要、总纲修订'),
                }),
                retireRequest.candidates.length
                    ? runTask(live, 'retire', { system: RETIRE_INSTRUCTIONS, user: retireRequest.user, json: true, format: '只输出一个 JSON 对象：{"retire":[…]}，不要任何其他文字。', onRaw: raw.capture('退役名单') })
                    : Promise.resolve('{"retire":[]}'),
                // 还没有故事线表的书不发：表要先在「故事线」弹窗里整理，收卷不替作者凭空建一份
                oldThreads.length
                    ? runTask(live, 'threads', {
                        system: CLOSE_THREADS_INSTRUCTIONS,
                        user: JSON.stringify({
                            卷号: `第${number}卷`,
                            故事线表: formatThreads(oldThreads),
                            本卷安排: volume.arrange || '（没有）',
                            本卷各章摘要: summaryField.value,
                            本卷章节卡上的线索: cardThreads.length ? cardThreads : '（章节卡上没有写线索）',
                        }),
                        json: true,
                        format: '只输出一个 JSON 对象：{"threads":[…],"added":[…]}，不要任何其他文字。',
                        onRaw: raw.capture('故事线'),
                    })
                    : Promise.resolve(null),
            ]);
            assertSameChat(target, getContext());

            const outcome = result => (result.status === 'fulfilled' ? { text: result.value } : { error: String(result.reason?.message ?? result.reason) });
            const made = {
                number,
                summaries: summaryField.value,
                basis: basisKey(),
                keys: contentKeys(book, number),
                close: outcome(closeResult),
                retire: outcome(retireResult),
                threads: oldThreads.length ? outcome(threadsResult) : null,
            };
            const { problems, closeOk } = render(made, book, retireRequest.candidates);
            // 退役条目的原文指纹：恢复时条目后来改过的要提醒，缩写是照旧原文写的
            made.retireKeys = Object.fromEntries(retireRows.map(row => [row.item.title, sourceKey(row.item.before)]));
            // 三个请求一个都没回来：没有东西可留，存了的话重开会说「已恢复」却什么都没有
            const got = closeOk || (retireRequest.candidates.length && made.retire.error === undefined) || (made.threads && made.threads.error === undefined);
            // 这次的整理没成功、之前存着一份成功的：留着之前那份，关掉重开还能用
            generated = ready && got && (closeOk || !keeper.read()) ? made : null;
            genStatus.dataset.tone = '';
            genStatus.textContent = problems.length ? raw.hint(problems.join('；')) : '已生成，逐项核对后写回。';
            await keeper.save();
            return generated ? '' : problems.join('；');
        } catch (error) {
            const message = error.message || '生成失败，请重试。';
            genStatus.textContent = raw.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }
    generateButton.addEventListener('click', () => void keeper.run(generate));

    saveButton.addEventListener('click', async () => {
        if (!ready || busy) return;
        const number = Number.parseInt(volumeInput.value, 10);
        busy = saving = true;
        refresh();
        status.textContent = '正在写回世界书…';
        try {
            const live = getContext();
            assertSameChat(target, live);
            const current = await readBook(live, target.name);
            const plan = {
                volume: number,
                review: review.toggle.checked ? review.field.value.trim() : '',
                reviewBefore: before.review,
                recap: recap.toggle.checked ? recap.field.value.trim() : '',
                recapBefore: before.recap,
                settings: settingsPart.toggle.checked ? settingsPart.field.value.trim() : null,
                coreBefore: before.core,
                outline: outline.toggle.checked ? outline.field.value.trim() : '',
                outlineBefore: before.outline,
                retire: retireRows.filter(row => row.box.checked).map(row => ({
                    ...row.item,
                    action: row.action.value,
                    content: row.field.value.trim(),
                })).filter(item => item.action === 'disable' || item.content),
            };
            const { applied, skipped } = applyClose(current, plan, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            if (threadsBefore !== null && threadsPart.toggle.checked && threadsPart.field.value.trim()) {
                // 和其他几项一样：生成之后被手动改过就不覆盖
                if ((findThreadsEntry(current)?.content ?? null) !== threadsBefore) {
                    skipped.push('故事线（生成之后被改过）');
                } else {
                    const threads = parseThreads(threadsPart.field.value);
                    if (threads.length) {
                        applyThreads(current, threads, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
                        applied.push('故事线');
                    }
                }
            }
            if (!applied.length) throw new Error(skipped.length ? `没有写入任何内容：${skipped.join('、')}` : '没有勾选要写入的内容。');
            assertSameChat(target, getContext());
            await worldRequest(live, 'edit', { name: target.name, data: current });
            worldInfoCache.set(target.name, current);
            try {
                live.reloadWorldInfoEditor(target.name);
                await live.eventSource.emit(live.eventTypes.WORLDINFO_UPDATED, target.name, current);
            } catch (error) {
                console.warn('[novel-writing-workflow] 世界书已保存，界面刷新失败。', error);
            }
            // 写回了就清掉存着的结果，跟着下面写卷数据那次保存一起落盘
            keeper.drop();
            const closedVolume = { ...readVolume(getContext()), volume: number, closed: true };
            await writeVolume(getContext(), closedVolume);
            // 卷末快照：以后要重写下一卷，就从这里出发；要「保留结局」重写这一卷，它就是目标结局。
            // 重写中的卷不存：它绑的是工作副本，合并回主书时才存正式的卷末快照。
            let snapshotNote = '';
            if (!closedVolume.rewrite || closedVolume.rewrite.merged) {
                try {
                    const name = await saveSnapshot(live, target.name, volumeEndLabel(number), {
                        kind: 'volumeEnd', volume: number, startedThrough: closedVolume.startedThrough, lastChapter: closedVolume.archivedThrough,
                        ending: endingOf(latestChapterReply(live)?.text ?? ''), epoch: closedVolume.epoch,
                    }, current);
                    snapshotNote = `；已存快照「${name}」`;
                } catch (error) {
                    snapshotNote = `；卷末快照没存上（${error.message}），以后重写这一卷时需要用 AI 倒推`;
                }
            }
            const nextStep = closedVolume.rewrite && !closedVolume.rewrite.merged ? '下一步「合并重写」' : '可以开下一卷了';
            notice(`收卷完成：${applied.join('、')}${skipped.length ? `；跳过：${skipped.join('、')}` : ''}${snapshotNote}。${nextStep}。`, skipped.length ? 'warning' : 'success');
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '写入失败，内容仍在上方。';
        } finally {
            busy = saving = false;
            refresh();
        }
    });

    refresh();
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { genStatus.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}
