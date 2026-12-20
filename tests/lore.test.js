import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    isLoreEntry, findCandidates, buildLoreRequest, parseLoreResponse, diffSentences, applyLoreChanges,
    constantChars, MAX_CANDIDATES,
} from '../lore.js';
import { OUTLINE_KEY } from './fixtures/constants.js';
import { makeBook, fakeApi, novelBook } from './fixtures/book.js';

const MANUSCRIPT = `第6章 结仇
林远在演武场上一掌击退赵乾。赵乾捂着胸口，恨恨道：“林远，你给我等着！”
苏师姐远远看着，没有说话。林远心道：苏晴师姐怎么会在这里？`;

describe('isLoreEntry', () => {
    test('普通人物条目算', () => {
        assert.equal(isLoreEntry({ comment: '林远', content: 'x', key: ['林远'] }), true);
    });

    test('剧情状态、总纲、前情提要、卷回顾、带总纲关键词、常驻、停用的都不算', () => {
        assert.equal(isLoreEntry({ comment: '当前剧情状态' }), false);
        assert.equal(isLoreEntry({ comment: '全书总纲' }), false);
        assert.equal(isLoreEntry({ comment: ' 前情提要 ' }), false);
        assert.equal(isLoreEntry({ comment: '第三卷回顾' }), false);
        assert.equal(isLoreEntry({ comment: '第12卷回顾' }), false);
        assert.equal(isLoreEntry({ comment: '大纲', key: [OUTLINE_KEY] }), false);
        assert.equal(isLoreEntry({ comment: '核心设定', constant: true }), false);
        assert.equal(isLoreEntry({ comment: '赵乾', disable: true }), false);
        assert.equal(isLoreEntry(null), false);
        assert.equal(isLoreEntry(undefined), false);
    });
});

describe('findCandidates', () => {
    test('按出现次数排序，只找普通条目', () => {
        const book = novelBook();
        const titles = findCandidates(book, MANUSCRIPT).map(entry => entry.comment);
        // 林远（条目名×3 + 关键词「林远」×3） > 赵乾（×2+×2） > 苏晴（苏晴×1+苏晴×1+苏师姐×1）
        assert.deepEqual(titles, ['林远', '赵乾', '苏晴']);
    });

    test('别名命中也算', () => {
        const book = makeBook([{ comment: '苏晴', key: ['苏师姐'] }]);
        assert.equal(findCandidates(book, '苏师姐来了').length, 1);
    });

    test('支持 /正则/ 关键词，非法正则忽略', () => {
        const book = makeBook([
            { comment: '天剑宗', key: ['/天剑[宗门]/'] },
            { comment: '坏正则', key: ['/[/'] },
        ]);
        const titles = findCandidates(book, '他来自天剑门。').map(entry => entry.comment);
        assert.deepEqual(titles, ['天剑宗']);
    });

    test('空关键词不会匹配一切', () => {
        const book = makeBook([{ comment: '', key: ['', '  '] }]);
        assert.deepEqual(findCandidates(book, '任何正文'), []);
    });

    test(`最多 ${MAX_CANDIDATES} 条`, () => {
        const entries = Array.from({ length: 40 }, (_, i) => ({ comment: `人物${String(i).padStart(2, '0')}`, key: [] }));
        const text = entries.map(entry => entry.comment).join('，');
        assert.equal(findCandidates(makeBook(entries), text).length, MAX_CANDIDATES);
    });
});

describe('buildLoreRequest', () => {
    test('只发本章提到的条目全文，名单包含全部普通条目', () => {
        const book = novelBook();
        const { candidates, user } = buildLoreRequest(book, '林远独自修炼。', '第7章');
        assert.deepEqual(candidates.map(entry => entry.comment), ['林远']);
        const data = JSON.parse(user);
        assert.equal(data.定稿章节, '第7章');
        assert.equal(data.本章涉及的现有条目.length, 1);
        assert.equal(data.本章涉及的现有条目[0].content, '青云宗外门弟子，炼气三层。');
        assert.deepEqual(data.全部条目名单, ['林远：林远、林师弟', '苏晴：苏晴、苏师姐', '赵乾：赵乾']);
        assert.equal(data.定稿正文, '林远独自修炼。');
    });
});

describe('parseLoreResponse', () => {
    const book = novelBook();
    const candidates = findCandidates(book, MANUSCRIPT);

    test('解析 updates 与 created，和候选条目对上号', () => {
        const reply = JSON.stringify({
            updates: [{ title: '赵乾', content: '外门恶霸，被林远当众击败，怀恨在心。', reason: '结仇加深', evidence: ['林远在演武场上一掌击退赵乾'] }],
            created: [{ title: '演武场', keywords: ['演武场', '场'], content: '青云宗外门比斗之地。', reason: '新地点', evidence: '林远在演武场上' }],
        });
        const { changes, ignored } = parseLoreResponse(reply, candidates, book);
        assert.deepEqual(ignored, []);
        assert.equal(changes.length, 2);
        const [update, create] = changes;
        assert.deepEqual(update, {
            type: 'update', uid: 5, title: '赵乾', before: '外门恶霸，与林远结怨。', content: '外门恶霸，被林远当众击败，怀恨在心。',
            keys: ['赵乾'], reason: '结仇加深', evidence: ['林远在演武场上一掌击退赵乾'],
        });
        assert.equal(create.type, 'create');
        assert.equal(create.title, '演武场');
        assert.deepEqual(create.keys, ['演武场'], '单字关键词被丢掉');
        assert.deepEqual(create.evidence, ['林远在演武场上'], '单个字符串依据也收');
    });

    test('容忍代码块和前后多余的话', () => {
        const reply = '好的，以下是更新：\n```json\n{"updates":[{"title":"林远","content":"炼气四层。"}],"created":[]}\n```\n以上。';
        const { changes } = parseLoreResponse(reply, candidates, book);
        assert.equal(changes.length, 1);
        assert.equal(changes[0].content, '炼气四层。');
        assert.deepEqual(changes[0].evidence, []);
    });

    test('不是候选的条目改写被忽略并说明原因', () => {
        const reply = '{"updates":[{"title":"核心设定","content":"改了"},{"title":"不存在的人","content":"x"},{"title":"","content":"y"}]}';
        const { changes, ignored } = parseLoreResponse(reply, candidates, book);
        assert.deepEqual(changes, []);
        assert.deepEqual(ignored, ['核心设定（不在本章涉及的条目里）', '不存在的人（不在本章涉及的条目里）']);
    });

    test('内容为空或和原文相同（忽略首尾空白）的改写不算改动', () => {
        const reply = JSON.stringify({ updates: [{ title: '林远', content: '  青云宗外门弟子，炼气三层。\n' }, { title: '苏晴', content: '' }] });
        assert.deepEqual(parseLoreResponse(reply, candidates, book).changes, []);
    });

    test('标题两边的空白被去掉后再对号', () => {
        const reply = '{"updates":[{"title":" 林远 ","content":"炼气五层。"}]}';
        assert.equal(parseLoreResponse(reply, candidates, book).changes[0].title, '林远');
    });

    test('新建与已有条目重名、或叫剧情状态/全书总纲的被拒', () => {
        const reply = JSON.stringify({
            created: [
                { title: '苏晴', content: '重复' },
                { title: '当前剧情状态', content: 'x' },
                { title: '全书总纲', content: 'x' },
            ],
        });
        const { changes, ignored } = parseLoreResponse(reply, candidates, book);
        assert.deepEqual(changes, []);
        assert.deepEqual(ignored, ['苏晴（已有同名条目）', '当前剧情状态（已有同名条目）', '全书总纲（已有同名条目）']);
    });

    test('同一回复里新建两个同名条目只收第一个', () => {
        const reply = JSON.stringify({ created: [{ title: '玄铁剑', content: '一' }, { title: '玄铁剑', content: '二' }] });
        const { changes, ignored } = parseLoreResponse(reply, candidates, book);
        assert.equal(changes.length, 1);
        assert.equal(changes[0].content, '一');
        assert.deepEqual(ignored, ['玄铁剑（已有同名条目）']);
    });

    test('新建缺标题或正文的直接跳过；关键词全被滤掉时退回条目名', () => {
        const reply = JSON.stringify({ created: [{ title: '', content: 'x' }, { title: '玄铁剑' }, { title: '青冥山', content: '山名', keywords: ['山', 3, null] }] });
        const { changes } = parseLoreResponse(reply, candidates, book);
        assert.equal(changes.length, 1);
        assert.deepEqual(changes[0].keys, ['青冥山']);
    });

    test('关键词去重、去空白', () => {
        const reply = JSON.stringify({ created: [{ title: '青冥山', content: '山名', keywords: [' 青冥山 ', '青冥山', '青冥'] }] });
        assert.deepEqual(parseLoreResponse(reply, candidates, book).changes[0].keys, ['青冥山', '青冥']);
    });

    test('依据去重并最多 5 句', () => {
        const reply = JSON.stringify({ updates: [{ title: '林远', content: '新', evidence: ['甲甲甲甲', '甲甲甲甲', '乙', '丙', '丁', '戊', '己', 42] }] });
        assert.deepEqual(parseLoreResponse(reply, candidates, book).changes[0].evidence, ['甲甲甲甲', '乙', '丙', '丁', '戊']);
    });

    test('updates / created 不是数组时当空', () => {
        const { changes, ignored } = parseLoreResponse('{"updates":"无","created":null}', candidates, book);
        assert.deepEqual(changes, []);
        assert.deepEqual(ignored, []);
    });

    test('空对象 = 没有改动', () => {
        assert.deepEqual(parseLoreResponse('{}', candidates, book), { changes: [], ignored: [] });
    });

    test('没有 JSON、JSON 坏了、空字符串都抛出可读的错误', () => {
        for (const bad of ['', '本章没有需要更新的条目。', '}{', null, '{“updates”:[]}']) {
            assert.throws(() => parseLoreResponse(bad, candidates, book), /模型没有返回可读取的条目更新/);
        }
        // 写到一半停了的回复要说清楚是截断：作者只看到「没有返回可读取的」会原样重试，撞上同一个最大长度
        assert.throws(() => parseLoreResponse('{"updates":[{"title":"林远"', candidates, book), /写到一半就停了/);
    });

    test('尾逗号、JSON 后面跟着带花括号的状态栏都能读', () => {
        const trailing = parseLoreResponse('{"updates":[],"created":[],}', candidates, book);
        assert.deepEqual(trailing.changes, []);
        const tail = parseLoreResponse('{"updates":[],"created":[]}\n<状态栏>{时间:夜}</状态栏>', candidates, book);
        assert.deepEqual(tail.changes, []);
    });
});

describe('diffSentences', () => {
    test('按句子标出删改', () => {
        const parts = diffSentences('外门弟子。炼气三层。与赵乾结怨。', '外门弟子。炼气四层。与赵乾结怨。');
        assert.deepEqual(parts, [
            { type: 'same', text: '外门弟子。' },
            { type: 'removed', text: '炼气三层。' },
            { type: 'added', text: '炼气四层。' },
            { type: 'same', text: '与赵乾结怨。' },
        ]);
    });

    test('只差首尾空白的句子算相同', () => {
        const parts = diffSentences('甲。\n乙。', '甲。 \n乙。');
        assert.ok(parts.every(part => part.type === 'same'), JSON.stringify(parts));
    });

    test('空文本', () => {
        assert.deepEqual(diffSentences('', '新句子。'), [{ type: 'added', text: '新句子。' }]);
        assert.deepEqual(diffSentences('旧句子！', null), [{ type: 'removed', text: '旧句子！' }]);
        assert.deepEqual(diffSentences('', ''), []);
    });

    // 1.27.2 提速前的原写法，原样留作对照：新写法必须逐项一致
    function oldDiff(before, after) {
        const split = text => String(text ?? '').split(/(?<=[。！？；!?;\n])/).filter(part => part.length);
        const a = split(before);
        const b = split(after);
        const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
        for (let i = a.length - 1; i >= 0; i--) {
            for (let j = b.length - 1; j >= 0; j--) {
                dp[i][j] = a[i].trim() === b[j].trim() ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
        const parts = [];
        let i = 0;
        let j = 0;
        while (i < a.length && j < b.length) {
            if (a[i].trim() === b[j].trim()) {
                parts.push({ type: 'same', text: b[j] });
                i++;
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                parts.push({ type: 'removed', text: a[i++] });
            } else {
                parts.push({ type: 'added', text: b[j++] });
            }
        }
        while (i < a.length) parts.push({ type: 'removed', text: a[i++] });
        while (j < b.length) parts.push({ type: 'added', text: b[j++] });
        return parts;
    }

    function rng(seed) {
        let x = seed >>> 0 || 1;
        return () => {
            x ^= x << 13; x >>>= 0;
            x ^= x >>> 17;
            x ^= x << 5; x >>>= 0;
            return x / 2 ** 32;
        };
    }

    test('和原写法逐项一致（随机输入，重复句、空白差异、相同开头结尾）', () => {
        const random = rng(20261218);
        // 字母表很小，重复句子多；带空白变体和空行，专门考 trim 后相同、文字不同时取哪边的原文
        const pool = ['甲。', '乙。', ' 甲。', '丙！', '\n', ' \n', '丁；', '戊?', '甲。 '];
        const make = length => Array.from({ length }, () => pool[Math.floor(random() * pool.length)]).join('');
        for (let round = 0; round < 3000; round++) {
            const base = make(Math.floor(random() * 12));
            const left = make(Math.floor(random() * 6)) + base + make(Math.floor(random() * 4));
            let right;
            const style = round % 4;
            if (style === 0) right = make(Math.floor(random() * 14));
            else if (style === 1) right = base + make(Math.floor(random() * 5));
            else if (style === 2) right = make(Math.floor(random() * 3)) + base;
            else right = base.slice(0, Math.floor(random() * base.length)) + make(2) + base.slice(Math.floor(random() * base.length));
            assert.deepEqual(diffSentences(left, right), oldDiff(left, right), JSON.stringify([left, right]));
            assert.deepEqual(diffSentences(right, left), oldDiff(right, left), JSON.stringify([right, left]));
        }
    });

    test('和原写法逐项一致（长文本，改动分散在两头和中间）', () => {
        const random = rng(7);
        const sentences = Array.from({ length: 400 }, (_, index) => `第${index % 97}句。`);
        const before = sentences.join('');
        for (let round = 0; round < 20; round++) {
            const copy = sentences.slice();
            for (let edit = 0; edit < 6; edit++) {
                const at = Math.floor(random() * copy.length);
                const kind = random();
                if (kind < 0.33) copy.splice(at, 1);
                else if (kind < 0.66) copy.splice(at, 0, `新${edit}。`);
                else copy[at] = `${copy[at]} `;
            }
            const after = copy.join('');
            assert.deepEqual(diffSentences(before, after), oldDiff(before, after));
        }
    });
});

describe('applyLoreChanges', () => {
    test('更新与新建：写回、同步、记日志', () => {
        const book = novelBook();
        const api = fakeApi();
        const changes = [
            { type: 'update', uid: 3, title: '林远', before: '青云宗外门弟子，炼气三层。', content: '炼气四层。' },
            { type: 'create', title: '演武场', content: '比斗之地。', keys: ['演武场'] },
        ];
        const result = applyLoreChanges(book, changes, api);
        assert.deepEqual(result.applied, ['林远', '演武场（新建）']);
        assert.deepEqual(result.skipped, []);
        assert.equal(book.entries[3].content, '炼气四层。');
        assert.deepEqual(api.calls.sync, [[3, 'content', '炼气四层。']]);
        const created = book.entries[7];
        assert.equal(created.comment, '演武场');
        assert.deepEqual(created.key, ['演武场']);
        assert.equal(created.constant, false);
        assert.equal(created.preventRecursion, true);
        assert.equal(created.position, 1);
        assert.equal(created.displayIndex, 7);
        assert.deepEqual(result.records, [
            { type: 'update', uid: 3, title: '林远', before: '青云宗外门弟子，炼气三层。', after: '炼气四层。' },
            { type: 'create', uid: 7, title: '演武场', before: '', after: '比斗之地。' },
        ]);
    });

    test('生成后被手动改过、条目已删、改了名的都跳过', () => {
        const book = novelBook();
        book.entries[3].content = '作者手改过的内容';
        book.entries[5].comment = '赵乾（已死）';
        const api = fakeApi();
        const result = applyLoreChanges(book, [
            { type: 'update', uid: 3, title: '林远', before: '青云宗外门弟子，炼气三层。', content: 'x' },
            { type: 'update', uid: 99, title: '无名', before: '', content: 'x' },
            { type: 'update', uid: 5, title: '赵乾', before: '外门恶霸，与林远结怨。', content: 'x' },
        ], api);
        assert.deepEqual(result.applied, []);
        assert.deepEqual(result.skipped, ['林远（生成后被手动改过）', '无名（条目已不存在）', '赵乾（条目已不存在）']);
        assert.equal(book.entries[3].content, '作者手改过的内容');
        assert.deepEqual(api.calls.sync, []);
        assert.deepEqual(result.records, []);
    });

    test('新建时已有同名条目或无法创建都跳过', () => {
        const book = novelBook();
        const result = applyLoreChanges(book, [{ type: 'create', title: '苏晴', content: 'x', keys: [] }], fakeApi());
        assert.deepEqual(result.skipped, ['苏晴（已有同名条目）']);
        const failed = applyLoreChanges(book, [{ type: 'create', title: '新人', content: 'x', keys: [] }], fakeApi({ failCreate: true }));
        assert.deepEqual(failed.skipped, ['新人（无法创建条目）']);
        assert.deepEqual(failed.records, []);
    });

    test('同一批里先建后再建同名，第二个被跳过', () => {
        const book = makeBook([]);
        const result = applyLoreChanges(book, [
            { type: 'create', title: '玄铁剑', content: '一', keys: ['玄铁剑'] },
            { type: 'create', title: '玄铁剑', content: '二', keys: ['玄铁剑'] },
        ], fakeApi());
        assert.deepEqual(result.applied, ['玄铁剑（新建）']);
        assert.deepEqual(result.skipped, ['玄铁剑（已有同名条目）']);
    });
});

describe('constantChars', () => {
    test('只数常驻且未停用的条目，按字符（含 emoji）计', () => {
        const book = makeBook([
            { comment: 'a', content: '一二三', constant: true },
            { comment: 'b', content: '😀😀', constant: true },
            { comment: 'c', content: '停用的', constant: true, disable: true },
            { comment: 'd', content: '普通条目' },
        ]);
        assert.equal(constantChars(book), 5);
        assert.equal(constantChars(makeBook([])), 0);
    });
});
