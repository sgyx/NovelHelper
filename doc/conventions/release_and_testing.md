# 测试、检查与发版

> 类别：conventions · 更新：2026-12-13 · 状态：现行约定

扩展没有构建步骤、不装依赖：酒馆直接按 `manifest.json` 加载根目录的 ES 模块。
所以「能不能用」只能靠三道关：静态检查、纯逻辑单测、在真酒馆里手动走一遍。前两道每次改完都要跑，第三道改了界面或酒馆接口时要做。

## 本地检查

| 命令 | 查什么 |
|------|--------|
| `npm run check`（`node tools/check.mjs`） | 每个根目录 .js 语法正确；扩展内部的具名导入在目标文件里真的导出了；`manifest.json` 能解析、版本号是 x.y.z |
| `npm test`（`node --test "tests/**/*.test.js"`） | 纯逻辑单测（不碰 DOM、不碰酒馆） |
| `node tools/check-docs.mjs` | 开发知识库 doc/ 的索引、小节标题、文档里写的代码路径 |

- **具名导入为什么要单独查**：浏览器加载 ES 模块时，只要有一个导入名对不上，整个扩展加载失败、面板直接消失；`node --check` 只查语法，查不出来。改导出名、挪函数之后必跑 `npm run check`。
- **测试命令里的 glob 要带引号**：`node --test "tests/**/*.test.js"` 由 Node 自己展开；不带引号就交给 shell 展开，CI 用的 bash 默认不认 `**`，结果因 shell 而异。
- GitHub 上每次推送和 PR 都跑 `.github/workflows/check.yml`：静态检查 + 单测（Node 22）。

## 单测的边界

- 单测只覆盖**纯逻辑模块**：解析、切分、合并、判断。弹窗层（`*-dialog.js`、`panel.js`、`index.js`）和发请求的部分不写单测。
- 所以新逻辑尽量写成纯函数放进纯逻辑文件（例如 `autopilot-logic.js` 之于 `autopilot.js`、`overview-data.js` 之于 `overview.js`、`backup-data.js` 之于 `backup.js`），再在弹窗层调用。这是本仓库的固定拆法，见 `doc/architecture/modules.md`。
- 测试里用到的世界书、对话样例放在 `tests/fixtures/`。

## 在真酒馆里验证

单测过了不代表能用：酒馆接口、弹窗交互、请求路由都只有在真酒馆里才看得出来。

- 开发机上另装一份测试用 SillyTavern（当前按 1.19 开发和测试），把扩展目录复制进酒馆数据目录的 `data/default-user/extensions/`，刷新页面。面板标题后面的版本号能确认加载的是不是新版本。
- 兼容老酒馆：README 写的最低版本是 1.13.2（`generateRaw` 进 `getContext` 的那一版）。改了酒馆接口调用时，再拿一份老版本酒馆（开发机上有 1.14.0）验证，兼容层见 `st-api.js`。
- TauriTavern（第三方原生 App 版酒馆）：1.13.3 只按它 2.5.1 的源码核对过，没装上跑过。改了对话列表、备份、酒馆接口调用时，能装就装一份验证（面板版本号后面会标「TauriTavern」）。
- 不想花钱、或者要核对「这一步到底发给了哪个模型、带了什么」时，写一个 OpenAI 兼容的假模型服务，在酒馆里配两个自定义连接配置指向它，看请求日志。
- 用户在自己的云酒馆上用真实预设和模型写作；本地没在真实预设、真实模型上走过的地方，交付时要说明「未在真机验证」。

## 发版流程

一次功能改动的完整清单（缺一项都算没做完）：

1. 代码 + 单测；`npm run check`、`npm test` 通过。
2. 面板底部「上手指南」：`dialogs.js` 的 `showGuideDialog`。加功能、改流程、改按钮或弹窗名字都要改。
3. 用户文档：`docs/使用手册.md` 对应章节；README 的功能列表如果涉及也要改。
4. `CHANGELOG.md`：最上面新加一节「## x.y.z」，写清改了什么、**为什么**（用户遇到了什么问题）。
5. `manifest.json` 的 `version`：面板标题显示的版本号就取这里，酒馆的「更新扩展」也靠它判断。
6. 开发知识库 doc/：改了哪块就改哪篇，见 `doc/conventions/ai_collaboration.md` 的同步表；跑 `node tools/check-docs.mjs`。

版本号：修 bug、小调整升第三位；新功能升第二位。

## 提交与发布

- 只在用户要求时提交；「只提交」就只 commit，「提交并推送」才 push。
- 提交信息格式：`x.y.z：一句话说明`，正文可选，末尾带 AI 协作署名行。
- 打 tag 只在用户要求时做；GitHub Release 由用户自己发。
- 仓库是公开的（别人用酒馆「安装扩展」填仓库地址安装），提交里不要带个人信息、本机路径、测试用的真实作品内容。
