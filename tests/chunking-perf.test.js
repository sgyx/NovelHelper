// 1.27.2 性能修复（第 19、20 条）：decode 数替换符、findChapters 缓存与提前返回、cutAt 去末尾空白。
// 每项都拿改之前的原写法当对照，结果必须一字不差。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cutAt, decode, findChapters, forgetChapters } from '../chunking.js';
import { parseNumber } from '../volume.js';

function rng(seed) {
    let x = seed >>> 0 || 1;
    return () => {
        x ^= x << 13; x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5; x >>>= 0;
        return x / 2 ** 32;
    };
}

/* ---- 原写法（1.27.1），只改了函数名 ---- */

const OLD_CHAPTER_RE = new RegExp(
    '^[ \\t\\u3000]*('
    + '第[ \\t\\u3000]*[0-9０-９零〇一二两三四五六七八九十百千万]+[ \\t\\u3000]*[章回节卷集部篇幕][^\\n]{0,40}'
    + '|(?:序章|序言|楔子|引子|尾声|终章|后记|番外|外传|完本感言|完结感言|作者的话|写在最后|写在后面|上架感言|新书推荐|新书预告)[^\\n]{0,40}'
    + '|Chapter[ \\t]+\\d+[^\\n]{0,40}'
    + ')[ \\t\\u3000]*$', 'gim');
const toHalf = text => text.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
function chapterName(title) {
    return toHalf(title)
        .replace(/^(?:第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[卷集部篇][ \t\u3000]*)?第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节]/, '')
        .replace(/[【（(\[][^】）)\]]*[】）)\]]/g, '')
        .replace(/[^\p{L}\p{N}]/gu, '');
}
const NUMBER_PART_RE = /第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章回节]/;
function oldOnlyTitleLines(gap, prev) {
    const name = chapterName(prev.title);
    const number = toHalf(prev.title).match(NUMBER_PART_RE)?.[0].replace(/\s+/g, '') ?? '';
    const lines = gap.split('\n').map(line => line.trim()).filter(Boolean);
    return lines.length <= 3 && lines.every(line => {
        let plain = toHalf(line).replace(/[^\p{L}\p{N}]/gu, '');
        const numberPlain = number.replace(/[^\p{L}\p{N}]/gu, '');
        if (!(numberPlain && plain.includes(numberPlain)) && !(name && plain.includes(name))) return false;
        if (numberPlain) plain = plain.replace(numberPlain, '');
        if (name) plain = plain.replace(name, '');
        return [...plain].length <= 8;
    });
}
function oldRepeatsPrevious(text, prev, chapter) {
    if (!prev || prev.volume !== null || chapter.volume !== null) return false;
    if (!oldOnlyTitleLines(text.slice(prev.end, chapter.pos), prev)) return false;
    if (chapter.number !== null && chapter.number === prev.number) return true;
    const name = chapterName(chapter.title);
    return Boolean(name) && name === chapterName(prev.title);
}
function oldFindChapters(text) {
    const out = [];
    let prev = null;
    for (const m of text.matchAll(OLD_CHAPTER_RE)) {
        const title = m[1].trim();
        const chapter = toHalf(title).match(/^(?:第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷集部篇][ \t\u3000]*)?第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[章回节]/);
        const volume = chapter ? null : toHalf(title).match(/^第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷集部篇]/);
        const found = {
            pos: m.index,
            title,
            number: chapter ? parseNumber(chapter[2].replace(/万/g, '')) : null,
            volume: volume ? parseNumber(volume[1]) : null,
            inVolume: chapter?.[1] ? parseNumber(chapter[1]) : null,
        };
        const repeated = oldRepeatsPrevious(text, prev, found);
        prev = repeated ? { ...prev, end: m.index + m[0].length } : { ...found, end: m.index + m[0].length };
        if (!repeated) out.push(found);
    }
    return out.length >= 5 ? out : [];
}
const oldCount = text => (text.match(/\uFFFD/g) || []).length;
function oldDecode(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(buffer), charset: 'UTF-16LE' };
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(buffer), charset: 'UTF-16BE' };
    const utf8 = new TextDecoder('utf-8').decode(buffer);
    const bad = oldCount(utf8);
    if (!bad || bad / utf8.length < 0.0001 || (bad <= 3 && utf8.length >= 3000)) return { text: utf8, charset: 'UTF-8' };
    const gb = new TextDecoder('gb18030').decode(buffer);
    return oldCount(gb) <= bad ? { text: gb, charset: 'GB18030' } : { text: utf8, charset: 'UTF-8' };
}
const oldCutAt = (text, end) => {
    const source = String(text ?? '');
    return end >= source.length ? source : source.slice(0, end).replace(/\s*$/, '\n');
};

/* ---- 随机造书：标题、重写的标题行、夹在中间的短行、正文、各种空白 ---- */

const SPACES = ['', ' ', '　', '\t', '\u00a0', '\ufeff', '\u2028', '\r'];
function randomBook(random) {
    const pick = list => list[Math.floor(random() * list.length)];
    const nums = ['一', '二', '三', '十二', '一百零三', '3', '３', '12'];
    const names = ['风起', '换丹集会', '加老的实力', '', '底牌，三色火莲！'];
    let text = random() < 0.3 ? '序章 开端\n正文。\n' : '';
    const count = 3 + Math.floor(random() * 12);
    for (let i = 0; i < count; i++) {
        const number = random() < 0.8 ? String(i + 1) : pick(nums);
        const name = pick(names);
        if (random() < 0.1) text += `第${pick(nums)}卷 卷名\n`;
        text += `${pick(SPACES)}第${number}章${pick(SPACES)}${name}${random() < 0.2 ? '【第一更！】' : ''}\n`;
        // 夹在标题和重写行之间的 0～5 行：空行、书名行、正文
        const gapLines = Math.floor(random() * 6);
        for (let g = 0; g < gapLines; g++) {
            const kind = random();
            text += kind < 0.4 ? `${pick(SPACES)}\n` : kind < 0.7 ? `斗破苍穹 第${number}章 ${name}\n` : `　　萧炎走在山道上，${pick(SPACES)}又是一段正文。\n`;
        }
        if (random() < 0.5) text += `${pick(SPACES)}第${random() < 0.7 ? number : pick(nums)}章 ${random() < 0.7 ? name : pick(names)}\n`;
        const paragraphs = Math.floor(random() * 4);
        for (let p = 0; p < paragraphs; p++) text += `　　这是正文第${p}段。${pick(SPACES)}\n${random() < 0.3 ? '\n' : ''}`;
    }
    return text;
}

describe('认章节：和原写法一致', () => {
    test('随机造的书逐项一致', () => {
        const random = rng(42);
        for (let round = 0; round < 2000; round++) {
            const text = randomBook(random);
            forgetChapters();
            assert.deepEqual(findChapters(text), oldFindChapters(text), JSON.stringify(text));
            // 第二次走缓存，结果一样
            assert.deepEqual(findChapters(text), oldFindChapters(text));
        }
    });

    test('缓存返回的是副本：调用方改了不影响下一次', () => {
        const text = randomBook(rng(1)) + Array.from({ length: 8 }, (_, i) => `第${i + 1}章 尾\n正文\n`).join('');
        const first = findChapters(text);
        assert.ok(first.length >= 5);
        first[0].title = '改掉';
        first.pop();
        const second = findChapters(text);
        assert.deepEqual(second, oldFindChapters(text));
    });

    test('缓存认的是文字内容，两份文本来回认都对', () => {
        const a = Array.from({ length: 6 }, (_, i) => `第${i + 1}章 甲\n正文\n`).join('');
        const b = Array.from({ length: 7 }, (_, i) => `第${i + 1}章 乙\n正文\n`).join('');
        const c = Array.from({ length: 8 }, (_, i) => `第${i + 1}章 丙\n正文\n`).join('');
        for (const text of [a, b, a, b, c, a, `${a}`.slice(0), c, b]) assert.deepEqual(findChapters(text), oldFindChapters(text));
    });
});

describe('decode：和原写法一致', () => {
    test('随机字节、夹坏字节的 UTF-8、GBK', () => {
        const random = rng(7);
        const encoder = new TextEncoder();
        const gbk = [0xC1, 0xD6, 0xD4, 0xB6, 0xB5, 0xDA, 0xD2, 0xBB, 0xD5, 0xC2];
        for (let round = 0; round < 400; round++) {
            let bytes;
            const kind = round % 4;
            if (kind === 0) {
                bytes = Uint8Array.from({ length: Math.floor(random() * 400) }, () => Math.floor(random() * 256));
            } else if (kind === 1) {
                const text = '林远走在山道上。'.repeat(Math.floor(random() * 600) + 1);
                bytes = encoder.encode(text);
                for (let k = Math.floor(random() * 6); k > 0; k--) bytes[Math.floor(random() * bytes.length)] = 0xFF;
            } else if (kind === 2) {
                bytes = Uint8Array.from({ length: Math.floor(random() * 3000) + 2 }, (_, i) => gbk[i % gbk.length]);
            } else {
                // GBK 夹 UTF-8：两边替换符差不多多的情况
                const half = encoder.encode('第一章'.repeat(Math.floor(random() * 50) + 1));
                bytes = new Uint8Array([...half, ...Array.from({ length: Math.floor(random() * 200) }, (_, i) => gbk[i % gbk.length]), 0xFF, 0xFE]);
            }
            if (bytes[0] === 0xFF || bytes[0] === 0xFE) bytes[0] = 0x41;
            assert.deepEqual(decode(bytes.buffer), oldDecode(bytes.buffer));
        }
    });
});

describe('cutAt：和原写法一致', () => {
    test('末尾各种空白', () => {
        const random = rng(3);
        const chars = ['a', '字', ...SPACES.filter(Boolean), '\n', '\u3000', '\u2029', '\v', '\f', '\u200b', '\u180e', '\u0085'];
        for (let round = 0; round < 3000; round++) {
            const text = Array.from({ length: Math.floor(random() * 20) }, () => chars[Math.floor(random() * chars.length)]).join('');
            const end = Math.floor(random() * (text.length + 2));
            assert.equal(cutAt(text, end), oldCutAt(text, end), JSON.stringify([text, end]));
        }
    });
});
