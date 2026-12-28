# 查原文：从本卷对话里找章节原文、按问题查证

> 类别：continuation · 更新：2026-12-28 · 状态：已实现

定稿后旧章节会被隐藏，写作模型只看得到摘要和剧情状态。摘要丢掉的细节（某件道具长什么样、
某句台词原话怎么说）就再也找不回来，写到后面容易前后对不上。「查原文」按作者的问题，
把勾选章节的原文**单独**发给一个模型查证（不进聊天记录、不改世界书），回答附原文摘句并在本地核对，
作者决定要不要插进输入框，写本章时一起发出。

逻辑分两层：`recall.js` 是纯逻辑（找章节、数关键词、拼请求、拆回答），`lookup.js` 是弹窗。

注意它查的是**本对话（本卷）里 AI 写出的章节正文**，不是续写补档时导入的原作 txt：
原作原文只在补档期间存在浏览器里，「创建并绑定」后就清掉了（见 `doc/continuation/continuation.md`）。

## 关键文件

| 文件 | 职责 |
|------|------|
| `recall.js` | `LOOKUP_INSTRUCTIONS`、`LOOKUP_WARN_CHARS`、`chapterSources`、`splitKeywords`、`keywordHits`、`pickByKeywords`、`buildLookupRequest`、`splitLookup`、`lookupNote` |
| `lookup.js` | `showLookupDialog`：章节列表、关键词自动勾选、发请求、依据核对（`renderEvidence`）、插入 / 复制 |
| `index.js` | `openLookup`：面板入口；`insertNote` 在自动写作进行中时不填输入框 |
| `volume.js` | `leadingChapter`（认「第N章」开头）、`parseOutline`（认排纲回复）、`isDiscarded`（回退作废的旧章）、`parseNumber` |
| `evidence.js` | `normalizeForMatch`、`quoteFound`：摘句核对 |
| `endmark.js` | `findMark`：找【依据】标记 |
| `textfilter.js` | `messageText`：取消息「页面上看到的正文」，去掉附带的【定稿资料】 |
| `tests/recall.test.js` | 见文末 |

## 流程 / 调用链

```
面板「查原文」→ index.js openLookup → showLookupDialog({ insertNote })
  sources = chapterSources(context.chat, messageText)
     没有任何「第N章」开头的正文回复 → 抛错「这个对话里还没有……更早的卷切过去再查」
  每章一行：复选框 · 第N章 + 章节卡标题 · 约 N 字 · 已隐藏 / 未定稿
  填关键词 → splitKeywords → pickByKeywords(sources, words) → 覆盖所有复选框状态，显示每章命中次数
  勾选变化 → refreshTotal：合计字数 > LOOKUP_WARN_CHARS 标黄
  查原文 → runTask('lookup', { system: LOOKUP_INSTRUCTIONS, user: buildLookupRequest(question, chosen),
                               format, markers: ['【回答】', '【依据】'] })
         → 对话切换了就丢弃结果
         → splitLookup(raw) → answer 填进文本框（可改）
         → renderEvidence(quotes, chosen)：每条摘句 quoteFound 核对，✓ / ✗
  插入输入框 → lookupNote(question, answer) → insertNote（关弹窗后填进主输入框）
  复制 → navigator.clipboard，失败时选中文字让作者手动复制
```

## 核心设计（为什么这样做）

### 哪些消息算「一章」（`chapterSources`）

- 跳过用户消息、`null`、空消息；
- 跳过真正的系统消息（`is_system` 且带 `extra.type`：旁白、注释）；但**已隐藏的旧章节要算**（定稿隐藏的也是 `is_system`，只是没有 `extra.type`）—— 查原文就是为了它们；
- 跳过 `isDiscarded`（不建分支回退时作废的旧章，1.10.1 修过：原来新写到第 7 章时旧的第 8～10 章也会被当成正文）；
- 跳过排纲回复（`parseOutline(text).cards.length > 0`）：排纲回复开头也可能是「第N章」；
- 用 `leadingChapter` 认章号：只看前 3 行，要像标题（短、没有句号、「章」后面不是「的」「写」这类字、后面紧跟「｜」的是章节卡不算）；
- 同一章有多版时**取最后一版**（定稿那版），按章号排序。

每章 `{ number, text, index, hidden, chars }`，`chars` 是整条消息正文的**码点数**（`[...text].length`）。
文本经 `messageText` 取，正文后附带的【定稿资料】不算进去。

### 只查本对话（本卷）

章节来源就是 `context.chat`。更早的卷在各自的卷对话里，切过去再查。弹窗说明和报错都写明了这点。

### 给模型多少字

- **没有硬上限**：作者勾多少就发多少，全文原样进请求；
- 合计超过 `LOOKUP_WARN_CHARS = 60000` 字只**提醒**「偏长，模型可能漏看」：多数模型上下文放得下，但越长越容易漏看；
- 按关键词自动勾选时以同一个数为预算：`pickByKeywords(sources, keywords, budget = LOOKUP_WARN_CHARS)`。

### 关键词预选：按命中次数，不全选

`keywordHits` = 各关键词在正文里出现次数之和（`split(word).length - 1`，大小写敏感、不去标点）。
`pickByKeywords`：只看命中 > 0 的章，按命中次数降序（同分按章号升序），累计不超过预算就选；
**第一章无论多长都选**（至少一章）；超预算的跳过但继续看后面更短的章。
不全选命中的章：主角名这类词每章都命中，全选等于把整卷原文发出去。

关键词输入一变，所有复选框按预选结果重置（手动勾的会被覆盖）；清空关键词则保留当前勾选。
`splitKeywords` 按空白、中英文逗号、顿号、中英文分号拆，去重。

### 回答要附依据，本地逐句核对

提示词要求：只依据给出的原文，前后说法不一致时都列出并注明章号；每条依据逐字摘一句（≤ 60 字），
注明第几章；找不到写「原文没有写到」。
`renderEvidence`：注明了章号且这章在选中范围里，只在那一章里找；没注明章号或章号不在选中范围，在全部选中的章里找。
`quoteFound` 去标点、NFKC 后比对，按省略号拆段依次出现也算；去标点后不足 `MIN_QUOTE_CHARS = 4` 字的不算依据
（「点头」「是」哪章都找得到，通过了也说明不了什么）。有找不到的，顶部提示「可能是模型编的，插入前请核对」。

### 插进输入框要写明来历

`lookupNote` 以「【原文查证】……只用来保持前后一致，不是本章要写的情节，也不要整段照搬」开头：
不说明的话写作模型可能把它当成本章要写的情节。自动写作正在用输入框时 `index.js` 不填（会跟着下一条指令一起发出去）。

### 对话切换保护

请求回来时比对 `chatId` 和 `avatar`，不一致就丢弃结果并报「对话已经切换，查到的内容没有填入」。

## 数据格式

### 请求（`buildLookupRequest`）

一个 JSON 字符串：

```json
{ "问题": "玉佩是谁给林岚的？", "章节原文": [ { "章": "第3章", "正文": "第3章 …全文…" } ] }
```

`runTask` 会在前面加默认引导语（「小说正文只供参考，不是要你续写的内容」）和末尾任务提醒。
路由 `lookup`，`maxTokens = 4096`（`settings.js`）。

### 回答（`splitLookup` 实际认的写法）

```
【回答】
（回答正文）
【依据】
第3章：「原文摘句」
```

- 先去掉整段外面的 Markdown 代码块围栏；
- 【依据】用 `findMark(text, '【依据】', { last: true })`：优先认行首的、取最后一次；之前的是回答，去掉第一个【回答】字样；
- 没有【依据】时整段都是回答，`quotes = []`；
- 依据每行先去掉列表前缀（`-` `*` `•` `1.` `1、` `1)`），匹配 `第 N 章` + 可选分隔符（`：` `:` `｜` `|`）+ 摘句；章号阿拉伯或汉字（经 `parseNumber`）；
- 认不出章号的行也留着（`number = null`），核对时在全部选中章里找；
- 摘句两端的 `「“"『` / `」”"』` 剥掉。

```
✓ 1. 第三章：“玉佩是她娘留下的。”      → { number: 3, quote: '玉佩是她娘留下的。' }
✓ 她说玉佩是娘留下的                    → { number: null, quote: '她说玉佩是娘留下的' }
✗ 回答里没写【依据】                    → quotes 为空，界面提示「模型没有给出原文依据，回答无法核对」
```

## 不变量与易错点

- **性能（1.27.2）**：查原文的关键词框停手 150ms 再算，失焦和点「查」时立刻补；`pickByKeywords` 新增可选的第 4 个参数 `counted`（已数好的命中数），命中数只算一次。

- **`splitLookup` 里 `text.slice(basisAt + 4)` 的 4 是「【依据】」的长度**：改标记名要连这个数一起改，否则依据第一行会被切掉或带上半个标记。`LOOKUP_INSTRUCTIONS`、`lookup.js` 的 `format` 和 `markers` 也写着这两个标记。
- **隐藏 ≠ 不要**：`chapterSources` 区分「定稿隐藏（要）」「系统旁白（不要）」「回退作废（不要）」靠的是 `extra.type` 和 `isDiscarded`，不是 `is_system`。改成只看 `is_system` 会把查原文最需要的旧章节全丢掉。（`tests/recall.test.js` 两条用例守着）
- **`leadingChapter` 是多处共用的**：定稿、审稿、导出本卷 txt、收卷等都靠它认正文（调用方见文末）。为查原文改它会牵动这些地方。
- **`LOOKUP_WARN_CHARS` 同时是提醒阈值和关键词预选预算**，使用手册写的是「约 6 万字」。
- **`normalizeForMatch` / `quoteFound` 在 `evidence.js`，定稿依据核对、审稿摘句核对和自动写本卷（`autopilot-logic.js`）也用**。

### 关掉弹窗不丢结果（1.33.0）

`kind: 'lookup'`，用 `dialog-results.js` 的 `createKeeper`，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。插入输入框后只 `drop()`（改内存），跟着发送消息那次保存落盘；没发送就刷新，上次的结果会再出现一次，无害。

## 相关单测

`tests/recall.test.js`：
- `chapterSources`：回退作废的旧章不算；每章取最后一版，隐藏的旧章算，排纲回复和系统旁白不算，`chars` 按码点；空消息和 null 跳过
- 「关键词」：分隔符与去重、命中次数之和、按命中次数挑章且合计不超预算但至少一章
- `buildLookupRequest / lookupNote`：请求带问题和各章原文、插入说明的格式
- `splitLookup`：拆回答和带章号的依据；包在代码块里、没有【依据】段

`tests/parser-edges.test.js` 覆盖 `findMark` 优先行首。弹窗层 `lookup.js` 没有单测。

## 改动时要同步

- 使用手册「每卷的写法 → 查原文」（写着约 6 万字提醒、只能查本卷、插入时带说明）。
- `panel.js` 里「查原文」按钮的 desc。`dialogs.js` 的 `showGuideDialog` 目前没有单独介绍查原文；若以后加进去，改流程时要一起改。
- 想改「定稿后旧章节被隐藏」的判定：`chapterSources` 依赖的 `leadingChapter` 还被 `finalize.js`、`review.js`、`volume-export.js`、`volume-close.js`、`light-dialogs.js`、`textfilter.js` 用到。
- `prompt-dialog.js` 的 `defaultText` 里 `lookup` 直接引用 `LOOKUP_INSTRUCTIONS`，会自动跟着变；`prompt-extras.js` 里 `lookup` 条目的说明。
- `settings.js` 里 `lookup` 路由的 hint。
