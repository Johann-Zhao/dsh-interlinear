# 2026-12-22 · 近似保版可读双语页验收记录

目标原话：**“中文翻译不一定要实现原位排版，但各部分内容以及图片的布局要与英文大致一致，同时保证可读性强，使用时不觉得卡顿。”**

## 1. 交付与提交

| 轮次 | Checkpoint | 内容 |
|---|---|---|
| 保存点 | `04e6fd3` | 把会话前已有的原位叠字实验、6 条旧测试、审计 docs/26–27 完整提交，未 reset 用户工作 |
| 0 规划 | `247cb0c` | [docs/28 实施计划](../28-保版中文对照改版实施计划.md)：目标拆解、架构取舍、验收数字、分轮提交 |
| 1 模型 | `a31b3a8` | 新 `client/bilingual/model.ts` + 初始11 条模型/真实 PDF 回归测试；逐栏成段、角色、图注、参考、裁图；Fast-RUA p8 又补左右双表支持与第 12 条合成回归（归入最后清理轮） |
| 2 协议 | `3dcb871` | Host `translate/inline.ts` 重写、`prompts.ts` 版本 `paper-layout-v1`、`client/bilingual/translation.ts`、10 条 Host/客户端渐进协议测试 |
| 3 组件 | `acc066d` | `client/bilingual/mirror-page.tsx`、`pdf/entry.ts` 新抽取入口、`index.tsx` 接线；右栏独立再排、裁剪原图/表、渐进状态、目标宽度布局 |
| 4 收尾 | 本记录所在提交 | 显式两栏/窄页线性化、表规则线/图注夹边修正、删除旧叠字实现与测试、README/CHANGELOG/本记录 |

## 2. 这版到底改变了什么

### 2.1 内容模型

- PDF.js 的每项水平 glyph 先按右栏起始位置聚集判双栏，再逐栏合行；左右同基线不再互相拼接。Fast-RUA 第 2 页之前被误并的正文现在分别留在左/右栏；标题、作者区、ABSTRACT、摘要两栏、章节标题均恢复顺序。
- 角色：`title / meta / heading / paragraph / caption / formula / figure / table`。首页标题最大独立行；标题前作者、单位、链接只作可读原文、不送译；运行页眉/页脚/页码剔除；小于正文约 0.78 倍的字形留给图内标签，不进翻译。
- 段落由同栏连续行组成；连字符 `Qwen3.8-27B`、`GPT-6` 不拆，普通段尾不保留 PDF 换行。公式/纯数据行保守保留原样，不因段内一个 `×` 拒绝整段（正文行不再按符号整段丢）。
- `Figure/Table N + 分隔符` 才是图注；`Table 1 summarizes…` 保持正文。Fast-RUA p8 同基线 `Table 1.` 与 `Table 2.` 分开，右栏题注续行只归右栏。
- `References/Bibliography/参考文献` 后段落标 `reference`；无标题续页用行首作者/编号密度识别（Fast-RUA p10–13）。默认不送译、右页按原英文列出；开开关后才进入同批流。不可靠的锚定规则宁可不识别，不冒把正文当参考。

### 2.2 右页版式

- 独立白底 `<article>`，宽度与左原页相同，中间 12 px，同一行高度取两者较大；右页比原页高时行与下一页顺延。右页本身可选中/复制中文，不改变左页的 PDF.js 文字层、高亮、引用、选择菜单。
- 正文 `clamp(16px, pageWidth × .021, 20px)`，1.72 行高，段后约 .82em；标题最小 25 px、节标题约 1.27×正文、图注≥14.4 px。白底深色文字，表题与正文层级独立。
- 双栏源页页宽≥620 px：按模型纠正后的阅读顺序，把原左栏块放左列、原右栏块放右列，显式 CSS Grid 两列，各自绝对不下溢；整宽图/宽题注/宽标题作为横跨锚点隔开上下组。普通 `column-count` 试排过，但会把右栏的表挤去右栏中部，已弃用。页宽<620 px：主动线性单栏（标题/正文不缩小），不迫使中文压成窄列。
- 原图/表：从该页已渲染的左页 canvas 按源矩形裁到右页独立 `<canvas>`；不改写左像素、不二次光栅化 PDF。普通图以图注上方相邻图形带聚合；表以题注下同栏宽度、扁平的矢量横线聚类，覆盖所有规则线间的行；图注夹边保证原英文题注不截进图。无图形边界时明确“原图/原表见左页”，不造图。
- 图片块是内容流的一等项（表在图注之后、图在图注之前）；不是浮在文本上的绝对定位框，因此不存在旧式文字/图形相交不变量。

### 2.3 渐进、缓存、性能

- Host 缓存从整篇一个文件升级为每论文每页 `<hash>-p<page>.json`（schema v2），按页串行、跨页独立；写入原子临时文件+rename，只存成功译文及源文本 SHA-256。尚未请求的后续批不写空洞。
- 客户端按阅读顺序每批≤6 块且约≤1600 源字符，每批到达即合并显示，不等整页；标题/首段优先。批内缺键只标失败不抹掉已有中文；再试只请求未完成块；传输/模型错误停止尚未开始的后续批；超时停止后续 Host 内部 batches。取消只在批间断点生效，已发 RPC 返回的可用结果保留。
- `force` 是比较本次操作前后的 token，一次「重译本页」的所有批带 `true`；结束后再缩放、滚动或重挂都不带 `force`，命中新缓存不重复收费。
- 文本抽取和模型/译文保存在论文级 memo 中，页面滚远临时卸载、缩放重建 React 都继续复用。译文状态在右页模型稳定后不再依赖像素 scale。
- 右栏不再调用第二遍 `renderPage`，不再生成完整英文背景副本、不重新提取文本；缩放只改 CSS 宽度与排版像素，图块从已有 canvas 重裁，目标任务不是重新解析整篇。

## 3. 自动检查（最终工作树）

命令从仓库根：`npm test -w @local/research-desk -- --reporter=dot`

- **65 个测试文件通过 / 2 个 manual 跳过；665 条通过 / 3 条跳过**（旧基线 64 文件通过、649 通过；删除旧原位6条，新增模型/协议22条：649−6+22=665）。
- `npm run -w @local/research-desk typecheck`：通过，0 报错。
- `npm run -w @local/research-desk build`：通过；生成 `lib/index.js 305.8 KB`、`lib/client.js 839.1 KB`、`lib/client.pdf.js 2812.5 KB`（旧 PDF chunk 去掉无字渲染后减小；主/宿主包含新实现）。
- `npm run -w @local/research-desk lint`：exit 0；remaining 56 warnings /136 infos 为历史模块风格债（入场前60 warnings），本轮新模块无 blocking error。
- 最终全量连跑中曾有一次既有 `host-plugin.test.ts` 的 Windows 临时目录清理竞态 `ENOTEMPTY`（与翻译断言无关）；原样重新运行即恢复 65/665 全绿。没有为它改产品代码或放宽断言；如果再次出现，应按临时清理竞态单独处理。
- 新定向测试：`tests/unit/bilingual-model.test.ts` 12条（7条合成：双栏/单栏/题注/过滤/参考文献/单图/左右双表；5条真实 PDF：Keshav p1、Attention p1、Fast-RUA p1 p2 p3 p11 中相应页面）；`tests/unit/bilingual-translation.test.ts` 10条（5条 Host：分页并发、按页缓存、一次性刷新、超时停止、部分返回；5条客户端：分批、渐进更新、保留旧稿只补缺失、失败停后续、取消未开始）。其中真实私有 PDF 测试 `existsSync` 本机可用，干净环境自动跳过，不新增未入库 fixture 强依赖；合成回归始终运行。

## 4. 真实 React + 真实 PDF.js 组件实测

**方法**：Vitest 的 fake LLM 不能证明 DOM 不重叠，因此另用被 `.gitignore` 忽略的临时 `.tmp/bilingual-harness/`：esbuild 打包**真实** `BilingualMirrorPage`、`renderPage`、`extractBilingualPage`、`translationGraphics`、pdfjs-dist 6；React 18.3.1 + react-dom/client 实际挂载；Chrome 无头（Windows，Chrome 可执行路径，DPR=1，视口2200×1500）通过 CDP 读取 DOM/Canvas/像素并截图。使用真实 Fast-RUA（仅本地只读，不复制）与入库公共 Keshav；mock `rpc` 延时返回**确定性中文占位译文**，只验证版式、裁图、时序，不评估真实翻译质量。私有截图/缓存不提交。

所有几何断言用 Range `getClientRects()` 的逐行矩形（不是分片元素的包围盒，避免把跨格多行误报为重叠），检查：左右同宽、+12px、右页≥左页、不越界；不同块的实际文本行互相不相交；文本行不与图/表 canvas 相交；中文标题≥25px、节标≥20px、正文≥16px、图注≥14.4px；art canvas 已绘制且有足够非白像素。

### 4.1 主回归读数（最后一次运行 `.tmp/bilingual-harness/out/report.json`）

| 场景 | 结果 |
|---|---|
| Fast-RUA p1，右页740px，慢 mock 180ms/批 | 2 栏；5 块全译；标题25px、节标20px、正文16px、图注14.4px；parentRenders=9、heightCalls=3 后稳定；800ms 再观察 **parentDelta=0 / heightDelta=0**，无旧 2.8 万次循环 |
| 同页首次抽取/翻译 | extracts=1、rpcCalls=2（页内分两批即显示）；图1实际 canvas 596×292，非白像素71,223；图块起 x=824，与左页右缘+12一致；无重叠/越界失败 |
| 缩放预览 740→920（不重画 PDF，不调模型） | 左/右都920px；右高1335px、行高1336；rpcDelta=0、extractDelta=0，5 块中文保持；>16px 正文19.32px；几何失败0 |
| 缩放预览→650px | 左右650；右高1167.8；正文仍16px，图注14.4；无几何失败/无模型调用 |
| 窄页→560px | `columns=1` 自动线性化，正文仍16px、标题25px、图注14.4px；无重叠，无模型调用（截图左侧旧光栅的拉伸由独立 harness 内联样式造成，不属产品 Workbench 证据；只以右页 DOM/几何为断言） |
| 再落定740并真实重新光栅化源页 | 源 revision 更新，右页 recrop 596×292、非白像素仍71,223；rpcDelta=0、extractDelta=0；中文不消失/不重排后空白 |
| 「重译本页」一次性 | 首次 rpcDelta=2、最后一次请求 force=true；成功全5块。随后 740→820 预览 rpcDelta=0（没有粘住 force）；下一场景仍可正常非强制缓存 |
| Fast-RUA p3（真实源） | 两栏；12 块全译；图2 crop canvas 599×144、非白像素30,422、源 rect约 `(51.09,54.19,495.47,118.90)`。修正跨基线 drawing box 后竖向裁到题注前，右页只出现原图本体一次，英文原题注不混入，中文题注紧随；失败0 |
| Fast-RUA p8（真实双表） | 映射后只11块可译（题注+正文，不再把表内几十个单元格当正文）；2张 table canvas：281×71（左栏，非白6,630）与252×127（右栏，非白8,366）；两者都起 y=219.1，与英文原页两表并列顶部一致；表题各归左右、不同中文块不少也不互并；无相交/越界 |
| Fast-RUA p11（参考文献续页无标题） | 默认识别全页 references，`hasReferences=true`、status.total=0、rpcCalls=0；右页原英文可读。打开开关后 rpcCalls=4（小批次渐进）→ 21/21 块已译；不混入正文 |
| Keshav p1（公共 fixture，真实源） | 两栏；30 块经多批全译；正文/标题度可读；无重叠、无越界；S.Keshav/单位/邮箱为原文作者区不送译。mock 译文为占位，不评估学术翻译质量 |
| 首屏主动超时失败（mock first RPC throw） | 只发1次请求，后续批未启动；status.phase=error、translated=0、failed=4、pending=1（尚未请求的第5块不算失败），DOM 4个 `failed` 标记、中文0；重试按钮存在，不显示假中文；几何失败0 |
| 点「重试未完成译文」 | 重新请求未完成块并全成功：累计 rpcCalls=3、translated=5/5、failed=0、DOM中文5、无几何失败 |
| 浏览器运行期错误 | 上述全流程 consoleExceptions/React warnings记录 **0** |

### 4.2 与旧审计问题的对应

| 旧问题 | 当前证据/边界 |
|---|---|
| onHeight 依赖新箭头导致更新深度循环 | 新组件高度 effect 只依赖稳定 `onHeight` 与 page；RO 只报向上取整后实际变化的高度；实测稳定后800ms增量为0，回调来自两/三次实际布局变化而非循环 |
| 缩放几何用旧光栅宽度，两页重叠/大缝 | 行宽、起点、内页盒统一用目标 width；测740→920→650→560→740 全宽左右匹配、+12、无越界；旧位图仅暂作拉伸，落定重裁。未在完整 Workbench 真机手势中复测锚点滚动，只测组件和父行盒子 |
| 缩放卸载右页→中文消失/英文闪回/重抽重调 | 组件实测缩放各步 zhBlocks保持、rpc/extract增量0；memoCache跨React卸载保留模型+译文；不再有右页整页英文副本/第二次PDF渲染。完整 Workbench 的 `rendered` 条件在 clearPageDom keepBitmap 下保持，代码审查支持；未做完整桌面冷启动手势统计 |
| 全有或全无整页请求 | 每页按小批请求，第一批返回即显示；假模型超时只发首批，成功批保留（Host 单测还覆盖部分成功+后续超时）；重试只补缺失 |
| force永久粘住/失败清空好译文/超时继续 | 客户端 token比较一次性；测试刷新后缩放0 RPC；applyFailure不删zh；Host signal.aborted后break未启动批。单测+组件实测 |
| 右页字号小/回退叠字/两栏交错 | 不再原位叠字或缩字回退。新正文/图注最小字号、无相叠由DOM实测；Fast-RUA p2–p3段落不跨栏；Keshav标题首块 |
| 交叉图注/表格混正文/参考文献开关无效 | 双表子模型单测+真实 p8 几何；p11 参考默认0 RPC、开启21块；p1–3图含正文外原像素且不夹带英文题注 |

## 5. 明确没有宣称/尚未覆盖

1. **真实模型译文质量未复测**：本轮没有配置/消耗新模型调用或重载正在承载当前会话的 DSH 桌面 Host。实际模型输出仍依赖原 `llm` 端口、新 `paper-layout-v1` 提示词（只改“独立排版/保块完整”，不增加结构/图请求）；组件用确定性占位中文，Host/模型交互用 fake LLM。视觉截图不能冒充真实译文学术质量或真实费用统计。
2. **完整 Workbench 真机没有重新走查**：工具栏在 `index.tsx` 已接线并通过类型/构建，但本轮视觉与交互证据来自真实 React/PDF.js 的镜像页组件和父行盒子 harness，不是整个 DSH 桌面。真实点击“中英对照”、滚动连续13页、侧栏挤压、冷首屏墙钟、真实磁盘缓存命中延迟没有本轮真机数据；请勿把组件数值当 SLA。
3. **图像/表格覆盖有限**：能处理的边界是有 PDF.js 图形/矢量记录、题注符合模式、表有足够规则线的常见论文图与简单/中等规则表。纯位图而没有图形记录、无框线表、跨页表、合并单元格深表、旋转/扫描图、图片内文字 OCR 均未保证；回退是原图见左、题注译，复杂表保留原英文位图而不是伪造中文表。公式只保守保留文本/图形，未做 LaTeX/OCR 或公式语义翻译。
4. **抽取启发式不是ML万能**：Fast-RUA p2/p8有些句子在页首跨页续段被独立成块；缩进行/项目符号的段落切分主要靠几何；未做真实全文人工逐段 BLEU/Completeness 评测。Keshav p1的30块包含列表/短元信息段落，块数不等于语义段数。
5. **交互延后项**：计划中提到的“点击右栏块滚动左页源框”、中文选句/持久高亮与问AI绑定本轮没有实现；左页原有选择/高亮/问AI未改。没有新增字号滑杆、背景色等按钮；窄页是自动线性化而不是另加模式按钮。
6. **Lint 历史债**：仍有56条历史 warnings/136 infos；不是“全仓零警告”。未恢复之前被截断的 CHANGELOG 全史，未清理本轮范围外旧库/备份安全等 docs/26 其他项。旧 `paper-inline-v1`、`paper-translate-v2/v3` 等用户文件不改写，可能留作只读回退。

## 6. 本地临时证据（不入库）

- `.tmp/bilingual-harness/out/report.json`：最终结构化组件断言与读数。
- `.tmp/bilingual-harness/out/fast-p1-740.png`、`fast-p3-740.png`、`fast-p8-740.png`、`fast-p11-740-references.png`、`fast-p1-920-preview.png`、`fast-p1-560-linear.png`、`fast-p1-failed.png`：均为上述 harness 截图，含私有论文页面/确定性占位中文，**仅供本机核对，不提交为产品译文截图**。
- `.tmp/rework/final-tests.out`、`final-lint.out`：最终全量测试/ lint 输出。
