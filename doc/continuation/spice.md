# 原作加料：就地资料、补丁格式、定位与合成

> 类别：continuation · 更新：2026-12-13 · 状态：已实现

在一本已经写完的书上加内容（把一笔带过的场面写出来、加情节、从某处起改走向），
**原文其余部分一字不动**，结果导出成一份新的「加料版」txt。不碰对话、不碰世界书，在哪个对话里打开都行。

两种方式：
- **长篇逐处加料**：本地扫出加料点，一处一处生成。每处只发「就地资料」（本章或节选、前文结尾、下文开头、
  涉及人物在前文里的原文段落），请求一两万字，和书多长无关；
- **短篇整本**：整本连同要求发出去，可选允许「改写到结尾」。

为什么长篇不先整本补档（`spice.js` 文件头）：几百万字的连载逐段补档要几十上百次大请求，
而「把洞房那一处写出来」真正要的只是这一章、前后几段、这几个人在前文里的关系。人物检索在浏览器里做，不花钱。

## 关键文件

| 文件 | 职责 |
|------|------|
| `spice.js` | 纯逻辑：分节 `bookSections` / `sectionAt`、扫描 `scanCandidates`、就地资料 `regionFor` / `nameExcerpts` / `logFor` / `spotRequest`、提示词 `SPOT_INSTRUCTIONS` / `wholeInstructions`、解析 `parsePatches` / `cleanAnchor`、定位 `indexNormalized` / `locate` / `editFor` / `resolvePatches`、合成 `applyEdits` / `changeList` / `spicedFileName`、整本上限 `wholeLimit` |
| `spice-dialog.js` | `showSpiceDialog`：导入、扫描、队列、逐处生成（`runSpots`）、整本生成、补丁预览勾选（`patchView`）、导出；进度存 IndexedDB |
| `chunking.js` | 复用 `findChapters`、`decode`、`hashText`、`isBlockedError`、`isGenericError` |
| `evidence.js` | `normalizeForMatch`：比对时去标点、NFKC |
| `endmark.js` | `END_RULE` / `takeEnd`：【完】结束标记与截断判断 |
| `autopilot.js` | `captureToasts`：请求期间收集酒馆弹出的报错提示 |
| `tests/spice.test.js` | 见文末 |

## 流程 / 调用链

```
面板「原作加料」→ index.js → showSpiceDialog
  打开时 savedJobs() 扫 sj:* → 「保存的加料进度」（接回 / 丢弃）
  选 txt → decode → \r\n 统一成 \n → openBook(text)
     sections = bookSections(text)；hashText 查 sj:<hash>，没有就 emptyJob + 存 st:<hash>
     job.mode = resumeMode(job, 整本没超上限)：存的是整本、书又超过整本上限时改成逐处并保存
  ── 长篇逐处 ──
  扫描全书 → scanCandidates(text, sections, { sceneWords, skipWords }) → 勾选 → addSpot
  也可「加这一章」：按章号（section.number）或标题里的字 → addSpot({ pos: section.start })（整章，没有 snippet）
  生成还没写的 → runSpots(list)，每处：
     region   = regionFor(text, section, spot.pos)
     material = spotRequest({ title, text, sections, spot, region, globalWant, names, log: logFor(spots, spot) })
     parsed   = ask({ system: SPOT_INSTRUCTIONS, promptId 'spice', more: MORE_SPOT })
     resolved = resolvePatches(text.slice(region.start, region.end), parsed.patches, { offset: region.start })
     spot.result = { patches: resolved, log, complete, at }
  ── 短篇整本 ──
  生成 → ask({ system: wholeInstructions({ reroute }), material: wholeRequest, promptId 'spiceWhole', more: MORE_WHOLE })
       → resolvePatches(text, patches, { allowReroute })
  ── 导出 ──
  jobEdits(job)（按 job.mode 取逐处或整本里勾选且有 edit 的）→ applyEdits(text, edits)
     → 下载 spicedFileName(title)；改动清单 changeList(sections, applied/skipped)
```

`ask` 内部：`runTask(ctx, 'spice', { system, user, format: SPICE_FORMAT, lead: SPICE_LEAD, reminder: SPICE_REMINDER, markers, signal, promptId })`；
`parsePatches` 判定没写【完】时，用 `continueRequest(material, raw)` 再要一次，把回复**拼接**后重新解析，最多 `more` 次。

## 核心设计（为什么这样做）

### 输出补丁，不整章重写

整章重写时模型会顺手改字、漏段、把原文压短，几千字里改了哪儿人眼对不出来。补丁只说
「在原文哪句话之后加什么 / 把哪句换掉」，插件在原文里找到那句话再落改动，没被改的原文保证一字不变；
找不到的锚点（模型改了字、编了一句）不能勾，作者一眼就知道。

### 换掉 lead / reminder

`runTask` 默认的引导语和末尾任务提醒都在说「正文只供参考、不要续写」，加料本身就是要写正文，
不换掉模型会在「写」和「不要写」之间摇摆。所以传 `SPICE_LEAD` / `SPICE_REMINDER`。

### 分节：只按章，不按卷

`bookSections(text)`：`findChapters` 去掉卷标题后，每章一节，首尾相接覆盖全文；卷标题那一行归进上一章末尾。
第一个标题前超过 `PREFACE_MIN = 300` 字单独算「开篇」，不到就并进第一章（多半只是书名、作者、简介）。
认不出章节（不足 5 个标题）时每 `SECTION_CHARS = 6000` 字一段，尽量切在后半段的换行处，标题写「第 X～Y 字」。
`sectionAt` 二分查 pos 所在的节。

### 找加料点：场面词 + 跳过词

`scanCandidates` 只在本地按词找：
- 场面词命中按节聚类：同一节里离上一个命中不超过 `CLUSTER_RANGE = 1500` 字的算同一处；
- 跳过词（原文用来一笔带过的写法）落在 `[聚类起点, 聚类末个命中 + SKIP_RANGE(600)]` 内、且不越过本节结尾才算「后接跳过词」—— 跳过词不跨章算；
- 每处带 `snippet = snippetAround(...)`：命中前 50 字到后 110 字，收在本行内，且**不越过本章结尾**（片段会写进请求当「作者标出的位置」，带上下一章标题会让模型以为位置在下一章）；
- 最多 `MAX_CANDIDATES = 300` 处，多出的数在 `truncated`。

默认词表 `DEFAULT_SCENE_WORDS`（洞房、圆房、花烛、春宵、云雨……共 21 个）和 `DEFAULT_SKIP_WORDS`
（一夜无话、此处省略、拉灯、红烛、翌日、次日、天亮……共 15 个）可在界面上改。`splitWords` 只留 ≥ 2 个字的词。
界面默认勾「只看后面紧跟跳过词的」，过滤在显示层做。

### 就地资料怎么拼（`spotRequest`）

```
《书名》
【作者的要求】全书通用要求 + 「这一处：」单处要求（都空时给一句默认要求）
【涉及的人物】名单
【相关人物在前文的原文摘录】nameExcerpts(...)，每段前标「＝章名＝」
【已加料记录】logFor(...)
【前文结尾】region.start 之前 BEFORE_CHARS = 1500 字
【本章：章名（节选）】text.slice(region.start, region.end)
【作者标出的位置】在【本章】「snippet」附近（整章加料时没有这一块）
【下文开头：下一章名】region.end 之后 AFTER_CHARS = 1200 字
```

空块不出现。加料点附近的原句单独标出：一章里可能有好几处像的地方，模型要知道作者指的是哪一处。

**本章范围 `regionFor`**：章长 ≤ `MAX_REGION = 16000` 字发整章；超过时以 pos 为中心取 16000 字，
pos 前留 40%。起点往后挪到下一个换行（只在 `min(2000, max × 0.3)` 以内挪，挪的距离小于 pos 前留的余量，
保证 pos 仍在范围里），终点往前收到换行（收完仍超过一半长度才收）。不往前挪起点：往前会超出上限。

**人物摘录 `nameExcerpts(text, sections, names, before, budget = EXCERPT_BUDGET)`**（`EXCERPT_BUDGET = 8000`）：
只在 `before`（= region.start）之前找，每个名字出现处取所在那一行，过长时以命中为中心截 `EXCERPT_PARA = 320` 字。挑法：
1. 每个名字**第一次出场**那段先拿；
2. 多个名字时只在「几个名字同段出现」的段落里挑（没有同段的退回全部）—— 两人之间的事才是加料要接的；
3. 从离加料点最近的往前拿，直到用掉预算的 60%；
4. 剩余预算按 320 字一格，在更早的段落里**均匀**取样 —— 关系是一步步走过来的，只给最近的会漏掉起点；
5. 最后按书中顺序输出。

**已加料记录 `logFor(spots, current, budget = LOG_BUDGET)`**（`LOG_BUDGET = 3000`）：
只带别处「有记录且至少勾了一条补丁」的；超预算时留离这一处最近的，再按书中顺序排。
提示词要求「记录里写过的事算数，已经发生的不要再写成第一次」。所以同一对人物的几场戏按书中先后生成效果最好。

### 短篇整本的上限

`wholeLimit(cap)`：`spice` 路由对应模型在 `caps` 里记过上限 → `min(WHOLE_HARD, floor(cap × 0.7))`
（`WHOLE_HARD = 200000`）；没记过 → `WHOLE_DEFAULT = 80000`。全书 `text.length` 超过就禁用「短篇整本」单选。
`caps` 只由续写补档写入（见 `doc/continuation/chunking.md`），加料从不学习上限。

接回一份整本进度时，如果这本书现在超过了整本上限（换了上限更小的模型），`resumeMode` 退回逐处，**进度里的 `job.mode` 一起改并保存**，
不能只改单选框：导出和「勾了几处」都按 `job.mode` 取改动（`jobEdits`），1.12.5 之前只改了单选框，界面显示逐处、导出的却是整本那份补丁。

### 失败怎么停（`runSpots`）

- 暂停（`ABORT_NAME`）：这一处标「已暂停」，回到 pending（有旧结果的保留 done）；
- `errorNote` 把**报错和请求期间的 toast 一起看**：走自定义地址、中转站时抛出的错误常常只有 Bad Request，被拦的真正原因只在 toast 里；
- 被拦（`isBlockedError`）→ 立刻停：换一处多半也被拦；
- 其他错误允许继续下一处，**连着两处失败**才停（多半是模型、预设、额度、地址的问题）；
- 重新生成失败时**保留上一次的结果**，状态仍是 done，原因写在 note。

### 截断续写

回复没写【完】视为被最大长度截断：带上已写末尾（`continueRequest`，默认最后 3000 字）要模型从断处接。
`MORE_SPOT = 1`、`MORE_WHOLE = 4`（改走向要重写后半本，多给几次）。拼接后再整体 `parsePatches`。

## 数据格式

### 模型输出（`PATCH_FORMAT`）

```
〓插入〓
位置：<原文里的一句话，逐字照抄；新内容放在这句话之后>
内容：
<新写的正文，可以有多段>

〓替换〓
原句：<要换掉的原文，可以是连续几句，但不能跨段>
内容：
<换成的正文>

〓改写到结尾〓          ← 只有整本且允许改走向时；最多一处，放在最后
起点：<从这句（含）起到全文结尾全部换掉>
内容：
<新正文>

〓记录〓
<一两句话：写了什么、关系走到哪一步>
【完】
```

`parsePatches` 实际认的写法：
- 标记行：行首可有空格、全角空格、`#`、`*`、`>`，`〓 插入 〓`（〓 内可有空白），行尾可有空格和 `*`；
- 锚点字段按类型找：插入认 `位置` / `原句`，替换认 `原句` / `位置`，改写到结尾认 `起点` / `原句` / `位置`；冒号全半角都行，字段名前后可有 `*`；
- 内容字段认 `内容` / `新内容` / `正文`，**从「内容：」那一行冒号后面开始到下一个标记之前**全部算正文（同一行后面有字也算第一段）；
- 缺锚点或缺内容 → `{ broken: true }`，界面显示「没按格式写」；
- `complete` 来自 `takeEnd`。

`cleanAnchor` 清理锚点：去掉两端 `*_\``；去掉收尾引号后面的「之后 / 以后 / 后面 / 后 / 这句 / 那句」和句号逗号；
首尾是成对引号（「」“”""『』）就剥掉。

```
✓ 位置：「红烛摇曳，一夜无话。」之后      → 红烛摇曳，一夜无话。
✓ **原句**：当夜入了洞房                  → 当夜入了洞房
✗ 位置：红烛……                           → 去标点后不足 6 字：「原句太短，没法确定位置」
```

### 定位（`locate`）与落改动（`editFor`）

- `indexNormalized(text)`：逐字过 `normalizeForMatch`（NFKC + 去空白标点），记下每个归一字符在原文的起止位置。比对不看标点和全半角，定位落回原文；
- 锚点按省略号（`…⋯‥` 或三个以上 `.`）拆段，各段按顺序出现即算找到；归一后总长 < `MIN_ANCHOR = 6` 拒绝；
- 出现不止一次时取第一处，`count` 最多数到 3，界面警告；
- 命中末尾往外扩，把句末标点和收尾引号（`TRAIL_RE`）算进这句；带进了收尾引号且前一个字是开引号，开头也扩一位，免得替换后留半个引号；
- 插入：锚点只摘了半句（末字不是句末标点）时，在本行内往后 `SNAP_LIMIT = 200` 字找句末挪过去（`snapped`），避免下一段以「，」开头；插在段末时越过行尾空白，插在行尾；
- 替换：换掉 `[start, end)`；改写到结尾：`[start, text.length)`，末尾补一个 `\n`；
- 段落：`paragraphStyle` 看前 400 行，取最常见的段首缩进；超过一半的段后跟空行则段间用 `\n\n`。新内容每段 trim 后用 `sep + indent` 连接；插在句中把原段拆开，新内容自成段落；替换整段（起点在段首）时不加前导分隔，保留原缩进。

### `resolvePatches(text, patches, { offset, allowReroute })`

每个补丁变成 `{ ...patch, edit: { start, end, insert }, removed, added, warn[], on }` 或 `{ ...patch, error, on: false }`。
`edit` 坐标 = 在 `text`（逐处时是本章范围）里的位置 + `offset`，即**全书坐标**。默认不勾的三种：

| 情况 | 结果 |
|------|------|
| 定位失败 / 格式坏 / 内容空 | `error`，界面锁定不能勾 |
| 改写到结尾但没允许（逐处模式永远没允许） | `error: 没允许改走向，这一处不能用` |
| 替换掉原文超过 `LARGE_REPLACE = 200` 字 | 有 `edit`，`on: false`，warn「默认不勾」—— 提示词只让换一笔带过的一两句，大段替换多半是在重写原文 |

### 合成 `applyEdits(text, edits)`

按 `start` 排序（同位置按给出顺序），`edit.start < 已覆盖到的位置` 的跳过进 `skipped`
（两处改到同一段原文只用先出现的那处），其余依次拼接。同一位置的多处插入全部保留、按顺序排。

### IndexedDB（与续写同一个 localforage 实例 `novel_writing_workflow`）

| 键 | 值 |
|----|----|
| `sj:<hash>` | 加料进度（`JOB_VERSION = 1`） |
| `st:<hash>` | 原文（选文件新建进度时就写入） |

```
{ v, hash, title, charset, chars, names, want, sceneWords, skipWords, mode: 'spots'|'whole',
  spots: [{ id: 's<pos>', pos, sectionTitle, snippet, want, status: 'pending'|'running'|'done'|'failed', note,
            result: { patches: [resolved...], log, complete, at } | null }],
  whole: { want, reroute, status, note, result: { patches, log, complete, at } | null },
  updatedAt }
```

表单字段边输边 800ms 防抖写回；关弹窗时再写一次。生成中不许关弹窗。

### 导出

`spicedFileName(title, suffix = '加料版')` → `书名（加料版）.txt`，`\/:*?"<>|` 和控制字符换成 `_`，空书名用「小说」。
UTF-8 Blob 下载。改动清单每行「章名：插入 n 字 / 换掉原文 m 字，写成 n 字」，字数不算空白（插一段和拆成三段读起来一样多）。

## 不变量与易错点

- **补丁坐标绑死在这份原文上**：`edit.start/end` 是 `\r\n` 统一后的解码文本里的绝对位置，存在进度里。进度按 `hashText` 找，原文变了就是另一份进度；但如果改了 `decode` 或换行统一规则，同一个文件会得到新的 hash，旧进度在列表里还能「接回」（用的是存下的 `st:` 原文，坐标仍对）。不要在接回时重新解码文件。
- **逐处模式 `resolvePatches` 必须传 `offset: region.start`**：漏传 = 改动落到全书开头附近；预览按全书坐标取前后文，显示的上下文也跟着错位，但不报任何错。（`tests/spice.test.js`「resolvePatches：换算到全书坐标」）
- **锁定的补丁永远不能勾**：`patchView` 用 `data-locked` 标出，`refresh` 统一解禁按钮时跳过它。去掉这个标记，生成结束时会把对不上原文的补丁一起解禁。
- **标记文字在四处**：`PATCH_FORMAT` / `wholeInstructions`、`SPICE_FORMAT`、`ask` 的 `markers`、`MARK_RE` / `TYPE`。改一处要全改。
- **`normalizeForMatch` 是 `evidence.js` 共用的**：改它同时影响定稿依据核对、查原文依据核对和加料定位。
- **`spiceCap` 与续写的 `modelKey` 取键规则必须一致**（见分段那篇）。
- **显示层判断「认没认出章节」用的是标题是否以「第 」（带空格）开头**（`showInfo`）：全书标题都写成「第 1 章」这种带空格的，信息行会误报「没认出章节标题」。只影响提示文字。
- **`scanCandidates` 算了 `score`，界面没用它排序**，候选按书中顺序列出。
- **`MAX_CANDIDATES` 的截断在「只看后接跳过词」过滤之前**：词太泛时，前 300 处可能大半被过滤掉，后面真正的加料点不在列表里。

## 相关单测

`tests/spice.test.js`：
- 「章节与扫描」：分节首尾相接覆盖全文、无标题按字数分段、开篇够长单独一节、跳过词加分与片段、跳过词不跨章
- 「就地资料」：短章整章 / 长章节选且 pos 在范围内、人物摘录只取加料点之前且不超预算、已加料记录只带勾过的、请求包含各块、接着写的请求带末尾
- 「解析与定位」：拆插入 / 替换 / 记录与完整性、缺字段标坏、清理引号和「之后」、不看标点全半角、省略号截短与重复计数、段落样式
- 「落成改动与合成」：句中插入拆段、半句挪到句末、段末插入、替换句中一句、替换整段保留缩进、改写到结尾、`resolvePatches` 坐标与默认不勾、重叠只用先出现的、改动清单与文件名、整本上限

- 「接回整本进度、书又超过整本上限」：`resumeMode` 退回逐处、`jobEdits` 按模式取勾上且有位置的改动

弹窗层 `spice-dialog.js`（暂停、连续失败停、toast 收集、截断续写拼接、导出）没有单测。

## 改动时要同步

- 使用手册「原作加料」各小节（两种方式、找加料点、生成与核对、导出、模型）。手册里写了 1.6 万字、1500 / 1200 字、8000 字、600 字、200 字、8 万字、七成、接 1 次 / 4 次等数字，改常量要一起改。
- `dialogs.js` 的 `showGuideDialog` 里「原作加料」那一条；`panel.js` 里 `spiceBook` 的 desc。
- `prompt-extras.js` 里 `spice` / `spiceWhole` 两条附加要求的说明。注意 `prompt-dialog.js` 的 `defaultText` 目前没有这两条，附加要求页不显示它们的默认提示词。
- `settings.js` 里 `spice` 路由的 hint 和 `maxTokens = 12288`。
