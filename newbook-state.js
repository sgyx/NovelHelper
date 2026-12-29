// 「新建小说世界书」弹窗的中间结果，存在讨论对话里（volume.newBook），关了弹窗再打开不用重新请求模型。
//
// 存什么：书名、整理好的定案资料和没定论的事项（导入底稿的对话不存这两项，大纲存在 draft.revised，见 draft.js），
// 以及第二步生成的条目（build：按哪份资料生成的 source、条目 specs 含作者改过的内容、导入底稿时的逐节去处 map）。
//
// copied：点「复制提示词」时那份资料的指纹。拿去别的对话生成要先关掉弹窗，回来贴回复时靠它认出资料中途改过。
//
// 什么时候作废、什么时候删：
// - 条目只对生成它的那份资料有效：资料改了（手改、重新整理、第一步又落了一次修改）就不再恢复，存的时候顺手丢掉；
// - 「创建并绑定」成功后整个删掉：内容都进了世界书，对话绑定后这个弹窗也打不开了，留着只是让对话文件变大；
// - 重新导入或移除底稿时一起清掉，不会把旧底稿生成的条目套到新底稿上。
//
// 「按哪份资料生成的」只存指纹（sourceHash），不存资料原文：原文已经在 material 或 draft.revised 里存着一份，
// 再存一份只是让讨论对话每次保存都多传一遍整份大纲（1.27.2 起）。老数据里存的是原文（source），照样认，下次保存时换成指纹。
// 比对口径不变：都先 trim 再比，原来是比 trim 后的原文，现在比 trim 后原文的指纹。
//
// 纯逻辑，方便单独测试。

/**
 * 资料的指纹：trim 后的文字算两路 32 位哈希再加长度。只用来判断「资料改没改过」，
 * 不用 crypto.subtle（云酒馆走 http 时取不到），两路加长度撞上的概率可以忽略。
 */
export function sourceKey(text) {
    const value = String(text ?? '').trim();
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16).padStart(8, '0')}-${value.length}`;
}

/** 存着的指纹；老数据存的是原文，按同样的口径现算 */
function storedKey(value) {
    if (typeof value?.sourceHash === 'string') return value.sourceHash;
    return typeof value?.source === 'string' ? sourceKey(value.source) : null;
}

export function readNewBook(saved) {
    const value = saved && typeof saved === 'object' ? saved : {};
    const build = value.build && typeof value.build === 'object' && storedKey(value.build) !== null
        && Array.isArray(value.build.specs) && value.build.specs.length ? value.build : null;
    // 用现成世界书开书时的秘密拆分结果（见 wb-check.js 的 parseSecretSplit），和条目一样只对生成它的那份资料有效
    const split = value.split && typeof value.split === 'object' && storedKey(value.split) !== null && Array.isArray(value.split.items)
        ? {
            sourceHash: storedKey(value.split),
            items: value.split.items.filter(item => item && Number.isInteger(item.uid) && typeof item.surface === 'string' && Array.isArray(item.secrets)),
            // 拆过的条目编号和还没拆的条数（带秘密的多于一批时分几次拆）。老数据没有 tried：按拆出来的算
            tried: Array.isArray(value.split.tried) ? value.split.tried.filter(Number.isInteger) : value.split.items.map(item => item?.uid).filter(Number.isInteger),
            remaining: Number.isInteger(value.split.remaining) ? value.split.remaining : 0,
        }
        : null;
    return {
        split,
        name: typeof value.name === 'string' ? value.name : '',
        material: typeof value.material === 'string' ? value.material : '',
        open: typeof value.open === 'string' ? value.open : '',
        count: Number.isFinite(Number(value.count)) ? Number(value.count) : 0,
        build: build ? {
            sourceHash: storedKey(build),
            specs: build.specs.filter(spec => spec && typeof spec === 'object' && typeof spec.title === 'string')
                .map(spec => ({ ...spec, keys: Array.isArray(spec.keys) ? spec.keys : [], content: String(spec.content ?? '') })),
            map: Array.isArray(build.map) ? build.map.filter(item => Array.isArray(item) && item.length === 2) : null,
            // 改写原作：讨论里定的「原作保留到哪一章」（adapt.js 的 parseAdaptKeep），null = 从头改写
            keep: build.keep && typeof build.keep === 'object' && Number.isInteger(build.keep.chapter) ? build.keep : null,
            at: Number(build.at) || 0,
        } : null,
        copied: typeof value.copied === 'string' ? value.copied : '',
    };
}

/** 生成条目时用的资料和现在框里的一样，才恢复上次的条目 */
export function buildFor(state, source) {
    const build = state?.build;
    if (!build || !build.specs.length) return null;
    return build.sourceHash === sourceKey(source) ? build : null;
}

/**
 * 贴回来的回复，是不是按框里现在这份资料生成的。返回 { error, note }：
 * 导入的底稿对不上就拦（error）：回复里只有节号，底稿改过分节就错位，内容会归到别的节去，还看不出来；
 * 普通定案对不上只提醒（note）：条目正文都在回复里，用不用作者自己定。没点过「复制提示词」（copied 为空）的无从判断，不提。
 */
export function pastedMismatch(copied, source, { draft = false } = {}) {
    if (!copied || copied === sourceKey(source)) return { error: '', note: '' };
    return draft
        ? { error: '复制提示词之后，大纲框里的内容改过，这份回复里的节号对不上了。请重新复制提示词生成一次，或者把大纲改回去。', note: '' }
        : { error: '', note: '复制提示词之后定案资料改过，这些条目是按改之前的资料生成的，请核对。' };
}

/**
 * 要存进 draft.revised 的那份：「改之前」和底稿原文（draft.text）一样时不存，
 * draft.js 的 readRevision 读不到 before 时就拿 draft.text，读出来一样。建书后 draft.text 要留着，所以只能省 before 这一份
 */
export function packRevision(revised, draftText) {
    if (revised?.before !== draftText) return revised;
    const { before: _before, ...rest } = revised;
    return rest;
}

/**
 * 讨论记录有几条，和 discussion.js 的 discussionTranscript(...).count 一样（跳过规则逐条照抄），
 * 只是不拼文字：整理完只要条数时，不用把整段讨论再拼一遍。tests/newbook-state.test.js 拿 discussionTranscript 对照
 */
export function discussionCount(chat, textOf = message => message.mes, { from = 0, to = chat.length, files = null } = {}) {
    let count = 0;
    chat.forEach((message, index) => {
        if (index < from || index >= to) return;
        if (message.is_system || (index === 0 && !message.is_user)) return;
        if ((files?.get(message) ?? []).some(file => String(file.text ?? '').trim()) || String(textOf(message) ?? '').trim()) count++;
    });
    return count;
}

/** 重开弹窗时第一步那一行的说明（普通开书的整理定案） */
export function digestStatus(state, count) {
    if (!state?.material.trim() || !state.count) return '';
    const newer = count - state.count;
    return `已用上次整理的定案资料${state.open ? '，没有定论的事项列在上面' : ''}`
        + `${newer > 0 ? `；之后讨论里又多了 ${newer} 条消息，有新定下的内容就再整理一次（会覆盖下面的资料）` : ''}。`;
}
