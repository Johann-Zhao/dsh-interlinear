# Wave 6-a 独立只读复核：T05 / L05b / T07 / E03

- 时间：2026-12-27 00:56 起（Asia/Shanghai），约 15 分钟收敛。
- 基线：HEAD `38c1741` + 当前未提交工作树；写域仅本文件与 `.tmp/review-wave6a/`。主树产品/测试/docs 未改，未提交。
- 复本：`.tmp/review-wave6a/repo/packages/research-desk`（复制当前树，依赖 junction；tests/unit/review-probes.test.ts 仅在复本内添加的审查探针）。
- L03 按 lead 指示仅检查集成/harness，不与 audit-safety 的 must-fix 修复重叠；最终以其修复与主代理落盘为准（in flight，本报告不将其视作已验收）。主树 `run.mjs`/`entry-library.tsx` 已合并的 L03 API 与新增测试在 `b6-browser-targeted.log` 8/8 通过，未见与 T05/T07/L05b 回放的 harness 冲突。

## 结论摘要

| 项 | must-fix | should-fix / 残余 | 验收判断 |
|---|---|---|---|
| T05 | 无（当前范围） | 父级预取只用 `attachMedia(extract, [])`，未带渲染期 graphics；仅靠图形覆盖/裁图才可识别的跨页续表在“未挂载前页直接跳后页”仍可能无徽标（真实 K1/Fast-RUA/AR 样本未验）；`pages` 按已挂载页保留至切库/清缓存，LRU2 只限预取队列 | 客户端预取/隔离/失效主路径实现合理，定向 7 单测 + 3 浏览器回放通过；可记本批 T05 **代码残余完成**，若要求原始真实样本/纯图形表全量闭合则保留部分完成 |
| L05b | 无 | 外层 host 是入口夹具里的真实 flex 兄弟侧栏 + ResizeObserver，不是实际 DSH 桌面壳；阅读器 h2/返回/库名可读 | **完成**（本轮删重复全局标题/副标题 + 容器宽度边界），真实桌面外观仍属通用残余 |
| T07 | 复核中发现的 must-fix **已在主树并发修复并验证** | `adopt` 无关；T07：legacy 未接线 `paper-service.translate` 仍未传 `scopeId/model`（若未来接线会跨论文共享）；缓存 key 追加 glossary 指纹使旧 selection 缓存一次性全冷；fast brief 依赖 SHA contentKey 与可重算 digest（非防恶意本地写） | 最终自动验收通过：17 条 T07 in-flight、4 条 fast brief、6+7+4 brief、15 hot-cache 单测；真实 T07 partial fixture 回放通过。旧真实模型变体仍未验 |
| E03 | **无**：初查发现 `adoptScannedProjects` 混合指纹陈旧 must-fix，作者已修；复本在最新主树复跑探针与新增回归均通过 | `uniqueForWrite` 看不到 warm 之后外部新增的同 id 副本（不再立即拒绝写，可能写到旧已知路径）；项目/正文行为测试可补该并发边界 | 最终树可自动验收：性能/持久化/原子回滚/冷恢复/项目图 dirty 重建均通过 |

## A. T05 表题/跨页续表与父级预取

### 代码核对

- `src/client/bilingual/table-continuation-store.ts`：
  - 每 `memoCache`（paper/session）独立 store；`pages` 存已挂载 MirrorPage 的 base model，`prefetched` 为有界 LRU（`MAX_PREFETCHED_TABLE_MODELS=2`），`inFlight` 防重复解析。
  - 预取 key 绑定 `paperId + documentKey + bytes 对象身份 + page`；命中/附着检查同 document identity。生成/清空经 `clearBilingualMemoCache`；已挂载页注册覆盖同页 prefetched，`linkedTablePageModel` 用 mounted base 和前后页模型计算 continuation links。LRU 触发后仅保留最新两个未挂载预取模型，允许失败回退无徽标。
  - 快失败/旧回复：预取 load 完成后入 store 前检查 `isCurrent()`；Promise 失败被吞；订阅通知逐个 try/catch，不让一页异常阻断其他页。`getTableContinuationView` 是稳定 external store，MirrorPage `useSyncExternalStore` + memo 在 attachmentVersion 变化时重算 displayModel，无循环写 store。
- `mirror-page.tsx`：`documentKey` 透传进注册/查询；注册在 `baseDisplayModel`、bytes、docKey 等变化时更新；displayModel 依赖 attachmentVersion 等；现有 T01 文本/媒体路径未改，仅 link 后处理，原两页 T05/AR 以现有套件为护栏（本轮复跑 continuation 7 单测 + 原 table-regions 13 单测 + 3 T05 浏览器）。
- `index.tsx:5500+` 父级 effect：
  - 仅当 `inlineMode`、打开的 PDF 且双语面可见（narrow 时非 zh 边）才运行。
  - 目标为 currentPage 与 renderedPages；只为每个 target 的 `previous=target-1` 且未挂载/未渲染的前页预取；`extract` 来自本地 `chunk.extractBilingualPage`，`attachMedia(model, [])` 不建翻译 session、不发 RPC、不触发自动翻译。当前页自身渲染不被预取 await 阻塞（回放实测 page9 complete 先于延迟 1800ms 的 page8 prefetch）。
  - `isCurrent` 检查 openEpoch/paper、同一 memoCache、`pdfBytesRef===bytes`、当前 documentKey 一致；切论文/重开清 memoCache+bytes、generation 变更拒绝旧写入；挂载前页时 registry 覆盖预取模型。
- 浏览器回放真实性（复本 3/3 + 主日志）：真实 `MirrorPage`；原 cached p8→p9 徽标只在 continued table 一个；direct jump 只挂 page9、延迟 prefetch 到达前无 badge、到达后仅 `续表` 一徽标且无 page8 MirrorPage；隔离测试切 paper/document 使旧预取不附着，失败安全无 badge，重挂后 prefectched 仍仅 page8（`prefetchedPages=[8]`）；没有伪造计数或桩替代组件。

### should-fix / 残余

1. **纯图形/media 检测前页**：父级预取只给 `attachMedia` 空 graphics；正常挂载页在 `mediaPlan.mode=ready` 会用真实 graphics + model 检测图形表格区域。若续表仅由裁图/图形框才能识别而文本 lines/tableRegions 不足，直接跳到后页时预取模型不会标出该表，徽标缺失。现有 fixture/测试走文本模型可识别表线；真实 K1/Fast-RUA/AR 样本仍未验。建议将该边界写入矩阵（不是本批 must-fix，因预取仍 fail-safe 无错误徽标）。
2. `pages` 登记未在单页卸载返回清理，随本论文访问过的页增长；`memoCache` 旧设计也按页缓存，`clearBilingualMemoCache` 在切论文/清会话时清。LRU2 只保证预取队列有界，不是全 attachment 内存上界；回放“stays bounded on remount”实际验证的是 prefetch/in-flight 数量，不是 `pages.size<=2`。建议验收措辞精确。
3. 与旧 AR/T01：仅复本 T05/table-regions 单测与 T05 浏览器 + 主代理全量 84 结果作为回归依据；本代理未重跑全部 AR 真实样本。

**T05 判断**：当前实现的父级预取闭环、身份失效、LRU2、无 RPC/无循环主路径可自动验收；原始 T05 矩阵中的真实 K1/Fast-RUA 无标点表题/跨页真实样本仍未验，不应据此宣称整个 T05 真实样本完成。

## B. L05b 去重标题与容器宽度

- `index.tsx` 删除全局重复 page header/subtitle h1/p，保留 `data-rd-view`（library/reader）；阅读器自己的 h2、`← 论文库` 返回、库名仍可读，未把库名/导航一起删。
- 旧断言更新是**加强而非弱化**：delayed query 等待时由旧 `body includes 科研工作台` 改为断言 `data-rd-view=library`、`h1Count===0`、全局旧标题/副标题不在正文、`论文库` 仍在；论文标题在延迟回复前仍不得出现。reader 专项检查 libraryH1=0/readerH1=0/reading title/back 可用。复本 / 主 targeted 均通过。
- 宽度：容器 ResizeObserver 边界在 1000/999、760/759 三/二/一间切换；`innerWidth`/window resize 不用于 fake 更新。
- 外侧栏夹具：`entry-library.tsx` `?host=1&sidebar=...&pad=...` 实际渲染 `#host-shell` flex、真实 `aside#host-sidebar` 宽度与 host panel padding；改 sidebar 的 CSS display/width 只触发容器尺寸变化，日志明确 `windowResize=0`。host 990→1310→990→690→990 为实际 `getBoundingClientRect` 驱动，不是伪造计数。`/library.html` 默认布局未改，旧用例不回退。
- 复本过滤运行含两条 workbench L05b + 一条 library L05b：通过；主 targeted 日志亦显示 `libraryH1=0 readerH1=0`、`windowResize=0`、host modes正确。

**L05b 判断：完成，可自动验收。** 残余仅实际 DSH 桌面外观/侧栏联动未在真实桌面壳验证（夹具已比纯 window.resize 更真实）。

## C. T07 partial first-paint、缓存与 in-flight 合并

### 复核中发现并已解决的 must-fix（in-flight 修复）

- 初读 `src/host/translate/inflight-model.ts` 时 `sharedRuns` 是 `Map<key>`，`sharedModelKey(scope, request)` 只哈希 scope/system/user/model/temperature；**不包含传入的 `llm: LlmTextPort` 实例**。复本探针 `tests/unit/review-probes.test.ts` 第 1 例并发调用两个不同 `llm`（同 scope/request）：`a=1,b=0`，两个 Promise 都得到 `A-result`。这会把一个 provider/网关的翻译结果交给另一个 provider，且可能让调用方对错误服务计费/缓存。
- 已即时报 lead；复核期间主树（另一代理修复）已改为 `sharedRunsByLlm = WeakMap<LlmTextPort, Map<string, SharedRun>>`，清理/最后 waiter 取消只删除对应 llm 的内部 map，全部 waiter 取消后 aborts controller；新增 2 条“两 distinct LlmTextPort 不共享”的 attempt/selection 回归测试。我从最新主树重拷该文件/测试后，探针输出 `{a:1,b:1,values:['A-result','B-result']}`，T07 套件 **17/17** 通过。**最终树中该问题已关闭**；请确保该修复随本批提交且纳入主门禁（最终以主树为准）。

### 其它代码核对

- key scope：inline `inlineModelScope` 含 root/id/title/page/documentKey/model/promptVersion/brief/context；selection 含 scopeId/sourceIdentity/model/promptVersion/glossary(version+原文)/brief/context；`sharedModelKey` 再含 system/user/model/temperature；repair 用原 token 的 record 绑定 model/title/page/documentKey/brief/context，attempt repair 用户提示含 repair instructions。不同 paper/doc/page/model/brief/context/glossary/repair 均不串；同一 llm 实例范围之外的共享问题已由 WeakMap 修复。
- 取消/超时/错误：每 waiter 各自 signal listener、timer、onFirstDelta listener；单 waiter abort/timeout 只 detach，最后一个取消才删 map/abort provider controller；共享 Promise settle 先清 map 再通知 waiters，成功/失败不重用已完成调用；同步 throw 被 Promise.reject 接纳；所有路径 clearTimeout/removeEventListener/移除 delta listener；map 以 llm WeakMap 避免强持有端口。测试覆盖取消仅一个、最后取消清入口、独立超时、错误传播、force/later call 新 provider 调用。
- `serializePage` 移除与并发缓存：每个请求读 cache，accepted 结果由 `persistAccepted` 同步 re-read 最新磁盘 entries、合并自己 accepted ids、写回并更新本调用 cache entries；单线程内 re-read/merge/write 无 await，避免同页并发丢块。测试“merges accepted cache entries from two same-page in-flight requests”验证不同 block 均保存；相同 block 的并发 accepted 由最后完成值覆盖但两者均通过质量检查，不存在部分落盘。不同页面不同文件隔离。
- fast brief 新格式：`readFastCachedBrief` 要求 version/promptVersion/model/contentKey/sourceHash 非空/titleHash/briefDigest（sanitized 内容摘要）全匹配才不读全文；否则回落 `readCachedBrief` + 全文验证/`sanitizeTranslationBrief(termOccurs)`。title 改变→titleHash/sourceHash miss；PDF 改变→contentKey/file miss；legacy 无绑定记录走全文；被改 brief/digest 拒绝重生成；prompt/version/contentKey/model 不符拒绝；`loadCachedPaperBrief` 在无缓存文件且已有 DocumentRef 时不读全文/不触模型、不写 cooldown；selection 分支先 `identifyWith` 得到新鲜 document。Host inline 每次 `resolveInlinePaper` 解析新鲜文档，不让旧回包跨 key。
- 术语/简报失效：selection cache key 现在同时含 `glossaryVersion(glossary)` 与原始 glossary JSON 指纹；小变化 same-length 仍失效；brief term 变化/相关性变化由 `qualityKey`/translationCacheKey 绑定。`glossaryFingerprint` 只进 SHA1，不写入输出/日志。注意 key 多加了字段，**旧 selection 缓存会一次性 cold miss**（可接受，不是错配）；热缓存测试通过。
- Host partial fixture 回放（`run.mjs` T07: cached A...）：实际 `partial-pending&partial=1` 组件，挂起 B 时已渲染含“第一段”的中文节点、第二个 `translate.inline` 请求仅 units=[B id] 且未完成；B 完成后出现“第二段”，总请求恰 2 次、无重绘循环/错误。回放真实且有断言价值。

### should-fix / 残余

1. `src/host/services/paper-service.ts:209-212` 的 legacy `translate` 仍调用 `translateSelection({ llm, cache: translationCache }, input)`，无 scopeId/sourceIdentity/model/brief；文件搜索未发现 `createPaperService` 生产接线（旧服务），故不升 must-fix。若未来接线，同 llm 下不同论文/模型的选择翻译仍会共享 in-flight 和旧式缓存键；应补 scope 或标废弃。
2. Fast brief 依赖 contentKey（含 PDF SHA-256）与 titleHash；briefDigest 是无密钥 SHA，防损坏/误改而非防有文件写权限的恶意伪造；符合现有本地 vault 威胁模型。快路径本身仍会 `existsSync`/读小缓存文件，跳过的是全文读取/解析，不是零 IO。
3. 回放是 partial fixture mock RPC；真实 T07 长回答首段时机、真实 provider partial 延迟未跑。`serializePage` 并发合并覆盖两个同页请求，未有高并发同 id 不同译文顺序测试（不丢块边界已测）。

**T07 判断**：最终树（含 WeakMap 修复）自动验收通过；初始 must-fix 已修复、需在交付中保留修复与测试。真实模型性能/多 provider 生产壳仍为通用残余。

## D. E03 热索引/批量写/项目扫描

### 初查发现的 must-fix（作者已修复，复本复跑 resolved）

**位置**：`src/host/vault/workspace.ts:739-768` `adoptScannedProjects` 与 `:900-980` `syncWorkspaceSnapshotNote`、`:986-1025` `readWorkspaceSnapshot` 的 validationPending 逻辑。

**复现**（`.tmp/review-wave6a/repo/packages/research-desk/tests/unit/review-probes.test.ts` 第 2 例；复本用最新主树 workspace.ts）：
1. 真实临时 vault，`createProject('Alpha')`，p001、p002 两篇笔记 `rd_projects` 均链接 `[[Research/Projects/Alpha]]`；`service.query({})` 预热（p2 issues 无 project-unresolved）。
2. 外部把 `Research/Projects/Alpha.md` 改名为 `Beta.md`（真实 fs.rename）。
3. `service.updateProperties({id:'p001', delta:[{op:'add-project',project:'Research/Projects/Beta'}]})`：项目 delta 路径 `scanProjects` 看到改名，`adoptScannedProjects` 将 warm snapshot 的 projects/managedProjects 和 Projects fingerprint entries 改为磁盘当前值，设 `validationPending=true`；随后只重载/写回 p001。
4. 普通 `service.query({})`（即使已过/强制刷新验证）计算 hybrid fingerprint：Projects entries 与未改动的 p001/p002 note entries 全部匹配当前磁盘，故 `warmSnapshot.fingerprint === fingerprint`，清除 pending 直接返回 warm snapshot。p002 仍保留改名前的解析状态：缺少新的 `project-unresolved (Alpha)` issue（反向外部新增项目则会永久保留已过期的 project-unresolved 警告），直到其他文件再变化触发全扫描/清缓存。探针输出实测：
   - live p002 issues = [pdf-missing]；
   - fresh `scanWorkspace(vault)` p002 issues = [project-unresolved(Research/Projects/Alpha), pdf-missing]。

**影响**：E03 正确性/诊断陈旧；其他论文项目解析 issue 提示错误且可持久化进 debounced index（pending 写盘的 snapshot/fingerprint 也带陈旧 issues）。不直接覆盖/损坏用户笔记，但违反“外部项目新增/删除后下一普通读取即准确”的索引一致性；作为本轮新引入的 P1 数据/缓存一致性缺陷报告为 must-fix。

**作者修复（已复核最新主树）**：

- `adoptScannedProjects` 比较已缓存 `snapshot.projects` 与 fresh `scanProjects` 的 `(key,title,managed)` catalog shape；仅在变化时设 `warmSnapshot.projectGraphDirty=true`，并立即 `discardPendingWorkspaceIndex(root)`，不再把 hybrid snapshot/fingerprint 留在 debounce 队列。
- `syncWorkspaceSnapshotNote` 创建新 warm 时保留 `projectGraphDirty`；dirty 时 `discardPendingWorkspaceIndex` 而不 schedule 落盘；`readWorkspaceSnapshot` 检测同 root dirty 时先 discard pending，跳过 hybrid fingerprint 命中、跳过 `fromStoredIndex`，强制一次 `scanWorkspace` 全量重建并写新 index。`invalidateWorkspaceSnapshot` 既有 flush 路径在 dirty 时没有 pending 可写，清 warm 后也会触发全扫。
- 新增 `tests/unit/l03-root-switch-safety.test.ts` 3 条（root A/B cursor 拒绝与新 root 独立 cursor；rename Alpha→Beta + p001 link patch 后普通 query 中 p002/p001 unresolved 与 fresh 一致；外部新增/删除项目后 untouched paper unresolved 清/现正确），以及复本保留的 `review-probes.test.ts` 独立探针。

**复跑确认（最新主树文件拷入复本，2026-12-27 01:17）**：

- E03 探针现通过：live p002 issues 与 fresh `scanWorkspace` 完全一致，包含 `project-unresolved(Research/Projects/Alpha)` + `pdf-missing`。
- `tests/unit/review-probes.test.ts`（T07 身份探针 + E03 探针）**2/2**、`l03-root-switch-safety.test.ts` **3/3**、`e03-incremental-index.test.ts` **8/8**、`e03-save-performance.test.ts` **4/4**，合计 **4 文件 17 tests 全部通过**。性能输出仍为 `E03_HOT_SAVE_5 {stat:60,readdir:5,indexWrites:0,indexBytes:0,parse:20}`、debounce `writes:1,bytes:615749`、项目补丁 `{parse:6,stat:13,readdir:2}`，表明 dirty 仅在 catalog 真变化时触发，不破坏已测热保存合并。

**E03 结论更新**：初查 must-fix 已 resolved；最终树在声明范围内可自动验收。其余 should-fix 与边界如下，不阻塞本批。

### 其余实现核对与测试

- `uniqueForWrite`：命中 warm 后只读目标 note 最新 bytes/stat 前后一致、parse id 同、再用 warm managedProjects `loadPaper` 计算基线与详情；目标缺失/无法解析/id 变/stat 竞态 fallback `unique(root,id,true)` 全扫描。updateProperties 的 D03 冲突基线仍用磁盘最新 target 文字；recordReadingPosition 也用 target fresh bytes；不会直接写 warm 里旧笔记内容。
- `syncWorkspaceSnapshotNote`：校验 note path 在 warm entries、id-duplicate/id-missing、read before/after identity、parsed id 不变、loadPaper 成功、再 stat 稳定；失败 fallback `discardPendingWorkspaceIndex` + invalidate，下一次重建。成功只改目标 paper 的 entries/paper，其他 entries 保持上次观察身份，设置 validationPending；pending debounce 100ms 合并并覆盖最新 snapshot，unref timer 不阻止进程退出；`writeStoredWorkspaceIndex` 自身捕获 rename/write 错误并清理 tmp，失败不会覆盖旧完整 index。
- `readWorkspaceSnapshot`：validationPending 或 TTL 过期/force 时先 flush pending 再全 fingerprint；相同返回 warm 并清 pending；不同读 stored index（root/fingerprint/version 验证）或 `scanWorkspace` 重建，成功后写 index。cold recovery 测试真实。`detailAfterInternalWrite` allowPending 快速返回 warm，避免内部保存后自己触发全盘验证。
- 性能测试是真实 fs/真实 500-paper vault；复本 `e03-save-performance` 输出：`E03_HOT_SAVE_5 {stat:60,readdir:5,indexWrites:0,indexBytes:0,parse:20}`；180ms 后 `E03_INDEX_COALESCED {writes:1,bytes:615749}`；项目链接补丁 `{parse:6,stat:13,readdir:2}`，低于 500 篇全扫；真实 `e03-incremental-index.test` 8/8、`e03-save-performance.test` 4/4、workspace 10/10、workspace-rpc 2/2 复本通过（修 bug 前，这些测试漏掉 adopt 场景）。性能数字是小规模单机合成库上的计数/字节，非真实 Obsidian 大库延迟 SLA。
- 额外 should-fix/安全边界（不因本次修复改变）：`uniqueForWrite` 不检查 warm 之后外部新增/复制出的同 id 第二份笔记。原 `unique(root,id,true)` 会在写前拒绝 duplicate-id；现在只要旧已知路径仍有效，写入会继续到旧路径而不立即报歧义（之后普通读取可能全扫发现 duplicate）。不会覆盖新副本，但弱化“写前拒绝歧义”护栏；若要保留强保证，需廉价 duplicate 证据或接受该性能取舍并文档化/测试。

## E. 实测汇总（均在复本）

- 定向 unit：`translation-t07-inflight.test.ts`（修复后 **17 tests**）、`translation-brief-fast-cache`(4)、`translation-brief`(6)、`translation-brief-signal`(7)、`translation-brief-status`(4)、`translation-hot-cache`(15)、`bilingual-table-continuation`(7)、`t05-table-regions`(13)、`e03-save-performance`(4)、`e03-incremental-index`(8)、`workspace`(10)、`workspace-rpc`(2) = **12 文件 97 tests 全过**（初轮 95 + 最新 T07 新增 2）。
- 审查探针最终状态：T07 不同 llm 身份初始失败 → 最新源码修复后通过；E03 adopt 场景初始失败 → 作者修复后在最新源码复本中通过。修复后追加复跑 4 文件 **17/17**（含 3 条新 l03-root-switch-safety E03/root 测试及原 12 条 E03 测试）。
- 浏览器复本过滤 `T07:|T05:|L05b|library: L05b` = **7/7 PASS**（3 T05、1 T07 partial、2 workbench L05b、1 library L05b；数字与主 `b6-browser-targeted.log` 的 15/15 中对应项及 L03 8 条一致）。未重复全量 84。
- L03 集成：只读确认 run/entry API `nextQueryError/deletePaper/setVaultRoot` 已合并，b6 targeted L03 8/8；audit-safety 的 root 切换 must-fix 在途，以最终修复为准（未改相关文件）。

## 验收建议

- **T05**：本批代码可验收为“父级预取残余已补”，但保留真实样本/纯图形检测残余，不要写全真实样本闭合。
- **L05b**：完成，可验收。
- **T07**：最终自动验收通过（必须包含已落盘的 llm WeakMap 修复及 2 回归测试）；保留真实 provider/性能与 legacy paper-service 说明。
- **E03**：初查 `adoptScannedProjects` 混合指纹陈旧 must-fix **已修复并由独立探针 + 作者 3 条回归确认 resolved**；性能/并发保存/原子失败/项目图 dirty 重建均通过，**最终可自动验收**。仅保留 uniqueForWrite 外部新重复 id 的 should-fix 边界与真实 Obsidian 并发桌面未验。
