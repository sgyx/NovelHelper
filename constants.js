// 几个跨文件共用的名字。单独放一个文件、不引用酒馆模块，纯逻辑文件才能脱离酒馆测试。
export const OUTLINE_KEY = '【全书总纲】';
export const STATE_TITLE = '当前剧情状态';
export const OUTLINE_TITLE = '全书总纲';
// 总纲条目正文的固定开头：提醒模型这是计划不是事实。收卷修订总纲时先去掉、改完再加回。
export const OUTLINE_PREFIX = '【未来剧情规划】以下为作者确认的大纲，涉及的后续剧情按计划处理。\n';
export const RECAP_TITLE = '前情提要';
export const REVIEW_TITLE_RE = /^第.+卷回顾$/;
export const STYLE_TITLE = '原作文风样本';
