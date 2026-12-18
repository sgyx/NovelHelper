# 分段规则：编码、认章节、切段、按模型记上限

> 类别：continuation · 更新：2026-12-16 · 状态：已实现

续写补档要把整本原文分几次发给模型，每次「滚动档案 + 一段正文」。这篇讲纯逻辑那一层：
txt 怎么解码、章节标题怎么认、一段切多长切在哪、接口说「太长」时怎么切小并按模型记住上限。

这套做法照搬「AI 大纲」扩展（novel-outline-batch，在 NovelReading 仓库）已经在用户预设下跑通的逻辑
（`chunking.js` 文件头注释写明了出处）。导入大纲（`draft-dialog.js`）也用 `decode` 读 txt。
原作加料（1.22.0 重做，见 `doc/continuation/spice.md`）也复用 `findChapters`（经 `bookSections`）、`decode`、`cutChoices`，并只读这里记下的 `caps` 算一次能发多少字。

## 关键文件

| 文件 | 职责 |
|------|------|
| `chunking.js` | `decode`、`findChapters`、`makeChunks`、`safeCut`、`tailStart`、`isTooLongError` / `isGenericError` / `isBlockedError`、`limitRatio`、`learnCap`、`chunkCharsForCap` 及常量 |
| `continuation.js` | 调用方：`modelKey`、`capEntry`、`modelLimit`、`targetSize`、`sizeDefault`、`syncSize`、`resplitFrom`、`runChunk` 里的切小逻辑 |
| `settings.js` | `DEFAULTS.caps = {}`：`{ 模型名: { cap, ok, learned } }`，存在扩展设置里 |
| `tests/chunking.test.js` | 见文末 |

## 流程 / 调用链

```
选 txt → decode(buffer)
          BOM FF FE / FE FF → UTF-16LE / BE
          否则 UTF-8 宽松解码，数 U+FFFD：
             0 个 / 占比 < 0.0001 / (≤3 个且文本 ≥ 3000 字) → UTF-8
             否则 GB18030 解一遍，替换符 ≤ UTF-8 的 → GB18030，不然仍 UTF-8
开始补档 → newJob
          size = max(MIN_CHUNK, 输入框 || sizeDefault())
          actual = min(size, modelLimit(model))      ← 没记过上限时 modelLimit = Infinity
          makeChunks(text, actual, from)
每段开跑前 → syncSize(next)
          target / model 都没变 → 不动
          否则 actual = min(target, modelLimit(model))；actual ≠ job.size → resplitFrom(next, actual)
runChunk
          body.length > entry.cap（本地预判）→ 切小（不发请求）
          接口报错 → isBlockedError / isTooLongError / isGenericError / 其他 分流
          成功 → entry.ok = max(ok, body.length)
```

## 核心设计（为什么这样做）

### 编码：宽松解码数替换符，不用「严格 UTF-8 失败就 GBK」

网上下载的 UTF-8 txt 常在末尾截掉半个汉字或夹一两个坏字节。严格解码会因为这一个字节把整本
按 GB18030 解成乱码（「绗竴绔」），界面只显示「认出 0 章」，照跑就白花一整轮补档的钱。
所以按替换符数量判断；「≤ 3 个」要求文本 ≥ 3000 字，因为一句短 GBK 按 UTF-8 解也就两三个替换符。
GB18030 几乎什么字节都能映射，两边都很多时（多半不是文本文件）取少的那个。
UTF-8 BOM 由 `TextDecoder('utf-8')` 自己去掉。只认这几种编码，没有 Big5 等。

调用方读进来后统一 `\r\n?` → `\n`，后面所有位置都按这份文本算。

### 认章节：`CHAPTER_RE` + 至少 5 个

`findChapters` 用多行正则匹配**整行**（行首行尾允许空格、Tab、全角空格），三类标题：

| 类别 | 写法 |
|------|------|
| 第 N 章/回/节/卷/集/部/篇/幕 | `第` + 阿拉伯 / 全角数字 / 零〇一二两三…十百千万 + 单位，后面 0–40 个字 |
| 特殊标题 | 序章、序言、楔子、引子、尾声、终章、后记、番外、外传、完本感言、完结感言、作者的话、写在最后、写在后面、上架感言、新书推荐、新书预告，后面 0–40 个字 |
| 英文 | `Chapter` + 空白 + 数字，后面 0–40 个字（不区分大小写） |

每个命中记 `{ pos, title, number, volume, inVolume }`：
- 「第一卷 第三章 标题」一行既写卷又写章：算**一章**，卷号记在 `inVolume`（1.0.0 之前先认行首的「第N卷」，这种书整本一章都认不出）；
- 只有「第N卷/集/部/篇」的行才是卷标题：`volume` 有值、`number` 为 null；
- 全角数字先转半角，汉字章号经 `volume.js` 的 `parseNumber` 换成数字；`Chapter N` 和特殊标题的 `number` 为 null。

**正文开头重写的章名不算新的一章**（1.20.2）：网上下载的 txt 常在每章正文开头把章名再写一两遍
（「第八百章  换丹集会 【第一更！】」下面缩进着「第八百章 换丹集会」，有的中间还夹一行「斗破苍穹  第八百章  换丹集会」）。
不去掉的话《斗破苍穹》1623 章认出 4018 章，按章号截会只截到标题那一行、「最后几章」只有一半、切段落在两行标题之间。
`repeatsPrevious`：紧跟上一个章节标题（上一个是卷标题的不算），中间只有空白或者最多三行「重写标题」的短行（`onlyTitleLines`：
写着同一个章号或章名，去掉它们只剩 `TITLE_LINE_REST = 8` 个字以内），并且章号相同或章名相同（`chapterName`：去章号、去【】（）注、只留文字和数字）——
就跳过这一行。章名相同也算，是因为重写那行的章号偶尔写错（「第一千五百六十八章 搜寻」下面跟着「第一千五百章搜寻」）。
正文里提到「第三章」的句子去掉章号还剩一大截，不会被当成重写行。

**认出来的不到 5 个就当没有章节**（返回空数组）：免得把正文里偶然一句「第三章」当分界。
正文中间的「第三章」（不在行首）和标题后超过 40 字的行都不算。

`NON_STORY_RE` 标出「不是故事正文」的标题（后记、番外、外传、各种感言、作者的话、新书推荐等），
`bookInfo` 和 `tailStart` 用它跳过书末这些内容；尾声、终章、序章、楔子算正文。

### 切段：`makeChunks(text, size, from, firstIdx)`

照搬 AI 大纲的 makeChunks，只记位置不复制文本：

1. 剩下的不超过 `size` → 一段收尾；
2. 否则算均分长度 `even = ceil(剩余 / ceil(剩余 / size))`，目标点 `want = s + even`，硬上限 `hi = s + size`；
3. 在 `(s, hi]` 里找离 `want` 最近的**章节标题位置**；
4. 没有、或者它离段首不到 `even * 0.5` → 退而求其次切在换行处：先找 `want` 之前最后一个换行，
   离段首不到 `even * 0.3` 再找 `hi` 之前最后一个换行，还太近就在 `hi` 硬切（`safeCut`）；
5. 只有空白的段不算一段，但位置照样往后走。

每段 `{ idx, start, end, chars, range, status: 'pending' }`。`range` 是给人看、也写进请求的说明：
段内有标题时为「首个标题 ～ 末个标题」（只有一个就是它本身），没有标题时为「第 X万～Y万 字」。

两个边界的「为什么」：
- **换行离段首太近宁可硬切**：标题后面紧跟一大段不换行的正文时，最近的换行就在标题行末尾，会切出只有标题的几个字一段（1.9.x 修过）；
- **`safeCut` 不切开代理对**：硬切点前一个码元是高代理（0xD800–0xDBFF）就往前挪一位。孤立的半个字符（扩展区生僻字、emoji）发给接口可能被直接 400 拒掉。

### 认不出章节时的退路

- `makeChunks`：没有标题可对齐，全部走「换行 / 硬切」，`range` 按字数写；
- `tailStart`（方式 B）：认不出章节退回最后 `DEFAULT_CHUNK` 字（6 万）；
- `bookInfo`：最后一章正文退回最后 2 万字，文风样本取倒数 8000～3000 字那段；章号 `lastChapterNumber` 为 null（界面提示「续写的章号需要你在排纲时自己定」）；
- `cutAtChapter`：直接报错「这本书没认出章节标题，没法按章截」，调用方按全书算。`cutChoices`：章号报错，百分比和原句截到那一段的末尾。

### 每段字数：「你设的」和「模型放得下的」分开存

- 输入框默认 `DEFAULT_CHUNK = 60000`，最小 `MIN_CHUNK = 5000`。默认填 6 万而不是当前模型能放的：
  输入框是「你想要的」，模型放不下时插件自己按模型切小。
- job 里三样分开存：`target`（你设的）、`size`（剩下的段实际按多少切）、`model`（size 按哪个模型算的）。
  0.12.6 之前切小会连输入框一起改，换了个上限小的模型跑一段，设的字数就永久变小了。
- `syncSize`：每段开跑前，`target` 或 `model` 变了才重算，可能变大也可能变小；
  两样都没变就不动 —— 同一模型上因报太长或 Bad Request 切小的继续用小的，不会每段撑回去再失败一次。
- `resplitFrom(chunk, size)`：从这一段起把没跑的部分按新字数重切，跑完的段不动，
  `clearChunks(hash, chunk.idx)` 删掉这一段及之后的旧结果。新段的 `idx` 从 `chunk.idx` 续编。

### 档案留三成：`chunkCharsForCap`

上限 `cap` 衡量的是一次请求的 body（档案 + 正文），档案越写越长，所以每段正文只能用上限的七成：
`chunkCharsForCap(cap) = max(MIN_CHUNK, floor(max(MIN_CAP, cap) × (1 − ARCHIVE_RESERVE)))`，
`ARCHIVE_RESERVE = 0.3`、`MIN_CAP = 10000`；没记过上限（cap = 0）返回 `DEFAULT_CHUNK`。

### 超长识别：宁可漏认，不可错认

`isTooLongError = TOO_LONG_RE 命中 && NOT_TOO_LONG_RE 不命中`：

- 认：token count、maximum context、context length/window、prompt/input… too long、request/payload… too large、
  too many tokens、token limit、tokens…exceed、`413`、超长、过长、太长、超出…上下文/长度/限制/token 等；
- 排除：rate limit、per min、quota、`max_tokens`、completion/output tokens、频率、限流、配额、`429`
  （这些是限流或输出长度，不是输入太长，误认会把段越切越小还记一个错的上限）。

`isGenericError`：报错按全角冒号 `：` 拆，取最后一段，完整匹配 bad request / payload too large /
request entity too large / response not ok / unknown error occurred / internal server error /
api request failed / 三位数字，或含 `413`。酒馆转发「OpenAI 兼容」接口失败时只回 statusText，
原话只打在酒馆服务器控制台，扩展拿不到。分段请求本来就大，**按「可能太长」切到六成重试，但不记上限**。

`isBlockedError`：PROHIBITED_CONTENT、blockReason / block_reason、SAFETY、RECITATION、BLOCKLIST、SPII、
content filter、「内容…拦截/屏蔽/违规」。和超长、网络错误不同，重试结果一样，要换模型或跳过。

### 按模型学上限：`limitRatio` + `learnCap`

`limitRatio(message)`：从报错里抽 ≥ 1000 的数字（`1,234,567` 或 4–9 位），最大的当「实际用量」；
在 [0.2 × 用量, 用量) 之间的当候选，候选前 40 字或后 12 字有 max / limit / allow / 上限 / 最大 / 最多 / 限制
的优先，取最大的一个除以用量。少于两个数、或没有落在区间内的 → null。

`learnCap(entry, chars, error)`（`entry` 原地改）：

```
chars < LEARN_MIN_REQUEST(50000)          → 不记，返回 0
ratio 读得出  → cap = chars × ratio × 0.9
读不出        → cap = max(chars × 0.6, min(ok, chars × 0.9))
cap = max(LEARN_MIN_CAP(30000), floor(ok × 0.5), floor(cap))
已有 cap      → 只往小里记：cap = min(cap, entry.cap)
entry.learned = true
```

两道防误判的闸照搬 AI 大纲：不到 5 万字的请求被拒不记（小请求被拒多半是别的原因）；
记下的数不低于 3 万、不低于成功过的一半（`ok` 是这个模型成功过的最大 body 长度）。

注意单位：`cap`、`ok`、`chars` 都是 **body 的 JS 字符串长度**（UTF-16 码元），不是 token；
`limitRatio` 读出的是 token 比例，直接乘到字数上。不含系统提示词和预设条目。

### 切小的三条路径（`runChunk`）

| 触发 | 新段长 |
|------|--------|
| 本地预判 `body.length > entry.cap` | `max(MIN_CHUNK, chars − (body − cap) − 200)`；算出来不比原来小或已切满 4 次 → 停下报「切小也放不下」 |
| `isTooLongError` | 记了 cap：`chars − (body − cap) − 200`；没记（不到 5 万）：`chars × 0.6`。再夹在 `[MIN_CHUNK, chars × 0.9]` |
| `isGenericError` 且 `chars ≥ 2 × MIN_CHUNK` | `max(MIN_CHUNK, chars × 0.6)` |

三条共用 `MAX_SHRINKS = 4` 的计数，超了或算出来小于 `MIN_CHUNK` 就停下让人把「每段正文最多」改小。

### 模型名怎么取（`caps` 的键）

`modelKey`：路由 `continueChunk` 选了连接配置 → 配置的 `model`，没有 model 时用「配置 <id>」；
跟随当前连接 → `getChatCompletionModel()`，取不到用「当前连接」。
`caps` 只有补档写入；原作加料（`spice-dialog.js` 的 `spiceCap`）按同一套规则、对 `spice` 路由的模型另取一次键来读，从不写入。

## 数据格式

`extensionSettings[<扩展键>].caps`：

```json
{ "gemini-2.5-pro": { "cap": 72000, "ok": 118000, "learned": true },
  "当前连接": { "cap": 0, "ok": 64000, "learned": false } }
```

`capEntry` 首次访问时建 `{ cap: 0, ok: 0, learned: false }`。`learnCap` 之后调
`saveSettingsDebounced`；`ok` 的更新没有显式保存，跟着下一次设置保存一起落盘。

## 不变量与易错点

- **性能（1.27.2）**：`findChapters` 缓存最近两份文本的结果，每次返回新数组、新对象（调用方改了不影响缓存），切分规则一行没动；续写、加料、参照小说弹窗关闭时调 `forgetChapters()` 放掉整本原文。`decode` 数替换符改成 `indexOf` 循环、超过门槛提前停（判定条件不变，11MB 的 GBK 文件峰值内存 214MB → 97MB）。`cutAt` 去末尾空白用 `trimEnd()`（字符集和 `\s` 一致）。`onlyTitleLines` 先数非空行、超过三行直接返回。这几处的等价性由 `tests/chunking-perf.test.js` 拿原写法对照。

- **`makeChunks` 不丢字、不重复、每段不超过 size**：段与段首尾相接（下一段 start = 上一段 end），覆盖 `[from, len)`。破坏它 = 档案里少一截剧情，且不报错。（`tests/chunking.test.js`「不丢字、不重复、每段不超过上限」）
- **`findChapters` 的 5 个门槛**同时影响补档切段、`bookInfo`、`tailStart`、`cutAtChapter`、`cutChoices`。改门槛或正则，五处一起变。
- **章号里的「万」被直接删掉再解析**（`chapter[2].replace(/万/g, '')`），因为 `parseNumber` 不认「万」。汉字写的万位章号解析出的数不准；阿拉伯数字不受影响。
- **`learnCap` 只往小里记**：一旦被一个错误的报错记小，只有手动清设置里的 `caps` 才能恢复。改闸门数值前想清楚。
- **`isGenericError` 只看全角冒号之后的部分**：`runTask` 抛的错误若改了拼接格式（比如改用半角冒号），这里会认不出。
- **`TOO_LONG_RE` 里的 `\b413\b` 和 `isGenericError` 里的 413 都会命中**：同一条「413」先走超长分支（会记上限），轮不到通用分支。

## 相关单测

- `tests/chunking-perf.test.js`：`findChapters` 缓存、`decode`、`cutAt` 和原写法逐项对照（1.27.2）。

`tests/chunking.test.js`：
- `decode`、「decode：零星坏字节」：长 UTF-8 里一个坏字节仍按 UTF-8；BOM 去掉；GBK 能认出
- `findChapters`：中文 / 全角 / 阿拉伯章号、序章、番外、Chapter；卷标题；不足 5 个、正文中间的、过长的不算
- `tests/chapters-repeat.test.js`（1.20.2）：正文开头重写的章名（带注、标点不同、章号写错、夹带书名行）不算新章；中间有正文、卷标题后、空章照常算；截断、最后几章、切段都按真正的章
- `makeChunks`：短书一段；多种段长下不丢字不重复不超限；尽量切在标题前；段长接近；一章超限时切换行；没换行硬切；从中间开始；空白段；空文本；「硬切的边界」（代理对、标题后紧跟长段）
- `tailStart`、「tailStart：番外不占最后 n 章」
- 「报错识别」：超长、限流 / 配额 / 输出长度不算、通用状态文字、内容拦截
- `limitRatio / learnCap / chunkCharsForCap`：读比例、不到 5 万不记、按比例九折、读不出按六成、3 万与 ok/2 下限、只往小里记、留三成

`continuation.js` 里的 `syncSize` / `resplitFrom` / 切小分支没有单测。

## 改动时要同步

- 使用手册「续写已有小说 → 每段正文最多多少字」「暂停、可疑段与被拦截」。
- `continuation.js` 的 `sizeDefault` 提示文案（写着「默认每段 6 万字」）。
- 改编码规则：导入大纲 `draft-dialog.js` 也调 `decode`。
- 改认章节：`tests/chapters-repeat.test.js`、`tests/cut-book.test.js`、`tests/parser-edges.test.js` 也要跑。改 `modelKey` 的取键规则时，`spice-dialog.js` 的 `spiceCap` 要一起改，否则加料读不到补档记下的上限。
- 想和 AI 大纲扩展保持一致时，对照 NovelReading 仓库 `doc/business/ai_outline.md` 的「超长的书：分段总结」。
