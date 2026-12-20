// 规划后续卷：写完计划里的几卷之后，想接着往下写。
// 新开一个规划讨论对话（绑定同一本世界书），和 AI 讨论后面几卷怎么安排，再「整理进总纲」，然后开下一卷。
//
// 世界书照原样用：它记的是写到最后一章时的事实，正是规划新卷要的起点。规划只动三样东西：
// 总纲（追加新卷）、新人物的静态设定（新建条目）、要回归的退役条目（恢复）。
// 暗线和未揭示的真相只进总纲、不进条目：条目在写正文时会被调出，写进去模型就会提前泄底。
import { OUTLINE_TITLE, RECAP_TITLE, REVIEW_TITLE_RE, STATE_TITLE } from './constants.js';
import { FULL_CONTENT_FIELD, SNAPSHOT_INFO_TITLE } from './history.js';
import { isRulesTitle } from './book-rules.js';
import { formatThreads, isThreadsTitle, readThreads } from './threads.js';
import { isLoreEntry } from './lore.js';
import { findOutlineEntry, stripOutlinePrefix } from './volume-close.js';
import { segmentedOutline, splitOutline } from './outline-patch.js';
import { TRUNCATED_JSON, jsonFailure, readPartialJson } from './json-repair.js';

const titleOf = entry => String(entry?.comment ?? '').trim();

/** 收卷时停用或缩成一行的条目。 */
export function isRetired(entry) {
    if (!entry || entry.constant) return false;
    const title = titleOf(entry);
    // 本书设置、故事线是停用条目，但它们是插件自己的数据，不是退役的人物，不能出现在「恢复退役条目」里
    if (!title || [STATE_TITLE, OUTLINE_TITLE, RECAP_TITLE, SNAPSHOT_INFO_TITLE].includes(title) || isRulesTitle(title) || isThreadsTitle(title) || REVIEW_TITLE_RE.test(title)) return false;
    return Boolean(entry.disable || entry[FULL_CONTENT_FIELD]);
}

function retiredLabel(entry) {
    return [entry.disable ? '已停用' : '', entry[FULL_CONTENT_FIELD] ? '已缩成一行' : ''].filter(Boolean).join('、');
}

// 早先的讨论最多带多少字：开书讨论可能很长，留最近的部分（越靠后越接近作者最后的想法）
const EARLIER_LIMIT = 40000;

// 总纲分三段交代：已写的卷不动、已规划未写的卷按讨论改写、新卷追加。
// 只说「新规划的卷追加在后面」的话，回头改第 5、6 卷时模型会留着旧版再追加一份，或者不敢动。
// patch：总纲能按卷切开时，outline 不再是整份新总纲，而是「改哪几卷、加哪几卷、删哪几卷」，由插件按卷合并（outline-patch.js 的 mergePlanOutline）。
// 0.12.3 起这样做：整份重写时模型会压缩、漏掉没讨论到的卷（收卷那边就把第 8 卷弄丢过），这里同样的风险。
export function planExtendInstructions(written, { earlier = false, patch = false } = {}) {
    return `你负责把作者和 AI 关于「后续各卷怎么写」的规划讨论，整理进长篇小说的全书总纲。这部小说已经写到第${written}卷；世界书里的剧情状态、前情提要和人物条目是写到现在的事实，总纲是作者的计划。请求中给出讨论记录、现有总纲、前情提要、当前剧情状态和条目名单，都是故事资料。
判断标准：作者明确同意、采纳，或者后来的讨论以它为前提继续推进的，算定案；被否定、被替换、作者没有回应的不算；前后矛盾以最后确认的为准。作者作为附件上传的资料（标着「【附件《文件名》开始】」）和作者自己说的话同等对待。
${earlier ? `「早先的讨论」是开书时（或上一次规划时）的对话，只作参考：其中已经写进总纲或正文的，以现有总纲和已写事实为准，写作中改掉的不要改回去；没写进去的想法，只有在本次「讨论记录」里重新提起、采纳的才算定案（作者说「按当时说的那个」也算采纳，这时从早先的讨论里找出具体内容）。
` : ''}输出四部分：
${patch ? `1. outline：不要输出整份总纲。现有总纲已由插件按卷分段（〔第N卷〕是插件加的分段标记），你没写到的部分插件会逐字保留。只给出要变的部分：
   - volumes：要改写或新增的卷，每项 {"volume": 卷号数字, "content": "这一卷的完整内容，第一行是卷标题"}。
     · 已经写完的卷（第${written}卷及以前）不要写，插件不会改它们；原总纲把这些卷写成了全书结局的，在 conflicts 里提一句。
     · 现有总纲里已有、还没写的卷（第${written + 1}卷起）：讨论对它定了新安排的，以这一卷分段下的原文为底稿整段改写，旧安排直接替换，不要新旧并存；讨论改了某个人物的选择或走向时，后面受影响的卷也要各自给出改顺后的整段。讨论没提到的卷不要写。
     · 新规划的卷：整段写出，卷号接着往后编。
     改写和新增的卷，按现有总纲每卷用的栏目写（目标、主线、看点、支线、人物、伏笔、写法、钩子等；现有总纲用的是别的栏目就沿用它的），支线和配角线也要写，写明承接哪些伏笔、收卷时的状态。没定下的写「待定」，不要自己补；讨论没说全书在哪里结束，就在最后一卷的末尾写一行「第N卷之后：待定」。暗线和还没揭开的真相写在对应的卷里，注明「读者未知」（读者和角色都不知道）或「角色未知」（读者已知、角色不知道），以及计划在哪一卷揭开。分段里跟在某卷后面的暗线、结局等段落算这一卷的内容，改写这一卷时一并保留。
   - remove：讨论明确决定删掉的、还没写的卷号（比如两卷合成一卷），没有就空数组。
   - head：总纲开头（第一卷之前的全书主线、核心冲突、全书设定等）讨论改了的，给出完整的新开头；讨论定下了全书性的设定改动（世界规则、体系、格局，或和现实、真实历史不同的地方），除了写进相关的卷，也写进开头的设定部分，保留开头原有的内容。不用改就留空字符串。
` : `1. outline：修订后的完整总纲，分三种卷处理：
   - 已经写完的卷（第${written}卷及以前）保留原文，不要改；原总纲把第${written}卷或更早的卷写成全书结局的，改成那一卷的卷末状态。
   - 现有总纲里已经有、但还没写的卷（第${written + 1}卷起）：讨论里对它定了新安排的，按新安排改写这一卷的计划，旧安排直接替换掉，不要新旧并存，也不要在后面另写一份同卷号的计划；讨论里改了某个人物的选择或走向时，后面各卷受影响的安排也要跟着改顺。讨论没提到的卷和内容保留原文，任何一卷都不要漏掉。
   - 新规划的卷追加在后面。
   - 讨论定下了全书性的设定改动（世界规则、体系、格局，或和现实、真实历史不同的地方），除了写进相关的卷，也写进总纲开头的设定部分。
   改写和新增的卷，按现有总纲每卷用的栏目写（目标、主线、看点、支线、人物、伏笔、写法、钩子等；现有总纲用的是别的栏目就沿用它的），支线和配角线也要写，写明承接哪些伏笔、收卷时的状态。没定下的写「待定」，不要自己补；讨论没说全书在哪里结束，就在最后写一行「第N卷之后：待定」。暗线和还没揭开的真相写在对应的卷里，注明「读者未知」（读者和角色都不知道）或「角色未知」（读者已知、角色不知道），以及计划在哪一卷揭开。
`}2. created：讨论里定下的新人物、新地点、新组织等，只写登场前就成立的静态设定（身份、外貌、能力、立场、和已有人物的关系）；他们之后会遇到什么写进总纲，不写进条目。暗线和未揭示的真相也不写进条目（条目在写正文时会被调出，写进去会提前泄底）。title 不能和条目名单里已有的重名；keywords 只用全名和独特的别名，不用单字和泛称；每条 300 字以内。
3. restore：讨论里决定回归的已退役条目（名单里标了「已停用」或「已缩成一行」的），写条目名。
4. conflicts：新计划和已写事实冲突的地方（比如安排已经死去的人物再出场却没交代怎么回来），以及讨论推翻了旧安排、却没定下替代方案的地方（总纲里那里写成「待定」），每条一句话；没有就返回空数组。
5. threads：故事线表要跟着变的地方（请求里有现有的故事线表）：讨论定下的新线（新的感情线、配角线、单元故事）、走向改了的线、决定暂停或了结的线。每项写 name（已有的线用原来的线名）、type、people、arc（改后的全书走向）、status（进行中 / 暂停至第N卷 / 已了结），没变的字段留空。不写进度（进度在收卷时按实际写出来的内容更新）。没有变化就返回空数组。
只返回 JSON：{"outline":${patch ? '{"head":"","volumes":[{"volume":0,"content":""}],"remove":[]}' : '""'},"created":[{"title":"","keywords":[""],"content":"","reason":""}],"restore":[{"title":"","reason":""}],"conflicts":[""],"threads":[{"name":"","type":"","people":"","arc":"","status":""}]}。`;
}

/**
 * 导入后续卷大纲时的配套检查（plan-import.js）：大纲原文由插件写进总纲，模型不碰大纲，
 * 只查和已写事实的冲突、补新人物条目、恢复回归的退役条目、更新故事线。
 * 不让模型输出大纲：输出了也不用，白白多等几千字；而且一旦让它「整理」，就又回到压缩改写的老路上。
 */
export function planImportInstructions(written, first) {
    return `作者在别处写好了这部小说第${first}卷起的后续大纲，要接在已经写完的第${written}卷后面。插件会把导入的大纲原文写进全书总纲，不改写；你不用、也不要改写或复述大纲，只做下面几件配套的事。世界书里的剧情状态、前情提要和人物条目是写到现在的事实。请求中给出导入的大纲、现有总纲、前情提要、当前剧情状态、故事线表和条目名单，都是故事资料。
输出四部分：
1. conflicts：导入的大纲照着写会和已写事实对不上的地方，每条一句话，写明是第几卷的哪个安排、和哪条事实冲突。重点查：已经死去、离开或失去能力的人物再出场却没交代；人物关系、身份、立场、所在地和剧情状态矛盾；导入的第一卷开头接不上第${written}卷末的局面；已经揭开的秘密又被当成悬念、已经用掉的伏笔又埋一次；人名、称呼、地名和已写的不一致。只是写法、侧重和原来的计划不同、并不矛盾的不算。没有就返回空数组。
2. created：导入的大纲里出现、条目名单里还没有的新人物、新地点、新组织，只写登场前就成立的静态设定（身份、外貌、能力、立场、和已有人物的关系），按大纲里写的来，大纲没写的不要编；他们之后会遇到什么已经在总纲里，不写进条目。暗线和未揭示的真相也不写进条目（条目在写正文时会被调出，写进去会提前泄底）。title 不能和条目名单里已有的重名；keywords 只用全名和独特的别名，不用单字和泛称；每条 300 字以内；reason 写这个人物在第几卷登场。只是一笔带过、不会再出现的不用建。
3. restore：导入的大纲里重新登场的已退役条目（名单里标了「已停用」或「已缩成一行」的），写条目名。
4. threads：故事线表要跟着导入的大纲变的地方（请求里有现有的故事线表）：新出现的线（新的感情线、配角线、单元故事）、走向改了的线、暂停或了结的线。每项写 name（已有的线用原来的线名）、type、people、arc（按导入的大纲写全书走向）、status（进行中 / 暂停至第N卷 / 已了结），没变的字段留空。不写进度。没有变化就返回空数组。
只返回 JSON：{"created":[{"title":"","keywords":[""],"content":"","reason":""}],"restore":[{"title":"","reason":""}],"conflicts":[""],"threads":[{"name":"","type":"","people":"","arc":"","status":""}]}。`;
}

/** 配套检查的请求：导入的卷（插件已经切好、去掉了已写完的卷）+ 和整理进总纲同样的背景资料 */
export function buildPlanImportRequest(book, imported, written) {
    const material = JSON.parse(buildPlanRequest(book, '', written));
    const { 讨论记录: _transcript, ...rest } = material;
    return JSON.stringify({ 已写到: rest.已写到, 导入的大纲: imported, ...rest });
}

/** 条目名单带状态和一句摘录：模型要知道谁已退役、谁的名字已经被占用。 */
export function buildPlanRequest(book, transcript, written, earlier = '', { patch = false } = {}) {
    const entries = Object.values(book.entries).filter(entry => isLoreEntry(entry) || isRetired(entry));
    const recap = Object.values(book.entries).find(entry => titleOf(entry) === RECAP_TITLE)?.content ?? '';
    const state = Object.values(book.entries).find(entry => titleOf(entry) === STATE_TITLE)?.content ?? '';
    return JSON.stringify({
        已写到: `第${written}卷`,
        讨论记录: transcript,
        ...(earlier ? { 早先的讨论: earlier.length > EARLIER_LIMIT ? `（更早的部分省略）\n${earlier.slice(-EARLIER_LIMIT)}` : earlier } : {}),
        现有总纲: (patch ? segmentedOutline(stripOutlinePrefix(findOutlineEntry(book)?.content ?? '')) : stripOutlinePrefix(findOutlineEntry(book)?.content ?? '')) || '（没有）',
        前情提要: recap || '（没有）',
        当前剧情状态: state || '（没有）',
        故事线表: formatThreads(readThreads(book)) || '（没有）',
        条目名单: entries.map(entry => ({
            title: titleOf(entry),
            状态: isRetired(entry) ? retiredLabel(entry) : '在用',
            摘录: String(entry.content ?? '').replace(/\s+/g, ' ').slice(0, 60),
        })),
    });
}

function cleanKeys(list, title) {
    const keys = [...new Set((Array.isArray(list) ? list : []).filter(key => typeof key === 'string').map(key => key.trim()).filter(key => [...key].length >= 2))];
    return keys.length ? keys : [title];
}

// 规划结果的几部分，回复截断时按这个告诉作者哪些没拿到
const PLAN_PARTS = [['outline', '总纲'], ['created', '新条目'], ['restore', '恢复退役条目'], ['conflicts', '冲突提醒'], ['threads', '故事线']];

/**
 * 按卷修改的总纲（patch）。除了要求的 {"outline":{head, volumes, remove}}，还认模型常见的几种走样：
 * outline 直接给成卷的数组、把 head/volumes/remove 写到了最外层、把整个对象又包成了一个字符串。
 * 这几种以前都报「规划结果里没有总纲」，可总纲其实写了，只是放错了地方。
 */
export function planPatchOf(data) {
    const outline = data?.outline;
    if (outline && typeof outline === 'object' && !Array.isArray(outline)) return outline;
    const isVolumes = list => Array.isArray(list) && list.some(item => item && typeof item === 'object' && 'content' in item);
    if (isVolumes(outline)) return { head: '', volumes: outline, remove: [] };
    if (typeof outline === 'string' && /^\s*\{\s*"(?:head|volumes|remove)"/.test(outline)) {
        try {
            const inner = JSON.parse(outline);
            if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner;
        } catch {
            // 解析不了就当它是整份总纲的文字，交给后面按整份处理
        }
    }
    if (outline === undefined && (isVolumes(data?.volumes) || (typeof data?.head === 'string' && data.head.trim()))) {
        return { head: data.head ?? '', volumes: Array.isArray(data.volumes) ? data.volumes : [], remove: Array.isArray(data.remove) ? data.remove : [] };
    }
    return null;
}

/**
 * missing：回复被截断时没拿到的部分（中文名）。截断但总纲已经写完的照样返回结果：
 * 总纲是这一步最贵的部分，丢掉重来又是一次大请求；没拿到的部分由弹窗提醒作者。
 */
export function parsePlan(response, book, { outline: needOutline = true } = {}) {
    let data;
    let truncated = false;
    try {
        ({ value: data, truncated } = readPartialJson(response));
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的规划结果，请重新整理。');
    }
    // outline 是字符串 = 整份新总纲；是对象 = 按卷修改（patch 模式）。模型在 patch 模式下偶尔仍给整份字符串，调用方会按整份处理并查丢卷
    const outlinePatch = planPatchOf(data);
    // 导入后续卷大纲的配套检查不要总纲（大纲是插件原文写的）
    if (needOutline && !outlinePatch && (typeof data?.outline !== 'string' || !data.outline.trim())) {
        if (truncated) throw Object.assign(new Error(`${TRUNCATED_JSON}。总纲还没写完就停了，这次的结果用不上。`), { truncated: true });
        throw new Error('规划结果里没有总纲（模型返回的内容里找不到 outline 这一项），请重新整理。');
    }
    const missing = truncated ? PLAN_PARTS.filter(([key]) => (needOutline || key !== 'outline') && !(key in data) && !(key === 'outline' && outlinePatch)).map(([, label]) => label) : [];
    const titles = new Set(Object.values(book.entries).map(titleOf).filter(Boolean));
    const ignored = [];
    const created = [];
    for (const item of Array.isArray(data.created) ? data.created : []) {
        const title = String(item?.title ?? '').trim();
        const content = String(item?.content ?? '').trim();
        if (!title || !content) continue;
        if (titles.has(title)) {
            ignored.push(`${title}（已有同名条目）`);
            continue;
        }
        titles.add(title);
        created.push({ type: 'create', title, before: '', content, keys: cleanKeys(item?.keywords, title), reason: String(item?.reason ?? '').trim() });
    }
    const retired = new Map(Object.values(book.entries).filter(isRetired).map(entry => [titleOf(entry), entry]));
    const restore = [];
    for (const item of Array.isArray(data.restore) ? data.restore : []) {
        const title = String(item?.title ?? item ?? '').trim();
        const entry = retired.get(title);
        if (!entry) {
            if (title) ignored.push(`${title}（不是已退役的条目）`);
            continue;
        }
        retired.delete(title);
        restore.push({
            uid: entry.uid, title, enable: Boolean(entry.disable), full: entry[FULL_CONTENT_FIELD] ? String(entry[FULL_CONTENT_FIELD]) : '',
            before: String(entry.content ?? ''), reason: String(item?.reason ?? '').trim(),
        });
    }
    return {
        outline: outlinePatch ? '' : String(data?.outline ?? '').trim(),
        outlinePatch,
        created,
        restore,
        conflicts: (Array.isArray(data.conflicts) ? data.conflicts : []).map(item => String(item ?? '').trim()).filter(Boolean),
        // 规划不写进度：模型给了也去掉，进度只认收卷时按实际写出来的内容
        threads: (Array.isArray(data.threads) ? data.threads : []).filter(item => item && typeof item === 'object').map(({ progress: _progress, last: _last, ...rest }) => rest),
        ignored,
        missing,
    };
}

/** 恢复退役条目：停用的重新启用；缩成一行的换回原文（content 是界面上可能改过的版本）。 */
export function applyRestore(book, items, { syncOriginal }) {
    const applied = [];
    const skipped = [];
    for (const item of items) {
        const entry = book.entries[item.uid];
        if (!entry || titleOf(entry) !== item.title) {
            skipped.push(`${item.title}（条目已不存在）`);
            continue;
        }
        if (String(entry.content ?? '') !== item.before) {
            skipped.push(`${item.title}（整理后被改过）`);
            continue;
        }
        if (entry.disable) {
            entry.disable = false;
            syncOriginal(book, entry.uid, 'enabled', true);
        }
        if (item.content && item.content !== item.before) {
            entry.content = item.content;
            syncOriginal(book, entry.uid, 'content', item.content);
        }
        delete entry[FULL_CONTENT_FIELD];
        applied.push(`${item.title}（恢复）`);
    }
    return { applied, skipped };
}

/**
 * 规划讨论对话每次请求都注入的说明：总纲条目平时只在排纲时调出，规划讨论里要一直看得到；
 * 退役条目已经停用或缩成一行，不点名的话模型不知道还有这些人可以回归。
 */
export function planInjection(book, written, { reused = false } = {}) {
    const outline = stripOutlinePrefix(findOutlineEntry(book)?.content ?? '');
    const retired = Object.values(book.entries).filter(isRetired).map(entry => `${titleOf(entry)}（${retiredLabel(entry)}）`);
    const threads = formatThreads(readThreads(book));
    return [
        `【规划后续卷】这是规划讨论：作者想在已经写完的第${written}卷之后接着写，和你讨论后面几卷怎么安排。世界书里的剧情状态、前情提要和人物条目是写到现在的事实，下面的全书总纲是原来的计划。讨论时以已写的事实为准；要推翻已写事实的想法，指出它和哪里冲突。`,
        // 在开书讨论对话里接着规划：前面那些消息是开书时的设想，有的在写作中改掉了，模型容易照着旧设想往下聊
        ...(reused ? ['【注意】这个对话前面是开书时（或上一次规划时）的讨论，那时的设想有些在写作中改过；以世界书和下面的总纲为准，作者提到当时的想法时，先对照已写的事实。'] : []),
        `【全书总纲（原计划）】\n${outline || '（还没有总纲）'}`,
        // 故事线一并给：规划时最容易漏的就是没走完的支线和配角线
        ...(threads ? [`【故事线（各条线走到了哪一步）】\n${threads}`] : []),
        ...(retired.length ? [`【已退役的条目】${retired.join('、')}（可以讨论让其中的人物回归）`] : []),
    ].join('\n\n');
}

/** 收卷之后，总纲里有没有下一卷的计划（「第4卷」「第四卷」都认）。认不出就当没有，提示去规划。 */
/**
 * 总纲里第 number 卷是不是还只有粗纲。返回 null（不是粗纲或判断不了）或一句原因。
 * 为什么要判断：几百万字的书不会一开始把每卷都写全，后面的卷先写范围、主线、钩子，其余写「待细化」（规划提示词「分卷」就这么要求），
 * 写到那里再用「规划后续卷」细化。但收卷后「下一步」原来只看有没有下一卷，有就提示「开下一卷」，
 * 拿几行粗纲去排章节卡，支线、写法全靠模型现编。
 * 判断标准：写着「待细化」，或者这一卷除了标题不到 ROUGH_CHARS 字（一卷写全了目标、主线、看点、支线这些，怎么也有几百字）。
 * 总纲按卷切不开时判断不了，返回 null，不打扰。
 */
const ROUGH_CHARS = 200;
export function outlineVolumeRough(book, number) {
    const split = splitOutline(stripOutlinePrefix(findOutlineEntry(book)?.content ?? ''));
    const section = split?.sections.find(item => item.number === number);
    if (!section) return null;
    const body = section.lines.slice(1).join('\n').trim();
    if (body.includes('待细化')) return '还有栏目写着「待细化」';
    const size = [...body.replace(/\s+/g, '')].length;
    if (size < ROUGH_CHARS) return `除了标题只有 ${size} 字`;
    return null;
}

export function outlineHasVolume(book, number, toChinese) {
    const outline = stripOutlinePrefix(findOutlineEntry(book)?.content ?? '');
    // 只看卷标题行：正文里顺带提到的「番外设想：第三卷可以写……」不算有第三卷的计划。
    // 总纲没有卷标题（切不开）时才退回看正文里有没有提到
    const split = splitOutline(outline);
    if (split) return split.sections.some(section => section.number === number);
    return [`第${number}卷`, `第${toChinese(number)}卷`].some(label => outline.includes(label));
}

