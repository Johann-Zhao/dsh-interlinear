# 2026-12-21 · 旧 v2 缓存视图过滤 + 解析行优先定位（docs/24 后续 1+2）

按用户确认，本轮只完成上一轮提议中的 **1（旧缓存视图清理）+ 2（以解析行为准的定位）**；未做分块混合原位/保留英文交互，未改右页整页“全部应译块放好才原位”的策略。没有调用模型、没有改写旧 v2 缓存、没有改缓存版本/协议。

## 1. 旧 v2 缓存只读兼容视图

- `host/translate/paper.ts` 新增 `legacyCachedPageView(page, cached, includeReferences)`：每次读取完整 v2 缓存时用当前规则重算可译块，不持久化。被过滤掉的块记入 `TranslatedPage.retainedBlockIds`（新增可选字段，仅视图使用），并从 `missingBlockIds` 中去掉；缓存文件字节不变，离线读取仍零模型调用。`legacyTranslateCachedPage` 的缓存早返回、`translateCachedPage` 的完整旧块返回、v3 刷新期间的旧块 staleDisplay 都走该视图。
- **参考文献重判**：原 `looksLikeReferencePage` 只认 `[n]` 编号条目，因此 Fast-RUA 第 11–13 页（作者-年份/arXiv/URL 续页、没有 References 标题）被误当正文排版。现补充 author-year 续页识别：非空行中 `Surname, I.` 开头的行≥max(2,15%)且含年份/arXiv/DOI/URL/et al. 的行≥max(2,10%)。Fast-RUA 第 10–13 页现在全部识别为参考文献；`legacyCachedPageView` 按与 v3 相同条件（`looksLikeReferencePage` 或 `filterPageBlocks` 在 References 标题处切空且仅剩参考文献）返回 `skipped:'references'`、`hasReferences:true`，原页显示“参考文献，已跳过翻译”。仅当参考文献标题出现在页面中段时，标题前正文仍保留可译，不会被整页跳过。
- **过滤遗漏补齐**（同时作用于新 v3 的 `filterPageBlocks` 与旧缓存视图）：
  - 字号低于结构 `bodySize×0.68` 的非标题、非图注块归为 `figure-or-table-label`（Fast-RUA 中 chart label `GPT-astra 80.6%`、`(a) LIBERO RL Training`、旋转轴标题 `Tokens / response`）；
  - 贡献者/顾问名单行（`Contributors…`、`Advisor…`、`Core contribution…` 且无句末标点）归为 `non-prose`（第 9 页）；
  - 公式类文字：扩充 MATH 正则覆盖希腊字母/数学运算符；识别 `log/ln/exp/... (2)` 形式的公式编号；较短、含 `=`/`≈`/箭头/求和积分且无句末标点的数学片段归为 `non-prose`（第 5 页公式、第 8 页图内文字等）。
- Fast-RUA 实际旧缓存经 `legacyCachedPageView(..., includeReferences=false)` 后的保留原文块：p2 1（页眉）、p3 1（页眉）、p4 1（页眉）、p5 3（页眉 + `p5-b9` 公式 + `p5-b13` 公式）、p6 3（`p6-b5/b8/b11` 图表标签/坐标轴）、p7 0、p8 1（页眉）、p9 5（页眉 + `p9-b8/b10/b11/b12` 贡献者名单）、p10–p13 全页 `references`。状态栏在 `analysis.status` 中追加“ · 保留原文 N 块”，`TranslationPageAnalysis.retainedOriginalCount` 同步给出计数。

## 2. 解析行优先定位（不改安全阈值）

- `translation-layout.ts` 新增纯函数 `translationGeometryFromLineRects(lineRects, lineHeight, fontSize)`：当调用方已经知道每个解析行内的真实字形 run 时，直接以“每解析行内 run 的并集框”作为原始擦除条；行内宽词间距、公式、上下标不再触发 `column-jump`/`glyph-alignment`。行间仍严格检查：dy>1.95×lineHeight → `line-spacing`，dy≤0.42×lineHeight → `glyph-alignment`，首行过窄 → `glyph-alignment`，与首行共享宽度不足且非居中/左对齐 → `column-jump`。
- `translation-fallback.ts: selectFallbackRuns` 现在记录每个解析行选中的真实 run 下标分组，改用 `translationGeometryFromLineRects` 构造几何（不再对 chosen runs 重新按 dy/dx 自动聚类）；未选中的字形不参与并集。
- `pdf/entry.ts` 新增 `lineGeometryFromOwnedRuns`：当 direct 文本已完整匹配但 stream 自动几何失败（line-spacing/column-jump/glyph-alignment）时，仅把这份 `ownedRuns` 按其中心落入的解析行分组（不重新匹配额外字形；每颗 owned run 必须归属某行，否则 `unverified`），再走原有 `finalizeGeometry`/`inspectTranslationArea` 的 ownedRuns、图形、旋转、出界严格校验。正常 direct 成功、structured 标题分段、矩形碰撞/字形不完整等保护均未放宽。

## 3. 真实 Fast-RUA 旧 v2 缓存回放（零模型调用）

同一无界面 Chrome + 真实 pdf.js/TextLayer/系统字体、ReactDOM 18.3.1、`legacyCachedPageView` 生成客户端视图；每组从空布局开始。脚本/原始结果在 `.tmp/ui-harness/out/`（不入库）。表为 659×853 CSS px、DPR2：

| 页面 | 改前（上一轮） | 改后（本轮） | 保留原文 / 说明 |
|---:|---|---|---|
| 1 | 连续 31/32 | 连续 31/32 | 仍只有标题 `p1-b0` graphics-overlap，未放宽规则 |
| 2 | 原位 6/6 | 原位 6/6 | 页眉保留原文 1 |
| 3 | 原位 6/6 | 原位 6/6 | 页眉保留原文 1；图 2/页码保留 |
| 4 | 连续 7/10 | 连续 7/9 | 图内数学片段 `p4-b14` 被过滤；仍 `p4-b12` 图注 graphics-overlap、`p4-b15` erasure-incomplete |
| 5 | 连续 6/9 | **原位 7/7** | `p5-b11` 经 owned-run 行分组成；公式 b9/b13 保留原文 |
| 6 | 连续 5/9 | **原位 6/6** | `p6-b25` 经行分组成；3 个图表标签保留原文 |
| 7 | 原位 1/1 | 原位 1/1 | — |
| 8 | 连续 4/7 | 连续 5/6 | `p8-b9` 修复；`p8-b12` 图内公式片段过滤；仍 `p8-b10` 正文 graphics-overlap |
| 9 | 连续 7/11 | **原位 7/7** | `p9-b2` 修复；贡献者名单 b8/b10–b12 保留原文 |
| 10 | 原页 0/0 | 原页 0/0 | 参考文献 |
| 11 | 连续 0/2 | **原页 0/0** | 作者-年份参考文献续页，重判跳过 |
| 12 | 连续 4/10–6/10 | **原页 0/0** | 作者-年份参考文献续页，重判跳过 |
| 13 | 连续 0/2–1/2 | **原页 0/0** | 作者-年份参考文献续页，重判跳过 |

在 659/DPR2：整页连续从 **9 页降到 3 页**（p1、p4、p8），原位从 3 页增到 **6 页**（p2、p3、p5、p6、p7、p9），原页 4 页（p10–p13）。这是严格“整页全中文原位”口径；剩余 3 页均为确实与图形相交的标题/图注/正文块，未列入本轮范围（需要后来的混合原位、图注/标题专项或文字层重绘方案）。

### 全宽度 / DPR 矩阵

真实 React DOM 回放（实际 `TranslatedRightPage` + `ContinuousTranslation`/`TranslationInk`）：7 个宽度 × DPR1/2 ×13 页共 14 组 182 格，**全部可见性检查通过**（连续页 topDelta=0、交集=页高、首末可见、顶栏按钮命中、底图隐藏；原位页 ink 节点数=placed、底图可见；原页 0 ink）。DPR1/2 模式与成功块数相同：

| 页宽 px | 连续页 | 原位页 | 原页 | 模式：放置/应译 |
|---:|---:|---:|---:|---|
| 648 / 650 / 659 / 700 | 3 | 6 | 4 | 1C 31/32、2I 6/6、3I 6/6、4C 7/9、5I 7/7、6I 6/6、7I 1/1、8C 5/6、9I 7/7、10–13 O |
| 810 | 3 | 6 | 4 | 1I 32/32、2C 4/6（b5/b6 erasure-incomplete）、3I 6/6、4C 8/9、5I 7/7、6I 6/6、7I 1/1、8C 5/6、9I 7/7、10–13 O |
| 972 | 2 | 7 | 4 | 1I 32/32、2I 6/6、3I 6/6、4C 7/9、5I 7/7、6I 6/6、7I 1/1、8C 5/6、9I 7/7、10–13 O |
| 1296 | 2 | 7 | 4 | 1I 32/32、2I 6/6、3I 6/6、4C 8/9、5I 7/7、6I 6/6、7I 1/1、8C 5/6、9I 7/7、10–13 O |

逐页 DOM 结果 `ui-pages-step12-659-dpr2.json`、矩阵 `ui-matrix-step12-final.json`、扫描 `scan-step12.json` 在 `.tmp/ui-harness/out/`。第 6、9 页新原位截图转存为 [第 6 页 659px 原位](assets/2026-12-21-translation-page6-659-inplace.webp) 与 [第 9 页 659px 原位](assets/2026-12-21-translation-page9-659-inplace.webp)；截图为真实 pdf.js 文本层 + 真实 React DOM，但回放底图未复制源 canvas（图表/页眉只在真实应用中显示，水平仍以几何校验+旧截图为准）。人工查看 p6/p9 中文边缘无英文残影；旧 v2 整块译文带来的个别长段空白/行末孤立词仍是内容分块问题，本轮的过滤/定位不改变译文文本。

## 4. 自动检查与边界

- `npm run check` 全通过：**71 个测试文件通过 + 2 个 manual 跳过，737 项通过 + 3 项跳过**（上一轮 728；新增 9 条：`paper-translate` 18→24 覆盖 author-year 参考页、非正文过滤/旧缓存只读视图/中段 References 不整页跳过；`translation-structure` 11→12 覆盖宽间隙同解析行合并；`reader-layout` 18→19 覆盖 line-authoritative geometry；`translation-state` 14→15 覆盖保留原文状态展示）。`npm run build` 通过：`lib/index.js 350.2 KB`、`lib/client.js 914.9 KB`、`lib/client.pdf.js 2827.7 KB`（上一轮 347.4 / 914.5 / 2822.8 KB）。
- 未做：混合原位/保留英文点击查看、标题/图注/正文 graphics-overlap 专项（文字层重绘或混合界面）、真实 DSH 桌面点击与异步切换人工复核；本轮仍是组件级真实浏览器回放 + 单测/构建。未调用真实模型、未新建 v3、未写旧 v2 缓存。
