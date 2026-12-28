// 续写已有小说：导入原作 → 补档（方式 A 全书逐段 / 方式 B 现成大纲 + 最后几章）→ 生成作品世界书。
// 补完之后这个对话就是「续写讨论对话」：和 AI 定续写方向 → 整理成总纲 → 开续写卷，接回正常的写作循环。
// 同一套补档还给「只借设定开新书」和「改写原作」（从原作建立大纲，见 adapt.js）用。
import { createWorldInfoEntry, setWIOriginalDataValue, worldInfoCache, METADATA_KEY } from './st-api.js';
import { OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE, RECAP_TITLE, STATE_TITLE, STYLE_TITLE } from './constants.js';
import { assertWritingChat, bindBook, createNovelBook, nameCurrentChat } from './book-workflow.js';
import { activeChat, assertSameChat, readBook, worldRequest } from './world-state.js';
import { ABORT_NAME, findProfile, runTask } from './llm.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { END_RULE, takeEnd } from './endmark.js';
import { getLimit, getRoute, getSettings } from './settings.js';
import { VOLUME_KEY, readVolume, writeVolume } from './volume.js';
import { firstBlank } from './plan-prompts.js';
import { messageText } from './textfilter.js';
import { discussionTranscript } from './discussion.js';
import { attachmentNote, loadAttachments } from './attachments.js';
import { findOutlineEntry } from './volume-close.js';
import {
    CHUNK_INSTRUCTIONS, DEFAULT_CHUNK, MARK_ARCHIVE, MARK_OUTLINE, MIN_CHUNK, PLAN_INSTRUCTIONS, bookInfo, chunkCharsForCap, composeChunkBody,
    composeMaterial, continueBuildInstructions, decode, doubtsOf, hashText, isTooLongError, learnCap, makeChunks,
    isBlockedError, isGenericError, parseContinuation, cutAt, cutChoices, seedArchive, splitFailure, splitFailureMessage, splitReply, tailStart, archiveForChunk,
    borrowInstructions, borrowMessage, composeBorrowMaterial, forgetChapters, leakedNames, parseBorrow,
} from './chunking.js';
import { adaptCompressInstructions, adaptCompressRequest, adaptGroups, adaptMessage, assembleAdaptDraft } from './adapt.js';

const JOB_VERSION = 1;
const MAX_SHRINKS = 4;
const RETRIES = 2;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : String(n));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 正文、分段情况、每段结果放 IndexedDB（酒馆自带的 localforage），不放扩展设置：
 * 扩展设置整份写进 settings.json，一本书几百万字放进去会拖慢每一次保存。
 * 正文在选文件的那一刻就存好：浏览器的文件对象之后可能读不出来（AI 大纲踩过的坑），也让补档能熬过刷新页面。
 */
let storeInstance = null;
function store() {
    const lf = globalThis.SillyTavern?.libs?.localforage ?? globalThis.localforage;
    storeInstance ??= lf.createInstance({ name: 'novel_writing_workflow' });
    return storeInstance;
}
const jobKey = hash => `cj:${hash}`;
const textKey = hash => `ct:${hash}`;
const chunkKey = (hash, idx) => `cc:${hash}:${idx}`;

async function clearChunks(hash, from = 1) {
    const prefix = `cc:${hash}:`;
    for (const key of await store().keys()) {
        if (key.startsWith(prefix) && Number(key.slice(prefix.length)) >= from) await store().removeItem(key);
    }
}

async function clearJob(hash) {
    await clearChunks(hash);
    await store().removeItem(jobKey(hash));
    await store().removeItem(textKey(hash));
}

async function unfinishedJobs() {
    const jobs = [];
    for (const key of await store().keys()) {
        if (!key.startsWith('cj:')) continue;
        const job = await store().getItem(key);
        if (job?.v === JOB_VERSION) jobs.push(job);
    }
    return jobs.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function modelKey(context) {
    const { profileId } = getRoute(context, 'continueChunk');
    if (profileId) return findProfile(context, profileId)?.model || `配置 ${profileId}`;
    try {
        return context.getChatCompletionModel?.() || '当前连接';
    } catch {
        return '当前连接';
    }
}

function capEntry(context, model) {
    const caps = getSettings(context).caps;
    caps[model] ??= { cap: 0, ok: 0, learned: false };
    return caps[model];
}

function download(name, content) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = el('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 生成「全书总纲」条目的固定设置和新建世界书时一致：只在排纲指令里出现【全书总纲】时调出。 */
export function fillOutlineEntry(entry, content) {
    Object.assign(entry, {
        comment: OUTLINE_TITLE, content, key: [OUTLINE_KEY], constant: false, position: 1, addMemo: true,
        matchWholeWords: false, displayIndex: entry.uid, scanDepth: 1, preventRecursion: true, excludeRecursion: true,
        // 排纲时总纲必须带上，不能被预算挤掉（见 constants.js 的 BUDGET_EXEMPT_TITLES）
        ignoreBudget: true,
    });
}

const CUT_HINT = '不填就是全书。只想接着前面某处写、后面的原文完全不用时填：章号、章名里的字、全书百分比（如 43.5%）或一句原文，截在那一章末尾。想改原作后面的剧情，到「从别人的小说开始」里选「改写原作」';

const INTRO = {
    continue: '把原作补档成「写到这里」的状态（设定、人物、前情、剧情状态、文风样本），这个对话就成了续写讨论：和 AI 定好方向，点「整理续写方向」，再「开续写卷」接着写。',
    borrow: '只借原作的世界设定写一本新书：补档后提取设定填进输入框，按新题材改造、重新设计人物和主线，再「新建小说世界书」从第一卷写起，不带原作的人物和剧情。',
    adapt: '把原作从头到尾分段读一遍，拼成一份原作大纲存进这个对话。之后在对话里和 AI 定怎么改写（从头改还是保留前面一段，也在对话里定），再点「新建小说世界书」，按改后的大纲一卷一卷重新写。',
};

/**
 * onInsert(text, { cursorAt })：借设定、改写原作时把第一条消息填进输入框（index.js 的 insertMain）。
 * preset：{ purpose }，用途在面板「从别人的小说开始」里已经选过：选好并藏起用途那一栏，不让作者再选一次。
 * 也可以带 { title, text, charset } 直接载入一本书。
 */
export async function showContinuationDialog({ getContext, notice, onInsert, preset = null }) {
    const chat = activeChat(getContext());
    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3 data-heading>续写已有小说</h3>
        <p data-intro class="novel-workflow-hint"></p>
        <div data-resume></div>
        <div class="novel-workflow-section">
            <h4>第一步：导入原作</h4>
            <div data-purpose-row class="novel-workflow-route-row novel-workflow-purpose">这次要：
                <label><input type="radio" name="nww-purpose" value="continue" checked> 续写原作</label>
                <label><input type="radio" name="nww-purpose" value="borrow"> 只借设定开新书</label>
                <label hidden><input type="radio" name="nww-purpose" value="adapt"> 改写原作</label>
            </div>
            <label>书名<input data-title class="text_pole"></label>
            <div class="novel-workflow-route-row">原作 txt<button data-pick-file type="button" class="menu_button">选择 txt 文件…</button><input data-file type="file" accept=".txt,text/plain" hidden></div>
            <label data-cut-row><span data-cut-lead>只用到哪里为止</span> <span data-cut-hint class="novel-workflow-hint">${CUT_HINT}</span>
                <input data-cut class="text_pole" placeholder="全书"></label>
            <div data-cut-list class="novel-workflow-actions" hidden></div>
            <span data-info class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section">
            <h4>第二步：补档</h4>
            <label class="novel-workflow-change-head"><input type="radio" name="nww-mode" value="A" checked>
                <b>方式 A：全书逐段整理</b><span class="novel-workflow-hint">准确，较贵。按 AI 大纲的分段做法，从头到尾每段带着滚动档案整理一遍。</span></label>
            <label class="novel-workflow-change-head"><input type="radio" name="nww-mode" value="B">
                <b>方式 B：现成大纲 + 补最后几章</b><span class="novel-workflow-hint">便宜。贴一份全书大纲（比如 AI 大纲的结果），只把最后几章逐段补准。</span></label>
            <div data-b-box hidden>
                <label>全书大纲<textarea data-outline class="text_pole" rows="6" placeholder="把这本书的全书大纲贴进来"></textarea></label>
                <label>补最后几章 <span class="novel-workflow-hint">只把这几章逐段补准，前面靠贴的大纲</span><input data-tail class="text_pole" type="number" min="1" step="1" value="10"></label>
            </div>
            <span data-adapt-mode-hint class="novel-workflow-hint" hidden>改写要把全书从头到尾读一遍（方式 A），拼出整本的原作大纲。几百万字的书要几十次大请求：手上有现成的原作大纲的话，关掉这里，关掉这里，重新点「从别人的小说开始」→「改写原作」，选「有，直接粘贴」，省得多。</span>
            <span data-borrow-mode-hint class="novel-workflow-hint" hidden>只借设定时方式 B 一般够用：现成大纲里通常已经有设定，最后几章补准就行。方式 A 要把全书读一遍。</span>
            <label>每段正文最多多少字 <span data-size-hint class="novel-workflow-hint"></span>
                <input data-size class="text_pole" type="number" min="${MIN_CHUNK}" step="5000"></label>
            <div class="novel-workflow-actions">
                <button data-start type="button" class="menu_button">开始补档</button>
                <button data-pause type="button" class="menu_button" hidden>暂停</button>
                <button data-accept type="button" class="menu_button" hidden>接受这一段，继续</button>
                <button data-rerun type="button" class="menu_button" hidden>重跑这一段</button>
                <button data-restart type="button" class="menu_button" hidden>从头重来</button>
            </div>
            <span data-run-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            <details data-parts hidden><summary>查看各段结果</summary><div data-parts-list></div></details>
        </div>
        <div class="novel-workflow-section">
            <h4 data-step3>第三步：生成作品世界书</h4>
            <div data-adapt-box hidden>
                <p class="novel-workflow-hint">补完档后点「生成原作大纲」：各段大纲拼成一份（太长时分组压缩，多几次请求），可以先在这里删改，再「存进对话」。存进去以后讨论时每次请求都会带上它。</p>
                <div class="novel-workflow-actions">
                    <button data-draft type="button" class="menu_button" disabled>生成原作大纲</button>
                </div>
                <label>原作大纲 <span class="novel-workflow-hint">可以直接改</span>
                    <textarea data-adapt-draft class="text_pole" rows="12"></textarea></label>
                <div class="novel-workflow-actions">
                    <button data-save-draft type="button" class="menu_button" disabled>存进对话</button>
                    <span data-adapt-status role="status" aria-live="polite"></span>
                </div>
            </div>
            <div data-continue-box>
                <label class="novel-workflow-change-head"><input data-style type="checkbox" checked>
                    <span>加入「原作文风样本」（常驻，约 1500 字原文 + 文风要点，每次写章都带上，用来模仿原作语感）</span></label>
                <div class="novel-workflow-actions">
                    <button data-build type="button" class="menu_button" disabled>生成条目</button>
                </div>
                <div data-preview class="novel-workflow-book-preview"></div>
                <div class="novel-workflow-actions">
                    <button data-create type="button" class="menu_button" disabled>创建并绑定</button>
                    <span data-book-status role="status" aria-live="polite"></span>
                </div>
            </div>
            <div data-borrow-box hidden>
                <label class="novel-workflow-change-head"><input data-keep-cast type="checkbox">
                    <span>保留原作人物作背景（传说、前辈、势力首领，不当主角）。不勾时设定里不出现原作人物的名字</span></label>
                <label class="novel-workflow-change-head"><input data-borrow-style type="checkbox">
                    <span>带上原作文风（新建世界书时加一条「原作文风样本」常驻条目；换题材时一般不要）</span></label>
                <div class="novel-workflow-actions">
                    <button data-extract type="button" class="menu_button" disabled>提取设定</button>
                </div>
                <label>提取出的设定 <span class="novel-workflow-hint">只是素材，可以先在这里删改；填进输入框后还能再改</span>
                    <textarea data-setting class="text_pole" rows="12"></textarea></label>
                <span data-leak class="novel-workflow-hint"></span>
                <div class="novel-workflow-actions">
                    <button data-insert type="button" class="menu_button" disabled>填进输入框</button>
                    <span data-borrow-status role="status" aria-live="polite"></span>
                </div>
            </div>
            <div class="novel-workflow-actions">
                <button data-download type="button" class="menu_button" disabled>下载整理资料</button>
            </div>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const titleInput = $('[data-title]');
    const fileInput = $('[data-file]');
    // 酒馆全局把 input[type=file] 隐藏了，用按钮代点
    const pickFile = $('[data-pick-file]');
    pickFile.addEventListener('click', () => fileInput.click());
    const info = $('[data-info]');
    const outlineInput = $('[data-outline]');
    const tailInput = $('[data-tail]');
    const cutInput = $('[data-cut]');
    const sizeInput = $('[data-size]');
    const runStatus = $('[data-run-status]');
    const buttons = Object.fromEntries(['start', 'pause', 'accept', 'rerun', 'restart', 'build', 'download', 'create', 'extract', 'insert', 'draft', 'save-draft'].map(name => [name, $(`[data-${name}]`)]));
    const preview = $('[data-preview]');
    const bookStatus = $('[data-book-status]');
    const settingField = $('[data-setting]');
    const leakLine = $('[data-leak]');
    const borrowStatus = $('[data-borrow-status]');
    const draftField = $('[data-adapt-draft]');
    const adaptStatus = $('[data-adapt-status]');
    // 转世界书、只借设定两步解析模型的结构化回复，出错时作者要能看到模型实际回了什么
    const bookRaw = rawOutputBox().place(bookStatus);
    const borrowRaw = rawOutputBox().place(borrowStatus);
    // 逐段整理的模型跑的时候也能换：每段发请求时才读设置，换了从下一段起生效。
    // 常见用法是某一段被一个模型拦了，换个模型重跑这一段，跑完再换回来。
    const chunkPicker = buildRoutePicker(getContext, ['continueChunk'], { onChange: () => sizeDefault() });
    chunkPicker.root.title = '跑的时候也能换，从下一段起生效；想让正在跑的这一段也换，先点「暂停」再继续。';
    sizeInput.closest('label').before(chunkPicker.root);
    // 生成条目和提取设定都用「生成作品世界书」那一项，模型选择放在第三步标题下，两种用途共用
    const buildPicker = buildRoutePicker(getContext, ['buildBook'], { busy: () => running || extracting || drafting });
    $('[data-step3]').after(buildPicker.root);

    let text = '';
    // 选进来的整本原文；text 是按「只用到哪里」截过的那份，补档、指纹、续写接续点都按 text 算
    let fullText = '';
    let fullCharset = '';
    let cutNote = '';
    // 「只用到哪里」对得上好几处（分卷后章号重编、一句话出现几次）时选的是第几处；null 表示作者没挑过
    let cutIndex = null;
    // 现在用的那一处：{ end, title, percent }，没截是 null
    let cutPick = null;
    let meta = null;
    let job = null;
    let running = false;
    let stopRequested = false;
    // 正在等的那一段请求。点暂停时中止它：大段请求一次要几分钟，等它跑完再停太久，
    // 而且常常就是想趁这段还没回来换个模型重发。
    let controller = null;
    let rows = [];
    let saving = false;
    let savedName = '';
    let extracting = false;
    let building = false;
    // 「保存的补档」列表里各行的丢弃按钮，refresh 时按当前加载的进度禁用
    let resumeRows = [];
    let resultsTimer = null;
    let jobCleared = false;
    // 提取时的选项和原作人物名单：勾选框之后再改不影响已经提取出的结果，按提取那一刻的为准
    let extracted = null;
    // 改写原作：正在生成原作大纲（拼各段大纲、太长时分组压缩）
    let drafting = false;

    const mode = () => root.querySelector('input[name="nww-mode"]:checked').value;
    const purpose = () => root.querySelector('input[name="nww-purpose"]:checked').value;
    const adapting = () => purpose() === 'adapt';
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        // 补档跑到一半关掉弹窗，正在等的那一段回来后没人接，所以先要求暂停。进度已存，之后能接着跑。
        onClosing: () => {
            if (running) notice('补档正在进行，请先点「暂停」（进度会保存，下次打开接着跑）。', 'warning');
            // 生成条目 / 提取设定 / 生成原作大纲的请求还没回来就关掉：结果会写到已经关掉的弹窗上，钱白花
            else if (building || extracting || drafting) notice(`正在${building ? '生成条目' : extracting ? '提取设定' : '生成原作大纲'}，等它回来再关（结果会保存，下次打开还在）。`, 'warning');
            const closing = !running && !saving && !building && !extracting && !drafting;
            if (closing) void persistResults();
            return closing;
        },
    });

    /** 这个模型每段正文最多能放多少字（按记下的单次上限、给档案留出余量）；没记过上限就不限。 */
    function modelLimit(model) {
        const cap = capEntry(getContext(), model).cap;
        return cap ? chunkCharsForCap(cap) : Infinity;
    }

    /** 输入框里是「你设的每段字数」，实际切段 = 它和当前模型上限里小的那个。 */
    const targetSize = () => Math.max(MIN_CHUNK, Number.parseInt(sizeInput.value, 10) || job?.target || job?.size || DEFAULT_CHUNK);

    function sizeDefault() {
        const model = modelKey(getContext());
        const cap = capEntry(getContext(), model).cap;
        const limit = modelLimit(model);
        const typed = Number.parseInt(sizeInput.value, 10);
        const capped = cap && typed > limit ? `；你设的 ${wan(typed)} 字超过它能放的，用这个模型时按每段 ${wan(limit)} 字切，换回别的模型还按你设的` : '';
        $('[data-size-hint]').textContent = cap
            ? `「${model}」记过单次最多 ${wan(cap)} 字（被接口拒过后自动记的）${capped}`
            : `「${model}」还没有记录上限，默认每段 6 万字，可以自己改；被接口拒了会自动切小并记住`;
        return chunkCharsForCap(cap);
    }

    function doneParts() {
        return job ? job.chunks.filter(c => c.status === 'done') : [];
    }

    function refresh() {
        const hasJob = Boolean(job);
        const finished = hasJob && job.chunks.every(c => c.status === 'done');
        const suspect = hasJob && job.chunks.some(c => c.status === 'suspect' || c.status === 'failed');
        // 「接受这一段」只对可疑的段有意义：失败的段没有可用的结果，点了也找不到要接受的（按钮会没反应）
        const acceptable = hasJob && job.chunks.some(c => c.status === 'suspect');
        // 书名在补档完成后仍可改：创建世界书时用它，撞了同名世界书可以换个名字再建
        titleInput.disabled = running || Boolean(savedName);
        fileInput.disabled = pickFile.disabled = running || hasJob;
        for (const radio of root.querySelectorAll('input[name="nww-mode"]')) radio.disabled = running || hasJob;
        outlineInput.disabled = tailInput.disabled = running || hasJob;
        // 换截法 = 换一本书（指纹不同），各自的补档进度都存着，所以有进度时也能换；从列表接回的没有整本原文，换不了
        cutInput.disabled = running || Boolean(savedName) || !fullText;
        for (const node of root.querySelectorAll('[data-cut-list] button')) node.disabled = cutInput.disabled || node.dataset.current === '1';
        sizeInput.disabled = running;
        buttons.start.hidden = running || finished || suspect;
        buttons.start.textContent = hasJob && doneParts().length ? '继续补档' : '开始补档';
        buttons.start.disabled = !text;
        buttons.pause.hidden = !running;
        buttons.accept.hidden = running || !acceptable;
        buttons.rerun.hidden = running || !suspect;
        buttons.restart.hidden = running || !hasJob;
        buttons.build.disabled = running || building || !finished || Boolean(savedName);
        buttons.download.disabled = !finished;
        buttons.create.disabled = running || saving || building || (!savedName && !rows.some(row => row.field.value.trim()));
        buttons.create.textContent = savedName ? '重试绑定' : '创建并绑定';
        // 续写、借设定、改写共用补档；第三步按用途换内容。已经建了续写世界书就不许再切到别的用途（这个对话已经是续写讨论了）
        const borrow = purpose() === 'borrow';
        const adapt = adapting();
        for (const radio of root.querySelectorAll('input[name="nww-purpose"]')) radio.disabled = running || saving || extracting || building || drafting || Boolean(savedName);
        // 用途是进来之前选好的：那一栏藏起来，免得作者以为还要再选一次。
        // 接回上次的补档会按进度里记的用途切换（见 resumeJob），和进来时选的不一样就露出来，让作者能切回去
        $('[data-purpose-row]').hidden = adapt || purpose() === preset?.purpose;
        $('[data-heading]').textContent = borrow ? '只借设定开新书' : adapt ? '改写原作：从原作建立大纲' : '续写已有小说';
        $('[data-intro]').textContent = INTRO[purpose()] ?? INTRO.continue;
        $('[data-step3]').textContent = borrow ? '第三步：提取设定' : adapt ? '第三步：生成原作大纲' : '第三步：生成作品世界书';
        $('[data-continue-box]').hidden = borrow || adapt;
        $('[data-borrow-box]').hidden = !borrow;
        $('[data-adapt-box]').hidden = !adapt;
        $('[data-borrow-mode-hint]').hidden = !borrow || hasJob;
        $('[data-adapt-mode-hint]').hidden = !adapt;
        // 改写要整本的大纲：读全书，「只用到哪里」不用；方式 B 只补最后几章，拼不出整本，藏起来
        $('[data-cut-row]').hidden = adapt;
        if (adapt) $('[data-cut-list]').hidden = true;
        for (const radio of root.querySelectorAll('input[name="nww-mode"]')) radio.closest('label').hidden = adapt;
        if (adapt && !hasJob) root.querySelector('input[name="nww-mode"][value="A"]').checked = true;
        // 同一本书之前用方式 B 补过（续写、借设定时）：进度只有最后几章，拼不出整本大纲
        const partialJob = adapt && hasJob && job.mode === 'B';
        buttons.draft.disabled = running || drafting || !finished || partialJob;
        buttons.draft.textContent = draftField.value.trim() ? '重新生成原作大纲' : '生成原作大纲';
        buttons['save-draft'].disabled = drafting || !draftField.value.trim();
        draftField.readOnly = drafting;
        if (partialJob && !drafting) adaptStatus.textContent = '这本书之前用方式 B 补的档，只补了最后几章，拼不出整本的原作大纲。点上面的「从头重来」按方式 A 重补；或者关掉这里，重新点「从别人的小说开始」→「改写原作」，选「有，直接粘贴」。';
        buttons.extract.disabled = running || extracting || !finished;
        buttons.extract.textContent = settingField.value.trim() ? '重新提取' : '提取设定';
        buttons.insert.disabled = extracting || !finished || !settingField.value.trim();
        settingField.readOnly = extracting;
        // 正在用的这份进度不能丢：丢了以后内存里的进度还在，下一段会拿空档案接着跑
        for (const { hash, drop } of resumeRows) {
            const inUse = job?.hash === hash;
            drop.disabled = inUse;
            drop.title = inUse ? '这份进度正在这个弹窗里用着，不能丢弃。不想要了点上面的「从头重来」' : '';
        }
        buildPicker.refresh();
        $('[data-b-box]').hidden = mode() !== 'B';
    }

    function showLeak() {
        const names = extracted?.names ?? [];
        const leaked = leakedNames(settingField.value, names);
        leakLine.dataset.tone = leaked.length ? 'warn' : '';
        leakLine.textContent = leaked.length
            ? `设定里还提到原作人物：${leaked.join('、')}。不想带进新书的话，在上面换成身份或删掉。`
            : names.length ? `已对照原作人物名单（${names.length} 人），设定里没有出现。` : '';
    }

    function showInfo() {
        if (!meta) {
            info.textContent = '';
            return;
        }
        info.textContent = `${meta.charset ? `${meta.charset} · ` : ''}${wan(meta.chars)} 字 · 认出 ${meta.chapterCount} 章`
            + `${meta.lastChapterTitle ? ` · 最后一章：${meta.lastChapterTitle}` : ''}${meta.lastVolume ? ` · 最后一卷：第 ${meta.lastVolume} 卷` : ''}`
            + (meta.chapterCount ? '' : '（没认出章节标题：会按字数切段，续写的章号需要你在排纲时自己定）')
            + (cutNote ? `　${cutNote}` : '');
    }

    // 「查看各段结果」每一行：{ hash, idx, item, summary, version }。
    // 原来每跑完一段就把全部段的结果从 IndexedDB 读一遍、整个重画：九十段的书跑一整轮要读四千来次、
    // 反序列化几百 MB，后期每段往页面里塞几 MB 文字。现在摘要行只用进度里本来就有的字段，
    // 段的结果等作者展开那一行才读；之后再画时只改摘要文字，展开过的行按最新结果重读（一段重跑后内容会变）
    let partRows = [];
    const partSummary = chunk => `${{ done: '✓', suspect: '？', failed: '✗', pending: '…' }[chunk.status] ?? '…'} 第 ${chunk.idx}/${job.chunks.length} 段 · ${chunk.range} · ${wan(chunk.chars)} 字${chunk.note ? ` · ${chunk.note}` : ''}`;

    /** 读这一段的结果填进那一行；读的工夫里又重画过（version 变了）就不填，免得填进旧内容 */
    async function fillPart(row) {
        const version = ++row.version;
        const rec = await store().getItem(chunkKey(row.hash, row.idx));
        if (version !== row.version) return;
        row.item.querySelector('pre')?.remove();
        if (rec) row.item.append(el('pre', 'novel-workflow-diff', rec.split ? `${MARK_OUTLINE}\n${rec.split.outline}\n\n${MARK_ARCHIVE}\n${rec.split.archive}` : rec.text));
    }

    async function renderParts() {
        const list = $('[data-parts-list]');
        $('[data-parts]').hidden = !job;
        // 换了书、切段变了（切小重切、从头重来）：整个重画。没变就只改各行的摘要
        const same = job && partRows.length === job.chunks.length && partRows.every((row, i) => row.hash === job.hash && row.idx === job.chunks[i].idx);
        if (!same) {
            list.replaceChildren();
            partRows = [];
            if (!job) return;
            for (const chunk of job.chunks) {
                const item = el('details');
                const summary = el('summary', '', partSummary(chunk));
                item.append(summary);
                const row = { hash: job.hash, idx: chunk.idx, item, summary, version: 0, loaded: false };
                item.addEventListener('toggle', () => {
                    if (!item.open || row.loaded) return;
                    row.loaded = true;
                    void fillPart(row);
                });
                partRows.push(row);
                list.append(item);
            }
            return;
        }
        const reload = [];
        job.chunks.forEach((chunk, i) => {
            const row = partRows[i];
            row.summary.textContent = partSummary(chunk);
            if (!row.loaded) return;
            // 展开过的行内容可能变了：开着的现在重读，收着的等下次展开再读
            row.version++;
            row.item.querySelector('pre')?.remove();
            row.loaded = row.item.open;
            if (row.loaded) reload.push(row);
        });
        await Promise.all(reload.map(fillPart));
    }

    async function saveJob() {
        job.updatedAt = Date.now();
        await store().setItem(jobKey(job.hash), job);
    }

    /**
     * 把一份进度的选项填回表单（方式、用途、大纲、尾章数、书名、字数），选文件命中进度和从列表接回都用它。
     * keepPurpose：作者这次已经选了用途（借设定、改写，或者正在改截法）时不按进度改回去 ——
     * 同一本书几种用途共用一份补档，进度里记的只是上次用的那种
     */
    function applyJobToForm(saved, { keepPurpose = false } = {}) {
        titleInput.value = saved.title;
        root.querySelector(`input[name="nww-mode"][value="${saved.mode}"]`).checked = true;
        // 1.20 及以前的「改走向」进度（purpose = 'fork'）按续写打开：补档结果照样能用。
        // 改写原作的进度也按续写打开：改写只从面板「改写原作」进（那时 keepPurpose 为真），
        // 在这里切到改写的话用途栏会整个藏起来，作者就切不回续写、借设定了
        if (!keepPurpose) root.querySelector(`input[name="nww-purpose"][value="${saved.purpose === 'borrow' ? 'borrow' : 'continue'}"]`).checked = true;
        outlineInput.value = saved.outline ?? '';
        cutInput.value = saved.cut ? String(saved.cut) : '';
        tailInput.value = String(saved.tail ?? 10);
        // 0.12.6 之前的进度没有 target：那时切小会把输入框一起改掉，size 就是最后的值
        sizeInput.value = String(saved.target ?? saved.size);
        sizeDefault();
        restoreResults(saved);
    }

    /** 第三步生成过的结果（条目或提取的设定）存进进度：关了弹窗、刷新页面都不用重新花钱生成 */
    async function persistResults() {
        if (!job || jobCleared) return;
        clearTimeout(resultsTimer);
        resultsTimer = null;
        job.results = {
            book: rows.length ? { specs: rows.map(({ spec, field }) => ({ ...spec, content: field.value })), status: bookStatus.textContent } : null,
            borrow: settingField.value.trim() ? { setting: settingField.value, extracted } : null,
            adapt: draftField.value.trim() ? { draft: draftField.value } : null,
        };
        try {
            await saveJob();
        } catch (error) {
            console.warn('[novel-writing-workflow] 保存第三步结果失败。', error);
        }
    }

    function scheduleResults() {
        clearTimeout(resultsTimer);
        resultsTimer = setTimeout(() => void persistResults(), 800);
    }

    function renderBookRows(specs) {
        preview.replaceChildren();
        rows = specs.map(spec => {
            const label = el('label', '', `${spec.title}｜${spec.constant ? '常驻' : spec.keys.join('、')}`);
            const field = el('textarea', 'text_pole');
            field.rows = spec.title === STYLE_TITLE ? 6 : 3;
            field.value = spec.content;
            field.addEventListener('input', () => {
                refresh();
                scheduleResults();
            });
            label.append(field);
            preview.append(label);
            return { spec, field };
        });
    }

    function restoreResults(saved) {
        // 先清掉界面上别的进度留下的结果，免得接回 B 书时还显示 A 书生成的条目
        rows = [];
        preview.replaceChildren();
        settingField.value = '';
        extracted = null;
        showLeak();
        draftField.value = saved.results?.adapt?.draft ?? '';
        adaptStatus.textContent = draftField.value ? '已恢复上次生成的原作大纲（改过的内容也在），核对后点「存进对话」。' : '';
        const book = saved.results?.book;
        if (book?.specs?.length) {
            renderBookRows(book.specs);
            bookStatus.textContent = `已恢复上次生成的 ${rows.length} 条（改过的内容也在），核对后点「创建并绑定」。`;
        }
        const borrow = saved.results?.borrow;
        if (borrow?.setting) {
            settingField.value = borrow.setting;
            extracted = borrow.extracted ?? null;
            showLeak();
            borrowStatus.textContent = '已恢复上次提取的设定（改过的内容也在）。';
        }
    }

    async function loadFile(file) {
        const { text: decoded, charset } = decode(await file.arrayBuffer());
        fullText = decoded.replace(/\r\n?/g, '\n');
        fullCharset = charset;
        if (!titleInput.value.trim()) titleInput.value = file.name.replace(/\.txt$/i, '');
        await useText();
    }

    /** 接回的进度截到了哪里，一句话。1.17.0 之前的进度 cut 是章号，之后是作者填的那句话，cutTitle 是截到的那一章 */
    function cutLabel(saved) {
        if (!saved.cut) return '';
        if (saved.cutTitle) return `只用到「${saved.cutTitle}」。`;
        return /^\d+$/.test(String(saved.cut)) ? `只用到第${saved.cut}章。` : `只用到「${saved.cut}」那里。`;
    }

    /** 「只用到哪里」对得上好几处时列出来，点哪一处就用哪一处 */
    function renderChoices(list, choices, current, onPick) {
        list.replaceChildren();
        list.hidden = choices.length < 2;
        if (choices.length < 2) return;
        list.append(el('span', 'novel-workflow-hint', `有 ${choices.length} 处对得上，现在用的是第 ${current + 1} 处：`));
        choices.forEach((choice, i) => {
            const node = el('button', 'menu_button', `${choice.title} · ${choice.percent}%`);
            node.type = 'button';
            if (i === current) node.dataset.current = '1';
            node.addEventListener('click', () => onPick(i));
            list.append(node);
        });
    }

    function renderCutList(choices, current = 0) {
        renderChoices($('[data-cut-list]'), choices, current, i => {
            cutIndex = i;
            void useText({ keepPurpose: true });
        });
    }

    /**
     * 对得上好几处、作者这次没挑时，先看保存的补档里有没有按同一句话截、截到其中某一处的：
     * 上次挑的是第二处，这次重新选文件时还落在第二处，不然指纹不同，上次的进度就认不出来了。
     */
    async function rememberedCut(query, choices) {
        const jobs = await unfinishedJobs();
        const found = jobs.find(saved => String(saved.cut) === query && choices.some(choice => choice.end === saved.cutEnd));
        return found ? choices.findIndex(choice => choice.end === found.cutEnd) : 0;
    }

    /** 按「只用到哪里」截好原文，再看这份原文有没有存过的补档（截法不同 = 指纹不同 = 各自一份进度）。 */
    async function useText({ keepPurpose = Boolean(preset?.purpose) || purpose() !== 'continue' } = {}) {
        if (!fullText) return;
        const saved = $('[data-resume] details');
        if (saved) saved.open = false;
        // 改写读整本：「只用到哪里」不算数（输入框藏起来了，填过的内容留着，切回续写时还在）
        const query = adapting() ? '' : cutInput.value.trim();
        text = fullText;
        cutNote = '';
        cutPick = null;
        renderCutList([]);
        if (query) {
            const { choices, error } = cutChoices(fullText, query);
            if (!choices.length) {
                cutNote = `${error}先按全书算。`;
            } else {
                const index = Math.min(cutIndex ?? await rememberedCut(query, choices), choices.length - 1);
                cutPick = choices[index];
                text = cutAt(fullText, cutPick.end);
                cutNote = text === fullText ? `「${cutPick.title}」就是全书结尾，等于没截。`
                    : `只用到「${cutPick.title}」（全书 ${cutPick.percent}%），之后的 ${wan(fullText.length - text.length)} 字不用。`;
                renderCutList(choices, index);
            }
        }
        const charset = fullCharset;
        job = null;
        meta = { ...bookInfo(text), charset };
        showInfo();
        const existing = await store().getItem(jobKey(hashText(text)));
        if (existing?.v === JOB_VERSION) {
            job = existing;
            // 选回同一本书时把上次的选项全带回来（字数、方式、大纲……）：界面上显示的要和实际跑的一致，
            // 不然界面是这次选的方式 B 和刚贴的大纲（输入框又被禁用），实际跑的却是上次的方式 A
            applyJobToForm(existing, { keepPurpose });
            runStatus.textContent = doneParts().length === job.chunks.length
                ? `这本书之前已经补完档（方式 ${job.mode}），可以直接到第三步。`
                : `这本书有上次没跑完的补档（方式 ${job.mode}，已完成 ${doneParts().length}/${job.chunks.length} 段），点「继续补档」接着跑。`;
        } else {
            // 换了截法、这份原文没有进度：清掉界面上上一份进度的第三步结果
            restoreResults({});
            runStatus.textContent = '';
        }
        await renderParts();
        refresh();
    }

    async function resumeJob(saved) {
        text = (await store().getItem(textKey(saved.hash))) ?? '';
        if (!text) {
            notice('这次补档的原文不在浏览器里了，请重新选择 txt。', 'warning');
            return;
        }
        job = saved;
        fullText = '';
        cutNote = cutLabel(saved);
        renderCutList([]);
        meta = { ...bookInfo(text), charset: saved.charset };
        applyJobToForm(saved, { keepPurpose: adapting() });
        showInfo();
        runStatus.textContent = `已接回：方式 ${saved.mode}，已完成 ${doneParts().length}/${saved.chunks.length} 段。`;
        $('[data-resume]').replaceChildren();
        await renderParts();
        refresh();
    }

    async function newJob() {
        const size = Math.max(MIN_CHUNK, Number.parseInt(sizeInput.value, 10) || sizeDefault());
        const tail = Math.max(1, Number.parseInt(tailInput.value, 10) || 10);
        const from = mode() === 'B' ? tailStart(text, tail) : 0;
        const hash = hashText(text);
        // purpose 只用来在「接着跑」时把用途选回来；补档本身和用途无关，同一本书续写、借设定共用一份进度
        // target：你设的每段字数；size：剩下的段实际按多少切（受模型上限、接口报太长影响，可能比 target 小）；
        // model：size 是按哪个模型算的。三者分开存，换模型时才能按新模型重算，而不是一直停在被某个模型压小的值上
        const model = modelKey(getContext());
        const actual = Math.min(size, modelLimit(model));
        job = {
            v: JOB_VERSION, hash, purpose: purpose(), title: titleInput.value.trim(), mode: mode(), charset: meta.charset,
            // cut 是作者填的那句话（章号、章名、百分比、原句），cutEnd / cutTitle 是截到的位置和那一章：重新选文件时靠它们落回同一处
            size: actual, target: size, model, tail, cut: cutPick ? cutInput.value.trim() : 0, cutEnd: cutPick?.end ?? 0, cutTitle: cutPick?.title ?? '',
            outline: mode() === 'B' ? outlineInput.value.trim() : '', chunks: makeChunks(text, actual, from),
        };
        await store().setItem(textKey(hash), text);
        await saveJob();
    }

    /**
     * 把还没跑的部分（从这一段起）按新字数重新切。跑完的段不动。
     * 不改输入框：输入框是你设的字数，这里只是这个模型这一次放不下。以前切小时连输入框一起改，
     * 换了个上限小的模型跑一段，你设的字数就永久变小了，换回原来的模型也回不去。
     */
    async function resplitFrom(chunk, size) {
        const rest = makeChunks(text, size, chunk.start, chunk.idx);
        job.chunks = [...job.chunks.filter(c => c.idx < chunk.idx), ...rest];
        job.size = size;
        await clearChunks(job.hash, chunk.idx);
        await saveJob();
    }

    /**
     * 每段开跑前对一下：你改了字数、或者换了模型，剩下的段按「你设的 和 新模型上限」里小的那个重切（可能变大，也可能变小）。
     * 两样都没变就不动：接口报太长后切小的、只回「Bad Request」切到六成的，在同一个模型上继续用小的，不会每段都撑回去再失败一次。
     */
    async function syncSize(next) {
        const target = targetSize();
        const model = modelKey(getContext());
        if (target === job.target && model === job.model) return;
        const actual = Math.min(target, modelLimit(model));
        job.target = target;
        job.model = model;
        if (actual !== job.size) await resplitFrom(next, actual);
        else await saveJob();
    }

    /** 截过的书（只用到某处）：贴的全书大纲里那一处之后的内容不能进档案 */
    function cutUntil() {
        return job?.cutEnd ? job.cutTitle || String(job.cut) : '';
    }

    async function previousArchive(chunk) {
        const prev = job.chunks.filter(c => c.idx < chunk.idx).at(-1);
        return archiveForChunk(prev, prev ? await store().getItem(chunkKey(job.hash, prev.idx)) : null, seedArchive(job.outline, cutUntil()));
    }

    /** 跑一段：成功返回 'done'，需要停下来时返回提示文字。 */
    async function runChunk(chunk) {
        let tries = 0;
        let shrinks = 0;
        for (;;) {
            if (stopRequested) return 'paused';
            const context = getContext();
            const total = job.chunks.length;
            const archive = await previousArchive(chunk);
            const body = composeChunkBody(job.title, chunk, total, text.slice(chunk.start, chunk.end), archive);
            const model = modelKey(context);
            const entry = capEntry(context, model);
            // 有上限时先在本地比一次：超了直接切小，不花一次注定被拒的请求
            if (entry.cap && body.length > entry.cap) {
                const size = Math.max(MIN_CHUNK, chunk.chars - (body.length - entry.cap) - 200);
                if (size >= chunk.chars || shrinks >= MAX_SHRINKS) return `第 ${chunk.idx} 段：档案加正文 ${wan(body.length)} 字，超过「${model}」单次最多 ${wan(entry.cap)} 字，切小也放不下。把「每段正文最多」改小后继续`;
                shrinks++;
                await resplitFrom(chunk, size);
                chunk = job.chunks.find(c => c.idx === chunk.idx);
                continue;
            }
            const limited = job.target && job.size < job.target ? `，比你设的 ${wan(job.target)} 字小：「${model}」放不下那么多，换模型后会按你设的重算` : '';
            runStatus.textContent = `第 ${chunk.idx}/${total} 段（${chunk.range}，${wan(chunk.chars)} 字${limited}）整理中…`;
            let result;
            controller = new AbortController();
            try {
                result = await runTask(context, 'continueChunk', {
                    signal: controller.signal,
                    system: CHUNK_INSTRUCTIONS,
                    user: body,
                    format: `先写一行「${MARK_OUTLINE}」，下面是这一部分的详细大纲；再写一行「${MARK_ARCHIVE}」，下面是整份重写的五栏档案。${END_RULE}`,
                    markers: [MARK_ARCHIVE, MARK_OUTLINE],
                });
            } catch (error) {
                // 暂停中止的：这一段不算失败，状态留在「待跑」，继续时整段重发
                if (error?.name === ABORT_NAME || stopRequested) return 'paused';
                const message = error?.message ?? String(error);
                if (isBlockedError(message)) {
                    chunk.status = 'failed';
                    chunk.note = '被模型拦截';
                    return `第 ${chunk.idx} 段被「${model}」按内容拦下了（${message}）。同一段发给同一个模型，重试一般还是拦：在上面「模型」里换一个，点「重跑这一段」；跑完这一段后可以再换回来，从下一段起生效`;
                }
                if (isTooLongError(message)) {
                    const cap = learnCap(entry, body.length, message);
                    getContext().saveSettingsDebounced();
                    const size = Math.floor(cap ? chunk.chars - (body.length - cap) - 200 : chunk.chars * 0.6);
                    if (shrinks >= MAX_SHRINKS || size < MIN_CHUNK) return `第 ${chunk.idx} 段：接口说内容太长，切小 ${shrinks} 次还是放不下（${message}）`;
                    shrinks++;
                    await resplitFrom(chunk, Math.max(MIN_CHUNK, Math.min(size, Math.floor(chunk.chars * 0.9))));
                    chunk = job.chunks.find(c => c.idx === chunk.idx);
                    runStatus.textContent = `接口说太长，从第 ${chunk.idx} 段起改成每段最多 ${wan(job.size)} 字`;
                    continue;
                }
                // 只拿到「Bad Request」这类状态文字：分段请求很大，多半是太长。切到六成再试，但不记上限（证据不够）
                if (isGenericError(message) && chunk.chars >= MIN_CHUNK * 2 && shrinks < MAX_SHRINKS) {
                    shrinks++;
                    await resplitFrom(chunk, Math.max(MIN_CHUNK, Math.floor(chunk.chars * 0.6)));
                    chunk = job.chunks.find(c => c.idx === chunk.idx);
                    runStatus.textContent = `接口只回了「${message.split('：').pop()}」，没说原因；按内容可能太长处理，从第 ${chunk.idx} 段起改成每段最多 ${wan(job.size)} 字重试`;
                    continue;
                }
                // 回复被最大长度截断、或被正则 / 去卡片整段清空：同样的请求重发结果一样，白花两次大请求的钱，直接停下让作者改设置
                if (['cut', 'regex', 'html'].includes(error?.emptyReason)) {
                    chunk.status = 'failed';
                    chunk.note = message;
                    return `第 ${chunk.idx} 段失败（没有自动重试，原样重发结果一样）：${message}`;
                }
                tries++;
                if (tries <= RETRIES && !stopRequested) {
                    runStatus.textContent = `第 ${chunk.idx} 段失败（${message}），${tries}/${RETRIES} 次重试…`;
                    await sleep(2000);
                    continue;
                }
                chunk.status = 'failed';
                chunk.note = message;
                return `第 ${chunk.idx} 段失败：${message}`;
            }
            controller = null;
            const end = takeEnd(result);
            const split = splitReply(end.text);
            await store().setItem(chunkKey(job.hash, chunk.idx), { text: result, split });
            if (!split) {
                const failure = splitFailureMessage(chunk.idx, splitFailure(end.text, end.complete), getRoute(getContext(), 'continueChunk').maxTokens);
                chunk.status = 'failed';
                chunk.note = failure.note;
                return failure.text;
            }
            const entryOk = capEntry(getContext(), model);
            entryOk.ok = Math.max(entryOk.ok || 0, body.length);
            // 方式 B 的第一段，起点是用户贴的大纲而不是档案，不比长短
            const previousLength = job.mode === 'B' && chunk.idx === job.chunks[0].idx ? 0 : archive.length;
            const doubts = doubtsOf(split, previousLength);
            // 档案坏了后面每段都跟着坏，没看到结束标记就和其他可疑情况一样停下来让人看
            if (!end.complete) doubts.push('回复末尾没有结束标记【完】，可能被最大长度截断（可点开「模型」一行下的「预设条目与回复长度」调大最大长度）');
            chunk.note = `大纲 ${split.outline.length} 字 · 档案 ${split.archive.length} 字`;
            if (doubts.length) {
                chunk.status = 'suspect';
                return `第 ${chunk.idx} 段看起来有问题：${doubts.join('；')}。展开「查看各段结果」核对：没问题点「接受这一段，继续」，有问题点「重跑这一段」`;
            }
            chunk.status = 'done';
            return 'done';
        }
    }

    async function run() {
        if (running) return;
        running = true;
        stopRequested = false;
        refresh();
        try {
            if (!job) await newJob();
            const next = job.chunks.find(c => c.status !== 'done');
            if (next) await syncSize(next);
            await renderParts();
            for (;;) {
                const chunk = job.chunks.find(c => c.status !== 'done');
                if (!chunk) {
                    runStatus.textContent = `补档完成：共 ${job.chunks.length} 段。下一步${purpose() === 'borrow' ? '点「提取设定」' : adapting() ? '点「生成原作大纲」' : '点「生成条目」'}。`;
                    break;
                }
                if (stopRequested) {
                    runStatus.textContent = `已暂停（已完成 ${doneParts().length}/${job.chunks.length} 段，进度已保存）。`;
                    break;
                }
                // 跑的时候也能换模型：每段开跑前按当前模型对一下字数
                const before = job.size;
                await syncSize(chunk);
                if (job.size !== before) await renderParts();
                const outcome = await runChunk(job.chunks.find(c => c.status !== 'done'));
                controller = null;
                await saveJob();
                await renderParts();
                if (outcome === 'paused') {
                    runStatus.textContent = `已暂停：第 ${chunk.idx} 段没跑完，继续时这一段整段重发（已完成 ${doneParts().length}/${job.chunks.length} 段，进度已保存）。`;
                    break;
                }
                if (outcome !== 'done') {
                    runStatus.textContent = outcome;
                    break;
                }
            }
        } catch (error) {
            runStatus.textContent = error.message || '补档出错。';
        } finally {
            running = false;
            refresh();
        }
    }

    /**
     * 各段的大纲（带原文位置）和最后一段的档案。档案是滚动的，每段都是到那一段为止的整份，用到的只有最后一份
     * （生成条目、提取设定、生成原作大纲、下载资料都只拿 archive）；九十段每段都留一份几万字的档案只是白占内存
     */
    async function material() {
        const parts = [];
        let archive = '';
        for (const chunk of job.chunks) {
            const rec = await store().getItem(chunkKey(job.hash, chunk.idx));
            if (!rec?.split) throw new Error(`第 ${chunk.idx} 段的结果不在浏览器里了，请点「从头重来」。`);
            parts.push({ idx: chunk.idx, range: chunk.range, start: chunk.start, end: chunk.end, outline: rec.split.outline });
            archive = rec.split.archive;
        }
        return { parts, archive: archive ?? '' };
    }

    // 默认填 6 万而不是「当前模型能放的」：输入框是你想要的字数，模型放不下时插件自己按模型切小，换模型时不会被上一个模型拖住
    sizeInput.value = String(DEFAULT_CHUNK);
    sizeDefault();
    sizeInput.addEventListener('input', () => sizeDefault());
    cutInput.addEventListener('change', () => {
        cutIndex = null;
        void useText();
    });
    // 酒馆的弹窗把回车当「确定」：不拦下来，填完按回车会直接关掉弹窗
    cutInput.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        cutIndex = null;
        void useText();
    });
    fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) void loadFile(file).catch(error => { info.textContent = `读取失败：${error.message}`; });
    });
    for (const radio of root.querySelectorAll('input[name="nww-mode"]')) radio.addEventListener('change', () => refresh());
    // 改写不用「只用到哪里」：填过截法时，切进 / 切出改写原文就变了（整本 / 截过的），要重新找进度
    let wasAdapt = adapting();
    for (const radio of root.querySelectorAll('input[name="nww-purpose"]')) {
        radio.addEventListener('change', () => {
            const changed = wasAdapt !== adapting();
            wasAdapt = adapting();
            if (changed && fullText && cutInput.value.trim()) void useText({ keepPurpose: true });
            else refresh();
        });
    }
    settingField.addEventListener('input', () => {
        showLeak();
        refresh();
        scheduleResults();
    });
    buttons.start.addEventListener('click', () => {
        if (!titleInput.value.trim()) {
            runStatus.textContent = '请填写书名。';
            return;
        }
        if (mode() === 'B' && !job && !outlineInput.value.trim()) {
            runStatus.textContent = '方式 B 需要先贴全书大纲。';
            return;
        }
        void run();
    });
    buttons.pause.addEventListener('click', () => {
        stopRequested = true;
        controller?.abort();
        runStatus.textContent = '正在暂停…';
    });
    buttons.accept.addEventListener('click', async () => {
        const chunk = job.chunks.find(c => c.status === 'suspect');
        if (!chunk) return;
        chunk.status = 'done';
        await saveJob();
        void run();
    });
    buttons.rerun.addEventListener('click', async () => {
        const chunk = job.chunks.find(c => c.status === 'suspect' || c.status === 'failed');
        if (!chunk) return;
        chunk.status = 'pending';
        chunk.note = '';
        await store().removeItem(chunkKey(job.hash, chunk.idx));
        await saveJob();
        void run();
    });
    buttons.restart.addEventListener('click', async () => {
        clearTimeout(resultsTimer);
        resultsTimer = null;
        await clearJob(job.hash);
        job = null;
        rows = [];
        preview.replaceChildren();
        extracted = null;
        settingField.value = '';
        showLeak();
        draftField.value = '';
        adaptStatus.textContent = '';
        runStatus.textContent = '已清掉这本书的补档进度。';
        await renderParts();
        refresh();
    });
    buttons.download.addEventListener('click', async () => {
        try {
            const { parts, archive } = await material();
            const body = [`《${job.title}》续写整理资料（方式 ${job.mode}）`, job.outline ? `━━━━ 全书大纲 ━━━━\n${job.outline}` : '',
                `━━━━ 最终档案 ━━━━\n${archive}`, '━━━━ 各部分详细大纲 ━━━━', ...parts.map(p => `＝ 第 ${p.idx} 部分（${p.range}）＝\n${p.outline}`)]
                .filter(Boolean).join('\n\n');
            download(`${job.title}_续写整理资料.txt`, body);
        } catch (error) {
            notice(error.message, 'error');
        }
    });

    buttons.build.addEventListener('click', async () => {
        buttons.build.disabled = true;
        building = true;
        bookStatus.textContent = '正在把整理资料转成世界书条目…';
        bookRaw.clear();
        refresh();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const { parts, archive } = await material();
            const result = parseContinuation(await runTask(context, 'buildBook', { promptId: 'continueBuild',
                system: continueBuildInstructions(getLimit(context, 'recapLimit'), getLimit(context, 'stateLimit')),
                user: composeMaterial({ title: job.title, archive, parts, outline: job.outline, until: cutUntil(), lastChapterTitle: meta.lastChapterTitle }),
                json: true,
                format: '只输出一个 JSON 对象：{"foundation":"","lore":[…],"recap":"","state":"","style":""}，不要任何其他文字。',
                onRaw: bookRaw.capture(),
            }));
            assertWritingChat(chat, getContext());
            const specs = [
                { title: '核心设定', content: result.foundation, keys: [], constant: true },
                ...result.lore.map(item => ({ ...item, constant: false })),
                { title: RECAP_TITLE, content: result.recap, keys: [], constant: true },
                { title: STATE_TITLE, content: result.state ? `${STATE_TITLE}｜截至原作${meta.lastChapterTitle || '结尾'}\n${result.state}` : '', keys: [], constant: true },
            ];
            if ($('[data-style]').checked) {
                specs.push({ title: STYLE_TITLE, content: `文风要点：${result.style || '（模型没给，可自己补）'}\n\n原文节选（只用来模仿语感和节奏，不要照抄情节）：\n${meta.styleSample}`, keys: [], constant: true });
            }
            renderBookRows(specs);
            bookStatus.textContent = `已生成 ${rows.length} 条，可修改；清空某条就跳过它。`;
            await persistResults();
        } catch (error) {
            bookStatus.textContent = bookRaw.hint(error.message || '生成失败，请重试。');
        } finally {
            building = false;
            refresh();
        }
    });

    buttons.extract.addEventListener('click', async () => {
        extracting = true;
        refresh();
        borrowStatus.textContent = '正在从整理资料里提取设定…';
        borrowRaw.clear();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const { parts, archive } = await material();
            const options = { keepCast: $('[data-keep-cast]').checked, withStyle: $('[data-borrow-style]').checked };
            const raw = await runTask(context, 'buildBook', { promptId: 'borrowBuild',
                system: borrowInstructions(options),
                user: composeBorrowMaterial({ title: job.title, archive, parts, outline: job.outline }),
                format: '按系统说明里的分节输出，每节标题单独一行、用【】括起来，不要任何其他文字。',
                markers: ['【核心机制】', '【世界规则】'],
                onRaw: borrowRaw.capture(),
            });
            assertWritingChat(chat, getContext());
            const result = parseBorrow(raw, options);
            settingField.value = result.setting;
            extracted = { ...options, names: result.names, style: options.withStyle ? result.style : '' };
            job.purpose = 'borrow';
            await persistResults();
            showLeak();
            borrowStatus.textContent = '已提取。可以先在框里删改，然后点「填进输入框」。';
        } catch (error) {
            borrowStatus.textContent = borrowRaw.hint(error.message || '提取失败，请重试。');
        } finally {
            extracting = false;
            refresh();
        }
    });

    buttons.insert.addEventListener('click', async () => {
        const setting = settingField.value.trim();
        if (!setting) return;
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const volume = readVolume(context);
            // 素材要进的是一个还没开始的开书讨论：已经绑了作品、或者是续写 / 卷对话，填进去会把两本书混在一个对话里
            if (context.chatMetadata?.[METADATA_KEY] || volume.role || volume.continuation || volume.volume !== null || volume.cards.length) {
                throw new Error('这个对话已经属于某部作品了。请新开一个对话，再打开这里点「填进输入框」（补档进度还在，不用重跑）。');
            }
            const options = extracted ?? { keepCast: false, withStyle: false, names: [], style: '' };
            await writeVolume(context, {
                ...volume,
                borrowed: {
                    title: job.title,
                    names: options.keepCast ? [] : options.names,
                    style: options.withStyle ? options.style : '',
                    styleSample: options.withStyle ? meta?.styleSample ?? '' : '',
                },
            });
            const message = borrowMessage(job.title, setting);
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            await onInsert?.(message, { cursorAt: firstBlank(message) });
            notice('设定素材已填进输入框：在【新的题材与风格】下写上你的方向再发送。之后可用输入框上方「规划提示词」里的「设定改造」。', 'success');
        } catch (error) {
            borrowStatus.textContent = error.message || '填进输入框失败。';
        }
    });

    /**
     * 改写原作：各段大纲拼成底稿。太长时相邻几段并成一组、一组一次请求压缩（讨论时每次都要附上底稿，落修改时也要整份发出去）。
     * 一组失败就整个停下，界面上的旧底稿不动：拼了一半的底稿缺几段，讨论时模型会以为原作就是这样
     */
    buttons.draft.addEventListener('click', async () => {
        drafting = true;
        refresh();
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const { parts, archive } = await material();
            const groups = adaptGroups(parts);
            let pieces = parts;
            if (groups) {
                pieces = [];
                for (const [i, group] of groups.entries()) {
                    adaptStatus.textContent = `各段大纲加起来太长，分 ${groups.length} 组压缩：正在压第 ${i + 1} 组（${group.range}）…`;
                    const outline = String(await runTask(getContext(), 'buildBook', { promptId: 'adaptDraft',
                        system: adaptCompressInstructions(group.target),
                        user: adaptCompressRequest(job.title, group),
                        format: '只输出整理结果，不要任何其他文字。',
                    })).trim();
                    assertWritingChat(chat, getContext());
                    if (!outline) throw new Error(`压第 ${i + 1} 组时模型回了空。再点一次「生成原作大纲」重试，或者在上面换个模型。`);
                    pieces.push({ range: group.range, outline });
                }
            }
            draftField.value = assembleAdaptDraft({ title: job.title, parts: pieces, archive });
            job.purpose = 'adapt';
            await persistResults();
            adaptStatus.textContent = `已生成，约 ${wan([...draftField.value].length)} 字${groups ? `（压缩成 ${groups.length} 节）` : ''}。可以先在框里删改，然后点「存进对话」。`;
        } catch (error) {
            adaptStatus.textContent = error.message || '生成失败，请重试。';
        } finally {
            drafting = false;
            refresh();
        }
    });

    // 存成和「导入已有大纲」一样的底稿（volume.draft），多一个 adapt 标记：讨论用改写模板、建书时多问一句保留不保留原作前面一段
    buttons['save-draft'].addEventListener('click', async () => {
        const text = draftField.value.trim();
        if (!text) return;
        try {
            const context = getContext();
            assertWritingChat(chat, context);
            const volume = readVolume(context);
            // 和导入大纲一样只进「还不属于任何作品」的对话：底稿会和那边的数据混在一起
            if (context.chatMetadata?.[METADATA_KEY] || volume.role || volume.continuation || volume.borrowed || volume.volume !== null || volume.cards.length) {
                throw new Error('这个对话已经属于某部作品了。请新开一个对话，再打开这里点「存进对话」（补档进度和生成的大纲都还在，不用重跑）。');
            }
            await writeVolume(context, {
                ...volume,
                draft: { title: job.title, text, source: `${job.title}（补档整理）`, importedAt: Date.now(), adapt: { title: job.title } },
                // 新建世界书弹窗里按旧底稿生成的中间结果一起清掉（见 newbook-state.js）
                newBook: null,
            });
            const message = adaptMessage(job.title);
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            await onInsert?.(message, { cursorAt: firstBlank(message) });
            notice('原作大纲已存进这个对话。在【想怎么改】下写上你的想法再发送；输入框上方「规划提示词」有改写专用的几步，聊定后点「新建小说世界书」。', 'success');
        } catch (error) {
            adaptStatus.textContent = error.message || '存进对话失败。';
        }
    });
    draftField.addEventListener('input', () => {
        refresh();
        scheduleResults();
    });

    buttons.create.addEventListener('click', async () => {
        saving = true;
        refresh();
        bookStatus.textContent = '正在保存世界书和对话绑定…';
        try {
            if (!savedName) {
                const entries = rows.map(({ spec, field }) => ({ ...spec, content: field.value.trim() })).filter(entry => entry.content);
                savedName = await createNovelBook(getContext, chat, titleInput.value.trim() || job.title, entries);
            }
            const point = meta;
            // 这个对话从此是续写讨论对话：记下原作接到哪，「开续写卷」时用。
            // 卷数据和绑书一起写、只存一次（见 bindBook 的 extra），改名前也不用再存
            await bindBook(getContext, chat, savedName, { [VOLUME_KEY]: {
                ...readVolume(getContext()),
                role: 'discussion',
                continuation: {
                    title: job.title,
                    lastVolume: point.lastVolume,
                    // 每卷章号重编的书，新的一卷从第 1 章编：接着上一章的章号（比如第 13 章）和原作的编法对不上。
                    // 0 = 新卷进度从零算，排纲指令不加【章号】，模型从第 1 章排（和「规划后续卷」开的卷一样）
                    lastChapter: point.renumbered ? 0 : point.lastChapterNumber,
                    ...(point.renumbered ? { renumbered: true } : {}),
                    lastChapterTitle: point.lastChapterTitle || '',
                    ending: point.ending,
                    planned: false,
                },
            } });
            // 先停掉还没存的第三步结果：不然清完进度它又把进度写回去
            clearTimeout(resultsTimer);
            resultsTimer = null;
            await clearJob(job.hash);
            // 进度已经清掉：记下来，关弹窗时 persistResults 就不会把它写回去（job 本身留着，「重试绑定」还要用书名）
            jobCleared = true;
            const renameNote = await nameCurrentChat(getContext, { book: savedName, kind: 'continuation' }, { saved: true });
            notice(`已创建「${savedName}」并绑定当前对话。在这里和 AI 讨论续写方向，然后点面板上的「整理续写方向」。${renameNote}`, renameNote ? 'warning' : 'success');
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            bookStatus.textContent = savedName ? `世界书「${savedName}」已保存。${error.message}` : error.message || '保存失败。';
        } finally {
            saving = false;
            refresh();
            if (savedName) void getContext().updateWorldInfoList().catch(() => {});
        }
    });

    // 有上次没跑完的补档就列出来，点一下接回（原文存在浏览器里，不用重新选文件）
    const pending = await unfinishedJobs();
    if (pending.length) {
        const box = $('[data-resume]');
        box.className = 'novel-workflow-section';
        // 收在折叠块里：选了文件以后这一串就用不上了，摊开着会把第一步顶到一屏以外（手机上尤其）
        const fold = el('details', 'novel-workflow-saved');
        fold.open = true;
        fold.append(el('summary', '', `保存的补档（${pending.length} 份）`));
        box.append(fold);
        for (const saved of pending) {
            const row = el('div', 'novel-workflow-saved-row');
            const done = saved.chunks.filter(c => c.status === 'done').length;
            // 借设定、改写生成完不清进度（想重新提取、重新生成原作大纲不用再补一遍档），所以这里也会有补完的
            const finished = done === saved.chunks.length;
            const resume = el('button', 'menu_button', finished ? '打开' : '接着跑');
            resume.type = 'button';
            resume.addEventListener('click', () => void resumeJob(saved));
            const drop = el('button', 'menu_button', '丢弃');
            drop.type = 'button';
            drop.addEventListener('click', async () => {
                if (job?.hash === saved.hash) return;
                await clearJob(saved.hash);
                row.remove();
                resumeRows = resumeRows.filter(item => item.drop !== drop);
            });
            resumeRows.push({ hash: saved.hash, drop });
            row.append(el('span', '', `《${saved.title}》方式 ${saved.mode} · ${finished ? '已补完' : `${done}/${saved.chunks.length} 段`}${{ borrow: ' · 借设定', adapt: ' · 改写' }[saved.purpose] ?? ''}`), resume, drop);
            fold.append(row);
        }
    }

    if (preset?.purpose) {
        root.querySelector(`input[name="nww-purpose"][value="${['adapt', 'borrow'].includes(preset.purpose) ? preset.purpose : 'continue'}"]`).checked = true;
        wasAdapt = adapting();
    }
    if (preset?.text) {
        if (preset.title) titleInput.value = preset.title;
        fullText = String(preset.text).replace(/\r\n?/g, '\n');
        fullCharset = preset.charset ?? '';
        await useText({ keepPurpose: true });
    }
    refresh();
    await popup.show();
    // 认章节的缓存里留着整本原文，弹窗关了就放掉
    forgetChapters();
}

/** 续写讨论之后：把讨论里定下的续写方向整理成全书总纲，写进世界书。 */
export async function showPlanDialog({ getContext, notice, target }) {
    const context = getContext();
    // 消息上的附件要另外取内容拼进讨论记录，见 attachments.js
    const attached = await loadAttachments(context);
    const transcript = discussionTranscript(context.chat, message => messageText(context, message), { files: attached.files });
    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>整理续写方向</h3>
        <p class="novel-workflow-hint">AI 通读本对话里关于续写的讨论，把定下的方向整理成续写部分的全书总纲（按卷），写进世界书的「全书总纲」条目。之后排纲时会自动调出它。</p>
        <div class="novel-workflow-actions">
            <button data-run type="button" class="menu_button">整理</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>
        <label>续写总纲 <span class="novel-workflow-hint">可直接修改</span><textarea data-plan class="text_pole" rows="10"></textarea></label>
        <div class="novel-workflow-actions"><button data-save type="button" class="menu_button" disabled>写入全书总纲</button></div>`;
    const status = root.querySelector('[data-status]');
    const plan = root.querySelector('[data-plan]');
    const runButton = root.querySelector('[data-run]');
    const saveButton = root.querySelector('[data-save]');
    status.textContent = transcript.count ? `本对话 ${transcript.count} 条讨论。${attachmentNote(attached)}` : '本对话还没有讨论内容：先和 AI 聊聊想怎么续写。';
    runButton.disabled = !transcript.count;
    let before = null;
    let busy = false;
    // 这次整理时讨论有几条、总纲的指纹，和框里的文字一起存，关掉弹窗再打开接着用
    let generated = null;
    const keeper = createKeeper({
        getContext, kind: 'continuePlan', busy: () => busy,
        collect: () => generated && plan.value.trim() ? { ...generated, text: plan.value } : null,
    });
    const lock = value => {
        busy = value;
        runButton.disabled = busy || !transcript.count;
        plan.disabled = busy;
        saveButton.disabled = busy || !plan.value.trim();
    };
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    plan.addEventListener('input', () => { saveButton.disabled = !plan.value.trim(); });

    runButton.addEventListener('click', () => void keeper.run(async () => {
        lock(true);
        status.textContent = '正在整理续写方向…';
        try {
            const live = getContext();
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            before = findOutlineEntry(book)?.content ?? '';
            plan.value = await runTask(live, 'buildBook', { promptId: 'continuePlan',
                system: PLAN_INSTRUCTIONS,
                user: JSON.stringify({ 讨论记录: transcript.text, 现有总纲: before.startsWith(OUTLINE_PREFIX) ? before.slice(OUTLINE_PREFIX.length) : before }),
                format: '只输出按卷整理的续写总纲正文。',
            });
            generated = { count: transcript.count, outlineKey: sourceKey(before) };
            status.textContent = '核对后写入。';
            await keeper.save();
            return '';
        } catch (error) {
            return status.textContent = error.message || '整理失败。';
        } finally {
            lock(false);
        }
    }));

    async function restore(saved) {
        const book = await readBook(getContext(), target.name);
        before = findOutlineEntry(book)?.content ?? '';
        plan.value = String(saved.text ?? '');
        generated = { count: saved.count, outlineKey: saved.outlineKey };
        const notes = [`已恢复上次关闭前的结果（${savedTime(saved)}），没有重新请求`];
        if (saved.count !== transcript.count) notes.push('之后讨论又有变化，新定下的内容要重新点「整理」才会算进来');
        if (saved.outlineKey !== sourceKey(before)) notes.push('全书总纲在整理之后被改过，写入会用下面的内容整份换掉它，先核对');
        status.textContent = `${notes.join('；')}。核对后写入。`;
        status.dataset.tone = notes.length > 1 ? 'warn' : '';
    }

    saveButton.addEventListener('click', async () => {
        saveButton.disabled = true;
        try {
            const live = getContext();
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            const content = `${OUTLINE_PREFIX}${plan.value.trim()}`;
            let entry = findOutlineEntry(book);
            if (entry && before !== null && entry.content !== before) throw new Error('全书总纲在整理之后被改过，请重新整理。');
            if (!entry) {
                entry = createWorldInfoEntry('', book);
                if (!entry) throw new Error('无法创建全书总纲条目。');
            }
            fillOutlineEntry(entry, content);
            setWIOriginalDataValue(book, entry.uid, 'content', content);
            await worldRequest(live, 'edit', { name: target.name, data: book });
            worldInfoCache.set(target.name, book);
            try {
                live.reloadWorldInfoEditor(target.name);
                await live.eventSource.emit(live.eventTypes.WORLDINFO_UPDATED, target.name, book);
            } catch { /* 界面刷新失败不影响已保存的内容 */ }
            // 写回了就清掉存着的结果：写卷数据会一起保存，不写卷数据的单独存一次
            const volume = readVolume(getContext());
            if (volume.continuation) {
                keeper.drop();
                await writeVolume(getContext(), { ...volume, continuation: { ...volume.continuation, planned: true } });
            } else await keeper.clear();
            notice('续写方向已写进全书总纲。下一步点「开续写卷」。', 'success');
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '写入失败。';
            saveButton.disabled = false;
        }
    });

    void keeper.open({ lock, note: text => { status.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}
