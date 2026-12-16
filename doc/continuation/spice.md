# 原作加料（改编原作）：第一屏分流、找位置、就地资料、补丁与正文两种输出、成批、暗线、合成

> 类别：continuation · 更新：2026-12-15 · 状态：已实现（第一屏「想怎么改」1.20.0）

在一本已经写完的书上加内容（把一笔带过的场面写出来、加情节、从某处起改走向），
**原文其余部分一字不动**，结果导出成一份新的「加料版」txt。不碰对话、不碰世界书，在哪个对话里打开都行。

两种方式：
- **逐处加料**：一处一处生成，请求一两万字，和书多长无关。位置有两种来法：
  - **作者自己点**（1.14.0 起，主路径）：在弹窗里看正文、搜词、按百分比跳，点中一段。位置是原文偏移，
    模型只写正文（〓正文〓 + 〓记录〓），本地把它放到点中的位置。纯逻辑在 `spice-pick.js`。
    1.15.0 起点中之后还能：连着选几段一起重写、直接删掉、每处留多个版本来回切、接着往下写、
    改完之后在后文里找还照原来说的段落逐段改（查后文）；扫描出来的候选也能翻到正文里自己点；
  - **按词扫描**（1.16.0 起）：本地扫出一笔带过的地方，位置也由本地按那句话算好（`spice-batch.js` 的 `scanSpot`），
    之后和作者自己点的走同一条路（只写正文）。成批跑要的东西（让模型先筛一遍、哪种失败停哪种跳过、自动重写一次、
    开跑前的预告和试写、导出带标记）也在 `spice-batch.js`；
  - **暗线**（1.17.0 起）：几场按顺序推进的戏插在原文的空档里。本地找几个人同时出现的地方，模型从清单里挑几处、写每处推进到哪一步，
    作者改过后入队；位置是清单上那一处的后面，同样只写正文，写的时候多带设定、阶段表和前面几处的记录。纯逻辑在 `spice-group.js`；
  - **整章**（和 1.16.0 之前存下的扫描进度，`id` 以 `s` 开头的条目）：发整章（或节选），模型输出补丁
    （在哪句话之后插入、把哪句换掉），本地按原句定位。
- **短篇整本**：整本连同要求发出去，输出补丁，可选允许「改写到结尾」。

1.20.0 起面板按钮和弹窗叫「改编原作」，导入后最上面是「想怎么改」（方案的 A5）：作者说一句想改什么，插件提词、本地搜、按命中分布建议用哪种做法，
要改后面走向的转到续写弹窗的「从中间改走向」。纯逻辑在 `spice-route.js`，见下面「第一屏：想怎么改」。

两种来法出来的结果是**同一种结构**（带 `edit` 的补丁），预览、勾选、合成、导出共用一套。

为什么长篇不先整本补档（`spice.js` 文件头）：几百万字的连载逐段补档要几十上百次大请求，
而「把洞房那一处写出来」真正要的只是这一章、前后几段、这几个人在前文里的关系。人物检索在浏览器里做，不花钱。

## 关键文件

| 文件 | 职责 |
|------|------|
| `spice.js` | 纯逻辑：分节 `bookSections` / `sectionAt`、扫描 `scanCandidates`、就地资料 `regionFor` / `nameExcerpts` / `logFor` / `spotRequest`、提示词 `SPOT_INSTRUCTIONS` / `wholeInstructions`、解析 `parsePatches` / `cleanAnchor`、定位 `indexNormalized` / `locate` / `editFor` / `resolvePatches`、排段落 `layoutEdit` / `paragraphStyle` / `paragraphsOf`、合成 `applyEdits` / `changeList` / `spicedFileName`、整本上限 `wholeLimit` |
| `spice-pick.js` | 纯逻辑（作者自己点位置那条路）：全书分段 `detectWrap` / `buildParagraphs` / `paraAt` / `paraText` / `pickStyle`、百分比 `percentAt` / `posAtPercent`、正文窗口 `windowAround` / `growWindow`、搜索 `searchBook`、请求 `atContext` / `atRequest` / `AT_INSTRUCTIONS`、解析与检查 `parseProse` / `checkProse`、落成改动 `proseResult` / `pickedSpot` / `draftOf`、删掉 `deleteEdit` / `deleteResult`、多版本 `addVersion` / `versionResult`、查后文 `fixSpot` / `FIX_INSTRUCTIONS`、只导出改动 `changesDoc` |
| `spice-batch.js` | 纯逻辑（成批）：一句话的范围 `sentenceAt`、扫描命中落在哪 `scanSpot`、筛选 `triageRange` / `triageBatches` / `triageRequest` / `parseTriage` / `TRIAGE_INSTRUCTIONS`、跑的规则 `failureKind` / `resultTrouble` / `retryNudge` / `countsAsFailure` / `betterResult` / `STOP_AFTER` / `QUOTA_STRIKES`、导出 `markEdits` / `mapPercent` |
| `spice-group.js` | 纯逻辑（暗线）：几个人同时出现的地方 `meetings` / `sampleMeetings`、排阶段 `planRequest` / `parsePlan` / `PLAN_INSTRUCTIONS`、组里的一处 `groupSpot` / `groupMembers`、按顺序 `groupGate` / `groupStale`、写一处时多带的资料 `groupBlock` |
| `spice-route.js` | 纯逻辑（第一屏）：`ROUTE_WORDS_INSTRUCTIONS` / `parseRouteWords`（提词）、`wordCounts`、`clusterHits` / `routeAdvice` / `wantsReroute`（给建议）、`PROBE_INSTRUCTIONS` / `PROBE_LEAD` / `PROBE_REMINDER` / `probeRequest`（试写两百字） |
| `spice-dialog.js` | `showSpiceDialog({ onFork })`：第一屏（`runRoute` / `hereAt` / `goScan` / `goGroup` / `goFork`、试写）、导入、找位置（`openReader` / `growReader` / `runFind` / `showPick` / `queuePicked`）、扫描、队列（`renderQueue`，含版本切换和查后文的 `followBox`）、暗线（`renderGroupRows` / `moveRow` / `renderGroups`）、逐处生成（`runSpots`）、整本生成、预览勾选（`patchView`）、导出；进度存 IndexedDB |
| `chunking.js` | 复用 `findChapters`、`decode`、`hashText`、`isBlockedError`、`isGenericError` |
| `evidence.js` | `normalizeForMatch`：比对时去标点、NFKC |
| `endmark.js` | `END_RULE` / `takeEnd`：【完】结束标记与截断判断 |
| `autopilot.js` | `captureToasts`：请求期间收集酒馆弹出的报错提示 |
| `autopilot-logic.js` | `classifyError` / `quotaDelay`：报错分类和限流等多久，`failureKind` 复用 |
| `keepalive.js` | 成批跑和筛选期间的后台保活（和自动写本卷共用开关） |
| `tests/spice.test.js`、`tests/spice-pick.test.js`、`tests/spice-batch.test.js`、`tests/spice-group.test.js`、`tests/spice-route.test.js` | 见文末 |

## 流程 / 调用链

```
面板「改编原作」→ index.js openSpice → showSpiceDialog({ onFork: forkFromSpice })
  ── 第一屏：想怎么改（导入后显示）──
  「帮我找」findRoute：词框空 → runTask('spice', promptId 'spiceRoute', ROUTE_WORDS_INSTRUCTIONS) → parseRouteWords → 填进词框；然后 runRoute
  runRoute：wordCounts（每个词几处）→ 去掉 0 次的词 → searchBook(几个词) → 凑不到一起时退回最少见的那个词
       → routeAdvice({ sentence, hits, total, textLength })
          reroute：提示 +「去改走向」goFork；here：每处「就在这里改」hereAt（openReader + 选中那一段 + 要求填那句话）；
          spread：「每一处的同一类场面都补上」goScan /「在这些地方推进一条暗线」goGroup（填好人物和那句话）+ 只改其中一处的列表；none：提示换叫法
  goFork：saveJob → popup.complete → onFork({ title, text, charset })（index.js：当前对话属于作品或聊过 → doNewChat → openContinuation({ preset })）
  「试写两百字」→ runTask('spice', PROBE_INSTRUCTIONS, lead PROBE_LEAD, reminder PROBE_REMINDER)：原文取选中那一段（没选取全书中间）往前 1500 字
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
  ── 逐处 · 扫描（成批）──
  扫描全书 → scanCandidates(text, sections, { sceneWords, skipWords, strongWords }) → 候选（kind: skip / tail / strong / plain）
     每条候选 candidateSpot(item) = scanSpot({ text, index, sections, candidate })：位置和放法算好，列表里写出来
  让模型先筛一遍 → triageBatches → 每批 runTask('spice', { promptId: 'spiceTriage', system: TRIAGE_INSTRUCTIONS, user: triageRequest(...) })
     → parseTriage → job.triage[候选 pos] = { verdict, names }；漏掉的编号再问一次；被拦的批对半拆
  把勾选的加进队列 → job.spots.push(scanSpot 的结果 + triage 认出的 names)（id 'p<at.start>'，带 scan / elided）
  先试写 3 处 → runSpots(还没写的前 3 处)；生成还没写的 → runSpots(全部还没写的)
  runSpots 每处 writeSpot(spot)：atRequest → ask → proseResult；resultTrouble 有问题 → 带 retryNudge 再写一次 → betterResult
     请求失败 → failureKind：blocked / other 跳过，fatal 立刻停，quota 等 wait 秒再写这一处
     连着 STOP_AFTER 处没写成 → 停
  ── 逐处 · 暗线 ──
  找这几个人同时出现的地方 → meetings(text, paraIndex, sections, 人名) → job.groupDraft.rows（每处 { first, last, start, end, paras, section, snippet, step, on }）
  让模型排阶段 → picked = sampleMeetings(rows.length)
     → runTask('spice', { promptId: 'spiceGroup', system: PLAN_INSTRUCTIONS, user: planRequest(...), markers: PLAN_MARKERS })
     → parsePlan(raw, picked.length) → rows[picked[n - 1]] 勾上、填 step；setting 写进 groupDraft
  换位置 → openReader(那一处) → 点一段 → moveRow(段号)（不走 showPick）
  把这组加进队列 → job.groups.push({ id: 'g…', want, names, setting, stepwise: true })
     → 每个勾上的 row：groupSpot(...)（id '<组 id>-<段落起点>'，接在 row.last 那一段后面）进 job.spots
  写第 N 处 / 生成还没写的 → runSpots：暗线条目先看 groupGate（前一处没写成或没勾上 → 挂着）
     和 stepwise（成批时每组只写一处）→ writeSpot：groupBlock(...) 作为 atRequest 的 group 参数，
     logFor 只看别的组和普通条目（同组的记录已经在 groupBlock 里）
  ── 逐处 · 整章（和旧进度里 id 以 s 开头的条目）──
  「加这一章」：按章号（section.number）或标题里的字 → addSpot({ pos: section.start })（整章，没有 snippet）
  runSpots → writeSpot 里 spot.at 不存在时走：
     region   = regionFor(text, section, spot.pos)
     material = spotRequest({ title, text, sections, spot, region, globalWant, names, log: logFor(spots, spot) })
     parsed   = ask({ system: SPOT_INSTRUCTIONS, promptId 'spice', more: MORE_SPOT })
     resolved = resolvePatches(text.slice(region.start, region.end), parsed.patches, { offset: region.start })
     spot.result = { patches: resolved, log, complete, at }
  ── 短篇整本 ──
  生成 → ask({ system: wholeInstructions({ reroute }), material: wholeRequest, promptId 'spiceWhole', more: MORE_WHOLE })
       → resolvePatches(text, patches, { allowReroute })
  ── 导出 ──
  jobEdits(job)（按 job.mode 取逐处或整本里勾选且有 edit 的）→ [勾了加标记时 markEdits] → applyEdits(text, edits)
     → 下载 spicedFileName(title)；改动清单 changeList(sections, applied/skipped)
     → 只导出改动 changesDoc(text, sections, applied, title)
  原书读到 x% → mapPercent(text.length, edits, x)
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

### 第一屏：想怎么改（`spice-route.js`，1.20.0）

新人打开弹窗不知道该用哪种做法，但知道自己想改什么：先说一句，插件帮着找地方、给建议，而不是先让人在几种模式里选（用户否掉过「先选模式的卡片式入口当主路」）。
下面那排按钮是给已经知道怎么做的人的捷径，不是主路。

- **提词交给模型或作者，本地只数和搜**：不靠出现次数自动判断专有词（实测一句不含专有词的话，也有中位 4 个片段在书里出现 5 次以上）。
  提词是一次很短的请求（`spice` 路由、promptId `spiceRoute`），`parseRouteWords` 去编号引号、去重、丢掉超过 12 个字的（多半是把整句抄回来了），最多 5 个。
- **0 次的词不参与「同时出现」**：一个错词会让整个搜索落空；几个词凑不到同一段（或相邻几段）时退回最少见的那个词自己找，状态行写明。
- **分布判断**：`clusterHits` 把同一章里、或前后不到全书 1% 的命中并成一处；不超过 `HERE_MAX = 2` 处、而且 `searchBook` 没截断（`total` 不比列出来的多）才算「一两处」。
- **像改走向的话单独提示**：`wantsReroute` 按「结局 / 没死 / 赢 / 在一起……」这类词认。这种改动原文其余部分不可能一字不动，所以不管命中怎么分布都把「去改走向」放在最前面；
  只想改那一场戏的，「就在这里改」照样列着。正则认错的代价只是多一行提示。
- **「就在这里改」直接替作者选中**：翻到那一段、`pickedPara` 设好、要求框填那句话（框里已有内容就不覆盖），作者只要改两句、点「写这一处」。
- **转改走向要先关弹窗**：两个弹窗都是模态的，叠着开续写弹窗会压在下面。`goFork` 先存进度、`popup.complete`，再调 `onFork`；
  `index.js` 的 `forkFromSpice` 在当前对话已经属于作品或者聊过天时先新开对话（改走向会在当前对话里建书和讨论），再 `openContinuation({ preset })`。
- **试写两百字（方案里的「尺度体检」）**：用 `spice` 路由和同样的附加要求（`promptId` 沿用 `spice`），换掉 runTask 默认的「不要续写」引导语和提醒，
  不然测出来的不是正式写时的情况。原文取选中的那一段（没选就是全书中间）往前 1500 字。结果只显示开头 600 字，不进队列、不存。
- 那句话和搜的词存在 `job.route = { want, query }`，接回进度时填回；建议和试写结果不存（重新点一次不花钱 / 只花一次很短的请求）。

### 换掉 lead / reminder

`runTask` 默认的引导语和末尾任务提醒都在说「正文只供参考、不要续写」，加料本身就是要写正文，
不换掉模型会在「写」和「不要写」之间摇摆。所以传 `SPICE_LEAD` / `SPICE_REMINDER`。

### 分节：只按章，不按卷

`bookSections(text)`：`findChapters` 去掉卷标题后，每章一节，首尾相接覆盖全文；卷标题那一行归进上一章末尾。
第一个标题前超过 `PREFACE_MIN = 300` 字单独算「开篇」，不到就并进第一章（多半只是书名、作者、简介）。
认不出章节（不足 5 个标题）时每 `SECTION_CHARS = 6000` 字一段，尽量切在后半段的换行处，标题写「第 X～Y 字」。
`sectionAt` 二分查 pos 所在的节。

### 找加料点：三栏词，三种更像的命中

`scanCandidates` 只在本地按词找。三栏词：
- **场面词**（`DEFAULT_SCENE_WORDS`，洞房、圆房、花烛、春宵、云雨……共 21 个）：场面本身；
- **跳过词**（`DEFAULT_SKIP_WORDS`，拉灯、红烛、翌日、次日、天亮……共 11 个）：只有跟在场面词后面才算。单独算的话一本书里「翌日」能有几百处；
- **一笔带过的说法**（`DEFAULT_STRONG_WORDS`，一夜无话、此处省略、按下不表、一番\*之后……共 12 个，1.16.0 新增）：单独出现就算一处。
  `*` 代表 1 到 10 个不是标点和空白的字（`WILDCARD`），命中记的是原文里实际的那几个字和长度。
  打斗这类没有固定场面词的靠这一栏找：按场面词找打斗，后面跟着省略词的极少。
- 1.16.0 之前「一夜无话」这些放在跳过词里，旧进度的那一栏还留着：两栏都有的词按一笔带过的说法算，不重复命中。

怎么算：
- 场面词命中按节聚类：同一节里离上一个命中不超过 `CLUSTER_RANGE = 1500` 字的算同一处，各命中的位置记在 `hits`；
- 跳过词和一笔带过的说法落在 `[聚类起点, 聚类末个命中 + SKIP_RANGE(600)]` 内、且不越过本节结尾的，记进这一处的 `skipHits`
  （每条 `{ pos, word, length, strong }`）—— 不跨章算；
- **章名里的词不算**（`inHeading`，只对认出来的章）：「第十二章 洞房花烛」是在说这一章写什么，不是正文里的一处，也定不出位置；
- 每处一个 `kind`：`skip`（后面有跳过词或一笔带过的说法）、`tail`（场面词落在一章最后 `TAIL_RANGE = 300` 字里，
  只对认出来的章算，按字数切的伪分节不算）、`plain`（只是提到）；没挂在任何场面词后面的一笔带过的说法各算一处 `strong`
  （相隔 `STRONG_MERGE = 200` 字以内的并成一处）；
- 每处带 `snippet = snippetAround(...)`：命中前 50 字到后 110 字，收在本行内，且**不越过本章结尾**；
- 最多 `MAX_CANDIDATES = 300` 处，多出的数在 `truncated`。**超了先丢 `plain` 的**：以前是先截断、界面再过滤，词太泛时真正的加料点会被挤出列表。

`splitWords` 只留 ≥ 2 个字的词。界面默认勾「只看更像一笔带过的」（不显示 `plain`），过滤在显示层做。`score` 还在算，界面没用它排序。

### 成批：扫描命中的位置、筛选、跑的规则（`spice-batch.js`）

**为什么扫描命中的也由本地定位置**。以前把整章发给模型、让它输出「在哪句话之后插入」，抄错一个字这一处就作废，
几十处一起跑总有几处这样丢掉。扫描本来就知道那句话在哪，位置直接按它算，之后和作者自己点的完全同一条路
（`atRequest` / `proseResult` / 多版本 / 按意见重写 / 查后文都能用）。每处发出去的也从整章（最多 1.6 万字）变成前后几千字。

**一句话的范围（`sentenceAt`）**。不出所在的段；句末是 `。！？!?…`，后面跟着的引号、括号算在这一句里；
`start` 跳过句首空白（段首缩进留在原文里），`rawStart` 是上一句结束的地方；`first` / `last` 说它是不是这一段的头一句、末一句。

**落在哪（`scanSpot`）**，三种放法，记在 `spot.scan.where`：
- `replace`：候选里有一笔带过的说法（`skipHits` 里 `strong` 的第一个）→ 换掉它所在的**那一句**，`spot.elided` 记那几个字。
  只换一句不换整段：同一段里常常还有别的事（「拜堂成亲，送入洞房。红烛高照，一夜无话。」），整段换掉就得让模型把它们重写一遍。
  请求里这一块叫【要换掉的这一句】，并提醒「这句里交代的别的事要在新正文里写到」。
- `before`：没有，但聚类起点之后有「翌日 / 第二天 / 天亮 / 醒来」这类（`JUMP_RE`，写死的，和跳过词那一栏无关：这里要的是
  「时间跳走了」这个意思，那一栏作者可以改成别的）→ 接在它所在那句话的**前一句**后面；它是段首句时接在前一段后面。
  要是这句话里还带着场面词（「两人入了洞房，第二天才起身」），它自己就是一笔带过的那句，按 `replace` 处理。
- `after`：都没有 → 接在最后一个命中的词所在的那一段后面。

返回的条目和 `pickedSpot` 同构（`id` 也是 `p<at.start>`），多了 `scan: { words, skip, kind, where }` 和可能有的 `elided`。
`at` 可能是段落中间的一句话，不从段首起（见「不变量」）。`layoutEdit` 本来就处理句中的插入和替换（补丁那条路一直这么用）。

和方案的出入：方案里是模型另回一个标记说那句「换掉 / 保留」。没做成标记：多一个标记多一种拆不出来的失败。
改成默认换掉（留着「一夜无话」再接一场戏读着是矛盾的），作者可以在队列里点「改成留着那句」，
翻 `spot.replace` 后用 `versionResult` 拿现在这一版重新落位置，不用重新请求。

**让模型先筛一遍**。按词找到的不少只是碰巧提到这个词，写之前先花几次小请求筛掉：
- `triageRange`：命中前 `TRIAGE_BEFORE = 600` 字到最后一个命中后 `TRIAGE_AFTER = 400` 字，不出这一章，最长 2000 字；
- `triageBatches`：按字数（`TRIAGE_BUDGET = 10000`）和个数（`TRIAGE_MAX = 10`）分批；
- 输出每个片段一行「编号｜是 / 否 / 拿不准｜人物」。`parseTriage` 认 `｜` 和 `|`、编号前后的 `*` `=`、「不确定」；
  编号越界和重复的行不认；漏掉的编号在 `missing` 里；判「否」的不留人物；
- 弹窗里：漏掉的再问一次，第二次还漏记成「拿不准」；某一批被拦（或只回了 Bad Request）对半拆开再问，
  拆到只剩一处还被拦，多半就是要找的那种内容，记成「是」并带 `blocked: true`；别的错误停下，筛过的都留着；
- 结果存 `job.triage[候选的 pos]`；认出的人物在入队时抄到 `spot.names`，`writeSpot` 把它排在全书通用的人物前面去查前文摘录
  （一本书里各场戏的人不一样，全书通用的那几个名字不一定对得上）；
- 请求走 `runTask('spice', …)`，和写正文同一个模型；`promptId` 是 `spiceTriage`，附加要求页里没有这一条，
  所以「原作加料（长篇逐处）」里追加的文风要求不会带进筛选请求。

**跑的规则**。成批跑没人盯着，一处出问题不能让后面几十处都停下，而换哪一处都一样的问题要立刻停。
- 请求失败看 `failureKind(message, toasts)`（报错和请求期间的 toast 一起看：走自定义地址、中转站时抛出来的常常只有 Bad Request）：
  - `blocked`（`isBlockedError`）和 `other`（包括只回了一句 Bad Request 的）：这一处记成 failed、原因写进 note，**接着写下一处**。
    1.16.0 之前被拦是立刻停。被拦要排在 fatal 前面判：`classifyError` 把「提示词被拦截」也归在 fatal；
  - `fatal`（`classifyError`：密钥、余额、模型名、请求太长、当天额度）：立刻停；
  - `quota`：等 `wait` 秒（`quotaDelay`：报错里写了按它多等两秒，没写等一分钟，最多两分钟）再写这一处，
    同一处连着 `QUOTA_STRIKES = 3` 次还限流就停。等的时候可以暂停。
- 请求成功但写出来的有问题看 `resultTrouble(result)`：`missing`（拆不出正文）、`refusal`（很短、像拒绝）、`short`（不到要的三成）。
  有问题就带着 `retryNudge(trouble)`（附在请求最后的一句话，说清上一次为什么没法用）**自动再写一次**，
  `betterResult` 决定留哪次（第二次连正文都没有而第一次有，留第一次）。查后文的「不用改」和长度差太多不重写。
  `checkProse` 为此多返回一个 `doubt`（`refusal` / `length` / `short`），存在补丁上。
- 连着 `STOP_AFTER = 3` 处没写成（请求失败，或者 `countsAsFailure`：`missing` / `refusal`）就停。写短了不算：那一处有内容，只是没勾。
- 一次跑两处以上、以及筛选期间开后台保活（`holdAwake` / `releaseAwake`，只停自己开的）。

**预告和试写**。`updatePlan` 在队列下面写「还没写的几处、约几次请求、每次发出多少字」：每次多少字是拿前、中、后三处
真拼一遍请求量出来的平均数（800 万字的书上三处约 0.1 秒，全拼一遍在几百处时要好几秒）。
「先试写 3 处」（`TRY_COUNT`，还没写的超过 4 处才出现）只跑最前面 3 处。

**导出**。`markEdits`：新内容开头加 `MARK_OPEN`「〔加料〕」、结尾加 `MARK_CLOSE`「〔加料完〕」，贴着正文写在同一段里
（另起一段就要管缩进和段间空行，各本书排法不一样）；删掉的不加；只用在导出整本上。
`mapPercent`：原书读到百分之几在加料版里是百分之几，重叠的改动和 `applyEdits` 一样只算先出现的那处，
正好插在读到的位置上的算还没读。

**防剧透**（`job.spoiler`）：候选和队列的标题行不显示原文和命中的词，只有章名和百分比；展开一处看正文不受影响。

### 暗线：一组按顺序推进的改动（`spice-group.js`）

原文基本不动，在几处空档里插入一串有先后进展的戏。界面上叫「加一条暗线」（方案里的 A4）。

**位置为什么本地找**。读全书挑位置要几十上百次请求；暗线要的只是「这几个人在哪些地方碰得上面」，按名字在本地就能找全。
`meetings`：一段里出现了其中至少两个名字（只给一个名字就是这个人出现的段）算一次；用 `indexOf` 在全文上找再 `paraAt` 换算成段号，
830 万字、9000 章约 10 毫秒。合并规则：
- 同一章里隔得不到 `MEET_GAP = 1500` 字的并成一处（两人说话常隔着几段旁白，每段列一处清单会长几倍）；**不跨章并**：
  上一章结尾和下一章开头隔得再近也是两场戏，并了新内容会接在下一章里。
- 同段的最后一段后面，紧挨着（空白不超过 `TAIL_GAP = 300` 字、同一章）提到其中任何一个人的段落也并进来：
  「苏晴问林风去了哪里。」后面的「林风说去镇上了。」只点了一个人，接在前一段后面写会把一问一答切开。
- `last` 是新内容接在后面的那一段；`snippet` 是第一段里从第一个名字前一点起的 80 字。

**排阶段**。清单超过 `MEET_MAX = 150` 处时 `sampleMeetings` 均匀取（头尾都留），从 1 编号发给模型，每行「编号｜章名｜全书 x%｜摘句」。
模型输出〓设定〓 + 〓阶段〓（每行「编号｜这一场推进到哪一步」）+ 【完】。`parsePlan` 认 `**3**｜`、`第2处：` 这类写法，
编号超出清单、重复的不认；没写〓阶段〓标记时在整段回复里找这种行；一行都没有算 `missing`，界面列出回复开头。
提示词里写死了挑的原则：按先后一步步推进、到结尾不能公开、挑能单独相处的地方、别挤在同一章。
请求走 `runTask('spice', …)`，`promptId: 'spiceGroup'`，附加要求页里没有这一条（和 `spiceTriage` 一样：不写正文，不该带文风尺度那条）。

**作者审过再入队**。模型挑的只是勾选和填好的 `step`：作者可以取消、改说法、勾别的地方、「换位置」（`moving` 状态下点正文里的一段，
`moveRow` 把这一处的 `last` 改过去，不弹出选中框）。草稿 `job.groupDraft` 存在进度里：排阶段花了一次请求，关弹窗不能丢。
勾上的没写推进到哪一步的不让入队。

**组里一处的请求**。`groupSpot` 是一条接在 `last` 段后面的普通条目（`replace: false`），多 `group` / `step`。写的时候
`groupBlock` 拼成一整块作为 `atRequest` 的 `group` 参数，放在【作者的要求】后面：
- 【这条暗线的设定】（`group.setting`，空时用 `want`）；
- 【阶段表】全组各处，标出「← 这一处」和「（已写）」；
- 【这条暗线前面几处已经写了什么】前面写成且勾上的各处的记录（没有记录用正文前 200 字）；
- 【这一处推进到哪一步】+ 只写到这一步、不能被原文里的其他人发现、不能推翻原文后面的事、收尾回到【位置之后的原文】第一段的状态。
通用要求为空时的兜底换成「按下面这条暗线的设定和阶段表写这一处」，不能用「把略过的场面写出来」（会去补原文这里本来的那场戏）。
同组的不再进【已加料记录】（`logFor` 传过滤后的列表），免得一件事说两遍；别的组和普通条目照常进。

**按顺序写**。
- `groupGate`：前面有没写成或没勾上的（`patch.edit && patch.on`），后面的挂着：`runSpots` 里跳过，没有结果的记 `note`，
  有结果的不记（`note` 在已生成的条目上会当成「重新生成出了问题」显示，等前一处好了也还挂着）。挂起不算失败，不计入连着没写成。
- `stepwise`（默认真）：成批跑（`list.length > 1`）时每组只写一处，其余挂着。理由：后一处接着前一处写，前一处写歪了后面全歪。
  组面板里的「写第 N 处」只跑下一处；勾了「一口气写完」变成「写剩下的 N 处」（只含还没写过的，写好了没勾的那一处单独「重新写第 N 处」）。
- `groupStale`：前面某一处的 `result.at` 比这一处新（重写过、换过版本），这一处提醒「是按旧的写的」。不自动重写后面的。
- 勾选组里一处的补丁时整个重画队列（`patchView` 的回调里 `if (spot.group) renderQueue()`）：后面几处的提醒和组面板的「下一处」都跟着变。

**做不到的写在界面上**：原文其余部分不动，所以原文里的其他人到结尾都不会知道；原文后面接不住的事不能发生；不保证全书没有矛盾；
要公开、要改后面的走向用续写。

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

- 暂停（`ABORT_NAME`，或者限流等待时点了暂停）：这一处标「已暂停」，回到 pending（有旧结果的保留 done）；
- 哪种失败停、哪种跳过、什么时候自动重写，见上面「成批」里的「跑的规则」（`failureKind` / `resultTrouble`，在 `spice-batch.js`，有单测）；
- 重新生成失败时**保留上一次的结果**，状态仍是 done，原因写在 note；
- 整本那条路没变：仍用 `errorNote`，失败就停。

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
  strongWords,     // 一笔带过的说法那一栏（1.16.0，可缺，缺了按 DEFAULT_STRONG_WORDS）
  spoiler, mark,   // 防剧透、导出时加标记两个勾（1.16.0，可缺）
  triage: { '<候选 pos>': { verdict: 'yes'|'no'|'unsure', names: [...], blocked? } },   // 筛选结果（1.16.0，可缺）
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
            follow: { words, what },                         // 这一处的「后文有没有提到这件事」里填过的词和说明
            // 1.16.0 起扫描入队的条目多这几个（都可缺）：
            scan: { words, skip, kind, where: 'replace'|'before'|'after' },   // 怎么找到的、怎么放的
            elided: '一夜无话',                               // where 是 replace 时，要换掉的那句里一笔带过的说法
            names: [...] }],                                 // 筛选时认出的这一处的人物
  groups: [{ id: 'g<时间戳>', want, names, setting, stepwise }],   // 暗线（1.17.0，可缺）
  groupDraft: { want, names, steps, setting, planned, rows: [{ first, last, start, end, paras, section, snippet, step, on, moved? }] },   // 还没入队的暗线草稿（1.17.0，可缺）
  // 暗线的条目：id 是 '<组 id>-<段落起点>'，多 group: '<组 id>'、step: '这一处推进到哪一步'（1.17.0）
  // 补丁上 1.16.0 多一个 doubt: 'refusal'|'length'|'short'|''（存疑的原因，成批跑按它决定要不要自动重写）
  whole: { want, reroute, status, note, result: { patches, log, complete, at } | null },
  updatedAt }
```

`JOB_VERSION` 没有因为 1.14.0 到 1.17.0 升：新字段都是可缺的，旧进度原样接回。**不要为加字段升版本**：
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
- **`id` 两种前缀不能撞**：整章的（和旧进度里扫描的）是 `s<pos>`，作者点的和 1.16.0 起扫描入队的是 `p<start>`。`addSpot` 按 `id` 查重（不按 `pos`）。
  扫描候选的「已在队列」（`candidateQueued`）按 `scanSpot` 算出的 `id` 比，另外认旧进度里 `pos` 相同的 `s` 条目。
- **`spot.at` 不一定从段首起**：扫描入队的是一句话的范围。正文里标「已在队列」要按「范围和这一段有没有交叠」判（`spotCovering(i)`），
  按「段首落在范围里」判的话，段落中间的那一句永远标不上。`spotAt(段首)` 只用来找作者点的那种，找不到扫描的是对的。
- **扫描条目的「在正文里看」只翻过去、不选中**：选中了再点「写这一处」，会在同一个地方多出一处（两处重叠，导出时只合先出现的）。
- **`scanSpot` 的结果入队前要 `structuredClone`**：候选上缓存着同一个对象（`item.spot`），队列里的条目之后会被改（要求、结果、`replace`）。
- **`failureKind` 里被拦要排在 `classifyError` 前面**：后者把「提示词被拦截」和「400」归在 fatal，照它的话一处被拦整批就停了。
- **自动重写只带一句 `nudge`，不带上一稿**：带上一稿就成了「按意见重写」，模型会在一份太短或者是拒绝的稿子上改。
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
- **暗线条目的 id 不用 `p<start>`**（`<组 id>-<段落起点>`）：作者在同一段上点的那一处和暗线的一处可以同时存在，同 id 会互相覆盖。
  所以 `spotAt(start)`（点段落时找「已经在队列里的那一处」）要跳过暗线条目，不然点那一段会把暗线那一处的要求、放法拿去改。
- **暗线的挂起在 `runSpots` 里、`writeSpot` 之前判**：漏了这一步，前一处没写成时后一处照样写，接着一场不存在的戏，而且不报错。
- **同组的条目不进【已加料记录】**：`writeSpot` 给 `logFor` 的是去掉同组其它条目的列表。不去掉，前面几处的记录会在 `groupBlock` 和【已加料记录】里各出现一次；
  后面几处（书里更靠后、但先写好了的）也会混进来，模型会提前知道后面的进展。
- **`JUMP_RE` 是写死的**（翌日、第二天、天亮、醒来……）：别的题材里「时间跳走了」的说法（「三日后」「待到伤愈」）认不出来，
  那种候选会落到 `after`（接在最后一个命中的词那一段后面）。位置在候选列表里写着，不对的靠「到正文里点」。

## 相关单测

`tests/spice-route.test.js`（1.20.0）：提词去编号引号标点、整句不要、代码块；数命中与上限；像改走向的话；并成几处（同章、离得近）；一两处 / 散在全书 / 没搜到、截断了就不算一两处、改走向的话带 reroute；试写请求。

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

`tests/spice-group.test.js`：
- 「几个人同时出现的地方」：同段两个人才算与先后、只写一个名字、隔得近的并成一处且紧跟着只提一个人的段落也算、不跨章并、清单太长均匀取
- 「排阶段」：请求里的各块与编号清单、拆设定和各处（编号超出与重复不认、加粗与「第 N 处」）、没写标记也认、一行都没有算没按格式写
- 「组里的一处」：接在最后一段后面与 id、前一处没写成或没勾时挂着、前面重写过的提醒、请求里的设定阶段表和前面记录（以及兜底要求）、第一处没有前面记录、成员按位置排

`tests/spice-batch.test.js`：
- 「扫描：三种更像一笔带过的」：场面词后接跳过词、一笔带过的说法单独出现与 `*`、`*` 不跨标点、落在章尾、只是提到的与章名里的、旧进度两栏重复的词、候选太多先丢只是提到的
- 「扫描命中的位置」：一句话的范围、换掉一笔带过的那句并落成改动、接在「翌日」前一段后面、同段里把段拆开、场面词和「第二天」同句时换掉、什么都没有时接在段后、请求里的说明和 nudge
- 「让模型先筛一遍」：片段范围与分批、三种判断与人物与漏掉的编号、夹着解释的行不认
- 「成批跑的规则」：报错分四类、写出来的有没有问题与留哪一次、查后文「不用改」不算
- 「导出：标记与进度换算」：标记贴着正文且删掉的不加、百分比换算（前面加、后面加、正好在位置上、重叠）

弹窗层 `spice-dialog.js`（看正文与翻页、点段落、暂停、连续失败停、toast 收集、截断续写拼接、导出）没有单测，
1.14.0 在本地酒馆用假接口手工走过：搜索四种输入、百分比跳转、往前往后翻、点段落生成、重写这一段、按意见重写、
截断续要、没标记（有 / 没有上一稿）、拒绝语、硬换行的书、手机宽度、接回旧进度、三种导出。
1.15.0 同样用假接口走过：旧进度第一次重写补成第一版、上一版 / 下一版切换（到头按钮禁用）、接着往下写、
查后文（找、入队、生成后已勾；长度差太多默认不勾）、连着选 3 段重写、删掉两段（正文划线、不计入待生成）、
已有内容的段拒绝直接删、扫描候选「到正文里点」、三种导出里删除和范围重写的结果、
取消连选、重写范围超 3000 字被拦（去掉重写的勾后提醒消失）、手机宽度下队列和选中框的排版。
没在酒馆里点过的：查后文「不用改」（只有单测）。
1.16.0 用假接口走过：扫描三种命中与位置说明、筛选（含漏编号重问）、筛完自动勾选、入队、预告、先试写 3 处、
写短了自动重写、没标记自动重写后写成、限流等待后重试、一处被拦跳过后面照常写、密钥无效立刻停（后面的留在待写）、
连着 3 处没写成停、成批跑中途暂停、换掉 / 留着那句来回切、在正文里看（句子所在的段标上已在队列）、防剧透、
带标记导出（15 处开合标记各 15 个，一笔带过的那几句都换掉了）、进度换算、旧进度里 `s` 条目照补丁那条路重跑、
筛选时一批被拦对半拆开再问、手机宽度。
性能：830 万字、4000 章，扫描 0.17 秒，200 处定位置 1 毫秒。
没在酒馆里点过的：同一处连着 3 次限流停、筛选拆到只剩一处还被拦记成「是」。
已知的小毛病：一笔带过的说法排在场面词**前面**时（「一番激战过后，城门破了」），两者各算一处候选，落在同一句话附近；
都入队的话两处改动重叠，导出时只合先出现的那处。
1.17.0 用假接口走过（《雨夜记》，40 章、两人同段 14 处）：找人物同时出现、排阶段（挑 4 处、填设定和每处推进到哪一步）、
去掉「只看挑中的」再勾一处并写上推进到哪一步、「换位置」到正文里点一段、加进队列、「生成还没写的」只写第 1 处其余挂着、
「写第 2 处」（请求里带第 1 处的记录、同组的不进【已加料记录】）、勾「一口气写完」后第 3 处被拦跳过、第 4、5 处因前一处没写成挂着、
单独重试第 3 处后写完、重写第 1 处后第 2 处以后提醒「是按旧的写的」、取消勾选第 2 处后组面板变成「重新写第 2 处」且只重写这一处、
第 2 处没勾时单独重写第 3 处被挂起、关弹窗刷新后草稿和组都在、模型没按格式排时的提示、防剧透下草稿表不显示原文、带标记导出、手机宽度。
性能：830 万字、9000 章，找两个人同时出现约 10 毫秒（3150 处），排阶段的请求约 9500 字。
没在酒馆里点过的：排阶段时被拦（走 `failureKind` 的说明，没有拆批）。
**四版都没有用真模型跑过**：`checkProse` 的几个门槛是估的；筛选提示词判得准不准、`retryNudge` 那句话管不管用都不知道。

## 改动时要同步

- 使用手册「改编原作（原作加料）」各小节（想怎么改、两种方式、自己找位置、按词扫描、生成与核对、导出、模型）。手册里写了 1.6 万字、1500 / 1200 字、8000 字、600 字、200 字、8 万字、七成、接 1 次 / 4 次，以及自己找位置的 120 字、8 个字、100 条、约 5000 字一屏、默认 1500 字、6000 / 2500 / 1500 字、三成、重写一次最多 3000 字、最多 5 版、查后文「不到一半或超过两倍」，以及成批的 `*` 最多 10 个字、600 字内、章尾 300 字、筛选约一千字 / 一批 10 处约一万字、先试写 3 处（超过 4 处才出现）、限流等一分钟最多两分钟 / 连着 3 次、连着 3 处没写成、标记「〔加料〕」「〔加料完〕」，以及暗线的 1500 字内并成一处、超过 150 处均匀取、默认 5 处等数字和文字，改常量要一起改。
- 方案文档 `doc/continuation/adapt_plan.md` 的「分步实施」里记着哪些做了、哪些没做，做了新的一步要改那里的状态。
- `dialogs.js` 的 `showGuideDialog` 里「改编原作」那一条；`panel.js` 里 `spiceBook` 的 label 和 desc。
- 第一屏转改走向的交接（`onFork` → `forkFromSpice` → `showContinuationDialog({ preset })`）跨三个文件，改任何一边都要在酒馆里点一次「去改走向」。
- `prompt-extras.js` 里 `spice` / `spiceRoute` / `spiceWhole` 三条附加要求的说明（`spiceRoute` 的默认提示词在 `prompt-dialog.js` 的 `defaultText` 里）。注意 `prompt-dialog.js` 的 `defaultText` 目前没有这两条，附加要求页不显示它们的默认提示词。
- `settings.js` 里 `spice` 路由的 hint 和 `maxTokens = 12288`。
