# 规划提示词（输入框上方的分阶段模板）

> 类别：planning · 更新：2026-12-16 · 状态：已实现（0.12.4 加入，之后陆续加了导入大纲、借设定、现成世界书三套；1.19.0 的改走向一套在 1.21.0 换成改写原作）

输入框上方「规划提示词」按钮点开是一套分阶段的模板，选一个就填进输入框，**不自动发送**：作者要在发出去之前改措辞、填空位。
为什么分阶段、每段只问一件事：一条消息里同时要定位、世界观、人物、全部分卷，模型每样都写得浅，
而且最先冒出来的往往是最常见的套路。模板只写通用的问法（要几个方案、先点破套路、每卷固定字段、要因果），
具体题材和情节一律留空让作者填，**不按题材分版本**（作者的想法很杂，按题材预设反而框住它）。

这些模板是给**聊天里的主模型**看的普通消息，不是插件后台任务的 system 提示词；后台任务（整理进总纲等）的提示词在 `planning.js`，见 `doc/planning/planning.md`。

## 关键文件

| 文件 | 职责 |
|------|------|
| `plan-prompts.js` | 全部模板文本、`PLAN_PROMPT_SETS`、`promptSetFor(volume)`、`firstBlank(text)` |
| `index.js` | `refreshStatus` 里 `chips?.setPromptSet(PLAN_PROMPT_SETS[promptSetFor(volume)] ?? null)`；`planPrompt: item => insertMain(item.text, { cursorAt: firstBlank(item.text) })` |
| `panel.js` | `setPromptSet` / `openPrompts`：渲染菜单（标题、hint、带序号的阶段按钮）；`prompts.button.hidden = !promptSet || Boolean(autoText)`（自动写本卷运行时藏起来） |
| `continuation.js`、`draft-dialog.js` | 借设定「填进输入框」、改写原作「存进对话」/ 导入原作大纲后也用 `firstBlank` 定位光标（`adaptMessage` 的【想怎么改】） |

## 流程 / 调用链

```
refreshStatus
  volume = readVolume(context)
  chips.setPromptSet(PLAN_PROMPT_SETS[promptSetFor(volume)] ?? null)
     ← 不跟「是否小说相关对话」走：开书讨论发生在建世界书之前，那时对话还认不出，却正是最需要模板的时候
点「规划提示词」→ 选一个阶段
  insertMain(item.text, { cursorAt: firstBlank(item.text) })
     输入框里已经有完全相同的文字 → 提示「已经有这条指令了」，不重复插
     否则接在已有文字后面，光标放到第一个空位标题的下一行
```

## 数据格式

### `PLAN_PROMPT_SETS`

每套是 `{ title, hint, items: [{ key, label, desc, text, withBookRules? }] }`。`withBookRules`（1.25.0，只有定文风那套的两条有）：`index.js` 的 `planPrompt` 插入前调 `voice-dialog.js` 的 `voiceRulesNote`，在模板末尾附上本书现在的正文要求和文风。

| key | title | 阶段（按顺序） |
|-----|-------|---------------|
| `newbook` | 开书规划 | `pitch` 定位与卖点 → `rules` 世界规则与代价 → `cast` 主要人物 → `skeleton` 全书骨架与分卷 → `critique` 挑刺自检 → `digest` 定案汇总 |
| `extend` | 规划后续卷 | `stock` 盘点 → `directions` 三个方向 → `volumes` 细化分卷 → `check` 自检与定案 |
| `draft` | 导入大纲 | `draftReview` 通读挑刺 → `draftVolumes` 分卷 → `draftSpice` 加料 → `draftEdit` 改一处 → `draftFill` 补齐缺项 |
| `worldbook` | 现成世界书开书 | `wbPitch` 故事方向 → `wbCast` 人物安排 → `skeleton` → `critique` → `digest`（`WB_DIGEST`） |
| `borrow` | 借设定开书 | `reshape` 设定改造 → `pitch`（`BORROW_PITCH`）→ `cast` → `skeleton` → `critique` → `digest`（`BORROW_DIGEST`） |
| `voice` | 定文风（1.25.0，文风对话） | `wants` 说想要什么 → `read` 读参照 → `try` 试写对比（`withBookRules`）→ `tune` 专项调整（`withBookRules`）→ `merge` 融合外部说明 → `contrast` 对照正文（1.26.0，校准对话用，`withBookRules`；`voice-dialog.js` 的 `calibrationDraft` 也把它接在校准对话第一条消息末尾）→ `summary` 文风小结。顺序只是建议，可以跳过、反复用 |
| `adapt` | 改写原作 | `adaptRetell` 复述原作 → `adaptIdea` 想怎么改 → `adaptTriage` 原作逐段过 → `adaptVolumes` 新的分卷 → `adaptCheck` 自检 |

`worldbook` / `borrow` 复用 `newbook` 的条目（`pick(key)`），只替换个别阶段。

### `promptSetFor(volume)`：当前对话用哪一套

按顺序判断（`volume` 是 `readVolume` 的结果）：

1. `volume` 为空 → `null`；有 `styleChat`（文风对话，1.25.0）→ `voice`。要排在最前：文风对话的 role 也是 discussion，没有卷号和别的字段，不先判就落到最后的 `newbook`；
2. 有卷号（`volume.volume != null`）或有章节卡 → `null`（卷对话用开卷排纲、写本章；重写副本也算）。轻量模式的段对话有卷号，所以也是 `null`；
3. 有 `continuation`（规划讨论、续写讨论、改写原作保留了前面一段且已建书的讨论）→ `extend`。1.19～1.20 改走向建的书（`kind: 'fork'`）也落在这里；
4. 有 `borrowed` → `borrow`（建了世界书之后也还是它）；
5. `fromBook` 且 `role !== 'discussion'`（现成世界书开书、还没建书）→ `worldbook`；建好后回到 `newbook`；
6. 有 `draft.adapt`（改写原作的底稿，1.21.0）且还没建书（`role` 不是 `discussion`）→ `adapt`；必须在下一条之前判，改写的底稿也是 `draft`；
7. 有 `draft` → `draft`；
8. 其余（包括什么小说数据都没有的新对话）→ `newbook`。

改写原作这套只在建书之前给：从头改写的书建好后没有 `continuation`，和普通导入大纲的书一样落到下一条的 `draft` 套；保留了原作前面一段的有 `continuation`，是 `extend` 套。

### 共用片段（常量）

- `ASK`：有会明显改变方案的关键问题（最多 5 个）先只提问；信息够了就直接给，不要为了提问而提问。用在 pitch、rules、stock、directions、各导入大纲阶段等。
- `CLICHE`：先用一行写出「这类故事最常见、最套路的写法」，后面的方案都要避开或说明在哪里反着用。比单说「要新颖」管用。
- `VOLUME_FIELDS`：每卷固定栏目，**标题必须单独一行「## 第N卷：卷名」**（整理进总纲、收卷修订都靠它按卷切分，见 `doc/planning/outline_patch.md`）。栏目：
  `目标｜主线｜阻力｜看点｜支线｜人物｜伏笔｜写法｜钩子`；冲突为主、节奏紧凑的书再加 `升级｜反转｜高潮`；按单元组织的书再加 `单元｜`。
  原来的「压力 / 升级 / 反转 / 高潮」是按打怪升级设计的，写言情会被逼着造反派，所以通用栏目只问「发生什么、读者看什么、哪些线走到哪」；「支线」单列，不然配角戏在总纲这一层就没了。
- `CAUSAL`：卷与卷之间要「因为……所以……」，不要「然后……」。
- `NO_PROSE`：不要写正文，也不要逐章展开（逐章大纲开卷时再排）。
- `BLANKS`：`【我的想法】`、`【必须保留】`、`【不想要】` 三个空位。
- `DIGEST_FORMAT`：开书定案汇总的分节——【定位】【本书定位】（核心看点｜节奏｜结构）【写作要求】（排纲要求 / 正文要求）【世界规则】【主要人物】【人物戏份】【地点与组织】【全书主线】【信息差】【分卷】【未定】。
  【本书定位】【写作要求】新建世界书时写进本书设置（`book-rules.js`），【人物戏份】进总纲、不进人物条目（免得写前面的卷时提前泄露）。分卷要求「按讨论时的栏目写全，不要压缩」。

### 各阶段要点

**开书规划（newbook）**
- `pitch`：3 个明显不同的定位方案（一句话卖点、核心看点、节奏和结构、和同类书的不同、能撑多长、最大风险），最后推荐。空位【题材与卖点】。
- `rules`：只设计影响剧情的规则（核心规则、代价与限制、铁律、矛盾来源、成长路径、留白）；以人物关系为主的书不硬造力量体系。
- `cast`：主要人物 ≤ 6 个，想要 vs 需要、缺陷、关系张力、全书变化、戏份、辨识度；阻力人物要有自己的目的。
- `skeleton`：全书主线 + `VOLUME_FIELDS` + `CAUSAL` + `NO_PROSE`。
- `critique`：编辑和老读者眼光找最弱 3 处，**按定下的节奏衡量**（舒缓的书推进慢不算问题），不推翻作者明确定下的部分。空位【我特别担心的地方】。
- `digest`：点「新建小说世界书」之前用；以作者最后确认的为准；作者贴进来的整份资料也算定案，保留原措辞。

**规划后续卷（extend）**
- `stock`：盘点没回收的伏笔、没走完的人物线和支线、对读者的承诺、可回归的退役人物、用过的桥段、主角实力位置；以世界书为准不凭印象。空位只有【我的想法】。
- `directions`：3 个明显不同的后续走向（接住 / 放弃哪些伏笔、新阻力、预计几卷、风险）+ 推荐。
- `volumes`（细化分卷）：已写的卷不改，卷号接着排；总纲里已有未写的卷按讨论改写，不要新旧两套并存。下一卷是粗纲时「下一步」提示用的就是它（见 `doc/planning/planning.md` 的 `outlineVolumeRough`）。
- `check`（自检与定案）：点「整理进总纲」之前用；查冲突、推翻没替代、膨胀、重复、伏笔、断线，再输出【后续主线】【分卷】【新人物与回归人物】【未定】。

**改写原作（adapt，1.21.0）**——底稿是原作的大纲，插件附在每次请求里（`draftInjection` 的【原作大纲】），讨论从「原作是这样，我想改成那样」开始。
不让作者先选「从头改还是从中间改」「跟着原作走还是原创」：前者在 `adaptIdea` 里由 AI 问清楚，后者照借设定「逐项标保留 / 改造 / 删除」的做法逐节过一遍底稿，跟着走多少自然就定了
（方案见 `doc/continuation/adapt_redesign.md`）。空位用 `ADAPT_BLANKS`：【想怎么改】【必须保留】【不想要】，光标停在【想怎么改】下面（`adapt.js` 里另有一份同名常量给第一条消息用）。
- `adaptRetell`（复述原作）：先别谈怎么改，复述主线阶段、主要人物与关系变化、关键转折和伏笔，看不清的地方单独问。免得在误解上改。
- `adaptIdea`（想怎么改）：`ASK`，问题里**一定包括从头改写还是保留原作前面一段原文、从第几章之后改**；信息够了给 2～3 种改法（从哪不一样、人物怎么变、原作后面哪些照样 / 不再 / 换样子发生、结局）。
- `adaptTriage`（原作逐段过）：按底稿逐节每个情节标保留（说明为什么照样发生）/ 改造 / 删除 / 新增；保留的前面一段不用逐项过，写清保留到哪一章；接不上和伏笔收不了的单独指出。空位用 `BLANKS`。
- `adaptVolumes`（新的分卷）：`VOLUME_FIELDS`；保留了原作前面一段的**只排改写部分，卷号从「第一卷」编起**（建书后 `continuation.lastVolume: 0`，开卷卷号是 1，两边要对上）；
  每卷第一行「对应原作｜…；全新的写「原创」」；**保留的情节也要写出来，不许写「同原作」**（写正文时看不到原作大纲）。
- `adaptCheck`（自检）：查和保留部分 / 原作设定的冲突、保留项的前提、原作伏笔的去向、删掉后断的线、推翻没替代；
  **最后一行写清从头改写还是保留到第几章**：新建世界书时 `ADAPT_BUILD_NOTE` 让模型据此返回 `keep`（`doc/book/newbook.md`）。点「新建小说世界书」之前用。

**导入大纲（draft）**——底稿插件已经附在每次请求里，不用再贴；改完不用整理定案，新建世界书时插件按节把修改落到底稿上（`draft.js`），没提到的节逐字保留。
- `draftReview`：只提问题不重写；每条写在哪一节（用底稿标题）、问题、为什么出戏、具体改法。
- `draftVolumes`（分卷）：底稿只有设定和时间线时用。切点落在底稿已有节点上、相邻卷首尾相接「不漏不重」；卷里引用底稿不照抄；每卷第一行「范围｜对应底稿哪一段」；
  没说写细到哪一卷就**前三卷栏目写全，后面的卷只写范围、目标、主线、钩子，其余「待细化」**——这正是 `outlineVolumeRough` 识别的写法。
  不分卷的总纲后面处处吃亏：开卷排纲找不到本卷计划，收卷、规划只能整份重写。
- `draftSpice`（加料）：先给 2～3 种加法（放在哪几卷、怎么接上、挤掉什么）让作者挑，选定后**涉及的卷整卷写出、原句逐字保留**，没涉及的卷不输出。整卷写出是为了建书时能按节替换。
- `draftEdit`（改一处）：只给改动的节的完整新内容，连带要改的节一起给并说明原因；空位【要改的地方】在末尾。
- `draftFill`（补齐缺项）：查本书定位、写作要求（排纲 / 正文）、每卷支线和写法、信息差；还没分卷就只说「先分卷」。

**现成世界书开书（worldbook）**——设定插件已附在请求里（`wb-check.js` 的 `discussionContext`）。
- `wbPitch`：在现成设定上给 3 个故事方向，要说明用到原书哪些设定和人物、需要新加什么、哪里和原书设定容易打架。
- `wbCast`：原书人物在本书里的位置（主要 / 配角 / 暂不出场）、新加人物、对原书人物设定的改动。
- `WB_DIGEST`：只整理故事计划和改动，原书设定不重抄。

**借设定开书（borrow）**
- `reshape`（设定改造）：按新题材逐项标「保留 / 改造 / 删除」，新增、连锁影响，最后写出完整新设定（不许写「同原作」）。可以反复用。空位【新的题材与风格】。
- `BORROW_PITCH`：在 `pitch` 上替换开头一句，要求定位和原作至少两样不同。
- `BORROW_DIGEST`：在 `DIGEST_FORMAT` 上把【世界规则】扩成「含核心机制、体系、代价」，加【从原作删掉的】，【未定】只出现一次。

### `firstBlank(text)`

匹配第一个 `\n【(题材与卖点|新的题材与风格|想怎么改|我的想法|我特别担心的地方|要改的地方|想要的感觉|这次要它哪方面|场面|要调的方面|贴进来的文风说明|我自己读着不舒服的地方)】(\n|$)`，返回其后的位置；没有返回 `null`。
空位后面不能接说明文字（「【场面】（不填就……）」认不出）：说明放在上一行。
新加空位标题时要加进这个正则，否则光标不会停到那里。`BLANKS` 里的【必须保留】【不想要】不在列表里（光标停在【我的想法】下面）。

## 不变量与易错点

- **「## 第N卷：卷名」是硬约定**：`VOLUME_FIELDS`（`skeleton`、`volumes`、`adaptVolumes` 等都用它）、`DIGEST_FORMAT`【分卷】、`check`【分卷】、`WB_DIGEST`【分卷】都要求这种写法。改模板措辞时别丢，丢了以后总纲切不开，收卷、规划都退回整份重写。
  `tests/draft.test.js` 断言 `draftVolumes` 含「## 第N卷：卷名」且写出来的总纲能被 `splitOutline` 切开。
- **`join` 里的空字符串是有意的空行**（隔开说明和空位），不能 `filter(Boolean)`。
- **定案汇总的【未定】只能出现一次**：`BORROW_DIGEST` 用正则把 `DIGEST_FORMAT` 末尾的【未定】去掉再自己加；测试「定案汇总带本书定位……【未定】只出现一次」守着。
- **不再出现打怪升级专用的说法**：测试断言全部模板里没有「对手太弱 / 爽点间隔太长 / 主要对手」，`skeleton` 里没有「压力｜」。
- **`skeleton` 的 `desc` 文案过时**：仍写着「每卷固定字段（目标/压力/升级/反转/高潮/钩子）」，而 `VOLUME_FIELDS` 已经没有「压力」、升级等只给冲突为主的书。`desc` 是用户在菜单里看到的说明，没有测试守着。
- **卷对话不给模板**：`promptSetFor` 先判卷号和章节卡，重写副本等卷对话即使带着别的字段也返回 `null`。
- **「文风小结」模板里写着成对标记 `【文风小结】` / `【文风小结完】`**（告诉模型格式）：`voice.js` 的 `latestSummary` 跳过作者自己的消息，模板本身才不会被当成小结。改标记要连 `VOICE_START` / `VOICE_END` 一起改。
- **`adaptCheck` 最后一行和建书的 keep 是一对**：改了「保留到第几章」的说法，要对照 `adapt.js` 的 `ADAPT_BUILD_NOTE` 看模型还认不认得出。

## 相关单测

- `tests/book-rules.test.js`「规划提示词对各类书都成立」：`skeleton` 有支线、写法栏，冲突几栏只给冲突为主的书，没有「压力｜」；不出现打怪专用说法；`newbook` / `borrow` 定案汇总的必备分节和【未定】唯一。
- `tests/draft.test.js`「讨论时」：导入了底稿的对话用 `draft` 套、有卷号时为 `null`；`draftEdit` 光标停在末尾；`draft` 套的五个 key 和顺序；`draftVolumes` 的要求与能被切开；`draftSpice` 的要求。
- `tests/wb-check.test.js`「建书前用『现成世界书开书』那套规划提示词，建好后回到普通开书讨论」：`promptSetFor` 的 `fromBook` 分支和 `worldbook` 套的 key 顺序。
- `tests/adapt.test.js`「改写的底稿在别处怎么认」：`promptSetFor` 的 `adapt` 分支（普通导入大纲仍是 `draft`、建书后有 `continuation` 是 `extend`）、`adapt` 套五个 key 与顺序、`adaptIdea` 问保留前面一段、`adaptVolumes` 的「## 第N卷：卷名」与从第一卷编起、【想怎么改】能被 `firstBlank` 认出。
- `tests/cut-book.test.js`「续写讨论的规划提示词」：续写讨论用 `extend`、卷对话不给。
- `tests/plan-prompts.test.js`「定文风那一套」：文风对话给 `voice`、各空位能被 `firstBlank` 认出、只有试写、专项调整、对照正文带 `withBookRules`、小结模板的成对标记能被 `summaryIn` 认出。
- `extend` 套没有专门的单测。

## 改动时要同步

- `docs/使用手册.md`「规划提示词」一节列了各套阶段名（改写原作的五步另在「改写原作」的「在对话里定怎么改」一节）。注意它对「导入大纲」只写了「通读挑刺 → 改一处 → 补齐缺项」，代码里是五步（多了分卷、加料），「导入已有大纲」一节另有说明。
- `dialogs.js` 的 `showGuideDialog`：「开书讨论」「用现成世界书开书」两处提到规划提示词。
- `index.js` 里 `openPlanNext` 的提示「用『细化分卷』把它写全」和 `computeNext`「细化第N卷」的描述引用了 `extend` 套的阶段名，改 label 要同步。
- 定案汇总模板只是聊天里的一条消息，插件不按它的分节名解析；「新建小说世界书」第一步整理定案是 `newbook.js` 另发的后台任务（输出【定案】【未定】）。
  改模板分节时，对照 `newbook.js` / `book-workflow.js` 的建书提示词，保持两边的分节说法一致（例如【本书定位】【写作要求】【人物戏份】的去向）。
