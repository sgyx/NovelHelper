import test from 'node:test';
import assert from 'node:assert/strict';
import { RESULTS_KEY, createKeeper } from '../dialog-results.js';

/** 假酒馆：和真的一样，updateChatMetadata 换成新对象，旧的 context 拿着的还是旧元数据 */
function tavern({ book = '剑', chatId = '卷一' } = {}) {
    const state = { metadata: book ? { world_info: book } : {}, chatId, saves: 0, fail: false };
    const getContext = () => ({
        characters: [{ avatar: 'a.png', data: {} }], characterId: 0, chatId: state.chatId, chatMetadata: state.metadata,
        updateChatMetadata: values => { state.metadata = { ...state.metadata, ...values }; },
        saveMetadata: async () => {
            state.saves++;
            if (state.fail) throw new Error('断网');
        },
    });
    return { state, getContext };
}
const ui = () => {
    const log = { locks: [], notes: [], restored: [] };
    return { log, lock: value => log.locks.push(value), note: text => log.notes.push(text), restore: saved => { log.restored.push(saved); } };
};

test('结果存进对话，重新打开能恢复；没改过关弹窗不再上传', async () => {
    const { state, getContext } = tavern();
    let value = null;
    const first = createKeeper({ getContext, kind: 'closing', collect: () => value });
    await first.save();
    assert.equal(state.saves, 0);
    value = { text: '甲' };
    await first.save();
    await first.close();
    assert.equal(state.saves, 1);

    let shown = null;
    const second = createKeeper({ getContext, kind: 'closing', collect: () => shown });
    const { log, lock, note } = ui();
    await second.open({ lock, note, restore: saved => { shown = { text: saved.text }; } });
    assert.deepEqual(shown, { text: '甲' });
    assert.deepEqual(log.locks, [true, false]);
    await second.close();
    assert.equal(state.saves, 1);
    shown = { text: '手改过' };
    await second.close();
    assert.equal(state.saves, 2);
    assert.equal(state.metadata[RESULTS_KEY].closing.text, '手改过');
});

test('请求没回来时关弹窗：结果照存，再打开等它，不用重新请求', async () => {
    const { getContext } = tavern();
    let value = null;
    let finish;
    const reply = new Promise(resolve => { finish = resolve; });
    let busy = true;
    const first = createKeeper({ getContext, kind: 'plan', collect: () => value, busy: () => busy });
    const work = first.run(async () => {
        value = { text: await reply };
        await first.save();
        busy = false;
        return '';
    });
    await first.close();

    const second = createKeeper({ getContext, kind: 'plan', collect: () => null });
    const view = ui();
    const opening = second.open(view);
    assert.deepEqual(view.log.locks, [true]);
    assert.match(view.log.notes[0], /正在等它/);
    finish('回来了');
    await Promise.all([work, opening]);
    assert.equal(view.log.restored[0].text, '回来了');
    assert.equal(view.log.notes.length, 1);
    // 等过一次就完了，再恢复一次不会报「没成功」
    await second.open(view);
    assert.equal(view.log.notes.length, 1);
});

test('没回来的请求失败了：说清楚原因，之前那份还在', async () => {
    const { getContext } = tavern();
    const first = createKeeper({ getContext, kind: 'plan', collect: () => ({ text: '旧' }) });
    await first.save();
    const work = first.run(async () => '接口超时');
    const second = createKeeper({ getContext, kind: 'plan', collect: () => null });
    const view = ui();
    await second.open(view);
    await work;
    assert.equal(view.log.restored[0].text, '旧');
    assert.match(view.log.notes.at(-1), /接口超时.*再上一次/);
});

test('换了对话不存；别的书的结果不恢复', async () => {
    const { state, getContext } = tavern();
    const keeper = createKeeper({ getContext, kind: 'review', collect: () => ({ text: '甲' }) });
    state.chatId = '卷二';
    await keeper.save();
    assert.equal(state.saves, 0);
    state.chatId = '卷一';
    await keeper.save();
    state.metadata = { ...state.metadata, world_info: '另一本' };
    assert.equal(createKeeper({ getContext, kind: 'review', collect: () => null }).read(), null);
});

test('写回后清掉：不动别的弹窗存的，关弹窗不会存回去，重新请求过的照常存', async () => {
    const { state, getContext } = tavern();
    const other = createKeeper({ getContext, kind: 'lookup', collect: () => ({ answer: '乙' }) });
    await other.save();
    let text = '甲';
    const keeper = createKeeper({ getContext, kind: 'closing', collect: () => ({ text }) });
    await keeper.save();
    keeper.drop();
    assert.equal(state.saves, 2);
    text = '关之前又改了';
    await keeper.close();
    assert.deepEqual(Object.keys(state.metadata[RESULTS_KEY]), ['lookup']);
    await keeper.run(async () => { await keeper.save(); return ''; });
    assert.equal(state.metadata[RESULTS_KEY].closing.text, '关之前又改了');
    await keeper.clear();
    await other.clear();
    assert.equal(state.metadata[RESULTS_KEY], null);
});

test('保存失败不抛错，关弹窗时再试', async () => {
    const { state, getContext } = tavern();
    const warn = console.warn;
    console.warn = () => {};
    const keeper = createKeeper({ getContext, kind: 'closing', collect: () => ({ text: '甲' }) });
    state.fail = true;
    await keeper.save();
    console.warn = warn;
    state.fail = false;
    await keeper.close();
    assert.equal(state.saves, 2);
});

test('恢复时出错：说明原因并放开按钮', async () => {
    const { getContext } = tavern();
    await createKeeper({ getContext, kind: 'closing', collect: () => ({ text: '甲' }) }).save();
    const view = ui();
    await createKeeper({ getContext, kind: 'closing', collect: () => null }).open({ ...view, restore: () => { throw new Error('读不到世界书'); } });
    assert.match(view.log.notes[0], /读不到世界书/);
    assert.equal(view.log.locks.at(-1), false);
});
