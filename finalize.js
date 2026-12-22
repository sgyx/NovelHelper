// 定稿弹窗：一次定稿同时做四件事，全部先预览再写入。
// 1. 剧情状态 + 本章摘要（archive 任务）
// 2. 人物与设定条目的改写和新建（lore 任务，和 1 并行发出）
// 3. 写回前把旧剧情状态存一份快照，可回滚
// 4. 写回后隐藏更早的章节，只留最近几章
import { createWorldInfoEntry, setWIOriginalDataValue, worldInfoCache, markMessagesHidden } from './st-api.js';
import {
    STATE_TITLE, archiveInstructions, assertSameChat, findState, formatState, readBook, splitArchive, updateState, worldRequest,
} from './world-state.js';
import {
    LORE_INSTRUCTIONS, applyLoreChanges, buildLoreRequest, constantChars, diffSentences, parseLoreResponse,
} from './lore.js';
import { runTask, findProfile } from './llm.js';
import { getLimit, getRoute, lengthCalibrationOn } from './settings.js';
import { STATE_HISTORY, VOLUME_KEY, batchSummaries, chapterNumberIn, isDiscarded, leadingChapter, readVolume, withLengthSamples, writeVolume } from './volume.js';
import { messageText, textReader } from './textfilter.js';
import { cardWords, countChars, lengthCheck } from './wordcount.js';
import { journalRecord } from './history.js';
import { EVIDENCE_LABELS, checkEvidence, normalizeForMatch, parseChangeBasis, quoteFound } from './evidence.js';
import { END_RULE, takeEnd } from './endmark.js';
import { buildRoutePicker } from './route-picker.js';
import { DRAFT_KEY, draftUsable, readDraft, saveDraft } from './finalize-draft.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const charCount = text => [...String(text ?? '')].length;

const FORMAT_HINT = '模型没有按格式输出剧情状态（缺少【剧情状态】【本章摘要】标记），看起来是在续写正文。'
    + '常见原因是预设里的写作类条目（文风、输出正文、思维链）压过了任务：点开弹窗里「模型」一行下的「预设条目与回复长度」，把两项的预设条目改成「只带勾选的」、只留破限，再重试。'
    + '可展开上方「查看模型原始输出」确认';

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

function stateLabel(content) {
    // 首行形如「当前剧情状态｜截至第二卷第7章」，只留章号部分，调用处自己加「截至」。
    return String(content ?? '').split('\n', 1)[0].replace(new RegExp(`^${STATE_TITLE}(?:｜(?:截至)?)?`), '').trim() || '（无章号）';
}

/**
 * 要隐藏的消息范围 [0, end]。保留从第 keepFrom 章那条回复（连同它前面的写本章指令）开始的所有消息。
 * 找不到第 keepFrom 章的回复（比如正文是外部贴进来的）就不隐藏，宁可不省也不能藏错。
 */
export function hideEndFor(chat, keepFrom, textOf = message => message.mes) {
    if (keepFrom <= 1) return -1;
    // 作废的旧章（不建分支回退留下的）不算：回退后重算隐藏时它们会被短暂取消隐藏，不能拿它们当保留起点
    let index = chat.findIndex(message => !message.is_user && !message.is_system && !isDiscarded(message) && (leadingChapter(textOf(message)) ?? 0) >= keepFrom);
    if (index <= 0) return -1;
    while (index > 0 && chat[index - 1].is_user) index--;
    return index - 1;
}

/**
 * 回退到第 n 章时聊天从哪里切开：返回第 n 章（第一版）的那条指令之前一条消息的下标，找不到返回 -1。
 * 不能复用 hideEndFor：酒馆隐藏消息就是把它标成 is_system，hideEndFor 会跳过；
 * 定稿后只留最近几章可见，回退到已经隐藏的章（定稿 10 章、留 2 章、回退到第 3 章）时它会找到第 9 章，
 * 分支里就留下了旧的第 3～8 章，rehide 先全部取消隐藏还会把它们重新发给模型。
 * 这里只跳过作废的旧章和用户消息；同一章被隐藏的旧版本也算，切在最早那一版之前。
 */
export function rollbackCut(chat, n, textOf = message => message.mes) {
    let index = chat.findIndex(message => !message.is_user && !isDiscarded(message) && (leadingChapter(textOf(message)) ?? 0) >= n);
    if (index <= 0) return -1;
    while (index > 0 && chat[index - 1].is_user) index--;
    return index - 1;
}

/**
 * 同一章的旧版本（按审稿意见改过、或重写过的初稿）：返回要隐藏的 [起, 止]，没有返回 null。
 * 从第一版到最后一版之前的消息全藏掉（中间的修改指令和审稿意见也在里面），最后一版留着。
 * 开头那条「写本章」指令在第一版之前，不受影响。
 */
export function draftRangeFor(chat, chapter, textOf = message => message.mes) {
    const found = [];
    chat.forEach((message, index) => {
        if (message.is_user || message.is_system || isDiscarded(message)) return;
        const text = String(textOf(message) ?? '');
        if (leadingChapter(text) === chapter) found.push({ index, length: text.length });
    });
    // 再加一道保险：比最长那版短一半以上的不算版本（多半是聊这一章的回复、只回了标题的半截），
    // 不然它排在最后时会被当成「最后一版」留下，真正的正文反而被藏掉
    const longest = Math.max(0, ...found.map(item => item.length));
    const drafts = found.filter(item => item.length >= longest / 2).map(item => item.index);
    return drafts.length >= 2 ? [drafts[0], drafts.at(-1) - 1] : null;
}

async function saveBook(context, name, data) {
    await worldRequest(context, 'edit', { name, data });
    worldInfoCache.set(name, data);
    try {
        context.reloadWorldInfoEditor(name);
        await context.eventSource.emit(context.eventTypes.WORLDINFO_UPDATED, name, data);
    } catch (error) {
        console.warn('[novel-writing-workflow] 世界书已保存，界面刷新失败。', error);
    }
}

/** 依据列表：找到的打勾，找不到的标红，作者一眼能看出哪句是模型编的。 */
function renderQuotes(target, items) {
    for (const item of items) {
        const line = el('div', 'novel-workflow-quote');
        line.dataset.found = item.found ? 'yes' : 'no';
        line.append(el('span', 'novel-workflow-quote-mark', item.found ? '✓' : '✗'));
        if (item.change) line.append(el('span', '', `${item.change}｜`));
        line.append(el('span', '', `「${item.text}」`));
        if (!item.found) line.append(el('span', 'novel-workflow-hint', '正文里找不到'));
        target.append(line);
    }
}

function renderDiff(target, before, after) {
    target.replaceChildren();
    for (const part of diffSentences(before, after)) {
        target.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
    }
}

/**
 * 剧情状态 + 本章摘要的请求。定稿弹窗和自动写作共用，提示词只在这里一份。
 */
export function requestState(context, { chapterName, manuscript, oldState, batch = null, signal = null, onProgress = null, onResend = null }) {
    return runTask(context, 'archive', {
        system: batch ? `${archiveInstructions(getLimit(context, 'stateLimit'))}\n${batchNote(batch)}` : archiveInstructions(getLimit(context, 'stateLimit')),
        user: JSON.stringify({ 定稿章节: batch ? `第${batch.from}～${batch.to}章` : chapterName, 旧状态: oldState, 定稿正文: manuscript }),
        format: `先写一行「【剧情状态】」，下面是简短条目；再写一行「【本章摘要】」，下面是 100 字左右的摘要；最后写一行「【变化依据】」，下面每行「变化｜定稿正文原句」。${END_RULE}`,
        markers: ['【剧情状态】', '【本章摘要】'],
        signal, onProgress, onResend,
    });
}

/**
 * 一次定稿多章（设置里的定稿频率）时补在剧情状态任务后面的说明：状态写到最后一章为止，摘要按章分开写。
 * 摘要要分章：收卷写卷回顾按章取摘要，合成一段的话其余几章都会被当成「没有摘要」。
 */
export function batchNote({ from, to }) {
    return `这次一起定稿第${from}～${to}章，定稿正文是这几章按顺序接在一起的。剧情状态写到第${to}章结束时为止；【本章摘要】按章分别写，每章一行，格式是「第N章：摘要」，每章 100 字左右；【变化依据】照常写，原句从任意一章里照抄。`;
}

/** 人物与设定条目的请求。user 由 buildLoreRequest 生成（只带本章提到的条目）。 */
export function requestLore(context, user, { signal = null, onProgress = null, onResend = null } = {}) {
    return runTask(context, 'lore', { system: LORE_INSTRUCTIONS, user, json: true, signal, onProgress, onResend, format: '只输出一个 JSON 对象：{"updates":[…],"created":[…]}，每项带 evidence（定稿正文原句数组），不要任何其他文字。' });
}

/**
 * 拆剧情状态任务的回复（也用于正文结尾的【定稿资料】，格式一样）。
 * 没有任何标记 = 模型没执行整理任务（直接续写正文那种），抛错而不是当剧情状态。
 * complete = false 表示没看到结束标记【完】，多半被最大长度截断。
 */
export function parseStateReply(raw, chapterName) {
    const end = takeEnd(raw);
    const parts = splitArchive(end.text);
    if (!parts.marked) throw new Error(FORMAT_HINT);
    return { state: formatState(chapterName, parts.state), summary: parts.summary, basis: parts.basis, complete: end.complete };
}

/**
 * 把一次定稿写回：剧情状态 + 勾选的条目进世界书，本卷进度 / 摘要 / 撤销记录进对话元数据，再按设置隐藏旧章节，最后清掉草稿。
 * 定稿弹窗的「写回世界书」和自动写作走的是同一个函数：两边各写一份的话，撤销记录、隐藏范围迟早会对不上，
 * 卷内回退就会退错。返回给用户看的报告（字符串数组）和跳过的条目。
 */
export async function writeFinalize(getContext, { target, original, oldState, chapterName, content, summary, picked, hide, keepChapters, batchFrom = null }) {
    const context = getContext();
    assertSameChat(target, context);
    const current = await readBook(context, target.name);
    const live = getContext();
    assertSameChat(target, live);
    // 剧情状态被别处改过会在这里抛错，整次写回作废，不会出现「条目写了、状态没写」的半截状态。
    updateState(current, original, content, createWorldInfoEntry, setWIOriginalDataValue);
    const lore = applyLoreChanges(current, picked, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });

    // 本卷数据（进度 / 摘要 / 撤销记录）在写世界书之前就算好：世界书一旦写成功，后面就不能再有会抛错的步骤，
    // 否则界面报「失败」、世界书却已经改了，作者再点一次会把同一章的变化叠加两遍，回退也找不到撤销记录。
    const number = chapterNumberIn(chapterName);
    const volume = readVolume(live);
    // 一次定稿多章：摘要按章拆开存；撤销记录照常记在最后一章上，archivedBefore 就是这一批之前的进度，
    // 回退到这一批中间某章时按它退到这一批的起点（见 rollback.js）
    const batch = batchFrom !== null && number !== null && batchFrom < number ? { from: batchFrom, to: number } : null;
    const summaries = batch ? batchSummaries(summary, batch.from, batch.to) : number !== null && summary.trim() ? { [number]: summary.trim() } : {};
    // 撤销记录：卷内「回退到第 N 章」靠它把条目和剧情状态精确退回去。认不出章号的定稿不记（回退按章号切）。
    const record = number === null ? null : journalRecord({
        chapter: number,
        archivedBefore: volume.archivedThrough,
        stateBefore: original ? oldState : null,
        stateAfter: content,
        lore: lore.records,
    });
    const advanced = {
        ...volume,
        archivedThrough: number !== null && number > volume.archivedThrough ? number : volume.archivedThrough,
        writtenThrough: Math.max(volume.writtenThrough ?? 0, number ?? 0),
        summaries: { ...volume.summaries, ...summaries },
        stateHistory: oldState ? [...volume.stateHistory, { content: oldState, at: new Date().toISOString() }].slice(-STATE_HISTORY) : volume.stateHistory,
        journal: record ? [...volume.journal, record] : volume.journal,
    };
    // 字数校准：定稿的这一章（一批）记下初稿字数，下一章写作时的折扣按它调。纯计算、不会抛错，放在写世界书之前也安全
    const next = number === null ? advanced : withLengthSamples(advanced, live.chat, batch ? batch.from : number, number, textReader(live), lengthCalibrationOn(live));

    await saveBook(context, target.name, current);

    // ---- 以下世界书已经写好，每一步失败都只记进报告，不再往外抛 ----
    const report = [`已写回剧情状态${lore.applied.length ? `和 ${lore.applied.length} 个条目` : ''}`];
    if (lore.skipped.length) report.push(`跳过：${lore.skipped.join('、')}`);
    if (batch && Object.keys(summaries).length === 1 && summaries[batch.to] !== undefined) {
        report.push(`摘要没能按章拆开，整段记在第 ${batch.to} 章上（收卷时第 ${batch.from}～${batch.to - 1} 章会显示没有摘要）`);
    }
    let volumeSaved = false;
    // 写世界书要走网络，这段时间切了对话的话，updateChatMetadata 会写进别的对话：只能不写，告诉作者
    const after = getContext();
    if (!sameChat(target, after)) {
        report.push(`对话已切换，本卷进度没记上（世界书里已是第 ${number ?? '?'} 章定稿后的状态）。回到这个对话后，在「本卷大纲」里把「已定稿至」改成第 ${next.archivedThrough} 章`);
        return { report, skipped: lore.skipped, applied: lore.applied, volumeSaved, warning: true };
    }
    // 草稿清掉、本卷数据、隐藏旧版本和旧章，全部先在内存里改好，最后只保存一次整个对话。
    // 以前进度一次、每段隐藏各一次，一章定稿要把整个卷对话（几 MB）上传两三次，一次定稿几章时更多。
    // 下面到保存之前都是同步代码，对话不会在中间被切走（隐藏作用于当前对话，上面刚核对过）
    after.updateChatMetadata({ [DRAFT_KEY]: null, [VOLUME_KEY]: next });
    const hideNotes = [];
    // 只在大纲已保存时隐藏：否则排纲那条回复也会被藏掉，而它此时还没有被注入。
    if (hide && number !== null) {
        try {
            // 每章找旧版本、找要藏到哪都要扫整个对话：正文只清理一次
            const textOf = textReader(after);
            const ranges = [];
            // 隐藏只是给消息打标记、不删，下标不变，几章挨个处理不会互相错位
            for (let chapter = batch ? batch.from : number; chapter <= number; chapter++) {
                const drafts = draftRangeFor(after.chat, chapter, textOf);
                if (drafts) ranges.push({ range: drafts, note: `已隐藏第 ${chapter} 章的旧版本` });
            }
            if (!next.cards.length) {
                report.push('本卷大纲未保存，暂不隐藏旧章节');
            } else {
                const end = hideEndFor(after.chat, number - keepChapters + 1, textOf);
                if (end >= 0) ranges.push({ range: [0, end], note: `已隐藏第 ${number - keepChapters} 章及之前的消息` });
            }
            markMessagesHidden(after, ranges.map(item => item.range));
            hideNotes.push(...ranges.map(item => item.note));
        } catch (error) {
            report.push(`隐藏旧章节失败：${error.message}`);
        }
    }
    try {
        await after.saveChat();
        volumeSaved = true;
        report.push(...hideNotes);
    } catch (error) {
        // 内存里已经改好，下一次保存对话时会一起写下去；这次先按没存上告诉作者
        report.push(`本卷进度未保存：${error.message}。回到「本卷大纲」里把「已定稿至」改成第 ${next.archivedThrough} 章`);
    }
    return { report, skipped: lore.skipped, applied: lore.applied, volumeSaved, warning: !volumeSaved || report.some(line => line.startsWith('隐藏旧章节失败')) };
}

function sameChat(target, context) {
    try {
        assertSameChat(target, context);
        return true;
    } catch {
        return false;
    }
}

/** batch：{ from, to } 时一次定稿多章（设置里的定稿频率），initialText 是这几章接在一起的正文 */
export async function showFinalizeDialog({ getContext, notice, target, original, openedBook = null, initialText, initialTail = null, stateInReply = false, defaultChapter, batch = null }) {
    // 打开弹窗时调用方刚读过的书（original 就取自它）：打开时自动接上草稿或【定稿资料】要算常驻字数，第一次直接用它，
    // 之后作者再点按钮就照旧现读
    let pendingBook = openedBook;
    const bookForConstant = async () => {
        const book = pendingBook ?? await readBook(getContext(), target.name);
        pendingBook = null;
        return book;
    };
    const oldState = original?.content ?? '';
    const targetDescription = `${target.name} / ${STATE_TITLE}`;
    const stateLimit = getLimit(getContext(), 'stateLimit');
    const constantLimit = getLimit(getContext(), 'constantLimit');
    const keepChapters = getLimit(getContext(), 'keepChapters');

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>定稿归档</h3>
        <p data-target></p>
        <label>定稿章节<input data-chapter class="text_pole" placeholder="例如 第二卷第 7 章"></label>
        <label>定稿正文 <span class="novel-workflow-hint">可粘贴外部定稿或合并分段</span> <span data-length class="novel-workflow-hint"></span>
            <textarea data-source class="text_pole" rows="5"></textarea>
        </label>
        <details><summary>查看旧状态与历史版本</summary>
            <pre data-old></pre>
            <div data-history class="novel-workflow-history"></div>
        </details>
        <div class="novel-workflow-actions">
            <button data-generate type="button" class="menu_button">生成更新</button>
            <span data-gen-status role="status" aria-live="polite"></span>
            <button data-restore type="button" class="menu_button" hidden>恢复上次的结果</button>
        </div>
        <details data-raw hidden><summary>查看模型原始输出（排查用）</summary><pre class="novel-workflow-diff" data-raw-text></pre></details>
        <div class="novel-workflow-section">
            <h4>剧情状态 <span data-state-count class="novel-workflow-hint"></span>
                <button data-redo="state" type="button" class="menu_button novel-workflow-redo" hidden></button></h4>
            <textarea data-preview class="text_pole" rows="7" placeholder="生成后可直接修改"></textarea>
            <label>本章摘要 <span class="novel-workflow-hint">存进本卷，收卷写回顾时用</span>
                <textarea data-summary class="text_pole" rows="2"></textarea>
            </label>
            <details data-basis-box hidden><summary>变化依据 <span data-basis-count class="novel-workflow-hint"></span></summary>
                <p class="novel-workflow-hint">模型列出的「本章让剧情状态变了什么」和对应的正文原句，只用来核对，不写进世界书。找不到原句的，请对照上面的剧情状态看看是不是编的。</p>
                <div data-basis class="novel-workflow-evidence"></div>
            </details>
        </div>
        <div class="novel-workflow-section">
            <h4>人物与设定条目 <span data-lore-status class="novel-workflow-hint"></span>
                <button data-redo="lore" type="button" class="menu_button novel-workflow-redo" hidden></button></h4>
            <div data-lore></div>
        </div>
        <label class="novel-workflow-history-row"><input data-hide type="checkbox" checked>
            <span data-hide-label></span></label>
        <div class="novel-workflow-actions">
            <button data-save type="button" class="menu_button" disabled>写回世界书</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const chapter = $('[data-chapter]');
    const source = $('[data-source]');
    const preview = $('[data-preview]');
    const summary = $('[data-summary]');
    const loreBox = $('[data-lore]');
    const loreStatus = $('[data-lore-status]');
    const stateCount = $('[data-state-count]');
    const generateButton = $('[data-generate]');
    const saveButton = $('[data-save]');
    const hideBox = $('[data-hide]');
    const genStatus = $('[data-gen-status]');
    const status = $('[data-status]');
    // 在弹窗里直接换剧情状态 / 条目两个任务的模型，不用去顶部 API 连接切
    const picker = buildRoutePicker(getContext, ['archive', 'lore'], { busy: () => busy });
    generateButton.parentElement.before(picker.root);
    const basisBox = $('[data-basis-box]');
    const basisList = $('[data-basis]');
    const basisCount = $('[data-basis-count]');

    $('[data-target]').textContent = `${original ? `更新 ${targetDescription}` : `首次写入时创建 ${targetDescription}（常驻）`}${batch ? `。这次一起定稿第 ${batch.from}～${batch.to} 章` : ''}`;
    if (batch) {
        // 摘要按章分开：收卷写卷回顾按章取
        summary.rows = Math.min(8, batch.to - batch.from + 2);
        summary.parentElement.firstChild.textContent = '各章摘要 ';
        summary.previousElementSibling.textContent = '每章一行「第N章：…」，存进本卷，收卷写回顾时用';
    }
    $('[data-old]').textContent = oldState || '暂无旧状态。';
    $('[data-hide-label]').textContent = `写回后隐藏本章的旧版本和更早的章节，只留最近 ${keepChapters} 章发给 AI（可在面板底部「设置」里改）`;
    // 定稿前最后看一眼字数：超太多就先回去压缩，定稿以后再改正文，剧情状态和摘要就得跟着重来。
    const lengthNote = $('[data-length]');
    function refreshLength() {
        const count = countChars(source.value);
        if (!count) {
            lengthNote.textContent = '';
            return;
        }
        if (batch) {
            lengthNote.textContent = `· 第 ${batch.from}～${batch.to} 章共约 ${count} 字`;
            delete lengthNote.dataset.tone;
            return;
        }
        const card = readVolume(getContext()).cards.find(item => item.number === leadingChapter(source.value));
        const words = cardWords(card);
        const check = lengthCheck(count, words);
        lengthNote.textContent = words ? `· 约 ${count} 字，目标 ${words}（${check.note}）` : `· 约 ${count} 字`;
        lengthNote.dataset.tone = check.tone;
    }
    source.addEventListener('input', refreshLength);
    source.value = initialText;
    refreshLength();
    chapter.value = defaultChapter;
    genStatus.textContent = batch ? `已填入第 ${batch.from}～${batch.to} 章的正文（每章取最后一版），请确认它们是定稿。`
        : initialText ? '已填入最近一章 AI 回复，请确认它是定稿。' : '粘贴本章定稿后生成更新。';
    loreStatus.textContent = '生成后在这里逐条确认。';

    let busy = false;
    let saving = false;
    let stateReady = false;
    let baseConstant = 0;
    // 两部分的结果必须出自同一份定稿：generatedFor 记下最近一次整体生成用的章号和正文，
    // 改了章号或正文就整份作废（invalidate），所以单独重试一部分时直接拿它，不会和另一部分对不上。
    let generatedFor = null;
    /** 每部分最近一次的结果：null 没跑过，'ok' / 'failed'。决定标题旁有没有「只重试这部分」。 */
    const outcome = { state: null, lore: null };
    const rawOutput = { state: '', lore: '' };
    let candidateCount = 0;
    // 存草稿用：最近一次解析成功的剧情状态原始输出、条目解析结果。只在成功时更新，失败时草稿里留的还是上一次能用的。
    let goodStateRaw = '';
    let loreResult = null;
    // 剧情状态是从正文结尾的【定稿资料】里取的：这时「生成更新」只请求人物条目，不再为剧情状态多发一次
    let stateFromTail = false;
    // 写回或恢复历史版本之后弹窗关闭，这时不能再存草稿（剧情状态已经变了，草稿是过期的）
    let finished = false;
    const redoButtons = { state: $('[data-redo="state"]'), lore: $('[data-redo="lore"]') };
    /** @type {{change: object, box: HTMLInputElement, field: HTMLTextAreaElement, keys: HTMLInputElement|null}[]} */
    let loreRows = [];
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => {
            if (saving) return false;
            if (!finished) void persistDraft();
            return true;
        },
    });

    function refreshCounts() {
        const stateChars = charCount(preview.value);
        const total = baseConstant + stateChars;
        stateCount.textContent = stateReady
            ? `${stateChars} / ${stateLimit} 字 · 写回后作品常驻共约 ${total} / ${constantLimit} 字`
            : '';
        stateCount.dataset.tone = stateReady && (stateChars > stateLimit || total > constantLimit) ? 'warn' : '';
    }

    function refreshButtons() {
        generateButton.disabled = busy;
        generateButton.textContent = stateFromTail && outcome.state === 'ok' ? '生成人物条目' : '生成更新';
        chapter.disabled = source.disabled = busy;
        preview.readOnly = summary.readOnly = busy || !stateReady;
        saveButton.disabled = busy || !stateReady || !preview.value.trim();
        for (const row of loreRows) row.box.disabled = row.field.readOnly = busy;
        for (const [part, button] of Object.entries(redoButtons)) {
            button.hidden = !generatedFor || !outcome[part];
            button.disabled = busy;
            button.textContent = outcome[part] === 'failed' ? '只重试这部分' : '只重新生成这部分';
        }
        picker.refresh();
        refreshCounts();
    }

    function clearBasis() {
        basisList.replaceChildren();
        basisCount.textContent = '';
        basisBox.hidden = true;
    }

    /** 返回找不到原句的条数，调用方据此在状态栏提醒。 */
    function renderBasis(text, manuscript) {
        clearBasis();
        const rows = parseChangeBasis(text);
        if (!rows.length) return 0;
        const haystack = normalizeForMatch(manuscript);
        const items = rows.map(row => ({ change: row.change, text: row.quote, found: quoteFound(row.quote, haystack, { normalized: true }) }));
        const missing = items.filter(item => !item.found).length;
        renderQuotes(basisList, items);
        basisCount.textContent = missing ? `${items.length} 处，${missing} 处正文里找不到` : `${items.length} 处，全部核对通过`;
        basisCount.dataset.tone = missing ? 'warn' : '';
        basisBox.hidden = false;
        // 有找不到的就默认展开，免得被折叠起来没人看
        basisBox.open = missing > 0;
        return missing;
    }

    function invalidate() {
        if (stateReady) genStatus.textContent = '章号或定稿正文改过了，请重新生成更新。';
        stateReady = false;
        generatedFor = null;
        // 定稿资料是对着原来那版正文写的，正文改了就不能再用
        stateFromTail = false;
        outcome.state = outcome.lore = null;
        rawOutput.state = rawOutput.lore = '';
        showRaw();
        loreRows = [];
        loreBox.replaceChildren();
        loreStatus.textContent = '生成后在这里逐条确认。';
        loreStatus.dataset.tone = '';
        clearBasis();
        refreshButtons();
    }
    source.addEventListener('input', invalidate);
    chapter.addEventListener('input', invalidate);
    preview.addEventListener('input', refreshButtons);

    function renderLore(changes, ignored, manuscript) {
        loreRows = [];
        loreBox.replaceChildren();
        if (!changes.length) {
            loreStatus.textContent = ignored.length ? `没有可用的改动（忽略了：${ignored.join('、')}）` : '本章没有需要改动的条目。';
            return;
        }
        const checks = changes.map(change => checkEvidence(change.evidence, manuscript));
        const doubtful = checks.filter(check => !check.trusted).length;
        loreStatus.textContent = `${changes.length} 处改动，依据核对通过的默认勾选${doubtful ? `，${doubtful} 处依据对不上正文、默认不勾，请逐条核对` : ''}；取消勾选的不写入。${ignored.length ? `忽略了：${ignored.join('、')}` : ''}`;
        loreStatus.dataset.tone = doubtful ? 'warn' : '';
        changes.forEach((change, index) => {
            const check = checks[index];
            const row = el('div', 'novel-workflow-change');
            const head = el('label', 'novel-workflow-change-head');
            const box = el('input');
            box.type = 'checkbox';
            // 依据对不上正文的改动默认不勾：宁可让作者多点一下，也不能把编出来的事实静默写进条目
            box.checked = check.trusted;
            head.append(box, el('b', '', change.title), el('span', 'novel-workflow-badge', change.type === 'create' ? '新建' : change.recentOnly ? '原书条目·只改近况' : '修改'));
            const evidenceBadge = el('span', 'novel-workflow-badge', EVIDENCE_LABELS[check.status]);
            evidenceBadge.dataset.evidence = check.status;
            head.append(evidenceBadge);
            if (change.reason) head.append(el('span', 'novel-workflow-hint', change.reason));
            row.append(head);
            if (check.items.length) {
                const quotes = el('div', 'novel-workflow-evidence');
                renderQuotes(quotes, check.items);
                row.append(quotes);
            }

            let keys = null;
            if (change.type === 'create') {
                keys = el('input', 'text_pole');
                keys.value = change.keys.join('、');
                keys.title = '触发关键词，用「、」分隔；只用全名和独特的别名';
                const label = el('label', '', '关键词');
                label.append(keys);
                row.append(label);
            }
            const field = el('textarea', 'text_pole');
            field.rows = 3;
            field.value = change.content;
            if (change.type === 'update') {
                const diff = el('pre', 'novel-workflow-diff');
                renderDiff(diff, change.before, change.content);
                field.addEventListener('input', () => renderDiff(diff, change.before, field.value));
                row.append(diff);
            }
            row.append(field);
            loreBox.append(row);
            loreRows.push({ change, box, field, keys });
        });
    }

    // 历史版本：恢复时先把当前内容也存进历史，回滚本身也能再撤回。
    function renderHistory() {
        const history = readVolume(getContext()).stateHistory;
        const box = $('[data-history]');
        box.replaceChildren();
        if (!history.length) {
            box.append(el('span', 'novel-workflow-hint', '本卷还没有历史版本（每次定稿覆盖前会自动存一份，最多留 5 份）。'));
            return;
        }
        box.append(el('span', 'novel-workflow-hint', '定稿覆盖前自动保存的旧版本（只恢复剧情状态，不改人物条目和本卷进度）：'));
        for (const item of [...history].reverse()) {
            const row = el('div', 'novel-workflow-history-row');
            const button = el('button', 'menu_button', '恢复这一版');
            button.type = 'button';
            button.addEventListener('click', () => void restore(item));
            const time = item.at ? new Date(item.at).toLocaleString() : '';
            row.append(el('span', '', `截至${stateLabel(item.content)}`), el('span', 'novel-workflow-hint', time), button);
            box.append(row);
        }
    }

    async function restore(item) {
        if (busy) return;
        busy = saving = true;
        refreshButtons();
        status.textContent = '正在恢复旧版本…';
        try {
            const context = getContext();
            assertSameChat(target, context);
            const current = await readBook(context, target.name);
            const entry = findState(current);
            if (!entry) throw new Error('世界书里没有「当前剧情状态」条目，无法恢复。');
            const replaced = entry.content;
            entry.content = item.content;
            setWIOriginalDataValue(current, entry.uid, 'content', item.content);
            assertSameChat(target, getContext());
            await saveBook(context, target.name, current);
            // 写世界书要走网络：这段时间切了对话，readVolume / writeVolume 作用的就是别的对话，
            // 会把历史记录写进去（不是写作对话的话还会凭空建一份本卷数据）。世界书已经恢复了，只是历史没记上
            if (!sameChat(target, getContext())) {
                notice(`已恢复到「截至${stateLabel(item.content)}」的剧情状态，但对话已切换，被替换下来的那份没有记进历史版本。`, 'warning');
            } else {
                const volume = readVolume(getContext());
                const history = [...volume.stateHistory.filter(old => old !== item), { content: replaced, at: new Date().toISOString() }].slice(-STATE_HISTORY);
                await writeVolume(getContext(), { ...volume, stateHistory: history });
                notice(`已恢复到「截至${stateLabel(item.content)}」的剧情状态。本卷进度如需调整，请在「本卷大纲」里改。`, 'success');
            }
            finished = true;
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '恢复失败。';
        } finally {
            busy = saving = false;
            refreshButtons();
        }
    }

    function showRaw() {
        const raw = [];
        if (rawOutput.state) raw.push(`【剧情状态任务的原始输出】\n${rawOutput.state}`);
        if (rawOutput.lore) raw.push(`【条目任务的原始输出】\n${rawOutput.lore}`);
        $('[data-raw-text]').textContent = raw.join('\n\n');
        $('[data-raw]').hidden = !raw.length;
    }

    /** 剧情状态这一半的结果落到界面上。只在成功时覆盖，失败时上一次的结果原样留着。返回给状态栏的提示。 */
    function applyState(result, chapterName, manuscript) {
        if (result.status !== 'fulfilled') {
            outcome.state = 'failed';
            return [`剧情状态生成失败：${result.reason?.message ?? result.reason}${stateReady ? '（上方保留的是上一次的结果）' : ''}`];
        }
        rawOutput.state = result.value;
        const notes = [];
        try {
            const parts = parseStateReply(result.value, chapterName);
            preview.value = parts.state;
            summary.value = parts.summary;
            stateReady = true;
            outcome.state = 'ok';
            goodStateRaw = result.value;
            if (!parts.summary) notes.push('模型没给本章摘要，可在摘要框里补写');
            // 没看到结束标记：多半是被最大长度截断，最后几段（变化依据、摘要，严重时连剧情状态）可能不全
            if (!parts.complete) notes.push('回复末尾没有结束标记【完】，可能被最大长度截断，请核对剧情状态和摘要是否完整；不全就点开「模型」一行下的「预设条目与回复长度」，调大「剧情状态」的最大长度后重新生成');
            const missing = renderBasis(parts.basis, manuscript);
            if (missing) notes.push(`剧情状态有 ${missing} 处变化的依据在正文里找不到，请展开「变化依据」核对`);
        } catch (error) {
            outcome.state = 'failed';
            notes.push(`${error.message}${stateReady ? '（上方保留的是上一次的结果）' : ''}`);
        }
        return notes;
    }

    /** 条目这一半的结果落到界面上，同样只在成功时覆盖。 */
    function applyLore(result, candidates, book, manuscript) {
        const fail = message => {
            outcome.lore = 'failed';
            loreStatus.textContent = loreRows.length
                ? `${message}；下面保留的是上一次的结果。`
                : `${message}。可以只写回剧情状态，或点右边的「只重试这部分」。`;
            loreStatus.dataset.tone = 'warn';
        };
        if (result.status !== 'fulfilled') return fail(`条目更新生成失败：${result.reason?.message ?? result.reason}`);
        rawOutput.lore = result.value;
        try {
            const { changes, ignored } = parseLoreResponse(result.value, candidates, book);
            loreStatus.dataset.tone = '';
            renderLore(changes, ignored, manuscript);
            candidateCount = candidates.length;
            outcome.lore = 'ok';
            loreResult = { changes, ignored };
        } catch (error) {
            fail(`${error.message}（可展开上方「查看模型原始输出」排查）`);
        }
    }

    /**
     * 生成剧情状态 / 条目中的几部分。两部分是两次独立的模型调用：一个成功一个失败时，
     * 只重跑失败的那个，成功的不用再花一次调用、也不会被换成另一版结果。
     */
    async function generate(parts) {
        const fresh = parts.length === 2;
        const firstTime = !fresh && !outcome[parts[0]];
        const chapterName = fresh ? chapter.value.trim() : generatedFor?.chapterName;
        const manuscript = fresh ? source.value.trim() : generatedFor?.manuscript;
        if (!chapterName || !manuscript) {
            genStatus.textContent = '请填写章号和定稿正文。';
            (!chapterName ? chapter : source).focus();
            return;
        }
        busy = true;
        // 重新生成了就以新结果为准，不再提供恢复上次的草稿
        restoreButton.hidden = true;
        refreshButtons();
        const context = getContext();
        const labels = { state: `剧情状态用${routeLabel(context, 'archive')}`, lore: `条目用${routeLabel(context, 'lore')}` };
        genStatus.textContent = `正在生成：${parts.map(part => labels[part]).join('，')}…`;
        if (parts.includes('lore')) {
            loreStatus.textContent = '生成中…';
            loreStatus.dataset.tone = '';
        }

        try {
            assertSameChat(target, context);
            const book = await readBook(context, target.name);
            const { candidates, user } = buildLoreRequest(book, manuscript, chapterName);
            baseConstant = constantChars(book) - charCount(original?.content);
            if (fresh) generatedFor = { chapterName, manuscript };
            const requests = {
                state: () => requestState(context, { chapterName, manuscript, oldState, batch }),
                lore: () => requestLore(context, user),
            };
            // 两个请求并行：定稿时等待的就是这两次调用，串行要等两倍时间。
            const settled = await Promise.allSettled(parts.map(part => requests[part]()));
            // 等待期间切了对话就整批丢弃，免得把这本书的结果显示在别的对话里
            assertSameChat(target, getContext());
            const result = Object.fromEntries(parts.map((part, index) => [part, settled[index]]));

            const notes = result.state ? applyState(result.state, chapterName, manuscript) : [];
            if (result.lore) applyLore(result.lore, candidates, book, manuscript);
            showRaw();
            const failed = parts.filter(part => outcome[part] === 'failed');
            if (failed.includes('lore')) notes.push('条目更新没生成成功，见下方');
            if (failed.length) notes.push('失败的部分点它标题右边的「只重试这部分」单独重来（可先在上面换个模型），成功的部分不用重跑');
            if (result.state && outcome.state === 'ok') stateFromTail = false;
            const again = firstTime ? '已生成' : '已重新生成';
            const done = fresh ? `已生成。本章涉及 ${candidateCount} 个现有条目。请核对后写回。`
                : parts[0] === 'state' ? `剧情状态${again}，请核对后写回。` : `条目${again}（本章涉及 ${candidateCount} 个现有条目），请核对后写回。`;
            genStatus.textContent = notes.length ? notes.join('；') : done;
            // 生成完立刻存一份：关弹窗、刷新页面、手机切后台被杀，下次打开都不用重新请求
            await persistDraft();
        } catch (error) {
            genStatus.textContent = error.message || '生成更新失败，请重试。';
            if (parts.includes('lore')) loreStatus.textContent = loreRows.length ? '下面是上一次的结果。' : '';
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    generateButton.addEventListener('click', () => void generate(stateFromTail && outcome.state === 'ok' ? ['lore'] : ['state', 'lore']));
    for (const [part, button] of Object.entries(redoButtons)) button.addEventListener('click', () => void generate([part]));

    saveButton.addEventListener('click', async () => {
        const content = preview.value.trim();
        if (!stateReady || busy || !content) return;
        busy = saving = true;
        refreshButtons();
        status.textContent = '正在写回世界书…';
        try {
            const picked = loreRows.filter(row => row.box.checked).map(row => ({
                ...row.change,
                content: row.field.value.trim(),
                keys: row.keys ? row.keys.value.split(/[、,，\s]+/).map(key => key.trim()).filter(Boolean) : row.change.keys,
            })).filter(change => change.content);
            const { report, skipped, warning } = await writeFinalize(getContext, {
                target, original, oldState, chapterName: chapter.value, content, summary: summary.value, picked, hide: hideBox.checked, keepChapters, batchFrom: batch?.from ?? null,
            });
            finished = true;
            notice(report.join('；'), skipped.length || warning ? 'warning' : 'success');
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '写入失败，待写入内容仍在上方。';
        } finally {
            busy = saving = false;
            refreshButtons();
        }
    });

    /** 当前弹窗里的生成结果连同手改的内容，整理成草稿。没生成过（或改了正文已作废）时返回 null。 */
    function collectDraft() {
        if (!generatedFor || (!outcome.state && !outcome.lore)) return null;
        return {
            book: target.name,
            chapter: generatedFor.chapterName,
            manuscript: generatedFor.manuscript,
            oldState,
            state: {
                outcome: outcome.state,
                fromTail: stateFromTail,
                raw: stateReady ? goodStateRaw : '',
                preview: stateReady ? preview.value : '',
                summary: stateReady ? summary.value : '',
            },
            lore: {
                outcome: outcome.lore,
                changes: loreResult?.changes ?? null,
                ignored: loreResult?.ignored ?? [],
                candidateCount,
                // 勾选状态和手改的内容按行存：恢复时同一份改动列表渲染出来的行顺序不变
                rows: loreRows.map(row => ({ checked: row.box.checked, content: row.field.value, keys: row.keys ? row.keys.value : null })),
            },
            at: new Date().toISOString(),
        };
    }

    async function persistDraft() {
        const draft = collectDraft();
        if (!draft) return;
        try {
            const context = getContext();
            // 弹窗开着时切走了对话，就不往别的对话里存
            assertSameChat(target, context);
            await saveDraft(context, draft);
        } catch (error) {
            console.warn('[novel-writing-workflow] 保存定稿草稿失败。', error);
        }
    }

    /**
     * 按草稿把界面还原到上次关闭前的样子。剧情状态重新解析一遍存下的原始输出（变化依据要对着正文重新核对），
     * 条目直接用存下的解析结果：里面的 before 是生成时看到的条目原文，写回时靠它判断条目后来有没有被手动改过。
     */
    async function restoreDraft(draft) {
        busy = true;
        refreshButtons();
        restoreButton.hidden = true;
        try {
            chapter.value = draft.chapter;
            source.value = draft.manuscript;
            refreshLength();
            generatedFor = { chapterName: draft.chapter, manuscript: draft.manuscript };
            const book = await bookForConstant();
            baseConstant = constantChars(book) - charCount(original?.content);
            const notes = [];
            if (draft.state?.raw) {
                notes.push(...applyState({ status: 'fulfilled', value: draft.state.raw }, draft.chapter, draft.manuscript));
                if (stateReady) {
                    preview.value = draft.state.preview;
                    summary.value = draft.state.summary;
                }
            }
            outcome.state = draft.state?.outcome ?? null;
            stateFromTail = Boolean(draft.state?.fromTail) && outcome.state === 'ok';
            if (Array.isArray(draft.lore?.changes)) {
                renderLore(draft.lore.changes, draft.lore.ignored ?? [], draft.manuscript);
                loreResult = { changes: draft.lore.changes, ignored: draft.lore.ignored ?? [] };
                candidateCount = Number(draft.lore.candidateCount) || 0;
                const rows = draft.lore.rows;
                if (Array.isArray(rows) && rows.length === loreRows.length) {
                    loreRows.forEach((row, index) => {
                        row.box.checked = Boolean(rows[index].checked);
                        row.field.value = String(rows[index].content ?? '');
                        if (row.keys && rows[index].keys !== null) row.keys.value = String(rows[index].keys);
                        // 触发一次，让修改类条目的新旧对比按手改后的内容重画
                        row.field.dispatchEvent(new Event('input'));
                    });
                }
            }
            outcome.lore = draft.lore?.outcome ?? null;
            if (outcome.lore === 'failed') {
                loreStatus.textContent = loreRows.length ? '上次重新生成失败了；下面是再上一次的结果。' : '上次没有生成成功，可以点右边的「只重试这部分」。';
                loreStatus.dataset.tone = 'warn';
            }
            rawOutput.state = draft.state?.raw ?? '';
            showRaw();
            const failed = ['state', 'lore'].filter(part => outcome[part] === 'failed');
            if (failed.length) notes.push(`${failed.map(part => (part === 'state' ? '剧情状态' : '条目')).join('、')}上次没生成成功，点它标题右边的「只重试这部分」即可`);
            const time = draft.at ? new Date(draft.at).toLocaleString() : '';
            genStatus.textContent = [`已恢复上次关闭前的结果（${time}），没有重新请求`, ...notes].join('；');
        } catch (error) {
            genStatus.textContent = `恢复上次的结果失败：${error.message || error}`;
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    // 打开时看有没有上次没写回的结果：正文就是这次自动填进来的那一章，直接恢复；
    // 不是同一份正文（比如之后又改了一版），不擅自替换，给个按钮让作者自己决定。
    const restoreButton = $('[data-restore]');
    /**
     * 正文结尾附带了【定稿资料】：当作剧情状态任务的回复解析（格式本来就一样），省掉这一次请求。
     * 格式不对就当没有，「生成更新」照常两部分都请求。
     */
    async function applyTail() {
        const chapterName = chapter.value.trim();
        const manuscript = source.value.trim();
        if (!chapterName || !manuscript) return;
        busy = true;
        refreshButtons();
        try {
            const book = await bookForConstant();
            baseConstant = constantChars(book) - charCount(original?.content);
            generatedFor = { chapterName, manuscript };
            const notes = applyState({ status: 'fulfilled', value: initialTail }, chapterName, manuscript);
            if (outcome.state !== 'ok') {
                outcome.state = null;
                generatedFor = null;
                clearBasis();
                genStatus.textContent = `正文结尾有【定稿资料】，但${notes[0] ? `拆不出来（${notes[0]}）` : '拆不出来'}。点「生成更新」照常单独请求。`;
                return;
            }
            stateFromTail = true;
            showRaw();
            genStatus.textContent = ['剧情状态和本章摘要已从正文结尾的【定稿资料】里取出，没有单独请求', ...notes, '核对后点「生成人物条目」'].join('；');
        } catch (error) {
            genStatus.textContent = `读取正文结尾的定稿资料失败：${error.message || error}`;
        } finally {
            busy = false;
            refreshButtons();
        }
    }

    const draft = readDraft(getContext());
    const filled = String(initialText ?? '').trim();
    const draftOk = draftUsable(draft, target.name, oldState);
    if (draftOk && (!filled || draft.manuscript === filled)) {
        // 同一版正文有上次的结果（可能连人物条目都生成好了），优先用它
        void restoreDraft(draft);
    } else {
        if (initialTail) void applyTail();
        else if (stateInReply && filled) {
            // 开了开关却没找到：说清楚是哪种情况，免得作者以为功能没生效、又不知道该看哪
            genStatus.textContent = '设置里开了「正文结尾附带剧情状态」，但这条回复结尾没找到【定稿资料】：可能模型没写（看看回复末尾有没有），或者被预设的正则删掉了。点「生成更新」照常单独请求。';
        }
        if (draftOk) {
            restoreButton.hidden = false;
            restoreButton.title = `${draft.chapter}，${draft.at ? new Date(draft.at).toLocaleString() : ''}`;
            genStatus.textContent = `上次关闭前有「${draft.chapter}」的生成结果没写回，和这次自动填入的正文不是同一版。要用上次的结果点右边按钮。`;
            restoreButton.addEventListener('click', () => void restoreDraft(draft));
        }
    }

    renderHistory();
    refreshButtons();
    await popup.show();
}
