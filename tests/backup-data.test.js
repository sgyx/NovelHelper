// 整本书备份：哪些东西算这本书的、文件校验、恢复时的覆盖判断。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BACKUP_FORMAT, BACKUP_VERSION, backupFileName, baseBookName, buildBackup, chatFileName, describeBackup, parseBackup, relatedBookNames, relatedChats, restoreConflicts,
} from '../backup-data.js';

const NAMES = [
    '剑', '剑来', '〔快照〕剑·开书时', '〔快照〕剑·第1卷末', '〔快照〕剑来·第1卷末', '剑·重写第2卷', '剑来·重写第1卷',
    '〔快照〕剑·重写第2卷·第2卷末', '写作规范',
];

test('重写副本的书名还原成主书名', () => {
    assert.equal(baseBookName('剑·重写第2卷'), '剑');
    assert.equal(baseBookName('剑'), '剑');
    assert.equal(baseBookName('剑·重写第2卷外传'), '剑·重写第2卷外传');
});

test('相关世界书：主书、快照、重写副本，不带上名字相近的另一本书', () => {
    assert.deepEqual(relatedBookNames(NAMES, '剑'), ['剑', '〔快照〕剑·开书时', '〔快照〕剑·第1卷末', '剑·重写第2卷', '〔快照〕剑·重写第2卷·第2卷末']);
    assert.deepEqual(relatedBookNames(NAMES, '剑来'), ['剑来', '〔快照〕剑来·第1卷末', '剑来·重写第1卷']);
});

test('相关对话按绑定的世界书挑，没有文件名的跳过', () => {
    const chats = [
        { file_name: 'a.jsonl', chat_metadata: { world_info: '剑' } },
        { file_name: 'b.jsonl', chat_metadata: { world_info: '剑·重写第2卷' } },
        { file_name: 'c.jsonl', chat_metadata: { world_info: '剑来' } },
        { file_name: 'd.jsonl', chat_metadata: {} },
        { chat_metadata: { world_info: '剑' } },
        null,
    ];
    const picked = relatedChats(chats, relatedBookNames(NAMES, '剑'), 'world_info').map(chat => chat.file_name);
    assert.deepEqual(picked, ['a.jsonl', 'b.jsonl']);
});

test('对话文件名去掉 .jsonl 后缀', () => {
    assert.equal(chatFileName('剑 第1卷.jsonl'), '剑 第1卷');
    assert.equal(chatFileName('剑 第1卷.JSONL'), '剑 第1卷');
    assert.equal(chatFileName('剑 第1卷'), '剑 第1卷');
});

function sample() {
    return buildBackup({
        book: '剑',
        character: { name: '写手', avatar: 'writer.png' },
        worldBooks: [{ name: '剑', data: { entries: { 0: { uid: 0 }, 1: { uid: 1 } } } }, { name: '〔快照〕剑·开书时', data: { entries: {} } }],
        chats: [{ fileName: '剑 第1卷.jsonl', messages: [{ chat_metadata: {} }, { mes: '一' }, { mes: '二' }] }],
        registry: { epoch: 1, merges: [{ epoch: 1, from: 1, to: 1 }] },
        extensionVersion: '1.0.0',
        exportedAt: '2026-12-07T00:00:00.000Z',
    });
}

test('打包后能原样解析回来', () => {
    const backup = sample();
    assert.equal(backup.format, BACKUP_FORMAT);
    assert.equal(backup.version, BACKUP_VERSION);
    assert.equal(backup.chats[0].fileName, '剑 第1卷');
    const parsed = parseBackup(JSON.stringify(backup));
    assert.equal(parsed.book, '剑');
    assert.equal(parsed.worldBooks.length, 2);
    assert.deepEqual(parsed.chats[0].messages, backup.chats[0].messages);
    assert.deepEqual(parsed.registry, { epoch: 1, merges: [{ epoch: 1, from: 1, to: 1 }], voice: {} });
    assert.equal(parsed.extensionVersion, '1.0.0');
});

test('坏文件一律拒绝，不恢复半本', () => {
    const good = sample();
    const cases = [
        ['不是 json', /不是 JSON/],
        [JSON.stringify({ format: 'other' }), /不是「小说写作助手」/],
        [JSON.stringify({ ...good, version: 0 }), /版本号/],
        [JSON.stringify({ ...good, version: BACKUP_VERSION + 1 }), /更新版本/],
        [JSON.stringify({ ...good, book: '' }), /没有书名/],
        [JSON.stringify({ ...good, worldBooks: [] }), /没有世界书/],
        [JSON.stringify({ ...good, worldBooks: [{ name: '剑', data: {} }] }), /第 1 本世界书已损坏/],
        [JSON.stringify({ ...good, worldBooks: [{ name: '别的书', data: { entries: {} } }] }), /没有主世界书/],
        [JSON.stringify({ ...good, chats: [{ fileName: 'x', messages: [] }] }), /第 1 个对话已损坏/],
        [JSON.stringify({ ...good, chats: [{ fileName: '', messages: [{}] }] }), /第 1 个对话已损坏/],
    ];
    for (const [text, pattern] of cases) assert.throws(() => parseBackup(text), pattern);
});

test('没有合并记录、没有对话的备份也能解析', () => {
    const { registry, chats, ...rest } = sample();
    const parsed = parseBackup({ ...rest });
    assert.deepEqual(parsed.registry, { epoch: 0, merges: [], voice: {} });
    assert.deepEqual(parsed.chats, []);
});

test('覆盖判断：同名才算，大小写和 .jsonl 后缀不影响', () => {
    const backup = parseBackup(sample());
    const conflicts = restoreConflicts(backup, ['剑', '写作规范'], ['剑 第1卷.jsonl', '别的对话.jsonl']);
    assert.deepEqual(conflicts, { worldBooks: ['剑'], chats: ['剑 第1卷'] });
    const latin = parseBackup({ ...sample(), book: 'Sword', worldBooks: [{ name: 'Sword', data: { entries: {} } }] });
    assert.deepEqual(restoreConflicts(latin, ['sword'], []).worldBooks, ['Sword']);
    assert.deepEqual(restoreConflicts(backup, [], []), { worldBooks: [], chats: [] });
});

test('摘要：消息数不算对话文件的元数据头', () => {
    assert.deepEqual(describeBackup(parseBackup(sample())), { books: 2, snapshots: 1, entries: 2, chats: 1, messages: 2 });
});

test('备份文件名带书名和时间，去掉文件名里不能用的字符', () => {
    assert.equal(backupFileName('剑/来', new Date(2026, 11, 7, 9, 5)), '剑_来_整本备份_20261207-0905.json');
});

test('备份带上文风记录：registry 里的 voice 原样往返', () => {
    const voice = { baseline: { at: 'x', stats: { sentence: 18 } }, hinted: true };
    const text = JSON.stringify(buildBackup({ book: '书', character: { name: 'A', avatar: 'a.png' }, worldBooks: [{ name: '书', data: { entries: {} } }], chats: [], registry: { epoch: 0, merges: [], voice } }));
    assert.deepEqual(parseBackup(text).registry.voice, voice);
});

test('合并重写记一次 epoch 时不冲掉文风记录', async () => {
    const { bookRegistry, recordMerge, saveVoiceRecord } = await import('../settings.js');
    const context = { extensionSettings: {}, saveSettingsDebounced() {} };
    saveVoiceRecord(context, '书', { hinted: true });
    recordMerge(context, '书', 2, null);
    const registry = bookRegistry(context, '书');
    assert.equal(registry.epoch, 1);
    assert.deepEqual(registry.voice, { hinted: true });
});
