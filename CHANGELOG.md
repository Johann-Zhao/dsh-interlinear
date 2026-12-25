# Changelog

## 2026-12-25 · 第三批：D01/D03 数据保护、T01/T05 双语与独立复核修复（自动验收 13/35）

- **D01 摘要写入意图与跨篇保护（`e4858d1`；部分完成 → 自动验收完成）**：`saveSummaryEdit` 与 `commitSummaryDraft` 所有路径强制要求完整 `writeIntent`（`vaultRoot + paperId + documentKey + sourceFingerprint + baseSignature`）；无/伪造/跨库/跨篇/旧基线一律拒绝，普通保存不再能绕过意图把 A 摘要写入 B；override 必须回传用户在冲突对话框看到的那一版基线，写入前重读当前 PDF 与摘要；确认后再次外部改写返回新 `conflict + baseSignature + writeIntent`，旧 token 不能覆盖；`summary.save`/`summary.generate` 旧 RPC 与 `note.meta.set`/`library.update` 全部返回 `ERR_LEGACY_RPC_DISABLED`，零写入。客户端确认循环、异步摘要/草稿/冲突回包绑定 `paperId + openEpoch + pinnedDocumentKey + vaultRoot`，A→B、A→B→A、迟到摘要/冲突不在 B 显示或应用；手动草稿恢复后若文档已换绑只在本地拒绝发送。残余：内部网关 helper `saveSummary`/`generateSummary` 保留旧签名（仅内部/单测，不可经 RPC 触达，仍受 D04 文档键校验）；PDF 与笔记是跨文件，最后校验到 rename 仍有极小窗口；原生确认框/真实 Obsidian 并发未验。
- **D03 状态/进度基线（`e4858d1`；部分完成 → 自动验收完成）**：`PropertyDelta set-status` 必须显式带 `expectedStatus/expectedLastPage`，workspace 删除共享 `observedState` 兜底；每次尝试重读最新磁盘，状态冲突返回 `conflict(reason:'baseline-mismatch', currentLastPage, draftLastPage)` 不写入，仅标签 delta 仍合并并保留外部标签/状态/页码；`recordReadingPosition`/`paper.lastPage.set` 缺基线返回 `ERR_WRITE_CONFLICT`。库快捷状态、待读重置、多选批量、属性表单全部按每条论文自己的 `baseline:{status,lastPage}` 发送。600ms 进度保存改为单飞：timer 到期才取当前页与最新基线；在途期间的滚动只记 pending，前一个返回 `{status,page,detail}` 后刷新 refs 再发最新页；冲突停止自动重试并重读 meta/进度刷新 refs；状态/标签保存成功取消并重排 pending 进度。新增 3 条浏览器回放（单飞 page3、冲突刷新后下一次显式页用外部基线、LibraryWorkspace 逐项基线）及真实临时 vault 并发测试（A 观察在读/2→外部改已读→B fresh query→A 旧快捷/重置/批量全部冲突不覆盖）。残余：冲突只拒绝提示、无自动合并/一键按新基线覆盖；返回库按钮仍走独立进度 RPC 不经过单飞队列；库冲突不自动重载其他行；真实 Obsidian 并发未验。
- **T01 媒体未就绪安全降级与会话源文守卫（`e4858d1`；部分完成 → 自动验收完成（合成证据））**：`planBilingualMedia`/`BilingualMediaMode`（800ms 宽限）与 `MirrorPage` timer 清理；`graphics/sourceCanvas` 未齐超时后 `fallback`，按可确定文本送译并上报 `mediaFallback`，工具条显示“图像未就绪，先译正文”，不冒充正常可读版式；晚到图形调用 `setUnits` 只保留最终可见块，已覆盖块不再请求/不留在 failed，未覆盖同 id 同文译文保留，不整页 refresh；正常媒体就绪仍只发最终可见块，不因 fallback 多翻数字。会话层修复（独立复核 M4/M5）：repair 开始前/回包后/catch 后按当前 units + 同 id 同 text 重算 missing/rejected；被移除或改文块不再留下假错误/halt；attempt/repair/cached/partial 回包只接受当前同文译文，旧源文回包不会变成新文本译文；`pendingRepair` 存 id→text，改文后旧 token 不复用。新增 11 条 media fallback + 12 条 source guard + 4 条真实 MirrorPage 浏览器回放（两表 11 块/4 批不含数字；fallback 晚到覆盖；失活/卸载无请求；T05 两页续表）。真实 Fast-RUA/K1 样本与真实模型未验，仍是合成夹具边界。
- **T05 跨页续表（`e4858d1`；仍部分完成）**：用 `memoCache` 对象身份作会话级 WeakMap 作用域、按 `(paperId, bytes)` 缓存已挂载页面基础模型；当前页与上页后到均自动重算 `applyTableContinuationLinks`，`ArtBlock` 对 `continued` 表显示“续表”徽标并带 `data-rd-table-*`，首表只得到 outgoing link、不改写 caption/kind/rect；不同文档/缓存/无关 Table 1 不串篇。新增 3 条单测 + 1 条真实 MirrorPage 两页回放。残余：仅能关联当前会话已挂载并缓存的上页模型，直接跳到第 9 页而第 8 页未挂载时无法仅靠组件内信息关联，需父级 `index.tsx` 提供前页模型/图形缓存；真实 K1 p8/p27、Fast-RUA p5/p8 逐行验收未做。
- **独立复核与修正**：第三批提交前由独立代理复核对未提交 diff，报告 [review-wave3](docs/verification/2026-12-25-review-wave3.md)；发现 6 个 must-fix：D01 普通 `saveSummaryEdit` 无 intent 可跨篇写入；D03 库快捷/批量缺显式基线且共享 remembered 可被另一客户端洗新；D03 600ms 进度写可重叠丢最新页/旧 refs；T01 repair 移除块留假失败；T01 同 id 改文旧回包污染；D01 rebind 浏览器回放因点击同步卸载 flake。全部修复后复审 [review-wave3-recheck](docs/verification/2026-12-25-review-wave3-recheck.md) 判 M1–M6 resolved（D01/D03/T01 可按自动验收完成计，T05 仍部分），无阻塞新回归。非阻塞残余：普通保存缺 intent 文案已改通用；返回库进度 RPC 未纳入单飞；库冲突不刷新其他行。
- **E04 补真实浏览器旧败新成**：`43d39bd` + 文档更新新增 `docs/verification/2026-12-25-oldfail-newpass-browser.md`：A04 5/5（旧 `4a8619e^`→新 `4a8619e`）、R01 4/5（第 5 条两版均过，不计旧败；旧 `5b50678^`→新 `5b50678`）、D04 4/4（旧 `aee2e3b^`→新 `aee2e3b`），并附旧版诊断快照排除 harness 缺字段。E04 仍部分完成：P0 仍缺 T01、D01、D02、D03、E01 的旧败新成；仅浏览器 mock RPC/合成 fixture，不是真实桌面/模型。
- **只读设计/测量资产**：R03/R04/R06 真实无头测量与实施设计归档为 [reader-measurements](docs/verification/2026-12-25-reader-measurements.md)（布局覆盖、滚动/输入性能读数、焦点/中文高亮失配、改动点与验收矩阵）；D02 服务端选择集/作用域与 L05b 全局页头设计归档为 [d02-l05b-design](docs/verification/2026-12-25-d02-l05b-design.md)。均未改产品，供下一波实施。
- **验证（代码/测试 `e4858d1`）**：`npm run check` 通过（107 测试文件通过 / 3 skipped、1074 条通过 / 10 skipped；Biome 219 files 0 error / 136 warnings / 137 infos）；`npm run test:browser` **46/46**（rebind 修复后连续 8/8 次单跑）；`npm run build` Host 455.9 KB / Client 1063.5 KB / PDF chunk 2762.0 KB；`npm run verify:clean` 在 `e4858d1` 干净克隆复验（详见实施记录 §9）。`npm run check` 的警告较第二批增加 36 条（旧代码既有 hook/non-null 等 warning），0 error。
- **最终状态**：35 项 = **13 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04/D01/D03/T01）、21 项部分完成、1 项未开始（T10）**。真实 DSH 桌面/Obsidian 并发及 Research Desk 桌面真实模型质量/费用仍未验收；`docs/30` 只读原件保持未修改、未提交。

## 2026-12-25 · 第二批续作 + 模型统一 deepseek-flash / 官方 API（自动验收 10/35）

- **用户补充要求（模型路由）**：`13f0576` 将 `DEFAULT_TRANSLATION_MODEL`/`CRITIQUE_MODEL` 改为 `deepseek-flash`（`DEFAULT_MODEL` 原已相同），更新单测；`aee2e3b` 将 Gateway provider 从 `deepseek-account` 改为 **`deepseek-official`**（DSH 官方 API-key provider，`@deepseek-ai/dsh-llm-deepseek-api-key`），所有整页/划词翻译、简报、聊天、摘要、术语兜底默认统一 `deepseek-flash`；`ed1153b` 同步 README 与使用手册。`model`/`translationModel` 仍可显式覆盖，当前 desktop profile 无覆盖。官方 API 已用 DSH headless `deepseek-official`/`deepseek-flash` 实际 smoke 返回「可用」（usage 9,571 input / 2 output tokens，日志 `.tmp/audit/official-api-smoke2.ndjson`）；headless preset 禁用了 credentials 插件，因此将凭据库已有 `DEEPSEEK_API_KEY` 仅注入该验证子进程的环境；未在 Research Desk 桌面 UI/真实 vault 调用真实模型。
- **D04 文档身份全链路（`aee2e3b`；部分完成 → 自动验收完成）**：客户端 `openPaper` 校验 `document.paperId/contentKey/contentSha256` 后固定 `pinnedDocumentRef`；分块、页、搜索、`chat.start`、上下文准备、摘要生成/草稿提交/手动保存、AI 摘录保存、高亮读取/增删、阅读进度保存都带 `expectedDocumentKey`；Host 新 `ERR_DOCUMENT_CHANGED` 按真实内容/文档身份校验，`commitSummaryDraft` 同时校验草稿自身 `documentKey/sourceFingerprint`，搜索逐条核对 `documentKey`；客户端遇变化递增打开代次、清空缓存/翻转/聊天/摘要并回论文库提示重新打开，不自动重试。新增 `d04-document-chain.test.ts` 4 条真实临时 vault 测试与 4 条 Workbench 浏览器回放（分块换文、页面伪造文档键、搜索旧键、chat 旧键），RPC 参数非法/旧请求兼容并有单测。残余：空闲期变更不主动推送；非 PDF 派生接口（`summary.get`/`paper.lastPage.get`/`note.meta.*`/标签/翻译等）仍未加 expected；旧客户端不带键、非文件系统原子 CAS、浏览器未逐项回放所有写入入口。
- **T09b（`2cc71ad`；仍部分完成）**：`attempt/repair/refresh` 的 `error.code` 与错误字符串同源贯穿 `PageTranslationSnapshot` → `BilingualPageStatus` → `inlineToolbarModel`；`ERR_MODEL_UNAVAILABLE` 与鉴权/配置模式码分类为不可重试，`canRetry/canRedo=false` 且固定安全提示，不泄漏模型原文；超时/格式非法/内部/未知码保持可重试，取消态优先且不粘滞 code；新增/扩充 error-code、toolbar、page-session 测试（定向 90 条通过）。残余：`preparePaperBrief` 未接父取消 signal（需 host/index 调用处传连接信号）；Host 尚未从 provider 产出专门鉴权/配置码（多数失败映射为超时/不可用），分类目前只覆盖未来/测试码。
- **L05a（`e72cf9e`；未开始 → 部分完成）**：新增 `client/library/layout.ts` 纯布局/计数/空态 helper；`library-workspace.ts` 用根容器 `ResizeObserver` 与 `useLayoutEffect` 按实际宽度切三/两/单栏与紧凑态（不再读 `window.innerWidth`），去掉库内重复面包屑/标题/侧栏汇总数，列表头只报「匹配 N 篇」，页脚仅在确有下一页时显示「已加载 X / 共 Y 篇」，空库/无匹配/空详情压缩为单行下一步；新增 8 条单测并更新 4 处浏览器旧页脚断言。残余：全局外层页头/副标题仍在 `client/index.tsx` 重复；尚无容器宽度变化/外层侧栏开合/840/1024/1366/1600/125% 的真实浏览器验收；760–999 为中宽两栏且工作清单在抽屉；旧 `library-view.ts` 仅单测使用未清理。
- **E04 对照证据（`7c055fc`；仍部分完成）**：新增 [旧版失败/新版通过对照证据](docs/verification/2026-12-25-oldfail-newpass.md)，以旧归档 `34747a4`/新归档 `482b43d` 实际运行同一类探针：A02 静默 EOF/截断（旧 2/2 失败、新 2/2 通过）、E03 外部改写固化（旧失败、新通过）、T07 部分命中（旧超时、新约 8ms 返回缓存）、R05 100 页焦点 80（旧 800 批不收敛、新 25 批终止）、T03 子缺陷（旧误报 0/N、新准备态）。P0 仍缺 T01、D01–D03、R01、E01 的旧败新成对照；R05 旧版为按旧循环语义的调度模拟；均为确定性探针，不是浏览器/真实桌面证据。
- **最终验证（代码/测试 `499e7d3`）**：`npm run check` 通过（Vitest 103 文件通过 / 3 skipped、1041 条通过 / 10 skipped；TypeScript 通过；Biome 215 files 0 error / 100 warnings / 137 infos）；`npm run test:browser` **33/33**；`npm run build` Host 442.3 KB / Client 1031.5 KB / PDF chunk 2762.0 KB；`npm run verify:clean` 在 `499e7d3` 的干净克隆复验 **通过**（结果详见 [整改实施记录](docs/verification/2026-12-25-implementation.md) §7）；新构建已通过 `plugin_manager` 重载 `include:research-desk`。
- **最终状态**：35 项 = **10 项自动验收完成（T02/T04/T06/T08/A02/A04/R05/L02/E05/D04）、24 项部分完成、1 项未开始（T10）**。真实 DSH 桌面、真实 Obsidian 并发写入及 Research Desk 桌面真实模型质量/延迟/费用仍未验收；`docs/30` 只读原件保持未修改、未提交。

## 2026-12-25 · 第一批审计后整改实施（当时自动验收 9/35；已被上节更新）

- **关键正确性（先失败/探针，再修复并补回归）**：`2240fbd` E03 禁止“旧快照内容 + 新全盘指纹”固化外部修改；`4a8619e` A04 统一打开代次、切篇前原子清理、全部异步绑定 `(paperId, epoch)`、离开/卸载取消 Host chat（5 条真实 Workbench 回放）；`f671071` + `5e3b903` A02 只有唯一 `finish:stop` 且非空才可完成/保存，AI 摘录绑定任务实际引用页码/引文/问题，拒绝静默 EOF、截断与伪造引用。
- **翻译与诊断**：`a174b36` + `926fc18` T07 部分命中先展示已缓存块再只补缺失（`pendingIds`），并由新版客户端显式 `acceptDeferredPartial` opt-in，旧客户端保持旧式完整返回；`8f3dc2d` T03 `idle/empty+total>0` 不再误显“已译 0/N”，部分失败显示真实安全原因；`a51af04` T09 每次 run 真 `AbortController`、取消/刷新/重试串行等旧 runner settle、停止后立即补译不并发、被动离页不自动返修、返页续 `pendingRepair`、划词 60s/lookup 30s 超时与重试浮层；`ab8b6d5` E02 默认关闭的 `text-read`/`context-prepare` 计时埋点（首次解析/热命中/上下文构建）。
- **阅读器与论文库**：`70fff41` + `db42d7c` R05 有界单飞 `ThumbnailScheduler`（>24 页不再死循环，100 页第 80 页 25 批停止、关闭/切篇代次取消、失败局部重试）；`db42d7c` L03 返回校验覆盖全部已加载行并为新快照取新 cursor，保存属性/状态/课题/批量后保留行数与草稿；`5b50678` R01/R02 统一锚点事务（改宽、Esc、右页异步增高、用户接管），专注对照状态行移入吸顶顶栏、工具条/状态槽固定高度不挤正文、笔记/高亮改为锚定顶栏浮层；`d977d96` + `31885ae` + `273997c` L04 失败上传自动 abort、Host `import.uploadAbort` 与分块/完成失败清理、24h 陈旧上传清扫；`273997c` L02 非 PDF 计 `notProcessed`、计数与 total 守恒、只重试失败 File 并合并计数、刷新失败独立“重新刷新”不重传。
- **发布卫生**：`59e05dd` 新增可重复 `npm run verify:clean`（干净克隆 → `npm ci/check/build/test:browser`）；`f0361f7` 删除旧 `sample-pdf.d.ts` 与浏览器空 stub，同步 29 项浏览器清单。
- **验证（代码提交 `f0361f7`）**：`npm run check` 通过（100 测试文件通过 / 3 skipped，1011 条通过 / 10 skipped；Biome 211 files 0 error / 95 warnings / 137 infos）；`npm run test:browser` **29/29**；`npm run build` Host 435.1 KB / Client 1014.5 KB / PDF chunk 2762.0 KB；`npm run verify:clean` 在最终 HEAD 复验通过（详见 [整改实施记录](docs/verification/2026-12-25-implementation.md)）。
- **状态更新**：35 项由审计基线 4/29/2 更新为 **9 项自动验收完成**（新增 A02、A04、R05、L02、E05）、**24 项部分完成**、**2 项未开始**（T10、L05）。独立复核确认 A04/A02 修复成立；其发现的 T07 旧客户端兼容与 A02 引用伪造已分别由 `926fc18`、`5e3b903` 收口（复核报告 `.tmp/audit/review-wave1.md`）。**真实 DSH 桌面、真实模型质量/延迟/费用与真实 Obsidian 并发写入仍未验收**；D04/D01/D02/D03/A03/E04/R03/R04/R06/L05/T10/E06 等仍待续作，见实施记录第 5 节。

## 2026-12-25 · 只读审计后的口径纠偏（仅文档，未改产品代码）

- **审计结论**：对 `docs/30` 35 项按 HEAD `34747a4` 逐项复核：**4 项明确完成（T02/T04/T06/T08）、29 项部分完成、2 项未开始/未实现（T10/L05）**。完整逐项实现/证据/缺口/批次见 [35 项闭环状态矩阵](docs/verification/2026-12-25-closure-matrix.md)。`docs/30` 未跟踪且保持只读原件；真实 DSH 桌面与真实模型验收仍未进行。
- **已复现的关键缺陷（尚未修复，不能算通过）**：
  - **E03（P1）**：外部修改 B 后内部保存 A，旧快照其它笔记沿用旧内容却按当前磁盘重算指纹，外部修改被永久固化，`fresh` 与冷恢复仍返回旧 B。探针见 `.tmp/audit/e03-external-overlap.probe.test.ts`/`e03-probe.log`。
  - **A02（高优）**：Host `startChat` 对静默 EOF 与 `finish.kind='length'` 仍把半截回答标为完成，`saveAiExcerpt` 接受并写入笔记。探针见 `.tmp/audit/safety-a02.probe.test.ts`。
  - **A04（高优）**：切篇后 B 的 PDF/高亮加载完前仍显示 A 的问答/引用；`openPaper` 无打开代次，慢 A 可覆盖快 B；旧摘要/预读/高亮等迟到结果只有 paperId 或无校验，离开论文不取消 Host 任务。
  - **R05（高优）**：`thumbsLoadedRef` 每批被重置为“保留集”，总页数 >24 时淘汰页重新视为未加载，`while(true)` 无限重渲染（模拟 100 页 500 批仍不终止）；同时缺 chunk 就绪依赖、无真正取消/失败重试。
  - 另有 **T07** 部分命中被简报/缺失块整体阻塞、**T09** 停止不真正取消在途模型请求且离页仍自动返修、**T03** `state:'empty'+total>0` 显示“已译 0/N 可读中文版式”且错误文案合并、**T01/T05** 图形晚到先发缺失/续表关联未接线、**T08** 已完成仅缺错误摘要、**E01/E02** 口径与首次阅读时长未做、**D01–D04/A01/A03/A04/E04** 测试与实现缺口、**R01/R02/R03/R04/R06** 与 **L01–L04** 多项缺口；详见矩阵逐项行。
- **HEAD 自动基线（2026-12-25 实跑）**：`npm run check` 通过：Vitest **97 测试文件通过 / 3 skipped（100 文件）**、**908 条通过 / 10 skipped（918 条）**；typecheck 通过、Biome 207 files **0 error / 95 warnings / 137 infos**；`npm run test:browser` **10/10**；`npm run build`：Host **416.6 KB** / Client **961.1 KB** / PDF chunk **2762.0 KB**。全新 HEAD 导出（无本机 PDF、无 `node_modules`）中 `npm ci`、`check`、`build`、`test:browser` 全部 exit 0；干净导出 307 个跟踪文件齐全、287 个文本文件 0 CRLF、fixtures 仅 README、lib 与主工作区哈希一致。
- **E05 / E06 更正**：E05 核心测试去本机样本、构建与发布包实测通过（`npm pack --dry-run` 9 文件无测试/样本，bundled lib 无样本标记），但旧验证记录已过时、无可复用自动化干净导出脚本、主工作区仍有被忽略的旧 `src/client/generated/sample-pdf.js`（含本地 Keshav Base64）及旧跟踪 `sample-pdf.d.ts`/browser stub，Fast-RUA 人工样本缺失 4 条跳过，故按**部分完成**；E06 仅三笔纯抽离（`be450c9`/`15f4b96`/`49e1295`）行为等价且 Biome 95w/137i 未增，整项文档/结构验收不通过，**撤回前一版本段“验收收口”结论**，仍按部分完成。
- **文档纠偏**：README 顶部改以 2026-12-25 审计口径为准，交互/缓存/模型/停止/当前局限更新为 `paper-quality-v1`（v3）、`translationModel=deepseek-v4-pro`、当前单吸顶栏与页级停止/补译/重译、聊天停止，历史后台预热标注已移除，历史 66/682、92/868 等仅保留为当时基线；`docs/07` 现行与废弃章节分开并指向正确验收；`docs/verification/2026-12-24-experience-hardening.md` 改标题并就地加更正；`tests/browser/README.md` 更新为三入口/10 用例；新增 35 项矩阵。本段只记审计与文档事实，不预写任何后续修复。

## 2026-12-24 夜 · 阅读器窄窗对照与单条吸顶工具条（R03/R02；历史记录，含 2026-12-25 更正）

> **更正（2026-12-25）**：以下验证数字为当时提交基线（92 文件通过 / 868 条通过 / 9 项浏览器），**已被 2026-12-25 HEAD 基线（97 文件通过 / 908 条通过 / 10 项浏览器 / Host 416.6 KB / Client 961.1 KB）取代**；本段 E06 “验收收口”结论撤回，E06 仍为部分完成。后续次日的审计与纠偏见顶部“2026-12-25”段和 [状态矩阵](docs/verification/2026-12-25-closure-matrix.md)。

- **R03 窄窗对照单页切换**：根据实测阅读宽度决定对照形态；低于 960px 时只显示一张满宽页面，普通阅读在吸顶栏、专注阅读在粘性对照栏提供「原文 / 中文」快速切换，用户选择跨宽窄变化保留；窗口恢复宽度后自动回到并排双栏，不再持续缩小文字硬塞两栏。
- **R02 单条吸顶工具条**：返回论文库、页码/缩略图、缩放与适配、滑块、专注阅读、中英对照、窄窗切换、问 AI、笔记与摘要，以及对照模式下的翻译状态、停止/补译/重译都进入同一条吸顶栏；搜索、抓手留在次要工具行。修复了滚动后两条 sticky 相互覆盖导致的入口滚出问题，进度更新不挤压正文。
- **附带修复 R01 锚点回算**：`restoreReadingAnchor` 对页内偏移的符号错误导致开合对照/布局切换后滚动被重置；改为可单测的 `restoreAnchorScrollTop`，并补充浏览器断言验证滚动中切换对照仍停在同一段落。
- **E05 干净检出**：新增 `.gitattributes` 固定文本文件为 LF（PDF/图片等二进制例外）；在没有 `node_modules`、没有未跟踪本地样本的 `git archive` 干净导出中执行 `npm ci && npm run check && npm run build` 全通过，结果与主工作区一致（92 文件 / 868 条通过，浏览器 9/9 在主工作区运行）。
- **E01 全链路分段计时**：默认关闭的 Host 诊断扩展为跨端随机 `requestId` 关联：页面会话与划词生成 ID，Host/客户端记录 request、brief(ready/missing/failed)、cache(hit/partial/miss/forced)、queue、first-delta、model-complete、check、repair、first-paint、page-end 等阶段与毫秒耗时；启用经 ping 发现，关闭时零额外 RPC/payload 字段。字段白名单与 UUID/枚举校验、单批 32 与总 5000 条/约 1 MB 限额；新增诊断/客户端/管线单测与真实 React 页浏览器回放。
- **E06 工具栏抽离（结构拆分第一步）**：将 Workbench 内的页码/缩放/适配/滑块控件与窄窗「原文 / 中文」切换抽到独立 `reader-toolbar-controls.ts`，调用方显式传入当前状态与回调；DOM、文本、`data-rd-*`、aria 与样式保持不变，新增 7 条控件单测。Workbench/论文库大文件仍有其他职责待拆。
- **E06 对照状态栏抽离**：将翻译状态、停止、参考文献开关、补译/重译与专注切换抽到 `inline-status-bar.ts`，显式传入状态模型、页面/参考文献值与回调；节点顺序、文案、data/aria/样式和处理器行为不变（额外 1344 组差分比对与 7 条单测），`index.tsx` 再净减约 120 行。
- **E06 论文库剪贴板抽离**：`library-workspace.ts` 的 `copyTextToClipboard` 原样移到 `library/clipboard.ts`，新增 9 条单测（Clipboard API 优先、降级 textarea 顺序与固定错误）；行为/DOM 不变、无新增 Biome 诊断、4 个调用点与公共导出面不变。~~至此 E06 的验收（逐次行为等价提取、警告不新增、文档与当前基线一致）达成~~ **更正（2026-12-25）：撤回“验收收口”；三笔纯抽离行为等价且警告不增成立，但整项文档与结构验收未通过，E06 仍为部分完成（前五个模块来自功能/修复提交，不是纯行为等价提取）。** 大文件的更多职责仍可按同一方式渐进拆分。
- **验证（2026-12-24 当时基线，已被 HEAD 取代）**：`npm run check` 通过（**92 测试文件通过 / 3 skipped，868 条通过 / 10 skipped**，typecheck 通过、Biome 0 error）；`npm run test:browser` **9/9 通过**（新增 R03 窄↔宽与 R02 长文滚动吸顶回放）；`npm run build` 通过（Host 393.9 KB / Client 947.7 KB / PDF chunk 2762.0 KB）。当前 HEAD 数字见顶部 2026-12-25 段与矩阵。

## 2026-12-24 晚 · 体验审查整改续作（T07/L03/E03/T03/L04）

> **更正（2026-12-25）**：以下条目记录的是当时提交内容/定向测试通过；“部分命中先返回可用块”“外部修改检出”“停止取消”“批次复用”等表述并未达到各自验收：探针显示 T07 部分命中被简报/缺失块阻塞、E03 保存会固化外部修改、T09 停止不真正取消 Host 在途生成且离页仍返修、L04 每文件仍 `scanWorkspace` 且上传失败无 abort 清理。它们均按**部分完成**计，详见 [35 项状态矩阵](docs/verification/2026-12-25-closure-matrix.md)。

- **T07 热缓存先返回**：新增只读 `loadCachedPaperBrief`（不触发生成也不预热失败冷却）；热页/划词先以匹配的本地简报查译文，完整命中和部分命中都先返回可用块，无简报版本按显式 `briefStatus` 标注；模型、内容身份、标题或来源变化时失效，准备失败冷却在重读全文前短路。工具栏只在降级（无简报/准备失败）时显示小字状态，不增加常驻横幅。
- **L03 返回论文库不丢现场**：连接会话保存属性草稿与首屏快照；从阅读器返回时先恢复已加载多页、滚动位置、选中与未保存输入，再后台校验首屏与详情。未变化不改列表；有变化时只补发到已加载范围，外部修改不会覆盖当前草稿；新增真实 React 浏览器回放（100 篇分页、属性草稿、返回与外部更新）与 13 条纯逻辑测试。
- **E03 保存进度不再全库重扫**：进度、属性、高亮、AI 摘录写入后只重读受影响笔记并重写快照/持久索引与 stat 指纹；项目、成员或异常情况回退全量扫描；新增 4 条测试，覆盖 500 篇库、连续保存、索引冷恢复与外部修改检测。
- **T03 翻译工具栏如实反映阶段**：新增纯 `inlineToolbarModel`（准备翻译/翻译/核对/停止/等待重试/重译失败保留旧稿/完成），在途与核对段数取自真实快照；工具条新增停止按钮（`cancelToken`）与 `inFlight`，停止后保留已接受段落并可补译缺失，重译失败不再谎称初次失败有旧稿；新增模型单测、取消会话测试与真实 Workbench 浏览器回放。
- **L04 导入批次复用内容指纹**：按知识库根复用原生导入器，SHA-256 结果绑定 PDF stat 身份缓存，外部替换即重算，同 DOI 不同字节仍拒绝、同名不同内容仍生成独立论文；500 篇库 10 文件批次只读取并哈希 500 个既有 PDF（修复前约 5000 次），新增单批测试。
- **验证**：`npm run check` 通过（91 测试文件通过 / 3 skipped；863 条通过 / 10 skipped；typecheck 通过、Biome 0 error）；`npm run test:browser` 7/7 通过；`npm run build` 通过（Host 393.9 KB / Client 944.1 KB / PDF chunk 2762.0 KB）。仍未做真实模型质量/费用抽检或真实 DSH 桌面验收，详见[阶段记录](docs/verification/2026-12-24-experience-hardening.md)。

## 2026-12-24 · 体验审查整改批次（历史快照：当时进行中，状态以 2026-12-25 段为准）

- **写入与归属**：库多选随筛选作用域清理、摘要草稿按论文绑定、标签改字段增量、问答按打开代次隔离并可停止、AI 摘录只允许保存已完成答案；搜索与引文临时高亮分离，可返回用户原搜索。
- **翻译**：新增 `translate.attempt/repair` 分阶段协议，先展示并持久化首轮通过块，再只返修失败项；页翻译移到长期会话，离页停批不丢在途结果、返回不重发；只送最终展示且未被媒体覆盖的块，首批优先当前可见正文；表题/表区多信号保守识别；简报缓存按模型隔离并在读取全文前检查失败冷却。
- **阅读与导入**：统一布局切换的阅读锚点并让用户输入接管；AI/缩略图按实测可用宽度决定固定或浮层，浮层按真实边界定位；缩略图从当前页附近按需加载并有界缓存；文件上传分片读、逐文件报告成功/重复/失败/未处理，IME 组合回车不提交。
- **测试与构建**：新增版本库内 Playwright 浏览器层与自有小 PDF；生产构建不再内嵌本机论文；新增 E02 文本快照、T08 分阶段、T05 表区、D02 选择、D04 身份等单测与回归。真实模型质量、完整 DSH 桌面验收和剩余条目仍在进行，见[阶段记录](docs/verification/2026-12-24-experience-hardening.md)。

## 2026-12-24 · 专业论文翻译：领域简报、术语账本与质量门禁

- **翻译独立使用质量优先模型**：新增 `translationModel` 配置，解析配置默认 `deepseek-v4-pro`，不再跟着通用/聊天默认走 `deepseek-flash`；未走统一配置的测试构造仍可显式传模型。真实模型可用性/费用/质量抽检因本机无头配置未登录、桌面授权超时未完成，详见验收记录，不能把假模型测试当作译文质量证明。
- **每篇论文一次领域简报与术语账本**：从已解析 PDF 的题目、开头、各页节选和末尾生成并缓存 `Research/.research-desk/translations/paper-quality-v1/briefs/`；术语分 `keep`（原样保留）、`strict`（本语境固定译法）、`preferred`（只提示不强制）。候选必须逐字可在原文匹配，低质/编造/无中文目标被丢弃；同文同模型复用，换模型/原文失效，失败有 5 分钟负缓存避免每批重复打模型，仍可无简报降级翻译。
- **整页和划词统一专业规则与有限语境**：`paper-quality-v1`/`selection-quality-v1` 去掉“歧义按字面直译”和向无关论文强灌 PHM 词表；规则强调命题、否定/因果/程度、术语、数字与专名，按标题/正文/图注/参考文献区分。整页仍按小块渐进发送，并附论文简报、本批实际命中的术语、所属章节和前后正文邻居；相邻文字只作理解、不可输出。划词可带当前论文 ID 取同一账本，页面 RPC 仅接收有长度上限的文本，不接收几何。
- **确定性检查与最多一次定点返修**：逐块检查空/照抄/无中文、可可靠识别的数值与百分比、数字引用方括号、保留专名和严格术语；软性 `preferred`、异常长度仅提示。失败只回传失败块、具体缺失项，再做一次最小修正；成功块立即保留，持续不合格不写通过缓存。这些检查不宣称能抓出所有语义反转/漏译；该局限、补丁边界和人工抽检规则写入 [ADR-0012](docs/adr/0012-translation-quality-brief-ledger-and-checks.md)。
- **新缓存隔离旧译文**：缓存版本 v3，键含原文哈希、模型、规则版本、简报领域/语境和仅与该块相关的术语依赖；换模型/相关规则只重译受影响块。旧 `paper-layout-v1` 等目录不删除不重写，也不把旧稿当作新稿；首次打开由新路径重译，旧版整块译文不会自动迁移。列表/划词内存缓存也纳入模型、简报与规则版本。
- **验证**：`npm run check` 通过，69 个测试文件通过 / 2 manual 跳过，713 条通过 / 3 跳过（新增 3 个质量测试文件与上下文/配置/RPC 断言）；构建 Host 335.4 KB / Client 853.4 KB / PDF chunk 2821.2 KB。真实模型译文质量、费用和延迟未评测；真实桌面点击与视觉回归未由本轮执行。详见 [验收记录](docs/verification/2026-12-24-translation-quality.md)。

## 2026-12-24 · 修复原页缩放预览时选中文字、高亮与浮条错位

- **恢复整块对齐**：原版 PDF 的画布、PDF.js 文字层、高亮和链接现在共用同一个已生成 face。Ctrl+滚轮/滑块缩放预览时，外层页面槽位立即使用目标尺寸，face 保持上次实际生成比例并整块 CSS 变换，因此原生蓝色选区、已保存高亮的矩形和链接命中区与字形一起缩放，不再只拉伸画布。
- **落定先占位再重建**：缩放防抖或停靠栏/焦点布局变化时，先清空旧文字层、链接和浮条，保留不可选择的拉伸位图占位并提升到目标比例，再重绘新文字层；新层不会落入旧的缩放容器，仍无白闪。高亮/搜索覆盖层先除以 face 缩放还原局部坐标，避免二次缩放；固定定位的选区浮条随当前 Range 重新锚定。
- **验证**：`npm run check` 通过，66 测试文件通过 / 2 manual 跳过，688 条通过 / 3 跳过（新增 6 条几何与局部坐标单测）；build 产出 Host 307.9 KB / Client 851.7 KB / PDF chunk 2821.2 KB。真实 Workbench + PDF.js + 无头 Chrome 实测 Fast-RUA p1 从 100% 缩到 91%：预览选区归一化坐标与缩放前一致，预览中新增高亮、1200 ms 重绘占位与落定后重新选择均对齐，consoleErrors=0；原工具条/问 AI/中文高亮回归通过。详见 [验收记录](docs/verification/2026-12-24-pdf-face-zoom-alignment.md)。

## 2026-12-23 · 公式原图保真、双语选区问 AI、中文字号与选区高亮

- **独立公式不再送译或重排成散字**：在段落成组前按字体/字号、数学符号、关系符、编号和垂直留白识别整组显示公式；分子/分母、上下标、编号及跨行 sin/cos 连同分离括号作为一个区域，从原页已渲染 canvas 裁出**一张**原图居中显示。公开 Attention 的原表仍优先覆盖表内公式样单元格，正文紧密包围的行内片段不误裁；移除了旧的纯文本公式回退。模型版本 `bilingual-page-v2`；正文行内公式仍按普通文字，未引入 OCR/LaTeX/AGPL 依赖。详见 [方案](docs/29-公式原图保真与双语划词改进方案.md)。
- **直接划词问 AI**：左页英文工具条由「高亮 / 翻译」扩为「高亮 / 翻译 / 问 AI」；右页中文为「高亮 / 问 AI」。点问 AI 打开原停靠栏，带所选文本与页码引用、自动聚焦输入框，可直接回车提问；英文发英文选区、中文发实际中文选区，不误用整块英文。聊天已打开时选英/中仍自动成为引用 chip。
- **字号下调**：740 px 页宽下正文 16→14 px、标题 25→23 px、节标题 20→18 px、图注约 14.4→13 px；宽度仍连续缩放、1.72 行高和标题/正文层级保留。
- **中文选区持久高亮**：保存 `zhQuote/zhBlockId/zhStart/zhEnd`（后两者用块内 UTF-16 偏移，旧条目无偏移仍可读、精确回退），右页用 CSS Custom Highlight API 绘制原生 Range，不改 React 文本节点；缩放/重绘/重译后恢复，同块不同中文句及子串可并存与幂等取消。后端 `highlight.add`/RPC、共享类型、Markdown `zh:` 注释和匹配逻辑同步支持；列表优先显示中文选区。
- **验证**：`npm run check` 通过，**66 文件通过 / 2 manual 跳过，682 通过 / 3 跳过**（较上轮 +17 条）；lint 0 error（57 历史 warnings / 136 infos）；build 产出 Host 307.9 KB / Client 849.4 KB / PDF chunk 2820.8 KB。真实 React 18 + 无头 Chrome + PDF.js 组件实测（Fast-RUA p5、公共 Attention p6、Fast-RUA p1）公式画布非空/不重叠、字号、中文选区与高亮恢复，consoleErrors=0；另挂载真实 Workbench + 隔离 mock RPC，验证三动作工具条、中/英 `chat.start.quoteText`、输入框焦点、中文高亮 add/取消并看到黄色高亮。**未做真实模型质量/费用评测，未在真实用户 DSH 桌面/笔记中执行测试高亮；完整桌面若仍缓存旧脚本需刷新/重载。** 读数、边界与本地证据见 [验收记录](docs/verification/2026-12-23-formula-selection-zh-highlights.md)。

## 2026-12-22 晚 · 近似保版可读中文页（取代原位叠字）

- 右页从“擦英文、原位塞小字”改为独立再排的近似保版中文页：新 `client/bilingual/model.ts` 先判单双栏，再逐栏合成语义块、标题/作者区、图注、公式与参考文献；去掉旧 2.8em 跨栏合行。新 `mirror-page.tsx` 输出标题、节标题、自然流正文和独立可读字号（正文≥16 px、约1.7行高，图注≥14.4 px），不再有旧白块重绘、约束性落版、回退小“译”和三万次高度回调路径。
- 原图/表从左侧已渲染 canvas 直接裁进右栏同一阅读顺序：表格按规则线聚类、排除英文图注；Fast-RUA 第 1/3 页单图与第 8 页左右两表实测有原像素、题注不互并。双栏足够宽时显式保留左右栏，窄页线性化；原表数据不再被当正文送译。
- Host 翻译协议升级到 `paper-layout-v1`，每论文每页独立缓存、互不排队；每批成功即合并显示，失败保留旧稿、超时停止后续批、只重试未完成块；`force` 是一次操作，缩放/重挂不再永久强制。客户端不再为右页重复光栅化整页 PDF。
- 缩放几何改为始终使用目标宽度，旧位图只按目标盒子拉伸，消除旧右页位置/总宽滞后导致的缩放重叠。模型缓存、渐进译文与源画布在 React 重挂期间保留；删除已替代的 `inline-view.tsx`、`bilingual-page.tsx`、`inline/model.ts`、`inline/layout.ts`、旧文字背景补丁导出及旧原位测试，净删约 1,700 行产品/测试代码。
- 新增 22 条新模型/翻译协议定向单测（22 通过），含真实 PDF 双栏/标题/参考文献回归、合成双表、分页并发/超时/部分返回/强制刷新；真实 React 18 + 无头 Chromium + 真实 PDF.js 组件实测通过，详见 [验收记录](docs/verification/2026-12-22-bilingual-readable-mirror.md)。**实测仅用确定性占位中文验证版式，未冒充真实模型质量或 DSH 桌面重载验收。**

## 2026-12-22 上午 · 左右中英对照与原位译页（历史实验，已被上方方案取代）

- 整页翻译收敛为唯一左右对照界面：左侧原始 PDF，右侧同页原位中文；删除图文阅读、连续中文、中文单页、原版对照、裁图、旁注与字号/版式切换。
- 客户端直接以 PDF.js 文字项建段并计算几何；Host 只接收纯文本并返回译文。新增无文字背景补丁、原栏排版、跨栏续段分列与局部「译」回退。
- 新增 `translate.inline` 与 `paper-inline-v1` 单页缓存；同论文读写串行合并，按源哈希复用，只请求当前阅读页。旧 v2/v3 文件保留只读。
- 删除 23 个旧模块/测试和现有多模式 UI，新增 6 项原位相关单测；真实 DSH 桌面 Fast-RUA 第 1 页验证左右并排与原位中文显示。
