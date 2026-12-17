# 开卷排纲与本卷大纲

> 类别：volume · 更新：2026-12-17 · 状态：已实现

一卷 = 一个酒馆对话。开卷时插件往输入框插一条「开卷排纲」指令，模型在聊天里按固定格式排出本卷目标、写法、安排和逐章的章节卡；
作者点「本卷大纲」保存后，插件把章节卡解析成结构化数据存进**这个卷对话自己的 `chat_metadata`**，之后每次请求都自动注入
「当前章节卡 + 后两章预告」。

为什么不靠聊天记录里那条排纲消息：定稿后旧消息会被隐藏，大纲消息早晚滚出上下文；也不想占世界书（大纲只属于这一卷）。
存在对话元数据里，大纲天然跟着卷走，换对话就换卷，注入不依赖消息还在不在。

## 关键文件

| 文件 | 职责 |
|------|------|
| `volume.js` | 本卷数据的读写（`readVolume` / `writeVolume` / `emptyVolume`）、排纲回复解析（`parseOutline`）、章节卡格式化（`formatCard` / `outlineText`）、注入（`injectionText` / `applyInjection`）、交给世界书扫描的章节卡（`scanText`）、重排（`replanPrompt` / `mergeCards`） |
| `index.js` | 「开卷排纲」模板 `templates['开卷排纲']`、`outlineBase`、`outlineTemplate`（拼本书设置和故事线）、`replanTemplate`、`computeNext`（「下一步」按钮） |
| `dialogs.js` | `showOutlineDialog`（「本卷大纲」弹窗）、`findOutlineReply` / `findReplanReply`、`mergedOutline` |
| `book-rules.js` | `withPlanRules`（【本书定位】【本书排纲要求】插进排纲指令）、`writeRulesBlock`（写正文注入的【本书正文要求】） |
| `threads.js` | `withPlanThreads` / `planThreadsBlock`（排纲的【故事线】）、`writeThreadsBlock`（写正文注入的【本章涉及的故事线】） |
| `prompt-extras.js` | 设置里「开卷排纲」附加要求（id `outline`），经 `withChatExtra` 插进指令 |

## 流程 / 调用链

```
「下一步」= 开卷排纲（cards 为空且最近回复里解析不出卡时）
  └ outlineTemplate(volume)
      outlineBase(volume)                 ← templates['开卷排纲']；重写卷插【重写说明】；续写卷（含改写原作保留了前面一段的第一卷）插【章号】从第 N+1 章起编
      → withPlanRules(…, planRules())     ← 现读主书的〔本书设置〕（baseBookName，重写副本按主书）
      → withPlanThreads(…, planThreads()) ← 现读对话绑定书（重写时是工作副本）的故事线
      → withChatExtra(…, 'outline' 附加要求)
  └ insertMain(text, { form: '开卷排纲' }) → 分栏填写弹窗填【卷号】【本卷章数】【本卷主线或调整】【上卷结尾或补充资料】
      → 按原格式拼回插进输入框 → 作者发送（排纲在聊天里生成，用酒馆连接）。弹窗见 panel_ui.md「分栏填写」

「下一步」= 保存本卷大纲（findOutlineReply 找到能解析出卡的回复）
  └ showOutlineDialog
      parseOutline(回复) → outlineText(...) 填进文本框 → 作者改 → 再 parseOutline 预览
      保存：before = readVolume；merged = {...before, ...当前}；cards = mergeCards(before.cards, 新卡, progressThrough(merged))
            writeVolume → applyInjection
```

回退时选了「从第 N 章起重排」：`volume.replanFrom = N`，「下一步」先给「重排第N章起的大纲」（`replanTemplate` = `replanPrompt` + 本书设置 + 故事线），
找到第一张卡正好是第 N 章的回复（`findReplanReply`）后变成「保存重排的大纲」，存进去且卡里有第 N 章时清掉 `replanFrom`。

## 核心设计（为什么这样做）

- **先写【本卷安排】再排卡**：直接逐章排时，模型会用最少章数把主线节点走完，支线和配角戏没地方放。先定「共N章，主线节点M个」和每条支线落在哪几章，
  主线节点之间剩下的章只能拿支线填（`index.js` 模板上方注释）。
- **【本卷主线或调整】优先于总纲**要写明：只说「总纲没有本卷时听调整」，两边冲突时模型会各取一半。
- **本书设置、故事线插在第一个「空行 + 【」之前**（`withPlanRules` / `withPlanThreads` 都找 `text.indexOf('\n\n【')`）：
  那里之后是作者要填的栏目，插在前面作者插进输入框后看得到、也能临时改。每次现读世界书，不用缓存（作者刚改完就排纲会带上旧的）。
- **1.20.0 的【原作后文参考】标记 1.21.0 起不加了**：改走向删掉后，`withPlanForkRef` / `hasForkRef` 一起删掉，旧书里那条「原作后文参考」不会再被调出（见 `doc/book/worldbook_entries.md`）。
- **本书排纲要求只在排纲时带**，正文要求每章注入；排纲要求里「某几章才需要」的情节应该落在章节卡上，而不是每章提醒（见 `book-rules.js` 顶部注释）。
- **故事线**：排纲带全书走向（排纲本来就调出总纲，不算多泄露）；写正文只带卡上「线索」提到的那几条的**进度**，不带走向（给了模型会提前写）。
- **【暂留】放在第一张卡之前**：本卷不处理的前卷事项单独一栏，免得被拼进第 1 章。解析时认这一栏只是为了把它吃掉，内容**不存**。
- **续写卷章号接着原作**：`outlineBase` 在 `archivedThrough > 0` 且还没卡时插「【章号】已写到第N章，本卷从第N+1章开始编号」，否则模型从第 1 章排，
  「写本章」取不到卡。进度显示也按卡数算（`describeVolume` 里 `done/total`），不拿章号当分母。
- **合并而不是覆盖**：保存大纲时 `{...before, ...当前}`，摘要、`stateHistory`、`journal` 这些也存在本卷数据里，改大纲不能抹掉。
- **「已定稿至」只在作者改了这一栏时写回**：弹窗开着时定稿或自动写作可能让进度往前走了，拿打开时的旧值写回会把进度退回去。改了它时
  `writtenThrough` 跟着改成同一个值。

## 数据格式

### 排纲回复（`parseOutline` 认的写法）

```
【本卷目标】一两句话                 ← 只取这一行
【本卷写法】视角…                    ← 可多行，读到下一栏或第一张卡
【本卷安排】共20章，主线节点4个      ← 可多行、可跨空行
- 主线：……（第3、9章）
【暂留】无                           ← 认但不存
第1章｜章名
承接｜…
必达｜…                              ← 没有「必达」的卡整张丢掉
重场｜…（逐个重场标约多少字）
字数｜约6000
收章｜…
线索｜感情线：第一次斗嘴             ← 可空；写「无/没有/暂无」当空
```

解析要点（都有单测）：

- 每行先 `cleanLine`：去 `**`、行首 `#`、`-*•>`、`1.`/`1、`。
- 卡头正则：`^第\s*(数字)\s*章\s*(?:[｜|:：\s]\s*(.*))?$`，数字可阿拉伯或中文（`NUMBER = [\d零〇一二三四五六七八九十百千两]+`，`parseNumber` 换算）。
- 前置栏 `HEAD_RE`：带【】照认；不带括号的必须紧跟空白或分隔符（「本卷安排得很紧」不算）。只在第一张卡之前生效。
- 【本卷安排】里常有「第5章：主线节点……」这种长得像卡头的行：`isCardHead` 往后看最多 3 行里第一个非空行，是 `承接/必达/…` 字段才算卡头。
- 字段名用「包含」匹配（`必达事件｜` 也认），按 `FIELDS` 顺序：`承接、必达、重场、字数、收章、线索`。**重场必须排在字数前**：旧模板栏名「重场与目标字数」要先匹配到重场。
- `重场一：…`、`重场2：…`、`重场①` 这种带序号的同名字段接在上一条后面，不整栏覆盖。
- 没有字段名的行续写到上一个字段；**空行结束续写**（否则「以上安排供参考」会拼进最后一章的收章）。
- 字数：`parseWords(字数栏) ?? cardWords({ scene })`，见 `doc/volume/writing_chapter.md`；认不出是 `null`（不限篇幅）。
- 同一章号出现多次只留第一张；最后按章号升序。

### 存储：`chat_metadata[VOLUME_KEY]`

`VOLUME_KEY = 'novel_writing_workflow'`。`readVolume` 逐字段校验类型，不合法就退回 `emptyVolume()` 的默认值（老版本数据缺字段时也补默认）。本卷相关字段：

| 字段 | 含义 |
|------|------|
| `volume` | 卷号（轻量模式里是第几段，`light: true`） |
| `goal` / `style` / `arrange` | 本卷目标（一行）/ 本卷写法（每章注入）/ 本卷安排（只存着给作者看和重排参考，**不注入**） |
| `cards` | `[{ number, title, carry, must, scene, words, end, thread }]`，`words` 是数字或 `null` |
| `archivedThrough` | 已定稿至第几章（轻量模式是写完到第几章） |
| `writtenThrough` | 攒章定稿时写完但没定稿到第几章 |
| `startedThrough` | 开卷时的进度（续写卷是原作最后一章，不是 0） |
| `previousEnding` | 上一卷结尾原文（开新卷时 `endingOf(..., 1200)` 截的） |
| `summaries` | 章号 → 本章摘要（定稿写入，收卷写卷回顾用） |
| `stateHistory` | 定稿覆盖前的旧剧情状态，最多 `STATE_HISTORY = 5` 份 |
| `journal` | 每次定稿的撤销记录（`history.js` 的 `journalRecord`） |
| `replanFrom` | 回退后要从第几章起重排，保存后清空 |
| `closed` / `rolledBack` / `rewrite` / `epoch` | 收卷、回退、重写相关，见各自分类 |

`progressThrough(volume) = max(archivedThrough, writtenThrough)`；`nextCard` = 第一张章号大于它的卡；`unfinalized` = `{ from: archivedThrough+1, to: writtenThrough }` 或 `null`。

### 注入：`applyInjection` → `injectionText`

`setExtensionPrompt(INJECT_KEY, text, 1, 1, false, 0)`：`INJECT_KEY = 'novel-writing-workflow-outline'`，位置 IN_CHAT（=1）、深度 1（倒数第 1 条消息之前，离生成点最近）、
角色 SYSTEM（=0）。这两个枚举 `getContext()` 不暴露，只能写数值。文本为空 = 撤掉注入。每次面板刷新（换对话）都重设，上一卷的卡不会跟到别的对话。

`injectionText(volume, extra)` 的内容按顺序：

1. 【上一卷结尾原文节选】：只在 `progressThrough(volume) <= startedThrough`（本卷还没写过任何章）时带。
2. `【本卷大纲·写作进度】第N卷　本卷目标：…`
3. `本卷写法：…`（有就每章都带：视角、详略只带一次的话写到中间就忘了）
4. 进度句：`已定稿至第N章。` 或 `本卷尚未定稿任何章节。`；有 `unfinalized` 时加「第a～b章已写完、还没定稿（剧情状态停在定稿那一章…）」；轻量模式写「已写到第N章」。
5. `当前章节卡：` + `formatCard(volume, writerCard(...))`（`章号｜第2卷第7章 章名`、承接、必达、重场、字数、收章、线索）。字数和重场里的各段字数按字数校准打过折扣（`injectionText` 的第三个参数，`applyInjection` 传 `activeFactor(volume, lengthCalibrationOn(context))`，总开关关着就是 1；`length-calibration.js`，见 `doc/volume/writing_chapter.md`「字数自动校准」）；审稿用的 `formatCard(volume, card)` 不打折扣
6. 有目标字数时 `lengthRule(toldWords(...))` 的【篇幅】，也是打过折扣的数
7. `后续预告（仅供铺垫，不要提前写出）：` 后两章，**只给必达和收章**，防止模型抢写
8. 【重写目标·本卷结局】（保留结局的重写卷，只在排纲和最后两章带）
9. `extra`：`writeThreadsBlock`（本章涉及的故事线）、`writeRulesBlock`（本书正文要求）、开关打开时的 `tailRule`（见 `doc/volume/state_in_reply.md`），定稿资料规则放最后

没卡时只注入 1 和 8；卡全部定稿时只有一句「本卷大纲中的章节已全部定稿。」，**extra 不带**。

本书正文要求和故事线存在世界书里、读要异步，而注入要在切对话那一刻同步设好，所以由面板刷新读到后存进模块变量（`setWriteRules` / `setThreads`），换书先清空。

### 世界书扫描：`scanText`（1.22.2）

`applyInjection` 同时设第二个键 `setExtensionPrompt(SCAN_INJECT_KEY, scanText(volume), -1, 0, true, 0)`：位置 NONE（-1）不发给模型，`scan = true` 让酒馆扫世界书时带上它。
机制和酒馆源码依据见 `doc/architecture/st_integration.md`「只给世界书扫描的那一份」。

`scanText(volume)` = 当前章节卡（`nextCard`）的章名 + `cardFields`（承接、必达、重场、字数、收章、线索），没有卡或卡写完了返回空串。和注入的卡不同的地方：

- 不带章号行：`chapterLabel` 的「第N卷」是卷回顾条目的关键词，重写本卷时工作副本里留着本卷旧版的回顾，带上就每章调出旧版剧情。
- 去掉 `OUTLINE_KEY`：参与扫描的注入不受条目 `scanDepth` 限制，卡里写了「【全书总纲】」会把整份总纲发给写作模型。
- 不带本卷目标、本卷写法、后两章预告、故事线、本书正文要求：这些每章都一样或属于后面的章，参与扫描会把无关条目变成常驻。
- 字数用卡上的原数，不打校准折扣（只用来对关键词，数字无所谓）。

两个键必须同进同退：`index.js` 的 `refreshStatus` 在没有写作对话时两个一起清空。

### 重排

`replanPrompt(volume, from)`：带 `OUTLINE_KEY`（让总纲条目被调出），列本卷 `startedThrough < 章号 < from` 的已定稿摘要（没摘要用必达），附原本卷目标、原本卷安排，
格式同开卷排纲、章号从第 from 章起编。`mergeCards(old, new, through)`：保留章号 `< 新卡最小章号` **且** `<= through` 的旧卡。

## 不变量与易错点

- `mergeCards` 的 `through` 必须传 `progressThrough`（含写完没定稿的章），只按 `archivedThrough` 会把攒章定稿中第 6～8 章的卡丢掉，收卷时这几章摘要静默缺失。守护：`tests/volume.test.js`「写完没定稿的章…也保留」。
- `FIELDS` 顺序（重场在字数前）、`isCardHead` 的前看、空行结束续写，改了都会静默把字段串到别的卡上。守护：`tests/volume.test.js` 的 `parseOutline` 与「本卷写法与本卷安排」组。
- `outlineText` 和 `parseOutline` 必须能往返（弹窗是「格式化 → 作者改 → 再解析」）。改格式要两边一起改。守护：「outlineText 写回排纲格式，parseOutline 能原样读回」「往返不丢写法和安排」。
- 本卷安排不注入正文。守护：「本卷写法每章都注入，本卷安排不注入」。
- 本卷注入（`INJECT_KEY`）的 `scan` 必须是 `false`，要参与世界书扫描的内容只放进 `scanText`；`scanText` 不能带出 `OUTLINE_KEY` 和「第N卷」。守护：`scanText` 组和「applyInjection：本卷注入和扫描用的那一份同进同退」。
- 上一卷结尾按 `startedThrough` 比，不是按 0。守护：「上一卷结尾只在本卷还没定稿时注入（续写卷按开卷进度算）」。
- 排纲模板里的字段名（承接、必达、重场、字数、收章、线索）、栏名（【本卷目标】【本卷写法】【本卷安排】【暂留】）、填写栏（【卷号】【本卷章数】【本卷主线或调整】）被解析器、`outlineBase` 的字符串替换（`'\n【本卷主线或调整】\n'`、`'【卷号】'`）共同依赖，改名要全局 grep。
- 排纲回复的开头也可能是「第N章」：`latestChapterReply`、`chapterTexts` 都先用 `parseOutline(text).cards.length` 排除排纲回复；`leadingChapter` 排除「第N章｜」开头的卡头行。

## 相关单测

- `tests/volume.test.js`：`parseNumber`、`chapterNumberIn` / `volumeNumberIn`、`parseOutline`（Markdown、加长字段名、旧模板、空行、无必达、重复章号、中文章号、逐条重场）、`readVolume` 容错、`formatCard` / `outlineText`、`injectionText`、`scanText`、`applyInjection`（两个注入键的位置和 scan）、`mergeCards`、`replanPrompt`、本卷写法与安排。
- `tests/finalize-batch.test.js`：`progressThrough` / `nextCard` / `unfinalized` 与注入里的「写完没定稿」说明。
- `tests/book-rules.test.js`：`withPlanRules` 插入位置、`writeRulesBlock`。
- `tests/threads.test.js`：故事线的排纲块与写正文块。

## 改动时要同步

- `docs/使用手册.md`「开卷排纲」「本书设置」「故事线」「本卷大纲」各节。
- `dialogs.js` 的 `showGuideDialog`「剧情模式怎么写」第 3 步（开卷排纲 → 本卷大纲）。
- 改排纲格式：`index.js` 模板、`replanPrompt`、`outlineText`、`parseOutline` 一起改；轻量模式的「排一批」（`light.js`）也产出同样的章节卡，要确认它还能被解析。
- 加本卷数据字段：`emptyVolume` + `readVolume` 两处都要加；回退 / 重写会整份复制本卷数据，确认新字段的语义。
