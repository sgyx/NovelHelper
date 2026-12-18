# 当前剧情状态与世界书读写入口

> 类别：book · 更新：2026-12-13 · 状态：已实现

「当前剧情状态」是作品世界书里唯一一条**每章都被整条替换**的常驻条目：记此刻写到哪、人物在哪、谁知道什么。
它常驻（每次请求都发），所以写正文的模型总知道接续点；它会无限变长的话又会冲淡要紧信息，
所以每次定稿都要求模型在字数上限内重写，主动压掉已了结的线索，而不是等超了再处理。

`world-state.js` 同时是插件访问世界书的公共入口：找当前对话绑的是哪本书（`activeBook`）、读写世界书（`readBook` / `worldRequest`）、
防串对话（`assertSameChat`）。几乎每个会写世界书的流程都从这里取函数。

`finalize-draft.js` 是定稿弹窗的草稿存取，草稿是否还能用以剧情状态有没有变为准，所以放在这一篇。

## 关键文件

| 文件 | 职责 |
|------|------|
| `world-state.js` | 剧情状态的提示词（`archiveInstructions`）、回复拆分（`splitArchive` / `normalizeMarks`）、条目格式（`formatState`）、查找与写回（`findState` / `updateState`）；`activeChat` / `activeBook` / `assertSameChat` / `assertNovelBook`；`worldRequest` / `readBook` |
| `constants.js` | `STATE_TITLE = '当前剧情状态'`（`world-state.js` 再导出） |
| `endmark.js` | `END_MARK = '【完】'`、`findMark`（行首优先找分段标记） |
| `finalize.js` | 调用方：`requestState` 发请求、`parseStateReply` 拆回复、`writeFinalize` 写回（归定稿类文档） |
| `archive-tail.js` | 「正文结尾附带剧情状态」：同一套规则的精简版 `tailRule`，回复末尾的【定稿资料】也用 `splitArchive` 拆 |
| `finalize-draft.js` | `DRAFT_KEY`、`readDraft` / `draftUsable` / `saveDraft` / `clearDraft` |
| `settings.js` | `stateLimit`（剧情状态字数上限，默认 `fallback: 1500`，`min: 300`） |

## 流程 / 调用链

```
定稿弹窗「生成更新」/ 自动写作
  finalize.js requestState
    runTask('archive', system = archiveInstructions(stateLimit) [+ batchNote], user = {定稿章节, 旧状态, 定稿正文},
            markers ['【剧情状态】','【本章摘要】'])
  finalize.js parseStateReply
    takeEnd（看有没有【完】）→ splitArchive → marked=false 抛 FORMAT_HINT
    → formatState(chapterName, state) 加上「当前剧情状态｜截至…」首行
  finalize.js writeFinalize
    readBook 重读 → updateState(current, original, content, …)   ← 期间被改过就整次作废
    → worldRequest('edit')
```

章名来自 `chapterFromHeading(正文)`（取前三行里的 `第N章` / `第N卷第N章`，允许 `第 7 章` 带空格、Markdown 标题和加粗），
取不到时调用方用章节卡拼。

## 数据格式

### 条目

```
当前剧情状态｜截至第12章
- 接续点：……
- 林溪：在山门外，左臂伤未愈；不知道师父的真实身份
……
```

- 第一行由 `formatState` 拼：`${STATE_TITLE}｜截至${chapter}`。面板用 `^当前剧情状态｜截至(.+)$` 取章号；
  `formatState` 会去掉模型自己写的 `当前剧情状态…` 标题行和包裹的代码块，正文为空时抛错。
- 新建时（`updateState` 发现没有这条）：`comment: STATE_TITLE, addMemo: true, constant: true, position: 1, preventRecursion: true`，
  并设 `ignoreBudget: true`。已有条目只改 `content`，保留作者调过的位置等设置。
- 写什么不写什么（`archiveInstructions`）：只写此刻的处境 —— 接续点、时间、人物此刻在哪 / 在做什么、伤势、信息差、道具去向、伏笔与未解决事项；
  本章没出场的人物保留最后已知状况。身份、境界、立场、关系、长期目标归人物条目，这里不写（两处各写一份迟早矛盾）。

### 压缩规则（写在提示词里）

全文控制在约 `stateLimit` 字以内。接近上限时：

- **删**：已经了结的线索、不再影响后文的细节；
- **不删**：未解决的伏笔、还没揭开的信息差（谁瞒着谁、谁还不知道什么）、本卷新确立且之后一直起作用的设定变化
  （世界规则、格局、和现实或真实历史不同的地方 —— 收卷时会整理进核心设定的【写作中确立的设定】，见 `doc/book/worldbook_entries.md`）。

### 模型回复格式

```
【剧情状态】
（条目正文）
【本章摘要】
（100 字左右）
【变化依据】
变化｜定稿正文原句
【完】
```

`splitArchive(text)` 的规则：

1. 先 `normalizeMarks`：只对这四个标记 `【剧情状态】【本章摘要】【变化依据】【完】`，去掉行首的 `#`、`*`、`>`、空白和标记后的 `*`、冒号。
   例：`**【剧情状态】**`、`## 【本章摘要】：` 都规范成裸标记。不去的话剧情状态开头会多一行 `**`、摘要以「：」开头写进世界书。
   规则和 `archive-tail.js` 拆【定稿资料】时一致。
2. `【变化依据】` 取最后一处（`findMark(..., { last: true })`），之后的内容是 `basis`，**只在弹窗里核对，不写进世界书**；缺了不算格式错误（0.11.0 之前的预设照常能用）。
3. `【本章摘要】` 取最后一处，`【剧情状态】` 取第一处；`findMark` 优先认行首的标记，行首一个都没有才退回任意位置 ——
   剧情状态里顺带提到「【本章摘要】」不会被从句子中间切开。
4. `marked = 剧情状态或本章摘要至少有一个标记`。两个都没有时，多半是模型没执行任务、在续写正文，调用方必须拦下，不能当剧情状态写进世界书。
5. 只有剧情状态没有摘要：`summary` 为空；只有摘要没有剧情状态：摘要之前的全部内容当剧情状态。

一次定稿多章时 `batchNote` 补一句：状态写到最后一章为止，摘要按章分行 `第N章：摘要`（收卷按章取摘要）。

## 世界书读写入口

- `activeChat(context)`：必须是单人对话（有 `characterId`、`chatId`、角色头像），群聊直接抛错。返回 `{ avatar, chatId }`。
- `activeBook(context)`：书名取 `chatMetadata[METADATA_KEY]`（对话绑定），**没有时退回角色卡自带的世界书**（`character.data.extensions.world`）。
  所以「只能写作品书」的弹窗（本书设置、故事线）要另外检查 `chatMetadata[METADATA_KEY]` 存在 —— 角色卡的书可能是别人的。
- `assertSameChat(expected, context)`：书名、头像、对话 id 任一变了就抛错。所有「发请求 → 等 → 写回」的流程都要在写回前再调一次。
- `assertNovelBook(book)`：书里有 `通用正文写作规范` 条目 → 判定为跨书共用的写作规范书，拒绝当作品书用。
- `findState(book)`：先 `assertNovelBook`，再按 `comment.trim() === STATE_TITLE` 找；**同名多于一条直接抛错**。
- `updateState(book, originalEntry, content, createEntry, syncOriginal)`：用 `JSON.stringify` 比较「现在的条目」和「生成时读到的条目」，
  不一样就抛「已被其他操作更新」—— 定稿写回整次作废，不会出现条目写了、状态没写的半截状态。
- `worldRequest(context, action, body)`：POST `/api/worldinfo/${action}`，`cache: 'no-store'`。
  `list` 返回 404 时（酒馆 1.15.0 之前没有这个接口）改读 `/api/settings/get` 的 `world_names`，拼成 `[{ file_id, name }]` 同样的形状；
  两头都拿不到才报「酒馆版本可能太旧」。其他错误按 `ACTION_FAILED` 写清是哪种操作 + HTTP 状态码。
- `readBook(context, name)`：`entries` 不是对象就报错；**条目为空时再 `list` 一次确认这本书真的存在** —— 酒馆读不存在的书也返回空书。

## 定稿草稿（`finalize-draft.js`）

- 存在对话元数据的单独键 `DRAFT_KEY = 'novel_writing_workflow_finalize_draft'`，不放进本卷数据（`VOLUME_KEY`）：
  回退、重写会整份复制或改写本卷数据，草稿不该跟着走。存元数据而不是内存：手机刷新、切后台被杀都会丢内存，元数据跟着对话文件在服务器上。
- `readDraft`：必须是对象且 `manuscript` 是非空字符串。
- `draftUsable(draft, book, oldState)`：同一本书 **且** 生成草稿时的旧剧情状态与现在的逐字相同。期间定稿过别的章、恢复过历史版本、回退过，
  旧状态就变了，草稿里的新状态是在过期基础上算的，不能用。
- 写回成功后 `finalize.js` 的 `writeFinalize` 把清草稿、本卷数据、隐藏旧版本和旧章（`markMessagesHidden`）全部先改内存，最后只 `saveChat` 一次（1.27.2；以前进度一次、每段隐藏各一次）。到保存之前都是同步代码，对话不会被切走；保存失败只记进报告，不再抛错。
  `clearDraft` 目前只有单测在调。

## 不变量与易错点

1. **首行 `当前剧情状态｜截至…` 的写法**是面板和别处取章号的依据，`formatState` 和面板正则要一起改。
2. **`marked` 检查不能拆**：没有标记的回复写进去，等于把一段正文当剧情状态常驻发送。
3. **`normalizeMarks` 只认四个标记**：正文里别的 `【…】` 不动；加新标记时这里和 `archive-tail.js` 的同名规则都要加。
4. **`updateState` 的冲突检测比较的是整条条目对象**：调用方必须传生成那一刻读到的原条目（`original`），不是写回前重读的。
5. **剧情状态和人物条目的分工**写在 `archiveInstructions`、`LORE_INSTRUCTIONS`、`tailRule`、`CLOSE_THREADS_INSTRUCTIONS` 几处提示词里，
   改一处的口径要同步其他几处。
6. **`activeBook` 会退回角色卡世界书**：需要「必须是作品书」的地方不能只看它返回非空。

## 相关单测

- `tests/markers.test.js`「加粗、标题样式的标记」：`splitArchive` 去掉标记两边的 `**`、`#`、冒号；`【剧情状态】：` 同一行接内容。
- `tests/parser-edges.test.js`「按标记拆模型回复：只认行首的标记」：`findMark` 行首优先；定稿时剧情状态里提到【本章摘要】不切开。
- `tests/world-request.test.js`：新酒馆用 `/list`；老酒馆 404 改用 `world_names`；两头都失败提示更新；其他错误不兜底；报错写清操作。
- `tests/chatname-draft.test.js`「finalize-draft」：`readDraft` 只认有正文的草稿；`draftUsable` 同书且状态未变；保存与清除。

## 改动时要同步

- 改剧情状态的规则或格式：`archive-tail.js` 的 `tailRule`（精简版）、`prompt-dialog.js`（把 `archiveInstructions` 展示给作者）、
  `docs/使用手册.md`「定稿归档」「正文结尾附带剧情状态」。
- 改 `stateLimit` 的含义或默认值：`settings.js` 的说明文字。
