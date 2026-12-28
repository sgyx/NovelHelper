// 轻量模式的几个弹窗：轻量开书、整理并排下一批、看点、升级成剧情模式。为什么这样分步见 light.js。
// 界面刻意只放必要的东西：大文本框只给作者要写的内容，小选项并成一行，核对用的对比收进可折叠的区块。
import { METADATA_KEY, createWorldInfoEntry, hideChatMessageRange, markMessagesHidden, setWIOriginalDataValue } from './st-api.js';
import { activeBook, activeChat, assertSameChat, findState, readBook, updateState } from './world-state.js';
import { saveBookData } from './snapshot.js';
import { bindBook, createNovelBook, nameCurrentChat } from './book-workflow.js';
import { VOLUME_KEY, emptyVolume, leadingChapter, readVolume, writeVolume } from './volume.js';
import { messageText } from './textfilter.js';
import { findProfile, runTask } from './llm.js';
import { getLimit, getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime, sourceKey } from './dialog-results.js';
import { diffSentences, applyLoreChanges } from './lore.js';
import { END_RULE, takeEnd } from './endmark.js';
import { hideEndFor } from './finalize.js';
import { baseBookName } from './backup-data.js';
import { BOOK_RULES_TITLE, applyRules, formatRules, readRules } from './book-rules.js';
import { applyThreads, mergeThreads } from './threads.js';
import { fillOutlineEntry } from './continuation.js';
import { findOutlineEntry } from './volume-close.js';
import { OUTLINE_PREFIX } from './constants.js';
import { readJson } from './draft.js';
import {
    LOOKS_TITLE, PERSONA_TITLE, UPGRADE_INSTRUCTIONS, applyLooks, batchChapters, formatLooks, lightBookEntries, markWants, parseTidy, readLooks,
    stateContent, tidyInstructions, upgradedVolume, wantsFromText, wantsText,
} from './light.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function field(title, hint, placeholder, value = '', rows = 5) {
    const box = el('label', 'novel-workflow-book-rules-field');
    const area = el('textarea', 'text_pole');
    area.rows = rows;
    area.placeholder = placeholder;
    area.value = value;
    box.append(el('b', '', title));
    if (hint) box.append(el('span', 'novel-workflow-hint', hint));
    box.append(area);
    return { box, input: area };
}

function smallInput(title, type = 'text', placeholder = '') {
    const box = el('label', 'novel-workflow-book-rules-choice');
    const input = el('input', 'text_pole');
    input.type = type;
    input.placeholder = placeholder;
    box.append(el('b', '', title), input);
    return { box, input };
}

function actionsRow(...buttons) {
    const row = el('div', 'novel-workflow-actions');
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    row.append(...buttons, status);
    return { row, status };
}

function button(text) {
    const node = el('button', 'menu_button', text);
    node.type = 'button';
    return node;
}

function renderDiff(target, before, after) {
    target.replaceChildren();
    for (const part of diffSentences(before, after)) {
        target.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
    }
}

function routeLabel(context, taskId) {
    const { profileId } = getRoute(context, taskId);
    return profileId ? `「${findProfile(context, profileId)?.name ?? '已删除的配置'}」` : '当前连接';
}

function popupOf(context, root, options = {}) {
    const { Popup, POPUP_TYPE } = context;
    return new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', ...options });
}

/** 轻量开书（包括用现成世界书开书）只能在还不属于任何作品的对话里做：建好的书就绑在这个对话上 */
export function assertFreshChat(context) {
    const volume = readVolume(context);
    if (context.chatMetadata?.[METADATA_KEY] || volume.volume != null || volume.cards.length || volume.continuation || volume.borrowed || volume.draft || volume.fromBook || volume.role) {
        throw new Error('这个对话已经属于某部作品了。新开一个对话再开书，建好后就在那个对话里写。');
    }
}

/**
 * 轻量开书：不经过讨论和整理定案，填三样直接建书，当前对话就是第一段。
 * base：用现成世界书开书时，体检整理好的整本副本（见 wb-check.js），新书在它上面加人设、看点、本书设置；
 * prefill：体检那一步带过来的书名、主角人设、写作要求。
 */
export async function showLightBookDialog({ getContext, notice, onCreated, base = null, prefill = {} }) {
    const context = getContext();
    const chat = activeChat(context);
    assertFreshChat(context);

    const root = el('div', 'novel-workflow-book-rules');
    root.append(el('h3', '', '轻量开书'));
    root.append(el('p', 'novel-workflow-hint', base
        ? `在《${prefill.source || '原书'}》整理好的副本上开书：原书的设定都在，原书本身不动。填好想看的就能开写。`
        : '为某个爽点、某类场面写的书：不用总纲和分卷，写几章排几章，随时可以停。填好下面三样就能开写。'));

    const row = el('div', 'novel-workflow-book-rules-row');
    const name = smallInput('书名');
    const words = smallInput('每章字数（可不填）', 'number', '比如 3000');
    words.input.min = '500';
    words.input.step = '500';
    row.append(name.box, words.box);
    const persona = field('人设', base
        ? '主角和这本书里最常出场的几个人，各写几句。原书里已有条目的人物不用重复写设定，写清楚这本书里谁是主角、彼此什么关系就行。每章写正文都会带上。'
        : '主要人物各写几句：身份、性格、说话方式、彼此的关系。每章写正文都会带上，防止人设崩。',
    '例：\n林晚：二十六岁，策展人，表面冷淡，熟了以后很会撒娇。\n沈既白：……', prefill.persona ?? '', 6);
    const wants = field('想看的', '一行一条。排每一批章节时从这里挑，写过的会勾掉。',
        '例：\n他第一次发现她在偷偷关注自己\n下雨天共撑一把伞\n吃醋吃到当众失态', '', 6);
    const style = field('文风要求（可不填）', '每章写正文都会带上。', '例：对白多、节奏轻快；情绪靠动作和对话表现。', prefill.style ?? '', base && prefill.style ? 6 : 3);
    if (prefill.name) name.input.value = prefill.name;
    if (base) name.input.placeholder = '新书的名字，不能和原书同名';
    const create = button('建好并开始');
    const { row: actions, status } = actionsRow(create);
    root.append(row, persona.box, wants.box, style.box, actions);

    const sync = () => {
        create.disabled = busy || !name.input.value.trim() || !wants.input.value.trim();
    };
    let busy = false;
    for (const input of [name.input, wants.input]) input.addEventListener('input', sync);
    sync();
    const popup = popupOf(context, root, { onClosing: () => !busy });

    create.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        sync();
        status.textContent = '正在建世界书…';
        try {
            const spec = lightBookEntries({ persona: persona.input.value, wants: wants.input.value, style: style.input.value, words: words.input.value });
            if (base && prefill.pace) spec.rules.pace = prefill.pace;
            const entries = [
                ...spec.entries,
                { title: BOOK_RULES_TITLE, content: formatRules(spec.rules), keys: [], constant: false, disable: true },
                { title: LOOKS_TITLE, content: formatLooks(spec.looks), keys: [], constant: false, disable: true },
            ];
            const saved = await createNovelBook(getContext, chat, name.input.value.trim(), entries, { base });
            // 卷数据和绑书一起写、只存一次；改名不用再存（见 bindBook 的 extra）
            await bindBook(getContext, chat, saved, { [VOLUME_KEY]: { ...emptyVolume(), volume: 1, light: true } });
            const renameNote = await nameCurrentChat(getContext, { book: saved, kind: 'segment', volume: 1 }, { saved: true });
            notice(`已建好「${saved}」，就在这个对话里写。下一步：排第一批章节。${renameNote}`, renameNote ? 'warning' : 'success');
            busy = false;
            onCreated?.();
            await popup.complete(context.POPUP_RESULT.AFFIRMATIVE);
        } catch (error) {
            status.textContent = error.message || '建书失败。';
        } finally {
            busy = false;
            sync();
        }
    });
    await popup.show();
}

/**
 * 整理并排下一批：一次后台请求更新剧情状态和看点记录，写回后隐藏旧章节，再把排一批的指令插进输入框。
 * 整理失败或者不想整理，可以跳过直接排：不能因为后台整理被拒就写不下去。
 */
export async function showTidyDialog({ getContext, notice, onArrange }) {
    const context = getContext();
    const target = activeBook(context);
    if (!target || !context.chatMetadata?.[METADATA_KEY]) throw new Error('这个对话还没绑定作品世界书。');
    const volume = readVolume(context);
    const from = volume.tidiedThrough + 1;
    const to = volume.archivedThrough;

    const root = el('div', 'novel-workflow-book-rules');
    root.append(el('h3', '', '整理并排下一批'));
    root.append(el('p', 'novel-workflow-hint', from <= to
        ? `第 ${from}～${to} 章写完了。整理一下人物现状、关系进度和用过的花样，免得后面写崩或重复；写回后再排下一批。`
        : '这一批已经整理过了，可以直接排下一批。'));
    const picker = buildRoutePicker(getContext, ['archive'], { busy: () => busy });
    const run = button('整理');
    const skip = button('跳过，直接排下一批');
    const { row: actions, status } = actionsRow(run, skip);
    const results = el('div', 'novel-workflow-book-rules');
    results.hidden = true;
    const state = field('剧情状态', '故事至今、人物现状、关系进度、此刻。每章写正文都会带上。', '', '', 8);
    const stateDiff = el('details');
    const stateDiffText = el('pre', 'novel-workflow-diff');
    stateDiff.append(el('summary', '', '和旧的对比'), stateDiffText);
    const usedBox = el('details');
    const used = field('已用的花样', '排每一批时带上，让新的看点和用过的拉开。', '', '', 5);
    usedBox.append(el('summary', '', '看点记录'), used.box);
    const marked = el('p', 'novel-workflow-hint');
    const save = button('写回并排下一批');
    const { row: saveRow, status: saveStatus } = actionsRow(save);
    results.append(state.box, stateDiff, usedBox, marked, saveRow);
    root.append(picker.root, actions, results);
    const rawBox = rawOutputBox().place(status);

    let busy = false;
    let original = null;
    let oldState = '';
    let looks = null;
    let fulfilled = [];
    // 整理的回复和当时的情况，关掉弹窗再打开接着核对
    let generated = null;
    const refresh = () => {
        picker.refresh();
        run.disabled = skip.disabled = save.disabled = busy;
        run.hidden = from > to;
    };
    refresh();
    const popup = popupOf(context, root, { onClosing: () => !busy });

    async function finish(note) {
        const live = getContext();
        // 写回了（或者跳过了），存着的整理结果用不上了；跟着下面这次保存一起清掉
        keeper.drop();
        // 用 saveChat 而不是 writeVolume 的 saveMetadata：上面可能刚在内存里藏了旧章（TauriTavern 的 saveMetadata 不存消息）
        live.updateChatMetadata({ [VOLUME_KEY]: { ...readVolume(live), tidiedThrough: Math.max(to, readVolume(live).tidiedThrough) } });
        await live.saveChat();
        busy = false;
        await popup.complete(live.POPUP_RESULT.AFFIRMATIVE);
        notice(note, 'success');
        await onArrange();
    }

    /** 把整理的回复（刚回来的，或者上次关弹窗前存下的）填进界面 */
    function show(raw, book) {
        original = findState(book);
        oldState = original?.content ?? '';
        looks = readLooks(book);
        const end = takeEnd(raw);
        const parsed = parseTidy(end.text);
        if (!parsed.state) throw new Error('整理结果里没有【剧情状态】，可以重试，或者跳过直接排下一批。');
        fulfilled = parsed.fulfilled;
        state.input.value = parsed.state;
        renderDiff(stateDiffText, oldState.replace(/^[^\n]*\n/, ''), parsed.state);
        stateDiff.hidden = !oldState;
        used.input.value = parsed.used || looks.used;
        const preview = markWants(looks.wants, fulfilled);
        marked.textContent = preview.marked.length ? `想看清单里勾掉：${preview.marked.join('、')}` : '想看清单这一批没有勾掉的。';
        results.hidden = false;
        status.textContent = end.complete ? '整理好了，核对后写回。' : '回复末尾没有结束标记【完】，可能被截断了，核对完整再写回。';
        status.dataset.tone = end.complete ? '' : 'warn';
    }
    const basis = book => sourceKey(`${findState(book)?.content ?? ''}\n${readLooks(book).used}`);
    const keeper = createKeeper({
        getContext, kind: 'tidy', busy: () => busy,
        collect: () => generated && { ...generated, state: state.input.value, used: used.input.value },
    });
    async function restore(saved) {
        if (saved.from !== from || saved.to !== to) {
            keeper.drop();
            status.textContent = `上次整理的是第 ${saved.from}～${saved.to} 章，之后进度变了，要重新整理。`;
            return;
        }
        const book = await readBook(getContext(), target.name);
        if (saved.key !== basis(book)) {
            keeper.drop();
            status.textContent = '上次整理之后剧情状态或看点又被改过，那份结果不能用了，要重新整理。';
            return;
        }
        show(saved.response, book);
        generated = { from, to, key: saved.key, response: saved.response };
        state.input.value = String(saved.state ?? state.input.value);
        used.input.value = String(saved.used ?? used.input.value);
        status.textContent = `已恢复上次关闭前的结果（${savedTime(saved)}），没有重新请求。${status.textContent}`;
    }

    run.addEventListener('click', () => void keeper.run(async () => {
        busy = true;
        refresh();
        const live = getContext();
        status.textContent = `正在用${routeLabel(live, 'archive')}整理…`;
        rawBox.clear();
        try {
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            const old = findState(book)?.content ?? '';
            const current = readLooks(book);
            const persona = Object.values(book.entries).find(entry => String(entry.comment ?? '').trim() === PERSONA_TITLE)?.content ?? '';
            const chapters = batchChapters(live.chat, from, to, leadingChapter, message => messageText(live, message));
            if (!chapters.length) throw new Error(`聊天里找不到第 ${from}～${to} 章的正文（可能被删了），可以跳过直接排下一批。`);
            const raw = await runTask(live, 'archive', {
                promptId: 'archive',
                system: tidyInstructions(getLimit(live, 'stateLimit')),
                user: JSON.stringify({
                    人设: persona || '（没有）',
                    旧的剧情状态: old || '（还没有）',
                    看点清单: wantsText(current.wants) || '（没有）',
                    已用的花样: current.used || '（还没有）',
                    本批正文: chapters.map(item => item.text),
                }),
                format: `依次写「【剧情状态】」「【看点记录】」「【这批写到的想看】」三个标记，每个标记下面写对应内容。${END_RULE}`,
                markers: ['【剧情状态】', '【看点记录】'],
                onRaw: rawBox.capture(),
            });
            show(raw, book);
            generated = { from, to, key: basis(book), response: String(raw) };
            await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '整理失败。';
            status.textContent = rawBox.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }));

    save.addEventListener('click', async () => {
        busy = true;
        refresh();
        saveStatus.textContent = '正在写回…';
        try {
            const live = getContext();
            assertSameChat(target, live);
            const book = await readBook(live, target.name);
            updateState(book, original, stateContent(to, state.input.value), createWorldInfoEntry, setWIOriginalDataValue);
            const current = readLooks(book);
            applyLooks(book, { wants: markWants(current.wants, fulfilled).wants, used: used.input.value.trim() }, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            await saveBookData(live, target.name, book);
            // 和定稿一样只留最近几章发给 AI：剧情状态已经接住了前面的内容
            const keep = getLimit(live, 'keepChapters');
            const end = hideEndFor(live.chat, to - keep + 1, message => messageText(live, message));
            // 只改内存：下面 finish 记整理进度时那次保存一起带上（以前隐藏一次、记进度一次，整个对话传两遍）
            if (end >= 0) markMessagesHidden(live, [[0, end]]);
            await finish('已写回剧情状态和看点记录。接着写上接下来想看什么，插入排一批的指令发送后，保存这批章节卡。');
        } catch (error) {
            saveStatus.textContent = error.message || '写回失败。';
            busy = false;
            refresh();
        }
    });

    skip.addEventListener('click', async () => {
        busy = true;
        refresh();
        try {
            await finish('跳过了整理。接着写上接下来想看什么，插入排一批的指令发送后，保存这批章节卡。');
        } catch (error) {
            status.textContent = error.message || '操作失败。';
            busy = false;
            refresh();
        }
    });
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { status.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}

/** 看点：想看的清单和已用的花样，作者随时可以加想看的、改记录 */
export async function showLooksDialog({ getContext, notice }) {
    const context = getContext();
    const target = activeBook(context);
    if (!target || !context.chatMetadata?.[METADATA_KEY]) throw new Error('这个对话还没绑定作品世界书。');
    const book = baseBookName(target.name);
    const looks = readLooks(await readBook(context, book));

    const root = el('div', 'novel-workflow-book-rules');
    root.append(el('h3', '', '看点'));
    root.append(el('p', 'novel-workflow-hint', '排每一批章节时都会带上：从想看的里挑还没写的，和已用的花样拉开。'));
    const wants = field('想看的', '一行一条，写过的是「- [x]」。想到新的随时加。', '', wantsText(looks.wants), 8);
    const usedBox = el('details');
    const used = field('已用的花样', '每批整理时自动更新，一般不用手改。', '', looks.used, 6);
    usedBox.append(el('summary', '', '已用的花样'), used.box);
    const save = button('保存');
    const { row, status } = actionsRow(save);
    root.append(wants.box, usedBox, row);
    let base = `${wants.input.value}\n${used.input.value}`;
    const dirty = () => `${wants.input.value}\n${used.input.value}` !== base;
    const sync = () => { save.disabled = !dirty(); };
    wants.input.addEventListener('input', sync);
    used.input.addEventListener('input', sync);
    sync();

    save.addEventListener('click', async () => {
        save.disabled = true;
        status.textContent = '保存中…';
        try {
            const live = getContext();
            const data = await readBook(live, book);
            const current = readLooks(data);
            applyLooks(data, { wants: wantsFromText(wants.input.value, current.wants), used: used.input.value }, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            await saveBookData(live, book, data);
            base = `${wants.input.value}\n${used.input.value}`;
            status.textContent = '已保存。';
        } catch (error) {
            status.textContent = error.message || '保存失败。';
            notice(error.message || '保存看点失败。', 'error');
        } finally {
            sync();
        }
    });
    await popupOf(context, root).show();
}

/** 升级成剧情模式：从已写的内容整理出总纲、人物条目、故事线，之后按剧情模式收卷、规划后续卷 */
export async function showUpgradeDialog({ getContext, notice, onDone }) {
    const context = getContext();
    const target = activeBook(context);
    if (!target || !context.chatMetadata?.[METADATA_KEY]) throw new Error('这个对话还没绑定作品世界书。');
    const book = baseBookName(target.name);
    const volume = readVolume(context);

    const root = el('div', 'novel-workflow-book-rules');
    root.append(el('h3', '', '升级成剧情模式'));
    root.append(el('p', 'novel-workflow-hint',
        '写着写着想认真写下去时用：按已写的内容整理出全书总纲、人物条目和故事线，之后按剧情模式写——到目前为止写的算第 1 卷，在这个对话里收卷，再从第 2 卷起规划。人设、看点和已写的正文都留着。'));
    const picker = buildRoutePicker(getContext, ['buildBook'], { busy: () => busy });
    const run = button('整理');
    const { row: actions, status } = actionsRow(run);
    const results = el('div', 'novel-workflow-book-rules');
    results.hidden = true;
    const outline = field('全书总纲', '已写的部分概括成第一卷，后面待定。', '', '', 8);
    const loreBox = el('details');
    const lore = field('人物条目', '每条以「【人物名】」开头，下一行写关键词（顿号隔开），再往下是内容。', '', '', 8);
    loreBox.append(el('summary', '', '人物条目'), lore.box);
    const threadsBox = el('details');
    const threadsField = field('故事线', '只读预览：升级后可以在面板的「故事线」里改。', '', '', 6);
    threadsField.input.readOnly = true;
    threadsBox.append(el('summary', '', '故事线'), threadsField.box);
    const confirm = button('确认升级');
    const { row: saveRow, status: saveStatus } = actionsRow(confirm);
    results.append(outline.box, loreBox, threadsBox, saveRow);
    root.append(picker.root, actions, results);
    const rawBox = rawOutputBox().place(status);

    let busy = false;
    let generated = null;
    // 整理的回复和当时写到第几章，关掉弹窗再打开接着核对
    let kept = null;
    const refresh = () => {
        picker.refresh();
        run.disabled = confirm.disabled = busy;
    };
    refresh();
    const popup = popupOf(context, root, { onClosing: () => !busy });

    function show(raw) {
        generated = readJson(raw);
        outline.input.value = String(generated.outline ?? '').trim();
        lore.input.value = (Array.isArray(generated.lore) ? generated.lore : [])
            .filter(item => item?.title && item?.content)
            .map(item => `【${String(item.title).trim()}】\n${(Array.isArray(item.keywords) ? item.keywords : []).join('、')}\n${String(item.content).trim()}`).join('\n\n');
        const threads = mergeThreads([], generated.threads).threads;
        threadsField.input.value = threads.map(thread => `${thread.name}（${thread.type || '其他'}）：${thread.progress}`).join('\n');
        results.hidden = false;
        status.textContent = '整理好了，核对后点「确认升级」。';
    }
    const keeper = createKeeper({
        getContext, kind: 'upgrade', busy: () => busy,
        collect: () => kept && { ...kept, outline: outline.input.value, lore: lore.input.value },
    });
    function restore(saved) {
        show(saved.response);
        kept = { through: saved.through, response: saved.response };
        outline.input.value = String(saved.outline ?? outline.input.value);
        lore.input.value = String(saved.lore ?? lore.input.value);
        const moved = saved.through !== volume.archivedThrough;
        status.textContent = `已恢复上次关闭前的结果（${savedTime(saved)}），没有重新请求。${moved
            ? `整理时写到第 ${saved.through} 章，现在是第 ${volume.archivedThrough} 章，后来写的没算进去，建议重新整理。` : '核对后点「确认升级」。'}`;
        status.dataset.tone = moved ? 'warn' : '';
    }

    run.addEventListener('click', () => void keeper.run(async () => {
        busy = true;
        refresh();
        const live = getContext();
        status.dataset.tone = '';
        status.textContent = `正在用${routeLabel(live, 'buildBook')}整理…`;
        rawBox.clear();
        try {
            const data = await readBook(live, book);
            const rules = readRules(data);
            const looks = readLooks(data);
            const raw = await runTask(live, 'buildBook', {
                system: UPGRADE_INSTRUCTIONS,
                user: JSON.stringify({
                    书名: book,
                    已写到: `第${volume.archivedThrough}章`,
                    人设: Object.values(data.entries).find(entry => String(entry.comment ?? '').trim() === PERSONA_TITLE)?.content ?? '（没有）',
                    剧情状态: findState(data)?.content ?? '（没有）',
                    看点清单: wantsText(looks.wants),
                    已用的花样: looks.used || '（没有）',
                    本书设置: formatRules(rules),
                }),
                json: true,
                format: '只输出一个 JSON 对象：{"outline":"","lore":[…],"threads":[…],"focus":""}，不要任何其他文字。',
                onRaw: rawBox.capture(),
            });
            show(raw);
            kept = { through: volume.archivedThrough, response: String(raw) };
            await keeper.save();
            return '';
        } catch (error) {
            const message = error.message || '整理失败。';
            status.textContent = rawBox.hint(message);
            return message;
        } finally {
            busy = false;
            refresh();
        }
    }));

    confirm.addEventListener('click', async () => {
        if (!outline.input.value.trim()) {
            saveStatus.textContent = '全书总纲不能为空。';
            return;
        }
        busy = true;
        refresh();
        saveStatus.textContent = '正在写回…';
        try {
            const live = getContext();
            const data = await readBook(live, book);
            let entry = findOutlineEntry(data);
            if (!entry) entry = createWorldInfoEntry('', data);
            const content = `${OUTLINE_PREFIX}${outline.input.value.trim()}`;
            fillOutlineEntry(entry, content);
            setWIOriginalDataValue(data, entry.uid, 'content', content);
            const changes = lore.input.value.split(/\n(?=【[^】]+】\s*\n)/).map(block => {
                const [head, keys = '', ...body] = block.trim().split('\n');
                const title = head.replace(/^【|】$/g, '').trim();
                return { type: 'create', title, before: '', content: body.join('\n').trim(), keys: keys.split(/[、,，\s]+/).map(key => key.trim()).filter(Boolean) };
            }).filter(change => change.title && change.content);
            const loreResult = applyLoreChanges(data, changes, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            const threads = mergeThreads([], generated?.threads).threads;
            if (threads.length) applyThreads(data, threads, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            const rules = readRules(data);
            applyRules(data, { ...rules, mode: '', focus: rules.focus || String(generated?.focus ?? '').trim() }, { createEntry: createWorldInfoEntry, syncOriginal: setWIOriginalDataValue });
            await saveBookData(live, book, data);
            // 到目前为止写的所有段合起来算第 1 卷（和总纲对上，见 upgradedVolume），之后收卷、规划后续卷都按卷来
            assertSameChat(target, getContext());
            keeper.drop();
            await writeVolume(getContext(), upgradedVolume(readVolume(getContext())));
            busy = false;
            await popup.complete(live.POPUP_RESULT.AFFIRMATIVE);
            notice(`已升级成剧情模式：写了全书总纲${loreResult.applied.length ? `、${loreResult.applied.length} 个人物条目` : ''}${threads.length ? '、故事线' : ''}。这个对话从现在起算第 1 卷。下一步：写完后「收卷」，再「规划后续卷」。`, 'success');
            onDone?.();
        } catch (error) {
            saveStatus.textContent = error.message || '写回失败。';
        } finally {
            busy = false;
            refresh();
        }
    });
    void keeper.open({ lock: value => { busy = value; refresh(); }, note: text => { status.textContent = text; }, restore });
    await popup.show();
    void keeper.close();
}

/**
 * 手动「记为写完」的确认：回复开头认不出这一章时，给作者看是哪条、问要不要补上章号标题。
 * 返回 null（取消）或 { addHeading }。认得出时 index.js 不走这里，直接记。
 */
export async function showMarkDoneDialog({ getContext, label, target }) {
    const context = getContext();
    const root = el('section', 'novel-workflow-archive');
    root.append(el('h3', '', '记为写完'));
    root.append(el('p', '', `把最近这条 AI 回复记为「${label}」写完，进度前进到这一章。`));
    root.append(el('p', 'novel-workflow-hint', target.found === null
        ? '它开头认不出章号：按钮因此没变。不补标题的话，整理这一批、导出、查原文都找不到这一章的正文。'
        : `它开头写的是第 ${target.found} 章，和要记的这一章对不上。`));
    const preview = el('pre', 'novel-workflow-overview-text', target.text.length > 300 ? `${target.text.slice(0, 300)}…` : target.text);
    root.append(preview);
    const toggle = el('label', 'checkbox_label');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    toggle.append(box, el('span', '', target.found === null ? `在这条回复开头补上标题「${label}」` : `把开头的标题换成「${label}」`));
    root.append(toggle);
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '记为写完', cancelButton: '取消' });
    const result = await popup.show();
    return result === POPUP_RESULT.AFFIRMATIVE ? { addHeading: box.checked } : null;
}
