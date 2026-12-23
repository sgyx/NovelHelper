# 与酒馆（SillyTavern）的集成

> 类别：architecture · 更新：2026-12-23 · 状态：已实现

扩展完全跑在酒馆前端里，没有自己的后端：世界书、对话、设置都存在酒馆服务器上，模型请求也走酒馆。
它用到的酒馆能力分三层：稳定的 `getContext()`、酒馆内部模块里的函数、酒馆后端的 HTTP 接口。
后两层酒馆不承诺稳定，换个版本就可能改名或不存在 —— 这篇讲扩展怎么收拢这些依赖、老酒馆上怎么兜底、
数据存在酒馆的哪里、挂了哪些事件钩子、怎么往生成里注入内容。

## 关键文件

| 文件 | 职责 |
|------|------|
| `st-api.js` | 酒馆内部函数的唯一出口：动态加载、缺失顶替、`compatibilityProblems` 启动自检 |
| `world-state.js` | 世界书后端接口 `worldRequest`（含老酒馆 `/list` 404 兜底）、`readBook`、角色对话列表 `listCharacterChats`（TauriTavern 缺元数据时逐个补读）、当前对话 `activeChat` / `activeBook` / `assertSameChat` |
| `snapshot.js` | 整本写回 `saveBookData`（写后端 + 塞缓存 + 刷编辑器 + 发 `WORLDINFO_UPDATED`）、新建书 `writeNewBook` |
| `book-workflow.js` | 绑书 `bindBook`（写 `chat_metadata` 并回读确认）、建书 `createNovelBook`、对话改名 `nameCurrentChat` |
| `volume.js` | 卷数据存 `chat_metadata[VOLUME_KEY]`；本卷注入 `applyInjection` |
| `index.js` | 事件注册（`mount`）、五个扩展注入键的设置与撤销 |
| `prompt-guard.js` | 预设缺 Main Prompt 时把 IN_PROMPT 注入补回请求 |
| `usage.js` | 监听正文生成事件记用量（`watchMainUsage`） |

## 流程 / 调用链

### 启动

```
酒馆加载 manifest.json → index.js
  import 链 → st-api.js 顶层 await：并行动态 import 6 个内部文件（失败返回 {}）
  installWheelPassThrough()
  DOMContentLoaded 后 mount()（只执行一次，按元素 id 防重复）
    ├─ #extensions_settings2 里挂面板（buildPanel）
    ├─ createAutopilot(...)
    ├─ showVersion：fetch 自己的 manifest.json（no-store）显示版本号
    ├─ compatibilityProblems() → panel.setCompat：缺的能力列在面板最上面
    ├─ 注册事件（见下表）、watchMainUsage
    ├─ refreshStatus()；loadRegexEngine() 完成后再轻刷一次
    ├─ #send_form 里 #nonQRFormItems 之前插快捷按钮栏（buildChipBar），弹出菜单挂 body
    └─ #leftSendForm 里加「定稿归档」图标按钮 #novel-workflow-archive-button
```

### 事件钩子（全部在 `index.js` 的 `mount` 和 `usage.js` / `autopilot.js` / `blank-reply.js` 里注册）

| 事件 | 做什么 |
|------|------|
| `CHAT_CHANGED`、`WORLDINFO_UPDATED`、`WORLDINFO_SETTINGS_UPDATED` | 全量 `refreshStatus()`（重读世界书、重设注入） |
| `CHATCOMPLETION_MODEL_CHANGED`、`ONLINE_STATUS_CHANGED`、`CONNECTION_PROFILE_LOADED`、`MAIN_API_CHANGED` | 轻刷新，只为更新「正文模型」那一行 |
| `MESSAGE_RECEIVED` / `EDITED` / `DELETED` / `SWIPED` / `UPDATED` | 轻刷新（`readState: false`，不读世界书） |
| `CHAT_CHANGED`（`remindOff`，1.32.0） | 总开关关着时打开了小说对话 → 提醒一次 |
| `MESSAGE_SENT`、`GENERATION_STARTED` | 按最新讨论重算「原书设定」注入（`applyFromBookInjection`） |
| `GENERATION_STARTED`（非 dryRun）→ `CHAT_COMPLETION_PROMPT_READY` | 正式生成的那一次请求组好后，用 `ensureInjections` 补回被丢掉的底稿 / 原书设定 |
| `GENERATION_ENDED`、`GENERATION_STOPPED` | 清掉上面的「正式生成中」标记 |
| `CHAT_COMPLETION_SETTINGS_READY` + `MESSAGE_RECEIVED` | `usage.js` 记正文请求的发送字数、回复字数 |
| `CHAT_COMPLETION_SETTINGS_READY`（`makeFirst` + `makeLast`，`st-api.js` 的 `streamCurrentConnection`，1.30.0） | 只在跟随当前连接发一次后台请求期间监听，抄下酒馆拼好的参数改成流式发，发完摘掉 |
| `CHARACTER_MESSAGE_RENDERED`（`blank-reply.js`，1.28.1） | 最后一条回复画到页面上后，页面上是空的就按消息原文、思考块（`extra.reasoning` / `reasoning_type`）、「仅显示」正则（`textfilter.js` 的 `hiddenByDisplayRegex`）判断原因弹提示。用这个事件而不是 `MESSAGE_RECEIVED`：酒馆按标签拆思考块挂在 `MESSAGE_RECEIVED` 上，拆完、画完才发这个，流式和非流式都一样。同文件另听 `GENERATION_STARTED` / `GENERATION_STOPPED`：作者点了停止的不提示 |
| `GENERATION_STOPPED`（`autopilot.js`） | 自动写作期间作者点了酒馆停止键 → 判为被打断 |
| `MESSAGE_RECEIVED`（`makeFirst`）、`CHARACTER_MESSAGE_RENDERED`（`makeLast`）、`STREAM_TOKEN_RECEIVED`、`GENERATION_STARTED`（`autopilot.js`，1.29.0） | 只在自动写作发一条指令期间监听，判断 `generate` 走到了哪一段：等回复 / 正文收全、别的扩展在处理 / 只剩保存对话。酒馆的 `emit` 会逐个 await 监听器，前一个卡住后面的就收不到，所以「收全」排最前、「处理完」排最后 |
| `CHAT_CHANGED`（`autopilot.js`） | 自动写作运行中切到了别的对话 → 停止（`SWITCH_STOP`） |

每个事件名都先判 `if (type)` 再注册：老酒馆没有这个事件类型时直接跳过，不报错。

## 核心设计（为什么这样做）

### `st-api.js`：为什么要一个兼容层

以前十几处 `import '../../../xxx.js'` 静态导入散在各文件里，酒馆改了一个导出名，浏览器加载模块就整体失败
—— **扩展面板直接消失，用户看不到任何提示**。现在：

1. 五个内部文件全部用 `load(path)` 动态 import，失败返回 `{}`（在浏览器里 `console.warn`，Node 里静默）。
2. 每个导出函数先看原函数在不在；在就用，不在就**顶替**，顶替不了就抛 `missing(feature)`：
   「当前酒馆版本缺少「X」用到的功能，这一步用不了。请把酒馆更新到 1.19 或更新的版本……」。
3. `compatibilityProblems()` 只检查「有没有」、不调用，把缺失能力列在面板顶部。

| 导出 | 原函数来源 | 缺失时 |
|------|------|------|
| `METADATA_KEY` | world-info.js | 退回 `'world_info'` |
| `createWorldInfoEntry` | world-info.js | 抛 `missing`（条目字段模板没导出，没法自己拼） |
| `setWIOriginalDataValue` | world-info.js | 跳过（只影响导出成角色卡） |
| `deleteWorldInfoEntry` | world-info.js | 直接 `delete data.entries[uid]` |
| `deleteWorldInfo` | world-info.js | 直接 POST `/api/worldinfo/delete` 再刷新列表 |
| `worldInfoCache.set` | world-info.js 的缓存对象 | 什么都不做（酒馆下次读文件时拿到新内容，可能晚一轮） |
| `updateWorldInfoList` / `loadWorldInfo` | 优先 `getContext()`，再内部模块 | `loadWorldInfo` 抛 `missing` |
| `worldInfoSettings` / `selectedWorldInfo` | world-info.js | 返回 `null` / `[]`（只少一条提醒） |
| `assignLorebookToChat` | world-info.js | 抛 `missing`（提示改用输入框旁世界书按钮） |
| `isSendPress` | script.js 的 `is_send_press` | 看 `document.body.dataset.generating` |
| `doNewChat` | script.js | 抛 `missing`（没有斜杠命令可顶替） |
| `hideChatMessageRange` | chats.js | 执行 `/hide a-b` / `/unhide a-b` 斜杠命令 |
| `refreshSwipeButtons`（`markMessagesHidden` 用） | script.js | 不刷新滑动按钮（只影响最后一条被藏时按钮的显示） |
| `getWorldInfoNames` / `world_names`（`worldNames()`） | getContext / world-info.js | 返回 null，调用方问服务器 |
| `streamCurrentConnection`（1.30.0） | openai.js 的 `sendOpenAIRequest` + `getContext()` 的 `ChatCompletionService` | 返回 null，后台请求改用非流式的 `generateRaw` |
| `branchChat` | bookmarks.js | 抛 `missing` |
| `getSanitizedFilename` | utils.js（走服务器） | 本地去掉 `\/:*?"<>|` 和控制字符、首尾点和空白，截 200 字 |
| `hostName` | 看 `window.__TAURITAVERN__` | 原版返回空串；只用于面板版本号旁的标注，兼容处理不按它分支 |

`compatibilityProblems()` 检查的 7 项：`createWorldInfoEntry`、`assignLorebookToChat`、`branchChat`、`doNewChat`、
`ConnectionManagerRequestService.sendRequest`、`generateRaw`、`Popup`。

内部文件路径是按「装在 `scripts/extensions/third-party/<扩展名>/` 下」算的相对路径；`textfilter.js` 的正则引擎同理（相对路径指向酒馆正则扩展的 regex/engine.js）。

### 兼容哪些版本

- README：按 **1.19** 的前端扩展接口开发和测试；对照酒馆源码 **1.13.2 起**扩展用到的接口都有，更老的没实际跑过。
- 所有面向用户的报错统一建议「更新到 1.19 或更新的版本」。
- 第三方的 TauriTavern 也能用（见下一节），面板版本号后面标「TauriTavern」（`st-api.js` 的 `hostName`）。

### 第三方 TauriTavern（1.13.3）

[TauriTavern](https://github.com/Darkatse/TauriTavern) 是把酒馆做成原生 App（Tauri，桌面 + 安卓 / iOS）的第三方版本：前端从上游同步（2.5.1 对应 1.19.1，见它仓库里的 src/compat-version.js），
后端 `/api/...` 换成了前端路由 + Rust 实现。2026-12-14 按它 2.5.1 的源码逐项核对过：`st-api.js` 的 5 个内部文件和全部导出、正则引擎、
扩展用到的 `getContext()` 成员、18 个事件、面板挂载点、`localforage` 都在；世界书四个接口（含读不存在的书回空书）、`/api/chats/get`、`/api/chats/save`（认 `force`）、
`/api/settings/get` 行为和原版一致；`chat[]` 是完整历史（它仓库里 ExtensionDEV.md 说「只加载最近 N 条」是旧说法，现行契约见它的 docs/CurrentState/ChatPayload.md）。

**唯一的差别**：`/api/characters/chats` 不认 `metadata: true`，返回的列表里没有 `chat_metadata`。整本备份按它筛「属于这本书的对话」，
结果一个都筛不出，备份照样成功 —— 完全静默。总览的「读取各卷逐章大纲」、重写的 `copyInUse` 同样靠它。现在三处都走
`world-state.js` 的 `listCharacterChats(context, character, { metadata: true })`：**列表非空却没有任何一项带 `chat_metadata` 时**（`needsMetadataFallback`），
逐个 POST `/api/chats/get` 取第一行文件头的 `chat_metadata` 补上；单个对话读失败直接报错，不跳过（跳过等于又静默漏备份）。

- 为什么按「接口返回了什么」判断，不按 `hostName()` 分支：原版只要有一个对话带元数据就走原路，和以前完全一样；TauriTavern 哪天修好了接口，自动回到快路。
- 原版里一个角色的对话全是空文件时也会走兜底，结果一样，只是多读几次。
- 恢复备份前查重名只要文件名，`listCharacterChats` 不带 `metadata`，不触发逐个读；这时请求带 `simple: true`，酒馆只列文件名、不读文件内容（不认的宿主照旧返回完整列表）。
- **世界书名单的代价**：酒馆 1.15 起 `/api/worldinfo/list` 把每一本世界书整份读出来解析，只为返回名字；`updateWorldInfoList` 走 `/api/settings/get`，要读全部预设。
  所以只查某一份快照在不在时 `snapshot.js` 的 `readSnapshot` 直接读那一本（快照至少有〔快照信息〕，读到空书就是不存在）；只是列给作者挑时用 `shownBookNames`（`st-api.js` 的 `worldNames()`，读酒馆前端的 `world_names`，不发请求）；
  要判断会不会覆盖、该不该删时才用 `bookNames` 问服务器。`writeNewBook` 覆盖页面已知的同名书时不刷新列表。

其他差别目前不影响扩展：`saveMetadata()` 只存元数据、不顺带存消息（扩展改消息 `extra` 的两处都显式 `saveChat()`）；生成请求由原生层托管，
手机切后台单次请求不容易断，但自动写本卷两次请求之间的等待仍在 WebView 里，无声音频保活在 WebView 里是否有效没验证（见 `doc/QA_PENDING.md`）。

### 老酒馆的世界书名单兜底（1.10.3）

`/api/worldinfo/list` 是酒馆 **1.15.0** 才加的接口，更老的回 404 —— 新建世界书、备份这些要先列名单的步骤会全部
404，且报错看不出是版本问题。`worldRequest` 在 `action === 'list'` 且 404 时改调 `listBooksFromSettings`：
POST `/api/settings/get`，取 `world_names` 拼成和 `/list` 一样的形状 `[{ file_id, name }]`（调用方只用 `file_id`）。
兜底请求 401 / 403 报「多半是登录过期了」，5xx 报「酒馆服务器出错了」，只有回来了却没有 `world_names`（含 404）才报
「列出世界书失败（HTTP n）。酒馆版本可能太旧……」（1.22.3 前一律说版本太旧，照着升级酒馆也没用）。其他状态码不兜底，按
`ACTION_FAILED` 写清是哪种操作：`edit` 保存失败 / `get` 读取失败 / `list` 列出失败 / `delete` 删除失败。

### 世界书读写：直接打后端接口，再自己刷新缓存

世界书都用 `worldRequest(context, action, body)` 直接 POST `/api/worldinfo/<action>`（`cache: 'no-store'`），
不走酒馆的编辑器。写完必须做三件事，`saveBookData` 把它们包在一起：

1. `worldInfoCache.set(name, data)`：否则酒馆接下来拿旧缓存发给模型；
2. `context.reloadWorldInfoEditor(name)`：编辑器正开着这本书时手里是旧对象，之后作者在编辑器里随手改一个字段会把旧版整本存回去（`backup.js` 恢复时特别写了这条）；
3. `emit(WORLDINFO_UPDATED)`：面板跟着刷新。

界面刷新失败只 `console.warn`，不影响已保存的内容。新建的书用 `writeNewBook`：额外 `updateWorldInfoList()`，否则酒馆世界书下拉里看不到它。
`finalize.js` 的 `saveBook`、`closing.js`、`continuation.js` 里有同样逻辑的就地写法（直接 `worldRequest('edit')` + 缓存 + emit）。

`readBook` 的坑：酒馆对**不存在的名字也返回一本空书**。所以条目为空时再查一次 `list`，不在名单里才报「选中的世界书文件不存在」。`snapshot.js` 的 `readSnapshot` 同理先查名单。

### 对话绑定世界书

- 绑定存在当前对话的 `chat_metadata[METADATA_KEY]`（即 `'world_info'`）：`bindBook` 用 `context.updateChatMetadata` + `saveMetadata()`，
  **再 POST `/api/chats/get` 回读确认**真的落盘（酒馆原生保存有些失败只在自己 UI 里提示、不抛错），最后给 `.chat_lorebook_button` 加 `world_set` 样式。
- `activeBook` 取「对话绑的书」，没有就退到角色卡的主世界书 `character.data.extensions.world`。面板上后者显示为「（角色主世界书）」，`computeNext` 把「只有角色主世界书、对话又没进度」当作还没建书（写作角色的主世界书通常是跨书共用的写作规范）。
- `activeChat` 要求单人聊天（`groupId` 为空、有 `chatId` 和角色 `avatar`），否则抛「请先打开一个单人写作对话」。

### 聊天与生成

- **新开卷对话**：`doNewChat({ deleteCurrentChat: false })` → `bindBook(…, { [VOLUME_KEY]: 卷数据 })`（绑书和卷数据一起写、只 `saveChat` 一次，1.27.2 起）→ `nameCurrentChat(…, { saved: true })`（改名放最后，改名后 `chatId` 变了；刚存过就不再存一遍）。开卷前那次 `saveChat()` 存旧对话不能省：酒馆的 `doNewChat` 不替你存。
- **正文生成**不由插件发请求：普通流程只把指令插进 `#send_textarea`，作者自己点发送；自动写本卷把指令写进输入框后调 `context.generate('normal')`。两者都走酒馆自己的生成，预设、破限、世界书、注入照常生效。
- **后台任务**走 `context.generateRaw` 或 `ConnectionManagerRequestService.sendRequest`（见 `doc/architecture/models_and_requests.md`）。
- **隐藏旧章**：`hideChatMessageRange`（缺了退到 `/hide` 命令）每调一次就把整个对话保存一遍；定稿、回退、写短重写、轻量整理改用 `st-api.js` 的 `markMessagesHidden`（1.27.2）：只在内存里设 `is_system`、同步页面上的属性、刷新滑动按钮，几段一起标好再连同卷数据 `saveChat` 一次。**回退建分支**：`branchChat`。
- **刚写回的书**：`st-api.js` 的 `worldInfoCache.set` 顺手记下这本书和时间，`recentlyWritten(name)` 3 秒内返回它；面板刷新读的正是刚写的这本时直接用（弹窗存完书，事件刷新一次、onSaved 又刷新一次，第二次不再下载）。
- **对话改名**：`nameCurrentChat` 先 `saveChat()`（改名是服务器复制再删旧文件，防抖中的保存晚到会把旧文件写回来），用 `listCharacterChats` 只列文件名（请求带 `simple: true`，1.27.1 起；以前酒馆会把这个角色的全部对话从头读一遍）查重名，`uniqueChatName` 加「 (2)」，再 `context.renameChat`。只改酒馆默认时间戳名（`isDefaultChatName`）。

### 扩展注入（`setExtensionPrompt`）

`getContext()` 没暴露位置枚举，代码里直接写数值：IN_PROMPT = 0，IN_CHAT = 1；角色 SYSTEM = 0。

| 键（常量） | 值 | 位置 / 深度 | 内容 |
|------|------|------|------|
| `INJECT_KEY`（`volume.js`） | `novel-writing-workflow-outline` | IN_CHAT，深度 1 | 本卷大纲·写作进度（当前章 + 后两章预告）+ 故事线块 + 本书正文要求 + 定稿资料规则 |
| `PLAN_INJECT_KEY`（`index.js`） | `novel-writing-workflow-plan` | IN_CHAT，深度 1 | 规划讨论用的全书总纲与退役名单 |
| `DRAFT_INJECT_KEY`（`index.js`） | `novel-writing-workflow-draft` | IN_PROMPT | 导入大纲的底稿（建书前才带） |
| `WB_INJECT_KEY`（`index.js`） | `novel-writing-workflow-worldbook` | IN_PROMPT | 用现成世界书开书时按讨论挑的原书设定（建书前才带） |
| `SCAN_INJECT_KEY`（`volume.js`，1.22.2） | `novel-writing-workflow-scan` | NONE（-1），`scan = true` | 当前章节卡（`scanText`）。**不发给模型，只给世界书扫描用** |

前四个键的第五个参数 `scan` 都是 `false`：不参与世界书扫描。只有 `SCAN_INJECT_KEY` 是 `true`。

#### 只给世界书扫描的那一份（`SCAN_INJECT_KEY`）

酒馆扫世界书时（酒馆自己的世界书脚本里的 `checkWorldInfo`）把所有 `scan` 为真的注入取出来（`getExtensionPromptByName`，不看位置），
拼在扫描文本后面（`WorldInfoBuffer.get` 里的 `#injectBuffer`）；拼请求时按位置取注入（`getExtensionPrompt` 的 `x.position == position`，
聊天补全另认 IN_PROMPT / BEFORE_PROMPT），位置 NONE（-1）哪一路都取不到。所以「位置 -1 + scan 为真」= 只参与扫描、不进请求。
对照过 1.13.2、1.14.0、1.19.0 三版源码，写法一样；2026-12-17 在本地 1.19.0 里用 `checkWorldInfo` 干跑和 `generate` 干跑实测过。

- 为什么要有：本卷注入不参与扫描，酒馆只扫聊天里最近几条消息（上一章正文），这一章才进场的人调不出条目。
- 为什么不把本卷注入的 `scan` 直接改成真：那一份里有后两章预告、故事线、本书正文要求。后两样每章都一样，参与扫描等于把里面提到的条目变成常驻。
- **扫描文本拼给每一条条目，不看条目自己的 `scanDepth`**：总纲靠 `scanDepth: 1` 只在排纲指令里被调出，这道闸对参与扫描的注入不起作用，
  所以 `scanText` 要去掉 `OUTLINE_KEY`；也不带章号行里的「第N卷」（卷回顾的关键词）。
- 后台任务走 `runTask`（当前连接 / 连接配置），不扫世界书，不受这一份影响。

文本为空即撤掉注入。底稿和原书设定放 IN_PROMPT 而不是 IN_CHAT：它们是背景资料；IN_CHAT 会变成聊天记录的一条，讨论长了按预算从最早的消息裁，最先被裁的就是它。

### 「放在提示词里」的注入兜底（`prompt-guard.js`，1.10.4）

Chat Completion 把 IN_PROMPT 注入挂在 Main Prompt 旁边；预设的提示词顺序里**根本没有 Main Prompt 这一项**时（关掉不算，关掉酒馆会补一个空的），
这些注入被**静默丢掉**。`index.js` 在 `GENERATION_STARTED`（非 dryRun）后等 `CHAT_COMPLETION_PROMPT_READY`，对 `data.chat` 调
`ensureInjections(chat, [draftPrompt(live), live.extensionPrompts[WB_INJECT_KEY].value])`：用每段文本第一行前 60 字（`injectionProbe`）
在整个请求里找，缺了的合成一条 system 消息插在第一条非 system 消息之前。只管「正式生成」那一次：`generateRaw` 也会触发
`PROMPT_READY`，那些请求自带资料，不能再塞底稿。底稿现算（`draftPrompt`）而不读注入：刚导入完马上发消息时刷新可能还没跑完。

## 数据格式

扩展在酒馆里的存储位置（细节见 `doc/architecture/storage_backup.md`）：

| 位置 | 键 | 存什么 |
|------|------|------|
| `extension_settings` | `novelWritingWorkflow`（`SETTINGS_KEY`） | 全局设置：路由、篇幅、开关、附加要求、合并记录、用量 |
| 对话 `chat_metadata` | `world_info`（`METADATA_KEY`） | 本对话绑定的作品世界书名 |
| 对话 `chat_metadata` | `novel_writing_workflow`（`VOLUME_KEY`） | 卷数据：大纲、进度、摘要、日志、讨论对话的各种中间结果 |
| 对话 `chat_metadata` | `novel_writing_workflow_finalize_draft`（`DRAFT_KEY`） | 定稿弹窗暂存结果 |
| 对话 `chat_metadata` | `novel_writing_workflow_autopilot`（`RUN_KEY`） | 自动写本卷的运行记录 |
| 消息 `extra` | `novel_discarded`（`DISCARDED_FLAG`） | 不建分支回退时作废的旧章 |
| 世界书 | 主书 / 「〔快照〕书名·…」 / 「书名·重写第N卷」 | 作品设定与剧情状态、快照、重写副本 |
| 浏览器 IndexedDB（`SillyTavern.libs.localforage`，实例名 `novel_writing_workflow`） | `cj:` `ct:` `cc:` 前缀；`pj:` `pt:` 前缀 | 续写补档的原文与进度；原作加料（1.22.0 重做）的进度与原文。`sj:` `st:` 是 1.14–1.20 旧加料留下的，现在没有代码读写，旧数据留在浏览器里不清 |

## 不变量与易错点

- **任何新的酒馆内部函数只能加在 `st-api.js`**，并写清缺失时怎么办；直接在别的文件里静态 import 酒馆内部文件，酒馆一改名整个扩展就加载失败。`tests/st-api.test.js` 守着「全部加载失败时照样能导入」。
- **跨 await 之后必须重新确认对话没切走**：读世界书、发请求都要走网络，期间作者可能切到别的对话，这时 `writeVolume` / `updateChatMetadata` 会写进**当前（别的）对话**，整份覆盖它的卷数据。全仓用 `assertSameChat(target, getContext())` / `assertWritingChat(chat, getContext())` 在写之前复核（80 多处），新写流程照做；写 `writeVolume` 时用 `{ ...readVolume(live), 改的字段 }` 按**最新**数据改，不要拿打开弹窗时的旧对象整份写回。
- **世界书是整本写回的**：两个流程同时「读 → 改 → 写回」会丢掉其中一方的改动。自动写作运行时，index.js 用 `autopilotBusy()` 拦住故事线、本书设置、体检、回退、重写、收卷、定稿、备份恢复等手动入口。
- `refreshStatus` 每次都按当前对话**重设全部注入**：换到别的对话时上一卷的章节卡、上一本书的正文要求不能跟过去。规划注入额外记 `planInjectChat`，只有确认还是这个对话、读到这本书之后才补上（1.10.1 修过「规划讨论的总纲串到别的书」）。
- 刷新有 `statusToken` 竞态保护：切对话连发几次刷新，只有最后一次的结果落到界面；读世界书期间来了轻刷新时，`fullPending` 让它升级成全量刷新，否则注入会停在旧值。
- 总开关（`settings.js` 的 `pluginOn`，1.32.0）关着时监听器照样挂着，由各处自己判断后返回；不做成摘监听器，是因为要随时能开回来，见 `doc/architecture/panel_ui.md`「总开关」。
- 事件名要先判存在再注册（老酒馆没有的事件类型是 `undefined`）。

## 相关单测

- `tests/st-api.test.js`：内部模块都加载不到时能导入、`METADATA_KEY` 兜底、顶替不了时报能看懂的错、删条目兜底、文件名清理兜底、自检列出缺的能力。
- `tests/world-request.test.js`：新酒馆用 `/list`；老酒馆 404 改用 `world_names`；两头都取不到时报错并提示更新；其他错误不兜底；报错写清操作类型。对话列表：带元数据时只发一次请求、缺元数据时逐个读文件头补上、不要元数据时不兜底、单个读失败报错、`{ error: true }` 当没有对话。
- `tests/st-api.test.js` 另有 `hostName` 的识别。
- `tests/prompt-guard.test.js`：已有不补、缺了插在系统消息之后、两段合并、多模态和宏替换下也认得。
- `tests/chatname-draft.test.js`：默认名识别、各类对话命名、重名加序号。
- `tests/blank-reply.test.js`：空回复五种原因的判断、读不到页面时不误报、只在开着「去掉不完整的句子」时提这个开关；事件接线跳过作者点停止、非最后一条、首条消息、非插件对话，同一条只提示一次。

## 改动时要同步

- 新增 / 改动酒馆依赖：`st-api.js` 的导出 + `compatibilityProblems()` 的检查项（缺了会让某步用不了的才加）+ `tests/st-api.test.js`。
- 改最低支持版本：README「环境要求」、`docs/使用手册.md`「环境要求」「常见问题」、`st-api.js` 的 `missing()` 文案、`panel.js` 的 `setCompat` 文案、`world-state.js` 的 `listBooksFromSettings` 报错。
- 新增注入键：`refreshStatusOnce` 的「没打开对话」分支里也要撤掉它；需要兜底的 IN_PROMPT 注入要加进 `CHAT_COMPLETION_PROMPT_READY` 的 `ensureInjections` 列表。
