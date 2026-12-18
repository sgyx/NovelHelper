// 整本书备份的纯逻辑：哪些世界书、哪些对话算这本书的，备份文件长什么样，恢复时会覆盖什么。
// 不碰酒馆接口，方便单独测试；读写文件和发请求在 backup.js。
//
// 一本书的状态散在三处，少一处恢复出来就不完整：
// 1. 世界书：主书、快照（「〔快照〕书名·…」）、重写工作副本（「书名·重写第N卷」）；
// 2. 对话：开书 / 规划讨论、各卷对话（正文在消息里，大纲、撤销记录、进度在对话元数据里）；
// 3. 全局设置里这本书的合并记录（重写合并过哪几卷，决定哪些旧卷对话已作废）。
import { snapshotName, WORK_BOOK_RE } from './history.js';

export const BACKUP_FORMAT = 'novel-helper-book';
// 文件结构变了（不是加字段，而是改了已有字段的含义）才加 1；恢复时遇到比自己新的版本直接拒绝
export const BACKUP_VERSION = 1;

/** 当前对话绑的可能是重写工作副本：备份要以主书为准，否则只备份了副本那一小块。 */
export function baseBookName(name) {
    return String(name ?? '').replace(WORK_BOOK_RE, '');
}

/**
 * 属于这本书的世界书。用「书名·」做前缀判断，「·」不能省：
 * 否则备份《剑》会把《剑来》的快照也带上。
 */
export function relatedBookNames(allNames, book) {
    const snapshotPrefix = snapshotName(book, '');
    return allNames.filter(name => name === book
        || name.startsWith(snapshotPrefix)
        || (WORK_BOOK_RE.test(name) && baseBookName(name) === book));
}

/** 对话列表里绑定了这本书（或它的快照、副本）的对话。chats 是酒馆对话列表接口带元数据的返回。 */
export function relatedChats(chats, bookNames, metadataKey) {
    const names = new Set(bookNames);
    return chats.filter(chat => chat?.file_name && names.has(chat.chat_metadata?.[metadataKey]));
}

/** 对话文件名去掉 .jsonl：酒馆的读写接口都要不带后缀的名字。 */
export function chatFileName(name) {
    return String(name ?? '').replace(/\.jsonl$/i, '');
}

export function buildBackup({ book, character, worldBooks, chats, registry, extensionVersion, exportedAt = new Date().toISOString() }) {
    return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt,
        extensionVersion: extensionVersion || '',
        book,
        character: { name: character?.name ?? '', avatar: character?.avatar ?? '' },
        worldBooks: worldBooks.map(item => ({ name: item.name, data: item.data })),
        chats: chats.map(item => ({ fileName: chatFileName(item.fileName), messages: item.messages })),
        registry: registry ?? { epoch: 0, merges: [] },
    };
}

/** 备份文件名：书名 + 日期，一眼看出是哪本、哪天的。 */
export function backupFileName(book, date = new Date()) {
    const pad = value => String(value).padStart(2, '0');
    const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
    return `${String(book).replace(/[\\/:*?"<>|]/g, '_')}_整本备份_${stamp}.json`;
}

/**
 * 校验并整理读进来的备份。不合格直接抛错，错误信息给作者看：
 * 宁可拒绝，也不要恢复出一半——半本书比没恢复更难收拾。
 */
export function parseBackup(text) {
    let data;
    try {
        data = typeof text === 'string' ? JSON.parse(text) : text;
    } catch {
        throw new Error('这不是有效的备份文件（不是 JSON）。');
    }
    if (data?.format !== BACKUP_FORMAT) throw new Error('这不是「小说写作助手」的整本书备份文件。');
    if (!Number.isInteger(data.version) || data.version < 1) throw new Error('备份文件缺少版本号，可能已损坏。');
    if (data.version > BACKUP_VERSION) throw new Error(`这个备份是更新版本的扩展导出的（格式版本 ${data.version}），请先把扩展更新到最新版再恢复。`);
    const book = String(data.book ?? '').trim();
    if (!book) throw new Error('备份文件里没有书名，可能已损坏。');
    if (!Array.isArray(data.worldBooks) || !data.worldBooks.length) throw new Error('备份文件里没有世界书，可能已损坏。');
    const worldBooks = data.worldBooks.map((item, index) => {
        const name = String(item?.name ?? '').trim();
        if (!name || !item?.data?.entries || typeof item.data.entries !== 'object') throw new Error(`备份里第 ${index + 1} 本世界书已损坏。`);
        return { name, data: item.data };
    });
    if (!worldBooks.some(item => item.name === book)) throw new Error(`备份里没有主世界书「${book}」，可能已损坏。`);
    const chats = (Array.isArray(data.chats) ? data.chats : []).map((item, index) => {
        const fileName = chatFileName(item?.fileName).trim();
        // 酒馆的对话文件第一行是元数据头，没有它酒馆打不开这个对话
        if (!fileName || !Array.isArray(item?.messages) || !item.messages.length || typeof item.messages[0] !== 'object') {
            throw new Error(`备份里第 ${index + 1} 个对话已损坏。`);
        }
        return { fileName, messages: item.messages };
    });
    const registry = {
        epoch: Number.isInteger(data.registry?.epoch) ? data.registry.epoch : 0,
        merges: Array.isArray(data.registry?.merges) ? data.registry.merges : [],
        // 文风记录（1.26.0）：旧备份没有，按空的恢复
        voice: data.registry?.voice && typeof data.registry.voice === 'object' && !Array.isArray(data.registry.voice) ? data.registry.voice : {},
    };
    return {
        book,
        exportedAt: String(data.exportedAt ?? ''),
        extensionVersion: String(data.extensionVersion ?? ''),
        character: { name: String(data.character?.name ?? ''), avatar: String(data.character?.avatar ?? '') },
        worldBooks,
        chats,
        registry,
    };
}

/** 恢复会覆盖哪些现有的世界书和对话。对话按「目标角色下的同名文件」算。名字比较和酒馆一样不分大小写。 */
export function restoreConflicts(backup, existingBookNames, existingChatNames) {
    const lower = list => new Set(list.map(name => String(name).normalize('NFC').toLowerCase()));
    const books = lower(existingBookNames);
    const chats = lower(existingChatNames.map(chatFileName));
    return {
        worldBooks: backup.worldBooks.map(item => item.name).filter(name => books.has(name.normalize('NFC').toLowerCase())),
        chats: backup.chats.map(item => item.fileName).filter(name => chats.has(name.normalize('NFC').toLowerCase())),
    };
}

/** 备份里有多少章正文、多少卷对话，给确认框和导出完成提示用。 */
export function describeBackup(backup) {
    const entries = backup.worldBooks.find(item => item.name === backup.book)?.data?.entries ?? {};
    const messages = backup.chats.reduce((sum, chat) => sum + Math.max(0, chat.messages.length - 1), 0);
    return {
        books: backup.worldBooks.length,
        snapshots: backup.worldBooks.filter(item => item.name !== backup.book).length,
        entries: Object.keys(entries).length,
        chats: backup.chats.length,
        messages,
    };
}
