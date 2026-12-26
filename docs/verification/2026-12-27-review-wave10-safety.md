# Wave 10 复核结论：chat-completion 清理 flake + L01 legacy RPC 退役

- HEAD `6c84110`（task code `e6939d3`）；只读复核。主树产品/测试/docs 未由本复核修改。
- 初版证据与探针：`.tmp/review-wave10safety-independent/`（`review.md`、`probe.log`、`targeted-unit.log`、`chat-pressure-*.log`、`recheck-*.log`）。
- 修复方可复核边界：`.tmp/cleanup/round10-report.md`、`.tmp/cleanup/cache-flush-probe.test.ts`；其中 `.tmp/cleanup/node_modules` 仅探针运行用。

## 最终结论

- **chat-completion 清理 MUST-FIX：已解决（resolved，条件性）**。原 `invalidateWorkspaceSnapshot(root)` 传外层 mkdtemp、漏掉目标 vault pending timer；现已改为 `invalidateWorkspaceSnapshot(vault)`（`vault = path.join(root,'vault')`，与 gateway vaultRoot 一致）。单测/探针可验收；产品无 dispose 与测试自检缺项保留为 should-fix，不影响本 must-fix 关闭。
- **L01 legacy RPC 退役：可验收，无 must-fix**。协议方法/result/host handler 已一致的退役；真实 `ERR_NOT_FOUND` 且旧 backing 零调用。内部 legacy backing 与 docs 是已记录残余，不能宣称内部 legacy 全部删除。
- **should-fix（不阻塞本轮关闭，长期稳健）**：给 workspace/gateway 显式 dispose（flush-all 或 discard/cancel）并挂宿主卸载；给 chat teardown 增加根路径/清理自检断言，避免单靠无 orphan 压力结果证明 drain。

## 1. chat 修复复核

### 1.1 Must-fix 及修正

- 初版 afterEach `:139` 调 `invalidateWorkspaceSnapshot(root)`。真实 key 由 `saveAiExcerpt` 的 `options.vaultRoot()`（`workspace.ts:2217-2228`）决定：gateway `host/index.ts:589-593,647-650` → `path.resolve(vaultPath)` = `...\rd-chat-completion-xxx\vault`，非外层 root。
- `workspace.ts:794-799,833-838` 按精确 root flush/cancel/clear warm，因此原修复是 no-op。独立探针（真实 `createWorkspace` 预热→saveAiExcerpt→invalidate outer root）初版 **1 passed**：调用后 index absent，等待220ms后被未取消的100ms timer写出；日志 `.tmp/review-wave10safety-independent/probe.log`。
- 当前 diff：`chat-completion.test.ts:139` 已改为 `invalidateWorkspaceSnapshot(vault)`，与目标 key 完全一致；同步 `flushPendingWorkspaceIndex` 会 `delete pending + clearTimeout + writeStoredWorkspaceIndex`（同步 fs），并清除匹配 warm snapshot，之后才 `await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:20})`。
- `maxRetries:5/retryDelay:20` Windows Node rm 合法、保留作额外缓冲；不再是唯一屏障。A02 断言/时序/mock/beforeEach 未动。

### 1.2 修复后实跑（本复核）

- 独立复跑修复方 `.tmp/cleanup/cache-flush-probe.test.ts`：**3/3 passed, exit0**（`.tmp/review-wave10safety-independent/recheck-cleanup-probe.log`）：
  1. 外层 root 对照：invalidate 后 absent、180ms 后 index exists（证明原根因及探针有效）；
  2. 正确 vault：invalidate 后 index **同步 exists** 且含 Probe Paper；删除 index 后180ms不再出现（timer 已取消）；
  3. 正确 vault 清理后延迟 >100ms 再 rm：root/index 均删除，180ms后无迟到 JSON/重建。
- 本复核实跑 `tests/unit/chat-completion.test.ts tests/unit/rpc.test.ts`：**53 passed (30+23), exit0**（`.tmp/review-wave10safety-independent/recheck-chat-rpc.log`）。
- 修复方报告 15轮单文件压力 fail=0、42.3s、orphans-before=2/after=2/new=0；本复核另见先前初版6轮也无新 orphan，说明压力无 orphan 本身不能替代正确 root 证明。现有 `%TEMP%` 仍为旧2个 orphan（`rd-chat-completion-tcxtxz`/`rd-chat-completion-9JpLUI`），本次未新增/未清理它们。
- 先前针对14文件169 tests、typecheck exit0、四文件 biome exit0 在初版 diff 上通过；初版→修正仅测试 afterEach 实参及注释变化，修正后 chat/rpc 与 probe 已重跑通过。完整回归由主代理最终门禁再跑为准。

### 1.3 should-fix 残余（非阻塞）

- **产品 dispose**：`createWorkspace/createGateway` 不暴露 dispose；`host/index.ts:2115-2123` RPC 注销不 flush/cancel pending index 或清 warm。timer unref、writeStored 检查 cacheDir 并 catch 全部错误、仅写 disposable `.research-desk` cache，不重建已删除目录/不改权威笔记，所以不是数据丢失级 must。但若宿主卸载/切库后清理仍存在 cacheDir 的旧 vault，可能产生迟到缓存写；若验收要求长期生命周期无 post-teardown 写，应另立产品 patch 显式 dispose。本轮双方同意不 patch，列为长期 should-fix。
- **清理自检**：建议把 cache-flush-probe 的“外层 root漏 timer/正确 vault 同步 flush+cancel/延迟 rm 无重建”关键断言纳入长期测试守护，防止日后 root 变更回归；本轮探针已存在可作证据，但主单测本身仍只有压力/运行结果，无直接断言 timer 已清。
- 产品100ms timer 仍可能存在临时目录清理竞态，正确测试 afterEach 已 drain；不据此宣称产品生命周期完全闭环。

## 2. L01 legacy RPC 退役复核（可验收）

- `shared/rpc.ts`：RPC_METHODS 与 RpcResults 均移除 `library.page`/`vault.get`；移除 `LibraryPageResult` import。机器核对 RPC_METHODS **51** 项、host switch **51** cases，双向差集为空；RpcResults 43 keys 无已退役孤立键（其余原本未列 map 的方法为基线，非本轮引入）。
- `host/rpc.ts`：LibraryGateway.libraryPage、VaultGateway.get 删除；switch 删除 library.page 整块参数解析与 vault.get case；相关 imports 清理且 typecheck exit0。未知 endpoint 在 `:754-756` 进入 switch 前返回 `ERR_NOT_FOUND / 未知端点：<method>`；不会 require gateway/旧 backing。
- `tests/unit/rpc.test.ts`：2 legacy 用例替换为退役契约；legacyVault.get / legacyLibrary.libraryPage 各带计数器 spy，真实 handler 调用分别返回 ERR_NOT_FOUND、message 含方法名、reads 均0；library 旧形状用 `as unknown as LibraryGateway` 是接口删除后的合理测试构造。有效且未削弱。
- `src` 运行时代码不再调用/路由旧 RPC：仅 `host/index.ts:1041-1042` 的 vault 返回仍含多余 `get`，`:1106-1107` 仍含多余 `libraryPage` backing；`shared/vault.ts LibraryPageResult`、`host/vault/library.ts` 仍保留，`reading-progress-status.test.ts:68` 直接调 `gateway.libraryPage`。按“退役 RPC 协议/暴露面”达标；若要求删尽内部 legacy 实现/类型，则列为残余另做。
- `tests/browser/entry-workbench.tsx` 与 run 旧 mock/断言保留旧 method 名属测试守护，不是 runtime 暴露；docs/README/旧 verification 中历史描述由主代理后续更新，不应篡改旧证据。
- 兼容性：当前插件同版本 client/host，src 无旧调用；旧缓存客户端/第三方面方若直接调私有旧端点会收到明确 ERR_NOT_FOUND。若无混版本兼容合同则无需 shim，发布说明列变更即可。
