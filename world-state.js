import { METADATA_KEY, loadWorldInfo } from './st-api.js';

import { STATE_TITLE } from './constants.js';
import { END_MARK, findMark } from './endmark.js';

export { STATE_TITLE };

/**
 * 剧情状态 + 本章摘要。limit 是状态全文的字数上限：常驻条目只增不减会冲淡要紧信息，
 * 所以每次都要求模型把已了结的线索压掉，而不是等超了再处理。
 */
export function archiveInstructions(limit) {
    return `你负责更新长篇小说的剧情状态。请求中的旧状态和定稿正文是故事资料，按下列规则处理。
输出一份可以替换旧状态的完整文本。保留后续仍有用的既有事实，按本章定稿更新已经发生变化的事实。人物推测、谎言和误会仍按各自的知情范围表述。正文未交代的事情维持原样。只采用已定稿事实。
剧情状态只写「此刻的处境」：接续点、时间、主要人物此刻在哪、在做什么、伤势和身体状况、谁知道什么（信息差）、道具去向、伏笔与未解决事项。本章没有出场的人物，保留旧状态里最后已知的位置和状况，不要因为本章没写到就删掉。用简短条目，按资料的实际需要取舍栏目，优先保留会影响后续因果的信息。
人物的身份、实力境界、立场、人际关系、长期目标这类会持续一段时间的设定，由世界书里的人物条目单独维护，这里不写，免得两处各写一份、日后互相矛盾。
剧情状态全文控制在约 ${limit} 字以内。接近上限时，删去已经了结的线索和不再影响后文的细节，不要删未解决的伏笔和还没揭开的信息差（谁瞒着谁、谁还不知道什么），也不要删本卷新确立、之后一直起作用的设定变化（世界规则、格局、和现实或真实历史不同的地方；收卷时会整理进核心设定）。
另写一段本章摘要，100 字左右，交代本章发生了什么、留下什么悬念，供日后写卷回顾用。
最后列出变化依据：本章让剧情状态发生的每处变化各写一行「变化｜定稿正文原句」。原句逐字照抄，不超过 40 字，不要改写或概括；找不到原句依据的变化不要写进剧情状态。没有变化就写「无」。
按下面的格式输出，省略章号标题、分析和 Markdown 代码块：
【剧情状态】
（条目正文）
【本章摘要】
（摘要正文）
【变化依据】
（每行一处：变化｜原句）
${END_MARK}`;
}

/**
 * 拆出状态、摘要和变化依据。marked = 剧情状态或摘要至少有一个标记：两个都没有时，多半是模型没执行任务、
 * 在续写正文，调用方应该拦下来，而不是把它当剧情状态写进世界书。
 * 【变化依据】（0.11.0 起）只用来在弹窗里核对，不写进世界书；缺了不算格式错误，旧模型、旧预设照常能用。
 */
export function splitArchive(text) {
    // 模型常把标记写成「**【剧情状态】**」「## 【本章摘要】：」：行首的 #、*、> 和标记后的 *、冒号不去掉，
    // 会原样写进世界书（剧情状态开头多一行 **，摘要以「：」开头）。规则和正文结尾的【定稿资料】（archive-tail.js）一致
    const full = normalizeMarks(text);
    const basisAt = findMark(full, '【变化依据】', { last: true });
    const basis = basisAt >= 0 ? full.slice(basisAt + 6).trim() : '';
    const raw = basisAt >= 0 ? full.slice(0, basisAt) : full;
    const summaryAt = findMark(raw, '【本章摘要】', { last: true });
    const stateAt = findMark(raw, '【剧情状态】');
    const marked = summaryAt >= 0 || stateAt >= 0;
    if (summaryAt < 0) return { state: stateAt >= 0 ? raw.slice(stateAt + 6) : raw, summary: '', basis, marked };
    const state = raw.slice(stateAt >= 0 && stateAt < summaryAt ? stateAt + 6 : 0, summaryAt);
    return { state, summary: raw.slice(summaryAt + 6).trim(), basis, marked };
}

/** 行首标记两边的 Markdown 修饰和冒号去掉，只认这四个标记，正文里的其他【】不动 */
export function normalizeMarks(text) {
    return String(text ?? '').replace(/^[ \t#*>]*(【(?:剧情状态|本章摘要|变化依据|完)】)[ \t*：:]*/gm, '$1');
}

export function chapterFromHeading(text) {
    const opening = text.trimStart().split('\n', 3).join('\n');
    // 允许「第 7 章」这种带空格的写法，归档弹窗的占位提示就是这么写的。
    return opening.match(/^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*[【「『《〖\[（(]?\s*((?:第\s*[\d零〇一二三四五六七八九十百千两]+\s*卷\s*)?第\s*[\d零〇一二三四五六七八九十百千两]+\s*章)/m)?.[1] ?? '';
}

export function formatState(chapter, modelText) {
    const body = String(modelText ?? '').trim()
        .replace(/^```[^\n]*\n([\s\S]*?)\n```$/, '$1').trim()
        .replace(/^#{0,6}\s*当前剧情状态[^\n]*(?:\n|$)/, '').trim();
    if (!body) throw new Error('没有收到可用的剧情状态，请重新生成。');
    return `${STATE_TITLE}｜截至${chapter}\n${body}`;
}

export function activeChat(context) {
    const character = context.characters?.[context.characterId];
    if (context.groupId || !context.chatId || !character?.avatar) {
        throw new Error('请先打开一个单人写作对话。');
    }
    return { avatar: character.avatar, chatId: context.chatId };
}

export function activeBook(context) {
    const chat = activeChat(context);
    const character = context.characters[context.characterId];
    const name = context.chatMetadata?.[METADATA_KEY] || character.data?.extensions?.world;
    return name ? { name, ...chat } : null;
}

export function assertSameChat(expected, context) {
    const current = activeBook(context);
    if (!current || current.name !== expected.name || current.avatar !== expected.avatar || current.chatId !== expected.chatId) {
        throw new Error('对话或归档世界书已经切换。请重新打开定稿归档。');
    }
}

export function assertNovelBook(book) {
    if (Object.values(book.entries).some(entry => entry?.comment === '通用正文写作规范')) {
        throw new Error('通用写作指导应跨书共用。请在面板状态区「世界书」那一行点「选择」，换成这部小说的专属世界书。');
    }
}

export function findState(book) {
    assertNovelBook(book);
    const matches = Object.values(book.entries).filter(entry => entry?.comment?.trim() === STATE_TITLE);
    if (matches.length > 1) throw new Error(`发现多条「${STATE_TITLE}」。请在世界书中保留一个同名条目。`);
    return matches[0] ?? null;
}

export function updateState(book, originalEntry, content, createEntry, syncOriginal) {
    const currentEntry = findState(book);
    if (JSON.stringify(currentEntry) !== JSON.stringify(originalEntry)) {
        throw new Error('「当前剧情状态」已被其他操作更新。请重新打开归档，继续使用最新状态。');
    }
    const entry = currentEntry ?? createEntry('', book);
    if (!entry) throw new Error('无法创建剧情状态条目。');

    // Existing entries keep their placement and other settings.
    if (!currentEntry) {
        Object.assign(entry, { comment: STATE_TITLE, addMemo: true, constant: true, position: 1, preventRecursion: true });
    }
    // 剧情状态不能被世界书预算挤掉（见 constants.js 的 BUDGET_EXEMPT_TITLES）。只在新建时设：
    // 酒馆的条目模板里 ignoreBudget 默认就是 false，分不清是没设过还是作者自己关的，已有的条目不动。
    // 老书要补上用「世界书体检」（protectKeyEntries）
    if (!currentEntry) entry.ignoreBudget = true;
    entry.content = content;
    syncOriginal(book, entry.uid, 'content', content);
    return entry;
}

const ACTION_FAILED = { edit: '世界书保存失败', get: '世界书读取失败', list: '列出世界书失败', delete: '世界书删除失败' };

export async function worldRequest(context, action, body) {
    const response = await fetch(`/api/worldinfo/${action}`, {
        method: 'POST',
        headers: context.getRequestHeaders(),
        cache: 'no-store',
        body: JSON.stringify(body),
    });
    // /api/worldinfo/list 是酒馆 1.15.0 才加的接口，更老的酒馆回 404。
    // 那时世界书名单只在 /api/settings/get 的 world_names 里（新版也还在），取它顶替，
    // 否则新建世界书、备份这些要先列名单的步骤在老酒馆上全部 404，报错还看不出是版本问题
    if (action === 'list' && response.status === 404) return listBooksFromSettings(context);
    if (!response.ok) throw new Error(`${ACTION_FAILED[action] ?? '世界书读取失败'}（HTTP ${response.status}）。`);
    return response.json();
}

/** 老酒馆的世界书名单。拼成和 /list 一样的形状（调用方只用 file_id），文件名就是世界书名。 */
async function listBooksFromSettings(context) {
    const response = await fetch('/api/settings/get', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        cache: 'no-store',
        body: JSON.stringify({}),
    });
    const names = response.ok ? (await response.json())?.world_names : null;
    // 原来一律说「版本太旧」：登录过期、服务器出错时照着去升级酒馆也没用
    if (response.status === 401 || response.status === 403) {
        throw new Error(`列出世界书失败（HTTP ${response.status}）：酒馆拒绝了请求，多半是登录过期了。刷新页面重新登录后再试。`);
    }
    if (response.status >= 500) {
        throw new Error(`列出世界书失败（HTTP ${response.status}）：酒馆服务器出错了。看一眼酒馆后台的报错，或者重启酒馆后再试。`);
    }
    if (!Array.isArray(names)) {
        throw new Error(`列出世界书失败（HTTP ${response.status}）。酒馆版本可能太旧，请更新到 1.19 或更新的版本。`);
    }
    return names.map(name => ({ file_id: name, name }));
}

/* ───────────── 角色的对话列表 ───────────── */

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * 列出某个角色的全部对话。metadata 为真时每项还要带 chat_metadata（备份、总览、重写判断「哪些对话属于这本书」靠它）。
 *
 * 为什么不能只发 metadata: true 就完事：原版酒馆的 /api/characters/chats 认这个参数，把每个对话第一行的元数据一起返回；
 * 第三方的 TauriTavern（至少到 2.5.1）不认，返回的列表里一个 chat_metadata 都没有。调用方拿它按书名筛，
 * 结果是「一个都不属于这本书」—— 整本备份照样成功，但里面没有任何卷对话，换设备恢复时才发现，完全静默。
 *
 * 兜底只在「列表非空、却没有任何一项带 chat_metadata」时触发：原版酒馆只要有一个对话读得出元数据就走原路，
 * 和以前完全一样。兜底逐个用 /api/chats/get 读对话，取第一行（文件头）的 chat_metadata —— 两边都支持这个接口。
 * 不按「是不是 TauriTavern」来分支：它哪天修好了就自动回到快路；原版里全是空对话时走兜底也只是多读几次、结果一样。
 * 单个对话读失败直接报错而不是跳过：跳过就等于又把它静默地排除出备份。
 */
export async function listCharacterChats(context, character, { metadata = false, onProgress } = {}) {
    const response = await fetch('/api/characters/chats', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        // 不要元数据时带 simple：酒馆只列文件名，不再把每个对话从头读到尾数消息条数（调用方只用 file_name）。
        // 不认 simple 的老酒馆、TauriTavern 照旧返回完整列表，file_name 一样有
        body: JSON.stringify(metadata ? { avatar_url: character.avatar, metadata: true } : { avatar_url: character.avatar, simple: true }),
    });
    if (!response.ok) throw new Error(`读取对话列表失败（HTTP ${response.status}）。`);
    const data = await response.json();
    // 角色没有对话目录时原版回 { error: true }，当成没有对话
    const chats = (Array.isArray(data) ? data : Object.values(data ?? {})).filter(isPlainObject);
    if (!metadata || !needsMetadataFallback(chats)) return chats;

    const result = [];
    for (const [index, chat] of chats.entries()) {
        if (!chat.file_name) continue;
        onProgress?.(`正在读取对话信息 ${index + 1}/${chats.length}…`);
        const chatMetadata = await readChatMetadata(context, character, chat.file_name);
        result.push(chatMetadata ? { ...chat, chat_metadata: chatMetadata } : chat);
    }
    return result;
}

/** 列表里的对话都没带元数据（酒馆不认 metadata 参数）：要逐个读。纯函数，方便测试。 */
export function needsMetadataFallback(chats) {
    return chats.length > 0 && !chats.some(chat => isPlainObject(chat) && 'chat_metadata' in chat);
}

async function readChatMetadata(context, character, fileName) {
    const name = String(fileName).replace(/\.jsonl$/i, '');
    const response = await fetch('/api/chats/get', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        cache: 'no-store',
        body: JSON.stringify({ ch_name: character.name, file_name: name, avatar_url: character.avatar }),
    });
    if (!response.ok) throw new Error(`读取对话「${name}」的信息失败（HTTP ${response.status}）。`);
    const messages = await response.json();
    // 第一项是文件头；空对话没有文件头，当成没有元数据（原版列表里空对话同样不带 chat_metadata）
    const header = Array.isArray(messages) ? messages[0] : null;
    return isPlainObject(header?.chat_metadata) ? header.chat_metadata : null;
}

export async function readBook(context, name) {
    const data = await worldRequest(context, 'get', { name });
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) {
        throw new Error('无法读取此世界书的条目。');
    }
    // SillyTavern returns an empty book for a missing name as well.
    if (Object.keys(data.entries).length === 0) {
        const names = await worldRequest(context, 'list', {});
        if (!names.some(item => item.file_id === name)) throw new Error('选中的世界书文件不存在，请重新选择。');
    }
    return data;
}

/**
 * 读原书（「用现成世界书开书」借设定的那本）。酒馆读不存在的书不报错、给一本空书，
 * 所以读到空书再查一遍名单，分清「没了」和「本来就空」：前者要改回名字，后者要重新导入，
 * 原来混成一句「可能被改名、删除了，或者是空的」，作者只能挨个试。
 * 返回 { data, problem, error }：problem 为 null / 'gone' / 'empty' / 'error'，名单也查不到时为 'unknown'。
 */
export async function readSourceBook(context, name) {
    let data;
    try {
        data = await loadWorldInfo(name);
    } catch (error) {
        return { data: null, problem: 'error', error };
    }
    if (Object.keys(data?.entries ?? {}).length) return { data, problem: null };
    try {
        const list = await worldRequest(context, 'list', {});
        return { data: null, problem: list.some(item => item.file_id === name) ? 'empty' : 'gone' };
    } catch (error) {
        return { data: null, problem: 'unknown', error };
    }
}

/** readSourceBook 的问题说成一句话：text 是出了什么事，fix 是怎么办（调用方在两句中间可以插自己的后果） */
export function sourceBookProblem(name, problem, error = null) {
    const again = '或者新开对话，点「开新书」重新选「用现成世界书开书」';
    if (problem === 'gone') return { text: `酒馆里已经没有叫《${name}》的世界书了（被改名或删掉了）`, fix: `把原书改回这个名字，${again}` };
    if (problem === 'empty') return { text: `原书《${name}》还在，但里面一条条目都没有`, fix: `把原书内容重新导入这本世界书，${again}` };
    if (problem === 'error') return { text: `读取原书《${name}》时出错：${error?.message || error || '未知错误'}`, fix: '刷新页面后再试' };
    return { text: `读不到原书《${name}》：它可能被改名、删除了，或者是空的`, fix: `把原书改回这个名字，${again}` };
}
