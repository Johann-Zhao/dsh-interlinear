# E04 第九批旧败新成对照：E03 增量保存、T07 合并/取消/简报热缓存、L03-S4 批量本地落账（2026-12-27）

> **范围**：必做 E03、T07 确定性旧/新探针，另完成可选 L03-S4 真实浏览器对照。只新建本文件与 `.tmp/e04g/`；未改产品/测试/已有 docs，未提交，未调用真实模型。证据全部来自 `git archive` 干净归档，未使用其他代理当时可能改脏的工作区。
>
> **实际 commit**：运行开始 HEAD=`f38c44a`（docs，code `3ec1bef`）。归档：E03 旧 `38c1741`、T07 旧 `4965736^`=`ac5af3c`（相对 `38c1741` 只多上一轮 docs，同一产品代码）、第六批修复新 `4965736`；可选 L03-S4 新 `3ec1bef`（相对旧 `4965736` 还含中间各批，仅通过 `L03 S4:` 两条观察该功能）。所有旧/新探针均实际运行成功编译，没有把 API 不存在或编译失败当旧败。

## 1. 归档、构建、探针来源

| 角色 | 引用 | 完整 commit | zip SHA-256 | 文件数 |
|---|---|---|---|---:|
| E03 旧 | `38c1741` | `38c17418db353700f6ffb6297e19bfebfe96f469` | `07D8B26027D2BFDD126BA32A02D03A637675A25286338A09524095D66ACB22BE` | 347 |
| T07 旧 | `4965736^`=`ac5af3c` | `ac5af3c5c23dea368b188c156291ead3ae3dfda5` | `2B1DDB39CDB6ED25527894DA5DF934DD6F8FCB3E5ECB99622174EF3DB865E42B` | 348 |
| 修复新（E03/T07） | `4965736` | `49657366be067df1a9cb8f419d89a5f3f218e2f8` | `6DF0B71972518097F7A47934B9FA744C217AD4BE4C520058AC5E53D07359251C` | 356 |
| L03-S4 新 | `3ec1bef` | `3ec1bef760209e4ff319871f95d2ca4f04580195` | `A6FC9073F395223DB01D5B2670DD56E9E3F47689EAB70AA292D8E7D0682ACDCB` | 372 |

- zip 原件在 `.tmp/e04g/archives/`，完整记录 `.tmp/e04g/logs/archive-integrity.log`。
- 四侧各自独立 `npm ci --prefer-offline --no-audit --no-fund` 成功（均 `added 292 packages`），独立 `npm run build` exit 0；日志 `e03-old-npm-ci.log`/`t07-old-npm-ci.log`/`fix-new-npm-ci.log`/`l03-new-npm-ci.log` 及对应 `*-build.log`。build 产物：旧 38c/ac5 `index 487.3 KB, client 1099.3 KB, client.pdf 2762.0 KB`；496 `index 500.7 KB, client 1120.7 KB`；3ec `index 507.1 KB, client 1149.8 KB`。
- **E03/T07 探针**：新增相同文件到对应旧/新归档的临时 `tests/unit/`，旧/新各跑同一份；产品/原测试不改。哈希见 `.tmp/e04g/logs/probe-integrity.log`：
- `e04g-e03-probe.test.ts`（外部并发）最终 SHA-256 `7f44494ef8ce35c06cedf73e73bd28e813bc1af8fc1be39ea5852e610b7abef8`。
  - `e04g-t07-probes.test.ts`（T07 并发/隔离/取消/热缓存）最终 SHA-256 `be81af4d1e123168c97265b31e16efd82058aa299471a53531b8dd82b5f13c70`。
  - 另把 `4965736` 自带完整 `e03-save-performance.test.ts` 原样复制进旧归档（临时名 `e04g-e03-perf-upstream.test.ts`，SHA-256 `3739eec5…c1e0c2`）以核验 E03 的性能/项目扫描边界。
- **L03-S4 可选浏览器**：把 `3ec1bef` 的 `tests/browser` 整组复制到 `fix-new`（旧 496）临时资产，未改断言/mock/旧产品；两侧 `run.mjs=27c145423efa62382e951b110eb098b2b8510946ad4c171a4b9cecc28284d705`、`entry-workbench.tsx=9f0bdba7…8b41844`、`entry-library.tsx=0a20af17…91306547b`、`entry-bilingual.tsx=c4cd842a…eca8d2`、`README.md=50018f23…1f32c9e` 逐字节一致。归档内 bundled Chromium 161.0.8219.4、真实 React/PDF.js、mock RPC、合成 fixture；无真实模型/桌面/Obsidian/vault 用户数据。

## 2. E03：真实临时 vault 确定性探针

### 2.1 外部编辑并发（复用并核验审计探针）

```powershell
# 旧 e03-old / 新 fix-new 的 packages/research-desk 下分别
npx vitest run tests/unit/e04g-e03-probe.test.ts --reporter=verbose
```

两份日志 `logs/e03-old-probe.log`、`logs/e03-new-probe.log` 均 **2 passed**，exit 0：

| 用例 | 旧 `38c1741` | 新 `4965736` |
|---|---|---|
| control：无内部保存，`fresh:true` 检测外部改标题 | PASS `freshTitle="Externally renamed p002 with longer title"` | PASS 同 |
| check：外部改 p002 后保存 p000 阅读页，再普通/fresh query 读全库 | **也 PASS**：`savedPage=2, diskStillExternal=true, freshTitle=…longer title, p000LastPage=2` | PASS 同 |

**归因**：在这两个候选提交上，单次 `recordReadingPosition(p000)` 后的外部 B 标题陈旧/指纹固化缺陷**已不能复现**；旧归档代码已有“保存时验证其它文件指纹”的保护（先前审计基线更早），故按任务要求如实记 **未形成旧败新成**，不把历史旧缺陷或“缺 E03 新导出”包装成本轮旧败。

### 2.2 第五/六批 `e03-save-performance.test.ts` 原样在旧/新运行

```powershell
# 旧：e04g-e03-perf-upstream.test.ts；新：e03-save-performance.test.ts
npx vitest run tests/unit/<file> --reporter=verbose
```

日志 `logs/e03-old-perf-upstream.log`：旧 **2 passed / 2 failed**，exit 1；`logs/e03-new-perf-upstream.log`：新 **4 passed / 0 failed**，exit 0。日志通过 `vi.mock('node:fs')` 真实统计 stat/readdir/索引写并真实落盘，不是 mock 业务结果。

| 用例 | 旧 `38c1741` 实测 | 新 `4965736` 实测 | 归因 |
|---|---|---|---|
| 500 篇、连续 5 次保存的 I/O 上界与索引合并 | **FAIL**：`E03_HOT_SAVE_5 {"stat":5025,"readdir":10035,"indexWrites":5,"indexBytes":3078745,"parse":15}`；断言 `5025 < 150` 失败。每次内部保存仍全库 stat/readdir 并各写一次索引 | **PASS**：热保存 `{"stat":60,"readdir":5,"indexWrites":0,"indexBytes":0,"parse":20}`；弹窗等待后 `E03_INDEX_COALESCED {"writes":1,"bytes":615749}`，冷实例查询仍正确保留最终状态 | **真实旧败新成（性能/写放大）**：旧正确但全库扫描；新热路径局部指纹、100 ms 防抖合并索引一次 |
| 快速保存夹外部编辑不冻结其它陈旧笔记 | **PASS** | **PASS** | 两版均正确；回归护栏，不计旧败（与 §2.1 相符） |
| 项目链接 patch 只扫描 Projects、保留冲突/检测外部变化 | **FAIL**：`E03_PROJECT_PATCH {"parse":1004,"stat":2007,"readdir":2513}`；断言 `1004 < 10` 失败 | **PASS**：`{"parse":6,"stat":13,"readdir":2}` | **真实旧败新成（扫描范围）**：旧对 500 篇全库 parse 千次；新只碰项目与目标 |
| 根切换隔离、损坏索引恢复、原子写失败不损坏 | **PASS** | **PASS** | 两版均过，不计旧败 |

**E03 结论**：旧败新成由**热保存 I/O 上界、项目 patch 扫描范围**直接成立（旧有实际数千次 stat/readdir/千次解析与重复整索引写，新有界并合并）；**不是**单次外部编辑后陈旧 B 的数据正确性失败——该项旧/新都通过。旧版没有 `status:conflict` 等功能缺失不计缺陷；探针调用两侧都存在的真实 workspace API 与同结构基线。

## 3. T07：Provider 合并、取消隔离、Brief 热缓存

```powershell
# 旧 t07-old / 新 fix-new 的 packages/research-desk 下分别
npx vitest run tests/unit/e04g-t07-probes.test.ts --reporter=verbose
```

旧 `logs/t07-old-probe.log`：**1 passed / 4 failed**，exit 1；新 `logs/t07-new-probe.log`：**5 passed / 0 failed**，exit 0。真实 temp vault/真实 `translateInlineAttempt`/`preparePaperBrief`/`loadCachedPaperBrief`，provider 为可控内存 `LlmTextPort`；未调用网络/真实模型。

| 探针 | 旧 `ac5af3c`（产品同 38c）实测 | 新 `4965736` 实测 | 判定 |
|---|---|---|---|
| 相同上下文并发两次 `translateInlineAttempt` | **PASS**：`providerCalls:1`, totalCallsAfter1, first/second units 2；`firstCached:false, secondCached:true` | **PASS**：providerCalls1, units2/2；`firstCached:false, secondCached:false` | **两版均合并为一次 provider，不形成旧败**。旧已有较早已实现 inline coalescing；不能声称旧 provider 调用数更多 |
| 两个不同 `LlmTextPort` 实例、相同 context/page/model/text | **FAIL**：`firstCalls:1, secondCalls:0`；最终 `firstZh="甲译文", secondZh="甲译文"`——旧把第二调用错合到第一端口，第二端口完全没被调用且返回第一端口结果 | **PASS**：`firstCalls:1, secondCalls:1`；`firstZh="甲译文", secondZh="乙译文"`，端口严格隔离 | **真实旧败新成**：旧共享键缺少 provider 身份；新以 `WeakMap<LlmTextPort>` 隔离。并非“旧无共享所以无 bug”，实测旧确实错误跨端口共享 |
| 两个 waiter 共享进行中调用，取消 first | **FAIL**：`starts:1, providerSignalsAborted:[true,false], firstStatus:rejected(ERR_MODEL_TIMEOUT), secondSettled:false, secondStatus:fulfilled`；取消一个 waiter 时旧立刻把共享 provider signal 标为 aborted，虽然第二 waiter 尚未完成 | **PASS**：`starts:1, providerSignalsAborted:[false]`；first rejected 后 second 仍 pending，provider 保持 active，最后 resolve 时第二 fulfilled units2 | **真实旧败新成**：旧错把单 waiter 取消转成共享 provider abort；新仅 detach 该 waiter |
| 两 waiter 全取消后重试 | 日志 `starts:1, afterFirstSignals:[true,false], afterBothCount:2, afterBothSignals:[true,true], one/two rejected, callsAfterRetryStart:3, retryUnits:2`：第一次取消即 abort，随后共享批次出现第 2 个 provider call，重试又增到 3；断言 `afterFirstSignals=[false]` 失败 | **PASS**：`starts:1, afterFirstSignals:[false], afterBothCount:1, afterBothSignals:[true]`，两 waiter rejected，重试 `callsAfterRetryStart:2`，`retryUnits:2` | **真实旧败新成**：旧提前 abort 共享调用且取消序列引起额外调用；新最后 waiter 才 abort，清理后重试只新发一次 |
| Brief 温缓存后热命中：已解析 `document` 交 `loadCachedPaperBrief` 与 `preparePaperBrief`，计数 reader | **FAIL**：`loadedDomain=机器人学习, preparedDomain=机器人学习, afterLoad:{reads:1,identifies:0}, afterPrepare:{reads:2,identifies:0}, warmCalls:1, hotModelCalls:0`。旧热命中仍每次全文 `readText`，共两次 | **PASS**：相同 domain，`afterLoad:{reads:0,identifies:0}, afterPrepare:{reads:0,identifies:0}, warmCalls:1, hotModelCalls:0`，`contentKeyPrefix=e04g-parse-v1:0b2014631c` | **真实旧败新成（热路径 I/O）**：旧预热一次模型后热命中不调模型但全文重读；新用内容绑定 digest/identity 零 read/identify/model。不是拿旧版无该导出当失败，两侧同一真实 API 都返回了有效 brief |

**T07 结论**：旧版**并非完全没有合并**：相同 inline attempt 已共享一次 provider，本项两版均过；真正的旧败新成是**跨 `LlmTextPort` 错共享、取消一个 waiter 误 abort 共享 provider/余下调用、brief 热命中重读全文**。新五条全部通过，覆盖隔离、单取消、最后取消+重试、热缓存零工作。

## 4. 可选 L03-S4：真实浏览器批量本地落账/刷新失败

- 旧归档 `fix-new`（产品 `4965736`）临时使用 `3ec1bef` 测试资产；新 `l03-new` 原样。命令 `$env:RD_BROWSER_FILTER='L03 S4:'`, `npm run test:browser`，两侧注册 **102**，匹配 **2/102**。
- 旧日志 `.tmp/e04g/logs/l03-old-s4-browser.log`：**1 passed / 1 failed**，exit 1；新 `l03-new-s4-browser.log`：**2 passed / 0 failed**，exit 0。

| 用例 | 旧 `4965736` | 新 `3ec1bef` | 判定 |
|---|---|---|---|
| `batch success paints only saved/unchanged rows before reload, keeps conflict/failed untouched, draft/report, and survives failed refresh` | **FAIL** 等待 `S4 accepted rows/detail updated locally amid visible report, conflict/failed untouched, draft kept, then failed reload preserved all` 超时 10000 ms。官方旧失败文本 `.tmp/e04g/logs/l03-old-s4-artifacts/l03-s4-batch-reload-failure.txt`：刷新失败横幅“读取论文库失败：模拟论文库读取失败（仍显示上次成功读取的内容）”与批量报告均出现（成功1/未改动1/冲突1/失败1，Fixture Paper 120 已标为已读、118 原本已读、119 冲突、117 ERR_WRITE）；但工作清单四行仍显示“待读”，旧没有在 reload 前/失败后本地落账已接受项 | **PASS** 845 ms | **直接旧败新成**：旧“刷新失败仍显示上次成功读取内容”把已成功/未改动的行保留为旧状态，单看报告与列表自相矛盾；新先只本地落账 saved/unchanged，保留冲突/失败和草稿，失败刷新后 accepted 状态仍在，后续恢复 |
| `shared tag batch locally updates accepted rows while delayed reload is pending, then authoritative refresh keeps report/tag` | **PASS** 3732 ms | **PASS** 3425 ms | 两版均过，回归护栏，**不计旧败**；旧版对共享标签延迟刷新这一路径已本地更新，不能概括为所有批量旧版都不落账 |

**L03-S4 结论**：仅首条形成旧败新成，第二条旧也通过；候选提交跨度 `4965736→3ec1bef` 含中间批次其它产品改动，此两条只归因该 S4 行为。旧侧测试资产统一未改断言/mock/旧产品源码；浏览器是 mock RPC/真实 React，不是真实 Obsidian。

## 5. E04 覆盖更新与边界

- **P0**：前轮 E01 自动阶段证据后，按每项至少一条旧败新成或 T02 完成口径 8 项已有记录；本轮不改 P0 结论/不补 D03 真实 600 ms 进度、E01 仅旧缺遥测、R01 仍 4/5 等限制。
- **P1 E03**：本轮取得**热保存 I/O 上界/索引合并、项目 patch 扫描范围**两条真实旧败新成；单次外部编辑后 B 标题正确性与快速保存耐久、根隔离旧/新均通过，不能包装成旧数据错误。E03 热路径为旧数千 I/O/重复索引写 vs 新有界/合并；仍未测真实 Obsidian 文件监听/桌面并发/真实整库。
- **P1 T07**：本轮旧败新成成立范围是**端口隔离、取消隔离、最后取消+重试清理、brief 热缓存零读取**；相同 inline 并发合并在旧也通过。未由此宣称所有 provider 调用点均合并；`LlmTextPort` 为确定性 fake，未测真实模型限流/慢流/网络中断。
- **P1 L03-S4**：新增首条真实浏览器旧败新成（旧刷新失败列表仍“待读”而报告已成功/未改动）；第二共享标签路径旧过。含后续 `3ec1bef` 的其它批次不在本可选对照评价范围。
- **E04 整体仍部分完成**：真实 DSH 桌面/DPR/重载、真实 Obsidian 多进程并发、真实模型/网络故障仍缺；此前 D03 子场景、R04 旧性能探针缺失、T09 旧过等记录不因本轮改变。P1 有新增旧败不等于 E04 整体验收闭环。

## 6. 保留材料（`.tmp/e04g/`）

- `archives/{e03-old,t07-old,fix-new,l03-new}.zip` 与对应解压归档；`logs/archive-integrity.log`、四份 npm-ci/build 日志。
- E03：`logs/e03-old-probe.log`、`e03-new-probe.log`（旧/新外部编辑并发探针均过）；`logs/e03-old-perf-upstream.log`（旧 2 fail/2 pass）、`e03-new-perf-upstream.log`（新 4 pass）；探针源 `probes/e04g-e03-probe.test.ts` 及各归档临时副本。
- T07：`logs/t07-old-probe.log`（1 pass/4 fail）、`t07-new-probe.log`（5 pass）；探针源 `probes/e04g-t07-probes.test.ts` 及副本；`logs/probe-integrity.log`。
- L03-S4：`logs/l03-old-s4-browser.log`、`l03-new-s4-browser.log`、`logs/l03-harness-integrity.log`、`logs/l03-old-s4-artifacts/l03-s4-batch-reload-failure.png/.txt`。
- 所有临时 vault 在 `/tmp` 系统临时目录创建并清理；日志仅含合成 fixture/探针数据/断言，无凭据或真实用户文件。
