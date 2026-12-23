# 2026-12-23 · 公式原图保真、中英选区问 AI、中文字号与选区高亮的实现与验收

对应方案：[docs/29](../29-公式原图保真与双语划词改进方案.md)。基线 `7d6a1b3`；本轮没有修改用户论文、现有译文缓存或 Obsidian 笔记。

## 1. 交付摘要

| 用户反馈 | 本轮结果 |
|---|---|
| 中文翻译里公式渲染错误 | 独立公式先整组识别，再作为**一张原页裁剪图**显示；分子/分母、上下标、求和、编号和多行公式不再被当正文翻成散字。Fast-RUA 第 5 页公式 (2)、(3) 均已实测 |
| 选中英文只有高亮/翻译，问 AI 要回首页 | 左页 PDF 选区浮条现在是「高亮 / 翻译 / 问 AI」；点击问 AI 打开原停靠栏，自动聚焦输入框。可直接回车提问，选中文本随 `quoteText/quotePage` 发出 |
| 中文字体偏大 | 中文正文从 16 px 降到 14 px（740 px 页宽），标题从 25 降到 23 px、节标题从 20 降到 18 px、图注从约 14.4 降到 13 px；仍保留尺寸层级、1.72 行高与宽度连续缩放 |
| 中文翻译上也能高亮、问 AI（可选） | 已实现。右页选中文显示「高亮 / 问 AI」；保存实际中文选区、中文块 id 及块内 UTF-16 偏移。高亮用 CSS Custom Highlight API 真正画在右页，支持取消、重译/缩放恢复；选中中文点问 AI 会把准确中文选区发给问答 |

## 2. 关键根因与实现边界

- **不是单纯字体或 CSS 问题。** 本机真实 Fast-RUA 第 5 页 PDF.js 抽取后，旧 `looksLikeFormula` 未识别公式 (2)，把它并入转译段落，还把分子 `1` 等拆成额外段落；公式 (3) 被截成两个正文块。纯文本丢失二维公式结构，普通 HTML 流无法可靠还原。
- 新 `client/bilingual/model.ts` 在段落成组前按字体/字号占比、数学关系符与运算符识别**视觉公式行**；带右端编号的行或上下有明显留白、非普通正文的行作为种子，再按几何与数学特征纳入相邻分式、上下限、编号和独立括号。表格/图形里的数学字符如随原图覆盖则不再重复成卡；正文行内公式的独立抽取片段不会因紧邻普通正文而被当成独立公式。
- 移除旧的 `looksLikeFormula` 文本回退，避免假阳性在改成原图渲染后变成孤立截图卡。`BILINGUAL_MODEL_VERSION = 'bilingual-page-v2'`；缓存仍以源文本哈希校验，受影响段落重新请求，旧缓存不改写。
- 右页公式用原页已渲染 canvas 裁图，不二次光栅化 PDF；无可用画布时明确显示「原公式见左页」，不退回破损文本。
- **未做** OCR/LaTeX 重建或 KaTeX 渲染；正文中夹带的零散行内公式仍按普通中文排版。公式识别是几何/排版启发式，未做整库准确率或真实模型质量评测。
- CSS Custom Highlight API 不支持的环境只降级为无持久底色；中文选区和问 AI 不依赖它。高亮不修改 React 文本节点。

开源检索与选型理由（包括可借鉴与不采用的方案）见 [docs/29 §3](../29-公式原图保真与双语划词改进方案.md)，本轮没有引入新依赖，也没有复制 AGPL 引擎代码。

## 3. 自动检查（最终工作树）

从仓库根运行：`npm run check -w @local/research-desk`、`npm run build -w @local/research-desk`。

| 检查 | 最终结果 |
|---|---|
| `npm run typecheck` | 通过，0 报错 |
| `npm run lint` | 通过，0 error；57 条历史 warnings / 136 infos（非零警告基线，未靠禁用规则消除） |
| Vitest | **66 个测试文件通过 / 2 个 manual 文件跳过；682 条通过 / 3 条跳过**（上一轮 665/3；新增 17 条） |
| 构建 | 通过：`lib/index.js 307.9 KB`、`lib/client.js 849.4 KB`、`lib/client.pdf.js 2820.8 KB` |

新增/扩展的定向用例：

- `bilingual-model.test.ts` +7：带编号的分子/分母合为一个区域；正文中的行内数学与独立抽取片段不误裁；紧贴正文的孤立公式片段不误裁；两行 sin/cos 与分离右括号合并；微缩图注/花括号标签不误裁；表内“公式样”单元格由原表图覆盖；真实 Fast-RUA 第 5 页公式 (2)/(3) 全区域、正文顺序与不含公式碎片。
- `bilingual-type-scale.test.ts` +2：560/740/920/1200 px 输出、层级、可读下限、非法宽度回退。
- `highlight-match.test.ts` +6：中文块 id/页/选区偏移命中；同英文块不同中文句不合并；同句不同位置区分；子串不等于整条高亮；旧条目无偏移时按精确文本回退；错块/非法偏移不通过。
- `vault-highlight.test.ts` +2：同源英文块的两个不同中文选区及子串分区可并存、重复写幂等、偏移往返；畸形/不完整偏移被拒绝且原笔记字节不变。`workspace-obsidian.test.ts` 往返断言扩展了 `zhBlockId/zhStart/zhEnd`。

## 4. 真实 React + 真实 PDF.js 浏览器实测

**方法。** 临时 `.tmp/bilingual-harness/`（gitignore，不入库）：esbuild 打包真实产品组件、真实 `pdfjs-dist` 与工作台 `Workbench`；React 18.3.1 + Chrome 无头（DPR=1，CDP）实际挂载。使用真实 Fast-RUA（只读私有论文，不入库）与入库公共 Attention、Keshav fixture；翻译/问答 RPC 为确定性占位返回，**不验证模型译文质量**。逐行 Range rect 检查不同块/图片不相交、不越界、画布非白像素；另截图目视核对。

### 4.1 公式、字级、中文选区绘制（`BilingualMirrorPage` 完整组件）

| 场景 | 实测结果 |
|---|---|
| Fast-RUA 第 5 页，740 px，mock 译文 | 19 个可译块完成、0 pending/0 failed；原公式 (2)、(3) 成为 **2 张** `formula` canvas：257×43 / 非白 1,840 px，201×42 / 非白 837 px；均 `data-cropped=1`。公式区域之间及与正文/图块几何无相交、无越界；右页正文不再含 `LSFT` 等碎片。截图见本地 `v2-fast-p5-740.png` |
| Fast-RUA 第 1 页，740 px | 中文标题 23 px、节标题 18 px、正文 14 px、图注 13 px，均通过各自可读下限；几何失败 0 |
| 公共 Attention 第 6 页（缩放/渲染边界复核） | 表头+表体保留为一张 463×101 原表图（非白 10,847 px），不再把表内复杂度公式重复成卡；两行 sin/cos 连同分离的右括号成为一张 200×44 `formula` canvas（非白 2,211 px）；几何失败 0。截图 `v2-attention-p6-740.png` |
| 中文选区偏移 | 同一译文块（87 字符）中选两处互不重叠文本：「操作智能体让模型能够借助」偏移 `3..15`、「把工具使用框架、监督微」偏移 `53..64`；DOM 原生 Selection 与块内偏移一致，且可携带正确页/块 id |
| 中文高亮绘制/并存 | 传入两条同源英文块的中文高亮 → CSS 全局高亮名 `rd-zh-highlights` 中存在 **2** 个原生 Range，文本分别为所选中文；`dataset.rdZhHighlights=2` |
| 取消/旧格式/迟到偏移 | 只保留第二条时剩 1；旧格式无偏移按完整精确中文绘制 1 条；偏移与当前译文不匹配的条目绘制 0 条（不错误地标到别的文字） |
| 缩放、重绘、重译 | 740→920 px 预览、落定重绘并恢复 740 px、强制重译本页后，均保持 2 条中文高亮与正确文本，控制台异常 0 |

截图 `v2-fast-p5-740.png` 目视：公式 (2) 的分式、求和上下限、log 下标、公式 (3) 的分式/上下标及编号均清晰完整；中文正文无破损公式行。

### 4.2 完整 Workbench 接线（不是只测纯函数）

临时 `.tmp/workbench-harness/` 用真实 `Workbench`、真实 PDF.js 与隔离 mock RPC 挂载；在 Chrome 中执行真实 DOM Selection、点击实际按钮、输入并按 Enter。RPC 记录在内存，PDF 字节来自真实 Fast-RUA 第 1 页；**不调用真实 LLM、不写入真实 vault、未启动第二个服务**。

| 流程 | 真实 DOM / RPC 观察 |
|---|---|
| 左页选英文 | PDF `.textLayer` 选区得到 `Fast-RUA: Post-Training a Re`；浮条动作精确为 **高亮、翻译、问 AI、×** |
| 英文点问 AI | 工具条关闭，AI 停靠栏打开；输入框为 `TEXTAREA` 且 `document.activeElement` 命中；输入问题按 Enter 后 `chat.start` 实际载荷 `quoteText:"Fast-RUA: Post-Training a Re"`、`quotePage:1`、问题文本正确。没有回首页或重新打开论文 |
| 右页选中文 | 真实 `[data-rd-zh="1"]` 文本节点选区 → 浮条动作精确为 **高亮、问 AI、×**（没有「翻译」），显示所选「机器人操作智能体」 |
| 中文点问 AI | 工具条关闭，AI 输入框自动聚焦；页面显示 `引用 p.1：机器人操作智能体`；按 Enter 后 `chat.start` 实际载荷 `quoteText:"机器人操作智能体"`、`quotePage:1`；没有误发英文整段或空引用 |
| 中文点高亮 | RPC `highlight.add` 载荷：`quote` 为对应英文块原文，`page:1`，`zhQuote:"工具调用"`、`zhBlockId:"p1-b0"`、`zhStart:19`、`zhEnd:23`，没有伪造 PDF `start/end`。笔记侧返回条目后，右页 `CSS.highlights` 中出现 1 个原生 Range，文本「工具调用」，`dataset.rdZhHighlights=1`；截图 `zh-highlighted-top.png` 可见淡黄色高亮 |
| 再选同一中文 | 浮条第一个按钮变为「取消高亮」，仍保留「问 AI」；点击后 `highlight.remove` 载荷 `highlightId:"hl-mock-1"`，右页原生高亮计数和 dataset 均回到 0 |
| 运行期错误 | 完整路径 `consoleErrors=0`，React exceptions=0；mock 流程共 0 次真实模型调用、0 次真实 vault 写入 |

证据：`.tmp/workbench-harness/out/run.log`、`workbench-report.json`、`zh-ask.json`、`pdf-ask.json`、`zh-highlighted-top.png`；组件证据 `.tmp/bilingual-harness/out/feature-report.json`、`feature-final.log`、上述截图。均为本地临时材料，不入库。

## 5. 明确未宣称

1. **没有真实模型质量/费用评测**：浏览器实测使用确定性中文占位与 mock RPC；真实模型对更短中文、公式/术语的翻译质量仍由原 Host prompt/模型决定，不能从本轮读数推断。
2. **没有重新启动/占用手上的真实 DSH 桌面会话**：完整 Workbench 交互已在隔离 Chrome + mock RPC 中对真实产品组件验证，不是在用户 Electron 桌面里操作真实笔记。构建产物已更新；DSH 若仍缓存旧 Client bundle，需要刷新页面或重载 DSH 后才加载新界面。
3. **公式覆盖是启发式而非论文级完整公式引擎**：实测和合成测试覆盖常见带编号独立公式、分式/上下标、多行 sin/cos、行内数学与表格保护；旋转公式、复杂矩阵/多列对齐、无文本层扫描页、数学字体缺字/OCR、论文自定义编号样式未保证。行内公式未恢复 LaTeX/真实上下标，也支持不了用户“选中中文公式图”的文字交互（图片内无字）。
4. **中文高亮依赖现代浏览器原生 API**：现代 Chromium/Electron 可用；缺失时选中文与问 AI 仍工作，但持久化底色降级。中文高亮只接受同一译文块内选区，跨块选区不保存为一条；完全相同的重复短词由新条目的块内偏移区分，旧条目无偏移时仍取首个匹配。
5. **高亮映射是块级近似**：中文选区在左页以对应原英文块为来源锚，不保证逐句语义对齐；高亮/摘要/问答的“定位到文本”仍是字符串定位，不是语义核验。
