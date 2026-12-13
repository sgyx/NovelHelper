# 总纲按卷切分与合并

> 类别：planning · 更新：2026-12-13 · 状态：已实现（1.12.5 修了假卷和末卷尾段两个坑）

全书总纲是作者的计划，几万字很常见。0.12.1 之前收卷修订总纲是「整份替换」：让模型复述整份总纲，
它会压缩、改写、漏卷（用户收第 7 卷时第 8 卷的计划整段没了，提示词写「不必改的不要改」也拦不住）。
现在的做法是：插件先按「第N卷」标题把总纲切成若干段，模型只能「整段替换某一卷」，没提到的卷由插件逐字保留。
收卷（`closing.js` → `mergeOutline`）、整理进总纲（`plan-dialog.js` → `mergePlanOutline`）、
导入后续卷大纲（`plan-import.js` → `mergePlanOutline`）三条路共用这套切分。

切分规则（`HEAD_RE` + 一串排除条件）认错一行，后果都是静默的：要么切出一个假卷、整段替换时把相邻的真卷吞掉；
要么切不开、退回整份重写。改这个文件前务必读完「不变量与易错点」。

## 关键文件

| 文件 | 职责 |
|------|------|
| `outline-patch.js` | 纯逻辑：`headingNumber` / `splitOutline` / `segmentedOutline` / `parseOutlineRevision` / `mergeOutline` / `mergePlanOutline` / `volumesMentioned` / `lostVolumes` / `patchNumber` |
| `closing.js` | 收卷：`splitOutline` 决定 `patchOutline`，发 `segmentedOutline`，回来走 `mergeOutline`；切不开走整份 + `lostVolumes` |
| `plan-dialog.js` | 整理进总纲：同样按能否切开决定 patch 模式，合并走 `mergePlanOutline` |
| `plan-import.js` | 导入后续卷：导入稿也用 `splitOutline` 切卷，合并走 `mergePlanOutline` |
| `planning.js` | `outlineHasVolume` / `outlineVolumeRough` 用 `splitOutline` 判断下一卷有没有、是不是粗纲 |
| `discussion.js` | `futurePlan`：审稿取总纲时用 `split.head` 当全书设定、`number >= 本卷` 的段当后续计划 |
| `draft.js` | 导入大纲建书时用 `headingNumber` / `splitOutline` 找卷、把附录挪到第一卷之前 |
| `volume-close.js` | `OUTLINE_PATCH_RULE`（收卷 patch 提示词）、`toChineseNumber`、`stripOutlinePrefix` |
| `volume.js` | `parseNumber`：「三」「十二」「两」「12」→ 数字 |

## 流程 / 调用链

```
收卷（closing.js）
  oldOutline = stripOutlinePrefix(总纲条目)
  patchOutline = Boolean(splitOutline(oldOutline))
  请求：全书总纲 = patchOutline ? segmentedOutline(oldOutline) : oldOutline
  回复【总纲修订】段 → mergeOutline(oldOutline, 修订段, 本卷号)
       ├─ parseOutlineRevision：拆出「本卷完成」说明 + 〔第N卷〕新写法
       └─ 本卷加（已完成）+「实际写成」；后续卷整段替换；其余逐字保留
  切不开 → 整份替换 + lostVolumes(旧, 新) 查丢卷

整理进总纲 / 导入（plan-dialog.js、plan-import.js）
  patch = Boolean(splitOutline(oldOutline))
  模型回 outline = {head, volumes:[{volume, content}], remove:[]}（导入时由插件自己构造）
  → mergePlanOutline(oldOutline, patch, written)
  切不开 → 整份（讨论模式查 lostVolumes）/ 接在后面（导入模式）
```

总纲条目正文开头有固定前缀 `OUTLINE_PREFIX`（`'【未来剧情规划】以下为作者确认的大纲，涉及的后续剧情按计划处理。\n'`），
所有切分前都先 `stripOutlinePrefix`，写回时再拼上。

## 数据格式：卷标题行到底认什么

`headingNumber(line)` 返回卷号或 null。判断顺序：

1. `trim` 后为空、超过 60 个字（按码点 `[...text].length`）、以 `。！？…` 结尾 → 不是标题。
2. 匹配 `^[ \t#*>]*第\s*N\s*卷之后` → 不是标题（「第8卷之后：待定」是收尾说明）。
3. 匹配 `RANGE_RE`（「第一卷～第三卷」「## 第1卷-第3卷」，连接符 `～~至到—–-`）→ 不是标题。
4. 匹配 `META_RE`：卷号后面**紧贴**说明词（`的|伏笔|安排|计划|大纲|要点|节奏|设计|说明|备注|补充|总结|回顾|剧情|主线|开头|结尾|收尾|前半|后半|中段`）
   → 不是标题（「第九卷伏笔安排」「第二卷的决战推迟了」，1.12.5 加）。只认紧贴的：卷名紧贴卷号的标题（「第一卷潜龙在渊」）很常见，不能一律要求空格或标点。
5. 匹配 `HEAD_RE = ^[ \t#*>【\[（(「]*第\s*(N)\s*卷` → 卷号 = `parseNumber(N)`。

`N` 是 `[\d零〇一二三四五六七八九十百千两]+`。也就是说：**行首（只允许空白、`#`、`*`、`>`、`【[（(「` 这些前缀）紧跟「第N卷」**。

正例（`tests/outline-patch.test.js`「headingNumber」）：

```
## 第一卷：入门        → 1
**第12卷 风云再起**    → 12
【第三卷】下山          → 3
（第二十一卷）          → 21
> 第 4 卷              → 4
「第五卷」              → 5
第两卷                  → 2
```

反例：

```
第三卷里林远终于明白了真相。   以句号结尾
第8卷之后：待定               收尾说明
第一卷～第三卷：少年篇         范围写法
第九卷伏笔安排 / 第二卷的决战推迟了   卷号后紧贴说明词（META_RE）
回顾第三卷                     行首不是「第」
第三章 夜探                    不是「卷」
- 第二卷：雨                   列表符号 - 不在允许的前缀里（实测）
卷一 风 / 第一部 风            认不出，整份总纲切不开（实测 splitOutline 返回 null）
```

### `splitOutline` 额外的三道限制

`splitOutline(text)` 返回 `{ head, sections: [{ number, lines }] }`，一个卷标题都没有返回 `null`。

- **卷号只往后走**：只有 `number > 当前段号` 才开新段；同号算延续，倒退的并进当前段。
  所以第 8 卷正文里「第三卷：回顾」这种行不会开新段。
- **Markdown 总纲收紧**：只要全文有一行「是卷标题且是 Markdown 标题（`^\s{0,3}#{1,6}\s+\S`）」，
  那么**不是** Markdown 标题的行还得 `TITLE_LIKE_RE`——卷号后紧跟行尾、空白或 `:：、·.,，*】]）)」｜|（(—–-`——才算卷标题。
  这挡住了「第九卷伏笔：玉佩」「第三卷的决战推迟了」这类正文短行。
  纯文本总纲（没有任何 Markdown 卷标题）不加这道限制：那种总纲的卷标题本来就没统一样式，收紧了反而切不开。
- **卷标题有自己的一级**（1.12.5 加，`volumeLevel`）：Markdown 卷标题里用得最多的那一级（并列取浅的）算卷级，
  **比它深**的 Markdown 标题（「## 第八卷」里的「### 第九卷 的铺垫」）一律不算卷标题，写得再像标题也不算。
  按「多数」不按「最浅」：误写了一行「# 第九卷」时，不至于把其余的「## 第N卷」全降成小节。
  代价：卷标题级别不统一、某一卷单独写成更深一级时，那一卷会并进上一卷（作者统一级别即可）。

`head` 是第一个卷标题之前的所有行（全书主线、设定、附录……）；`head + sections` 拼回去逐字等于原文（`\r\n` 统一成 `\n`）。

## 不变量与易错点

### 坑 1：卷内小节标题以「第N卷」开头会切出假卷（1.12.5 修）

1.12.5 之前，Markdown 标题行只要行首是「第N卷」就一定算卷标题：

```
## 第八卷 风
八卷内容
### 第九卷伏笔安排      ← 曾被当成第 9 卷的标题
伏笔内容
## 第九卷 雨            ← 同号，降级成第 9 段的「延续」
九卷内容
```

后果是第 8 卷末尾的伏笔被算进第 9 卷，替换第 9 卷时连真正的「## 第九卷 雨」一起换掉，不报错。
纯文本总纲里「第二卷的决战推迟了」这种不以句号结尾的短行也一样。现在两道规则挡住：`META_RE`（卷号后紧贴说明词）和
`splitOutline` 的「卷标题有自己的一级」。**仍然挡不住的**：和卷标题同级、卷号后带空格或标点的小节（「## 第九卷 伏笔」），
以及纯文本总纲里不在说明词表里的短句（「第二卷决战推迟」）。规划提示词仍要求卷内小节标题不要以「第N卷」开头。
测试：「『第N卷』开头的小节标题和短句不是卷标题」。

### 坑 2：末卷尾段后面跟着「第N卷之后：待定」（1.12.5 修）

尾段识别 `trailingBlockStart` 从末尾往前、按空行分段，每段开头要能被 `isTrailingHead` 认出来才继续往前：
`BLOCK_RE = /^[ \t#*>]*【([^】]{1,20})】/`（【暗线】【结局】）**或** `AFTER_RE`（「第N卷之后：待定」）。
1.12.5 之前只认 `BLOCK_RE`，末卷最后一段是待定行时整组尾段都认不出：

```
## 第二卷 y
z

【暗线】a

第二卷之后：待定
```

只替换末卷（收卷的 `mergeOutline`、整理进总纲 / 导入的 `mergePlanOutline`）时，模型没带上的【暗线】【结局】会静默丢掉。现在：

- **只替换末卷**：`keepTrailingBlocks` 补回模型没带的【】段（记进 `keptBlocks`）；待定行模型自己写了就用它的，没写就原样接在最后（不记进 `keptBlocks`）。
- **收末卷**：「实际写成」插在尾段（含待定行）之前。
- **删掉末卷**（remove 分支）：1.12.3 修的，先 `filter(!AFTER_RE)` 再找尾段，【暗线】救到新末卷后（`rescuedBlocks`）。
- **追加新卷**：先删掉旧的 AFTER 行（`result.added.length` 时），再 `moveTrailingBlocks`。

待定行和【暗线】写在同一段里（没空行隔开）时，那一段以【】开头，本来就认得出。
测试：「末卷尾段后面还跟着『第N卷之后：待定』」。

### 其他不变量

- **已写的卷永远不动**：`mergeOutline` 里 `number <= closing` 的修订进 `ignored`；`mergePlanOutline` 里 `number <= written` 的改写、删除、新增都进 `ignored`。
  测试「已写完的卷永远不变（除本卷加标记外）」「写到第 N 卷时，给第 N 卷之前的新卷号也不收」守着。
- **收卷不许补卷**：`mergeOutline` 只替换总纲里已有的、`> closing` 的卷；总纲里没有的卷号进 `ignored`。规划（`mergePlanOutline`）才能新增。
- **「实际写成」放在本卷正文末尾、尾段之前**：贴在【结局】后面的话，以后追加新卷挪尾段时这行会跟着挪走（测试「收最后一卷时『实际写成』不该混进【结局】尾段」）。
  note 以「与计划一致」「与原计划一致」开头时不加这行；标题里已有「已完成」不重复加。
- **新写法里重复的卷标题去掉**：`mergeOutline` 总用原标题行；`mergePlanOutline` 新写法第一行是同号卷标题时**用新标题**（卷名可能改了），否则沿用旧标题。
- **新卷标题照抄样式**：`newHeading` 复制最后一卷标题的 `#*>` 前缀（去掉括号类）、中文或阿拉伯数字；前缀以 `**`/`__` 结尾且原标题也以它结尾时补上闭合（1.0.0 修过不闭合）。
  `toChineseNumber` 只支持 1～99，超过返回阿拉伯数字。
- **短了四成提醒**：替换后 `visibleLength(新) < visibleLength(旧正文) * 0.6` 记进 `shrunk`，调用方标黄。比较不含标题行和附录。
- **`lostVolumes` 只在整份替换时用**：按全文出现的「第N卷」（标题或正文都算，中文/阿拉伯等价）比集合，新总纲里一次都没出现的卷才算丢。

## 核心设计（为什么这样做）

### 收卷修订：`parseOutlineRevision` 认的分隔行

模型输出的【总纲修订】段格式（`OUTLINE_PATCH_RULE`）：

```
本卷完成：赵乾没死，提前结识苏晴。
〔第4卷〕
……第 4 卷修订后的完整内容……
〔第5卷〕
……
```

用〔〕不用【】：【】是收卷回复三大段的标记。但模型常写走样，`PATCH_RE` 都认（必须独占一行）：

```
〔第三卷 转〕        〔〕里带卷名，30 字以内
〔第十二卷：风起〕：  后面跟冒号
**〔第4卷〕**        前面有 # * >，后面有 * : ：
【第4卷】            独占一行的【第N卷】（不会和【卷回顾】混：那几个按名字找）
```

反例：句子里提到〔第4卷〕、【第4卷】不算分隔行（测试「分隔行必须独占一行」）。

**忘写分隔行**：第一个分隔行之前、`titleLike` 的卷标题行（「## 第四卷 风起」）也当分段起点（`loose: true`），
否则新写法会被当「本卷完成」说明贴进已完成的卷，以后再也改不动。第一个分隔行之后的卷标题不算起点（模型常在新写法开头再写一遍标题）。
`mergeOutline` 再处理：以**本卷**标题开头的 loose 段是本卷说明，并回 note；其余 loose 段按新写法收，并加 warning 提醒核对。
note 超过 `NOTE_MAX_LINES = 8` 个非空行也提醒（多半混进了没认出的新写法）。

### 附录（`splitAppendix`）

卷标题是 Markdown 标题时，段内第一个「级别 ≤ 卷标题、又不是卷标题」的 Markdown 标题起算附录
（卷是「## 第二卷」，附录是「## 配角支线」「# 附录」；「### 尾声」是这一卷自己的）。替换这一卷只换附录之前的部分，
附录原样接回（`withAppendix`）；模型照抄了附录标题则从照抄处截掉（`dropAppendixEcho`）。纯文本卷标题不拆附录：
「一、」「1.」在卷正文里常是列表。删卷时附录接到前一段后面；第一卷就被删的附录放回 head。

### 尾段（【暗线】【结局】）跟着末卷挪

切分时末尾的全书性段落落在最后一卷里。三种处理：

- `keepTrailingBlocks`：替换末卷时，旧尾段里模型没带上的（按【】里的名字判断）原样补回，记进 `keptBlocks`；
- `moveTrailingBlocks`：追加新卷后，把旧末卷的尾段挪到新末卷后面。留在原地的话它一直算旧末卷，那卷写完就再也改不动；
- remove 分支：删掉末卷时尾段救出来接到新末卷，记进 `rescuedBlocks`。

只挪「空行隔开、以【】开头」的段落；卷内正文紧挨着写的【暗线】不动，那是这一卷自己的（测试「卷内紧挨着正文写的【暗线】不挪」）。
`trailingBlockStart` 永远不把标题所在的第一段算尾段。

### 「第N卷之后：待定」

`AFTER_RE = ^[ \t#*>]*第\s*N\s*卷之后`。`headingNumber` 不把它当标题，所以它留在上一卷段里；空行隔开时算尾段的一段（见坑 2）。
`mergePlanOutline` 有新增卷时，除了**卷号最大的新卷**之外的所有段都删掉 AFTER 行（新末卷自己写的那行保留）。

### `segmentedOutline`

每段前加「〔第N卷〕」再发给模型：让模型看见插件的切分边界，比如末卷后面挂着的【暗线】【结局】在插件看来属于末卷，
改末卷时要一起带上。切不开时原样返回。

## 返回值

- `mergeOutline` → `{ text, note, changed, shrunk, ignored, keptBlocks, foundClosing, warnings }`，切不开返回 `null`。
- `mergePlanOutline` → `{ text, changed, added, removed, ignored, shrunk, keptBlocks, rescuedBlocks, headChanged }`，切不开返回 `null`。
  `patch.volumes[].volume` 可以是数字、数字字符串或「第N卷」（`volumeNumberOf`）；空 content 跳过；同时在 remove 和 volumes 里的以新写法为准；
  `patch.head` 非空且与原 head 不同才替换（`headChanged`）。段与段之间统一空一行。

## 相关单测

`tests/outline-patch.test.js`：
- `headingNumber`、`splitOutline`（切分不丢字、卷号只往后走、Windows 换行、AFTER 行留在上一卷）；
- `segmentedOutline`、`parseOutlineRevision`（分隔行变体、loose 卷标题、说明过长提醒）；
- `mergeOutline（收卷）`、`mergeOutline：分隔行走样`；
- `volumesMentioned / lostVolumes`；
- `mergePlanOutline（规划后续卷）`（新标题样式、加粗闭合、尾段挪动/补回/删末卷救回、shrunk）；
- 「卷标题识别收紧」（范围写法、Markdown 总纲里的正文短行、纯文本不收紧）；
- 「『第N卷』开头的小节标题和短句不是卷标题」（说明词、比卷标题深一级的小节、卷名紧贴卷号照认）；
- 「末卷尾段后面还跟着『第N卷之后：待定』」（只替换末卷补回尾段和待定行、实际写成的位置、追加新卷）。

`tests/parser-edges.test.js`「总纲按卷合并：卷后面的 Markdown 附录原样保留」守附录。
`tests/draft.test.js` 守导入大纲时附录挪到第一卷之前、分卷提示词写出来的总纲能切开。

**没有单测守着的**：坑 1（Markdown 小节标题以「第N卷」开头）、坑 2（替换末卷时 AFTER 行挡住尾段识别）。

## 改动时要同步

- `docs/使用手册.md`「总纲按卷合并」「收卷」「导入写好的后续卷大纲」三节（卷标题写法、尾段、附录、短了四成）。
- `dialogs.js` 的 `showGuideDialog`：「一卷写完」一条里提到导入后续卷、删掉后面的卷。
- 规划提示词 `plan-prompts.js` 的 `VOLUME_FIELDS` / `DIGEST_FORMAT` 要求「## 第N卷：卷名」——改切分规则时确认提示词要求的写法仍能被认出。
- 改 `HEAD_RE` / `TITLE_LIKE_RE` 会影响 `discussion.js` 的审稿取总纲、`draft.js` 的建书拼总纲、`planning.js` 的粗纲判断，不只是合并。
