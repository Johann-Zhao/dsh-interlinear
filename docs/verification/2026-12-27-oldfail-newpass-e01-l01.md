# E04 第八批真实浏览器旧版失败 / 新版通过对照：E01、L01（2026-12-27）

> **范围**：补 E01 阶段诊断/首段可见等待时间与 L01 保存去 `vault.get` 的旧败新成证据。只新建本文件与 `.tmp/e04f/`；未改现有产品/测试/已有 docs、未提交、未调用真实模型。其他代理当时的工作区改动未作为证据。
>
> **提交解析**：运行开始 HEAD=`a2d7a40`（docs）。`9dbd272^` 实际为 **`278b01c861520191a2b69dea0111d48e9cd827e4`**，新为 **`9dbd2723f9a079dd70d892be6d27baddc71041d6`**。`4965736..278b01c` 只改 docs/README/CHANGELOG 与浏览器 README，无 `src/` 变化，故旧归档产品代码等于第六批 `4965736`，未含第七批 `9dbd272` 的 E01/L01 改动。两侧均由 `git archive` 导出，不读取脏工作区。

## 1. 结论

| 项 | 旧 `278b01c` | 新 `9dbd272` | 判定 |
|---|---|---|---|
| **E01 阅读阶段** | **FAIL** 30719 ms，等 `click/extract/canvas/first-visible` 事件超时 | **PASS** 1170 ms：`click→extract-start→extract-end→canvas-ready→first-visible`，`paintedFrame=31, firstVisibleFrame=32`，相交可见 | **旧败新成成立，但性质是旧版完全没有页阅读阶段诊断**：旧实际已经打开并绘出可见 canvas，`diagEvents:[]`、无 `diagnostics.record`；不是旧版过早报了 first-visible，也不是夹具无法打开。新版把各阶段和真正 rAF 可见首帧记录下来 |
| **E01 关闭诊断** | **PASS** 1370 ms（0 calls/0 events） | **PASS** 1366 ms | 两版均过，仅回归护栏，**不计旧败** |
| **L01 元数据保存无全库扫描** | **FAIL** 1219 ms：`AssertionError: metadata save never calls vault.get`，实际 `1 !== 0` | **PASS** 2188 ms：tags/status/progress 保存并返回库 fresh query 全程 `vault.get=0` | **直接旧败新成成立**：旧保存已成功落库/显示已保存，但随后发出 legacy `vault.get` 全库刷新（诊断 seq14 未完成）；新版零调用 |
| **E01 双语翻译阶段** | **FAIL** 30579 ms：等待 `E01 reading diagnostics finished before translation toggle` 超时 | **PASS** 2277 ms：翻译链共享一个 requestId，完整 stages 至 `first-visible`，`zhFrame=27, firstVisibleFrame=28` | **仅前置缺口阻塞，非独立的翻译阶段错误证据**：旧在点击“中英对照”前就因没有阅读 first-visible 而超时；旧 canvas 已绘出可见，但没有阅读阶段事件，翻译按钮动作未在旧测试中发生。不能据此声称旧翻译 first-visible 过早/错误；新版翻译链通过 |

**总结果**：旧 **1 passed / 3 failed**（exit 1）→新 **4 passed / 0 failed**（exit 0）；`E01:|L01:` 匹配 **4/99**。E01 的旧失败直接证明了“阶段遥测缺失/不能按阶段报告首段等待”，不等于旧阅读慢；L01 是旧保存后真实多余 `vault.get`。

## 2. 干净归档、构建与测试资产

| 角色 | 引用 | 完整 commit | zip SHA-256 | 文件数 | 目录 |
|---|---|---|---|---:|---|
| 旧 | `9dbd272^` | `278b01c861520191a2b69dea0111d48e9cd827e4` | `0201E858C72010C7358853D9931D034812E92B4AAC23D27E00AAC345DB14322A` | 358 | `.tmp/e04f/old-278b01c/` |
| 新 | `9dbd272` | `9dbd2723f9a079dd70d892be6d27baddc71041d6` | `64F3AD1F0821131857B86BA834D62BE6BF3896B9EA4BC3AA6220561745AB475B` | 362 | `.tmp/e04f/new-9dbd272/` |

- zip 原件在 `.tmp/e04f/archives/`；`logs/archive-integrity.log` 记录完整 commit/zip SHA/文件数。
- 两侧独立 `npm ci --prefer-offline --no-audit --no-fund` 均 `added 292 packages`（旧 6s/新 5s，`old-npm-ci.log`/`new-npm-ci.log`），各自 `npm run build` exit 0（`old-build.log`/`new-build.log`）：
  - 旧 `lib/index.js 500.7 KB, lib/client.js 1120.7 KB, lib/client.pdf.js 2762.0 KB`
  - 新 `lib/index.js 503.3 KB, lib/client.js 1148.2 KB, lib/client.pdf.js 2762.0 KB`
- **测试资产统一**：将 `9dbd272` 的 `tests/browser/{run.mjs,entry-workbench.tsx,entry-library.tsx,entry-bilingual.tsx,README.md}` 整组复制到旧归档，未修改测试体、断言、mock、entry 或旧产品源码；新旧五个文件逐字节一致（`logs/harness-integrity.log`）：
  - `run.mjs=26027daff3201c91de440bbf7420b347a21c66779471448d8213f413cc88f3e4`
  - `entry-workbench.tsx=9f0bdba7005119681a0005de919e1be3e355a235155d0c513d6c303578b41844`
  - `entry-library.tsx=0a20af177b431f34c1bbcc42dadb07d6bb15161bcec4335277bb8cf91306547b`
  - `entry-bilingual.tsx=c4cd842adbfd8de875325e7a51687ae618387a62295acac6a0b9d5c0c7eca8d2`
  - `README.md=193be25c8c3967aeae7e0eb8177a7a56bb1972c5792cdd7a108a2d4b528c4c25`
- 环境：归档内 bundled Chromium `161.0.8219.4`、真实 React 18/PDF.js、mock RPC、同一合成 2 页/4730 字节 fixture（`sha256=e05979c1197dd0e8…`）；`render` 为正常页面。未设置 `RD_BROWSER_CHANNEL`，无真实模型/桌面/Obsidian/vault 用户数据。

## 3. 运行命令、原始日志与只读诊断

```powershell
# 分别在 old-278b01c / new-9dbd272 的 packages/research-desk 下
$env:NO_COLOR = '1'
$env:RD_BROWSER_FILTER = 'E01:|L01:'
npm run test:browser
```

- 两侧 `[setup] tests: 99`；`[filter] RD_BROWSER_FILTER="E01:|L01:": 4/99 tests`。
- 正式旧日志：`.tmp/e04f/logs/old-e01l01-browser.log`（**1 passed, 3 failed**，exit 1）；新日志 `new-e01l01-browser.log`（**4 passed, 0 failed**，exit 0）。官方旧运行 artifacts（3 个失败场景 PNG/TXT）保留 `.tmp/e04f/logs/old-artifacts/`。
- 为核实旧侧三个失败不只是“新字段未消费/测试自身失败”，只在临时旧归档 harness 的 `withPage` catch 追加**只读诊断快照**：读取真实 DOM/画布相交、`__RD_TEST__.snapshot().diagEvents/errors/logs`、E01 trace、L01 note meta/面板文字、写入/`vault.get` RPC 日志。未改测试断言、mock、entry 或旧产品源码。复跑 `RD_BROWSER_FILTER='E01:|L01:'`：`logs/old-e01l01-diagnostic.log` 仍 **1 passed / 3 failed**；3 份 JSON 及文本复制到 `.tmp/e04f/logs/old-diagnostics/`。
- 诊断插桩 diff：`.tmp/e04f/patches/old-diagnostic-adaptation.diff`；原文件备份 `.tmp/e04f/patches/old-run.original.mjs`。诊断后恢复旧 `run.mjs`，SHA-256 与新侧同为 `26027daf…f3e4`（`logs/harness-integrity.log`）；正式 `old-e01l01-browser.log` 来自未插桩资产。

### 3.1 E01 逐条及诊断事实

- **阅读阶段主用例**：
  - 旧正式失败 `Timed out after 30000 ms waiting for E01 click/extract/canvas/first-visible diagnostics observed`（`run.mjs:12171` 对应 poll）。
  - 旧只读快照（`old-diagnostics/e01-page-visible-stages.diagnostic.json`）：URL `?diag=1`；`readerBack:true, view:'reader', errors:[]`；真实 canvas `painted:'1', width:1172,height:1517`，`rect.top=8,bottom=1525, intersects:true`；trace 已运行 **1810 帧**，`paintedFrame=30`，**`firstVisibleFrame=null`、`atFirstVisible=null`**；`diagEvents:[]`，RPC 只有 `library.query`/`note.meta.get` 等，**没有 `diagnostics.record`**。
  - 旧源码检索：旧 `client-diagnostics.ts` 无 `PageAttemptTracker`；旧 client 递归只有 `mirror-page.tsx` 的 3 处 `page-attempt`（译文 `first-paint`/`page-end`），没有 `first-visible/canvas-ready/extract-start` 的页阅读实现。新 `9dbd272` 新增 `PageAttemptTracker` 及 `schedulePageFirstVisible`（rAF 检查 painted canvas 与阅读区视口相交）。旧并不是报告了假的可见时刻，而是根本不记录这些阶段。
  - 新通过日志：`[E01] stages=click→extract-start→extract-end→canvas-ready→first-visible id=5eac1681-33e0-4059-ba99-94e53d17d823 paintedFrame=31 firstVisibleFrame=32 canvas=1172x1517 intersects=true`。第一帧历史采样已在 painted frame 后，rAF 首可见帧记录可见且相交。
  - **判定**：符合任务列出的“stage 事件缺失”证据口径，属于 E01 目标功能旧缺失；不声称旧阅读未绘制或慢。
- **诊断关闭静默**：旧 PASS 1370 ms、新 PASS 1366 ms；旧日志 `[E01] diagnostics off: diagnostic calls=0 events=0`。两版都通过，是护栏不是旧败。新只读快照没有对此写失败诊断（测试通过）。
- **双语翻译阶段**：
  - 旧正式失败 `Timed out after 30000 ms waiting for E01 reading diagnostics finished before translation toggle`。快照（`e01-translation-visible-stages.diagnostic.json`）：URL `?diag=1&delay=translate.attempt:350`，canvas 同样 `painted=1,width=1172,height=1517,intersects=true, readerBack/errors[] diagEvents[]`；尚无 `translate.attempt` 调用（测试在点击翻译前等待阅读 first-visible，未走到点击）。因此是 **E01 阅读前置阶段缺口阻塞**，不能作为“旧翻译阶段错误/旧 first-paint rAF 错”独立证据。
  - 新 `[E01-translation] stages=click→request-start→extract-start→extract-end→canvas-ready→layout-ready→queue-start→queue-start→first-paint→first-visible→page-end id=bf0aac76-e6da-488e-8585-5476dd74f323 zhFrame=27 firstVisibleFrame=28 visibleZh=5 canvasPainted=true rpc=2`；`[E01-translation-remount] events=16→16 rpc=2→2`。新通过 2277 ms，同一 requestId 贯穿 RPC/阶段，rAF 可见帧有译文块与已绘 canvas。

### 3.2 L01 逐条及诊断事实

- 旧正式失败：`AssertionError [ERR_ASSERTION]: metadata save never calls vault.get`，`1 !== 0`（run.mjs:12394）。在此之前测试已完成：打开阅读器/画好页、在面板改标签 `orig, l01-saved` 和状态 `已读`、点“保存标签和状态”，等 `paper.properties.update` 完成、mock 状态变 `["orig","l01-saved"]/已读`、面板显示“已保存标签和状态”。
- 只读快照 `l01-reader-save-vault-free.diagnostic.json`：`canvas painted1 intersects:true`，`errors:[]`；RPC：
  - seq13 `paper.properties.update` `ok:true, finished:true`，payload delta `add-tag l01-saved`、`set-status 已读 expectedStatus 在读 expectedLastPage1`，`expectedDocumentKey=fixture-parser:fixture-paper-v1`；
  - seq14 **`vault.get` `payload:{}`，`finished:false`（保存返回时仍在途的 legacy 全库刷新）**；meta 已更新 `status:已读,tags:[orig,l01-saved]`，panelText 含“已保存标签和状态”。
- 旧产品源码 attribution：旧 `src/client/index.tsx:1892-1894` `refreshVault()` 调 RPC `vault.get`，`:2468` 在标签/状态保存 `result.status==='saved'` 后 `await refreshVault()`；新版该文件已无 `refreshVault`/`vault.get`。所以是旧客户端在成功保存后的真实额外全库扫描，非 mock 缺字段/协议拒绝。
- 新通过日志：`[L01] tags/status/progress saved; vault.get=0 throughout; library.query 1→2; row="A Reproducible Reading Fixture 已读 Ada Lovelace · 2026 · 上次第 2 / 2 页"; savedTagVisible=true`，用时 2188 ms。
- **边界**：旧断言在元数据保存后即失败，故本浏览器对照直接证明的是**旧标签/状态保存触发 vault.get**；旧测试后面的滚页进度保存、返回库 fresh query 未实际执行到，不能把这三段旧调用数都说成已观测。新版完整三段均为 0/新查询/行与 facet 更新，已通过。

## 4. E04 覆盖更新与整体判断

| P0 项（`docs/30` 共 8 项） | 本轮后状态 |
|---|---|
| T01 只翻译实际需要的块 | 第三批旧败新成已成立（浏览器 2/3 旧败 +1 两版过） |
| T02 翻页回来保留已收中文 | 审计基线已完成，无需制造旧败 |
| T03 让用户看到翻译在等什么 | 仅前包 Node `idle/empty` 子缺陷旧败新成；整项仍部分 |
| D01 禁止甲文草稿存乙文 | 第三批成立（真实临时 vault 2 探针） |
| D02 筛选后批量只作用于明确选中项 | 第四批成立（浏览器直接 2 条 +真实 vault 4 探针）；legacy 单篇兼容边界保留 |
| D03 只改标签保住页码/外部新标签 | **仍部分**：外部状态 delta 旧覆盖成立；600 ms 真实进度旧探针也零写通过（ERR_INTERNAL，非基线冲突），未形成全部子场景旧败 |
| R01 开合 AI/对照留在正在读段落 | 前包真实浏览器 4/5 旧败新成 +1 两版过；额外视觉/真实桌面边界未闭环 |
| **E01 按阶段记录首段等待时间** | **本轮新增 E01 旧败新成（适用范围须限定）**：真实浏览器证明旧阅读阶段事件全部缺失、新版 rAF 后可见 first-visible 与同 requestId 双语阶段通过；旧失败是“不具备阶段诊断能力”，不证明旧版报告了错误时间或绘制更慢。双语旧失败仅被阅读前置阻塞。E01 的更多采样/缓存/真实桌面时间边界未由本条证明 |

- 若按“每项至少有一条旧败新成（或 T02 基线完成）”粗口径，**P0 8 项现均有记录/完成对照**；但不能说 P0 已全部闭环：D03、R01 有上述子场景/覆盖限制，E01 仅显示诊断能力旧缺失 vs 新版正确，不等同每类真实等待/缓存/错误首段时间均验收。
- **P1 L01 新增一条真实浏览器旧败新成**：标签/状态保存后 legacy `vault.get`（旧）vs 全程零调用（新）。旧进度/返回段未执行到，不单独宣称已验证；L01 其它多连接/缓存边界仍未由此覆盖。
- **E04 整体仍部分完成，不能宣称闭环**：本轮补上 E01 自动阶段遥测的旧/新对照与 L01 保存扫描证据，但仍缺真实模型、真实 Obsidian 多进程并发、真实桌面 DPI/重载与人工验收；前包 R04 旧失败仅探针缺失、T09 旧全过也未形成旧败。P0 有记录不等于 E04 全验收通过。

## 5. 保留材料（`.tmp/e04f/`）

- `archives/{old-278b01c,new-9dbd272}.zip`；`old-278b01c/`、`new-9dbd272/`（独立 npm ci/build；旧归档复制新浏览器资产；诊断后旧 harness 已恢复原哈希）。
- `logs/archive-integrity.log`、`logs/harness-integrity.log`、`old-npm-ci.log`、`new-npm-ci.log`、`old-build.log`、`new-build.log`。
- `logs/old-e01l01-browser.log`、`logs/new-e01l01-browser.log`（正式）；`logs/old-e01l01-diagnostic.log`（只读插桩复跑）；`logs/old-diagnostics/`（3 JSON + 3 TXT 只读快照）；`logs/old-artifacts/`（旧正式失败 3 场景 PNG/TXT 共 6 文件）。
- `patches/old-run.original.mjs`、`patches/old-diagnostic-adaptation.diff`。
- 日志与截图仅含合成 fixture、合成标签/状态、测试断言与本地临时路径，无凭据、真实论文/用户数据；未调用真实模型或外部网络服务。
