# 面板、「下一步」、弹窗约定与提醒

> 类别：architecture · 更新：2026-12-28 · 状态：已实现

插件的界面入口有三处：酒馆扩展抽屉里的**面板**、输入框上方的**快捷按钮栏**（含一个装着完整面板的弹出菜单）、
输入框左侧的**定稿归档图标**。日常写作只点「下一步」一个按钮：它按当前对话的进度算出该做什么。
这篇讲面板结构、「下一步」怎么决定、状态区每行的来源、弹窗的统一写法，以及上手指南、通知、后台保活，
最后是「改功能必须同步改哪些地方」的清单。

## 关键文件

| 文件 | 职责 |
|------|------|
| `panel.js` | `GROUPS`（各组按钮的 id / 图标 / 文案 / `scope` / `mode`）、`buildContent`、`buildPanel`、`buildChipBar`。零依赖 |
| `index.js` | `mount` 挂载、`handlers` 表、`refreshStatus` / `refreshStatusOnce`、`computeNext` / `lightNext`、`describeVolume` / `describeLength`、`insertMain` / `insertTemplate`、各 `openXxx` |
| `dialogs.js` | `showOutlineDialog`（本卷大纲）、`showSettingsDialog`（设置）、`showMainModelDialog`（写正文用的模型）、`showGuideDialog`（上手指南） |
| `entry-choices.js` / `choice-dialog.js` | 合并后的入口点开的选择窗（1.31.0）：前者是各项的文案、排序、变灰条件（纯逻辑），后者 `askChoice` 只管弹窗，返回选中的 id 或 null |
| `route-picker.js` | 状态区「正文模型」文字 `describeMainModel` |
| `notify.js` | 自动写作结束提醒：`notifyDone`、`prepareNotify`、`notificationSupport`、`chimeWav` |
| `keepalive.js` | 后台保活：`startKeepAlive` / `stopKeepAlive` / `keepAliveState` / `onKeepAliveChange`、`silentWav` |
| `wheel.js` | 弹窗长文本滚轮穿透 `installWheelPassThrough` |
| `fill-form.js` / `fill-dialog.js` | 分栏填写：带填写栏的指令先拆成「说明正文 + 栏目」弹窗填，再按原格式拼回（1.13.4） |
| `style.css` | 面板、弹窗、快捷按钮、各弹窗的样式 |

## 面板结构

```
#novel-writing-workflow（inline-drawer，默认展开）
  标题「小说写作助手 v1.13.4」          ← 版本号读自己的 manifest.json（no-store）；TauriTavern 里后面加「 · TauriTavern」
  .novel-workflow-compat                ← compatibilityProblems() 非空才显示
  .novel-workflow-power                 ← 总开关「启用写作助手」（1.32.0），关着时只剩这一行
  状态区 dl：世界书（+「选择」）/ 注意（有才显示）/ 剧情状态 / 本卷进度 / 本章字数（+压缩或扩写按钮）/ 正文模型（+「换」）
  「下一步：xxx」大按钮
  没绑书：开始一本书（开新书 / 从别人的小说开始）
  绑了书：1 这本书 · 2 逐章写作 · 3 收尾 · 4 规划与重写   ← 都在 GROUPS
  底部：上手指南 · 备份与导出 · 用量 · 设置
```

- 版本号紧跟标题：换新包后一眼确认酒馆加载的是新版本而不是浏览器缓存。版本号**只读 `manifest.json`**，不在代码里另写一份（两处迟早对不上）。
- 按钮显隐由 `setBookMode(mode, { voice })` 决定，`mode` 来自 `index.js` 的 `setBookMode()`：对话没绑书 = `none`；绑了书按本书设置是否轻量 = `light` / `plot`。
  - `scope: 'start'`：只在没绑书时显示（开书入口），没绑书时也**只**显示它；`scope: 'book'`：只在绑了书时显示；`scope: 'voice'`：只在文风对话里显示（`voice: true`）；
  - `mode: 'plot'` / `'light'`：只在对应模式显示；`lightLabel` / `lightDesc` / 组的 `lightHint` 在轻量模式下替换文案；
  - 一组按钮全藏了，整组 `section` 也藏；
  - 组上的 `wide: true`：弹出菜单里也显示说明、一行一个（只有「开始一本书」用：按钮少放得下，手机上又没有悬停提示）；`step` 可以不给（没绑书那组不编号）。
- 没绑书时，值为「—」的状态行收起来（`syncRows`）：新用户看到「剧情状态 —」不知道是什么。
- 按钮点击统一走 `handlers[action.id]?.()`；`handlers` 在 `index.js` 的 `mount` 里定义，键就是 `GROUPS` 里的 `id`（有几个是中文 id：`'开卷排纲'`、`'写本章'`、`'独立审稿'`）。

### 总开关（1.32.0）

`settings.enabled`，默认开，判断一律用 `settings.js` 的 `pluginOn`（只认明确的 `false`，老设置里没有这一项算开）。全局一个，不按角色或对话记。

- `togglePlugin` 改设置后跑一次 `refreshStatus()`。`refreshStatusOnce` 在 `statusToken` 加一**之后**检查：关着就 `clearInjections` 并返回，关之前没跑完的刷新也因此作废，不会把注入设回来。
- 另外几处各自要过 `pluginOn`：`applyInjection`（弹窗里也会调）、`applyFromBookInjection`、`CHAT_COMPLETION_PROMPT_READY` 的兜底、空回复提示、`usage.js` 的正文用量。**新加注入、事件监听或提示时也要过它**。
- 界面：`showEnabled` 同时管面板、快捷按钮栏、定稿图标。面板靠 CSS 类 `novel-workflow-off` 藏内容，不逐个设 `hidden`（那归 `setBookMode` 管）；按钮栏的 `powered` 和「显示快捷按钮」的 `enabled` 分开记。
- 自动写本卷运行时不让关。
- 关着时切到小说对话，`remindOff` 每个对话提醒一次。只认插件的卷数据，不认「绑了世界书」：别的卡也会给对话绑世界书。

### 合并的入口与选择窗（1.31.0）

原来没绑书时摆着 22 个按钮，七种开书方式并排、名字又像，第一次用的人不知道点哪个。现在同类的合成一个按钮，点开再选：

| 按钮（`handlers` 键） | 选项（`entry-choices.js`） | 说明 |
|------|------|------|
| 开新书 `startBook` | `startChoices({ talked })` | 没聊过时「只有个想法」排第一；聊过了「已经聊好了」排第一 |
| 从别人的小说开始 `fromNovel` | `sourceChoices()` | 续写 / 改写 / 借设定 / 加料；续写和借设定打开同一个弹窗，`preset.purpose` 选好用途并藏起用途栏 |
| 回退 / 重写 `redo` | `redoChoices(volume)` | 用不了的变灰并写原因，条件和 `rollback.js` 打开时的检查一致，改一处要改另一处 |
| 备份与导出 `keep` | `keepChoices({ bound, light, discussion })` | 导出 txt / 备份与恢复 / 清理快照。有没有书看 `inBook()`，不能看 `activeBook`：角色主世界书也会算进来 |

- 每项的 `title` 是大白话（「你手上有什么」），`name` 是功能名，手册、报错文案里用的是 `name`，两个都要显示，否则作者按手册找不到。
- 选中的 id 去 `index.js` 的 `CHOICE_ACTIONS` 里找动作。加选项时两边都要加，`tests/entry-choices.test.js` 会查。
- 文风对话、人物说话、世界书体检收进「本书设置」顶上的折叠区「可选的工具」（`book-rules-dialog.js` 的 `onVoice` / `onCheck` 等回调）；换世界书在状态区「世界书」一行的「选择」（`handlers.chooseBook`）。
- 「只有个想法」→ `startTalking`：把规划提示词的第一条填进输入框，不发送。

### 快捷按钮栏（`buildChipBar`）

插在 `#send_form` 里 `#nonQRFormItems` 之前，按钮：写作助手（弹出完整面板，compact 模式下说明放进悬停提示）、自动写作进度（只在运行时）、下一步、规划提示词、总览、本章字数、世界书提醒。

- 「写作助手」任何对话都显示；其余只在**小说相关的对话**显示（`setMode({ relevant })`：绑了作品书、是讨论或卷对话、有底稿 / 借设定 / 原书体检结果、或有章节卡）。普通角色扮演聊天不打扰。
- 「规划提示词」不跟 `relevant` 走，跟 `promptSetFor(volume)` 走：开书讨论在建世界书之前，那时还不算「小说相关」，却正是要用的时候。
- 自动写作运行时藏起「下一步」和「规划提示词」（会随进度跳、点了也被拦）。
- 设置里 `showChips` 关掉、或总开关关着时整栏隐藏。
- 弹出菜单挂在 `body` 上、`position: fixed`，用 `top` 定位并按实际位置校正一次（手机版酒馆会改变 fixed 的参照，用 `bottom` 时整个跑出屏幕）；上沿不钻进 `#top-settings-holder` / `#top-bar` 下面。

## 状态区每一行从哪来

`showStatus(status)` 同时更新面板和弹出菜单；「正文模型」每次现取 `describeMainModel`（换连接不触发对话刷新，缓存会显示旧模型）。

| 行 | 来源 | 提示色 |
|------|------|------|
| 世界书 | `activeBook`：对话绑的书名，或「xxx（角色主世界书）」，没有则提示开新书时会自动建好、写以前的书点「选择」 | 读失败 `warn` |
| 注意 | `strayWarning`：全局开着的世界书里有快照、重写副本、别的小说书（`strayBookLabel`）。会和本书一起发给模型、事实混在一起 | `warn` |
| 剧情状态 | 读主书的 `当前剧情状态` 首行「当前剧情状态｜截至第N章」+ 常驻字数 `constantChars` / `constantLimit` | 超预算 `warn` |
| 本卷进度 | `describeVolume`：只读对话（回退过、被合并作废、放弃的重写）、各类讨论对话、已定稿 a/b 章、待定稿、下一章 | — |
| 本章字数 | `describeLength`：最近一章字数与章节卡目标比，未定稿且偏多 / 偏少时给「压缩到目标字数」/「扩写到目标字数」 | `lengthCheck` |
| 正文模型 | `describeMainModel`：指定配置 / 当前连接名与模型 / 「还没连上模型」 | 未连上 `warn` |

## 「下一步」怎么决定（`computeNext`）

返回 `{ label, desc, icon, action }`，没有 `action` 时按钮禁用。按顺序判断，第一个命中即返回：

1. 没打开单人对话 →「先打开一个单人写作对话」（在 `refreshStatusOnce` 里）。
2. 没绑作品书（或只有角色主世界书且本对话没进度）：对话里还没发过消息、也没有底稿 / 借设定 / 原书体检结果 →「开新书」（打开选择窗，第一次用从这里开始）；否则 →「新建小说世界书」，desc 按 `fromBook` / `draft` / 普通三种写。
3. `blockedReason` 非空 →「这个对话只留作参考」（无 action）。
4. 文风对话（`volume.styleChat`，1.25.0）→ `voiceNext`：对话里有成对的【文风小结】→「整合进世界书」，没有 →「参照小说」。必须排在下面几条讨论对话的判断之前：文风对话的 role 也是 discussion，落下去会显示「开第一卷」「规划后续卷」。
5. 轻量模式的书 → `lightNext`（`light.js` 的 `lightStage`：排一批 / 保存这批章节卡 / 写第N章 / 整理并排下一批 / 开新对话接着写）。回复开头认不出章号时停在「写第N章」，靠面板「记为写完」手动推，见 `doc/light/light_mode.md`。
6. 讨论对话，书已经写到比讨论记录更后的卷 →「规划后续卷」。
7. 规划讨论：没整理 →「整理进总纲」；整理过 →「开第N卷」。
8. 续写讨论：没整理 →「整理续写方向」；整理过 →「开续写卷」。
9. 开书讨论 →「开第一卷」。
10. 还没大纲：最近回复里能解析出章节卡 →「保存本卷大纲」，否则「开卷排纲」。
11. `replanFrom`（回退时选了重排）→「保存重排的大纲」或「重排第N章起的大纲」。
12. 有攒着没定稿的章，且本卷写完或攒够 `finalizeEvery` →「定稿第a～b章」。
13. 本卷章节都写完：未收卷 →「收卷」；重写未合并 →「合并重写」；保留结局的重写已合并 →「重写已合并」；总纲没有下一卷 →「规划后续卷」；下一卷是粗纲 →「细化第N卷」；否则「开下一卷」。
14. 最近回复正是下一张卡的章：定稿频率 > 1 且没攒够 →「写第N+1章」（先记为写完）；否则「定稿第N章」。
15. 其余 →「写第N章 章名」，desc 是「必达：」前 40 字。

`noNextPlan` / `roughNext` / `written` 要读世界书才知道，所以 `refreshStatusOnce` **算两次**：先用缓存值算一次立刻显示，读完世界书再算一次。

## 弹窗约定

- 用酒馆原生弹窗：`new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, allowVerticalScrolling: true, okButton: '关闭', onClosing })`；确认框用 `callGenericPopup(…, POPUP_TYPE.CONFIRM)`，输入框用 `Popup.show.input`。
- 根元素一般是 `<section class="novel-workflow-archive …">`，各文件自带一个 `el(tag, className, text)` 小工具，文字一律走 `textContent`（只有固定模板用 `innerHTML`）。
- **写回进行中不让关**（`onClosing: () => !saving`）。生成进行中：接了 `createKeeper` 的弹窗多数可以关，结果照样存下（见下面「关掉弹窗不丢结果」）；故事线、轻量整理、升级、世界书体检仍是请求进行中不让关。
- **防重复打开**：`index.js` 每个入口都有模块级标志（`archiveOpen`、`reviewOpen`、`closingOpen`、`sideOpen`、`newBookOpen`……），`finally` 里复位并 `refreshStatus()`。
- **自动写作运行时**：会写对话或世界书的入口先 `autopilotBusy()`，返回真就提示「先在自动写本卷里停止」并退出。
- 入口统一 `try { … } catch (error) { notice(error.message || '无法……', 'error') }`：抛出的 `Error` 文案就是给作者看的，要写成能看懂、能照做的中文。
- `notice(message, level)` 是 `toastr[level](message, '小说写作助手', { escapeHtml: true })`。
- 指令**只插进输入框、不自动发送**（`insertTemplate` 接在已有文字后面、光标放到末尾或第一个空位 `firstBlank`）；自动写本卷是唯一例外。

### 关掉弹窗不丢结果（1.33.0）

`dialog-results.js` 的 `createKeeper({ getContext, kind, collect, busy })`，调模型的弹窗共用。存在对话元数据 `novel_writing_workflow_results`（`RESULTS_KEY`），每个弹窗一个 `kind`：

| kind | 弹窗 | 恢复前核对什么 |
|------|------|------|
| `closing` | 收卷 | 逐项比旧内容指纹：变了的按现在的内容重新合并、手改不套回；退役条目原文变了的取消勾选；本卷又定稿过就提醒 |
| `plan` / `continuePlan` | 整理进总纲（含导入）/ 整理续写方向 | 同类做法，见 `doc/planning/planning.md` |
| `review` | 独立审稿 | 正文是不是同一版，不是就只给「看上次的审稿意见」 |
| `lookup` | 查原文 | 不核对，只当上次的结果显示 |
| `threads` | 故事线「AI 整理」 | 表后来改过没有 |
| `rollback` / `rewriteStart<卷号>` / `rewriteRecap` | AI 倒推这几章 / AI 倒推起点 / 合并时的前情提要 | 请求内容或相关条目的指纹 |
| `tidy` / `upgrade` | 轻量整理 / 升级成剧情模式 | 章号范围、剧情状态和看点 |
| `voiceMerge` / `wbStyle` | 文风合并 / 体检的写作要求 | 合并的底稿 / 原书名 |

约定和原因：

- **存模型的回复 + 作者手改处 + 原文指纹**（`sourceKey`），恢复时按现在的世界书重新解析。不存总纲原文：几万字存进对话，每次保存都要多传一遍；而且拿旧原文恢复会盖掉后来的修改。
- **只在三种时候 `saveMetadata`**：结果回来、关弹窗且手改过、写回后清掉。它会上传整个对话。后面紧跟着别的保存时用 `drop()`（只改内存），没有就用 `clear()`。
- 请求登记在模块级 `running` 里：弹窗关了请求照跑，重开时 `open()` 等同一个 Promise。只在内存里，刷新页面就没了。
- `keeper.run(task)` 的 `task` 自己处理报错，失败返回报错文字，成功返回空串。请求回来后不要因为弹窗关了就丢结果；换没换对话由 `save()` 按角色、对话、绑定的书核对，不会存进别的对话。
- 一个结果都没拿到时 `collect` 要返回空，否则重开会说「已恢复」却什么都没有；新的失败不能覆盖旧的成功（收卷在 `generated = …` 那一行处理）。
- 换绑世界书时 `book-workflow.js` 的 `bindBook` 把整个键清空。
- 定稿（`finalize-draft.js`）、新建世界书（`newbook-state.js`）、续写和加料（IndexedDB）比它早，各存各的，没有并过来。

### 分栏填写（1.13.4）

开卷排纲、重排、排一批、空白章节卡这几条指令末尾有作者要填的【栏目】。`insertMain(text, { form: '弹窗标题' })`（排一批直接调 `fillIn`）先走 `fillIn`：

```
fillIn(text, title)
  设置 fillForm === false → 原样返回（照旧整条插入）
  parseFillForm(text) → null（末尾没有登记过的栏）→ 原样返回
  弹窗已开着（filling）→ null
  showFillDialog → 拼好的指令 / 取消返回 null（insertMain 什么都不插）
```

- **只认末尾连续的、`FILL_SLOTS` 里登记过的栏**：从最后一行往上扫，碰到第一个没登记的【标题】就停。说明正文里有以【本卷主线或调整】开头的句子，按名字全文找会把它当成栏目。附加要求、本书定位、故事线都插在第一个填写栏之前（`withChatExtra` / `withPlanRules` / `withPlanThreads` 找「空行 + 【」），标题没登记，正好隔开。
- 重写卷的【重写说明】夹在栏目中间，登记成只读（`info`），不登记的话扫到它就停，卷号和章数会漏掉。续写卷的【章号】说明在卷号前面，没登记，留在说明正文里。
- 标题后整段括号（「（可选；……）」）是提示，不当值；章节卡每行都是「名｜值」才拆成逐项输入框。
- 拼回：栏目之间空一行，卷号、章数写在标题同一行（和 `outlineBase` 预填「【卷号】第3卷」一致），空栏只留标题。**没改动时拼回和原文完全一样**（单测守着），所以发出去的文字和以前手填一样，`OUTPUT_ONLY_RE` 等识别不受影响；`withTailHook` 在拼回之后才加。
- 排一批要在记 `replanFrom` **之前**填：取消了不能留下「这一批从第几章起」的记号；填完再 `assertWritingChat`（弹窗可能开了很久）。
- 取消时填过的内容按「对话 id + 标题」存在 `fill-dialog.js` 的内存 Map 里，下次打开带回；不存设置，刷新就没了。
- 有大纲的写本章只有一栏可选的【本章补充或调整】，不走弹窗（每章多点一下不值）。
- 新增带填写栏的指令：栏名登记进 `FILL_SLOTS`，入口传 `form`；栏名要和模板里「独占一行」的标题完全一致。

## 上手指南（`showGuideDialog`）

面板底部「上手指南」打开，一个只读弹窗。不折叠的只有第一次用要看的：开始前（只做一次）→ 第一次写，照这几步走 → 几个词是什么意思；其余全部折叠：开书有哪几种选法、剧情模式怎么写、轻量模式怎么写、用现成世界书开书怎么用、自动写本卷、备份导出用量、模型怎么选。加功能时写进折叠的部分，别把开头越写越长。
只讲顺序和去哪点，细节留给各弹窗的说明和使用手册。**按钮名、流程顺序、数字（如一批默认 4 章、一个对话写满 30 章、审稿记录留 10 次）都写死在 HTML 里**，改了功能这里不会自动变。

## 提醒与保活

### `notify.js`（1.10.0）

自动写作跑完 / 出错停下时（手动停止、切对话不提醒）：提示音 + 震动 + 标签页标题前缀 + 系统通知，每一样失败都不影响别的。

- 提示音：`chimeWav(ok)` 生成两声 WAV，跑完 880→1175 Hz 上扬，出错 880→587 Hz 下沉，用 `<audio>` 播（安卓上 `<audio>` 才拿得到音频焦点）。
- 震动：跑完 `[150, 80, 150]`，出错 `[400, 120, 400]`。
- 标题：页面在后台时加「【已写完】」/「【已停】」，切回来恢复。
- 系统通知：只有 `isSecureContext`（https 或 localhost）且权限 `granted` 才弹；`new Notification` 抛错（安卓 Chrome）时退到 `serviceWorker.getRegistration().showNotification`。`tag: 'novel-writing-workflow-autopilot'`，连跑几次只留最新一条。
- 权限必须在点「开始」那一下申请（`prepareNotify`），跑完时已经没有用户操作了。`notificationSupport` 给弹窗写明为什么只有提示音（不支持 / http / 已拒绝）。

### `keepalive.js`

手机切后台、锁屏，或电脑标签页长时间在后台时，浏览器冻结页面、断开连接，酒馆后端发现连接断了就取消发往模型的请求。正在「播放媒体」的页面不冻结，所以自动写作整个运行期间（包括重试等待）循环播放无声音频。

- `silentWav()`：**10 秒**、8000 Hz、16 位单声道，每个采样都是 `DC_LEVEL = 32`（约 -60 dBFS 的直流）。短于 5 秒 Chrome 当提示音、不建媒体会话。
- **不能用全零**（1.12.5 之前就是全零）：Chrome 按实际输出的音量判断页面在不在出声，门槛约 -72 dBFS，全零判成没出声，电脑上没有喇叭图标、手机上照样被冻结。实测 16 算出声、4 不算。直流频率为 0，听不见。也不能调低 `volume`，音量在检测之前乘上去。
- 用 `<audio>` 不用 Web Audio；**不能设 `muted`**（静音媒体不拿音频焦点）。
- `startKeepAlive` 必须在点击「开始」时同步调用；被别的 app 抢焦点暂停后，`visibilitychange` / `pointerdown` 时自动接着放。
- `stopKeepAlive` 只清自己设的 `mediaSession.metadata`（标题 `小说写作助手：自动写作中`），不动别的保活扩展。
- 开关存 `settings.autopilotKeepAlive`（默认开），提醒开关 `settings.autopilotNotify`。

## 不变量与易错点

- `panel.js` 不许 import 任何模块（预览页要能脱离酒馆打开）；需要状态的地方由 `index.js` 调 `setStatus` / `setNext` / `setBookMode` / `setMode` / `setPromptSet` / `setAuto` 推进去。
- 新按钮的 `id` 必须在 `handlers` 里有同名键，否则点了没反应、也不报错（`handlers[action.id]?.()`）；`tests/entry-choices.test.js` 会查。
- 新功能先想能不能放进现有入口的选择窗或「本书设置」的工具区，不要直接往面板加按钮。
- 面板和弹出菜单是**两份** `buildContent`，所有更新都要同时推给 `panel` 和 `chips`（`showStatus` / `showNext` / `setBookMode` 已经这样做）。
- `style.css`：酒馆 `.menu_button` 写了 `display: flex`，压过浏览器对 `[hidden]` 的 `display: none`，所以样式里单独写回了 `[hidden]`；`.menu_button` 是 `width: min-content`，中文会被压成竖条，面板和弹窗里都改过。新增按钮类元素沿用现有 class。
- 新弹窗根元素 class 要带 `novel-workflow` 前缀，`wheel.js` 才会把长文本上的滚轮转给外层。1.27.2 起滚轮监听不再挂在整个页面上（非被动监听会让页面任何地方滚动都先等脚本），而是用 MutationObserver 看 body 的直接子元素，含插件内容的（酒馆的 Popup 把 dialog 直接加到 body 下）才挂；插件的长文本框都在弹窗里。新做的长文本框如果不放在弹窗里，要另外挂。
- `refreshStatus` 出错时显示「读取失败」，不要让异常漏出去（否则面板一直停在「读取中…」）。

## 相关单测

- `tests/fill-form.test.js`：开卷排纲 / 重排 / 排一批 / 空白章节卡 / 写本章补充的拆分，说明正文里同名句子不误认，附加要求和本书设置插在前面不误认，未改动时拼回与原文一致，草稿带回规则。
- `tests/entry-choices.test.js`：选择窗各项的排序、变灰条件，每个选项在 `CHOICE_ACTIONS` 有动作、`GROUPS` 每个按钮在 `handlers` 有同名键。
- `tests/notify.test.js`：`chimeWav` 格式和渐入渐出、两种音不同、`notificationSupport` 三种原因。
- `tests/keepalive.test.js`：保活 WAV 的格式、每个采样都是 `DC_LEVEL` 且在门槛范围内、没有浏览器音频时开关不报错。
- `tests/light.test.js`（`lightStage` 等）、`tests/book-rules.test.js` / `tests/draft.test.js` / `tests/wb-check.test.js`（顺带覆盖 `plan-prompts.js`）：「下一步」和「规划提示词」用到的纯逻辑。面板本身和 `computeNext` 没有单测，改完要在酒馆里点一遍。

## 改动时要同步

用户的约定：**加功能、改流程、改按钮名或弹窗名，下面四样必须一起改，缺一样都算没做完**：

1. `dialogs.js` 的 `showGuideDialog`（上手指南）——对应小节里的按钮名、步骤、数字；
2. `docs/使用手册.md`——对应章节（面板按钮在「面板与按钮」，模型在「模型怎么选」，设置在「设置」，备份在「备份与恢复」，用量在「请求用量」）；
3. `CHANGELOG.md`——顶部新增 `## x.y.z`，每条「**改了什么**：为什么」；
4. `manifest.json` 的 `version`（面板标题和备份文件里的扩展版本都读它）。

另外：

- 改按钮：`panel.js` 的 `GROUPS`（`label` / `desc` / 轻量模式文案 / `scope` / `mode`）+ `index.js` 的 `handlers`；按钮名也出现在「下一步」的 `desc`、各弹窗提示和报错文案里，全仓 grep 一遍旧名字。
- 改「下一步」逻辑：`computeNext` / `lightNext`，以及上手指南里对「下一步」的描述。
- README「主要功能」在加了大功能时同步。
- 发版检查清单见 `doc/conventions/release_and_testing.md`。
