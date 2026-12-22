# 27 · 开源保版 PDF 翻译：源码级实证与 Research Desk 接入选型

> 2026-12-22 晚 · 对用户澄清的回应与 [docs/26](26-全仓代码审计与稳定化整改执行清单.md) 的修订。
>
> **用户约束更新**：中文翻译**不要求逐字原位叠排**；但页内各部分内容（标题、作者、摘要、正文、图注）以及图片、表格、公式的布局要与英文原页**大致一致**。仅给一个没有图的纯中文文本流不满足这个要求。
>
> 本题取代 docs/26 §0.1/§3.2 中“Route A 只排右栏自然流、图只占位”的单一推荐。docs/26 里的 P0 缺陷、清理边界、验收与流程仍有效。
>
> 证据约定：本轮所有安装、克隆、模型、输出均隔离在 `.tmp/oss-eval/`，未改产品源码/配置/用户论文或译文缓存。原始源码级报告：`01-pdfmathtranslate.md`、`02-babeldoc.md`、`03-permissive-layout.md`、`04-adapters.md`。下面只保留决策相关内容；实测采用假译文/桩模型时只证明流程/几何，**不是翻译质量或真实速度承诺**。

---

## 1. 这次真正回答了什么

上一轮说“参考开源”只停在原则层；本轮做了四件事：

1. **拆到源码**：核对 PDFMathTranslate、PDFMathTranslate-next、BabelDOC 的真实版本分叉、布局/分段/排版/公式规则、以及哪些只是上游文档宣称而非源码事实。
2. **在本机实际跑**：在独立 venv 跑通了经典 `pdf2zh` 的 `--ultrafast`、BabelDOC 0.8.2 的解析/保真 PDF 生成、Docling 2.159.1 对两篇真实论文的转换，并用 pdfplumber 做轻量几何基线。
3. **找到已经做成 DSH 插件的前人实现**：读了 `dsh-pdf-translator`、`dsh-pdf-paper-translator`、`zotero-pdf2zh` 等的真实代码，而不只从论文名推测。
4. **收敛为可落地的两条路线**：成熟整页 PDF 输出（效果直接，但 AGPL/重依赖，只能是外部可选工具，不能偷渡进 Research Desk 包）；以及许可允许的自研路线（复用宽松算法与数据结构、先统一块模型，再渐进近似保版）。

---

## 2. 隔离实测：哪些是真跑出来的

| 试验 | 真实动作 | 结果/数字 | 能说明什么、不能说明什么 |
|---|---|---|---|
| 经典 PDFMathTranslate 上游 `--ultrafast`（GitHub HEAD `30a29ef`，非 PyPI 1.7.9） | 独立 venv（系统已有 torch/fitz 等）+ `pdf-inspector 1.27.2` 等，假 Ollama 返回中文占位，3 页 Keshav | CLI 墙钟 5.94 s；内部 total **2.824 s**；39 个段落请求；mono 9,098,971 B/3 页；dual 9,165,196 B/6 页（原/译交替）。字体 `SourceHanSerifCN-Regular.ttf` 14,047,768 B；不下载约 75.3 MB 的 DocLayout ONNX | 证明已有原生文本时可快速跳过 ONNX/OCR 跑完整输出。假译文布局暴露压叠/英文残留，说明“每段按原锚点重画”对译文增长不稳；**不能判断真实模型译文观感，也不能把 classic 当最终引擎** |
| BabelDOC 0.8.2（PyPI，独立 venv） | `--only-parse-generate-pdf` 对 Keshav，重定向 HOME/缓存，生成 mono；随后尝试 `--openai` 接本地 mock | 解析生成成功：约 **3.31 s**、RSS 约 884 MB；资产缓存约 341 MB（字体 265.8 MB + 模型 75.3 MB）；产物仍是原英文文本。接 mock 的尝试未命中断点，31 段 tokens=0，**未完成真实 BabelDOC 翻译实测** | 证明包能装、Rust 解析/字体资源可跑；不能把 parse-only 当保版翻译效果，也不能用本次 mock 失败判上游不可用 |
| Docling 2.159.1（隔离 venv，真实跑通） | Keshav 全 3 页；Attention p1–5、p6–9；开启图/页图输出、TableFormer ACCURATE | 冷跑含镜像下载 **96.69 s**；热缓存离线总 **20.26 s**（转换 13.75 s）；部署 venv 413.2 MiB（复用系统 torch）+ HF 模型缓存 505.5 MiB；RSS 约 1.0–1.9 GB。Keshav 字符覆盖约 99.8%，但**页顶标题/作者被排到左栏正文后面**（body 第17/59块）。Attention 检测到3 Picture（Figure 2拆两子图）、3 Table；复杂 Table 3 重复/错格；所有 formula 仅 bbox、文本为空 | 能装、能出语义标签/bbox/图/表，不代表可直接当译文顺序。顺序必须几何纠正；公式没有自动 LaTeX；复杂表不可信，只能原位裁图。适合可选解析器/研究，不宜首日硬接主链 |
| pdfplumber 0.11.11 轻量基线 | 同一环境装包，Keshav | **0.174 s** 出 55 个拟块（title 1、paragraph 26、heading 12、list_item 16），标题顺序正确；需 `x_tolerance=1.0` 否则单词粘连；Attention p6/p8 表未检出，公式无语义 | 证明纯几何也可形成可读块骨架，但没 ML 语义，不能硬编码 gutter/容差；适合做 MIT oracle 或移植思路，不新增产品 Python 运行时 |
| 核对现成 DSH/Zotero 方案 | 克隆/解包真实 npm 包与源码，读许可证/入口/输出 | 见 §4；未安装到用户 profile，未调用真实模型，未实装共装 | 功能与许可事实可核实；真实稳定性/画面仍应装后验收 |

### 2.1 最容易引用错的三个上游事实

- 说“PDFMathTranslate-next 是完整独立新实现”不准确：PyPI `pdf2zh-next 2.10.2` 只是约 155 KB 的编排壳，实际解析/段落/公式/排版委托 **BabelDOC 0.7.1**（含 `_rust_il.pyd`）。`--ultrafast` 只在 **Byaidu/PDFMathTranslate classic 上游 HEAD**，不在 next；PyPI `pdf2zh==1.7.9` 又是旧 classic 包，没该开关。
- 引用上游 AI 生成的技术文档说“BabelDOC 逐级降低行距到1.4”不稳妥：实际 v0.7.1 Rust `p2_stages/src/stages/typesetting.rs` 是固定 CJK `skip≈1.5`/其他1.3，配合逐段试排、字号缩放步进、受控扩框与文档级尺度上限。必须用跑出来的行为和源码规格，不把宣传文字当规格。
- BabelDOC 的公式保护主要是**原字形/曲线/Form 组 + 数学字体/字符/角标启发式 + 占位符保留**，不是 OCR 生成 LaTeX；表格 ML 路径在 pin 版本中甚至已退役/为空壳。它“保公式图表位置”主要是原样保留，不是理解公式/重排复杂表。新版文档、旧版 wheel、Zotero fork 的 monkey patch 要分开。

---

## 3. 成熟整页保版引擎到底怎么做到“大致同布局”

以已核实的 BabelDOC 0.7.1 Rust 核心为主（不是建议复制其 AGPL 代码）：

1. **抽取与布局**：解析 PDF 为字符/线/图/字体/绘制指令中间表示；原生文本与可选 ONNX DocLayout 分类，公式/图/表/图注/正文分别处理；DOCX 等另论。
2. **段落**：主要按 PDF 字符内容流与 layout region 边界建段，再按目录点线、bullet、可选短行等拆段，重叠几何做有限修正；不是按视觉 y 重新排序任意重排文章。跨栏一般被切开；只有 LLM-only 局部上下文配对才可能把跨栏/跨页片段放同一提示，译文仍按段回填。
3. **翻译**：逐段/带优先级调度，按字符 token 计成本，短段/高 token 降权；图内/公式/受保护内容以占位或结构标签保护，响应校验后回填；缓存 SQLite。输出按请求阶段/进度流式。不是我们旧实现的“一页一次 RPC 等全好”。
4. **落版**：不是浏览器原位硬缩字号。真实做法是两遍：第一遍全文逐段找最优尺度，取加权众数上限保持整页文字大小一致；第二遍实际排。段落在原栏框里重排，CJK 行距约1.5、词边界、标点悬挂、CJK-Latin 间距；放不下以小步长缩字号；仍不行只在阈值以下向空白下方/右方**受控扩框**（到最近障碍前），最差仍可缩到很小或回退原文，源码存在 known failures。
5. **输出 PDF**：Rust/writer 生成新 PDF，原页图/公式/装饰尽可能保留；mono 为同页重排译文；dual 默认可以是原译同页横向拼宽或交替页，**不是 Research Desk 的左右双 pane**。复杂公式/表格/字体仍有限制。

**启示**：成熟做法不是“在原图上补白条再写中文”那一点点逻辑，而是一整条“结构化 IR → 翻译调度 → 全局一致排版 → 新 PDF”。把这套硬塞进当前 `inline/layout.ts` 的 `[1,.95,.9]` 无法获得同等效果；要么把成熟引擎作为外部工具用，要么只借经核实的原则自研一个更简单的模型，不要宣称纯 TS 已能完全替代。

---

## 4. 现成可用方案：找到的已落地插件

| 方案 | 事实 | 现在能否直接用、优缺点 |
|---|---|---|
| [`csukingzq/dsh-pdf-translator`](https://github.com/csukingzq/dsh-pdf-translator) npm 1.2.1 | **真实活跃的第三方 DSH 社区插件**；文本 PDF 用 `pdf2zh-next 2.10.2 + BabelDOC 0.7.1` 出 mono/dual；扫描件可选 MinerU；有独立 Node 编排、Python 宿主、缓存/页选/进度/公式字体适配，不是薄壳。**自1.1.0起 AGPL-3.0-only**；旧0.8.0 MIT是已淘汰 OCR 路线，不能当现行许可 | 最成熟、完整；需准备约1GB隔离 Python 环境和自己的 OpenAI 兼容 base_url/model/key，论文文本发往该接口。**没有左右并排阅读界面**，只在主窗口浮动面板配置/看进度，结果给文件链接，需要自己打开 mono/dual PDF。适合作为独立外部工具，不可复制进 Research Desk |
| [`dsh-pdf-paper-translator`](https://www.npmjs.com/package/dsh-pdf-paper-translator) 0.1.11 | AGPL-3.0-only；子进程调本机 `pdf2zh_next` CLI，经随机 token 的 `127.0.0.1` OpenAI 兼容临时桥复用 **Harness 当前模型**；输出 mono/交替双语到下载目录，占用主面板 | **上手最省配置**：不用另买 key；但0.1.x较新、只隔页对照、不是 Research Desk 右栏；研究其桥接办法不等于获准复制其 AGPL 代码。适合作为现在就能试用的外部工具 |
| [`guaguastandup/zotero-pdf2zh`](https://github.com/guaguastandup/zotero-pdf2zh) v4.3.5 | AGPL；Zotero 配本地 Flask，pdf2zh-next+BabelDOC+PyMuPDF；维护/裁剪并排输出等经验最多；README宣称支持本地 Hy-MT3 离线路线（未实测） | 若用户以后用 Zotero，可优先考虑；DSH不直接集成，且 AGPL/模型体积/版本 monkey patch 风险 |
| `dsh-pdf-zh`(MIT)、`dsh-pdf-translate`(MIT)、`dsh-pdf-panel`(MIT) | 前者包装旧 pdf2zh 1.x + 手装 Python；中间者用 PyMuPDF 抹字重画文本框（有限、无公式、表可能并格，近4月未更新）；后者是纯右栏 pdf.js 阅读器先例 | 只借 UI/安装封装经验；运行时仍依赖 AGPL 引擎，能力远不如前两者，不建议作为主集成基础 |

**当前立即可走的使用办法（不改 Research Desk 代码、不替用户做安装/付费/配置决定）**：如果只是要尽快读懂整篇排版保真论文，可自行在 DSH 安装 `dsh-pdf-paper-translator` 试用现有模型（注意 AGPL/早期版本），或功能更全的 `dsh-pdf-translator` 并配置自己的模型接口；看其生成 mono/交替双语 PDF。**这是使用成熟组合，不是把 AGPL 塞入 Research Desk 仓库。**

---

## 5. 两条真正可执行的 Research Desk 路线

### 路线 I（效果优先，只做可选外部导出器；要 owner 明确放宽 AGPL 边界）

左原页不动；右栏显示**同一页由外部引擎生成的 mono 译文 PDF**（Chrome/PDF.js 直接渲染为矢量+文字，图片、表、公式按引擎输出保持原页布局）。这样比当前自研 CSS 原位叠字更符合“不原位但大致同布局”。

- 需要：外部 CLI 发现/用户自备安装；独立进程、临时 HOME/缓存重定向、取消/进度/超时；输出原子写入用户数据目录；按 paperId+原始PDF hash+页范围+提示词/模型/引擎版本缓存；失败保留旧结果；不把论文/密钥写日志。
- 许可：BabelDOC/pdf2zh-next/PyMuPDF 全 AGPL-3.0。**不复制代码/提示模板/权重，不把包或环境打进插件；即使用独立进程，是否构成组合/衍生需法律判断，工作区 docs/04、docs/26 目前直接禁止 AGPL 依赖。** 在 owner 未明确书面修订之前，这条只能作为用户自行使用的外部工具，不能写成已采用的产品依赖。
- 优点：成熟，不重造 PDF 排版；mono 与原页一对一，右栏可直接用现有 pdf.js；不要求自研 OCR/模型。
- 缺点：AGPL、约1GB+环境、PDF引擎/Rust/字体跨平台打包难、首次耗时/下载、实时页级渐进与右栏无缝交互仍需另做、表格/复杂公式不能保证语义。

### 路线 J（许可兼容的自研主线，推荐作为仓库内默认的下一阶段）

**借概念和宽松许可算法，重写我们缺的不是“更多 CSS”，而是“有语义的块 + 能放图/表的可读查看器”。** 它不冒充 BabelDOC 级保真 PDF，目标是右栏标题/段落/图表/公式**大致同序同位、可读、可回跳**。

```
统一 ReadingBlock[]（Host/共享层）
  id, paperId, page, kind(title/heading/paragraph/list/caption/figure/table/formula/footnote),
  sourceText, sourceRects(可选), readingOrder(已纠正), parentId/captionRefs, role
        │
        ├─ 左原文 PDF：仍唯一选择/高亮/链接/搜索的像素真相
        └─ 右「近似保版中文页」
             标题/作者区 → 摘要 → 分栏可读正文 → 原图/图注 → 简单表/复杂表原图 → 公式原图 → 脚注
             正文自然流、可增高；图/表按源块顺序与宽度档插入（不是只占位文字）
             点块回左页 sourceRects；公式/复杂表显示原页裁剪图，绝不输出空译文/错格文本
```

**先做（PoC-0，自由许可、无需新运行时）**：复用现有 pdf.js 几何产出 `ReadingBlock[]`，把右栏从像素 patch 改成块组件。Keshav 试验已证明纯几何可约0.2 s出55块且标题在前（pdfplumber oracle），但必须自研分栏/容差（不能抄 AGPL 的 classic 代码；pdfminer.six/pdfplumber MIT 只借规则）。先解决：
- 标题/作者/摘要/章节/正文/图注角色；中断双栏整行误合、指定独立栏；作者与页眉页脚不送译。
- 原图保留：用现有 pdf.js canvas 按 sourceRects 重绘裁剪图或整页区域；无需信任本机图片绝对路径。图注与图成组。
- 复用 BabelDOC **思想**做改进排版计划（新 TS 实现，不复制 Rust/常量表/注释）：整页先试排取正文众数字号上限；放不下按受控步进降/扩；CJK 行高/行首禁则/中英间距；不能只缩 [.9] 或静默叠字回退。公式/数字/变量保护成原图占位（不送模型）。
- 验收基线：Keshav 第一页块顺序 `title→作者→摘要→左栏正文→右栏正文…`，标题不再在摘要后；Attention p3 Figure1、p4 双子图合并 Figure2、p6/p8 简单表可显示原图/表；p9复杂表及公式永不误排成正文；页面无重叠英文。做不到就明示“此块保留原文/未排版”，绝不假装保版。

**后做（PoC-1，可选增强，不默认捆绑）**：Docling 2.159.1 做 Host 可选本地 sidecar/批量预处理，输出语义 labels、bbox、Picture crop、Table grid；适配器把 recursive groups→texts/pictures/tables 归一成同一 `ReadingBlock[]`；**必须几何纠正阅读顺序**（通栏/top band → 左栏 → 右栏），不能直接用原始 body 顺序；复杂表/公式回退原图。模型/权重/依赖许可证分层记录并 pin hash，首次模型下载约500MB、运行1–2GB内存需用户主动开启。Keshav 原始顺序 bug 是不通过的硬例；修复并经过10–20篇真实论文抽检之前不能设默认。

**不推荐路线 K：继续在现有原位白补丁叠字器上继续加 CSS 小修，或直接全量 port BabelDOC AGPL 代码。** 前者天花板已被几何/实测说明；后者许可与维护成本不可接受。

---

## 6. 把外部研究落到具体代码/规则（不是空泛借鉴）

| 借鉴来源 | 具体可吸收的东西 | 应落到我们哪里 | 不能做什么 |
|---|---|---|---|
| pdf.js 官方文字层/viewport | 原页坐标、选择/高亮几何、DPR/缩放分离；右面直接用已有 PDF.js 显示外部 mono PDF | 保留 `reader-zoom.ts`/`pdf/entry.ts` 稳定片段，替换 `bilingual-page.tsx` 右面渲染来源或新增 `TranslationPdfPane`（路线I）；原页继续唯一锚点 | 不能指望 pdf.js 自动做保版翻译；不把位图清晰度与 CSS 布局耦合 |
| pdfminer.six / pdfplumber（MIT） | 行/段/词聚类、bbox、字号、按栏再排序；需自适应 tolerance；PDF 0.174s轻量基线 | 新 TS `ReadingBlock` extractor/plots；测试 oracle 可离线用 Python，不新增产品运行时 | 不复制 `pdf2zh` wheel 里的改版（整包 AGPL）；不硬编码 gutter/容差；不把启发式说成语义模型 |
| Docling（MIT）+ heron/TableFormer 权重 | 语义 label、Pictures/bbox/caption、Tables/grid、递归 groups；可选 Host sidecar | `host/analysis/docling-adapter` + 新统一块契约 + 顺序纠正层；图用原PDF重渲染 | 不直接信 body 顺序（Keshav失败）；不输出空公式；不展示 Table3 错网格；不把绝对本地图片路径传浏览器；不把 MIT 外推为全部权重 MIT |
| BabelDOC / PDFMathTranslate（AGPL） | 只借已核实的**设计原则**：段落/公式保护 span、两遍全局尺度、CJK可读行距、最近障碍受控扩框、逐段渐进、缓存/版本隔离 | clean-room 新 TS `flow`/layout planner；测试阈值与真实排版行为自己测。路线I仅调用外部工具、不复制 | 不复制 Rust/Python 代码、正则库、提示模板、注释或常量表；不把 AGPL 引擎默认打包/自动安装；不把 `pdf2zh-next` 与 classic `--ultrafast` 成功/限制混写 |
| 现成 dsh 插件 | `dsh-pdf-paper-translator` 的“回环临时 OpenAI 桥复用 DSH 当前模型”工程思路；`dsh-pdf-translator` 的隔离环境/进度/缓存/公式保护经验；`dsh-pdf-panel` 的右栏PDF展示 | 仅研究架构，若走路线I自己写接口，不复制AGPL；给用户文档链接自行选择安装；输出语言/错误/超时/成本透明 | 不把第三方插件当官方组件/不复制代码、不自作主张安装或填写密钥、不把 mono/dual 当自动集成进我们UI |

---

## 7. 建议的下一步与停止条件

1. **今天可用**：向用户交付现有组合（`dsh-pdf-paper-translator` 或 `dsh-pdf-translator` + 生成文件）作为临时整篇方案；明确 AGPL/重依赖、独立工具、无 Research Desk 右栏。若用户愿意，下一步可由我协助安装/验收，但不写密钥不购买服务。
2. **Research Desk 产品内**：先路线 J 的 PoC-0——统一块数据 + 右栏标题/正文/原图/公式块可读视图。用真实 Keshav/Attention 断言标题顺序、图注组合、公式不送译、复杂表回原图；取代当前叠字默认。该路线无需 AGPL、无需新增 Python 依赖即可先做。
3. **效果/成本的晋级门**：若用户明确接受 AGPL 外部工具边界、主要目标是“下载 H 完整保版译文 PDF”，走路线 I（外部 CLI），不要花几周重造 BabelDOC。若严格要求许可友好、全部在插件里，接受 J 的轻量近似，不承诺完整公式/表格。门未过不混做两套。

**停止做**：不做纯文本无图的中文栏；不把只装好 Docling 就当翻译引擎；不把 classic 假译文跑通当质量验收；不把 AGPL 当“独立进程就没事”；不再在未定路线前改一大堆产品文件。

### 一句话

**GitHub 上确实有成熟解法，而且已经有人做成 DSH 插件：BabelDOC/PDFMathTranslate 负责把整篇 PDF 保版翻译；Docling/pdfplumber 提供可借鉴的版面结构。对 Research Desk，应先让用户可组合成熟外部引擎；仓库内默认走“统一块 + 带原图/公式图的近似保版右栏”的许可友好路线，不能继续靠原位叠字假装这件事已经解决。**
