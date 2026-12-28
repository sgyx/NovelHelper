# 快照、回退到第 N 章、重写本卷

> 类别：lifecycle · 更新：2026-12-28 · 状态：已实现

世界书里存的是「写到现在为止」的状态，写坏了想从前面重来，必须把世界书一起退回去，否则模型会带着作废剧情的
事实往下写。按范围分两套机制（`history.js` 开头注释）：

- **卷内回退**（还没收卷的本卷，从第 N 章起重写）：靠**逐章撤销记录**（journal）。卷内每次定稿只改剧情状态和
  本章涉及的几条条目，倒着撤销是精确的。
- **重写本卷**（已收卷的某一卷）：靠**卷末快照**。收卷会整段重写前情提要、退役条目，倒着推回去不可靠，只能用
  收卷那一刻存下的整本快照，在快照复制出的工作副本上重写，写完再合并回主书。

两者都有「没有留底」的兜底：**AI 倒推**（`rewind.js`），结果一律先预览、逐条勾选，动手前存整本快照。

## 关键文件

| 文件 | 职责 |
|------|------|
| `rollback.js` | 「回退到第 N 章」弹窗 `showRollbackDialog`：撤销计划预览、AI 倒推没留底的章、退世界书、改卷数据、建分支或隐藏+作废标记、重算隐藏；`batchStartFor` |
| `rewind.js` | AI 倒推纯逻辑：`rewindInstructions` / `buildRewindRequest` / `parseRewind` / `applyRewind`；`volumeReviews` / `reviewsText`；保留结局合并用的 `recapInstructions` |
| `rewrite.js` | 「重写本卷」：`showRewriteDialog`（选卷号、起点快照/倒推起点、选模式、复制工作副本、开重写对话）与 `showRewriteMergeDialog`（合并或放弃）；`workBookName`、`writtenVolumes` |
| `history.js` | 纯逻辑：`journalRecord`、`planUndo`、`applyUndo`、`legacyRange`、`stateFromHistory`、`trimHistory`；快照命名 `snapshotName` / `volumeEndLabel` / `stamp`；快照信息条目；重写选卷 `rewriteChoices` 与原版信息来源 `rewriteSource`；`supersededBy`（重写合并后旧对话作废判断）；`WORK_BOOK_RE` |
| `snapshot.js` | 快照读写：`saveSnapshot`、`readSnapshot`、`findVolumeEnd`、`markLaterStale`、`saveBookData`、`writeNewBook`、`deleteBook` |
| `finalize.js` | 定稿时写 journal（`journalRecord`）；回退切点 `rollbackCut`，`rehide` 用的 `hideEndFor` / `draftRangeFor` |
| `volume.js` | `rewriteTargetBlock`（保留结局重写的目标结局注入）、`DISCARDED_FLAG` / `isDiscarded` |
| `settings.js` | `bookRegistry` / `recordMerge`：合并记录与 epoch |
| `book-rules.js` | `keepRules`：改结局整本替换时保留主书现在的本书设置 |
| `index.js` | `openRollback` / `openRewrite`（经 `runSide`：同一时间只开一个、拦自动写作）、`blockedReason` / `assertWritable` |

## 流程 / 调用链

### 快照

快照是一本单独的世界书，名字 `snapshotName(book, label)` = `〔快照〕${book}·${label}`，存在酒馆服务器上。
里面有一条停用的 `〔快照信息〕` 条目，内容是 meta 的 JSON（`withSnapshotInfo` 以现有最大 uid + 1 新建）。
同名快照直接覆盖。自动存的时机：

| 时机 | label | meta.kind |
|------|-------|-----------|
| 收卷写回后（不在未合并的重写里） | `第N卷末` | `volumeEnd` |
| 开第一卷 / 续写卷 / 开下一卷时上一卷末快照不存在 | `第N-1卷末` 或 `开书时`（`volumeEndLabel(0)`） | `volumeEnd`（没收卷时 `unclosed: true`） |
| 回退前 | `第K卷第N章回退前·YYYYMMDD-HHmm` | `beforeRollback` |
| 合并重写前 | `重写第K卷前·YYYYMMDD-HHmm` | `beforeMerge` |
| AI 倒推起点后「存为起点快照」 | `第K-1卷末` | `volumeEnd`，`rebuilt: true` |
| 合并重写后 | `第K卷末` | `volumeEnd` |

`findVolumeEnd` 读快照前先查世界书列表（酒馆对不存在的名字也返回空书），并跳过 `meta.stale` 的。

### 回退到第 N 章

```
面板「回退 / 重写」→ 选「回退到第 N 章」→ openRollback → runSide（sideOpen 锁 + autopilotBusy）→ assertWritable
→ showRollbackDialog
   拒绝：讨论对话 / 已回退过（rolledBack）/ 已收卷（closed → 用重写本卷）/ archivedThrough <= startedThrough
   选项：startedThrough+1 … archivedThrough 倒序
   recompute(n)：
     plan = planUndo(volume.journal, n, book)
     legacy = legacyRange(volume, n)            ← 没有撤销记录的那段 { from, to }
     historyState = legacy ? stateFromHistory(stateHistory, n-1) : null
     batchStart = batchStartFor(plan, n)        ← n 和前几章一起定稿的，整批退到 batchStart 之前
   [AI 倒推这几章]（只在 legacy 时出现）
     simulate()：在内存副本上先做精确撤销（非冲突项 + 剧情状态）
     buildRewindRequest(副本, { target, before: 前面各章摘要, ending: 第 n-1 章结尾或上一卷结尾,
                                discarded: legacy 段各章摘要, state })
     runTask('rewind', rewindInstructions(stateLimit, 0, false)) → parseRewind
   [回退]
     重新读卷数据：archivedThrough 或 journal 长度变了 → 拒绝（期间又定稿过，旧计划会漏退）
     saveSnapshot(beforeRollback)
     fresh = planUndo(...) ; applyUndo(勾选的条目, restoreState: false) ; applyRewind(勾选的倒推项)
     剧情状态：勾选时写成预览里的目标（null = 删除状态条目）
     saveBookData
     next = { ...volume,
              archivedThrough: min(n-1, batchStart-1), writtenThrough: n-1,
              summaries: 只留 < n, journal: 截到 fresh.first 之前,
              stateHistory: trimHistory(…, n-1), replanFrom: 勾了重排 ? n : null,
              rolledBack: null, closed: false }
     cut = rollbackCut(chat, n)
     勾了分支且 cut >= 0：
        旧对话先写 { ...volume, rolledBack: { at, toChapter: n } } → branchChat(cut)
        没建成 → 撤掉旧对话标记，改为本对话内处理
     writeVolume(next)（分支里覆盖成回退后的进度）
     cut >= 0 → rehide(n-1, keep, startedThrough)
     没建分支：cut 之后的消息全部打 DISCARDED_FLAG，saveChat，再隐藏
     建了分支：nameCurrentChat(kind: 'branch')（放最后，对话 id 会变）
     勾了重排 → 关弹窗后 onReplan(n)：分栏填写弹窗填【调整】，再插入重排指令
```

`rehide`：先把整个对话取消隐藏，再逐章隐藏旧草稿（`draftRangeFor`），按「保留最近 keep 章」从头隐藏，最后把作废
消息（连续的合成一段，每段只调一次隐藏）重新藏回去。原因：分支复制了原对话的隐藏标记，那时藏到的是第 10 章
附近，直接用的话第 1、2 章正文会是隐藏的。

### 重写本卷

```
面板「回退 / 重写」→ 选「重写本卷」→ openRewrite → runSide
  volume.rewrite 存在且未合并未放弃 → showRewriteMergeDialog
  否则 assertWritable → showRewriteDialog
showRewriteDialog：循环 rewriteDialogFor(pick)，弹窗里换了卷号就关掉、按新卷号重开（1.23.0）
  拒绝：本对话是没合并的重写对话（绑的是工作副本）/ 已回退
  written = writtenVolumes：卷回顾最大卷号与没作废的卷末快照取大的（同 index.js 的 writtenSoFar）
  { volumes, preset } = rewriteChoices(本对话卷数据, written)
     1..max(written, 本对话已收卷的卷号)，去掉本对话那一卷（没收卷时）；默认本对话这一卷，否则最后一卷
     一卷都没有 → 拒绝（没收卷的本卷提示用回退）
  k = pick ?? preset；end = findVolumeEnd(k)
  source = rewriteSource(k, 本对话卷数据, end.meta)
     本对话就是已收卷的第 k 卷 → 起始章号、原版章数、本卷目标、上一卷结尾全按对话（和 1.23.0 以前一样）
     否则 → 起始章号/原版章数取「第k卷末」快照信息的 startedThrough / lastChapter；
            起始章号取不到 → 弹窗显示输入框让作者填；本卷目标、上一卷结尾留空
  work = workBookName(book, k) = `${book}·重写第${k}卷`
    已存在：copyInUse(读全部对话元数据，有没放弃的重写对话在用) → blocked；
           没人用（上次中途失败留下的）→ 确认后 deleteBook，不删 → blocked
    blocked 时弹窗照开、只禁用「开始重写」（1.24.0）：默认卷卡住时抛错的话，连换别的卷都不行
  start = findVolumeEnd(book, k-1)；没有 → 显示「AI 倒推起点」
  目标结局预填：「第k卷末」快照的剧情状态 → 否则第k卷回顾
  [AI 倒推起点] buildRewindRequest(主书, { target: 第k-1卷结束时, before: k 卷之前的卷回顾,
                ending: volume.previousEnding, discarded: k 卷及以后的卷回顾 + 当前状态首行, state, recap })
                rewindInstructions(stateLimit, recapLimit, true)
  [存为起点快照] 在主书副本上 applyRewind + 改剧情状态/前情提要 + 删掉 k 卷及以后的卷回顾
                 → saveSnapshot(第k-1卷末, { rebuilt: true })
  [开始重写]
     writeNewBook(work, stripSnapshotInfo(start.data))
     rewrite = { source, volume: k, mode: 'keep'|'change', work, startSnapshot, targetEnd,
                 originalGoal, originalLast, originalChat, merged: false }
               （不在第 k 卷对话里开的：originalGoal = ''、originalChat = null、originalLast 可能为 null）
     saveChat → doNewChat → bindBook(work, { 卷数据 })   ← 绑书和卷数据一起写、只存一次（1.27.2）
     卷数据 = { ...emptyVolume(), volume: k, previousEnding: start.meta.ending,
                   startedThrough: source 或作者填的起始章号, archivedThrough: 同左, epoch, rewrite })
     失败且副本已建、对话没开成 → 删副本
之后在重写对话里排纲、写章、定稿、收卷（收卷不存卷末快照）→ 「下一步」= 合并重写
showRewriteMergeDialog
  没收卷：只能放弃
  keep：列出第k卷回顾（替换/新建）、副本里主书没有的条目（新建，默认勾）、
        起点快照有、副本改过、主书也和副本不同的条目（修改，默认不勾），可「重新生成前情提要」
  change：说明主书整本替换
  [合并]
     saveSnapshot(beforeMerge)
     change：merged = keepRules(working, current) → saveBookData → markLaterStale(source, k+1)
     keep：  换卷回顾、applyLoreChanges(勾选项)、换前情提要 → saveBookData；章数变了提醒
     saveSnapshot(第k卷末, …, change ? merged : working)
     epoch = recordMerge(source, k, change ? null : k)
     bindBook(当前对话, source) → writeVolume({ …, epoch, rewrite: { …, merged: true, mergedAt } })
     可选 deleteBook(work)
  [放弃] writeVolume(rewrite.abandoned = true) → 删工作副本
```

## 核心设计（为什么这样做）

- **撤销计划按「第一条定稿到 ≥ n 章的记录」切开**（`planUndo`）：它之后的记录全部撤销，哪怕中间重定稿过更早的章，
  也是建立在要作废的那几章之上。同一条目被多次改动时，目标是**最早**那次改动之前的正文，「预期当前正文」是**最后**
  一次改动之后的；当前正文对不上就标 `conflict`（定稿后被手动改过），默认不勾。
- **按 `uid + 条目名` 分组**：酒馆新建条目会复用删掉的条目空出来的 uid。只按 uid 会把「第 5 章改的 X」和「第 6 章
  新建、拿到同一 uid 的 Y」并成一项，按 X 的名字判定不存在，Y 就删不掉（CHANGELOG 1.10.1「回退漏删条目」）。
- **一起定稿的一批只能整批退**：一次定稿多章只有一条 journal（`archivedBefore` 记着定稿前进度）。回退到批中间时，
  `archivedThrough` 退到 `batchStart - 1`，`writtenThrough = n - 1`，批首到 n-1 章的正文留着，算「写完还没定稿」。
- **剧情状态的三个来源**（`targetState`）：有 journal → `plan.state.target`；没 journal（legacy）→ 定稿历史里
  「截至第 n-1 章」那一版 → 都没有就必须先 AI 倒推，否则「回退」按钮不可点。
- **回退前确认期间没再定稿**：按打开弹窗时的 journal 退，期间别的弹窗或自动写作又定稿过，新定稿那章改的条目不在
  旧计划里，会漏退。所以比较 `archivedThrough` 和 `journal.length`，变了就要求重开。
- **分支优先**：旧对话原样保留并标 `rolledBack`（`blockedReason` 让它只能看，定稿/收卷/重写都被拦）。不建分支时，
  作废消息光隐藏不够——导出 txt、查原文、攒章定稿都会把隐藏的正文算进来（定稿隐藏的旧章本来就该算），所以再打
  `DISCARDED_FLAG = 'novel_discarded'` 标记，各处认标记跳过（CHANGELOG 1.10.1）。
- **为什么重写要工作副本**：重写第 2 卷时模型必须站在第 1 卷刚结束的时间点，否则会提前知道第 3 卷的事。主书全程
  不动，合并才写回；放弃就只删副本。
- **两种重写模式**：
  - `keep`（保留结局）：本卷必须收在原版卷末的局面。`volume.js` 的 `rewriteTargetBlock` 只在排纲（还没章节卡）和
    最后两章注入 `【重写目标·本卷结局】`，中间各章不带（省一千多字）。合并时剧情状态保持主书现在的进度，只换卷回顾、
    加新条目、按新卷回顾重写前情提要；改过的已有条目默认不勾，因为主书里的版本已经包含后面各卷的变化。
  - `change`（改结局）：后面各卷接不上了。主书整本换成副本（`keepRules` 保住主书现在的本书设置——副本是旧快照复制的，
    直接整本换上去，作者之后改过的设置会悄悄退回旧版），更后面的卷末快照标 `stale`（不删，作者可能还想翻），
    之后从重写对话「开下一卷」。
- **epoch 让旧对话自动作废**：`recordMerge` 在全局设置 `books[书名]` 里追加 `{ epoch, from, to, at }` 并把 epoch + 1；
  对话开卷时记下当时的 epoch。`supersededBy` 找 `merge.epoch > 对话 epoch` 且卷号落在 `[from, to]`（`to === null` 表示
  从 from 起往后全部）的合并，命中即旧版，`assertWritable` 拦住定稿/收卷。
- **合并后重写对话成为正式对话**：重新 `bindBook` 到主书，写入新 epoch。`done` 标记防止弹窗没关掉时再点一次合并
  （第二次会拿主书当工作副本再合并一遍）。
- **重写不绑在那一卷的对话上**（1.23.0）：重写真正要的只是「第k-1卷末」快照，卷对话只提供卷号、起始章号、原版目标。
  作者删了旧卷对话、或者就在最新一卷对话里，原来就没法重写早先的卷，只能手动改名复制世界书，旧对话也不会被 epoch 标成旧版。
  所以卷号在弹窗里选，原版信息取不到的就从卷末快照取或让作者填。起始章号不能拿「第k-1卷末」的 `lastChapter` 顶：
  剧情模式每卷章号从 1 重编（`openNextVolume` 新卷 `startedThrough = 0`），那是上一卷的章数。
- **AI 倒推的边界**（`parseRewind`）：`updates` 只认发出去的相关条目（没看过原文的条目改写等于凭空覆盖）；`remove`
  认整本里的普通条目（首次登场的条目可能没被摘要点名）；同一条既删又改以删为准；改写为空或没变的不算。
  `applyRewind` 和定稿一样核对生成时看到的旧正文，被改过的跳过。

## 回退与重写会恢复什么、不会恢复什么

| 内容 | 回退到第 N 章 | 重写本卷（keep 合并） | 重写本卷（change 合并） |
|------|------|------|------|
| 剧情状态 | 退回第 N-1 章（或批首之前）那一版 | 保持主书当前 | 换成副本（新第 k 卷末） |
| 第 N 章起定稿改过/新建的条目 | 恢复旧正文 / 删除新建（冲突项默认不动） | 副本新条目可并入，改过的默认不并 | 整本换成副本 |
| 本卷摘要、进度、journal、定稿历史 | 截到 N-1 | — | — |
| 前情提要 / 卷回顾 | **不动**（只在收卷时写，卷中间没动过） | 换第 k 卷回顾、可重写前情提要 | 整本换 |
| 全书总纲 / 故事线 / 本书设置 | **不动**（定稿不改它们） | 不动 | 总纲故事线随副本；本书设置保留主书的 |
| 章节卡 | 保留；勾「重新排纲」则从第 N 章起重排 | — | — |
| 聊天消息 | 分支或隐藏+作废标记，不删除 | 旧卷对话保留，被 epoch 标为旧版 | 第 k 卷起旧对话全部标旧版 |
| 自动写作运行记录 | 不动（单独的 `RUN_KEY`；审稿记录靠正文指纹失效） | — | — |
| 已经被删掉的条目 | 无法恢复，只提示 | — | — |

任何一次回退/合并前都有整本快照兜底（`beforeRollback` / `beforeMerge`）。

## 数据格式

### 撤销记录（`volume.journal[]`，由 `finalize.js` 写）

收卷后清空（1.27.2，作者定的）：只有卷内回退用它，而收卷后卷内回退被拒、也没有入口把卷改回未收卷，重写用快照。`volume.js` 的 `writeVolume` 写收过卷的卷数据时经 `withoutClosedJournal` 清掉，老卷对话下次写卷数据时也顺手清。

回退的消息处理（1.27.2）：`rehide` 只在内存里标（`markMessagesHidden`），和卷数据、作废标记一起只 `saveChat` 一次；以前每章旧版本一段、每段保存一次，章多的卷一次回退传几十遍。写入顺序不变：世界书 → 旧对话的已回退标记（建分支前）→ 建分支 → 分支里的卷数据和隐藏。

```js
{ chapter: 12, at, archivedBefore: 9,           // 定稿前进度；一次定稿多章时 < chapter-1
  summaryBefore: null,
  state: { before: '旧剧情状态' | null, after: '新剧情状态' },
  lore: [{ type: 'update' | 'create', uid, title, before, after }] }
```

章号认不出的定稿不记 journal（回退按章号切）。`legacyRange` 把每条记录覆盖的起点算成
`min(chapter, archivedBefore + 1)`。

### 卷数据里的相关字段

- `rolledBack: { at, toChapter }`：只写在**旧**对话上。
- `replanFrom: n`：回退时勾了重排；`computeNext` 优先提示「重排第 n 章起的大纲」。
- `rewrite: { source, volume, mode, work, startSnapshot, targetEnd, originalGoal, originalLast, originalChat, merged, mergedAt?, abandoned? }`。
- `epoch`：开卷/开重写时取 `bookRegistry(context, book).epoch`。

### AI 倒推的模型输出

```json
{"state":"","recap":"","updates":[{"title":"现有条目名","content":"完整新正文","reason":""}],"remove":[{"title":"","reason":""}]}
```

相关条目发出去时去掉开头的「说话：」「对主角：」两行，`parseRewind` 再拼回（`voice.js` 的 `splitSpeech` / `withSpeech`，和定稿一样，1.27.0）。
倒推不会动这两行：倒回去以后人物对主角的态度要是不一样了，作者到本书设置「人物说话」里改。

卷内回退时 `withRecap = false`（recap 要求留空）；没有定稿历史可用时把模型给的 state 套上首行
`当前剧情状态｜截至第K卷第M章`（M = N-1；N-1 不在本卷时写「本卷开头」）；
重写倒推起点时 `withRecap = true`，state 首行为 `当前剧情状态｜截至第K-1卷末`。

## 不变量与易错点

- 回退和重写本卷都要 `pruneSamples` 字数校准样本（回退：第 n 章往后；重写：`startedThrough + 1` 往后），折扣沿用。漏了的话重写的章因为「已经记过」不再记，校准就停在旧数据上（见 `doc/volume/writing_chapter.md`）。
- `planUndo` 必须按 `uid + 标题` 分组（`tests/history.test.js`「酒馆复用了删掉的条目空出来的 uid」）。
- 回退的世界书改动必须用点「回退」时**重新读到的** `current` 和**重新算的** `fresh` 计划，不能用打开弹窗时的。
- `rolledBack` 只写旧对话：分支会复制元数据，所以先在旧对话写标记、建分支后用 `writeVolume(next)` 整体覆盖。
  建分支失败要把旧对话的标记撤掉。
- 没建分支时作废消息必须同时打 `DISCARDED_FLAG` 并隐藏；`rehide` 先全部取消隐藏，所以最后要把作废段重新藏回去。
  所有按章找正文的地方（`hideEndFor`、`draftRangeFor`、`collectSummaries`、导出、查原文）都要跳过 `isDiscarded`。
- 分支切点 `cut = rollbackCut(chat, n)`（1.12.5 起）：第 n 章**最早一版**的指令之前一条消息的下标，**隐藏的消息也算**，只跳过用户消息和作废的旧章。
  不能用 `hideEndFor`：酒馆隐藏消息就是标成 `is_system`，`hideEndFor` 跳过它们，回退到已被定稿隐藏的章
  （定稿 10 章、留 2 章可见、回退到第 3 章）时会切在第 9 章前，分支里留下旧的第 3～8 章，`rehide` 还会把它们取消隐藏发给模型。
  回退到第 1 章也能切（`hideEndFor` 在 `keepFrom <= 1` 时直接返回 -1）。找不到这一章时 cut 为 -1，聊天消息不动，世界书和卷数据照常退回。
  测试：`tests/rollback-cut.test.js`。
- 保留结局合并时的章数提醒要判 `originalLast` 是整数：不在卷对话里开、卷末快照又没记章数时它是 `null`，直接相减会报出离谱的章数差。
- 合并必须先存快照、再改主书；`done = true` 要在合并落盘后立刻设，防重复合并。
- 改结局合并后 `markLaterStale(source, k + 1)`，`findVolumeEnd` 跳过 stale；不要改成删除。
- 开始重写时：副本建好但对话没开成要删副本；对话开成了但没设好则不能删（会有对话指着它），只提示。
- `copyInUse` 读不到对话列表时当作「在用」：宁可挡住也不删错。
- `stripSnapshotInfo` 后再复制成工作副本，否则 `〔快照信息〕` 会跟进主书。

### 关掉弹窗不丢结果（1.33.0）

AI 倒推（回退 `rollback`、重写起点 `rewriteStart<卷号>`）和合并时重新生成的前情提要（`rewriteRecap`）用 `dialog-results.js` 的 `createKeeper` 存，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。

- 回退按「起点章号 + 请求内容的指纹」判断能不能复用：换起点前先 `save()`，换回来还能恢复。
- 前情提要的指纹包括主书的旧提要、各卷回顾、剧情状态和工作副本的本卷回顾，任何一项变了就作废。

## 相关单测

- `tests/history.test.js`：`journalRecord`、`planUndo`（uid 复用、多次改动、冲突、条目不在、切点、无状态条目）、
  `applyUndo`、`legacyRange`、`stateFromHistory` / `trimHistory`、快照命名与 `stamp`、`volumeEndNumbers`、
  快照信息条目、`supersededBy`、`strayBookLabel`、`rewriteChoices`（对话删了也能选、本卷没收卷不列、讨论对话）、
  `rewriteSource`（本卷对话 / 别的对话 / 快照没记起始章号 / 没有卷末快照）。
- `tests/rewind.test.js`：`rewindInstructions` / `recapInstructions`、`buildRewindRequest`、`parseRewind`、
  `volumeReviews` / `reviewsText`、`applyRewind`。
- `tests/finalize-batch.test.js`：攒章定稿的 journal 与 `batchStartFor`、`legacyRange`。
- `tests/rollback-cut.test.js`：回退切点 `rollbackCut`（回退到已隐藏的章、同一章多版、作废旧章、第 1 章）。
- `tests/volume.test.js`：「保留结局」重写卷只在排纲和最后两章注入目标结局。
- `rollback.js` 的弹窗流程、`rewrite.js` 全部（选卷重开、开始/合并/放弃）**没有单测**。

## 改动时要同步

- `docs/使用手册.md`「回退与重写」三节（快照、回退到第 N 章、重写本卷），以及「攒几章一起定稿」里关于回退的说明。
- `panel.js` 中 `rollback`、`rewrite` 按钮的 `label` / `desc`；`index.js` `computeNext` 里「合并重写」「重写已合并」
  「重排第N章起的大纲」的文案；`blockedReason` 的提示语。
- 改 journal 结构：`finalize.js`（写）、`history.js`（读）、`rollback.js`（`batchStartFor`、截断 journal）。
- 改快照命名：`history.js` 的 `volumeEndNumbers` / `isSnapshotName` / `strayBookLabel`、`WORK_BOOK_RE`
  与 `rewrite.js` 的 `workBookName` 必须一致。
- 改卷回顾标题格式会影响 `volumeReviews`（倒推起点、保留结局合并的前情提要）。
