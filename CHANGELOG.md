# Changelog

本文件记录本项目所有值得注意的变更，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Changed（2026-12-21 晚 · 图文阅读、首段提速与原版对照局部旁注，docs/25 A–D，`6b0fc36` / `d078f29` / `fa92184`）

- **图文阅读（默认版式）**：新增纯函数 `client/translation-reflow.ts` 把「解析页 + 阅读单元 + PDF.js 绘图边界」排成有阅读顺序的内容清单：可换行的中文标题/小标题/正文/图注，图与表以页分数区域从**已绘制的原页 canvas** 直接裁切（含子图、曲线、图例、表格线）；第 1 页作者/机构/链接区、残留公式簇（含旧缓存当正文译出的 p4-b18）也以原图保留。图注默认紧跟图下、表题在表上；页眉规则线裁出区域；旧 v2 缓存图注续行回并、跨栏连字符段落/开放句尾同栏段合并、编号小节/列表不合并；被公式区隔开的段落不合并。`client/translation-reflow-view.tsx` 提供无内层滚动的自然增高中文栏、点击原图放大层（Esc/点背景关闭）、单段待译占位与「补译本段」、沿用旧译标记；`client/translation-roles.ts` 让标题/小标题/图注/列表角色无需测量文字层即可判定。
- **视图与版式分离**：工具栏改为「原文｜左右对照｜中文单页」+「版式：图文阅读｜原版对照」+「字号」+「更多 ▾」；顶部入口改名「翻译为中文/退出翻译」。视图、版式、字号持久化到 localStorage。图文阅读跳过严格原位校验：左右对照行高取左侧原页与右侧中文自然高较大值，中文单页随内容增高；工具栏只保留一个紧凑状态（`正在翻译 · 还剩 N 段` / `N 段待重试` / `已完成` / `原页 · 参考文献` / `部分原位 · N 条旁注`），包含参考文献、整页重译、完整译文与排版详情收进「更多」；图文阅读不显示重复的每页失败页脚。中文段落/图注双击按源块坐标滚动左页并可「返回阅读位置」。
- **首段提速（C）**：`translate.page` 新增 `priorityIds`（≤200 个≤160 字符，主机核对归属、忽略未知/已译 id）与 `maxSourceChars`（40–20000 软上限，整单元取批，首单元超预算也单跑）。完全未命中时 `cacheOnly` 返回 `planSegmentedChecklist` 只读 v3 分段清单（0 模型、0 写入），客户端立刻渲染待译占位；`client/translation-priority.ts` 把当前视口内正文/摘要段排第一，短标题/小标题进同一 680 字符首批预算，其后同屏余段、页面余段、其余待译；无可见正文回退第一个 ≥30 字符正文段。「补译本段」只发 `[unitId]`、`blockBudget:1`、只跑一批。RPC 对非法 `priorityIds`/`maxSourceChars` 报 `ERR_VALIDATION`。
- **原版对照局部冲突（D 部分）**：`analyzeTranslationPage({ partialInPlace:true })` 新增 `mode:'partial'`：通过严格原位检查的块继续原位显示，冲突块保留原像素并在源块位置画编号标记，翻译作为旁注卡片**默认展开**（可选中/高亮，编号可回定位标记）；宽窗放页边（224px），窄窗放页下并撑高行高；`TranslationAsideNotes` 实现该列表。全部失败或旧缓存合并段横跨"原位成功 + 失败"源块时回退整页连续，防重复/丢段。
- **验证与边界**：`npm run check` 通过 **73 文件 / 760 项通过**（+2 manual 文件跳过/+3 跳过；基线 71/737，本轮 +23 条：新 `translation-reflow` 12、`translation-priority` 4、`translation-state` +2、`paper-translate` +5）；`npm run build` 通过：`lib/index.js 356.4 KB`、`lib/client.js 989.2 KB`、`lib/client.pdf.js 2828.1 KB`。真实 PDF.js/TextLayer/系统字体 + 真实原页 canvas + ReactDOM 18.3.1 无界面 Chrome 回放 Fast-RUA 旧 v2（659px/DPR2，零模型零缓存写入）：p1 图文条目为 标题→作者区→图1(1077×527 像素非空)+中文图注→摘要标题→单段完整摘要；p3/p5/p6/p9 保持原位，p4 图3+续行图注回并+公式原图，p8 两表原图；partial 判定 p1 31 位/1 旁注、p4 7 位/2 旁注、p8 5 位/1 旁注（p4 挂载：2 条旁注+2 个标记+9 处可选文本，旁注高 208px）。**未做**：真实 DSH 桌面重载/点击走查、真实模型冷启动计时（P95/缩短 ≥30% 未测）、缩放后重裁/高亮重开端到端、宽窗页边布局截图。详见 [验收记录](docs/verification/2026-12-21-translation-reflow-and-first-paragraph.md)。

### Fixed（2026-12-21 下午 · 旧 v2 缓存视图过滤 + 解析行优先定位，docs/24 后续 1+2）

- **旧缓存只读兼容视图**：`host/translate/paper.ts` 新增 `legacyCachedPageView(page,cached,includeReferences)`，读取完整 v2 缓存时按当前 `filterPageBlocks` 过滤并重算参考页，但不改写缓存文件/不调模型。返回的 `TranslatedPage.retainedBlockIds`（新增可选字段，仅视图）记录保留原文的图表/公式/元数据块；`missingBlockIds` 同步过滤；缓存早返回、非强制完整旧块返回及 v3 刷新期间的旧块 staleDisplay 都接该视图。`translation-state.ts` 在 `status` 追加“ · 保留原文 N 块”并输出 `retainedOriginalCount`。
- **参考文献识别补齐作者-年份续页**：`looksLikeReferencePage` 原先只认 `[n]` 条目，Fast-RUA 第 11–13 页因无 `References` 标题被误当正文。新增 author-year 续页规则（非空行中 `Surname, I.` 起始且含年份/arXiv/DOI/URL/et al. 的密度门槛），第 10–13 页全部按参考文献处理；仅当 References 标题出现在页面中段时保留标题前正文，不整页跳过。
- **过滤规则补齐旧缓存噪声**：字号低于结构 `bodySize×0.68` 的非标题/非图注块判 `figure-or-table-label`（图表标签、旋转轴标题）；贡献者/顾问/贡献声明名单行判 `non-prose`；扩充数学符号/希腊字母识别、识别公式编号标签（如 `log … (2)`）与无句末标点的短数学片段。Fast-RUA 旧缓存视图中 p5 保留原文 3 块、p6 3 块、p9 5 块（均含页眉），图表/公式/贡献者块不再算原位失败。
- **解析行优先定位**：`translation-layout.ts` 新增 `translationGeometryFromLineRects`，允许调用方按真实解析行提供已归组的字形 run 并集框（行内宽词间距、上下标、公式不再误判 `column-jump`/`glyph-alignment`），行间 1.95/0.42/共享宽度/居中阈值保持；`translation-fallback.ts: selectFallbackRuns` 改为输出每解析行 run 分组构造几何；`pdf/entry.ts` 新增 `lineGeometryFromOwnedRuns`，direct 文本已完整匹配但 stream 几何失败时只把同一份 `ownedRuns` 按解析行分组（不重匹配额外字形），仍走原 `finalizeGeometry`/`inspectTranslationArea` 的 ownedRuns、图形、旋转、出界严格校验，未放宽安全规则。
- **回放结果（Fast-RUA 旧 v2、零模型、无缓存写入）**：真实 Chrome + pdf.js/TextLayer + ReactDOM18.3.1，659×853 CSS/DPR2 整页连续由 **9 页降至 3 页**（剩余 p1 标题 graphics-overlap、p4 图注 graphics-overlap 及 `p4-b15` erasure-incomplete、p8 正文 `p8-b10` graphics-overlap）；原位由 3 页增至 **6 页**（p2/p3/p5/p6/p7/p9），p10–p13 为明确的参考文献原页。p5 7/7、p6 6/6、p9 7/7；p4 7/9（810/1296 为8/9）。7 宽度 × DPR1/2 ×13 页共 14 组 182 格 React DOM 可见性检查全部通过；未做混合原位（保留英文块点击查看），标题/图注/图形包裹正文仍是下一阶段专项。`npm run check` 全通过：**71 测试文件通过 + 2 manual 跳过，737 项通过 + 3 跳过**（+9：paper-translate +6、translation-structure +1、reader-layout +1、translation-state +1）。`npm run build`：`lib/index.js 350.2 KB`、`lib/client.js 914.9 KB`、`lib/client.pdf.js 2827.7 KB`。详见 [旧缓存视图与行定位验收](docs/verification/2026-12-21-translation-legacy-view-and-line-geometry.md)。

### Fixed（2026-12-21 · 中英对照右页空白与连续阅读质量：右页布局、自适应擦除、段落合并与重试状态，docs/24）

- **P0 右页白纸**：根因是右页 `data-rd-translated` 隐藏 canvas 仍是 `display:block; height:100%` 的流内节点，把 `ContinuousTranslation` 整体挤到第二屏，被固定高度且 `overflow:hidden` 的右页父框裁掉。从 `index.tsx` 的右页内联分支抽出 `TranslatedRightPage`（`translation-reading.tsx`），插件与浏览器回归共用；canvas 改为 `position:absolute; inset:0`，保留挂载/ref/复制位图/缩放预览/原位 ink 及原裁剪。新增 `tests/unit/translation-reading.test.ts` 守卫共享组件的画布绝对定位与可见性语义。真实无界面 Chrome + 实际 pdf.js/TextLayer + React/ReactDOM 18.3.1 回放 Fast-RUA 首页（659×853 CSS、DPR2）：旧内联 DOM `topDelta=853px、交集=0px、顶栏/按钮命中=false、首段可见=false`；实际共享组件 `topDelta=0、交集=853px、顶栏/按钮命中=true、首段与滚到底末段可见=true`，连续模式底图隐藏。
- **P1 自适应擦除**：`translation-layout.ts` 新增纯函数 `finalPaintedEraseRects`，在 `pdf/entry.ts` 用当前块真正拥有的 `ownedRuns`，对每条原始字形行框分别按与其加宽水平范围相交的非本块 run/图形的实际上下间隙限制余量（0.02 px 防贴边，最多保持旧 0.6+0.35），结果已含最终绘制余量。`TranslationGeometry.eraseRectsAreFinal` 明确区分原始字形框与最终绘制框；`inspectTranslationArea` 直接校验最终矩形并拒绝任何触及的非本块 run（即使碰巧完全落在条内），仍逐块拒绝旋转字、图形与出界；`structuredTranslationGeometry`/`regionTranslationGeometry` 也传自己的 ownedRuns；`TranslationInk` 经 `inkEraseRect` 只扩旧/未 finalized 矩形一次，最终框原样绘制。没有整页放松或缓存版本变化。新增 `reader-layout.test.ts` 3 条（0.483px 紧邻行间隙、近/远图形与不改输入、最终框不二次扩张）。**独立回放差异如实记录**：计划作者当时记录首页 3/32，本轮同参数修复前基线为 31/32（仅标题图形冲突），未重现 28 个擦除拒绝，不能计入“已修复”；跨宽度矩阵的实测收益是 p4 在 810/1296 px（DPR1/2）7/10→8/10，且无放置数回退，全部最终框通过严格校验。
- **P1 连续阅读质量**：`translation-state.ts` 新增 `groupReadingUnits`，对旧 v2 单行 body 块按同栏、字号、常规行距附近、无段首缩进/无句末标点等信号合并成阅读段落，P1 结构单元不重组、异常几何保持原顺序；合并节点用首源块作稳定 id 并携带 `sourceIds`，连续选区框/`HighlightedText`/`highlightedRanges` 兼容组内旧 `zhBlockId` 锚点。同时修正 `classifySourceRole` 不再因 figure-heavy 页面的 parser `headingLevel===2` 把摘要单行判标题（level 2 仅当字号≥结构 bodySize×1.15 才保留 heading）。Fast-RUA 首页 32 个 v2 源块现为 5 个阅读节点（标题、图注、摘要标题、`p1-b44` 合并 13 行、`p1-b58` 合并 16 行），全部 32 个源 id 保留。
- **P1 重试/状态一致**：`ContinuousTranslation` 仅正文区指针/触摸/滚轮或滚动键触发 `onRead`，按钮、顶部工具栏、链接/输入控件与 `Tab` 不锁定；`index.tsx` 新增 `retryTranslationLayout` 只重算不调模型，报告满足 `isTranslationLayoutComplete`（存在非页眉应译项、failed/missing=0、全部 expected id 均在 placed 集合）时从 `continuousPinnedPages` 删除当前页解除 pin，失败保留读位置与原因；`analyzeTranslationPage` 的 in-place 分支也要求 `allPlaced`。旧 v2 只有重复页眉、有效应译项为 0 的页面改为明确原页状态：Fast-RUA p10（`hasReferences:true`、`includeReferences:false`）显示“原页 · 参考文献 / 参考文献，已跳过翻译”，无参考标识显示“原页 · 无可译正文”，不再误报空的原位显示。回放真实组件事件确认按钮 pointerdown/Enter 不计入 read、正文指针计 1、Tab 不计数、PageDown 计数、点“重试原位排版”只增重试次数不增 read；成功解除 pin 的完整 index 流尚待桌面人工复核。
- **验证/边界**：`npm run check` 全通过：**71 个测试文件通过 + 2 个 manual 跳过，728 项通过 + 3 项跳过**（上一轮 70/718；新增/扩展 +10：`translation-state` 9→14、`reader-layout` 15→18、新 `translation-reading` 2）。`npm run build` 通过：`lib/index.js 347.4 KB`、`lib/client.js 914.5 KB`、`lib/client.pdf.js 2822.8 KB`。真实浏览器回放遍历 7 宽度（648/650/659/700/810/972/1296）×DPR1/2×13 页共 14 组 182 格：全部检查通过（连续页顶边偏差 0、交集等于页高、顶栏/按钮命中、首末文字可见且底图隐藏；原位页 ink 节点数=placed 且底图可见；p10 原页），逐页 659×853/DPR2 p1 为连续 31/32→5 节点、p3 原位 6/6、p10 原页 0 ink。本轮未调用真实模型/未重译，未做完整 DSH 桌面点击与逐像素差分（回放为真实 pdf.js + 真实 React DOM 的组件级回归，底图空白不验证真实 canvas 复制/图表保留）；也未重现计划作者的 28 个擦除冲突。详细证据、截图与差异见 [验收记录](docs/verification/2026-12-21-translation-right-page-regression.md)。

### Fixed（2026-12-20 · 中英对照混显：整页连续兜底、旧块结构重试、P1 分段译文与旧缓存兼容）

- **P0 第一批：整页可读兜底与可解释状态**：`translation-page.ts` 新增返回 `{boxes, report}` 的 `positionTranslationsWithReport`（保留 `positionTranslations` 数组接口）；报告按源块/单元 ID 记录角色、是否有译文、定位路径与失败原因（文字层未就绪/原文缺失/不唯一/片段不完整/旋转/行距过大/跨栏/字形对齐/图形冲突/擦除不完整/出界/框碰撞/容纳失败）。`translation-state.ts: analyzeTranslationPage` 成为左右对照、中文单页、焦点工具条与页脚共用的唯一整页决策：缓存未回=占位；文字层未就绪或分批未完=按序连续中文 + 缺位“待译”；任一应译单元无法安全落版=整页自动切连续中文并标“已切换为连续译文”及原因计数；仅全部应译单元安全落位才 `in-place`。缺失 ID 去重；旧译文与缺失 ID 并存标“沿用旧译文，待更新”。`translation-reading.tsx` 抽出连续正文组件：按标题/正文/列表/图注排版，旧大块保持整段不硬切，右页内层滚动/键盘可达且保页高与页码锚点，单页↔双页切换按论文:页记住当前段；提供“重试原位排版”（只重算不调模型）、“重试缺失段”、“定位原图/临时查看原页”、“打开完整译文”。读者在连续视图滚动/按键/选中中文后锁定该页连续模式，不突然跳回原位。`index.tsx` 仅在原位/原页模式显示译文底图，连续/加载态绝不露英文正文；普通阅读转对照时为缺 `collectGraphics` 的已渲染页补渲染一次；缩放沿用已核验断行；焦点阅读工具条 sticky 并显示与页脚同源的状态徽标。
- **P0 第二批：旧缓存原位恢复第 2、2.1、2.2、3 节**：新增 `shared/translation-structure.ts`（加权中位字号、双栏、栏左界多数值、常规行间隙、带点编号标题、排除小数/引用/缩进列表项、可靠段界、连字符续行不拆）。`pdf/entry.ts: locateTranslationDetailed` 区分失败原因并记录 direct/structured/region；仅在原文唯一匹配、片段完整且失败严格为 `line-spacing` 时按 `page.lines` 分段逐段跑原行距/对齐校验与真实字形擦除条，合并后再次整块安全校验才返回 `structured`（不放宽 1.95 阈值，标题到正文 2.04–2.15 间隙由真实结构边界解决）；旧块整段复用缓存中文。`translation-fallback.ts: selectFallbackRuns` 把解析行矩形降为候选区域，在区域内按顺序消费真实 TextLayer 字形 run 并严格归一化匹配送译片段，拒绝旋转字、不相关字形与无法消歧的重复片段。`TranslationInk` 与两处安全校验统一纳入 0.35px 绘制外扩。正文/列表试排设 `MIN_BODY_FONT_RATIO=0.8 × 源字号` 下限，达不到即 `fit-failed` 转连续，不叠加多轮降级。
- **P1：新译文按结构排版并兼容旧缓存**：Host `filterPageBlocks` 跳过页眉/页脚等并输出 `skipped[{id,reason}]`；新增新提示词版本 `paper-translate-v3` + `translation-units-v1`，只对新译文/强制重译按标题、自然段、列表、图注切稳定单元（`TranslatedUnit{id,parentId,start,end,role,zh?,sourceText?}`，`missingUnitIds`），沿用原批量 `[[bN]]` JSON 协议逐 ID 校验、按单元预算、局部失败只补缺失单元；v3 缓存写到 `translations/paper-translate-v3/`，旧 v2 整块 / v1 文件原路径原样保留并继续读取/续译。旧 v2 完整块强制刷新期间只要子段未齐就继续显示旧整块 + `missingBlockIds`，全部子段就绪后一次切到 v3；不把旧译文复制给多个子单元。同页不同参考文献变体按单元 ID 共享正文；`getTranslationSummary(..., {includeReferences})` 对含参考文献页按变体判完成、纯正文页共享；`translate.get` RPC、`host/index.ts`、客户端后台预热均透传该选项。前台/后台翻译循环按 `missingUnitIds` 判断进度，允许“首批只有标题单元、尚无完整父块”的中间态继续。客户端 `positionTranslationsWithReport` / `analyzeTranslationPage` 支持 `translated.units`：逐单元定位、加粗标题、段落缩进、独立框、独立可见性/待译统计；单元 ID 用于原位框、连续视图、选区与高亮，`parentId` 让旧中文锚点（zhBlockId 指向父块）仍匹配子单元精确引文。
- **验证**：`npm run check` 全通过：**70 个测试文件通过 + 2 个 manual 跳过，718 项通过 + 3 项跳过**（新增 `translation-structure.test.ts` 11、`translation-state.test.ts` 9；`paper-translate.test.ts` 15→18、`translation-background.test.ts` 5→7）。`npm run build` 通过：`lib/index.js 347.4 KB`、`lib/client.js 906.0 KB`、`lib/client.pdf.js 2821.3 KB`。真实无界面 Chrome + 真实 pdf.js/TextLayer/系统字体回放 Fast-RUA 第 3 页旧 v2 缓存：648/810/972/1296 px 四宽度均 6/6 应译块 `placed`、重复页眉 retained、0 失败、`in-place`（b32 结构分段 4、b34 分段 2），图 2 图表与页眉页码保留；810→1296 复用断行 6/6；异常态（缺 1 段、旧译文待更新、容纳失败）分别得到“连续译文 + 待译/沿用旧译文待更新/已切换为连续译文+原因”。用假 LLM 生成的 v3 结构页（12 单元，4 个独立加粗标题 + 5 段正文）四宽度 12/12 原位落版。详细证据与未完成边界见 [验收记录](docs/verification/2026-12-20-translation-mixed-display.md)。**未做**：真实模型复译/质量评测、DSH 桌面窗口人工点击复看、连续译文内嵌安全裁剪图表（当前一律给原页定位/左页原图）、真实 React 应用级端到端交互自动化。

### Added（2026-12-19 晚 · Obsidian 工作区、真实 Bases/课题模板、schema 3 稳定引用与验收）

- **论文库升级为 Obsidian Vault 工作区**：新增 `host/vault/workspace.ts`、`properties.ts`、`summary-workflow.ts`、`native-import.ts`、`excerpt.ts` 与 `client/library-workspace.ts` + `client/library/*`，`library.query/detail`、`paper.properties.update`、`projects.create` 等新 RPC 已接入实际三栏界面。提供组合筛选（状态×课题×标签×标志×搜索）、全库唯一数、排除自身维度的分面、每页 50 篇的绑定游标与过期游标重载、两行列表/键盘多选、真实笔记/摘要/最近高亮/同课题论文预览、带字段基线的属性编辑冲突保留、批量追加课题/标签/标读、按课题归属 `rd_projects` 的真实关联与抽屉/窄屏详情。身份取 frontmatter `id`、位置取实际扫描路径，Obsidian 改名后列表/详情/写回/高亮 RPC 仍用同一份文件。筛选选中与滚动留在按连接隔离的内存会话，不写新本地数据库。
- **可重建持久索引与读取边界**：`Research/.research-desk/workspace-index-v1.json` 只是派生缓存；信任前重新核对全部受管 Papers/Projects stat 指纹，缺失、损坏、版本不符或任一文件变化均全量重扫；只读会话不创建缓存目录，写缓存失败不影响读取，删除缓存结果相同。列表与详情只读业务文件，不解析 PDF、不调用翻译/AI，不自动改在读状态；持久化写入只发生在明确保存/安装/创建动作。
- **无损写入与摘要/PDF 安全**：属性按 YAML 原始范围只改指定字段并保留注释、引号、未知键与正文；标签前后端都不再有 5 个上限，`第 6 个标签` 连续保存不截断；不同字段外部修改可合并、同字段冲突返回当前值与草稿。摘要改为“有无非占位正文”与“最近来源”分离，`summary.draft` 只返回内存草稿，采用/保存带区块基线与源 PDF SHA-256 冲突检测，仅用户确认覆盖才写。PDF 复制/补齐/幂等重导改用流式 SHA-256：相同字节跳过，同 DOI 或同 ID 不同字节一律保留原稿并报冲突；新导入直接按当前 Vault 去重、分配 ID、发布并留下恢复记录，不先写 `LibraryStore`。既有问 AI 讲解/翻译/路由能力保持不变。
- **旧 `LibraryStore`/`PaperService` 退出运行路径**：网关不再构造旧库/旧服务；选区翻译和查词继续用无库状态工具，`library.list/get` 仅返回空/未找到的兼容形状，`library.update` 拒绝并指向 Vault 属性页，缺 PDF 不再从旧库暗中自愈。历史服务源码、迁移工具与旧测试保留供显式迁移/盘点，不删除用户旧数据。
- **稳定高亮引用（schema 3）**：`renderNote(seed)` 默认仍为 schema 2 以兼容旧调用/旧测试；`publishImportedPaper` 的新导入用 `{schema:3}`，新笔记带空 `## 高亮引用`。新格式与旧 `## 高亮` 共用已有译文/偏移/想法注解，但新写入器只在独立新区块追加/删除；旧写入器（旧 API/旧工作台）只改旧区，其新分配 ID 也避开新区已有 ID。真实文件测试覆盖双向互操作、CRLF/无末尾换行/围栏/自由链接/手写内容保留、幂等无备份、重复标题/未知粘连结构拒写、手术式删除、实际改名路径和跨区 ID 唯一。`HighlightEntry.storage` 只在 `parseAllHighlights` 合并读标注；新导入和新写入的细节见 ADR-0011。
- **真实 Obsidian 实测带来的关键修正——新 ID 必须 ≤16 字符**：在 Windows Obsidian 1.14.4 独立合成库中，`## 高亮引用` 的内联 `^id` 用 8 字符和 16 字符 ID 时，`![[实际笔记路径#^id]]` 只渲染目标引用块，别名链接点击能跳回来源块；17 字符探针不被识别为块、嵌入回退为整篇笔记。因此 `allocateHighlightId` 从原候选 `hl-`+24 hex（27 字符）改为 `hl-`+13 CSPRNG hex=**恰好 16 字符**（52 bit），仍对两个区块全部现存 ID 查重、删除后不复用；旧手写 ID 原样只读、不重编号。`formatHighlightBlockRef` 同样拒绝 >16、非法字符或页码；客户端“高亮”页签合并且仅对 `storage:'reference'` 显示“复制块引用”，旧条目仅保留“回原文/复制 PDF 页链接”及清晰说明，避免给旧格式或坏 ID 发出失效引用。
- **打包并可选安装已验证的 Obsidian Base 与课题动态清单**：新增 `host/vault/obsidian-assets.ts`，`VERIFIED_BASE_TEMPLATE` 与用户未改动的原型 `docs/examples/论文库.base` 字节一致，`VERIFIED_PROJECT_BASE_EMBED` 为已验动态清单。新增 RPC `obsidian.base.status/install`（客户端显式 payload `{}`），库信息弹层只读检查 `Research/论文库.base`：`missing` 可显式点安装，`installed` 字节一致，`modified` 保留用户版本，`blocked` 对目录/普通文件/链接/联接/不可读等明确拒绝；`wx` 独占新建，已有/竞态均不覆盖，不写 `.obsidian` 配置、不替用户启用插件。`projects.create` 新增可选 `template:'blank'|'papers'`，默认 `blank` 保持旧字节；客户端复选框未勾选时不变，用户勾选后新课题页自带“本课题论文”动态 Base。未选模板的新建页和既有课题正文绝不追写。合成库真实 Obsidian 1.14.4 中四视图阳性/阴性行均正确：全部 2 篇、继续阅读 1、待补信息 1、未归课题 1；课题页嵌入视图列出关联论文。中文属性、`reading` 公式派生在读、两个正式课题链接与上次页码均真实渲染。
- **备份、恢复与 AI 摘录继续有效并纳入最终检查**：整库备份必须显式绝对 Vault 路径，保留 `Research/` 与存在的 `legacy-Papers/`，写逐文件大小/SHA-256 清单并复核副本；恢复仅写不存在/空目标，全量预检篡改、清单不一致、非规范路径、路径穿越、符号链接/目录联接、备份来源内部目标。AI 回答仅主动点击后追加到 `## AI 摘录`，记录问题/回答/模式/日期/已核验引文且内容哈希幂等，不混入未核验引文、不改既有摘录/摘要/笔记/高亮。
- **最终验证**：`npm.cmd run check` 全通过（typecheck、Biome lint、Vitest）：**68 个测试文件通过、2 个 manual 文件跳过；693 项通过、3 项跳过**。新增重点：`highlight-references.test.ts` 24、`obsidian-assets.test.ts` 17、`workspace-obsidian.test.ts` 4、`block-ref.test.ts` 2，以及前序轮次已落盘的工作区/属性/旧库退出/AI摘录/备份恢复等测试。`npm.cmd run build` 通过：`lib/index.js 317.3 KB`、`lib/client.js 853.9 KB`、`lib/client.pdf.js 2799.1 KB`；重建并先禁后启 `include:research-desk` 后，在真实 DSH 窗口只读确认新版三栏、Base 可选入口与“已有同名文件时不覆盖”、未勾选模板复选框、旧格式高亮只显示回原文/页链接且无“复制块引用”。真实 Obsidian 截图存于 `docs/verification/assets/`，完整过程、限制与一次误点副作用的逐字节恢复记录见 [验收文档](docs/verification/2026-12-19-obsidian-1.14.4.md) 与 [ADR-0011](docs/adr/0011-vault-workspace-contracts.md)。个人库未执行 Base 安装、课题模板创建或 schema 3 试写；跨版本/移动端、真实 DOM 自动化视觉回归和真实模型质量黄金集不在本轮完成声明内。

### Changed（2026-12-19 · 问 AI 默认「讲解」，原文依据显式保留）
- **现象与根因**：用户问「SFT/RL 是什么、为什么先做 SFT」等学习问题时，旧链路只有一套为出处核对设计的强引文提示词（每个结论/分点附 `[p.N]「逐字短引文」`），回答被逼成原文复述和证据清单，不适合讲解。
- **两套契约、三种请求模式**：`shared/vault.ts` 新增 `ChatRequestMode = 'auto' | 'explain' | 'evidence'` 与解析后的 `ChatMode = 'explain' | 'evidence'`，`ChatQuestion.mode`、`ChatAnswer.mode`、`ChatJobStatus.mode` 可选（缺失历史按 `evidence` 兼容）。`host/vault/chat.ts` 保留旧 `CHAT_SYSTEM_PROMPT` 与 `finalizeChatAnswer` 仅用于显式原文依据；新增 `CHAT_EXPLAIN_SYSTEM_PROMPT`（自己的话讲解“是什么→为什么需要→怎么工作/在论文里的作用→类比与边界”，允许标注为补充背景的通用知识，禁止编造论文的公式/数据/结果/作者动机，区分论文用法、一般知识、推断，并说明只是使用未定义的术语与未附页限制）与 `finalizeExplainAnswer`（保留讲解正文，只防御性去除误模仿的 `[p.N]「…」`/`[p.N]`，`citations: []`、`mode: 'explain'`）。`resolveChatMode`：显式值优先；`auto` 下不要引用/用大白话等措辞→讲解，要原句/页码/逐字/核对论文报告等→原文依据，其余学习型默认讲解；非流式 `askPaper` 温度讲解 0.5 / 证据 0.3，`collectStreamAnswer` 与 Host `startChat`/`chat.poll` 均带模式，`parseChatQuestion` 白名单校验三种值、未知报 `ERR_VALIDATION`。摘要生成流程不变。
- **客户端**：`client/index.tsx` 聊天栏新增 `讲解 / 原文依据 / 自动` 选择器，**每次打开论文默认「讲解」**，发送随 `chat.start` 带 `mode`；消息显示 `讲解 · 用自己的话帮你理解` / `原文依据 · 逐字定位` 小标。讲解不显示证据卡或引文计数，`client/chat-evidence.ts: formatAnswerStatus` 输出如 `讲解完成 · 附上 13/13 页`；原文依据的绿色/橙色卡片、计数、旧证据行为原样保留。
- **验证**：新增 `tests/unit/chat-modes.test.ts` 28 条，`chat-pipeline.test.ts` 2→3 条（新增讲解经真实 RPC→gateway→fake LLM），`rpc.test.ts` +1 条；原有引文 golden 不变且通过。真实 DSH 最大化窗口（截图约 2000×1267）打开 Fast-RUA，默认讲解问「Fast-RUA里用到的 SFT 和 RL 分别是什么？为什么先做 SFT 再做 RL？请用通俗的话讲清楚。」，DeepSeek 经工作台官方账号路由成功完成（约 <14 秒，单次墙钟观察非基准）；界面显示 `讲解完成 · 附上 13/13 页` 与 `讲解 · 用自己的话帮你理解`，回答以“模仿/练习、奖励”的类比解释并联系论文机器人任务与训练，未出现证据卡或 `[p.N]`。本轮真实模型仅走默认讲解，证据/自动由单测覆盖，未做讲解质量黄金集。

### Fixed（2026-12-19 · 译文缩放稳定、后台整篇预热与模型路由）
- **缩放译文不再重排/闪回英文**：根因是 `translation-page.ts: positionTranslations` 每个缩放档位按当前像素重新量字宽/试排，断行或接受结果会变化；`index.tsx: commitZoom` 调 `clearPageDom(page, true)` 保留英文位图却删了 `translationBoxes`，新位图/重排完成前只剩英文；预览中重算还混合变换后的 `getBoundingClientRect` 与未变换字体度量。修复：`PositionedTranslation.translated?` 记录已接受断行的中文输入；新增纯函数 `reuseTranslationLayout(prior, bounds)` 按新/旧文本框宽高比的较紧者缩放已接受字号并原样返回 `lines`；`positionTranslations(..., previous = [])` 仅在块 `sourceIds`（数量/顺序）、`source`、`translated`、`heading/title/caption/fontFamily` 全一致且无碰撞时复用，缺 prior/新块/文本变化仍正常测量。客户端 `translationLayoutsRef` 按页保存接受布局并传给重算（仅打开/关闭重置，缩放不清）；`clearPageDom` 只在 `!keepBitmap` 时删译文墨迹，缩放提交保留中文墨迹随位图 CSS 缩放至新光栅就绪；`computeTranslationBoxes` 在 `zoomPreviewRef` 预览中跳过，`commitZoom` 回到已材料化比例时为已渲染页补算。新增 `tests/unit/translation-stability.test.ts` 9 条（8 个 0.5–3× 尺度断行原样保留并按比例缩放字号 + 取整较紧宽高与无效输入拒绝）。真实 DSH 打开 Fast-RUA 切 `中文对照`，第 1 页缓存右页有中文，点 `+` 到 125%：约 450ms 中间重绘与约 3s 停稳截图的右页均保持中文墨迹，未观察到英文闪回，断行目视保持（单机单次观察，非自动化 DOM E2E 或帧时间基准）。
- **后台整篇翻译与缓存复用**：根因① `host/index.ts: translatePage` 把只在聊天/摘要先调 `getLlm()` 后才赋值的闭包 `llm` 传给 `translatePaperPage`，冷 Host 未缓存页报 `ERR_MODEL_TIMEOUT`、缓存页正常、聊过天后恢复直到重启；现每次翻译 `const activeLlm = getLlm()` 并传入。根因② 模型调用无应用层单次上限；`host/llm/port.ts` 的 `JsonCompletionOptions.signal` 透传至 `port.complete`，`host/translate/paper.ts` 新增 `TRANSLATION_CALL_TIMEOUT_MS = 60_000`（可注入 `timeoutMs`），每次模型调用用 `AbortSignal.timeout`，超时停止本轮并抛「翻译模型超过 60 秒没有完成，本批已停止；已译部分会保留，可稍后重试」，已成功块返回并落盘，失败任务从 `runningPages` 结算不毒化页面。新增纯客户端协调器 `src/client/translation-background.ts`（`backgroundPageOrder` 当前页→后续→此前并跳过 Host 缓存；`warmPaperTranslations` 先 `translate.get`，对未完成页逐个 `translate.page`，`blockBudget: 8`，缺失递减才继续同页，0 块/缺失不降即报错停止，不循环猛敲模型；`formatBackgroundTranslationStatus` 输出 `译文缓存 n/N · …`）。`index.tsx` 在论文打开且非 `translateMode`/`chatPending` 时等待约 1200ms 启动，切论文/中文模式/开始 AI 回答 abort 让路，恢复从 Host 摘要续译；吸顶工具条显示 `译文缓存 4/13 · 后台翻译第 9 页`、`译文缓存 13/13 · 已完成`，错误时可点 `后台翻译中断 · 重试` 仅续未完成页；不写笔记。缓存沿用 `<vault>/Research/.research-desk/translations/paper-translate-v2/<id>.json`，按 PDF mtime/parser/prompt/glossary 校验、每页 `sourceHash`/变体，保留部分页 `missingBlockIds`，未提升提示词版本以继续命中旧缓存。新增 `tests/unit/translation-background.test.ts` 5 条，`paper-translate.test.ts` 14→15 条（超时停止、保留部分、页面不中毒）、`gateway-lazy-llm.test.ts` 1→2 条（冷 Host 未缓存页首次经 gateway 懒获取模型）。**真实窗口单次观察**：修复后首次打开 Fast-RUA（13 页，原缓存仅 1–2 页）保持普通阅读，缓存随后自动补齐 13 页、115 块、0 missing，`updatedAt = 2026-12-19T06:01:57.049Z`（工作台真实模型调用）；最终重建重开显示 `已读入全文 13 页 · 53k 字符 · 缓存命中`、吸顶 `译文缓存 13/13 · 已完成`，缓存 `updatedAt` 与 `mtime_ns = 1797660117049860200` 重开前后不变，证明已完成页零重写/零重译，中文对照第 1 页缓存即时出现。后台为客户端在论文打开时驱动，不是应用关闭后仍运行的守护进程；60 秒只限单次模型调用，不是全局取消或整篇总时长承诺。验证副作用：翻译缓存新增/更新为预期持久化输出，笔记临时翻页的 `last_page` 已恢复为 3，状态保持「在读」，tags/summary 未改。
- **Harness 模型配置与本机路由（用户机器状态，不在仓库提交内）**：本机 DSH `0.3.0-rc.4` 活动 desktop profile `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `llm-deepseek` 旧键 `imageMaxBytes`（两处）导致 fiber 告警（要求 `imageTargetBytes`），全局 `agent-default-model` 又是 `opencode-go/deepseek-v4.1-flash`。已先备份到同目录 `cordis.patch.yml.bak-20261219-135717-research-desk-model`，两处旧键更名 `imageTargetBytes` 并保留原值，全局默认 provider/model 改 `deepseek-account`/`deepseek-flash`（`reasoningEffort: max` 保持）；未修改/输出任何令牌或 API key。YAML 解析有效（17 行），通过 `plugin_manager` 先关再开 `research-desk` 后相关告警由错误变为 `[]`（重复一次仍 `[]`）。工作台代码 `host/index.ts` 本就把 provider 固定为 `deepseek-account`、`config.model` 默认 `deepseek-flash`；本轮真实后台翻译与讲解均经该工作台链路成功。注意 `deepseek-account` 是官方账号授权路由，与 API-key 的 `deepseek-official` 不同；既有会话可能保留各自记录的原模型，新会话才采用新全局默认，工作台显式路由不依赖全局默认。
- **最终测试/构建**：`npm run check`（tsc + biome lint + vitest）全通过：**54 个测试文件通过 + 1 个跳过（共 55 个），554 条通过 + 2 条跳过**（上一基线 51 个文件通过 + 1 个跳过、508 通过 + 2 跳过；本轮 +3 文件 / +46 条：新增 chat-modes 28 + translation-background 5 + translation-stability 9 = 42，扩展 rpc +1、chat-pipeline +1、paper-translate +1、gateway-lazy-llm +1 = 4）。最终洁净 `npm run build` 通过：`lib/index.js 238.5 KB`、`lib/client.js 666.8 KB`、`lib/client.pdf.js 2799.1 KB`；临时 `.tmp` 探针/辅助物已清理，无生产调试 UI。真机绝对耗时与缓存读数均为单机单次现场观察，不是正式基准/SLA；真实模型质量黄金集与语义支持核验仍未做。详见 [docs/21](docs/21-论文讲解翻译稳定性与后台预热模型路由修复.md) 与 [docs/19 §14.5](docs/19-科研工作台完整体验评审与改进清单.md)。

### Fixed（2026-12-17 · 打开原文加载卡顿与文字层长任务，perf 迭代）
- **现象与根因**：真实 DSH 窗口打开 Fast-RUA（13 页、11,601,370 字节，续读第 9 页）时首屏占位约 3 秒，页面出现后又反复冻结 1–2.6 秒。实测 pdf.js worker 为真实 `Worker`，单页 canvas 仅约 30–60ms；真正根因是 **pdf.js 官方 `TextLayer` 收到普通 `TextContent` 时在一个同步任务里处理整页全部文本项**（首页 136 项约 1028ms，预取第 8/10 页 236/191 项约 2241ms/2617ms；`PerformanceObserver` 录得 3 个 >50ms 长任务合计 5888ms、最长 2617ms）。docs/17 的 `RenderScheduler` 只调度页级并发，无法切分 `TextLayer.render()` 内部这一个整体任务；旧代码还等整页文字层完成才撤占位（canvas 实际 1908ms 已画完，用户 2969ms 才看到），冷打开时 PDF 字节读取与约 2.8MB 懒加载渲染模块又串行等待。详见 [docs/20](docs/20-打开原文加载卡顿定位与修复.md)。
- **修复**：新增 `packages/research-desk/src/client/text-layer-pacing.ts`（纯模块）：`pacedTextContentStream(textContent, signal, options)` 把同一份 `TextContent` 包成 `ReadableStream`，按固定 `TEXT_LAYER_BATCH_SIZE = 2` 每片只放 2 项，片间 `await yieldToMainThread()`（优先 `scheduler.yield()`，回退 `setTimeout(0)`）让出主线程，并响应 `AbortSignal`/流取消；仍交给官方 `TextLayer`，原生选区/高亮/引文定位的 DOM 几何口径不变。`pdf/entry.ts` 的 `RenderOptions.onCanvasPainted` 在 `await renderTask.promise` 后且未中止时回调，`TextLayer` 改用 `textContentSource: pacedTextContentStream(textContent, signal)`；`client/index.tsx: renderPageNow` 仅对首次渲染在 canvas 画完时立即写 `dataset.painted`/页面几何/`renderedVersion`，先撤占位显示位图，高亮、搜索、引文定位、`renderedPagesRef` 等仍等完整 `renderPage`；缩放重渲染仍保留旧位图直到 staging canvas 完整就绪。冷路径新增 `ensurePdfChunk()` 共享单个加载 Promise（空闲预热与首点复用，会话内跨论文缓存），`Workbench` 在论文库已加载且未开论文时用 `requestIdleCallback(warm, { timeout: 1200 })`（回退 300ms）空闲预热，`openPaper` 以 `Promise.all([loadPdfBytes(...), ensurePdfChunk()])` 并行字节读取与渲染模块加载；`loadPdfBytes` 分块 512KiB→1MiB（Host 单次上限 1MiB），11.6MB 论文 23→12 次 RPC。
- **实测（同一真实 DSH 桌面窗口单次改前/改后墙钟，非正式基准/SLA）**：点击 → 首屏可视图 **约 2.97s → 约 0.69s（约 4.3×）**；含可选文本的完整首页 **约 2.97s → 约 1.94s（约 1.53×）**；`PerformanceObserver` >50ms 长任务 **3 次/合计 5888ms/最长 2617ms → 2 次/合计 115ms/最长 61ms**（阻塞总量约 −98%，最长约 2.6s→约 0.06s，仍有 54/61ms 两个小长任务，不宣称零开销）；邻页完整就绪第 8/10 页 4502/7527ms（改前 5351/8113ms），墙钟相近略快且主线程可响应。改后含论文库空闲预热红利；首次启动后预热未完成时仍要等懒加载模块。文字层总 CPU 工作仍在，只是合作式调度；自适应批大小仅在 profiling 中试过，未进入最终代码。CUA 开销仅在探针标记点之外，临时探针已从最终源码与构建产物移除。
- **测试/构建/数据**：新增 `tests/unit/text-layer-pacing.test.ts` 3 条（切片/顺序/元数据、短末批与自定义批大小、开始前取消与跨批中止）；`npm run check`（tsc + biome lint + vitest）全通过：**51 个测试文件通过 + 1 个跳过，508 条通过 + 2 条跳过**（P0 基线 50/505，+1 文件/+3 条）；`npm run build` 最终洁净构建通过：`lib/index.js 227.8 KB`、`lib/client.js 653.2 KB`、`lib/client.pdf.js 2799.1 KB`，bundle 不含探针代码。性能单测与真机测量不写用户笔记，vault 哈希不变。P1-2 的冷打开首屏/文字层卡顿子项已修复；同编号的模式切换、缩略图等待反馈与 P1-3 仍未处理。

### Changed（2026-12-17 · 阅读/论文库 P0 体验与可信文案，见 docs/19）
- **引文/摘要文案改为「原文定位」口径（P0-2）**：界面徽标由「已核验/未核验」改为绿色 `✓ 原文已定位 · 第 N 页` / 橙色 `⚠ 未在原文定位`；计数改 `已定位引文 X 条 · 未定位 Y 条`；回答正文未定位标记改 `[未在原文定位]`，原因改「引文未在原文中定位（可能被改写或编造）」「未提供原文引文，无法定位原文」等。摘要 notice 改 `引文原文定位 M/N 条成功`（部分未定位追加 `，K 条未定位`），字段标注改 `（有 N 条引文未在原文定位）`、旧格式改 `引文未做结构化定位`。Prompt 加强：每个实质结论、分点、每项技术细节各带逐字短引文，不能用笼统句支撑多条无引文细节；找不到逐字原文依据时说明原文中没有找到相关表述，不用只标页码的断言。**仍只做文本存在/页码定位，不做主张级语义支持核验**；内部字段 `verified` 仅为兼容保留。
- **阅读页头部收纳与 AI 停靠（P0-1，代码/单测）**：普通头部改为单行省略标题 + `nowrap` 按钮整组换行；`中文对照` 开启后文案改 `退出中文翻译`；新增 `笔记与摘要 ▾` 菜单（`展开/收起笔记与摘要`、`预览笔记（只读 Markdown）`，点外部/Esc 关闭），摘要/预览/生成不再占头部同级按钮。AI 停靠栏 `top` 取工作台根元素实测 `top`，从 DSH 面板顶边下方开始。完整阅读/问 AI 真机互动走查受 CUA 前台输入拒绝未完成，待复核。
- **开发者外壳隐藏（P0-3）**：正常界面只显示标题/口号 + 论文库；健康「插件桥接正常」卡、`调试日志（N）`、阅读页底部「诊断」+「运行界面自检」、自检结果、`Ctrl+Alt+Shift+D`、旧悬浮「阅读工具」气泡只在开发者模式出现（DevTools 执行 `localStorage.setItem('research-desk.developerMode','1')` 后重载插件/页面）。桥接真正出错时普通界面仍显示紧凑错误区（状态/消息）。`index.tsx` 的路径输入初始值由仓库 fixture 改为空串，占位 `粘贴 PDF 或文件夹路径`；路径/文件夹导入收进 `按路径 / 文件夹导入` 折叠区，`刷新` 收进 `更多`，重复拖入提示删除；拖拽与文件选择器仍可用。
- **论文库详情与标签（P1-4/P1-5/P2-1/P2-2 部分）**：`library-view.ts` 底部有摘要/有高亮改按当前显示 `items` 统计（上限 200；左栏智能集合仍为全库计数）；详情把 `打开阅读`（深色主按钮）与 `在 Obsidian 打开` 移到标题下、作者默认前 3 位 + `等 N 位 · 展开全部`/`收起作者`、原始绝对路径收进默认折叠的 `文件位置`；摘要状态显示 `还没有摘要 / AI 草稿 / 你已修改`，vault 来源显示友好标签（如 `已连接 Obsidian 库 · N 篇`）。Host `collectLibraryItems` 生成展示标题时去除私用区/格式/孤立代理/控制字符并合并空白，标题方框字符正常显示；只影响显示，不回写笔记或 id。
- **阅读状态按进度派生（P1-1）**：新增共享 `effectiveReadingStatus(stored,lastPage)`：显式 `已读`/`在读` 保持，否则 `lastPage>1` 为 `在读`、其余 `待读`；库行/筛选/计数/排序与 `getNoteMeta` 使用它。`paper.lastPage.set` 在 `page>1` 且原状态非 `已读`/`在读` 时随 `last_page` 同次写 `status:'在读'`；不覆盖显式 `已读`，翻回第 1 页不降级，生成摘要/高亮不推进状态。显示派生不写笔记，旧 vault 中 `last_page>1` 仍写 `待读` 的笔记无需迁移即显示在读；`已读` 仍手动。
- **摘要与笔记入口简化（P2-2/P2-1 核心）**：移除顶部 `生成摘要`，只在展开的「笔记与摘要」卡片保留一个自适应生成按钮（`生成摘要` / `重新生成` / `生成中…` 禁用）；空摘要不把占位稿载入编辑框；编辑态隐藏生成/编辑按钮，只留底部 `保存到笔记` 与单个 `取消`；保存后提示 `已保存你的修改`（不再拼 `(summary: edited)`），摘要状态只用友好文案；元数据按钮改 `保存标签和状态`、toast `已保存标签和状态`；笔记预览移入 `笔记与摘要 ▾` 菜单。
- **搜索（P1-4 部分）**：论文库搜索改即输即筛（约 220ms 防抖），Enter/`搜索` 立即执行；阅读器全文搜索新增 `清除`，空查询会清空输入、结果计数、状态与橙色匹配。**限制**：点证据卡定位引文仍复用同一搜索状态，搜索框可能被写入引文/定位状态（可点 `清除`），尚未拆成独立 chip；结果导航与搜索框的窄屏布局未重做。
- **测试/构建/真机边界**：Vitest 基线 47 files passed / 1 skipped、485 passed / 2 skipped → `npm run check` 全通过 **50 files passed + 1 skipped，505 passed + 2 skipped**；新增 `library-view.test.ts`、`reading-status.test.ts`、`reading-progress-status.test.ts`，更新 `chat-evidence`、`citation-golden`、`vault-context`、`vault-library`、`vault-summary` 等。`npm run build` 通过：`lib/index.js 227.8 KB`、`lib/client.js 651.2 KB`、`lib/client.pdf.js 2797.6 KB`。插件重载后真实 DSH 窗口已目视确认新论文库：桥接卡/调试日志/诊断入口消失、路径导入折叠、vault 标签友好、派生计数「待读 4 / 在读 5」、标题无方框字符；详情主操作置顶、作者折叠与阅读器/AI 的完整交互走查受 CUA 前台输入限制未完成，相关逻辑由离线单测、UI 结构测试与 gateway 集成测试覆盖，不冒充真机交互验收。P1-2 性能等待反馈、P1-3 翻译布局未处理；评审原文与实施映射见 `docs/19 §14`。

### Changed（2026-12-16 晚 · PDF 缩放/平移交互与首屏尺寸，`reader-zoom`）
- **缩放不再每格清层重排**：`readerScale`（即时视觉）、`readerScaleRef`（停稳后提交给 pdf.js）与 `pageRenderScaleRef`（每页上次光栅尺度）分离。拖动滑块/滚轮时旧 canvas + 文字层 + 高亮 + 链接 + 译文列整页按比例 CSS 预览，rAF 合并连续输入；停稳 160ms 后只让原有 `RenderScheduler` 重绘当前/可见页，旧 bitmap 保留至新图就绪，不再每点一次 `±` 白闪/占位。新图成功时先同步新页 DOM 尺寸再量文字层高亮与译文本框。
- **正确居中并可二维平移**：新增 `src/client/reader-zoom.ts` 纯几何：`normalizedZoomPoint` + `anchoredScrollPosition` 在 `useLayoutEffect` 里保持鼠标/视口中心下的页面材料点（横纵都锚定，双页对照按整跨页映射，记最近阅读区指针）。`readerPane` 改真实横向滚动容器（原生细滚动条、trackpad 横滑、`Shift+滚轮`）；页面 wrapper 保持窄时居中，两列译文用独立缩放槽不再被挤出；实际 render scale 上限由 5 提到 8，300% 不再假到顶。
- **成熟阅读手势/控件**：`−`/`+` 按 50–300% 档位、连续百分比滑块（1% 步进）、`适配` 回居中完整宽度；`Ctrl/Cmd+=`/`-`/`0`、`Ctrl/Cmd+滚轮` 指针锚定缩放（Chromium touchpad pinch 同路径，原生 non-passive 监听防 Electron 页面缩放）；新增 `✋ 抓手` 模式，左键拖；空格/中键随时临时二维拖动（指针捕获，拖动不误触链接/选区）；普通拖拽保留选字。普通阅读缩放工具条吸顶，缩放把内容上移后仍随手可操作。
- **首屏加载**：`paper.open` 的两个 Host 实现（`paper-service`、`vault/reader`）直接随返回下发已经解析缓存的 `pageSizes`，客户端一次设全所有页真实几何；移除 worker 二次全篇量尺寸与随后 `setPageSizes` 的二次重排/光栅化，旧 Host 保留 `chunk.pageSizes` 回退。沿用 `pdfjs-dist` 官方文档/文字层渲染，无新依赖。
- **测试/真机**：新增 `tests/unit/reader-zoom.test.ts` 7 条（档位/wheel/clamp/纵横锚点几何）、`vault-reader.test.ts` 真实 fixture 断言 `pageSizes`；`npm run check` **47 files passed / 1 skipped，485 passed / 2 skipped**，`npm run build`（`lib/index.js 226.2 KB`、`lib/client.js 642.8 KB`、`lib/client.pdf.js 2797.6 KB`）。CUA 真机走查 Fast-RUA：125% 居中、滑块拖到 264%、抓手拖动、适配回 100%、`Ctrl+=`、缩放后划词均通过；真实 Ctrl+滚轮/触控板捏合无法由 CUA 注入 ctrlKey wheel，仅单测与代码路径覆盖（见 `docs/18`）。

### Fixed（2026-12-16 晚 · 单词翻译/查词回退报模型不可用，`72d8228`）
- **现象**：点击某个单词翻译时显示「翻译失败：模型服务不可用…」。不是离线词典文件缺失，而是本轮为延迟模型就绪做的适配器懒加载重构中，`createGateway` 创建旧 `paper` 服务时仍传入尚未初始化的 `llm` 变量（恒为 `undefined`）。离线词典命中的常见词正常；**词典子集未覆盖的词/Technical term** 查词走模型回退或直接划词翻译时，`paper.translate` / `paper.lookup` 永久拿不到 LLM，报 `ERR_MODEL_TIMEOUT`。
- **修复**：`PaperServiceDeps` 新增可选 `getLlm?: () => LlmTextPort | undefined`；`createGateway` 改为 `createPaperService({ store, getLlm })`，`translate`、`lookup` 的 model 回退、旧 5C prefill 每次调用按需获取模型，模型晚挂载也可用，并使用 `config.model`。直接注入 `deps.llm` 的既有调用/测试保持兼容。
- **回归测试**：新增 `tests/unit/gateway-lazy-llm.test.ts` — 模型服务未就绪时 `translate.selection` 返回结构化 `ERR_MODEL_TIMEOUT`；随后注入 fake LLM，经真实 `createGateway → RPC → translateSelection` 返回译文且收到 `config.model`。`npm run check` **46 files passed / 1 skipped，477 passed / 2 skipped**；`npm run build` 通过（`lib/index.js` 225.9 KB、`lib/client.js` 622.0 KB、`lib/client.pdf.js` 2797.6 KB）。

### Changed（2026-12-16 晚 · 连续滚动快速翻页性能，`9a0d654`）
- **单并发优先级渲染 + 取消旧页**：新增 `client/render-scheduler.ts`（`RenderScheduler<T>`、`shouldCancelActiveRender`）；`renderPageNow` 返回 `painted/cancelled/failed/skipped`。快速滚动每 rAF tick 只紧急请求当前页（priority 0）与当前实际可见页（1），停稳 120ms 才预取邻页（2）；离开可见窗口的旧页任务通过 `AbortSignal` 取消 pdf.js `RenderTask`/`TextLayer`，邻页紧急渲染仍在窗口内则允许完成避免边界抖动饥饿。
- **页文本 RPC 移出渲染槽**：`loadPageData` 按页 in-flight 去重、`neededPagesRef` 守卫过期结果；搜索/引用跳转 await 后验证实际 painted，取消/失败给出重试提示，不再对空 overlay 假装高亮成功。
- **降低每页渲染成本**：`pdf/renderPage` 仅在翻译模式传 `collectGraphics`（`recordOperations/recordImages/operationsFilter`），普通阅读关闭；新增 `canvasRenderRatio`，DPR 上限 3 且单页最多 8,000,000 像素（极端缩放 0.5x 下限）；取消半成品释放 staging/main canvas backing store。PDF 链接注解改为 `onLinks` 异步补齐，不阻塞 canvas/TextLayer 完成；取消时清理半成品 overlay。
- **减少 React/布局抖动**：页面 wrapper/canvas/overlay/translated 的 ref 回调按页缓存稳定，不再每次 commit 全量解绑重绑；`updateVisiblePages` 合并 IO 到 scroll rAF，驱逐保护实际可见页、最多保留 5 页；`ReaderScrollRail` 的 scroll/ResizeObserver/MutationObserver 合并到单 rAF `paint`；当前页占位显示「正在载入…」。
- **测试与文档**：新增 `tests/unit/render-scheduler.test.ts` 11 条、`reader-layout` 新增 canvas ratio 3 条；`npm run check` **45 files passed / 1 skipped，476 tests passed / 2 skipped**；`npm run build` 通过（`lib/client.js` 622.0 KB、`lib/client.pdf.js` 2797.6 KB）；新增 `docs/17-连续滚动快速翻页性能优化.md`。真实 79 页论文高频滚动的自动化帧时间采样仍为待手工验收项（见 docs/17 §3）。

### Added（2026-12-16 · 可信引用、上下文透明与结构化摘要，`b4b8453`、`2f181e3`）
- **问 AI 上下文预算扩大并透明**：`CONTEXT_CHAR_BUDGET = 600_000`、`CONTEXT_TOKEN_BUDGET = 180_000`；`estimateTokens` 按 CJK≈1 token/字符、其余≈4 字符/token 估算；`buildContextSelection` 按整页顺序装入、任一预算放不下即停止（不发半页），返回 `ContextCoverage`（totalPages/includedPages/omittedPages/sentChars/totalChars/estimatedTokens/truncated）并在 prompt 末尾列出未附页提示。79 页约 324k 字符英文论文可整篇进入一次问答。`context.prepare` 的 `ContextSummary.coverage` 与 `ChatAnswer.context` 让 UI 区分「已读入全文」与「可随问题附上 …/省略 … 页」「附上 x/y 页（受限）」；回答完成状态显示实际附上页数与已/未核验计数。
- **回答引用经 `QuoteBinder` 原文核验**：`CHAT_SYSTEM_PROMPT` 要求每条事实性结论后写 `[p.N]「原文逐字短引文」`（逐字连续、不改写/不概括/不拼接/不加省略号；原文没说须答「论文中没有提到」）；`verifyQuoteInPages` 用 exact → normalized → substring 三级匹配（最小 4 个归一化字符、含省略号拒绝、substring 须覆盖 ≥80%、大小写重试、跨页定位并保留 `claimedPage/pageMismatch`），覆盖真实页面文本。`finalizeChatAnswer` 返回 `EvidenceCitation[]`（verified/tier/quote/matchedText/claim/reason/claimedPage），正文中已核验标记改写为 `[p.真实页]`，未核验清成 `[未核验]` 并移除伪造引文；旧式无引文 `[p.N]` 一律未核验。
- **结构化摘要带逐字段证据 + 长文 map-reduce**：六字段改为 `{text, evidence:[{quote,page}]}`；`renderStructuredSummaryFields` 先清除模型自写页码，仅给已核验 evidence 追加去重的 `[p.真实页]`；有实质结论但无 evidence 标注 `（未附原文引文）`，未通过核验标注 `（有 N 条引文未在原文核验）`；旧版扁平字符串兼容但标 `legacy` 且不冒充核验。摘要不再 `slice(0, 120k)`：整篇 prompt 超预算时按连续整页分块 map → 一次 reduce（超大单页按字符续切并标「续」、不丢页），最终 evidence 对全篇真实页复核；`generateSummary` 返回 `notice`（如「全文 N 页单次归纳；引文核验 X/Y 条通过」「全文 N 页分 K 段归纳，覆盖第 1–N 页；引文核验 X/Y 条通过」，含缺失字段/空块/legacy 说明），Host 随 `summary.generate` 返回、UI 展示，不持久化进笔记。
- **AI 侧栏核验卡片与提示**：`client/chat-evidence.ts` 纯展示模型 + `client/index.tsx`；已核验显示绿色卡片「✓ 已核验 · 第 N 页」+ 原文短引文（错页时注「模型标注为第 M 页，原文实际在第 N 页」），点击跳真实页并高亮原文（搜索查询优先 `matchedText`、上限 120 字符）；未核验显示橙色卡片「⚠ 未在原文核验」+ 原因 + 模型声称引文预览，不呈现为正常引用、不触发原文高亮，仅可「查看所标第 N 页」纯跳页；证据栏头显示「已核验 X 条 · 未核验 Y 条」；摘要卡片/状态行展示 `notice`。
- **测试与离线 golden**：新增 `tests/golden/citation-golden.test.ts`（30 条 `it.each` 离线引用 golden + 1 条「≥24 条不重复」守卫 + 3 条「论文中没有提到/禁止编造/未附页」prompt 契约 = 34 条）、`tests/unit/chat-pipeline.test.ts`（2 条真实 RPC→gateway→prompt→fake LLM→核验回答/两轮记忆）、`tests/unit/chat-evidence.test.ts`（38 条）；更新 `vault-context.test.ts`（22 条）、`vault-summary.test.ts`（16 条）、`rpc.test.ts`（19 条）等。

### Changed（2026-12-16 · 流式问答真实链路与模型配置，`b4b8453`）
- `host/rpc.ts: parseChatQuestion` 统一解析并透传 `question/quoteText/quotePage/history`：`chat.start` 不再只转发 `question`，选中文本（上限 12,000 字符）与最近 6 条历史（prompt 内每条最多 4,000 字符）真正进入 `buildChatPrompt`；空的可选字段不丢合法历史；`chat.ask` 共用同一解析。`chat.start`/`chat.ask` 使用 `requirePaperId` + 全局 id 白名单校验。
- `host/index.ts: createGateway` 导出；LLM 从 `apply` 时一次性获取改为懒解析 `ctx.get('llm')`（晚就绪也可用），`startChat`/`askPaper`/`generateSummary` 使用 `config.model`（默认 `deepseek-flash`，变化时重建适配器），不再写死模型。
- `host/vault/context.ts`：`summarizeContext` 附 `coverage`；`prepareContext` 合并同一论文并发预读（in-flight），缓存键纳入 `parserVersion/title/authors/pdfMtimeMs`，缓存临时文件 + rename 原子写。

### Fixed（2026-12-16 · 高亮取消误删与近似中文锚点，`4a37c1c`）
- `client/highlight-match.ts`：取消高亮阈值明确为 `HIGHLIGHT_TOGGLE_THRESHOLD = 0.9`；两边有字符区间时完全以区间为准，分数为双向覆盖率 `min(overlap/|highlight|, overlap/|selection|)`，只有双向覆盖 ≥0.9（或同一选区）才显示/执行「取消高亮」；有 offset 时不再按文本猜、非法 offset 不回退文本。无 offset 的旧高亮/中文选区走规范化等价或词多重集 Jaccard，并拒绝真子集/超集。**在已高亮句内选单词/短语/子串/部分重叠现在是新增一条独立高亮，不删除原高亮**；不同页/另一处重复句不匹配。`tests/unit/highlight-match.test.ts` 与 `translation-selection.test.ts` 合计 53 条。
- `client/translation-selection.ts`：`mapSourceQuoteToChinese` 不再用字符比例猜测并持久化 `zhQuote`，只在英/中句数相同且英文选区是一个或多个完整英文句（空白规范化后）时按相同句索引取中文句；句数不等/非完整句/不匹配返回 `undefined`，只保存英文高亮与其 offsets。中文选区仍保存用户实际选中的 `zhQuote/zhBlockId`，供中文页精确高亮；中文→英文 source quote 的句索引启发式映射仍非严格语义对齐（真正句级 source span 留待下一步）。
- `host/vault/highlight.ts`：`addHighlight`/`removeHighlight` 的列表计算移入 `updateNoteFile` 函数 patch，回调内基于最新磁盘内容重新解析/判重/渲染，避免陈旧列表覆盖并发新增或手改；幂等 add/无变化 remove 返回 `null` 不写不备份；删除旧条目前自动备份并返回最新列表。

### Security（2026-12-16 · Vault 数据安全、原子发布与路径边界，`9531f12`、`a38dfc4`）
- **坏/缺失 YAML 拒写**：`host/vault/note.ts: parseNote` 区分健康 / `missingFrontmatter` / `invalidFrontmatter`（YAML 损坏、未闭合、非对象映射）；`applyNotePatch` 对不健康笔记在任何写入前抛 `ERR_NOTE_CORRUPT`，原文件逐字节不动、不建备份/临时文件；只读扫描/读取仍容忍坏笔记。新增 `ERR_VAULT_PUBLISH`、`ERR_NOTE_CORRUPT` 错误码与中文提示（`shared/errors.ts`）。
- **写前自动备份**：每次实际覆盖已有笔记前把旧字节保存到 `<vault>/Research/.research-desk/backups/notes/<id>/<时间戳>-<随机hex>.md`（非契约路径用同级 `.research-desk/backups/notes/<id>/`），每篇仅保留最近 `NOTE_BACKUP_RETENTION = 10` 份；备份失败则该次保存失败且原笔记不变；新建文件不备份，幂等/无变化保存不写不备份。
- **原子写与并发保护**：`writeNoteAtomic` 临时文件 + `renameSync`（Windows `EPERM/EACCES/EBUSY` 短暂锁重试 5 次、失败清临时文件），支持 `expectedContent` CAS；`updateNoteFile` 最多 5 轮重新读最新内容/重算函数 patch/写前复核，持续被外部修改抛结构化 `ERR_INTERNAL`、不覆盖别人的修改；无变化直接返回。
- **发布原子且有明确失败语义**：`host/vault/publish.ts` 要求真实存在的绝对源 PDF，否则抛 `ERR_FILE_MISSING` 且不写 note/PDF 半成品；PDF 目标目录临时文件 + rename 原子复制（同大小跳过、不同大小替换、失败清临时）；已有 note 永不覆盖但补缺失/不同大小 PDF（返回 `created:false` 与「笔记已存在，已补齐 PDF/跳过」）；新笔记原子写，若 PDF 已落盘而 note 写失败则重试自愈；I/O 错误包装 `ERR_VAULT_PUBLISH`；`ensureVaultPdf` 同样原子、要求绝对存在候选并校验 id。
- **import 成功口径与自愈**：`host/index.ts: ingestAndPublish` 通过 `importChain` 串行化导入；仅 vault 发布成功后报 `created`，发布失败 `diag` + 抛 `ERR_VAULT_PUBLISH`（不再静默成功）；duplicate 仍尝试补发布，补写缺失 note 成功按 `status:'created'` 返回；`uploadFinish` 清理临时上传文件；`importFolder` 单文件失败记 error 不中断其他文件。`tests/unit/import-recovery.test.ts`（1 条）覆盖「发布失败报错非 created → 重试同一 PDF 补发布 → 重复导入不覆盖」全链路。
- **路径边界**：`host/rpc.ts` 对字符串 `id` 全局白名单校验（`SAFE_PAPER_ID` 仅 ASCII 字母数字开头、后续字母数字 `_` `-`、≤160，`requirePaperId`）先于 gateway 拒绝路径形态；`host/vault/config.ts: isSafePaperId/assertSafePaperId/noteFilePath/pdfFilePath` 拒绝 `..`、分隔符、盘符、空白等；`host/vault/reader.ts: resolveVaultPdf` 把 `pdf_path` 限定在 `Research/` 严格子路径（相对/绝对均验证，realpath 再验防符号链接逃逸，必须普通文件，否则忽略回退约定 `<vault>/Research/Papers/<id>/<id>.pdf`），`pdfChunk` 不再读任意文件。
- **失败注入/回归测试**：`vault-note.test.ts`、`vault-publish.test.ts`、`vault-highlight.test.ts`、`vault-reader.test.ts`（9 条）、`vault-safety.test.ts`（29 条）、`import-recovery.test.ts`（1 条）、`rpc.test.ts` 等；决策与已知限制见 `docs/adr/0010-vault-persistence-safety.md`。仍未完成：跨进程锁、vault 彻底单源迁移、后台重试队列、自动恢复 UI、同大小 PDF 内容 hash 校验（见 docs/16 §6）。

### Docs（2026-12-16 · 文档归零）
- 重写 `README.md` 为当前真实状态（已实现能力表、交互约定、范围更新、可信引用怎么读、当前局限、含 docs/16 与新 ADR 的文档地图、准确命令、desktop profile 安装/更新、目录结构、备份恢复摘要；删除旧「实现 vs v2 差距」表与「高亮/AI/摘要/vault 未做」等错误表述）。
- 重写 `docs/07-使用手册.md` 为当前版本（安装→导入→三栏论文库→续读→连续滚动/专注/缩略图/搜索→选区高亮与取消规则→中英对照/中文单页/中文选区→问 AI 侧栏/chip/核验卡/附上页数/多轮→摘要/编辑/覆盖提示/notice→标签状态与 Obsidian 笔记结构→自动备份位置与 10 份保留策略/整库备份恢复→故障排查→开发自检 `Ctrl+Alt+Shift+D`；不再保留不存在的迁移按钮/5C/自动评分/清空对话按钮）。
- 新增 `docs/16-可信AI与数据安全改进.md`（背景、优先级表、每项架构与关键符号、验收标准、实际测试证据/未运行项、已知限制与下一步）与 `docs/adr/0009-context-budget-and-evidence-verification.md`、`docs/adr/0010-vault-persistence-safety.md`（Status/Date/Context/Decision/Consequences，日期 2026-12-16）。
- 定向更新 `docs/00-总规划.md`（顶部「范围更新（2026-12-16）」：整页中文对照/中文单页已取代旧「不做段落中英对照」；标注「我的判断」/AI 摘录/自动状态现状以 README/docs/16 为准）、`docs/05-路线图与WBS.md`（文末「2026-12-16 进展快照」）、`docs/11-论文库与导入重设计.md`（顶部状态改为已实施 M7，保留历史设计）；本文件清理多个重复 `## [Unreleased]`：仅顶部保留一个 `## [Unreleased]` 承载本轮与 2026-11 下旬条目，其余历史段改为带日期/轮次的历史未发布标注，未删历史条目。
- **回归验证**：最终 `npm run check`（typecheck + biome lint + vitest）全通过；Vitest **44 个测试文件通过 / 1 个跳过，462 通过 / 2 跳过**（较本轮前 249 通过新增 213 条）；`npm run build` 通过：`lib/index.js` 225.8 KB、`lib/client.js` 611.1 KB、`lib/client.pdf.js` 2795.5 KB。测试数以最终 `npm run check` 为准（本轮最终提交 `b4b8453` 之后的工作区结果，详见 docs/16 §4.2）；未运行真实 DeepSeek 模型黄金集评测/E2E/CI，不在此冒充已验收。

### Fixed（长引用与 AI 开关跳页，2026-11-28 深夜）
- 问 AI 的引用上限从 400/1200 字提高到 12000 字：用户消息、quote chip 和 Host prompt 都保留完整选区，输入框引用可滚动
- 打开/关闭 AI 侧栏前记录当前页和页内偏移，宽度/缩放重排后恢复同一段位置；所有 AI 开关入口统一走 `updateChatDock`
- 切换侧栏缩放时保留旧 canvas 到新页渲染完成，减少整页白闪
- 249 项单测通过

### Added（界面自检入口，2026-11-28 深夜）
- 阅读页「诊断」增加「运行界面自检」，另支持 `Ctrl+Alt+Shift+D`；用 DOM 事件驱动气泡展开/拖动/收起、AI 打开/关闭，不注入系统鼠标键盘
- 自检结果显示在右下角固定面板；结束恢复滚动位置和气泡位置，不写笔记/不调模型；用于 DSH 禁止宿主输入时的验收

### Fixed（中英高亮同步，2026-11-28 深夜）
- 中文选区到英文改为句级对齐，英文 quote 扩到完整句边界，不再出现选中句与英文高亮错段
- 高亮新增可选 `zhQuote/zhBlockId` 锚点并写入笔记 `<!-- zh:… -->`；中文页按精确字词加黄色底，不再整行染色
- 英文选区高亮时若页面已有译文，自动反查并写入中文锚点，实现中英双向同步；旧高亮保留比例回退
- 249 项单测通过；新增中文精确范围、反向映射和高亮笔记 roundtrip 测试

### Fixed（译文原位 fallback + AI 停靠 + 气泡拖动，2026-11-28 深夜）
- 新增 `translation-fallback.ts`：精确全文定位失败时，用解析后的行矩形生成安全几何；排版失败再按去缩进/0.85/0.7 字号重试，解决“译文已有但只在完整译文里”
- 问 AI 改为工作台右侧 420px 全高停靠栏（无浮层圆角/阴影），阅读区宽度和翻译重排同步让位；长回答在栏内滚动，输入区固定底部
- 阅读工具气泡支持拖动并持久化位置：收起气泡/展开面板（控件除外）都可拖，超过 4px 不误触展开；自动 clamp 到屏幕内并避开 AI 停靠栏；收起按钮改为明确「×」，AI 按钮在打开后显示「关闭 AI」
- AI 侧栏顶部、页面顶部按钮和气泡的「关闭 AI」均可关闭停靠栏；246 项单测通过

### Added（阅读器侧边工具 + 中文选区，2026-11-28 晚）
- 右侧新增可拖动滚动条：拖动/点击轨道/键盘快速跳转，自动跟随普通阅读、专注模式和聊天/缩略图的宽度让位
- 顶部工具栏滚出视口后，右侧出现可收起的「阅读工具」气泡，只含页码选择、中文对照开关、问 AI；回到顶部自动收起，Esc 可关闭
- 中文对照/中文单页现在支持选中译文：工具栏显示「高亮 / 问 AI」；中文选区按句对齐优先、比例回退映射成英文 quote 保存高亮，中文页按行显示黄色高亮
- 问 AI 不再强制退出中文对照；quote chip 显示中文选中句，发送给 Host 的引用使用映射后的英文 source
- 243 项单测通过；真机已验证滚动条拖动、气泡展开/页码、气泡问 AI 保留翻译、中文选区工具栏

### Changed（按中文论文规范重排译文，2026-11-28 晚）
- 字体按学位/期刊规范分工：正文 `Times New Roman + 宋体`，标题/节标题 `Times New Roman + 黑体`，图注 `Times + 微软雅黑`；不再是全局无衬线
- 正文首行缩进 2 个全角字符（摘要/关键词/图注/标题不缩进），除末行外两端对齐；中文句读不居行首、左括号不居行尾，英文单词/数字整体换行
- 标题居中加粗、约中点优先从“用于/面向/基于/通过…”前断行；节标题（1 Introduction）保持左对齐
- 完整译文对话框合并同一视觉段落碎片，1.85 行高、两端对齐、68ch 限宽；翻译、缓存、RPC 与交互行为未改
- 标准要求 1.5 倍行距；原位覆盖受 PDF 原文本框高度约束，先保留 1.15 并记录下一步“允许译块按段扩展”；233 项单测通过

### Fixed（中文对照可读性第一阶段，2026-11-28）
- **定位不再混用 Host/DOM 文本偏移**：译文覆盖层改用 block 原文在 TextLayer 全文匹配后的 Range 并集；匹配失败保持英文，不再画到错误位置/盖住整页；`findTextRects` 不再截断到 24 个 token
- **保护图表与作者**：页首页脚、旋转页边、跨栏/双栏、图内标签不覆盖；第 1 页作者/机构/同等贡献保留英文；标题合并居中、粗体；图注与摘要正常翻译
- **右页原图始终可见**：翻译中/跳过/失败改为页角小状态条，不再用整页白底；打开论文时补 120/400/900ms 可见性检查，修复首次打开只剩“第 1 页”占位
- **字号与溢出**：正文按原行高中位数取字号（10–18px），高度可随中文增长；标题/正文区分对齐与字重；新增「中文单页」全宽阅读，解决双页并排字太小
- **参考文献误判**：续页改为按“以 [n] 开头的 block 占比”识别；旧 skipped 缓存失效重译
- 新增 `docs/15` 实施进展；223 项单测通过；真机 GaP 首页已验证标题/作者/Figure 1/图注/摘要的双页与单页效果

### Added（连续滚动阅读 + 按页实时中文对照，2026-11-28）
- **连续滚动**：阅读器改为 Word 式纵向滚动，全部页面连续排列；可见页 ±1 懒渲染、离屏卸载；页码随滚动更新；缩略图/页码框/搜索/高亮跳转改为滚动到页；缩放以当前页为锚点
- **中文对照**：顶部开关打开后每页一行（左原页、右中文页，同尺寸同版式）；只翻译当前页（停留约 500ms 后请求），已缓存即时显示；不预译未读页、无整篇任务、无视觉模型
- **覆盖层**：译文按原 block 的 Range 并集定位，白底覆盖英文；公式/表格/页眉页脚不覆盖；图注表注翻译；表格内部与公式保留英文
- **页级缓存**：`<vault>/Research/.research-desk/translations/<id>.json`，含 PDF mtime / parser / prompt / glossary 版本与页源 hash；每页原子写盘；Host 并发去重；二次阅读 0 token
- parser 增加换栏分块（防止双栏块跨栏）与 `PARSER_VERSION` 解析缓存失效；新增 16 条布局/翻译服务单测（总计 223 通过 / 2 跳过）
- 文档：`docs/14-连续滚动与按页对照翻译.md`（含开源复用复盘、真机复测清单；当前 DSH 壳连接退化，真机 UI 待重启复测）

### Added（高亮再次选中即取消 + T2 缺图修复，2026-11-24）
- **高亮切换**：选中已高亮覆盖的文本时，浮条第一个按钮变为橙色「取消高亮」，点击删除该条高亮；只重绘批注层，不重渲染、不跳位置。匹配规则抽为纯函数 `highlight-match.ts`（span 重叠 / 引文 token 重叠 / 完全相等，取最高分），兼容旧的无 span 高亮，并容忍划选边界略宽/略窄
- **T2 缺图修复**：DevTools 控制台确认 `JpxError: OpenJPEG failed to initialize`——pdf.js 6 的 JPEG2000 解码依赖 wasm，而插件无法静态托管资源。build 时把 `openjpeg/jbig2/qcms` 三种 wasm 内联为 base64（PDF chunk +约 0.6MB），通过自定义 `BinaryDataFactory`（`useWorkerFetch:false`、`wasmUrl:'inline:/'`）交给 pdf.js；Cloud-Edge 第 4 页 Fig.1 已验证完整渲染
- 新增 8 条高亮匹配单测（总计 207 通过 / 2 跳过）

### Changed（阅读体验改进计划第一批：T1/T4/T5/T3/T6，2026-11-24）
- **T1 高亮不再打断阅读**：保存/删除高亮只重绘批注层，不重新渲染页面、不移动阅读位置；取消保存后自动展开列表；状态信息进固定高度槽位；按论文 id 丢弃过期响应；调试日志输出 `pageRender/documentLoad` 计数
- **T4 选区**：统一 `selectionchange` 单一入口（220ms 防抖，覆盖鼠标/双击/键盘选中）；元素端点正确解析为文本偏移；**单字符/变量也可弹出高亮/翻译**；菜单使用选区快照；Esc 按“选区菜单→翻译→笔记预览→缩略图→AI”只关最上层
- **T5 高亮锚点**：有 `span` 偏移时先校验覆盖文本与引文一致，再绘制；不一致回退引文搜索；无偏移时**只绘制唯一匹配**，重复引文不再错标第一处，并在状态栏提示“N 条未定位”
- **T3 单文档复用**：同一篇论文的翻页/缩放/缩略图共用一次 PDF 解析（字节指纹缓存），关闭论文时销毁；诊断面板可见 `documentLoad` 次数
- **T6 降低界面噪声**：阅读模式隐藏口号/桥接卡片/调试日志，诊断折叠到正文底部；摘要/标签/高亮列表默认收起（顶部「笔记 ▾」展开）；翻页统一到页脚（顶部只留页码+缩放+搜索）；PDF 链接框改为**悬停/聚焦才显色**
- T2 缺图问题与 T7 组件重构按计划自身门禁保持“待样本/延后”（见 `docs/12` 第六节与 `docs/13` 基线）

### Fixed（专注阅读链接框错位 / 顶栏滚走，2026-11-24）
- **链接框错位根因**：打开论文时初始页渲染与「续读页」渲染并发，后完成的第 1 页渲染把 `pageLinks` 覆盖成第 1 页的链接（DOI/ScienceDirect 等宽框），于是第 2/3 页出现错位蓝色框、点击会打开第 1 页的 DOI。改为 `renderReady` 门控：初始页渲染完成前不触发续读渲染，渲染串行，链接与页面始终一致
- 关闭论文时清理 `pageLinks / thumbs / renderReady`，避免下一篇残留
- 专注模式顶部标题栏改为**吸顶**（sticky）：长页向下读时「退出专注阅读 / 问 AI」始终可见
- 专注模式下打开缩略图/聊天等宽度变化只重排当前页，**不再把阅读位置重置到页顶**；只有真正翻页才回到新页顶部

### Added（页面缩略图侧栏 + PDF 内部链接跳转，2026-11-24）
- **页面缩略图侧栏**：点击页码「第 x / N 页 ▾」（普通模式顶部/专注模式页脚）展开右侧页面列表：每页缩略图 + 页码，当前页高亮描边，点任意缩略图直接跳页；缩略图按 8 页一批渐进渲染（150px 宽 JPEG），打开/关闭不阻塞阅读
- **恢复 PDF 内置目录链接**：读取 pdf.js 的 Link 注解，在页面上覆盖浅蓝可点击区域（内部跳转显示「跳到第 N 页」、外部 URL 打开浏览器）；第 2 页 Contents 的条目点击可跳转到对应章节页（实测 `Introduction → 第 3 页`）
- 侧栏与聊天面板共存：打开缩略图时 PDF 自动缩窄让位；专注阅读模式下同样可用
- 修复 pdf.js 6 无 `viewport.convertToViewportRectangle` 导致的 `翻页失败`（改用 viewport 变换矩阵手动换算）

### Added（专注阅读全屏模式，2026-11-24）
- 点「专注阅读」后阅读区变为**覆盖整个工作台面板的沉浸视图**（保留 Harness 侧栏，便于随时退出）：只显示标题、退出专注阅读、问 AI，其余工具栏/摘要/标签/高亮列表/搜索/缩放按钮全部隐藏
- 选中文字仍弹出**高亮 / 翻译**浮条（层级高于专注层），问 AI 面板照常打开；聊天面板打开时 PDF 自动缩窄重排，不被遮挡
- 翻页移到底部：每页论文最下端渲染 `◀ 上一页 · 第 x / N 页 · 下一页 ▶`，翻页后自动回到新页顶部；退出专注恢复普通阅读全部按钮
- 专注层按工作台面板实测边界定位，**用 ResizeObserver 监听面板尺寸**：侧栏折叠/展开、窗口缩放时实时重排，不再在左侧露出页面内容

### Fixed（导入后打不开：PDF 未复制进 vault，2026-11-24）
- 根因：ingest 记录的 `record.pdfPath` 是**相对旧库**的路径（如 `Papers/<id>/paper.pdf`），`publishImportedPaper` 直接 `existsSync(它)` 失败，结果只写了笔记、PDF 没进 vault，打开时报「vault 中找不到论文 PDF」
- 修复：发布时优先使用 ingest 传入的**绝对源路径**（拖拽/文件选择器/路径导入共用），仅在源不存在时才退到 `record.pdfPath`（且要求是绝对路径）
- 自愈：新增 `ensureVaultPdf`，打开/翻页/预读/问 AI/生成摘要前若 vault 缺 PDF，会从旧库记录自动复制补齐；已损坏的 `nd-qin-towards-agentic` 真机验证自动补回 6.99MB PDF 并正常打开 79 页
- 测试 197 → **199 通过**（新增「源路径优先于相对 pdfPath」回归 + `ensureVaultPdf` 幂等）

### Added（M7 论文库与导入，2026-11-04）
- **三栏论文库**（替代原 vault 卡片 + 文本列表）：左侧智能集合（全部/待读/在读/已读/有摘要/有高亮）+ 标签云计数；中间可排序列表（标题/作者/年份/状态，按添加时间/标题/年份/状态/高亮数 + 升降序）；右侧详情（作者/年份/标签/摘要状态/高亮数/进度/笔记路径 + 打开阅读 / 在 Obsidian 打开）
- 数据来自 vault 派生：`library.page` RPC 读取所有笔记，统计 `## 高亮` 条数、摘要状态、`last_page` 进度、PDF 页数与文件大小；集合/搜索/排序在前端完成（500 篇内毫秒级）
- **导入**：拖拽 PDF 或「导入 PDF」文件选择器（多选）→ 前端读取字节 → `import.uploadStart/Chunk/Finish` 4MB 分块上传 → Host 落盘后 ingest + 发布到 vault；与原路径导入共用同一条入库管线，重复文件不覆盖
- 阅读区新增「← 论文库」返回按钮；打开论文时隐藏库列表（库/阅读切换）
- 实测：Electron 44.7.0 确认 `File.path` 不可用，改用 bytes 上传；新 RPC 全部注册（外部探测 401）；三栏库真机显示 6 篇 + 标签 + 详情 + 双击打开验证通过
- 测试 187 → **197 通过**（library 纯函数过滤/排序/计数 + UploadStore 分块校验）

### Docs（M7 论文库与导入重设计，2026-11-04）
- 新增 `docs/11-论文库与导入重设计.md`：参考 Zotero 三栏库（智能集合 / 可排序列表 / 详情面板）+ 导入重设计（拖拽 bytes 上传、DOI/arXiv、inbox 监视、路径兜底）
- 实测运行时 Electron 44.7.0 → `File.path` 不可用，方案改为 FileReader 读字节 + RPC 分块上传
- WBS 新增 M7.1–M7.6（约 28h，P0/P1 约 20h）；README 文档地图补 docs/11

### Added（M4 收尾 + M6 备份，2026-11-04）
- **摘要前置提示**（T4.4）：没有高亮时点「生成摘要」，状态栏提示「未划高亮，基于全文生成」，不阻断
- **笔记预览**（T4.5）：阅读区新增「笔记预览」，弹层只读显示当前 `<id>.md` 原文（frontmatter + 区块），确认写回内容无需切 Obsidian
- **一键备份**（T6.2）：`npm run backup:vault` 把 `<vault>/Research` 复制到 `<dataRoot>/backups/research-<时间戳>/`（无依赖、不删除任何东西）；真机备份 24 个文件 / 23.9 MB
- **回归证据**：187 测试通过、build 通过、外部探测 `POST /research-desk/ping` 返回 **401（通道已注册）**

### Changed（布局与死代码清理，2026-11-04）
- 对话面板打开时阅读区自动让出宽度（`margin-right: 428`），PDF 按新宽度重排，不再被面板盖住；面板宽度限制 `maxWidth: 40vw / minWidth: 320`
- 清除 v1 遗留 RPC 入口：`fivec.prefill` / `note.save` / `note.get`（UI 已无调用），Host gateway/接口同步收窄

### Verified（6 篇 vault 论文 dogfood，2026-11-04）
- Cloud-Edge（14 页）、Review 2022（24 页）、Cognitive 2025（22 页）、Data-Driven 2020（10 页）、How to Read（3 页，打开自动回到 `last_page: 2`）、2026-tong 中文（17 页）——全部可打开、预读、翻页正常；高亮恢复与搜索在多篇上复测通过

### Added（搜索逐处跳转，2026-11-04）
- **搜索命中改为逐处导航**：Host 返回每页全部 occurrences（序号 + 片段），客户端 `◀ n/N ▶` 按出现顺序跳转，并用橙色只标当前一处（其余高亮保持黄色）；真机 Cloud-Edge 搜 `contrastive` → 11 处，第 2 处精确标在 Keywords 的「Customized contrastive learning」
- 测试 186 → **187 通过**（occurrences 顺序/上限）

### Removed（清理 v1 遗留 UI，2026-11-04）
- 阅读区删除「预填 5C（调模型）」「保存第一遍（落盘 + 推进状态）」按钮，以及 Correctness / Clarity / decision 三个手写输入框（v1 三遍精读遗留，v2 已不需要）
- 翻页工具栏改为可换行 + 按钮文字不折行（窄窗口下不再出现「上/一/页」两行）

### Verified（中文论文链路，2026-11-04）
- 中文论文 `2026-tong-p2a91f5`（17 页）验证通过：正常打开（无旋转问题）、中文划词选区精确、高亮落盘 `> 的锻造压力机（p.1） ^hl-01` + `<!-- span: 114-120 -->`、AI 摘要 5 段中文 + `[p.1][p.3]` 写入 `## 摘要`（`summary: ai`）

### Added（全文搜索 + 摘要 Markdown + dogfood 走查，2026-10-22）
- **阅读器全文搜索**（FR-READ-04）：搜索跑在已缓存的全文上下文上（无需重解析 PDF），返回每页命中次数 + 片段；工具栏 `搜索 / ◀ n/N ▶ / 状态`，跳页并用现有高亮机制描黄查询词。真机：Cloud-Edge 搜 `contrastive` → 5 处命中（第 1 页 3 次），跳页描黄正常
- **摘要卡片 Markdown 渲染**：摘要在阅读区按 Markdown 显示（加粗字段、引用块），与对话回答共用 `react-markdown`
- **dogfood 走查（第一轮）**：Cloud-Edge 完整走「打开 → 摘要 → 高亮恢复 → 全文搜索 → 问 AI」全通过；摩擦点见 journal（工具栏窄宽度换行、搜索未做页内逐处跳转）
- 测试 182 → **186 通过**（搜索 4 条）

### Added（回答 Markdown 渲染 + 阅读器缩放，2026-10-21）
- **对话回答 Markdown 渲染**：`react-markdown` + `remark-gfm`（成熟库，不自己写解析器），表格/加粗/列表/代码块正常显示；真机「用表格列出三个数据集准确率」渲染为真正的表格；页码引用按钮保留
- **阅读器缩放**：翻页栏新增 `− / 当前百分比 / + / 适配`，50%–300%，在「适配宽度」基础上叠加；真机 125% 生效（超出宽度出现横向滚动）
- 客户端 bundle 85KB → 470KB（Markdown 生态），桌面插件本地加载可接受

### Added（流式回答 + 标签状态写回，2026-10-21）
- **流式回答**：`chat.start` 建后台任务（Host 直接消费 `llm.stream`，逐块累积），客户端每 400ms `chat.poll` 拿当前文本并逐字刷新气泡；完成后统一做页码引用解析与校验。真机验证问答正常（引用 2 处、上下文 66890 字符）
- **摘要重生成确认**：`summary: edited` 时点「重新生成」先弹确认，避免覆盖手改内容
- **标签/阅读状态写回**（T4.3）：阅读区新增「标签 + 状态 + 保存元数据」；`note.meta.get/set` 直接改笔记 frontmatter `tags`/`status`，保存后刷新 vault 列表
- 测试 182 通过（新增流式/元数据 RPC 桩与 chat 流式辅助函数）

### Added（导入即入 vault + AI 摘要 + 续读页码，2026-10-21）
- **导入即写入 Obsidian**：`library.import` / `importFolder` 在入库后自动把 PDF 拷进 `<vault>/Research/Papers/<id>/` 并写笔记契约（幂等，已存在不覆盖）；前端导入后自动刷新 vault 列表
- **AI 摘要（M4）**：预读全文 → 生成「一句话/问题/方法/实验/贡献/局限」五段中文摘要，带 `[p.N]` 页码引用（超出真实页数的引用自动清洗）→ 写入笔记 `## 摘要`，frontmatter `summary: ai`
- **摘要卡片**：阅读区显示摘要与状态，支持「编辑 → 保存到笔记」（`summary: edited`）、「重新生成」
- **续读页码**：翻页时静默写入 frontmatter `last_page`，重开论文自动跳回上次页码
- 真机验证：Cloud-Edge 生成 1305 字符摘要并落盘；笔记 `summary: ai`
- 测试 177 → **182 通过**（vault publish 4 条、summary 6 条、RPC 2 条）

### Fixed（高亮锚定重复词，2026-10-21）
- 同一页出现重复词/短语时，高亮会命中「第一次出现」的位置（例如左右栏都有 `two-dimensional`）
- 修复：高亮时把**选区在文字层中的字符区间**写入笔记（`> 原文（p.1） ^hl-02` + `<!-- span: 1234-1256 -->`），渲染优先按区间画矩形，quote 仅在旧数据/引用时兜底
- 兼容：旧的高亮（无 span）仍可显示；但**重复词场景需删除后重新划一次**才会记录精确位置
- 测试 171 → **173**

### Fixed（字符级高亮与选区对齐，2026-10-21）
- **阅读器改用 pdf.js 官方 TextLayer**（Apache-2.0）：透明文字层由 pdf.js 精确排版，选区是浏览器原生 Range，不再依赖自算坐标 → 选中文字与原文严格重合
- **高亮改为字符级**：保存的高亮/引用通过 TextLayer 文本定位后用 `Range.getClientRects()` 画矩形，选区跨半行只染半行（真机验证：「Test-Time Adaptation for」只高亮这几个词，不再整行）
- 高亮存储格式不变（`> 原文（p.N） ^hl-NN`），旧高亮自动按新方式渲染
- 删除高亮真机验证通过（笔记中条目同步移除）

### Added（M2 高亮服务 + vault 阅读器，2026-10-21）
- **高亮服务**（`vault/highlight.ts`）：在笔记 `## 高亮` 区块读写 Obsidian blockquote + `^hl-NN` 块 ID；支持添加（幂等）、删除、列表；带批注行 `💡 我的想法：`
- **vault 论文阅读器**（`vault/reader.ts`）：直接读取 `<vault>/Research/Papers/<id>/<id>.pdf`，解析结果缓存到 `.research-desk/parse/<id>.json`；RPC `paper.open/page/pdfChunk` 优先走 vault（旧库论文仍可用）
- **RPC**：`highlight.list/add/remove`
- **vault 初始化降级**：vault 不可写时回落到 `<dataRoot>/VaultFallback`，插件仍能注册 RPC（修复偶发测试失败，测试改为隔离 vault 路径）
- 测试 156 → **163 通过**（高亮 5 条、vault 阅读器 2 条、RPC 4 条）

### Known issue
- 页面「打开」按钮在真机上无响应（Host 无 rpc-error，疑似前端异常静默）；下一轮先加全局错误栏定位，再完成高亮前端（选区浮条、恢复渲染、侧栏）

### Added（M3 AI 对话，2026-10-21）
- **全文预读**：打开论文即把 PDF 全文拆成分页上下文（`Research/.research-desk/context/<id>.json`，按 PDF mtime 失效）；面板显示「已读入全文 14 页 · 67k 字符 · 缓存新建/命中」
- **论文问答**：`chat.ask` 把全文 + 选中引用 + 最近 6 轮对话组装成 prompt，返回中文回答 + 页码引用；回答中 `[p.N]` 被解析并按真实页数校验
- **对话面板**：右侧固定面板，多轮消息、Enter 发送、清空、关闭；引用页码可点击跳回原文
- **选中引用**：面板打开时划词不再弹工具条，而是自动生成「引用 p.X：…」chip，随问题一起发送（符合 v2.1 交互）
- 测试 163 → **171 通过**（上下文构建/缓存、prompt 组装、引用解析、问答）

### Added（M2 高亮 UI，2026-10-21）
- **选中文本浮条**：普通阅读划词后浮出「高亮 / 翻译」两个按钮（不再自动翻译），符合 v2.1 交互定稿
- **高亮落地**：点「高亮」→ 写入笔记 `## 高亮`（`> 原文（p.N） ^hl-NN`）→ 页面立即黄色高亮 → 列表显示条数/页码/删除
- **高亮恢复**：重开论文或翻页往返后自动按原文重新描黄（真机验证通过）
- **打开论文自动滚动**到阅读区（修复「点了打开没反应」的真机误解）
- **诊断**：页面顶部全局错误栏 + 可展开调试日志（`window.onerror` / 未处理 Promise / 打开链路耗时）
- 163 测试保持全绿

### Added（M1 vault 数据层首版，2026-10-21）
- **vault 自动探测**：读 `%APPDATA%/obsidian/obsidian.json` 找当前打开的库；真机定位到 `<vault-path>`；支持手动改路径并持久化到 `<dataRoot>/settings.json`
- **Research/ 命名空间**：插件只写 `<vault>/Research/`（Papers + `.research-desk` 缓存），不碰用户其他笔记
- **笔记契约 v2**：frontmatter（schema 2 / tags / status / summary / pdf_path…）+ `## 摘要`、`## 高亮`、`## AI 摘录` 三个工具区块
- **幂等写回器**：只替换约定区块、保留用户自由内容、原子写、mtime 冲突自动重读
- **vault 扫描与库列表重建**：扫 `Research/Papers/*` 读 frontmatter；RPC `vault.get/set/scan/migrate`；页面新增 Obsidian vault 卡片（路径/来源/笔记数/更换路径/迁移按钮）
- **旧库迁移**：`Documents/ResearchDesk` → vault，保留旧笔记正文到 `## 旧笔记（迁移）`，状态映射（unread→待读、pass1_done→在读、internalized→已读），幂等跳过已迁移；真机迁移 **6 篇（新增 6、跳过 0、失败 0）**，6 个 PDF 一并复制
- 测试 135 → **156 通过**（vault 配置/模板/写回/扫描/迁移）

## [历史未发布 · 2026-10-20 · v2/v2.1 计划定稿]

### Changed（计划 v2.1：交互与 vault 位置细化，2026-10-20）
- **vault 决策**：不再新建 `Documents/ResearchVault`；自动探测 Obsidian 当前打开的库（`%APPDATA%/obsidian/obsidian.json` 的 `open` 项）。本机探测到 `<vault-path>`（已有 22 篇笔记），插件只写 `<vault>/Research/` 命名空间；探测失败回退 `Documents\Obsidian Vault`，可手动改
- **选区交互定稿**：普通阅读选中文本浮条只有「高亮 / 翻译」两个动作；「问 AI」为独立常驻按钮；对话面板打开时选中文本自动作为「引用 p.X：原文」chip 进入输入框（不自动发送）；先选中再点「问 AI」自动带入引用
- 高亮批注降为 P1（在右侧高亮 Tab 编辑），选区浮条不弹输入框
- 文档同步：`00`/`01`/`02`/`05`/`09`/`README`（FR-OBS-01/02、FR-HL-01/02、FR-CHAT-02/03、新增 FR-TRANS-01）

### Changed（计划 v2：范围重写，2026-10-20）
- **只保留核心主线**：导入归档 → 阅读高亮 → 随时问「已读全文」的 AI → 摘要 → Obsidian 沉淀
- 删除：三遍精读/5C 卡/人写门禁/段落中英对照/图表卡/计时刹车/自建知识库与图谱/悬停查词/术语表收入
- 新增文档与决策：`00-总规划.md` v2、`01-需求规格.md` v2（含 v1 废弃映射）、`02-架构设计.md` v2（Obsidian 契约 + 全文预读）、`05-路线图与WBS.md` v2（≈230h → ≈70–85h）、`09-范围变更-v2.md`、ADR-0007（Obsidian 数据层）、ADR-0008（全文预读，先不做 RAG）
- 数据层改为 **Obsidian vault（Markdown + YAML）**；已有 PDF 解析/元数据/分类/阅读器/离线词典/引用绑定器继续复用
- 本节只改计划，不涉及代码；实施从 M1（vault 数据层）开始

## [历史未发布 · 2026-10-20 · 第 14 轮译文留白]

### Changed（第 14 轮：译文放进页面空白区）
- 译文面板不再跟随鼠标浮动：解析时用文字行框计算**每页上/下/左/右留白**，选中后按「就近空白区」放置（左/右留白需 ≥120px，上/下留白需 ≥60px），四边都太窄才回退紧凑浮层
- 面板内容**克制为「词性 + 翻译」**，仅保留一个 × 关闭；去掉「重译/查术语」按钮与原文摘要
- 几何计算抽成纯函数 `pageMarginRegions` / `placePanelInMargin`，新增 3 条单测（135 测试全绿）

## [历史未发布 · 2026-10-20 · 第 13 轮阅读体验与查词成本]

### Fixed / Added（第 13 轮：阅读体验与查词成本）
- **选区高亮不贴合原文**：Host 记录的 `y` 是文字基线，overlay 盒改按 ascent 0.8 换算（此前整体偏上），高亮现在紧贴字形
- **译文固定顶端**：改为跟随选区的浮动卡片（重译/查术语/关闭，自动避开屏幕边缘），阅读到页面底部不再需要滚回顶部
- **单词也要调模型**：内置离线词典（ECDICT MIT，4 万词、2.09MB，构建时打进 `lib/resources`）；选中 1–3 个单词先查词典，命中即显示中文且**不调用模型**，句子才走 `translate.selection`
- **M1 冒烟区残留**：删除示例 PDF 演示区块，页面只保留桥接状态、论文库与阅读器
- 词典层接入顺序：个人 > 本文 > PHM 内容包 > 离线词典 > 模型；新增 4 条词典测试（132 全绿）

## [历史未发布 · 2026-10-20 · UI 反馈/专注阅读]

### Fixed（UI 反馈：滚动 / 阅读宽度 / 提交纪律）
- **主界面无法上下滚动**：面板根容器改为自带滚动（`height:100%` + `overflowY:auto`，内容区 `maxWidth:1600`），wheel/触控板可正常滚动
- **阅读区太窄**：PDF 按容器实测宽度自适应缩放（`(容器宽-4)/pageWidth`，0.5–2.4 倍），窗口 resize 自动重排；不再固定 1.15 倍
- **新增专注阅读**：阅读时一键隐藏论文库与冒烟区，PDF 占满窗口，可随时退出
- **流程**：新增强制「小步提交」规范——每完成一个可验证环节立即 commit，便于精确回滚（`docs/04-开发流程与规范.md` §2.1）

## [历史未发布 · 2026-10-20 · 第 12 轮真实反馈与语料]

### Fixed（第 12 轮：真实使用反馈 + 5 篇真实语料自查）
- **翻页**：阅读器新增「上一页 / 下一页 / 第 X / N 页」，任意页可读；PDF 字节改为 500KB 分块 RPC 拉取，修复大 PDF（10MB、14 页）打开无响应
- **选中即译**：拖选文字 250ms 后自动翻译（无需再点按钮），译文与术语提示即时显示
- **detached ArrayBuffer 崩溃**：pdf.js 会把传入 buffer 转移给 worker，chunk 内改为每次传副本，翻页不再报错
- **元数据清洗**：过滤 `Microsoft Word - …`、`Administrator` 等垃圾元数据；中文标题/作者布局回退；CJK 作者 id 用 `cn`；年份从 DOI 反推；标题首尾引号/星号清洗
- **批量导入**：「导入文件夹」一次扫描目录内全部 PDF，汇总「新增/重复/失败」
- 打开失败原因改为页面可见（此前静默）；Host 侧新增 `rpc-error` 诊断日志

### Verified（真实语料）
- 用户 5 篇语料（Elsevier / IEEE / 中文核心 / 中文期刊）：**解析质量全部 high、DOI 5/5 提取、4 篇新增入库（1 篇重复）**
- 真机验证：14 页英文论文翻页、选中即译为通顺中文；库内共 6 篇

## [历史未发布 · 2026-10-20 · 第 10 轮绑定器黄金集]

### Added（第 10 轮：绑定器黄金集）
- `tests/golden/binder-golden.test.ts`：真实论文上 **20 条逐字引用 + 5 条编造 + 3 条错页码** 的黄金集；结果 20/20 绑定、5/5 丢弃、3/3 标记页码不符，满足 SRS 的精确率/覆盖率门槛
- 测试总数 125 → **126**

## [历史未发布 · 2026-10-20 · 第 8 轮划词翻译/查术语]

### Added（M4 划词翻译与查术语，第 8 轮）
- 阅读器选区交互：拖选文本 → 画布上方出现「选中 / 划词翻译 / 查术语」操作条
- **划词翻译真机验证**：选中 "to Read a Paper" → 真实 DeepSeek 返回「如何阅读论文」，状态显示「新调用 · 术语 0 个」；术语一致性重试、按句切块、缓存键由单测覆盖
- 查术语：选中词 → 四级词典（个人 > 本文 > PHM 内容包 > 模型解释），显示来源层与一句话定义
- `note.save` 新增 `pass` 记录（起点时间/模型/prompt 版本），并修复 5C 保存时 category/stats/promptVersion 未落盘的问题

## [历史未发布 · 2026-10-20 · 第 7 轮 M3 首条切片]

### Added（M3 精读闭环首条纵向切片，第 7 轮）
- Host 服务层 `PaperService`：`paper.open`（缓存解析、PDF base64）、`fivec.prefill`、`note.save/get`、`translate.selection`、`lookup.term`、`library.update`
- RPC 端点：`paper.open` / `fivec.prefill` / `note.save` / `note.get` / `translate.selection` / `lookup.term` / `library.update`
- 页面「阅读」区块：打开 PDF → 预填 5C（调模型）→ 显示带页码可回链条目 → 人写 Correctness/Clarity/decision → 保存第一遍落盘并推进状态
- **真机验证**：真实 DeepSeek 返回 8 条 5C 候选，引用回验 8/8 通过（0 丢弃）；保存后 `paper.md`、`claims.json`（8 verified）、`readingState: pass1_done` 全部正确

## [历史未发布 · 2026-10-20 · 第 6 轮 M2 端到端]

### Added（M2 端到端，第 6 轮）
- 页面「论文库」区块：本地 PDF 路径输入 + 导入按钮 + 刷新 + 列表（标题·年份·标签·阅读状态），导入后自动刷新
- Crossref 标题匹配护栏 `titlesMatch`：Jaccard ≥0.85 且短标题 token 必须是长标题子集；否则回退 PDF 元数据
- 测试：122 → **125 个**，新增标题误匹配回归（真实场景：同主题不同论文）

### Fixed（M2 端到端）
- 修复仅按标题检索 Crossref 导致的**元数据误匹配**（"How to Read a Paper" 曾被写成另一篇 2016/2021 文章及其 DOI）；真实导入已产出 `Papers/nd-anon-how-read/{paper.md,paper.pdf}`，年份作者缺失时留空而不是编造

## [历史未发布 · 2026-10-20 · M0 立项基线]

### Added
- M0 立项基线文档：总规划、需求规格（SRS）、架构设计、开源复用矩阵、开发流程与规范、路线图与 WBS、测试与质量计划
- 架构决策记录 ADR-0001（DSH 插件形态）、ADR-0002（复用优先）、ADR-0003（数据形态）、ADR-0004（引用绑定器自研）、ADR-0005（PDF 阅读器直接封装 pdfjs-dist）
- 需求基线 v1.1：新增 FR-TRANS 划词翻译、FR-LOOK 一扫即查、FR-ARCH 归档分类，均列为 P0
- 插件脚手架：Host 半（`connection.rpc` 通道 + 3 个端点 + 单测）、Client 半（`main` 页面 + `sidebar.panellist` 图标 + locale 字典）、esbuild 构建脚本、Biome/tsc/Vitest 工具链
- M1 进度：T1.1–T1.3、T1.5、T1.7 完成；T1.6 部分完成（选区高亮可视化验证）；T1.4 Host RPC 待重启复验
- PDF 解析器：页文本/行/段落/outline 抽取，真实论文集成测试（Keshav 3 页、Transformer 15 页双栏）
- 引用绑定器：逐字→归一化→词窗三级匹配、未绑定丢弃、页码不符标记
- 客户端 PDF chunk：pdf.js 6.4.299 构建期内联、worker 以 Blob URL 注入、透明文本层按行定位、划选映射字符区间
- ADR-0006：Host RPC 注册需静态 `inject = ['connection']`；Host 半更新必须重启 DSH；给出 405/401 通道探测法

## [历史未发布 · 2026-10-20 · M2 第 2 轮]

### Added
- 存储层 `LibraryStore`：frontmatter + zod 校验、原子写入、列表/详情/更新、DOI 与 sha1 去重、命名规则
- 入库流水线 `ingestPdfFile`：解析 → DOI 提取 → Crossref 元数据（可离线降级）→ 关键词分类 → 落盘 + 复制 PDF
- 元数据模块：DOI 归一化/提取、Crossref work/search 解析、JATS 清理、PDF 兜底合并
- 分类模块：9 类 PHM 受控词表 + 关键词分类（含重叠词去重）+ 证据片段 + 低置信回退 `other`
- Host RPC 端点：`library.list` / `library.get` / `library.import`（替换 M1 的 `debug.samplePdf` 调试端点）
- 测试：78 个通过，新增 host 插件注册、存储、入库、元数据、分类、路径等 43 个用例

## [历史未发布 · 2026-10-20 · M3/M4 后端第 3 轮]

### Added
- LLM 端口 `LlmTextPort`：JSON 围栏/前后杂文本提取、括号平衡解析、格式错误自动重试一次
- 提示词模板与版本号（`fivec-v1` / `translate-v1` / `lookup-v1`），页码标记上下文、术语表注入
- 5C 预填 `prefillFiveC`：模型产候选 → 引用绑定器逐条回验 → 未绑定项丢弃并计数
- PHM 术语内容包：27 条中英术语（含前置知识建议）+ 版本号 + 文本命中提取
- 分层查词 `lookupTerm`：个人词典 > 本文术语表 > 领域内容包 > 模型解释（含失败降级）
- 划词翻译服务：术语一致性校验（不一致自动重试一次）、按句切块、缓存键（文本/上下文/术语表/提示词版本）
- 测试：78 → **112 个**，新增 LLM 端口、5C、查词、翻译、术语包等 34 个用例

## [历史未发布 · 2026-10-20 · M3 落盘第 4 轮]

### Added
- DSH LLM 生产适配器 `createDshLlmPort`：包装 `llm.stream`，合并 text-delta、忽略 reasoning、错误 finish 映射为 `ERR_MODEL_TIMEOUT`、空响应判失败
- 精读笔记服务 `saveReadingNotes`：生成 5C 卡正文（Category/Context/Contributions 带页码引用）、人写判断区、下一步；写 `claims.json`（含统计与 prompt 版本）；人写字段门禁与状态推进联动
- `LibraryStore` 新增 `getMarkdown` / `saveBody`，并修复**更新 frontmatter 时覆盖笔记正文**的缺陷（保存前回读正文）

### Changed
- 测试：112 → **122 个**，新增 LLM 适配器、笔记落盘/门禁等 10 个用例

## [历史未发布 · 2026-10-20 · M1 收尾第 5 轮]

### Fixed
- **Host RPC 通道注册成功**：运行时注入 `['connection','webServer']` 后 `extend({ webServer })` 再 `rpc.handle`；外部探测 405 → 401，页面显示「插件桥接正常」（ADR-0006 重写）
- **Host 更新无需重启 DSH**：`plugin_manager` 关闭/开启插件行即可重新 import（此前判断作废）
- **Host bundle 运行时依赖外置**：`zod`/`yaml`/`pdfjs-dist` 不再内联，消除 `Dynamic require of "process" is not supported`；Host bundle 1.0MB → 40KB
- 新增临时诊断日志 `<dataRoot>/.cache/host-diag.log`（`diagnostics.ts`），用于定位注入/注册问题

### Changed
- 产品形态由「独立桌面应用（Electron）」改为「DeepSeek Harness 插件（Host + Client）」
- 复用策略升级为工程铁律：社区有成熟开源件优先依赖/封装，自研需 ADR 说明
- 前端框架按实测锁定 **React 18.3.1**；PDF 渲染改用 `pdfjs-dist@6.4.299` 直接封装（ADR-0005）
- YAML 解析用 `yaml@2.9` 替代 3 年未更新的 `gray-matter`；引文只装 `@citation-js/core`+`plugin-bibtex/ris/doi`，避开 `citeproc` 的 CPAL/AGPL 许可

### Fixed
- 脚手架首版 `main`/`sidebar.panellist` 注册方式按 DSH 真实契约修正（嵌套 `slots.inject`、同 id、locale 字典注册、`inject()` 传 props）

### Removed
- 旧规划中的 Tauri vs Electron 取舍讨论
- Zotero / obsidian-local-rest-api 作为必需组件的设计
- genanki / Anki 间隔重复（用户明确不做）

## [0.0.0] - 2026-10-20
### Added
- 项目初始化：目录结构、规划文档、前序方案留档
