import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    FACTOR_MAX, FACTOR_MIN, SAMPLE_LIMIT, describeCalibration, needsRewrite, nextFactor, pruneSamples, readCalibration, recordSamples, scaleScene, toldWords, writerCard,
} from '../length-calibration.js';
import { draftChapterTexts, emptyVolume, formatCard, injectionText, readVolume, withLengthSamples } from '../volume.js';
import { compressPrompt, expandPrompt } from '../wordcount.js';

const fresh = (factor = 1, auto = true) => ({ auto, factor, samples: [] });
const card = (number, words = 3500, scene = '重场1：对峙（约1200字）；重场2：夜谈约800字') => ({ number, title: `章${number}`, carry: '接上章', must: `必达${number}`, scene, words, end: `收章${number}` });

describe('readCalibration', () => {
    test('老卷没有校准记录：自动调整开着、不打折扣', () => {
        assert.deepEqual(readCalibration(emptyVolume()), { auto: true, factor: 1, samples: [] });
        assert.deepEqual(readCalibration({}), { auto: true, factor: 1, samples: [] });
    });

    test('折扣超出范围按边界算，坏样本丢掉，只留最近几条', () => {
        const samples = Array.from({ length: 8 }, (_, i) => ({ chapter: i + 1, target: 3500, actual: 4000, factor: 0.6 }));
        const read = readCalibration({ lengthCalibration: { auto: false, factor: 0.1, samples: [...samples, { chapter: 9, target: 0, actual: 1, factor: 1 }, null] } });
        assert.equal(read.auto, false);
        assert.equal(read.factor, FACTOR_MIN);
        assert.equal(read.samples.length, SAMPLE_LIMIT);
        assert.equal(read.samples.at(-1).chapter, 8);
        assert.equal(readCalibration({ lengthCalibration: { factor: 9 } }).factor, FACTOR_MAX);
        assert.equal(FACTOR_MAX, 1, '只往下打折扣，不往上加码');
    });

    test('readVolume 原样带上校准记录，老数据是 null', () => {
        const saved = { auto: true, factor: 0.6, samples: [] };
        assert.deepEqual(readVolume({ chatMetadata: { novel_writing_workflow: { lengthCalibration: saved } } }).lengthCalibration, saved);
        assert.equal(readVolume({ chatMetadata: { novel_writing_workflow: {} } }).lengthCalibration, null);
    });
});

describe('提示用的字数', () => {
    test('全章字数按折扣取整到百，不打折扣或没有字数时原样', () => {
        assert.equal(toldWords(3500, 0.6), 2100);
        assert.equal(toldWords(3500, 1), 3500);
        assert.equal(toldWords(null, 0.6), null);
        assert.equal(toldWords(3333, 0.5), 1700);
    });

    test('重场里各段字数一起按比例改，取整到 50；汉字数字、「3字诀」、全书字数不动', () => {
        assert.equal(scaleScene('重场1：对峙（约1200字）；重场2：夜谈 800 字', 0.6), '重场1：对峙（约700字）；重场2：夜谈 500 字');
        assert.equal(scaleScene('合计1.2千字', 0.5), '合计600字');
        assert.equal(scaleScene('三千字；3字诀；全书10万字', 0.6), '三千字；3字诀；全书10万字');
        assert.equal(scaleScene('约1200字', 1), '约1200字');
    });

    test('writerCard 换掉字数和重场字数，其余不动；原卡不改', () => {
        const original = card(5);
        const told = writerCard(original, 3500, 0.6);
        assert.equal(told.words, 2100);
        assert.equal(told.scene, '重场1：对峙（约700字）；重场2：夜谈约500字');
        assert.equal(told.must, original.must);
        assert.equal(original.words, 3500);
        assert.equal(writerCard(original, 3500, 1), original);
        assert.equal(writerCard(original, null, 0.6), original);
    });
});

describe('nextFactor（作者定的规则）', () => {
    const at = (actual, factor = 1, target = 3000) => ({ chapter: 1, target, actual, factor });

    test('超出四成以内不动：目标 3000 写到 4200 以内', () => {
        assert.equal(nextFactor(at(4200), 1), 1);
        assert.equal(nextFactor(at(3000), 0.7), 0.7);
        assert.equal(nextFactor(at(3900, 0.6), 0.6), 0.6);
    });

    test('超过四成按幅度调，瞄准目标的 1.2 倍：超得越多调得越狠', () => {
        // 1.2 / 1.6 = 0.75，按弹性 0.5 平方 → 0.5625 → 取整 0.55
        assert.equal(nextFactor(at(4800), 1), 0.55);
        // 用户实测：目标 3500 写 5000（超 43%）→ 0.7
        assert.equal(nextFactor(at(5000, 1, 3500), 1), 0.7);
        assert.ok(nextFactor(at(4400), 1) > nextFactor(at(5400), 1));
    });

    test('从写这一章时的折扣算，不从现在的折扣算（攒章时这几章都是同一个折扣写的）', () => {
        // 0.8 × (1.2 / 1.6)² = 0.45，再按下限取 0.5；从现在的 0.6 算会是 0.34
        assert.equal(nextFactor(at(4800, 0.8), 0.6), FACTOR_MIN);
        assert.equal(nextFactor(at(5000, 0.9), 0.6), 0.5);
    });

    test('写得比目标短：还原到 100%', () => {
        assert.equal(nextFactor(at(2900, 0.6), 0.6), 1);
        assert.equal(nextFactor(at(2900, 1), 1), 1);
    });

    test('离谱的样本不用（字数认错或手动大改过）；没有样本不动', () => {
        assert.equal(nextFactor(at(20000), 0.8), 0.8);
        assert.equal(nextFactor(at(500), 0.8), 0.8);
        assert.equal(nextFactor(null, 0.7), 0.7);
    });

    test('折扣不低于下限', () => {
        assert.equal(nextFactor(at(8000), 1), FACTOR_MIN);
    });

    test('needsRewrite：打着折扣、开着自动调整、写得比目标短才重写', () => {
        assert.equal(needsRewrite({ auto: true, factor: 0.6 }, 2900, 3000), true);
        assert.equal(needsRewrite({ auto: true, factor: 0.6 }, 3000, 3000), false);
        assert.equal(needsRewrite({ auto: true, factor: 1 }, 2000, 3000), false, '没打折扣时写短了用扩写，不重写');
        assert.equal(needsRewrite({ auto: false, factor: 0.6 }, 2000, 3000), false, '手动定的比例不替作者改');
        assert.equal(needsRewrite({ auto: true, factor: 0.6 }, 2000, null), false);
    });
});

describe('recordSamples / pruneSamples', () => {
    test('记下样本时带上当时的折扣，并按样本调折扣', () => {
        const after = recordSamples(fresh(), [{ chapter: 1, target: 3500, actual: 5000 }]);
        assert.deepEqual(after.samples, [{ chapter: 1, target: 3500, actual: 5000, factor: 1 }]);
        assert.equal(after.factor, 0.7);
    });

    test('一次记好几章按章号最大的那章定', () => {
        const after = recordSamples(fresh(), [{ chapter: 2, target: 3000, actual: 3200 }, { chapter: 1, target: 3000, actual: 6000 }]);
        assert.equal(after.factor, 1);
    });

    test('已经记过的章不再记（攒章时写完记过一次，定稿时不能按新折扣再记）', () => {
        const once = recordSamples(fresh(), [{ chapter: 1, target: 3500, actual: 5000 }]);
        const twice = recordSamples(once, [{ chapter: 1, target: 3500, actual: 3600 }]);
        assert.equal(twice, once);
    });

    test('关了自动调整只记样本、不改折扣', () => {
        const after = recordSamples(fresh(0.8, false), [{ chapter: 1, target: 3500, actual: 5000 }]);
        assert.equal(after.factor, 0.8);
        assert.equal(after.samples.length, 1);
    });

    test('没有目标字数的章不记', () => {
        const before = fresh();
        assert.equal(recordSamples(before, [{ chapter: 1, target: null, actual: 5000 }]), before);
    });

    test('只留最近几条', () => {
        let calibration = fresh(1, false);
        for (let chapter = 1; chapter <= SAMPLE_LIMIT + 3; chapter++) calibration = recordSamples(calibration, [{ chapter, target: 3500, actual: 3500 }]);
        assert.equal(calibration.samples.length, SAMPLE_LIMIT);
        assert.equal(calibration.samples[0].chapter, 4);
    });

    test('回退到第 n 章：第 n 章及以后的样本作废，折扣不变', () => {
        const calibration = { auto: true, factor: 0.6, samples: [3, 4, 5].map(chapter => ({ chapter, target: 3500, actual: 4000, factor: 0.6 })) };
        const pruned = pruneSamples(calibration, 4);
        assert.deepEqual(pruned.samples.map(item => item.chapter), [3]);
        assert.equal(pruned.factor, 0.6);
    });

    test('给作者看的说明', () => {
        assert.match(describeCalibration(fresh()), /^写正文时按章节卡上的字数提示，每章定稿后自动调整（超出目标四成以内不动/);
        const text = describeCalibration({ auto: false, factor: 0.6, samples: [{ chapter: 5, target: 3500, actual: 4000, factor: 0.6 }] });
        assert.match(text, /章节卡字数的 60% 提示（自动调整已关）/);
        assert.match(text, /第5章 目标3500 实写4000（按60%提示）/);
    });
});

describe('接到卷数据和提示词上', () => {
    const chat = (...messages) => messages.map(mes => ({ mes, is_user: false }));
    const body = length => '字'.repeat(length);

    test('draftChapterTexts 取写本章指令写出来的最后一版：重写算，按审稿改过、压缩过的不算；聊这一章的短回复不算版本', () => {
        const user = mes => ({ mes, is_user: true });
        const ai = mes => ({ mes, is_user: false });
        const write = user('按【本卷大纲·写作进度】里的当前章节卡写第1卷第5章 对峙。');
        const texts = draftChapterTexts([
            write, ai(`第5章 对峙\n${body(2900)}`),
            write, ai(`第5章 对峙\n${body(4000)}`),
            user('按下面的审稿意见修改本章。'), ai(`第5章 对峙\n${body(4300)}`),
            user('把上面的第5章压缩到约3000字'), ai(`第5章 对峙\n${body(3100)}`),
            ai('第5章有点长，压一压？'),
        ], 5, 5);
        assert.equal(texts[0].text.length, 4007, '重写的那一版');
        const noInstruction = draftChapterTexts(chat(`第6章 夜谈\n${body(5000)}`, `第6章 夜谈\n${body(3600)}`), 6, 6);
        assert.equal(noInstruction[0].text.length, 5007, '认不出写本章指令时退回第一版');
    });

    test('withLengthSamples 按初稿字数和卡上真实目标记样本', () => {
        const volume = { ...emptyVolume(), cards: [card(5), card(6, null, '无字数')] };
        const next = withLengthSamples(volume, chat(`第5章 对峙\n${body(5000)}`, `第5章 对峙\n${body(3600)}`, `第6章 夜谈\n${body(4000)}`), 5, 6);
        assert.deepEqual(next.lengthCalibration.samples, [{ chapter: 5, target: 3500, actual: 5000, factor: 1 }]);
        assert.equal(next.lengthCalibration.factor, 0.7);
        assert.equal(withLengthSamples(volume, [], 5, 6), volume, '没有正文时原样返回');
    });

    test('注入的章节卡和【篇幅】用提示字数；formatCard（审稿用）仍是真实目标', () => {
        const volume = { ...emptyVolume(), volume: 2, cards: [card(5)], archivedThrough: 4, lengthCalibration: { auto: true, factor: 0.6, samples: [] } };
        const text = injectionText(volume);
        assert.match(text, /字数｜约2100字/);
        assert.match(text, /重场｜重场1：对峙（约700字）；重场2：夜谈约500字/);
        assert.match(text, /【篇幅】本章目标约2100字（1900～2300字/);
        assert.doesNotMatch(text, /3500/);
        assert.match(formatCard(volume, card(5)), /字数｜约3500字/);
    });

    test('压缩、扩写指令说明以这里的真实目标为准', () => {
        assert.match(compressPrompt('第5章', 5000, 3500), /压缩到约3500字（3200～3900字，现在约5000字）。字数以这里为准，章节卡和【篇幅】里写的字数不用管。/);
        assert.match(expandPrompt('第5章', 2000, 3500), /字数以这里为准/);
    });
});
