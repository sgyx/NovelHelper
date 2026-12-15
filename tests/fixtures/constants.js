// 和 constants.js 里的值一致。测试只直接导入被测的纯逻辑模块，常量在这里写死：
// 改了常量（比如总纲固定开头）会改变已写进用户世界书的内容，测试跟着报错正是想要的。
export const OUTLINE_KEY = '【全书总纲】';
export const STATE_TITLE = '当前剧情状态';
export const OUTLINE_TITLE = '全书总纲';
export const OUTLINE_PREFIX = '【未来剧情规划】以下为作者确认的大纲，涉及的后续剧情按计划处理。\n';
export const RECAP_TITLE = '前情提要';
// 1.20.0 改走向的原作后文参考：关键词已经写进用户的世界书，排纲指令靠它调出条目
export const FORK_REF_KEY = '【原作后文参考】';
export const FORK_REF_TITLE = '原作后文参考';
