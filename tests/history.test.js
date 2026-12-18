import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    journalRecord, planUndo, applyUndo, legacyRange, stateFromHistory, trimHistory, volumeEndLabel, snapshotName,
    isSnapshotName, stamp, snapshotInfo, stripSnapshotInfo, withSnapshotInfo, supersededBy, volumeEndNumbers,
    strayBookLabel, SNAPSHOT_PREFIX, SNAPSHOT_INFO_TITLE, rewriteChoices, rewriteSource, cleanupItems,
} from '../history.js';
import { makeBook, fakeApi } from './fixtures/book.js';

/**
 * 三次定稿的日志：
 * 第5章：状态 S4→S5，改林远 a→b
 * 第6章：状态 S5→S6，改林远 b→c，新建玄铁剑（uid 9）
 * 第7章：状态 S6→S7，改苏晴 x→y
 */
function journal() {
    return [
        journalRecord({ chapter: 5, archivedBefore: 4, stateBefore: 'S4', stateAfter: 'S5', lore: [{ type: 'update', uid: 1, title: '林远', before: 'a', after: 'b' }] }),
        journalRecord({ chapter: 6, archivedBefore: 5, summaryBefore: '旧摘要', stateBefore: 'S5', stateAfter: 'S6', lore: [
            { type: 'update', uid: 1, title: '林远', before: 'b', after: 'c' },
            { type: 'create', uid: 9, title: '玄铁剑', after: '一把剑' },
        ] }),
        journalRecord({ chapter: 7, archivedBefore: 6, stateBefore: 'S6', stateAfter: 'S7', lore: [{ type: 'update', uid: 2, title: '苏晴', before: 'x', after: 'y' }] }),
    ];
}

function currentBook() {
    return makeBook([
        { uid: 0, comment: '当前剧情状态', content: 'S7', constant: true },
        { uid: 1, comment: '林远', content: 'c' },
        { uid: 2, comment: '苏晴', content: 'y' },
        { uid: 9, comment: '玄铁剑', content: '一把剑' },
    ]);
}

describe('journalRecord', () => {
    test('记下撤销需要的全部字段，缺省值规整', () => {
        const record = journalRecord({ chapter: 3, archivedBefore: 2, stateAfter: 'S3', lore: [{ type: 'create', uid: 4, title: '甲', after: 'x', extra: 1 }] });
        assert.equal(record.chapter, 3);
        assert.equal(record.archivedBefore, 2);
        assert.equal(record.summaryBefore, null);
        assert.deepEqual(record.state, { before: null, after: 'S3' });
        assert.deepEqual(record.lore, [{ type: 'create', uid: 4, title: '甲', before: '', after: 'x' }]);
        assert.ok(!Number.isNaN(Date.parse(record.at)));
        assert.deepEqual(journalRecord({ chapter: 1, archivedBefore: 0, stateAfter: '' }).lore, []);
    });
});

describe('planUndo', () => {
    test('酒馆复用了删掉的条目空出来的 uid：两条记录不并成一项，新建的那条照样删掉', () => {
        const records = [
            journalRecord({ chapter: 5, archivedBefore: 4, stateBefore: 'S4', stateAfter: 'S5', lore: [{ type: 'update', uid: 12, title: '黑衣人', before: 'a', after: 'b' }] }),
            journalRecord({ chapter: 6, archivedBefore: 5, stateBefore: 'S5', stateAfter: 'S6', lore: [{ type: 'create', uid: 12, title: '白衣人', after: '新人' }] }),
        ];
        // 黑衣人被作者手动删了，白衣人拿到了同一个 uid
        const book = makeBook([{ uid: 0, comment: '当前剧情状态', content: 'S6', constant: true }, { uid: 12, comment: '白衣人', content: '新人' }]);
        const plan = planUndo(records, 5, book);
        assert.deepEqual(plan.entries.map(entry => [entry.title, entry.action, entry.missing]), [['黑衣人', 'restore', true], ['白衣人', 'delete', false]]);
    });

    test('从第 6 章起撤销：状态回到 S5，林远回到 b，玄铁剑删掉，苏晴回到 x', () => {
        const plan = planUndo(journal(), 6, currentBook());
        assert.equal(plan.first, 1);
        assert.deepEqual(plan.chapters, [6, 7]);
        assert.equal(plan.records.length, 2);
        assert.deepEqual(plan.state, { target: 'S5', current: 'S7', conflict: false, uid: 0 });
        assert.deepEqual(plan.entries, [
            { uid: '1', title: '林远', action: 'restore', target: 'b', current: 'c', conflict: false, missing: false },
            { uid: '9', title: '玄铁剑', action: 'delete', target: '', current: '一把剑', conflict: false, missing: false },
            { uid: '2', title: '苏晴', action: 'restore', target: 'x', current: 'y', conflict: false, missing: false },
        ]);
    });

    test('同一条目多次改动：目标是最早那次之前，预期当前是最后一次之后', () => {
        const plan = planUndo(journal(), 5, currentBook());
        const lin = plan.entries.find(entry => entry.title === '林远');
        assert.equal(lin.target, 'a');
        assert.equal(lin.conflict, false);
        assert.equal(plan.state.target, 'S4');
    });

    test('之后被手动改过的标冲突', () => {
        const book = currentBook();
        book.entries[1].content = '作者改过';
        book.entries[0].content = '作者改过的状态';
        const plan = planUndo(journal(), 6, book);
        assert.equal(plan.entries.find(entry => entry.title === '林远').conflict, true);
        assert.equal(plan.state.conflict, true);
    });

    test('条目不在了：要恢复的标冲突，要删的不用管', () => {
        const book = currentBook();
        delete book.entries[1];
        book.entries[9].comment = '改名的剑';
        const plan = planUndo(journal(), 6, book);
        const lin = plan.entries.find(entry => entry.title === '林远');
        const sword = plan.entries.find(entry => entry.title === '玄铁剑');
        assert.deepEqual([lin.missing, lin.conflict, lin.current], [true, true, null]);
        assert.deepEqual([sword.missing, sword.conflict], [true, false]);
    });

    test('切点按「第一条定稿到 from 或更后的记录」：之后重定稿过更早的章也一起撤销', () => {
        const records = [...journal(), journalRecord({ chapter: 4, archivedBefore: 3, stateBefore: 'S7', stateAfter: 'S4b', lore: [] })];
        const plan = planUndo(records, 6, currentBook());
        assert.deepEqual(plan.chapters, [4, 6, 7]);
        assert.equal(plan.state.target, 'S5');
    });

    test('没有剧情状态条目时 current 为 null；要撤销的记录里没有状态也不算冲突', () => {
        const book = makeBook([{ uid: 1, comment: '林远', content: 'c' }]);
        const plan = planUndo(journal(), 6, book);
        assert.deepEqual(plan.state, { target: 'S5', current: null, conflict: true, uid: null });
        const noState = planUndo([{ chapter: 2, lore: [] }], 1, book);
        assert.deepEqual(noState.state, { target: null, current: null, conflict: false, uid: null });
    });

    test('没有可撤销的记录', () => {
        assert.deepEqual(planUndo(journal(), 8, currentBook()), { first: -1, records: [], chapters: [], state: null, entries: [] });
        assert.equal(planUndo(undefined, 1, currentBook()).first, -1);
    });
});

describe('applyUndo', () => {
    test('按勾选恢复条目、删除新建、倒回剧情状态', () => {
        const book = currentBook();
        const api = fakeApi();
        const plan = planUndo(journal(), 6, book);
        const result = applyUndo(book, plan, { picked: new Set(['1', '9']), restoreState: true }, api);
        assert.deepEqual(result.applied, ['当前剧情状态', '林远', '玄铁剑（删除）']);
        assert.equal(book.entries[0].content, 'S5');
        assert.equal(book.entries[1].content, 'b');
        assert.equal(book.entries[9], undefined);
        assert.equal(book.entries[2].content, 'y', '没勾的不动');
        assert.deepEqual(api.calls.deleted, [9]);
    });

    test('不恢复剧情状态；stateOverride 优先', () => {
        const book = currentBook();
        applyUndo(book, planUndo(journal(), 6, book), { picked: new Set(), restoreState: false }, fakeApi());
        assert.equal(book.entries[0].content, 'S7');
        applyUndo(book, planUndo(journal(), 6, book), { picked: new Set(), restoreState: true, stateOverride: 'AI 倒推的状态' }, fakeApi());
        assert.equal(book.entries[0].content, 'AI 倒推的状态');
    });

    test('目标状态为 null（那时还没有剧情状态）就删掉状态条目', () => {
        const book = currentBook();
        const records = [journalRecord({ chapter: 1, archivedBefore: 0, stateBefore: null, stateAfter: 'S7', lore: [] })];
        const result = applyUndo(book, planUndo(records, 1, book), { picked: new Set(), restoreState: true }, fakeApi());
        assert.deepEqual(result.applied, ['当前剧情状态（删除）']);
        assert.equal(book.entries[0], undefined);
    });

    test('状态条目不在了就跳过；执行前条目被删/改名也跳过', () => {
        const book = currentBook();
        const plan = planUndo(journal(), 6, book);
        delete book.entries[0];
        book.entries[2].comment = '苏晴2';
        const result = applyUndo(book, plan, { picked: new Set(['2']), restoreState: true }, fakeApi());
        assert.deepEqual(result.skipped, ['当前剧情状态（条目不存在）', '苏晴（条目已不存在）']);
    });
});

describe('legacyRange', () => {
    test('没有日志的那一段', () => {
        const volume = { archivedThrough: 7, journal: journal() };
        assert.equal(legacyRange(volume, 5), null, '日志从第5章起连续');
        assert.deepEqual(legacyRange(volume, 2), { from: 2, to: 4 });
        assert.deepEqual(legacyRange({ archivedThrough: 7, journal: [] }, 3), { from: 3, to: 7 });
        assert.equal(legacyRange(volume, 8), null, '还没定稿的章不用倒推');
    });
});

describe('stateFromHistory / trimHistory', () => {
    const history = [
        { content: '截至第3章\n林远在山门。' },
        { content: '截至第二卷第5章\n林远在内门。' },
        { content: '无章号的旧版本' },
        { content: '截至第5章（重定稿）\n林远在后山。' },
    ];

    test('找最近一份「截至第 N 章」的状态', () => {
        assert.equal(stateFromHistory(history, 5), '截至第5章（重定稿）\n林远在后山。');
        assert.equal(stateFromHistory(history, 3), '截至第3章\n林远在山门。');
        assert.equal(stateFromHistory(history, 4), null);
        assert.equal(stateFromHistory(undefined, 1), null);
    });

    test('回退后去掉第 N 章以后的版本，认不出章号的留着', () => {
        assert.deepEqual(trimHistory(history, 4).map(item => item.content.split('\n')[0]), ['截至第3章', '无章号的旧版本']);
        assert.deepEqual(trimHistory(null, 4), []);
    });
});

describe('快照命名', () => {
    test('标签、名字、识别', () => {
        assert.equal(volumeEndLabel(3), '第3卷末');
        assert.equal(volumeEndLabel(0), '开书时');
        assert.equal(snapshotName('半山私语', '第3卷末'), `${SNAPSHOT_PREFIX}半山私语·第3卷末`);
        assert.equal(isSnapshotName('〔快照〕半山私语·开书时'), true);
        assert.equal(isSnapshotName('半山私语'), false);
        assert.equal(isSnapshotName(null), false);
    });

    test('stamp 用本地时间、两位补零', () => {
        assert.equal(stamp(new Date(2026, 0, 5, 3, 7)), '20260105-0307');
    });

    test('volumeEndNumbers：只认本书的卷末快照，从大到小', () => {
        const names = [
            snapshotName('半山私语', '第3卷末'),
            snapshotName('半山私语', '第10卷末'),
            snapshotName('半山私语', '开书时'),
            snapshotName('半山私语', '第三卷末'),
            snapshotName('半山私语', '第0卷末'),
            snapshotName('半山私语2', '第4卷末'),
            snapshotName('别的书', '第5卷末'),
            '半山私语',
        ];
        assert.deepEqual(volumeEndNumbers(names, '半山私语'), [10, 3]);
        assert.deepEqual(volumeEndNumbers([], '半山私语'), []);
    });
});

describe('快照信息条目', () => {
    test('写入、读取、去掉', () => {
        const data = makeBook([{ uid: 0, comment: '林远' }, { uid: 5, comment: '苏晴' }]);
        const meta = { book: '半山私语', volume: 3 };
        const withInfo = withSnapshotInfo(data, meta);
        assert.equal(withInfo.entries[6].comment, SNAPSHOT_INFO_TITLE);
        assert.equal(withInfo.entries[6].disable, true, '停用，不会发给模型');
        assert.deepEqual(snapshotInfo(withInfo), meta);
        assert.equal(Object.keys(data.entries).length, 2, '不改原数据');
        // 再加一次不会出现两条信息条目
        const again = withSnapshotInfo(withInfo, { volume: 4 });
        assert.equal(Object.values(again.entries).filter(entry => entry.comment === SNAPSHOT_INFO_TITLE).length, 1);
        assert.deepEqual(Object.keys(stripSnapshotInfo(withInfo).entries), ['0', '5']);
    });

    test('空书的信息条目 uid 为 0；信息坏了或没有时返回 null', () => {
        assert.ok(withSnapshotInfo({ entries: {} }, {}).entries[0]);
        assert.equal(snapshotInfo(makeBook([{ comment: SNAPSHOT_INFO_TITLE, content: '{坏的' }])), null);
        assert.equal(snapshotInfo(makeBook([])), null);
    });
});

describe('supersededBy', () => {
    const registry = { merges: [{ epoch: 1, from: 3, to: 3 }, { epoch: 2, from: 5, to: null }] };

    test('开卷之后有合并覆盖了这一卷就是旧版', () => {
        assert.deepEqual(supersededBy(registry, { volume: 3, epoch: 0 }), registry.merges[0]);
        assert.equal(supersededBy(registry, { volume: 3, epoch: 1 }), null, '合并之后开的卷不算');
        assert.equal(supersededBy(registry, { volume: 4, epoch: 0 }), null);
    });

    test('to 为空表示改了结局：那一卷往后全部作废', () => {
        assert.deepEqual(supersededBy(registry, { volume: 9, epoch: 1 }), registry.merges[1]);
        assert.deepEqual(supersededBy({ merges: [{ epoch: 1, from: 2 }] }, { volume: 7 }), { epoch: 1, from: 2 });
    });

    test('没有注册表、卷号不是整数时返回 null', () => {
        assert.equal(supersededBy(null, { volume: 3 }), null);
        assert.equal(supersededBy(registry, { volume: null }), null);
        assert.equal(supersededBy({}, { volume: 3 }), null);
    });
});

describe('strayBookLabel', () => {
    const novel = makeBook([{ comment: '当前剧情状态' }]);
    const guide = makeBook([{ comment: '写作规范' }]);

    test('各种会混淆的全局世界书', () => {
        assert.equal(strayBookLabel('〔快照〕半山私语·第3卷末', novel, '半山私语'), '快照，旧时间点的状态');
        assert.equal(strayBookLabel('半山私语·重写第3卷', novel, '半山私语'), '重写工作副本');
        assert.equal(strayBookLabel('半山私语', novel, '半山私语·重写第3卷'), '本书的主世界书，重写时带上会泄露后面各卷');
        assert.equal(strayBookLabel('另一本', novel, '半山私语'), '另一部小说的世界书');
        assert.equal(strayBookLabel('另一本', novel, ''), '小说世界书');
    });

    test('不会混淆的返回空字符串', () => {
        assert.equal(strayBookLabel('写作规范', guide, '半山私语'), '');
        assert.equal(strayBookLabel('半山私语', novel, '半山私语'), '');
        assert.equal(strayBookLabel('', novel, '半山私语'), '');
        assert.equal(strayBookLabel('空书', null, '半山私语'), '');
    });
});

describe('rewriteChoices：重写本卷能选哪几卷', () => {
    test('第 4 卷的对话删了，在第 9 卷对话里也能选第 4 卷', () => {
        const { volumes, preset } = rewriteChoices({ volume: 9, closed: true }, 9);
        assert.deepEqual(volumes, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert.equal(preset, 9);
    });
    test('当前卷还没收卷：不列它（卷内用回退），默认选最后收卷的那卷', () => {
        const { volumes, preset } = rewriteChoices({ volume: 9, closed: false }, 8);
        assert.deepEqual(volumes, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert.equal(preset, 8);
    });
    test('在讨论对话里打开：按世界书算写完几卷', () => {
        assert.deepEqual(rewriteChoices({ role: 'discussion' }, 3), { volumes: [1, 2, 3], preset: 3 });
    });
    test('在已收卷的旧卷对话里打开，默认还是这一卷', () => {
        assert.equal(rewriteChoices({ volume: 4, closed: true }, 9).preset, 4);
    });
    test('世界书算不出卷数时，当前对话收过卷也算', () => {
        assert.deepEqual(rewriteChoices({ volume: 2, closed: true }, 0), { volumes: [1, 2], preset: 2 });
    });
    test('一卷都没收：没得选', () => {
        assert.deepEqual(rewriteChoices({ volume: 1, closed: false }, 0), { volumes: [], preset: null });
        assert.deepEqual(rewriteChoices(null, 0), { volumes: [], preset: null });
    });
});

describe('rewriteSource：原版信息从对话还是快照取', () => {
    const chat = { volume: 4, closed: true, startedThrough: 0, archivedThrough: 30, goal: '原目标', previousEnding: '上卷结尾' };
    test('在第 k 卷自己的对话里：全按对话', () => {
        assert.deepEqual(rewriteSource(4, chat, { startedThrough: 5, lastChapter: 99 }), {
            own: true, startedThrough: 0, startedKnown: true, originalLast: 30, originalGoal: '原目标', previousEnding: '上卷结尾',
        });
    });
    test('在别的卷对话里：章号从第 k 卷末快照取，目标和结尾取不到', () => {
        assert.deepEqual(rewriteSource(4, { ...chat, volume: 9 }, { startedThrough: 0, lastChapter: 28 }), {
            own: false, startedThrough: 0, startedKnown: true, originalLast: 28, originalGoal: '', previousEnding: '',
        });
    });
    test('快照没记起始章号：标出来让作者填，不拿上一卷章数顶', () => {
        const source = rewriteSource(4, { role: 'discussion' }, { lastChapter: 28 });
        assert.equal(source.startedKnown, false);
        assert.equal(source.startedThrough, 0);
        assert.equal(source.originalLast, 28);
    });
    test('没有第 k 卷末快照', () => {
        assert.deepEqual(rewriteSource(4, null, undefined), {
            own: false, startedThrough: 0, startedKnown: false, originalLast: null, originalGoal: '', previousEnding: '',
        });
    });
    test('第 k 卷自己的对话还没收卷，不当作本卷对话', () => {
        assert.equal(rewriteSource(4, { ...chat, closed: false }, null).own, false);
    });
});

describe('cleanupItems：清理快照列哪些、默认勾不勾', () => {
    const names = [
        '剑', '剑·外传', '别的书',
        '〔快照〕剑·开书时', '〔快照〕剑·第1卷末', '〔快照〕剑·第2卷末', '〔快照〕剑·第10卷末',
        '〔快照〕剑·第2卷第3章回退前·20261129-1731', '〔快照〕剑·重写第2卷前·20261129-1739', '〔快照〕剑·体检前1208-1812',
        '剑·重写第2卷', '剑·重写第3卷',
        '〔快照〕剑·外传·第1卷末', '剑·外传·重写第1卷', '〔快照〕别的书·第1卷末',
    ];
    const items = cleanupItems(names, '剑', { stale: new Set(['〔快照〕剑·第10卷末']), inUse: new Set(['剑·重写第3卷']) });
    const byName = new Map(items.map(item => [item.name, item]));

    test('只列这本书的：名字相近的《剑·外传》的快照和副本不算', () => {
        assert.equal(items.length, 9);
        assert.ok(!byName.has('〔快照〕剑·外传·第1卷末'));
        assert.ok(!byName.has('剑·外传·重写第1卷'));
        assert.ok(!byName.has('〔快照〕别的书·第1卷末'));
        assert.ok(!byName.has('剑'));
    });
    test('一次性备份默认勾，卷末和开书时默认不勾', () => {
        assert.equal(byName.get('〔快照〕剑·第2卷第3章回退前·20261129-1731').checked, true);
        assert.equal(byName.get('〔快照〕剑·重写第2卷前·20261129-1739').kind, 'oneOff');
        assert.equal(byName.get('〔快照〕剑·体检前1208-1812').checked, true);
        assert.equal(byName.get('〔快照〕剑·第1卷末').checked, false);
        assert.match(byName.get('〔快照〕剑·第1卷末').note, /重写第 2 卷/);
        assert.equal(byName.get('〔快照〕剑·开书时').checked, false);
    });
    test('作废的卷末快照默认勾', () => {
        assert.equal(byName.get('〔快照〕剑·第10卷末').kind, 'stale');
        assert.equal(byName.get('〔快照〕剑·第10卷末').checked, true);
    });
    test('「重写第2卷前」是一次性备份，不是工作副本；有对话在用的副本锁住', () => {
        assert.equal(byName.get('剑·重写第2卷').kind, 'work');
        assert.equal(byName.get('剑·重写第2卷').checked, true);
        assert.deepEqual([byName.get('剑·重写第3卷').checked, byName.get('剑·重写第3卷').locked], [false, true]);
    });
    test('排序：一次性备份、副本、作废、卷末（按卷号）、开书时', () => {
        assert.deepEqual(items.map(item => item.kind), ['oneOff', 'oneOff', 'oneOff', 'work', 'work', 'stale', 'volumeEnd', 'volumeEnd', 'start']);
        assert.deepEqual(items.filter(item => item.kind === 'volumeEnd').map(item => item.name), ['〔快照〕剑·第1卷末', '〔快照〕剑·第2卷末']);
    });
    test('清理《剑·外传》时也不会带上《剑》的', () => {
        assert.deepEqual(cleanupItems(names, '剑·外传').map(item => item.name), ['剑·外传·重写第1卷', '〔快照〕剑·外传·第1卷末']);
    });
});
