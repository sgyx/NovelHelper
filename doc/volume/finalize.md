# 定稿归档

> 类别：volume · 更新：2026-12-16 · 状态：已实现

一章（或攒的几章）写定后，把它的后果写进世界书：常驻的「当前剧情状态」整段换新、本章涉及的人物/设定条目改写或新建，
同时在本卷数据里记摘要、进度和撤销记录，再把旧章节从上下文里隐藏。之后写作模型靠剧情状态和条目记住前文，不再需要看旧章原文。

一次定稿发**两个并行请求**（任务 `archive`：剧情状态 + 本章摘要 + 变化依据；任务 `lore`：条目 JSON），全部先预览、可改、可勾选，作者点「写回世界书」才落盘。
模型偶尔会把没发生的事写成发生了，而改动混在一大段条目里人眼很难对，所以每处改动要附正文原句，插件本地核对，对不上的默认不勾。

## 关键文件

| 文件 | 职责 |
|------|------|
| `finalize.js` | `showFinalizeDialog`（弹窗）、`requestState` / `requestLore` / `batchNote` / `parseStateReply`（请求与解析，自动写本卷共用）、`writeFinalize`（唯一的写回入口）、`hideEndFor` / `draftRangeFor`（隐藏范围）、`rollbackCut`（回退切点，见 `doc/lifecycle/rollback_rewrite.md`） |
| `world-state.js` | `archiveInstructions`（剧情状态任务指令）、`splitArchive` / `normalizeMarks`、`formatState`、`findState` / `updateState`、`readBook` / `worldRequest`、`assertSameChat` |
| `lore.js` | `LORE_INSTRUCTIONS`、`findCandidates` / `buildLoreRequest`、`parseLoreResponse`、`applyLoreChanges`、`diffSentences`、`constantChars` |
| `evidence.js` | 原文依据核对：`normalizeForMatch`、`quoteFound`、`checkEvidence`、`parseChangeBasis`、`EVIDENCE_LABELS` |
| `endmark.js` | 截断检测：`END_MARK`、`END_RULE`、`takeEnd`、`findMark`、`lastSection` |
| `volume.js` | `batchSummaries`、`chapterNumberIn`、`STATE_HISTORY`、`readVolume` / `writeVolume` |
| `history.js` | `journalRecord`（撤销记录，回退用） |
| `finalize-draft.js` | 弹窗草稿：`DRAFT_KEY`、`readDraft` / `draftUsable` / `saveDraft` |
| `index.js` | `openArchive`（取正文、判断攒章批次、预填章号） |

## 流程 / 调用链

```
openArchive（面板「定稿归档」/「下一步」/ 输入框书签按钮）
  轻量模式 → 提示不用逐章定稿；assertWritable（回退过/重写作废的对话不让定稿）
  original = findState(readBook(target))
  reply = latestChapterReply → initialText / initialTail
  有 unfinalized(volume)（攒章）：
      to = 最近回复正好是下一张卡 ? 它 : pending.to
      chapters = chapterTexts(chat, pending.from, to, messageText)   ← 每章最后一版；缺的章提示后跳过
      batch = 多于一章 ? { from, to: 最后一章 } : null
      initialText = 各章正文用空行接起；defaultChapter = chapterLabel(卡, 无标题)；batch 时不用【定稿资料】
  否则：defaultChapter = chapterFromHeading(正文) || 下一张卡的标签
  └ showFinalizeDialog
      有可用草稿且正文一致 → restoreDraft；否则 initialTail → applyTail（见 state_in_reply.md）
      「生成更新」→ generate(['state','lore'])
          buildLoreRequest(book, 正文, 章名) → { candidates, user }
          Promise.allSettled([requestState(...), requestLore(...)])   ← 并行，串行要等两倍
          assertSameChat（等待期间切了对话就整批丢弃）
          applyState：parseStateReply → 预览 + 摘要；renderBasis 核对变化依据；没【完】提醒截断
          applyLore：parseLoreResponse → renderLore（checkEvidence 决定默认勾选）
          persistDraft()
      失败的部分标题旁「只重试这部分」→ generate([part])（用 generatedFor 里同一份正文）
      「写回世界书」→ writeFinalize(...) → notice(报告) → 关弹窗
```

### `writeFinalize` 的顺序（定稿弹窗和自动写本卷共用）

```
1. assertSameChat → current = readBook（从服务器重读）→ 再 assertSameChat
2. updateState(current, original, content)   ← 剧情状态被别处改过就抛错，整次作废
3. applyLoreChanges(current, picked)          ← 条目生成后被手改过的跳过
4. 先算好本卷新数据 next（进度、摘要、stateHistory、journal）—— 世界书写成功后不能再有会抛错的步骤
5. saveBook(current)                          ← 写世界书；之后每步失败只记进报告，不再往外抛
6. 对话已切换 → 不写本卷数据，报告里让作者去「本卷大纲」手改「已定稿至」
7. updateChatMetadata({ [DRAFT_KEY]: null }) + writeVolume(next)   ← 一次 saveMetadata（手机上每次都要上传整个聊天）
8. hide：draftRangeFor 每章旧版本；大纲已保存时 hideEndFor 隐藏更早的章；每段前都确认没切对话
```

## 核心设计（为什么这样做）

- **两部分必须出自同一份正文**：`generatedFor` 记下最近一次整体生成用的章号和正文，改了章号或正文就 `invalidate` 全部作废；单独重试一部分时直接用它，不会和另一部分对不上。
  重试失败时上一次的结果原样保留。
- **剧情状态冲突就整次作废**：`updateState` 比对生成时读到的条目（`JSON.stringify` 全等），不一致抛错，不会出现「条目写了、状态没写」的半截状态。
- **世界书写成功后不再抛错**（`writeFinalize` 注释）：否则界面报失败、世界书已改，作者再点一次会把同一章的变化叠两遍，回退也找不到撤销记录。
- **对话切换防护**：写世界书要走网络，这期间切了对话，`updateChatMetadata` 会写进别的对话、`hideChatMessageRange` 会藏别的对话的消息。所以每个写对话的步骤之前都 `sameChat` 检查，切走了宁可不写。
- **依据对不上默认不勾**：宁可让作者多点一下，也不把编出来的事实静默写进条目。`partial`（部分找到）仍默认勾：至少有一句是真的，改动大概率有来由。
- **进度只前进**：`archivedThrough` 只在定稿章号更大时更新；回头重归档前面的章节不会把进度拉回去。`writtenThrough = max(writtenThrough, number)`。
- **攒几章一起定稿**（设置「定稿频率」`FINALIZE_EVERY = [1, 2, 3, 5]`）：剧情状态和条目各只请求一次；`batchNote` 要求状态写到最后一章、摘要按章分写「第N章：…」——
  收卷写卷回顾按章取摘要，合成一段的话其余几章都被当成「没有摘要」。撤销记录照常记在**最后一章**上，`archivedBefore` = 这一批之前的进度，回退到批中某章时整批退回起点（`rollback.js`）。
- **隐藏旧章节**：定稿后剧情状态替代了旧章的作用，只留最近 `keepChapters` 章（设置，默认 `2`）发给 AI。本卷大纲没保存时不隐藏更早的章——否则排纲回复也被藏掉，而它此时还没被注入。
  找不到第 keepFrom 章的回复（正文是外部贴进来的）就不隐藏，宁可不省也不能藏错。同一章的旧版本（审稿前初稿、修改指令、审稿意见）先藏掉，只留最后一版。
- **草稿存在聊天元数据**：手机刷新、切后台被杀都会丢内存；元数据跟着对话文件存在服务器上。单独一个键 `DRAFT_KEY`，不放进本卷数据：回退、重写会整份复制本卷数据，草稿不该跟着走。
- **条目只发本章提到的**（`lore.js`）：写到五六卷世界书有一两百条，全发既贵又会让模型乱改不相干的条目。

## 数据格式

### 剧情状态任务（`requestState`）

- system：`archiveInstructions(stateLimit)`（`stateLimit` 设置默认 `1500`）；批次时追加 `batchNote({ from, to })`。
- user：`{ 定稿章节, 旧状态, 定稿正文 }`（批次时定稿章节写「第a～b章」）。
- `markers: ['【剧情状态】', '【本章摘要】']`：显示正则把标记弄没了时退回只清思考标签的版本（`textfilter.js` 的 `filterOutput`）。
- 期望输出：

```
【剧情状态】
（简短条目：接续点、时间、人物此刻在哪做什么、伤势、谁知道什么、道具去向、伏笔与未解决事项）
【本章摘要】
（100 字左右；批次时每章一行「第N章：…」）
【变化依据】
变化｜定稿正文原句
【完】
```

`parseStateReply(raw, chapterName)`：`takeEnd` 去【完】并判断完整 → `splitArchive`（行首标记优先；剧情状态取第一个、摘要和依据取最后一个）→ 两个标记都没有抛 `FORMAT_HINT`
（模型在续写正文，多半是预设的写作类条目压过了任务）→ `formatState` 生成 `当前剧情状态｜截至第2卷第7章\n…`（去代码块、去模型自己写的「当前剧情状态」标题行；正文为空抛错）。
`【变化依据】` 缺了不算格式错误，只用来核对，**不写进世界书**。

### 条目任务（`requestLore`）

user：`{ 定稿章节, 本章涉及的现有条目（findCandidates，最多 MAX_CANDIDATES = 30）, 全部条目名单, 定稿正文 }`。输出 JSON：

```json
{"updates":[{"title":"现有条目名","content":"完整新正文","reason":"…","evidence":["原句"]}],
 "created":[{"title":"","keywords":[""],"content":"","reason":"","evidence":["原句"]}]}
```

`parseLoreResponse`：update 只接受发出去的候选（模型没看过原文的条目改写 = 凭空覆盖）；内容和原文相同的不算改动；created 与已有标题重名、或叫「当前剧情状态」「全书总纲」的拒收；
关键词去掉单字，一个不剩时退回条目名；「原书条目」（用现成世界书开的书）只改【近况】段（`recentChange`）。

**人物说话行（1.27.0）**：人物条目开头的「说话：」「对主角：」两行（作者在本书设置「人物说话」里写，见 `doc/craft/book_style_requirement.md` 第三期）
不发给模型：`buildLoreRequest` 发的是 `splitSpeech(content).rest`，`parseLoreResponse` 用 `withSpeech` 拼回原来的两行（模型自己写的说话行去掉）。
模型返回的是整条新正文，代码看不出它删了哪一行，所以干脆不让它看到。拼回放在解析这一步、不放共用写回函数里：那样定稿弹窗的新旧对比会显示「说话行被删了」。
自动写本卷走同一个 `parseLoreResponse`。

### 写回世界书的规则

| 写什么 | 怎么写 |
|--------|--------|
| 当前剧情状态 | **整段替换** `content`。首次写入新建：`comment = '当前剧情状态'`、`constant: true`、`position: 1`、`addMemo`、`preventRecursion`、`ignoreBudget: true`（只在新建时设，已有条目的设置不动） |
| 修改现有条目 | **整段替换**为新正文；写回时条目正文 ≠ 生成时的 `before` → 跳过（被手改过），条目已删或改名 → 跳过 |
| 原书条目 | 原书设定不动，只替换末尾【近况】段（`withRecent(base, recent)`） |
| 新建条目 | `constant: false`、`position: 1`、`preventRecursion: true`（人物条目常提到别的人名，开递归会连锁触发）、`matchWholeWords: false`；写回时已有同名 → 跳过 |

定稿**没有追加式写入**：条目提示词明确不要追加「第N章发生了……」式经历。收卷的「新增设定」写进核心设定是收卷流程的事，不在这里。

### 本卷数据的变化（`chat_metadata[VOLUME_KEY]`）

- `summaries`：单章 `{ [N]: 摘要 }`；批次 `batchSummaries(摘要, from, to)`（认 `**第5章**：`、`第二卷第5章：`、列表符号；续行接上一章；拆不开整段记在最后一章并在报告里提醒）。
- `stateHistory`：追加旧状态 `{ content, at }`，保留最后 `STATE_HISTORY = 5` 份。弹窗「恢复这一版」只换剧情状态，被换下来的那份也进历史（回滚本身可撤回）。
- `journal`：`journalRecord({ chapter, archivedBefore, stateBefore, stateAfter, lore: records })`，`records` 是 `applyLoreChanges` 真正落盘的改动（update 记 before/after，create 记 uid）。
  章名里认不出章号（`chapterNumberIn` 为 `null`）时**不记撤销记录、不动进度、不隐藏**。

### 草稿（`chat_metadata[DRAFT_KEY]`，`DRAFT_KEY = 'novel_writing_workflow_finalize_draft'`）

`{ book, chapter, manuscript, oldState, state: { outcome, fromTail, raw, preview, summary }, lore: { outcome, changes, ignored, candidateCount, rows: [{ checked, content, keys }] }, at }`。
`draftUsable` = 同一本书且 `oldState` 没变（期间定稿过别的章、恢复过历史、回退过都会让它失效）。恢复时剧情状态重新解析 `raw`（依据要对着正文重核），条目直接用存下的 `changes`（里面的 `before` 是写回时判断「被手改过」的依据）。

### 原文依据（`evidence.js`）

- `normalizeForMatch`：NFKC 后去掉空白和全半角标点（`STRIP_RE`）。模型摘句常换引号、省略号、全半角，逐字比会把大量真引用判成找不到。
- `quoteFound`：按省略号（`…⋯‥` 或三个以上 `.`）拆段，各段按顺序出现在原文里才算；去标点后总长 < `MIN_QUOTE_CHARS = 4` 不算依据（「点头」哪章都找得到）。
- `checkEvidence` 状态：`verified` 全找到 / `partial` 部分 / `unverified` 都找不到 / `missing` 没给；只有前两种 `trusted`（默认勾）。`evidenceList` 去重、最多 5 句。
- `parseChangeBasis`（【变化依据】）：先按第一个 `｜/|` 分；没竖线时有成对引号以第一个引号为界；再没有按第一个 `：/:/——` 分；原句部分有多对引号逐对拆开；写「无」返回空。

### 截断检测（`endmark.js`）

酒馆的 `generateRaw` / 连接配置请求都不告诉插件 `finish_reason`。JSON 任务截断会解析失败、直接报错；按标记拆段的文本任务截断时只是最后一段悄悄变短，照样能写回。
所以让模型写完落一个标记：`END_MARK = '【完】'`，`END_RULE` 拼进指令或 `format`。

- `takeEnd(text)`：取最后一个【完】，它后面去掉 `` ` ``、空白、`。.*#>` 后 ≤ `TAIL_SLACK = 12` 字才算 `complete`；无论完整与否，所有【完】都从正文里去掉。
- `findMark(text, mark, { last })`：优先找行首（前面只有空白、`#*>`）的标记，一个都没有才退回任意位置。防止内容里顺带提到标记名时从句子中间切开。
- `lastSection(text, marks)`：几个标记谁在最后（截断只伤最后一段）。
- 模型偶尔漏写，所以**只提醒不拦**：定稿在状态栏提醒；收卷（`closing.js`）把最后一段取消勾选；续写补档（`continuation.js`）停下来让作者看。其他用到的：`light-dialogs.js`、`world-state.js`、`discussion.js`、`recall.js`、`light.js`、`volume-close.js`。

## 不变量与易错点

- `writeFinalize` 是**唯一**写回入口，弹窗和自动写本卷必须都走它；两边各写一份，撤销记录、隐藏范围迟早对不上，卷内回退就会退错。
- `writeFinalize` 第 5 步之后不能新增会抛错的逻辑（见上「世界书写成功后不再抛错」）。
- `hideEndFor` / `draftRangeFor` 跳过作废消息（`isDiscarded`），`draftRangeFor` 用「比最长版短一半以上不算版本」防止聊天回复被当成最后一版留下、真正文被藏掉。`hideEndFor` 还跳过已隐藏的消息（`is_system`），这对「隐藏旧章」是对的，但不能拿来当回退切点（回退用 `rollbackCut`）。`draftRangeFor` 没有单测，`hideEndFor` 只在 `tests/rollback-cut.test.js` 里有对照用例，改时要手工验证。
- 隐藏只打标记不删消息，下标不变，批次里逐章处理不会错位；但每次 `hideChatMessageRange` 作用于**当前**对话，必须先确认没切走。
- `splitArchive` 的标记（剧情状态、本章摘要、变化依据、完）与 `archive-tail.js` 的 `splitTail`、`normalizeMarks` 共用同一套写法；改标记名要三处一起改，并同步 `tailRule`。守护：`tests/markers.test.js`、`tests/parser-edges.test.js`。
- 批次摘要必须能按章拆：`batchSummaries` 的章号正则要和 `chapterLabel` 产出的格式（可带「第N卷」）兼容。守护：`tests/finalize-batch.test.js`「分章摘要加粗、带卷号、列表符号都能拆开」。
- 草稿有效性只看「书名 + 旧剧情状态全文」，任何改剧情状态的流程都会让草稿作废——这是有意的，新增改剧情状态的功能不必另外清草稿。
- 剧情状态首行格式 `当前剧情状态｜截至…` 被 `stateLabel`（历史列表显示）和 `history.js` 的 `stateFromHistory` / `trimHistory`（回退时按 `chapterNumberIn(首行)` 找、裁历史版本）解析，别改。

## 相关单测

- `tests/finalize-batch.test.js`：攒章进度、注入说明、`finalizeEvery`、`batchSummaries`、`chapterTexts`、`batchNote`、回退到批中间（`planUndo` / `legacyRange`）。
- `tests/evidence.test.js`：`normalizeForMatch`、`quoteFound`、`evidenceList`、`checkEvidence`、`parseChangeBasis` 及各种走样写法。
- `tests/markers.test.js`：`takeEnd`、`lastSection`、`splitArchive` 去 Markdown 修饰。
- `tests/parser-edges.test.js`：`findMark` 行首优先、剧情状态里提到【本章摘要】不误切。
- `tests/lore.test.js`：候选条目、`buildLoreRequest`、`parseLoreResponse`、`diffSentences`、`applyLoreChanges`（跳过手改 / 已删 / 重名）、`constantChars`。
- `tests/chatname-draft.test.js`：`readDraft` / `draftUsable` / `saveDraft` / `clearDraft`。
- `tests/history.test.js`：`journalRecord`、`planUndo`、`applyUndo`。
- `tests/rollback-cut.test.js`：`rollbackCut`，顺带对照 `hideEndFor` 跳过已隐藏消息、第 1 章返回 -1。
- 没有单测：`writeFinalize`、`draftRangeFor`、`parseStateReply`、弹窗逻辑。

## 改动时要同步

- `docs/使用手册.md`「定稿归档」全部小节（攒章、单独重试、草稿、勾选、写回规则、隐藏、回滚、正文结尾附带剧情状态）和「原文依据、泄露检查、截断提醒、信息差」。
- `dialogs.js` 的 `showGuideDialog`「剧情模式怎么写」第 4 步（定稿频率）。
- 设置里「剧情状态与本章摘要」「人物条目」两条附加要求的说明（`prompt-extras.js` 的 `archive`、`lore`）。
- 改撤销记录结构：同步 `history.js` 的 `planUndo` / `applyUndo` 和 `rollback.js`。
- 改剧情状态任务格式：同步 `archive-tail.js` 的 `tailRule`，以及自动写本卷（`autopilot.js`）里对 `requestState` / `parseStateReply` 的调用。
