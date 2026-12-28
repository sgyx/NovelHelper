import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_KEY, backgroundStream } from '../settings.js';
import { ABORT_NAME, EMPTY_REPLY, STALLED, runTask } from '../llm.js';
import { classifyError } from '../autopilot-logic.js';
import { isTooLongError } from '../chunking.js';
import { streamCurrentConnection } from '../st-api.js';

const task = { system: '审稿', user: '正文', format: '逐条' };

/** 酒馆流式时给的是「产出数据的函数」，每段带到目前为止的全文 */
const chunks = (...texts) => async function* () {
    for (const text of texts) yield { text, swipes: [], state: {} };
};

/** replies 逐次给出 sendRequest 的结果：函数当流式结果，字符串当非流式结果，Error 直接抛 */
function profileContext(replies, settings = {}) {
    const calls = [];
    return {
        calls,
        extensionSettings: { [SETTINGS_KEY]: { routes: { review: { presetMode: 'none', profileId: 'p1' } }, ...settings } },
        substituteParams: text => text,
        saveSettingsDebounced() {},
        ConnectionManagerRequestService: {
            getSupportedProfiles: () => [{ id: 'p1', name: '审稿配置' }],
            constructPrompt: messages => messages,
            sendRequest: async (id, prompt, max, options) => {
                calls.push(options.stream);
                const reply = replies.shift();
                if (reply instanceof Error) throw new Error('API request failed', { cause: reply });
                return typeof reply === 'function' ? reply : { content: reply };
            },
        },
    };
}

test('默认用流式，取最后一段的全文，每收到一段回调一次', async () => {
    const context = profileContext([chunks('', '总体', '总体判断：可以定稿')]);
    let progress = 0;
    assert.equal(await runTask(context, 'review', { ...task, onProgress: () => progress++ }), '总体判断：可以定稿');
    assert.deepEqual(context.calls, [true]);
    // 开始有回应算一次，三段各一次；只在思考、还没有正文的那段也算
    assert.equal(progress, 4);
});

test('老酒馆没有 constructPrompt：消息数组原样交给 sendRequest，流式和非流式都能发', async () => {
    for (const settings of [{}, { backgroundStream: false }]) {
        const context = profileContext([settings.backgroundStream === false ? '总体判断：可以定稿' : chunks('总体判断：可以定稿')], settings);
        const service = context.ConnectionManagerRequestService;
        delete service.constructPrompt;
        const send = service.sendRequest;
        let sent = null;
        service.sendRequest = (id, prompt, ...rest) => {
            sent = prompt;
            return send(id, prompt, ...rest);
        };
        assert.equal(await runTask(context, 'review', task), '总体判断：可以定稿');
        assert.ok(Array.isArray(sent));
        assert.ok(sent.some(message => message.role === 'user' && message.content.includes('正文')));
    }
});

test('选了非流式就不用流式', async () => {
    const context = profileContext(['总体判断：可以定稿'], { backgroundStream: false });
    await runTask(context, 'review', task);
    assert.deepEqual(context.calls, [false]);
    assert.equal(backgroundStream(context), false);
    assert.equal(backgroundStream({ extensionSettings: {} }), true);
});

test('流式回空：改用非流式重发一次，并告诉调用方', async () => {
    const context = profileContext([chunks(), '总体判断：可以定稿']);
    const notes = [];
    await runTask(context, 'review', { ...task, onResend: text => notes.push(text) });
    assert.deepEqual(context.calls, [true, false]);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /空内容.*非流式/);
});

test('流式和非流式都回空：一共只发两次就报错', async () => {
    for (const second of ['', null]) {
        const context = profileContext([chunks(''), second]);
        await assert.rejects(runTask(context, 'review', task), error => error.message === EMPTY_REPLY);
        assert.deepEqual(context.calls, [true, false]);
    }
});

test('接口拒绝流式：改用非流式，报错里是真正的原因', async () => {
    const context = profileContext([new Error('Got response status 400'), new Error('余额不足')]);
    await assert.rejects(runTask(context, 'review', task), /「审稿配置」请求失败：余额不足/);
    assert.deepEqual(context.calls, [true, false]);
});

test('流式的数据格式解析不了：改用非流式', async () => {
    const broken = async function* () {
        yield { text: '半截' };
        JSON.parse('{坏的');
    };
    const context = profileContext([broken, '总体判断：可以定稿']);
    assert.match(await runTask(context, 'review', task), /可以定稿/);
    assert.deepEqual(context.calls, [true, false]);
});

test('连接中断、网关报错：不自动再发一次，也不把半截当成结果', async () => {
    const dropped = async function* () {
        yield { text: '写到一半' };
        throw new TypeError('network error');
    };
    for (const reply of [dropped, new Error('Got response status 504'), new Error('Got response status 524')]) {
        const context = profileContext([reply]);
        await assert.rejects(runTask(context, 'review', task), /请求失败/);
        assert.deepEqual(context.calls, [true]);
    }
});

test('流式收到一半时中止：马上返回，不等下一段', async () => {
    const stuck = async function* () {
        yield { text: '写到一半' };
        await new Promise(() => {});
    };
    const context = profileContext([stuck]);
    const own = new AbortController();
    const running = runTask(context, 'review', { ...task, signal: own.signal });
    setTimeout(() => own.abort(), 10);
    await assert.rejects(running, error => error.name === ABORT_NAME);
    assert.deepEqual(context.calls, [true]);
});

test('正文写到一半 3 分钟没有新内容就报错并断开；还在思考时不拦', async () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'] });
    // 让等着的 promise 都跑完
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const pass = async minutes => {
        for (let i = 0; i < minutes * 12; i++) mock.timers.tick(5000);
        await settle();
    };
    try {
        let next = null;
        const slow = async function* () {
            yield { text: '' };
            await new Promise(resolve => { next = resolve; });
            yield { text: '写到一半' };
            await new Promise(() => {});
        };
        const context = profileContext([slow]);
        let used = null;
        const { sendRequest } = context.ConnectionManagerRequestService;
        context.ConnectionManagerRequestService.sendRequest = (id, prompt, max, options) => { used = options.signal; return sendRequest(id, prompt, max, options); };
        let result = null;
        const running = runTask(context, 'review', task).catch(error => { result = error; });
        await settle();
        await pass(8);
        assert.equal(result, null, '思考时没有正文，等多久都不拦');
        next();
        await settle();
        await pass(2);
        assert.equal(result, null);
        await pass(2);
        await running;
        assert.match(result.message, /写到一半停住了/);
        assert.equal(used.aborted, true);
        assert.deepEqual(context.calls, [true], '不自动再发一次');
    } finally {
        mock.timers.reset();
    }
    assert.equal(classifyError(STALLED).kind, 'retry');
    assert.equal(isTooLongError(STALLED), false);
});

/* ───── 跟随当前连接 ───── */

/** 够用的事件中心：和酒馆一样逐个等监听器，监听器抛错不影响后面的 */
function fakeEvents() {
    const list = [];
    return {
        list,
        makeFirst: (name, fn) => list.unshift([name, fn]),
        makeLast: (name, fn) => list.push([name, fn]),
        on: (name, fn) => list.push([name, fn]),
        removeListener: (name, fn) => list.splice(list.findIndex(item => item[0] === name && item[1] === fn), 1),
        emit: async (name, data) => {
            for (const [event, fn] of [...list]) if (event === name) await fn(data);
        },
    };
}

function currentConnection() {
    const eventSource = fakeEvents();
    const sent = [];
    let nonStream = 0;
    return {
        sent,
        nonStream: () => nonStream,
        live: {
            mainApi: 'openai',
            eventSource,
            eventTypes: { CHAT_COMPLETION_SETTINGS_READY: 'ready', CHAT_COMPLETION_PROMPT_READY: 'prompt' },
            substituteParams: text => text.replace('{{user}}', '林晚'),
            ChatCompletionService: {
                sendRequest: async (data, extract, signal) => {
                    sent.push({ data, signal });
                    return chunks('好');
                },
            },
        },
        // 和酒馆的 sendOpenAIRequest 一样：先拼参数、发事件，再用传进来的信号发请求
        async send(type, messages, signal) {
            const data = { type, messages: messages.filter(Boolean), stream: false, max_tokens: 300, temperature: 0.7 };
            await eventSource.emit('ready', data);
            signal.throwIfAborted();
            nonStream++;
            return {};
        },
    };
}

test('跟随当前连接：抄下酒馆拼好的参数改成流式发，酒馆自己那次不发', async () => {
    const fake = currentConnection();
    const signal = new AbortController().signal;
    const result = await streamCurrentConnection(fake.live, { messages: [{ role: 'user', content: '{{user}}来了' }], maxTokens: 8192, signal }, fake.send);
    assert.equal(typeof result, 'function');
    assert.equal(fake.nonStream(), 0);
    assert.equal(fake.sent.length, 1);
    const { data } = fake.sent[0];
    assert.equal(data.stream, true);
    assert.equal(data.max_tokens, 8192);
    assert.equal(data.temperature, 0.7);
    assert.equal(data.messages[0].content, '林晚来了');
    assert.equal(fake.sent[0].signal, signal);
    assert.equal(fake.live.eventSource.list.length, 0, '监听器用完要摘掉');
});

test('同时发两个请求不会串；别的扩展把消息整个换掉也认得出来', async () => {
    const fake = currentConnection();
    fake.live.eventSource.on('ready', data => { data.messages = [{ role: 'user', content: data.messages.map(item => item.content).join('+') }]; });
    await Promise.all(['甲', '乙'].map((content, index) => streamCurrentConnection(fake.live, { messages: [{ role: 'system', content }, { role: 'user', content }], maxTokens: 1000 + index }, fake.send)));
    assert.deepEqual(fake.sent.map(({ data }) => [data.messages[0].content, data.max_tokens]).sort(), [['乙+乙', 1001], ['甲+甲', 1000]].sort());
    assert.equal(fake.nonStream(), 0);
});

test('推理模型用的是 max_completion_tokens', async () => {
    const fake = currentConnection();
    fake.live.eventSource.on('ready', data => {
        delete data.max_tokens;
        data.max_completion_tokens = 300;
    });
    await streamCurrentConnection(fake.live, { messages: [{ role: 'user', content: 'x' }], maxTokens: 9000 }, fake.send);
    assert.equal(fake.sent[0].data.max_completion_tokens, 9000);
    assert.equal('max_tokens' in fake.sent[0].data, false);
});

test('文本补全接口、缺了内部函数：返回 null，runTask 直接用 generateRaw，不算重发', async () => {
    const fake = currentConnection();
    const options = { messages: [{ role: 'user', content: 'x' }], maxTokens: 100 };
    assert.equal(await streamCurrentConnection({ ...fake.live, mainApi: 'textgenerationwebui' }, options, fake.send), null);
    assert.equal(await streamCurrentConnection(fake.live, options, undefined), null);

    let calls = 0;
    const notes = [];
    const context = {
        ...fake.live,
        mainApi: 'textgenerationwebui',
        extensionSettings: { [SETTINGS_KEY]: { routes: { review: { presetMode: 'none' } } } },
        saveSettingsDebounced() {},
        generateRaw: async () => { calls++; return '总体判断：可以定稿'; },
    };
    await runTask(context, 'review', { ...task, onResend: text => notes.push(text) });
    assert.equal(calls, 1);
    assert.deepEqual(notes, []);
});

test('酒馆拼参数时出错（没发出事件）：原样抛', async () => {
    const fake = currentConnection();
    await assert.rejects(
        streamCurrentConnection(fake.live, { messages: [{ role: 'user', content: 'x' }], maxTokens: 100 }, async () => { throw new Error('反向代理没配好'); }),
        /反向代理没配好/,
    );
    assert.equal(fake.live.eventSource.list.length, 0);
});
