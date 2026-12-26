# E04 第四批旧版失败 / 新版通过对照：D02 选择作用域与批量写入（2026-12-25 批次）

> **范围**：补 D02 的旧版失败、新版通过证据；可选 R03/R06 本轮未展开，重点只做 D02。只新建本文件与 `.tmp/e04d/`（归档、日志、诊断、探针、补丁），未修改现有产品/测试/已有 docs，未提交，未调用真实模型。
>
> **日期**：文件名沿用任务指定的 `2026-12-25`；归档导出与运行发生在本机当前日期 2026-12-26。
>
> **提交解析**：`git rev-parse f1e202e^` 实际为 **`4e2743877bd80ed1dedbd7ff9810e650ff6c30ed`**（与任务给出的 `4e27438` 一致），新侧为 `f1e202e1a2b20206d877924252d2ad3c89fc336a`。运行开始时 HEAD 为 docs 提交 `815a8bc`（其父为 `f1e202e`）。两侧均用 `git archive` 从提交对象导出，不读取当时可能被其他代理改脏的工作区源码。

## 1. 结论

- **D02 旧败新成成立**：真实浏览器旧侧 **0 passed / 10 failed**（exit 1），新侧 **10 passed / 0 failed**（exit 0）；其中 **D02-2、D02-7 是直接的旧行为缺陷**（旧客户端逐篇写已移出筛选范围的论文；旧 Host 无 scope 时旧客户端不 fail-closed 而继续写），其余浏览器旧失败有不同归因，见 §3，**不把 10/10 一律包装成旧败新成**。
- 独立真实临时 vault / Host 探针 **4/4 旧败新成**：旧无 scope 协议接受越出筛选范围、跨 view、同 view 失效 token、过期 token 的逐篇写入；新带 token 的 batch 分别以 `ERR_SELECTION_INVALID` / `ERR_SELECTION_STALE` 零写拒绝（§4）。
- **重要边界**：新 Host 仍保留旧单篇 `paper.properties.update` 的兼容入口；探针 D02-A 实测新 Host 上该旧入口仍可写筛选范围外的一篇。因此 D02 强制的是**新客户端/带数量范围的 batch 路径 fail-closed**，不是封禁所有 legacy 直接 RPC 调用。这一残余兼容面不隐藏。
- **E04 P0 覆盖**：D02 取得旧败新成证据后，P0 中**仅 E01 仍缺旧败新成对照**；D03 仍是部分（前轮真实进度探针旧版零写通过），T01/D01 见第三批文档，T03 仅子缺陷，R01 为 4/5。E04 仍部分完成：真实模型、Obsidian 多进程并发、桌面重载等边界未验。

## 2. 干净归档、构建与测试资产

| 角色 | 引用 | 完整 commit | zip SHA-256 | 归档文件数 | 目录 |
|---|---|---|---|---:|---|
| 旧 | `f1e202e^` | `4e2743877bd80ed1dedbd7ff9810e650ff6c30ed` | `65EC69841D96642974A04E06D4598991E6A4AB65DAE7BCAD2909668418BCF6ED` | 328 | `.tmp/e04d/old-4e27438/` |
| 新 | `f1e202e` | `f1e202e1a2b20206d877924252d2ad3c89fc336a` | `06B945F95B9F8C6583BE7488B6F264FD0E620376B7C1C7E6177A39F86C393EB1` | 331 | `.tmp/e04d/new-f1e202e/` |

- zip 在 `.tmp/e04d/archives/`；提交/文件数/哈希见 `.tmp/e04d/logs/archive-integrity.log`。
- 两侧独立 `npm ci --prefer-offline --no-audit --no-fund`：旧 `added 292 packages in 13s`、新 `... in 10s`，均成功（`old-npm-ci.log`、`new-npm-ci.log`）。
- 两侧独立在归档根执行 `npm run build`，exit 0（`old-build.log`、`new-build.log`）：
  - 旧：`lib/index.js 455.9 KB, lib/client.js 1063.5 KB, lib/client.pdf.js 2762.0 KB`。
  - 新：`lib/index.js 472.3 KB, lib/client.js 1093.6 KB, lib/client.pdf.js 2762.0 KB`。
- `f1e202e` 相对父提交改动 23 文件、5597 insertions：含 D02 的 `host/rpc.ts`、`host/vault/workspace.ts`、`shared/{errors,rpc,workspace}.ts`、`client/{index,library-workspace,library/*}.tsx/ts`，以及同提交的 R03/R06 阅读器/浮层改动；本报告只评价 D02 场景。
- **测试资产统一**：把 `f1e202e` 的 `tests/browser/{run.mjs,entry-library.tsx,entry-workbench.tsx,entry-bilingual.tsx,README.md}` 整组原样复制进旧归档，未修改任何测试体、断言、mock 或旧产品源码；原生注册 **61 条**。两侧 harness 已原生支持 `RD_BROWSER_FILTER`，不需要筛选补丁。两侧 5 文件逐字节一致（`logs/harness-integrity.log`）；关键哈希：
  - `run.mjs=f09b40971554a0c4e21a4b860d7fadcd79294049a303db0b540d771ef35c0593`
  - `entry-library.tsx=c1a31eecec12c7591ea088a1f56ffc9eecff10670a00d5159b836546c6f60cd7`
  - `entry-workbench.tsx=97cbf19c5a5bf8b2d7ee3db4adb7137cd7fb131083066ec7fb5fd0553d06e3e0`
  - `entry-bilingual.tsx=c8818f69f6eb49f2470c04fbf9ba712de9c14ff7415c1b7fe5e5b4d9fbcfd546`
  - `README.md=0542f141a4ab43ad7386818e430ba3768a14526a52a31a16ebd6a048ddb34327`
- 浏览器：归档内 bundled Chromium `161.0.8219.4`、真实 React 18、mock RPC；fixture 为同一合成 2 页 / 4730 字节 PDF，`sha256=e05979c1197dd0e8…`；未设置 `RD_BROWSER_CHANNEL`，无真实模型/网络/vault。

## 3. 真实浏览器运行与逐条归因

### 3.1 命令与总结果

```powershell
# 分别在 old-4e27438 / new-f1e202e 的 packages/research-desk 下执行
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'D02-|D03: library'
npm run test:browser
```

- 两侧 `[setup] tests: 61`；`[filter] RD_BROWSER_FILTER="D02-|D03: library": 10/61 tests`：D02-1～D02-9 九条 + `D03: library quick status, reset and batch send…` 一条。
- 旧 `logs/old-d02-browser.log`：**0 passed / 10 failed**，exit 1（这 10 条全失败）。
- 新 `logs/new-d02-browser.log`：**10 passed / 0 failed**，exit 0；用时：D03 library 786、D02-1 535、D02-7 403、D02-6 692、D02-2 405、D02-3 438、D02-4 1448、D02-5 650、D02-8 1009、D02-9 2515 ms。

### 3.2 旧版只读诊断怎么做的

浏览器官方旧日志仅给超时/定位失败，无法单独判断是否真的写盘。因此在旧归档临时 `tests/browser/run.mjs` 的 `withPage` catch 内追加只读诊断：保存 `window.__RD_LIB_TEST__.snapshot()`（RPC logs、queryCalls、batchCalls、itemWrites、paperStates 等）、所有 `data-rd-batch*` 属性、按钮/输入控件及页面文本为 `*.diagnostic.json`；不改断言、mock、entry、产品源码。重跑同一过滤得到 `logs/old-d02-diagnostic.log`，仍 **0 passed / 10 failed**；10 份诊断 JSON（及文本）在 `.tmp/e04d/logs/old-diagnostics/`。官方旧运行完整截图/文本另保留于 `.tmp/e04d/logs/old-browser-artifacts/`（20 个文件）。

诊断改动保存在 `.tmp/e04d/patches/old-diagnostic-adaptation.diff`（原 harness 备份 `patches/old-run.original.mjs`）；诊断后已恢复旧 `run.mjs`，与新版 SHA-256 同为 `f09b4097…5c0593`。正式 `old-d02-browser.log` 来自未插桩资产。

**诊断共同事实（10 条旧失败均如此）**：`batchAttrs:[]`、`snapshot.batchCalls:[]`、`snapshot.lastBatchResult:null`。旧客户端没有新版的 `data-rd-batch-selection` 已选披露/新报告 UI，也没有 `paper.properties.batch`；它走旧的批量实现：对选中的 id 循环调用单篇 `paper.properties.update`（旧 `src/client/library-workspace.ts:1407-1488` 的 `runBatch`），`snapshot.updateCalls`/logs 记录这些实际 RPC。旧 UI 按钮是“取消选择”“将所选全部标为已读”，完成提示是“批量完成：N 篇已处理”。因此必须区分“旧真实越界/未 fail-closed 写入”与“新测试等新 UI/新 batch 专用观测点而停止”。

### 3.3 逐条结果与判定

| # | 用例 | 旧 `4e27438` 原始失败与只读诊断实测 | 新 `f1e202e` | 旧败新成判定 |
|---:|---|---|---|---|
| 1 | `D03: library quick status, reset and batch send each paper explicit observed baselines` | **FAIL** `Timed out after 8000 ms waiting for D03 library batch finished with per-item baselines`。旧实际做 5 次单篇 `paper.properties.update`（p120 quick 已读、p119 reset 待读、p118/p117/p116 三篇标记），每次带各自的 `expectedStatus/expectedLastPage`；p120/p117/p118/p116 变已读、p119 重置，`batchCalls:0,updateCalls:5` | PASS 786 ms | **不计为旧败**：旧走经 D03 修正的逐篇路径且结果正确，只是无新 batch；曾在前一轮作为 D03 证据的旧失败不作为本轮新发现 |
| 2 | `D02-1 Ctrl A/B then filter clears stale selection and batch writes only B/C` | **FAIL** `waiting for locator('[data-rd-batch-selection="1"]')`；诊断 `queryCalls:1, updateCalls:0, errors:[]`，没有任何写入/批量调用；在 `openD02SelectionDetails` 即停止 | PASS 535 ms | **未形成旧败新成**：被新 UI 披露节点选择器卡住，未执行过滤/清选择/批量；不能据此说旧过滤后保留陈旧选择或写错。旧无新选择 UI 是界面差异，安全缺陷由 D02-2/7 与 §4 证明 |
| 3 | `D02-7 old Host without selectionScope fails closed with zero batch requests` | **FAIL** `Timed out after 5000 ms waiting for D02-7 batch fails closed visibly on old Host`。诊断：mock 省略 `selectionScope` 后旧客户端仍对 p120、p119 发两次 legacy update，二者都变已读，`updateCalls:2,batchCalls:0`，页面提示“批量完成：2 篇已处理”，无“不支持安全批量操作” | PASS 403 ms（零 update/batch/itemWrites，可见失败提示） | **成立且直接针对目标，且旧版行为正好相反**：旧客户端不检查 scope 缺失、不 fail-closed，退回逐篇写入；**新**客户端在旧 Host（mock 无 scope）下拒绝写。该条新侧通过才证明新客户端 fail-closed，旧侧失败不是“旧 Host fail-closed” |
| 4 | `D02-6 quick status and reset stay single-paper while batch carries each D03 per-item baseline` | **FAIL** `Timed out after 8000 ms waiting for D02-6 batch finished with per-item baselines`。诊断：旧完成 5 次 legacy update（p120 quick、p119 reset、p118/p117/p116 逐篇标读），均带正确基线；最终 p120已读、p119待读/1、p118/p117/p116已读，`batchCalls:0,updateCalls:5` | PASS 692 ms（2 次单篇 quick/reset + 1 次 batch 三项 itemDeltas） | **旧功能结果正确，但无新 batch 契约**：旧失败是新协议/调用次数形态差异，不包装成旧写错或越界；仅说明旧批量实现是逐篇循环 |
| 5 | `D02-2 externally moved-out selected paper is skipped while valid peers save` | **FAIL** `Timed out after 8000 ms waiting for D02 external-move-out batch finished`。诊断：在 tag scope 下选 p120/p119，外部把 p120 `tags:[]` 移出 scope 后点批量；旧仍发 `paper.properties.update p120` 与 p119 两次——p120 已读（tags 为空）、p119 已读；`updateCalls:2`，无 batch、无 skipped 提示/报告 | PASS 405 ms（1 次 batch；items p120=`skipped/scope-changed`、p119=`saved`；itemWrites 仅 p119） | **成立，最直接的浏览器旧败新成**：旧逐篇 fallback 把已移出筛选范围的 p120 实际写入；新 batch 按实时 scope 跳过它、只保存仍在范围的 p119 |
| 6 | `D02-3 partial batch failure reports each item and continues` | **FAIL** `Timed out after 8000 ms waiting for D02 partial failure report finished`。诊断：mock `failNextBatchItem('p119')` 只配置新 `paper.properties.batch`；旧不发 batch，三篇 p120/p119/p118 都经 legacy update 写成已读、`updateCalls:3` | PASS 438 ms（按断言 batch items：p120=`saved`、p119=`failed`/errorCode `ERR_INTERNAL`、p118=`saved`；失败文案逐项显示） | **未形成旧败新成**：故障注入在新 batch 端点，旧路径根本没被注入失败，不能据此称旧忽视部分失败；旧源有逐项 try/catch，但本次未真实触发 |
| 7 | `D02-4 changing scope during an in-flight batch stops remaining writes` | **FAIL** `Timed out after 8000 ms waiting for first batch item wrote before scope change`。`itemWrites` 只由新 batch mock 记录，旧始终空；诊断旧在测试等待期间已把 p120/p119/p118 三篇逐篇写成已读、`updateCalls:3` | PASS 1448 ms（按断言仅首项保留写入、后两项未写，结果 aborted 为 `cancelled`/`scope-changed` 允许值之一） | **未形成旧败新成**：测试卡在等待新 batch 的 `itemWrites===1`，尚未点击切换筛选，故“中途变 scope”动作未在旧版发生；不能证明旧中途停止/不停止。新侧通过成立 |
| 8 | `D02-5 disclosure lists unloaded selected paper after refresh and cross-page batch uses cached baseline` | **FAIL** `waiting for locator('[data-rd-batch-selection="1"]')`。诊断旧加载了 100 行、选中 p120/p051、刷新后页回到 50 行（`queryCalls:3`，含 `fresh` 与 p051 detail），`updateCalls:0`；在打开新披露节点的选择器处失败 | PASS 650 ms（新披露列出未加载的 p051，新 batch 保存两项、`updateCalls:0`） | **未形成旧败新成**：新披露 DOM 不存在导致停在批量前，未写盘；旧跨页批量安全行为未被证明或否定 |
| 9 | `D02-8 old batch report is cleared by scope change, refresh, clear selection and normal selection change` | **FAIL** `Timed out after 8000 ms waiting for D02-8 first batch report visible`。诊断旧已完成 p120/p119 两次 legacy update（均已读），但等不到新界面字样“批量操作结果”；`updateCalls:2,batchCalls:0`。测试未走到清理报告各步 | PASS 1009 ms | **未形成旧败新成**：旧无新持久批次报告标题，卡在首个新 UI 报告可见性；不能据此称旧报告不会清除，也不是写安全旧败 |
| 10 | `D02-9 a late rejection from a cancelled batch cannot clear the newer batch busy state` | **FAIL** `Timed out after 8000 ms waiting for D02-9 first scope query finished while old batch rejects late`。诊断旧已把 p120/p119 逐篇写成已读，`updateCalls:2`；mock `rejectNextBatch(650)` 只给新 batch 注入晚到拒绝，旧无 batch 请求，条件永不成立 | PASS 2515 ms | **未形成旧败新成**：晚到拒绝从未在旧路径发生；不能用于证明旧 busy 状态竞态。新侧通过成立 |

**浏览器小结**：D02 的安全旧败新成在浏览器中由 **D02-2** 和 **D02-7** 直接成立（真实写盘/状态变化与相反 fail-open）。D02-6 是旧逐篇实现的功能等价差异；D02-1/5 被新 UI 选择器阻塞；D02-3/4/8/9 的故障注入、观测点或提示元素只存在于新 batch/新 UI，旧未进入目标分支。因此不能写“10/10 全部旧败新成”；另有独立真实 Host 探针补足核心 scope/token 写入约束。

## 4. 独立真实临时 vault / Host 探针（D02 scope 与 token）

为验证真实服务端而不是新 mock 的兼容分支，另写同一份 Vitest 探针 `tests/unit/e04-d02-probes.test.ts` 临时加入两归档（产品/原测试不改），源与两副本 SHA-256 为 `2f3df11f6eb7c734a3d0f637ed865c18d1a43604dc6f6d4fdba68d1d3d4301aa`。每例用 `mkdtempSync(os.tmpdir()/rd-e04-d02-probe-*)` 建真实临时 vault 的 `Research/Papers/<id>/<id>.md`，以真实 `createWorkspace` / `createRpcHandler` 执行 RPC 并读盘；注入 `now` 控制 TTL；无模型/网络/真实 Obsidian/用户文件，结束删临时目录。

**探针的跨版本同一性**：旧 Host 无 `selectionScope`、无 `paper.properties.batch`，其旧客户端批量实现实际是逐篇 `paper.properties.update`；新 Host 返回 scope、新客户端走 batch。因此同一场景探针按服务端实际发布的契约驱动——**旧侧驱动旧客户端的真实单篇 fallback，新侧驱动新 batch**；这就是被审计的旧/新路径，不是给旧版硬塞新 RPC。两种旧行为分别由浏览器 D02-2/D02-7 与 Node 探针相互印证。

```powershell
npx vitest run tests/unit/e04-d02-probes.test.ts --reporter=verbose
```

日志：旧 `logs/old-d02-probes.log`（**4 failed**，exit 1）；新 `logs/new-d02-probes.log`（**4 passed**，exit 0）。

| 探针 | 注入的真实盘面外部变化 | 旧 `4e27438` 实际观测（均实测旧单篇 fallback 写盘） | 新 `f1e202e` 实际观测 | 判定 |
|---|---|---|---|---|
| **D02-A** 越出当前筛选 | α tags x、β tags y；过滤 `tags:x` 仅 α。旧侧用旧 fallback 单篇更新 β `add-tag OUTSIDE_FILTER_WRITE`；新侧以该 scope 的 batch 选 `ids:['β']` | `hasSelectionScope:false`, `matched:['α']`；legacy 更新返回 `rpcOk:true,status:saved`；β 盘上出现 `OUTSIDE_FILTER_WRITE` | scope `totalMatched:1`；batch `ok:false, ERR_SELECTION_INVALID`：“选择集包含当前筛选范围之外的论文，未写入任何论文。”；β **无** OUTSIDE_FILTER_WRITE | **旧败新成（batch 路径）**；同时记录新 legacy 兼容：随后新 Host 单篇更新 β `LEGACY_SINGLE_COMPAT` 仍 `status:saved`，β 有该兼容标签（`legacySingleStillOk:true`） |
| **D02-B** 跨 view token | α tags x（view-x）、β tags y（view-y）。旧 fallback 单篇更新 β `CROSS_VIEW_WRITE`；新用 **view-x 的 token** batch 选 `ids:['β']`，另用 view-y 自己的 token batch β 正常写 `OWN_VIEW_VALID` | 无 scope；legacy β 更新 `rpcOk:true,status:saved`；β 被写 `CROSS_VIEW_WRITE` | 跨 view：`ERR_SELECTION_INVALID`、β 无 CROSS_VIEW_WRITE、α 不变；view-y 自己的 batch `itemStatuses:[['beta','saved']]`，β 有 OWN_VIEW_VALID | **旧败新成**：越界/跨 view 零写，合法 scope 仍可写 |
| **D02-C** 同 view 成员变化令旧 token 失效 | 初始 view-stale `query` 可得所有论文 token；同 view 再 `q:'beta'` 刷新后成员只剩 β。旧 fallback 用旧选择单篇写 α `STALE_SCOPE_WRITE`；新拿第一次旧 token batch `ids:['α','β']` | 无 token；legacy 写 α `rpcOk:true,status:saved`；α 盘上出现 STALE_SCOPE_WRITE、β 未写 | `oldTokenChanged:true`；旧 token batch `ok:false,ERR_SELECTION_STALE`：“筛选范围已失效，请刷新论文列表后重新选择。”；α/β 均无 STALE_SCOPE_WRITE | **旧败新成**：真实成员变化后旧 token 零写 |
| **D02-D** 过期 token（31 分钟 > 30 分钟 TTL） | 初始 view-ttl 取得 scope，`now` 前进 31×60s；旧 fallback 单篇写 α `EXPIRED_TOKEN_WRITE`；新用过期的原 token batch α | 无 token/TTL 概念；legacy 更新 α `rpcOk:true,status:saved`；α 出现 EXPIRED_TOKEN_WRITE | 旧 token batch `ok:false,ERR_SELECTION_STALE`；α 无 EXPIRED_TOKEN_WRITE（盘上不变） | **旧败新成**：过期零写 |

**边界澄清**：旧版“无 scope 仍逐篇写”是旧公开单篇入口被旧批量循环调用的结果，探针直接调该入口复现旧 fallback；浏览器 D02-2/7 独立证明旧客户端确实会发出这些写入。新 Host 的 legacy 单篇入口按新单元测试 `keeps the legacy single-paper update endpoint compatible…` 故意保持兼容，探针 D02-A 也实际观测到新 Host 接受该单篇写；所以新保护不能外推为阻止恶意/旧直接 RPC 调单篇入口，只对带 scope 的新 batch 路径 fail-closed。TTL 用注入时钟验证，非真实等待 30 分钟。

## 5. E04 P0 覆盖更新

| P0 项（共 8 项） | 截至第四批状态 |
|---|---|
| T01 只翻译实际需要的块 | 第三批已成立旧败新成（真实浏览器 2/3 旧败 +1 两版均过，合成 fixture）；见 `docs/verification/2026-12-25-oldfail-newpass-third-batch.md` |
| T02 翻页回来保留已收中文 | 审计基线完成，无需旧败 |
| T03 让用户看到翻译在等什么 | 仅前一包 Node 子缺陷有旧败新成，整项仍部分 |
| D01 禁止甲文草稿存乙文 | 第三批旧败新成成立（真实临时 vault 2 探针） |
| **D02 筛选后批量只作用于明确选中项** | **本轮旧败新成成立**：真实浏览器 D02-2（旧写入已移出 scope 的 p120，新 skipped/仅写 p119）与 D02-7（旧无 scope 继续逐篇写两篇，新客户端 fail-closed 零写）；独立真实临时 vault 4/4（越界/跨 view/失效/过期旧写新拒）。其余浏览器失败归因见 §3，不计为额外安全旧败。残余边界：新 Host legacy 单篇入口仍兼容、非 batch 直接调用不受 scope 限制；真实 Obsidian 并发未验 |
| D03 只改标签保住页码/外部新标签 | **仍部分成立**（第三批）：外部状态 delta 被旧 Host 覆盖有真实旧败新成；600 ms 进度真实 vault 探针旧也零写通过，未形成旧败；本轮 D03 library 旧测只是逐篇 legacy 更新，不计 |
| R01 开合 AI/对照留在正在读段落 | 前包真实浏览器 4/5 旧败新成 +1 两版均过；整项其它视觉/真实桌面未闭环 |
| E01 按阶段记录首段等待时间 | **仍缺旧败新成对照** |

**结论**：**P0 8 项中，旧败新成的缺项只剩 E01**；但 D03 仍部分、R01 等仍有覆盖边界、各修复项也未全部获得真实桌面/Obsidian 并发/真实模型验收。因此本轮只提高 P0 旧败新成覆盖，**不整体关闭 E04**。可选 R03/R06 本轮未跑/未纳入结论。

## 6. 边界与保留材料

- 浏览器是真实 bundled Chromium + 真实 React + mock RPC；不是真实 Obsidian 桌面/多进程并发、真实模型或真实用户 vault。旧浏览器侧多数失败停在旧/新 UI 与新 batch 专属观测点差异；只有 D02-2/D02-7 直接显示旧写错/不 fail-closed，其余按 §3 如实不计旧败。
- Node 探针为真实临时目录、真实 Host workspace/RPC 写盘，验证 scope/token 服务端拒绝与写前校验；不覆盖真实 Obsidian 文件监听延迟/多进程时序、崩溃原子性或 UI 重载。探针通过有意的协议适配（旧 legacy vs 新 batch）比较，适配依据是浏览器实际观测的旧/新客户端路径；旧版单篇 fallback 的真实写盘已由探针与浏览器互相印证。
- 未调用真实模型、网络或用户凭据；所有 note 标题/标签/正文为探针合成；未改任何现有文件，未提交。当时主工作区有其他代理改动，均未作为本证据来源。
- `.tmp/e04d/` 保留：
  - `archives/old-4e27438.zip`、`archives/new-f1e202e.zip`；`old-4e27438/`、`new-f1e202e/`（解压并分别 npm ci/build；旧归档仅临时复制新浏览器资产并加诊断；诊断后已恢复原 run.mjs）。
  - `logs/archive-integrity.log`、`logs/harness-integrity.log`；`logs/old-npm-ci.log`、`new-npm-ci.log`、`old-build.log`、`new-build.log`。
  - `logs/old-d02-browser.log`、`logs/new-d02-browser.log`（正式浏览器输出）；`logs/old-d02-diagnostic.log`（只读插桩复跑）；`logs/old-diagnostics/`（10 JSON + 10 TXT 诊断快照）；`logs/old-browser-artifacts/`（官方旧运行 10 PNG + 10 TXT）。
  - `logs/old-d02-probes.log`、`logs/new-d02-probes.log`；`probes/e04-d02-probes.test.ts`（两侧归档临时 `tests/unit` 副本同哈希）。
  - `patches/old-run.original.mjs`、`patches/old-diagnostic-adaptation.diff`。
