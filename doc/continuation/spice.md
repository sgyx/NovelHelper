# 原作加料：找位置、就地资料、补丁与正文两种输出、合成

> 类别：continuation · 更新：2026-12-15 · 状态：已实现

在一本已经写完的书上加内容（把一笔带过的场面写出来、加情节、从某处起改走向），
**原文其余部分一字不动**，结果导出成一份新的「加料版」txt。不碰对话、不碰世界书，在哪个对话里打开都行。

两种方式：
- **逐处加料**：一处一处生成，请求一两万字，和书多长无关。位置有两种来法：
  - **作者自己点**（1.14.0 起，主路径）：在弹窗里看正文、搜词、按百分比跳，点中一段。位置是原文偏移，
    模型只写正文（〓正文〓 + 〓记录〓），本地把它放到点中的位置。纯逻辑在 `spice-pick.js`。
    1.15.0 起点中之后还能：连着选几段一起重写、直接删掉、每处留多个版本来回切、接着往下写、
    改完之后在后文里找还照原来说的段落逐段改（查后文）；扫描出来的候选也能翻到正文里自己点；
  - **按词扫描 / 整章**：本地扫出一笔带过的场面，或者指定一章。发整章（或节选），模型输出补丁
    （在哪句话之后插入、把哪句换掉），本地按原句定位。
- **短篇整本**：整本连同要求发出去，输出补丁，可选允许「改写到结尾」。

两种来法出来的结果是**同一种结构**（带 `edit` 的补丁），预览、勾选、合成、导出共用一套。

为什么长篇不先整本补档（`spice.js` 文件头）：几百万字的连载逐段补档要几十上百次大请求，
而「把洞房那一处写出来」真正要的只是这一章、前后几段、这几个人在前文里的关系。人物检索在浏览器里做，不花钱。

## 关键文件

| 文件 | 职责 |
|------|------|
| `spice.js` | 纯逻辑：分节 `bookSections` / `sectionAt`、扫描 `scanCandidates`、就地资料 `regionFor` / `nameExcerpts` / `logFor` / `spotRequest`、提示词 `SPOT_INSTRUCTIONS` / `wholeInstructions`、解析 `parsePatches` / `cleanAnchor`、定位 `indexNormalized` / `locate` / `editFor` / `resolvePatches`、排段落 `layoutEdit` / `paragraphStyle` / `paragraphsOf`、合成 `applyEdits` / `changeList` / `spicedFileName`、整本上限 `wholeLimit` |
| `spice-pick.js` | 纯逻辑（作者自己点位置那条路）：全书分段 `detectWrap` / `buildParagraphs` / `paraAt` / `paraText` / `pickStyle`、百分比 `percentAt` / `posAtPercent`、正文窗口 `windowAround` / `growWindow`、搜索 `searchBook`、请求 `atContext` / `atRequest` / `AT_INSTRUCTIONS`、解析与检查 `parseProse` / `checkProse`、落成改动 `proseResult` / `pickedSpot` / `draftOf`、删掉 `deleteEdit` / `deleteResult`、多版本 `addVersion` / `versionResult`、查后文 `fixSpot` / `FIX_INSTRUCTIONS`、只导出改动 `changesDoc` |
| `spice-dialog.js` | `showSpiceDialog`：导入、找位置（`openReader` / `growReader` / `runFind` / `showPick` / `queuePicked`）、扫描、队列（`renderQueue`，含版本切换和查后文的 `followBox`）、逐处生成（`runSpots`）、整本生成、预览勾选（`patchView`）、导出；进度存 IndexedDB |
| `chunking.js` | 复用 `findChapters`、`decode`、`hashText`、`isBlockedError`、`isGenericError` |
| `evidence.js` | `normalizeForMatch`：比对时去标点、NFKC |
| `endmark.js` | `END_RULE` / `takeEnd`：【完】结束标记与截断判断 |
| `autopilot.js` | `captureToasts`：请求期间收集酒馆弹出的报错提示 |
| `tests/spice.test.js`、`tests/spice-pick.test.js` | 见文末 |

## 流程 / 调用链

```
面板「原作加料」→ index.js → showSpiceDialog
  打开时 savedJobs() 扫 sj:* → 「保存的加料进度」（接回 / 丢弃）
  选 txt → decode → \r\n 统一成 \n → openBook(text)
     sections = bookSections(text)；paraIndex = buildParagraphs(text)；style = pickStyle(text, paraIndex)
     hashText 查 sj:<hash>，没有就 emptyJob + 存 st:<hash>
     job.mode = resumeMode(job, 整本没超上限)：存的是整本、书又超过整本上限时改成逐处并保存
  ── 逐处 · 作者自己点位置 ──
  找 → searchBook(text, paraIndex, sections, query) → 点一条 → openReader(pos, words)
  跳到 % → openReader(posAtPercent(len, 百分比))；从头看 / 回到上次看到的地方（job.readPos）
  openReader：win = windowAround(paraIndex, para) → 渲染这一屏的 <p>；滚到底 growReader(1)，「↑ 往前翻」growReader(-1)
  点一段 → showPick → 「写这一处」/「先加进队列」→ queuePicked：pickedSpot(...)（id 'p<start>'）进 job.spots
  生成 → runSpots(list)，spot.at 存在时走：
     material = atRequest({ title, text, sections, spot, globalWant, names, log: logFor(spots, spot), redo })
     parsed   = ask({ system: AT_INSTRUCTIONS, promptId 'spice', more: MORE_SPOT, prose: true })   // parseProse
     fresh    = proseResult(text, spot, parsed, { style })   // 一条带 edit 的补丁（fixed: true）
     没写成而上一稿可用 → 保留上一稿，只写 note；否则 spot.result = fresh，没有 edit 的记成 failed
     写成了 → addVersion(spot, parsed)（每次写成留一版，最多 MAX_VERSIONS 版）
  按意见重写 → runSpots([spot], { feedback })：redo = { draft: draftOf(spot), feedback }
  接着往下写 → runSpots([spot], { extend: true })：请求带【已经写好的部分】，回复只是新接的一段，
     和上一稿拼成 draft + '\n' + 新内容 再 proseResult → 记成新的一版
  上一版 / 下一版 → spot.pick ± 1 → spot.result = versionResult(text, spot, { style })（不请求模型）
  连着选几段… → 再点一段定另一头（pickedPara..pickedEnd）→ pickedSpot({ para, paraEnd })；重写时超过 RANGE_MAX 拦下
  删掉选中的 → pickedSpot(...) + del: true，result = deleteResult(text, paraIndex, spot)，status 直接是 done，不请求模型
  后文有没有提到这件事（followBox）→ searchBook(..., { from: spot.at.end }) → 勾选 → 每段一条 fixSpot({ para, what })
     生成时走 atRequest 的 spot.fix 分支：system = FIX_INSTRUCTIONS，ask({ prose: true, fix: true })
     proseResult 用 checkProse(parsed, { original })；改完和原文一样 → same: true（不用改，不算失败）
  扫描候选的「到正文里点」→ openReader(候选位置, 场面词 + 跳过词)，之后和自己找的一样点段落
  ── 逐处 · 扫描 / 整章 ──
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
     → 只导出改动 changesDoc(text, sections, applied, title)
```

`ask` 内部：`runTask(ctx, 'spice', { system, user, format, lead, reminder, markers, signal, promptId })`，
`prose` 为真时用 `AT_FORMAT` / `AT_LEAD` / `AT_REMINDER` / `AT_MARKERS` 和 `parseProse`（再加 `fix` 为真时换成 `FIX_FORMAT` / `FIX_LEAD` / `FIX_REMINDER`），否则用 `SPICE_*` 和 `parsePatches`。
解析结果 `complete` 为假时，用 `continueRequest(material, raw)` 再要一次，把回复**拼接**后重新解析，最多 `more` 次；
`parseProse` 返回 `missing`（连〓正文〓都没有）时不接着要：那不是截断，是没按格式写。

## 核心设计（为什么这样做）

### 输出补丁，不整章重写

整章重写时模型会顺手改字、漏段、把原文压短，几千字里改了哪儿人眼对不出来。补丁只说
「在原文哪句话之后加什么 / 把哪句换掉」，插件在原文里找到那句话再落改动，没被改的原文保证一字不变；
找不到的锚点（模型改了字、编了一句）不能勾，作者一眼就知道。

### 作者点位置，模型只写正文（`spice-pick.js`）

扫描那条路要模型逐字抄一句原文来定位，抄错一个字这一处就用不了，而且只对有固定说法的场面找得准
（实测打斗类场面词后面跟着省略词的极少）。想在哪加，作者自己最清楚；作者的阅读器又不能选中文字，
所以在插件里看正文、点段落是主路径。位置是原文偏移，不经过模型，也就没有「对不上」这类失败。

**全书分段（`buildParagraphs`）**。导入时把全书分一遍段，结果是两个 `Int32Array`（`starts` / `ends`，
几百万字十几万段，不存对象），800 万字实测 40 毫秒。段是点选的单位，位置始终是原文偏移。
- `starts[i]` 在行首（含缩进），`ends[i]` 不含换行；空行不算段。
- **硬换行**（`detectWrap`）：只看开头 30 万字，行长分「按字数」「按显示宽度」两种口径各统计一遍，
  取更集中的那种；四成以上的行落在同一个长度（字数口径容差 1，宽度口径容差 2），**而且**这些满行里
  以句末标点结尾的不到一半，才算硬换行。只看行长会把每段差不多长的文字误判，所以加了行尾这一条。
  认出来后：缩进开头的行起新段，没写满的行是这段的最后一行。
- **超长的行**（超过 `LONG_PARA = 800` 字）按句末标点切成 400 字左右的块；整段没有句末标点就硬切，硬切不切开代理对。
- 段落样式 `pickStyle`：硬换行的书不能用 `paragraphStyle`（它按行统计，续行占多数，会算成「不缩进」），按段首行统计。

**正文窗口**。页面只渲染一屏：`windowAround` 以点中的段为准，前面带约 600 字、后面约 5000 字；
`growWindow` 往前或往后接一屏，超过 `WINDOW_MAX_PARAS = 400` 段时从另一头丢掉（返回 `dropped`，页面跟着删节点）。
往后是滚到底自动接，往前只给按钮：自动往前接会把内容往下顶，手一抖停不下来。

**搜索（`searchBook`）**，全在本地：
- 一个词：每段算一处。几个词（空格分开）：先按「同一段」找；只是离得近（`NEAR = 120` 字以内，相邻几段）的
  先记下，等同段的找完再补进去，而且附近已经有同段命中的不补。不分这两档的话，一处同段命中的前后几段
  也都「离得近」，同一个地方会重复列出好几条。
- 拿最长的词带头找（通常最少见）；`hits` 最多 `SEARCH_LIMIT = 100` 条，数到 2000 处就不数了（`capped`）。
- `chapters`：标题里带这些字的章，纯数字按章号。只认真正的章（`'number' in section`），按字数切出来的伪分节不算。
- 什么都没找到、去标点后有 8 个字以上：当成粘贴了一句原文，把字拼成「字间允许 6 个以内非字母数字」的正则直接在原文上搜。
  不给全书建去标点的索引（`indexNormalized` 那种，几百万字要多占几百兆）。
- 硬换行的书：词可能正好被折到两行上，所以带头的词用「字间允许夹一个换行」的正则找，其余的词在去掉换行的文本上比。

**请求（`atRequest`）**。`atContext` 取位置之前的原文（最多 `AT_BEFORE = 6000` 字，不越过本章开头；
离本章开头不到 1500 字时往上一章借，标题里注明）和之后的原文（`AT_AFTER = 2500` 字），边界落在换行处。
中间用【在这里写】或【要换掉的这一段】标出位置。其余块和扫描那条路一样：要求、人物摘录（`nameExcerpts`，只取位置之前）、
已加料记录（`logFor`）。`spot.target > 0` 时加【篇幅】。`redo` 有值时加【上一稿】和【作者对上一稿的意见】。

**解析与检查**。输出是 `〓正文〓` + `〓记录〓` + 【完】。
- 没有〓正文〓标记 → `missing`，不采用：没有标记就分不出正文和预设带出来的状态栏、开场白，不猜。回复开头存在补丁的 `content` 里给作者看。
- 写了【完】或者写到了〓记录〓都算写完（记录排在正文后面）。
- 正文开头的章节标题行剥掉；正文里夹着的〓…〓标记行去掉（截断后接着要的那次，模型可能又写一遍标记）。
- `checkProse`：正文不超过 300 字且像拒绝语 → 存疑；`target > 0` 且字数不到三成 → 存疑。存疑的照样算出位置，只是 `on = false` 并写进 `warn`。
  拒绝语只在短正文上判：长正文里人物说一句「我不能继续了」是正常对白。**这些阈值没有用真模型校准过。**

**落成改动（`proseResult`）**。结果是一条带 `edit` 的补丁（`fixed: true`，没有 `anchor`）：
接在后面 = 在 `at.end` 插入；重写这一段 = 从缩进之后换到 `at.end`（缩进留在原文里）。
段落怎么接用 `spice.js` 的 `layoutEdit`，它是从 `editFor` 里拆出来的，两条路共用，免得缩进和空行各算各的。

**选一个范围（1.15.0）**。`pickedSpot` 的 `paraEnd`：`at` 从第一段开头到最后一段结尾，`id` 仍是 `p<第一段起点>`。
接在后面 = 接在最后一段后面；重写 = 这几段一起换掉。重写的范围超过 `RANGE_MAX = 3000` 字在弹窗里拦下
（`rangeProblem`）：要换掉的原文整块进请求，再长一次写不完，也说不清要保留什么。只在界面拦，`pickedSpot` 本身不限。
已在队列里的位置再点一次是改它的要求；**放法或范围变了就清空 `result` 和 `versions`**（那是按另一种放法排的）。

**删掉（1.15.0）**。不请求模型：`spot.del = true`，`deleteResult` 给一条 `type: 'delete'` 的补丁，`status` 直接是 `done`。
`deleteEdit` 删到哪：整段的删到下一段开头（连换行和段间空行一起，不留空行）；全书最后一段后面没有下一段，
改成连前面的换行删；长行里切出来的一块（不在行首或不在行尾）只删这一块的字，不动换行。
和别的改动一样能取消勾选、移出队列。弹窗里已经写好内容的段不让直接删（删除点了就生效，误点会丢一稿）。

**多个版本（1.15.0）**。重写出来的不一定比上一版好，所以每次写成都留一版：`spot.versions = [{ content, log, complete }]`，
`spot.pick` 是现在用的那一版，最多 `MAX_VERSIONS = 5` 版，超了丢最早的。版本里只存正文，不存算好的 `edit`：
切换时 `versionResult` 用 `proseResult` 重算（放法和位置在 `spot` 上，存两份会对不上）。
`addVersion` 第一次调用时发现没有 `versions` 而 `draftOf(spot)` 有，会把那一稿补成第一版：1.14.0 的进度第一次重写后是「第 2 / 2 版」。
没写成的、查后文「不用改」的不进版本。

**接着往下写（1.15.0）**。`atRequest` 的 `extend: { draft }`：请求里多一块【已经写好的部分】，要模型只写接在后面的新内容，
【篇幅】说的是新接的这一段。回来的正文在 `runSpots` 里拼成 `draft + '\n' + 新内容` 再落位置、记成新的一版，
所以上一版原样留着。查后文的条目没有这个按钮。

**查后文（1.15.0）**。改了一场戏的结果，后面常有几处还照原来的在说。不做自动判断（要读全书），做成作者自己搜：
每处下面的 `followBox` 用 `searchBook` 的 `from` 只在这一处之后找（默认词是人物的第一个名字），作者勾上对不上的段落、
写一句「改了什么」（存在 `spot.follow = { words, what }`），每段生成一条 `fixSpot`：就是一条 `replace: true`、`target: 0`、
带 `fix: <改了什么>` 的普通条目，`id` 仍是 `p<start>`。
- 请求走 `atRequest` 的 `spot.fix` 分支：【前面改动了什么】+【要改的这一段】+ 前后各一小截（前 2000 / 后 800 字，
  用 `atContext` 的尺寸参数），不带人物摘录和加料记录：只是把一句话对上，带多了反而容易借题发挥。
- 提示词是独立的一套（`FIX_INSTRUCTIONS` / `FIX_LEAD` / `FIX_REMINDER` / `FIX_FORMAT`）：只改对不上的地方，其余逐字照抄。
  **不能复用 `AT_REMINDER`**，那里写着「不要抄原文」，和这里的要求正相反。
- `checkProse` 的 `original`：改完长度不到原来的一半、或超过两倍加 60 字 → 存疑默认不勾（多半不只改了那一处）；
  原文这一段本身就像拒绝语的（人物说「我不能…」）不按拒绝语判。
- 改完和原文一样（去空白后比）→ 补丁 `same: true`、没有 `edit`：模型认为不用改，界面写「不用改」，`status` 记 `done`，不算失败。
- 只能找到点了名的地方，原文里没点名的暗示搜不到，界面和手册里都写了。

**扫描候选到正文里点（1.15.0）**。扫描候选每行多一个「到正文里点」：`openReader(候选位置, 场面词 + 跳过词)`，
之后和自己找的一样点段落，走只写正文这条路。扫描原来的勾选入队（补丁路线）还在；方案里说的「扫描命中的也只写正文、
省略句换或留」没有自动做，是让作者自己点。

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
  target,          // 作者点位置时「大约多少字」的上一次取值，作这本书的默认（可缺，缺了按 DEFAULT_TARGET = 1500）
  readPos,         // 正文里上次看到的位置（原文偏移，可缺）
  spots: [{ id: 's<pos>', pos, sectionTitle, snippet, want, status: 'pending'|'running'|'done'|'failed', note,
            result: { patches: [resolved...], log, complete, at } | null },
          // 作者点的：id 是 'p<段落起点>'，多这几个字段
          { id: 'p<start>', pos: <start>, at: { start, end }, replace, target, feedback, sectionTitle, snippet, want, status, note,
            result: { patches: [一条，fixed: true，无 anchor], log, complete, at } | null,
            // 1.15.0 起可能有（都可缺）：
            versions: [{ content, log, complete }], pick,   // 写成过的各版正文和现在用的那一版
            del: true,                                       // 删掉这一段（几段），补丁 type 是 'delete'，不请求模型
            fix: '<前面改了什么>',                            // 查后文的条目：replace 恒为 true、target 为 0
            follow: { words, what } }],                      // 这一处的「后文有没有提到这件事」里填过的词和说明
  whole: { want, reroute, status, note, result: { patches, log, complete, at } | null },
  updatedAt }
```

`JOB_VERSION` 没有因为 1.14.0、1.15.0 升：新字段都是可缺的，旧进度原样接回。**不要为加字段升版本**：
`openBook` 遇到版本不对的进度会用空进度盖掉它（见下面「不变量」）。旧版插件读到 `p` 开头的条目也认：
它有 `pos` 和 `snippet`，重新生成时会按扫描那条路走，结果仍是带 `edit` 的补丁。
补丁的 `type` 多了 `'delete'`（`insert` 为空串的 `edit`），`jobEdits` / `applyEdits` 不看 `type`，照常合成；
`same: true` 的补丁没有 `edit`，`jobEdits` 自然跳过。

表单字段边输边 800ms 防抖写回；关弹窗时再写一次。生成中不许关弹窗。

### 导出

`spicedFileName(title, suffix = '加料版')` → `书名（加料版）.txt`，`\/:*?"<>|` 和控制字符换成 `_`，空书名用「小说」。
UTF-8 Blob 下载。改动清单每行「章名：插入 n 字 / 换掉原文 m 字，写成 n 字 / 删掉原文 m 字」（`added === 0` 的算删掉），字数不算空白（插一段和拆成三段读起来一样多）。

只导出改动（`changesDoc`）：`书名（加料改动）.txt`，每处一个标题「序号 / 总数 · 章名 · 全书 x%」，
下面是前一段原文、换掉的原文（有的话）、新写的、后一段原文，按书里的先后。只列合进去的（`applied`），重叠被跳过的不列。
删掉的地方列「【删掉的原文】…」和一句「【这一段删掉了，没有新写】」。

## 不变量与易错点

- **补丁坐标绑死在这份原文上**：`edit.start/end` 是 `\r\n` 统一后的解码文本里的绝对位置，存在进度里。进度按 `hashText` 找，原文变了就是另一份进度；但如果改了 `decode` 或换行统一规则，同一个文件会得到新的 hash，旧进度在列表里还能「接回」（用的是存下的 `st:` 原文，坐标仍对）。不要在接回时重新解码文件。
- **逐处模式 `resolvePatches` 必须传 `offset: region.start`**：漏传 = 改动落到全书开头附近；预览按全书坐标取前后文，显示的上下文也跟着错位，但不报任何错。（`tests/spice.test.js`「resolvePatches：换算到全书坐标」）
- **作者点的位置存的是原文偏移（`spot.at`），不是段号**：分段规则（`detectWrap` 的门槛、`LONG_PARA`）以后可以改，
  改了之后同一个偏移可能落在另一个段里，但偏移本身和已经算好的 `edit` 都不受影响。反过来，**不要把段号存进进度**。
- **`id` 两种前缀不能撞**：扫描的是 `s<pos>`，作者点的是 `p<start>`。`addSpot` 按 `id` 查重（不按 `pos`），
  扫描候选的「已在队列」只看没有 `at` 的条目：作者点中的段落起点可以和某个扫描命中落在同一个偏移上。
- **`proseResult` 的结果必须带 `edit` 才算写成**：没有 `edit` 的（没标记、空）`status` 记成 `failed`，
  「生成还没写的」才会再带上它；记成 `done` 的话它就永远停在「没写成」。
- **重写没成不能盖掉上一稿**：`runSpots` 里先看 `fresh.patches[0].edit`，没有而 `draftOf(spot)` 有，就只写 `note`。
  例外是查后文的 `same`（不用改）：它没有 `edit` 但不是失败，要照常写进 `result`，`status` 记 `done`。
- **版本里只存正文，`result` 是从选中的那一版算出来的**：改 `spot.pick` 之后必须跟着 `spot.result = versionResult(...)`，
  只改 `pick` 的话界面显示第 2 版、导出的还是第 3 版。放法或范围变了要连 `versions` 一起清。
- **`del` / `fix` 的条目和普通的共用 `p<start>` 这个 id**：同一段上只能有一条。`queuePicked` 遇到同 id 的 `del` / `fix` 条目
  会先把它摘掉当新的一处；查后文入队时同 id 已存在就跳过（不盖掉作者在那一段上写好的内容）。
- **`runSpots` 要先滤掉 `del`**：删掉的条目没有要生成的东西，`pending` 计数、「生成还没写的」都不算它；
  漏了这一步会拿一条删除去请求模型，回来的正文把删除变成重写。
- **几处改动落在同一段原文上**（连选的范围盖住了另一处、查后文的段落又被删掉）：不在入队时拦，
  `applyEdits` 只合先出现的那处，另一处进改动清单的「没合进去」。
- **查后文和写新内容是两套提示词**：`FIX_*` 要「其余逐字照抄」，`AT_*` 要「不要抄原文」，`ask` 靠 `fix` 参数分开，混用两头都坏。
- **`layoutEdit` 做替换时 `start` 要落在缩进之后**：从行首换的话缩进一起被换掉，新段落没有缩进。`proseResult` 里自己跳过了空白。
- **正文框要 `position: relative`**（`.novel-workflow-reader`）：`openReader` / `growReader` / `firstVisiblePara` 都按段落的 `offsetTop` 算，
  去掉它，`offsetTop` 就变成相对弹窗，跳转落点和「现在看到百分之几」全错。
- **搜索框和百分比框里的回车要拦下来**：酒馆的弹窗把回车当「确定」，不拦会直接关掉弹窗。
- **锁定的补丁永远不能勾**：`patchView` 用 `data-locked` 标出，`refresh` 统一解禁按钮时跳过它。去掉这个标记，生成结束时会把对不上原文的补丁一起解禁。
- **标记文字在四处**：`PATCH_FORMAT` / `wholeInstructions`、`SPICE_FORMAT`、`ask` 的 `markers`、`MARK_RE` / `TYPE`。改一处要全改。
  作者点位置那条路另有一套：`AT_INSTRUCTIONS`、`AT_FORMAT`、`AT_MARKERS`、`PROSE_MARK_RE`（都在 `spice-pick.js`）。
- **`runTask` 的 `markers` 只是兜底**：显示正则把〓正文〓吃掉时退回只做思考标签清理的版本，那时正文里预设带出来的状态栏会原样留着。
  方案里写的「拿原始回复按标记切段、再单独清理正文」还没做。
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

`tests/spice-pick.test.js`：
- 「全书分段」：一行一段与起止、超长行按句末切且不丢字、硬切不切开代理对、硬换行（按字数 / 按宽度）并回段、每段差不多长的正常排版不误判、按位置找段
- 「百分比与窗口」：换算与越界、窗口前后带多少、往前往后翻接得上、太大从另一头丢、翻到头不动
- 「搜索」：单词每段一处、两词同段、相邻段也算且不重复列、章名与章号（伪分节不算）、命中太多时的条数与总数、粘贴原句标点对不上、硬换行书里被折开的词
- 「固定位置的请求」：接在后面 / 换掉这一段时前后原文怎么切、按意见重写带上一稿、离章首太近往前借、长章节选
- 「解析与检查」：拆正文和记录、没标记不认、标记加粗和多写的章节标题、截断、重复标记、拒绝语与过短
- 「落成改动」：插入与替换的段落和缩进、原文其余部分逐字不变、全书最后一段、长行中间一块、没写成的不能勾、存疑的有位置但不勾
- 「只导出改动」：顺序、章名与百分比、前后原文、替换时补回缩进
- 「选一个范围、删掉」：连着几段的范围与请求、删整段不留空行、段间空行的书删完仍只空一行、全书最后一段、长行里的一块
- 「多个版本与接着写」：每次写成记一版并选中最新的、切换后结果跟着换、旧进度补第一版、超过上限丢最早的、接着写的请求带已写部分
- 「查后文」：只找位置之后的、请求只带这一段和前后一小截、只动几个字的正常勾上、原样抄一遍算不用改、长短差太多默认不勾、原文本身像拒绝语的不误判

弹窗层 `spice-dialog.js`（看正文与翻页、点段落、暂停、连续失败停、toast 收集、截断续写拼接、导出）没有单测，
1.14.0 在本地酒馆用假接口手工走过：搜索四种输入、百分比跳转、往前往后翻、点段落生成、重写这一段、按意见重写、
截断续要、没标记（有 / 没有上一稿）、拒绝语、硬换行的书、手机宽度、接回旧进度、三种导出。
1.15.0 同样用假接口走过：旧进度第一次重写补成第一版、上一版 / 下一版切换（到头按钮禁用）、接着往下写、
查后文（找、入队、生成后已勾；长度差太多默认不勾）、连着选 3 段重写、删掉两段（正文划线、不计入待生成）、
已有内容的段拒绝直接删、扫描候选「到正文里点」、三种导出里删除和范围重写的结果、
取消连选、重写范围超 3000 字被拦（去掉重写的勾后提醒消失）、手机宽度下队列和选中框的排版。
没在酒馆里点过的：查后文「不用改」（只有单测）。
**两版都没有用真模型跑过**，`checkProse` 的几个门槛是估的。

## 改动时要同步

- 使用手册「原作加料」各小节（两种方式、自己找位置、按词扫描、生成与核对、导出、模型）。手册里写了 1.6 万字、1500 / 1200 字、8000 字、600 字、200 字、8 万字、七成、接 1 次 / 4 次，以及自己找位置的 120 字、8 个字、100 条、约 5000 字一屏、默认 1500 字、6000 / 2500 / 1500 字、三成、重写一次最多 3000 字、最多 5 版、查后文「不到一半或超过两倍」等数字，改常量要一起改。
- 方案文档 `doc/continuation/adapt_plan.md` 的「分步实施」里记着哪些做了、哪些没做，做了新的一步要改那里的状态。
- `dialogs.js` 的 `showGuideDialog` 里「原作加料」那一条；`panel.js` 里 `spiceBook` 的 desc。
- `prompt-extras.js` 里 `spice` / `spiceWhole` 两条附加要求的说明。注意 `prompt-dialog.js` 的 `defaultText` 目前没有这两条，附加要求页不显示它们的默认提示词。
- `settings.js` 里 `spice` 路由的 hint 和 `maxTokens = 12288`。
