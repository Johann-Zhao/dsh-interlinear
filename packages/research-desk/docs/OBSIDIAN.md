# Obsidian integration

Interlinear treats an Obsidian vault as the user-visible source of truth. It writes only inside `<vault>/Research/`; notes and PDF copies remain ordinary files you can read, back up, and edit in Obsidian.

## What the plugin creates

- `Research/Papers/<paper-id>/<paper-id>.md` — the paper note: YAML properties, summary sections, highlights, and your own content.
- `Research/Papers/<paper-id>/<paper-id>.pdf` — the archived PDF source.
- `Research/论文库.base` — an optional Obsidian Bases view that lists papers by reading status, tags, and projects. If a different `.base` file already exists there, the plugin leaves it untouched and reports the difference.

The plugin preserves user-authored content and known sections when it edits its own blocks. Saving uses atomic publish and keeps recent automatic backups under the plugin data directory. The Base view is a convenience, not a requirement: ordinary Markdown links and tags still work without Obsidian Bases.

## Project paper list (Base embed)

When you create a project note, you can embed a live list of the papers linked to that project. The same template is shipped in [`examples/论文库.base`](examples/%E8%AE%BA%E6%96%87%E5%BA%93.base).

```base
filters:
  and:
    - 'file.inFolder("Research/Papers")'
    - 'file.ext == "md"'
    - 'file.hasProperty("id")'
    - 'file.hasProperty("rd_projects")'
    - 'list(note.rd_projects).contains(this.file.asLink())'
formulas:
  paper: 'file.asLink(note.title)'
views:
  - type: table
    name: 本课题论文
    order:
      - formula.paper
      - note.year
      - note.tags
      - note.last_page
```

Here `this.file` refers to the current project note. Keep the snippet inside a `base` code fence when embedding it. Compatibility with the template was checked against Obsidian 1.14.4; future Obsidian versions may change Bases behaviour, so try it on a copy of your vault first.

## Data locations

- **Vault:** resolved automatically from the currently open Obsidian vault (or the first registered vault); without Obsidian it falls back to `~/Documents/Obsidian Vault`. The **归档库** dropdown under **Plugins → Interlinear → 设置 → 数据与关于** lets you pick a discovered Obsidian vault, the default archive folder, or a custom folder; picking a path writes `vaultPath` in the plugin row config, while automatic detection clears it. A previously saved `vaultPath` in `settings.json` still wins over auto-detection when the row value is cleared, and a manual `vaultPath` in the profile YAML works the same way. The plugin never scans or rewrites unrelated vault folders.
- **Plugin data:** defaults to `~/Documents/ResearchDesk` on your machine (configurable with `dataRoot`). It stores caches, backups, and downloaded/imported upload staging; it is not a paper library, a cloud service, or a password store.
- **Reading and AI defaults:** the default answer mode, auto-resume and auto-bilingual preferences live in `<dataRoot>/settings.json` (alongside any saved `vaultPath`). They contain no API key.
- **AI provider:** model calls are routed through DeepSeek Harness to the provider, model and reasoning effort chosen in **设置 → 数据与关于 → 模型** from DSH's model catalog. The defaults remain the `deepseek-official` provider with `deepseek-flash` for both the main model (Q&A, term lookup, summaries) and the translation model (selection translation, bilingual pages, translation briefs). The DeepSeek API key you paste into Interlinear is stored only in DSH's credential store (`DEEPSEEK_API_KEY`) and is used for the DeepSeek official route; Interlinear never keeps a copy in its config, vault, data folder or logs. Other providers use the credentials configured in DSH's own model settings.

To move or restore a vault, stop the plugin first, back up the entire `<vault>/Research/` directory (or use [the provided scripts](../scripts/backup-vault.mjs)), and copy it back before reopening the vault. Do not edit `.research-desk` cache files by hand.
