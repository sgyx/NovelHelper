# 待确认事项

> 更新：2026-12-13 · 来源：建知识库时逐模块读代码发现的疑点（原「疑似 bug」6 条和「回退到第 1 章」已在 1.12.5 修掉）

读代码定不下来的事、疑似 bug、代码和文档（手册 / 注释 / 界面文字）对不上的地方，都记在这里。
确认后：是 bug 就修并写进 CHANGELOG；是有意的就把原因补进对应文档或代码注释；然后从这里删掉。
**这里的内容都不是事实，不要当依据。**

## 代码与文档 / 注释 / 界面文字不一致

1. 定稿隐藏旧版本：手册说「本卷大纲没保存时不隐藏」，但 `finalize.js` 的 `draftRangeFor`（同一章旧版本的隐藏）不管大纲存没存都会做。
2. 正文清理：`textfilter.js` 的清理流程第 4 步跑了「仅显示」类正则，但设置弹窗里的说明写着「不用『仅显示』脚本」。
3. 回退弹窗说「后悔了可以整本还原」，但插件里没有「从快照整本还原」的入口（只能靠酒馆里手动切到快照书）。
4. 加料出错：手册说「别的错误跳过这一处接着跑」，代码是连续两处失败就停。
5. 手册「规划提示词」一节说「导入大纲」是三步，代码里是五步（多了分卷、加料）。
6. `plan-prompts.js` 里 `skeleton` 的 `desc` 还写着「目标/压力/升级/反转/高潮/钩子」，和现在的 `VOLUME_FIELDS` 对不上（用户可见文案）。
7. `continuation.js` 注释说原作正文「在选文件的那一刻就存好」，实际是点「开始补档」时才写进 IndexedDB。
8. `panel.js` 注释说它「能脱离酒馆单独打开预览页」，但仓库里没有预览页文件。
9. 整本备份不包含 IndexedDB 里的续写补档、原作加料进度，手册只写了「全局设置不在备份里」，没提这一项。

## 是否有意（需要作者说明）

10. `volume-close.js` 的 `applyClose` 新建「前情提要」「核心设定」时没设 `ignoreBudget`，和 `constants.js` 注释「建的时候都设成不受预算限制」不一致。老书目前只能靠体检的 `protectKeyEntries` 补。
11. `createNovelBook` 建的人物条目不设 `preventRecursion`，定稿时新建的会设。
12. `discussion.js` 的 `futurePlan` 去前缀用 `.replace(OUTLINE_PREFIX, '')`，而 `stripOutlinePrefix` 只认开头，两处口径不同。
13. 轻量审稿换成了 `LIGHT_REVIEW_INSTRUCTIONS`，但 `runTask` 的 `format` 仍是剧情模式那句（「必查项在前」）。
14. `parseOutline` 认【暂留】但不保存，保存大纲后这一栏就丢了（注释说只是防止它被拼进第 1 章）。
15. 定稿弹窗 `applyTail` 失败时没有显示模型原始输出。
16. 保留结局的合并里：副本有、主书也有、但起点快照没有的条目，不会出现在合并列表里。
17. 收卷弹窗的卷号可以改，写回时没有任何校验。
18. `mergeImport` 的标黄提醒不考虑删卷（讨论模式删卷会标黄，导入模式不会）。
19. 升级成剧情模式只改当前对话的 `volume.light`，之前各段对话仍是轻量。
20. `markWants` 用双向包含匹配，模型写一行很短的字会勾掉所有包含它的「想看」；`discussionContext` 超上限时是 `break` 不是 `continue`。
21. `findChapters` 先删掉「万」再交给 `parseNumber`，汉字写的万位章号会解析错。
22. `prompt-dialog.js` 的 `defaultText` 没有 `spice` / `spiceWhole`；`newbook.js` 的 `wbSecrets`、`wb-check-dialog.js` 的 `wbStyle` 不在 `PROMPT_GROUPS` 里，这几步没法加附加要求。
23. `caps` 里的 `ok` 计数没有显式保存，只在下次设置保存时顺带落盘。
24. 加料弹窗的 `showInfo` 用「标题是否以『第 』（带空格）开头」判断认没认出章节，全书都是「第 1 章」写法时会误报。
25. `mount()` 只在 DOMContentLoaded 时执行一次，没有重试。

## 没核实的酒馆行为

26. `scanDepth: 1` 是不是「只扫最新一条消息」：按字段含义和代码注释写的，没对照酒馆源码。
27. `setExtensionPrompt` 各注入键的位置和深度参数在酒馆里的具体含义。
28. TauriTavern（2.5.1）：1.13.3 的对话元数据补读按源码核对过、有单测；2026-12-14 在本地 1.19.0 酒馆里改写 fetch 剥掉列表元数据模拟过（整本备份、总览读各卷、两个角色 63 个对话的元数据与原版逐项一致），但没在真的 TauriTavern 里做过「整本备份 → 恢复」；`copyInUse` 只核对了输入一致，没造残留副本实跑。
29. TauriTavern 手机端：生成请求由原生层托管，但自动写本卷两次请求之间的等待在 WebView 里；`keepalive.js` 的无声音频是按 Chrome 调的，在安卓 WebView / iOS WKWebView 里能不能防冻结没验证。
