# 轻量模式

> 类别：light · 更新：2026-12-28 · 状态：已实现（1.5.0 加入）

为某个爽点、某类场面写的书：剧情只是把看点串起来，走一步看一步，看够了随时停。
它和剧情模式（总纲 → 每卷排纲 → 每章定稿 → 收卷 → 规划后续卷）是**两套流程、两套提示词**，而不是同一套里加开关：
剧情书要长期连贯、因果、伏笔；这类书要看点的浓度和新鲜感，逻辑够用就行。一条提示词里写「主线弱时如何、否则如何」，模型两边各取一半，两类书都写不好。

这类书最容易写坏的是**重复**（花样用完，每场都差不多）和**人设崩**，所以世界书里多两样：
常驻的「人设」条目（每章都带），和停用的「〔看点〕」条目（想看的清单 + 已经用过的花样，排每一批时带上）。
不逐章定稿、不收卷、不规划后续卷；想认真写下去可以「升级成剧情模式」。

## 关键文件

| 文件 | 职责 |
|------|------|
| `light.js` | 纯逻辑：常量、〔看点〕读写（`parseLooks` / `formatLooks` / `applyLooks` / `markWants`）、`lightStage`、`lightBookEntries`、`batchPrompt`、`tidyInstructions` / `parseTidy`、`batchChapters`、`markDoneTarget`、`LIGHT_REVIEW_INSTRUCTIONS`、`UPGRADE_INSTRUCTIONS` |
| `light-dialogs.js` | 弹窗：`showLightBookDialog`（轻量开书）、`showTidyDialog`（整理并排下一批）、`showLooksDialog`（看点）、`showUpgradeDialog`（升级成剧情模式）、`showMarkDoneDialog`（记为写完的确认）、`assertFreshChat` |
| `index.js` | `isLightChat`、`lightNext`（「下一步」）、`markDone` / `markAndWrite` / `markAndTidy`、`markDoneManual` + `addChapterHeading`（面板「记为写完」）、`arrangeBatch`、`openTidy`、`openNextSegment` → `openVolumeChat({ light: true })`、`openLightBook` |
| `book-rules.js` | 本书设置的【模式】栏：`isLight(rules)` 即 `mode === '轻量'`；剧情书不写这一行 |
| `volume.js` | 本卷数据里的 `light` / `tidiedThrough` / `startedThrough` / `replanFrom`；`injectionText` 里轻量的进度说法 |
| `review.js` | 轻量书审稿换 `LIGHT_REVIEW_INSTRUCTIONS`，请求带「已用的花样」 |
| `autopilot.js` | `isLight()` 时一章一记、写完这一批就停 |
| `panel.js` | 按 `mode: 'light' / 'plot'` 显示按钮，`lightLabel` 换名 |
| `chatname.js` | `kind: 'segment'` → 对话名「书名 第N段」 |

## 两个「轻量」标记：书级和对话级

- **书级（决定走哪套流程）**：本书设置条目里的 `【模式】轻量`。`refreshStatus` 读到本书设置后 `lightBook = isLight(bookRules) ? rulesBook : ''`，
  `isLightChat()` = 对话绑定的作品书（`baseBookName`）等于 `lightBook`。面板按钮、`computeNext` 走 `lightNext`、审稿、自动写作都看这个。
- **对话级（只影响显示和注入措辞）**：`readVolume(...).light === true`。状态区写「第N段」而不是「第N卷」；
  `injectionText` 不写卷号、进度说「已写到第N章」而不是「已定稿至第N章」；保存章节卡的提示用「这一批」。

`formatRules` 里 mode 是 `optional` 栏，空时不输出，所以剧情书的本书设置里没有【模式】一行；`parseRules` 只接受合法取值（`【模式】随便` 不算轻量）。

## 流程 / 调用链

### 轻量开书（`showLightBookDialog`）

```
新对话 → 面板「开新书」→ 选「轻量开书」
  assertFreshChat：对话已绑书、有卷号 / 章节卡 / continuation / borrowed / draft / fromBook / role 任一 → 拦下
  填：书名、每章字数（可空）、人设、想看的（必填）、文风要求（可空）
  「建好并开始」
    spec = lightBookEntries({ persona, wants, style, words })
    entries = [人设(常驻), 本书设置(停用, formatRules(spec.rules)), 〔看点〕(停用, formatLooks(spec.looks))]
    createNovelBook(…, entries, { base })     ← base：用现成世界书开书时体检好的副本，见 wb_check.md
    bindBook → writeVolume({ ...emptyVolume(), volume: 1, light: true })
    nameCurrentChat(kind: 'segment', volume: 1)   → 「书名 第1段」
```

不经过讨论和整理定案，没有总纲和分卷，当前对话就是第一段。人设是常驻条目且在 `BUDGET_EXEMPT_TITLES` 里（建书时设 `ignoreBudget: true`），不会被酒馆的世界书预算挤掉。

### 一批一批地写（`lightNext` / `lightStage`）

```
lightStage(volume, { replyChapter, batchFrom, segmentChapters = SEGMENT_CHAPTERS })
  card = nextCard(volume)
  有 card：
    最近一条正文回复不是这章          → 'write'         「写第N章」
    是这章、后面还有卡                → 'markAndWrite'  「写第N+1章」（先 markDone(N)）
    是这章、这是这批最后一张          → 'markAndTidy'   「整理并排下一批」（先 markDone(N)）
  没 card：
    archivedThrough > tidiedThrough    → 'tidy'          「整理并排下一批」
    batchFrom === archivedThrough + 1  → 'saveBatch'     「保存这批章节卡」
    archivedThrough - startedThrough >= 30 → 'newSegment' 「开新对话接着写」
    否则                               → 'arrange'       「排一批」
```

- `replyChapter`：`latestChapterReply(context)?.number`；`batchFrom`：`volume.replanFrom` 且 `findReplanReply` 找到第一张卡正好是这一章的排卡回复。
- **写完一章不用定稿**：`markDone(n)` 只把 `archivedThrough` 推到 n 并重设注入。进度只靠这一步往前走——点「写下一章」时顺手把刚写的那章记为写完，想改这一章要先改好再点。
- `arrangeBatch`：先 `fillIn` 弹窗填【接下来想看什么】（取消就不记 `replanFrom`、不插），`from = archivedThrough + 1`，`batchPrompt({ from, count: BATCH_SIZE, looks, position: positionText(rules), plan: rules.plan })`，
  写 `replanFrom = from`（借用剧情模式「回退后重排」的机制：保存章节卡时按章号合并，前面写完的卡留着，`dialogs.js` 的 `mergeCards`），再 `insertMain`。
  这一批还有没写的卡时提醒「保存新排的卡时会换掉它们」。
- 定稿归档按钮在轻量书里点了只提示「轻量模式不用逐章定稿」。

### 手动记为写完（`markDoneManual`，1.22.1）

回复开头认不出章号时 `replyChapter` 不等于卡号，`lightStage` 一直是 'write'，进度推不动（轻量模式没有定稿可以按章号推）。面板「记为写完」（`mode: 'light'`）：

```
card = nextCard(volume)；没卡 → 提示整理 / 排一批
target = markDoneTarget(chat, card.number, messageText)
  有开头认得出是这一章的回复 → matches，直接 markDone
  否则取最近一条 AI 回复（跳过用户、is_system、作废、排卡回复）→ showMarkDoneDialog（预览前 300 字，默认勾「补上标题」）
    确认 → assertWritingChat → addChapterHeading：
      消息对象和 mes 都还是弹窗前那份（弹窗开着时删、滑、改过就报错不改）
      withChapterHeading(mes, chapterLabel) → 按 messageText 再认一遍，不等于卡号就报错不改（正则把开头改掉了）
      改 mes 和当前 swipe → updateMessageBlock → saveChat
    → markDone(card.number)
```

补标题是改消息本身：`batchChapters`（整理）、导出、查原文、字数样本都从正文认章，只推进度的话这一章在这些地方还是找不到。不勾补标题也能记，代价是整理时缺这一章。
`lightNext` 的 'write' 说明里提到这个按钮。

### 整理并排下一批（`showTidyDialog`）

```
from = tidiedThrough + 1, to = archivedThrough
「整理」
  chapters = batchChapters(chat, from, to, leadingChapter, messageText)   ← 同一章取最后一版
  找不到正文 → 报错，提示可以跳过
  runTask('archive', promptId: 'archive', system: tidyInstructions(stateLimit),
          user: { 人设, 旧的剧情状态, 看点清单, 已用的花样, 本批正文 })
  parseTidy → { state, used, fulfilled }；没有【剧情状态】就报错
  预览：剧情状态（展开）、和旧的对比（折叠）、看点记录（折叠）、「想看清单里勾掉：…」
「写回并排下一批」
  updateState(剧情状态条目 = stateContent(to, 框里内容))
  applyLooks({ wants: markWants(现在的清单, fulfilled).wants, used: 框里内容 })
  saveBookData → hideChatMessageRange（保留最近 keepChapters 章可见）
  finish：tidiedThrough = max(to, 原值) → arrangeBatch()
「跳过，直接排下一批」→ 同样 finish（tidiedThrough 前移），不改世界书
```

整理失败或被拒也能跳过：不能因为后台整理被拒就写不下去。整理用 `archive` 任务的模型路由。

### 开新对话接着写（`openNextSegment`）

`openVolumeChat({ first: false, light: true })`：新对话卷号 = 段号 + 1，`archivedThrough` / `startedThrough` = 上一段的 `archivedThrough`（章号接着数），
`tidiedThrough` 继承，`previousEnding` 带上最后一章结尾，对话名「书名 第N段」。**轻量模式不存起点快照**（没有回退和重写）。
最后几章没整理就换对话只提醒不拦。

### 升级成剧情模式（`showUpgradeDialog`）

```
runTask('buildBook', system: UPGRADE_INSTRUCTIONS,
        user: { 书名, 已写到: 第{archivedThrough}章, 人设, 剧情状态, 看点清单, 已用的花样, 本书设置 }, json: true)
→ { outline, lore: [{title, keywords, content}], threads: [...], focus }
预览：总纲（可改）、人物条目（可改，「【人物名】\n关键词\n内容」块）、故事线（只读）
「确认升级」
  总纲条目 = OUTLINE_PREFIX + 框里内容（不能为空）
  人物条目按块解析 → applyLoreChanges（create）
  threads → mergeThreads([], …) → applyThreads
  applyRules({ ...rules, mode: '', focus: rules.focus || 生成的 focus })   ← 书从此是剧情模式
  writeVolume(upgradedVolume(当前本卷数据))  → { …, light: false, volume: 1 }   ← 到目前为止所有段合起来算第 1 卷
```

`UPGRADE_INSTRUCTIONS` 要求总纲开头写全书主线（没定的写「待定」），只写一卷「## 第1卷：卷名」概括已写部分并注明「已写完（第1～N章）」，
最后一行「第1卷之后：待定」，**不替作者规划后面的卷**。之后按剧情模式：当前对话收第 1 卷，再规划后续卷（从第 2 卷起）。人设、看点、已写正文都留着。

**卷号为什么改成 1**（1.12.5）：轻量模式的卷号就是段号，写到第 3 段时是 3。以前升级只改 `light`，总纲里只有「第1卷」，
收卷弹窗却默认收第 3 卷（总纲里找不到），「下一步」查 `outlineHasVolume(4)`，规划后续卷也从第 4 卷算起。
现在 `upgradedVolume` 把当前对话的卷号改成 1；章号、`startedThrough` / `archivedThrough` 不动（前几段的正文在别的对话里，
这个对话只管自己写的那几章，收卷的摘要也只覆盖这一段，作者可以在收卷弹窗里补）。对话名「书名 第N段」不改
（`nameCurrentChat` 只给默认时间戳名的对话改名）。测试：`tests/light.test.js`「升级成剧情模式后的卷号」。

## 数据格式

### 〔看点〕条目（停用，`LOOKS_TITLE = '〔看点〕'`）

```
【想看】
- [ ] 下雨天共撑一把伞
- [x] 他第一次发现她在偷偷关注自己

【已用】
雨天/共伞：2 次，最近第 12 章……
```

- `parseLooks`：`【想看】` 下每行一条；`WANT_RE = /^\s*[-*•]?\s*\[([ xX✓√])\]\s*(.+)$/` 认勾选框，`x X ✓ √` 算写过；没勾选框的行也算一条（去掉 `-*•`、数字、`.、` 前缀），作者手写常省掉。
  `【已用】` 下所有行原样拼成 `used`。
- `formatLooks` 统一写成 `- [x] / - [ ]`；`parseLooks(formatLooks(x))` 往返不变（测试守着）。
- `applyLooks`：已有条目就改 content 并保证 `disable = true`；没有就建，`constant: false, disable: true, key: []`。返回 `'created' | 'updated' | 'unchanged'`。
- `wantsFromText(text, previous)`：看点弹窗的文本框一行一条；带勾选框的按框，不带的沿用旧清单里同名条目的勾，新的是没写过。

### 「人物现状」与「用过的花样」

- **人物现状**在剧情状态条目里（`STATE_TITLE`，常驻）。`tidyInstructions` 要求四栏：故事至今 / 人物现状 / 关系进度 / 此刻，字数上限 `stateLimit`。
  写回内容是 `stateContent(chapter, body)` = `当前剧情状态｜截至第N章\n…`，模型自己写了标题行会先去掉（不重复）。
- **用过的花样**是〔看点〕的【已用】。`tidyInstructions` 要求 600 字以内、按类别归并（每类用过几次、最近一次第几章、具体花样），旧的不丢、太长合并相近的。
  它在两处被用：`batchPrompt` 的【已用的花样】（要求拉开）和轻量审稿的「已用的花样」字段（查换汤不换药）。

### 整理回复（`parseTidy`）

三个标记 `【剧情状态】【看点记录】【这批写到的想看】`，按 `findMark`（只认行首标记）切段，先去掉代码块围栏。
第三段每行去掉列表前缀，「无」「没有」（可带句号）不算。缺哪段就是空字符串。回复要以【完】结尾，没有就提示可能被截断（`takeEnd`）。

### `markWants(wants, fulfilled)`

按**文字互相包含**对上清单（模型常改写一两个字，完全相等对不上）：`line.includes(item.text) || item.text.includes(line)`。已勾的不动。

### 排一批的指令（`batchPrompt`）

开头说明「没有总纲，按作者写的『接下来想看什么』和看点清单来排」；要求和【已用的花样】拉开、不要连续两章同一类看点、看点前先铺期待、在「重场」标字数、人物言行以【人设】为准。
可选块：【本书定位】、【作者的排章要求】（`rules.plan`）、【清单里已经写过的】、【每章字数】。卡片格式固定：

```
第{from}章｜章名
承接｜
必达｜本章的看点和必须发生的事
重场｜逐个写出重场，标注约多少字
字数｜
收章｜
```

最后一行是空位 `【接下来想看什么】\n`，作者在下面写一句再发；不写就从清单里挑没写的。

## 核心设计（为什么这样做）

- `BATCH_SIZE = 4`：太少要频繁停下来排，太多后面几章的安排离实际写出来的越来越远。
- `SEGMENT_CHAPTERS = 30`：定稿会隐藏旧章节，但看点、整理结果和排卡回复还是越积越多，写满换对话。
- 轻量审稿（`LIGHT_REVIEW_INSTRUCTIONS`）只查看点写没写足（有没有铺垫）、和已用花样是否重复、人设称呼、硬伤；**不查**剧情逻辑、主线推进、冲突够不够。
- 自动写本卷：`every = 1`，不攒章定稿；有审稿时先审再 `markStep`；没卡了停在「整理并排下一批」之前。
- 面板：`mode: 'plot'` 的按钮（故事线、开卷排纲、定稿归档、收卷、开下一卷、规划后续卷、回退、重写）在轻量书里隐藏；`mode: 'light'` 的（看点、升级成剧情模式、排一批、记为写完、整理并排下一批、开新对话接着写）只在轻量书里显示；
  `lightLabel`：「本卷大纲」→「章节卡」、「导出本卷 txt」→「导出本段 txt」。
- 规划提示词：段对话有卷号，`promptSetFor` 返回 `null`，不显示。

## 不变量与易错点

- **进度靠 `markDone`**：没有定稿，`archivedThrough` 只在「写下一章 / 整理」时前移。改 `lightStage` 判断顺序会让「下一步」卡死或跳步，测试「写 → 写好一章点下一章 → 最后一章写好去整理」「写完没整理 → 整理；整理过 → 排一批；排好没存 → 保存」「写满了先换对话」守着。
- **`tidiedThrough` 跳过也前移**：跳过整理等于承认剧情状态停在旧处，`lightStage` 才不会一直卡在 'tidy'。
- **〔看点〕必须停用**：它不是给写正文用的，`applyLooks` 每次写都强制 `disable = true`。
- **`arrangeBatch` 读世界书后要校验对话没切走**（`assertWritingChat`），并且按「现在的」本卷数据只改 `replanFrom`，否则会整份覆盖别的对话的本卷数据。
- **`markWants` 是宽匹配**：模型在【这批写到的想看】里写了很短的一行（比如两个字），会把所有包含这两个字的想看都勾掉。
- **升级只改当前对话的 `light` 和卷号**：`applyRules` 把书级 mode 清空后整本书都按剧情模式走，但之前各段对话里的 `volume.light` 仍是 `true`、卷号仍是段号（只影响显示措辞）。当前对话的卷号改成 1（`upgradedVolume`），别改回「卷号 = 段号」。
- **轻量开书只能在新对话里**：`assertFreshChat` 的条件和 `index.js` 里「用现成世界书开书」重新体检的放行条件要一致。

### 关掉弹窗不丢结果（1.33.0）

整理并排下一批（`tidy`）和升级成剧情模式（`upgrade`）用 `dialog-results.js` 的 `createKeeper`，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。整理的章号范围变了，或者剧情状态、已用的花样后来改过，就作废重来。这两个弹窗请求进行中仍不让关。

## 相关单测

`tests/light.test.js`：
- 「手动记为写完」：认得出的优先、之后的聊天不影响；认不出取最近 AI 回复，补标题后 `lightStage` 前进、`batchChapters` 认得；章号写错也当候选，排卡、隐藏、作废、用户消息跳过；
- 「看点表」：往返不变、省掉勾选框也认、文本框保留已有的勾、写进世界书是停用条目、整理时改写一两个字也能勾上；
- 「轻量开书」：人设常驻、本书设置 mode 轻量 / 文风进正文要求 / 字数进排纲要求、focus 默认取前三条想看；剧情书的本书设置不多出【模式】行；对话名「第N段」、章节标题和注入不带卷号；
- `lightStage` 三组状态转移；
- 「排一批与整理」：章号接着编、带没写的想看和已用花样、光标停在最后空位；`parseTidy` 拆三段、「无」不算；`stateContent` 不重复标题；`batchChapters` 同章取最后一版；
- 「审稿与升级」：轻量审稿的查与不查、请求带已用的花样；升级总纲只概括已写、后面待定。

弹窗流程（整理写回、跳过、升级写回、换段）没有单测。

## 改动时要同步

- `docs/使用手册.md`「轻量模式」整章（轻量开书、一批一批地写、面板、升级成剧情模式）。
- `dialogs.js` 的 `showGuideDialog`：「轻量开书」介绍和「轻量模式怎么写」折叠块（改按钮名、循环步骤、30 章换对话都要改）。
- `panel.js` 的按钮 `mode` / `lightLabel` / `lightDesc` / `lightHint`。
- 改「记为写完」：手册「一批一批地写」第 3 步、上手指南「轻量模式怎么写」、`lightNext` 'write' 的说明。
- 改〔看点〕格式要同步 `wb-check.js` 的 `PLUGIN_TITLES`（它把 `LOOKS_TITLE` 当插件条目排除在体检外）。
- 改 `BATCH_SIZE` / `SEGMENT_CHAPTERS` 要同步使用手册里的「默认 4 章」「写满 30 章」。
