# Wave 12 独立复核：E06 list-view 抽取（非本代理改动）

- 对象：HEAD `0939cef`（code `c545bae`）上未提交 R12 list-view 切片：新 `src/client/library/list-view.tsx`、`src/client/library-workspace.ts` 的 `renderListPane` 薄转发、新 `tests/unit/library-list-view.test.ts`、E06 的 `.tmp/e06f/` 临时浏览器证据。
- 只读复核；仅写本报告与 `.tmp/review-wave12listview/`，未改主树产品/测试/docs、未提交。
- **结论：无 must-fix；E06 本轮抽取可验收。** 4 个纯视图与 main 转发在状态/条件/ARIA/style/文案/回调/子组件 props 上与旧实现等价；有一个明确 should-fix：main 留有多枚已搬走代码的未使用 imports，作者报告“imports 清理”不准确。另有测试粒度/覆盖缺口及 R12 浏览器 addition 尚未合入主 run 的残余。

## 一、实跑结果

- `npm test -w @local/research-desk -- tests/unit/library-list-view.test.ts`：**7/7 passed**。
- 全部 16 个 library unit 文件：**16 files / 169 tests passed**（`.tmp/review-wave12listview/unit-library.log`）。
- 主树当前 runner，`RD_BROWSER_FILTER='library:|R11 chrome|R9 extracted|R05:'`：**21 passed / 0 failed / 119 total**（`.tmp/review-wave12listview/browser-regression.log`）。
  - 含 library returning/import 两条、D02-1..9 批量/scope/报告、L05b container、R9 filter sidebar/chips、R11 chrome/IME/popover/banners、R05 抽屉批处理。
- 独立重跑 E06 临时 runner 的 R12 addition：`RD_BROWSER_FILTER='R12 list view'`（`.tmp/e06f/run`，source junction 指向当前主树 `src`）：**1/1 passed / 117 total**（`.tmp/review-wave12listview/browser-r12-rerun.log`）。
- 复核作者 `.tmp/e06f/browser-regression.log`：27 PASS（含 D03 quick status/reset/batch、workbench L05b、L03 sort/filter/100 行保存/load-more/root switch 等）；`.tmp/e06f/browser-r12.log` 1 PASS。
- `npm run typecheck -w @local/research-desk`：exit 0（`.tmp/review-wave12listview/typecheck.log`）。
- `npx biome check` 3 个改动文件：exit 0（`.tmp/review-wave12listview/biome.log`，0 errors；存在既有/测试非阻塞 warnings）；`git diff --check` exit 0。
- 未独立跑全量 browser/unit；本轮独立证据为 library 16 文件、主 runner 21 回放、临时 addition 1 回放。

## 二、等价性核对（逐项）

### 1. `ListHeader`（旧 `renderListHeader`）

- 外层 `key='list-header'`、flex column gap6 minWidth0；内层 flex row gap8 wrap minWidth0；布局 `!props.layout.wide` 才渲染窄屏筛选按钮，main 传 `layout` 完整计划，等价旧 `!layout.wide`。
- 筛选按钮保留 `ref: props.filterButtonRef`（同一 React ref 对象直传）、type button、class lib-btn、`aria-haspopup='dialog'`、`aria-expanded=props.drawerOpen`、`aria-controls='lib-filter-drawer'`、`onClick=props.onToggleDrawer`、title“打开工作清单、课题与标签筛选”；计数仍 `hasActiveCriteria(effectiveQuery(query))` 时 statuses/flags/tags/projects/q.trim 五类相加，否则空串，和旧字面量一致。
- h2 论文、`span role=status aria-live=polite` style 一致；`result===null` 时 no-connection“尚未连接服务”、error“读取失败”、其余“正在读取…”，有 result 时 `formatMatchCount(result.totalMatched)`，分叉完全一致。
- 排序 label style、`select aria-label='排序方式'`、`value=query.sort`、`disabled=!props.hasConnection`、options `SORT_OPTIONS` 同旧；main `hasConnection: props.connection !== undefined` 等价旧 `connection === undefined` 取反。
- **排序新鲜度**：旧 select onChange 在事件时读 `sessionRef.current.query` 再 `setLibrarySort(current, value)` 并仅 `next!==current` 时 `commitQuery`；新组件 onSortChange(value) → main closure 做同一读取/比较/commitQuery，闭包引用稳定 sessionRef，新鲜度等价。方向按钮同理：旧 onClick `commitQuery(toggleLibraryOrder(sessionRef.current.query))`，新 `onToggleOrder` → main 相同。组件本身无 sessionRef/私有状态泄漏。
- 方向按钮 aria-label `切换排序方向（当前${ORDER_LABELS[query.order]}）`、title、disabled、文案 desc“降序 ↓”/否则“升序 ↑”一致；末尾 `props.filterChips` 由 main `renderFilterChips()` 生成，传入 Child 后位于 header 根末尾，同旧注入位置。
- 未发现文案/属性/事件参数差异。

### 2. `ListEmpty`（旧 `renderListEmpty`）

- `box` 根 div/style（compact `22px 12px` / 非compact `28px 18px`、center column gap6 align center minWidth0）、`strong`、hint 条件 `copy.hint.length>0`/style、actions 条件/包装 div style 原样。
- `retry` helper 默认“重试”、class lib-btn、`disabled=props.ui.queryLoading || !props.hasConnection`、onClick `props.onRetryLoad`；等价旧 `ui.queryLoading || connection===undefined` 与 `loadFirstPage(sessionRef.current)`（main 在点击时读 sessionRef）。error 用 `retry()`；no-results 用 `retry('重试')`（与默认相同），同旧。
- 分支：no-connection `box(libraryListEmptyCopy('no-connection'))` 无按钮；loading 独立 root `role='status' aria-live='polite'` style + `copy.title`，不套 box；error `libraryListEmptyCopy('error', props.ui.queryError)` + retry；empty-library Fragment 两按钮“导入论文”primary/“选择 PDF 文件…”，disabled `ui.importBusy`，点击分别父 `onOpenImport`（main 原 updateUi 打开 import、关 info/rowMenu/importError）与 `onPickFiles=pickPdfFiles`；filter-empty copy+“清除条件”primary → `onClearCriteria` → main `commitQuery(clearAllCriteria(sessionRef.current.query))`；no-results copy+重试；ready null。全部与旧同。
- `ListEmptyUi` 虽只声明 queryLoading/queryError/importBusy，main 传完整 ui 对象，读取字段不串（error 只读 queryError，import 只读 importBusy）；compact 由 main 传 layout.compact。
- 无连接/筛选空/无结果文案均取 `libraryListEmptyCopy` 原 helper，未新增/改写文案，无串文案。

### 3. `ListFooter`（旧 `renderFooter`）

- result null→null；`planLibraryFooter(loaded,result.totalMatched,hasCursor)`；`!footer.show`→null；根 div style（padding6/10、borderTop COLORS.border、flex gap10 space-between wrap fontSize12 muted minWidth0）原样。
- 加载按钮 type button/lib-btn、`disabled=loadingMore || queryLoading`、onClick props.onLoadMore（main `()=>void loadMore()` 同旧）、“正在加载更多…”/“加载更多”条件原样；tabular-nums span `footer.text` 原样。
- main 传 `loaded: items.length`、`hasCursor: query.cursor !== undefined`、result/loadingMore/queryLoading 均取自同一渲染 `session/items/ui`；与旧读取时点等价，无 stale closure（父每次 render 重建 props）。

### 4. `ListPane`（旧 `renderListPane`）

- 根 `key='list-pane'`、flex column、gap compact?6:8、minWidth0/maxWidth100% 同旧；内部顺序严格 Header → inline batch（条件）→ batch report（条件）→ 带边框列表容器（listbox+footer）一致。
- `filtersActive = hasActiveCriteria(effectiveQuery(query))`、`classifyListView({hasConnection, result, loading:ui.queryLoading, error:ui.queryError, hasFilters})` 同旧；`multi=isMultiSelected(session.selection)`；`showInlineBatch=layout.narrow && !ui.narrowDetailOpen && multi` 同旧。main 传完整 `layout/ui`，新 props 类型只 Pick 所需字段，structural 兼容。
- inline 仅 showInlineBatch 真调用 `props.renderInlineBatch()`→main `renderBatchPanel(false)`；report 仅 `props.ui.batchReport !== null && !multi` 调用 `props.renderBatchReport()`→main 同旧 `renderBatchReport()`。渲染是同步调用，closure 捕获当前 render 的 ui/session；不会在条件 false 时提前求值（符合旧三元惰性）。
- 列表外框 border/radius10/overflow hidden/minWidth0/flex column/transparent 原样。listbox：`ref=props.scrollRef`（同对象直传）、id `lib-paper-list`、className `lib-scroll`、`role='listbox'`、`aria-label='论文列表'`、`aria-multiselectable=true`、`onScroll=props.onListScroll`（main `handleListScroll`）、overflowY auto/maxHeight calc(100vh - 220px)/minHeight200/position relative/minWidth0，全部原样。事件为直接 React handler 转发，未包错 target/this；单测拿到原始 element handler 调用。
- ready 时 `PaperRows` props：items、selection、`openMenuPaperId=props.ui.rowMenu?.paperId`、onRowClick、onOpen、onRowKeyDown、onRowContextMenu、onRowMenuButton 全部映射自 main 旧 handler；`onRowOpen` 仍由 main `(id)=>propsRef.current.onOpen(id)` 延迟读最新 props；handleRowClick/handleRowKeyDown/openRowMenuFromContext/openRowMenuFromButton 原函数直传。非 ready 渲染 `ListEmpty` 并传 state/ui/compact/hasConnection/onRetryLoad/onOpenImport/onPickFiles/onClearCriteria，均映射到对应 main 逻辑。
- `ListFooter` 紧随 listbox 之后（同一带边框容器内），传 result/items.length/hasCursor/loadingMore/queryLoading/onLoadMore，同旧位置/参数。
- 新模块只 import React、共享类型、纯 helper/format/layout/query/selection/theme/PaperRows，无 hooks（useState/useEffect/useRef/useMemo）、无 `sessionRef`/`propsRef`/私有 ref/fetch/timer/存储访问；是纯 props 渲染。
- main `renderListPane()` 仅构造 `session` 切片、ui/layout/refs/显式回调并 `h(ListPane, ...)`；原业务 async/协议/import/草稿/滚动/focus 均在 main。新增组件边界为无状态函数，不改变 DOM 层级/事件绑定/更新可见性。

### 5. 行数/覆盖面

- 独立 ReadAllLines：`library-workspace.ts` 当前 **3379**，HEAD 版本 **3687**；`git diff --numstat` **35+ / 343−**，净 **−308**；新 `list-view.tsx` **470**；X+Y **3849**，相对 3687 **+162**。
- 当前 E06 列表口径：main3379 + list-view470 + detail-overlays466 + chrome593 + filters-sidebar469 + detail-header371 + list-rows164 = **5912**（上轮5750按作者基线）；理解这是 E06 已搬出模块+main 的口径，并非所有 library 辅助模块总和（layout/format/query/selection 等另计）。本轮没有净代码减少，报告未夸大。

## 三、Should-fix / 测试缺口 / 报告口径

1. **明确 should-fix：main 仍留未使用 imports / type import（死代码）**。`src/client/library-workspace.ts` 中以下名字全文件只剩 import 一次、已无调用：line 36 `classifyListView`、`type ListViewState`；line 44 `ORDER_LABELS`；line 47 `SORT_OPTIONS`；line 53 `formatMatchCount`；line 54 `libraryListEmptyCopy`；line 56 `planLibraryFooter`；line 58 `PaperRows`（`rowDomId` 仍用，保留）；line 109 `effectiveQuery`；line 110 `hasActiveCriteria`。`setLibrarySort/toggleLibraryOrder/clearAllCriteria` 仍用于薄转发，保留正确。biome 当前配置不报 unused（exit0），作者报告中“imports 清理”不属实；建议删除以上 10 个 unused 绑定并保持 biome/typecheck。纯维护性问题，不影响运行/等价验收。
2. **新单测是真实 props/事件但非真实 DOM mount**：`renderToStaticMarkup` 验证标记，直接调用 `ListHeader/ListEmpty/ListFooter/ListPane(props)` 取 React element 调 handler，能抓到传入事件参数/ref identity/条件调用次数；没有 jsdom/browser 独立测纯组件。真实交互由浏览器回归覆盖，当前可接受。
3. **单测分支粒度可补（非阻塞）**：
   - ListHeader：只验 active 筛选 count6 与默认 desc；未验无 active 条件的“(计数)”省略、order='asc' 文案/aria，以及 main `onSortChange` 对相同 sort 不 commit 的封装分支（旧 wrapper 逻辑未变，风险低）。
   - ListEmpty：error 重试验证了点击与 `hasConnection:false` disabled，但未单独验证 `queryLoading:true` disabled；no-results 只验静态含“重试”，未点击 no-results retry（与 error 共用同一 retry helper，风险低）；no-connection 非 compact padding 未断言。
   - ListFooter：`loadingMore/queryLoading` 同时 true 只验合并 disabled/文案，未各自单独 true；plan show/隐藏分支已覆盖。
   - ListPane：inline 只测 `narrow:true, narrowDetailOpen:false, multi:true` 与默认 wide 非 multi report；未分别断言 `narrow:false && multi:true`、`narrowDetailOpen:true && multi:true`、`narrow:true && multi:false` 不渲染 inline，以及 multi 时 report 抑制已由 inline 用例 batchReport 非空且无 REPORT_SLOT 间接覆盖。条件代码与旧式完全一致，属补强用例。
4. **浏览器 R12 addition 仅临时 runner，主 run 未合**：主 `tests/browser/run.mjs` 搜索 `R12 list view` 为 0 次，当前总数119；临时 `.tmp/e06f/run/packages/research-desk/tests/browser/run.mjs` 含 addition 且 `src` junction 确实指向当前主树，独立重跑1/1 PASS，证据可信。其只真实操作 filter-empty 显示/清除恢复 rows50；sort/order/load-more/footer/empty-library/no-connection 等由已有 L03/D02/R9/R11 回放覆盖而非新 addition 单独覆盖。lead合入时把 addition 纳入主 run 并复跑即可，不阻塞本轮抽取验收。
5. E06 仍部分完成：main3379 仍含 Root render shell、batch/properties wrappers、Import/Topbar/Banners 等；本轮总行数+162，不能称代码净减/闭环。

## 四、验收建议

- **E06 R12（ListHeader/Empty/Footer/Pane 抽取）：无 must-fix，验收通过**；建议顺手清掉 main 未使用 imports（should-fix），补几个条件矩阵单测，并在下轮主 run 合入 R12 addition 后作为长期回放保留。
- 残余口径：纯组件抽取未改变运行时行为/协议/存储；E06 总体仍未完成、总代码 +162；没有本轮新增的功能性残余缺陷。
