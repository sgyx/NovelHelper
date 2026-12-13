# 导入写好的后续卷大纲

> 类别：planning · 更新：2026-12-13 · 状态：已实现（1.12.0 加入，1.12.3 加「删掉后面的旧卷」）

书写到一半，作者在别处（别的模型的长对话里）写好了后面几卷的大纲，想原样接上。
走「整理本对话的讨论」的话，总纲里的卷是模型按栏目重写的，几千字一卷的大纲会被压成几百字；
手动贴进世界书又没有任何检查。导入模式是：**插件按「第N卷」标题切卷，原文逐字写进总纲**，模型不碰大纲，
只做配套的事——对照已写剧情列冲突、补新人物条目、恢复回归的退役条目、更新故事线（可以不勾，只写总纲）。

入口不是独立按钮：规划讨论对话里点「整理进总纲」，弹窗顶部单选「导入写好的后续卷大纲」。

## 关键文件

| 文件 | 职责 |
|------|------|
| `plan-import.js` | 纯逻辑：`analyzeImport`（看导入稿能导进哪几卷、给提示）、`mergeImport`（合并进总纲）、`rangeText`（「1、2、3、5」→「1～3、5」） |
| `plan-dialog.js` | 导入模式的界面：选文件 / 粘贴、实时提示、「删掉后面的旧卷」勾选、「让 AI 查冲突」勾选、`runImport` |
| `planning.js` | `planImportInstructions(written, first)`、`buildPlanImportRequest`；`parsePlan(…, { outline: false })` |
| `outline-patch.js` | `splitOutline` 切导入稿和旧总纲；`mergePlanOutline` 做真正的合并 |
| `draft-dialog.js` | `readTextFile`：读 .md / .txt，UTF-8 和 GBK 都认 |

## 流程 / 调用链

```
整理进总纲弹窗 → 选「导入写好的后续卷大纲」
  选文件（readTextFile）或粘贴 → 每次 input 都 analyze()
     analyzeImport(导入稿, currentOutline, written) → 框下提示（tone = warn 时标黄）
     有 beyond → 显示勾选项「写回时删掉总纲里的第 X～Y 卷」（默认不勾）
  点「预览导入」（runImport）
     重新读世界书拿最新总纲 → 再 analyzeImport 一次
     mergeImport(oldOutline, info.volumes, written, { remove: 勾了 ? info.beyond : [] })
        └─ mergePlanOutline(old, { head: '', volumes, remove }, written)
     勾了「让 AI 对照已写的剧情查冲突…」（默认勾）：
        runTask('plan', system: planImportInstructions(written, 第一卷号),
                        user: buildPlanImportRequest(book, 导入的卷原文拼接, written), json: true)
        parsePlan(response, book, { outline: false })
     renderConflicts + renderRows（与讨论模式共用：总纲 / 故事线 / 新建 / 恢复）
  点「写回世界书」：和讨论模式同一段代码（见 planning.md），写完 planned = true
```

`currentOutline` 开弹窗时异步读一次，用来实时提示；点「预览导入」时以当时最新的总纲为准重算。

## 核心设计（为什么这样做）

### 模型不输出大纲

`planImportInstructions` 明说「插件会把导入的大纲原文写进全书总纲，不改写；你不用、也不要改写或复述大纲」，
返回 JSON 只有 `created` / `restore` / `conflicts` / `threads` 四项。输出了也不用，白白多等几千字；
而且一旦让它「整理」，又回到压缩改写的老路。`parsePlan` 用 `{ outline: false }` 调用，不要求 outline 字段。

`buildPlanImportRequest` 复用 `buildPlanRequest(book, '', written)` 的背景资料，去掉「讨论记录」，加上「导入的大纲」：
`{ 已写到, 导入的大纲, 现有总纲, 前情提要, 当前剧情状态, 故事线表, 条目名单 }`。导入的大纲是插件已经切好、去掉已写完卷的那几卷原文。

冲突检查的重点（提示词写死）：已死 / 离开 / 失去能力的人物再出场没交代；关系、身份、立场、所在地和剧情状态矛盾；
导入的第一卷开头接不上第 written 卷末的局面；已揭开的秘密又当悬念、已用掉的伏笔再埋一次；人名地名不一致。只是写法不同、不矛盾的不算。

### 导入稿不需要统一栏目格式

插件只认「第N卷」标题来切卷，排纲时模型读的是这一卷全文；写成分段、按章号范围列事件都能用。
不要为了统一格式让 AI 重写一遍（又被压缩了）。这是 1.12.3 补进使用手册的建议。

### 「删掉后面的旧卷」为什么默认不勾

导入稿往往是重排过的完整分卷（原来 25 卷，几卷合并后只写到第 22 卷）。合并只替换同卷号，
第 23～25 卷的旧计划和旧的「第N卷之后：待定」会原样留着，写完第 22 卷就接着按旧的第 23 卷排纲（1.12.3 之前就是这样，还不提醒）。
但插件分不清「只重写了前几卷」和「整套换掉」，只重写前几卷、后面还要的情况也常见，删错了要手动从快照里找，所以只提醒、默认不勾。
勾上后 `beyond` 作为 `remove` 传给 `mergePlanOutline`：旧卷删掉，原末卷后面的【暗线】【结局】救到新末卷后面（`rescuedBlocks`），
即使它们后面还跟着「第N卷之后：待定」（1.12.3 修的，先去掉 AFTER 行再找尾段）。

## 数据格式

### `analyzeImport(text, oldOutline, written)` 返回

```
{ volumes:  [{ volume, content }]  要写进去的卷（> written），content 含卷标题行，原文 trim
  head:     第一个卷标题之前的文字（不写进总纲）
  skipped:  导入稿里 <= written 的卷号（已写完，不导入）
  replaced: 总纲里已有、会被替换的卷号
  added:    总纲里没有、新加的卷号
  gap:      written+1 到导入稿第一卷之间、总纲里也没有的卷号
  beyond:   总纲里 > 导入稿最后一卷 且 > written 的旧卷号
  note, tone: 拼好的提示文字；'warn' 或 '' }
```

提示规则：

| 情况 | note | tone |
|------|------|------|
| 空 | 空 | 空 |
| 一个卷标题都没认出（`splitOutline` 返回 null） | 「没认出卷标题：每卷要单独一行、以『第N卷』开头……写成『卷四』『第四部』的先改成『第N卷』」 | warn |
| 全是已写完的卷 | 「导入稿里只有第 X 卷，都已经写完了……」 | warn |
| 正常 | 「认出第 X 卷，按原文写进总纲。」+ 替换 / 跳过说明 | 空 |
| 有 `gap` | 「中间的第 X 卷总纲里也没有：开下一卷时找不到这几卷的计划」 | warn |
| 有 `beyond` | 「总纲里还有第 X 卷，导入稿只写到第 N 卷……勾上下面的『删掉』」 | warn |
| 有 `head` | 「第一卷标题之前还有约 N 字……不写进总纲」 | 不变 |

`volumes` 为空时「预览导入」按钮禁用。

### `mergeImport(oldOutline, volumes, written, { remove })` 返回 `{ text, notes, warn }`

- 有旧总纲且能切开：`mergePlanOutline(old, { head: '', volumes, remove }, written)`。`head` 传空字符串 = **总纲开头永远不改**。
  notes 依次：新增 / 替换 / 删掉第几卷、尾段挪动、「导入的卷是原文，其余各卷逐字保留」、短了四成、末卷尾段补回。`warn = shrunk.length > 0`。
- 旧总纲切不开：导入的卷接在旧总纲后面，notes「原总纲没有『第N卷』标题……请在框里整理后再写回」，`warn = true`。
- 还没有总纲：导入的卷就是新总纲，`warn = false`。

注意 `mergeImport` 的 `warn` 不看 `removed`（讨论模式删卷会标黄，导入模式删卷是作者自己勾的，不标）。`warn` 为 true 时总纲行默认不勾。

## 哪些内容会丢 / 不进总纲

1. **导入稿第一卷标题之前的文字**（`head`：说明、设定、「每卷感情线推进」这类总表）——不写进总纲，提示里给字数。
   要的话作者在预览框里自己加，或者把按卷的内容抄进对应各卷。全书通用的写作要求建议放进本书设置。
2. **导入稿里已写完的卷**（`<= written`）——不导入，已写的卷以写出来的为准。
3. **总纲里被替换的同号卷的旧内容**——整段换成导入稿；导入稿比原来短四成以上会提醒。旧卷后面挂的 Markdown 附录、末卷后面的【】尾段会保留（见 `doc/planning/outline_patch.md`）。
4. **勾了删除时的旧卷**——连同旧的「第N卷之后：待定」。
5. **导入稿里会被切错的行**：导入稿也走 `splitOutline`。1.12.5 起比卷标题深一级的小节（「## 第四卷」里的「### 第五卷感情线」）
   和卷号后紧贴说明词的行（「第五卷伏笔安排」）不再切成假卷；但和卷标题**同级**、卷号后接的不是说明词的小节（「## 第五卷感情线」）
   仍会切出一个卷号更大的假卷。卷号倒退的标题行（回顾）并进当前卷。`analyzeImport` 不会对假卷报警，只会在「认出第 X 卷」里多出一个卷号。

## 不变量与易错点

- **总纲开头不改**：`mergeImport` 固定传 `head: ''`。
- **已写完的卷不动**：`analyzeImport` 先过滤 `> written`，`mergePlanOutline` 再兜一层。
- **用导入稿的标题行**：`volumes[].content` 第一行就是导入稿的卷标题，`mergePlanOutline` 看到同号标题会用它替换旧标题（卷名以导入稿为准）。
- **`beyond` 只算总纲里已有、比导入稿最后一卷大、且没写完的卷**；导入稿写到总纲最后一卷或更后面时不提醒（测试守着）。
- **`gap` 只在导入稿第一卷 > written + 1 时算**，且只算总纲里也没有的卷号。
- **换模式清空预览**（与讨论模式共用的弹窗），否则导入结果和整理结果会混着写回。
- **文件选择后清空 input**：同一个文件改过再选一次也要触发 change。

## 相关单测

`tests/plan-import.test.js`：
- `rangeText` 连续卷号合成区间；
- `analyzeImport`：区分替换和新加、第一卷之前的文字不写进去、含已写完的卷、全是已写完 / 没卷标题 / 空、卷号跳了标黄；
- `mergeImport`：已写完的卷和开头逐字不动、整段换成导入原文、新卷接在后面并去掉旧「之后待定」、短很多提醒、没有总纲 / 切不开时接在后面；
- 「配套检查：模型不碰大纲」：指令要求不改写不复述、只返回四部分；请求带导入的大纲不带讨论记录；解析不要求总纲、重名照样忽略；
- 「导入稿只写到前面几卷」：认出 beyond、写到最后一卷时不提醒、已写完的卷不算、不勾时旧卷留着、勾了时旧卷和「之后待定」一起删且【暗线】【结局】挪到新末卷。

## 改动时要同步

- `docs/使用手册.md`「导入写好的后续卷大纲」五步说明（提示文字、勾选项文案、哪些不写进总纲）。
- `dialogs.js` 的 `showGuideDialog`「一卷写完」那条（选「导入写好的后续卷大纲」、勾「删掉总纲里的第 N 卷往后」）。
- `index.js` 里规划讨论的「下一步」文案和 `openPlanNext` 的成功提示都提到「导入写好的后续卷大纲」。
- 卷标题识别规则在 `outline-patch.js`，改了要同步 `analyzeImport` 里「没认出卷标题」的提示措辞。
