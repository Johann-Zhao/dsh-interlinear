# 第 5 轮独立只读复核（wave5）

- 时间：2026-12-26 23:58 起（Asia/Shanghai）；约 10–12 分钟收敛。
- 基线：当前工作树，HEAD `cd36e77`（仅 docs 的 E04 证据）；产品代码提交基线仍 `f1e202e` + 第五批未提交工作树。
- 写域：仅本报告与 `.tmp/review-wave5/`。复本为 `.tmp/review-wave5/packages/research-desk`（复制当前工作树源码/测试/配置；`node_modules` 用 junction 指向现有依赖，未复制/修改产品、测试、已有 docs）。
- 未改主树源码/测试/docs，未提交；未改并行代理文件。所有复跑均在复本内。

## 0. 总结论

**在本次审查范围（R04/A03、T09、L04、E06、E04 文档）内未发现必须返工的 must-fix 产品缺陷。** 主代理给出的 `b5-check-3.log`（113 文件通过 / 3 skipped，1142 tests 通过 / 10 skipped，exit 0）与 `b5-browser-full-1.log`（68/68 通过）与我在复本独立跑出的子集一致。

建议将下列列为 **should-fix / 已知边界或测试补强**，不阻塞本批自动验收，但在对外宣称范围时必须如实限定：

1. **L04 并发外部新增窗口**：自有发布后无条件重写 `papersDirSignature`，若外部在“发布完成 → 读目录签名”的窗口内新增论文，缓存会把目录签名记成新值却没有该条目，之后可能一直漏掉外部新增论文的去重/DOI 检查，直到下一次目录变化（代码审查发现，窗口很窄，未在本次复现；见 §3）。
2. **T09 覆盖/消费者边界**：分类器是启发式且测试全部是合成 provider 错误；`ChatJobStatus.errorCode` 已在 Host/RPC 返回，但 Workbench chat 客户端不读取该字段，仅显示安全 `error` 文案。工作台聊天想按错误码区分重试/鉴权时尚未接线（见 §2）。
3. **R04/A03 交互回放覆盖**：新增浏览器用例高度集中于性能隔离与四类竞态；IME composition、Shift+Enter、关闭/重开非 pending 草稿、切论文清草稿、附加引文焦点等主要靠代码核对和旧 A04 用例；A03 的 clear/return while pending、高亮编辑触发重绘等未有专门新增回放（见 §1、§4）。
4. `tests/browser/run.mjs:9812-9814` 仍留有“未执行原因”注释，与已集成执行的 T09 两条测试矛盾，应清理（纯维护项）。

---

## 1. R04 / A03（audit-reader）

### 1.1 复核与结论

- **must-fix：无。**
- **R04：条件可自动验收**（已实现/测试目标为渲染隔离、长 Markdown/流式、草稿既有行为、摘录保存；不包含页面槽/滚动优化，主代理也已如实说明）。
- **A03：可自动验收**（搜索 × 引文代次/优先级及回放在复本通过）。
- should-fix：补关键交互/失效分支回放（见 §4）；测试/测量数字的表述应限定环境。

### 1.2 R04 代码核对

- `src/client/chat-composer.tsx`：
  - 草稿本地 state 从 `draftRef.current` 初始化；每次输入同步写 `draftRef.current`，提交用 `draftRef.current`，不在 `onSubmit` 闭包里捕获旧值。
  - 父层 `resetPaperSessionUi` 清 `chatDraftRef.current=''` 并递增 `chatDraftResetToken`，Composer 以该 token 作 `key` 强制重挂载清本地 state；关闭 AI dock 只是卸载 Composer，父 ref 保留未发送草稿，重开由 ref 初始化恢复。
  - 发送被父层接受后父层调用 `chatComposerRef.current?.clearDraft()` 并清 ref；父层拒绝空白/忙碌/陈旧请求时不会误清草稿。
  - IME：Composer 自己的 `composingRef` 经 `onCompositionStart/End` 维护，Enter 走既有 `shouldSubmitOnEnter`；Shift+Enter 不满足提交条件，浏览器默认换行并触发 `onChange` 更新草稿。卸载会清除 composition 状态，不把旧 composition 带入新挂载。
  - `pending` 保留 textarea placeholder “等待回答…” 与发送按钮 disabled/“…”；模式影响 placeholder，和旧 Composer 文案一致。
  - 父层引用 `inputRef` 仍指向 memo 子组件内 textarea；`quoteChip` 焦点 effect 仍通过同一 `chatInputRef` 聚焦/置光标；Composer 没有因 typing 而重建 textarea。
- `src/client/chat-messages.tsx` + `index.tsx`：
  - `REMARK_PLUGINS=[remarkGfm]` 分别稳定在 `chat-messages.tsx` 模块级和 `index.tsx` 模块级（主组件摘要 Markdown 仍用主层常量，不是废弃重复）；`colors` 是 `index.tsx:396` 模块级常量，父组件重渲染不会改变 memo 比较身份。
  - `ChatMessageItem` 只在消息对象引用变化时更新；`ChatMd` 仅在 `content` 变化时重解析；`ChatMessageList` 的 `onJumpCitation/onJumpPage/onSaveExcerpt` 由父层稳定 useCallback/ref 桥接，`activePaperId`、colors、emptyText 稳定。流式更新只替换目标 assistant 对象，不重渲染其它消息。
  - 保存摘录从 JSX 内联迁到 `saveAssistantExcerpt` + `saveAssistantExcerptRef` 稳定回调；对应问题由 `questionBefore`（同一列表过去的最近 user 消息）传入，和旧 `chatMessages.slice(0,index).reverse().find(user).content` 等价；paperId/activePaper/message.status/epoch/expectedDocumentKey 守卫、`created:false` 不重复追加、失败与 `ERR_DOCUMENT_CHANGED` 处理、`aiExcerpt.save` payload 与旧实现一致。
  - 旧 A04 用例（完整日志 68/68 中）覆盖延迟 A 答案、旧回包不覆盖 B/A2、关闭 dock 保留 pending、离开取消 Host job；我复本也独立跑了 `library:|workbench:`（其中 workbench 6 条）并通过。
- `src/client/chat-perf.ts`：`reportChatRender` 仅在 `globalThis.__RD_CHAT_RENDER_PROBE__` 已存在时 push 事件；生产未设置时为早返回 no-op（每次 render 一次全局属性读取），不写 DOM/网络/存储、不改状态。`?perf=1&perfStream=1&book=100` 分支仅位于 `tests/browser/entry-workbench.tsx`，产品 `index.tsx` 没有按 query 分支；探针由测试 `page.evaluate` 注入。判定：**测试专用、无生产功能副作用**。

### 1.3 R04 实测数字复跑与可采信范围

复本 `RD_BROWSER_FILTER='R04:|A03:|T09:'` → 7/7 PASS；我这次 R04 输出：

- `short` 输入 20 字符：mean 0.075 ms / p50 0 / p95 0.2 / max 0.6；`long`（64 段 Markdown、文本 7844 字符在会话中）：mean 0.04 / p50 0 / p95 0.1 / max 0.3。
- `rendersWhileTyping`：`{composer:20}`；pageSlots=100；`streamMarkdownChars:[0,3293,8804]`；`savedAnswerLength=8804`。
- 真实 `page.keyboard.type` 20 字符采样：rAF gaps 37，mean 16.665 ms，p95 16.8，max 16.8，over25=0，over50=0。
- 与主日志（short mean 0.245/max1.5；long mean0.065/max0.4；rAF gaps39/max16.8）同量级；短/长 mean 的随机高低受取整/事件调度的亚毫秒噪声影响，**不能把“long 比 short 快”当成优化倍数**。
- 可采信为：真实 bundled Chromium 161.0.8219.4、真实 React 18、真实该 100 页 64 段回答 DOM 上，同步 dispatch 20 次 `InputEvent` 的渲染次数及亚毫秒耗时量级；另有一次真实键盘 rAF 间隔检查（20 字符）。不可外推为：真实 IME/OS 输入延迟、低端设备、长会话内存/GC、旧版对照加速比、完整滚动/页面槽优化。测试没有保存旧版本同机同 fixture 的对照数据；本批是“避免重复渲染”的机制与探针计数证据，不是端到端 FPS 提升证明。主代理“未做页槽/滚动优化”的表述正确。

### 1.4 A03 代码核对

- `src/client/search-navigation.ts` 每个操作获得/推进代次，纯状态机测试 7 条（复本通过）。
- `runSearch`：进入即 `beginUserSearch`（同时推进 search/citation，取消旧搜索与未决引文），清 citationReturnAnchor/citationMark；await 搜索 RPC 后、`jumpToSearchMatch` await 渲染后、catch 中均先验 searchGeneration；旧搜索结果/旧错误无法覆盖新状态。documentKey 不一致走既有文档变化处理。空查询走 `clearSearch`。
- `jumpToCitation`：进入即 `beginCitation`（取消 pending search 与旧 citation），保留原搜索 query/results/selection 不清理，只临时清 citationMark；render 后、每次 RPC 成功/失败后、下一轮循环前和最终成功/失败状态前均验 generation + active paper / open epoch；旧引文成功不会在新搜索/新引文/返回/换论文后写 mark 或状态。`beginCitationReturn` 只推进 citation 代次，保留当前搜索；`clearSearch`/`stepSearch`/新 `runSearch` 则离开 citation 模式并清/取消其锚点与 mark。
- 绘制：`highlightForPage` 对“本页 citationMark”优先，其它页用当前选中的搜索匹配；无 query/无匹配不画；repaint（高亮编辑/缩放/页面重渲染）读 `searchPaintRef.current` 的最新 committed citation/search 状态而非旧闭包；`searchPaintRef.current` 与主组件现有渲染期 ref 同步模式一致。
- clearSearch 清状态并在已渲染页重绘，同时使在途 search/citation 失效；stepSearch（上一个/下一个）清 citation、保留搜索、以新 search ticket 跳转，重复循环取模和旧语义一致。
- 复本 4 条 A03 回放通过：primary search→citation→return scrollTop=300→reSearch；旧搜索晚到（2985ms vs citation 1651ms）不覆盖 citation；慢 A（2040ms）晚于快 B（1063ms）不覆盖 B 结果/橙色；旧 citation jump 让位于更新后的 next search。复本输出和主日志数值同向、耗时同量级。

---

## 2. T09 残余（audit-translation）

### 2.1 复核与结论

- **must-fix：无**（在合成 provider 错误与当前 DSH 端口假设下）。
- **可自动验收范围**：安全错误分类/固定 message/hint、chat/inline/lookup/selection 的状态码传播、brief 共享等待/取消/cooldown/timer、A/B 乱序选择不覆盖新状态。残余边界见 §2.4。
- 复本单测：`dsh-adapter.test.ts` 27、`provider-error-propagation.test.ts` 4、`translation-brief-signal.test.ts` 7、`translation-brief.test.ts` 6、`chat-completion.test.ts` 30、`chat-pipeline.test.ts` 3 全部通过；T09 两条浏览器回放通过。

### 2.2 brief 取消/共享等待/缓存/cooldown/timer

- `preparePaperBrief` 共享 waiters/controller 结构：每个调用加 waiter；有 parent signal 时监听 abort，提前返回后移除 waiter；只有最后一个 waiter 取消才 abort 共享 controller。parent 为 undefined 的等待不会误触发取消，但计入 waiters 防提前 abort。
- `createBrief` 的取消经 parent `deps.signal`（共享 controller.signal）传播到 `runWithModelDeadline` 的 parent；`runWithModelDeadline` 在 finally `clearTimeout(timer)` 并移除 parent abort listener，超时/父取消同时让本次 race 的 controller abort，不泄漏 timer。
- `briefRuns` 仅在自己仍是当前 run 时由 cleanup 从 Map 删除；`onAbort`/`complete` 均有 settled 防重入并清理 listener/waiter；共享 promise 自己 catch 所有错误，不会 unhandled rejection。
- cooldown：parent 全部取消时 `createBrief` 以 controller aborted 返回 cancelled，不写失败 cooldown；真实超时/失败仍写 cooldown（单测有 self-timeout 后失败冷却保持）。`failedBriefScopeUntil` 只在 expectedContentKey 已知的入口前置短路，key 含 root/id/model/contentKey，不跨库串用；失败 key 含 `file/sourceHash/model`，内容/title 变化后不会错误复用失败冷却。
- 缓存仍按 model/sourceHash/contentKey/title 绑定；取消后不写 brief，晚到 provider 结果不会越过 controller.signal 检查写缓存。
- 轻微 should-fix/边界（非实际泄漏）：若所有 waiters 刚取消、共享 controller 已 abort，但 cleanup 微任务尚未删除 Map 条目时来了新调用，它会加入已 abort 的旧 run 并立刻得到 undefined，而不是启动新 run；下次调用才恢复。影响一次可省略的 brief（翻译本身有 fallback），不是状态污染或安全漏洞；可加 `activeRun.controller.signal.aborted` 时避免复用旧 run。

### 2.3 错误分类、raw provider 泄漏、下游一致性

- `dsh-adapter.ts` 对普通 provider 异常/stream finish 错误统一 `modelErrorFromUnknown`/`modelErrorFromFinish`：分类只读取 status/code/name/type/kind/category 和 message 做正则匹配，输出固定 `MODEL_AUTH_ERROR_MESSAGE` / `MODEL_CONFIG_ERROR_MESSAGE` / `MODEL_RETRYABLE_ERROR_MESSAGE` / `MODEL_CANCELLED_ERROR_MESSAGE`；不把 provider message/body/cause 文本写入 AppError、hint 或诊断。
- 分类顺序 config→auth→retryable；401/403/407、鉴权/密钥/凭据 token 或常见 auth message → `ERR_MODEL_AUTH`；配置缺失/未知/不支持 model/provider/route 等 → `ERR_MODEL_CONFIG`；其余（429/5xx/网络/超时/未知停流）→ `ERR_MODEL_TIMEOUT` retryable。aborted finish 映射取消固定文案；`collectText`/`createDshLlmPort`/`collectCompleteStreamText` 一致。
- 下游：`translate/inline.ts` 首次尝试、repair 摘要、repair 重抛、legacy inline 路径都保留 `ERR_MODEL_AUTH`/`ERR_MODEL_CONFIG` 并有固定安全中文摘要；`translate.selection` 经完整 RPC 返回安全 message；`lookupTerm` 仅对 auth/config 重抛、对普通 lookup 失败仍按既有逻辑返回无结果；`chat.ask` 的 stream collect 异常与 `chat.start` job catch/poll/cancel 都将固定码/安全 message 写回，`ChatJobStatus.errorCode` 可见。
- `provider-error-propagation.test.ts` 真实临时 vault/Host RPC 驱动 `translate.selection`、`lookup.term`、`chat.ask`、`translate.inline`、`chat.start/poll`，原始错误含 `sk-live-secret alice@example.com raw provider body`，断言 RPC/status 序列化不包含敏感文本；还覆盖 chat finish auth、inline repair auth/config。没有发现 raw provider 文案进入 message/hint/RPC 响应或新增日志的路径；`llm-port-error` diag 只包 `ctx.get('llm')` 失败，不是 provider 生成错误。
- 残余（should-fix/验收口径）：
  1. **启发式分类**：所有测试的 provider 错误都是合成固定字符串/状态码；真实 DSH/provider 变体（不同语言、嵌套 error 字段、网关 403 配额/地区限制、普通 400）未实测。403 一律归类 auth，若某 provider 用 403 表示配额/风控，会提示检查密钥而跳过重试；普通 400 会归 retryable。属于分类精度边界，不泄漏 raw，也不阻断本批所需 auth/retryable 路径。
  2. **结构化错误码的 UI 消费**：`ChatJobStatus.errorCode` 已在 Host/RPC 层传递，bilingual page-session/toolbar 本来按 errorCode 分类；但 Workbench `src/client/index.tsx` 的 chat poll 分支只使用 `error` 文案，不使用 `errorCode`。若验收要求 chat UI 对 auth/config/retryable 作不同呈现或重试策略，这部分未接线；目前用户能看到安全固定文案。
  3. `modelErrorFromUnknown` 对 `isAppError(error)` 直接原样返回，以保留内部既有安全 AppError（单测明确要求不二次包装）。`isAppError` 是结构判定（code/message/hint 都是 string）。若未来 provider 抛出的普通对象恰好带 hint 且 message 原文含密钥，理论上会绕过清洗；当前 DSH provider 抛普通 Error/Record，内部 AppError 均安全，属防御性硬化边界（可考虑仅保留白名单安全 code 或对来自 provider 边界的 AppError 重新固定 message）。

### 2.4 A/B 乱序浏览器回放

- 两条新增 T09 用例（复本 7 条过滤中通过）确实驱动真实 PDF 文本层/真实 pointer 选择：从实际文本层取两段不同短语，先真实选择 A + 点击翻译按钮，等日志看到 A 请求已发且未完成，再真实选择 B + 点击翻译；mock 只在 Host 边界对 `translate.selection` 排队（A delay 1000/900ms→B 30ms）。
- 断言 A 请求 `signalAbortedAtFinish===true`、A startedAt < B startedAt、B finishedAt < A finishedAt、A 的旧成功文案不覆盖 B、旧失败 `undefined` 不把 B 变成“翻译失败/RPC 无响应”或重试按钮；不是只调纯函数或伪造 UI 状态。测试无固定 `sleep` 等结果，而用 `poll` 等待日志与 DOM，超时 5s；本次/主日志均通过，未见 flake。
- 残余：延迟是时间型（30ms vs 900/1000ms），机器严重卡顿/长暂停下理论上有竞争窗口，不是完全事件栅栏；复跑一次不足以证明所有负载下零 flake，但目前余量约 30 倍且未观察到不稳定。A/B 真实模型调用、真实网络乱序未跑（本机无模型凭据，全批均 mock）。

---

## 3. L04（audit-safety）

### 3.1 复核与结论

- **must-fix：无（常规串行/外部变更后路径）**；若团队把“并发外部新增也必须立即被缓存看到”作为硬验收，则 §3.3 的窗口应提升为 must-fix 并补并发测试。
- 复本 `l04-import-hash-cache.test.ts` 2/2 通过（用时 5.3s）；`native-import.test.ts` 3/3 通过。

### 3.2 实现与测试核对

- `createNativeImporter` 每实例闭包缓存 `workspaceCache{papers Map, papersDirSignature}`，不跨 root 共享；首次通过 `scanWorkspace`（或注入 scan seam）解析索引，后续检查 papers 根目录签名（size/mtimeNs/ctimeNs/ino）；命中缓存时逐个 cached paper 检查 note 文件签名和 note 所在目录签名，任一变化或 stat 失败就重建一次；`pdfAvailable/pdfPath` 变化由所在目录签名发现，已有 PDF 原位变化由 `verifiedHash` 的 size/mtimeNs/ctimeNs/ino 绑定发现并重哈希。
- `verifiedHash` 哈希前后签名一致才缓存；两次均变化则返回 fresh hash 不缓存；缺失/不可读直接跳过该候选，不会把旧 hash 当新命中。新发布后只在 `published.created` 时增量 upsert 笔记/PDF 元数据并验证 hash；若发布失败或创建被拒，不改索引缓存（下一次目录变化触发重建）。DOI/duplicate 检查使用同一缓存快照，写入仍走既有原子的 publish/唯一 ID/目标已存在拒绝逻辑。
- 测试真实性：第一测在真实临时 500 篇 vault 上运行 10 个输入（既有重复、新文件、同字节不同 metadata、同 DOI 不同字节、同 title 不同 DOI、4 个额外新论文），用真实 `hashFile` spy 计数、真实 `scanWorkspace` 调用（经计数 seam）、真实磁盘写入与 `createWorkspace.query` 读回确认 507 篇；断言 `hashCalls.length===500` 且 set 500（每篇 vault PDF 只 hash 一次，不复用陈旧指纹），`scanCalls===1`。不是 mock 掉 hash/扫描的假计数。
- 第二测在真实临时 vault 上：相邻导入首次扫描 1；外部改写另一篇现成 note 的 DOI → 下一次 import 触发一次重建并观察到新 DOI 冲突（scan=2）；外部新增论文（含同字节 PDF）→ 重建（scan=3）且正确 duplicate p999；外部删除旧目录 p002 后导入旧字节 → 重建（scan=4）并新建不同 ID；每次真实写盘/计数。
- 性能口径：真实测得的是解析扫描次数从每篇一次降为批次一次、vault PDF 哈希总量 500 次；仍有首次扫描 500 篇的真实解析（约秒级）及之后每次导入 O(N) 轻量 stat 检查；测试日志 5.3–11.3s 的绝对值受机器/其他代理并行测试影响，不应当作生产延迟 SLA。没有做跨进程 Obsidian 并发、文件锁/权限失败、真实用户大库的基准；“scan 1 / hash 500”的计数结论可采信，收益范围仅索引解析/重复哈希，不含 PDF 分析本身。

### 3.3 发现的并发窗口（should-fix，非本次复现）

- 位置：`src/host/vault/native-import.ts:296-309`（upsert 后 `workspaceCache.papersDirSignature = directorySignature(papersDir)`）与 `:162-184`（命中判断只比根目录签名及已有条目）。
- 场景：importer 在 import X 中 `currentWorkspacePapers()` 得到缓存快照，`publishImportedPaper` 创建 X 后，被另一进程/外部编辑在“创建 X”与“读取 papersDir 新签名”之间新增论文 Y（或改写/删除）。读取到的 `papersDirSignature` 已包含 Y 带来的目录变化，但 `papers` Map 未包含 Y；后续 `currentWorkspacePapers()` 看到根签名一致且已有 note 未变即直接返回旧 Map，Y 对重复/DOI 检查不可见，直到下一次目录修改触发重建。X 的 note 签名在创建后读取，因此窗口只在“publish 返回 → stamp 根签名”间，非常窄；不是普通外部变更后漏检（那由签名检测覆盖）。缓存 mtime/ctime/ino 签名无法区分“自己的目录变化”与并发的外部变化，因为 stamp 发生在 publish 之后。
- 影响：窄窗口内外部新增的论文可能被后续 import 忽略去重/DOI，产生重复或漏冲突，属于优化缓存一致性问题，不是越权写入/覆盖旧稿（publish 仍拒绝覆盖已有同路径目标）。由于窗口窄且未复现，归 should-fix；修复方向：upsert 不要无校验直接 stamp，可在发布后核对目录成员/版本（或使用发布前后目录版本并在发现非自身变化时失效缓存；/或以轻量 readdir 验证 Map 覆盖实际目录成员）；补一个并发/钩子注入回归测试。若当前验收宣称“任何并发外部新增都不会漏检”，则应升为 must-fix。

### 3.4 其它残余

- `buildWorkspaceCache` 对 `statSync(paper.notePath)` 失败的条目直接跳过；在扫描刚返回后发生锁/权限失败时会暂时缺少该条目，后续目录/note 变化会重建；普通文件系统正常路径不受影响。外部 PDF 在重复检查循环进行中再次改写依赖前后哈希签名检测（已有逻辑），极端持续变化会每次重算并回退到最新 hash，不会缓存不稳定指纹。
- 没有专门测试 `scan`/`stat` 抛错后的清理、并发外部增删、Windows 与 POSIX 跨平台时间戳细节；单测在 Windows 本机实际运行。

---

## 4. E06（library-workspace 拆分，上轮实现）

- **must-fix：无，可自动验收。**
- 复核确认：`library-workspace.ts` 当前 5212 行（原 6213，净减约 1001）；新 `library/properties-tab.tsx`、`batch-panel.tsx`、`import-panel.tsx`、`view-theme.ts` 纯组件/纯常量，新增行数约 1237；新组件无 hooks/内部状态，props 显式，主文件薄适配器保留原状态与回调所有权。
- 关键等价点复核：`BatchPanel` 的 `showBack/narrow/selectedRows/selectedCount`、`effectiveBatchProjectKey` 和报告 outcome label/color 保持；批量标签 Enter/点击经 `getLatestBatchTag` 回调读取 `uiRef.current.batchTag`，没有退回陈旧闭包；项目 key、busy/disabled、取消选择、关闭报告、逐项报告 role/aria/文案保持。PropertiesTab 传入 form snapshot/errors/conflicts/managedProjects 与原字段一致，`onFieldChange` 保持原字段联合类型契约（排除 status/projects），`onCopyDraft` 等回调返回 promise 的 `void` 接线未变，冲突关闭仍回主层 `updateUi({conflicts:null})`。ImportPanel 的输入、Enter 提交（排除 IME composition）、busy disabled、背景/关闭事件和 ImportResult 的只重试失败项/独立刷新错误/重试按钮分离保持；`view-theme` 常量值/CSS token 未变。
- 复本验证：`library-extracted-views.test.ts` 6/6、`library-workspace-properties` 20/20、`library-workspace-selection` 17/17、`native-import` 等定向 132 tests 通过；浏览器 `RD_BROWSER_FILTER='library:|workbench:'` 18/18 通过（含 library 的返回草稿/导入重试/刷新失败、D02-1/7/6/2/3/4/5/8/9、6 条 workbench）；主 `b5-browser-full-1.log` 68/68。未发现 DOM/文案/aria/键盘/禁用/回调时序回归。
- 残余仅测试广度：属性表单验证/冲突的纯逻辑与 browser 草稿/返回已有覆盖，但没有新增该拆分专属的 DOM 快照；现有行为回放足够，不作为 must/should-fix。

---

## 5. E04 文档与主日志

- `cd36e77` 确认仅新增 `docs/verification/2026-12-25-oldfail-newpass-fourth-batch.md`（+123 行），产品代码未在 docs 提交中变化；文档对旧败新成的表述审慎、未把 10/10 都包装成直接安全差异，明确 D02 旧败新成直接缺陷仅 D02-2/D02-7 + 真实 vault 4 探针，其它旧失败因新 UI/观测点/故障注入未形成。该口径与贴上日志/归档抽查一致：
  - `.tmp/e04d/logs/old-d02-browser.log` 尾部 exit command failed、摘要 `0 passed, 10 failed, 61 total`；`new-d02-browser.log` 摘要 `10 passed, 0 failed, 61 total`；`old-d02-probes.log` 4 failed；`new-d02-probes.log` 4 passed；两侧 zip 存在（约 6.9MB/6.5MB）。
  - 文档明确限制：新 Host 仍保留 legacy 单篇 `paper.properties.update` 兼容入口，不宣称封禁旧/恶意直接 RPC；真实模型、Obsidian 多进程并发/桌面重载未验；E01 仍缺旧败新成对照。无 must-fix；作为 docs 证据可接受，不是产品自动化门禁本身。
- 主 `b5-check-3.log` tail 与 `b5-browser-full-1.log` tail 已只读核对；未在本轮重跑 68 条全量以节省时间，但独立复本跑了其中 25 条（R04/A03/T09 7 + library/workbench 18）及 132 条定向单测，未见主日志与独立结果冲突。

## 6. 给主代理的最终建议

| 项 | must-fix | should-fix / 需保留的验收口径 | 自动验收结论 |
|---|---|---|---|
| R04 | 无 | 补 IME/Shift+Enter、关闭重开草稿、切论文清草稿、引文 chip 焦点回放；性能数字仅限当前 headless 合成探针/真实键盘 rAF 单次，不宣称全设备/旧版加速 | 条件通过；现有实现与测试可验收，残余交互测试补齐更稳 |
| A03 | 无 | 可补 clear/return during pending、高亮编辑/缩放重绘、旧 rejection 晚于新成功的显式回放；现有 7 单测 + 4 真实回放足以验收主竞态 | 通过 |
| T09 | 无 | 分类器为合成启发式，403/400 真实 provider 边界；Workbench chat 未消费 `errorCode`；AppError 结构直通硬化；T09 延迟测试余量约 30x 但非事件栅栏 | 在声明的合成/安全文案/乱序边界内通过；不要宣称真实模型全变体/chat UI 错误码已接线 |
| L04 | 无（串行/变更后）；若宣称并发外部新增绝不漏检则窗口升 must-fix | `:296-309` 发布后 stamp 根签名窗口需修复/补并发测试；缓存收益仅解析索引/去重哈希，不含 O(N) stat/绝对耗时保证 | 现有测试真实且通过，可按计数/外部变更路径验收；并发边界未闭合 |
| E06 | 无 | 无阻塞项，测试广度已够本批 | 通过 |
| E04 文档 | 无 | 口径诚实；非产品门禁证据，需保留已知边界 | 文档证据可接受 |

**最终：本批没有发现需立刻返工的产品 must-fix；建议主代理先收尾 L04 并发窗口（至少记入已知边界/后续 should-fix）并补 R04/T09 残余测试说明，再按上表限定口径做交付。**
