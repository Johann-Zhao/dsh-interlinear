# 2026-12-20 · 中英对照译文页混显修复（docs/23 P0 第一批、P0 第二批、P1）验收记录

本轮按 [docs/23](../23-中英对照译文页混显定位与改进方案.md) 实施。没有调用真实模型；Fast-RUA 旧缓存按原文哈希校验后直接复用，未改旧 v2 缓存文件。

## 1. 实施内容

### P0 第一批 · 整页可读兜底

- `translation-page.ts`：新增 `positionTranslationsWithReport`，返回 `{ boxes, report }`；`positionTranslations` 保留原数组接口。报告按源块 / 单元 ID 记录 `role / hasTranslation / outcome / boxId / path / reason / reasons / segments`，`counts` 给出 expected / placed / failed / retained / missing。`path` 为 `direct | structured | region`；失败原因区分 `text-layer-not-ready / text-missing / text-ambiguous / glyph-mismatch / rotated / line-spacing / column-jump / glyph-alignment / graphics-overlap / erasure-incomplete / bounds-outside / unverified / off-page / box-collision / fit-failed`。
- `pdf/entry.ts`：显示/翻译定位分离。`locateTranslationBlock` 保留给原文高亮/搜索，仍为快速路径；翻译使用 `locateTranslationDetailed(overlay, text, { page, blockIds })`，返回 `path / primary / structured / fallback / segments`。`isTranslationAreaSafe`、`locateTranslationDetailed` 与 `TranslationInk` 共用 `TRANSLATION_PAINT_PADDING = 0.35`，校验实际会绘制的擦除条（含 0.35 px 外扩）。
- `translation-state.ts`：新增纯函数 `analyzeTranslationPage` 作为整页唯一决策：左右对照、中文单页、工具栏与页脚共用。规则：
  - 缓存未返回：`loading` 占位（pending 时含 token 估算），失败 `error`；
  - 跳过（参考文献 / 已是中文 / 无可译文字）或单页“临时查看原页”：显示原页并说明原因；
  - 有译文但 `report` 尚未量出（文字层未就绪/首次加载/重排中）：连续中文；未完成批次在缺位显示“待译”；
  - 任一已译且应译单元 `failed`，或还有 `pending/refresh` 单元：连续中文；原位排版失败标“已切换为连续译文”与原因计数（如 `行距过大 ×1`）；
  - 全部应译单元 `placed` 且无待译：`in-place`；
  - 缺失 ID 去重；同一 ID 既有旧译文又在 `missing*` 中标为“沿用旧译文，待更新”；
  - `pinnedContinuous`：读者在连续视图滚动/按键/触摸或选中中文后保持连续模式，不再跳回原位。
- `translation-reading.tsx`：从 `PageTranslationDialog` 抽出连续阅读正文组件 `ContinuousTranslation` 并复用同一套高亮渲染。按标题/正文/列表/图注角色排版；旧整块保持整段，不按字数硬切；旧的缺失段落显示“待译”。内层 `overflowY:auto`、`tabIndex=0`，页高与页码锚点不变，最后一行可达；`scrollMemory` 按论文:页保持单页↔双页切换时的当前段落位置。头部提供“重试原位排版”（只重算，不调模型）、“重试缺失段”（只在失败时出现）、“定位原图 / 临时查看原页”、“打开完整译文”。
- `index.tsx`：新增 `translationReports` 状态与 ref；`computeTranslationBoxes` 改用详细定位并校验论文、渲染代次、比例、译文对象，迟到结果丢弃。右侧底图仅 `in-place/original` 显示；`continuous/loading/error` 时隐藏英文译文底图。中文单页在连续/加载状态隐藏英文页；原位态沿用 canvas+ink。普通阅读→对照时为缺少 `collectGraphics` 的已渲染页补渲染一次（`hasTranslationGraphics`），并先撤掉旧布局改显示连续中文。焦点阅读时翻译工具条 `position: sticky`，其状态徽标与页脚同源。选中连续中文触发 pin；`highlight` 的中文锚点、原位/连续选区映射共用单元 ID。

### P0 第二批 · 旧大块原位恢复

- `shared/translation-structure.ts`：纯结构分析：加权字号中位数、双栏判定、按左边缘多数值确定栏左界、常规行间隙、标题候选（允许编号末尾带点；排除小数、引用编号、缩进列表项；大小一致时要求标题间距）、可靠段界（前一行是标题、句末+段前留白、首行缩进、字号/栏切换、连字符续行不拆）。
- `locateTranslationDetailed`：仅当原文唯一匹配、文字片段完整、失败原因严格为 `line-spacing` 且 `blockIds.length===1` 时，按 `page.lines` 把块切成结构段，逐段跑原行距/对齐校验与真实字形擦除条，仅在所有段成功且合并后整块安全检查通过时返回 `path:'structured'`。不全局放宽 1.95；标题→正文的 2.04–2.15 间距由结构边界解决。旧块仍整段使用缓存中文，标题无法可靠分离时保持整块样式。
- `translation-fallback.ts`：新 `selectFallbackRuns`。解析行矩形只作为候选区域（`sourceLineBoxes`），在区域内按顺序消费真实 TextLayer 字形 run；归一化拼接必须严格等于送译片段，前缀不符/不相关字形混入拒绝；区域内目标出现多次判 `ambiguous`；旋转字拒绝；命中片段可用时只擦实际命中的 run，过滤图注只匹配送译片段。旧 `sourceBlockGeometry` 保留兼容旧调用/测试。
- 字号下限：`MIN_BODY_FONT_RATIO = 0.8`，正文/列表试排的 `layoutTranslationText` 新可选 `minSize`，low = max(preferred×0.55, minSize)；达不到时返回 `fit-failed` → 连续译文。标题/图注不套用此下限。

### P1 · 新译文按结构排版、旧缓存渐进兼容

- Host `shared/translation-structure.ts`：`segmentTranslationBlock` 把过滤后的块切成稳定单元：每个章节标题独立；自然段按常规行距中位数+段前留白+句末+缩进拆开；不拆连字符续行；过滤后文本与原块不同的（如裁剪过的表格图注）退回一个如实的整段单元。
- `shared/translate.ts`：新增可选 `TranslatedUnit { id, parentId, start, end, role, zh?, sourceText? }`、`missingUnitIds`、`segmentationVersion`；`TranslatedPage.blocks` 仍按父块合并生成兼容旧调用。
- `host/translate/paper.ts`：
  - 新译文写入 `translations/paper-translate-v3/<id>.json`（`promptVersion=paper-translate-v3`、`segmentationVersion=translation-units-v1`）；旧 v2 整块缓存仍在原路径读取/续译，v1 旧版复用逻辑保留；`paper-translate-v2` 及 v1 文件不被改写；
  - `filterPageBlocks` 跳过重复页眉/页脚并返回 `skipped[{id,reason}]`（running-header / author-affiliation / front-matter / figure-or-table-label / non-prose），避免把误过滤正文计作完成；
  - 批量请求沿用原 `[[bN]]` JSON 协议；新 `PAPER_TRANSLATE_UNIT_SYSTEM` 提示逐单元翻译；每个返回 ID 校验非空；`blockBudget` 按单元计；局部失败只补缺失单元；
  - 强制重译旧 v2 完整缓存时，只要还有单元未就绪就继续返回旧整块 `blocks` + `missingBlockIds`（不返回 `units`）；全部子段齐全后一次切到 `units` 合并结果；不会把旧译文复制给多个子单元；v3 中间态落盘可续译；
  - 同一页不同参考文献变体共享正文单元（按稳定单元 ID）；`getTranslationSummary(..., { includeReferences })` 对含参考文献页面按 `hasReferences + includeReferences` 判完成，纯正文页共享；`translate.get` RPC 与 `host/index.ts` 透传该选项。
- 客户端 `translation-background.ts`：`translate.get` 带当前 `includeReferences`；进度按缺失单元数判断，允许“首批只有单元译文、尚无完整父块”的中间态继续，不误报错误。
- 客户端 `translation-page.ts` / `translation-state.ts`：`translated.units` 存在时逐单元定位、复用字号布局、统计与渲染；每个标题独立加粗、正文按自然段缩进、列表/图注各自角色；单元 ID 用于框 ID、选区/高亮、可见性与待译统计；`parentId` 保留到 `PositionedTranslation`/阅读单元/选区框，旧的中文高亮锚点（zhBlockId 指向父块）仍可匹配子单元里的精确中文引文。
- `translation-background.ts` / `index.tsx`（前台循环）：进度不再依赖 `blocks.length > 0`，结构分批首个只有标题单元也能继续；`missingUnitIds` 计剩余段；其他提示（`沿用旧译文，待更新`）。

## 2. 验证证据

### 2.1 自动检查

- `npm run check`（typecheck + biome lint + vitest）：**70 个测试文件通过、2 个 manual 跳过；718 项通过、3 项跳过**（实施前基线 59 项：6 个翻译/layout 文件）。
- `npm run build`：`lib/index.js 347.4 KB`、`lib/client.js 906.0 KB`、`lib/client.pdf.js 2821.3 KB`。
- 新增：`translation-structure.test.ts` 11 条（匿名双栏坐标、1.94/1.96 行距边界、2.04–2.15 标题间隙结构分段、小数/列表/页眉页脚、真实字形备用定位、旋转/不相关/重复拒绝、80% 字号下限条件）；`translation-state.test.ts` 9 条（loading/error/原页原因/连续兜底/待译去重/沿用旧译文/连续锁定/单元状态/选区与旧父块锚点）；`paper-translate.test.ts` 15→18 条（v3 单元与缓存分离、v2 完整旧块在强制刷新期间保持显示到全部子段就绪、部分单元缺失）；`translation-background.test.ts` 5→7 条（摘要变体透传、单元进度不误报）。`reader-layout` 的几何期望补 `sourceFontSize: 12`。

### 2.2 真实浏览器回放（无界面 Chrome + 真实 pdf.js/TextLayer + 真实系统字体）

在本机 Fast-RUA 第 3 页上执行真实 `renderPage(..., { collectGraphics:true })` → `positionTranslationsWithReport` → `analyzeTranslationPage`，每种页宽从空布局开始，另以首轮 accepted boxes 作为 `previous` 验证 810→1296 复用已接受断行。脚本/结果在本轮临时目录 `.tmp/p0-harness/`（不入库）。

- **旧 v2 整块缓存，零模型调用**：页宽 648 / 810 / 972 / 1296 CSS px 全部 `counts {expected:6, placed:6, failed:0, retained:1, missing:0}`、`mode=in-place`。p3-b0 重复页眉记为 `header:retained`；b29 图注 direct、b30 续句 direct、b31 列表 direct、b32 structured×4（标题2+段落2）、b33 direct、b34 structured×2（标题+段落）。正文/图注字号约为源字号 97.9%（≥80% 下限），如 810 px：b32/b33/b34 为 12.92px / 源 13.18px。四张叠加截图人工查看：原有英文正文全部被中文墨迹/白底覆盖，图 2 图表、页眉、页码保留，无跨栏误擦。
- **缩放复用**：810→1296 的 6 个旧块 `sameLines=true`，字号按几何等比缩放（例如 b32 12.92→20.65px）。
- **旧缓存异常态**：删去 b31 译文并列入 missing → `continuous / 还有 1 段待译`、其余 5 块仍 placed；b29+b31 列为 missing 且旧块仍在 → `pending=[b29,b31] / stale=[b29,b31]`，状态“还有 2 段待译（沿用旧译文，待更新）”；把 b32 中文重复 12 倍制造容纳失败 → `continuous / 已切换为连续译文 / 可读字号下容纳不足 ×1`，其余 5 块仍 placed，`reasons={primary:'line-spacing'}`。
- **P1 结构数据（12 单元）**：用 Host `translatePaperPage` + 假 LLM 生成真实 v3 缓存（逐单元中文由旧整块中文按结构边界拆分后回填，仅用于版式验证，不代表新模型翻译质量）。四宽度全部 `counts {expected:12, placed:12, failed:0}`、`mode=in-place`；4 个独立标题单元（`2. 相关工作`、`2.1. 机器人使用智能体`、`2.2. 基于 SFT 与 RL 的智能体后训练`、`3. 方法`）`heading=true`、加粗、各自独立框；5 个段内正文单元独立成框、正文首行缩进在空间允许时生效，紧框自动回退无缩进；图注 b29 两行、列表 b31、续句 b30 全部保留。810→1296 复用断行 `sameLines=true`。
- **P1 异常态**：删掉 `p3-b33-u1.zh` 并列入 missingUnitIds → `continuous / 还有 1 段待译 / pending=[p3-b33-u1] / placed=11`；两个单元列入 missingUnitIds 仍保留旧 zh → `stale=[p3-b32-u2,p3-b34-u1]`；把 `p3-b32-u2` 中文放大制造 fit-failed → `continuous / 已切换为连续译文 / 可读字号下容纳不足 ×1 / placed=11`。

## 3. 未完成 / 如实边界

- 本轮未调用真实模型翻译新论文，也未重新打开 DSH 桌面插件做人工点击复看（仅使用真实 pdf.js + 真实字体的无界面 Chrome 回放与单测/构建）。P1 的逐单元中文在回放中由旧整块中文拆分回填，用于验证版式，不等同于新提示词的真实翻译质量。
- 连续译文视图**未嵌入安全裁剪的图表位图**：按方案“其他情况给出原页定位”，当前一律提供“定位原图 / 临时查看原页 / 左页始终保留完整原文”；安全裁图嵌入待后续实现。
- 浏览器回放覆盖了 layout/decision/单元状态与旧缓存兼容的核心路径，但不是完整 React 应用的端到端交互自动化：未自动验证连续视图的内层滚动到底、键盘 PgDn、焦点工具条 sticky、词级选区保存后重开等真实 DOM 行为（逻辑已接入并通过类型/构建，仍建议在桌面插件里按验收表人工复看）。
- 未增加运行期功能开关；“回退”按方案靠关闭结构重试/丢弃 v3 缓存即可（旧 v2/v1 与论文、笔记、高亮数据未改）。新增的 `paper-translate-v3` 文件与旧 v2 并存，删除 v3 目录即可恢复旧整块显示。
