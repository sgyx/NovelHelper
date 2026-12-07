import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    rewindInstructions, buildRewindRequest, parseRewind, volumeReviews, reviewsText, applyRewind, recapInstructions,
} from '../rewind.js';
import { makeBook, fakeApi, novelBook } from './fixtures/book.js';

describe('rewindInstructions / recapInstructions', () => {
    test('按需要求重写前情提要', () => {
        assert.ok(rewindInstructions(800, 500, true).includes('recap：从开篇到目标时间点的全书前情短版'));
        assert.ok(rewindInstructions(800, 500, true).includes('500 字以内'));
        assert.ok(rewindInstructions(800, 500, false).includes('recap 留空字符串。'));
        assert.ok(recapInstructions(600).includes('600 字以内'));
    });
});

describe('buildRewindRequest', () => {
    test('相关条目按作废经过 + 当前状态里提到的找', () => {
        const book = novelBook();
        const { candidates, user } = buildRewindRequest(book, {
            target: '第5章结束', before: '摘要', ending: '', discarded: '第6章：赵乾被林远击败。', state: '苏晴在内门。', recap: '',
        });
        assert.deepEqual(candidates.map(entry => entry.comment).sort(), ['林远', '苏晴', '赵乾'].sort());
        const data = JSON.parse(user);
        assert.equal(data.目标时间点的结尾原文, '（没有）');
        assert.equal(data.当前前情提要, '（没有）');
        assert.deepEqual(data.全部条目名单, ['林远', '苏晴', '赵乾']);
    });

    test('recap 未给时不带前情提要字段', () => {
        const data = JSON.parse(buildRewindRequest(makeBook([]), { target: 't', discarded: 'd' }).user);
        assert.equal('当前前情提要' in data, false);
        assert.equal(data.目标时间点之前的经过, '（没有）');
        assert.equal(data.当前剧情状态, '（没有）');
    });
});

describe('parseRewind', () => {
    const book = novelBook();
    const candidates = [book.entries[3], book.entries[5]];

    test('state / recap / updates / remove', () => {
        const reply = `\`\`\`json
{"state":" 截至第5章：林远在外门。 ","recap":"前情","updates":[{"title":"林远","content":"炼气三层。","reason":"撤掉突破"}],"remove":[{"title":"苏晴","reason":"第6章才登场"}]}
\`\`\``;
        const result = parseRewind(reply, candidates, book);
        assert.equal(result.state, '截至第5章：林远在外门。');
        assert.equal(result.recap, '前情');
        assert.deepEqual(result.changes, [
            { type: 'remove', uid: 4, title: '苏晴', before: '内门师姐，冷面。', content: '', reason: '第6章才登场' },
            { type: 'update', uid: 3, title: '林远', before: '青云宗外门弟子，炼气三层。', content: '炼气三层。', reason: '撤掉突破' },
        ]);
        assert.deepEqual(result.ignored, []);
    });

    test('remove 认整本里的普通条目；updates 只认候选', () => {
        const reply = JSON.stringify({ updates: [{ title: '苏晴', content: 'x' }, { title: '赵乾', content: 'y' }], remove: [{ title: '核心设定' }, { title: '查无此人' }] });
        const result = parseRewind(reply, candidates, book);
        assert.deepEqual(result.changes.map(change => [change.type, change.title]), [['update', '赵乾']]);
        assert.deepEqual(result.ignored, ['核心设定', '查无此人', '苏晴']);
    });

    test('同一条既删又改，以删为准', () => {
        const reply = JSON.stringify({ updates: [{ title: '赵乾', content: '改' }], remove: [{ title: '赵乾' }] });
        const result = parseRewind(reply, candidates, book);
        assert.deepEqual(result.changes.map(change => change.type), ['remove']);
        assert.deepEqual(result.ignored, []);
    });

    test('改写内容为空或没变的不算', () => {
        const reply = JSON.stringify({ updates: [{ title: '赵乾', content: ' 外门恶霸，与林远结怨。 ' }, { title: '林远', content: '' }] });
        assert.deepEqual(parseRewind(reply, candidates, book).changes, []);
    });

    test('state / recap 不是字符串时为空；不是 JSON 报错', () => {
        assert.deepEqual(parseRewind('{"state":null,"recap":1}', candidates, book), { state: '', recap: '', changes: [], ignored: [] });
        assert.throws(() => parseRewind('倒推失败', candidates, book), /模型没有返回可读取的倒推结果/);
    });
});

describe('volumeReviews / reviewsText', () => {
    test('按卷号排好，停用的不要', () => {
        const book = makeBook([
            { comment: '第十卷回顾', content: '十' },
            { comment: '第2卷回顾', content: '二' },
            { comment: '第三卷回顾', content: '三', disable: true },
            { comment: '林远', content: 'x' },
        ]);
        const reviews = volumeReviews(book);
        assert.deepEqual(reviews.map(item => item.volume), [2, 10]);
        assert.equal(reviewsText(reviews), '【第2卷回顾】\n二\n\n【第十卷回顾】\n十');
    });
});

describe('applyRewind', () => {
    test('删除与改写，核对旧正文', () => {
        const book = novelBook();
        const api = fakeApi();
        book.entries[3].content = '作者手改';
        const result = applyRewind(book, [
            { type: 'remove', uid: 4, title: '苏晴', before: '内门师姐，冷面。' },
            { type: 'update', uid: 5, title: '赵乾', before: '外门恶霸，与林远结怨。', content: '外门恶霸。' },
            { type: 'update', uid: 3, title: '林远', before: '青云宗外门弟子，炼气三层。', content: 'x' },
            { type: 'update', uid: 99, title: '没了', before: '', content: 'x' },
        ], api);
        assert.deepEqual(result.applied, ['苏晴（删除）', '赵乾']);
        assert.deepEqual(result.skipped, ['林远（生成后被改过）', '没了（条目已不存在）']);
        assert.equal(book.entries[4], undefined);
        assert.equal(book.entries[5].content, '外门恶霸。');
        assert.deepEqual(api.calls.sync, [[5, 'content', '外门恶霸。']]);
    });
});
