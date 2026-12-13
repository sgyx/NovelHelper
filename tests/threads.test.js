import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_ACTIVE, THREADS_TITLE, activeCount, advanceFromCards, applyThreads, findThreadsEntry, formatThreads, isActive, isCold, jsonList,
    lastLabel, mergeThreads, parseLast, parseThreads, planThreadsBlock, readThreads, statusOf, threadsIn, withPlanThreads, writeThreadsBlock,
} from '../threads.js';
import { emptyVolume, injectionText, parseOutline } from '../volume.js';
import { isRetired } from '../planning.js';
import { isLoreEntry } from '../lore.js';

const bookWith = (...entries) => ({ entries: Object.fromEntries(entries.map((entry, uid) => [uid, { uid, ...entry }])) });
const thread = fields => ({ name: '', type: '', people: '', arc: '', status: '进行中', progress: '', last: null, ...fields });

const sample = [
    thread({ name: '主线', type: '主线', people: '沈知微、周屿', arc: '重逢、拆穿、定情', progress: '重逢后互相装作不认识', last: { volume: 4, chapter: 18 } }),
    thread({ name: '唐棠与方寸', type: '感情', people: '唐棠、方寸', arc: '先斗嘴，第七卷在一起', progress: '结成看戏联盟', last: { volume: 2, chapter: 12 } }),
    thread({ name: '顾言', type: '配角', people: '顾言', arc: '表白被拒，第七卷释怀', status: '暂停至第7卷', progress: '表白被拒' }),
    thread({ name: '沈建平', type: '配角', status: '已了结', progress: '第六卷被了断关系' }),
];

describe('parseThreads / formatThreads', () => {
    test('往返不变', () => {
        assert.deepEqual(parseThreads(formatThreads(sample)), sample);
    });

    test('手改的走样写法照认：全角冒号、多余空格、续行、中文卷章号', () => {
        const parsed = parseThreads(' 【唐棠与方寸】 \r\n类型 : 感情\n进度：先斗嘴\n后来结成看戏联盟\n最后推进｜第四卷第十二章\n状态｜搁置到第七卷');
        assert.equal(parsed[0].progress, '先斗嘴\n后来结成看戏联盟');
        assert.deepEqual(parsed[0].last, { volume: 4, chapter: 12 });
        assert.equal(parsed[0].status, '暂停至第7卷');
    });

    test('同名的线只留第一条；没有名字的块丢掉；状态写法归一', () => {
        const parsed = parseThreads('类型｜孤儿字段\n【甲】\n状态｜完结\n【甲】\n状态｜进行中\n【乙】\n状态｜随便写的');
        assert.deepEqual(parsed.map(item => [item.name, item.status]), [['甲', '已了结'], ['乙', '进行中']]);
    });

    test('parseLast / lastLabel', () => {
        assert.deepEqual(parseLast('第2卷第7章'), { volume: 2, chapter: 7 });
        assert.deepEqual(parseLast('第三卷'), { volume: 3, chapter: null });
        assert.equal(parseLast('还没有'), null);
        assert.equal(lastLabel({ volume: 3, chapter: null }), '第3卷');
    });
});

describe('applyThreads', () => {
    test('新建停用条目；再写是更新；清空就删掉', () => {
        const book = bookWith({ comment: '主角', content: '…' });
        assert.equal(applyThreads(book, sample), 'created');
        const entry = findThreadsEntry(book);
        assert.equal(entry.comment, THREADS_TITLE);
        assert.equal(entry.disable, true);
        assert.deepEqual(entry.key, []);
        assert.deepEqual(readThreads(book), sample);
        assert.equal(applyThreads(book, sample), 'unchanged');
        const synced = [];
        assert.equal(applyThreads(book, sample.slice(0, 1), { syncOriginal: (_b, uid, key) => synced.push([uid, key]) }), 'updated');
        assert.deepEqual(synced, [[entry.uid, 'content']]);
        assert.equal(applyThreads(book, []), 'removed');
        assert.equal(findThreadsEntry(book), null);
    });

    test('不算退役条目，也不进人物条目更新', () => {
        const entry = { comment: THREADS_TITLE, content: formatThreads(sample), disable: true, constant: false, key: [] };
        assert.equal(isRetired(entry), false);
        assert.equal(isLoreEntry(entry), false);
    });
});

describe('状态、冷落', () => {
    test('暂停到某卷的线到了那一卷就恢复', () => {
        assert.deepEqual(statusOf(sample[2]), { kind: 'paused', until: 7 });
        assert.equal(isActive(sample[2], 6), false);
        assert.equal(isActive(sample[2], 7), true);
        assert.equal(isActive(sample[3], 9), false);
    });

    test('超过一整卷没推进才算冷落；从没推进过的不算', () => {
        assert.equal(isCold(sample[1], 3), false, '上一卷推进过');
        assert.equal(isCold(sample[1], 4), true, '第二卷之后第三卷没推进，开第四卷时提醒');
        assert.equal(isCold(thread({ name: '新线' }), 9), false);
        assert.equal(isCold(sample[3], 9), false, '了结的不提醒');
    });

    test('进行中的条数', () => {
        assert.equal(activeCount(sample), 2);
        assert.equal(activeCount(sample, 7), 3);
        assert.ok(MAX_ACTIVE >= 6);
    });
});

describe('排纲与写正文', () => {
    test('排纲：已了结的不列，暂停的只列状态，冷落的标出来', () => {
        const block = planThreadsBlock(sample, 4);
        assert.match(block, /^【故事线】/);
        assert.match(block, /- 唐棠与方寸（感情｜唐棠、方寸）：进度：结成看戏联盟；最后推进：第2卷第12章（已超过一卷没推进）；全书走向：先斗嘴/);
        assert.match(block, /- 顾言（配角｜顾言）：暂停至第7卷，本卷不排/);
        assert.doesNotMatch(block, /沈建平/);
        assert.equal(planThreadsBlock([], 4), '');
    });

    test('插在第一个填写栏之前', () => {
        const text = withPlanThreads('说明\n收章｜\n\n【卷号】\n', sample, 4);
        assert.ok(text.indexOf('【故事线】') < text.indexOf('【卷号】'));
        assert.equal(withPlanThreads('说明', [], 4), '说明');
    });

    test('写正文只给卡上线索提到的线的进度，不给全书走向', () => {
        const card = { thread: '唐棠与方寸：第一次斗嘴；顾言：以投资方身份出现' };
        assert.deepEqual(threadsIn(sample, card.thread).map(item => item.name), ['唐棠与方寸', '顾言']);
        const block = writeThreadsBlock(sample, card);
        assert.match(block, /- 唐棠与方寸：结成看戏联盟/);
        assert.doesNotMatch(block, /第七卷在一起/);
        assert.equal(writeThreadsBlock(sample, { thread: '' }), '');
        assert.equal(writeThreadsBlock(sample, undefined), '');
    });

    test('章节卡的线索栏：解析、写「无」当空、注入时带上', () => {
        const parsed = parseOutline('第1章｜入职\n必达｜培训\n收章｜愣住\n线索｜唐棠与方寸：第一次斗嘴\n\n第2章｜空降\n必达｜邮件\n线索｜无');
        assert.equal(parsed.cards[0].thread, '唐棠与方寸：第一次斗嘴');
        assert.equal(parsed.cards[1].thread, '');
        const volume = { ...emptyVolume(), volume: 4, cards: parsed.cards };
        const text = injectionText(volume, writeThreadsBlock(sample, parsed.cards[0]));
        assert.match(text, /线索｜唐棠与方寸：第一次斗嘴/);
        assert.match(text, /【本章涉及的故事线】/);
    });
});

describe('收卷与规划时更新', () => {
    const cards = [
        { number: 1, thread: '唐棠与方寸：斗嘴' },
        { number: 5, thread: '主线；唐棠与方寸：和好' },
        { number: 9, thread: '唐棠与方寸：在一起' },
    ];

    test('按已定稿的卡算最后推进，没定稿的卡不算', () => {
        const { threads, advanced } = advanceFromCards(sample, 5, cards, 6);
        assert.deepEqual(advanced, ['主线', '唐棠与方寸']);
        assert.deepEqual(threads[1].last, { volume: 5, chapter: 5 });
        assert.deepEqual(threads[2].last, null, '没提到的线不动');
        assert.deepEqual(sample[1].last, { volume: 2, chapter: 12 }, '不改原对象');
    });

    test('合并模型的更新：只改给了值的字段；新线追加；allowNew=false 时不收', () => {
        const result = mergeThreads(sample, [
            { name: '唐棠与方寸', progress: '在一起了', status: '' },
            { name: '【林嘉与江以宁】', type: '感情', progress: '一见钟情' },
            { name: '' },
        ]);
        assert.deepEqual(result.changed, ['唐棠与方寸']);
        assert.deepEqual(result.added, ['林嘉与江以宁']);
        assert.equal(result.threads[1].progress, '在一起了');
        assert.equal(result.threads[1].arc, '先斗嘴，第七卷在一起');
        assert.equal(result.threads.at(-1).status, '进行中');
        assert.equal(mergeThreads([], [{ name: '新线' }]).threads[0].progress, '还没开始', '新线没给进度时写「还没开始」');
        const strict = mergeThreads(sample, [{ name: '不存在', progress: 'x' }], { allowNew: false });
        assert.deepEqual(strict.ignored, ['不存在']);
        assert.equal(strict.threads.length, sample.length);
    });

    test('jsonList 跳过前后的话，读不出来报错', () => {
        assert.deepEqual(jsonList('好的\n```json\n{"threads":[{"name":"甲"}]}\n```', 'threads', 'added'), [[{ name: '甲' }], []]);
        assert.throws(() => jsonList('没有 JSON', 'threads'));
    });
});

describe('接到别的流程上', async () => {
    const { proposedEntries } = await import('../book-workflow.js');
    const { parsePlan, planInjection, planExtendInstructions } = await import('../planning.js');

    test('新建世界书：threads 变成停用的故事线条目，进度先写「还没开始」', () => {
        const entries = proposedEntries(JSON.stringify({
            foundation: '核心', lore: [], outline: '## 第一卷', threads: [{ name: '唐棠与方寸', type: '感情', people: '唐棠、方寸', arc: '第七卷在一起', status: '暂停至第4卷' }],
        }));
        const entry = entries.find(item => item.title === THREADS_TITLE);
        assert.equal(entry.disable, true);
        const [parsed] = parseThreads(entry.content);
        assert.equal(parsed.progress, '还没开始');
        assert.equal(parsed.status, '暂停至第4卷');
        assert.equal(proposedEntries(JSON.stringify({ foundation: '核心', lore: [], outline: '' })).some(item => item.title === THREADS_TITLE), false);
    });

    test('规划后续卷：要求输出 threads，进度字段丢掉；讨论注入带上故事线', () => {
        assert.match(planExtendInstructions(3), /5\. threads/);
        const book = bookWith({ comment: THREADS_TITLE, content: formatThreads(sample), disable: true });
        const plan = parsePlan(JSON.stringify({ outline: '新总纲', threads: [{ name: '顾言', status: '进行中', progress: '不该收' }] }), book);
        assert.deepEqual(plan.threads, [{ name: '顾言', status: '进行中' }]);
        assert.match(planInjection(book, 3), /【故事线（各条线走到了哪一步）】\n【主线】/);
    });
});

describe('状态里的否定和「快要」不算了结', () => {
    test('「进行中，还没结束」仍是进行中，保存一次也不会落成已了结', () => {
        for (const status of ['进行中，还没结束', '尚未了结', '未完结', '没有收束', '还没有结束', '不会就此结束', '即将了结', '快要结束了', '接近收束']) {
            assert.equal(statusOf({ status }).kind, 'active', status);
        }
        const [thread] = mergeThreads([], [{ name: '复仇线', status: '进行中，还没结束', progress: '刚开始' }]).threads;
        assert.equal(thread.status, '进行中');
    });

    test('真的了结照认；否定只管紧跟着的那个词', () => {
        for (const status of ['已了结', '结束', '第3卷已完结', '已收束', '没想到就这么结束了']) {
            assert.equal(statusOf({ status }).kind, 'done', status);
        }
        assert.deepEqual(statusOf({ status: '暂停至第5卷，还没结束' }), { kind: 'paused', until: 5 });
        assert.equal(statusOf({ status: '还没暂停' }).kind, 'active');
    });
});
