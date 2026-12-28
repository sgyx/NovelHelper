// 查原文弹窗：作者提一个问题，勾选要查的章节，把这几章原文单独发给模型查证。
// 回答可以插进输入框（写本章时一起发出），不进聊天记录、不改世界书。
import { normalizeForMatch, quoteFound } from './evidence.js';
import { findProfile, runTask } from './llm.js';
import {
    LOOKUP_INSTRUCTIONS, LOOKUP_WARN_CHARS, buildLookupRequest, chapterSources, keywordHits, lookupNote, pickByKeywords, splitKeywords, splitLookup,
} from './recall.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime } from './dialog-results.js';
import { messageText } from './textfilter.js';
import { activeChat } from './world-state.js';
import { readVolume } from './volume.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function routeLabel(context) {
    const { profileId } = getRoute(context, 'lookup');
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

export async function showLookupDialog({ getContext, notice, insertNote }) {
    const context = getContext();
    const chat = activeChat(context);
    const sources = chapterSources(context.chat, message => messageText(context, message));
    if (!sources.length) throw new Error('这个对话里还没有以「第N章」开头的正文回复，没有可查的章节。更早的卷在各自的卷对话里，切过去再查。');
    const volume = readVolume(context);
    const titles = new Map(volume.cards.map(card => [card.number, card.title]));

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>查原文</h3>
        <p class="novel-workflow-hint">定稿后旧章节会被隐藏，写作模型只看得到摘要和剧情状态。这里按你的问题，把勾选章节的原文单独发给模型查证（不进聊天记录），查到的可以插进输入框，写本章时一起发出。只能查本对话（本卷）的章节，更早的卷切到那一卷的对话里查。</p>
        <label>问题<textarea data-question class="text_pole" rows="2" placeholder="例如：玉佩是谁给林岚的？当时怎么说的？"></textarea></label>
        <label>按关键词找章节 <span class="novel-workflow-hint">人名、物品名，多个用空格分开；按命中次数自动勾选</span>
            <input data-keywords class="text_pole" placeholder="例如：玉佩 林岚">
        </label>
        <div data-list class="novel-workflow-lookup-list"></div>
        <div class="novel-workflow-actions">
            <button data-run type="button" class="menu_button">查原文</button>
            <span data-run-status role="status" aria-live="polite"></span>
        </div>
        <label>回答 <span class="novel-workflow-hint">可修改后再插入</span>
            <textarea data-answer class="text_pole" rows="6" placeholder="查完显示在这里"></textarea>
        </label>
        <div data-evidence class="novel-workflow-evidence"></div>
        <div class="novel-workflow-actions">
            <button data-insert type="button" class="menu_button" disabled>插入输入框</button>
            <button data-copy type="button" class="menu_button" disabled>复制</button>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const question = $('[data-question]');
    const keywords = $('[data-keywords]');
    const list = $('[data-list]');
    const run = $('[data-run]');
    const runStatus = $('[data-run-status]');
    // 回答或依据缺了一块时，对照原文看是模型没写【依据】，还是被预设、正则清掉了
    const rawBox = rawOutputBox().place(runStatus);
    const answer = $('[data-answer]');
    const evidenceBox = $('[data-evidence]');
    const insert = $('[data-insert]');
    const copy = $('[data-copy]');

    /** @type {Map<number, HTMLInputElement>} */
    const boxes = new Map();
    const hitLabels = new Map();
    for (const source of sources) {
        const row = el('label');
        const box = el('input');
        box.type = 'checkbox';
        box.addEventListener('change', refreshTotal);
        const title = titles.get(source.number);
        const flags = [`约 ${source.chars} 字`, source.hidden ? '已隐藏' : '', source.number > volume.archivedThrough ? '未定稿' : ''].filter(Boolean).join(' · ');
        const hits = el('span', 'novel-workflow-hint');
        row.append(box, el('span', '', `第${source.number}章${title ? ` ${title}` : ''}`), el('span', 'novel-workflow-hint', flags), hits);
        list.append(row);
        boxes.set(source.number, box);
        hitLabels.set(source.number, hits);
    }

    function picked() {
        return sources.filter(source => boxes.get(source.number).checked);
    }

    function refreshTotal() {
        const chosen = picked();
        const total = chosen.reduce((sum, source) => sum + source.chars, 0);
        if (busy) return;
        runStatus.textContent = chosen.length ? `已选 ${chosen.length} 章，约 ${total} 字${total > LOOKUP_WARN_CHARS ? '（偏长，模型可能漏看，能少选就少选）' : ''}` : '勾选要查的章节，或填关键词自动勾选。';
        runStatus.dataset.tone = total > LOOKUP_WARN_CHARS ? 'warn' : '';
    }

    // 每章的命中次数只数一遍（显示和自动勾选共用）；停手 150ms 再数，整卷几十章、几十万字时每敲一个字都数会顿。
    // 点「查」、离开关键词框时立刻补上，勾选状态不会落后于框里的关键词
    let keywordTimer = null;
    function applyKeywords() {
        clearTimeout(keywordTimer);
        keywordTimer = null;
        const words = splitKeywords(keywords.value);
        const counted = new Map(sources.map(source => [source.number, words.length ? keywordHits(source.text, words) : 0]));
        const chosen = pickByKeywords(sources, words, undefined, counted);
        for (const source of sources) {
            const hits = counted.get(source.number);
            hitLabels.get(source.number).textContent = hits ? `· 命中 ${hits} 次` : '';
            if (words.length) boxes.get(source.number).checked = chosen.has(source.number);
        }
        refreshTotal();
    }
    const flushKeywords = () => {
        if (keywordTimer !== null) applyKeywords();
    };
    keywords.addEventListener('input', () => {
        clearTimeout(keywordTimer);
        keywordTimer = setTimeout(applyKeywords, 150);
    });
    keywords.addEventListener('blur', flushKeywords);

    let busy = false;
    let asked = '';
    // 最近一次查到的依据（回答和问题就在框里），关掉弹窗再打开接着看
    let quotes = null;
    const keeper = createKeeper({
        getContext, kind: 'lookup', busy: () => busy,
        collect: () => quotes && answer.value.trim() ? {
            asked, question: question.value, keywords: keywords.value, chapters: picked().map(source => source.number), answer: answer.value, quotes, checked,
        } : null,
    });
    // 查的时候勾了哪几章：依据只在这几章里核对，之后改了勾选也不影响
    let checked = [];
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });

    const picker = buildRoutePicker(getContext, ['lookup'], { busy: () => busy });
    run.parentElement.before(picker.root);

    function refresh() {
        picker.refresh();
        run.disabled = question.disabled = keywords.disabled = busy;
        for (const box of boxes.values()) box.disabled = busy;
        insert.disabled = copy.disabled = busy || !answer.value.trim();
    }
    answer.addEventListener('input', refresh);

    /** 依据逐句核对：注明了章号就只在那一章里找，没注明就在全部选中的章里找。 */
    function renderEvidence(quotes, chosen) {
        evidenceBox.replaceChildren();
        if (!quotes.length) {
            if (answer.value.trim()) evidenceBox.append(el('div', 'novel-workflow-hint', '模型没有给出原文依据，回答无法核对。'));
            return;
        }
        const texts = new Map(chosen.map(source => [source.number, normalizeForMatch(source.text)]));
        const all = [...texts.values()].join('');
        let missing = 0;
        for (const { number, quote } of quotes) {
            const found = quoteFound(quote, texts.get(number) ?? all, { normalized: true });
            if (!found) missing++;
            const line = el('div', 'novel-workflow-quote');
            line.dataset.found = found ? 'yes' : 'no';
            line.append(el('span', 'novel-workflow-quote-mark', found ? '✓' : '✗'), el('span', '', `${number ? `第${number}章：` : ''}「${quote}」`));
            if (!found) line.append(el('span', 'novel-workflow-hint', number && !texts.has(number) ? '这一章没在选中的章里' : '原文里找不到'));
            evidenceBox.append(line);
        }
        if (missing) evidenceBox.prepend(el('div', 'novel-workflow-hint', `有 ${missing} 条依据在原文里找不到，对应的回答可能是模型编的，插入前请核对。`));
        evidenceBox.firstChild.dataset.tone = missing ? 'warn' : '';
    }

    run.addEventListener('click', () => void keeper.run(async () => {
        flushKeywords();
        const text = question.value.trim();
        const chosen = picked();
        if (!text) {
            runStatus.textContent = '请先写下要查的问题。';
            question.focus();
            return '';
        }
        if (!chosen.length) {
            runStatus.textContent = '请至少勾选一章。';
            return '';
        }
        busy = true;
        refresh();
        const live = getContext();
        runStatus.dataset.tone = '';
        runStatus.textContent = `正在用${routeLabel(live)}查 ${chosen.length} 章原文…`;
        rawBox.clear();
        try {
            const raw = await runTask(live, 'lookup', {
                system: LOOKUP_INSTRUCTIONS,
                user: buildLookupRequest(text, chosen),
                format: '先写一行「【回答】」，下面是回答；再写一行「【依据】」，下面每行「第N章：「原文摘句」」。',
                markers: ['【回答】', '【依据】'],
                onRaw: rawBox.capture(),
            });
            const current = activeChat(getContext());
            if (current.chatId !== chat.chatId || current.avatar !== chat.avatar) throw new Error('对话已经切换，查到的内容没有填入。');
            const result = splitLookup(raw);
            answer.value = result.answer;
            asked = text;
            renderEvidence(result.quotes, chosen);
            runStatus.textContent = `查完了（${chosen.length} 章）。`;
            quotes = result.quotes;
            checked = chosen.map(source => source.number);
            await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '查原文失败，请重试。';
            runStatus.textContent = rawBox.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }));

    function restore(saved) {
        question.value = String(saved.question ?? '');
        keywords.value = String(saved.keywords ?? '');
        for (const [number, box] of boxes) box.checked = (saved.chapters ?? []).includes(number);
        answer.value = String(saved.answer ?? '');
        asked = String(saved.asked ?? '');
        quotes = Array.isArray(saved.quotes) ? saved.quotes : [];
        checked = saved.checked ?? [];
        renderEvidence(quotes, sources.filter(source => checked.includes(source.number)));
        runStatus.dataset.tone = '';
        runStatus.textContent = `这是上次查的结果（${savedTime(saved)}），没有重新请求。要查别的，直接改上面的问题。`;
    }

    insert.addEventListener('click', async () => {
        const note = lookupNote(asked || question.value.trim(), answer.value.trim());
        // 已经用掉了，下次打开是空的。只改内存、跟下一次保存落盘：没落盘最多是又看到一次旧结果
        keeper.drop();
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
        insertNote(note);
    });

    copy.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(answer.value);
            notice('回答已复制。', 'success');
        } catch {
            answer.select();
            notice('浏览器不允许直接复制，已选中文字，请手动复制。', 'warning');
        }
    });

    refreshTotal();
    refresh();
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { runStatus.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}
