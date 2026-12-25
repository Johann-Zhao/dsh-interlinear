# 第三批只读独立复核（HEAD 43d39bd + 未提交第三批工作树）

范围：D01、D03、T01、T05 与 `tests/browser/run.mjs` 新增回放。主工作区未修改；仅在 `.tmp/review-wave3/work` 建立副本、追加探针并运行。本文所有 find 均有复现；主代理主树本身未运行/修改。

## 0. 阶段结论（给主代理）

| 项 | 结论 | 一句话 |
|---|---|---|
| D01 | **未够格自动验收完成；有 must-fix** | 新客户端闭环与浏览器回放扎实，但 Host `saveSummaryEdit` 对 `override=false` 仍允许**无 `writeIntent`** 保存：旧/错调用者仍可把 A 正文写进 B（探针已复现 `saved`）；另有浏览器回放 flake（见 M5），不能把 43/43 当稳定门禁。 |
| D03 | **未够格自动验收完成；有 must-fix** | 阅读页/进度已带显式基线，但论文库快捷状态/重置/批量标已读仍发**无 expectedStatus/expectedLastPage** 的 `set-status`；Host 回退到**全连接共享** `observedState`，探针证明另一客户端刷新后，旧客户端可静默覆盖外部状态。另进度防抖写回包可重叠，慢 RPC 下会丢最新页码/假冲突。 |
| T01 | **未够格自动验收完成；有 must-fix** | 正常两表 11 块 4 批与 800ms fallback 路径有真实 MirrorPage 回放，但 `page-session` 两个 post-await 缺陷已探针复现：①修复期间块被晚到图形移除会留假 “重译失败”/halt；②同 id 旧源文回包会被写成新源文译文。 |
| T05 | **仍应计部分完成；无阻塞 must-fix（建议项见 S4）** | 产品已真正接入跨页续表 metadata，不合并裁图/不改正文，真实 MirrorPage 浏览器回放通过；但只有合成模型单测/回放，没有 K1 p8/p27、Fast-RUA p5/p8 等真实样本逐行验收，启发式可能与手动样本冲突。 |
| `run.mjs` 新增回放 | 覆盖总体真实且有价值，但 **D01 rebind 用例不稳定** | 复本中该用例 5 次运行 4 次失败（30s click timeout）；失败截图为库列表+“原文已变化”，日志显示旋转文档后后台 `paper.page(2)` 用旧 documentKey 回 `ERR_DOCUMENT_CHANGED`，客户端按 D04 设计退回库并卸载编辑面板，Playwright 正在点击的“保存到笔记”被 detach。需测试先等预取稳定或旋转后同步触发，不可依赖主树 43/43 偶发通过。 |

> 主代理若要“先提交第三批”，建议至少先修 M1–M4；M5 是可重复门禁问题；T05 保持部分完成即可。

---

## 1. Must-fix

### M1（D01）Host 正常手动保存无需 `writeIntent`，旧/错调用者可跨篇写入 B
- **位置**：`src/host/index.ts:1569-1602` `saveSummaryEdit`：仅 `if (override && writeIntent === undefined) throw`；`!override` 分支在 `writeIntent === undefined` 时直接比对调用者传入的 `baseSignature` 并写；`src/host/rpc.ts` 的 `summary.saveEdit` 同样把 `writeIntent` 作为可选。
- **复现（`.tmp/review-wave3/work/tests/unit/d01-d03-data-protection.test.ts` 追加探针）**：建一临时 vault + paper；`initial = gateway.getSummary(id,key)`；调用 `gateway.saveSummaryEdit(id, 'A_MANUAL_DRAFT_FROM_OTHER_PAPER', initial.signature, false, key)`（不带 `writeIntent`，模拟旧客户端/其他调用者带着 B 的 id+签名发送 A 文本）。结果 `status:'saved'`，文件被写入；探针断言 `saved!=='saved'` 失败。
- **影响**：`summary.save`/`summary.generate` 已封存，但 `summary.saveEdit` 是当前客户端正常保存入口；只靠新客户端本地草稿绑定，服务端对旧客户端/直接 RPC 调用者仍不能兜底“甲文不进乙文”。原 P0 场景（旧 UI 把 A 文本留在 B 输入框、发送 B 的签名）在新 Host 上仍成功。
- **建议修**：`saveSummaryEdit` 无论 override 与否都要求完整有效 `writeIntent`，并校验 `vaultRoot/paperId/documentKey/sourceFingerprint/baseSignature`；`commitSummaryDraft` 普通提交若也要完全封旧口径则同样考虑（草稿本身有 paperId，风险低于 manual，但无 intent 的旧普通提交仍绕过 `writeIntent` 校验）。新客户端 `saveSummaryEdit` 在拿到新 Host `summary.get` 后已经会发送 `writeIntent`；需同步调整直接调用 `gateway.saveSummaryEdit`/`saveSummary` 的旧单测与旧客户端兼容说明（若必须兼容旧客户端，需显式开关/迁移期，不能静默当已闭环）。

### M2（D03）论文库快捷状态/重置/批量仍发无显式基线的 `set-status`，共享域基线可被另一客户端“洗新”后让旧客户端覆盖外部状态
- **位置**：
  - 客户端：`src/client/library/properties.ts:226-233` `quickStatusDelta` 只产出 `{op:'set-status',status[,resetLastPage]}`（无 expected）；`:265/267/312/318` 状态计划沿用；`:376` `batchDeltasFor('mark-read')` 无 expected；`:326` `buildDeltaRequest` 原样透传。
  - `src/client/library-workspace.ts:775-790` `applyDeltaToPaper`、`:833` `quickStatusForPaper`、`:1047-1068` `confirmReset`/`confirmFormReset`、`:1214/1252/1315` 课题 delta（非状态，无基线可接受）、`:1415-1424` `runBatch` 批量都走上述，不经 `expectedStatus/expectedLastPage`。本轮未修改 `library-workspace.ts`。
  - Host：`src/host/vault/workspace.ts:1161-1178` `observedState` 是 `createWorkspace` 单实例内按 `root+paperId` 共享；`:1238` 每次 `list` **用当前磁盘状态批量覆盖**已观察值；`:1342` 每次 `detail` 覆盖；`:1411-1426` `set-status` delta 若调用方没显式 expected 就用 `remembered` 作基线。
- **复现（同探针文件 `review-wave3 probes`）**：
  1. 初始 note `status:在读, last_page:2, tags:[orig]`；客户端 A `workspace.detail(id)`（观察到在读/2）。
  2. 外部把 note 改为 `status:已读, last_page:2, tags:[orig,external]`。
  3. 客户端 B 正常 `workspace.query({fresh:true})` 刷新（`rememberState` 把共享基线改成已读/2）。
  4. 仍停留在旧界面的客户端 A 发旧协议 delta `{id, delta:[{op:'set-status', status:'在读'}]}`（正是库快捷状态/重置/批量形态）。
  5. 结果 `status:'saved', detail.status:'在读'`；探针期望 conflict 失败。外部已读状态被旧客户端静默覆盖。
- **影响**：新客户端论文库所有快捷状态切换/退回待读（含库属性表单二次确认）/批量“全部标为已读”都没有把自己看到的基线交给服务端；只要同一 Host 有另一个窗口（或旧/其他调用者）完成一次 list/detail/刷新，共享 `remembered` 就被更新，旧窗口随后可覆盖外部编辑。其冲突分支也不刷新 `target.items` 行状态，用户容易反复遇到同一冲突。
- **建议修**：
  1. `quickStatusDelta`/`planStatusChange`/`batchDeltasFor` 接受每篇的 `{status,lastPage}` 观察基线，为每个 `set-status` delta 带 `expectedStatus`、`expectedLastPage`（`resetLastPage` 清页仍按现有规则）；`applyDeltaToPaper`/`runBatch` 从当前论文行/详情取基线；批量跨页/未加载项若没有本地基线，不要把共享 remembered 当授权（可用对应已知 detail 的基线，未知时先读取/拒绝）。
  2. Host 安全口径：新协议 `set-status` delta 最好强制显式 expected（无 expected 默认 fail closed 或仅通过显式 legacy 开关兼容）；至少不能把共享 `remembered` 当作旧客户端安全基线。同步更新 `library-workspace-properties.test.ts` 的 delta 断言。
- **备注**：现有新 Host 单测 `/D03 ...` 只用直接 `updateProperties`（域 remembered）和阅读器 `paper.properties.update`（客户端带显式 expected）验证，因此没有覆盖库快捷入口。

### M3（D03）进度防抖写可重叠，慢响应时第二个页码携带旧基线冲突/覆盖；冲突后不更新本地基线会重复失败
- **位置**：`src/client/index.tsx:3017-3055`：每次滚动事件都重新捕获 `noteMetaRef.current?.status`/`noteLastPageRef.current`，清掉旧 timeout 后新建 600ms timeout；timer 只发起 RPC，**没有 in-flight 串行化、没有 generation/丢弃旧回包**；`:3032-3045` 仅在每个响应 `.then` 中更新 `noteLastPage`/可能把 `noteMeta.status` 从待读改在读；`:3051-3054` 冲突仅 `setMetaStatus(...)`，不把本地 `noteMeta/noteLastPage` 对齐回服务端。
- **失效链**（静态推导 + Host 语义；可用延迟 RPC 复现）：初次状态待读/1，滚到第2页，600ms 发 RPC#1 `{page:2, expectedStatus:'待读', expectedLastPage:1}`；响应未回前滚到第3页，600ms 后 RPC#2 仍捕获 `{expectedStatus:'待读', expectedLastPage:1}` 发 `{page:3}`。若 #1 先落盘（Host 写入在读/2），#2 因基线 待读/1 ≠ 在读/2 被 `ERR_WRITE_CONFLICT`，第3页永不保存且 UI 提示“阅读进度未保存”；若 #2 先落盘（在读/3），#1 后到冲突，虽页码已保存但页面仍可能被迟到错误覆盖。反过来若 `paper.lastPage.set` 因初始化时 `noteMeta` 未就绪省略 expected（`:3027-3029`），Host 走共享 remembered，同样受 M2 污染。
- **附加**：冲突后 `noteMeta/noteLastPage` 保持旧值，后续每次滚页都会重复携带同一过期基线继续冲突（反复报错，直到用户主动重开刷新）。若滚动后立即在面板保存标签/状态（`saveNoteMeta` 成功更新本地 status），已排队的进度 timer 仍带旧 status 基线，之后同样冲突/丢页。
- **建议修**：进度写串行化（`inFlightProgressRef` 或 promise 队列），同一时刻仅一请求；每次成功/冲突后用服务端返回或重新读取的元数据刷新 refs；有 pending 最新页时等上一请求结束后用最新基线补发一次；标签/状态保存成功会改变 status/page 基线时取消并重排 pending 进度 timer。补“延迟 800ms + 连续滚 2→3 页”的浏览器/组件单测。

### M4（T01）修复阶段未再做 current-units/源文过滤：被晚到图形移除的块会留下假错误/错误码并 halt
- **位置**：`src/client/bilingual/page-session.ts:560-599`：初始响应后 `missing = batch.filter(live && live.text===unit.text && zh 空)`（`:520-529`）已修好；但进入 repair（`:584-586`）后 `:596-599` `missing = missing.filter(unit => zh[unit.id] 为空)` **没有再用当前 `this.units` + text 过滤**。`:615-665` 对 `missing.length>0` 写 `this.error=repairError`、`this.errorCode`、`this.halted=true`；`:637-639` repair 抛错分支同样不管该 missing 是否已被移除。`ingestState`（`:739-745`）只保留 current units，所以错误是纯粹对已移除块的幽灵失败。
- **复现（`.tmp/review-wave3/work/tests/unit/review-probe.test.ts` probe A）**：fallback 单位 `[a, b, c]`（c 为被裁图覆盖数字行）；首轮返回 a/b 通过、c 缺失并给 repairToken；进入 repair 后 `setUnits([a,b])`（晚到图形覆盖 c），repair 返回 c 仍 missing/rejected（或抛错）。`await session.idle()` 后实测：
  - `{phase:'complete', translated:2, total:2, pending:0, failed:0, error:'数字行仍缺失'}`。
  - `inlineToolbarModel` 会优先命中 `error !== undefined && translated===total` → 显示“重译失败 · 已保留旧稿 2/2 段 · 图像未就绪，先译正文”+tone error+重试按钮；所有可见正文已完整译好却假失败，且 `halted=true` 可能阻止后续新出现块。
- **建议修**：repair 前、repair 后、以及 repair catch 后用 `isStillCurrentMissing(unit)`（当前 units 同 id + 同 text + 仍无接受译文）重新计算；只有在仍有当前 missing 时才设置 repairError/error/halted/refreshError。类似地，`pendingIds`/失败 state 也走同一过滤。

### M5（T01）同 id 源文变化时，旧在途回包会被当作新源文的译文发布
- **位置**：`page-session.ts:514-515` `const safe = mergeAcceptedResponse(this.currentState(), batch, result); this.ingestState(safe)`；`ingestState` `:742-744` 只查 `byId.get(id)` 存在就写 `this.zh[id]={text:unit.text, zh}`，不核对返回的译文是否对应本次请求时的 `unit.text`。相比之下 `setUnits` `:217-220` 明确在 text 变化时删旧译文，说明 source-version 是设计不变量。
- **复现（probe B）**：`setUnits([{id:'b1',text:'OLD SOURCE TEXT'}])` → active 发请求挂起 → 源文更新 `setUnits([{id:'b1',text:'NEW SOURCE TEXT'}])` → 旧请求成功返回 OLD 的译文。实测最终 `{phase:'complete', translated:1, zh:{b1:'译文 b1'}, units:[{id:'b1',text:'NEW SOURCE TEXT'}]}`；旧译文被当新源文发布为完成。
- **触发面**：T01 当前晚到图形只隐藏不改剩余 text；但任何同 id 重新排版/提取文本修订（retry/refinement/未来 T05 变更）都会触发。属于源版本错配 P0 不变量。
- **建议修**：请求返回后按“本次 batch 的 id+text”与当前 `this.units` 对照，只接受当前同 text 的项（mergeAcceptedResponse 接受参数增加 source-text map，或在 ingest 前删除 text 不一致的 zh/failed）；同时保留「移除块不进入 failed/repair」语义。补单测覆盖此 probe。

### M6（门禁，测试）`D01: a rebind rejects...` 在独立回放中高概率失败，应加固后再声称 43/43 稳定
- **位置**：`tests/browser/run.mjs:5090-5105`（测试）与 `entry-workbench.tsx` mock `paper.page` 校验；产品侧 `client/index.tsx` `leaveAfterDocumentChange`。
- **复现**：复制当前工作树至 `.tmp/review-wave3/work`，运行：
  ```powershell
  $env:RD_BROWSER_FILTER='rebind rejects'; node tests/browser/run.mjs
  ```
  未改测试时连续 4 次失败（click timeout 30s，line 5105 `element was detached from DOM, retrying`），仅 1 次通过（通过那次也只是时序）；任何一次失败即退出码 1。截图 `d01-rebind-summary.png` 显示库列表 + 底部“原文已变化，请从论文库重新打开该篇后再继续。”；失败调试日志（我们在复本临时抓取）表明 `rotateDocument('paper-a','v2')` 后，打开阅读器的后台 `paper.page {page:2, expectedDocumentKey:'fixture-parser:paper-a-v1'}` 在约 972ms 返回 `ERR_DOCUMENT_CHANGED`，客户端合法地 `leaveAfterDocumentChange` → 卸载 notes panel → Playwright 点击“保存到笔记”时元素已 detach，重试到超时。测试意图应该在“旋转后保存旧稿”时才离开；当前没控制后台 page2 预取时序。
- **建议修**：测试先等 `paper.page`/第二页预取稳定，或对 `paper.page` 加可解除的延迟/仅在保存调用时再触发文档变化；不要在旋转后与后台自动请求竞速。产品不必为测试保留已失效阅读面板（离开是 fail closed 的正确行为）。同样建议用 `RD_BROWSER_FILTER` 单跑每个新用例，别只依赖整套偶然通过。

---

## 2. Should-fix / 可接受残余（不先阻塞提交，但需明确）

### S1（D01）正常路径、AI 草稿与客户端确认循环：设计正确，补足强制写意图即可
- `SummaryWriteIntent` 绑定 `vaultRoot/paperId/documentKey/sourceFingerprint/baseSignature`；`overwrite` 必须带确认时 fresh intent，`summaryConflict` 返回 `baseSignature === fresh.baseSignature`；Host `saveSummaryEdit`/`commitSummaryDraft` 在覆盖前重验 currentSignature==writeIntent.baseSignature，失败重读文档返回新冲突；`updateNoteRawFile` 回调内再次校验签名并转换为冲突，覆盖了确认后的二次外部改写窗口。
- 客户端 `saveSummaryEdit`/`adoptSummaryDraft` 的 while 循环只在 `fresh` 存在且 `baseSignature` 自洽时弹确认，二次冲突重新展示当前磁盘摘要并更新 prompt；`isPinnedSessionActive`（paperId+epoch+pinned documentKey）挡住迟到回包；A→B→A 草稿 store 按 paperId 隔离，浏览器 5 条 D01 用例验证到真实 UI。
- 旧 `summary.save`/`summary.generate` RPC 已 `ERR_LEGACY_RPC_DISABLED` 并提示迁移；`summary.get`/`draft`/`commitDraft` 返回 intent。直接 `gateway.saveSummary`/`generateSummary` 方法仍存在但非 RPC 路径，单测仍覆盖；可接受内部残留（除非要求连程序内调用也封存）。
- 备注：`refreshSummary` 收到意料外 intent root 变化会 `leaveAfterDocumentChange`，避免静默；当前没有跨篇 manual save 的服务端强制（M1）。

### S2（D03）服务端 delta/原子性/进度基线总体方向好；残余基线细节
- `updateProperties` 每次尝试 `unique(root,id,true)` 强制 fresh；对 `set-status` 先汇总冲突再 `applyDelta`，任意基线不符直接 conflict 未写；探针确认 `add-tag + set-status` 在不匹配时零写入（保持 tags 原样）。匹配时 tags+status 同一次 `writeNoteAtomic` 写、原子；`applyDelta` 仅保留真实变更键、未知 op 不会误写其他字段（但未知 op 未显式拒绝，建议 parser 校验 op 白名单）。
- `recordReadingPosition` force fresh 后检查状态/页码基线，再只写 `last_page`（必要时 promote 待读→在读）、保留外部标签/标题；E03 测试由“同篇外部改标题冲突”改成“读取最新后成功并保留标题”与实现意图一致，不是掩盖回归；`reading-progress-status.test.ts` 补 `getNoteMeta` 让域基线建立，符合新“未观察不得写”规则。
- 过严点：`set-status` 即使只改状态、页面由外部改过也要求 `expectedLastPage` 匹配（客户端带上旧 page 会冲突，用户需重开/刷新）；属于保守安全，可接受。`recordReadingPosition` 只按 status/page 基线，外部改 tag 保留并成功，正确。
- 旧 `note.meta.set` 已封存 `ERR_LEGACY_RPC_DISABLED`；`paper.properties.update`/`paper.lastPage.set` 新路径需带基线（见 M2/M3）。

### S3（T01）fallback 行为与测试边界
- 800ms `MEDIA_FALLBACK_GRACE_MS` 仅在 active 且 waiting 时启动，cleanup 清 timer；浏览器测试验证 inactive/unmount 1s 内零请求。`planBilingualMedia` waiting/ready/fallback 状态清晰，late graphics 后 `setUnits` 删除被覆盖块 `zh/failed`，已译可见正文保留，不重复请求；toolbar 在所有工作/暂停/取消/完成分支附带“图像未就绪，先译正文”，正常 ready 完成不显示 fallback 文案；错误分类（T09b）无退回。
- **设计取舍**：fallback 在 graphics 未到时把 `84.10 12.30 70.25` 作为普通正文送译（测试明确断言 `fallback.units.length===3` 且含该文本），晚到图形后隐藏并移除其 zh，但模型/缓存已经浪费一次，且长于 800ms 无图形期间用户会短暂看到数字行中文；这是有告知的降级，不是错译泄漏，但“只翻译右页实际需要的块”只在媒体就绪主路径严格成立。若 T01 要标验收完成，应在残余/文档写明此 fallback 折中。
- 正常两表 11 块 4 批测试使用 `entry-bilingual.tsx` 的 `syntheticTwoTableModel`（真实 MirrorPage 组件，但**非真实 PDF.js 抽取/真实 Fast-RUA 两表 PDF**）；与既有真实 PDF 2 页夹具不同。验收报告需披露组件级回放边界。

### S4（T05）接线真实、隔离与生命周期基本合理；仍仅部分完成
- `mirror-page.tsx:64-170` WeakMap attachment store 以 `memoCache` 为键，`registerTablePageAttachment` 以 `(paperId, bytes引用, page)` 匹配，`clearBilingualMemoCache` 清空 pages 并 notify；测试证明不同 paper/bytes/memoCache/清除后不串页；模型并集仅经 `applyTableContinuationLinks` 生成 metadata 副本，不合并 crop/正文，首表不标 continued/无 badge，仅续表块有 `continuedOf/续表`；真实 MirrorPage 30ms 级回放验证第8/9页单批题注、静态模型首/次注册对称、无重复 block id。
- `tableAttachmentStores` 生命周期：attachment 持有每页 `baseDisplayModel` 与 `bytes` 引用直到 `clearBilingualMemoCache`，与 memoCache 中模型同生命周期；不再是独立无限增长 Map。`subscribe` 返回退订，`useSyncExternalStore` version 稳定，effect 依赖 baseDisplayModel/bytes/page 且有 previous same 引用早退，未观察到无限 render。`clearBilingualMemoCache` 在 .tmp 浏览器测试/用例按 paper 切换调用；仍有一个低风险边界：若未来在组件**保持挂载**时直接清空 cache，effect 依赖不变不会自动重注册，直到模型/bytes 变化；当前产品调用点都会打断阅读/卸载。
- 启发式残余：`associateTableContinuations`（`table-regions.ts:1022-1128`）对同页/相邻页的续表仅用标签/页高比例/表头/列相似评分；跨页“无 explicit 且相同标签 + nearTop”并不要求重复表头/对齐列，真实手册可能出现同号新表或跨栏误关联。尚无 Robo-Harness K1 p8/p27、Fast-RUA p5/p8 的真实 PDF 抽取/逐行人工核对（真实数据关键字段：跨行方法名、数字、单位、脚注不丢不重），且只有 `fixture=continuation` 的合成模型两页。因此应继续记 **部分完成**，不要因 3 条单测 + 1 条组件回放升为自动验收完成。

### S5（测试）新增与修改断言真实性
- 真实新增：D01 浏览器 5 条（A→B→A 草稿恢复、迟到 summary 回包、迟到 draft/conflict 不串 B、二次确认循环含 3 次保存调用与两次 confirm 消息、rebind 拒旧稿——但 rebind 存在 M6 flake）；D03 1 条（真实 debounce/面板/冲突/标签-only 重试）；T01 浏览器 3 条（合成两表 11 块/4 批、fallback 晚图形、grace 清理）；T05 1 条（两页真实 MirrorPage）；D04 4 条额外文档链；总 43。新增单测 `d01-d03-data-protection` 6 条、`bilingual-media-fallback` 11 条、`bilingual-table-continuation` 3 条，独立复本运行均通过（20/20 核心新增）；探针另 3 条抓出 M1/M2。
- 修改旧断言评估：`legacy-exit.test.ts` 仅跟随 `updateMeta` 新错误码；`reading-progress-status.test.ts` 增加 `getNoteMeta` 观察步骤匹配新基线规则；`d04-document-chain.test.ts` 过期覆盖用例调整为携带 intent，并把缺 intent 期望 `ERR_VALIDATION`，后文仍验证 stale document intent → `ERR_DOCUMENT_CHANGED`，未见删弱；`e03-incremental-index.test.ts` 从“外部改标题时报错”改为“force 读最新并写页码、保留标题”，与 D03 新实现一致且断言更确切，但需同时在文档记录 E03 的旧预期变化。总体不是单纯改绿，但 M1/M2/M3 缺口未被这些测试覆盖。

---

## 3. 已在复本执行的验证

- 新单测（未加探针）：`d01-d03-data-protection.test.ts`、`bilingual-media-fallback.test.ts`、`bilingual-table-continuation.test.ts` → 3 files / 20 tests passed。
- 追加探针（均在 `.tmp/review-wave3/work/tests/unit/review-probe.test.ts` 与复本 `d01-d03-data-protection.test.ts` 末尾）：
  - D01 no-intent save → 实际 `saved`（应拒未拒）。
  - D03 shared baseline → 实际 `saved, detail:'在读'`（应 conflict 未冲突）。
  - D03 tag+status mismatch → `conflict` 且 note 字节不变（符合预期）。
  - T01 probe A → `phase complete, translated2/2, error:'数字行仍缺失'`（假错误）。
  - T01 probe B → NEW SOURCE TEXT 得到 `译文 b1`（错源译文）。
- 浏览器子集：`RD_BROWSER_FILTER='D01|D03|T01|T05' node tests/browser/run.mjs`（复本）→ 9 passed / 1 failed；唯一失败为 M6 D01 rebind；其余 D01×4、D03×1、T01×3、T05×1 均过。单独重跑 rebind 5 次：1 通过、4 失败（30s click detach）。主树未改动；`.tmp/review-wave3/work/tests/browser/run.mjs` 有调试 wrapper（仅复本）。

## 4. 建议整改顺序

1. **D01**：Host `saveSummaryEdit` 强制 `writeIntent`（含非 override）+ RPC 解析；补旧调用者无 intent 零写测试；修 rebind 回放竞态（M1、M6）。
2. **D03**：库 `set-status` 全链路带显式 expected 基线 + 进度写串行化/成功后同步 refs/冲突后对齐（M2、M3）；补浏览器延迟 RPC 2→3 页与另一客户端刷新后的旧窗口覆盖用例；可选 parser 严格校验 delta op。
3. **T01**：`page-session` repair 前后按 current units/text 过滤，旧 text 回包不得入 zh；把两条探针转正为单测（M4、M5）；之后确认是否补真实提取/Fast-RUA 样本再决定自动验收口径；当前不能升完成。
4. **T05**：保持部分完成；补真实 K1/Fast-RUA 样本逐行人工验收与误关联回退，并考虑清理 attach 生命周期边界（S4）。
5. 所有修复后重跑全量 `npm run check` + `npm run test:browser`（不只过滤）并保存日志；在 closure matrix 中把已验证的自动范围与旧客户端/真实样本残余写清楚。
