# 原作加料：圈一段原文、整段发出返回补丁、逐条勾选和重写、导出

> 类别：continuation · 更新：2026-12-16 · 状态：已实现（1.22.0 重做，未用真模型跑过）

给一段已经写完的原文加料（通常是把一笔带过的场面写出来），**原文其余部分一字不动**，结果导出成 txt。
不碰对话、不碰世界书，在哪个对话里都能打开，也不用等自动写本卷停下（`index.js` 的 `openSpice` 只防同时开两个）。

旧版（1.14–1.20 的「原作加料 / 改编原作」，spice 开头的 6 个文件）想一个弹窗管所有改法，作者看不懂，1.21.0 整个删掉。
1.22.0 按 `doc/continuation/adapt_redesign.md`「一、加料」重做，只剩一条路：

```
选 txt 圈范围（或粘贴一段）→ 写要加什么 → 整段发出去，模型返回补丁 → 逐条勾选、按意见重写、找不到位置的贴一句原文放过去、自己再加一处 → 导出
```

解析补丁、在原文里定位、合成导出的规则是从 1.20.2（提交 29c3dbe）的旧 `spice.js` 取回的，去掉了「改写到结尾」、按词扫描、逐处队列、暗线、查后文。
和方案的出入见 `doc/continuation/adapt_redesign.md` 的状态行；要改走向、改结局用「改写原作」（`doc/continuation/continuation.md`）。

## 关键文件

| 文件 | 职责 |
|------|------|
| `spice.js` | 纯逻辑，不碰酒馆。分章 `bookSections` / `sectionAt`；人物摘录 `nameExcerpts`；范围 `rangeOf`、上限 `wholeLimit`（`WHOLE_DEFAULT` / `WHOLE_HARD`）；提示词 `SPICE_INSTRUCTIONS`（整段）、`SPOT_INSTRUCTIONS`（只写一处）、`SPICE_FORMAT` / `SPICE_LEAD` / `SPICE_REMINDER` / `SPICE_MARKERS`；请求 `rangeRequest` / `spotRequest` / `continueRequest`；解析 `parsePatches` / `cleanAnchor`；定位 `indexNormalized` / `locate` / `snapEnd` / `locateIn`；落改动 `paragraphStyle` / `editFor` / `layoutEdit` / `resolvePatches` / `spotPatch`；合成导出 `applyEdits` / `itemEdits` / `rangeText` / `changesText` / `changeList` / `spicedFileName` |
| `spice-dialog.js` | `showSpiceDialog`：一屏四块（原文 → 要加什么 → 结果 → 导出）、请求与截断续写 `ask`、报错说明 `errorNote`、进度存取（`JOB_VERSION`、`pj:` / `pt:`）、上限 `spiceCap` |
| `index.js` | `openSpice`：面板入口，`spiceOpen` 防重复打开 |
| `panel.js` | 「从别人的小说开始」`fromNovel`，选「原作加料」（选项在 `entry-choices.js` 的 `spiceBook`） |
| `settings.js` | `TASKS` 里的路由 `spice`（side，默认 `maxTokens` 12288） |
| `prompt-extras.js` / `prompt-dialog.js` | 附加要求 `spice`（整段、重写、自己加都带上）；设置「提示词」页的默认提示词 `defaultText.spice`（两套指令拼在一起显示） |
| `chunking.js` | `decode`（txt 编码）、`hashText`（进度键）、`cutChoices`（「从 __ 到 __」）、`findChapters`（经 `bookSections`）、`isBlockedError` / `isGenericError` |
| `evidence.js` | `normalizeForMatch`：定位时去标点、统一全半角 |
| `endmark.js` | `END_RULE` / `takeEnd`：【完】与截断判断 |
| `autopilot.js` | `captureToasts`：请求期间收集酒馆弹出的报错提示，一起判断是不是被拦 |
| `style.css` | 末尾的 `.novel-workflow-spice-*`：结果卡、前后原文调淡、新内容底色、窄屏按钮换行 |
| `tests/spice.test.js` | 见「相关单测」 |

## 流程 / 调用链

```
面板「从别人的小说开始」→ 选「原作加料」→ index.js openSpice → showSpiceDialog({ getContext, notice })
  打开时 savedJobs()：扫 IndexedDB 里 pj:* 且 v === JOB_VERSION 的进度 → 「保存的加料」列表（打开 / 丢弃）
     打开 → 读 pt:<hash> 的原文 → loadText；原文不在了提示重新选 txt
     丢弃 → 删 pj:<hash> 和 pt:<hash>（正打开的那份不让丢）
  ① 原文
     选 txt → decode → loadText(text, { source: 'file' })
     或粘贴 → loadText(text, { source: 'paste' })（粘贴的没有范围栏，整段就是范围）
     loadText：\r\n 统一成 \n → bookSections → hashText 查 pj:<hash>
               有 → 接回进度（书名、从/到、要求、人物、结果都带回）；没有 → 新 job，pt:<hash> 存原文
     「从 __ 到 __」改动或回车 → showRange：
        cutChoices(text, 输入) 各取第一处（几处对得上时写出来提示）→ rangeOf → { start, end, first, last }
        wholeLimit(spiceCap(context)) 比长度 → 超了 range.over，「开始加料」禁用
  ② 要加什么：要求文本框、涉及的人物（可不填）、buildRoutePicker(['spice'])
  ③ 开始加料（已有结果时按钮叫「再加料一次（结果加在下面）」）
     rangeRequest → ask(SPICE_INSTRUCTIONS, material)
        runTask('spice', { format: SPICE_FORMAT, lead: SPICE_LEAD, reminder: SPICE_REMINDER, markers: SPICE_MARKERS, signal })
        parsePatches；没写完（!complete 且 !missing）→ continueRequest 带末尾接着要，最多 MORE = 4 次，拼起来再整体解析
        出错 → captureToasts 收集的提示 + 报错一起交 errorNote
     missing（一个标记都没有）→ 报错停下
     resolvePatches(text.slice(range.start, range.end), patches, { offset: range.start }) → 每处一条 item 追加进 job.items
  结果每条一张卡：勾选（没位置的不能勾）· 前后各 PEEK = 80 字原文 + 新内容
     按意见重写 → spotRequest({ spot: 这一处现在的位置, redo: { draft, feedback } }) → ask(SPOT_INSTRUCTIONS)
                → spotPatch(text, spot, parsed)：位置不变，上一稿存进 item.previous →「换回上一稿」两稿互换
     找不到位置的 → 贴一句原文 → locateIn → spotPatch 直接把原内容放过去（不请求模型）
     删掉这一处 → 从 job.items 里去掉
     我自己再加一处 → 贴一句原文 + 写什么 → locateIn（只在范围里找）→ spotRequest({ extra }) → ask → spotPatch → 追加，标「（自己加的）」
  ④ 导出（至少一条有位置才显示）
     整本加料版 → applyEdits(text, itemEdits(items)) →「书名（加料版）.txt」（粘贴的叫「导出这一段加料版」，内容就是那一段）
     只导出这一段（粘贴的不显示）→ rangeText →「书名（加料段）.txt」
     只导出改动 → changesText →「书名（加料改动）.txt」
     三种都先过 applyEdits，状态栏写合进了几处、几处因为和别的改动重叠没合进去
  每次请求结束、勾选、删、换回、改输入框、关弹窗 → saveJob 写 pj:<hash>
  请求进行中点关闭 → onClosing 拦下并提示先「停下」
```

## 核心设计（为什么这样做）

### 输出补丁，不整段重写

整段重写时模型会顺手改字、漏段、把原文压短，几千字里改了哪儿人眼对不出来。补丁只说「在原文哪句话之后加什么 / 把哪句换掉」，
插件在原文里找到那句话再落改动，没被改的原文保证一字不变；找不到的锚点（模型改了字、编了一句）不能勾，作者一眼就知道（`spice.js` 文件头）。

### 范围由作者圈，不读全书、不讨论

需求缩小成「给小说的一部分加料」（方案待决第 1 条：不先讨论）。范围用续写的 `cutChoices`：章号、章名里的字、百分比、一句原文都能填，
「从」取那一处所在那一节的**开头**，「到」取 `cutChoices` 给的那一章**末尾**，两端都落在章的边界上；都不填就是全文。
几处对得上（分卷后章号重编）时用第一处并写出来，要别的那处填更具体的章名或原句 —— 方案写的是「列出来挑」，实现简化成了用第一处加提示。

### 整段上限用 `wholeLimit`

整段一次发出去，长度只能按模型上限算（方案待决第 2 条）：`spice` 路由对应模型在 `caps` 里记过上限 → `min(WHOLE_HARD, floor(cap × 0.7))`，
留三成给系统说明、人物摘录、前后原文和回复；没记过 → `WHOLE_DEFAULT = 80000`。`WHOLE_HARD = 200000` 是硬顶（代码没写为什么取这个数）。
`caps` 只由续写补档写入（见 `doc/continuation/chunking.md`），加料从不学习上限；`spiceCap` 取模型名的规则和 `continuation.js` 的 `modelKey` 一样，只是看 `spice` 路由。
超了只提示缩小范围、禁用按钮，不自动切段 —— 范围是作者定的，切了就不知道模型漏没漏写。

### 给模型的资料

- **整段**（`rangeRequest`）：书名、要求、涉及的人物、人物摘录、范围之前约 1500 字（`BEFORE_CHARS`）、【加料范围：第x章 ～ 第y章】整段、之后约 1200 字（`AFTER_CHARS`）。
  前后原文让新内容接得上；提示词要求「位置」「原句」只能摘范围里的句子，所以定位也只在范围里找。
- **人物摘录**（`nameExcerpts`）：只在范围**之前**的原文里按名字找段落（每段最多 `EXCERPT_PARA = 320` 字，合计 `EXCERPT_BUDGET = 8000` 字）。
  每个名字第一次出场那段必取；几个名字同段的优先；预算六成给离加料点最近的，剩下的在更早的里面均匀取 —— 关系是一步步走过来的，只给最近的会漏掉起点。
  只取之前的：后文的事不能让模型知道，否则新内容会提前写出后来才发生的事。
- **只写一处**（`spotRequest`）：只发那一处前 4000、后 2000 字（`NEAR_BEFORE` / `NEAR_AFTER`）和【写在这里】，按意见重写时再带【上一稿】和意见。整段再发一遍太贵，改一处也用不着整段。
- **换掉 lead / reminder**：`runTask` 默认的引导语和任务提醒都在说「正文只供参考、不要续写」，加料本身就是要写正文，不换掉模型会在「写」和「不要写」之间摇摆，所以传 `SPICE_LEAD` / `SPICE_REMINDER`。

### 只写一处时，位置由插件定

按意见重写、作者自己再加一处、找不到位置后贴一句放过去，这几种情况位置都已经确定（上一稿的位置或作者贴的那句）。
`spotPatch` 只取回复里第一个有内容的补丁的**内容**，放到插件定的位置（插入落在 `spot.end`，替换换掉 `spot.start～spot.end`），不按模型抄的「位置」再找一遍：
模型抄错一个字这一处就作废，而作者已经指明了地方。`SPOT_INSTRUCTIONS` 里仍让模型照抄【写在这里】那句，只是为了格式和整段一致、能用同一个 `parsePatches`。

### 半句挪到句末（`snapEnd`）

模型或作者只摘了半句（停在逗号前）时，插在这半句后面会把一句话劈开，下一段以「，」开头。插入点在本行里往后最多 `SNAP_LIMIT = 200` 字找句末标点挪过去，
越过收尾引号；一大段没有句号的文字就不挪。挪过的条目带提醒「原句只摘了半句，挪到了这句话的句末」。`locateIn`（作者贴的句子）也走这一步。

### 默认不勾的几种

| 情况 | 结果 |
|------|------|
| 定位失败 / 格式坏（缺「位置」或「内容」）/ 内容空 | `error`，没有 `edit`，不能勾，卡片标红，下面可以贴一句原文放过去 |
| 替换掉原文超过 `LARGE_REPLACE = 200` 字 | 有 `edit`，`on: false`，提醒「默认不勾」—— 提示词只让换一笔带过的一两句，大段替换多半是在重写原文 |
| 原句在原文里出现不止一次 | 放在第一处，勾上，标黄提醒 |

### 多版本只留上一稿

方案原本要沿用旧版的多版本、接着往下写。重做时简化成：按意见重写后，上一稿存进 `item.previous`，「换回上一稿」把当前稿和上一稿互换；再重写一次，更早那稿就丢了。

### 「我自己再加一处」、找不到位置：贴一句原文，不做阅读器

方案写的是「到正文里点位置 / 翻正文点一段」，旧版靠 spice-pick.js 的阅读器实现，1.21.0 随旧文件删了。重做时改成贴一句原文定位（`locateIn`，标点对不上也行），
弹窗只剩一屏、手机上也能用。找不到位置的那条放过去时**不请求模型**，原内容原样放到那句后面。

### 截断续写、被拦

- 回复没写〓记录〓也没写【完】视为被最大长度截断（`parsePatches` 的 `complete`）：带已写末尾（`continueRequest`，最后 3000 字）要模型从断处接，最多 4 次，拼接后整体再解析。
  连一个标记都没有（`missing`）不是截断，是没按格式写（多半被预设带去写别的了），不接着要，直接报错。
- 走自定义地址、中转站时抛出来的错误常常只有「Bad Request」，被拦的真正原因只在酒馆弹出的提示里。`ask` 用 `captureToasts` 收集这次请求期间的提示，
  和报错一起交 `errorNote`：认出被拦（`isBlockedError`）就说换模型或预设；只有笼统报错（`isGenericError`）就说可能被拦、也可能太长。点「停下」中止的显示「已停下。」。

### 进度存 IndexedDB，键前缀换成 `pj:` / `pt:`

原作全文可能几百万字，和续写一样放酒馆自带 localforage 的实例 `novel_writing_workflow`，不放扩展设置（扩展设置整份写进 settings.json，会拖慢每次保存）。
旧加料用的是 `sj:` / `st:`，`JOB_VERSION` 也是 1，结构完全不同：沿用旧前缀的话，旧进度会通过版本检查被当成新结构读进来出错。所以换了前缀，
代价是 1.14–1.20 的旧进度不再接回（`sj:` / `st:` 现在没有代码读写，也没清理，见 `doc/QA_PENDING.md` 第 33 条）。
加料不建书，没有「用完就清」的时机，进度一直留着，作者在「保存的加料」里自己丢弃。整本备份不带 IndexedDB（见 `doc/architecture/storage_backup.md`）。

### 路由和附加要求沿用旧 id

路由 `spice` 和附加要求 `spice` 沿用 1.20 以前的 id：用过旧版的人选好的模型、写过的附加要求接着用。整段、重写、自己加都走同一个路由和同一条附加要求（`runTask` 没传 `promptId`，默认等于路由 id）。

## 数据格式

### IndexedDB（与续写同一个 localforage 实例 `novel_writing_workflow`）

| 键 | 内容 |
|------|------|
| `pj:<hash>` | 进度 job（见下）。`hash` = `hashText(原文)`，原文先把 `\r\n` / `\r` 统一成 `\n` |
| `pt:<hash>` | 原文全文（粘贴的就是那一段）。只在第一次建 job 时写 |

```js
job = {
    v: 1,                       // JOB_VERSION；读到别的版本当没有
    hash, title,                // 书名，可在弹窗里改
    source: 'file' | 'paste',   // 粘贴的没有范围栏、不显示「只导出这一段」
    charset,                    // decode 认出的编码，只是记下
    from, to,                   // 「从」「到」输入框原样
    want, names,                // 要求、涉及的人物（原样字符串）
    range: { start, end } | null, // 保存时的范围；打开时不读它，按 from / to 重算
    items: [item],
    updatedAt,
}
```

### item（一处改动）

```js
item = {
    id,                         // job 内递增
    type: 'insert' | 'replace',
    anchor,                     // 模型抄的原句，或作者贴的那句
    content,                    // 模型写的新正文（原样）
    label,                      // 在哪一章（sectionAt 的标题）；自己加的带「（自己加的）」
    edit: { start, end, insert } | undefined, // 全书坐标（pt: 原文里的位置）；insert 已按原文段落样式排好
    added, removed,             // 新写多少字（不算空白）、换掉原文多少字
    on,                         // 勾没勾
    warn: [],                   // 黄色提醒
    error,                      // 找不到位置等；有 error 就没有 edit；放过去之后清成 ''
    broken,                     // 格式坏（缺字段）
    previous: { content, edit, added, removed } | undefined, // 按意见重写前的上一稿
}
```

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

〓记录〓
<一两句话：这次在哪里加了什么>
【完】
```

`SPOT_INSTRUCTIONS` 只给一个插入块（替换时用替换块）的格式。`parsePatches` 实际认的写法：

- 标记行：行首可有空格、全角空格、`#`、`*`、`>`，〓 内可有空白，行尾可有空格和 `*`；
- 锚点字段按类型找：插入认 `位置` / `原句`，替换认 `原句` / `位置`；冒号全半角都行；
- 内容字段认 `内容` / `新内容` / `正文`，**从「内容：」冒号后面开始到下一个标记之前**全部算正文；
- 缺锚点或缺内容 → `{ broken: true }`；
- `complete` = `takeEnd` 认出【完】或写了〓记录〓；`missing` = 一个标记都没有。

`cleanAnchor`：去掉两端 `*_` 和反引号；去掉收尾引号后面的「之后 / 以后 / 后面 / 后 / 这句 / 那句」和句号逗号；首尾是成对引号就剥掉。

```
✓ 位置：「红烛摇曳，一夜无话。」之后      → 红烛摇曳，一夜无话。
✓ **原句**：当夜入了洞房                  → 当夜入了洞房
✗ 位置：红烛……                           → 去标点后不足 6 字：「原句太短，没法确定位置」
```

### 定位与落改动

- `indexNormalized(text)`：逐字过 `normalizeForMatch`，记下每个归一字符在原文的起止位置；比对不看标点和全半角，定位落回原文。
- `locate`：锚点按省略号（`…⋯‥` 或三个以上 `.`）拆段，各段按顺序出现即算找到；归一后总长 < `MIN_ANCHOR = 6` 拒绝；出现不止一次取第一处，`count` 最多数到 3；
  命中末尾往外扩，句末标点和收尾引号算进这句；带进了收尾引号且前一个字是开引号，开头也扩一位，免得替换后留半个引号。
- `editFor`：插入先 `snapEnd`；`layoutEdit` 按 `paragraphStyle`（前 400 行最常见的段首缩进；超过一半的段后跟空行则段间 `\n\n`）排新内容：
  插在句中把原段拆开、新内容自成段落；插在段末越过行尾空白；替换整段（起点在段首）时不加前导分隔，保留原缩进。
- `resolvePatches(text, patches, { offset })`：`text` 是范围那一段，`edit` 坐标 = 段内位置 + `offset`，即全书坐标。
- `spotPatch(text, spot, parsed)`：`text` 是全文，`spot` 已是全书坐标，不再加 offset。

### 合成与导出

- `applyEdits(text, edits)`：按 `start` 排序（同位置按给出顺序），起点落在已覆盖范围里的跳过进 `skipped`（两处改到同一段原文只用先出现的那处），同一位置的多处插入全部保留。
- `itemEdits(items)`：勾上且有 `edit` 的，带 `label`。
- `rangeText(text, range, edits)`：只合**完全落在范围里**的改动；范围改过之后范围外的改动不进这份文件。
- `changesText`：每处「第 n 处 · 哪一章」、接在哪句后面（前 60 字）、换掉的原文、新内容。
- `spicedFileName(title, suffix)`：「书名（加料版 / 加料段 / 加料改动）.txt」，文件名非法字符换成下划线。
- `changeList`：每处一行改动说明。弹窗目前没用到，单测覆盖。

## 不变量与易错点

- **性能（1.27.2）**：`nameExcerpts` 把人名在全文里的位置按「原文 + 名字」缓存、改二分查找，挑段规则一字未改（`tests/spice.test.js` 拿原写法对照）；加料弹窗关闭时调 `forgetExcerpts()`。

- **`resolvePatches` 必须传 `offset: range.start`**：传进去的是范围那一段，漏了改动落到全书开头附近，不报错，导出时把新内容插错地方。`spotPatch` 相反，`text` 是全文、坐标已是全书的，不能再加。
- **`JOB_VERSION` 加字段不要升**：读到版本不对的进度一律当没有（`savedJobs`、`loadText` 都按 `v === JOB_VERSION` 过滤），升了作者花钱生成的结果就找不回来。只有改了已有字段的含义才考虑升，并想好旧进度怎么办。
- **键前缀不要改回 `sj:` / `st:`**：旧版同样是 `v: 1`，会被当新结构读进来。新增前缀也不能和续写的 `cj:` / `ct:` / `cc:` 撞（同一个 localforage 实例）。
- **item 的 `edit` 是全书坐标**，对着 `pt:` 里那份原文算。原文先把 `\r\n` 统一成 `\n` 再算哈希和坐标，改这一步会让旧进度的坐标全错。
- **只写一处的位置不要改成按模型抄的「位置」找**（见上面「只写一处时，位置由插件定」）。
- **提示词里的标记、字段名**（〓插入〓〓替换〓〓记录〓、位置、原句、内容）和 `MARK_RE`、`fieldOf` 的认法、`SPICE_MARKERS` 是一套，改一个要一起改；`SPOT_INSTRUCTIONS` 用 `PATCH_FORMAT.split('\n\n可以有多处')[0]` 截出单块格式，改 `PATCH_FORMAT` 那句话会让截取失效。
- **`errorNote` 依赖 `isBlockedError` / `isGenericError`**（`chunking.js`），改那两个函数会改变这里的提示。
- **截断判断靠〓记录〓或【完】**：提示词里去掉「最后写〓记录〓」或 `END_RULE`，每次都会被当成截断、接着要 4 次。
- **请求进行中不让关弹窗**：结果会写到已经关掉的弹窗上，钱白花；`onClosing` 返回 `!busy`。
- **加料不碰对话和世界书**：所以没有 `assertSameChat`，`openSpice` 也不查 `autopilotBusy()`。以后要是加了写回对话或世界书的步骤，这两样都要补上。

## 相关单测

`tests/spice.test.js`（26 个用例）：

| 用例组 | 覆盖 |
|------|------|
| 分章 | `bookSections` 首尾相接覆盖全文、`sectionAt`；没有章节标题时按字数分段 |
| 解析与定位 | `parsePatches` 拆插入 / 替换 / 记录、判断完整、缺字段标坏；`cleanAnchor`；`locate` 不看标点和全半角、省略号截短、重复出现计数；`paragraphStyle` |
| 落成改动与合成 | 插在句中拆段、半句挪到句末、插在段末、替换句中一句、替换整段保留缩进；`resolvePatches` 换算全书坐标、对不上和大段替换不勾；`applyEdits` 重叠只用先出现的；`changeList`、`spicedFileName`；`wholeLimit` |
| 加料范围与请求 | `rangeOf`（配合 `cutChoices`：从第 4 章到第 6 章、都不填、反过来填）；`rangeRequest` 带前后原文和只取范围之前的人物摘录；两套提示词的约束 |
| 只写一处 | `locateIn` 只在范围里找；`spotPatch` 放在插件定的位置、回复没标记报错；`spotRequest` 带上一稿和意见、只发附近 |
| 导出 | `rangeText`、`changesText`、`itemEdits`（没勾的不算） |

弹窗（`spice-dialog.js`）没有单测。1.22.0 在本地测试酒馆里用假模型走通过：整段加料、找不到位置的放过去、按意见重写和换回、自己再加一处、三种导出、关了再开接回进度；**没用真模型跑过**，
被拦、截断续写、真实预设下模型守不守格式都没在真实环境验证。

## 改动时要同步

- 改按钮名、弹窗流程、导出方式：`dialogs.js` 的 `showGuideDialog`、`docs/使用手册.md` 原作加料一节、`CHANGELOG.md`、`manifest.json` 版本号；选项还要改 `entry-choices.js` 的 `sourceChoices`（`spiceBook`）和 `index.js` 的 `CHOICE_ACTIONS`。
- 改提示词：`prompt-dialog.js` 的 `defaultText.spice` 是直接拼 `SPICE_INSTRUCTIONS` 和 `SPOT_INSTRUCTIONS` 的，新加一套指令要一起加进去；附加要求的说明在 `prompt-extras.js` 的 `PROMPT_GROUPS`。
- 改路由：`settings.js` 的 `TASKS`；`route-picker.js` 的 `SHORT_LABELS` 现在没有 `spice`，显示时回退用 `TASKS` 里的 `label`「原作加料」；手册「模型怎么选」。
- 改 `cutChoices`、`findChapters`、`decode`：这里和续写共用，见 `doc/continuation/chunking.md`、`doc/continuation/continuation.md`。
- 改进度结构、键前缀：`doc/architecture/storage_backup.md`、`doc/architecture/st_integration.md` 的数据存放表。
- 本篇、`doc/continuation/adapt_redesign.md` 的状态行。
