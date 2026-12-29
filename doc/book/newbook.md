# 开新书：新建小说世界书与导入已有大纲

> 类别：book · 更新：2026-12-29 · 状态：已实现（1.21.0 导入大纲多了「改写原作」的底稿）

开新书 = 在一个「还不属于任何作品」的讨论对话里聊定方案，然后点「新建小说世界书」，
让模型把讨论整理成一本作品世界书（条目组成见 `doc/book/worldbook_entries.md`），绑定到这个对话，再「开第一卷」。

同一个弹窗（`newbook.js` 的 `showNewBookDialog`）按对话里存的数据分四种走法：

| 对话里有 | 走法 | 第一步 | 第二步 |
|---|---|---|---|
| 什么都没有 | 普通开书 | 「从整段讨论整理定案」 | 「生成条目」：模型输出整份 JSON |
| `volume.borrowed` | 只借设定开新书 | 同上，system 末尾加 `BORROW_DIGEST_NOTE` | 同上，加 `BORROW_BUILD_NOTE`，查原作人物名 |
| `volume.fromBook` | 在现成世界书上开书 | 同上，加 `WB_DIGEST_NOTE` | 只补缺的（`WB_BUILD_NOTE`），在原书副本上建；可「拆分秘密」 |
| `volume.draft` | 导入已有大纲 | 「把讨论里的修改落到底稿上」 | 「归位并生成条目」：总纲由插件用原文拼 |
| `volume.draft.adapt` | 改写原作（导入大纲的一种） | 同上，加 `ADAPT_REVISE_NOTE` | 同上，加 `ADAPT_BUILD_NOTE`，多解析 `keep` |

## 关键文件

| 文件 | 职责 |
|------|------|
| `newbook.js` | 弹窗本体：两步请求、条目预览与编辑、中间结果自动保存、创建并绑定、开第一卷 |
| `newbook-state.js` | 中间结果（`volume.newBook`）的读取、作废判断、重开时的说明文字 |
| `book-workflow.js` | 建书的提示词与规则常量、`proposedEntries`（模型 JSON → 条目 spec）、`createNovelBook`、`bindBook`、`nameCurrentChat`、`assertWritingChat` |
| `draft.js` | 导入大纲的纯逻辑：切节、合并修改、归位、拼总纲、分卷检查、讨论注入 |
| `draft-dialog.js` | 「导入已有大纲」弹窗：选文件 / 粘贴、看分节、存进对话；`showDraftDialog({ adapt: true, onInsert })` 是改写原作的粘贴入口；`askAdaptSource` 是「改写原作」的第一句话（有没有原作大纲） |
| `adapt.js` | 改写原作的纯逻辑（1.21.0）：`adaptMessage` / `ADAPT_BLANKS`（第一条消息）、`ADAPT_REVISE_NOTE`、`ADAPT_BUILD_NOTE`、`parseAdaptKeep`；从原作 txt 拼底稿的几个函数见 `doc/continuation/continuation.md` |
| `discussion.js` | `DIGEST_INSTRUCTIONS`、`splitDigest`、`discussionTranscript`（整理定案用，归讨论类文档） |
| `wb-check.js` | 在现成世界书上开书时的 `buildCopy`、`SECRET_SPLIT_INSTRUCTIONS`、`applySecretSplits`、`insertSecrets` |

## 流程 / 调用链

```
面板「下一步：新建小说世界书」或「开新书」→「已经聊好了」 → index.js openNewBook → showNewBookDialog
  ├─ 第一步（普通 / 借设定 / 现成世界书）digest 按钮
  │    runTask('buildBook', promptId 'digest', markers ['【定案】','【未定】'])
  │    → splitDigest → marked=false 直接报错（多半是预设里的写作条目压过了任务）
  │    → 【定案】进「定案资料」框，【未定】列在折叠区
  ├─ 第一步（导入大纲）reviseDraft
  │    splitDraft(大纲框) → reviseRange(上次的 through) → runTask(json)
  │    → mergeDraft → joinDraft 回填大纲框 → revisionSummary
  ├─ 第二步 build 按钮
  │    普通：materialRequest → runTask('buildBook', BUILD_BOOK_INSTRUCTIONS, json) → readMaterialReply → proposedEntries
  │          现成世界书再过 supplementSpecs；借设定勾了文风再加一条 STYLE_TITLE 常驻条目
  │    导入：draftRequest → runTask(DRAFT_BUILD_INSTRUCTIONS) → readDraftReply → parseDraftMap → assembleOutline → proposedEntries
  │          改写原作再加 ADAPT_BUILD_NOTE → parseAdaptKeep(data.keep) → 有 keep 多两条：前情提要、当前剧情状态
  │    → renderRows（每条一个可编辑框，清空 = 跳过）→ saveState({ build })
  ├─ 第二步在别的对话里做（1.34.0）
  │    copyPrompt → buildRequest → llm.js taskPromptText → 剪贴板；saveState({ copied: 资料指纹 })
  │    readReply → pastedMismatch → filterOutput(json) → readBuildReply → showBuilt（和 build 按钮同一条路）
  ├─ 「创建并绑定」
  │    rows 里非空的 → (现成世界书：sourceCopy + applySecretSplits + insertSecrets)
  │    → createNovelBook → bindBook → writeVolume({ role:'discussion', newBook:null, fromBook:null, draft 去掉 revised })
  │       （改写原作有 keep 时再写 continuation: { kind:'adapt', … }）
  │    → nameCurrentChat({ kind:'discussion' })
  └─ 「开第一卷」 → popup.complete → index.js openFirstVolume → openVolumeChat({ first:true })
                    （continuation.kind === 'adapt' 时转 openContinuationVolume，章号接着保留的那一章）
```

两步共用路由 `buildBook`（设置里叫「生成作品世界书」，`maxTokens: 8192`）。第一步的附加要求取 `promptId: 'digest'`
（导入大纲的「落修改」也用它），第二步取默认的 `buildBook`，秘密拆分取单独的 `wbSecrets`（作者给生成条目加的要求不该带进去）。

## 第二步：在别的对话里生成再贴回来（1.34.0）

为什么要有：后台请求不走酒馆正常聊天那套流程，靠聊天流程生效的脚本在这一步不起作用；作者要的是「这一步也在对话里做」。

- **拼请求和读回复拆成两半**：`buildRequest`（`draftRequest` / `materialRequest`）和 `readBuildReply`（`readDraftReply` / `readMaterialReply`），弹窗自己发和贴回来的共用。改提示词或解析只改一处。
- `taskPromptText`（`llm.js`）用的说明、附加要求、引导语、任务提醒和 `runTask` 是同一份，`tests/llm-empty.test.js` 对照着测。预设条目不带：目标对话的预设自己会带，再拼一遍就重复了。
- 弹窗是模态的，去别的对话必须先关掉，所以复制时立刻 `saveState`；重开时有 `copied`、还没有条目就自动展开「粘贴模型的回复」。
- `pastedMismatch`（`newbook-state.js`）：导入大纲的回复只有节号，大纲改过分节就错位，内容归到别的节还看不出来，所以拦下；普通定案的条目正文都在回复里，只提醒。没有 `copied` 时无从判断，不拦。
- 先解析成功再 `clearPreview`：贴错东西时，之前生成好的条目还在。
- 截断时不用 `TRUNCATED_JSON` 原句：那句让人调弹窗里的最大长度，管不到别的对话。
- 复制不只用 `navigator.clipboard`：云酒馆走 http 时没有它，退回选中 + `execCommand`，再不行把文字留在框里。

## 第二步：模型输出与 `proposedEntries`

普通开书要求模型只返回：

```json
{"settings":{"focus":"","pace":"","structure":"","plan":"","write":""},
 "foundation":"","lore":[{"title":"","keywords":[""],"content":""}],
 "outline":"","threads":[{"name":"","type":"","people":"","arc":"","status":""}]}
```

`BUILD_BOOK_INSTRUCTIONS` 由几段规则常量拼成，导入大纲的 `DRAFT_BUILD_INSTRUCTIONS` 复用同一批（两处各写一份迟早改了一边忘了另一边）：

| 常量 | 管什么 | 要点 |
|---|---|---|
| `SETTINGS_RULE` | `settings` → `〔本书设置〕` | pace 只能是「紧凑 / 张弛 / 舒缓」，structure 只能是「长线 / 单元 / 混合」，没定留空；plan 是排章节要落实的，write 是每章都适用的 |
| `FOUNDATION_RULE` | `foundation` → `核心设定` | 800 字以内；和现实或真实历史不同的地方在末尾另列清单（另占 800 字以内），完全照现实写的书不用列 |
| `LORE_RULE` | `lore` → 人物等条目 | 关键词只用全名和独特别名；只写登场时成立的设定，300 字以内；之后的经历写进 outline 对应的卷 |
| `THREADS_BUILD_RULE` | `threads` → `〔故事线〕` | 跨好几章、好几卷的线才收，进行中一般不超过 8 条；status 第一卷就开始的写「进行中」，后面才开始的写「暂停至第N卷」 |

`outline` 的规则写在 `BUILD_BOOK_INSTRUCTIONS` 里：按卷保留栏目和细节、不压缩；暗线标「读者未知 / 角色未知」并写明哪卷揭开；
只规划到第 N 卷又没说结束时写 `第N卷之后：待定`。

`proposedEntries(response)` 的解析规则：

1. `readJson`（`json-repair.js`）容忍前后多话、代码块、尾逗号；读不出抛「模型未返回可读取的世界书结构」。
2. `foundation` 必须是字符串、`lore` 必须是数组、`outline` 必须是字符串，否则整份作废。
3. 条目顺序固定：`核心设定`（foundation 非空）→ 各 lore → `全书总纲`（内容 = `OUTLINE_PREFIX + outline`，key `[OUTLINE_KEY]`）
   → `〔本书设置〕`（`hasRules(settings)` 才建，`disable: true`）→ `〔故事线〕`（`mergeThreads([], …)`，progress 缺省 `还没开始`，`disable: true`）。
4. 单条 lore 缺标题或正文：跳过并计数，计数挂在返回数组的 `skipped` 属性上（不改返回形状：调用方和测试都把结果当数组用）。
   建书是大请求，单条坏掉不让整份重来。
5. lore 条目名是保留名（剧情状态、总纲、本书设置新旧名、故事线）：整份抛错。
6. 一条都没有：抛「资料中没有生成可用条目」。

## 创建与绑定

- `createNovelBook(getContext, chat, requestedName, entries, { base })`：
  书名过 `getSanitizedFilename`；用 `worldRequest('list')` 查重名（NFC 规范化 + 忽略大小写），重名直接拒绝（沿用旧书点面板状态区「世界书」那一行的「选择」）；
  `base` 给了就在它的 `structuredClone` 上加条目（编号由酒馆往后排，不撞原书号）；每条 `createWorldInfoEntry` 后设
  `comment / content / key / constant / position: 1 / addMemo: true / matchWholeWords: false / displayIndex`，
  停用 spec 加 `disable: true`，`BUDGET_EXEMPT_TITLES` 里的加 `ignoreBudget: true`，总纲加 `scanDepth: 1, preventRecursion, excludeRecursion`；
  最后 `worldRequest('edit')` 一次写入并更新 `worldInfoCache`。
- **中间结果怎么存（1.27.2）**：手改的内容在离开输入框、或停手 5 秒时存（以前 0.8 秒就存一次，每次都把整个讨论对话上传一遍），同时最多一个保存在途；AI 步骤完成后照旧立刻存，关弹窗时 `onClosing` 兜底。`newBook.build.source` / `split.source` 改存指纹 `sourceHash`（trim 后算，老数据里的原文照样认，下次保存换成指纹）；`draft.revised.before` 和 `draft.text` 相同时不存（`readRevision` 会回落到 `draft.text`）。建书后的 `draft.text` 保留（作者定的）。
- `bindBook`：`updateChatMetadata({ [METADATA_KEY]: name, ...extra })` → `saveMetadata`（带 extra 时 `saveChat`）→ **再请求 `/api/chats/get` 读回来核对**。extra（1.27.2）是要一起写的卷数据：新开的卷对话、规划对话、文风对话、重写对话、轻量开书都把卷数据一起传进来，只存一次，之后 `nameCurrentChat(…, { saved: true })` 不再存。
  酒馆原生保存有些失败只在自己的界面里提示、不抛错，所以必须读回确认；对不上抛「未能确认对话的世界书绑定已保存」。
- 书建好但绑定失败时 `savedName` 已有值，按钮变成「重试绑定」，再点只重试绑定，不会再建一次（再建会撞重名）。
- 绑定成功后写 `role: 'discussion'`：面板下一步变成「开第一卷」，不在讨论对话里直接排纲。中间结果 `newBook`、`fromBook` 清掉，
  底稿只删 `revised`、保留导入的原稿 `draft.text`。
- `nameCurrentChat` 必须是各流程的最后一步：改名后对话 id 变了，之前取的 `activeChat` 再拿去比对会对不上；
  只改酒馆自动起的时间戳名字（`isDefaultChatName`），改名前先 `saveChat` 落盘（改名是复制再删旧文件，防抖中的保存晚到会把旧文件写回来）。
  失败只返回提示文字，不影响已经建好的书。

## 中间结果：`newbook-state.js`

存在讨论对话的 `chat_metadata[VOLUME_KEY].newBook`（`VOLUME_KEY = 'novel_writing_workflow'`），关了弹窗再开不用重新请求：

```
newBook = {
  name, material,            // 书名、定案资料（导入大纲的对话 material 存空串，大纲在 draft.revised）
  open, count,               // 没定论的事项、整理时讨论有几条消息
  build: { source, specs, map, keep, at },   // 第二步结果：按哪份资料生成、条目（含手改）、导入大纲的逐节去处、改写原作的 keep（1.21.0，没有是 null）
  split: { source, items, tried, remaining },  // 现成世界书的秘密拆分
  copied                     // 点「复制提示词」时那份资料的指纹（1.34.0），没点过是空串
}
```

- 条目只对生成它的资料有效：`buildFor(state, source)` 要求 `build.source.trim() === 现在框里的.trim()`；资料一改就不恢复，保存时顺手丢掉。
- 框里手改条目时 800ms 防抖保存（`scheduleSave`），关弹窗时补存。
- 「创建并绑定」成功后整份删掉；重新导入或移除底稿时也清掉（`draft-dialog.js` 写 `newBook: null`）。
- `readNewBook` 对坏数据宽容：spec 缺 `title` 丢掉、`keys` 补数组、`content` 转字符串；老数据 `split` 没有 `tried` 时按拆出来的条目算；
  `keep` 不是对象或 `chapter` 不是整数就当 `null`（从头改写）。

## 导入已有大纲（`draft.js`）

为什么不走普通流程：整理定案会把作者反复打磨过的大纲重新概括一遍，措辞细节丢失；生成条目要模型把一万多字的分卷大纲整段复述进 outline，一定会压缩。
所以**不让模型复述原文**：

1. **切节**（`splitDraft`）：Markdown 标题 `^\s{0,3}#{1,6}\s+\S` 至少两行 → `markdown`；否则 `PLAIN_HEADING`
  （`第N卷/部/篇`、`一、`、独占一行的 `【…】`）至少两行 → `plain`；都没有 → `chunk`，在空行处按约 `CHUNK_CHARS = 1500` 字断开。
   只有不超过 60 字的行才算标题。不变量：`joinDraft(sections)` 与原文（CRLF 统一成 LF 后）一字不差。
2. **落修改**（第一步）：发给模型的底稿每节前加 `〔节N〕`（`draftForModel`），模型只返回
   `{"changes":[{"id","content"}],"added":[{"after","content"}],"removed":[],"open":[]}`；`mergeDraft` 整节替换 / 插入（`after: 0` = 最前面）/ 删除，
   没提到的节逐字保留；对不上节号的记进 `ignored`；新写法比原来短四成以上（`< 原长 * 0.6`）记进 `shrunk` 提醒。
   `DRAFT_REVISE_INSTRUCTIONS` 要求讨论里定下的分卷一律放在最后一节之后，按卷号顺序。
3. **再落一次**：`draft.revised.through` 记着上次落修改时对话有几条消息。`reviseRange` 把讨论切成「早先的讨论（只作参考）」和「之后的新讨论」，
   并在 system 末尾加 `DRAFT_REVISE_AGAIN_NOTE`。不切的话分卷会被重复加一遍。上次之后没有新消息时直接报错，不发请求。
   「和改之前对比」始终比导入的原稿（`revised.before`）。
4. **归位**（第二步）：模型返回 `map`（每节去处：`outline / settings / foundation / lore / threads / skip`，见 `DESTINATIONS`）
   以及要重新组织的 `settings / foundation / lore / threads / secrets`。`parseDraftMap` 丢掉认不出的去处；`skip` 与别的去处同时出现时以别的为准。
5. **拼总纲**（`assembleOutline`）：取去处含 `outline` 的节 + 模型没归位的节（宁可总纲长一点，不能悄悄丢内容），用原文拼。
   只挪一种节：第一卷之后、标题层级不低于卷标题的非卷标题节（全书性附录）连同其下小节，挪到第一卷之前；`【信息差标注】`（`secretsBlock`）也放在第一卷之前。
   原因：总纲按「第N卷」切卷，附录夹在哪卷后面就算进哪卷，收卷改写那一卷时容易被压缩掉。层级见 `headingLevel`：Markdown 看 `#` 个数；
   纯文本里 `一、` = 1、`第N卷` = 2、`【…】` = 3。没有单独成节的卷标题时不挪。
6. **讨论注入**：绑定前每次请求都带底稿（`index.js` 的 `draftPrompt` → `draftInjection`，注入键 `novel-writing-workflow-draft`）；
   落过修改的带改后的版本并说明前面的讨论已经落进去了。绑定后不再带。
7. **分卷检查**（`draftVolumeCheck`，导入弹窗里实时显示）：用 `splitOutline` 认「第N卷」；认不出但像 `卷一 / 第一部 / Part 1` 的（`OTHER_VOLUME_HEADING`）
   提醒改写法；一卷都没有的提醒先用规划提示词「分卷」。导入时就说，是因为等到收卷才发现总纲切不开就晚了。

`draft-dialog.js` 只允许在「不属于任何作品」的对话里导入：已绑书、有卷号、有章节卡、是续写或借设定对话的都拒绝。存的是
`volume.draft = { title, text, source, importedAt }`（改写原作多一个 `adapt: { title }`）；文件读取用 `chunking.js` 的 `decode`（和续写共用，认 GBK、UTF-16）。

### 改写原作的底稿（`draft.adapt`，1.21.0）

改写原作 = 导入已有大纲，只是底稿换成原作的大纲、讨论从「原作是这样，我想改成那样」开始。讨论、落修改、按节归位、建书、开卷全是现成的，
所以不另起一套流程，只在几处按 `draft.adapt` 换说法、加说明（方案见 `doc/continuation/adapt_redesign.md`「二、改写」）。

- **底稿从哪来**：面板「从别人的小说开始」→「改写原作」→ `index.js` 的 `openAdapt` → `askAdaptSource` 问有没有原作大纲。
  「有」→ `showDraftDialog({ adapt: true, onInsert })`，粘贴或选文件，存成带 `adapt` 的 `volume.draft`；
  「没有」→ 续写弹窗的 `adapt` 用途，补档后 `assembleAdaptDraft` 拼成底稿再「存进对话」（`doc/continuation/continuation.md`）。
  两条路最后都把 `adaptMessage(title)` 填进输入框，光标在【想怎么改】下。当前对话已经属于作品（`assertFreshChat` 不过）或者有用户发过的消息时，`openAdapt` 先 `doNewChat`：
  底稿会和那边的数据混在一起，导入时也会被拒。
- **讨论**：`draftInjection` 对 `draft.adapt` 换成【原作大纲】开头，说「原作是怎么写的以它为准，改成什么样按讨论来」，
  不说普通导入大纲的「没提到的部分以底稿为准」：那句话会让模型拦着作者改。规划提示词用 `adapt` 那一套（`doc/planning/plan_prompts.md`）。
- **落修改**：`DRAFT_REVISE_INSTRUCTIONS` 后面加 `ADAPT_REVISE_NOTE`：标题以「原作」开头的节只作参考、不改写（建书时它们不进总纲，改了白花输出，还容易把原作事实改乱）；
  讨论定下的改写后分卷照常加在最后，保留的原作情节也要写出来，不写「同原作」；改了的人物设定改在「原作人物与世界观」那一节。
- **归位**：`DRAFT_BUILD_INSTRUCTIONS` 后面加 `ADAPT_BUILD_NOTE`，`format` 里多一个 `"keep":null`：
  - 「原作 …」那几节 map 标 `skip`：原作写法放进总纲，每次排纲都会带上，模型会照原作排；只有讨论里明确要保留、分卷里却没写到的原作内容才标 `outline`。
  - 人物条目只写身份、性格、能力和初登场时的关系，不写原作后来的结局：写作模型每章都可能看到条目。
  - `keep`：讨论里定了保留原作前面一段原文时，返回 `{ through, chapter, recap, state }`；从头改写或没定返回 `null`。
- **`parseAdaptKeep`**：`chapter` 要能解析成正整数，`recap` / `state` 至少有一样，否则当从头改写；`through` 空时用「第N章」兜底。
  「从中间改」不做成选项，是作者定的（`doc/continuation/adapt_redesign.md` 待决问题 3）：讨论里由 AI 问清楚，建书时模型按讨论结果给 keep。
- **keep 有值时多两条条目**：`前情提要`（= recap）、`当前剧情状态`（= `当前剧情状态｜截至原作<through>\n` + state，state 空就是空条目、建书时跳过），都常驻，可以在预览里改。
  keep 跟着条目存进 `newBook.build.keep`，重开弹窗恢复。
- **建书后**：有 keep 时 `writeVolume` 另写 `continuation = { kind: 'adapt', title, lastVolume: 0, lastChapter: keep.chapter, lastChapterTitle: keep.through, ending: '', planned: true }`。
  复用续写的开卷路：「下一步」是「开第一卷」（`openContinuationVolume`），卷号 0 + 1 = 1、章号接着保留的那一章；`planned: true` 是因为总纲建书时已经写好。
  `openFirstVolume`（新建世界书弹窗里的「开第一卷」也走它）遇到 `kind === 'adapt'` 同样转过去。没有 keep 就是普通的「开第一卷」，从第 1 章写。
  建书后讨论对话有了 `continuation`，`promptSetFor` 给 `extend`（规划后续卷）那套。

## 在现成世界书上开书 / 只借设定

- 现成世界书：`existingTitles()` 把按体检结果复制出的副本（`buildCopy`，`{{user}}` 换成主角名）的未停用条目名单发给模型；
  `supplementSpecs` 丢掉模型重写的原书同名条目（停用、常驻、总纲三类不丢），并把体检整理出的写作要求并进 `write`、节奏在没设时填进 `pace`。
  读不到原书时报错而不是建一本空书：酒馆读不存在的世界书不报错，给一本空书。1.22.3 起读原书走 `world-state.js` 的 `readSourceBook`：
  读到空书再列一次名单，分成 `gone`（名单里没有，改名或删了）/ `empty`（还在但没条目）/ `error`（读失败）/ `unknown`（名单也列不出，退回原来的笼统说法），
  `sourceBookProblem` 给「出了什么事 + 怎么办」两句。面板状态（`index.js` 的 `fromBookCache`）和建书（`loadSource`）共用。
- 秘密拆分：一次最多 `SECRET_BATCH = 30` 条；拆分结果按生成出来的总纲判断揭开时间，所以条目重新生成就作废；
  创建时原书条目正文和拆分时对不上（`stale`）直接拦下不建书 —— 该拆没拆就建出来，作者多半察觉不到。
- 借设定：`leakedNames` 拿原作人物名单检查生成的条目，只标黄提醒不拦；勾了「带上原作文风」加一条常驻 `原作文风样本`。

## 不变量与易错点

1. **总纲原文不经模型**（导入大纲）：任何「让模型顺手把总纲也输出一下」的改动都会让长大纲被压缩。
2. **`joinDraft(splitDraft(x).sections) === x`**（LF 规范化后）：落修改靠它保证没提到的节逐字保留。
3. **每次请求前后都 `assertWritingChat`**：请求期间切了对话，结果不能写进别的对话。
4. **`bindBook` 读回核对不能省**，`nameCurrentChat` 必须最后调用。
5. **中间结果的作废条件靠 `source` 字符串相等**：给 `build` 加新字段时，记得 `readNewBook` 也要放行它，否则重开弹窗就丢。
6. **导入底稿时要清 `newBook`**：否则旧底稿生成的条目会套到新底稿上。改写原作的「存进对话」也清。
7. **改写原作的 keep 只认讨论里说定的**：模型没给或给坏了就当从头改写，不报错。作者要保留前面一段却没出前情提要和剧情状态时，只能回对话说清楚再生成一次（手册「建书和开写」写了这一点）。
8. **`continuation.lastChapter` 取自 keep，不取自预览框**：作者在预览里改前情提要、剧情状态不影响章号；要改章号只能重新生成。

## 相关单测

- `tests/draft.test.js`：切节三种模式与一字不差、`mergeDraft` 的替换 / 新增 / 删除 / 变短提醒、`parseDraftMap`、`assembleOutline` 附录挪动与信息差位置、
  提示词复用建书规则、`draftInjection`、`draftVolumeCheck` 三种结果、`readRevision` / `reviseRange` / `revisionStatus`。
- `tests/adapt.test.js`：`parseAdaptKeep`（从中间改、从头改写和坏值当没有、`through` 兜底）、建书说明要求返回 keep、`adaptMessage` 光标、
  `promptSetFor` 的 `adapt` / 建书后 `extend`、`draftInjection` 的【原作大纲】、`readNewBook` 留着 keep。`newbook.js` 里加说明、建条目、写 `continuation` 那几步没有单测。
- `tests/newbook-state.test.js`：`readNewBook` 容错、`buildFor` 只在资料没变时恢复、`digestStatus`。
- `tests/book-rules.test.js`：`proposedEntries` 带出本书设置、keywords 字符串拆分、坏条目跳过计数、尾逗号。
- `tests/threads.test.js`：`proposedEntries` 带出停用故事线条目、进度先写「还没开始」。
- `tests/plan-import.test.js`：`FOUNDATION_RULE` 含「和现实或真实历史不同的地方」清单要求。

## 改动时要同步

- 按钮名（「新建小说世界书」「从整段讨论整理定案」「生成条目」「创建并绑定」「开第一卷」「导入已有大纲」「改写原作」「把讨论里的修改落到底稿上」「归位并生成条目」）：
  `docs/使用手册.md`「开新书」一章和「改写原作」一章、`dialogs.js` 的 `showGuideDialog`、`index.js` 里下一步提示的 `desc` 文字、`panel.js` 按钮标签。
- 改 `ADAPT_BUILD_NOTE` 的 keep 字段：`parseAdaptKeep`、`newbook-state.js` 的 `readNewBook`、`newbook.js` 写 `continuation` 那段、`plan-prompts.js` 的 `adaptCheck`（最后一行要写清保留到第几章）一起看。
- 改建书规则常量：`SETTINGS_RULE` 等同时影响普通开书与导入大纲；`light.js` 的升级提示词有自己一份类似规则，不共用。
- 改 `createNovelBook` 的条目字段：它还被 `continuation.js`（续写建书）和 `light-dialogs.js`（轻量开书）调用，三条建书路径一起看。
