# Wave 11 独立复核：L01 客户端（connection-recovery / manual bridge retry / PDF open dedupe）

- 对象：当前 HEAD `1a91ce0` 上未提交 R11（非本代理改动）：新 `src/client/connection-recovery.ts`、`src/client/index.tsx`、`tests/browser/entry-workbench.tsx`、`tests/browser/run.mjs` 的 L01 部分、`tests/unit/connection-recovery.test.ts`。
- 只读复核，只写本报告与 `.tmp/review-wave11l01c/`；未改产品/测试/docs。
- **结论：未发现 must-fix。L01 客户端切片可自动验收通过（空库/离线手动恢复/查询瞬时失败/PDF 预热共享/热重挂均有真实回放）；整项 L01 仍有残余（PDF 打开无毫秒 SLA、5 个旧 RPC 仍公开、真实 DSH 断连/替换只有 mock 等），不应把客户端切片通过写成所有 L01 残余清零。**

## 一、实跑

- `npm test -w @local/research-desk -- tests/unit/connection-recovery.test.ts`：**3 passed**（`.tmp/review-wave11l01c/unit.log`）。
- `RD_BROWSER_FILTER='L01:' node packages/research-desk/tests/browser/run.mjs`：**6 passed / 0 failed / 115 total**（`.tmp/review-wave11l01c/browser-l01.log`）：
  - 旧 reader 保存/返回新查询 1 条仍通过；
  - 新增 empty、offline manual bridge retry、query transient retry、PDF prewarm share、warm remount 5 条均通过。
- `npm run typecheck -w @local/research-desk`：exit 0（`.tmp/review-wave11l01c/typecheck.log`）。
- 未独立重跑全量 115 browser / 全量 unit（依赖 lead 所述）；本次 L01 过滤和 typecheck 已独立验证。

## 二、connection-recovery 适配器

### 2.1 已核对通过

- `ClientConnection` 在本项目 `shared/rpc.ts:187-205` 只有 `rpc: { call(channel, endpoint, payload?, signal?) }` 与可选 `isLoopback?: boolean`；适配器返回这两项，满足插件实际注入契约，没有漏用到的 DSH 成员。
- **稳定身份**：`createRecoverableConnection` 每次调用只创建一个对象；`apply` 只在注册时创建一次 `connection`，传给 `main.inject` 与 `Workbench`，`LibraryWorkspace` 作为 session-store key 的身份稳定。callback `resolve` 每次 RPC 才调用 `ctx.get('connection')`，DSH 服务后到/替换对象时无需重新注册 slot。
- **this 绑定/参数**：adapter `call = async (...args) => { ... return await current.rpc.call(...args) }`。调用点仍是 `current.rpc.call(...)`，`this` 是当前服务自己的 `rpc` 对象（不是 adapter 的 rpc）；`channel/endpoint/payload/signal` 通过 rest 原样透传。即使调用方解构 `const call=connection.rpc.call; call(...)`，async arrow 不需要 this，单测也验证了。无参数重组/丢失 signal。
- **失败语义**：`resolve()` 抛错被 catch 成 undefined；`current===undefined` 或 `current.rpc.call` 非函数时 async 函数 rejection 为固定 `offlineMessage`（默认 `CONNECTION_UNAVAILABLE_MESSAGE`），不把 resolver 异常/路径等私有错误暴露给 UI；现有 `error instanceof Error ? error.message : String(error)` 显示安全文案。`isLoopback` getter 的 resolve/返回值都有 try/optional 防护，异常返回 undefined。
- **生命周期**：无 timer/interval/轮询/自动重试/模块全局可变状态；脱离服务时 `call` 立即拒绝，不会悬挂 promise（只有已拿到的真实 service call 自身的 promise 可能悬挂，透传 signal 由调用方取消；adapter 不额外排队）。`apply` 每次调用仍只创建自己的 adapter/locale 注册，未引入新的全局单例或重复注册。
- **证明**：3 条 unit 覆盖稳定对象、resolve 抛错/undefined、切换最新 service、旧 service 不再调用、signal 透传、malformed service、apply 注入同一 adapter 与默认文案；浏览器 offline 回放验证真实工作台中 ping/library 请求在离线时零 Host RPC，上线后手动重试只成功 ping 一次。

### 2.2 Should-fix（低风险健壮性/测试缺口）

1. **null/malformed 当前服务的防御不完整**：`connection-recovery.ts:24` guard 只有 `current === undefined || typeof current.rpc?.call !== 'function'`。若 `ctx.get('connection')` 返回 `null`（非 undefined，虽当前 DSH 约定通常为 undefined），`current.rpc` 会抛原生 TypeError，而不是固定离线文案；若 `rpc.call` getter 抛错也会泄漏原生错误。建议 `current === null` 同 undefined 处理，并把属性读取 guard 包在 try/catch 中回退 offlineMessage。单测尚未覆盖 null/rpc getter throw。
2. **默认离线文案在 apply 时固化**：`apply` 计算 `const offlineMessage=t('bridge.unavailable')` 字符串传给 adapter。若 locale 服务后挂载或用户切换语言，adapter rejection 仍是 apply 时的旧语言/回退 key。现有 `t` 本身也会在 apply 时捕获，属于原有架构边界；可在 adapter 接受 `() => string` 延迟取文案或接受此限制。
3. 单测未直接验证“真实 raw `call` 接收的 `this===current.rpc`”与“调用方解构 call 后保留 signal”；实现正确，但建议在 unit 用普通 function 记录 this 加一条断言，防未来改写为 `call.apply(null,..)` 回归。

## 三、桥接 manual retry / library recovery

### 3.1 已核对通过

- `useBridge` 返回 `{state,retry}`；`retry` 是稳定 `useCallback([])`，置 `loading` 后 `setPingAttempt(a=>a+1)`，effect 依赖 `[connection,pingAttempt,t]`，cleanup 置 `cancelled=true`。未引入任何自动 timer/轮询；retry 只在 error UI 手动点击触发。旧 ping 迟到/组件卸载因 cancelled 丢弃，新 attempt 覆盖旧；错误状态重新进入 error 仍正常，因为 `bridgeWasErrorRef` 在 effect 中标记。
- **只 ping 一次**：离线→在线点击 retry 后，旧 effect 已结束且 cleanup；新 effect 只发一次 `ping`。浏览器日志精确 `ping=1, library.query=1, detail=1`，随后等 250ms query 仍=1。
- `defaultTranslate = (key)=>key` 提升到模块常量；`const t = props.t ?? defaultTranslate` 身份稳定，避免每次渲染新建 fallback 触发 ping effect 重复执行；生产 `apply` 的 `t` 仍绑定 `locale.bind`，`props.t` 存在时优先。修复了旧 render 依赖 t 的真实重复 ping 风险。
- **重挂 LibraryWorkspace**：Workbench effect 在 bridge error 记 `bridgeWasErrorRef=true`；bridge 从 error→loading→ok 后只在 ok 且 ref 为 true 时清 ref 并 `setLibraryRecovery(g+1)`。key=`library-recovery-${generation}` 改变使旧 LibraryWorkspace 卸载/新实例挂载；adapter 身份未变，store 继续用同一会话 key，重挂复用会话并重新验证加载。只递增一次，ref 立即清零，不会无限循环；offline 回放错误区从有到无、旧 library query 错误消失、rows=1、errors=[]。
- 初始 bridge loading/error 时 LibraryWorkspace 仍在树中发起一次 query，被 adapter 在离线时拒绝（Host logs=0），所以能看到“读取论文库失败”；恢复后重挂新 query 一次成功。未破坏原冷启动“先出壳、单次 library.query、详情独立、无 legacy scans”的旧 L01 回放。
- `bridge.status==='error'` 时真实 `button[data-rd-bridge-retry="1"]`、文案“重新检查连接”、位于可见状态 section；`useBridge` 返回 state/retry 未改变 bridge 诊断/加载中 UI 旧状态。错误区 visibility 旧逻辑保留（inReading 隐藏、healthy 非开发隐藏）；离线回放断言 section display 非 none。
- `setConnectionOnline`/`pdfModuleLoads` 等仅存在 `tests/browser/entry-workbench.tsx` mock API 与 snapshot 中，不进生产源码；mock connection 用 `createRecoverableConnection` 复用生产结构，`state.connectionOnline` 只改变 mock resolve 返回，不改变 Workbench 业务分支。

### 3.2 Should-fix / 覆盖缺口（非 must-fix）

1. **retry 并发连点/在途卸载/替换代次无专门浏览器/组件断言**：实现靠 error 时按钮被 loading 替换 + cancelled cleanup 防住；快速双击（同一 tick 两次 retry）也不会重复 ping（React 批处理合并 attempt 增量一次 effect），但单测没有直接测 retry 并发/旧 promise 晚到不回写 loading 的状态。建议补一条确定性 deferred ping 测试：error→点 retry→旧/新 ping 乱序→只接受本次；确保未来改状态管理不回退。
2. **bridge error 期间 LibraryWorkspace 仍挂载并尝试一次离线 RPC**：这是现有布局+新 adapter 自然行为，offline 回放实测 Host logs0、无重试风暴，但会产生一次本地 rejected promise/错误状态；不是数据问题，语义上“错误区可显示库读取失败”正是新回放要验证的。若未来要求离线不渲染/不请求子视图，可另行 gate，非本轮缺陷。
3. `useBridge` 仅在 ping 失败时暴露手动 retry；bridge 曾 ok 后底层连接静默断开时不会自动感知，需 library/query 自身错误重试或用户库刷新触发 adapter 解析新服务。L01 要求手动恢复、不自动重试，边界符合；但“bridge 状态”不是持续连接健康监测，报告口径应明确。

## 四、PDF open / 预热去重

### 4.1 已核对通过

- `ensurePdfChunk` 保存单个 `pdfChunkPromiseRef`：已有 chunk 直接 resolved；已有 in-flight promise 复用；loader 非函数立即 rejected；成功缓存 `chunkRef`，失败清 promise 以便下次重试。依赖 `[]`，无每次 render 新 promise。
- idle prewarm effect 仅在 `opened===undefined && props.connection!==undefined && chunkRef===undefined && promise===undefined` 调度 requestIdleCallback/timeout；user click open 与 prewarm 都调用同一 `ensurePdfChunk`，无论谁先创建 promise 都只调用一次 `__RD_LOAD_CHUNK__`；open 的 `Promise.all([loadPdfBytes, ensurePdfChunk()])` 在 loader 慢时与 prewarm 共享。
- `loaderDelay=450` 回放：`pdfModuleLoads=1`（预热一次，点击后仍 1）、`paper.open=1`、`paper.lastPage.get=1`、`paper.pdfChunk=1`、`paper.page=0`、无 library.query/vault.get/library.page、errors=[]。打开后首屏 canvas painted 可见；打开未写 `paper.lastPage.set`。
- `refreshNoteMeta(paperId,epoch,knownLastPage?)`：仅当第三参 `!== undefined` 才用 `Promise.resolve(knownLastPage)`，否则仍 `paper.lastPage.get(...).catch(()=>null)` 回退。`null` 被故意视为已知（不会二次 RPC）；数值同样复用；`undefined`（open get 失败/catch 设 undefined）才二次回退。open 成功拿到 last 后在末尾传 `last`，与 `resumePageRef` 使用同一值，不改变实际续读页码。
- 除 open 外当前代码没有其他 `refreshNoteMeta` 调用；旧直接调用（两参）保持原双 RPC 行为。open lastPage.get 失败时回退第二 get 仍保留；第二 get 失败仍 `.catch(()=>null)` 语义不变。
- 预热/打开共享只覆盖 PDF renderer module 加载；`paper.open` 仍只发一次；首屏 page 来自 open 返回的 `page`；小 fixture 仅一个 pdfChunk，所以断言 chunk1 只证明该小 PDF 无重复请求，不宣称大 PDF 多 chunk 合并。

### 4.2 Should-fix / 残余

1. **stale `knownLastPage` 语义窗口**：open 在 bytes 下载/渲染前读取 `last`，而 `refreshNoteMeta` 的 `note.meta.get` 在 bytes 完成后才返回。若期间外部/其他进程保存了进度，noteMeta 可能是新状态而 `noteLastPage` 被赋成旧 last；用户随后保存状态会以旧 `expectedLastPage` 提交，Host 返回 conflict（安全，不会静默覆盖），但提示/确认框可能基于旧页码。旧实现第二读在 bytes 后稍新鲜，但也不是原子；建议在文档里说明复用值是 open 时点，或若 meta 可返回 last 则用同一响应，避免额外 RPC 同时更新。不是 must-fix：所有写都带 baseline，冲突保护仍在。
2. **大型 PDF 多 chunk 不在本回放覆盖**：`loadPdfBytes` 以固定块循环（fixture 4.7KB 只 1 块）；预热只去重模块加载，不减少真实多块字节读取，不能写“大 PDF 只 1 chunk”。本轮口径应为“renderer module 一次、open/page/进度一次、小 fixture chunk 一次”。
3. **PDF 打开毫秒 SLA 未测量**：回放只断言调用计数/可见 canvas，无 click→painted 时长阈值或真实桌面数据；L01 总体残余保留。
4. 若用户点击发生在 prewarm idle 回调前，共享 promise 路径由代码保证但新回放只测“预热已开始（loaderDelay 中）后点击”；建议补点击先于 idle/loader 开始的竞争用例。

## 五、新 5 条浏览器回放与旧覆盖

- 逐条核对：
  - `empty`：`library.query=1/detail=0/vault.get=0/library.page=0/paper.open|page|pdfChunk=0/rows0`，空态文案+提示可见、errors=[]，真实空响应 mock。
  - `offline`：离线 Host logs0，停 300ms 仍 0（无风暴）；线上后点 bridge retry，最终 ping1/query1/detail1/vault.get0/library.page0/paper.open0/rows1/errors[]，等待 250ms query 仍1；验证 error 文案消失 + 恢复。
  - `query-retry`：初次 query 成功后 queue 一次失败 query，点击刷新→2 条 query 且第2 failed，保留标题/行、显示“读取论文库失败…仍显示上次成功读取的内容”、无 bridge retry 按钮、等 300ms 不自动重试；点 danger 重试→第3条成功、错误消失、rows/title仍有、errors=[]，`library.query=3` 精确。
  - `pdf-open`：详见上，6 条调用计数断言 + canvas painted + errors=[]。
  - `warm-remount`：走 `library.html` mock `RD_LIB_TEST unmount/mount` 而非 Workbench offline recovery；断言 warm 重挂 query 1→2、cursor undefined、rows50、无 legacy。
- 既有 reader tag/status/progress L01 回放仍通过；其他 109 条未在本轮独立跑（lead 报告全量 115 正在/已跑），entry-workbench mock 的 `Object.hasOwn` 等价替换不影响语义。
- 测试缺口（should-fix，不阻塞）：真实 DSH connection 服务注册/释放/替换不是浏览器 E2E（mock 只切换 resolve）；无 bridge retry 双点/晚到竞态直接断言；无大 PDF 多 chunk、无打开时长 SLA；warm remount 测的是 LibraryWorkspace mock 而非 Workbench retry 重挂（后者由 offline 回放覆盖）。

## 六、验收建议与残余

- **L01 客户端切片：可自动验收通过，无 must-fix。** connection adapter 稳定身份/动态解析/原样参数与 this/安全离线文案/无 timer，manual bridge retry 只 ping 一次并触发 library 单次重挂，瞬时 query 失败保留缓存且手动恢复，PDF prewarm/open 共享一次模块加载且无 legacy scans，6 条 L01 回放全绿。
- **L01 整项仍建议“部分完成”**：客户端证据已完成，但 PDF 打开真实毫秒 SLA/桌面实测、大 PDF 多 chunk 口径、真实 DSH 连接服务断连/替换、以及 server 侧仍公开的 `vault.scan/set/migrate`、`library.list/get/update` 兼容面等需另记；不要把本次切片通过等同于 L01 全残余消失。
- Should-fix 汇总：null/malformed connection guard 文案；offline message 动态 locale（低）；knownLastPage 与后读 meta 的时点偏差/大 PDF 多 chunk/失败/并发回放补测；`this` 绑定 direct unit。均不影响本轮安全/功能验收。
