import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { COPY_MIN, VOICE_LIMIT, checkVoice, copiedSpans, dropItems, latestSummary, mergeRequest, overlapItems, parseMerge, requirementItems, sampleTexts, sentencesOf, summaryIn } from '../voice.js';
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

describe('requirementItems / overlapItems / dropItems', () => {
    test('一行一条；一行里连着写了几条编号的按编号拆开', () => {
        const items = requirementItems('1.第三人称。2.史实优先；3、对白短\n\n另起一行的要求');
        assert.deepEqual(items.map(item => item.text), ['1.第三人称。', '2.史实优先；', '3、对白短', '另起一行的要求']);
        assert.deepEqual(items.map(item => item.line), [0, 0, 0, 2]);
    });

    test('句子中间提到的数字不算编号（只有一个编号也不拆）', () => {
        assert.equal(requirementItems('每章 3.5 千字，主角 2 号出场').length, 1);
        assert.equal(requirementItems('1.只有一条').length, 1);
    });

    test('说口吻的条目和字面重合多的条目算疑似重复', () => {
        const write = '1.主角能力有上限，靠算计赢。2.整体文风轻松，带吐槽。3.叙述紧贴主角视角，不跳到别人心里。';
        const voice = '叙述紧贴主角视角，不跳到别人心里；幽默从主角的吐槽里出来。';
        const found = overlapItems(write, voice);
        assert.deepEqual(found.map(item => item.index), [1, 2]);
        assert.equal(found[0].reason, '说的是口吻、叙述方式');
        assert.equal(found[1].reason, '和新文风说的差不多');
    });

    test('删掉勾选的条目，同一行里别的条目和别的行原样', () => {
        const write = '1.甲。2.乙。3.丙。\n另一行';
        assert.equal(dropItems(write, [1]), '1.甲。3.丙。\n另一行');
        assert.equal(dropItems(write, [0, 1, 2]), '另一行');
        assert.equal(dropItems('一\n二\n三', [1]), '一\n三');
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
    const write = '1.主角能力有上限。2.对白多用短句。\n\n别的要求';

    test('请求里正文要求按条目编号', () => {
        const request = JSON.parse(mergeRequest({ old: '', fresh: '短句为主', write }));
        assert.equal(request.现在的文风, '（空）');
        assert.equal(request.本书正文要求, '1｜1.主角能力有上限。\n2｜2.对白多用短句。\n3｜别的要求');
    });

    test('读回合并稿、冲突和重复条目（换成 0 起下标，越界的丢掉）', () => {
        const raw = '好的。\n〓合并后的文风〓\n叙述贴着主角。\n〓冲突〓\n- 旧：长句多；新：短句多\n〓正文要求里重复的条目〓\n2, 9\n【完】';
        assert.deepEqual(parseMerge(raw, write), { merged: '叙述贴着主角。', conflicts: ['旧：长句多；新：短句多'], dups: [1] });
    });

    test('正文要求是空的时候模型说的编号都不算', () => {
        assert.deepEqual(parseMerge('〓合并后的文风〓\n甲\n〓正文要求里重复的条目〓\n1', '').dups, []);
    });

    test('写「无」时为空', () => {
        const parsed = parseMerge('〓合并后的文风〓\n甲\n〓冲突〓\n无\n〓正文要求里重复的条目〓\n无', write);
        assert.deepEqual(parsed, { merged: '甲', conflicts: [], dups: [] });
    });

    test('没按格式回返回 null，不拿整段回复替换文风', () => {
        assert.equal(parseMerge('我觉得可以这样合并……', write), null);
        assert.equal(parseMerge('〓合并后的文风〓\n\n〓冲突〓\n无', write), null);
    });
});

describe('人物说话行', async () => {
    const { splitSpeech, withSpeech, setSpeech } = await import('../voice.js');
    const { buildLoreRequest, parseLoreResponse } = await import('../lore.js');
    const { buildRewindRequest, parseRewind } = await import('../rewind.js');
    const content = '说话：话少，开口就是结论\n对主角：服他，但敢当面顶\n林舟，二十出头，宗门外门弟子。\n称呼：同门叫他小林';
    const book = { entries: { 0: { uid: 0, comment: '林舟', key: ['林舟'], content } } };

    test('拆出说话行，其余原样', () => {
        const { speech, lines, rest } = splitSpeech(content);
        assert.deepEqual(speech, { 说话: '话少，开口就是结论', 对主角: '服他，但敢当面顶' });
        assert.equal(lines.length, 2);
        assert.equal(rest, '林舟，二十出头，宗门外门弟子。\n称呼：同门叫他小林');
    });

    test('拼回时以原来的为准，模型自己写的说话行去掉', () => {
        const merged = withSpeech('说话：模型乱写的\n林舟，已是内门弟子。', splitSpeech(content).lines);
        assert.equal(merged, '说话：话少，开口就是结论\n对主角：服他，但敢当面顶\n林舟，已是内门弟子。');
        assert.equal(withSpeech('原样', []), '原样');
    });

    test('汇总编辑窗写回：按顺序放开头，空着的不写', () => {
        assert.equal(setSpeech(content, { 说话: '新的说法', 对主角: '' }), '说话：新的说法\n林舟，二十出头，宗门外门弟子。\n称呼：同门叫他小林');
    });

    test('定稿：发出去的条目里没有说话行，读回来时拼回，对比里看不出说话行被删', () => {
        const request = JSON.parse(buildLoreRequest(book, '林舟进了内门。', '第3章').user);
        assert.ok(!request.本章涉及的现有条目[0].content.includes('说话：'));
        const { changes } = parseLoreResponse(JSON.stringify({ updates: [{ title: '林舟', content: '林舟，二十出头，宗门内门弟子。\n称呼：同门叫他小林' }] }), buildLoreRequest(book, '林舟进了内门。', '第3章').candidates, book);
        assert.ok(changes[0].content.startsWith('说话：话少，开口就是结论\n对主角：服他，但敢当面顶\n'));
        assert.ok(changes[0].content.includes('内门弟子'));
    });

    test('AI 倒推同样拆、拼', () => {
        const built = buildRewindRequest(book, { target: '第2章末', before: '', ending: '', discarded: '林舟进了内门', state: '' });
        assert.ok(!JSON.parse(built.user).相关条目[0].content.includes('对主角：'));
        const { changes } = parseRewind(JSON.stringify({ state: '', updates: [{ title: '林舟', content: '林舟，二十出头，宗门外门弟子。' }] }), built.candidates, book);
        assert.ok(changes[0].content.startsWith('说话：话少'));
    });

    test('没有说话行的条目，发出去和读回来都不变', () => {
        const plain = { entries: { 0: { uid: 0, comment: '林舟', key: ['林舟'], content: '林舟，外门弟子。' } } };
        const { changes } = parseLoreResponse(JSON.stringify({ updates: [{ title: '林舟', content: '林舟，内门弟子。' }] }), buildLoreRequest(plain, '林舟', '第1章').candidates, plain);
        assert.equal(changes[0].content, '林舟，内门弟子。');
    });
});

// 1.27.2 提速前的 copiedSpans 原写法，留作对照：加了「相邻两字」预筛和样段缓存，结果必须一样
describe('copiedSpans：和原写法一致', () => {
    function oldCopiedSpans(voice, sources, min = COPY_MIN) {
        const chars = [...String(voice ?? '').replace(/\s/g, '')];
        const pool = sources.map(text => String(text ?? '').replace(/\s/g, '')).filter(Boolean);
        if (!pool.length || chars.length < min) return [];
        const spans = [];
        let index = 0;
        while (index + min <= chars.length) {
            const seed = chars.slice(index, index + min).join('');
            const hit = pool.find(text => text.includes(seed));
            if (!hit) {
                index += 1;
                continue;
            }
            let end = index + min;
            while (end < chars.length && hit.includes(chars.slice(index, end + 1).join(''))) end += 1;
            const span = chars.slice(index, end).join('').replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
            if ([...span].length >= min) spans.push(span);
            index = end;
        }
        return spans;
    }

    test('随机文风和样段（小字表、重复多、扩展区汉字和孤立代理项），样段换来换去', () => {
        let seed = 5;
        const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const alphabet = ['城', '河', '冬', '慢', '。', '，', ' ', '\n', '𠀀', '\uD840', '\uDC00', '芦'];
        const make = length => Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join('');
        let sources = [make(80), make(40)];
        for (let round = 0; round < 1500; round++) {
            if (round % 7 === 0) sources = Array.from({ length: Math.floor(random() * 4) }, () => make(Math.floor(random() * 120)));
            // 一半的文风从样段里抄一截，保证有命中
            const copied = sources.length && random() < 0.5 ? sources[0].slice(Math.floor(random() * 20), 60) : '';
            const voice = make(Math.floor(random() * 30)) + copied + make(Math.floor(random() * 30));
            for (const min of [2, 4, COPY_MIN]) assert.deepEqual(copiedSpans(voice, sources, min), oldCopiedSpans(voice, sources, min), JSON.stringify([voice, sources, min]));
        }
    });

    test('同一个数组里加了样段，不会用旧的', () => {
        const sources = ['城外的河在入冬以后就慢了下来'];
        const voice = '岸边的芦苇一层压着一层又一层，很好';
        assert.deepEqual(copiedSpans(voice, sources), []);
        sources.push('岸边的芦苇一层压着一层又一层');
        assert.deepEqual(copiedSpans(voice, sources), ['岸边的芦苇一层压着一层又一层']);
        sources[1] = '别的';
        assert.deepEqual(copiedSpans(voice, sources), []);
    });
});
