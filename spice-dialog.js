// 原作加料弹窗：导入原作 → 找加料点（或短篇整本）→ 逐处生成补丁、勾选 → 导出加料版 txt。
// 不碰对话和世界书：原文和进度只存在浏览器里（酒馆自带的 localforage），结果只导出成文件。
// 纯逻辑在 spice.js。
import { decode, hashText, isBlockedError, isGenericError } from './chunking.js';
import { captureToasts } from './autopilot.js';
import { ABORT_NAME, findProfile, runTask } from './llm.js';
import { buildRoutePicker } from './route-picker.js';
import { getRoute, getSettings } from './settings.js';
import {
    DEFAULT_SCENE_WORDS, DEFAULT_SKIP_WORDS, SPICE_FORMAT, SPICE_LEAD, SPICE_REMINDER, SPOT_INSTRUCTIONS,
    applyEdits, bookSections, changeList, continueRequest, logFor, parsePatches, regionFor, resolvePatches,
    scanCandidates, sectionAt, spicedFileName, splitWords, spotRequest, wholeInstructions, wholeLimit, wholeRequest,
} from './spice.js';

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
        <p class="novel-workflow-hint">在写完的书上加内容，原文其余部分一字不动。长篇：找出一笔带过的场面（比如一入洞房就跳到第二天），一处一处写出来，每处只发那一章和前后几段，外加涉及人物在前文里的原文摘录，几百万字的书也不用整本补档。短篇：整本发给模型加情节，也可以从某处起改走向。生成的是补丁（在原文哪句之后插入、把哪句换掉），逐条看过、勾选后导出成「加料版」txt。原文和进度只存在这个浏览器里。</p>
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
                <label><input type="radio" name="nws-mode" value="spots" checked> 长篇逐处加料</label>
                <label><input type="radio" name="nws-mode" value="whole"> 短篇整本</label>
            </div>
            <span data-whole-hint class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section" data-spots-box hidden>
            <h4>第三步：找加料点</h4>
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
            <div class="novel-workflow-route-row">也可以直接指定一章：<input data-chapter class="text_pole" placeholder="章号或标题里的字，例：120 或 洞房花烛">
                <button data-add-chapter type="button" class="menu_button">加这一章</button></div>
            <span data-chapter-status class="novel-workflow-hint"></span>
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
    const buttons = Object.fromEntries(['scan', 'add-picked', 'add-chapter', 'run', 'pause', 'whole-run', 'whole-pause', 'export', 'export-list']
        .map(name => [name, $(`[data-${name}]`)]));

    let text = '';
    let sections = [];
    let job = null;
    let candidates = [];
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
        if (!job) return 0;
        const spotEdits = job.spots.flatMap(spot => spot.result?.patches ?? []).filter(patch => patch.on && patch.edit).length;
        const wholeEdits = (job.whole.result?.patches ?? []).filter(patch => patch.on && patch.edit).length;
        return job.mode === 'whole' ? wholeEdits : spotEdits;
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
        buttons.export.disabled = buttons['export-list'].disabled = running || !acceptedCount();
        for (const node of root.querySelectorAll('[data-spot-action]')) node.disabled = running || node.dataset.locked === '1';
        picker.refresh();
    }

    function showInfo() {
        if (!text) {
            info.textContent = '';
            return;
        }
        const named = sections.some(section => !section.title.startsWith('第 '));
        info.textContent = `${job?.charset ? `${job.charset} · ` : ''}${wan(text.length)} 字 · ${named ? `认出 ${sections.length} 章` : `没认出章节标题，按字数分成 ${sections.length} 段`}`;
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
    }

    async function openBook(source, saved, charset) {
        text = source;
        sections = bookSections(text);
        const hash = hashText(text);
        job = saved ?? (await store().getItem(jobKey(hash)));
        if (job?.v !== JOB_VERSION) {
            job = emptyJob(hash, titleInput.value.trim() || '小说', charset, text.length);
            await store().setItem(textKey(hash), text);
            await saveJob();
        }
        if (charset) job.charset = charset;
        applyJob(job);
        if (job.mode === 'whole' && !wholeAllowed()) root.querySelector('input[name="nws-mode"][value="spots"]').checked = true;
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
        const queued = new Set(job.spots.map(spot => spot.pos));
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
        if (job.spots.some(spot => spot.pos === pos)) return false;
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
            const line = el('div', 'novel-workflow-hint', `用不了：${patch.error}。原句：「${patch.anchor || '（空）'}」`);
            line.dataset.tone = 'warn';
            box.append(line);
        }
        for (const warn of patch.warn ?? []) {
            const line = el('div', 'novel-workflow-hint', warn);
            line.dataset.tone = 'warn';
            box.append(line);
        }
        const pre = el('pre', 'novel-workflow-diff');
        if (patch.edit) {
            const { start, end, insert } = patch.edit;
            const removed = text.slice(start, end);
            pre.append(
                document.createTextNode(`……${text.slice(Math.max(0, start - 80), start)}`),
                ...(removed ? [el('del', '', removed.length > 300 ? `${removed.slice(0, 150)}……（共 ${removed.length} 字）……${removed.slice(-80)}` : removed)] : []),
                el('ins', '', insert),
                document.createTextNode(`${text.slice(end, end + 60)}……`),
            );
        } else {
            pre.textContent = patch.content || '（没有内容）';
        }
        box.append(pre);
        return box;
    }

    function renderQueue() {
        queueBox.replaceChildren();
        if (!job) return;
        for (const spot of job.spots) {
            const item = el('details');
            const mark = { done: '✓', failed: '✗', running: '…', pending: '○' }[spot.status] ?? '○';
            const patches = spot.result?.patches ?? [];
            const usable = patches.filter(patch => patch.edit).length;
            const on = patches.filter(patch => patch.on).length;
            const summaryText = spot.status === 'done'
                ? `${usable} 处改动，勾了 ${on} 处${spot.result.complete ? '' : '（回复可能不完整）'}${spot.note ? ' · ⚠ 重新生成失败' : ''}`
                : spot.note || (spot.status === 'pending' ? '待生成' : '');
            item.append(el('summary', '', `${mark} ${spot.sectionTitle}${spot.snippet ? `「${spot.snippet.slice(0, 24)}…」` : '（整章）'} · ${summaryText}`));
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
            const actions = el('div', 'novel-workflow-actions');
            const regen = el('button', 'menu_button', spot.result ? '重新生成这一处' : '只生成这一处');
            regen.type = 'button';
            regen.dataset.spotAction = '1';
            regen.addEventListener('click', () => void runSpots([spot]));
            const remove = el('button', 'menu_button', '移出队列');
            remove.type = 'button';
            remove.dataset.spotAction = '1';
            remove.addEventListener('click', async () => {
                job.spots = job.spots.filter(other => other !== spot);
                await saveJob();
                renderQueue();
                if (candidates.length) renderCandidates(0);
                refresh();
            });
            actions.append(regen, remove);
            item.append(actions);
            for (const patch of patches) {
                item.append(patchView(patch, () => {
                    scheduleSave();
                    refresh();
                }));
            }
            if (spot.result?.log) item.append(el('div', 'novel-workflow-hint', `记录：${spot.result.log}`));
            queueBox.append(item);
        }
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
    async function ask({ system, material, promptId, more, signal, onMore }) {
        const send = user => runTask(getContext(), 'spice', {
            promptId, system, user, format: SPICE_FORMAT, lead: SPICE_LEAD, reminder: SPICE_REMINDER,
            markers: ['〓插入〓', '〓替换〓', '〓改写到结尾〓', '〓记录〓'], signal,
        });
        let raw = await send(material);
        let parsed = parsePatches(raw);
        for (let i = 0; i < more && !parsed.complete; i++) {
            onMore?.(i + 1);
            raw += await send(continueRequest(material, raw));
            parsed = parsePatches(raw);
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

    async function runSpots(list) {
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
                    const section = sectionAt(sections, spot.pos);
                    const region = regionFor(text, section, spot.pos);
                    const material = spotRequest({
                        title: job.title, text, sections, spot, region, globalWant: job.want, names, log: logFor(job.spots, spot),
                    });
                    const parsed = await ask({
                        system: SPOT_INSTRUCTIONS, material, promptId: 'spice', more: MORE_SPOT, signal: controller.signal,
                        onMore: () => { runStatus.textContent = `${spot.sectionTitle} 的回复被截断了，接着要后半段…`; },
                    });
                    const resolved = resolvePatches(text.slice(region.start, region.end), parsed.patches, { offset: region.start });
                    spot.result = { patches: resolved, log: parsed.log, complete: parsed.complete, at: Date.now() };
                    spot.status = 'done';
                    if (!resolved.length) spot.note = '模型没有按格式给出改动';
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
                runStatus.textContent = `${stopRequested ? '已暂停' : '这一轮写完了'}：生成了 ${finished} 处${failed ? `，${failed} 处失败（展开看原因，可以单独重试）` : ''}。展开各处核对改动，勾选要的，再导出。`;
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

    function chosenEdits() {
        if (job.mode === 'whole') {
            return (job.whole.result?.patches ?? []).filter(patch => patch.on && patch.edit).map(patch => ({ ...patch.edit, label: '整本' }));
        }
        return job.spots.flatMap(spot => (spot.result?.patches ?? []).filter(patch => patch.on && patch.edit).map(patch => ({ ...patch.edit })));
    }

    function merged() {
        const result = applyEdits(text, chosenEdits());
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
    buttons['export-list'].addEventListener('click', () => {
        const result = merged();
        download(spicedFileName(job.title, '加料改动清单'), `《${job.title}》加料改动清单\n\n${result.lines.join('\n')}\n`);
    });

    await renderResume();
    refresh();
    await popup.show();
}
