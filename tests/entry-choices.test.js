// 合并入口（1.31.0）：选项内容，以及「面板按钮 / 选项点了一定有反应」。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { keepChoices, redoChoices, sourceChoices, startChoices } from '../entry-choices.js';
import { GROUPS } from '../panel.js';

const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const between = (start, end) => {
    const from = index.indexOf(start);
    assert.ok(from >= 0, `index.js 里找不到 ${start}`);
    return index.slice(from, index.indexOf(end, from));
};
const ids = items => items.map(item => item.id);
const find = (items, id) => items.find(item => item.id === id);

test('面板上每个按钮在 handlers 里都有同名键（漏了点上去没反应，也不报错）', () => {
    const handlers = between('const handlers = panelHandlers = {', 'panel = buildPanel(handlers)');
    for (const action of GROUPS.flatMap(group => group.actions)) {
        assert.match(handlers, new RegExp(`\\n\\s+'?${action.id}'?[:,]`), action.id);
    }
});

test('每个选项在 CHOICE_ACTIONS 里都有对应的动作', () => {
    const actions = between('const CHOICE_ACTIONS = {', '};');
    const all = [...startChoices(), ...sourceChoices(), ...redoChoices(), ...keepChoices({ bound: true })];
    for (const { id } of all) assert.match(actions, new RegExp(`\\n\\s+${id}:`), id);
    assert.equal(new Set(ids(all)).size, all.length);
});

test('每个选项都有大白话的标题、功能名和说明', () => {
    for (const item of [...startChoices(), ...sourceChoices(), ...redoChoices(), ...keepChoices()]) {
        assert.ok(item.title && item.name && item.desc && item.icon, item.id);
    }
});

test('没绑书的对话只有两个入口', () => {
    assert.deepEqual(ids(GROUPS.flatMap(group => group.actions).filter(action => action.scope === 'start')), ['startBook', 'fromNovel']);
});

test('开新书：没聊过先推荐去聊，聊过了先推荐建书', () => {
    const fresh = startChoices();
    assert.equal(fresh[0].id, 'talk');
    assert.ok(fresh[0].badge);
    const talked = startChoices({ talked: true });
    assert.equal(talked[0].id, 'newBook');
    assert.ok(talked[0].badge);
    assert.equal(find(talked, 'talk').badge, '');
    assert.deepEqual(ids(fresh).sort(), ids(talked).sort());
});

test('回退：和 rollback.js 的检查一致，点了会被拒的先灰掉写原因', () => {
    const blocked = volume => find(redoChoices(volume), 'rollback').disabled;
    assert.equal(blocked({ archivedThrough: 3, startedThrough: 0 }), '');
    assert.match(blocked({ archivedThrough: 0, startedThrough: 0 }), /还没有定稿/);
    // 续写卷的章号接着原作：定稿数要和开卷时比，不能和 0 比
    assert.match(blocked({ archivedThrough: 300, startedThrough: 300 }), /还没有定稿/);
    assert.match(blocked({ archivedThrough: 9, startedThrough: 0, closed: true }), /重写本卷/);
    assert.match(blocked({ role: 'discussion' }), /讨论对话/);
    assert.match(blocked({ archivedThrough: 3, rolledBack: { toChapter: 2 } }), /已经回退过/);
});

test('重写：正在重写的对话里是合并或放弃，合并完、放弃了恢复成选卷', () => {
    const title = rewrite => find(redoChoices({ rewrite }), 'rewrite').title;
    assert.match(title({ volume: 2 }), /合并或放弃/);
    assert.match(title({ volume: 2, merged: true }), /整卷重写/);
    assert.match(title({ volume: 2, abandoned: true }), /整卷重写/);
    assert.match(title(null), /整卷重写/);
});

test('备份与导出：没有书时仍然能从备份恢复', () => {
    const none = keepChoices();
    assert.ok(find(none, 'exportVolume').disabled);
    assert.ok(find(none, 'cleanSnapshots').disabled);
    assert.ok(!find(none, 'backup').disabled);
    const bound = keepChoices({ bound: true });
    assert.ok(bound.every(item => !item.disabled));
    assert.ok(find(keepChoices({ bound: true, discussion: true }), 'exportVolume').disabled);
    assert.equal(find(keepChoices({ bound: true, light: true }), 'exportVolume').name, '导出本段 txt');
});
