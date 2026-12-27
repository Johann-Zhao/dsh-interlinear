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

## 已覆盖用例（120 项；2026-12-27 第十二批续作后）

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
| 47 | `R03: unified reading width plan keeps 840/1024/1366/1600 layouts, docks and topbar reachable` | workbench | 840/1024/1366/1600 多状态矩阵：无横向溢出、顶栏控件可点、dock 宽与规划一致、可见正文宽≥420、抽屉互斥/in-flow 正确；打印各状态实测 |
| 48 | `R03: 125 percent zoom-equivalent viewports and DSH sidebars keep text readable and docks coherent` | workbench | 125% 等效 1093×614/1280×720/1536×864 与外层侧栏 1366−240/1024−200：正确单栏/双栏、无横向溢出、顶栏可达、AI/缩略图覆盖与预留一致 |
| 49 | `R06: notes dialog starts inside, traps focus, makes the page inert and returns focus at 840 px` | workbench | 840×900 打开笔记/摘要浮层：role=dialog/aria-modal、焦点进入、Tab/Shift+Tab 不逃逸、背景 inert+aria-hidden、×/Esc/内部控件 Esc 归还触发按钮并恢复滚动、560 高可滚 |
| 50 | `R06: Chinese highlight ambiguity stays visible and stale/untraceable highlights explain themselves in a live region` | workbench | `?zhhl=valid` 精准画 offset 4..22；`ambiguous` 画首处并提示重复；`stale` matched0/issues4 逐类解释；跨块选择提示在滚动深处仍可见于 role=status live region |
| 51 | `R06: selection toolbar and translation popover follow a visible anchor, avoid the sticky bar and close when hidden` | workbench | PDF/中文选区工具栏随滚动重定位、不压顶栏；翻译浮层滚动跟随并在锚点滚出可见区后关闭；翻译 mock 返回 undefined 只验几何/关闭 |
| 52 | `R06: persistent Chinese-highlight notice stays behind the notes modal and survives closing it` | workbench | 持续 stale 提示与 notes modal 同屏：modal zIndex 78 > live 72，重叠点命中模态内部/关闭按钮，提示文本保留；关闭后提示仍在视口内且 mirror 仍报告 matched0/issues4 |
| 53 | `library: D02-1 Ctrl A/B then filter clears stale selection and batch writes only B/C` | library | Ctrl 选 p120/p119→改搜索筛选：多选清除仅留当前焦点，旧 token 批量零写，新范围只写 B/C 并被拒域外 id；详情保留所选顺序 |
| 54 | `library: D02-2 externally moved-out selected paper is skipped while valid peers save` | library | 批量前外部改动使一项移出作用域：该项 skipped(scope-changed) 不写，其余有效选中项 saved，逐项报告 |
| 55 | `library: D02-3 partial batch failure reports each item and continues` | library | 单篇 RPC 失败不影响其余项，逐项报告 saved/failed/saved，最终状态与计数一致 |
| 56 | `library: D02-4 changing scope during an in-flight batch stops remaining writes` | library | 批量在途改筛选：仅已完成第一项写入，剩余项 skipped(scope-invalidated)/aborted，旧批回包不污染新范围 |
| 57 | `library: D02-5 disclosure lists unloaded selected paper after refresh and cross-page batch uses cached baseline` | library | 刷新/跨页后原生 details 列出未加载所选（id/标题），明确选中仍可批量并携带加载时缓存的逐项基线 |
| 58 | `library: D02-6 quick status and reset stay single-paper while batch carries each D03 per-item baseline` | library | 快捷状态/重置仍单篇 legacy update（2 次）；多选批量走一次 batch，itemDeltas 逐一携带各自基线、无共享 delta，已读 p116 unchanged 不写 |
| 59 | `library: D02-7 old Host without selectionScope fails closed with zero batch requests` | library | 旧 Host 响应缺 selectionScope：客户端显示错误、不发送 batch、不降级逐篇 update、零写入 |
| 60 | `library: D02-8 old batch report is cleared by scope change, refresh, clear selection and normal selection change` | library | scope 变更/刷新/取消选择/普通改选后旧逐项报告与 busy 清空，不残留到新选择 |
| 61 | `library: D02-9 a late rejection from a cancelled batch cannot clear the newer batch busy state` | library | 已取消批次的晚到 reject 不清新批 busy/不写旧错；新批两篇正常写入，最终 itemWrites 仅新批 2 项 |
| 62 | `R04: chat draft is isolated in a memo composer; long Markdown and page slots are not re-rendered while typing` | workbench（`?perf=1`） | 含 64 段 7844 字符长回答：真实输入 20 字 composer 仅渲染 20 次，chat-list/message/markdown 渲染 0 次；长消息 DOM 节点与 100 个页槽 wrapper 身份保持；记录输入同步耗时与真实键盘 rAF（相对 headless 读数）；流式 partial/full 更新、摘录保存、关闭重开草稿保留 |
| 63 | `R04: Shift+Enter and IME composition never submit early; draft edits leave memoized answers untouched` | workbench（`?perf=1`） | Shift+Enter 插换行不发送、随后 Enter 提交多行；compositionstart 与 isComposing=true 的 Enter 不提交，结束后的普通 Enter 提交一次；期间消息/Markdown 不重渲染；合成 CompositionEvent 非真实 OS IME |
| 64 | `R04: closing and reopening the dock keeps a non-pending draft and the quote chip still focuses its input` | workbench | 真实 PDF 文本层选区 24 字符→点选区问 AI→引文 chip/输入框聚焦且无请求；输入未发送草稿→关闭/重开 AI→草稿完整、发送可用、chip 保留、焦点回输入框无 chat.start；切篇清草稿由 A04 既有回放护栏 |
| 65 | `A03: search selection, citation mark, return viewport and next/re-search precedence replay` | workbench（`?a03=1`） | 搜 `page` 1/2→点引文显示临时定位且保留搜索词序号→返回恢复 scrollTop=300 并清临时标记重绘搜索→再点引文后下一匹配 2/2 第2页且第1页橙色 0→再点引文后重新搜索 1/2 第1页；验证返回/下一匹配/重搜清引文 |
| 66 | `A03: a late old search result never overwrites a citation that won in the meantime` | workbench（`?a03=1`） | 慢搜索 RPC 在引文成功后返回被丢弃：仍显示引文临时定位与返回按钮，不被搜索结果/计数/高亮覆盖 |
| 67 | `A03: slow search A resolving after fast search B cannot overwrite B results or paint` | workbench（`?a03=1`） | 慢 A(`page` 1000ms) 与快 B(`pagination` 20ms) 并发：最终 B 1/1 第2页、仅第2页橙色、第1页橙色 0，A 晚到忽略 |
| 68 | `A03: a late in-flight citation jump cannot mark or paint over a newer search step` | workbench（`?a03=1`） | 引文 RPC 延迟期间用户进入下一搜索匹配：最终 2/2 第2页，迟到引文不设返回按钮、不画第1页、不覆盖搜索/聊天状态 |
| 69 | `T09: slow selection A is superseded by fast B and its late success never overwrites B` | workbench | 真实 .textLayer 两段选区：慢 A(1000ms) 先发出，新选择 B 关闭 A 弹层并 abort A，快 B(30ms) 先显示；A 晚到带 signalAbortedAtFinish=true，B 译文保持、无旧 A/失败/重试按钮 |
| 70 | `T09: stale selection A failure after fast B success does not replace B or offer its retry` | workbench | 慢 A 排队返回 undefined（旧路径会报 RPC 无响应+重试），新选择 B(30ms) 成功；A 晚到后仍显示 B 译文、无翻译失败/RPC 无响应、无重试按钮 |
| 71 | `T05: direct jump mounts only page 9 and prefetches page 8 for the continuation badge; jumping back to page 8 shows no badge or contamination` | bilingual（合成 continuation） | 仅挂第9页、预取延迟1800ms：页9正文先渲染无第8页翻译RPC；预取到达后唯一续表徽标(owner p9-table-1/continued=1/continuationOf=p8-table-1)；跳页8仅首表无徽标；回页9唯一徽标恢复 |
| 72 | `T05: continuation prefetch is isolated across paper/document identity, fails safe to no badge, and stays bounded on remount` | bilingual（合成） | 切 paper-b/doc-b/新bytes且页8预取失败：页9正常翻译无徽标、无错误、prefetch空/inFlight0；切 paper-c 成功仅出现自身续表徽标，LRU≤2、重挂复用无额外抽取、只翻译挂载页 |
| 73 | `workbench: L05b library hides duplicate page title/subtitle and reader keeps its reading title` | workbench | 库视图 data-rd-view=library、h1=0、无旧全局标题/副标题、库名信息按钮唯一可见、搜索/刷新/导入/继续阅读；打开阅读 view=reader、h2=阅读：A Reproducible Reading Fixture 可见、返回可见；返回库仍 h1=0/列表在 |
| 74 | `workbench: L05b container width follows outer width without window resize across three/two/one modes` | workbench | 1366×1000 改 #wb-root 宽度不触发 window resize：1310→three、1000→three、999→two、760→two、759→one compact、784→two、1310→three；轨道/工作清单/筛选按钮匹配、无横向溢出、二栏抽屉可关/一栏详情可返回、window resize=0、library.query=1 |
| 75 | `library: L05b container ResizeObserver switches three/two/one at exact boundaries and under outer host sidebar changes` | library（host 夹具） | #root 1440/1000/999/760/759/1000/1440→lib-root 精确三/三/二/二/一/三/三；外层 sidebar=320/pad=28 时 990→two、隐藏→1310→three、恢复→two、620→690→one、恢复→two；window resize=0、queryCalls不增、无h1/溢出/错误，抽屉/详情可用 |
| 76 | `L03: saving a property keeps 100 rows, scroll, focus and saved title while refreshing a changed second-page row` | library | 加载100行/滚动/选p051/填草稿保存→仍100行/滚动/焦点/保存标题；外部改第二页p101标题+状态被范围刷新带入 |
| 77 | `L03: quick status keeps an unsaved title draft and 100 rows; a following property save stays on the full range` | library | 快捷“已读”保留未保存标题草稿与100行；随后保存标题仍100行且行状态/标题正确 |
| 78 | `L03: remount validation refreshes an external second-page row and keeps 100 rows, scroll and draft` | library | 卸载重挂后台校验更新第二页p101外部改动，仍100行、滚动与草稿保留 |
| 79 | `L03: filter and sort stay intact while saving keeps all 100 loaded rows` | library | tag筛选+title排序加载100行，保存后筛选/排序/100行保持，外部改p099被刷新 |
| 80 | `L03: revalidation moves out a loaded filtered row and prunes only that non-focused selection` | library | 过滤页外部移出非焦点已选p101：刷新行替换、多选仅精准移除该项/留焦点、focusNotice提示 |
| 81 | `L03: revalidation handles deletion of a loaded page row and replaces it with the next row` | library | 删除已加载p101→补充下一行、选择精准清理 |
| 82 | `L03: an evicted/expired cursor is rebuilt across loaded rows and load-more succeeds without an error banner` | library | 注入过期cursor后“加载更多”自动用已加载范围重建并追加到100，无错误banner |
| 83 | `L03: the same connection switching vault root drops old-library rows/draft and reloads the new root` | library | 同连接切vault root清旧草稿/选择/滚动并加载新库首行/详情 |
| 84 | `T07: cached A paints before slow B follow-up and B is requested once` | bilingual（partial-pending） | 首响应 A缓存立即显示第一段、B pending；第二次请求仅含B.id（不发A）、350ms后第二段出现；共2次translate.inline、无额外repair循环、无错误 |
| 85 | `L03fix: switching root then loading more drops the old cursor instead of appending old-root rows` | library | 旧root加载100行→切root→加载更多先发旧cursor→丢弃响应并fresh重载新root首屏50行/滚动0/切库提示/errors空，不append成100 |
| 86 | `L03fix: an in-flight old-root property save cannot overwrite the switched root form or saved row` | library | 旧root保存延迟1200ms→切root；旧保存回包完成后新库表单仍Fixture Paper 120、无旧标题、query不增、errors空 |
| 87 | `L03fix: an in-flight old-root import returning after switch cannot write its batch or refresh into the new root` | library | 旧root导入延迟700ms→切root；旧import.uploadFinish完成后query不增、新库无old-root.pdf/旧成功通知、errors空 |
| 88 | `E01: Workbench page reading reports click→extract→canvas→first-visible only after a real rAF sees the painted page` | workbench（?diag=1） | 打开阅读后同一 UUID 顺序 click→extract-start→extract-end→canvas-ready→first-visible；first-visible 在下一 rAF 且 canvas painted/可见容器 intersects；诊断关闭时零请求/零事件 |
| 89 | `E01: diagnostics off keeps page reading free of diagnostic RPCs and stage events` | workbench | 关闭诊断打开阅读不发送 diagnostics.record、不产生诊断阶段事件/诊断请求 |
| 90 | `L01: reader tag/status and progress saves stay vault.get-free and returning to library queries fresh state` | workbench | 保存标签 l01-saved/已读/进度第2页全程 vault.get=0；返回库 library.query 1→2 且动态 mock 返回新鲜元数据，行显示已读/上次第2页、侧栏 facet l01-saved |
| 91 | `E01: Workbench bilingual translation shares one requestId from click through extract/canvas to rAF-confirmed first-visible` | workbench（?diag=1） | 真实 MirrorPage：同一 requestId 贯穿 click→request-start→extract→canvas-ready→layout-ready→queue×2→first-paint→first-visible→page-end；zhFrame<firstVisibleFrame、源 canvas painted、5 个可见中文块；缓存重挂不再新增 events/RPC |
| 92 | `L03 S4: batch success paints only saved/unchanged rows before reload, keeps conflict/failed untouched, draft/report, and survives failed refresh` | library（mock） | 四项批量(saved/conflict/unchanged/failed)：仅 p120/p118 已读、p119/p117 不变；report 逐项；注入刷新失败仍保留本地行/草稿/报告/50行/滚动，后续刷新纠偏 |
| 93 | `L03 S4: shared tag batch locally updates accepted rows while delayed reload is pending, then authoritative refresh keeps report/tag` | library（mock） | 共享 add-tag 批量：reload 延迟3s 时 report 已可见、回到单篇标签已含 accepted tag；延迟权威刷新后标签保留且无关 p118 不受影响 |
| 94 | `workbench T03: opt-in Host waiting phases paint cache, brief and first-batch before the result` | workbench | opt-in waiting 队列 cache/brief/first-batch：工具栏依次显示“正在读取缓存…/准备简报…/生成首批译文…”，busy=true/stop可用/retry/redo=false；ack 序列匹配、pending 批 units 不变、repair=0、最终 10 段完成 |
| 95 | `workbench T03: ERR_MODEL_AUTH shows fixed safe copy and removes all blind retry controls` | workbench | ERR_MODEL_AUTH 固定安全文案“翻译模型鉴权或配置有误”，无 raw provider secret，stop/retry/redo 均不显示，只调用一次 |
| 96 | `workbench T03: a failed second batch keeps accepted blocks and refills only missing units` | workbench | 第二批失败保留已接受块，只对缺块发 repair/补译一次，不重送已接受 |
| 97 | `workbench T03: failed redo keeps the old draft, shows 重译失败, and retries explicitly` | workbench | 重译失败保留旧稿并显示“重译失败”，显式重试成功恢复 10/10；无自动循环 |
| 98 | `T03: selection auth failure shows fixed notice without retry or raw provider text` | workbench（真实选区） | 选区 translate.selection 返回 ERR_MODEL_AUTH：popover 显示固定安全文案、无 raw/secret、无 retry 按钮、errors 空 |
| 99 | `workbench T03: forced refresh consumes real waiting phases and finishes without looping` | workbench | 完成初译后点重译，真实 mock 返回 cache→brief→first-batch→passthrough：5 次 force 请求 ack 为 undefined/cache/brief/first-batch/undefined，工具栏回 10/10 完整、旧稿保留、redo 可点、无 stop/retry，500ms 后 RPC 数不再增长 |
| 100 | `R01: focus, AI dock and exit keep the page-2 reading anchor without drift` | workbench | 末页页2真实按钮切换专注/AI/退出专注，页面 wrapper 比例 0.2048→0.2047→0.2048→0.2048、当前页保持2、errors空；采当前布局几何非固定值 |
| 101 | `R02: T03 waiting, redo failure, retry and non-retryable auth stay operable on the last page at depth` | workbench | scrollTop=1093 深处真实三阶段等待、重译限流失败保留旧稿并可显式重试恢复；ERR_MODEL_AUTH 固定文案无raw、停止/补译/重译隐藏、旧译文保留；状态/按钮在 sticky bar 内 |
| 102 | `R02: Escape closes menu then AI one layer at a time at depth; fixed menu stays inside the viewport` | workbench | 深处 AI+菜单：菜单 computed fixed、menuTop=70>barBottom66 且在1440×1000视口内；第一次 Esc 仅菜单消失 AI 仍在，第二次 Esc 关闭 AI，锚点0.205→0.205 |
| 103 | `E01: redo and retry button clicks start new diagnostic attempts at click time without fake first-visible` | workbench（?diag=1） | 工具栏重译、工具栏重试、banner 重试三次真实点击各生成新唯一 requestId，同 attempt click→request-start→…→page-end，RPC payload requestId 一致，lead 0–3ms，elapsed/duration finite非负、duration<=elapsed+2、start<=end 且与实际 wallSpan 对齐；旧稿失败/重试不伪报 first-paint/first-visible |
| 104 | `E01: diagnostics off inline translation, redo and retry allocate zero diagnostic UUIDs` | workbench | spy Crypto.randomUUID 后关闭诊断执行 inline→redo→toolbar retry→失败→banner retry：uuidCalls=0、diagEvents=0、全部 RPC 无 requestId 字段，errors=[] |
| 105 | `L03 S4 R9: accepted server titles update rows/detail while dirty title draft and conflict/failed rows stay protected through failed reload` | library（mock） | saved/unchanged 服务器 title 本地行/详情标题即时更新，conflict/failed title 不变；失败刷新后本地标题/其它已保存字段保留，dirty 标题输入仍是用户草稿、detail h3 为 accepted title，itemWrites 仅 accepted |
| 106 | `R9 extracted filter sidebar and active chips drive real query updates/removal` | library（真实抽取组件） | 点待读/标签 chip/移除待读/清除条件驱动真实 query 更新与 aria-pressed/chips 同步，空 chip 隐藏 |
| 107 | `E01: diagnostics enabled mid-run keeps that run id-free and gives the next refresh run a valid id` | bilingual（?diag=1 动态开关） | 关闭诊断启动翻译在途开启：旧 run 两批 payload 均无 requestId、无空串、零 diag event；forceRefresh 下一 run 获合法 UUID 且每批共享、完整 request-start→layout-ready→queue-start×2→page-end |
| 108 | `L01: empty vault shows the real empty state with one query and zero detail/PDF requests` | workbench（?empty=1） | 空态“论文库还是空的”可见；library.query=1、detail=0、vault.get=0、library.page=0、paper.open/page/pdfChunk=0、rows=0、errors=[] |
| 109 | `L01: offline startup shows bridge and library failures, manual bridge retry recovers and reloads once` | workbench（?offline=1） | 离线：bridge+库错误可见、300ms 零 RPC；上线点真实“重新检查连接”→ping=1、library.query=1、detail=1、rows=1、vault.get=0、library.page=0，250ms 后 query 仍 1 无风暴 |
| 110 | `L01: a transient library.query failure keeps cached rows and manual Retry restores without legacy scans` | workbench/library | 刷新 query 失败保留旧行/论文与错误 banner，300ms 不自动增 query；点重试恢复：query 1→失败1→重试1、vault.get=0、library.page=0、paper.open=0 |
| 111 | `L01: delayed PDF module prewarm and reader open share one load and one chunk without scans` | workbench（?loaderDelay=450） | 同一测试顺序覆盖 loaderDelay=120/450/900ms：canvas painted 并等待邻页预取完成；pdfModuleLoads=1、paper.open=1、lastPage.get=1、pdfChunk=1、page1 的 paper.page 请求=0、恰好 1 条 page2 邻页预热请求 ok、library.query=0、vault.get=0、无失败重试 |
| 112 | `L01: warm library remount keeps cached rows with one validation query and no legacy scans` | workbench（同连接 session 重挂） | 懒挂载→首查1→unmount→mount：50 行保留、library.query 1→2、validationLimit=50、cursor undefined、legacyScans=0、errors=[] |
| 113 | `R11 chrome: topbar IME composition Enter does not submit library search; composition end + Enter submits once` | library（真实键盘+合成 composition） | fill ni+compositionstart 后 Playwright Enter：query 仍 1、草稿 ni 保留（修 composing Enter preventDefault）；compositionend 后填机器学习+真实 Enter：query=2、payload.q 正确一次、errors=[] |
| 114 | `R11 chrome: InfoPopover opens real nested Base status, recovers via 重新检查, installs via mock, closes notice/panel/backdrop` | library（Base hooks） | 真实打开 #lib-vault-info/aria-expanded；首次 Base status 失败显示错误→重新检查恢复 canInstall→安装成功 success notice/按钮消失→关 notice/panel、重开 installed、backdrop 点击关闭、aria 回落、errors=[] |
| 115 | `R11 chrome Banners: query-error retry, focus notice dismiss, and notice error role/close work through real UI` | library（fail query/update） | 刷新失败保50行 alert→重试恢复；删聚焦行触发 focusNotice→知道了消失；quick status 写入失败 error notice role=alert→关闭清除且行状态未伪成功、errors=[] |
| 116 | `R01: multi-page material-point zoom keeps the anchored page fraction through in/out zoom and resize interleave` | workbench（?pages=8） | 8页真实 PDF page5 页内材料点 fx/fy：100→125→100→75%，in .7200/.6200→.7201/.6199、back .7200/.6200、out fy .6202（页面完全容纳居中 scrollLeft=0 导致 fx clamp .7933 如实记录）；缩放预览期间 Win resize−160 仍 page5、125%、fy .6200→.6413（2.1%页高≤2.5%容差）、无跳页/状态丢失 |
| 117 | `R01/R02 multi-page: first, middle and last pages keep their anchor through AI, compare, focus, thumbnails and Esc` | workbench（?pages=8） | 8页首/中/末（page1 .165/page5 .305/page8 .325）真实 AI 开合、对照开合、page5 缩略图开/Esc、专注进出，全程 currentPage 保持且 page offset 变化≤0.025，errors=[] |
| 118 | `R01/R02 multi-page: opening directly at the saved final page paints and reports page 8 of 8` | workbench（?pages=8&lastPage=8） | 从保存末页直接恢复，真实绘制第8页、显示“第 8 / 8 页”、offset 0；验证末页 padding 余量与直开路径 |
| 119 | `R02: reader menu Arrow/Home/End/Enter navigation, tools focus trap and Escape focus return at depth` | workbench | 真实菜单 trigger aria-haspopup/expanded、2 menuitem；ArrowDown/Up/Home/End 循环/边界、Enter 打开真实 role=dialog aria-modal=true 笔记与摘要、Tab/Shift+Tab 焦点陷阱、Esc 先只关菜单 AI 仍开焦点回 trigger/第二次关 AI 焦点 trigger、tools Esc 单层回 trigger、锚点 .305→.305 |
| 120 | `R12 list view: filter-empty state renders real no-match copy and 清除条件 restores rows` | library（mock，真实抽取组件） | 搜索无匹配：显示“没有匹配的论文”/调整条件提示、rows=0、清除条件按钮；真实点击清除恢复50行、空态消失、queryCalls≥3、errors=[] |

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
