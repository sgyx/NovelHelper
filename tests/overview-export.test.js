// overview-data.js（只读总览）与 volume-export.js（导出本卷 txt）
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { chapterRows, bookParts, pickVolumeChats } from '../overview-data.js';
import { pickChapters, chapterBody, buildVolumeText, missingNumbers, exportFileName } from '../volume-export.js';
import { VOLUME_KEY } from '../volume.js';
import { FULL_CONTENT_FIELD, SNAPSHOT_INFO_TITLE } from '../history.js';
import { makeBook, novelBook } from './fixtures/book.js';

describe('chapterRows', () => {
    test('已定稿给摘要（没有就退回必达），当前章标出来', () => {
        const volume = { archivedThrough: 2, summaries: { 1: '林远入宗。' }, cards: [
            { number: 1, title: '入门', must: '拜师', scene: '全章5000字' },
            { number: 2, must: '结怨', words: 4000 },
            { number: 3, title: '夜探', must: '潜入藏经阁' },
        ] };
        assert.deepEqual(chapterRows(volume), [
            { number: 1, title: '入门', done: true, current: false, words: 5000, text: '林远入宗。', textKind: 'summary' },
            { number: 2, title: '', done: true, current: false, words: 4000, text: '结怨', textKind: 'must' },
            { number: 3, title: '夜探', done: false, current: true, words: null, text: '潜入藏经阁', textKind: 'must' },
        ]);
    });
});

describe('bookParts', () => {
    test('拆成总纲、前情提要、剧情状态、各卷回顾和其余条目', () => {
        const book = novelBook();
        Object.assign(book.entries, {
            10: { uid: 10, comment: '第2卷回顾', content: '二' },
            11: { uid: 11, comment: '第一卷回顾', content: '一' },
            12: { uid: 12, comment: '第三卷回顾', content: '三', disable: true },
            13: { uid: 13, comment: SNAPSHOT_INFO_TITLE, content: '{}', disable: true },
            14: { uid: 14, comment: '钱长老', content: '一行', [FULL_CONTENT_FIELD]: '完整设定' },
            15: { uid: 15, comment: '', content: '无名' },
        });
        book.entries[5].disable = true;
        const parts = bookParts(book);
        assert.ok(parts.outline.startsWith('第一卷：入门'));
        assert.equal(parts.recap, '林远入宗。');
        assert.equal(parts.state, '截至第5章：林远在外门。');
        assert.deepEqual(parts.reviews.map(item => [item.volume, item.content]), [[1, '一'], [2, '二']]);
        assert.deepEqual(parts.lore.map(item => [item.title, item.status]), [
            ['核心设定', '常驻'], ['林远', '在用'], ['苏晴', '在用'], ['钱长老', '已缩成一行'], ['赵乾', '已停用'],
        ]);
        assert.equal(parts.lore.find(item => item.title === '钱长老').full, '完整设定');
    });

    test('空书', () => {
        assert.deepEqual(bookParts(null), { outline: '', recap: '', state: '', reviews: [], lore: [] });
    });
});

describe('pickVolumeChats', () => {
    const chat = (file, meta, lastMes = 0) => ({ file_name: `${file}.jsonl`, last_mes: lastMes, chat_metadata: { world_info: '书', ...meta } });
    const vol = (volume, archivedThrough, extra = {}) => ({ [VOLUME_KEY]: { volume, archivedThrough, cards: [{ number: 1 }], ...extra } });

    test('每卷挑定稿最多、最近改过的；作废的只在没有别的时才选', () => {
        const chats = [
            chat('第1卷', vol(1, 5), 100),
            chat('第1卷 回退前', vol(1, 9, { rolledBack: { at: 'x' } }), 300),
            chat('第2卷 A', vol(2, 3), 100),
            chat('第2卷 B', vol(2, 3), 200),
            chat('第3卷 旧', vol(3, 4, { epoch: 0 }), 100),
            chat('讨论', vol(4, 0, { role: 'discussion' })),
            chat('别的书', vol(5, 1), 0),
            chat('还没排纲', { [VOLUME_KEY]: { volume: 6, cards: [] } }),
            { file_id: 'x' },
        ];
        chats[6].chat_metadata.world_info = '别的书';
        const result = pickVolumeChats(chats, '书', { merges: [{ epoch: 1, from: 3, to: 3 }] });
        assert.deepEqual(result.map(item => [item.number, item.chat, item.onlyStale, item.others]), [
            [1, '第1卷', false, 1],
            [2, '第2卷 B', false, 1],
            [3, '第3卷 旧', true, 0],
        ]);
    });

    test('不是数组时返回空', () => {
        assert.deepEqual(pickVolumeChats(null, '书', null), []);
    });
});

describe('pickChapters', () => {
    test('每章取最后一版，记版本数；排纲回复不算', () => {
        const messages = [
            { index: 1, text: '第1章｜入门\n必达｜拜师' },
            { index: 2, text: '第1章\n必达｜拜师' },
            { index: 3, text: '第1章 入门\n初稿' },
            { index: 5, text: '第2章 结怨\n正文' },
            { index: 7, text: '## 第1章 入门\n改稿' },
            { index: 8, text: '闲聊' },
        ];
        assert.deepEqual(pickChapters(messages), [
            { number: 1, index: 7, text: '## 第1章 入门\n改稿', versions: 2 },
            { number: 2, index: 5, text: '第2章 结怨\n正文', versions: 1 },
        ]);
    });
});

describe('chapterBody / buildVolumeText', () => {
    test('从标题行开始，去掉 Markdown、结尾分隔线和多余空行', () => {
        const text = '<状态栏>\r\n## **第3章 夜探**\r\n\r\n林远翻墙。   \n\n\n\n苏晴看着。\n\n---\n***\n';
        assert.equal(chapterBody(text), '第3章 夜探\n\n林远翻墙。\n\n苏晴看着。');
    });

    test('只有标题时只返回标题；找不到标题行从第一行开始', () => {
        assert.equal(chapterBody('第3章 夜探'), '第3章 夜探');
        assert.equal(chapterBody('没有标题\n正文'), '没有标题\n\n正文');
    });

    test('章与章之间空两行，结尾一个换行', () => {
        assert.equal(buildVolumeText([{ text: '第1章\n甲' }, { text: '第2章\n乙' }]), '第1章\n\n甲\n\n\n第2章\n\n乙\n');
    });
});

describe('missingNumbers / exportFileName', () => {
    test('起止之间缺的章号', () => {
        assert.deepEqual(missingNumbers([{ number: 3 }, { number: 4 }, { number: 7 }]), [5, 6]);
        assert.deepEqual(missingNumbers([{ number: 3 }]), []);
    });

    test('文件名带卷号和章节范围，非法字符换成下划线', () => {
        assert.equal(exportFileName({ book: '半山私语', volume: 3, chapters: [{ number: 1 }, { number: 30 }] }), '半山私语 第3卷（第1-30章）.txt');
        assert.equal(exportFileName({ book: '半山私语', volume: null, chapters: [{ number: 5 }] }), '半山私语（第5章）.txt');
        assert.equal(exportFileName({ book: '  ', volume: 0, chapters: [] }), '小说.txt');
        assert.equal(exportFileName({ book: 'A/B:C*?"<>|', volume: 1, chapters: [] }), 'A_B_C______ 第1卷.txt');
    });
});
