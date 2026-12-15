// 改编原作弹窗的第一屏：「想怎么改，一句话」。
//
// 新人打开弹窗不知道该用哪种做法（补一处、成批补一类场面、加一条暗线、去续写那边从中间改走向），
// 但他知道自己想改什么。所以先让他说一句，插件把这句话里能在原文里搜到的词提出来（一次很短的请求，
// 也可以自己填），在本地搜，按命中的分布给建议：集中在一两处就直接列出来点进去改；散在全书好几处、
// 或者这句话说的是「后面怎么样」，就建议去改走向。
//
// 不靠出现次数自动判断哪些是专有词：实测一句不含专有词的话，也有中位 4 个片段在书里出现 5 次以上，
// 所以提词交给模型（或作者自己填），本地只负责数和搜。
//
// 纯逻辑，弹窗在 spice-dialog.js。

export const ROUTE_WORD_LIMIT = 5;
// 每个词数到这么多就不往下数了：几百万字的书里人名能出现上万次，数完没意义
export const COUNT_CAP = 999;
// 命中离得多近算同一处：同一章里，或者前后不超过全书的这个比例
const CLUSTER_GAP = 0.01;
// 「就在这里改」最多列几处：再多就不是「一处」了
export const HERE_MAX = 2;

export const ROUTE_WORDS_INSTRUCTIONS = `作者想改一部已经写完的小说，下面是他用一句话说的想法。
从这句话里挑出能在小说原文里直接搜到的词：人名、地名、物件、门派组织，或者这件事在原文里一定会出现的说法（例如「洞房」「比武」「退婚」）。
不要挑「改」「写细」「结局」「加一段」这类说要求的词，不要编这句话里没有、又猜不准原文用不用的词。最多 ${ROUTE_WORD_LIMIT} 个，按重要程度排。
只输出这些词，用空格隔开，不要任何其他文字。`;

/** 拆模型回的词：去掉引号、编号、标点，去重，太长的不要（多半是把整句抄回来了） */
export function parseRouteWords(reply) {
    const words = String(reply ?? '')
        .replace(/```[^\n]*\n?|```/g, ' ')
        .split(/[\s,，、;；|/]+/)
        .map(word => word.replace(/^[\d.)）、]+/, '').replace(/^[「『“"'《【(（]+|[」』”"'》】)）。！？!?：:]+$/g, '').trim())
        .filter(word => word && [...word].length <= 12);
    return [...new Set(words)].slice(0, ROUTE_WORD_LIMIT);
}

/** 每个词在原文里出现几次（数到 COUNT_CAP 为止）。给作者看哪个词搜不到、哪个词太泛 */
export function wordCounts(text, words, cap = COUNT_CAP) {
    const source = String(text ?? '');
    return (words ?? []).map(word => {
        let count = 0;
        for (let at = source.indexOf(word); at >= 0 && count < cap; at = source.indexOf(word, at + word.length)) count++;
        return { word, count, capped: count >= cap };
    });
}

// 这句话说的是「从某处起后面怎么样」：改结局、某人没死、某一方赢了。这类改动原文其余部分不可能一字不动
const REROUTE_RE = /结局|结尾|后面|之后|以后|后来|从此|走向|改成|改为|没有?死|不死|别死|活下来|活着|复活|赢|输|获胜|胜利|战败|失败|在一起|分开|分手|黑化|洗白|另起|重写后|换个结果|没有发生|不发生/;

export function wantsReroute(sentence) {
    return REROUTE_RE.test(String(sentence ?? ''));
}

/**
 * 把命中按位置并成几处：同一章里的、或者前后离得很近的算一处。hits 是 searchBook 的结果（带 pos、title）。
 * 返回 [{ first, hits }]，first 是这一处的第一个命中。
 */
export function clusterHits(hits, textLength, { gap = CLUSTER_GAP } = {}) {
    const sorted = [...(hits ?? [])].sort((a, b) => a.pos - b.pos);
    const near = Math.max(1, Math.floor((textLength || 0) * gap));
    const clusters = [];
    for (const hit of sorted) {
        const last = clusters.at(-1);
        const prev = last?.hits.at(-1);
        if (last && ((hit.title && hit.title === prev.title) || hit.pos - prev.pos <= near)) last.hits.push(hit);
        else clusters.push({ first: hit, hits: [hit] });
    }
    return clusters;
}

/**
 * 按命中分布给建议：
 * - none：没搜到，换个叫法或者自己翻；
 * - here：集中在一两处，直接列出来「就在这里改」；
 * - spread：散在好几处，多半是一类场面（成批补）或一条线（暗线）；
 * reroute：这句话本身像是要改后面的走向，不管命中怎么分布都把「从中间改走向」放在前面。
 * capped：searchBook 只列了前一部分命中（total 比 hits 多），那就不可能只是一两处。
 */
export function routeAdvice({ sentence, hits, total, textLength }) {
    const reroute = wantsReroute(sentence);
    const list = hits ?? [];
    if (!list.length) return { kind: 'none', reroute, clusters: [] };
    const clusters = clusterHits(list, textLength);
    const capped = (total ?? list.length) > list.length;
    return { kind: !capped && clusters.length <= HERE_MAX ? 'here' : 'spread', reroute, clusters };
}

/** 试写两百字：看当前模型和预设写这类内容会不会被拦。只是探路，不进队列 */
export const PROBE_INSTRUCTIONS = `你在给一部已经写完的小说补写内容。按作者的要求，接着给出的原文写两百字左右的正文。
只写正文，不要解释、不要标题，文风贴原文。`;

// 试写本身就是要写正文：runTask 默认的引导语和提醒都在说「不要续写」，不换掉的话测出来的不是正式写时的情况
export const PROBE_LEAD = '以下是任务资料：作者的要求和原作正文。按系统说明，接着原文写一小段：';
export const PROBE_REMINDER = '【任务提醒】不要扮演角色，不要输出思考过程，不要抄原文。只写两百字左右的正文。';

/** 试写的请求正文：要求 + 一段原文（取命中的那一段，没有就取全书中间一段） */
export function probeRequest({ title, want, excerpt }) {
    return `《${title || '小说'}》\n\n【作者的要求】\n${String(want ?? '').trim() || '（没写要求：照原文的风格往下写）'}\n\n【原文】\n${String(excerpt ?? '').trim()}`;
}
