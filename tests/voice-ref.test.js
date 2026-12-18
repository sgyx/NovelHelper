import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BATCH_CHARS, SAMPLE_MAX, SAMPLE_MIN, calibrationMessage, compareStats, features, frequentGrams, nameMatcher, relativeKinds, volumeGrams, paragraphs, pickSamples, readSegmentChars, readSegments, refStats, sampleAt, sampleKind, sampleMessage, statsText } from '../voice-ref.js';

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

    test('常用词和指定排除的人名不算', () => {
        const text = Array.from({ length: 10 }, () => '林舟，觉得，自己，拔刀。').join('\n');
        const grams = frequentGrams(text, { exclude: ['林舟'] }).map(item => item.gram);
        assert.ok(!grams.some(gram => gram.includes('林舟') || gram === '觉得' || gram === '自己'), grams.join('、'));
        assert.ok(grams.includes('拔刀'));
    });

    test('含虚词的片段不算', () => {
        const grams = frequentGrams(Array.from({ length: 10 }, () => '他的手。').join('\n')).map(item => item.gram);
        assert.ok(!grams.some(gram => gram.includes('的')));
    });
});

describe('relativeKinds', () => {
    test('和同一本书的别的段落比：叹号多的书不会每段都算情绪', () => {
        const shout = '他冲进门！“快走！”“去哪？！”“别问了！”';
        const calm = '他把门关上，坐下来，慢慢喝茶，窗外的雨一直没有停。';
        const texts = [...Array.from({ length: 8 }, () => `${shout}\n${calm}`), `${shout}${shout}${shout}`];
        const kinds = relativeKinds(texts);
        assert.ok(kinds.filter(kind => kind === '情绪').length <= 3, kinds.join(','));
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

describe('校准：compareStats / calibrationMessage', () => {
    const current = refStats(narration);
    test('有参照书和基线时三列并排，缺的不出列', () => {
        const all = compareStats({ current, reference: { title: '参照', stats: { ...current, sentence: 99 } }, baseline: { stats: { ...current, sentence: 7 } } });
        assert.match(all.split('\n')[0], /^平均句长：本书这几章 \d+字｜参照书《参照》 99字｜第一次校准时 7字$/);
        const only = compareStats({ current });
        assert.ok(!only.includes('参照书') && !only.includes('第一次校准'));
    });

    test('第一次校准写明记为基线，正文按章附上，末尾接对照正文', () => {
        const text = calibrationMessage({ label: '第1卷 第3～4章', chapters: [{ title: '第3章 甲', text: '正文三' }, { title: '第4章 乙', text: '正文四' }], comparison: '平均句长：……', firstTime: true, contrast: '【文风·对照正文】' });
        assert.match(text, /^【本书最近几章】第1卷 第3～4章，/);
        assert.match(text, /【第3章 甲】\n正文三/);
        assert.match(text, /这是第一次校准：这几章的数记为基线/);
        assert.ok(text.endsWith('【文风·对照正文】'));
    });
});

describe('模型通读：readSegments / readSegmentChars', () => {
    const book = Array.from({ length: 4000 }, (_, index) => `第${index}段，${narration}`).join('\n');

    test('均匀取 count 段，在段落边界截，不重叠', () => {
        const segments = readSegments(book, { count: 5, size: 3000 });
        assert.equal(segments.length, 5);
        for (const [index, item] of segments.entries()) {
            assert.ok(item.start === 0 || book[item.start - 1] === '\n');
            // 最后一段可能碰到范围末尾，短一点
            assert.ok((item.end - item.start >= 3000 || item.end === book.length) && item.end - item.start < 3200);
            if (index) assert.ok(item.start >= segments[index - 1].end);
        }
        assert.ok(segments.at(-1).end > book.length * 0.9, '最后一段在范围末尾附近');
    });

    test('范围小于段数乘段长时整个范围首尾相接切完', () => {
        const segments = readSegments(book, { start: 0, end: 10000, count: 6, size: 3000 });
        assert.equal(segments[0].start, 0);
        assert.equal(segments.at(-1).end, 10000);
        for (let index = 1; index < segments.length; index++) assert.equal(segments[index].start, segments[index - 1].end);
    });

    test('段长按记过的上限取一半，没记过按 2 万字', () => {
        assert.equal(readSegmentChars(0), 20000);
        assert.equal(readSegmentChars(30000), 15000);
        assert.equal(readSegmentChars(1000000), 40000);
    });

    test('插入的消息可以带通读笔记', () => {
        assert.match(sampleMessage({ title: '参照', samples: [], notes: '叙述贴得很近。' }), /【通读笔记】[^\n]*\n叙述贴得很近。/);
    });
});

describe('volumeGrams', () => {
    test('本卷高频词串去掉本书人名', () => {
        const texts = Array.from({ length: 6 }, () => '林舟，拉开车门。林舟，锁上保险柜。');
        const grams = volumeGrams(texts, ['林舟']).map(item => item.gram);
        assert.ok(grams.includes('拉开车门') && grams.includes('锁上保险柜'));
        assert.ok(!grams.some(gram => gram.includes('林舟')));
    });

    test('人名后面紧接的字不留半截', () => {
        const grams = volumeGrams(Array.from({ length: 6 }, () => '林舟站在山门前。'), ['林舟']).map(item => item.gram);
        assert.ok(!grams.some(gram => gram.startsWith('舟')), grams.join('、'));
    });
});

describe('nameMatcher', () => {
    test('和逐个 includes 判断的结果完全一致（含生僻字的代理对、长人名、一字之差）', () => {
        const names = ['林舟', '苏晴', '林舟舟', '萧炎', '药老', '青衣绛鳞王', '𠮷田', '纳兰嫣然', '云韵', '美杜莎女王陛下'];
        const match = nameMatcher(names);
        const chars = [...'林舟苏晴萧炎药老青衣绛鳞王𠮷田纳兰嫣然云韵美杜莎女陛下山门前站'];
        let seed = 7;
        const pick = () => chars[(seed = (seed * 1103515245 + 12345) % 2147483648) % chars.length];
        for (let i = 0; i < 5000; i++) {
            const key = Array.from({ length: 2 + (i % 3) }, pick).join('');
            const expected = names.some(name => name.includes(key) || key.includes(name));
            assert.equal(match(key), expected, key);
        }
    });

    test('没有人名时一律不算', () => {
        assert.equal(nameMatcher([])('林舟'), false);
    });
});

// 1.27.2 提速前的 features 原写法（每两段引号之间都把整段重新拆一遍），留作对照
describe('features：和原写法一致', () => {
    const QUOTE_OPEN = '“「『"';
    const QUOTE_CLOSE = '”」』"';
    const SENTENCE_END = '。！？!?…';
    const chars = text => [...String(text ?? '')];
    function sentenceLengths(text) {
        const lengths = [];
        let current = 0;
        let ended = false;
        for (const char of String(text ?? '')) {
            if (/\s/.test(char)) continue;
            if (SENTENCE_END.includes(char)) {
                ended = true;
                continue;
            }
            if (ended && current) {
                lengths.push(current);
                current = 0;
            }
            ended = false;
            if (!QUOTE_OPEN.includes(char) && !QUOTE_CLOSE.includes(char)) current += 1;
        }
        if (current) lengths.push(current);
        return lengths;
    }
    function quotes(paragraph) {
        const found = [];
        let open = -1;
        const list = chars(paragraph);
        list.forEach((char, index) => {
            if (open < 0 && QUOTE_OPEN.includes(char)) open = index;
            else if (open >= 0 && QUOTE_CLOSE.includes(char) && index > open) {
                found.push({ start: open, end: index, text: list.slice(open + 1, index).join('') });
                open = -1;
            }
        });
        return found;
    }
    function oldFeatures(text) {
        const paras = paragraphs(text);
        let total = 0; let dialogue = 0; let lines = 0; let split = 0; let vocative = 0; let tagged = 0; let exclaim = 0; let question = 0; let ellipsis = 0;
        for (const para of paras) {
            const list = chars(para).filter(char => !/\s/.test(char));
            total += list.length;
            for (const char of list) {
                if (char === '！' || char === '!') exclaim += 1;
                else if (char === '？' || char === '?') question += 1;
            }
            ellipsis += (para.match(/…+|\.{3,}/g) ?? []).length;
            const found = quotes(para);
            for (const quote of found) {
                dialogue += chars(quote.text).length;
                lines += 1;
                if (/^[^，,！!？?。…]{2,4}[，,！!]/.test(quote.text.trim()) && !/^[^，,！!]*[吧吗呢啊呀了啦哦嘛][，,！!]/.test(quote.text.trim())) vocative += 1;
            }
            for (let index = 1; index < found.length; index++) {
                const between = chars(para).slice(found[index - 1].end + 1, found[index].start).join('').trim();
                if (between && !/^[，,。]$/.test(between)) split += 1;
            }
            tagged += (para.match(/[说道][：:，,]?\s*[“「『"]/g) ?? []).length;
            tagged += (para.match(/[”」』"][^。！？\n“「『"]{0,6}[说道][。，,：:]/g) ?? []).length;
        }
        const sentences = sentenceLengths(paras.join('\n'));
        return { total, paragraphs: paras.length, dialogue, lines, split, vocative, tagged, exclaim, question, ellipsis, sentences };
    }

    test('随机文本（台词、空白、扩展区汉字和 emoji、很少换行）逐项一致', () => {
        let seed = 11;
        const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const pieces = ['“', '”', '「', '」', '"', '老张，', '你来了？', '他说：', '笑道，', '……', '...', '！', '？', '。', ' ', '\u3000', '\n', '\r\n', '𠀀', '😀', '坐吧，', '茶刚泡好', '\t'];
        for (let round = 0; round < 1500; round++) {
            const text = Array.from({ length: Math.floor(random() * 60) }, () => pieces[Math.floor(random() * pieces.length)]).join('');
            assert.deepEqual(features(text), oldFeatures(text), JSON.stringify(text));
        }
        const long = `${dialoguePara}`.repeat(300);
        assert.deepEqual(features(long), oldFeatures(long));
    });
});
