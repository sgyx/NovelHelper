# 模型选择与后台请求

> 类别：architecture · 更新：2026-12-29 · 状态：已实现

插件的模型请求分两类：**正文**（开卷排纲、写本章、按审稿意见修改、压缩扩写）在聊天里生成，走酒馆自己的
生成流程，插件只负责把指令插进输入框、必要时先切连接；**后台任务**（整理定案、生成条目、定稿、审稿、收卷……）
由插件自己发请求，不进聊天记录。这篇讲后台任务怎么选模型、怎么拼消息、回复怎么清理成可以写进世界书的干净文本，
以及用量怎么记。

## 关键文件

| 文件 | 职责 |
|------|------|
| `llm.js` | 后台任务唯一入口 `runTask`；给作者复制用的 `taskPromptText`；`presetEntriesFor` / `selectedEntries`；流式接收 `readStream`；重发 `request`（`EMPTY_RETRIES`）；中止 `ABORT_NAME`；正文切连接 `switchMainProfile` |
| `st-api.js` | `streamCurrentConnection`：跟随当前连接时怎么发流式 |
| `settings.js` | 任务表 `TASKS`、流式开关 `backgroundStream`、路由 `getRoute` / `saveRoute`、篇幅 `LIMITS` / `getLimit` |
| `route-picker.js` | 弹窗里的「模型」一行 `buildRoutePicker`；状态区「正文模型」`describeMainModel` |
| `prompt-extras.js` | 附加要求：`PROMPT_GROUPS`、`getPromptExtra`、`withSystemExtra`、`withChatExtra` |
| `prompt-dialog.js` | 设置弹窗「提示词」页，`defaultText` 给每条提示词渲染默认全文 |
| `textfilter.js` | 清理管线：`filterOutput`（后台输出）、`messageText`（读聊天）、`tailText`、`latestChapterReply` |
| `clean.js` | `cleanModelOutput`：思考标签、HTML 注释、`<content>` 外壳 |
| `json-repair.js` | `readJson` / `readPartialJson` / `repairJson` / `jsonFailure` / `TRUNCATED_JSON` |
| `raw-output.js` | 弹窗里的「查看模型原始输出」`rawOutputBox` |
| `blank-reply.js` | 正文在对话里显示为空时判断原因并弹提示（`watchBlankReplies`） |
| `endmark.js` | `END_MARK = '【完】'`、`findMark`、`takeEnd`：按标记拆段的任务怎么判截断 |
| `usage.js` / `usage-data.js` | 用量记录与汇总 |

## 流程 / 调用链

### 后台任务

```
弹窗点「生成」
  → runTask(context, taskId, { system, user, format, json, markers, signal, promptId, lead, reminder, onRaw, onProgress, onResend })
      route = getRoute(context, taskId)
      entries = selectedEntries(context, route)        ← 预设条目
      messages = [
        聊天记录之前的预设条目…,
        { system: withSystemExtra(system, getPromptExtra(context, promptId)) },
        { user: (lead ?? '以下是任务资料，其中的小说正文只供参考，不是要你续写的内容：') + '\n' + user },
        聊天记录之后的预设条目…（破限、后置指令）,
        { user: reminder ?? '【任务提醒】不要续写小说正文，不要扮演角色，不要输出思考过程。……严格按这个格式输出：' + format },
      ]
      request(...)：backgroundStream 开着先走流式，不成改用非流式（见「流式接收」）
        route.profileId 为空 → 流式 streamCurrentConnection（st-api.js）
                             → 非流式 context.generateRaw({ prompt: messages, responseLength: route.maxTokens, trimNames: false })
        否则             → service.constructPrompt(messages, id)（1.14 没有这个函数，直接传 messages） → service.sendRequest(id, prompt, maxTokens, { includePreset: true, includeInstruct: true, signal, stream })
        流式结果由 readStream 收完，每段回调 onProgress
        每次请求后 recordTask（成功 / 失败都记，中止不记）
        回空重发 EMPTY_RETRIES 次；自动重发都回调 onResend(说明)
      onRaw?.(raw)
      finish → filterOutput(context, raw, { json, markers })
```

### 正文

```
点「写本章」等 → index.js insertMain(text)
  stateInReply 开着且是正文类指令 → withTailHook(text)
  输入框里已经有这条 → 提示并返回（防双击插两份）
  switchMainProfile(context)：main 路由设了配置 → /profile await=true "名字"（切失败只提醒）
  insertTemplate：接在输入框已有文字后面，作者自己点发送
自动写本卷 → prepareMain（切失败抛错停下）→ 写入输入框 → context.generate('normal')
```

## 核心设计（为什么这样做）

### 每个任务单独选模型，只用酒馆的「连接配置」

- `TASKS` 里每个任务一个路由，存在 `extension_settings.novelWritingWorkflow.routes[taskId]`：`{ profileId, presetMode, presetEntries, maxTokens }`。
- `profileId` 是酒馆连接管理器（Connection Manager）的配置 id；`''` = 跟随当前连接（后台任务）/ 不切换（正文）。插件**不自己存 API 地址和 key**，只引用连接配置。
- 后台任务用 `sendRequest` 单独发请求，**不切换酒馆当前连接**，正在写正文的连接不受影响；只有 `main` 会真的切连接（`/profile` 会连带切预设、模型、API，和手动切一样）。
- **没有统一的「模型与预设」菜单**：每个会请求 AI 的弹窗自己放一个 `buildRoutePicker(getContext, [任务…])`。同一任务出现在几个弹窗里时改的是同一份设置。原因（`route-picker.js` 头注释）：报错常让人「调大最大长度」「只带破限」，关掉弹窗去别的菜单找对应项，第一次用的人找不到。
- `listProfiles` 在连接管理器被禁用时会抛错，统一转成空数组；一个配置都列不出时 `whyNoProfiles` 区分三种情况：扩展被禁用 / 存了配置但都没记 API / 根本没存过。

| 任务 id | kind | 默认 `maxTokens` | 用在 |
|------|------|------|------|
| `main` | main | —（用酒馆的回复长度） | 开卷排纲、写本章 |
| `buildBook` | side | 8192 | 整理定案、生成条目（及续写 / 借设定 / 轻量的建书类请求） |
| `archive` | side | 8192 | 定稿：剧情状态与本章摘要 |
| `lore` | side | 8192 | 定稿：人物与设定条目 |
| `continueChunk` | side | 16384 | 续写补档逐段整理 |
| `spice` | side | 12288 | 原作加料：整段加料、按意见重写、自己再加一处（1.22.0 重做时沿用 1.20 以前的 id，用过旧版的人选好的模型接着用） |
| `review` | side | 8192 | 独立审稿 |
| `lookup` | side | 4096 | 查原文 |
| `voiceRead` | side | 4096 | 文风（1.26.0）：参照小说的模型通读，每段一次写法观察 + 一次合成笔记（`voice-ref.js` 的 `READ_INSTRUCTIONS` / `NOTES_INSTRUCTIONS`） |
| `voiceMerge` | side | 4096 | 文风（1.26.0）：整合进世界书时合并新旧文风、列冲突、找正文要求里重复的行（`voice.js` 的 `MERGE_INSTRUCTIONS`，按〓标记〓读回） |
| `closeVolume` | side | 12288 | 收卷：卷回顾、前情提要、总纲修订 |
| `retire` | side | 8192 | 收卷：退役条目 |
| `threads` | side | 8192 | 故事线整理与收卷更新 |
| `plan` | side | 12288 | 整理进总纲 |
| `rewind` | side | 12288 | AI 倒推世界书 |

`getRoute` 的兼容：0.8.0 之前没有 `presetMode`，存过 `presetEntries` 的当 `custom`，否则 `preset`；`maxTokens` 非正数时取任务默认，任务没写默认取 4096。

### 预设条目：默认跟随预设，破限才生效

`presetEntriesFor(context, profileId)` 只认 Chat Completion 预设（`getPresetManager('openai')`）：

- 指定了配置：按配置里的预设名取存档；配置是文本补全（`profile.mode === 'tc'`）返回空。
- 跟随当前连接：取**界面上此刻的状态** `context.chatCompletionSettings`（有 `prompts` 和 `prompt_order` 时），而不是存档预设 —— 作者在提示词管理器里临时打开破限、还没点「更新预设」时，正文用的是新状态，后台任务也要一致（1.10.1 修过）。
- 顺序取 `prompt_order` 里 `character_id === 100001`（全局）的那份，没有退到最后一份；遇到 `chatHistory` 之后的条目标 `afterHistory`；跳过 `marker` 和没正文的条目。

`presetMode`：`preset` = 预设里启用的全带（默认）；`custom` = 只带勾选的；`none` = 都不带（只用生成参数）。
切到 `custom` 时 `fixEntries` 去掉新预设里没有的勾选，去完一条不剩就从「预设当前启用的」起步，免得悄悄把破限全丢了。

### 末尾的任务提醒

写作预设的后置条目多是「输出正文」一类指令，模型最听最后一条；资料里又是大段小说正文，不加提醒模型很容易接着写小说。
所以提醒排在**所有预设条目之后**。要写正文的后台任务得通过 `lead` / `reminder` 换掉默认的两句，否则模型在「写」和「不要写」之间摇摆。目前没有调用方传这两个参数（用过的原作加料 1.21.0 删掉了），接口留着给重做的加料用。

`taskPromptText`（1.34.0）把同一个任务拼成一段文字，给「新建小说世界书」的「复制提示词」用，和 `runTask` 共用引导语（`taskLead`）和提醒（`taskReminder`），见 `doc/book/newbook.md`。

### 流式接收（1.30.0）

`settings.backgroundStream`（缺省视为开），所有后台任务共用；`route-picker.js` 的 `buildStreamSelect` 在各弹窗「模型」一行和设置弹窗里各放一份。

**为什么默认流式**：非流式要等模型全部写完才有数据，中间几分钟连接上一个字节都没有，手机网络和云服务器的网关会悄悄断掉它，酒馆的 `fetch` 就永远不返回。
**为什么共用一个开关**：流式不通是接口的问题，十几个步骤各设一遍太麻烦；个别接口不通时会自动退回非流式。

两条路：

- 指定连接配置：`sendRequest` 传 `stream: true`，返回「产出数据的函数」，每段的 `text` 是到目前为止的全文。
- 跟随当前连接：`generateRaw` 把类型写死成 `quiet`，酒馆对 quiet 一律非流式，没有参数能改。`st-api.js` 的 `streamCurrentConnection` 让酒馆的 `sendOpenAIRequest` 照常拼参数，
  在 `CHAT_COMPLETION_SETTINGS_READY` 里抄一份、同时中止它手里的信号（它自己那次发不出去），再改成流式交给 `ChatCompletionService.sendRequest`。
  - 一头一尾两个监听器：排最前的按消息对象认出是哪一次请求（定稿同时发两个），排最后的才抄，好带上别的扩展的改动。
  - 回复长度只改抄下来的那份（`max_tokens` 或 `max_completion_tokens`），不动酒馆的全局设置。
  - 不经过 `generateRaw` 的 `cleanUpMessage`，和指定连接配置那条路一样，清理全靠 `finish`。
  - 文本补全接口、缺内部函数时返回 `null`，`request` 直接改用 `generateRaw`，不算重发。

`request` 什么时候自动改用非流式再发一次（只退一次，之后一直用非流式）：

| 情况 | 为什么 |
|------|--------|
| 流式回空 | 数据流里夹带的报错会被酒馆吞掉，表现就是回空；接口不理会 `stream`、直接回整段 JSON 时也是空的。非流式才看得到内容或原因 |
| `Got response status N`（502、504、52x 除外） | 可能就是接口不支持流式；流式时原因被酒馆丢了，非流式的报错更具体 |
| `SyntaxError` | 中转站的流式格式不对 |

连接中断（`network error`）和网关状态码不重发：模型多半已经在写，再发一次是白付钱。

**写到一半停住**（`STALL_MS` 3 分钟，`STALLED`）：接口写到一半断开时，酒馆服务器的 `forwardFetchResponse` 不通知浏览器（1.14.0、1.19.0 实测），流式会一直挂着，非流式则马上报错。所以正文开始后 3 分钟没有新内容就中止并报错；
还没出正文时不拦（模型可能在想）。报错措辞同样避开「超时」「过长」。

**认不出的情况**：连接正常收尾但内容缺了后半截（拿不到 finish_reason），和以前一样靠【完】和 JSON 截断识别。

### 回空自动重发一次（1.12.2）

`EMPTY_RETRIES = 1`。回空（含只有空白）就重发，还是空由 `finish` 抛 `EMPTY_REPLY`。
原因：回空不报错的话，下游把空串当「没意见 / 没变化」—— 自动写本卷曾因此把空审稿当成通过直接定稿。
`EMPTY_REPLY` 的措辞**故意不带「过滤」「超时」这类词**：自动写本卷按报错文字分类（`autopilot-logic.js` 的 `classifyError`），它要落到默认的「可重试」。
非空的失败（HTTP 报错）不在这里重试，由调用方（自动写本卷）决定。

`finish` 还拦一种情况：原文非空、清理后为空。1.22.3 起分四种：`clean.js` 的 `emptyReason` 分出 `cut` / `thinking` / `filtered`，
`textfilter.js` 的 `emptyReasonOf`（带上酒馆推理格式的分隔符）再把 `filtered` 分成 `html` / `regex`，`emptyBodyMessage` 各给一句：

| reason | 怎么认 | 提示 |
|--------|--------|------|
| `cut` | 去掉成对的思考块后，开头还有没闭合的开始标记 | 思考没写完就停了，多半撞上最大长度 N：调大、去掉要求思考的条目、或少给内容 |
| `thinking` | 思考都闭合了，后面没东西（或只剩注释、空 `<content>`） | 调大最大长度没用，去掉要求思考 / 规定格式的条目，或换模型 |
| `html` | 内置清理后有字，过完酒馆正则还有字，`stripHtml` 之后才空 | 正文整段包在卡片标签里，去掉要求卡片 / 状态栏格式的条目；关正则没用 |
| `regex` | 内置清理后有字，过完酒馆正则就空了 | 被酒馆正则清空，查正则或在设置里关掉 |

抛出的 Error 带 `emptyReason`，调用方据此决定重不重试：补档对 `cut` / `regex` / `html` 不重试（原样重发结果一样），见 `doc/continuation/continuation.md`。
只能看文字推断：几条路都只回文字，拿不到 finish_reason。
四句措辞避开 `chunking.js` 的 `TOO_LONG_RE`（「太长」「过长」「超出…长度」等）和 `classifyError` 的规则词：被认成「请求太长」补档会白白切小段重发；单测 `tests/llm-empty.test.js` 有对照。

### 超时与中止

`llm.js` **不限制等回复开头的时间**（唯一的计时是流式写到一半停住，见「流式接收」），手动弹窗里能停下的只有作者点暂停 / 停止；自动写本卷在外面自己看表（1.29.0，`autopilot.js` 的 `model()` + `createWaitClock`），到点中止传进来的 `signal`，见 `doc/lifecycle/autopilot.md`「等待都有时限」：

- `signal` 已中止时直接抛 `name === ABORT_NAME`（`'NovelWorkflowAbort'`）的错误，调用方据此区分「中止」和「失败」。
- 流式两条路都收 signal，直接断开请求。跟随当前连接的非流式：`generateRaw` 不收 signal，中止时 emit 酒馆的 `GENERATION_STOPPED`（和输入框旁停止按钮同一个事件，会顺带停掉此刻别的后台生成）。
- `untilAborted` 让界面立刻返回、不等请求真断开：老酒馆的 `sendRequest` 不认 signal，请求会在后台跑完（照样计费），但界面不陪它等。

### 附加要求只能追加（`prompt-extras.js`）

默认提示词里写着输出格式（JSON 字段、〓标记〓、章节卡字段名），插件靠它读回复；整段可改的话删掉一句格式说明就读不出来，而且在写回世界书那一刻才出错。

- 后台任务：`withSystemExtra` 接在系统说明末尾，前缀「【作者的附加要求】……和上面冲突时以这里为准；但输出格式仍严格按上面的要求……」。
- 聊天指令：`withChatExtra` 插在第一个 `\n\n【` 之前（作者要填的栏目前面），找不到就接在最后。
- `promptId` 默认等于路由 id；同一路由下有几种请求时各传各的（`buildBook` 路由下有 `digest`、`buildBook`、`continueBuild`、`borrowBuild`、`adaptDraft`……），要求才不会串。`adaptDraft`（1.21.0，替换 1.20.0 改走向的 `forkAfter`）是改写原作「从原作建立大纲」时把太长的各段大纲分组压缩，路由仍是 `buildBook`（设置里「生成作品世界书」那一项的模型）。原作加料（1.22.0）的整段、重写、自己加三种请求都走路由 `spice`、不传 `promptId`，共用附加要求 `spice`。
- 存在 `promptExtras[id]`，空串即删除。可加要求的 id 全列在 `PROMPT_GROUPS`（写作 3 条：`writeChapter`、`revise`、`outline`；开书 2 条；每章与每卷 7 条；规划、续写与改写 9 条，其中 `spice` 是 1.22.0 重做的原作加料加回的；旧加料的 `spiceRoute` / `spiceWhole` 两条 1.21.0 随功能删掉，没有再加回，用过旧版的人设置里还留着这两条的旧值，没有代码读）。

### 清理管线（`textfilter.js` + `clean.js`）

所有后台输出都在 `finish` 里清理一遍，下游拿到的都是干净正文。管线顺序（`pipeline`）：

1. `fresh`（刚从接口拿到）时先跑普通正则脚本 `applyRegex(text, {})`；
2. 「仅提示词」脚本 `{ isPrompt: true }`；
3. `cleanModelOutput`：思考标签 / 注释 / `<content>` 外壳；
4. `{ isMarkdown: true }` 的显示类脚本；
5. `stripHtml`：块级 HTML 卡片整块删（连里面的数值），其余标签只去标签留字，只认 ASCII 标签名（「<系统提示>」这类中文尖括号是正文）。

思考标签必须在显示正则和去 HTML **之前**处理：去 HTML 会把 `<think>` 标签抹掉、只留下思考内容。不走 Markdown 渲染：剧情状态里的「- 」和序号会丢。

`filterOutput` 的两个分支：
- `json: true`：只做 `cleanModelOutput`，不过正则（给正文写的替换规则可能弄坏 JSON；外壳都在花括号外，解析时本来就丢掉）。
- `markers`：清理后一个标记都不剩、而只做基础清理的版本里有标记时，退回基础版本（有的显示正则会把标记也改掉）。

正则是否生效看 `regexStatus`：`missing`（引擎没加载到）/ `disabled`（酒馆禁用了 regex 扩展）/ `off`（设置里关了 `useRegex`）/ `on`。

`cleanModelOutput(raw, extraPairs, { keepShell })`：成对标签整段删（`THINK_TAGS` = think、thinking、reasoning、thought、thoughts、思考、思维链，外加酒馆「推理格式」的前后缀）→ 只剩结束标记的删到最后一个结束标记 → 开头就是开始标记却没结束的整段清空（思考写到一半被截断）→ 去 HTML 注释 → 有 `<content>` 只取最后一个里面的内容（`keepShell` 时不剥：【定稿资料】常写在 `</content>` 后面）。

### JSON 解析（`json-repair.js`）

不用「第一个 `{` 到最后一个 `}`」：预设常在 JSON 后面附 `<状态栏>{时间:夜}</状态栏>`，最后一个 `}` 落在状态栏里，永远解析失败，建书这种大请求失败一次白付一次钱。
`readJson(response, { open })` 顺序：代码块里 → 全文按括号配对（跳过字符串里的括号，最多试 30 个开括号）→ 退回旧的首尾截取。
每个候选先 `JSON.parse`，失败再 `repairJson`（只修字符串内的原样控制字符和字符串外的尾逗号）再试。取不到抛 `'no json'`，调用方换成自己的提示。

截断（1.28.0）：某个候选开头像 JSON（`JSON_START_RE`：`{"`、`[{`、`["`），却一直到文末都没配完括号（不是括号对不上），就停止往后找，抛 `TRUNCATED_JSON`（带 `truncated: true`）。
以前会接着试它里面的开括号，拿里面第一个完整的小对象当结果：整理进总纲被截断时拿到的是 `outline` 的值，于是报「规划结果里没有总纲」；倒推被截断时报「没有给出起点的剧情状态」。
说明文字里没配上的「{时间:夜」不像 JSON 开头，不算截断，照样往后找。
调用方的 `catch` 用 `jsonFailure(error, 自己的提示)`：截断的报错原样抛，其余换成自己的提示——换掉的话作者只会原样重试，撞上同一个最大长度。
`TRUNCATED_JSON` 的措辞不能有「太长」「过长」「超出…长度」「超时」：`isTooLongError`、`classifyError` 按文字分类，这种要落到「可重试」。

`readPartialJson(response)`：和 `readJson` 一样，截断时不报错，而是退到顶层最后一个逗号、补右括号，返回 `{ value: 已写完的顶层字段, truncated: true }`；写到一半的字段整个不要；一个字段都没写完照样抛截断。
目前只有 `parsePlan` 用（总纲排在最前、最贵），用它的调用方必须告诉作者哪些部分没拿到。

### 查看模型原始输出（`raw-output.js`）

`rawOutputBox()` 返回 `{ element, place, clear, capture, hint }`：`place(状态文字元素)` 放到那一行按钮下面；每次调模型前 `clear()`；`runTask` 的 `onRaw` 传 `capture('步骤名')`（一次发几个任务的，比如收卷，各传各的名字，分段显示）；报错时 `hint(文字)` 在有原文时补一句去哪看。
`onRaw` 拿的是去思考、过正则之前的原文。加了它的弹窗：整理进总纲、收卷、新建世界书（三个框：整理定案和落修改、生成条目、拆分秘密）、续写转世界书和只借设定、轻量整理和升级、回退、重写的倒推、故事线 AI 整理、体检文风整理、查原文。
定稿（`finalize.js` 的 `data-raw`）和审稿（`review.js`）早就有自己的一份，没换。新加调模型再解析结果的弹窗，照这个加上。

### 正文回复显示为空（`blank-reply.js`，1.28.1）

正文是酒馆自己生成的，`onRaw` 管不到，作者常见的是「接口监控里有数据、对话里空白」。`watchBlankReplies` 在最后一条回复画完（`CHARACTER_MESSAGE_RENDERED`）后读页面上 `.mes_text` 的文字，空的就用 `blankReplyReason` 按酒馆存下的东西分五种，`blankReplyNotice` 给各自的办法：

| 原因 | 怎么认 | 办法 |
|------|------|------|
| `regex` | 原文有字，过「仅显示」正则（`hiddenByDisplayRegex`，`isMarkdown: true, depth: 0`）后空了 | 重新生成；常这样去查正则 |
| `html` | 原文有字，正则没藏光，页面还是空 | 没收尾的 HTML 标签或注释，点编辑删掉 |
| `parsed` | 原文空，思考块 `reasoning_type` 是 `parsed` | 核对「高级格式 → 推理」前后缀，调大长度 |
| `thinking` | 原文空，思考块来自接口 | 调大最大回复长度 |
| `empty` | 原文和思考都空 | 关流式试试；开着「去掉不完整的句子」时提这个开关 |

读不到页面（找不到 `.mes_text`）时只按原文判断，原文有字就不报，免得误报。只在绑了书或有卷数据的对话里查；作者点停止、首条消息、非最后一条不查；同一条只提示一次。只提示、不改消息。

### 截断判断（`endmark.js`）

接口不告诉插件 `finish_reason`。JSON 任务被截断会报 `TRUNCATED_JSON`（见上一节）；但按标记拆段的文本任务被截断时只是最后一段悄悄变短。
所以这类提示词末尾要求单独一行写 `【完】`（`END_RULE`），`takeEnd` 判断：标记后只允许 `TAIL_SLACK = 12` 个收尾字符（代码块、句号、空白、`*#>`）才算完整。

## 数据格式

用量存在 `settings.usage = { since, rows }`，`rows` 是扁平对象：

```
"2026-12-13|书名|archive|claude-sonnet" : [次数, 发送字数, 回复字数, 失败次数]
```

键里的 `|` 在书名、模型名里会被换成全角 `｜`；空书名记「（未绑定作品）」，空模型「（未知模型）」。`KEEP_DAYS = 90`，每记一笔就 `pruneUsage`。

## 不变量与易错点

- **后台任务一律走 `runTask`**：清理、附加要求、任务提醒、回空重发、用量记录都在这里，绕过它直接调 `generateRaw` 会全部丢掉。
- 加新任务必须在弹窗里放 `buildRoutePicker`，否则用户没地方给这一步选模型、调预设条目和回复长度（没有统一菜单）。
- `buildRoutePicker` 的 `busy()` 为真时全部禁用：生成到一半换配置，状态栏写的和实际用的会对不上。
- 传给 `runTask` 的 `promptId` 不在 `PROMPT_GROUPS` 里时（目前有 `newbook.js` 的 `wbSecrets`、`wb-check-dialog.js` 的 `wbStyle`），`getPromptExtra` 返回空串，设置里也没有入口给它加要求。
- `onRaw` 是回调而不是改返回值：改返回值会牵动所有调用方（审稿用它给作者看模型原文）。
- 用量统计里任何异常都被吞掉（`try/catch` + `console.warn`），统计出错不能影响任务本身。
- 正文用量只在**绑了作品世界书**的对话里记，且只记 `MAIN_TYPES`（normal、regenerate、swipe、continue、impersonate）；`quiet` 类型是 `generateRaw` / 别的扩展的后台请求，跳过以免和 `recordTask` 记重。
- 用量记「字数」不记 token：`generateRaw` 和连接配置两条路都拿不到接口回的 usage。弹窗里的 token 只按当前分词器数一段正文估比例。
- `settings.js` 的 `getSettings` 会顺手 `delete settings.calibration` / `autoCalibrate`（0.10.1 撤掉的功能残留）。

## 相关单测

- `tests/llm-empty.test.js`：回空重发一次、只有空白算回空、重发后还空报错、有内容不重发、`onRaw` 拿有内容的那次、`EMPTY_REPLY` 在 `classifyError` 里算可重试、指定连接配置时也重发。
- `tests/llm-stream.test.js`：默认流式与选非流式、`onProgress` / `onResend`、三种退回非流式、中断和网关错误不重发、中止、写到一半停住、`streamCurrentConnection` 抄参数（并发、扩展换掉消息、`max_completion_tokens`、做不到时返回 null）。
- `tests/json-repair.test.js`：代码块、状态栏花括号、字符串里的括号和转义、原样换行、尾逗号、取数组；截断抛 `truncated`、不拿里面的小对象、报错措辞不触发「请求太长」；`readPartialJson` 取回已写完的字段；`jsonFailure`。
- `tests/clean.test.js`：`cleanModelOutput`、`stripHtml`、无正则引擎时的 `messageText` / `tailText` / `filterOutput` / `latestChapterReply`。
- `tests/prompt-extras.test.js`：id 唯一、两种拼接位置、读写与清空、旧设置兼容。
- `tests/markers.test.js`、`tests/parser-edges.test.js`：`takeEnd`、`findMark` 优先行首。
- `tests/blank-reply.test.js`：五种原因、读不到页面不误报、提示文字、事件接线的过滤。
- `tests/usage-data.test.js`：累加、分隔符替换、补回复字数、裁剪、范围、汇总。

## 改动时要同步

- 新任务：`settings.js` `TASKS`（含 `label` / `hint` / `maxTokens`）→ `route-picker.js` `SHORT_LABELS` → 弹窗里 `buildRoutePicker` → `prompt-extras.js` `PROMPT_GROUPS` → `prompt-dialog.js` `defaultText` → `docs/使用手册.md`「模型怎么选」与「设置 › 提示词附加要求」。
- 改默认提示词的输出格式：同时改对应解析器和单测；`prompt-dialog.js` 展示的默认全文会自动跟着变。
- 改「模型」一行的交互或文案：`dialogs.js` 的 `showGuideDialog`「模型怎么选」小节、使用手册「模型怎么选」。
