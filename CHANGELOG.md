# Changelog

All notable public changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases use semantic versioning.

## [0.5.0] — 2026-12-28

### Added

- **Provider-grouped model pickers** — under **Plugins → Interlinear → 设置 → 数据与关于 → 模型**, choose the main model (Q&A, term lookup, summaries) and the translation model (selection translation, bilingual view, paper briefs) from DSH's live model catalog using the same `Menu` primitive as DSH's own auxiliary-model pickers. Models are grouped by provider, and each route has its own reasoning-effort dropdown listing the levels that model advertises (Default plus the model's efforts). Saving writes `modelProvider`/`model`/`reasoningEffort` and `translationProvider`/`translationModel`/`translationReasoningEffort` through `ctx.configEditor` and reloads the plugin once.
- **Archive-vault picker** — the same tab offers an **归档库** dropdown with automatic detection, every discovered (and currently open) Obsidian vault, the default archive folder, the current effective folder and a **自定义路径…** entry. Picking a path writes `vaultPath`; picking automatic detection clears it. The effective path, its source, the paper directory and the data folder are shown beneath.
- **`models.catalog` RPC** — reads DSH's provider list, models and reasoning metadata on demand, isolating per-provider failures.
- **Session affinity for session-routed providers** — model calls now send a stable DSH `sessionId` (`session-<uuid>` per plugin instance), which opencode-go requires through its `x-opencode-session` transport header. Verified end-to-end with `opencode-go` / `deepseek-v4.1-flash` / `xhigh` in the real DSH desktop app.
- **First-use storage documentation** — both READMEs now explain where papers go on first run (open Obsidian vault → first registered vault → `~/Documents/Obsidian Vault`, always under `Research/`, while `~/Documents/ResearchDesk` is cache/settings only) and how the new pickers relate to manual row config.

### Changed

- **Model and translation routes are independent at runtime** — the main and translation routes now have separate provider, model and reasoning-effort settings and ports; existing `model`/`translationModel` rows keep working with their previous defaults (`deepseek-official` / `deepseek-flash`).
- **Main-model status on non-DeepSeek routes** — the library status line shows the active main provider/model and stops asking for a DeepSeek key when another provider is selected; the DeepSeek key UI stays unchanged for the default route, and other providers' credentials remain in DSH's model settings.
- **Generic model error copy** — model-unavailable and authentication messages no longer assume DeepSeek in multi-provider setups.
- **Settings tests and docs** — pure selection logic extracted to a unit-tested module; adapter, configuration, vault selection, session-affinity and catalog RPC tests added; READMEs, changelog, Obsidian notes and locale descriptions updated.

### Fixed

- **opencode-go requests rejected for missing session affinity** are avoided; provider failures are still surfaced as safe, generic model errors without leaking provider text.

## [0.4.0] — 2026-12-28

### Added

- **Mnemon-style settings page** — the Interlinear bundle page under **Plugins → Interlinear → 设置** now registers a custom tabbed settings view (AI 与密钥 / 阅读与翻译 / 数据与关于) using DSH's shared UI primitives (`SegmentedTabs`, `SegmentedControl`, `Switch`, `Input`, `Button`, `Tag`). The registration is keyed by the build-injected package name, so both `dsh-interlinear` and local link installs match their own bundle.
- **AI and key management in settings** — check the DeepSeek API-key state, save/replace/remove the stored key through DSH's credential store, and choose the default answer mode (讲解 / 原文依据 / 自动).
- **Reading preferences** — toggle "auto-resume last page" (default on) and "enter bilingual reading automatically when opening a paper" (default off, translates the active page on demand). Defaults exactly preserve the previous read/answer behaviour; manual choices in the reader still override them per paper.
- **Advanced settings** — view the effective vault, data folder, models and version; edit the archive vault path, main model and translation model. Changes are written to the active DSH profile's plugin row config through `ctx.configEditor`, and the plugin reloads once. `dataRoot` remains manual-only.
- **Host RPC surface** — `prefs.get`, `prefs.set` (validated partial updates stored in `<dataRoot>/settings.json`), `config.get` and `config.update`, with unit tests. API keys remain only in DSH's credential store and never enter preferences or config files.

### Changed

- The first-run API-key card, settings page and model error messages share the same server-side validation and never echo a stored key back to the browser.
- READMEs, plugin descriptions, Obsidian integration notes and tests document the new settings and preference defaults.

## [0.3.0] — 2026-12-28

### Changed

- **New name: Interlinear** — the plugin, npm/bundle package and documentation are now **Interlinear** / `dsh-interlinear`. The name comes from *interlinear* editions in book culture (a translation printed between or beside the lines of the original text) and the Chinese idiom “字里行间” (*between the lines*). The DSH sidebar title, plugin metadata, UI error messages, READMEs, detail pages and icon label use the new name; the display name keeps the capital I while npm requires the lowercase package name.
- **Compatibility kept** — the internal RPC channel (`/research-desk`), bundle row id (`research-desk`) and default `dataRoot` folder (`~/Documents/ResearchDesk`) are unchanged so existing local data remains usable. Users upgrading from 0.2.0 should install `dsh-interlinear` (for example `dsh plugin --profile desktop add github:Johann-Zhao/dsh-interlinear`) and remove the old `@johann-zhao/dsh-research-desk` or `@local/research-desk` entry.

## [0.2.0] — 2026-12-28

### Added

- **In-plugin API-key setup** — the library now shows a setup card when DSH has no DeepSeek key. Pasting a key stores it in DSH's own credential store (`ctx.credentials`, reference `DEEPSEEK_API_KEY`); the UI then shows only presence/source and a "Change key" action. The key is never written to the vault, notes, plugin config, repository or logs, and is never echoed back to the browser.
- **Zero-config defaults** — vault auto-detection, `~/Documents/ResearchDesk` data folder and the `deepseek-flash` model work without editing profile YAML. A key supplied through the launch environment is detected automatically.
- **Model setup RPC** — `model.status`, `model.setApiKey` and `model.clearApiKey`, with unit tests for validation, storage and no-secret-in-response guarantees.

### Changed

- **Unique package name** — renamed the npm/bundle package from `dsh-research-desk` (already taken on npm by another publisher) to `@johann-zhao/dsh-research-desk`. The bundle patch, client module id and prebuilt `lib/` bundles use the scoped name; the GitHub install address is unchanged.
- **Clearer setup guidance** — model-authentication and missing-model messages now point to the API-key field at the top of the plugin.
- **Docs and screenshots** — rewrote README.md and README.zh-CN.md around a "install → paste key → read" flow, updated plugin descriptions in both locales, and replaced harness/mock screenshots with real screenshots of DSH Desktop running the plugin (including the detail-page preview).

## [0.1.0] — 2026-12-28

Initial open-source release for DeepSeek Harness Desktop.

### Highlights

- **Paper library in an Obsidian vault** — PDF import (picker, drop, path, folder), Crossref metadata lookup, classification/deduplication, worklists, tags/projects, detail views, paged list, and batch property updates with per-item results.
- **PDF reader** — continuous lazy-rendered reading via PDF.js, zoom anchoring, pan/focus modes, thumbnails, in-document search, selection highlighting, persisted reading progress, and draft/conflict protection for notes.
- **Layout-preserving Chinese bilingual view** — original page beside a reflowed Chinese reading page, progressive page translation with caching and retry, raster preservation for figures, tables, and display formulas, and staged translation status.
- **AI reading assistant** — whole-paper context Q&A with Explain and Evidence modes, streaming replies, quote location on original pages, and sessions scoped to the active paper.
- **Summaries and notes** — structured six-part summary drafts with optional page markers, Markdown/YAML note archive, automatic backups, conflict-aware saves, and optional Obsidian Bases integration.
- **Offline dictionary** — bundled ECDICT-derived word/phrase lookup that avoids model calls when a dictionary hit is available.
- **Open-source/DSH packaging** — public DSH bundle with `engines.dsh`, localized plugin metadata (`en` / `zh`), a detail-page preview, original icon, prebuilt `lib/` bundles for GitHub installation without build-script approval, MIT license and third-party notices.

### Known limitations

- Primary UI language is Chinese; English is currently limited to plugin metadata and documentation.
- Real-provider translation/assistant quality, latency, cost and long-paper performance are not benchmarked; automated tests use deterministic mock replies and synthetic PDFs.
- Layout-preserving translation is approximate; scanned PDFs without a text layer, OCR, sentence-level semantic alignment and equation OCR are out of scope for this release.
- Windows + DSH Desktop 0.4.0-rc.1 is the tested environment; other desktops/DPI settings and real Obsidian concurrent editing need further validation.
- No cloud sync, multi-user collaboration or mobile client.

[0.5.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.5.0
[0.4.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.4.0
[0.3.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.3.0
[0.2.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.2.0
[0.1.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.1.0
