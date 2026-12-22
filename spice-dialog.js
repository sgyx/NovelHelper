// 「原作加料」弹窗：一屏四块 —— 原文和范围 → 要加什么 → 结果（逐条勾、按意见重写、自己再加一处）→ 导出。
// 纯逻辑在 spice.js。为什么只剩这一条路见 spice.js 文件头。
import { runTask, findProfile, ABORT_NAME } from './llm.js';
import { getRoute, getSettings } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { captureToasts } from './autopilot.js';
import { cutChoices, decode, forgetChapters, hashText, isBlockedError, isGenericError } from './chunking.js';
import {
    SPICE_FORMAT, SPICE_INSTRUCTIONS, SPICE_LEAD, SPICE_MARKERS, SPICE_REMINDER, SPOT_INSTRUCTIONS,
    bookSections, changesText, continueRequest, itemEdits, locateIn, parsePatches, rangeOf, rangeRequest, rangeText, resolvePatches,
    sectionAt, applyEdits, forgetExcerpts, spicedFileName, spotPatch, spotRequest, wholeLimit,
} from './spice.js';

// 进度版本。加字段不要升：读到版本不对的进度会当没有，作者白花的钱就找不回来了
const JOB_VERSION = 1;
// 回复被截断时最多接着要几次
const MORE = 4;
// 预览里新内容前后各带多少字原文
const PEEK = 80;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : String(n));

// 原文和进度放 IndexedDB（酒馆自带的 localforage），和续写同一个实例。键前缀 pj: / pt:，
// 不用旧加料的 sj: / st:：旧进度的结构完全不同，读进来只会出错
let storeInstance = null;
function store() {
    const lf = globalThis.SillyTavern?.libs?.localforage ?? globalThis.localforage;
    storeInstance ??= lf.createInstance({ name: 'novel_writing_workflow' });
    return storeInstance;
}
const jobKey = hash => `pj:${hash}`;
const textKey = hash => `pt:${hash}`;

async function savedJobs() {
    const jobs = [];
    for (const key of await store().keys()) {
        if (!key.startsWith('pj:')) continue;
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

/** 加料这一步用的模型记过的单次上限（续写补档被接口拒过时记下的），一次能发多少字看它 */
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

/**
 * toasts：这次请求期间酒馆弹出的报错提示。走自定义地址、中转站时，抛出来的错误常常只有「Bad Request」，
 * 被拦的真正原因（PROHIBITED_CONTENT 这类）只在提示里，不一起看就认不出是被拦。
 */
function errorNote(error, toasts = []) {
    const message = error?.message || '生成失败';
    const full = [message, ...toasts].join('\n');
    if (isBlockedError(full)) return `被模型按内容拦下了：换一个模型，或换个预设再试（${full.replace(/\s+/g, ' ').slice(0, 80)}）`;
    if (isGenericError(message)) return `接口只回了「${message.split('：').pop()}」，没说原因：常见是内容被拦，也可能是请求太长。换个模型或预设，或者把加料范围缩小再试`;
    return message;
}

export async function showSpiceDialog({ getContext, notice }) {
    const root = el('section', 'novel-workflow-archive novel-workflow-spice');
    root.innerHTML = `
        <h3>原作加料</h3>
        <p class="novel-workflow-hint">在一段原文里加几段（比如把一笔带过的场面写出来），原文其余部分一字不动，导出加料后的文本。不碰对话和世界书。要改剧情走向、改结局，到「从别人的小说开始」里选「改写原作」。</p>
        <div data-saved></div>
        <div class="novel-workflow-section">
            <h4>原文</h4>
            <label>书名<input data-title class="text_pole"></label>
            <div class="novel-workflow-route-row">原作 txt<button data-pick type="button" class="menu_button">选择 txt 文件…</button><input data-file type="file" accept=".txt,text/plain" hidden></div>
            <details data-paste-box><summary>或者直接粘贴一段原文</summary>
                <textarea data-paste class="text_pole" rows="6" placeholder="粘贴要加料的那一段"></textarea>
                <div class="novel-workflow-actions"><button data-use-paste type="button" class="menu_button">用这一段</button></div>
            </details>
            <div data-range-box hidden>
                <label>加料范围：从 <span class="novel-workflow-hint">章号、章名里的字、全书百分比或一句原文；不填就是从头</span><input data-from class="text_pole" placeholder="例：118"></label>
                <label>到 <span class="novel-workflow-hint">同上，截到那一章末尾；不填就是到结尾</span><input data-to class="text_pole" placeholder="例：122"></label>
            </div>
            <span data-info role="status" class="novel-workflow-hint"></span>
        </div>
        <div class="novel-workflow-section">
            <h4>要加什么</h4>
            <label>用平常话写：加什么、写多细、哪些人、有什么忌讳<textarea data-want class="text_pole" rows="4" placeholder="例：第120章两人成亲那晚，原文一句「一夜无话」带过了，把洞房写出来，写细一点，两人从拘谨到放开。"></textarea></label>
            <label>涉及的人物（可以不填） <span class="novel-workflow-hint">填了的话，会把这几个人在加料范围之前的原文段落一起发过去，模型才知道两人之前是什么关系。几个名字用空格隔开</span><input data-names class="text_pole" placeholder="例：林风 苏晴"></label>
            <div class="novel-workflow-actions">
                <button data-start type="button" class="menu_button">开始加料</button>
                <button data-stop type="button" class="menu_button" hidden>停下</button>
            </div>
            <span data-status role="status" aria-live="polite" class="novel-workflow-hint"></span>
        </div>
        <div data-result-box class="novel-workflow-section" hidden>
            <h4>结果</h4>
            <p class="novel-workflow-hint">勾上的才会合进原文。不满意的写一句意见「按意见重写」，只重写那一处。</p>
            <div data-items></div>
            <details data-add-box><summary>我自己再加一处</summary>
                <label>放在这句原文后面 <span class="novel-workflow-hint">从加料范围里复制一句（标点对不上也行）</span><input data-add-at class="text_pole"></label>
                <label>写什么<input data-add-what class="text_pole" placeholder="例：加一段她的心理活动"></label>
                <div class="novel-workflow-actions"><button data-add type="button" class="menu_button">写这一处</button></div>
            </details>
        </div>
        <div data-export-box class="novel-workflow-section" hidden>
            <h4>导出</h4>
            <div class="novel-workflow-actions">
                <button data-export-all type="button" class="menu_button">导出整本加料版</button>
                <button data-export-range type="button" class="menu_button">只导出这一段</button>
                <button data-export-changes type="button" class="menu_button">只导出改动</button>
            </div>
            <span data-export-status class="novel-workflow-hint"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const titleInput = $('[data-title]');
    const fileInput = $('[data-file]');
    const fromInput = $('[data-from]');
    const toInput = $('[data-to]');
    const wantInput = $('[data-want]');
    const namesInput = $('[data-names]');
    const info = $('[data-info]');
    const status = $('[data-status]');
    const itemsBox = $('[data-items]');
    const picker = buildRoutePicker(getContext, ['spice'], { busy: () => busy, onChange: () => showRange() });
    $('[data-start]').closest('.novel-workflow-actions').before(picker.root);

    let text = '';
    let sections = [];
    let job = null;
    let range = null;
    let busy = false;
    let controller = null;

    const { Popup, POPUP_TYPE } = getContext();
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        // 请求还没回来就关掉：结果会写到已经关掉的弹窗上，钱白花
        onClosing: () => {
            if (busy) notice('正在加料，先点「停下」或等它回来再关（写好的会保存，下次打开还在）。', 'warning');
            else void saveJob();
            return !busy;
        },
    });

    async function saveJob() {
        if (!job) return;
        job.title = titleInput.value.trim() || job.title;
        job.from = fromInput.value.trim();
        job.to = toInput.value.trim();
        job.want = wantInput.value;
        job.names = namesInput.value;
        job.range = range && !range.error ? { start: range.start, end: range.end } : null;
        job.updatedAt = Date.now();
        try {
            await store().setItem(jobKey(job.hash), job);
        } catch (error) {
            console.warn('[novel-writing-workflow] 保存加料进度失败。', error);
        }
    }

    function refresh() {
        const ready = Boolean(text) && Boolean(range) && !range.error && !range.over;
        $('[data-start]').disabled = busy || !ready;
        $('[data-start]').textContent = job?.items?.length ? '再加料一次（结果加在下面）' : '开始加料';
        $('[data-stop]').hidden = !busy;
        $('[data-add]').disabled = busy || !ready;
        for (const node of root.querySelectorAll('[data-redo]')) node.disabled = busy;
        $('[data-result-box]').hidden = !job?.items?.length;
        $('[data-export-box]').hidden = !job?.items?.some(item => item.edit);
        $('[data-export-range]').hidden = job?.source === 'paste';
        $('[data-export-all]').textContent = job?.source === 'paste' ? '导出这一段加料版' : '导出整本加料版';
        fileInput.disabled = $('[data-pick]').disabled = $('[data-use-paste]').disabled = busy;
        picker.refresh();
    }

    /**
     * 「从 __ 到 __」落成范围，并说这一段多长、超没超一次能发的上限。
     * 对得上几处时（分卷后章号重编）用第一处，写出来让作者知道；要别的那处填更具体的章名或原句
     */
    function showRange() {
        info.dataset.tone = '';
        if (!text) {
            info.textContent = '';
            range = null;
            refresh();
            return;
        }
        const notes = [];
        const pick = (query, label) => {
            if (!query || job?.source === 'paste') return null;
            const { choices, error } = cutChoices(text, query);
            if (!choices.length) {
                notes.push(`「${label}」${error || '找不到'}`);
                return undefined;
            }
            if (choices.length > 1) notes.push(`「${label}」有 ${choices.length} 处对得上，用的是第一处（${choices[0].title}）；要别的那处，填更具体的章名或一句原文`);
            return choices[0];
        };
        const from = pick(fromInput.value.trim(), '从');
        const to = pick(toInput.value.trim(), '到');
        if (from === undefined || to === undefined) {
            range = { error: notes.join('；') };
        } else {
            range = rangeOf(text, sections, from, to);
        }
        if (range.error) {
            info.dataset.tone = 'warn';
            info.textContent = range.error;
            refresh();
            return;
        }
        const limit = wholeLimit(spiceCap(getContext()));
        const size = range.end - range.start;
        const where = range.first && range.last ? `（${range.first === range.last ? range.first : `${range.first} ～ ${range.last}`}）` : '';
        range.over = size > limit;
        if (range.over) {
            info.dataset.tone = 'warn';
            notes.unshift(`这一段约 ${wan(size)} 字${where}，超过一次能发的约 ${wan(limit)} 字，把范围缩小一些（填「从」「到」）`);
        } else notes.unshift(`这一段约 ${wan(size)} 字${where}`);
        info.textContent = `${notes.join('。')}。`;
        refresh();
    }

    async function loadText(raw, { title = '', charset = '', source }) {
        text = String(raw ?? '').replace(/\r\n?/g, '\n');
        sections = bookSections(text);
        const hash = hashText(text);
        const saved = await store().getItem(jobKey(hash));
        if (saved?.v === JOB_VERSION) {
            job = saved;
        } else {
            job = { v: JOB_VERSION, hash, title: title || '原作', source, charset, from: '', to: '', want: '', names: '', range: null, items: [], updatedAt: Date.now() };
            await store().setItem(textKey(hash), text);
        }
        titleInput.value = job.title;
        fromInput.value = job.from ?? '';
        toInput.value = job.to ?? '';
        wantInput.value = job.want ?? '';
        namesInput.value = job.names ?? '';
        $('[data-range-box]').hidden = job.source === 'paste';
        status.textContent = job.items.length ? `已接回上次的进度：${job.items.length} 处。` : '';
        showRange();
        renderItems();
        await saveJob();
    }

    /** 一次请求；回复被截断（没写〓记录〓也没【完】）就带着末尾接着要 */
    async function ask(system, material) {
        controller = new AbortController();
        const send = user => runTask(getContext(), 'spice', {
            system, user, signal: controller.signal, format: SPICE_FORMAT, lead: SPICE_LEAD, reminder: SPICE_REMINDER, markers: SPICE_MARKERS,
        });
        const release = captureToasts();
        try {
            let raw = await send(material);
            let parsed = parsePatches(raw);
            for (let i = 0; i < MORE && !parsed.complete && !parsed.missing; i++) {
                status.textContent = `回复被截断了，接着要第 ${i + 1} 次…`;
                raw += await send(continueRequest(material, raw));
                parsed = parsePatches(raw);
            }
            release();
            return parsed;
        } catch (error) {
            const toasts = release();
            if (error?.name === ABORT_NAME) throw error;
            throw new Error(errorNote(error, toasts));
        } finally {
            controller = null;
        }
    }

    const labelOf = edit => sectionAt(sections, edit?.start ?? 0)?.title ?? '';
    const nextId = () => (job.items.reduce((max, item) => Math.max(max, item.id ?? 0), 0) + 1);

    async function run(task) {
        busy = true;
        refresh();
        try {
            await task();
        } catch (error) {
            status.textContent = error?.name === ABORT_NAME ? '已停下。' : error.message || '生成失败。';
        } finally {
            busy = false;
            await saveJob();
            renderItems();
            refresh();
        }
    }

    $('[data-start]').addEventListener('click', () => void run(async () => {
        const material = rangeRequest({ title: titleInput.value.trim(), text, sections, range, want: wantInput.value, names: namesInput.value });
        status.textContent = `正在把这一段（约 ${wan(range.end - range.start)} 字）发给模型加料…`;
        const parsed = await ask(SPICE_INSTRUCTIONS, material);
        if (parsed.missing) throw new Error('回复里没有〓插入〓〓替换〓这些标记，拆不出要加的内容。多半是被预设带去写别的了，或者被拦了：换个模型或预设再试。');
        const resolved = resolvePatches(text.slice(range.start, range.end), parsed.patches, { offset: range.start });
        for (const patch of resolved) job.items.push({ ...patch, id: nextId(), label: patch.edit ? labelOf(patch.edit) : '' });
        const ok = resolved.filter(patch => patch.edit).length;
        status.textContent = `写好了 ${resolved.length} 处${ok < resolved.length ? `，其中 ${resolved.length - ok} 处在原文里找不到位置（标红的那几条，在它下面贴一句原文就能放过去）` : ''}。${parsed.complete ? '' : '回复最后还是断了，最后一处可能不完整。'}`;
    }));

    $('[data-stop]').addEventListener('click', () => controller?.abort());

    /** 按意见重写一处：位置不变，只发那一处附近；上一稿留着，可以换回去 */
    async function redo(item, feedback) {
        const spot = { type: item.type, anchor: item.anchor, start: item.edit.start, end: item.edit.end };
        const material = spotRequest({ title: titleInput.value.trim(), text, sections, spot, want: wantInput.value, names: namesInput.value, redo: { draft: item.content, feedback } });
        status.textContent = `正在按意见重写「${item.label}」这一处…`;
        const placed = spotPatch(text, spot, await ask(SPOT_INSTRUCTIONS, material));
        if (placed.error) throw new Error(placed.error);
        const previous = { content: item.content, edit: item.edit, added: item.added, removed: item.removed };
        Object.assign(item, placed, { previous, on: true, warn: [] });
        status.textContent = `「${item.label}」重写好了。`;
    }

    /** 找不到位置的那一处：作者贴一句原文，内容原样放过去，不再请求模型 */
    function place(item, sentence) {
        // 范围填错了（range.error）时也能放：在全文里找。不退到全文的话位置算出来是 NaN，卡片看着放好了、导出时却合不进去
        const where = range && !range.error ? range : { start: 0, end: text.length };
        const found = locateIn(text, where, sentence);
        if (found.error) {
            status.textContent = found.error;
            return;
        }
        const spot = { type: 'insert', anchor: sentence, start: found.start, end: found.end };
        const placed = spotPatch(text, spot, { patches: [{ type: 'insert', content: item.content }] });
        // 模型那一条本身就坏了（缺「内容」、内容是空的）：放不过去，说清楚，别把原来的报错盖掉
        if (placed.error) {
            status.textContent = `这一处没有能放的内容：${placed.error}。删掉它，或者用「我自己再加一处」重写一段。`;
            return;
        }
        Object.assign(item, placed, { error: '', label: labelOf(placed.edit) });
        status.textContent = `已放到「${item.label}」那句之后。`;
        void saveJob();
        renderItems();
        refresh();
    }

    $('[data-add]').addEventListener('click', () => {
        const sentence = $('[data-add-at]').value.trim();
        const what = $('[data-add-what]').value.trim();
        if (!sentence) {
            status.textContent = '先贴一句原文，告诉插件写在哪句后面。';
            return;
        }
        const found = locateIn(text, range, sentence);
        if (found.error) {
            status.textContent = found.error;
            return;
        }
        void run(async () => {
            const spot = { type: 'insert', anchor: sentence, start: found.start, end: found.end };
            const material = spotRequest({ title: titleInput.value.trim(), text, sections, spot, want: wantInput.value, names: namesInput.value, extra: what });
            status.textContent = '正在写这一处…';
            const placed = spotPatch(text, spot, await ask(SPOT_INSTRUCTIONS, material));
            if (placed.error) throw new Error(placed.error);
            job.items.push({ ...placed, id: nextId(), label: `${labelOf(placed.edit)}（自己加的）` });
            $('[data-add-at]').value = '';
            $('[data-add-what]').value = '';
            status.textContent = '写好了，在结果最下面。';
        });
    });

    function renderItems() {
        itemsBox.replaceChildren();
        for (const item of job?.items ?? []) {
            const box = el('div', 'novel-workflow-spice-item');
            box.dataset.tone = item.error ? 'error' : item.warn?.length ? 'warn' : '';
            const head = el('label', 'novel-workflow-change-head');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = Boolean(item.on && item.edit);
            check.disabled = !item.edit;
            check.addEventListener('change', () => {
                item.on = check.checked;
                void saveJob();
                refresh();
            });
            const size = !item.edit ? '' : item.type === 'replace' ? `换掉原文 ${item.removed} 字，写成 ${item.added} 字` : `插入 ${item.added} 字`;
            head.append(check, el('b', '', item.label || '找不到位置'), el('span', 'novel-workflow-hint', size ? ` · ${size}` : ''));
            box.append(head);
            const notes = [item.error ? `${item.error}（模型说接在「${item.anchor}」后面）` : '', ...(item.warn ?? [])].filter(Boolean);
            if (notes.length) box.append(el('p', 'novel-workflow-hint', notes.join('；')));
            const peek = el('div', 'novel-workflow-spice-peek');
            if (item.edit) {
                peek.append(
                    el('span', 'novel-workflow-spice-around', `……${text.slice(Math.max(0, item.edit.start - PEEK), item.edit.start)}`),
                    el('span', 'novel-workflow-spice-new', item.edit.insert),
                    el('span', 'novel-workflow-spice-around', `${text.slice(item.edit.end, item.edit.end + PEEK)}……`),
                );
            } else peek.append(el('span', 'novel-workflow-spice-new', item.content));
            box.append(peek);
            const row = el('div', 'novel-workflow-find');
            const input = el('input', 'text_pole novel-workflow-grow');
            const button = el('button', 'menu_button');
            button.type = 'button';
            button.dataset.redo = '1';
            if (item.edit) {
                input.placeholder = '意见，例：慢一点，多写她的反应';
                button.textContent = '按意见重写';
                button.addEventListener('click', () => void run(() => redo(item, input.value.trim())));
                row.append(input, button);
                if (item.previous) {
                    const back = el('button', 'menu_button', '换回上一稿');
                    back.type = 'button';
                    back.dataset.redo = '1';
                    back.addEventListener('click', () => {
                        const current = { content: item.content, edit: item.edit, added: item.added, removed: item.removed };
                        Object.assign(item, item.previous, { previous: current });
                        void saveJob();
                        renderItems();
                        refresh();
                    });
                    row.append(back);
                }
            } else {
                input.placeholder = '从原文里复制一句，放在它后面';
                button.textContent = '放到这句后面';
                button.addEventListener('click', () => place(item, input.value.trim()));
                row.append(input, button);
            }
            const drop = el('button', 'menu_button', '删掉这一处');
            drop.type = 'button';
            drop.dataset.redo = '1';
            drop.addEventListener('click', () => {
                job.items = job.items.filter(other => other !== item);
                void saveJob();
                renderItems();
                refresh();
            });
            row.append(drop);
            box.append(row);
            itemsBox.append(box);
        }
    }

    function exported(edits) {
        const result = applyEdits(text, edits);
        $('[data-export-status]').textContent = `合进了 ${result.applied.length} 处${result.skipped.length ? `，有 ${result.skipped.length} 处和别的改动改到了同一段原文，没合进去（取消勾选其中一处再导出）` : ''}。`;
        return result;
    }
    $('[data-export-all]').addEventListener('click', () => {
        const result = exported(itemEdits(job.items));
        download(spicedFileName(titleInput.value.trim()), result.text);
    });
    $('[data-export-range]').addEventListener('click', () => {
        if (!range || range.error) return;
        const edits = exported(itemEdits(job.items)).applied;
        download(spicedFileName(titleInput.value.trim(), '加料段'), rangeText(text, range, edits));
    });
    $('[data-export-changes]').addEventListener('click', () => {
        const edits = exported(itemEdits(job.items)).applied;
        download(spicedFileName(titleInput.value.trim(), '加料改动'), changesText(text, sections, edits, titleInput.value.trim()));
    });

    // 酒馆全局把 input[type=file] 隐藏了，用按钮代点
    $('[data-pick]').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
            const { text: decoded, charset } = decode(await file.arrayBuffer());
            await loadText(decoded, { title: titleInput.value.trim() || file.name.replace(/\.txt$/i, ''), charset, source: 'file' });
        } catch (error) {
            info.textContent = `读取失败：${error.message || error}`;
        }
        fileInput.value = '';
    });
    $('[data-use-paste]').addEventListener('click', async () => {
        const pasted = $('[data-paste]').value.trim();
        if (!pasted) return;
        await loadText(pasted, { title: titleInput.value.trim() || '粘贴的一段', source: 'paste' });
        $('[data-paste-box]').open = false;
    });
    for (const input of [fromInput, toInput]) {
        input.addEventListener('change', () => {
            showRange();
            void saveJob();
        });
        // 酒馆的弹窗把回车当「确定」：不拦下来，填完按回车会直接关掉弹窗
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            showRange();
        });
    }
    for (const input of [wantInput, namesInput, titleInput]) input.addEventListener('change', () => void saveJob());

    // 上次的进度：原文存在浏览器里，点一下接着用，不用重新选文件
    const saved = await savedJobs();
    if (saved.length) {
        const fold = el('details', 'novel-workflow-saved');
        fold.open = true;
        fold.append(el('summary', '', `保存的加料（${saved.length} 份）`));
        for (const item of saved) {
            const row = el('div', 'novel-workflow-saved-row');
            const open = el('button', 'menu_button', '打开');
            open.type = 'button';
            open.addEventListener('click', async () => {
                const stored = await store().getItem(textKey(item.hash));
                if (!stored) {
                    notice('这份加料的原文不在浏览器里了，请重新选择 txt。', 'warning');
                    return;
                }
                fold.open = false;
                await loadText(stored, { title: item.title, charset: item.charset, source: item.source });
            });
            const drop = el('button', 'menu_button', '丢弃');
            drop.type = 'button';
            drop.addEventListener('click', async () => {
                if (job?.hash === item.hash) return;
                await store().removeItem(jobKey(item.hash));
                await store().removeItem(textKey(item.hash));
                row.remove();
            });
            row.append(el('span', '', `《${item.title}》· ${item.items?.length ?? 0} 处`), open, drop);
            fold.append(row);
        }
        $('[data-saved]').append(fold);
    }

    refresh();
    await popup.show();
    // 认章节、人名位置的缓存里留着整本原文，弹窗关了就放掉
    forgetChapters();
    forgetExcerpts();
}
