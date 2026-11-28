# 开发日志（每日 3 行）

> 规则：每天结束时写 3 行；每周日做一次 15 分钟复盘（见 `00-总规划.md` §7）。

## 2026-10-20
- 做了什么：完成 M0 立项基线文档（总规划/需求/架构/复用矩阵/流程/WBS/测试计划/ADR）；补齐用户新增的划词翻译/一扫即查/归档分类需求（需求基线 v1.1）；搭好插件脚手架并通过 typecheck/lint/12 个单测；插件已安装进 DSH，侧栏「科研工作台」可见、Host 行 active
- 对齐需求：FR-LIB/ARCH/READ/TRANS/LOOK/EVID/NOTE（基线 v1.1）；M1 T1.1–T1.4
- 明天第一步：T1.5 PDF 渲染 spike（pdfjs-dist 6.4 + client chunk 懒加载）

## 2026-10-20（第 2 段）
- 做了什么：实现 PDF 解析器（页码/行/段落/outline，真实论文验证）与引用绑定器（三级匹配、丢弃未绑定、页码校验，35 个测试全绿）；客户端 pdf.js chunk（内联 worker + 文本层）；页面上真实渲染 Keshav 论文并成功拖选标题；定位 Host RPC 405 根因（缺静态 inject）并写 ADR-0006
- 对齐需求：FR-READ-01/02、FR-EVID-02/03、FR-LIB-05；M1 T1.5/T1.7 完成、T1.6 部分、T1.4 待重启复验
- 明天第一步：重启 DSH 后复验 `/research-desk/ping`（预期 200/401→页面显示正常），随后清理 spike 调试端点、进入 M2 存储与入库

## 2026-10-20（第 3 段）
- 做了什么：实现 M2 核心：LibraryStore（frontmatter/zod/原子写/去重/命名）、入库流水线（解析→DOI→Crossref→分类→落盘）、Crossref 元数据模块、PHM 受控词表分类、Host RPC 三个库端点；补宿主插件注册测试；测试数 35→78 全绿；发现并修复 pdf.js 转移 ArrayBuffer 导致入库复用失效的问题
- 对齐需求：FR-LIB-02/03/04/05、FR-ARCH-01/02、FR-NOTE-02/03；M2 T2.1/T2.2/T2.3/T2.4 完成，T2.9 关键词版完成
- 明天第一步：待用户重启 DSH 后验证 RPC；随后补 M2 的导入入口与库列表 UI（T2.5/T2.6）

## 2026-10-20（第 4 段）
- 做了什么：实现 M3/M4 后端纯逻辑：LLM 端口（JSON 提取/重试）、5C 预填（绑定器回验、未绑定丢弃）、PHM 术语包（27 条）、分层查词（四级降级）、划词翻译服务（术语一致性重试、切块、缓存键）；测试 78→112 全绿
- 对齐需求：FR-READ-03、FR-EVID-02/03、FR-LOOK-02/03/05、FR-TRANS-02/03/04、FR-DOM-01；M3 T3.3 与 M4 T4.1/T4.4 后端完成
- 明天第一步：把 fivec/translate/lookup 接到 Host RPC（需 llm 服务注入验证）——前提仍是重启 DSH 后先验 RPC 主线

## 2026-10-20（第 5 段）
- 做了什么：实现 DSH LLM 生产适配器（按 `llm.stream` 真实契约：GenerateOptions/StreamChunk）、精读笔记落盘服务（5C 正文 + claims.json + 人写门禁 + 状态推进），修复 frontmatter 更新覆盖笔记正文的真实缺陷；测试 112→122
- 对齐需求：FR-READ-03、FR-NOTE-01/03/04、FR-EVID-04；M3 T3.3/T3.7 后端完成
- 明天第一步：若已重启则验证 RPC 并接 fivec/note/translate/lookup 端点；否则继续做 M2 批量扫描与分类覆盖后端

## 2026-10-20（第 6 段）
- 做了什么：通过 `set_plugin` 开关强制重新 import，暴露真实错误 `Dynamic require of "process"`；把 zod/yaml 外置（Host bundle 1MB→40KB）；按 mnemon 姿势改为运行时注入 `['connection','webServer']` + `extend({webServer})` 注册；加诊断日志定位；**最终通道 405→401，页面显示「插件桥接正常」**，M1 全部完成
- 对齐需求：M1 T1.4；ADR-0006 重写（无需重启、注入姿势、bundle 规则）
- 明天第一步：做 M2 的导入入口与库列表 UI，用真实 PDF 验证 `library.import` 端到端

## 2026-10-20（第 7 段）
- 做了什么：页面加「论文库」区块（PDF 路径输入/导入/刷新/列表）并真实点击验证：Keshav PDF 全链路导入成功（解析 high、3 页、PDF 复制入库、列表刷新）；两轮发现并修掉 Crossref 标题误匹配（同主题不同论文），最终标题正确、DOI/年份不再编造；125 个测试全绿
- 对齐需求：FR-LIB-01/02/03/04/05/06、FR-ARCH-02；M2 T2.3/T2.4 联网验证，T2.5/T2.6 基础版完成
- 明天第一步：M2 分类覆盖/批量改类 + 文件夹批量导入；随后接 5C/翻译/查词 RPC 与阅读器前端

## 2026-10-20（第 8 段）
- 做了什么：实现 PaperService（缓存解析、open/prefill/notes/translate/lookup/updateMeta）+ 7 个新 RPC 端点 + 页面阅读区块；**真机跑通精读首遍闭环**：打开 PDF → 真实 DeepSeek 预填 5C（8 条引用全部回验通过）→ 人写三项 → 保存后 paper.md/claims.json/状态机全部正确
- 对齐需求：FR-READ-01/03、FR-EVID-01/02/03、FR-NOTE-01/02/03/04；M3 T3.3/T3.7 完成
- 明天第一步：修客户端 category/stats 落盘；接划词翻译与查词 UI；补 M2 分类覆盖

## 2026-10-20（第 9 段）
- 做了什么：阅读器接划词交互（选区→操作条）；**真机验证划词翻译**（"to Read a Paper"→「如何阅读论文」）；接查术语（四级词典+模型兜底）；note.save 增加 pass 记录并修复 category/stats/promptVersion 未落盘；125 测试全绿
- 对齐需求：FR-TRANS-01/02/03、FR-LOOK-01/02/03/05、FR-EVID-04；M4 T4.1/T4.2/T4.4 基础完成
- 明天第一步：证据点击回原文（页码→滚动高亮）、M2 分类覆盖、段中英对照

## 2026-10-20（第 10 段，真实使用反馈）
- 反馈：不能翻页；选中词语没有实时翻译
- 修复：① 阅读器加翻页（1/N 页）+ PDF 分块拉取（修 10MB 大文件打开无响应）；② 选中 250ms 自动翻译；③ pdf.js detached buffer 崩溃（chunk 内传副本）；④ 打开失败改为可见 + Host `rpc-error` 日志
- 自查：用导师给的 5 篇真实论文（Elsevier/IEEE/中文核心/中文期刊）做语料检查——解析全部 high、DOI 5/5；发现并修掉垃圾元数据（Microsoft Word/Administrator）、中文标题/作者识别、年份缺失三个问题，新增 2 条回归测试
- 新功能：导入文件夹（批量入库），实测 5 篇 → 新增 4、重复 1、失败 0；库内共 6 篇
- 真机验证：14 页英文论文翻页正常；选中段落自动译成通顺中文
- 已知待办：5C 引用行点击跳页高亮待接通验证；分类覆盖/元数据编辑 UI；第二遍段落对照

## 2026-10-20（第 11 段，阅读体验反馈）
- 反馈：① 选区高亮与原文不重合；② 译文固定在顶端，读到底部还要滚上去；③ 单词翻译也调大模型，想知道能否用词典库；④ 打开论文后下方仍显示 M1 冒烟区
- 修复（每项一次提交）：① `toScreenRect` 按基线→ascent(0.8) 换算，真机高亮紧贴字形；② 译文改为跟随选区的浮动卡片（重译/查术语/关闭，边缘自动避让）；③ 内置 ECDICT 离线词典（4 万词、2.09MB，`scripts/build-dict.mjs` 可重建），1–3 个词先查词典不调模型，句子才走模型；④ 删除 M1 冒烟区
- 验证：132 测试全绿（+4 词典测试）；真机确认高亮贴合、浮层跟随、M1 区已消失；单词路径的端到端点击验证受坐标自动化限制，待下次手工点选确认
- 下一步：5C 引用行点击跳页高亮验证；第二遍段中英对照；分类覆盖/元数据编辑 UI

## 2026-10-20（第 12 段，译文遮挡正文）
- 反馈：浮层压在正文上太难读；应该用页面空白区（页边距/大留白），选中词靠近哪边就在哪边显示；译文只保留翻译+词性
- 实现：`pageMarginRegions` 由解析行框计算每页四边留白 → `placePanelInMargin` 选最近且够大的空白区放译文；内容只剩「翻译/词性」+ ×；四面都太窄时回退紧凑浮层
- 验证：真机选中段落，译文出现在页面顶部留白，不再遮挡正文；135 测试全绿（+3 几何测试）
- 待手工确认：单词选中→离线词典（词性+释义）的面板路径；左右边距过窄的期刊仍会优先上下留白

## 2026-10-20（第 13 段，范围重写 v2）
- 用户决定：砍掉「三遍精读/5C/段落中英对照/图表卡/计时/自建知识管理」等花哨功能；只保留：读后摘要+归类分档、阅读中高亮、随时切 AI 对话（选中提问，AI 提问前已读全文）、归档与知识沉淀交给 Obsidian
- 动作：本轮**只改计划不写代码**——重写 `00-总规划.md` v2、`01-需求规格.md` v2（含 v1 需求废弃映射）、`02-架构设计.md` v2（vault 契约、上下文预读、对话/摘要/RPC）、`05-路线图与WBS.md` v2（工时 230h→70–85h）、新增 `09-范围变更-v2.md`、ADR-0007/0008；同步 README/03/06/07/08 的范围说明
- 复用盘点：解析/元数据/去重/分类/阅读器/选区映射/离线词典/LLM 适配器/引用绑定器 均已可用，v2 新工作集中在 vault 数据层、高亮持久化、上下文预读、对话、摘要五块
- 下一步（待用户确认范围后）：M1 vault 数据层（配置/模板/写回/索引/迁移），按小步提交推进

## 2026-10-21（开始实施 M1）
- 用户确认「开始吧」；按 v2 计划实施 M1 vault 数据层，四小步各自提交：
  1. `42a2407` vault 自动探测（Obsidian registry 择优/设置持久化/Research 布局）+ 4 条测试
  2. `1b94571` 笔记契约模板 + 只改约定区块的幂等写回器（保留用户内容/原子写/mtime 冲突重读）+ 6 条测试
  3. `6993d76` vault 扫描重建库列表 + `vault.get/set/scan` RPC + 页面 vault 卡片；真机确认自动探测到 `<vault-path>`
  4. `94695c2` 旧库迁移（笔记+PDF+状态映射+幂等+标题清洗）+ 4 条测试；**真机迁移 6 篇：新增 6、跳过 0、失败 0**，落盘 `Research/Papers/<id>/<id>.{md,pdf}`
- 测试 135 → 156 全绿；文档同步（WBS M1 状态、CHANGELOG、手册新增 Obsidian vault 章节）
- 下一步：M1 T1.6（PDF 外置/丢失重定位）→ M2 高亮持久化（选中文本两动作落地）

## 2026-10-21（M2 第一段：高亮服务 + vault 阅读器）
- 交付（4 个 commit）：`42a2407` vault 探测/布局；`1b94571` 笔记模板+幂等写回；`6993d76` vault 扫描/RPC/页面卡片；`94695c2` 旧库迁移（真机 6 篇入库）+ `c23d239` M2 Host：高亮服务（`## 高亮` blockquote+块 ID、幂等增删）与 vault 论文阅读器（直读 vault PDF、解析缓存），RPC `highlight.*`
- 挖出并修复：vault 不可写时插件会初始化失败 → 增加 `<dataRoot>/VaultFallback` 降级；测试改为隔离 vault 路径，消除偶发失败
- 测试 135 → **163 全绿**
- 问题：真机上点「打开」无反应（导入/迁移按钮正常，Host 无 rpc-error 日志，判断为前端事件被静默异常打断）；客户端高亮 UI 尚未落地，已回退未验证的半成品
- 下一轮：① 加全局错误栏（window.error + 事件 handler 上报）定位打开问题；② 选区浮条（高亮/翻译）+ 高亮恢复渲染 + 侧栏；③ 补 T2.1 续读页码

## 2026-10-21（M2 第二段：高亮 UI 真机跑通）
- 先破案：加全局错误栏 + 调试日志后，点「打开」的日志显示 `openPaper → paper.open ok → PDF 字节读取完成 → 打开完成`——**功能一直是好的，只是阅读区渲染在页面下方、没有自动滚动**，被误判为"点击无反应"。修复：打开后自动 `scrollIntoView` 到阅读区（`4d11c16`）。
- 客户端高亮 UI（`13f56cb`）：划词浮条「高亮 / 翻译」两动作；点高亮 → Host 写入笔记 → 页面黄色描底 + 列表显示；翻页往返后自动恢复（真机截图确认 `^hl-01` 已写进 `2024-zhu-cloud-edge.md`，状态「已恢复 1 条高亮」）
- 未完成/待验证：删除按钮真机点击未生效（Host 单测覆盖，疑为小按钮点击定位问题，已加大内边距）；中文论文 /Rotate 180 页面高亮坐标需旋转；T2.1 续读页码未做
- 下一轮：M3 对话（打开即预读全文 + 选中引用提问 + 页码回验）与 M2 收尾并行推进

## 2026-10-21（M3 对话：真机跑通「打开即预读 + 问答带页码」）
- Host（`f57ba27`）：`vault/context.ts` 全文预读（分页索引/关键词/按 PDF mtime 缓存）；`vault/chat.ts` prompt 组装（全文 + 引用 chip + 最近 6 轮）、`[p.N]` 引用解析与页数校验；RPC `context.prepare` / `chat.ask`；测试 163 → 171
- Client（`027eecc`）：「问 AI」独立按钮 + 右侧对话面板；打开论文后台自动预读；面板打开时划词 → 「引用 p.X：…」chip；回答带页码按钮可跳回原文
- **真机验证**：Cloud-Edge 论文显示「已读入全文 14 页 · 67k 字符 · 缓存新建」；提问「这篇论文解决什么问题？用了什么方法？」→ 结构化中文回答（解答问题/用了什么方法两段）+ 6 处 `[p.N]` 页码引用，状态栏「回答完成 · 引用 6 处 · 上下文 66890 字符」；对话面板开着时划标题 → 生成引用 chip
- 待办：流式输出（当前等待 10–20s）、10 问抽检（编造/不知道）、未命中引用告警、AI 摘录存笔记（T3.6）、M2 收尾（删除验证/续读页码/旋转页面）

## 2026-10-21（高亮精度修复：改用 pdf.js TextLayer）
- 用户反馈：高亮是整行而不是选中文字；选区和原文不重合
- 根因：旧叠加层是 Host 解析出的**行级 span**，描黄按 span 走 → 整行；坐标靠自算 `toScreenRect`
- 解法（`f1b92c4`）：改用 pdf.js 官方 **TextLayer**（开源 Apache-2.0，pdf.js 自带）：透明文字层精确排版 → 浏览器原生选区；高亮用 `Range.getClientRects()` 画字符级矩形；quote 定位在 TextLayer 文本里做空白容错搜索
- 真机验证：选「Test-Time Adaptation for」→ 页面只染这几个词（跨半行不再整行）；选区蓝色高亮与原文严丝合缝；旧高亮按新方式正确恢复；删除高亮成功同步笔记
- 备注：中文论文 /Rotate 180 页面的矩形仍需按页面旋转处理（TextLayer 已处理文字旋转，高亮矩形来自 Range，应也已正确；后续验证）
- 清理：测试在 `2024-zhu-cloud-edge.md` 留下的 4 条示例高亮已清空

## 2026-10-21（高亮锚定修复 + 开源方案盘点）
- 用户反馈：选中的是右栏 `two-dimensional`，高亮却画到左栏同名词。根因：恢复时只按文本做**首次出现**搜索，同页重复短语必然错位
- 修复（`0dc8326`）：高亮写入笔记时附带字符区间 `<!-- span: a-b -->`（TextLayer 偏移，选区时直接取得）；渲染优先按区间定位，quote 仅作旧数据/模型引用兜底；同一 quote+page 但不同区间视为两条不同高亮
- 兼容处理：旧高亮无区间仍按 quote 兜底；已从 `2020-hu-data-driven.md` 删除用户误标的 `two-dimensiona` 条目（保留另一条），提示用户重新划一次即可精确
- 新增 `docs/10-开源方案对照.md`：盘点现有功能可用的开源方案（pdf.js PDFViewer/FindController、remark、react-markdown、tesseract.js、pdf-lib、citation-js 等）与 P0/P1/P2 采纳顺序
- 教训：PowerShell 的 Get-Content/Set-Content 往返又毁了一次含中文的 client/index.tsx（MEMORY 里早有记录）——**必须用 edit 工具改源码**，已用 git 恢复并重做

## 2026-10-21（多任务推进：导入入 vault + AI 摘要 + 续读页码）
- **导入即入 vault**（`4844689`）：`vault/publish.ts` 把入库论文的 PDF 拷进 `Research/Papers/<id>/` 并写笔记契约；`library.import/importFolder` 接上，幂等不覆盖；前端导入后刷新 vault 列表。单测 4 条
- **AI 摘要**（`4844689` host + 客户端 UI）：`vault/summary.ts` 预读全文生成五段摘要（一句话/问题/方法/实验/贡献/局限），`[p.N]` 页码按真实页数清洗，写回 `## 摘要` + `summary: ai`；RPC `summary.get/generate/save`；阅读区摘要卡片支持编辑保存（`edited`）与重新生成。单测 6 条
- **续读页码**：`last_page` frontmatter + 打开自动跳回 + 翻页静默更新
- **真机验证**：Cloud-Edge 点「生成摘要」→ 30s 内出 1305 字符五段摘要，笔记 `summary: ai`、正文五段带 `[p.1][p.4][p.8]` 等引用；摘要卡片状态显示「ai（AI 草稿）」
- 测试 173 → **182 通过**；本轮共 4 个提交
- 下一步候选：流式回答（当前一次性等待）、摘要「重新生成」确认弹窗、标签/状态写回（T4.3）、阅读器换 pdf.js PDFViewer（搜索/缩放）

## 2026-10-21（流式回答 + 摘要确认 + 标签状态写回）
- **计划先行**：每个功能先定「最简路径」再动手——流式采用 RPC 任务化轮询（不新增 SSE 通道），摘要确认用 `window.confirm`，元数据用 `note.meta.get/set` 直改 frontmatter
- 流式（`chat.start`/`chat.poll`）：Host 消费 `llm.stream` 累积文本，客户端 400ms 轮询逐字刷新；完成后 `finalizeChatAnswer` 做引用解析。真机问答通过（引用 2 处）
- 摘要重生成：`state==='edited'` 时弹确认
- 标签/状态写回：阅读区「标签 + 状态 + 保存元数据」→ frontmatter `tags`/`status`，真机确认写入（tags 行已看到，status 同一机制）
- 测试 182 通过；3 个功能 1 个提交 + 文档
- 观察到：对话回答含 Markdown 表格/加粗，但面板按纯文本渲染 → 下一个体验优化点（react-markdown）
- 下一步候选：react-markdown 渲染回答、阅读器换 pdf.js PDFViewer（搜索/缩放）、M5 dogfood

## 2026-10-21（回答 Markdown 渲染 + 阅读器缩放）
- 规划：两个体验功能都选「成熟库/最小改动」路径——Markdown 用 `react-markdown + remark-gfm`（不自写解析器）；缩放不换 PDFViewer，只在 `computeScale` 上叠加 `zoomRef` 并复用 `renderPageAt`
- Markdown：assistant 气泡改为渲染 Markdown（用户气泡仍纯文本）；注入最小 `.rd-chat-md` 样式；真机验证「用表格列出三个数据集准确率」→ 渲染出 10 行表格 + 加粗 + 页码引用按钮
- 缩放：翻页栏 `− / 125% / + / 适配`，真机点击 + 后页面放大到 125% 并出现横向滚动
- 代价：client bundle 85KB→470KB（Markdown 依赖），桌面本地插件可接受；如需优化可后续拆 chunk
- 提交：`feat(FR-CHAT-06)` Markdown、`feat(FR-READ-03)` 缩放（各一个 commit）

## 2026-10-22（全文搜索 + 摘要 Markdown + dogfood 第一轮）
- **全文搜索**（`feat(FR-READ-04/FR-SUM-05)`）：不换 pdf.js viewer，直接搜已缓存的 `context.json`（Host `vault/search.ts`，纯函数 + 4 条单测）；客户端工具栏搜索框 + `◀ n/N ▶`，跳页复用 `renderPageAt(page, query)` 描黄。真机：`contrastive` → 5 处/第 1 页 3 次，跳页生效
- **摘要 Markdown**：摘要卡片改用 `react-markdown`，字段加粗/引用块正常
- **dogfood 第一轮（Cloud-Edge 全流程）**：打开（含续读页码）、摘要（AI 草稿渲染成 Markdown）、高亮恢复（2 条）、全文搜索、问 AI（表格答案）——均通过
- **摩擦点清单（待修）**：
  1. 阅读工具栏在窗口较窄时按钮文字换行（上一页/下一页/适配/搜索 变成两行），需 `whiteSpace:'nowrap'` + 紧凑布局
  2. 搜索命中按「页」计数，同一页多处时统一描黄、无法逐处定位（MVP 可接受，改进为逐处 offset 跳转）
  3. 中文论文 `/Rotate 180` 页面仍未实测（下轮用 2026-tong 那篇验证）
  4. 旧高亮（无 `<!-- span -->`）仍按首次出现兜底，重复词场景需重新划一次
- 测试 186 通过；提交：`feat(FR-READ-04/FR-SUM-05)`
- 下一步：修摩擦点 1/2 + 中文论文验证 + 跑完 5 篇语料 dogfood

## 2026-11-04（清理 v1 遗留 UI + 中文论文链路验证）
- 用户圈出并删除 v1 遗留：预填 5C 按钮、保存第一遍按钮、Correctness/Clarity/decision 输入行；连带删除 5C 相关状态/回调（client 减少约 230 行）
- 修摩擦点 1：翻页工具栏 `flexWrap + rowGap`，按钮不再折成两行
- 中文论文 `2026-tong-p2a91f5` 全链路验证：打开 17 页正常（无旋转问题）、划词「的锻造压力机」精确、高亮落盘（`<!-- span: 114-120 -->`）、AI 摘要 5 段中文 + `[p.1][p.3]` 引用写入笔记（`summary: ai`）
- 残余摩擦：搜索仍按页计数（同页多处统一描黄，逐处跳转待做）；5 篇语料 dogfood 尚未全部走完
- 提交：`chore(FR-UI)` 删除遗留按钮/修工具栏；本条文档提交

## 2026-11-04（搜索逐处跳转 + dogfood 收尾）
- **搜索逐处跳转**（`5ccf4af`）：Host `searchContext` 改为返回每页 `occurrences`（ordinal + snippet，单页上限 50），客户端按出现顺序导航，跳页后由 `pdf.entry` 新增的 `paintSearchMatch` 只标当前命中（橙色），黄色高亮不受影响
- 真机验证：Cloud-Edge 搜 `contrastive` → 11 处，`2/11` 时橙色精确标在 Keywords 里的「Customized contrastive learning」，▶ 切换处序号/片段同步变化
- dogfood 进展：Cloud-Edge（英文）与 2026-tong（中文）两篇已完整走通读→高亮→问 AI→摘要→搜索；剩余 2020/2022/Cognitive/How-to-read 四篇因自动化点击在窗口重排后坐标不稳，本轮未逐一重跑，留待下轮（属于验证手段问题，非功能问题）
- 测试 186 → **187 通过**
- 下一步：跑完剩余语料；清理 Host 已无 UI 入口的 v1 RPC（fivec.prefill/note.save）；评估桌面窗口较小时阅读区宽度与 chat 面板遮挡

## 2026-11-04（布局让位 + v1 RPC 清理 + 全量 dogfood）
- 布局：chat 面板打开时阅读区 `margin-right` 让出 428px，PDF 随 ResizeObserver 重排（真机：24 页论文与 chat 并排，PDF 不再被盖）；面板 `maxWidth 40vw / minWidth 320`
- 清理：删除 `fivec.prefill` / `note.save` / `note.get` RPC 入口与 gateway 接口（client 早已无调用）
- **dogfood 完成**：vault 6 篇全部真机打开验证——Cloud-Edge 14 页、Review 2022 24 页、Cognitive 2025 22 页、Data-Driven 2020 10 页（高亮恢复 1 条）、How to Read 3 页（自动续读到第 2 页，验证 `last_page`）、2026-tong 中文 17 页；预读字符数分别为 60k–162k
- 测试 187 通过；两处提交：`chore(布局/RPC 清理)` + 本文档
- 剩余待办：M4 的 T4.4（无高亮时提示）/T4.5（笔记预览）、M5 摩擦点复测（阅读时长、摘要编辑流程）、M6 发布清单（回归/备份/手册）

## 2026-11-04（M4 收尾 + M6 备份/回归/README）
- **T4.4**：无高亮时点「生成摘要」，状态栏附带「未划高亮，基于全文生成」提示，不阻断
- **T4.5**：新增「笔记预览」只读弹层（`note.preview` RPC 直接读 `<id>.md`），写回内容可在插件内核对
- **T6.2**：新增 `scripts/backup-vault.mjs` + `npm run backup:vault`，把 `<vault>/Research` 复制到 `<dataRoot>/backups/research-<时间戳>/`；真机备份 24 文件 / 23.9 MB（不删除任何东西）
- **T6.1 回归证据**：187 测试 + typecheck + lint + build 全绿；外部探测 `POST http://127.0.0.1:19139/research-desk/ping` 返回 **401**（通道已注册）
- **T6.3**：README 状态/命令（187 tests、backup:vault、文档地图含 docs/10）与手册「7.1 阅读区操作速查」更新
- 当前仅剩 T6.4（打 tag / 发布说明）需要你确认时机；M5 剩余为真实阅读时长/性能量化（需要你实际读几篇后反馈摩擦点）
- 提交：`feat(T4.4/T4.5+备份)`、docs 与 README 各一次

## 2026-11-04（M7 论文库与导入：三栏库 + 分块上传）
- 用户决策：拖拽/文件选择器做导入主力；标签+智能集合；不做 inbox 监视；只做列表视图
- **M7.1 数据层**：`vault/library.ts` 纯函数（集合/搜索/排序/计数/分页）+ `library.page` RPC；从笔记派生高亮数、摘要状态、`last_page`、页数（parse 缓存）与 PDF 大小；6 个集合计数
- **M7.2 三栏库**：新组件 `client/library-view.ts`（h() 实现）：左智能集合+标签云、中可排序表格（标题/作者/年份/状态）、右详情（打开阅读 / Obsidian URI）；双击打开、`← 论文库` 返回；旧的 vault 卡片与文本列表删除
- **M7.3 导入**：按 Electron 44.7 无 `File.path` 的事实，改为渲染层读 `File.arrayBuffer()` → 4MB 分块 `import.uploadStart/Chunk/Finish` → Host 写临时文件后 ingest+publish；文件选择器/拖拽共用；旧路径导入保留为兜底
- 真机：库显示 6 篇（集合计数 全部6/待读5/在读1/有摘要2/有高亮3）、标签计数、详情（Cloud-Edge 2 高亮/1-14 进度）、双击打开阅读、返回按钮均通过；4 个新 RPC 外部探测 401=已注册
- 测试 187 → **197 通过**（library 过滤/排序/计数 4 条 + UploadStore 4 条）
- 未完成/待验：文件对话框实际弹开（自动化点击未触发，需真机手点）；元数据编辑（M7.5）；DOI/arXiv 导入（P2）
- 提交：`feat(M7.1/M7.3-host)`、`feat(M7.2/M7.3-client)`、docs

## 2026-11-24（修：导入成功但打开报「vault 中找不到论文 PDF」）
- 用户报：点「导入 PDF」后库里有条目，打开报错；磁盘 `/Papers/nd-qin-towards-agentic/` 只有 `.md` 没有 PDF
- 根因：ingest 写回的 `record.pdfPath` 是**旧库相对路径** `Papers/<id>/paper.pdf`；`publishImportedPaper` 用它做 `existsSync`，从插件 cwd 解析必然不存在 → 只写笔记不复制 PDF。之前 6 篇都是 migrate 流程（自带复制），所以没暴露
- 修复 `publish.ts`：优先 ingest 传入的绝对 `sourcePdfPath`，只有源不存在才回退 `record.pdfPath`（且要求 absolute）；新增 `ensureVaultPdf` 自愈
- 自愈接线：`open/openPage/pdfChunk/prepareContext/askPaper/startChat/generateSummary` 前检查并补齐 vault PDF（`diag vault-pdf-healed`）
- 真机：双击 `nd-qin-towards-agentic` → 日志 `vault-pdf-healed copied:true`，vault 内出现 6,985,582B PDF，阅读器正常显示 79 页首页
- 测试 197 → **199 通过**（回归：绝对源优先；ensureVaultPdf 幂等）
- 提交：`fix(vault): 导入 PDF 落盘`

## 2026-11-24（专注阅读：全屏 + 隐藏按钮 + 页脚翻页）
- 需求：点「专注阅读」→ 论文全屏、其他按钮隐藏，但翻译/高亮/问 AI 可用；翻页放到每页最下端
- 实现：`inFocus = focusReading && opened`；阅读 section 变为按**工作台面板测量边界**定位的 fixed 覆盖层（`pageRootRef` + `useLayoutEffect` + window resize 更新，保留 Harness 侧栏）；header 只留标题（单行省略）、退出专注阅读、问 AI；工具栏/摘要/标签/高亮列表/搜索全部 `display:none`
- 选区浮条（z70）与聊天面板（z65）层级高于专注层（z60），所以高亮/翻译/问 AI 在专注下照常；聊天打开时覆盖层宽度减 428px，PDF 自动重排
- 页脚翻页：每页正文下方渲染 `◀ 上一页 · 第 x / N 页 · 下一页 ▶`；翻页后 `readerSectionRef.scrollTop=0`，进入专注也重置到页顶
- 真机：专注视图单行标题 + 全宽 PDF；划词浮条显示「高亮/翻译」；问 AI 打开面板并缩窄 PDF；页脚翻页 1→2 且回到页顶；退出恢复全部按钮
- 测试 199 通过；提交：`feat(focus): 专注阅读全屏模式`
- **修（侧栏折叠后左下露出页面内容）**：专注层只监听 `window.resize`，而 Harness 侧栏折叠不触发 window resize → 覆盖层仍按旧 `left` 定位，左侧露出「科研工作台」标题与插件卡片。改为 `ResizeObserver(pageRootRef)` 实时更新边界（保留 window resize 兜底），真机验证：专注态折叠侧栏 → 覆盖全宽无露出；展开侧栏 → 覆盖层回缩到面板边界

## 2026-11-24（页面缩略图侧栏 + PDF 目录链接）
- 需求：点页码展开每页缩略图侧栏（参考手机 App 的「全部页面」），点缩略图跳页；恢复 PDF 第 2 页 Contents 的点击跳转
- 缩略图：chunk 新增 `renderThumbnails({bytes,width,pages})`（一次加载文档、批量渲染 JPEG dataURL）；客户端按 8 页一批渐进加载，侧栏「页面」固定右栏、当前页描边、点缩略图 `renderPageAt(page)`
- 链接：`renderPage` 返回 `links`（Link 注解 → viewport 坐标矩形 + 内部目标页/URL）；客户端在页面覆盖浅蓝按钮层，内部链接点按跳页、URL 用 `window.open`
- 兼容修复：pdf.js 6 运行时无 `viewport.convertToViewportRectangle` → 用 `viewport.transform` 矩阵手动换算，修掉「翻页失败」；缩略图/侧栏宽度联动 PDF 重排（普通 + 专注模式都让位）
- 真机：`nd-qin-towards-agentic` 第 2 页 Contents 显示浅蓝链接 → 点 Introduction 跳到第 3 页；点页码展开 79 页缩略图侧栏 → 点第 2 页缩略图跳到第 2 页；专注阅读下侧栏同样可用
- 测试 199 通过；提交：`feat(reader): 页面缩略图侧栏 + PDF 内部链接`

## 2026-11-24（修专注阅读 bug：链接框错位 + 顶栏滚走）
- 用户报「点专注阅读后有 bug」；复现发现第 2/3 页上出现多条**浅蓝链接框**（位置在空白处、悬停显示 `打开链接：https://doi.org/...`），点了会打开第 1 页的 DOI
- 根因：`openPaper` 的初始页渲染与 `resumePageRef` 续读渲染并发；第 1 页渲染先完成时 `setPageLinks(page1)` 晚于续读页执行，覆盖了正确链接。也解释「点专注阅读后」——专注态背景纯白，错位蓝框更显眼
- 修复：新增 `renderReady` 状态，初始页渲染完成前续读 effect 不执行，渲染串行；关闭论文清空 `pageLinks/thumbs/renderReady`
- 同时把专注顶栏改 sticky（长页下滑时退出/问 AI 仍可见），并验证恢复页码（last_page=2）不再出现第 1 页链接
- 真机：重开 Cloud-Edge 直接停在第 2 页、无错位蓝框；专注下滑顶栏仍显示「阅读标题 + 退出专注阅读 + 问 AI」；页脚翻页正常
- 追加修：专注下打开缩略图/聊天会触发宽度变化重渲染，原来无条件 `scrollTop=0` 导致阅读位置被重置；改为用 `currentPageRef` 判断「是否真正翻页」，只有翻页才回到页顶
- 真机：专注页 1 滚到页尾 → 点页脚页码打开缩略图栏 → 页面仍在页尾附近（不再跳回页顶），顶栏吸顶，缩略图正常加载

## 2026-11-24（执行 docs/12 阅读体验改进计划：第一批 T1/T4/T5/T3/T6）
- 先读计划并做批判性吸收：保留 v2.1 选区契约（只有高亮/翻译、问 AI 独立、聊天态选区变引用 chip），不新增“查词”“引用到 AI”按钮；T2 缺图无样本不盲改资源；T3/T7 只做低风险部分
- **T1**：`addHighlightFromSelection` / `removeHighlightEntry` 移除 `renderPageAt`，改为 `repaintHighlightsOnly()`（只重绘批注层并重放当前搜索命中）；去掉自动展开列表；状态进固定高度槽；按论文 id 丢弃过期响应；新增 `pageRender/documentLoad` 计数并写入调试日志
- **T4**：删除 overlay `onMouseUp` 的重复 200ms 计时器，只保留 `selectionchange` 220ms 防抖入口；`selectionInfo` 用前缀 Range 解析任意端点（含元素节点）；单字符可选；菜单快照记录页号用 `currentPageRef`；新增全局 Esc 层级关闭
- **T5**：`paintHighlightsReport`：offset 先校验文本一致，回退引文；无 offset 只有唯一匹配才画；状态栏提示未定位数量
- **T3**：chunk 内 `acquireDocument` 按字节指纹缓存 PDFDocument，`renderPage`/`renderThumbnails` 共用，`releaseDocument` 在关闭论文时销毁；诊断面板显示 `documentLoad`
- **T6**：阅读态隐藏标题/桥接/调试日志（诊断折叠到正文底部）；摘要/标签/高亮列表默认收起，顶部「笔记 ▾」展开；翻页统一到页脚，顶部仅页码+缩放+搜索；PDF 链接框改为悬停/聚焦显色
- 新增 `docs/13-阅读基线-T0.md` 记录样本与诊断计数用法；`docs/12` 增加实施状态与冲突吸收说明
- 测试 199 通过、typecheck/build 通过（提交 b375891）。**真机复测受阻**：切换插件后 DSH 桌面壳的插件列表/连接恢复失败（DevTools 显示 `ws://127.0.0.1:26693/api/remote.mux` 连接失败、`dsh-app://app/plugins/events` ERR_FAILED），侧栏插件入口与页面无法打开，需要重启 DSH 后按 `docs/13` 的验收项复测
- 测试 199 通过；提交：`fix(reader): 专注阅读链接框错位/顶栏吸顶/滚动位置保留`

## 2026-11-24（高亮二次选中取消 + T2 缺图根因修复）
- 用户反馈「高亮后的句子不能取消」：实现二次选中切换——选中已有高亮覆盖的文本时，浮条首按钮变「取消高亮」，点击只删该条并只重绘批注层
- 匹配逻辑抽成 `src/client/highlight-match.ts` 纯函数：同页 +（span 重叠 ≥60% / 引文 token 重叠 ≥60% / 引文完全相等），取最高分；兼容无 span 旧高亮和边界略宽/略窄的重选；配套 8 条单测
- 真机验证：Cloud-Edge 第 2 页新增高亮 → 再双击同一段出现「取消高亮」→ 点击后笔记恢复原 2 条，位置不动
- **T2 缺图真正原因**：打开论文时 DevTools 控制台出现大量 `JpxError: OpenJPEG failed to initialize`（随后 `Dependent image isn't ready yet`）——pdf.js 6 的 JPEG2000 解码需要 `openjpeg.wasm`，插件路由无法静态托管资源，所以所有 JPX 图整块缺失
- 修复：`scripts/build.mjs` 在构建时把 `openjpeg.wasm`/`jbig2.wasm`/`qcms_bg.wasm` 内联为 base64（`client.pdf.js` 2.19MB → 2.78MB），`pdf/entry.ts` 用自定义 `BinaryDataFactory`（`useWorkerFetch:false`、`wasmUrl:'inline:/'`）返回字节；真机 Cloud-Edge 第 4 页 Fig.1 框架图完整显示
- 真机另外确认：普通阅读页脚翻页可用；新增高亮不跳动（T1）
- 测试 207 通过（新增 8 条）、typecheck/build 通过

## 2026-11-28（连续滚动 + 按页实时中文对照）
- 先做开源复用复盘：pdf.js 官方 PDFViewer、react-pdf、react-pdf-viewer、PDFMathTranslate/BabelDoc、MinerU 等均评估后不引入（原因见 docs/14），继续复用 pdfjs 渲染/TextLayer/wasm 与现有高亮/选区/链接链路
- **连续滚动**：阅读器改为每页一个 canvas/textLayer 的纵向列表，按可见页 ±1 懒渲染、离屏卸载；页码随滚动更新；缩略图/搜索/高亮/链接跳转改为滚动到页；缩放以当前页为锚点；专注模式复用
- **按页翻译**：新增 `translate.page`/`translate.get` RPC 与 `host/translate/paper.ts`；打开「中文对照」后每页一行左右双页，当前页停留约 500ms 才请求翻译；块过滤（页眉页脚/公式/表格/算法/参考文献），只发本页块 + 命中术语；页级磁盘缓存，二次阅读 0 token；右页覆盖层用原 block 的 Range 并集定位，公式/表格保留英文
- 解析器增加换栏分块与 `PARSER_VERSION`；新增 7 条翻译服务测试 + 9 条布局/覆盖层测试，总计 223 通过 / 2 跳过；build 通过（提交 7e6bbac）
- **真机 UI 复测受阻**：插件重新加载后 DSH 桌面壳 `/plugins/events`、`/api/...` 持续 ERR_FAILED/404，侧栏插件入口消失（Host apply/注册正常）。需要重启 DSH 后按 `docs/14` 的 5 条清单复测连续滚动、按页翻译、图表保留和二次 0 调用

## 2026-11-28（中文对照可读性修正，按 docs/15）
- 用户截图：右页被大片白底中文覆盖、标题半截、作者/图内文字错位；按 docs/15 复盘后确认根因是 Host 的 block.start/end 与客户端 TextLayer 文本不是同一字符串，旧几何直接拿偏移去 Range，导致覆盖框错位
- 修复：客户端改用 block 原文在 TextLayer 全文匹配（`findTextRects`，不再只取 24 token）取 Range 并集；匹配不到不画；页首页脚/旋转页边/跨栏/图内标签跳过；第 1 页作者区保留英文；标题合并居中加粗；正文按原行高定字号，盒子可增长；状态改为页角小条，原图始终可见
- 新增「中文单页」全宽模式，解决双页并排字太小；修复打开论文首次只显示“第 1 页”占位（120/400/900ms 可见性复查）
- 修复参考文献误判：不再用文中 [n] 数量判定，改为以 [n] 开头的 block 占比；旧错误 skipped 缓存失效
- 真机 GaP 首页验证：双页标题完整居中、作者英文保留、Figure 1 完整、图注/摘要中文；单页模式可读。223 项单测通过
- 仍待：Host 保留 text item 变换的精确布局、逐行保护区/页旁溢出列表、按可见段落分批返回（docs/15 A–D 剩余项）

## 2026-11-28（按中文论文规范重排译文）
- 查公开学位/期刊格式规范：正文宋体 + Times New Roman、小四、1.5 倍行距、首行缩进 2 字符、两端对齐；一级标题黑体；图表题居中
- 原位覆盖受 PDF 原文本框约束，本轮落地字体分工/缩进/对齐/标题层级/图注居中；1.5 行距留作“允许译块扩展”的下一步，不靠 CSS 硬撑
- 正文改 `Times New Roman + SimSun`，标题改 `Times + SimHei`，图注 `Times + 微软雅黑`；正文首行两个全角空格缩进；CJK 禁则与英文整词断行保留
- GaP 真机：标题自然两行、正文宋体缩进两端对齐、节标题左对齐；完整译文对话框合并碎片段落。测试 233 通过 / 2 跳过
- 备注：长图注定位失败时仍进“完整译文/旁阅读”，不做错误几何覆盖；下一步做段落级纵向扩展以支持 1.5 行距

## 2026-11-28（阅读器侧边工具 + 中文选区）
- 用户痛点：连续滚动后顶部工具栏滚走；侧边缺少快速拖动；中文单页下无法高亮/问 AI（旧代码问 AI 还会强制退出翻译）
- 新增 `ReaderScrollRail`：固定右侧拖动条，自动解析真实滚动容器，聊天/缩略图打开时左移；拖动/点击/键盘均可
- 新增浮动「阅读工具」气泡（页码 select、中文对照、问 AI 三项），顶部滚出 160px 后出现，Esc/外部点击关闭
- 中文选区：`TranslationInk` 加 ink id/page，`translation-selection.ts` 句对齐→比例映射，中文工具栏「高亮/问 AI」；高亮按英文 quote 保存并在中文行显示黄底；ask AI 保持翻译不退出，quoteText 用英文 source
- 真机：拖动条从第 1 页拖到第 29 页、气泡展开/页码/问 AI（聊天打开后翻译仍在）、中文选区工具栏均验证；高亮保存后的行黄底与引用精度待冷缓存复测
- 测试 243 通过 / 2 跳过；实现文件 `reader-scroll.ts`/`reader-chrome.tsx`/`translation-selection.ts` + index/translation-page/highlight-match 接线

## 2026-11-28（译文 fallback + AI 停靠 + 气泡拖动）
- 用户反馈第 9 页译文已有但只在完整译文/旁阅读；定位原因是全文 locator 或 DOM 探针失败。新增 source-block 行矩形 fallback + `isTranslationAreaSafe` 安全复核，排版按去缩进/0.85/0.7 字号重试
- 问 AI 从右侧浮窗改为 420px 全高停靠栏（无圆角/阴影，左边框），阅读区 margin/专注宽度同步让位；气泡与滚动条偏移联动
- 阅读工具气泡可拖：localStorage 保存位置，4px 阈值区分点击/拖动，自动 clamp 并避让 AI 停靠栏
- 用户反馈气泡拖不动/关不掉、AI 打不开后关不掉：把拖动钩子从标题栏扩大到整个展开面板（控件除外），关闭按钮换成明确「×」并 stopPropagation；AI 按钮在打开后变「关闭 AI」，顶部/侧栏也提供关闭入口
- 测试 246 通过 / 2 跳过；新增 translation-fallback 测试。DSH 重启后新桌面输入策略拒绝对 Host 窗口注入，仍需用户手动复测第 9 页、停靠栏和气泡位置

## 2026-11-28（中英高亮同步）
- 用户反馈中文高亮的黄色范围和选中的字词不是同一段；中文高亮应同步到英文页面
- 根因：中文→英文用全局字符比例，可能落到别的句子；中文页只按整行加底色
- 改为句级对齐（中文/英文句索引比例 + 英文完整句边界）；高亮保存可选 `zhQuote/zhBlockId`，Host 笔记写入 `<!-- zh:… -->`，中文页用精确字符区间上色；英文选区有译文时反查中文锚点；旧高亮按比例回退
- 测试 249 通过 / 2 跳过；新增 `highlightedRanges`、`mapSourceQuoteToChinese` 和笔记 roundtrip 测试

## 2026-11-28（界面自检入口）
- 用户要求不修改 Computer Use 宿主权限，改用插件内自检；新增「诊断 → 运行界面自检」和 `Ctrl+Alt+Shift+D`
- 自检用 DOM click/PointerEvent 驱动真实气泡/AI 控件：展开、拖动、收起、开 AI、关 AI；结果固定右下角，不注入系统输入、不调模型、不写笔记
- 自检结束恢复滚动位置和 localStorage 气泡位置（resetKey 重读）；249 项单测通过

## 2026-11-28（长引用与 AI 开关跳页）
- 用户选中长段落后右侧引用只显示前半段：根因是 quote chip 400 字、Host prompt 1200 字截断；改为 12000 字，用户消息/chip/prompt 都保留完整选区
- 打开/关闭 AI 时页面闪烁并跳页：新增页顶锚点 capture/restore，统一 `updateChatDock` 入口，在宽度/缩放重排后多次恢复 page+offset；保留旧 canvas 减少白闪
- 249 项单测通过；仍受 DSH 宿主输入限制，实际点击/滚动需用户或界面自检验证

<!-- 模板：
## YYYY-MM-DD
- 做了什么：
- 对齐需求（FR ID）：
- 明天第一步：
-->
