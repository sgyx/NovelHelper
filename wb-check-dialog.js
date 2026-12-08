// 「用现成世界书开书」的体检弹窗：选原书 → 看分类和建议（可改）→ 关键词检查、负担估算 → 整理写作要求 → 下一步轻量开书。
// 为什么这样分、规则怎么定见 wb-check.js。这里只管界面；整本副本在点「下一步」时才生成，原书始终不动。
//
// 界面刻意收着：两百多条不全摊开，默认只看汇总，各类条目折叠起来，要改哪条再展开。
import { loadWorldInfo, worldInfoSettings } from './st-api.js';
import { bookNames } from './snapshot.js';
import { SNAPSHOT_PREFIX } from './history.js';
import { findProfile, runTask } from './llm.js';
import { getRoute } from './settings.js';
import { buildRoutePicker } from './route-picker.js';
import { readJson } from './draft.js';
import { PACES } from './book-rules.js';
import {
    ACTIONS, CATEGORIES, CATEGORY_ORDER, STYLE_MIGRATE_INSTRUCTIONS, buildCopy, canTrigger, defaultPlan, estimateLoad, fromBookForSave, keywordIssues, summarize,
    worldBudget,
} from './wb-check.js';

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
 * 返回 null（关掉了）或者 { data, prefill }：data 是整理好的整本副本，prefill 带给轻量开书。
 */
export async function showWorldbookCheckDialog({ getContext }) {
    const context = getContext();
    const names = (await bookNames(context)).filter(name => !name.startsWith(SNAPSHOT_PREFIX)).sort((a, b) => a.localeCompare(b, 'zh'));
    if (!names.length) throw new Error('酒馆里还没有世界书。先在酒馆的世界书界面导入一本，再来这里。');

    const root = el('div', 'novel-workflow-book-rules novel-workflow-wbcheck');
    root.append(el('h3', '', '用现成世界书开书'));
    root.append(el('p', 'novel-workflow-hint', '拿别人写好的世界书来写小说。这类书多半是给角色扮演写的：设定很扎实，但夹着变量、状态栏、输出格式这些扮演用的条目。'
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
    actions.append(next, plot, status);
    root.append(el('p', 'novel-workflow-hint', '轻量开书：填好想看的马上开写，写几章排几章。剧情模式：先在这个对话里和 AI 聊故事（原书设定会自动附上），聊定了点「新建小说世界书」，只补总纲、本书设置、故事线和新人物，再一卷一卷写。'));
    root.append(actions);

    let source = null;
    let entries = [];
    let plan = {};
    let removedKeys = {};
    let busy = false;
    let result = null;
    let styleArea = null;
    let pace = '';
    const refreshers = [];

    const { Popup, POPUP_TYPE, POPUP_RESULT } = context;
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing: () => !busy,
    });

    function refreshAll() {
        for (const refresh of refreshers) refresh();
        next.disabled = plot.disabled = busy || !source || !heroInput.value.trim();
        status.textContent = source && !heroInput.value.trim() ? '先填主角的名字。' : '';
    }

    sourceSelect.addEventListener('change', async () => {
        const name = sourceSelect.value;
        body.replaceChildren();
        refreshers.length = 0;
        source = null;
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
            renderBody();
        } catch (error) {
            source = null;
            body.replaceChildren(el('p', 'novel-workflow-hint', error.message || '读取失败。'));
        }
        refreshAll();
    });
    heroInput.addEventListener('input', refreshAll);
    heroPick.addEventListener('change', () => {
        if (heroPick.value) heroInput.value = heroPick.value;
        refreshAll();
    });

    function renderBody() {
        const { groups, flagged } = summarize(entries);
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
                + `迁入本书设置 ${tally.migrate} 条，不复制 ${tally.drop} 条。各类展开可以逐条改。`;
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
        for (const action of actionsFor(category, entry)) select.append(new Option(ACTIONS[action], action));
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
            const issues = keywordIssues(entries, plan);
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
            const load = estimateLoad(entries, plan, { sample: sample.value, removedKeys });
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
        box.append(el('p', 'novel-workflow-hint', '原书里讲文风、基调、对话写法的条目（选了「迁入本书设置」的）整理成下面这段，写进本书设置的正文要求，每章写正文都带上。'
            + '可以让 AI 整理（去掉扮演专用的部分），也可以自己写；留空就不写。'));
        const picker = buildRoutePicker(getContext, ['buildBook'], { busy: () => busy });
        styleArea = el('textarea', 'text_pole');
        styleArea.rows = 5;
        const row = el('div', 'novel-workflow-actions');
        const run = button('让 AI 整理');
        const runStatus = el('span', 'novel-workflow-hint');
        runStatus.setAttribute('role', 'status');
        row.append(run, runStatus);
        box.append(picker.root, row, styleArea);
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
            const { profileId } = getRoute(live, 'buildBook');
            runStatus.textContent = `正在用${profileId ? `「${findProfile(live, profileId)?.name ?? '已删除的配置'}」` : '当前连接'}整理…`;
            try {
                const response = await runTask(live, 'buildBook', {
                    system: STYLE_MIGRATE_INSTRUCTIONS,
                    user: JSON.stringify({ 条目: chosen.map(item => ({ 条目名: item.entry.comment, 正文: item.entry.content })) }),
                    json: true,
                    format: '只输出一个 JSON 对象：{"write":"","pace":""}，不要任何其他文字。',
                });
                const data = readJson(response);
                styleArea.value = String(data.write ?? '').trim();
                pace = PACES.includes(String(data.pace ?? '').trim()) ? String(data.pace).trim() : '';
                runStatus.textContent = styleArea.value ? `已整理，可以直接改${pace ? `；节奏建议「${pace}」，会一起写进本书设置` : ''}。` : '没有整理出内容，可以自己写。';
            } catch (error) {
                runStatus.textContent = error.message || '整理失败，可以重试或自己写。';
            } finally {
                busy = false;
                refreshAll();
            }
        });
    }

    plot.addEventListener('click', async () => {
        if (!source || !heroInput.value.trim() || busy) return;
        result = {
            mode: 'plot',
            state: fromBookForSave({
                source: source.name, protagonist: heroInput.value.trim(), plan: { ...plan },
                removedKeys: Object.fromEntries(Object.entries(removedKeys).map(([uid, set]) => [uid, new Set(set)])),
                style: styleArea?.value.trim() ?? '', pace,
            }),
        };
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });

    next.addEventListener('click', async () => {
        if (!source || !heroInput.value.trim() || busy) return;
        const hero = heroInput.value.trim();
        const fromBook = heroPick.value === hero;
        const keys = Object.fromEntries(Object.entries(removedKeys).map(([uid, set]) => [uid, new Set(set)]));
        result = {
            mode: 'light',
            data: buildCopy(source.data, plan, { protagonist: hero, removedKeys: keys, sourceName: source.name }),
            prefill: {
                source: source.name,
                // 书名不预填原书名：新书和原书同名建不出来，留给作者起
                name: '',
                persona: fromBook ? `${hero}：主角。设定见原书同名条目，这里补充这本书里的身份和处境。\n` : `${hero}：主角。\n`,
                style: styleArea?.value.trim() ?? '',
                pace,
            },
        };
        await popup.complete(POPUP_RESULT.AFFIRMATIVE);
    });

    refreshAll();
    await popup.show();
    return result;
}
