// 导入后续卷大纲：书写到一半，作者在别处（别的模型）写好了后面几卷的大纲，原文接进全书总纲。
// 和「整理进总纲」的区别：那边总纲里的卷是模型按讨论重新写的，几千字一卷的大纲会被压成几百字；
// 这里插件按「第N卷」标题切卷、逐字写进去，模型只做配套的事（查冲突、补新人物条目、更新故事线，见 planning.js 的 planImportInstructions）。
// 纯逻辑，不碰酒馆接口。弹窗在 plan-dialog.js（「整理进总纲」的导入模式）。
import { mergePlanOutline, splitOutline } from './outline-patch.js';

/** 「1、2、3、5」→「1～3、5」：卷号多时提示不至于一长串 */
export function rangeText(numbers) {
    const sorted = [...new Set(numbers)].sort((a, b) => a - b);
    const parts = [];
    for (let at = 0; at < sorted.length;) {
        let end = at;
        while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++;
        parts.push(end > at ? `${sorted[at]}～${sorted[end]}` : String(sorted[at]));
        at = end + 1;
    }
    return parts.join('、');
}

/**
 * 看导入稿能导进哪几卷。written 是已写完的卷号，oldOutline 是现有总纲（去掉前缀的正文）。
 * 返回 { volumes: [{ volume, content }] 要写进去的卷, head 第一卷之前的文字, skipped 已写完不导入的卷,
 *        replaced 总纲里已有、会被替换的卷, added 新加的卷, gap 已写完到导入的第一卷之间缺的卷,
 *        beyond 总纲里排在导入稿最后一卷之后的旧卷, note, tone }。
 * volumes 为空时不能导入，note 写明原因。
 */
export function analyzeImport(text, oldOutline, written) {
    const empty = { volumes: [], head: '', skipped: [], replaced: [], added: [], gap: [], beyond: [] };
    if (!String(text ?? '').trim()) return { ...empty, note: '', tone: '' };
    const split = splitOutline(text);
    if (!split) {
        return { ...empty, tone: 'warn', note: '没认出卷标题：每卷要单独一行、以「第N卷」开头（比如「## 第4卷：风起」）。卷标题写成「卷四」「第四部」的，先改成「第N卷」。' };
    }
    const head = split.head.join('\n').trim();
    const skipped = split.sections.filter(section => section.number <= written).map(section => section.number);
    const volumes = split.sections
        .filter(section => section.number > written)
        .map(section => ({ volume: section.number, content: section.lines.join('\n').trim() }))
        .filter(item => item.content);
    const existing = new Set((splitOutline(oldOutline)?.sections ?? []).map(section => section.number));
    // 导入稿往往是重排过的完整分卷（几卷合并、总卷数变少）：合并只替换同卷号，排在它最后一卷之后的旧卷会原样留着，
    // 写完新的末卷就会接着按旧计划排纲。插件分不清「只重写了前几卷」和「整套换掉」，所以只提醒，删不删由作者勾
    const last = volumes.at(-1)?.volume ?? Infinity;
    const beyond = [...existing].filter(number => number > last && number > written).sort((a, b) => a - b);
    const replaced = volumes.filter(item => existing.has(item.volume)).map(item => item.volume);
    const added = volumes.filter(item => !existing.has(item.volume)).map(item => item.volume);
    const first = volumes[0]?.volume;
    const gap = [];
    if (first) for (let number = written + 1; number < first; number++) if (!existing.has(number)) gap.push(number);
    const notes = [];
    let tone = '';
    if (!volumes.length) {
        notes.push(`导入稿里只有第 ${rangeText(skipped)} 卷，都已经写完了，没有能导入的卷。要导入的是第 ${written + 1} 卷往后的大纲。`);
        tone = 'warn';
    } else {
        notes.push(`认出第 ${rangeText(volumes.map(item => item.volume))} 卷，按原文写进总纲。`);
        if (replaced.length) notes.push(`总纲里原有的第 ${rangeText(replaced)} 卷会被导入稿替换。`);
        if (skipped.length) notes.push(`第 ${rangeText(skipped)} 卷已经写完，导入稿里的这几卷不导入（已写的卷以写出来的为准）。`);
        if (gap.length) {
            notes.push(`已经写到第 ${written} 卷，导入稿从第 ${first} 卷开始，中间的第 ${rangeText(gap)} 卷总纲里也没有：开下一卷时找不到这几卷的计划。卷号不对的话先在导入稿里改。`);
            tone = 'warn';
        }
        if (beyond.length) {
            notes.push(`总纲里还有第 ${rangeText(beyond)} 卷，导入稿只写到第 ${last} 卷：导入稿是完整的新分卷（比如合并了几卷、总卷数变少）的话，勾上下面的「删掉」，不然这几卷会留着原来的计划。`);
            tone = 'warn';
        }
        if (head) notes.push(`第一卷标题之前还有约 ${[...head.replace(/\s/g, '')].length} 字（说明、设定之类），不写进总纲；需要的话写回前在总纲框里自己加。`);
    }
    return { volumes, head, skipped, replaced, added, gap, beyond, note: notes.join(''), tone };
}

/**
 * 把导入的卷原文合并进总纲：已写完的卷不动，同卷号整段替换，新卷按卷号插入（合并规则同「整理进总纲」，见 mergePlanOutline）。
 * 现有总纲切不开（没有卷标题）或还没有总纲时，导入的卷接在后面，交给作者在框里整理。
 * remove：要一起删掉的卷号（导入稿最后一卷之后的旧卷，作者勾了才传）。
 * 返回 { text, notes, warn }。
 */
export function mergeImport(oldOutline, volumes, written, { remove = [] } = {}) {
    const old = String(oldOutline ?? '').trim();
    const merged = old ? mergePlanOutline(old, { head: '', volumes, remove }, written) : null;
    if (!merged) {
        const text = [old, ...volumes.map(item => item.content)].filter(Boolean).join('\n\n');
        return {
            text,
            notes: [old ? '原总纲没有「第N卷」标题，导入的卷接在了后面，请在框里整理后再写回' : '还没有总纲，导入的卷就是新总纲'],
            warn: Boolean(old),
        };
    }
    const notes = [];
    if (merged.added.length) notes.push(`新增第 ${rangeText(merged.added)} 卷`);
    if (merged.changed.length) notes.push(`替换第 ${rangeText(merged.changed)} 卷`);
    if (merged.removed.length) notes.push(`删掉第 ${rangeText(merged.removed)} 卷`);
    if (merged.rescuedBlocks.length) notes.push(`原来末卷后面的【${merged.rescuedBlocks.join('】【')}】是全书性的段落，挪到了新的末卷后面`);
    notes.push('导入的卷是原文，其余各卷逐字保留');
    if (merged.shrunk.length) notes.push(`导入稿的第 ${rangeText(merged.shrunk)} 卷比总纲里原来的短了四成以上，原来的细节可能没了，请对照核对`);
    if (merged.keptBlocks.length) notes.push(`原来末卷后面的【${merged.keptBlocks.join('】【')}】导入稿里没有，已原样保留，不需要的话在框里删掉`);
    return { text: merged.text, notes, warn: merged.shrunk.length > 0 };
}
