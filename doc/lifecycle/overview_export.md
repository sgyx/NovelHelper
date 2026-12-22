# 只读总览与导出本卷 txt

> 类别：lifecycle · 更新：2026-12-13 · 状态：已实现

两个**只读**功能，都不改对话、不改世界书：

- **总览**：写作途中想核对前情时，大纲在「本卷大纲」（编辑用，有保存按钮）、剧情状态要进定稿弹窗展开看、
  人物条目和总纲要去世界书编辑器、本章摘要根本没地方看，得在几个地方来回切（`overview-data.js` 开头注释）。
  总览把这些集中到一个弹窗里，**没有保存按钮**，免得想核对前情时误把大纲改掉。
- **导出本卷 txt**：把当前卷对话里写的正文按章号排好，导出成一个 UTF-8 txt，用浏览器直接下载。

## 关键文件

| 文件 | 职责 |
|------|------|
| `overview-data.js` | 纯逻辑：`chapterRows`（本卷各章一行）、`bookParts`（世界书拆块）、`pickVolumeChats`（各卷现在算数的卷对话） |
| `overview.js` | 总览弹窗 `showOverviewDialog`：「本卷 / 全书」两页、可折叠块、`loadVolumeChats` 读全部对话元数据 |
| `volume-export.js` | 纯逻辑：`pickChapters`、`chapterBody`、`buildVolumeText`、`missingNumbers`、`exportFileName` |
| `export-dialog.js` | 导出弹窗 `showExportDialog`：取消息、勾「只导出已定稿」、改文件名、`download`（Blob + `<a download>`） |
| `index.js` | `openOverview`（`overviewOpen` 防重入）、`openExport`（`selectedNovel` 取书名） |
| `textfilter.js` | `messageText`：按「页面上看到的正文」取文字（过正则、去思考、去附带的定稿资料） |
| `volume.js` | `leadingChapter`、`parseOutline`、`isDiscarded`、`nextCard`、`readVolume`、`VOLUME_KEY` |

## 流程 / 调用链

### 总览

```
输入框上方「总览」/ 面板「总览」→ openOverview → showOverviewDialog({ getContext })
  activeBook(context) 为空 → 报「这个对话还没有作品世界书」
  book = readBook ; parts = bookParts(book) ; volume = readVolume(context)
  「本卷」页：
     卷对话（非讨论且有章节卡）→ volumeHeading + 本卷目标 + chapterTable(volume)
     否则 → 一句说明（讨论对话 / 还没保存本卷大纲）
     当前剧情状态（全文）、人物与设定条目 loreList(parts.lore)
  「全书」页：
     全书总纲（去掉 OUTLINE_PREFIX）、前情提要
     各卷：先按 parts.reviews（卷回顾）列出已收卷的卷
     [读取各卷逐章大纲] → loadVolumeChats
          listCharacterChats(metadata)：POST /api/characters/chats { avatar_url, metadata: true }，
            一个都没带 chat_metadata（TauriTavern）→ 逐个读文件头补上
          补完仍一个都没有（全是空对话）→ null
          pickVolumeChats(chats, 书名, bookRegistry(context, 书名))
       → renderVolumes(found)：卷号 = 卷回顾卷号 ∪ 找到的卷对话卷号；
         每卷：卷回顾 + 来自哪个对话的逐章大纲（另有几个旧版对话、是否只剩旧版）
         当前卷默认展开
```

### 导出本卷 txt

```
面板底部「备份与导出」→ 选「导出本卷 txt」→ openExport → selectedNovel() → showExportDialog({ getContext, notice, target })
  messages = chat 中 !is_user && !isDiscarded 的消息 → { index, text: messageText(context, message) }
  all = pickChapters(messages)
  「只导出已定稿的章」：只有存在 number > archivedThrough 的章时才可勾
  render：章数、起止、约多少字（countChars）、缺章提示、各章明细（版本数、已定稿/未定稿）
          文件名没被手改过就跟着重算 exportFileName
  [下载 txt] 再清一遍文件名非法字符，补 .txt → download(buildVolumeText(chapters), name)
```

## 核心设计（为什么这样做）

### 总览

- **本卷各章一行**（`chapterRows`）：已定稿且有摘要的显示定稿时存的本章摘要（`textKind: 'summary'`）；没定稿的、
  或早期版本定稿没有摘要的，退回显示必达（`textKind: 'must'`），免得那一行是空的。`current` = `nextCard(volume)`
  那张卡（界面标「▶ 下一章」）。已定稿的行**不变灰**：总览里已定稿的摘要正是要看的内容。
- **世界书拆块**（`bookParts`）：总纲、前情提要、剧情状态、各卷回顾单独成块；「其余条目」里包括常驻的核心设定和
  已退役的人物，各自标状态。不列的：剧情状态 / 总纲 / 前情提要 / `〔快照信息〕` 这几个固定标题、本书设置
  （`isRulesTitle`）、故事线（`isThreadsTitle`）、卷回顾（`REVIEW_TITLE_RE`）、key 里带 `OUTLINE_KEY` 的条目、空标题条目。
- **条目状态**（`entryStatus`，按此优先级）：`disable` → 已停用；有 `FULL_CONTENT_FIELD` → 已缩成一行；
  `constant` → 常驻；否则在用。排序按 `STATUS_ORDER = { 常驻: 0, 在用: 1, 已缩成一行: 2, 已停用: 3 }`，
  同状态按标题 `localeCompare(..., 'zh')`。缩成一行的条目连原文一起给出，方便判断要不要让这个人回归。
- **卷回顾只取未停用的**，卷号由 `volumeNumberIn(标题)` 解析，解析不出的丢掉，按卷号升序。
- **各卷逐章大纲要读别的对话**：章节卡存在各自卷对话的元数据里，只能把这个角色的全部对话（带元数据）读一遍，
  所以做成按钮按需读取，不在打开弹窗时自动读。
- **同一卷有多个对话时挑哪个**（`pickVolumeChats`）：同一卷可能有回退前的旧版、被重写合并作废的旧版、放弃的重写、
  开了两次的。先过滤：`chat_metadata.world_info === 书名`、有 `VOLUME_KEY`、不是讨论对话、有整数卷号、有章节卡。
  标 `stale` 的：`rolledBack`、`rewrite.abandoned`、`supersededBy(registry, volume)` 命中。有非 stale 的只在非 stale
  里挑，否则才用 stale 的（`onlyStale: true`）；挑定稿最多（`archivedThrough` 大）、再比 `last_mes` 最近。其余只计数（`others`）。
  - 由 `world_info === 书名` 这一条推出：还没合并的重写对话绑的是工作副本（`书名·重写第k卷`），不会被列出；
    合并后重写对话重新绑回主书，就会参与挑选。
  - 对话 id 取 `file_id`，没有则取 `file_name` 去掉 `.jsonl`。

### 导出

- **每章取最后一版**（`pickChapters`）：同一章出现多次（初稿、按审稿意见改过的、压缩扩写过的）取**最后一次**——
  定稿时取的也是最后一版。前面的版本定稿时会被隐藏，但隐藏的消息照样在对话里，所以这里**不看隐藏与否**，
  只排除作废消息（`isDiscarded`，不建分支回退留下的旧章：新写到第 7 章时，旧的第 8～10 章还留在对话里）。
- **排纲回复不算正文**：它的开头也可能是「第1章」，`parseOutline(text).cards.length > 0` 的跳过。
- **只认开头是章号的回复**：`leadingChapter(text) === null` 的跳过；正文第一行没写章号标题的章会被当成「缺章」。回写正文指令的回复在 `messageText` 里已经整理过（1.22.1 `chapterReplyText`：去掉标题前的预设前缀、没标题按指令补），所以这类缺章只剩不是插件指令写出来的回复。
- **文字按页面上看到的正文取**（`messageText`）：过酒馆正则、去思考、去掉附带的【定稿资料】，和定稿、字数统计
  用的是同一份。
- **单章清理**（`chapterBody`）：从第一行能认出章号的那一行开始（前面混进来的状态栏丢掉，找不到就从第一行）；
  标题去掉开头的 `#` 和所有 `**`；正文每行去行尾空白；末尾由 `-—=_*~·` 组成、≥ 3 个字符的分隔线（可连续多行）去掉；
  三个以上换行压成两个。只有标题时只返回标题。
- **章与章之间空两行**（`buildVolumeText` 用 `\n\n\n` 连接，结尾一个 `\n`）：阅读器按「第N章」分章时不会把上一章的
  尾巴算进下一章。
- **下载走浏览器，不走酒馆服务器**：文件直接存到这台设备的下载目录。UTF-8 **不加 BOM**：常见阅读器都能认，加了
  BOM 有些软件会把它当成第一个字显示。`URL.revokeObjectURL` 延迟 1 秒。
- **文件名**（`exportFileName`）：`书名 第N卷（第a-b章）.txt`；只有一章时 `（第a章）`；书名为空用「小说」；卷号不是
  正整数就不写卷号。`\ / : * ? " < > |` 和控制字符换成 `_`（Windows 不允许）。书名是作品世界书的名字（`target.name`）。
  用户在弹窗里改过文件名后，勾选框变化不再覆盖它。

## 数据格式

`chapterRows` 每行：

```js
{ number, title, done, current, words: cardWords(card), text, textKind: 'summary' | 'must' }
```

`bookParts` 返回：

```js
{ outline, recap, state,                         // 字符串，outline 已去 OUTLINE_PREFIX，均 trim
  reviews: [{ volume, title, content }],
  lore: [{ title, status, keys /* 去掉 OUTLINE_KEY */, content, full /* FULL_CONTENT_FIELD 原文或 '' */ }] }
```

`pickVolumeChats` 返回（按卷号升序）：

```js
[{ number, chat /* 对话 id */, volume /* readVolume 结果 */, onlyStale, others }]
```

`pickChapters` 返回（按章号升序）：

```js
[{ number, index /* 最后一版的消息下标 */, text, versions /* 出现次数 */ }]
```

`missingNumbers(chapters)`：从第一章到最后一章之间缺的章号；少于 2 章时返回空数组。

导出 txt 样例：

```
第1章 风起

正文……


第2章 夜行

正文……
```

## 不变量与易错点

- 两个弹窗都必须保持只读：总览没有保存按钮是刻意的；导出只读 `context.chat` 和卷数据。
- 导出的过滤条件是「非用户 + 非作废」，**不能**加上 `!is_system`：定稿隐藏的旧章节也要导出
  （`textfilter.js` 的 `latestChapterReply` 会跳过隐藏消息，导出不能复用它）。
- 新增一种「不算正文、但开头可能是第N章」的回复时，要在 `pickChapters` 里同样排除（现在只排除排纲回复）。
- `exportFileName` 和下载前的二次清理用的是同一个非法字符正则，改一处要改两处（`volume-export.js`、`export-dialog.js`）。
- `bookParts` 的排除列表和状态判断依赖 `REVIEW_TITLE_RE`、`isRulesTitle`、`isThreadsTitle`、`FULL_CONTENT_FIELD`、
  `OUTLINE_KEY`，这些格式变了总览会静默多列或漏列条目。
- `pickVolumeChats` 的 stale 判断要和 `index.js` 的 `blockedReason`（回退过、放弃的重写、被合并作废）保持一致。

## 相关单测

- `tests/overview-export.test.js`：`chapterRows`（摘要优先、退回必达、当前章）、`bookParts`（分块、空书）、
  `pickVolumeChats`（挑定稿最多/最近、stale 只在没别的时选、非数组）、`pickChapters`（取最后一版、版本数、排除排纲回复）、
  `chapterBody` / `buildVolumeText`、`missingNumbers` / `exportFileName`。
- 弹窗部分（`overview.js`、`export-dialog.js`）没有单测。

## 改动时要同步

- `docs/使用手册.md`「总览」「导出本卷 txt」两节。
- `panel.js` 里 `overview`、`exportVolume` 按钮的 `label` / `desc`。
- 新增世界书里的「插件自管条目」类型时，决定它在总览里单独成块还是从「其余条目」里排除（改 `bookParts` 的排除列表）。
- 卷对话元数据结构（`VOLUME_KEY` 下的字段）变了，要看 `pickVolumeChats` 和 `chapterTable` 是否还能读。
