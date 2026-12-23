// 面板只管长相和文案，不引用酒馆模块：这样能脱离酒馆单独打开预览页调样式。
// 按钮按「准备 → 写作 → 收尾」的实际使用顺序分组，每个按钮带一句说明，
// 因为光看「收卷」「开下一卷」这类名字，猜不出点了会发生什么。

export const PANEL_ID = 'novel-writing-workflow';

export const GROUPS = [
    {
        // 没绑书的对话只显示这一组：第一次用的人只需要先回答「自己的故事，还是从别人的书开始」，
        // 具体哪种开法点开再选（entry-choices.js）
        title: '开始一本书',
        hint: '拿不准就点第一个',
        // 弹出菜单里也把说明写出来：总共就两个按钮放得下，而第一次用的人没法悬停看提示（手机上更没有悬停）
        wide: true,
        actions: [
            {
                id: 'startBook',
                scope: 'start',
                icon: 'fa-book-medical',
                label: '开新书',
                desc: '写自己的故事。只有个想法、大纲写好了、有现成的世界书，或者想马上开写，点开选一种',
            },
            {
                id: 'fromNovel',
                scope: 'start',
                icon: 'fa-book-open-reader',
                label: '从别人的小说开始',
                desc: '手上有一本小说（txt 或大纲）：接着往下写、改成另一个故事、只借它的世界观，或者只给原文加几段',
            },
        ],
    },
    {
        step: '1',
        title: '这本书',
        hint: '建书时会自动填好，随时能改',
        actions: [
            {
                id: 'bookRules',
                scope: 'book',
                icon: 'fa-sliders',
                label: '本书设置',
                desc: '这本书的看点、节奏，和每章都要守的要求。想细调文风、检查世界书条目，也在里面',
            },
            {
                // 只在文风对话里单独显示：在那里它是主要操作（参照小说、整合），不该再绕一层本书设置
                id: 'voice',
                scope: 'voice',
                icon: 'fa-feather',
                label: '文风',
                desc: '这个文风对话的操作：导入参照小说、把定好的文风整合进本书设置、再开一个文风对话',
            },
            {
                id: 'threads',
                scope: 'book',
                mode: 'plot',
                icon: 'fa-code-branch',
                label: '故事线',
                desc: '主线、感情线、配角线各走到了哪一步：开卷排纲自动带上，免得支线被忘掉；已经在写的书可以让 AI 整理一份',
            },
            {
                id: 'looks',
                scope: 'book',
                mode: 'light',
                icon: 'fa-wand-magic-sparkles',
                label: '看点',
                desc: '想看的清单和已经用过的花样：排每一批时带上，免得重复',
            },
            {
                id: 'upgrade',
                scope: 'book',
                mode: 'light',
                icon: 'fa-arrow-up-right-dots',
                label: '升级成剧情模式',
                desc: '写着写着想认真写下去：按已写的内容整理出总纲、人物条目和故事线，之后收卷、规划后续卷',
            },
        ],
    },
    {
        step: '2',
        title: '逐章写作',
        hint: '指令只插进输入框，确认后自己发送',
        actions: [
            {
                id: 'overview',
                icon: 'fa-binoculars',
                label: '总览',
                desc: '只读查看：本卷各章进度和本章摘要、剧情状态、人物条目；全书总纲、前情提要、各卷回顾和各卷逐章大纲',
            },
            {
                id: '开卷排纲',
                mode: 'plot',
                icon: 'fa-list-ol',
                label: '开卷排纲',
                desc: '分栏填好卷号和本卷主线，插入排纲指令（会调出全书总纲）后发送',
            },
            {
                id: 'arrangeBatch',
                mode: 'light',
                icon: 'fa-list-ol',
                label: '排一批',
                desc: '写上接下来想看什么，插入排下一批章节卡的指令（默认 4 章）后发送',
            },
            {
                id: 'outline',
                icon: 'fa-table-list',
                label: '本卷大纲',
                lightLabel: '章节卡',
                lightDesc: '把排好的这一批章节卡存进来，之后每次请求自动带上当前章卡；也可在这里改卡和进度',
                desc: '把 AI 排好的大纲存进本卷，之后每次请求自动带上当前章卡；也可在这里改大纲和进度',
            },
            {
                id: '写本章',
                icon: 'fa-feather-pointed',
                label: '写本章',
                desc: '按进度从本卷大纲取下一章的章节卡，插进输入框，确认后发送',
            },
            {
                id: 'markDone',
                mode: 'light',
                icon: 'fa-circle-check',
                label: '记为写完',
                desc: '写好了但「下一步」还停在「写第N章」（回复开头认不出章号）时用：把最近的回复记为这一章写完，可顺手在开头补上章号标题',
            },
            {
                id: 'autopilot',
                icon: 'fa-robot',
                label: '自动写本卷',
                desc: '从下一章起自动写正文、（可选）审稿并按意见改一轮、定稿，一章接一章写到指定章或本卷末；出错自动重试，连续 10 次停',
                lightDesc: '从下一章起自动写正文、（可选）审稿并按意见改一轮，写完这一批就停',
            },
            {
                id: '独立审稿',
                icon: 'fa-magnifying-glass',
                label: '独立审稿',
                desc: '单独请求审本章，不带聊天记录；意见显示在弹窗里，可一键插入输入框让写作模型修改',
            },
            {
                id: 'lookup',
                icon: 'fa-book-open-reader',
                label: '查原文',
                desc: '摘要里丢了细节时用：按问题把勾选章节（含已隐藏的）原文单独发给模型查证，查到的可插进输入框',
            },
        ],
    },
    {
        step: '3',
        title: '收尾',
        hint: '每章定稿后归档；一卷写完先收卷，再开下一卷',
        lightHint: '一批写完整理一次；对话太长就换一个',
        actions: [
            {
                id: 'archive',
                mode: 'plot',
                icon: 'fa-book-bookmark',
                label: '定稿归档',
                desc: '更新剧情状态、本章摘要和本章涉及的人物条目，逐条确认后写回；可回滚，并隐藏更早的章节',
            },
            {
                id: 'tidy',
                mode: 'light',
                icon: 'fa-broom',
                label: '整理并排下一批',
                desc: '一批写完后：更新剧情状态和用过的花样、隐藏旧章节，再排下一批；整理不了也可以跳过',
            },
            {
                id: 'closeVolume',
                mode: 'plot',
                icon: 'fa-box-archive',
                label: '收卷',
                desc: '一卷写完后：生成卷回顾、重写前情提要、修订总纲、整理退役条目，逐项确认后写回',
            },
            {
                id: 'nextSegment',
                mode: 'light',
                icon: 'fa-forward-step',
                label: '开新对话接着写',
                desc: '这个对话写得太长时：新开一个对话，带上剧情状态和最后一章的结尾接着写',
            },
            {
                id: 'nextVolume',
                mode: 'plot',
                icon: 'fa-forward-step',
                label: '开下一卷',
                desc: '新开对话并沿用同一本世界书，带上本卷结尾原文用于衔接；上一卷的对话原样保留',
            },
        ],
    },
    {
        step: '4',
        title: '规划与重写',
        hint: '大纲写完了想接着写，或者对写过的不满意',
        actions: [
            {
                id: 'planNext',
                mode: 'plot',
                icon: 'fa-map',
                label: '规划后续卷',
                desc: '原计划写完了还想接着写，或者下一卷在总纲里还只是粗纲要写全：在卷对话里点是新开一个规划讨论，在开书讨论对话里点是接着原来的讨论聊；定下后面几卷后整理进总纲（补新人物、恢复回归的退役条目），再开新卷。在别处写好了后续卷大纲的，在规划讨论里点「整理进总纲」选「导入」，原文写进总纲、不改写',
            },
            {
                id: 'redo',
                mode: 'plot',
                icon: 'fa-rotate-left',
                label: '回退 / 重写',
                desc: '对写过的不满意：这一卷从某一章起重来，或者把已经收卷的某一卷整卷重写。只改几句文字不用来这里，直接改那一章就行',
            },
        ],
    },
];

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * 面板的正文（状态、下一步、分组按钮、设置）。扩展面板和输入框上方的弹出菜单各用一份，长得一样、走同一套 handlers。
 * compact：弹出菜单里不显示每个按钮的说明（放进鼠标悬停提示），一屏放得下；标了 wide 的组例外；
 * onAction：点了任何按钮之后调用，弹出菜单用它把自己收起来。
 */
export function buildContent(handlers, { compact = false, onAction = null } = {}) {
    const after = () => onAction?.();
    const content = el('div', `novel-workflow-panel${compact ? ' novel-workflow-compact' : ''}`);

    // 总开关放在最上面：关掉后整个面板只剩这一行，在哪里关的就在哪里能打开
    const power = el('label', 'novel-workflow-power');
    const powerBox = el('input');
    powerBox.type = 'checkbox';
    powerBox.checked = true;
    const powerNote = el('span', 'novel-workflow-hint');
    power.append(powerBox, el('span', '', '启用写作助手'), powerNote);
    powerBox.addEventListener('change', () => handlers.enable?.(powerBox.checked));
    content.append(power);

    /** 总开关。藏起来靠 CSS 类，不逐个设 hidden：各组按钮的 hidden 归 setBookMode 管，两边都改会互相盖掉 */
    function setEnabled(on) {
        powerBox.checked = on;
        content.classList.toggle('novel-workflow-off', !on);
        powerNote.textContent = on ? '玩别的卡时可以关掉' : '已关闭：不往任何对话里加内容。书和写作进度都留着，打开就能接着写';
    }
    setEnabled(true);

    const status = el('dl', 'novel-workflow-status');
    // 换世界书是偶尔做一次的事，放在「世界书」这一行就地选，不占一个大按钮：
    // 开新书时插件会自动建好并绑上，第一次用的人用不到，单独摆个按钮反而像是必须先做的一步
    const bookValue = el('dd', 'novel-workflow-length');
    const bookText = el('span');
    const bookButton = el('button', 'menu_button novel-workflow-inline-button', '选择');
    bookButton.type = 'button';
    bookButton.title = '给当前对话选一本已有的作品世界书。开新书时会自动建好并选上，不用点这里';
    bookButton.addEventListener('click', () => {
        handlers.chooseBook?.();
        after();
    });
    bookValue.append(bookText, bookButton);
    const stateValue = el('dd');
    const volumeValue = el('dd');
    // 本章字数：模型数不清自己写了多少，写完就把差距摆出来，差太多时给一键压缩或扩写。
    const lengthValue = el('dd', 'novel-workflow-length');
    const lengthText = el('span');
    const lengthButton = el('button', 'menu_button novel-workflow-inline-button', '压缩到目标字数');
    lengthButton.type = 'button';
    lengthButton.hidden = true;
    let lengthAction = null;
    lengthButton.addEventListener('click', () => {
        lengthAction?.();
        after();
    });
    lengthValue.append(lengthText, lengthButton);
    // 写正文用哪个模型：正文在聊天里生成，用的是酒馆的连接，后台任务的模型在各自弹窗里选。
    // 摆在状态里是为了第一次用的人一眼看到「现在是哪个模型在写」「到底连上没有」，并且就地能换
    const modelValue = el('dd', 'novel-workflow-length');
    const modelText = el('span');
    const modelButton = el('button', 'menu_button novel-workflow-inline-button', '换');
    modelButton.type = 'button';
    modelButton.title = '选写正文用的模型（连接配置）；整理、审稿这些步骤的模型在各自弹窗的「模型」一行里选';
    modelButton.addEventListener('click', () => {
        handlers.mainModel?.();
        after();
    });
    modelValue.append(modelText, modelButton);
    // 全局开着别的小说世界书、快照时才出现：酒馆会把它们和本书一起发出去，事实会串
    const warningTerm = el('dt', '', '注意');
    const warningValue = el('dd');
    warningValue.dataset.tone = 'warn';
    warningTerm.hidden = warningValue.hidden = true;
    // 还没有内容（「—」）的行，在没绑书的对话里整行收起来：第一次打开面板时一排「—」只会让人觉得哪里没弄好
    const progressRows = [['剧情状态', stateValue], ['本卷进度', volumeValue], ['本章字数', lengthValue]].map(([name, value]) => ({ term: el('dt', '', name), value }));
    let unbound = true;
    const syncRows = () => {
        for (const { term, value } of progressRows) {
            const text = value === lengthValue ? lengthText.textContent : value.textContent;
            term.hidden = value.hidden = unbound && (!text || text === '—');
        }
    };
    status.append(
        el('dt', '', '世界书'), bookValue, warningTerm, warningValue, ...progressRows.flatMap(({ term, value }) => [term, value]),
        el('dt', '', '正文模型'), modelValue,
    );
    content.append(status);

    // 「下一步」按进度变化，日常只点这一个；下面的分组是全部功能的完整入口。
    const next = el('button', 'menu_button novel-workflow-action novel-workflow-next');
    next.type = 'button';
    const nextIcon = el('i', 'fa-solid fa-fw fa-arrow-right');
    nextIcon.setAttribute('aria-hidden', 'true');
    const nextLabel = el('span', 'novel-workflow-action-label');
    const nextDesc = el('span', 'novel-workflow-action-desc');
    next.append(nextIcon, nextLabel, nextDesc);
    let nextAction = null;
    next.addEventListener('click', () => {
        nextAction?.();
        after();
    });
    content.append(next);

    // 按这本书的模式显示按钮：轻量模式的书没有总纲、不收卷，那些按钮留着只会让面板变挤、点了也用不上
    const modal = [];
    for (const group of GROUPS) {
        const section = el('section', `novel-workflow-group${group.wide ? ' novel-workflow-group-wide' : ''}`);
        const brief = compact && !group.wide;
        const heading = el('div', 'novel-workflow-group-title');
        const hint = el('span', 'novel-workflow-group-hint', group.hint);
        if (group.step) heading.append(el('span', 'novel-workflow-step', group.step));
        heading.append(el('span', '', group.title));
        heading.append(hint);
        section.append(heading);
        const buttons = [];
        for (const action of group.actions) {
            const button = el('button', 'menu_button novel-workflow-action');
            button.type = 'button';
            const icon = el('i', `fa-solid fa-fw ${action.icon}`);
            icon.setAttribute('aria-hidden', 'true');
            const label = el('span', 'novel-workflow-action-label', action.label);
            button.append(icon, label);
            const desc = el('span', 'novel-workflow-action-desc', action.desc);
            if (brief) button.title = action.desc;
            else button.append(desc);
            buttons.push({ action, button, desc, label });
            button.addEventListener('click', () => {
                handlers[action.id]?.();
                after();
            });
            section.append(button);
        }
        modal.push({ group, section, hint, buttons, brief });
        content.append(section);
    }

    // mode：none = 对话还没绑作品书，只显示「开始一本书」：写章、收卷这些没有书都用不了，摆出来只会让人不知道先点哪个；
    // plot / light = 绑了书，按书的模式显示，开新书的入口藏起来。voice：这是文风对话，多显示「文风」
    function setBookMode(mode, { voice = false } = {}) {
        const light = mode === 'light';
        const bound = mode !== 'none';
        unbound = !bound;
        syncRows();
        const visible = action => {
            if (!bound) return action.scope === 'start';
            if (action.scope === 'start' || (action.scope === 'voice' && !voice)) return false;
            return !action.mode || action.mode === (light ? 'light' : 'plot');
        };
        for (const { group, section, hint, buttons, brief } of modal) {
            let shown = 0;
            for (const { action, button, desc, label } of buttons) {
                button.hidden = !visible(action);
                label.textContent = light && action.lightLabel ? action.lightLabel : action.label;
                if (!button.hidden) shown++;
                const text = light && action.lightDesc ? action.lightDesc : action.desc;
                if (brief) button.title = text;
                else desc.textContent = text;
            }
            hint.textContent = light && group.lightHint ? group.lightHint : group.hint;
            section.hidden = !shown;
        }
    }
    setBookMode('none');

    const footer = el('div', 'novel-workflow-footer');
    const settingsButton = el('button', 'menu_button menu_button_icon');
    settingsButton.type = 'button';
    const gear = el('i', 'fa-solid fa-sliders');
    gear.setAttribute('aria-hidden', 'true');
    settingsButton.append(gear, el('span', '', '设置'));
    settingsButton.title = '篇幅上限、文本清理、定稿方式、快捷按钮、提示词附加要求。各步骤用哪个模型不在这里，在各自弹窗的「模型」一行里选';
    settingsButton.addEventListener('click', () => {
        handlers.settings?.();
        after();
    });
    // 第一次装的人不知道从哪个按钮开始、整个流程长什么样：给一页说明，随时能再打开
    const guideButton = el('button', 'menu_button menu_button_icon');
    guideButton.type = 'button';
    const guideIcon = el('i', 'fa-solid fa-circle-question');
    guideIcon.setAttribute('aria-hidden', 'true');
    guideButton.append(guideIcon, el('span', '', '上手指南'));
    guideButton.title = '第一次用看这里：整个流程分几步、每一步点哪个按钮、模型在哪里选';
    guideButton.addEventListener('click', () => {
        handlers.guide?.();
        after();
    });
    // 备份不放进上面的四组：那是写作流程，备份是隔一阵做一次的保管动作，和「设置」一样放在底部
    const backupButton = el('button', 'menu_button menu_button_icon');
    backupButton.type = 'button';
    const backupIcon = el('i', 'fa-solid fa-box-archive');
    backupIcon.setAttribute('aria-hidden', 'true');
    backupButton.append(backupIcon, el('span', '', '备份与导出'));
    backupButton.title = '把正文导出成 txt、备份整本书或从备份恢复、清理用不着的自动备份';
    backupButton.addEventListener('click', () => {
        handlers.keep?.();
        after();
    });
    // 用量也是隔一阵看一次的，不属于写作流程，和备份、设置一起放底部
    const usageButton = el('button', 'menu_button menu_button_icon');
    usageButton.type = 'button';
    const usageIcon = el('i', 'fa-solid fa-chart-column');
    usageIcon.setAttribute('aria-hidden', 'true');
    usageButton.append(usageIcon, el('span', '', '用量'));
    usageButton.title = '插件发出的模型请求按步骤、模型、作品、日期统计次数和字数，看钱花在哪一步';
    usageButton.addEventListener('click', () => {
        handlers.usage?.();
        after();
    });
    footer.append(guideButton, backupButton, usageButton, settingsButton);
    content.append(footer);

    /** tone: 'ok' 正常 / 'warn' 需要用户处理 / 'muted' 读取中或无对话 */
    function setStatus({
        book, bookTone = 'ok', state, stateTone = 'ok', volume = '—', volumeTone = 'muted',
        length = '—', lengthTone = 'muted', lengthAction: onFix = null, lengthActionLabel = '', warning = '',
        model = '—', modelTone = 'muted',
    }) {
        modelText.textContent = model;
        modelValue.dataset.tone = modelTone;
        warningValue.textContent = warning;
        warningTerm.hidden = warningValue.hidden = !warning;
        lengthText.textContent = length;
        lengthValue.dataset.tone = lengthTone;
        lengthAction = onFix;
        lengthButton.hidden = !onFix;
        lengthButton.textContent = lengthActionLabel;
        lengthButton.title = lengthActionLabel.startsWith('扩写')
            ? '往输入框插一条扩写指令：只把现有重场写厚，不加情节、不改收章点'
            : lengthActionLabel.startsWith('调高')
                ? '字数打了折扣还写短了：比例调高 10 个百分点，隐藏短的那一版，插一条重写本章的指令，发送后写出新的一版'
                : '往输入框插一条压缩指令：先删过场和重复描写，必达事件、关键对白和收章点保留';
        bookText.textContent = book;
        bookValue.dataset.tone = bookTone;
        stateValue.textContent = state;
        stateValue.dataset.tone = stateTone;
        volumeValue.textContent = volume;
        volumeValue.dataset.tone = volumeTone;
        syncRows();
    }

    /** 下一步按钮。没有 action 时禁用（比如还没打开对话）。 */
    function setNext({ label, desc = '', icon = 'fa-arrow-right', action = null }) {
        nextLabel.textContent = `下一步：${label}`;
        nextDesc.textContent = desc;
        nextIcon.className = `fa-solid fa-fw ${icon}`;
        nextAction = action;
        next.disabled = !action;
    }

    setStatus({ book: '读取中…', bookTone: 'muted', state: '—', stateTone: 'muted' });
    setNext({ label: '读取中…' });
    return { content, setStatus, setNext, setBookMode, setEnabled };
}

/**
 * 生成扩展面板。handlers 以动作 id 为键；返回 setStatus 供外部刷新顶部状态。
 * 外壳用酒馆原生的 inline-drawer 结构，折叠由酒馆的全局委托点击处理，
 * 和其他扩展的面板长得一样、行为也一样。
 */
export function buildPanel(handlers) {
    const root = el('div');
    root.id = PANEL_ID;

    const drawer = el('div', 'inline-drawer');
    const header = el('div', 'inline-drawer-toggle inline-drawer-header');
    const title = el('b', '', '小说写作助手');
    // 版本号紧跟标题：换了新包以后一眼能确认酒馆加载的确实是新版本，而不是浏览器缓存的旧文件。
    const version = el('span', 'novel-workflow-version');
    title.append(version);
    header.append(title);
    // 默认展开：这是写作时每章都要点的工具，收起来反而多一步。
    header.append(el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-up up'));
    const inner = buildContent(handlers);
    inner.content.classList.add('inline-drawer-content');
    inner.content.style.display = 'block';
    // 酒馆版本不兼容的提醒放在面板最上面：缺了能力时，后面哪个按钮会报错要先让人知道，而不是点了才发现
    const compat = el('div', 'novel-workflow-compat');
    compat.hidden = true;
    inner.content.prepend(compat);
    drawer.append(header, inner.content);
    root.append(drawer);

    function setVersion(text, host = '') {
        version.textContent = [text ? `v${text}` : '', host].filter(Boolean).join(' · ');
    }

    function setCompat(problems) {
        compat.hidden = !problems.length;
        compat.replaceChildren();
        if (!problems.length) return;
        compat.append(el('b', '', '当前酒馆版本缺少这些功能，相关步骤用不了：'));
        const list = el('ul');
        for (const text of problems) list.append(el('li', '', text));
        compat.append(list, el('span', 'novel-workflow-hint', '请把酒馆更新到 1.19 或更新的版本；已经是新版的话，请到扩展的 GitHub 仓库报告。'));
    }

    return { root, setStatus: inner.setStatus, setNext: inner.setNext, setBookMode: inner.setBookMode, setEnabled: inner.setEnabled, setVersion, setCompat };
}

export const CHIPS_ID = 'novel-workflow-chips';
export const POPOVER_ID = 'novel-workflow-popover';
export const PROMPTS_ID = 'novel-workflow-prompts';

function chip(icon, text, title) {
    const button = el('button', 'menu_button novel-workflow-chip');
    button.type = 'button';
    const glyph = el('i', `fa-solid fa-fw ${icon}`);
    glyph.setAttribute('aria-hidden', 'true');
    const label = el('span', 'novel-workflow-chip-label', text);
    button.append(glyph, label);
    if (title) button.title = title;
    return { button, glyph, label };
}

/**
 * 输入框上方的一排快捷按钮，和其他预设、插件的按钮放在同一个位置：
 * 写作时每章都要点「下一步」，每次都去扩展抽屉里找太绕。
 * - 「写作助手」：弹出菜单，里面是完整面板（状态 + 全部功能），任何对话都显示；
 * - 「下一步」「本章字数」「世界书提醒」：只在小说相关的对话里显示，普通聊天不打扰。
 * 弹出菜单挂在 body 上用固定定位：放在输入框里会被它的 overflow 裁掉。
 */
export function buildChipBar(handlers) {
    const root = el('div');
    root.id = CHIPS_ID;
    const popover = el('div', 'novel-workflow-popover');
    popover.id = POPOVER_ID;
    popover.hidden = true;
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', '小说写作助手');

    const menu = chip('fa-feather-pointed', '写作助手', '小说写作助手：当前状态和全部功能');
    menu.button.setAttribute('aria-haspopup', 'dialog');
    menu.button.setAttribute('aria-expanded', 'false');
    const next = chip('fa-arrow-right', '', '');
    next.button.classList.add('novel-workflow-chip-next');
    const length = chip('fa-ruler-horizontal', '', '');
    const warn = chip('fa-triangle-exclamation', '世界书', '');
    warn.button.dataset.tone = 'warn';
    // 写作途中最常想核对前情：单独一个按钮，不用先展开菜单
    const overview = chip('fa-binoculars', '总览', '只读查看本卷各章摘要、剧情状态、人物条目，以及全书总纲和各卷大纲');
    // 自动写作跑着的时候才出现：显示进度，点开是设置 / 停止弹窗
    const auto = chip('fa-robot', '', '自动写作运行中，点开查看进度或停止');
    auto.button.dataset.tone = 'warn';
    // 规划提示词：开书讨论、规划讨论里用，点开列出这一套的各阶段，选一个填进输入框
    const prompts = chip('fa-lightbulb', '规划提示词', '分阶段的规划提示词：选一个填进输入框，把【】空位填上再发送');
    prompts.button.setAttribute('aria-haspopup', 'menu');
    prompts.button.setAttribute('aria-expanded', 'false');
    root.append(menu.button, auto.button, next.button, prompts.button, overview.button, length.button, warn.button);
    // 单独一个小菜单，不塞进「写作助手」那个大弹窗：那里是完整面板，翻到这几项太远
    const promptMenu = el('div', 'novel-workflow-popover');
    promptMenu.id = PROMPTS_ID;
    promptMenu.hidden = true;
    promptMenu.setAttribute('role', 'menu');
    promptMenu.setAttribute('aria-label', '规划提示词');
    let promptSet = null;

    let enabled = true;
    // 总开关，和 enabled（设置里「显示快捷按钮」）分开记：关了再开，不能把作者藏起来的这排按钮放出来
    let powered = true;
    let relevant = false;
    let nextAction = null;
    let lengthAction = null;
    let hasLength = false;
    let hasWarning = false;
    let autoText = null;

    function closePrompts() {
        if (promptMenu.hidden) return;
        promptMenu.hidden = true;
        prompts.button.setAttribute('aria-expanded', 'false');
    }

    function close() {
        closePrompts();
        if (popover.hidden) return;
        popover.hidden = true;
        menu.button.setAttribute('aria-expanded', 'false');
    }

    function open() {
        closePrompts();
        popover.hidden = false;
        menu.button.setAttribute('aria-expanded', 'true');
        placeAbove(popover);
    }

    function openPrompts() {
        close();
        if (!promptSet) return;
        promptMenu.replaceChildren();
        promptMenu.append(el('div', 'novel-workflow-popover-head', promptSet.title));
        promptMenu.append(el('div', 'novel-workflow-action-desc novel-workflow-prompts-hint', promptSet.hint));
        promptSet.items.forEach((item, index) => {
            const button = el('button', 'menu_button novel-workflow-action');
            button.type = 'button';
            button.setAttribute('role', 'menuitem');
            const number = el('span', 'novel-workflow-prompts-number', String(index + 1));
            number.setAttribute('aria-hidden', 'true');
            button.append(number, el('span', 'novel-workflow-action-label', item.label), el('span', 'novel-workflow-action-desc', item.desc));
            button.addEventListener('click', () => {
                closePrompts();
                handlers.planPrompt?.(item);
            });
            promptMenu.append(button);
        });
        promptMenu.hidden = false;
        prompts.button.setAttribute('aria-expanded', 'true');
        placeAbove(promptMenu);
        promptMenu.querySelector('button')?.focus();
    }

    function placeAbove(target) {
        // 贴着这排按钮的上沿往上展开；宽度不超过输入框
        const bar = root.getBoundingClientRect();
        const width = Math.min(420, Math.max(280, bar.width), window.innerWidth - 16);
        // 酒馆顶栏是浮在页面上的，菜单往上展开不能钻到它底下
        const topBar = document.getElementById('top-settings-holder') ?? document.getElementById('top-bar');
        const ceiling = (topBar ? topBar.getBoundingClientRect().bottom : 0) + 8;
        target.style.width = `${width}px`;
        target.style.maxHeight = `${Math.max(200, bar.top - ceiling - 6)}px`;
        // 用 top 定位并按实际位置校正一次，不用 bottom：手机版酒馆的页面容器会改变 fixed 的参照，
        // 用 bottom 时菜单整个跑到屏幕上方外面去（真机样式下复现过）
        const left = Math.max(8, Math.min(bar.left, window.innerWidth - width - 8));
        const top = Math.max(ceiling, bar.top - 6 - target.offsetHeight);
        target.style.left = `${left}px`;
        target.style.top = `${top}px`;
        const actual = target.getBoundingClientRect();
        if (Math.abs(actual.top - top) > 1 || Math.abs(actual.left - left) > 1) {
            target.style.left = `${left * 2 - actual.left}px`;
            target.style.top = `${top * 2 - actual.top}px`;
        }
    }

    const toggle = () => (popover.hidden ? open() : close());
    const inner = buildContent(handlers, { compact: true, onAction: close });
    const head = el('div', 'novel-workflow-popover-head');
    head.append(el('b', '', '小说写作助手'));
    const closeButton = el('button', 'menu_button novel-workflow-popover-close');
    closeButton.type = 'button';
    closeButton.title = '收起';
    closeButton.setAttribute('aria-label', '收起');
    const closeIcon = el('i', 'fa-solid fa-xmark');
    closeIcon.setAttribute('aria-hidden', 'true');
    closeButton.append(closeIcon);
    closeButton.addEventListener('click', close);
    head.append(closeButton);
    popover.append(head, inner.content);

    menu.button.addEventListener('click', toggle);
    prompts.button.addEventListener('click', () => (promptMenu.hidden ? openPrompts() : closePrompts()));
    auto.button.addEventListener('click', () => {
        close();
        handlers.autopilot?.();
    });
    overview.button.addEventListener('click', () => {
        close();
        handlers.overview?.();
    });
    next.button.addEventListener('click', () => {
        close();
        nextAction?.();
    });
    // 字数差太多时直接插压缩 / 扩写指令；否则打开菜单看详情
    length.button.addEventListener('click', () => (lengthAction ? (close(), lengthAction()) : toggle()));
    warn.button.addEventListener('click', toggle);
    document.addEventListener('pointerdown', event => {
        if (!promptMenu.hidden && !promptMenu.contains(event.target) && !prompts.button.contains(event.target)) closePrompts();
        if (popover.hidden || popover.contains(event.target) || menu.button.contains(event.target) || warn.button.contains(event.target) || length.button.contains(event.target)) return;
        close();
    }, true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') close();
    });
    window.addEventListener('resize', close);

    function render() {
        root.hidden = !enabled || !powered;
        if (root.hidden) close();
        next.button.hidden = !relevant || !nextAction;
        overview.button.hidden = !relevant;
        length.button.hidden = !relevant || !hasLength;
        warn.button.hidden = !relevant || !hasWarning;
        auto.button.hidden = !autoText;
        prompts.button.hidden = !promptSet || Boolean(autoText);
        if (prompts.button.hidden) closePrompts();
        // 自动写作时「下一步」会随进度跳来跳去，点了也会被拦住，干脆藏起来
        if (autoText) next.button.hidden = true;
    }

    function setStatus(status) {
        inner.setStatus(status);
        hasWarning = Boolean(status.warning);
        warn.button.title = status.warning || '';
        hasLength = Boolean(status.lengthShort);
        length.label.textContent = status.lengthShort || '';
        length.button.dataset.tone = status.lengthTone || 'muted';
        lengthAction = status.lengthAction || null;
        length.button.title = lengthAction ? `${status.length}。点一下：${status.lengthActionLabel}` : status.length || '';
        render();
    }

    function setNext(item) {
        inner.setNext(item);
        nextAction = item.action || null;
        next.label.textContent = item.label || '';
        next.glyph.className = `fa-solid fa-fw ${item.icon || 'fa-arrow-right'}`;
        next.button.title = item.desc ? `下一步：${item.label}。${item.desc}` : '';
        render();
    }

    /** relevant：当前对话和小说有关（绑了作品世界书、是讨论或卷对话）；enabled：设置里开着快捷按钮。 */
    function setMode(options) {
        if ('relevant' in options) relevant = Boolean(options.relevant);
        if ('enabled' in options) enabled = Boolean(options.enabled);
        render();
    }

    function setEnabled(on) {
        powered = on;
        inner.setEnabled(on);
        render();
    }

    /** set：plan-prompts.js 里的一套（{ title, hint, items }），null 表示这个对话不显示规划提示词。 */
    function setPromptSet(set) {
        if (promptSet !== set) closePrompts();
        promptSet = set || null;
        render();
    }

    function setAuto(text) {
        autoText = text || null;
        auto.label.textContent = autoText || '';
        render();
    }

    render();
    return { root, popover, promptMenu, setStatus, setNext, setMode, setAuto, setPromptSet, setBookMode: inner.setBookMode, setEnabled, close };
}
