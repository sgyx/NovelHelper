# 正文结尾附带剧情状态（【定稿资料】）

> 类别：volume · 更新：2026-12-13 · 状态：已实现（默认关）

可选开关（设置 → 常规 → 定稿「正文结尾附带剧情状态」，`settings.stateInReply`，默认 `false`）。打开后，写正文的同一条回复里正文后面附一段
【定稿资料】：剧情状态、本章摘要、变化依据。定稿时直接从回复里拆出来当剧情状态任务的结果，剧情状态和摘要不再单独请求，只请求人物条目。

为什么做成附在正文后面而不是另发请求：写正文时模型手里本来就有旧剧情状态（常驻条目）和刚写的正文，顺手更新最省事；单独请求还要把整章正文和旧状态再发一遍。
代价是写作模型多做一件事，可能影响正文质量，所以默认关，提示词里反复强调「先把正文写完、这段不影响正文」。

## 关键文件

| 文件 | 职责 |
|------|------|
| `archive-tail.js` | `TAIL_MARK`、`splitTail` / `stripTail`（拆正文和资料）、`tailRule`（注入的规则）、`withTailHook` / `isChapterInstruction`（改输入框指令） |
| `volume.js` | `applyInjection`：开关打开时把 `tailRule(stateLimit)` 作为 extra 的最后一段附在注入末尾（只在有当前章节卡时） |
| `textfilter.js` | `messageText`（正文，`stripTail` 过）、`tailText`（资料原文，只去思考标签、**不过正则**）、`latestChapterReply` 返回 `tail` |
| `index.js` | `insertMain` / `prepareMain` 里加钩子；`openArchive` 把 `initialTail` 交给定稿弹窗 |
| `finalize.js` | `showFinalizeDialog` 的 `applyTail`：把资料当剧情状态任务的回复解析（`parseStateReply`） |
| `autopilot.js` | 自动写本卷逐章定稿时同样优先用 `reply.tail` |

## 流程 / 调用链

```
设置里打开开关 → applyInjection(live, readVolume(live))      ← 立即重设注入
写本章 / 按审稿意见修改 / 压缩 / 扩写
  └ insertMain(text)：stateInReply && isChapterInstruction(text) → withTailHook(text)
      「之后只输出正文。」→「之后输出正文；正文全部写完后，再按【定稿资料】的要求附在最后。」
  └ 注入末尾：tailRule(limit)（规则放注入里：重新生成、改稿、压缩扩写都自动带上，不用每条指令各写一遍）

模型回复 = 正文 + 【定稿资料】…【完】
  ├ 所有读正文的地方（messageText）：stripTail → 只要前面的正文
  └ tailText：从原始 mes 里 splitTail 取资料

定稿归档 openArchive
  └ reply = latestChapterReply → initialTail = reply.tail
  └ showFinalizeDialog({ initialTail, stateInReply })
      有草稿且正文一致 → 优先恢复草稿
      否则 initialTail → applyTail()：applyState({status:'fulfilled', value: initialTail})
          成功：stateFromTail = true，按钮变「生成人物条目」，只请求 lore
          拆不出：当没有，「生成更新」照常两部分都请求
      开了开关却没 tail → 状态栏说明「这条回复结尾没找到【定稿资料】」
  攒章一起定稿（batch）：initialTail = null、stateInReply = false（资料是逐章写的，不能拿某一章的当整批状态）
```

## 手动定稿与自动写本卷的差异

| | 定稿弹窗（`applyTail`） | 自动写本卷（`autopilot.js` 定稿步骤） |
|---|---|---|
| 资料没有【完】 | 照用，状态栏提醒可能被截断，作者自己核对 | **不用**（`parsed.complete` 为假），照常单独请求剧情状态 |
| 拆不出 | 状态栏说明原因，「生成更新」两部分都请求 | 静默当没有，单独请求 |
| 批次定稿 | 不用 | 不用（`!batch`） |
| 缓存 | 弹窗草稿（`fromTail` 字段） | `finalizeCache`，键是 `[章号, 正文, 旧状态]`，任一变化作废 |

自动写作没人核对，所以对资料更严：宁可多发一次请求，也不把可能截断的剧情状态写进世界书。

## 核心设计（为什么这样做）

- **设置开关一改就重设注入**：`dialogs.js` 里 `tailBox` 的 `change` 处理直接 `applyInjection(live, readVolume(live))`，不用等切对话。
- **规则放注入、不放输入框**：滑动换一版、改稿、压缩扩写都会带上；输入框里只把「只输出正文」改一句。不改的话「只输出正文」和注入规则打架，模型多半听离得近的那句，资料就不写了。
- **钩子只加在整章正文类指令**：`isChapterInstruction` 要求同时命中 `OUTPUT_ONLY_RE` 和「第一行写章号与章名作为标题」。排纲、重排不加。
- **`tailRule` 是定稿任务 `archiveInstructions` 的精简版**：这段离生成点很近，写太长会分走写正文的注意力，只留决定剧情状态质量的几条（只写此刻处境、没出场人物保留、长期设定不写、约 `stateLimit` 字）。
- **资料不过酒馆正则**：作者为了不看到这段会加「仅显示」折叠规则，过了显示正则整块变成 HTML，资料就没了。所以 `tailText` 读原始 `mes`，只去思考标签（`keepShell: true`）。
  但如果作者的是「普通」正则（保存回复时就删），资料在消息里已经不存在，找不回来。
- **资料作废**：定稿弹窗里改了章号或正文（`invalidate`），`stateFromTail = false`：资料是对着原来那版正文写的。
- **资料不算正文**：字数、审稿、查原文、收卷节选、定稿正文、章末衔接、导出都走 `messageText`，自动 `stripTail`。

## 数据格式

### 模型应输出的样子（`tailRule`）

```
（正文……写到收章点）

【定稿资料】
【剧情状态】
- 接续点：……
【本章摘要】
100 字左右……
【变化依据】
变化｜正文原句
【完】
```

格式和定稿的剧情状态任务一致，所以能直接交给 `parseStateReply`（`takeEnd` → `splitArchive` → `formatState`）。

### `splitTail` 认的写法

- 标记正则 `TAIL_RE = /(^|\n)[ \t#*>\-—=_~·]*【定稿资料】[ \t*：:]*/g`：标记要在行首（前面只许 Markdown 粗体、标题、引用、分隔线符号），
  同一行后面可以跟别的（「【定稿资料】：」「【定稿资料】（归档用）」、和【剧情状态】挤在一行）。**取最后一处**：正文句子中间引到这几个字不会误切。
- 漏写【定稿资料】时：行首的 `【剧情状态】` 后面还有行首的 `【本章摘要】`，也从【剧情状态】处切（这两个标记一前一后在行首，小说正文里几乎不可能有）。只有【剧情状态】没有【本章摘要】不切。
- 正文末尾的分隔线（`---`、`***`）去掉；资料里四个标记（剧情状态、本章摘要、变化依据、完）两边的 `**`、`#`、冒号去掉。
- 没有标记：`{ body: 原文, tail: null }`。

## 不变量与易错点

- 输入框指令收尾句「第一行写章号与章名作为标题，之后只输出……正文。」改了，`withTailHook` 就不再替换，资料静默不写。涉及：`index.js` 的 `chapterInstruction` / `chapterTemplate`、
  `discussion.js` 的 `revisionPrompt`、`wordcount.js` 的 `expandPrompt` / `compressPrompt`。守护：`tests/markers.test.js`「正文类指令加钩子，其余不动」。
- 资料的四个标记必须和 `world-state.js` 的 `splitArchive` / `normalizeMarks` 认的一致，否则 `parseStateReply` 抛 `FORMAT_HINT`，定稿退回单独请求（不会写坏，只是省不了请求）。
- 读正文一律用 `messageText`（带 `stripTail`）；新加的读聊天功能如果直接用 `message.mes`，资料会混进字数、审稿、导出。
- 注入里规则只在有当前章节卡时带（`injectionText` 卡全部定稿或没卡时不附 extra），没保存大纲时开关不生效。

## 排查：开了开关但定稿时没取到资料

按顺序看（和使用手册的排查步骤一致）：

1. 本卷大纲保存了吗？没卡时注入里没有规则。
2. 回复末尾有没有这段：没有 = 模型没写，多半是预设里「只输出正文」一类的条目压过了规则；看输入框里的指令有没有被改成「之后输出正文；正文全部写完后，再按【定稿资料】的要求附在最后。」
3. 酒馆编辑框里有、页面和定稿里都没有：被「普通」正则在保存时删了，找不回来；「仅显示」正则不影响（`tailText` 读原始 `mes`）。
4. 资料在、但定稿说拆不出：标记写法超出 `splitTail` / `splitArchive` 的容错（比如标记不在行首），状态栏会带上 `parseStateReply` 的报错，对照酒馆编辑框里的原始回复看。

## 相关单测

- `tests/markers.test.js`：`splitTail`（Markdown 修饰去掉、同一行跟文字、取最后一处、漏写【定稿资料】也认、只有【剧情状态】不切、无标记原样）、`tailRule` / `withTailHook` / `isChapterInstruction`。
- 定稿弹窗里的 `applyTail` 没有单测。

## 改动时要同步

- `docs/使用手册.md`「定稿归档 → 正文结尾附带剧情状态」（覆盖范围、识别规则、排查步骤都写在那里）。
- `dialogs.js` 的设置弹窗里这个开关的说明文字（`showSettingsDialog`，`tailBox`）。
- 改剧情状态任务格式（`archiveInstructions`）时同步 `tailRule`。
