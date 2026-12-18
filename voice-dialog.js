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
import { readVolume, writeVolume } from './volume.js';
import { cutChoices, decode, hashText } from './chunking.js';
import { bookSections, rangeOf } from './spice.js';
import { VOICE_LIMIT, checkVoice, dropLines, latestSummary, overlapLines } from './voice.js';
import { pickSamples, refStats, sampleAt, sampleKind, sampleMessage, statsText } from './voice-ref.js';
import { loreNames, voiceNote } from './book-rules-dialog.js';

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

/** 文风对话绑的主书名。文风对话开的时候就按主书绑（见 index.js 的 openVoiceChat），这里再过一次 baseBookName 保险 */
function voiceBook(context) {
    const volume = readVolume(context);
    if (!volume.styleChat) throw new Error('这不是文风对话。先点面板里的「文风」开一个文风对话。');
    const bound = context.chatMetadata?.[METADATA_KEY];
    if (!bound) throw new Error('这个文风对话没有绑定作品世界书。');
    return { volume, book: baseBookName(bound) };
}

/**
 * 「试写对比」「专项调整」插入时附在末尾的本书要求：讨论对话没有章节卡，正文要求不注入，
 * 不附上的话试写照的是模型自己的习惯，不是写正文时真正发出去的要求。读不到书就说明一句，不挡插入。
 */
export async function voiceRulesNote(getContext) {
    const context = getContext();
    const bound = context.chatMetadata?.[METADATA_KEY];
    let rules = null;
    if (bound) {
        try {
            rules = readRules(await readBook(context, baseBookName(bound)));
        } catch (error) {
            console.warn('[novel-writing-workflow] 读取本书设置失败，试写没附上本书要求。', error);
        }
    }
    if (!rules) return '（插件没读到本书设置，这次没附上本书的写作要求。）';
    return [
        '【本书现在的写作要求】插件附上的，写正文时每章都会发给写作模型；试写照它写。和上面这次要比较、要调的方面冲突时，以这次的为准。',
        `正文要求：\n${rules.write || '（没有）'}`,
        `文风：\n${rules.voice || '（还没有）'}`,
    ].join('\n');
}

/** 文风对话里点面板「文风」：参照小说、整合进世界书、再开一个文风对话 */
export async function showVoiceHub({ getContext, onRef, onMerge, onNew }) {
    const context = getContext();
    const root = el('div', 'novel-workflow-voice');
    root.append(el('h3', '', '文风'));
    root.append(el('p', 'novel-workflow-hint', '这是文风对话：在这里和 AI 定这本书的写法，不写正文。输入框上方「规划提示词」里有定文风的几步，顺序只是建议。'));
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let next = null;
    const rows = [
        ['参照小说', '导入想参照的小说（txt），看统计、挑样段，插进对话让模型读；长篇可以换一批再读', onRef],
        ['整合进世界书', '把对话里最后一份【文风小结】和现在的文风对比，检查一遍，确认后写进本书设置', onMerge],
        ['再开一个文风对话', '聊乱了想重来：新开一个，导入过的参照小说还在本机，不用重新选文件', onNew],
    ];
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

    function refresh() {
        const picked = samples.filter(item => item.checked);
        $('[data-insert]').disabled = !picked.length && !(stats && $('[data-use-stats]').checked);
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
    }

    async function computeStats() {
        if (!range || range.error) return;
        statsBox.hidden = false;
        statsBox.textContent = '统计中…';
        // 几百万字要数一两秒：先让「统计中」显示出来
        await nextFrame();
        stats = refStats(text.slice(range.start, range.end));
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

    async function loadText(raw, { title, charset = '' }) {
        text = String(raw ?? '').replace(/\r\n?/g, '\n');
        hash = hashText(text);
        sections = bookSections(text);
        const meta = { hash, title: title || '参照书', size: text.length, charset, usedAt: Date.now() };
        await store().setItem(textKey(hash), text);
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
        await loadText(stored, { title: meta?.title, charset: meta?.charset });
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

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    $('[data-insert]').addEventListener('click', async () => {
        const picked = samples.filter(item => item.checked);
        const useStats = Boolean(stats && $('[data-use-stats]').checked);
        if (!picked.length && !useStats) return;
        try {
            const live = getContext();
            assertSameChat(target, live);
            const title = titleInput.value.trim() || '参照书';
            const rangeLabel = range && !range.error && range.first && range.last ? `${range.first} ～ ${range.last}` : '';
            const message = sampleMessage({
                title, rangeLabel, batch: round(), stats: useStats ? stats : null,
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
            assertSameChat(target, getContext());
            await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            await insert(message);
        } catch (error) {
            status.textContent = error.message || '插入失败。';
            notice(error.message || '插入参照样段失败。', 'error');
        }
    });

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    const shown = popup.show();
    try {
        await fillSaved();
    } catch (error) {
        info.textContent = error.message || '读取本机导入过的书失败。';
    }
    refresh();
    await shown;
}

/* ---- 整合进世界书 ---- */

export async function showVoiceMergeDialog({ getContext, notice, messages, isBusy = () => false, onSaved }) {
    const context = getContext();
    const { book } = voiceBook(context);
    // assertSameChat 比的是书名加对话，要拿 activeBook 的结果当基准
    const target = activeBook(context);
    const found = latestSummary(messages(context));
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

    // 【正文要求】里疑似重复的行：建书时文风多半写进了正文要求，整合后两处都有就是同一件事每章说两遍。只标出来，作者勾了才删
    const dupBox = el('div', 'novel-workflow-section');
    root.append(dupBox);
    let dupChecks = [];
    function renderDuplicates() {
        dupBox.replaceChildren();
        dupChecks = [];
        const lines = overlapLines(opened.write, area.value);
        if (!lines.length) return;
        dupBox.append(el('h4', '', '正文要求里可能和文风重复的条目'),
            el('p', 'novel-workflow-hint', '建书时文风多半已经写进了【正文要求】。两处都写，同一件事每章说两遍，模型容易过度执行。勾上的会从正文要求里删掉；不确定就别勾。'));
        for (const item of lines) {
            const row = el('label', 'novel-workflow-change-head');
            const check = el('input');
            check.type = 'checkbox';
            row.append(check, el('span', '', `${item.line.trim()}（${item.reason}）`));
            dupBox.append(row);
            dupChecks.push({ check, index: item.index });
        }
    }
    const showChecks = () => {
        const note = voiceNote(checkVoice(area.value, { names }));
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

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    let busy = false;
    save.addEventListener('click', async () => {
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
            const rules = { ...now, voice, write: drop.length ? dropLines(now.write, drop) : now.write };
            applyRules(latest, rules, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            await saveBookData(live, book, latest);
            notice(`已写进《${book}》本书设置的【文风】${drop.length ? `，从正文要求里删了 ${drop.length} 行` : ''}。之后每章写正文都会带上。`, 'success');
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

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
    await popup.show();
}
