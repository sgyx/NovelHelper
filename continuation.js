// 续写已有小说：导入原作 → 补档（方式 A 全书逐段 / 方式 B 现成大纲 + 最后几章）→ 生成作品世界书。
// 补完之后这个对话就是「续写讨论对话」：和 AI 定续写方向 → 整理成总纲 → 开续写卷，接回正常的写作循环。
import { createWorldInfoEntry, setWIOriginalDataValue, worldInfoCache, METADATA_KEY } from './st-api.js';
import { FORK_REF_KEY, FORK_REF_TITLE, OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE, RECAP_TITLE, STATE_TITLE, STYLE_TITLE } from './constants.js';
import { assertWritingChat, bindBook, createNovelBook, nameCurrentChat } from './book-workflow.js';
import { activeChat, assertSameChat, readBook, worldRequest } from './world-state.js';
import { ABORT_NAME, findProfile, runTask } from './llm.js';
import { buildRoutePicker } from './route-picker.js';
import { END_RULE, takeEnd } from './endmark.js';
import { getLimit, getRoute, getSettings } from './settings.js';
import { readVolume, writeVolume } from './volume.js';
import { firstBlank } from './plan-prompts.js';
import { messageText } from './textfilter.js';
import { discussionTranscript } from './discussion.js';
import { attachmentNote, loadAttachments } from './attachments.js';
import { findOutlineEntry } from './volume-close.js';
import {
    CHUNK_INSTRUCTIONS, DEFAULT_CHUNK, MARK_ARCHIVE, MARK_OUTLINE, MIN_CHUNK, PLAN_INSTRUCTIONS, bookInfo, chunkCharsForCap, composeChunkBody,
    composeMaterial, continueBuildInstructions, decode, doubtsOf, hashText, isTooLongError, learnCap, makeChunks,
    isBlockedError, isGenericError, parseContinuation, cutAt, cutChoices, seedArchive, splitReply, tailStart, archiveForChunk,
    borrowInstructions, borrowMessage, composeBorrowMaterial, leakedNames, parseBorrow,
    FORK_AFTER_MAX, FORK_PLAN_NOTE, cutChoiceAt, forkAfterInstructions, forkAfterText, forkMessage, forkParts, searchOutlines,
    findChapters, forkOutlineInstructions, forkRefContent,
} from './chunking.js';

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

const CUT_HINT = '只想接着前面某处写、后面的原文完全不用时填：章号、章名里的字、全书百分比（如 43.5%），或者粘贴一句原文。截在那一章的末尾，之后的原文当作没有，补档到这里为止。想参考原作后面的剧情来改，用上面的「从中间改走向」。不填就是全书';
// 改走向 + 方式 B：没有各段大纲可搜，分岔点要在补档之前定，「只用到哪里」这一栏就是分岔点
// 搜到的一段里列出来的章数上限：一段 6 万字一般二三十章，再多就在输入框里填
const FORK_CHAPTER_LIST = 60;
const FORK_CUT_HINT = '方式 B 先定分岔点，只补它之前的几章：填章号、章名里的字、全书百分比（如 43.5%），或者粘贴一句原文，截在那一章的末尾。之后的原作走向从你贴的大纲里摘。必填';

const INTRO = {
    continue: '把原作补档成「写到这里」的状态：作品世界书的设定和人物条目、前情提要、截至原作结尾的剧情状态、原作文风样本和结尾原文。补完后这个对话就是续写讨论对话：和 AI 定好续写方向，点「整理续写方向」写进总纲，再「开续写卷」，之后和正常写作完全一样。',
    fork: '从原作中间某处起改走向（改结局、某件大事换个结果、后面另起炉灶）：先补档再定分岔点（方式 A 读全书，补完后能在各段大纲里搜想改的事；方式 B 先定分岔点、只补它之前的几章，便宜）。世界书里的人物、前情、剧情状态都写到分岔点为止；原作在分岔点之后怎么写的，整理成参考素材填进输入框，在这个对话里逐项定保留、改造还是删掉（输入框上方「规划提示词」有专用的几步），再「整理续写方向」写进总纲、「开续写卷」从分岔点接着写。分岔点之后全部重新写，照原作保留的部分情节跟着原作，文字不会一样。',
    borrow: '只借原作的世界设定写一本新书：补档后提取设定，填进输入框。提取出来的只是素材，在这个对话里按你的新题材改造、重新设计人物和主线（输入框上方「规划提示词」第一项就是「设定改造」），定下来后走「新建小说世界书」，和开新书一样从第一卷第一章写起，不带原作的人物、前情和结尾。',
};

/**
 * onInsert(text, { cursorAt })：借设定时把素材填进输入框（index.js 的 insertMain）。
 * preset：从改编原作转过来时带的 { purpose, title, text, charset }：用途选好、书直接载入，不用再选一遍文件。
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
            <div class="novel-workflow-route-row">这次要：
                <label><input type="radio" name="nww-purpose" value="continue" checked> 续写原作</label>
                <label><input type="radio" name="nww-purpose" value="fork"> 从中间改走向</label>
                <label><input type="radio" name="nww-purpose" value="borrow"> 只借设定开新书</label>
            </div>
            <label>书名<input data-title class="text_pole"></label>
            <div class="novel-workflow-route-row">原作 txt<button data-pick-file type="button" class="menu_button">选择 txt 文件…</button><input data-file type="file" accept=".txt,text/plain" hidden></div>
            <label data-cut-row class="novel-workflow-route-row"><span data-cut-lead>只用到</span><input data-cut class="text_pole novel-workflow-grow" placeholder="全书">为止
                <span data-cut-hint class="novel-workflow-hint">${CUT_HINT}</span></label>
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
                <label class="novel-workflow-route-row">补最后几章<input data-tail class="text_pole" type="number" min="1" step="1" value="10"></label>
            </div>
            <span data-fork-mode-hint class="novel-workflow-hint" hidden>改走向用方式 A：读全书，补完后在第三步定分岔点（可以在各段大纲里搜想改的事），原作此后的走向从各段大纲整理。用方式 B：先在第一步填分岔点，只补它之前的几章，便宜得多；原作此后的走向从你贴的大纲里摘，换分岔点要另补一份。</span>
            <span data-borrow-mode-hint class="novel-workflow-hint" hidden>只借设定时方式 B 一般够用：现成大纲里通常已经有设定，最后几章补准就行。方式 A 要把全书读一遍。</span>
            <label class="novel-workflow-route-row">每段正文最多<input data-size class="text_pole" type="number" min="${MIN_CHUNK}" step="5000">字
                <span data-size-hint class="novel-workflow-hint"></span></label>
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
            <div data-fork-box hidden>
                <p data-fork-lead class="novel-workflow-hint">先定分岔点：原作用到哪里为止，之后的全部重新写。记不清想改的事在哪发生，先在各段大纲里搜人名、事件。</p>
                <div data-fork-search-row class="novel-workflow-route-row">在各段大纲里搜<input data-fork-search class="text_pole novel-workflow-grow" placeholder="人名、事件，几个词用空格隔开"><button data-fork-find type="button" class="menu_button">搜</button></div>
                <div data-fork-hits></div>
                <label data-fork-pick-row class="novel-workflow-route-row">分岔点：原作用到<input data-fork class="text_pole novel-workflow-grow" placeholder="章号、章名里的字、百分比或一句原文">为止</label>
                <div data-fork-list class="novel-workflow-actions" hidden></div>
                <span data-fork-info class="novel-workflow-hint"></span>
                <label data-fork-after-box hidden>原作此后的走向 <span class="novel-workflow-hint">「生成条目」时一起整理，可以先在这里删改。「创建并绑定」后填进输入框当讨论素材，也存进世界书的「原作后文参考」：以后每卷排纲时调出来参考，写正文时不发</span>
                    <textarea data-fork-after class="text_pole" rows="8"></textarea></label>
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
                <button data-download-front type="button" class="menu_button" hidden title="原文截到分岔点。新写的各卷之后按卷导出，接在它后面读">下载前半本原文</button>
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
    const buttons = Object.fromEntries(['start', 'pause', 'accept', 'rerun', 'restart', 'build', 'download', 'create', 'extract', 'insert'].map(name => [name, $(`[data-${name}]`)]));
    const preview = $('[data-preview]');
    const bookStatus = $('[data-book-status]');
    const settingField = $('[data-setting]');
    const leakLine = $('[data-leak]');
    const borrowStatus = $('[data-borrow-status]');
    const forkInput = $('[data-fork]');
    const forkSearch = $('[data-fork-search]');
    const forkFind = $('[data-fork-find]');
    const forkHits = $('[data-fork-hits]');
    const forkInfo = $('[data-fork-info]');
    const forkAfterField = $('[data-fork-after]');
    const downloadFront = $('[data-download-front]');
    // 逐段整理的模型跑的时候也能换：每段发请求时才读设置，换了从下一段起生效。
    // 常见用法是某一段被一个模型拦了，换个模型重跑这一段，跑完再换回来。
    const chunkPicker = buildRoutePicker(getContext, ['continueChunk'], { onChange: () => sizeDefault() });
    chunkPicker.root.title = '跑的时候也能换，从下一段起生效；想让正在跑的这一段也换，先点「暂停」再继续。';
    sizeInput.closest('label').before(chunkPicker.root);
    // 生成条目和提取设定都用「生成作品世界书」那一项，模型选择放在第三步标题下，两种用途共用
    const buildPicker = buildRoutePicker(getContext, ['buildBook'], { busy: () => running || extracting });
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
    // 改走向的分岔点：forkPick 是现在用的那一处（{ end, title, percent }）；forkIndex 是对得上几处时作者挑的第几处。
    // forkHint 是「分岔在这一段之前」点出来的、或者上次存下的那一处：按它的 query 填回输入框时，落回同一处
    let forkPick = null;
    let forkIndex = null;
    let forkHint = null;
    // 条目和「原作此后的走向」是按哪一处生成的：分岔点改了以后不能拿旧条目去建书
    let forkBuilt = null;
    // 分岔点落在某一段中间时，补读那一段开头到分岔点的结果（多花了一次请求，存下来不重读）
    let forkGap = null;

    const mode = () => root.querySelector('input[name="nww-mode"]:checked').value;
    const purpose = () => root.querySelector('input[name="nww-purpose"]:checked').value;
    const forking = () => purpose() === 'fork';
    const { Popup, POPUP_TYPE, POPUP_RESULT } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        // 补档跑到一半关掉弹窗，正在等的那一段回来后没人接，所以先要求暂停。进度已存，之后能接着跑。
        onClosing: () => {
            if (running) notice('补档正在进行，请先点「暂停」（进度会保存，下次打开接着跑）。', 'warning');
            // 生成条目 / 提取设定的请求还没回来就关掉：结果会写到已经关掉的弹窗上，钱白花
            else if (building || extracting) notice(`正在${building ? '生成条目' : '提取设定'}，等它回来再关（结果会保存，下次打开还在）。`, 'warning');
            const closing = !running && !saving && !building && !extracting;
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
        const fork = forking();
        const forkB = fork && mode() === 'B';
        // 改走向：分岔点没定时不能生成；分岔点改过以后旧条目不能拿去建书
        const forkBlocked = fork && !forkPick;
        const forkStale = fork && !savedName && (!forkBuilt || forkBuilt.end !== forkPick?.end);
        // 反过来也不行：按分岔点生成的条目（截至分岔点），切回续写后不能拿去建续写的书（接续点是原作结尾）
        const builtForFork = !fork && !savedName && Boolean(forkBuilt) && rows.length > 0;
        buttons.build.disabled = running || building || !finished || Boolean(savedName) || forkBlocked;
        buttons.download.disabled = !finished;
        buttons.create.disabled = running || saving || building || forkStale || builtForFork || (!savedName && !rows.some(row => row.field.value.trim()));
        buttons.create.title = builtForFork ? '下面的条目是按改走向的分岔点生成的。续写原作要先重新点「生成条目」'
            : forkStale && rows.length ? (forkBuilt ? '分岔点改过了，先重新点「生成条目」' : '下面的条目是续写原作用的（截至原作结尾）。改走向要先重新点「生成条目」') : '';
        buttons.create.textContent = savedName ? '重试绑定' : '创建并绑定';
        // 借设定和续写共用补档；第三步按用途换内容。已经建了续写世界书就不许再切到借设定（这个对话已经是续写讨论了）
        const borrow = purpose() === 'borrow';
        for (const radio of root.querySelectorAll('input[name="nww-purpose"]')) radio.disabled = running || saving || extracting || building || Boolean(savedName);
        $('[data-heading]').textContent = borrow ? '只借设定开新书' : fork ? '从中间改走向' : '续写已有小说';
        $('[data-intro]').textContent = INTRO[purpose()] ?? INTRO.continue;
        $('[data-step3]').textContent = borrow ? '第三步：提取设定' : fork ? '第三步：定分岔点，生成作品世界书' : '第三步：生成作品世界书';
        $('[data-continue-box]').hidden = borrow;
        $('[data-borrow-box]').hidden = !borrow;
        $('[data-borrow-mode-hint]').hidden = !borrow || hasJob;
        // 改走向方式 A 读全书：「只用到哪里」不用（分岔点在补档之后选，补档读的是整本）。
        // 方式 B 没有各段大纲可搜，分岔点只能在补档之前定：这一栏改叫分岔点，补档补的是它之前的几章
        $('[data-cut-row]').hidden = fork && !forkB;
        if (fork && !forkB) $('[data-cut-list]').hidden = true;
        $('[data-cut-lead]').textContent = forkB ? '分岔点：原作用到' : '只用到';
        $('[data-cut-hint]').textContent = forkB ? FORK_CUT_HINT : CUT_HINT;
        $('[data-fork-box]').hidden = !fork;
        $('[data-fork-mode-hint]').hidden = !fork || hasJob;
        $('[data-fork-lead]').hidden = $('[data-fork-search-row]').hidden = $('[data-fork-pick-row]').hidden = forkB;
        if (forkB) $('[data-fork-list]').hidden = true;
        forkInput.disabled = running || building || saving || Boolean(savedName) || !text;
        forkSearch.disabled = forkFind.disabled = !hasJob || !doneParts().length;
        forkAfterField.readOnly = building;
        $('[data-fork-after-box]').hidden = !forkAfterField.value.trim();
        downloadFront.hidden = !fork;
        downloadFront.disabled = !forkPick || !text;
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

    async function renderParts() {
        const list = $('[data-parts-list]');
        list.replaceChildren();
        $('[data-parts]').hidden = !job;
        if (!job) return;
        for (const chunk of job.chunks) {
            const rec = await store().getItem(chunkKey(job.hash, chunk.idx));
            const item = el('details');
            const mark = { done: '✓', suspect: '？', failed: '✗', pending: '…' }[chunk.status] ?? '…';
            item.append(el('summary', '', `${mark} 第 ${chunk.idx}/${job.chunks.length} 段 · ${chunk.range} · ${wan(chunk.chars)} 字${chunk.note ? ` · ${chunk.note}` : ''}`));
            if (rec) item.append(el('pre', 'novel-workflow-diff', rec.split ? `${MARK_OUTLINE}\n${rec.split.outline}\n\n${MARK_ARCHIVE}\n${rec.split.archive}` : rec.text));
            list.append(item);
        }
    }

    async function saveJob() {
        job.updatedAt = Date.now();
        await store().setItem(jobKey(job.hash), job);
    }

    /**
     * 把一份进度的选项填回表单（方式、用途、大纲、尾章数、书名、字数），选文件命中进度和从列表接回都用它。
     * keepPurpose：作者这次已经选了用途（改走向、借设定，或者正在改截法）时不按进度改回去 ——
     * 同一本书三种用途共用一份补档，进度里记的只是上次用的那种
     */
    function applyJobToForm(saved, { keepPurpose = false } = {}) {
        titleInput.value = saved.title;
        root.querySelector(`input[name="nww-mode"][value="${saved.mode}"]`).checked = true;
        if (!keepPurpose) root.querySelector(`input[name="nww-purpose"][value="${['borrow', 'fork'].includes(saved.purpose) ? saved.purpose : 'continue'}"]`).checked = true;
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
            fork: forkState(),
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

    /** 改走向这一份要存的：分岔点（填的那句话和落到的位置）、按哪一处生成的、补读的那一截、原作此后的走向 */
    function forkState() {
        const query = forkInput.value.trim();
        if (!query && !forkBuilt && !forkAfterField.value.trim()) return null;
        return {
            query, end: forkPick?.end ?? 0, title: forkPick?.title ?? '', percent: forkPick?.percent ?? 0,
            built: forkBuilt, gap: forkGap, after: forkAfterField.value,
        };
    }

    function restoreResults(saved) {
        // 先清掉界面上别的进度留下的结果，免得接回 B 书时还显示 A 书生成的条目
        rows = [];
        preview.replaceChildren();
        settingField.value = '';
        extracted = null;
        showLeak();
        const fork = saved.results?.fork;
        forkInput.value = fork?.query ?? '';
        forkHint = fork?.end ? { query: fork.query, end: fork.end, title: fork.title, percent: fork.percent } : null;
        forkIndex = null;
        forkBuilt = fork?.built ?? null;
        forkGap = fork?.gap ?? null;
        forkAfterField.value = fork?.after ?? '';
        forkHits.replaceChildren();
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
        if (saved.purpose === 'fork' && saved.mode === 'B') return `分岔点：「${saved.cutTitle || saved.cut}」，只补了它之前的几章。`;
        if (saved.cutTitle) return `只用到「${saved.cutTitle}」。`;
        return /^\d+$/.test(String(saved.cut)) ? `只用到第${saved.cut}章。` : `只用到「${saved.cut}」那里。`;
    }

    /** 对得上好几处时列出来，点哪一处就用哪一处（「只用到哪里」和分岔点共用） */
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
     * 按分岔点输入框定 forkPick。和「只用到哪里」同一套认法（章号、章名、百分比、一句原文），截在那一章末尾。
     * 不截原文：补档读的是整本，分岔点只决定生成条目时取到哪一段的档案、之后的大纲当参考。
     */
    function useFork() {
        const query = forkInput.value.trim();
        forkPick = null;
        let choices = [];
        let error = '';
        let index = 0;
        if (mode() === 'B') {
            // 方式 B：分岔点就是第一步截到的地方（text 已经截在那里），补档只补了它之前的几章
            const end = cutPick?.end ?? job?.cutEnd ?? 0;
            if (text && end) forkPick = { end: text.length, at: text.length - 1, how: 'cut', title: cutPick?.title || job?.cutTitle || meta?.lastChapterTitle || '', percent: cutPick?.percent ?? job?.cutPercent ?? 100 };
        } else if (query && text) {
            ({ choices, error = '' } = cutChoices(text, query));
            // 「分岔在这一段之前」点出来的那一处，输入框里填的是那一章的标题：标题在书里重复、或者认不出章节时，
            // 按标题找不回那一处，所以把它本身放进候选
            if (forkHint?.query === query && forkHint.end <= text.length) {
                if (!choices.some(choice => choice.end === forkHint.end)) choices = [{ ...forkHint, at: forkHint.end - 1, how: 'position' }, ...choices];
                if (forkIndex === null) forkIndex = choices.findIndex(choice => choice.end === forkHint.end);
            }
            if (choices.length) {
                index = Math.min(forkIndex ?? 0, choices.length - 1);
                forkPick = choices[index];
            }
        }
        renderChoices($('[data-fork-list]'), choices, index, i => {
            forkIndex = i;
            forkHint = { query, ...choices[i] };
            useFork();
            scheduleResults();
        });
        showForkInfo(error);
        refresh();
    }

    /** 分岔点那一行说明：在哪、前后各多少字、要不要补读一截、条目是不是按这一处生成的 */
    function showForkInfo(error = '') {
        forkInfo.dataset.tone = '';
        if (mode() === 'B') {
            if (!forkPick) {
                forkInfo.dataset.tone = 'warn';
                forkInfo.textContent = '方式 B 要先在第一步填分岔点（只补它之前的几章）。';
                return;
            }
            const total = fullText.length || job?.fullChars || 0;
            const rest = total > text.length ? `之后约 ${wan(total - text.length)} 字全部重新写` : '之后的全部重新写';
            forkInfo.textContent = `分岔在「${forkPick.title}」（全书 ${forkPick.percent}%）：之前的做成世界书（档案 = 你贴的大纲 + 补的最后几章），${rest}。`
                + '原作此后的走向从你贴的大纲里摘，「生成条目」时多一次请求。要换分岔点，改第一步的「分岔点」：那是另一份补档。'
                + (forkBuilt && forkBuilt.end !== forkPick.end && !savedName ? `下面的条目是按「${forkBuilt.title}」生成的，要重新点「生成条目」。` : '');
            return;
        }
        if (!forkInput.value.trim()) {
            forkInfo.textContent = job && job.chunks.every(c => c.status === 'done') ? '还没定分岔点。' : '可以先定分岔点，补档完成后才能生成条目。';
            return;
        }
        if (!forkPick) {
            forkInfo.dataset.tone = 'warn';
            forkInfo.textContent = error;
            return;
        }
        const rest = text.length - forkPick.end;
        const notes = [`分岔在「${forkPick.title}」（全书 ${forkPick.percent}%）：之前的 ${wan(forkPick.end)} 字做成世界书，之后约 ${wan(rest)} 字全部重新写。`];
        if (rest < 1000) notes.push('这里差不多就是全书结尾：只是接着写的话，用「续写原作」就行。');
        else if (forkPick.percent < 10) notes.push('分岔点很靠前：后面几乎都要重写，人物和设定也还没铺开，也可以考虑「只借设定开新书」。');
        if (job) {
            const { straddle } = forkParts(job.chunks, forkPick.end);
            const cached = forkGap?.end === forkPick.end;
            if (straddle) notes.push(`分岔点落在第 ${straddle.idx} 段中间：生成条目时把这一段开头到分岔点的 ${wan(forkPick.end - straddle.start)} 字补读一遍${cached ? '（已经补读过）' : '（多一次请求）'}。`);
        }
        if (forkBuilt && forkBuilt.end !== forkPick.end && !savedName) {
            forkInfo.dataset.tone = 'warn';
            notes.push(`下面的条目是按「${forkBuilt.title}」生成的，分岔点改了，要重新点「生成条目」。`);
        }
        forkInfo.textContent = notes.join('');
    }

    /**
     * 点出来的分岔点（「分岔在这一段之前」、段里的某一章）：截在 at 所在那一章的末尾。
     * 段前：传段首前一个字，截到上一章末尾，正好是段的边界，不用补读
     */
    function forkAt(at) {
        const choice = cutChoiceAt(text, at);
        if (!choice) return;
        forkInput.value = choice.title;
        forkHint = { query: choice.title, end: choice.end, title: choice.title, percent: choice.percent };
        forkIndex = null;
        useFork();
        scheduleResults();
        forkInput.scrollIntoView({ block: 'center' });
    }

    async function findInOutlines() {
        const query = forkSearch.value.trim();
        forkHits.replaceChildren();
        if (!query || !job) return;
        const parts = await readParts({ partial: true });
        const hits = searchOutlines(parts, query);
        // 只认正文章节（卷标题不算）。几百万字的书认一遍一百多毫秒，一次搜索认一次
        const chapters = findChapters(text).filter(c => c.volume === null);
        if (!hits.length) {
            forkHits.append(el('p', 'novel-workflow-hint', `${parts.length} 段大纲里都没找到。换个叫法（人名的别称、事件里的关键物件）再搜，或者直接在下面填章号、章名、百分比。`));
            return;
        }
        forkHits.append(el('p', 'novel-workflow-hint', `${hits.length} 段的大纲里提到了${hits.length > 12 ? '，先列前 12 段' : ''}。点开看这一段的大纲；想改的事在这一段里，点「分岔在这一段之前」，或者看准是哪一章再填进下面。`));
        for (const { part, words, lines } of hits.slice(0, 12)) {
            const item = el('details', 'novel-workflow-fork-hit');
            item.append(el('summary', '', `第 ${part.idx} 段 · ${part.range} · 提到「${words.join('、')}」`));
            for (const line of lines) item.append(el('p', 'novel-workflow-hint', line));
            const full = el('details');
            full.append(el('summary', '', '这一段的全部大纲'), el('pre', 'novel-workflow-diff', part.outline));
            item.append(full);
            if (part.start > 0) {
                const pick = el('button', 'menu_button', '分岔在这一段之前');
                pick.type = 'button';
                pick.addEventListener('click', () => forkAt(part.start - 1));
                item.append(pick);
            }
            // 段里的各章：看大纲知道想改的事在哪一章，直接点到那一章为止（落在段中间，生成条目时补读一截）
            const inside = chapters.filter(c => c.pos >= part.start && c.pos < part.end);
            if (inside.length) {
                const list = el('details');
                list.append(el('summary', '', `这一段的 ${inside.length} 章：点哪一章，就分岔在那一章之后`));
                const box = el('div', 'novel-workflow-actions');
                for (const chapter of inside.slice(0, FORK_CHAPTER_LIST)) {
                    const node = el('button', 'menu_button', chapter.title);
                    node.type = 'button';
                    node.addEventListener('click', () => forkAt(chapter.pos));
                    box.append(node);
                }
                if (inside.length > FORK_CHAPTER_LIST) box.append(el('span', 'novel-workflow-hint', `只列前 ${FORK_CHAPTER_LIST} 章，后面的在下面填章名`));
                list.append(box);
                item.append(list);
            }
            forkHits.append(item);
        }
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
    async function useText({ keepPurpose = purpose() !== 'continue' } = {}) {
        if (!fullText) return;
        // 改走向读整本：「只用到哪里」不算数（输入框藏起来了，填过的内容留着，切回续写时还在）
        const query = forking() && mode() !== 'B' ? '' : cutInput.value.trim();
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
                    : forking() ? `分岔在「${cutPick.title}」（全书 ${cutPick.percent}%）：只补它之前的几章，之后的 ${wan(fullText.length - text.length)} 字从你贴的大纲里摘走向。`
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
        useFork();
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
        applyJobToForm(saved);
        showInfo();
        runStatus.textContent = `已接回：方式 ${saved.mode}，已完成 ${doneParts().length}/${saved.chunks.length} 段。`;
        $('[data-resume]').replaceChildren();
        await renderParts();
        useFork();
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
            // 改走向方式 B 从列表接回时没有整本原文：分岔点在全书百分之几、全书多少字，只能靠这两个
            cutPercent: cutPick?.percent ?? 0, fullChars: fullText.length,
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

    /** 截过的书（只用到某处 / 改走向方式 B 的分岔点）：贴的全书大纲里那一处之后的内容不能进档案 */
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
                chunk.status = 'failed';
                chunk.note = '找不到标记';
                return `第 ${chunk.idx} 段的回复里找不到「${MARK_ARCHIVE}」标记，拆不出档案。展开「查看各段结果」看模型回了什么：多半是没按要求分两段，或被预设带去写正文了（可点开「模型」一行下的「预设条目与回复长度」，改成只带勾选的、只留破限）`;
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
                    runStatus.textContent = `补档完成：共 ${job.chunks.length} 段。下一步${purpose() === 'borrow' ? '点「提取设定」' : forking() && mode() !== 'B' ? '在第三步定分岔点，再点「生成条目」' : '点「生成条目」'}。`;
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
            if (forking()) showForkInfo();
            refresh();
        }
    }

    /** 各段的大纲和档案，带原文位置（改走向按位置分前后）。partial：只要跑完的段（搜大纲时补档可能还没跑完） */
    async function readParts({ partial = false } = {}) {
        const parts = [];
        for (const chunk of job.chunks) {
            const rec = await store().getItem(chunkKey(job.hash, chunk.idx));
            if (!rec?.split || (partial && chunk.status !== 'done')) {
                if (partial) continue;
                throw new Error(`第 ${chunk.idx} 段的结果不在浏览器里了，请点「从头重来」。`);
            }
            parts.push({ idx: chunk.idx, range: chunk.range, start: chunk.start, end: chunk.end, outline: rec.split.outline, archive: rec.split.archive });
        }
        return parts;
    }

    async function material() {
        const parts = await readParts();
        return { parts, archive: parts.at(-1)?.archive ?? '' };
    }

    // 默认填 6 万而不是「当前模型能放的」：输入框是你想要的字数，模型放不下时插件自己按模型切小，换模型时不会被上一个模型拖住
    sizeInput.value = String(DEFAULT_CHUNK);
    sizeDefault();
    sizeInput.addEventListener('input', () => sizeDefault());
    cutInput.addEventListener('change', () => {
        cutIndex = null;
        void useText();
    });
    const forkChanged = () => {
        forkIndex = null;
        useFork();
        scheduleResults();
    };
    forkInput.addEventListener('change', forkChanged);
    // 同「只用到哪里」：回车不拦下来会被酒馆的弹窗当成「确定」关掉
    forkInput.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        forkChanged();
    });
    forkFind.addEventListener('click', () => void findInOutlines().catch(error => { forkHits.replaceChildren(el('p', 'novel-workflow-hint', error.message)); }));
    forkSearch.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        forkFind.click();
    });
    forkAfterField.addEventListener('input', scheduleResults);
    downloadFront.addEventListener('click', () => {
        if (!forkPick || !text) return;
        download(`${job?.title || titleInput.value.trim() || '原作'}_前半本（到${forkPick.title.replace(/[\\/:*?"<>|]/g, '')}）.txt`, cutAt(text, forkPick.end));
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
    for (const radio of root.querySelectorAll('input[name="nww-mode"]')) {
        radio.addEventListener('change', () => {
            // 改走向时方式 A 读整本、方式 B 截在分岔点：填过分岔点时换方式，原文就变了，要重新找进度
            if (forking() && fullText && cutInput.value.trim()) void useText({ keepPurpose: true });
            else if (forking()) useFork();
            else refresh();
        });
    }
    // 改走向不用「只用到哪里」：填过截法时，切进 / 切出改走向原文就变了（整本 / 截过的），要重新找进度
    let wasFork = forking();
    for (const radio of root.querySelectorAll('input[name="nww-purpose"]')) {
        radio.addEventListener('change', () => {
            const changed = wasFork !== forking();
            wasFork = forking();
            // 改走向方式 A 读整本，续写和改走向方式 B 按这一栏截：方式 A 下切进 / 切出改走向，原文就变了
            if (changed && mode() !== 'B' && fullText && cutInput.value.trim()) void useText({ keepPurpose: true });
            else if (forking()) useFork();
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
        if (forking() && mode() === 'B' && !job && !cutPick) {
            runStatus.textContent = '改走向用方式 B 时，先在第一步填分岔点：只补它之前的几章。';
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
        // 分岔点填的那句话留着（重新补档后还用它），生成过的东西清掉
        forkBuilt = null;
        forkGap = null;
        forkAfterField.value = '';
        forkHits.replaceChildren();
        useFork();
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

    /**
     * 分岔点落在某一段中间：拿上一段的档案，把这一段开头到分岔点那一截补读一遍，得到「截至分岔点」的档案。
     * 和逐段整理同一个提示词、同一个模型（第二步选的）；结果存进进度，分岔点不变就不重读。
     */
    async function readGap(context, split, pick) {
        const { straddle, before } = split;
        if (forkGap?.end === pick.end && forkGap.idx === straddle.idx) return forkGap;
        bookStatus.textContent = `分岔点落在第 ${straddle.idx} 段中间，正在补读这一段开头到分岔点的 ${wan(pick.end - straddle.start)} 字…`;
        const prev = before.at(-1);
        const archive = prev ? prev.archive : seedArchive(job.outline, cutUntil());
        const range = `${straddle.range}，到「${pick.title}」为止`;
        const body = composeChunkBody(job.title, { idx: straddle.idx, range }, job.chunks.length, text.slice(straddle.start, pick.end), archive);
        let raw;
        try {
            raw = await runTask(context, 'continueChunk', {
                system: CHUNK_INSTRUCTIONS,
                user: body,
                format: `先写一行「${MARK_OUTLINE}」，下面是这一部分的详细大纲；再写一行「${MARK_ARCHIVE}」，下面是整份重写的五栏档案。${END_RULE}`,
                markers: [MARK_ARCHIVE, MARK_OUTLINE],
            });
        } catch (error) {
            const message = error?.message ?? String(error);
            throw new Error(isBlockedError(message)
                ? `补读分岔点之前那一截时被模型拦了（${message}）：在第二步的「模型」里换一个，再点「生成条目」。`
                : `补读分岔点之前那一截失败：${message}`);
        }
        const split2 = splitReply(takeEnd(raw).text);
        if (!split2) throw new Error(`补读分岔点之前那一截时，回复里找不到「${MARK_ARCHIVE}」标记，拆不出档案。再点一次「生成条目」重试，或者在第二步换个模型。`);
        forkGap = { end: pick.end, idx: straddle.idx, range, outline: split2.outline, archive: split2.archive };
        await persistResults();
        return forkGap;
    }

    /**
     * 方式 B 的原作此后的走向：没有各段大纲，从贴的全书大纲里让模型摘出分岔点之后的部分（一次请求）。
     * 失败时整份大纲原样放进去、标明分岔点在哪，作者自己删前半；不让前面生成好的条目白费
     */
    async function forkAfterFromOutline(context, pick) {
        const outline = job.outline.trim();
        const fallback = `（下面是你贴的全书大纲，分岔点是「${pick.title}」，它之前的部分已经发生，只看后面的）\n\n${outline}`;
        if (!outline) return { after: '（没有贴全书大纲，整理不出原作此后的走向。可以自己在这里写上原作后面的主要剧情。）', note: '' };
        bookStatus.textContent = `正在从你贴的全书大纲里摘出「${pick.title}」之后的部分…`;
        try {
            const after = String(await runTask(context, 'buildBook', { promptId: 'forkAfter',
                system: forkOutlineInstructions(pick.title),
                user: `《${job.title}》的全书大纲：\n\n${outline}`,
                format: '只输出整理结果，不要任何其他文字。',
            })).trim();
            assertWritingChat(chat, getContext());
            return after ? { after, note: '' } : { after: fallback, note: '摘原作此后的走向时模型回了空，先放了整份全书大纲，可以自己删掉分岔点之前的部分，或者再点「生成条目」重试。' };
        } catch (error) {
            assertWritingChat(chat, getContext());
            return { after: fallback, note: `摘原作此后的走向失败（${error.message}），先放了整份全书大纲，可以自己删掉分岔点之前的部分，或者再点「生成条目」重试。` };
        }
    }

    /** 改走向的第三步：分岔点之前的档案 → 世界书条目；之后各段的大纲 → 原作此后的走向（太长再压缩一次）。 */
    async function buildFork() {
        const pick = forkPick;
        const context = getContext();
        assertWritingChat(chat, context);
        const split = forkParts(await readParts(), pick.end);
        let parts = split.before;
        let archive = split.before.at(-1)?.archive ?? '';
        if (split.straddle) {
            const gap = await readGap(context, split, pick);
            parts = [...split.before, { idx: gap.idx, range: gap.range, outline: gap.outline }];
            archive = gap.archive;
        }
        if (!archive) throw new Error('分岔点之前没有整理出档案。');
        const info = bookInfo(text, { end: pick.end });
        const forkTitle = info.lastChapterTitle || pick.title;
        bookStatus.textContent = '正在把分岔点之前的整理资料转成世界书条目…';
        const result = parseContinuation(await runTask(context, 'buildBook', { promptId: 'continueBuild',
            system: continueBuildInstructions(getLimit(context, 'recapLimit'), getLimit(context, 'stateLimit')),
            // 方式 B 带上贴的全书大纲（档案的起点就是它），标明只用到分岔点
            user: composeMaterial({ title: job.title, archive, parts, outline: job.mode === 'B' ? job.outline : '', until: cutUntil(), lastChapterTitle: forkTitle, fork: true }),
            json: true,
            format: '只输出一个 JSON 对象：{"foundation":"","lore":[…],"recap":"","state":"","style":""}，不要任何其他文字。',
        }));
        assertWritingChat(chat, getContext());
        const specs = [
            { title: '核心设定', content: result.foundation, keys: [], constant: true },
            ...result.lore.map(item => ({ ...item, constant: false })),
            { title: RECAP_TITLE, content: result.recap, keys: [], constant: true },
            { title: STATE_TITLE, content: result.state ? `${STATE_TITLE}｜截至原作${forkTitle}\n${result.state}` : '', keys: [], constant: true },
        ];
        if ($('[data-style]').checked) {
            specs.push({ title: STYLE_TITLE, content: `文风要点：${result.style || '（模型没给，可自己补）'}\n\n原文节选（只用来模仿语感和节奏，不要照抄情节）：\n${info.styleSample}`, keys: [], constant: true });
        }
        renderBookRows(specs);
        forkBuilt = { end: pick.end, title: pick.title, percent: pick.percent };
        job.purpose = 'fork';
        // 原作此后的走向：不长就原样用各段大纲，长了压缩。压缩失败不白费前面的条目：先放没压缩的，作者自己删或者再点一次
        let after = forkAfterText(split, pick.title);
        let note = '';
        if (job.mode === 'B') ({ after, note } = await forkAfterFromOutline(context, pick));
        else if (!after) after = '（原作在分岔点之后没有内容。）';
        else if (after.length > FORK_AFTER_MAX) {
            bookStatus.textContent = `正在整理原作此后的走向（各段大纲共 ${wan(after.length)} 字，压缩到 1 万字以内）…`;
            try {
                const short = String(await runTask(context, 'buildBook', { promptId: 'forkAfter',
                    system: forkAfterInstructions(),
                    user: `《${job.title}》从「${pick.title}」往后各部分的详细大纲：\n\n${after}`,
                    format: '只输出整理结果，不要任何其他文字。',
                })).trim();
                if (short) after = short;
                else note = '压缩时模型回了空，先放了没压缩的各段大纲，可以自己删减，或者再点「生成条目」重试。';
            } catch (error) {
                note = `压缩原作此后的走向失败（${error.message}），先放了没压缩的 ${wan(after.length)} 字，可以自己删减，或者再点「生成条目」重试。`;
            }
            assertWritingChat(chat, getContext());
        }
        forkAfterField.value = after;
        bookStatus.textContent = `已生成 ${rows.length} 条（截至「${forkTitle}」），可修改；清空某条就跳过它。${note}核对后点「创建并绑定」，原作此后的走向会填进输入框。`;
        await persistResults();
        showForkInfo();
    }

    buttons.build.addEventListener('click', async () => {
        buttons.build.disabled = true;
        building = true;
        bookStatus.textContent = '正在把整理资料转成世界书条目…';
        refresh();
        try {
            if (forking()) {
                await buildFork();
                return;
            }
            const context = getContext();
            assertWritingChat(chat, context);
            const { parts, archive } = await material();
            const result = parseContinuation(await runTask(context, 'buildBook', { promptId: 'continueBuild',
                system: continueBuildInstructions(getLimit(context, 'recapLimit'), getLimit(context, 'stateLimit')),
                user: composeMaterial({ title: job.title, archive, parts, outline: job.outline, until: cutUntil(), lastChapterTitle: meta.lastChapterTitle }),
                json: true,
                format: '只输出一个 JSON 对象：{"foundation":"","lore":[…],"recap":"","state":"","style":""}，不要任何其他文字。',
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
            // 现在的条目是续写用的（截至原作结尾），不再是按分岔点生成的那一份
            forkBuilt = null;
            bookStatus.textContent = `已生成 ${rows.length} 条，可修改；清空某条就跳过它。`;
            await persistResults();
        } catch (error) {
            bookStatus.textContent = error.message || '生成失败，请重试。';
        } finally {
            building = false;
            refresh();
        }
    });

    buttons.extract.addEventListener('click', async () => {
        extracting = true;
        refresh();
        borrowStatus.textContent = '正在从整理资料里提取设定…';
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
            borrowStatus.textContent = error.message || '提取失败，请重试。';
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

    buttons.create.addEventListener('click', async () => {
        saving = true;
        refresh();
        bookStatus.textContent = '正在保存世界书和对话绑定…';
        try {
            const fork = forking() && forkBuilt;
            if (!savedName) {
                const entries = rows.map(({ spec, field }) => ({ ...spec, content: field.value.trim() })).filter(entry => entry.content);
                // 原作此后的走向另存一条「原作后文参考」：讨论对话里那条消息只管这一次讨论，
                // 之后每一卷排纲都要能参考原作的细节（保留、改造的情节照着补过程），所以跟着书走
                const ref = fork ? forkRefContent(job.title, forkBuilt.title, forkAfterField.value) : '';
                if (ref) entries.push({ title: FORK_REF_TITLE, content: ref, keys: [FORK_REF_KEY], constant: false });
                savedName = await createNovelBook(getContext, chat, titleInput.value.trim() || job.title, entries);
            }
            await bindBook(getContext, chat, savedName);
            // 改走向：接续点是分岔点那一章，不是原作结尾。章节在整本上认（见 bookInfo 的 end）
            const point = fork ? bookInfo(text, { end: forkBuilt.end }) : meta;
            // 这个对话从此是续写讨论对话：记下原作接到哪，「开续写卷」时用。
            // 改走向也写进 continuation（kind = 'fork'）：整理续写方向、开续写卷和续写同一条路；
            // 不另开字段，另开的话 readVolume 不认、别处 writeVolume({ ...readVolume() }) 会把它抹掉
            await writeVolume(getContext(), {
                ...readVolume(getContext()),
                role: 'discussion',
                continuation: {
                    ...(fork ? { kind: 'fork', forkPercent: forkBuilt.percent } : {}),
                    title: job.title,
                    lastVolume: point.lastVolume,
                    // 每卷章号重编的书，新的一卷从第 1 章编：接着上一章的章号（比如第 13 章）和原作的编法对不上。
                    // 0 = 新卷进度从零算，排纲指令不加【章号】，模型从第 1 章排（和「规划后续卷」开的卷一样）
                    lastChapter: point.renumbered ? 0 : point.lastChapterNumber,
                    ...(point.renumbered ? { renumbered: true } : {}),
                    lastChapterTitle: point.lastChapterTitle || (fork ? forkBuilt.title : ''),
                    ending: point.ending,
                    planned: false,
                },
            });
            // 先停掉还没存的第三步结果：不然清完进度它又把进度写回去
            clearTimeout(resultsTimer);
            resultsTimer = null;
            if (fork) {
                // 改走向不清进度（和借设定一样）：想换个分岔点重来，不用再把全书补一遍
                await persistResults();
            } else {
                await clearJob(job.hash);
                // 进度已经清掉：记下来，关弹窗时 persistResults 就不会把它写回去（job 本身留着，「重试绑定」还要用书名）
                jobCleared = true;
            }
            const renameNote = await nameCurrentChat(getContext, { book: savedName, kind: fork ? 'fork' : 'continuation' });
            const after = fork ? forkAfterField.value.trim() : '';
            notice(fork
                ? `已创建「${savedName}」并绑定当前对话。原作此后的走向已经填进输入框：在【想怎么改】下写上要改什么再发送；输入框上方「规划提示词」有改走向专用的几步，聊定后点面板上的「整理续写方向」。${renameNote}`
                : `已创建「${savedName}」并绑定当前对话。在这里和 AI 讨论续写方向，然后点面板上的「整理续写方向」。${renameNote}`, renameNote ? 'warning' : 'success');
            saving = false;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            if (fork) {
                const message = forkMessage(job.title, forkBuilt.title, after || '（没有整理出原作此后的走向。）');
                await onInsert?.(message, { cursorAt: firstBlank(message) });
            }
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
        box.append(el('h4', '', '保存的补档'));
        for (const saved of pending) {
            const row = el('div', 'novel-workflow-history-row');
            const done = saved.chunks.filter(c => c.status === 'done').length;
            // 借设定、改走向生成完不清进度（想重新提取、换个分岔点不用再补一遍档），所以这里也会有补完的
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
            row.append(el('span', '', `《${saved.title}》方式 ${saved.mode} · ${finished ? '已补完' : `${done}/${saved.chunks.length} 段`}${{ borrow: ' · 借设定', fork: ' · 改走向' }[saved.purpose] ?? ''}`), resume, drop);
            box.append(row);
        }
    }

    if (preset?.text) {
        root.querySelector(`input[name="nww-purpose"][value="${['fork', 'borrow'].includes(preset.purpose) ? preset.purpose : 'continue'}"]`).checked = true;
        wasFork = forking();
        if (preset.title) titleInput.value = preset.title;
        fullText = String(preset.text).replace(/\r\n?/g, '\n');
        fullCharset = preset.charset ?? '';
        await useText({ keepPurpose: true });
    }
    refresh();
    await popup.show();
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
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    plan.addEventListener('input', () => { saveButton.disabled = !plan.value.trim(); });

    runButton.addEventListener('click', async () => {
        runButton.disabled = true;
        status.textContent = '正在整理续写方向…';
        try {
            const live = getContext();
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            before = findOutlineEntry(book)?.content ?? '';
            // 改走向的讨论最前面那条是原作后文（只是参考），要说清楚只收讨论里确认过的
            const fork = readVolume(live).continuation?.kind === 'fork';
            plan.value = await runTask(live, 'buildBook', { promptId: 'continuePlan',
                system: fork ? `${PLAN_INSTRUCTIONS}\n${FORK_PLAN_NOTE}` : PLAN_INSTRUCTIONS,
                user: JSON.stringify({ 讨论记录: transcript.text, 现有总纲: before.startsWith(OUTLINE_PREFIX) ? before.slice(OUTLINE_PREFIX.length) : before }),
                format: '只输出按卷整理的续写总纲正文。',
            });
            saveButton.disabled = !plan.value.trim();
            status.textContent = '核对后写入。';
        } catch (error) {
            status.textContent = error.message || '整理失败。';
        } finally {
            runButton.disabled = false;
        }
    });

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
            const volume = readVolume(getContext());
            if (volume.continuation) await writeVolume(getContext(), { ...volume, continuation: { ...volume.continuation, planned: true } });
            notice('续写方向已写进全书总纲。下一步点「开续写卷」。', 'success');
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '写入失败。';
            saveButton.disabled = false;
        }
    });

    await popup.show();
}
