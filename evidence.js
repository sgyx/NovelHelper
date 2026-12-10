// 原文依据的本地核对。纯逻辑，不碰酒馆接口，方便单独测试。
//
// 为什么要核对：定稿时模型改人物条目、写剧情状态，偶尔会把没发生的事写成发生了，
// 而改动混在一大段条目正文里，人眼很难一条条对回正文。要求模型每处改动附一句正文原句，
// 再在本地查这句话是不是真在正文里 —— 查不到的多半是编的，默认不勾，让作者自己判断。
// 审稿意见、查原文的回答也用同一套核对。

// 比对前去掉空白和标点：模型摘句时常把引号、省略号、全半角标点换掉，
// 按原样逐字比会把大量真引用判成找不到，反而让「找不到」的提示失去意义。
const STRIP_RE = /[\s　"'“”‘’「」『』《》〈〉()（）[\]【】{}<>,，.。!！?？;；:：、…⋯‥—–\-·~～*_#|｜/\\]/g;

/**
 * 去掉空白和标点后的文字，只用来比对。
 * 先做 NFKC：模型摘句时会把「3号房」写成「３号房」、半角字母写成全角，不归一就判成找不到，
 * 条目改动因此默认不勾。
 */
export function normalizeForMatch(text) {
    return String(text ?? '').normalize('NFKC').replace(STRIP_RE, '');
}

// 去掉标点后不到 4 个字的摘句不算依据：「点头」「是」这种几乎在哪章都找得到，核对通过也说明不了什么。
export const MIN_QUOTE_CHARS = 4;

/**
 * 摘句是否出自原文。模型常用省略号把长句截短，所以按省略号拆成几段，要求各段按顺序都出现在原文里。
 * source 可以传 normalizeForMatch 过的文字（核对很多句时省得每句都重新处理一遍原文）。
 */
export function quoteFound(quote, source, { normalized = false } = {}) {
    // ⋯（数学省略号）、‥（两点）也有模型拿来当省略号用
    const parts = String(quote ?? '').split(/[…⋯‥]+|\.{3,}/).map(normalizeForMatch).filter(Boolean);
    if (parts.reduce((sum, part) => sum + [...part].length, 0) < MIN_QUOTE_CHARS) return false;
    const haystack = normalized ? source : normalizeForMatch(source);
    let from = 0;
    for (const part of parts) {
        const at = haystack.indexOf(part, from);
        if (at < 0) return false;
        from = at + part.length;
    }
    return true;
}

/** 模型给的依据可能是数组、单个字符串或缺失，统一成去重后的字符串数组。 */
export function evidenceList(value, max = 5) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    const seen = new Set();
    const result = [];
    for (const item of list) {
        if (typeof item !== 'string') continue;
        const text = item.trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        result.push(text);
        if (result.length >= max) break;
    }
    return result;
}

/**
 * 一组依据的核对结果。
 * status：verified 全部找到；partial 部分找到；unverified 一句都找不到；missing 没给依据。
 * 只有 verified / partial 默认勾选：partial 说明至少有一句是真的，改动本身大概率有来由，只是某句摘错了。
 */
export function checkEvidence(quotes, source) {
    const haystack = normalizeForMatch(source);
    const items = evidenceList(quotes).map(text => ({ text, found: quoteFound(text, haystack, { normalized: true }) }));
    const hits = items.filter(item => item.found).length;
    const status = !items.length ? 'missing' : hits === items.length ? 'verified' : hits ? 'partial' : 'unverified';
    return { items, status, trusted: status === 'verified' || status === 'partial' };
}

export const EVIDENCE_LABELS = {
    verified: '依据已核对',
    partial: '部分依据在正文里找不到',
    unverified: '依据在正文里找不到，默认不勾',
    missing: '没给原文依据，默认不勾',
};

/**
 * 剧情状态的【变化依据】段：提示词要的是每行「变化｜原句」，但模型常写成「变化：「原句」」「变化——“原句”」，
 * 或者一行给好几句「句1」「句2」。只认「｜」时这些整行都会被当成原句去核对，必然找不到，
 * 假警报一多「找不到原句」这个提醒就没人信了。所以：
 * - 先按第一个「｜/|」分开变化和原句；没有竖线时，有成对引号就以第一个引号为界，没有引号再按第一个「：/:/——」分；
 * - 原句部分有成对引号（「」“”『』""）就逐对取，一对一行；没有就整段去掉首尾引号。
 * 写「无」或空段返回空数组。
 */
const QUOTE_PAIR_RE = /「([^」\n]+)」|“([^”\n]+)”|『([^』\n]+)』|"([^"\n]+)"/g;
const QUOTE_OPEN_RE = /[「“『"]/;

function quotePairs(text) {
    return [...text.matchAll(QUOTE_PAIR_RE)].map(match => (match[1] ?? match[2] ?? match[3] ?? match[4]).trim()).filter(Boolean);
}

export function parseChangeBasis(text) {
    const rows = [];
    for (const raw of String(text ?? '').split('\n')) {
        const line = raw.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim();
        if (!line || /^无[。.]?$/.test(line)) continue;
        let change = '';
        let rest = line;
        const bar = line.match(/^(.*?)\s*[｜|]\s*(.+)$/);
        if (bar) {
            change = bar[1];
            rest = bar[2];
        } else if (quotePairs(line).length) {
            const at = line.search(QUOTE_OPEN_RE);
            change = line.slice(0, at);
            rest = line.slice(at);
        } else {
            const sep = line.match(/^(.*?)\s*(?:——|[:：])\s*(.+)$/);
            if (sep) {
                change = sep[1];
                rest = sep[2];
            }
        }
        // 变化说明末尾残留的分隔符（「变化：」「变化——」）去掉
        change = change.replace(/[\s:：—–-]+$/, '').trim();
        const quotes = quotePairs(rest);
        if (quotes.length) {
            for (const quote of quotes) rows.push({ change, quote });
            continue;
        }
        const quote = rest.trim().replace(/^[「“"『]+|[」”"』]+$/g, '').trim();
        if (quote) rows.push({ change, quote });
    }
    return rows;
}

/**
 * 审稿意见里「位置：「原句」」的摘句。只认「位置」栏：意见里别处的引号多半是在引用设定或条目名，
 * 不是正文，拿去核对只会误报。
 */
export function reviewQuotes(review) {
    const quotes = [];
    const re = /位置\s*[｜|:：]\s*[「“"『]([^」”"』\n]+)[」”"』]/g;
    for (const match of String(review ?? '').matchAll(re)) quotes.push(match[1].trim());
    return evidenceList(quotes, 50);
}

/**
 * 审稿意见里有没有照抄「后续安排」的句子。审稿意见会原样插进输入框交给写作模型，
 * 抄了后面章节卡或总纲里的句子，就等于把还没写的剧情提前告诉了写作模型。
 * 按标点切成小句，去标点后够 minChars 字的小句出现在意见里就算一处。
 */
export function futureEchoes(review, futureTexts, { minChars = 8, max = 5 } = {}) {
    const haystack = normalizeForMatch(review);
    if (!haystack) return [];
    const found = [];
    const seen = new Set();
    for (const text of futureTexts) {
        for (const clause of String(text ?? '').split(/[，。！？；、,.!?;\n｜|：:]/)) {
            const key = normalizeForMatch(clause);
            if ([...key].length < minChars || seen.has(key)) continue;
            seen.add(key);
            if (haystack.includes(key)) {
                found.push(clause.trim());
                if (found.length >= max) return found;
            }
        }
    }
    return found;
}
