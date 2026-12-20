// 导入已有大纲：作者已经用别的模型（或自己）写好了一整份大纲，想直接拿来建书，在上面改几处。
//
// 走正常的「整理定案 → 生成条目」会出两个问题：
// - 整理定案会把整份大纲重新概括一遍。大纲是作者反复打磨过的，台词方向、说话方式、年代细节这些措辞一概括就没了；
// - 生成条目要模型把分卷大纲整段复述进 outline 字段，一万多字的原文它一定会压缩。
// 所以这里不让模型复述原文：
// 1. 按标题把底稿切成节，修改时模型只输出改了的节，没提到的节插件逐字保留（和总纲按卷合并同一个思路，见 outline-patch.js）；
// 2. 建书时模型只判断每一节放到哪里，再提炼本书设置、核心设定、人物条目、故事线这些要重新组织的部分；
//    全书总纲由插件用原文按节拼出来。模型没归位的节也原样放进总纲——宁可总纲长一点，不能悄悄丢内容。
//
// 底稿存在开书讨论对话自己的 chat_metadata 里（volume.draft，和借设定的素材一样跟着对话走）。
// 纯逻辑，不碰酒馆接口，方便单独测试；导入弹窗在 draft-dialog.js，建书在 newbook.js。
import { headingNumber, splitOutline } from './outline-patch.js';
import { readJson as readJsonObject, jsonFailure } from './json-repair.js';
import { FOUNDATION_RULE, LORE_RULE, SETTINGS_RULE, THREADS_BUILD_RULE } from './book-workflow.js';

const MD_HEADING = /^\s{0,3}#{1,6}\s+\S/;
// 没有 Markdown 标题的纯文本大纲：「第一卷」「一、」「【人物】」这类独占一行的短标题
const PLAIN_HEADING = /^\s*(?:第\s*[\d零〇一二三四五六七八九十百两]+\s*[卷部篇]|[一二三四五六七八九十]+[、.．]|【[^】]{1,20}】\s*$)/;
// 连这种标题都没有时按段落凑成大约这么长的一节
const CHUNK_CHARS = 1500;

const charCount = text => [...String(text ?? '')].length;

function headingTitle(line) {
    return line.replace(/^\s*#{1,6}\s*/, '').replace(/\*\*/g, '').trim();
}

/**
 * 按标题切节。返回 { mode, sections: [{ id, title, text }] }，text 是这一节的原文（含标题行），
 * 所有节的 text 用换行接起来就是原文，一个字不差（joinDraft）。
 * mode：markdown（按 # 标题）/ plain（按「第一卷」「一、」这类标题）/ chunk（都没有，按段落凑）。
 */
export function splitDraft(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const count = re => lines.filter(line => re.test(line) && charCount(line.trim()) <= 60).length;
    const mode = count(MD_HEADING) >= 2 ? 'markdown' : count(PLAIN_HEADING) >= 2 ? 'plain' : 'chunk';
    const groups = [];
    if (mode === 'chunk') {
        let current = [];
        let size = 0;
        for (const line of lines) {
            current.push(line);
            size += charCount(line);
            // 只在空行处断开，不把一段话切成两半
            if (!line.trim() && size >= CHUNK_CHARS) {
                groups.push(current);
                current = [];
                size = 0;
            }
        }
        if (current.length) groups.push(current);
    } else {
        const re = mode === 'markdown' ? MD_HEADING : PLAIN_HEADING;
        let current = [];
        for (const line of lines) {
            if (re.test(line) && charCount(line.trim()) <= 60 && current.some(item => item.trim())) {
                groups.push(current);
                current = [];
            }
            current.push(line);
        }
        groups.push(current);
    }
    const sections = groups.map((group, index) => {
        const first = group.find(line => line.trim()) ?? '';
        const isHeading = mode !== 'chunk' && (mode === 'markdown' ? MD_HEADING : PLAIN_HEADING).test(first);
        const title = isHeading ? headingTitle(first) : `${first.trim().slice(0, 20)}${charCount(first.trim()) > 20 ? '…' : ''}` || '（空白）';
        return { id: index + 1, title, text: group.join('\n') };
    });
    return { mode, sections };
}

export function joinDraft(sections) {
    return sections.map(section => section.text).join('\n');
}

/** 发给模型的底稿：每节前面加插件的标记「〔节N〕」，模型按节号指出要改哪里 */
export function draftForModel(sections) {
    return sections.map(section => `〔节${section.id}〕\n${section.text.trim()}`).join('\n\n');
}

/** 模型给的整节新写法：去掉它自己带上的「〔节N〕」标记，结尾留一个空行，接下一节的标题时不会粘在一起 */
function sectionText(content) {
    const text = String(content ?? '').replace(/^\s*〔\s*节\s*\d+\s*〕\s*\n?/, '').trim();
    return text ? `${text}\n` : '';
}

/**
 * 把讨论里定下的修改落到底稿上。changes 整节替换，added 插在某节后面（after = 0 表示最前面），removed 删节。
 * 返回新的节列表（节号按新顺序重排），以及改了、加了、删了、忽略了哪些（按原节号），和明显变短的节（可能被压缩了）。
 */
export function mergeDraft(sections, { changes = [], added = [], removed = [] } = {}) {
    const ids = new Set(sections.map(section => section.id));
    const replace = new Map();
    const ignored = [];
    for (const item of Array.isArray(changes) ? changes : []) {
        const id = Number(item?.id);
        const text = sectionText(item?.content);
        if (!ids.has(id) || !text) {
            if (item) ignored.push(`改第 ${item.id} 节`);
            continue;
        }
        replace.set(id, text);
    }
    const drop = new Set((Array.isArray(removed) ? removed : []).map(Number).filter(id => ids.has(id)));
    const inserts = new Map();
    for (const item of Array.isArray(added) ? added : []) {
        const after = Number(item?.after);
        const text = sectionText(item?.content);
        if (!text || !(after === 0 || ids.has(after))) {
            if (item) ignored.push(`在第 ${item.after} 节后加内容`);
            continue;
        }
        inserts.set(after, [...(inserts.get(after) ?? []), text]);
    }
    const result = [];
    const shrunk = [];
    const push = (text, title) => result.push({ id: result.length + 1, title, text });
    for (const text of inserts.get(0) ?? []) push(text, '（新增）');
    for (const section of sections) {
        if (!drop.has(section.id)) {
            const text = replace.get(section.id) ?? section.text;
            // 新写法比原来短四成以上：多半是模型把没要改的句子也压缩了
            if (replace.has(section.id) && charCount(text.trim()) < charCount(section.text.trim()) * 0.6) shrunk.push(section.id);
            push(text, section.title);
        }
        for (const text of inserts.get(section.id) ?? []) push(text, '（新增）');
    }
    return {
        sections: result,
        changed: [...replace.keys()].filter(id => !drop.has(id)).sort((a, b) => a - b),
        added: [...inserts.values()].flat().length,
        removed: [...drop].sort((a, b) => a - b),
        ignored,
        shrunk,
    };
}

/** 第一步的结果怎么跟作者说：改了哪些节、哪些可能被压缩、哪些对不上节号没采用 */
export function revisionSummary(merged, openCount = 0) {
    const touched = merged.changed.length || merged.added || merged.removed.length;
    const notes = touched
        ? [
            merged.changed.length ? `改了第 ${merged.changed.join('、')} 节` : '',
            merged.added ? `新增 ${merged.added} 处` : '',
            merged.removed.length ? `删了第 ${merged.removed.join('、')} 节` : '',
            '其余逐字保留',
        ]
        : ['讨论里没有找到定下的修改，底稿原样保留'];
    if (merged.shrunk.length) notes.push(`第 ${merged.shrunk.join('、')} 节改完比原来短了四成以上，可能被压缩了，请展开对比核对`);
    if (merged.ignored.length) notes.push(`模型还写了对不上节号的修改（${merged.ignored.join('、')}），没有采用`);
    if (openCount) notes.push('没定论的事项单独列在上面');
    return {
        notes: `${notes.filter(Boolean).join('；')}。`,
        tone: merged.shrunk.length || merged.ignored.length ? 'warn' : '',
        touched: Boolean(touched),
    };
}

/**
 * 存在底稿里的第一步结果（draft.revised）：{ text 改后的大纲, before 改之前（对比用）, open 没定论的事项, notes, tone,
 * count 落修改时讨论有几条消息, through 落修改时对话有几条消息（消息下标，这之前的讨论已经落进 text）, at, edited 作者在大纲框里手改过 }。
 * 落修改要请求一次模型，关了弹窗再打开不该重来一遍；作者在框里手改的也一起存。
 * 底稿原文（draft.text）不动，对比「改之前」用它；讨论时带的是改后的 text（见 draftInjection）：
 * 作者常常分几轮走 —— 先分卷、落一次，再在分好的卷上加料。带原稿的话，加料时 AI 看不到已经落上去的分卷。
 * 再导入一份底稿会整个换掉 draft，这份结果跟着没了，不会套到新底稿上。
 */
export function readRevision(draft) {
    const saved = draft?.revised;
    if (!saved || typeof saved !== 'object' || typeof saved.text !== 'string' || !saved.text.trim()) return null;
    return {
        text: saved.text,
        before: typeof saved.before === 'string' ? saved.before : String(draft.text ?? ''),
        open: (Array.isArray(saved.open) ? saved.open : []).map(item => String(item ?? '').trim()).filter(Boolean),
        notes: String(saved.notes ?? ''),
        tone: saved.tone === 'warn' ? 'warn' : '',
        count: Number.isFinite(Number(saved.count)) ? Number(saved.count) : 0,
        through: Number.isInteger(saved.through) && saved.through > 0 ? saved.through : null,
        at: Number(saved.at) || 0,
        edited: Boolean(saved.edited),
    };
}

/** 重开弹窗时第一步那一行的说明：上次的结果 + 之后讨论有没有新消息 */
export function revisionStatus(revision, count) {
    if (!revision) return '';
    const parts = [];
    if (revision.count) parts.push(`已用上次落好的修改：${revision.notes.replace(/。$/, '')}`);
    else parts.push('还没把讨论里的修改落到底稿上');
    if (revision.edited) parts.push('大纲框里手改过的内容也已保存');
    const newer = count - revision.count;
    if (revision.count && newer > 0) parts.push(`之后讨论里又多了 ${newer} 条消息，有新定下的修改就再点一次（以框里现在的大纲为底稿）`);
    else if (!revision.count && count) parts.push('讨论里定了要改的话点上面的按钮');
    return `${parts.join('；')}。`;
}

export const DESTINATIONS = {
    outline: '全书总纲（原文）',
    settings: '本书设置',
    foundation: '核心设定',
    lore: '人物等条目',
    threads: '故事线',
    skip: '不写进世界书',
};

/** 模型给的「每节放到哪里」。认不出的去处丢掉；一个去处都没有、或者模型压根没提到的节算没归位 */
export function parseDraftMap(list, sections) {
    const map = new Map();
    for (const item of Array.isArray(list) ? list : []) {
        const id = Number(item?.id);
        if (!sections.some(section => section.id === id)) continue;
        const to = [...new Set((Array.isArray(item?.to) ? item.to : [item?.to]).map(value => String(value ?? '').trim()).filter(value => value in DESTINATIONS))];
        // skip 和别的去处一起出现时以别的为准：模型拿不准时两个都写，宁可留下
        const kept = to.length > 1 ? to.filter(value => value !== 'skip') : to;
        if (kept.length) map.set(id, { to: kept, note: String(item?.note ?? '').trim() });
    }
    return map;
}

/**
 * 一节的标题层级，数字越小越高。Markdown 看「#」的个数；纯文本大纲里「一、」比「第N卷」高一级、「【人物】」比「第N卷」低一级。
 * 不是标题（按段落凑的节、开头的引言）返回 null。
 */
export function headingLevel(section) {
    const first = String(section?.text ?? '').split('\n').find(line => line.trim()) ?? '';
    const markdown = first.match(/^\s{0,3}(#{1,6})\s+\S/);
    if (markdown) return markdown[1].length;
    if (/^\s*[一二三四五六七八九十]+[、.．]/.test(first)) return 1;
    if (/^\s*第\s*[\d零〇一二三四五六七八九十百两]+\s*[卷部篇]/.test(first)) return 2;
    if (/^\s*【[^】]{1,20}】\s*$/.test(first)) return 3;
    return null;
}

/** 这一节本身是不是卷标题（「### 第三卷：十年」「第三卷 十年」），不算正文里顺带提到某一卷的 */
function isVolumeSection(section) {
    const first = String(section?.text ?? '').split('\n').find(line => line.trim()) ?? '';
    return headingNumber(first) !== null;
}

/**
 * 用原文拼全书总纲：去处里有 outline 的节，加上没归位的节。
 *
 * 顺序基本照原文，只挪一种节：全书性的附录（配角支线、篇幅比例、番外备选这类）挪到第一卷之前、和总纲开头放在一起。
 * 总纲是按「第N卷」标题切卷的（outline-patch.js），附录夹在某一卷后面的话就被算进那一卷：
 * 收卷、规划时模型改写那一卷，就得把这一大段原样带上，容易被压缩丢掉。
 *
 * 怎么认附录：看标题层级。第一卷之后，层级和卷标题一样或更高的非卷标题（「## 六、配角支线」「### 支线一」）是附录，
 * 它下面更低层级的小节跟着一起挪；比卷标题低的（「#### 尾声」）是那一卷自己的小节，留在原处。
 * 不管附录在两卷中间还是在最后一卷后面都一样处理；第一卷之前的本来就在开头，不用动。
 * 信息差标注也放在第一卷之前，理由相同。
 */
export function assembleOutline(sections, map, secrets = []) {
    const picked = sections.filter(section => !map.has(section.id) || map.get(section.id).to.includes('outline'));
    const block = secretsBlock(secrets);
    const first = picked.findIndex(isVolumeSection);
    if (first < 0) {
        // 没有单独成节的卷标题（纯段落的大纲）：分不出层级，不挪，信息差标注放在第一处提到卷的地方之前
        const at = picked.findIndex(section => section.text.split('\n').some(line => headingNumber(line) !== null));
        if (!block) return joinDraft(picked).trim();
        const parts = picked.map(section => section.text.trim());
        if (at < 0) parts.push(block);
        else parts.splice(at, 0, block);
        return parts.filter(Boolean).join('\n\n');
    }
    const volumeLevels = picked.filter(isVolumeSection).map(headingLevel).filter(level => level !== null);
    const volumeLevel = volumeLevels.length ? Math.min(...volumeLevels) : null;
    const head = picked.slice(0, first);
    const volumes = [];
    const appendix = [];
    let inAppendix = false;
    for (const section of picked.slice(first)) {
        if (isVolumeSection(section)) {
            inAppendix = false;
            volumes.push(section);
            continue;
        }
        const level = headingLevel(section);
        if (volumeLevel !== null && level !== null && level <= volumeLevel) inAppendix = true;
        (inAppendix ? appendix : volumes).push(section);
    }
    if (!block && !appendix.length) return joinDraft(picked).trim();
    return [...head, ...appendix].map(section => section.text.trim())
        .concat(block ? [block] : [], volumes.map(section => section.text.trim()))
        .filter(Boolean).join('\n\n');
}

/** 模型标出来的信息差：「读者未知 / 角色未知」两种，审稿查泄露按这个分（见 discussion.js 的审稿规则） */
export function secretsBlock(secrets) {
    const lines = (Array.isArray(secrets) ? secrets : [])
        .map(item => ({
            text: String(item?.text ?? '').trim(),
            kind: /读者/.test(String(item?.kind ?? '')) ? '读者未知' : '角色未知',
            reveal: String(item?.reveal ?? '').trim(),
        }))
        .filter(item => item.text)
        .map(item => `- ${item.text}｜${item.kind}${item.reveal ? `｜${item.reveal}揭开` : ''}`);
    return lines.length
        ? `【信息差标注】「读者未知」：读者和角色都还不知道，揭开之前正文不能写出来；「角色未知」：读者已经知道，只是角色还不知道，正文可以按安排先让读者看到。\n${lines.join('\n')}`
        : '';
}

// 别处写的大纲常用的卷标题写法，插件不认（只认「第N卷」）：认出来时提醒作者改，而不是只说「没分卷」
const OTHER_VOLUME_HEADING = /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(?:卷\s*[\d一二三四五六七八九十百]+|第\s*[\d一二三四五六七八九十百]+\s*[部篇册](?!分)|(?:part|volume|vol\.?|book)\s*\d+)/i;

/**
 * 导入时检查底稿有没有插件认得出的分卷。返回 { volumes: 卷号数组, other: 认不出的卷标题样例, note, tone }。
 * 为什么导入时就要说：建书后总纲靠「第N卷」标题切卷 —— 开卷排纲找本卷计划、收卷修订总纲、规划后续卷只改相关几卷都靠它；
 * 切不开的话后两步只能让模型整份重写总纲，长总纲一定被压缩。等写到收卷才发现就晚了。
 */
export function draftVolumeCheck(text) {
    const split = splitOutline(text);
    const volumes = split ? [...new Set(split.sections.map(section => section.number))] : [];
    const other = String(text ?? '').split(/\r?\n/).filter(line => [...line.trim()].length <= 40 && OTHER_VOLUME_HEADING.test(line)).map(line => line.trim()).slice(0, 3);
    if (volumes.length) {
        return { volumes, other, tone: '', note: `认出 ${volumes.length} 卷分卷大纲（第 ${volumes[0]}～${volumes.at(-1)} 卷）。导入后想加料、改某一卷，用「规划提示词」里的「加料」「改一处」。` };
    }
    if (other.length) {
        return { volumes, other, tone: 'warn', note: `像是有分卷，但卷标题（比如「${other[0]}」）插件认不出：插件只认每卷单独一行、以「第N卷」开头的标题（如「## 第1卷：入局」）。建议导入前在框里把卷标题改成这种写法，不然建书后总纲没法按卷切分。` };
    }
    return { volumes, other, tone: 'warn', note: '没有分卷大纲（没找到以「第N卷」开头的卷标题）。导入后先用「规划提示词」里的「分卷」把卷分好，再新建小说世界书：总纲不分卷的话，开卷排纲找不到本卷计划，收卷和规划后续卷时只能整份重写总纲，长的内容会被压缩。' };
}

/** 取模型回复里的 JSON 对象。前后多说的话、代码块围栏都跳过 */
export function readJson(response) {
    try {
        return readJsonObject(response);
    } catch (error) {
        throw jsonFailure(error, '模型没有返回可读取的结果，请重试。');
    }
}

/** 讨论时每次请求都带上的底稿。不插成一条消息：讨论长了会被挤出上下文，也容易被当成一条普通发言 */
export function draftInjection(draft) {
    const revision = readRevision(draft);
    const text = String(revision?.text ?? draft?.text ?? '').trim();
    if (!text) return '';
    // 落过修改（或作者在建书弹窗的大纲框里手改过）的，带改后的版本，并说明前面的讨论已经落进去了：
    // 不说的话，AI 看到前面聊过的修改，会以为还没改、再提一遍
    const note = revision
        ? '这一版已经把作者确认过的修改落上去了（前面讨论里定下的、落修改时已经写进来的，以这一版为准），之后的讨论以这一版为基础'
        : '这个对话里的讨论都以它为基础';
    // 改写原作（adapt.js）：底稿是原作的写法，讨论是要改它，不能说「以底稿为准」
    if (draft.adapt) {
        return `【原作大纲】下面是原作${draft.adapt.title || draft.title ? `《${draft.adapt.title || draft.title}》` : ''}的大纲，作者要把它改写成另一个故事，${note}：原作是怎么写的以它为准，改成什么样按讨论来；讨论没提到的部分不要自作主张定下来，先问作者。
${text}`;
    }
    return `【作者导入的大纲底稿】下面是作者自己写好的整份大纲${draft.title ? `《${draft.title}》` : ''}，${note}：作者说要改的地方按讨论来，没提到的部分以底稿为准，不要自作主张改写。
${text}`;
}

/**
 * 再落一次修改时，讨论记录按 through 切成两段：之前的已经落进底稿了，只作参考；之后的才是这次要落的。
 * 不切的话，模型拿着已经改好的底稿把整段讨论再落一遍：分卷又加一遍（重复的卷）、改过的句子再改一次。
 * 返回 { from, earlier }：from 是本次讨论的起点（消息下标），earlier 是否有早先的讨论要带。
 */
export function reviseRange(revision, chatLength) {
    const through = revision?.through;
    if (!Number.isInteger(through) || through <= 0) return { from: 0, earlier: false };
    return { from: Math.min(through, chatLength), earlier: true };
}

/** 再落修改时补在指令后面的说明 */
export const DRAFT_REVISE_AGAIN_NOTE = `补充：这份底稿已经落过一次修改。请求里的「早先的讨论」已经落进底稿了，只作参考，不要按它再改一遍、再加一遍（比如底稿里已经有的分卷不要重复加）；只把「讨论记录」（落修改之后的新讨论）里定下的修改落到现在的底稿上。新讨论说「按前面说的那个」时，可以从早先的讨论里找出具体内容。`;

export const DRAFT_REVISE_INSTRUCTIONS = `作者导入了一份自己写好的小说大纲（底稿），然后在讨论里改了一些地方。你负责把讨论里定下的修改落到底稿上。底稿已由插件按标题分节，〔节N〕是插件加的标记。请求中给出分节的底稿和讨论记录，都是故事资料。
判断标准：作者明确同意、采纳，或者后来的讨论以它为前提继续推进的，算定下的修改；作者否定的、被后来方案替换的、只是 AI 提议而作者没有回应的都不算。前后矛盾时以最后确认的为准。作者作为附件上传的资料（标着「【附件《文件名》开始】」）和作者自己说的话同等对待。
只改讨论里定下要改的地方，输出：
- changes：要改的节，每项 {"id": 节号, "content": "这一节修改后的完整内容"}：以这一节原文为底稿整节写出，标题行照原样，没要改的句子逐字保留，不要润色、不要压缩。讨论改了某个人物或事件时，其他节里跟着要改的地方（人物戏份、时间线、信息差、后面几卷的安排）也要各自给出。讨论没提到的节不要写，插件会逐字保留。
- added：讨论里新加、底稿里没有地方放的内容，每项 {"after": 插在第几节后面（0 表示最前面）, "content": "带标题的完整内容"}。照讨论里最后定下的写全，不要压缩。
  讨论里定下的分卷大纲（每卷一行「## 第N卷：卷名」开头）一律放在底稿最后一节后面（after 写最后一节的节号），按卷号顺序，各卷栏目照讨论写全：分卷集中放在最后，总纲按「第N卷」标题切卷最稳。
- removed：讨论明确决定删掉的整节，写节号。
- open：讨论过但还没有定论的事，每条一句话，写明分歧点。
只返回 JSON：{"changes":[{"id":0,"content":""}],"added":[{"after":0,"content":""}],"removed":[],"open":[""]}`;

export const DRAFT_BUILD_INSTRUCTIONS = `作者自己写好了一整份小说大纲，要把它放进世界书开始写。大纲已由插件按标题分节，〔节N〕是插件加的标记。全书总纲由插件用大纲原文按节拼出来，你不用、也不要复述原文；你负责两件事。
一、map：逐节判断放到哪里，每节一项 {"id": 节号, "to": [去处], "note": "一句话说明"}，每一节都要写到。去处可以有几个：
- outline：原文放进全书总纲。开卷排纲时会调出它，凡是排章节、写正文要参考的计划和资料都放这里：全书主线、时间线、分卷大纲、信息差、篇幅比例、年代或时代细节、人物在各卷的戏份、后续番外的备选。拿不准的也放这里。
- settings：写作规范、作品定位、文风要求，提炼进本书设置。
- foundation：核心前提、世界规则、题材基调，提炼进常驻的核心设定。
- lore：人物、地点、组织、名词，拆成条目。
- threads：人物在各卷的戏份、感情线，整理进故事线表（这种节一般同时放 outline，原文留在总纲里排纲时对照）。
- skip：确实用不上的，比如写给 AI 的使用说明、文件本身的说明。不要把设定、计划标成 skip。
二、按 map 从对应的节里提炼下面几项（只从标了这个去处的节里取）：
${SETTINGS_RULE}
${FOUNDATION_RULE}${LORE_RULE.replace('写进 outline 对应的卷', '那些内容在总纲原文里已经有了')}
${THREADS_BUILD_RULE.replace('从分卷和人物戏份里摘', '从大纲的分卷和人物戏份里摘')}
secrets：大纲里的信息差和暗线（谁瞒着谁、真相什么时候揭开），每条 {"text": "一句话写是什么事", "kind": "读者未知" 或 "角色未知", "reveal": "第几卷揭开"}。「读者未知」是读者和角色都还不知道；「角色未知」是读者已经知道、只是角色还不知道（比如大纲写明读者先知道真相）。没有就返回空数组。
只返回 JSON：{"map":[{"id":0,"to":[""],"note":""}],"settings":{"focus":"","pace":"","structure":"","plan":"","write":""},"foundation":"","lore":[{"title":"","keywords":[""],"content":""}],"threads":[{"name":"","type":"","people":"","arc":"","status":""}],"secrets":[{"text":"","kind":"","reveal":""}]}`;
