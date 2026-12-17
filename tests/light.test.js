import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    LOOKS_TITLE, PERSONA_TITLE, applyLooks, batchChapters, batchPrompt, findLooksEntry, formatLooks, lightBookEntries, lightStage, markDoneTarget, markWants,
    parseLooks, parseTidy, readLooks, stateContent, tidyInstructions, wantsFromText, wantsText, LIGHT_REVIEW_INSTRUCTIONS, UPGRADE_INSTRUCTIONS, upgradedVolume,
} from '../light.js';
import { emptyVolume, chapterLabel, injectionText, leadingChapter, withChapterHeading } from '../volume.js';
import { formatRules, isLight, parseRules } from '../book-rules.js';
import { chatTitle } from '../chatname.js';
import { buildReviewRequest } from '../discussion.js';

const bookWith = (...entries) => ({ entries: Object.fromEntries(entries.map((entry, uid) => [uid, { uid, ...entry }])) });

describe('看点表', () => {
    const looks = { wants: [{ text: '下雨天共撑一把伞', done: true }, { text: '吃醋吃到当众失态', done: false }], used: '共处一室：2 次，最近第 7 章' };

    test('往返不变', () => {
        assert.deepEqual(parseLooks(formatLooks(looks)), looks);
    });

    test('手写的清单省掉勾选框也认', () => {
        assert.deepEqual(parseLooks('【想看】\n1. 第一次牵手\n- [√] 共撑一把伞\n\n【已用】\n无').wants, [{ text: '第一次牵手', done: false }, { text: '共撑一把伞', done: true }]);
    });

    test('文本框一行一条，已经勾掉的保留勾', () => {
        const wants = wantsFromText('下雨天共撑一把伞\n- [ ] 新加的\n\n', looks.wants);
        assert.deepEqual(wants, [{ text: '下雨天共撑一把伞', done: true }, { text: '新加的', done: false }]);
        assert.equal(wantsText(wants), '- [x] 下雨天共撑一把伞\n- [ ] 新加的');
    });

    test('写进世界书是停用条目', () => {
        const book = bookWith({ comment: '人设', content: '…', constant: true });
        assert.equal(applyLooks(book, looks), 'created');
        assert.equal(findLooksEntry(book).comment, LOOKS_TITLE);
        assert.equal(findLooksEntry(book).disable, true);
        assert.deepEqual(readLooks(book), looks);
        assert.equal(applyLooks(book, looks), 'unchanged');
    });

    test('整理时模型改写了一两个字也能勾上', () => {
        const result = markWants(looks.wants, ['- 吃醋吃到当众失态了', '不在清单里的']);
        assert.deepEqual(result.marked, ['吃醋吃到当众失态']);
        assert.equal(result.wants[1].done, true);
    });
});

describe('轻量开书', () => {
    test('人设常驻；本书设置是轻量模式，正文要求是文风，每章字数进排纲要求', () => {
        const spec = lightBookEntries({ persona: ' 林晚：策展人 ', wants: '共撑一把伞\n吃醋', style: '对白多', words: '3000' });
        assert.deepEqual(spec.entries, [{ title: PERSONA_TITLE, content: '林晚：策展人', keys: [], constant: true }]);
        assert.equal(spec.rules.mode, '轻量');
        assert.equal(spec.rules.write, '对白多');
        assert.equal(spec.rules.plan, '每章约 3000 字');
        assert.equal(spec.rules.focus, '共撑一把伞；吃醋');
        assert.equal(spec.looks.wants.length, 2);
        const rules = parseRules(formatRules(spec.rules));
        assert.equal(isLight(rules), true);
    });

    test('剧情书的本书设置里不多出模式一行', () => {
        assert.doesNotMatch(formatRules({ plan: '甲' }), /【模式】/);
        assert.equal(isLight(parseRules('【模式】随便')), false);
    });

    test('对话名叫「第N段」，章节标题不带卷号', () => {
        assert.equal(chatTitle({ book: '甜文', kind: 'segment', volume: 2 }), '甜文 第2段');
        const volume = { ...emptyVolume(), volume: 2, light: true, cards: [{ number: 31, title: '雨', must: '共撑一把伞', end: '' }], archivedThrough: 30 };
        assert.equal(chapterLabel(volume, volume.cards[0]), '第31章 雨');
        assert.doesNotMatch(injectionText(volume), /第2卷/);
    });
});

describe('lightStage', () => {
    const cards = [{ number: 5 }, { number: 6 }, { number: 7 }];
    const base = { ...emptyVolume(), light: true, volume: 1, cards, archivedThrough: 4, tidiedThrough: 4, startedThrough: 0 };

    test('写 → 写好一章点下一章（先记为写完）→ 最后一章写好去整理', () => {
        assert.equal(lightStage(base), 'write');
        assert.equal(lightStage(base, { replyChapter: 5 }), 'markAndWrite');
        assert.equal(lightStage({ ...base, archivedThrough: 6 }, { replyChapter: 7 }), 'markAndTidy');
        assert.equal(lightStage({ ...base, archivedThrough: 6 }, { replyChapter: 6 }), 'write', '最近一条还是上一章，说明下一章还没写');
    });

    test('写完没整理 → 整理；整理过 → 排一批；排好没存 → 保存', () => {
        const done = { ...base, archivedThrough: 7 };
        assert.equal(lightStage(done), 'tidy');
        assert.equal(lightStage({ ...done, tidiedThrough: 7 }), 'arrange');
        assert.equal(lightStage({ ...done, tidiedThrough: 7 }, { batchFrom: 8 }), 'saveBatch');
        assert.equal(lightStage({ ...emptyVolume(), light: true, volume: 1 }), 'arrange', '新开的书先排第一批');
    });

    test('这个对话写满了先换对话', () => {
        const full = { ...base, archivedThrough: 37, tidiedThrough: 37, startedThrough: 7, cards: [] };
        assert.equal(lightStage(full), 'newSegment');
        assert.equal(lightStage(full, { segmentChapters: 40 }), 'arrange');
    });
});

describe('排一批与整理', () => {
    const looks = { wants: [{ text: '共撑一把伞', done: true }, { text: '吃醋', done: false }], used: '雨天：1 次' };

    test('排一批：章号接着往下编，带上没写的想看、已用的花样，光标停在最后的空位', () => {
        const text = batchPrompt({ from: 9, count: 4, looks, position: '核心看点：甜', plan: '每章约 3000 字' });
        assert.match(text, /第9章到第12章/);
        assert.match(text, /\n第9章｜章名\n承接｜/);
        assert.match(text, /【看点清单里还没写的】\n- 吃醋/);
        assert.match(text, /【清单里已经写过的】\n- 共撑一把伞/);
        assert.match(text, /【已用的花样】\n雨天：1 次/);
        assert.match(text, /【作者的排章要求】\n每章约 3000 字/);
        assert.ok(text.endsWith('【接下来想看什么】\n'));
    });

    test('整理回复拆三段；「无」不算写到的想看', () => {
        // 结尾的【完】由 endmark.js 的 takeEnd 先去掉，这里拿到的是去掉之后的
        const parsed = parseTidy('【剧情状态】\n故事至今：…\n【看点记录】\n雨天：2 次\n【这批写到的想看】\n- 吃醋');
        assert.equal(parsed.state, '故事至今：…');
        assert.equal(parsed.used, '雨天：2 次');
        assert.deepEqual(parsed.fulfilled, ['吃醋']);
        assert.deepEqual(parseTidy('【剧情状态】\n甲\n【这批写到的想看】\n无').fulfilled, []);
        assert.match(tidyInstructions(1200), /1200 字以内/);
    });

    test('剧情状态条目带「截至第N章」，模型自己写了标题也不重复', () => {
        assert.equal(stateContent(12, '当前剧情状态｜截至第11章\n故事至今'), '当前剧情状态｜截至第12章\n故事至今');
    });

    test('取本批正文：同一章取最后一版，范围外的不要', () => {
        const chat = [
            { is_user: true, mes: '写第5章' },
            { mes: '第5章 旧版' }, { mes: '第5章 新版' }, { mes: '第6章 x' }, { mes: '第4章 早的' }, { is_system: true, mes: '第6章 系统' },
        ];
        const chapters = batchChapters(chat, 5, 6, leadingChapter, message => message.mes);
        assert.deepEqual(chapters, [{ number: 5, text: '第5章 新版' }, { number: 6, text: '第6章 x' }]);
    });
});

describe('审稿与升级', () => {
    test('轻量审稿查看点、重复、人设，不查剧情推进；请求里带已用的花样', () => {
        assert.match(LIGHT_REVIEW_INSTRUCTIONS, /看点写没写足/);
        assert.match(LIGHT_REVIEW_INSTRUCTIONS, /不查剧情逻辑是否严密、有没有主线推进/);
        const request = JSON.parse(buildReviewRequest(bookWith(), '正文', '卡', [], '', { light: true, used: '雨天：2 次' }).user);
        assert.equal(request.已用的花样, '雨天：2 次');
        assert.equal('已用的花样' in JSON.parse(buildReviewRequest(bookWith(), '正文', '卡').user), false);
    });

    test('升级：总纲只概括已写的部分，后面待定', () => {
        assert.match(UPGRADE_INSTRUCTIONS, /第1卷之后：待定/);
        assert.match(UPGRADE_INSTRUCTIONS, /不要替作者规划后面的卷/);
    });
});

describe('升级成剧情模式后的卷号', () => {
    test('写到第 3 段时升级：当前对话算第 1 卷，和总纲里唯一的「第1卷」对上，下一卷是第 2 卷', () => {
        const volume = { ...emptyVolume(), volume: 3, light: true, startedThrough: 60, archivedThrough: 75, tidiedThrough: 75 };
        const upgraded = upgradedVolume(volume);
        assert.equal(upgraded.volume, 1);
        assert.equal(upgraded.light, false);
        // 章号和进度不动：前几段的正文在别的对话里，这个对话只管自己写的这几章
        assert.equal(upgraded.startedThrough, 60);
        assert.equal(upgraded.archivedThrough, 75);
        assert.match(UPGRADE_INSTRUCTIONS, /## 第1卷/);
    });
});

describe('手动记为写完', () => {
    const ai = mes => ({ mes });
    const textOf = message => message.mes;

    test('有认得出是这一章的回复就用它，后面的聊天不影响', () => {
        const chat = [ai('第1章 初见\n正文'), { is_user: true, mes: '写得不错' }, ai('谢谢，还要调整吗？')];
        assert.deepEqual(markDoneTarget(chat, 1, textOf), { index: 0, text: '第1章 初见\n正文', found: 1, matches: true });
    });

    test('认不出时取最近一条 AI 回复，补上标题后进度和整理都认得', () => {
        const chat = [ai('第1章｜初见\n承接｜\n必达｜相遇'), ai('好的，下面开始写。\n\n他推开门。\n\n雨很大。\n\n她站在门口。')];
        const target = markDoneTarget(chat, 1, textOf);
        assert.equal(target.index, 1);
        assert.equal(target.matches, false);
        assert.equal(target.found, null);
        const fixed = withChapterHeading(chat[1].mes, '第1章 初见');
        assert.equal(leadingChapter(fixed), 1);
        assert.equal(lightStage({ ...emptyVolume(), cards: [{ number: 1 }, { number: 2 }] }, { replyChapter: leadingChapter(fixed) }), 'markAndWrite');
        assert.deepEqual(batchChapters([ai(fixed)], 1, 1, leadingChapter, textOf).map(item => item.number), [1]);
    });

    test('章号写错的回复也当候选；排卡回复、隐藏、作废的跳过', () => {
        assert.equal(markDoneTarget([ai('第2章 初见\n正文')], 1, textOf).found, 2);
        const chat = [ai('正文'), { is_system: true, mes: '旧的' }, { mes: '作废的', extra: { novel_discarded: true } }, ai('第1章｜初见\n承接｜\n必达｜相遇')];
        assert.equal(markDoneTarget(chat, 1, textOf).index, 0);
        assert.equal(markDoneTarget([{ is_user: true, mes: '第1章 我写的' }], 1, textOf), null);
    });
});
