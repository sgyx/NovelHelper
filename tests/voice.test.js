import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { COPY_MIN, VOICE_LIMIT, checkVoice, copiedSpans, dropLines, latestSummary, mergeRequest, overlapLines, parseMerge, sampleTexts, sentencesOf, summaryIn } from '../voice.js';
import { sampleMessage } from '../voice-ref.js';

describe('summaryIn / latestSummary', () => {
    test('回复开头有客套话也认得出', () => {
        assert.equal(summaryIn('好的，以下是整理后的小结：\n\n【文风小结】\n叙述贴着主角。\n【文风小结完】\n\n有要改的再说。'), '叙述贴着主角。');
    });

    test('同一条回复里有两版时取后一版', () => {
        assert.equal(summaryIn('【文风小结】\n甲\n【文风小结完】\n改一下：\n【文风小结】\n乙\n【文风小结完】'), '乙');
    });

    test('只有开头没有结尾不算（可能被截断）', () => {
        assert.equal(summaryIn('【文风小结】\n写到一半'), null);
    });

    test('跳过作者的消息：提示词里就写着这两个标记', () => {
        const messages = [
            { text: '【文风小结】\n旧版\n【文风小结完】', user: false },
            { text: '严格按格式：\n【文风小结】\n（正文）\n【文风小结完】', user: true },
        ];
        assert.deepEqual(latestSummary(messages), { text: '旧版', index: 0 });
    });

    test('跳过隐藏的回复，取最后一份', () => {
        const messages = [
            { text: '【文风小结】\n一\n【文风小结完】', user: false },
            { text: '【文风小结】\n二\n【文风小结完】', user: false },
            { text: '【文风小结】\n三\n【文风小结完】', user: false, hidden: true },
        ];
        assert.deepEqual(latestSummary(messages), { text: '二', index: 1 });
    });

    test('没有小结返回 null', () => {
        assert.equal(latestSummary([{ text: '随便聊聊', user: false }]), null);
    });
});

describe('checkVoice', () => {
    test('标出重话、卷号、轨迹词和人物名', () => {
        const result = checkVoice('叙述贴着主角。严禁写内心独白。第三卷以后语气变冷。从生涩到老练。林舟说话短。', { names: ['林舟', '甲'] });
        const reasons = Object.fromEntries(result.items.map(item => [item.sentence, item.reasons]));
        assert.deepEqual(reasons['严禁写内心独白。'], ['重话']);
        assert.ok(reasons['第三卷以后语气变冷。'].includes('卷号'));
        assert.ok(reasons['从生涩到老练。'].includes('变化轨迹'));
        assert.deepEqual(reasons['林舟说话短。'], ['点名人物：林舟']);
        assert.equal(reasons['叙述贴着主角。'], undefined);
    });

    test('一个字的人名不查（太容易误中）', () => {
        assert.equal(checkVoice('甲乙丙丁。', { names: ['甲'] }).items.length, 0);
    });

    test('不查年份', () => {
        assert.equal(checkVoice('一九四〇年的事照史实写。').items.length, 0);
    });

    test('超过上限只标出来', () => {
        const result = checkVoice('字'.repeat(VOICE_LIMIT + 1));
        assert.equal(result.over, true);
        assert.equal(result.count, VOICE_LIMIT + 1);
    });
});

describe('sentencesOf', () => {
    test('按句末标点和换行切，标点留在句尾', () => {
        assert.deepEqual(sentencesOf('甲。乙！\n丙；丁'), ['甲。', '乙！', '丙；', '丁']);
    });
});

describe('overlapLines / dropLines', () => {
    test('说口吻的行和字面重合多的行算疑似重复', () => {
        const write = '主角能力有上限，靠算计赢。\n\n整体文风轻松，带吐槽。\n叙述紧贴主角视角，不跳到别人心里。';
        const voice = '叙述紧贴主角视角，不跳到别人心里；幽默从主角的吐槽里出来。';
        const found = overlapLines(write, voice);
        assert.deepEqual(found.map(item => item.index), [2, 3]);
        assert.equal(found[0].reason, '说的是口吻、文风');
        assert.equal(found[1].reason, '和新文风说的差不多');
    });

    test('删掉勾选的行，其余原样', () => {
        assert.equal(dropLines('一\n二\n三', [1]), '一\n三');
    });
});

describe('sampleTexts / copiedSpans', () => {
    const sample = '城外的河在入冬以后就慢了下来，岸边的芦苇一层压着一层。';
    const inserted = sampleMessage({ title: '参照', samples: [{ text: sample, kind: '叙述描写' }, { text: '“你来了？”他推开门。', kind: '对话' }] });

    test('只从作者插进去的参照消息里取样段原文', () => {
        const texts = sampleTexts([{ text: inserted, user: true }, { text: inserted, user: false }, { text: '随便说说', user: true }]);
        assert.deepEqual(texts, [sample, '“你来了？”他推开门。']);
    });

    test('文风里连着十几个字照抄样段的标出来，整段算一处', () => {
        const spans = copiedSpans(`叙述要像这样：城外的河在入冬以后就慢了下来，岸边的芦苇。短句为主。`, [sample]);
        assert.deepEqual(spans, ['城外的河在入冬以后就慢了下来，岸边的芦苇']);
    });

    test('片段首尾连进来的标点去掉', () => {
        assert.deepEqual(copiedSpans('叙述贴着主角。\n城外的河在入冬以后就慢了下来，岸边的芦苇一层压着一层。', ['远处一笔。\n城外的河在入冬以后就慢了下来，岸边的芦苇一层压着一层。']), ['城外的河在入冬以后就慢了下来，岸边的芦苇一层压着一层']);
    });

    test('不到门槛的重合不算', () => {
        assert.deepEqual(copiedSpans('入冬以后就慢了', [sample]), []);
        assert.ok(COPY_MIN >= 10);
    });
});

describe('mergeRequest / parseMerge', () => {
    const write = '主角能力有上限。\n\n对白多用短句。';

    test('请求里正文要求带行号，空行不列但行号照算', () => {
        const request = JSON.parse(mergeRequest({ old: '', fresh: '短句为主', write }));
        assert.equal(request.现在的文风, '（空）');
        assert.equal(request.本书正文要求, '1｜主角能力有上限。\n3｜对白多用短句。');
    });

    test('读回合并稿、冲突和重复行（换成 0 起下标，越界的丢掉）', () => {
        const raw = '好的。\n〓合并后的文风〓\n叙述贴着主角。\n〓冲突〓\n- 旧：长句多；新：短句多\n〓正文要求里重复的行〓\n3, 9\n【完】';
        assert.deepEqual(parseMerge(raw, write), { merged: '叙述贴着主角。', conflicts: ['旧：长句多；新：短句多'], dups: [2] });
    });

    test('指到空行的行号不算', () => {
        assert.deepEqual(parseMerge('〓合并后的文风〓\n甲\n〓正文要求里重复的行〓\n2', write).dups, []);
        assert.deepEqual(parseMerge('〓合并后的文风〓\n甲\n〓正文要求里重复的行〓\n1', '').dups, []);
    });

    test('写「无」时为空', () => {
        const parsed = parseMerge('〓合并后的文风〓\n甲\n〓冲突〓\n无\n〓正文要求里重复的行〓\n无', write);
        assert.deepEqual(parsed, { merged: '甲', conflicts: [], dups: [] });
    });

    test('没按格式回返回 null，不拿整段回复替换文风', () => {
        assert.equal(parseMerge('我觉得可以这样合并……', write), null);
        assert.equal(parseMerge('〓合并后的文风〓\n\n〓冲突〓\n无', write), null);
    });
});
