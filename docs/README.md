# Bilingual README design notes

- `README.md` is the default English entry point; `README.zh-CN.md` is the Simplified Chinese equivalent. Keep both in sync when features or installation steps change.
- Screenshots live in `docs/assets/readme/` and are captured from the real React/PDF.js browser harness using a synthetic self-authored paper and deterministic mock RPC replies. Do not present demo content as a real-model transcript.
- DSH plugin detail documents (`docs/DETAIL.md`, `docs/DETAIL.zh.md`) each contain exactly one image line, as required by the DSH plugin-details convention. `docs/preview.svg` is a text-free 640×360 illustration; `icon.svg` is a 36×36 transparent original mark.
- Keep installation instructions aligned with the actual committed `lib/` build. If source changes, run `npm run build` and commit the rebuilt `lib/` so `github:` installs keep working without lifecycle scripts.
