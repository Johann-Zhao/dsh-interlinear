# Wave 9 复核：E06 filters-sidebar 抽取 + S4 title/canCreateProject（audit-reader）

基准 HEAD `f38c44a`。复核对象：当前 worktree 中 `src/client/library/filters-sidebar.tsx`（新，469 行）、`src/client/library-workspace.ts`、`src/client/library/detail-header.tsx`、新/改测试与 lead 合入的浏览器回放。指定 `.tmp/audit/review-wave9-library.md` / `.tmp/review-wave9library/` 本次开始时不存在；未改主树产品/测试/docs。

## 结论
- **Must-fix：无**。
- **E06 仍部分完成**：本轮仅将过滤侧栏/抽屉/chips 纯展示视图抽出，主文件 −410 行但新文件 +469 行（主+新净 **+59**）；`library-workspace.ts` 仍 4446 行，整体结构拆分未闭环，不能标 E06 完成。
- 抽取后结构、属性、样式、事件和 helper 语义与原代码一致；S4 title/return-state 的补充单测真实覆盖了空 delta、conflict/failed/skipped 忽略、dirty 草稿/旧基线保护、clean 采用新值；主树集成回放 2/2 真实通过。

## (1) filters-sidebar 等价性核对
- 原 `renderSidebar` 306 行 → `FilterSidebar`；`renderDrawer` 36 行 → `FilterDrawer`；`renderFilterChips` 81 行 → `ActiveFilterChips`；主文件保留同名薄转发并传 `session.result/session.query/ui.tagsExpanded/commitQuery/closeDrawer/updateUi`。
- 逐分支对照当前 diff 与原模块：
  - `result === null`：counts 用 `result ?? undefined`、`countText` 恒 undefined、课题/标签空态隐藏、清除按钮隐藏；与原一致。
  - 工作清单 7 项（全部/在读/待读/已读/3 个 flag）标签、title、计数、`aria-pressed`、className 与纯 helper（`clearWorklistFilters/isWorklistAllActive/toggleStatusFilter/toggleFlagFilter`）一致。
  - 项目：空列表文案、`projectFacetCount`、有/无结果分支、`projectLabel` 一致。
  - 标签：facet top8 + selected extras（含不在 facet 的已选 tag count=0）、展开全部/收起、8 项阈值、`aria-expanded`、title/计数文本与原一致。
  - Drawer：Fragment `key='drawer'`、backdrop key/aria-hidden/onClick、panel id/role/aria-label/class/固定定位样式、`sidebar` 透传一致；关闭按钮 `id='lib-drawer-close'` 仍在 `inDrawer` 分支内。
  - Chips：q/statuses/flags/projects/tags 顺序、移除 label/aria-label/title、未知 project key 回退、尾部“清除条件”、空时 null、`clearAllCriteria` 一致。
  - 样式对象/CSS 类/DOM 顺序/React key 均保留；新模块纯函数组件，无 hooks、无私有 ref、无缓存状态；main 中不再残留被搬走的 `TAG_PREVIEW_COUNT/FLAG_LABELS` 或未使用 helper import；`onCommitQuery` 实际走父组件唯一 `commitQuery`。
- **Should-fix（等价性细微点，非阻塞）**：原 `renderSidebar`/`renderFilterChips` 的 onClick 从 `sessionRef.current.query` 读取最新 query，抽取后用渲染时闭包 `props.query`。普通顺序用户点击/键盘事件下 React 会在下一次事件前重渲染，17 条单测+新浏览器回放（待读→#fixture→移除 chip→清除）均真实通过；但若同一 React 批次/脚本同步连点旧 DOM 节点，可能基于旧 query 连续 toggle。若要求严格逐位等价，可把 query getter 或父级 updater 传入；当前不构成可复现真实 UI 故障。
- 关闭后的 focus/body lock/drawer 状态仍留在原主组件（本轮无相关删除）；新模块无副作用。

## (2) S4 title / detail-header
- `detail-header.tsx` 仅 `新建并关联` 按钮 disabled 改为 `!canCreateProject(props.projectBusy, props.projectNewName)`；`canCreateProject` 为 `!busy && trim().length>0`，与旧内联表达式等价；输入 Enter 仍先调用 `onCreateProject`，父 `createAndLinkProject` 自行 guard busy/空/超长，语义未削弱。
- `list-sync` 现有 `acceptedBatchDeltas` 对 `saved/unchanged` 且 `title` 提供的项即使 `deltas=[]` 也返回；`paperAfterDeltas`/`detailAfterAcceptedDeltas` 应用 title 并同步 `bases.title`，不覆盖 tags/projects/summary 等。新增测试验证 title-only 空 delta、隐藏项更新记录、原位替换、原对象未 mutate；新 browser 验证真实行/详情标题更新。
- `reconcilePropertyForm` 既有逻辑：dirty 草稿保持用户 title 与旧 `formBase/formInitial`，不被 accepted server title/tag 覆盖；clean 表单采用 accepted detail 的新 title 与 tag。新增单测+主树 browser 都对上。
- 新浏览器回放 `L03 S4 R9`：p120(saved)/p118(unchanged) 行与 detail h3 显示服务器标题；p119(conflict)/p117(failed) 标题与状态不变；失败刷新后仍保留 50 行及本地合并、dirty 输入 `R9 本地未保存标题草稿` 保留并 detail h3 显示服务器新标题。`entry-library.tsx` 是 HEAD 干净文件且已有 `mutatePaper`/title 支持，测试真实走主树入口；lead 日志 `.tmp/audit/b9-browser-library.log` 为 2 passed/106 total。
- **Should-fix（覆盖非阻塞）**：skipped 标题不落地、clean 表单采用服务器 title 仅有单测，无真实 browser 分支；现有 browser 已覆盖 saved/unchanged/conflict/failed + dirty + failed reload，可后续顺带补 skipped/clean。

## (3) 行数实测（Python 当前工作树）
- `library-workspace.ts`：**4446**（HEAD 4856 → **−410**；`git diff --numstat` 19+/429−）。
- `library/filters-sidebar.tsx`：**469**（新文件）。
- 主+新文件本轮净增 **+59**；`detail-header.tsx` 371（1+/1−，无行数变化）。
- 与审计/报告口径 “−410/+469/+59” 一致；“全部视图 5450 vs 5391”按不同文件集合口径未独立重建，但主/新文件精确数字已核验。E06 仍应标部分完成。

## (4) 复跑证据
- 定向 library 单测（filters-sidebar/list-sync/return-state/detail-header/detail-tabs）：**5 文件 58 passed**（`.tmp/reader/round9-library-unit-review.log`）。
- 全量 library 单测：**13 文件 151 passed**，exit 0（`.tmp/reader/round9-library-allunit-review.log`）。
- 定向 browser `R9 extracted|L03 S4 R9|library:|L03 S4:`：**17 passed / 0 failed / 106 total**（`.tmp/reader/round9-library-browser-review.log`），包含新 2 条：
  - `PASS L03 S4 R9 ...`（644 ms）
  - `PASS R9 extracted filter sidebar and active chips ...`（316 ms）
- Biome 检查 6 个改动/相关文件：0 error（22 既有 warnings），exit 0。
- **残余/自动验收建议**：E06 视图拆分等价性可自动验收（无 must-fix，需保留“仍部分完成”口径）；若要求 drawer 关闭按钮/焦点恢复、标签展开/收起与 selected extras 的实时浏览器覆盖，目前只有静态渲染+回调单测和既有 drawer 背景关闭回放，建议补一条窄屏 drawer 操作回放作为 should-fix。S4 title 证据可支撑本轮关闭其标题/草稿缺口，不代表 E06 整体完成。
