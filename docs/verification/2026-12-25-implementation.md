# 科研工作台 2026-12-25 审计后整改实施记录

> 基线：`feat/professional-translation` 的 `34747a4`（只读审计与文档纠偏见 [35 项闭环状态矩阵](2026-12-25-closure-matrix.md)）。本文件记录审计之后真正落盘的修复、自动证据、独立复核、仍未闭环项与真实验收边界。第一批代码提交截至 `f0361f7`；第二批续作与模型路由见第 6 节（代码/测试截至 `499e7d3`，最终干净复验见第 7 节）；第三批 D01/D03、T01/T05 与独立复核见第 8 节（代码/测试截至 `e4858d1`，最终干净复验见第 9 节）；第四批 D02、R03、R06 见第 10 节（代码/测试截至 `f1e202e`，最终干净复验见第 11 节）；第五批 A03/R04/T09/L04/E06 见第 12 节（代码/测试截至 `28866d8`，最终干净复验见第 13 节）；第六批 L05b/T07/L03/E03 与 T05 父级预取见第 14 节（代码/测试截至 `4965736`，最终干净复验见第 15 节）；第七批 T03/L04 与 L01/E01/L03 S4/E06 推进见第 16 节（代码/测试截至 `9dbd272`，最终干净复验见第 17 节）；第八批 R01/R02 证据、E02 统计、E06/S4 与 T03/T07 打磨见第 18 节（代码/测试截至 `3ec1bef`，最终干净复验见第 19 节）；第九批 E01 零 UUID/点击阶段、T03/T07 brief 快照收口、E06 filters-sidebar 与 E04 扩展旧败见第 20 节（代码/测试截至 `e6939d3`，最终干净复验见第 21 节）；第十批 E01 收尾、ReaderTopbar/library chrome、旧 RPC 退役与 chat 清理根因见第 22 节（代码/测试截至 `1b07d38`，最终干净复验见第 23 节）；第十一批 L01 自动验收完成、E06 detail-overlays/IME 修复与 chrome 回放见第 24 节（代码/测试截至 `c545bae`，最终干净复验见第 25 节）；第十二批 R01/R02 自动验收完成、E06 list-view 与 workspace/gateway dispose 见第 26 节（代码/测试截至 `c1587cc`，最终干净复验见第 27 节）。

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


## 8. 第三批：D01/D03 数据保护、T01/T05 双语与独立复核修复（代码/测试 `e4858d1`）

第三批由 4 个并行子代理推进：数据安全（audit-safety）实现 D01+D03，翻译（audit-translation）实现 T01+T05，发布（audit-release）补 E04 浏览器旧败新成，阅读器（audit-reader）做 R03/R04/R06 只读测量；数据库（audit-library）做 D02/L05b 只读设计并独立复核第三批。代码/测试提交为 `e4858d1`（另 `43d39bd` 先提交 E04 浏览器证据文档）。

### 8.1 落盘改动

- **D01**：`SummaryWriteIntent`（`vaultRoot/paperId/documentKey/sourceFingerprint/baseSignature`）；`summary.get` 返回当前摘要写意图，`summary.draft` 返回草稿来源基线；`summary.saveEdit`、`summary.commitDraft` **所有路径**要求完整且匹配当前 vault/paper/文档/摘要基线的 `writeIntent`，无/伪造/跨库/跨篇/旧基线拒绝；`override:true` 必须回传用户确认时看到的基线，写入前重读摘要/PDF，确认后再次外部改写返回新 `conflict+baseSignature+writeIntent`，旧 token 不能写；RPC 旧 `summary.save`/`summary.generate` 与 `note.meta.set`/`library.update` 返回 `ERR_LEGACY_RPC_DISABLED`、零写入（内部 gateway helper 保留仅内部/单测，不可达 RPC）。客户端确认循环、摘要读取/生成/草稿/冲突回包绑定 `paperId+openEpoch+pinnedDocumentKey+vaultRoot`；手动草稿恢复后在文档换绑时本地拒绝发送。`d01-d03-data-protection.test.ts` 12 条真实临时 vault 测试 + 6 条 D01 Workbench 浏览器回放（草稿 A→B→A、迟到摘要、迟到草稿/冲突、确认后二次外部改写、换绑拒写且恢复草稿不发送）；D04 真实/RPC 测试按强制 token 迁移。残余：内部 helper 不经 RPC；PDF 与笔记跨文件非原子 CAS 极小窗口；原生确认/真实 Obsidian 并发未验。
- **D03**：workspace 删除共享 `observedState/rememberedState`；`set-status` 必填 `expectedStatus/expectedLastPage`，重读最新磁盘后不一致返回 `conflict(reason:'baseline-mismatch', currentLastPage, draftLastPage)` 不写；标签 delta 仍独立合并保留外部标签/状态/页码；`recordReadingPosition`/`paper.lastPage.set` 缺基线返回 `ERR_WRITE_CONFLICT`；返回 `{status,page,detail}`。库快捷/待读重置/批量逐项按每篇 `baseline:{status,lastPage}` 发送。600ms 进度保存单飞：timer 到期才取当前页与最新基线，在途期间滚动只记 pending，前一个返回后刷新 `noteMetaRef/noteLastPageRef` 再发最新页；冲突停止自动重试并重读 meta/进度刷新 refs；状态/标签保存成功取消并重排 pending 进度。新增 3 条浏览器回放（单飞 page3、冲突后显式页用外部基线、LibraryWorkspace 逐项基线）及真实并发测试。残余见 §8.4。
- **T01**：`planBilingualMedia`（`extracting/waiting/ready/fallback`，`MEDIA_FALLBACK_GRACE_MS=800`）；MirrorPage 仅在 active+正文模型稳定+waiting 时计时，失活/切页/卸载清除 timer；`ready` 只按最终可见块（正常优先不提前发送），`fallback` 用可用图形/无图形按确定文本送译并上报 `mediaFallback`；工具条显示“图像未就绪，先译正文”，完成态不显示正常可读版式；晚到图形 `setUnits` 后隐藏覆盖块、保留未覆盖同 id 同文译文、不重复请求、不整页 refresh。会话层：`mergeAcceptedResponse` 只接受请求时与当前同 id 同 text 的译文，missing/pending/failed/rejected/zh 均按当前源文计算；repair 前/回包/catch 后按当前 units 同文过滤，被移除/改文块不再留下假 error/halt；`pendingRepair` 存 id→text，改文后旧 token 不复用。11 条 media fallback、12 条 source guard、4 条真实 MirrorPage 回放（含 2 表 11 块/4 批只发表题+正文、不含数字；fallback 晚到覆盖；失活/卸载无请求；T05 两页续表）。真实 K1/Fast-RUA 样本与真实模型未验。
- **T05**：用 `memoCache` 对象身份作会话级 `WeakMap` 作用域、按 `(paperId, bytes)` 过滤已挂载页面基础模型；`clearBilingualMemoCache` 清理附件缓存而不替换作用域身份；`useSyncExternalStore` 订阅使上页后到/更新时当前页重算 `applyTableContinuationLinks`；`ArtBlock` 输出 `data-rd-table-continued/continuation-of/continued-to`，仅 `continued` 表显示“续表”徽标及 aria-label，首表只得到 outgoing link、不改 caption/kind/rect；不同 bytes/paperId/缓存/无关 Table 1 不串篇。3 条单测 + 1 条真实 MirrorPage 两页回放。**仍部分完成**：仅当前会话已挂载并缓存的上页可用；直接跳到第 9 页而第 8 页从未挂载时需父级 `index.tsx` 提供前页模型/图形缓存；真实 K1 p8/p27、Fast-RUA p5/p8 逐行人工样本未验。

### 8.2 独立复核与修订（必须修 6 项）

- 提交前由 audit-library 在 `.tmp/review-wave3/` 干净副本复核未提交 diff（[review-wave3](2026-12-25-review-wave3.md)），发现 6 个 must-fix：
  1. D01 普通 `saveSummaryEdit(override=false)` 无 `writeIntent` 仍可把 A 摘要写入 B；
  2. D03 库快捷状态/重置/批量不带显式基线且共享 `observedState` 可被另一客户端 fresh query 更新，旧窗口可覆盖外部状态；
  3. D03 600ms 进度 RPC 可重叠：page2 在途时滚到 page3，第二个请求捕获旧基线；回包后不刷新 refs；冲突后继续旧基线报错；
  4. T01 repair 在途时晚到图形移除被覆盖块，repair 回包仍报该块 missing，最终 complete 却保留 error/halt；
  5. T01 同 id 源文由 OLD 改 NEW 后旧在途回包被当新文译文；
  6. D01 rebind 浏览器回放 flake：旋转后后台 `paper.page(2)` 旧 key 失败使产品回库卸载 panel，测试点击 detach。
- 修复：M1 强制所有路径 writeIntent；M2 删除共享 observedState、类型/入口/RPC 必填、库逐项基线；M3 进度单飞/最新页/detail 刷新/冲突刷新、状态标签保存后重排；M4/M5 repair 与回包按当前同文过滤 + pendingRepair 存 text；M6 测试等待后台 page2 完成且首次预期卸载用 `dispatchEvent('click')`（不改产品退出行为）。之后 rebind 连续 8/8 次单跑通过。
- 复审 [review-wave3-recheck](2026-12-25-review-wave3-recheck.md)：M1–M6 全部 resolved；复本 10 文件/105 条、D03 新三条 3/3、D01|T01|T05 9/9、rebind 3/3；无阻塞新回归。非阻塞残余：普通保存缺 intent 文案原偏“覆盖确认”，已改通用（`host/index.ts`）；返回库按钮仍独立进度 RPC 不走单飞；库冲突不自动重载其他行；T05 仍部分。

### 8.3 验收归类

- **D01 → 自动验收完成**：强制写入意图/跨篇/跨库/换绑/二次外部改写/迟到摘要回放齐全；残余为原生确认与跨文件原子窗口等边界。
- **D03 → 自动验收完成**：状态/进度显式基线、并发冲突不覆盖、库逐项基线、进度单飞与旧入口封存均有真实 Host 测试与真实 Workbench/LibraryWorkspace 回放；残余为冲突只拒绝不自动合并、返回库按钮独立进度 RPC 与真实 Obsidian 并发未验。
- **T01 → 自动验收完成（合成证据）**：媒体未就绪降级、晚到覆盖、失活/卸载清理、会话源文守卫、两表 11 块/4 批真实组件回放；保留真实 K1/Fast-RUA PDF 抽取样本未复核的边界（与 T04 的合成证据口径一致）。
- **T05 → 仍部分完成**：当前会话已挂钩接与回放成立，但任意跳页前页未挂载、真实样本逐行验收仍缺。
- **E04 → 仍部分完成**：`43d39bd` + 本轮文档新增浏览器旧败新成（A04 5/5、R01 4/5、D04 4/4）；P0 仍缺 T01、D01、D02、D03、E01。
- **R03/R04/R06 → 未开始实施**：真实测量/设计归档于 [reader-measurements](2026-12-25-reader-measurements.md)；D02/L05b 设计归档于 [d02-l05b-design](2026-12-25-d02-l05b-design.md)。

### 8.4 残余与下一步（第三批结束后）

- **D02**：服务端选择集/作用域校验、可展开所选范围、批中作用域（设计已完成，尚未实现）。
- **A03**：搜索跳转绘制代次与引文恢复回放未做。
- **R03/R04/R06**：真实无头测量显示无水平滚动但 AI 抽屉在 840–1126 宽覆盖顶栏/正文、双抽屉叠加；滚动 20/100/300 页 stub 无掉帧但含 64 段 Markdown 长回答后输入约 8.62–9.46 ms/键（p95 12.8–14.8ms）；浮层焦点落 body、Tab 逃逸、关闭不归还触发按钮、840 菜单左侧 −40.3px；中文高亮无 offset 重复文本静默取首选、失配/跨块提示滚出不可见、选区菜单与顶栏重叠且不随滚动。修复建议（拆 ChatComposer/Markdown memo、统一 pane/dock 数值与布局、焦点陷阱/归还、高亮失配与菜单边界）尚未落地。
- **T05** 任意跳页/父级缓存与真实样本；**E04** 剩余 P0 旧败新成；**L05b** 全局页头去重与容器宽度浏览器验收；**L01/L03/L04/E03/E06**；**T07/T09/T03/E01/E02**；**T10** 未开始；真实桌面/Obsidian/Research Desk 桌面模型验收仍未执行。

## 9. 第三批最终自动验证（代码/测试 `e4858d1`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **107 测试文件通过 / 3 skipped（110）**，**1074 条通过 / 10 skipped（1084）**；TypeScript 通过；Biome **219 files，0 error、136 warnings、137 infos**（`.tmp/audit/b3-check-final2.log` 为主工作区全量结果；最终干净克隆 `verify:clean` 同样为 107 文件 / 1074 条通过，涵盖该文案修订）。
- `npm run -w @local/research-desk test:browser`：**46/46 通过**（原 33 + D01 6 + D03 4 + T01 3 + T05 1；`.tmp/audit/b3-browser-final2.log`）。其中 D01 rebind 修复后连续 8/8 次单跑通过（`.tmp/audit/b3-r2-rebind-final-{1..8}.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **455.9 KB**、`lib/client.js` **1063.5 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `e4858d1` 的干净克隆中 **exit 0**（`.tmp/audit/b3-clean-verify.log`）：克隆 **323 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser` 全部成功并清理临时检出。
- **最终状态**：35 项 = **13 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01）、21 项部分完成、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收；DSH headless 官方 API 最小 smoke（§6）仅证明路由/模型/密钥可用。


## 10. 第四批：D02 选择作用域、R03 阅读布局与 R06 焦点/高亮提示（代码/测试 `f1e202e`）

本轮并行：audit-safety 实现 D02；audit-reader 实施 R03/R06；audit-library 独立复核 D02（[review-d02](2026-12-25-review-d02.md)）与第四批（[review-wave4](2026-12-25-review-wave4.md)）；audit-release 追加 T01/D01/D03 旧败新成（`4e27438`，[third-batch](2026-12-25-oldfail-newpass-third-batch.md)）。

### 10.1 落盘改动

- **D02**：
  - 服务端 `workspace.ts`：`createWorkspace` 作用域注册表，`list` 对规范化 membership 计算 SHA-256 32 位 `criteriaHash`，记录完整 matchedIds/totalMatched，签发随机 token；TTL 30 分钟、最多 32（按签发时间淘汰）；cursor 页复用 snapshot token；`scopeViewId` 的同 view 首屏 membership 改变作废旧 token，同 membership 排序/刷新不主动删除旧 token。`updatePropertiesBatch`：入口校验 token/root/hash/ids（1..500、去重、全部属于签发集），随后 fresh `readWorkspaceSnapshot(root,true)`，外部移出/删除项 skipped；逐项 `await setImmediate` 后检查 AbortSignal/token，再调用单篇 `updateProperties`（仍带 D03 逐项基线），返回逐项结果与 aborted 原因。
  - 协议：`WorkspaceSelectionScope/WorkspaceBatchSelection/WorkspaceBatchUpdateRequest/WorkspaceBatchItemResult/WorkspaceBatchUpdateResult`；`paper.properties.batch`；`ERR_SELECTION_STALE`/`ERR_SELECTION_INVALID`；`scopeViewId` 合法格式校验。
  - 客户端 `library-workspace.ts`：WeakMap per-session state（scopeViewId/selectionScope/selectionLabels Map/selectionBaselines Map）；`callLibraryBatchRpc`；`runBatch` 无 scope 或旧 Host 缺失时 fail closed；标签/课题用共享 `delta`，标已读用 `itemDeltas` 逐篇基线；逐项反馈与通知；`ERR_SELECTION_*` 清 scope 并刷新；`cancelActiveBatch`（epoch+AbortController，清 busy/report/error 适切）在 commitQuery/refresh/clearSelection/applySelection/unmount/loadFirstPage 调用；晚到 reject 以 controller/runId 守卫；仅服务端返回 `aborted:'scope-changed'` 时 `preserveBatchReport`；`selection.ts` 的 `describeSelectedPapers` 支持未加载项；原生 `<details>` 列出所选（含“未加载论文（id）”）。
  - 测试：`workspace-selection-scope.test.ts` 9 条真实临时 vault/RPC；`library-workspace-{selection,query,properties}` 增量单测；`entry-library.tsx` D02 mock；`run.mjs` 合并 9 条 D02 回放并完成 G1（初始 query 增加 scopeViewId 正则与剩余 payload 精确断言）/G2（旧 D03 library 用例改为 updateCalls=2 + 1 次 batch、逐项 itemDeltas、无共享 delta、p116 unchanged 不写）。
  - 独立复核：新路径无阻塞安全零写入漏洞；should-fix 3 项（旧批晚到 reject、batchReport 清理/Map 原型键）与 loadFirstPage 取消均已修；复本 10/10 D02+D03 library 过滤通过，9 条 D02 回放真实断言 mock 与主机探针。
  - 残余见 §10.3。
- **R03**：
  - `reader-layout-plan.ts`：dock 下限 340（CSS 单源，删除 320/45vw）、pane 净宽口径、`READER_PANE_HORIZONTAL_CHROME=98` 仅首帧回退、`readerSidePanelsFitTogether`。
  - `index.tsx`：`reservedRight` + `readerBaseWidth = 实测 pane + reservedRight`，反馈稳定；AI dock 足够宽 in-flow 否则 overlay 抽屉且 top 避开整个吸顶栏（zIndex 低于顶栏）；缩略图轨 top 避让、in-flow 预留带按实际宽度；两抽屉仅可同时 in-flow 时并存，否则后开者关前者；窄宽对照有效宽度 <960 转单栏。
  - 实测：840/1024/1366/1600、125% 等效 1093×614/1280×720/1536×864、外层侧栏 1366−240/1024−200 共 9 组 × 各状态：所有滚动容器横向溢出 0，顶栏/控件点测 blocked=0，dock 宽与规划 ≤1px，可见正文 ≥420px；1366 inline+AI 单栏 pane 848/page 838，1600 可双 in-flow。
  - 测试：2 条真实浏览器 R03 回放（含尺寸矩阵日志）+4 条 reader-layout 单测。残余见 §10.3。
- **R06**：
  - 新 `reader-overlay.ts`：`placeReaderMenu`（视口夹取、右对齐、底部翻上、belowTop 避开顶栏）、`selectionAnchorVisible`、`clampToolbarWithinBounds`。
  - `index.tsx`：模态 `role=dialog`/`aria-modal`、打开聚焦、Tab/Shift+Tab 首尾循环、背景子节点与 chat/thumbs `inert`+`aria-hidden`（live region 除外）、×/Esc/内部控件 Esc 关闭归还触发按钮并清除 inert/恢复滚动；模态容器 zIndex 78 高于 live region 72；菜单 fixed 定位测量后放置，Arrow/Home/End 移焦点、Esc 回触发；选区/翻译浮层按真实可见 pane/topbar/排除覆盖抽屉求 bounds，滚动/布局变化 rAF 重定位，锚点离开可见区关闭；高亮跳转仅在可见 reader 页定位，不把焦点扔进 inert。
  - `zh-text.ts`/`mirror-page.tsx`：`resolveZhHighlight`/`ZhHighlightIssueReason`/`ZhHighlightPaintReport`，仅 `pending=0 && translated>0` 上报；有效 offsets 仍精准绘制；无 offsets 重复文本绘制第一处并报告歧义；stale/缺块/旧引文/偏移失效逐项报告；跨块/失配提示统一进常驻 fixed `role=status aria-live=polite` live region，滚深仍可见。
  - 实测：840×900 菜单 rect left=8/right=196.7/top=103/bottom=181，顶栏底 99；模态 840/滚动 420 下焦点进入、13 次 Tab/12 次 Shift+Tab 不逃逸、首尾回绕，×/Esc/内部 Esc 归还“笔记与摘要”按钮，560 高可滚；valid offsets Range 4..22 无提示；ambiguous `Re` 画第一处 10..12 并提示；stale 4 条 matched0/issues4/逐项原因，滚深 700-900 仍可见；选区 tooltip 滚 70 后 422.7→352.7 跟随、滚出关闭；PDF 翻译浮层滚 80 258.8→178.8、滚 1300 关闭；持续 stale 提示 + notes modal 重叠时 hit-test 命中模态（z 78 > 72），关闭后提示保留原位仍可见。
  - 测试：4 条 R06 浏览器回放（notes dialog 焦点陷阱/inert/归还、中文高亮歧义/stale live、选区与翻译浮层跟随关闭、持久提示与模态层级）+7 条 reader-overlay 单测与高亮解析单测；A04 两条旧断言仅增加先关 notes 模态再点返回（modal 背景已 inert 的必然步骤），原摘要/高亮时长断言保留。
- **E04 第三批**：`4e27438` 新 [旧败新成 third-batch](2026-12-25-oldfail-newpass-third-batch.md)：旧 `43d39bd`→新 `e4858d1` 真实浏览器 `D01:|D03:|T01:` 旧 4/8 失败、新 12/12 通过；T01 2 条旧败新成 +1 回归，D01、D03 另有真实临时 vault 探针；D03 进度真实旧 Host 零写通过，不包装旧败；D02、E01 仍缺旧败对照，E04 仍部分。

### 10.2 独立复核与修订

- [review-d02](2026-12-25-review-d02.md)：无阻塞 must-fix；独立探针 cross-view 错成员、同 view 改筛选旧 token 零写；复本 84/84 相关单测、D02 7/7 浏览器。指出 G1/G2（已由主代理合并时处理）、should-fix（已由 safety 修复：controller/runId 守卫、batchReport 清理、Map 防原型键、loadFirstPage 取消在途批次）与边界（旧单条 update、批内逐项竞态、token 非鉴权）。D02 可按自动验收完成计。
- [review-wave4](2026-12-25-review-wave4.md)：**无 must-fix**；复本 9 文件/99 条、R03|R06 5/5、D02|D03 10/10；发现 R06 should-fix：模态 zIndex 30 低于 live region 72 可能遮 modal 头部 → 已修（模态 zIndex 78 + 新回归 R06 persistent notice，61/61 通过）；点背景关闭、zhhl 合成夹具、重叠内部重复、真实缩放手势列为残余。R03/R06/D02 均可按自动验收完成计。
- 主代理合并 D02 additions 后修 G1（`scopeViewId` 校验）与 G2（旧 D03 library 用例改 batch 断言）；清理临时 runner，保留真实 60→61 条浏览器用例。

### 10.3 残余（第四批结束后）

- **D02**：旧单条 `paper.properties.update` 兼容保留可逐篇写（闭环限新客户端+新 batch 路径）；批内 fresh membership 只入口一次，后续项外部移出可能仍落入快照（单条 updateProperties 的字段基线与磁盘 CAS 仍保护）；同 membership 排序/刷新后代 token 在 TTL 内服务端仍有效（客户端已切新 scope）；随机 token 是 capability 非多用户权限边界；TTL 30 分钟/最多 32/单批 500 无自动分批；Abort 依赖传输送达信号；跨页已读基线仅内存，reload 后选择丢失。
- **R03**：未在真实 DSH 宿主验证右/上缘 fixed 参照与真实 DPR 1.25（采用等价 CSS 视口和左侧栏模拟）；动态 resize 过程、focus+thumbs 双开未单独回放；840 开 AI 为覆盖抽屉，可见约 446/732（≥420 阈值），不是双栏 in-flow；<840 只测 824 侧栏内联；>1600 未测。
- **R06**：模态无点击背景关闭（×/Esc 可关）；`?zhhl=ambiguous|stale` 为 `highlight.list` mock 合成夹具，未实际点“重译本页”走完整重译漂移；`resolveZhHighlight` 对引文内部重叠重复（aaa 中 aa 第二处）未枚举；真实缩放/重排手势未单独驱动；翻译浮层回放 mock 返回 undefined 只验证几何/关闭，不验证真实译文内容。
- **R04**：仍未实现性能隔离；测量与设计见 [reader-measurements](2026-12-25-reader-measurements.md)（ChatComposer 拆出、Markdown memo、页槽 memo 为优先项）。
- **A03/T05/L05b/L01/L03/L04/E03/E06/T03/T07/T09/E01/E02/A01/E04/T10 等**见前批残余与矩阵；真实 DSH 桌面/Obsidian 并发/Research Desk 桌面真实模型仍未验收。

## 11. 第四批最终自动验证（代码/测试 `f1e202e`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **109 测试文件通过 / 3 skipped（112）**，**1096 条通过 / 10 skipped（1106）**；TypeScript 通过；Biome **222 files，0 error、149 warnings、137 infos**（`.tmp/audit/b4-check-final.log`）。
- `npm run -w @local/research-desk test:browser`：**61/61 通过**（原 46 + R03 2 + R06 4 + D02 9；`.tmp/audit/b4-browser-full-2.log`）；A04 两条适配为关闭模态后返回/重开，不削弱原断言。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **472.3 KB**、`lib/client.js` **1093.6 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `f1e202e` 的干净克隆中 **exit 0**（`.tmp/audit/b4-clean-verify.log`）：克隆 **331 个文件**、0 PDF、0 CRLF；`npm ci`、`check`（109 文件/1096 条通过）、`build`（Host 472.3 KB / Client 1093.6 KB / PDF 2762.0 KB）、`test:browser`（61/61）全部成功并清理临时检出。
- **最终状态**：35 项 = **16 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06）、18 项部分完成、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收；DSH headless 官方 API 最小 smoke（§6）仅证明路由/模型/密钥可用。


## 12. 第五批：A03、R04、T09 与 L04/E06 推进（代码/测试 `28866d8`）

本轮并行：audit-reader 实施 A03/R04；audit-translation 完成 T09 brief 父取消/provider 错误分类；audit-safety 完成 L04 增量批索引及并发窗口修补；audit-library 完成 E06 library 视图拆分并做 wave5 独立复核（[review-wave5](2026-12-27-review-wave5.md)）；audit-release 补 D02 旧败新成（`cd36e77`，[fourth-batch](2026-12-25-oldfail-newpass-fourth-batch.md)）；主代理合并 T09 两条浏览器回放并修正模拟选区/参数，跑最终全量验证。

### 12.1 落盘改动

- **A03**：新 `src/client/search-navigation.ts`（87 行）：search/citation ticket、begin/return、`highlightForPage` 优先级。`index.tsx` 的 `jumpToSearchMatch`/`stepSearch`/`runSearch`/`clearSearch`/`jumpToCitation`/RPC catch/重绘均校验代次并读取最新 `searchPaintRef`；旧搜索/旧引文回包不再覆盖新状态或画错页；返回恢复 searchStatus/序号/scrollTop。`search-navigation.test.ts` 7 条 + run.mjs 4 条真实 Workbench 回放（`?a03=1`）：定位→引文→返回(300px)→下一匹配/重新搜索；旧搜索晚到；慢 A/快 B；迟到引文不覆盖新搜索。
- **R04**：新 `chat-composer.tsx`(117 行)、`chat-messages.tsx`(334 行)、`chat-perf.ts`(25 行，仅测试注入)；`index.tsx` 移顶层 `chatInput` state，改 draft ref/resetToken、稳定 submit/摘录回调、memo 消息/Markdown/模块 remarkPlugins；保留关闭重开草稿、切篇清空、IME、Shift+Enter、pending/A04、引用 chip/焦点、流式更新/保存摘录。实测：长回答 7844 字符输入 20 字同步均值 8.62–9.46→0.05 ms/键（p95 12.8–14.8→0.2，max→0.3），真实键盘 rAF max 25.8–26.7→16.8ms、>25ms 帧 1–3→0；composer=20/message=list=markdown=0，长消息 DOM/首个 h3/文本节点及 100 页槽 wrapper 身份不变；流式 partial/full 渲染 `[0,3293,8804]`、摘录 payload 8804 字符保存成功；3 条 R04 真实回放（长 Markdown/键盘、IME 合成+Shift+Enter、引文 chip 聚焦/关闭重开草稿）。全量 browser 70/70。
- **T09**：
  - `host/translate/brief.ts`：`preparePaperBrief` 可选父 signal，`briefRuns` 改共享 controller/promise/waiters，单 waiter 取消只移除自己，最后取消才 abort，父取消不写缓存/不触发失败冷却，timer/监听清理；`host/index.ts` selection/inline/attempt 传 RPC signal。
  - `host/llm/dsh-adapter.ts`(新增 201 行 diff)：`classifyModelError` 覆盖 DSH 风格带码对象、Error.code、status/401/403/407、嵌套 cause/failure/error、同步/流中抛错、finish error/aborted、普通 Error 中英文消息兜底；定义 `ERR_MODEL_AUTH`/`ERR_MODEL_CONFIG` 及固定中文安全消息/hint；raw 不进入 error message/hint/RPC/UI。`stream-answer.ts`、`translate/inline.ts`、`lookup/dictionary.ts`、`host/index.ts` chat.start 均复用/保留分类；`shared/errors.ts` 新码与 `shared/vault.ts` ChatJobStatus.errorCode。
  - 测试：`translation-brief-signal.test.ts` 7 条；`provider-error-propagation.test.ts` 24 条（分类/透传/无泄漏/重试策略，fake stream 与真实 RpcHandler）；更新 dsh-adapter/chat-completion/diagnostics 既有断言，工具条既有 27 条通过。主代理集成 `.tmp/t09` 2 条真实 A/B 划词回放到 run.mjs（修正候选文本按节点读取与 poll 参数传递），在 70 条全量中通过。
- **L04**：`native-import.ts` 缓存顶层目录条目集合与签名，首次/外部目录/note/条目变化建一次缓存；发布后先读签名→枚举条目比对期望集合→一致才 upsert/回写较早签名，不一致或失败即失效缓存（`afterPublish` seam 回归）；`CachedWorkspacePaper` 增量 upsert。`l04-import-hash-cache.test.ts` 3 条：500 篇库 10 文件 scan 1 次/hash 500 次、外部改写/增/删重建、并发发布后新增不漏检；测试 17.2→4.6s；相关套件 14 文件/125 条。
- **E06**：从 `library-workspace.ts` 搬出 `library/properties-tab.tsx`(553)、`batch-panel.tsx`(374)、`import-panel.tsx`(270)、`view-theme.ts`(40) 纯 props 视图；主文件 6213→5213 行；状态/协议/selectionScope/Abort/D03 基线仍归主组件；DOM/id/aria/文案/键盘/禁用/实时 batchTag 保持；新增 `library-extracted-views.test.ts` 6 条；18/18 library|workbench 回放通过。`index.tsx` 8407→8129 行（加新组件）；E06 仍部分。
- **E04 D02**：`cd36e77` 新 [D02 旧败新成](2026-12-25-oldfail-newpass-fourth-batch.md)：旧 0/10、新 10/10（仅 D02-2、D02-7 为直接旧行为缺陷，其余旧失败归因如实说明）；真实临时 vault Host 探针 4/4 旧败新成（越界/跨 view/失效/过期，旧单条写、新 batch 零写拒绝），并记录 legacy 单条兼容豁免。E04 P0 仅 E01 尚缺旧败新成，E04 仍部分。

### 12.2 独立复核与收尾

- [review-wave5](2026-12-27-review-wave5.md)：**无 must-fix**；复本 132/132 定向单测，R04|A03|T09 7/7，library|workbench 18/18。指出 L04 发布后 stamp 窗口（should-fix）→ safety 已用“先签名→枚举目录条目核对→不一致失效/回写较早签名”修复，并新增 `afterPublish` 确定性回归；R04 补 2 条真实回放（指出的 IME/Shift+Enter、关闭重开草稿/引文 chip 场景）；主代理清理 T09 页脚过时注释、修复 biome 非空断言/赋值表达式 lint。
- 结论：A03/R04/T09 可按自动验收完成计；L04/E06 仍部分；E04 覆盖提高仍部分。

### 12.3 残余（第五批结束后）

- **A03**：在途 clear/return、编辑触发的重绘竞态未额外专测；搜索/引文仅限当前阅读器，T05 续表/真实样本另有缺口。
- **R04**：性能数字为 headless Chromium 合成 InputEvent 与单次真实键盘 rAF，不是桌面 SLA；`updateVisiblePages` 全量遍历与页槽/滚动复杂度未优化；流式增长的单条 Markdown 仍重解析；IME 用合成 CompositionEvent，不是真实 OS 输入法；聊天列表/长历史内存未测。
- **T09**：错误分类基于合成错误形状的启发式，真实 provider 的 403 配额/普通 400 等边界未验；聊天/选句弹层未按 errorCode 特化重试按钮（工具条已做）；`ChatJobStatus.errorCode` 客户端未消费；`session.retry/refresh` 编程入口仍可调用；A/B 延迟（1000/900 vs 30ms）宽裕但非严格事件栅栏；真实取消 60s timer 端到端浏览器未单独驱动。
- **L04**：缓存仅进程内，重启/新 gateway/root 淘汰首次仍全量扫描/哈希；索引依赖文件签名，极端保持签名不变的改写不感知；无真实字节/内存峰值、>4MiB 多块流式上传、真实 Obsidian 多进程并发验收。
- **E06**：index.tsx 8129 行、library-workspace.ts 5213 行仍大；详情主面板/列表行/菜单、阅读器核心状态仍在主体；不宣称完成。
- **E04**：P0 E01 尚未形成旧败新成，D03 进度子场景与真实桌面/Obsidian 并发未验。
- **T05/L05b/L01/L03/E03/T03/T07/E01/E02/A01/T10** 见前批残余与矩阵；真实 DSH 桌面/Obsidian 并发/Research Desk 桌面真实模型仍未验收。

## 13. 第五批最终自动验证（代码/测试 `28866d8`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **113 测试文件通过 / 3 skipped（116）**，**1143 条通过 / 10 skipped（1153）**；TypeScript 通过；Biome **234 files，0 error、152 warnings、137 infos**（`.tmp/audit/b5-check-final.log`）。
- `npm run -w @local/research-desk test:browser`：**70/70 通过**（61 + R04 3 + A03 4 + T09 2；`.tmp/audit/b5-browser-full-final.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **487.3 KB**、`lib/client.js` **1099.3 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `28866d8` 的干净克隆中 **exit 0**（`.tmp/audit/b5-clean-verify.log`）：克隆 **346 个文件**、0 PDF、0 CRLF；`npm ci`、`check`（113 文件 / 1143 条）、`build`（487.3/1099.3/2762.0 KB）、`test:browser`（70/70）全部成功并清理临时检出。
- **最终状态**：35 项 = **19 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09）、15 项部分完成、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收；DSH headless 官方 API 最小 smoke（§6）仅证明路由/模型/密钥可用。


## 14. 第六批：L05b、T07、L03、E03 闭环与 T05 父级预取（代码/测试 `4965736`）

本轮并行：audit-reader 实施 T05 父级预取 + L05b；audit-translation 实施 T07；audit-library 实施 L03；audit-safety 实施 E03 并复核 L03；audit-library 复核 T05/L05b/T07/E03；audit-release 补 R03/R06/R04/A03/T09 旧败新成（`ac5af3c`，[doc](2026-12-27-oldfail-newpass-r03r06.md)）；主代理合并 L03/L03fix/T07 浏览器回放并完成最终验证。

### 14.1 落盘改动

- **L05b**：`index.tsx` 删库视图全局 `h1 page.title`/`p page.subtitle`；保留 reader h2 `阅读：${title}`、返回、库名；根 `data-rd-view` 测试标记。`run.mjs` 旧断言改为 h1=0/旧标题消失/库名仍存在；`entry-library` 可选真实宿主 sidebar+padding 夹具、`entry-workbench` 直接改 `#wb-root`；3 条真实回放（Workbench 标题去重、Workbench 外层宽度无 window resize、library 精确 ResizeObserver 边界+宿主侧栏 990/1310/690→二/三/一）。`window resize=0`、`queryCalls` 不增、无溢出。
- **T05**：新 `bilingual/table-continuation-store.ts`（身份 paperId+documentKey+bytes 对象身份+page；预取上页仅 extract+attachMedia(model,[]) 本地解析、不建翻译 session/不发 RPC；LRU2、同请求去重、generation clear、失败安全；真实挂载替换预取）；`mirror-page.tsx` 可选 documentKey 并贯通注册/关联/清理；`index.tsx` inline 模式且译文侧显示时对当前页/渲染页的未渲染上一页预取，校验 openEpoch/paper/bytes/docKey/memo 对象，切篇/换文档清 store。单测 7 条（新增 4）+ 2 条真实 MirrorPage/entry-bilingual 组件回放（合成 continuation 模型，无第 8 页 RPC；直接挂页 9 先正文后唯一续表徽标、跳页 8 首表无徽标；paper/doc/bytes 隔离、失败无徽标、重挂有界）。
- **T07**：新 `host/translate/inflight-model.ts`：WeakMap<LlmTextPort, Map<key,run>> + exact scope/prompt key；每 waiter 独立 timer/AbortSignal，单取消/超时不影响他人，最后取消才 abort provider，map/timer 清理；`inline.ts` 移除整页 serializePage，缓存写入改读改写合并；`service.ts` selection 共享；`index.ts` selection 传 scopeId=vaultRoot+paperId；cache key 加 glossary 内容指纹；`brief.ts` 新格式缓存加 titleHash/briefDigest，在已验证 DocumentRef.contentKey 匹配下免全文/identify，旧记录/损坏/标题/内容/模型/prompt/版本失败回退或拒绝；`host/index.ts` 传 document。新增 `translation-t07-inflight.test.ts` 17 条（含复核跨 LlmTextPort 回归）、`translation-brief-fast-cache.test.ts` 4 条；主代理为 `entry-bilingual` 加 `?fixture=partial-pending&partial=1` 合成两段+A 缓存 pending B 350ms，并插入 `T07: cached A paints before slow B follow-up and B is requested once` 真实浏览器回放通过（首段先显示、B 只补一次、无循环/错）。
- **L03**：新 `library/list-sync.ts`（paperFromDetail/AfterPatch/AfterDeltas/AfterMutation、mergeLoadedPaper、dropped selected、stale cursor error、root change）；`library-workspace.ts` 本地合并+范围刷新保 100 行；`reloadLoadedRange`/`validateCachedSession` 全已加载页校验（<=200 fresh，>200 快照 cursor 分片）；`verifyDroppedLoadedSelection`；`loadMore` stale cursor 重建重试；同连接 root 切换 `resetBoundStateForLibrarySwitch` 清 UI/查询/选择/草稿/scope/batch + `rootEpochRef` + cancelActiveBatch，全部异步回包捕获 epoch 并 isCurrentSession(target, rootEpoch) 断言；`library/rpc.ts` 保留 ClientRpcError.code。复核发现 must-fix：旧 root 回包仍可污染新 root、Host cursor 不校验 root（跨库旧条目）→ Host `snapshotRoots` 校验 root 不符 ERR_VALIDATION，客户端 loadMore 校验响应 root 并 reset+重载；S1 `resetLastPage` 本地 fallback 改为删除 lastPage 与 Host null 一致。新增 `library-list-sync.test.ts` 10、`l03-root-switch-safety.test.ts` 3；8 条 L03 + 3 条 L03fix 真实浏览器回放（其中 L03fix 覆盖切 root 后 loadMore 丢弃旧 cursor 响应重载 50 行、旧 root 属性保存在途 1200ms 不覆盖新库表单/行、旧 root 导入在途 700ms 不回写/刷新新库）。
- **E03**：`workspace.ts` `uniqueForWrite` 目标重读；`syncWorkspaceSnapshotNote` 不再全库收指纹，仅替换目标 note 身份并设 validationPending；下一次普通/fresh 校验不一致重建；索引按 root `scheduleStoredWorkspaceIndex` 100ms 合并写一次最新快照、flushPending 在查询/失效；项目 link/add-project/create 改 `scanProjects`；`adoptScannedProjects` 比较项目 catalog 置 `projectGraphDirty`，readWorkspaceSnapshot 遇 dirty 丢弃 hybrid/旧索引全量重建；dirty 时 sync 不调度/不落盘 hybrid。新增 `e03-save-performance.test.ts` 4 条，e03-incremental-index 8 条（含外部重叠 P1）；真实 500 篇库 5 次保存 stat 5025→60、readdir 10035→5、索引写 5→1/字节 615,749（基准 2,971,255），parse 20；项目 patch parse 6、scanWorkspace 0。wave6-a 初查项目改名+link 后其它篇诊断 stale must-fix → dirty 修复后独立探针确认 p002 与 fresh scan 完全一致；4 文件 17/17 通过。

### 14.2 独立复核与修订

- [review-wave6-a](2026-12-27-review-wave6-a.md)：T05 当前范围无 must-fix（真实样本/仅图形续表残余）；L05b 完成；T07 must-fix 跨 LlmTextPort 共享错误结果→已用 WeakMap 隔离+2 回归，探针 a=1,b=1；E03 must-fix 项目改名 stale 诊断→dirty 重建后探针一致，可自动验收。
- [review-wave6-b](2026-12-27-review-wave6-b.md)：L03 初查 M1（旧 root 在途回包污染新 root）/M2（Host cursor 未绑定 root、loadMore 跨库追加）must-fix；修复 rootEpoch/cancelActiveBatch/全部 async 回包 epoch 守卫 + Host snapshotRoots + loadMore root 检查；新增 l03-root-switch-safety 3 条真实临时库 unit 与 L03fix 3 条真实浏览器回放通过，S1 同修；最终 M1/M2 resolved，可自动验收；S2/S4/旧 root 服务端写/路径别名等列为残余。
- 主代理集成：L03 API diff 打入 entry-library（vault 克隆、nextQueryError、failNextQueryError/deletePaper/setVaultRoot、setUpdateDelay/setImportDelay），L03 8 条 + L03fix 3 条 + T07 1 条合入 run.mjs；修正 entry-bilingual partial fixture TS 边界；全量 87/87 与 clean 复验通过。

### 14.3 残余（第六批结束后）

- **T05**：真实 K1 p8/p27、Fast-RUA p5/p8、仅图形覆盖才识别的跨页续表、真实 index PDF 第 9 页直跳 E2E 未验；预取模型无 graphics（attachMedia [])，合成 continuation 夹具不等真实样本；LRU 只限预取 2 页、mounted 页模型留到切篇清；真实桌面 1366/125% DPI 未验。
- **E06**：index 约 8182 行、library-workspace 约 5526 行仍大；未继续拆。
- **T07**：未接线 legacy `paper-service.translate` 未传 scope/model（同 key 仍可能合并非目标 provider；新路径经新 service 已隔离）；旧缓存因术语指纹入 key 首次全 cold；合并仅 exact provider 请求粒度（不同批次/重叠单位不共享）；旧格式 brief 首次全文校验；快路径信任已校验 DocumentRef（过期 direct caller 无额外 identify）；真实 provider/大论文性能未测。
- **L03**：Host 8 内存快照/TTL、逐候选 focus 查询可能挤占快照/scope（S2）、批量成功只范围刷新不本地合并（S4）、真实 ≤8 eviction 压力未跑、旧 root 已发出的服务端写不能撤回、路径别名/同 root 重建无法识别（S5）、真实 Host 100+ 行 E2E 仍以 mock 为主。
- **E03**：保存后首次读取仍一次全库 stat/readdir 指纹（0 parse）；项目图外部变化下一次普通/fresh 需全库重建；warm 后外部新复制同 id 副本不立即 duplicate 报警（should-fix）；索引 100ms 合并窗强杀丢一次缓存优化但不丢笔记且冷恢复重建；无 fsync；索引仍 v1 文件名；多 root 切槽首保存可能回退目标扫描；无真实 Obsidian 并发/大库内存验收。
- **L04/L01/E04/T03/T09 残余/T01/E01/E02/A01/R01/R02/T10** 见前批矩阵；T09 真实 provider 形状/聊天 UI 特化未验；E04 P0 仅 E01 缺旧败新成且真实桌面未验。
- **真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收**。

## 15. 第六批最终自动验证（代码/测试 `4965736`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **118 测试文件通过 / 3 skipped（121）**，**1185 条通过 / 10 skipped（1195）**；TypeScript 通过；Biome **242 files，0 error、162 warnings、138 infos**（`.tmp/audit/b6-check-4.log`）。
- `npm run -w @local/research-desk test:browser`：**87/87 通过**（原 70 + T05 2 + L05b 3 + L03 8 + T07 1 + L03fix 3；`.tmp/audit/b6-browser-full-final.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **500.7 KB**、`lib/client.js` **1120.7 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `4965736` 的干净克隆中 **exit 0**（`.tmp/audit/b6-clean-verify.log`）：克隆 **356 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（87/87）全部成功并清理临时检出。
- **最终状态**：35 项 = **23 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03）、11 项部分完成、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收。


## 16. 第七批：T03、L04 闭环与 L01/E01/L03 S4/E06 推进（代码/测试 `9dbd272`）

本轮并行：audit-translation 实施 T03 并复核 L01/E01；audit-reader 实施 L01/E01；audit-safety 实施 L04（发现并修 >4 MiB 上传真实阻断）；audit-library 实施 L03 S4 + E06 detail-tabs；四代理交叉复核 T03/E01/L03S4/L04；主代理合并全部回放、修复复核 must-fix 后重跑验证。

### 16.1 落盘改动

- **T03**：`shared/translate.ts` optional `acceptWaitingPhases/acknowledgedWaitingPhase/waitingPhase`；`host/rpc.ts` 转发 2 字段；`host/index.ts` opt-in 分阶段 cache→brief?→first-batch→result（legacy 单次 settled，诊断 waiting-cache/brief/first-batch），ack brief abort 直接退出；`page-session.ts` 等待 ack 状态机、重复/乱序/3阶段上限 halted、强制刷新 `force ? isCurrentSource : isCurrentMissing`、retry/refresh `!== 'retryable'`、halted/active=false 清 refreshError/refreshing/retrying；`toolbar-status.ts` 等待/补译中/补译失败/重译失败/固定安全文案，`fixedTranslationErrorNotice`；`mirror-page.tsx` opt-in/ack/waitingPhase/retrying 透传、非重试错误隐藏横幅；`index.tsx` selection catch 使用 fixed notice、清除 retry、上报 errorCode；测试 page-session 4+、Host force refresh waiting、toolbar/hot-cache 等；主树合并 6 条新回放（3 阶段、ERR_MODEL_AUTH 无重试/raw、第二批只补缺、重译失败保旧稿、forced refresh waiting 不循环、selection auth 固定 notice/无重试/无 raw）。复核三项 must-fix 修复后复验 resolved；残余真实 provider/桌面等待、ack brief 重复准备、waiting 诊断口径、legacy paper-service。
- **L04**：根因 `UploadStore.append` 的 `BASE64_CHUNK.test` 对 5.6M 字符块栈溢出；改线性 `isValidBase64Chunk`（严格等价旧集合/错误码）+ `onChunkWritten` 测试 seam。`l04-large-upload.test.ts` 4 条真实 9,449,529 B PDF 三 chunk 经 gateway/RPC 增量写盘/发布/SHA/逐字节/清理/重复 finish/5MiB+17 两 chunk 计数/同名并发/abort/padding；`l04-acceptance-metrics.test.ts` 1 条真实 500 篇库（hashFile 真字节）首批/第二批/新 importer 计数及内存参考。独立复核无 must-fix、30/30、5.6M 串 11–18ms、接受集等价。残余缓存进程内/重启全量哈希/无 UI 大文件 E2E/内存无 SLA/分析 seam 与常量 metrics 标注。
- **L01**：`index.tsx` 删 `refreshVault` 与未渲染 `vault/vaultStatus/VaultInfo`；保存标签/状态/进度不再 vault.get；返回库重新查询；`entry-workbench.tsx` mock library.query/detail 动态从 noteMeta 返回 tags/status/lastPage/facets；L01 回放断言库行已读/上次第 2/2 页与 l01-saved facet、vault.get=0、query 1→2。残余旧路由/断连/空库/热启动等，整项仍部分。
- **E01**：`client-diagnostics.ts` PageAttemptTracker（enabled 才生成 requestId/读时钟/上报；关闭零 id/计时/RPC；去重/取消/被替换/未 canvas-ready 拒绝）；`index.tsx` 阅读/翻译阶段代理（rAF + 可见容器 + canvas painted + 非空 zh for first-visible、同 attempt requestId、隐私白名单、取消/切篇/文档变化校验）；`entry-workbench` ?diag 捕获；4 回放。复核 M1–M4 发现并修：MirrorPage 仅新鲜抽取开 attempt、缓存重挂不伪报/不耗 pendingClick（events/RPC 不增）、extract await 前后页/paper/epoch 校验、仅目标页 canvas-ready 排程 rAF、first-visible 自校验源 canvas painted、关闭前检 reporter；M5 engine attemptId 仍残余。L01/E01 复核最终：M1–M4 resolved、L01 mock resolved；窄口径验收，整项仍部分。
- **L03 S4**：`list-sync.ts` detailAfterAcceptedDeltas/acceptedBatchDeltas/mergeAcceptedBatchRows、paperAfterDeltas 保型；`library-workspace.ts` mergeAcceptedBatchResult 只合 saved/unchanged 到行/详情/表单（dirty 草稿保留，未加载不造行），report/busy 前本地更新；刷新失败保本地、权威刷新纠偏；重试/失败不改基线。新增 list-sync 3 +2 条真实浏览器回放（失败刷新保留已保存/报告/草稿；延迟刷新时 accepted tag 即时更新且最终权威刷新保持）；复核无 must-fix、79 unit/23 browser；should-fix server title/延迟 facets/更多 delta/竞态列为残余。
- **E06**：新 `library/detail-tabs.tsx` 516 行纯 props（DetailTabBar/NotesTab/HighlightsTab+纯 helper），library-workspace 5662→5269（−393；完整行口径；新文件 516）；DOM/id/aria/tabIndex/键盘/内容/复制回调等价；新增 `library-detail-tabs.test.ts` 9 条；复核无 must-fix。index 8794 行/library 5269 行仍大，仍部分。

### 16.2 复核与修订

- [review-wave7-t03](2026-12-27-review-wave7-t03.md)：must-fix 3（forced refresh waiting 无限 RPC、UNAVAILABLE retry/refresh 未拒、协议违规/离页 refreshing 卡重译中）全部修复并复验（page-session 38/toolbar 33/hot-cache 20/pipeline10；宿主 force refresh waiting；browser 99/99）；残余 ack brief 重复准备、synthetic 诊断 complete+waiting、mock missingIds 形状、真实桌面/模型等待。
- [review-wave7-reader](2026-12-27-review-wave7-reader.md)：E01 M1–M4 resolved；M5 PageTranslationSession 关闭仍 UUID 残余；L01 mock resolved、整体仍部分（旧路由/连接恢复等）。E01 仅新颖阅读/翻译埋点可自动验收，真实首段时长/桌面未验、redo click 残余。
- [review-wave7-library](2026-12-27-review-wave7-library.md)：S4/E06 无 must-fix；实跑 5 文件 79 unit、23 browser；行数口径纠正（合计 +123，非净减）；S4 should-fix 服务器 title/延迟 facets 等。
- [review-wave7-l04](2026-12-27-review-wave7-l04.md)：无 must-fix；base64 接受集等价、5.6M 串线性、9MiB 真实链路、500 篇计数真实；L04 核心可自动验收；度量 synthetic/常量字段标注、append 先解码后超限、缓存持久化/真实桌面残余。
- 主代理合并 T03 6 回放（含 forced refresh）、L03 S4 2 回放、entry-library patch（conflictNextBatchItem/setQueryDelay）、entry-workbench queued error/passthrough、index selection fixed notice；最终 99/99、check 0。

### 16.3 残余（第七批结束后）

- **T03**：真实 provider/真实桌面等待时长与断网/限流未验；Host ack brief 可能重复准备 brief（性能）；waiting synthetic 诊断 `complete+waiting-*` 口径；Workbench waiting mock `missingIds:[]` 与真实 Host 全 ids 形状差异；legacy paper-service 未传 scope/model、旧划词缓存 cold、聊天单次 RPC 无超时等沿用 T07/T09。
- **L04**：缓存/已验证哈希仅进程内；重启/新 gateway/root 淘汰/多进程首次仍全量 scan/hash；无浏览器/UI >4 MiB 端到端；内存读数是整测试进程参考无 GC/无 SLA；synthetic analyze seam/expected bytes 字段应标注；同步大块写入阻塞事件循环；被杀进程临时文件按 24h 启动清理、无立即释放；极端 append 超声明大小先解码分配 should-fix。
- **L01**：旧 `vault.get`/`library.page` 路由/legacy 接口仍在；断连/空库/热启动/连接恢复/PDF 打开耗时未实测；仅阅读器保存零 vault.get+返回库查询窄口径验收，整项部分。
- **E01**：真实桌面/模型首段等待时间未测；redo/retry 无 click 阶段（仅首次切入双语记录）、缓存短路省略 extract/first-paint、PageTranslationSession 关闭仍生成 attemptId（全局零 UUID 未达）；阅读多页交错/延迟 extract 未独立构造确定性浏览器时序；E02 首次阅读时长仍未做，整项部分。
- **L03 S4**：服务器 title 未写本地行；延迟 reload 期间 facets/totals/筛选成员仍旧（权威刷新纠回）；未覆盖全部 batch 操作/hidden/unloaded/二次 mutation/切篇；今后 batch delta 扩展需同步 detail 合并。
- **E06**：index 8794 行/library 5269 行+detail-tabs 516 仍大，继续拆分未做，整体部分。
- **T05/E02/A01/R01/R02/E04/T10** 见前批；E04 P0 仅 E01 缺旧败新成，真实桌面/Obsidian 并发未验。

## 17. 第七批最终自动验证（代码/测试 `9dbd272`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **121 测试文件通过 / 3 skipped（124）**，**1232 条通过 / 10 skipped（1242）**；TypeScript 通过；Biome **246 files，0 error、165 warnings、138 infos**（`.tmp/audit/b7-check-final.log`）。
- `npm run -w @local/research-desk test:browser`：**99/99 通过**（此前 87 + L01/E01 4 + L03 S4 2 + T03 6；`.tmp/reader/logs/round7fix-browser.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **503.3 KB**、`lib/client.js` **1148.2 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `9dbd272` 的干净克隆中 **exit 0**（`.tmp/audit/b7-clean-verify.log`）：克隆 **362 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（99/99）全部成功并清理临时检出。
- **最终状态**：35 项 = **25 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04）、9 项部分完成（T05/E01/E02/A01/E04/R01/R02/L01/E06）、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收；DSH headless 官方 API 最小 smoke（§6）仅证明路由/模型/密钥可用。


## 18. 第八批：R01/R02 证据、E02 缓存统计、E06/S4 与 T03/T07 打磨（代码/测试 `3ec1bef`）

本轮：audit-reader 核查 R01/R02 现有实现并补 3 条深层回放；audit-safety 做 E02 reader 运行统计/测试；audit-library 再拆 detail-header/list-rows 并补 S4 title；audit-translation 打磨 T03/T07 ack brief/诊断；audit-release 补 E01/L01 旧败新成；四代理交叉复核 E02、T03/T07 打磨、R01/R02、E06/S4；主代理集成与最终验证。状态保持 25/9/1。

### 18.1 落盘改动

- **R01/R02**：`run.mjs` +415 行 3 新回放（无产品代码改动，既有实现已覆盖）：`R01 focus, AI dock and exit keep page-2 reading anchor without drift`（offset 0.2048→0.2047→0.2048→0.2048、页2）；`R02 T03 waiting/redo failure/retry/non-retry auth stay operable on last page depth`（scrollTop=1093、三阶段等待、旧稿保留、鉴权重试控件隐藏）；`R02 Escape closes menu then AI one layer at a time at depth; fixed menu inside viewport`（fixed menuTop70/barBottom66、先菜单后 AI、anchor0.205→0.205）。复核确认核心已由先前实现修复；残余缩放事务/旧35%路径/仅2页/真实桌面/搜索抓手折叠/键盘焦点回放等仍列。
- **E02**：`host/vault/reader.ts` 新增 `VaultReaderRuntimeStats`/`vaultReaderRuntimeStats()`/`resetVaultReaderRuntimeStats()` 只读计数（parsePdf/pdfRead Bytes、parseCache read attempts/hits/writes、open/page、geometry hits/misses、snapshotHits、inflightJoins、readersCreated、pdfChunkCalls/Bytes）；`e02-reader-cache-coverage.test.ts` 5 条真实临时 vault/PDF：冷 open parse1/read1；5 次几何 hit；readText/fullText/identify/prepareContext 热不增；brief/lookup/inline/repair 不重 parse/read vault；跨论文/vi.resetModules 仅读盘 cache JSON。E01 计时/ Host text-read/context-prepare 可观测性记录，未造真实用户时长。
- **E06/S4**：新 `library/detail-header.tsx`(371)、`library/list-rows.tsx`(164) 纯 props；`library-workspace.ts` 5269→4856（−413）；总 library 代码 4856+535=5391 vs 5269（+122）。`list-sync.ts` title 合并：accepted-only、title-only 空 delta、detail/bases/selectionLabels、不覆草稿；`library-list-sync` 15，新视图 8+3，library 145 tests，15 browser 回归。
- **T03/T07 polish**：`host/index.ts` one-shot brief outcome 缓存（TTL30s/上限8/key含 root+id+documentKey+model+title；ack first-batch 复用不重 load/resolve/冷却，cache/brief 清旧，abort 不存）；waiting diagnostic stage waiting + status，无 duration；hot-cache 23、diagnostics-pipeline 11 等测试；legacy paper-service 确认死代码未接。
- **E04**：`98a14c3` 新 [E01/L01 旧败新成](2026-12-27-oldfail-newpass-e01-l01.md)：旧 278b01c（产品 4965736）vs 新 9dbd272；E01 阅读旧超时且无阶段遥测（canvas 实际已可见、diagEvents 空，不是旧报错时间）；L01 旧保存后 vault.get=1 新 0 且库新状态；P0 八项有记录/完成对照，E04 仍部分。

### 18.2 复核结论

- [review-wave8-e02](2026-12-27-review-wave8-e02.md)：无 must-fix；统计/测试/限定口径如实；should-fix 计数尝试/成功口径注释、全局聚合说明、parse失败/并发/TTL等覆盖；E02 机制可自动验收、整项仍部分（真实首次阅读时长）。
- [review-wave8-polish](2026-12-27-review-wave8-polish.md)：无 must-fix；独立探针跨 PDF/标题/TTL/上限/冷却通过（6 文件 126 条 +3 探针）；should-fix 瞬态未冷却失败/missing 不缓存、30s 磁盘缓存不重验、legacy 死代码未删。
- [review-wave8-r01r02](2026-12-27-review-wave8-r01r02.md)：无 must-fix；10/10 R01/R02 过滤通过、动态断言真实；should-fix 深层 bar 在屏/点击后 scrollTop/旧稿 DOM/菜单 top>=0/焦点键盘；R01/R02 fixture 核心可验收、整项仍部分。
- [review-wave8-e06](2026-12-27-review-wave8-e06.md)：无 must-fix；145 unit、17 browser 通过；行数口径纠正为 −413/+535/合计+122；should-fix title 浏览器路径/title-only 直接断言/组件复用 canCreateProject/交互点击覆盖。

### 18.3 残余（第八批结束后，9 项部分 + T10）

- **T05**：真实 K1/Fast-RUA/仅图形续表/真实 index PDF 第9页 E2E 样本缺。
- **E01**：真实桌面/模型首段等待、redo/retry click 阶段、缓存短路省略阶段、PageTranslationSession 关闭仍构造 attemptId（引擎零 UUID 未达）；多页交错/延迟 extract 未独立确定性回放。**E02**：真实用户首次阅读时长未采集、Host 与客户端无共同 requestId、统计全局聚合与尝试/成功口径需注释、resetModules 非真实 OS 冷缓存；无真实桌面/大库内存测试。
- **R01/R02**：缩放仍独立锚点事务未统一、旧35%路径冗余但门控、2页 fixture/无长文多页与首页中间页、真实桌面 DPI/sidebar 未测；搜索/抓手仍在非 sticky 行未折叠；焦点/方向键/深层 bar 在屏/点击后 scrollTop/Esc 菜单 top>=0/旧稿 DOM 断言 should-fix。
- **L01**：旧 vault.get/library.page 路由/legacy 接口、断连/空库/热启动/连接恢复/PDF 打开计时未闭环。
- **E06**：index 8794 行、library-workspace 4856 行 + detail-tabs516/detail-header371/list-rows164 仍大；S4 延迟 facets/筛选成员/future delta 字段/标题浏览器路径残余。
- **T03/T07**：瞬态未冷却失败与 missing 不应缓存、30s 内磁盘 brief cache 不重验、legacy paper-service 未删；真实 provider/桌面等待未验；聊天单次 RPC 超时等沿用。
- **E04**：P0 八项有记录/完成对照但 E01 仅缺遥测、D03 进度旧探针零写、T09/R04 非旧败等；真实桌面/Obsidian 并发/模型未验，E04 整项部分。
- **A01** 真实桌面输入法、**T10** 同页并发实验需真实桌面/隔离授权，仍暂停；真实 DSH 桌面/Obsidian 并发与 Research Desk 桌面真实模型质量/费用未验收。

## 19. 第八批最终自动验证（代码/测试 `3ec1bef`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **124 测试文件通过 / 3 skipped（127）**，**1254 条通过 / 10 skipped（1264）**；TypeScript 通过；Biome **251 files，0 error、165 warnings、138 infos**（`.tmp/audit/b8-check-final.log`）。
- `npm run -w @local/research-desk test:browser`：**102/102 通过**（99 + R01/R02 3；`.tmp/reader/logs/round8-browser.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **507.1 KB**、`lib/client.js` **1149.8 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `3ec1bef` 的干净克隆中 **exit 0**（`.tmp/audit/b8-clean-verify.log`）：克隆 **372 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（102/102）全部成功并清理临时检出。
- **最终状态**：35 项 = **25 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04）、9 项部分完成（T05/E01/E02/A01/E04/R01/R02/L01/E06）、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收。


## 20. 第九批：E01 引擎零 UUID/点击阶段、brief 快照收口、filters-sidebar 与 E04 扩展旧败（代码/测试 `e6939d3`）

本轮：audit-reader 做 E01 零 UUID/redo·retry click/R02 断言；audit-translation 收口 brief outcome/快照/死代码；audit-library 拆 filters-sidebar/补齐 S4 title；audit-release 做 E03/T07/L03-S4 旧败新成；audit-translation、audit-safety、audit-reader 交叉复核并复验 must-fix；主代理合并回放与最终验证。状态保持 25/9/1。

### 20.1 落盘改动

- **E01/R02**：`PageTranslationSessionOptions.diagnosticsEnabled` 默认关闭，关闭时构造/run/refresh/retry 零 UUID 工厂、attemptId 空哨兵；enabled 每新 run 新 UUID 且同 run 贯穿；`attemptIdLocked` 阻止中途启用在旧 run 补造 UUID。`MirrorPage` diagReport/beginAttempt 拒绝空 id，translate.attempt/repair 仅 enabled 且 requestId 非空才 begin/报事件/带 id，旧 run 省略字段不发空串；layout-ready/first-paint 仅当前非空。`index/mirror` `requestInlineRetry/requestInlineRedo` 在真实点击事件当刻记 pendingClick，工具栏两按钮与 banner 共用，新 attempt click→request-start→…→page-end（lead 0–3ms；失败/旧稿不伪报 first-visible）。R02 两条深层回放加固 bar/menu rect 在视口、scrollTop 保持、旧稿 zh 文本逐项相等。新增 2 回放（redo/retry/banner click；关闭零 UUID）+ mid-run 回放（总数 102→104→107）；client-diagnostics +?，unit 定向 93/165。
- **T03/T07**：`brief.ts` 新增 `PaperBriefCacheSnapshot`、`snapshotPaperBriefCache`（lstat 拒 symlink/非普通/空/>1MiB，SHA-256+size，判别 ok/not-backed-by-disk/capture-failed）、`isPaperBriefCacheSnapshotCurrent`、只读 `paperBriefFailureCoolingDown`；`host/index` outcome 仅 ready+snapshot ok 或冷却中 failed，take 重验快照/冷却，否则 fallback；瞬态/missing 不记并可恢复；删除 `host/services/paper-service.ts` 242 行死代码。hot-cache 23→30，新 snapshot 6；定向 68/68。
- **E06/S4**：新 `library/filters-sidebar.tsx` 469 行纯 props（FilterSidebar/FilterDrawer/ActiveFilterChips）；main `library-workspace.ts` 4856→4446（−410），本轮总 +59；`detail-header.tsx` disabled 复用 canCreateProject；list-sync 16 / return-state 21 / 新 filters 4 / 全 library 151；主树合 2 条真实 browser（S4 R9 title/draft/reload；filters sidebar/chips）通过，总数 104→106。
- **E04**：`c359f70` 新 [E03/T07/L03-S4 旧败新成](2026-12-27-oldfail-newpass-e03-t07.md)：旧/新归档实际运行；E03 陈旧 B 两版过（未成旧败），热保存 I/O 与项目 patch 旧败新成；T07 相同 attempt 合并不计旧败，跨端口共享错误/提前 abort/热读重复旧败新成；S4 旧 1/2 新 2/2。

### 20.2 复核结论

- [review-wave9-e01r02](2026-12-27-review-wave9-e01r02.md)：初查 E01 M1（运行中 off→on 空 requestId 断链）must-fix；修复后复验 resolved，无新增 must-fix。R02 加固真实无削弱。残余：lead 数值断言、零 UUID 回放未实际 retry/banner、pendingClick cancel/关闭诊断未主动清、getter 抛错、无 refresh 后续 run 沿用旧/空 id、重译替换稿无 first-visible、真实桌面/provider 未验。
- [review-wave9-brief](2026-12-27-review-wave9-brief.md)：初查无 must-fix（路径/哈希/无泄漏/冷却/删除安全），should-fix：symlink/无大小上限、snapshot 不可用混为 undefined、篡改检测 fallback 接受改后缓存、snapshot 与旧 brief 极短并发窗口。加固 lstat/1MiB/discriminated status/保守 fallback + 6 snapshot/2 hot-cache 测试后复验 should-fix 1/2 resolved，无新 must-fix。保留残余：本地缓存非恶意、snapshot 不防重算 digest 的自洽篡改、lstat→read TOCTOU、custom reader 无磁盘 backing；测试/注释明确非防篡改。
- [review-wave9-library](2026-12-27-review-wave9-library.md)：无 must-fix；filters 等价/无 hooks/query 提交归父级、S4 title/canCreateProject 通过；主树新 2 回放真实 2/2、106 total，定向 unit 58/151、browser 17 filter；行数 −410/+469/+59 核实；should-fix：props.query 闭包 vs sessionRef 极端同步连点差异、drawer 窄屏焦点/展开收起/hidden/skipped browser 覆盖。

### 20.3 残余（第九批结束后）

- **E01**：详见复核残余；已把引擎关闭零 UUID、运行中不补造、redo/retry/banner 点击阶段 residual 代码修完；真实桌面/模型时序和更换稿 first-visible 仍缺；E01 整项仍部分；E02 仍部分（真实时长/跨端 requestId，见 §18）。
- **T03/T07**：brief 本地缓存非恶意威胁模型；snapshot 非防篡改/认证、lstat→read TOCTOU 极小窗口；无磁盘 backing custom reader 保守走正常路径；真实 provider/桌面等待未验。
- **E06/S4**：main 仍 4446（index 8828 仍大），本轮总 +59；drawer 窄屏焦点/展开收起/hidden title/skipped browser、props.query 极端同步连点未覆盖；L03 S4 原延迟 facets/未加载成员/future delta 残余。
- **E04**：新增 P1 E03/T07/S4 旧败证据；陈旧 B 未成旧败、T07 同 attempt 旧也合并不计旧败、S4 共享标签旧也过仅护栏；真实桌面/Obsidian/模型/多进程、D03 进度边界、E01 仅缺口等仍在，E04 部分。
- **R01/R02、L01、T05、A01/T10** 沿用：R02 本轮断言 should-fix 已补一部分；真实桌面/长文多页/缩放统一/搜索抓手折叠、L01 旧路由/断连/空库/热启动、T05 真实样本、A01/T10 授权暂停等未闭环。
- **测试观察**：一次全量 `npm run check` 在 `tests/unit/chat-completion.test.ts` “keeps RPC-clipped 12,000-unit…” 用例 afterEach Windows `rm` 报 `ENOTEMPTY`；该文件单独复跑 30/30、完整全量复跑 exit0。未改该测试/产品；记为需继续观察的清理时序 flake，不宣称已根治。

## 21. 第九批最终自动验证（代码/测试 `e6939d3`）

- `npm run -w @local/research-desk check`：最终 **exit 0**；Vitest **126 测试文件通过 / 3 skipped（129）**，**1276 条通过 / 10 skipped（1286）**；TypeScript 通过；Biome **253 files，0 error、169 warnings、138 infos**（`.tmp/audit/b9-check-final3.log`）。此前一次全量 check 见 §20.3 的 `chat-completion` 清理瞬态，单文件与全量复跑均通过。
- `npm run -w @local/research-desk test:browser`：**107/107 通过**（`.tmp/audit/b9-browser-full-1.log` 为 106，mid-run 修复后新增 107；clean verify 复跑 107/107）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **510.0 KB**、`lib/client.js` **1152.2 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `e6939d3` 干净克隆中 **exit 0**（`.tmp/audit/b9-clean-verify.log`）：克隆 **379 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（107/107）全部成功并清理临时检出。
- **最终状态**：35 项 = **25 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04）、9 项部分完成（T05/E01/E02/A01/E04/R01/R02/L01/E06）、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收。


## 22. 第十批：E01 收尾、ReaderTopbar/library chrome、L01 RPC 退役与 chat 清理根因（代码/测试 `1b07d38`）

本轮：audit-reader 做 E01 cleanup + ReaderTopbar；audit-library 做 library chrome + S4 测试已前轮；audit-safety 修 chat ENOTEMPTY +退役 legacy RPC；audit-translation、audit-reader、audit-library 交叉复核；主代理合并/验证。状态保持 25/9/1。

### 22.1 落盘改动

- **E01/R02**：index `clearMirrorPendingClick/armMirrorPendingClick`（3s TTL timer 按对象身份、新点击清旧 timer；关闭诊断/退出对照/切篇 reset/停止/卸载主动清；诊断关闭零 timer/Date.now）；page-session/MirrorPage 对 getter 抛错首次锁存静默无 id，不抛错/不写日志/不中断翻译；run.mjs timing bounds（finite/非负/duration<=elapsed+2/start<=end/wallSpan 对齐）和零 UUID 序列扩展 redo→toolbar retry→banner retry；mid-run 回放保持。新 `reader-topbar.tsx` 319 行纯 props 搬原 412 行 sticky 顶栏；index 8828→8617（−211；总+108）；新 reader-topbar.test 3。
- **E06**：新 `library/chrome.tsx` 593 行纯 props（baseAssetDescription/BaseAssetSection/InfoPopover/Topbar/Banners），main 4446→3993（−453；本轮 +140）；新 library-chrome.test 5；library 14 文件 156；临时 browser 16/16。
- **L01**：shared/rpc.ts 删 RPC_METHODS `library.page`/`vault.get` 与 RpcResults；host/rpc.ts 删 LibraryGateway.libraryPage、VaultGateway.get 与 switch/imports；rpc.test 改退役契约（RPC_METHODS 无两方法；spy gateway 调用两端点均 ERR_NOT_FOUND 且 spy 0 次）。内部 host/index backing/shared/vault LibraryPageResult/browser mock 保留不暴露；L01 仍部分。
- **chat 清理 flake**：根因测试 afterEach `invalidateWorkspaceSnapshot(root)` 错传外层 mkdtemp root，pending timer key 是 vault=root/vault；首修被复核独立探针证伪；改为 `invalidateWorkspaceSnapshot(vault)` 同步 flush/cancel 后 `rm(root,maxRetries5,retryDelay20)`；探针 3/3、单文件 15/15 无新 orphan；只改测试清理/注释。

### 22.2 复核结论

- [review-wave10-e01](2026-12-27-review-wave10-e01.md)：无 must-fix；10 文件 165 unit、20 browser 过滤；ReaderTopbar 行为/refs/回调/E01 cleanup 复核通过；should-fix：ReaderTopbar 单测非真实挂载（真实 R02/R06 覆盖）、pending 被消费后 timer 闲挂至多 3s、MirrorPage 自定义 throwing reporter 无专门单测、timing bounds 是边界非 SLA、自动新增 units 沿用旧/空 attempt 残余。
- [review-wave10-chrome](2026-12-27-review-wave10-chrome.md)：无 must-fix；library 14 文件 156、20 browser 通过；−453/+593/+140 与总 5590 核实；should-fix：Topbar IME composition→Enter 不提交真实回放、InfoPopover/Banners 浏览器点击/关闭/重试、preventDefault/notice 非成功分支断言。
- [review-wave10-safety](2026-12-27-review-wave10-safety.md)：初查 chat wrong root 必须修（外层 root 漏 timer），修复后复验 resolved（chat30+rpc23=53，探针3/3，15轮压力）；RPC 退役可验收（51 methods/cases一致、RpcResults 43 keys无孤立、旧调用 ERR_NOT_FOUND+spy0）；should-fix 产品 workspace/gateway dispose 与长期 drain 自检；内部 backing 未清属已记录残余。

### 22.3 残余（第十批结束后）

- **E01**：真实桌面/模型首段等待、替换稿独立 first-visible、自动新增 units 无 refresh/retry 沿用旧/空 attempt、pending 被消费后 timer 闲挂 3s、MirrorPage 自定义 reporter 单测不足、真实 lead SLA；整项仍部分。E02 仍部分（真实首读时长/跨端 requestId，见 §18）。
- **E06**：main 3993/index 8617 仍大；残 RowMenu/ResetDialog/DetailPane/ListPane/import wrappers；本轮 +140（not net reduction）；chrome/IME/popover/banners browser 交互 should-fix。
- **L01**：RPC 协议/handlers 退役但内部 legacy backing（libraryPage/vault get、shared/vault LibraryPageResult、reading-progress-status 直接调用）在；连接恢复仅 apply 一次；断连/空库/热启动/PDF 打开计时未验，整项仍部分。
- **chat**：测试 teardown 已治本（正确 vault flush/cancel），无产品改动；workspace/gateway 无显式 dispose，长期若销毁 vault root 应调用同 helper（unref timer 只写 disposable cache，不丢笔记）。
- **R01/R02、E04、T05、A01/T10** 沿用：R02 本轮 timing/零 UUID/ReaderTopbar 回放加强；真实桌面/长文多页/缩放/搜索抓手/真实模型、L01 等未闭环；E04 仅证据/真实桌面并发未验；T05 样本缺；A01/T10 暂停。
- **测试**：本批全量 check 多次 exit0，chat 清理问题已通过正确 root 修复并独立验证，不宣称其他 Windows 临时清理竞态已清零。

## 23. 第十批最终自动验证（代码/测试 `1b07d38`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **128 测试文件通过 / 3 skipped（131）**，**1284 条通过 / 10 skipped（1294）**；TypeScript 通过；Biome **257 files，0 error、168 warnings、138 infos**（`.tmp/audit/b10-check-final.log`）。
- `npm run -w @local/research-desk test:browser`：**107/107 通过**（`.tmp/reader/logs/round10-browser.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **508.4 KB**、`lib/client.js` **1154.9 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `1b07d38` 干净克隆中 **exit 0**（`.tmp/audit/b10-clean-verify.log`）：克隆 **386 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（107/107）全部成功并清理临时检出。
- **最终状态**：35 项 = **25 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04）、9 项部分完成（T05/E01/E02/A01/E04/R01/R02/L01/E06）、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收。


## 24. 第十一批：L01 自动验收完成、E06 detail-overlays/IME 修复与 chrome 回放（代码/测试 `c545bae`）

本轮：audit-reader 做 L01 客户端恢复/空库/热启/PDF 共享；audit-safety 清 L01 Host backing；audit-library 再拆 detail-overlays 并补 chrome 真实回放；audit-safety/audit-translation/audit-reader 交叉复核；主代理合回放、提升 Host 证据、验证。**L01 按矩阵自动验收口径完成（限定 fixture/mock）**，状态 **26/8/1**。

### 24.1 L01 落盘改动

- **客户端**：新 `client/connection-recovery.ts` 37 行（稳定对象、每次 rpc.call 懒解析当前 DSH connection、抛错/undefined 离线错误、参数/signal 透传、isLoopback 安全、无 timer/轮询）；index apply 注入稳定 adapter、`useBridge` 返回 retry、真实 `data-rd-bridge-retry` 按钮、固定 defaultTranslate、bridge error→manual retry loading→ok 以 libraryRecovery key 重挂一次；`paper.lastPage.get` open 去重 `refreshNoteMeta(...knownLastPage)` 数值/null 复用、undefined 回退；entry-workbench 新增 `?empty/?offline/?loaderDelay`、setConnectionOnline、pdfModuleLoads/connectionOnline 计数；run +5 回放（empty/offline/query transient retry/PDF preload-open share/warm remount）107→112；connection-recovery.test 3。
- **Host**：删除未暴露 `gateway.vault.get`/`gateway.libraryPage` 与 unused imports、dead `host/vault/library.ts` 182 行、`vault-library.test.ts` 277 行、`shared/vault LibraryPageResult/LibraryQuery`；reading-progress-status 迁移至 `gateway.workspace.query({statuses:['在读']})` 等价断言并 invalidate vault；vault-safety 保留 scan/安全；Host 探针从 `.tmp/l01` 提升为常驻 `tests/unit/l01-host-evidence.test.ts`（1 passed）。
- **整体验收**：复核确认旧公开 RPC 退役+内部 backing/dead 模块清理；保存/返回零 vault.get+fresh；手动恢复/空库/离线/热启/PDF 共享真实计数；Host 空/热不扫不解析证据。明确残余：公开兼容/迁移 RPC `vault.scan/set/migrate`、`library.list/get/update` 有意保留；真实 DSH 注入服务生命周期/桌面/真实 PDF·模型毫秒 SLA 未测（全局环境残余）；client should-fix null/rpc getter 抛错/locale 固定/并发快重点击 deferred/knownLastPage 时点/预热点击早于 idle/大 PDF 多 chunk。**不宣称 legacy 全删或真实桌面。**

### 24.2 E06/overlays/IME

- 新 `library/detail-overlays.tsx` 466 行纯 props：RowMenu/ResetDialog/DetailPane；main 3993→3687（−306，含 IME +6；新 466；本轮 +160；全部新模块 5750 vs 5590）；overlay 单测 6、library 15 文件 162 条。
- IME 真实缺陷：composing Enter 未 preventDefault→form 隐式 submit 搜索；修 `handleSearchKeyDown` native isComposing||ref 时 preventDefault return；compositionend 后 Enter 提交一次。entry-library 加 test-only base status/update hooks，合 3 条 chrome browser 回放（Topbar IME、InfoPopover/Base 失败→重新检查→安装→success notice/backdrop、Banners retry/focus 知道了/error role close）；总 112→115；全量 115 过。
- 复核无 must-fix；should-fix IME 原生 keyCode229/Process 键/仅 native isComposing、RowMenu/ResetDialog 键盘端到端、DetailPane projectPanel 嵌套点击。

### 24.3 残余与状态

- **自动验收完成 26**：T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04/**L01**。
- **部分完成 8**：T05/E01/E02/A01/E04/R01/R02/E06；**未开始 1**：T10。
- **L01 后续可选**：提升 client should-fix 防回归、保留公开 legacy RPC 政策单独评审（不阻断本轮矩阵口径）；真实 DSH 服务/桌面需隔离授权。
- 真实 DSH 桌面/Obsidian/模型继续暂停；E01/E02 真实时长、R01/R02/R04 真实桌面、E04 真实并发、T05 样本、A01/T10 授权均为剩余外部/长期残余。

## 25. 第十一批最终自动验证（代码/测试 `c545bae`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **130 测试文件通过 / 3 skipped（133）**，**1283 条通过 / 10 skipped（1293）**；TypeScript 通过；Biome **260 files，0 error、174 warnings、128 infos**（`.tmp/audit/b11-check-final3.log`）。
- `npm run -w @local/research-desk test:browser`：**115/115 通过**（`.tmp/audit/b11-browser-full-1.log`；R11 chrome 3 条 `.tmp/audit/b11-browser-library2.log`）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **503.6 KB**、`lib/client.js` **1158.7 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `c545bae` 干净克隆中 **exit 0**（`.tmp/audit/b11-clean-verify.log`）：克隆 **392 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（115/115）全部成功并清理临时检出。
- **最终状态**：35 项 = **26 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04/L01）、8 项部分完成（T05/E01/E02/A01/E04/R01/R02/E06）、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收。


## 26. 第十二批：R01/R02 自动验收完成、E06 list-view、workspace/gateway dispose（代码/测试 `c1587cc`）

本轮：audit-reader 做 R01/R02 缩放/末页余量/8页矩阵/键盘焦点；audit-library 再拆 list-view；audit-safety 实现 workspace/gateway dispose；audit-translation/audit-safety 交叉复核；主代理清死 imports、合 R12 回放、验证。**R01/R02 按矩阵 fixture/≤0.025 页高容差口径自动验收完成**，状态 **28/6/1**。（会话 05:16 左右被运行时重启中断，audit-reader 在第 13:21 后从现有工作树续完并验证；无丢改动。）

### 26.1 R01/R02 落盘

- `index.tsx` +13/−1（8617→8702）：zoom layout effect 恢复 scroll 后 `captureReadingAnchor()` 更新 readingAnchorRef；阅读态 page root paddingBottom max(64px,100vh)、focus root opened?max(0px,100vh):0；修复末页开对照 clamp .3248→.0410（修后 .3244 scrollTop6531）；zoom 仍独立指针事务、旧35% fallback 初次 resume 仍需保留。
- `mini-pdf.mjs` buildMiniPdf(pageCount=2) 默认2页4730B SHA不变，可3..32页；`entry-workbench ?pages=N&lastPage=8` 真实多页；run 新4 browser（+2 unit reader-anchor-scroll）：8页 page5 缩放 in/out/back/75%及 resize interleave（2.1%页高漂移）、8页首/中/末矩阵 offset变化≤0.025、末页直开 offset0、R02 菜单 Arrow/Home/End/Enter/模态 trap/Esc 焦点回 trigger；作者全量后 browser 119，主代理合 library R12 1条→120。
- 复核 [review-wave12-r01r02](2026-12-27-review-wave12-r01r02.md)：无 must-fix；独立70 unit、21+3 browser；R02 可自动验收完成、R01 fixture/容差口径可完成；残余如 §26.3。

### 26.2 E06 与 dispose

- `library/list-view.tsx` 470 行纯 props（ListHeader/ListEmpty/ListFooter/ListPane），main 实搬343 +薄转发35；主代理按复核删除10行死 imports（classifyListView/ListViewState/ORDER_LABELS/SORT_OPTIONS/formatMatchCount/libraryListEmptyCopy/planLibraryFooter/PaperRows/effectiveQuery/hasActiveCriteria）→ main 3687→3369（−318），本轮合计 +152；新单测7、library 16文件169、R12 filter-empty 回放合主树 1/1（总120）；复核 [review-wave12-listview](2026-12-27-review-wave12-listview.md) 无 must-fix。
- `workspace.ts` dispose：disposeWorkspaceSnapshot(root) cancel pending timer+清warm；createWorkspace.dispose() touchedRoots 全释放/清 maps/幂等同步/activeRoot 拒新调用/在途 batch 下一 setImmediate scope-changed 停止；`host/index.ts` gateway.dispose：abort chat/清 brief outcomes/summaryDrafts/importers/selection cache/workspace dispose；disposed 防护；ctx.effect cleanup 先注销 RPC 再 gateway.dispose；workspace-dispose.test 6、host-plugin 5、chat afterEach dispose；复核 [review-wave12-dispose](2026-12-27-review-wave12-dispose.md) 无 must-fix、91条/5轮6/6。

### 26.3 残余与状态

- **自动验收完成 28**：T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04/L01/**R01/R02**。
- **部分完成 6**：T05/E01/E02/A01/E04/E06；**未开始 1**：T10。
- **R01 残余边界**：zoom 独立事务未统一、zoom+resize 2.1% 页高非零漂移（2.5%容差内）、旧35% fallback 保留、锚点页框比例非正文段落、末页一屏空白尾滚极端 UX、多页×延迟译文/媒体增高组合未测、真实桌面/DPI/模型；测试名 `R01/R02 multi-page:` 需 special filter。
- **R02 残余**：搜索/抓手未折叠进菜单、reader menu roving Arrow 非 Tab trap、真实桌面/Obsidian/真实模型延迟。
- **E06**：main3369/index8702仍大；Import/Batches/Properties/DetailBody 未拆；本轮总 +152；R12 只 filter-empty browser，其余既有回归。
- **dispose**：同 root 多实例模块级 warm/pending 共享；未取消已开始异步动作/UploadStore/已授权 translate/context/模型可能 post-dispose 写派生缓存；同步 throw 直接调用者需注意；cleanup 异常/重复引用可 try/finally；无 ctx.effect 宿主手动 dispose；reader 15s geometry timer 留内存；无首项已写后 partial-prefix 断言/在途 native import。
- **E01/E02/E04/T05/A01/T10** 残余沿用并暂停真实桌面/模型；E04 真实并发/模型、T05 样本缺、A01/T10 授权。

## 27. 第十二批最终自动验证（代码/测试 `c1587cc`）

- `npm run -w @local/research-desk check`：**exit 0**；Vitest **132 测试文件通过 / 3 skipped（135）**，**1298 条通过 / 10 skipped（1308）**；TypeScript 通过；Biome **263 files，0 error、189 warnings、128 infos**（`.tmp/audit/b12-check-final.log`）。
- `npm run -w @local/research-desk test:browser`：**120/120 通过**（reader 119；主代理合 R12 filter-empty 1 条 `.tmp/audit/b12-browser-library.log`；clean verify 复跑120/120）。
- `npm run -w @local/research-desk build`：通过；`lib/index.js` **505.9 KB**、`lib/client.js` **1160.7 KB**、`lib/client.pdf.js` **2762.0 KB**。
- `npm run verify:clean`：在 `c1587cc` 干净克隆中 **exit 0**（`.tmp/audit/b12-clean-verify-2.log`）：克隆 **398 个文件**、0 PDF、0 CRLF；`npm ci`、`check`、`build`、`test:browser`（120/120）全部成功并清理临时检出。
- **首次 clean 失败与修正（`c1587cc`）**：首次在 `2bba7ef` 上 verify:clean 时 check/build 通过但 browser 119/120，唯一失败是 `L01: delayed PDF module prewarm...` 断言 `paper.page===0` 得到 1。根因是测试竞态非产品重复请求：`openPaper` 首屏从 `pageDataRefs` 命中不发 page1 RPC；`updateVisiblePages` 在 `RENDER_IDLE_DELAY_MS=120ms` 后按设计后台预热相邻 page2（`paper.page {page:2}`），clean 冷缓存/较慢时序下 page2 请求先于测试采样完成。修复仅测试 `run.mjs`（`c1587cc`，121+/55−）：同一测试顺序覆盖 loaderDelay=120/450/900ms，等待 page1 painted 且 page2 邻页预热 finished/ok 后采样；断言 page1 的 `paper.page` 请求数=0、恰好一条 page2 请求且 ok/finished、paper.open/lastPage.get/pdfChunk/pdfModuleLoads 各1、无旧扫描/错误。定向压力 8 轮×3 时序=24/24 通过；作者全量 check exit0（132文件/1298条）与 browser 120/120；在 `c1587cc` 重跑 verify:clean 通过（120/120）。产品代码未改。
- **最终状态**：35 项 = **28 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01/D02/R03/R06/A03/R04/T09/L05/T07/L03/E03/T03/L04/L01/R01/R02）、6 项部分完成（T05/E01/E02/A01/E04/E06）、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收。
