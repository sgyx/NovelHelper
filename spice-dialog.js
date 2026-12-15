// 原作加料弹窗：导入原作 → 找位置（自己在正文里点、按词扫描，或短篇整本）→ 逐处生成、勾选 → 导出加料版 txt。
// 不碰对话和世界书：原文和进度只存在浏览器里（酒馆自带的 localforage），结果只导出成文件。
// 纯逻辑在 spice.js（扫描、补丁、合成）和 spice-pick.js（看正文、搜索、作者点中位置后只写正文）。
import { decode, hashText, isBlockedError, isGenericError } from './chunking.js';
import { captureToasts } from './autopilot.js';
import { ABORT_NAME, findProfile, runTask } from './llm.js';
import { buildRoutePicker } from './route-picker.js';
import { getRoute, getSettings } from './settings.js';
import {
    DEFAULT_SCENE_WORDS, DEFAULT_SKIP_WORDS, SPICE_FORMAT, SPICE_LEAD, SPICE_REMINDER, SPOT_INSTRUCTIONS,
    applyEdits, bookSections, changeList, continueRequest, jobEdits, logFor, parsePatches, regionFor, resolvePatches, resumeMode,
    scanCandidates, sectionAt, spicedFileName, splitWords, spotRequest, wholeInstructions, wholeLimit, wholeRequest,
} from './spice.js';
import {
    AT_FORMAT, AT_INSTRUCTIONS, AT_LEAD, AT_MARKERS, AT_REMINDER, DEFAULT_TARGET,
    atRequest, buildParagraphs, changesDoc, draftOf, growWindow, paraAt, paraText, parseProse, percentAt, pickStyle, pickedSpot,
    posAtPercent, proseResult, searchBook, windowAround,
} from './spice-pick.js';

const JOB_VERSION = 1;
// 回复被最大长度截断时最多接着要几次：逐处的一般一次写得完，改走向要重写后半本，多给几次
const MORE_SPOT = 1;
const MORE_WHOLE = 4;

const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n));

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

let storeInstance = null;
function store() {
    const lf = globalThis.SillyTavern?.libs?.localforage ?? globalThis.localforage;
    storeInstance ??= lf.createInstance({ name: 'novel_writing_workflow' });
    return storeInstance;
}
const jobKey = hash => `sj:${hash}`;
const textKey = hash => `st:${hash}`;

async function savedJobs() {
    const jobs = [];
    for (const key of await store().keys()) {
        if (!key.startsWith('sj:')) continue;
        const job = await store().getItem(key);
        if (job?.v === JOB_VERSION) jobs.push(job);
    }
    return jobs.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function download(name, content) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = el('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 加料这一步用的模型记过的单次上限（续写补档被接口拒过时记下的），短篇能不能整本发看它。 */
function spiceCap(context) {
    const { profileId } = getRoute(context, 'spice');
    let model;
    if (profileId) model = findProfile(context, profileId)?.model || `配置 ${profileId}`;
    else {
        try {
            model = context.getChatCompletionModel?.() || '当前连接';
        } catch {
            model = '当前连接';
        }
    }
    return getSettings(context).caps?.[model]?.cap ?? 0;
}

function emptyJob(hash, title, charset, chars) {
    return {
        v: JOB_VERSION, hash, title, charset, chars,
        names: '', want: '', sceneWords: DEFAULT_SCENE_WORDS.join(' '), skipWords: DEFAULT_SKIP_WORDS.join(' '),
        mode: 'spots', spots: [], whole: { want: '', reroute: false, status: 'idle', note: '', result: null },
        updatedAt: Date.now(),
    };
}

export async function showSpiceDialog({ getContext, notice }) {
    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>原作加料</h3>
        <p class="novel-workflow-hint">在写完的书上加内容，原文其余部分一字不动。长篇：在这里翻到要加的地方、点中一段，就在那一段后面写（也可以按词扫描出一笔带过的场面，比如一入洞房就跳到第二天）；每处只发前后几千字，外加涉及人物在前文里的原文摘录，几百万字的书也不用整本补档。短篇：整本发给模型加情节，也可以从某处起改走向。每处写完逐条看过、勾选后导出成「加料版」txt。原文和进度只存在这个浏览器里。</p>
        <div data-resume></div>
        <div class="novel-workflow-section">
            <h4>第一步：导入原作</h4>
            <label>书名<input data-title class="text_pole"></label>
            <div class="novel-workflow-route-row">原作 txt<button data-pick-file type="button" class="menu_button">选择 txt 文件…</button><input data-file type="file" accept=".txt,text/plain" hidden></div>
            <span data-info class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section" data-need-book hidden>
            <h4>第二步：要求</h4>
            <div data-picker></div>
            <label>全书通用的要求 <span class="novel-workflow-hint">每一处都会带上；各处还能单独补充</span>
                <textarea data-want class="text_pole" rows="3" placeholder="例：把一笔带过的洞房完整写出来，写细，文风贴原文；两人的性格和称呼照原文。"></textarea></label>
            <label>涉及的人物 <span class="novel-workflow-hint">名字用空格分开（写全名，别名也可以加）。插件在前文里按名字找这几个人的原文段落一起发出去，模型才知道两人是什么关系；不填就只发本章前后</span>
                <input data-names class="text_pole" placeholder="例：林风 苏晴"></label>
            <div class="novel-workflow-route-row">方式：
                <label><input type="radio" name="nws-mode" value="spots" checked> 逐处加料（长短都行）</label>
                <label><input type="radio" name="nws-mode" value="whole"> 短篇整本</label>
            </div>
            <span data-whole-hint class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section" data-spots-box hidden>
            <h4>第三步：找位置</h4>
            <p class="novel-workflow-hint">自己找：在下面把正文翻到要加的地方，点中一段，就在这一段后面写。位置由你点，模型只管写正文。不知道在哪：搜一个词、两个人名（空格分开，找两人都在场的地方）、章号或章名，也可以粘贴一句原文；或者照阅读器里的进度百分比跳过去。</p>
            <div class="novel-workflow-find">
                <input data-find class="text_pole novel-workflow-grow" placeholder="搜：洞房　／　林风 苏晴　／　120　／　一句原文">
                <button data-find-run type="button" class="menu_button">找</button>
            </div>
            <div class="novel-workflow-find">
                <label>跳到全书 <input data-percent class="text_pole novel-workflow-narrow" type="number" min="0" max="100" step="0.1" placeholder="43.5"> %</label>
                <button data-jump type="button" class="menu_button">跳过去</button>
                <button data-read-start type="button" class="menu_button">从头看</button>
                <button data-read-last type="button" class="menu_button" hidden></button>
            </div>
            <span data-find-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            <div data-find-list class="novel-workflow-lookup-list novel-workflow-hits" hidden></div>
            <div data-reader-box class="novel-workflow-reader-box" hidden>
                <div class="novel-workflow-actions">
                    <b data-reader-where></b>
                    <button data-reader-close type="button" class="menu_button">收起正文</button>
                </div>
                <div data-reader class="novel-workflow-reader">
                    <button data-reader-prev type="button" class="menu_button">↑ 往前翻</button>
                    <div data-paras></div>
                    <button data-reader-next type="button" class="menu_button">往后翻 ↓</button>
                </div>
                <div data-pick class="novel-workflow-pick" hidden>
                    <div data-pick-where></div>
                    <label><span data-pick-label>在这一段后面写什么</span> <span class="novel-workflow-hint">和上面的通用要求一起发出去，可不填</span>
                        <textarea data-pick-want class="text_pole" rows="2" placeholder="例：把两人这一晚完整写出来；或者：这里加一场和守卫的打斗，主角险胜。"></textarea></label>
                    <div class="novel-workflow-find">
                        <label>大约 <input data-pick-target class="text_pole novel-workflow-narrow" type="number" min="0" step="100"> 字</label>
                        <label><input data-pick-replace type="checkbox"> 不接在后面，而是把这一段重写</label>
                    </div>
                    <div class="novel-workflow-actions">
                        <button data-pick-run type="button" class="menu_button">写这一处</button>
                        <button data-pick-add type="button" class="menu_button">先加进队列</button>
                        <span data-pick-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
                    </div>
                </div>
            </div>
            <details data-scan-box>
                <summary>或者：按词扫描全书，找一笔带过的地方</summary>
                <p class="novel-workflow-hint">适合有固定说法的场面（洞房、疗伤、沐浴这类）：原文写到这里常常一句「一夜无话」就跳过去了。打斗这类没有固定说法的按词找不到，用上面的自己找。扫描出来的地方由模型在那一章里挑具体位置。</p>
                <label>场面词 <span class="novel-workflow-hint">这类场面本身</span><input data-scene class="text_pole"></label>
                <label>跳过词 <span class="novel-workflow-hint">原文用来一笔带过的写法；紧跟在场面词后面出现的，更可能是要加料的地方</span><input data-skip class="text_pole"></label>
                <div class="novel-workflow-actions">
                    <button data-scan type="button" class="menu_button">扫描全书</button>
                    <label><input data-only-skip type="checkbox" checked> 只看后面紧跟跳过词的</label>
                    <span data-scan-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
                </div>
                <div data-candidates class="novel-workflow-lookup-list"></div>
                <div class="novel-workflow-actions">
                    <button data-add-picked type="button" class="menu_button" disabled>把勾选的加进队列</button>
                </div>
                <div class="novel-workflow-route-row">也可以把一整章交给模型：<input data-chapter class="text_pole" placeholder="章号或标题里的字，例：120 或 洞房花烛">
                    <button data-add-chapter type="button" class="menu_button">加这一章</button></div>
                <span data-chapter-status class="novel-workflow-hint"></span>
            </details>
        </div>
        <div class="novel-workflow-section" data-queue-box hidden>
            <h4>第四步：逐处生成</h4>
            <div class="novel-workflow-actions">
                <button data-run type="button" class="menu_button">生成还没写的</button>
                <button data-pause type="button" class="menu_button" hidden>暂停</button>
                <span data-run-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            </div>
            <div data-queue></div>
        </div>
        <div class="novel-workflow-section" data-whole-box hidden>
            <h4>第三步：整本加料</h4>
            <label>这次要加什么 <span class="novel-workflow-hint">和上面的通用要求一起发出去</span>
                <textarea data-whole-want class="text_pole" rows="4" placeholder="例：第三节两人重逢后加一段感情戏；或者：从她拒绝他那里起改成她答应了，后面按这个走向写到结局。"></textarea></label>
            <label class="novel-workflow-change-head"><input data-reroute type="checkbox">
                <span>允许改走向：模型可以选一句话作起点，从那里起到结尾全部重写（不勾时只能插入和替换一两句）</span></label>
            <div class="novel-workflow-actions">
                <button data-whole-run type="button" class="menu_button">生成</button>
                <button data-whole-pause type="button" class="menu_button" hidden>中止</button>
                <span data-whole-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            </div>
            <div data-whole-result></div>
        </div>
        <div class="novel-workflow-section" data-export-box hidden>
            <h4>最后：导出</h4>
            <p class="novel-workflow-hint">把勾选的改动合进原文，导出一份新的 txt（UTF-8）。原文没被勾选改动碰到的地方一字不变。导进 NovelReading 时它是一本新书：原书的阅读进度和 AI 大纲不会跟过来。</p>
            <div class="novel-workflow-actions">
                <button data-export type="button" class="menu_button">导出加料版 txt</button>
                <button data-export-changes type="button" class="menu_button" title="只有新写的部分，每处带章名、全书百分比和前后各一段原文，不用翻整本书">只导出改动</button>
                <button data-export-list type="button" class="menu_button">导出改动清单</button>
                <span data-export-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
            </div>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const titleInput = $('[data-title]');
    const fileInput = $('[data-file]');
    const pickFile = $('[data-pick-file]');
    pickFile.addEventListener('click', () => fileInput.click());
    const info = $('[data-info]');
    const wantInput = $('[data-want]');
    const namesInput = $('[data-names]');
    const sceneInput = $('[data-scene]');
    const skipInput = $('[data-skip]');
    const onlySkip = $('[data-only-skip]');
    const candidatesBox = $('[data-candidates]');
    const scanStatus = $('[data-scan-status]');
    const runStatus = $('[data-run-status]');
    const queueBox = $('[data-queue]');
    const wholeWant = $('[data-whole-want]');
    const rerouteBox = $('[data-reroute]');
    const wholeStatus = $('[data-whole-status]');
    const wholeResult = $('[data-whole-result]');
    const exportStatus = $('[data-export-status]');
    const findInput = $('[data-find]');
    const findStatus = $('[data-find-status]');
    const findList = $('[data-find-list]');
    const percentInput = $('[data-percent]');
    const readerBox = $('[data-reader-box]');
    const reader = $('[data-reader]');
    const parasBox = $('[data-paras]');
    const readerWhere = $('[data-reader-where]');
    const pickBox = $('[data-pick]');
    const pickWant = $('[data-pick-want]');
    const pickTarget = $('[data-pick-target]');
    const pickReplace = $('[data-pick-replace]');
    const pickStatus = $('[data-pick-status]');
    const buttons = Object.fromEntries(['scan', 'add-picked', 'add-chapter', 'run', 'pause', 'whole-run', 'whole-pause', 'export', 'export-changes', 'export-list',
        'find-run', 'jump', 'read-start', 'read-last', 'reader-close', 'reader-prev', 'reader-next', 'pick-run', 'pick-add']
        .map(name => [name, $(`[data-${name}]`)]));

    let text = '';
    let sections = [];
    let job = null;
    let candidates = [];
    // 全书分段和段落样式：导入时算一次。看正文、搜索、落改动都按它来
    let paraIndex = null;
    let style = null;
    let win = { first: 0, last: 0 };
    let pickedPara = -1;
    let hit = { para: -1, words: [] };
    // 队列里展开着的几处：每次重画队列都会重建节点，不记下来的话刚展开的又合上了
    const openSpots = new Set();
    const picked = new Set();
    let running = false;
    let stopRequested = false;
    let controller = null;
    let saveTimer = null;

    const picker = buildRoutePicker(getContext, ['spice'], { busy: () => running, onChange: () => refresh() });
    $('[data-picker]').append(picker.root);

    const { Popup, POPUP_TYPE } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        onClosing: () => {
            if (running) notice('正在生成，请先点「暂停」或「中止」（已生成的都存着，下次打开还在）。', 'warning');
            else void saveJob();
            return !running;
        },
    });

    const mode = () => root.querySelector('input[name="nws-mode"]:checked').value;

    async function saveJob() {
        if (!job) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        job.updatedAt = Date.now();
        try {
            await store().setItem(jobKey(job.hash), job);
        } catch (error) {
            console.warn('[novel-writing-workflow] 保存加料进度失败。', error);
        }
    }

    function scheduleSave() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void saveJob(), 800);
    }

    /** 表单上的要求、人物、词表随时写回进度：关了弹窗、刷新页面都还在 */
    function syncForm() {
        if (!job) return;
        job.title = titleInput.value.trim() || job.title;
        job.want = wantInput.value;
        job.names = namesInput.value;
        job.sceneWords = sceneInput.value;
        job.skipWords = skipInput.value;
        job.mode = mode();
        job.whole.want = wholeWant.value;
        job.whole.reroute = rerouteBox.checked;
        scheduleSave();
    }
    for (const field of [titleInput, wantInput, namesInput, sceneInput, skipInput, wholeWant]) field.addEventListener('input', syncForm);
    rerouteBox.addEventListener('change', syncForm);
    for (const radio of root.querySelectorAll('input[name="nws-mode"]')) {
        radio.addEventListener('change', () => {
            syncForm();
            refresh();
        });
    }

    function wholeAllowed() {
        return text.length <= wholeLimit(spiceCap(getContext()));
    }

    function acceptedCount() {
        return job ? jobEdits(job).length : 0;
    }

    function refresh() {
        const hasBook = Boolean(job && text);
        const whole = mode() === 'whole';
        $('[data-need-book]').hidden = !hasBook;
        $('[data-spots-box]').hidden = !hasBook || whole;
        $('[data-queue-box]').hidden = !hasBook || whole || !job.spots.length;
        $('[data-whole-box]').hidden = !hasBook || !whole;
        $('[data-export-box]').hidden = !hasBook;
        fileInput.disabled = pickFile.disabled = running;
        const limit = wholeLimit(spiceCap(getContext()));
        const wholeRadio = root.querySelector('input[name="nws-mode"][value="whole"]');
        wholeRadio.disabled = running || !hasBook || !wholeAllowed();
        $('[data-whole-hint]').textContent = !hasBook ? '' : wholeAllowed()
            ? `这本 ${wan(text.length)} 字，可以整本发（整本上限按当前模型约 ${wan(limit)} 字）。长一点的书整本发容易漏看细节，只是加几处场面的话逐处更准。`
            : `这本 ${wan(text.length)} 字，超过整本一次能发的约 ${wan(limit)} 字，只能逐处加料。想从某章起改走向，用「续写已有小说」里的「只用到第几章」截断后续写。`;
        for (const radio of root.querySelectorAll('input[name="nws-mode"]')) radio.disabled ||= running;
        buttons.scan.disabled = running;
        buttons['add-picked'].disabled = running || !picked.size;
        buttons['add-picked'].textContent = picked.size ? `把勾选的 ${picked.size} 处加进队列` : '把勾选的加进队列';
        buttons['add-chapter'].disabled = running;
        const pending = job?.spots.filter(spot => spot.status !== 'done').length ?? 0;
        buttons.run.hidden = running;
        buttons.run.disabled = !pending;
        buttons.run.textContent = pending ? `生成还没写的（${pending} 处）` : '都生成过了';
        buttons.pause.hidden = !running || whole;
        buttons['whole-run'].hidden = running;
        buttons['whole-run'].textContent = job?.whole.result ? '重新生成' : '生成';
        buttons['whole-pause'].hidden = !running || !whole;
        buttons.export.disabled = buttons['export-changes'].disabled = buttons['export-list'].disabled = running || !acceptedCount();
        buttons['pick-run'].disabled = buttons['pick-add'].disabled = running || pickedPara < 0;
        const last = job?.readPos > 0 ? job.readPos : 0;
        buttons['read-last'].hidden = !last;
        if (last) buttons['read-last'].textContent = `回到上次看到的地方（${percentAt(text.length, last)}%）`;
        for (const node of root.querySelectorAll('[data-spot-action]')) node.disabled = running || node.dataset.locked === '1';
        picker.refresh();
    }

    function showInfo() {
        if (!text) {
            info.textContent = '';
            return;
        }
        const named = sections.some(section => !section.title.startsWith('第 '));
        const wrap = paraIndex?.wrap;
        const wrapNote = wrap ? ` · 这本是硬换行排版（每行约 ${wrap.unit === 'char' ? wrap.size : Math.round(wrap.size / 2)} 字），看正文时已把行并回段落` : '';
        info.textContent = `${job?.charset ? `${job.charset} · ` : ''}${wan(text.length)} 字 · ${named ? `认出 ${sections.length} 章` : `没认出章节标题，按字数分成 ${sections.length} 段`}${wrapNote}`;
    }

    /* ---- 导入与接回 ---- */

    function applyJob(saved) {
        titleInput.value = saved.title;
        wantInput.value = saved.want ?? '';
        namesInput.value = saved.names ?? '';
        sceneInput.value = saved.sceneWords ?? DEFAULT_SCENE_WORDS.join(' ');
        skipInput.value = saved.skipWords ?? DEFAULT_SKIP_WORDS.join(' ');
        wholeWant.value = saved.whole?.want ?? '';
        rerouteBox.checked = Boolean(saved.whole?.reroute);
        const radio = root.querySelector(`input[name="nws-mode"][value="${saved.mode === 'whole' ? 'whole' : 'spots'}"]`);
        radio.checked = true;
        candidates = [];
        picked.clear();
        candidatesBox.replaceChildren();
        scanStatus.textContent = '';
        pickTarget.value = String(saved.target ?? DEFAULT_TARGET);
        // 之前用过扫描的，把扫描那一块展开着，不然看起来像是功能没了
        $('[data-scan-box]').open = saved.spots.some(spot => !spot.at);
        closeReader();
        findInput.value = '';
        findStatus.textContent = '';
        findList.replaceChildren();
        findList.hidden = true;
        openSpots.clear();
    }

    async function openBook(source, saved, charset) {
        text = source;
        sections = bookSections(text);
        paraIndex = buildParagraphs(text);
        style = pickStyle(text, paraIndex);
        const hash = hashText(text);
        job = saved ?? (await store().getItem(jobKey(hash)));
        if (job?.v !== JOB_VERSION) {
            job = emptyJob(hash, titleInput.value.trim() || '小说', charset, text.length);
            await store().setItem(textKey(hash), text);
            await saveJob();
        }
        if (charset) job.charset = charset;
        applyJob(job);
        const usable = resumeMode(job, wholeAllowed());
        if (usable !== job.mode) {
            job.mode = usable;
            root.querySelector('input[name="nws-mode"][value="spots"]').checked = true;
            scheduleSave();
        }
        $('[data-resume]').replaceChildren();
        showInfo();
        renderQueue();
        renderWhole();
        refresh();
    }

    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
            const { text: decoded, charset } = decode(await file.arrayBuffer());
            if (!titleInput.value.trim()) titleInput.value = file.name.replace(/\.txt$/i, '');
            await openBook(decoded.replace(/\r\n?/g, '\n'), null, charset);
            const done = job.spots.filter(spot => spot.status === 'done').length;
            if (job.spots.length) runStatus.textContent = `这本书之前加过料：队列里 ${job.spots.length} 处，已生成 ${done} 处。`;
        } catch (error) {
            info.textContent = `读取失败：${error.message}`;
        } finally {
            fileInput.value = '';
        }
    });

    async function renderResume() {
        const box = $('[data-resume]');
        box.replaceChildren();
        const list = await savedJobs();
        if (!list.length) return;
        box.className = 'novel-workflow-section';
        box.append(el('h4', '', '保存的加料进度'));
        for (const saved of list) {
            const row = el('div', 'novel-workflow-actions');
            const done = saved.spots.filter(spot => spot.status === 'done').length;
            const label = saved.mode === 'whole' ? `整本${saved.whole?.result ? '，已生成' : ''}` : `${saved.spots.length} 处，已生成 ${done} 处`;
            row.append(el('span', '', `《${saved.title}》 ${wan(saved.chars ?? 0)} 字 · ${label}`));
            const resume = el('button', 'menu_button', '接回');
            resume.type = 'button';
            resume.addEventListener('click', async () => {
                const source = await store().getItem(textKey(saved.hash));
                if (!source) {
                    notice('这本书的原文不在浏览器里了，请重新选择 txt（选同一个文件会自动接回进度）。', 'warning');
                    return;
                }
                await openBook(source, saved, saved.charset);
            });
            const drop = el('button', 'menu_button', '丢弃');
            drop.type = 'button';
            drop.addEventListener('click', async () => {
                if (job?.hash === saved.hash) {
                    notice('这份进度正在用着，不能丢弃。', 'warning');
                    return;
                }
                await store().removeItem(jobKey(saved.hash));
                await store().removeItem(textKey(saved.hash));
                row.remove();
            });
            row.append(resume, drop);
            box.append(row);
        }
    }

    /* ---- 找加料点 ---- */

    buttons.scan.addEventListener('click', () => {
        const sceneWords = splitWords(sceneInput.value);
        if (!sceneWords.length) {
            scanStatus.textContent = '请至少填一个场面词。';
            return;
        }
        const result = scanCandidates(text, sections, { sceneWords, skipWords: splitWords(skipInput.value) });
        candidates = result.candidates;
        picked.clear();
        renderCandidates(result.truncated);
        refresh();
    });
    onlySkip.addEventListener('change', () => renderCandidates(0));

    function renderCandidates(truncated) {
        candidatesBox.replaceChildren();
        const queued = new Set(job.spots.filter(spot => !spot.at).map(spot => spot.pos));
        const shown = candidates.filter(item => !onlySkip.checked || item.skip.length);
        for (const item of shown) {
            const row = el('label');
            const box = el('input');
            box.type = 'checkbox';
            const inQueue = queued.has(item.pos);
            box.checked = picked.has(item.pos);
            box.disabled = inQueue;
            box.addEventListener('change', () => {
                if (box.checked) picked.add(item.pos);
                else picked.delete(item.pos);
                refresh();
            });
            const tags = [item.words.join('、'), item.skip.length ? `后接「${item.skip.join('、')}」` : '', inQueue ? '已在队列' : ''].filter(Boolean).join(' · ');
            row.append(box, el('span', '', item.section.title), el('span', 'novel-workflow-hint', tags), el('span', 'novel-workflow-hint', item.snippet));
            candidatesBox.append(row);
        }
        const hidden = candidates.length - shown.length;
        scanStatus.textContent = candidates.length
            ? `找到 ${candidates.length} 处${hidden ? `，其中 ${hidden} 处后面没有跳过词，已隐藏` : ''}${truncated ? `（还有 ${truncated} 处没列出，换更具体的词再扫）` : ''}。勾选要加料的，加进队列。`
            : '没找到。换几个词再试，或者直接在下面指定章。';
    }

    function addSpot({ pos, snippet = '', want = '' }) {
        // 按 id 查重，不按位置：作者在正文里点中的那一处（id 是 p 开头）可以和扫描出来的落在同一个位置上
        if (job.spots.some(spot => spot.id === `s${pos}`)) return false;
        const section = sectionAt(sections, pos);
        job.spots.push({ id: `s${pos}`, pos, sectionTitle: section?.title ?? '', snippet, want, status: 'pending', note: '', result: null });
        job.spots.sort((a, b) => a.pos - b.pos);
        return true;
    }

    buttons['add-picked'].addEventListener('click', async () => {
        let added = 0;
        for (const item of candidates) if (picked.has(item.pos) && addSpot({ pos: item.pos, snippet: item.snippet })) added++;
        picked.clear();
        await saveJob();
        renderCandidates(0);
        renderQueue();
        runStatus.textContent = `加进队列 ${added} 处。每处可以单独补充要求，然后点「生成还没写的」。`;
        refresh();
    });

    buttons['add-chapter'].addEventListener('click', async () => {
        const query = $('[data-chapter]').value.trim();
        const status = $('[data-chapter-status]');
        if (!query) return;
        const number = /^\d+$/.test(query) ? Number(query) : null;
        const matches = sections.filter(section => (number !== null ? section.number === number : section.title.includes(query)));
        if (!matches.length) {
            status.textContent = number !== null ? `没找到标题是「第${number}章」的一章。` : `没有标题里带「${query}」的章。`;
            return;
        }
        if (matches.length > 1) {
            const list = `${matches.slice(0, 5).map(section => section.title).join('、')}${matches.length > 5 ? '……' : ''}`;
            status.textContent = number !== null
                ? `有 ${matches.length} 章都是第${number}章（分卷后章号重新编过）：${list}。改填标题里的字来区分。`
                : `有 ${matches.length} 章标题里带「${query}」：${list}。写得再具体些。`;
            return;
        }
        const section = matches[0];
        const added = addSpot({ pos: section.start });
        status.textContent = added ? `已加入「${section.title}」。整章加料要在这一处的要求里写清楚加在哪、加什么。` : '这一章已经在队列里了。';
        await saveJob();
        renderQueue();
        refresh();
    });

    /* ---- 自己找位置：看正文、搜索、点段落 ---- */

    function spotAt(start) {
        return job?.spots.find(spot => spot.at?.start === start) ?? null;
    }

    function paraNode(i) {
        const node = el('p');
        node.dataset.para = String(i);
        const body = paraText(text, paraIndex, i);
        const words = i === hit.para ? hit.words.filter(word => body.includes(word)) : [];
        if (words.length) {
            // 命中的词标出来：一段几百字，不标的话要自己再找一遍
            const re = new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
            let cursor = 0;
            for (const match of body.matchAll(re)) {
                node.append(document.createTextNode(body.slice(cursor, match.index)), el('mark', '', match[0]));
                cursor = match.index + match[0].length;
            }
            node.append(document.createTextNode(body.slice(cursor)));
        } else {
            node.textContent = body;
        }
        if (i === hit.para) node.dataset.hit = '1';
        if (i === pickedPara) node.dataset.picked = '1';
        if (sectionAt(sections, paraIndex.starts[i])?.title === body) node.dataset.head = '1';
        const spot = spotAt(paraIndex.starts[i]);
        if (spot) node.dataset.queued = spot.status === 'done' ? 'done' : 'wait';
        return node;
    }

    function firstVisiblePara() {
        for (const node of parasBox.children) {
            if (node.offsetTop + node.offsetHeight > reader.scrollTop) return Number(node.dataset.para);
        }
        return win.first;
    }

    function updateWhere() {
        if (readerBox.hidden || !paraIndex?.count) return;
        const pos = paraIndex.starts[firstVisiblePara()];
        readerWhere.textContent = `${sectionAt(sections, pos)?.title ?? ''} · 全书 ${percentAt(text.length, pos)}%`;
        buttons['reader-prev'].hidden = win.first <= 0;
        buttons['reader-next'].hidden = win.last >= paraIndex.count;
        if (job && job.readPos !== pos) {
            job.readPos = pos;
            scheduleSave();
        }
    }

    function renderWindow() {
        const nodes = [];
        for (let i = win.first; i < win.last; i++) nodes.push(paraNode(i));
        parasBox.replaceChildren(...nodes);
    }

    function closeReader() {
        readerBox.hidden = true;
        pickBox.hidden = true;
        pickedPara = -1;
        hit = { para: -1, words: [] };
        parasBox.replaceChildren();
    }

    /** 打开正文并翻到 pos 所在的那一段。words：搜索命中的词，在那一段里标出来。 */
    function openReader(pos, words = null) {
        if (!paraIndex?.count) return;
        const para = paraAt(paraIndex, pos);
        hit = words ? { para, words } : { para: -1, words: [] };
        win = windowAround(paraIndex, para);
        renderWindow();
        readerBox.hidden = false;
        const node = parasBox.querySelector(`[data-para="${para}"]`);
        // 留出上面两三行：看得见前一段，才知道点中的是哪儿
        reader.scrollTop = Math.max(0, (node?.offsetTop ?? 0) - reader.clientHeight * 0.2);
        updateWhere();
        readerBox.scrollIntoView({ block: 'nearest' });
        refresh();
    }

    /** 往前或往后接一屏。接完把滚动位置按同一段对齐，不然往前翻时正文会跳一下。 */
    function growReader(dir) {
        const next = growWindow(paraIndex, win, dir);
        if (next.first === win.first && next.last === win.last) return;
        const anchor = dir > 0 ? parasBox.lastElementChild : parasBox.firstElementChild;
        const before = anchor?.offsetTop ?? 0;
        if (dir > 0) {
            for (let i = win.last; i < next.last; i++) parasBox.append(paraNode(i));
            for (let i = 0; i < next.dropped; i++) parasBox.firstElementChild?.remove();
        } else {
            const nodes = [];
            for (let i = next.first; i < win.first; i++) nodes.push(paraNode(i));
            parasBox.prepend(...nodes);
            for (let i = 0; i < next.dropped; i++) parasBox.lastElementChild?.remove();
        }
        win = { first: next.first, last: next.last };
        reader.scrollTop += (anchor?.offsetTop ?? 0) - before;
        updateWhere();
    }

    let scrollFrame = 0;
    reader.addEventListener('scroll', () => {
        if (scrollFrame) return;
        scrollFrame = requestAnimationFrame(() => {
            scrollFrame = 0;
            // 快翻到底时自动接上后面的；往前不自动接（接上会把内容往下顶，手一抖就停不下来），用按钮
            if (reader.scrollHeight - reader.scrollTop - reader.clientHeight < 300 && win.last < paraIndex.count) growReader(1);
            else updateWhere();
        });
    });
    buttons['reader-prev'].addEventListener('click', () => growReader(-1));
    buttons['reader-next'].addEventListener('click', () => growReader(1));
    buttons['reader-close'].addEventListener('click', () => {
        closeReader();
        refresh();
    });

    function showPick() {
        for (const node of parasBox.querySelectorAll('[data-picked]')) delete node.dataset.picked;
        const node = parasBox.querySelector(`[data-para="${pickedPara}"]`);
        if (node) node.dataset.picked = '1';
        const start = paraIndex.starts[pickedPara];
        const body = paraText(text, paraIndex, pickedPara);
        const existing = spotAt(start);
        pickBox.hidden = false;
        $('[data-pick-where]').textContent = `选中：${sectionAt(sections, start)?.title ?? ''} · 全书 ${percentAt(text.length, start)}% ·「${body.slice(0, 40)}${body.length > 40 ? '…' : ''}」`;
        if (existing) {
            pickWant.value = existing.want ?? '';
            pickTarget.value = String(existing.target ?? DEFAULT_TARGET);
            pickReplace.checked = Boolean(existing.replace);
        }
        $('[data-pick-label]').textContent = pickReplace.checked ? '把这一段改成什么' : '在这一段后面写什么';
        buttons['pick-run'].textContent = existing?.result ? '重新写这一处' : '写这一处';
        buttons['pick-add'].textContent = existing ? '更新这一处的要求' : '先加进队列';
        pickStatus.textContent = existing ? '这一段已经在队列里了（见下面第四步）。' : '';
        refresh();
    }

    parasBox.addEventListener('click', event => {
        const node = event.target.closest?.('p[data-para]');
        if (!node || running) return;
        pickedPara = Number(node.dataset.para);
        showPick();
    });
    pickReplace.addEventListener('change', () => {
        $('[data-pick-label]').textContent = pickReplace.checked ? '把这一段改成什么' : '在这一段后面写什么';
    });

    /** 把点中的这一段加进队列（已经在队列里就更新它的要求）。返回那一处。 */
    function queuePicked() {
        const target = Math.max(0, Math.round(Number(pickTarget.value) || 0));
        const fresh = pickedSpot({ text, index: paraIndex, sections, para: pickedPara, replace: pickReplace.checked, want: pickWant.value.trim(), target });
        let spot = job.spots.find(other => other.id === fresh.id);
        if (spot) {
            // 接在后面 ↔ 重写这一段 换了的话，上一次的结果是按另一种放法排的，不能留着
            if (Boolean(spot.replace) !== fresh.replace) {
                spot.result = null;
                spot.status = 'pending';
            }
            Object.assign(spot, { want: fresh.want, target: fresh.target, replace: fresh.replace });
        } else {
            spot = fresh;
            job.spots.push(spot);
            job.spots.sort((a, b) => a.pos - b.pos);
        }
        // 字数记成这本书的默认值：一本书里各处要的长短通常差不多
        job.target = target;
        openSpots.add(spot.id);
        return spot;
    }

    function markQueued() {
        for (const node of parasBox.children) {
            const spot = spotAt(paraIndex.starts[Number(node.dataset.para)]);
            if (spot) node.dataset.queued = spot.status === 'done' ? 'done' : 'wait';
            else delete node.dataset.queued;
        }
    }

    function showSpot(spot) {
        openSpots.add(spot.id);
        renderQueue();
        queueBox.querySelector(`[data-spot="${spot.id}"]`)?.scrollIntoView({ block: 'nearest' });
    }

    buttons['pick-add'].addEventListener('click', async () => {
        if (pickedPara < 0) return;
        const spot = queuePicked();
        await saveJob();
        renderQueue();
        showPick();
        pickStatus.textContent = `已加进队列：${spot.sectionTitle}。可以接着翻、接着点别处，都点完了到下面第四步一起生成。`;
    });
    buttons['pick-run'].addEventListener('click', async () => {
        if (pickedPara < 0 || running) return;
        const spot = queuePicked();
        await saveJob();
        pickStatus.textContent = '正在写，写完在下面第四步里看。';
        await runSpots([spot]);
        pickStatus.textContent = spot.result?.patches?.[0]?.edit ? '写好了，在下面第四步里看。' : '这次没写成，原因在下面第四步里。';
        showSpot(spot);
    });

    function runFind() {
        const query = findInput.value.trim();
        if (!query || !paraIndex) return;
        const result = searchBook(text, paraIndex, sections, query);
        findList.replaceChildren();
        const row = (label, snippet, onClick) => {
            const button = el('button', 'novel-workflow-hit');
            button.type = 'button';
            button.append(el('span', '', label), el('span', 'novel-workflow-hint', snippet));
            button.addEventListener('click', onClick);
            findList.append(button);
        };
        for (const section of result.chapters.slice(0, 30)) {
            row(`章 · ${section.title}`, `全书 ${percentAt(text.length, section.start)}%`, () => openReader(section.start));
        }
        for (const item of result.hits) {
            row(`${item.title} · ${item.percent}%`, item.snippet, () => openReader(item.pos, result.words));
        }
        findList.hidden = !findList.children.length;
        const parts = [];
        if (result.chapters.length) parts.push(`标题对得上的有 ${result.chapters.length} 章${result.chapters.length > 30 ? '（只列出前 30 章）' : ''}`);
        if (result.total) {
            parts.push(`正文里 ${result.total}${result.capped ? ' 处以上' : ' 处'}${result.hits.length < result.total ? `（只列出前 ${result.hits.length} 处，再加一个词能缩小范围）` : ''}`
                + `${result.fuzzy ? '，是按粘贴的原句找的（标点不一样也算）' : ''}`);
        }
        findStatus.textContent = parts.length
            ? `${parts.join('；')}。点一条到正文里看。`
            : '没找到。换个词试试（两个词是要求同时出现在一段里或相邻几段），或者按百分比跳过去翻。';
    }
    buttons['find-run'].addEventListener('click', runFind);
    buttons.jump.addEventListener('click', () => {
        if (percentInput.value.trim() === '') return;
        openReader(posAtPercent(text.length, percentInput.value));
    });
    buttons['read-start'].addEventListener('click', () => openReader(0));
    buttons['read-last'].addEventListener('click', () => openReader(job.readPos ?? 0));
    // 酒馆的弹窗会把回车当成「确定」关掉弹窗：在这两个框里回车是想搜、想跳，拦下来自己处理
    for (const [input, run] of [[findInput, runFind], [percentInput, () => buttons.jump.click()]]) {
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            run();
        });
    }

    /* ---- 补丁预览 ---- */

    function patchView(patch, onToggle) {
        const box = el('div', 'novel-workflow-change');
        const head = el('label', 'novel-workflow-change-head');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = Boolean(patch.on);
        // 对不上原文的补丁永远不能勾：refresh 按 locked 判断，不然生成结束时会把它一起解禁
        check.dataset.spotAction = '1';
        if (!patch.edit) check.dataset.locked = '1';
        check.disabled = !patch.edit;
        check.addEventListener('change', () => {
            patch.on = check.checked;
            onToggle();
        });
        const kind = { insert: '插入', replace: '替换', reroute: '改写到结尾' }[patch.type] ?? patch.type;
        const size = patch.edit ? (patch.removed ? `换掉原文 ${patch.removed} 字，写成 ${patch.added} 字` : `插入 ${patch.added} 字`) : '';
        head.append(check, el('span', '', `${kind}${size ? ` · ${size}` : ''}`));
        box.append(head);
        if (patch.error) {
            const line = el('div', 'novel-workflow-hint', patch.fixed ? `用不了：${patch.error}` : `用不了：${patch.error}。原句：「${patch.anchor || '（空）'}」`);
            line.dataset.tone = 'warn';
            box.append(line);
        }
        for (const warn of patch.warn ?? []) {
            const line = el('div', 'novel-workflow-hint', warn);
            line.dataset.tone = 'warn';
            box.append(line);
        }
        const pre = el('pre', 'novel-workflow-diff');
        // 作者点中位置写出来的是一整段正文，要在这里通读：框放高，前面的原文多带一点
        if (patch.fixed) pre.classList.add('novel-workflow-diff-tall');
        if (patch.edit) {
            const { start, end, insert } = patch.edit;
            const removed = text.slice(start, end);
            pre.append(
                document.createTextNode(`……${text.slice(Math.max(0, start - (patch.fixed ? 120 : 80)), start)}`),
                ...(removed ? [el('del', '', removed.length > 300 ? `${removed.slice(0, 150)}……（共 ${removed.length} 字）……${removed.slice(-80)}` : removed)] : []),
                el('ins', '', insert),
                document.createTextNode(`${text.slice(end, end + (patch.fixed ? 160 : 60))}……`),
            );
        } else {
            // 没按格式写的回复照样给作者看开头：是被拒了、是预设带出来的开场白，还是只差一个标记，一眼就知道
            pre.textContent = patch.fixed && patch.content ? `模型回复的开头：\n${patch.content}` : patch.content || '（没有内容）';
        }
        box.append(pre);
        return box;
    }

    function renderQueue() {
        queueBox.replaceChildren();
        if (!job) return;
        for (const spot of job.spots) {
            const item = el('details');
            item.dataset.spot = spot.id;
            item.open = openSpots.has(spot.id);
            item.addEventListener('toggle', () => {
                if (item.open) openSpots.add(spot.id);
                else openSpots.delete(spot.id);
            });
            const mark = { done: '✓', failed: '✗', running: '…', pending: '○' }[spot.status] ?? '○';
            const patches = spot.result?.patches ?? [];
            const usable = patches.filter(patch => patch.edit).length;
            const on = patches.filter(patch => patch.on).length;
            let summaryText = spot.note || (spot.status === 'pending' ? '待生成' : '');
            if (spot.status === 'done' && spot.at) {
                summaryText = `${usable ? `写了 ${patches[0].added} 字${on ? '' : '，没勾'}` : '没写成'}${spot.note ? ' · ⚠ 见说明' : ''}`;
            } else if (spot.status === 'done') {
                summaryText = `${usable} 处改动，勾了 ${on} 处${spot.result.complete ? '' : '（回复可能不完整）'}${spot.note ? ' · ⚠ 重新生成失败' : ''}`;
            }
            const short = spot.snippet ? `「${spot.snippet.slice(0, 24)}…」` : '';
            const where = spot.at
                ? `${spot.sectionTitle} · ${percentAt(text.length, spot.pos)}% · ${spot.replace ? `重写${short}` : `${short}之后`}`
                : `${spot.sectionTitle}${short || '（整章）'}`;
            item.append(el('summary', '', `${mark} ${where} · ${summaryText}`));
            const want = el('textarea', 'text_pole');
            want.rows = 2;
            want.placeholder = spot.snippet ? '这一处的补充要求（可不填）' : '整章加料：写清楚加在哪、加什么';
            want.value = spot.want ?? '';
            want.addEventListener('input', () => {
                spot.want = want.value;
                scheduleSave();
            });
            if (spot.note && spot.status === 'done') {
                const warn = el('div', 'novel-workflow-hint', spot.note);
                warn.dataset.tone = 'warn';
                item.append(warn);
            }
            const wantLabel = el('label', '', '这一处的要求');
            wantLabel.append(want);
            item.append(wantLabel);
            if (spot.at) {
                const row = el('div', 'novel-workflow-find');
                const label = el('label', '', '大约 ');
                const target = el('input', 'text_pole novel-workflow-narrow');
                target.type = 'number';
                target.min = '0';
                target.step = '100';
                target.value = String(spot.target ?? DEFAULT_TARGET);
                target.addEventListener('input', () => {
                    spot.target = Math.max(0, Math.round(Number(target.value) || 0));
                    scheduleSave();
                });
                label.append(target, ' 字');
                row.append(label, el('span', 'novel-workflow-hint', '填 0 是不限'));
                item.append(row);
            }
            const actions = el('div', 'novel-workflow-actions');
            const regen = el('button', 'menu_button', spot.result ? '重新生成这一处' : '只生成这一处');
            regen.type = 'button';
            regen.dataset.spotAction = '1';
            regen.addEventListener('click', () => void runSpots([spot]));
            actions.append(regen);
            if (spot.at) {
                const look = el('button', 'menu_button', '在正文里看');
                look.type = 'button';
                look.dataset.spotAction = '1';
                look.addEventListener('click', () => {
                    openReader(spot.pos);
                    pickedPara = paraAt(paraIndex, spot.pos);
                    showPick();
                });
                actions.append(look);
            }
            const remove = el('button', 'menu_button', '移出队列');
            remove.type = 'button';
            remove.dataset.spotAction = '1';
            remove.addEventListener('click', async () => {
                job.spots = job.spots.filter(other => other !== spot);
                openSpots.delete(spot.id);
                await saveJob();
                renderQueue();
                if (candidates.length) renderCandidates(0);
                refresh();
            });
            actions.append(remove);
            item.append(actions);
            for (const patch of patches) {
                item.append(patchView(patch, () => {
                    scheduleSave();
                    refresh();
                }));
            }
            if (spot.at && draftOf(spot)) {
                // 不满意时不用从头再抽一次：说哪里不对，带着上一稿让模型改
                const feedback = el('textarea', 'text_pole');
                feedback.rows = 2;
                feedback.placeholder = '例：对白太少；她不会这么主动；结尾收得太急，多写一段。';
                feedback.value = spot.feedback ?? '';
                feedback.addEventListener('input', () => {
                    spot.feedback = feedback.value;
                    scheduleSave();
                });
                const feedbackLabel = el('label', '', '对这一稿的意见');
                feedbackLabel.append(feedback);
                const redo = el('button', 'menu_button', '按意见重写');
                redo.type = 'button';
                redo.dataset.spotAction = '1';
                redo.addEventListener('click', () => void runSpots([spot], { feedback: feedback.value }));
                const redoRow = el('div', 'novel-workflow-actions');
                redoRow.append(redo, el('span', 'novel-workflow-hint', '带着这一稿和意见重写；「重新生成这一处」是不看这一稿、从头另写'));
                item.append(feedbackLabel, redoRow);
            }
            if (spot.result?.log) item.append(el('div', 'novel-workflow-hint', `记录：${spot.result.log}`));
            queueBox.append(item);
        }
        if (paraIndex && !readerBox.hidden) markQueued();
        refresh();
    }

    function renderWhole() {
        wholeResult.replaceChildren();
        const result = job?.whole.result;
        if (!result) return;
        if (!result.patches.length) wholeResult.append(el('div', 'novel-workflow-hint', '模型没有按格式给出改动，可以重新生成。'));
        for (const patch of result.patches) {
            wholeResult.append(patchView(patch, () => {
                scheduleSave();
                refresh();
            }));
        }
        if (result.log) wholeResult.append(el('div', 'novel-workflow-hint', `记录：${result.log}`));
    }

    /* ---- 生成 ---- */

    /**
     * 发一次请求，回复被截断（没写【完】）就带着已写的末尾接着要，最多 more 次，拼起来再拆。
     */
    async function ask({ system, material, promptId, more, signal, onMore, prose = false }) {
        // prose：作者点中位置的那条路，回复是〓正文〓 + 〓记录〓；否则是补丁
        const parse = prose ? parseProse : parsePatches;
        const send = user => runTask(getContext(), 'spice', {
            promptId, system, user, signal,
            format: prose ? AT_FORMAT : SPICE_FORMAT, lead: prose ? AT_LEAD : SPICE_LEAD, reminder: prose ? AT_REMINDER : SPICE_REMINDER,
            markers: prose ? AT_MARKERS : ['〓插入〓', '〓替换〓', '〓改写到结尾〓', '〓记录〓'],
        });
        let raw = await send(material);
        let parsed = parse(raw);
        // 连标记都没有的回复不接着要：那不是被截断，是模型没按格式写，接下去也拆不出正文
        for (let i = 0; i < more && !parsed.complete && !parsed.missing; i++) {
            onMore?.(i + 1);
            raw += await send(continueRequest(material, raw));
            parsed = parse(raw);
        }
        return parsed;
    }

    /**
     * toasts：这次请求期间酒馆弹出的报错提示。走自定义地址、中转站时，抛出来的错误常常只有「Bad Request」，
     * 被拦的真正原因（PROHIBITED_CONTENT 这类）只在提示里，不一起看就认不出是被拦。
     */
    function errorNote(error, toasts = []) {
        const message = error?.message || '生成失败';
        const full = [message, ...toasts].join('\n');
        if (isBlockedError(full)) return { blocked: true, note: `被模型按内容拦下了：换一个模型，或换个预设再试（${full.replace(/\s+/g, ' ').slice(0, 80)}）` };
        if (isGenericError(message)) return { blocked: false, note: `接口只回了「${message.split('：').pop()}」，没说原因：常见是内容被拦，也可能是请求太长。换个模型或预设，再单独重试这一处` };
        return { blocked: false, note: message };
    }

    /** feedback：按意见重写（只对作者点中位置的那种、而且已经有一稿的才起作用）。 */
    async function runSpots(list, { feedback = null } = {}) {
        if (running) return;
        syncForm();
        running = true;
        stopRequested = false;
        refresh();
        const names = splitWords(namesInput.value);
        let finished = 0;
        // 连着两处失败就停：多半是模型或预设的问题（被拦、额度、地址错），接着跑只会一处处白白失败
        let failedInRow = 0;
        let failed = 0;
        // 请求成功、但回复里拆不出正文的（没按格式写）
        let missed = 0;
        let stopNote = '';
        try {
            for (const spot of list) {
                if (stopRequested) break;
                spot.status = 'running';
                spot.note = '';
                renderQueue();
                runStatus.textContent = `正在写 ${spot.sectionTitle}（${finished + 1}/${list.length}）…`;
                controller = new AbortController();
                const releaseToasts = captureToasts();
                try {
                    const onMore = () => { runStatus.textContent = `${spot.sectionTitle} 的回复被截断了，接着要后半段…`; };
                    if (spot.at) {
                        const draft = draftOf(spot);
                        const material = atRequest({
                            title: job.title, text, sections, spot, globalWant: job.want, names, log: logFor(job.spots, spot),
                            redo: feedback !== null && draft ? { draft, feedback } : null,
                        });
                        const parsed = await ask({ system: AT_INSTRUCTIONS, material, promptId: 'spice', more: MORE_SPOT, signal: controller.signal, onMore, prose: true });
                        const fresh = { ...proseResult(text, spot, parsed, { style }), at: Date.now() };
                        // 这次没写成、而上一稿是好的：留着上一稿，别拿一份用不了的盖掉它
                        if (!fresh.patches[0].edit && draft) spot.note = `这次没写成，保留上一稿：${fresh.patches[0].error}`;
                        else {
                            spot.result = fresh;
                            if (!fresh.patches[0].edit) spot.note = `没写成：${fresh.patches[0].error}。可以重新生成，或者换个模型、预设`;
                        }
                        if (!spot.result.patches[0].edit) missed++;
                    } else {
                        const section = sectionAt(sections, spot.pos);
                        const region = regionFor(text, section, spot.pos);
                        const material = spotRequest({
                            title: job.title, text, sections, spot, region, globalWant: job.want, names, log: logFor(job.spots, spot),
                        });
                        const parsed = await ask({ system: SPOT_INSTRUCTIONS, material, promptId: 'spice', more: MORE_SPOT, signal: controller.signal, onMore });
                        const resolved = resolvePatches(text.slice(region.start, region.end), parsed.patches, { offset: region.start });
                        spot.result = { patches: resolved, log: parsed.log, complete: parsed.complete, at: Date.now() };
                        if (!resolved.length) spot.note = '模型没有按格式给出改动';
                    }
                    // 没写成的记成失败，不记成已生成：「生成还没写的」要能再带上它
                    spot.status = spot.at && !spot.result.patches[0].edit ? 'failed' : 'done';
                    finished++;
                    failedInRow = 0;
                } catch (error) {
                    const toasts = releaseToasts();
                    spot.status = spot.result ? 'done' : 'pending';
                    if (error?.name === ABORT_NAME) {
                        spot.note = '已暂停';
                        break;
                    }
                    const { blocked, note } = errorNote(error, toasts);
                    // 重新生成失败时保留上一次的结果（状态还是已生成），原因写在这一处的说明里
                    spot.status = spot.result ? 'done' : 'failed';
                    spot.note = spot.result ? `这次重新生成失败，保留上一次的结果：${note}` : note;
                    failedInRow++;
                    failed++;
                    // 被拦换一处多半也一样被拦，立刻停；别的错误（网络抖动）允许再试下一处，连着两处失败才停
                    if (blocked || failedInRow >= 2) {
                        stopNote = `${spot.sectionTitle}：${note}。${blocked ? '' : '连着两处失败，'}已停下。`;
                        break;
                    }
                } finally {
                    releaseToasts();
                    controller = null;
                    await saveJob();
                    renderQueue();
                }
            }
            if (stopNote) runStatus.textContent = stopNote;
            else {
                runStatus.textContent = `${stopRequested ? '已暂停' : '这一轮写完了'}：生成了 ${finished - missed} 处${missed ? `，${missed} 处模型没按格式写、没写成` : ''}${failed ? `，${failed} 处失败（展开看原因，可以单独重试）` : ''}。展开各处核对改动，勾选要的，再导出。`;
            }
        } finally {
            running = false;
            refresh();
        }
    }

    buttons.run.addEventListener('click', () => void runSpots(job.spots.filter(spot => spot.status !== 'done')));
    buttons.pause.addEventListener('click', () => {
        stopRequested = true;
        controller?.abort();
        runStatus.textContent = '正在暂停…';
    });

    buttons['whole-run'].addEventListener('click', async () => {
        if (running) return;
        syncForm();
        const want = [job.want, wholeWant.value].map(value => value.trim()).filter(Boolean).join('\n');
        if (!want) {
            wholeStatus.textContent = '请写下这次要加什么。';
            return;
        }
        running = true;
        stopRequested = false;
        refresh();
        controller = new AbortController();
        wholeStatus.textContent = `正在整本发出（${wan(text.length)} 字），回复可能要几分钟…`;
        const releaseToasts = captureToasts();
        try {
            const reroute = rerouteBox.checked;
            const parsed = await ask({
                system: wholeInstructions({ reroute }), material: wholeRequest({ title: job.title, text, want }), promptId: 'spiceWhole',
                more: MORE_WHOLE, signal: controller.signal,
                onMore: n => { wholeStatus.textContent = `回复被截断了，接着要第 ${n + 1} 段…`; },
            });
            const resolved = resolvePatches(text, parsed.patches, { allowReroute: reroute });
            job.whole.result = { patches: resolved, log: parsed.log, complete: parsed.complete, at: Date.now() };
            job.whole.status = 'done';
            await saveJob();
            renderWhole();
            const usable = resolved.filter(patch => patch.edit).length;
            wholeStatus.textContent = `生成了 ${resolved.length} 处改动，${usable} 处在原文里对上了${parsed.complete ? '' : '；回复没写完（接了几次还是被截断），最后一处可能不完整'}。核对后导出。`;
        } catch (error) {
            wholeStatus.textContent = error?.name === ABORT_NAME ? '已中止。' : errorNote(error, releaseToasts()).note;
        } finally {
            releaseToasts();
            controller = null;
            running = false;
            refresh();
        }
    });
    buttons['whole-pause'].addEventListener('click', () => {
        stopRequested = true;
        controller?.abort();
    });

    /* ---- 导出 ---- */

    function merged() {
        const result = applyEdits(text, jobEdits(job));
        const lines = changeList(sections, result.applied);
        if (result.skipped.length) lines.push('', `有 ${result.skipped.length} 处改动和别处改到了同一段原文，没有合进去：`, ...changeList(sections, result.skipped));
        return { ...result, lines };
    }

    buttons.export.addEventListener('click', () => {
        const result = merged();
        download(spicedFileName(job.title), result.text);
        exportStatus.textContent = `已导出：合进 ${result.applied.length} 处改动，${wan(text.length)} 字 → ${wan(result.text.length)} 字${result.skipped.length ? `；${result.skipped.length} 处和别处重叠没合进去（见改动清单）` : ''}。`;
        exportStatus.dataset.tone = result.skipped.length ? 'warn' : '';
    });
    buttons['export-changes'].addEventListener('click', () => {
        const result = merged();
        download(spicedFileName(job.title, '加料改动'), changesDoc(text, sections, result.applied, job.title));
        exportStatus.textContent = `已导出 ${result.applied.length} 处改动：每处带章名、全书百分比和前后各一段原文，照百分比能在阅读器里找到原来的位置。`;
        exportStatus.dataset.tone = '';
    });
    buttons['export-list'].addEventListener('click', () => {
        const result = merged();
        download(spicedFileName(job.title, '加料改动清单'), `《${job.title}》加料改动清单\n\n${result.lines.join('\n')}\n`);
    });

    await renderResume();
    refresh();
    await popup.show();
}
