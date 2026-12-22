# 续写已有小说：导入 → 补档 → 生成条目 → 续写讨论 → 续写卷（含只借设定、改写原作建大纲）

> 类别：continuation · 更新：2026-12-18 · 状态：已实现（1.21.0 删掉「从中间改走向」，补档多了「改写原作」用途）

作者手里有一本别人写完（或写到一半）的 txt，想接着写。写作循环（排纲、写本章、定稿、收卷）
只认世界书里的「核心设定 / 人物条目 / 前情提要 / 当前剧情状态」和对话元数据里的卷号、章号，
所以要先把原作「补档」成和自己写到这里一模一样的状态，然后接回正常的写作循环。

补档是把几十万到几百万字的原文喂给模型、滚动整理出一份档案，单次请求放不下整本，
所以要分段（分段规则见 `doc/continuation/chunking.md`），要能暂停、接着跑、熬过刷新页面。
同一套补档还服务另外两种用途（第一步的单选 `nww-purpose`）：「只借设定开新书」（`borrow`）补完不生成续写条目，而是提取纯设定素材；
「改写原作」（`adapt`，1.21.0）补完把各段大纲拼成一份原作大纲，存成导入大纲的底稿（之后的讨论、建书见 `doc/book/newbook.md`）。
`adapt` 不在用途栏里选，只从「从别人的小说开始」→「改写原作」进来。1.31.0 起续写和借设定也在面板的选择窗里先选好（`preset.purpose`），用途栏收起来；打开以前存的补档、用途对不上时才露出。1.19.0～1.20.2 的第三种用途「从中间改走向」（`fork`）在 1.21.0 删掉了，旧数据怎么兼容见下面「1.20 及以前的改走向」。

## 关键文件

| 文件 | 职责 |
|------|------|
| `continuation.js` | `showContinuationDialog`（三步弹窗：导入、补档、生成条目 / 提取设定 / 生成原作大纲；`preset` 选好用途）、`showPlanDialog`（整理续写方向写进全书总纲）、`fillOutlineEntry`（总纲条目的固定设置，`plan-dialog.js`、`light-dialogs.js` 也用） |
| `chunking.js` | 纯逻辑：`decode`、`hashText`、`findChapters`、`cutChoices` / `cutAt`（只用到哪里）、`cutAtChapter`（单测对照用）、`bookInfo`（`end` 参数现在只有单测在用）、`renumbersByVolume`、`makeChunks`、`tailStart`、报错识别与 `learnCap`、`CHUNK_INSTRUCTIONS`、`splitReply`、`doubtsOf`、`archiveForChunk`、`seedArchive` / `composeMaterial`（都带 `until`）、`continueBuildInstructions`、`parseContinuation`、`PLAN_INSTRUCTIONS`、借设定那一组 |
| `adapt.js` | 改写原作的纯逻辑（1.21.0）：这里用到 `adaptGroups`、`adaptCompressInstructions` / `adaptCompressRequest`、`assembleAdaptDraft`（内部用 `archiveForDraft`）、`adaptMessage`；建书用的 `ADAPT_REVISE_NOTE` / `ADAPT_BUILD_NOTE` / `parseAdaptKeep` 见 `doc/book/newbook.md` |
| `index.js` | 面板按钮入口 `openContinuation`（可带 `preset`）/ `openAdapt`（「改写原作」：先问有没有大纲，没有就 `openContinuation({ preset: { purpose: 'adapt' } })`）/ `openPlan` / `openContinuationVolume`；`computeNext` 里按 `volume.continuation` 决定「下一步」显示「整理续写方向」还是「开续写卷」（`kind === 'adapt'` 是「开第一卷」）；`describeVolume` 同理 |
| `book-workflow.js` | `createNovelBook`（建世界书）、`bindBook`、`nameCurrentChat`（对话改名「书名 续写讨论」） |
| `volume.js` | `readVolume` / `writeVolume`：`continuation`、`borrowed`、`draft` 存在对话元数据里 |
| `plan-prompts.js` | `promptSetFor`：有 `continuation` 的讨论（续写、改写原作建书后）用 `extend`（规划后续卷）；带 `draft.adapt` 的对话用 `adapt` |
| `tests/chunking.test.js` | 纯逻辑单测（见文末） |

## 流程 / 调用链

```
面板「从别人的小说开始」→ 选「续写已有小说」/「只借设定开新书」→ index.js openContinuation → showContinuationDialog
面板「从别人的小说开始」→ 选「改写原作」→ index.js openAdapt → askAdaptSource 选「没有，从原作 txt 建立」
  → （当前对话属于作品或聊过 → doNewChat）→ openContinuation({ preset: { purpose: 'adapt' } })
  ├ 打开时 unfinishedJobs() 扫 IndexedDB 里所有 cj:* → 列「保存的补档」（接着跑 / 打开 / 丢弃）
  ├ 第一步：选 txt → loadFile
  │     decode(arrayBuffer) → \r\n 统一成 \n → fullText
  │     useText()：按「只用到哪里」cutChoices 找到那一处（对得上几处时列出来挑，rememberedCut 落回上次挑的）→ cutAt 截成 text
  │                （adapt 不截，按整本算）
  │                meta = bookInfo(text)（字数、章数、最后一章、最后一卷、结尾、文风样本）
  │                hashText(text) 查 cj:<hash>：有 → applyJobToForm 把上次的方式/大纲/字数全带回
  ├ 第二步：开始补档 → run()
  │     newJob()：mode B 时 from = tailStart(text, tail)；makeChunks(text, actual, from)
  │               ct:<hash> 存原文、cj:<hash> 存进度
  │     循环：syncSize(chunk) → runChunk(chunk)
  │        previousArchive → archiveForChunk（第一段用 seedArchive(job.outline, cutUntil())）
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
  └ 第三步（改写原作，purpose = adapt）：生成原作大纲
        material() → adaptGroups(parts)：不超过 ADAPT_DRAFT_MAX 返回 null
          超了 → 每组 runTask('buildBook', promptId 'adaptDraft', adaptCompressInstructions(target), adaptCompressRequest) → 压成一节
        assembleAdaptDraft({ title, parts 或压过的各组, archive }) → [data-adapt-draft]（可改）→ job.results.adapt（不清进度）
        存进对话 → writeVolume({ draft: { …, adapt: { title } }, newBook: null }) → popup 关 → onInsert(adaptMessage)（光标在【想怎么改】下）
        之后的讨论、新建小说世界书 → doc/book/newbook.md「导入已有大纲」

续写讨论对话 → 下一步「整理续写方向」→ showPlanDialog
  discussionTranscript + 附件 → runTask('buildBook', promptId 'continuePlan', PLAN_INSTRUCTIONS)
  写入全书总纲：OUTLINE_PREFIX + 正文，fillOutlineEntry → continuation.planned = true
下一步「开续写卷」→ openContinuationVolume → openVolumeChat({ first: true, continuation: true })
  新对话：volume = lastVolume + 1，archivedThrough = startedThrough = lastChapter，
          previousEnding = continuation.ending
改写原作保留了前面一段（continuation.kind = 'adapt'，newbook.js 写）→ 下一步「开第一卷」→ 同样 openContinuationVolume
  （openFirstVolume 遇到 kind 'adapt' 也转过来）：volume = 0 + 1，章号接着保留的那一章，previousEnding 为空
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

### 失败分五类处理（`runChunk`）

| 报错 | 处理 | 为什么 |
|------|------|--------|
| 用户点「暂停」（`ABORT_NAME` 或 `stopRequested`） | 返回 `paused`，这一段留在 pending，继续时整段重发 | 大段请求一次几分钟，等它跑完再停太久；`AbortController` 当场中止 |
| `isBlockedError`（PROHIBITED_CONTENT、SAFETY、RECITATION…） | 标 `failed`、note「被模型拦截」，立刻停，提示换模型点「重跑这一段」 | 同一段发给同一模型重试结果一样，只白等 |
| `isTooLongError` | `learnCap` 记上限、`saveSettingsDebounced`，从这一段起切小重来 | 见 `doc/continuation/chunking.md` |
| `isGenericError`（只有 Bad Request 这类状态文字） | 段长 ≥ `MIN_CHUNK * 2` 时切到六成重来，**不记上限** | 中转站只回 statusText，证据不够 |
| `error.emptyReason` 是 `cut` / `regex` / `html`（1.22.3，见 `doc/architecture/models_and_requests.md`） | 标 `failed`，不重试，提示里写明「没有自动重试」 | 被最大长度截断、被正则或去卡片清空，原样重发结果一样；一段几万字，重试两次就是白花两次大请求的钱 |
| 其他 | 每 2 秒重试，最多 `RETRIES = 2` 次，再失败标 `failed` | 网络抖动；`emptyReason === 'thinking'`（思考完没写正文）也在这里，偶发的重发可能就好 |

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

### 改写原作：从原作建立大纲（第三种用途，1.21.0）

面板「改写原作」选了「没有，从原作 txt 建立」才进这里；选「有，直接粘贴」走导入大纲弹窗，不经过补档。
方案见 `doc/continuation/adapt_redesign.md`「二、改写」。这里只管把补档结果拼成底稿，讨论和建书和导入大纲是同一条路（`doc/book/newbook.md`）。

- **用途不在弹窗里选**：`adapt` 那个单选是 `hidden` 的，`refresh` 在 adapt 时把整个用途栏（`data-purpose-row`）藏起来，标题、介绍（`INTRO.adapt`）、第三步都换成改写的。
  改写是面板上单独的入口，再露出用途栏，作者会以为还要再选一次。`preset.purpose` 只认 `adapt` / `borrow`，别的按续写。
- **只能方式 A、不截**：要拼出整本的原作大纲。方式 B 只补最后几章，拼不出整本，两个方式单选都藏起来、没有进度时默认选 A；
  「只用到哪里」那一栏也藏起来，`useText` 在 adapt 时按空截法算（填过的内容留着，切回续写还在）。
  同一本书之前用方式 B 补过（`partialJob`）时「生成原作大纲」禁用，状态行提示「从头重来」或改用粘贴。
- **和续写共用进度**：指纹按整本算，同一本书续写时用方式 A 补过的进度，改写直接能用，反过来也一样。
- **太长就分组压缩**：讨论时每次请求都附上底稿，落修改时也要整份发出去，所以 `adaptGroups` 在各段大纲加起来超过 `ADAPT_DRAFT_MAX = 30000` 字时，
  按顺序把相邻几段并成一组（每组不超过 `ADAPT_GROUP_CHARS = 20000` 字，至少一段，单段超了也自成一组、不丢段），
  每组按它在总量里所占的份额压到 `target`（至少 300 字），一组一次 `runTask('buildBook', { promptId: 'adaptDraft' })`。
  压缩说明只让合并压缩、不改写（`adaptCompressInstructions`）：这是讨论时逐段定取舍的底子，模型替作者改了就看不出原作是什么样。
- **一组失败整个停下**：回空或报错时抛出，框里原来的底稿不动。拼了一半的底稿缺几段，讨论时模型会以为原作就是这样。
- **底稿的形状**（`assembleAdaptDraft`）：第一节「# 《书名》原作人物与世界观」= `CAST_NOTE` + `archiveForDraft(最后一段的档案)`，后面每段一节「# 原作 <range>」。
  - `archiveForDraft` 只留档案的人物表、世界观与设定、文风要点三栏（梗概和各段大纲重复，伏笔栏只是原作结尾时还没收的）；认不出栏目整份放进去。
  - `CAST_NOTE` 说明人物表是原作结尾时的状态、建条目只写初登场：照抄进人物条目，写第一卷时模型就知道谁后来死了。
  - 用 Markdown 一级标题分节：导入大纲按标题切节、落修改按节替换；标题以「原作」开头是 `ADAPT_REVISE_NOTE` / `ADAPT_BUILD_NOTE` 认「原作那几节」的约定。
- **生成后不清进度**：`job.purpose = 'adapt'`，底稿（连同作者手改的）存进 `job.results.adapt`，想重新生成不用再读一遍。
- **「存进对话」只进还不属于任何作品的对话**（绑了世界书、有 `role` / `continuation` / `borrowed` / 卷号 / 章节卡都拒绝），和导入大纲一样：底稿会和那边的数据混在一起。
  写 `volume.draft = { title, text, source: '书名（补档整理）', importedAt, adapt: { title } }`，同时 `newBook: null`（按旧底稿生成的建书中间结果作废）。
  弹窗关掉后 `onInsert(adaptMessage(title))`，光标停在【想怎么改】下（`firstBlank`）。`openAdapt` 进来之前已经在需要时 `doNewChat`，正常走不到拒绝那一步。

### 1.20 及以前的改走向（1.21.0 删掉）

1.19.0 加的「从中间改走向」（`purpose: 'fork'`、`continuation.kind: 'fork'`、「原作后文参考」条目）整套删掉了，改剧情走向改用「改写原作」。旧数据这样兼容：

- **保存的改走向补档进度**：`applyJobToForm`（`keepPurpose` 为假时）只认 `borrow`，`fork` 和 `adapt` 都按续写打开，补过的各段结果照样能用。改写进度不切到「改写原作」：那个用途会藏起整个用途栏，从续写入口打开时作者就切不回去了；改写只从面板「改写原作」进（`keepPurpose` 为真）。
- **已经建好书的改走向讨论对话**（`continuation.kind: 'fork'`）：`computeNext`、`describeVolume`、`promptSetFor` 都不再单独认它，退回普通续写讨论（「整理续写方向」「开续写卷」、`extend` 模板）。
  `last*` / `ending` 当年写的是分岔点那一章，开续写卷照样从那里接。
- **世界书里的「原作后文参考」**：不再是插件条目，排纲指令也不再加标记，所以不会被调出，作者可以删掉；体检可能会提醒它。见 `doc/book/worldbook_entries.md`。
- 进度里可能还留着 1.20.0 写的 `cutPercent`、`fullChars` 和 `results.fork`，现在不读也不写。

### 续写卷怎么接上原作

「创建并绑定」后对话元数据写入 `role: 'discussion'` + `continuation`。`computeNext` 据此：
`planned` 为假 → 「整理续写方向」；为真 → 「开续写卷」。开续写卷时
卷号 = `lastVolume + 1`（原作没认出卷就是 1），`archivedThrough = lastChapter`，
排纲指令里那句「已写到第N章，本卷从第N+1章开始编号」就从原作最后一章往下数；
`previousEnding` 用原作结尾。之后和正常写作完全一样。

分卷后章号重编的书（`bookInfo().renumbered`，`renumbersByVolume` 按**整本**认：卷标题之后章号比之前小），1.20.0 起写 `lastChapter: 0`、`renumbered: true`：
新卷进度从零算、排纲指令不加【章号】，模型从第 1 章排（和「规划后续卷」开的卷一样），`chapterFrom` 的「下一步」说明也跟着换。
按整本认是因为截在第一卷里时，截点之前还没出现过重编，但新写的一卷照原作的编法也该从 1 起。

改写原作保留了原作前面一段时，`newbook.js` 建书后写 `continuation.kind = 'adapt'`（`lastVolume: 0`、`lastChapter` = 保留到的那一章、`ending: ''`、`planned: true`），
复用这条开卷路：卷号从 1、章号接着保留的那一章编。`planned` 直接为真，因为总纲在建书时已经按讨论写好，不用再「整理续写方向」；
`ending` 为空，因为插件手里没有那一章的原文（底稿是大纲）。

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
{ v, hash, purpose: 'continue'|'borrow'|'adapt', title, mode: 'A'|'B', charset,   // purpose 1.20 及以前还可能是 'fork'，按续写打开
  size,    // 剩下的段实际按多少切（受模型上限、报错影响）
  target,  // 你设的每段字数（输入框）
  model,   // size 是按哪个模型算的
  tail, outline,
  cut,       // 作者在「只用到」里填的那句话（1.18.0 之前是章号数字），没截是 0
  cutEnd, cutTitle,   // 截到的位置（整本原文里的偏移）和那一章的标题（1.18.0，可缺）
  cutPercent, fullChars,   // 1.20.0 改走向写过，1.21.0 起不读不写
  chunks: [{ idx, start, end, chars, range, status: 'pending'|'done'|'suspect'|'failed', note? }],
  updatedAt,
  results: { book: { specs: [{ title, content, keys, constant }], status } | null,
             borrow: { setting, extracted: { keepCast, withStyle, names, style } } | null,
             adapt: { draft } | null } }   // 改写原作生成的原作大纲（作者可能改过，1.21.0）；旧进度可能还有 fork，不读
```

0.12.6 之前的进度没有 `target`，`applyJobToForm` 退回用 `size`。

### 每段回复（`splitReply` 实际认的写法）

标记行：行首最多 10 个非 `〓` 字符的装饰 + `〓 更新档案 〓`（标记内可有空白）+ 行尾任意字符。
**取每个标记最后一次出现**（模型常先复述一遍说明），两段先后不强求；没有大纲标记时，
档案标记之前的全部算大纲。任一段 tidy 后为空 → `null`（标 failed）。

拆不出时按 `chunking.js` 的 `splitFailure(text, complete)` 分三种（1.22.3），`splitFailureMessage` 给提示和 note：

| kind | 怎么认 | note / 提示 |
|------|--------|-------------|
| `cut` | 有标记、缺一块，没有【完】 | 「写到一半停了，缺档案/大纲」：多半撞上最大长度，调大或把「每段正文最多」改小 |
| `skipped` | 缺一块，但有【完】 | 「漏写了档案/大纲」：不是截断，调大没用，重跑一般就好 |
| `offTask` | 两个标记都没有 | 「没按格式写」：被预设带去写正文 / 扮演，或被拦，改预设条目或换模型 |

原来一律报「找不到档案标记，多半是没分两段或被带去写正文」，最常见的截断反而没提。
`splitReply` 和 `splitFailure` 共用内部的 `pieces` 切两块，判断口径一致。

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
                      // renumbered: true（1.20.0，可缺）：原作每卷重编章号，lastChapter 写 0，新卷从第 1 章编
                      // 1.19～1.20 改走向建的书还有 kind: 'fork', forkPercent（last* / ending 是分岔点那一章），现在当普通续写
volume.borrowed     = { title, names, style, styleSample }
volume.draft        = { title, text, source, importedAt, adapt: { title } }   // 改写原作「存进对话」写的底稿，格式同导入大纲
```

同一个 `continuation` 字段还有两种 `kind`，写入方都不在本分类：
- `kind === 'plan'`（加上 `planFrom`）：「规划后续卷」的讨论，写入方在 `index.js`；
- `kind === 'adapt'`（1.21.0）：改写原作讨论里定了保留原作前面一段，建书时写入，写入方在 `newbook.js`（`doc/book/newbook.md`）。
  `{ kind: 'adapt', title, lastVolume: 0, lastChapter: keep.chapter, lastChapterTitle: keep.through, ending: '', planned: true }`。
  `computeNext` / `describeVolume` 要先于一般的 `continuation` 判它，不然显示成「开续写卷」、说「原作写到…」。

### 全书总纲条目（`showPlanDialog` / `fillOutlineEntry`）

content = `OUTLINE_PREFIX` + 整理结果；`comment = 全书总纲`、`key = ['【全书总纲】']`、非常驻、
`scanDepth: 1`、`preventRecursion` / `excludeRecursion`、`ignoreBudget: true`（排纲时不能被预算挤掉）。
写入前比对：整理之后总纲被别处改过就拒绝写，要求重新整理。

## 不变量与易错点

- **性能（1.27.2）**：「查看各段结果」的摘要行只用进度里的字段，`<details>` 第一次展开时才从 IndexedDB 读内容，每跑完一段只更新那一行（以前每段都把全部段读一遍、重建显示，九十段一轮约四千次读）；展开过的行保持展开、内容按最新结果重读。`material()` 只留最后一段的档案（调用方只用它）。

- **`CHUNK_INSTRUCTIONS` 第四栏标题必须含「伏笔」二字**：`doubtsOf` 靠它判断档案有没有被截断。改栏名会让每一段都被判可疑。（`tests/chunking.test.js`「三条可疑检查」）
- **`MARK_OUTLINE` / `MARK_ARCHIVE` 同时出现在提示词、`format`、`markers` 和 `splitReply` 里**：`markers` 传给 `runTask` 是为了让文本清理在标记被正则吃掉时退回基础清理结果（`textfilter.js` 的 `filterOutput`）。改标记要四处一起改。
- **IndexedDB 键前缀**：`unfinishedJobs` 按 `cj:` 扫、`clearChunks` 按 `cc:<hash>:` 删。原作加料（1.22.0 重做，`spice-dialog.js`）在同一个 localforage 实例里用 `pj:` / `pt:`；1.14–1.20 的旧加料用过 `sj:` / `st:`，旧数据可能还留在浏览器里。新增前缀不能和这几个撞。
- **改 job 结构要兼容旧进度**：`JOB_VERSION` 一加，旧进度在列表里直接消失（不删）。加字段时像 `target` 那样在读的地方兜底。
- **正在用的进度不能丢**：列表里的「丢弃」在 `job.hash` 相同时禁用。丢了以后内存里的进度还在，下一段会走 `archiveForChunk` 抛错。
- **`assertWritingChat(chat, …)` 在请求前后各查一次**：生成条目期间作者切了对话，结果不能落到别的对话上。
- **`nameCurrentChat` 必须是最后一步**：改名后对话 id 会变，之后再 `assertSameChat` 会对不上。
- **`decode` 的规则和导入大纲（`draft-dialog.js`）共用**：改一处两处都变。
- **`fillOutlineEntry` 被 `plan-dialog.js`、`light-dialogs.js` 引用**：改它的字段影响三处建总纲的地方。
- **`kind === 'adapt'` 要先于一般的 `continuation` 判**：`computeNext`、`describeVolume` 都是这样，反过来就走成续写的「开续写卷」和说法。`promptSetFor` 不分，建书后都给 `extend`。
- **改写原作的底稿各节标题**：`assembleAdaptDraft` 写「# 原作 …」，`ADAPT_REVISE_NOTE` / `ADAPT_BUILD_NOTE` 靠「标题以『原作』开头」认原作那几节。改标题要连说明一起改，不然落修改会逐节改写原作、建书会把原作写法放进总纲。
- **底稿超长要压**：`ADAPT_DRAFT_MAX` 改大，讨论时每次请求和落修改都要多带那么多字；改小，压缩请求变多、细节丢得多。手册「改写原作」写着「超过 3 万字」，改了要一起改。
- **adapt 的进度不清**：「存进对话」之后不删 `cj:` / `ct:` / `cc:`，和借设定一样；要清只能「从头重来」或在列表里丢弃。
- **`readParts` 带 `start` / `end`**：1.19.0 给改走向加的，现在只是多两个字段，续写 / 借设定 / 改写都不用。

## 相关单测

`tests/chunking.test.js`：
- `decode`（UTF-8、UTF-16 BOM、GB18030、零星坏字节仍按 UTF-8、UTF-8 BOM 去掉）、`hashText`
- `findChapters`、`bookInfo`（最后一章、最后一卷、无章节退回、一行写卷又写章）、`tailOf`
- `tailStart`（番外不占名额、认不出章节退回最后 6 万字）
- `composeChunkBody` / `seedArchive`、`splitReply`（顺序、装饰、取最后一次、拆不出返回 null）、`doubtsOf`
- `archiveForChunk`（读不到上一段结果时抛错）
- `composeMaterial` / `composeBorrowMaterial`、`parseContinuation`、借设定的 `borrowInstructions` / `parseBorrow` / `leakedNames` / `borrowMessage`

`tests/parser-edges.test.js`：`bookInfo` 跳过书末后记、番外，尾声、终章照常算正文。
`tests/cut-book.test.js`「续写只用到第几章」（1.21.0 从删掉的加料单测里搬来）：`cutAtChapter`；「续写只用到哪里（按位置截）」：章号截出来和 `cutAtChapter` 一字不差、分卷重编每卷各列一条带卷名、章名与原句截到章末、标点对不上的原句、百分比落在卷标题上收到卷标题之前、认不出章节的书、截到最后一章等于全书、找不到与空输入。
`tests/chatname-draft.test.js`：`kind: 'continuation'` 的对话名是「书名 续写讨论」。
`tests/cut-book.test.js`（1.21.0，从删掉的两个改走向单测文件里留下和改走向无关的部分）：`bookInfo` 的 `end`（截点很靠前也认得出章节、分卷重编时卷号取截点之前的）、
`seedArchive` / `composeMaterial` 的 `until`、`renumbersByVolume`（卷后回到 1、连着编不算、「第一卷 第三章」一行、截在第一卷里按整本认、序章不打断）、续写讨论用 `extend`、卷对话不给模板。
`tests/adapt.test.js`（1.21.0）：`archiveForDraft`（只留三栏、带装饰的标题、认不出整份放）、`assembleAdaptDraft`（按一级标题分节、人物表前的说明）、
`adaptGroups`（不超不压、按比例分组、单段超大自成一组）与压缩请求带范围、`parseAdaptKeep`、`adaptMessage` 的光标位置、
`promptSetFor` 的 `adapt` 与建书后的 `extend`、`draftInjection` 的【原作大纲】、`readNewBook` 的 `keep`。

弹窗层（`continuation.js`）没有单测：暂停、切小重切、进度恢复只能在真酒馆里走一遍。
改写用途的弹窗部分（藏起用途栏和方式 B、分组压缩、一组失败停下、存进对话）也没有单测，只能在真酒馆里走一遍。

## 改动时要同步

- 使用手册「续写已有小说」各小节（选原作和补档方式、每段正文最多多少字、暂停可疑段与被拦截、生成条目、续写讨论与续写卷、模型）；借设定部分在「只借设定开新书」；改写用途在「改写原作」的「先要有一份原作大纲」（写着 3 万字、方式 A、补档进度不清）。
- `dialogs.js` 的 `showGuideDialog`：开书方式列表里「续写已有小说」「改写原作」两条（前者提到「只用到 __ 为止」），以及「剧情模式怎么写（新建、导入、续写的书）」那一节。改流程或按钮名（开始补档 / 接受这一段，继续 / 重跑这一段 / 从头重来 / 生成条目 / 创建并绑定 / 提取设定 / 填进输入框 / 生成原作大纲 / 存进对话 / 整理续写方向 / 开续写卷）时，手册和上手指南都要查一遍。
- `panel.js` 里 `continueBook`、`adaptBook` 的 desc；`index.js` 的 `computeNext` 文案；`draft-dialog.js` 的 `askAdaptSource` 文案。
- 提示词改动：`prompt-dialog.js` 的 `defaultText`（continueChunk / continueBuild / continuePlan / borrowBuild / adaptDraft）会自动跟着变；`prompt-extras.js` 里对应条目的说明。
- 改 `continuation` 字段结构：`volume.js` 的 `readVolume` 规整、`index.js` 的 `computeNext` / `openVolumeChat`、`plan-dialog.js`、`plan-prompts.js` 的 `promptSetFor`。
