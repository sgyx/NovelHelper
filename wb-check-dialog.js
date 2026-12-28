// 「用现成世界书开书」的体检弹窗：选原书 → 看分类和建议（可改）→ 关键词检查、负担估算 → 整理写作要求 → 下一步轻量开书。
// 为什么这样分、规则怎么定见 wb-check.js。这里只管界面；整本副本在点「下一步」时才生成，原书始终不动。
//
// 界面刻意收着：两百多条不全摊开，默认只看汇总，各类条目折叠起来，要改哪条再展开。
import { loadWorldInfo, worldInfoSettings } from './st-api.js';
import { shownBookNames } from './snapshot.js';
import { SNAPSHOT_PREFIX } from './history.js';
import { findProfile, runTask } from './llm.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { rawOutputBox } from './raw-output.js';
import { createKeeper, savedTime } from './dialog-results.js';
import { readJson } from './draft.js';
import { PACES } from './book-rules.js';
import {
    ACTIONS, CATEGORIES, CATEGORY_ORDER, SOURCE_TITLE, STYLE_MIGRATE_INSTRUCTIONS, buildCopy, canTrigger, compareSource, defaultPlan, estimateLoad, fromBookForSave,
    classifyEntry, isPluginEntry, keywordIssues, readSource, summarize, worldBudget,
} from './wb-check.js';
import { diffSentences } from './lore.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(text) {
    const node = el('button', 'menu_button', text);
    node.type = 'button';
    return node;
}

const chars = value => [...String(value ?? '')].length;
const count = value => value.toLocaleString('zh-CN');

/** 体检已经绑定的书时，「不复制」就是删掉这一条 */
function actionLabel(action, inPlace) {
    return inPlace && action === 'drop' ? '删掉' : ACTIONS[action];
}

/** 每一类能选的处理方式（第一个是默认） */
function actionsFor(category, entry) {
    const base = {
        setting: ['keep', 'disable', 'drop'],
        engine: ['disable', 'keep', 'drop'],
        style: ['migrate', 'keep', 'disable', 'drop'],
        divider: ['drop', 'keep'],
        off: ['keep', 'drop'],
    }[category];
    return category === 'setting' && canTrigger(entry) ? ['keep', 'trigger', 'disable', 'drop'] : base;
}

/**
 * 开书时：返回 null（关掉了）、{ mode: 'light', data, prefill }（data 是整理好的整本副本）或 { mode: 'plot', state }。
 * target（已经绑定的书 { name, data }）：体检这本书本身，返回 { mode: 'apply', plan, removedKeys, protagonist, style, pace, protect }
 * 或 { mode: 'source' }（要对比原书新版本）。插件自己管的条目不参与。
 */
export async function showWorldbookCheckDialog({ getContext, target = null, previous = null }) {
    // previous：剧情模式的讨论对话里重新体检时，上次的体检结果（readFromBook），按它预填
    const context = getContext();
    const inPlace = Boolean(target);
    const names = inPlace ? [] : (await shownBookNames(context)).filter(name => !name.startsWith(SNAPSHOT_PREFIX)).sort((a, b) => a.localeCompare(b, 'zh'));
    if (!inPlace && !names.length) throw new Error('酒馆里还没有世界书。先在酒馆的世界书界面导入一本，再来这里。');

    const root = el('div', 'novel-workflow-book-rules novel-workflow-wbcheck');
    root.append(el('h3', '', inPlace ? `世界书体检 · ${target.name}` : '用现成世界书开书'));
    root.append(el('p', 'novel-workflow-hint', inPlace
        ? '按写小说的需要把这本书检查一遍：扮演用的条目、会误触发的关键词、每章要带多少。插件自己管的条目（剧情状态、总纲、本书设置……）不在这里。'
            + '改动直接写进这本书，写之前会先存一份快照（「〔快照〕书名·体检前……」），不满意可以在酒馆的世界书界面里对照着改回去。'
        : '拿别人写好的世界书来写小说。这类书多半是给角色扮演写的：设定很扎实，但夹着变量、状态栏、输出格式这些扮演用的条目。'
            + '这里先逐条分好类、给出建议，你确认后复制成一本新书来写，原书一个字都不动。'));

    const pickRow = el('div', 'novel-workflow-book-rules-row');
    const sourceBox = el('label', 'novel-workflow-book-rules-choice');
    const sourceSelect = el('select', 'text_pole');
    sourceSelect.append(new Option('选一本世界书…', ''));
    for (const name of names) sourceSelect.append(new Option(name, name));
    sourceBox.append(el('b', '', '原书'), sourceSelect);
    const heroBox = el('label', 'novel-workflow-book-rules-choice');
    const heroInput = el('input', 'text_pole');
    heroInput.placeholder = '主角的名字';
    heroBox.append(el('b', '', '主角'), heroInput);
    const heroPick = el('select', 'text_pole');
    heroPick.title = '从原书人物里选一个当主角';
    heroPick.hidden = true;
    pickRow.append(sourceBox, heroBox, heroPick);
    root.append(pickRow);
    const heroHint = el('p', 'novel-workflow-hint', '原书里的 {{user}}（扮演时指玩家）会换成这个名字。可以是新角色，也可以从下拉里选一个原书人物。');
    root.append(heroHint);
    if (inPlace) {
        sourceBox.hidden = true;
        heroInput.placeholder = '不填就不替换';
        heroBox.querySelector('b').textContent = '{{user}} 换成';
        heroHint.textContent = '书里还有 {{user}}（扮演时指玩家）的话，填上主角的名字就会替换掉；不填就不动。';
    }

    const body = el('div');
    root.append(body);
    const actions = el('div', 'novel-workflow-actions');
    const next = button('下一步：轻量开书');
    next.disabled = true;
    next.title = '马上开写：填想看的，写几章排几章，不要总纲和分卷';
    const plot = button('下一步：剧情模式');
    plot.disabled = true;
    plot.title = '先在这个对话里聊这本书讲什么故事（设定会自动附上），聊定了再建书、分卷来写';
    const status = el('span', 'novel-workflow-hint');
    status.setAttribute('role', 'status');
    const apply = button('应用到这本书');
    const protect = el('label', 'novel-workflow-history-row');
    const protectBox = el('input');
    protectBox.type = 'checkbox';
    protectBox.checked = true;
    protect.append(protectBox, el('span', '', '把插件的关键条目（剧情状态、总纲、前情提要、核心设定、人设）设成不受世界书预算限制，条目多了也不会被挤掉'));
    if (inPlace) {
        actions.append(apply, status);
        root.append(protect);
        // 用现成世界书开的书：原书作者出了新版本，可以对比合并（另一个弹窗）
        const sourceEntry = Object.values(target.data.entries).find(entry => String(entry?.comment ?? '').trim() === SOURCE_TITLE);
        if (sourceEntry) {
            const info = readSource(sourceEntry.content);
            const row = el('div', 'novel-workflow-actions');
            const compare = button('对比原书新版本');
            compare.addEventListener('click', async () => {
                if (busy) return;
                result = { mode: 'source' };
                await popup.complete(POPUP_RESULT.AFFIRMATIVE);
            });
            row.append(compare, el('span', 'novel-workflow-hint', `这本书是用《${info.name || '原书'}》开的。原书作者更新了的话，可以把新加的条目和改过的设定合并过来。`));
            root.append(row);
        }
    } else {
        actions.append(next, plot, status);
        root.append(el('p', 'novel-workflow-hint', '轻量开书：填好想看的马上开写，写几章排几章。剧情模式：先在这个对话里和 AI 聊故事（原书设定会自动附上），聊定了点「新建小说世界书」，只补总纲、本书设置、故事线和新人物，再一卷一卷写。'));
    }
    root.append(actions);

    let source = null;
    let entries = [];
    let plan = {};
    let removedKeys = {};
    let busy = false;
    let result = null;
    let styleArea = null;
    // AI 整理过写作要求、还没用掉：两个框里的内容存进对话，关掉弹窗再打开不用重新请求
    let styleKept = false;
    let styleStatus = null;
    const keeper = createKeeper({
        getContext, kind: 'wbStyle', busy: () => busy,
        collect: () => styleKept && source && styleArea ? { source: source.name, write: styleArea.value, voice: voiceArea?.value ?? '', pace } : null,
    });
    function restoreStyle() {
        const saved = keeper.read();
        if (!saved || !styleArea || saved.source !== source?.name) return;
        styleArea.value = String(saved.write ?? '');
        voiceArea.value = String(saved.voice ?? '');
        pace = PACES.includes(saved.pace) ? saved.pace : '';
        styleKept = true;
        styleStatus.textContent = `已恢复上次整理的结果（${savedTime(saved)}），没有重新请求，可以直接改。`;
    }
    // 口吻类要求（1.27.0）：进本书设置的【文风】，和正文要求分开
    let voiceArea = null;
    let pace = '';
    // 关键词在多少条正文里出现：换书才重算，改下拉框时不用重扫全书（见 keywordIssues）
    let share = new Map();
    const refreshers = [];
    if (previous) {
        // 已经在聊剧情了，这里只是调整体检结果，不能再走轻量开书
        next.hidden = true;
        plot.textContent = '保存体检结果';
    }

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !busy,
    });

    function refreshAll() {
        for (const refresh of refreshers) refresh();
        refreshButtons();
    }
    // 主角名每打一个字都会触发：只更新按钮，不重算关键词和负担（大书算一遍要好一会儿）
    function refreshButtons() {
        next.disabled = plot.disabled = busy || !source || !heroInput.value.trim();
        apply.disabled = busy || !source;
        status.dataset.tone = '';
        if (!inPlace) status.textContent = source && !heroInput.value.trim() ? '先填主角的名字。' : '';
    }

    /** 勾了要删、而且现在还在关键词检查名单里的（条目后来改成停用了，就不算） */
    function activeRemovals() {
        const result = {};
        for (const issue of keywordIssues(entries, plan, share)) {
            if (!removedKeys[issue.uid]?.has(issue.key)) continue;
            (result[issue.uid] ??= new Set()).add(issue.key);
        }
        return result;
    }

    /** 选了「迁入本书设置」、写作要求却是空的：条目会被停用，本书设置里什么都没有，等于白白丢掉，先拦住 */
    function migrateBlocked() {
        const count = entries.filter(entry => plan[entry.uid] === 'migrate').length;
        if (!count || styleArea?.value.trim()) return false;
        status.textContent = `有 ${count} 条选了「迁入本书设置」，但下面的写作要求还是空的。先「让 AI 整理」或者自己写几句；不想要就把那几条改成停用或保留。`;
        status.dataset.tone = 'warn';
        return true;
    }

    sourceSelect.addEventListener('change', async () => {
        const name = sourceSelect.value;
        body.replaceChildren();
        refreshers.length = 0;
        // 换一本书之前，上一本手改过的先存下（要在清掉 source 之前）
        void keeper.save();
        source = null;
        // 上一本书的写作要求、节奏、关键词统计都不能带到这一本
        styleKept = false;
        styleArea = null;
        voiceArea = null;
        pace = '';
        share = new Map();
        refreshAll();
        if (!name) return;
        status.textContent = '正在读取…';
        try {
            const data = await loadWorldInfo(name);
            if (sourceSelect.value !== name) return;
            source = { name, data };
            entries = Object.values(data?.entries ?? {}).filter(Boolean).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.uid - b.uid);
            if (!entries.length) throw new Error('这本世界书是空的。');
            plan = defaultPlan(entries);
            removedKeys = {};
            if (previous?.source === name) restorePrevious();
            renderBody();
            if (previous?.source === name && styleArea && previous.style) styleArea.value = previous.style;
            if (previous?.source === name && voiceArea && previous.voice) voiceArea.value = previous.voice;
            restoreStyle();
        } catch (error) {
            source = null;
            body.replaceChildren(el('p', 'novel-workflow-hint', error.message || '读取失败。'));
        }
        refreshAll();
    });
    heroInput.addEventListener('input', refreshButtons);

    /** 按上次的体检结果预填：编号和条目名都对得上的才沿用（原书可能重新导入过） */
    function restorePrevious() {
        for (const entry of entries) {
            const title = String(entry.comment ?? '').trim();
            const same = !previous.titles || previous.titles[entry.uid] === undefined || previous.titles[entry.uid] === title;
            if (!same) continue;
            if (previous.plan[entry.uid] && actionsFor(classifyEntry(entry).category, entry).includes(previous.plan[entry.uid])) plan[entry.uid] = previous.plan[entry.uid];
            if (previous.removedKeys[entry.uid]?.size) removedKeys[entry.uid] = new Set(previous.removedKeys[entry.uid]);
        }
        // 上次取消勾选的关键词，这次也别自动勾回去（关键词名单默认全勾，见 renderKeywords）
        for (const issue of keywordIssues(entries, plan, share)) {
            if (previous.removedKeys[issue.uid]?.has(issue.key)) continue;
            const set = removedKeys[issue.uid] ??= new Set();
            (set.kept ??= new Set()).add(issue.key);
        }
        heroInput.value = previous.protagonist;
        pace = previous.pace;
    }
    heroPick.addEventListener('change', () => {
        if (heroPick.value) heroInput.value = heroPick.value;
        refreshAll();
    });

    function renderBody() {
        const { groups, flagged } = summarize(entries);
        if (inPlace) {
            // 书里没有 {{user}} 就不用问主角
            pickRow.hidden = heroHint.hidden = !flagged.user.length;
        }
        // 原书人物：保留的设定里，关键词里有条目名、正文像人物小传（写了性别、年龄、性格、外貌）的
        heroPick.replaceChildren(new Option('从原书人物里选…', ''));
        for (const item of groups.setting) {
            const title = String(item.entry.comment ?? '').trim();
            const looksLikePerson = /(性别|年龄|\d+\s*岁|性格|外貌|相貌)/.test(String(item.entry.content ?? ''));
            if (title && looksLikePerson && !item.entry.constant && (item.entry.key ?? []).includes(title)) heroPick.append(new Option(title, title));
        }
        heroPick.hidden = heroPick.options.length <= 1;

        const summary = el('p', 'novel-workflow-hint');
        body.append(summary);
        refreshers.push(() => {
            const tally = { keep: 0, trigger: 0, disable: 0, migrate: 0, drop: 0 };
            for (const entry of entries) tally[plan[entry.uid]]++;
            summary.textContent = `共 ${entries.length} 条。按现在的处理：保留 ${tally.keep + tally.trigger} 条`
                + `${tally.trigger ? `（其中 ${tally.trigger} 条改成按关键词触发）` : ''}，停用 ${tally.disable} 条，`
                + `迁入本书设置 ${tally.migrate} 条，${inPlace ? '删掉' : '不复制'} ${tally.drop} 条。各类展开可以逐条改。`;
        });

        for (const key of CATEGORY_ORDER) {
            const items = groups[key];
            if (!items.length) continue;
            const details = el('details', 'novel-workflow-section');
            details.append(el('summary', '', `${CATEGORIES[key].label}（${items.length} 条）`));
            details.append(el('p', 'novel-workflow-hint', CATEGORIES[key].note));
            const list = el('div', 'novel-workflow-wbcheck-list');
            // 两百多行的下拉框等展开时再建，打开弹窗不卡
            details.addEventListener('toggle', () => {
                if (!details.open || list.childElementCount) return;
                for (const item of items) list.append(entryRow(item, key));
            });
            details.append(list);
            body.append(details);
        }

        const reminders = [];
        if (flagged.user.length) reminders.push(`${flagged.user.length} 条里有 {{user}}，会换成主角的名字。这些条目写的多是人物和「玩家」的关系，复制后可以在世界书里看一眼：${flagged.user.slice(0, 8).join('、')}${flagged.user.length > 8 ? ' 等' : ''}。`);
        if (flagged.char.length) reminders.push(`${flagged.char.length} 条里有 {{char}}（扮演时指角色卡本身），写小说时会被换成当前角色卡的名字，建议复制后手动改掉：${flagged.char.slice(0, 8).join('、')}。`);
        if (flagged.macro.length) reminders.push(`${flagged.macro.length} 条里有别的 {{…}} 写法（随机、变量等），写小说时可能出怪字：${flagged.macro.slice(0, 8).join('、')}。`);
        if (flagged.secret.length) reminders.push(`${flagged.secret.length} 条里写了隐藏的真相（隐情、真实身份这类），人物一出场整条就会发给模型，可能被提前写出来。写的时候留意，必要时把那段挪进以后的计划里：${flagged.secret.slice(0, 8).join('、')}${flagged.secret.length > 8 ? ' 等' : ''}。`);
        if (reminders.length) {
            const box = el('details', 'novel-workflow-section');
            box.append(el('summary', '', `要留意的（${reminders.length} 项）`));
            for (const line of reminders) box.append(el('p', 'novel-workflow-hint', line));
            body.append(box);
        }

        renderKeywords();
        renderLoad();
        if (groups.style.length) renderStyle(groups.style);
    }

    function entryRow(item, category) {
        const { entry, reasons, flags } = item;
        const row = el('div', 'novel-workflow-wbcheck-row');
        const select = el('select', 'text_pole');
        for (const action of actionsFor(category, entry)) select.append(new Option(actionLabel(action, inPlace), action));
        select.value = plan[entry.uid];
        select.addEventListener('change', () => {
            plan[entry.uid] = select.value;
            refreshAll();
        });
        const name = el('span', 'novel-workflow-wbcheck-name', String(entry.comment ?? '').trim() || `#${entry.uid}`);
        // 「常驻偏长」只对要保留的设定有意义：引擎类本来就要停用
        const long = flags.longConstant && category === 'setting';
        const notes = [`${count(chars(entry.content))} 字`, entry.constant ? '常驻' : '', long ? '常驻偏长，每章都带，可以考虑停用' : '', ...reasons].filter(Boolean);
        const meta = el('span', 'novel-workflow-hint', notes.join(' · '));
        if (long) meta.dataset.tone = 'warn';
        row.append(select, name, meta);
        return row;
    }

    function renderKeywords() {
        const box = el('div', 'novel-workflow-section');
        body.append(box);
        refreshers.push(() => {
            box.replaceChildren();
            const issues = keywordIssues(entries, plan, share);
            box.append(el('h4', '', '关键词'));
            if (!issues.length) {
                box.append(el('p', 'novel-workflow-hint', '没发现明显会误触发的关键词。'));
                return;
            }
            box.append(el('p', 'novel-workflow-hint', '小说一章几千字，比扮演时的一句话长得多。单字和书里到处都在用的词几乎每章都会命中，把整条条目带进去。'
                + '勾上的会从关键词里删掉（一个都不剩时改用条目名）。'));
            for (const issue of issues) {
                const label = el('label', 'novel-workflow-history-row');
                const check = el('input');
                check.type = 'checkbox';
                const set = removedKeys[issue.uid] ??= new Set();
                // 默认勾上；作者取消过的记在 kept 里，刷新时不再自动勾回去
                check.checked = !set.kept?.has(issue.key);
                if (check.checked) set.add(issue.key);
                check.addEventListener('change', () => {
                    set.kept ??= new Set();
                    if (check.checked) {
                        set.add(issue.key);
                        set.kept.delete(issue.key);
                    } else {
                        set.delete(issue.key);
                        set.kept.add(issue.key);
                    }
                    renderLoadText();
                });
                const why = issue.kind === 'single' ? '单字' : `在 ${issue.count} 条条目里都出现`;
                label.append(check, el('span', '', `「${issue.key}」——${issue.title}（${why}）`));
                box.append(label);
            }
        });
    }

    let renderLoadText = () => {};
    function renderLoad() {
        const box = el('div', 'novel-workflow-section');
        box.append(el('h4', '', '每章大概要带多少'));
        const line = el('p', 'novel-workflow-hint');
        const details = el('details');
        details.append(el('summary', '', '贴一段正文试算'));
        const sample = el('textarea', 'text_pole');
        sample.rows = 4;
        sample.placeholder = '贴一段像这本书的正文（比如原作的一章，或者你想写的开头），按关键词算会带上哪些条目。';
        const sampleResult = el('p', 'novel-workflow-hint');
        details.append(sample, sampleResult);
        box.append(line, details);
        body.append(box);
        renderLoadText = () => {
            const load = estimateLoad(entries, plan, { sample: sample.value, removedKeys: activeRemovals() });
            const budget = worldBudget(worldInfoSettings(), getContext().maxContext);
            const each = load.constant + load.typical;
            line.textContent = `常驻条目：原来 ${count(load.before)} 字，处理后 ${count(load.constant)} 字，每章都带。`
                + `按关键词触发的 ${load.triggeredCount} 条，一章提到 5 个人物地点时大约再多带 ${count(load.typical)} 字。`
                + (budget ? `你现在的世界书预算约 ${count(budget)} token（中文大约一字一 token，只是估算）${each > budget ? '，可能不够：超出时酒馆会按顺序挤掉一部分条目，而且不提示。可以把偏长的常驻条目停用，或者在酒馆的世界书设置里调高预算' : ''}。` : '');
            line.dataset.tone = budget && each > budget ? 'warn' : '';
            if (!load.sample) {
                sampleResult.textContent = '';
                return;
            }
            const top = load.sample.hits.slice(0, 12).map(hit => `${hit.title}（${count(hit.size)} 字，因为「${hit.key}」）`);
            sampleResult.textContent = load.sample.hits.length
                ? `会带上 ${load.sample.hits.length} 条，共 ${count(load.sample.total)} 字，加上常驻一共约 ${count(load.sample.total + load.constant)} 字：${top.join('、')}${load.sample.hits.length > 12 ? ' 等' : ''}。`
                : '这段正文不会触发任何条目。';
        };
        sample.addEventListener('input', () => renderLoadText());
        refreshers.push(() => renderLoadText());
    }

    function renderStyle(items) {
        const box = el('div', 'novel-workflow-section');
        box.append(el('h4', '', '写作要求'));
        box.append(el('p', 'novel-workflow-hint', '原书里讲文风、基调、对话写法的条目（选了「迁入本书设置」的）整理成下面两段，写进本书设置：每章都要守的规则进正文要求，这本书的口吻进文风，每章写正文都带上。'
            + '可以让 AI 整理（去掉扮演专用的部分），也可以自己写；留空就不写。轻量开书时两段合在一起当「文风要求」。'));
        const picker = buildRoutePicker(getContext, ['buildBook'], { busy: () => busy });
        styleArea = el('textarea', 'text_pole');
        styleArea.rows = 5;
        styleArea.placeholder = '正文要求：视角和人称、要避免的写法、对白格式……';
        voiceArea = el('textarea', 'text_pole');
        voiceArea.rows = 4;
        voiceArea.placeholder = '文风：腔调、叙述离主角多近、幽默、句子和节奏……';
        const row = el('div', 'novel-workflow-actions');
        const run = button('让 AI 整理');
        const runStatus = el('span', 'novel-workflow-hint');
        runStatus.setAttribute('role', 'status');
        styleStatus = runStatus;
        row.append(run, runStatus);
        box.append(picker.root, row, el('b', '', '正文要求'), styleArea, el('b', '', '文风'), voiceArea);
        const raw = rawOutputBox().place(runStatus);
        body.append(box);
        refreshers.push(() => {
            picker.refresh();
            run.disabled = busy || !items.some(item => plan[item.entry.uid] === 'migrate');
        });
        run.addEventListener('click', async () => {
            const chosen = items.filter(item => plan[item.entry.uid] === 'migrate');
            if (!chosen.length || busy) return;
            busy = true;
            refreshAll();
            const live = getContext();
            const started = source?.name;
            const area = styleArea;
            const { profileId } = getRoute(live, 'buildBook');
            runStatus.textContent = `正在用${profileId ? `「${findProfile(live, profileId)?.name ?? '已删除的配置'}」` : '当前连接'}整理…`;
            raw.clear();
            try {
                const response = await runTask(live, 'buildBook', {
                    // 单独的提示词编号：作者给「生成条目」加的附加要求不该带到这一步
                    promptId: 'wbStyle',
                    system: STYLE_MIGRATE_INSTRUCTIONS,
                    user: JSON.stringify({ 条目: chosen.map(item => ({ 条目名: item.entry.comment, 正文: item.entry.content })) }),
                    json: true,
                    format: '只输出一个 JSON 对象：{"write":"","voice":"","pace":""}，不要任何其他文字。',
                    onRaw: raw.capture(),
                });
                const data = readJson(response);
                // 整理期间换了书：结果是上一本的，丢掉
                if (source?.name !== started || styleArea !== area) return;
                styleArea.value = String(data.write ?? '').trim();
                voiceArea.value = String(data.voice ?? '').trim();
                pace = PACES.includes(String(data.pace ?? '').trim()) ? String(data.pace).trim() : '';
                runStatus.textContent = styleArea.value || voiceArea.value ? `已整理，可以直接改${pace ? `；节奏建议「${pace}」，会一起写进本书设置` : ''}。` : '没有整理出内容，可以自己写。';
                styleKept = Boolean(styleArea.value || voiceArea.value);
                await keeper.save();
            } catch (error) {
                runStatus.textContent = raw.hint(error.message || '整理失败，可以重试或自己写。');
            } finally {
                busy = false;
                refreshAll();
            }
        });
    }

    apply.addEventListener('click', async () => {
        if (!source || busy || migrateBlocked()) return;
        result = {
            mode: 'apply',
            plan: { ...plan },
            removedKeys: activeRemovals(),
            protagonist: heroInput.value.trim(),
            style: styleArea?.value.trim() ?? '',
            voice: voiceArea?.value.trim() ?? '',
            pace,
            protect: protectBox.checked,
            // 真正写进书里之后才清：写回失败的话重新打开还在
            done: () => keeper.clear(),
        };
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });

    plot.addEventListener('click', async () => {
        if (!source || !heroInput.value.trim() || busy || migrateBlocked()) return;
        result = {
            mode: 'plot',
            done: () => keeper.drop(),
            state: fromBookForSave({
                source: source.name, protagonist: heroInput.value.trim(), plan: { ...plan },
                removedKeys: activeRemovals(),
                style: styleArea?.value.trim() ?? '', voice: voiceArea?.value.trim() ?? '', pace,
                titles: Object.fromEntries(entries.map(entry => [entry.uid, String(entry.comment ?? '').trim()])),
            }),
        };
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });

    next.addEventListener('click', async () => {
        if (!source || !heroInput.value.trim() || busy || migrateBlocked()) return;
        const hero = heroInput.value.trim();
        const fromBook = heroPick.value === hero;
        const keys = activeRemovals();
        result = {
            mode: 'light',
            data: buildCopy(source.data, plan, { protagonist: hero, removedKeys: keys, sourceName: source.name }),
            prefill: {
                source: source.name,
                // 书名不预填原书名：新书和原书同名建不出来，留给作者起
                name: '',
                persona: fromBook ? `${hero}：主角。设定见原书同名条目，这里补充这本书里的身份和处境。\n` : `${hero}：主角。\n`,
                // 轻量开书只有一栏「文风要求」（写进正文要求）：两段合在一起
                style: [styleArea?.value.trim(), voiceArea?.value.trim()].filter(Boolean).join('\n'),
                pace,
            },
        };
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });

    if (inPlace) {
        source = { name: target.name, data: target.data };
        entries = Object.values(target.data.entries ?? {}).filter(entry => entry && !isPluginEntry(entry))
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.uid - b.uid);
        plan = defaultPlan(entries);
        renderBody();
        restoreStyle();
    }
    if (previous && names.includes(previous.source)) {
        sourceSelect.value = previous.source;
        sourceSelect.dispatchEvent(new Event('change'));
    } else if (previous) {
        status.textContent = `上次用的《${previous.source}》找不到了，可能改了名或删了。重新选一本，保存后这个对话就改用新选的书。`;
    }
    refreshAll();
    await popup.show();
    void keeper.close();
    return result;
}

/**
 * 原书出了新版本：选新版（默认是导入时的那本），对比后勾要合并的。
 * 返回 null 或 { sourceName, source, added, changed }（勾上的），写回由调用方做（先存快照）。
 */
export async function showSourceUpdateDialog({ getContext, target }) {
    const context = getContext();
    const sourceEntry = Object.values(target.data.entries).find(entry => String(entry?.comment ?? '').trim() === SOURCE_TITLE);
    const info = readSource(sourceEntry?.content);
    const names = (await shownBookNames(context)).filter(name => !name.startsWith(SNAPSHOT_PREFIX) && name !== target.name).sort((a, b) => a.localeCompare(b, 'zh'));

    const root = el('div', 'novel-workflow-book-rules novel-workflow-wbcheck');
    root.append(el('h3', '', '对比原书新版本'));
    root.append(el('p', 'novel-workflow-hint', `这本书是 ${info.at ? info.at.slice(0, 10) : ''} 用《${info.name || '原书'}》开的。先在酒馆里导入原书的新版本（可以用新名字，也可以覆盖旧的），在下面选它来对比。`
        + '按条目名配对：新版新加的条目可以复制过来（扮演用的照样默认停用）；两边都有但内容不同的，可以换成新版，近况段保留。'));
    const row = el('div', 'novel-workflow-book-rules-row');
    const pick = el('label', 'novel-workflow-book-rules-choice');
    const select = el('select', 'text_pole');
    // 原书找不到时不能默认拿下拉第一本来比：那可能是另一本小说，整本会被当成「新加」
    select.append(new Option('选新版原书…', ''));
    for (const name of names) select.append(new Option(name, name));
    select.value = names.includes(info.name) ? info.name : '';
    pick.append(el('b', '', '新版原书'), select);
    row.append(pick);
    root.append(row);
    const body = el('div');
    root.append(body);
    const actions = el('div', 'novel-workflow-actions');
    const merge = button('合并勾上的');
    merge.disabled = true;
    const status = el('span', 'novel-workflow-hint');
    actions.append(merge, status);
    root.append(actions);

    let picked = null;
    let result = null;
    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭' });

    const syncMerge = () => {
        const count = picked ? picked.added.filter(item => item.checked).length + picked.changed.filter(item => item.checked).length : 0;
        merge.disabled = !count;
        status.textContent = picked ? `勾了 ${count} 项。合并前会先存一份快照。` : '';
    };

    function checkRow(item, label, hint) {
        const head = el('label', 'novel-workflow-history-row');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = item.checked;
        box.addEventListener('change', () => {
            item.checked = box.checked;
            syncMerge();
        });
        head.append(box, el('span', '', label));
        const wrap = el('div', 'novel-workflow-change');
        wrap.append(head);
        if (hint) wrap.append(hint);
        return wrap;
    }

    async function load() {
        body.replaceChildren();
        picked = null;
        syncMerge();
        if (!select.value) {
            body.append(el('p', 'novel-workflow-hint', names.length ? `在上面选原书的新版本。${names.includes(info.name) ? '' : `导入时的《${info.name || '原书'}》找不到了，可能改了名。`}` : '酒馆里没有别的世界书可以对比。'));
            return;
        }
        const name = select.value;
        try {
            const source = await loadWorldInfo(name);
            // 读的时候又换了一本：以最后选的为准
            if (select.value !== name) return;
            // 书名是刚从名单里选的，空就是真的空；读失败的已经在上面抛错了，原来那句「或者读不到」只会让人去查不存在的问题
            if (!Object.keys(source?.entries ?? {}).length) throw new Error(`《${name}》里一条条目都没有，没法对比。确认选对了书，或者先把原书内容导入这本世界书。`);
            const diff = compareSource(target.data, source);
            picked = {
                name,
                source,
                // 新条目默认勾上（扮演用的除外）；改过的默认不勾：分不清是原书改了还是你在这本书里改过
                added: diff.added.map(item => ({ ...item, checked: item.category === 'setting' })),
                changed: diff.changed.map(item => ({ ...item, checked: false })),
            };
            if (!diff.added.length && !diff.changed.length) body.append(el('p', 'novel-workflow-hint', '和这本书比没有新加或改过的条目。'));
            if (picked.added.length) {
                const box = el('details', 'novel-workflow-section');
                box.open = true;
                box.append(el('summary', '', `新版新加的条目（${picked.added.length} 条）`));
                for (const item of picked.added) {
                    box.append(checkRow(item, `${item.title}（${CATEGORIES[item.category].label}${item.action === 'keep' ? '' : `，复制后${ACTIONS[item.action]}`}）`));
                }
                body.append(box);
            }
            if (picked.changed.length) {
                const box = el('details', 'novel-workflow-section');
                box.open = true;
                box.append(el('summary', '', `内容不同的条目（${picked.changed.length} 条）`));
                box.append(el('p', 'novel-workflow-hint', '可能是原书改了，也可能是你在这本书里改过（比如拆过秘密），看对比再决定。换成新版只换原书设定那一段，「近况」保留。'));
                for (const item of picked.changed) {
                    const details = el('details');
                    details.append(el('summary', '', '对比（删掉的是这本书现在的，加上的是新版）'));
                    const diff = el('pre', 'novel-workflow-diff');
                    for (const part of diffSentences(item.before, item.after)) {
                        diff.append(part.type === 'same' ? document.createTextNode(part.text) : el(part.type === 'added' ? 'ins' : 'del', '', part.text));
                    }
                    details.append(diff);
                    box.append(checkRow(item, `${item.title}${item.imported ? '' : '（不是从原书带来的，同名）'}`, details));
                }
                body.append(box);
            }
            if (diff.hiddenChanges) {
                body.append(el('p', 'novel-workflow-hint', `另有 ${diff.hiddenChanges} 条在这本书里是停用的（多半是体检时停掉的扮演规则），新版也改了，换不换都不起作用，没有列出来。`));
            }
            if (diff.removed.length) {
                body.append(el('p', 'novel-workflow-hint', `新版里已经没有的：${diff.removed.join('、')}。这本书里的不动，不需要的话自己停用。`));
            }
        } catch (error) {
            body.append(el('p', 'novel-workflow-hint', error.message || '读取失败。'));
        }
        syncMerge();
    }
    select.addEventListener('change', () => void load());
    merge.addEventListener('click', async () => {
        if (!picked) return;
        result = {
            sourceName: picked.name,
            source: picked.source,
            added: picked.added.filter(item => item.checked),
            changed: picked.changed.filter(item => item.checked),
        };
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });
    void load();
    await popup.show();
    return result;
}
