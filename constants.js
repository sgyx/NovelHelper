// 几个跨文件共用的名字。单独放一个文件、不引用酒馆模块，纯逻辑文件才能脱离酒馆测试。
export const OUTLINE_KEY = '【全书总纲】';
export const STATE_TITLE = '当前剧情状态';
export const OUTLINE_TITLE = '全书总纲';
// 总纲条目正文的固定开头：提醒模型这是计划不是事实。收卷修订总纲时先去掉、改完再加回。
export const OUTLINE_PREFIX = '【未来剧情规划】以下为作者确认的大纲，涉及的后续剧情按计划处理。\n';
export const RECAP_TITLE = '前情提要';
export const REVIEW_TITLE_RE = /^第.+卷回顾$/;
export const STYLE_TITLE = '原作文风样本';
// 改走向的书：原作在分岔点之后是怎么写的，排纲时当参考。和全书总纲同一种发法（关键词触发、scanDepth 1）：
// 只有排纲 / 重排指令里带着这个标记时酒馆才调出，写正文时不发 —— 写作模型看到原作后文会提前写。
// 不学本书设置那样由插件拼进指令正文：拼进去就留在聊天记录里，之后每章写正文都会跟着发出去。
export const FORK_REF_KEY = '【原作后文参考】';
export const FORK_REF_TITLE = '原作后文参考';

// 插件自己管的几条关键条目：剧情状态、总纲、前情提要、核心设定、轻量模式的人设、改走向的原作后文参考。
// 建的时候都设成「不受世界书预算限制」（酒馆的 ignoreBudget）：触发的条目一多超出预算，酒馆会按顺序挤掉一部分而且不提示，
// 挤掉的要是剧情状态，模型就不知道写到哪了。用别人的大世界书开书时尤其容易超（见 wb-check.js）。
export const BUDGET_EXEMPT_TITLES = ['当前剧情状态', '全书总纲', '前情提要', '核心设定', '人设', FORK_REF_TITLE];

/** 是不是改走向的原作后文参考条目（按名字或关键词认，作者在世界书里改了名字也认得出） */
export function isForkRefEntry(entry) {
    return String(entry?.comment ?? '').trim() === FORK_REF_TITLE || (Array.isArray(entry?.key) && entry.key.includes(FORK_REF_KEY));
}
