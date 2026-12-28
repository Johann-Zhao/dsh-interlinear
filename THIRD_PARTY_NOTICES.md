# Third-party notices

Research Desk is licensed under the [MIT License](LICENSE). The release also includes or depends on the third-party components below. Their own licenses govern those components.

## Bundled resources and assets

- **ECDICT dictionary data** — `resources/dict.json`, built from [ECDICT](https://github.com/skywind3000/ECDICT), Copyright (c) 2025 Linwei, MIT License. The full license text is in [`third_party/ECDICT-LICENSE.txt`](third_party/ECDICT-LICENSE.txt).
- **PDF.js** (`pdfjs-dist`) — Apache-2.0. The worker and WASM decoder portions are bundled into `lib/client.pdf.js`. License text: [`third_party/pdfjs-dist-6.4.299-LICENSE`](third_party/pdfjs-dist-6.4.299-LICENSE).
- **Screenshots and illustrations** — `docs/assets/readme/*.webp`, `docs/preview.svg`, and `icon.svg` were produced for this project from its own UI/test fixtures and contain no third-party photos or paper content. The browser harness uses a self-authored synthetic PDF. The UI renders the built-in PDF.js viewer engine; React and markdown libraries are loaded from the host/package dependencies.
- **Test-only tooling** — Playwright, esbuild, Vitest, TypeScript, Biome and related development packages are listed in `devDependencies` for reproducing checks and are not needed by end users to run the plugin.

## Production dependencies and transitive packages

The following packages are installed from npm as runtime dependencies (directly or transitively) by `npm ci`. License texts are collected in `third_party/`. Version numbers reflect the 0.1.0 lockfile; rebuilds may update transitive versions within the declared ranges.

| Package | Version | License | License text |
|---|---:|---|---|
| `@napi-rs/canvas` | 1.0.11 | MIT | [`_napi-rs_canvas-1.0.11-LICENSE`](third_party/_napi-rs_canvas-1.0.11-LICENSE) |
| `@types/debug` | 4.1.13 | MIT | [`_types_debug-4.1.13-LICENSE`](third_party/_types_debug-4.1.13-LICENSE) |
| `@types/estree` | 1.0.9 | MIT | [`_types_estree-1.0.9-LICENSE`](third_party/_types_estree-1.0.9-LICENSE) |
| `@types/estree-jsx` | 1.0.5 | MIT | [`_types_estree-jsx-1.0.5-LICENSE`](third_party/_types_estree-jsx-1.0.5-LICENSE) |
| `@types/hast` | 3.0.5 | MIT | [`_types_hast-3.0.5-LICENSE`](third_party/_types_hast-3.0.5-LICENSE) |
| `@types/mdast` | 4.0.4 | MIT | [`_types_mdast-4.0.4-LICENSE`](third_party/_types_mdast-4.0.4-LICENSE) |
| `@types/ms` | 2.1.0 | MIT | [`_types_ms-2.1.0-LICENSE`](third_party/_types_ms-2.1.0-LICENSE) |
| `@types/prop-types` | 15.7.15 | MIT | [`_types_prop-types-15.7.15-LICENSE`](third_party/_types_prop-types-15.7.15-LICENSE) |
| `@types/react` | 18.3.31 | MIT | [`_types_react-18.3.31-LICENSE`](third_party/_types_react-18.3.31-LICENSE) |
| `@types/unist` | 2.0.11 | MIT | [`_types_unist-2.0.11-LICENSE`](third_party/_types_unist-2.0.11-LICENSE) |
| `@types/unist` | 3.0.3 | MIT | [`_types_unist-3.0.3-LICENSE`](third_party/_types_unist-3.0.3-LICENSE) |
| `@ungap/structured-clone` | 1.4.0 | ISC | [`_ungap_structured-clone-1.4.0-LICENSE`](third_party/_ungap_structured-clone-1.4.0-LICENSE) |
| `bail` | 2.0.2 | MIT | [`bail-2.0.2-license`](third_party/bail-2.0.2-license) |
| `ccount` | 2.0.1 | MIT | [`ccount-2.0.1-license`](third_party/ccount-2.0.1-license) |
| `character-entities` | 2.0.2 | MIT | [`character-entities-2.0.2-license`](third_party/character-entities-2.0.2-license) |
| `character-entities-html4` | 2.1.0 | MIT | [`character-entities-html4-2.1.0-license`](third_party/character-entities-html4-2.1.0-license) |
| `character-entities-legacy` | 3.0.0 | MIT | [`character-entities-legacy-3.0.0-license`](third_party/character-entities-legacy-3.0.0-license) |
| `character-reference-invalid` | 2.0.1 | MIT | [`character-reference-invalid-2.0.1-license`](third_party/character-reference-invalid-2.0.1-license) |
| `comma-separated-tokens` | 2.0.3 | MIT | [`comma-separated-tokens-2.0.3-license`](third_party/comma-separated-tokens-2.0.3-license) |
| `csstype` | 3.2.3 | MIT | [`csstype-3.2.3-LICENSE`](third_party/csstype-3.2.3-LICENSE) |
| `debug` | 4.4.3 | MIT | [`debug-4.4.3-LICENSE`](third_party/debug-4.4.3-LICENSE) |
| `decode-named-character-reference` | 1.3.0 | MIT | [`decode-named-character-reference-1.3.0-license`](third_party/decode-named-character-reference-1.3.0-license) |
| `dequal` | 2.0.3 | MIT | [`dequal-2.0.3-license`](third_party/dequal-2.0.3-license) |
| `devlop` | 1.1.0 | MIT | [`devlop-1.1.0-license`](third_party/devlop-1.1.0-license) |
| `escape-string-regexp` | 5.0.0 | MIT | [`escape-string-regexp-5.0.0-license`](third_party/escape-string-regexp-5.0.0-license) |
| `estree-util-is-identifier-name` | 3.0.0 | MIT | [`estree-util-is-identifier-name-3.0.0-license`](third_party/estree-util-is-identifier-name-3.0.0-license) |
| `extend` | 3.0.2 | MIT | [`extend-3.0.2-LICENSE`](third_party/extend-3.0.2-LICENSE) |
| `hast-util-to-jsx-runtime` | 2.3.6 | MIT | [`hast-util-to-jsx-runtime-2.3.6-license`](third_party/hast-util-to-jsx-runtime-2.3.6-license) |
| `hast-util-whitespace` | 3.0.0 | MIT | [`hast-util-whitespace-3.0.0-license`](third_party/hast-util-whitespace-3.0.0-license) |
| `html-url-attributes` | 3.0.1 | MIT | [`html-url-attributes-3.0.1-license`](third_party/html-url-attributes-3.0.1-license) |
| `inline-style-parser` | 0.2.7 | MIT | [`inline-style-parser-0.2.7-LICENSE`](third_party/inline-style-parser-0.2.7-LICENSE) |
| `is-alphabetical` | 2.0.1 | MIT | [`is-alphabetical-2.0.1-license`](third_party/is-alphabetical-2.0.1-license) |
| `is-alphanumerical` | 2.0.1 | MIT | [`is-alphanumerical-2.0.1-license`](third_party/is-alphanumerical-2.0.1-license) |
| `is-decimal` | 2.0.1 | MIT | [`is-decimal-2.0.1-license`](third_party/is-decimal-2.0.1-license) |
| `is-hexadecimal` | 2.0.1 | MIT | [`is-hexadecimal-2.0.1-license`](third_party/is-hexadecimal-2.0.1-license) |
| `is-plain-obj` | 4.1.0 | MIT | [`is-plain-obj-4.1.0-license`](third_party/is-plain-obj-4.1.0-license) |
| `js-tokens` | 4.0.0 | MIT | [`js-tokens-4.0.0-LICENSE`](third_party/js-tokens-4.0.0-LICENSE) |
| `longest-streak` | 3.1.0 | MIT | [`longest-streak-3.1.0-license`](third_party/longest-streak-3.1.0-license) |
| `loose-envify` | 1.4.0 | MIT | [`loose-envify-1.4.0-LICENSE`](third_party/loose-envify-1.4.0-LICENSE) |
| `markdown-table` | 3.0.4 | MIT | [`markdown-table-3.0.4-license`](third_party/markdown-table-3.0.4-license) |
| `mdast-util-find-and-replace` | 3.0.3 | MIT | [`mdast-util-find-and-replace-3.0.3-license`](third_party/mdast-util-find-and-replace-3.0.3-license) |
| `mdast-util-from-markdown` | 2.1.0 | MIT | [`mdast-util-from-markdown-2.1.0-license`](third_party/mdast-util-from-markdown-2.1.0-license) |
| `mdast-util-gfm` | 3.1.0 | MIT | [`mdast-util-gfm-3.1.0-license`](third_party/mdast-util-gfm-3.1.0-license) |
| `mdast-util-gfm-autolink-literal` | 2.0.1 | MIT | [`mdast-util-gfm-autolink-literal-2.0.1-license`](third_party/mdast-util-gfm-autolink-literal-2.0.1-license) |
| `mdast-util-gfm-footnote` | 2.1.0 | MIT | [`mdast-util-gfm-footnote-2.1.0-license`](third_party/mdast-util-gfm-footnote-2.1.0-license) |
| `mdast-util-gfm-strikethrough` | 2.0.1 | MIT | [`mdast-util-gfm-strikethrough-2.0.1-license`](third_party/mdast-util-gfm-strikethrough-2.0.1-license) |
| `mdast-util-gfm-table` | 2.0.0 | MIT | [`mdast-util-gfm-table-2.0.0-license`](third_party/mdast-util-gfm-table-2.0.0-license) |
| `mdast-util-gfm-task-list-item` | 2.0.0 | MIT | [`mdast-util-gfm-task-list-item-2.0.0-license`](third_party/mdast-util-gfm-task-list-item-2.0.0-license) |
| `mdast-util-mdx-expression` | 2.0.1 | MIT | [`mdast-util-mdx-expression-2.0.1-license`](third_party/mdast-util-mdx-expression-2.0.1-license) |
| `mdast-util-mdx-jsx` | 3.2.0 | MIT | [`mdast-util-mdx-jsx-3.2.0-license`](third_party/mdast-util-mdx-jsx-3.2.0-license) |
| `mdast-util-mdxjs-esm` | 2.0.1 | MIT | [`mdast-util-mdxjs-esm-2.0.1-license`](third_party/mdast-util-mdxjs-esm-2.0.1-license) |
| `mdast-util-phrasing` | 4.1.0 | MIT | [`mdast-util-phrasing-4.1.0-license`](third_party/mdast-util-phrasing-4.1.0-license) |
| `mdast-util-to-hast` | 13.2.1 | MIT | [`mdast-util-to-hast-13.2.1-license`](third_party/mdast-util-to-hast-13.2.1-license) |
| `mdast-util-to-markdown` | 2.2.0 | MIT | [`mdast-util-to-markdown-2.2.0-license`](third_party/mdast-util-to-markdown-2.2.0-license) |
| `mdast-util-to-string` | 4.0.0 | MIT | [`mdast-util-to-string-4.0.0-license`](third_party/mdast-util-to-string-4.0.0-license) |
| `micromark` | 4.0.3 | MIT | [`micromark-4.0.3-license`](third_party/micromark-4.0.3-license) |
| `micromark-core-commonmark` | 2.0.4 | MIT | [`micromark-core-commonmark-2.0.4-license`](third_party/micromark-core-commonmark-2.0.4-license) |
| `micromark-extension-gfm` | 3.0.0 | MIT | [`micromark-extension-gfm-3.0.0-license`](third_party/micromark-extension-gfm-3.0.0-license) |
| `micromark-extension-gfm-autolink-literal` | 2.1.0 | MIT | [`micromark-extension-gfm-autolink-literal-2.1.0-license`](third_party/micromark-extension-gfm-autolink-literal-2.1.0-license) |
| `micromark-extension-gfm-footnote` | 2.1.0 | MIT | [`micromark-extension-gfm-footnote-2.1.0-license`](third_party/micromark-extension-gfm-footnote-2.1.0-license) |
| `micromark-extension-gfm-strikethrough` | 2.1.0 | MIT | [`micromark-extension-gfm-strikethrough-2.1.0-license`](third_party/micromark-extension-gfm-strikethrough-2.1.0-license) |
| `micromark-extension-gfm-table` | 2.1.2 | MIT | [`micromark-extension-gfm-table-2.1.2-license`](third_party/micromark-extension-gfm-table-2.1.2-license) |
| `micromark-extension-gfm-tagfilter` | 2.0.0 | MIT | [`micromark-extension-gfm-tagfilter-2.0.0-license`](third_party/micromark-extension-gfm-tagfilter-2.0.0-license) |
| `micromark-extension-gfm-task-list-item` | 2.1.0 | MIT | [`micromark-extension-gfm-task-list-item-2.1.0-license`](third_party/micromark-extension-gfm-task-list-item-2.1.0-license) |
| `micromark-factory-destination` | 2.0.1 | MIT | [`micromark-factory-destination-2.0.1-license`](third_party/micromark-factory-destination-2.0.1-license) |
| `micromark-factory-label` | 2.0.1 | MIT | [`micromark-factory-label-2.0.1-license`](third_party/micromark-factory-label-2.0.1-license) |
| `micromark-factory-space` | 2.1.0 | MIT | [`micromark-factory-space-2.1.0-license`](third_party/micromark-factory-space-2.1.0-license) |
| `micromark-factory-title` | 2.0.1 | MIT | [`micromark-factory-title-2.0.1-license`](third_party/micromark-factory-title-2.0.1-license) |
| `micromark-factory-whitespace` | 2.0.1 | MIT | [`micromark-factory-whitespace-2.0.1-license`](third_party/micromark-factory-whitespace-2.0.1-license) |
| `micromark-util-character` | 2.1.1 | MIT | [`micromark-util-character-2.1.1-license`](third_party/micromark-util-character-2.1.1-license) |
| `micromark-util-chunked` | 2.0.1 | MIT | [`micromark-util-chunked-2.0.1-license`](third_party/micromark-util-chunked-2.0.1-license) |
| `micromark-util-classify-character` | 2.0.1 | MIT | [`micromark-util-classify-character-2.0.1-license`](third_party/micromark-util-classify-character-2.0.1-license) |
| `micromark-util-combine-extensions` | 2.0.1 | MIT | [`micromark-util-combine-extensions-2.0.1-license`](third_party/micromark-util-combine-extensions-2.0.1-license) |
| `micromark-util-decode-numeric-character-reference` | 2.0.2 | MIT | [`micromark-util-decode-numeric-character-reference-2.0.2-license`](third_party/micromark-util-decode-numeric-character-reference-2.0.2-license) |
| `micromark-util-decode-string` | 2.0.1 | MIT | [`micromark-util-decode-string-2.0.1-license`](third_party/micromark-util-decode-string-2.0.1-license) |
| `micromark-util-edit-map` | 1.0.0 | MIT | [`micromark-util-edit-map-1.0.0-license`](third_party/micromark-util-edit-map-1.0.0-license) |
| `micromark-util-encode` | 2.0.1 | MIT | [`micromark-util-encode-2.0.1-license`](third_party/micromark-util-encode-2.0.1-license) |
| `micromark-util-html-tag-name` | 2.0.1 | MIT | [`micromark-util-html-tag-name-2.0.1-license`](third_party/micromark-util-html-tag-name-2.0.1-license) |
| `micromark-util-normalize-identifier` | 2.0.1 | MIT | [`micromark-util-normalize-identifier-2.0.1-license`](third_party/micromark-util-normalize-identifier-2.0.1-license) |
| `micromark-util-resolve-all` | 2.0.1 | MIT | [`micromark-util-resolve-all-2.0.1-license`](third_party/micromark-util-resolve-all-2.0.1-license) |
| `micromark-util-sanitize-uri` | 2.0.1 | MIT | [`micromark-util-sanitize-uri-2.0.1-license`](third_party/micromark-util-sanitize-uri-2.0.1-license) |
| `micromark-util-subtokenize` | 2.1.0 | MIT | [`micromark-util-subtokenize-2.1.0-license`](third_party/micromark-util-subtokenize-2.1.0-license) |
| `micromark-util-symbol` | 2.0.1 | MIT | [`micromark-util-symbol-2.0.1-license`](third_party/micromark-util-symbol-2.0.1-license) |
| `micromark-util-types` | 2.0.3 | MIT | [`micromark-util-types-2.0.3-license`](third_party/micromark-util-types-2.0.3-license) |
| `ms` | 2.1.3 | MIT | [`ms-2.1.3-license.md`](third_party/ms-2.1.3-license.md) |
| `parse-entities` | 4.0.2 | MIT | [`parse-entities-4.0.2-license`](third_party/parse-entities-4.0.2-license) |
| `pdfjs-dist` | 6.4.299 | Apache-2.0 | [`pdfjs-dist-6.4.299-LICENSE`](third_party/pdfjs-dist-6.4.299-LICENSE) |
| `property-information` | 7.2.0 | MIT | [`property-information-7.2.0-license`](third_party/property-information-7.2.0-license) |
| `react` | 18.3.1 | MIT | [`react-18.3.1-LICENSE`](third_party/react-18.3.1-LICENSE) |
| `react-markdown` | 10.1.0 | MIT | [`react-markdown-10.1.0-license`](third_party/react-markdown-10.1.0-license) |
| `remark-gfm` | 4.0.1 | MIT | [`remark-gfm-4.0.1-license`](third_party/remark-gfm-4.0.1-license) |
| `remark-parse` | 11.0.0 | MIT | [`remark-parse-11.0.0-license`](third_party/remark-parse-11.0.0-license) |
| `remark-rehype` | 11.1.2 | MIT | [`remark-rehype-11.1.2-license`](third_party/remark-rehype-11.1.2-license) |
| `remark-stringify` | 11.0.0 | MIT | [`remark-stringify-11.0.0-license`](third_party/remark-stringify-11.0.0-license) |
| `space-separated-tokens` | 2.0.2 | MIT | [`space-separated-tokens-2.0.2-license`](third_party/space-separated-tokens-2.0.2-license) |
| `stringify-entities` | 4.0.4 | MIT | [`stringify-entities-4.0.4-license`](third_party/stringify-entities-4.0.4-license) |
| `style-to-js` | 1.1.21 | MIT | [`style-to-js-1.1.21-LICENSE`](third_party/style-to-js-1.1.21-LICENSE) |
| `style-to-object` | 1.0.14 | MIT | [`style-to-object-1.0.14-LICENSE`](third_party/style-to-object-1.0.14-LICENSE) |
| `trim-lines` | 3.0.1 | MIT | [`trim-lines-3.0.1-license`](third_party/trim-lines-3.0.1-license) |
| `trough` | 2.2.0 | MIT | [`trough-2.2.0-license`](third_party/trough-2.2.0-license) |
| `unified` | 11.0.5 | MIT | [`unified-11.0.5-license`](third_party/unified-11.0.5-license) |
| `unist-util-is` | 6.0.1 | MIT | [`unist-util-is-6.0.1-license`](third_party/unist-util-is-6.0.1-license) |
| `unist-util-position` | 5.0.0 | MIT | [`unist-util-position-5.0.0-license`](third_party/unist-util-position-5.0.0-license) |
| `unist-util-stringify-position` | 4.0.0 | MIT | [`unist-util-stringify-position-4.0.0-license`](third_party/unist-util-stringify-position-4.0.0-license) |
| `unist-util-visit` | 5.1.0 | MIT | [`unist-util-visit-5.1.0-license`](third_party/unist-util-visit-5.1.0-license) |
| `unist-util-visit-parents` | 6.0.2 | MIT | [`unist-util-visit-parents-6.0.2-license`](third_party/unist-util-visit-parents-6.0.2-license) |
| `vfile` | 6.0.3 | MIT | [`vfile-6.0.3-license`](third_party/vfile-6.0.3-license) |
| `vfile-message` | 4.0.3 | MIT | [`vfile-message-4.0.3-license`](third_party/vfile-message-4.0.3-license) |
| `yaml` | 2.9.1 | ISC | [`yaml-2.9.1-LICENSE`](third_party/yaml-2.9.1-LICENSE) |
| `zod` | 4.6.7 | MIT | [`zod-4.6.7-LICENSE`](third_party/zod-4.6.7-LICENSE) |
| `zwitch` | 2.0.4 | MIT | [`zwitch-2.0.4-license`](third_party/zwitch-2.0.4-license) |

If you redistribute a modified build, keep these notices and the corresponding license files with it. For packages not listed individually, their license is included with the package in `node_modules/` at install time.
