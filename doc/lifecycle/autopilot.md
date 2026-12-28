# 自动写本卷

> 类别：lifecycle · 更新：2026-12-22 · 状态：已实现

按本卷大纲一章接一章地「写正文 →（审稿 → 按意见改一轮）→ 定稿」，写到指定章或本卷最后一章就停，
**不自动收卷**。给不想每章手动点四五下的作者用，手机上要能后台跑、刷新页面后能接着跑。

设计上的硬规矩（`autopilot.js` 开头注释）：

- **每一步和手动点按钮走同一套代码**：写正文发的是同一条写本章指令、走酒馆自己的 `generate`（预设、破限、
  注入照常）；审稿用 `review.js` 的 `runReview`；定稿用 `finalize.js` 的 `requestState` / `requestLore` /
  `writeFinalize`。撤销记录、隐藏旧章节和手动定稿完全一样，跑错了可以用「回退到第 N 章」退回。
- **不记「做到第几步」**：每一轮都看「对话里现在是什么样」决定下一步（下一张没定稿的卡、它有没有正文、
  审过没有）。中途停下、刷新页面、甚至手动补写了一章，再点开始都能接着跑。
- 条目**全部写入**（依据对不上正文的也写，只在运行记录里点名）；**字数不管**。

## 关键文件

| 文件 | 职责 |
|------|------|
| `autopilot-logic.js` | 纯逻辑（可在 node 里测）：运行记录格式 `RUN_KEY` / `readRun` / `emptyRun`、正文指纹 `textKey`、审稿判断 `parseVerdict` / `hasIssues` / `looksLikeReview`、`dropEchoLines`、报错分类 `classifyError` 与等待时间、`pendingStillOurs`、日志与审稿记录的追加 |
| `autopilot.js` | 驱动：`createAutopilot`（状态机循环、发送与检查、错误包装、报错提示捕获）和 `showAutopilotDialog`（设置、开始/停止、运行记录、审稿记录） |
| `index.js` | 创建实例 `createAutopilot({ buildInstruction: chapterInstruction, prepareMain, assertWritable, onChange, setProgress, isLight })`；`autopilotBusy()` 在其他操作入口拦截；`openAutopilot` |
| `review.js` / `finalize.js` / `discussion.js` | 被调用：`runReview`、`requestState` / `requestLore` / `parseStateReply` / `writeFinalize`、`revisionPrompt`。规则归各自分类 |
| `keepalive.js` / `notify.js` | 后台保活（无声音频）、跑完提醒 |
| `evidence.js` | `futureEchoes`（找出审稿意见里照抄后续章节卡的句子）、`checkEvidence`（定稿条目依据核对） |

## 流程 / 调用链

### 启动

```
面板「自动写本卷」 / 输入框上方进度按钮 → openAutopilot → showAutopilotDialog
  [开始] → autopilot.start({ until, review, maxErrors })   ← 不 await，弹窗随时可关
     validate：绑了书、assertWritable、不是讨论对话、有章节卡、没有待重排(replanFrom)、
               有下一张卡或有攒着没定稿的章、until >= 下一章、酒馆没在生成(isSendPress)
     run = { ...readRun(chatMetadata[RUN_KEY]), until, review, maxErrors: clampMaxErrors(...) }
     startKeepAlive() / prepareNotify()      ← 必须在第一个 await 之前（浏览器只认这次点击触发的播放/授权）
     controller = new AbortController()
     loop()
     finally：停保活、清进度按钮、log(原因) + saveRun({ lastStop })、toast、notifyDone（手动停/切对话不提醒）
```

### 每一轮 `step()` 的决策顺序

```
assertSameChat(target) ; assertWritable
volume = readVolume ; card = nextCard(volume) ; every = light ? 1 : finalizeEvery
waiting = light ? null : unfinalized(volume)          ← 写完未定稿的 {from,to}
stopping = !card || card.number > run.until
1. waiting && (stopping || 攒够 every 章)   → finalizeWaiting（一起定稿）
2. !card                                   → 停：「本卷章节卡都已定稿，停在收卷之前…」（轻量：「这一批写完了…」）
3. card.number > until                     → 停：「已写到第 N 章」
4. recoverPending                          ← 清理上次停在半路的发送
5. 聊天里没有第 card 章的回复               → writeStep
6. run.review 且本版正文还没「改过/审过无需改」 → reviewStep
7. light                                   → markStep（archivedThrough = 本章，记字数校准样本）
   （writeStep 写完时：开着字数自动校准、正打折扣又写得比目标短、这章还没重写过 → 折扣加 10 个点、记 `lengthRewrites`、删掉这一版，下一轮重写）
8. every > 1                               → markWrittenStep（writtenThrough = 本章，记字数校准样本）
9. 否则                                    → finalizeStep（单章定稿）
step 返回字符串 = 正常停下的原因；返回 undefined = 继续下一轮
```

各步要点：

- `writeStep`：`prepareMain(buildInstruction(volume, card))`（加「附带定稿资料」钩子、切写正文连接，切换失败抛错）
  → `sendAndCheck('write')`。
- `reviewStep`：`run.reviews[n]` 和当前正文指纹对得上就复用，否则 `runReview` 重审。回复不像审稿意见
  （`!looksLikeReview`）抛可重试错误重审；像的话 `dropEchoLines` 去掉照抄后续章节卡的行后存起来。
  判断是 `ok` 或去掉判断行后没有具体意见（`!hasIssues`）→ 记 `revised[n] = textKey(正文)`，直接去定稿；
  否则 `revisionPrompt(意见, 字数范围, 实测字数)` + 「revise」附加要求 → `sendAndCheck('revise')`，
  记 `revised[n] = textKey(改后正文)`。**只改一轮**：改后的正文已记为 revised，不会再审。
- `finalizeStep`：读书 → 剧情状态（开了「正文结尾附带剧情状态」且单章时先用 `reply.tail`）和人物条目两部分
  `Promise.allSettled` 并行 → `writeFinalize(..., hide: true, keepChapters, batchFrom)` →
  清掉这几章的 `reviews` / `revised` / `lengthRewrites`。
- `finalizeWaiting`：`chapterTexts(chat, from, to)` 按章取最后一版拼起来，`batch = { from, to }` 交给 `finalizeStep`。

### 发送一条指令 `sendAndCheck(kind, card, text)`

```
onlineStatus === 'no_connection' → 可重试错误（generate 会静默什么都不发）
baseLength = chat.length ; saveRun({ pending: { kind, chapter, baseLength, sent: sentKey(text) } })
监听 GENERATION_STOPPED（不是自己 abort 的 → interrupted）
把指令填进 #send_textarea → watch(context.generate('normal'), clock)   ← 不直接 await，见「等待都有时限」
finally：清空输入框（没发出去时指令会残留）
自己停的            → waitIdle → trimTo(baseLength) → pending=null → 抛停止
作者点了酒馆停止键  → 同上，stopReason = ST_STOP
等太久 / 点了重发    → stopGeneration → 最多等 15 秒收尾 → trimTo → 抛 timeout / resend
卡在保存对话上       → 抛普通错误停下，pending 留着
流式中途断了         → generate 不抛错、返回 undefined（正常返回正文）→ 当作报过错
checkReply 不合格或 generate 报过错 → 删掉这一步的消息 → modelError(原因, 期间的报错提示)
合格 → pending=null，返回 { reply, count }
```

`checkReply`：`latestChapterReply(context, n)` 找不到或在 `baseLength` 之前 → 「模型没有回复」；有回复时再不带章号找一次，
新回复认得出别的章号 → 「回复写成了第 X 章，不是第 N 章」，认不出章号 → 「回复开头认不出第 N 章的章号标题，看起来不是一章正文」
（1.22.3 起分开，原来是一句「可能写错了章、没写标题，或者回的是报错」）；`countChars < MIN_REPLY_CHARS (200)` → 「不像一章正文」。

### 循环与重试 `loop()`

```
while !aborted:
  try step()；成功 → errors = 0, quota = 0；返回字符串就结束
  catch:
    停止（aborted 或 STOP_NAME）→ break
    不是 RetryableError → stopReason = 「出错停止：…」→ break
    kind==='resend' → 记一条日志，不算出错，马上下一轮
    errors++ ; quota = kind==='quota' ? quota+1 : 0 ; timeouts = kind==='timeout' ? timeouts+1 : 0
    wait = quota ? (error.wait ?? 60) : retryDelay(errors)
    quota >= min(QUOTA_STRIKES, maxErrors) → 停（多半是当天额度用完）
    timeouts >= min(TIMEOUT_STRIKES, maxErrors) → 停（放弃的请求多半已计费）
    errors >= maxErrors → 停
    sleep(wait)（可被 abort 打断）
```

## 核心设计（为什么这样做）

- **错误分三类**（`classifyError`，规则按先后匹配）：
  - `fatal`：key 无效/无权限、中转站令牌无效或余额不足、地区不支持、模型名不存在、请求太长、提示词被拦截、
    每日额度用完、请求参数不对 → `modelError` 返回**普通 Error**，循环直接停，并把 `advice` 写进停止原因；
  - `quota`：429 / RESOURCE_EXHAUSTED / rate limit → 按报错里的「retry in Ns」「retryDelay: Ns」等
    （`quotaDelay`：写了就 +2 秒，没写 60 秒，最多 120 秒），连续 `QUOTA_STRIKES = 3` 次就停；
  - `retry`：过载、5xx、超时、断网、输出被过滤，以及所有认不出的 → 按 `retryDelay` 等（`min(5 × 次数, 30)` 秒）。
  - 先后顺序有意义：同一段文字里既有包装用的「status 500」又有「API key not valid」时要先认出后者。
- **为什么要捕获报错提示**（`captureToasts`）：酒馆处理 Gemini 等接口报错时，抛出来的常常只有一句
  「Got response status 500」，真正原因只在右上角 toastr 提示里。运行期间临时包一层 `toastr.error`，把这段时间
  弹出的提示也拿去分类。多个并行请求共用一个钩子，最后一个结束才还原。
- **除了模型请求以外的错误一律直接停**：`model()` 只包住 `runReview` / `requestState` / `requestLore`；
  `sendAndCheck` 自己抛可重试错误。世界书读写失败、切了对话、剧情状态被别处改过、`writeFinalize` 报的错等
  都是普通 Error → 停。其中「定稿已写进世界书、本卷进度没保存上」（`!result.volumeSaved`）必须停：
  再跑一轮会把同一章重新定稿一遍，变化叠两次。
- **等待都有时限**（1.29.0）：浏览器和酒馆服务器之间的连接可能悄悄断掉，模型写完了、接口后台也显示返回了，
  酒馆的 `fetch` 却永远没有结果。插件看不到接口那一头，只能按多久没动静判断（`createWaitClock`，每 2 秒看一次表）：
  - 等回复：`autopilotWaitMinutes`（默认 10 分钟）→ `timeout`。流式每来一次字重新计时；非流式按总时长算。
    审稿、定稿从 1.30.0 起默认也是流式，靠 `model()` 给的 `onProgress` 续时，没传给 `runTask` 的话写得久会被误判。
  - 正文收全（`MESSAGE_RECEIVED`）后等别的扩展：`SETTLE_MS` 3 分钟 → `settled`，当作写完接着走。
  - 扩展都处理完（`CHARACTER_MESSAGE_RENDERED` 排最后的监听器）、只剩保存：`SAVE_MS` 5 分钟 → `save`，**停下不继续**：
    酒馆的 `isChatSaving` 没放开时，后面的保存会被它静默跳过，接着定稿就成了世界书写了、进度没存，刷新后同一章定稿两遍。
  - 看表间隔超过 30 秒说明页面被冻结过，醒来再宽限 30 秒，免得把正要到的回复判成超时。
  - `GENERATION_STARTED`（非 quiet）会重置：工具调用、自动重新生成时前一条不算写完。
- **放弃的请求必须真的中止**：`model(name, call)` 每次给 `call` 一个自己的 `signal`。不中止的话死连接一直占着名额，
  浏览器对同一网站最多开 6 个，攒满后面全发不出去。跟随当前连接又选了非流式的请求靠发 `GENERATION_STOPPED` 中止，会连带停掉
  并行的另一项，它按出错重试，已拿到的那半留在 `finalizeCache`。
- **「重发这一步」不算出错**：`resend()` 逐个调用 `waits` 里的叫停函数，由表决定是重发（没收到回复）、跳过收尾（正文已收全）
  还是不理会（正在存对话）。出错后的间隔也登记在 `waits`，点它就立刻重试。
- **酒馆自己的保存、写世界书、切连接用 `within()` 限 5 分钟**，到点抛普通错误停下，不重试（不知道服务器写成了没有）。
  停下时最后那次 `saveRun` 只等 20 秒，不然提醒要再过几分钟才弹。
- **`runTask` 自己重发的要写进运行记录**（1.30.0）：回空重发、改用非流式重发走 `onResend`，记录前面带 `model()` 的 `name`（审稿 / 剧情状态 / 人物条目）。不写的话作者只会看到接口后台多了请求。
- **流式断线酒馆不抛错**：`StreamingProcessor.generate` 把网络错误吞掉，只在控制台打印，`generate` 返回 `undefined`。
  1.29.0 前半截正文只要过了 200 字、开头有章号就会被定稿（1.10.1 只处理了会抛错的情况）。
  1.33.1 起运行记录写明断的原因：`captureConsoleError` 在生成期间接住酒馆打印的错误，收到 `MESSAGE_RECEIVED` 那一刻取
  （酒馆打印完紧接着就发它，晚了会被别的扩展的报错盖掉），`streamBreakReason` 翻译成人话并附原文，原文还会参与 `classifyError`。
- **接口那头异常断开时浏览器不知道**：酒馆服务器转发流式时，上游没正常收尾就断开，它不结束给浏览器的响应（1.14.0、1.19.0 用假接口实测，
  首字前后断开都一样），页面一直不出字，也没有错误可记，只能等到 `autopilotWaitMinutes` 或作者点重发。没有把首字前的时限调短：有的模型先想好几分钟。
  根源是酒馆服务端（src 目录下的 util.js）的 `forwardFetchResponse` 只接了 `end` 没接 `error`；在 `from.body.pipe(to)` 后面加
  `from.body.on('error', () => to.destroy())`，浏览器会马上收到网络错误（两个版本都用原函数对比过）。这是酒馆服务端的事，插件改不了。
- **接口刚出几个字就正常收尾，酒馆当成写完**：没有任何错误，只会落到「认不出章号」或「只有 N 字」。`describeReply` 把实际收到的内容写进记录；
  它附在 `modelError` 的分类之后，不能并进参与 `classifyError` 的文字，正文里的「令牌过期」会被判成 fatal。
- **审稿结果和正文绑定**（`textKey`，FNV-1a，格式 `长度:hash36`）：回退、手动重新生成、swipe 之后正文换了，
  旧意见不能拿去改新正文。`reviewFits` / `revisedFits` 对没记指纹的旧数据（`hash` 缺失 / 记的是 `true`）照旧认。
- **回空与「不像审稿」**：所有后台任务回空由 `llm.js` 自动重发一次，仍空则抛 `EMPTY_REPLY`，在这里被分类为
  `retry`。审稿回复既没有总体判断、也没列出问题（「好的」、半句话）时 `looksLikeReview` 为假 → 可重试错误重审，
  不能当成「没有要改的」直接定稿（CHANGELOG 1.12.2：原来空意见会被判成无需修改，这章没审就定稿了）。
- **照抄后续章节卡的意见直接删**：手动审稿会弹框让作者删；自动时没人看，`dropEchoLines` 删掉含
  `futureEchoes` 命中句的行（`normalizeForMatch` 后子串匹配），免得把后面的剧情交给写作模型。
- **失败就整步撤掉重来**：不合格的回复连同这一步发的指令一起删（`trimTo`，最多删 20 条），下一轮从头重发，
  不在半截上接着补。生成报过错时即使已有带章号、过 200 字的半截也删（CHANGELOG 1.10.1）。
- **作者点了酒馆的停止键也要停**：监听 `GENERATION_STOPPED`，不是自己 abort 引起的就记 `interrupted`，
  删掉半截并停下；否则半截正文开头有章号、过了 200 字，会被当成完整一章审稿、定稿。
- **`pending` 只在确定是自己留下的才删**（`pendingStillOurs`）：页面被杀后 `pending` 会留着，之后作者可能
  手动写了、定稿了好几章（旧章还被隐藏了）。要求：`baseLength` 处是用户消息且 `sentKey` 对得上、后面最多一条
  回复、中间没有隐藏消息（`is_system`）。对不上就一条都不删，只记一条日志（CHANGELOG 1.9.3「自动写本卷误删已定稿的章节」）。
  另外 `recoverPending` 只在「消息变多了且第 N 章回复不合格」时才考虑删；合格的回复保留下来继续用。
- **定稿两部分一成一败只补失败的那部分**：`finalizeCache` 以 `JSON.stringify([章号, 正文, 旧剧情状态])` 为键，
  正文或旧状态变了缓存作废。
- **运行记录能不存就不存**（1.27.2）：`stageRun` 只改内存和对话元数据，跟紧接着必然发生的那次保存一起落盘。发指令前的 `pending` 靠酒馆发用户消息时自己那次保存（1.14、1.19 的 `sendMessageAsUser` 都会存）；成功后清 `pending`、审稿记录、定稿前清审稿记录都只改内存，分别跟着存 revised、`writeFinalize` 那次保存走；写短重写、轻量记为写完和卷数据合成一次。失败、停下的分支照旧马上存。刷新页面落在中间时磁盘上可能还留着 `pending`：`recoverPending` 先 `checkReply`，合格就只清记录。一章下来插件自己的整对话保存从约 10 次降到 2～3 次
- **运行日志只改内存**（`log`），跟下一次 `saveRun` 一起存：每次 `saveMetadata` 都要上传整个聊天，一章记十来条
  日志的话卷写到后半手机上每章要传几十 MB。停下时 `lastStop` 那次保存会带上全部日志。
- **运行记录为什么单独一个元数据键**：`RUN_KEY = 'novel_writing_workflow_autopilot'`，不放进本卷数据
  （`VOLUME_KEY`）。回退、重写会整份复制或改写本卷数据，运行记录不该跟着走。
- **切走对话就停，且不往别的对话里写**：`CHAT_CHANGED` 时 `target.chatId` 对不上就 `stop(SWITCH_STOP)`；
  `saveRun` 和 `trimTo` 都先确认当前对话还是 `target`，否则不写、不删（留下的半截由 `pending` 记着，回来再开始时清理）。
- **运行期间拦住其他操作**：`index.js` 的 `autopilotBusy()` 拦手动插指令、定稿、审稿、收卷、回退、重写、整理进总纲、
  本卷大纲、故事线、本书设置、世界书体检等（两边同时往对话里发消息、写世界书会互相打乱）。查原文弹窗的
  「插进输入框」也被拦（自动写作正用着输入框）。
- **轻量模式**：`isLight()` 为真时不定稿，`markStep` 直接推进 `archivedThrough`，写完这一批就停。

## 数据格式

### 运行记录 `chatMetadata[RUN_KEY]`

```js
{
  until: 30,                // 写到第几章
  review: true,             // 每章先审稿；readRun 里只有明确 false 才关
  maxErrors: 10,            // start() 写入；readRun 不读它，每次开始按弹窗值覆盖
  pending: { kind: 'write' | 'revise', chapter, baseLength, sent },  // 正在进行的发送；sent = sentKey(指令)
  reviews: { '12': { text, verdict, dropped, hash, at } },           // 处理后的意见，hash = textKey(审的正文)
  revised: { '12': '3870:1x9k2a' },                                  // textKey(已改/无需改的正文)；旧数据可能是 true
  log: [{ at, text, tone: '' | 'warn', chapter }],                   // 最多 LOG_LIMIT = 300 条
  reviewLog: [{ at, chapter, verdict, sent, raw, dropped }],         // 最多 REVIEW_LOG_LIMIT = 10 条；raw 截到 30000 字并注明
  lastStop: { reason, at },
}
```

`readRun` 对每个字段做类型检查，坏了逐个退回默认；`pending` 必须是对象且 `baseLength` 为整数才认。

### 审稿总体判断 `parseVerdict`

只看去空行后的**最后三行**，依次匹配：含「需要重写」→ `rewrite`；含「小改」→ `minor`；含「可以定稿」→ `ok`；
否则 `unknown`。正文中间的「需要重写这一段」不算；「小改后定稿」按 `minor`（先于「可以定稿」判断）。
`VERDICT_LABELS = { ok: '可以定稿', minor: '小改后定稿', rewrite: '需要重写', unknown: '没写总体判断' }`。

`hasIssues`：去掉含「总体判断 / 可以定稿 / 小改后定稿 / 需要重写」的行后，剩余非空白字符 ≥ 10 才算有具体意见。

### 常量

| 常量 | 值 | 用途 |
|------|----|------|
| `MAX_ERRORS` | 10 | 默认连续出错次数上限 |
| `MAX_ERRORS_RANGE` | `[1, 50]` | 弹窗可填范围，`clampMaxErrors` 夹取，认不出用默认 |
| `QUOTA_STRIKES` | 3 | 连续限流几次停 |
| `WAIT_MINUTES` / `WAIT_MINUTES_RANGE` | 10 / `[2, 60]` | 一次请求最多等几分钟没有动静，`clampWaitMinutes` 夹取 |
| `TIMEOUT_STRIKES` | 3 | 连续等太久几次停 |
| `SETTLE_MS` / `SAVE_MS` | 3 分钟 / 5 分钟 | 正文收全后等别的扩展 / 等酒馆保存、写世界书、切连接 |
| `MIN_REPLY_CHARS` | 200 | 短于此不算一章正文（不是字数控制） |
| `LOG_LIMIT` / `REVIEW_LOG_LIMIT` / `REVIEW_RAW_LIMIT` | 300 / 10 / 30000 | 记录上限 |
| `waitIdle` | 最多 75 × 200ms | 停止生成后等酒馆解锁再删消息 |

### 设置项（`getSettings(context)`，跨对话记住）

`autoReview`（审稿开关）、`autopilotKeepAlive`、`autopilotNotify`、`autopilotMaxErrors`、`autopilotWaitMinutes`。前三项缺省视为开（`!== false`）。

### 停止原因

`MANUAL_STOP = '已手动停止'`、`SWITCH_STOP = '切换了对话，已停止'`、`ST_STOP = '在酒馆里点了停止生成，自动写作也停下了'`
三种属于 `USER_STOPS`，不发跑完提醒。进度按钮文字：`自动 第${n}/${until}章·${阶段}`。

## 不变量与易错点

- **「能不能接着跑」全靠 step() 每轮重新读对话和卷数据**。不要加「当前步骤」之类的内存状态来决定下一步，
  否则刷新页面/手动补写后会走错。
- 新增一种模型调用时，必须包在 `model(own => …)` 里、把 `own` 当 `signal` 传给请求，否则它的报错不会被分类，一律变成「出错停止」。反过来，
  非模型错误不要包进 `model()`，否则世界书读写失败会被无限重试。
- 新增要审稿/改稿判定的地方都要和 `textKey(正文)` 绑定；定稿后必须清掉这几章的 `reviews` / `revised`
  （以后回退到这章重写，新写的那版要重新审）。
- `pendingStillOurs` 的三个条件（指令指纹、尾部 ≤ 2 条、无隐藏消息）一个都不能放宽，否则会误删已定稿正文。
  （`tests/autopilot-logic.test.js`「pendingStillOurs」）
- 失败路径都要 `waitIdle()` 再 `trimTo()`：酒馆停止生成后要过一会儿才解锁，没解锁就删消息/发下一条会被拒。
- `startKeepAlive()` / `prepareNotify()` 不能挪到任何 `await` 之后。
- `classifyError` 的规则顺序：fatal 在前、quota 次之、retry 最后；新加 fatal 规则不要用会命中包装文字
  （「status 500」）的宽泛正则。（`tests/autopilot-logic.test.js`「报错分类」）
- `parseVerdict` 只看最后三行、「小改」先于「可以定稿」（`tests/autopilot-logic.test.js`「parseVerdict」）。
- `looksLikeReview` 为假必须重审而不是定稿（`tests/llm-empty.test.js`）。
- `log()` 不落盘：任何「停下」路径都必须经过 `start()` 的 finally（那里 `saveRun({ lastStop })` 才把日志写下去）。

## 相关单测

- `tests/autopilot-logic.test.js`：`readRun`（默认值、类型回退、日志截断）、`appendLog`、`parseVerdict`、
  `dropEchoLines`、`hasIssues`、`retryDelay`、`classifyError`（fatal / 包装后的真实原因 / quota 与 `quotaDelay` /
  retry）、`clampMaxErrors`、`clampWaitMinutes`、`createWaitClock`（超时、流式续时、卡在扩展 / 保存、冻结后醒来、点重发）、`textKey` / `reviewFits` / `revisedFits`、`pendingStillOurs`、`appendReviewLog`（上限与截断）。
- `tests/llm-empty.test.js`：回空分类为可重试、`looksLikeReview`。
- `tests/finalize-batch.test.js`：攒章定稿与撤销记录（自动写作的 `finalizeWaiting` 依赖同一套）。
- `autopilot.js` 的驱动部分（`createAutopilot`、`sendAndCheck`、`step`）**没有单测**，改动后只能在酒馆里实跑验证。
  测「接口返回了、浏览器收不到」：在浏览器和酒馆之间放一个转发代理，对生成请求读完上游但不回给浏览器；测试副本里把几个时限改成十几秒。

## 改动时要同步

- `docs/使用手册.md`「自动写本卷」整节（出错处理列表要和 `ERROR_RULES` 一致、后台保活、跑完提醒、停止与继续）。
- `dialogs.js` 的 `showGuideDialog`「自动写本卷」一段（提到回空、审稿不像意见自动重试、重试次数可设）。
- `showAutopilotDialog` 里的三段说明文字（重试规则、fatal 列表）和 `panel.js` 里 `autopilot` 按钮的 `desc`
  （写着「连续 10 次停」，改 `MAX_ERRORS` 要改它）。
- 改审稿判断格式要和 `review.js` 的提示词（要求最后一行写总体判断）一致。
- 改 `writeFinalize` 的返回字段（`volumeSaved`、`report`、`skipped`）要同步 `finalizeStep`。
