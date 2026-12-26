# Wave 11 review — L01 Host legacy backing cleanup and overall L01 acceptance

Review scope: read-only inspection of current working tree (`HEAD 1a91ce0`,
code `1b07d38`, uncommitted R11 changes by audit-safety + reader client work)
and independent targeted reruns. No main product/test/docs files modified by
this review. Logs in `.tmp/review-wave11l01h/unit.log`,
`.tmp/review-wave11l01h/probe.log`, `.tmp/review-wave11l01h/browser-l01.log`.

## Verdict

- **No must-fix found in the R11 Host legacy-backing cleanup.**
- **Overall L01 can be closed as automatic acceptance complete within the
  matrix's fixture/mock scope**, provided the closing record states the two
  explicit residuals below: (a) public legacy compatibility/migration RPCs
  (`vault.scan/set/migrate`, `library.list/get/update`) are intentionally
  retained, not deleted; (b) real DSH injected-service lifecycle, real
  desktop/Obsidian, real PDF/model latency SLA are not measured (global real
  environment boundary, same convention as other accepted items).
- No remaining live `vault.get` / `library.page` / `host/vault/library`
  dependency was found in source, RPC, scripts, exports, tests or client.

## Independent verification

- Targeted unit 11 files **87/87 passed**:
  `reading-progress-status` 2, `vault-safety` 29, `vault-scan` 2, `rpc` 23,
  `workspace` 10, `workspace-rpc` 2, `workspace-obsidian` 4,
  `connection-recovery` 3, `legacy-exit` 1, `d01-d03-data-protection` 7,
  `vault-migrate` 4.
- Independent copy/rerun of the Host evidence probe under
  `.tmp/review-wave11l01h/probe.test.ts`: **1/1 passed**.
- `npm run typecheck` exit 0 on current tree.
- Browser filter `L01:` **6/6 passed** of current 115:
  - `[L01] tags/status/progress saved; vault.get=0 throughout; library.query 1→2; savedTagVisible=true`
  - `[L01-empty] library.query=1 detail=0 vault.get=0 library.page=0 rows=0`
  - `[L01-offline] offlineLogs=0 → ping=1 library.query=1 detail=1 vault.get=0 rows=1`
  - `[L01-query-retry] library.query=3 failedKeptRows=true manualRetryOk=true vault.get=0 library.page=0`
  - `[L01-pdf-open] pdfModuleLoads=1 paper.open=1 lastPage.get=1 pdfChunk=1 paper.page=0 library.query=0 vault.get=0`
  - `[L01-warm] rows=50 library.query=1→2 validationLimit=50 legacyScans=0`

## 1) Host cleanup safety / dead-code audit

- `host/index.ts` diff removes only: unused `LibraryQuery` type import,
  `collectLibraryItems/queryLibrary` import, `vault.get: async () => vaultInfo()`
  from the returned gateway object, and `libraryPage: async (query) =>
  queryLibrary(collectLibraryItems(...))`. `vaultInfo()` remains used by
  `vault.set` return; `buildVaultInfo/VaultInfo` untouched.
- Grep across `packages/research-desk/src`, `tests`, `scripts`:
  - `host/vault/library.ts` / `vault/library.js` has no remaining import;
  - `collectLibraryItems`, `queryLibrary`, `buildCounts`,
    `sanitizeDisplayTitle`, `LibraryPageResult` have **no remaining
    references** in the package; `LibraryQuery` only appears as unrelated
    client `LibraryQueryState` identifiers;
  - `gateway.vault.get`/`gateway.libraryPage` appear only as intentional
    legacy test/mock properties in `rpc.test.ts` (asserting the retired RPC
    does not call them) and historical docs/test mocks, never live source.
- Deleted `host/vault/library.ts` (182 lines) contained only
  `sanitizeDisplayTitle`, `collectLibraryItems`, pure `matchesCollection/
  matchesQuery/compareItems/buildCounts/queryLibrary`. No other module
  imported it; it was solely the unexposed backing for deleted
  `gateway.libraryPage`; new workspace/query paths use `vault/workspace` /
  `index-store` and client `library/query`.
- Deleted `tests/unit/vault-library.test.ts` (11 tests) tested only those
  deleted pure/helper functions (collection/search/sort counts/title
  sanitization/legacy row derivation). No surviving production caller uses
  them; workspace query/detail tests and browser L01 flows cover live
  behavior. This is dead-code test removal, not weakening live coverage.
- `vault-safety.test.ts` change removes only the `collectLibraryItems`
  expectation from the mixed test; its `scanVault` assertion remains, and all
  other safety coverage (safe ids/path guards/damaged notes skipped/summary
  corrupt refusal) remains **29 tests passed**.
- `shared/vault.ts` deletion is exactly `LibraryQuery` + `LibraryPageResult`,
  both referenced only by deleted backing/tests; retained `VaultInfo`,
  `LibraryCollection`, `LibrarySort`, `LibraryCounts`, `LibraryItem`,
  `VaultPaperSummary` still used by client/library types and RPC shapes;
  typecheck clean confirms no orphan imports.

## 2) Reading-progress test migration

- Old `gateway.libraryPage({collection:'reading'})` meant:
  `collectLibraryItems` derived `effectiveReadingStatus(fm.status,lastPage)`,
  filtered `status === '在读'`, returned matching items with `status`, plus
  global `counts.reading` / `counts.pending`.
- New test calls `gateway.workspace.query({statuses:['在读']})` and keeps every
  meaningful assertion:
  - exact matched ids `['legacy-progress']` (only reading item; unrelated not
    included);
  - item is `status:'在读'` despite legacy note frontmatter `待读`/last_page 2;
  - count replaced by `totalMatched:1` and `facets.status['在读']:1`;
  - old `counts.pending:0` preserved as `facets.status['待读']:0`;
  - note bytes unchanged after read/query (`readFileSync === before`).
- `statuses` dimension in workspace query is the current equivalent of the
  old reading collection; test explicitly checked legacy-progress derivation
  through `getNoteMeta` + query. Second `setLastPage` promotion/no-demotion
  test remains. `afterEach` now calls `invalidateWorkspaceSnapshot(vault)`
  before removing temp vault, clearing workspace saved-progress/index timer
  state to avoid Windows timer/rm race; tests pass (2/2).

## 3) Host evidence probe validity

- `.tmp/l01/l01-host-evidence.test.ts` (independent copy passed):
  - creates tmp `root/vault` directory before `createGateway` so config
    resolves only the temp vault (never auto-detects real user vault);
  - asserts `'libraryPage' in gateway === false`,
    `'get' in gateway.vault === false`;
  - asserts retained public compatibility: `list/get/vault.set/scan/migrate/
    updateMeta` functions, `list()=[]`, `get()=>undefined`,
    `updateMeta` rejects `ERR_LEGACY_RPC_DISABLED`;
  - asserts RPC_METHODS length 51, excludes vault.get/library.page, includes
    library.list/get/update, vault.set/scan/migrate, library.query;
  - spies on legacy `gateway.vault.scan` wrapper + `index-store.scanVault` +
    `note.parseNote`; empty cold `workspace.query({})` returns empty
    counts/facets with legacy calls 0/parse 0;
  - writes one valid temp note, invalidates snapshot, `workspace.query({fresh:
    true})` returns p1 with legacy calls 0; hot query returns p1 with parse 0,
    scan calls 0;
  - finally explicitly calls retained public `gateway.vault.scan()` and
    asserts legacy wrapper call increments and summary is returned.
  - afterEach restores spies and invalidates/removes temp vault; no real vault
    touched/leaked. This is valid evidence; it is in `.tmp`, not a permanent
    test (see should-fix).

## 4) Public compatibility surface (truthful residual)

Gateway still exposes and RPC_METHODS still includes:
- `vault.set` (validate path, ensure layout, write settings/switch vaultState),
- `vault.scan` (legacy `scanVault` note-summary read; no new client usage),
- `vault.migrate` (legacy library migration; can create/migrate user notes),
- `library.list` (empty stub), `library.get` (undefined/null), `library.update`
  (explicit `ERR_LEGACY_RPC_DISABLED`), plus `updateMeta` legacy reject stub.
These are deliberate compatibility/migration surfaces, not hidden backing for
normal L01 paths. Normal client no longer calls vault.get/library.page, and
new workspace startup/query/save flows do not call vault.scan/migrate.
Retiring these public APIs needs a separate compatibility decision; do not
claim “all legacy code deleted”.

## 5) Overall L01 acceptance recommendation

Combined evidence after R11:
- Retired RPC protocol/handlers: `RPC_METHODS` and `host/rpc` omit
  `vault.get`/`library.page`; rpc tests confirm rejected with zero backing
  reads; internal `gateway.vault.get/libraryPage` and `vault/library.ts`
  backing are now gone.
- Client saves/returns: browser L01 tag/status/progress replay records
  `vault.get=0` throughout, library fresh query after returning; reader
  `lastPage` reuse and PDF prewarm share one module load/chunk, no legacy
  scans/page RPC.
- Connection lifecycle (fixture/mock): `createRecoverableConnection` keeps
  one stable adapter lazily resolving `ctx.get('connection')` each call;
  3 unit tests prove unavailable→later service forwarding/signal/reject and
  `apply` injects stable adapter. Offline browser replay shows bridge/library
  failures with zero Host RPCs/no retry storm; manual bridge Retry does one
  ping + one library query + one detail and recovers; transient query failure
  keeps cached rows and manual Retry restores without legacy scans.
- Empty/warm/startup/read: empty vault one query, zero detail/PDF/legacy
  requests; warm remount cached 50 rows + one validation query, legacy scans
  0; Host evidence proves empty/hot workspace query uses workspace snapshot,
  not legacy scan/parse, while public scan still works; cold reader saves and
  return fresh state covered by existing+new browser replay.
- All independently rerun targeted tests/probe/browser filter pass; author
  reported full check 128 files/1282 tests and browser all pass (not fully
  rerun by this reviewer).

**Recommendation: mark L01 automatic acceptance complete (fixture/mock
scope), not still partial solely for real environment boundaries.** The
original matrix core (“启动只取一套论文库数据” + no legacy refresh/connection
recovery evidence) is now met and evidenced; remaining public compatibility
surfaces are explicit non-use/compat policy, and real DSH service availability
ordering/desktop/real PDF/model millisecond SLA are global real-environment
residuals for all items, not a specific missing L01 code/test requirement.
If the closure policy requires zero public legacy methods at all, L01 remains
partial by policy, not by bug—state that limitation clearly rather than
claiming deletion.

### Should-fix / residual

1. Promote `.tmp/l01/l01-host-evidence.test.ts` to a permanent isolated unit
   (with temp vault guard) so workspace→legacy separation cannot regress; not
   required for this acceptance.
2. Real desktop/Obsidian/DSH injected-service replacement during a live
   session, real PDF/model timings, and true network disconnect semantics are
   not proven by fixture offline/connection mocks; no millisecond SLA.
3. Retained public `vault.scan/set/migrate` and `library.list/get/update`
   compatibility/migration APIs are not removed; explicitly document in
   closure notes.
4. Reading-progress migration asserts facets/totalMatched equivalents, not
   old `counts` shape (old libraryPage removed); live workspace query
   dimension semantics tested by workspace suite.
