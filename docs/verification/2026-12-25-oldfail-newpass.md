# E04 旧版失败 / 新版通过对照证据（2026-12-25）

> **用途**：补齐 E04（P1）审计缺口“虽然有新版测试全绿，却没有旧版失败、候选版通过的可复跑对照记录”。本轮以两个干净的 `git archive` 归档为唯一被测源码，使用同一份探针分别在旧、新归档执行，原始日志与探针保留在 `.tmp/e04/`。  
> **源码边界**：旧 = `34747a4`（2026-12-25 只读审计基线，E04 判“部分完成”的提交）；新 = `482b43d`（本轮验证时 HEAD）。工作区中其他代理正在改写的未提交文件不在本次归档和新版结论内。本次未修改任何既有产品/测试/文档，未提交；只新增本证据文档与 `.tmp/e04/` 临时材料。

## 1. 结论摘要

| 目标 | 级别 | 旧归档 `34747a4` | 新归档 `482b43d` | 证据日志（`.tmp/e04/logs/`） |
| --- | --- | --- | --- | --- |
| **A02** 半截流被当完整回答并可存 AI 摘录 | P1 | **失败（2/2）**：silent EOF 与 `finish(kind=length)` 都 `created:true`，笔记被改 | **通过（2/2）**：两者 `ERR_VALIDATION`、`answer` 为空、笔记字节不变 | `old-a02-incomplete-save.log` / `new-a02-incomplete-save.log` |
| **E03** 外部修改被后续内部保存固化 | P1 | **失败（1 failed / 1 passed）**：对照通过；保存 p000 后 `fresh` 仍返回 `Original p002` | **通过（2/2）**：返回外部新标题 | `old-e03-external-overlap.log` / `new-e03-external-overlap.log` |
| **T07** 部分命中被简报/缺失块阻塞 | P1 | **失败（1/1）**：500 ms 超时，只发起挂起的 `brief` 调用 | **通过（1/1）**：约 8 ms 返回缓存 A，`pendingIds:["p1-b"]`，无模型调用 | `old-t07-partial-hit.log` / `new-t07-partial-hit.log` |
| **R05** 100 页/焦点 80 缩略图调度不收敛 | P1 | **失败（1/1）**：800 批上限耗尽仍不终止，已重复渲染，`maxRenders:794` | **通过（1/1）**：25 批终止、100 页各渲染一次 | `old-r05-thumbnail-convergence.log` / `new-r05-thumbnail-convergence.log` |
| **T03（补充，P0 子缺陷）** idle/empty+本地 total 误报“0/N 可读版式” | P0 | **失败（1/1）**：`右页已译 0/10 段 · 可读中文版式`、`canRedo:true` | **通过（1/1）**：`正在准备翻译 · 共 10 段`、`canRedo:false` | `old-t03-empty-state-mislabel.log` / `new-t03-empty-state-mislabel.log` |

- 必做四项（A02、E03、T07、R05）均有**旧失败 / 新通过**的实际运行日志，不只是代码阅读或推理。
- 追加的 T03 子缺陷是 **P0 中目前唯一有本轮旧/新双归档对照记录的场景**。它不是整项 T03 的完整验收。
- 所有探针都是确定性 Node/Vitest 组件或调度器级探针，不是真实 DSH 桌面、真实模型、真实 Obsidian 并发或真实浏览器 E2E；边界见第 5 节。

## 2. 干净归档与可重复运行

### 2.1 归档

| 角色 | 提交（完整 hash） | zip SHA-256 | 归档内受跟踪文件数 |
| --- | --- | --- | ---: |
| 旧版 | `34747a4232fbffd5a3ce1e0957918bc18949dbd2` | `8DFBB7EEE6941F24C8D4400089D0A8F38259F1B8DD7E2B989A3383FFF64CABAC` | 307 |
| 新版 | `482b43d92625af107d702a2d10d396d2ec4e24af` | `07C16FD742D10BE5040AB33225990731E4190A6F02441EE080406BB28D8A9AAA` | 313 |

- 归档目录：`.tmp/e04/old-34747a4/`、`.tmp/e04/new-482b43d/`；压缩包在 `.tmp/e04/archives/`；哈希与计数见 `.tmp/e04/logs/archive-integrity.log`。
- 使用 `git archive --format=zip <commit>` 从已提交对象直接导出源码（不从带未提交修改的工作区复制）；Windows 下用 `Expand-Archive` 解出。两个归档各自执行 `npm ci --prefer-offline --no-audit --no-fund`（均退出 0，日志 `old-npm-ci.log`/`new-npm-ci.log`）。归档无审查清单、无本机论文 PDF、无工作区产物。
- 探针只复制进**临时归档**的 `packages/research-desk/tests/unit/`（文件名带 `e04-...probe.test.ts`），真实工作区没有新增/修改这些测试文件。
- 两个归档归档文件数分别与既有基线（307）/新版受跟踪文件（313）一致；探针文件不计入这两个数。新版比旧版多出的 6 个文件来自 E05、测试与本轮修复。

### 2.2 探针与复制目标

| 目标 | 可复用探针源（本证据包） | 复制到每个归档 |
| --- | --- | --- |
| A02 | `.tmp/e04/probes/a02-incomplete-save.probe.test.ts` | `packages/research-desk/tests/unit/e04-a02-incomplete-save.probe.test.ts` |
| E03 | `.tmp/e04/probes/e03-external-overlap.probe.test.ts` | `.../e04-e03-external-overlap.probe.test.ts` |
| T07 | `.tmp/e04/probes/t07-partial-hit.probe.test.ts` | `.../e04-t07-partial-hit.probe.test.ts` |
| R05 | `.tmp/e04/probes/r05-thumbnail-convergence.probe.test.ts` | `.../e04-r05-thumbnail-convergence.probe.test.ts` |
| T03（追加） | `.tmp/e04/probes/t03-empty-state-mislabel.probe.test.ts` | `.../e04-t03-empty-state-mislabel.probe.test.ts` |

### 2.3 复跑命令

从仓库根目录开始（示例为旧归档，新归档将路径换成 `new-482b43d`）：

```powershell
git archive --format=zip -o .tmp/e04/archives/old-34747a4.zip 34747a4
Expand-Archive -LiteralPath .tmp/e04/archives/old-34747a4.zip -DestinationPath .tmp/e04/old-34747a4 -Force
Push-Location .tmp/e04/old-34747a4
npm ci --prefer-offline --no-audit --no-fund
Copy-Item -LiteralPath '..\probes\a02-incomplete-save.probe.test.ts' -Destination 'packages/research-desk/tests/unit/e04-a02-incomplete-save.probe.test.ts'
# 其余探针同理复制；然后在包目录执行：
Push-Location packages/research-desk
npx vitest run tests/unit/e04-a02-incomplete-save.probe.test.ts
npx vitest run tests/unit/e04-e03-external-overlap.probe.test.ts
npx vitest run tests/unit/e04-t07-partial-hit.probe.test.ts
npx vitest run tests/unit/e04-r05-thumbnail-convergence.probe.test.ts
npx vitest run tests/unit/e04-t03-empty-state-mislabel.probe.test.ts
Pop-Location; Pop-Location
```

新归档同样复制 5 个探针并执行同一组命令即可复跑。`new-*`/`old-*` 日志为完整 stdout/stderr 重定向（含 Vitest 的断言失败栈，不只是成功摘要）。运行时环境：Windows、Node.js v24.16.0（本机）、Vitest v5.0.5、归档内 `node_modules` 由各自 lockfile 安装。

## 3. 逐项对照

### 3.1 A02（P1）：静默 EOF / `finish(kind=length)` 的半截回答不得保存

- **旧问题根因**：`startChat` 在 `for await` 自然结束且无 error 时把部分文本写进 `job.answer`，未要求显式终止 `finish(kind=stop)`，也不拒绝 `finish(kind=length)`；`saveAiExcerpt` 按同一文本匹配后写入笔记。修复提交 `f671071`、`5e3b903`。
- **同一探针断言**：在旧/新归档分别运行 `a02-incomplete-save.probe.test.ts`。输入 2 页合成 fixture，模拟两条真实流：只 yield `text-delta:"半截回答，尚未完成。"` 后静默 EOF；以及再 yield `finish {kind:'length'}`。随后用相同 `question/mode/answer/savedAt` 调用公开 `gateway.saveAiExcerpt`，并逐字节比较保存前后的 `<id>.md`。
- **期望（新版）**：status 有 error 且无 `answer`；保存被拒 `ERR_VALIDATION`；笔记字节完全不变且不包含半截回答。旧版若可保存则探针失败。
- **旧归档关键原始输出**（`old-a02-incomplete-save.log`）：

```text
[E04 A02 silent-eof] {"kind":"silent-eof","statusDone":true,"statusAnswerPresent":true,"statusText":"半截回答，尚未完成。","saveOutcome":{"outcome":"resolved","result":{"created":true,"marker":"b73207ab3acf2d762f71"}},"noteUnchanged":false,"noteContainsPartialAnswer":true}
[E04 A02 length-finish] {"kind":"length-finish","statusDone":true,"statusAnswerPresent":true,"statusText":"半截回答，尚未完成。","saveOutcome":{"outcome":"resolved","result":{"created":true,"marker":"b73207ab3acf2d762f71"}},"noteUnchanged":false,"noteContainsPartialAnswer":true}
Tests  2 failed (2)
```

- **新归档关键原始输出**（`new-a02-incomplete-save.log`）：

```text
[E04 A02 silent-eof] {"kind":"silent-eof","statusDone":true,"statusError":"模型流意外结束：没有收到终止 finish，本次回答不完整，不能作为完整回答保存","statusAnswerPresent":false,"statusText":"半截回答，尚未完成。","saveOutcome":{"outcome":"rejected","code":"ERR_VALIDATION","message":"[object Object]"},"noteUnchanged":true,"noteContainsPartialAnswer":false}
[E04 A02 length-finish] {"kind":"length-finish","statusDone":true,"statusError":"模型输出被截断（finish: length），本次回答不完整，不能作为完整回答保存","statusAnswerPresent":false,"statusText":"半截回答，尚未完成。","saveOutcome":{"outcome":"rejected","code":"ERR_VALIDATION","message":"[object Object]"},"noteUnchanged":true,"noteContainsPartialAnswer":false}
Tests  2 passed (2)
```

说明：`message:"[object Object]"` 只是探针对 `appError` 普通对象的捕获展示方式；断言检查的是真实错误码 `ERR_VALIDATION`、状态、保存前后笔记字节与半截内容不存在。新版仍保留 `status.text` 作为未完成草稿显示，但不作为可保存 `answer`。  
**覆盖范围**：自测覆盖静默 EOF 与 `length` 两条半截流、保存拒绝和笔记不变；不覆盖伪造引用前缀（属于后续 `5e3b903` 的保存问题绑定，已有新归档单测）、客户端无 RPC 总超时、真实模型流。两版相同的 `renderNote` 模板初始即有空的 `## AI 摘录` 标题，因此探针断言“半截回答不在笔记中 + 文件字节不变”，不把空模板标题误当保存成功。

### 3.2 E03（P1）：外部改 B 后，保存 A 不得固化旧 B 或旧指纹

- **旧问题根因**：内部保存只更新快照中的目标笔记，却按当时整目录磁盘内容重算指纹；外部改过的 p002 仍在旧快照里是旧内容，新指纹配旧内容，`fresh` 也被骗过。修复提交 `2240fbd`（仅目标笔记唯一变化时增量补丁，否则失效回退）。
- **同一探针断言**：`e03-external-overlap.probe.test.ts` 与审计探针相同场景：3 篇笔记的 workspace；先 `query()` 建立快照；外部把 p002 标题改为更长的新标题；内部 `recordReadingPosition('p000', 2)`；最后 `query({fresh:true})` 必须返回外部新标题。对照用例只做外部修改后 fresh 查询，两版都应通过。
- **旧归档关键原始输出**（`old-e03-external-overlap.log`）：

```text
[E04 E03 regression] {"observedTitle":"Original p002","expectedTitle":"Externally renamed p002 with longer title"}
AssertionError: expected 'Original p002' to be 'Externally renamed p002 with longer title'
Tests  1 failed | 1 passed (2)
```

- **新归档关键原始输出**（`new-e03-external-overlap.log`）：

```text
[E04 E03 regression] {"observedTitle":"Externally renamed p002 with longer title","expectedTitle":"Externally renamed p002 with longer title"}
Tests  2 passed (2)
```

**覆盖范围**：归档对照明确证明外部修改不再被内部保存固化，对照同时证明探针/环境本身能看到外部修改。只覆盖该 P1 正确性子缺陷；E03 仍部分完成（每次保存仍全目录 stat+整索引重写、批量写入未合并、项目 patch 仍全量扫描、无真实并发磁盘压力测试）。

### 3.3 T07（P1）：部分缓存命中先返回已接受块，不被挂起的简报调用阻塞

- **根因/修复**：旧版热路径先查缓存，但只在整个请求都不缺块时提前返回；只要有缺失块就落入简报/模型路径，已接受的 A 被搁置。新版 `a174b36` 先读缓存并对未完成块返回 `pendingIds`；`926fc18` 进一步要求客户端显式发送 `acceptDeferredPartial:true`，避免默认改变旧客户端语义。新归档的客户端实际在 `src/client/bilingual/mirror-page.tsx:494` 发送该字段（类型见 `src/shared/translate.ts:76`），旧归档全源码 0 命中。旧版 `34747a4` 不认识此字段，仍读 `request` 的已知字段并保持旧行为。因此**同一份探针、同一个请求体**可以在两版都运行并区分旧 bug/新能力。
- **探针**：`t07-partial-hit.probe.test.ts` 在临时 vault 写入 1 页合成正文，用真实 `translateInlineAttempt` 只给 A 播种有效缓存；再新建 `createGateway`，其唯一模型服务在收到任何简报请求时永久挂起（不 resolve）。调用 `gateway.translateInlineAttempt(id,{...units:[A,B],acceptDeferredPartial:true})`，用 500 ms `Promise.race` 判断是否及时返回并记录模型调用类型。
- **旧归档关键原始输出**（`old-t07-partial-hit.log`）：

```text
[E04 T07 partial-hit] {"outcome":"timeout","elapsedMs":505,"calls":["brief"]}
AssertionError: expected 'timeout' to be 'resolved'
Tests  1 failed (1)
```

- **新归档关键原始输出**（`new-t07-partial-hit.log`）：

```text
[E04 T07 partial-hit] {"outcome":"resolved","elapsedMs":8,"calls":[],"units":[{"id":"p1-a","zh":"该方法有效。"}],"missingIds":["p1-b"],"pendingIds":["p1-b"],"cached":true}
Tests  1 passed (1)
```

新版耗时约 8 ms（单次本机运行值，仅说明未被挂起简报阻塞，不是延迟基准/SLA），零模型调用，已缓存 A 先返回，B 只列 pending。  
**覆盖范围**：证明 Host 网关热路径的旧阻塞与新提前返回；不覆盖真实 React 客户端合并 `pendingIds`/重排、旧客户端**不发送**新字段时走完整旧协议的兼容性（该分支的新版单元证据存在，但不在本次双归档探针内），也不覆盖每次简报仍重读全文、领域/术语变化、真实模型耗时。T07 仍按部分完成计。

### 3.4 R05（P1）：100 页、焦点第 80 页的缩略图调度必须终止且不重复

- **对比方式**：同一份 `r05-thumbnail-convergence.probe.test.ts` 在两份归档运行，断言完全相同：最多 25 批（`ceil(100/4)`）、正常终止、总计 100 次渲染、100 个不同页、每页 `maxAttempts=1`、`maxRenders=1`、保留 24、无下一批。
  - **旧归档**没有调度器类；探针在 800 批安全上限内逐行模拟旧 `index.tsx:3055-3076` effect：调用归档自己的 `orderThumbnailPages(total, focus, loaded, failed).slice(0,4)` → 合成渲染 4 页 → `retainThumbnailsNear({...thumbs,...batch}, focus,24)` → `loaded = new Set(retained keys)`。这正是把“保留 24 张”误作“已加载集”的旧循环；不是新实现自证，也不含新调度器。
  - **新归档**调用实际导出的 `ThumbnailScheduler`（默认每批 4、保留 24），循环 `nextBatch()` → `completeBatch()`，量取其 `attemptsOf/rendersOf/retained/stats`。
- **旧归档关键原始输出**（`old-r05-thumbnail-convergence.log`）：

```text
[E04 R05 thumbnail scheduling] {"implementation":"baseline 34747a4 loop simulation using its real queue exports","totalPages":100,"focusPage":80,"safetyCap":800,"batches":800,"terminated":false,"totalRenders":3200,"uniquePagesRendered":28,"maxAttempts":794,"maxRenders":794,"retainedCount":24,"pendingNext":[92,93,67,94]}
AssertionError: expected 800 to be less than or equal to 25
Tests  1 failed (1)
```

即达到 800 批人为安全上限仍未终止；只渲染过 28 个不同页，却共请求 3200 次，最频繁页被渲染 794 次，且下一批仍是 `[92,93,67,94]`。旧实现会无限重渲染，不能完成任务。

- **新归档关键原始输出**（`new-r05-thumbnail-convergence.log`）：

```text
[E04 R05 thumbnail scheduling] {"implementation":"HEAD 482b43d real ThumbnailScheduler","totalPages":100,"focusPage":80,"safetyCap":800,"batches":25,"terminated":true,"totalRenders":100,"uniquePagesRendered":100,"maxAttempts":1,"maxRenders":1,"retainedCount":24,"pendingNext":[]}
Tests  1 passed (1)
```

**覆盖范围**：证明调度逻辑旧无限循环、新有界终止且每页最多一次。新浏览器套件另有 4 条真实 Workbench R05 回放（记录见新版 `docs/verification/2026-12-25-implementation.md`），但本次未把浏览器套件在两版重跑；旧侧是忠实循环模拟而非旧浏览器 UI。不覆盖物理中止在途 PDF.js 缩略图渲染（新版也只在完成后拒收/丢弃当前批的中间结果）、真实 GPU/耗时。

### 3.5 T03 追加对照（P0 子缺陷）：`idle/empty + total>0` 不得谎报已译 `0/N`

- **目的**：在必做四项之外，给出至少一条 P0 类缺陷的旧败新成归档记录，并明确它只关闭 T03 的一个可复现缺陷，不等于整项 T03。
- **探针**：`t03-empty-state-mislabel.probe.test.ts` 输入与审计旧探针完全一致的工具栏快照：新会话 phase `empty`、工具栏 `state:'idle'`、`translated:0,pending:0,failed:0,total:10,inFlight:0`，即媒体门控/`setUnits` 尚未同步但本地已知 10 块。旧版会显示已完成版式并可重译；新版修复提交 `8f3dc2d` 将其判为准备态。同一纯函数 `inlineToolbarModel` 两版签名一致，探针相同。
- **旧归档关键原始输出**（`old-t03-empty-state-mislabel.log`）：

```text
[E04 T03 idle-empty-total10] {"sessionPhase":"empty","label":"右页已译 0/10 段 · 可读中文版式","tone":"normal","busy":false,"canRedo":true,"canRetry":false}
AssertionError: expected '右页已译 0/10 段 · 可读中文版式' to be '正在准备翻译 · 共 10 段'
Tests  1 failed (1)
```

- **新归档关键原始输出**（`new-t03-empty-state-mislabel.log`）：

```text
[E04 T03 idle-empty-total10] {"sessionPhase":"empty","label":"正在准备翻译 · 共 10 段","tone":"busy","busy":false,"canRedo":false,"canRetry":false}
Tests  1 passed (1)
```

**覆盖范围**：只覆盖状态误报与虚假 `canRedo`；不覆盖真实媒体等待/断网/限流/部分失败错误摘要/整页浏览器交互。T03 仍部分完成。

## 4. E04 覆盖状态：P0 中哪些已有，哪些仍缺

`docs/30` 定义 8 项 P0：T01、T02、T03、D01、D02、D03、R01、E01。E04 验收要求“每个可复现 P0 缺陷都要有旧版失败、候选版通过的对照记录”，并覆盖慢响应、乱序、断网、按键、连续滚动、缩放、重新挂载等；开发构建与桌面重载分别记录。按这一口径：

| P0 项 | 现状（对照旧审计/实施记录） | 本轮 `34747a4 → 482b43d` 旧败新成档案 | E04 判断 |
| --- | --- | --- | --- |
| **T01** 只翻译实际需要的块 | 仍部分完成：媒体晚到先译/只补缺未实现；真实两表组件回放缺 | 无 | **缺**；无可归档新通过证据 |
| **T02** 翻页回来保留已收中文 | 审计基线已明确完成；非当时待修缺陷 | 不适用；未为已有通过项制造旧版失败 | 无需按缺陷补，但不算新增对照 |
| **T03** 让用户看到翻译在等什么 | 部分完成；本轮修了 idle/empty 误报与错误摘要，简报/缓存/首批仍合并，断网/限流回放少 | **仅 idle/empty 0/N 误报子缺陷**：3.5 有旧失败/新通过（单测） | **部分已有，仍不足**；不能关闭整项 |
| **D01** 禁止把甲稿存到乙文 | 仍部分完成：服务端只覆盖 AI 摘要草稿；override 后二次改写 TOCTOU、无 A→B→A 真实回放 | 无（本轮未做 D01 探针） | **缺** |
| **D02** 筛选后批量只作用于明确选中项 | 仍部分完成：服务端不校验选择/作用域、批量中途不随筛选中止、无真实 Ctrl 选 A/B 零写入回放 | 无（本轮未做 D02 探针） | **缺** |
| **D03** 只改标签保住页码/外部新标签 | 仍部分完成：状态 delta 无基线冲突、旧 `note.meta.set` 仍在、无 600 ms 真实并发回放 | 无 | **缺** |
| **R01** 开合 AI/对照留在正在读的段落 | 仍部分完成；新版有代码与 5 条真实浏览器回归、独立复核报告通过，但未在旧归档执行同场景 | 无（新版单侧证据不满足“旧失败/新通过记录”） | **缺旧败归档**；不能拿新版全绿替代 |
| **E01** 按阶段记录首段等待时间 | 仍部分完成；诊断/首次文本读取计时已有新版证据，但 first-paint 是 DOM 提交非进入视口、缺 click/extract-start，旧版对照未归档 | 无 | **缺**；且项未闭环 |

补充说明：

- P0 的 8 项中，**只有 T03 的一个子缺陷在本证据包中有实际“旧失败、新通过”双归档日志**；T02 是审计基线已完成项，不需要旧版失败；其余 T01、D01、D02、D03、R01、E01 的 E04 口径对照记录仍缺。
- E04 还要求慢响应、乱序、断网、按键、连续滚动、缩放、重新挂载及开发构建/桌面重载分开记录；本证据包是确定性单元/调度探针，只覆盖功能因果与调度收敛，不替代上述浏览器/桌面矩阵。
- 可选的 **A04 旧/新浏览器回放未纳入本轮**；D01/D02 仍缺新通过实现，未制作旧/新探针。这两项不影响上述必做四项的完成，也不改变 E04 的缺口结论。

## 5. 残余边界与 E04 结论

1. **E04 仍为部分完成**：本轮补上 A02、E03、T07、R05 四项 P1 的实际旧败新成记录，并额外覆盖 T03 一个 P0 子缺陷；但 P0 层面仍不足以满足“每个可复现 P0 缺陷都有旧败新成归档”，也没有真实 DSH 桌面重载、真实模型或真实 Obsidian 并发/浏览器全矩阵对照。
2. **不是真实浏览器**：5 个探针均在 Node/Vitest 中运行；即使旧/新实现引用真实前端纯逻辑或调度器，也没有在真实 Chromium 中跑旧/新浏览器用例。R05 旧版是依据归档源码的精确循环模拟；A02/E03/T07 的 Host 逻辑真实执行于归档源码；T03 是真实两版工具栏纯模型输出。
3. **测试环境固定**：干净 `git archive`、归档内独立 `npm ci`、不读取主工作区源码；任何后续修复提交不会改变本次结果。若要在更新后的 HEAD 复验，应重新归档并重新生成/更新旧新比对，不应把本文件的 `482b43d` 结论外推到未归档的工作区改动。
4. **隐私/边界**：探针与日志只使用合成 fixture、临时目录和固定测试问题/半截文本，不涉及本机论文 PDF、真实 vault、凭据或真实模型调用。A02 的 `[object Object]` 是探针捕获展示细节，同日志可用 `code:"ERR_VALIDATION"` 与行为断言核对。
5. **保留与复核**：`.tmp/e04/probes/` 有可复制探针；`.tmp/e04/logs/` 有全部原始输出；`.tmp/e04/archives/` 有归档 zip/tar；`.tmp/e04/logs/archive-integrity.log` 有提交、哈希和文件数。该目录为临时材料，不在本次提交的文档路径内；如需要长期归档，应由主代理决定是否另存或纳入版本库（本次按职责未改其它路径、未提交）。
