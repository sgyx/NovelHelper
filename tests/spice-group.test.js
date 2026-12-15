import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { bookSections } from '../spice.js';
import { atRequest, buildParagraphs, percentAt, pickStyle, proseResult } from '../spice-pick.js';
import {
    MEET_MAX, groupBlock, groupGate, groupMembers, groupSpot, groupStale, meetings, parsePlan, planRequest, sampleMeetings,
} from '../spice-group.js';

/**
 * 造一本书：每章 6 段旁白，together 里列出的章在第 3 段写两人同时在场。
 * 段落都够长，章与章之间隔得开（不会被并成一处）。
 */
function makeBook({ chapters = 10, together = [2, 5, 8], extra = {} } = {}) {
    let text = '';
    const filler = '山风吹过竹林，远处传来几声鸟叫，村口的老槐树下坐着几个闲聊的人，日头慢慢偏西。'.repeat(8);
    for (let i = 1; i <= chapters; i++) {
        text += `第${i}章 风起\n`;
        for (let p = 0; p < 6; p++) {
            if (p === 2 && together.includes(i)) text += `　　林风推门进来，苏晴正坐在窗下绣花，两人相视一笑（第${i}章）。\n`;
            else text += `　　${filler}\n`;
            if (p === 2 && extra[i]) text += extra[i];
        }
    }
    const sections = bookSections(text);
    const index = buildParagraphs(text);
    return { text, sections, index, style: pickStyle(text, index) };
}

describe('几个人同时出现的地方', () => {
    test('同一段里出现两个人才算，按书里的先后', () => {
        const { text, sections, index } = makeBook({ extra: { 3: '　　林风一个人走在山道上。\n' } });
        const scenes = meetings(text, index, sections, ['林风', '苏晴']);
        assert.equal(scenes.length, 3);
        assert.deepEqual(scenes.map(scene => scene.section), ['第2章 风起', '第5章 风起', '第8章 风起']);
        for (const scene of scenes) {
            assert.ok(text.slice(scene.start, scene.end).includes('苏晴'));
            assert.ok(scene.snippet.includes('林风'));
        }
    });

    test('只写一个名字时就是这个人出现的地方', () => {
        const { text, sections, index } = makeBook({ together: [2], extra: { 6: '　　林风一个人走在山道上。\n' } });
        assert.equal(meetings(text, index, sections, ['林风']).length, 2);
    });

    test('隔得近的几段并成一处，紧跟着只提到一个人的段落也算这场戏', () => {
        const { text, sections, index } = makeBook({
            together: [4],
            extra: { 4: '　　苏晴放下针线，问林风去了哪里。\n　　林风说去镇上买了些东西。\n' },
        });
        const [scene, ...rest] = meetings(text, index, sections, ['林风', '苏晴']);
        assert.equal(rest.length, 0);
        // 第三段只提到林风，但紧挨着，还是这场戏：接在它后面，不把一问一答切开
        assert.equal(scene.paras, 2);
        assert.equal(scene.last - scene.first, 2);
        assert.ok(text.slice(index.starts[scene.last], index.ends[scene.last]).includes('买了些东西'));
    });

    test('上一章结尾和下一章开头隔得再近也不并', () => {
        const { text, sections, index } = makeBook({ together: [3, 4] });
        // 把「隔得近」放宽到整本书，只剩「同一章」这一条拦着
        const scenes = meetings(text, index, sections, ['林风', '苏晴'], { gap: text.length });
        assert.deepEqual(scenes.map(scene => scene.section), ['第3章 风起', '第4章 风起']);
    });

    test('清单太长时均匀取，头尾都在', () => {
        const picked = sampleMeetings(1000, MEET_MAX);
        assert.equal(picked.length, MEET_MAX);
        assert.equal(picked[0], 0);
        assert.equal(picked.at(-1), 999);
        assert.deepEqual(sampleMeetings(4, MEET_MAX), [0, 1, 2, 3]);
    });
});

describe('排阶段表', () => {
    test('请求里有暗线、人物、步数和编号清单', () => {
        const { text, sections, index } = makeBook();
        const scenes = meetings(text, index, sections, ['林风', '苏晴']);
        const request = planRequest({ title: '竹林记', text, want: '两人私下早有情意', names: ['林风', '苏晴'], scenes, picked: [0, 1, 2], steps: 3 });
        assert.match(request, /【作者想加的暗线】\n两人私下早有情意/);
        assert.match(request, /【大约分几步】3 处/);
        assert.match(request, /^1｜第2章 风起｜全书 [\d.]+%｜/m);
        assert.match(request, /^3｜第8章 风起｜/m);
        assert.match(request, /共 3 处/);
    });

    test('拆出设定和各处的推进，编号超出、重复的不认', () => {
        const raw = '〓设定〓\n两人早有情意，谁也没说破。\n〓阶段〓\n**3**｜终于说破，约定不告诉旁人\n1｜第一次单独说话\n1｜重复的一行\n9｜超出清单\n第2处：互相留意\n【完】';
        const plan = parsePlan(raw, 4);
        assert.equal(plan.setting, '两人早有情意，谁也没说破。');
        assert.deepEqual(plan.steps, [{ n: 1, step: '第一次单独说话' }, { n: 2, step: '互相留意' }, { n: 3, step: '终于说破，约定不告诉旁人' }]);
        assert.equal(plan.complete, true);
        assert.equal(plan.missing, false);
    });

    test('没写标记也能认出阶段行；一行都没有算没按格式写', () => {
        assert.deepEqual(parsePlan('1｜初见\n2｜再见', 2).steps.map(step => step.n), [1, 2]);
        assert.equal(parsePlan('我觉得这个想法很好。', 3).missing, true);
    });
});

describe('组里的一处', () => {
    function group() {
        const book = makeBook();
        const scenes = meetings(book.text, book.index, book.sections, ['林风', '苏晴']);
        const spots = scenes.map((scene, i) => groupSpot({ ...book, scene, step: `第 ${i + 1} 步`, group: 'g1', target: 0 }));
        return { ...book, scenes, spots };
    }

    test('接在这一处最后一段后面，id 带组名，不和自己点的 p<start> 撞', () => {
        const { text, index, scenes, spots } = group();
        const [spot] = spots;
        assert.equal(spot.id, `g1-${index.starts[scenes[0].last]}`);
        assert.equal(spot.replace, false);
        assert.equal(spot.at.end, index.ends[scenes[0].last]);
        assert.equal(spot.step, '第 1 步');
        assert.ok(text.slice(spot.at.start, spot.at.end).includes('苏晴'));
    });

    test('前一处没写成或没勾，后面的先挂着', () => {
        const { text, index, sections, style, spots } = group();
        const others = [{ id: 'p1', pos: 0, group: undefined }];
        const all = [...others, ...spots];
        assert.equal(groupGate(all, spots[0]), null);
        assert.deepEqual(groupGate(all, spots[2]), { order: 1, spot: spots[0] });
        spots[0].result = { ...proseResult(text, spots[0], { content: '两人说了几句话。', log: '第一次说话', complete: true, missing: false, raw: '' }, { style }), at: 1 };
        assert.deepEqual(groupGate(all, spots[2]), { order: 2, spot: spots[1] });
        spots[0].result.patches[0].on = false;
        assert.equal(groupGate(all, spots[1])?.order, 1);
        assert.equal(index.count > 0 && sections.length > 0, true);
    });

    test('前面重写过的标出来', () => {
        const { text, style, spots } = group();
        const write = (spot, at) => {
            spot.result = { ...proseResult(text, spot, { content: '新写的一场。', log: '记录', complete: true, missing: false, raw: '' }, { style }), at };
        };
        write(spots[0], 10);
        write(spots[1], 20);
        assert.deepEqual(groupStale(spots, spots[1]), []);
        write(spots[0], 30);
        assert.deepEqual(groupStale(spots, spots[1]), [1]);
        assert.deepEqual(groupStale(spots, spots[2]), []);
    });

    test('写的时候带上设定、阶段表、前面几处的记录，只写到这一步', () => {
        const { text, sections, style, spots } = group();
        spots[0].result = { ...proseResult(text, spots[0], { content: '两人说了几句话。', log: '第一次单独说话，彼此留意', complete: true, missing: false, raw: '' }, { style }), at: 1 };
        const block = groupBlock({
            group: { id: 'g1', want: '两人早有情意', setting: '两人早有情意，谁也没说破' }, spots, spot: spots[1],
            percentOf: pos => percentAt(text.length, pos),
        });
        assert.match(block, /【这条暗线的设定】（作者定的，算数）\n两人早有情意，谁也没说破/);
        assert.match(block, /第 1 处（第2章 风起 · 全书 [\d.]+%）：第 1 步（已写）/);
        assert.match(block, /第 2 处（.*）：第 2 步 {2}← 这一处/);
        assert.match(block, /第 3 处（.*）：第 3 步$/m);
        assert.match(block, /【这条暗线前面几处已经写了什么】\n第 1 处：第一次单独说话，彼此留意/);
        assert.match(block, /【这一处推进到哪一步】\n第 2 步\n这一处只写到这一步/);
        const request = atRequest({ title: '竹林记', text, sections, spot: spots[1], globalWant: '', names: ['林风', '苏晴'], log: '', group: block });
        assert.match(request, /（按下面这条暗线的设定和阶段表写这一处。）/);
        assert.ok(request.indexOf('【这条暗线的设定】') < request.indexOf('【位置之前的原文'));
        assert.match(request, /【在这里写】/);
    });

    test('第一处没有前面的记录；组里的成员按位置排', () => {
        const { text, spots } = group();
        const shuffled = [spots[2], spots[0], spots[1]];
        assert.deepEqual(groupMembers(shuffled, 'g1'), spots);
        const block = groupBlock({ group: { want: '两人早有情意' }, spots: shuffled, spot: spots[0], percentOf: pos => percentAt(text.length, pos) });
        assert.doesNotMatch(block, /前面几处已经写了什么/);
        assert.match(block, /【这条暗线的设定】（作者定的，算数）\n两人早有情意/);
    });
});
