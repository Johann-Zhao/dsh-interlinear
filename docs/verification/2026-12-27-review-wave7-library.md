# Wave 7 独立只读复核：L03 S4 批量本地合并 + E06 detail-tabs 提取

- 复核对象：HEAD `278b01c` 上未提交 R7（audit-library）：`src/client/library/list-sync.ts`、`library-workspace.ts`、新 `src/client/library/detail-tabs.tsx`、相关单测/浏览器回放/mock hooks。
- 写域遵守：只写本报告和 `.tmp/review-wave7library/`（`r7.diff`、`orig-tabs.txt`、`unit.log`、`browser.log`）；未修改主树产品/测试/docs。
- 复跑结果：
  - unit `library-list-sync(13) / library-detail-tabs(9) / library-return-state(20) / library-workspace-properties(20) / library-workspace-selection(17)`：**5 files / 79 passed**（`.tmp/review-wave7library/unit.log`）。
  - browser `RD_BROWSER_FILTER='L03 S4|L03:|library:'`：**23 passed / 0 failed / 98 total**（`.tmp/review-wave7library/browser.log`），含既有 21 条 library/D02/L03/L05b 与新增 **2 条 L03 S4**；两条 S4 真实通过。
- **结论：未发现 must-fix。S4 与 E06 均可按自动验收记为行为完成/通过；但有若干 should-fix 测试缺口、报告口径与局部残余，不应把 S4 说成全并发权威一致，也不应把 E06 说成总代码行数减少。**

## 一、L03 S4（accepted-only 批量本地合并）

### 1.1 核对通过的关键语义

- **字段/状态筛选正确**（`list-sync.ts:163 acceptedBatchDeltas`、`:186 mergeAcceptedBatchRows`）：
  - 仅 `status === 'saved' || 'unchanged'` 进入本地合并；`conflict / failed / skipped` 一律忽略，绝不更新行/detail/bases。
  - 共享 `delta`（add-tag / add-project 等）用于全部 accepted；逐项 `itemDeltas` 按 id 映射到对应 accepted item（客户端 `buildBatchRequest` 只发其中一种，itemDeltas 与 selection.ids 同序，Host 按 index 取 `workspace.ts:1923`，正常路径一致）。
  - 空 delta、缺失 itemDeltas、空 itemDeltas 均不制造变更。
  - `set-status` 保留非 reset 场景 `lastPage`；仅 `status==='待读' && resetLastPage===true` 删除 `lastPage`（与 Host `applyDelta` 写 `last_page=null` 对齐，之前的 `=1` 错误已修）。tag/project add/remove 为幂等语义，与 Host 的 already-present / missing no-op 一致；builder `batchDeltasFor` 已 trim/去 `#`，DO I 不引入未归一化。
- **行/详情/表单**（`library-workspace.ts:953 mergeAcceptedBatchResult`、`:1785` 调用）：
  - 在 `batchBusy:false / batchReport` 发布之前同步合并，再 `await reloadLoadedRange`；用户看到的报告与本地已接受行一致，不需要等慢查询。
  - 只改 accepted 行；`mergeLoadedPaper` 保序，不截断 loaded rows。未加载 hidden accepted 行不造行，只其 updates 供 D03 基线推进。
  - focused 且已有 detail：`detailAfterAcceptedDeltas`（`list-sync.ts:132`）只更新 status/tags/projects 及对应 `bases.status/tags/projects`，保留原 `summary/highlights/note/related/title` 等；`applyDetailIfSelected(..., force=false)` → `syncFormFromDetail` 走 `reconcilePropertyForm`：
    - **clean form**：取 synthetic detail，展示 accepted 新状态/标签；
    - **dirty/edited form**：原草稿、原 `formBase`、用户未提交字段保留，不覆盖（包括用户自己改过的 status/tags）；若后续保存与 batch 写入同字段冲突，Host baseline 会要求刷新，不会静默覆盖。浏览器第一条在 focus p120 title 草稿 dirty 下 mark-read，恢复单篇后 title 草稿仍在、status 仍为用户草稿“待读”、列表行已为“已读”，与设计一致。
  - 非 focused loaded 行更新后 `rememberPaperLabels` 推进 D02 baseline；hidden/unloaded accepted 的 `set-status` 更新 `selectionBaselines`（reset 时 lastPage=null，否则保留 previous.lastPage），供后续 D03 批量使用。
- **失败/刷新/时序**：
  - batch 只做一次原 `reloadLoadedRange`；不额外发首屏/全量请求。
  - `reloadLoadedRange` 失败（浏览器第一条注入 `failNextQuery`）时：batch report、本地已写行（p120/p118 已读）、未合入行（p119 conflict / p117 failed 仍待读）、draft、50 行和滚动位置全部保留；“重试”成功后外部 p080 标题/tag 与已经写过的 p120 状态均正确（权威刷新纠偏）。
  - 第二条 `setQueryDelay(3000)`：batch RPC 返回后报告与 accepted 两行立即本地更新；延迟 reload 期间切回 p120 detail 已含 `s4-shared-tag`；reload 完成后报告/标签保持，mock 实际 `paperStates` p120/p119 有 tag、未选 p118 无 tag。证明延迟窗口真实而非只有纯函数 mock。
  - `it aborted==='scope-changed'` 分支即使本地已合 accepted 项也随后 `loadFirstPage` 权威重建并保留 report；`cancelled` 契约下 Host 已接受的 saved/unchanged 同样可本地反映，未接受项不碰。`runBatch` 对 stale controller/epoch 的守卫在合并前，不改变既有 D02-4/8/9。
  - 代码顺序：merge 不包含 `await`，在 `updateUi({batchBusy:false,...})` 前执行；内部可能 `applyDetailIfSelected→syncFormFromDetail` 调 `updateUi`，React 批处理，下一帧同时看到 merge+report，无中间错误可操作窗口。
- **D02/D03**：merge 不重发请求、不换 selectionScope/不改 criteria；hidden set-status baseline 推进；`selectionScope` 仍由原 scope 一次权威 reload 重新发放。D02-1..9 回放全绿，旧 fail-closed 未削弱。

### 1.2 Should-fix / 覆盖缺口（非阻塞）

1. **accepted item 的服务器 title 未用于本地行**：Host batch result item 带 `title`（`workspace.ts:1928`），客户端 `result.items.map` 用于 report，但 `mergeAcceptedBatchRows` 只接收 `id/status`，本地 `paperAfterDeltas` 保留旧 `title`。若 batch 接受期间/之前该行被外部改名，且随后 reload 失败，则 report 显示服务器新标题、列表行仍旧标题直到下次成功刷新。建议 accepted loaded row 用 `item.title` 覆盖本地 title（并 remembered label）；同时若 add-project 的 catalog 缺失新项目，`projectRefs` fallback 用完整 key 作 title（`managed:true`）而非项目显示名，reload 失败时行/详情项目标题会暂时是 key。属显示一致性 should-fix，不造成错误写入。
2. **S4 浏览器覆盖只到 mark-read itemDeltas + shared add-tag**：未回放 add-project 批次、resetLastPage、accepted 的“未加载页 hidden 行”基线（当前仅纯函数/unit 可间接验证）、server `skipped`、`aborted:'scope-changed'/'cancelled'`、延迟 reload 中再次发起单篇保存/切篇/卸载或刷新、以及 reload 失败且用户继续保存的场景。核心合并/草稿保护/失败保留已有真实证据，但这些分支仍属测试缺口，建议补至少 add-project + resetLastPage + delayed reload 中二次 mutation。
3. **延迟 reload 窗口的 facets/totals 仍是旧值**：本地只改 loaded rows，不改 `target.result.facets`/计数及未加载成员；在 3 秒延迟期间若列表按“待读”筛选，行已变“已读”但仍留在当前范围，footer/facet 数字未同步；`queryLoading=true` 会 fail-closed 阻止再发 batch，但单篇操作仍可点。权威 reload 后能纠回，属可接受的乐观窗口，但验收说明不能把它宣传成“筛选集合即时一致”；若要更强，延迟窗口应统一禁用会改变筛选谓词的 batch 或标注更新中状态。
4. **本地合并范围只支持现有 batch delta 字段**：`detailAfterAcceptedDeltas` 对未来若新增影响 title/aliases/venue/DOI/year 的批量 delta 不会更新对应 bases/行（当前 Host batch delta 类型仅 status/tags/projects，非当前 bug）；新增操作需同步扩展 helper/单测。
5. **`MergeAcceptedBatchRows` mock 自证程度**：真实组件 + 真实 RPC 回调 + DOM 验证，但 mock 的 conflict hook 在 `handleUpdate` 前直接返回 conflict，不模拟 Host baseline compare；不过 Host D03 批量 baseline/冲突另有真实 Host 单测（workspace-selection-scope 等）与本轮既有回归。浏览器 S4 证明的是客户端过滤/合并/刷新交互，不是端到端真实 Host 写入。报告应明确。
6. 顺带观察（既有 L03，不在 R7 新引入）：S4 的 reload 仍会调用 L03 `verifyDroppedLoadedSelection` 等路径；候选多时此前的 Host snapshot/scope 副作用仍是独立残余（前份 review-wave6-b M/S2 已列），S4 不解决也不扩大它。

## 二、E06 detail-tabs 提取（纯组件/可测纯函数）

### 2.1 等价性核对通过

- **文件结构**：`detail-tabs.tsx` **516 行**，只 import React/types/detail/format/store/view-theme；无 `useState/useEffect/useRef`、无 `window` 顶层访问、无 `document` 顶层访问、无 `propsRef/sessionRef/uiRef` 引用；唯 `window.setTimeout` 在 `DetailTabBar` 键盘事件 handler 内，等价旧 `handleTabKeyDown`。
- **依赖方向**：detail-tabs → detail/format/store/view-theme；不 import library-workspace，store 不 import detail-tabs；无循环依赖。`DetailTab`/`DETAIL_TABS` 改由 store 导入，旧 workspace 已移除本地 `TAB_LABELS/handleTabKeyDown/renderTabs/renderNotesTab/renderHighlightsTab` 实现。
- **DOM/属性**（`detail-tabs.tsx:36 DetailTabBar` 对照 `.tmp/l03s4/library-workspace.orig.ts:4966 renderTabs`）：
  - 外层 `role=tablist`、`aria-label=论文详情内容`、style 相同；
  - 每 tab `id=lib-tab-${tab}`、`type=button`、`role=tab`、`className=lib-tab`、`aria-selected=activeTab===tab`、`aria-controls=lib-detail-tabpanel`、`tabIndex=0/-1`、onClick/onKeyDown、label 映射（笔记/高亮/属性）逐项一致；`DETAIL_TAB_LABELS` 值经单测断言。
  - 键盘纯函数 `nextDetailTabKey`（:18）：ArrowRight 循环、ArrowLeft 循环、Home=0、End=last、其它键返回 undefined 不 preventDefault；旧 handler 等价。选中后 `setTimeout(0)` 聚焦 `lib-tab-${next}` 与旧一致。
- **NotesTab**（:121）对照旧 `renderNotesTab`：mine trim/hasMine、旧模板/空笔记文案、Obsidian 打开按钮、摘要 provenance/空态文案、最近高亮（`latestHighlight`）、页数显示、引用/我的想法展示、查看全部高亮数量/`onShowHighlights`、回原文的 `pdfAvailable && normalizePageNumber(latest.page)!==undefined` 条件与 target `{page, highlightId?}`、同课题空态/项目存在文案、相关论文按钮 `title/onSelectRelated` 与 style 全保持。`notesTabSummary`（:86）是对旧局部计算的直接提取。
- **HighlightsTab**（:333）对照旧 `renderHighlightsTab`：`sortHighlightsByPage`、空态、旧版说明、article key/id/aria-label/style、引用/zhQuote/note 条件与文案、canBack 条件 `pdfAvailable && pageNumber!==undefined`、回原文禁用 title/提示两种分支、复制 PDF 页链接按钮 title/点击、reference 条件复制块引用按钮，逐项一致。`highlightLinkState`（:102）直接提取旧 `normalizePageNumber` + `formatPdfPageLink` 计算；纯测试覆盖无效页/缺 PDF/可用状态。
- **回调绑定**（workspace `renderDetailBody:4954`）：`onOpen/onCopyPdfPageLink/onCopyHighlightBlockRef/onOpenObsidian/onShowHighlights/onSelectRelated` 全透传到原 handler，无漏参；`DetailTabBar onSelectTab=setTab` 保持原行为（当前 tab 忽略同值、bump 重渲染）。纯组件 props 更新不缓存旧闭包；内联 lambda 每次父 render 重建与旧直接 render 等效，无 hook/memo 风险。
- **样式**：detail-tabs 使用的 `NOTE_SECTION/SECTION_ROW/SECTION_TITLE/MUTED_SMALL/COLORS` 与原文件一致；workspace 删除未再使用的 `formatSummaryProvenance/normalizePageNumber/latestHighlight/sortHighlightsByPage/TAB_LABELS` 导入（测试/类型检查无残引用），未改全局样式定义。

### 2.2 测试与 should-fix

- 新 `library-detail-tabs.test.ts` **9 条**有效：纯决策（label/键盘循环/trim latest/高亮 page 与 pdf link）、`renderToStaticMarkup` 验证 tablist/tab role/roving tabindex/Notes 内容/空态/Highlights 行/禁用/空态；静态 HTML 断言不是 mock 自证，但**没有交互事件断言**：
  - `renderToStaticMarkup` 不执行 `onClick`/`onKeyDown`；单测 `nextDetailTabKey` 只测返回值，未验证真实 `DetailTabBar` Arrow/Home/End 的 `preventDefault`、`onSelectTab` 调用和 timeout 后 DOM focus；旧实现也没有专门的 tab 键盘浏览器回放（搜索现有 run.mjs 无明显 tablist 键盘用例）。这是 E06 最主要 should-fix 测试缺口：建议补一条真实浏览器/或事件驱动 DOM 用例覆盖点击切 tab、ArrowLeft/Right 循环、Home/End、焦点落在 `lib-tab-*`、`aria-selected`/tabIndex 同步；以及 Notes/Highlights 各按钮回调（现有其它 library 回放会间接点到部分标签/高亮操作，但不系统）。
  - 单测空/旧模板分支与 highlights copy/back 静态文案断言有限，但浏览器既有 L03/Library 回放（23 条）覆盖属性 tab、详情渲染、高亮相关部分；无 exact 前后 HTML diff/golden，因此“等价”结论依赖代码对照+静态断言+回归，不是自动全量 DOM 快照。实际核对未发现 DOM/文案/条件偏差。
- 新组件纯函数无 hooks/refs，无重渲染/闭包失效问题；回调 props 全透传。E06 抽取的模块内聚改善成立。

### 2.3 行数口径必须更正

- HEAD 的 `library-workspace.ts` 实际行数（`git show HEAD:...` split）**5662**；当前 `library-workspace.ts` **5269**；新 `detail-tabs.tsx` **516**。
- 即：主文件单独减少 **393 行（-6.94%）**；但总代码 `5269+516=5785`，相对 HEAD **+123 行（+2.17%）**。`git diff --numstat` 也显示 workspace +71/-464（net -393）。
- `.tmp/l03s4/library-workspace.orig.ts` 非 HEAD 基准的测法会得到不同数（其冗余/行计数方式不同）；若报告写“提取努力净减约 438 行/总净减”，应改成“主文件净减 393 行；新增 detail-tabs 516 行，合计 +123 行；内聚/可测性提升，但未实现总 LOC 净减”。这是报告口径 should-fix，不影响行为验收。

## 三、验收建议与残余

- **L03 S4：建议自动验收通过（complete）**。核心要求“saved/unchanged 才本地合并、conflict/failed/skipped 不碰、dirty draft 不被覆盖、report/batch busy 与本地行一致、reload 失败保留、成功 reload 权威纠偏、D02/D03 不回退”已有真实浏览器+单测验证，无 must-fix。需保留残余：S4 只做现有 delta 字段乐观合并，accepted title/project fallback 标题未同步（should-fix 1），facets/筛选成员在延迟 reload 窗口可能短暂旧（should-fix 3），浏览器只证明客户端交互非真实 Host 并发写（should-fix 5）；补 add-project/reset/abort/二次 mutation 覆盖后更稳。
- **E06：建议自动验收通过（行为等价/内聚提取）**，无 must-fix。纯组件无状态泄露/循环依赖，DOM/键盘/回调/样式手工对照与 9 条单测+23 条既有回归通过；残余是键盘/回调交互自动化缺口（should-fix），不是已发现行为错误。**不要宣称总代码净减**：主文件 -393、新文件 +516、总 +123；只可写“workspace 单体减负约 393 行，抽出 516 行纯视图模块”。
- 测试命令/证据：`.tmp/review-wave7library/unit.log`、`.tmp/review-wave7library/browser.log`；本轮未修改主树/产品/测试/docs。
