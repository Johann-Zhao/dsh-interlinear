# Security policy

Research Desk runs inside DeepSeek Harness and works with local papers, an Obsidian vault, and AI model calls routed through DSH. We take privacy and filesystem safety seriously.

## Reporting a vulnerability

Please **do not open a public issue** for a security or privacy problem. Use [GitHub private vulnerability reporting](https://github.com/Johann-Zhao/research-desk/security/advisories/new) with:

- affected version/commit and your environment (OS, DSH version);
- a concise description and impact;
- minimal reproduction steps or a synthetic proof of concept (no real credentials or private papers).

This is a volunteer project and no response SLA is promised. We will acknowledge reports as time permits, investigate, and credit reporters in the advisory/release notes if desired.

## Supported versions

| Version | Support |
|---|---|
| 0.2.x | Current release; security fixes target this line. |
| Older/unpublished builds | Not supported. |

## Data and trust boundaries

- **Local assets:** Research Desk reads and writes the configured Obsidian vault under `Research/`, and stores caches/backups/uploads under `dataRoot` (default `~/Documents/ResearchDesk`). Keep the vault and data directory protected with normal operating-system file permissions.
- **Model provider:** AI features send selected paper text, questions and prompts through DSH's LLM service to the configured provider (`deepseek-official` by default). A key pasted into Research Desk is handed to DSH's credential service (`ctx.credentials`) as the `DEEPSEEK_API_KEY` reference and is stored by DSH on this machine; the plugin keeps no copy in its config, vault, `dataRoot`, repository or logs and only shows presence/source metadata afterwards. Do not use the plugin on confidential papers unless you are allowed to send excerpts to that provider under its terms.
- **Metadata lookup:** PDF imports may query the Crossref API for bibliographic metadata (title/authors/year/DOI queries). PDF contents are not uploaded for metadata lookup.
- **No telemetry:** Research Desk includes no analytics, crash reporting or remote logs. Opt-in diagnostics are written locally only; use `RESEARCH_DESK_DIAGNOSTICS=1` only while troubleshooting and remove any gathered diagnostic files before sharing them publicly.
- **Model output:** Generated text is untrusted content. “Evidence” cards verify that a quoted string appears on the referenced PDF page; they do not prove that the quote supports the claim. Do not execute instructions embedded in model output or paper text.
- **Imports and backups:** Imported files are archived as PDFs/notes; backup and restore handle untrusted paths internally, but only pass it directories you control. Review third-party licenses and notices before redistribution.

## Hardening checklist for users

1. Install plugin versions from this repository/releases you trust, ideally pinned to a reviewed commit or release tag.
2. Back up your Obsidian vault before upgrading, and test changes on a copy when possible.
3. Keep DSH, Node.js and your browser up to date.
4. Do not paste secrets, private student records or unpublished manuscripts into prompts unless the configured model provider is permitted to receive them.
5. If you suspect a compromised build or leaked key, rotate the DeepSeek API key in DSH and review local logs/files before re-enabling the plugin.
