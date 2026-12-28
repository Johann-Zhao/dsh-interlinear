# Bilingual README design notes

- `README.md` is the default English entry point; `README.zh-CN.md` is the Simplified Chinese equivalent. Keep both in sync when features or installation steps change.
- Screenshots live in `docs/assets/readme/` and are real captures of Research Desk running in DeepSeek Harness Desktop on Windows, with real papers and real model output. They must never contain an API key, credential store content, or private personal notes.
- DSH plugin detail documents (`docs/DETAIL.md`, `docs/DETAIL.zh.md`) each contain exactly one image line, as required by the DSH plugin-details convention. `docs/preview.webp` is a 16:9 real screenshot of the bilingual view; `icon.svg` is the original plugin mark.
- Keep installation instructions aligned with the actual committed `lib/` build. If source changes, run `npm run build` and commit the rebuilt `lib/` so `github:` installs keep working without lifecycle scripts.
