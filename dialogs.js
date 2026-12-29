// 「本卷大纲」和「设置」两个弹窗。只依赖 getContext()，不碰世界书。
import { FINALIZE_EVERY, LIMITS, finalizeEvery, getLimit, getSettings, lengthCalibrationOn, saveLimit } from './settings.js';
import { STREAM_HINT, buildRoutePicker, buildStreamSelect, describeMainModel } from './route-picker.js';
import { buildPromptPage } from './prompt-dialog.js';
import {
    applyInjection, mergeCards, nextCard, outlineText, parseOutline, progressThrough, readVolume, volumeNumberIn, writeVolume,
} from './volume.js';
import { FACTOR_MAX, FACTOR_MIN, describeCalibration, readCalibration, toldWords } from './length-calibration.js';
import { activeChat } from './world-state.js';
import { cardWords } from './wordcount.js';
import { messageText, regexStatus } from './textfilter.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function popupOf(getContext, root) {
    const { Popup, POPUP_TYPE } = getContext();
    return new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });
}

/** 从最近的 AI 回复往前找第一条能解析出章节卡的，排纲之后又聊了几句也能找到。 */
export function findOutlineReply(context) {
    for (let i = context.chat.length - 1; i >= 0; i--) {
        const message = context.chat[i];
        if (message.is_user || message.is_system) continue;
        const text = messageText(context, message);
        const parsed = parseOutline(text);
        if (parsed.cards.length) return { text, parsed };
    }
    return null;
}

/** 回退后重排的大纲回复：第一张卡正好是第 replanFrom 章。 */
export function findReplanReply(context, from) {
    const found = findOutlineReply(context);
    return found && found.parsed.cards[0]?.number === from ? found : null;
}

/**
 * 新排的回复叠到已存的大纲上：卡按章号合并（前面已定稿的留着），目标、写法、安排新回复里有就用新的。
 * 重排回复的安排只写了第 N 章往后，但旧安排里前面那部分已经写完了，用新的不丢东西
 */
function mergedOutline(base, parsed) {
    return {
        goal: parsed.goal || base.goal,
        style: parsed.style || base.style,
        arrange: parsed.arrange || base.arrange,
        cards: mergeCards(base.cards, parsed.cards, progressThrough(base)),
    };
}

export async function showOutlineDialog(getContext, notice) {
    const context = getContext();
    const chat = activeChat(context);
    const saved = readVolume(context);
    const replan = saved.replanFrom ? findReplanReply(context, saved.replanFrom) : null;
    const found = saved.cards.length ? replan : findOutlineReply(context);

    const root = el('section', 'novel-workflow-archive');
    root.innerHTML = `
        <h3>本卷大纲</h3>
        <p class="novel-workflow-hint">大纲存在这个卷对话里。保存后，每次请求都会自动带上「当前章节卡 + 后两章预告」，
        不受聊天记录长短影响；「写本章」也会按进度自动填卡。</p>
        <div class="novel-workflow-route-row">
            <label>卷号<input data-volume class="text_pole" type="number" min="1" step="1"></label>
            <label>已定稿至第几章<input data-archived class="text_pole" type="number" min="0" step="1"></label>
        </div>
        <div class="novel-workflow-route-row" data-calib-row>
            <label>写正文时按卡上字数的<input data-calib-factor class="text_pole" type="number" min="${FACTOR_MIN * 100}" max="${FACTOR_MAX * 100}" step="5">%提示</label>
            <label class="checkbox_label"><input data-calib-auto type="checkbox"> 每章定稿后自动调整</label>
        </div>
        <p data-calib-note class="novel-workflow-hint"></p>
        <label>大纲文本 <span class="novel-workflow-hint">按格式直接修改；每章以「第N章｜章名」开头，至少要有「必达」</span>
            <textarea data-text class="text_pole" rows="10"></textarea>
        </label>
        <div class="novel-workflow-actions">
            <button data-reload type="button" class="menu_button">从最近的 AI 回复载入</button>
            <button data-save type="button" class="menu_button">保存为本卷大纲</button>
            <span data-status role="status" aria-live="polite"></span>
        </div>
        <div data-preview></div>`;
    const volumeInput = root.querySelector('[data-volume]');
    const archivedInput = root.querySelector('[data-archived]');
    const text = root.querySelector('[data-text]');
    const status = root.querySelector('[data-status]');
    const preview = root.querySelector('[data-preview]');
    const saveButton = root.querySelector('[data-save]');
    // 字数校准：模型章章写超时，告诉它的字数自动打折扣（length-calibration.js）。卡上的字数始终是真实目标
    const calibFactor = root.querySelector('[data-calib-factor]');
    const calibAuto = root.querySelector('[data-calib-auto]');
    const calibNote = root.querySelector('[data-calib-note]');
    const savedCalibration = readCalibration(saved);
    calibFactor.value = Math.round(savedCalibration.factor * 100);
    calibAuto.checked = savedCalibration.auto;
    // 总开关在「设置」里：关着时这两栏不显示，写正文按卡上字数原样提示，存着的比例不动
    const calibrationOn = lengthCalibrationOn(context);
    root.querySelector('[data-calib-row]').hidden = !calibrationOn;
    calibNote.textContent = calibrationOn
        ? `字数自动校准：${describeCalibration(savedCalibration)}。模型章章写超时调低这个比例（审稿、面板、定稿仍按卡上的字数比）；不想要可以在面板底部「设置」→「常规」里关掉。`
        : '字数自动校准没开：写正文时按章节卡上的字数原样告诉模型。模型章章写超时，可以在面板底部「设置」→「常规」里打开，插件会按实际字数自动调低告诉它的字数。';
    const calibrationFactor = () => {
        if (!calibrationOn) return 1;
        const percent = Number.parseInt(calibFactor.value, 10);
        return Number.isInteger(percent) ? Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, percent / 100)) : savedCalibration.factor;
    };

    volumeInput.value = saved.volume ?? (found ? volumeNumberIn(found.text) ?? '' : '');
    archivedInput.value = saved.archivedThrough;
    text.value = replan
        ? outlineText(mergedOutline(saved, replan.parsed))
        : saved.cards.length ? outlineText(saved) : found ? outlineText(found.parsed) : '';
    status.textContent = replan ? saved.light ? `已载入从第 ${saved.replanFrom} 章起这一批的章节卡，前面写完的卡保留，核对后保存。` : `已载入从第 ${saved.replanFrom} 章起重排的大纲，前面已定稿的章节卡保留，核对后保存。`
        : saved.cards.length ? '已保存的大纲。' : found ? '已从最近的排纲回复载入，核对后保存。' : '没找到排纲回复：先用「开卷排纲」让 AI 排好，或把大纲按格式贴进来。';

    function current() {
        const parsed = parseOutline(text.value);
        const volume = Number.parseInt(volumeInput.value, 10);
        const archived = Number.parseInt(archivedInput.value, 10);
        return {
            volume: Number.isInteger(volume) && volume > 0 ? volume : null,
            goal: parsed.goal,
            style: parsed.style,
            arrange: parsed.arrange,
            cards: parsed.cards,
            archivedThrough: Number.isInteger(archived) && archived > 0 ? archived : 0,
        };
    }

    function renderPreview() {
        const volume = current();
        preview.replaceChildren();
        saveButton.disabled = !volume.cards.length;
        if (!volume.cards.length) {
            preview.append(el('p', 'novel-workflow-hint', '还没有解析出章节。'));
            return;
        }
        const next = nextCard(volume);
        const table = el('table', 'novel-workflow-outline-table');
        const head = el('tr');
        for (const label of ['章', '章名', '必达', '字数', '收章']) head.append(el('th', '', label));
        table.append(head);
        for (const card of volume.cards) {
            const row = el('tr');
            row.dataset.done = String(card.number <= volume.archivedThrough);
            row.dataset.current = String(card === next);
            const words = cardWords(card);
            const told = toldWords(words, calibrationFactor());
            // 没写的章顺带显示写作时按多少字提示，作者一眼能看出折扣落到每章是多少
            const wordsText = !words ? '—' : card.number > volume.archivedThrough && told !== words ? `约${words}（提示${told}）` : `约${words}`;
            for (const value of [`第${card.number}章${card === next ? ' ▶' : ''}`, card.title, card.must, wordsText, card.end]) row.append(el('td', '', value));
            table.append(row);
        }
        preview.append(el('p', 'novel-workflow-hint', `解析出 ${volume.cards.length} 章${volume.goal ? '，含本卷目标' : '，没有本卷目标'}${volume.style ? '和本卷写法（写每章时都会带上）' : ''}。${next ? `下一章：第${next.number}章` : '全部已定稿'}`), table);
    }

    for (const input of [text, volumeInput, archivedInput, calibFactor]) input.addEventListener('input', renderPreview);

    root.querySelector('[data-reload]').addEventListener('click', () => {
        const latest = findOutlineReply(getContext());
        if (!latest) {
            status.textContent = '最近的 AI 回复里没有能解析的大纲。';
            return;
        }
        const base = readVolume(getContext());
        text.value = outlineText(mergedOutline(base, latest.parsed));
        if (!volumeInput.value) volumeInput.value = volumeNumberIn(latest.text) ?? '';
        status.textContent = '已载入，核对后保存。';
        renderPreview();
    });

    saveButton.addEventListener('click', async () => {
        const volume = current();
        if (!volume.cards.length) return;
        try {
            const live = getContext();
            const now = activeChat(live);
            if (now.avatar !== chat.avatar || now.chatId !== chat.chatId) throw new Error('对话已切换，请在卷对话里重新打开本卷大纲。');
            // 合并而不是整体替换：摘要和剧情状态历史也存在这里，改大纲不能把它们抹掉。
            const before = readVolume(live);
            // 「已定稿至」只在作者真的改了这一栏时才写：弹窗开着的时候进度可能已经往前走了（定稿、自动写作），
            // 拿打开时预填的旧值写回去会把进度退回去，下一章又从已定稿的那章开始
            const editedArchived = volume.archivedThrough !== saved.archivedThrough;
            const merged = { ...before, ...volume, archivedThrough: editedArchived ? volume.archivedThrough : before.archivedThrough };
            // 手动改了「已定稿至第几章」：写完没定稿的进度跟着它走，不然改小了以后下一章还停在原来写到的地方
            if (editedArchived) merged.writtenThrough = volume.archivedThrough;
            merged.cards = mergeCards(before.cards, volume.cards, progressThrough(merged));
            // 重排的大纲存进来了，「下一步」不再提示重排
            if (merged.replanFrom && merged.cards.some(card => card.number === merged.replanFrom)) merged.replanFrom = null;
            // 校准同「已定稿至」：只在作者改了才写，弹窗开着时定稿可能已经按新样本调过折扣
            const factor = calibrationFactor();
            if (calibrationOn && (factor !== savedCalibration.factor || calibAuto.checked !== savedCalibration.auto)) {
                merged.lengthCalibration = { ...readCalibration(before), factor, auto: calibAuto.checked };
            }
            await writeVolume(live, merged);
            applyInjection(live, merged);
            status.textContent = '已保存，之后每次请求都会带上当前章节卡。';
            notice(`本卷大纲已保存（${volume.cards.length} 章）。`, 'success');
        } catch (error) {
            status.textContent = error.message || '保存失败。';
        }
    });

    renderPreview();
    await popupOf(getContext, root).show();
}

export async function showSettingsDialog(getContext) {
    const context = getContext();
    const root = el('section', 'novel-workflow-archive novel-workflow-settings');
    root.append(el('h3', '', '设置'));
    // 两页：常规设置平时很少动，提示词附加要求可能要反复调。分开放，哪一页都不会长到要来回滚
    const tabs = el('div', 'novel-workflow-overview-tabs');
    tabs.setAttribute('role', 'tablist');
    const general = el('div', 'novel-workflow-overview-page');
    const prompts = buildPromptPage(getContext);
    prompts.classList.add('novel-workflow-overview-page');
    const pages = { general, prompts };
    const buttons = {};
    for (const [id, label] of [['general', '常规'], ['prompts', '提示词']]) {
        const button = el('button', 'menu_button', label);
        button.type = 'button';
        button.setAttribute('role', 'tab');
        button.addEventListener('click', () => show(id));
        buttons[id] = button;
        tabs.append(button);
    }
    function show(id) {
        for (const key of Object.keys(pages)) {
            pages[key].hidden = key !== id;
            buttons[key].setAttribute('aria-selected', String(key === id));
            buttons[key].classList.toggle('novel-workflow-tab-active', key === id);
        }
    }
    root.append(tabs, general, prompts);
    show('general');

    // 模型不在这里选了：各步骤在自己弹窗的「模型」一行里选，就在「生成」按钮旁边，报错叫人调长度、调预设条目时也就地能改
    general.append(el('p', 'novel-workflow-hint',
        '各步骤用哪个模型、带哪些预设条目、回复最长多少，在那一步的弹窗里「模型」一行选（会记住）；'
        + '写正文用的模型在面板状态区「正文模型」那一行点「换」。这里只放和模型无关的设置。'));
    const list = el('div', 'novel-workflow-routes');
    general.append(list);

    const limits = el('div', 'novel-workflow-route');
    limits.append(el('b', '', '篇幅控制'));
    for (const spec of LIMITS) {
        const row = el('label', 'novel-workflow-limit');
        const input = el('input', 'text_pole');
        input.type = 'number';
        input.min = String(spec.min);
        input.step = String(spec.step);
        input.value = String(getLimit(context, spec.id));
        input.addEventListener('change', () => {
            const value = Math.max(spec.min, Number.parseInt(input.value, 10) || spec.fallback);
            input.value = String(value);
            saveLimit(getContext(), spec.id, value);
        });
        row.append(el('span', '', spec.label), input, el('span', 'novel-workflow-hint', spec.hint));
        limits.append(row);
    }
    list.append(limits);

    // 文本清理：用不用酒馆正则。预设内容（状态栏、小总结、思维链）混进正文和输出时靠它去掉。
    const cleaning = el('div', 'novel-workflow-route');
    cleaning.append(el('b', '', '文本清理'));
    const regexRow = el('label', 'novel-workflow-change-head');
    const regexBox = el('input');
    regexBox.type = 'checkbox';
    regexBox.checked = getSettings(context).useRegex !== false;
    regexRow.append(regexBox, el('span', '', '用酒馆正则插件里的脚本清理正文和模型输出（推荐）'));
    const regexHint = el('span', 'novel-workflow-hint');
    const describeRegex = () => {
        const state = regexStatus(getContext());
        regexHint.textContent = {
            on: '定稿、审稿、收卷、整理讨论时读取的聊天正文，以及各后台任务返回的文字，会先过一遍你酒馆里已启用的正则（含预设自带的）：用「仅提示词」和普通脚本，不用「仅显示」脚本；JSON 类任务不过正则。然后再去掉思考标签、HTML 注释。正则没覆盖到的内容，可在各预览框里手动删。',
            off: '已关闭：只去掉思考标签、HTML 注释等内置规则能识别的内容。',
            disabled: '酒馆的正则插件被禁用了，这一项暂时不起作用。',
            missing: '没能加载酒馆的正则引擎（可能是酒馆版本不同），这一项暂时不起作用；内置的思考标签清理照常。',
        }[state];
        regexHint.dataset.tone = state === 'disabled' || state === 'missing' ? 'warn' : '';
    };
    regexBox.addEventListener('change', () => {
        getSettings(getContext()).useRegex = regexBox.checked;
        getContext().saveSettingsDebounced();
        describeRegex();
    });
    describeRegex();
    cleaning.append(regexRow, regexHint);
    list.append(cleaning);

    // 正文结尾附带剧情状态：写正文的同一条回复里顺带写好剧情状态和摘要，定稿时不用再为剧情状态单独请求
    const tail = el('div', 'novel-workflow-route');
    tail.append(el('b', '', '定稿'));
    // 定稿频率：有成本考虑的人可以攒几章一起定稿，请求数降到 1/N
    const everyRow = el('label', 'novel-workflow-limit');
    const everySelect = el('select', 'text_pole');
    for (const value of FINALIZE_EVERY) everySelect.append(new Option(value === 1 ? '每章定稿' : `每 ${value} 章一起定稿`, String(value)));
    everySelect.value = String(finalizeEvery(context));
    everySelect.addEventListener('change', () => {
        getSettings(getContext()).finalizeEvery = Number(everySelect.value);
        getContext().saveSettingsDebounced();
    });
    everyRow.append(el('span', '', '定稿频率（剧情模式）'), everySelect,
        el('span', 'novel-workflow-hint', '每章定稿最稳。想省请求可以攒几章一起定稿：剧情状态、人物条目各请求一次，摘要按章分开写；攒着的那几章里剧情状态停在上一次定稿时。自动写本卷也按这个来。'));
    tail.append(everyRow);
    const tailRow = el('label', 'novel-workflow-change-head');
    const tailBox = el('input');
    tailBox.type = 'checkbox';
    tailBox.checked = getSettings(context).stateInReply === true;
    tailRow.append(tailBox, el('span', '', '写正文时，在正文结尾顺带写好剧情状态和本章摘要'));
    tailBox.addEventListener('change', () => {
        const live = getContext();
        getSettings(live).stateInReply = tailBox.checked;
        live.saveSettingsDebounced();
        // 规则在本卷注入里，立刻重设一次，不用等切对话
        applyInjection(live, readVolume(live));
    });
    tail.append(tailRow, el('span', 'novel-workflow-hint', '打开后，写本章、按审稿意见修改、压缩、扩写（包括重新生成）的回复，会在正文后面附一段【定稿资料】：剧情状态、本章摘要、变化依据。定稿时直接从回复里取，剧情状态不再单独请求，只请求人物条目。这段不算正文字数，审稿、查原文、收卷都只看前面的正文。代价：回复变长约 1500～2000 字，最大回复长度要留够；写作模型多做一件事，正文质量请留意。只在有本卷大纲时生效。定稿弹窗里照样可以点「只重新生成这部分」单独请求剧情状态。'));
    // 字数自动校准（length-calibration.js）：可选功能，默认关
    const calibRow = el('label', 'novel-workflow-change-head');
    const calibBox = el('input');
    calibBox.type = 'checkbox';
    calibBox.checked = lengthCalibrationOn(context);
    calibRow.append(calibBox, el('span', '', '字数自动校准：模型章章写超时，自动调低告诉它的字数'));
    calibBox.addEventListener('change', () => {
        const live = getContext();
        getSettings(live).lengthCalibration = calibBox.checked;
        live.saveSettingsDebounced();
        // 注入的章节卡和【篇幅】里的字数立刻换过来，不用等切对话
        applyInjection(live, readVolume(live));
    });
    tail.append(calibRow, el('span', 'novel-workflow-hint', '打开后，写正文时告诉模型的字数（章节卡的字数和重场字数、【篇幅】、写本章指令的上下限）会按最近几章的实际字数打折扣：最近 3 章平均超出目标四成以内不动，超了每次最多调低 10 个百分点；某章写得比目标短就调高 10 个百分点并重写这一章（自动写本卷直接重写，手动时面板给按钮）。章节卡上、审稿、面板、定稿比对的仍是卡上的字数。现在的比例和最近几章的字数在「本卷大纲」里看、改。关掉后按卡上字数原样提示，各卷记下的比例留着，再打开接着用。'));
    list.append(tail);

    // 后台请求流式还是非流式：和各弹窗「模型」一行里的是同一个设置
    const sending = el('div', 'novel-workflow-route');
    const streamSelect = buildStreamSelect(getContext).label;
    streamSelect.className = 'novel-workflow-limit';
    streamSelect.append(el('span', 'novel-workflow-hint', STREAM_HINT));
    sending.append(el('b', '', '后台请求（审稿、定稿、收卷、整理等）'), streamSelect);
    list.append(sending);

    // 文风放在哪：深度 1 还是 2 哪个好要作者实测（见 doc/craft/book_style_requirement.md），给个开关方便对比
    const voiceBox = el('div', 'novel-workflow-route');
    voiceBox.append(el('b', '', '文风'));
    const depthRow = el('label', 'novel-workflow-limit');
    const depthSelect = el('select', 'text_pole');
    depthSelect.append(new Option('和章节卡、正文要求放在一起（深度 1）', '1'), new Option('单独一条，挨着通用的写法提醒（深度 2）', '2'));
    depthSelect.value = getSettings(context).voiceDepth === 2 ? '2' : '1';
    depthSelect.addEventListener('change', () => {
        const live = getContext();
        getSettings(live).voiceDepth = Number(depthSelect.value);
        live.saveSettingsDebounced();
        applyInjection(live, readVolume(live));
    });
    depthRow.append(el('span', '', '本书文风放在哪'), depthSelect,
        el('span', 'novel-workflow-hint', '只对填了【文风】的书有用。深度 1 离生成最近，模型最听，也最容易过度执行；深度 2 和你通用的「正文写法提醒」（世界书深度 2 条目）同一条消息，排在它后面。拿同一张章节卡各写一章比一比，选读着顺的那个。'));
    voiceBox.append(depthRow);
    list.append(voiceBox);

    // 界面：输入框上方的快捷按钮。有人输入框上方已经挤满了别的插件按钮，给个关掉的地方
    const ui = el('div', 'novel-workflow-route');
    ui.append(el('b', '', '界面'));
    const chipsRow = el('label', 'novel-workflow-change-head');
    const chipsBox = el('input');
    chipsBox.type = 'checkbox';
    chipsBox.checked = getSettings(context).showChips !== false;
    chipsRow.append(chipsBox, el('span', '', '在输入框上方显示快捷按钮'));
    chipsBox.addEventListener('change', () => {
        getSettings(getContext()).showChips = chipsBox.checked;
        getContext().saveSettingsDebounced();
    });
    ui.append(chipsRow, el('span', 'novel-workflow-hint', '「写作助手」打开完整面板（状态和全部功能）；在小说的对话里还会显示「下一步」、本章字数（差太多时点它插入压缩或扩写指令）和误开世界书的提醒。关掉后从扩展面板里用。'));
    const fillRow = el('label', 'novel-workflow-change-head');
    const fillBox = el('input');
    fillBox.type = 'checkbox';
    fillBox.checked = getSettings(context).fillForm !== false;
    fillRow.append(fillBox, el('span', '', '带填写栏的指令先在弹窗里分栏填'));
    fillBox.addEventListener('change', () => {
        getSettings(getContext()).fillForm = fillBox.checked;
        getContext().saveSettingsDebounced();
    });
    ui.append(fillRow, el('span', 'novel-workflow-hint', '开卷排纲、重排大纲、排一批、没有大纲时的空白章节卡：先弹一个窗，卷号、本卷主线、调整等每栏一个输入框，填完按原格式拼好插进输入框。关掉后照旧把整条指令插进输入框，自己在里面填。'));
    list.append(ui);

    general.append(el('p', 'novel-workflow-hint', '修改即时保存。'));
    const { Popup, POPUP_TYPE } = getContext();
    await new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭',
        onClosing: () => {
            prompts.flushPending();
            return true;
        },
    }).show();
}

/** 面板「正文模型」点「换」打开的小弹窗：正文没有自己的弹窗，模型就在这里选。 */
export async function showMainModelDialog(getContext) {
    const root = el('section', 'novel-workflow-archive');
    root.append(el('h3', '', '写正文用的模型'));
    root.append(el('p', 'novel-workflow-hint',
        '开卷排纲、写本章、按审稿意见修改、压缩扩写，这些都在聊天里生成，用的是酒馆的连接和预设。'
        + '选「不切换」就用你在顶部「API 连接」里连着的模型；选了某个连接配置，插件每次把指令插进输入框之前会先把酒馆切过去。'
        + '定稿、审稿、收卷这些后台步骤不受影响，它们的模型在各自弹窗的「模型」一行里选。'));
    const status = el('p', 'novel-workflow-hint');
    const show = () => {
        const { model, modelTone } = describeMainModel(getContext());
        status.textContent = `现在：${model}`;
        status.dataset.tone = modelTone === 'warn' ? 'warn' : '';
    };
    root.append(buildRoutePicker(getContext, ['main'], { onChange: show }).root, status);
    show();
    await popupOf(getContext, root).show();
}

/**
 * 上手指南：第一次装的人不知道从哪开始。只讲顺序和去哪点，细节留给各弹窗里的说明和使用手册。
 * 按「先选开书方式 → 再按模式讲怎么写」组织；两种模式的流程收在可折叠的区块里，一屏放得下。
 * 加了新功能、改了流程或按钮名，这里要跟着改（和 docs/使用手册.md、CHANGELOG.md 一起）。
 */
export async function showGuideDialog(getContext) {
    const root = el('section', 'novel-workflow-archive novel-workflow-guide');
    root.innerHTML = `
        <h3>上手指南</h3>
        <h4>开始前（只做一次）</h4>
        <ol>
            <li>在酒馆顶部「API 连接」里连上模型。面板「正文模型」那一行写着「还没连上」就是这步没做。</li>
            <li>建一个专门写小说的角色（名字随意，比如「写作助手」），和它开一个聊天。插件的功能都在这种单人聊天里用，群聊不行。</li>
            <li>预设照常用你习惯的那套（含破限）。插件自己发的后台请求，默认也带上预设里启用的条目。</li>
        </ol>
        <h4>第一次写，照这几步走</h4>
        <ol>
            <li>新开一个对话，点输入框上方的<b>「写作助手」</b>打开面板，点<b>「开新书」</b>。</li>
            <li>选「只有个想法」：插件在输入框里填好一条提示词，补上你想写什么，发送，和 AI 聊。</li>
            <li>聊定了点<b>「下一步：新建小说世界书」</b>：插件把聊定的人物、设定和大纲整理好存起来。</li>
            <li>之后一直点<b>「下一步」</b>：排这一卷的大纲 → 写一章 → 定稿 → 写下一章……该做什么它会告诉你。</li>
        </ol>
        <p>「下一步」在面板最上面，输入框上方也有一个。面板只显示这个对话用得到的按钮，别的按钮不认识可以先不管。</p>
        <h4>几个词是什么意思</h4>
        <ul>
            <li><b>世界书</b>：这本书的资料本，记着人物、设定、大纲和写到哪了。写每一章时插件自动挑用得上的带给 AI，所以隔了几十章它也记得。插件会建好、更新好，不用自己动手。</li>
            <li><b>章节卡</b>：一章的小计划，写这一章发生什么。一卷开头先排好整卷的卡，再一章章写。</li>
            <li><b>定稿</b>：这一章满意了，把里面的变化（谁受伤了、谁知道了什么）记进世界书，再写下一章。</li>
            <li><b>收卷</b>：一卷写完，把这一卷压缩成回顾，下一卷换个新对话写，免得对话越来越长。</li>
        </ul>
        <p>不写小说、去玩别的卡时，取消勾选面板最上面的<b>「启用写作助手」</b>，插件就完全不插手。要用时到酒馆的扩展面板里勾回来，书和进度都在。</p>
        <p>弹窗里生成的内容会自动存下：不小心关了，再打开还在，不用重新请求。</p>
        <p>下面这些用到时再点开看，更细的说明在使用手册里。</p>
        <details>
            <summary><b>开书有哪几种选法</b></summary>
            <p>都要在一个新对话里点。<b>「开新书」</b>里有五种：</p>
            <ul>
                <li><b>只有个想法</b>：先和 AI 聊，聊定了再建书。不知道聊什么，点输入框上方「规划提示词」，按顺序一条条用。</li>
                <li><b>已经聊好了</b>（新建小说世界书）：整理定案 → 生成条目 → 创建并绑定。</li>
                <li><b>大纲已经写好了</b>（导入已有大纲）：导入后可以在对话里改几处（规划提示词里有通读挑刺、分卷、加料、改一处、补齐缺项），再建书。没改的地方照用原文，不重写、不压缩。写好的大纲别用输入框旁的「附加文件」传，那样会被重新概括一遍。</li>
                <li><b>有一本现成的世界书</b>（用现成世界书开书）：见下面「用现成世界书开书怎么用」。</li>
                <li><b>不想列大纲</b>（轻量开书）：只为某个爽点、某类场面写，填人设和想看的就能开写。</li>
            </ul>
            <p><b>「从别人的小说开始」</b>里有四种，都要有原作的 txt（改写也可以只有大纲）：</p>
            <ul>
                <li><b>接着往下写</b>（续写已有小说）：从原作结尾接着写。想从中间某处接、后面的原文不要，在「只用到哪里为止」填截到哪里。</li>
                <li><b>改成另一个故事</b>（改写原作）：改结局、改感情线、换走向。手上有原作大纲就直接粘贴，没有就让插件把原作读一遍拼出来；在对话里和 AI 定好怎么改（从头改，还是保留前面一段从中间改），再建书，一卷一卷重新写。</li>
                <li><b>只借它的世界</b>（只借设定开新书）：只取世界观、规则、势力，人物和剧情自己重新定。</li>
                <li><b>原文不动，只加内容</b>（原作加料）：圈一段原文、写一句要加什么，点「开始加料」。结果一处一张卡，勾上的才合进原文；不满意的写意见「按意见重写」，漏了的用「我自己再加一处」，最后导出 txt。进度存在浏览器里，关了再开接着用。不建书。</li>
            </ul>
        </details>
        <details>
            <summary><b>剧情模式怎么写</b>（除了轻量开书，都是这种）</summary>
            <ol>
                <li><b>开书讨论</b>：和 AI 聊。不知道怎么聊，点输入框上方「规划提示词」，按阶段一个个填进输入框再发送。</li>
                <li><b>新建小说世界书</b>：整理定案 → 生成条目 → 创建并绑定 → 开第一卷。两步的结果都会保存，关了弹窗再开不用重新请求，建好书后自动删掉。生成条目也可以拿到别的对话里做：点「复制提示词」，新开对话发送，再回到这个对话把回复贴进「粘贴模型的回复」。本书设置（核心看点、节奏、结构、写作要求）和故事线会按讨论自动填好，之后在面板「这本书」那组随时改。</li>
                <li>（可选）<b>文风</b>：想认真定这本书的写法，点「本书设置」→ 展开「可选的工具」→<b>「文风对话」</b>，插件新开一个文风对话。输入框上方「规划提示词」里有定文风的几步：说想要什么 → 读参照 → 试写对比 → 专项调整。想参照别的小说，在文风对话里点面板的「文风」→「参照小说」，导入 txt，插件数统计、挑几段原文插进对话让模型读，长篇可以「换一批」再读几轮；别的 AI 写的文风说明直接贴进对话融合。定下来用「文风小结」整理，再点<b>「整合进世界书」</b>，写进本书设置的【文风】，之后每章写正文都带上、审稿也按它查。写了几章后，在卷对话里同样点「本书设置」→「文风对话」→<b>「校准文风」</b>，带上最近几章正文对着调（第一卷定稿到第 3～5 章时会提醒一次）。长篇参照可以让模型通读、旧文风可以让模型合并，都是点了才花钱。各人怎么说话写在本书设置的「人物说话」里（人物条目开头两行，定稿不会改它）；文风放深度 1 还是 2 在「设置」里切换。不定就跳过，一切照旧。</li>
                <li><b>开卷排纲</b>：先在弹窗里分栏填好卷号、本卷主线 → 插入后发送 →<b>「本卷大纲」</b>保存。可以填本卷章数；模型会先写本卷安排（主线节点和各条支线落在哪几章）再排章节卡。章节卡里写到的人名、地名，写那一章时会带上对应的世界书条目，所以这一章谁出场，卡里要写到名字。</li>
                <li>每一章：<b>写本章</b> → 发送 →（可选）独立审稿 →<b>定稿归档</b>。想省请求，可以在「设置」里改成每 2～5 章一起定稿。模型章章写超时可以在「设置」里打开「字数自动校准」：超四成就一点点调低告诉它的字数、写短了调回一点并重写这一章（「本卷大纲」里能看、能改），面板上比的仍是卡上的字数。</li>
                <li>一卷写完：<b>收卷</b> →<b>开下一卷</b>。收卷时会列出本卷新确立的设定（新境界、新规则、和真实历史不同的地方……），确认后追加进核心设定，之后写正文和审稿都按它来；建议退役的条目默认全部勾选，还要用的取消勾选再写回。总纲里没有下一卷时，先「规划后续卷」；下一卷还只是粗纲（写着「待细化」或只有几行）时，「下一步」会先提示<b>「细化第 N 卷」</b>，开规划讨论用「细化分卷」写全，不想细化也可以直接开下一卷。后面几卷的大纲已经在别处写好了的：开规划讨论后点「整理进总纲」，选<b>「导入写好的后续卷大纲」</b>，选文件或粘贴，原文按卷写进总纲（不改写、不压缩，也不用改成固定栏目），AI 只查冲突、补新人物条目和故事线；导入稿是重排过的完整分卷、比原来卷数少时，勾上「删掉总纲里的第 N 卷往后」。</li>
                <li>写坏了想重来：点<b>「回退 / 重写」</b>。本卷里只有后面几章不行，选「回退到第 N 章」；已经收卷的卷选「重写本卷」，在这本书任何一个对话里都能点，弹窗里选第几卷（那一卷的对话删了也行）。只改过程选「保留结局」，后面各卷不动；要改剧情选「改结局」，合并后从重写对话「规划后续卷」改后面的总纲，再「开下一卷」。回退、重写、体检前存的快照越攒越多时，用面板底部「备份与导出」→<b>「清理快照」</b>一次删掉不要的（卷末快照默认不勾，重写对话在用的副本删不了）。</li>
            </ol>
        </details>
        <details>
            <summary><b>轻量模式怎么写</b>（轻量开书的书）</summary>
            <ol>
                <li><b>排一批</b>：默认 4 章，在弹出的窗口里写一句「接下来想看什么」，插入后发送 →<b>保存这批章节卡</b>。</li>
                <li><b>写第 N 章</b>：一章章写，不用定稿，点「写下一章」时会把刚写的那章记为写完。写好了按钮还停在「写第 N 章」（回复开头没有「第N章」标题，插件认不出），点面板里的<b>「记为写完」</b>，可以顺手在开头补上章号标题。</li>
                <li>一批写完：<b>整理并排下一批</b>，更新人物现状、关系进度和用过的花样，免得写崩或重复；整理不了也可以跳过。</li>
                <li>一个对话写满 30 章，按提示<b>开新对话接着写</b>。</li>
                <li>写着写着想认真写下去：<b>升级成剧情模式</b>，整理出总纲、人物条目和故事线。</li>
            </ol>
        </details>
        <details>
            <summary><b>用现成世界书开书怎么用</b></summary>
            <p>先在酒馆的世界书界面把那本书导入进来，再新开一个对话，点「开新书」→「有一本现成的世界书」：</p>
            <ol>
                <li><b>选原书、填主角</b>：原书里的 {{user}}（扮演时指玩家）会换成主角的名字。主角可以是新角色，也可以从下拉里选一个原书人物。</li>
                <li><b>看体检结果</b>：插件逐条分好类。人物、地点、势力这些设定原样保留；变量、状态栏、输出格式这类扮演用的默认停用；文风、基调类的迁入本书设置；分隔用的空条目不复制。展开各类可以逐条改，拿不准的一律当设定保留。</li>
                <li><b>关键词</b>：单字的、书里到处都在用的关键词几乎每章都会命中，默认勾上删掉。下面能看到每章大概要带多少字，和你的世界书预算比一比；也可以贴一段正文试算。</li>
                <li><b>写作要求</b>：原书有文风、基调类条目时，点「让 AI 整理」，或者自己写几句。</li>
                <li><b>选一条路</b>：
                    <ul>
                        <li><b>下一步：轻量开书</b>：起个新书名（不能和原书同名），填想看的，马上开写，之后按轻量模式来。</li>
                        <li><b>下一步：剧情模式</b>：这个对话就是开书讨论，原书设定会自动附上，用「规划提示词」里专门的一套聊故事。聊定了点<b>「新建小说世界书」</b>：只生成本书设置、总纲、故事线和新人物，原书条目原样复制；生成后可以点「拆分秘密」，把原书条目里写的隐藏真相挪进总纲的信息差，免得人物一出场就露底。之后按剧情模式写。聊到一半想改体检结果，在这个对话里再点一次「开新书」→「有一本现成的世界书」。</li>
                    </ul>
                </li>
            </ol>
            <p>原书一个字都不动，同一本原书可以开好几本小说。新书里有一条停用的「〔来源〕」，请不要删。定稿时，原书带来的人物条目只改末尾的「近况」，不重写原书作者的设定。</p>
            <p>已经在写的书，点「本书设置」→ 展开「可选的工具」→<b>「世界书体检」</b>也能查一遍，改之前会自动存一份快照。用现成世界书开的书，原书作者出了新版本时，在体检弹窗里点「对比原书新版本」，把新加的条目和改过的设定合并过来。</p>
        </details>
        <details>
            <summary><b>自动写本卷</b></summary>
            <p>一章接一章地写（可选审稿并改一轮）：剧情模式按设置里的定稿频率定稿，写到指定章停；轻量模式写完这一批就停。偶发的报错（包括模型回空、审稿回复不像意见）自动重试，连续出错几次停止可以在弹窗里设；超过「最多等几分钟」没有动静会放弃重发，接口后台显示已经返回、这里还在等时，也可以自己点<b>「重发这一步」</b>；流式写到一半断了会删掉半截重写，断的原因、认不出章号时实际收到了什么，都写在弹窗的「运行记录」里；key 无效、提示词被拦截、额度用完这类重试也没用的直接停，并说明怎么改。默认开着后台保活（运行期间播放无声音频），切到别的应用或锁屏也不会断；跑完或出错停下时会响一声提示音（手机上还会震动，https 的酒馆还会弹系统通知）。每章的审稿意见在弹窗的「审稿记录」里，模型原文和交给写作模型的意见并排放，定稿后也留着最近 10 次。</p>
        </details>
        <details>
            <summary><b>备份、导出、看用量</b></summary>
            <p>写了一段时间之后，在这本书的任意对话里点面板底部<b>「备份与导出」→「备份整本书，或从备份恢复」→「导出整本书」</b>，存一个备份文件：换电脑、换酒馆、误删世界书时，用同一个弹窗里的「从备份恢复」整本找回来。想把写好的正文拿出来看，选「导出本卷 txt」。</p>
            <p>想知道钱花在哪一步，点面板底部<b>「用量」</b>：按步骤、模型、作品、日期看请求次数和收发字数。哪一步占得多又不太需要强模型，就在那一步弹窗的「模型」一行换成便宜的。</p>
        </details>
        <details>
            <summary><b>模型怎么选</b></summary>
            <ul>
                <li><b>写正文</b>：用酒馆当前的连接。想固定用某个模型，在面板「正文模型」那一行点「换」。</li>
                <li><b>其他每一步</b>（整理定案、生成条目、定稿、审稿、收卷……）：在那一步弹窗里的<b>「模型」一行</b>选，选过会记住；不选就跟随当前连接。</li>
                <li>想让不同步骤用不同模型（比如整理用便宜的、写正文用强的）：先把模型存成酒馆的「API 连接配置」（在「API 连接」面板最上面那一行新建），之后下拉框里就能选。</li>
                <li>某一步老是不按格式输出、或者提示被截断：点开「模型」一行下面的<b>「预设条目与回复长度」</b>，把预设条目改成「只带勾选的」只留破限，或者调大最大长度。</li>
                <li>同一处还有<b>「接收方式」</b>：流式（默认）/ 非流式，所有后台步骤共用。流式边写边传，连接不容易断；不通时插件会自动改用非流式重发一次。总是不通再选非流式。</li>
                <li>报错或结果缺了一块、看不出为什么：展开按钮下面的<b>「查看模型原始输出」</b>（整理进总纲、收卷、生成条目、倒推、故事线等弹窗都有），看模型实际回了什么：末尾断在半句话上就是撞上了最大长度，格式不对就是模型没照做。</li>
                <li>写正文、审稿这类在对话里生成的回复，页面上空着时插件会弹提示，说明是被正则藏了、被当成思考过程了、还是接口真没回，以及该怎么办（只在绑了书的对话里检查）。</li>
            </ul>
        </details>
        <p class="novel-workflow-hint">插件的指令只插进输入框、不会自动发送：你看一眼、改一改，再自己点发送。篇幅上限、文本清理、给提示词加自己的要求，都在面板底部「设置」里。</p>`;
    await popupOf(getContext, root).show();
}
