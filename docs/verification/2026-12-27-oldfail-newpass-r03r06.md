# E04 第五批真实浏览器旧版失败 / 新版通过对照：R03、R06（及可选 R04、A03、T09）（2026-12-27）

> **范围**：对照一 R03/R06 必做；对照二 R04/A03/T09 为可选追加，已完成浏览器层。只新建本文件与 `.tmp/e04e/`；未读/复制工作区源码作为证据，未改现有产品/测试/已有 docs，未提交，未调用真实模型。
>
> **提交**：运行开始 HEAD=`38c1741`（docs）。对照一旧 `f1e202e^` 实际解析为 `4e2743877bd80ed1dedbd7ff9810e650ff6c30ed`、新 `f1e202e1a2b20206d877924252d2ad3c89fc336a`；对照二旧 `28866d8^` 实际为 `cd36e77e94b116055654455f0f893c0c100a62df`、新 `28866d8774a1e5e722ddaa25af3ae83be5345929`。`f1e202e..cd36e77` 只有 docs/CHANGELOG/README 与浏览器 README 变更，产品代码相同。四侧全部从 `git archive` 导出干净归档。

## 1. 结论摘要

| 对照 | 过滤 | 旧版 | 新版 | 判定 |
|---|---|---|---|---|
| **对照一：R03/R06** | `R03:|R06:`，6/61 | **0 passed / 6 failed**，exit 1 | **6 passed / 0 failed**，exit 0 | **6 条均旧失败、新通过**：R03 两条直接布局/交互失败；R06 菜单越界、中文高亮说明缺失、工具栏不跟随均直接；焦点陷阱/inert 因旧版先在菜单断言失败而未被该条实际验证 |
| **对照二：R04/A03/T09** | `R04:|A03:|T09:`，9/70 | **5 passed / 4 failed**，exit 1 | **9 passed / 0 failed**，exit 0 | **A03 两条直接旧败新成**（下一处搜索未清 citation、迟到引文覆盖新搜索状态）；**R04 两条旧失败只卡在新的渲染探针缺失，不计旧败新成**；旧版另有 A03 两条、T09 两条、R04 一条均通过，列为回归护栏 |

## 2. 归档、构建与测试资产

| 角色 | 引用 | 完整 commit | zip SHA-256 | 文件数 | 归档目录 |
|---|---|---|---|---:|---|
| 对照一旧 | `f1e202e^` | `4e2743877bd80ed1dedbd7ff9810e650ff6c30ed` | `65EC69841D96642974A04E06D4598991E6A4AB65DAE7BCAD2909668418BCF6ED` | 328 | `.tmp/e04e/c1-old/` |
| 对照一新 | `f1e202e` | `f1e202e1a2b20206d877924252d2ad3c89fc336a` | `06B945F95B9F8C6583BE7488B6F264FD0E620376B7C1C7E6177A39F86C393EB1` | 331 | `.tmp/e04e/c1-new/` |
| 对照二旧 | `28866d8^` | `cd36e77e94b116055654455f0f893c0c100a62df` | `3B8AB986A8C38D845C6DC317C073C32183DEB2E1F3E73FB50D64FA0DC8262E84` | 334 | `.tmp/e04e/c2-old/` |
| 对照二新 | `28866d8` | `28866d8774a1e5e722ddaa25af3ae83be5345929` | `80CB82AE8C6BECB18B933648D1F5E72EC7B517A3465D8A4549952408B3649B80` | 346 | `.tmp/e04e/c2-new/` |

- zip 在 `.tmp/e04e/archives/`，清单 `logs/archive-integrity.log`。四侧分别独立 `npm ci --prefer-offline --no-audit --no-fund`，均 `added 292 packages`（旧/新 c1 6s/6s，c2 旧/新 6s/7s），日志 `c1-old-npm-ci.log`、`c1-new-npm-ci.log`、`c2-old-npm-ci.log`、`c2-new-npm-ci.log`。
- 四侧各自 `npm run build` exit 0：c1 旧 `index 455.9 / client 1063.5 / client.pdf 2762.0 KB`、c1 新 `472.3 / 1093.6 / 2762.0 KB`；c2 旧 `472.3 / 1093.6 / 2762.0 KB`、c2 新 `487.3 / 1099.3 / 2762.0 KB`。日志 `c1-old-build.log`、`c1-new-build.log`、`c2-old-build.log`、`c2-new-build.log`。
- **测试资产统一**：对照一把 `f1e202e` 的 `tests/browser` 整组复制到 c1-old；对照二把 `28866d8` 的 `tests/browser` 整组复制到 c2-old。只改临时归档测试资产，未改断言、mock、entry 或旧产品源码；两侧 5 个文件均逐字节一致（`logs/harness-integrity.log`）：
  - c1：`run.mjs=f09b4097…5c0593`，`entry-workbench.tsx=97cbf19c…6e3e0`，`entry-library.tsx=c1a31eec…f60cd7`，`entry-bilingual.tsx=c8818f69…fbcfd546`，`README.md=0542f141…b34327`。
  - c2：`run.mjs=7a2a9a2f…72873232`，`entry-workbench.tsx=ae77c230…7e93989`，`entry-library.tsx=c1a31eec…f60cd7`，`entry-bilingual.tsx=c8818f69…fbcfd546`，`README.md=98ccb7a6…0e42610b`。
- 两侧 native `RD_BROWSER_FILTER` 直接可用，无需筛选补丁；环境为归档内 bundled Chromium `161.0.8219.4`、真实 React 18、mock RPC/PDF.js、合成 2 页/4730 字节 fixture（`sha256=e05979c1197dd0e8…`）；无真实模型/网络/vault/桌面。

## 3. 对照一：R03/R06 真实浏览器

```powershell
# c1-old / c1-new 的 packages/research-desk 下
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'R03:|R06:'
npm run test:browser
```

- 两侧 `[setup] tests: 61`；`[filter] RD_BROWSER_FILTER="R03:|R06:": 6/61 tests`。旧 `logs/c1-old-r03r06.log`：**0 passed, 6 failed**；新 `logs/c1-new-r03r06.log`：**6 passed, 0 failed**。
- 官方旧失败截图/文本在 `.tmp/e04e/logs/c1-old-artifacts/`（10 个 PNG/TXT，对应 5 个 withPage slug；首条 R03 在 withPage 外断言失败）。新侧全过，无失败 artifacts。

### 3.1 旧版只读诊断（仅临时 c1-old 测试 harness）

针对 R06 旧失败/超时，在临时 c1-old `run.mjs` 的 `withPage` catch 追加只读 DOM 诊断：保存 `[data-rd-highlight-status]` 的文字/role/aria-live/矩形、各 mirror 的 `data-rd-*` 属性、菜单矩形、对话框/焦点；不改测试、mock、entry、产品。以 `RD_BROWSER_FILTER='R06:'` 复跑：`logs/c1-old-r06-diagnostic.log` 仍 4 条 R06 全失败；JSON/TXT 复制到 `.tmp/e04e/logs/c1-old-r06-diagnostics/`（4 JSON + 4 TXT）。补丁 `patches/c1-old-diagnostic-adaptation.diff`、备份 `patches/c1-old-run.original.mjs`；诊断后旧 harness 已恢复，SHA-256 与新侧相同（`f09b4097…5c0593`）。正式 `c1-old-r03r06.log` 来自未插桩原始资产。

### 3.2 旧 6 条逐条与新通过

| # | 用例 | 旧 `4e27438` 原始结果与诊断 | 新 `f1e202e` | 归因 |
|---:|---|---|---|---:|---|
| 1 | `R03: unified reading width plan keeps 840/1024/1366/1600 layouts, docks and topbar reachable` | **FAIL** 48504 ms。`AssertionError`: 840x900 inline+AI / AI→thumbs / thumbs→AI 等 blocked topbar controls，命中标签 `chat-dock`；840 可见阅读宽仅 **250.0 < 420**（page 732，chat overlap 286，thumbs overlap 204）；“both docks stayed open with text overlap”；1024 可见宽 397<420、chat dock 宽 **369 != planned 340**、pane reserved 216 vs observed in-flow docks 0；1366 AI→thumbs chat overlap 0/thumbs overlap 162 等，最终数组非空 | PASS 47643 ms | **直接旧缺陷成立**：宽度计划/顶栏可达/双抽屉与阅读区几何真实失败，不是选择器或夹具差异 |
| 2 | `R03: 125 percent zoom-equivalent viewports and DSH sidebars keep text readable and docks coherent` | **FAIL** 35303 ms。点击 `[data-rd-reader-topbar]` 的“关闭 AI”反复被阻挡：`<div data-rd-chat="1">` 子树 intercepts pointer events；多次重试后 click 超时。旧 artifact `r03-zoom-sidebar` 可见“关闭 AI”仍在但被 chat 覆盖 | PASS 59580 ms | **直接旧缺陷成立**：等价 125% 视口/侧栏下 AI dock 覆盖顶栏控件，交互被拦截 |
| 3 | `R06: notes dialog starts inside, traps focus, makes the page inert and returns focus at 840 px` | **FAIL** 2620 ms：`AssertionError: 840 reader menu stays fully in the viewport ({"left":-40.34375,"top":94,"right":148.34375,"bottom":172,"barBottom":99,"inside":false,"viewport":{"width":840,"height":900}})`。诊断：焦点在“笔记与摘要”按钮，`[role=menu]` 同一矩形，dialog=null | PASS 5462 ms | **旧菜单越界直接成立**；该条在打开 notes 对话框前就失败，因此**旧版 focus trap / inert / 焦点归还未被独立验证**，不能由本失败额外声称这三项也坏了 |
| 4 | `R06: Chinese highlight ambiguity stays visible and stale/untraceable highlights explain themselves in a live region` | **FAIL** 2790 ms：`AssertionError: null !== '1'`（`validMirror.total` 期望 `'1'` 实为 null）。诊断 valid 用例旧 mirror 有 `data-rd-zh-highlights="1"`，没有 `data-rd-zh-highlight-total/issues` 属性；旧 `[data-rd-highlight-status]` 存在但 `role:null,aria-live:null`，文字仅“已恢复 1 条高亮”，矩形 top=-59（在视口外） | PASS 9617 ms | **旧失败成立但需精确归因**：`null !== '1'` 是旧产品不产出新计数契约；同时诊断直接确认旧没有 live-region 语义，仅有滚动离开视口的恢复数量。不能把 `null !== '1'` 单独说成高亮画错；旧 native 高亮后续断言未走到。夹具/翻译正常（旧确实恢复并 matched=1） |
| 5 | `R06: persistent Chinese-highlight notice stays behind the notes modal and survives closing it` | **FAIL** 21717 ms：`Timed out after 20000 ms waiting for R06 stale highlights reported before opening the modal`。诊断 `?zhhl=stale`：旧两页 mirror `data-rd-zh-highlights="0"`、无 `issues="4"`；`[data-rd-highlight-status]` `role:null,aria-live:null`，文字仅“已恢复 4 条高亮”，top=-59；`bodyFlags` 中“原位置不再匹配/引文已变化或缺失/缺少块位置”均 false。旧 artifact 文本也只显示“已恢复 4 条高亮” | PASS 2664 ms | **直接旧缺陷成立**：旧产品没有把失效/歧义高亮缺失及原因呈现到有 role=status/aria-live=polite 且可见的 live region；不是 fixture 未加载（旧 consuming `zhhl=stale` 并显示恢复 4 条）。新通过包含角色、可见性、五类说明、置于模态之下、关闭后仍保留 |
| 6 | `R06: selection toolbar and translation popover follow a visible anchor, avoid the sticky bar and close when hidden` | **FAIL** 3682 ms：`AssertionError: toolbar follows the selection upward (314.9 → 314.9)`。诊断旧 live 仍为通用高亮状态，mirror highlights=0；不是选择/翻译未渲染超时 | PASS 6783 ms | **直接旧缺陷成立**：选区上移后浮动工具栏位置不跟随可见锚点，仍停原 top 314.9 |

**对照一小结**：旧 6/6 均失败、新 6/6 均通过；R03 两条及 R06 的菜单越界、缺失 live region/问题说明、工具栏不跟随均有直接断言/只读 DOM 证据，属于真实目标缺陷或明确的可访问性缺失。R06 焦点陷阱/inert/归还与 native range 后续步骤没有在旧版实际跑到，本报告不外推；但没有任何旧失败是因为新 mock 方法缺失、编译失败或 fixture 不识别。

## 4. 对照二（可选追加）：R04/A03/T09 真实浏览器

```powershell
# c2-old / c2-new 的 packages/research-desk 下
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'R04:|A03:|T09:'
npm run test:browser
```

- 两侧 `[setup] tests: 70`；`[filter] RD_BROWSER_FILTER="R04:|A03:|T09:": 9/70 tests`（R04 3、A03 4、T09 2）。旧 `logs/c2-old-target.log`：**5 passed / 4 failed**，exit 1；新 `logs/c2-new-target.log`：**9 passed / 0 failed**，exit 0。
- 旧失败 artifacts 8 文件保留 `.tmp/e04e/logs/c2-old-artifacts/`。本轮未另写 Node 探针；以下归因来自原始断言、旧文本 artifact、两侧源码探针引用核对。

| # | 用例 | 旧 `cd36e77`（产品=f1e202e）实测 | 新 `28866d8` | 旧败新成判定 |
|---:|---|---|---|---:|---|
| 1 | `R04: chat draft is isolated in a memo composer; long Markdown and page slots are not re-rendered while typing` | **FAIL** 2413 ms：`AssertionError: streaming poll updates re-render this one message (markdown events=0)`。它先完成到最终 64 个 `h3`、拿到 messageId，再因新渲染探针无事件失败 | PASS 3030 ms | **未形成旧败新成（性能探针缺失）**：旧产品源码完全没有 `__RD_CHAT_RENDER_PROBE__` 上报（新 `src/client/chat-perf.ts` 才提供）；旧渲染是否多次重渲染/草稿打字是否隔离，旧版无法由该零事件判定。旧并非流式失败或编译失败，不能把探针缺席当性能缺陷 |
| 2 | `A03: search selection, citation mark, return viewport and next/re-search precedence replay` | **FAIL** 22401 ms：`Timed out after 20000 ms waiting for A03 next match clears the citation mark and paints page 2 search`。旧 artifact 显示页码已到 `第 2 / 2 页`，但状态仍“已跳到第 1 页并高亮引文…”，未达到 `!returnVisible && counter==='2/2' && status.startsWith('第 2/2 处 · 第 2 页：page')`，临时 citation/return 未清除、新搜索状态未成立 | PASS 2155 ms | **直接旧缺陷成立**：显式下一处搜索是新搜索步骤，旧仍保留临时引文定位/未正确进入第 2/2 搜索状态；不是夹具未加载，旧确实翻到 page 2 |
| 3 | `A03: a late old search result never overwrites a citation that won in the meantime` | **PASS** 3448 ms（日志 `staleFinished=3209 citationFinished=1904.8`） | PASS 3247 ms | 两版均过，回归护栏，不计旧败 |
| 4 | `A03: slow search A resolving after fast search B cannot overwrite B results or paint` | **PASS** 2319 ms（`AFailed=2055.1 BFinished=1101.2` 日志记 A discarded） | PASS 2296 ms | 两版均过，回归护栏，不计旧败 |
| 5 | `A03: a late in-flight citation jump cannot mark or paint over a newer search step` | **FAIL** 3140 ms：`AssertionError: late citation jump cannot overwrite newer search status (got 引文临时定位 · 第 1 页 · 用户搜索已保留)`，`false !== true` | PASS 3068 ms | **直接旧缺陷成立**：较新的搜索步骤之后，旧迟到 citation jump 仍把状态改成“引文临时定位 · 第1页”，覆盖新搜索状态；新不覆盖 |
| 6 | `T09: slow selection A is superseded by fast B and its late success never overwrites B` | **PASS** 2533 ms | PASS 2471 ms | 两版均过，回归护栏，不计旧败 |
| 7 | `T09: stale selection A failure after fast B success does not replace B or offer its retry` | **PASS** 2382 ms | PASS 2394 ms | 两版均过，回归护栏，不计旧败 |
| 8 | `R04: Shift+Enter and IME composition never submit early; draft edits leave memoized answers untouched` | **FAIL** 1885 ms：`AssertionError: The expression evaluated to a falsy value: assert.ok((shiftProbe.renders.composer ?? 0) > 0)`。在此之前 Shift+Enter 输入值、焦点、答案 DOM 节点 identity、text 未变、页面节点 identity、message/markdown/chat-list 重渲染为 0 等**功能断言已全部通过** | PASS 3236 ms | **未形成旧败新成（性能探针缺失）**：失败只在新探针 composer 计数为 0；旧源码没有该探针。旧实际键盘值/焦点/节点复用已通过，不能把缺少上报说成 IME 提前提交或草稿破坏；新侧完整验证 |
| 9 | `R04: closing and reopening the dock keeps a non-pending draft and the quote chip still focuses its input` | **PASS** 1650 ms | PASS 1584 ms | 两版均过，回归护栏，不计旧败 |

**对照二小结**：9 条中旧 5 通过、4 失败；4 个旧失败里 **2 条 A03 直接旧败新成**，**2 条 R04 只因旧产品不产生新性能探针事件**，不纳入旧败新成。两个 T09 旧也通过，故本轮没有形成 T09（选择 A/B 乱序）的旧败新成证据；新侧 9/9 通过只证明当前版本行为。未据此宣称 R04 性能问题已被旧败新成证明。

## 5. E04 覆盖更新与边界

- **P0**：不新增 P0 项；沿用第四轮，P0 8 项中仅 **E01** 仍缺旧败新成对照（T02 基线完成、T03 仅子缺陷、D03 部分、R01 为 4/5、T01/D01/D02 已成立）。
- **P1 R03/R06**：**新增真实浏览器旧败新成 6/6**：R03 宽度计划/顶栏可达/双抽屉与 125% 等价缩放交互 2 条直接；R06 菜单视口越界、失效中文高亮说明缺失及 live region 不可访问、工具栏不跟随 3 类直接。焦点陷阱/inert/归还、native range 未在旧版实际跑到，不计为已证明旧缺陷。真实桌面 125% DPR、实际 Obsidian 侧栏仍无，等价 viewport 不是桌面实测。
- **P1 A03**：**新增真实浏览器直接旧败新成 2 条**（下一处搜索未清 citation、迟到引文覆盖新搜索状态）；另 2 条旧也通过（旧搜索晚回包/快慢搜索顺序）只作护栏。A03 其它跨页/持久化/真实点击文本选择边界未由此全部覆盖。
- **P1 R04**：旧 3 条中 1 条通过、2 条失败但仅性能探针缺失，**本轮未形成旧败新成**；不能说旧版打字会重渲染或 IME 失败。新探针测量通过不等同真实用户输入/慢设备帧率。
- **P1 T09**：旧 2 条均通过，**本轮未形成旧败新成**；新 2 条通过仅说明新版保持/加强，A/B 乱序旧缺陷未由本浏览器夹具复现（可能旧版已覆盖该子场景，未另做旧版失败探针）。
- **E04 整体仍未关闭**：P0 旧败新成仅余 E01，不代表所有 P1 已有旧败证据；R04/T09 未成立，D03 仍部分，真实模型、真实 Obsidian 多进程并发、真实桌面重载/DPI 与完整人工验收仍缺。

## 6. 保留材料（均在 `.tmp/e04e/`）

- `archives/{c1-old,c1-new,c2-old,c2-new}.zip`；`c1-old/`、`c1-new/`、`c2-old/`、`c2-new/` 干净归档（各自 npm ci/build，测试资产已统一；c1-old 仅诊断期间临时插桩，已恢复）。
- `logs/archive-integrity.log`、`logs/harness-integrity.log`；四份 npm-ci、四份 build 日志。
- 对照一：`logs/c1-old-r03r06.log`、`logs/c1-new-r03r06.log`；`logs/c1-old-r06-diagnostic.log`；`logs/c1-old-artifacts/`（10 PNG/TXT）；`logs/c1-old-r06-diagnostics/`（4 JSON + 4 TXT，只读 DOM 快照）；补丁/备份 `patches/c1-old-run.original.mjs`、`patches/c1-old-diagnostic-adaptation.diff`。
- 对照二：`logs/c2-old-target.log`、`logs/c2-new-target.log`；`logs/c2-old-artifacts/`（8 PNG/TXT，4 个旧失败场景）；未改 c2 harness。
- 所有证据仅含合成 fixture、测试标题/摘要/引文文本、临时目录路径；无凭据、真实论文或用户数据。
