import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseNumber, chapterNumberIn, volumeNumberIn, leadingChapter, withChapterHeading, chapterReplyText, parseOutline, emptyVolume, readVolume, nextCard,
    chapterLabel, formatCard, outlineText, injectionText, scanText, applyInjection, mergeCards, replanPrompt, VOLUME_KEY, INJECT_KEY, SCAN_INJECT_KEY, VOICE_INJECT_KEY,
} from '../volume.js';

// 照「开卷排纲」模板、带常见走样（Markdown 标题、加粗、全角冒号、加长字段名、旧模板的「重场与目标字数」）的排纲回复
const OUTLINE_REPLY = `好的，以下是第二卷的章节安排：

**【本卷目标】**：林远在宗门大比中崭露头角，进入内门。

### 第13章｜大比开幕
承接｜上一卷末林远突破炼气四层
**必达事件**：林远抽中与赵乾同组
重场｜抽签现场的冷嘲热讽，约2000字；赵乾挑衅，约1500字
字数｜约5000字
收章｜赵乾放话要废了林远

第14章：初战
承接：抽签之后
必达：林远以弱胜强，击败第一个对手
重场与目标字数：擂台交手 3000字，全章约6000字
收章：苏晴在看台上注意到林远
  她若有所思地离开了。

第15章 赵乾
- 承接｜初战之后
- 必达｜林远与赵乾正面交锋
- 重场｜擂台对决
- 收章｜赵乾落败

以上安排供参考。`;

describe('parseNumber', () => {
    test('阿拉伯数字和中文数字', () => {
        const cases = { 12: 12, '０': null, 一: 1, 十: 10, 十二: 12, 二十: 20, 二十三: 23, 一百零五: 105, 两百: 200, 三千二百: 3200, 〇: 0 };
        for (const [text, value] of Object.entries(cases)) assert.equal(parseNumber(text), value, text);
    });

    test('认不出返回 null', () => {
        assert.equal(parseNumber(''), null);
        assert.equal(parseNumber('12a'), null);
        assert.equal(parseNumber('第三'), null);
        assert.equal(parseNumber(null), null);
        assert.equal(parseNumber(' 7 '), 7);
    });
});

describe('chapterNumberIn / volumeNumberIn', () => {
    test('取最后一个「第N章」', () => {
        assert.equal(chapterNumberIn('截至第二卷第7章结束'), 7);
        assert.equal(chapterNumberIn('第3章到第 12 章'), 12);
        assert.equal(chapterNumberIn('没有章号'), null);
    });

    test('取第一个「第N卷」', () => {
        assert.equal(volumeNumberIn('第十二卷回顾'), 12);
        assert.equal(volumeNumberIn('第 3 卷 第4卷'), 3);
        assert.equal(volumeNumberIn(undefined), null);
    });
});

describe('leadingChapter', () => {
    test('回复开头的章节标题', () => {
        assert.equal(leadingChapter('第12章 夜探\n正文……'), 12);
        assert.equal(leadingChapter('## **第十三章 大比**\n正文'), 13);
        assert.equal(leadingChapter('第二卷第7章 归来\n正文'), 7);
        assert.equal(leadingChapter('\n\n  第3章\n'), 3);
    });

    test('前三行内出现即可；再往后不算', () => {
        assert.equal(leadingChapter('<状态栏>\n\n第5章 初战'), 5);
        assert.equal(leadingChapter('一\n二\n三\n第5章 初战'), null);
    });

    test('章节卡（第N章｜…）不算标题', () => {
        assert.equal(leadingChapter('第13章｜大比开幕\n承接｜…'), null);
        assert.equal(leadingChapter('第13章 | 大比开幕'), null);
    });

    test('句子中间的「第N章」不算', () => {
        assert.equal(leadingChapter('在第3章里林远……'), null);
        assert.equal(leadingChapter(''), null);
    });

    test('聊这一章的回复不算标题（不然定稿会把真正的正文当旧版本藏掉）', () => {
        assert.equal(leadingChapter('第7章的节奏有点赶，建议把打斗拆开。'), null);
        assert.equal(leadingChapter('第7章有什么问题？'), null);
        assert.equal(leadingChapter('第7章写得不错'), null);
        assert.equal(leadingChapter('第7章，节奏偏快'), null);
        assert.equal(leadingChapter('第7章 结束了。他转身离开'), null);
        assert.equal(leadingChapter(`第7章 ${'很长'.repeat(30)}`), null);
    });

    test('标题里带问号、叹号，只要和章号之间隔开就算', () => {
        assert.equal(leadingChapter('## 第七章：你是谁？\n正文'), 7);
        assert.equal(leadingChapter('第7章 来了！\n正文'), 7);
        assert.equal(leadingChapter('第7章中秋\n正文'), 7);
    });

    test('空行和分隔线不算进前三行', () => {
        assert.equal(leadingChapter('好的，下面是正文：\n\n---\n\n第1章 初见\n正文'), 1);
        assert.equal(leadingChapter('一\n***\n二\n\n===\n第5章 初战'), 5);
        assert.equal(leadingChapter('一\n---\n二\n三\n第5章 初战'), null);
    });

    test('括号包着的标题', () => {
        assert.equal(leadingChapter('【第1章】初见\n正文'), 1);
        assert.equal(leadingChapter('【第一章 初见】\n正文'), 1);
        assert.equal(leadingChapter('「第3章」\n正文'), 3);
        assert.equal(leadingChapter('**《第二卷第7章 归来》**\n正文'), 7);
        assert.equal(leadingChapter('【第7章】你是谁？\n正文'), 7);
    });

    test('括号后面照样拦聊天和章节卡', () => {
        assert.equal(leadingChapter('【第7章】的节奏有点赶'), null);
        assert.equal(leadingChapter('【第13章】｜大比开幕\n承接｜…'), null);
        assert.equal(leadingChapter('【第13章｜大比开幕】'), null);
    });
});

describe('leadingChapter：预设前缀', () => {
    test('只有标签的行、代码块里的状态栏不算行', () => {
        assert.equal(leadingChapter('<status>\n</status>\n<br>\n第2章 夜雨\n正文'), 2);
        assert.equal(leadingChapter('```\n时间：子时\n地点：客栈\n心情：低落\n```\n第2章 夜雨\n正文'), 2);
    });

    test('前缀里的文字还是算行：严格规则下照旧只看前三行', () => {
        assert.equal(leadingChapter('时间：子时\n地点：客栈\n心情：低落\n第2章 夜雨'), null);
        assert.equal(leadingChapter('<系统提示>\n一\n二\n第2章 夜雨'), null);
    });
});

describe('chapterReplyText：写正文指令的回复放宽着认', () => {
    const ask = '按【本卷大纲·写作进度】里的当前章节卡写第7章 夜探。按因果顺序完成必达事件。第一行写章号与章名作为标题，之后只输出正文。';
    const hooked = ask.replace('之后只输出正文。', '之后输出正文；正文全部写完后，再按【定稿资料】的要求附在最后。');
    const body = '　　夜色很深，林远翻过院墙。'.repeat(20);
    const statusBar = '时间：子时\n地点：客栈后院\n天气：小雨\n心情：紧张\nHP：100';

    test('标题前的预设前缀去掉，第一行就是标题', () => {
        const fixed = chapterReplyText(`${statusBar}\n\n第7章 夜探\n${body}`, ask);
        assert.equal(fixed, `第7章 夜探\n${body}`);
        assert.equal(leadingChapter(fixed), 7);
        assert.equal(leadingChapter(chapterReplyText(`${statusBar}\n\n第7章 夜探\n${body}`, hooked)), 7);
    });

    test('标题规则放宽：带句号、和第一句写在一行也认', () => {
        const fixed = chapterReplyText(`${statusBar}\n第七章 夜探。他翻过院墙，雨落在瓦上！\n${body}`, ask);
        assert.equal(leadingChapter(fixed), 7);
        assert.match(fixed, /^第7章\n\n第七章 夜探。/);
    });

    test('没写标题、正文够长：按指令里的章号补；太短（拒绝、报错）不补', () => {
        assert.equal(chapterReplyText(`\n${body}`, ask), `第7章\n\n${body}`);
        assert.equal(chapterReplyText(body, ask.replace('第7章 夜探', '第2卷第7章 夜探')).split('\n')[0], '第2卷第7章');
        assert.equal(chapterReplyText('抱歉，这个请求我无法完成。', ask), '抱歉，这个请求我无法完成。');
    });

    test('按意见修改只说「本章」：用指令之前那一章的章号', () => {
        const revise = '按下面的审稿意见修改本章。和第5章的设定对不上的地方改掉。第一行写章号与章名作为标题，之后只输出修改后的完整正文。';
        assert.equal(chapterReplyText(body, revise, () => 7).split('\n')[0], '第7章');
        assert.equal(chapterReplyText(body, revise, null), body);
    });

    test('压缩、扩写指令第一句写着章号', () => {
        const compress = '把上面的第7章 夜探压缩到约3000字（2700～3300字，现在约4000字）。删减顺序……第一行写章号与章名作为标题，之后只输出压缩后的完整正文。';
        assert.equal(chapterReplyText(body, compress).split('\n')[0], '第7章');
    });

    test('不是写正文指令的回复不动：聊天和审稿照旧严格认', () => {
        const chat = `${statusBar}\n第7章 节奏偏快，打斗拆开\n${body}`;
        assert.equal(chapterReplyText(chat, '第7章写得怎么样？'), chat);
        assert.equal(chapterReplyText(body, null), body);
    });

    test('前缀比正文还长就不当前缀；第一个像标题的行在聊这一章就不往下找', () => {
        const long = `${'很长的一段话。\n'.repeat(10)}第7章 夜探\n短`;
        assert.equal(leadingChapter(chapterReplyText(long, ask)), null);
        const talk = `第7章的节奏我调了一下：\n${body}`;
        assert.equal(chapterReplyText(talk, ask).split('\n')[0], '第7章');
    });
});

describe('withChapterHeading', () => {
    test('没有标题就加在最前面，只去开头空行、保留全角缩进', () => {
        const fixed = withChapterHeading('\n\n　　夜色很深。\n他走了。', '第1章 初见');
        assert.equal(fixed, '第1章 初见\n\n　　夜色很深。\n他走了。');
        assert.equal(leadingChapter(fixed), 1);
    });

    test('开场白在前也能认出', () => {
        assert.equal(leadingChapter(withChapterHeading('好的，这就开始写。\n\n夜色很深。', '第1章')), 1);
    });

    test('章号写错的标题换掉，不留两行标题', () => {
        assert.equal(withChapterHeading('第2章 初见\n\n正文', '第1章 初见'), '第1章 初见\n\n正文');
        assert.equal(withChapterHeading('<状态栏>\n\n## 第2章 初见\n正文', '第1章 初见'), '<状态栏>\n\n第1章 初见\n正文');
    });
});

describe('parseOutline', () => {
    const { goal, cards } = parseOutline(OUTLINE_REPLY);

    test('本卷目标', () => {
        assert.equal(goal, '林远在宗门大比中崭露头角，进入内门。');
    });

    test('三张卡，按章号排好', () => {
        assert.deepEqual(cards.map(card => [card.number, card.title]), [[13, '大比开幕'], [14, '初战'], [15, '赵乾']]);
    });

    test('Markdown、加粗、全角冒号、「必达事件」都认', () => {
        assert.deepEqual(cards[0], {
            number: 13, title: '大比开幕', carry: '上一卷末林远突破炼气四层', must: '林远抽中与赵乾同组',
            scene: '抽签现场的冷嘲热讽，约2000字；赵乾挑衅，约1500字', words: 5000, end: '赵乾放话要废了林远', thread: '',
        });
    });

    test('旧模板「重场与目标字数」归重场，字数从里面认；字段内容可以换行续写', () => {
        assert.equal(cards[1].scene, '擂台交手 3000字，全章约6000字');
        assert.equal(cards[1].words, 6000);
        assert.equal(cards[1].end, '苏晴在看台上注意到林远\n她若有所思地离开了。');
    });

    test('没有字数栏、重场里也没有数字时 words 为 null；列表符号去掉', () => {
        assert.equal(cards[2].must, '林远与赵乾正面交锋');
        assert.equal(cards[2].words, null);
    });

    test('空行结束续写：大纲后的「以上安排供参考」不拼进最后一章', () => {
        assert.equal(cards[2].end, '赵乾落败');
    });

    test('没有「必达」的不算卡（防止正文里提到的「第三章」被当成卡）', () => {
        const result = parseOutline('第3章 夜探\n林远翻墙进了藏经阁。\n\n第4章｜回山\n必达｜回到宗门');
        assert.deepEqual(result.cards.map(card => card.number), [4]);
    });

    test('同一章号出现两次只留第一张', () => {
        const result = parseOutline('第1章｜甲\n必达｜一\n\n第1章｜乙\n必达｜二');
        assert.deepEqual(result.cards.map(card => card.must), ['一']);
    });

    test('章号用中文数字、标题为空', () => {
        const result = parseOutline('第二十一章\n必达｜决战');
        assert.deepEqual([result.cards[0].number, result.cards[0].title], [21, '']);
    });

    test('本卷目标只认第一张卡之前的', () => {
        const result = parseOutline('第1章｜甲\n必达｜一\n本卷目标：迟到的目标');
        assert.equal(result.goal, '');
    });

    test('空输入', () => {
        assert.deepEqual(parseOutline(''), { goal: '', style: '', arrange: '', cards: [] });
        assert.deepEqual(parseOutline(null), { goal: '', style: '', arrange: '', cards: [] });
    });

    test('字数栏写口语数字', () => {
        assert.equal(parseOutline('第1章｜甲\n必达｜一\n字数｜六千五百字').cards[0].words, 6500);
        assert.equal(parseOutline('第1章｜甲\n必达｜一\n字数｜0.6万').cards[0].words, 6000);
    });

    test('「重场一：…」「重场二：…」逐条写的重场不该互相覆盖', () => {
        const result = parseOutline('第3章｜夜探\n必达｜潜入藏经阁\n重场｜\n重场一：翻墙入阁，约1500字\n重场二：与守阁长老交手，约2500字\n收章｜被发现');
        assert.equal(result.cards[0].scene, '重场一：翻墙入阁，约1500字\n重场二：与守阁长老交手，约2500字');
        assert.equal(result.cards[0].end, '被发现');
        // 第一条就带序号（没有空的「重场｜」行）时也一样
        const direct = parseOutline('第4章｜对峙\n必达｜摊牌\n重场1：对质，约2000字\n重场2：出手，约3000字\n收章｜决裂');
        assert.equal(direct.cards[0].scene, '重场1：对质，约2000字\n重场2：出手，约3000字');
    });
});

describe('emptyVolume / readVolume', () => {
    test('没有存过或存的不是对象时给默认值', () => {
        assert.deepEqual(readVolume({ chatMetadata: {} }), emptyVolume());
        assert.deepEqual(readVolume({}), emptyVolume());
        assert.deepEqual(readVolume({ chatMetadata: { [VOLUME_KEY]: 'oops' } }), emptyVolume());
    });

    test('字段类型不对时逐个退回默认值', () => {
        const volume = readVolume({ chatMetadata: { [VOLUME_KEY]: {
            volume: '2', goal: 5, style: 3, tidiedThrough: '1', writtenThrough: 'x', arrange: [], cards: {}, archivedThrough: 1.5, summaries: [], stateHistory: 'x', closed: 'true',
            previousEnding: null, role: 'other', continuation: 'x', borrowed: 0, draft: { text: 5 }, startedThrough: '3', journal: null,
            rolledBack: true, replanFrom: '4', rewrite: 'x', epoch: null, styleChat: { kind: 'define' },
        } } });
        assert.deepEqual(volume, emptyVolume());
    });

    test('合法值原样保留', () => {
        const saved = {
            volume: 2, light: true, goal: '目标', style: '女主视角', arrange: '共20章', cards: [{ number: 1 }], archivedThrough: 1, writtenThrough: 2, tidiedThrough: 1, summaries: { 1: '摘要' }, stateHistory: [{ content: 'x' }],
            closed: true, previousEnding: '结尾', role: 'discussion', continuation: { title: '原作' }, borrowed: { names: [] }, draft: { title: '栖迟', text: '# 大纲' },
            newBook: { name: '栖迟' }, fromBook: { source: '苍玄界' }, startedThrough: 12, journal: [{ chapter: 1 }], rolledBack: { at: 'x' }, replanFrom: 3, rewrite: { mode: 'keep' }, epoch: 2,
            lengthCalibration: { auto: true, factor: 0.6, samples: [] },
            styleChat: { book: '栖迟', kind: 'define', from: null, refs: [] },
        };
        assert.deepEqual(readVolume({ chatMetadata: { [VOLUME_KEY]: saved } }), saved);
    });

    test('老版本存的数据缺新字段时补默认值', () => {
        const volume = readVolume({ chatMetadata: { [VOLUME_KEY]: { volume: 1, cards: [], archivedThrough: 3 } } });
        assert.equal(volume.startedThrough, 0);
        assert.deepEqual(volume.journal, []);
        assert.equal(volume.epoch, 0);
        assert.equal(volume.replanFrom, null);
        assert.equal(volume.closed, false);
    });
});

describe('nextCard / chapterLabel / formatCard / outlineText', () => {
    const volume = { volume: 2, goal: '进入内门', archivedThrough: 13, cards: [
        { number: 13, title: '大比开幕', carry: 'a', must: 'b', scene: 'c', words: 5000, end: 'd' },
        { number: 14, title: '', carry: 'e', must: 'f', scene: '擂台 3000字', words: null, end: 'g' },
    ] };

    test('下一张没定稿的卡', () => {
        assert.equal(nextCard(volume).number, 14);
        assert.equal(nextCard({ ...volume, archivedThrough: 14 }), null);
    });

    test('章节标签', () => {
        assert.equal(chapterLabel(volume, volume.cards[0]), '第2卷第13章 大比开幕');
        assert.equal(chapterLabel({ volume: null }, volume.cards[1]), '第14章');
    });

    test('格式化章节卡：字数从 words 或重场里认', () => {
        assert.equal(formatCard(volume, volume.cards[0]), '章号｜第2卷第13章 大比开幕\n承接｜a\n必达｜b\n重场｜c\n字数｜约5000字\n收章｜d');
        assert.equal(formatCard(volume, volume.cards[1]), '章号｜第2卷第14章\n承接｜e\n必达｜f\n重场｜擂台 3000字\n字数｜约3000字\n收章｜g');
        assert.ok(!formatCard(volume, { ...volume.cards[1], scene: '擂台' }).includes('字数'));
    });

    test('outlineText 写回排纲格式，parseOutline 能原样读回', () => {
        const text = outlineText(volume);
        assert.ok(text.startsWith('【本卷目标】进入内门\n\n第13章｜大比开幕\n'));
        const back = parseOutline(text);
        assert.equal(back.goal, '进入内门');
        // 存着的旧卡没有 thread 字段，读回来是空串
        assert.deepEqual(back.cards, [{ ...volume.cards[0], thread: '' }, { ...volume.cards[1], words: 3000, thread: '' }]);
    });

    test('没有目标时不输出目标行', () => {
        assert.ok(outlineText({ ...volume, goal: '' }).startsWith('第13章｜'));
    });
});

describe('scanText：交给世界书扫描的只有当前章节卡', () => {
    const base = { ...emptyVolume(), volume: 2, goal: '进入内门，苏晴登场', style: '多写赵乾', cards: [
        { number: 1, title: '入门', carry: '无', must: '拜入青云宗', scene: '山门考核', words: 4000, end: '成为外门弟子', thread: '宗门线' },
        { number: 2, title: '结怨', carry: '入门后', must: '与赵乾结怨', scene: '', words: null, end: '赵乾记恨' },
    ] };

    test('当前章的标题和各栏都在，后面的章、本卷目标、本卷写法不在', () => {
        const text = scanText(base);
        for (const part of ['入门', '拜入青云宗', '山门考核', '成为外门弟子', '宗门线']) assert.ok(text.includes(part), part);
        for (const part of ['赵乾', '苏晴']) assert.ok(!text.includes(part), part);
    });

    test('不带「第N卷」：那是卷回顾条目的关键词', () => {
        assert.ok(!scanText(base).includes('第2卷'));
    });

    test('进度往前走，换成下一张卡', () => {
        const text = scanText({ ...base, archivedThrough: 1 });
        assert.ok(text.includes('与赵乾结怨'));
        assert.ok(!text.includes('拜入青云宗'));
    });

    test('写完没定稿的章也算走过了', () => {
        assert.ok(scanText({ ...base, writtenThrough: 1 }).includes('与赵乾结怨'));
    });

    test('没有大纲、或大纲写完了：空', () => {
        assert.equal(scanText(emptyVolume()), '');
        assert.equal(scanText({ ...base, archivedThrough: 2 }), '');
    });

    test('卡里写了总纲的关键词也不带出去，免得把后续计划调给写作模型', () => {
        const text = scanText({ ...base, cards: [{ ...base.cards[0], carry: '按【全书总纲】第二卷' }] });
        assert.ok(!text.includes('【全书总纲】'));
        assert.ok(text.includes('第二卷'));
    });
});

describe('applyInjection：本卷注入和扫描用的那一份同进同退', () => {
    const fakeContext = () => {
        const calls = {};
        return { calls, extensionSettings: {}, chatMetadata: {}, setExtensionPrompt: (key, ...rest) => { calls[key] = rest; } };
    };
    const volume = { ...emptyVolume(), volume: 2, cards: [
        { number: 1, title: '入门', carry: '无', must: '拜入青云宗', scene: '', words: null, end: '成为外门弟子' },
    ] };

    test('有章节卡：本卷注入发给模型、不参与扫描；扫描那份不发给模型（位置 -1）、参与扫描', () => {
        const context = fakeContext();
        applyInjection(context, volume);
        const [text, position, depth, scan] = context.calls[INJECT_KEY];
        assert.ok(text.includes('拜入青云宗'));
        assert.deepEqual([position, depth, scan], [1, 1, false]);
        const [scanned, scanPosition, , scanFlag] = context.calls[SCAN_INJECT_KEY];
        assert.equal(scanned, scanText(volume));
        assert.equal(scanPosition, -1);
        assert.equal(scanFlag, true);
    });

    test('总开关关着：有章节卡也全部撤掉，打开后照常带上', () => {
        const context = fakeContext();
        context.extensionSettings = { novelWritingWorkflow: { enabled: false } };
        applyInjection(context, volume);
        for (const key of [INJECT_KEY, SCAN_INJECT_KEY, VOICE_INJECT_KEY]) assert.equal(context.calls[key][0], '');
        context.extensionSettings.novelWritingWorkflow.enabled = true;
        applyInjection(context, volume);
        assert.ok(context.calls[INJECT_KEY][0].includes('拜入青云宗'));
    });

    test('老用户的设置里没有总开关这一项：算打开', () => {
        const context = fakeContext();
        context.extensionSettings = { novelWritingWorkflow: { routes: {} } };
        applyInjection(context, volume);
        assert.ok(context.calls[INJECT_KEY][0].includes('拜入青云宗'));
    });

    test('大纲写完了：扫描那份清空', () => {
        const context = fakeContext();
        applyInjection(context, { ...volume, archivedThrough: 1 });
        assert.equal(context.calls[SCAN_INJECT_KEY][0], '');
    });
});

describe('injectionText', () => {
    const base = { ...emptyVolume(), volume: 2, goal: '进入内门', cards: [
        { number: 1, title: '入门', carry: '无', must: '拜入青云宗', scene: '山门考核', words: 4000, end: '成为外门弟子' },
        { number: 2, title: '结怨', carry: '入门后', must: '与赵乾结怨', scene: '', words: null, end: '赵乾记恨' },
        { number: 3, title: '夜探', carry: '', must: '潜入藏经阁', scene: '', words: null, end: '被发现' },
        { number: 4, title: '受罚', carry: '', must: '被罚面壁', scene: '', words: null, end: '面壁' },
    ] };

    test('当前章节卡 + 篇幅要求 + 后两章预告（只给必达和收章）', () => {
        const text = injectionText(base);
        assert.ok(text.startsWith('【本卷大纲·写作进度】第2卷　本卷目标：进入内门\n本卷尚未定稿任何章节。\n当前章节卡：\n章号｜第2卷第1章 入门'));
        assert.ok(text.includes('【篇幅】本章目标约4000字'));
        assert.ok(text.includes('后续预告（仅供铺垫，不要提前写出）：\n第2章 结怨｜必达：与赵乾结怨｜收章：赵乾记恨\n第3章 夜探｜必达：潜入藏经阁｜收章：被发现'));
        assert.ok(!text.includes('被罚面壁'), '只预告两章');
    });

    test('已定稿若干章；最后一章没有预告和篇幅', () => {
        const text = injectionText({ ...base, archivedThrough: 3 });
        assert.ok(text.includes('已定稿至第3章。'));
        assert.ok(!text.includes('后续预告'));
        assert.ok(!text.includes('【篇幅】'));
    });

    test('全部定稿', () => {
        assert.equal(injectionText({ ...base, archivedThrough: 4 }), '【本卷大纲·写作进度】第2卷　本卷目标：进入内门\n本卷大纲中的章节已全部定稿。');
    });

    test('上一卷结尾只在本卷还没定稿时注入（续写卷按开卷进度算）', () => {
        const withEnding = { ...base, previousEnding: '林远望着远山。' };
        assert.ok(injectionText(withEnding).startsWith('【上一卷结尾原文节选】'));
        assert.ok(!injectionText({ ...withEnding, archivedThrough: 1 }).includes('上一卷结尾'));
        const continued = { ...withEnding, cards: base.cards.map(card => ({ ...card, number: card.number + 12 })), startedThrough: 12, archivedThrough: 12 };
        assert.ok(injectionText(continued).includes('上一卷结尾'));
    });

    test('还没排纲时只注入上一卷结尾（没有就是空）', () => {
        assert.equal(injectionText({ ...emptyVolume(), previousEnding: '结尾' }), '【上一卷结尾原文节选】（仅用于衔接文风和情节，不要复述）\n结尾');
        assert.equal(injectionText(emptyVolume()), '');
    });

    test('「保留结局」重写卷：排纲时和最后两章才注入目标结局', () => {
        const rewrite = { mode: 'keep', volume: 2, targetEnd: '林远进入内门。' };
        assert.ok(injectionText({ ...emptyVolume(), rewrite }).includes('【重写目标·本卷结局】'));
        assert.ok(!injectionText({ ...base, rewrite }).includes('【重写目标'));
        assert.ok(injectionText({ ...base, rewrite, archivedThrough: 2 }).includes('【重写目标'));
        assert.ok(!injectionText({ ...base, rewrite: { ...rewrite, merged: true }, archivedThrough: 2 }).includes('【重写目标'));
        assert.ok(!injectionText({ ...base, rewrite: { ...rewrite, mode: 'free' }, archivedThrough: 2 }).includes('【重写目标'));
    });

    test('extra 附在最后', () => {
        assert.ok(injectionText(base, '【定稿资料】规则').endsWith('\n\n【定稿资料】规则'));
    });
});

describe('mergeCards', () => {
    const old = [1, 2, 3, 4, 5].map(number => ({ number, must: `旧${number}` }));

    test('从第 N 章起重排：保留 N 之前已定稿的旧卡', () => {
        const merged = mergeCards(old, [{ number: 3, must: '新3' }, { number: 4, must: '新4' }], 2);
        assert.deepEqual(merged.map(card => card.must), ['旧1', '旧2', '新3', '新4']);
    });

    test('没定稿的旧卡不保留', () => {
        const merged = mergeCards(old, [{ number: 4, must: '新4' }], 2);
        assert.deepEqual(merged.map(card => card.must), ['旧1', '旧2', '新4']);
    });

    test('写完没定稿的章（攒几章一起定稿）也保留：传的是 progressThrough', () => {
        const merged = mergeCards(old, [{ number: 5, must: '新5' }], 4);
        assert.deepEqual(merged.map(card => card.must), ['旧1', '旧2', '旧3', '旧4', '新5']);
    });

    test('新卡为空时保留旧卡；旧卡缺失时当空', () => {
        assert.equal(mergeCards(old, [], 0), old);
        assert.deepEqual(mergeCards(undefined, [{ number: 1 }], 0), [{ number: 1 }]);
    });
});

describe('replanPrompt', () => {
    test('只列本卷已定稿（开卷进度之后、from 之前）的章节摘要', () => {
        const volume = { ...emptyVolume(), goal: '进入内门', startedThrough: 1, cards: [
            { number: 1, title: '原作', must: 'x' }, { number: 2, title: '结怨', must: '与赵乾结怨' }, { number: 3, title: '', must: '夜探' }, { number: 4, must: '受罚' },
        ], summaries: { 2: '林远与赵乾结怨。' } };
        const prompt = replanPrompt(volume, 4);
        assert.ok(prompt.startsWith('【全书总纲】\n本卷从第4章起重新排纲'));
        assert.ok(prompt.includes('已倒回第3章结束时'));
        assert.ok(prompt.includes('第2章 结怨：林远与赵乾结怨。\n第3章：夜探'));
        assert.ok(!prompt.includes('第1章 原作'));
        assert.ok(prompt.includes('【原本卷目标】进入内门'));
        assert.ok(prompt.trimEnd().endsWith('【调整】'));
    });

    test('还没有已定稿章节', () => {
        assert.ok(replanPrompt(emptyVolume(), 1).includes('（本卷还没有已定稿章节）'));
        assert.ok(replanPrompt(emptyVolume(), 1).includes('【原本卷目标】（没有）'));
    });
});

describe('本卷写法与本卷安排', () => {
    const reply = [
        '好的，下面是第四卷的大纲。',
        '【本卷目标】两人重逢后互相装作不认识',
        '【本卷写法】女主视角为主',
        '可以穿插男主的短视角段落',
        '【本卷安排】共20章，主线节点4个',
        '- 主线：入职（第1章）、拆穿（第18章）',
        '第5章：唐棠和方寸第一次斗嘴',
        '',
        '- 顾言线：以投资方身份出现（第6、12章）',
        '【暂留】无',
        '',
        '第1章｜入职',
        '承接｜无',
        '必达｜入职培训看到宣传片',
        '字数｜3000',
        '收章｜她当场愣住',
        '',
        '第2章｜空降',
        '必达｜全员邮件',
        '收章｜两人第一次对视',
    ].join('\n');

    test('安排里「第5章：……」这种行不当成章节卡，安排跨空行也读全', () => {
        const parsed = parseOutline(reply);
        assert.equal(parsed.goal, '两人重逢后互相装作不认识');
        assert.equal(parsed.style, '女主视角为主\n可以穿插男主的短视角段落');
        assert.equal(parsed.arrange, '共20章，主线节点4个\n- 主线：入职（第1章）、拆穿（第18章）\n第5章：唐棠和方寸第一次斗嘴\n- 顾言线：以投资方身份出现（第6、12章）');
        assert.deepEqual(parsed.cards.map(card => card.number), [1, 2]);
        assert.equal(parsed.cards[0].must, '入职培训看到宣传片');
    });

    test('写「无」的栏目当作没有', () => {
        const parsed = parseOutline('【本卷目标】甲\n【本卷写法】无\n第1章｜a\n必达｜x');
        assert.equal(parsed.style, '');
    });

    test('句子里出现「本卷安排」不当成栏目', () => {
        const parsed = parseOutline('本卷安排得比较紧凑，请看下面。\n【本卷目标】甲\n第1章｜a\n必达｜x');
        assert.equal(parsed.arrange, '');
        assert.equal(parsed.goal, '甲');
    });

    test('outlineText 往返不丢写法和安排', () => {
        const parsed = parseOutline(reply);
        const again = parseOutline(outlineText(parsed));
        assert.equal(again.style, parsed.style);
        assert.equal(again.arrange, parsed.arrange);
        assert.deepEqual(again.cards, parsed.cards);
    });

    test('本卷写法每章都注入，本卷安排不注入', () => {
        const volume = { ...emptyVolume(), volume: 4, ...parseOutline(reply) };
        const text = injectionText(volume);
        assert.match(text, /本卷写法：女主视角为主/);
        assert.doesNotMatch(text, /顾言线/);
    });

    test('回退重排的指令带上原本卷安排', () => {
        const volume = { ...emptyVolume(), volume: 4, ...parseOutline(reply), archivedThrough: 1 };
        assert.match(replanPrompt(volume, 2), /【原本卷安排】\n共20章/);
    });
});


import { withoutClosedJournal } from '../volume.js';
import { test as plainTest } from 'node:test';
import plainAssert from 'node:assert/strict';

plainTest('收过卷的卷写回时清掉撤销记录，没收卷的原样不动', () => {
    const journal = [{ chapter: 3 }];
    const open = { closed: false, journal };
    plainAssert.equal(withoutClosedJournal(open), open);
    plainAssert.deepEqual(withoutClosedJournal({ closed: true, journal, volume: 2 }), { closed: true, journal: [], volume: 2 });
    const empty = { closed: true, journal: [] };
    plainAssert.equal(withoutClosedJournal(empty), empty);
});
