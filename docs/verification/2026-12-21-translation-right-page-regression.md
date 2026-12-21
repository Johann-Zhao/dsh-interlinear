# 2026-12-21 · 中英对照右页空白回归与 P1 改进（docs/24）验收记录

本轮按 [docs/24](../24-中英对照右页空白回归定位与改进计划.md) 实施。没有调用真实模型，没有改名或写入旧 v2 缓存文件，也没有改缓存版本、翻译协议或模型提示词。回放直接读取本机 Fast-RUA 旧 v2 缓存与 parse-v2 数据。

## 1. 实施内容

### P0 · 右页布局与真实组件回归

- 从 `index.tsx` 的右页内联分支抽出 `TranslatedRightPage`（`src/client/translation-reading.tsx`），插件与浏览器回放共用同一份 DOM 结构。
- 右页的 `data-rd-translated` 画布由正常文档流块改为 `position:absolute; inset:0`，保留 `ref`、挂载、复制位图与 `visibility` 语义；连续译文重新占据页框顶部正常流，内部 `overflowY:auto` 自管滚动，右页父容器继续 `overflow:hidden` 裁剪。
- 新增 `tests/unit/translation-reading.test.ts`：守卫共享组件的画布必须绝对定位、不在流中挤占连续内容，且仅在原位/原页模式显示。
- 用无界面 Chrome + 真实 pdf.js/TextLayer + React/ReactDOM 18.3.1 挂载**实际 `TranslatedRightPage` 和实际 `ContinuousTranslation`** 回放。基线先用同一份旧内联 DOM（`variant:'replica'`）运行，旧结构得到 `topDelta=853px / 页面交集=0px / 页首命中=false / 首段可见=false`；换成修复后的共享组件后得到 `topDelta=0px / 交集=853px / 顶栏和按钮命中=true / 首段可见=true / 滚到底末段可见=true`，且连续模式隐藏底图。回放脚本/原始结果在 `.tmp/ui-harness/`（不入库），关键截图已转存到 `docs/verification/assets/`。

旧内联结构（复现白页）与修复后的实际共享组件，在 Fast-RUA 首页、659×853 CSS px、DPR 2 下：

| 测量项 | 修复前旧结构 | 修复后实际组件 |
|---|---:|---:|
| 右页框 top | 24 px | 24 px |
| 连续组件 top | 877 px | 24 px |
| 顶边偏差 | 853 px | **0 px** |
| 右页框与连续组件垂直交集 | **0 px** | **853 px** |
| 连续模式下译文底图可见 | false | false |
| 页首命中连续组件 | false | true |
| “重试原位排版”按钮经 `elementFromPoint` 命中 | false | true |
| 首段可见 / 内层滚到底末段可见 | false / false | true / true |

修复后的 5 个连续阅读节点共承载原 32 个 v2 源块（见 §4，不是丢字）。旧内联结构截图见 [修复前右页白纸](assets/2026-12-21-translation-before-right-blank.webp)，修复后见 [首页连续译文](assets/2026-12-21-translation-page1-continuous.webp)。

### P1 · 自适应擦除余量（原始字形框 vs 最终绘制框）

- `translation-layout.ts` 新增纯函数 `finalPaintedEraseRects`：按每个原始字形行框分别查找与其加宽后的水平范围相交的非本块 run 与图形，用实际可用上下间隙（减去 0.02 px 防贴边）限制上下余量，最多保留旧的 0.6+0.35 慷慨余量，不修改原字形框。结果**已经包含最终绘制余量**，绘制层不再二次扩张。
- `pdf/entry.ts` 的 `DirectGeometry` 记录真正属于当前块的 `ownedRuns`；`inspectTranslationArea(page, bounds, eraseRects, ownedRuns)` 直接校验最终矩形：任何触及正文框/擦除条的非本块 run（即使几何上碰巧在条内）都拒绝；本块 run 必须被完整包含；旋转字、图形、出界仍逐块拒绝。`finalizeGeometry` 改为一次自适应计算 + 校验，`structuredTranslationGeometry` / `regionTranslationGeometry` 也传入自己的 ownedRuns，不再按 0.6→0.25 两档猜余量。
- `TranslationGeometry` 新增 `eraseRectsAreFinal`。`translationGeometry()` 仍返回原始字形行框（既有单测期望不变）；`finalizeGeometry()` 标记 `eraseRectsAreFinal:true`。`TranslationInk` 通过 `inkEraseRect` 只对旧/未 finalized 矩形扩 0.35 px，对最终矩形原样绘制；旧的 `isTranslationAreaSafe` 兼容入口也区分两种语义。未新增任何整页级放松或缓存版本变更。
- 新增 `reader-layout.test.ts` 3 条：0.483 px 紧邻行间隙的上下余量均停在邻行外；近图形限制/远图形不限制且不修改输入；最终框不再扩、旧框仍只扩 0.35 px。

**本轮回放与计划基线的差异（如实记录）**：计划作者当时在 659×853 / DPR2 记录首页 3/32 通过、28 个摘要行因擦除冲突失败。本轮同一 PDF/缓存、DPR2 的修复前基线实测为 **31/32 通过、仅 `p1-b0` 图形冲突失败**，没有重现那 28 个擦除拒绝；因此不能声称“修复了本轮未重现的 28 块”。自适应实现由几何单测与实际浏览器回授验证覆盖，且跨宽度矩阵中观察到真实改善：修复前/后全量 `analyze` 扫描对比，p4 在 810、1296 px（DPR1/2）从 `placed 7/10` 提升到 `8/10`，其余页面的放置数没有回退；p10 的状态按 §5 修正。这个差异也说明旧字形裁边的 canvas 字体度量对回放环境敏感，后续若要重做计划里的 3/32 数字，应固定字体/缩放回放脚本。

逐块安全：810/1296 等宽度首页标题仍按原严格图形规则判断，未放宽；659/700 时标题仍为 `graphics-overlap` 使首页走连续，810/972/1296 时首页 32/32 原位（标题也通过未放宽的安全检查）。810、DPR2 的首页原位截图 [首页 810px 原位](assets/2026-12-21-translation-page1-810-inplace.webp) 与 659 第 3 页原位 [第 3 页 659px 原位](assets/2026-12-21-translation-page3-659-inplace.webp) 放大查看正文上下缘，未见英文残笔或跨栏误擦；第 3 页仍为 6/6 原位块、1 个重复页眉 retained，图和页码由原底图保留。此回放画布未绘制源位图（左右页都是白底），所以“图 2 可见”沿用上一轮的真实 canvas 回放/截图，本轮只复核其几何与 6 个 ink 节点。

### P1 · 连续译文按阅读段落合并

- `translation-state.ts` 新增 `groupReadingUnits`：仅对**非 P1 单元、role=body、translated、单个解析行的旧 v2 块**尝试合并；要求同栏、字号在结构 bodySize 的 8% 内、行间隙在常规行距附近（不超过 normalGap+0.42×bodySize）、下一行无段首缩进、有效宽度有交叠、本行原文无句末标点（`[.!?。！？:：;；]` 等）、下一行不是列表/编号开头。任何不满足或缺少结构信息的情况保持原顺序、原单块。
- 合并后保留第一个源块作为稳定 `id`（重开时分组结果确定），新增 `sourceIds` 记录所有内部源块 id；`zh` 用中文相邻拼接（相邻 ASCII 词间补空格），`sourceText` 用空格拼接。连续 `data-rd-ink` 节点渲染合并段；`continuousSelectionBoxes` 与 `HighlightedText` 把 `sourceIds` 传入选区框，`highlightedRanges` 接受 `box.sourceIds` 中的旧 `zhBlockId`，所以旧逐行高亮锚点仍命中合并段里的精确中文引文。
- 同时修正 `translation-page.ts: classifySourceRole`：不再把 Host parser 的 `headingLevel===2` 单行正文一律判标题（Fast-RUA 首页摘要行曾因 figure-heavy 页面的字号中位数被误标为 heading，导致无法按 body 合并）；保留 level 1，level 2 仅当行字号至少为结构 bodySize 的 1.15 倍。
- Fast-RUA 首页结果：32 个 v2 源块 → **5 个阅读节点** = 标题 `p1-b0`、图注 `p1-b42`、摘要标题 `p1-b43`、正文一 `p1-b44`（`sourceIds` = b44…b56 共 13 个）、正文二 `p1-b58`（`sourceIds` = b58…b73 共 16 个）。原 32 个放置源块全部有归属，连续视图从 32 个逐行缩进独立段变为 5 个可读节点；旧锚点 `p1-b45` 的精确中文引文能映射到合并段。
- 新增 `translation-state.test.ts` 5 条：header-only 原页原因与完整放置集合判定 2 条；阅读段落按句末断开、保留内部源 id/选区与旧高亮锚点、缩进不合并 3 条。

### P1 · 重试事件、解锁与状态一致性

- `ContinuousTranslation` 的事件改为：正文区指针按下、触摸、滚轮才触发 `onRead`；正文滚动键（↑/↓/PageUp/PageDown/Home/End/Space）才触发；按钮、链接、输入控件和顶部工具栏内的事件（含指针/键盘冒泡）一律不锁定连续模式。滚动位置仍由 `onScroll` 写入阅读记忆。
- `index.tsx` 新增 `retryTranslationLayout`：显式“重试原位排版”只重算布局（无 RPC、无模型）；若新报告通过 `isTranslationLayoutComplete`（存在非页眉应译项、failed=0、missing=0、每个 expected id 都在 placed 集合中），从 `continuousPinnedPages` 删除当前页并解除 pin；失败则保留 pin、组件实例与滚动位置，只更新原因。`translation-state.ts` 新增 `isTranslationLayoutComplete` 纯函数供状态与重试共用；`analyzeTranslationPage` 的 in-place 分支现在也要求 `allPlaced` 为真，不再仅看“没有失败”。
- 回放真实 `ContinuousTranslation` DOM 事件：按钮 `pointerdown` / `keydown Enter` 后 `readEvents` 仍为 0；正文 `pointerdown` 后为 1；容器 `Tab` 不计数、`PageDown` 从 1 到 2；点击“重试原位排版”后 `retryClicks=1` 而 `readEvents` 不增加（按钮没有先把页面 pin 住）。成功重试解除 pin 的集成路径由共同纯函数 + 代码连接覆盖，尚未做完整 index 应用级点击自动化，列入人工复核。
- 旧 v2 只有重复页眉且有效应译项为 0：新增早返回，结合 `hasReferences` / `includeReferences` 显示 `original / originalReason:'references'`、徽标“原页 · 参考文献”、状态“参考文献，已跳过翻译（可勾选“包含参考文献”）”；无参考文献标识则 `originalReason:'empty'`、徽标“原页 · 无可译正文”、状态“本页无可译正文（缓存中没有可放置的译文）”。Fast-RUA 第 10 页（缓存只有 `p10-b0`，`hasReferences:true`、`includeReferences:false`）由修复前 `in-place (placed 0/expected 0)` 变为 `original / 参考文献`；不再出现空的“原位显示”。

## 2. 自动检查与构建

- `npm run check`（typecheck + Biome lint + Vitest）：**71 个测试文件通过、2 个 manual 文件跳过（共 73）；728 项通过、3 项跳过（共 731）**。上一轮 docs/23 基线为 70 个文件通过、718 项通过；本轮 +10 条（`translation-state` 9→14、`reader-layout` 15→18、新 `translation-reading` 2）。首次全量跑出现过一例真实 PDF 分类用例 5 秒超时；隔离重跑 728 ms 通过、最终全量重跑全通过，属于机器瞬时慢用例，不是断言变化。
- `npm run build` 通过：`lib/index.js 347.4 KB`、`lib/client.js 914.5 KB`、`lib/client.pdf.js 2822.8 KB`（上一轮 347.4 / 906.0 / 2821.3 KB；只增客户端共享组件/自适应几何与状态代码）。
- 新增/相关单测共 10 条通过：`translation-reading.test.ts` 2；`translation-state.test.ts` +5；`reader-layout.test.ts` +3。既有的 `translation-geometry` raw 行框期望、`translation-state` 的原先 9 条、64 个其余测试文件均通过。

## 3. 全页 / 全宽度 / 全 DPR 的 DOM 可见性矩阵

无界面 Chrome，真实 `renderPage(..., {collectGraphics:true})` → `positionTranslationsWithReport` → `analyzeTranslationPage`，再挂载实际 `TranslatedRightPage` + 实际 `ContinuousTranslation` / `TranslationInk` / 原页说明。每组都检查：连续页面 `topDelta<=1`、页面高度交集≥页高−1、顶栏和按钮 `elementFromPoint` 命中、首段可见、内层 `scrollTop=scrollHeight` 后末段可见、底图不可见；原位页 `faceInkCount===placed` 且底图可见；原页无中文 ink。**7 个宽度 × DPR 1/2 共 14 组、每组 13 页，全部检查通过（无 bad）；DPR 1 与 DPR 2 的本轮回放模式/成功块数相同。**

每个宽度在 DPR 1 和 DPR 2 下的模式序列（`C` 连续 / `I` 原位 / `O` 原页，括号内 `placed/expected`；分组后 `data-rd-ink` 节点数另见括号）：

| 页宽 px | 13 页模式与成功块数 | 连续页 | 原位页 | 原页 |
|---:|---|---:|---:|---:|
| 648 | 1C(31/32) 2I(6/6) 3I(6/6) 4C(7/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(4/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(6/10) 13C(1/2) | 9/9 | 3/3 | 1 |
| 650 | 1C(31/32) 2I(6/6) 3I(6/6) 4C(7/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(4/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(6/10) 13C(1/2) | 9/9 | 3/3 | 1 |
| 659 | 1C(31/32) 2I(6/6) 3I(6/6) 4C(7/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(4/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(4/10) 13C(0/2) | 9/9 | 3/3 | 1 |
| 700 | 1C(31/32) 2I(6/6) 3I(6/6) 4C(7/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(4/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(4/10) 13C(0/2) | 9/9 | 3/3 | 1 |
| 810 | 1I(32/32) 2C(4/6) 3I(6/6) 4C(8/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(5/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(6/10) 13C(1/2) | 9/9 | 3/3 | 1 |
| 972 | 1I(32/32) 2I(6/6) 3I(6/6) 4C(7/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(5/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(6/10) 13C(1/2) | 8/8 | 4/4 | 1 |
| 1296 | 1I(32/32) 2I(6/6) 3I(6/6) 4C(8/10) 5C(6/9) 6C(5/9) 7I(1/1) 8C(5/7) 9C(7/11) 10O(0/0) 11C(0/2) 12C(6/10) 13C(1/2) | 8/8 | 4/4 | 1 |

同参数 659×853、DPR2 下逐页回放（本轮重点页）：p1 连续 31/32 放置、5 个阅读节点（标题/图注/摘要标题/两个合并正文段）；p3 原位 6/6、6 个 ink、1 个 retained 页眉、底图可见；p10 原页 0/0、0 个 ink、无连续面板（参考文献说明）。所有连续页在 7 个宽度下均满足顶边偏差 0、交集等于当前页高（839–1677 px 随宽度变化）、首/末可见、顶栏按钮可点、连续模式底图隐藏。逐页 `ui-pages-659-dpr2.json` 与全矩阵 `ui-matrix-final.json` 在 `.tmp/ui-harness/out/`。

“误擦”本轮以几何不变量验收：每个 accepted box 都必须通过带 `ownedRuns` 的最终矩形严格校验（非本块 run 一律不能相交、本块 run 完整包含、图形/旋转/出界拒绝）；全部 14 组扫描中 `positionTranslationsWithReport` 返回的每个 box 的 `eraseRectsAreFinal` 均为 true（`scan-post.json`），关键页截图人工放大查看无英文残笔。没有对 182 个格做逐像素差分的自动化视觉回归，这是后续可加强项。

## 4. 未做 / 桌面人工复核边界

- 未调用真实模型翻译新论文，也未新建 v3 译文；所有回放用旧 v2 Fast-RUA 缓存、零模型调用，`translatePaperPage`/缓存写入未被触碰。纯重试路径只读内存布局、无 RPC；但“显式重试成功解除 pin”的完整 index 状态流未做真实应用级点击自动化，仅由 `isTranslationLayoutComplete` 单测 + 代码审查覆盖。
- 回放是真实 pdf.js + 真实 DOM 的组件级回归，不是完整 DSH 桌面应用端到端自动化：未在桌面插件里人工复看实际缩放、延迟文字层/分批译文到达、失败后重试、单页↔双页切换、离屏返回、鼠标/键盘选区保存重开、滚边界翻页。本轮 harness 已验证首页和强制连续的第 3 页在连续/单页/双页的顶边与可见性，以及 13 页×7 宽度×DPR 的整页可见性；这些切换的完整状态机仍需桌面人工复核。
- 回放的译文底图是空画布（不复制源 PDF 位图），因此能验证 DOM 裁剪/命中/滚动，不能验证真实位图复制、图表保留与最终像素级残影；第 3 页图 2/页码保留沿用上一轮真实 canvas 回放证据。810 px 首页原位截图中标题和正文中文边缘干净，但标题附近图形与原始图标的最终叠合仍建议在桌面实际缩放中放大确认。
- 原计划作者记录的 659/DPR2 首页 3/32 基线在本轮独立回放中为 31/32（仅标题图形冲突）；未重现的 28 个擦除冲突不应计入本轮修复成果。本轮自适应几何的收益证据是 p4 在 810/1296 的 7→8 与全部紧邻行/图形/最终框单测，不是那 28 个未复现的数字。
