# Wave 12 review — workspace/gateway dispose

Review scope: read-only inspection of current working tree (`HEAD 0939cef`,
code `c545bae`, uncommitted R12 dispose changes by audit-safety) and
independent targeted reruns. No main product/test/docs files modified by this
review. Logs: `.tmp/review-wave12dispose/unit.log`,
`.tmp/review-wave12dispose/stress5.log`.

## Verdict

- **No must-fix found in the dispose implementation or its tests.**
- Accept workspace/gateway dispose for the covered synchronous teardown,
  pending-index cancellation, in-flight batch abort-before-write, chat abort,
  and RPC cleanup scope.
- Non-blocking should-fix/residuals below: no cancellation of already-started
  native imports/uploads/translate/context/model calls; module-level warm
  cache + pending index are shared across gateway instances on the same root;
  cleanup exception safety; async-function wrappers throw synchronously after
  dispose; explicit dispose required when `ctx.effect` is absent.

## Independent verification

- Targeted unit 10 files **91/91 passed**:
  `workspace-dispose` 6, `host-plugin` 5, `chat-completion` 30,
  `workspace` 10, `workspace-rpc` 2, `workspace-obsidian` 4,
  `reading-progress-status` 2, `rpc` 23, `vault-scan` 2,
  `d01-d03-data-protection` 7.
- `workspace-dispose` repeated **5 rounds** (`.tmp/review-wave12dispose/stress5.log`):
  all `True` (6/6 each), no timer/rm flake observed.
- `npm run typecheck` exit 0.

## 1) Workspace dispose / lifecycle

- `workspace.ts:846-849` `disposeWorkspaceSnapshot(root)` calls
  `discardPendingWorkspaceIndex(root)` (delete pending entry + clearTimeout)
  and clears `warmSnapshot` only when its root matches. No disk write, no
  note mutation, idempotent.
- `createWorkspace` (`:1343-1351`, return `:2218-2269`):
  `touchedRoots` records every `activeRoot()` read; all public methods call
  `activeRoot()` (query/detail/all/recordReadingPosition/highlights/add/remove/
  saveAiExcerpt/updateProperties/updatePropertiesBatch/createProject/base
  status/install). `dispose()` sets `disposed=true` first, iterates touched
  roots → `disposeWorkspaceSnapshot`, clears touchedRoots, snapshots,
  selectionScopes, snapshotScopes, snapshotRoots, idempotent via disposed.
  All post-dispose calls throw `ERR_NOT_FOUND` (“工作区已释放…”).
- Root switching: touchedRoots accumulates old/new roots so dispose cancels
  both roots’ pending index entries; unit test with first pending write then
  switch/second query + dispose proves first index remains absent after wait.
- Pending index cancellation only discards derived cache (`workspace-index-v1.json`).
  Notes are written synchronously before index scheduling (`saveAiExcerpt`
  test checks note bytes unchanged), so no note loss; next cold read rebuilds
  derived state. Timer callback itself already guards entry/timer identity
  and is unref’d; dispose removes entry and clears timer before 100ms.
- Shared module-level state: `warmSnapshot` (`workspace.ts:735`) and
  `pendingWorkspaceIndexes` (`:792`) are per-module/root, not per
  `createWorkspace` instance. Disposing workspace A for root R cancels any
  pending index for R and drops warm R even if workspace B (another
  gateway/instance on same R) is still active. This only drops derived cache /
  a pending index write for B; B remains functional and rebuilds on query, no
  note loss/corruption. Classify as residual/should-fix (ownership/refcount or
  per-instance pending) rather than must-fix; not tested with two instances.

## 2) In-flight workspace batch / write boundaries

- `updatePropertiesBatch` (`workspace.ts:1798-1962`) yields with
  `await setImmediate` before each id, then checks batch signal and
  `selectionScopes.get(scope.token)` (root/criteriaHash/issuedAt/TTL). Because
  `workspace.dispose()` clears `selectionScopes`, the next yield sees missing
  scope, sets `aborted='scope-changed'`, pushes `scope-invalidated` skipped
  items for remaining ids, and stops. No further `updateProperties`/note
  writes; no new index timer.
- Test `dispose aborts an in-flight workspace batch before its next write`
  creates two real temp notes, starts batch, calls dispose synchronously
  before the first `setImmediate`, checks both skipped, note bytes unchanged,
  and no workspace-index file after 220ms. It tests abort before *any* item;
  it does not explicitly test dispose after first item persisted. Per-item
  synchronous `updateProperties` is atomic and cannot be interrupted by
  dispose; prior completed items remain saved, remaining are skipped—the
  expected “started action completes, boundary between items” semantics.
  Documenting that partial-prefix boundary would be useful (should-fix
  comment/test), not a correctness bug.

## 3) Gateway dispose / maps / chat / async safety

- `guardGatewayMethods` (`index.ts:105-127`) copies top-level function
  properties of gatewayCore and wraps each to throw `ERR_NOT_FOUND` after
  `disposed`; `workspace` is guarded by its own dispose; `vault` functions
  are wrapped in a nested guard. `dispose` itself is explicitly unwrapped and
  idempotent. New shares no `this` break: wrapper uses
  `Reflect.apply(value, core, args)`.
- `disposeGateway` (`:2108-2125`): sets disposed, marks all chat jobs
  cancelled and aborts their controllers before clearing map, clears
  inlineBriefOutcomes/summaryDrafts/nativeImporters, calls
  `workspace.dispose()`, replaces selectionCache with a fresh empty cache.
  Guards added at `rememberInlineBriefOutcome` (`:728`), nativeImporterFor
  (`:1012`), `startChat` after context await before job creation (`:1255`),
  and `generateSummaryDraft` after model await before draft map write
  (`:1584`), preventing key post-dispose backfill paths.
- Active chat test uses real temp vault + generated PDF and fake hanging LLM
  stream; dispose sets abort signal, stale `pollChat` rejects with
  ERR_NOT_FOUND. Chat completion test afterEach disposes gateways to clean
  timers. Async job after dispose only mutates its detached job object /
  sets done; it never reinserts into `chatJobs` (clear happens after abort;
  `chatJobs` no `set` in completion callback).
- Apply cleanup (`:2176-2223`): `ctx.effect` callback registers RPC; returns
  disposer that `cleanup?.()` (unregisters RPC handler), clears cleanup ref,
  then `gateway.dispose()`. Host-plugin fake context now stores/invokes
  effect teardown; test proves `ctx.disposed()===1` and stale handler
  `library.query` returns `ERR_NOT_FOUND`. Real Cordis ordering/exception
  behavior is not simulated.
- **Async/sync throw compatibility (should-fix/document):** `guardGatewayMethods`
  is a synchronous function that throws before calling original methods,
  including originally `async` methods (e.g. `gateway.translate`,
  `gateway.vault.set`, `workspace.updatePropertiesBatch` wrapper). Post-
  dispose direct callers using `promise.catch(...)` without try/catch see a
  synchronous throw instead of rejected Promise; RPC handler wraps dispatch
  in try/catch so protocol callers receive ERR_NOT_FOUND envelope (verified
  host-plugin), and tests intentionally assert synchronous throws. If public
  gateway API is used beyond RPC, consider returning `Promise.reject` for
  async functions or documenting sync rejection. No current internal caller
  breaks were found.
- **Cleanup exception safety (should-fix):** `cleanup?.(); cleanup=undefined;
  gateway.dispose()` will skip `gateway.dispose()` if the RPC disposer throws.
  Inner inject disposer also calls `cleanup?.()` without clearing the local
  ref, so a nested effect teardown plus outer cleanup could call cleanup
  twice if Cordis invokes both. Use try/finally + clear/idempotent guard.
  Existing fake/handle disposer does not throw; not reproduced failure.
- **`ctx.effect` absent:** apply does not auto-dispose gateway when host
  context has no `effect` hook; callers must explicitly `gateway.dispose()`
  (author noted). Residual API contract; Cordis plugin normally provides
  effect.

## 4) What dispose does NOT cancel / residual

- **Native importer in-flight:** `nativeImporters.clear()` drops handles but
  `createNativeImporter` has no abort/dispose API; an importFile/uploadFinish
  already started before dispose can continue analyzing/publishing a note/PDF
  after dispose. New import calls are rejected by guard/nativeImporterFor.
  Existing `UploadStore` (`host/vault/upload.ts:105+`) is not included in
  gateway disposal: active upload sessions/temp files remain in memory/on
  disk until abort by client or next stale cleanup (constructor/start), and
  no timer leak was observed (no interval in UploadStore). This is a
  documented residual/limitation, not an unguarded new-call path; started
  actions are not rolled back.
- **Translation/context in-flight:** top-level guard rejects new calls only;
  a translate/selection/context/summary model request already in flight may
  finish after dispose (some explicitly check disposed before writing maps;
  derived page/brief/context cache writes from started requests are not
  globally aborted). No note corruption; note durable writes that already
  started synchronously cannot be interrupted. Chat jobs are explicitly
  aborted; `askPaper`/prepareContext have no disposed check after await and
  can return results/work after dispose (non-writing residual).
- **Model/network calls**: no global abort for all in-flight model streams;
  only chat controllers aborted; timeout/unref timers continue bounded.
- **Tests**: 6 workspace-dispose tests use real temp vaults/files and real
  workspace store (only chat stream mock); good. No test for two workspaces
  same root, partial batch after first item, native import in-flight, or
  apply cleanup throwing; recommended follow-ups, none blocks acceptance.

## 5) Acceptance recommendation

Accept R12 workspace/gateway dispose as implemented for explicit teardown and
bounded cleanup: idempotent dispose, synchronous post-dispose rejection,
derived index timer cancellation across touched roots, in-flight batch
stop-at-next-yield, chat abort, and effect cleanup are verified by real tests.
State residuals truthfully: started native uploads/imports/translation
requests are not cancelled, module caches/pending indexes are global across
instances on same root (loss is derived cache only), async wrappers throw
sync after dispose, cleanup should be exception-safe, and callers without
`ctx.effect` must dispose manually. No must-fix found.
