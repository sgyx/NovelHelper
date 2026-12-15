# 续写已有小说：导入 → 补档 → 生成条目 → 续写讨论 → 续写卷（含从中间改走向、只借设定）

> 类别：continuation · 更新：2026-12-15 · 状态：已实现（改走向 1.19.0，方式 B、原作后文参考、从改编原作转过来 1.20.0）

作者手里有一本别人写完（或写到一半）的 txt，想接着写。写作循环（排纲、写本章、定稿、收卷）
只认世界书里的「核心设定 / 人物条目 / 前情提要 / 当前剧情状态」和对话元数据里的卷号、章号，
所以要先把原作「补档」成和自己写到这里一模一样的状态，然后接回正常的写作循环。

补档是把几十万到几百万字的原文喂给模型、滚动整理出一份档案，单次请求放不下整本，
所以要分段（分段规则见 `doc/continuation/chunking.md`），要能暂停、接着跑、熬过刷新页面。
同一套补档还服务另外两种用途（第一步的单选 `nww-purpose`）：「从中间改走向」（`fork`，1.19.0）补完全书后选分岔点，
世界书写到分岔点为止，之后的原作大纲当讨论素材；「只借设定开新书」（`borrow`）补完不生成续写条目，而是提取纯设定素材。

## 关键文件

| 文件 | 职责 |
|------|------|
| `continuation.js` | `showContinuationDialog`（三步弹窗：导入、补档、生成条目 / 定分岔点再生成条目 / 提取设定）、`showPlanDialog`（整理续写方向写进全书总纲）、`fillOutlineEntry`（总纲条目的固定设置，`plan-dialog.js`、`light-dialogs.js` 也用） |
| `chunking.js` | 纯逻辑：`decode`、`hashText`、`findChapters`、`cutChoices` / `cutAt`（只用到哪里）、`cutAtChapter`（单测对照用）、`bookInfo`、`makeChunks`、`tailStart`、报错识别与 `learnCap`、`CHUNK_INSTRUCTIONS`、`splitReply`、`doubtsOf`、`archiveForChunk`、`continueBuildInstructions`、`parseContinuation`、`PLAN_INSTRUCTIONS`、借设定那一组、改走向那一组（`cutChoiceAt`、`bookInfo` 的 `end`、`forkParts`、`forkAfterText`、`forkAfterInstructions`、`forkMessage`、`FORK_PLAN_NOTE`、`searchOutlines`；1.20.0：`forkRefContent`、`withPlanForkRef` / `FORK_REF_LINE`、`forkOutlineInstructions`、`renumbersByVolume`、`seedArchive` / `composeMaterial` 的 `until`） |
| `constants.js` | `FORK_REF_KEY` / `FORK_REF_TITLE` / `isForkRefEntry`：改走向建书时存的「原作后文参考」条目（1.20.0） |
| `index.js` | 面板按钮入口 `openContinuation`（可带 `preset`，从改编原作转过来时用，`forkFromSpice`）/ `openPlan` / `openContinuationVolume`；`outlineTemplate` / `replanTemplate` 经 `hasForkRef` + `withPlanForkRef` 加原作后文参考的标记；`computeNext` 里按 `volume.continuation` 决定「下一步」显示「整理续写方向」还是「开续写卷」（`kind === 'fork'` 换一套说法）；`describeVolume` 同理 |
| `book-workflow.js` | `createNovelBook`（建世界书）、`bindBook`、`nameCurrentChat`（对话改名「书名 续写讨论」） |
| `volume.js` | `readVolume` / `writeVolume`：`continuation`、`borrowed` 两个字段存在对话元数据里 |
| `plan-prompts.js` | `promptSetFor`：`continuation.kind === 'fork'` 的对话用 `fork`（改走向）那一套，其余有 `continuation` 的用 `extend`（规划后续卷） |
| `chatname.js` | `chatTitle` 的 `kind: 'fork'` →「书名 改走向讨论」 |
| `tests/chunking.test.js` | 纯逻辑单测（见文末） |

## 流程 / 调用链

```
面板「续写已有小说」→ index.js openContinuation → showContinuationDialog
  ├ 打开时 unfinishedJobs() 扫 IndexedDB 里所有 cj:* → 列「保存的补档」（接着跑 / 打开 / 丢弃）
  ├ 第一步：选 txt → loadFile
  │     decode(arrayBuffer) → \r\n 统一成 \n → fullText
  │     useText()：按「只用到哪里」cutChoices 找到那一处（对得上几处时列出来挑，rememberedCut 落回上次挑的）→ cutAt 截成 text
  │                meta = bookInfo(text)（字数、章数、最后一章、最后一卷、结尾、文风样本）
  │                hashText(text) 查 cj:<hash>：有 → applyJobToForm 把上次的方式/大纲/字数全带回
  ├ 第二步：开始补档 → run()
  │     newJob()：mode B 时 from = tailStart(text, tail)；makeChunks(text, actual, from)
  │               ct:<hash> 存原文、cj:<hash> 存进度
  │     循环：syncSize(chunk) → runChunk(chunk)
  │        previousArchive → archiveForChunk（第一段用 seedArchive(job.outline)）
  │        composeChunkBody → runTask('continueChunk', CHUNK_INSTRUCTIONS, markers)
  │        takeEnd → splitReply → cc:<hash>:<idx> 存 { text, split }
  │        doubtsOf + 没【完】→ suspect 停下；被拦 / 太长 / 失败分别处理
  ├ 第三步（续写）：生成条目 → material() 读所有 cc:* → composeMaterial
  │     runTask('buildBook', promptId 'continueBuild', json) → parseContinuation → 预览 rows
  │     创建并绑定 → createNovelBook → bindBook
  │        writeVolume({ role: 'discussion', continuation: {...} })
  │        clearJob(hash)（补档进度和原文从浏览器里删掉）→ nameCurrentChat(kind 'continuation')
  ├ 第三步（借设定）：提取设定 → runTask('buildBook', promptId 'borrowBuild') → parseBorrow
  │     填进输入框 → writeVolume({ borrowed }) → onInsert(borrowMessage)（不清进度）
  └ 第三步（改走向，purpose = fork）
        方式 A：第一步藏起「只用到哪里」，补档读整本，分岔点在这里定
        方式 B：第一步那一栏就是分岔点（useText 照常截），text 截在分岔点，补档补它之前的几章；useFork 直接取 text 末尾当 forkPick
        在各段大纲里搜 → readParts({ partial }) → searchOutlines → 「分岔在这一段之前」forkAt(段首 - 1) / 段里各章 forkAt(章首) → cutChoiceAt
        分岔点输入框 → useFork() → cutChoices(text, query)（+ forkHint 那一处）→ forkPick；showForkInfo
        生成条目 → buildFork()
          readParts() → forkParts(parts, forkPick.end) → { before, straddle, after }
          有 straddle → readGap：runTask('continueChunk', CHUNK_INSTRUCTIONS) 补读 straddle.start ～ 分岔点（档案用 before 最后一段的）→ forkGap
          bookInfo(text, { end }) → composeMaterial({ …, fork: true }) → runTask('buildBook', 'continueBuild') → 预览 rows
          方式 A：forkAfterText(split) 超过 FORK_AFTER_MAX → runTask('buildBook', promptId 'forkAfter', forkAfterInstructions()) → [data-fork-after]
          方式 B：forkAfterFromOutline → runTask('buildBook', promptId 'forkAfter', forkOutlineInstructions(分岔章)) 从贴的全书大纲里摘
        创建并绑定 → createNovelBook(条目 + 「原作后文参考」{ keys: [FORK_REF_KEY] }) → writeVolume({ role: 'discussion', continuation: { kind: 'fork', forkPercent, …分岔点那一章 } })
          不清进度 → nameCurrentChat(kind 'fork') → popup 关 → onInsert(forkMessage)（光标在【想怎么改】下）

续写讨论对话 → 下一步「整理续写方向」→ showPlanDialog
  discussionTranscript + 附件 → runTask('buildBook', promptId 'continuePlan', PLAN_INSTRUCTIONS（改走向再接 FORK_PLAN_NOTE）)
  写入全书总纲：OUTLINE_PREFIX + 正文，fillOutlineEntry → continuation.planned = true
下一步「开续写卷」→ openContinuationVolume → openVolumeChat({ first: true, continuation: true })
  新对话：volume = lastVolume + 1，archivedThrough = startedThrough = lastChapter，
          previousEnding = continuation.ending
  之后每卷「开卷排纲」/「重排」：hasForkRef（绑定的书里有启用的原作后文参考）→ withPlanForkRef 在填写栏前加一行【原作后文参考】
          → 酒馆按关键词（scanDepth 1）只在这条指令上调出条目

改编原作「去改走向」→ spice-dialog 关弹窗 → index.js forkFromSpice（当前对话属于作品或聊过 → doNewChat）
  → openContinuation({ preset: { purpose: 'fork', title, text, charset } }) → 选好用途、fullText = preset.text → useText
```

## 核心设计（为什么这样做）

### 进度放 IndexedDB，不放扩展设置

原文、分段情况、每段结果都存在酒馆自带 localforage 的实例 `novel_writing_workflow` 里。
扩展设置会整份写进酒馆的设置文件，几百万字放进去会拖慢每一次保存。代价是进度只在这个浏览器里，
换浏览器 / 清浏览器数据就没了（整本书备份 `backup.js` 也不带它）。

原文在点「开始补档」时（`newJob`）写进 `ct:<hash>`，之后「接着跑」从这里读，不需要再选文件。

### 指纹 = 截过之后的原文

`hashText` 是 FNV-1a 32 位 + 长度（`<hex>-<length>`）。不用 `crypto.subtle`：云酒馆走 http
时不是安全上下文，取不到。指纹按「只用到哪里」截过的 `text` 算，所以**截法不同 = 不同的书**，
各自一份进度；换回「全书」原来的进度还在。

### 选回同一本书时把表单全部恢复

`useText` 命中已有进度时调 `applyJobToForm`：方式、用途、大纲、尾章数、截到第几章、书名、
每段字数都按进度填回，输入框被禁用。不这样做，界面显示的是这次选的方式 B 和刚贴的大纲，
实际跑的却是上次的方式 A（1.10.1 修过）。

### 方式 A / 方式 B

| | 方式 A | 方式 B |
|--|--------|--------|
| 起点 | 第 0 字 | `tailStart(text, tail)`：故事正文倒数第 `tail` 章（默认 10）的标题处 |
| 起始档案 | 空（提示「这是第一部分，还没有档案」） | `seedArchive(outline)`：贴的全书大纲，前面说明「不是档案格式，请在此基础上建五栏档案」 |
| 第一段的「档案缩水」检查 | 照常 | 不比（`previousLength = 0`），起点是大纲不是档案 |

方式 B 里番外、后记、完本感言不占「最后 n 章」名额（`NON_STORY_RE`），否则书末十几篇番外
会让正文最后几章一章都没进档案，而续写接续点取的又是正文最后一章（1.9.x 修过）。

### 每段：滚动档案 + 两个标记

每段请求 = `《书名》` + 【档案】 + 【正文：第 i/N 部分（range）】，档案在前、正文在后。
模型输出 `〓本段大纲〓` 和 `〓更新档案〓` 两段，档案要求「整份重写」五栏：
梗概、人物表、世界观与设定、未回收的伏笔与未解决的冲突、文风要点。下一段带的是上一段的档案。

### 档案坏了后面全坏，所以「可疑就停」

`doubtsOf` 三条 + 一条结束标记检查，任一命中就把这一段标 `suspect` 并停下等人看：

1. 本段大纲不足 100 字；
2. 档案里没有「伏笔」二字（多半被回复长度截断，第四栏没写到）；
3. 档案比上一段的缩到不足 60%（多半只写了变化，没整份重写）；
4. `takeEnd` 判定没有结束标记【完】。

`archiveForChunk`：上一段的结果读不到（被「丢弃」、清过浏览器数据）时**抛错**，不拿空档案接着跑。
空档案跑下去不报错（缩水检查拿 0 字比也不触发），要到第三步才发现，中间每段的钱都白花了。

### 失败分四类处理（`runChunk`）

| 报错 | 处理 | 为什么 |
|------|------|--------|
| 用户点「暂停」（`ABORT_NAME` 或 `stopRequested`） | 返回 `paused`，这一段留在 pending，继续时整段重发 | 大段请求一次几分钟，等它跑完再停太久；`AbortController` 当场中止 |
| `isBlockedError`（PROHIBITED_CONTENT、SAFETY、RECITATION…） | 标 `failed`、note「被模型拦截」，立刻停，提示换模型点「重跑这一段」 | 同一段发给同一模型重试结果一样，只白等 |
| `isTooLongError` | `learnCap` 记上限、`saveSettingsDebounced`，从这一段起切小重来 | 见 `doc/continuation/chunking.md` |
| `isGenericError`（只有 Bad Request 这类状态文字） | 段长 ≥ `MIN_CHUNK * 2` 时切到六成重来，**不记上限** | 中转站只回 statusText，证据不够 |
| 其他 | 每 2 秒重试，最多 `RETRIES = 2` 次，再失败标 `failed` | 网络抖动 |

切小（太长 / 通用报错 / 本地预判超上限）共享一个计数，最多 `MAX_SHRINKS = 4` 次。

### 模型跑的时候也能换

逐段整理的模型选择（`buildRoutePicker(['continueChunk'])`）每段发请求时才读设置，换了从下一段起生效。
常见用法：某段被 Gemini 拦了 → 换模型点「重跑这一段」→ 跑着时就能换回来。
每段开跑前 `syncSize` 按「你设的字数」和「当前模型上限」重算剩下的段（见分段那篇）。

### 第三步结果存进进度

生成的条目（连同手改的内容）和提取的设定存在 `job.results`，输入后 800ms 防抖写回；
关弹窗时 `onClosing` 也会写一次。补档进行中、生成条目 / 提取设定的请求还没回来时不许关弹窗：
正在等的请求回来后没人接，钱白花。

### 创建并绑定之后清进度

`buttons.create` 成功后 `clearJob(hash)` 删掉 `cj:` / `ct:` / `cc:`，并置 `jobCleared = true`，
防止关弹窗时 `persistResults` 又把进度写回去。`job` 对象本身留在内存里：绑定失败时「重试绑定」还要用书名。
借设定提取完**不清**进度：想重新提取不用再补一遍档。

### 原作结尾取「故事正文最后一章」

`bookInfo` 跳过末尾的后记、番外、外传、完本感言、作者的话等（`NON_STORY_RE`），尾声、终章照常算正文。
最后一章的正文截到下一个标题之前。文风样本取**倒数第二章开头** `sampleChars = 1500` 字：
最后一章的结尾已经作为「原作结尾」（`endingChars = 1200`，`tailOf` 尽量从段首截）单独带着，两者不重复。

### 只用到哪里（1.18.0 起按位置截）

输入框「只用到 __ 为止」，`cutChoices(text, query)` 认四种写法，返回能对上的几处 `{ end, at, title, percent, how }`：
- 纯数字：按**标题里的章号**找，不按第几个标题数（书里夹着序章、番外、卷标题，数出来的和作者说的「第 120 章」对不上）；
  同号出现多次（分卷后章号重编）**每一处都列**，标题前带上它前面最近的卷标题（「第二卷 新篇 · 第3章 …」）；
- 带 `%` 的数：全书百分比；
- 章名里的字；
- 都不是：当成粘贴的一句原文，先精确找，找不到而去标点后有 8 个字以上时，字间允许夹 6 个以内非文字字符再找。
- **截断位置 `end` 一律落在那一处所在那一章的末尾**（下一个标题之前），不截在章中间：续写从「上一章写完」接着排章号，
  截在半章里，章号和接续的原文都对不上。落在卷标题那一行上的（百分比、卷名里的字）收到卷标题之前，不留一个空的卷标题。
  没认出章节的书落在那一段的末尾。同一章里的几处只列一条；最多列 20 处。

`cutAt(text, end)` 截到 `end`，末尾空白换成一个 `\n`；`end` 到了全书末尾就返回原文本身（不补换行，不然「截到最后一章」和「全书」成了两本书）。
**和 `cutAtChapter` 截出来的一字不差**（有单测）：1.18.0 之前按章号截的进度，指纹不变，换了实现照样认得出来。

对得上几处时 `[data-cut-list]` 列出来，点哪一处 `cutIndex` 就是哪一处。作者这次没挑时（重新选文件），`rememberedCut`
在保存的补档里找「`cut` 是同一句话、`cutEnd` 是其中一处」的进度，落回那一处：不这样，上次挑的是第二卷第 3 章，
这次默认第一卷第 3 章，指纹不同，上次的进度就认不出来了。
找不到时 `cutNote` 写「先按全书算」，不阻止继续。有进度时也能改截法（换截法 = 换书）；从「保存的补档」接回的没有整本原文，`cutInput` 禁用，
信息行按 `cutLabel(saved)` 显示（新进度用 `cutTitle`，旧进度 `cut` 是章号）。
输入框里的回车要 `preventDefault` + `stopPropagation` 并直接调 `useText`：酒馆的弹窗把回车当「确定」；
靠失去焦点触发 `change` 也不行，脚本改的值失焦时不发 `change`。

已知：截下来的部分不到 5 个标题时 `findChapters` 认不出章节（门槛见分段那篇），`bookInfo` 的最后一章、卷号都是空的，
续写的章号要在排纲时自己定。

### 从中间改走向（第三种用途，1.19.0）

方案见 `doc/continuation/adapt_plan.md` 第二块。和方案的出入：方案是「提取 → 填进输入框 → 讨论 → 建书」，实际做成和续写一样的
「生成条目 → 建书 → 填进输入框 → 讨论 → 整理续写方向 → 开续写卷」。人物、前情、剧情状态只取决于分岔点，不取决于讨论，
先建书就能原样复用整理续写方向、开续写卷、注入上一卷结尾这一整条路，不用再造一个「按讨论建书」。

- **方式 A 补档读整本，分岔点在补档之后定**：第一步藏起「只用到哪里」（`useText` 在 fork + 方式 A 时按空截法算）。
  这样同一本书三种用途共用一份进度（指纹按整本算），换分岔点不用重补。
- **方式 B 先定分岔点，只补它之前的几章**（1.20.0，R3 的后一半）：方式 B 没有各段大纲可搜，分岔点只能在补档之前定，
  所以第一步那一栏（`data-cut-row`）在 fork + 方式 B 时改叫「分岔点」、照常按它截原文：`text` 截在分岔点，`tailStart(text, tail)` 补的就是分岔点之前的几章，
  `useFork` 直接拿 `text.length` 当分岔点（不补读，`forkParts` 没有 straddle）。换分岔点 = 换截法 = 另一份进度。
  贴的全书大纲是整本的：`seedArchive(outline, until)` 和 `composeMaterial({ until })` 写明只用到分岔点，之后的不进档案和条目（`cutUntil()` 取 `job.cutTitle`；
  续写用「只用到哪里」+ 方式 B 时同样带上，1.20.0 之前会把截掉的部分带进去）。
  原作此后的走向从贴的大纲里摘（`forkOutlineInstructions`，一次请求顺带压到字数内；大纲写法千差万别，本地分不出哪里是分岔点）；失败时整份大纲原样放进去、标明分岔点。
  进度里多存 `cutPercent`、`fullChars`：从列表接回时没有整本原文，分岔点的百分比和「之后约多少字」只能靠它们。
  方式 A / B 的切换在有进度时禁用（radio 在 `hasJob` 时 disabled）：整本已经补过方式 A 的书，改走向时直接用它，选不了 B。
- **分岔点只决定取到哪一段**：`forkParts` 按段的 `start` / `end` 分成 before / straddle / after。档案取 before 最后一段的；
  分岔点落在某段中间（straddle）时补读那一段开头到分岔点（`readGap`，提示词和模型都和逐段整理一样），结果存进 `results.fork.gap`，分岔点不变不重读。
  「分岔在这一段之前」用 `cutChoiceAt(text, 段首 - 1)`：段多半从章节标题起，截到的正好是段的边界，不用补读。
  1.20.0 起搜到的段下面还列出段里的各章（只认正文章节，最多 `FORK_CHAPTER_LIST = 60` 章），点哪一章 `cutChoiceAt(text, 章首)` 截在那一章末尾，落在段中间就补读。
- **章节信息在整本上认**：`bookInfo(text, { end })` 先在整本上 `findChapters`，再只留分岔点之前的。单独拿截下来的那一截去认，
  分岔点很靠前（前面不到 5 个标题）时会整本认不出章节，章号、最后一章、结尾全空（「只用到哪里」至今有这个限制，见上一节）。
- **生成条目的资料说明「这里当结尾」**：`composeMaterial({ fork: true })` 第一行写「截至原作的「某章」……后面的原作剧情一律不算」，
  不然模型可能把自己知道的原作后续写进人物和状态。方式 A 不带全书大纲（`outline: ''`）；方式 B 带贴的大纲（档案的起点就是它），标明只用到分岔点。
- **原作此后的走向不常驻，只在排纲时调出**：常驻的话写作模型每章都能看到，会提前写后面的剧情（方案「建书与开写」）。它是第一条讨论消息
  （`forkMessage`，标题 `FORK_HEAD`），整理续写方向时 `FORK_PLAN_NOTE` 说明它只是参考、只收确认过的。
  1.20.0（R3）起建书时另存一条「原作后文参考」（`FORK_REF_TITLE`，关键词 `FORK_REF_KEY = '【原作后文参考】'`，`scanDepth: 1`、不递归、`ignoreBudget`），
  和全书总纲同一种发法：排纲 / 重排指令里有那一行标记时酒馆才调出。不学本书设置「插件读出来拼进指令」：拼进去就留在聊天记录里，之后每章写正文都会发出去；
  也不借【全书总纲】这个关键词（R0 核对结论 5：`findOutlineEntry` 会把它当总纲）。标记只在绑定的书里有**启用**、有内容的这条时才加（`hasForkRef`），作者停用它就是不要参考了。
  `forkAfterText` 原样拼各段大纲，跨分岔点那一段写明「前半已经发生」；超过 `FORK_AFTER_MAX = 12000` 字压缩到 `FORK_AFTER_TARGET = 10000`。
  压缩失败不丢前面的条目：先放没压缩的，状态行说明。
- **条目和分岔点绑定**：`forkBuilt` 记生成时的那一处。分岔点改了（`forkBuilt.end !== forkPick.end`）「创建并绑定」禁用；
  反过来按分岔点生成的条目切回续写也禁用（`builtForFork`），续写的「生成条目」会把 `forkBuilt` 清掉。
- **对得上几处时落回原处**：分岔点输入框和「只用到哪里」同一套 `cutChoices`。`forkHint` 是「分岔在这一段之前」点出来的或进度里存的那一处：
  输入框里的内容和它的 `query` 一样时，它不在候选里就放进候选，并默认选它（标题在书里重复、认不出章节时按标题找不回那一处）。
- **建书后不清进度**（和借设定一样），`persistResults` 照常存。对话名 `书名 改走向讨论`。
- **元数据**：标记放进 `continuation.kind = 'fork'`（R0 核对结论 6：另开字段会被 `writeVolume({ ...readVolume() })` 抹掉）。
  `lastVolume` / `lastChapter` / `ending` 取分岔点那一章，所以「开续写卷」卷号 = 分岔点所在卷 + 1、章号接着分岔点那一章，`previousEnding` 是分岔点处的原文。
  分卷后章号重编的书（`bookInfo().renumbered`，`renumbersByVolume` 按**整本**认：卷标题之后章号比之前小），1.20.0 起写 `lastChapter: 0`、`renumbered: true`：
  新卷进度从零算、排纲指令不加【章号】，模型从第 1 章排（和「规划后续卷」开的卷一样）。续写原作也一样。按整本认是因为分岔在第一卷里时，分岔点之前还没出现过重编。
- **下载前半本原文**：`cutAt(text, forkPick.end)`，文件名带分岔的章名。
- **从改编原作转过来**（1.20.0，A5）：改编原作第一屏那句话像是要改后面的走向时给「去改走向」。两个弹窗都是模态的，先关改编原作再开这里；
  改走向会在当前对话里建书、讨论，当前对话已经属于作品（`assertFreshChat` 不过）或者有用户发过的消息时，`forkFromSpice` 先 `doNewChat`。
  `preset.text` 走和 `loadFile` 一样的 `\r\n` 统一，指纹一致，同一本书之前补过的进度照样认得。

### 续写卷怎么接上原作

「创建并绑定」后对话元数据写入 `role: 'discussion'` + `continuation`。`computeNext` 据此：
`planned` 为假 → 「整理续写方向」；为真 → 「开续写卷」。开续写卷时
卷号 = `lastVolume + 1`（原作没认出卷就是 1），`archivedThrough = lastChapter`，
排纲指令里那句「已写到第N章，本卷从第N+1章开始编号」就从原作最后一章往下数；
`previousEnding` 用原作结尾。之后和正常写作完全一样。

### 只借设定开新书（共用补档）

用途单选 `nww-purpose` = `borrow` 时第三步换成「提取设定」。不复用续写的「生成条目」：
那条要的是「截至原作结尾的当前情况」，人物、前情、剧情状态全是原作剧情，借设定时一样都不要。
结果出成一整段分节文字（不用 JSON：几千字设定塞进 JSON 字符串，引号和换行容易写坏）。
「填进输入框」要求当前对话还不属于任何作品（绑了世界书、有 role / continuation / 卷号 / 章节卡都拒绝），
写入 `volume.borrowed`，素材消息光标停在【新的题材与风格】下。后续建书在 `newbook.js`，不属于本分类。

## 数据格式

### IndexedDB（localforage 实例 `novel_writing_workflow`）

| 键 | 值 |
|----|----|
| `cj:<hash>` | 进度 job（见下） |
| `ct:<hash>` | 截过的原文字符串 |
| `cc:<hash>:<idx>` | 第 idx 段的结果 `{ text: 模型原始回复, split: { outline, archive } \| null }` |

job（`JOB_VERSION = 1`，`unfinishedJobs` 只认 `v === 1`）：

```
{ v, hash, purpose: 'continue'|'borrow'|'fork', title, mode: 'A'|'B', charset,
  size,    // 剩下的段实际按多少切（受模型上限、报错影响）
  target,  // 你设的每段字数（输入框）
  model,   // size 是按哪个模型算的
  tail, outline,
  cut,       // 作者在「只用到」里填的那句话（1.18.0 之前是章号数字），没截是 0
  cutEnd, cutTitle,   // 截到的位置（整本原文里的偏移）和那一章的标题（1.18.0，可缺）
  cutPercent, fullChars,   // 截到全书百分之几、整本多少字（1.20.0，可缺；改走向方式 B 从列表接回时用）
  chunks: [{ idx, start, end, chars, range, status: 'pending'|'done'|'suspect'|'failed', note? }],
  updatedAt,
  results: { book: { specs: [{ title, content, keys, constant }], status } | null,
             borrow: { setting, extracted: { keepCast, withStyle, names, style } } | null,
             fork: { query, end, title, percent,          // 分岔点：填的那句话、落到的位置（1.19.0，可缺）
                     built: { end, title, percent } | null,   // 条目是按哪一处生成的
                     gap: { end, idx, range, outline, archive } | null,   // 补读分岔点前那一截的结果
                     after } | null } }                   // 原作此后的走向（作者可能改过）
```

0.12.6 之前的进度没有 `target`，`applyJobToForm` 退回用 `size`。

### 每段回复（`splitReply` 实际认的写法）

标记行：行首最多 10 个非 `〓` 字符的装饰 + `〓 更新档案 〓`（标记内可有空白）+ 行尾任意字符。
**取每个标记最后一次出现**（模型常先复述一遍说明），两段先后不强求；没有大纲标记时，
档案标记之前的全部算大纲。任一段 tidy 后为空 → `null`（标 failed，note「找不到标记」）。

```
✓ 〓本段大纲〓\n……\n〓更新档案〓\n……【完】
✓ **〓更新档案〓**\n……\n### 〓本段大纲〓\n……        （顺序反过来、带装饰）
✗ 只有〓本段大纲〓、没有〓更新档案〓                 （返回 null）
```

### 生成条目（`parseContinuation`）

模型返回 JSON `{"foundation","lore":[{title,keywords,content}],"recap","state","style"}`，
经 `readJson`（容错：尾逗号、原样换行、后面跟别的 `{…}`）读出。lore 里 title 或 content 空的丢掉；
keywords 去重、去掉不足 2 个字的，全被去掉时用 title 兜底。读不出 JSON 抛「模型没有返回可读取的世界书结构」。

落成的条目（`buttons.build`）：

| 条目 | 来源 | 常驻 |
|------|------|------|
| `核心设定` | foundation（提示词限 800 字） | 是 |
| 人物 / 地点等 | lore，关键词触发 | 否 |
| `前情提要`（`RECAP_TITLE`） | recap，字数上限 `recapLimit` | 是 |
| `当前剧情状态`（`STATE_TITLE`） | `当前剧情状态｜截至原作<最后一章标题或「结尾」>\n` + state，上限 `stateLimit` | 是 |
| `原作文风样本`（`STYLE_TITLE`，可取消勾选） | `文风要点：` + style + 原文节选 `meta.styleSample` | 是 |

预览里清空某条就跳过它。续写建书时**不建**全书总纲条目，总纲由 `showPlanDialog` 之后补上。

### 对话元数据

```
volume.continuation = { title, lastVolume, lastChapter, lastChapterTitle, ending, planned }
                      // 改走向另有 kind: 'fork', forkPercent；last* / ending 都是分岔点那一章的
                      // renumbered: true（1.20.0，可缺）：原作每卷重编章号，lastChapter 写 0，新卷从第 1 章编
volume.borrowed     = { title, names, style, styleSample }
```

`continuation.kind === 'plan'`（加上 `planFrom`）是「规划后续卷」讨论复用的同一字段，写入方在 `index.js`，不在本分类。

### 全书总纲条目（`showPlanDialog` / `fillOutlineEntry`）

content = `OUTLINE_PREFIX` + 整理结果；`comment = 全书总纲`、`key = ['【全书总纲】']`、非常驻、
`scanDepth: 1`、`preventRecursion` / `excludeRecursion`、`ignoreBudget: true`（排纲时不能被预算挤掉）。
写入前比对：整理之后总纲被别处改过就拒绝写，要求重新整理。

## 不变量与易错点

- **`CHUNK_INSTRUCTIONS` 第四栏标题必须含「伏笔」二字**：`doubtsOf` 靠它判断档案有没有被截断。改栏名会让每一段都被判可疑。（`tests/chunking.test.js`「三条可疑检查」）
- **`MARK_OUTLINE` / `MARK_ARCHIVE` 同时出现在提示词、`format`、`markers` 和 `splitReply` 里**：`markers` 传给 `runTask` 是为了让文本清理在标记被正则吃掉时退回基础清理结果（`textfilter.js` 的 `filterOutput`）。改标记要四处一起改。
- **IndexedDB 键前缀**：`unfinishedJobs` 按 `cj:` 扫、`clearChunks` 按 `cc:<hash>:` 删；原作加料用同一个 localforage 实例的 `sj:` / `st:`。新增前缀不能和这几个撞。
- **改 job 结构要兼容旧进度**：`JOB_VERSION` 一加，旧进度在列表里直接消失（不删）。加字段时像 `target` 那样在读的地方兜底。
- **正在用的进度不能丢**：列表里的「丢弃」在 `job.hash` 相同时禁用。丢了以后内存里的进度还在，下一段会走 `archiveForChunk` 抛错。
- **`assertWritingChat(chat, …)` 在请求前后各查一次**：生成条目期间作者切了对话，结果不能落到别的对话上。
- **`nameCurrentChat` 必须是最后一步**：改名后对话 id 会变，之后再 `assertSameChat` 会对不上。
- **`decode` 的规则和导入大纲（`draft-dialog.js`）共用**：改一处两处都变。
- **`fillOutlineEntry` 被 `plan-dialog.js`、`light-dialogs.js` 引用**：改它的字段影响三处建总纲的地方。
- **改走向的 `FORK_HEAD` 出现在三处**：`forkMessage` 的标题、`FORK_PLAN_NOTE`、`plan-prompts.js` 改走向模板里的【原作此后的走向】。改一处要三处一起改，不然整理总纲时模型认不出哪条是参考。
- **`kind === 'fork'` 要先于一般的 `continuation` 判**：`promptSetFor`、`computeNext`、`describeVolume` 都是这样，反过来就走成续写的说法和后续卷模板。
- **`FORK_REF_LINE`（chunking.js）和 `FORK_REF_KEY`（constants.js）必须是同一个字符串**：一个在指令里，一个是条目关键词，对不上排纲时就调不出来，不报错。chunking.js 不引 constants.js，单测对一遍。
- **原作后文参考是插件条目**：`isLoreEntry`、`planning.js` 的 `isRetired`、`overview-data.js`、`wb-check.js` 的 `isPluginEntry` / `protectKeyEntries`、`book-workflow.js` 的保留名都认它（`isForkRefEntry`，按名字或关键词）。
- **`readParts` 带 `start` / `end`**：`forkParts` 靠它们分前后；`material()` 也改成用它，续写 / 借设定不受影响（多两个字段）。

## 相关单测

`tests/chunking.test.js`：
- `decode`（UTF-8、UTF-16 BOM、GB18030、零星坏字节仍按 UTF-8、UTF-8 BOM 去掉）、`hashText`
- `findChapters`、`bookInfo`（最后一章、最后一卷、无章节退回、一行写卷又写章）、`tailOf`
- `tailStart`（番外不占名额、认不出章节退回最后 6 万字）
- `composeChunkBody` / `seedArchive`、`splitReply`（顺序、装饰、取最后一次、拆不出返回 null）、`doubtsOf`
- `archiveForChunk`（读不到上一段结果时抛错）
- `composeMaterial` / `composeBorrowMaterial`、`parseContinuation`、借设定的 `borrowInstructions` / `parseBorrow` / `leakedNames` / `borrowMessage`

`tests/parser-edges.test.js`：`bookInfo` 跳过书末后记、番外，尾声、终章照常算正文。
`tests/spice.test.js`「续写只用到第几章」：`cutAtChapter`；「续写只用到哪里（按位置截）」：章号截出来和 `cutAtChapter` 一字不差、分卷重编每卷各列一条带卷名、章名与原句截到章末、标点对不上的原句、百分比落在卷标题上收到卷标题之前、认不出章节的书、截到最后一章等于全书、找不到与空输入。
`tests/chatname-draft.test.js`：`kind: 'continuation'` 的对话名是「书名 续写讨论」。
`tests/fork.test.js`（1.19.0）：`cutChoiceAt` 截在段的边界、`bookInfo` 的 `end`（分岔点很靠前也认得出章节、分卷重编时卷号取分岔点之前的）、`forkParts` 三种落点与配合 `makeChunks`、
`forkAfterText` 跨分岔点那段的说明、`composeMaterial` 的 fork 头、`forkMessage` 与 `firstBlank`、`searchOutlines`、`promptSetFor` 的 fork 分支与四个阶段、`chatTitle` 的 fork。
`tests/fork-ref.test.js`（1.20.0）：标记和关键词同一个字符串、`withPlanForkRef` 插在填写栏前且分栏填写照样拆得出、条目正文、插件条目的各份排除名单与保留名、
`seedArchive` / `composeMaterial` 的 `until`、`forkOutlineInstructions`、`renumbersByVolume`（卷后回到 1、连着编不算、「第一卷 第三章」一行、分岔在第一卷里按整本认、序章不打断）。

弹窗层（`continuation.js`）没有单测：暂停、切小重切、进度恢复只能在真酒馆里走一遍。
改走向在本地酒馆用假接口走过（1.19.0）：选用途后的界面、全书补档、搜大纲与「分岔在这一段之前」、分卷重编时挑第几处、分岔点在段中间的补读（只带到分岔点的原文、上一段的档案）、
分岔点在第一段里（空档案）、生成条目的请求里没有分岔点之后的内容、超长后文的压缩与压缩失败的退路、创建并绑定后的元数据 / 对话名 / 输入框、改走向模板、整理续写方向带 `FORK_PLAN_NOTE`、
开续写卷的卷号章号与上一卷结尾、从列表接回时恢复分岔点（含挑的第几处）、换分岔点和换用途时禁用创建。
1.20.0 走过：方式 B 的改走向（没填分岔点拦下、补档只补分岔点前两章且起始档案写明只用到分岔点、生成条目的资料标明大纲只用到分岔点、从大纲里摘后文、
建书后「原作后文参考」条目的关键词 / scanDepth / ignoreBudget、每卷重编时 lastChapter 0 与「下一步」说明）、开卷排纲指令带标记且酒馆调出了条目、
之后写正文的请求里没有条目内容、搜到的段里点到某一章、从改编原作「去改走向」（在已绑书的对话里先新开对话、用途和书都带过来、之前的进度认得）。没用真模型跑过。

## 改动时要同步

- 使用手册「续写已有小说」各小节（选原作和补档方式、每段正文最多多少字、暂停可疑段与被拦截、生成条目、续写讨论与续写卷、从中间改走向、模型）；借设定部分在「只借设定开新书」；「规划提示词」那一节列着改走向的四个阶段。
- `dialogs.js` 的 `showGuideDialog`：开书方式列表里「续写已有小说」那一条（提到「只用到 __ 为止」），以及「剧情模式怎么写（新建、导入、续写的书）」那一节。改流程或按钮名（开始补档 / 接受这一段，继续 / 重跑这一段 / 从头重来 / 生成条目 / 创建并绑定 / 提取设定 / 填进输入框 / 整理续写方向 / 开续写卷）时，手册和上手指南都要查一遍。
- `panel.js` 里 `continueBook` 的 desc；`index.js` 的 `computeNext` 文案。
- 原作后文参考条目：`doc/book/worldbook_entries.md` 的条目总表；排纲指令的标记：`doc/volume/volume_outline.md`。
- 提示词改动：`prompt-dialog.js` 的 `defaultText`（continueChunk / continueBuild / continuePlan / borrowBuild / forkAfter）会自动跟着变；`prompt-extras.js` 里对应条目的说明。
- 改 `continuation` 字段结构：`volume.js` 的 `readVolume` 规整、`index.js` 的 `computeNext` / `openVolumeChat`、`plan-dialog.js`、`plan-prompts.js` 的 `promptSetFor`。
