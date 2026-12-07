import { createWorldInfoEntry, METADATA_KEY, worldInfoCache } from '../../../world-info.js';
import { getSanitizedFilename } from '../../../utils.js';
import { activeChat, worldRequest } from './world-state.js';

import { OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE } from './constants.js';
import { chatTitle, isDefaultChatName, uniqueChatName } from './chatname.js';

export { OUTLINE_KEY };

export const BUILD_BOOK_INSTRUCTIONS = `把作者已经确认的小说资料提炼成可用于长篇创作的世界书。忠实保留已确定的姓名、关系、规则、条件、代价和分卷安排。推测、候选方案、模糊信息和未确认的细节保持空白。计划中的情节一律作为计划。
只返回 JSON 对象，结构如下：{"foundation":"","lore":[{"title":"","keywords":[""],"content":""}],"outline":""}。
foundation 是常用的少量设定，写核心前提、稳定世界规则和题材基调，每项一两句，全文 800 字以内（它每次请求都会发送，具体设定放进 lore）。lore 按人物、地点、组织、能力等拆成精简条目，title 是条目名；keywords 只用全名和独特的别名，不用单字，不用「师父」「长老」「少年」这类泛称（关键词出现在对话里时条目才会被调出，泛称会让它每章都误触发）；content 写这个条目已确认的设定：身份、实力境界、立场、人际关系、持有的重要物品、长期目标等会持续一段时间的内容，300 字以内。outline 是单独的总纲和分卷计划，按卷保留已确定的关键节点、承接和收卷状态；资料只规划到第 N 卷、又没说全书在那里结束时，在最后写一行「第N卷之后：待定」，不要替作者补结局。没有资料的字段可用空字符串或空数组。`;

// 借设定开新书：定案汇总里会有一节【从原作删掉的】，列的是明确不要的设定，拆条目时要跳过，不然会被当成设定写进去
export const BORROW_BUILD_NOTE = `补充：这本书借用了另一部小说的设定并做了改造。资料里如果有「从原作删掉的」一节，那些是作者明确不要的设定，不要写进任何条目；资料里如果还夹着原作的设定素材，只按定案写。`;

export function proposedEntries(response) {
    // 模型常在 JSON 前后多说一句话或包上代码块，只取第一个 { 到最后一个 } 之间的部分。
    const text = String(response ?? '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    let data;
    try {
        if (start < 0 || end <= start) throw new Error('no json');
        data = JSON.parse(text.slice(start, end + 1));
    } catch {
        throw new Error('模型未返回可读取的世界书结构，请重新生成。');
    }
    if (typeof data?.foundation !== 'string' || !Array.isArray(data.lore) || typeof data.outline !== 'string') {
        throw new Error('生成结果缺少世界书字段，请重新生成。');
    }
    const entries = [];
    if (data.foundation.trim()) entries.push({ title: '核心设定', content: data.foundation.trim(), keys: [], constant: true });
    for (const item of data.lore) {
        if (typeof item?.title !== 'string' || !Array.isArray(item.keywords) || typeof item.content !== 'string') {
            throw new Error('人物或设定条目的格式有误，请重新生成。');
        }
        const title = item.title.trim();
        const content = item.content.trim();
        // 单字关键词几乎每章都会误触发，和定稿、续写时的条目一样丢掉；一个都不剩时退回用条目名
        const keys = [...new Set(item.keywords.filter(key => typeof key === 'string').map(key => key.trim()).filter(key => [...key].length >= 2))];
        if (title === '当前剧情状态' || title === '全书总纲') {
            throw new Error('生成结果把剧情进度或总纲放进了设定条目，请重新生成。');
        }
        if (title && content) entries.push({ title, content, keys: keys.length ? keys : [title], constant: false });
    }
    if (data.outline.trim()) {
        entries.push({ title: OUTLINE_TITLE, content: `${OUTLINE_PREFIX}${data.outline.trim()}`, keys: [OUTLINE_KEY], constant: false });
    }
    if (!entries.length) throw new Error('资料中没有生成可用条目，请补充已经确认的设定或大纲。');
    return entries;
}

export function assertWritingChat(expected, context) {
    const current = activeChat(context);
    if (current.avatar !== expected.avatar || current.chatId !== expected.chatId) {
        throw new Error('写作对话已切换，请在目标对话中重试。');
    }
}

export async function bindBook(getContext, chat, name) {
    const context = getContext();
    assertWritingChat(chat, context);
    context.updateChatMetadata({ [METADATA_KEY]: name });
    await context.saveMetadata();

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
        throw new Error('未能确认对话的世界书绑定已保存。请在「本卷世界书」里检查或重选。');
    }
    document.querySelectorAll('.chat_lorebook_button').forEach(button => button.classList.add('world_set'));
}

export async function createNovelBook(getContext, chat, requestedName, entries) {
    const name = await getSanitizedFilename(requestedName);
    if (!name?.trim()) throw new Error('这个书名无法用于创建世界书，请更换书名。');
    const context = getContext();
    assertWritingChat(chat, context);
    const names = await worldRequest(context, 'list', {});
    const canonical = name.normalize('NFC').toLowerCase();
    if (names.some(item => item.file_id.normalize('NFC').toLowerCase() === canonical)) {
        throw new Error('已有同名世界书。沿用原有作品时可用「本卷世界书」选择它。新作品请换个名称。');
    }
    const data = { entries: {} };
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
export async function nameCurrentChat(getContext, spec) {
    try {
        const context = getContext();
        const character = context.characters[context.characterId];
        const current = context.chatId;
        if (context.groupId || !character || !current || !isDefaultChatName(current)) return '';
        // 先落盘：改名是服务器上复制再删旧文件，防抖中的保存晚到会把旧文件写回来
        await context.saveChat();
        const response = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: context.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: character.avatar }),
        });
        const existing = response.ok ? Object.values(await response.json()).map(item => item?.file_name).filter(Boolean) : [];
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
