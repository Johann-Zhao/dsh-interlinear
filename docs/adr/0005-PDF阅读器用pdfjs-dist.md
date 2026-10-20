# ADR-0005：PDF 阅读器直接封装 pdfjs-dist，不用 react-pdf

- 状态：已接受
- 日期：2026-10-20
- 相关：ADR-0002（复用优先）、需求 FR-READ-01/02、FR-TRANS-01、FR-EVID-01

## 背景（已核实事实）

1. **DSH 内置 React 18.3.1**（从 `dsh-web-frontend` shell 产物中查到 `18.3.1`；`dsh-mnemon` 的 peerDependencies 也是 `react ^18.2.0`）。
2. `react-pdf@11` 的 peerDependencies **只接受 React ^19**，不可用；`react-pdf@10.5` 支持 React 18，但锁定 `pdfjs-dist 5.4.296`。
3. 官方文档预览（`dsh-client-ui-sidebar-documentpreview`）用的是 `pdfjs-dist 6.3.289`，且**不提供「打开指定页」的对外 API**（PDF 为 `bytes-complete` 模式，不消费 `params.line`）。
4. 我们需要：文本层可选中、选区映射到 `(page, charRange, bbox)`、划词高亮、证据锚定位、页面转图喂视觉模型——这些都需要直接接触 pdf.js 的 `TextLayer`/`Util.transform`/`viewport`。

## 选项

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. `react-pdf@10.5`（React 18） | 组件现成，省约 300 行；text layer/annotation layer 内建 | 锁 pdfjs 5.4；pdf.js 实例被封装，坐标映射要绕；主版本绑定 React 18/19，升级路径受限 |
| B. **直接封装 `pdfjs-dist@6.4`** | 单一 pdf.js 版本（Client 渲染 + Host 抽文本 + 转图同版本）；完全控制文本层与坐标；与官方预览同主版本 | 需自己写渲染循环、缩放、翻页、文本层挂载（约 300–400 行） |
| C. `@recogito/pdf-annotator` | 自带 viewer + `quadPoints` 坐标，BSD-3 | 自带 viewer 与自绘冲突；无 React 包；体积大 |

## 决策

选 **B**，同时保留 A 作为预算超支时的降级方案（写进 M1 验收：若 T1.5/T1.6 超过 3 天未过，改用 `react-pdf@10.5` + 简化高亮）。

理由：
- 「复用」的核心是复用一个 54k★ 的 PDF 引擎（pdfjs-dist），而不是复用一层与 React 主版本绑定的封装；封装层带来的约束（版本锁定、无法直接拿 viewport）恰好卡在我们最核心的划词与证据锚上。
- 单一 pdfjs 版本让 Host 与 Client 的文本坐标语义一致，证据绑定器不需要做两套坐标换算。
- 未来接 `@recogito` 的 `quadPoints` 或换 `react-pdf` 都不会推翻业务层。

## 后果

- 需要自写：页面 canvas 渲染、缩放（50%–300%）、单页/连续模式、页码跳转、文本层挂载与选区分段、高亮层。
- 需要复用：`pdf.getOutline()` 目录树（不要自己解析书签）、`pdfjs-dist` 的 `TextLayer`/`Util.transform`、`@apache-annotator/dom` + `dom-anchor-text-quote` 做高亮位置持久化（缩放/重排后仍能复原）。
- 版本固定 `pdfjs-dist@6.4.299`（Apache-2.0，ESM-only → Host 侧用 ESM 构建，Node 端 `await import()`）。
