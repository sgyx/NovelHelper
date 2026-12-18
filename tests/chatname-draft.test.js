// chatname.js（对话命名）与 finalize-draft.js（定稿草稿）
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { isDefaultChatName, chatTitle, uniqueChatName } from '../chatname.js';
import { readDraft, draftUsable, saveDraft, clearDraft, DRAFT_KEY } from '../finalize-draft.js';

describe('isDefaultChatName', () => {
    test('酒馆自动起的名字（新旧两种时间戳、分支）', () => {
        assert.equal(isDefaultChatName('写作助手 - 2026-11-30@10h34m17s494ms'), true);
        assert.equal(isDefaultChatName('2023-5-12 @21h 32m 10s'), true);
        assert.equal(isDefaultChatName('半山私语 第3卷 - Branch #1'), true);
    });

    test('用户自己起的名字', () => {
        assert.equal(isDefaultChatName('半山私语 第3卷'), false);
        assert.equal(isDefaultChatName('2026年的计划'), false);
        assert.equal(isDefaultChatName(null), false);
    });
});

describe('chatTitle', () => {
    test('各种对话', () => {
        assert.equal(chatTitle({ book: ' 半山私语 ', kind: 'volume', volume: 3 }), '半山私语 第3卷');
        assert.equal(chatTitle({ book: '半山私语', kind: 'volume' }), '半山私语 新卷');
        assert.equal(chatTitle({ book: '半山私语', kind: 'plan', volume: 4 }), '半山私语 规划第4卷起');
        assert.equal(chatTitle({ book: '半山私语', kind: 'plan' }), '半山私语 规划后续卷');
        assert.equal(chatTitle({ book: '半山私语', kind: 'rewrite', volume: 2 }), '半山私语 重写第2卷');
        assert.equal(chatTitle({ book: '半山私语', kind: 'rewrite' }), '半山私语 重写本卷');
        assert.equal(chatTitle({ book: '半山私语', kind: 'branch', volume: 2, chapter: 7 }), '半山私语 第2卷 第7章起重写');
        assert.equal(chatTitle({ book: '半山私语', kind: 'branch', chapter: 7 }), '半山私语 第7章起重写');
        assert.equal(chatTitle({ book: '半山私语', kind: 'discussion' }), '半山私语 开书讨论');
        assert.equal(chatTitle({ book: '半山私语', kind: 'continuation' }), '半山私语 续写讨论');
        assert.equal(chatTitle({ book: '半山私语', kind: 'volume', volume: 0 }), '半山私语 新卷', '0 卷不算');
    });
});

describe('uniqueChatName', () => {
    test('重名时加 (2) (3)，比较时忽略大小写和 .jsonl', () => {
        assert.equal(uniqueChatName('书 第1卷', ['别的']), '书 第1卷');
        assert.equal(uniqueChatName('书 第1卷', ['书 第1卷.jsonl']), '书 第1卷 (2)');
        assert.equal(uniqueChatName('Book', new Set(['book', 'BOOK (2).JSONL'])), 'Book (3)');
    });
});

describe('finalize-draft', () => {
    const fakeContext = metadata => {
        const context = {
            chatMetadata: metadata,
            saved: 0,
            updateChatMetadata(patch) { Object.assign(context.chatMetadata, patch); },
            async saveMetadata() { context.saved++; },
        };
        return context;
    };

    test('readDraft 只认有正文的草稿', () => {
        assert.equal(readDraft(fakeContext({})), null);
        assert.equal(readDraft({}), null);
        assert.equal(readDraft(fakeContext({ [DRAFT_KEY]: { manuscript: '' } })), null);
        assert.equal(readDraft(fakeContext({ [DRAFT_KEY]: { manuscript: 5 } })), null);
        const draft = { manuscript: '第5章正文', book: '书' };
        assert.equal(readDraft(fakeContext({ [DRAFT_KEY]: draft })), draft);
    });

    test('draftUsable：同一本书且剧情状态没变', () => {
        const draft = { book: '书', oldState: '截至第4章' };
        assert.equal(draftUsable(draft, '书', '截至第4章'), true);
        assert.equal(draftUsable(draft, '别的书', '截至第4章'), false);
        assert.equal(draftUsable(draft, '书', '截至第5章'), false);
        assert.equal(draftUsable({ book: '书' }, '书', null), true, '都没有剧情状态也算没变');
        assert.equal(draftUsable(null, '书', ''), false);
    });

    test('保存与清除', async () => {
        const context = fakeContext({});
        await saveDraft(context, { manuscript: 'x' });
        assert.deepEqual(context.chatMetadata[DRAFT_KEY], { manuscript: 'x' });
        await clearDraft(context);
        assert.equal(context.chatMetadata[DRAFT_KEY], null);
        assert.equal(context.saved, 2);
        await clearDraft(context);
        assert.equal(context.saved, 2, '没有草稿时不保存');
    });
});

describe('文风对话的名字', () => {
    test('书名 定文风', () => {
        assert.equal(chatTitle({ book: '半山私语', kind: 'voice' }), '半山私语 定文风');
    });
});
