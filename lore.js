// 定稿时更新人物、地点等世界书条目。只放纯逻辑（不碰酒馆接口），方便单独测试。
//
// 关键约束：只把「本章正文里提到的条目」发给模型，而不是整本世界书。
// 写到第五、六卷时世界书会有一两百条，全发既贵又会让模型乱改不相干的条目。
import { splitSpeech, withSpeech } from './voice.js';
import { OUTLINE_KEY, OUTLINE_TITLE, RECAP_TITLE, REVIEW_TITLE_RE, STATE_TITLE } from './constants.js';
import { evidenceList } from './evidence.js';
import { RECENT_MARK, importedUids, splitRecent, withRecent } from './wb-check.js';
import { readJson, jsonFailure } from './json-repair.js';

export const MAX_CANDIDATES = 30;
export const ENTRY_LIMIT = 300;
// 原书条目（用现成世界书开的书，见 wb-check.js）的近况段上限
export const RECENT_LIMIT = 200;

// 第 3 条的变化清单和末尾「逐条检查过……才返回空数组」是 0.11.13 加的：原来的规则几乎全是「不要写」，
// 结尾又是「没有就返回空数组」，Gemini 常常整章都走这个出口，明显的结仇、突破、得失物品也不改。
// 清单只说「出现哪些变化必须改」，不放宽第 2 条的分工（此刻处境、伤势、谁知道什么仍归剧情状态）。
// 称呼写进人物条目而不是交给正文自己记：定稿后旧章节会被隐藏，改口那一章看不到了，模型就会退回最早的叫法
// （结了道侣还叫全名、成婚了还叫「林姑娘」）。人物出场时条目按名字调出，此刻的叫法正好跟着进上下文。
export const LORE_INSTRUCTIONS = `你负责维护长篇小说世界书里的人物、地点、组织、能力、物品等条目。请求里给出本章定稿正文、本章涉及的现有条目，以及全部条目名单。
1. 只依据定稿正文里已经发生的事实修改。人物的推测、谎言、误会按各自的知情范围理解，不当作事实写入。
2. 条目只写会持续一段时间的状态：身份、实力境界、立场、人际关系、对主要人物的称呼、持有的重要物品、长期目标。称呼在人物条目里单写一行，只写此刻的叫法，分场合的分开写，如「称呼：对某人，人前叫『师尊』，私下叫名字，亲密时叫『夫君』」；不再用的旧叫法删掉。此刻在哪、在做什么、伤势、谁知道什么，由常驻的「剧情状态」维护，条目里不写，免得两处各写一份、日后互相矛盾。不要追加「第N章发生了……」式的经历；过去的经历只保留会影响后文的因果，压成一两句。
3. 逐个检查「本章涉及的现有条目」，对照定稿正文看本章有没有让它发生下面这些长期变化，有任何一项而条目里还没写或写的是旧情况，就要改写：
   - 人际关系：初次结识、结仇、结盟、拜师收徒、确立或断绝关系、对某人的好感或敌意明显转变；
   - 称呼：对主要人物改口（拜师后改叫师父、确立关系或成婚后改叫昵称或「夫君」「老公」、翻脸后连名带姓），或者多了只在某种场合用的叫法；人物条目里还没有称呼这一行、而本章正文写出了他对主要人物的叫法，也补上；
   - 实力境界与能力：突破、学会新能力，或长期性的受损（如修为被废、落下残疾；一时的伤势归剧情状态）；
   - 重要物品：得到、失去、交出、毁坏；
   - 身份：地位升降、加入或离开组织、身份公开（只有个别人知道的仍是剧情状态里的信息差）；
   - 立场与态度：倒戈、投靠、对某件事的看法根本改变；
   - 长期目标：立下、放弃、达成；
   - 地点、组织、物品等条目：归属、势力格局、存亡的变化。
   没有这些变化的条目不要输出。改写时给出该条目的完整新正文，保留仍然成立的旧信息（标了「原书条目」的除外，见第 7 条）。
4. 正文中首次出现、后文很可能再出现的专名才新建条目；路人和一次性事物不建。新建前核对全部条目名单，已有的不要重复建。
5. keywords 只用全名和独特的别名，不用单字，不用「师父」「长老」「少年」这类泛称。
6. 每个条目正文控制在 ${ENTRY_LIMIT} 字以内（原书条目只管近况，见第 7 条）。
7. 标了「原书条目」的是原书作者写的设定，只给了「原书设定」和「近况」：原书设定一个字都不能改。它有上面那些长期变化时，updates 里这一项的 content 只写新的近况：这个条目现在和原书设定不一样的长期状态，替换掉旧近况（旧近况里仍然成立的要保留），${RECENT_LIMIT} 字以内。
8. 每处改动和新建都在 evidence 里给出 1～3 句定稿正文的原句作依据：逐字照抄，每句不超过 40 字，不要改写、概括或把几句拼成一句。在定稿正文里找不到依据的改动不要输出。
只返回 JSON：{"updates":[{"title":"现有条目名","content":"完整新正文","reason":"一句话说明改了什么","evidence":["定稿正文原句"]}],"created":[{"title":"","keywords":[""],"content":"","reason":"","evidence":["定稿正文原句"]}]}。逐条检查过、确实没有长期变化也没有要新建的，才返回空数组。`;

function keyMatcher(key) {
    const raw = String(key ?? '').trim();
    if (!raw) return null;
    // 酒馆允许把关键词写成 /正则/标志 的形式。
    const regex = raw.match(/^\/(.+)\/([a-z]*)$/s);
    if (regex) {
        try {
            const pattern = new RegExp(regex[1], regex[2].replace('g', ''));
            return text => pattern.test(text);
        } catch {
            return null;
        }
    }
    return text => text.includes(raw);
}

/** 不参与条目更新的：剧情状态（另有专门流程）、总纲、常驻条目（世界规则，很少因一章改变）、已停用的。 */
export function isLoreEntry(entry) {
    if (!entry || entry.disable || entry.constant) return false;
    const title = String(entry.comment ?? '').trim();
    // 卷回顾和前情提要是收卷流程管的，不让每章的条目更新去动它们。
    if (title === STATE_TITLE || title === OUTLINE_TITLE || title === RECAP_TITLE || REVIEW_TITLE_RE.test(title)) return false;
    if (Array.isArray(entry.key) && entry.key.includes(OUTLINE_KEY)) return false;
    return true;
}

/**
 * 找出正文里提到的条目，按出现次数排序，最多 MAX_CANDIDATES 条。
 * 用条目名和全部主关键词去匹配，命中任意一个就算提到。
 */
export function findCandidates(book, text) {
    const hits = [];
    for (const entry of Object.values(book.entries)) {
        if (!isLoreEntry(entry)) continue;
        const keys = [entry.comment, ...(Array.isArray(entry.key) ? entry.key : [])];
        let count = 0;
        for (const key of keys) {
            const match = keyMatcher(key);
            if (match?.(text)) count += String(key).startsWith('/') ? 1 : text.split(String(key).trim()).length - 1;
        }
        if (count > 0) hits.push({ entry, count });
    }
    return hits.sort((a, b) => b.count - a.count).slice(0, MAX_CANDIDATES).map(item => item.entry);
}

export function buildLoreRequest(book, manuscript, chapterName) {
    const candidates = findCandidates(book, manuscript);
    const imported = importedUids(book);
    const describe = entry => {
        // 说话行（「说话：」「对主角：」，作者在本书设置的「人物说话」里定）不发给模型：模型返回的是整条新正文，
        // 代码看不出它删了哪一行，所以干脆不让它看到，解析回复时再拼回去（parseLoreResponse）
        if (!imported.has(entry.uid)) return { title: entry.comment, keywords: entry.key, content: splitSpeech(entry.content).rest };
        const { base, recent } = splitRecent(entry.content);
        return { title: entry.comment, keywords: entry.key, 原书条目: true, 原书设定: base, 近况: recent || '（还没有）' };
    };
    const roster = Object.values(book.entries).filter(isLoreEntry)
        .map(entry => `${entry.comment || '（无名）'}：${(entry.key ?? []).join('、')}`);
    return {
        candidates,
        user: JSON.stringify({
            定稿章节: chapterName,
            本章涉及的现有条目: candidates.map(describe),
            全部条目名单: roster,
            定稿正文: manuscript,
        }),
    };
}

function cleanKeywords(list, title) {
    const keys = Array.isArray(list) ? list : [];
    // 单字关键词几乎每章都会误触发，直接丢掉；一个都不剩时退回用条目名。
    const kept = [...new Set(keys.filter(key => typeof key === 'string').map(key => key.trim()).filter(key => [...key].length >= 2))];
    return kept.length ? kept : [title];
}

/**
 * 解析模型回复，并和发出去的候选条目对上号。
 * 只接受对「发出去的条目」的改写：模型没看过原文的条目，改写等于凭空覆盖。
 */
export function parseLoreResponse(response, candidates, book) {
    const text = String(response ?? '');
    let data;
    try {
        data = readJson(text);
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的条目更新，请重新生成。');
    }
    const byTitle = new Map(candidates.map(entry => [String(entry.comment ?? '').trim(), entry]));
    const imported = importedUids(book);
    const existingTitles = new Set(Object.values(book.entries).map(entry => String(entry?.comment ?? '').trim()).filter(Boolean));
    const changes = [];
    const ignored = [];

    for (const item of Array.isArray(data.updates) ? data.updates : []) {
        const title = String(item?.title ?? '').trim();
        const content = String(item?.content ?? '').trim();
        const entry = byTitle.get(title);
        if (!entry) {
            if (title) ignored.push(`${title}（不在本章涉及的条目里）`);
            continue;
        }
        if (imported.has(entry.uid)) {
            const change = recentChange(entry, content, item);
            if (change.ignored) ignored.push(change.ignored);
            else if (change.update) changes.push(change.update);
            continue;
        }
        // 拼回发请求时拆掉的说话行，以原来的为准（模型自己又写了的去掉）。不放在共用的写回函数里拼：
        // 那样定稿弹窗的新旧对比会显示「说话行被删了」
        const merged = content ? withSpeech(content, splitSpeech(entry.content).lines) : '';
        if (!merged || merged === String(entry.content ?? '').trim()) continue;
        changes.push({ type: 'update', uid: entry.uid, title, before: String(entry.content ?? ''), content: merged, keys: entry.key, reason: String(item?.reason ?? '').trim(), evidence: evidenceList(item?.evidence) });
    }
    for (const item of Array.isArray(data.created) ? data.created : []) {
        const title = String(item?.title ?? '').trim();
        const content = String(item?.content ?? '').trim();
        if (!title || !content) continue;
        if (existingTitles.has(title) || [STATE_TITLE, '全书总纲'].includes(title)) {
            ignored.push(`${title}（已有同名条目）`);
            continue;
        }
        existingTitles.add(title);
        changes.push({ type: 'create', title, before: '', content, keys: cleanKeywords(item?.keywords, title), reason: String(item?.reason ?? '').trim(), evidence: evidenceList(item?.evidence) });
    }
    return { changes, ignored };
}

/**
 * 原书条目的改动只认近况：模型照规则只写近况最好；它要是带上了「【近况】」标记或整条重写了，
 * 取标记之后的部分；没有标记又明显比近况上限长，多半是把原书设定重写了一遍，不采用。
 */
function recentChange(entry, content, item) {
    const title = String(entry.comment ?? '').trim();
    const before = String(entry.content ?? '');
    const { base, recent: oldRecent } = splitRecent(before);
    let recent = (content.includes(RECENT_MARK) ? splitRecent(content).recent : content).trim();
    // 模型没照规则、把原书设定也抄了一遍：去掉抄回来的那段，只留多出来的（不然原书设定会在近况里再出现一次）
    if (base && recent.includes(base)) recent = recent.replace(base, '').trim();
    else {
        const shared = commonPrefix(recent, base);
        if (shared >= Math.min(40, base.length * 0.5)) recent = recent.slice(shared).trim();
    }
    if ([...recent].length > RECENT_LIMIT * 1.5) return { ignored: `${title}（原书条目只能改近况，模型重写了整条，没有采用）` };
    if (!recent || recent === oldRecent) return {};
    const next = withRecent(base, recent);
    return { update: { type: 'update', uid: entry.uid, title, before, content: next, keys: entry.key, reason: String(item?.reason ?? '').trim(), evidence: evidenceList(item?.evidence), recentOnly: true } };
}

function commonPrefix(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
}

function popcount(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * 按句子做最长公共子序列对比。条目一般只有一两段，按行比会整段标红，看不出改了哪句。
 *
 * 输出必须和最早的写法逐项一致（「整理进总纲」、定稿、回退、收卷、体检都按它显示改动，
 * 同样的改动换了显示位置作者会以为结果变了），所以没有换成 Myers 之类的算法，而是保留原算法：
 * 「后缀 LCS 表 dp[i][j] = LCS(a[i:], b[j:])」+「从头往后走，相同就算相同，否则 dp[i+1][j] >= dp[i][j+1] 先删」。
 * 原写法几万字的总纲要建几百万格的二维数组、每格 trim 两次，总纲框每敲一个字都卡。现在只换算表的办法：
 * - 句子先 trim 后编号，比较只比整数；
 * - 相同的开头不进表：从头走时它们一定逐句判成相同，用不到表；
 * - 相同的结尾也不进表，但不能像开头那样直接判相同（走到结尾段时，中间剩下的句子可能先和结尾段的句子配上，
 *   原写法给出的顺序就不一样），所以结尾段的表值按公式算：中间段表值 + 结尾段长度，
 *   走进结尾段之后是 k - max(i - m, j - n)（一边只剩结尾段时，它必然整段是另一边的子序列）；
 * - 中间段的表只存「同一行相邻两格差 1 还是 0」的位（LCS 表相邻格只差 0 或 1），取值时数位。
 *   不能只留两行滚动：表是从后往前算的，走法从前往后，要用到每一行。
 * tests/lore.test.js 里拿原写法对随机输入逐项对照。
 */
export function diffSentences(before, after) {
    const split = text => String(text ?? '').split(/(?<=[。！？；!?;\n])/).filter(part => part.length);
    const a = split(before);
    const b = split(after);
    const ids = new Map();
    const idOf = part => {
        const key = part.trim();
        let id = ids.get(key);
        if (id === undefined) ids.set(key, id = ids.size);
        return id;
    };
    const ia = Int32Array.from(a, idOf);
    const ib = Int32Array.from(b, idOf);
    let head = 0;
    while (head < a.length && head < b.length && ia[head] === ib[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && ia[a.length - 1 - tail] === ib[b.length - 1 - tail]) tail++;
    const m = a.length - head - tail;
    const n = b.length - head - tail;
    const words = (n + 31) >>> 5;
    const bits = new Uint32Array(m * words);
    let below = new Int32Array(n + 1);
    let row = new Int32Array(n + 1);
    for (let i = m - 1; i >= 0; i--) {
        const x = ia[head + i];
        const base = i * words;
        row[n] = 0;
        for (let j = n - 1; j >= 0; j--) {
            const value = x === ib[head + j] ? below[j + 1] + 1 : Math.max(below[j], row[j + 1]);
            row[j] = value;
            if (value !== row[j + 1]) bits[base + (j >>> 5)] |= 1 << (j & 31);
        }
        [row, below] = [below, row];
    }
    // 中间段的表值：第 i 行第 j 格往后的位数
    const middle = (i, j) => {
        if (i >= m || j >= n) return 0;
        const base = i * words;
        let w = j >>> 5;
        let count = popcount(bits[base + w] >>> (j & 31));
        for (w++; w < words; w++) count += popcount(bits[base + w]);
        return count;
    };
    // 原写法的 dp[i][j]；只在走过相同开头之后用，所以 i、j 都不小于 head
    const dp = (i, j) => {
        const x = i - head;
        const y = j - head;
        return x <= m && y <= n ? middle(x, y) + tail : tail - Math.max(x - m, y - n);
    };
    const parts = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (ia[i] === ib[j]) {
            parts.push({ type: 'same', text: b[j] });
            i++;
            j++;
        } else if (dp(i + 1, j) >= dp(i, j + 1)) {
            parts.push({ type: 'removed', text: a[i++] });
        } else {
            parts.push({ type: 'added', text: b[j++] });
        }
    }
    while (i < a.length) parts.push({ type: 'removed', text: a[i++] });
    while (j < b.length) parts.push({ type: 'added', text: b[j++] });
    return parts;
}

/**
 * 把勾选的改动写进刚从服务器重读的世界书数据。
 * snapshot 是生成时看到的条目正文：写回前条目被手动改过就跳过它，不覆盖用户的修改。
 */
export function applyLoreChanges(book, changes, { createEntry, syncOriginal }) {
    const applied = [];
    const skipped = [];
    // 真正落盘的改动，定稿日志靠它撤销（见 history.js）
    const records = [];
    for (const change of changes) {
        if (change.type === 'update') {
            const entry = book.entries[change.uid];
            if (!entry || String(entry.comment ?? '').trim() !== change.title) {
                skipped.push(`${change.title}（条目已不存在）`);
                continue;
            }
            if (String(entry.content ?? '') !== change.before) {
                skipped.push(`${change.title}（生成后被手动改过）`);
                continue;
            }
            entry.content = change.content;
            syncOriginal(book, entry.uid, 'content', change.content);
            applied.push(change.title);
            records.push({ type: 'update', uid: entry.uid, title: change.title, before: change.before, after: change.content });
        } else {
            if (Object.values(book.entries).some(entry => String(entry?.comment ?? '').trim() === change.title)) {
                skipped.push(`${change.title}（已有同名条目）`);
                continue;
            }
            const entry = createEntry('', book);
            if (!entry) {
                skipped.push(`${change.title}（无法创建条目）`);
                continue;
            }
            Object.assign(entry, {
                comment: change.title,
                content: change.content,
                key: change.keys,
                constant: false,
                position: 1,
                addMemo: true,
                matchWholeWords: false,
                displayIndex: entry.uid,
                // 人物条目里常提到别的人名，开递归会连锁触发一串条目。
                preventRecursion: true,
            });
            applied.push(`${change.title}（新建）`);
            records.push({ type: 'create', uid: entry.uid, title: change.title, before: '', after: change.content });
        }
    }
    return { applied, skipped, records };
}

/** 作品世界书里常驻（蓝灯、未停用）条目的总字数，面板和定稿弹窗用来提示是否超出预算。 */
export function constantChars(book) {
    return Object.values(book.entries)
        .filter(entry => entry && entry.constant && !entry.disable)
        .reduce((sum, entry) => sum + [...String(entry.content ?? '')].length, 0);
}
