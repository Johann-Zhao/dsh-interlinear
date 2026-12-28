# Contributing to Research Desk

Thanks for taking a look! Research Desk is a community DSH plugin for careful paper reading. Small, well-tested improvements are welcome.

## Before you start

- Open an issue first for a large feature, a new external dependency, or a change to the DSH slot/RPC surface.
- Use **Node.js 22+** and npm. The project is ESM/TypeScript.
- Please do not include real papers you cannot redistribute, API keys, `.credentials.yaml`, personal vault paths, or screenshots of private notes in issues or pull requests. Use the synthetic fixture PDFs in `tests/` or a self-authored sample.

## Development

```sh
npm ci
npx playwright install chromium   # once, for browser tests
npm run check                     # typecheck + Biome lint + Vitest
npm run test:browser              # Playwright + real React/PDF.js harness
npm run build                     # rebuild lib/ (Host, Client, PDF chunk)
```

`npm run verify:clean` clones the current commit into a fresh temp directory and runs install, checks, build, and browser tests there. It is the best final check before a release.

## Source layout

- `src/host/` — DSH Host plugin: `/research-desk` RPC, Obsidian vault workspace and notes, PDF text extraction, context/translation/summary/chat orchestration.
- `src/client/` — React 18 client UI rendered into DSH slots. Large views live in `client/library/` and small pure helpers next to their callers.
- `src/shared/` — shared RPC/workspace/translate types and constants; keep this dependency-free of Node/DOM APIs where possible.
- `tests/unit/`, `tests/integration/`, `tests/browser/` — see [tests/browser/README.md](tests/browser/README.md).

## What to keep in mind

1. **Local-first and safe writes.** Notes, PDFs and user-authored Obsidian content are user assets. Preserve unknown content, use atomic writes/backups, and never overwrite a changed note or PDF without an explicit conflict path.
2. **Model access goes through DSH.** Use the DSH LLM service and the `deepseek-official` provider; do not add model HTTP calls to the plugin. Credentials belong in DSH: write a user-pasted key only through `ctx.credentials.set('DEEPSEEK_API_KEY', …)` and read only `describe()` metadata. Never persist a key in plugin config, the vault, `dataRoot`, logs or fixtures.
3. **No secrets in tracked files or fixtures.** Tests may use obviously fake placeholder strings; never a real credential.
4. **Regenerate built output.** `lib/` is committed so `dsh plugin add github:...` works without lifecycle scripts. Run `npm run build` after changing files that affect Host/Client bundles and include `lib/` in the same pull request.
5. **Keep the two READMEs in sync.** Update both `README.md` and `README.zh-CN.md` for user-visible changes, and both `docs/DETAIL.md` / `docs/DETAIL.zh.md` when plugin-detail metadata changes. DSH detail documents intentionally contain one feature image line.
6. **Screenshots are evidence, not marketing fiction.** Capture them from the real DSH Desktop UI running the plugin (or label mock/demo content clearly if a harness is used for a specific test). Screenshots must never show an API key, credential content or private personal notes.
7. **Test behavior, not just helpers.** Add focused unit tests for pure logic and a browser replay when a change affects layout, focus, input methods, caching or async ordering.

## Pull requests

- Keep changes focused and describe the user-visible effect, tests added/updated, and any limitation.
- Run `npm run check`, `npm run test:browser`, and `npm run build` before submitting.
- Do not commit `node_modules/`, `.tmp/`, logs, real PDFs or personal vault data.
- By contributing, you agree that your contribution is provided under the MIT License unless a file clearly states otherwise.

## Reporting

- Bugs/feature requests: open a GitHub issue with DSH version, operating system, steps to reproduce, and expected vs actual behavior. Redact private paths and paper content.
- Security issues: follow [SECURITY.md](SECURITY.md), not a public issue.
