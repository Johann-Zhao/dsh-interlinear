# 翻译质量改造验收记录（2026-12-24）

## 范围与环境

- 基线分支：`fix/pdf-face-zoom-alignment`，先把上一轮未提交的 PDF 缩放/浮层对齐改动单独验证提交（`78514cf`），没有与翻译改造混合。
- 功能分支：`feat/professional-translation`。本记录只评价该分支上的实现和可重复检查，不把模拟模型输出当真实翻译质量。

## 已实现并自动验证

1. **按篇准备简报**：`preparePaperBrief` 通过 Host 已解析的 PDF 文本生成有界摘录，调用强翻译模型并做结构校验、原文词项 grounding、术语策略约束；按原文指纹、模型、提示版本缓存。并发同篇合并，失败负缓存五分钟且不写正式简报。无简报/解析不可用时页面仍可走通用专业规则。
2. **语境和术语进入实际请求**：整页每批带领域、该批命中的术语、所属小节标题和前后正文；客户端只发送纯文本，无坐标/字体。划词可选带 `paperId`，复用同一简报/账本；不再默认注入无关 PHM 术语。协议仍向后兼容。
3. **质量检查**：检查空译文、照抄、无中文；保护两位以上整数、小数、百分数和方括号引用；保护 `keep` 专名和 `strict` 指定译法。`preferred`、长度异常只警告。规则对可验证的表面事实负责，明确不声称能判断所有语义反转、遗漏或修饰范围。
4. **一次定点返修**：只把失败块与缺失数字/引用/术语信息送回，模型只做最小修改；首轮通过块保留。第二轮仍失败不进入通过缓存；连续/并发状态保持原有局部保存与重试行为。
5. **缓存和版本**：新命名空间 `paper-quality-v1`，CACHE_VERSION 3，条目保存 sourceHash、qualityKey、zh；qualityKey 只纳入模型/规则/简报和该原文命中的术语。单测实测换模型重新请求、改 harness 译法只重译命中该术语的一块；旧 `paper-layout-v1` 保留且不被读取/覆盖。划词缓存包含模型、简报和命中的术语。
6. **模型角色**：`resolveHostConfig` 默认 `model=deepseek-flash`、`translationModel=deepseek-v4-pro`；整页、划词和简报请求显式携带翻译模型。显式构造 gateway 但未给 translationModel 的旧测试走其传入 model，兼容。

## 自动检查结果

在 `<local-path>`：

- `npm run check`：通过。
  - TypeScript `tsc --noEmit` 通过。
  - Biome 无 error；有仓库既有 non-blocking warnings/infos；本轮触及文件已格式化。
  - Vitest：**69 测试文件通过 / 2 manual skipped；713 tests passed / 3 skipped**。
  - 新增 `translation-checks.test.ts`（8）、`translation-brief.test.ts`（5）、`translation-quality.test.ts`（8）；更新 translate、bilingual、RPC、host config 回归。
- `npm run build`：通过，`lib/index.js` 335.4 KB，`lib/client.js` 853.4 KB，`lib/client.pdf.js` 2821.2 KB。`lib/` 仍按仓库规则不入库。

## 未完成的真实质量验收（不能据上表宣称译文已更准）

- 尚未用真实模型跑三类论文的分层基线、术语核对点、费用/延迟统计或人工 MQM 标注。单测中的中文均为桩响应，只证明协议、检查、缓存和返修状态机。
- 尝试用独立 DSH headless 配置实测强模型时，该进程没有桌面登录态（`ACCOUNT_SIGN_IN_REQUIRED`）；默认 headless 也无可用 API key。没有读取/复制任何凭据。
- 尝试通过桌面授权做真实交互时，Computer Use 请求超时未获授权；按工具规则未重试，也未用脚本模拟 UI。故没有真实桌面点击、截图或实时模型输出记录。
- 因此 `deepseek-account` 路由上的 `deepseek-v4-pro` 是否对当前桌面身份实际可用、真实耗时/费用与译文质量仍是**待验证项**。若真实首译报告模型不可用，应改 Host `translationModel` 为实测可用的强模型或调查路由，不能悄悄回退后算出货。

## 已知边界

- 旧译文仍在磁盘但新引擎不会先把旧稿显示出来；已有论文首次打开会重新翻译当前请求页。
- 轻量警告目前只出现在返回值和划词状态/内部检查中，没有新增复杂的审校面板或术语管理 UI；这符合先提升初译和硬事实准确性的范围。
- 模型能力仍是上限。确定性规则不能替代更强模型、语境和人工抽检；若后续真实评测显示严重语义错误未降，不应继续堆叠通用自反思，而应换实测更强模型或改进术语/语境。
