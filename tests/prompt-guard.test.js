import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureInjections, injectionProbe } from '../prompt-guard.js';

const DRAFT = '【作者导入的大纲底稿】下面是作者自己写好的整份大纲《铁与玫瑰》，这个对话里的讨论都以它为基础\n# 设定集\n第1卷';

test('请求里已经有底稿（预设有 Main Prompt）：不重复补', () => {
    const chat = [{ role: 'system', content: `主提示词\n${DRAFT}` }, { role: 'user', content: '先分卷' }];
    assert.equal(ensureInjections(chat, [DRAFT]), 0);
    assert.equal(chat.length, 2);
});

test('预设没有 Main Prompt、底稿被丢掉：补在开头的系统消息后面、第一条对话前面', () => {
    const chat = [{ role: 'system', content: '预设开头' }, { role: 'system', content: '世界书' }, { role: 'user', content: '先分卷' }, { role: 'assistant', content: '好' }];
    assert.equal(ensureInjections(chat, [DRAFT, '']), 1);
    assert.equal(chat.length, 5);
    assert.deepEqual(chat[2], { role: 'system', content: DRAFT });
    assert.equal(chat[3].content, '先分卷');
});

test('没有系统消息：补在最前面；全是系统消息：补在最后', () => {
    const a = [{ role: 'user', content: '先分卷' }];
    ensureInjections(a, [DRAFT]);
    assert.equal(a[0].content, DRAFT);
    const b = [{ role: 'system', content: '预设' }];
    ensureInjections(b, [DRAFT]);
    assert.equal(b[1].content, DRAFT);
});

test('两段都缺合成一条；已有的那段不再补；空的不补', () => {
    const wb = '【现成世界书《旧书》】这个对话在这本世界书的设定上开一本新书。\n【常驻设定】';
    const chat = [{ role: 'user', content: '你好' }];
    assert.equal(ensureInjections(chat, [DRAFT, wb, '  ', null]), 2);
    assert.equal(chat[0].content, `${DRAFT}\n\n${wb}`);
    assert.equal(ensureInjections(chat, [DRAFT, wb]), 0);
});

test('认得被合并、多模态的消息，宏替换只在第一行之后也认得', () => {
    const chat = [{ role: 'user', content: [{ type: 'text', text: `前文\n${injectionProbe(DRAFT)}……` }, { type: 'image_url', image_url: { url: 'x' } }] }];
    assert.equal(ensureInjections(chat, [DRAFT]), 0);
    assert.equal(injectionProbe('  \n标题行\n正文'), '标题行');
    assert.equal(injectionProbe('   '), '');
    assert.equal(injectionProbe('标题行\n正文'), '标题行');
    assert.equal(ensureInjections(null, [DRAFT]), 0);
});
