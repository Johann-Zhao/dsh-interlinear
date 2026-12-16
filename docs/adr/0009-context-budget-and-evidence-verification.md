# ADR-0009：上下文预算与引用核验（结构化 evidence + QuoteBinder，未核验明示）

- 日期：2026-12-16
- 状态：已接受（Accepted）
- 相关：`00-总规划.md` §4、`14-连续滚动与按页对照翻译.md`、`15-中英对照原位排版与渐进翻译计划.md`、`16-可信AI与数据安全改进.md`
- 承接：ADR-0004（引用绑定器自研）、ADR-0008（对话前预读全文，先不做 RAG）
- 源码：`packages/research-desk/src/host/vault/chat.ts`、`summary.ts`、`context.ts`、`host/evidence/binder.ts`、`host/rpc.ts`、`shared/vault.ts`、`client/chat-evidence.ts`、`client/index.tsx`

## 背景

2026-12-16 上一轮只读审查（Lead 存档的 host/client/product review）发现，旧实现与「回答带页码并回验」的产品口径存在三处实质差距：

1. **流式问答生产链路丢上下文**：客户端 `chat.start` 发送 `quoteText/quotePage/history`，但 Host RPC 只转发 `question`；`buildChatPrompt` 的引用/历史分支只在单测里被直接调用。用户选中文本提问、追问都没有真正到达模型；模型配置也写死为 `deepseek-flash`，忽略 `config.model`，且 LLM 只在 `apply` 时获取一次。
2. **上下文不透明且预算偏小**：对话按 120k 字符截断整页，摘要直接 `slice(0, 120_000)` 静默丢页；79 页约 324k 字符的论文无法整篇进入一次提问，UI 却容易让人以为 AI「已读全文」。
3. **页码合法 ≠ 引文可核验**：旧 `finalizeChatAnswer` 只校验 `[p.N]` 是否在真实页范围内，摘要只清洗越界页码；模型编造一句「原文」但配上合法页码时，UI 仍把它显示成可点击的普通页码引用。核实原文是 ADR-0004 绑定器的核心价值，却只用于旧 5C 预填。摘要也缺少逐字段证据要求。

本轮决定沿用「不引入 RAG/向量库、直接给全文」的 ADR-0008 路线，但把「实际附上了哪些页」变成显式数据（`ContextCoverage`），把「哪条引用被原文核验」变成结构化数据（`EvidenceCitation`），让 UI 只能据此展示，不能再以合法页码冒充已验证。

## 决策

### 1. 问答上下文：整页双预算 + 覆盖范围透明

- `host/vault/chat.ts` 导出：
  - `CONTEXT_CHAR_BUDGET = 600_000`（单次 prompt 的论文正文/模板字符预算）；
  - `CONTEXT_TOKEN_BUDGET = 180_000`（估算 token 预算）；
  - `estimateTokens(text)`：模型无关的保守估算，CJK 码点约 1 token/字符，其余约 4 字符/token，另加固定 8 的模板开销。
- `buildContextSelection(context, options)` 按页顺序整页装入，任一预算放不下即停止，**不发送半页**；返回 `{ text, coverage }`。`coverage: ContextCoverage` 包含 `totalPages / includedPages / omittedPages / sentChars / totalChars / estimatedTokens / truncated`。被省略的页同时出现在 `omittedPages` 与 prompt 末尾的提示中（`[提示：上下文预算不足，未附上第 … 页 / 共 N 页 …]`），要求模型只依据已附上的页面回答，涉及未附上部分时明确说明「已附上的部分没有提到」。
- 默认预算可容纳 500k 字符的英文论文与 79 页约 324k 字符的论文整篇进入一次 prompt；CJK 重的长文受 token 预算约束，超出时同样按整页截断并记录省略页。若某一页自身就超出预算，问答不发送该页的超预算片段：装入在该页之前停止，该页及其后页面全部列入 `omittedPages` 并附提示（摘要则会把超大单页再拆分，不丢页）。
- `context.prepare` 返回的 `ContextSummary` 带 `coverage`（`summarizeContext` 调用 `buildContextSelection` 的默认预算）；`ChatAnswer.context` 也携带本次回答实际使用的覆盖范围。
- **UI 展示约定**（`client/chat-evidence.ts` 纯函数，`client/index.tsx` 消费）：
  - 只有 `truncated === false` 且每一页都在 `includedPages` 中，才显示「已读入全文 N 页 · …k 字符 · 缓存命中/新建」；
  - 否则显示实际页范围（如「可随问题附上第 1–60 页 / 共 79 页（省略 19 页）· 约 … tokens · 超出单次上下文预算；长论文的定位可能不完整」），不出现「全文」；
  - 回答完成的最终状态显示「附上 included/total 页（受限）」或「附上 N/N 页」，并附「已核验 X 条 · 未核验 Y 条」。
- 会话输入边界（`parseChatQuestion` + `buildChatPrompt`）：`quoteText` 与 `quotePage` 经 RPC 透传到 `chat.start`/`chat.ask`，引用最多保留 **12,000 字符**（RPC 与 prompt 两处均截断）；`history` 最多最近 **6 条** user/assistant 消息进入 prompt，prompt 内每条历史截断到 **4,000 字符**（`CHAT_HISTORY_TURNS = 6`、`CHAT_HISTORY_TURN_CHARS = 4_000`）。空的可选字段不丢弃历史；非法的 `quotePage` 被忽略。
- LLM 获取与模型选择在 `createGateway` 中改为懒解析：`ctx.get('llm')` 服务晚就绪时可在首次使用时拿到；`startChat`/`askPaper`/`generateSummary` 使用 `config.model`（默认 `deepseek-flash`）与 `deepseek-account` provider，配置变化时重建适配器。

### 2. 问答引用契约：先逐字引文，再核验，再展示

- `CHAT_SYSTEM_PROMPT` 要求每条事实性结论紧跟固定格式 `[p.N]「原文逐字短引文」`（也接受中文弯引号/直双引号作为模型输出容错）：
  - `N` 必须是引文真实所在页；引号内必须是原文**连续逐字**短句，不改写、不概括、不拼接、不加省略号，长度约 4–30 个英文词或 8–80 个汉字；
  - 原文没写的内容明确回答「论文中没有提到」，禁止凭常识补充或给出无原文依据的页码；
  - 只依据本次附上的页面回答。
- `finalizeChatAnswer(context, answer, coverage?)` 用正则扫描回答中的 `[p.N]` 及其后可选引文，并从标记前的句段提取 `claim`（证据支持的结论句，最多末 200 字符），然后逐条调用 `verifyQuoteInPages(pages, quote, claimedPage, minChars = 4)`：
  - 核验基于 `QuoteBinder`（`host/evidence/binder.ts`）：先精确匹配，再归一化匹配（空白、连字符换行、连字/智能引号等），最后退回最长词窗 `substring`；大小写不同的原文再做一次小写重试并恢复原始大小写文本。
  - 额外护栏：引文归一化后少于 **4 字符**拒绝；含省略号（`…`/`⋯`/`...`）拒绝；`substring` 档必须覆盖归一化引文的 **≥80%**，否则拒绝（防止编造句搭上常见短语即通过）；核验先查模型声称页再查其余全部真实页。
  - 引文只出现在另一页时，`page` 取**真实找到的页**，`claimedPage` 保留模型标注页并设 `pageMismatch`，回答标记改写为 `[p.真实页]`。
- 输出 `ChatAnswer.citations: EvidenceCitation[]`（`shared/vault.ts`）：`verified`、`tier`（exact/normalized/substring）、`quote`、`matchedText`（原文实际片段）、`reason`、`claimedPage`、`pageMismatch`、`claim`、`id` 等。旧数据没有 `verified` 字段时按未核验展示，只有显式 `verified === true` 且页码为正整数才算已核验。
- **回答正文改写**：
  - 已核验：标记替换为 `[p.真实页]`（移除引号内引文，正文保持简洁；证据在卡片显示）；
  - 引文未核验（找不到/过短/含省略号/仅部分重合）：标记替换为 `[未核验]`，**删除伪造的引文文本**；若模型声称页在真实页范围内，仍生成一条 `verified: false` 的 citation 供橙色卡片与模型声称引文预览使用；声称页越界则不生成该卡片；
  - 没有引文的旧式 `[p.N]`：一律 `[未核验]`，合法页生成 `verified:false` 的条目（`reason: 未提供原文引文，无法核验`）；不删除正常段落，确保旧测试/客户端兼容的同时不把无证据的页码当可信引用。
- **UI 展示契约**（`client/chat-evidence.ts`）：
  - 已核验：绿色卡片「✓ 已核验 · 第 N 页」+ 原文短引文（优先 `matchedText`，回退 `quote`，折叠空白并截到约 100 字符）；若模型标错页附「模型标注为第 M 页，原文实际在第 N 页」。点击后跳到真实页，用现有 `paper.search` + `paintSearchMatch` 在该页高亮原文；搜索命中只取真实页的第一处，查询串来自 `matchedText/quote`、按 Host 120 字符上限裁剪，跳转带请求序号与当前论文守卫，定位失败降级为「已跳到第 N 页，但未能在该页定位到引文原文，未高亮」，不会跳回模型标错页。
  - 未核验：橙色卡片「⚠ 未在原文核验」+ 原因（如「未提供原文引文」「引文未在原论文中找到（可能被改写或编造）」「引文含省略号，不是连续的逐字原文」等），可选显示「模型声称的原文：“…”」。它不呈现为正常蓝色/绿色引用，不触发原文高亮；仅在声称页合法时提供「查看所标第 N 页」的纯跳页链接，并明确提示「仅按模型标注跳转，该引文未在原文核验」。
  - 消息区证据栏头部显示「已核验 X 条 · 未核验 Y 条」；没有 citations 的纯文本回答不显示证据栏。
- 兼容：旧的 `ChatAnswer.citations`（`{page,label}`）在客户端由 `buildCitationView` 统一归为未核验；`parsePageCitations` 保留为导出纯函数供测试/旧调用，但 `finalizeChatAnswer` 不再用它作为展示依据。

### 3. 结构化摘要：逐字段 evidence + 同一核验器 + 长文 map-reduce

- `SUMMARY_SYSTEM_PROMPT` 改为要求模型输出固定六字段（`tldr/problem/method/experiment/contribution/limitation`），每字段为 `{"text":"中文结论","evidence":[{"quote":"原文逐字短引文","page":2}]}`：
  - 引文逐字连续、不含省略号；页码填在 `evidence.page`（取自 `[第 N 页]`）；由程序追加页码，模型不自己写 `[p.N]`；
  - 没有依据的字段写「论文未明确说明」且 `evidence: []`；禁止编造引文/页码/结论。
- `renderStructuredSummaryFields(structured, pages)`：
  - 先 `stripModelCitations` 去掉模型擅写的 `[p.N]` 页码标记及其后紧随的引文（如「…」/“…”/ "..."）；
  - 对每条 evidence 调用与问答相同的 `verifyQuoteInPages`（minChars=4），只在字段末尾追加**已核验**的 `[p.真实页]`（去重保序）；证据发现于其他页时用真实页；
  - 无 evidence 且不是「论文未明确说明」类陈述，追加 `（未附原文引文）`；有未通过核验的证据，追加 `（有 N 条引文未在原文核验）`；统计 `verification: {total, verified, unverified}`；
  - 模型若返回旧版扁平字符串（`isStructuredSummary` 为假），仍可用 `parseSummaryFields` + 旧 `renderSummaryMarkdown` 生成，但会标记 `legacy: true`，notice 写「模型返回旧版扁平字符串，引文未结构化核验」，verification 为 0/0；不冒充已核验。
- **长文不再 `slice(0, 120k)`**：
  - 若整篇摘要 prompt 同时满足字符与估算 token 预算，走 `single` 单次调用（仍可能因模型输出不完整而按 `completeValidated` 重试一次解析/校验）；
  - 否则进入 `map-reduce`：`buildSummaryChunks` 按连续整页分块，使每块 map prompt 在预算内；单独一页超过预算时按字符二分切成多段并标「（续）」，**不丢页**；对每块调用 `SUMMARY_MAP_SYSTEM_PROMPT` 抽取带 `field/text/evidence` 的要点（`points`），把所有块要点按顺序合并为 notes 后做一次 reduce 调用生成最终结构化摘要；任一块无要点会在 notice 中警告；所有块都无要点则报 `ERR_MODEL_RESPONSE_INVALID`；
  - 最终 evidence 仍用**整篇真实页面文本**核验，而不是只信 map 阶段；reduce 若退回旧版扁平结构同样标 legacy。
- `GeneratedSummary` 返回 `mode: 'single' | 'map-reduce'`、`legacy`、`verification`、`notice`；`host/index.ts` 的 `generateSummary` 把 `notice` 随 `StoredSummary` 返回给 UI。`notice` 汇总：覆盖信息（「全文 N 页单次归纳」或「全文 N 页分 K 段归纳，覆盖第 … 页」+ 未抽到要点的段）、缺失字段、`引文核验 verified/total 条通过[，unverified 条未核验]`，或「模型未提供结构化原文引文（核验 0/0 条）」。UI 在生成后用状态行显示，并把 `summary.notice` 作为摘要卡片提示展示；若状态行已包含同一 notice 则不重复。
- 写入磁盘的仍是渲染后的 Markdown（`summary: ai`）；生成返回的 `notice` 不写入笔记 frontmatter/区块，重新打开后的卡片只保留字段内的 `[p.N]`、`（未附原文引文）`、`（有 N 条引文未在原文核验）` 等行内标注（`readStoredSummary` 不返回 notice）。这被记录为当前限制，而不是声称提示可持久恢复。

## 备选方案与否决理由

| 方案 | 否决理由 |
|---|---|
| 维持「页码合法即显示为引用」 | 无法对抗模型编造引文；审查证明合法页码会被当作已核验展示，直接违背产品「可回链、未找到要明示」的承诺 |
| 让模型自评/自核验引文或摘要 | 不可验证，等同没有核验；必须由本地真实页面文本的确定性匹配器判定 |
| 引文核验失败就整段丢弃回答 | 会让用户不知道模型说过什么、也无从排查；改为正文标 `[未核验]` + 橙色卡片保留原因与模型声称引文，且不呈现为可信引用 |
| 摘要继续截断到 120k 字符或只做 top-k 检索 | 长论文静默丢页会制造遗漏；ADR-0008 的全文注入路线在 60 万字符/18 万 token 预算内可整篇覆盖，超出用全页 map-reduce 保覆盖并透明 notice |
| 为长文引入向量检索 RAG | 单篇论文 + 页码回验场景收益低，新增 embedding/存储/召回不可解释性；若未来多篇对比/超长综述再单独立 ADR |
| token 计数依赖模型 tokenizer 或新依赖 | 目标是预算护栏与透明近似，不是计费精确值；CJK≈1、其他≈4 字符/token 的模型无关估算已留足安全边际，且真实预算以字符上限兜底 |
| 摘要继续只输出纯文本字段 | 无法逐字段核对证据；结构化 `{text,evidence}` 让程序可以只给已核验 evidence 追加真实页码，并对缺失/未核验显式标注 |

## 后果

**正面**

- 每条回答/摘要的页码标记都由真实页面文本核验结果生成；模型标错页会被纠正并注明；编造或改写引文在正文中标为 `[未核验]`，在卡片中说明原因，不再冒充可信引用。
- 用户与 UI 对「AI 这次到底读了多少页」有明确数字；79 页常见英文论文无需截断即可整篇问答，长摘要不再静默丢页。
- 选中提问、追问历史、12000 字符长引用在生产链路真正到达模型；模型配置尊重 `config.model` 且允许 LLM 晚就绪。
- 核验逻辑复用既有 `QuoteBinder`（ADR-0004），无新增依赖；纯展示规则抽到 `client/chat-evidence.ts`，可在 Node 环境直接单测。

**负面 / 风险**

- 核验只能证明「引文逐字存在于某页文本」，**不能证明结论在逻辑上由引文推出，也不能防止模型选对原文却做错误推理**；事实正确性仍需用户判断。真实 DeepSeek 模型在诱导问题、长文、多轮场景中的表现尚未做黄金集评测。
- token 估算为启发式；上限靠近预算的论文可能在某模型上实际超出上下文窗口（因此同时保留保守字符上限）。
- 长摘要 map-reduce 增加模型调用次数与首字等待，成本高于单次；notice 含分段/核验统计，但未持久化到笔记，刷新后仅保留行内标注。
- 提取文本质量决定核验上限：扫描件/无文字层、公式与多栏解析错误、OCR 缺失页可能使真实引文无法核验而被标 `[未核验]`；省略号或多段拼接的引文一律拒绝，即使内容真实。
- 问答与摘要仍是单轮请求-响应式验证，不跟踪模型流式输出中的未完成标记（流式阶段只显示文本，完成后统一核验并改写引用）。

## 验收与测试证据

- 离线单测（详见 `docs/16-可信AI与数据安全改进.md` 的测试证据表与最终 `npm run check` 结果）：
  - `tests/unit/chat-pipeline.test.ts`：RPC `chat.start` → `createGateway` → `startChat` → `buildChatPrompt` → LLM（fake）→ 核验回答的真实链路；覆盖选区与历史透传、12,000 字符引用完整、两轮追问历史、模型配置。
  - `tests/unit/vault-context.test.ts`（22 条）：预算常量与 79 页约 324k 字符整篇装入、500k 字符英文整篇、超预算 omittedPages 提示、CJK token 预算截断、prompt 引文/6 长历史保留、核验通过/编造/错页纠正/越界/过短/弯引号等。
  - `tests/unit/chat-evidence.test.ts`（38 条）：已核验/未核验卡片模型、计数、跳转高亮查询、覆盖范围与状态文案、摘要 notice 展示规则。
  - `tests/unit/rpc.test.ts`（19 条，全文件）：`parseChatQuestion`/`chat.start` 透传、12000 字符引用、空可选字段不丢历史、非法 id 拒绝。
  - `tests/golden/citation-golden.test.ts`（34 条，`b4b8453`）：30 条离线引用 golden 用例（逐字/归一化/子串≥80%/改写/编造/错页/省略号/过短/越界/旧式无引文/中文等）+ 1 条「至少 24 条不重复」守卫 + 3 条「论文中没有提到/禁止编造/未附页」prompt 契约。
  - `tests/unit/vault-summary.test.ts`（16 条）：结构化摘要渲染、未附原文引文/未核验计数、79 页约 324k 单次、长文 map-reduce 全块覆盖与 notice、重试/失败/空块/超大单页拆分/legacy。
  - 最终运行（2026-12-16）：`npm run check` 全通过，Vitest 44 个测试文件通过 / 1 个跳过、462 通过 / 2 跳过；`npm run build` 通过，详见 docs/16 §4.2。
- 未在本次离线验收中证明：真实 DeepSeek 模型生成质量与编造率、真实 PDF 上错误提取导致核验误拒/误收的比例、端到端首字延迟与 token 成本；这些列入 docs/16 §6「下一步」。
- 相关决策：ADR-0004（绑定器自研与 20+5+3 黄金集）、ADR-0008（全文预读不做 RAG）。本 ADR 的核验阈值（12000 字符引用、6×4000 历史、substring≥80%、最小 4 字符、0.9 高亮阈值不在此处）以当前源码常量与测试为准，若后续调整应同步更新本 ADR 与 docs/16。
