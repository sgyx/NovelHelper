import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    splitFailure, splitFailureMessage,
    decode, hashText, findChapters, tailOf, bookInfo, makeChunks, tailStart, isTooLongError, isGenericError, isBlockedError,
    limitRatio, learnCap, chunkCharsForCap, composeChunkBody, seedArchive, splitReply, doubtsOf, composeMaterial,
    parseContinuation, borrowInstructions, composeBorrowMaterial, parseBorrow, leakedNames, borrowMessage,
    MARK_OUTLINE, MARK_ARCHIVE, MIN_CHUNK, DEFAULT_CHUNK, BORROW_CAST, BORROW_STYLE, BORROW_HEAD,
    archiveForChunk,
} from '../chunking.js';

const CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const cn = n => (n <= 10 ? CN[n] : n < 20 ? `十${CN[n - 10]}` : `${CN[Math.floor(n / 10)]}十${CN[n % 10]}`);

/** 造一本 txt：chapters 章，每章若干段，段落长度随章号变化（章与章不等长）。 */
function makeNovel(chapters, { paragraphs = 20, paraLen = 120, prefix = '' } = {}) {
    let text = prefix;
    for (let i = 1; i <= chapters; i++) {
        text += `第${cn(i)}章 风起第${i}回\n`;
        const count = paragraphs + (i % 5) * 3;
        for (let p = 0; p < count; p++) text += `　　${'林远走在山道上，'.repeat(Math.ceil(paraLen / 8)).slice(0, paraLen)}${i}-${p}。\n`;
        text += '\n';
    }
    return text;
}

/** 校验切段的不变量：首尾相接、没有重叠和遗漏、每段不超过上限。 */
function assertChunksCover(text, chunks, size, from = 0) {
    assert.ok(chunks.length > 0);
    assert.equal(chunks[0].start, from);
    assert.equal(chunks.at(-1).end, text.length);
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        assert.equal(chunk.chars, chunk.end - chunk.start);
        assert.ok(chunk.chars <= size, `第${i + 1}段 ${chunk.chars} 字超过 ${size}`);
        if (i) assert.equal(chunk.start, chunks[i - 1].end, '段与段首尾相接');
    }
    assert.equal(chunks.map(chunk => text.slice(chunk.start, chunk.end)).join(''), text.slice(from));
}

describe('decode', () => {
    const sample = '第一章 林远\n正文';

    test('UTF-8', () => {
        assert.deepEqual(decode(new TextEncoder().encode(sample).buffer), { text: sample, charset: 'UTF-8' });
    });

    test('UTF-16LE / BE 的 BOM', () => {
        const le = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(sample, 'utf16le')]);
        assert.deepEqual(decode(le), { text: sample, charset: 'UTF-16LE' });
        const be = Buffer.from(le);
        be[0] = 0xFE; be[1] = 0xFF;
        for (let i = 2; i < be.length; i += 2) [be[i], be[i + 1]] = [le[i + 1], le[i]];
        assert.deepEqual(decode(be), { text: sample, charset: 'UTF-16BE' });
    });

    test('不是合法 UTF-8 时按 GB18030（GBK）读', () => {
        // 「林远」的 GBK 编码
        const gbk = new Uint8Array([0xC1, 0xD6, 0xD4, 0xB6]);
        assert.deepEqual(decode(gbk.buffer), { text: '林远', charset: 'GB18030' });
    });
});

describe('hashText', () => {
    test('稳定、带长度、内容不同结果不同', () => {
        assert.equal(hashText('林远'), hashText('林远'));
        assert.match(hashText('林远'), /^[0-9a-f]+-2$/);
        assert.notEqual(hashText('林远'), hashText('林近'));
        assert.equal(hashText(''), '811c9dc5-0');
    });
});

describe('findChapters', () => {
    test('认中文/全角/阿拉伯章号、序章、番外、Chapter，至少 5 个才算', () => {
        const text = '楔子\n开场白正文\n第一章 入门\n正文\n第２章 结怨\n正文\n  第 3 回 夜探\n正文\nChapter 4 Return\n正文\n番外 苏晴\n正文';
        const chapters = findChapters(text);
        assert.deepEqual(chapters.map(chapter => [chapter.title, chapter.number]), [
            ['楔子', null], ['第一章 入门', 1], ['第２章 结怨', 2], ['第 3 回 夜探', 3], ['Chapter 4 Return', null], ['番外 苏晴', null],
        ]);
        assert.equal(chapters[1].pos, text.indexOf('第一章'));
    });

    test('卷标题单独记卷号', () => {
        const text = '第一卷 风起\n第一章 甲\n第二章 乙\n第二卷 云涌\n第三章 丙\n第四章 丁';
        const chapters = findChapters(text);
        assert.deepEqual(chapters.map(chapter => [chapter.volume, chapter.number]), [[1, null], [null, 1], [null, 2], [2, null], [null, 3], [null, 4]]);
    });

    test('不足 5 个当作没有章节；正文中间的「第三章」和过长的行不算', () => {
        assert.deepEqual(findChapters('第一章\n第二章\n第三章\n第四章'), []);
        const text = `${makeNovel(5)}他想起第三章里的事。\n第六章 ${'长'.repeat(50)}\n`;
        assert.equal(findChapters(text).length, 5);
    });
});

describe('tailOf', () => {
    test('从段落开头截', () => {
        assert.equal(tailOf(`${'前'.repeat(100)}\n${'后'.repeat(25)}`, 30), '后'.repeat(25));
        assert.equal(tailOf('短文本', 30), '短文本');
    });
});

describe('bookInfo', () => {
    test('最后一章、章数、结尾、文风样本取倒数第二章开头', () => {
        const text = makeNovel(12);
        const info = bookInfo(text, { endingChars: 200, sampleChars: 50 });
        assert.equal(info.chars, text.length);
        assert.equal(info.chapterCount, 12);
        assert.equal(info.lastChapterTitle, '第十二章 风起第12回');
        assert.equal(info.lastChapterNumber, 12);
        assert.equal(info.lastVolume, null);
        assert.ok(info.ending.length <= 200);
        assert.ok(text.trimEnd().endsWith(info.ending));
        assert.ok(info.styleSample.startsWith('第十一章 风起第11回'));
        assert.equal([...info.styleSample].length, 50);
    });

    test('有卷标题时记最后一卷', () => {
        const text = `第一卷 风起\n${makeNovel(3)}第二卷 云涌\n${makeNovel(3).replace(/第([一二三])章/g, (_, n) => `第${'四五六'['一二三'.indexOf(n)]}章`)}`;
        const info = bookInfo(text);
        assert.equal(info.lastVolume, 2);
        assert.equal(info.chapterCount, 6);
        assert.equal(info.lastChapterNumber, 6);
    });

    test('认不出章节时退回整书结尾', () => {
        const info = bookInfo('没有章节的短文。\n第二段。');
        assert.equal(info.chapterCount, 0);
        assert.equal(info.lastChapterNumber, null);
        assert.equal(info.lastChapterTitle, '');
        assert.equal(info.ending, '没有章节的短文。\n第二段。');
    });

    test('「第一卷 第三章 标题」这种一行写卷又写章的书也该认出章', () => {
        let text = '';
        for (let i = 1; i <= 6; i++) text += `第一卷 第${cn(i)}章 标题${i}\n正文${i}。\n`;
        const info = bookInfo(text);
        assert.equal(info.chapterCount, 6);
        assert.equal(info.lastChapterNumber, 6);
    });
});

describe('makeChunks', () => {
    test('短书一段', () => {
        const text = makeNovel(6);
        const chunks = makeChunks(text, 100000);
        assert.equal(chunks.length, 1);
        assert.deepEqual(chunks[0], { idx: 1, start: 0, end: text.length, chars: text.length, range: '第一章 风起第1回 ～ 第六章 风起第6回', status: 'pending' });
        // 认不出章节（不足 5 章）时 range 按字数写
        assert.equal(makeChunks(makeNovel(3), 100000)[0].range, `第 0～${makeNovel(3).length} 字`);
    });

    test('不丢字、不重复、每段不超过上限（多种段长）', () => {
        const text = makeNovel(40);
        for (const size of [5000, 8000, 13000, 30000, text.length - 1]) assertChunksCover(text, makeChunks(text, size), size);
    });

    test('尽量切在章节标题前', () => {
        const text = makeNovel(40);
        const positions = new Set(findChapters(text).map(chapter => chapter.pos));
        const chunks = makeChunks(text, 10000);
        for (const chunk of chunks.slice(1)) assert.ok(positions.has(chunk.start), `从 ${chunk.start} 开始，不在章节标题处`);
        assert.ok(chunks.every(chunk => text.slice(chunk.start).startsWith('第')));
    });

    test('章节短时各段大小接近', () => {
        const text = makeNovel(200, { paragraphs: 2, paraLen: 100 });
        const chunks = makeChunks(text, 12000);
        assertChunksCover(text, chunks, 12000);
        const sizes = chunks.map(chunk => chunk.chars);
        assert.ok(Math.min(...sizes) > Math.max(...sizes) * 0.85, sizes.join(','));
    });

    test('章节长时受章节粒度限制，但每段不少于上限的四分之一', () => {
        const text = makeNovel(40);
        const sizes = makeChunks(text, 10000).map(chunk => chunk.chars);
        assert.ok(Math.min(...sizes) >= 2500, sizes.join(','));
    });

    test('一章就超过上限时退而切在换行处', () => {
        const text = makeNovel(5, { paragraphs: 200 });
        const chunks = makeChunks(text, 6000);
        assertChunksCover(text, chunks, 6000);
        for (const chunk of chunks.slice(1)) assert.equal(text[chunk.start - 1], '\n');
    });

    test('没有换行时硬切', () => {
        const text = '字'.repeat(25000);
        const chunks = makeChunks(text, 10000);
        assertChunksCover(text, chunks, 10000);
        assert.equal(chunks[0].range, '第 0～1.0万 字');
    });

    test('从中间开始、自定义起始序号', () => {
        const text = makeNovel(30);
        const from = findChapters(text)[10].pos;
        const chunks = makeChunks(text, 8000, from, 4);
        assertChunksCover(text, chunks, 8000, from);
        assert.equal(chunks[0].idx, 4);
        assert.ok(chunks[0].range.startsWith('第十一章'));
    });

    test('只有空白的段不算一段（但位置照样往后走）', () => {
        const text = `${'字'.repeat(9000)}\n${' '.repeat(9000)}`;
        const chunks = makeChunks(text, 9500);
        assert.equal(chunks.length, 1);
        assert.equal(chunks[0].end, 9001);
    });

    test('空文本没有段', () => {
        assert.deepEqual(makeChunks('', 1000), []);
    });
});

describe('tailStart', () => {
    test('倒数第 n 章的标题处；章数不够从第一章起', () => {
        const text = makeNovel(10);
        const chapters = findChapters(text);
        assert.equal(tailStart(text, 3), chapters[7].pos);
        assert.equal(tailStart(text, 99), chapters[0].pos);
    });

    test('认不出章节时退回最后 6 万字', () => {
        const text = '字'.repeat(70000);
        assert.equal(tailStart(text, 3), 70000 - DEFAULT_CHUNK);
        assert.equal(tailStart('短', 3), 0);
    });
});

describe('报错识别', () => {
    test('超长报错', () => {
        for (const message of [
            "This model's maximum context length is 128000 tokens. However, your messages resulted in 150000 tokens.",
            'Request too large for gpt-4o',
            'input token count exceeds the maximum number of tokens allowed',
            'Error 413',
            '请求内容过长',
            '超出上下文长度限制',
        ]) assert.equal(isTooLongError(message), true, message);
    });

    test('限流、配额、输出长度不算超长', () => {
        for (const message of ['Rate limit reached: tokens per min exceeded', 'You exceeded your current quota', 'max_tokens is too large', '429 Too Many Requests: token limit', '', null]) {
            assert.equal(isTooLongError(message), false, String(message));
        }
    });

    test('只有 HTTP 状态文字的报错', () => {
        assert.equal(isGenericError('Bad Request'), true);
        assert.equal(isGenericError('生成失败：Bad Request'), true);
        assert.equal(isGenericError('500'), true);
        assert.equal(isGenericError('上游返回 413 错误'), true);
        assert.equal(isGenericError('Invalid API key'), false);
        assert.equal(isGenericError(undefined), false);
    });

    test('内容拦截', () => {
        assert.equal(isBlockedError('Candidate was blocked due to PROHIBITED_CONTENT'), true);
        assert.equal(isBlockedError('finishReason: RECITATION'), true);
        assert.equal(isBlockedError('内容被拦截'), true);
        assert.equal(isBlockedError('Invalid API key provided'), false);
        assert.equal(isBlockedError(''), false);
    });
});

describe('limitRatio / learnCap / chunkCharsForCap', () => {
    test('从报错里读上限/实际', () => {
        assert.equal(limitRatio("maximum context length is 128000 tokens. However, your messages resulted in 160000 tokens."), 0.8);
        assert.equal(limitRatio('prompt is too long: 210,000 tokens > 200,000 maximum'), 200000 / 210000);
        assert.equal(limitRatio('too long'), null);
        assert.equal(limitRatio('only 150000'), null);
        assert.equal(limitRatio('100000 and 5000'), null, '差太多的不算');
    });

    test('不到 5 万字的请求被拒不记', () => {
        const entry = { cap: 0, ok: 0 };
        assert.equal(learnCap(entry, 40000, 'too long'), 0);
        assert.deepEqual(entry, { cap: 0, ok: 0 });
    });

    test('读得出比例时按比例打九折记', () => {
        const entry = { cap: 0, ok: 0 };
        const cap = learnCap(entry, 100000, 'maximum context length is 128000 tokens, you requested 160000 tokens');
        assert.equal(cap, 72000);
        assert.deepEqual(entry, { cap: 72000, ok: 0, learned: true });
    });

    test('读不出比例时按 6 成记；不低于 3 万、不低于成功过的一半；只往小里记', () => {
        assert.equal(learnCap({ cap: 0, ok: 0 }, 60000, 'Bad Request'), 36000);
        assert.equal(learnCap({ cap: 0, ok: 0 }, 50000, 'Bad Request'), 30000);
        assert.equal(learnCap({ cap: 0, ok: 90000 }, 100000, 'Bad Request'), 90000);
        assert.equal(learnCap({ cap: 40000, ok: 0 }, 100000, 'Bad Request'), 40000);
    });

    test('上限换算成每段字数：留三成给档案', () => {
        assert.equal(chunkCharsForCap(0), DEFAULT_CHUNK);
        assert.equal(chunkCharsForCap(100000), 70000);
        assert.equal(chunkCharsForCap(1000), 7000, '太小的上限按 1 万算');
        assert.ok(chunkCharsForCap(1) >= MIN_CHUNK);
    });
});

describe('composeChunkBody / seedArchive', () => {
    test('档案在前、正文在后', () => {
        const body = composeChunkBody('半山私语', { idx: 2, range: '第十章 ～ 第二十章' }, 5, '正文……', '档案内容');
        assert.equal(body, '《半山私语》\n\n【档案：本书到上一部分为止的情况】\n\n档案内容\n\n【正文：第 2/5 部分（第十章 ～ 第二十章）】\n\n正文……');
        assert.ok(composeChunkBody('书', { idx: 1, range: 'r' }, 1, 't', '').includes('（这是第一部分，还没有档案）'));
    });

    test('方式 B 的起始档案', () => {
        assert.equal(seedArchive(''), '');
        assert.ok(seedArchive('全书大纲').endsWith('\n\n全书大纲'));
    });
});

describe('splitReply', () => {
    const outline = '第十一章：林远下山，遇到魔教圣女。'.repeat(3);
    const archive = '一、梗概……\n四、未回收的伏笔：玉佩来历。';

    test('标准顺序：大纲在前、档案在后', () => {
        assert.deepEqual(splitReply(`${MARK_OUTLINE}\n${outline}\n\n${MARK_ARCHIVE}\n${archive}\n【完】`), { outline, archive: `${archive}\n【完】` });
    });

    test('顺序反过来也行；标记前后有装饰也认', () => {
        const reply = `## ${MARK_ARCHIVE}\n${archive}\n\n**〓 本段大纲 〓**\n${outline}`;
        assert.deepEqual(splitReply(reply), { outline: `${outline}`, archive });
    });

    test('没写大纲标记时，档案标记之前的都是大纲', () => {
        assert.deepEqual(splitReply(`${outline}\n${MARK_ARCHIVE}\n${archive}`), { outline, archive });
    });

    test('标记出现多次取最后一次（模型先复述了说明）', () => {
        const reply = `我会按 ${MARK_OUTLINE} 和 ${MARK_ARCHIVE} 输出。\n${MARK_OUTLINE}\n${outline}\n${MARK_ARCHIVE}\n${archive}`;
        assert.deepEqual(splitReply(reply), { outline, archive });
    });

    test('多余空行压成一个', () => {
        assert.equal(splitReply(`${MARK_OUTLINE}\n甲\n\n\n\n乙\n${MARK_ARCHIVE}\n丙`).outline, '甲\n\n乙');
    });

    test('拆不出来返回 null', () => {
        assert.equal(splitReply('没有标记'), null);
        assert.equal(splitReply(`${MARK_OUTLINE}\n${outline}`), null);
        assert.equal(splitReply(`${MARK_OUTLINE}\n${outline}\n${MARK_ARCHIVE}\n  `), null);
        assert.equal(splitReply(null), null);
    });
});

describe('doubtsOf', () => {
    test('三条可疑检查', () => {
        assert.deepEqual(doubtsOf({ outline: '短', archive: '没有那一栏' }, 0), ['本段大纲只有 1 字', '档案里没有「伏笔」那一栏，可能被回复长度截断了']);
        assert.deepEqual(doubtsOf({ outline: '长'.repeat(100), archive: '伏笔'.repeat(10) }, 100), ['档案从 100 字缩到 20 字，可能只写了变化、没有整份重写']);
        assert.deepEqual(doubtsOf({ outline: '长'.repeat(100), archive: '伏笔'.repeat(40) }, 100), []);
    });
});

describe('composeMaterial / composeBorrowMaterial', () => {
    const parts = [1, 2, 3, 4, 5].map(idx => ({ idx, range: `r${idx}`, outline: `大纲${idx}` }));

    test('续写资料带最近三段大纲', () => {
        const text = composeMaterial({ title: '书', archive: '档案', parts, outline: '', lastChapterTitle: '第五十章 终' });
        assert.ok(text.startsWith('《书》已有的整理资料，截至原作最后一章（第五十章 终）。'));
        assert.ok(!text.includes('全书大纲'));
        assert.ok(!text.includes('大纲2'));
        assert.ok(text.includes('＝ 第 3 部分（r3）＝\n大纲3'));
    });

    test('借设定资料带开头两段和最后一段', () => {
        const text = composeBorrowMaterial({ title: '书', archive: '档案', parts, outline: '全书大纲' });
        assert.ok(text.includes('大纲1') && text.includes('大纲2') && text.includes('大纲5'));
        assert.ok(!text.includes('大纲3') && !text.includes('大纲4'));
        assert.ok(text.includes('━━━━ 全书大纲 ━━━━\n全书大纲'));
    });
});

describe('parseContinuation', () => {
    test('解析各字段，条目关键词清理', () => {
        const reply = `\`\`\`json
{"foundation":" 修仙世界 ","lore":[{"title":"林远","keywords":["林远","远",""],"content":"主角"},{"title":"","content":"x"},{"title":"空","content":" "}],"recap":"前情","state":"状态","style":"简洁"}
\`\`\``;
        assert.deepEqual(parseContinuation(reply), {
            foundation: '修仙世界', lore: [{ title: '林远', content: '主角', keys: ['林远'] }], recap: '前情', state: '状态', style: '简洁',
        });
    });

    test('缺字段留空，非字符串当空', () => {
        assert.deepEqual(parseContinuation('{"recap":3}'), { foundation: '', lore: [], recap: '', state: '', style: '' });
    });

    test('不是 JSON 报错', () => {
        assert.throws(() => parseContinuation('整理好了'), /模型没有返回可读取的世界书结构/);
    });
});

describe('借设定：borrowInstructions / parseBorrow / leakedNames / borrowMessage', () => {
    const reply = `好的，以下是提取的设定：
\`\`\`
【核心机制】
主神空间、副本、任务奖励。
【世界规则】
死亡即抹杀。
【文风要点】
第三人称，短句多。
【原作人物】
郑吒、楚轩（智者）、张杰、赵、零点
\`\`\``;

    test('说明里按选项加人物和文风两节', () => {
        assert.ok(borrowInstructions().includes('只列原作里有名有姓的人物名字'));
        assert.ok(borrowInstructions({ keepCast: true }).includes('可以保留作背景'));
        assert.ok(!borrowInstructions().includes(BORROW_STYLE));
        assert.ok(borrowInstructions({ withStyle: true }).includes(BORROW_STYLE));
    });

    test('拆出设定、人物名单、文风；名单只留 2–8 个字的名字并去掉括号注释', () => {
        const result = parseBorrow(reply);
        assert.equal(result.setting, '【核心机制】\n主神空间、副本、任务奖励。\n【世界规则】\n死亡即抹杀。');
        assert.deepEqual(result.names, ['郑吒', '楚轩', '张杰', '零点']);
        assert.equal(result.style, '第三人称，短句多。');
    });

    test('keepCast：人物一节留在设定里，不出名单', () => {
        const result = parseBorrow(reply, { keepCast: true });
        assert.ok(result.setting.endsWith(`${BORROW_CAST}\n郑吒、楚轩（智者）、张杰、赵、零点`));
        assert.deepEqual(result.names, []);
    });

    test('找不到任何分节就报错', () => {
        assert.throws(() => parseBorrow('这本书讲的是……'), /找不到【核心机制】【世界规则】这些分节/);
    });

    test('文风在人物之后也能拆', () => {
        const result = parseBorrow('【体系】\n一阶到五阶\n【原作人物】\n郑吒\n【文风要点】\n冷峻');
        assert.equal(result.style, '冷峻');
        assert.deepEqual(result.names, ['郑吒']);
        assert.equal(result.setting, '【体系】\n一阶到五阶');
    });

    test('leakedNames', () => {
        assert.deepEqual(leakedNames('主角遇到了楚轩的弟弟', ['郑吒', '楚轩']), ['楚轩']);
        assert.deepEqual(leakedNames(null, null), []);
    });

    test('borrowMessage 的格式', () => {
        const text = borrowMessage('无限恐怖', '【核心机制】主神空间');
        assert.ok(text.startsWith(`${BORROW_HEAD}·《无限恐怖》】`));
        assert.ok(text.includes('\n\n【核心机制】主神空间\n\n【新的题材与风格】\n\n【我的想法】\n'));
    });
});

describe('decode：零星坏字节', () => {
    test('长 UTF-8 文本里有一个坏字节，仍按 UTF-8 读，不整本变乱码', () => {
        const text = makeNovel(6);
        const bytes = new TextEncoder().encode(text);
        const broken = new Uint8Array(bytes.length + 1);
        broken.set(bytes);
        broken[bytes.length] = 0xE6; // 末尾截掉半个汉字
        const result = decode(broken.buffer);
        assert.equal(result.charset, 'UTF-8');
        assert.ok(result.text.startsWith(text));
    });

    test('UTF-8 BOM 去掉', () => {
        const bytes = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('林远')]);
        assert.deepEqual(decode(bytes.buffer), { text: '林远', charset: 'UTF-8' });
    });
});

describe('tailStart：番外不占「最后 n 章」', () => {
    test('正文后面跟着完本感言和十几篇番外，从正文倒数第 n 章开始', () => {
        let text = makeNovel(10);
        text += '完本感言\n谢谢大家。\n\n';
        for (let i = 1; i <= 12; i++) text += `番外${i} 小事\n　　一些日常。\n\n`;
        const story = findChapters(text).filter(c => !/^(?:番外|完本感言)/.test(c.title));
        assert.equal(tailStart(text, 3), story[7].pos);
    });
});

describe('makeChunks：硬切的边界', () => {
    test('不把代理对（扩展区生僻字）切开', () => {
        const text = '𠀀'.repeat(5000);
        const chunks = makeChunks(text, 3001);
        for (const chunk of chunks) {
            const code = text.charCodeAt(chunk.end - 1);
            assert.ok(chunk.end === text.length || !(code >= 0xD800 && code <= 0xDBFF), `切在 ${chunk.end}`);
        }
        assert.equal(chunks.map(chunk => text.slice(chunk.start, chunk.end)).join(''), text);
    });

    test('标题后面紧跟一大段不换行的正文：不切出只有标题的一小段', () => {
        const text = `第一章 开始\n${'字'.repeat(20000)}`;
        const chunks = makeChunks(text, 8000);
        assert.ok(chunks.every(chunk => chunk.chars > 100), chunks.map(chunk => chunk.chars).join(','));
    });
});

describe('archiveForChunk', () => {
    test('第一段用起始档案；之后用上一段的档案（空字符串也算有）', () => {
        assert.equal(archiveForChunk(undefined, null, '起始'), '起始');
        assert.equal(archiveForChunk({ idx: 1 }, { split: { archive: '档案一' } }, '起始'), '档案一');
        assert.equal(archiveForChunk({ idx: 1 }, { split: { archive: '' } }, '起始'), '');
    });

    test('上一段的结果读不到（被丢弃、清了浏览器数据）时报错，不拿空档案接着跑', () => {
        assert.throws(() => archiveForChunk({ idx: 3 }, null, '起始'), /第 3 段的整理结果不在浏览器里/);
        assert.throws(() => archiveForChunk({ idx: 3 }, { text: '没拆出来' }, '起始'), /从头重来/);
    });
});

describe('splitFailure：补档拆不出档案时分清是哪一种', () => {
    const O = MARK_OUTLINE;
    const A = MARK_ARCHIVE;
    test('只写了大纲、没有【完】：写到一半停了，缺档案', () => {
        assert.deepEqual(splitFailure(`${O}\n第一章……第三章写到一半`, false), { kind: 'cut', missing: 'archive' });
    });
    test('档案标记写出来后就停了，也算截断缺档案', () => {
        assert.deepEqual(splitFailure(`${O}\n大纲\n${A}\n`, false), { kind: 'cut', missing: 'archive' });
    });
    test('有【完】却缺一块：漏写，不是截断', () => {
        assert.deepEqual(splitFailure(`${O}\n大纲`, true), { kind: 'skipped', missing: 'archive' });
        assert.deepEqual(splitFailure(`${A}\n档案\n${O}\n`, true), { kind: 'skipped', missing: 'outline' });
    });
    test('两个标记都没有：没按格式写', () => {
        assert.deepEqual(splitFailure('第一章 风起\n他推开门……', false), { kind: 'offTask', missing: null });
    });
    test('splitReply 照旧：两块都有才拆得出', () => {
        assert.deepEqual(splitReply(`${O}\n大纲\n${A}\n档案`), { outline: '大纲', archive: '档案' });
        assert.deepEqual(splitReply(`前言当大纲\n${A}\n档案`), { outline: '前言当大纲', archive: '档案' });
        assert.equal(splitReply(`${O}\n大纲`), null);
    });
    test('三种提示各给各的办法，都不会被当成请求太长去切段', () => {
        const cut = splitFailureMessage(1, { kind: 'cut', missing: 'archive' }, 16384);
        const skipped = splitFailureMessage(1, { kind: 'skipped', missing: 'outline' }, 16384);
        const off = splitFailureMessage(1, { kind: 'offTask', missing: null }, 16384);
        assert.match(cut.text, /写到一半.*最大长度 16384.*每段正文最多/);
        assert.match(skipped.text, /大纲.*调大最大长度没用/);
        assert.match(off.text, /两个标记一个都没有.*预设/);
        for (const item of [cut, skipped, off]) assert.equal(isTooLongError(item.text), false, item.text);
    });
});
