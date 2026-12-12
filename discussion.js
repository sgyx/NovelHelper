// 开书前的讨论整理，和独立审稿的请求拼装。纯逻辑，不碰酒馆接口，方便单独测试。
import { OUTLINE_KEY, OUTLINE_PREFIX, OUTLINE_TITLE } from './constants.js';
import { findCandidates } from './lore.js';
import { countChars, lengthCheck, parseWords, wordRange } from './wordcount.js';
import { findMark } from './endmark.js';

/**
 * 讨论记录里大量是被否掉、被替换、还在犹豫的方案。直接拿整段讨论去拆世界书，
 * 模型很容易把废案当定案，所以先单独整理一遍「定案 / 未定」，让作者过目后再拆条目。
 */
export const DIGEST_INSTRUCTIONS = `你负责把作者和 AI 关于一部长篇小说的讨论记录整理成「定案资料」。讨论里有大量被否定、被替换或还在犹豫的方案。
判断标准：作者明确同意、采纳，或者后来的讨论以它为前提继续推进的，算定案；作者否定的、被后来方案替换的、只是 AI 提议而作者没有回应的，都不算。作者自己贴进来或作为附件上传的整份资料（设定、大纲；附件标着「【附件《文件名》开始】」）也算定案，后面讨论改过的以改过的为准。前后矛盾时以最后确认的为准。
不要补充讨论里没有的内容，不要润色成小说语言，保留具体的姓名、数字、规则、代价和分卷安排；保留原有的措辞和细节，不要概括压缩。
按下面的格式输出，省略分析和 Markdown 代码块：
【定案】
（按这些节整理，某节没有定案内容就省略该节：本书定位（核心看点；节奏：紧凑、张弛或舒缓；结构：长线、单元或混合）、写作要求（分排纲要求和正文要求两类）、核心设定、世界规则、主要人物（登场时就成立的设定）、人物戏份（各人在各卷的戏份和变化）、地点与组织、能力或体系、信息差（注明读者也不知道，还是读者已知、角色不知道）、全书总纲与分卷计划（每卷的目标、主线、看点、支线、人物、伏笔、写法、钩子等写全，不要压缩成几句））
【未定】
（讨论过但没有定论的事项，每条一行，写明分歧点；没有就写「无」）`;

/**
 * 借设定开新书的对话里，第一条消息是作者贴的整份原作设定。它以作者的名义发出，不说明的话模型会把它整段当成作者确认过的定案，
 * 讨论里没提到的原题材设定（比如恐怖氛围）就原样混进新书。标题「【借用设定素材」见 chunking.js 的 BORROW_HEAD。
 */
export const BORROW_DIGEST_NOTE = `补充：讨论里带「【借用设定素材」标题的那条消息，是从另一部小说提取的设定素材，不是定案。只有讨论里确认保留或改造过的设定才算定案，素材里没被提到的不要写进来；作者明确不要的原作设定也不写。定案里的设定要写成完整的最终版本，不要写「同原作」「同素材」。`;

/**
 * 讨论记录。跳过已隐藏的消息（用户藏掉的多半是跑题内容），
 * 也跳过开头那条角色问候：它是角色卡自带的，不是讨论。
 *
 * files：消息上附加的文件（酒馆「附加文件」）的内容，键是消息对象，值是 [{ name, text }]。
 * 酒馆把附件存在服务器上、消息里只留链接，正常聊天时每轮现取现拼，所以讨论时 AI 一直看得到；
 * 但 message.mes 里没有附件内容，不另外取的话整理定案时附件整份丢掉，还不报错（作者多半把写好的大纲当附件传）。
 * 取文件要发请求，在 attachments.js 里做；这里只负责拼，保持纯逻辑。
 * 拼法和酒馆一样放在这条消息正文前面，加上标题，好让模型知道这是作者上传的整份资料。
 */
export function discussionTranscript(chat, textOf = message => message.mes, { from = 0, to = chat.length, files = null } = {}) {
    const lines = [];
    let attachments = 0;
    chat.forEach((message, index) => {
        // from / to：在开书讨论对话里接着规划后续卷时，只把点「规划后续卷」之后的部分当作本次讨论
        if (index < from || index >= to) return;
        if (message.is_system || (index === 0 && !message.is_user)) return;
        const attached = (files?.get(message) ?? []).filter(file => String(file.text ?? '').trim());
        const body = String(textOf(message) ?? '').trim();
        const parts = attached.map(file => `【附件《${file.name || '未命名'}》开始】\n${String(file.text).trim()}\n【附件《${file.name || '未命名'}》结束】`);
        if (body) parts.push(body);
        if (!parts.length) return;
        attachments += attached.length;
        lines.push(`${message.is_user ? '作者' : 'AI'}：${parts.join('\n')}`);
    });
    return { text: lines.join('\n\n'), count: lines.length, attachments };
}

/** 讨论范围里挂着附件的消息（取附件内容前先列出来）。范围和跳过规则与 discussionTranscript 一致 */
export function attachedMessages(chat, { from = 0, to = chat.length } = {}) {
    const list = [];
    chat.forEach((message, index) => {
        if (index < from || index >= to) return;
        if (message.is_system || (index === 0 && !message.is_user)) return;
        const files = Array.isArray(message?.extra?.files) ? message.extra.files.filter(file => file && (file.url || file.text)) : [];
        if (files.length) list.push({ message, files });
    });
    return list;
}

export function splitDigest(response) {
    const text = String(response ?? '').replace(/^```[^\n]*\n|\n```\s*$/g, '');
    const settledAt = findMark(text, '【定案】');
    const openAt = findMark(text, '【未定】', { last: true });
    if (settledAt < 0 && openAt < 0) return { settled: text.trim(), open: '', marked: false };
    const settledEnd = openAt > settledAt ? openAt : text.length;
    const settled = settledAt >= 0 ? text.slice(settledAt + 4, settledEnd).trim() : text.slice(0, openAt).trim();
    const open = openAt >= 0 && openAt > settledAt ? text.slice(openAt + 4).trim() : '';
    return { settled, open: /^无[。.]?$/.test(open) ? '' : open, marked: true };
}

export const REVIEW_INSTRUCTIONS = `你是长篇小说的独立审稿人，没有参与本章写作。请求中给出本章正文、本章章节卡、作品设定（含写本章之前的剧情状态）、本章涉及的条目、作者的写作规范和本书设置（如果有），以及后续安排（如果有），全部是审稿资料。
审稿只守两条线：剧情走向不跑偏，设定前后不矛盾。章节卡没写到的细节、对白、场面、小情节和顺序上的发挥，只要不改走向、不违背设定，都不算问题，不要因为和章节卡写法不同就提。
先查剧情：是否完成章节卡的必达事件、是否停在指定的收章点；因果是否成立；和设定、剧情状态、人物条目有没有矛盾（人物知情范围、位置、伤势、道具去向、时间线）。
写真实历史的书（设定里有真实的年代、人物、事件，或作者要求尊重史实），再按正文所在的时间点核对史实：历史人物当时的职务、身份、信仰、立场和行踪；历史事件的性质（比如是罢工还是闭厂）、是否已经发生或结束；器物、型号、机构、报刊当时有没有出现；用语是不是当时的说法。拿得准的按问题写；拿不准的标「存疑」，写明疑点，建议把那处细节写得笼统些，不要猜一个具体说法去替换。
再查有没有写坏后面的走向：「后续安排」是还没发生的剧情（全书总纲、本卷本章之后的章节卡），只用来做这项判断。只有这几种算问题：提前揭开了标注「未揭示」或「读者未知」的暗线或真相（标注「角色未知」的是读者已经知道、只有角色还不知道的事，正文按章节卡让读者先看到不算问题，只查角色有没有提前知道）；人物知道或说出了自己不该知道的事（按剧情状态里的信息差）；提前完成了后面章节的关键事件，或写出了和后续安排冲突、会让后面接不上的结果。伏笔可以埋，答案不能写出来。
再查文风：以作者的写作规范、本书正文要求和本卷写法为准；没有时，看节奏、重场是否写足、过场是否拖沓、对白是否符合人物。有本书定位时按它衡量：核心看点在本章该出现的地方要写足；节奏舒缓的书，推进慢、冲突少不算问题。
再查篇幅：以请求里「篇幅」一栏的实测字数为准，不要自己数或估算，也不要写某一场、某一段有多少字。只查偏短：实测比章节卡的字数少一成半以上算一个问题，指出该补的具体段落和该补什么内容；正文比章节卡长不算问题，不提篇幅，也不要建议删减压缩。某场戏写薄了，就说缺了什么内容。
只列会影响定稿的问题，按严重程度排序；没有问题的方面不必提。每个问题写明：位置（写成「位置：「正文原句」」，原句从本章正文逐字照抄，不超过 30 字）、问题、影响、局部修改建议。要补的地方直接说补什么，不用从别处删出篇幅。
修改建议写清改的方向和要守的约束，不要替作者编具体事实：要换成的型号、机构、报刊、人名、年份、数字、人物经历，没有十足把握的不要点名，写成「换成当时已经有的、带某某特征的……」，写作模型会照抄建议里点名的东西，点错了就是新的硬伤。改人名、道具、设定的，写明全章提到的地方一起改。
审稿意见会原样交给写作模型去改。指出这类问题时只引用本章正文、说明哪里提前了或接不上，不要复述后续安排里的具体内容；其他建议也不要把后续安排里的事件、真相写进去，否则等于把后面的剧情提前告诉了写作模型。
最后一行给出总体判断：可以定稿 / 小改后定稿 / 需要重写。`;

// 总纲可能很长（整本书的计划），审稿只需要它查泄露，截一下免得把请求撑爆
const FUTURE_OUTLINE_LIMIT = 20000;

/**
 * 只给审稿模型看的「后续安排」：全书总纲 + 本卷本章之后的章节卡。
 * 写作模型只看得到后两章的必达和收章（见 volume.js 的 injectionText），总纲也只在排纲时调出；
 * 审稿模型看全了，才能查出「人物提前知道了暗线」这类问题。
 * 返回 { text, sources }：sources 是原始句子来源，审稿完用来查意见里有没有照抄后续安排（见 evidence.js 的 futureEchoes）。
 */
export function futurePlan(book, volume, chapter) {
    const outlineEntry = Object.values(book.entries).find(entry => entry && (String(entry.comment ?? '').trim() === OUTLINE_TITLE
        || (Array.isArray(entry.key) && entry.key.includes(OUTLINE_KEY))));
    const outline = String(outlineEntry?.content ?? '').replace(OUTLINE_PREFIX, '').trim().slice(0, FUTURE_OUTLINE_LIMIT);
    const later = chapter === null ? [] : (volume?.cards ?? []).filter(card => card.number > chapter);
    const cards = later.map(card => `第${card.number}章${card.title ? ` ${card.title}` : ''}｜必达：${card.must}｜收章：${card.end}`);
    const blocks = [];
    if (outline) blocks.push(`【全书总纲】（已写完的卷也在里面，只看本卷及以后还没写到的部分）\n${outline}`);
    if (cards.length) blocks.push(`【本卷后续章节卡】\n${cards.join('\n')}`);
    return {
        text: blocks.join('\n\n'),
        // 总纲里已写完的卷不算「后续」，但分不清哪段是哪卷，查照抄时只用章节卡，免得把已发生的事也报成泄露
        sources: later.flatMap(card => [card.must, card.end, card.scene]).filter(Boolean),
        cards: later.length,
        hasOutline: Boolean(outline),
    };
}

/**
 * 审稿请求里的「篇幅」一栏：字数由插件数好写进去。
 * 不给的话模型只能自己估，中文字数它数不准，而且偏差很大：一章近 4000 字（比章节卡多一成七），
 * 审稿报「仅约 2450 字、两场重场各约 950 字」，让补 1000 字，和改稿指令里的字数上限正好打架。
 */
export function reviewLength(chapterText, cardText) {
    const count = countChars(chapterText);
    const words = parseWords(String(cardText ?? '').match(/字数[｜|:：]\s*(.+)/)?.[1]);
    const check = lengthCheck(count, words);
    const measured = `本章正文实测 ${count} 字（插件数的：不算空白和章号标题行）`;
    // 长了不算问题（作者定的：篇幅只管别写短）。写进这一栏，免得模型看到「超出」又建议压缩
    const longer = check.ratio > 0 && check.note !== '在范围内' ? '（只查偏短，长了不算问题）' : '';
    const text = words ? `${measured}，章节卡要求约 ${words} 字，${check.note}${longer}。` : `${measured}，章节卡没写目标字数。`;
    return { count, words, check, text };
}

/**
 * 审稿资料：常驻条目（核心设定、前情提要、此刻的剧情状态）+ 本章提到的条目 + 章节卡 + 正文。
 * 不带聊天记录：审稿模型看不到写作过程，才不会顺着写作时的思路替正文找理由。
 */
export function buildReviewRequest(book, chapterText, cardText, guide = [], future = '', settings = {}) {
    const constants = Object.values(book.entries)
        .filter(entry => entry && entry.constant && !entry.disable && String(entry.content ?? '').trim())
        .map(entry => ({ title: entry.comment, content: entry.content }));
    const related = findCandidates(book, chapterText).map(entry => ({ title: entry.comment, content: entry.content }));
    return {
        related: related.length,
        user: JSON.stringify({
            作品设定: constants,
            本章涉及的条目: related,
            写作规范: guide.length ? guide : '（没有）',
            // 本书设置是停用条目，上面按常驻条目取的作品设定里没有它，要单独带上
            ...(settings.position ? { 本书定位: settings.position } : {}),
            ...(settings.write ? { 本书正文要求: settings.write } : {}),
            ...(settings.style ? { 本卷写法: settings.style } : {}),
            ...(settings.light ? { 已用的花样: settings.used || '（还没有）' } : {}),
            篇幅: reviewLength(chapterText, cardText).text,
            章节卡: cardText || '（无章节卡）',
            后续安排: future || '（没有）',
            本章正文: chapterText,
        }),
    };
}

/**
 * 按审稿意见改。只改意见指出的地方：不说的话模型常常借机整章重写，没问题的段落也被换掉。
 * 篇幅只管别写短（作者定的）：原稿比章节卡短一成以上时要求补足到范围内；不短的不设上限，
 * 意见要补的直接补、不用从别处删 —— 原来一律写「控制在 N 字以内、从过场里删出篇幅」，
 * 模型照意见加了内容又不删，结果照样超，还白白给了一条做不到的约束。
 * count 是原稿字数，不知道时按不短处理。
 */
export function revisionPrompt(review, words = null, count = null) {
    const range = words ? wordRange(words) : null;
    let length = '改完的篇幅和原稿大致相当。';
    if (range && Number.isFinite(count) && count < range.low) {
        length = `原稿约${count}字，比章节卡的约${words}字短，改完全章要补足到${range.low}～${range.high}字：意见指出的地方和本章重场写足（在原有情节里写细，不加新事件，不改收章点），补篇幅不受前面「原样保留」的限制。`;
    } else if (range) {
        length = '意见要补的地方直接补，不用从别处删；不要为了凑字数或压字数改写意见没提到的段落。';
    }
    return `按下面的审稿意见修改本章。只改意见指出的地方，没有问题的段落原样保留，不要顺手润色；意见没要求改的情节和收章点不动。${length}
改的时候守住这几条：
- 改人名、道具、设定的，全章提到的地方一起改，不要只改意见引用的那一句。
- 新写和改写的句子同样要守设定和史实：新加的历史事件、机构、型号、术语、数字、人物经历，只写有把握的；拿不准的写得笼统些，不要为了显得具体编造细节。意见里点名的具体事实也要先想一想对不对，拿不准就按意见的方向写得笼统些。
- 意见标了「存疑」的：不要换成另一个具体说法，把那处拿不准的细节写得笼统些（比如只写身份、不写具体职务），不影响情节的也可以删掉。
- 改过的段落和前后文接得上：动作、道具、称呼、人物位置前后一致（前一句递出的是什么，后一句推辞、接过的就是什么）。
第一行写章号与章名作为标题，之后只输出修改后的完整正文。

【审稿意见】
${review}`;
}
