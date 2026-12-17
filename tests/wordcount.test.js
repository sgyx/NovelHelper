import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseWords, wordsFromScene, cardWords, wordRange, countChars, lengthRule, lengthCheck, expandPrompt, compressPrompt,
} from '../wordcount.js';

describe('parseWords', () => {
    test('各种写法', () => {
        const cases = {
            6000: 6000, '约6000字': 6000, '6千': 6000, '6k': 6000, '6K字': 6000, '0.6万': 6000, '1.2w': 12000,
            六千: 6000, 六千五: 6500, 六千五百: 6500, 两千: 2000, 一万: 10000, 一万二: 12000, 一万二千: 12000,
            六千零五十: 6050, 三千字左右: 3000, '约 4500 字': 4500,
        };
        for (const [text, value] of Object.entries(cases)) assert.equal(parseWords(text), value, text);
    });

    test('不像章节字数的数字（<500 或 >5 万）不认', () => {
        assert.equal(parseWords('300字'), null);
        assert.equal(parseWords('十万字'), null);
        assert.equal(parseWords('60000'), null);
        assert.equal(parseWords('500'), 500);
        assert.equal(parseWords('五万'), 50000);
    });

    test('认不出返回 null', () => {
        assert.equal(parseWords(''), null);
        assert.equal(parseWords('适中'), null);
        assert.equal(parseWords(null), null);
    });

    test('只取第一个数字', () => {
        assert.equal(parseWords('5000-6000字'), 5000);
    });
});

describe('wordsFromScene', () => {
    test('有「全章 / 目标字数 / 合计」字样时取它后面的数', () => {
        assert.equal(wordsFromScene('擂台交手 3000字，全章约6000字'), 6000);
        assert.equal(wordsFromScene('冲突 2000字；过场 1000字；合计：五千字'), 5000);
        assert.equal(wordsFromScene('目标字数 4500 字'), 4500);
    });

    test('只有一个「N字」时就是它；好几个又没说哪个是全章就不认', () => {
        assert.equal(wordsFromScene('山门对峙，约3000字'), 3000);
        assert.equal(wordsFromScene('对峙 2000字，夜谈 1500字'), null);
    });

    test('末尾单独一个数字按字数算；数字后面还有字的不认', () => {
        assert.equal(wordsFromScene('3000'), 3000);
        assert.equal(wordsFromScene('冲突戏 约3000'), 3000);
        assert.equal(wordsFromScene('3000年前的旧事'), null);
        assert.equal(wordsFromScene('第3场'), null);
    });

    test('不合理的数被丢掉', () => {
        assert.equal(wordsFromScene('3字诀'), null);
        assert.equal(wordsFromScene('全章 100 字'), null);
        assert.equal(wordsFromScene(''), null);
        assert.equal(wordsFromScene(undefined), null);
    });
});

describe('cardWords', () => {
    test('words 字段优先，否则从 scene 认', () => {
        assert.equal(cardWords({ words: 5000, scene: '全章8000字' }), 5000);
        assert.equal(cardWords({ words: null, scene: '全章8000字' }), 8000);
        assert.equal(cardWords({ words: 0, scene: '' }), null);
        assert.equal(cardWords({ words: '6000', scene: '' }), null, '字符串的 words 不算');
        assert.equal(cardWords(null), null);
    });
});

describe('wordRange', () => {
    test('上下浮动一成，取整到百', () => {
        assert.deepEqual(wordRange(6000), { low: 5400, high: 6600 });
        assert.deepEqual(wordRange(4500), { low: 4100, high: 5000 });
        assert.deepEqual(wordRange(3333), { low: 3000, high: 3700 });
    });
});

describe('countChars', () => {
    test('不算空白和章号标题；汉字、字母、数字、标点各算一个', () => {
        assert.equal(countChars('第3章 夜探\n\n林远  走了。\nOK 123！'), 11);
    });

    test('Markdown 标题、加粗、分隔线不算', () => {
        assert.equal(countChars('## **第十二章 大比**\n**林远**说：“走。”\n---\n* * *\n> 引用'), 10);
    });

    test('「第二卷第3章」标题也去掉；标题只去第一行', () => {
        assert.equal(countChars('第二卷第3章 归来\n正文\n第4章 不是标题'), 2 + 7);
    });

    test('括号包着的章号标题也去掉', () => {
        assert.equal(countChars('【第1章】初见\n正文'), 2);
    });

    test('第一行太长（超过 40 字）就不当标题', () => {
        const line = `第3章${'字'.repeat(40)}`;
        assert.equal(countChars(line), [...line].length);
    });

    test('前面有空行时找第一行非空的', () => {
        assert.equal(countChars('\n\n第1章\n林远'), 2);
    });

    test('emoji 按一个字算；空文本为 0', () => {
        assert.equal(countChars('😀林'), 2);
        assert.equal(countChars(''), 0);
        assert.equal(countChars(null), 0);
    });
});

describe('lengthRule / lengthCheck', () => {
    test('篇幅要求带上下限', () => {
        const rule = lengthRule(6000);
        assert.ok(rule.startsWith('【篇幅】本章目标约6000字（5400～6600字，不含标题）'));
        assert.ok(rule.includes('也不要超过6600字'));
        // 往长里推只点对白、反应和局面：点了动作过程和环境细节，模型拿走位和写景撑字数
        assert.ok(rule.includes('不靠走位、环境描写和小动作凑字数'));
        assert.ok(!rule.includes('动作过程') && !rule.includes('环境细节'));
        assert.equal(lengthRule(null), '');
        assert.equal(lengthRule(0), '');
    });

    test('偏差超过一成半才 warn；一成以内「在范围内」', () => {
        assert.deepEqual(lengthCheck(6000, 6000), { ratio: 0, over: false, under: false, tone: 'ok', note: '在范围内' });
        assert.equal(lengthCheck(6500, 6000).note, '在范围内');
        assert.equal(lengthCheck(5500, 6000).note, '在范围内');
        assert.equal(lengthCheck(6800, 6000).note, '略多 13%');
        assert.equal(lengthCheck(5200, 6000).note, '略少 13%');
        const over = lengthCheck(7200, 6000);
        assert.deepEqual([over.over, over.tone, over.note], [true, 'warn', '超出 20%']);
        const under = lengthCheck(3000, 6000);
        assert.deepEqual([under.under, under.tone, under.note], [true, 'warn', '少 50%']);
    });

    test('没有目标字数', () => {
        assert.deepEqual(lengthCheck(1234, null), { ratio: null, over: false, under: false, tone: 'ok', note: '大纲没写目标字数' });
    });
});

describe('expandPrompt / compressPrompt', () => {
    test('写明目标、范围和现状', () => {
        const expand = expandPrompt('本章', 3000, 6000);
        assert.ok(expand.startsWith('把上面的本章扩写到约6000字（5400～6600字，现在约3000字）'));
        assert.ok(expand.includes('不新增情节事件'));
        assert.ok(expand.includes('不靠走位、环境描写和小动作凑字数') && !expand.includes('动作过程'));
        const compress = compressPrompt('第3章', 9000, 6000);
        assert.ok(compress.startsWith('把上面的第3章压缩到约6000字（5400～6600字，现在约9000字）'));
        assert.ok(compress.includes('删减顺序：过场和赶路'));
        for (const prompt of [expand, compress]) assert.ok(prompt.endsWith('之后只输出' + (prompt === expand ? '扩写' : '压缩') + '后的完整正文。'));
    });
});

describe('数字写法归一', () => {
    test('千分位逗号和全角数字', () => {
        assert.equal(parseWords('约6,000字'), 6000);
        assert.equal(parseWords('约６０００字'), 6000);
        assert.equal(parseWords('12，500'), 12500);
        assert.equal(wordsFromScene('重场：对峙；全章约 6,000 字'), 6000);
    });
});
