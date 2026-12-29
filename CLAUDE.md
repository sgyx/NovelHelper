# CLAUDE.md

> 小说写作助手（NovelHelper）—— SillyTavern（酒馆）前端扩展：在酒馆里一卷一卷地写长篇小说。
> 纯 ES 模块 JS，无构建、无依赖，酒馆按 `manifest.json` 直接加载根目录的文件。

## 知识库导航（先读这里，不要盲扫仓库）

- **入口**：`doc/index.json`（开发知识库；面向用户的说明在 `docs/使用手册.md`，别搞混 doc/ 和 docs/）
- **流程**：根索引 → 分类 `_index.json` → 具体 `.md` → 必要时再回查代码
- **业务问题先读文档，不要直接 grep 全仓**
- **不确定项、疑似 bug 一律记入 `doc/QA_PENDING.md`，禁止把猜测当事实回填**

开工前至少读 `doc/conventions/ai_collaboration.md`（任务→文档映射表、变更→同步表）。

| 我要做的事 | 先读 |
|-----------|------|
| 第一次进仓库 / 加文件 / 理模块关系 | `doc/architecture/modules.md` |
| 调酒馆接口、世界书读写、注入 | `doc/architecture/st_integration.md` |
| 加会调模型的步骤、改模型选择 | `doc/architecture/models_and_requests.md` |
| 改面板按钮、「下一步」、上手指南 | `doc/architecture/panel_ui.md` |
| 动任何世界书条目的名字或格式 | `doc/book/worldbook_entries.md` |
| 改总纲按卷切分 / 合并 | `doc/planning/outline_patch.md` |
| 改排纲、写章、审稿、定稿 | `doc/volume/*.md` |
| 改收卷、自动写本卷、回退、重写 | `doc/lifecycle/*.md` |
| 改续写已有小说、改写原作、原作加料、查原文 | `doc/continuation/*.md` |
| 改轻量模式、世界书体检 | `doc/light/*.md` |
| 跑检查、发版、真酒馆验证 | `doc/conventions/release_and_testing.md` |
| 出过什么事 | `doc/conventions/pitfalls.md` |

## 常用命令

```bash
npm run check                # 语法 + 扩展内部具名导入 + manifest（改导出名、挪函数后必跑）
npm test                     # 纯逻辑单测：node --test "tests/**/*.test.js"
node tools/check-docs.mjs    # 知识库自检：索引、小节标题、文档里的代码路径
```

GitHub 上每次推送都跑 `.github/workflows/check.yml`（静态检查 + 单测 + 知识库自检）。

## 模块分组

| 分组 | 主要文件 | 能否单测 |
|------|---------|---------|
| 入口与界面 | `index.js`、`panel.js`、`entry-choices.js` + `choice-dialog.js`（合并后的入口点开选哪一种）、`dialogs.js`、`fill-form.js` + `fill-dialog.js`（分栏填写）、`style.css` | ❌ 弹窗层（`fill-form.js`、`entry-choices.js` ✅） |
| 酒馆接口 | `st-api.js`、`world-state.js`（世界书读写入口） | 部分 |
| 模型请求 | `llm.js`、`settings.js`、`route-picker.js`、`prompt-extras.js`、`textfilter.js`、`json-repair.js`、`raw-output.js`（弹窗里的「查看模型原始输出」）、`blank-reply.js`（对话回复显示为空时提示原因）、`dialog-results.js`（弹窗的生成结果存进对话，关掉重开能恢复） | 部分 |
| 开书 | `newbook.js`、`book-workflow.js`、`draft.js`、`lore.js`、`book-rules.js`、`threads.js`、`voice.js` + `voice-ref.js` + `voice-dialog.js`（文风） | ✅ 纯逻辑部分 |
| 规划 | `outline-patch.js`、`planning.js`、`plan-dialog.js`、`plan-import.js`、`plan-prompts.js` | ✅ 纯逻辑部分 |
| 每卷流程 | `volume.js`、`wordcount.js`、`length-calibration.js`、`archive-tail.js`、`discussion.js`、`review.js`、`evidence.js`、`finalize.js` | ✅ 纯逻辑部分 |
| 收卷回退 | `closing.js`、`volume-close.js`、`autopilot.js` + `autopilot-logic.js`、`rollback.js`、`rewrite.js`、`cleanup-dialog.js`、`history.js`、`snapshot.js` | ✅ `*-logic` / 纯函数 |
| 续写改写加料 | `continuation.js`、`chunking.js`、`adapt.js`、`spice.js` + `spice-dialog.js`（原作加料）、`lookup.js`、`recall.js` | ✅ 纯逻辑部分 |
| 轻量与体检 | `light.js`、`wb-check.js` 及各自的 `*-dialog.js` | ✅ 纯逻辑部分 |

全部 84 个文件的逐个职责见 `doc/architecture/modules.md`。固定拆法：**纯逻辑放一个文件配单测，弹窗层另一个文件只管交互**（`autopilot-logic.js` / `autopilot.js`、`overview-data.js` / `overview.js`、`backup-data.js` / `backup.js`……）。

## 最高频硬约束

1. **注释用中文，写「为什么」不写「做了什么」。** 反直觉的实现必须写清为什么不用直觉写法。
2. **改功能 / 流程 / 按钮名 = 四样一起改**：`dialogs.js` 的 `showGuideDialog`（上手指南）、`docs/使用手册.md`、`CHANGELOG.md`（写清为什么）、`manifest.json` 版本号。再加对应的 doc/ 文档。
3. **酒馆内部函数只从 `st-api.js` 拿**，不要直接 import 酒馆的文件：酒馆一改名，整个扩展就加载失败、面板消失，没有任何提示。
4. **所有模型调用走 `llm.js` 的 `runTask`**：绕开它会丢掉正文清理、附加要求、任务提醒、流式接收、回空重发和用量记录。选模型只用酒馆的「连接配置」，不在插件里加自填接口地址或密钥的字段。后台任务默认带预设条目（用户需要），不要改回不带。
5. **跨 await 之后先确认对话没换**（`assertSameChat`），再基于最新数据写。否则会整份覆盖另一个对话的卷数据。
6. **条目名就是主键**：插件靠 `comment` 精确匹配常量找条目。新增插件条目要同步四份排除名单，见 `doc/book/worldbook_entries.md`。
7. **写作模型看不到未来**：全书总纲平时不发给写作模型；核心设定每章都发，后面才发生的剧情不能放进核心设定。
8. **只在用户要求时提交**：「只提交」不推送，「提交并推送」才 push；tag 只在要求时打，Release 由用户发。回复用中文。

## 高风险区域

| 位置 | 为什么危险 |
|------|-----------|
| 改导出名、挪函数 | 一个具名导入对不上，整个扩展加载失败、面板消失；`node --check` 查不出，必须 `npm run check` |
| `index.js` 的 `refreshStatus` | 每次按当前对话重设全部注入（总开关 `pluginOn` 关着时全部撤掉就返回；新加注入、事件监听、提示都要过它）；防竞态变量（`statusToken`、`fullPending`、`planInjectChat`）错一个，章节卡或总纲就串到别的对话 |
| 世界书整本写回（`saveBookData` 等） | 两个流程同时读改写会丢一方的改动，靠 `autopilotBusy()` 拦手动入口；写完必须塞缓存、刷编辑器，否则酒馆拿旧缓存发给模型或把旧版本存回去 |
| `llm.js` 的 `EMPTY_REPLY` 措辞 | 自动写本卷按报错文字分类，改出「过滤」「超时」这类词，分类就变了 |
| `st-api.js` 的 `streamCurrentConnection` | 靠中止酒馆自己那次请求来「只拼参数不发送」：没中止成就同一个请求发两遍、付两次钱；一头一尾两个监听器少一个，同时发的剧情状态和人物条目会串，或丢掉别的扩展的改动 |
| `book-workflow.js` 的 `createNovelBook` 给总纲设的字段 | `scanDepth: 1`、非常驻。改掉任何一项，写正文就会带上后续计划，模型提前写剧情 |
| `outline-patch.js` 的 `headingNumber` / `HEAD_RE` / `META_RE` / `volumeLevel` | 认错一行卷标题，就切出假卷，之后按卷替换会把不该换的一起换掉，不报错。和卷标题同级、卷号后带空格的小节仍会被当成卷标题。改规则先拿真实总纲前后对比切分结果 |
| `outline-patch.js` 的 `mergeOutline` / `mergePlanOutline` | 「已写完的卷一律不动」的唯一保证；末卷尾段（【暗线】【结局】，连同「第N卷之后：待定」）靠 `trailingBlockStart` 识别，漏认就静默丢 |
| `volume.js` 的 `scanText` 和本卷注入的 `scan` 参数 | 本卷注入的 `scan` 必须是 `false`，要参与世界书扫描的只放 `scanText`（当前章节卡）。参与扫描的注入不受条目 `scanDepth` 限制：带出「【全书总纲】」就把后续计划发给写作模型；把故事线、正文要求放进去，里面提到的条目等于变成常驻 |
| `volume.js` 的 `leadingChapter` | 拒绝规则防止「聊天被当成正文」。放宽后定稿会藏掉真正的正文；审稿、定稿、导出、查原文、隐藏都靠它认章 |
| `volume.js` 的 `parseOutline` / `outlineText` | 必须能互相往返；字段顺序（重场在字数前）错了会静默串到别的卡 |
| `volume.js` 的 `mergeCards` | `through` 必须传 `progressThrough`，只按已定稿算会丢掉写完没定稿的卡 |
| 正文类指令的收尾句 | 「之后只输出……正文。」被 `archive-tail.js` 的 `OUTPUT_ONLY_RE` 识别，改了句子，【定稿资料】钩子静默失效 |
| `finalize.js` 的 `writeFinalize` | 弹窗和自动写本卷唯一的写回入口；世界书写好后，清草稿、卷数据、隐藏（`markMessagesHidden`）都先改内存、最后只 `saveChat` 一次（1.27.2），中间不能插 await；`saveBook` 之后再有会抛错的步骤，重试一次就把同一章的变化叠两遍。`hideEndFor` 跳过已隐藏的消息，只能用来算隐藏范围，回退切点用 `rollbackCut`；`draftRangeFor` 没有单测 |
| `world-state.js` 的 `splitArchive` + `archive-tail.js` 的 `splitTail` | 共用一组标记，改名要一起改；剧情状态首行「当前剧情状态｜截至…」还被 `history.js` 解析 |
| `volume-close.js` 的 `applyClose` | 每项带生成时的旧内容，写前重读比对防覆盖手改；`plan.settings` 的 `null` / `''` / 非空 含义不同，传错会删掉各卷记下的设定 |
| `autopilot-logic.js` 的 `pendingStillOurs` / `looksLikeReview` | 前者放宽会误删已定稿正文（1.9.3 出过）；后者是防「没审就定稿」的唯一检查 |
| `autopilot.js` 的 `step()` 与 `classifyError` | 每轮重新读对话和卷数据，不许引入内存进度；模型调用必须包 `model()`，fatal 规则要排在 retry 前。运行记录多数用 `stageRun` 只改内存、跟下一次必然发生的保存落盘（发指令前的 `pending` 靠酒馆发用户消息时那次保存，1.27.2）：后面没有保存跟着的地方必须用 `saveRun`。等待都有时限（1.29.0）：`model()` 传进来的 `signal`、`onProgress`、`onResend` 必须交给请求（漏了 `onProgress`，流式写得久会被当成等太久）；正文收全后卡在保存上只能停，不能接着定稿 |
| `history.js` 的 `planUndo` | 按 uid + 条目名分组：酒馆会复用删掉的 uid |
| `rollback.js` / `rewrite.js` | 写入顺序、作废标记、epoch 一错，旧对话就能继续定稿把旧剧情写回新书 |
| `backup-data.js` 的 `relatedBookNames` | 前缀里的「·」不能省；新持久数据放到 `books` 以外或 IndexedDB，整本备份不带，换电脑静默丢失 |
| `chunking.js` 的 `findChapters` / `makeChunks` | 章节识别五处共用；切段必须首尾相接不丢字 |
| `spice.js` 的 `resolvePatches`、`spice-dialog.js` 的 `JOB_VERSION` | 整段加料传进去的是范围那一段，必须传 `offset: range.start`，漏了改动落到全书开头附近，不报错；`JOB_VERSION` 加字段不要升，读到版本不对的进度会当没有，作者花钱生成的结果就找不回来 |
| `book-rules.js` 的 `parseRules`、`threads.js` 的 `statusOf` | 解析规则防误吞；状态判成「已了结」的线不再发给模型，否定词靠 `NOT_YET_RE` 先去掉 |
| 字数校准（`length-calibration.js` + `volume.js` 的 `withLengthSamples`） | 可选功能，总开关 `lengthCalibrationOn` 默认关，用到折扣的地方都要过它（`activeFactor`）；只改告诉写作模型的字数；审稿、面板、定稿、改稿必须用真实目标。推进进度的每条路都要记样本，漏一处那条路上折扣不动；样本只认写本章指令写出来的版本（`draftChapterTexts`），认成审稿改稿或压缩稿会拉偏；超长看最近 3 章平均、一次最多动 10 个点（1.13.0 单章一步到位来回跳过）；写短重写只在自动调整开着、正打折扣时触发，自动写本卷每章只重写一次（`lengthRewrites`） |
| `lore.js` 的 `buildLoreRequest` / `parseLoreResponse`、`rewind.js` 的 `buildRewindRequest` / `parseRewind` | 人物条目开头的「说话：」「对主角：」两行发请求前拆掉、解析时拼回（`voice.js` 的 `splitSpeech` / `withSpeech`）；漏了哪一处，模型整条重写时就把作者写的说话行改掉或删掉，不报错 |
| `wb-check.js` 的 `PLUGIN_TITLES` / `IMPORTED_FIELD` | 漏登记的插件条目会被体检停用或删掉；原书条目必须靠条目上的标记识别 |

## 当前进度

- ✅ 当前版本 1.34.0（以 `manifest.json` 为准），每版内容见 `CHANGELOG.md`
- ⚠️ 性能：插件以前常让酒馆整份读写大文件（列全部世界书、列全部对话、一次操作多次整对话上传），1.27.1 做了第一批，剩下的按 `doc/conventions/performance_review.md` 分批做；新代码别再「只为拿名字就列全部」
- ✅ 文风（可选）1.25.0 第一期（文风对话、参照小说、整合进【文风】、写正文注入、审稿次查）、1.26.0 第二期（校准文风、模型通读、模型合并与找重复、逐字比对）、1.27.0 第三期（人物说话行、收卷高频词串、注入深度开关、体检口吻分进文风），见 `doc/craft/book_style_requirement.md`；本地酒馆 + 假模型走过，没接真模型
- ✅ 剧情模式全流程：开书（讨论 / 导入大纲 / 借设定 / 现成世界书）→ 排纲 → 写章 → 审稿 → 定稿 → 收卷 → 规划后续卷；自动写本卷、回退、重写、总览、导出、整本备份
- ✅ 续写已有小说、改写原作、查原文、轻量模式、世界书体检
- ✅ 原作加料：1.22.0 重做成圈一段原文加料（整段返回补丁、逐条勾选、按意见重写、导出），见 `doc/continuation/spice.md`；只用假模型在本地走过，没用真模型
- ✅ 开发知识库 doc/（2026-12-13 建立，31 篇）；疑点 30 条待作者确认，见 `doc/QA_PENDING.md`
- ⚠️ 弹窗层和请求层没有单测，只能靠真酒馆手动验证；用户在云酒馆上用真实预设，本地没走过的要说明
