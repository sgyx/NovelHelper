// 请求用量统计：记录插件发出的每一次模型请求（后台任务 + 聊天里写正文），面板底部「用量」按钮看汇总。
// 只是让作者知道钱花在哪一步、哪个模型上，方便决定哪一步换便宜模型；不拦请求、不限额。
//
// 两个记录入口：
// - 后台任务（定稿、审稿、收卷……）都走 llm.js 的 runTask，在那里调 recordTask；
// - 正文在聊天里生成，插件不经手请求，只能听酒馆的事件：CHAT_COMPLETION_SETTINGS_READY 带着要发的消息和模型，
//   回复到了（MESSAGE_RECEIVED）再补上回复字数。type 为 quiet 的是 generateRaw / 后台生成（包括 runTask 自己
//   跟随当前连接时发的），跳过，免得和 recordTask 记重；别的扩展的后台请求也是 quiet，不算进来。
//   只记绑了作品世界书的对话：用户平时角色扮演的请求和小说无关。
import { METADATA_KEY } from './st-api.js';
import { getSettings, pluginOn, TASKS } from './settings.js';
import { addReply, addUsage, dayOf, formatChars, messageChars, pruneUsage, rangeStart, readUsage, summarize } from './usage-data.js';

const MAIN_TYPES = new Set(['normal', 'regenerate', 'swipe', 'continue', 'impersonate']);
const LABELS = { main: '写正文（聊天里生成）', ...Object.fromEntries(TASKS.filter(task => task.id !== 'main').map(task => [task.id, task.label])) };

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function store(context) {
    const settings = getSettings(context);
    settings.usage = readUsage(settings.usage);
    return settings.usage;
}

function save(context) {
    try {
        context.saveSettingsDebounced();
    } catch (error) {
        console.warn('[novel-writing-workflow] 保存用量统计失败。', error);
    }
}

const bookOf = context => String(context.chatMetadata?.[METADATA_KEY] ?? '');

/** 跟随当前连接时用的是哪个模型（取不到就写接口来源） */
export function currentModel(context) {
    try {
        return context.getChatCompletionModel?.() || context.chatCompletionSettings?.chat_completion_source || context.mainApi || '';
    } catch {
        return context.mainApi || '';
    }
}

/** runTask 每次请求结束（成功或失败）调一次。统计出错不能影响任务本身，所以整个包住 */
export function recordTask(context, { task, model, messages, reply = '', failed = false }) {
    try {
        const usage = store(context);
        addUsage(usage, { book: bookOf(context), task, model, inChars: messageChars(messages), outChars: String(reply ?? '').length, failed });
        pruneUsage(usage);
        save(context);
    } catch (error) {
        console.warn('[novel-writing-workflow] 记录用量失败。', error);
    }
}

// 正文请求记下来以后，回复到了要补字数：记住是哪一笔
let pendingMain = null;

/** 在 index.js 里注册一次 */
export function watchMainUsage(getContext) {
    const { eventSource, eventTypes } = getContext();
    if (eventTypes.CHAT_COMPLETION_SETTINGS_READY) {
        eventSource.on(eventTypes.CHAT_COMPLETION_SETTINGS_READY, data => {
            try {
                const context = getContext();
                if (!data || !pluginOn(context) || !MAIN_TYPES.has(data.type) || !bookOf(context)) return;
                const usage = store(context);
                pendingMain = { day: dayOf(), book: bookOf(context), task: 'main', model: data.model || currentModel(context), chatId: context.getCurrentChatId?.() };
                addUsage(usage, { ...pendingMain, inChars: messageChars(data.messages) });
                pruneUsage(usage);
                save(context);
            } catch (error) {
                console.warn('[novel-writing-workflow] 记录正文用量失败。', error);
            }
        });
    }
    if (eventTypes.MESSAGE_RECEIVED) {
        eventSource.on(eventTypes.MESSAGE_RECEIVED, messageId => {
            try {
                const context = getContext();
                const mine = pendingMain;
                pendingMain = null;
                if (!mine || context.getCurrentChatId?.() !== mine.chatId) return;
                const message = context.chat?.[messageId] ?? context.chat?.at(-1);
                if (!message || message.is_user) return;
                addReply(store(context), { ...mine, outChars: String(message.mes ?? '').length });
                save(context);
            } catch (error) {
                console.warn('[novel-writing-workflow] 记录正文回复字数失败。', error);
            }
        });
    }
}

/** 估算 token：拿一段真实正文让酒馆当前的分词器数一下，得出「每字多少 token」。数不了返回 null */
async function tokenRatio(context) {
    const sample = [...(context.chat ?? [])].reverse().find(message => !message.is_user && String(message.mes ?? '').length > 500)?.mes
        ?? '林远推开门，雨下得很大。他在屋檐下站了很久，才想起手里还攥着那封没拆的信。信封上的字迹他认得，是师父的。';
    const text = String(sample).slice(0, 3000);
    try {
        const tokens = await context.getTokenCountAsync?.(text);
        return Number.isFinite(tokens) && tokens > 0 ? tokens / text.length : null;
    } catch {
        return null;
    }
}

export async function showUsageDialog({ getContext, notice }) {
    const context = getContext();
    const usage = store(context);
    const ratio = await tokenRatio(context);
    const root = el('section', 'novel-workflow-archive novel-workflow-usage');
    root.innerHTML = `
        <h3>请求用量</h3>
        <p class="novel-workflow-hint">插件发出的每一次模型请求都记在这里：定稿、审稿、收卷这些后台步骤，加上绑了作品世界书的对话里写正文（包括重新生成、继续）。
        记的是发送和回复的字数，失败的请求也算一次。只存在这台酒馆的设置里，最多留 90 天。</p>
        <div class="novel-workflow-usage-filters">
            <label>时间<select data-range class="text_pole">
                <option value="today">今天</option>
                <option value="7" selected>最近 7 天</option>
                <option value="30">最近 30 天</option>
                <option value="all">全部</option>
            </select></label>
            <label>作品<select data-book class="text_pole"><option value="">全部作品</option></select></label>
            <label>分组<select data-by class="text_pole">
                <option value="task">按步骤</option>
                <option value="model">按模型</option>
                <option value="book">按作品</option>
                <option value="day">按天</option>
            </select></label>
        </div>
        <p data-total class="novel-workflow-hint"></p>
        <div data-table></div>
        <p data-ratio class="novel-workflow-hint"></p>
        <div class="novel-workflow-actions">
            <button data-clear type="button" class="menu_button">清空记录</button>
        </div>`;
    const $ = selector => root.querySelector(selector);
    const tokens = chars => (ratio ? `≈${formatChars(chars * ratio)}` : '—');
    $('[data-ratio]').textContent = ratio
        ? `token 是按酒馆当前接口的分词器数一段正文估出来的（这台上约 ${ratio.toFixed(2)} token/字），不同模型差别不小，只当量级看；准确的花费以接口后台的账单为准。`
        : '酒馆当前接口数不了 token，只显示字数。中文大致一个字一个 token 上下，不同模型差别不小；准确的花费以接口后台的账单为准。';

    function render() {
        const from = rangeStart($('[data-range]').value);
        const book = $('[data-book]').value;
        const by = $('[data-by]').value;
        const result = summarize(usage, { from, book, by });
        const bookSelect = $('[data-book]');
        for (const name of result.books) {
            if (![...bookSelect.options].some(option => option.value === name)) bookSelect.append(new Option(name, name));
        }
        const { total } = result;
        $('[data-total]').textContent = total.count
            ? `共 ${total.count} 次请求${total.failed ? `（其中失败 ${total.failed} 次）` : ''}，发送 ${formatChars(total.inChars)} 字、回复 ${formatChars(total.outChars)} 字；token 约 ${tokens(total.inChars)} 发送 / ${tokens(total.outChars)} 回复。`
            : '这个范围里还没有记录。';
        const table = el('table', 'novel-workflow-outline-table');
        const head = el('tr');
        for (const label of [{ task: '步骤', model: '模型', book: '作品', day: '日期' }[by], '次数', '发送字数', '回复字数', '发送 token', '占比']) head.append(el('th', '', label));
        table.append(head);
        const all = total.inChars + total.outChars || 1;
        for (const row of result.rows) {
            const tr = el('tr');
            const name = by === 'task' ? LABELS[row.key] ?? row.key : row.key;
            const share = `${Math.round(((row.inChars + row.outChars) / all) * 100)}%`;
            for (const value of [name, `${row.count}${row.failed ? `（败 ${row.failed}）` : ''}`, formatChars(row.inChars), formatChars(row.outChars), tokens(row.inChars), share]) tr.append(el('td', '', value));
            table.append(tr);
        }
        $('[data-table]').replaceChildren(...(result.rows.length ? [table] : []));
    }

    for (const selector of ['[data-range]', '[data-book]', '[data-by]']) $(selector).addEventListener('change', render);
    $('[data-clear]').addEventListener('click', async () => {
        const live = getContext();
        const ok = await live.callGenericPopup('清空全部用量记录？所有作品、所有日期的记录都会删掉，不能恢复。', live.POPUP_TYPE.CONFIRM);
        if (!ok) return;
        usage.rows = {};
        usage.since = null;
        save(live);
        render();
        notice('用量记录已清空。', 'success');
    });
    render();
    const { Popup, POPUP_TYPE } = context;
    await new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' }).show();
}
