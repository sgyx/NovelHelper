import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFor, digestStatus, discussionCount, packRevision, pastedMismatch, readNewBook, sourceKey } from '../newbook-state.js';
import { discussionTranscript } from '../discussion.js';
import { readRevision } from '../draft.js';

describe('新建世界书弹窗的中间结果', () => {
    test('没存过、类型不对时给空值', () => {
        assert.deepEqual(readNewBook(null), { split: null, name: '', material: '', open: '', count: 0, build: null, copied: '' });
        assert.deepEqual(readNewBook({ name: 3, material: [], build: { source: '资料', specs: [] } }), { split: null, name: '', material: '', open: '', count: 0, build: null, copied: '' });
    });

    test('条目里坏掉的项丢掉，缺的字段补上', () => {
        const state = readNewBook({ build: { source: '资料', specs: [null, { title: '沈知微', content: 5 }, { content: '没标题' }], map: [[1, { to: ['outline'] }], 'x'], at: 9 } });
        assert.deepEqual(state.build, { sourceHash: sourceKey('资料'), specs: [{ title: '沈知微', keys: [], content: '5' }], map: [[1, { to: ['outline'] }]], keep: null, at: 9 });
    });

    test('只有资料没变时才恢复条目', () => {
        const state = readNewBook({ build: { source: '## 第一卷\n资料\n', specs: [{ title: '总纲', content: 'x' }] } });
        assert.ok(buildFor(state, '## 第一卷\n资料'));
        assert.equal(buildFor(state, '## 第一卷\n资料改过'), null);
        assert.equal(buildFor(readNewBook(null), '资料'), null);
    });

    test('贴回来的回复：资料中途改过，底稿拦下、普通定案只提醒', () => {
        const { copied } = readNewBook({ copied: sourceKey('大纲') });
        assert.deepEqual(pastedMismatch(copied, ' 大纲\n', { draft: true }), { error: '', note: '' });
        assert.match(pastedMismatch(copied, '大纲改过', { draft: true }).error, /节号对不上/);
        const plain = pastedMismatch(copied, '大纲改过');
        assert.equal(plain.error, '');
        assert.match(plain.note, /改之前的资料/);
        // 没点过「复制提示词」（自己拼的提示词、老数据）不拦也不提
        assert.deepEqual(pastedMismatch(readNewBook({}).copied, '大纲', { draft: true }), { error: '', note: '' });
    });

    test('重开时整理定案那一行的说明', () => {
        assert.equal(digestStatus(readNewBook({ material: '定案', count: 4 }), 4), '已用上次整理的定案资料。');
        assert.match(digestStatus(readNewBook({ material: '定案', open: '分歧', count: 4 }), 7), /没有定论的事项列在上面；之后讨论里又多了 3 条消息/);
        // 手贴的资料（没整理过）不说「上次整理的」
        assert.equal(digestStatus(readNewBook({ material: '手贴的' }), 4), '');
    });

    test('资料只存指纹；老数据存原文的照样认，比对口径同样先 trim', () => {
        const fresh = readNewBook({ build: { sourceHash: sourceKey('## 第一卷\n资料'), specs: [{ title: '总纲', content: 'x' }] } });
        const old = readNewBook({ build: { source: '  ## 第一卷\n资料\n', specs: [{ title: '总纲', content: 'x' }] } });
        for (const state of [fresh, old]) {
            assert.ok(buildFor(state, '## 第一卷\n资料'));
            assert.ok(buildFor(state, '\n## 第一卷\n资料  '));
            assert.equal(buildFor(state, '## 第一卷\n资料。'), null);
            assert.equal(buildFor(state, '## 第一卷\n资 料'), null);
        }
        assert.equal(fresh.build.sourceHash, old.build.sourceHash);
        assert.equal('source' in old.build, false);
        // 秘密拆分同样认老数据的原文
        const split = readNewBook({ split: { source: '资料', items: [] } }).split;
        assert.equal(split.sourceHash, sourceKey(' 资料 '));
        assert.equal(readNewBook({ split: { sourceHash: sourceKey('资料'), items: [] } }).split.sourceHash, split.sourceHash);
        assert.equal(readNewBook({ split: { items: [] } }).split, null);
        // 指纹分得开相近的文字
        const keys = new Set();
        for (let i = 0; i < 5000; i++) keys.add(sourceKey(`资料${i}`));
        assert.equal(keys.size, 5000);
        assert.notEqual(sourceKey('ab'), sourceKey('ba'));
    });

    test('「改之前」和底稿原文一样时不存，读出来一样', () => {
        const revised = { text: '改后', before: '原稿', open: ['分歧'], notes: '改了一节。', tone: 'warn', count: 3, through: 5, at: 1, edited: true };
        const packed = packRevision(revised, '原稿');
        assert.equal('before' in packed, false);
        assert.deepEqual(readRevision({ text: '原稿', revised: packed }), readRevision({ text: '原稿', revised }));
        // 连着落了几次、对比的还是导入原稿；不一样（比如底稿被手动改过）的照存
        assert.equal(packRevision({ ...revised, before: '别的' }, '原稿').before, '别的');
        assert.equal(packRevision({ ...revised, before: '原稿 ' }, '原稿').before, '原稿 ');
    });

    test('讨论条数和拼出来的讨论记录条数一致', () => {
        let seed = 9;
        const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const bodies = ['', '  ', '聊聊', '\n', '定了'];
        for (let round = 0; round < 300; round++) {
            const chat = Array.from({ length: Math.floor(random() * 8) }, () => ({
                mes: bodies[Math.floor(random() * bodies.length)], is_user: random() < 0.5, is_system: random() < 0.2,
            }));
            const files = new Map();
            for (const message of chat) {
                if (random() < 0.3) files.set(message, [{ name: 'a', text: random() < 0.5 ? '  ' : '大纲' }]);
            }
            const from = Math.floor(random() * 3);
            const to = Math.floor(random() * 9);
            for (const range of [{}, { from }, { to }, { from, to }]) {
                for (const withFiles of [null, files]) {
                    assert.equal(discussionCount(chat, undefined, { ...range, files: withFiles }), discussionTranscript(chat, undefined, { ...range, files: withFiles }).count);
                }
            }
        }
    });
});
