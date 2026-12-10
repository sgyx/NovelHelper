import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DISCARDED_FLAG, batchSummaries, chapterTexts, emptyVolume, injectionText, nextCard, progressThrough, unfinalized } from '../volume.js';
import { FINALIZE_EVERY, finalizeEvery } from '../settings.js';
import { journalRecord, legacyRange, planUndo } from '../history.js';

const cards = [5, 6, 7, 8].map(number => ({ number, title: '', must: `必达${number}`, end: '' }));

describe('攒章定稿的进度', () => {
    test('写完没定稿的章也算写过：下一张卡从写完的后面算', () => {
        const volume = { ...emptyVolume(), volume: 2, cards, archivedThrough: 4, writtenThrough: 6 };
        assert.equal(progressThrough(volume), 6);
        assert.equal(nextCard(volume).number, 7);
        assert.deepEqual(unfinalized(volume), { from: 5, to: 6 });
        assert.equal(unfinalized({ ...volume, writtenThrough: 4 }), null);
        assert.equal(unfinalized({ ...volume, writtenThrough: 0 }), null, '老数据没有 writtenThrough');
    });

    test('注入里说明哪几章写完还没定稿', () => {
        const text = injectionText({ ...emptyVolume(), volume: 2, cards, archivedThrough: 4, writtenThrough: 6 });
        assert.match(text, /已定稿至第4章。第5～6章已写完、还没定稿/);
        assert.match(text, /章号｜第2卷第7章/);
    });

    test('定稿频率只认列出的选项，默认每章', () => {
        const context = value => ({ extensionSettings: { novelWritingWorkflow: { finalizeEvery: value } } });
        assert.deepEqual(FINALIZE_EVERY, [1, 2, 3, 5]);
        assert.equal(finalizeEvery(context(3)), 3);
        assert.equal(finalizeEvery(context(4)), 1);
        assert.equal(finalizeEvery(context(undefined)), 1);
    });
});

describe('一次定稿多章', () => {
    test('摘要按章拆开；续行接到上一章；范围外的不收', () => {
        assert.deepEqual(batchSummaries('第5章：甲\n- 第六章：乙\n续一句\n第9章：越界', 5, 7), { 5: '甲', 6: '乙\n续一句\n第9章：越界' });
        assert.deepEqual(batchSummaries('没按章写的一整段', 5, 7), { 7: '没按章写的一整段' });
        assert.deepEqual(batchSummaries('', 5, 7), {});
    });

    test('分章摘要加粗、带卷号、列表符号都能拆开', () => {
        assert.deepEqual(batchSummaries('**第5章**：甲\n第二卷第6章：乙\n- 第7章｜丙', 5, 7), { 5: '甲', 6: '乙', 7: '丙' });
        assert.deepEqual(batchSummaries('### 第五章：甲\n**第六章：乙**', 5, 6), { 5: '甲', 6: '乙' });
    });

    test('chapterTexts：不建分支回退时作废的旧章不算', () => {
        const chat = [
            { is_user: false, mes: `第8章 旧\n${'旧'.repeat(300)}`, is_system: true, extra: { [DISCARDED_FLAG]: { toChapter: 6 } } },
            { is_user: false, mes: `第6章 新\n${'新'.repeat(300)}` },
        ];
        assert.deepEqual(chapterTexts(chat, 6, 8).map(item => item.number), [6]);
    });

    test('chapterTexts：后来的回复比已有版本短一半以上时不顶掉正文', () => {
        const body = `第5章 风起\n${'正文'.repeat(300)}`;
        const chat = [
            { is_user: false, mes: body },
            { is_user: true, mes: '这章怎么样' },
            { is_user: false, mes: '第5章 风起\n挺好' },
        ];
        assert.equal(chapterTexts(chat, 5, 5)[0].text, body);
        const rewritten = `第5章 风起\n${'新稿'.repeat(250)}`;
        assert.equal(chapterTexts([...chat, { is_user: false, mes: rewritten }], 5, 5)[0].text, rewritten);
    });

    test('取这几章的正文：同一章取最后一版，隐藏的也算，排卡回复不算', () => {
        const chat = [
            { is_user: true, mes: '写第5章' },
            { mes: '第5章 旧' }, { mes: '第5章 新', is_system: true }, { mes: '第6章 x' }, { mes: '第7章｜卡\n必达｜y' }, { mes: '第4章 早' },
        ];
        assert.deepEqual(chapterTexts(chat, 5, 7), [{ number: 5, text: '第5章 新' }, { number: 6, text: '第6章 x' }]);
    });

    test('提示词：剧情状态写到最后一章，摘要按章分开', async () => {
        const { batchNote } = await import('../finalize.js');
        const note = batchNote({ from: 5, to: 7 });
        assert.match(note, /第5～7章/);
        assert.match(note, /剧情状态写到第7章结束时为止/);
        assert.match(note, /「第N章：摘要」/);
    });
});

describe('回退到一起定稿的那一批中间', async () => {
    const { batchStartFor } = await import('../rollback.js');
    const book = { entries: { 0: { uid: 0, comment: '当前剧情状态', content: 'S7' } } };
    const journal = [
        journalRecord({ chapter: 4, archivedBefore: 3, stateBefore: 'S3', stateAfter: 'S4', lore: [] }),
        journalRecord({ chapter: 7, archivedBefore: 4, stateBefore: 'S4', stateAfter: 'S7', lore: [] }),
    ];

    test('退到第 6 章：世界书整批退回第 5 章之前，第 5 章算写完没定稿', () => {
        const plan = planUndo(journal, 6, book);
        assert.equal(plan.state.target, 'S4');
        assert.equal(batchStartFor(plan, 6), 5);
    });

    test('一起定稿的前几章不算「没有撤销记录」，不用 AI 倒推', () => {
        const volume = { archivedThrough: 7, journal };
        assert.equal(legacyRange(volume, 6), null);
        assert.equal(legacyRange(volume, 5), null);
        assert.deepEqual(legacyRange({ archivedThrough: 7, journal: journal.slice(1) }, 3), { from: 3, to: 4 }, '只有第 5～7 章那批的记录时，第 3、4 章才算没有记录');
        assert.deepEqual(legacyRange({ archivedThrough: 7, journal: [journal[1]] }, 2), { from: 2, to: 4 });
    });

    test('逐章定稿的记录不受影响', () => {
        assert.equal(batchStartFor(planUndo(journal, 4, book), 4), 4);
        assert.equal(batchStartFor(planUndo(journal, 9, book), 9), 9);
    });
});
