# R03 / R04 / R06 只读测量与设计报告

- 审计角色：`audit-reader`（子代理）；任务标识：`tree=tree-5135f302ff740e3f`，`tasks=r03-r04-r06-audit`。
- 测量对象：**HEAD 954930e 的干净归档**（`git archive` 解到 `.tmp/reader/archive`，`npm ci` 后运行）。测量期间主工作区有其他代理的未提交改动（HEAD 后来前进到 docs 提交），本报告的所有代码行号、DOM 行为与数值均来自该归档的 954930e，不混入并发修改。
- 写域：只写了 `.tmp/reader/**` 与新建的本文件；**没有改主工作区的产品源码、测试或现有 docs**。归档内只改了 `tests/browser` 下的测量副本（`run-measure.mjs`、`entry-measure.tsx`、`entry-measure-bilingual.tsx`）；归档产品源码保持 HEAD 原样。
- 运行环境：Playwright 自带 `bundled-chromium 161.0.8219.4`，headless，`--disable-gpu`，Windows 本机。所有时间为无头浏览器读数，**不是真实桌面 SLA**。
- 产物位置：
  - 日志：`.tmp/reader/logs/r03-matrix.log`（R03 矩阵）、`r04.log`（R04-A/B）、`r06.log`、`r06a.log`（R06-A 含菜单矩形复测）。
  - 原始 JSON（完整几何）：`.tmp/reader/out/r03-matrix.json`、`r03b-focus-source-chat.json`、`r04-scroll.json`、`r04-typing.json`、`r06-focus.json`、`r06-zh-highlight.json`、`r06-selection.json`。
  - 测量代码：归档内 `packages/research-desk/tests/browser/{run-measure.mjs,entry-measure.tsx,entry-measure-bilingual.tsx}`；其增量源码另存在 `.tmp/reader/src/part1-r03.mjs.txt`、`part2-r04.mjs.txt`、`part3-r06.mjs.txt`。归档内跑法（PowerShell）：
    `RD_MEASURE_OUT=<绝对路径>/.tmp/reader/out`、`RD_BROWSER_FILTER='MEASURE R03'` 等，在 `.tmp/reader/archive/packages/research-desk` 下 `node tests/browser/run-measure.mjs`。

---

## 0. 一页结论（按优先级）

| 编号 | 性质 | 一句话结论（实测优先） | 证据等级 |
|---|---|---|---|
| R03-1 | **高** | 840 / 1024 / 1093(1366@125%) / 1126(1366 展开 240 侧栏) 等窄面板打开 AI 时，AI 走 fixed 覆盖层：实测盖住正文槽 286–339 px（页面可见仅 61–66%）；在 1093 与 1126 面板下页面仍是**双栏对照**，右列（中文）约 **70%** 被 AI 盖住；同时 840/824/1024/1093/1126 都有顶栏按钮被 AI 或缩略图栏压住，**840/824 连“专注阅读”都点不到**。 | 实测 |
| R03-2 | **高** | 同时开 AI+缩略图：840 时两者合计只留 **250/732 px（34%）** 正文可见；824 侧栏面板 **234/716（33%）**；1024/1093/1126 约 56–58%。1366/1280 时 AI 在流内、缩略图却覆盖正文 162/187 px。只有 1600×900 与 1536@125% 真正两边并排不重叠（但 1600 双开后从双栏切成单栏，顶栏高 118 px）。 | 实测 |
| R03-3 | 中 | **没有水平滚动条**：doc/pageRoot/pane 的 scrollWidth−clientWidth 在 10 组配置全部为 0；顶栏靠换行（42 → 82/85 → 118 px）而不是横向溢出解决宽度。问题在覆盖、残留宽度与纵向高度，不是横向滚动。 | 实测 |
| R03-4 | 中 | 规划入参确实错位：`planReaderLayout` 用 `focusRect.width`（pageRoot 外框，含 28×2 padding），实测 `pane = 面板宽 − 98 − 已预留宽`（98=28×2+20×2+1×2）。840 开 AI 时规划认为阅读区 520 px，实际 pane 422 / 页面 412；规划 dock 320 px 但 CSS `minWidth:340` 实测 dock=340。不过 source/focus 单页模式因 pageRoot/专注 padding 吸收了差额，**没有复现“840–900 直接盖正文 16–20px”**（焦点模式 section 与 dock 实测重叠也是 0）；差额的实际危害是错误决策、右侧 bounds 偏差与 `/45vw` 等窗口口径。 | 实测 + 公式 |
| R04-1 | **高**（体验） | 真实 Workbench（虚拟 20/100/300 页、stub 渲染器）中，聊天输入每键同步耗时：20 页 **0.40 ms** → 100 页 **0.68 ms** → 300 页 **1.32 ms**（平均，线性增长）；但放一条 64 段、7844 字符的长 Markdown 回答后，每键 **8.62–9.46 ms**（p95 12.8–14.8 ms，20 键总计 172–189 ms），是 20 页无长回答的 **21 倍**。说明每次按键的主要新增成本在整条聊天消息树的 Markdown 重渲染，其次才是 O(N) 页槽重建。 | 实测（合成夹具） |
| R04-2 | 中 | 滚动：3.12 s 内连续 +42 px/帧×188 帧，20/100/300 页的 rAF 间隔均值都 16.66–16.67 ms、p95 ≤18.1 ms、最大 20 ms、无 >25 ms 帧、无 long task。CDP `ScriptDuration` 0.058→0.078→0.129 s，折合每帧 0.31→0.41→0.69 ms（~+0.0014 ms/页/帧）；`TaskDuration` 0.562→0.619→0.839 s。**在该 stub 环境下 300 页的 O(N) 滚动成本仍在帧预算内**，不建议先做重虚拟化；先做聊天输入隔离与 Markdown 缓存，滚动 O(N) 只做低风险减半（预算充裕再动）。 | 实测（stub，未含真实 pdf.js 栅格/文本层） |
| R04-3 | 信息 | 代码层面最大问题：`chatInput` 是 7734 行 `Workbench` 的顶层 state（L652），textarea `onChange` 直接 `setChatInput`（L7461），**无 `React.memo`/子组件隔离**；每条 assistant 消息在渲染时调用 `ReactMarkdown`（L7098）且 `remarkPlugins: [remarkGfm]` 每 render 新建数组；页槽数组 L6162 每次 render 重建。`pageSizeOf` 已是 Map O(1)（L2442–2452、L6164），closure-matrix 的“每页槽 find 查尺寸”在 954930e 已过时；`pageSizes.find` 仅剩 L1288（R01 行高复核，非滚动/输入热路径）。 | 代码 + 实测趋势 |
| R06-1 | **高**（键盘） | 笔记/高亮/摘要浮层：从菜单项按 Enter 打开后焦点落到 **`body`**（菜单项卸载，无初始焦点）；浮层 `role=dialog` 但无 `aria-modal`、无焦点陷阱、背景无 `inert`。打开后 Tab 顺序先到背景的 抓手/搜索，再进浮层 9 个控件，然后**逃逸**到背景“第 1/2 页下一页”（实测 1366/1024/840 完全一致）；在浮层最后一个控件（删除）Tab → 背景；从第一个控件（×）Shift+Tab → 背景“搜索”。× 或 Esc 关闭后 `activeElement` 都是 **`body`**，**未归还**吸顶栏的“笔记与摘要”触发按钮。 | 实测 |
| R06-2 | 中 | 浮层 bounds 在 1366/1024/840、scrollTop=320 时都完整在视口内且位于 sticky 顶栏下方（顶栏底 66/66/99 px，浮层顶 70/70/103 px，底 454.8/497.9/552.5 px < 视口）；role=dialog + aria-label 有。问题在键盘焦点与关闭归还，不在浮层几何（至少这三档）。 | 实测 |
| R06-3 | 中 | 840×900 时吸顶栏“笔记与摘要”下拉菜单被裁切：按钮矩形 49–148.3 px，菜单 `right:0` 贴着按钮右缘展开，实测菜单左缘 **−40.3 px**、宽 188.7，且 Tab 进入的菜单项“展开笔记与摘要”矩形 −33.3..141.3（部分在视口外）。1366/1024 正常在视口内。 | 实测 |
| R06-4 | **高** | 中文高亮恢复实测（隔离的 `BilingualMirrorPage`）：① 正确 offsets → `matched=1`，CSS Highlight 1 条、Range 正确；② 无 offsets 且引文唯一 → `indexOf` 命中，正常；③ **无 offsets 且文本重复**（标题“Re”在 10 与 23 两处）→ 静默命中第一处（10..12），`matched=1`，无歧义提示；④ offsets 错位（模拟重译后文本变化）、旧译文引文、block 不存在、缺 zhBlockId → 全部 `matched=0`、无 Highlight、**无任何界面/aria-live 提示**（`inlineStatus=null`、`ariaLiveTexts=[]`）；`data-rd-zh-highlights` 仅写入 article.dataset，全仓库无消费者。规则本就“有 offsets 不匹配就放弃绘制”，但没有把失败告知用户。 | 实测 + 代码 |
| R06-5 | 中 | 中文跨块选择：提示文案存在（L4588），但只写进正文上方 `[data-rd-highlight-status]` 槽（无 role/aria-live）。实测 scrollTop=436 时槽 rect 为 y=−279..−261（视口外）→ 跨块选择后页面无可见反馈；scrollTop=0 时槽 y=157..175 可见。 | 实测 |
| R06-6 | 中 | 中文选区的 `[data-rd-selection-menu]` 用 `selectionBounds()`（L3811–3814）硬编码 left 8 / top 72 / right innerWidth−chatDockWidth−8 / bottom innerHeight−8。实测 1366×768、对照模式滚动 216 px 后选中标题块：sticky 顶栏 y=24..106（高 82）但菜单 y=76..113 → **菜单与顶栏重叠 30 px**；再向下滚 220 px（scrollTop 436），**菜单坐标完全不动**（仍 76..113），而选区已滚到 y=−186..−152 → fixed 菜单悬空，不跟随也不关闭（`useLayoutEffect` L4086–4106 只处理 `source==='pdf'`）。 | 实测（中文选区菜单）；翻译弹层同机制为代码推断 |

---

## 1. R03 宽度 / 缩放

### 1.1 口径

- 视口 = 面板宽 × 高（`#wb-root` 占满），`deviceScaleFactor = dpr`；首屏无浏览器 chrome，实际桌面视口高度会因标签栏略小（本测量只对宽度与纵向溢出作结论，高度仅用于说明 118 px 顶栏在 614 px 高视口的占比）。
- “125% 缩放”用两种口径都测：
  - **Windows 显示缩放 125%**：1366×768 物理屏 → CSS 视口约 1093×614，DPR 1.25；1600×900 → 1280×720；1920×1080 → 1536×864。
  - **同 CSS 视口、DPR=1.25** 的 1366×768：验证仅栅格 DPR 变化是否影响布局（结果：S0/S1 的 pane/列宽/顶栏与 DPR=1 完全一致，布局是 CSS px 驱动）。
- 逐状态真实操作：打开 2 页 PDF 夹具（612×792）→ 点“中英对照”→ 等译文 → 开/关缩略图 → 点“问 AI”→ 再开缩略图 → 点“专注阅读”。每状态等待 0.9–1.6 s 让 R01 锚点事务（700 ms）与布局稳定后，读取真实 DOM 矩形。`reservedRight`/停留时间不会引入额外假设，数值直接来自 `getBoundingClientRect`/`clientWidth`/`scrollWidth`。
- 模拟 DSH 侧栏：在视口不变的前提下设 `#wb-root { margin-left: inset; width: calc(100% - inset) }`（保持面板右缘贴视口右缘，符合左导航栏场景）。`inset=240`（1366→面板 1126）与 `inset=200`（1024→824）。
- 每格完整数据（含 topbar 子项/按钮坐标、pane/section/chat/thumbs 矩形）在 `out/r03-matrix.json`、`out/r03b-focus-source-chat.json`。

### 1.2 实测主表（选择关键状态）

版式列宽：`single` 时 = 页 wrapper 宽；`bilingual` 时 = `(wrapper 宽 − 12) / 2`（逐列内容宽）。`覆盖` = AI dock 与缩略图栏在页面 wrapper 横向区间上的**并集**；“可见”= wrapper 宽 − 覆盖。括号内为占 wrapper 的百分比。

| 面板×视口 | 状态 | pane 宽 | 版式 / 列宽（中文正文字号） | 顶栏高 | AI dock（实际宽@左..右） | 缩略图栏（左..右） | 正文覆盖 → 可见 | 被盖住的顶栏按钮（实测矩形相交） |
|---|---|---|---|---|---|---|---|---|
| **840×900** | S1 对照 | 742 | single / 732 px（14 px） | 118 | — | — | 0 → 100% | — |
| | S2 对照+缩略图 | 742 | single / 732 | 118 | — | 620..824 | 166 → 566（77%） | 无 |
| | S3 对照+AI | 742 | single / 732 | 118 | 340@500..840 | — | **286 → 446（61%）** | **专注阅读、退出对照、原文、中文、重译本页**（“关闭 AI/笔记”在下一行未被盖；dock 自体有关闭 ×） |
| | S4 对照+AI+缩略图 | 742 | single / 732 | 118 | 340@500..840 | 304..508 | **482 → 250（34%）** | 同上 + 缩略图盖“重译本页” |
| | S5 专注 | — | **无法进入**：Playwright 点“专注阅读”被 `[data-rd-chat]` 子树拦截（2.5 s 超时，记录于 `interactionErrors`） | | | | | |
| **1024×768** | S0 原文 | 926 | source / 单页 916 | 42 | — | — | 0 | — |
| | S1 对照 | 926 | single / 916（16.95 px） | 85 | — | — | 0 | — |
| | S2 对照+缩略图 | 710 | single / 700（14 px） | 118 | — | 804..1008 | 0（在预留带内） | 无 |
| | S3 对照+AI | 926 | single / 916 | 85 | 369@655..1024 | — | **315 → 601（66%）** | **退出对照、原文、中文、关闭 AI、笔记与摘要 ▾** |
| | S4 对照+AI+缩略图 | 710 | single / 700 | 118 | 369@655..1024 | 439..643 | **并集 303 → 397（57%）**（缩略图 204 落在页面里；AI 99） | 同列：AI 盖“退出对照”；缩略图盖“重译本页” |
| | S5 专注（含 AI+缩略图） | 760 | single / 750 | 91 | 369@655..1024 | 439..643 | **并集 328 → 422（56%）** | 缩略图盖“原文、中文、重译本页” |
| **1366×768** | S0 原文 | 1268 | source / 1258 | 42 | — | — | 0 | — |
| | S1 对照 | 1268 | **bilingual** / 623+623（14 px） | 82 | — | — | 0 | — |
| | S2 对照+缩略图 | 1052 | bilingual / 515+515 | 82 | — | 1146..1350 | 0（预留带内） | 无 |
| | S3 对照+AI | **848** | **single / 838**（15.50 px） | 118 | 420@946..1366（在流内，reserved 420） | — | **0 → 100%** | 无 |
| | S4 对照+AI+缩略图 | 848 | single / 838 | 118 | 420@946..1366 | 730..934 | **162 → 676（81%）**（缩略图覆盖） | 无（但压住右侧一条正文） |
| | S5 专注 | 898 | single / 888 | 91 | 420@946..1366 | 730..934 | **187 → 701（79%）** | 无 |
| **1600×900** | S0 原文 | 1502 | source / 1469 | 42 | — | — | 0 | — |
| | S1 对照 | 1502 | bilingual / 740+740（14 px） | 82 | — | — | 0 | — |
| | S2 对照+缩略图 | 1286 | bilingual / 632+632 | 82 | — | 1380..1584 | 0 | 无 |
| | S3 对照+AI | **1082** | **bilingual / 530+530** | 82 | 420@1180..1600（流内） | — | 0 | 无 |
| | S4 对照+AI+缩略图 | **866** | **single / 856**（15.84 px） | 118 | 420@1180..1600 | 964..1168 | 0（两者都在预留带内） | 无 |
| | S5 专注 | 916 | single / 906 | 91 | 420@1180..1600 | 964..1168 | 0 | 无 |

**3 个 125% 物理屏口径 + 侧栏口径**

| 面板×视口 / DPR | 状态 | pane / 版式列宽（中文 px） | 顶栏高 | 覆盖 → 可见 | 被盖按钮 |
|---|---|---|---|---|---|
| **1093×614 @1.25**（1366×768 屏 125%） | S1 对照 | 995 / bilingual 486+486（14） | 82 | — | — |
| | S3 对照+AI | 995 / bilingual 486+486 | 82 | AI 393@700..1093 覆盖 **339 → 646（66%）**。右列起于约 552.5，覆盖其中约 338（**右列 ≈69–70% 被盖**；左列 486 完整） | **关闭 AI、笔记与摘要 ▾** |
| | S4 +缩略图 | 779 / single 769（14.23） | 118 | 并集 **327 → 442（57%）**：AI 393@700..1093 盖 123；缩略图（in-flow 预留 216）实测却在 484..688，压页面 204 | AI 盖“原文、中文”；缩略图盖“重译本页” |
| | S5 专注 | 829 / single 819 | 91 | 并集 **352 → 467（57%）** | 缩略图盖“原文、中文、重译本页” |
| **1280×720 @1.25**（1600×900 屏 125%） | S1 | 1182 / bilingual 580+580 | 82 | — | — |
| | S3 | 762 / single 752（14） | 118 | AI 420@860..1280 流内，0 覆盖 | — |
| | S4 | 762 / single 752 | 118 | 缩略图 644..848 盖 **162 → 590（78%）** | 无 |
| | S5 | 812 / single 802 | 91 | 缩略图 644..848 盖 **187 → 615（77%）** | 无 |
| **1536×864 @1.25**（1920×1080 屏 125%） | S1 | 1438 / bilingual 708+708 | 82 | — | — |
| | S3 | 1018 / bilingual 498+498 | 82 | AI 420@1116..1536 流内，0 | — |
| | S4 | 802 / single 792 | 118 | 两者都在预留带内，0 | — |
| | S5 | 852 / single 842 | 91 | 0 | — |
| **1366×768，DPR=1.25、CSS 宽不变** | S0/S1 | 1268 / source 1258、bilingual 623+623、顶栏 82 | — | 与 DPR=1 的 1366 **完全相同** | — |
| **1366×768 + 左侧栏 240 → 面板 1126** | S0 源 | 1028（栏前 1268→缩后 1028） | 42 | — | — |
| | S1 对照 | 1028 / bilingual 503+503（14） | 82 | — | — |
| | S3 对照+AI | 1028 / bilingual 503+503 | 82 | AI 405@961..1366 覆盖 **351 → 667（66%）**；右列（约 809..1312）被盖 351 → **≈70%** | **关闭 AI、笔记与摘要 ▾** |
| | S4 +缩略图 | 812 / single 802（14.84） | 118 | 并集 **339 → 463（58%）**（AI 135 + 缩略图 204@745..949） | AI 盖“中文、关闭 AI”；缩略图盖“重译本页” |
| | S5 专注 | 862 / single 852 | 91 | 并集 **364 → 488（57%）** | 缩略图盖“原文、中文、重译本页” |
| **1024×768 + 左侧栏 200 → 面板 824** | S0 源 | 726 / 单页 716 | 75 | — | — |
| | S1 对照 | 726 / single 716（14） | 118 | — | — |
| | S3 对照+AI | 726 / single 716 | 118 | AI 340@684..1024 覆盖 **286 → 430（60%）** | **专注阅读、退出对照、原文、中文、重译本页** |
| | S4 | 726 / single 716 | 118 | 并集 **482 → 234（33%）** | 同上 + 缩略图盖“重译本页” |
| | S5 | — | **无法进入**（专注按钮被 AI 盖住，点击超时） | | |

**原文模式 + AI 的补充（R03b，无对照）**：840/880/900/1024 宽时 `chatInFlow=true`，实测 pane=422/462/478/557、page=412/452/468/547，顶栏高 107/75/75/75；AI dock 实际 340/340/340/369，左缘 500/540/560/655 → 与页面、与 section 的重叠均为 **0**（正常模式页边 padding 28 + 专注 padding 24 吸收了 dock 的 20 px 宽度差）。专注模式 pane=472/512/528/607，重叠同样 0，顶栏按钮也未被盖。**因此 closure-matrix 中“840–900 会盖正文 16–20px”在本 HEAD 实测不成立；真实发生的是：规划数值与实测不一致（下面的公式）以及对照/缩略图的覆盖问题。**

### 1.3 宽度计算与代码根因（代码 + 实测校验）

| 事实 | 代码位置（954930e） | 实测校验 |
|---|---|---|
| 规划入参用**外框** `focusRect?.width ?? readerPaneWidth`，而 `focusRect` 是 `pageRootRef`（`padding:24px 28px 64px; maxWidth:1600; boxSizing:border-box; overflowY:auto`）的 `getBoundingClientRect()` | `index.tsx:1103–1119`（`readerLayout`）、`3686–3705`（focusRect RO）、`4678–4696`（pageRoot 样式） | `focusRect.width`=面板宽 840/1024/1366/1600；真实 `.rd-reader-pane` 宽恒为 **面板宽 − 98 − reservedRight**：无预留时 742/926/1268/1502；reserved 320/369/420/636 时 422/557/848/866，全部精确吻合 |
| 98 的构成：pageRoot 左右 padding 28×2 + section 左右 padding 20×2 + section 左右 border 1×2 | `index.tsx:4682`、`4848–4855`、`6146–6149` | 同上 |
| 规划 dock：`clamp(round(width*0.36), 320, 420)`；但 CSS dock：`width: chatDockWidth; maxWidth: 45vw; minWidth: 340` | `reader-layout-plan.ts:24–39`（L26）；`index.tsx:6946–6953` | 面板 840/824：规划 320，实测 dock **340**；1024→369、1093→393、1126→405、1280/1366/1600→420（规划=实测） |
| `minimumReader = inlineMode ? 760 : 420` 用于 `chatInFlow = chatOpen && width − dock ≥ minimum` | `reader-layout-plan.ts:29–32` | 840 对照：840−320=520<760→overlay（但 pane 742 若扣 340 = 402，也仍 <760）；**840 原文**：840−320=520≥420 → 规划判 in-flow，实际 pane 422、page 412，仅比 420 下限多 2 px；面板 824 原文时公式得 pane 406 <420（按已验证公式推得，该组合未单测） |
| `inlineReadingPlan = planInlineReadingView(inlineMode, readerPaneWidth)`；<960 单页，≥960 双栏 | `reader-layout-plan.ts:48–65`；`index.tsx:1121–1124`、`computeFitScale` 1652–1668 | 1366 对照后 pane 1268≥960 → 双栏 623；开 AI 留 420 后 pane 848<960 → 单栏 838；1600 双开留 636 → pane 866<960 → 单栏；1093/1126 侧栏 对照时 pane 995/1028≥960 → 双栏 486/503（与覆盖 AI 叠加成最差组合） |
| 缩略图“in-flow”只是正文 `marginRight` 预留 216；栏本体永远是 `position:fixed; right: chatOpen ? chatDockWidth+12 : 16; top:72; width:204; zIndex:66` | `index.tsx:6588–6608`；预留见 plan L32–37 & section `marginRight: readerLayout.reservedRight`（L4854） | 1366 AI 流内+缩略图：plan 判 thumbs 非流内（946−216=730<760）→ 栏 fixed 在 730..934，压正文 162（去流内本应无覆盖）；1093/1024 缩略图**判为流内**且预留 216，但 AI 是 overlay 时 fixed 右偏移仍减 `chatDockWidth` → 栏被推到页面里（1093：484..688 压 204；1024：439..643 压 204），预留带留在最右却空着。这是“预留位置与固定定位两套坐标”的直接冲突 |
| 专注浮层宽度 `(focusRect.width) − reservedRight`，无 pageRoot padding | `index.tsx:4830–4846` | 关注：专注模式 AI 的 in-flow 判断仍用外框 1126/840；但在 source 模式 840/880/900/1024 专注实测 pane=472/512/528/607 与 section 无重叠；覆盖问题集中在对照+专注（S5 的缩略图/正文覆盖见上表） |
| 聊天/缩略图 fixed 元素 `right:0`/`right:16` 以**视口**为基准；`top: focusRect?.top` / `top:72`；`maxWidth:45vw` | `index.tsx:6594–6599`、`6946–6952` | 侧栏模拟（面板右缘=视口右缘）下坐标正确；若真实 DSH 面板右缘 ≠ 视口右缘（右侧栏/圆角边距/iframe 偏移）这组 fixed 会错位。**未在真实 DSH 宿主中验证**，属代码推断 |
| 顶栏 zIndex 6（专注 5），AI 65，缩略图 66 | `index.tsx:4871–4889`、`6953`、`6599` | 被盖按钮无法点击：`[data-rd-chat]` 子树拦截点击实测（S5 @840/824 的 TimeoutError）；按钮矩形相交列见主表 |
| 顶栏按钮不换行单个（`whiteSpace:nowrap; flexShrink:0`），整行 `flexWrap:'wrap'`；标题在 `readerPaneWidth<1150` 隐藏（L5014–5015）；缩放滑条 width 92（`reader-toolbar-controls.ts:147–153`） | `index.tsx:4877–4889`、`5014–5015` | 顶栏高度 42（原文）→ 82/85（对照，视宽度）→ 118（窄屏/含 AI 或缩略图/侧栏）；1080p@125% 的 614 高视口里 118 px 占 19% 高。顶栏自身 `scrollWidth==clientWidth`，无横向溢出 |

### 1.4 最小修改设计（建议）

原则：**先保证实际正文可用宽度，再决定侧栏**；规划输入、预留宽度、实际面板摆放必须同源。

1. **统一“可用阅读宽”口径（核心，小改）**
   - `planReaderLayout` 的 `availableWidth` 改为稳定的“读者内容宽（未扣侧栏时）”：可用反馈安全的 `readerPaneWidth + readerLayout.reservedRight`（面板无预留时=实测 pane 全宽；有预留时恒等于已验证公式 `面板宽−98`），或直接在 `focusRect` 的 ResizeObserver 里同时存 `contentWidth = pageRoot.clientWidth − paddingLeft − paddingRight − sectionHorizontalChrome`。**不要**直接传 `readerPaneWidth`（它已是扣预留后的宽度，会在 in-flow↔overlay 间振荡）。
   - `dockWidth` 单源：`Math.min(420, Math.max(340, Math.round(availableWidth * 0.36)))`，CSS dock 用同一数（去掉或抬高 `minWidth:340` 不一致）；`45vw` 改为容器口径或移除。
   - `planReaderLayout` 返回/暴露 `backend` 以便测试与布局共用同一决策。
2. **overlay 时不要保留“被盖住的对照双栏”**
   - 新增 `overlayCover = (chatOpen && !chatInFlow ? dockWidth : 0) + (thumbsOpen && !thumbsInFlow ? railWidth : 0)`；`planInlineReadingView(inlineMode, Math.max(0, readerPaneWidth − overlayCover))`（或传 `effectiveReaderWidth`）。预期：1093/1366+240侧栏 的 S3 由 bilingual 切为 **single（原文/中文由用户选）**，AI 抽屉只盖单页右侧，左列/整页可见部分 ≥ ~590–640 px；840/1024 本就 single 不变；1600 S3（双栏 1082）不变；1600 S4 已 single 不变。需把开合 AI 视为布局切换事件（已有 `captureLayoutTransition/updateChatDock` 锚点事务与 R01 重排恢复，可直接复用）。
3. **抽屉不得盖顶栏/工具条，且两抽屉不叠**
   - 把 sticky 顶栏 zIndex 提到 fixed dock 之上（`>66`）并保持不透明底，或让 fixed dock 的 `top` 取实测顶栏底（阅读器已测 `readerTopbarRef` 高度；`y = pageRootTop + readerTopbarHeight`，可复用 L3707–3720 的测高）；缩略图栏 `top:72` 应改为同一实测值。这样任何宽度下 退出对照/关闭 AI/原文/中文/专注 都可点（关闭 × 仍留在 dock 自身）。
   - 两抽屉不能同时覆盖：规则 A（最小）——`chatOpen && thumbsOpen && !(chatInFlow && thumbsInFlow)` 时后打开的一个替换前一个（例如开 AI 自动收起缩略图，并在状态里记忆，关闭 AI 后可恢复提示）；规则 B——`thumbsInFlow` 要求 `chatInFlow` 或 `chatOpen` 为 false；当 `chatOpen` 是 overlay 时不把缩略图判为 in-flow，而是与 AI 共用右侧抽屉栈（叠在 AI 内或替换）。验收：不存在两个 fixed 面板同时压正文；任何状态下可见正文 ≥ 420 px（`minimumReader`）或页面仍完整可滚动阅读。
   - 缩略图固定栏的 `right` 必须由布局决定：in-flow 时放进真正的预留带（`right: 面板内容右缘 − 预留宽…`，或更稳妥地把 `section + 侧栏` 改成 flex/grid 兄弟布局，in-flow 的侧栏用流内元素、只有真抽屉才 fixed）。至少修复“in-flow 预留 216 但栏 fixed 被 `chatDockWidth` 推到正文上”的坐标冲突（实测 1024/1093）。若暂不改结构：`right = chatInFlow ? dockWidth + 12 : 16`（chat overlay 时不要减 chatDockWidth）。
4. **窗口无关的 bounds 口径（与 R06 共用）**：所有 fixed 面板/选区弹层以 `focusRect`（pageRoot 的 left/top/width/height）与 `readerPaneRef`/`readerTopbarRef` 矩形作为避让区域，而不是 `window.innerWidth`/`innerHeight` 硬编码（见 §3）。真实 DSH 若面板不贴视口右缘，当前 `right:0/16` 的 fixed 元素会落到面板外——需要在真实宿主确认，或改成相对面板右缘的 inset。
5. **可选（低优先级）**：顶栏在 `<1150` 时已隐藏标题；118 px 的窄屏双行可考虑把次要控件（缩放滑条/适配、抓手、搜索）折叠进“更多”，降低顶栏占比（614 px 高视口 118 px=19%）。与本批 P1 修复无依赖。

### 1.5 R03 验收矩阵（建议新增的真实浏览器回放）

- 视口集合：`840×900`、`1024×768`、`1366×768`、`1600×900`；`1093×614@DPR1.25`、`1280×720@DPR1.25`、`1536×864@DPR1.25`；`1366×768` + 面板左缩 240；`1024×768` + 面板左缩 200。沿用本次“margin-left/width”侧栏模拟或真实宿主。
- 状态笛卡尔：`原文/对照` × `无侧栏/AI/缩略图/AI+缩略图` × `普通/专注`（至少测各宽度下的核心 6 态；可复用本次 `run-measure.mjs` 的状态机与 `collectLayout` 断言化）。
- 数值断言：
  1. `dockWidth_plan === chatRect.width`（±1 px）所有宽度成立（当前 840/824 失败：320 vs 340）。
  2. `chatInFlow ⇒ pane.clientWidth ≥ minimumReader`（修正后）；且 `pane === panelWidth − 98 − reservedRight` 恒成立（回归锚点/重排）。
  3. 任意状态：每个顶栏按钮中心点 `document.elementFromPoint(cx,cy)` 返回按钮本身或其后代（**不能被 AI/缩略图/其他 fixed 层盖住**）——当前 S3/S4/S5 多个宽度失败。
  4. 同时打开 AI+缩略图时：不得两者都叠在正文上；`可见正文宽（wrapper ∪ 扣 overlay 并集） ≥ 420`（或双栏状态两者均在预留带内，`overlapSlot=0`）——当前 840/824/1024/1093/1126 的 S4 失败。
  5. 双栏仅在 `实际 pane − overlayCover ≥ 960` 时出现；双栏列宽 ≥ 470；单栏页宽 ≥ 470（或保持 `minimumReader` 的同一阈值）。
  6. `documentElement.scrollWidth ≤ clientWidth`、pageRoot/pane `scrollWidth ≤ clientWidth`（当前全过，防回归）；顶栏高度记录作信息/阈值（如 ≤ 120）。
  7. `窗口宽度不变仅改面板宽度` 时：pane/版式/覆盖随面板重排（本次已验证源状态 1268→1028、926→726；修正后还应验证 S1/S3 的版式随有效宽度切换）。

---

## 2. R04 性能

### 2.1 口径与合成夹具（明确非真实 SLA）

- 真实 `Workbench` 组件 + 真实 React 18 + 真实 `BilingualMirrorPage`（inline 场景）在生产构建（`NODE_ENV=production`）下，用 `run-measure.mjs` 的 `measure.html` 入口；归档副本 `entry-measure.tsx` 增加 `?book=N&fast=1`：
  - `bookMeta` 呈现 N 页（第 1/2 页 612×792 保持与真实夹具一致；其余按 612×792、612×1000、595×842、648×792 混合），`paper.page` 立即返回；`fast=1` 把所有 mock RPC 延迟置 0。
  - `?book=N` 时替换 `pdfChunk.renderPage` 为同步 stub（仅画白底+灰条、触发 `onCanvasPainted`、返回 `links:[]`），并替换 `renderThumbnails` 为现有 SVG 桩。**因此 R04 只隔离测量 Workbench 自身的 React/布局/滚动/输入主线程工作，不含真实 pdf.js 栅格化、文本层生成、真实画布内存与合成；不得把绝对数值当桌面 SLA。**
  - 长回答：`?long=1` 时 mock `chat.poll` 在问题包含 `LONG_PERF` 时返回 64 段 Markdown（`###`×64、列表、粗体、行内代码），DOM 内文本 7844 字符、`dock.innerHTML` 16,505 字符、64 个 `h3`。这是合成“长回答”，可能短于/长于真实回答。
- 滚动：页面内 rAF 循环每帧 `scroller.scrollTop += 42` 持续 3.2 s；同时用 CDP `Performance.enable/getMetrics` 取 Script/Task/Layout/Recalc 累计秒，以及独立 rAF 采样帧间隔。滚动前先测 1.6 s 空闲作基线（Script 0.0000 s、Task≈0.0002–0.0004 s）。
- 打字：打开 AI 后（source/inline 两种对照模式），先测 20 个汉字通过 React 兼容的受控输入事件（原生 value setter + `InputEvent{inputType:'insertText',bubbles:true}`）逐个同步派发；一次派发从 setter 到 `dispatchEvent` 返回即 React 离散事件同步 render+commit 的 handler 耗时；之后再用 Playwright `keyboard.type(20 字, delay:18ms)` 真实键盘输入配合 rAF 采样帧间隔。
- 机器/浏览器：同上（headless Chromium，无 GPU）。样本为每场景一次（滚动每档一次 188–189 帧）；**只用于相对比较**，抖动/偶然性未做统计显著性。

### 2.2 滚动实测（`out/r04-scroll.json`）

| 页数 N | DOM 元素数（滚动前→后） | 页 wrapper / canvas | 滚动后已绘制页 | scrollHeight | 采样帧数 / 时长 | rAF 均值 / p95 / 最大 / >25 ms / >50 ms | CDP ScriptDuration | Script/帧 | TaskDuration | LayoutDuration | RecalcStyleDuration | longtask(>50ms) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 20 | 169 → 165 | 20 / 20 | 6 | 33,442 | 188 / 3.12 s | 16.67 / 18.0 / 18.7 / 0 / 0 ms | **0.0576 s** | **0.306 ms** | 0.562 s | 0.0049 s | 0.0027 s | 0 |
| 100 | 649 → 645 | 100 / 100 | 6 | 167,442 | 189 / 3.13 s | 16.66 / 17.8 / 18.7 / 0 / 0 ms | **0.0776 s** | **0.410 ms** | 0.619 s | 0.0045 s | 0.0008 s | 0 |
| 300 | 1849 → 1845 | 300 / 300 | 6 | 502,442 | 189 / 3.13 s | 16.66 / 18.1 / 20.0 / 0 / 0 ms | **0.1294 s** | **0.685 ms** | 0.839 s | 0.0057 s | 0.0009 s | 0 |

观察：
- 每档均从第 1 页滚到第 6 页（5 次跨页，含 5 次 `setCurrentPage` 触发 React 重渲染），已绘制页稳定保留在 6 页附近（离屏卸载在工作）。
- Script 成本随 N 线性上升：20→100 页 +0.020 s（+0.106 ms/帧），100→300 页 +0.052 s（+0.274 ms/帧），约 **+0.0014 ms/页/帧**；N=300 时 O(N) 部分约 0.38–0.4 ms/帧，仍只占 16.7 ms 帧预算的 ~2–4%。在此口径下 rAF 从未超过 20 ms，**没有观察到掉帧或 long task**。
- `TaskDuration` 也随 N 增（0.562→0.619→0.839 s/3.12 s），比 Script 增量大，包含滚动事件/IntersectionObserver 调度/渲染管线等浏览器侧任务；不全是 JS。LayoutDuration 不随 N 增长（0.005 s 级），RecalcStyle 可忽略。
- 限制：stub 渲染使每页只画一个 2D 条纹，真实 pdf.js 的 canvas 重绘、文本层（大量绝对定位 span）、`renderPageNow` 的栅格/取消成本都不在内；真实大页连续滚动的主线程占比**未验证**，需另做真实 pdf.js 场景的性能回放（见 §2.5）。

### 2.3 聊天输入实测（`out/r04-typing.json`）

所有场景 1366×768、DPR1、`book=N&fast=1`；同步 20 键为一组（len 0→20、焦点保持在 textarea，全部验证）；键盘 20 字 delay 18 ms。

| 场景 | 页数 / 状态 | DOM 元素数（整页） | 同步 20 键：总 / 平均 / p50 / p95 / 最大 | 相对 src20 平均 | 真实键盘期间 rAF gap：均值 / p95 / 最大 / >25 ms 次数 |
|---|---|---|---|---|---|
| src20 | 20 页，source，无长回答 | 187 | 8.1 / **0.40** / 0.3 / 1.5 / 1.5 ms | 1× | 16.59 / 18.5 / 24.3 / 0 |
| src100 | 100 页，source | 667 | 13.5 / **0.68** / 0.6 / 1.4 / 1.4 ms | 1.7× | 16.49 / 18.1 / 18.2 / 0 |
| src300 | 300 页，source | 1867 | 26.5 / **1.32** / 1.2 / 2.3 / 2.3 ms | 3.3× | 16.56 / 18.6 / 20.3 / 0 |
| inline20 | 20 页，对照（等待译文完成，实际 pane 1268→对照下为双栏→开 AI 后单栏） | 235 | 9.4 / **0.47** / 0.5 / 1.2 / 1.2 ms | 1.2× | 16.36 / 17.9 / 18.5 / 0 |
| inline100 | 100 页，对照+AI | 715 | 14.5 / **0.72** / 0.6 / 1.3 / 1.3 ms | 1.8× | 16.67 / 18.3 / 18.3 / 0 |
| **long20** | 20 页 + 64 段 Markdown 长回答 | 638（chat 内 468 nodes） | 172.4 / **8.62** / 8.0 / 12.8 / 12.8 ms | **21.6×** | 16.36 / **23.3** / **25.9** / **1** |
| **long100** | 100 页 + 长回答 | 1118（chat 468） | 189.2 / **9.46** / 8.9 / 14.8 / 14.8 ms | 23.7× | 16.60 / **24.4** / **26.7** / **1** |
| **long20inline** | 20 页 + 对照 + 长回答（开 AI 后单栏） | 687（chat 468） | 173.8 / **8.69** / 8.4 / 13.1 / 13.1 ms | 21.7× | 16.57 / **25.5** / **25.8** / **3** |

长回答首次出现：按 Enter 到 64 个 `h3` 全部出现在 DOM 用 463–484 ms（含 mock `chat.poll` 的 400 ms 等待间隔；本次合成回答渲染本身未观测到 >50 ms long task，说明该 7.8k 字/64 段规模的一次性解析 <50 ms；分块流式未见）。

解读：
1. **页数带来的每键成本**：20→100→300 页为 0.40→0.68→1.32 ms，约每 +100 页 +0.31–0.33 ms，线性。即使 300 页，这个量级本身不构成肉眼可感的卡顿（<1.5 ms），但说明**每次按键都在按页数做额外工作**（与代码：顶层 state → 全 Workbench 重渲染 → 重建 N 个页槽元素一致）。inline 相对 source 仅 +0.04–0.07 ms（本场景只挂载了少量已绘制页的 mirror，不能推断译文很多时仍这么低）。
2. **长回答是主因**：同样 20 页，加了 64 段 Markdown 后每键从 0.40 ms → **8.62 ms**（p95 12.8 ms，20 键合计 172 ms），键盘输入时出现 23–25.9 ms 的帧间隔（1–3 次 >25 ms/20 字，无 >50 ms）。这些帧间隔意味着约每十几键就有一帧错过 16.7 ms 节奏（在 headless 快速 CPU 下；真实桌面更慢的 CPU 上可能更差，但**不能外推**）。页数从 20→100 在长回答场景只增加 0.84 ms/键（占比 <10%），再次说明 Markdown/消息树重渲是主导，页槽重建是次要。
3. 所有场景输入后 `ta.value.length` 均为 20、焦点仍在 textarea，输入事件链路有效。

### 2.4 代码驱动的全量重算/重渲染地图（954930e 行号）

**A. 状态钩子全部在 7734 行的 `Workbench` 函数顶层（无子组件隔离）**

- 典型：`chatInput` L652、`chatMessages` L659、`readerMenuOpen` L647、`toolsOpen` L650、`readerStatus` L569、`highlights` L585、`highlightStatus` L586、`inlineStatuses` L597、`pagePaintVersions` L605、`translationGraphicsByPage` L635、`summary` L883、`noteMeta` L897、`pageLinksByPage` L970、`readerScale` L971、`readerPaneWidth` L975、`layoutRestoreTicket` L992、`focusRect` L1103、`thumbs` L1126 等。
- `Workbench` 是单个巨型函数组件，返回单棵 JSX 树（`return h('div', …)` L4691 起）；**整个 `src/client/index.tsx` 里没有 `React.memo`、`useDeferredValue`、`startTransition`、`useSyncExternalStore`**（grep 仅命中 `useMemo` 4 处：`diagnostics` L546、`readerLayout` L1111、`inlineReadingPlan` L1121、`pageSizesByPage` L2442）。因此上述任一 `setState` 都会重新执行整个函数体、重新创建整棵树（React 随后按 props 对比决定 DOM 是否变更，但 render 计算与元素创建已发生）。

**B. 输入路径**

- `textarea value={chatInput}` + `onChange: setChatInput(event.target.value)`：L7457–7461；`chatInput` 只被这一个输入框与发送逻辑使用（发送时读取 `chatInput.trim()` L4131）。
- 每次按键 → `setChatInput` → 顶层重渲染 →
  1. 页槽循环 `Array.from({ length: opened.pageCount })` L6162 起：为每页调用 `pageSizeOf`（已是 Map，O(1) L2442–2452/L6164）、`pdfFaceLayout`、拼页面样式与子元素；N=300 时创建 300 个 wrapper 及其 canvas/overlay/源码文本层等大量元素。
  2. 聊天消息列表：每个 assistant 消息调用 `h(ReactMarkdown, { remarkPlugins: [remarkGfm] }, message.content)` L7098；`[remarkGfm]` 每次 render 新建数组，`ReactMarkdown` 未 memo，因此**每次按键都对全部历史回答重新 parse Markdown → 生成 React 元素树**。摘要正文同样 `ReactMarkdown` L5883。
  3. 顶栏/工具行内联的 `renderInlineToolbar`（L4247 起）及全部分支、工具面板、缩略图列表（`Array.from({length: pageCount})` L6688）等都被重新求值（缩略图/element 创建只有在 `thumbsOpen` 时才发生，但渲染函数仍被调用）。
  4. 子组件：`BilingualMirrorPage` 是普通函数组件（`mirror-page.tsx:297`，无 `memo`），在对照模式下对每个已渲染页由 L6212–6237 重新创建元素 → 每次按键这些 mirror 组件函数也重新执行（其内部 session 用 `useMemo` L336–344、displayModel L348 等做了局部缓存，但函数体、flow 构建等仍执行）；`ReaderScrollRail` 等同样。
- 实测对应：每键开销随 N 线性（页槽元素创建）且长回答时大幅跃升（Markdown 解析/重建）——与上述代码路径吻合；不过**未单独隔离测量**每个子树的耗时（见未验证项）。

**C. 滚动路径**

- `handleReaderScroll`（L2924–2938）：rAF 合并；`scrollTop>160` 时只切一次 `readerToolsVisible`（L2930–2935，滚过阈值触发一次重渲染）。
- rAF 内 `updateVisiblePages`（L2793–2918）：
  - 遍历 `page=1..opened.pageCount`：`pageWrapperRefs.get(page)` 并 `getBoundingClientRect()` 建 `boxes`（L2810–2816）——每 tick O(N) 读取所有页几何。
  - `pageAtViewportY(boxes, center)` L2819；`visiblePageNumbers(boxes,top,bottom,0)` 与 `…,1`（L2860–2861）各再扫一遍；`reader-layout.ts:30–68` 的两个函数都是线性扫描/建 Map。
  - `captureReadingAnchor()`（L1062–1083）在 `updateVisiblePages` 末尾（L2907）执行：遍历 wrapper Map 直至找到包含 paneTop 的页（L1068–1081），N 页长文且当前在尾部时 ≈O(N)。
  - 页变化时 `setCurrentPage` + `setReaderStatus`（L2820–2823）→ 一次 React 重渲染（重建整棵页树，见上）。页内滚动不触发 setState（除首次越过 160 的 `setReaderToolsVisible`）。
  - `renderPageNow`（L2560+）只在需要页/邻页时调度；`unloadFarPages`（L2754–2772）每 tick 遍历 `renderedPagesRef`（最多 RENDERED_PAGE_LIMIT，6 左右）。
  - 另有 `IntersectionObserver` 观察全部 wrapper（L2940–2947）并把交叉变化汇入同一个 `handleReaderScroll`（若 scroll rAF 已结束而 IO 回调后到，会额外多跑一次 `updateVisiblePages`，但同一 rAF 内被 `scrollRafRef` 合并）。本次未直接计数 IO 额外 tick。
- `pageSizesByPage` Map 已在 HEAD 提交：**页槽内 O(1)**，closure-matrix 的“每渲染页槽调用数组 find”已修；仅 `inlineHeights` 复核 effect 在高度事件里用 `pageSizes.find` L1288（属 R01 复核，每次增高的页一条；300 页混合行高场景也很少触发）。
- 其他状态更新：`reportPagePaint`/`setPagePaintVersions`（每页绘制完一次）、`setPageLinksByPage`（每次 renderPageNow 完成）、`setTranslationGraphicsByPage`（对照页完成）、`reportInlineStatus`（每翻译批次）、`reportInlineHeight`（mirror ResizeObserver，≥1 px 变化时）都会触发 Workbench 重渲染（含所有页槽/消息树），但频率低于输入与滚动；未在本次实测覆盖。`chat.poll` 轮询间隔 400 ms（L4212–4214）。

### 2.5 建议方案（按收益/风险排序，尽量小改）

> 目标不是“让 300 页也能秒开”，而是消除**与输入/滚动无关的全树重算**；不要先上重型虚拟化（实测 300 页 stub 滚动 0.69 ms/帧）。

1. **P1：隔离聊天输入状态（首要，直接打掉 8.6–9.5 ms/键的大头）**
   - 新建 `ChatComposer` 子组件（可放新文件或同文件内独立组件），把 `chatInput` state、`chatComposingRef`、textarea 的 value/onChange/IME/Enter 逻辑整体移入；props 只需 `onSend(text)`、`pending`、`mode`、`placeholder`、`quoteChip`/清除回调等稳定值；`Workbench` 不再持有 `chatInput`（发送时由 composer 传入 question）。父组件在输入时不重渲染。若还想保留父层 `chatInput`（例如其它逻辑依赖），则至少 `React.memo` 一个独立 `ChatComposer` 并让它自持 draft。
   - 预期：每次按键由“整棵 Workbench（含全部页槽、全部历史 Markdown）”降为“一个含 textarea 的小组件”；以实测为基准，长回答场景应从 ~8.6–9.5 ms/键降到 **亚毫秒级**（接近无长回答的 src20 基线 0.4 ms 或更低），100/300 页的 0.7–1.3 ms 页槽成本同时消失。需 A/B 实测确认（见验收）。
2. **P1：Memo 化聊天消息列表 / Markdown 解析结果**
   - 把消息列表抽成 `ChatMessageList`（`React.memo`，props：`messages` 数组引用、稳定回调）；单条 `ChatMessage` 也 `React.memo`；把 `remarkPlugins` 提到模块常量（`const REMARK_PLUGINS = [remarkGfm]`）。
   - 对每条回答的 Markdown 渲染结果按 `(messageId, content, citations key)` `useMemo`（或缓存 `ReactNode`）——流式追加时只有最后一条会重新 parse；最好只重渲最后一条。摘要的 `ReactMarkdown`（L5883）同样缓存/懒渲染。
   - 预期：长回答显示时，输入路径不再付 Markdown 解析费；`chat.poll` 每 400 ms 到达时只重解析变化的最后一条，而不是全部历史。单次长回答首次解析 <50 ms（实测合成 7.8k 字/64 段未触发 long task），但 100 页页槽重建 ~0.9 ms 仍会随每次 poll 发生；配合第 1、3 条消除。
3. **P2：页槽列表 memo 化 / 拆分组件**
   - 把 `Array.from({length: pageCount})` 的页面列表抽成 `ReaderPages` 组件并 `React.memo`；或至少在 Workbench 内用 `useMemo` 缓存页元素数组（依赖：pageSizes/opened/readerScale/inline* /inlineHeights/highlights/pageLinksByPage/selection 等页面相关状态），并把不直接影响页面 DOM 的状态（顶栏菜单/搜索输入/缩略图 drawer 开关等）移到外层子组件，避免它们触发页树重建。把稳定回调继续用 `useCallback` 保持（现状大多是 useCallback，但 `h(BilingualMirrorPage,{...})` 中 `highlights`、`inlineHeights` 等变化时整页数组仍应重建——只对“与页无关”的状态隔离）。
   - 预期：窗口输入、顶栏弹层、AI 输入/消息变化不再重建 N 个页槽；实测 N 从 20→300 的页槽成本 0.4→1.32 ms/键应回落到常数。对照模式下 mirror 元素也不再随无关状态重建。风险：大量 props 需保持引用稳定，误加 memo 可能不生效；用 A/B 验证 render 时间与“缩放/选字/高亮/链接/跨页跳转”回归。
4. **P2：滚动 O(N) 收敛（实测收益有限，先做不改变语义的低风险版）**
   - `updateVisiblePages`：一次扫描同时算出 `boxes`、当前页与可见/邻页集合（合并 `pageAtViewportY`+两次 `visiblePageNumbers` 的 3 次遍历）；用已缓存的每页高度/间距（`pageSizesByPage` + 行高 `inlineHeights` + 已知 gap）维护前缀偏移，按二分/当前页局部测量定位锚点与当前页，仅在需要处用 `getBoundingClientRect` 校正；或至少限制 `captureReadingAnchor` 复用同一次 boxes 结果，不再二次遍历 wrapper Map。
   - 保留回退：跳页/搜索/引用/异形页/行内增高导致缓存失效时全量重算（可在 `pageSizes/readerScale/inlineHeights/pageWrap` 变化时标脏）。用现有 `reader-layout.test.ts` 与新增纯函数测试覆盖边界；现有 4 个单测文件均需保持通过。
   - 预期：把每帧 script 成本里随 N 增长的 ~0.4 ms（300 页）压到近常数（<0.3 ms）；在本机 headless 中**不会改变 rAF 指标**（现状已无掉帧），价值在于给真实重页、低端机留余量；不建议为此先上可见性虚拟化/隐藏 DOM（缩放、高亮、链接几何与可访问性回归大）。
5. **测试方式**
   - 把本次测量脚本转成回归工具：`book=N` 混合尺寸夹具 + stub 渲染器，`N=20/100/300`；滚动场景断言不劣化（而非绝对阈值）：`rAF p95 ≤ 20 ms`、无 longtask、Script/帧与 N 的关系斜率上限；输入场景做 **A/B**：改为 ChatComposer 后 `long20` 20 键总耗时应显著低于 172 ms（目标至少 −80%，并报告无长回答与长回答两个数）；保持 `ta.value`/焦点/发送/IME/Shift+Enter 的现有浏览器测试通过。
   - 真实 pdf.js 场景（另立测量，不在本次范围）：用真实大页/多页（或放大 zoom 的大 canvas）连续滚动 + 边滚动边流式回答，记录 rAF、long task、scroll→paint 时间与内存；才可讨论“卡顿占比”。

---

## 3. R06 焦点 / 浮层 / 高亮

### 3.1 笔记/高亮/摘要浮层：焦点与键盘（实测 `out/r06-focus.json`、日志 `r06a.log`）

测量方法：`measure.html?fast=1&hl=1&summary=1`（真实 Workbench；`hl=1` 提供 1 条英文高亮、`summary=1` 提供 1 条摘要，使浮层含摘要编辑/标签/高亮控件）。打开后滚 320 px；在 1366×768、1024×768、840×900 三档测量；键盘路径：聚焦“笔记与摘要”按钮 → Enter 开菜单 → Tab 到首项 → Enter 展开；另用 JSON 保存完整 Tab 轨迹。

**实测结果（三档宽度结论一致，除菜单裁切）**

- 触发按钮（`button[title="笔记与摘要、只读笔记预览"]`）初始聚焦：正确，按钮可见、在顶栏内。
- Enter 开菜单：`role=menu` 出现，两项菜单项 `展开笔记与摘要` / `预览笔记（只读 Markdown）`；焦点仍在触发按钮；Tab → 到达首项“展开笔记与摘要”（菜单内）。
- Enter 激活菜单项后：浮层 `role=dialog aria-label="笔记与摘要"` 出现在顶栏下（`belowBar=true`，完全在视口内；详见下表）；**焦点落到 `document.body`**（菜单项被卸载，无 `autofocus`/手动聚焦/aboutToOpen focus）。
- 打开后不移动焦点直接 Tab（从 body 开始）的 34 步轨迹（1366/1024/840 结构相同）：
  `1 抓手 → 2 搜索输入框 → 3 搜索按钮 → 4 ×(浮层关闭) → 5 编辑(摘要) → 6 重新生成 → 7 标签 input → 8 状态下拉 → 9 保存标签和状态 → 10 收起高亮 → 11 高亮跳转按钮 → 12 删除 → 13 第 1 / 2 页 → 14 下一页 ▶ → 15 BODY → 16 ← 论文库(顶栏) → 17 第1/2页 → 18 − → 19 + → 20 适配 → 21 缩放滑块 → 22 专注阅读 → 23 中英对照 → 24 问 AI → 25 笔记与摘要 → 26 抓手 → 27 搜索 → 28 搜索按钮 → 29 ×(浮层) …`
  - 即：**先经过 3 个浮层外控件才进入浮层；走完浮层 9 个控件后没有回到浮层开头，而是继续进入背景的“第 1/2 页”“下一页”、到 BODY 再进顶栏**。没有焦点陷阱。
- 强制把焦点放到浮层首控件（×）再 Shift+Tab → 落到背景“搜索”按钮；放到浮层最后控件（删除）再 Tab → 落到背景“第 1 / 2 页 ▾”按钮。两向均**逃逸**。
- 鼠标点击 × 关闭（此前焦点在浮层区域内）：关闭后 `activeElement = body`；重新打开并用 Esc 关闭（焦点先在浮层“编辑”按钮）：关闭后 `activeElement = body`。**均未归还到吸顶栏触发按钮**；触发按钮 `aria-expanded` 恢复 `false`，菜单关闭正常。
- 浮层 bounds（打开后 250 ms）：

| 视口 | sticky 顶栏 rect（top..bottom/h） | 浮层 rect（top..bottom/左..右，宽×高） | 在视口内 | 顶栏下 |
|---|---|---|---|---|
| 1366×768 | 24..66（h42） | 70..454.8 / 49..1317（1268×384.8） | 是 | 是（+4） |
| 1024×768 | 24..66（h42） | 70..497.9 / 49..975（926×427.9） | 是 | 是（+4） |
| 840×900 | 24..99（h75） | 103..552.5 / 49..791（742×449.5） | 是 | 是（+4） |

（注意：此测量为原文模式；顶栏高 42/75。对照模式下顶栏实测高 82–118，浮层 top 会跟随 `readerTopbarHeight` 自动下移——R01/R02 已实测通过；本次没有在对照模式重跑浮层，但 topbar 测高逻辑同为 `readerTopbarHeight+4`。）

- 补充实测：浮层 `focusableCount=9` 全部可见；无 `aria-modal`；背景无 `inert`（Tab 轨迹证明背景元素可聚焦且可操作）。
- 840×900 菜单裁切：触发按钮 rect `l=49, r=148.3, t=65, b=90`；`role=menu` rect `t=94, b=172, l=−40.3, r=148.3, w=188.7`（**左侧 40.3 px 在视口外**）；Tab 到的首项 rect `l=−33.3, r=141.3`，`insideViewport=false`。1366：菜单 867.3..1056、1024：639.3..828，均完全在视口内。
- 代码定位：菜单容器 `position:relative` + 下拉 `position:absolute; right:0; top:calc(100%+4px); minWidth:188`（`index.tsx:5135–5180`，尤其 5135–5137/5166–5170），无边界修正；菜单 Esc/外部点击 effect L697–714（无 ArrowUp/Down/Home/End、无关后焦点归还）；浮层 JSX L5501–5560（`role:'dialog'` L5517，无 `aria-modal`/`tabIndex`/`autoFocus`）；`toolsOpen` 状态 L650；全局 Esc 处理（含 `toolsOpen` 关闭分支）在 L4520 附近（`if (readerMenuOpen)` L4520–4521 / `toolsOpen` 之后分支）；关闭只有 `setToolsOpen(false)`（L5186–5188 / L5562–5567），没有保存/恢复焦点。

**改动点（建议）**

1. 记住触发元素（`notesTriggerRef` 或 `document.activeElement` 在展开前），在 `toolsOpen` 变为 true 时把焦点移到浮层内安全首控件（建议 × 或浮层标题的 `tabIndex=-1` 容器，再 Tab 进入第一个控件）；用 `useEffect` 打开时 `requestAnimationFrame(()=>dialogRef.current?.focus())`；关闭（×、Esc、菜单切换关闭、外部）时统一恢复焦点到触发按钮（若按钮此时因响应式换行被遮挡/不可见，回退到可见的顶栏“笔记与摘要”按钮）。
2. 焦点陷阱与语义：给浮层加 `aria-modal="true"`（可选 `aria-labelledby` 指向标题）；在浮层 `onKeyDown` 处理 Tab/Shift+Tab 首尾循环；或对背景区域（pageRoot 其余子元素）设 `inert`/`aria-hidden`（注意别把浮层自身也 inert——浮层是 pageRoot 子节点，需 portal 或只对兄弟容器设 inert）。Esc 处理保留在最上层，并在关闭后归还焦点。
3. 下拉菜单：`role=menu` 配套 ArrowUp/Down/Home/End/Esc 焦点移动与 Esc 回到触发按钮；定位不要用 `right:0` 相对按钮，而是用 `getBoundingClientRect()` 计算 `left = clamp(trigger.right − menuWidth, 8, innerWidth − menuWidth − 8)`（或 portal + `placeSelectionToolbar` 同类的边界函数）；840×900 回归：菜单完整在 viewport 内且菜单项可聚焦可见。等待稳定后可加 `aria-controls`/`aria-expanded` 已有 `aria-expanded`。

### 3.2 中文高亮匹配/失配（实测 `out/r06-zh-highlight.json`）

方法：归档 `entry-measure-bilingual.tsx` 挂真实 `BilingualMirrorPage`（真实 PDF 提取 + 真实 `paintZhHighlights`/`locateZhHighlightRange`，mock `translate.attempt` 返回 `〔测试占位译文〕+原文`）；页面 1 有 10 个 `data-rd-zh` 块（含标题 H1 与 9 个正文块）；通过新增的仅测试 API `__RD_TEST__.setHighlights(entries)` 逐场景替换真实传入的 `highlights` props（走产品同一渲染/paint effect：`mirror-page.tsx:690–696`）。每条为 `{page:1, quote:'orig-quote', id, zhQuote, zhBlockId, zhStart?, zhEnd?}`。

| 场景 | 传入要点 | `article[data-rd-zh-highlights]` | `CSS.highlights['rd-zh-highlights']` | Range 实际覆盖 | 界面/aria 提示 |
|---|---|---|---|---|---|
| 有效 offsets | 块 `p1-b468`（190 字）`zhQuote=text.slice(4,22)`、zhStart=4, zhEnd=22 | `"1"` | 1 条 | 该块 offset 4..22，文本 `位译文〕We draw the pa` | 无 |
| 无 offsets / 唯一引文（旧版兼容） | zhQuote=整块文本 190 字、无 zhStart/End | `"1"` | 1 条 | 整块 0..190（`indexOf`=0） | 无 |
| **无 offsets / 重复文本** | 标题块 `p1-b0` 内 `"Re"` 在 10 与 23 两次出现；zhQuote=`"Re"`，无 offsets | `"1"` | 1 条 | **第一处 10..12**（第二处 23..25 未高亮、无歧义提示） | 无 |
| offsets 错位（模拟重译后文本改变） | zhQuote 正确子串，但 zhStart=5, zhEnd=23（整体 +1） | `"0"` | 不存在（`nativeSize:null`） | 无 | **无**：inlineStatus=null、ariaLiveTexts=[]、无 toast |
| 旧译文引文 + 旧 offsets（重译改写后引文不存在） | zhQuote=`旧译文：上一轮翻译里的一句话`，zhStart=2, zhEnd=16 | `"0"` | 无 | 无 | **无** |
| zhBlockId 不存在 | `zhBlockId='block-does-not-exist'`，quote/offset 正常 | `"0"` | 无 | 无 | **无** |
| 缺 zhBlockId | 只有 zhQuote，无 zhBlockId | `"0"` | 无 | 无 | **无** |
| 清空 highlights | `[]` | `"0"` | key 被删除 | 无 | 无 |

（本环境 `nativeAvailable=true`，Chromium 161 支持 `CSS.highlights`/`Highlight`；`matched` 计数即使无原生 API 也会写 dataset。）

**代码行为（954930e）**

- `locateZhHighlightRange`（`bilingual/zh-text.ts:73–104`）：有 `zhStart`/`zhEnd` 任一值时必须两者均为整数且 `text.slice(start,end) === zhQuote`，否则**直接 undefined**（L82–95，注释明确“不要画错句”）；无 offsets 时用 `text.indexOf(quote)`（L96–102）→ 只匹配第一处，重复文本必然取第一个。
- `paintZhHighlights`（同文件 L213–246）：遍历传入 highlights，只处理 `page` 匹配且 `zhQuote`、`zhBlockId` 均存在的条目；找不到 block（L228–231）或 range undefined（L232–233）→ `continue`（静默）；`matched` 仅写入 `article.dataset.rdZhHighlights`（L241；清理时置 `'0'` L242–245）。**全 `src/client` grep 无任何代码读取 `rdZhHighlights`/`data-rd-zh-highlights`**（仅 index.tsx L6204 的 `data-rd-zh-pane` 是不同属性）→ 没有任何 UI 消费失配计数。
- 对照：源 PDF 英文高亮在 `renderPageNow` 里有 `paintPageHighlights` 返回的 `report.ambiguous + report.missing`，当前页时 `setHighlightStatus('${unresolved} 条高亮未定位（引文重复或页面已变化）')`（`index.tsx:2674–2682`）；中文高亮没有对等通路（`mirror-page.tsx` 的 `reportZhHighlights`/`onStatus` 只上报翻译状态 `BilingualPageStatus`，`paintZhHighlights` 的 matched 不入状态）。
- 重译：`mirror-page` 的 zh 高亮 effect 依赖 `[paperId,page,highlights,translation,model,includeReferences]`（L690–696），会随翻译/模型更新重算 Range；若重译改写文本而老 highlight 带的是旧 offsets/旧 quote → 落入上表“stale/oldQuote”→ 静默不画。**真实的“重译”按钮流程未在本次跑**，用等价的高亮数据变化/隔离组件验证同一函数行为。

**改动点（建议）**

1. 让失配成为可观测结果：`paintZhHighlights`（或新纯函数 `resolveZhHighlights`）返回 `{matched, unmatched:[{id, reason:'block-missing'|'offsets-mismatch'|'quote-not-found'|'ambiguous-first-match'}]}`，并写 `article.dataset.rdZhHighlights = 'matched/total'` 或保留旧属性新增 `data-rd-zh-highlight-status`；通过 mirror 的 `onStatus`/专用回调上报给 Workbench（新状态 `zhHighlightStatusByPage` 或复用 `highlightStatus`），页面级或全局显示提示，例如“第 1 页 1 条中文高亮未定位（译文已变化）”。只提示一次/去重，避免每帧噪声；并在 `aria-live="polite"` 的吸顶状态条呈现（见下）。
2. 歧义处理：无 offsets 的旧数据若 `indexOf(quote) !== lastIndexOf(quote)`：至少标记该条为“文本重复，暂按第一处显示”并显示原因/在列表项加提示；更稳妥是只在唯一匹配时绘制，否则不画并提示（或高亮全部匹配作为明确语义）。新数据已经保存 offsets，旧数据可一次性迁移/提示。
3. 同时完善 `data-rd-zh-highlights` 的消费者：高亮列表在每条上显示状态（已定位/未定位原因），或顶部摘要“已定位 x/y 条中文高亮”；重译完成或页面文本更新后自动重算并更新提示。
4. 测试：给 `zh-text.ts` 增加纯函数单测（现在 tests 中并无 `zh-text` 直接测试）：有效/偏移错/唯一无偏移/重复无偏移/缺 block/空引文；浏览器回放：镜像页保存合法高亮→改 mock 译文（重译）→断言提示出现且不会高亮错句；重载/缩放仍恢复；重复句场景给出可见说明。本次隔离 harness（`setHighlights`）可直接扩展成正式测试固定装置。

### 3.3 跨块选择提示与选区工具条/弹层（实测 `out/r06-selection.json`）

**跨块选择**

- 在 1366×768、对照模式（顶栏高 82），程序化选中文选区从块 `p1-b0` 末尾 3 字到 `p1-b51` 开头 3 字（`selected:"ureAda Lovelace and Alan Turing〔测试"`，显示确实跨块）→ `[data-rd-selection-menu]` 为 null（没有高亮/翻译入口），`[data-rd-highlight-status]` 文本变为 `"暂不支持跨段或跨区域选择：请在同一段有效译文内选择文字后再高亮、翻译或提问。"`（来自 `index.tsx:4576–4590`）。
- 深度滚动（`scrollTop=436`）时该提示槽 rect `top=−279, bottom=−261`（**完全在视口外**），`role=null`、`aria-live=null` → 用户滚动阅读时跨块选文**看不到任何反馈**。
- 滚回 `scrollTop=0` 重做同样跨块选择：槽 rect top=157..175，**可见**，文字正确（此时顶栏在 y=41..123，尚未吸顶）；说明提示本身存在，但附着在会被滚走的正文上方状态槽上，只在文档顶部附近可见。
- 对照：英文 PDF 侧跨段选择可能被 `selectionInfo` 当成整段文本；未测；方案上建议两侧统一“跨块不支持”的可视提示。

**中文/普通选区菜单几何**

- 单块内选 `p1-b0` 标题块 5..17 字符（`译文〕A Reprodu`）：菜单出现，按钮 `["高亮","问 AI","×"]`（该标题块未给“翻译”项）；菜单 rect `t=76,b=113,l=844.9,r=992.8`；此时 `scrollTop=216`，sticky 顶栏 rect `t=24,b=106,h=82` → **菜单 top 76 < 顶栏底 106：与 sticky 顶栏重叠 30 px**（选区 rect 当时为 `t=34..68`，本身已滚到顶栏后面）。菜单在视口内、水平未越界。
- 继续向下滚 220 px（`scrollTop=436`）：选区 rect 变为 `t=−186..−152`（已滚出视口上方），**菜单 rect 完全不变（仍 t=76,b=113,l=844.9）**，仍悬在顶栏处；即菜单是 `position:fixed` 但既不跟随选区滚动、也不在选区离开视口时关闭。用户会看到与选区脱节的浮动工具条（且继续盖顶栏 30 px）。
- 原因：`selectionBounds()`（L3811–3814）左/上/右/下硬编码（left 8、top 72、right `innerWidth − (chatOpen ? chatDockWidth : 0) − 8`、bottom `innerHeight − 8`）；`placeSelectionToolbar(rect, bounds)` 在创建时算一次（L4053）；`useLayoutEffect`（L4086–4106）只在 `selectionMenu` 存在、`source === 'pdf'`、且依赖 `[readerScale, inlineMode, focusReading, selectionBounds, selectionMenu]` 变化时重算，**没有 scroll/resize 监听**，中文 `source:'translation'` 的菜单直接被 `source !== 'pdf'` 提前返回。翻译弹层：`autoTranslate` 调 `placeForSelection(rect)` → `placeTranslationPopover(rect, selectionBounds(), 300)`（L3816–3830）一次定位；是否在滚动后关闭/重锚未在浏览器中实测，从代码看同样无滚动重排（未验证项）。
- 其他 bounds 偏差（代码推断，结合实测宽度）：`right` 扣的是 `readerLayout.chatDockWidth`（面板 840/824 时规划 320，实际 dock 340；实测 dock 左缘 500/684；`bounds.right = 512/816` 会多出 12 px 到 dock 区域）；未扣缩略图栏（实测缩略图在 840 的 l620..824、1024 S2 等覆盖右侧区域；开启缩略图时选区菜单/翻译弹层可落在栏下）；`top:72` 低于对照模式实测顶栏底 82/106/118（见 R03：对照或窄屏下的顶栏高度）。`left:8` 在面板左移（DSH 左栏以上）时也不对（应至少用 `focusRect.left`）。
- 高亮跳转按钮：实测存在且为真实 `<button data-rd-highlight-jump="hl-fixture-1" title="跳到该页" aria-label="跳到第 1 页的高亮：…">`（`index.tsx:6037–6098`，closure-matrix“带点击事件的文本”已过时）。其 onClick：`scrollToPage(page,true)` + `setHighlightStatus('已定位到第 n 页的高亮：…')`；若有 `zhBlockId`，60 ms 后全局找 `[data-rd-block]` 首匹配、设 `tabIndex=-1` 并 `focus()` + `scrollIntoView({behavior:'smooth',block:'center'})`、显示 1800 ms outline，找不到（重试 24×100 ms 后）写 `已到第 n 页，但未找到对应译文块（可能已重译或布局改变）`。**风险（代码推断，未实测）**：a) 全局 `[data-rd-block]` 首匹配会命中未翻译回退的英文块（`renderOriginalText` 也用 `data-rd-block`，L829、L973–977）或跨页同 id 块；应限定 `[data-rd-zh="1"]` 且 page 匹配；b) 焦点被移到正文块后不归还；c) 找不到的提示仍写入会滚出视口的 `highlightStatus`（深度滚动不可见）。

**改动点（建议）**

1. 用真实几何替代 `selectionBounds()`：读取 `readerPaneRef`/`readerTopbarRef`/`pageRootRef` 的矩形（视口坐标，支持 `focusRect.left/top` 非零），再排除当前可见的 AI dock 与缩略图栏（`[data-rd-chat]`、`[data-rd-thumbs]` 的 rect）；top 用 sticky 顶栏底 + 4（用已实测的 `readerTopbarHeight` 或直接 rect），left/right 用阅读槽/视口交集；bottom 用视口底 − 8，并考虑底栏/输入框（若有覆盖）。
2. 菜单跟随与关闭：`selectionMenu` 打开时在 scroll（pageRoot 与 focus scroller）/resize 上用 rAF 重新计算位置（或 transform/absolute 放进滚动容器随选区自然滚动），选区离开可视/折叠时关闭；翻译弹层同样跟随或在滚动时关闭并保留结果入口。若沿用 `fixed`，至少监听滚动并在选区离开可视区时隐藏。
3. 菜单/弹层品牌校验：选中中文块内的标题时没有“翻译”按钮（实测该块按钮为 高亮/问AI/×）；是否应提供不改变字号的可译性检查（低优先级体验）。
4. 跨块提示与高亮失配提示统一放进“吸顶可见、`role=status aria-live=polite` 的状态条/toast”（可与现有 `highlightStatus` 槽同位但改为在 sticky 顶栏内或浮层内显示，并自动消失），不要在深度滚动时只写正文上方槽；建议文案直接说明下一步（“请在同一段内选择”/“译文已变化，1 条高亮未恢复，可重新选择并保存”）并在英文侧同样适用。
5. 高亮跳转：限定 `[data-rd-zh="1"][data-rd-block=…]` 在当前页 mirror 内查找；跳转完成后焦点交还触发按钮（或保持列表可继续操作）；“未找到/重译变化”提示进吸顶 toast。若实现重译后自动恢复，优先复用 `locateZhHighlightRange` 的强校验（不画错句），把失败显示出来。

### 3.4 R06 验收/回放清单（建议）

- 浮层键盘（真实 Workbench，`summary+hl`）：键盘 Enter 打开 → 焦点立即在浮层内可见控件；Tab/Shift+Tab 全程不离开浮层；Esc 关闭且焦点回到触发按钮；× 关闭同样归还；背景控件不可通过 Tab 到达（或 `inert` 验证）；`aria-modal`/dialog 名称存在；三档宽度（840/1024/1366）bounds 在视口内且不压顶栏。**现状这些 Tab/Esc 断言均会失败**（焦点落 body、逃逸、不归还）。
- 下拉菜单：840×900 键盘打开菜单 → 菜单整体 rect 在视口内、可 Tab 到两项、Esc 回按钮、方向键可移动（若实现）；现状裁切 40 px 会失败。
- 选区：中文/英文选择后滚动 → 菜单跟随或隐藏（不悬空）；与 sticky 顶栏、AI dock、缩略图栏、视口四边无重叠；关闭/替换选区清理菜单；翻译弹层长内容内部可滚（`maxHeight`）且不越界；用本次 `r06-selection` 的选区脚本可复现。
- 中文高亮：`setHighlights`/真实保存路径覆盖 valid/unique-legacy/duplicate/stale/oldQuote/missingBlock；断言 `rd-zh-highlights`、Range 文本与（新增）失配提示/aria-live；测试 `zh-text` 纯函数单测；再做真实“重译”按钮 + 缩放 + 重载流程（本次未跑）。
- 跨块选择：深度滚动时断言在 sticky 区域出现 `role=status` 可见提示，并与顶部状态条语义一致。

---

## 4. 建议优先级（给主代理排期用）

1. **P1-a（最小且高收益）**：聊天输入状态隔离 + 消息列表/ReactMarkdown memo 化；对应实测每键 8.6–9.5 ms 的主因。改动集中在 `index.tsx` 输入区/消息渲染（可拆子组件）+ 常量 `remarkPlugins`；风险可控。验收用 R04 输入 A/B（长回答场景）。
2. **P1-b**：R03 布局修复——统一 pane 口径与 dock 宽 340；顶栏 zIndex/抽屉避让；同时开两抽屉的去重/替换规则；缩略图 fixed right 与预留带对齐（或改 flex 侧栏）；overlay 时对照切单栏。验收用 §1.5 矩阵（先修 840/1024/1093/1126 侧栏、1366/1280 S4）。
3. **P1-c**：R06 浮层焦点（初始焦点/陷阱/Esc×归还/aria-modal）、菜单边界 clamp（840）、选区 bounds 用实测并跟随滚动；失配提示（zh 高亮 + 跨块）统一到吸顶 live 区域。验收用 §3.4。
4. **P2**：滚动 O(N) 收敛（合并扫描/缓存前缀偏移/避免二次 capture 扫描）与页槽 memo 化；实测当前 stub 滚动帧健康，收益主要在为真实重页/低端机留余量，务必 A/B 而非直接宣称改善。补真实 pdf.js 多页/大页连续滚动 + 流式回答测量后再评估是否需要虚拟化。

## 5. 未验证项与限制

- 本次所有浏览器数字来自 headless Chromium 161（无 GPU）、单机单次测量；**不是真实桌面 SLA**，尤其 R04 typing 的毫秒数与 rAF 间隔会随机器/负载/字体/回答长度变化。
- R04 用 stub `renderPage` 与虚拟 `book=N` 混合尺寸；不含真实 pdf.js 栅格、文本层 DOM 生成、canvas 内存/GC、真实图片/公式页；真实多页 PDF 的滚动“空白帧/清晰时间”**未测**。长回答为合成的 64 段/7844 字符 Markdown；流式增量回答（当前 mock 一次返回 done）未测。
- R04 只对输入/滚动主路径做了独立测量；`reportInlineStatus`、`reportInlineHeight`、`reportPagePaint` 等翻译/渲染流期间的重渲染频率与耗时未单独测量（代码推断它们也触发顶层重渲染）。
- R03 使用 612×792 的 2 页固定长宽比夹具；不同页面宽高比只影响纵向，不影响 pane/列宽结论。真实 DSH 宿主的面板边界（是否贴视口右缘、顶部偏移、外部侧栏动画）未测；`position:fixed; right:0/16`、`45vw` 与 `focusRect.left` 仅在“面板右缘=视口右缘”的模拟下验证。125% 采用“物理 1366×768→CSS 1093×614 + DPR1.25”等换算与“同 CSS DPR 1.25”两种口径；未测真实浏览器 Ctrl+加减缩放（其还会影响文字缩放/媒体查询，Chromium 中与 CSS 视口换算等价但未实测）。
- R06 浮层 bounds 的三档测量是在原文模式（顶栏 42/75）；对照模式下的浮层位置由 `readerTopbarHeight` 逻辑推断随顶栏下移，未重跑；未测浮层内长摘要/长高亮列表的滚动到底、以及“摘要编辑保存”流程。菜单裁切只测了 840×900（中间宽度未细扫）。
- R06 中文高亮失配是隔离的 `BilingualMirrorPage` + 测试 API `setHighlights` 场景；等价模拟了重译后 offsets/quote 不匹配与重复文本，但**没有通过真实“重译本页”按钮**触发一次重译再检查恢复；`paintZhHighlights` 在真实工作台中的提示通路（需新增）尚未实现。
- 选区菜单只实测了中文选区；英文 PDF 选区工具条/翻译弹层跟随滚动、长译文高度、边缘翻转未做浏览器实测（仅按 `popover-placement.ts` 与 `index.tsx:3816–3830/4086–4106` 代码推断）；高亮跳转按钮的真实点击跳转/聚焦行为也未实测（代码推断其风险）。
- R04/R03/R06 之间无相互数值依赖；本报告未改动主工作区，实施时请以主工作区当时 HEAD 的对应行号复核（行号可能因并发改动漂移）。
