# 收卷与开下一卷

> 类别：lifecycle · 更新：2026-12-28 · 状态：已实现

一卷写完时要解决的是「写到第五、六卷，前面的事要么丢了、要么把上下文撑爆」。
收卷把这一卷整理进世界书，分五项各管一件事（`volume-close.js` 开头注释）：

- **卷回顾**：本卷详细经过，不常驻，提到卷名时才调出；
- **前情提要**：全书前情短版，常驻，每次收卷**整体重写**（往后追加会只增不减）；
- **新增设定**：本卷新确立或改变的设定，写进常驻「核心设定」里的【写作中确立的设定】一段；
- **总纲修订**：标出本卷完成、按实际写成微调后续计划，默认不写入；
- **退役**：死亡、退场、已了结的条目缩成一行或停用，减少以后每次请求里的无用信息。

另外有故事线表时顺带更新故事线。全部先预览、逐项勾选，确认后一次写回，再存一份「第N卷末」快照。
「开下一卷」新开一个卷对话、沿用同一本世界书，把本卷结尾原文带过去做衔接。

## 关键文件

| 文件 | 职责 |
|------|------|
| `volume-close.js` | 纯逻辑：收卷提示词 `closeInstructions` / `RETIRE_INSTRUCTIONS`、`parseClose`、`parseRetire`、退役候选 `buildRetireRequest`、写回 `applyClose`、【写作中确立的设定】段的读写、`collectSummaries`、`endingOf` |
| `closing.js` | 收卷弹窗 `showClosingDialog`：三个任务并行生成、预览/勾选/对比、写回世界书、标记 `closed`、存卷末快照 |
| `index.js` | 入口 `openCloseVolume`（并发锁 + 拦自动写作）、`openNextVolume` → `openVolumeChat`、`computeNext` 里「收卷 / 规划后续卷 / 细化第N卷 / 开下一卷」的判断 |
| `outline-patch.js` | 总纲按卷切分与合并（`splitOutline` / `segmentedOutline` / `mergeOutline` / `lostVolumes`）。切分规则归 planning 分类，这里只用接口 |
| `threads.js` | 收卷时的故事线任务（`CLOSE_THREADS_INSTRUCTIONS`、`mergeThreads`、`advanceFromCards`、`applyThreads`）。规则归 threads 相关文档 |
| `snapshot.js` / `history.js` | `saveSnapshot`、`findVolumeEnd`、`volumeEndLabel`；卷末快照见 `doc/lifecycle/rollback_rewrite.md` |
| `volume.js` | 卷数据 `closed` / `previousEnding`；`endingBlock` 只在本卷还没写任何章时注入上一卷结尾 |
| `endmark.js` | `END_RULE`（【完】）、`takeEnd`、`lastSection`、`findMark`（只认行首标记） |

## 流程 / 调用链

### 收卷

```
「下一步」= 收卷（computeNext：没有下一张卡、没有攒着没定稿的章、!volume.closed）
或 面板「收卷」
  → index.js openCloseVolume()
      closingOpen 锁；autopilotBusy() 拦；assertSameChat；assertWritable（回退过/作废/放弃的对话不能收卷）
  → closing.js showClosingDialog({ getContext, notice, target })
      readVolume → collectSummaries(volume, chat)  ← 摘要框预填，可改
      填了【文风】的书：折叠一栏「本卷用得最多的词串」（voice-ref.js 的 volumeGrams，去掉本书人名和常用词，只给作者看，不发给模型，1.27.0）
      卷号框预填 volume.volume，可改
  [生成收卷整理]
      readBook → before = { review, recap, core, outline }   ← 生成时看到的旧内容，写回时比对
      patchOutline = Boolean(splitOutline(去前缀的旧总纲))
      Promise.allSettled([
        runTask('closeVolume', closeInstructions(reviewLimit, recapLimit, { patchOutline }), markers: CLOSE_MARKS),
        candidates 非空 ? runTask('retire', RETIRE_INSTRUCTIONS, json) : '{"retire":[]}',
        故事线表非空 ? runTask('threads', CLOSE_THREADS_INSTRUCTIONS, json) : null,
      ])
      → takeEnd → parseClose → fill 各预览块
         新增设定：mergeEstablished(before.core, parts.settings)
         总纲：patchOutline ? mergeOutline(old, parts.outline, 卷号) : 整份 + lostVolumes 检查
         没有【完】：lastSection 找到最后一段，取消勾选并标黄
      → 故事线：mergeThreads(allowNew:false) + mergeThreads(added) → advanceFromCards
      → 退役：parseRetire → renderRetire（原书条目标「原书条目」）
  [写回世界书]
      重新 readBook（current）→ plan（每项带 xxxBefore）→ applyClose(current, plan, …)
      故事线：findThreadsEntry(current).content === threadsBefore 才 applyThreads
      applied 为空 → 报错不写
      worldRequest('edit') → worldInfoCache.set → reloadWorldInfoEditor + WORLDINFO_UPDATED
      writeVolume({ ...readVolume, volume: 卷号, closed: true })
      不在未合并的重写里 → saveSnapshot(volumeEndLabel(卷号), { kind:'volumeEnd', … , ending })
```

### 开下一卷

```
computeNext（index.js）在 !card 时依次判断：
  未定稿的攒章 → 「定稿第a～b章」
  !closed → 「收卷」
  重写对话且未合并 → 「合并重写」
  已合并的「保留结局」重写 → 「重写已合并」（不再往下开卷）
  noNextPlan（总纲里没有第 N+1 卷）→ 「规划后续卷」
  roughNext（第 N+1 卷只是粗纲）→ 「细化第N+1卷」
  否则 → 「开下一卷」（面板的「开下一卷」任何时候都能直接点）
openNextVolume → openVolumeChat({ first: false })
  nextVolumePending 锁；assertNovelBook；正在生成就拒绝；assertWritable
  本卷没收卷：只提醒，照常开
  previousEnding = endingOf(latestChapterReply(context).text)   ← 必须在离开旧对话前取
  volumeNumber = previous.volume + 1（读不到旧卷号就留 null）
  findVolumeEnd(上一卷) 不存在 → 补存一份卷末快照（meta.unclosed = 没收卷）
  saveChat → doNewChat → bindBook(同一本书)
  writeVolume({ ...emptyVolume(), epoch, volume, previousEnding,
                archivedThrough: 0, startedThrough: 0, tidiedThrough: 0, light: false })
  nameCurrentChat（改名放最后，对话 id 会变）
```

`noNextPlan` / `roughNext` 在 `refreshStatus` 里算：`closedHere` 要求本卷 `closed`、有卷号，且不在未合并的重写里
（改结局的已合并重写算）。`outlineHasVolume` 只看卷标题行，`outlineVolumeRough` 在 `planning.js`。

## 核心设计（为什么这样做）

- **三个任务并行、互不拖累**：`Promise.allSettled`，整理失败不影响退役名单和故事线，反之亦然。
  每个任务在弹窗的「模型」一行可单独换（`buildRoutePicker(['closeVolume','retire','threads'])`）。
- **写回前逐项比对旧内容**：`plan` 每项带着生成时看到的 `reviewBefore` / `recapBefore` / `coreBefore` /
  `outlineBefore`，退役项带 `before`；`applyClose` 发现条目在这期间被改过就跳过那一项、记进 `skipped`，
  不覆盖作者的手动修改。生成时有、写回时没了的条目同样跳过（不是新建）。
- **前情提要整体重写**：提示词明确「不要在旧版后面追加」，并要求还在进行的支线/配角线各留一句现状
  （CHANGELOG「支线跨卷不丢」）。
- **新增设定为什么要单独一项**（`ESTABLISHED_HEADING` 上方注释）：写作中确立的设定原来只散在剧情状态
  （会压缩）、前情提要（只留主线）、卷回顾（不常驻）里，几卷后写作和审稿都看不到，审稿还会拿现实常识或
  史实把它报成错误。预览框里是**整段**（之前各卷的在前、本卷新增的在后），作者可以顺手删掉被取代的旧行；
  写入时 `replaceEstablished` 整段替换这一段，核心设定其余内容不动。本卷没有新增（`fresh` 为空）时默认不勾。
- **总纲两种修订方式**：
  - 旧总纲能按「第N卷」切开（`splitOutline` 非 null）→ 请求里发 `segmentedOutline`（插件加〔第N卷〕分段），
    提示词用 `OUTLINE_PATCH_RULE`：模型只写「本卷完成：」说明和受影响的后续卷，插件用 `mergeOutline` 合并，
    没写到的卷逐字保留。合并规则（本卷标「已完成」+「实际写成」、只换后续卷、本卷及之前和不存在的卷不收、
    末卷后的附录块保留、缩水四成以上告警）见 `outline-patch.js` 与 planning 分类文档。
  - 切不开 → 模型输出整份总纲，`lostVolumes` 检查新稿是否丢了旧稿里有的卷，丢了标黄让作者补。
  - 两种都**默认不勾**：总纲是作者确认的计划。提示词还禁止模型写「全书完」、补卷、删卷。
  - 世界书里没有总纲条目时整块禁用，只供参考。
- **截断只伤最后一段**：回复末尾没有【完】（`takeEnd(...).complete === false`）时，用 `lastSection` 找出最后
  出现的那段并取消勾选。最后一段通常是总纲修订，残缺总纲写回去后面每卷排纲都跟着缺。
- **退役默认全勾**（1.29.1 作者要求，原来全不勾；包括原书条目）：名单只列有明确退场依据的，勾错了也能从停用、
  `FULL_CONTENT_FIELD` 找回。总纲修订仍默认不勾。
- **退役只给摘录**：`buildRetireRequest` 把 `isLoreEntry` 的普通条目按「本卷没提到的排前面」
  排序，截到 `MAX_RETIRE_CANDIDATES = 200` 条，正文只给前 `EXCERPT = 120` 字（一两百条全文太贵）。
  「本卷提到」按条目名和关键词在本对话非用户消息里做子串匹配，`/` 开头的正则关键词不参与。提示词强调
  「没提到 ≠ 退场」。
- **缩成一行要留原文**：`applyClose` 的 shrink 把旧正文存进 `entry[FULL_CONTENT_FIELD]`（`'novelWorkflowFull'`），
  **已经有就不覆盖**，留最早那份完整的；规划后续卷「恢复条目」、总览里「缩成一行之前的原文」都靠它。
- **故事线不替作者凭空建表**：没有故事线表（`readThreads(book)` 为空）就不发 threads 请求、不显示这一块。
  「最后推进」由插件按已定稿章节卡的线索栏算（`advanceFromCards`），模型失败时照样算，进度文字保留旧的。
- **卷末快照的时机**：收卷写回之后用写回后的同一份 `current` 存「〔快照〕书名·第N卷末」，meta 带
  `startedThrough`、`lastChapter`、`ending`、`epoch`。它是以后「重写下一卷」的起点、「保留结局重写本卷」的
  目标结局。**未合并的重写对话不存**：它绑的是工作副本，合并时才存正式的卷末快照。存失败只提示，不回滚收卷。
- **收卷时拦住自动写作**：`openCloseVolume` 里 `autopilotBusy()`——收卷后自动写作还会接着往已收卷的卷里写章、
  定稿，卷回顾和卷末快照都不含那几章。
- **开下一卷不强制收卷**：只提醒，并补存一份上一卷末快照（`unclosed: true`），保证以后重写这一卷仍有起点。
- **结尾原文的截法**（`endingOf`，默认 1200 字）：按字符（不是 UTF-16 码元）截；超长时从末尾 1200 字里第一个
  换行之后开始，免得开头半句话；但换行位置超过 1/3 就不按段落截。新卷里由 `volume.js` 的 `endingBlock` 注入，
  只在 `progressThrough(volume) <= startedThrough`（本卷还没写/定稿任何章）时生效。

## 数据格式

### 收卷整理的模型输出

四个标记，`CLOSE_MARKS = ['【卷回顾】', '【前情提要】', '【新增设定】', '【总纲修订】']`，最后一行【完】。

`parseClose` 的实际行为：

- 用 `findMark` 找每个标记：优先认行首（前面只有空白、`#`、`*`、`>`）的，行首一个都没有才退回任意位置。
  所以正文里顺带写到「【前情提要】」不会从句子中间切开。
- 找到的标记按位置排序后切段，顺序打乱也能拆；第一个标记之前的客套话丢掉；缺的段为空串。
- 每段先 `trim` 再去掉包在外面的 ``` 代码块围栏。
- 新增设定整段匹配 `/^[（(]?(?:无|没有|暂无)[)）。.]?$/` 时当空（「无」「（无）」「没有。」）。

```
【卷回顾】
……
【前情提要】
……
【新增设定】
第3卷：城里禁止御剑
第3卷：灵石贬值一半（取代：灵石币值稳定）
【总纲修订】
本卷完成：与计划一致
〔第4卷〕
……第 4 卷修订后的完整内容……
【完】
```

总纲 patch 模式的写法要求见 `OUTLINE_PATCH_RULE`：第一行「本卷完成：」，要改的卷单独一行「〔第N卷〕」再接整段。

### 退役名单（JSON）

```json
{"retire":[{"title":"赵乾","action":"shrink","content":"赵乾：外门弟子，第二卷死于宗门大比。","reason":"已死亡"}]}
```

`parseRetire`：用 `readJson` 读（容错见 json-repair）；读不出抛「模型没有返回可读取的退役名单」；
`title` 不在候选里的进 `ignored`；`action` 只有严格等于 `'disable'` 才停用，其余一律 `shrink`；
`shrink` 但 `content` 为空的改成 `disable`。

### 写进世界书的条目

| 条目 | 标题 / 关键词 | 关键字段 |
|------|------|------|
| 卷回顾 | `第${n}卷回顾`；key = `reviewKeys(n)` = `['第N卷回顾','第N卷','第X卷']`（X 为中文数字，`toChineseNumber` 只管 1–99） | 新建时 `constant: false`、`excludeRecursion: true`、`preventRecursion: true`、`position: 1` |
| 前情提要 | `RECAP_TITLE = '前情提要'`，key `[]` | 新建时 `constant: true` |
| 核心设定 | `CORE_TITLE = '核心设定'`，key `[]` | 新建时 `constant: true`，内容为 `replaceEstablished('', 段落)` |
| 全书总纲 | `OUTLINE_TITLE = '全书总纲'` 或 key 含 `OUTLINE_KEY = '【全书总纲】'` | 写回内容 = `OUTLINE_PREFIX + 修订稿`；**不新建** |
| 退役 | 原条目 | disable：`entry.disable = true` 并同步 `enabled=false`；shrink：改 content，存 `FULL_CONTENT_FIELD` |

【写作中确立的设定】段的边界（`establishedRange`）：从独占一行的 `ESTABLISHED_HEADING = '【写作中确立的设定】'`
到下一个独占一行、匹配 `/^【[^】]{1,20}】\s*$/` 的标题行或末尾。整段清空 = 把这一段连标题去掉；
还没有这一段时接在核心设定末尾（空一行）。

### 卷数据与快照

- 收卷写 `volume.closed = true`，并把卷号写成弹窗里填的值（可以和原来不同）。
- 卷末快照 meta：`{ kind: 'volumeEnd', volume, startedThrough, lastChapter, ending, epoch, book, label, at }`
  （后三项由 `saveSnapshot` 补）。开下一卷补存的还带 `unclosed`。

## 不变量与易错点

- **`applyClose` 的「旧内容比对」是唯一防覆盖手段**。新增写回项时必须同样带 `xxxBefore` 并在写回前比对；
  写回前要**重新** `readBook`，不能用生成时那份 `book`。（`tests/volume-close.test.js`「生成后被改过的各项都跳过」）
- `plan.settings` 的三态：`null` = 不写；`''` = 作者把整段清空（会删掉这一段）；非空 = 整段替换。
  `closing.js` 里没勾选时必须传 `null`，传成 `''` 会删掉之前各卷记下的设定。
- 前情提要/核心设定条目「生成时有、现在没了」是跳过，不是新建；生成时就没有才新建。总纲条目从不新建。
- `FULL_CONTENT_FIELD` 已存在时不能覆盖（`tests/volume-close.test.js`「已缩过一次的条目再缩，保留最早那份完整原文」）。
- `collectSummaries` 按「章节卡章号 ∪ 已存摘要章号」取，只收 `<= archivedThrough` 的章：攒章定稿时从中间
  重排过大纲、卡被换掉的章摘要还在，不能丢（`tests/volume-close.test.js`「卡被重排换掉、摘要还在的章也收」）。
  找正文节选时要跳过作废消息（`isDiscarded`）。
- 收卷写回后的 `writeVolume` 用 `readVolume(getContext())` 重新读，不用打开弹窗时的 `volume`。
- `endingOf` 要按字符截（`tests/volume-close.test.js`「按字符而不是 UTF-16 码元截」）。
- 开下一卷的 `previousEnding` 必须在 `doNewChat()` 之前取；改名 `nameCurrentChat` 必须最后做（对话 id 会变）。
- `parseClose` 的行首优先规则在 `endmark.js`，改它会影响收卷、定稿、整理定案等所有按标记拆的地方。

### 关掉弹窗不丢结果（1.33.0）

`kind: 'closing'`，用 `dialog-results.js` 的 `createKeeper`，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。

- 预览只由 `render(made, book, candidates)` 画：刚生成的和恢复的走同一段，改解析或合并只改这里。
- `made` 里有三份回复（或各自的报错）、卷号、摘要、`basis`（定稿到第几章 + 摘要指纹）、各项旧内容的指纹 `keys`、退役条目原文的指纹 `retireKeys`。
- 恢复时某项旧内容变过：重新合并、**不套回手改**（手改是在旧底子上做的，套回去会盖掉后来的修改），并提醒核对。
- 三个请求全失败不存；整理那份失败而之前存着成功的，留着之前那份。
- `keeper.drop()` 必须在写完世界书之后、`writeVolume` 之前：跟着那次保存一起落盘；写世界书失败时结果还在。

## 相关单测

- `tests/volume-close.test.js`：`toChineseNumber` / `reviewKeys`；`closeInstructions`（字数上限、patch 模式规则）；
  `findOutlineEntry` / `findByTitle` / `stripOutlinePrefix`；`collectSummaries`（摘要优先、节选 300 字、跳过作废、
  卡与摘要并集）；新增设定的指令、拆分、`appendEstablished` / `mergeEstablished` / `replaceEstablished` 与写回；
  `parseClose`（乱序、代码块、缺段、同行内容）；`buildRetireRequest`（排序、摘录、正则关键词）；`parseRetire`；
  `applyClose`（新建/更新/退役、旧内容比对、缺条目）；`endingOf`。
- `tests/parser-edges.test.js`：`parseClose` 的边界写法。
- `tests/planning.test.js` 用到 `toChineseNumber`。

## 改动时要同步

- `docs/使用手册.md`「收卷」「开下一卷」两节，以及「截断提醒」「总纲按卷合并」「快照」里涉及收卷的句子。
- `dialogs.js` 的 `showGuideDialog`：剧情模式第 5 步「一卷写完：收卷 → 开下一卷」整段描述了新增设定、
  规划后续卷、细化第 N 卷，改流程或按钮名要同步。
- `panel.js` 里 `closeVolume`、`nextVolume` 两个按钮的 `label` / `desc`；`index.js` `computeNext` 里的 `desc` 文案。
- 改卷回顾标题格式：`REVIEW_TITLE_RE`（`constants.js`）、`rewind.js` 的 `volumeReviews`、`overview-data.js` 的
  `bookParts`、讨论对话里按卷回顾算已写卷数的逻辑都依赖 `第N卷回顾`。
- 改 `FULL_CONTENT_FIELD` 的写法：规划后续卷的恢复条目、`overview-data.js` 的 `entryStatus` 都读它。
- 改快照 meta：`rewrite.js`（起点/目标结局）、`index.js` `openVolumeChat`（补存）要一起看。
