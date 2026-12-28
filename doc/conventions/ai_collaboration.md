# AI 协作约定

> 类别：conventions · 更新：2026-12-28 · 状态：现行约定

给在这个仓库里干活的 AI 看的：先读什么、改了什么要同步什么、拿不准时怎么办。

## 先读什么

1. `doc/index.json` → 选 1～3 个相关分类。
2. 对应分类的 `doc/<分类>/_index.json` → 按 summary 和 sections 选具体文档。
3. 读具体 .md → 必要时再回查代码。

业务问题先读文档，不要一上来全仓 grep。文档和代码对不上时，以代码为准，并顺手把文档改对。

## 任务 → 先读哪篇

| 我要做的事 | 先读 |
|-----------|------|
| 第一次接触这个仓库 | `doc/architecture/modules.md`、本篇、`doc/conventions/pitfalls.md` |
| 调用酒馆接口、世界书读写、事件、注入 | `doc/architecture/st_integration.md` |
| 加一个会调模型的步骤、改模型选择、改提示词附加要求 | `doc/architecture/models_and_requests.md` |
| 改面板按钮、「下一步」、弹窗、上手指南 | `doc/architecture/panel_ui.md` |
| 改快照、撤销记录、整本备份 | `doc/architecture/storage_backup.md` |
| 动任何世界书条目的名字、格式、识别方式 | `doc/book/worldbook_entries.md`（必读） |
| 改开新书、导入已有大纲、只借设定 | `doc/book/newbook.md` |
| 改本书设置、故事线 | `doc/book/book_rules_and_threads.md` |
| 改剧情状态的格式或压缩 | `doc/book/world_state.md` |
| 改总纲按卷切分、合并 | `doc/planning/outline_patch.md`（必读） |
| 改规划后续卷、整理进总纲、导入后续卷、规划提示词 | `doc/planning/` 下对应篇 |
| 改开卷排纲、章节卡格式、注入 | `doc/volume/volume_outline.md` |
| 改写本章、章号识别、字数控制 | `doc/volume/writing_chapter.md` |
| 改「正文结尾附带剧情状态」 | `doc/volume/state_in_reply.md` |
| 改独立审稿 | `doc/volume/review.md` |
| 改定稿归档 | `doc/volume/finalize.md` |
| 改收卷、开下一卷 | `doc/lifecycle/closing.md` |
| 改自动写本卷 | `doc/lifecycle/autopilot.md` |
| 改回退、重写本卷 | `doc/lifecycle/rollback_rewrite.md` |
| 改总览、导出 txt | `doc/lifecycle/overview_export.md` |
| 改续写已有小说、分段 | `doc/continuation/continuation.md`、`doc/continuation/chunking.md` |
| 改改写原作（面板「改写原作」、原作大纲底稿、keep） | `doc/book/newbook.md`「改写原作的底稿」、`doc/continuation/continuation.md`「改写原作：从原作建立大纲」、`doc/continuation/adapt_redesign.md` |
| 改原作加料（1.22.0 重做：范围、补丁解析与定位、按意见重写、导出、加料进度） | `doc/continuation/spice.md`；方案与需求原话见 `doc/continuation/adapt_redesign.md`「一、加料」、`doc/continuation/adapt_review.md` |
| 改查原文 | `doc/continuation/lookup_recall.md` |
| 改轻量模式、世界书体检 | `doc/light/` 下对应篇 |
| 改排纲模板、章节卡栏目、写本章指令这类影响文风和章节结构的提示词；作者反馈正文不顺、AI 味重 | `doc/craft/reading_synthesis.md`；针对《铁与玫瑰》的诊断看 `doc/craft/case_tieyumeigui.md` |
| 发版、跑检查、在真酒馆里验证 | `doc/conventions/release_and_testing.md` |

## 变更 → 必须同步

| 改了什么 | 还要改 |
|---------|--------|
| 加功能、改流程、改按钮或弹窗名字 | `dialogs.js` 的 `showGuideDialog`（上手指南）、`docs/使用手册.md` 对应章节、`CHANGELOG.md`、`manifest.json` 版本号；按钮还要改 `panel.js` 的 `GROUPS` 和 `index.js` 的 `handlers`，选择窗里的选项改 `entry-choices.js` 和 `CHOICE_ACTIONS`，并全仓搜一遍旧名字 |
| 加一个会调模型的任务 | `settings.js` 的 `TASKS`、`route-picker.js` 的 `SHORT_LABELS`、弹窗里放 `buildRoutePicker`、接 `createKeeper`（关掉弹窗不丢结果，见 `doc/architecture/panel_ui.md`「弹窗约定」）、`prompt-extras.js` 的 `PROMPT_GROUPS`、`prompt-dialog.js` 的 `defaultText`、手册「模型怎么选」 |
| 用到新的酒馆接口 | `st-api.js` 的导出和兜底、`compatibilityProblems()`、`tests/st-api.test.js` |
| 新增一种插件自己的世界书条目 | `constants.js` 常量；四份排除名单（`lore.js` 的 `isLoreEntry`、`planning.js` 的 `isRetired`、`overview-data.js`、`wb-check.js` 的 `PLUGIN_TITLES`）；需要不受预算限制的加进 `BUDGET_EXEMPT_TITLES` |
| 改条目格式里的标记（【完】【剧情状态】【近况】等） | grep 全仓：提示词、解析函数、单测往往各有一份；见 `doc/book/worldbook_entries.md` |
| 改正文类指令的收尾句 | `archive-tail.js` 的 `OUTPUT_ONLY_RE`、`isChapterInstruction`，以及 `revisionPrompt`、扩写和压缩指令，见 `doc/volume/state_in_reply.md` |
| 改章节卡字段 | `volume.js` 的 `parseOutline` 和 `outlineText` 必须能互相往返；`index.js` 排纲模板、`light.js` 排一批的产出 |
| 改本卷数据字段 | `volume.js` 的 `emptyVolume` 和 `readVolume` 两处 |
| 改撤销记录结构 | `finalize.js`（写）、`history.js`（读）、`rollback.js` |
| 改快照命名 | `history.js` 的 `isSnapshotName` 等几处识别函数、`rewrite.js` 的 `workBookName` |
| 改备份格式 | `backup-data.js`、`backup.js`、`tests/backup-data.test.js`、手册「备份与恢复」；改了已有字段的含义要把 `BACKUP_VERSION` 加 1 |
| 改总纲卷标题规则 | `outline-patch.js`、`draft.js` 的 `draftVolumeCheck` 提示、`discussion.js` 的 `futurePlan`、`planning.js` 的粗纲判断、手册相关几节 |
| 改手册里写死的数字对应的常量 | 手册里的数字（审稿 10 万字、续写每段 6 万字、轻量一批 4 章等）一起改；各分类文档写明了常量当前值 |
| 改了任何一块的行为 | 对应的 doc/ 文档；跑 `node tools/check-docs.mjs` |

## 拿不准时

- 读代码定不下来的事，不要写成事实，记进 `doc/QA_PENDING.md`，等作者确认。
- 发现疑似 bug，同样先记进 `doc/QA_PENDING.md`，说明复现条件，不要顺手改，除非当前任务就是修它。
- 文档写错比不写更糟：写之前 grep 确认函数名、常量名存在。

## 和用户协作的固定约定

- 回复用中文。
- 只在用户要求时提交；「只提交」不推送，「提交并推送」才 push。tag 只在用户要求时打，GitHub Release 由用户自己发。
- 代码注释用中文，写「为什么」不写「做了什么」。
- 新逻辑尽量写成纯函数放进纯逻辑文件并配单测，弹窗层只做交互，见 `doc/architecture/modules.md`。
- 用户在自己的云酒馆上用真实预设和模型；本地没在真实环境验证过的，交付时说明。
