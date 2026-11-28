# 科研工作台 Research Desk

DeepSeek Harness 插件：**读论文 → 划高亮 → 随时问一个「已读过全文」的 AI → 读完整理摘要 → 归档进 Obsidian**。

> 当前状态：**v0.1 功能闭环已跑通**（导入 → 阅读/高亮 → 问 AI → 摘要 → Obsidian 归档），vault 6 篇论文真机验证；M1–M4 完成，M5 dogfood 进行中，M6 发布待确认。
>
> **Obsidian vault 位置（已决策）**：自动探测 Obsidian 当前打开的库 —— 本机为 `<vault-path>`；插件只写 `<vault>/Research/` 命名空间，不碰你其他笔记。可在设置中改。

## 交互约定（v2.1）

- **普通阅读**：选中文本 → 浮条只有 **「高亮」「翻译」** 两个动作（高亮即存；翻译单词走离线词典、句子走模型）
- **问 AI 是独立按钮**（阅读器工具栏/右侧栏），不在选区浮条里
- **对话面板打开时**：在 PDF 选中文本会自动变成输入框里的「引用 p.X：…」chip，用户补问题后发送；先选中再点「问 AI」则自动带入该引用

## 这是什么（v2 一句话）

把一篇论文**读进去、问明白、留下来**：

1. **导入**：PDF（单篇/文件夹）→ 解析、元数据、去重、标签初判
2. **阅读 + 高亮**：PDF 翻页/缩放/专注；选中句子高亮，可写一句自己的话
3. **问 AI**：打开论文即预读全文；选中文本随时提问，回答带 `[p.X]` 页码并回验
4. **摘要**：读完一键生成结构化摘要（结论/方法/实验/贡献/局限），可编辑
5. **归档**：笔记写入 **Obsidian vault**，用原生双链/标签/搜索沉淀知识

> 明确不做：三遍精读法、5C 卡、段落中英对照、图表卡、计时、自建知识图谱/搜索。判断标准：不服务于上面五步的功能不做。

## 文档地图（先读这个）

| 文档 | 作用 |
|---|---|
| [`docs/00-总规划.md`](docs/00-总规划.md) | **项目宪法 v2.0**：范围、核心流程、Obsidian 契约、AI 策略、成功定义 |
| [`docs/01-需求规格.md`](docs/01-需求规格.md) | 需求基线 v2：FR/NFR + 验收标准 + v1 废弃映射 |
| [`docs/02-架构设计.md`](docs/02-架构设计.md) | 架构 v2：vault 数据层、高亮、上下文预读、对话、摘要、RPC |
| [`docs/03-开源复用矩阵.md`](docs/03-开源复用矩阵.md) | 能力 ↔ 开源件 ↔ 许可证 ↔ 复用方式 |
| [`docs/04-开发流程与规范.md`](docs/04-开发流程与规范.md) | 分支/提交（含小步提交）/测试/发布 |
| [`docs/05-路线图与WBS.md`](docs/05-路线图与WBS.md) | WBS v2：M1–M6、任务、工时、门禁 |
| [`docs/06-测试与质量计划.md`](docs/06-测试与质量计划.md) | 测试层级、黄金集、v2 测试重点 |
| [`docs/07-使用手册.md`](docs/07-使用手册.md) | 可操作流程 + 阅读区操作速查 + 备份命令 |
| [`docs/08-v0.1发布说明.md`](docs/08-v0.1发布说明.md) | 发布口径与检查单（v2 发布前更新） |
| [`docs/09-范围变更-v2.md`](docs/09-范围变更-v2.md) | 本次范围重写的变更记录（保留/新增/删除/原因） |
| [`docs/10-开源方案对照.md`](docs/10-开源方案对照.md) | 现有功能 ↔ 开源方案（pdf.js/remark/react-markdown…）与采纳顺序 |
| [`docs/11-论文库与导入重设计.md`](docs/11-论文库与导入重设计.md) | 参考 Zotero 的三栏论文库 + 导入方式重设计（待拍板实施） |
| [`docs/12-科研工作台阅读体验改进计划.md`](docs/12-科研工作台阅读体验改进计划.md) | T0–T7 阅读体验改进计划 + 本轮实施状态与冲突吸收 |
| [`docs/13-阅读基线-T0.md`](docs/13-阅读基线-T0.md) | 阅读回归样本、诊断计数与 T1/T3 验收用法 |
| [`docs/14-连续滚动与按页对照翻译.md`](docs/14-连续滚动与按页对照翻译.md) | 连续滚动阅读 + 按页实时中文对照的实现、复用复盘、缓存与 token 口径 |
| [`docs/15-中英对照原位排版与渐进翻译计划.md`](docs/15-中英对照原位排版与渐进翻译计划.md) | 截图驱动的原位排版改进计划 + 本轮可读性修正记录 |
| [`docs/adr/`](docs/adr/) | 架构决策（新增 0007 Obsidian 数据层、0008 全文预读） |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本变更 |

## 开发命令

```bash
npm install
npm run check      # 类型检查 + lint + 单测（当前 187 通过）
npm run build      # 构建 Host / Client / PDF chunk；复制离线词典
npm run test       # 只跑单测
npm run backup:vault  # 备份 Obsidian 库 Research/ 到 Documents/ResearchDesk/backups/
```

## 安装 / 更新到 Harness

插件已装在 `desktop` profile（指向本仓库）。改代码后：

```bash
npm run build
```

然后用 `plugin_manager` 对 `include:research-desk` 先关再开（**不需要重启 Harness**），页面自动重载。

## 目录结构

```
packages/research-desk/
├── src/host/        # Host：ingest / lookup / llm / evidence / services / store(→vault)
├── src/client/      # Client：页面、阅读器、PDF chunk
├── src/shared/      # 共享类型与纯函数（selection/geometry 等）
├── resources/       # 离线词典 dict.json（ECDICT，MIT）
├── scripts/         # build.mjs、build-dict.mjs
└── tests/           # unit / integration / golden / manual
docs/                # 规划、需求、架构、ADR、WBS、测试计划、变更记录
```

## 当前实现 vs v2 计划的差距

| 能力 | 当前 | v2 目标 |
|---|---|---|
| 导入/解析/元数据/去重/分类 | ✅ 已验证（5 篇语料） | 写回 vault |
| 阅读器（翻页/缩放/专注/选区） | ✅ 已验证 | 复用 |
| 高亮持久化 | ❌ 未做 | M2 |
| AI 对话（预读全文/选中提问/引用回验） | 部分（5C 预填/绑定器已验证） | M3 |
| 摘要生成/编辑 | ❌ 未做 | M4 |
| Obsidian vault 数据层 | ❌ 未做 | M1 |
| 翻译/离线词典 | ✅ 已验证 | 保留为快捷动作 |
