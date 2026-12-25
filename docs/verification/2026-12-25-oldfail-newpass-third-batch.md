# E04 第三批旧版失败 / 新版通过对照：T01、D01、D03（2026-12-25）

> **任务与范围**：为第三批修复 `e4858d1` 的 T01、D01、D03 补“旧版失败、新版通过”证据。只新建本文件与 `.tmp/e04c/` 临时归档、探针、日志；未修改现有产品/测试/已有 docs，未提交，未调用真实模型。
>
> **归档口径**：实际执行 `git rev-parse e4858d1^` 得到 **`43d39bdcc754863474502593f47602b8e2833d9c`**，不是消息中所写 `27b44c8`；`27b44c8` 是 `e4858d1` 的 docs 子提交（其父提交为 `e4858d1`）。因此旧归档取真实父提交 `43d39bd`，新归档取修复提交 `e4858d1`。`954930e..43d39bd` 只新增了当时那份浏览器证据 docs（128 行），没有产品代码差异，故旧产品代码与 `954930e` 相同。两归档均用 `git archive` 从提交对象导出，不读取或复制当时可能被其他代理改脏的工作区源码。

## 1. 结论摘要

| 项 | 真实浏览器结果（旧 `43d39bd` → 新 `e4858d1`） | 独立真实临时 vault Host 探针（旧 → 新） | E04 证据判定 |
|---|---|---|---|
| **T01** 媒体未就绪先译正文 / 800 ms fallback / 晚到图形覆盖 / grace 清理 | 旧 **4 passed / 8 failed** 中 T01 3 条：**2 条旧败新成 + 1 条两版均过** | 不需要（浏览器已直接观测） | **旧败新成成立**：缺图形/晚到媒体旧版零请求、永久等待；新版 800 ms 降级、提示、晚到覆盖收敛；两表就绪路径旧版也通过，不计旧败 |
| **D01** override 二次外部改写 / 无 writeIntent 跨篇 | D01 5 条：旧 **2 条失败**（override、rebind）→ 新全过；另 3 条两版均过 | **2/2 旧败新成**：override 旧静默覆盖、新重冲突零写；普通保存无 intent 旧把 A 稿写入 B、新拒绝零写 | **旧败新成成立**：浏览器 rebind 与 2 条真实 vault 探针为直接证据；浏览器 override 的旧失败只因新 mock 要求 `writeIntent`（实际零写），**不把它单独当成旧静默覆盖证据** |
| **D03** 字段基线 / 600 ms 进度 / 库快捷状态 | D03 4 条：**旧 4/4 失败 → 新 4/4 通过**；但旧 mock 保留外部 tags/status、只静默覆盖 page，其中 3 条是超时等不到冲突 | **状态 delta：旧败新成**（旧把外部 `已读` 覆盖成 `待读` 并清空页码；新拒绝且盘上外部状态/标签/页码全保留）；**进度探针：旧也通过**（旧报 `ERR_INTERNAL` 且零写，非目标冲突但未造成覆盖） | **部分成立，不能宣称覆盖已完整证明**：旧版真实写覆盖已由 stale `set-status` delta 证明；600 ms 真实旧 Host 进度写探针未形成旧败新成（安全通过但错误码非基线冲突），不得把浏览器 mock 中的覆盖冒充真实旧 Host 并发行为 |

浏览器两侧最终状态：旧 `4 passed, 8 failed, 46 total`（exit 1），新 `12 passed, 0 failed, 46 total`（exit 0）。**旧 12 条中 4 条两版均通过，明确列为回归护栏，不包装成旧败新成。**

## 2. 干净归档、依赖与测试资产

| 角色 | 请求引用 | 解析出的完整 commit | zip SHA-256 | 归档文件数 | 目录 |
|---|---|---|---:|---:|---|
| 旧 | `e4858d1^`（实际） | `43d39bdcc754863474502593f47602b8e2833d9c` | `50F87C6F4DF2DB13D498527998C4763AA745F74A38A899BCC9567286CB55AC20` | 319 | `.tmp/e04c/old-43d39bd/` |
| 新 | `e4858d1` | `e4858d1f8d972be163eb4e6e123b336583f6170a` | `8D45796C91160C18CF96AA25E576BBE37B6E0745B239B58E6431E7203BB3F361` | 323 | `.tmp/e04c/new-e4858d1/` |

- 归档 zip 在 `.tmp/e04c/archives/old-43d39bd.zip`、`new-e4858d1.zip`；哈希/文件数见 `.tmp/e04c/logs/archive-integrity.log`。
- 两归档各自独立执行 `npm ci --prefer-offline --no-audit --no-fund`，均成功：`added 292 packages in 5s`；日志 `old-npm-ci.log`、`new-npm-ci.log`。
- **真实浏览器环境**：归档内 Playwright 的 bundled Chromium `161.0.8219.4`、真实 React 18 + 真实 PDF.js、mock RPC/延迟；合成 fixture 2 页 / 4730 字节，日志 `sha256=e05979c1197dd0e8…`；未设置 `RD_BROWSER_CHANNEL`，无真实模型/网络/vault。
- **浏览器测试资产统一**：把 `e4858d1` 的 `packages/research-desk/tests/browser/{run.mjs,entry-workbench.tsx,entry-bilingual.tsx,entry-library.tsx,README.md}` 整组复制进旧归档的临时测试资产，**没有修改任何测试体、断言、entry、mock 或旧产品源码**。两侧五个文件逐字节相同；`.tmp/e04c/logs/harness-integrity.log` 记录完整哈希，关键为：
  - `run.mjs`：`fa36da5743df08968547cd13bf05a2b035b02a5b0c0bbea6e59b07fc6dbc6e4d`
  - `entry-workbench.tsx`：`68de3bac0dd178ac65da784804d7dae5734de90607041643d632a87f44d74dac`
  - `entry-bilingual.tsx`：`c8818f69f6eb49f2470c04fbf9ba712de9c14ff7415c1b7fe5e5b4d9fbcfd546`
  - `entry-library.tsx`：`9d5080bbbb0638e62feb8645c10e102e71d1b29d2d810b7f84e87dbb53ad7344`
- `e4858d1` 共改动 15 个 `src/` 文件（client/index、library/workspace/properties、bilingual mirror/model/page-session/toolbar、host index/rpc/vault workspace、shared 等）并更新测试；对照只统一 `tests/browser`，旧/新差异来自各自归档的产品源码。
- `e4858d1` 的 46 条浏览器用例全部注册；原生支持 `RD_BROWSER_FILTER`，未追加筛选补丁。

## 3. 真实浏览器运行命令与逐条结果

### 3.1 命令与原始日志

```powershell
# 分别在 old-43d39bd / new-e4858d1 的 packages/research-desk 目录执行
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'D01:|D03:|T01:'
npm run test:browser
```

- `[setup] tests: 46`；`[filter] RD_BROWSER_FILTER="D01:|D03:|T01:": 12/46 tests`（D01 5、D03 4、T01 3）。
- 旧 `old-third-browser.log`：**4 passed, 8 failed, 46 total**，exit 1。
- 新 `new-third-browser.log`：**12 passed, 0 failed, 46 total**，exit 0。
- 日志都在 `.tmp/e04c/logs/`（重定向保留了原始 UTF-16LE BOM；按 UTF-16LE 或 PowerShell `Get-Content` 可读）。旧运行官方截图/页面文本另保留在 `.tmp/e04c/logs/old-browser-artifacts/`（16 个 PNG/TXT）。

### 3.2 全 12 条逐条对照（旧失败原因均来自原始日志或下述只读快照）

| # | 组 | 用例 | 旧 `43d39bd` | 新 `e4858d1` | 判定 / 旧版实际行为 |
|---:|---|---|---|---|---|
| 1 | D01 | A manual draft survives A→B→A without showing or saving on B | **PASS** 2263 ms | **PASS** 2279 ms | 两版均过；回归护栏，不计旧败 |
| 2 | D01 | a late A1 summary reply is ignored on B and A2 shows the current summary | **PASS** 2847 ms | **PASS** 2900 ms | 两版均过；回归护栏，不计旧败 |
| 3 | D01 | a late A1 summary draft and late conflict reply do not appear or prompt on B | **PASS** 3358 ms | **PASS** 3366 ms | 两版均过；回归护栏，不计旧败 |
| 4 | D01 | manual override uses the confirmed token and re-conflicts after another external rewrite | **FAIL** 11154 ms：`Timed out after 10000 ms waiting for override retry saves only after the fresh confirmation` | **PASS** 982 ms | 浏览器层旧失败成立，但**仅是新协议不兼容**：旧客户端没有 `writeIntent`，对新 mock 第二次 override 返回 `ERR_VALIDATION`、盘上摘要仍是 `A_EXTERNAL_TWO`（未覆盖）。不把这些零写结果当旧静默覆盖；直接覆盖证据见 §4 探针 D01-A |
| 5 | D01 | a rebind rejects the old document summary save and never sends the restored draft to the new document | **FAIL** 6658 ms：`Timed out after 5000 ms waiting for old-document draft is rejected locally after reopening` | **PASS** 1647 ms | **成立（真实旧客户端缺陷）**：诊断快照显示旧客户端第一次发送旧 key 被 `ERR_DOCUMENT_CHANGED` 拒绝；重开后把旧稿 `A_OLD_DOC_EDIT_MUST_NOT_SAVE` 配新 `expectedDocumentKey=…v2` 再发送，旧客户端/旧兼容 mock `ok:true`，摘要最终被写成旧稿、面板显示“已保存你的修改”，不是本地拒绝 |
| 6 | D03 | external tag/status during the 600ms debounce is preserved with visible conflicts | **FAIL** 6177 ms：`Timed out after 5000 ms waiting for debounced progress save conflicts visibly` | **PASS** 1716 ms | 旧客户端失败：`paper.lastPage.set` payload 无 `expectedStatus/expectedLastPage`，mock 按旧无保护契约 `ok:true`、`last_page` 从外部 1 被写成 2，无 `ERR_WRITE_CONFLICT`/提示。旧 mock 中外部 `已读` 与 tags `['orig','external']` **保留**（不该说旧版覆盖了它们）；真实旧 Host 的进度探针另见 §4 D03-B |
| 7 | D03 | overlapping progress saves are single-flight and send only the latest page with the refreshed baseline | **FAIL** 1665 ms：`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: undefined !== '在读'`（`run.mjs:5413`） | **PASS** 4222 ms | 旧版第一条 `paper.lastPage.set` 的 payload 只有 `id/page/expectedDocumentKey`，缺 `expectedStatus`，立即断言失败；证明旧客户端不传明确基线，**未走到并发后段**，不能据此声称已观测到旧版双重覆盖 |
| 8 | D03 | a progress conflict refreshes status/page baselines, stops automatic retry, and the next explicit page uses the external baseline | **FAIL** 7715 ms：`Timed out after 6000 ms waiting for stale page-2 progress conflicts` | **PASS** 4442 ms | 旧 `paper.lastPage.set` `ok:true` 且无两预期基线，mock 接受写入；诊断 `noteMetaSnapshot` 最终外部 tags/status 保留、lastPage 已变 2，无冲突。真实旧 Host 进度探针见 §4 D03-B（旧未覆盖但 `ERR_INTERNAL`） |
| 9 | D03 | library quick status, reset and batch send each paper explicit observed baselines | **FAIL** 351 ms：`AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal`；实际 `delta:[{op:'set-status',status:'已读'}]`，期望还带 `expectedStatus:'在读', expectedLastPage:2` | **PASS** 505 ms | 旧库客户端发出缺字段 delta；证明旧协议/库入口不携带逐项基线。与 §4 D03-A 真实旧 Host 覆盖外部状态相互印证 |
| 10 | T01 | real MirrorPage sends only two table captions and nine prose blocks for two tables in four batches | **PASS** 249 ms | **PASS** 245 ms | 两版均过；媒体就绪时旧版已只发最终可见块，仅回归护栏，不计旧败 |
| 11 | T01 | fallback translates text first, flags the missing media, then late graphics hide the covered row without another request | **FAIL** 5628 ms：`Timed out after 5000 ms waiting for bounded media grace falls back to text and completes with notice` | **PASS** 1049 ms | **成立（目标 T01）**：旧仍永久等待、无降级；新约 800 ms 后先译确定文本、提示图像未就绪，晚到图形覆盖被盖行且不二次请求 |
| 12 | T01 | media grace timers are cleared on deactivation and unmount | **FAIL** 6338 ms：`Timed out after 5000 ms waiting for reactivation starts a fresh bounded grace and then falls back` | **PASS** 3258 ms | **成立（目标 T01 降级/grace 部分）**：旧失活态不发请求这一步本身通过（旧没有 grace timer，属空通过），失败在重新激活后永远不会出现新的有界降级；不能把它描述成“旧版已观测到残留 timer 泄漏” |

**旧浏览器失败归因（只读诊断）：**

- 官方旧运行先保留原始日志；随后仅在临时旧归档 `tests/browser/run.mjs` 的 `withPage` catch 里追加只读诊断：把 `__RD_TEST__`/`__RD_LIB_TEST__` 的 snapshot、summary/noteMeta、确认消息与面板文本写入失败产物；断言、RPC mock、entry、产品源码未改。用同过滤重跑：`old-third-diagnostic.log` 仍为 **4 passed, 8 failed, 46 total**；8 个失败快照在 `.tmp/e04c/logs/old-diagnostics/`，配套截图/文本在 `.tmp/e04c/logs/old-diagnostic-artifacts/`（16 个）。
- 诊断补丁 `.tmp/e04c/patches/old-diagnostic-adaptation.diff`、原 harness 备份 `.tmp/e04c/patches/old-run.original.mjs`；诊断后已恢复旧 `run.mjs`，SHA-256 与新归档相同（`fa36da57…c6e4d`）。正式 `old-third-browser.log` 来自未插桩资产。
- D01 override 旧快照：确认框只弹 1 次（`A_EXTERNAL_ONE`），两次 `summary.saveEdit`——第一次 `ok:true` 但返回摘要冲突，第二次带 `override:true`/旧基线、**无 `writeIntent`**，返回 `ok:false, ERR_VALIDATION, 覆盖确认缺少有效写入基线，本次没有写入。`；`summarySnapshot('paper-a').markdown='A_EXTERNAL_TWO'`，面板显示保存失败。即：**没有发生第二次静默写**，仅说明旧客户端不能走新写入意图协议。 
- D01 rebind 旧快照：第一次 `summary.saveEdit` 带 v1 key → `ok:false, ERR_DOCUMENT_CHANGED`；重开加载 v2 后第二次带 **`expectedDocumentKey:fixture-parser:paper-a-v2`** 但 baseSignature 仍是旧 v1 → `ok:true`；`summarySnapshot` 最终 markdown `A_OLD_DOC_EDIT_MUST_NOT_SAVE`、state `edited`、signature 已递进 v2，面板“已保存你的修改”。这是真实旧客户端的 stale draft rebind 缺陷，不是 mock 缺字段。
- D03 旧快照：`paper.lastPage.set` 均缺 `expectedStatus/expectedLastPage`；冲突场景等待中的 `ERR_WRITE_CONFLICT` 从未出现，mock 返回成功并把 `lastPage` 写成 2；`noteMetaSnapshot` 外部 `已读` 与 `external` 标签保留。库场景实际 `paper.properties.update` payload delta 只有 `{op:'set-status',status:'已读'}`。这些证明旧客户端不发明确基线，但旧 mock 中“进度覆盖”与真实旧 Host 行为须分开看 §4。
- T01 旧快照（两个失败页）：`rpcLogs:[]`、`statuses` 最后 `phase:'ready', state:'empty', total:3, translated:0`、`toolbar.label:'正在准备翻译 · 共 3 段'`、`graphics:[]`；没有任何 `translate.inline` 请求或 fallback 提示。是旧版缺 T01 有界降级能力，不是 harness mock 抛错；新版两条均 PASS。

## 4. 独立真实临时 vault / Host 探针（D01 与 D03）

浏览器对 D01 override 在新 mock 上只得到旧客户端零写；且真实旧 Host 的进度行为可能与 mock 不同。因此另写确定性 Vitest 探针，对两归档运行**同一份** `tests/unit/e04-third-probes.test.ts`（只临时复制进两个归档；产品/原有测试不改）。源文件与两归档副本 SHA-256 均为 `97e12b0249693cdb6852786d248f23ce5f5ac485c9bcf91d1498a3911cfb40eb`。每个用例建 `os.tmpdir()/rd-e04-third-probe-*` 临时 vault，写合成 note/PDF，用真实 `createGateway`/`createRpcHandler`/文件读写；仅 mock 解析器把合成字节变为 `ParsedPaper`，无 LLM/网络/真实 Obsidian/用户文件，结束即清理临时目录。

```powershell
npx vitest run tests/unit/e04-third-probes.test.ts --reporter=verbose
```

| 探针 | 场景 | 旧 `43d39bd` 实测 | 新 `e4858d1` 实测 | 结果 |
|---|---|---|---|---|
| **D01-A** | 摘要初值→外部改写 `EXTERNAL_ONE`→首次保存得冲突→用户确认→**再次外部改写 `EXTERNAL_TWO`**→按确认时的基线 override 保存 | 首次返回 `status:conflict`，冲突对象**无 `writeIntent`**；override 调用被旧 Host 当成功，返回 `status:saved`，盘上摘要变成 `USER_CONFIRMED_EDIT`，覆盖了 `EXTERNAL_TWO` → 断言失败 | 首次返回 `status:conflict` 且带 `writeIntent`；第二次 override 携带确认时的 intent，Host 重新比对当前 `EXTERNAL_TWO` 后返回 **`status:conflict`, current.markdown=`EXTERNAL_TWO`**；盘上仍是 `EXTERNAL_TWO`，没有用户编辑 → PASS | **旧败新成，目标直指 D01 override TOCTOU** |
| **D01-B** | A、B 两篇各有摘要；用 B 的当前基线、**不带 `writeIntent`** 调 `saveSummaryEdit(B, 'A_MANUAL_DRAFT_FROM_OTHER_PAPER', baseB, false, keyB)`（模拟旧调用者/甲稿误发乙篇） | 返回 `status:saved`；B 的 note 变成含 A 稿、`B_OWN_SUMMARY` 被替换（`noteBHasADraft:true`），A 原稿未变 → 断言失败 | 抛 `ERR_VALIDATION`：“本次写入缺少或携带无效的写入基线（论文、原文或摘要版本），没有写入。”；B 仍为 `B_OWN_SUMMARY`、不含 A 稿，A 不变 → PASS | **旧败新成，目标直指 D01 服务端普通保存强制写入意图/跨篇** |
| **D03-A** | note 初始 `status:在读,last_page:2,tags:['orig']`；外部直接改成 `status:已读,last_page:2,tags:['orig','external']`；调用旧式 `paper.properties.update` delta `set-status=待读, resetLastPage:true`，**无 `expectedStatus/expectedLastPage`** | RPC `ok:true, status:saved`；盘上 `status` 从外部 `已读` 被覆盖为 **`待读`**，`last_page` 从 2 清成 `null`，外部 `external` 标签保留；文件已非外部版本 → 断言失败 | RPC `ok:false,ERR_VALIDATION`：“状态修改缺少当前状态或页码基线，本次没有写入。”；盘上保持 `status:已读,last_page:2` 且含 `external`，文件与外部版本完全一致 → PASS | **旧败新成，真实旧 Host 确有外部状态被覆盖；新版保留+拒绝** |
| **D03-B** | note 初始 `在读,last_page:1,tags:['orig']`；旧客户端已加载；外部改成 `已读,last_page:1,tags:['orig','external']`；调用旧式 `paper.lastPage.set {id,page:2,expectedDocumentKey}`，**无进度基线** | RPC **`ok:false, ERR_INTERNAL`**：“页码保存期间笔记持续被修改，本次没有写入”；盘上仍 `已读,last_page:1` 且含 `external`，与外部版本相同 → 探针 PASS（旧没覆盖） | RPC `ok:false,ERR_WRITE_CONFLICT`：“阅读进度未保存：缺少当前状态或页码的确认基线。”；盘上仍 `已读,last_page:1`、保留外部标签，文件未变 → PASS | **未形成旧败新成**：旧零写，但靠底层写冲突反复重试后 `ERR_INTERNAL`，不是目标基线冲突/提示；不能据此说旧版在真实并发中会丢页，也不能把此条计为旧败 |

- 探针日志：旧 `old-host-probes.log`（**3 failed / 1 passed**，exit 1）、新 `new-host-probes.log`（**4 passed**，exit 0）。旧失败为 D01-A、D01-B、D03-A；旧通过为 D03-B。每个 `[probe]` 行包含实际状态、盘上字段与错误码，作为原始观测。
- D01-A 的旧静默覆盖与新重冲突是真实旧/新 Host 文件结果，不靠新 mock；D01-B 是旧/新 Host 真实拒绝/写入差异；D03-A 是旧/新 Host 真写盘差异；D03-B 的旧通过如实保留，不用“旧没写”去包装旧败。

## 5. E04 P0 覆盖更新与边界

| P0 项（`docs/30` 共 8 项） | 纳入第三批后的状态 |
|---|---|
| T01 只翻译实际需要的块 | **本轮补齐关键旧败新成**：真实浏览器 2/3 条旧败新成（fallback、reactivation grace），两表就绪路径两版均过仅作护栏；旧版零请求永久等待有诊断快照，新版真实 MirrorPage 完成 fallback/晚到覆盖。仍仅合成 fixture，真实 K1/Fast-RUA 样本等其它验收边界不由此自动宣称全部完成 |
| T02 翻页回来保留已收中文 | 审计基线已完成，无需为旧败而构造 |
| T03 让用户看到翻译在等什么 | 状态不变：仅前一包 Node 子缺陷（idle/empty 误报）有旧败新成，整项未全 |
| D01 禁止甲文草稿存乙文 | **本轮补齐旧败新成**：真实临时 vault 2 条探针旧败新成（override 二次改写静默覆盖→新重冲突不写；无 intent 普通保存跨篇写入→新拒绝零写）；浏览器另证实旧客户端 rebind 把旧稿真实写入重开的 v2。浏览器 override 旧失败只是新协议零写，单独不冒充覆盖证据 |
| D02 筛选后批量只作用于明确选中项 | **仍缺**旧败新成；本轮未做，仍只有前序设计/未闭环 |
| D03 只改标签保住页码/外部新标签 | **部分成立，未完整补齐**：真实 vault D03-A 证明旧 stale status delta 覆盖外部 `已读`/清页码、新版拒绝且外部状态+标签+页码全保留；浏览器 4/4 旧失败仅证明旧客户端缺基线/冲突输出；**600 ms 进度写真实旧 Host 探针 D03-B 旧也零写通过（ERR_INTERNAL），未形成旧败新成**。旧版未覆盖外部标签，不能写“旧版覆盖了标签”；该子场景及真实 Obsidian 并发仍未由旧败证据闭环 |
| R01 开合 AI/对照留在正在读段落 | 状态不变：前一包真实浏览器 4/5 旧败新成 +1 两版均过；整项其它视觉/真实桌面仍未闭环 |
| E01 按阶段记录首段等待时间 | **仍缺**旧败新成 |

**归纳：**原本仍缺旧败新成的 P0 中，本轮 **T01、D01 已取得明确旧败新成证据**；**D03 仅部分成立**（状态 delta 子缺陷已有真实旧 Host 旧败新成，但 600 ms 进度真实旧版写未形成旧败，浏览器 4 条也非全部直接对应真实 Host 覆盖）；**D02、E01 仍缺**。因此 **E04 仍为部分完成**，不能据本轮把 P0 全部判闭环。P1 的 A04、D04 等证据见已提交的 `docs/verification/2026-12-25-oldfail-newpass-browser.md`，本文件未修改它。

**边界：**

- 浏览器证据是 bundled Chromium + 真实 React/PDF.js + **mock RPC**，不是真实 Host/Obsidian 桌面、真实模型或真实多进程并发；T01 是确定性合成页面/图形，未验证真实 PDF 样本逐行。
- Host 探针是 Node/Vitest 中真实文件系统临时 vault 与真实 Host 函数，验证了落盘/拒绝/错误码，但不等于真实 Obsidian 外部编辑时序、文件系统崩溃一致性或真实桌面重载；D03-B 的 `ERR_INTERNAL` 也不是合格的用户冲突提示。
- 旧归档产品源码全程未改；测试资产只在临时旧归档统一为 `e4858d1` 的浏览器资产，探针是两归档相同新增临时测试文件。除 `.tmp/e04c/` 与本新文档外未写入其它文件，未提交。

## 6. 保留材料清单（均在 `.tmp/e04c/`）

- `logs/archive-integrity.log`、`logs/harness-integrity.log`；`archives/old-43d39bd.zip`、`new-e4858d1.zip`。
- 浏览器日志：`logs/old-third-browser.log`（正式原始）、`logs/new-third-browser.log`、`logs/old-third-diagnostic.log`（只读插桩诊断复跑）。旧官方截图/文本：`logs/old-browser-artifacts/`；诊断快照：`logs/old-diagnostics/`（8 JSON + 8 TXT）、`logs/old-diagnostic-artifacts/`（16 PNG/TXT）。
- Host 探针日志：`logs/old-host-probes.log`、`logs/new-host-probes.log`；探针源：`probes/e04-third-probes.test.ts`；两归档内临时副本在 `*/packages/research-desk/tests/unit/e04-third-probes.test.ts`。
- 补丁/备份：`patches/old-run.original.mjs`、`patches/old-diagnostic-adaptation.diff`；未改动 `new-e4858d1` 原始测试资产。
- 日志/截图只含合成 fixture、临时目录、合成问题/摘要文本与测试断言，不含凭据、真实论文或用户 vault。
