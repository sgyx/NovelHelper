# 规划后续卷与整理进总纲

> 类别：planning · 更新：2026-12-28 · 状态：已实现

开书时只规划了几卷、或者后面的卷只写了粗纲，写到那里要接着往下规划。流程是：开一个**规划讨论对话**
（绑定同一本世界书）→ 和 AI 讨论后面几卷 →「整理进总纲」（通读讨论，修订总纲、新建条目、恢复退役条目、更新故事线，逐项确认后写回）→「开第 N 卷」。

世界书照原样用、不回退：它记的是写到最后一章时的事实，正是规划新卷的起点。规划只动四样东西：
总纲、新人物的静态设定（新建条目）、要回归的退役条目（恢复）、故事线表。**暗线和未揭示的真相只进总纲、不进条目**：
条目在写正文时会被关键词调出，写进去模型就会提前泄底。

## 关键文件

| 文件 | 职责 |
|------|------|
| `planning.js` | 纯逻辑：`planExtendInstructions` / `buildPlanRequest` / `parsePlan` / `applyRestore` / `planInjection` / `isRetired` / `outlineHasVolume` / `outlineVolumeRough`；导入用的 `planImportInstructions` / `buildPlanImportRequest` |
| `plan-dialog.js` | 「整理进总纲」弹窗 `showPlanExtendDialog`：两种模式（整理本对话的讨论 / 导入写好的后续卷大纲）、起点下拉、预览行、写回 |
| `outline-patch.js` | 按卷合并（`mergePlanOutline`）、丢卷检查（`lostVolumes`），见 `doc/planning/outline_patch.md` |
| `plan-import.js` | 导入模式的切卷与合并，见 `doc/planning/plan_import.md` |
| `index.js` | `openPlanNext`（开规划讨论 / 在原讨论里接着规划）、`openPlanHere`、`openPlanExtend`、`computeNext`（「下一步」里的规划后续卷 / 细化第 N 卷 / 整理进总纲 / 开第 N 卷）、`refreshStatus` 里注入 `planInjection` |
| `discussion.js` | `discussionTranscript`：按 from / to 取讨论记录（含附件） |
| `threads.js` | `mergeThreads` / `applyThreads`：故事线合并写回 |
| `lore.js` | `applyLoreChanges`：新建条目写回 |

## 流程 / 调用链

### 开规划讨论（`openPlanNext`）

```
卷对话里点「规划后续卷」（或「下一步」提示的「规划后续卷」「细化第N卷」）
  要求：不是讨论对话、有卷号；重写没合并时拦下；没收卷只提醒不拦
  ending = endingOf(最近一章回复)               ← 新对话里拿不到，先取
  doNewChat → bindBook(书, { 卷数据: {               ← 绑书和卷数据一起写、只存一次（1.27.2）
      role: 'discussion',
      continuation: { kind: 'plan', title, lastVolume: 本卷号, lastChapter: 0, ending, planned: false } } })
  nameCurrentChat(kind: 'plan', volume: 本卷号 + 1, saved)
  outlineVolumeRough(书, 本卷号 + 1) 有值 → 提示用「细化分卷」；否则普通提示

讨论对话里点（开书讨论 / 续写讨论 / 旧的规划讨论）
  continuation.kind === 'plan' 且（还没 planned，或书没写出更靠后的卷）→ 直接打开「整理进总纲」
  否则 openPlanHere：
    writtenSoFar = max(卷回顾里的最大卷号, 卷末快照的卷号)   ← 没收卷的卷不算
    弹输入框让作者确认/改卷号
    writeVolume({ ...原数据, role: 'discussion',
                  continuation: { kind: 'plan', lastVolume: written, ending, planned: false, planFrom: chat.length } })
```

### 规划讨论期间的注入

`refreshStatus` 里 `isPlanChat`（`role === 'discussion' && continuation.kind === 'plan'`）时，
`planInjection(书, lastVolume, { reused })` 用 `setExtensionPrompt(PLAN_INJECT_KEY, …, 1, 1, false, 0)` 每次请求都带上：

- 【规划后续卷】说明：以已写事实为准，推翻已写事实的想法要指出冲突；
- `reused`（有 `planFrom`）时多一段【注意】：前面是开书时的讨论，有些设想写作中改过，以世界书和总纲为准；
- 【全书总纲（原计划）】：总纲条目平时只在排纲时调出，规划时要一直看得到；
- 【故事线】：规划时最容易漏的就是没走完的支线；
- 【已退役的条目】名单：不点名的话模型不知道还有这些人可以回归。

1.10.1 修过「切到别的书的规划讨论时还带着上一本的总纲」：切换对话先撤掉注入，确认还是这个对话、读到这本书之后才补上（`planInjectChat`）。

### 整理进总纲（`showPlanExtendDialog`，讨论模式）

```
written = continuation.lastVolume
measure(): transcript = discussionTranscript(chat, { from }), earlier = from ? discussionTranscript(chat, { to: from }) : 空
点「整理」
  attached = loadAttachments()（弹窗开着时可能刚传了附件）
  oldOutline = stripOutlinePrefix(总纲条目)
  patch = Boolean(splitOutline(oldOutline))
  runTask('plan', system: planExtendInstructions(written, { earlier, patch }),
                  user: buildPlanRequest(book, transcript.text, written, earlier.text, { patch }), json: true)
  plan = parsePlan(response, book)
  outlinePatch 且总纲能切 → mergePlanOutline(oldOutline, outlinePatch, written)
  outlinePatch 但总纲切不开 → 新写的卷接在原总纲后面，标黄
  outline 是字符串（整份）→ lostVolumes(旧, 新) 有丢卷就标黄
  renderConflicts + renderRows（总纲 / 故事线 / 新建 / 恢复，各一行可勾可改）
点「写回世界书」
  总纲条目在整理后被改过 → 报错要求重新整理（outlineBefore 比对）
  fillOutlineEntry(OUTLINE_PREFIX + 框里内容) / applyLoreChanges / applyRestore / applyThreads
  saveBookData → continuation.planned = true → 提示「开第 N 卷」
```

「下一步」（`computeNext`）在规划讨论里：`planned === false` 显示「整理进总纲」，`true` 显示「开第N卷」（`openContinuationVolume`，卷号 `lastVolume + 1`，带上结尾原文）。
讨论对话之后书又写完了新卷（`written > lastVolume` 且没有未整理的讨论）→「下一步」变成「规划后续卷」。

## 核心设计（为什么这样做）

### 本次讨论从哪里算起（`planFrom`）

在开书讨论对话里接着规划时，前面那些消息是开书时的设想，有的被推翻、有的写作中改掉了。
`openPlanHere` 记下此刻消息数 `planFrom`：之后的算本次讨论（定案），之前的作为「早先的讨论」只作参考。
`planExtendInstructions` 在 `earlier` 时明确：早先讨论里已写进总纲或正文的以现状为准，没写进去的想法要在本次讨论里重新提起才算定案。

先聊完才想起点「规划后续卷」的话，刚聊的内容全落在起点之前（整理按钮是灰的）。0.13.1 起弹窗顶部有「本次讨论从这里算起」下拉：

- 候选：`startCandidates` 从后往前取最多 60 条没隐藏、有字的消息（跳过 `is_system` 和第 0 条 AI 开场白），标签「#N 作者/AI：前 28 字」；
- `planFrom` 正好不落在某条消息上时（点按钮后还没聊），单列一项「点『规划后续卷』之后（N 条）」；
- 最后一项「从对话开头算起」（值 0）；
- 改了立刻 `writeVolume` 存进 `continuation.planFrom`，下次开弹窗、状态区判断都按它。存失败只提示，这次整理照样按新起点。

新开的规划讨论对话没有 `planFrom`（`reused = false`），整段都是本次讨论，不显示这一行。
早先讨论超过 `EARLIER_LIMIT = 40000` 字时只留最后 4 万字（越靠后越接近作者最后的想法），前面加「（更早的部分省略）」。

### 总纲按卷修改而不是整份重写（patch 模式）

0.12.3 起：总纲能按卷切开时，`outline` 不再是整份新总纲，而是 `{ head, volumes, remove }`，由插件合并。
整份重写时模型会压缩、漏掉没讨论到的卷（收卷那边就把第 8 卷弄丢过）。
`planExtendInstructions` 把卷分三类交代：已写的不写、已有未写的按讨论**以原文为底稿整段改写**（不要新旧并存）、新卷接着编号。
只说「新卷追加在后面」的话，回头改第 5、6 卷时模型会留着旧版再追加一份，或者不敢动（0.11.7 起可以改写已规划未写的卷）。

### 修改还没写的卷

就是上面这条路：讨论里定了新安排 → patch 里给出那一卷的完整新写法 → `mergePlanOutline` 整段替换；
讨论改了人物选择时，提示词要求后面受影响的卷也各自给出改顺后的整段；讨论明确删掉的未写卷放进 `remove`（两卷合一）。
另一条轻量的路是开卷排纲时写【本卷主线或调整】（优先于总纲，不改总纲），见使用手册「修改还没写的卷」。
整理进总纲**不改已有人物条目**：条目里写了某人以后走向的，要作者去世界书编辑器手改。

### `outlineVolumeRough`：下一卷还只是粗纲

几百万字的书后面的卷先写范围、主线、钩子，其余「待细化」（规划提示词「分卷」就这么要求）。
1.10.2 之前收卷后只要总纲里有下一卷就提示「开下一卷」，拿几行粗纲去排章节卡。现在 `refreshStatus` 里：

```
closedHere = 本卷已收卷 && 有卷号 && （不是重写，或重写已按 change 模式合并）
noNextPlan = closedHere && !outlineHasVolume(书, 本卷 + 1)
roughNext  = closedHere && !noNextPlan ? outlineVolumeRough(书, 本卷 + 1) : null
```

`outlineVolumeRough(book, number)`：切不开或没有这一卷返回 `null`（不打扰）；这一卷除标题外的正文含「待细化」→「还有栏目写着『待细化』」；
去空白后不到 `ROUGH_CHARS = 200` 字 →「除了标题只有 N 字」。`computeNext` 里 `noNextPlan` 优先于 `roughNext`，都只在没有当前章节卡时出现，
标签分别是「规划后续卷」和「细化第N卷」，都调 `openPlanNext`。作者也可以无视直接点面板「开下一卷」。

`outlineHasVolume`：能切开时只看卷标题（正文里顺带提到「番外设想：第三卷可以写……」不算）；切不开才退回看全文有没有「第N卷」「第{中文}卷」。

### 冲突与待定

模型列出的 `conflicts` 只展示，不自动改世界书：要改已写出的事实得用「重写本卷」或「回退到第 N 章」；计划没交代清楚的回对话讨论再整理一次。

## 数据格式

### 模型输出（`parsePlan` 读的 JSON）

patch 模式：

```json
{"outline":{"head":"","volumes":[{"volume":4,"content":"## 第4卷：风起\n目标｜…"}],"remove":[6]},
 "created":[{"title":"","keywords":[""],"content":"","reason":""}],
 "restore":[{"title":"","reason":""}],
 "conflicts":[""],
 "threads":[{"name":"","type":"","people":"","arc":"","status":""}]}
```

整份模式：`"outline": "整份新总纲"`。用 `readPartialJson`（`json-repair.js`）读，容错：尾逗号、字符串里的原样换行、后面跟着别的 `{…}`；回复被截断时取回已经写完的顶层字段。

`parsePlan(response, book, { outline = true })` 的规则：

- `planPatchOf` 认按卷修改：`outline` 是非数组对象；或者模型写走样的三种（1.28.0）——`outline` 直接是卷的数组（项里有 `content`）、`head` / `volumes` 写到了最外层（这时没有 `outline` 字段）、整个对象又包成了以 `{"head"` / `{"volumes"` / `{"remove"` 开头的字符串。
  认出来 → `outlinePatch`，`outline` 字段置空；是普通字符串 → 整份；`outline: true` 时两者都没有：截断的抛 `TRUNCATED_JSON` 加「总纲还没写完」，没截断的抛「规划结果里没有总纲（模型返回的内容里找不到 outline 这一项）」。
  patch 模式下模型偶尔仍给整份字符串，调用方按整份处理并查丢卷。
- `missing`：截断但总纲已写完时，没拿到的部分（「新条目」「恢复退役条目」「冲突提醒」「故事线」，`outline: false` 时不算总纲），弹窗状态栏提醒作者；没截断是空数组。
  为什么不直接报错：1.28.0 之前截断一律报「没有总纲」（`readJson` 拿到了里面的 `outline` 值），总纲其实已经写完，重来又是一次大请求。
- `created`：title、content 都非空；和书里已有条目（含已退役的）或同批前面的重名 → 进 `ignored`；keywords 去重、去掉不足 2 字的，一个不剩时用 title。
- `restore`：可以是对象或直接写字符串；只认 `isRetired` 的条目，同一条只恢复一次；不是退役条目的进 `ignored`。
- `threads`：去掉模型给的 `progress` / `last`——规划不写进度，进度只认收卷时按实际写出来的内容。

### `isRetired`

不是常驻、有标题、不是插件自己的条目（`STATE_TITLE`、`OUTLINE_TITLE`、`RECAP_TITLE`、`SNAPSHOT_INFO_TITLE`、本书设置、故事线、`REVIEW_TITLE_RE` 卷回顾），
并且 `disable` 或带 `FULL_CONTENT_FIELD`（缩成一行时原文的备份）。本书设置、故事线也是停用条目，不排除的话会出现在「恢复退役条目」里。

### `applyRestore`

条目不在了、改名了 → 跳过「条目已不存在」；正文和整理时不一样 → 跳过「整理后被改过」。
停用的重新启用；界面上的 content 和原来不同就写进去（缩成一行的默认预填 `full`，即缩写前原文）；最后删掉 `FULL_CONTENT_FIELD`。
所有改动同步 `setWIOriginalDataValue`。

### `buildPlanRequest` 的请求体

`{ 已写到, 讨论记录, 早先的讨论?, 现有总纲, 前情提要, 当前剧情状态, 故事线表, 条目名单: [{ title, 状态: 在用 | 已停用、已缩成一行, 摘录: 前 60 字 }] }`。
patch 模式下现有总纲是 `segmentedOutline`（带〔第N卷〕标记）；缺的资料写「（没有）」。

## 不变量与易错点

- **「整理进总纲」弹窗（1.27.2）**：打开时不读书，第一次切到导入模式才读；导入框的分析和总纲对比框停手 300ms 再算（失焦、选完文件立刻算）。「起点」下拉改了只记 `fromDirty`，点「整理」时、写回时（和 `planned: true` 合成一次 `writeVolume`）、关弹窗兜底时才存 —— 以前每改一次都把整个对话上传一遍。

- **写回前比对总纲**：`outlineBefore` 是整理时读到的条目正文，写回时不一致就整体报错，免得盖掉中间的手改。故事线同理（不一致只跳过故事线）。
- **换模式清空预览**：讨论 / 导入两种模式切换时清掉结果，不然两边的结果会混着写回。
- **`planned` 只在写回成功后置 true**：它决定「下一步」是「整理进总纲」还是「开第N卷」。
- **总纲行默认勾选与否**：删了卷（`removed`）或有卷短了四成（`shrunk`）→ 标黄且默认不勾；切不开却拿到 patch、整份丢卷也标黄不勾。
- **`assertSameChat`**：所有 await 之后都要校验还在同一个对话，否则会把结果写进别的书。
- **`isRetired` 排除列表**：新加插件自己的停用条目（类似本书设置、故事线）时要加进排除，否则它会出现在退役名单和恢复里。
- **规划不写故事线进度**：`parsePlan` 主动删掉 `progress` / `last`，别「顺手」保留。

### 关掉弹窗不丢结果（1.33.0）

`kind: 'plan'`（整理进总纲、导入后续卷共用一份）和续写的 `continuePlan`，用 `dialog-results.js` 的 `createKeeper`，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。导入时没让 AI 检查的不存（没花请求）；已写到第几卷变了就作废，因为「已写完的卷不动」是按当时的卷数合并的。

## 相关单测

- `tests/planning.test.js`：`isRetired`、`planExtendInstructions`（patch 要求按卷给出）、`buildPlanRequest`（名单状态、早先讨论截断、分段标记、「（没有）」）、
  `parsePlan`（整份 / patch / 缺总纲报错 / 非 JSON / 重名 / restore 只认退役）、`applyRestore`（启用、换回原文、界面改过优先、被改过跳过）、
  `planInjection / outlineHasVolume`、`outlineVolumeRough`（待细化、太短、写全不算、切不开不判断）。
- `tests/plan-import.test.js`「全书性设定改动的去处」：整理进总纲两种模式都要求把全书性设定改动写进总纲开头。
- `tests/outline-patch.test.js` 的 `mergePlanOutline` 部分。
- 弹窗流程（起点下拉、写回）没有单测。

## 改动时要同步

- `docs/使用手册.md`「规划后续卷与修改总纲」整章（规划后续卷、整理进总纲、本次讨论从哪里算起、修改还没写的卷）和「开下一卷」末条。
- `dialogs.js` 的 `showGuideDialog`：「一卷写完」那条讲了规划后续卷、细化第 N 卷、导入后续卷大纲。改按钮名（「整理进总纲」「规划后续卷」「细化第N卷」「开第N卷」）都要改这里。
- `prompt-dialog.js` 用 `planExtendInstructions(2, { earlier: true, patch: true })` 展示「规划」任务的提示词示例，改函数签名要同步。
- `panel.js` 的 `planNext` 按钮（`mode: 'plot'`，轻量模式下隐藏）。
