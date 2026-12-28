import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyRun, readRun, appendLog, parseVerdict, dropEchoLines, hasIssues, retryDelay, VERDICT_LABELS,
    textKey, reviewFits, revisedFits, pendingStillOurs, sentKey, streamBreakReason, classifyError, describeReply,
} from '../autopilot-logic.js';

describe('readRun', () => {
    test('没存过、存的不是对象时给空记录', () => {
        assert.deepEqual(readRun(undefined), emptyRun());
        assert.deepEqual(readRun('x'), emptyRun());
    });

    test('字段类型不对时逐个退回默认', () => {
        const run = readRun({ until: '9', review: 'no', pending: { kind: 'write' }, reviews: [], revised: null, log: {}, lastStop: 'x' });
        assert.deepEqual(run, { ...emptyRun(), review: true });
    });

    test('合法值保留；review 只有明确 false 才关；日志只留最后 300 条', () => {
        const log = Array.from({ length: 350 }, (_, i) => ({ i }));
        const run = readRun({ until: 12, review: false, pending: { kind: 'revise', chapter: 5, baseLength: 3 }, reviews: { 5: 'ok' }, revised: { 5: true }, log, lastStop: { reason: '出错' } });
        assert.equal(run.until, 12);
        assert.equal(run.review, false);
        assert.deepEqual(run.pending, { kind: 'revise', chapter: 5, baseLength: 3 });
        assert.deepEqual(run.reviews, { 5: 'ok' });
        assert.equal(run.log.length, 300);
        assert.deepEqual(run.log[0], { i: 50 });
        assert.deepEqual(run.lastStop, { reason: '出错' });
    });
});

describe('describeReply', () => {
    test('空回复、只有思考、清理后变空分开说', () => {
        assert.match(describeReply({ raw: '...' }), /是空的，接口没给正文/);
        assert.match(describeReply({ raw: '', reasoning: '想一想' }), /只收到思考（约 3 字）/);
        assert.match(describeReply({ raw: '<think>想', visible: '' }), /清理之后是空的，原文开头「<think>想」/);
    });

    test('只有几个字的说明是中途断开；够长的给开头', () => {
        assert.match(describeReply({ raw: '第', visible: '第' }), /只收到约 1 字就结束了.*「第」/);
        const long = '好的，'.repeat(100);
        assert.equal(describeReply({ raw: long, visible: long }), `收到约 300 字，开头「${long.slice(0, 60)}」`);
    });
});

describe('streamBreakReason', () => {
    const named = (name, message) => Object.assign(new Error(message), { name });

    test('认得准的几种说人话，原文都附上', () => {
        assert.match(streamBreakReason(new SyntaxError('Unexpected token')), /不是酒馆认得的格式（SyntaxError: Unexpected token）/);
        assert.match(streamBreakReason(new TypeError("Cannot read properties of undefined (reading 'mes')")), /重新加载了对话/);
        assert.match(streamBreakReason(new TypeError("undefined is not an object (evaluating 'chat[messageId].mes')")), /重新加载了对话/);
        assert.match(streamBreakReason(new TypeError('network error')), /连接断了/);
        assert.match(streamBreakReason(named('AbortError', 'signal is aborted')), /取消了/);
    });

    test('认不出的只给原文，不猜；没拿到错误也说明白', () => {
        assert.equal(streamBreakReason(new Error('奇怪的错')), '流式输出中途断了（Error: 奇怪的错）');
        assert.match(streamBreakReason(null), /没有给出原因/);
    });

    test('断线照常重试；数据流里夹带的 key 无效能认出来', () => {
        assert.equal(classifyError(streamBreakReason(new TypeError('network error'))).kind, 'retry');
        assert.equal(classifyError(streamBreakReason(new SyntaxError('Unexpected token, "invalid api key" is not valid JSON'))).kind, 'fatal');
    });
});

describe('appendLog', () => {
    test('追加带时间戳的条目，不改原数组，最多 300 条', () => {
        const log = [{ msg: 'a' }];
        const next = appendLog(log, { msg: 'b' });
        assert.equal(log.length, 1);
        assert.equal(next[1].msg, 'b');
        assert.ok(!Number.isNaN(Date.parse(next[1].at)));
        assert.equal(appendLog(Array(300).fill({}), { msg: 'c' }).length, 300);
    });
});

describe('parseVerdict', () => {
    test('看最后三行的总体判断', () => {
        assert.equal(parseVerdict('1. 问题……\n\n总体判断：可以定稿'), 'ok');
        assert.equal(parseVerdict('意见\n**小改后定稿**'), 'minor');
        assert.equal(parseVerdict('意见\n总体判断：需要重写\n（以上仅供参考）'), 'rewrite');
    });

    test('正文中间出现的「需要重写这一段」不算', () => {
        assert.equal(parseVerdict('1. 第二段需要重写。\n2. a\n3. b\n4. c\n可以定稿'), 'ok');
    });

    test('「小改后定稿」里也有「定稿」：按小改算', () => {
        assert.equal(parseVerdict('总体判断：小改后定稿，不必重写'), 'minor');
    });

    test('没写判断', () => {
        assert.equal(parseVerdict('只有意见没有结论'), 'unknown');
        assert.equal(parseVerdict(''), 'unknown');
        assert.equal(VERDICT_LABELS.unknown, '没写总体判断');
    });
});

describe('dropEchoLines', () => {
    test('删掉照抄后续章节卡的行（忽略标点）', () => {
        const review = '1. 位置：「林远翻墙」\n建议：提前写出苏晴被魔教掳走，林远独闯魔窟。\n2. 节奏偏快\n总体判断：小改后定稿';
        const result = dropEchoLines(review, ['苏晴被魔教掳走', '']);
        assert.equal(result.dropped, 1);
        assert.equal(result.text, '1. 位置：「林远翻墙」\n2. 节奏偏快\n总体判断：小改后定稿');
    });

    test('没有照抄时原样', () => {
        assert.deepEqual(dropEchoLines(' 意见 ', []), { text: ' 意见 ', dropped: 0 });
        assert.deepEqual(dropEchoLines(null, null), { text: '', dropped: 0 });
    });
});

describe('hasIssues', () => {
    test('只剩总体判断时没有具体意见', () => {
        assert.equal(hasIssues('总体判断：可以定稿'), false);
        assert.equal(hasIssues('\n可以定稿\n'), false);
        assert.equal(hasIssues('短\n可以定稿'), false, '不足 10 个字');
    });

    test('有具体意见', () => {
        assert.equal(hasIssues('1. 位置：「林远翻墙」，翻墙动作过于轻松\n小改后定稿'), true);
    });
});

describe('retryDelay', () => {
    test('越错越慢，最多 30 秒', () => {
        assert.deepEqual([0, 1, 2, 5, 6, 100].map(retryDelay), [5, 5, 10, 25, 30, 30]);
    });
});

describe('报错分类（Gemini 为主）', async () => {
    const { retryAfterSeconds, quotaDelay, clampMaxErrors, MAX_ERRORS } = await import('../autopilot-logic.js');
    const kind = text => classifyError(text).kind;

    test('重试没用的：key、地区、模型名、太长、提示词被拦、参数、每日额度、中转站令牌', () => {
        const fatal = [
            'API key not valid. Please pass a valid API key.',
            'Your API key was reported as leaked. Please use another API key.',
            'Permission denied: Consumer has been suspended. PERMISSION_DENIED',
            'User location is not supported for the API use.',
            'models/gemini-9.0-pro is not found for API version v1beta, or is not supported for generateContent.',
            'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
            'Google AI Studio API returned no candidate\nPrompt was blocked due to : PROHIBITED_CONTENT',
            'Request contains an invalid argument. INVALID_ARGUMENT',
            'Quota exceeded for quota metric GenerateRequestsPerDayPerProjectPerModel-FreeTier',
            '无效的令牌 (request id: 2025)',
            '该令牌额度已用尽',
        ];
        for (const text of fatal) assert.equal(kind(text), 'fatal', text);
    });

    test('酒馆包了一层「Got response status 500」时，先认出提示里的真正原因', () => {
        assert.equal(classifyError('生成失败：Got response status 500\nChat Completion API：API key not valid. Please pass a valid API key.').label, 'API key 无效或没有权限');
        assert.equal(kind('Got response status 500'), 'retry');
    });

    test('限流：按报错里写的时间等，没写等一分钟，最多两分钟', () => {
        const text = 'You exceeded your current quota, please check your plan and billing details. Please retry in 35.12s.';
        assert.equal(kind(text), 'quota');
        assert.equal(retryAfterSeconds(text), 36);
        assert.equal(quotaDelay(text), 38);
        assert.equal(quotaDelay('RESOURCE_EXHAUSTED'), 60);
        assert.equal(quotaDelay('"retryDelay": "900s"'), 120);
        assert.equal(kind('429 Too Many Requests'), 'quota');
    });

    test('偶发的照常重试：过载、500、超时、输出被过滤、回复不像正文、中转站上游繁忙', () => {
        for (const text of [
            'The model is overloaded. Please try again later.',
            'An internal error has occurred. INTERNAL',
            'DEADLINE_EXCEEDED',
            'TypeError: fetch failed',
            'Google AI Studio Candidate text empty',
            '回复只有 15 字，不像一章正文（可能被拦截或中途断了）',
            '当前分组上游负载已饱和，请稍后再试',
        ]) assert.equal(kind(text), 'retry', text);
    });

    test('重试次数：认不出用默认值，超范围夹到范围内', () => {
        assert.equal(clampMaxErrors(undefined), MAX_ERRORS);
        assert.equal(clampMaxErrors('3'), 3);
        assert.equal(clampMaxErrors(0), 1);
        assert.equal(clampMaxErrors(999), 50);
    });
});

describe('审稿记录和正文绑定', () => {
    test('textKey：同样的正文同样的指纹，改一个字就不同', () => {
        assert.equal(textKey('第7章 风起\n正文'), textKey('第7章 风起\n正文'));
        assert.notEqual(textKey('第7章 风起\n正文'), textKey('第7章 风起\n正问'));
    });

    test('审稿意见只对审的那一版有效；旧版本没记指纹的照旧认', () => {
        const saved = { text: '意见', hash: textKey('旧稿') };
        assert.equal(reviewFits(saved, '旧稿'), true);
        assert.equal(reviewFits(saved, '重新生成的新稿'), false);
        assert.equal(reviewFits({ text: '意见' }, '任意'), true);
        assert.equal(reviewFits(undefined, '任意'), false);
    });

    test('「改过一轮」也跟着正文走；旧版本记的 true 照旧认', () => {
        assert.equal(revisedFits(textKey('改后稿'), '改后稿'), true);
        assert.equal(revisedFits(textKey('改后稿'), '回退后重写的稿'), false);
        assert.equal(revisedFits(true, '任意'), true);
        assert.equal(revisedFits(undefined, '任意'), false);
    });
});

describe('pendingStillOurs', () => {
    const instruction = '请写第10章。\n本章补充：无';
    const pending = { kind: 'write', chapter: 10, baseLength: 3, sent: sentKey(instruction) };
    const base = [{ is_user: false, mes: 'a' }, { is_user: true, mes: 'b' }, { is_user: false, mes: 'c' }];

    test('末尾正是那次发送留下的指令和半截回复：可以删', () => {
        assert.equal(pendingStillOurs([...base, { is_user: true, mes: instruction }, { is_user: false, mes: '半截' }], pending), true);
        assert.equal(pendingStillOurs([...base, { is_user: true, mes: ` ${instruction} ` }], pending), true);
    });

    test('之后又写了几章、指令对不上、中间有隐藏消息：一条都不删', () => {
        const later = [...base, { is_user: true, mes: instruction }, { is_user: false, mes: '第10章 正文' }, { is_user: true, mes: '写第11章' }, { is_user: false, mes: '第11章' }];
        assert.equal(pendingStillOurs(later, pending), false);
        assert.equal(pendingStillOurs([...base, { is_user: true, mes: '别的指令' }], pending), false);
        assert.equal(pendingStillOurs([...base, { is_user: true, mes: instruction, is_system: true }], pending), false);
    });

    test('旧版本留下的 pending 没有指令指纹：不删', () => {
        const { sent, ...old } = pending;
        assert.equal(pendingStillOurs([...base, { is_user: true, mes: instruction }], old), false);
    });
});

describe('审稿记录：定稿后也能看审稿原文', () => {
    test('记下原文和处理后的意见，只留最近 10 次，老存档没有这一项按空的读', async () => {
        const { appendReviewLog, readRun, emptyRun, REVIEW_LOG_LIMIT } = await import('../autopilot-logic.js');
        assert.deepEqual(emptyRun().reviewLog, []);
        assert.deepEqual(readRun({ log: [] }).reviewLog, []);
        let list = [];
        for (let i = 1; i <= 12; i++) list = appendReviewLog(list, { chapter: i, verdict: 'minor', sent: `意见${i}`, raw: `<think>想</think>意见${i}`, dropped: 0 });
        assert.equal(list.length, REVIEW_LOG_LIMIT);
        assert.equal(list[0].chapter, 3);
        assert.equal(list.at(-1).raw, '<think>想</think>意见12');
        assert.equal(list.at(-1).sent, '意见12');
        assert.equal(readRun({ reviewLog: [...list, null, 'x'] }).reviewLog.length, REVIEW_LOG_LIMIT);
    });

    test('原文太长截断并注明', async () => {
        const { appendReviewLog } = await import('../autopilot-logic.js');
        const [entry] = appendReviewLog(undefined, { chapter: 1, verdict: 'ok', sent: '可以定稿', raw: '想'.repeat(30005) });
        assert.ok(entry.raw.endsWith('……（后面还有 5 字，没存）'));
    });
});

describe('等回复的表 createWaitClock', async () => {
    const { createWaitClock, clampWaitMinutes, WAIT_MINUTES, WAIT_MINUTES_RANGE } = await import('../autopilot-logic.js');
    const minute = 60 * 1000;
    /** 每 2 秒看一次表，走到 to 为止；返回第一次不为 null 的结果和那时的时间 */
    const run = (clock, from, to) => {
        for (let at = from; at <= to; at += 2000) {
            const why = clock.check(at);
            if (why) return [why, at];
        }
        return null;
    };
    const make = () => createWaitClock({ limit: 10 * minute, settle: 3 * minute, save: 5 * minute, now: 0 });

    test('一直没动静：到上限才算超时', () => {
        assert.deepEqual(run(make(), 0, 20 * minute), ['timeout', 10 * minute]);
    });

    test('流式还在出字就重新计时，写得再久也不算超时', () => {
        const clock = make();
        for (let at = 0; at < 60 * minute; at += 2000) {
            clock.touch(at);
            assert.equal(clock.check(at), null);
        }
    });

    test('正文收全后卡在别的扩展上：settled；扩展处理完、卡在保存上：save', () => {
        const stuck = make();
        stuck.receive(minute);
        assert.deepEqual(run(stuck, 0, 20 * minute), ['settled', 4 * minute]);
        const saving = make();
        saving.receive(minute);
        saving.rendered(2 * minute);
        assert.deepEqual(run(saving, 0, 20 * minute), ['save', 7 * minute]);
    });

    test('收全之后又开始一次生成（工具调用）：重新等回复，不能当成已经写完', () => {
        const clock = make();
        clock.receive(minute);
        clock.restart(2 * minute);
        assert.deepEqual(run(clock, 0, 20 * minute), ['timeout', 12 * minute]);
    });

    test('页面被冻结很久后醒来：先给一点时间，不当场判超时', () => {
        const clock = make();
        assert.equal(clock.check(2000), null);
        assert.equal(clock.check(40 * minute), null);
        assert.equal(run(clock, 40 * minute, 60 * minute)[0], 'timeout');
        assert.ok(run(clock, 40 * minute, 60 * minute)[1] <= 41 * minute);
    });

    test('点重发：没收到回复是重发，正文收全了只跳过收尾，正在存对话不理会', () => {
        const clock = make();
        assert.equal(clock.skip(), 'resend');
        clock.receive(1000);
        assert.equal(clock.skip(), 'settled');
        clock.rendered(2000);
        assert.equal(clock.skip(), null);
    });

    test('分钟数：认不出用默认值，超范围夹到范围内', () => {
        assert.equal(clampWaitMinutes(undefined), WAIT_MINUTES);
        assert.equal(clampWaitMinutes('15'), 15);
        assert.equal(clampWaitMinutes(0), WAIT_MINUTES_RANGE[0]);
        assert.equal(clampWaitMinutes(999), WAIT_MINUTES_RANGE[1]);
    });
});
