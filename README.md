<div align="center">

<img src="icon.svg" width="72" height="72" alt="Research Desk icon">

# Research Desk

**Read one paper properly, not fifty badly.**

A local-first paper reading workspace for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).

[English](README.md) · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2a9d8f.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.0--rc.1-2f6fed.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-3c873a.svg)](package.json)

</div>

![Research Desk bilingual reading: the original paper on the left and a reflowed Chinese reading page on the right](docs/assets/readme/bilingual.webp)

> **About the screenshots:** they are captured from the real React 18 + PDF.js UI in the repository's browser harness, using a self-authored synthetic paper and deterministic mock RPC replies. The translated and assistant text is demo content, not output from a paid model run.

Research Desk turns a PDF into a study trail you can keep: an Obsidian note and archived PDF, reading progress, highlights, a layout-preserving Chinese reading view, evidence-aware summaries, and an AI you can ask about the paper. Your papers and notes stay in local files.

## Highlights

| | |
|---|---|
| **Paper library** — import PDFs by file picker, drop, path, or folder; track reading status, tags, projects, and notes in a worklist. | ![Research Desk library with filters, paper list, and detail pane](docs/assets/readme/library.webp) |
| **Focused reader** — PDF.js continuous scrolling, zoom, focus mode, thumbnails, in-document search, selection highlights, and saved reading position. | ![Research Desk reader showing a paper with its toolbar](docs/assets/readme/reader.webp) |
| **Bilingual reading** — a layout-preserving Chinese reading page beside the original, with progressive page translation, cache, stop/retry, and re-translation. | ![Research Desk bilingual reading view](docs/assets/readme/bilingual.webp) |
| **Ask the paper** — whole-paper context, streaming answers, and two answer modes: **Explain** in plain language, or **Evidence** with quotes located on the original pages. | ![Research Desk AI side panel answering a question about the paper](docs/assets/readme/ai-assistant.webp) |

### What is inside

- **Ingest & archive** — parse the PDF text layer, look up metadata through Crossref when needed, classify, de-duplicate, and publish the note + PDF into `<vault>/Research/Papers/<id>/`.
- **Library** — worklists (all / reading / pending / read / with summary / with highlights), project links, tags, search, sorting, paged loading, and a paper detail pane with Notes, Highlights, and Properties tabs.
- **Reader** — lazy-rendered continuous pages, zoom preview with anchoring, pan mode, thumbnails, in-document search, original-highlight restoration, and automatic resume at the last page.
- **Selection tools** — highlight a passage, look up a word or phrase in the bundled offline dictionary, translate a sentence, or send the selection to the AI panel.
- **Chinese bilingual view** — original page on the left; on the right, headings, paragraphs, and captions are reflowed into readable Chinese. Figures, tables, and display formulas remain raster crops from the original PDF, in reading order. Translation is progressive and cached per page; cancelling or a network failure keeps already accepted blocks.
- **AI Q&A** — ask from the reader dock. Chats use the paper text as context and keep the last few turns; the **Explain** mode is for understanding, while **Evidence** mode adds quote cards located by matching against the original page text.
- **Summaries & notes** — generate a six-part structured summary (one-liner, problem, method, experiment, contribution, limitations) into a draft before saving. Notes use Markdown + YAML, with automatic backups and conflict-aware writes.
- **Obsidian-ready** — notes and PDFs stay readable and editable in Obsidian. Highlights use ordinary Markdown block IDs; an optional Obsidian Base gives table views of reading progress and projects. See [Obsidian integration](docs/OBSIDIAN.md).

## Installation

### Requirements

- **DeepSeek Harness Desktop** with the `desktop` profile (tested on **0.4.0-rc.1**; supported range `>=0.4.0-rc.1 <0.5.0`).
- **Node.js 22+** if you build from source or run the checks.
- **DeepSeek official API key** configured in DSH as the `deepseek-official` provider for translation, chat, and summaries. The DSH profile stores the credential; Research Desk does not copy or bundle it.
- **Obsidian** is optional for trying the reader, but recommended for the archive/library workflow. The plugin writes only under `<vault>/Research/`.

### Install from GitHub

Research Desk is a DSH **bundle**. The built `lib/` entry points are included in the repository, so installing from GitHub does not require a build-script permission prompt.

```sh
# Replace "desktop" with your DSH profile name if it differs.
dsh plugin --profile desktop add github:Johann-Zhao/research-desk
```

Then open **Plugins** in DSH, make sure **Research Desk** is enabled, and open **Research Desk** from the sidebar (or open **科研工作台** when the UI language is Chinese). If the profile was already open, reload or restart DSH when asked.

Release tarballs are also attached to [GitHub Releases](https://github.com/Johann-Zhao/research-desk/releases):

```sh
dsh plugin --profile desktop add ./dsh-research-desk-0.1.0.tgz
```

> The package is distributed through GitHub. It is not published to the npm registry yet.

### Configure

Plugin row configuration read by the Host:

| Key | Default | Purpose |
|---|---|---|
| `vaultPath` | auto-detected Obsidian vault | Explicit vault path. Only `<vault>/Research/` is written. |
| `dataRoot` | `~/Documents/ResearchDesk` | Local caches, uploads, logs, and automatic backups. Not the paper library itself. |
| `model` | `deepseek-flash` | Model used for chat, summaries, translation briefing, and lookup fallback through DSH's `deepseek-official` provider. |
| `translationModel` | `deepseek-flash` | Optional dedicated translation model; falls back to `model` if omitted. |

Set these in your DSH plugin row configuration or profile layer, for example:

```yaml
- id: research-desk
  config:
    vaultPath: /path/to/your/ObsidianVault
    model: deepseek-flash
```

## How it works

```mermaid
flowchart LR
  subgraph DSH["DeepSeek Harness Desktop"]
    UI["Client UI<br/>React 18 · PDF.js"]
    HOST["Host plugin · /research-desk RPC"]
    LLM["DSH LLM port<br/>deepseek-official"]
  end
  VAULT[("Obsidian vault<br/>Research/ notes + PDFs")]
  DATA[("Local dataRoot<br/>caches · uploads · backups")]
  WEB["Crossref API<br/>metadata only"]
  UI <-->|RPC| HOST
  HOST <--> VAULT
  HOST <--> DATA
  HOST <--> LLM
  HOST -.->|import metadata lookup| WEB
```

- **Host** (`src/host/`) owns filesystem access, PDF parsing, Obsidian note operations, the workspace index, translation/chat/summary orchestration, and all model calls.
- **Client** (`src/client/`) is a React 18 slot plugin. PDF rendering is lazy-loaded from `lib/client.pdf.js`; PDF.js workers and WASM decoders are bundled locally.
- **Storage** is file-based: ordinary Markdown + PDF files in the vault, with derived caches and metadata under `dataRoot`. There is no separate database or cloud account.
- **Model access** is delegated to DSH's LLM service; no API key is embedded in this repository or its build output.

### Network and privacy

- **Leaves your machine:** selected paper text and prompts sent through DSH to the configured model provider for translation, Q&A, summaries, and lookup fallback; Crossref requests for bibliographic metadata when importing a PDF.
- **Stays local:** the vault, notes, PDFs, caches, backups, diagnostics logs, and the bundled dictionary (`resources/dict.json`, derived from the MIT-licensed ECDICT).
- **No telemetry or analytics are included.** Diagnostics are local and opt-in; see [SECURITY.md](SECURITY.md) for reporting vulnerabilities and handling private data.

## Current status and limitations

This is an early **0.1.0** open-source release. Be aware of the following:

- **Tested environment:** Windows + DSH Desktop 0.4.0-rc.1. Other DSH versions, Linux/macOS desktops, DPI settings, and real Obsidian concurrent editing have not been fully validated.
- **UI language:** the interface is primarily Chinese. The English locale covers plugin metadata; the full UI is not yet translated.
- **Model quality:** automated checks use deterministic mocks and browser fixtures. Real-provider translation accuracy, citation semantics, costs, first-token latency, and long-paper performance have **not** been benchmarked. Treat generated answers and summaries as assistance, not as verified scholarship.
- **Evidence mode locates quoted text** on a page; it does not prove that the quote supports the answer's claim. Check the original PDF for important decisions.
- **Bilingual layout is approximate.** It preserves figures/tables/formulas as raster crops and reflows prose; it is not a PDF round-trip, OCR pipeline, LaTeX renderer, or sentence-level semantic aligner. Scanned PDFs without a text layer are not supported for translation/search.
- **Local-first, single-user.** There is no sync service, multi-user collaboration, or mobile app. Review the MIT license and the third-party notices before redistribution.

## Development

```sh
npm ci                       # install dependencies (Node.js 22+)
npm run check                # TypeScript + Biome lint + Vitest unit tests
npm run build                # build Host + Client + PDF chunk into lib/
npm run test:browser         # 120 headless browser replays (install Chromium once if needed)
npm run verify:clean         # clone HEAD into a temp dir, npm ci, check, build, browser tests
```

For browser tests on a fresh machine:

```sh
npx playwright install chromium
```

At the time of the 0.1.0 release, `npm run check` runs **132 test files / 1298 tests** (3 files / 10 tests skipped by design) and `npm run test:browser` runs **120** real-browser replays. `lib/` is generated by `npm run build`; commit the rebuilt output together with source changes. See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [docs/DETAIL.md](docs/DETAIL.md) for the DSH plugin detail page.

### Repository layout

```text
src/
  host/        DSH Host plugin: RPC, vault, PDF reader, translation, LLM calls
  client/      React 18 client UI: library, reader, mirror, chat, settings
  shared/      RPC schemas, workspace/note types, version constants
tests/
  unit/        Vitest suites (132 files, 1298 tests)
  integration/ Host/gateway integration checks
  browser/     Playwright + real React/PDF.js harness (120 replays)
  helpers/     Deterministic synthetic PDF builder and utilities
scripts/       build, clean verification, vault backup/restore, dictionary builder
docs/          detail pages, screenshots, Obsidian integration, examples
locale/        DSH plugin metadata (English / 简体中文)
lib/           prebuilt DSH bundle outputs (Host, Client, PDF chunk)
```

## Contributing · Security · License

- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Please open an issue before a large change.
- Report security or privacy problems through [GitHub private vulnerability reporting](https://github.com/Johann-Zhao/research-desk/security/advisories/new), not a public issue. See [SECURITY.md](SECURITY.md).
- **License:** [MIT](LICENSE) © 2026 Johann-Zhao.
- Third-party components and resources are credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Research Desk is a community project and is not an official DeepSeek product.

<div align="center"><sub>Built for careful reading. Keep the original open.</sub></div>
