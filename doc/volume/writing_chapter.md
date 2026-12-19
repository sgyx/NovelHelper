# 写本章、章号识别与字数控制

> 类别：volume · 更新：2026-12-19 · 状态：已实现

写正文发生在聊天里（酒馆的连接和预设），插件不自己发请求，只做三件事：往输入框插一条「写本章」指令、把当前章节卡注入到提示词里、
写完后从聊天里认出「这条回复是第几章」并数字数。后面的审稿、定稿、导出、查原文、收卷全都靠**正文第一行的章号标题**认章，
所以章号识别是这一块最要紧的约定。

字数控制单独做成 `wordcount.js`：模型数不清自己写了多少字，大纲写「约6000字」实际常写到 9000；只把数字夹在重场描述里模型基本看不见。
所以把目标字数单独拎成一栏，在离生成点最近的地方给上下限，写完再数一遍。

## 关键文件

| 文件 | 职责 |
|------|------|
| `index.js` | `chapterInstruction`（有大纲时的写本章指令）、`chapterTemplate`（没大纲时的空白卡指令）、`CARRY_RULE`（章与章交接）、`writeChapter`、`markWrittenAndWrite`、`describeLength`（面板「本章字数」+ 压缩/扩写按钮）、`insertMain` |
| `wordcount.js` | 目标字数解析（`parseWords` / `wordsFromScene` / `cardWords`）、正文计数（`countChars`）、`wordRange` / `lengthRule` / `lengthCheck` / `expandPrompt` / `compressPrompt`、`LENGTH_PRIORITY` |
| `length-calibration.js` | 字数自动校准（1.13.0；1.13.1 三章平均 + 小步；1.13.2 可选、默认关）：`readCalibration` / `activeFactor` / `toldWords` / `scaleScene` / `writerCard` / `nextFactor` / `raiseFactor` / `needsRewrite` / `recordSamples` / `pruneSamples` / `describeCalibration` |
| `volume.js` | 章号识别：`leadingChapter`、`chapterReplyText`、`withChapterHeading`、`chapterNumberIn`、`parseNumber`；取正文：`chapterTexts`；作废标记 `DISCARDED_FLAG` / `isDiscarded` |
| `textfilter.js` | `messageText`（页面上看到的正文，已去掉【定稿资料】；回写正文指令的再经 `chapterReplyText` 整理）、`latestChapterReply`（最近一条以章号开头的回复） |
| `prompt-extras.js` | 「写本章」附加要求（id `writeChapter`），`withChatExtra` 插在「空行 + 【」之前 |

## 流程 / 调用链

```
「下一步」= 写第N章
  └ writeChapter()
      card = nextCard(volume)
      有卡 → chapterInstruction(volume, card)
      没卡 → templates['写本章'] = chapterTemplate('章号｜\n承接｜…')（作者自己填卡；insertMain 带 form，先在分栏填写弹窗逐项填）
  └ insertMain(text)（有卡时不弹窗：只有一栏可选的本章补充）
      开了「正文结尾附带剧情状态」且 isChapterInstruction(text) → withTailHook(text)（见 state_in_reply.md）
      输入框里已有同一条指令 → 不重复插
      switchMainProfile：按设置切到写正文用的连接
  └ 作者发送；注入里已有【本卷大纲·写作进度】+ 当前章节卡 + 【篇幅】（见 volume_outline.md）

写完后面板刷新
  └ latestChapterReply(context) → { text, number, index, tail }
  └ describeLength：countChars(text) vs cardWords(card) → lengthCheck
      超出一成半 → 「压缩到目标字数」= insertMain(compressPrompt(...))
      少一成半   → 「扩写到目标字数」= insertMain(expandPrompt(...))
      已定稿的章只显示字数，不给按钮
  └ computeNext：最近一章 = 当前卡 → 「定稿第N章」或（攒章时）「写第N+1章」= markWrittenAndWrite
```

自动写本卷（`autopilot.js`）走同一个 `chapterInstruction`（作为 `buildInstruction` 传入）和同一套 `prepareMain`（加钩子、切连接，失败抛错）。

## 核心设计（为什么这样做）

- **章节卡不抄进输入框**：卡已经注入了，输入框里再放一份，作者改了输入框那份，模型就同时看到两张不一样的卡。临时调整写在
  「【本章补充或调整】（可选；和章节卡冲突时以这里为准）」。
- **指令里再写一遍上下限**：注入的【篇幅】可能被预设里靠后的条目压住，输入框是离生成点最近的位置。
- **交接规则 `CARRY_RULE`**：模型写新章开头习惯先「铺一下」，上一章停在动作中间时会回退重写或先插寒暄。规则只约束「没写完的动作先接住」和事实连续，
  不禁止换场景、视角、跳时间；**接事情，不接画面**（1.27.3）：旧版第一句「开头先接住上一章的结尾」被模型读成从上一章最后那个画面写起，
  《铁与玫瑰》第 4 卷 50 章里约一半这样开头（上一章扔掉报纸，下一章从废纸篓写起；上一章上车，下一章写车开在路上），现在写明上一章已经收住时直接写下一件事、不写离场和路上；**不点名具体动作**（点了名模型反而想到它，或理解成全章不许写）；卡上「承接」是排纲时预写的，和实际结尾对不上时以实际结尾为准。
  **只加在写本章**（含滑动重新生成）：修改、压缩、扩写时聊天最近一条是本章旧稿，加了会被当成「上一章」接着往下写。
- **第一行必须是章号标题**：所有正文类指令都以「第一行写章号与章名作为标题，之后只输出……正文。」收尾。这句同时是 `isChapterInstruction` 的识别依据。
- **`leadingChapter` 要卡得严**：聊天里一句「第7章有点赶……」被当成第 7 章的一个版本，定稿时会把真正的正文藏掉。所以只看前三行里第一个以「第N章」开头的行
  （1.22.1 起这些行不算数，`meaningfulLines`：空行和分隔线 `---` / `***` / `===`（`BLANK_OR_RULE`，模型常在开场白和标题之间隔一条分隔线）、只有 ASCII 标签的行（`TAG_ONLY`，预设状态栏外壳没被正则去掉时剩下的）、代码块连同里面的内容（`FENCE`，有的预设把状态栏写在 ``` 里）），
  且这一行要像标题：
  - `章` 后紧跟 `的得了是也还都就写，,。、？?！!` 这类虚词或标点 → 不是标题（`NOT_TITLE_NEXT`）；
  - 含句号、或去掉 `*#` 后超过 50 字 → 不是；
  - 含问号叹号时，`章` 后面必须有空格/冒号/`*`、`、`、`.`、`-` 隔开（`TITLE_GAP`），否则是提问；
  - 后面紧跟 `｜`/`|` 的是章节卡头，不是正文（括号收尾后再跟 `｜` 也算卡头）；
  - 允许 Markdown 标题、加粗、「第二卷」前缀，以及外面包一层括号（`【「『《〖[（(`，1.22.1）。括号收尾（`CLOSE_BRACKET`）本身算隔开（问号叹号标题照认），
    但虚词检查看括号后面：「【第7章】的节奏」仍不算。`wordcount.js` 的 `HEADING_RE`、`world-state.js` 的 `chapterFromHeading` 同步认括号。
  宁可把「第7章中秋」这种不带分隔的真标题认成标题：漏认正文比把讨论当正文代价大。
- **写正文指令的回复放宽着认（`chapterReplyText`，1.22.1）**：严格规则防的是「聊天被当正文」，而回的是写正文指令的那条回复肯定是正文，
  所以 `textfilter.js` 的 `messageText` 先看这条 AI 消息之前最近的用户消息（隐藏的也算：定稿会把指令和正文一起隐藏）是不是写正文指令（`archive-tail.js` 的 `isChapterRequest`：
  含「第一行写章号与章名作为标题」且有「之后只输出……正文。」或加过钩子的「之后输出……正文；」——只认 `isChapterInstruction` 会漏掉开着正文附带剧情状态的），是就交给 `chapterReplyText` 整理：
  - 标题在前 `LOOSE_LINES = 15` 个算数的行里就认，标题规则放宽（只拦虚词和章节卡，句号、问号叹号不拦，长度放到 80 字）；标题前面的东西从正文里去掉（预设前缀不该进定稿、导出、字数）。
    前缀比后面的正文还长就不认；第一个以「第N章」开头的行在聊这一章就不往下找。标题过不了严格规则的，前面补一行「第N章」，好让各处的 `leadingChapter` 认得。
  - 没有标题、正文不少于 200 字（`MIN_BODY_CHARS`，少了多半是拒绝或报错）的，补一行「第N章」：指令第一句（到第一个句号）写了章号的用它（写本章、压缩、扩写、字数重写），
    第一句说「本章」「上面」的（按意见修改）用指令之前最近一章的章号（`previousChapter`，那条也按它自己的指令放宽认一层，不再往前递归）。都没有（没大纲时的空白章节卡）就不补。
  - 预设正则仍是第一道：`messageText` 先过普通 / 仅提示词 / 仅显示正则、思考标签、HTML 块，这里只处理正则没去干净的。只整理拿到的文字，不改聊天记录。
  - 放在 `messageText` 而不是各认章处：认章、定稿、整理、导出、查原文、字数样本都只拿得到文字，在源头整理一次就都一致。传进来的消息不在 `context.chat` 里（比如 `{ ...message, mes }` 副本）就不整理。
- **`withChapterHeading(text, heading)`**（1.22.1）：给认不出的正文补章号标题，轻量模式「记为写完」用。开头三行（同样不算空行分隔线）里有认得出的标题就换掉那行，
  否则加在最前面；只去开头空行，不 `trimStart`（会吃掉全角缩进）。改的是消息本身而不是另记章号：所有按章取正文的地方都靠 `leadingChapter` 读正文。
- **作废标记 `DISCARDED_FLAG = 'novel_discarded'`**：不建分支回退时，回退点之后的旧消息留在对话里只是隐藏了。只靠「隐藏」区分不了（定稿也会隐藏旧章，那些要算），
  所以打标记，`chapterTexts`、导出、查原文、`hideEndFor`、`draftRangeFor` 都跳过它。
- **`chapterTexts` 同章取最后一版，但不让短回复顶掉**：后来的版本比已有的短一半以上，多半是聊这一章的回复，不拿它顶掉正文。已隐藏的消息也算（定稿前可能被别处藏了），排纲回复不算。
- **字数口径**和常见写作软件一致：不算空白，汉字、字母、数字、标点各算一个；Markdown 强调/标题符号、分隔线不算；第一行是章号标题（≤ 40 字且匹配 `HEADING_RE`）不算。emoji 按一个字（`[...str]`）。
- **篇幅要求的写法（`lengthRule`）先推后刹**：0.9.2 全是刹车（写到收章就停、不许凑字数、过场不超两成、按重场配额），模型从写超一半变成只写一千来字；
  而且排纲时重场配额合计常常只有全章一半，再加两成过场上限，等于让模型最多写七成。现在以全章字数为准、配额只当比例参考，先说怎么把重场写足，再给上限。
  「写足」只往对白交锋、人物的反应和念头、局面变化上推，并写明「不靠走位、环境描写和小动作凑字数」：1.13.4 及以前点了「动作过程」「环境细节」，【篇幅】在深度 1、比作者文风世界书的提醒靠后，模型就拿走位和写景撑字数，世界书里「动作只写有用的」被整个压住。扩写指令（`expandPrompt`）同一口径。
- **扩写只许加厚、压缩规定删减顺序**：扩写/压缩后还要定稿，多出来或删掉的情节会写进剧情状态，和后面的卡对不上。压缩不写顺序时模型常先砍对白和重场。
- **不用最大 token 截断控字数**：截断会切在半句话上（使用手册「字数控制」）。
- **字数自动校准是可选功能**（1.13.2）：总开关 `settings.lengthCalibration`（默认 `false`，「设置 → 常规 → 定稿」，`settings.js` 的 `lengthCalibrationOn`）。
  关着时 `activeFactor(volume, false) = 1`（注入和写本章指令按原字数）、`withLengthSamples(..., on = false)` 原样返回（不记、不动存着的比例）、
  自动写本卷和面板都不触发写短重写，「本卷大纲」弹窗隐藏比例和自动调整两栏。卷里存的 `lengthCalibration` 原样留着，再打开接着用。
  新加用到折扣的地方一律走 `activeFactor` / 传 `lengthCalibrationOn(context)`，不要直接读 `readCalibration(volume).factor`。
- **字数自动校准只改「告诉写作模型的数」**（1.13.0）：模型对数字有反应但偏差稳定（卡上 3500 章章写 5000），上下限写三遍也压不住。
  所以注入的章节卡（`writerCard`：`字数` 和 `重场` 里各段 `N字` 一起按比例改，只改总数的话重场加起来还是原数，模型跟更具体的那个走）、
  【篇幅】、输入框指令的上下限都换成 `toldWords(words, factor)`；章节卡存的、审稿的 `formatCard`、`reviewLength`、面板 `lengthCheck`、定稿比对、改稿 `revisionPrompt` 仍用真实目标。
  压缩 / 扩写 / 按审稿补足的指令加 `LENGTH_PRIORITY`（「字数以这里为准，章节卡和【篇幅】里写的字数不用管」），否则模型会往注入里那个小数压。
- **规则是作者定的**（`nextFactor(samples, current)`，samples 按章号排）：
  - 刚写完的那章 `实写 < 目标`：`raiseFactor`，往回加一档 `STEP = 0.1`（最多到 1），并且这一章要重写（`needsRewrite`：开着自动调整、正打着折扣、实写 < 目标）；
  - 否则看最近 `WINDOW = 3` 章：每章换算成 `实写 / 目标 / 写它时的折扣^ELASTICITY`（不打折扣会写成目标的几倍），取几何平均 `bias`；
    `bias × 现在的折扣^ELASTICITY <= 1 + ACCEPT_OVER`（0.4，目标 3000 写到 4200 以内）不动；
    超了就往 `(AIM / bias)^(1 / ELASTICITY)`（`AIM = 1.2`）的方向调，一次最多下调 `STEP`；取整到 0.05、限在 `FACTOR_MIN = 0.5` ～ `FACTOR_MAX = 1`（只往下打折扣）；
  - 实写不到目标三成或超过三倍的样本不用。
- **为什么平均 + 小步（1.13.1）**：1.13.0 只看上一章、一步到位、写短回 100%，用户真机上 60% 写 5000 多 → 一步到 50% → 写 2000 多 → 回 100% 又会写 5000，来回跳。
  模型每章自己就浮动两三成（同样六折，一次 4000、一次 5000 多），比折扣动 10 个点的影响还大，跟单章调就是追噪声。写短仍按单章判断（要重写这一章），但只加一档。
- **弹性的来历**：用户实测同一本书，告诉 3500 写 5000、告诉 2100（六折）写 4000——数字少四成，实写只少两成，弹性约 0.44，取 0.5。所以超了多少不能按比例直接打折。
- **写短了重写**：自动写本卷在 `writeStep` 里写完就判断，`needsRewrite` 为真且这章还没重写过（运行记录 `lengthRewrites`）时：折扣加一档写回、重设注入、记 `lengthRewrites`、`trimTo` 删掉这次发的指令和回复，
  下一轮 `step()` 没找到正文就重写；每章只重写一次（不然一档档加能重写五次），定稿 / 记为写完时和 `reviews` / `revised` 一起清掉这章的记录。
  手动时 `describeLength` 给「调高字数比例并重写本章」（`rewriteShortChapter`：折扣加一档、把短稿和它前面那条用户指令打 `DISCARDED_FLAG` 并隐藏、插 `chapterInstruction`），
  只给还没记为写完的下一章（`card === nextCard(volume)`），优先于扩写按钮。短稿要作废：它常常不到新稿一半，`draftRangeFor` 不当旧版本，不处理会一直留在上下文里。
- **样本取初稿**：`volume.js` 的 `draftChapterTexts` 取每章**最后一个由写本章指令写出来的版本**——前面最近一条用户消息含「章节卡写」（`WRITE_INSTRUCTION_RE`，两种写本章指令都有，修改 / 压缩 / 扩写指令都没有），
  所以手动重写的那一版算，按审稿改过、压缩过的不算（拿压缩后的字数校准，会以为模型写得不长）。一版都认不出时退回第一版；短于同章最长一版一半的不算版本。

## 数据格式

### 写本章指令（有大纲时）

```
按【本卷大纲·写作进度】里的当前章节卡写第2卷第7章 章名。按因果顺序完成必达事件，核对角色知情、道具去向和前文状态。
<CARRY_RULE>全章约6000字（5400～6600字），重场写足，篇幅按【篇幅】要求，收章点之后不再往下写。第一行写章号与章名作为标题，之后只输出正文。

【本章补充或调整】（可选；和章节卡冲突时以这里为准）
```

卡没有目标字数时，篇幅句换成「过场略写，篇幅优先给重场，遵守收章点。」。章号标签 `chapterLabel`：有卷号且非轻量模式时带「第N卷」前缀。

### 目标字数的写法（`parseWords` / `wordsFromScene`）

- 先 `prepNumbers`：NFKC（`６０００` → `6000`）、去千分位（`6,000`）。
- `parseWords`（「字数」栏）：取第一个数字，认 `6000`、`6千`、`6k`、`0.6万`、`6w`、`六千`、`六千五`（=6500，末位单独数字按上一单位的十分之一）、`一万二`（=12000）。
- 合理范围 `MIN_WORDS = 500` ～ `MAX_WORDS = 50000`，范围外返回 `null`（「3字诀」「10万字的长篇」）。
- `wordsFromScene`（旧模板「重场与目标字数」）：有 `目标字数/总字数/全章/本章/合计/共计/总计/共` 字样就取它后面 6 字内的数；否则只有**一个** `N字` 时才认，好几个又没说哪个是全章就不认；
  都没有时认行末单独的数字（`冲突戏 约3000`），数字后面还有字（`3000年前`）不认。
- `cardWords(card)`：`card.words` 是正数就用它，否则现场从 `card.scene` 认（兼容老数据）。

### 字数校准记录（`volume.lengthCalibration`）

存在卷数据里（跟着对话走、整本备份带）：`{ auto, factor, samples: [{ chapter, target, actual, factor }] }`，`readCalibration` 归一（老卷 `null` → `{ auto: true, factor: 1, samples: [] }`）。
样本里的 `factor` 是写那一章时用的折扣。

| 时机 | 做什么 |
|------|------|
| 定稿（`finalize.js` 的 `writeFinalize`，弹窗和自动写本卷共用；一批定稿记整批） | `withLengthSamples` 记初稿字数并重估折扣 |
| 攒章「记为写完」（`index.js` 的 `markWrittenAndWrite`、`autopilot.js` 的 `markWrittenStep`） | 同上：下一章马上要写，等定稿才调就晚了 |
| 轻量模式记为写完（`index.js` 的 `markDone`、`autopilot.js` 的 `markStep`） | 同上 |
| 回退（`rollback.js`）、重写本卷（`rewrite.js`） | `pruneSamples`：第 n 章往后的样本作废，折扣不变 |
| 开下一卷（`index.js`） | 原样带到新卷 |
| 「本卷大纲」弹窗（`dialogs.js`） | 看 / 改比例和自动开关；只在作者改了才写回（弹窗开着时定稿可能已经调过） |

`recordSamples` 只记没记过的章：攒章时写完那一刻记过，到定稿时折扣可能已经变了，再记会把这章算成「用新折扣写的」。所以各处推进进度都要调 `withLengthSamples`，漏一处那条路上校准就不动。

### 范围与判定

| 常量 | 值 | 用途 |
|------|----|------|
| `TOLERANCE` | `0.1` | `wordRange`：上下一成，取整到百（6000 → 5400～6600）；`lengthCheck` 一成内显示「在范围内」 |
| `ALERT` | `0.15` | `lengthCheck` 超过一成半才 `tone: 'warn'`、`over` / `under` 为真（面板给压缩/扩写按钮） |

`lengthCheck` 返回 `{ ratio, over, under, tone, note }`，`note` 为「在范围内 / 略多 N% / 略少 N% / 超出 N% / 少 N% / 大纲没写目标字数」。审稿的 `reviewLength`、定稿弹窗的字数提示都用它。

## 不变量与易错点

- 「之后只输出……正文。」这句话的写法被 `archive-tail.js` 的 `OUTPUT_ONLY_RE = /之后只输出([^。]*?正文)。/` 和 `isChapterInstruction`（还要求含「第一行写章号与章名作为标题」）依赖。
  改写本章 / 修改 / 压缩 / 扩写指令的收尾句，「正文结尾附带剧情状态」的钩子会静默失效。守护：`tests/markers.test.js`「正文类指令加钩子，其余不动」。
- `leadingChapter` 的每条拒绝规则都在防「聊天被当正文 → 定稿藏掉真正文」。守护：`tests/volume.test.js` 的 `leadingChapter` 组（含「聊这一章的回复不算标题」「章节卡不算标题」）。
- `countChars` 去标题的条件是「第一行非空、≤ 40 字、匹配 `HEADING_RE`」，审稿篇幅、面板字数、定稿字数共用这一个口径，改了三处数字一起变。守护：`tests/wordcount.test.js` 的 `countChars` 组。
- 字数解析的合理范围（500～50000）挡掉了很多误认，放宽要先看 `wordsFromScene` 的单测。
- `chapterTexts` 的「短一半不顶替」和 `draftRangeFor` 的「短一半不算版本」是同一个启发式，两处要一致。守护：`tests/finalize-batch.test.js`「后来的回复比已有版本短一半以上时不顶掉正文」。
- `CARRY_RULE` 必须声明在 `templates` 之前：`templates` 初始化时就调用 `chapterTemplate`，晚声明会在加载时报暂时性死区错误（`index.js` 注释）。

## 相关单测

- `tests/wordcount.test.js`：`parseWords`、`wordsFromScene`、`cardWords`、`wordRange`、`countChars`、`lengthRule` / `lengthCheck`、`expandPrompt` / `compressPrompt`、全角与千分位。
- `tests/length-calibration.test.js`：校准记录归一、提示字数与重场缩放、`nextFactor`（三章平均四成以内不动、一次最多 10 个点、只差一点不多调、平均压掉偶然一章、换算到同一基准、写短加一档、离谱样本、下限）、`raiseFactor`、`needsRewrite`、`recordSamples` 不重记、写短看最大章号超没超看平均、`pruneSamples`、`draftChapterTexts` 取写本章指令写的最后一版、`withLengthSamples`、注入用提示字数而 `formatCard` 不变、压缩扩写的 `LENGTH_PRIORITY`。
- `tests/volume.test.js`：`parseNumber`、`chapterNumberIn`、`leadingChapter`（含空行分隔线不算行、括号标题、括号后照拦聊天和章节卡）、`withChapterHeading`、`chapterReplyText`（预设前缀去掉、放宽标题规则、没标题按指令或上一章补、太短不补、非正文指令不动、前缀过长不认）。
- `tests/clean.test.js`：回写正文指令的回复经 `messageText` / `latestChapterReply` 认章（行内标签状态栏、没标题、指令被隐藏、之后的聊天不认、按意见修改取上一章）。
- `tests/finalize-batch.test.js`：`chapterTexts`（作废旧章、短回复、同章最后一版、隐藏也算、排卡回复不算）。
- `index.js` 里的 `chapterInstruction` / `CARRY_RULE` / `describeLength` 没有单测。

## 改动时要同步

- `docs/使用手册.md`「写本章」「章与章的交接」「字数控制」（含字数自动校准）。
- 动字数校准：新加推进进度的地方要调 `withLengthSamples`；新加告诉写作模型字数的地方要用 `toldWords` / `writerCard`，给审稿和面板的不要用。
- `dialogs.js` 的 `showGuideDialog`「剧情模式怎么写」第 4 步（写本章 → 审稿 → 定稿）。
- 改正文类指令的收尾句：同步 `archive-tail.js` 的 `OUTPUT_ONLY_RE`、`isChapterInstruction`，以及 `discussion.js` 的 `revisionPrompt`、`wordcount.js` 的 `expandPrompt` / `compressPrompt`。
- 改章号识别：`textfilter.js` 的 `latestChapterReply`、`finalize.js` 的 `hideEndFor` / `draftRangeFor`、导出、查原文都依赖 `leadingChapter`；`world-state.js` 的 `chapterFromHeading` 是另一份宽松版正则，用来给定稿弹窗预填章号。
