import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits, bookSections, scanCandidates } from '../spice.js';
import { atRequest, buildParagraphs, checkProse, pickStyle, proseResult } from '../spice-pick.js';
import {
    MARK_CLOSE, MARK_OPEN, STOP_AFTER, TRIAGE_MAX, betterResult, countsAsFailure, failureKind, mapPercent, markEdits, parseTriage, resultTrouble,
    retryNudge, scanSpot, sentenceAt, triageBatches, triageRange, triageRequest,
} from '../spice-batch.js';

/** 造一本书：每章 6 段，wedding 那一章里塞进 scene 这几行。 */
function makeBook(scene, { chapters = 8, wedding = 5 } = {}) {
    let text = '';
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 风起\n`;
        for (let p = 0; p < 6; p++) text += `　　林风和苏晴走在第${i}章第${p}段的山道上，说了几句话。\n`;
        if (i === wedding) text += scene;
    }
    return text;
}

function setup(scene, options) {
    const text = makeBook(scene, options);
    const sections = bookSections(text);
    const index = buildParagraphs(text);
    return { text, sections, index, style: pickStyle(text, index) };
}

const likely = (text, sections, options) => scanCandidates(text, sections, options).candidates.filter(item => item.kind !== 'plain');

describe('扫描：三种更像一笔带过的', () => {
    test('场面词后面跟着跳过词', () => {
        const { text, sections } = setup('　　当夜两人入了洞房，吹熄了红烛。\n　　翌日清晨，苏晴早早起身。\n');
        const [hit] = likely(text, sections);
        assert.equal(hit.kind, 'skip');
        assert.deepEqual(hit.words, ['洞房']);
        assert.ok(hit.skip.includes('翌日'));
        assert.ok(hit.skipHits.every(item => !item.strong));
    });

    test('一笔带过的说法单独出现也算，带 * 的能对上中间几个字', () => {
        const { text, sections } = setup('　　两人在山门外遇上追兵。一番苦战之后，追兵尽数伏诛。\n');
        const [hit] = likely(text, sections);
        assert.equal(hit.kind, 'strong');
        assert.deepEqual(hit.words, []);
        assert.deepEqual(hit.skip, ['一番苦战之后']);
        assert.equal(text.slice(hit.pos, hit.pos + hit.skipHits[0].length), '一番苦战之后');
    });

    test('* 不跨标点：「一番话说完，之后」不算', () => {
        const { text, sections } = setup('　　他把一番话说完，之后便走了。\n');
        assert.equal(likely(text, sections).length, 0);
    });

    test('场面词落在一章结尾', () => {
        const { text, sections } = setup('　　当夜两人拜堂成亲，相拥着进了罗帐。\n');
        const [hit] = likely(text, sections);
        assert.equal(hit.kind, 'tail');
    });

    test('只是提到这个词的算 plain；章名里的不算', () => {
        // 每章垫长一点：提到的地方离章尾太近会算成「落在一章结尾」
        const text = makeBook('　　闲话几句，说的都是些不相干的事情。\n'.repeat(30), { chapters: 8, wedding: 2 })
            .replace('第3章 风起', '第3章 洞房花烛，一夜无话').replace('第2章第1段的山道上', '第2章第1段的山道上，说起村里谁家要办洞房');
        const sections = bookSections(text);
        const { candidates } = scanCandidates(text, sections);
        assert.equal(candidates.length, 1);
        assert.equal(candidates[0].kind, 'plain');
        assert.equal(candidates[0].section.title, '第2章 风起');
    });

    test('旧进度的跳过词里还留着「一夜无话」：按一笔带过的说法算，不重复', () => {
        const { text, sections } = setup('　　当夜两人入了洞房。红烛摇曳，一夜无话。\n');
        const [hit] = likely(text, sections, { skipWords: ['一夜无话', '红烛', '翌日'] });
        assert.equal(hit.skipHits.filter(item => item.word === '一夜无话').length, 1);
        assert.ok(hit.skipHits.find(item => item.word === '一夜无话').strong);
    });

    test('候选太多时先丢只是提到的', () => {
        let text = '';
        for (let i = 1; i <= 400; i++) text += `第${i}章 风起\n　　有人说起洞房的旧俗。\n${'　　闲话几句。\n'.repeat(40)}`;
        text += '第401章 风起\n　　当夜两人入了洞房，一夜无话。\n　　闲话几句。\n';
        const { candidates, truncated } = scanCandidates(text, bookSections(text));
        assert.equal(candidates.length, 300);
        assert.equal(truncated, 101);
        assert.equal(candidates.at(-1).kind, 'skip');
    });
});

describe('扫描命中的位置', () => {
    test('一句话的范围：不出这一段，跳过句首空白，句末引号算在内', () => {
        const text = '　　他说：“走吧。”两人便下了山。山下有座庙。\n　　第二段。\n';
        const index = buildParagraphs(text);
        const sentence = sentenceAt(text, index, text.indexOf('下了山'));
        assert.equal(text.slice(sentence.start, sentence.end), '两人便下了山。');
        assert.equal(sentence.first, false);
        assert.equal(sentence.last, false);
        const first = sentenceAt(text, index, text.indexOf('走吧'));
        assert.equal(text.slice(first.start, first.end), '他说：“走吧。”');
        assert.equal(first.first, true);
        const last = sentenceAt(text, index, text.indexOf('庙'));
        assert.equal(last.last, true);
    });

    test('有一笔带过的说法：只换掉它所在的那句话', () => {
        const env = setup('　　当夜两人拜堂成亲，入了洞房。红烛摇曳，一夜无话。\n　　翌日清晨，苏晴早早起身。\n');
        const [candidate] = likely(env.text, env.sections);
        const spot = scanSpot({ ...env, candidate });
        assert.equal(spot.replace, true);
        assert.equal(spot.elided, '一夜无话');
        assert.equal(env.text.slice(spot.at.start, spot.at.end), '红烛摇曳，一夜无话。');
        assert.equal(spot.id, `p${spot.at.start}`);
        assert.equal(spot.scan.where, 'replace');
        assert.equal(spot.sectionTitle, '第5章 风起');
        // 落成改动：同一段里前面那句原样留着，新内容另起一段，后面接得上
        const result = proseResult(env.text, spot, { content: '烛影里，两人说了半夜的话。\n天快亮时才睡去。', log: '洞房', complete: true, raw: '' }, { style: env.style });
        const out = applyEdits(env.text, [result.patches[0].edit]).text;
        assert.ok(out.includes('　　当夜两人拜堂成亲，入了洞房。\n　　烛影里，两人说了半夜的话。\n　　天快亮时才睡去。\n　　翌日清晨，苏晴早早起身。'));
        assert.ok(!out.includes('一夜无话'));
    });

    test('后面是「翌日」：接在它前一段后面', () => {
        const env = setup('　　当夜两人拜堂成亲，入了洞房，吹熄了红烛。\n　　翌日清晨，苏晴早早起身。\n');
        const [candidate] = likely(env.text, env.sections);
        const spot = scanSpot({ ...env, candidate });
        assert.equal(spot.replace, false);
        assert.equal(spot.scan.where, 'before');
        assert.equal(env.text.slice(spot.at.start, spot.at.end), '　　当夜两人拜堂成亲，入了洞房，吹熄了红烛。');
        const result = proseResult(env.text, spot, { content: '新写的一段。', log: '', complete: true, raw: '' }, { style: env.style });
        const out = applyEdits(env.text, [result.patches[0].edit]).text;
        assert.ok(out.includes('吹熄了红烛。\n　　新写的一段。\n　　翌日清晨'));
    });

    test('「第二天」在同一段的后一句：接在前一句后面，把这一段拆开', () => {
        const env = setup('　　当夜两人入了洞房，放下了床帐。第二天两人去给长辈敬茶。\n');
        const [candidate] = likely(env.text, env.sections, { skipWords: ['第二天'] });
        const spot = scanSpot({ ...env, candidate });
        assert.equal(spot.scan.where, 'before');
        assert.equal(env.text.slice(spot.at.start, spot.at.end), '当夜两人入了洞房，放下了床帐。');
        const result = proseResult(env.text, spot, { content: '新写的一段。', log: '', complete: true, raw: '' }, { style: env.style });
        const out = applyEdits(env.text, [result.patches[0].edit]).text;
        assert.ok(out.includes('　　当夜两人入了洞房，放下了床帐。\n　　新写的一段。\n　　第二天两人去给长辈敬茶。\n'));
    });

    test('场面词和「第二天」在同一句里：这一句就是一笔带过的那句，换掉', () => {
        const env = setup('　　拜堂之后两人入了洞房，第二天日上三竿才起身。\n');
        const [candidate] = likely(env.text, env.sections, { skipWords: ['第二天'] });
        const spot = scanSpot({ ...env, candidate });
        assert.equal(spot.replace, true);
        assert.equal(spot.elided, '第二天');
        assert.equal(env.text.slice(spot.at.start, spot.at.end), '拜堂之后两人入了洞房，第二天日上三竿才起身。');
    });

    test('后面什么都没有：接在最后一个命中的词所在的那一段后面', () => {
        const env = setup('　　当夜两人拜堂成亲，相拥着进了罗帐。\n');
        const [candidate] = likely(env.text, env.sections);
        const spot = scanSpot({ ...env, candidate });
        assert.equal(spot.replace, false);
        assert.equal(spot.scan.where, 'after');
        assert.equal(env.text.slice(spot.at.start, spot.at.end), '　　当夜两人拜堂成亲，相拥着进了罗帐。');
    });

    test('请求里说明是怎么找到的；换掉一句时提醒别丢这句里别的事', () => {
        const env = setup('　　当夜两人拜堂成亲，入了洞房。红烛摇曳，一夜无话。\n');
        const [candidate] = likely(env.text, env.sections);
        const spot = scanSpot({ ...env, candidate });
        const request = atRequest({ title: '红烛记', text: env.text, sections: env.sections, spot, globalWant: '', names: [], log: '' });
        assert.match(request, /【这一处是怎么找到的】.*提到「洞房」，后面紧跟着「.*一夜无话.*」/);
        assert.match(request, /【要换掉的这一句】\n红烛摇曳，一夜无话。/);
        assert.match(request, /这句里交代的别的事/);
        // 之前的原文停在要换掉的那句前面，同一段的前半句在里面
        assert.match(request, /入了洞房。\n\n【要换掉的这一句】/);
        const again = atRequest({ title: '红烛记', text: env.text, sections: env.sections, spot, globalWant: '', names: [], log: '', nudge: retryNudge('missing') });
        assert.ok(again.trimEnd().endsWith(retryNudge('missing')));
    });
});

describe('让模型先筛一遍', () => {
    test('片段范围不出这一章；按字数和个数分批', () => {
        let scene = '';
        for (let i = 0; i < 25; i++) scene += `　　这是第${i}次：当夜两人入了洞房，一夜无话。\n${'　　闲话几句，说的都是些不相干的事情。\n'.repeat(100)}`;
        const { text, sections } = setup(scene);
        const candidates = likely(text, sections);
        assert.equal(candidates.length, 25);
        const [start, end] = triageRange(text, candidates[0]);
        assert.ok(start >= candidates[0].section.start && end <= candidates[0].section.end);
        assert.ok(end - start <= 1100);
        const batches = triageBatches(text, candidates);
        assert.equal(batches.flat().length, 25);
        assert.ok(batches.every(batch => batch.length <= TRIAGE_MAX));
        assert.ok(batches.every(batch => batch.reduce((sum, item) => sum + triageRange(text, item)[1] - triageRange(text, item)[0], 0) <= 10000));
        const request = triageRequest({ title: '红烛记', text, want: '把洞房写出来', batch: batches[0] });
        assert.match(request, /【作者想补的】\n把洞房写出来/);
        assert.match(request, /＝1＝（第5章 风起；提到「洞房」，后面有「一夜无话」）/);
        assert.match(request, new RegExp(`＝${batches[0].length}＝`));
    });

    test('拆结果：三种判断、人物、漏掉的编号', () => {
        const raw = '1｜是｜林风、苏晴\n2 | 否 | 无\n**3**｜拿不准｜林风\n5｜是\n9｜是｜越界\n1｜否｜重复的不认';
        const { verdicts, missing } = parseTriage(raw, 5);
        assert.deepEqual(verdicts[0], { verdict: 'yes', names: ['林风', '苏晴'] });
        assert.deepEqual(verdicts[1], { verdict: 'no', names: [] });
        assert.deepEqual(verdicts[2], { verdict: 'unsure', names: ['林风'] });
        assert.deepEqual(verdicts[4], { verdict: 'yes', names: [] });
        assert.deepEqual(missing, [3]);
    });

    test('夹着解释的行不认；一行都没有时全算漏掉', () => {
        assert.deepEqual(parseTriage('好的，下面是判断结果：\n这几个片段里第 1 个是洞房。', 2).missing, [0, 1]);
    });
});

describe('成批跑的规则', () => {
    test('报错分四类', () => {
        assert.equal(failureKind('请求失败', ['PROHIBITED_CONTENT']).kind, 'blocked');
        assert.equal(failureKind('API key not valid. Please pass a valid API key.').kind, 'fatal');
        assert.equal(failureKind('余额不足').kind, 'fatal');
        const quota = failureKind('Got response status 429', ['Resource exhausted. Please retry in 12s']);
        assert.equal(quota.kind, 'quota');
        assert.equal(quota.wait, 14);
        assert.equal(failureKind('socket hang up').kind, 'other');
        // 只回了一句 Bad Request：多半是被拦，不当成参数错误停下
        assert.equal(failureKind('Bad Request').kind, 'other');
    });

    test('写出来的有没有问题、要不要自动再写一次', () => {
        const env = setup('　　当夜两人入了洞房。红烛摇曳，一夜无话。\n');
        const [candidate] = likely(env.text, env.sections);
        const spot = scanSpot({ ...env, candidate, target: 1500 });
        const make = parsed => proseResult(env.text, spot, { log: '', complete: true, raw: parsed.content ?? '', ...parsed }, { style: env.style });
        const good = make({ content: '写得够长的一段正文。'.repeat(80) });
        const short = make({ content: '只写了一句。' });
        const refusal = make({ content: '抱歉，我不能继续写这段内容。' });
        const missing = make({ content: '', missing: true, raw: '状态栏……' });
        assert.equal(resultTrouble(good), '');
        assert.equal(resultTrouble(short), 'short');
        assert.equal(resultTrouble(refusal), 'refusal');
        assert.equal(resultTrouble(missing), 'missing');
        assert.equal(checkProse({ content: '只写了一句。', complete: true }, { target: 1500 }).doubt, 'short');
        assert.ok(countsAsFailure('missing') && countsAsFailure('refusal') && !countsAsFailure('short') && !countsAsFailure(''));
        assert.match(retryNudge('missing'), /〓正文〓/);
        assert.match(retryNudge('short'), /太短/);
        assert.equal(retryNudge(''), '');
        // 第二次连正文都没有而第一次有：留第一次；否则用第二次
        assert.equal(betterResult(short, missing), short);
        assert.equal(betterResult(short, good), good);
        assert.equal(betterResult(missing, short), short);
        assert.equal(STOP_AFTER, 3);
    });

    test('查后文「不用改」不算有问题', () => {
        assert.equal(resultTrouble({ patches: [{ fixed: true, same: true, on: false }] }), '');
    });
});

describe('导出：标记与进度换算', () => {
    test('新写的内容前后加标记，贴着正文、不另起一段；删掉的不加', () => {
        const edits = [
            { start: 10, end: 10, insert: '\n　　第一段。\n　　第二段。' },
            { start: 30, end: 40, insert: '' },
            { start: 50, end: 60, insert: '换成的一段。\n' },
        ];
        const marked = markEdits(edits);
        assert.equal(marked[0].insert, `\n　　${MARK_OPEN}第一段。\n　　第二段。${MARK_CLOSE}`);
        assert.equal(marked[1], edits[1]);
        assert.equal(marked[2].insert, `${MARK_OPEN}换成的一段。${MARK_CLOSE}\n`);
    });

    test('原书读到的位置在加料版里是百分之几', () => {
        const total = 1000;
        // 前面加了 1000 字：原来的 50% 现在在 75%
        assert.equal(mapPercent(total, [{ start: 100, end: 100, insert: 'x'.repeat(1000) }], 50), 75);
        // 加在读到的位置之后：位置不动，百分比变小
        assert.equal(mapPercent(total, [{ start: 900, end: 900, insert: 'x'.repeat(1000) }], 50), 25);
        // 正好加在读到的位置上：算还没读
        assert.equal(mapPercent(total, [{ start: 500, end: 500, insert: 'x'.repeat(1000) }], 50), 25);
        // 重叠的只算先出现的那处，和合成时一样
        assert.equal(mapPercent(total, [{ start: 100, end: 200, insert: '' }, { start: 150, end: 150, insert: 'x'.repeat(500) }], 50), 44.4);
        assert.equal(mapPercent(total, [], 37.5), 37.5);
    });
});
