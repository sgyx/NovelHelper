import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BATCH_CHARS, SAMPLE_MAX, SAMPLE_MIN, features, frequentGrams, paragraphs, pickSamples, refStats, sampleAt, sampleKind, sampleMessage, statsText } from '../voice-ref.js';

const dialoguePara = '“老张，你来了？”他推开门，“坐吧，茶刚泡好。”';
const narration = '城外的河在入冬以后就慢了下来，岸边的芦苇一层压着一层，风从北面的山口灌进来，把远处的炊烟扯成一条细线，像是谁在灰白的天上随手划了一笔。';

describe('features / refStats', () => {
    test('数出台词、称呼开头、中间插动作', () => {
        const f = features(dialoguePara);
        assert.equal(f.lines, 2);
        assert.equal(f.vocative, 1);
        assert.equal(f.split, 1);
        assert.ok(f.dialogue > 0 && f.dialogue < f.total);
    });

    test('「说 / 道」引出的台词算进去', () => {
        assert.equal(features('他笑道：“好。”').tagged, 1);
        assert.equal(features('“好。”他说。').tagged, 1);
    });

    test('统计写成几行，带句长分布和高频词串', () => {
        const text = Array.from({ length: 6 }, () => `${dialoguePara}\n${narration}`).join('\n');
        const stats = refStats(text);
        assert.ok(stats.sentence > 0);
        assert.equal(stats.buckets.reduce((sum, item) => sum + item.percent, 0) >= 99, true);
        const lines = statsText(stats);
        assert.match(lines, /台词占全文 \d+%/);
        assert.match(lines, /高频词串/);
    });

    test('空文本不出错', () => {
        assert.equal(refStats('').chars, 0);
        assert.equal(paragraphs('').length, 0);
    });
});

describe('frequentGrams', () => {
    test('只留最长的那个，不要被它包含的短片段', () => {
        const text = Array.from({ length: 10 }, () => '拉开车门，坐进去。').join('\n');
        const grams = frequentGrams(text).map(item => item.gram);
        assert.ok(grams.includes('拉开车门'));
        assert.ok(!grams.includes('拉开车'));
        assert.ok(!grams.includes('开车门'));
    });

    test('一句长话反复出现时，不列出一串只错开一个字的片段', () => {
        const text = Array.from({ length: 10 }, () => '风从北面山口灌进来。').join('\n');
        const grams = frequentGrams(text).map(item => item.gram);
        assert.deepEqual(grams, ['风从北面山口灌进来']);
    });

    test('含虚词的片段不算', () => {
        const grams = frequentGrams(Array.from({ length: 10 }, () => '他的手。').join('\n')).map(item => item.gram);
        assert.ok(!grams.some(gram => gram.includes('的')));
    });
});

describe('sampleKind', () => {
    test('对话多的算对话，长句叙述算叙述描写', () => {
        assert.equal(sampleKind(Array.from({ length: 5 }, () => '“你去哪？”“城里。”“带上我。”').join('\n')), '对话');
        assert.equal(sampleKind(Array.from({ length: 5 }, () => narration).join('\n')), '叙述描写');
    });
});

describe('pickSamples', () => {
    const book = Array.from({ length: 400 }, (_, index) => (index % 3 ? narration : `${dialoguePara}${dialoguePara}`)).join('\n');

    test('在段落边界截，长度在范围内，前中后都有，总量接近一批', () => {
        const samples = pickSamples(book, { batch: 1 });
        assert.ok(samples.length >= 3);
        for (const sample of samples) {
            assert.ok(sample.start === 0 || book[sample.start - 1] === '\n', '从段首开始');
            const size = sample.text.replace(/\s/g, '').length;
            assert.ok(size >= SAMPLE_MIN / 2 && size <= SAMPLE_MAX + 200, `长度 ${size}`);
        }
        assert.deepEqual([...new Set(samples.map(item => item.zone))].sort(), ['中', '前', '后'].sort());
        const total = samples.reduce((sum, item) => sum + item.text.replace(/\s/g, '').length, 0);
        assert.ok(total >= BATCH_CHARS * 0.6);
    });

    test('换一批时避开插入过的样段', () => {
        const first = pickSamples(book, { batch: 1 });
        const second = pickSamples(book, { batch: 2, avoid: first });
        for (const item of second) assert.ok(!first.some(old => old.start < item.end && item.start < old.end));
    });

    test('只在范围里挑', () => {
        const start = Math.floor(book.length / 2);
        for (const item of pickSamples(book, { start, batch: 3 })) assert.ok(item.start >= start);
    });

    test('按一句原文加一段：从那一句所在的段落开头起', () => {
        const at = book.indexOf('岸边的芦苇', 5000);
        const sample = sampleAt(book, at);
        assert.ok(sample.start <= at && at < sample.end);
        assert.ok(sample.start === 0 || book[sample.start - 1] === '\n');
        assert.equal(sampleAt(book, -1), null);
    });

    test('范围太小返回空', () => {
        assert.deepEqual(pickSamples('短', {}), []);
    });
});

describe('sampleMessage', () => {
    test('写明只看写法，末尾接读参照', () => {
        const text = sampleMessage({ title: '参照', rangeLabel: '第1章～第9章', batch: 2, stats: refStats(narration), samples: [{ text: narration, kind: '叙述描写', where: '前段' }] });
        assert.match(text, /^【参照书】《参照》，第1章～第9章，第 2 批样段/);
        assert.match(text, /不要把它的情节、人物搬进本书/);
        assert.match(text, /【样段1（叙述描写，前段）】/);
        assert.match(text, /【文风·读参照】/);
    });
});
