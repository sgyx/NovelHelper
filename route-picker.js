// 弹窗里的「模型」一行：每个会请求 AI 的弹窗都在自己里面选模型、调预设条目和回复长度。
//
// 为什么全放进弹窗、不再有统一的「模型与预设」菜单：同一个任务有时想用轻量模型省钱、有时想换强模型重跑，
// 报错提示也常常是「调大最大长度」「只带破限」——要是得关掉弹窗去另一个菜单里找对应的那一项再回来，
// 第一次用的人根本找不到。设置照旧按任务存（settings.js 的 routes），同一个任务出现在几个弹窗里时改的是同一份。
// 选的是酒馆的「连接配置」，后台任务单独发请求，不切换酒馆当前的连接，正在写正文的连接不受影响。
import { describeProfile, findProfile, listProfiles, presetEntriesFor } from './llm.js';
import { TASKS, backgroundStream, getRoute, getSettings, saveRoute } from './settings.js';

// 弹窗里位置窄，用短名
const SHORT_LABELS = {
    main: '写正文',
    archive: '剧情状态',
    lore: '人物条目',
    closeVolume: '收卷整理',
    retire: '退役条目',
    threads: '故事线',
    review: '审稿',
    lookup: '查原文',
    continueChunk: '逐段整理',
    buildBook: '整理与生成',
    plan: '整理进总纲',
    rewind: 'AI 倒推',
    spice: '原作加料',
    voiceRead: '通读参照',
    voiceMerge: '合并文风',
};

const MODE_HINTS = {
    preset: '和普通聊天一样，预设里启用的条目都带上，破限才会生效。若带上的写作类条目（文风、输出正文、思维链）让模型改去写小说、不按格式输出，改成「只带勾选的」，只留破限。',
    custom: '只带下面勾选的条目。一般只留破限类条目即可。',
    none: '一个条目都不带，只用预设里的生成参数（温度、思考强度等）。内容可能被拒绝或删改。',
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/** 酒馆当前连接在用的模型，给「跟随当前连接」配个名字：光写「当前连接」，新手不知道到底是哪个模型。 */
export function currentConnectionLabel(context) {
    let model = '';
    try {
        model = context.mainApi === 'openai' ? context.getChatCompletionModel?.() ?? '' : '';
    } catch {
        model = '';
    }
    if (!model && context.onlineStatus && context.onlineStatus !== 'no_connection') model = String(context.onlineStatus);
    const selected = context.extensionSettings?.connectionManager?.selectedProfile;
    const name = selected ? findProfile(context, selected)?.name : '';
    const parts = [name, model].filter(Boolean);
    return parts.length ? `当前连接（${parts.join(' · ')}）` : '当前连接';
}

/**
 * 面板状态区「正文模型」那一行。没连上模型时直接说，第一次装的人最常卡在这里：
 * 点什么都报「请求失败」，却不知道是酒馆根本没连 API。
 */
export function describeMainModel(context) {
    const { profileId } = getRoute(context, 'main');
    if (profileId) {
        const profile = findProfile(context, profileId);
        if (!profile) return { model: '指定的连接配置已被删除，点「换」重选', modelTone: 'warn' };
        return { model: `${describeProfile(profile)}，插入指令时自动切过去`, modelTone: 'ok' };
    }
    if (!context.onlineStatus || context.onlineStatus === 'no_connection') {
        return { model: '还没连上模型：先在顶部「API 连接」面板里选好接口和模型、点连接', modelTone: 'warn' };
    }
    return { model: currentConnectionLabel(context), modelTone: 'ok' };
}

/**
 * 「只带勾选的」模式下按当前配置的预设校正勾选：新预设里没有的条目去掉；去完一条不剩，
 * 从预设当前启用的条目开始（第一次切到这个模式时也是这样，比从零勾起省事，也不会把破限悄悄全丢了）。
 */
function fixEntries(context, route) {
    if (route.presetMode !== 'custom') return route;
    const entries = presetEntriesFor(context, route.profileId);
    let presetEntries = route.presetEntries.filter(id => entries.some(entry => entry.identifier === id));
    if (!presetEntries.length) presetEntries = entries.filter(entry => entry.enabledInPreset).map(entry => entry.identifier);
    return { ...route, presetEntries };
}

/**
 * 一个配置都列不出来时，说清楚是哪种情况：三种情况的处理办法完全不同，
 * 笼统一句「先存配置」会让已经存过配置的人摸不着头脑。
 */
function whyNoProfiles(context) {
    if (context.extensionSettings?.disabledExtensions?.includes('connection-manager')) {
        return '酒馆自带的连接配置扩展（Connection Manager）被禁用了：在扩展面板的「管理扩展程序」里重新启用它，这里就能选模型。';
    }
    const saved = context.extensionSettings?.connectionManager?.profiles ?? [];
    if (saved.length) {
        return `你存了 ${saved.length} 个 API 连接配置，但都没有记录 API（新建时点掉了「API」那一项，或是插件不支持的接口），用不了。在「API 连接」面板最上面重新新建一个，保留 API 和模型两项。`;
    }
    return '不换也能用：所有步骤都用你现在连着的模型。想让某一步用别的模型（比如整理用便宜的、写正文用强的），'
        + '要先把那个模型存成「API 连接配置」（一次就行）：打开顶部「API 连接」面板，选好接口和模型 → 点面板最上面「连接配置」那一行带加号的图标（新建），'
        + '起个名字保存 → 再把模型换回原来的。之后这里的下拉框就能直接选，选过会记住。';
}

function describeSending(context, route) {
    if (route.presetMode === 'none') return '不带预设条目';
    const entries = presetEntriesFor(context, route.profileId);
    const count = route.presetMode === 'custom'
        ? route.presetEntries.filter(id => entries.some(entry => entry.identifier === id)).length
        : entries.filter(entry => entry.enabledInPreset).length;
    return route.presetMode === 'custom' ? `只带勾选的 ${count} 条预设条目` : `带预设里启用的 ${count} 条`;
}

/**
 * 后台请求流式 / 非流式的选择。所有步骤共用一个设置，每个弹窗的「模型」一行和面板底部「设置」里都放一份：
 * 流式不通是接口的问题，不是某一步的问题；而作者发现不通时，人就在那个弹窗里。
 */
export function buildStreamSelect(getContext) {
    const label = el('label');
    const select = el('select', 'text_pole');
    select.append(new Option('流式（默认）', 'on'), new Option('非流式', 'off'));
    select.title = '所有后台步骤共用这一个设置。写正文在聊天里生成，流不流式看酒馆自己的预设。';
    const render = () => { select.value = backgroundStream(getContext()) ? 'on' : 'off'; };
    select.addEventListener('change', () => {
        const live = getContext();
        getSettings(live).backgroundStream = select.value === 'on';
        live.saveSettingsDebounced();
    });
    render();
    label.append(el('span', '', '接收方式'), select);
    return { label, select, render };
}

export const STREAM_HINT = '流式：模型边写边传，连接上一直有数据，不容易断。非流式：等全部写完再一次收回，写得久时手机网络或云服务器可能把连接悄悄断掉，接口后台显示已经返回、这里却收不到。流式不通时插件会自动改用非流式重发一次；总是这样（接口的流式有毛病）再选非流式。所有后台步骤共用。';

/** 一个后台任务的「预设条目 + 最大长度」。正文不在这里：它在聊天里生成，本来就走完整预设和酒馆自己的回复长度。 */
function buildAdvanced(getContext, taskId, { showName, onSaved }) {
    const task = TASKS.find(item => item.id === taskId);
    const box = el('div', 'novel-workflow-route-advanced');
    if (showName) box.append(el('b', '', SHORT_LABELS[taskId] ?? task.label));

    const row = el('div', 'novel-workflow-route-row');
    const modeLabel = el('label');
    const mode = el('select', 'text_pole');
    mode.append(
        new Option('跟随预设（默认）', 'preset'),
        new Option('只带勾选的条目', 'custom'),
        new Option('都不带', 'none'),
    );
    modeLabel.append(el('span', '', '预设条目'), mode);
    const lengthLabel = el('label');
    const maxTokens = el('input', 'text_pole');
    maxTokens.type = 'number';
    maxTokens.min = '256';
    maxTokens.step = '256';
    maxTokens.title = '最大回复长度（token）。开了思考的模型，思考也算在里面，别设太小；回复被截断（提示缺结束标记）就调大。';
    lengthLabel.append(el('span', '', '最大长度'), maxTokens);
    row.append(modeLabel, lengthLabel);

    const hint = el('span', 'novel-workflow-hint');
    const entriesBox = el('details');
    const entriesSummary = el('summary');
    const entryList = el('div', 'novel-workflow-entries');
    entriesBox.append(entriesSummary, entryList);
    box.append(row, hint, entriesBox);
    let disabled = false;

    function save(route) {
        saveRoute(getContext(), taskId, route);
        onSaved();
    }

    function render() {
        const context = getContext();
        const route = getRoute(context, taskId);
        mode.value = route.presetMode;
        maxTokens.value = String(route.maxTokens);
        mode.disabled = maxTokens.disabled = disabled;
        hint.textContent = MODE_HINTS[route.presetMode];
        const entries = presetEntriesFor(context, route.profileId);
        const picked = new Set(route.presetEntries);
        const sending = route.presetMode === 'none' ? [] : entries.filter(entry => (route.presetMode === 'custom' ? picked.has(entry.identifier) : entry.enabledInPreset));
        entriesSummary.textContent = `会带上的预设条目：${sending.length} 条（点开查看${route.presetMode === 'custom' ? '、勾选' : ''}）`;
        entryList.replaceChildren();
        if (!entries.length) entryList.append(el('span', 'novel-workflow-hint', '这个连接的预设里没有可附带的条目（或是文本补全接口）。'));
        for (const entry of entries) {
            const label = el('label');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = sending.includes(entry);
            // 只有「只带勾选的」能改；另外两种模式下勾选框只是告诉你会带哪些
            check.disabled = disabled || route.presetMode !== 'custom';
            check.addEventListener('change', () => {
                const live = getRoute(getContext(), taskId);
                const next = new Set(live.presetEntries);
                if (check.checked) next.add(entry.identifier);
                else next.delete(entry.identifier);
                save({ ...live, presetEntries: [...next] });
                render();
            });
            label.append(check, el('span', '', entry.name), el('span', 'novel-workflow-hint', `${entry.afterHistory ? '放在任务之后' : '放在任务之前'}${entry.enabledInPreset ? '' : '，预设里未启用'}`));
            entryList.append(label);
        }
    }

    mode.addEventListener('change', () => {
        const context = getContext();
        save(fixEntries(context, { ...getRoute(context, taskId), presetMode: mode.value }));
        render();
    });
    maxTokens.addEventListener('change', () => {
        const value = Math.max(256, Number.parseInt(maxTokens.value, 10) || task.maxTokens);
        save({ ...getRoute(getContext(), taskId), maxTokens: value });
        render();
    });
    render();
    return {
        box,
        render,
        setDisabled(value) {
            if (value === disabled) return;
            disabled = value;
            render();
        },
    };
}

/**
 * 返回一个可以直接 append 进弹窗的元素。taskIds 是这个弹窗会用到的任务（'main' 也可以放进来：
 * 自动写本卷要写正文）。busy() 为 true 时（正在生成）全部禁用：生成到一半换配置，状态栏写的和实际用的就对不上了。
 * onChange(taskId) 在设置已保存后调用。
 */
export function buildRoutePicker(getContext, taskIds, { busy = () => false, onChange = () => {} } = {}) {
    const context = getContext();
    const profiles = listProfiles(context);
    const tasks = taskIds.map(id => TASKS.find(item => item.id === id)).filter(Boolean);
    const root = el('div', 'novel-workflow-route-picker');
    const row = el('div', 'novel-workflow-route-picker-row');
    row.append(el('span', 'novel-workflow-route-picker-title', '模型'));
    root.append(row);
    const selects = [];

    if (!profiles.length) {
        row.append(el('span', 'novel-workflow-route-current', currentConnectionLabel(context)));
        const help = el('details', 'novel-workflow-route-help');
        help.append(el('summary', '', '想换模型？'), el('span', 'novel-workflow-hint', whyNoProfiles(context)));
        row.append(help);
    } else {
        for (const task of tasks) {
            const route = getRoute(context, task.id);
            const label = el('label');
            const select = el('select', 'text_pole');
            select.title = task.kind === 'main'
                ? '写正文在聊天里生成：选了配置，插入指令前会把酒馆的连接切过去；「不切换」就用你当前的连接。'
                : `${task.label}。${task.hint} 只给这一步单独发请求用，不会切换你当前的 API 连接；会记住。`;
            select.append(new Option(task.kind === 'main' ? `不切换：${currentConnectionLabel(context)}` : `跟随${currentConnectionLabel(context)}`, ''));
            for (const profile of profiles) select.append(new Option(describeProfile(profile), profile.id));
            if (route.profileId && !findProfile(context, route.profileId)) select.append(new Option('（已删除的配置，请重选）', route.profileId));
            select.value = route.profileId;
            select.addEventListener('change', () => {
                const live = getContext();
                saveRoute(live, task.id, fixEntries(live, { ...getRoute(live, task.id), profileId: select.value }));
                // 换了连接，预设可能跟着换了：条目列表和条数要按新预设重画
                for (const item of advanced) item.render();
                renderSummary();
                onChange(task.id);
            });
            // 只有一个任务时不写任务名，「模型」两个字就够了
            label.append(el('span', '', tasks.length > 1 ? (SHORT_LABELS[task.id] ?? task.label) : ''), select);
            row.append(label);
            selects.push(select);
        }
    }

    // 预设条目和回复长度平时不用动，收起来；出了「不按格式」「被截断」这类问题时报错会叫人点开这里
    const sideTasks = tasks.filter(task => task.kind === 'side');
    const more = el('details', 'novel-workflow-route-more');
    const moreSummary = el('summary');
    more.append(moreSummary);
    const advanced = sideTasks.map(task => buildAdvanced(getContext, task.id, {
        showName: sideTasks.length > 1,
        onSaved: () => {
            renderSummary();
            onChange(task.id);
        },
    }));
    for (const item of advanced) more.append(item.box);
    const streaming = buildStreamSelect(getContext);
    if (sideTasks.length) {
        const box = el('div', 'novel-workflow-route-advanced');
        const streamRow = el('div', 'novel-workflow-route-row');
        streamRow.append(streaming.label);
        box.append(streamRow, el('span', 'novel-workflow-hint', STREAM_HINT));
        more.append(box);
        root.append(more);
        streaming.select.addEventListener('change', renderSummary);
    }

    function renderSummary() {
        const live = getContext();
        const parts = sideTasks.map(task => {
            const route = getRoute(live, task.id);
            const text = `${describeSending(live, route)}，最长 ${route.maxTokens}`;
            return sideTasks.length > 1 ? `${SHORT_LABELS[task.id] ?? task.label}：${text}` : text;
        });
        moreSummary.textContent = `预设条目与回复长度（${parts.join('；')}${backgroundStream(live) ? '' : '；非流式'}）`;
    }
    renderSummary();

    return {
        root,
        refresh() {
            const disabled = busy();
            for (const select of selects) select.disabled = disabled;
            for (const item of advanced) item.setDisabled(disabled);
            streaming.select.disabled = disabled;
        },
    };
}
