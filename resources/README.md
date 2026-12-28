# Bundled resources

## `dict.json`

- **Source:** [ECDICT](https://github.com/skywind3000/ECDICT) by skywind3000 (MIT License; Copyright (c) 2025 Linwei). See `third_party/ECDICT-LICENSE.txt`.
- **Builder:** `scripts/build-dict.mjs` reads an `ecdict.csv` export from ECDICT and keeps high-frequency entries with Chinese definitions. The generated `dict.json` is copied into `lib/resources/dict.json` by `npm run build`.
- **Purpose:** local word/phrase lookup. Single words or short phrases that hit this offline dictionary are answered without a model call; full-sentence translation still uses the configured model.
- **License:** the bundled dictionary data is covered by the ECDICT MIT license above; the original ECDICT project is not affiliated with Research Desk.
