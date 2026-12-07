// 测试用的世界书假数据与酒馆接口替身。世界书结构对齐酒馆：{ entries: { [uid]: entry } }。
import { OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE, RECAP_TITLE, STATE_TITLE } from './constants.js';

/** entries：[{ comment, content, key, ... }]，uid 按顺序从 0 编（也可以自己给 uid）。 */
export function makeBook(entries = []) {
    const book = { entries: {} };
    entries.forEach((entry, index) => {
        const uid = entry.uid ?? index;
        book.entries[uid] = { uid, key: [], content: '', disable: false, constant: false, ...entry };
    });
    return book;
}

/** 记录调用的 createEntry / syncOriginal / deleteEntry 替身。failCreate 为真时 createEntry 返回 null。 */
export function fakeApi({ failCreate = false } = {}) {
    const calls = { sync: [], deleted: [], created: [] };
    return {
        calls,
        createEntry(name, book) {
            if (failCreate) return null;
            const uid = Math.max(-1, ...Object.keys(book.entries).map(Number)) + 1;
            const entry = { uid, comment: '', content: '', key: [] };
            book.entries[uid] = entry;
            calls.created.push(uid);
            return entry;
        },
        syncOriginal(book, uid, field, value) {
            calls.sync.push([uid, field, value]);
        },
        deleteEntry(book, uid) {
            delete book.entries[uid];
            calls.deleted.push(uid);
        },
    };
}

/** 一本典型的小说世界书：剧情状态、总纲、前情提要、几个人物条目。 */
export function novelBook({ outline = '第一卷：入门\n林远拜入青云宗。\n\n第二卷：大比\n宗门大比。' } = {}) {
    return makeBook([
        { comment: STATE_TITLE, content: '截至第5章：林远在外门。', constant: true },
        { comment: OUTLINE_TITLE, content: `${OUTLINE_PREFIX}${outline}`, key: [OUTLINE_KEY] },
        { comment: RECAP_TITLE, content: '林远入宗。', constant: true },
        { comment: '林远', content: '青云宗外门弟子，炼气三层。', key: ['林远', '林师弟'] },
        { comment: '苏晴', content: '内门师姐，冷面。', key: ['苏晴', '苏师姐'] },
        { comment: '赵乾', content: '外门恶霸，与林远结怨。', key: ['赵乾'] },
        { comment: '核心设定', content: '修炼分炼气、筑基、金丹。', constant: true },
    ]);
}
