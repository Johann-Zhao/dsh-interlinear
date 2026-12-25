# 第三批定向复审（M1–M6 recheck）

时间：2026-12-25 20:10（Asia/Shanghai）。基线：`43d39bd` + 当前未提交工作树（M1–M6 修复后）；仅读取主树，在全新副本 `.tmp/review-wave3/recheck` 追加探针、运行单测/浏览器回放；未修改主工作区产品、测试、docs，未提交。前次报告：`.tmp/audit/review-wave3.md`。

## 0. 结论表

| 原 must-fix | 复审状态 | 结论摘要 |
|---|---|---|
| M1 D01 no-intent manual/draft save | **resolved** | 普通 manual save 无 intent 直接 `ERR_VALIDATION`（service 与 RPC 双路径）；有效 intent 正常流程/覆盖二次冲突/草稿仍通过。只剩非 override 文案仍称“覆盖确认…”，属文案 should-fix。 |
| M2 D03 库快捷/重置/批量缺显式基线 + 共享 remembered 污染 | **resolved** | `observedState/rememberedState` 已完全删除；`set-status` 缺 `expectedStatus` 或 `expectedLastPage` 抛 `ERR_VALIDATION`；旧 A 基线在 B fresh 后冲突/无基线拒绝且不改盘；库快捷、确认重置、批量逐项均发送显式基线（真实 LibraryWorkspace 浏览器回放通过）。 |
| M3 D03 进度防抖重叠/冲突旧基线 | **resolved**（核心场景） | 进度改为单飞循环，页面/基线在实际发送时读取，成功用返回 detail 更新 refs，冲突后刷新 meta/lastPage 并停止自动重试；1300ms 延迟下 page2 在途→滚 page3，最终仅两请求且 page3 用刷新后的基线保存。残余：返回按钮仍走独立 RPC，不经过单飞队列（非本次原场景，建议后续收敛）。 |
| M4 T01 repair 后假失败/halt | **resolved** | 原探针 A 实测 `phase:'complete', translated:2/2, error:undefined, refreshError:undefined`；repair 正常拒绝、repair throw、移除后清理、当前真实失败仍可报错均通过（12 条 source-guard 单测）。 |
| M5 T01 旧源文回包污染新文本 | **resolved** | 原探针 B 不再写入任何旧译文（旧 mock 恒定返回旧文时 `zh:{}`，不再把旧译挂新文本）；动态第二响应返回新译文的探针/新单测实测 `zh:{b1:'新译文 b1'}, phase:'complete'`；attempt/throw/repair/pending/merge 各分支共 12 条通过。 |
| M6 D01 rebind 浏览器回放不稳定 | **resolved** | 测试先等 paper-a page2 `paper.page` ready 且无 pending 才旋转；首次触发预期卸载改用 `dispatchEvent('click')`，第二次本地拒稿仍用普通 click。复本独立单跑 3/3 通过（约1.63–1.67s/次）；D01|T01|T05 合集 9/9 通过。 |

**总体：6 项 must-fix 全部 resolved；未发现需要阻塞提交的新回归。建议 D01、D03、T01 可按本批自动验收完成计（限定于已测范围；T05 仍按前报告记部分完成）。**

---

## 1. 分项证据

### M1 — resolved
- 代码：`host/index.ts:1478-1479` `commitSummaryDraft` 无条件要求 `writeIntent` 有效；`:1582-1583` `saveSummaryEdit` 无条件要求 `writeIntent` 有效；`:1586-1598` 校验 paperId/root/documentKey/sourceFingerprint/baseSignature；Host RPC `summary.saveEdit`/`commitDraft` 仍只透传可选 parser 结果，由 service fail closed。
- 独立探针（`.tmp/review-wave3/recheck/tests/unit/d01-d03-data-protection.test.ts` 末尾 `audit recheck probes`）：
  - **M1a（直接 gateway）**：无 `writeIntent` 调 `gateway.saveSummaryEdit(PAPER_ID,'A_MANUAL_DRAFT_FROM_OTHER_PAPER', initial.signature,false,key)` → 抛 `ERR_VALIDATION`，note 字节与初始完全一致，未含草稿文本。
  - **M1b（真实 RPC）**：`summary.saveEdit {id,markdown,baseSignature,override:false,documentKey}` 无 intent → `{ok:false,error:{code:'ERR_VALIDATION', message:'覆盖确认缺少或携带无效的写入基线，本次没有写入。'}}`，note 未改。
- 回归：更新后的 `d01-d03-data-protection.test.ts`（12 tests = 原 7 条 + 本次复审 5 条探针）全部过；`d04-document-chain` 4/4、`legacy-exit` 等全过。有效 intent 的正常 manual save、AI draft commit、外部改写后二次 conflict→fresh token 覆盖由原用例验证；新客户端正常路径在 `summary.get/draft` 必得 intent（`getSummary` 捕获 `ERR_DOCUMENT_CHANGED` 仅旧无 key 客户端才回无 intent fallback；新客户端总传 key，旧 Host 兼容方向不受新 Host 强制影响）。
- 小残余（不阻塞）：非 override 普通保存缺 intent 的错误文案仍写“覆盖确认…”，容易误导；建议改为“缺少有效写入基线”。属文案 should-fix。

### M2 — resolved
- 代码：`host/vault/workspace.ts` 中 `observedState`/`rememberState`/`rememberedState` 已无引用（复本 `rg` 为空）；`:1381-1392` 对每个 `set-status` delta 强制 `delta.expectedStatus !== undefined` 且自有 `expectedLastPage` 属性，否则 `ERR_VALIDATION`（RPC parser `host/rpc.ts:314-350` 也校验）；`recordReadingPosition` `:1651+` 必填状态+页码基线。客户端 `library/properties.ts` 的 `quickStatusDelta/planStatusChange/planPropertySave/batchDeltasFor` 均要求 `StatusBaseline`，`library-workspace.ts` 的 quick/reset/confirmFormReset/batch 提交带显式 expected。
- 独立探针：
  - **M2a**：A `detail` 观察 `在读/2` → 外部改 `已读/[orig,external]` → B `query({fresh:true})` → A 发旧协议 `{op:'set-status',status:'在读'}`（无 expected）→ 抛 `ERR_VALIDATION`，note 保持外部内容（不再 `saved`）。
  - **M2b**：同场景 A 带显式旧基线 `{expectedStatus:'在读',expectedLastPage:2}` → `status:'conflict'`，note 字节不变。
  - **M2c**：匹配基线 `{在读,2}` 的 `add-tag + set-status 已读` → `status:'saved', detail.status:'已读', lastPage:2`，`fresh-tag` 写入，tags 原子保留。
- 真实 UI：新浏览器回放 `D03: library quick status, reset and batch send each paper explicit observed baselines` 通过；断言 p120 快捷已读、p119 重置待读、p118/p117/p116 批量各自携带对应的 `{expectedStatus, expectedLastPage}`，且失败/无基线不再回退共享内存。旧 `workspace.test.ts`/`library-workspace-properties.test.ts` 全部通过。
- 残余（非阻塞，原有）：库 `applyDeltaToPaper` 冲突时只更新 focused `target.detail`/notice，不自动重载 `target.items` 行；对旧行再次快捷操作可能再次冲突。浏览器新增用例覆盖成功基线与库内无冲突，未覆盖冲突后行刷新；不影响本次 M2 服务端/新请求基线闭环。

### M3 — resolved（核心 must-fix）
- 代码：`client/index.tsx` `progressSaveRef` 单飞循环 `runProgressQueue`（`:1535+`）；每次实际发送读取 `currentPageRef/noteMetaRef/noteLastPageRef`，首次/后续成功用 Host 返回 `{detail}` 更新 tags/status/lastPage refs；`queue.pending` 继续发送最新页；冲突清 timer、`queue.pending=false`、重新 `note.meta.get + lastPage.get` 更新 refs并停止自动重试；`saveNoteMeta` 成功后同样更新 refs 并按当前页重排 pending 进度。Host `setLastPage` 返回 `{status:'saved',page,detail}`（`host/index.ts:1651+`），`shared/rpc.ts` 类型同步。
- 真实浏览器（1300ms `paper.lastPage.set` 延迟）：
  - `D03: overlapping progress saves are single-flight and send only the latest page with the refreshed baseline` → PASS。断言 page2 首次在途基线 `expectedStatus:'在读', expectedLastPage:1`；page3 到达 900ms 后仍仅 1 个 RPC；page2 settle 后自动发 page3，两个请求总数为 2，第二个 `expectedStatus:'在读', expectedLastPage:2` 且 `ok:true`，最终 `meta.lastPage=3,status=在读`、无 errors。
  - `D03: a progress conflict refreshes status/page baselines, stops automatic retry, and the next explicit page uses the external baseline` → PASS。外部改 `已读/1` 后旧进度冲突可见；刷新后无自动重试；随后显式滚到 page3 使用 `expectedStatus:'已读', expectedLastPage:1` 成功，最终 meta `已读/3` 且保留 external tag。
- 单测 `d01-d03-data-protection`（含我们探针）12/12、`reading-progress-status` 2/2、`e03` 8/8、`d04` 4/4 均通过。原探针 A/B 不影响进度正文。
- 残余 should-fix（前次未列为 must-fix 的相邻路径，非新回归）：阅读器“返回”按钮 `client/index.tsx:5234+` 仍直接发独立 `paper.lastPage.set`，不经过 `progressSaveRef` 单飞队列；若用户点击返回时正有延迟的自动进度 RPC 在途，两者可能竞态产生一次“页码未保存”提示，等自动请求 settle 后再点一次可离开。不必阻塞本批，但建议将返回路径也纳入同一队列/等待在途完成。另 `runProgressQueue` 非冲突异常分支未消费可能已置位的 `queue.pending`，网络异常时可能需下一次滚动补写（低概率，建议顺手检查）。

### M4 — resolved
- 代码：`page-session.ts` 增加 `isCurrentSource/isCurrentMissing/acceptedFor/failedFor`、`currentState` 只纳入当前 units 的 accepted/failed；`mergeAcceptedResponse` 接收 `options.current` 按 id+text 过滤 units/missing/pending；`runLoop` repair 前、repair 后和 repair catch 后均重算 `missing = missing.filter(isCurrentMissing)`；attempt catch 仅对 `failedNow = batch.filter(isCurrentSource)` 标失败；`setUnits` 清理 removed/rewritten 的 zh/failed 并 `settleResolvedFailure`（保留 refreshError 语义）；repair token 恢复/失活路径也同步 `current` 过滤。
- 独立原探针（`review-probe.test.ts` probe A：fallback `[a,b,c]`，a/b 通过，c 进 repair 后 `setUnits([a,b])`，repair 返回 c missing/rejected）→ 实测 `{phase:'complete', translated:2, total:2, pending:0, failed:0, error:undefined, refreshError:undefined}`；与修复前 `error:'数字行仍缺失'` 对比通过。
- 新 `bilingual-session-source-guards.test.ts` 12/12 通过，涵盖：probe A、repair throw、真实当前 repair rejection/异常仍可见并可重试、失败块被晚图形移除后 reconcile、同 id 改写后清失败并自动请求新文本。
- 新 T01 浏览器三项仍 3/3 通过（合成两表 4 批、fallback 晚图形隐藏不重复请求、deactivate/unmount 清 timer）；无回归。

### M5 — resolved
- 独立原探针（probe B：旧响应挂起，`b1` OLD→NEW，再返回旧译文）→ 修复后实测 `zh:{}`（不再出现 `译文 b1` 污染 NEW SOURCE TEXT）。旧探针的 mock 对后续请求恒返回旧响应，所以最终 `waitingRetry` 且未接受旧译文是合理结果；不再错译完成。
- 新 guard 单测中动态第二请求返回新译文：`requestedTexts=[['OLD SOURCE TEXT'],['NEW SOURCE TEXT']]`，最终 `{phase:'complete', translated:1,total:1,zh:{b1:'新译文 b1'}}`，无 error/failed。其余用例：旧 cached/partial 响应含 pending/missing、旧请求 reject、旧 repair reply、暂停 repair token 不恢复旧文本、`mergeAcceptedResponse` 旧 units/missing 过滤全部通过；共 12/12。
- 残余低风险：`ingestState` 仍按当前 unit.text 记录 zh，但调用方 merge/failure 均先按当前 id+text 过滤，无新问题；无额外阻塞。

### M6 — resolved
- 测试改动合理性：`tests/browser/run.mjs:5097-5114` 在打开面板后先等 `paper.page`（id paper-a）全部 settled 且 page2 成功（timeout 15s），再编辑/旋转，消除后台 page2 用旧 key 抢先卸载的竞态；`:5118-5127` 第一次保存会按产品设计触发 `ERR_DOCUMENT_CHANGED` 卸载整个阅读器，因此用 `dispatchEvent('click')` 避免 Playwright 对预期卸载反复 actionability 等待；`:5155-5174` 重新打开→恢复旧稿→普通 click 保存是本地拦截（不卸载），保持普通用户点击路径验证。测试没有改产品返回库/卸载行为，也没有放宽断言（仍断言 note 未写、重开摘要为初始、恢复旧稿文本、二次保存零请求/仅1条 saveEdit）。
- 复本运行：
  - `RD_BROWSER_FILTER='rebind rejects'` 独立运行 **3/3 PASS**（耗时约 1635–1674ms），`NODE_EXIT=0`；
  - `RD_BROWSER_FILTER='D01|T01|T05'` **9/9 PASS**；
  - 新 D03 三条（单飞/冲突刷新/库基线）**3/3 PASS**。
  - 注：`run.mjs` 按设计在 filter 只跑子集时仍保留临时 runDir 日志（`Artifacts kept`），但测试通过时 `NODE_EXIT=0`，非失败。

---

## 2. 复本验证汇总

- 工作目录：`.tmp/review-wave3/recheck`（当前工作树副本，含新增 `bilingual-session-source-guards.test.ts` 等；探针仅加在复本 `tests/unit/review-probe.test.ts` 与 `d01-d03-data-protection.test.ts` 末尾）。
- 单测（vitest）：
  - `review-probe.test.ts` 2/2（原 M4/M5 探针）
  - `bilingual-session-source-guards.test.ts` 12/12
  - `d01-d03-data-protection.test.ts` 12/12（原 7 新测试 + 5 复审探针）
  - 其余：`bilingual-media-fallback` 11/11、`bilingual-table-continuation` 3/3、`reading-progress-status` 2/2、`workspace` 10/10、`rpc` 24/24、`library-workspace-properties` 19/19、`d04-document-chain` 4/4、`e03-incremental-index` 8/8；**10 files / 105 tests passed**。
- 浏览器（bundled Chromium 161）：
  - D03 新三条 3/3 PASS（单飞 page3、冲突刷新基线、库导入/快捷/重置/批量显式基线）；
  - D01|T01|T05 9/9 PASS；
  - rebind 单跑 3/3 PASS（另主代理自报连续 8/8，本复审未依赖该数据）。
- 默认全量 46 条浏览器未在复本重跑全部（超出本次定向范围）；上述覆盖全部 D01/T01/T05 及新增 D03 用例，其余旧浏览器用例主代理自报通过。

## 3. 新回归 / 后续建议（均非阻塞本批）

1. **M1 文案**：非 override 普通保存缺 writeIntent 返回“覆盖确认缺少…”，建议改为通用“缺少有效写入基线”，否则正常首次保存的旧调用者会误以为在覆盖。功能正确拒绝，不阻塞。
2. **M3 返回按钮单飞**：`client/index.tsx:5234+` 返回直接 RPC；与在途自动进度保存并发时可能一次冲突提示，再点返回可恢复。建议纳入 `runProgressQueue` 或先等 in-flight 结束；非本批 must-fix 场景。
3. **M2 库冲突后行刷新**：`applyDeltaToPaper` 冲突时只更新 focused detail/notice，不重载 `target.items`；反复对旧行快捷操作可能重复冲突。可后续在冲突后 `reloadLoadedRange`，不阻塞。
4. **T05 仍未变**：无本次修复改变；仍缺真实 K1/Fast-RUA 样本逐行验收与启发式误关联验证，继续记部分完成。T01 自动验收现在可按组件级合成 PDF 模型范围计完成，但真实 Fast-RUA 提取样本的验收边界仍应保留在文档/残余中。

## 4. 最终验收建议（更新版）

- **D01：建议按自动验收完成计**（M1、M6 resolved；5 条 D01 浏览器 + D04/D01 单测通过）。
- **D03：建议按自动验收完成计**（M2、M3 resolved；新增 3 条真实 UI 回放 + 相关单测通过；保留返回按钮/库冲突刷新两条非阻塞残余）。
- **T01：建议按自动验收完成计**（M4、M5 resolved；12 条 source-guard 单测 + 3 条 MirrorPage 回放通过；保留合成模型/真实样本范围说明及 fallback 折中）。
- **T05：仍部分完成**（前报告 S4 不变）。
