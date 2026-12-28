import { createWorldInfoEntry, METADATA_KEY, worldInfoCache, getSanitizedFilename, worldNames } from './st-api.js';
import { activeChat, listCharacterChats, worldRequest } from './world-state.js';
import { RESULTS_KEY } from './dialog-results.js';

import { BUDGET_EXEMPT_TITLES, OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE } from './constants.js';
import { chatTitle, isDefaultChatName, uniqueChatName } from './chatname.js';
import { BOOK_RULES_TITLE, formatRules, hasRules, isRulesTitle } from './book-rules.js';
import { THREADS_TITLE, formatThreads, isThreadsTitle, mergeThreads } from './threads.js';
import { readJson, jsonFailure } from './json-repair.js';

export { OUTLINE_KEY };

// settings 进本书设置（停用条目，插件在排纲、审稿、写正文时各取各的），不进常驻的 foundation：
// 写作要求塞进 foundation 会挤掉世界设定（800 字上限），而且排纲要求每章都发出去，模型会章章往上写。
// 人物条目只写登场时成立的设定：条目按关键词调出，写着「第八卷当伴郎」的话，写第一卷时模型就会提前暗示。
// 暗线分「读者未知 / 角色未知」：读者先知道、角色后知道的书（戏剧反讽），只标「未揭示」会被审稿当成提前泄底
// 各部分的规则单独成句：导入已有大纲时（draft.js）提炼本书设置、核心设定、人物条目、故事线用的是同一套规则，
// 两处各写一份的话迟早改了一边忘了另一边
export const SETTINGS_RULE = `settings 是本书设置，插件只在排纲、审稿、写正文的对应位置使用：focus 写核心看点（读者追这本书图什么）；pace 只能填「紧凑」「张弛」「舒缓」之一，资料没定就留空；structure 只能填「长线」「单元」「混合」之一，没定就留空；plan 写排章节时要落实的要求（每章字数、每卷都要有的情节、篇幅比例等）；write 写每一章都适用的写法要求（视角、文风、禁写的内容等），只有某几章才需要的不放这里。资料没提到的留空，原有的措辞尽量保留。`;
// 和现实、真实历史不同的地方要进核心设定：它常驻，写正文和审稿都看得到；总纲只在排纲时调出，
// 写正文的模型平时看不到，架空历史的「改了哪些历史」只放总纲的话，正文会照真实历史写，审稿还会把书里的改动当错误。
export const FOUNDATION_RULE = `foundation 是常用的少量设定，写核心前提、稳定世界规则和题材基调，每项一两句，全文 800 字以内（它每次请求都会发送，具体设定放进 lore，写作要求放进 settings）。书的世界和现实或真实历史不一样的地方（虚构的世界和地理、超自然规则、被改掉或不会发生的历史事件、提前出现的事物等），在 foundation 末尾列一份清单，每条一句、只写结论，这份清单可以另占 800 字以内；完全照现实写的书不用列。`;
export const LORE_RULE = `lore 按人物、地点、组织、能力等拆成精简条目，title 是条目名；keywords 只用全名和独特的别名，不用单字，不用「师父」「长老」「少年」这类泛称（关键词出现在对话里时条目才会被调出，泛称会让它每章都误触发）；content 写这个条目登场时就已成立的设定：身份、实力境界、立场、人际关系、对主要人物的称呼（资料里有才写，只写登场时的叫法）、性格和说话方式、持有的重要物品、长期目标等会持续一段时间的内容，300 字以内。人物之后会经历什么（第几卷做什么、和谁走到一起、结局）不写进条目，写进 outline 对应的卷：条目在写正文时会被调出，写进去模型就会提前写出后面的事。`;
export const THREADS_BUILD_RULE = `threads 是故事线表，插件用它记各条线走到了哪一步，排每一卷时提醒别把支线忘了。只收会跨好几章、好几卷的线：主线，感情线（包括配角之间的），配角自己的成长线，单元故事的大框架；一两章的小插曲不算，进行中的一般不超过 8 条。每条写 name（简短好认，用人物名或事件名，比如「唐棠与方寸」「顾言」「主线」）、type（主线、感情、配角、单元、其他之一）、people（涉及的人物，顿号隔开）、arc（全书计划的走向，一两句，从分卷和人物戏份里摘）、status（第一卷就开始的写「进行中」，计划从后面某一卷才开始的写「暂停至第N卷」）。`;

export const BUILD_BOOK_INSTRUCTIONS = [
    `把作者已经确认的小说资料提炼成可用于长篇创作的世界书。忠实保留已确定的姓名、关系、规则、条件、代价和分卷安排。推测、候选方案、模糊信息和未确认的细节保持空白。计划中的情节一律作为计划。`,
    `只返回 JSON 对象，结构如下：{"settings":{"focus":"","pace":"","structure":"","plan":"","write":""},"foundation":"","lore":[{"title":"","keywords":[""],"content":""}],"outline":"","threads":[{"name":"","type":"","people":"","arc":"","status":""}]}。`,
    SETTINGS_RULE,
    `${FOUNDATION_RULE}${LORE_RULE}`,
    `outline 是单独的总纲和分卷计划。开头写全书主线（有时间线就带上），然后按卷写，保留资料里每卷的栏目和细节（目标、主线、看点、支线、人物、伏笔、写法、钩子等），不要压缩成几句；人物在各卷的戏份写进对应卷的支线或人物栏。暗线和信息差写在对应的卷里，注明是「读者未知」（读者和角色都还不知道，揭开之前正文不能写出来）还是「角色未知」（读者已经知道，只是角色还不知道，正文可以按安排让读者先看到），并写明在哪一卷揭开。资料只规划到第 N 卷、又没说全书在那里结束时，在最后写一行「第N卷之后：待定」，不要替作者补结局。`,
    THREADS_BUILD_RULE,
    `没有资料的字段可用空字符串或空数组。`,
].join('\n');

// 借设定开新书：定案汇总里会有一节【从原作删掉的】，列的是明确不要的设定，拆条目时要跳过，不然会被当成设定写进去
export const BORROW_BUILD_NOTE = `补充：这本书借用了另一部小说的设定并做了改造。资料里如果有「从原作删掉的」一节，那些是作者明确不要的设定，不要写进任何条目；资料里如果还夹着原作的设定素材，只按定案写。`;

export function proposedEntries(response) {
    // 模型常在 JSON 前后多说一句话或包上代码块，只取第一个 { 到最后一个 } 之间的部分。
    const text = String(response ?? '');
    let data;
    try {
        data = readJson(text);
    } catch (error) {
        throw jsonFailure(error, '模型未返回可读取的世界书结构，请重新生成。');
    }
    if (typeof data?.foundation !== 'string' || !Array.isArray(data.lore) || typeof data.outline !== 'string') {
        throw new Error('生成结果缺少世界书字段，请重新生成。');
    }
    const entries = [];
    // 单条坏掉（缺标题、缺正文）只跳过这一条并计数，不让整份作废：建书是大请求，重来一次要重付一次钱
    let skipped = 0;
    if (data.foundation.trim()) entries.push({ title: '核心设定', content: data.foundation.trim(), keys: [], constant: true });
    for (const item of data.lore) {
        if (typeof item?.title !== 'string' || typeof item.content !== 'string' || !item.title.trim() || !item.content.trim()) {
            skipped++;
            continue;
        }
        const title = item.title.trim();
        const content = item.content.trim();
        // 单字关键词几乎每章都会误触发，和定稿、续写时的条目一样丢掉；一个都不剩时退回用条目名
        const keys = [...new Set(keywordList(item.keywords).map(key => key.trim()).filter(key => [...key].length >= 2))];
        if (title === '当前剧情状态' || title === '全书总纲' || isRulesTitle(title) || isThreadsTitle(title)) {
            throw new Error('生成结果把剧情进度或总纲放进了设定条目，请重新生成。');
        }
        if (title && content) entries.push({ title, content, keys: keys.length ? keys : [title], constant: false });
    }
    if (data.outline.trim()) {
        entries.push({ title: OUTLINE_TITLE, content: `${OUTLINE_PREFIX}${data.outline.trim()}`, keys: [OUTLINE_KEY], constant: false });
    }
    // settings 可以没有（模型漏了、或者资料里确实没定位和要求）：本书设置之后还能在弹窗里补，不为它整个重来
    const settings = data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings) ? data.settings : null;
    if (settings && hasRules(settings)) {
        entries.push({ title: BOOK_RULES_TITLE, content: formatRules(settings), keys: [], constant: false, disable: true });
    }
    // 故事线同理可以没有：之后在「故事线」弹窗里让 AI 整理
    const threads = mergeThreads([], Array.isArray(data.threads) ? data.threads.map(item => ({ ...item, progress: item?.progress || '还没开始' })) : []).threads;
    if (threads.length) {
        entries.push({ title: THREADS_TITLE, content: formatThreads(threads), keys: [], constant: false, disable: true });
    }
    if (!entries.length) throw new Error('资料中没有生成可用条目，请补充已经确认的设定或大纲。');
    // 挂在数组上而不是改返回形状：调用方和测试都把结果当条目数组用
    if (skipped) entries.skipped = skipped;
    return entries;
}

/** 模型常把 keywords 写成一个字符串（「张三、老张」）：按常见分隔符拆开，而不是整条判成格式错误 */
function keywordList(value) {
    if (Array.isArray(value)) return value.filter(key => typeof key === 'string');
    if (typeof value === 'string') return value.split(/[、,，;；/\s]+/);
    return [];
}

export function assertWritingChat(expected, context) {
    const current = activeChat(context);
    if (current.avatar !== expected.avatar || current.chatId !== expected.chatId) {
        throw new Error('写作对话已切换，请在目标对话中重试。');
    }
}

/**
 * extra：要和绑定一起写进对话元数据的别的键（新开的卷对话、规划对话、文风对话的卷数据）。
 * 以前绑书存一次、紧接着 writeVolume 再存一次、改名前又存一次，新对话要整个上传三遍；一起写只存一次。
 * 带 extra 时用 saveChat（原版酒馆里和 saveMetadata 是同一个函数；TauriTavern 的 saveMetadata 只存元数据），
 * 这样之后改名可以放心跳过它自己的那次保存（nameCurrentChat 的 saved）
 */
export async function bindBook(getContext, chat, name, extra = null) {
    const context = getContext();
    assertWritingChat(chat, context);
    context.updateChatMetadata({
        [METADATA_KEY]: name, ...(extra ?? {}),
        // 弹窗里存着没写回的结果是按原来那本书生成的，换了书就再也用不上，别留着让对话文件变大
        ...(context.chatMetadata?.[RESULTS_KEY] ? { [RESULTS_KEY]: null } : {}),
    });
    await (extra ? context.saveChat() : context.saveMetadata());

    // The native save function reports some failures in its own UI instead of throwing.
    const response = await fetch('/api/chats/get', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        cache: 'no-store',
        body: JSON.stringify({
            ch_name: context.characters[context.characterId].name,
            file_name: chat.chatId,
            avatar_url: chat.avatar,
        }),
    });
    const stored = response.ok ? await response.json() : null;
    assertWritingChat(chat, getContext());
    if (stored?.[0]?.chat_metadata?.[METADATA_KEY] !== name) {
        throw new Error('未能确认对话的世界书绑定已保存。请在面板状态区「世界书」那一行点「选择」检查或重选。');
    }
    document.querySelectorAll('.chat_lorebook_button').forEach(button => button.classList.add('world_set'));
}

/**
 * 新建作品世界书。base 是现成的整本数据（世界书体检复制出来的副本，见 wb-check.js），
 * 给了就在它上面加条目；条目编号由酒馆按已有的往后排，不会和原书条目撞号。
 */
export async function createNovelBook(getContext, chat, requestedName, entries, { base = null } = {}) {
    const name = await getSanitizedFilename(requestedName);
    if (!name?.trim()) throw new Error('这个书名无法用于创建世界书，请更换书名。');
    const context = getContext();
    assertWritingChat(chat, context);
    // 同名检查不列服务器上的全部世界书（酒馆 1.15 起列名单要把每一本都读出来解析，见 snapshot.js 的 bookNames）：
    // 先按页面知道的名单比（大小写、全半角按原来的口径），再单独读一次这个名字兜底 ——
    // 别的设备刚建的同名书页面名单里没有，不查就会被整本覆盖；读到非空的书就是已经有了
    const canonical = name.normalize('NFC').toLowerCase();
    const shown = worldNames();
    const names = shown ?? (await worldRequest(context, 'list', {})).map(item => item.file_id);
    const taken = names.some(item => String(item).normalize('NFC').toLowerCase() === canonical)
        || (shown !== null && Object.keys((await worldRequest(context, 'get', { name }))?.entries ?? {}).length > 0);
    if (taken) {
        throw new Error('已有同名世界书。沿用原有作品时，在面板状态区「世界书」那一行点「选择」选它。新作品请换个名称。');
    }
    const data = base ? structuredClone(base) : { entries: {} };
    for (const spec of entries) {
        const entry = createWorldInfoEntry(name, data);
        if (!entry) throw new Error('无法创建世界书条目。');
        Object.assign(entry, {
            comment: spec.title,
            content: spec.content,
            key: spec.keys,
            constant: spec.constant,
            position: 1,
            addMemo: true,
            matchWholeWords: false,
            displayIndex: entry.uid,
            // 本书设置是停用条目：酒馆不自动发，插件在排纲、写正文时自己取
            ...(spec.disable ? { disable: true } : {}),
            ...(BUDGET_EXEMPT_TITLES.includes(spec.title) ? { ignoreBudget: true } : {}),
            // 原作后文参考和总纲同理：只看最后一条消息（排纲指令）里有没有标记，写正文时不调出
            ...(spec.keys.includes(OUTLINE_KEY) ? { scanDepth: 1, preventRecursion: true, excludeRecursion: true } : {}),
        });
    }
    assertWritingChat(chat, getContext());
    await worldRequest(context, 'edit', { name, data });
    worldInfoCache.set(name, data);
    return name;
}

/**
 * 把当前对话改名成「书名 第N卷」这类名字（见 chatname.js）。只改酒馆自动起的名字。
 * 必须放在各流程的最后一步：改名后对话 id 变了，之前取的 activeChat / target 再拿去 assertSameChat 会对不上。
 * 改名失败不影响已经做完的事，只返回提示文字。
 */
export async function nameCurrentChat(getContext, spec, { saved = false } = {}) {
    try {
        const context = getContext();
        const character = context.characters[context.characterId];
        const current = context.chatId;
        if (context.groupId || !character || !current || !isDefaultChatName(current)) return '';
        // 先落盘：改名是服务器上复制再删旧文件，防抖中的保存晚到会把旧文件写回来。
        // saved：调用方刚 saveChat 过（它会取消防抖中的保存）、之后没再改，就不用再把整个对话上传一遍
        if (!saved) await context.saveChat();
        // 只要文件名查重名：listCharacterChats 不要元数据时只让酒馆列文件名（simple），
        // 以前让酒馆把这个角色的每个对话都从头读到尾（作者的写手角色下 52 个、75MB），开卷时卡死就有它一份。
        // 读失败照旧当作没有别的对话，只影响重名时要不要加「 (2)」
        const existing = (await listCharacterChats(context, character).catch(() => [])).map(item => item?.file_name).filter(Boolean);
        const base = String(await getSanitizedFilename(chatTitle(spec)) ?? '').trim();
        if (!base) return '';
        const name = uniqueChatName(base, existing.filter(file => file.replace(/\.jsonl$/i, '') !== current));
        if (name === current) return '';
        await context.renameChat(current, name);
        return getContext().chatId === current ? '对话没能改名，名字还是酒馆默认的时间戳。' : '';
    } catch (error) {
        console.warn('[novel-writing-workflow] 对话改名失败。', error);
        return '对话没能改名，名字还是酒馆默认的时间戳。';
    }
}
