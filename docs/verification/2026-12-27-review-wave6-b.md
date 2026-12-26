# Wave 6-B 独立复核：audit-library L03 改动（只读）

- 复核对象：HEAD `38c1741` 上未提交的 L03 实现（`src/client/library/list-sync.ts`、`library-workspace.ts`、`library/rpc.ts`、相关单测/浏览器回放/entry mock）。
- 复核范围：保存/快捷状态/项目/批量合并与原范围刷新、已加载范围后台校验与选择清理、`loadMore` 过期 cursor 恢复、同连接切 vault root、`callLibraryRpc` 错误码保留、L03 测试真实性与残余。
- 本轮只读主树；只写本报告与 `.tmp/review-wave6b/`（`workspace.diff`、`unit.log`、`browser.log`）。
- 自动验证：
  - `tests/unit/{library-list-sync,library-workspace-properties,library-workspace-query,library-workspace-selection,library-return-state}.test.ts`：**5 files / 87 passed**（`.tmp/review-wave6b/unit.log`）。
  - `RD_BROWSER_FILTER='L03:|library:' node packages/research-desk/tests/browser/run.mjs`：**21 passed / 0 failed / 84 total**，含 8 条 L03 新回放、12 条既有 library/D02 回放与 1 条 L05b（`.tmp/review-wave6b/browser.log`）。
- 结论：**不建议直接按“同连接切换论文库已完全安全”验收**。核心保存/范围刷新主路径和 L03 既有回归表现良好，但发现 **2 个 must-fix 根库切换缺陷** 与若干 should-fix。其余 E03 等本轮其他代理改动不在本复核范围。

## 一、Must-fix

### M1. 切 root 只清界面，不使在途异步回包失效；旧库结果可写进新库 state/form/list

- 位置：
  - `packages/research-desk/src/client/library-workspace.ts:592-632` `resetBoundStateForLibrarySwitch`
  - `:1056-1146` `submitPropertyPatch`、`:972-1022` `applyDeltaToPaper`、`:1852-1959` `runImport`、`:932-970` `mergeMutationMeta`
  - `:520` 附近 `cancelActiveBatch` 在该 reset 中未调用
- 原因：`LibrarySession` 按 connection 复用，root 切换不会更换 target，也没有 root generation/epoch。所有在途请求完成后只检查 `isCurrentSession(target)`（alive + `sessionRef.current===target`），切 root 后仍为 true。
- 可复现（代码级确定；两库常用相同 paper id，browser 两库 fixture 也是同 id）：
  1. 旧库 A 聚焦同 id 论文发起属性保存或快捷状态（RPC 在途）；
  2. 期间同一连接切到库 B，`library.query` 返回 B 触发 `resetBoundStateForLibrarySwitch`；
  3. A 的成功回包到达：`submitPropertyPatch` 执行 `mergeMutationMeta(target,id,{detail})`（:1095）→ 若 B 列表有同 id，用 A 的 detail 覆盖 B 行；随后 `target.detail=result.detail`、`syncFormFromDetail(target, result.detail, true)`（:1115-1118）把 B 的详情/表单替换成旧库 A 内容；之后 `reloadLoadedRange(... refreshDetail:false)`（:1140）只在焦点变化时重拉详情，焦点未变时旧 detail/form 可保留。`applyDeltaToPaper` 的 `applyDetailIfSelected`（:1006）同类。
  4. 任何旧回包（包括失败 catch :1141-1144、`applyDelta` :1017-1020）还可把 `formBusy/mutationBusy` 与错误/成功通知写到新库 UI；旧 `result.detail` 对应的 draft discard 还可能删掉新库同 id 的未保存草稿。
- `runImport` 更直接：`action()` 在旧库进行期间切 root，reset 清空 import 面板后旧 promise 返回；`isCurrentSession(target)` 仍 true，`:1866-1932` 会把旧 `importBatch/files` 写回 `uiRef/importBatchFilesRef/importBatchMemories`，再调用 `loadFirstPage` 刷新新库并在新库显示旧导入结果。旧 `batchBusy` 恢复、旧批量结果 report 也可写到新库（reset 未 abort batch）。
- 影响：**跨库内容/草稿污染与错误状态泄漏**；与同库错误重试/迟到回包不同，这是切库场景的数据边界问题，属于 L03 明确要求“同连接切 root 清草稿/状态/残留异步写”的失败。
- 建议修复：
  - 在 `LibrarySession`（或组件 ref）增加 `rootEpoch`/active root；每次 `resetBoundStateForLibrarySwitch` 递增，所有 await 回包（detail、query、保存、快捷状态、项目、批量、导入、base/status）在落 state 前同时检查 epoch 与 `isCurrentSession`；
  - reset 必须 `cancelActiveBatch()`/invalidate query+detail trackers/清或忽略挂起 import（不能只把 `importBusy` 改 false）；
  - 回包携带的绝对路径/root（`detail.notePath` 等）与当前 `target.result.vault.root` 不一致时直接丢弃，不要用于当前库；
  - 若 Host 能取消，切 root 时 abort 旧连接请求；协议层响应带请求时 root/epoch 更稳。

### M2. 切 root 后直接 `loadMore` 会跨库追加旧快照；客户端与 Host cursor 都未绑定 root

- 位置：
  - 客户端 `library-workspace.ts:817-852` `loadMore`：成功分支直接 `target.result=result`、`target.items=appendUniquePapers(...)`，**完全没有 `didLibraryRootChange` 检查/重置**。
  - Host `src/host/vault/workspace.ts:1353-1375` cursor 分支：从闭包 `snapshots.get(payload.sid)` 取旧快照，只校验 query key（q/statuses/tags/projects/flags/sort/order），**不校验快照所属 root**；`:1504-1517` 返回旧快照但 `vault.root` 取当前 `options.vaultRoot()`。
- 可复现（真实 Host 路径）：
  1. 连接在库 A 已加载第 1 页，保存 `target.query.cursor=A页2`、`target.items=A前50`；
  2. 同连接把 vault root 切到 B（Host `vault.set` 更新同一 workspace 实例的 root 闭包，但 `snapshots` Map 仍保存 A 的快照）；
  3. 客户端未做其他刷新，直接点“加载更多”：POST `library.query {cursor: A页2}`；
  4. Host 找不到 root 校验，`saved` 命中 A 快照，返回 A 的下一页 items，但 `vault.root` 是 B；客户端 append A 的 51-100 条并令 `target.result=result`（现在 target.result.vault.root=B）；
  5. 之后所有 `didLibraryRootChange(target.result?.vault.root, fresh.vault.root)` 比较都是 B==B，root 切换检测永久绕过，A 行继续留在 B 列表并可被批量/保存操作引用其 A id。
- 另外若 Host 未来先增加 root 校验而返回 `ERR_VALIDATION`，客户端现有 stale-cursor 分支会走 `reloadLoadedRange` 后重试，能恢复；但**当前 Host 不报错**，所以不会进入恢复。
- 影响：**严重跨库数据泄漏/错库展示**；这是现有 L03 “same connection root switch” 验收的直接缺口。即便限定“切 root 后 Host 会重启/换 connection”不能作为默认假设，因为本任务就是同 connection 切 root。
- 建议修复：
  - Host `list` cursor 分支校验 `saved` 的 root（至少给每个 snapshot 存 root，cursor/查询 key 包含 root，root 不匹配抛 stale-cursor `ERR_VALIDATION`，不能返回旧快照）；
  - 客户端 `loadMore` 在 append 前检查 `didLibraryRootChange(target.result?.vault.root, result.vault.root)`；不同则调用统一 root reset，并丢弃旧 cursor/items，重新 `loadFirstPage`（不要先 append 半页）；
  - 给 L03 增加“切 root 后不刷新直接 loadMore”回放，mock Host root 与数据必须真的不同；断言旧库条目不出现且发出新 root 的第一页查询。

## 二、Should-fix

### S1. `paperAfterDeltas` 的 resetLastPage 本地回退值与 Host 不一致：1 vs 无/ null

- 位置：`src/client/library/list-sync.ts:112-114`：
  ```ts
  if (delta.op === 'set-status') {
    next.status = delta.status
    if (delta.resetLastPage === true) next.lastPage = 1
  ```
- Host `src/host/vault/workspace.ts:1973-1974`（当前文件约 :1973）实际写 `fm['last_page'] = null`，`loadPaper` 把 null 读成 `lastPage: undefined`，`effectiveReadingStatus` 对 `status:待读,lastPage:1` 仍显示待读，但行/详情页码模型不同（1 表示“第 1 页”，null 表示未记录）。
- 影响面：仅在成功响应省略 `detail`（兼容 fallback）或 mock/旧 Host `applyDeltaToPaper` `result.detail===undefined` 时，本地 merge 后列表 `paper.lastPage=1`；`rememberPaperLabels` 还把 `selectionBaselines.lastPage=1` 写给后续 D02 批量/保存，与真实 Host 基线 null 不一致，可能把已重置项当成读过第 1 页或与 Host 再次 merge 时出现无谓冲突/显示“上次页码 1”。单测 `library-list-sync.test.ts` 反而断言 `expect(reset.lastPage).toBe(1)`，把这个错误固化；应同时改 helper 与测试为 `delete next.lastPage` / `undefined`（并且只在 `status==='待读'` 且 reset 时清，不要对其它状态清）。
- 附带低风险：`paperAfterDeltas` add/remove-tag 直接用 `delta.value`，未像 Host applyDelta 那样 `trim` + 去前导 `#`；当前 UI builder `addTagDelta` 已 normalize，但直接调用 helper 或未来其它来源可能产生本地列表与 Host 不同的 tag。`paperAfterPatch` 对 status 直接赋值也未做 Host 的 pending重置保护（仅成功响应 fallback，风险低）。

### S2. 选中候选逐篇 `focusId+limit:1` 校验会制造 Host 快照/scope 副作用，未接管返回 scope，候选多时反把刚刷新的 cursor/selectionScope 挤掉

- 位置：`library-workspace.ts:2511-2555` `verifyDroppedLoadedSelection`；触发处 `:2609-2625`（reload）、`:2719-2735`（validate）。
- Host 查询参数本身合法：`focusId` 是 string，`limit:1` 在 Host clamp 1..200 内，`scopeViewId` 是 `d02.scopeViewId`；`focus.matched` 对移出/删除返回 false。参数不是问题，副作用是：
  - 每个候选都作为**无 cursor 的第一页查询**调用 Host `list`，Host 每次 `snapshots.set(new sid, snapshot)`、`issueScope` 创建新 selectionScope token 并 `snapshotScopes.set(sid, token)`；客户端没有把 `checked.selectionScope` 写回 `d02.selectionScope`。
  - `MAX_SNAPSHOTS=8`（Host workspace `snapshots.size > 8` 淘汰最旧 snapshot）。如果用户选中 ≥8 篇且这些已加载行同时被移出/删除（或部分批次），第 2..8 个校验查询会把刚由 `reloadLoadedRange` 生成、`target.query.cursor` 指向的快照从 Host 淘汰；校验虽然移除了选择，下一次 `loadMore` 仍立即遇到 stale cursor（再由 recovery 重建一次，多 N 次查询）。
  - `MAX_SCOPE_TOKENS=32`：≥32 个 dropped candidates 时，逐次新 scope 会淘汰客户端 `d02.selectionScope` 仍引用的原始 token；后续批量 RPC 可能收到 `ERR_SELECTION_STALE`，虽然单篇保存不依赖它，但批量选择会被误判失效并触发额外刷新/失败。
  - 每次 probe 都是完整 `library.query`（重建 facets/匹配/issueScope），k 个候选 = k 次全库查询 + 客户端逐个串行 await；大选择+外部批改时延迟和 Host 内存压力明显，且失败重试后可重复消耗。
- 复现建议：加载 100+ 行、选择 9+ 个非焦点行、外部把这些行都移出筛选/删除，重挂触发 validate；观察 `queryCalls` 增加 9 次以上，Host 原始 snapshot 被挤出，随后点击加载更多得到 stale cursor；再试 33 个候选观察 batch `ERR_SELECTION_STALE`。现有浏览器只测 1 个候选（p101），无法暴露。
- 建议：优先将“焦点/成员资格校验”做成无副作用的 Host 能力（如批量 `focusIds` 或在已有 snapshot token 上只返回 verdict，不创建新 snapshot/scope）；若暂不能改 Host，至少把客户端 verify 产生的 `selectionScope` 接管（取最后一次结果）、并限制/合并候选查询，避免把 list 的 cursor snapshot 挤掉（例如在 verify 后承认需重新取首屏 cursor，或把候选检查放在 refresh 之前用单次查询完成）。当前实现结果“最终选择清理正确”但长期 page 生命周期不稳。

### S3. root reset 清得不全 + `loadMore` 未参与 root 检测（非异步部分）

- `resetBoundStateForLibrarySwitch`（`:592-632`）清除了 selection/detail/scroll/tab/drafts/import memory/部分 UI，但没有清：
  - `target.query` 的已提交 `q/statuses/tags/projects/flags/sort/order/draftQ` 与 cursor（新库可能因旧库 filter 变成 0 行，用户看到“空库”，且旧搜索条件泄漏）；
  - `ui.formBusy`、`mutationBusy`、`projectBusy`、`projectNewName`/`projectUsePapersTemplate`（clearSelection 部分清了 projectNewName 等，但 busy 未清）、`batchProjectKey`、`batchTag`、`drawerOpen`、`narrowDetailOpen`、`tagsExpanded`；
  - query/detail tracker 未 invalidate（旧请求只靠 isCurrentSession，见 M1），旧 batch 未 abort（见 M1）。
- 其中 `drawerOpen/narrowDetailOpen` 可能只是 UI 偏好，但 `query`/filter 与 `formBusy/mutationBusy/projectBusy/batchProjectKey` 属于旧库状态/会阻塞新库交互，应明确决定是否重置并在测试覆盖。建议至少重置 `query=createDefaultQueryState()`（或保留排序但清搜索/过滤/cursor）、busy flags/旧 batch 输入/close drawer 并 bump epoch；若产品希望保留搜索/排序，需在文档/测试明确并验证新库可用，而不是无说明地沿用。

### S4. 批量成功后没有本地合并，只依赖 `reloadLoadedRange`；刷新瞬时失败会显示“成功报告”但列表仍旧

- 位置：`:1700-1761` `runBatch` 成功分支只设置 `batchReport`/notice，`:1759-1760` 调用 `reloadLoadedRange`；未像单篇 mutation 那样对 `result.items` 中 `saved/unchanged` 的 id 做 `paperAfterDeltas`/本地 merge。
- 影响：批量成功后如果紧接着的范围刷新因网络失败/过期 cursor/用户立即切库，报告显示“批量完成成功 N 篇”，列表行状态仍保留旧值直到用户再次刷新；若用户随即对旧显示发起快捷操作，可能基于过期 baseline 报冲突（不会写错 Host，但 UX/本地模型不一致）。对 saved 的批量 `add-project/add-tag/mark-read`，服务端返回每个 item 的 status/title（无 full detail）但客户端有原 delta，可用 `paperAfterDeltas` 局部合并；`unchanged` 也可采用服务端 title/状态更新 label。建议补上后再刷新，并把 D02 baseline 随更新修正（注意先修 S1 reset 值）。

### S5. `didLibraryRootChange` 归一化的边界与测试覆盖

- `libraryRootIdentity`（`list-sync.ts:211-224`）已正确处理 Windows 盘符大小写、`/`→`\`、尾斜杠、UNC 反斜杠开头，以及 POSIX 尾斜杠；10 条单测覆盖基本正反例，符合“Windows 大小写/分隔符/尾斜杠”最低要求。
- 但未归一化：
  - UNC 用正斜杠 `//server/share/...` 不走 Windows 分支（只对 `\\` 开头或盘符开头）；大小写/正反斜杠别名可能被当成不同 root；
  - Windows `\\?\C:\...` 长路径前缀、`C:\vault\.`/`C:\vault\sub\..`（若 Host 未先 `path.resolve`）、8.3 短名/junction/symlink 等价目录、不同大小写 POSIX 路径（POSIX 正确区分大小写）；
  - 同 root 内容被重建/切换 A→B→A 但客户端只观察到 A→A（例如中间 B 查询未回包或未发生），字符串相等无法识别；同一 root 的库被删除重建后同 id 论文内容已换，旧草稿/选择仍被当作同库状态。
- 这些应作为残余明确写出；若要更强，可让 Host `vault` 响应带稳定 `vaultInstanceId`/root realpath，客户端以 instance id 判断，而不是只比路径字符串。

## 三、逐项核对结论（通过/部分）

### 1) 保存/快捷状态/项目/批量 + 原范围刷新

- **单篇属性保存主路径（有 detail）通过**：
  - `submitPropertyPatch` 成功先 `mergeMutationMeta`（detail 优先）再 `reloadLoadedRange`，不会截回 50；浏览器 100 行+滚动+焦点+草稿+第二页外部变化断言真实通过；filter/sort 100 行测试通过。
  - 保存期间切篇/非焦点保存：dry `target.drafts.discard(id)` 仅针对已接受 id；若已切到另一篇，走非焦点分支保留当前草稿并 reload detail；现有 unit `library-return-state`/浏览器未直接覆盖切篇竞态但逻辑合理。
  - 冲突分支保留 draft；失败 catch 不清 draft（但 M1 root 竞态下会写错库）；重试语义未变。
  - 无 detail 的成功回退：patch 字段更新、项目 ref 解析、`lastPage` reset 错误见 S1；tags/projects fallback 只影响本地行，服务端 detail 到达后的下一次刷新会纠回。
  - `reloadLoadedRange` 用旧 `items.length` 作为目标，`collectLoadedRangeSnapshot` 首请求 limit=min(200,loadedCount)，>200 时按 cursor 续页直到覆盖（guard<100 页 ≈20k 行上限），`applyLoadedRangeResult` 保留滚动/选择/草稿（仅焦点变化时清详情/草稿并重新 loadDetail）。但单测/回放没有 >200 行真实分片场景（见残余）。
- **快捷状态**：`applyDeltaToPaper` 成功 `mergeMutationMeta` 按 detail 或 fallback deltas；`quickStatusForPaper` 只改状态，不碰表单 draft；浏览器测试经历外部 p101 第二页变化仍保留未保存 title 并 100 行，通过。resetLastPage fallback lastPage=1 与 Host null 不一致（S1），且 root 竞态见 M1。
- **项目 link/remove**：项目搜索用 `scanProjects` 后（本复核时 E03 改动已把 `normalisePatch/applyDelta` 从 `scanWorkspace` 切到仅 Projects；L03 层面 `addProject`/`removeProject` 成功后 merge+applyDetail，失败保留 draft/error）；未知项目/空列表由既单测覆盖。项目成功无 detail fallback `paperAfterDeltas add/remove-project` 正确 mirror；但 root 竞态同 M1。
- **批量**：`runBatch` 成功后 report 计数正确、`reloadLoadedRange({refreshDetail:true})` 保留 100 行/焦点/detail（`refreshDetail:true` 只在焦点变化时会重拉，实际 apply 保留现详情），scope-changed 用 `loadFirstPage` 并保留 report。缺少本地合并（S4）；`batchReport` 清理/E03 早期修复仍在（D02-8/9 通过）；迟到 reject 只清当前 controller busy（D02-9 通过）。

### 2) `validateCachedSession` / `verifyDroppedLoadedSelection`

- **参数合法性**：`fetchLoadedRange` 首请求带 `limit`（1..200 clamp by collect plan）、`scopeViewId`、可选 `focusId`；后续 cursor 请求不带 `scopeViewId`（Host cursor 分支不需要/不使用 query.scopeViewId），Host `readWorkspaceSnapshot`/snapshot 命中逻辑与 mock 都能处理。`focusId` 只在首请求带，Host 接受 string；`limit:1` 合法；`toWorkspaceQuery` 的 cursor 仅从 options 传，不会把旧 cursor 带入首请求（`effectiveQuery` 不含 cursor）。**调用参数本身合法**。
- **选择清理逻辑**：`droppedLoadedSelectedIds` 只取旧已加载且旧选中、新列表消失、排除 focused；`verify` 只处理仍出现在当前 applied selection 的候选；只有 Host `focus.matched===false` 才移除，网络异常吞掉保留选择；用同一 `tracker` ticket 与 session alive 检查，旧回包/切篇不会覆盖；`removeSelectedIds` 保留顺序并通过 `pruneSelectionToMatching` 给 notice。原有 D02-2/3/4、浏览器移出/删除通过。**基本语义正确**。
- **额外查询/循环**：每个候选一次串行查询，成功后不循环；失败 catch 不重试；候选为空不发请求。无无限循环。但 S2 的快照/scope 挤占和 O(k×N) 查询是确实副作用，候选多时影响后续分页/批量；不可当作零风险。
- **根库切换**：M1/M2 覆盖 asynchronous 与 loadMore；`validateCachedSession` 本身在 `applyLoadedRangeToTarget` 检测 root 并 reset，普通首屏查询/重挂校验路径正常；M1 的旧回包仍可绕过。

### 3) `loadMore` 过期 cursor

- `loadMore` 参数：读取 `target.query.cursor`；`toWorkspaceQuery(target.query,{cursor})` 不夹带 focusId/scopeViewId；Host cursor key 计算与首请求一致（q/statuses/tags/projects/flags/sort/order 归一化一致）。
- 过期判定 `isStaleCursorError` 要求 `code==='ERR_VALIDATION'` 且 message 含游标/cursor 中英文，不把普通 limit 校验/内部错误/普通 Error 当 stale；`callLibraryRpc` 保留 code 后能分类 ClientRpcError；单测覆盖结构化/抛出/普通失败。
- 恢复流程：`loadMore` 首次失败 → `loadingMore:false` → `reloadLoadedRange(target)` 重建已加载范围并更新 `target.query.cursor`/scope → 成功后 `loadMore(false)` 仅重试一次。`loadMore(false)` 再遇到 stale 不再递归，落普通错误；`reloadLoadedRange` 失败直接 return，无死循环/重复 append（`appendUniquePapers` 还去重）。现有 stale browser 测试通过，无 infinite loop 证据。
- 风险：
  - root 切换时根本没有 stale 错误，M2 漏检；
  - 重建 range 后新 cursor 已被 verify 的候选查询挤掉（S2）；
  - 真实 Host 8-snapshot eviction/TTL 未被 browser 真实触发，mock 只注入一次性错误；`reloadLoadedRange` 的 `collectLoadedRangeSnapshot` guard=100 页上限（约 2 万行）超出会截断但不报错，属极端残余。

### 4) 同连接切 root

- **通过部分**：普通首屏/范围刷新/重挂校验路径会在 `didLibraryRootChange` 为 true 时调用 reset；基础 Windows 盘符大小写、`/` vs `\`、尾斜杠匹配无误报；普通切库测试显示旧草稿文本不见、100 行新库加载、焦点首行、滚动归 0、详情重新加载；D02 selectionScope/labels/baselines/scroll/tab/drafts 都清。D02 root 隔离原测试仍通过。
- **失败部分**：M1 旧异步回包、M2 loadMore 跨库追加、S3 reset 不完整（query/busy keys）与 S5 路径等价/同 root 重建不可识别。

### 5) `library/rpc.ts` code 保留

- 改动：成功/失败 envelope 失败时读取 `error.code` 构造 `ClientRpcError(message, code)`；`connection.rpc.call` 抛出的 `ClientRpcError` 原样抛，其他带 string code 的对象包装为 `ClientRpcError`，非对象保持无 code；成功值不变。
- 对 library 调用方：所有 `errorMessage(error)` 仍取 `.message`（`ClientRpcError extends Error`，message 相同）；`errorMessage` 对普通 Error/字符串仍工作；新增 `error.code` 供 `isStaleCursorError`/D02 `ERR_SELECTION_*` 判断。未发现会改变其它 library 失败分支/日志行为的问题；唯一语义变化是抛出的非 RPC 错误现在 `name==='ClientRpcError'` 而不是原 Error 名（如 AbortError），library 现有 catch 都不依赖 name，仅影响调试堆栈/外部日志；若其它模块直接 `instanceof ClientRpcError` 判断这些错误可能把它们当成结构化 RPC 失败，建议在调用层保留原始 Error 的 `cause`/仅在 `error.code` 存在时包装（低风险建议）。

### 6) L03 测试真实性与覆盖

- **10 条单测**：覆盖纯 helper（paperFromDetail/merge/AfterPatch/AfterDeltas/reset、dropped/remove/staleCursor/rootIdentity/RPC code），大多是行为断言不是 mock 自证；但：
  - `paperAfterDeltas reset` 断言 `lastPage=1` 与 Host `null` 相反（S1），测到的是本地假设错误；
  - `rootIdentity` 只测路径字符串基本形态，不测实际 RPC/切 root 异步回包；
  - `didLibraryRootChange` 的 `C:\vault`→`C:/VAULT/` 等纯函数断言真实，但 mock browser 切 root 数据不换（见下）。
- **L03 8 条浏览器回放**：真实运行 `library.html` + DOM/`__RD_LIB_TEST__` 请求日志，覆盖保存属性（100 行/滚动/焦点/草稿/第二页 p101 变化）、快捷状态、重挂后台校验、筛选+排序保存、移出筛选（非焦点 p101 选择被删+notice+probe 一次）、删除已加载行替换下一行并剪选、过期 cursor 重建并继续 append、同连接 root 字符串切换后旧草稿不见并聚焦新首行；均实际断言 `rows/titleValue/scrollTop/queryCalls` 与 errors，不是空跑。D02-8/9、D02-1..7 及 legacy library 12 条均继续通过，没有被削弱。
- **覆盖缺口/薄弱处**：
  1. **root-switch mock 数据不隔离**：`entry-library.tsx` 只改 `vault.root` 字符串，仍用同一 120 篇 papers/同一 p051；新首行 p120 的价值不能区分“旧数据被清”还是“同一 mock 数据重排”。测试没有在切后选择 p051 验证旧 draft 已从 draft registry 清除，也没有让两个 root 的论文列表/标题/内容不同；若 reset 完全不清 drafts，仅靠焦点移到 p120 也能通过该测试。更未覆盖 root 切换时 in-flight save/import/batch 或 loadMore（M1/M2）。
  2. 无 >200 条加载/分片 cursor 校验回放；8 快照 eviction 只通过单次错误注入模拟，未真实让 Host 丢快照/TTL 过期。
  3. 无 `verify` 候选网络失败保留选择、候选多（≥8/32）副作用、过期 cursor 重建后分页被 verify 挤掉等回放。
  4. 无批量成功后刷新失败仍应本地合并的断言（现实现本来没做）。
  5. 根库切时若旧 root 正在 import/save 的竞态未测；只测了 unmount -> root switch -> mount，unmount 使旧 async 被 alive/invalidate 清掉部分请求，不等价于“库页面仍挂载切 root”。
  6. 同 root 重建/切换 A→B→A 只有字符串比较残余，未覆盖。

## 四、验收建议与残余

- **验收建议**：在 M1/M2 修复前，不把“同连接切库已完全安全”列为验收通过；若只按自动回放绿灯可记为“主路径通过，存在 2 个 root 并发/分页 must-fix”。修复 M1/M2 后至少补：
  1. 两真实不同 root（不同 paper ids/标题/内容）的同连接切库测试；旧库保存/导入/批量在途期间切库，断言旧回包不改变新库 rows/detail/form/draft、busy/notice、旧库不被新上下文误写；
  2. 切库后直接 loadMore 测试 + Host 真实 cursor 跨 root 拒绝测试；
  3. 33+ 多选移出/删除的 verify 压测/真实 Host snapshot/scope 不失效；>200 行分片范围校验与 TTL/8-snapshot 真实淘汰；
  4. fallback resetLastPage 与 Host null 一致（单测修正 S1）；
  5. 批量成功后刷新失败/瞬时错误的本地状态断言（若按 S4 修）。
- **如实保留残余**：
  - Host 只保留 8 个内存快照（按 `created` 淘汰）与 selectionScope 30 分钟 TTL/MAX32；进程重启/连接重建后旧 cursor/selectionScope 必须走 stale 重建，浏览器 mock 未真实覆盖 TTL；
  - 同 root 内容被外部重建、A→B→A 未观测、路径别名/junction/长路径等字符串无法区分，客户端可能把旧库草稿/选择当作同库继续用；
  - `verify` 逐候选查询 O(k×N) 与 Host 快照/scope 副作用（S2）；
  - root 切换已发出的旧写请求无法撤回（服务端可能在旧库落盘），本轮只能在客户端丢弃回包/禁止其污染新库；真取消需 Host/协议层按请求 root 支持；
  - 同库后台校验只覆盖已加载行且依赖 Host warm snapshot 的 500ms TTL/指纹；无外部实时推送，异步入库延迟到下一次查询校验；
  - `collectLoadedRangeSnapshot` 100 页 guard 上限约 2 万行，超大库会截断加载范围（无错误提示，属长期边界）；
  - `paperAfterDeltas` fallback 的 lastPage/tag normalization 需与 Host 同步（S1），且仅无 detail 响应才触发，Host 当前正常响应带 detail。

---

## 五、追加修复与复验结论（M1/M2 resolved；S1 同批修正；E03 诊断 must-fix 同批修复）

Lead 复核后要求直接修复 L03 两项 must-fix；以下为已落盘修复（仍未提交）与验证，**原 M1/M2 结论保留在上面作为原始复核记录，现状态为 resolved（自动测试范围）**。

### 5.1 M1 resolved：客户端 root generation / epoch + 全量清理

- `library-workspace.ts` 新增 `const rootEpochRef = useRef(0)`；`isCurrentSession(target, rootEpoch?)` 同时校验 `aliveRef`、同一 session 与 root epoch。
- `resetBoundStateForLibrarySwitch(target)`（当前约 `:592-630`）现在：
  - 先 `rootEpochRef.current += 1`；调用 `cancelActiveBatch()`（abort 在途 batch + epoch）；
  - invalidate query/detail trackers；清 notice timer；
  - 清 drafts、`importBatchMemories`、`importBatchFilesRef`；
  - 重置 `target.query = createDefaultQueryState()`（清 cursor/search/filter/sort/draftQ）、`result=null`、`firstPage=undefined`、`items=[]`、`detail=null/detailId=undefined`、`selection=empty`、`lastViewedId=undefined`、`scrollTop=0`、`tab='notes'`；
  - D02 清 selectionScope/labels/baselines，并重新生成 `scopeViewId`；
  - 整体 `uiRef.current = createInitialUi(false)` + `setTick`：一次清完 query/detail/import/batch/form/project/base/drawer/narrowDetail/tags/busy/report/notice 等全部旧 root UI 状态（`batchProjectKey/batchTag/formBusy/mutationBusy/projectBusy` 不再残留）。
- 所有可能回写旧 root 状态的异步函数在入口捕获 `rootEpoch`，回包/异常分支同时检查 `isCurrentSession(target, rootEpoch)`：
  - `loadDetail`、`refreshDetailSilently`、`reloadFormFromServer`；
  - `applyDeltaToPaper`、`submitPropertyPatch`、`confirmFormReset`；
  - `addExistingProject`、`removeProjectFromDetail`、`createAndLinkProject`；
  - `runImport`、`retryImportRefresh`、`runBatch`；
  - `refreshBaseAssetStatus`、`installVerifiedBase`；
  - `verifyDroppedLoadedSelection` + tracker ticket（reset 已 invalidate tracker，因此旧校验回包/选择清理不会改写新 root）。
  - query 路径 `loadFirstPage` / `reloadLoadedRange` / `validateCachedSession` 本身负责识别 root 变化并 reset；`loadMore` 成功回包先做 `didLibraryRootChange`（见 M2）再 append。
- 旧 root 属性保存在切 root 后返回：epoch 不匹配直接 return；不会 `mergeMutationMeta`、不会写 `target.detail`/`syncFormFromDetail`/draft/busy/notice，也不会触发二次刷新。旧 root 导入回包同样在 `await outcome` 后被拦截，不会写 `importBatch/files/memories` 或调用 `loadFirstPage`；旧 batch 已被 abort 且 result 被 epoch/runId 拦截。旧请求本身可能仍在旧库落盘，本轮只能在客户端丢弃，见残余。

### 5.2 M2 resolved：Host cursor 绑定 root + 客户端 loadMore 检测

- Host `src/host/vault/workspace.ts` 新增 `snapshotRoots = new Map<string,string>()`：
  - 新建第一页快照时 `snapshotRoots.set(sid, root)`；
  - cursor 分支取 `savedRoot`；`saved===undefined || savedRoot!==root || payload.key!==key` 都抛同一可恢复 `ERR_VALIDATION`（“论文库已变化或分页游标不匹配，请从第一页重新加载”），**root 不匹配时零旧条目返回**；
  - 8 快照 LRU 淘汰时同步删除 `snapshotRoots`。
- 客户端 `loadMore` 成功回包在修改 `target.result/items` 之前先 `didLibraryRootChange(target.result?.vault.root, result.vault.root)`；不同则丢弃 cursor 响应，调用 reset（清 query/items 并 `scopeViewId` 换新、abort batch、epoch++）、提示切库，再 `await loadFirstPage(target,{fresh:true,refreshDetail:true})` 从新库第一页重建；不 append 旧 cursor 条目。若 Host 因 root 不匹配返回 stale cursor，原 stale-recovery 走 `reloadLoadedRange`，其内部 `applyLoadedRangeToTarget` 检测 root 并 reset，旧调用因 epoch 改变直接退出，再由用户/新首屏加载新根。
- Host/客户端组合保证：同连接绑定的旧 root cursor 在任何 `library.query` 中都不会返回旧库条目；客户端即使连到未升级/异常返回新 root 的 Host 也会丢弃并重首屏。

### 5.3 S1 同批修正

- `list-sync.ts` `paperAfterDeltas` 的 `set-status`：仅当 `status==='待读' && resetLastPage===true` 时 `delete next.lastPage`，与 Host 写入 `last_page: null` / 读取为 undefined 对齐；不再写 `1`。
- `library-list-sync.test.ts` 对应断言改为 `expect('lastPage' in reset).toBe(false)`；其它 helper/RPC 单测不变。

### 5.4 E03 project-adoption stale diagnostics must-fix resolved

- 位置：`src/host/vault/workspace.ts` `WarmSnapshot.projectGraphDirty`、`adoptScannedProjects`、`syncWorkspaceSnapshotNote`、`readWorkspaceSnapshot`。
- 修复：
  - `adoptScannedProjects` 对比旧 warm `snapshot.projects` 与新 `scanProjects` 的 `(key,title,managed)` 集合；项目新增/删除/重命名（catalog 变化）时设置 `projectGraphDirty=true`，并丢弃 pending 索引写；
  - 下一次**普通或 fresh** `readWorkspaceSnapshot` 遇到 `projectGraphDirty`：不信任 warm hybrid 指纹（即使磁盘指纹吻合），也不读取持久旧索引；跳过 hybrid warm/stored 直接走一次 `scanWorkspace(root)` 全量重建所有论文的 `project-unresolved`/项目标题诊断，重建后清除 dirty 并写最新索引；
  - 项目变化 patch 后的 `syncWorkspaceSnapshotNote` 保留 `projectGraphDirty`，且**不调度/不落盘**该 hybrid 快照，避免进程重启后从合成索引读到旧诊断；磁盘旧索引因 Projects 指纹不同自然回退重建；
  - 未发生项目 catalog 变化的热保存路径完全不变：E03 实测仍 `stat=60/readdir=5/parse=20/5 次保存，合并 1 次索引写 615749 bytes`。
- 确定性回归（`tests/unit/l03-root-switch-safety.test.ts` 后两条，真实临时 vault）：
  1. `p001/p002` 初始链接 `Projects/Alpha` → 外部 `renameSync Alpha.md→Beta.md` → 对 p001 合法 `add-project Beta`；立即普通 `query({})`（非 fresh）p002 issues 含 `project-unresolved`/Alpha，p001 同时显示 Alpha unresolved + Beta resolved；不再保留旧 warm 的 p002 无警告。
  2. 初始 p001 链接缺失的 `Delta` 显示 unresolved；外部新增 `Delta.md` + 对 p002 link Delta 后普通 query p001 unresolved 消失；外部删除 Delta + 对另一篇项目 patch 后普通 query p002 unresolved 重新出现（覆盖外部新增/删除两个方向）。

### 5.5 修复后新增测试与结果

- 新增 `tests/unit/l03-root-switch-safety.test.ts`（3 条，真实临时库，无 mock Host）：
  - 同一 workspace 动态 root A→B，A 第 1 页 cursor 在 B 下被 `ERR_VALIDATION` 拒绝、无旧条目；B 首屏只返回 B 两篇，B cursor 可继续分页；A cursor 在切前正常取到 a2；
  - 项目 rename + link 的 p002 未触碰诊断回归（上文 5.4-1）；
  - 外部项目新增/删除 + project patch 的未触碰诊断回归（5.4-2）。
- 单元定向（`.tmp/l03-fix/unit-final.log`）：**13 files / 134 passed**，含 `l03-root-switch-safety(3)`、`library-list-sync(10)`、`e03-save-performance(4)`、`e03-incremental-index(8)`、workspace 全套、D01–D03、library query/selection/properties/return-state。
- `typecheck -w @local/research-desk`：**通过**（`.tmp/l03-fix/typecheck-1.log`）；Biome 本轮修改实现/测试文件：**0 error**（`--diagnostic-level=error`）。
- 浏览器新回放 `.tmp/l03-fix/run-additions.txt`（3 条，真实 LibraryWorkspace DOM + mock RPC；临时 run/entry 副本验证后已从主树删除）：
  1. `L03fix: switching root then loading more...`：旧 root 已加载100行 → setVaultRoot → 点加载更多 → 先尝试旧 cursor，随后丢弃响应、reset 并 fresh 重载新 root，最终 rows=50（不是 append 成100）、滚动归0、显示切库提示、错误空。
  2. `L03fix: an in-flight old-root property save...`：p120 填旧库延迟保存标题 → `setUpdateDelay(1200)` → 保存（返回延迟）→ 切 root/刷新到新库，切后属性页仍为 `Fixture Paper 120`；旧 update 返回后断言仍为 `Fixture Paper 120`、无旧标题文本、query 次数不增加、errors 空（旧回包被忽略，新同 id 详情/草稿未被覆盖）。
  3. `L03fix: an in-flight old-root import...`：`setImportDelay(700)` 启动导入 → 切 root/刷新 → 等旧 `import.uploadFinish` 完成后断言 query 次数不增、新库 UI 无 `old-root.pdf`/旧导入成功通知、errors 空（旧 importBatch/files 未写回、未触发二次刷新）。
  - 为跑新回放在临时 entry 副本增加的最小测试 API：`state.updateDelayMs/importDelayMs` + `setUpdateDelay(ms)`/`setImportDelay(ms)`；已生成可直接应用的 `.tmp/l03-fix/entry-library-api.diff`（不包含对主 `entry-library.tsx`/`run.mjs` 的改动；主树仍保持未改）。临时 runner/entry 已删除。
  - 实测结果：`L03fix:` **3/3 passed**（`.tmp/l03-fix/browser-fix4.log`）；`L03:|library:`（旧 8 L03 + 12 既有 library/D02 + 1 L05b，含 temp entry 相同延迟 API）**21/21 passed**（`.tmp/l03-fix/browser-all.log`）。新增 3 条 + 既有 21 条共 24 条全部通过。

### 5.6 修复后残余（更新）

- **已关闭**：M1 旧回包污染新 root（在客户端 epoch 校验范围内）、M2 同连接旧 cursor 跨 root 返回旧条目/loadMore append、S1 resetLastPage 1/null、E03 project-adoption 旧 `project-unresolved` 诊断（下一次普通/fresh 会重建；hybrid 不落盘）。
- **仍保留**：
  - S2（`verifyDroppedLoadedSelection` 逐候选 `focusId+limit:1` 查询会创建 Host 快照/scope，候选≥8/32 时可能挤掉刚建 cursor/scope；O(k×N) 查询、未接管新 scope）本轮未改，属于 should-fix/性能与长期 page 生命周期；普通少量候选（现有测试 1 个）不影响验收，建议 Host 增加无副作用批量 focus verdict。
  - S3 部分已完成：root reset 现清 query/search/filter/sort/cursor、form/mutation/project/batch/import/busy/keys/drawer/narrow/tags（`createInitialUi`）；`loadMore` 已检测 root；残余只在 `didLibraryRootChange` 对路径别名/同 root 重建的不可识别（S5）。若产品要保留切库搜索/排序需调整 reset 明确策略。
  - S4 批量成功后仍只靠 `reloadLoadedRange` 刷新（未加本地合并）；刷新失败仍可能显示成功 report + 旧列表行，属 should-fix。
  - 旧 root 已发出的写请求/导入服务端仍可能在旧库完成（客户端不再污染新 root/不再触发刷新；无法撤回旧库副作用）；彻底取消需协议/Host 按请求 root/abort 支持。
  - Host 8-snapshot LRU/TTL 与 selectionScope TTL 仍为内存快照；本轮新增 snapshotRoots 删除随 LRU，无持久化快照。stale-cursor 单次重试逻辑未改，真实 ≤8 快照 eviction 仍未做真实压力浏览器回放（仅单测 root 拒绝 + 合成 stale 回放）。
  - `didLibraryRootChange` 路径字符串仍不识别 `\\?\`/UNC 正斜杠/大小写别名目录/同 root 重建/切 A→B→A 未观测（见 S5）；真实多 root 数据隔离仍主要由 Host 返回 root 字符串与根目录决定。
  - E03 projectGraphDirty 重建会让**下一次**普通/fresh 读取付出一次全库解析（仅项目外部变更/rename 触发，正常热保存仍不触发）；这是正确性优先的有界代价，未做逐论文增量重算诊断。
  - `paperAfterDeltas` tag normalization 仍仅依赖 UI builder 的 normalize（低风险），本轮只修了 resetLastPage。

**最终复核结论**：原 M1/M2 must-fix 已修复并有真实 browser/unit 证据（3 条新增回放 + 21 条既有全部通过）；S1 与 E03 项目诊断 must-fix 也已修复并验证。剩余 S2/S4/路径等价与旧库服务端副作用如实列为 should-fix/残余，不再阻塞 L03 root 切换主路径自动验收。
