# 作品世界书的条目组成

> 类别：book · 更新：2026-12-17 · 状态：已实现

插件把一本小说的全部「长期记忆」放在酒馆的一本世界书（作品世界书）里，靠条目名（`comment`）、
关键词（`key`）、是否常驻（`constant`）、是否停用（`disable`）四个字段区分条目的用途。
酒馆只认「常驻 / 按关键词触发 / 停用」三种发送方式，插件在这上面约定了一套固定条目：
哪些每次请求都发、哪些只在某种指令里调出、哪些停用后由插件自己取用拼进提示词。

这篇是全知识库的地基：**几乎每个流程都靠条目名找条目**。改一个条目名、改一个标记字符串、
把停用条目改成启用，都不会报错，只会让某个流程悄悄找不到数据或把计划发给写正文的模型。

## 关键文件

| 文件 | 职责 |
|------|------|
| `constants.js` | 跨文件共用的条目名与标记：`OUTLINE_KEY`、`STATE_TITLE`、`OUTLINE_TITLE`、`OUTLINE_PREFIX`、`RECAP_TITLE`、`REVIEW_TITLE_RE`、`STYLE_TITLE`、`BUDGET_EXEMPT_TITLES`。不引用酒馆模块，纯逻辑文件才能脱离酒馆测试 |
| `book-workflow.js` | `createNovelBook` 建书时给每类条目设字段（常驻、停用、`ignoreBudget`、总纲的 `scanDepth`） |
| `lore.js` | `isLoreEntry`：哪些条目算「人物等普通条目」；定稿时人物条目的增改（`applyLoreChanges`） |
| `world-state.js` | `findState` / `updateState`：当前剧情状态条目 |
| `volume-close.js` | `CORE_TITLE`、`ESTABLISHED_HEADING`、`reviewTitle` / `reviewKeys`、`findOutlineEntry`、`findByTitle`、`stripOutlinePrefix`、`applyClose`（收卷写回卷回顾、前情提要、核心设定、总纲） |
| `book-rules.js` | `BOOK_RULES_TITLE` 及旧名，见 `doc/book/book_rules_and_threads.md` |
| `threads.js` | `THREADS_TITLE`，见 `doc/book/book_rules_and_threads.md` |
| `wb-check.js` | 原书条目：`IMPORTED_FIELD`、`SOURCE_TITLE`、`RECENT_MARK`、`splitRecent` / `withRecent`、`importedUids` |
| `light.js` | 轻量模式的 `PERSONA_TITLE = '人设'`、`LOOKS_TITLE = '〔看点〕'` |
| `history.js` | `SNAPSHOT_PREFIX`、`SNAPSHOT_INFO_TITLE`、`FULL_CONTENT_FIELD`、`WORK_BOOK_RE` |
| `outline-patch.js` | `splitOutline` / `headingNumber`：总纲按「第N卷」切卷（细节归规划类文档） |

## 条目总表

| 条目名（`comment`） | 常量 | 发送方式 | 关键词 | 谁建 / 谁写 | 谁读 |
|---|---|---|---|---|---|
| `当前剧情状态` | `STATE_TITLE` | 常驻 | 无 | 首次定稿时 `updateState` 新建；每章定稿整条替换 | 酒馆每次请求都发；面板状态、收卷、故事线整理、定稿草稿校验 |
| `全书总纲` | `OUTLINE_TITLE` + key `OUTLINE_KEY` | 关键词触发，`scanDepth: 1` | `【全书总纲】` | 建书、续写生成、收卷修订、整理进总纲 | 只在含 `【全书总纲】` 的指令里被酒馆调出；收卷 / 规划 / 审稿 / 故事线整理由插件直接读 |
| `核心设定` | `CORE_TITLE`（`volume-close.js`） | 常驻 | 无 | 建书（模型的 `foundation`）；收卷追加【写作中确立的设定】 | 每次请求都发 |
| `前情提要` | `RECAP_TITLE` | 常驻 | 无 | 第一次收卷时 `applyClose` 新建，之后每次收卷整条重写 | 每次请求都发 |
| `第N卷回顾` | 匹配 `REVIEW_TITLE_RE` | 关键词触发 | `reviewKeys(n)` | 收卷 `applyClose` | 提到卷名时调出；`volumeReviews` 用它数已收几卷 |
| 人物 / 地点 / 组织等 | 无（`isLoreEntry` 判定） | 关键词触发 | 全名 + 独特别名 | 建书、定稿、收卷退役 | 酒馆按关键词调出；定稿时只发本章提到的 |
| `〔本书设置〕` | `BOOK_RULES_TITLE` | **停用** | 无 | 建书、本书设置弹窗、体检、轻量开书 / 升级 | 插件在排纲、写正文、审稿时取各栏 |
| `〔故事线〕` | `THREADS_TITLE` | **停用** | 无 | 建书、故事线弹窗、收卷、整理进总纲 | 插件在排纲、写正文、规划时取 |
| `原作文风样本` | `STYLE_TITLE` | 常驻 | 无 | 借设定开书勾了「带上原作文风」、续写 | 每次请求都发 |
| `人设` | `PERSONA_TITLE` | 常驻 | 无 | 轻量开书 | 每次请求都发 |
| `〔看点〕` | `LOOKS_TITLE` | 停用 | 无 | 轻量开书 | 轻量模式排批次时插件取用 |
| `〔来源〕` | `SOURCE_TITLE` | 停用 | 无 | 用现成世界书开书 | 1.9.0 之前的书靠它认原书条目 |
| `〔快照信息〕` | `SNAPSHOT_INFO_TITLE` | 停用 | 无 | 只在快照书（`〔快照〕书名·…`）里 | 回退 / 重写读快照元数据 |

`BUDGET_EXEMPT_TITLES = ['当前剧情状态', '全书总纲', '前情提要', '核心设定', '人设']`：
`createNovelBook` 建这几个名字的条目时设 `ignoreBudget: true`。原因见 `constants.js` 注释：
触发的条目一多超出世界书预算，酒馆会按顺序挤掉一部分且不提示，挤掉的是剧情状态，模型就不知道写到哪了。

**「原作后文参考」1.21.0 起不再是插件条目**：1.20.0 改走向「创建并绑定」时建过这条（key `【原作后文参考】`、`scanDepth: 1`、`ignoreBudget`），
只在排纲指令带同名标记时被调出。1.21.0 删掉改走向，`FORK_REF_KEY` / `FORK_REF_TITLE` / `isForkRefEntry` 都删了，排纲指令不再加标记，
所以旧书里那条不会再被调出，作者可以删掉。它也不在各份排除名单里了：体检可能会提醒它，插件其他地方把它当一条普通的关键词条目。

## 各条目的格式与约定

### 当前剧情状态

- 正文第一行固定是 `当前剧情状态｜截至第N章`（`formatState` 拼出来），面板用
  `^当前剧情状态｜截至(.+)$`（多行模式）取「截至哪章」显示。改这一行的写法，面板就显示「（未标章号）」。
- 只写「此刻的处境」：接续点、时间、人物此刻在哪 / 在做什么、伤势、信息差、道具去向、伏笔。
  身份、境界、关系、长期目标归人物条目（两处各写一份会互相矛盾）。生成与压缩规则见 `doc/book/world_state.md`。
- `findState` 发现两条同名会直接抛错，要求只留一条。

### 全书总纲

- 条目名 `全书总纲`，`key: ['【全书总纲】']`，`constant: false`，另设
  `scanDepth: 1, preventRecursion: true, excludeRecursion: true`（`createNovelBook`；续写那边是 `continuation.js` 的 `fillOutlineEntry`，字段一致且显式带 `ignoreBudget`）。
- `scanDepth: 1` 让酒馆只扫最新一条消息：开卷排纲模板（`index.js` 的 `'开卷排纲'`）、回退重排（`volume.js` 的 `replanPrompt`）
  都以 `OUTLINE_KEY` 开头，总纲只在这几次被调出。写正文时不调出 —— 总纲是未来计划，写正文的模型看到会提前写。
  （对照酒馆源码：`WorldInfoBuffer.get` 用 `entry.scanDepth` 取最近几条消息，1 就是最新一条。但 `scan` 为真的扩展注入和递归内容另外拼在后面，
  不受 `scanDepth` 限制 —— 所以总纲还设了 `excludeRecursion`，`volume.js` 的 `scanText` 要去掉 `OUTLINE_KEY`。）
- 正文固定以 `OUTLINE_PREFIX` 开头：
  `【未来剧情规划】以下为作者确认的大纲，涉及的后续剧情按计划处理。\n`，提醒模型这是计划不是事实。
  插件读总纲给模型改写之前先 `stripOutlinePrefix` 去掉（只认开头），写回时再加上（`applyClose`、`proposedEntries`）。
- 找总纲条目统一用 `findOutlineEntry`：**条目名是 `全书总纲` 或 key 含 `【全书总纲】` 任一即可**。
- 按卷切分只认「第N卷」开头的标题行（`outline-patch.js` 的 `headingNumber`）：行首允许 `#*>【[（(「` 等修饰，整行不超过 60 字，
  不以 `。！？…` 结尾，`第8卷之后：待定` 和 `第一卷～第三卷：少年篇` 这类不算；卷号只往大走。
  写成「卷一」「第一部」「Part 1」的切不开（导入大纲时 `draftVolumeCheck` 会提醒）。
  切不开时收卷、规划后续卷只能整份重写总纲，长总纲会被压缩。
- 建书时 `BUILD_BOOK_INSTRUCTIONS` 要求：只规划到第 N 卷又没说结束时末尾写 `第N卷之后：待定`，不替作者补结局；
  暗线标「读者未知 / 角色未知」。导入大纲建书时还会有一段 `【信息差标注】`（`secretsBlock`），放在第一卷之前。

### 核心设定

- 条目名 `核心设定`，常驻，无关键词。建书时内容是模型的 `foundation`：`FOUNDATION_RULE` 要求核心前提、世界规则、题材基调
  800 字以内，末尾可另附「和现实或真实历史不同的地方」清单（另占 800 字以内）。理由：核心设定常驻，写正文和审稿都看得到；
  只放总纲的话写正文的模型看不到，会照真实历史写，审稿还会把书里的改动报成错误。
- 收卷时在末尾维护一段，标题行是 `ESTABLISHED_HEADING = '【写作中确立的设定】'`（独占一行），下面每行一条，
  以 `第N卷：` 开头，推翻旧设定的行末写 `（取代：原来的说法）`。
  这一段的范围 = 从标题行到下一个独占一行的 `【…】`（1–20 字）或末尾（`establishedRange`）。
  收卷写回用 `replaceEstablished` 整段替换，核心设定其他内容不动；整段清空就去掉这一段。
- 和原书同名的 `核心设定` 在复制原书时会被改名为 `核心设定（原书）`（`wb-check.js` 的 `importedTitle`），不和插件的撞名。

### 前情提要与卷回顾

- `前情提要`：常驻，`key: []`。每次收卷整体重写成新的短版（不追加，否则只增不减）。
- `第N卷回顾`：`comment = reviewTitle(n)`，`key = reviewKeys(n)` = `['第N卷回顾', '第N卷', '第{中文数字}卷']`（`toChineseNumber` 只转 1–99），
  `constant: false`，`excludeRecursion: true`。不常驻，提到卷名时才调出。
- 两者由收卷流程管（`volume-close.js`），`isLoreEntry` 把它们排除在每章定稿的条目更新之外。

### 人物、地点等普通条目

- 判定函数 `isLoreEntry`：未停用、非常驻、条目名不是剧情状态 / 总纲 / 前情提要 / 卷回顾、key 不含 `【全书总纲】`。
  所以停用条目（本书设置、故事线、看点、来源）和常驻条目（核心设定、人设、文风样本）都自动不算。
- 建书时（`proposedEntries`）：关键词去掉单字（`[...key].length >= 2`）、去重，一个不剩就用条目名；
  关键词写成字符串时按 `、,，;；/` 和空白拆开（`keywordList`）。字段 `constant: false, position: 1, addMemo: true, matchWholeWords: false`。
- 定稿新建（`applyLoreChanges`）额外设 `preventRecursion: true`：人物条目里常提到别的人名，开递归会连锁触发一串条目。
  建书时 `createNovelBook` 不设这一项。
- 写正文时怎么被调出：酒馆扫聊天里最近几条消息（上一章正文、写本章指令）；1.22.2 起还扫当前章节卡（`volume.js` 的 `scanText`，
  见 `doc/volume/volume_outline.md`「世界书扫描」）。核心设定常驻且没设 `preventRecursion`，酒馆开着递归扫描时，它提到的名字会连带调出一批条目，
  建书时的人物条目再往下调一层（一本五百条的真实世界书实测每章约 150 条、5 万字）。
- 内容约定（`LORE_RULE` / `LORE_INSTRUCTIONS`）：只写登场时就成立、会持续一段时间的设定，`ENTRY_LIMIT = 300` 字以内；
  称呼单写一行，例：`称呼：对某人，人前叫『师尊』，私下叫名字，亲密时叫『夫君』`，旧叫法删掉。
  人物之后会经历什么不进条目、进总纲对应的卷：条目写正文时会被调出，写进去模型会提前暗示。
- 说话行（1.27.0，只对填了【文风】的书，作者在本书设置「人物说话」里写）：人物条目开头 `说话：……`（主要人物 80 字、其余 40 字）、
  `对主角：……`（30 字，只写此刻）。不算进 300 字上限；定稿、AI 倒推发请求时拆掉、解析时拼回（`voice.js` 的 `splitSpeech` / `withSpeech` / `setSpeech`），模型改不到。
- 收卷「退役」：停用（`disable = true`）或缩成一行；缩之前把原文存进条目字段 `FULL_CONTENT_FIELD = 'novelWorkflowFull'`
  （已有就不覆盖，留最早那份完整的），规划新卷时人物回归要靠它恢复。

### 原书条目（用现成世界书开书）

- 条目上打 `IMPORTED_FIELD = 'novelWorkflowImported'`（值 `true`）。`importedUids` 先认这个标记；一个都没有时才退回读
  `〔来源〕` 条目里的编号名单（1.9.0 之前的书）。不能只靠编号：原书条目删掉后酒馆新建条目取最小空号，新人物会被当成原书条目。
- 原书设定一个字都不改。定稿时人物有长期变化，只在条目末尾维护一段 `RECENT_MARK = '【近况】'`：
  `withRecent(base, recent)` 拼成 `原书设定\n\n【近况】\n近况内容`，近况为空不留标记。
  `splitRecent` 认行首的 `【近况】`，后面可以同一行接冒号和内容。
- 近况上限 `RECENT_LIMIT = 200`；模型给的近况超过 `RECENT_LIMIT * 1.5` 字视为整条重写，不采用（`lore.js` 的 `recentChange`）。
- 原书里和插件条目同名的（`PLUGIN_TITLES` 或本书设置的新旧名）复制时加后缀 `（原书）`。

### 停用条目

`〔本书设置〕`、`〔故事线〕`、`〔看点〕`、`〔来源〕`：`disable: true, constant: false, key: [], keysecondary: []`。
停用是为了不让酒馆每次自动发出去，内容只在该出现的地方由插件插进提示词。
它们跟着书走，整本书备份、快照、重写副本都自然带上。格式见 `doc/book/book_rules_and_threads.md`。

## 不变量与易错点

1. **条目名就是主键**。几乎所有查找都是 `String(entry.comment).trim() === 某常量`。作者在酒馆里给条目改名，对应流程就找不到它
   （总纲例外：key 含 `【全书总纲】` 也算）。
2. **〔本书设置〕和〔故事线〕必须保持停用**。设计上它们的各部分只在特定位置由插件插入（排纲要求只进排纲指令、
   故事线的全书走向不进写正文的注入）；让酒馆自己发出去就破坏了这个分工。`applyRules` / `applyThreads` 写回时会强制改回 `disable = true`。
3. **总纲不能变成常驻，也不能去掉 `scanDepth: 1`**：否则写正文时也会带上后续计划，模型提前写、审稿查泄露失去意义。
4. **`OUTLINE_PREFIX` 只在开头**：`stripOutlinePrefix` 用 `startsWith` 判断；前面多一个空行就去不掉，改写后会出现两个前缀。
   （`discussion.js` 的 `futurePlan` 用的是 `.replace(OUTLINE_PREFIX, '')`，和 `stripOutlinePrefix` 口径不完全一样。）
5. **建书时 lore 里出现保留名会整份作废**：`proposedEntries` 遇到 lore 条目名是 `当前剧情状态`、`全书总纲`、本书设置新旧名、`〔故事线〕`
   直接抛错要求重新生成（不是只跳过这一条）。这里的前两个名字是字符串字面量，不是常量；`lore.js` 的 `parseLoreResponse` 里 `'全书总纲'` 也是字面量。
6. **`ignoreBudget` 只在新建时设**：`updateState` 只对新建的剧情状态设，已有条目不动（酒馆模板默认 false，分不清是没设过还是作者关的）。
   `applyClose` 新建 `前情提要` / `核心设定` 时**没有**设 `ignoreBudget`；老书要靠「世界书体检」的 `protectKeyEntries` 补上。
7. **`isLoreEntry` 的排除名单和「插件条目」名单不止一份**：`lore.js` 的 `isLoreEntry`、`planning.js`、`overview-data.js`、
   `wb-check.js` 的 `PLUGIN_TITLES` 各有一份。新增一种插件条目时要逐处加，否则它会被当成人物条目送去定稿更新、退役或体检分类。
8. **`assertNovelBook`**：书里有条目名为 `通用正文写作规范` 的，判定为跨书共用的写作规范书而不是作品书，`findState` 直接抛错。

## 相关单测

- `tests/lore.test.js`：`isLoreEntry` 排除名单；`findCandidates` 按出现次数排序、支持 `/正则/`、上限 `MAX_CANDIDATES = 30`；
  `parseLoreResponse` 拒绝非候选改写、重名新建、单字关键词；`applyLoreChanges` 被手改过 / 已删 / 改名的跳过；`constantChars` 只数常驻且未停用。
- `tests/book-rules.test.js`、`tests/threads.test.js`：两个停用条目不进退役、不进人物条目更新；建书时 lore 冒出本书设置名字算格式错误。
- `tests/wb-check.test.js`：`splitRecent` / `withRecent`、`importedUids`（标记优先于〔来源〕）、近况合并。
- `tests/volume-close.test.js`：卷回顾标题与关键词同时认两种数字；`findOutlineEntry` 按标题或 `【全书总纲】` 关键词找；
  【写作中确立的设定】追加在核心设定末尾、重复行不加；`applyClose` 核心设定被手改过就跳过、没有就新建常驻条目。

## 改动时要同步

- 新增或改名任何插件条目：`constants.js`（跨文件的放这里）、`lore.js` 的 `isLoreEntry`、`planning.js` 与 `overview-data.js` 的跳过名单、
  `wb-check.js` 的 `PLUGIN_TITLES`；需要不受预算限制的加进 `BUDGET_EXEMPT_TITLES`。
- 改 `OUTLINE_PREFIX`：老书的总纲开头还是旧前缀，`stripOutlinePrefix` 认不出会叠加前缀，需要兼容旧值。
- 改总纲卷标题规则：同步 `draft.js` 的 `draftVolumeCheck` 提示文字、`docs/使用手册.md`「导入已有大纲」「规划提示词」「总纲按卷合并」。
- 使用手册「新建小说世界书」一节列了建书生成的条目清单；`dialogs.js` 的 `showGuideDialog` 也提到本书设置和故事线会自动填好。
