# 浏览器层测试（`tests/browser`）

本目录是仓库中**唯一**的浏览器测试层（不使用 Vitest 浏览器模式）：用真实 React 18 组件与真实 PDF.js，
在无头 Chromium 中运行可离线重复的组件/交互回归。它不是真实 DSH 桌面、真实模型或真实 Obsidian 的验收。

## 运行

```powershell
# 在仓库根目录（等价于 npm run test:browser -w @local/research-desk）
npm run test:browser
```

全部用例通过时才以 `0` 退出；任一断言失败返回 `1`，并打印断言与浏览器诊断。默认按顺序尝试 Playwright
随包 Chromium（可用 `npx playwright install chromium` 安装随包浏览器）→ 系统 `chrome` → `msedge`；
也可用环境变量强制指定已安装的通道：

```powershell
$env:RD_BROWSER_CHANNEL = 'chrome'   # 可选 chrome / msedge；chromium 或不设置则优先随包 Chromium
npm run test:browser
```

2026-12-25 审计时（HEAD `34747a4`）本套件使用随包 Chromium 161.0.8219.4 与自生成的 2 页、4730 字节
fixture，**10/10 通过**；完成 A04（5）、T09（1）、R05（4）、R01/R02（7）、L02（2）整改后为
**29/29 通过**；预期总数由 `run.mjs` 的 `test(...)` 注册数决定。新增、拆分或移动用例时同步更新
本文件清单与 [35 项状态矩阵](../../../../docs/verification/2026-12-25-closure-matrix.md)。

## 实际运行内容

`run.mjs` 用仓库已有的 esbuild 把三个入口及真实 `src/client` 组件、React 18.3.1、ReactDOM 与真实
PDF.js chunk（`src/client/pdf/entry.ts`，内含内联的 pdf.js worker/wasm 资源）打包到系统临时目录。
本地 `127.0.0.1` 临时端口 HTTP 服务提供 HTML、bundle 与生成的 fixture PDF；每条用例起一个全新的
无头浏览器上下文。成功时删除临时目录，失败时保留目录并打印路径及截图/页面文本供排查。

`buildSuites()` 注册的 **3 个入口**：

| 入口文件 | 套件名 | 用途 |
|---|---|---|
| `entry-workbench.tsx` | `workbench` | 真实 `Workbench` / 阅读器 / 吸顶工具条 / 对照状态与窄窗切换；种子 mock 论文库与按方法延迟的 mock RPC |
| `entry-bilingual.tsx` | `bilingual` | 真实 `renderPage` + `translationGraphics` + `BilingualMirrorPage` + 真实 `extractBilingualPage`；合成段落，可延迟或强制某次 `translate.inline` 失败 |
| `entry-library.tsx` | `library` | 真实 `LibraryWorkspace` + 120 篇 mock 分页论文库；卸载重挂后保留滚动、选中与未保存属性草稿 |

浏览器内只 mock RPC 传输和确定性 fixture 数据/占位中文；组件行为、DOM、React 与 PDF.js 绘制均为真实执行：

- `tests/helpers/mini-pdf.mjs`：纯源码确定性生成的 2 页 PDF（4730 字节），含标题/作者/摘要、双栏正文、
  独立数学字体显示公式行、矢量图、图注与第 2 页正文；只用标准 Type 1 字体，不读取、不入库、不提供任何
  外部或版权 PDF。`tests/fixtures/*.pdf` 不参与本套件，测试内全部正文均为本 fixture 自写。
- `entry-workbench.tsx`：注入假 vault 记录与按方法延迟（`?delay=method:ms,...`）；对应用例还会按需要
  注入单次 `translate.inline` 延迟/失败。
- `entry-bilingual.tsx`：真实 PDF.js 抽取/渲染 + `BilingualMirrorPage`；支持延迟与可选失败
  （`?delay=...,failCall=N`）。占位中文只供测试。
- `entry-library.tsx`：真实 `LibraryWorkspace` + 120 篇 mock 库与确定性 mock RPC；通过卸载/重挂模拟从
  阅读器返回并断言恢复多页、滚动、选中与属性草稿。

## 已覆盖用例（46 项；2026-12-25 第三批续作后）

| 序号 | 用例名（`run.mjs` 注册名） | 入口 | 断言重点 |
|---:|---|---|---|
| 1 | `workbench: delayed library.query keeps the shell empty then renders the seeded paper` | workbench | `library.query` 延迟时先出现工作台空壳，不提前渲染论文；查询/详情调用计数与延迟结束后才显示种子论文标题、作者与打开入口 |
| 2 | `workbench: opening the fixture uses real PDF.js for the painted canvas and selectable text` | workbench | 点击打开后经真实 `paper.pdfChunk` 取得 fixture，真实 PDF.js 绘制第 1 页（`canvas[data-painted="1"]` 非空深色像素）并生成可选文字层；核对 RPC 顺序/载荷、页数与 PDF.js 计数 |
| 3 | `bilingual: opt-in diagnostics correlate client stages and stay silent when off` | bilingual | 关闭诊断时无 `diagnostics.record` 且载荷无 `requestId`；开启后真实组件上报 `request-start/layout-ready/queue-start/first-paint/page-end` 等同 requestId 阶段、顺序正确、字段受白名单限制且不泄漏论文/译文文本 |
| 4 | `bilingual: real extraction keeps lanes/formula and renders delayed batches progressively` | bilingual | 真实 PDF.js 抽取保留双栏（首批 6 块 + 剩余 4 块）；公式显示行保留为原图裁片且不送译；延迟下首批先出现中文，第二批未回时已有部分中文，随后补齐；断言请求批与送译单元 |
| 5 | `bilingual: a failed second batch keeps completed blocks and retry requests only unfinished units` | bilingual | 第二批 `translate.inline` 失败时已成功块保留、失败块出现占位/重试入口；点重试只请求未完成单元，不重发成功块并清除失败状态 |
| 6 | `bilingual: leaving during a batch keeps accepted text and returning skips it` | bilingual | 真实组件离页期间在途回包被接受并保留（6 块）；返页只补剩余（4 块），已接受块不重复请求（无重复 id） |
| 7 | `workbench: inline translation toolbar shows real progress and stops safely` | workbench | 点「中英对照」后吸顶栏内真实进度/在途文案出现；点「停止」后晚到回包不发布、保留已接受段；点补译只补缺失并完成；错误不再使页面永远显示忙碌 |
| 8 | `workbench: sticky reader bar keeps primary actions in view on a scrolled page` | workbench | 1440 宽长页滚动 900 px 后单条吸顶栏仍在视口顶部且含「← 论文库 / 中英对照 / 问 AI」，页码/缩放/滑块在视口且唯一；进入对照时状态区与停止可见、退出后消失；900×900 下返回/适配/对照/AI 仍可见 |
| 9 | `workbench: narrow bilingual reading switches between one full-width page` | workbench | 真实组件在 900↔1440 宽切换：窄窗对照只渲一页且可切 `原文/中文`、`aria-pressed` 与显示内容同步，宽窗恢复双栏并保留选择；断言页面宽度与布局 |
| 10 | `library: returning keeps loaded pages, scroll, selection and property draft` | library | 真实 `LibraryWorkspace` 在 120 篇 mock 库中加载/滚动/选中/修改属性草稿后卸载重挂（后台校验与返回）；保留已加载多页、滚动、选中与草稿，外部改名不覆盖草稿且不丢未保存输入 |
| 11 | `A04: a slow paper.open(A) reply cannot replace the fast paper B that was opened last` | workbench | 慢的 `paper.open(A)` 迟到不能覆盖已打开的 B；旧 open 不继续请求分页或 PDF 字节 |
| 12 | `A04: B loading window shows no A answer/citation/input and an early B question survives PDF load` | workbench | B 的 PDF 字节加载中：不显示 A 的回答/引文/输入草稿；B 加载中发出的问题不会被随后完成的加载清掉，请求历史不含 A |
| 13 | `A04: delayed A1 summary/context/meta replies cannot overwrite reopened A2` | workbench | A→B→A 后，A1 的迟到 `summary.get`/`context.prepare`/`note.meta.get` 不得覆盖 A2 的摘要、上下文与标签 |
| 14 | `A04: a late A1 highlight list cannot overwrite reopened A2 highlights` | workbench | A→B→A 后，A1 的迟到高亮列表不得覆盖 A2；过期 open 不再启动后续摘要读取 |
| 15 | `A04: closing the AI dock preserves a pending question; leaving cancels the Host chat job` | workbench | 关闭 AI 停靠栏只隐藏、保留当前问题；返回论文库才失效代次并发送 `chat.cancel`，迟到 poll 不重开面板 |
| 16 | `workbench: immediate refill after stop waits for the aborted run and rejects its late reply` | workbench | 停止后立即补译必须等旧 runner settle（旧请求 `signal` 已 abort、不物理并发），旧回包晚到成功也不发布；新代次只补缺失并完成 |
| 17 | `R05: 100-page thumbnail drawer starts at page 80, stops in bounded batches and reloads only the new focus window` | workbench | 100 页虚拟书从第 80 页打开缩略图：25 批×4 页后停止，每页只渲染一次，仅保留距焦点最近 24 张；改焦点到第 20 页只重载新窗口 24 页 |
| 18 | `R05: closing the drawer cancels the in-flight batch and reopening starts a fresh generation` | workbench | 在途批次关闭抽屉后不再发新批、迟到结果不发布；重开从当前页开始新代次，旧位图不冒充新结果 |
| 19 | `R05: switching papers cancels the old thumbnail generation and the new paper starts clean at its page 80` | workbench | A 篇在途时返回论文库不再发批；打开 B 后抽屉初始为空，B 从自身第 80 页附近按新代次加载，无 A 位图混入 |
| 20 | `R05: a failed thumbnail batch only marks its own pages; the rest continue and failures retry explicitly` | workbench | 某批失败只标记该批 4 页，其余页继续加载；可单页重试或点「重试失败页」，成功页不重发 |
| 21 | `R01: viewport and outer-container width changes keep the page-2 reading anchor` | workbench | 改视口/外容器宽度时锚点在第 2 页的块内比例保持，逐帧漂移有界；只保存第 2 页，无过渡页请求/保存 |
| 22 | `R01: Escape closes the in-flow thumbnail rail without losing the reading anchor` | workbench | 缩略图抽屉占流内 216px 时按 Esc 关闭，阅读锚点不丢 |
| 23 | `R01: a wheel gesture during a layout transition takes over and cancels pending restores` | workbench | 布局事务中用户滚轮接管，后续 320/700ms 恢复定时器不再把视口拉回 |
| 24 | `R01: async translated-page growth does not jump the anchor row during the restore` | workbench | 进入对照后右页异步长高，正文锚点保持原像素位置，不被旧比例甩到新高度；只翻译当前页 |
| 25 | `R01: a late translated page above the anchor does not push the reading text down` | workbench | 锚点上方页面的延迟译文到达后补偿滚动，当前阅读行不下移/不回退 |
| 26 | `R02: focus compare status stays pinned and progress changes never move the page` | workbench | 专注对照状态行位于吸顶顶栏内并真实贴顶；从在途到停止的状态变化不移动正文；退出专注回到普通吸顶栏 |
| 27 | `R02: notes and highlights opened from the sticky bar at depth are visible and closable` | workbench | 滚到深处从吸顶栏打开笔记与摘要浮层，面板完整可见可滚动，×/Esc 可关，全程正文不位移 |
| 28 | `library: import reports all selected files and retries only failed uploads` | library | 1 成功+1 重复+1 失败+1 非 PDF：计数和=4、不报全成功；失败项显示原因并可「仅重试失败项」，只重传失败 File，最终不重复入库 |
| 29 | `library: import list refresh failure is separate and "重新刷新" does not reupload` | library | 刷新失败与导入失败分开显示；「重新刷新」只重新读取列表、不重传文件，成功后列表恢复且计数守恒 |
| 30 | `D04: changing the PDF between chunks aborts assembly and a reopen loads the new document` | workbench | 打开中途 PDF 内容变化/分块返回不匹配的文档键：立即停止装配、不发布半份画布，回库提示“原文已变化，请从论文库重新打开该篇后再继续。”；手动重新打开加载新文档 |
| 31 | `D04: a page reply carrying a mismatched document key is discarded before a new canvas is published` | workbench | `paper.page` 返回的 `document`/`documentKey` 与 pinned 身份不一致时丢弃回包，不发布新画布/不混用旧页面数据 |
| 32 | `D04: a search request pinned to the old PDF is rejected and returns to the library` | workbench | 文档已变化后以旧 `expectedDocumentKey` 发 `paper.search` 被 Host 以 `ERR_DOCUMENT_CHANGED` 拒绝，界面清态回论文库提示重新打开 |
| 33 | `D04: chat.start for the old PDF is rejected before creating a job or showing an answer` | workbench | 文档变化后旧键 `chat.start` 被拒绝，不创建聊天任务/不进入 poll/不显示旧回答；重新打开新文档后才允许新提问 |
| 34 | `D01: A manual draft survives A→B→A without showing or saving on B` | workbench | A 手动编辑草稿在 A→B→A 后仍在 A 恢复，B 不显示不保存；保存请求仅针对 A 且带正确写入意图 |
| 35 | `D01: a late A1 summary reply is ignored on B and A2 shows the current summary` | workbench | A→B→A 期间迟到的 A1 `summary.get` 回包不在 B 应用；A2 打开后显示当前摘要基线 |
| 36 | `D01: a late A1 summary draft and late conflict reply do not appear or prompt on B` | workbench | A1 迟到摘要草稿/迟到冲突响应不在 B 显示或弹确认；B 的冲突回包在 A 打开时也不误弹/不覆盖 |
| 37 | `D01: manual override uses the confirmed token and re-conflicts after another external rewrite` | workbench | 首次冲突→用户确认→再次外部改写返回第二次冲突并重新确认→仅第三次带新基线成功；断言每次请求基线与最终落盘 |
| 38 | `D01: a rebind rejects the old document summary save and never sends the restored draft to the new document` | workbench | 等后台 page2 落定→换 PDF→保存旧摘要被 `ERR_DOCUMENT_CHANGED` 拒绝并回库；重新打开恢复手动草稿后本地拒绝发送，旧原文草稿未写入新文档、无第二次 save RPC |
| 39 | `D03: external tag/status during the 600ms debounce is preserved with visible conflicts` | workbench | 翻页 600ms 防抖期间外部改状态/标签：进度保存冲突可见并刷新基线；已读状态更新仍冲突不覆盖；清状态草稿后仅重试标签，最终外部标签/状态/页码均保留 |
| 40 | `T01: real MirrorPage sends only two table captions and nine prose blocks for two tables in four batches` | bilingual | 真实 MirrorPage 合成两表夹具：只发送 2 表题+9 段正文共 11 块、4 批，所有表格数字不发送，2 表完整渲染且正常完成 |
| 41 | `T01: fallback translates text first, flags the missing media, then late graphics hide the covered row without another request` | bilingual | 初始 graphics 缺失：250ms 宽限内 0 请求；800ms 后 fallback 送译并显示“图像未就绪，先译正文”；晚到 rules graphics 后覆盖数字行隐藏、保留未覆盖译文，无额外请求/重复 id |
| 42 | `T01: media grace timers are cleared on deactivation and unmount` | bilingual | 失活后 1000ms 无请求；恢复后重新宽限再 fallback；卸载/切页后旧 timer 不发起请求 |
| 43 | `T05: real MirrorPage links the cached page-8 table to the page-9 continuation and shows one badge only on the continued table` | bilingual | 两页共享 memoCache：仅第 9 页续表显示“续表”徽标，首表 `data-rd-table-continued="0"` 不改写；关联 id/outgoing link 正确，两页仍各只 1 个单位送译（各 1 次 RPC） |
| 44 | `D03: overlapping progress saves are single-flight and send only the latest page with the refreshed baseline` | workbench | page2 进度 RPC 延迟 1300ms 在途时滚到 page3：仍只 1 个在途请求，前一个返回后用刷新基线只发 page3；共 2 次请求，最终磁盘 page3、状态/标签保留 |
| 45 | `D03: a progress conflict refreshes status/page baselines, stops automatic retry, and the next explicit page uses the external baseline` | workbench | page2 在途外部改状态/页码：冲突可见、停止自动重试并重读刷新基线；随后显式到 page3 用外部基线成功，外部标签/状态保留 |
| 46 | `D03: library quick status, reset and batch send each paper explicit observed baselines` | library | 真实 LibraryWorkspace 快捷状态/待读重置/多选批量逐篇发送打开时基线与各自论文状态匹配，不依赖共享 remembered 基线；批量跨多条各自携带自身基线 |

## 边界

- **不是真实 DSH 桌面**：不经过插件加载器、Host 进程、slot/locale 服务、Obsidian vault、真实文件系统
  副作用或真实网络；RPC 回复/错误为页内确定性 mock，组件行为、DOM 与 PDF.js 绘制为真实。
- **不调用真实模型**：占位中文不是模型输出，不评价译文/回答质量。真实 DSH 桌面与真实模型验收仍未完成
  （见 `docs/verification/2026-12-25-closure-matrix.md`）。
- 不读取或写入任何真实用户的论文、笔记、缓存或 vault 路径；mock 里出现的路径只是 `/isolated/...`
  形式的标签。
- 不是像素级视觉基线、可访问性审计或性能基准。fixture 刻意很小（2 页）；R05 的 100 页是
  `entry-workbench` 的虚拟多页夹具 + mock `renderThumbnails`（记录页序/次数/延迟/失败），不验证真实
  100 页 PDF 的绘制性能或缩略图物理中止（在途 4 页会渲染完再由调度器拒收）。125% DPR、真实输入法、
  完整焦点循环、D01–D03 真实 Host/模型/Obsidian 并发、真实 DSH 桌面仍未在此层覆盖。D01/D03 的新回放使用真实 Workbench/LibraryWorkspace 组件与 mock RPC：覆盖确认二次外部改写、A→B→A 迟到摘要、换绑拒写、600ms 并发冲突/单飞、库逐项基线；真实临时 vault 单测另证磁盘不变量。T01/T05 回放使用合成两表/两页模型，不验证真实 K1/Fast-RUA PDF 抽取或父级任意跳页缓存；真实模型官方 API 最小 smoke（DSH headless）见实施记录 §6，不是本套件用例。D04 的 4 条回放只覆盖
  分块/页/搜索/`chat.start` 的 mock 响应拒绝与重新打开；摘要/高亮/进度拒绝写入由 Host 真实临时 vault
  单测覆盖；L05 的容器宽度/外层侧栏真实浏览器验收仍未补。真实模型官方 API 最小 smoke（DSH headless）
  见实施记录 §6，不是本套件用例。
- 本套件不属于 `npm run check` 与生产构建；`src` 不导入 `tests/` 下任何内容。`npm run check` 只跑
  Vitest 单元/集成/golden/manual 文件。

## 新增回归用例

1. 在 `run.mjs` 增加 `test('区域: 期望行为', async () => { ... })`，复用 `withPage('临时产物名', async (page) => { ... })`
   与 `poll(page, fn, arg, { message, timeout })`；同步更新预期用例数与本文件表格。
2. 通过真实 DOM/Playwright 交互驱动组件，断言用户可见 DOM 与 `window.__RD_TEST__.snapshot()` 记录的 RPC 日志。
   优先使用稳定的 `data-rd-*`/按钮 `title` 选择器并按状态轮询等待，不用固定 sleep。
3. 若需新 RPC，在对应入口的 `handleRpc` 增加确定性响应（并在 `DEFAULT_DELAYS` 加默认延迟），值始终为
   fixture 数据。需要新 PDF 版式时扩展 `mini-pdf.mjs` 及 `MINI_PDF_META`，保持自生成/确定性（或新增生成
   辅助函数）；绝不读取 `tests/fixtures/*.pdf`。
4. 新增入口/套件时还要在 `buildSuites()`、`htmlDocument()` 与 `startServer()`（`run.mjs`）注册。
5. 重跑 `npm run test:browser` 与 `npm run typecheck`；失败产物留在系统临时目录，不提交到仓库。
