import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BOOK_RULES_TITLE, applyRules, findRulesEntry, formatRules, keepRules, parseRules, readRules, withPlanRules, writeRulesBlock,
} from '../book-rules.js';
import { isRetired } from '../planning.js';
import { isLoreEntry } from '../lore.js';
import { injectionText } from '../volume.js';

const bookWith = (...entries) => ({ entries: Object.fromEntries(entries.map((entry, uid) => [uid, { uid, ...entry }])) });

describe('parseRules / formatRules', () => {
    test('两栏往返不变', () => {
        const rules = { plan: '每章 3000 字\n每卷一段扮猪吃虎', write: '主角别太强' };
        assert.deepEqual(parseRules(formatRules(rules)), rules);
    });

    test('标记行前后有空格、CRLF 照认', () => {
        assert.deepEqual(parseRules(' 【排纲要求】 \r\n甲\r\n【正文要求】\r\n乙'), { plan: '甲', write: '乙' });
    });

    test('没有标记时整段当排纲要求', () => {
        assert.deepEqual(parseRules('  每章 3000 字  '), { plan: '每章 3000 字', write: '' });
    });

    test('只写了正文要求', () => {
        assert.deepEqual(parseRules(formatRules({ write: '对白短句' })), { plan: '', write: '对白短句' });
    });
});

describe('applyRules', () => {
    test('新建的是停用条目，不常驻、没有关键词', () => {
        const book = bookWith({ comment: '主角', content: '…' });
        assert.equal(applyRules(book, { plan: '甲', write: '' }), 'created');
        const entry = findRulesEntry(book);
        assert.equal(entry.comment, BOOK_RULES_TITLE);
        assert.equal(entry.disable, true);
        assert.equal(entry.constant, false);
        assert.deepEqual(entry.key, []);
        assert.equal(entry.uid, 1);
        assert.deepEqual(readRules(book), { plan: '甲', write: '' });
    });

    test('用传入的 createEntry 建条目（带酒馆默认字段）', () => {
        const book = bookWith();
        const createEntry = (_name, data) => {
            data.entries[7] = { uid: 7, probability: 100 };
            return data.entries[7];
        };
        applyRules(book, { plan: '甲' }, { createEntry });
        assert.equal(book.entries[7].probability, 100);
        assert.equal(book.entries[7].comment, BOOK_RULES_TITLE);
    });

    test('已有条目就改它，并同步原始数据；被人手动启用了也改回停用', () => {
        const book = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ plan: '旧' }), disable: false });
        const synced = [];
        assert.equal(applyRules(book, { plan: '新', write: '乙' }, { syncOriginal: (_b, uid, key, value) => synced.push([uid, key, value]) }), 'updated');
        assert.deepEqual(readRules(book), { plan: '新', write: '乙' });
        assert.equal(book.entries[0].disable, true);
        assert.deepEqual(synced, [[0, 'content', formatRules({ plan: '新', write: '乙' })]]);
        assert.equal(Object.keys(book.entries).length, 1);
    });

    test('内容没变返回 unchanged', () => {
        const book = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ plan: '甲' }), disable: true });
        assert.equal(applyRules(book, { plan: ' 甲 ' }), 'unchanged');
    });

    test('两栏都清空就删掉条目', () => {
        const book = bookWith({ comment: '主角' }, { comment: BOOK_RULES_TITLE, content: '甲', disable: true });
        assert.equal(applyRules(book, { plan: ' ', write: '' }), 'removed');
        assert.equal(findRulesEntry(book), null);
        assert.equal(applyRules(book, {}), 'unchanged');
    });
});

describe('keepRules', () => {
    test('整本替换时保留目标书现在的要求，不用工作副本里的旧版', () => {
        const working = bookWith({ comment: '主角', content: '新' }, { comment: BOOK_RULES_TITLE, content: formatRules({ plan: '快照时的旧要求' }), disable: true });
        const current = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ plan: '现在的要求' }), disable: true });
        const merged = keepRules(working, current);
        assert.deepEqual(readRules(merged), { plan: '现在的要求', write: '' });
        assert.equal(Object.values(merged.entries).filter(entry => entry.comment === BOOK_RULES_TITLE).length, 1);
        assert.equal(readRules(working).plan, '快照时的旧要求', '不改原对象');
    });

    test('目标书没有要求时，工作副本里的也去掉（作者已经清空了）', () => {
        const working = bookWith({ comment: BOOK_RULES_TITLE, content: '旧', disable: true });
        assert.equal(findRulesEntry(keepRules(working, bookWith())), null);
    });
});

describe('withPlanRules', () => {
    const template = '指令说明\n格式\n收章｜\n\n【卷号】\n\n【本卷主线或调整】\n';

    test('插在第一个填写栏之前，带落实到章节卡的说明', () => {
        const text = withPlanRules(template, '每卷一段扮猪吃虎');
        assert.equal(text, `指令说明\n格式\n收章｜\n\n${text.match(/【本书排纲要求】[^\n]*\n每卷一段扮猪吃虎/)[0]}\n\n【卷号】\n\n【本卷主线或调整】\n`);
        assert.match(text, /必达或重场/);
        assert.match(text, /以调整为准/);
    });

    test('没有要求时原样返回', () => {
        assert.equal(withPlanRules(template, '  '), template);
    });

    test('没有填写栏时接在最后', () => {
        assert.match(withPlanRules('只有说明', '甲'), /^只有说明\n\n【本书排纲要求】.*\n甲$/);
    });
});

describe('正文注入', () => {
    const volume = { volume: 2, goal: '', cards: [{ number: 1, title: '入局', must: '进副本', end: '' }], archivedThrough: 0, startedThrough: 0, summaries: {} };

    test('writeRulesBlock 空要求不出任何文字', () => {
        assert.equal(writeRulesBlock(''), '');
        assert.match(writeRulesBlock('主角别太强'), /^【本书正文要求】.*以章节卡和补充为准。\n主角别太强$/);
    });

    test('跟着当前章节卡一起注入', () => {
        const text = injectionText(volume, writeRulesBlock('主角别太强'));
        assert.match(text, /当前章节卡：[\s\S]*【本书正文要求】[\s\S]*主角别太强$/);
    });
});

describe('别的流程不把它当普通条目', () => {
    const entry = { comment: BOOK_RULES_TITLE, content: '甲', disable: true, constant: false, key: [] };

    test('不算退役条目', () => {
        assert.equal(isRetired(entry), false);
        assert.equal(isRetired({ comment: '旧人物', disable: true }), true);
    });

    test('不进人物条目更新', () => {
        assert.equal(isLoreEntry(entry), false);
    });
});
