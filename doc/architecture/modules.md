# 模块总表与依赖方向

> 类别：architecture · 更新：2026-12-28 · 状态：已实现

扩展是 84 个平铺在仓库根目录的 ES 模块（以 `node tools/check.mjs` 报的数为准）（无构建、无依赖、无子目录），酒馆按 `manifest.json` 的
`"js": "index.js"` 加载入口，再顺着 `import` 把其余文件拉进来。文件多、全在一层，第一次看很难找到
「某个功能在哪」。这篇按功能分组列出**全部** .js 文件，并写清依赖方向和「纯逻辑 / 弹窗层」的拆法 ——
新增文件时照这个拆法放，单测和静态检查才管得到。

## 关键文件

| 文件 | 职责 |
|------|------|
| `manifest.json` | 酒馆扩展清单：`display_name` 小说写作助手、`version`（当前 `1.22.0`）、`js: index.js`、`css: style.css`、`loading_order: 50`、`requires: []`、`auto_update: false` |
| `package.json` | 只给本地和 CI 跑检查用（`npm run check` / `npm test`），酒馆加载时不读；`"type": "module"`，没有任何依赖 |
| `tools/check.mjs` | 静态检查：每个根目录 .js 语法、扩展内部具名导入是否真的导出、manifest 版本号是 x.y.z、入口文件存在 |
| `.github/workflows/check.yml` | 每次 push / PR：Node 22 跑 `node tools/check.mjs` 和 `node --test "tests/**/*.test.js"` |
| `style.css` | 全部样式，选择器一律带 `novel-workflow` 前缀或 `#novel-writing-workflow` / `#novel-workflow-*` 的 id |

## 全部模块（按功能分组）

「可单测」一列：✅ = `tests/` 里有测试直接导入它；「纯」= 不碰 DOM、酒馆上下文从参数传入，但目前没有直接测试；空 = 弹窗层 / 依赖 DOM。

### 入口与界面

| 文件 | 职责 | 可单测 |
|------|------|------|
| `index.js` | 唯一装配点：挂面板和快捷按钮、注册酒馆事件、`refreshStatus` 算状态区和「下一步」、所有按钮的 handler、各类注入的设置与撤销。见 `doc/architecture/panel_ui.md`、`doc/architecture/st_integration.md` | |
| `panel.js` | 面板和输入框上方快捷按钮的长相与文案（`GROUPS` 按钮表、`buildPanel`、`buildChipBar`）。**不引用任何模块**，可脱离酒馆调样式 | |
| `entry-choices.js` | 合并后的入口（开新书、从别人的小说开始、回退 / 重写、备份与导出）点开的选项：文案、排序、变灰条件（1.31.0） | ✅ |
| `choice-dialog.js` | 选择窗 `askChoice`：一项一张卡，返回选中的 id | |
| `dialogs.js` | 「本卷大纲」「设置」「写正文用的模型」「上手指南」（`showGuideDialog`）四个弹窗 | |
| `fill-form.js` | 分栏填写的纯逻辑：`parseFillForm` 从指令末尾拆出登记过的填写栏（`FILL_SLOTS`）、`buildFilled` 按原格式拼回、取消后带回草稿 | ✅ |
| `fill-dialog.js` | 「分栏填写」弹窗 `showFillDialog`（开卷排纲、重排、排一批、空白章节卡），草稿只放内存 | |
| `prompt-dialog.js` | 设置弹窗的「提示词」页：下拉选提示词 + 编辑附加要求，可展开看默认提示词全文 | |
| `overview.js` | 「总览」只读弹窗 | |
| `overview-data.js` | 总览用的纯逻辑：把卷数据和世界书整理成展示结构 | ✅ |
| `wheel.js` | 弹窗里长文本上的滚轮改滚外层（`installWheelPassThrough`） | |

### 酒馆接口

| 文件 | 职责 | 可单测 |
|------|------|------|
| `st-api.js` | 酒馆「内部」函数的唯一出口（动态 import + 顶替 + `compatibilityProblems` 自检）。见 `doc/architecture/st_integration.md` | ✅ |
| `world-state.js` | 世界书 HTTP 读写 `worldRequest` / `readBook`（含老酒馆列名单兜底）、角色对话列表 `listCharacterChats`（缺元数据时逐个补读）、当前对话与绑定的书 `activeChat` / `activeBook` / `assertSameChat`；剧情状态的指令 `archiveInstructions`、解析 `splitArchive`、写回 `updateState` | ✅ |
| `book-workflow.js` | 绑书 `bindBook`、建书 `createNovelBook`、对话改名 `nameCurrentChat`；建书提示词 `BUILD_BOOK_INSTRUCTIONS` 与 `proposedEntries` 解析 | |
| `snapshot.js` | 世界书整本写回 `saveBookData`、新建副本 `writeNewBook`、快照存取 `saveSnapshot` / `readSnapshot` / `findVolumeEnd` / `markLaterStale` | 纯 |
| `prompt-guard.js` | 预设缺 Main Prompt 时补回 IN_PROMPT 注入（`ensureInjections`） | ✅ |
| `attachments.js` | 读讨论消息的附件文件内容（`loadAttachments`），给整理讨论用 | ✅ |
| `chatname.js` | 插件新建对话的命名规则（`chatTitle` / `isDefaultChatName` / `uniqueChatName`） | ✅ |

### 模型请求

| 文件 | 职责 | 可单测 |
|------|------|------|
| `llm.js` | 后台任务唯一入口 `runTask`；预设条目选择、回空重发、中止、正文切连接 `switchMainProfile`。见 `doc/architecture/models_and_requests.md` | ✅ |
| `settings.js` | 全局设置（`extension_settings.novelWritingWorkflow`）：任务表 `TASKS`、路由 `getRoute`、篇幅 `LIMITS`、定稿频率、重写合并记录 | ✅ |
| `route-picker.js` | 弹窗里的「模型」一行 `buildRoutePicker`；状态区「正文模型」文字 `describeMainModel` | |
| `prompt-extras.js` | 提示词附加要求（只能追加）：`PROMPT_GROUPS`、`withSystemExtra`、`withChatExtra` | ✅ |
| `textfilter.js` | 酒馆正则 + 思考标签的统一清理管线：`messageText`（读聊天）、`filterOutput`（后台输出）、`latestChapterReply` | ✅ |
| `clean.js` | 去思考标签、HTML 注释、`<content>` 外壳（`cleanModelOutput`） | ✅ |
| `json-repair.js` | 从回复里按括号配对取 JSON 并修两类常见错误（`readJson` / `repairJson`）；认出截断（`TRUNCATED_JSON`）、截断时取回已写完的字段（`readPartialJson`） | ✅ |
| `raw-output.js` | 弹窗里的「查看模型原始输出」（`rawOutputBox`），调模型再解析结果的弹窗共用 | |
| `dialog-results.js` | 弹窗里模型生成的结果存进对话、重开恢复（`createKeeper`、`sourceKey`），收卷、整理进总纲、审稿等弹窗共用，1.33.0 | ✅ |
| `blank-reply.js` | 对话里的回复（酒馆自己生成的正文、审稿）显示为空时判断原因并弹提示（`blankReplyReason`、`blankReplyNotice`、`watchBlankReplies`），1.28.1 | ✅ |
| `endmark.js` | 按标记拆段的文本任务的结束标记 `END_MARK`、`findMark`，判断是否被截断 | ✅ |
| `usage.js` | 请求用量记录入口（`recordTask`、`watchMainUsage`）与「用量」弹窗 | |
| `usage-data.js` | 用量的存储格式、汇总、裁剪（纯逻辑） | ✅ |

### 开书

| 文件 | 职责 | 可单测 |
|------|------|------|
| `newbook.js` | 「新建小说世界书」弹窗：整理定案 → 生成条目 → 创建并绑定 → 开第一卷 | |
| `newbook-state.js` | 新建世界书弹窗的中间结果存取（存在讨论对话的 `volume.newBook`） | ✅ |
| `discussion.js` | 讨论整理、审稿请求的拼装（纯逻辑） | ✅ |
| `draft.js` | 导入已有大纲：底稿存取、分节、落修改、底稿注入文本（纯逻辑） | ✅ |
| `draft-dialog.js` | 「导入已有大纲」弹窗（`adapt: true` 时是改写原作的「导入原作的大纲」）；`askAdaptSource`：「改写原作」先问有没有原作大纲 | |
| `book-rules.js` | 本书设置（定位 + 排纲 / 正文要求 + 文风 + 模式）的格式、读写、注入块 | ✅ |
| `book-rules-dialog.js` | 「本书设置」弹窗 | |
| `plan-prompts.js` | 开书 / 规划讨论用的分阶段规划提示词模板（`PLAN_PROMPT_SETS`、`promptSetFor`、`firstBlank`） | ✅ |
| `voice.js` | 文风（1.25.0，可选）：取对话里的【文风小结】、整合前的本地检查、【正文要求】里疑似重复的条目（按编号拆条）、和参照样段逐字比对、让模型合并的提示词与读回、人物说话行的拆和拼（纯逻辑）。方案见 `doc/craft/book_style_requirement.md` | ✅ |
| `voice-ref.js` | 文风对话的参照小说：本地统计、挑样段（按本书自己的分布分类）、拼插进对话的消息；校准的统计对比和第一条消息；模型通读的分段和提示词；收卷高频词串（纯逻辑） | ✅ |
| `voice-dialog.js` | 文风对话里的入口小窗 `showVoiceHub`、写过章的对话里选定文风还是校准 `showVoiceStart`、「参照小说」`showVoiceRefDialog`（原文存 IndexedDB `vt:` / `vm:`，模型通读进度 `vr:`）、「整合进世界书」`showVoiceMergeDialog`（含逐字比对、让模型合并）、校准的取章 `chatChapters` / 选章 `pickCalibrationChapters` / 第一条消息 `calibrationDraft`、试写附上的本书要求 `voiceRulesNote`、人物说话汇总编辑窗 `showSpeechDialog` | |

### 规划

| 文件 | 职责 | 可单测 |
|------|------|------|
| `planning.js` | 规划后续卷：规划注入、整理进总纲的指令与解析、总纲里有没有下一卷 / 是否粗纲 | ✅ |
| `plan-dialog.js` | 「整理进总纲」弹窗（含「导入写好的后续卷大纲」模式） | |
| `plan-import.js` | 导入后续卷大纲：按「第N卷」切卷、原文接进总纲（纯逻辑） | ✅ |
| `threads.js` | 故事线表的格式、合并、注入块、整理 / 收卷更新指令 | ✅ |
| `threads-dialog.js` | 「故事线」弹窗 | |

### 每卷流程

| 文件 | 职责 | 可单测 |
|------|------|------|
| `volume.js` | 卷对话的 `chat_metadata`（`VOLUME_KEY`）读写、章节卡解析、本卷注入 `applyInjection`、进度计算 | ✅ |
| `wordcount.js` | 章节目标字数、数字数、压缩 / 扩写指令 | ✅ |
| `length-calibration.js` | 字数自动校准：按最近几章实写字数给「告诉写作模型的字数」打折扣 | ✅ |
| `finalize.js` | 定稿弹窗：剧情状态 + 人物条目并行生成、预览、写回、日志、隐藏旧章 | |
| `finalize-draft.js` | 定稿弹窗结果暂存在对话元数据（`DRAFT_KEY`） | ✅ |
| `lore.js` | 定稿时人物 / 设定条目的指令、只挑本章提到的条目、解析与写回（纯逻辑） | ✅ |
| `evidence.js` | 原文依据的本地核对 | ✅ |
| `archive-tail.js` | 「正文结尾附带剧情状态」的规则、钩子与拆分（`splitTail` / `stripTail` / `withTailHook`） | ✅ |
| `review.js` | 独立审稿弹窗与 `runReview` | |
| `lookup.js` | 查原文弹窗 | |
| `recall.js` | 查原文的纯逻辑：找章节、按关键词数命中、拼请求 | ✅ |
| `autopilot.js` | 自动写本卷：运行循环、弹窗、保活与提醒的开关 | |
| `autopilot-logic.js` | 自动写本卷的纯逻辑：运行记录 `RUN_KEY`、报错分类 `classifyError`、审稿判断 | ✅ |
| `volume-export.js` | 导出本卷 txt 的纯逻辑：每章取最后一版 | ✅ |
| `export-dialog.js` | 导出本卷 txt 弹窗 | |

### 收卷与回退

| 文件 | 职责 | 可单测 |
|------|------|------|
| `closing.js` | 收卷弹窗：卷回顾 / 前情提要 / 总纲修订 / 退役 / 故事线并行生成，逐项确认写回 | |
| `volume-close.js` | 收卷的提示词、解析、退役候选、写回（纯逻辑） | ✅ |
| `outline-patch.js` | 总纲按卷切开、只改模型提到的卷（收卷和规划共用） | ✅ |
| `history.js` | 定稿日志的撤销计划、快照命名与信息条目、重写选卷与原版信息来源、清理快照的分类、重写合并作废判断、全局误开世界书识别 | ✅ |
| `rollback.js` | 「回退到第 N 章」弹窗 | |
| `rewind.js` | AI 倒推世界书的指令与解析 | ✅ |
| `rewrite.js` | 「重写本卷」：选卷、工作副本、合并 / 放弃；`copyInUse` 也给清理快照用 | |
| `cleanup-dialog.js` | 「清理快照」弹窗（1.24.0）：读作废 / 在用状态、勾选、删除前复核；分类规则在 `history.js` 的 `cleanupItems` | |

### 续写、改写原作与原作加料

| 文件 | 职责 | 可单测 |
|------|------|------|
| `continuation.js` | 续写已有小说：导入原作 → 补档 → 生成世界书 / 提取设定 / 生成原作大纲（改写原作）；整理续写方向。进度存 IndexedDB | |
| `chunking.js` | 续写补档的纯逻辑：读原文、认章节、切段、滚动档案、按模型记上限 | ✅ |
| `adapt.js` | 「改写原作」的纯逻辑（1.21.0）：第一条消息、补档各段大纲拼成底稿与超长分组压缩、落修改和建书时加的两条说明、讨论里定的「保留到哪一章」（keep）的解析。和「重写本卷」（`rewrite.js`）无关 | ✅ |

| `spice.js` | 「原作加料」的纯逻辑（1.22.0 重做）：分章、人物摘录、加料范围与整段上限、提示词与请求、补丁解析、在原文里定位（半句挪到句末）、落改动、合成与三种导出。见 `doc/continuation/spice.md` | ✅ |
| `spice-dialog.js` | 「原作加料」弹窗 `showSpiceDialog`：一屏四块（原文和范围 → 要加什么 → 结果逐条勾选、按意见重写、自己再加一处 → 导出）。进度存 IndexedDB（`pj:` / `pt:`） | |

旧的「改编原作 / 原作加料」（spice 开头的 6 个文件）1.21.0 整个删掉；1.22.0 按 `doc/continuation/adapt_redesign.md`「一、加料」简化重做成上面两个文件。

### 轻量模式与世界书体检

| 文件 | 职责 | 可单测 |
|------|------|------|
| `light.js` | 轻量模式的纯逻辑：看点、批次、`lightStage`、整理解析 | ✅ |
| `light-dialogs.js` | 轻量开书、整理并排下一批、看点、升级成剧情模式四个弹窗 | |
| `wb-check.js` | 世界书体检：条目分类、关键词检查、负担估算、副本生成、原书新版本对比 | ✅ |
| `wb-check-dialog.js` | 「用现成世界书开书」/「世界书体检」弹窗 | |

### 工具

| 文件 | 职责 | 可单测 |
|------|------|------|
| `constants.js` | 跨文件共用的条目名与标记（`OUTLINE_KEY`、`STATE_TITLE`、`BUDGET_EXEMPT_TITLES`、等）。**不引用任何模块** | 间接 |
| `keepalive.js` | 自动写作期间循环播放无声音频防止页面被冻结 | ✅ |
| `notify.js` | 自动写作跑完 / 停下时的提示音、震动、标题、系统通知 | ✅ |
| `backup.js` | 「备份与恢复」弹窗与读写 | |
| `backup-data.js` | 整本备份的包格式、校验、相关书和对话的判定（纯逻辑） | ✅ |

## 依赖方向

```
index.js（唯一装配点，谁都不 import 它）
  ├─ *-dialog.js / 弹窗层（finalize、closing、newbook、continuation、autopilot……）
  │     ├─ route-picker.js ─→ llm.js ─→ settings / prompt-extras / textfilter / usage
  │     ├─ snapshot.js、book-workflow.js ─→ world-state.js ─→ st-api.js
  │     └─ 纯逻辑文件（volume、lore、history、volume-close、outline-patch……）
  └─ panel.js（零依赖）
纯逻辑文件 ─→ 只依赖别的纯逻辑文件、constants.js、settings.js（取上限）、st-api.js（取常量）
```

规则（都从代码里核实过）：

1. **只有 `st-api.js` 直接 import 酒馆内部文件**（酒馆的 script.js、world-info.js、chats.js、bookmarks.js、utils.js、openai.js，按相对路径动态 import）。唯一例外是 `textfilter.js` 的 `loadRegexEngine` 动态加载酒馆正则扩展的 regex/engine.js，同样是动态 import、失败只少一步清理。
2. **`index.js` 是唯一装配点**：其他文件都不 import 它；弹窗需要的回调（插入输入框、刷新面板）由 index.js 当参数传进去（`notice`、`onInsert`、`insertRevision`、`onSaved`……）。
3. **`panel.js`、`constants.js` 不引用任何模块**：前者为了能脱离酒馆调样式，后者为了让纯逻辑文件能在 Node 里测。
4. **纯逻辑文件不 import 弹窗文件**。目前全仓没有循环依赖（逐个 DFS 检查过）。
5. 固定拆法：一个功能 = 纯逻辑文件 + 弹窗文件，例如 `autopilot-logic.js` / `autopilot.js`、`overview-data.js` / `overview.js`、`backup-data.js` / `backup.js`、`usage-data.js` / `usage.js`、`volume-export.js` / `export-dialog.js`、`light.js` / `light-dialogs.js`、`wb-check.js` / `wb-check-dialog.js`、`spice.js` / `spice-dialog.js`。

## 核心设计（为什么这样做）

- **平铺、无构建**：酒馆前端扩展直接以 ES 模块加载，没有打包步骤；加构建链会让用户「用仓库地址安装」的路径变复杂。代价是 84 个文件在一层，靠这张表导航。
- **纯逻辑能在 Node 里跑**：`st-api.js` 在 Node 里加载时所有内部文件都 import 失败、全部走顶替（不打日志），所以依赖它的纯逻辑文件照样能被 `node --test` 导入。`llm.js` 也能测：上下文是参数，测试传一个只有 `generateRaw` / `extensionSettings` 的假对象（见 `tests/llm-empty.test.js`）。
- **`st-api.js` 用了顶层 `await`**（`await Promise.all([load(...)])`）：所有直接或间接依赖它的模块都要等这几个内部文件加载完才执行。动态 import 失败返回 `{}`，不会让整个扩展起不来。

## 不变量与易错点

- **导入名对不上 = 整个扩展加载失败、面板消失，且没有报错提示**。浏览器加载 ES 模块时一个具名导入不存在就整体失败；`node --check` 查不出来，只有 `tools/check.mjs` 的第 2 条查得出。改导出名、挪函数后必须跑 `npm run check`。
- `tools/check.mjs` 只认这几种导出写法：`export (async) function / function* / const / let / var / class 名字`、`export { a, b as c }`；只检查 `import { … } from './x.js'` 这种单引号相对路径的具名导入。写成别的形式（双引号、`export default`、`import * as`）它就不查了。
- `tools/check.mjs` 只扫根目录的 .js 文件（`readdirSync(root)`），**不查 `tests/`、`tools/` 下的文件**，也不查子目录 —— 所以不要给扩展代码建子目录。
- 新建弹窗的根元素 class 要带 `novel-workflow` 前缀：`wheel.js` 靠 `[class*="novel-workflow"], #novel-writing-workflow` 认「插件的长文本」，不带前缀滚轮穿透不生效。

## 相关单测

- 单测清单与边界见 `doc/conventions/release_and_testing.md`。
- `tests/entry-choices.test.js`：选择窗的选项和动作对得上、面板每个按钮都有处理函数（读 `index.js` 源码文字查，所以 `handlers`、`CHOICE_ACTIONS` 要保持一行一个键）。
- `tests/st-api.test.js`：内部模块都加载不到时照样能导入、顶替与自检。
- `tests/fixtures/book.js`：世界书假数据 `makeBook` 与酒馆接口替身 `fakeApi`。
- `tests/fixtures/constants.js`：**故意把 `constants.js` 的值写死一份**（不 import）。这些名字（`【全书总纲】`、`当前剧情状态`、总纲固定开头 `OUTLINE_PREFIX`……）已经写进用户的世界书，改了它们老书就认不出来；测试跟着报错正是想要的提醒。

## 改动时要同步

- **新增 .js 文件**：在本表对应分组加一行；纯逻辑部分配单测；如果需要新的酒馆内部函数，加进 `st-api.js` 并写好缺失时怎么办（见 `doc/architecture/st_integration.md`）。
- **新增会调模型的任务**：`settings.js` 的 `TASKS` + 弹窗里放 `buildRoutePicker` + `prompt-extras.js` 的 `PROMPT_GROUPS` + `prompt-dialog.js` 的 `defaultText`（见 `doc/architecture/models_and_requests.md`）。
- **新增按钮**：`panel.js` 的 `GROUPS` + `index.js` 的 `handlers` + 上手指南 / 使用手册（见 `doc/architecture/panel_ui.md`「改动时要同步」）。
