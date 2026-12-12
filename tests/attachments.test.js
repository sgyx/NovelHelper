import test, { describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { attachmentNote, loadAttachments } from '../attachments.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(table) {
    const calls = [];
    globalThis.fetch = async url => {
        calls.push(url);
        if (!(url in table)) return { ok: false, status: 404, text: async () => 'not found' };
        return { ok: true, status: 200, text: async () => table[url] };
    };
    return calls;
}

describe('loadAttachments', () => {
    test('读出内容按消息对象归组，读不到的记下文件名，不影响别的', async () => {
        const a = { is_user: true, mes: '看看', extra: { files: [{ url: '/f/a1', name: '大纲.md' }, { url: '/f/gone', name: '旧稿.md' }] } };
        const b = { is_user: true, mes: '', extra: { files: [{ url: '/f/b', name: '人物.md' }] } };
        const calls = stubFetch({ '/f/a1': '第一卷', '/f/b': '林远' });
        const result = await loadAttachments({ chat: [{ is_user: false, mes: '问候' }, a, b], getRequestHeaders: () => ({}) });
        assert.deepEqual(result.files.get(a), [{ name: '大纲.md', text: '第一卷' }]);
        assert.deepEqual(result.files.get(b), [{ name: '人物.md', text: '林远' }]);
        assert.equal(result.count, 2);
        assert.equal(result.chars, 5);
        assert.deepEqual(result.failed, ['旧稿.md']);
        assert.equal(calls.length, 3);
    });

    test('同一个链接只下载一次；附件自带 text 的不发请求', async () => {
        const a = { is_user: true, mes: 'x', extra: { files: [{ url: '/f/cache', name: 'c.md' }, { url: '/f/inline', name: 'i.md', text: '自带' }] } };
        const calls = stubFetch({ '/f/cache': '缓存' });
        await loadAttachments({ chat: [a] });
        const again = await loadAttachments({ chat: [a] });
        assert.deepEqual(calls, ['/f/cache']);
        assert.deepEqual(again.files.get(a).map(file => file.text), ['缓存', '自带']);
    });

    test('没有附件时什么都不请求', async () => {
        const calls = stubFetch({});
        const result = await loadAttachments({ chat: [{ is_user: true, mes: 'hi' }] });
        assert.equal(result.count, 0);
        assert.equal(calls.length, 0);
        assert.equal(attachmentNote(result), '');
    });
});

describe('attachmentNote', () => {
    test('读到的、读不到的分别说；普通开书才建议导入已有大纲', () => {
        const result = { count: 1, chars: 12000, failed: ['旧稿.md'] };
        const plain = attachmentNote(result);
        assert.match(plain, /1 个附件（约 12000 字）/);
        assert.match(plain, /《旧稿.md》读不到/);
        assert.ok(!plain.includes('导入已有大纲'));
        assert.match(attachmentNote(result, { suggestDraft: true }), /导入已有大纲/);
    });

    test('全都读不到时不建议导入（没读到内容，不知道是不是大纲）', () => {
        const note = attachmentNote({ count: 0, chars: 0, failed: ['a.md'] }, { suggestDraft: true });
        assert.match(note, /读不到/);
        assert.ok(!note.includes('导入已有大纲'));
    });
});
