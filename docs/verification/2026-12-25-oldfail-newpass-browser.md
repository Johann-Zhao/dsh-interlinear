# E04 真实浏览器旧版失败 / 新版通过对照：A04、R01 与 D04（2026-12-25）

> **任务**：给 E04 补真实浏览器组件级的“旧版失败、新版通过”记录，优先补齐 A04（切篇旧问答/打开代次）与 R01（锚点/宽度/增高不漂移）；随后按追加任务补 D04（文档身份跨读取/写入的旧/新对照，见 §7）。
> **基线**：2026-12-25。A04/R01 两对最初记录时 HEAD 为 `954930e`；D04 追加对使用修复提交 `aee2e3b` 及其父提交 `ed1153b`（已包含在当前历史中）。各对选用最接近缺陷的已提交归档隔离变量：**新版取该修复提交本身**（A04=`4a8619e`，R01=`5b50678`，D04=`aee2e3b`），已知仅对应文件的差异，不把修复后的多个提交一起混进新版。旧版取各自修复提交的父提交。旧/新归档均来自 `git archive`，不读取或复制当前可能被其他代理改脏的工作区源码。
> **写作用域**：仅新增本文件及 `.tmp/e04b/` 下的临时归档、测试资产副本、补丁、日志；未修改任何既有产品/测试/文档，未提交，未调用真实模型。

## 1. 结论

| 目标 | 旧归档 | 新归档 | 过滤表达式 | 匹配/注册 | 旧版结果 | 新版结果 | 旧败新成判定 | 原始日志（`.tmp/e04b/logs/`） |
| --- | --- | --- | --- | ---: | --- | --- | --- | --- |
| **A04** 切篇旧问答/打开代次 | `4a8619e^` = `f671071` | `4a8619e` | `A04:` | 5/15 | **0 passed, 5 failed**（exit 1） | **5 passed, 0 failed**（exit 0） | **成立：5/5 条逐条旧失败、新通过** | `a04-old-browser.log` / `a04-new-browser.log` |
| **R01** 锚点/宽度/异步增高 | `5b50678^` = `926fc18` | `5b50678` | `R01:` | 5/27 | **1 passed, 4 failed**（exit 1） | **5 passed, 0 failed**（exit 0） | **成立：4/5 条旧失败、新通过；第 5 条两版都通过，如实列为回归护栏，不计旧败新成** | `r01-old-browser.log` / `r01-new-browser.log` |
| **D04** 文档身份 pin 跨读取/写入 | `aee2e3b^` = `ed1153b` | `aee2e3b` | `D04:` | 4/33 | **0 passed, 4 failed**（exit 1） | **4 passed, 0 failed**（exit 0） | **成立：4/4 条旧失败、新通过；已用额外诊断快照核对旧失败直指目标缺陷** | `d04-old-browser.log` / `d04-new-browser.log`；诊断 `d04-old-diagnostic.log` 与 `d04-old-diagnostics/`，详见 §7 |

- 三组都是 **真实无头 Chromium（bundled-chromium 161.0.8219.4）+ 真实 React 18 组件 + 真实 PDF.js chunk**，由归档内 `tests/browser/run.mjs` 驱动；只 mock RPC 回复和延迟，不使用真实模型、Host、Obsidian 或本机 PDF。
- 两侧使用同一套合成 2 页 / 4730 字节 `reading-fixture.pdf`（日志打印 `sha256=e05979c1197dd0e8…`）；每个归档独立 `npm ci`（均 `added 292 packages in 6s`）并在各自归档内运行，不使用主工作区 `node_modules` 或源码。
- **R01 的 5 条并非全部旧败**：第 5 条“a late translated page above the anchor…”旧版也通过；不能包装成 5/5。其余 4 条旧失败均为目标锚点漂移/事务行为，新提交通过。
- **A04 5 条全部旧失败、新通过**，失败内容包括慢 A 覆盖快 B、B 加载窗口泄漏 A 草稿、迟到 A1 覆盖 A2 摘要/高亮、离开未发送 `chat.cancel`；均属于 A04 修复目标，不是编译缺模块或 harness 缺字段。
- **D04 4 条全部旧失败、新通过**：旧版 RPC 都不带 `expectedDocumentKey`、也不校验响应 `documentKey/document`；4 条虽然表现为等待拒绝/提示 15 s 超时，但额外诊断快照确认旧版实际继续读了混用 chunk、接受错配页、用 v2 搜索结果、启动并轮询旧文档聊天（见 §7.3），不是 harness 缺字段导致无法运行。新提交 4 条全部通过。

## 2. 干净归档与确定性信息

| 角色 | 请求引用 | 解析出的完整 commit | 归档 zip SHA-256 | 归档文件数 | 归档目录 |
| --- | --- | --- | --- | ---: | --- |
| A04 旧 | `4a8619e^` | `f671071fed6afa1058a09db5f6d1778b4e1f2aec` | `64EA1427887667F70D1B82085DA0BA3A312C3BEFB7D359BD965E22E039CEAB8B` | 310 | `.tmp/e04b/a04-old/` |
| A04 新 | `4a8619e` | `4a8619e41f28d6ccb44d5be6102a073d18dc7a3c` | `32C260AC130844D3C6132AA85533F18389077380898858FCC87F3E224BCC7FCD` | 310 | `.tmp/e04b/a04-new/` |
| R01 旧 | `5b50678^` | `926fc189e452fceaf34e0889bcf115cdb6639409` | `EBC2B6BCF03A466603590589576A4708DFDDAB65B37376B97802A0122AE1B440` | 313 | `.tmp/e04b/r01-old/` |
| R01 新 | `5b50678` | `5b506780943e021a907e2275687fb26cbaef6c0c` | `19D38421C4D950B6EE904D89A3E995AC958431F0790ED4C83E15D7EF3059741B` | 313 | `.tmp/e04b/r01-new/` |

- 归档完整性记录：`.tmp/e04b/logs/archive-integrity.log`；zip 原件在 `.tmp/e04b/archives/`。
- 四个归档各自解出后执行 `npm ci --prefer-offline --no-audit --no-fund`，退出 0；日志 `a04-old-npm-ci.log`、`a04-new-npm-ci.log`、`r01-old-npm-ci.log`、`r01-new-npm-ci.log`。
- 浏览器启动使用 `.tmp/e04b` 归档内 `node_modules/playwright` 与默认随包 Chromium；未设置 `RD_BROWSER_CHANNEL`。

### 2.1 测试资产如何对齐（仅临时归档）

**A04 对：**

- 将新归档（`4a8619e`）的 `packages/research-desk/tests/browser/run.mjs`、`entry-workbench.tsx`、`entry-bilingual.tsx`、`entry-library.tsx` **整组复制到旧归档**，使两侧测试资产完全相同；并用 `git diff` 确认 `f671071..4a8619e` 在产品侧只有 `src/client/index.tsx` 的修复差异。没有改动旧归档的产品源码。
- `4a8619e` 的 `run.mjs` 注册了 15 条用例，但当时还没有 `RD_BROWSER_FILTER` 环境变量。在**两侧临时测试 harness** 中加入与后续上游提交同形的最小筛选代码（仅读取 `RD_BROWSER_FILTER`、按 `|` 拆分子串过滤 `tests`、用选中数量统计/清理），不修改任何用例函数体、断言、RPC mock 或产品源码。原文件与补丁保存在 `.tmp/e04b/patches/a04-run.original.mjs`、`.tmp/e04b/patches/a04-filter-adaptation.diff`。
- 已核对筛选前后 SHA-256：原 `run.mjs=e94d1493…c9650f3eb`；打过筛选适配的旧/新 `run.mjs` 均为 `f675df9c7cf986d9bbbb32a987458681a78e4b8c7b8161bf01e65950384fa41b`；两侧 `entry-workbench.tsx` 均为 `2667d07b61f8778b6379c4522877a1abdf6baa3b1c573f2c139a65e9c22f071f`。详见 `.tmp/e04b/logs/harness-integrity.log`。
- 旧、新归档都使用这个相同 harness，所以运行结果差异来自被测产品源码（`src/client/index.tsx`），不是筛选代码或测试版本差异。

**R01 对：**

- 将 `5b50678` 归档中的 `tests/browser/` 四个文件原样复制进旧归档（`926fc18`），未修改任何 harness 或测试；`5b50678` 自身已带 `RD_BROWSER_FILTER` 实现。
- 两侧 `run.mjs` SHA-256 均为 `0bbfbbbef6fc3d0be0e4f600740bd6a490bf6ff5cdcb59fa4871cd373a4a58d7`；`entry-workbench.tsx` 均为 `343e7ecaef39d7bebeef105482beeff058d36f7f56c754706296df3bdda7b883`。
- `git diff --stat 5b50678^ 5b50678` 显示产品源码仅 `src/client/index.tsx` 与 `src/client/inline-status-bar.ts`；`tests/browser` 资产已在旧归档对齐，`inline-status-bar` 的单元测试不参与浏览器套件。注册总数 27；上游 harness 的摘要行打印 `27 total`（注册数），实际匹配数以 `[filter] RD_BROWSER_FILTER="R01:": 5/27 tests` 与逐条 `PASS/FAIL` 为准。

## 3. A04 逐条旧失败 / 新通过（真实浏览器）

**命令**（各归档 `packages/research-desk` 目录；PowerShell；旧/新分别执行，日志在仓库根 `.tmp/e04b/logs/`）：

```powershell
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'A04:'
npm run test:browser
```

- 旧 `a04-old-browser.log`：`[filter] … 5/15 tests`，**0 passed, 5 failed, 5 selected (15 registered)**，退出码 1。
- 新 `a04-new-browser.log`：`[filter] … 5/15 tests`，**5 passed, 0 failed, 5 selected (15 registered)**，退出码 0。

| # | 用例（`A04:` 过滤匹配） | 旧归档 `f671071` 失败断言 / 行为（关键原文） | 新归档 `4a8619e` |
|---:|---|---|---|
| 1 | a slow `paper.open(A)` reply cannot replace the fast paper B that was opened last | `AssertionError [ERR_ASSERTION]: last-requested paper B stays visible`（`run.mjs:1808`）：慢 A 的迟到打开覆盖了最后请求的 B | PASS（2407 ms） |
| 2 | B loading window shows no A answer/citation/input and an early B question survives PDF load | `AssertionError [ERR_ASSERTION]: A chat draft is cleared before B is shown`；实际仍为 `'A_ONLY_DRAFT_7d2'`，期望为空串（`run.mjs:1904`）：切到 B 的加载窗口仍带 A 的问答草稿 | PASS（4741 ms） |
| 3 | delayed A1 summary/context/meta replies cannot overwrite reopened A2 | `AssertionError [ERR_ASSERTION]: A2 summary is still shown`（`run.mjs:2191`）：迟到 A1 的摘要/预读/元数据回包覆盖重新打开的 A2 | PASS（4523 ms） |
| 4 | a late A1 highlight list cannot overwrite reopened A2 highlights | `AssertionError [ERR_ASSERTION]: late A1 highlight did not replace A2`（`run.mjs:2325`）：迟到 A1 高亮列表替换了 A2 的高亮 | PASS（4132 ms） |
| 5 | closing the AI dock preserves a pending question; leaving cancels the Host chat job | `Error: Timed out after 5000 ms waiting for leaving the paper sends chat.cancel for the pending job`（轮询 `run.mjs:2400`）：关闭 dock 的保留行为虽可观察，但离开论文没有对挂起任务发 `chat.cancel` | PASS（3687 ms） |

**旧失败不是 harness 缺字段/缺模块：**

- 两侧日志都正常完成 fixture preflight（4730 字节、2 页、同一 sha256 前 16 位）、启动 bundled Chromium、起本地 HTTP 服务，并进入 5 条指定场景；旧日志没有任何 `TypeError`、模块解析失败、RPC 未实现或页面脚本异常，失败点全部是旧产品行为触发的目标断言/等待 `chat.cancel` 超时。
- 第 1–4 条是 `workbench` 真实 React/PDF.js 组件通过 mock RPC 延迟/乱序驱动后的 DOM/状态断言；第 5 条在旧版是“等不到目标 `chat.cancel`”，不是 harness 抛错；同一测试资产换到 `4a8619e` 后五条全部通过。
- 旧日志中的 `run.mjs` 行号对应的是临时归档里的 patched run；行号差异（如第 1 条 1808 与新日志 PASS 无断言路径无关）不改变用例内容，两侧 run SHA 相同。

## 4. R01 逐条对照（真实浏览器）

**命令**（各归档 `packages/research-desk` 目录，同样 PowerShell；旧/新分别执行）：

```powershell
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'R01:'
npm run test:browser
```

- 旧 `r01-old-browser.log`：`[filter] … 5/27 tests`，**1 passed, 4 failed, 27 total**，退出码 1。
- 新 `r01-new-browser.log`：`[filter] … 5/27 tests`，**5 passed, 0 failed, 27 total**，退出码 0（harness 的 `total` 打印的是注册数 27，非失败）。

| # | 用例（`R01:` 过滤匹配） | 旧归档 `926fc18` 结果 / 关键原文 | 新归档 `5b50678` | 旧败新成？ |
|---:|---|---|---|---|
| 1 | viewport and outer-container width changes keep the page-2 reading anchor | **FAIL**：`AssertionError [ERR_ASSERTION]: no sustained drift after viewport resize (bad=84/84, max=5.9px, last=5.9px)`（`run.mjs:3380`）：改视口/外容器宽度后锚点持续漂移，84 个采样全超限 | PASS（6586 ms） | **成立** |
| 2 | Escape closes the in-flow thumbnail rail without losing the reading anchor | **FAIL**：`AssertionError [ERR_ASSERTION]: Escape close keeps the anchor fraction (0.3546 → 0.1311)`（`run.mjs:3498`）：Esc 关占用文档流的缩略图轨后阅读位置比例从 0.3546 掉到 0.1311 | PASS（4036 ms） | **成立** |
| 3 | a wheel gesture during a layout transition takes over and cancels pending restores | **FAIL**：`AssertionError [ERR_ASSERTION]: user scroll is never pulled back to the pre-gesture anchor (set 1589.0, now 2060.0; timeline 7:2060)`（`run.mjs:3563`）：用户滚轮已把视口设为 1589，后续恢复事务把最终位置改成 2060，未尊重用户接管 | PASS（2967 ms） | **成立** |
| 4 | async translated-page growth does not jump the anchor row during the restore | **FAIL**：`AssertionError [ERR_ASSERTION]: the anchor-row text stays at its pre-click pane position after async growth (expected 362.6px, last=1133.4px, final=1496.0px; stale-fraction would be 1496px; trace: 12:35/854 142:35/854 … 1873:35/3523)`（`run.mjs:3688`；trace 中间采样见原始日志）：异步译文把页面增高后，旧版按陈旧比例恢复，锚点行最终跳到 1496px | PASS（3352 ms） | **成立** |
| 5 | a late translated page above the anchor does not push the reading text down | **PASS（4772 ms）**：旧版也通过该条；只说明该场景在 `926fc18` 已不失败/属于回归护栏 | PASS（4752 ms） | **否：两版均通过，不包装成旧失败** |

**判定与边界：**

- 前 4 条旧失败均为目标锚点事务/宽度/增高问题；同一测试资产换到 `5b50678` 后 5 条全部通过。日志无缺模块、脚本异常或浏览器启动失败，fixture、浏览器版本、`[filter]` 匹配数完全一致。
- 第 5 条如实保留为“旧、新均通过”，说明它不能作为旧败新成的证据；这 1 条旧通过不等于 R01 整体已通过（宽度/125% 等仍有其他缺口，见第 5 节）。
- R01 套件来自 `5b50678`，没有对测试体、entry 或产品源码做任何适配；两侧仅复用同一测试资产。

## 5. E04 覆盖状态更新（基于本证据包与前一 Node 证据包）

前一包 `docs/verification/2026-12-25-oldfail-newpass.md` 已有 4 项 P1 的旧败新成（A02、E03、T07、R05）与 T03 子缺陷；本包初始新增 **A04（P1，5/5 真实浏览器）** 与 **R01（P0，4/5 真实浏览器，1 条两版均过）**；§7 追加 **D04（P1，4/4 真实浏览器，另有诊断快照核对旧失败原因）**。

| P0 项（`docs/30` 共 8 项） | 旧败新成证据现状 | 说明 |
|---|---|---|
| T01 只翻译实际需要的块 | **仍缺** | 仍部分完成；媒体晚到只译/只补缺、真实两表组件回放未做；本包无对照 |
| T02 翻页回来保留已收中文 | 基线已明确完成 | 不适用；无须为已通过项制造旧失败 |
| T03 让用户看到翻译在等什么 | **仅子缺陷已有**（前包 Node 探针） | `idle/empty+total>0` 误报 0/N 可复现旧败新成；整项仍部分完成，简报/缓存/断网等未覆盖 |
| D01 禁止甲文草稿存乙文 | **仍缺** | 仍部分完成；override 二次外部改写 TOCTOU、无 A→B→A 回放等未做 |
| D02 筛选后批量只作用于明确选中项 | **仍缺** | 仍部分完成；无服务端校验/可展开选择范围/中途随筛选中止与浏览器零写入回放 |
| D03 只改标签保住页码/外部新标签 | **仍缺** | 仍部分完成；无状态基线冲突检测/600 ms 真实并发回放，旧 `note.meta.set` 未清 |
| R01 开合 AI/对照留在正在读段落 | **新增：4/5 条真实浏览器旧败新成** | 旧 `926fc18` 4 failed/1 passed，新 `5b50678` 5 passed；第 5 条两版均通过；R01 整项仍按原矩阵/实施记录的部分完成口径，不等同全部视觉/125%/真实桌面验收 |
| E01 按阶段记录首段等待时间 | **仍缺** | 仍部分完成；缺旧版对照、真实点击/提取/首段可见口径与桌面实测 |

补充：

- **P1 中 A04、D04 已补齐并成立**。前一包已覆盖 A02、E03、T07、R05；A04 见 §3，D04 见 §7；A01、A03 等仍未形成旧败新成对照（本包未做）。R02 的意图不属于本任务，未筛选/未重跑；不能把同提交里的 R02 新代码当成其已验收。
- **E04 仍不能判完成**：剩下 P0 中 T01、D01、D02、D03、E01 仍缺旧败新成记录（T02 基线已完成、无需旧败；T03 仅子缺陷；R01 有 4/5 条新对照但整项仍未闭环）。E04 还要求慢响应/乱序/断网/按键/连续滚动/缩放/重新挂载的开发构建与真实桌面重载分别记录；本包覆盖真实浏览器的 A04 切篇/迟回、R01 布局宽度/Esc/滚轮/异步增高子集，以及 D04 文档轮换/错配页/搜索/聊天 4 条；仍没有真实模型、真实 Obsidian 并发、桌面应用重载或断网。
- 可选附加项：本次未做 D01/D02 探针；未调用真实模型或接触凭据/vault。

## 6. 复现与保留材料

- **归档重建**：从仓库根执行 `git archive --format=zip -o .tmp/e04b/archives/<name>.zip <commit>`，解压到 `.tmp/e04b/<name>/`，在各目录 `npm ci --prefer-offline --no-audit --no-fund`。归档与 SHA 见第 2 节及 `.tmp/e04b/logs/archive-integrity.log`。
- **测试资产**：A04 旧归档需覆盖 `.tmp/e04b/a04-new/packages/research-desk/tests/browser/{run.mjs,entry-workbench.tsx,entry-bilingual.tsx,entry-library.tsx}`；随后对两侧 `run.mjs` 应用 `.tmp/e04b/patches/a04-filter-adaptation.diff`（只加 `RD_BROWSER_FILTER` 选择；diff 内的路径是 `a/run.mjs` / `b/run.mjs`，应在各归档的 `packages/research-desk/tests/browser` 目录内应用，或手工参考补丁）。R01 旧归档直接覆盖 `.tmp/e04b/r01-new/packages/research-desk/tests/browser/` 下同名测试资产即可。D04 旧归档直接覆盖 `.tmp/e04b/d04-new/packages/research-desk/tests/browser/` 下同名测试资产，无任何 harness 改动（见 §7）。
- **运行**：进入对应归档 `packages/research-desk`，设置 `$env:RD_BROWSER_FILTER='A04:'`（或 `'R01:'`），执行 `npm run test:browser`；完整原始终端输出就是第 1 节列出的四份 `*-browser.log`，包含失败堆栈与每条 PASS；未裁剪源日志。
- **保留目录（截至 A04/R01 对时）**：当时 `.tmp/e04b/logs/` 为 10 份文本日志：4 份 browser 输出 + 4 份 `npm ci` 输出 + `archive-integrity.log` + `harness-integrity.log`；`.tmp/e04b/patches/` 有 A04 原始 harness 与筛选补丁；`.tmp/e04b/archives/` 有当轮四份 zip 与四个解压归档。D04 追加后的新增日志、诊断快照、补丁和归档清单见 §7.5。所有 `npm ci` 安装与测试运行的 `node_modules` 只存在于 `.tmp/e04b` 各归档内。
- **隐私**：日志仅含合成 fixture、临时目录、本地 `127.0.0.1` 随机端口、mock RPC/组件断言；不含凭据、令牌、真实论文或用户 vault 内容。测试运行未使用真实模型、网络服务或真实 DSH 进程。

## 7. D04 追加对照：文档轮换后的 chunk / page / search / chat（真实浏览器）

### 7.1 隔离归档与测试资产

| 角色 | 请求引用 | 解析出的完整 commit | 归档 zip SHA-256 | 归档文件数 | 归档目录 |
| --- | --- | --- | --- | ---: | --- |
| D04 旧 | `aee2e3b^` | `ed1153bf960433b9727cdb2385f9187884247ee7` | `02E2A876BF6BA56203E09FAFECE37C6A17FC1D1CE353FF7890857754C6096EB3` | 317 | `.tmp/e04b/d04-old/` |
| D04 新 | `aee2e3b` | `aee2e3b3473b335ee4d14a7c769c8f106c9abce5` | `2709A9331C165D320CCA6072B8DC8DBBECEFF2223B425D2B87DA18F51E30146C` | 318 | `.tmp/e04b/d04-new/` |

- 追加日志写入已有 `.tmp/e04b/logs/archive-integrity.log` 的最后两行；zip 原件为 `.tmp/e04b/archives/d04-old.zip`、`d04-new.zip`。
- 两归档各自 `npm ci --prefer-offline --no-audit --no-fund`，均输出 `added 292 packages in 6s`；日志 `d04-old-npm-ci.log`、`d04-new-npm-ci.log`。
- **测试资产**：两侧统一使用 `aee2e3b` 的 `packages/research-desk/tests/browser/{run.mjs,entry-workbench.tsx,entry-bilingual.tsx,entry-library.tsx}`；旧归档由 `aee2e3b` 的这四个文件覆盖，未修改任何测试体、断言、entry 或 harness（该提交的 `run.mjs` 已原生支持 `RD_BROWSER_FILTER`）。两侧四个文件逐字节相同，关键 SHA-256：`run.mjs=2527751a053d0c29f57ad6eb6bebd89c6075897e56ae059e15e825adc26c0238`、`entry-workbench.tsx=57c666985743153b6d9aab695006d8fb65ddb2b81505c767bc1c7b1898924b9d`；另两个 entry 的哈希写入 `.tmp/e04b/logs/harness-integrity.log`。
- `aee2e3b` 相对父提交的产品源码差异为 `src/client/index.tsx`、`src/host/index.ts`、`src/host/rpc.ts`、`src/shared/errors.ts`（另加测试 `d04-document-chain.test.ts` 与两个浏览器资产）；测试资产已对齐，所以本对照的产品侧差异只来自这 4 个产品文件。该提交同时包含模型路由标题中的“official DeepSeek API route”改动，本次只运行 D04 mock RPC 场景，未验证或调用真实模型路由。
- 浏览器仍为归档内 Playwright 默认 bundled Chromium `161.0.8219.4`，fixture 为同一 2 页 / 4730 字节 / `sha256=e05979c1197dd0e8…`；无真实模型、真实 Host 或真实 vault。

### 7.2 运行命令与原始总结果

```powershell
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'D04:'
npm run test:browser
```

在旧/新归档各自的 `packages/research-desk` 下执行；PowerShell 退出码与完整输出保留如下：

- **旧** `d04-old-browser.log`：`[setup] tests: 33`、`[filter] RD_BROWSER_FILTER="D04:": 4/33 tests`；四条均 `FAIL`，汇总 **`0 passed, 4 failed, 33 total`**，退出码 **1**。失败时间分别为 15685 / 15693 / 16584 / 16657 ms。
- **新** `d04-new-browser.log`：同一 `4/33 tests`；四条 `PASS`（1545 / 776 / 1692 / 1756 ms），汇总 **`4 passed, 0 failed, 33 total`**，退出码 **0**。

### 7.3 逐条对照与旧失败原因核对

旧日志只显示等待目标状态超时，**不能只凭超时判旧败**。为此在官方旧运行之后，另在临时旧归档 `run.mjs` 的失败产物捕获处加了仅用于诊断的 `try/catch`：保存该页 `__RD_TEST__.snapshot()`、页面/画布与文本片段到 runDir，并重跑同一 `D04:` 筛选；用例断言、RPC mock、entry、产品源码仍未改。诊断输出为 `d04-old-diagnostic.log`，快照/页面文本复制到 `.tmp/e04b/logs/d04-old-diagnostics/`；官方 `d04-old-browser.log` 仍来自未插桩的原始测试资产。诊断后已恢复旧归档 harness，SHA-256 与新版完全相同（`2527751a…c0238`）；诊断改动 diff 在 `.tmp/e04b/patches/d04-old-diagnostic-adaptation.diff`，备份为 `d04-old-run.original.mjs`。

| # | 用例（`D04:` 过滤匹配） | 旧归档 `ed1153b` 结果与原始失败文本 | 旧客户端的真实行为（诊断快照/DOM/源码核对） | 新归档 `aee2e3b` |
|---:|---|---|---|---|
| 1 | changing the PDF between chunks aborts assembly and a reopen loads the new document | **FAIL** 15685 ms：`Error: Timed out after 15000 ms waiting for D04 chunk mismatch returns to library with recovery notice` | `workbench-d04-chunks.diagnostic.json`：`readerBack:true`、两页均有 `painted:1` canvas、`bodyFlags.originalChanged:false`、`errors:[]`。`paper.pdfChunk` 共 3 条（offset 0/1800/3600）全部 `ok:true`，payload 只有 `{id,offset,length}`，**没有 `expectedDocumentKey`**。所跑场景在首块后把 mock 身份切到 v2；旧客户端既不 pin 旧 key，也不丢弃不匹配 chunk，三次都当成功继续组装/绘制，从未返回论文库或显示“原文已变化” | **PASS**（1545 ms） |
| 2 | a page reply carrying a mismatched document key is discarded before a new canvas is published | **FAIL** 15693 ms：`Error: Timed out after 15000 ms waiting for D04 page mismatch leaves the reader with notice` | `workbench-d04-page.diagnostic.json`：`readerBack:true`、page 1/2 均 `painted:1`、`bodyFlags.originalChanged:false`、`errors:[]`。`paper.page` 仅 1 条 `ok:true`，payload `{id:"fixture-paper",page:2}`，**无 `expectedDocumentKey`**；旧客户端源码 `.then` 对 `response?.page` 无文档校验，直接把排队注入的伪造 `document.contentKey="fixture-parser:fixture-paper-forged"` 回复当作成功并接受页面。`forgedPageVisible:false`——画布仍由实际 fixture 字节绘制，**不声称伪造文本被显示**；缺陷是回包未被拒绝并向阅读器发布/继续阅读、无退回或提示 | **PASS**（776 ms） |
| 3 | a search request pinned to the old PDF is rejected and returns to the library | **FAIL** 16584 ms：`Error: Timed out after 15000 ms waiting for D04 search mismatch returns to library` | `workbench-d04-search.diagnostic.json`：`readerBack:true`、`bodyFlags.d04V2SearchResult:true`、`originalChanged:false`、`errors:[]`。`paper.search` 1 条 `ok:true`，payload 只有 `{id:"fixture-paper",query:"D04 search"}`，**没有 `expectedDocumentKey`**；旧页面实际显示 `第 1/1 处 · 第 1 页：D04 document v2 search match`。旧客户端把轮换后 v2 文档的搜索结果当作成功结果继续显示，没有拒绝/回库 | **PASS**（1692 ms） |
| 4 | `chat.start` for the old PDF is rejected before creating a job or showing an answer | **FAIL** 16657 ms：`Error: Timed out after 15000 ms waiting for D04 chat.start mismatch returns to library` | `workbench-d04-chat.diagnostic.json`：`readerBack:true`、`bodyFlags.staleChatQuestion:true`、`bodyFlags.staleChatAnswerShown:true`、`originalChanged:false`、`errors:[]`。`chat.start` 1 条 `ok:true`，payload `{id:"fixture-paper",question:"D04_STALE_CHAT_QUESTION",mode:"explain"}`，**没有 `expectedDocumentKey`**；随后 `chat.poll` 也 `ok:true`（`jobId:"a04-job-1"`）。旧页面已显示该问题及 `A04 answer for fixture-paper`：旧客户端创建任务并继续轮询，未拒绝也未提示文档已变化 | **PASS**（1756 ms） |

**为什么这不是 harness“缺少旧版字段”造成的假失败：**

- 两侧使用同一测试资产（4 个文件哈希相同）和正常 fixture/浏览器；旧日志没有编译失败、RPC 方法不支持、页面 `pageerror`/`console.error` 或 `snapshot.errors` 非空。旧运行完整走到 4 个目标场景并实际完成 UI 操作（滚动/输入搜索/点发送）。
- 该 mock 有意只在新客户端携带 `expectedDocumentKey` 且它与当前身份不符时返回 `ERR_DOCUMENT_CHANGED`；**不携带该字段时按旧兼容协议返回成功**（`entry-workbench.tsx:421-433` 的 `if (typeof expectedDocumentKey === 'string')` 契约）。这正对应“旧客户端没有 pin/校验、由未保护兼容路径继续工作”的前提；旧客户端并非因新字段存在而崩溃或拿不到回复，而是如 §7.3 第 3 列实际把错配 chunk/page/search/chat 当成功继续使用。
- 新版在同一 mock 下使用/校验文档键，4 条各自在约 0.8–1.8 秒内完成拒绝/退回/提示，且日志无 `errors` 断言失败。两侧唯一变量是产品源码（测试资产已统一）。
- 四条旧版全部失败、新版全部通过；**无旧版意外通过**。但这只覆盖 D04 的这 4 条浏览器场景，不等同所有 D04 边界（如真实 Host 文件替换、写回/摘要/高亮/其它 RPC 等）都已完成验收。

### 7.4 E04 覆盖状态（纳入 D04 后）

- **P1 新增成立**：D04 的 4/4 条真实浏览器旧败新成；加上 A04（5/5）以及前一包 A02、E03、T07、R05，现有 6 项 P1 有真实运行对照记录。D04 修复提交中的模型路由部分未做真实模型验收；A01、A03 等仍未形成旧败新成记录。
- **P0 状态不变**：8 项中 R01 有 4/5 条真实浏览器旧败新成（第 5 条两版均过）；T03 仅前一包 Node 子缺陷旧败新成；T02 审计基线已完成、无需旧败；**仍缺旧败新成的 P0 是 T01、D01、D02、D03、E01**。D04 属 P1，不补上这些 P0 缺口。
- **E04 仍部分完成**：真实浏览器层已覆盖 A04、R01、D04 的关键场景；仍缺 D01–D03/T01/E01 等旧/新对照，以及开发构建/桌面重载、断网、按键、连续滚动/缩放、真实模型与 Obsidian 并发写等分项验收。

### 7.5 D04 保留材料

- 新增日志（`.tmp/e04b/logs/`）：`d04-old-npm-ci.log`、`d04-new-npm-ci.log`、`d04-old-browser.log`、`d04-new-browser.log`、`d04-old-diagnostic.log`（追加后该目录共 15 份文本日志；`archive-integrity.log`、`harness-integrity.log` 已追加 D04 记录）。
- 旧运行官方产物：`.tmp/e04b/logs/d04-old-artifacts/`（四条场景的 `.png/.txt` 截图与页面文本，从保留的临时 runDir 复制）；诊断产物：`.tmp/e04b/logs/d04-old-diagnostics/`（4 份 `*.diagnostic.json` 完整 RPC/错误/页面标志及 4 份 `.txt`）。
- 归档与解压目录：`.tmp/e04b/archives/d04-old.zip`、`d04-new.zip`、`.tmp/e04b/d04-old/`、`.tmp/e04b/d04-new/`；完整 commit/zip 哈希见 §7.1、`archive-integrity.log`。
- 诊断补丁/原文件：`.tmp/e04b/patches/d04-old-diagnostic-adaptation.diff`、`.tmp/e04b/patches/d04-old-run.original.mjs`；该临时插桩只写失败产物，不改断言/产品/mock；旧归档已恢复为与新版相同的原始 `run.mjs` 哈希。全部运行未接触凭据、真实模型或用户 vault。
