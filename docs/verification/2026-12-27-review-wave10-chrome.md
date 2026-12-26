# Wave 10 复核：library/chrome.tsx 抽取（audit-reader）

基准 HEAD `6c84110`。复核对象：`src/client/library/chrome.tsx`（新，593 行）、`src/client/library-workspace.ts`、`tests/unit/library-chrome.test.ts`、相关单测与跑测；未修改主树产品/测试/docs。指定 `.tmp/audit/review-wave10-chrome.md` / `.tmp/review-wave10chrome/` 开始时不存在。

## 结论
- **Must-fix：无**。四组 JSX/函数状态分支逐项与旧 main 实现一致，回调/refs/ARIA/文案/样式/DOM 键保留；无 hooks、私有 ref 或 session 闭包进入新模块。
- **E06 仍部分完成**：主文件 −453 行但新模块 +593 行，本轮 main+新模块净 **+140**；不能称净减少。抽取本身可自动验收。

## (1) 等价性核对
- **baseAssetDescription**：`null+idle` / `null+busy` / `installed` / `modified` / `blocked(message)` / 其他（missing）分支文案与旧 `renderBaseAssetSection` 完全一致；busy 只在 status=null 时影响描述，与旧相同。
- **BaseAssetSection**：相对路径回退 `Research/论文库.base`、标题/副标题/路径/描述、`baseError` alert、`status?.canInstall` 时安装按钮（`baseBusy` disabled+“正在安装…”）、`status===null && baseError && !baseBusy` 的“重新检查”按钮、`onInstall/onRefresh` 接法均保留；main 传入 `() => void installVerifiedBase()` / `() => void refreshBaseAssetStatus()` 保持 void 包装语义。
- **InfoPopover**：Fragment `info-layer`、backdrop `aria-hidden` 点击关闭、panel `id=lib-vault-info` / `role=dialog` / `aria-label=论文库信息` / absolute 位置与宽高/颜色/overflow 样式、标题+关闭按钮、实际位置（缺失时“尚未读取论文库”）、`vault===undefined` 隐藏 Research 行、来源/检查时间/总数/异常数/未读取文案、空 issues “未发现异常。”、blocking/ warning 颜色与“阻断/提醒”前缀、`formatIssueLocation`、嵌套 `BaseAssetSection`（onInstallBase/onRefreshBase 透传）逐项一致。main 的 close/install/refresh 回调仍调用原 `updateUi/installVerifiedBase/refreshBaseAssetStatus`。
- **Topbar**：header 样式/`topbarGap`/relative；信息按钮 ref、aria-haspopup/expanded/controls、title、libraryDisplayName 与 ▾ span；infoOpen 才渲染 InfoPopover；搜索 form `role=search`、preventDefault+submitSearch、flex/maxWidth(wide?520:100%)；input ref/value=draftQ/placeholder/aria-label/aria-controls、onChange→updateSearchDraft、composition start/end→`searchComposingRef.current` 布尔维护、onKeyDown=handleSearchKeyDown；搜索 submit 按钮；刷新按钮 disabled=`queryLoading || connection===undefined`（main 传 `hasConnection: connection!==undefined`）、title、onClick=refresh、文本 `queryLoading && result!==null`；导入按钮 ref/aria/primary 样式/▾/onClick、importOpen 才调用 `renderImportPanel()`。refs 对象原样传入且挂在原 DOM 节点；无丢失/错绑。
- **Banners**：item 顺序与旧一致（import-status → importResult → import-error → query-error(hasResult) → focus-notice → notice）；优先级 progress>busy>importNotice、空文本跳过；import error alert+“关闭提示”、query error alert+“重试”(disabled=queryLoading)+重试回调从 `sessionRef.current` 取最新 session 后 loadFirstPage；focus notice status+“知道了”；notice role(error→alert 否则 status)、颜色 error/success/muted、关闭；空 items 返回 null；全部状态分支代码一致。main 的 onClear* 仍走原 `updateUi`。
- **净洁性**：chrome.tsx 仅 `React.createElement` 与纯 helper（format/view-theme/layout 类型），无 `useState/useRef/useEffect`、无私有 session/ref 闭包；main 已移除 `formatCheckedAt/formatIssueLocation/formatVaultSource/libraryDisplayName` 等旧 import 和旧 renderBaseAssetSection/renderInfoPopover/renderBanners 主体；typecheck 通过。布局/主题常量来源仍为 view-theme，无文案符号漂移。
- **细微但等价**：main 的 `renderBanners` 现返回 `<Banners/>` 元素（内部 items 空则 null），旧直接返回 null；React 输出 DOM 相同。`renderTopbar` 的 composition 回调由内联改 props 转发，仍同步写同一 ref。`importResult` 现在在 main 组装 props 时调用 `renderImportResult()`，旧在 renderBanners 中调用；该函数纯 JSX 无副作用，结果相同。

## (2) 单测与浏览器覆盖
- `library-chrome.test.ts` 5 条真实行为覆盖：baseAssetDescription 全状态；BaseAssetSection install/refresh 点击及 busy/disabled/error；InfoPopover 字段/问题列表/空 result/嵌套 Base/关闭按钮回调；Topbar 身份/ARIA/草稿 value/搜索 change+composition+keydown+submit preventDefault/刷新/导入面板条件/close install refresh props/loading disabled 数量；Banners 全六类渲染、role 数量、四类关闭/重试回调、空/null、busy/notice fallback。既有 `library-chrome` 中回调都是真实取元素后调用 onClick/onChange/onSubmit，不是仅静态 HTML。
- **Should-fix（覆盖缺口，非阻塞）**：
  1. Topbar 单测只断言 `onSearchCompositionStart/End` 回调被调用，未验证 Workbench 层 `searchComposingRef` 真被改动以及中文 composition Enter 不提交（现有 browser 搜索测试仅普通 fill+Enter；IME composition 展示测试目前测的是聊天输入框非库搜索）。可加主组件级/真实 browser composition 回放。
  2. InfoPopover 单测只点“关闭”按钮，未点 backdrop/嵌套 Base 的安装/重新检查经 InfoPopover 的透传；`onClose` backdrop 路径、base 操作端到端无 browser 断言。
  3. Browser 现有 20 条（本次 filter 实际 20 条）覆盖 Topbar 搜索提交过滤（D02-1 fill/Enter）、导入列表面板/失败重试/刷新（library import 2 条）、info 按钮存在与筛选 drawer 开合/宽度（L05b 3 条）、筛选 chips（R9）及 R02 阅读器；**未覆盖** InfoPopover 打开后字段/关闭、Base 安装/重新检查、Banners 的关闭/重试/焦点提醒/notice error 颜色与 role、导入进行中/失败提示的完整交互。现有回归通过说明未破坏旧路径，但以上分支建议补真实 browser 交互。
  4. Topbar 测试未显式断言 `preventDefault` 被调用（传 no-op），可加 spy；`notice.kind='error'/'info'` 角色与颜色只靠代码核对，建议补断言。

## (3) 行数实测
- Python：`library-workspace.ts` **3993**（HEAD 4446 → **−453**；`git diff --numstat` 42+/495−）；`library/chrome.tsx` **593**；本轮 main+chrome 净 **+140**；main+filters(469)+chrome(593)=5055，较上轮 main+filters 4915 同样 +140。Lead 的“总 main+新模块 5590 vs 5450”包含的更多历史新模块口径未逐文件重算，但主文件与 chrome 精确数字及净增一致。E06 仍部分完成，不可称净减。

## 复跑结果
- `npm run typecheck`：exit 0。
- 定向 library 全单测 **14 文件 / 156 passed**（`.tmp/reader/round10-chrome-unit-review.log`）。
- 定向 browser `library:|workbench: L05b|R9 extracted|L05b|R02:`：**20 passed / 0 failed / 107 total**（`.tmp/reader/round10-chrome-browser-review.log`）。
- `npx biome check chrome.tsx library-workspace.ts library-chrome.test.ts`：0 error（22 warnings），exit 0。
- **验收建议**：chrome 抽取的等价性可自动验收；E06 维持部分完成。Should-fix 为上述 InfoPopover/Banners/IME composition 的 browser 补测及 notice 颜色断言，不影响本轮 no must-fix 结论。
