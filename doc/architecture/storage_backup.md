# 数据存放、快照、撤销记录与整本备份

> 类别：architecture · 更新：2026-12-28 · 状态：已实现

一本书的状态散在酒馆的好几个地方：世界书（设定、剧情状态、总纲……）、各个对话（正文、大纲、进度、撤销记录）、
全局设置（重写合并记录），续写和原作加料的原文还在浏览器 IndexedDB 里。改功能时最容易出的事，是把新数据放进了一个
「备份不带、换设备就丢」的地方，或者把撤销记录写坏了让回退静默退错。这篇把存放位置、快照与撤销记录的格式、
整本备份的包格式写在一起。

## 关键文件

| 文件 | 职责 |
|------|------|
| `settings.js` | 全局设置 `extension_settings.novelWritingWorkflow`；合并记录 `bookRegistry` / `recordMerge` |
| `volume.js` | 对话元数据 `chat_metadata.novel_writing_workflow`：`emptyVolume` / `readVolume` / `writeVolume`；`STATE_HISTORY = 5`；`DISCARDED_FLAG` |
| `snapshot.js` | 快照存取：`saveSnapshot`、`readSnapshot`、`findVolumeEnd`、`markLaterStale`、`deleteBook`；整本写回 `saveBookData` |
| `history.js` | 纯逻辑：定稿日志 `journalRecord` / `planUndo` / `applyUndo` / `legacyRange`；快照命名 `snapshotName` / `volumeEndLabel`、信息条目 `withSnapshotInfo` / `snapshotInfo` / `stripSnapshotInfo`；合并作废 `supersededBy` |
| `backup-data.js` | 纯逻辑：备份包格式 `BACKUP_FORMAT` / `BACKUP_VERSION`、`buildBackup`、`parseBackup`、`relatedBookNames`、`relatedChats`、`restoreConflicts` |
| `backup.js` | 「备份与恢复」弹窗、`exportBook`、`restoreBook` |
| `finalize-draft.js` / `autopilot-logic.js` / `dialog-results.js` | 另外三个对话元数据键：定稿草稿、自动写作运行记录、弹窗生成结果 |

## 数据存在哪里

| 位置 | 键 / 名字 | 内容 | 整本备份带不带 |
|------|------|------|------|
| 世界书（主书） | 作品书名 | 核心设定、人物条目、`当前剧情状态`、`全书总纲`、`前情提要`、卷回顾、`〔本书设置〕`、`〔故事线〕`、`〔看点〕`、`〔来源〕` 等 | 带 |
| 世界书（快照） | `〔快照〕书名·标签` | 某个时间点的整本副本 + 停用的 `〔快照信息〕` 条目 | 带 |
| 世界书（重写副本） | `书名·重写第N卷`（`WORK_BOOK_RE = /·重写第\d+卷$/`） | 重写某卷时的工作副本 | 带 |
| 对话 `chat_metadata.world_info` | `METADATA_KEY` | 对话绑定的世界书名 | 带（随对话） |
| 对话 `chat_metadata.novel_writing_workflow` | `VOLUME_KEY` | 卷数据：大纲 `cards`、进度、摘要 `summaries`、`stateHistory`、`journal`、讨论对话的 `draft` / `newBook` / `fromBook` / `continuation` / `borrowed`、重写 `rewrite`、`epoch`、字数校准 `lengthCalibration` 等（字段全集见 `emptyVolume`） | 带 |
| 对话 `chat_metadata.novel_writing_workflow_finalize_draft` | `DRAFT_KEY` | 定稿弹窗生成结果，关弹窗再开不用重新请求 | 带 |
| 对话 `chat_metadata.novel_writing_workflow_results` | `RESULTS_KEY` | 其余调模型的弹窗的生成结果，每个弹窗一项，写回后清掉（1.33.0，`dialog-results.js`，见 `doc/architecture/panel_ui.md`「弹窗约定」） | 带 |
| 对话 `chat_metadata.novel_writing_workflow_autopilot` | `RUN_KEY` | 自动写本卷的运行记录（断线后接着跑） | 带 |
| 消息 `extra.novel_discarded` | `DISCARDED_FLAG` | 不建分支回退时作废的旧章，导出、查原文、攒章定稿都跳过 | 带 |
| `extension_settings.novelWritingWorkflow.books[书名]` | `bookRegistry` | 重写合并记录 `{ epoch, merges: [{ epoch, from, to, at }] }`；1.26.0 起多一个 `voice`：文风的 `{ baseline 第一次校准时的统计, reference 最近插入的参照书统计, hinted 提醒过校准 }`（`saveVoiceRecord` 浅合并写） | 带（`registry`） |
| `extension_settings.novelWritingWorkflow` 其余 | `enabled`（总开关）、`routes`、`limits`、`promptExtras`、`useRegex`、`showChips`、`backgroundStream`、`stateInReply`、`lengthCalibration`、`finalizeEvery`、`autoReview`、`autopilotKeepAlive`、`autopilotNotify`、`autopilotMaxErrors`、`autopilotWaitMinutes`、`caps`、`usage` | 全局设置、按模型的续写分段上限、用量 | **不带** |
| 浏览器 IndexedDB（`localforage` 实例 `novel_writing_workflow`） | `cj:` / `ct:` / `cc:`（续写）、`pj:` / `pt:`（原作加料，1.22.0），后接原文哈希；`sj:` / `st:` 是 1.14–1.20 旧加料留下的，现在没有代码读写 | 原作全文、续写分段进度与每段结果、加料进度（每处改动） | **不带** |

为什么各放各处（来自代码注释）：

- **卷数据放对话元数据而不是世界书**：一卷一个对话，大纲天然跟着这一卷走，也不占世界书；元数据跟着对话文件存在服务器上，换设备打开同一个对话也在（`finalize-draft.js`：手机刷新、切后台被杀都会丢内存里的东西）。
- **合并记录放全局设置而不是世界书**：不想往作品世界书里塞一条不给模型看的条目（`settings.js` `bookRegistry`）。
- **原作全文放 IndexedDB 而不是扩展设置**：扩展设置整份写进酒馆的 settings.json，几百万字放进去会拖慢每一次保存（`continuation.js`）。
- **快照存成单独的世界书**：在酒馆服务器上，换设备、清缓存都还在，也能用酒馆自带的世界书界面查看和导出（`snapshot.js`）。

## 快照

### 命名与信息条目

- 名字：`snapshotName(book, label)` = `〔快照〕` + 书名 + `·` + 标签（`SNAPSHOT_PREFIX = '〔快照〕'`）。
- 卷末快照标签 `volumeEndLabel(k)`：`k > 0` 为 `第k卷末`，`k = 0` 为 `开书时`。
- 快照里加一条信息条目（`withSnapshotInfo`）：`comment: '〔快照信息〕'`、`content: JSON.stringify(meta)`、**`disable: true`**（就算有人把快照绑到对话上也不会发给模型），`uid` 取现有最大值 + 1。
- `saveSnapshot` 自动补 `meta.book`、`meta.label`、`meta.at`；**同名直接覆盖**（同一卷重新收卷以最后一次为准）。

| 谁存的 | 标签 | `meta.kind` 与其他字段 |
|------|------|------|
| 收卷（`closing.js`，重写中未合并的卷不存） | `第k卷末` | `volumeEnd`，`volume`、`startedThrough`、`lastChapter`、`ending`（本卷结尾原文）、`epoch` |
| 开新卷时补存（`index.js` `openVolumeChat`，没有上一卷末快照时） | `第(k-1)卷末` / `开书时` | `volumeEnd`，`volume`、`ending`、`startedThrough`、`lastChapter`、`unclosed`；轻量模式不存 |
| 重写（`rewrite.js`） | `第(k-1)卷末`（AI 倒推重建）/ `重写第k卷前·时间` / 合并后的 `第k卷末` | `volumeEnd`（`rebuilt: true`）/ `beforeMerge` / `volumeEnd` |
| 回退（`rollback.js`） | `第V卷第N章回退前·时间` | `beforeRollback`，`volume`、`chapter` |
| 世界书体检、合并原书新版本（`index.js` `writeChecked`） | `体检前MMDD-HHmm` / `合并原书新版本前MMDD-HHmm`，同一分钟重名加 `-2`… | `check` |

- 时间戳 `stamp()` = `YYYYMMDD-HHmm`（本地时间）；`writeChecked` 自己拼的是 `MMDD-HHmm`。都不用冒号（有的系统文件名不允许）。
- `findVolumeEnd` 跳过 `meta.stale` 的快照；改了结局的重写合并后，`markLaterStale` 把更后面各卷的卷末快照**标作废而不删**（作者可能还想翻旧版本）。
- `readSnapshot` 先查名单：酒馆对不存在的名字也返回空书。

### 清理快照（1.24.0）

面板底部「备份与导出」→ 选「清理快照」→ `index.js` `openCleanup`（经 `runSide`，书名过 `baseBookName`：在重写对话里绑的是副本，要按主书清）→ `cleanup-dialog.js` `showCleanupDialog`。

- 分类与默认勾选是纯函数 `history.js` 的 `cleanupItems(names, book, { stale, inUse })`：带时间的一次性备份（`oneOff`）、没人用的工作副本（`work`）、作废的卷末快照（`stale`）默认勾；`第N卷末`（`volumeEnd`）、`开书时`（`start`）默认不勾；`inUse` 里的副本 `locked`。
- 归属：快照按 `snapshotName(book, '')` 前缀认，但同时对得上更长的书名（《剑》与《剑·外传》）时归更长的那本，否则清理《剑》会删掉《剑·外传》的快照。`relatedBookNames`（备份）没做这层，只是多带几本，不危险；删除不行。副本按 `WORK_BOOK_RE` 去掉后缀后和书名比。
- 「作废」只记在快照的信息条目里，要逐本 `readSnapshot`（只读卷末快照）；「在用」用 `rewrite.js` 的 `copyInUse`（只看当前角色的对话，读不到当作在用）。
- 删除前重新取名单、对每个副本再跑一次 `copyInUse`：弹窗可能开了很久，期间别的对话开了重写。删完重新读一遍刷新列表，弹窗不关。

## 撤销记录：定稿日志与剧情状态历史

卷内回退用「逐章日志」，跨卷重写用「卷末快照」（`history.js` 头注释）：卷内每次定稿只改剧情状态和几条条目，倒着撤销是精确的；收卷整段重写前情提要、退役条目，倒推不可靠，只能靠收卷那刻的整本快照。

`volume.journal[]` 每次定稿追加一条（`finalize.js` 在**写世界书之前**就算好，见下方不变量）：

```json
{
  "chapter": 12, "at": "2026-12-13T…", "archivedBefore": 11, "summaryBefore": null,
  "state": { "before": "旧剧情状态全文或 null", "after": "新剧情状态全文" },
  "lore": [ { "type": "update", "uid": 7, "title": "林远", "before": "旧正文", "after": "新正文" },
            { "type": "create", "uid": 31, "title": "玄铁剑", "before": "", "after": "…" } ]
}
```

- `planUndo(journal, from, book)`：从「第一条 `chapter >= from` 的记录」切开，之后的全部撤销（哪怕中间重定稿过更早的章）。同一条目多次改动：目标是最早一次的 `before`，预期当前值是最后一次的 `after`，当前值不等于预期就标 `conflict`（之后被手动改过）。
- 分组键是 **`uid + 条目名`**，不只按 uid：酒馆新建条目会复用删掉条目空出的 uid（1.10.1 修过漏删）。
- `applyUndo`：冲突项默认不勾；`state.target === null` 表示那时还没有剧情状态条目 → 删掉它。
- `legacyRange`：本版本之前定稿、没有日志的章节范围，只能 AI 倒推（`rewind.js`）。
- `volume.stateHistory[]`：每次定稿前的旧剧情状态 `{ content, at }`，只留最近 `STATE_HISTORY = 5` 份；`trimHistory` 在回退后删掉「截至第 N 章及以后」的版本。

### 重写合并作废

`recordMerge(context, book, from, to)` 每合并一次 `epoch + 1`（整条写回时保留 `voice` 等别的字段：1.26.0 之前只写 epoch 和 merges，会冲掉新字段），`to = null` 表示改了结局（从 `from` 往后全部作废）。卷对话开卷时记下当时的 `volume.epoch`；`supersededBy(registry, volume)` 找到 `merge.epoch > volume.epoch` 且卷号落在范围内的合并 → 这个对话是旧版，`index.js` 的 `blockedReason` 让它只能看不能定稿、收卷。

## 整本备份

### 流程

```
导出：exportBook
  当前对话绑的书 → baseBookName 去掉「·重写第N卷」→ 主书名
  context.saveChat()                                 ← 先落盘防抖中的消息
  worldRequest('list') → relatedBookNames（主书 + 「〔快照〕书名·」前缀 + 本书的重写副本）→ 逐本 get
  listCharacterChats(metadata) → relatedChats（chat_metadata.world_info 是上面任一本）
    └ POST /api/characters/chats { metadata: true }；一个都没带 chat_metadata（TauriTavern）→ 逐个 /api/chats/get 读文件头补上
  逐个 POST /api/chats/get 读全文
  buildBackup → 下载「书名_整本备份_YYYYMMDD-HHmm.json」
恢复：选文件 → parseBackup 校验 → restoreConflicts 列出同名覆盖 → 勾「我知道会覆盖」→ restoreBook
  世界书逐本 saveBookData → updateWorldInfoList
  对话逐个 POST /api/chats/save { force: true }
  settings.books[书名] = backup.registry
  覆盖了当前打开的对话 → reloadCurrentChat()
```

### 包格式（`BACKUP_FORMAT = 'novel-helper-book'`，`BACKUP_VERSION = 1`）

```json
{
  "format": "novel-helper-book", "version": 1,
  "exportedAt": "ISO 时间", "extensionVersion": "1.12.5",
  "book": "主书名",
  "character": { "name": "", "avatar": "" },
  "worldBooks": [ { "name": "主书名", "data": { "entries": { } } }, { "name": "〔快照〕主书名·第1卷末", "data": { } } ],
  "chats": [ { "fileName": "不带 .jsonl", "messages": [ { "chat_metadata": { } }, { "mes": "…" } ] } ],
  "registry": { "epoch": 0, "merges": [] }
}
```

`parseBackup` 拒绝（宁可拒绝也不恢复半本）：不是 JSON、`format` 不对、`version` 缺失或 < 1、**`version` 大于本扩展的 `BACKUP_VERSION`**、没书名、没世界书、某本世界书没 `entries`、世界书里没有主书、某个对话没文件名或 `messages` 为空或第一条不是对象（第一条是酒馆对话文件的元数据头）。`registry` 缺失时补 `{ epoch: 0, merges: [] }`；`registry.voice` 缺失或不是对象时补 `{}`。

`version` 只在「改了已有字段的含义」时加 1，加字段不加。

## 不变量与易错点

- **新加的持久数据要放进备份覆盖得到的地方**：对话元数据、世界书都会被整本备份带走；放进 `extension_settings`（除了 `books`）或 IndexedDB 的，换电脑恢复后就没了。确实要放全局设置的书级数据，要同步改 `buildBackup` / `parseBackup` / `restoreBook` 和 `tests/backup-data.test.js`。
- `relatedBookNames` 用「书名·」做前缀，**`·` 不能省**：否则备份《剑》会把《剑来》的快照也带上。
- 恢复世界书必须走 `saveBookData`（刷新编辑器）：编辑器正开着这本书时手里是旧对象，作者之后随手一改会把旧版本整本存回去，恢复等于白做。
- 恢复对话必须 `force: true`：酒馆会比对文件里的完整性标记，备份里的旧标记必然对不上，被拒绝。
- 恢复**只覆盖、不删除**：备份里没有、现有的同书快照或对话不会被清掉；名字比较不分大小写并做 NFC 归一（和酒馆一致）。
- 只导出 / 恢复到**当前角色**下的对话；恢复到别的角色时消息上的名字不变。
- 备份弹窗忙时不让关（`onClosing: () => !busy`）；自动写作运行时 `index.js` 不让打开备份（恢复会覆盖它正在写的对话和世界书）。
- 定稿写回顺序：本卷数据（进度 / 摘要 / 日志）在**写世界书之前**算好，世界书写成功后的步骤只记报告、不再抛错 —— 否则界面报失败、世界书却已改，作者再点一次会把同一章叠加两遍，回退也找不到撤销记录。
- 快照信息条目必须是 `disable: true`；`stripSnapshotInfo` 在把快照复制成工作副本或整本还原前去掉它。

## 相关单测

- `tests/history.test.js`：`journalRecord`、`planUndo`（uid 复用、多次改动、手动改过、条目不在、切点规则）、`applyUndo`、`legacyRange`、`stateFromHistory` / `trimHistory`、快照命名与 `stamp`、`volumeEndNumbers`、信息条目读写、`supersededBy`、`strayBookLabel`、`cleanupItems`（名字相近的书不串、默认勾选、在用副本锁住、排序）。
- `tests/backup-data.test.js`：主书名还原、相关书不误带名字相近的书、相关对话、`.jsonl` 后缀、打包往返、坏文件拒绝、缺省字段、覆盖判断、摘要计数、备份文件名。
- `tests/chatname-draft.test.js` 的 `finalize-draft` 部分：草稿读写与可用性判断。

## 改动时要同步

- 改备份内容或格式：`backup-data.js` + `backup.js` + `tests/backup-data.test.js` + `docs/使用手册.md`「备份与恢复」+ 上手指南 `showGuideDialog` 的「备份、导出、看用量」小节；改了已有字段含义要把 `BACKUP_VERSION` 加 1。
- 新加对话元数据键：确认 `relatedChats` 能把那个对话挑出来（它只认绑了本书 / 快照 / 副本的对话）。
- 改快照命名：`snapshotName`、`volumeEndNumbers`、`markLaterStale`、`relatedBookNames`、`strayBookLabel` 都按名字认，必须一起改；老用户服务器上已有的快照名不会跟着变。
