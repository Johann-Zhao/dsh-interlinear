# 测试 fixtures（真实样本仅人工验证，不入库）

本目录里的 PDF **不提交到 git**（`.gitignore` 已忽略 `*.pdf`），原因是版权与体积。
干净检出只有本说明文件，没有实际 PDF。

## 核心测试不依赖本目录

`npx vitest run` 的核心测试全部使用 `tests/helpers/generated-paper.ts` 在临时目录按需生成的自有 PDF：

- 3 页与 15 页两种确定性文档（固定字节，无随机数、无网络、无外部 PDF 读取）；
- 第 1 页含标题、作者、摘要、关键词，随后为双栏正文；
- 第 2 页含公式样式的独立行；每页均有阈值所需的充足文本量；
- 文本全部由本仓库代码内的词库和句子模板生成，不含任何真实论文段落。

因此解析、绑定、导入、vault reader、翻译简报、聊天管线与懒加载 LLM 等核心测试在未跟踪
fixtures 目录不存在时仍会完整执行，没有 `skipIf(!existsSync(...))` 或静默跳过。

## 真实样本（显式人工验证）

以下样本只用于人工复核真实论文版式。默认 `npx vitest run` 不会执行真实样本断言；
需要显式设置 `RD_REAL_PAPERS=1` 才会运行 `tests/manual/real-paper-bilingual.test.ts`：

```powershell
$env:RD_REAL_PAPERS='1'
npx vitest run tests/manual/real-paper-bilingual.test.ts
```

可选环境变量覆盖样本路径：

- `RD_KESHAV_PDF`：默认 `tests/fixtures/keshav-2007-how-to-read-a-paper.pdf`
- `RD_ATTENTION_PDF`：默认 `tests/fixtures/arxiv-1706-03762-attention.pdf`
- `RD_FASTRUA_PDF`：默认 `tests/fixtures/nd-guo-fast-rua.pdf`（本机原始文件可按需指向）

| 文件 | 用途 | 获取方式 |
|---|---|---|
| `keshav-2007-how-to-read-a-paper.pdf` | 真实 3 页、无 outline、经典排版（人工版式复核） | Keshav, S. (2007). How to Read a Paper. ACM SIGCOMM CCR 37(3):83–84. DOI 10.1145/1273445.1273458；镜像 `web.stanford.edu/class/ee384m/Handouts/HowtoReadPaper.pdf` |
| `arxiv-1706-03762-attention.pdf` | 真实 15 页、双栏、多图、有版面复杂度（人工版式复核） | arXiv:1706.03762（Attention Is All You Need） |
| `nd-guo-fast-rua.pdf`（任意位置） | 真实 Fast-RUA 多页版式（人工公式/参考文献复核） | 由 `RD_FASTRUA_PDF` 指定本机样本 |

## 可选：生成真实样本进行人工验证

```powershell
# 需要代理（本机直连 arXiv 可能失败）
$env:HTTPS_PROXY='http://127.0.0.1:7993'
node --use-env-proxy -e "fetch('https://arxiv.org/pdf/1706.03762').then(async r=>require('fs').writeFileSync('packages/research-desk/tests/fixtures/arxiv-1706-03762-attention.pdf', Buffer.from(await r.arrayBuffer())))"
```

> 生产代码不依赖这些文件；它们也不参与干净检出的核心测试。`tests/manual/corpus.test.ts`
> 可用 `RD_CORPUS` 指向任意真实论文目录进行手动抽查。
