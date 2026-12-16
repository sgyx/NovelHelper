// 「新建小说世界书」弹窗的中间结果，存在讨论对话里（volume.newBook），关了弹窗再打开不用重新请求模型。
//
// 存什么：书名、整理好的定案资料和没定论的事项（导入底稿的对话不存这两项，大纲存在 draft.revised，见 draft.js），
// 以及第二步生成的条目（build：按哪份资料生成的 source、条目 specs 含作者改过的内容、导入底稿时的逐节去处 map）。
//
// 什么时候作废、什么时候删：
// - 条目只对生成它的那份资料有效：资料改了（手改、重新整理、第一步又落了一次修改）就不再恢复，存的时候顺手丢掉；
// - 「创建并绑定」成功后整个删掉：内容都进了世界书，对话绑定后这个弹窗也打不开了，留着只是让对话文件变大；
// - 重新导入或移除底稿时一起清掉，不会把旧底稿生成的条目套到新底稿上。
//
// 纯逻辑，方便单独测试。

export function readNewBook(saved) {
    const value = saved && typeof saved === 'object' ? saved : {};
    const build = value.build && typeof value.build === 'object' && typeof value.build.source === 'string'
        && Array.isArray(value.build.specs) && value.build.specs.length ? value.build : null;
    // 用现成世界书开书时的秘密拆分结果（见 wb-check.js 的 parseSecretSplit），和条目一样只对生成它的那份资料有效
    const split = value.split && typeof value.split === 'object' && typeof value.split.source === 'string' && Array.isArray(value.split.items)
        ? {
            source: value.split.source,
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
            source: build.source,
            specs: build.specs.filter(spec => spec && typeof spec === 'object' && typeof spec.title === 'string')
                .map(spec => ({ ...spec, keys: Array.isArray(spec.keys) ? spec.keys : [], content: String(spec.content ?? '') })),
            map: Array.isArray(build.map) ? build.map.filter(item => Array.isArray(item) && item.length === 2) : null,
            // 改写原作：讨论里定的「原作保留到哪一章」（adapt.js 的 parseAdaptKeep），null = 从头改写
            keep: build.keep && typeof build.keep === 'object' && Number.isInteger(build.keep.chapter) ? build.keep : null,
            at: Number(build.at) || 0,
        } : null,
    };
}

/** 生成条目时用的资料和现在框里的一样，才恢复上次的条目 */
export function buildFor(state, source) {
    const build = state?.build;
    if (!build || !build.specs.length) return null;
    return build.source.trim() === String(source ?? '').trim() ? build : null;
}

/** 重开弹窗时第一步那一行的说明（普通开书的整理定案） */
export function digestStatus(state, count) {
    if (!state?.material.trim() || !state.count) return '';
    const newer = count - state.count;
    return `已用上次整理的定案资料${state.open ? '，没有定论的事项列在上面' : ''}`
        + `${newer > 0 ? `；之后讨论里又多了 ${newer} 条消息，有新定下的内容就再整理一次（会覆盖下面的资料）` : ''}。`;
}
