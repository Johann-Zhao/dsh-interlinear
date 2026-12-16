# 科研工作台 Research Desk

DeepSeek Harness 插件（DSH Host + Client）：**导入论文 → 连续滚动阅读与按页中文对照 → 划高亮 → 随时问一个「读过全文」的 AI（引用经原文核验）→ 生成带证据的结构化摘要 → 归档进 Obsidian**。

> **当前状态（2026-12-16，v0.1.0 开发版）**：导入、三栏论文库、连续滚动阅读、整页中文对照/中文单页、离线词典与划词翻译、高亮（含中英锚点）、右侧流式问 AI、引用核验、结构化摘要、Obsidian vault 归档已落地并可用。本轮在可信 AI/数据安全与快速滚动渲染调度基础上，继续改进了 PDF 阅读器：缩放/适配即时可见且按鼠标或视口中心锚定，放大后居中并可横向滚动/拖拽平移，支持连续滑块、Ctrl+滚轮、快捷键、抓手/空格/中键拖动和吸顶工具条；`paper.open` 直接下发已完成解析的每页尺寸以减少首屏额外工作。
>
> **测试基线（2026-12-16 收口）**：Vitest **47 个测试文件通过 / 1 个跳过，485 通过 / 2 跳过**；`npm run check`（tsc + biome lint + vitest）全通过；`npm run build` 通过（`lib/index.js` 226.2 KB、`lib/client.js` 642.8 KB、`lib/client.pdf.js` 2797.6 KB）。本轮证据以离线单测/类型检查/lint/构建 + CUA 真机交互走查为主；**真实 DeepSeek 模型的黄金集评测、完整 E2E/CI 等尚未完成**，详见 [docs/16](docs/16-可信AI与数据安全改进.md)；快速滚动见 [docs/17](docs/17-连续滚动快速翻页性能优化.md)，缩放/平移走查见 [docs/18](docs/18-文档阅读器缩放平移体验优化.md)。
>
> **Obsidian vault 位置（已决策）**：自动探测 Obsidian 当前打开的库（读 `%APPDATA%/obsidian/obsidian.json`）；本机为 `<vault-path>`，可在设置/配置中改。插件只写 `<vault>/Research/` 命名空间，不碰你其他笔记；笔记与 PDF 副本是用户资产，删除插件不影响它们。

## 这是什么

把一篇论文**读进去、问明白、留下来**：

1. **导入**：拖拽 PDF、文件选择器多选、「导入 PDF」按钮、按绝对路径或文件夹导入；解析文本层、抓元数据、去重、关键词分类，发布到 `<vault>/Research/Papers/<id>/`（笔记 + PDF）。
2. **论文库**：Zotero 风格三栏——左侧智能集合（全部/待读/在读/已读/有摘要/有高亮）+ 标签云；中间可排序/搜索列表；右侧详情（元数据、标签、摘要状态、高亮数、进度、笔记路径）与「打开阅读 / 在 Obsidian 打开」。
3. **阅读**：Word 式连续滚动（可见页 ±1 懒渲染）、缩放/平移、专注阅读、页面缩略图、PDF 内部链接、全文搜索逐处跳转、自动续读上次页码；右侧滚动条与滚出顶栏后的可拖动「阅读工具」气泡。缩放按钮/滑块/Ctrl+滚轮/Ctrl+±0 即时预览、不等重光栅化，以鼠标或视口中心为锚点，停稳后才高清重绘；放大后可用抓手、空格或中键拖动，Shift+滚轮/触控板/滚动条横向浏览，适配可回到居中完整宽度；工具条吸顶。
4. **中文阅读辅助**：顶部「中文对照」打开后左原页、右中文页同版式滚动，**只翻译当前停留页**并页级缓存；可切「中文单页」全宽读中文；课件/公式/图表保留英文原样（保守跳过）。选中英文单词/短语走内置离线词典，句子走模型；中文译文可选区高亮、向 AI 提问。
5. **高亮**：选中文字点「高亮」写入笔记 `## 高亮`（`> 原文（p.N） ^hl-NN` + 可选字符区间 `<!-- span: … -->` + 可选中文锚点 `<!-- zh: … -->`）；再次选中**同一选区**（或双向覆盖 ≥0.9）才显示「取消高亮」，在已高亮句内选一个词/子串是新增一条高亮而不是误删。
6. **问 AI**：右侧 420px 停靠栏，`chat.start` + 400ms 轮询流式显示；问答前预读整篇论文，回答引用经本地原文核验后才显示为可信卡片；多轮追问带最近 6 条历史（只取当前对话面板的消息列表；切换/重新打开论文会重置对话）。
7. **摘要**：六字段（一句话/问题/方法/实验/贡献/局限）结构化生成，逐字段 evidence 经原文核验后只给已核验项追加 `[p.真实页]`；超预算长文整页分块 map-reduce，不静默截断。
8. **归档**：笔记为 schema 2 的 Markdown + YAML frontmatter；插件只改约定区块与字段，保留用户自有内容；标签（最多 5 个）与阅读状态（待读/在读/已读）手动保存。

> **范围说明（2026-12-16 更新）**：v2.0 起初写过「不做段落中英对照」；**自 2026-11-28 起已实际交付整页中文对照与中文单页**，该能力现属当前范围并取代旧表述（见 [docs/00 范围更新](docs/00-总规划.md)、[docs/14](docs/14-连续滚动与按页对照翻译.md)、[docs/15](docs/15-中英对照原位排版与渐进翻译计划.md)、[docs/16](docs/16-可信AI与数据安全改进.md) 与 ADR-0009/0010）。它不等同于 v1 的三遍精读或逐段句对齐双语精排；**中英句级 source span 的真正语义对齐仍是下一步**。
>
> **当前明确不做/尚未做**：三遍精读法、5C 卡、人写门禁、计时、图表卡、自建知识图谱/向量库。尚未实现：真实模型黄金集评测、句级中英对齐、跨块/跨页选区、组件完全拆分、Playwright/E2E/CI、vault 完全单源迁移、AI 摘录一键落盘、「我的判断」字段、自动阅读状态、元数据编辑 UI、PDF 丢失重定位、inbox 监视、卡片视图、DOI/arXiv 粘贴导入等。完整清单见 [docs/16 §6](docs/16-可信AI与数据安全改进.md)。

## 交互约定（现行，以源码为准）

| 场景 | 行为 |
|---|---|
| 普通阅读选中英文 PDF 文本 | 浮条显示「高亮 / 取消高亮」+「翻译」；选中 1–3 个词先查离线词典命中即不调模型，句子走模型翻译，译文显示在页面空白区（四边太窄时回退紧凑浮层），点空白或 Esc 关闭 |
| 选中文字恰为已保存高亮的同一选区（同页、offset 双向覆盖 ≥0.9；无 offset 的旧高亮用规范化文本/词多重集回退） | 第一个按钮变橙色「取消高亮」，点击删除该条；也始终可在展开的高亮列表点「删除」 |
| 在已高亮句内选一个词、短语、部分重叠或另一处重复句 | 视为**新增**一条高亮（保留原高亮），不显示「取消高亮」；offset 存在时完全以区间为准，不靠文本相似度猜 |
| 中文译文页选中文本（AI 面板未开） | 浮条显示「高亮 / 取消高亮」+「问 AI」；保存中文实际选区 `zhQuote/zhBlockId` 作为中文页精确锚点；映射出的英文句是按句数/位置启发式，不保证语义等价 |
| 缩放/拖动 | `−`/`+` 按档位、百分比右侧滑块 50–300% 连续拖；`适配` 回适配宽度居中。`Ctrl/Cmd + =`、`-`、`0` 或 `Ctrl+滚轮`（指针为锚）；`✋ 抓手` 开启后左键拖，或随时按住空格/鼠标中键拖；`Shift+滚轮` 横向滚。缩放按上次光栅 bitmap 即时 CSS 预览、停稳后只重绘可见页，旧图保留到新图替换 |
| 问 AI | 独立按钮（阅读工具栏 / 阅读工具气泡 / 关闭 AI 按钮），不在选区浮条里；面板是工作台右侧全高停靠栏，阅读区自动让出宽度 |
| 对话面板打开时选中文本 | 选区直接成为输入框底部「引用 p.X：…」chip（不自动发送）；先选中再点「问 AI」也会自动带入。引用上限 12,000 字符，chip 可滚动查看完整内容；删除 chip 点 × |
| 发送/追问 | Enter 发送、Shift+Enter 换行；客户端把当前面板最近 6 条对话消息随 `chat.start` 发送（prompt 内每条再截到 4,000 字符）；关闭再打开同篇对话保留消息，切换/重新打开论文时面板消息重置，历史只随当前消息列表携带 |
| AI 回答完成 | 正文中已核验引用为 `[p.真实页]`，未核验标记为 `[未核验]`；消息下方证据栏显示绿色「✓ 已核验 · 第 N 页」卡片（附原文短引文，点击跳真实页并高亮原文）或橙色「⚠ 未在原文核验」卡片（原因 + 模型声称引文预览，不呈现为正常引用，最多提供按模型标注的纯跳页链接）；证据栏头显示「已核验 X 条 · 未核验 Y 条」 |
| 上下文状态 | 预读卡/状态行只在完整覆盖时写「已读入全文 N 页」；超预算时写实际可附范围与省略页数/估算 tokens；回答完成状态写「回答完成 · 附上 x/y 页（受限） · 已核验 X 条 · 未核验 Y 条」 |
| 摘要 | 顶部「生成摘要」→ 写入 `## 摘要`（`summary: ai`）；卡片「编辑」→「保存到笔记」（`summary: edited`）；再次生成若已手动编辑先确认覆盖；「无高亮继续生成」不阻断；生成后状态行/卡片显示 `notice`（全文单次或分 K 段、核验通过数、未核验数、缺失字段等） |
| Esc | 只关最上层：选区浮条 → 翻译浮层 → 笔记预览 → 缩略图 → 阅读工具气泡 → 中文对照 → AI 面板（按当前打开者取先） |

## 已实现能力与证据（2026-12-16）

| 能力 | 状态 | 要点/入口 |
|---|---|---|
| 论文库与导入 | ✅ | 三栏库、智能集合/标签/搜索/排序、详情与 Obsidian URI；拖拽、文件选择器多选（4MB 分块上传）、按路径、文件夹（不递归）；入库与发布串行化；重复不覆盖 note，但补缺 PDF/缺 note；vault 发布成功才报 `created` |
| vault 数据层 | ✅ | 自动探测当前打开的库（本机 `<vault-path>`）；只写 `<vault>/Research/`；schema 2 frontmatter；`## 摘要` / `## 高亮` / `## AI 摘录` 区块；`## AI 摘录` 目前只保留模板区块（无问答一键写入 UI）；`npm run backup:vault` 整库手动备份；写前自动备份每篇最近 10 份（见下） |
| 连续滚动阅读 | ✅ | 全部页纵向排列、离屏卸载；**单并发优先级渲染调度**：快速滚动只紧急画当前页/当前实际可见页并 Abort 旧页 RenderTask/TextLayer，停稳 120ms 才预取邻页；RPC 取页文本不占渲染槽；非翻译模式关闭 graphics 记录；单页 8M 像素上限；稳定页 ref 避免全量重绑；滚动条 mutation 合并 rAF；缩放 50%–300% + 适配；专注阅读吸顶、页脚翻页；当前页防抖写 `last_page`，重开续读（实现说明见 [docs/17](docs/17-连续滚动快速翻页性能优化.md)） |
| 导航与搜索 | ✅ | 页码/缩略图侧栏（8 页一批渐进缩略图）；PDF 内置目录链接覆盖层跳页/外链；全文搜索跨页命中、逐处 `◀ n/N ▶` 跳转、当前命中橙色；右侧拖动滚动条；滚出顶栏后的「阅读工具」气泡含页码/中文对照/问 AI，可拖动并持久化位置 |
| 整页中文对照 | ✅（可用，版式实验态） | 顶部「中文对照」：左原页右中文页；只翻当前停留约 500ms 的页，不预译/不整篇；页级缓存 `<vault>/Research/.research-desk/translations/<id>.json`（PDF mtime/parser/提示词/术语版本/页 hash 失效）；「中文单页」全宽；「包含参考文献」开关；「重新翻译本页」；公式/表格/作者区/图内标签/旋转页边保守保留英文；译文原位覆盖依赖文本层匹配与 fallback 几何，版式仍属实验态（详见 docs/14、docs/15） |
| 划词翻译/离线词典 | ✅ | 1–3 词先查 ECDICT 离线词典（4 万词，MIT，构建时复制进 lib/resources），命中不调模型；整句/段落走模型并带术语一致性；译文可展开「完整译文」对话框（合并碎片、1.85 行高）；缓存按文本/上下文/提示词版本 |
| 高亮 | ✅ | 笔记区块 + `^hl-NN`；精确 `span` 区分重复词；旧高亮 quote 回退；高亮层独立重绘不重渲染页面；点列表跳页；删除/取消后即时更新；中英锚点：英文选区在有译文时可保存保守的 `zhQuote/zhBlockId`，中文选区保存用户实际中文选区；无 `span` 的旧高亮或中文近似映射的局限见下 |
| 问 AI | ✅ | 打开论文自动预读（`context.prepare` 缓存 + UI 状态）；右侧 420px 全高停靠栏；`chat.start/poll` 流式；`parseChatQuestion` 透传 `quoteText`（≤12,000 字符）/`quotePage`/最近 6 条历史；`createGateway` 懒获取 LLM，使用 `config.model`（默认 `deepseek-flash`）；多轮、Markdown 渲染、关闭 AI；模型不可用给明确错误 |
| 可信引用 | ✅（离线核验） | 模型按 `[p.N]「原文逐字短引文」` 输出；`finalizeChatAnswer` 用 `QuoteBinder`（exact → normalized → substring）在真实页文本核验；引文最小 4 个归一化字符、含省略号拒绝、substring 档需覆盖 ≥80%；错页纠正为真实页并标 `claimedPage/pageMismatch`；未核验在回答中清成 `[未核验]` 并移除伪造引文，结构化 `EvidenceCitation[]` 保留原因；UI 绿色已核验卡（点击跳页+高亮原文）/橙色未核验卡（原因、仅模型标注跳页）；状态显示已/未核验计数 |
| 上下文预算与透明 | ✅ | `CONTEXT_CHAR_BUDGET = 600_000`、`CONTEXT_TOKEN_BUDGET = 180_000`；`estimateTokens`（CJK≈1 token/字符，其余≈4 字符/token，另加 8）；`buildContextSelection` 整页顺序装入、超任一预算停止、不发送半页，返回 `ContextCoverage`（totalPages/includedPages/omittedPages/sentChars/totalChars/estimatedTokens/truncated）；prompt 末尾列出未附页提示；79 页约 324k 字符英文论文可整篇进入一次问答；`context.prepare` 的 `ContextSummary.coverage` 与 `ChatAnswer.context` 让 UI 区分「已读入全文」与「附上 x/y 页（受限）/省略了哪些页」 |
| 结构化摘要 | ✅ | 六字段 `{text, evidence:[{quote,page}]}`；`renderStructuredSummaryFields` 清除模型自写页码，只给已核验 evidence 追加 `[p.真实页]`；无证据且非「未明确说明」字段加 `（未附原文引文）`，未核验 evidence 加 `（有 N 条引文未在原文核验）`；整篇 prompt 超预算时 `generateSummary` 按连续整页分块 map → reduce（超大单页拆分不丢页），最终 evidence 用整篇真实页核验；返回并展示 `notice`（单次/分 K 段及覆盖页、缺失字段、核验通过数/未核验数、legacy 旧格式提示）；模型旧版扁平字符串仍兼容但标 `legacy` 且不冒充已核验 |
| 标签/状态/笔记预览 | ✅ | 「笔记 ▾」展开摘要、标签输入（逗号分隔，最多 5 个）、状态下拉（待读/在读/已读）、「保存元数据」写回 frontmatter；「笔记预览」只读弹层；**状态不自动变化**（打开不会自动改在读，生成摘要不会自动改已读），由用户手动保存 |
| 数据安全 | ✅（本轮重点） | 坏/缺失 YAML 自动写入一律拒绝并抛 `ERR_NOTE_CORRUPT`，原文件字节不动；每次实际覆盖前自动备份旧字节到 `<vault>/Research/.research-desk/backups/notes/<id>/<timestamp>-<随机>.md`，每篇保留最近 10 份，备份失败则拒绝写；`updateNoteFile` 每轮重读最新内容并 CAS，函数 patch（高亮）按最新内容重新计算，持续外部修改时报结构化错误不覆盖；笔记临时文件 + rename（Windows 短暂锁重试 5 次）；发布要求真实绝对源 PDF（否则 `ERR_FILE_MISSING` 不写半成品）、PDF 原子复制、已有 note 不覆盖但补缺 PDF、失败抛 `ERR_VAULT_PUBLISH` 可重试补发、duplicate 也补发布、`created` 仅以 vault 成功为准；导入串行化；id 白名单、`pdf_path` 必须落在 `Research/` 内（含 realpath 防符号链接逃逸，越界忽略回退约定路径）；上下文缓存键含 parser 版本/标题/作者并原子写、并发预读合并 |
| 开发自检 | 🛠 仅开发者 | 阅读页底部「诊断」折叠项里「运行界面自检」，或按 `Ctrl+Alt+Shift+D`；用 DOM 事件驱动气泡展开/拖动/收起、打开/关闭 AI 停靠栏，不注入系统鼠标键盘、不写笔记、不调模型；结果显示在右下角，结束恢复滚动位置与气泡位置。**这是开发验收工具，不是日常阅读按钮** |

### 可信引用与摘要核验怎么读

- **绿色「✓ 已核验 · 第 N 页」**：模型给出的短引文在论文第 N 页提取文本中真实逐字（按 exact/normalized/substring 规则）找到；点击跳到该页并用搜索高亮原文。若模型写错页但引文真实存在，卡片会显示「模型标注为第 M 页，原文实际在第 N 页」，并按真实页跳转。
- **橙色「⚠ 未在原文核验」**：原因可能是未提供引文、引文过短（<4 字符）、含省略号（不是连续原文）、与原文仅部分重合（substring 覆盖 <80%）、或原文中找不到（可能被改写/编造）。回答正文对应标记已变为 `[未核验]`，伪造引文文本已从正文移除；橙色卡片展示原因与模型声称的引文供排查，它不是正常引用，不触发原文高亮。模型所标页越界的未核验项只保留 `[未核验]`，不生成可点卡片。
- **摘要**：`[p.N]` 只由程序根据已核验 evidence 的真实页追加；模型自己写的页码先被清除。字段末尾的 `（未附原文引文）`/`（有 N 条引文未在原文核验）` 是显式提醒；生成后的 `notice` 给出整篇单次或分 K 段覆盖了哪些页、核验通过/未核验数量、是否缺失字段，以及模型是否退回旧版扁平格式（该情况下不做结构化核验，也不冒充已核验）。
- **核验的边界**：核验只证明「这段文字确实出现在原文该页」，不证明模型的结论在逻辑上必然由引文推出，也不保证推理正确；真实模型在诱导问题、长文、多轮下的编造率尚无黄金集评测。扫描版/无文字层页面、公式与多栏解析错误可能让真实引文无法被提取而标为未核验。`notice` 只随本次生成返回，不写入笔记；重新打开后只剩字段内的页码与行内未核验标记。

### 当前局限（如实清单）

- **模型质量未经真实黄金集验收**：本轮测试是离线单测与失败注入，LLM 用 fake；没有跑真实 DeepSeek 生成质量/成本/首字延迟评测，不应把「核验通过」理解为「回答一定正确」。
- **翻译与高亮**：中文选区的英文句映射按句数/位置启发式（句数不等时可能映射不到或映射到近似句），`zhQuote/zhBlockId` 保留用户实际中文选区用于中文页精确高亮，但中英并非句级语义对齐；选中文后发给 AI 的英文 quote 可能不完全对应；英文选区反向保存中文锚点只在句数相等且引文是完整句时保守进行。整页译文版式仍是实验态（受 PDF 文本框约束行距 1.15，图表/作者区保守保留英文，缺少完整段落旁注列表等，详见 docs/15）。
- **选区范围**：跨块/跨页选区不支持（中文跨块退化为首块并提示「跨段选择按首段保存」，英文跨页选区只取起始页）；重叠选区以字符偏移区分，但旧无 offset 高亮仍可能有歧义或「未定位」提示。
- **性能/组件**：`client/index.tsx` 仍是大组件的单体实现，未完成 hooks/组件化拆分；无 Playwright/真实 DSH E2E、无 CI；触摸板/窄窗/可访问性未系统打磨。
- **数据层**：vault 已是用户可见的真相源，但入库仍先写旧 `LibraryStore` 做去重、id 分配与元数据；`paper.updateMeta`/部分旧服务仍读旧库；旧库完全下线与 vault 单源迁移未完成。没有自动恢复备份的 UI；备份保留最近 10 份自动快照且不含整库手动快照的历史；上传失败会话清理与后台重试队列未做。
- **模型调用**：未实现用户取消、全链路 `AbortSignal` 透传与传输超时；单次问答为固定 400ms 轮询（客户端最多 900 次），历史只取当前面板最近 6 条。LLM 服务晚就绪时会懒获取，但若始终不可用只报模型不可用错误。
- **覆盖范围**：问答上下文超预算时只附前缀整页，省略页只给提示但不做检索召回；摘要 map-reduce 会增加调用次数与等待。`notice` 不落盘。

## 文档地图（先读这个）

| 文档 | 作用 |
|---|---|
| [`docs/00-总规划.md`](docs/00-总规划.md) | **项目宪法 v2.0** + 2026-12-16 范围更新：范围、核心流程、Obsidian 契约、AI 策略、成功定义 |
| [`docs/01-需求规格.md`](docs/01-需求规格.md) | 需求基线 v2：FR/NFR + 验收标准 + v1 废弃映射（历史基线；现状以 docs/16/README 为准） |
| [`docs/02-架构设计.md`](docs/02-架构设计.md) | 架构 v2：vault 数据层、高亮、上下文预读、对话、摘要、RPC |
| [`docs/03-开源复用矩阵.md`](docs/03-开源复用矩阵.md) | 能力 ↔ 开源件 ↔ 许可证 ↔ 复用方式 |
| [`docs/04-开发流程与规范.md`](docs/04-开发流程与规范.md) | 分支/提交（含小步提交）/测试/发布 |
| [`docs/05-路线图与WBS.md`](docs/05-路线图与WBS.md) | WBS v2：M1–M7 + 文末「2026-12-16 进展快照」 |
| [`docs/06-测试与质量计划.md`](docs/06-测试与质量计划.md) | 测试层级、黄金集、v2 测试重点 |
| [`docs/07-使用手册.md`](docs/07-使用手册.md) | **当前版本操作手册**：安装→导入→三栏库→续读→阅读→高亮→中文对照→问 AI→摘要→标签与 vault 笔记→备份恢复→排障→开发自检 |
| [`docs/08-v0.1发布说明.md`](docs/08-v0.1发布说明.md) | v0.1 发布口径与检查单（历史开发版说明） |
| [`docs/09-范围变更-v2.md`](docs/09-范围变更-v2.md) | 2026-10-20 v2 范围重写的历史变更记录 |
| [`docs/10-开源方案对照.md`](docs/10-开源方案对照.md) | 功能 ↔ 开源方案（pdf.js/remark/react-markdown…）与采纳顺序 |
| [`docs/11-论文库与导入重设计.md`](docs/11-论文库与导入重设计.md) | 参考 Zotero 的三栏论文库 + 导入方式设计（**已实施（M7）**，保留历史设计与决策） |
| [`docs/12-科研工作台阅读体验改进计划.md`](docs/12-科研工作台阅读体验改进计划.md) | T0–T7 阅读体验改进计划 + 实施状态与冲突吸收 |
| [`docs/13-阅读基线-T0.md`](docs/13-阅读基线-T0.md) | 阅读回归样本、诊断计数与 T1/T3 验收用法 |
| [`docs/14-连续滚动与按页对照翻译.md`](docs/14-连续滚动与按页对照翻译.md) | 连续滚动 + 按页实时中文对照、中英锚点、AI 停靠与自检入口的实现记录与缓存/token 口径 |
| [`docs/15-中英对照原位排版与渐进翻译计划.md`](docs/15-中英对照原位排版与渐进翻译计划.md) | 截图驱动的原位排版计划、中文单页、中文论文式排版与未完成项 |
| [`docs/16-可信AI与数据安全改进.md`](docs/16-可信AI与数据安全改进.md) | **2026-12-16 本轮收口**：优先级计划、每项架构/符号、验收与测试证据、已知限制与下一步 |
| [`docs/17-连续滚动快速翻页性能优化.md`](docs/17-连续滚动快速翻页性能优化.md) | 快速滚动卡顿/白页的根因、渲染调度/取消/像素预算/React 提交优化、测试与手工验收项 |
| [`docs/adr/`](docs/adr/) | 架构决策：0001 插件形态、0002 复用优先、0003 数据形态、0004 引用绑定器自研、0005 pdfjs-dist、0006 Host RPC 调试、0007 Obsidian 数据层、0008 全文预读、[0009 上下文预算与引用核验](docs/adr/0009-context-budget-and-evidence-verification.md)、[0010 vault 持久化安全](docs/adr/0010-vault-persistence-safety.md) |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本变更（2026-12-16 本轮在顶部 Unreleased） |

## 开发命令

环境：Node.js ≥ 22 + npm（`package.json` engines）；不需要 Python、全局构建工具或额外运行时依赖。首次用 `npm install` 安装工作区依赖。

```bash
npm install

npm run check      # 类型检查（tsc）+ lint（biome check）+ 全部 Vitest 单测
npm run test       # 只跑 Vitest 单测
npm run lint       # biome check src tests scripts
npm run typecheck  # tsc -p tsconfig.json --noEmit
npm run build      # esbuild 构建 Host / Client / PDF chunk 到 packages/research-desk/lib，并复制离线词典
npm run backup:vault  # 把 <vault>/Research 整目录复制到 <dataRoot>/backups/research-<UTC时间戳>/
```

- `npm run check` 在 2026-12-16 收口时全通过：**477 通过 / 2 跳过**（46 个测试文件通过、1 个跳过）；`npm run build` 通过。`docs/16 §4.2` 记录上一轮可信 AI/安全验收，`docs/17 §3` 记录快速滚动性能测试（当时 476 条；后续新增 1 条查词回退回归测试）。
- 离线单测不需要真实模型/网络；部分测试在缺少 PDF fixtures 时会自动跳过（`2 skipped`）。
- `npm run backup:vault` 无第三方依赖，只复制不删除；可传显式 vault 路径：`node scripts/backup-vault.mjs "<vaultRoot>"`。默认 dataRoot 为 `%USERPROFILE%\Documents\ResearchDesk`（脚本可用 `RESEARCH_DESK_DATA_ROOT` 覆盖）；脚本优先读 `<dataRoot>/settings.json` 的 `vaultPath`，回退 `Documents/Obsidian Vault` 或本机已知库。目标已存在时会报错退出，不覆盖旧备份。

## 安装 / 更新到 DSH desktop profile

本机 profile：`<local-path>`。当前安装方式是**本地链接**：`profile/package.json` 的 `dependencies` 里有 `"@local/research-desk": "link:<local-path>"`，`dsh.profile.bundles` 含 `@local/research-desk`，`profile/node_modules/@local/research-desk` 是指向本仓库 `packages/research-desk` 的 Junction；仓库 `packages/research-desk/cordis.patch.yml` 注册 Host 行 `research-desk`，Client 半由 `package.json` 的 `dsh.client` 声明。插件没有独立服务/数据库。

更新步骤（改代码/拉取后）：

```powershell
cd "<local-path>"
npm install        # 仅依赖变化时需要
npm run check      # 类型检查 + lint + 测试
npm run build      # 产出 packages/research-desk/lib/{index.js,client.js,client.pdf.js,resources/dict.json}
```

然后用 DSH 的 `plugin_manager` 对 `include:research-desk` 先关再开（`set_plugin(..., enabled:false)` 再 `enabled:true`）：**不需要重启 Harness**，Host 会重新 import bundle，页面自动重载使用新客户端。若页面未刷新，手动刷新当前 DSH 页面；若改了 profile 配置，重新开关插件或重启 DSH。换机/重装时：在目标 profile 中把 `@local/research-desk` 以本地路径链接加入 `dependencies`、加入 `dsh.profile.bundles`（即本机 `profile/package.json` 的现状），`npm install` 使 `node_modules/@local/research-desk` 指向本仓库包，再启用插件；本仓库不修改你的 profile 配置。

## 目录结构

```
packages/research-desk/
├── src/host/                    # Host（Node，ESM）
│   ├── index.ts                 # 插件入口、createGateway（LLM 懒获取/chat.start/摘要/导入串行化）
│   ├── rpc.ts                   # RPC 分发、parseChatQuestion、id 白名单
│   ├── vault/                   # config/note/publish/highlight/reader/context/chat/summary/library/search/upload/migrate/index-store
│   ├── evidence/binder.ts       # QuoteBinder（ADR-0004；问答/摘要核验复用）
│   ├── ingest/                  # PDF 解析、元数据处理、去重入库
│   ├── llm/                     # LlmTextPort、DSH 适配器、prompts、JSON 解析
│   ├── translate/               # 划词/整页翻译服务与缓存
│   ├── lookup/                  # 分层查词（离线词典等）
│   ├── services/ store/ notes/  # 旧库兼容、元数据与历史笔记服务
│   └── content/ read/ classify/ # PHM 术语包、5C（deprecated 不暴露入口）、分类
├── src/client/                  # Client（React 18 页面；构建为 __ModuleLoader__ chunk）
│   ├── index.tsx                # 工作台页面：论文库/阅读器/选区/中文对照/问 AI/摘要/诊断
│   ├── chat-evidence.ts         # 引用核验卡片、计数、覆盖范围与状态的纯展示模型
│   ├── highlight-match.ts       # 高亮 toggle 判定（同选区/双向≥0.9/文本回退）
│   ├── library-view.ts          # 三栏论文库
│   ├── reader-chrome.tsx / reader-scroll.ts / reader-layout.ts
│   ├── translation-*.ts         # 中文选区映射、布局、覆盖层、fallback
│   └── pdf/entry.ts             # PDF chunk：pdf.js 文本层/渲染/高亮/搜索绘制/内链
├── src/shared/                  # 共享类型与纯函数（vault/rpc/errors/selection/…）
├── resources/dict.json          # 离线词典（ECDICT，MIT）
├── scripts/build.mjs            # esbuild 构建 + worker/wasm 内联 + 词典复制
├── cordis.patch.yml / locale / icon.svg
├── lib/                         # 构建产物（index.js / client.js / client.pdf.js / resources）
└── tests/                       # unit / integration / golden / manual / fixtures
docs/                            # 规划、需求、架构、ADR、WBS、测试、手册、16 收口
docs/adr/                        # 0001–0010
scripts/backup-vault.mjs         # 手动整库备份（Node 内置模块）
```

## 备份与恢复（摘要）

- **自动备份（本轮新增）**：每次插件实际覆盖已有笔记前，旧字节自动保存到 `<vault>/Research/.research-desk/backups/notes/<id>/<timestamp>-<随机>.md`，每篇笔记只保留最近 **10** 份；备份写不成功则该次覆盖不会发生。新建文件不产生备份；无变化的保存不写也不备份。恢复：退出/暂停插件写入，把目标时间点的备份文件复制回 `<vault>/Research/Papers/<id>/<id>.md`（先另存当前文件），在 Obsidian 确认内容。无自动恢复 UI/命令。
- **整库手动备份**：`npm run backup:vault` 将 `<vault>/Research`（笔记 + PDF + 缓存）复制到 `<dataRoot>/backups/research-<UTC时间戳>/`，只复制不删除；已有同名目标会报错退出。定期执行并根据需要把备份目录另行保存到安全位置。自动备份只有最近 10 份且仅笔记 `.md`，不能替代整库手动备份。
- 坏 YAML：插件拒绝自动写入并报 `ERR_NOTE_CORRUPT`（原文件不动）；请手修 `<id>.md` 开头的 YAML frontmatter 或从备份复制恢复后再操作。详见 [docs/07](docs/07-使用手册.md) 与 [ADR-0010](docs/adr/0010-vault-persistence-safety.md)。
