# 科研工作台 2026-12-25 审计后整改实施记录

> 基线：`feat/professional-translation` 的 `34747a4`（只读审计与文档纠偏见 [35 项闭环状态矩阵](2026-12-25-closure-matrix.md)）。本文件记录审计之后真正落盘的修复、自动证据、独立复核、仍未闭环项与真实验收边界。第一批代码提交截至 `f0361f7`；第二批续作与模型路由见第 6 节（代码/测试截至 `499e7d3`，最终干净复验见第 7 节）。

## 1. 这轮先发现了什么

审计不是“再补几个测试”，而是发现了多项会误导用户或写错数据的缺陷，且此前的时间线/文档把它们记成了完成。本轮先修高影响正确性问题，再做翻译/阅读器/导入体验；每一项都从失败场景或探针出发，补正式回归后才改代码。

| 发现（审计编号） | 问题 | 修复提交 |
| --- | --- | --- |
| E03 | 外部改 B 后内部保存 A：旧快照保留 B 旧内容，却按当前磁盘重算指纹，外部修改被永久固化，`fresh`/冷恢复都读不到，后续编辑 B 还会持续冲突 | `2240fbd` |
| A04 | 切篇后 B 的 PDF 加载窗口仍显示 A 的问答/引用/输入；`openPaper` 无打开代次（慢 A 可覆盖快 B）；摘要/高亮/预读/元数据迟到回包只按 paperId 或无校验 | `4a8619e` |
| A02 | Host 把静默 EOF、`finish.kind='length'/'max-tokens'` 等截断流当作完整回答，半截文本可被存成 AI 摘录；保存未绑定实际引用 | `f671071`、`5e3b903` |
| R05 | 缩略图把“保留 24 张”的集合当成“已加载”集合，总页数 >24 时淘汰页重新入队，`while(true)` 无限重渲染（100 页 500 批仍不终止） | `70fff41`、`db42d7c` |
| T07 | 页面部分命中缓存时，热路径丢弃已缓存块，仍等简报与缺失块全部完成才返回；新协议的 `pendingIds` 还会让旧客户端误判失败 | `a174b36`、`926fc18` |
| T09 | 停止/切页只改标志，不取消在途模型调用；停止后立即补译会与旧请求并发；离页后仍自动发起返修；划词/释义无超时 | `a51af04` |
| T03 | `state:'empty'` 且本地 `total>0` 时显示“右页已译 0/N 段 · 可读中文版式”；部分批次超时/模型不可用但已有好段时统一显示“模型没有返回全部译文” | `8f3dc2d` |
| R01/R02 | 新的锚点事务与旧“35% 中心页”恢复路径并存抢视口；改宽/Esc/右页异步增高不补偿；专注对照状态条在 `overflow:hidden` 的 pane 内不真吸顶，栏高变化挤正文，笔记/高亮面板从顶栏打开后不可见 | `5b50678` |
| L03 | 返回论文库只校验首屏，已加载第 2..N 行外部变化漏检；旧 cursor 可能已被 Host 淘汰；保存属性/状态后把多页列表截回 50 | `db42d7c` |
| L02/L04 | 「仅失败项可重试」只有文案无实现、非 PDF 静默丢弃、汇总不校验 total；`UploadStore.abort` 无调用，失败/放弃上传永久遗留临时 PDF/session | `d977d96`、`31885ae`、`273997c` |
| E02 | `fullText`/上下文冷建没有首次阅读计时，无法支撑“真实首次阅读时长”验收 | `ab8b6d5` |
| E05 | 干净检出记录停在 92 文件/868 条旧基线，无自动化脚本，主工作区残留旧 `sample-pdf.js`/类型与浏览器 stub | `59e05dd`、`f0361f7` |

## 2. 提交与改动

| 提交 | 条目 | 落盘内容 |
| --- | --- | --- |
| `2240fbd` | E03 | 快照保存逐文件指纹 `entries`；只有目标笔记是唯一变化时才增量补丁，读取前后核验高分辨率 stat；任何其它文件变化/新增删除都失效回退，禁止“旧内容 + 新指纹”。新增 4 条回归（外部改 B/普通 query/新增删除/同篇冲突）。 |
| `59e05dd` | E05 | 新增 `scripts/verify-clean-export.mjs` 与 `npm run verify:clean`：从已提交 HEAD 克隆到临时干净目录，检查 CRLF/PDF/旧样本，运行 `npm ci`、`check`、`build`、`test:browser`，失败保留现场。 |
| `70fff41`、`db42d7c` | R05 | 新 `ThumbnailScheduler`（单飞、pending/inflight/retained/evicted/failed 状态、代次取消、焦点重武装、局部失败重试）；`index.tsx` 接入，补 `chunkReady` 依赖、关抽屉/切篇取消、失败重试 UI；4 条真实浏览器回放（100 页第 80 页优先、有限批数、关闭取消、切篇清零、失败局部重试）。 |
| `f671071`、`5e3b903` | A02 | 新 `collectCompleteStreamText`：只有唯一 `finish(kind:'stop')`、finish 后无文本、最终答案非空才算完成；静默 EOF/截断/工具调用/取消/错误全部拒绝保存。`saveAiExcerpt` 绑定 job 记录的实际问题、模式及引用（quoteText/quotePage），伪造引用前缀被拒。新增 `chat-completion.test.ts` 30 条。 |
| `4a8619e` | A04 | `openEpochRef` + `resetPaperSessionUi`：在任何 await 前原子清空论文级 UI 并取消旧 Host chat；`paper.open`/lastPage/PDF 分块/高亮/摘要/预读/元数据/延迟页/页码保存全部绑定 `(paperId, epoch)`；离开论文/卸载取消任务，关闭停靠栏只隐藏。新增 5 项真实 Workbench 回放。 |
| `a174b36`、`926fc18` | T07 | `InlineTranslationResult.pendingIds` 延迟协议：有缓存命中且仍缺失时先返回已缓存块，客户端先 merge/emit 再只补 pending（每 id 每 run 最多延迟一次，重复 pending 报可重试错误）；随后加固为 `acceptDeferredPartial` 显式 opt-in，旧客户端仍得到旧式完整结果。 |
| `8f3dc2d` | T03 | `idle/empty` 且 `total>0` 归入“正在准备翻译”（无虚假完成/重试，仅真实 inFlight 才动画）；`InlineTranslationAttemptResult.error` 携带安全摘要（超时/模型不可用/取消/格式非法，不泄漏原文/提示），会话与工具条显示真实原因。 |
| `a51af04` | T09 | 每次翻译 run 独立 `AbortController`，`cancel/dispose/refresh/retry` 真 abort；`pump` 串行等旧 runner settle，停止后立即补译不再并发；被动离页不 abort 首轮、不自动发起返修，返页消费 `pendingRepair` 或退回普通 attempt；划词/释义 60s、lookup 30s deadline，连接 signal 透传到模型 provider；选词浮层有重试按钮、关闭即取消。新增第 20 条浏览器回放。 |
| `ab8b6d5` | E02 | 复用现有默认关闭 `diag()`：`text-read`（fullText/readText/open/page/identify 的 hit/rebuilt/miss、durationMs、pageCount、chars）与 `context-prepare`（hit/miss、整请求耗时）；白名单字段、无标题/路径/正文；新增 5 条诊断测试。 |
| `d977d96`、`31885ae`、`273997c` | L04/L02 | `UploadStore` 启动/开始上传时清扫过龄临时 PDF 与闲置 session，严格 base64；新增 `import.uploadAbort` RPC，分块/完成失败自动清理；客户端 `uploadPdfFile` 任一步失败/空文件时 abort，不掩盖原错。导入不再静默丢非 PDF（计入 `notProcessed`）、校验 total 与计数守恒；失败批次保留 File，提供「仅重试失败项 N 个」只重传失败项并合并计数，刷新失败独立显示「重新刷新」（不重传）。新增 2 条真实浏览器回放。 |
| `5b50678` | R01/R02 | 统一阅读锚点事务：宽度/外容器变化、Esc 关缩略图、右页异步增高与锚点上方页增高均按块内像素位置恢复；用户滚轮/触摸/键盘立即接管并取消待执行回写；事务期间 `updateVisiblePages` 门闸阻止过渡页保存/翻译/渲染。R02：专注对照状态行移入真实吸顶顶栏；状态栏单行固定最小高度、阅读状态/高亮状态固定槽避免正文位移；笔记/标签/高亮改为锚定顶栏的零高度 sticky 浮层（可滚动、×/Esc 可关）。新增 7 条真实浏览器回放。 |
| `4fba338`、`f0361f7` | 文档/E05 卫生 | 审计口径纠偏、35 项矩阵；移除旧 `sample-pdf.d.ts`/浏览器空 stub（生产构建已不生成/读取样本），同步 `tests/browser/README.md` 为 29 项三入口。 |

## 3. 独立复核与过程改进

- 对 `34747a4..a51af04` 做了独立只读复核（`.tmp/audit/review-wave1.md`）：在干净归档中定向 17 文件/237 条、browser 20/20、typecheck 通过；A04 未发现新泄漏/正常流程回归；A02 新完成判据与真实 DSH FinishReason 协议核对无冲突。
- 复核用基线旧客户端探针证明：新 Host 若默认返回 `pendingIds`，旧缓存客户端会把待续块记为失败并停住 → 已改为 **显式 opt-in**（`926fc18`），并在 Host 内部默认恢复旧式完整返回；旧客户端不丢兼容。
- 复核发现 A02 保存只按“引用前缀 + 尾问题”匹配，可被伪造 `引用 p.99` 绕过 → `5e3b903` 绑定任务实际 quoteText/quotePage/完整显示问题，并覆盖截断边界、多行/CRLF。
- 复核同时指出 L03 多页行为目前主要是纯 helper 单测，R05 的关闭只使调度结果作废而非物理中止 `renderThumbnails`，A02 客户端单次 RPC 仍无超时——均保留在残余边界。

## 4. 第一批自动验证（代码提交 `f0361f7`）

- `npm run -w @local/research-desk check`：**exit 0**。TypeScript 通过；Biome 检查 211 files，**0 error、95 warnings、137 infos**；Vitest **100 测试文件通过 / 3 skipped（103）**，**1011 条通过 / 10 skipped（1021）**。
- `npm run -w @local/research-desk test:browser`：**29/29 通过**（真实 React 18 + 真实 PDF.js + mock RPC；原有 10 项 + A04 5 + T09 1 + R05 4 + R01/R02 7 + L02 2）。清单与边界见 [tests/browser/README.md](../../packages/research-desk/tests/browser/README.md)。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **435.1 KB**、`lib/client.js` **1014.5 KB**、`lib/client.pdf.js` **2762.0 KB**。
- 干净检出复验（`npm run verify:clean`，最终提交前运行）：见下一节。

### 干净导出最终复验

- 在提交 `0dcfea9`（代码与文档齐备）上执行 `npm run verify:clean`（日志 `.tmp/audit/final-clean-verify.log`）：**exit 0**。
- 克隆内容：313 个跟踪文件，无 `node_modules`、无本机 PDF、CRLF 0；`npm ci` 安装 292 包；`check` 100 测试文件通过 / 3 skipped、1011 条通过 / 10 skipped；`build` Host 435.1 KB / Client 1014.5 KB / PDF chunk 2762.0 KB；`test:browser` 29/29；成功清理临时检出。
- 该命令从已提交 HEAD 重新克隆，不读取本机 PDF、node_modules、审查清单或真实 vault。其后只补充本复验段落到文档，代码与测试未变。

## 5. 35 项状态更新（第一批结束后：9/24/2）

审计基线（`34747a4`）：**4 项完成 / 29 项部分 / 2 项未开始**。整改后：

- **自动验收完成（9 项）**：T02、T04、T06、T08（审计前已有）；本轮升级 **A02、A04、R05、L02、E05**。
  - A02：完整流判据、引用/问题绑定、取消/孤儿/去重均有自动测试；残余为客户端单次 RPC 超时与真实模型未验，不再是“半截回答可保存”。
  - A04：慢 A/快 B、A→B→A、加载窗口隔离、立即发问不被清、离开取消任务有 5 条真实 Workbench 回放；残余是浏览器 mock RPC，不等于真实 Host/模型时延。
  - R05：有界调度 + 4 条真实浏览器回放（100 页虚拟夹具）；残余为在途 4 页缩略图渲染不能物理中止，只拒收结果。
  - L02：混合成功/重复/失败/非 PDF、刷新失败与仅重试失败项均有真实浏览器回放；非 PDF 仅展示原因不支持重试，批次仅当前连接会话内存保留。
  - E05：干净导出 `npm ci / check / build / test:browser` 通过（见复验），发布包无测试/样本，旧类型/stub 已清理；本机缺失的 Fast-RUA 人工样本 4 条仍跳过，**不计通过**，真实样本人工测试仍非全量。
- **部分完成（24 项）**：T01、T03、T05、T07、T09、E01、E02；D01、D02、D03、D04、A01、A03、E04；R01、R02、R03、R04、R06；L01、L03、L04、E03；E06。其中本轮有实质推进：
  - **E03** 关键指纹缺陷已修（`2240fbd`）；短期写入合并、每次全目录 stat/整索引重写、项目属性全扫仍在。
  - **T07** 部分命中先展示 + 旧客户端兼容已修；简报每次重读全文校验、同页请求 in-flight 合并、领域/术语变化直接测试仍缺。
  - **T03** idle/empty 误报与错误原因已修；简报/缓存/首批等待仍合并为一个准备态，断网/限流类浏览器回放仍少。
  - **T09** 真取消/串行/离页不返修/超时已做；鉴权/模型不可用不盲目重试、brief 准备接 signal、A/B 乱序划词浏览器回放仍缺。
  - **E02** 首次读取/上下文计时诊断已补；真实首次阅读时长尚未采集，无实测数据。
  - **R01/R02** 关键锚点与专注吸顶/浮层问题已修并有 7 条回放；R03/R04/R06 未在本次处理，R01/R02 整项仍按部分完成计。
  - **L03** 多页校验/新 cursor/保存不截断已修并有 7 条单测；真实多页重挂组件/Host 回放、筛选/排序/移出筛选浏览器验收未补；同连接切库未清 session/drafts；Host 快照仍只保留最近 8 个。
  - **L04** 客户端 abort、Host abort RPC、失败自清理与 24h 清扫已做；每文件仍 `scanWorkspace` 全库扫笔记，首次仍全库哈希，缓存仅进程内，无内存峰值/取消实测。
- **未开始/未实现（2 项）**：**T10**（同页并发/分批实验，先要真实顺序基线与费用授权，默认保持单路）、**L05**（论文库首屏降噪/容器宽度布局，尚未动工）。
- 其余仍为部分完成、尚未在本轮修复的审计缺口（优先级顺序供续作）：
  1. **D04** 客户端仍丢弃 `DocumentRef`，`paper.page/pdfChunk/search/chat/手动摘要` 未按期望文档身份校验；换绑/替换同名文件可能混用版本。
  2. **D01** override 确认后的二次外部改写 TOCTOU、手动摘要/属性/标签缺服务端写入意图；草稿未绑 vault root。
  3. **D02** 服务端不校验选择集、无“查看所选 N 篇（含未加载页）”、批量中途不随作用域中止；缺真实组件零写入回放。
  4. **D03** 状态 delta 无逐字段基线冲突、旧全量 `note.meta.set` 仍暴露；缺真实并发回放。
  5. **A03** `stepSearch` 迟到绘制未受 `searchTicketRef`/`citationJumpRef` 同代次保护；缺引文-搜索恢复的浏览器回放。
  6. **E04** 仍只有新版全绿，没有每个 P0 的“旧版失败、候选版通过”对照归档。
  7. **R03/R04/R06**：真实 pane 阅读宽度与 dock 下限冲突、840/1024/1366/1600 与 125% 缩放的验收；滚动仍全量与聊天输入整树重渲染及 20/100/300 页性能数据；真实可视区 bounds、焦点归还、中文高亮失配提示。
  8. **T01/T05**：媒体晚到先发可确定正文的降级与“两表 11 块/4 批”真实组件回放；跨页续表关联函数未接产品，Robo-Harness K1 p8/p27、Fast-RUA p5/p8 真实样本逐行验收缺失。
  9. **E01** first-paint 是 DOM 提交而非进入视口；已有中文的 attempt 不再发 first-paint；缺 click/extract-start 起点与客户端选句回放；关闭仅做到零额外 RPC/字段。
  10. **E06** 三笔纯抽离行为等价但主体仍大（`index.tsx` 约 7.5k 行、`library-workspace.ts` 约 6.0k 行），整项按部分完成。
  11. **A01** 真实微软拼音/输入法的桌面 IME 验收未做。
- 真实桌面与真实模型验收**仍未执行**：未知或未授权额度、未做隔离 desktop profile 覆盖/重载；运行中桌面实例直接操作会落入真实 vault。详见 `.tmp/audit/release.md` 第 5 节的可逆隔离方案与费用/授权条件。本轮所有“通过”均指自动测试/合成 PDF/mock RPC，不能替代真实模型质量、延迟、费用与真实 Obsidian/桌面验收。


## 6. 第二批续作（2026-12-25 晚，代码/测试截至 `499e7d3`）

用户追问“未闭环部分为何不继续完成”后，确认除真实桌面/模型需隔离与授权外，其余多数并非技术上不能做，于是继续第二批；随后用户追加要求：**科研工作台涉及到的模型全部改为 `deepseek-flash`，使用 DeepSeek 官方 API**。本轮提交（`482b43d..499e7d3`，8 个）：

| 提交 | 条目 | 落盘内容 |
| --- | --- | --- |
| `13f0576` | 模型默认 | `DEFAULT_TRANSLATION_MODEL`、`CRITIQUE_MODEL` → `deepseek-flash`（`DEFAULT_MODEL` 原已相同）；更新 chat/gateway/adapter/rpc 测试期望，保留显式配置覆盖能力（当前 desktop profile 未配置 Research Desk 覆盖）。 |
| `2cc71ad` | T09b | `selectTranslationStatusError` 保证错误字符串与 code 同源；`PageTranslationSnapshot` 新增 `errorCode/refreshErrorCode`，attempt/repair/refresh/抛错路径保留对应 code，成功/重试/取消/刷新清空；`BilingualPageStatus.errorCode` 与 `classifyInlineTranslationError`；`ERR_MODEL_UNAVAILABLE` 与鉴权/配置类（AUTH/CONFIG/CREDENTIAL/PERMISSION/FORBIDDEN/API_KEY 等）在 `inlineToolbarModel` 返回固定中文安全文案、`canRetry:false/canRedo:false`，超时/格式非法/内部/未知码仍可重试；取消态优先。定向 90 条通过。残余：`preparePaperBrief` 父 signal 未接（需 `host/index.ts` 调用处传连接 signal）；Host/provider 尚未产出专门鉴权/配置码，现有 DSH 适配器仍把失败映射为超时/不可用。 |
| `e72cf9e` | L05a | 新 `client/library/layout.ts`：`planLibraryColumns(width)`（≥1000 三栏、760–999 两栏、<760 单栏紧凑；null 预测量回退 1280，0/非法为紧凑）、`formatMatchCount`、`planLibraryFooter`、空态文案 helper；`library-workspace.ts` 用根容器 `ResizeObserver` + `useLayoutEffect` 测量，彻底移除 `window.innerWidth` 决策；库内面包屑/标题去重，列表头只显示“匹配 N 篇”，页脚仅确有下一页才显示“已加载 X / 共 Y 篇”，空库/无匹配/空详情压缩；更新 4 处旧浏览器页脚断言；新增 `library-layout.test.ts` 8 条。残余：全局 `page.title/page.subtitle` 仍在 `client/index.tsx` 重复；未有容器宽度/侧栏开合/840/1024/1366/1600/125% 真实浏览器验收；中宽段工作清单在抽屉；旧 `library-view.ts` 仅单测使用未清理。 |
| `7c055fc` | E04 证据 | 新 [旧版失败/新版通过对照证据](2026-12-25-oldfail-newpass.md)。在两个 `git archive` 干净归档（旧 `34747a4`、新 `482b43d`）中实际运行探针：A02 静默 EOF/`finish(kind=length)`（旧 2/2 失败，新 2/2 通过）、E03 外部修改回收（旧失败，新通过）、T07 部分命中（旧 500ms 超时、新约 8ms 返回缓存 A 且无模型调用）、R05 100 页焦点 80（旧 800 批不收敛、maxRenders 794；新 `ThumbnailScheduler` 25 批终止、每页一次）、T03 idle/empty 子缺陷（旧误报 0/10、新准备态）。边界：R05 旧版是按旧循环语义的精确模拟；是确定性组件/调度探针，不是浏览器/桌面；P0 仍缺 T01、D01–D03、R01、E01 的旧败新成记录，E04 仍部分完成。 |
| `aee2e3b` | D04 + provider | **D04**：Gateway `openPage/pdfChunk/highlights/…/prepareContext/askPaper/startChat/generateSummary/saveSummary/saveAiExcerpt/generateSummaryDraft/commitSummaryDraft/setLastPage/searchPaper` 等新增可选 `expectedDocumentKey`；`assertExpectedDocument/assertDocumentKey/documentChangedError` 按真实路径、当前笔记/PDF 内容哈希、文档身份校验，重复 ID/缺失/换绑/替换 fail closed；`pdfChunk` 读取前后各校验并返回文档键，`searchPaper` 每条带 `documentKey`，`commitSummaryDraft` 还要求草稿自身 `documentKey/sourceFingerprint` 一致（旧草稿 override 也不可写）；RPC 校验字段（字符串、≤256）；`errors.ts` 新增 `ERR_DOCUMENT_CHANGED`。客户端：`openPaper` 校验返回 `document.paperId/contentKey/contentSha256` 并固定 `pinnedDocumentRef`；分块/页/搜索/`chat.start`/上下文/摘要生成保存提交/摘录/高亮/进度全部带期望键并核对响应键；`leaveAfterDocumentChange` 递增 epoch、清缓存/字节/高亮/摘要/聊天并回论文库提示“原文已变化，请从论文库重新打开该篇后再继续。”，不自动重试。新增 `d04-document-chain.test.ts` 4 条真实临时 vault 测试与 4 条真实 Workbench 回放（分块中途换文重开、页面伪造 documentKey 丢弃、搜索旧键拒绝、chat 旧键拒绝且不建 job/poll）。**模型 provider**：`const provider='deepseek-official'`（原 `deepseek-account`），其余模型默认见 `13f0576`/`version.ts`；`aee2e3b` 同时包含 `13f0576` 之后仍需落盘的 provider 行。 | 
| `ed1153b` | 模型文档 | README/使用手册将当前模型路由改为 `deepseek-flash`/`deepseek-official`，说明不再走账号路由与 v4-pro；旧说明保留为历史。 |
| `e7ec3b2`、`499e7d3` | 浏览器断言 | L05 去重后更新第一项测试：在取 `bodyText` 前等待“工作清单”出现（`poll`），并把断言从过时的 `论文库` 改成可见的 `工作清单`（`499e7d3`）；`e7ec3b2` 为 Biome 格式化。 |

### 6.1 模型路由与官方 API 的实际验证

- 当前默认：`DEFAULT_MODEL='deepseek-flash'`、`DEFAULT_TRANSLATION_MODEL='deepseek-flash'`、`CRITIQUE_MODEL='deepseek-flash'`；Gateway provider `'deepseek-official'`。`model`/`translationModel` 仍可通过 Host 配置显式覆盖，但本机 desktop profile 的 `cordis.patch.yml` 没有 Research Desk 覆盖项，因此桌面默认全部 `deepseek-flash`。
- 安装的 DSH 包 `@deepseek-ai/dsh-llm-deepseek-api-key`（0.3.0-rc.5 目录内的源码）把官方 API-key provider 注册为 **`deepseek-official`**（displayName "DeepSeek API"），使用官方 origin 与 API-key 凭据。`cordis_inspect` 确认运行中 Host 挂载了 `include:llm-deepseek`（`@deepseek-ai/dsh-llm-deepseek-api-key`）；desktop profile 的凭据文档 `~/.dsh/.credentials.yaml` 存在非空 `refs.DEEPSEEK_API_KEY`（未在文档/日志中记录值）。
- **实际官方 API smoke**：用安装的 DSH CLI 以默认 `headless` 配置（dump-config 显示默认 `agent-default-model` 即 `provider: deepseek-official, model: deepseek-flash`）运行 `dsh headless --json '请只回复两个字：可用。不要调用任何工具。'`。headless preset 禁用了 `credentials` 插件（`@deepseek-ai/dsh-headless` patch 将 `@deepseek-ai/dsh-credentials-local` 设为 disabled），直接运行返回 `MISSING_CREDENTIAL`；因此把凭据库已有 `DEEPSEEK_API_KEY` 仅注入该验证子进程环境变量；随后 exit 0，`final.text = "可用"`，usage `9571 input / 2 output / 9573 total tokens`（`.tmp/audit/official-api-smoke2.ndjson`）。这证明 **DeepSeek 官方 API + `deepseek-official` provider + `deepseek-flash` 模型 + 凭据可用**；它是 DSH headless 的独立调用，不是 Research Desk 桌面 UI/真实 vault 端到端验收，不能据此评价译文质量、费用或延迟。
- **桌面重载与构建**：`npm run build` 通过（Host 442.3 KB / Client 1031.5 KB / PDF chunk 2762.0 KB）；用 `plugin_manager` 对 `include:research-desk` 执行 `enabled:false` 再 `enabled:true`，两次 `application:"applied"`，插件已重载到新构建。未通过桌面 Research Desk UI 发真实模型请求，未触碰真实 vault。

### 6.2 第二批残余边界（不写成已闭环）

- **D04**：客户端只在打开成功且 `paper.open` 返回完整 `document` 时建立 pinned 身份；旧 Host 缺字段时新客户端拒绝打开并提示重开（旧客户端不带 expected 时仍走旧协议，无新保护）。空闲期外部变化不会主动推送，直到下一次受保护 RPC 才退出；`summary.get`、`paper.lastPage.get`、`note.meta.*`、`note.preview`、`paper.properties.update`、标签、翻译 `translate.*`、selection/lookup、双语内联链、`vault.*` 等非核心/非 PDF 派生接口尚未加 expectedDocumentKey；校验是请求边界前后哈希，不是文件系统原子 CAS。摘要/高亮/进度拒绝写入由真实临时 vault 单测覆盖，未逐项做浏览器回放。
- **T09b**：brief 准备阶段父 signal 未接（`host/index.ts` 调用 `preparePaperBrief` 处由 D04 占用，本轮未改）；Host 尚未从 provider 层产生专门鉴权/配置错误码，现有 DSH 适配器把多数失败映射为 `ERR_MODEL_TIMEOUT`/`ERR_MODEL_UNAVAILABLE`；未知/新增码默认可按 retryable 重试；错误码只作用于工具条显示，`session.retry()/refresh()` 编程接口仍可调用；未做真实组件按钮隐藏的浏览器回放。
- **L05a**：仅库组件内部布局/文案/计数去重；外层 `client/index.tsx` 的全局标题与副标题仍与库内标题并存；尚未用真实浏览器验证容器宽度变化、外层 DSH 侧栏开合、840/1024/1366/1600 与 125% DPR，也未验证三栏在真实 DSH 外壳可用宽度；中宽段（760–999）工作清单仍收进抽屉；阈值需真实桌面复核；旧 `client/library-view.ts` 未删。
- **E04**：见上；P0 对照矩阵仍缺 T01、D01–D03、R01、E01；D04/A02/A04 浏览器旧败新成未做；旧/新归档验证是确定性探针，不是真实桌面。
- **T10** 仍未开始；真实 DSH 桌面/Obsidian 并发与 Research Desk 桌面真实模型质量/延迟/费用仍未验收。

## 7. 第二批最终自动验证（代码/测试 `499e7d3`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **103 测试文件通过 / 3 skipped（106）**，**1041 条通过 / 10 skipped（1051）**；TypeScript 通过；Biome **215 files，0 error、100 warnings、137 infos**（`.tmp/audit/final-check-batch2.log`）。
- `npm run -w @local/research-desk test:browser`：**33/33 通过**（新增 4 条 D04 回放，其余 29 条保留；`.tmp/audit/lead-final-browser.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **442.3 KB**、`lib/client.js` **1031.5 KB**、`lib/client.pdf.js` **2762.0 KB**。构建后已通过 `plugin_manager` 重载插件；其后 `e7ec3b2`/`499e7d3` 仅格式化/修正浏览器断言，不改生产源码（重载后的 `lib/` 仍对应当前生产代码）。
- `npm run verify:clean`：在 `499e7d3` 的干净克隆中 **exit 0**（`.tmp/audit/final-clean-verify-batch2.log`）：**318 个跟踪文件、0 个 PDF、0 个 CRLF 文本**；`npm ci`、`check`（103 文件/1041 条通过）、`build`（同上）、`test:browser`（33/33）全部成功，临时检出已自动清理。第一次在 `e7ec3b2` 的干净复验发现首条浏览器测试仍断言旧文案“论文库”，已由 `499e7d3` 修正后重跑通过。
- **35 项最终状态**：审计基线 4/29/2 → 第一批 9/24/2 → 第二批 **10 / 24 / 1**（完成 T02/T04/T06/T08/A02/A04/R05/L02/E05/D04；未开始仅 T10）。真实 DSH 桌面/Obsidian 与 Research Desk 桌面真实模型质量/费用/延迟仍未验收；DSH headless 官方 API smoke 仅作路由/密钥/模型可用性证据。
