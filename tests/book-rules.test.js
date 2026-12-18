import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BOOK_RULES_TITLE, applyRules, changedRules, mergeMigrated, findRulesEntry, formatRules, keepRules, parseRules, positionText, readRules, voiceBlock, withPlanRules, writeRulesBlock,
} from '../book-rules.js';
import { isRetired } from '../planning.js';
import { isLoreEntry } from '../lore.js';
import { injectionText } from '../volume.js';

const bookWith = (...entries) => ({ entries: Object.fromEntries(entries.map((entry, uid) => [uid, { uid, ...entry }])) });

const rules = (fields = {}) => ({ mode: '', focus: '', pace: '', structure: '', plan: '', write: '', voice: '', ...fields });

describe('parseRules / formatRules', () => {
    test('各栏往返不变', () => {
        const value = rules({ focus: '两人从互相嫌弃到离不开', pace: '舒缓', structure: '长线', plan: '每章 3000 字\n每卷一段扮猪吃虎', write: '主角别太强' });
        assert.deepEqual(parseRules(formatRules(value)), value);
    });

    test('1.1.0 的两栏格式照读', () => {
        assert.deepEqual(parseRules('【排纲要求】\n甲\n\n【正文要求】\n乙'), rules({ plan: '甲', write: '乙' }));
    });

    test('标记行前后有空格、CRLF 照认', () => {
        assert.deepEqual(parseRules(' 【排纲要求】 \r\n甲\r\n【正文要求】\r\n乙'), rules({ plan: '甲', write: '乙' }));
    });

    test('没有标记时整段当排纲要求', () => {
        assert.deepEqual(parseRules('  每章 3000 字  '), rules({ plan: '每章 3000 字' }));
    });

    test('节奏、结构只认列出的选项', () => {
        assert.deepEqual(parseRules('【节奏】很慢\n【结构】单元'), rules({ structure: '单元' }));
    });

    test('只写了正文要求', () => {
        assert.deepEqual(parseRules(formatRules({ write: '对白短句' })), rules({ write: '对白短句' }));
    });
});

describe('applyRules', () => {
    test('新建的是停用条目，不常驻、没有关键词', () => {
        const book = bookWith({ comment: '主角', content: '…' });
        assert.equal(applyRules(book, { plan: '甲', write: '' }), 'created');
        const entry = findRulesEntry(book);
        assert.equal(entry.comment, BOOK_RULES_TITLE);
        assert.equal(entry.disable, true);
        assert.equal(entry.constant, false);
        assert.deepEqual(entry.key, []);
        assert.equal(entry.uid, 1);
        assert.deepEqual(readRules(book), rules({ plan: '甲' }));
    });

    test('只设了定位也建条目', () => {
        const book = bookWith();
        assert.equal(applyRules(book, { pace: '紧凑' }), 'created');
        assert.equal(readRules(book).pace, '紧凑');
    });

    test('用传入的 createEntry 建条目（带酒馆默认字段）', () => {
        const book = bookWith();
        const createEntry = (_name, data) => {
            data.entries[7] = { uid: 7, probability: 100 };
            return data.entries[7];
        };
        applyRules(book, { plan: '甲' }, { createEntry });
        assert.equal(book.entries[7].probability, 100);
        assert.equal(book.entries[7].comment, BOOK_RULES_TITLE);
    });

    test('已有条目就改它，并同步原始数据；被人手动启用了也改回停用', () => {
        const book = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ plan: '旧' }), disable: false });
        const synced = [];
        assert.equal(applyRules(book, { plan: '新', write: '乙' }, { syncOriginal: (_b, uid, key, value) => synced.push([uid, key, value]) }), 'updated');
        assert.deepEqual(readRules(book), rules({ plan: '新', write: '乙' }));
        assert.equal(book.entries[0].disable, true);
        assert.deepEqual(synced, [[0, 'content', formatRules({ plan: '新', write: '乙' })], [0, 'comment', BOOK_RULES_TITLE]]);
        assert.equal(Object.keys(book.entries).length, 1);
    });

    test('1.1.0 的「〔本书要求〕」条目照读，保存时改成新名字', () => {
        const book = bookWith({ comment: '〔本书要求〕', content: '【排纲要求】\n旧\n\n【正文要求】\n', disable: true });
        assert.deepEqual(readRules(book), rules({ plan: '旧' }));
        assert.equal(applyRules(book, { plan: '旧' }), 'updated');
        assert.equal(book.entries[0].comment, BOOK_RULES_TITLE);
        assert.equal(Object.keys(book.entries).length, 1);
    });

    test('内容没变返回 unchanged', () => {
        const book = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ plan: '甲' }), disable: true });
        assert.equal(applyRules(book, { plan: ' 甲 ' }), 'unchanged');
    });

    test('全部清空就删掉条目', () => {
        const book = bookWith({ comment: '主角' }, { comment: BOOK_RULES_TITLE, content: '甲', disable: true });
        assert.equal(applyRules(book, { plan: ' ', write: '' }), 'removed');
        assert.equal(findRulesEntry(book), null);
        assert.equal(applyRules(book, {}), 'unchanged');
    });
});

describe('keepRules', () => {
    test('整本替换时保留目标书现在的设置，不用工作副本里的旧版', () => {
        const working = bookWith({ comment: '主角', content: '新' }, { comment: BOOK_RULES_TITLE, content: formatRules({ plan: '快照时的旧要求' }), disable: true });
        const current = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ plan: '现在的要求' }), disable: true });
        const merged = keepRules(working, current);
        assert.deepEqual(readRules(merged), rules({ plan: '现在的要求' }));
        assert.equal(Object.values(merged.entries).filter(entry => entry.comment === BOOK_RULES_TITLE).length, 1);
        assert.equal(readRules(working).plan, '快照时的旧要求', '不改原对象');
    });

    test('工作副本里是旧名字的条目也去掉', () => {
        const working = bookWith({ comment: '〔本书要求〕', content: '旧', disable: true });
        assert.equal(findRulesEntry(keepRules(working, bookWith())), null);
    });
});

describe('withPlanRules', () => {
    const template = '指令说明\n格式\n收章｜\n\n【卷号】\n\n【本卷主线或调整】\n';

    test('插在第一个填写栏之前，带落实到章节卡的说明', () => {
        const text = withPlanRules(template, rules({ plan: '每卷一段扮猪吃虎' }));
        assert.equal(text, `指令说明\n格式\n收章｜\n\n${text.match(/【本书排纲要求】[^\n]*\n每卷一段扮猪吃虎/)[0]}\n\n【卷号】\n\n【本卷主线或调整】\n`);
        assert.match(text, /必达或重场/);
        assert.match(text, /以调整为准/);
    });

    test('定位按节奏给出主线章节的比例', () => {
        const text = withPlanRules(template, rules({ focus: '感情一点点变近', pace: '舒缓', structure: '单元' }));
        assert.match(text, /【本书定位】[^\n]*\n核心看点：感情一点点变近\n节奏：舒缓。主线推进的章节约占三成/);
        assert.match(text, /结构：单元。/);
        assert.ok(text.indexOf('【本书定位】') < text.indexOf('【卷号】'));
    });

    test('结构选长线时不多写一行', () => {
        assert.doesNotMatch(withPlanRules(template, rules({ pace: '紧凑', structure: '长线' })), /结构：/);
    });

    test('传字符串时当作只有排纲要求', () => {
        assert.match(withPlanRules(template, '甲'), /【本书排纲要求】.*\n甲/);
    });

    test('什么都没设时原样返回', () => {
        assert.equal(withPlanRules(template, rules({ plan: '  ' })), template);
        assert.equal(positionText(rules()), '');
    });

    test('没有填写栏时接在最后', () => {
        assert.match(withPlanRules('只有说明', '甲'), /^只有说明\n\n【本书排纲要求】.*\n甲$/);
    });
});

describe('正文注入', () => {
    const volume = { volume: 2, goal: '', cards: [{ number: 1, title: '入局', must: '进副本', end: '' }], archivedThrough: 0, startedThrough: 0, summaries: {} };

    test('writeRulesBlock 空要求不出任何文字', () => {
        assert.equal(writeRulesBlock(''), '');
        assert.match(writeRulesBlock('主角别太强'), /^【本书正文要求】.*以章节卡和补充为准。\n主角别太强$/);
    });

    test('跟着当前章节卡一起注入', () => {
        const text = injectionText(volume, writeRulesBlock('主角别太强'));
        assert.match(text, /当前章节卡：[\s\S]*【本书正文要求】[\s\S]*主角别太强$/);
    });
});

describe('别的流程不把它当普通条目', () => {
    const entry = { comment: BOOK_RULES_TITLE, content: '甲', disable: true, constant: false, key: [] };

    test('不算退役条目（新旧名字都是）', () => {
        assert.equal(isRetired(entry), false);
        assert.equal(isRetired({ ...entry, comment: '〔本书要求〕' }), false);
        assert.equal(isRetired({ comment: '旧人物', disable: true }), true);
    });

    test('不进人物条目更新', () => {
        assert.equal(isLoreEntry(entry), false);
    });
});

describe('新建世界书带出本书设置', async () => {
    const { proposedEntries } = await import('../book-workflow.js');
    const base = { foundation: '核心', lore: [{ title: '王浩', keywords: ['王浩'], content: '发小' }], outline: '## 第一卷' };

    test('settings 有内容时多一条停用的本书设置', () => {
        const entries = proposedEntries(JSON.stringify({ ...base, settings: { focus: '感情', pace: '舒缓', structure: '', plan: '每章 3000 字', write: '' } }));
        const entry = entries.find(item => item.title === BOOK_RULES_TITLE);
        assert.equal(entry.disable, true);
        assert.equal(entry.constant, false);
        assert.deepEqual(entry.keys, []);
        assert.deepEqual(parseRules(entry.content), rules({ focus: '感情', pace: '舒缓', plan: '每章 3000 字' }));
    });

    test('没有 settings 或全空时不建，也不报错', () => {
        assert.equal(proposedEntries(JSON.stringify(base)).some(item => item.title === BOOK_RULES_TITLE), false);
        assert.equal(proposedEntries(JSON.stringify({ ...base, settings: { focus: ' ' } })).some(item => item.title === BOOK_RULES_TITLE), false);
    });

    test('lore 里冒出本书设置的名字算格式错误', () => {
        assert.throws(() => proposedEntries(JSON.stringify({ ...base, lore: [{ title: BOOK_RULES_TITLE, keywords: [], content: '甲' }] })));
    });
});

describe('审稿带上本书设置', async () => {
    const { buildReviewRequest, REVIEW_INSTRUCTIONS } = await import('../discussion.js');

    test('定位、正文要求、本卷写法有就带，没有就不出这几个键', () => {
        const book = bookWith({ comment: BOOK_RULES_TITLE, content: formatRules({ write: '对白短句' }), disable: true });
        const withAll = JSON.parse(buildReviewRequest(book, '正文', '卡', [], '', { position: '节奏：舒缓', write: '对白短句', style: '女主视角' }).user);
        assert.equal(withAll.本书定位, '节奏：舒缓');
        assert.equal(withAll.本书正文要求, '对白短句');
        assert.equal(withAll.本卷写法, '女主视角');
        assert.equal(JSON.stringify(withAll.作品设定).includes('对白短句'), false, '停用条目不当常驻设定');
        const bare = JSON.parse(buildReviewRequest(book, '正文', '卡').user);
        assert.equal('本书定位' in bare, false);
    });

    test('有文风时带上「本书文风」，次查按它查', () => {
        const book = bookWith();
        const request = JSON.parse(buildReviewRequest(book, '正文', '卡', [], '', { voice: '短句为主' }).user);
        assert.equal(request.本书文风, '短句为主');
        assert.equal('本书文风' in JSON.parse(buildReviewRequest(book, '正文', '卡').user), false);
        assert.match(REVIEW_INSTRUCTIONS, /五、文风：以作者的写作规范、本书文风/);
    });

    test('审稿规则区分读者未知和角色未知', () => {
        assert.match(REVIEW_INSTRUCTIONS, /「读者未知」/);
        assert.match(REVIEW_INSTRUCTIONS, /「角色未知」的是读者已经知道/);
        assert.match(REVIEW_INSTRUCTIONS, /节奏舒缓的书，推进慢、冲突少不算问题/);
    });
});

describe('规划提示词对各类书都成立', async () => {
    const { PLAN_PROMPT_SETS } = await import('../plan-prompts.js');
    const all = Object.values(PLAN_PROMPT_SETS).flatMap(set => set.items.map(item => item.text)).join('\n');

    test('每卷栏目有支线和写法，冲突升级几栏只给冲突为主的书', () => {
        const skeleton = PLAN_PROMPT_SETS.newbook.items.find(item => item.key === 'skeleton').text;
        assert.match(skeleton, /\n支线｜/);
        assert.match(skeleton, /\n写法｜/);
        assert.match(skeleton, /冲突为主、节奏紧凑的书，再加三栏/);
        assert.doesNotMatch(skeleton, /\n压力｜/);
    });

    test('不再逼出反派、不再按爽点间隔挑刺', () => {
        assert.doesNotMatch(all, /对手太弱|爽点间隔太长|主要对手/);
    });

    test('定案汇总带本书定位、写作要求、人物戏份、信息差，分卷不压缩', () => {
        for (const key of ['newbook', 'borrow']) {
            const digest = PLAN_PROMPT_SETS[key].items.find(item => item.key === 'digest').text;
            for (const mark of ['【本书定位】', '【写作要求】', '【人物戏份】', '【信息差】', '不要压缩']) assert.ok(digest.includes(mark), `${key} 缺 ${mark}`);
            assert.equal((digest.match(/【未定】/g) ?? []).length, 1, `${key} 的【未定】只出现一次`);
        }
    });
});

describe('新建世界书：条目容错', async () => {
    const { proposedEntries } = await import('../book-workflow.js');

    test('keywords 写成字符串时按分隔符拆开', () => {
        const entries = proposedEntries(JSON.stringify({ foundation: '核心', outline: '', lore: [{ title: '张三', keywords: '张三、老张，三哥 / 张', content: '主角' }] }));
        assert.deepEqual(entries.find(item => item.title === '张三').keys, ['张三', '老张', '三哥']);
    });

    test('单条缺标题或正文只跳过这一条，并记下跳过数', () => {
        const entries = proposedEntries(JSON.stringify({ foundation: '核心', outline: '', lore: [{ title: '张三', keywords: [], content: '主角' }, { title: '李四' }, { content: '没名字' }] }));
        assert.deepEqual(entries.map(item => item.title), ['核心设定', '张三']);
        assert.equal(entries.skipped, 2);
    });

    test('字符串里原样换行、尾逗号也能读', () => {
        const entries = proposedEntries('{"foundation":"第一行\n第二行","outline":"","lore":[],}');
        assert.equal(entries[0].content, '第一行\n第二行');
        assert.equal(entries.skipped, undefined);
    });
});

describe('文风栏', () => {
    test('有文风时往返不变，排在正文要求后面', () => {
        const value = rules({ write: '对白短句', voice: '叙述贴着主角，吐槽从他嘴里出来' });
        const text = formatRules(value);
        assert.ok(text.indexOf('【正文要求】') < text.indexOf('【文风】'));
        assert.deepEqual(parseRules(text), value);
    });

    test('没填文风时条目里不多一行（没用这个功能的书一字不变）', () => {
        assert.ok(!formatRules(rules({ write: '对白短句' })).includes('【文风】'));
    });

    test('正文要求里「【文风】轻松」这种行仍算正文要求', () => {
        assert.deepEqual(parseRules('【正文要求】\n对白短句\n【文风】轻松一点'), rules({ write: '对白短句\n【文风】轻松一点' }));
    });

    test('只填了文风也保留条目', () => {
        const book = bookWith();
        assert.equal(applyRules(book, { voice: '短句为主' }), 'created');
        assert.equal(readRules(book).voice, '短句为主');
    });

    test('voiceBlock 空着不注入，有内容时写明先后', () => {
        assert.equal(voiceBlock(' '), '');
        const block = voiceBlock('短句为主');
        assert.match(block, /^【本书文风】/);
        assert.match(block, /章节卡/);
        assert.ok(block.endsWith('短句为主'));
    });
});

describe('changedRules', () => {
    test('只用改过的栏，没动的栏取保存前重读到的', () => {
        const opened = rules({ write: '旧要求', voice: '' });
        const latest = rules({ write: '旧要求', voice: '文风对话刚整合进来的' });
        const edited = rules({ write: '新要求', voice: '' });
        assert.deepEqual(changedRules(latest, opened, edited), rules({ write: '新要求', voice: '文风对话刚整合进来的' }));
    });

    test('作者清空了某栏照样清空', () => {
        const opened = rules({ plan: '甲' });
        assert.deepEqual(changedRules(rules({ plan: '甲', voice: '乙' }), opened, rules()), rules({ voice: '乙' }));
    });
});

describe('写正文时注入文风', async () => {
    const { applyInjection, setWriteRules } = await import('../volume.js');
    const card = { number: 1, title: '开局', must: '甲', end: '乙' };
    const volume = { cards: [card], archivedThrough: 0, writtenThrough: 0, startedThrough: 0, volume: 1, goal: '', style: '', summaries: {}, lengthSamples: [] };
    const capture = () => {
        const prompts = {};
        const context = { extensionSettings: {}, setExtensionPrompt: (key, value) => { prompts[key] = value; } };
        return { context, prompts };
    };

    test('文风在正文要求前面，换书清空时一起清掉', () => {
        const { context, prompts } = capture();
        setWriteRules('对白短句', '叙述贴着主角');
        applyInjection(context, volume);
        const text = Object.values(prompts).find(value => String(value).includes('当前章节卡'));
        assert.ok(text.indexOf('【本书文风】') >= 0 && text.indexOf('【本书文风】') < text.indexOf('【本书正文要求】'));
        setWriteRules('');
        applyInjection(context, volume);
        assert.ok(!Object.values(prompts).some(value => String(value).includes('【本书文风】')));
    });

    test('设置成深度 2 时文风单独一条（深度 2、不参与扫描），本卷注入里不再有', () => {
        const calls = {};
        const context = { extensionSettings: { novelWritingWorkflow: { voiceDepth: 2 } }, setExtensionPrompt: (key, value, position, depth, scan) => { calls[key] = { value, position, depth, scan }; } };
        setWriteRules('对白短句', '叙述贴着主角');
        applyInjection(context, volume);
        const voice = calls['novel-writing-workflow-voice'];
        assert.match(voice.value, /^【本书文风】/);
        assert.equal(voice.depth, 2);
        assert.equal(voice.scan, false);
        assert.ok(!calls['novel-writing-workflow-outline'].value.includes('【本书文风】'));
        applyInjection(context, { ...volume, cards: [] });
        assert.equal(calls['novel-writing-workflow-voice'].value, '', '没有章节卡时不带');
        setWriteRules('');
    });
});

describe('mergeMigrated：体检整理的要求并进本书设置', () => {
    test('规则接在正文要求后面，口吻进文风，节奏只在没设时填', () => {
        const merged = mergeMigrated(rules({ write: '甲', pace: '舒缓' }), { style: '乙', voice: '短句为主', pace: '紧凑' });
        assert.equal(merged.write, '甲\n乙');
        assert.equal(merged.voice, '短句为主');
        assert.equal(merged.pace, '舒缓');
    });

    test('同一段落两次不重复加', () => {
        const once = mergeMigrated(rules(), { style: '乙', voice: '丙' });
        assert.deepEqual(mergeMigrated(once, { style: '乙', voice: '丙' }), once);
    });
});
