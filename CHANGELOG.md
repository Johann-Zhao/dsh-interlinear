# Changelog

All notable public changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases use semantic versioning.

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

[0.1.0]: https://github.com/Johann-Zhao/research-desk/releases/tag/v0.1.0
