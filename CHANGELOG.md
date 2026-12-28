# Changelog

All notable public changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases use semantic versioning.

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

[0.3.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.3.0
[0.2.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.2.0
[0.1.0]: https://github.com/Johann-Zhao/dsh-interlinear/releases/tag/v0.1.0
