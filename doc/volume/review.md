# 独立审稿

> 类别：volume · 更新：2026-12-28 · 状态：已实现

可选步骤。单独发一次请求，**不带聊天记录**，结果显示在弹窗里、不进对话；意见可以删改后一键插进输入框，让写作模型在原对话里按意见改。
审稿模型看不到写作过程，才不会顺着写作时的思路替正文找理由；建议给它选一个和写正文不同的模型（任务 id `review`）。

除了本章本身，审稿还拿到写作模型看不到的「后续安排」，专门查泄露（人物提前知道暗线、提前写出后面的事）。这带来一个反向风险：
意见会原样交给写作模型，意见里复述后续安排就等于泄露。所以提示词禁止复述，插件本地再查一遍「意见有没有照抄后续章节卡」。

## 关键文件

| 文件 | 职责 |
|------|------|
| `review.js` | `runReview`（拼资料、发请求，弹窗和自动写本卷共用）、`showReviewDialog`、`writingGuide`（写作规范）、`bookSettings`（本书设置，读主书） |
| `discussion.js` | `REVIEW_INSTRUCTIONS`（审稿指令）、`futurePlan`（全书设定 + 后续安排）、`reviewContext`（上一章结尾 / 前几章摘要 / 未定稿章节）、`reviewLength`、`buildReviewRequest`、`revisionPrompt` |
| `evidence.js` | `reviewQuotes`（「位置」原句）、`quoteFound` / `normalizeForMatch`、`futureEchoes`（照抄后续章节卡检查） |
| `light.js` | `LIGHT_REVIEW_INSTRUCTIONS`（轻量模式的审稿标准）、`readLooks`（已用的花样） |
| `autopilot-logic.js` | `looksLikeReview` / `parseVerdict` / `hasIssues` / `dropEchoLines`（判断回复像不像审稿、取总体判断、自动删照抄行） |
| `llm.js` | `runTask`：附加要求（`review`）拼进 system、末尾任务提醒、回空自动重发一次（`EMPTY_REPLY`） |

## 流程 / 调用链

```
面板「独立审稿」→ index.js openReview
  chapterText = latestChapterReply(context)?.text ?? latestReply(context)
  └ showReviewDialog
      章节卡 = 按正文标题章号 formatCard（可改；改正文后 change 事件重填）
      「开始审稿」→ runReview(context, target, 正文, 卡文本)
          book = readBook(target.name)
          guide = writingGuide()             ← 写作角色绑的主世界书：常驻条目，没有常驻就全部启用条目，≤ GUIDE_LIMIT
          number = leadingChapter(正文) ?? nextCard(volume)?.number
          future = futurePlan(book, volume, number)
          settings = bookSettings()           ← 主书的〔本书设置〕：定位、正文要求、是否轻量、已用花样
          continuity = reviewContext({ chat, volume, number, textOf: messageText })
          request = buildReviewRequest(book, 正文, 卡, guide, future.text, {...})
          runTask('review', { system: REVIEW_INSTRUCTIONS 或 LIGHT_REVIEW_INSTRUCTIONS, user: request.user, format: … })
          → { text, raw, futureSources, extras, warnings }
      looksLikeReview(text) 为假 → 状态栏警告「可能没审完」
      runChecks()：实测字数 / 「位置」原句核对 / futureEchoes
      「插入输入框」→ 再查 futureEchoes，有就确认框 → revisionPrompt(意见, 卡上字数, countChars(正文)) + 'revise' 附加要求 → insertMain
```

自动写本卷 `reviewStep` 也调 `runReview`：不像审稿就抛 `RetryableError` 重审；`dropEchoLines` 直接删掉照抄后续章节卡的行（没人看确认框）；
总体判断「可以定稿」或 `hasIssues` 为假就不改稿直接定稿。审稿结果按正文哈希绑定，正文换了旧意见作废。

## 核心设计（为什么这样做）

- **必查 → 次查分层**（1.12.1）：必查是定稿后改起来代价大的（剧情、设定和常识、人物、泄露），次查（文风、篇幅）只提明显的。标准是**本书自己的设定和计划**，
  章节卡没写到的细节发挥不算问题。
- **设定和常识不分题材**：书里写明的设定优先于现实常识、真实历史、同类作品惯例；书里没写的分「以现实为底的部分」（按现实和正文时间点查）和
  「书里自造的部分」（按书里已有设定查）。拿不准的标「存疑」，建议写笼统，不猜一个具体说法去替换。修改建议不替作者点名型号、机构、年份——写作模型会照抄，点错就是新硬伤（1.11.1）。
- **全书设定完整带**：架空历史靠总纲第一卷之前的设定区分「作者有意改的历史」和「写错的史实」。原来只带总纲前 2 万字，后来 6 万，1.12.4 放到 10 万：
  截掉的部分没法靠「放进核心设定」解决——架空历史的改动多半是后面才发生的剧情，核心设定每章都发给写作模型，放进去等于提前剧透。
- **已写完的卷不带**：发生过的事剧情状态里都有，带上只占地方。
- **字数由插件数好写进请求**（1.11.1）：模型自己数中文字数偏差很大（实际近 4000 报「仅约 2450」），和改稿指令的上限打架。审稿只查偏短，长了不提、不建议压缩（作者定的）。
- **衔接资料**（1.12.1）：上一章结尾查开头接没接上；前几章摘要查情节重复；攒章定稿时带上写完没定稿的章节——剧情状态只更新到上次定稿，不带的话审稿会把这几章发生的事报成「和剧情状态矛盾」。
- **写作规范只从写作角色的主世界书找**：写正文时它一直跟着发，审稿不带的话「查文风」只能凭模型审美。和作品书同名时不取。
- **本书设置是停用条目**：按常驻条目取的作品设定里没有它，要单独带（`bookSettings` 读 `baseBookName`，重写副本按主书）。
- **回复不像意见要说出来**（1.12.2）：回空在 `runTask` 里自动重发一次，仍空报 `EMPTY_REPLY`；只回「好的」、半句话的，手动时状态栏提醒，自动写作重审——不能当「没意见」直接定稿。
- **意见编辑后插入前再查一遍**照抄：作者可能删改过意见，`futureSources` 保留本次审稿的来源。确认框开着时再点会排出第二个框，用 `inserting` 防重入。

## 数据格式

### 请求 user（`buildReviewRequest` 的 JSON 键，按顺序）

| 键 | 来源 |
|----|------|
| `作品设定` | 作品书里常驻、未停用、非空的条目（含核心设定、前情提要、写本章之前的剧情状态） |
| `本章涉及的条目` | `findCandidates(book, 正文)`（`lore.js`，按条目名和关键词命中，最多 30 条） |
| `写作规范` | `writingGuide`，没有写「（没有）」 |
| `本书定位` / `本书正文要求` / `本书文风` / `本卷写法` / `已用的花样` | 有才带；花样只在轻量模式；本书文风（1.25.0，本书设置的【文风】栏）只当次查「五、文风」的标准，规则里写明和写作规范冲突时以它为准 |
| `全书设定与时间线` | `futurePlan(...).setting` |
| `上一章结尾` / `本卷前几章摘要` / `还没定稿的章节` | `reviewContext` |
| `篇幅` | `reviewLength(正文, 卡).text`，如「本章正文实测 3980 字（插件数的：不算空白和章号标题行），章节卡要求约 3400 字，超出 17%（只查偏短，长了不算问题）。」 |
| `章节卡` | 弹窗里的卡文本，没有写「（无章节卡）」 |
| `后续安排` | `futurePlan(...).text`，没有写「（没有）」 |
| `本章正文` | 待审正文 |

### `futurePlan(book, volume, chapter)`

- 总纲条目：`comment === '全书总纲'`（`OUTLINE_TITLE`）或关键词含 `【全书总纲】`（`OUTLINE_KEY`），去掉固定开头 `OUTLINE_PREFIX`。
- `splitOutline` 按「第N卷」标题切：`head`（第一卷之前）= 全书设定，`capped` 到 `OUTLINE_HEAD_LIMIT = 100000` 字，超了末尾加「……（后面还有，没带）」，`settingCut` = 截掉的字数。
- 计划：卷号 `>= 当前卷` 的各段（`volume.volume` 为空时全带），截到 `FUTURE_OUTLINE_LIMIT = 20000`，标题【全书总纲·本卷及以后的计划】；
  总纲切不开卷时整份当后续安排，标题注明「没有分卷……里面写的全书设定和对历史的改动同样算本书设定」。
- 【本卷后续章节卡】：章号 `> chapter` 的卡，每行「第N章 章名｜必达：…｜收章：…」。`chapter` 为 `null` 时不带卡。
- `sources`：后续卡的 `must`、`end`、`scene`，**只用章节卡**查照抄（总纲里的设定和已发生的事不算泄露，分不清哪句是哪种）。

### `reviewContext`

| 常量 | 值 | 含义 |
|------|----|------|
| `ENDING_LENGTH` | `800` | 上一章结尾截多少字（`endingOf`，从段落开头截） |
| `RECENT_SUMMARIES` | `5` | 本章之前最近几章的定稿摘要 |
| `PENDING_LIMIT` | `15000` | 未定稿章节总量，从近到远取，远的截前面 |

上一章在本对话里取最后一版（`chapterTexts`，去标题行）；本章是本卷第一张卡或 `number <= startedThrough + 1` 时用 `volume.previousEnding`。

### 审稿回复

提示词要求每条：`位置：「正文原句」`（≤ 30 字逐字照抄）、问题、影响、局部修改建议；最后一行总体判断「可以定稿 / 小改后定稿 / 需要重写」。
`reviewQuotes` 只认 `位置[｜|:：]` 后面引号里的句子（别处引号多半在引设定或条目名），最多 50 句。
`parseVerdict` 只看最后三行；`hasIssues` = 去掉判断行后还剩 ≥ 10 个非空白字符；`looksLikeReview` = 有判断或有问题。

### 本地检查

- 「位置」原句：`quoteFound(quote, normalizeForMatch(正文), { normalized: true })`，找不到的逐条标出（多半是审稿模型记错位置，照改会改错地方）。规则见 `doc/volume/finalize.md`「原文依据」。
- 照抄后续章节卡：`futureEchoes(意见, sources, { minChars = 8, max = 5 })`：每个来源按 `，。！？；、,.!?;\n｜|：:` 切小句，去标点后 ≥ 8 字的小句出现在意见里算一处。
- warnings：`settingCut > 0` 时提醒设定太长、后面约 N 字没带给审稿，建议把和现实不同的设定挪到总纲前面。

### 改稿指令 `revisionPrompt(review, words, count)`

只改意见指出的地方；原稿 `count < wordRange(words).low` 时要求补足到范围（不加新事件、不改收章点）；不短时不设上限、要补直接补、不用从别处删。
另附五条约束：改名改设定全章一起改、新写的不编细节、以本书设定为准（意见要「改对」书里设定的不照做）、「存疑」写笼统、改过的段落和前后动作道具接得上。
收尾「第一行写章号与章名作为标题，之后只输出修改后的完整正文。」（正文类指令，会被加【定稿资料】钩子）。

## 不变量与易错点

- `runReview` 里的 warning 文案硬写着「审稿最多带 10 万字」，和 `OUTLINE_HEAD_LIMIT` 不联动；使用手册「独立审稿」也写着「约 10 万字以内」。改常量要三处一起改。守护：`tests/discussion.test.js`「太长的截断并注明」（断言 100000 和 settingCut）。
- `futureEchoes` 的来源只能是章节卡；把总纲加进去会把大量设定句判成「照抄」。守护：`tests/discussion.test.js`「sources 只来自章节卡」。
- `reviewLength` 和 `review.js` 插入时都用 `/字数[｜|:：]\s*(.+)/` 从卡文本里取字数：`formatCard` 输出 `字数｜约6000字`，改卡格式要确认这里还认得。
- 审稿指令里的「全书设定与时间线」「后续安排」「篇幅」「上一章结尾」等名字必须和 `buildReviewRequest` 的 JSON 键一致，模型按名字找资料。守护：`tests/discussion.test.js`「写进审稿请求」「审稿新增人物、衔接、重复、攒章、常见毛病几项」。
- `looksLikeReview` 是自动写本卷「没审就定稿」的唯一闸门；放宽它（比如空串也算）会让空意见直接定稿（1.12.2 修的就是这个）。
- 轻量模式换 `LIGHT_REVIEW_INSTRUCTIONS`，`format` 参数仍是剧情模式那句；两套指令都要保留「最后一行写总体判断」这类可被 `parseVerdict` 识别的约定，要核对 `light.js`。

### 关掉弹窗不丢结果（1.33.0）

`kind: 'review'`，用 `dialog-results.js` 的 `createKeeper`，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。自动填的正文和上次审的不是同一版时不自动恢复（意见对不上新稿），只显示「看上次的审稿意见」。「模型的原始输出」不存。

## 相关单测

- `tests/discussion.test.js`：`futurePlan`（设定单独完整给、已写完的卷不带、截断与 settingCut、不分卷总纲、chapter 为 null）、`reviewContext`（上一章最后一版、本卷第一章用开卷结尾、前几章摘要、攒章未定稿章节与截断）、`buildReviewRequest`、`reviewLength`、`revisionPrompt`、`REVIEW_INSTRUCTIONS` 的关键条款。
- `tests/evidence.test.js`：`reviewQuotes`、`futureEchoes`、`quoteFound`。
- `tests/autopilot-logic.test.js`：`parseVerdict` / `hasIssues` / `looksLikeReview` / `dropEchoLines`（属自动写作分类）。
- `tests/llm-empty.test.js`：回空重发（属模型调用分类）。

## 改动时要同步

- `docs/使用手册.md`「独立审稿」「审稿时的泄露检查」，审稿弹窗顶部两段说明（`showReviewDialog` 的 HTML）。
- `dialogs.js` 的 `showGuideDialog`「剧情模式怎么写」第 4 步提到独立审稿。
- 设置里「独立审稿」「按审稿意见修改」两条附加要求的说明（`prompt-extras.js` 的 `review`、`revise`）。
- 改审稿资料：同步自动写本卷（`autopilot.js` 的 `reviewStep`），两边共用 `runReview`，一般只改一处。
