# 本书设置与故事线

> 类别：book · 更新：2026-12-28 · 状态：已实现

两张「跟着书走、但不让酒馆自动发」的表，都存成作品世界书里的**停用条目**，由插件在特定位置插进提示词：

- **本书设置**（`book-rules.js`，条目 `〔本书设置〕`）：这本书的定位（核心看点 / 节奏 / 结构）+ 每卷都要重复交代的要求。
  定位决定排纲、审稿往哪边使劲：同一套排纲指令，爽文要主线快、隔几章一次回报，慢热言情要大部分篇幅给关系和日常。
  不按题材分版本（题材列不全，也框住作者），而是让作者用自己的话写核心看点，再从两个小选项里挑节奏和结构。
- **故事线**（`threads.js`，条目 `〔故事线〕`）：主线、感情线、配角线、单元故事各走到了哪一步。
  支线不是被模型否掉的，是被慢慢忘掉的：总纲只是计划，前情提要每卷都精简，剧情状态只记此刻、接近上限还会删已了结的线索，
  配角的感情线在这几处都没有稳定位置。

分工（一件事只有一个归属）：总纲 = 计划；故事线 = 进度；人物条目 = 长期设定；剧情状态 = 此刻的处境。

## 关键文件

| 文件 | 职责 |
|------|------|
| `book-rules.js` | `BOOK_RULES_TITLE`、`PACES` / `STRUCTURES` / `MODES`、`parseRules` / `formatRules` / `readRules` / `applyRules`、`changedRules`（弹窗只写改过的栏）、`mergeMigrated`（体检整理的要求并进来：规则进正文要求、口吻进文风）、`keepRules`、`positionText`、`withPlanRules`、`writeRulesBlock`、`voiceBlock`（1.25.0 文风）、`isLight` |
| `book-rules-dialog.js` | 「本书设置」弹窗 `showBookRulesDialog`（填了文风时多一个「人物说话」按钮，1.27.0）；`loreNames` / `voiceNote`（文风栏的本地检查提示，`voice-dialog.js` 也用） |
| `threads.js` | `THREADS_TITLE`、`THREAD_TYPES`、`MAX_ACTIVE`、解析 / 格式化 / 写回、状态与冷落判断、排纲与写正文的注入块、收卷合并、两段提示词 |
| `threads-dialog.js` | 「故事线」弹窗 `showThreadsDialog`、`buildExtractRequest`（AI 整理） |
| `index.js` | `planRules` / `planThreads`（排纲时现读）、`outlineTemplate` / `replanTemplate`、`readBookRules` 与面板刷新时设置注入 |
| `volume.js` | `setWriteRules(write, voice)` / `setThreads` 缓存 + `applyInjection`：写正文时的注入 |
| `closing.js` | 收卷时更新故事线进度 |
| `planning.js` / `plan-dialog.js` | 规划后续卷：讨论注入带故事线；「整理进总纲」时合并线的变化 |
| `review.js` | 审稿带上定位、正文要求和文风（`bookSettings`） |
| `voice.js` / `voice-dialog.js` | 文风对话「整合进世界书」写【文风】栏，见 `doc/craft/book_style_requirement.md` |

## 本书设置

### 条目格式

条目字段：`comment: '〔本书设置〕', disable: true, constant: false, key: [], keysecondary: [], addMemo: true`。
1.1.0 叫 `〔本书要求〕`（只有两栏），`isRulesTitle` 新旧都认，保存一次就改成新名。

栏目顺序固定（`SECTIONS`），单行栏目标记和值同一行，多行栏目标记独占一行，栏目之间空一行：

```
【核心看点】
两人从互相嫌弃到离不开

【节奏】张弛

【结构】

【排纲要求】
每章 3000 字左右；每卷安排一段扮猪吃虎

【正文要求】

【文风】
叙述紧贴主角，吐槽从他嘴里出来
```

- `【模式】` 是 optional 栏，排在最前，只有轻量书才写一行 `【模式】轻量`（`MODES = ['轻量']`）；空 = 剧情模式（老书都是）。
- `【文风】`（`voice`，1.25.0）也是 optional 栏，排在最后：空着不写这一行，没用文风功能的书条目一字不变。有内容就算这本书启用了文风。
- `formatRules` 对非 optional 栏**空着也写标记**（上例的 `【结构】`、`【正文要求】`）。
- 合法值：`PACES = ['紧凑', '张弛', '舒缓']`，`STRUCTURES = ['长线', '单元', '混合']`。不在列表里的值 `normalize` 成空串，不把怪值塞进提示词。

### 解析规则（`parseRules`）

作者可能在酒馆世界书界面里直接改这个条目，所以解析宽容，但有两条防误吞规则：

1. 标记正则 `^\s*【(模式|核心看点|节奏|结构|排纲要求|正文要求|文风)】(.*)$`，前后空格、CRLF 都认。
2. **只认按固定顺序往后走的标记**：排纲要求里冒出来的 `【节奏】前三卷慢` 是倒回去了，算正文。
3. **单行栏目的值必须是合法选项或空**：`【节奏】前三卷慢` 不是选项，算正文。
4. 一个标记都没认出来：整段当排纲要求（1.1.0 之前手写的、只写了一段话的）。
5. **`【文风】` 只认独占一行的**（`SECTIONS` 里 `bare: true`）：它排在正文要求后面，按顺序规则老书【正文要求】里一行「【文风】轻松一点」会被划进新栏，正文要求就悄悄少一行。

不加 2、3 的话，那几行会被当成节奏栏、又因不合法被丢掉，保存一次就悄悄没了（CHANGELOG 1.6.3 修过）。
反例：把 `【核心看点】` 写在 `【节奏】` 后面，它会被当成节奏栏之后的正文，而不是核心看点。

### 写回（`applyRules`）

- 全部栏都空 → 删掉条目，返回 `'removed'`（不留空壳）。
- 已有 → 改内容、强制 `comment = BOOK_RULES_TITLE`、`disable = true`，`syncOriginal` 同步 content 和 comment；内容、停用、名字都没变返回 `'unchanged'`。
- 没有 → 用酒馆的 `createEntry` 建（测试里不传则手拼最少字段）。
- 返回值 `'created' | 'updated' | 'removed' | 'unchanged'`，弹窗只在不是 `unchanged` 时才 `saveBookData`。

### 用在哪

| 场合 | 用哪几栏 | 怎么进提示词 |
|---|---|---|
| 开卷排纲、回退后重排（`index.js` 的 `outlineTemplate` / `replanTemplate`） | 定位 + `plan` | `withPlanRules`：插在指令里第一个 `\n\n【`（作者要填的卷号、调整等栏）之前，块名 `【本书定位】`、`【本书排纲要求】`；作者在输入框里看得到、可以临时改 |
| 写正文（`volume.js` 的 `applyInjection`） | `voice`、`write` | `voiceBlock` → `【本书文风】…` 在前，`writeRulesBlock` → `【本书正文要求】…` 在后，和章节卡一起注入（`setExtensionPrompt`，深度 1）；只在有当前章节卡时带。文风放深度 1 是第一期的选择，方案里写的是深度 1 / 2 要实测 |
| 审稿（`review.js` 的 `bookSettings`） | 定位、`write`、`voice`、是否轻量 | 舒缓的书不把「冲突不够」当问题；`voice` 进请求的「本书文风」，只当次查「文风」的标准 |
| 文风对话的试写（`voice-dialog.js` 的 `voiceRulesNote`） | `write`、`voice` | 「试写对比」「专项调整」插入时附在末尾：讨论对话没有章节卡，不注入正文要求 |
| 轻量模式排一批（`index.js` 的 `batchPrompt`） | 定位、`plan` | 见轻量模式文档 |
| 模式判断 | `mode` | `isLight` 决定面板 / 自动写作走轻量流程 |

为什么要求分两栏：排纲要求只在排纲时带，会落到某几章的章节卡上，写到那几章时章节卡本来就会注入；要是每章写正文都再提醒一遍，
模型会章章往上写。正文要求只放每一章都成立的写法约束，默认留空。

`positionText` 把节奏换算成比例（`PACE_RULES`）：只说「节奏放慢、多写支线」模型照样一路推主线，给出「主线章节约占七成 / 一半 / 三成」才压得住。
结构选「长线」时不多写一行（`STRUCTURE_RULES` 里没有长线）。

优先级写在注入文字里：和本卷主线或调整冲突时以调整为准；正文要求让位于当前章节卡和本章补充；文风压过通用写法规范（写作角色主世界书），让位于章节卡和本章补充。

### 读哪本书

**本书设置一律读主书**：`book-rules-dialog.js` 和 `index.js` 的 `planRules`、`readBookRules`、`review.js` 都先 `baseBookName(name)`
（去掉 `WORK_BOOK_RE = /·重写第\d+卷$/` 后缀）。重写本卷时对话绑的是工作副本，但设置只有一份。
对应地，重写「改结局」整本替换回主书时用 `keepRules(next, current)`：去掉工作副本里的设置条目（新旧名都去），换成主书现在那份 ——
工作副本是从旧快照复制的，直接整本换上去，作者之后改过的设置就悄悄退回旧版了。

### 弹窗（`showBookRulesDialog`）

- 只认对话**绑定**的作品书（`chatMetadata[METADATA_KEY]`）：没绑时 `activeBook` 会退回角色卡自带的世界书，那可能是别人的书，不能往里写。
- 模式不在弹窗里改，但保存时原样带上 `saved.mode`，否则一保存轻量书就变回剧情模式。
- 保存前重读整本书再 `applyRules`：弹窗开着时定稿等操作可能改过这本书，拿旧数据整本写回会冲掉那些改动。保存时还核对主书名没变。
- **只写改过的栏**（`changedRules(latest, base, edited)`，1.25.0）：和打开时（上次保存后）一样的栏用重读到的最新值。原来整份写回表单值，开着的旧弹窗一保存就冲掉文风对话刚整合进来的【文风】。保存后把表单换成最新值。
- 文风栏下面显示本地检查（`checkVoice`：重话、卷号和轨迹词、本书人物名、超 800 字），只提醒。「文风对话（定文风 / 校准文风）」按钮：有未保存的改动时不让走；先关弹窗再走 `openVoice`（1.31.0 起面板不再单独放「文风」，只在文风对话里显示）的入口（写过章的对话会问定文风还是校准）。
- 改了没保存点关闭：拦一次提示，再点一次才放弃。
- 自动写本卷运行中，`index.js` 会拦下打开（`autopilotBusy`）。

## 故事线

### 条目格式

条目字段同本书设置（停用、无关键词），`comment: '〔故事线〕'`。每条线一个块，块之间空一行：

```
【唐棠与方寸】
类型｜感情
人物｜唐棠、方寸
走向｜先斗嘴，第七卷在一起
状态｜进行中
进度｜结成看戏联盟，开始斗嘴
最后推进｜第4卷第12章
```

- 线名行：独占一行的 `【线名】`（`NAME_RE`），名字里的 `【】` 会被去掉。**线名就是章节卡「线索」栏里用的名字**，改名后旧卡上的线索对不上。
- 字段：`类型 / 人物 / 走向 / 状态 / 进度 / 最后推进`，分隔符认 `｜ | : ：`，前后空格都认；不是字段行的非空行接到上一个字段后面（续行）。
- `THREAD_TYPES = ['主线', '感情', '配角', '单元', '其他']`（只用在提示词里，解析不校验类型）。
- 状态归成三种（`statusOf`）：先去掉否定和「快要」（`NOT_YET_RE`：`还没结束` `尚未了结` `不会就此结束` `即将了结` `快要收束` 这类，1.12.5 加），再看：含 `了结|完结|结束|收束` → 已了结；含 `暂停|搁置|暂缓` → 暂停（带 `第N卷` 就记恢复卷号）；其余 → 进行中。
  写回时统一成 `已了结` / `暂停至第N卷` / `暂停` / `进行中`。
- 最后推进：`parseLast` 认 `第N卷第M章` 或只有 `第N卷`，数字可以是中文（`toNumber` 支持到百位）；写回成 `第4卷第12章`。
- 同名的线只留第一条；没有线名的块丢掉。`applyThreads` 一条都没有就删条目。

### 状态判断

- `isActive(thread, volume)`：已了结 → 否；暂停 → 到了恢复那一卷（`volume >= until`）才算进行中；其余 → 是。
- `isCold(thread, volume)`：进行中且最后推进停在 `volume - 2` 卷或更早（超过一整卷没推进）。从没推进过的不算：可能本来就是后面才开始的线。
- `MAX_ACTIVE = 8`：进行中超过 8 条，弹窗标黄提醒合并或暂停 —— 排纲时模型照顾不过来，会每条都蜻蜓点水带一笔。

### 用在哪

| 场合 | 怎么用 |
|---|---|
| 新建小说世界书 | `proposedEntries` 用 `mergeThreads([], data.threads)` 建表，进度缺省 `还没开始` |
| 开卷排纲、回退重排 | `withPlanThreads` → `planThreadsBlock`：已了结的不列；暂停的只列「暂停…，本卷不排」；进行中的给进度、最后推进（冷落的标「已超过一卷没推进」）、全书走向。插入位置同本书设置（第一个 `\n\n【` 之前） |
| 写正文 | `writeThreadsBlock(threads, nextCard(volume))`：**只给当前卡「线索」栏提到的线的进度**（`threadsIn` 按名字包含判断，模型常在名字后接「：第一次斗嘴」），不给全书走向（那是后面的计划，给了会提前写） |
| 收卷 | `closing.js`：和收卷整理并发请求 `CLOSE_THREADS_INSTRUCTIONS`；`mergeThreads(old, threads, { allowNew: false })` 只更新已有线，再 `mergeThreads(…, added)` 收新线；然后 `advanceFromCards` 按已定稿（`card.number <= archivedThrough`）的卡算最后推进。模型失败也照样记最后推进，进度文字保留原样 |
| 规划后续卷 | `planning.js` 的 `planInjection` 把故事线表带进讨论；「整理进总纲」返回的 `threads` 丢掉 `progress` / `last` 后 `mergeThreads` 合并（只改类型、人物、走向、状态） |
| 轻量书升级成剧情模式 | `light-dialogs.js` 用模型给的 threads 建表 |
| AI 整理（弹窗） | `EXTRACT_THREADS_INSTRUCTIONS` + `buildExtractRequest`（总纲去前缀、前情提要、剧情状态、`isLoreEntry` 条目、已有表），以文本框当前内容为底合并 |

还没有故事线表的书，收卷不发故事线请求（不替作者凭空建一份），要先在弹窗里「AI 整理」。

### 为什么进度只在收卷时更新

判断一条线有没有被冷落本来就按卷看；定稿那条路有回退和撤销记录，再多写一份数据容易漏撤。收卷后存卷末快照，
回退、重写从快照恢复，故事线表跟着回到当时的样子。

### 读哪本书

**故事线跟着对话绑定的书读**（`index.js` 的 `planThreads` 用 `chatMetadata[METADATA_KEY]`，不过 `baseBookName`）：
进度属于剧情，重写卷的进度就该是工作副本里那份；合并重写时跟着整本换到主书。这一点和本书设置相反。

### 合并规则（`mergeThreads`）

- 按线名（去 `【】`、trim）对上：只改模型给了非空值的字段（`type / people / arc / status / progress`），没提的原样保留；状态先归一再比较。
- 对不上：`allowNew` 为真时追加成新线（进度空就写 `还没开始`），否则记进 `ignored`。
- 返回 `{ threads, changed, added, ignored }`。注意 `mergeThreads` 不处理 `last`：最后推进只由 `advanceFromCards` 写。

### 弹窗（`showThreadsDialog`）

- 同样只认绑定的作品书；保存前重读、核对书名没变；手改没保存时关闭拦一次；AI 整理过的会存下（1.33.0，`createKeeper` 的 `threads`），不拦，重开恢复，「不用这次整理的」换回存着的表。
- 冷落按「正在写 / 要开的卷」算：卷对话用 `readVolume().volume`，讨论对话用已收卷数 + 1（`volumeReviews`）。
- 文本框有内容却一条都没认出来时拒绝保存（每条要以单独一行 `【线名】` 开头）。
- 工作副本（`WORK_BOOK_RE`）里打开时提示：这里的故事线只属于重写这一版。

## 不变量与易错点

1. **两个条目必须停用**；`applyRules` / `applyThreads` 会改回停用，别在别处建出启用的。
2. **本书设置读主书、故事线读绑定书**，不要「统一」成一种。
3. **状态里的否定词**：1.12.5 之前 `statusOf` 只看是否包含 `结束` 等字，`进行中，还没结束` 判成已了结，保存一次就落盘成 `已了结`，这条线从此不再发给模型。
   现在 `NOT_YET_RE` 先去掉「否定 / 快要 + 关键词」。没覆盖的说法（「将于第5卷结束」）仍会判成已了结，改正则时跑 `tests/threads.test.js`「状态里的否定和『快要』不算了结」。
4. **插入位置靠 `text.indexOf('\n\n【')`**：排纲模板改了结构（比如在作者填写栏之前加了别的 `【】` 段），定位和故事线块就会插错位置。
5. **线名是跨模块的外键**：章节卡 `线索` 栏（`volume.js` 解析，写「无」当空）、`advanceFromCards`、`writeThreadsBlock` 都按名字包含匹配；
   一条线名是另一条的子串（「顾言」与「顾言与林溪」）会同时命中两条。
6. **弹窗保存要先重读再写**：两个弹窗都是「读 → 改 → 整本写回」，自动写作运行中由 `index.js` 拦下。
7. **`formatRules` 空栏也写标记**：手改条目时删掉空标记无害，但解析器靠顺序认标记，栏目顺序不能乱。
8. **`setWriteRules` 一次设正文要求和文风两样**：各处清空都调 `setWriteRules('')`，两样一起清；分开设的话哪处漏清，上一本书的文风就跟进别的对话。

## 相关单测

- `tests/book-rules.test.js`：往返、旧格式、空格与 CRLF、无标记整段当排纲要求、选项校验、`applyRules` 四种返回、旧名改新名、
  `keepRules`、`withPlanRules` 插入位置与比例、`writeRulesBlock`、不进退役和人物更新、建书带出设置、审稿带上设置；
  「文风栏」（往返、空着不多一行、正文要求里「【文风】轻松」不被划走、`voiceBlock`）、`changedRules`、「写正文时注入文风」（在正文要求前面、清空时一起清）。
- `tests/parser-edges.test.js`「本书设置：要求正文里像标记的行不被吞掉」：排纲要求里的 `【节奏】【结构】` 行保留、单行栏目只认合法值。
- `tests/threads.test.js`：往返、走样写法、同名去重与状态归一、`parseLast`、`applyThreads` 建 / 改 / 删、暂停恢复与冷落、
  排纲块与插入位置、写正文只给线索提到的线、章节卡线索栏、`advanceFromCards` 只算已定稿、`mergeThreads` 的 `allowNew`、`jsonList`、
  建书与规划后续卷的接入。

## 改动时要同步

- 栏目 / 字段名或选项：`docs/使用手册.md`「本书设置」（列了几个标记，告诉作者可以在世界书界面直接改）、「故事线」；
  `book-workflow.js` 的 `SETTINGS_RULE` / `THREADS_BUILD_RULE`；`book-rules-dialog.js` 的 `PACE_NOTES` / `STRUCTURE_NOTES`；
  `threads.js` 里 `THREAD_RULE`、`CLOSE_THREADS_INSTRUCTIONS`；`planning.js` 里规划时 threads 的输出说明。
- 按钮名「本书设置」「故事线」「AI 整理」：`panel.js`、`dialogs.js` 的 `showGuideDialog`、使用手册。
- 改提示词文字：`prompt-dialog.js` 会把 `EXTRACT_THREADS_INSTRUCTIONS` 和 `CLOSE_THREADS_INSTRUCTIONS` 展示给作者看。
