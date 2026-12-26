# Wave 7 reader review — L01 / E01

Scope: independent read-only review of the main working tree at `278b01c` plus
the uncommitted R7 changes owned by audit-reader. No main product/test/docs
files were edited by this review. Evidence logs are in
`.tmp/review-wave7reader/`.

## Verdict (updated after re-review, 02:32)

- **L01**: The R7 deletion of Workbench `vault` / `vaultStatus` / `refreshVault`
  is safe for the product path; **no product must-fix regression** was found.
  Label/status/progress saves are `vault.get`-free in code and the deterministic
  replay passes. `audit-reader` has fixed the earlier mock weakness: the
  library mock now derives rows/facets from `noteMetaFor`, and the replay
  asserts the returned row shows `已读` / `上次第 2 / 2 页` and the sidebar tag
  facet contains `l01-saved`. The narrow slice “reader save no longer rescans
  via vault.get; returning library displays fresh tags/status/progress” is now
  **automatically accepted**. L01 as a whole remains **partially complete**
  (legacy routes/interfaces and connection-recovery/hot-empty-offline residuals
  are outside this R7 evidence).
- **E01**: `audit-reader` has fixed the earlier must-fixes **M1–M4** (fresh-only
  MirrorPage attempt; stale async extract checks; target-page-only reading rAF;
  explicit source-canvas-painted predicate), and added a warm-remount replay
  assertion (`events 16→16`, `rpc 2→2`). These are **resolved** by code
  inspection and the targeted rerun. **Residual (口径)**: E01's “off = zero
  UUID” is still only true for `PageAttemptTracker`; `PageTranslationSession`
  still constructs a UUID while diagnostics are off (pre-existing T09b code).
  Front-end diagnostic `Date.now()`/work is now gated on the reporter. E01
  fresh/warm-remount synthetic flows can be accepted; real first-screen
  duration / real model / desktop timing remains unmeasured, and redo/retry
  still has no click-stage capture (should-fix, outside claimed fresh path).

## Independent reruns (02:08–02:14 local)

- `npx vitest run tests/unit/client-diagnostics.test.ts tests/unit/diagnostics-pipeline.test.ts`
  → **2 files / 19 tests passed** (`client-diagnostics` 9 tests,
  `diagnostics-pipeline` 10 tests). Log:
  `.tmp/review-wave7reader/e01-unit-review.log`.
- `RD_BROWSER_FILTER='L01:|E01:' npm run test:browser` in the current package →
  **4/4 matched tests passed** (not 10; this filter matches exactly the four new
  L01/E01 test names in the current main `run.mjs`, while total tests = 98).
  Log: `.tmp/review-wave7reader/b7-browser-reader-review.log`.
  Observed:
  - E01 reading: `click→extract-start→extract-end→canvas-ready→first-visible`,
    paintedFrame=31, firstVisibleFrame=32, intersects=true.
  - E01 diagnostics off: `diagnostic calls=0 events=0`.
  - L01: `vault.get=0`, `library.query 1→2`.
  - E01 translation: `click→request-start→extract-start→extract-end→canvas-ready→layout-ready→queue-start×2→first-paint→first-visible→page-end`,
    zhFrame=26, firstVisibleFrame=27, visibleZh=5, canvasPainted=true, rpc=2.

(The earlier stated “10/10” targeted browser run must have used a wider filter /
older test set; the current exact `L01:|E01:` filter has 4 matching tests.)

## L01 review

### What R7 actually changed / what is safe

- In `src/client/index.tsx`, R7 removed only:
  - `VaultInfo` import, `vault` and `vaultStatus` React states,
  - `refreshVault()` (`rpc('vault.get')`) and its call after successful
    `paper.properties.update`,
  - the now-unused dependency.
- At `HEAD` these values were never rendered or passed anywhere in the current
  Workbench: `vault` only had `setVault`, `vaultStatus` only `setVaultStatus`.
  `LibraryView` (the legacy component that still accepts `vault`/`vaultStatus`)
  is not imported by the product; it is only exercised by its unit test.
- Metadata save error handling is untouched: the `try/catch` around
  `updatePaperProperties` still sets the visible `metaStatus` error/pending
  branch. Removing `refreshVault` only removes the follow-up `vault.get` whose
  failure previously wrote the unused `vaultStatus`; no user-visible reader
  error/status is lost.
- Progress save (`paper.lastPage.set`) never called `refreshVault`; it remains
  `vault.get`-free.
- Returning from reader unmounts library and remounts `LibraryWorkspace`,
  whose own mount query calls `library.query`; the replay observes query count
  1→2 and no `vault.get`.
- Current product client has no `vault.get` call sites (`git grep` only finds
  the shared RPC type map, legacy `LibraryView` prop definition/tests, and Host
  side); no other `vault.get` client reference was missed.

### L01 findings

**L01-S1 (should-fix — test evidence overclaims fresh state).**
`tests/browser/entry-workbench.tsx` returns the module-level
`workspacePageResult` / `workspaceDetail` for every `library.query` /
`library.detail` (lines ~486–515, 712–715); those fixtures permanently contain
`tags:['fixture'], status:'待读', lastPage:1` and ignore `noteMeta` updates.
The new L01 test (run.mjs ~12306–12460) only asserts `libraryQueries` increased,
`view==='library'`, row exists, and `vault.get===0`; it never asserts that the
returned list/detail displays `l01-saved` / `已读` / page 2. Therefore the log
line “returning to library queries fresh state” is stronger than the measured
evidence. Fix: make the mock derive workspace paper/detail from `noteMetaFor`
(or update its static fixture on save) and assert the returned rows/tags/status
show the new values.

**L01-S2 (should-fix — error-retention/empty or connection recovery not added).**
The replay only covers happy-path saves and normal return. It adds no
disconnect/empty-library/hot-start/PDF-open timing measurement; the matrix's
pre-existing L01 residuals (no-connection recovery, legacy protocol/route
leftovers) are not closed by this diff. Keep L01 as partially complete unless
those are covered elsewhere/out of R7 scope.

### L01 residual/interfaces

- `vault.get` / `library.page` routes remain in `shared/rpc.ts` and Host
  (`host/rpc.ts` / `host/index.ts`); legacy `LibraryView` still exposes
  `vault?: VaultInfo` and `vaultStatus: string`. This is repository/interface
  residue, not a current Workbench call path; R7 deliberately removes only the
  reader-side dead refresh. Summary/highlight paths do not call `vault.get`
  (audited grep; no R7 change there).

## E01 review

### What is real / passing

- `PageAttemptTracker` (client-diagnostics.ts:139–291) is clean in isolation:
  `begin()` checks `diagnostics.isEnabled` before `now()`/`createRequestId()`;
  handles are tied to the state object so superseding/cancel/disable rejects
  stale handles; duplicate extract/canvas/first-visible milestones are dropped;
  `firstVisible` requires prior `canvasReady`; only allow-listed fields go
  through `ClientDiagnostics.report` (`sanitizeDiagnosticFields` drops
  title/content/id/path/message).
- Unit tests prove PageAttemptTracker zero id/clock/send while off, single
  requestId lifecycle, dedup/supersede/cancel/disable, and privacy field drops;
  RPC pipeline test proves Host allow-listing (`client-diagnostics` 9/
  `diagnostics-pipeline` 10).
- Reading fresh-path browser replay is a real rAF check after a painted canvas
  intersects the visible pane/viewport; it is not DOM-commit counting.
- Translation fresh-path replay has one requestId shared by client stages and
  the `translate.attempt` request(s); click/request-start grouping is driven by
  Workbench proxy around MirrorPage's existing reports; first-visible is
  deferred to a rAF check of visible non-empty Chinese nodes. `leadMs` is added
  to forwarded `elapsedMs`, so `request-start` is click-relative rather than
  MirrorPage-mount-relative.

### E01 must-fix

**E01-M1 (P1, timing truth): cached/warm MirrorPage remount fabricates a full
new translation attempt with zero RPC/model work.**
- `toggleInlineMode` (index.tsx:1733–1753) records `pendingClick` when turning
  ON, but does not clear the retained `mirrorMemoCache` session.
- On remount, MirrorPage creates fresh `attemptRef = {}` and its effect
  (mirror-page.tsx:556–560) sees `attempt.id !== translation.attemptId` and
  unconditionally calls `beginAttempt(translation.attemptId)`, even when the
  retained session is already `complete` with accepted `zh` and no pending /
  refreshing work. `beginAttempt` (mirror-page.tsx:527–552) reports
  `request-start`, and because `attempt.firstPainted` is initialized from the
  fresh ref, it is false; the effect at lines 901–926 then reports
  `first-paint` for the old restored DOM, and the proxy schedules/report
  `first-visible`.
- Result: toggling bilingual ON for an already translated page (or any warm
  remount with no new request) produces click/request-start/layout/first-paint/
  first-visible under a new request window without observing a new RPC or
  model call. This contaminates E01 “first visible translation” timing and
  consumes `pendingClick` as if it were a live attempt. It also means “缺阶段
  如实” is false for this cache short-circuit: it invents stages instead of
  omitting them.
- Fix direction: begin a MirrorPage diagnostic attempt only when a real
  session attempt/request starts (or mark warm restore separately and do not
  report request-start/first-paint/first-visible as new work); initialize
  `firstPainted` from any already-rendered accepted zh before first-paint
  reporting; clear stale pendingClick if no request begins.

**E01-M2 (P1, stale events): async extract-end publishes after cancel/close or
paper switch.**
- `extractMirrorWithDiagnostics` (index.tsx:1539–1597) captures `attempt` from
  `mirrorDiagRef.current.byPage` before awaiting
  `chunk.extractBilingualPage(options)`. After await/reject it checks only
  local `attempt.extractStartedAt` / `extractEndedAt` and reports directly to
  `diagnostics.report('page-attempt', …)` without re-checking
  `mirrorDiagRef.current.byPage.get(page) === attempt`,
  `activePaperRef.current === attempt.paperId`, or cancel/reset state (the map
  is cleared by `cancelMirrorTranslationDiagnostics`). A slow extraction that
  resolves after toggle-off/reset/paper switch can therefore emit an old
  `extract-end` (or `status:'failed'`) after cancellation; this is exactly the
  stale-callback/different-attempt crossing the acceptance asks to exclude.
- Fix: revalidate map identity + active paper + epoch/attempt liveness (and
  diagnostics enabled) after every await/catch before reporting; ideally keep a
  per-attempt cancellation/generation token.

**E01-M3 (P1, missing first-visible): reading uses one global rAF slot and
schedules every painted page, so a non-target page can cancel/suppress the
target page's first-visible.**
- `schedulePageFirstVisible` (index.tsx:1280–1336) keeps a single
  `pageAttemptFrameRef`; every call first cancels that frame.
  `notePageCanvasReady` (index.tsx:1367–1379) calls
  `attempt.canvasReady(pageNumber)` (which silently rejects any page other
  than the tracker's current `state.page`) and then **unconditionally** calls
  `schedulePageFirstVisible(attempt, …, pageNumber)` for that page.
- If page 1 is target and page 2 paints afterward before page 1's rAF reports,
  page 2 cancels page 1's poll, then its check calls
  `attempt.firstVisible(2)` which the tracker ignores because `state.page===1`;
  the callback returns without rescheduling. Page 1's first-visible is lost.
  This is reachable whenever two pages render in the same window (zoom-out,
  fast scroll, idle/prefetch paint), and is not covered by the single-page
  replay. Fix: per-page frame slots, or only schedule/check the tracker's
  target page and do not cancel a target poll for a non-target paint.

**E01-M4 (P1, acceptance predicate): translation first-visible does not itself
verify the source canvas is painted.**
- `scheduleMirrorFirstVisible` (index.tsx:1396–1457) only looks up wrapper/
  container, then visible non-empty `[data-rd-flow-item] [data-rd-zh="1"]`
  nodes. It never checks the source canvas at `pageCanvasRefs.current.get(page)`
  for `dataset.painted === '1'` (nor source face/translated-face visibility).
- In normal rendering `translatedFace` is gated by `rendered`, which mostly
  implies the canvas painted, so the fresh browser replay passes; but the
  actual E01 predicate does not enforce “源 canvas painted + 非空译文可见”.
  A stale/unloaded canvas or a refactor of render gating could produce a
  first-visible event with an unpainted source canvas and still pass current
  checks. The replay's external `sourceCanvasPainted` assertion is not the
  implementation guard.
- Fix: require painted source canvas (and translated face/wrapper visibility)
  in the same rAF predicate before emitting first-visible.

**E01-M5 (must-fix for the literal “off = zero UUID/timing” claim): only
PageAttemptTracker is zero-overhead when diagnostics are off.**
- `PageTranslationSession` constructor (page-session.ts:238–245)
  unconditionally runs `this.attemptId = this.createRequestId()` (default
  `newDiagnosticRequestId`), and refresh/retry also create ids; diagnostics
  disabled does not prevent this UUID generation.
- MirrorPage's diagnostics timing is also not fully gated by `isEnabled`:
  `beginAttempt` (mirror-page.tsx:527–552) runs on active mount/rotation and
  writes `attempt.startedAt = Date.now()` + performs a DOM query before
  `diagReport` checks the reporter; diagnostic effects at lines 901–960 check
  reporter/enabled before their own clocks, but `beginAttempt` itself is called
  from lines 556–560 and request callback regardless. The browser “off” replay
  only asserts zero `diagnostics.record` RPCs/events, which passes but does not
  prove zero UUID/clock/DOM work.
- Fix or scope: either make page-session attemptId lazy/opt-in and guard
  MirrorPage `beginAttempt` before timing/DOM, or explicitly state E01's
  zero-overhead guarantee covers `PageAttemptTracker`/reading path only;
  existing page-session UUID/MirrorPage clock work is pre-existing, not
  removed by R7.

### E01 should-fix / test coverage notes

- **E01-S1 `pendingClick` lifecycle.** `pendingClick` is set only on toggling
  into bilingual mode (index.tsx:1733–1750), never on redo/retry; a new
  requestId from refresh/retry gets no click event and its elapsed baseline is
  the first report time. If toggling ON mounts no reporting MirrorPage (e.g.
  page not rendered / canvas not ready), `pendingClick` is not cleared on page
  change or timeout; a later unrelated attempt on the same page can consume it
  and receive an inflated `leadMs`. Clear it on page change/cancel/timeout,
  and capture click time for redo/retry if those are in E01 scope.
- **E01-S2 fresh replay gaps.** Translation replay waits until all
  `translate.attempt` calls are finished before accepting the observation and
  asserts stages with `includes`/ordering rather than exact unique sequence;
  it doesn't inject a delayed mount/pre-request gap to verify `leadMs`, a warm
  cache remount, or cancellation during extraction. Reading replay checks a
  single visible page only. Add the M1–M3 cases as probes before marking the
  corresponding scope accepted.
- **E01-S3 honest missing stages.** On refresh/retry MirrorPage's
  `beginAttempt.firstPainted` is set true when old zh exists, so old drafts are
  not falsely counted as a new first-paint for that path (good); but when a
  request fails/cancels before any new zh, first-paint/first-visible are simply
  absent. The replays only exercise the happy path; absence is acceptable if
  documented, but tests should assert failure paths do not invent stages.
- **E01-S4 claim scope.** The four browser assertions are deterministic
  mock-RPC Chromium tests (fresh page, fresh model placeholder, delayed RPC),
  not real model/provider latency, not desktop/Electron, and not a real user
  PDF first-screen SLA. The recorded frame numbers/durations are useful
  synthetic evidence only; real first-screen timing remains a residual.

### E01 acceptance scope conclusion

- **Can automate now**: PageAttemptTracker contract (off zero id/clock/send,
  single id, dedup/cancel/supersede/privacy), sanitizer allow-listing, and the
  fresh-page synthetic reading/translation stage flows. Targeted unit 19/19 and
  browser 4/4 pass.
- **Cannot close as full E01 yet**: M1 (warm remount fake stages), M2 (stale
  async extract-end), M3 (multi-page rAF cancellation), M4 (explicit painted
  source predicate), and the M5 zero-overhead口径 gap. Real first-screen
  latency/model/desktop acceptance remains unverified.

## Re-review after audit-reader fixes (02:32 local)

All checks below were read-only against the current main tree; no main
product/test/docs files were modified by this review.

### Re-run results

- `npx vitest run tests/unit/client-diagnostics.test.ts tests/unit/diagnostics-pipeline.test.ts`
  → **19/19 passed** (same 9 + 10). Log refreshed at
  `.tmp/review-wave7reader/e01-unit-review.log`.
- `RD_BROWSER_FILTER='L01:|E01:' npm run test:browser` → **4/4 matched passed**
  out of 99 total tests. Log refreshed at
  `.tmp/review-wave7reader/b7-browser-reader-review.log`.
  - E01 reading: `click→extract-start→extract-end→canvas-ready→first-visible`,
    paintedFrame=31, firstVisibleFrame=32, intersects=true.
  - E01 off: diagnostic calls=0, events=0.
  - L01: `vault.get=0`, `library.query 1→2`, returned row
    `"A Reproducible Reading Fixture 已读 Ada Lovelace · 2026 · 上次第 2 / 2 页"`,
    saved tag facet visible.
  - E01 translation fresh: click→request-start→extract→canvas→layout→queue→
    first-paint→first-visible (`zhFrame=27`, `firstVisibleFrame=28`,
    visibleZh=5, canvasPainted=true, rpc=2); new remount trace
    `events 16→16 rpc 2→2` (warm cached remount emits no additional attempt
    stages and no RPC).

### Status of prior must-fixes

- **E01-M1 warm remount fake stages — RESOLVED.** MirrorPage `beginAttempt`
  now returns unless reporter is enabled (`mirror-page.tsx:529-530`), and the
  active/attemptId effect (`:558-567`) skips opening a timing attempt when a
  retained `model` exists or work is already in flight; the request callback
  (`:619-623`) starts a real attempt only when a queued request actually runs.
  `reportInlineStatus` (`index.tsx:716-726`) consumes pendingClick for a cached
  remount that publishes status without any attempt; pendingClick also carries
  `epoch` and has a 5s stale cutoff (`index.tsx:1510-1518`). New browser remount
  assertion passes with events/RPC unchanged.
- **E01-M2 stale async extract-end — RESOLVED.** `extractMirrorWithDiagnostics`
  now checks `isCurrentMirrorAttempt(attempt)` (map identity + active paper +
  open epoch) before extract-start and before both success and catch
  extract-end reports (`index.tsx:1487-1493, 1585-1635`).
- **E01-M3 non-target page cancelling reading first-visible — RESOLVED.**
  `pageAttemptTargetRef` is set from the target/current page
  (`index.tsx:3200,3243`), cleared on cancel, and `notePageCanvasReady`
  (`:1380-1394`) now returns unless the painted page equals that target;
  only the target page can schedule/cancel the target rAF poll.
- **E01-M4 explicit source-canvas-painted predicate — RESOLVED.**
  `scheduleMirrorFirstVisible` now checks `sourceCanvas?.dataset.painted === '1'`
  (retrying within frame bound while unpainted) and includes that condition in
  the final visible predicate (`index.tsx:1410-1486`), in addition to non-empty
  visible Chinese blocks.
- **E01-M5 zero-overhead口径 — PARTIALLY RESOLVED / residual.** Front-end
  diagnostic clocks are now gated: MirrorPage `beginAttempt` early-returns
  before `Date.now()`/DOM query when reporter disabled
  (`mirror-page.tsx:529-530`), diagnostic effects check reporter/enabled first,
  and index `extractMirrorWithDiagnostics`/`mirrorDiagnostics`/schedulers gate
  on `diagnostics.isEnabled` before Date.now/rAF. However
  `PageTranslationSession` still unconditionally generates its attempt UUID
  even with diagnostics off (`page-session.ts:243-244`, refresh/retry at
  `:319,346`). This is pre-existing and remains a residual口径: zero UUID
  holds for PageAttemptTracker (and reading off test), not for the whole
  bilingual page-session path.
- **L01 weak mock — RESOLVED.** Workbench mock now builds
  `workspacePaperWithNoteMeta` / page result / detail from `noteMetaFor`
  (including status/tags/lastPage and facets); L01 replay asserts row shows
  `已读`, `上次第 2 / 2 页`, and sidebar facet includes `l01-saved`, in addition
  to `vault.get=0` and increased `library.query`. Still L01 whole-row partial
  due legacy routes/interfaces and matrix connection/empty/hot residuals.

### Remaining should-fix residuals (non-blocking for the above acceptance)

- E01 redirection/retry: `pendingClick` is still created only on toggling
  bilingual mode ON (`index.tsx:1785-1790`), not on redo/retry; redo/retry
  requestIds have no click stage and use report time as click baseline.
  Epoch/5s/clear handling prevents stale attribution, but explicit redo
  click timing is not covered.
- E01 real first-screen latency, real model/prompt timing, desktop/Electron
  reload and actual user PDFs remain unverified; all browser evidence is
  deterministic mock-RPC Chromium.
- E01 test assertions are still happy-path fresh/warm-remount synthetic; they
  do not inject a delayed mounting gap to verify `leadMs`, nor a slow extract
  resolving after close/switch (now guarded in code).
- L01 whole row still has legacy `vault.get`/`library.page` routes/`LibraryView`
  props and lacks new disconnect/empty/hot-start/PDF-open timing evidence.
