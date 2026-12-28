# 世界书体检与用现成世界书开书

> 类别：light · 更新：2026-12-28 · 状态：已实现（1.7.0 开书体检，1.8.0 剧情模式与近况，1.9.0 体检已绑定的书与对比原书新版本，1.9.1 审查修正）

拿别人写好的世界书（多半是给角色扮演用的）来写小说。这类书一般是「扎实的设定 + 一套扮演引擎」：
人物、地点、势力、规则写得很细，同时夹着变量更新、状态栏、输出格式、审查流程、插画提示这些只对扮演有用的条目，
还有以 `{{user}}`（玩家）为中心的写法。直接绑上写小说会出三类问题：

1. 引擎条目把正文带成扮演格式；
2. 常驻条目太多太长，每章请求都带；
3. 关键词按聊天短消息设计，小说一章几千字，单字、常见词关键词几乎章章命中，挤爆世界书预算（超了酒馆按顺序挤掉条目，不提示）。

所以分三步：逐条分类给建议（作者可改）→ 检查关键词 → 按建议复制成新书（**原书一个字都不动**）。
分类全靠本地规则、不花钱；规则宁可保守：**拿不准的一律当「设定」保留**，引擎类要有明确信号才判；判错了也不丢东西，引擎类默认是「停用」，留在书里随时能打开。

同一套检查有两个入口：开书时（面板「开新书」→「用现成世界书开书」，产出副本）和已经在写的书（「本书设置」→「可选的工具」→「世界书体检」，就地改，先存快照）。

## 关键文件

| 文件 | 职责 |
|------|------|
| `wb-check.js` | 纯逻辑：`classifyEntry` / `defaultPlan` / `keywordIssues` / `estimateLoad` / `worldBudget` / `summarize` / `buildCopy` / `applyInPlace` / `protectKeyEntries` / `compareSource` / `applySourceUpdate` / `inferProtagonist` / `splitRecent` / `withRecent` / `importedUids` / `readFromBook` / `fromBookForSave` / `discussionContext` / 秘密拆分几个函数 |
| `wb-check-dialog.js` | `showWorldbookCheckDialog`（开书体检和就地体检共用）、`showSourceUpdateDialog`（对比原书新版本） |
| `index.js` | `openFromWorldbook`（开书：轻量 / 剧情两条路）、`openCheckBook` + `writeChecked`（就地体检、合并新版本，先存快照）、`applyFromBookInjection`（剧情模式讨论时注入原书设定） |
| `lore.js` | 定稿时原书条目只改近况：`buildLoreRequest` 只给「原书设定 + 近况」，`recentChange` 解析；`RECENT_LIMIT = 200` |
| `closing.js` | 收卷退役名单里给原书条目打「原书条目」徽标 |
| `newbook.js` | 剧情模式建书：`buildCopy`、`WB_DIGEST_NOTE`、`WB_BUILD_NOTE`、秘密拆分 |
| `light-dialogs.js` | 轻量路：`showLightBookDialog({ base, prefill })` 在副本上建书 |

## 流程 / 调用链

### 开书体检（`openFromWorldbook`）

```
新对话（assertFreshChat）或剧情模式讨论对话里重新体检（previous = readFromBook(volume.fromBook)）
showWorldbookCheckDialog({ previous })
  选原书（bookNames，去掉〔快照〕）→ loadWorldInfo → entries 按 order、uid 排序
  plan = defaultPlan(entries)；有 previous 且同一本书 → restorePrevious（编号和条目名都对上才沿用）
  renderBody：汇总 + 各类折叠列表（展开时才建下拉框）+「要留意的」+ 关键词 + 每章负担 + 写作要求
  ├─「下一步：轻量开书」→ { mode: 'light', data: buildCopy(原书, plan, {protagonist, removedKeys, sourceName}), prefill }
  │     → showLightBookDialog({ base: data, prefill })：书名不预填（不能和原书同名），人设预填主角一行
  └─「下一步：剧情模式」/「保存体检结果」→ { mode: 'plot', state: fromBookForSave(...) }
        → writeVolume({ fromBook: state })，这个对话成为开书讨论
           之后每次请求注入 discussionContext(原书, state, 最近 6 条消息 + 输入框)
           「新建小说世界书」时 newbook.js 才按 state 调 buildCopy
```

### 就地体检（`openCheckBook`）

```
绑了作品书的对话；自动写作中、重写副本对话里拦下（改了副本合并回主书时会被整本覆盖）
showWorldbookCheckDialog({ target: { name, data } })
  entries 去掉 isPluginEntry；书里没有 {{user}} 就不显示主角那一行
  ├─「应用到这本书」→ writeChecked(target, '体检前', book => {
  │       applyInPlace(book, plan, { protagonist, removedKeys })
  │       写作要求并进本书设置 rules.write（不重复追加）；rules.pace 为空时才填
  │       protect 勾着（默认）→ protectKeyEntries(book) })
  └─「对比原书新版本」（书里有〔来源〕才有）→ showSourceUpdateDialog
        → writeChecked(target, '合并原书新版本前', book => applySourceUpdate(...))
writeChecked：快照名 `${label}${MMDD-HHmm}`，同名加 -2、-3…；saveSnapshot(kind: 'check') → change(book) → saveBookData
```

## 核心设计（为什么这样做）

### 分类规则（`classifyEntry`）

按顺序，先命中先返回：

1. `entry.disable` → `off`（原书就停用的，照原样复制，仍停用）。
2. 正文匹配 `DIVIDER_BODY` → `divider`：空的、只有非字母数字符号的、或只有一个 ≤30 字的括号标签（`[核心规则]`、`</core>`、`【分区】`）。
   **只看正文不看标题**：「末日开始」「Friend」这种短标题的正经条目不能被当分隔删掉（1.9.1 修）。
3. 标题+正文命中任一 `STRONG_ENGINE` → `engine`：`<% %>` 脚本；`{{getvar/setvar/…}}` 或 `getvar(` 这类读写变量；`stat_data|JSONPatch|UpdateVariable|StatusPlaceholder|initvar`；
   `[mvu_update]`（**只认它**，`[mvu_plot]` 标的是正常剧情条目）；思维链 / 不得输出推理；「你/AI/模型/助手 扮演」「扮演{{char}}」。
4.（迁入本书设置时，`STYLE_MIGRATE_INSTRUCTIONS` 让模型分两部分整理：每章都要守的规则进 `write`（正文要求），口吻类进 `voice`（文风，1.27.0）；
   体检弹窗两个框，落本书设置用 `book-rules.js` 的 `mergeMigrated`；轻量开书只有一栏「文风要求」，两段合在一起。体检结果存 `fromBook.voice`，旧结果没有按空的）
   写作要求：**标题**命中 `STYLE_SIGNAL`（文风、基调、叙事风格、人称、对话格式……），或正文命中且没有弱引擎信号、标题不像引擎、并且是「常驻 + position 4（插在聊天深处）」→ `style`。
5. 弱引擎信号（状态栏、输出格式、好感度/数值、插画/CG/立绘、审查流程/自检、围绕 `{{user}}` 的行动）≥ 2 个，或 1 个再加「常驻 + position 4」或标题像引擎（`ENGINE_TITLE`），或标题像引擎且常驻 + position 4 → `engine`。
6. 其余 → `setting`。

`ENGINE_TITLE` 故意不放「审查」「指令」「系统」：系统流小说、「宗门审查制度」这类标题是正经设定（测试守着）。
`flags`（不改分类，只提醒）：`user`、`char`、`macro`（别的 `{{…}}`）、`secret`（`SECRET_SIGNAL`：隐情、秘密、真实身份、真相、其实是……）、`longConstant`（启用的常驻条目超过 `LONG_CONSTANT = 1500` 字）。

各类默认处理（`CATEGORIES[cat].action`）和可选项（`actionsFor`）：

| 分类 | 默认 | 可选 |
|------|------|------|
| setting 设定 | keep 保留 | keep / disable / drop；常驻且带关键词的多一个 trigger「改成按关键词触发」 |
| engine 玩法引擎 | disable 停用 | disable / keep / drop |
| style 写作要求 | migrate 迁入本书设置 | migrate / keep / disable / drop |
| divider 分隔和空条目 | drop 不复制 | drop / keep |
| off 原书就停用的 | keep | keep / drop |

就地体检时 `drop` 显示为「删掉」。选了 migrate 但「写作要求」框是空的，三个出口按钮都会被 `migrateBlocked` 拦下（条目会被停用、本书设置里却什么都没有）。

### 关键词检查（`keywordIssues`）

只看处理后**按关键词触发**的条目（`trigger`，或 `keep` 且非停用非常驻）；跳过正则写法的关键词（`/…/flags`）。

- 单字关键词 → `single`；
- 常见词：在 ≥ `COMMON_MIN = 6` 条、且占全书条目 ≥ `COMMON_SHARE = 0.12` 的正文里出现 → `common`。用书自己的内容判断，不用固定词表（修仙书的「宗门」、都市书的「公司」都能认出）。
- 条目自己的名字不算：关键词等于去装饰后的条目名，或关键词 ≥ 3 字且被条目名包含。

弹窗里默认全勾（删掉）；作者取消过的记在 `Set.kept` 里，刷新不再自动勾回去。`activeRemovals` 只返回「勾着且仍在问题名单里」的（条目后来改成停用就不算）。
删光时退回用条目名（`transformEntry`）。删关键词按**原书写法**比较（勾选时看到的就是原写法），删完再换 `{{user}}`，所以含 `{{user}}` 的关键词也能删。
`share` Map 缓存「关键词 → 出现在几条正文里」，换书才重建，改下拉框不重扫全书。

### 每章字数估算（`estimateLoad`）

中文大约一字一 token，只是估算：

- `before`：处理前启用的常驻条目总字数；`constant`：处理后仍常驻的总字数（drop / disable / migrate / 原书停用的不算，trigger 的不再算常驻）；
- `typical`：按关键词触发条目的字数**中位数** × `min(TYPICAL_HITS = 5, 触发条目数)`，即「一章提到 5 个人物地点时大约再多带多少」；
- `sample`：贴一段正文时，按（删掉勾选关键词后的）关键词实际命中哪些、共多少字，按大小排序。

`worldBudget(settings, maxContext)` = `world_info_budget% × maxContext`，有 `world_info_budget_cap` 取较小值；取不到返回 `null`。`constant + typical > budget` 时标黄提醒。

### 复制成新书（`buildCopy`）

- drop 的不复制；disable / migrate 停用；trigger 取消常驻；
- `{{user}}` 换成主角名（正文、关键词、次要关键词、标题都换），`{{char}}` 不动、交给作者看；
- 保留下来的启用常驻条目若 `position === 4`（扮演卡常插在聊天深处）挪到 `position = 1`（角色设定之后），和插件条目放一起；**就地体检不挪**（那是作者自己定的位置）；
- 和插件条目同名的（「人设」「核心设定」「本书设置」等，见 `PLUGIN_TITLES` / `isRulesTitle`）改名「X（原书）」，免得被当成插件条目；
- 每条复制的条目打 `novelWorkflowImported = true`（`IMPORTED_FIELD`）；
- 末尾加一条停用的〔来源〕条目，编号接在最大编号后；条目编号沿用原书。

### 原书条目只改「近况」

定稿时原书条目有了长期变化（突破、结盟、身份变了），**不重写原书作者的设定**——每章重写一遍，几十章下来细节会被慢慢压缩掉——只在条目末尾维护一段【近况】：

- `buildLoreRequest` 对原书条目只给 `{ 原书条目: true, 原书设定: base, 近况 }`；提示词第 7 条要求原书设定一个字不改，content 只写新近况（≤ `RECENT_LIMIT = 200` 字）。
- `recentChange`：带【近况】标记的取标记之后；抄回了原书设定的去掉抄的部分（整段包含，或公共前缀 ≥ min(40, 设定长度一半)）；剩下仍 > 300 字（1.5 倍上限）视为整条重写，**不采用**；
  和旧近况相同不改。定稿弹窗里标「原书条目·只改近况」。
- 收卷退役名单里原书条目标「原书条目」，提醒停用或缩写前多看一眼（1.29.1 起名单默认全勾，原书条目也一样）。

### 对比原书新版本（`compareSource` / `applySourceUpdate`）

原书作者更新后，先在酒馆里导入新版（新名字或覆盖都行），弹窗里选它。新版条目编号多半对不上，所以**按条目名配对**：

- 名字先 `{{user}}` → 主角名，再走 `importedTitle`（和插件同名的按「X（原书）」找）；
- `added`：新版有、这本书里没有的（分隔条目不算）；弹窗里默认勾设定类，复制时按分类默认处理（扮演用的照样停用）、打标记、编号往后排、记进〔来源〕；
- `changed`：两边都有、新版正文（换好主角名、去尾空白）≠ 这本书的原书设定段（`splitRecent().base`）。这本书里停用的不列，只计 `hiddenChanges`。
  默认**不勾**：导入时没存旧版原文，分不清是原书改了还是作者在这本书里改过（比如拆过秘密）。换成新版只换原书设定段，近况保留，关键词和触发方式不动；
- `removed`：这本书里原书带来的、新版已经没有的，只列出，不删。
- 弹窗里默认选〔来源〕记的原书名；找不到时**不默认选下拉第一本**（那可能是另一本小说，整本会被当成「新加」）。

〔来源〕没记主角名（作者手改过）时 `inferProtagonist` 反推：找原书里带 `{{user}}`、这本书里同名的条目，对齐 `{{user}}` 前的文字和其后最多 12 字，中间那段（≤12 字、无换行）就是当时换上的名字。

### 剧情模式讨论时带的设定（`discussionContext`）

不把整本书塞进去（两百条十几万字）：常驻设定全文 + 全部触发条目名 + 最近几条消息里提到的条目全文（按条目顺序，累计超过 `DISCUSS_CAP = 8000` 字就**停止**，不再看后面的条目）。
匹配用条目名和关键词（换好主角名、≥ 2 字、去掉勾了删除的）。只在建书前、非 discussion 角色、原书读得到时注入；建好后条目都进了作品书，酒馆自己会调出。

### 秘密拆分（剧情模式建书时，`newbook.js` 调用）

`secretCandidates`：原书带来的、启用的、**非常驻**的、命中 `SECRET_SIGNAL` 的条目（常驻的多半是世界总述，拆了容易出错），一次最多 `SECRET_BATCH = 30` 条。
模型把每条拆成 `surface`（去掉真相、其余逐字保留）和 `secrets`（`{text, kind: 读者未知|角色未知, reveal}`）；`parseSecretSplit` 丢掉 surface 和原文一样的、短于原文一半的标 `shrunk`；
`applySecretSplits` 只在条目正文和拆分时看到的一致时才套（重新体检换了主角名等就列进 `stale`）；`insertSecrets` 把【信息差标注】插在总纲第一卷之前，已有就接在后面。

## 数据格式

### 〔来源〕条目（`SOURCE_TITLE = '〔来源〕'`，停用）

```
原书：某某世界书
导入时间：2026-12-01T08:00:00.000Z
主角：林远
原书带来的条目编号：0,1,2,5,8
这条是插件记的来源，停用状态，不会发给模型；请不要删除。
```

`readSource` 逐行正则读回；编号为空时得到空数组（1.9.0 修过被读成第 0 条）。

### 原书条目识别（`importedUids`）

先看条目上的 `novelWorkflowImported` 标记；**一条都没有**时（1.9.0 之前的书）才退回〔来源〕的编号名单。
只靠编号不可靠：原书条目被删掉后，酒馆新建条目取最小空号，下一条新人物正好占上这个号，就被当成原书条目了（测试守着）。
就地体检删掉的原书条目会从〔来源〕名单里去掉。

### 近况段

```
（原书设定原文）

【近况】
已结丹，与天剑宗结盟。
```

`splitRecent`：标记要在行首，可以写成「【近况】：已结丹」同一行；返回 `{ base（去尾空白）, recent }`。`withRecent(base, recent)`：近况为空就不留标记。

### 体检结果（剧情模式存在 `volume.fromBook`）

`fromBookForSave` → `{ source, protagonist, plan: {uid: action}, removedKeys: {uid: [key…]}, style, pace, at, titles: {uid: 条目名} }`（对话元数据要能存成 JSON，所以 Set 存成数组）；
`readFromBook` 读回时过滤非法 action、数组转回 Set。`titles` 用来在建书时核对：剧情模式体检完到建书可能隔了几天，原书重新导入过的话同一编号可能已经是别的条目，对不上的按分类默认处理（`actionFor`）。

## 不变量与易错点

- **原书不动**：开书路径只读原书、`structuredClone` 后改副本；就地体检改的是绑定的书本身，所以必须先 `writeChecked` 存快照。
- **插件条目不参与就地体检**：`isPluginEntry` = `PLUGIN_TITLES`（`BUDGET_EXEMPT_TITLES` + 原作文风样本 + 本书设置 + 故事线 + 〔看点〕 + 快照信息 + 〔来源〕）或「第…卷回顾」或关键词含【全书总纲】。新加插件自己的条目时要加进 `PLUGIN_TITLES`，否则会被体检分类、甚至删掉。
- **`protectKeyEntries`**：给 `BUDGET_EXEMPT_TITLES`（当前剧情状态、全书总纲、前情提要、核心设定、人设）和带【全书总纲】关键词的启用条目补 `ignoreBudget = true`，停用的、已设过的不算。
- **`applyInPlace` 里 plan 缺省是 keep**：「保留」对原书本来停用的条目就是保持停用。
- **改原书设定段的比较口径**：`compareSource` 用 `base`（不含近况）和新版比；改 `splitRecent` 的标记识别会让所有原书条目都显示成「内容不同」。
- **`discussionContext` 超上限是 break 不是 continue**：排在前面的长条目会挡住后面被提到的短条目。
- **换书清状态**：弹窗换原书时清空写作要求、节奏和 `share`；整理写作要求期间换了书，结果丢弃。
- **体检结果预填要对名字**：`restorePrevious` 和 `buildCopy` 的 `titles` 核对是同一个口径，两处要一起改。

### 关掉弹窗不丢结果（1.33.0）

「让 AI 整理」写作要求的结果（`wbStyle`）用 `dialog-results.js` 的 `createKeeper`，通用约定见 `doc/architecture/panel_ui.md`「弹窗约定」。按原书名认，换了原书不恢复；换书前先 `save()`，要在 `source` 置空之前。清除由 `index.js` 在真正写回之后调 `result.done()`：弹窗关掉时还没写，写回失败重开还在。

## 相关单测

`tests/wb-check.test.js`：
- 「逐条分类」：设定 / {{user}} 与秘密只提醒、`[mvu_update]` vs `[mvu_plot]`、各种引擎信号、写作要求、分隔与停用、常驻太长、标题带「规则」不误判；
- 「默认处理和关键词检查」：默认按分类、只有带关键词的常驻能改触发、单字与常见词、条目名不算；
- 「负担估算」：常驻前后、中位数估算、贴正文试算（删掉的关键词不算）、改触发不算常驻、`worldBudget`；
- 「复制成新书」：按处理方式复制、原书不动、关键词删光退回条目名、常驻深处挪位、〔来源〕读回、`summarize`；
- 「原书条目的近况段」与「定稿时原书条目的近况（审查后）」：拆开拼回、同一行标记、抄回原书设定只留多出来的、整条重写不采用；
- 「剧情模式：在现成世界书上开书讨论」：体检结果存取、`discussionContext`、秘密拆分、信息差插入、`promptSetFor` 的 worldbook 套；
- 「体检已经绑定的书」：插件条目识别、就地应用、主角名不填不替换、`protectKeyEntries`；
- 「原书出了新版本」「〔来源〕没记主角名时反推」；
- 「审查后的修正」：条目标记防编号复用、同名改名、按编号记的处理要对上条目名、分隔只看正文、「宗门审查制度」不算引擎、就地不挪位、含 {{user}} 的关键词能删、关键词统计复用；
- `applySecretSplits`：一致才套、过期列 stale、取消勾选不算过期。

弹窗交互（`migrateBlocked`、关键词 kept 记忆、`writeChecked` 快照命名）没有单测。

## 改动时要同步

- `docs/使用手册.md`「用现成世界书开书」「世界书体检」两节（分类说明、关键词、负担估算、近况、对比原书新版本、快照名）。
- `dialogs.js` 的 `showGuideDialog`「用现成世界书开书怎么用」折叠块（体检结果、两条路、世界书体检和对比原书新版本在哪里）。
- `lore.js` 的 `LORE_INSTRUCTIONS` 第 7 条与 `recentChange`：改近况格式要两边一起改。
- `constants.js` 的 `BUDGET_EXEMPT_TITLES` 改了会同时影响建书时的 `ignoreBudget`、`protectKeyEntries` 和 `PLUGIN_TITLES`。
- `plan-prompts.js` 的 `worldbook` 套（`promptSetFor` 的 `fromBook` 分支）。
