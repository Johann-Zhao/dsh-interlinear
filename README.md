<div align="center">

<img src="icon.svg" width="72" height="72" alt="Interlinear icon">

# Interlinear

**Read one paper properly, not fifty badly.**

A local-first paper reading workspace for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).

[English](README.md) · [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2a9d8f.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.0--rc.1-2f6fed.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-3c873a.svg)](package.json)

</div>

![Interlinear bilingual reading inside DeepSeek Harness Desktop](docs/assets/readme/bilingual.webp)

> All screenshots in this README are captured from the real Interlinear plugin running in DeepSeek Harness Desktop on Windows, using real papers and real translation / Q&A output. No API key is shown.

Interlinear turns a PDF into a study trail you can keep: import papers, read the original, view a Chinese bilingual page beside it, highlight and translate selections, ask an AI that has read the paper, generate a structured summary, and keep notes with the PDF in Obsidian. Papers and notes stay as ordinary local files.

**About the name:** in Western book culture, an *interlinear* edition prints a translation between or beside the lines of the original text — and the Chinese idiom *字里行间* means "between the lines". Interlinear works in that space: original and Chinese side by side, highlights and notes in the margins, and questions you can ask while the text stays in front of you.

## Highlights

| | |
|---|---|
| **Paper library** — import by drag and drop, file picker or path; organise with reading status, tags and projects; resume where you stopped. | ![Interlinear library with filters, paper list and detail pane](docs/assets/readme/library.webp) |
| **Focused reading** — continuous pages, zoom, focus mode, thumbnails, in-document search, selection highlights. | ![Interlinear reader with its toolbar](docs/assets/readme/reader.webp) |
| **Bilingual reading** — English original on the left, a reflowed Chinese reading page on the right. Figures, tables and display formulas stay as original crops. Translation runs page by page and is cached; stop, retry or re-translate as needed. | ![Interlinear bilingual reading view](docs/assets/readme/bilingual.webp) |
| **Ask the paper** — answers grounded in the paper, in two modes: **Explain** (plain-language tutoring) or **Evidence** (quote cards located on their original pages). | ![Interlinear AI panel answering a question about the paper](docs/assets/readme/ai-assistant.webp) |

- **Selection tools** — highlight a passage, look up a word in the bundled offline dictionary, translate a sentence, or send the selection to the AI panel.
- **Structured summaries** — generate a six-part draft (one-liner, problem, method, experiment, contribution, limitations) and save it only when you approve.
- **Obsidian-friendly** — notes are plain Markdown + YAML, archived with their PDF under `<vault>/Research/Papers/<id>/`. Optional Obsidian Bases views are described in [docs/OBSIDIAN.md](docs/OBSIDIAN.md).
- **Local-first** — no separate database and no telemetry. Your notes and PDFs remain readable in Obsidian or any editor.

## Install

### What you need

- **DeepSeek Harness Desktop** with the `desktop` profile (tested on **0.4.0-rc.1**; supported range `>=0.4.0-rc.1 <0.5.0`).
- **One DeepSeek API key** from [platform.deepseek.com](https://platform.deepseek.com). Translation, Q&A and summaries share this key.
- **Obsidian is optional.** Without it Interlinear archives papers to a default folder; with it, the plugin prefers your currently open vault.

### Option A: install from the DSH UI (recommended)

1. Open DSH and click **Plugins** in the left sidebar.
2. Click **Add plugin** and paste:
   ```text
   github:Johann-Zhao/dsh-interlinear
   ```
3. Confirm the install. The repository already ships the built `lib/` folder, so **no Node.js or build step is required**.
4. Make sure **Interlinear** is enabled, then open it from the left sidebar.

### Option B: install from the command line

```sh
# Replace "desktop" if your DSH profile has a different name.
dsh plugin --profile desktop add github:Johann-Zhao/dsh-interlinear
```

> The npm package name is `dsh-interlinear` (following DSH's community `dsh-` convention). npm requires new package names to be lowercase, so the display name is **Interlinear** while the package name is **dsh-interlinear**. Install from the GitHub address above; you do not need to type the package name.

> **Upgrading from an older version:** if you installed an earlier name (Research Desk / 科研工作台, package `@johann-zhao/dsh-research-desk` or a local `@local/research-desk`), remove it in DSH's **Plugins** page first, then install **Interlinear** from the address above so both versions are never enabled together. Notes, PDFs and your library are unaffected.

## First run: only fill in the API key

The in-app UI is currently in Chinese; the exact labels you will see are quoted below.

1. Open **Interlinear**. If no key is detected yet, the top of the page shows a setup card: **“最后一步：填入 DeepSeek API Key，开启 AI 阅读”** (*One last step: add your DeepSeek API key to unlock AI reading*). If DSH already has `DEEPSEEK_API_KEY`, you will see **“AI 已就绪”** (*AI ready*) directly and can skip to step 3.
2. Paste your DeepSeek API key and click **“保存密钥”** (*Save key*), or press Enter.
3. When the top bar shows **“AI 已就绪 · DeepSeek 官方 API · deepseek-flash”**, you are done. Click **“更换密钥”** (*Change key*) in the top-right corner whenever you need to replace it.

**About the key:**

- It is stored only in DSH's local credential store. It is **never written to your vault, your notes, or the plugin repository**, and it will not be shown again after saving.
- The plugin sends relevant paper text to the official DeepSeek API when you translate, ask the AI or generate a summary. Plain reading, highlights and notes work offline.
- Alternatively, provide `DEEPSEEK_API_KEY` in DSH's launch environment; the plugin detects it automatically.

**Nothing else needs configuring**: the archive vault, data folder and default `deepseek-flash` model are detected or defaulted for you.

**Where are papers stored on first use?** Interlinear resolves the archive vault automatically: the Obsidian vault that is **currently open**; otherwise the first available registered vault; otherwise the default archive folder `~/Documents/Obsidian Vault`. The plugin prepares the `Research/` folders when it starts or when you select the archive vault, and papers and PDFs are written to `<archive vault>/Research/Papers/<paper>/` — never inside the plugin installation folder or the data folder. `~/Documents/ResearchDesk` only holds caches, upload staging, backups and settings; it is not the paper library. A previously saved choice (the plugin row's `vaultPath`, or a legacy `vaultPath` in `<dataRoot>/settings.json`) takes precedence over auto-detection. To change the location, pick a discovered vault, the default archive folder or **自定义路径…** (*Custom path…*) from the **归档库** (*Archive vault*) dropdown under **设置 → 数据与关于**.

### Settings page (AI, reading preferences and advanced options)

Open **Plugins** in DSH → select **Interlinear** → **设置** (*Settings*) to:

- **AI 与密钥** (*AI & key*): view, add, replace or remove the DeepSeek API key; choose the default answer mode (Explain / Evidence / Auto).
- **阅读与翻译** (*Reading & translation*): toggle "resume the last page when opening a paper" (on by default) and "enter bilingual reading automatically when opening a paper" (off by default; when on, the current page is translated on demand and may incur API usage).
- **数据与关于** (*Data & about*): choose the **归档库** (*Archive vault*) from a dropdown — automatic detection, discovered Obsidian vaults, the default archive folder, or **自定义路径…** (*Custom path…*). Under **模型** (*Models*), pick the main model and the translation model from DSH's provider-grouped model catalog, each with its own reasoning effort (Default / Low / Xhigh / Max, or whatever levels the selected model offers). Click **保存并重载插件** (*Save and reload plugin*) to apply.

The main model handles Q&A, term lookup and summaries; the translation model handles selection translation, the bilingual view and paper briefs, independently. Model choices and effort levels come from DSH's live model catalog: the DeepSeek official key lives in **AI 与密钥**, while credentials for other providers are managed in DSH's **Settings → Models**. Saving writes the choices into the active profile's plugin config and reloads Interlinear once (an open reading page returns to the library). Reading preferences still live in the local `<dataRoot>/settings.json`; the API key stays only in DSH's credential store, never in either file. The answer mode and bilingual view can still be changed manually in the reader at any time without changing your defaults.

### Optional advanced configuration

Only needed if you want to override locations or models manually in the DSH profile's plugin row config (`dataRoot` is manual-only):

| Key | Default | Purpose |
|---|---|---|
| `vaultPath` | auto-detected (see above) | Archive vault root. Choosing a path in Settings writes it; choosing automatic detection clears it. The plugin writes only under `<vault>/Research/`. |
| `dataRoot` | `~/Documents/ResearchDesk` | Cache, upload staging, backups and preferences; not the paper library itself. |
| `modelProvider` | `deepseek-official` | DSH provider route used for the main model (for example `opencode-go`). |
| `model` | `deepseek-flash` | Main model: Q&A, term lookup and summaries. |
| `reasoningEffort` | unset (model default) | Reasoning effort for the main model; must be offered by the selected model (for example `low`, `xhigh` or `max`). |
| `translationProvider` | `deepseek-official` | DSH provider route used for the translation model. |
| `translationModel` | `deepseek-flash` | Optional dedicated translation model for selection translation, the bilingual view and paper briefs. |
| `translationReasoningEffort` | unset (model default) | Reasoning effort for the translation model. |

## How to use it

1. **Import** — click **导入** (*Import*) at the top of the library, or drag PDFs onto the window. Imported papers appear under **全部论文** (*All papers*).
2. **Read** — select a paper and click **继续阅读** (*Continue reading*), or double-click the row. The reader supports continuous scrolling, zoom, page thumbnails and in-document search.
3. **Chinese help** — click **中英对照** (*Bilingual*) at the top of the reader. The English page stays on the left and a reflowed Chinese reading page appears on the right. The first visit to a page translates it on demand; later visits are served from cache.
4. **Highlight and ask** — select text in the English or Chinese page to get **高亮** (*Highlight*), **翻译** (*Translate*, English only) and **问 AI** (*Ask AI*). The dock offers **讲解** (*Explain*, default plain-language tutoring) and **原文依据** (*Evidence*, per-quote page locations).
5. **Keep notes** — open **笔记与摘要** (*Notes & summary*) at the top of the reader to generate the six-part summary, edit tags and reading status, or preview the note. Everything is saved under `Research/` in your Obsidian vault.

## Data and privacy

- **Stays local:** notes and PDFs in the vault, reading progress and highlights, caches/backups and reading preferences (`settings.json`) under `dataRoot`, advanced plugin settings in the DSH profile, and the bundled offline dictionary.
- **Leaves your machine:** only when you translate, ask, summarise or use dictionary fallback, the relevant paper text and prompt go through DSH to the configured model provider (DeepSeek official API by default). Import may query Crossref for bibliographic metadata.
- **No telemetry or analytics.** Diagnostics are off by default and local only. See [SECURITY.md](SECURITY.md) for reporting and data handling.

## FAQ

**The app says "Model authentication failed" or AI actions do nothing.**
First check which provider is selected. For an official DeepSeek model, check the status at the top of the library or under **Plugins → Interlinear → 设置 → AI 与密钥**, then paste the DeepSeek API key again; make sure it is still valid and the account has credit on platform.deepseek.com. If you selected another provider (for example `opencode-go`), check that provider's credentials and model status under DSH **Settings → Models**, or switch back to an official DeepSeek model under **数据与关于**.

**Where are papers stored on first use?**
On first use, the archive vault is chosen in this order: the open Obsidian vault → the first available registered Obsidian vault → the default archive folder `~/Documents/Obsidian Vault`. The `Research/` folders are prepared when the plugin starts or when you choose the vault, and papers, PDFs and notes live under `<archive vault>/Research/Papers/<paper>/`, never in the plugin installation folder. `~/Documents/ResearchDesk` is only the data folder for caches, backups and settings, not the paper library. If a vault was saved earlier (a plugin `vaultPath`, or a legacy `vaultPath` in `settings.json`), that saved choice wins. You can change your archive vault at any time from **Settings → 数据与关于 → 归档库**.

**Can I use it without Obsidian?**
Yes. Reading, translation, highlights, Q&A and summaries do not depend on Obsidian. Without a detected vault, archived papers go to `~/Documents/Obsidian Vault/Research/`. If Obsidian is running, its currently open vault is used.

**Does it work with scanned PDFs?**
No. PDFs without a text layer cannot be translated, searched or asked about, though you can import and view their pages.

**Will uninstalling delete my notes?**
No. Notes and PDFs are plain local files in your vault and stay usable after the plugin is removed.

**What does the name Interlinear mean?**
It comes from book culture: an *interlinear* edition places a translation between or beside the lines of the original, and the Chinese idiom *字里行间* means "between the lines". The plugin tries to work in that space — original text, translation, questions and notes side by side. The display name keeps the capital I as **Interlinear**; npm package names must be lowercase, so the package is **dsh-interlinear**. It is a community project, not an official DeepSeek product.

## Status and limitations

This is the **0.5.0** open-source release:

- **Verified on:** Windows + DSH Desktop 0.4.0-rc.1. Other DSH versions, Linux/macOS and concurrent real Obsidian editing have not been fully validated.
- **UI language:** the interface is mostly Chinese; the English locale covers plugin metadata, not the whole UI.
- **Check AI output.** Translations, answers and summaries are model-generated and can be wrong. "Evidence" only locates quoted text on a page; it does not prove the quote supports the claim. Keep the original PDF open for important decisions.
- **Bilingual pages are approximate.** Prose is reflowed and figures/tables/formulas remain raster crops. This is not sentence-level semantic alignment, OCR or a LaTeX renderer.
- **Local-first, single-user.** No sync service, collaboration or mobile app.

## Development and verification

```sh
npm ci                       # install dependencies (Node.js 22+)
npm run check                # TypeScript + Biome + Vitest unit tests
npm run build                # build Host / Client / PDF chunk into lib/
npm run test:browser         # headless real-component browser replays (install Chromium once)
npm run verify:clean         # clone current commit into a temp dir and run the full pipeline
```

First browser test on a new machine:

```sh
npx playwright install chromium
```

`lib/` is generated by `npm run build`; commit the rebuilt output with source changes. See [CONTRIBUTING.md](CONTRIBUTING.md) for workflow and [docs/DETAIL.md](docs/DETAIL.md) for the DSH plugin detail page.

### Repository layout

```text
src/
  host/        DSH Host plugin: RPC, credential setup, vault, PDF parsing, translation, model calls
  client/      React 18 UI: library, reader, bilingual page, AI dock, API key setup
  shared/      RPC protocol, note/library types, version constants
tests/         unit / integration / browser suites and helpers
scripts/       build, clean-checkout verification, vault backup/restore
docs/          plugin detail pages, real screenshots, Obsidian integration
locale/        DSH plugin metadata (English / Simplified Chinese)
lib/           prebuilt DSH bundle outputs
```

## Contributing · Security · License

- Contributions are welcome — read [CONTRIBUTING.md](CONTRIBUTING.md) first and open an issue before large changes.
- Report security or privacy problems privately via [GitHub security advisories](https://github.com/Johann-Zhao/dsh-interlinear/security/advisories/new), not a public issue. See [SECURITY.md](SECURITY.md).
- **License:** [MIT](LICENSE) © 2026 Johann-Zhao.
- Third-party components and resources are credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Interlinear is a community project and not an official DeepSeek product.

<div align="center"><sub>Built for careful reading. Keep the original open.</sub></div>
