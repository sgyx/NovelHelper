// 设置弹窗里的「提示词」页：给各条提示词加附加要求。
//
// 界面刻意只用「一个下拉框 + 一个编辑区」：十几条提示词各占一块卡片的话，整页会变成一长串大同小异的文本框，
// 找不到自己要改的那条，也看不出改过哪几条。下拉框里改过的标一个「●」，下面再列一行「已加要求的」。
import { getLimit } from './settings.js';
import { PROMPT_GROUPS, PROMPT_ITEMS, getPromptExtra, savePromptExtra } from './prompt-extras.js';
import { DIGEST_INSTRUCTIONS, REVIEW_INSTRUCTIONS, revisionPrompt } from './discussion.js';
import { BUILD_BOOK_INSTRUCTIONS } from './book-workflow.js';
import { archiveInstructions } from './world-state.js';
import { LORE_INSTRUCTIONS } from './lore.js';
import { closeInstructions, RETIRE_INSTRUCTIONS } from './volume-close.js';
import { LOOKUP_INSTRUCTIONS } from './recall.js';
import { planExtendInstructions } from './planning.js';
import { CHUNK_INSTRUCTIONS, PLAN_INSTRUCTIONS, borrowInstructions, continueBuildInstructions } from './chunking.js';
import { adaptCompressInstructions } from './adapt.js';
import { SPICE_INSTRUCTIONS, SPOT_INSTRUCTIONS } from './spice.js';
import { recapInstructions, rewindInstructions } from './rewind.js';
import { MERGE_INSTRUCTIONS } from './voice.js';
import { NOTES_INSTRUCTIONS, READ_INSTRUCTIONS } from './voice-ref.js';
import { CLOSE_THREADS_INSTRUCTIONS, EXTRACT_THREADS_INSTRUCTIONS } from './threads.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * 默认提示词全文，给作者对照着写附加要求。带字数上限的按当前设置渲染，和实际发出去的一致。
 * 聊天指令（写本章、排纲）每次插进输入框都看得到全文，这里不重复。
 */
function defaultText(context, id) {
    const limit = name => getLimit(context, name);
    const texts = {
        revise: () => revisionPrompt('（这里是审稿意见）'),
        digest: () => DIGEST_INSTRUCTIONS,
        buildBook: () => BUILD_BOOK_INSTRUCTIONS,
        archive: () => archiveInstructions(limit('stateLimit')),
        lore: () => LORE_INSTRUCTIONS,
        review: () => REVIEW_INSTRUCTIONS,
        closeVolume: () => closeInstructions(limit('reviewLimit'), limit('recapLimit'), { patchOutline: true }),
        retire: () => RETIRE_INSTRUCTIONS,
        threads: () => `（整理故事线）\n${EXTRACT_THREADS_INSTRUCTIONS}\n\n（收卷时更新进度）\n${CLOSE_THREADS_INSTRUCTIONS}`,
        lookup: () => LOOKUP_INSTRUCTIONS,
        plan: () => `（以已写完 2 卷为例）\n${planExtendInstructions(2, { earlier: true, patch: true })}`,
        continueChunk: () => CHUNK_INSTRUCTIONS,
        continueBuild: () => continueBuildInstructions(limit('recapLimit'), limit('stateLimit')),
        continuePlan: () => PLAN_INSTRUCTIONS,
        borrowBuild: () => borrowInstructions(),
        adaptDraft: () => adaptCompressInstructions(3000),
        spice: () => `（整段加料）\n${SPICE_INSTRUCTIONS}\n\n（按意见重写、自己再加一处）\n${SPOT_INSTRUCTIONS}`,
        rewind: () => rewindInstructions(limit('stateLimit'), limit('recapLimit'), true),
        recap: () => recapInstructions(limit('recapLimit')),
        voiceRead: () => `（每段）\n${READ_INSTRUCTIONS}\n\n（合成笔记）\n${NOTES_INSTRUCTIONS}`,
        voiceMerge: () => MERGE_INSTRUCTIONS,
    };
    return texts[id]?.() ?? null;
}

export function buildPromptPage(getContext) {
    const page = el('div', 'novel-workflow-prompt-page');
    page.append(el('p', 'novel-workflow-hint',
        '在默认提示词后面追加你自己的要求，比如审稿更看重文风、定稿多记哪些细节。只能追加、不能删改默认内容：'
        + '默认内容里写着输出格式，插件靠它把回复读回来，删了就读不出来。附加要求和默认冲突时，以附加要求为准。'));

    const pickRow = el('label', 'novel-workflow-prompt-pick');
    const select = el('select', 'text_pole');
    pickRow.append(el('b', '', '提示词'), select);
    const where = el('p', 'novel-workflow-hint');
    const field = el('textarea', 'text_pole');
    field.rows = 5;
    const actions = el('div', 'novel-workflow-actions');
    const clear = el('button', 'menu_button', '清空');
    clear.type = 'button';
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    actions.append(clear, status);
    const defaults = el('details', 'novel-workflow-prompt-default');
    const defaultsBody = el('pre', 'novel-workflow-overview-text');
    defaults.append(el('summary', '', '查看默认提示词'), defaultsBody);
    const summary = el('p', 'novel-workflow-hint');
    page.append(pickRow, where, field, actions, defaults, summary);

    const options = new Map();
    for (const group of PROMPT_GROUPS) {
        const optgroup = el('optgroup');
        optgroup.label = group.title;
        for (const item of group.items) {
            const option = new Option(item.label, item.id);
            options.set(item.id, option);
            optgroup.append(option);
        }
        select.append(optgroup);
    }

    function markOptions() {
        const context = getContext();
        const changed = [];
        for (const item of PROMPT_ITEMS) {
            const has = Boolean(getPromptExtra(context, item.id));
            options.get(item.id).textContent = has ? `${item.label} ●` : item.label;
            if (has) changed.push(item.label);
        }
        summary.textContent = changed.length ? `已加附加要求的（● 标记）：${changed.join('、')}` : '目前所有提示词都是默认内容。';
    }

    function show() {
        const context = getContext();
        const item = PROMPT_ITEMS.find(entry => entry.id === select.value);
        where.textContent = `用在：${item.where}`;
        field.value = getPromptExtra(context, item.id);
        field.placeholder = item.placeholder || '写下要追加的要求，留空就是默认。';
        status.textContent = '修改即时保存。';
        const text = defaultText(context, item.id);
        defaults.hidden = text === null;
        defaults.open = false;
        defaultsBody.textContent = text ?? '';
    }

    // 边打边存，但别每个字都写一次设置：停手半秒再存。pending 记着是哪一条的哪段文字：
    // 停手不到半秒就切到别的提示词时，change 事件触发时下拉框已经是新值了，不能再按 select.value 存
    let timer = null;
    let pending = null;
    function flush() {
        clearTimeout(timer);
        timer = null;
        if (!pending) return;
        savePromptExtra(getContext(), pending.id, pending.text);
        pending = null;
        status.textContent = '已保存。';
        markOptions();
    }
    field.addEventListener('input', () => {
        clearTimeout(timer);
        pending = { id: select.value, text: field.value };
        status.textContent = '…';
        timer = setTimeout(flush, 500);
    });
    field.addEventListener('blur', flush);
    select.addEventListener('change', () => {
        flush();
        show();
    });
    clear.addEventListener('click', () => {
        clearTimeout(timer);
        timer = null;
        pending = null;
        field.value = '';
        savePromptExtra(getContext(), select.value, '');
        status.textContent = '已清空，恢复默认。';
        markOptions();
    });

    // 默认打开第一条已经改过的：回来调整的人多半就是要改它
    const first = PROMPT_ITEMS.find(item => getPromptExtra(getContext(), item.id));
    select.value = (first ?? PROMPT_ITEMS[0]).id;
    markOptions();
    show();
    // 关弹窗时调用：停手不到半秒就点了关闭，最后几个字还在 pending 里
    page.flushPending = flush;
    return page;
}
