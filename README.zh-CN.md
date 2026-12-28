<div align="center">

<img src="icon.svg" width="72" height="72" alt="科研工作台图标">

# 科研工作台 · Research Desk

**把一篇论文真正读懂，而不是囤五十篇。**

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的本地优先论文阅读工作台。

[English](README.md) · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2a9d8f.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.0--rc.1-2f6fed.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-3c873a.svg)](package.json)

</div>

![科研工作台在 DeepSeek Harness 桌面版中的中英对照阅读界面](docs/assets/readme/bilingual.webp)

> 本文截图全部来自本机 DeepSeek Harness 桌面版中运行的真实科研工作台界面，使用真实论文与真实翻译/问答结果；截图不包含 API Key。

科研工作台把一篇 PDF 变成一条能留下来的学习轨迹：导入论文、读原文、中英对照、划词高亮与翻译、向“读过这篇论文”的 AI 提问、生成结构化摘要，并把笔记和 PDF 一起保存到 Obsidian。论文和笔记始终是本地文件。

## 功能亮点

| | |
|---|---|
| **论文库** — 拖拽或选择 PDF 导入，按阅读状态、标签、课题集中管理；自动续读上次页码。 | ![科研工作台的筛选侧栏、论文列表与详情面板](docs/assets/readme/library.webp) |
| **专注阅读** — 连续滚动、缩放、专注模式、缩略图、文内搜索、划词高亮。 | ![科研工作台阅读器与顶部工具栏](docs/assets/readme/reader.webp) |
| **中英对照** — 左侧英文原页、右侧排版整齐的中文阅读页；图片、表格和独立公式保留原图；逐页翻译并缓存，可停止、重试或重译。 | ![科研工作台中英对照阅读界面](docs/assets/readme/bilingual.webp) |
| **问论文 AI** — 基于论文内容回答，支持“讲解”和“原文依据”两种方式；原文依据会逐条标出引文所在页码。 | ![科研工作台 AI 侧栏回答关于论文的问题](docs/assets/readme/ai-assistant.webp) |

- **划词工具**：选一段文字即可高亮、查离线词典、翻译句子，或直接问 AI。
- **结构化摘要**：一键生成“一句话 / 问题 / 方法 / 实验 / 贡献 / 局限”六部分草稿，确认后才写入笔记。
- **Obsidian 友好**：笔记是普通 Markdown + YAML，PDF 一起归档在 `<vault>/Research/Papers/<id>/`；可选安装 Bases 表格查看进度。详见 [Obsidian 集成说明](docs/OBSIDIAN.md)。
- **本地优先**：没有独立数据库、没有遥测；笔记和 PDF 随时可用 Obsidian 或其他编辑器打开。

## 安装

### 你需要

- **DeepSeek Harness 桌面版**，使用 `desktop` profile（已在 **0.4.0-rc.1** 上测试；支持范围 `>=0.4.0-rc.1 <0.5.0`）。
- **一个 DeepSeek API Key**，在 [platform.deepseek.com](https://platform.deepseek.com) 创建。翻译、问 AI、摘要共用这一把密钥。
- **Obsidian 可选**：不装也能用，论文会归档到默认文件夹；装了 Obsidian 会优先使用你当前打开的库。

### 方法 A：在 DSH 里点几下安装（推荐）

1. 打开 DSH，点击左侧栏的 **插件**。
2. 点击 **添加插件**，把下面这行粘贴到输入框：
   ```text
   github:Johann-Zhao/research-desk
   ```
3. 按提示确认安装。仓库已经自带构建好的 `lib/`，**不需要 Node.js、不需要编译**。
4. 确认 **科研工作台** 处于启用状态；在左侧栏点击 **科研工作台** 打开。

### 方法 B：命令行安装

```sh
# profile 不叫 desktop 时，换成你的 profile 名
dsh plugin --profile desktop add github:Johann-Zhao/research-desk
```

> 插件的 npm 包名是 `@johann-zhao/dsh-research-desk`（`dsh-research-desk` 已被另一位作者的插件占用，所以按 DSH 社区惯例放在作者命名空间下）。用上面的 GitHub 地址安装即可，不需要手动输入包名。

## 首次使用：只需填入 API Key

1. 第一次打开 **科研工作台**。如果没有检测到可用的密钥，页面顶部会显示：**“最后一步：填入 DeepSeek API Key，开启 AI 阅读”**。如果 DSH 里已经配置过 `DEEPSEEK_API_KEY`，会直接显示 **“● AI 已就绪”**，可以跳到第 3 步。
2. 粘贴你的 DeepSeek API Key，点击 **保存密钥**（或直接按回车）。
3. 顶部出现 **“● AI 已就绪 · DeepSeek 官方 API · deepseek-flash”** 就可以开始了。以后想换密钥，点右上角 **更换密钥**。

**关于密钥：**

- 密钥只保存在本机 DSH 的凭据库中，**不会写入论文库或笔记，也不会随插件上传**。
- 保存后界面只显示“已就绪”，不会再显示密钥内容。
- 翻译、问 AI 和生成摘要时，相关论文文本会发送给 DeepSeek 官方 API。普通阅读、高亮、笔记不需要联网。
- 也可以在启动环境里提供 `DEEPSEEK_API_KEY`；插件会自动识别，无需再输入。

**除此之外不需要任何配置**：Obsidian 库、数据目录和默认模型 `deepseek-flash` 都会自动选好。

### 可选的高级配置

普通使用不需要改；只有想自定义位置或模型时才需要在 DSH profile 的插件配置里覆盖：

| 配置项 | 默认值 | 作用 |
|---|---|---|
| `vaultPath` | 自动探测 Obsidian 当前库 | 指定归档用的 Obsidian 库；插件只写入 `<vault>/Research/`。 |
| `dataRoot` | `~/Documents/ResearchDesk` | 缓存、上传暂存与自动备份的位置，不是论文库本身。 |
| `model` | `deepseek-flash` | 问答、摘要和翻译使用的模型（经 DSH 的 `deepseek-official` 提供方调用）。 |
| `translationModel` | 同 `model` | 可选的独立翻译模型。 |

## 怎么用

1. **导入**：在论文库顶部点击 **导入**，或直接把 PDF 拖进窗口。解析出的论文会进入左侧“全部论文”。
2. **阅读**：点论文条目，在右侧点 **继续阅读**（或双击条目）。阅读页支持连续滚动、缩放、页面缩略图和全文搜索。
3. **中文辅助**：在阅读页顶部点 **中英对照**，左边保持英文原页，右边出现中文阅读页。第一次打开某页会按需翻译，之后从缓存秒开。
4. **划词与提问**：在英文或中文正文中选中文字，会出现 **高亮 / 翻译（仅英文）/ 问 AI**；右侧问答栏支持“讲解”（默认，通俗解释）和“原文依据”（逐条标页码）。
5. **留下笔记**：在阅读页顶部点 **笔记与摘要**，可以生成六部分摘要、编辑标签和阅读状态、预览只读笔记。所有内容都会保存到 Obsidian 的 `Research/` 文件夹。

## 数据与隐私

- **保留在本机**：Obsidian 库中的笔记和 PDF、阅读进度与高亮、`dataRoot` 中的缓存与备份、随包的离线词典。
- **会发送到外部**：仅在翻译、问 AI、生成摘要和词典兜底时，经 DSH 将相关论文文本与提示词发送给所配置的模型提供方（默认 DeepSeek 官方 API）；导入 PDF 时可能向 Crossref 查询文献元数据。
- **不包含遥测或统计上报**；诊断日志默认关闭且只写在本机。
- 漏洞报告与更完整的隐私说明见 [SECURITY.md](SECURITY.md)。

## 常见问题

**Q：提示“模型鉴权失败”或 AI 按钮没反应？**
回到论文库顶部查看 AI 状态：未配置时填入 DeepSeek API Key；已配置时点 **更换密钥** 重新粘贴。确认密钥在 platform.deepseek.com 仍然有效、账户有可用余额。

**Q：没装 Obsidian 可以用吗？**
可以。阅读、翻译、高亮、问 AI 和摘要都不依赖 Obsidian；归档会写到默认文件夹 `~/Documents/Obsidian Vault/Research/`。装了 Obsidian 后，插件会优先使用你当前打开的库。

**Q：扫描版 PDF 能翻译吗？**
不能。没有文字层的 PDF（扫描件）无法使用翻译、搜索和问 AI；但可以导入并在阅读器里查看原页。

**Q：卸载插件会删掉我的笔记吗？**
不会。笔记和 PDF 都是普通文件，保存在你的 Obsidian 库里，卸载插件后仍可直接打开。

**Q：为什么包名有 `@johann-zhao/`？**
`dsh-research-desk` 已被另一位作者发布到 npm。为避免冲突，并遵守 DSH 社区对第三方插件“使用发布者命名空间、不冒充官方”的惯例，本插件使用 `@johann-zhao/dsh-research-desk`。它不代表 DeepSeek 官方。

## 当前状态与限制

这是 **0.2.0** 开源版本：

- **已验证环境**：Windows + DSH 桌面版 0.4.0-rc.1。尚未在其它 DSH 版本、Linux/macOS 或真实 Obsidian 并发编辑下完整验收。
- **界面语言**：界面目前以中文为主；英文 locale 覆盖插件元数据，界面文字尚未全部翻译。
- **AI 结果需要核对**：翻译、问答和摘要由模型生成，可能有误。“原文依据”只说明引文文字确实出现在该页，并不证明它支持结论；重要判断请回看原始 PDF。
- **中文对照页是近似保留版式**：正文重新排版，图、表、公式保留为原 PDF 的图片裁剪；不是逐句语义对齐，也没有 OCR 或 LaTeX 重排。
- **本地优先、单用户**：不含同步服务、多人协作或移动端。

## 开发与验证

```sh
npm ci                       # 安装依赖（Node.js 22+）
npm run check                # TypeScript + Biome 检查 + Vitest 单测
npm run build                # 构建 Host / Client / PDF chunk 到 lib/
npm run test:browser         # 无头浏览器真实组件回放（首次需安装 Chromium）
npm run verify:clean         # 克隆当前提交到临时目录，完整重建并验证
```

新机器第一次运行浏览器测试前：

```sh
npx playwright install chromium
```

`lib/` 由 `npm run build` 生成；改动源码后请将重建产物一并提交。开发流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，DSH 插件详情页见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)。

### 仓库结构

```text
src/
  host/        DSH Host 插件：RPC、凭据写入、知识库、PDF 解析、翻译、模型调用
  client/      React 18 客户端界面：论文库、阅读器、对照页、问答、API Key 设置
  shared/      RPC 协议、论文库/笔记类型、版本常量
tests/         unit / integration / browser 测试与 helper
scripts/       构建、洁净克隆验证、vault 备份/恢复
docs/          插件详情页、真实截图、Obsidian 集成
locale/        DSH 插件元数据（英文 / 简体中文）
lib/           预构建的 DSH bundle 产物
```

## 参与贡献 · 安全 · 许可证

- 欢迎贡献，请先读 [CONTRIBUTING.md](CONTRIBUTING.md)；大改动建议先开 Issue 讨论。
- 安全或隐私问题请通过 [GitHub 私密漏洞报告](https://github.com/Johann-Zhao/research-desk/security/advisories/new) 提交，不要公开提 Issue。详见 [SECURITY.md](SECURITY.md)。
- **许可证：** [MIT](LICENSE) © 2026 Johann-Zhao。
- 第三方组件与资源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。科研工作台是社区项目，不是 DeepSeek 官方产品。

<div align="center"><sub>为认真读论文而做。请让原文一直可查。</sub></div>
