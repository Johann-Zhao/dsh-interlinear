# Wave 11 复核：detail-overlays 抽取 + IME 修复 + chrome 新回放

基准 HEAD `1a91ce0`（code `1b07d38`）。复核对象：`src/client/library/detail-overlays.tsx`（新，466 行）、`src/client/library-workspace.ts`、`library-detail-overlays.test.ts`、`run.mjs` 新 R11 3 条、`entry-library.tsx` mock hooks，及 `chrome.tsx`/既有回归。只读复核，未修改主树产品/测试/docs。指定的 `.tmp/audit/review-wave11-overlays.md` / `.tmp/review-wave11ov/` 开始复核时不存在。

## 结论
- **Must-fix：无。** 三组纯 props 视图的 JSX/状态/文案/ARIA/样式/回调接线与原实现一致；IME 修复条件正确且只拦 composition 期间的 Enter，真实回放能捕获旧缺陷；新 3 条 browser 是真实按钮/事件/UI 断言，mock hooks 局限测试 fixture。
- **E06 仍部分完成**：pair 由 3993→3687（−306，含 IME +6），新 overlays +466，净 **+160**；不能称净减。

## (1) overlays 等价性
- **RowMenu**（`detail-overlays.tsx:46` 起）：`ui.rowMenu===null` 返回 null；先查 `items` 再以 `detail` 同 id 回退，找不到返回 null；Fragment key `row-menu-layer`、backdrop（aria-hidden、fixed inset 0 z55 transparent、onMouseDown 先 preventDefault 再 onClose）、menu（ref 原 rowMenuRef、id `lib-row-menu`、role menu、aria-label `更多操作：${title}`、keydown 原 handler、fixed left/top/z56/width 210/maxWidth/背景边框阴影 padding gap 全一致）；两项状态按钮（menuitem/tabIndex=-1/class 原、disabled=`status==='已读'||mutationBusy` 及 `在读` 分支、文案已是已读/标为已读、已是在读/标为在读、`closeThen` 先 `onClose` 再 quickStatus）、separator、复制论文双链（无 disabled、先 close 再 copy）。main wrapper 传原 `ui/session.items/session.detail/rowMenuRef/handleRowMenuKeyDown/closeRowMenu(false)/quickStatusForPaper/copyPaperLink`；`trigger` 旧实现同样未用，保留类型无行为差。
- **ResetDialog**（`:144` 起）：`pendingReset===null` 返回 null；detail 仅同 id 采用；paper 先 detail 后 items；`lastPage` 取 detail.lastPage ?? paper.lastPage ?? 0，title fallback pending.paperId；mode form/quick 文案、busy=`formBusy`/`mutationBusy`、alertdialog/aria-modal/labelledby/describedby、backdrop z80 rgba 点击 onCancel、dialog fixed 居中宽高/阴影/间距、description 两分支、取消按钮 `cancelRef`/disabled busy/onCancel、确认 primary/disabled busy/onConfirm、form 确认文案“重置页码并保存”均逐项一致。main 传原 `session.detail/items/cancelResetRef/cancelReset/confirmReset`；`onCancel` 经 React 传入的事件对象原函数同样忽略。
- **DetailPane**（`:275` 起）：
  - `focusedId===undefined`：`data-rd-detail-empty` + compact padding / 非 compact、`formatDetailEmptyHint(result!==null && totalAll>0)`，与旧一致。
  - 无匹配 detail：`detailError!==null && !detailLoading` → alert 卡片（标题/错误文案/重试按钮），否则 loading status aria-live polite aria-busy；重试按钮 `onRetryDetail(focusedId)`，main 用 `sessionRef.current` 且 focusedId 非空时 `loadDetail`；旧闭包同语义。
  - 有 detail：外层 gap compact 8/10、narrow 才有 `← 返回列表`（main `updateUi({narrowDetailOpen:false})`）；detailError alert 文案/重试（main 用当前 sessionRef focusedId loadDetail）；`DetailHeader` 的全部 props 映射核对一致（detail/mutationBusy/detailLoading/projectBusy/projectPanelOpen/projectButtonRef/onOpen/onOpenObsidian/onRemoveProject/onToggleProjectPanel/onQuickStatus；projectPanel projects/projectsLoaded/projectBusy/projectNewName/usePapersTemplate(←ui.projectUsePapersTemplate)/panelError/onAddExisting/onNewProjectNameChange/onCreateProject/onUsePapersTemplateChange，main 对应包装保留 void、清 error、create/add 等原逻辑）；`DetailTabBar activeTab/onSelectTab`、tabpanel id/role/aria-labelledby/tabIndex 0/style、`renderBody(detail)` 均一致。
  - 新模块仅 `React.createElement` 与纯展示；无 hooks、私有 ref/session 闭包、异步/写入/复制/焦点协议仍全部留在 main。`onOpen` 新链路可透传 optional target，但 `DetailHeader` 实际只传 `(id)`，行为无差别。main 已移除 `DetailHeader/DetailTabBar/formatDetailEmptyHint/SMALL_TEXT` 等无用 import，调用点仍 `renderBatchPanel(true):renderDetailPane()`、`renderRowMenu()`、`renderResetDialog()` 未变。
- **残余风险（should-fix 覆盖，非阻塞）**：RowMenu 的键盘菜单/Escape/backdrop、复制剪贴板端到端没有新增 browser 回放（单测实际调用 onKeyDown/onMouseDown/onClose/onClick 验证 ARIA、busy/status disabled、close→action 顺序与 fallback）；ResetDialog browser D03 覆盖 quick 模式与显式基线，form 模式/backdrop/Escape 主要靠单测/旧回归；DetailPane 的 ProjectPanel 操作（添加/新建/模板开关/移除项目）单测只渲染验证 projectPanel 打开时的字段，没有通过 DetailPane props 逐一点击这些嵌套回调（既有 library 回归覆盖实际面板行为）。不影响本轮等价性结论。

## (2) IME 修复
- main `handleSearchKeyDown`（`library-workspace.ts:2128` 附近）：先判 `event.key === 'Enter' && (searchComposingRef.current || event.nativeEvent.isComposing)`，命中只 `event.preventDefault()` 后 return；否则仍走原 `shouldSubmitOnEnter(event.nativeEvent, searchComposingRef.current)` →真提交才 preventDefault+submitSearch。
- 该分支只针对 Enter，其他键/Shift+Enter 仍由原 helper 判断；composition 持续时 Enter 被阻止默认表单隐式提交且不调用 submitSearch；compositionend 后 ref 由 Topbar 的 onCompositionEnd 回调置 false，真实 Enter 正常提交一次；不拦 Escape 取消输入、空输入由原 submitSearch/commit 逻辑处理。旧逻辑在 composing 时只是不调用 submitSearch、未 preventDefault，这是实际隐式提交缺口，新分支对症。
- 真实回放（run.mjs R15244 起）：先 `openD02Library` 得初始 query 1，输入 `ni`，DOM 派发 `compositionstart`，随后 **Playwright `input.press('Enter')` 真实键盘事件**（不是只调 mock/合成 submit）；等待并断言 query 仍 1、输入值保留 `ni`；派发 `compositionend`，`input.fill('机器学习')`、真实 Enter；断言最终 query 2、最后 payload.q=`机器学习`、输入保留、errors 空。旧代码会在真实 Enter 默认隐式提交时多出 query，该回放能捕获缺陷；不只依赖测试 runtime 声称。
- 单测既有 `ime.test` 覆盖 helper 的 native isComposing/keyCode229/Shift/普通 Enter；新 handler 测试缺口列为 should-fix：未直接覆盖只靠 native `isComposing:true`（不派发 compositionstart）的分支、Playwright 无法原生生成的真实系统 IME keyCode229/`key='Process'` 以及非 Enter 键的显式 handler 回放；当前回放已覆盖本 bug 主因（ref + compositionstart/End + 真实键盘 Enter）。

## (3) 新 3 条 browser 回放与 fixture
- **Topbar IME**：见上，真实 input/keydown/React onChange/Composition 事件链通过；`openD02Library` 后 q=机器学习只发 1 次提交；不 mock 掉 handler。
- **InfoPopover/Base**（R15316 起）：`openD02Library` 后 `failNextBaseStatus('模拟 Base 检查失败')` → 打开真实 `aria-controls="lib-vault-info"` 按钮，断言 aria-expanded false→true、panel role dialog/aria-label 论文库信息、实际位置/总唯一论文数文案、失败文案“检查论文库 Base 失败：模拟 Base 检查失败”与“重新检查”；真实点“重新检查”→恢复可安装按钮，日志 obsidian.base.status 2 次均 finished；点安装→mock 把 missing 置 installed，assert 成功 notice “已安装论文库 Base 到 Research/论文库.base” 且安装按钮消失、obsidian.base.install 1 次 finished；点面板关闭→panel null、aria-expanded false；点 notice 关闭→banner 消失；重新打开看到缓存 installed 文案；用 DOM 向真实 previousElementSibling backdrop 派发 bubbling click→panel null、aria-expanded false、errors[]。mock hooks（failNextBaseStatus/setBaseStatus/failNextUpdate）只在 entry-library fixture 初始化/分支，默认状态不变，不触生产代码、不改变既有测试行为。
- **Banners**（R15473 起）：真实刷新按钮 + failNextQuery(1)→query-error alert 文案出现且 rows 仍 50→真实点 banner“重试”→恢复无错误；聚焦 p120→`deletePaper('p120')`→点刷新→真实 focusNotice“选中的论文已不在当前论文库中，已改选相邻论文。”→点“知道了”消失；首行聚焦→阅读状态 group 点“已读”，failNextUpdate('模拟快捷状态失败') 使 RPC reject→真实 notice role=alert“修改失败：模拟快捷状态失败”→点“关闭”消失，并断言 p119 paperState 仍“待读”（未被失败写入伪成功）、errors[]。三组均真实 DOM 按钮取元素/点击与状态断言，未直接调用 mock 替代 UI。
- 新 3 条只覆盖目标行为；`setBaseStatus` 未在新增 test 使用（额外 fixture 控制，不影响运行）；`failNextUpdate` 抛错路径由现有 library-workspace 错误分支捕获，若 UI 没捕获会 errors/未恢复从而失败，测试有有效性。
- chrome additions 本身（本轮前已验收）为纯 props 视图；本轮新增回放恰好补齐上一轮 should-fix 的 IME composition、InfoPopover 真实打开/Base/关闭/backdrop、Banners error/retry/focusNotice 覆盖。残余如 should-fix：真实系统中文输入法（非合成 CompositionEvent）与键盘导航的桌面人工验收、Base blocked/modified/install 失败分支、notice info/success 颜色完整断言仍为环境/边角覆盖。

## (4) 行数、单测与复跑
- `library-workspace.ts` **3687**（HEAD 3993 → **−306**；`git diff --numstat` 62+/368−；含 IME 修复新增约 6 行）。
- `library/detail-overlays.tsx` **466**；本轮 pair 净 **+160**（466−306），main+overlay=4153 vs 3993；与 lead 报的全部新模块总 **5750 vs 5590**（+160）口径一致；E06 仍部分完成。
- unit 新文件 6 条，真实调用 `RowMenu/ResetDialog/DetailPane` 纯组件函数并断言 markup/回调参数/事件顺序/ref/fallback/空态/loading/error/详情 header/tab/body；非只静态 HTML。全部 library unit **15 文件 / 162 passed**（`.tmp/reader/round11-overlays-unit.log`）。
- 定向 browser filter `R11 chrome|library:|L03 S4 R9|L05b|R05:` → **23 passed / 0 failed / 115 total**；另跑 `D03:`（真实 quick status/reset overlay/batch）→ **4 passed / 0 failed / 115 total**（`.tmp/reader/round11-overlays-browser.log`、`round11-overlays-d03.log`）。全量 115 未由本复核重复跑，报告仅以上述定向/定向回归为准；new 3 条均各自 PASS。
- `npm run typecheck` exit 0；biome check overlay/main/新单测/entry-library：0 error（28 warnings，既有风格提示）。

## 验收建议
- **overlays 抽取等价性 + IME 修复 + 3 条 chrome 回放：可自动验收，无 must-fix。**
- Should-fix：补真实系统 IME/原生 keyCode229 与 handler 非 Enter/Shift 单测、RowMenu/ResetDialog form/backdrop/键盘 browser 端到端、DetailPane projectPanel 回调点击断言；均为覆盖加固，不阻塞本轮自动验收。E06 继续标仍部分完成。
