// 回退时聊天记录从哪里切开（分支起点 / 作废起点）。切点算错不报错：分支里留下旧章节，rehide 还会把它们取消隐藏发给模型
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { hideEndFor, rollbackCut } from '../finalize.js';
import { DISCARDED_FLAG } from '../volume.js';

/** 开场白 + 每章一条「写第N章」指令和一条正文；hiddenThrough 章及以前连指令一起隐藏（酒馆隐藏 = is_system） */
function chatWith(chapters, hiddenThrough = 0) {
    const chat = [{ mes: '开场白', is_user: false }];
    for (let n = 1; n <= chapters; n++) {
        const hidden = n <= hiddenThrough;
        chat.push({ mes: `写第${n}章`, is_user: true, is_system: hidden }, { mes: `第${n}章 标题${n}\n正文正文正文。`, is_user: false, is_system: hidden });
    }
    return chat;
}

describe('回退的切点', () => {
    test('回退到已经被定稿隐藏的章：切在这一章的指令之前，不是第一条没隐藏的章', () => {
        // 定稿了 10 章、只留最近 2 章可见：第 1～8 章都隐藏了
        const chat = chatWith(10, 8);
        assert.equal(chat[rollbackCut(chat, 3) + 1].mes, '写第3章');
        // hideEndFor 是给「隐藏旧章」用的，跳过已隐藏的消息是对的（它们已经藏了），不能拿来当切点
        assert.equal(chat[hideEndFor(chat, 3) + 1].mes, '写第9章');
    });

    test('回退到没隐藏的章照旧', () => {
        const chat = chatWith(10, 8);
        assert.equal(chat[rollbackCut(chat, 9) + 1].mes, '写第9章');
    });

    test('同一章有好几版（旧版本被隐藏）：切在第一版之前', () => {
        const chat = chatWith(4, 0);
        chat.splice(6, 0, { mes: '第3章 标题3\n旧版正文正文。', is_user: false, is_system: true }, { mes: '按审稿意见改', is_user: true, is_system: true });
        assert.equal(chat[5].mes, '写第3章');
        assert.equal(rollbackCut(chat, 3), 4);
    });

    test('上次不建分支回退作废的旧章不算', () => {
        const chat = chatWith(5, 0);
        for (const message of chat.slice(5)) message.extra = { [DISCARDED_FLAG]: { toChapter: 3 } };
        chat.push({ mes: '写第3章', is_user: true }, { mes: '第3章 新标题\n新正文。', is_user: false });
        assert.equal(chat[rollbackCut(chat, 3) + 1].mes, '写第3章');
        assert.equal(rollbackCut(chat, 3), chat.length - 3);
    });

    test('回退到第 1 章也能切（hideEndFor 在第 1 章直接返回 -1）', () => {
        const chat = chatWith(3, 0);
        assert.equal(rollbackCut(chat, 1), 0);
        assert.equal(hideEndFor(chat, 1), -1);
    });

    test('找不到这一章返回 -1', () => {
        assert.equal(rollbackCut(chatWith(3, 0), 7), -1);
    });
});
