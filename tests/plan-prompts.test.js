import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_PROMPT_SETS, firstBlank, promptSetFor } from '../plan-prompts.js';
import { VOICE_END, VOICE_START, summaryIn } from '../voice.js';

describe('定文风那一套', () => {
    const items = PLAN_PROMPT_SETS.voice.items;
    const text = key => items.find(item => item.key === key).text;

    test('文风对话给定文风这套，不落到开书那套', () => {
        assert.equal(promptSetFor({ role: 'discussion', styleChat: { book: '甲' }, cards: [] }), 'voice');
        assert.equal(promptSetFor({ role: 'discussion', cards: [] }), 'newbook');
    });

    test('光标停在第一个要填的空位', () => {
        for (const key of ['wants', 'read', 'try', 'tune', 'merge', 'contrast']) {
            const at = firstBlank(text(key));
            assert.ok(Number.isInteger(at), key);
        }
        assert.ok(text('try').slice(0, firstBlank(text('try'))).endsWith('【场面】\n'));
    });

    test('试写、专项调整、对照正文插入时附上本书要求，别的不附', () => {
        assert.deepEqual(items.filter(item => item.withBookRules).map(item => item.key), ['try', 'tune', 'contrast']);
    });

    test('小结模板自带成对标记，但模板本身不会被当成小结', () => {
        const summary = text('summary');
        assert.ok(summary.includes(`\n${VOICE_START}\n`) && summary.includes(`\n${VOICE_END}`));
        // 模板里两个标记中间是「（正文）」：作者的消息在 latestSummary 里本来就跳过，这里只确认格式能被认出来
        assert.equal(summaryIn(summary), '（正文）');
        assert.match(summary, /不点名具体人物/);
        assert.match(summary, /800 字以内/);
    });
});
