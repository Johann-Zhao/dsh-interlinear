<div align="center">

<img src="icon.svg" width="72" height="72" alt="科研工作台图标">

# 科研工作台 · Research Desk

**把一篇论文真正读懂，而不是囤五十篇。**

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的本地优先论文阅读工作台。

[English](README.md) · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/许可证-MIT-2a9d8f.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.0--rc.1-2f6fed.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-3c873a.svg)](package.json)

</div>

![科研工作台双语阅读：左侧为英文原页，右侧为尽量保留版式的中文阅读页](docs/assets/readme/bilingual.webp)

> **关于截图：** 画面来自本仓库浏览器测试夹具中真实的 React 18 + PDF.js 界面，论文是为测试自撰的合成样张，RPC 回复为确定性模拟数据。截图里的译文和 AI 回答是演示文案，不是付费真实模型的运行结果。

科研工作台把一篇 PDF 变成一条能留下来的学习轨迹：Obsidian 笔记与归档 PDF、阅读进度、高亮、尽量保留版式的中文阅读页、带原文定位依据的摘要，以及一个可以就论文提问的 AI。论文和笔记始终是本地文件。

## 功能亮点

| | |
|---|---|
| **论文库** — 支持文件选择、拖拽、路径和文件夹导入；按阅读状态、标签、课题和笔记集中管理。 | ![科研工作台的筛选侧栏、论文列表与详情面板](docs/assets/readme/library.webp) |
| **专注阅读** — PDF.js 连续滚动、缩放、专注模式、缩略图、文内搜索、划词高亮和阅读进度续读。 | ![科研工作台阅读器与顶部工具栏](docs/assets/readme/reader.webp) |
| **中英对照** — 左侧原文、右侧中文阅读页；逐页渐进翻译、缓存、停止/重试与重译。 | ![科研工作台中英对照阅读界面](docs/assets/readme/bilingual.webp) |
| **问论文 AI** — 基于论文上下文流式回答，提供“讲解”和“原文依据”两种方式；证据卡通过原文页码定位引文。 | ![科研工作台 AI 侧栏回答关于论文的问题](docs/assets/readme/ai-assistant.webp) |

### 具体能力

- **导入与归档** — 解析 PDF 文本层，需要时经 Crossref 补全文献元数据，分类与去重后，把笔记和 PDF 一起发布到 `<vault>/Research/Papers/<id>/`。
- **论文库** — 工作清单（全部 / 在读 / 待读 / 已读 / 有摘要 / 有高亮）、课题关联、标签、搜索、排序、分页加载；右侧详情包含“笔记 / 高亮 / 属性”三个标签页。
- **阅读器** — 懒渲染连续滚动、带锚点的缩放预览、抓手平移、页面缩略图、文内搜索、原页高亮恢复，并从上次页码自动续读。
- **划词工具** — 高亮一段文字、在离线词典里查词/短语、翻译句子，或把选中内容发给 AI 面板。
- **中文对照页** — 保留原始英文页，同时把标题、正文、图注按阅读顺序重排为中文。图片、表格和独立公式以原 PDF 像素裁剪保留在相应位置。译文按页缓存、渐进返回；停止或失败时保留已接受的译文块。
- **论文问答** — 在阅读器停靠栏提问，以论文文本为上下文并保留最近几轮对话；“讲解”偏重通俗解释，“原文依据”会给出经原页文本定位的引文卡片。
- **结构化摘要** — 生成“一句话 / 问题 / 方法 / 实验 / 贡献 / 局限”六部分草稿，再决定是否写入；笔记为 Markdown + YAML，带自动备份与冲突保护。
- **Obsidian 友好** — 笔记和 PDF 在 Obsidian 中保持可读、可编辑；高亮使用普通 Markdown 块 ID，另可选安装 Bases 表格查看阅读进度与课题。详见 [Obsidian 集成说明（英文）](docs/OBSIDIAN.md)。

## 安装

### 环境要求

- **DeepSeek Harness 桌面版**，使用 `desktop` profile（已在 **0.4.0-rc.1** 上测试；支持范围 `>=0.4.0-rc.1 <0.5.0`）。
- 如果从源码构建或运行测试，需要 **Node.js 22+**。
- 要在 DSH 中配置 **DeepSeek 官方 API 密钥**（`deepseek-official` 提供方），供翻译、问答、摘要使用。凭据由 DSH profile 保存，科研工作台不会复制或打包密钥。
- **Obsidian** 对单纯试用阅读器不是必需的，但推荐用于归档与论文库工作流。插件只写入 `<vault>/Research/`。

### 从 GitHub 安装

科研工作台是一个 DSH **bundle**。仓库已包含预构建的 `lib/` 入口，因此从 GitHub 安装不需要额外授予构建脚本权限。

```sh
# 如果你的 DSH profile 不叫 desktop，请替换成实际名称。
dsh plugin --profile desktop add github:Johann-Zhao/research-desk
```

然后在 DSH 中打开 **Plugins（插件）**，确认 **Research Desk / 科研工作台** 已启用，再从侧栏打开它。如果 profile 原先已打开，请按提示重新加载或重启 DSH。

[GitHub Releases](https://github.com/Johann-Zhao/research-desk/releases) 也提供打包好的 tarball：

```sh
dsh plugin --profile desktop add ./dsh-research-desk-0.1.0.tgz
```

> 当前通过 GitHub 分发，尚未发布到 npm registry。

### 配置项

Host 插件行读取的配置：

| 键 | 默认值 | 作用 |
|---|---|---|
| `vaultPath` | 自动探测 Obsidian 当前库 | 显式指定 vault 路径；只写入 `<vault>/Research/`。 |
| `dataRoot` | `~/Documents/ResearchDesk` | 本地缓存、上传暂存、日志、自动备份；不是论文库本身。 |
| `model` | `deepseek-flash` | 问答、摘要、翻译简报、词典兜底使用的模型，经 DSH 的 `deepseek-official` 提供方调用。 |
| `translationModel` | `deepseek-flash` | 可选的独立翻译模型；省略时使用 `model`。 |

在 DSH 的插件行配置或 profile 层里设置，例如：

```yaml
- id: research-desk
  config:
    vaultPath: /path/to/your/ObsidianVault
    model: deepseek-flash
```

## 工作原理

```mermaid
flowchart LR
  subgraph DSH["DeepSeek Harness 桌面版"]
    UI["客户端界面<br/>React 18 · PDF.js"]
    HOST["Host 插件 · /research-desk RPC"]
    LLM["DSH LLM 端口<br/>deepseek-official"]
  end
  VAULT[("Obsidian 知识库<br/>Research/ 笔记与 PDF")]
  DATA[("本地 dataRoot<br/>缓存 · 上传 · 备份")]
  WEB["Crossref API<br/>仅文献元数据"]
  UI <-->|RPC| HOST
  HOST <--> VAULT
  HOST <--> DATA
  HOST <--> LLM
  HOST -.->|导入时查询元数据| WEB
```

- **Host**（`src/host/`）：负责文件访问、PDF 解析、Obsidian 笔记读写、论文库索引、翻译/问答/摘要编排，以及所有模型调用。
- **Client**（`src/client/`）：注册为 DSH 面板的 React 18 客户端插件。PDF 渲染代码（`lib/client.pdf.js`）懒加载，PDF.js worker 与 WASM 解码器全部随包本地提供。
- **存储**：按文件组织——知识库中是普通 Markdown 和 PDF；`dataRoot` 中是可丢弃的派生缓存、索引和自动备份，没有独立数据库，也不依赖云端账号。
- **模型访问**：委托给 DSH 的 LLM 服务；本仓库和构建产物不包含任何 API 密钥。

### 网络与隐私

- **会发送到外部：** 为翻译、问答、摘要和词典兜底，经 DSH 发送给所配置模型提供方的论文文本与提示词；导入 PDF 时按需向 Crossref 查询文献元数据。
- **保留在本机：** 知识库、笔记、PDF、缓存、备份、诊断日志，以及随包分发的离线词典（`resources/dict.json`，源自 MIT 许可的 ECDICT）。
- **不包含遥测或统计上报。** 诊断信息只在本地且需显式开启。漏洞报告与隐私说明见 [SECURITY.md](SECURITY.md)。

## 当前状态与限制

这是一个早期的 **0.1.0** 开源版本，请留意：

- **已验证环境：** Windows + DSH 桌面版 0.4.0-rc.1。尚未在其它 DSH 版本、Linux/macOS 桌面、不同 DPI 或真实 Obsidian 并发编辑下完整验收。
- **界面语言：** 界面目前以中文为主；英文 locale 覆盖插件元数据，完整界面尚未翻译。
- **模型质量：** 自动化检查基于确定性 mock 与浏览器夹具。真实模型下的翻译准确性、引文语义、费用、首 token 延迟与长论文性能**尚未做基准评测**。生成式回答与摘要应作为辅助，而不是已核验的学术结论。
- **“原文依据”只验证引文文本确实出现在对应页**，并不证明该引文支持模型结论；重要判断请回看原始 PDF。
- **中文对照页是近似保留版式**：图片/表格/公式保留为原页像素裁剪，正文重排；它不等同于 PDF 原样往返、OCR 流程、LaTeX 渲染器或句级语义对齐。没有文本层的扫描版 PDF 无法用于翻译和搜索。
- **本地优先、单用户。** 不提供同步服务、多人协作或移动端。二次分发前请阅读 MIT 许可证与第三方声明。

## 开发与验证

```sh
npm ci                       # 安装依赖（Node.js 22+）
npm run check                # TypeScript + Biome lint + Vitest 单测
npm run build                # 构建 Host / Client / PDF chunk 到 lib/
npm run test:browser         # 120 条无头浏览器真实组件回放（首次需安装 Chromium）
npm run verify:clean         # 克隆当前提交到临时目录，依次 npm ci、check、build、浏览器测试
```

新机器第一次运行浏览器测试前：

```sh
npx playwright install chromium
```

在 0.1.0 发布时，`npm run check` 覆盖 **132 个测试文件 / 1298 条测试**（其中 3 个文件 / 10 条按设计跳过），`npm run test:browser` 为 **120 条**真实浏览器回放。`lib/` 由 `npm run build` 生成；改动源码后请把重新构建的产物一并提交。开发流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，DSH 插件详情页文档见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。

### 仓库结构

```text
src/
  host/        DSH Host 插件：RPC、知识库、PDF 阅读器、翻译、模型调用
  client/      React 18 客户端界面：论文库、阅读器、对照页、问答、设置
  shared/      RPC 协议、论文库/笔记类型、版本常量
tests/
  unit/        Vitest 单测（132 个文件，1298 条）
  integration/ Host/gateway 集成测试
  browser/     Playwright + 真实 React/PDF.js 夹具（120 条回放）
  helpers/     自生成合成 PDF 等测试工具
scripts/       build、洁净克隆验证、vault 备份/恢复、词典构建
docs/          DSH 插件详情文档、截图、Obsidian 集成与示例
locale/        DSH 插件元数据（英文 / 简体中文）
lib/           预构建的 DSH bundle 产物（Host、Client、PDF chunk）
```

## 参与贡献 · 安全 · 许可证

- 欢迎贡献，请先读 [CONTRIBUTING.md](CONTRIBUTING.md)；大改动建议先开 Issue 讨论。
- 安全或隐私问题请通过 [GitHub 私密漏洞报告](https://github.com/Johann-Zhao/research-desk/security/advisories/new) 提交，不要公开提 Issue。详见 [SECURITY.md](SECURITY.md)。
- **许可证：** [MIT](LICENSE) © 2026 Johann-Zhao。
- 第三方组件与资源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。科研工作台是社区项目，不是 DeepSeek 官方产品。

<div align="center"><sub>为认真读论文而做。请让原文一直可查。</sub></div>
