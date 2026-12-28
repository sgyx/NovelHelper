// 文风（可选功能）的弹窗层：文风对话里的入口小窗、参照小说、整合进世界书。纯逻辑在 voice.js / voice-ref.js，
// 方案见 doc/craft/book_style_requirement.md。
//
// 参照资料不另做注入，作为一条消息插进对话（作者看过再发，读完可以隐藏）：每轮都注入的话请求越聊越胖，
// 还要处理注入竞态、没有 Main Prompt 的预设把注入丢掉这些事。原文存本机 IndexedDB，对话元数据只记用过哪些样段。
import { METADATA_KEY, createWorldInfoEntry, setWIOriginalDataValue } from './st-api.js';
import { activeBook, assertSameChat, readBook } from './world-state.js';
import { saveBookData } from './snapshot.js';
import { baseBookName } from './backup-data.js';
import { applyRules, readRules } from './book-rules.js';
import { isDiscarded, readVolume, writeVolume } from './volume.js';
import { messageText } from './textfilter.js';
import { chapterBody, pickChapters } from './volume-export.js';
import { PLAN_PROMPT_SETS } from './plan-prompts.js';
import { cutChoices, decode, forgetChapters, hashText } from './chunking.js';
import { bookSections, rangeOf } from './spice.js';
import { MERGE_FORMAT, MERGE_INSTRUCTIONS, MERGE_MARKERS, SPEECH_KEYS, SPEECH_LIMITS, VOICE_LIMIT, checkVoice, copiedSpans, dropItems, latestSummary, mergeRequest, overlapItems, parseMerge, requirementItems, sampleTexts, setSpeech, splitSpeech } from './voice.js';
import {
    NOTES_INSTRUCTIONS, READ_DEFAULT_SEGMENTS, READ_INSTRUCTIONS, READ_NOTES_LIMIT, notesRequest, pickSamples, readRequest, readSegmentChars, readSegments,
    calibrationMessage, compareStats, refStats, sampleAt, sampleKind, sampleMessage, statsText,
} from './voice-ref.js';
import { loreNames, voiceNote } from './book-rules-dialog.js';
import { isLoreEntry } from './lore.js';
import { ABORT_NAME, findProfile, runTask } from './llm.js';
import { bookRegistry, getRoute, getSettings, saveVoiceRecord } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { captureToasts } from './autopilot.js';
import { isBlockedError, isGenericError } from './chunking.js';
import { takeEnd } from './endmark.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(text, primary = false) {
    const node = el('button', `menu_button${primary ? ' menu_button_primary' : ''}`, text);
    node.type = 'button';
    return node;
}

const wan = n => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n));

/** 这个任务用的模型记过的单次上限（续写补档被接口拒过时记下的），照原作加料的 spiceCap 只读不写 */
function routeCap(context, taskId) {
    const { profileId } = getRoute(context, taskId);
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
 * 报错说人话。toasts 是请求期间酒馆弹出的报错：走中转站时抛出来的错误常常只有「Bad Request」，
 * 被拦的真正原因只在提示里（和原作加料同一个处理）。
 */
function errorNote(error, toasts = []) {
    const message = error?.message || '请求失败';
    const full = [message, ...toasts].join('\n');
    if (isBlockedError(full)) return `被模型按内容拦下了：换一个模型，或换个预设再试（${full.replace(/\s+/g, ' ').slice(0, 80)}）`;
    if (isGenericError(message)) return `接口只回了「${message.split('：').pop()}」，没说原因：常见是内容被拦，也可能是请求太长。换个模型或预设，或者少读几段再试`;
    return message;
}

/** 发一次后台请求，报错整理成人话；中止原样抛出 */
async function ask(getContext, taskId, options) {
    const release = captureToasts();
    try {
        const raw = await runTask(getContext(), taskId, options);
        release();
        return raw;
    } catch (error) {
        const toasts = release();
        if (error?.name === ABORT_NAME) throw error;
        throw new Error(errorNote(error, toasts));
    }
}

/** 文风对话绑的主书名。文风对话开的时候就按主书绑（见 index.js 的 openVoiceChat），这里再过一次 baseBookName 保险 */
function voiceBook(context) {
    const volume = readVolume(context);
    if (!volume.styleChat) throw new Error('这不是文风对话。先点面板「本书设置」里的「文风对话」开一个。');
    const bound = context.chatMetadata?.[METADATA_KEY];
    if (!bound) throw new Error('这个文风对话没有绑定作品世界书。');
    return { volume, book: baseBookName(bound) };
}

/**
 * 「试写对比」「专项调整」插入时附在末尾的本书要求：讨论对话没有章节卡，正文要求不注入，
 * 不附上的话试写照的是模型自己的习惯，不是写正文时真正发出去的要求。读不到书就说明一句，不挡插入。
 */
export async function voiceRulesNote(getContext, data = null) {
    const context = getContext();
    const bound = context.chatMetadata?.[METADATA_KEY];
    let rules = null;
    if (bound) {
        try {
            // data：调用方刚读过的主书（校准文风开对话时为了取人名已经读了一遍），给了就不再整本读一次
            rules = readRules(data ?? await readBook(context, baseBookName(bound)));
        } catch (error) {
            console.warn('[novel-writing-workflow] 读取本书设置失败，试写没附上本书要求。', error);
        }
    }
    if (!rules) return '（插件没读到本书设置，这次没附上本书的写作要求。）';
    return [
        '【本书现在的写作要求】插件附上的，写正文时每章都会发给写作模型；试写、改写照它写。和上面这次要比较、要调的方面冲突时，以这次的为准。',
        `正文要求：\n${rules.write || '（没有）'}`,
        `文风：\n${rules.voice || '（还没有）'}`,
    ].join('\n');
}

/** 文风对话里点面板「文风」：参照小说、整合进世界书、再开一个文风对话 */
export async function showVoiceHub({ getContext, onRef, onMerge, onNew, onSpeech }) {
    const context = getContext();
    const root = el('div', 'novel-workflow-voice');
    root.append(el('h3', '', '文风'));
    root.append(el('p', 'novel-workflow-hint', '这是文风对话：在这里和 AI 定这本书的写法，不写正文。输入框上方「规划提示词」里有定文风的几步，顺序只是建议。'));
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let next = null;
    const rows = [
        ['参照小说', '导入想参照的小说（txt），看统计、挑样段，插进对话让模型读；长篇可以换一批再读', onRef],
        ['整合进世界书', '把对话里最后一份【文风小结】和现在的文风对比，检查一遍，确认后写进本书设置', onMerge],
        ['人物说话', '各人物条目开头的「说话」「对主角」两行放在一起改：专项调整里按人物调出来的结果写在这里，不进全书的文风', onSpeech],
        ['再开一个文风对话', '聊乱了想重来：新开一个，导入过的参照小说还在本机，不用重新选文件', onNew],
    ].filter(([, , run]) => run);
    for (const [label, desc, run] of rows) {
        const row = el('div', 'novel-workflow-actions');
        const go = button(label);
        go.addEventListener('click', async () => {
            next = run;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        });
        row.append(go, el('span', 'novel-workflow-hint', desc));
        root.append(row);
    }
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: false, leftAlign: true, okButton: '关闭' });
    await popup.show();
    if (next) await next();
}

/* ---- 参照小说 ---- */

// 和续写、加料同一个 localforage 实例；键前缀另起，不和加料的 pj: / pt: 混。
// vt: 原文，vm: 书名和字数（列「本机导入过的书」时不用把几百万字的原文都读出来）
let storeInstance = null;
function store() {
    const lf = globalThis.SillyTavern?.libs?.localforage ?? globalThis.localforage;
    if (!lf) throw new Error('酒馆没有提供本地存储（localforage），没法保存参照小说。');
    storeInstance ??= lf.createInstance({ name: 'novel_writing_workflow' });
    return storeInstance;
}
const textKey = hash => `vt:${hash}`;
const metaKey = hash => `vm:${hash}`;

async function savedBooks() {
    const books = [];
    for (const key of await store().keys()) {
        if (!key.startsWith('vm:')) continue;
        const meta = await store().getItem(key);
        if (meta?.hash) books.push(meta);
    }
    return books.sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0));
}

const nextFrame = () => new Promise(resolve => setTimeout(resolve, 0));

// 参照小说的统计按「全文指纹 + 范围」记在内存里：来回改范围、关了弹窗再开同一本同一段，不用把几百万字再数一遍。
// 只留最近几份，统计结果只有几 KB。给出去的是副本，插进对话、存进设置的那份被改了也不影响缓存
const STATS_CACHE_SIZE = 8;
const statsCache = new Map();
function cachedStats(hash, start, end, compute) {
    const key = `${hash}:${start}-${end}`;
    let value = statsCache.get(key);
    if (value) statsCache.delete(key);
    else value = compute();
    statsCache.set(key, value);
    while (statsCache.size > STATS_CACHE_SIZE) statsCache.delete(statsCache.keys().next().value);
    return structuredClone(value);
}

export async function showVoiceRefDialog({ getContext, notice, insert }) {
    const context = getContext();
    const { book } = voiceBook(context);
    // assertSameChat 比的是书名加对话，要拿 activeBook 的结果当基准
    const target = activeBook(context);

    const root = el('div', 'novel-workflow-voice');
    root.innerHTML = `
        <h3>参照小说</h3>
        <p class="novel-workflow-hint">导入想参照的小说：插件在本机数统计、挑几段原文，点「插入」拼成一条消息放进输入框，你看过再发，让模型读写法。
        原文只存在这台设备的浏览器里，不进对话、不进世界书；插进对话的统计和样段在聊天记录里，读完可以隐藏。长篇不用一次读完：「换一批」再插一轮，每轮读完取舍一下。</p>
        <div class="novel-workflow-actions">
            <select data-saved class="text_pole"><option value="">本机导入过的书…</option></select>
            <button data-pick type="button" class="menu_button">选 txt 文件</button>
            <button data-forget type="button" class="menu_button" disabled>从本机删掉这本</button>
            <input data-file type="file" accept=".txt,text/plain" hidden>
        </div>
        <label>书名<input data-title class="text_pole" type="text" placeholder="参照书的名字"></label>
        <div class="novel-workflow-book-rules-row">
            <label>从<input data-from class="text_pole" type="text" placeholder="章号、章名、百分比或一句原文；空着从头"></label>
            <label>到<input data-to class="text_pole" type="text" placeholder="空着到结尾"></label>
        </div>
        <p data-info class="novel-workflow-hint" role="status"></p>
        <label class="novel-workflow-change-head"><input data-use-stats type="checkbox" checked><span>插入统计（整个范围数出来的：句长、台词占比、叹号密度、高频词串……）</span></label>
        <pre data-stats class="novel-workflow-hint" hidden></pre>
        <h4>样段 <span data-batch class="novel-workflow-hint"></span></h4>
        <div data-samples></div>
        <div class="novel-workflow-actions">
            <button data-more type="button" class="menu_button" disabled>换一批</button>
            <input data-at class="text_pole" type="text" placeholder="按一句原文加一段：粘贴原文里的一句">
            <button data-add-at type="button" class="menu_button" disabled>加这一段</button>
        </div>
        <details data-paste-box><summary>粘贴一段别处写好的正文当样段（比如别的 AI 写的、你喜欢的）</summary>
            <label>名字<input data-paste-name class="text_pole" type="text" placeholder="例：某 AI 写的打斗"></label>
            <textarea data-paste class="text_pole" rows="5"></textarea>
            <button data-use-paste type="button" class="menu_button">加进样段</button>
        </details>
        <details data-read-box><summary>模型通读（可选，花钱）：长篇、小众书只看样段不够时，让模型分段读这个范围，写成一份笔记</summary>
            <p class="novel-workflow-hint">在范围里均匀取几段，每段让模型写一份写法观察，最后合成一份 ${READ_NOTES_LIMIT} 字以内的笔记，插入时和样段一起发进对话。进度存在本机，停下或关了弹窗再开能接着读。</p>
            <div data-read-route></div>
            <label>读几段<input data-read-count class="text_pole" type="number" min="1" max="30" value="${READ_DEFAULT_SEGMENTS}"></label>
            <p data-read-info class="novel-workflow-hint"></p>
            <div class="novel-workflow-actions">
                <button data-read-start type="button" class="menu_button" disabled>开始通读</button>
                <button data-read-stop type="button" class="menu_button" disabled>停下</button>
                <span data-read-status class="novel-workflow-hint" role="status"></span>
            </div>
            <label>通读笔记（可以改）<textarea data-read-notes class="text_pole" rows="8" placeholder="读完后显示在这里"></textarea></label>
            <label class="novel-workflow-change-head"><input data-use-notes type="checkbox" checked><span>插入通读笔记</span></label>
        </details>
        <div class="novel-workflow-actions">
            <button data-insert type="button" class="menu_button menu_button_primary" disabled>插入输入框</button>
            <span data-status class="novel-workflow-hint" role="status"></span>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const info = $('[data-info]');
    const status = $('[data-status]');
    const statsBox = $('[data-stats]');
    const list = $('[data-samples]');
    const titleInput = $('[data-title]');
    const fromInput = $('[data-from]');
    const toInput = $('[data-to]');

    let text = '';
    let hash = '';
    let sections = [];
    let range = null;
    let stats = null;
    // 当前这一批：[{ start, end, text, kind, zone, name, checked, pasted }]
    let samples = [];
    // batch 只用来打散挑样段的位置（每挑一次加一）；显示和消息里的「第几批」按这个对话里真正插入过几轮算
    let batch = 0;
    const round = () => (refOf()?.rounds ?? 0) + 1;

    const refOf = () => readVolume(getContext()).styleChat?.refs?.find(item => item.hash === hash) ?? null;
    const usedRanges = () => (refOf()?.used ?? []).filter(item => Number.isInteger(item.start) && Number.isInteger(item.end));

    // 模型通读：进度按「原文 + 范围 + 段数 + 每段字数」存，换了范围或段数就是另一份
    const notesArea = $('[data-read-notes]');
    const countInput = $('[data-read-count]');
    let reading = false;
    let controller = null;
    let readJob = null;
    let readPicker = null;
    const readPlan = () => {
        if (!text || !range || range.error) return null;
        const size = readSegmentChars(routeCap(getContext(), 'voiceRead'));
        const count = Math.max(1, Math.min(30, Number.parseInt(countInput.value, 10) || READ_DEFAULT_SEGMENTS));
        const segments = readSegments(text, { start: range.start, end: range.end, count, size });
        return { key: `vr:${hash}:${range.start}-${range.end}:${count}:${size}`, segments, chars: segments.reduce((sum, item) => sum + item.end - item.start, 0) };
    };
    async function loadReadJob() {
        const plan = readPlan();
        readJob = plan ? (await store().getItem(plan.key)) ?? { key: plan.key, observations: [], notes: '' } : null;
        notesArea.value = readJob?.notes ?? '';
        showReadInfo();
    }
    function showReadInfo() {
        const plan = readPlan();
        const done = readJob?.observations?.filter(Boolean).length ?? 0;
        $('[data-read-info]').textContent = plan
            ? `读 ${plan.segments.length} 段，共约 ${wan(plan.chars)} 字，加一次合成笔记；每段约 ${wan(Math.round(plan.chars / Math.max(1, plan.segments.length)))} 字（按这个模型记过的上限定）。${done ? `已经读完 ${done} 段。` : ''}`
            : '先导入参照小说、选好范围。';
        $('[data-read-start]').disabled = reading || !plan;
        $('[data-read-stop]').disabled = !reading;
        readPicker?.refresh();
    }

    function refresh() {
        const picked = samples.filter(item => item.checked);
        const notes = notesArea.value.trim() && $('[data-use-notes]').checked;
        $('[data-insert]').disabled = reading || (!picked.length && !(stats && $('[data-use-stats]').checked) && !notes);
        $('[data-more]').disabled = !text || !range || Boolean(range.error);
        $('[data-add-at]').disabled = !text;
        $('[data-forget]').disabled = !hash;
        const total = picked.reduce((sum, item) => sum + item.text.replace(/\s/g, '').length, 0);
        $('[data-batch]').textContent = samples.length ? `第 ${round()} 批，勾了 ${picked.length} 段，约 ${total} 字` : '';
    }

    function where(sample) {
        if (sample.pasted) return '';
        const section = sections.find(item => item.start <= sample.start && sample.start < item.end);
        return [sample.zone ? `${sample.zone}段` : '', section?.title ?? ''].filter(Boolean).join('·');
    }

    function renderSamples() {
        list.replaceChildren();
        samples.forEach((sample, index) => {
            const box = el('details', 'novel-workflow-voice-sample');
            const summary = el('summary');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = sample.checked;
            check.addEventListener('change', () => {
                sample.checked = check.checked;
                refresh();
            });
            check.addEventListener('click', event => event.stopPropagation());
            const size = sample.text.replace(/\s/g, '').length;
            summary.append(check, el('span', '', ` 样段${index + 1}：${sample.name || sample.kind}`), el('span', 'novel-workflow-hint', ` ${[where(sample), `${size} 字`].filter(Boolean).join('，')}`));
            const swap = button('换掉这一段');
            swap.hidden = Boolean(sample.pasted) || !text;
            swap.addEventListener('click', () => {
                const avoid = [...usedRanges(), ...samples];
                const fresh = pickSamples(text, { start: range.start, end: range.end, avoid, batch: batch * 100 + index + 7, budget: 1 })
                    .find(item => item.zone === sample.zone) ?? pickSamples(text, { start: range.start, end: range.end, avoid, batch: batch * 100 + index + 13, budget: 1 })[0];
                if (!fresh) {
                    status.textContent = '这个范围里找不到没用过的段落了。';
                    return;
                }
                samples[index] = { ...fresh, checked: true };
                renderSamples();
            });
            box.append(summary, el('pre', 'novel-workflow-overview-text', sample.text), swap);
            list.append(box);
        });
        refresh();
    }

    function showRange() {
        info.dataset.tone = '';
        if (!text) {
            range = null;
            refresh();
            return;
        }
        const notes = [];
        const pick = (query, label) => {
            if (!query) return null;
            const { choices, error } = cutChoices(text, query);
            if (!choices.length) {
                notes.push(`「${label}」${error || '找不到'}`);
                return undefined;
            }
            if (choices.length > 1) notes.push(`「${label}」有 ${choices.length} 处对得上，用的是第一处（${choices[0].title}）`);
            return choices[0];
        };
        const from = pick(fromInput.value.trim(), '从');
        const to = pick(toInput.value.trim(), '到');
        range = from === undefined || to === undefined ? { error: notes.join('；') } : rangeOf(text, sections, from, to);
        if (range.error) {
            info.dataset.tone = 'warn';
            info.textContent = range.error;
            refresh();
            return;
        }
        const span = range.first && range.last ? `${range.first} ～ ${range.last}` : '全书';
        info.textContent = [`全书约 ${wan(text.length)} 字，范围：${span}，约 ${wan(range.end - range.start)} 字`, ...notes].join('。');
        refresh();
        void loadReadJob().catch(error => console.warn('[novel-writing-workflow] 读取通读进度失败', error));
    }

    async function computeStats() {
        if (!range || range.error) return;
        statsBox.hidden = false;
        statsBox.textContent = '统计中…';
        // 几百万字要数一两秒：先让「统计中」显示出来
        await nextFrame();
        stats = cachedStats(hash, range.start, range.end, () => refStats(text.slice(range.start, range.end)));
        statsBox.textContent = statsText(stats);
        refresh();
    }

    function newBatch() {
        if (!range || range.error) return;
        batch += 1;
        const avoid = usedRanges();
        const pasted = samples.filter(item => item.pasted);
        samples = [...pickSamples(text, { start: range.start, end: range.end, avoid, batch: batch + avoid.length }).map(item => ({ ...item, checked: true })), ...pasted];
        status.textContent = samples.length ? '' : '这个范围里挑不出没用过的段落了：换个范围，或者按一句原文加一段。';
        renderSamples();
    }

    /**
     * stored：从「本机导入过的书」选回来的，就是存在 vt:<指纹> 下的那份（存的时候已经换好了换行，指纹就是键里的那个）。
     * 这种不重算指纹、不把几百万字原样再写一遍 IndexedDB，只更新书名记录里的使用时间
     */
    async function loadText(raw, { title, charset = '', stored = '' }) {
        text = String(raw ?? '').replace(/\r\n?/g, '\n');
        hash = stored || hashText(text);
        sections = bookSections(text);
        const meta = { hash, title: title || '参照书', size: text.length, charset, usedAt: Date.now() };
        if (!stored) await store().setItem(textKey(hash), text);
        await store().setItem(metaKey(hash), meta);
        titleInput.value = meta.title;
        // 这个对话里用过这本书：接着上次的范围
        const ref = refOf();
        fromInput.value = ref?.from ?? '';
        toInput.value = ref?.to ?? '';
        batch = (ref?.rounds ?? 0) * 10;
        stats = null;
        samples = [];
        showRange();
        await computeStats();
        newBatch();
        await fillSaved();
    }

    async function fillSaved() {
        const select = $('[data-saved]');
        select.replaceChildren(new Option('本机导入过的书…', ''));
        for (const meta of await savedBooks()) select.append(new Option(`${meta.title}（约 ${wan(meta.size)} 字）`, meta.hash));
        select.value = hash && [...select.options].some(option => option.value === hash) ? hash : '';
    }

    $('[data-saved]').addEventListener('change', async event => {
        const picked = event.target.value;
        if (!picked) return;
        const stored = await store().getItem(textKey(picked));
        const meta = await store().getItem(metaKey(picked));
        if (typeof stored !== 'string') {
            info.textContent = '本机找不到这本的原文了，重新选一次 txt 文件。';
            return;
        }
        await loadText(stored, { title: meta?.title, charset: meta?.charset, stored: picked });
    });
    // 酒馆全局把 input[type=file] 隐藏了，用按钮代点
    const fileInput = $('[data-file]');
    $('[data-pick]').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
            info.textContent = '读取中…';
            const { text: decoded, charset } = decode(await file.arrayBuffer());
            await loadText(decoded, { title: titleInput.value.trim() || file.name.replace(/\.txt$/i, ''), charset });
        } catch (error) {
            info.textContent = `读取失败：${error.message || error}`;
        }
        fileInput.value = '';
    });
    $('[data-forget]').addEventListener('click', async () => {
        if (!hash) return;
        await store().removeItem(textKey(hash));
        await store().removeItem(metaKey(hash));
        // 这本书的模型通读进度（vr:<指纹>:范围:段数:字数）一起删，不然书没了、进度还一直占着地方
        const readPrefix = `vr:${hash}:`;
        for (const key of await store().keys()) {
            if (key.startsWith(readPrefix)) await store().removeItem(key);
        }
        text = '';
        hash = '';
        samples = samples.filter(item => item.pasted);
        stats = null;
        statsBox.hidden = true;
        info.textContent = '已从本机删掉。已经插进对话的统计和样段还在聊天记录里。';
        renderSamples();
        await fillSaved();
    });
    for (const input of [fromInput, toInput]) {
        input.addEventListener('change', async () => {
            showRange();
            await computeStats();
            newBatch();
        });
    }
    $('[data-use-stats]').addEventListener('change', refresh);
    $('[data-more]').addEventListener('click', newBatch);
    $('[data-add-at]').addEventListener('click', () => {
        const query = $('[data-at]').value.trim();
        if (!query || !text) return;
        const at = text.indexOf(query);
        if (at < 0) {
            status.textContent = '原文里没找到这一句：要逐字照抄，或者短一点。';
            return;
        }
        const found = sampleAt(text, at);
        if (!found) {
            status.textContent = '从这一句往后凑不出一段。';
            return;
        }
        samples.push({ ...found, zone: '', checked: true });
        $('[data-at]').value = '';
        renderSamples();
    });
    $('[data-use-paste]').addEventListener('click', () => {
        const pasted = $('[data-paste]').value.trim();
        if (!pasted) return;
        samples.push({ text: pasted, kind: sampleKind(pasted), name: $('[data-paste-name]').value.trim() || '粘贴的一段', pasted: true, checked: true });
        $('[data-paste]').value = '';
        $('[data-paste-name]').value = '';
        $('[data-paste-box]').open = false;
        renderSamples();
    });

    countInput.addEventListener('change', () => void loadReadJob().catch(() => {}));
    notesArea.addEventListener('input', refresh);
    $('[data-use-notes]').addEventListener('change', refresh);
    readPicker = buildRoutePicker(getContext, ['voiceRead'], { busy: () => reading, onChange: () => void loadReadJob().catch(() => {}) });
    $('[data-read-route]').append(readPicker.root);
    $('[data-read-stop]').addEventListener('click', () => controller?.abort());
    $('[data-read-start]').addEventListener('click', async () => {
        const plan = readPlan();
        if (!plan || reading) return;
        reading = true;
        controller = new AbortController();
        const readStatus = $('[data-read-status]');
        showReadInfo();
        refresh();
        const title = titleInput.value.trim() || '参照书';
        try {
            readJob = { ...(readJob ?? {}), key: plan.key, observations: readJob?.observations ?? [] };
            for (const [index, segment] of plan.segments.entries()) {
                if (readJob.observations[index]) continue;
                readStatus.textContent = `正在读第 ${index + 1} / ${plan.segments.length} 段…`;
                const raw = await ask(getContext, 'voiceRead', {
                    system: READ_INSTRUCTIONS, user: readRequest({ title, index: index + 1, total: plan.segments.length, text: text.slice(segment.start, segment.end) }),
                    format: '这一段的写法观察，分条写，每条后面括号里引一句原文，600 字以内', signal: controller.signal,
                });
                readJob.observations[index] = String(raw ?? '').trim();
                // 每读完一段就存：中途停下、报错、关弹窗，读过的不白花钱
                await store().setItem(plan.key, readJob);
                showReadInfo();
            }
            readStatus.textContent = '正在合成笔记…';
            const raw = await ask(getContext, 'voiceRead', {
                system: NOTES_INSTRUCTIONS, user: notesRequest({ title, observations: readJob.observations }),
                format: `参照书笔记，按方面分条，${READ_NOTES_LIMIT} 字以内`, signal: controller.signal,
            });
            readJob.notes = takeEnd(String(raw ?? '')).text.trim();
            await store().setItem(plan.key, readJob);
            notesArea.value = readJob.notes;
            readStatus.textContent = '读完了，笔记在下面，可以改；插入时勾着「插入通读笔记」就会一起发进对话。';
        } catch (error) {
            readStatus.textContent = error?.name === ABORT_NAME ? '停下了，读过的段落已经存好，再点「开始通读」接着读。' : `${error.message || '通读失败'}（读过的段落已经存好）`;
        } finally {
            reading = false;
            controller = null;
            showReadInfo();
            refresh();
        }
    });

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    $('[data-insert]').addEventListener('click', async () => {
        const picked = samples.filter(item => item.checked);
        const useStats = Boolean(stats && $('[data-use-stats]').checked);
        const notes = $('[data-use-notes]').checked ? notesArea.value.trim() : '';
        if (!picked.length && !useStats && !notes) return;
        try {
            const live = getContext();
            assertSameChat(target, live);
            const title = titleInput.value.trim() || '参照书';
            const rangeLabel = range && !range.error && range.first && range.last ? `${range.first} ～ ${range.last}` : '';
            const message = sampleMessage({
                title, rangeLabel, batch: round(), stats: useStats ? stats : null, notes,
                samples: picked.map(item => ({ ...item, where: where(item) })),
            });
            // 记下这本书用过哪些段：换一批、再开文风对话时不重复。只记位置，原文在本机
            if (hash) {
                const volume = readVolume(live);
                const refs = (volume.styleChat.refs ?? []).filter(item => item.hash !== hash);
                const old = volume.styleChat.refs?.find(item => item.hash === hash);
                const used = [...(old?.used ?? []), ...picked.filter(item => !item.pasted).map(item => ({ start: item.start, end: item.end }))];
                refs.push({ hash, title, from: fromInput.value.trim(), to: toInput.value.trim(), used, rounds: (old?.rounds ?? 0) + 1 });
                await writeVolume(live, { ...volume, styleChat: { ...volume.styleChat, refs } });
                const meta = await store().getItem(metaKey(hash));
                if (meta) await store().setItem(metaKey(hash), { ...meta, title, usedAt: Date.now() });
            }
            // 记下参照书的统计：校准时拿本书正文和它比（存在每本书的全局记录里，整本备份带上）
            // 同一本、同一段、统计也一样（反复插几轮样段时）就不再存：存一次就要把整个酒馆设置文件传上服务器，
            // 作者的设置文件有好几 MB。at 只是记录时间，没有地方读它，不算进比较
            const saved = bookRegistry(getContext(), book).voice.reference;
            const same = saved && saved.title === title && saved.range === rangeLabel && JSON.stringify(saved.stats) === JSON.stringify(stats);
            if (useStats && !same) saveVoiceRecord(getContext(), book, { reference: { title, range: rangeLabel, stats, at: new Date().toISOString() } });
            if (notes && readJob) {
                readJob.notes = notes;
                await store().setItem(readJob.key, readJob);
            }
            assertSameChat(target, getContext());
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            await insert(message);
        } catch (error) {
            status.textContent = error.message || '插入失败。';
            notice(error.message || '插入参照样段失败。', 'error');
        }
    });

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        // 通读中关弹窗：先停下，读完的段落已经存了
        onClosing: () => {
            controller?.abort();
            return true;
        },
    });
    const shown = popup.show();
    try {
        await fillSaved();
    } catch (error) {
        info.textContent = error.message || '读取本机导入过的书失败。';
    }
    refresh();
    await shown;
    // 认章节的缓存里留着整本参照书，弹窗关了就放掉
    forgetChapters();
}

/* ---- 整合进世界书 ---- */

export async function showVoiceMergeDialog({ getContext, notice, messages, isBusy = () => false, onSaved }) {
    const context = getContext();
    const { book } = voiceBook(context);
    // assertSameChat 比的是书名加对话，要拿 activeBook 的结果当基准
    const target = activeBook(context);
    const chatMessages = messages(context);
    const found = latestSummary(chatMessages);
    // 对话里插过的参照样段：整合前查文风里有没有连着十几个字照抄样段
    const sources = sampleTexts(chatMessages);
    if (!found) throw new Error('这个对话里还没有成对的【文风小结】……【文风小结完】：先用「规划提示词」里的「文风小结」整理一份。被隐藏的回复不算。');
    const data = await readBook(context, book);
    const opened = readRules(data);
    const names = loreNames(data);

    const root = el('div', 'novel-workflow-voice');
    root.append(el('h3', '', '整合进世界书'));
    root.append(el('p', 'novel-workflow-hint',
        `把这个对话里最后一份【文风小结】写进《${book}》本书设置的【文风】栏。写进去以后每章写正文都会发给写作模型，审稿也按它查。下面可以直接改；标黄的只是提醒。`));

    const columns = el('div', 'novel-workflow-voice-columns');
    const oldBox = el('div', 'novel-workflow-book-rules-field');
    oldBox.append(el('b', '', '现在的文风'), el('pre', 'novel-workflow-overview-text', opened.voice || '（还没有）'));
    const newBox = el('label', 'novel-workflow-book-rules-field');
    const area = el('textarea', 'text_pole');
    area.rows = 12;
    area.value = found.text;
    newBox.append(el('b', '', '新的文风（来自对话里最后一份小结，可以改）'), area);
    columns.append(oldBox, newBox);
    root.append(columns);

    const checks = el('pre', 'novel-workflow-hint novel-workflow-voice-checks');
    root.append(checks);

    // 让模型合并新旧文风、找正文要求里的重复（花钱，点了才发）。结果填进右边的框，冲突列出来，重复的条目在下面标出
    const mergeBox = el('div', 'novel-workflow-section');
    const mergePicker = buildRoutePicker(getContext, ['voiceMerge'], { busy: () => merging || busy });
    const mergeActions = el('div', 'novel-workflow-actions');
    const mergeButton = button('让模型合并、找重复');
    const mergeStatus = el('span', 'novel-workflow-hint');
    mergeStatus.setAttribute('role', 'status');
    const undoButton = button('换回对话里的小结');
    undoButton.title = '不用合并稿，右边框换回对话里最后一份【文风小结】';
    undoButton.hidden = true;
    mergeActions.append(mergeButton, undoButton, mergeStatus);
    const conflictsBox = el('pre', 'novel-workflow-hint novel-workflow-voice-checks');
    conflictsBox.hidden = true;
    mergeBox.append(
        el('p', 'novel-workflow-hint', opened.voice
            ? '可选：现在已经有文风时，可以让模型把新旧两份合成一份、列出两边冲突的地方，顺便找出正文要求里重复的条目。合并结果会替换右边框里的内容，写入前还能改。'
            : '可选：让模型找出正文要求里和新文风重复的条目（现在没有旧文风，不用合并）。'),
        mergePicker.root,
        mergeActions,
        conflictsBox,
    );
    root.append(mergeBox);
    // 模型认为重复的条目（requirementItems 的下标），和本地找的一起列，模型找的标出来；都不默认勾
    let modelDups = [];
    let merging = false;

    // 【正文要求】里疑似重复的条目（一行连着写了几条编号的按编号拆开）：建书时文风多半写进了正文要求，整合后两处都有就是同一件事每章说两遍。只标出来，作者勾了才删
    const dupBox = el('div', 'novel-workflow-section');
    root.append(dupBox);
    let dupChecks = [];
    function renderDuplicates() {
        dupBox.replaceChildren();
        dupChecks = [];
        const local = overlapItems(opened.write, area.value);
        const all = requirementItems(opened.write);
        const lines = [...local];
        for (const index of modelDups) {
            const found = lines.find(item => item.index === index);
            if (found) found.reason = `${found.reason}；模型也认为重复`;
            else if (all[index]) lines.push({ index, text: all[index].text, reason: '模型认为重复' });
        }
        lines.sort((a, b) => a.index - b.index);
        if (!lines.length) return;
        dupBox.append(el('h4', '', '正文要求里可能和文风重复的条目'),
            el('p', 'novel-workflow-hint', '建书时文风多半已经写进了【正文要求】。两处都写，同一件事每章说两遍，模型容易过度执行。勾上的会从正文要求里删掉；不确定就别勾。'));
        for (const item of lines) {
            const row = el('label', 'novel-workflow-change-head');
            const check = el('input');
            check.type = 'checkbox';
            row.append(check, el('span', '', `${item.text}（${item.reason}）`));
            dupBox.append(row);
            dupChecks.push({ check, index: item.index });
        }
    }
    const showChecks = () => {
        const copied = copiedSpans(area.value, sources).map(span => `「${span}」：和插进对话的参照样段一字不差`);
        const note = [voiceNote(checkVoice(area.value, { names })), ...copied].filter(Boolean).join('\n');
        checks.textContent = note ? `提醒（不影响写入）：\n${note}` : `检查过了：没有重话、以后的剧情和具体人名，${VOICE_LIMIT} 字以内。`;
        checks.dataset.tone = note ? 'warn' : '';
    };
    area.addEventListener('input', showChecks);
    area.addEventListener('change', renderDuplicates);
    showChecks();
    renderDuplicates();

    const actions = el('div', 'novel-workflow-actions');
    const save = button('写进本书设置', true);
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    actions.append(save, status);
    root.append(actions);

    // 模型合并的结果，关掉弹窗再打开接着用
    let merged = null;
    function showMerge(parsed) {
        modelDups = parsed.dups;
        conflictsBox.textContent = parsed.conflicts.length ? `新旧冲突的地方（合并稿照新的写了，要改回去就在右边框里改）：\n${parsed.conflicts.map(line => `· ${line}`).join('\n')}` : '';
        conflictsBox.hidden = !parsed.conflicts.length;
        mergeStatus.textContent = `${opened.voice ? '合并好了，右边换成了合并稿。' : ''}${parsed.dups.length ? `模型找出正文要求里 ${parsed.dups.length} 条重复，在下面标出来了，要删的自己勾。` : '模型没找到正文要求里重复的条目。'}`;
        undoButton.hidden = !opened.voice;
        showChecks();
        renderDuplicates();
    }
    const lock = value => {
        merging = value;
        mergeButton.disabled = undoButton.disabled = save.disabled = area.disabled = value;
        mergePicker.refresh();
    };
    const keeper = createKeeper({
        getContext, kind: 'voiceMerge', busy: () => merging || busy,
        collect: () => merged && { ...merged, text: area.value, drop: dupChecks.filter(item => item.check.checked).map(item => item.index) },
    });
    // 旧文风、正文要求、对话里的小结有一样变了，合并稿和「第几条重复」就都对不上了
    const mergeKey = sourceKey([opened.voice, opened.write, found.text].join('\n〓\n'));
    function restore(saved) {
        if (saved.key !== mergeKey) {
            keeper.drop();
            mergeStatus.textContent = '上次合并之后，文风小结或本书设置又变了，那份合并稿不能用了，需要的话重新合并。';
            return;
        }
        merged = { key: saved.key, conflicts: saved.conflicts ?? [], dups: saved.dups ?? [] };
        area.value = String(saved.text ?? area.value);
        showMerge(merged);
        for (const item of dupChecks) item.check.checked = (saved.drop ?? []).includes(item.index);
        mergeStatus.textContent = `已恢复上次合并的结果（${savedTime(saved)}），没有重新请求。${mergeStatus.textContent}`;
    }
    undoButton.addEventListener('click', () => {
        merged = null;
        area.value = found.text;
        modelDups = [];
        conflictsBox.hidden = undoButton.hidden = true;
        mergeStatus.textContent = '已换回对话里的小结。';
        showChecks();
        renderDuplicates();
        void keeper.clear();
    });
    mergeButton.addEventListener('click', () => void keeper.run(async () => {
        if (merging || busy) return '';
        lock(true);
        mergeStatus.textContent = '请求中…';
        try {
            const raw = await ask(getContext, 'voiceMerge', {
                system: MERGE_INSTRUCTIONS, user: mergeRequest({ old: opened.voice, fresh: area.value, write: opened.write }),
                format: MERGE_FORMAT, markers: MERGE_MARKERS,
            });
            const parsed = parseMerge(raw, opened.write);
            if (!parsed) throw new Error('模型没按格式回（找不到「〓合并后的文风〓」），右边的内容没动。可以换个模型再试。');
            if (opened.voice) area.value = parsed.merged;
            merged = { key: mergeKey, conflicts: parsed.conflicts, dups: parsed.dups };
            showMerge(merged);
            await keeper.save();
            return '';
        } catch (error) {
            return mergeStatus.textContent = error.message || '请求失败。';
        } finally {
            lock(false);
        }
    }));

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let busy = false;
    save.addEventListener('click', async () => {
        if (merging) return;
        if (busy) return;
        const voice = area.value.trim();
        if (!voice) {
            status.textContent = '新的文风是空的。要清空文风，到本书设置里删。';
            return;
        }
        busy = true;
        save.disabled = true;
        status.textContent = '写入中…';
        try {
            if (isBusy()) throw new Error('自动写本卷正在运行，停下后再整合。');
            const live = getContext();
            assertSameChat(target, live);
            // 写前重读、和打开时比：弹窗开着时作者可能在本书设置里改过，或者别的流程写过，整份写回会冲掉
            const latest = await readBook(live, book);
            const now = readRules(latest);
            if (now.voice !== opened.voice || now.write !== opened.write) {
                throw new Error('打开这个窗口之后，本书设置的文风或正文要求被改过了。关掉重新打开，按最新的再整合。');
            }
            assertSameChat(target, getContext());
            const drop = dupChecks.filter(item => item.check.checked).map(item => item.index);
            const rules = { ...now, voice, write: drop.length ? dropItems(now.write, drop) : now.write };
            applyRules(latest, rules, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            await saveBookData(live, book, latest);
            await keeper.clear();
            notice(`已写进《${book}》本书设置的【文风】${drop.length ? `，从正文要求里删了 ${drop.length} 条` : ''}。之后每章写正文都会带上。`, 'success');
            onSaved?.();
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '写入失败。';
            notice(error.message || '整合文风失败。', 'error');
        } finally {
            busy = false;
            save.disabled = false;
        }
    });

    // 合并的请求没回来时也能关：结果照样会存，再打开接着用（以前一关就中断，等于白等）
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    void keeper.open({ lock, note: text => { mergeStatus.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}

/* ---- 校准文风（从卷对话开） ---- */

/** 这个对话里写过的各章（每章最后一版，作废的不算），照导出本卷的规则取：定稿时被隐藏的旧章也算 */
export function chatChapters(context) {
    const messages = (context.chat ?? [])
        .map((message, index) => ({ message, index }))
        .filter(({ message }) => !message.is_user && !isDiscarded(message))
        // 带上下标：不带的话 messageText 每条都要在整个对话里 indexOf 找自己，长的卷对话是平方级
        .map(({ message, index }) => ({ index, text: messageText(context, message, index) }));
    return pickChapters(messages).map(item => {
        const text = chapterBody(item.text);
        return { number: item.number, title: text.split('\n')[0], text: text.split('\n').slice(1).join('\n').trim(), size: [...text.replace(/\s/g, '')].length };
    });
}

/** 在卷对话里点「文风」：已经写了章的，问是定文风还是校准 */
export async function showVoiceStart({ getContext, chapters, onDefine, onCalibrate }) {
    const context = getContext();
    const root = el('div', 'novel-workflow-voice');
    root.append(el('h3', '', '文风'));
    root.append(el('p', 'novel-workflow-hint', `这个对话里已经写了 ${chapters} 章。两种都会新开一个对话，不写正文：`));
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let next = null;
    for (const [label, desc, run] of [
        ['校准文风', '带上这个对话最近几章正文，对着写出来的东西调文风：哪里和想要的不一样、反复出现的套路、和参照书比统计差在哪。定口吻主要靠这一步', onCalibrate],
        ['定文风', '从头定：说想要什么、读参照小说、试写对比', onDefine],
    ]) {
        const row = el('div', 'novel-workflow-actions');
        const go = button(label);
        go.addEventListener('click', async () => {
            next = run;
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        });
        row.append(go, el('span', 'novel-workflow-hint', desc));
        root.append(row);
    }
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: false, leftAlign: true, okButton: '关闭' });
    await popup.show();
    if (next) await next();
}

// 默认带几章：太少看不出套路，太多每轮请求都背着几万字
const CALIBRATE_DEFAULT = 3;
const CALIBRATE_WARN = 30000;

/**
 * 选校准要带的几章，返回选中的章（[{ number, title, text }]），取消返回 null。
 * 默认勾最后 3 章；合计太长时提示，不拦。
 */
export async function pickCalibrationChapters({ getContext, chapters }) {
    const context = getContext();
    const root = el('div', 'novel-workflow-voice');
    root.append(el('h3', '', '校准文风：带哪几章'));
    root.append(el('p', 'novel-workflow-hint', '勾上的章会和统计对比一起插进新开的校准对话，作为第一条消息，你看过再发。章数太多每轮请求都要带着，一般三章就够看出套路。'));
    const list = el('div', 'novel-workflow-section');
    const checks = chapters.map((chapter, index) => {
        const row = el('label', 'novel-workflow-change-head');
        const check = el('input');
        check.type = 'checkbox';
        check.checked = index >= chapters.length - CALIBRATE_DEFAULT;
        row.append(check, el('span', '', `${chapter.title}（${chapter.size} 字）`));
        list.append(row);
        return check;
    });
    root.append(list);
    const total = el('p', 'novel-workflow-hint');
    const go = button('开校准对话', true);
    const sum = () => {
        const picked = chapters.filter((_, index) => checks[index].checked);
        const size = picked.reduce((all, item) => all + item.size, 0);
        total.textContent = `勾了 ${picked.length} 章，约 ${wan(size)} 字。${size > CALIBRATE_WARN ? '有点长：每轮请求都会带着，可以少勾几章。' : ''}`;
        total.dataset.tone = size > CALIBRATE_WARN ? 'warn' : '';
        go.disabled = !picked.length;
    };
    checks.forEach(check => check.addEventListener('change', sum));
    sum();
    const row = el('div', 'novel-workflow-actions');
    row.append(go, total);
    root.append(row);
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let picked = null;
    go.addEventListener('click', async () => {
        picked = chapters.filter((_, index) => checks[index].checked);
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '取消' });
    await popup.show();
    return picked?.length ? picked : null;
}

/**
 * 校准对话第一条消息的正文和要记的基线。基线只在第一次校准时记（之后都拿它比），
 * 由调用方在新对话开好之后再存：开对话失败的话不该留下一份没用上的基线。
 */
export function calibrationDraft(context, book, chapters, volumeNumber, names = []) {
    const record = bookRegistry(context, book).voice;
    const stats = refStats(chapters.map(item => item.text).join('\n'), { exclude: names });
    const firstTime = !record.baseline?.stats;
    const span = chapters.length > 1 ? `第${chapters[0].number}～${chapters.at(-1).number}章` : `第${chapters[0].number}章`;
    const label = `${Number.isInteger(volumeNumber) ? `第${volumeNumber}卷 ` : ''}${span}`;
    const contrast = PLAN_PROMPT_SETS.voice.items.find(item => item.key === 'contrast').text;
    const text = calibrationMessage({
        label, chapters, firstTime, contrast,
        comparison: compareStats({ current: stats, reference: record.reference ?? null, baseline: firstTime ? null : record.baseline }),
    });
    return { text, baseline: firstTime ? { at: new Date().toISOString(), label, stats } : null };
}

/* ---- 人物说话（第三期）：各人物条目开头的「说话：」「对主角：」放在一起改 ---- */

// 一次最多列这么多条：《铁与玫瑰》有五百来条，全列出来弹窗卡、也找不到人
const SPEECH_LIST_MAX = 40;

/**
 * 汇总编辑窗。默认列出已经写了说话行的人物，用搜索框加别的人。
 * 写回时按条目逐个核对打开时的正文：弹窗开着时定稿改过的条目跳过并提示，不拿旧正文整条覆盖。
 */
export async function showSpeechDialog({ getContext, notice, isBusy = () => false, onSaved }) {
    const context = getContext();
    const bound = context.chatMetadata?.[METADATA_KEY];
    if (!bound) throw new Error('当前对话还没绑定作品世界书。');
    const book = baseBookName(bound);
    const target = activeBook(context);
    const data = await readBook(context, book);
    const entries = Object.values(data.entries).filter(isLoreEntry);
    const opened = new Map(entries.map(entry => [entry.uid, String(entry.content ?? '')]));
    // 改过的：uid → { 说话, 对主角 }
    const edits = new Map();

    const root = el('div', 'novel-workflow-voice');
    root.append(el('h3', '', '人物说话'));
    root.append(el('p', 'novel-workflow-hint',
        `《${book}》各人物条目开头的两行，放在一起对比着改：「说话」写性情和说话方式（主要人物 ${SPEECH_LIMITS.说话} 字以内，其余 40 字），`
        + `「对主角」写他此刻对主角的态度（${SPEECH_LIMITS.对主角} 字以内，只写此刻，不写以后会怎么变；这一栏模型编不准，自己填）。`
        + '人物出场时这两行跟着人物条目带出，不进每章都发的文风。定稿、AI 倒推改人物条目时不会动这两行；剧情让态度变了，回来这里改。不算进人物条目 300 字的上限。'));
    const search = el('input', 'text_pole');
    search.type = 'search';
    search.placeholder = '搜人物名或关键词，把还没写说话行的人加进来';
    root.append(search);
    const list = el('div', 'novel-workflow-section');
    root.append(list);
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    const save = button('保存', true);
    const actions = el('div', 'novel-workflow-actions');
    actions.append(save, status);
    root.append(actions);

    const hasSpeech = entry => Object.keys(splitSpeech(entry.content).speech).length > 0;
    function row(entry) {
        const current = { ...splitSpeech(entry.content).speech, ...(edits.get(entry.uid) ?? {}) };
        const box = el('div', 'novel-workflow-voice-speech');
        box.append(el('b', '', String(entry.comment ?? '').trim() || '（无名）'));
        for (const key of SPEECH_KEYS) {
            const field = el('label', 'novel-workflow-voice-speech-field');
            const input = el('input', 'text_pole');
            input.type = 'text';
            input.value = current[key] ?? '';
            const count = el('span', 'novel-workflow-hint');
            const update = () => {
                const size = [...input.value.trim()].length;
                count.textContent = `${size} 字`;
                count.dataset.tone = size > SPEECH_LIMITS[key] ? 'warn' : '';
            };
            input.addEventListener('input', () => {
                edits.set(entry.uid, { ...splitSpeech(entry.content).speech, ...(edits.get(entry.uid) ?? {}), [key]: input.value.trim() });
                update();
            });
            update();
            field.append(el('span', '', key), input, count);
            box.append(field);
        }
        return box;
    }
    function render() {
        list.replaceChildren();
        const query = search.value.trim();
        const shown = entries.filter(entry => {
            if (edits.has(entry.uid) || hasSpeech(entry)) return !query || String(entry.comment ?? '').includes(query) || (entry.key ?? []).some(key => String(key).includes(query));
            return Boolean(query) && (String(entry.comment ?? '').includes(query) || (entry.key ?? []).some(key => String(key).includes(query)));
        }).slice(0, SPEECH_LIST_MAX);
        if (!shown.length) {
            list.append(el('p', 'novel-workflow-hint', query ? '没找到。' : '还没有人物写了说话行。在上面搜人物名，把要写的人加进来。'));
            return;
        }
        for (const entry of shown) list.append(row(entry));
    }
    search.addEventListener('input', render);
    render();

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let busy = false;
    save.addEventListener('click', async () => {
        if (busy || !edits.size) return;
        busy = true;
        save.disabled = true;
        status.textContent = '保存中…';
        try {
            if (isBusy()) throw new Error('自动写本卷正在运行，停下后再改。');
            const live = getContext();
            assertSameChat(target, live);
            const latest = await readBook(live, book);
            const skipped = [];
            let changed = 0;
            for (const [uid, values] of edits) {
                const entry = latest.entries[uid];
                // 弹窗开着时定稿改过这一条：不拿打开时的旧正文覆盖，跳过让作者重开再改
                if (!entry || String(entry.content ?? '') !== opened.get(uid)) {
                    skipped.push(String(entry?.comment ?? uid));
                    continue;
                }
                const next = setSpeech(entry.content, values);
                if (next === entry.content) continue;
                entry.content = next;
                setWIOriginalDataValue(latest, uid, 'content', next);
                changed += 1;
            }
            assertSameChat(target, getContext());
            if (changed) await saveBookData(live, book, latest);
            const note = skipped.length ? `；${skipped.join('、')} 在打开之后被改过（多半是定稿），没写，重新打开再改` : '';
            notice(`改了 ${changed} 个人物的说话行${note}。`, skipped.length ? 'warning' : 'success');
            onSaved?.();
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '保存失败。';
        } finally {
            busy = false;
            save.disabled = false;
        }
    });
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    await popup.show();
}
