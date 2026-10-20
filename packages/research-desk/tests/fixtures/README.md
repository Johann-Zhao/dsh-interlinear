# 测试 fixtures（本地专用，不入库）

本目录的 PDF **不提交到 git**（`.gitignore` 已忽略 `*.pdf`），原因是版权与体积。

用途：解析器与绑定器的集成测试。缺失时相关测试自动跳过（`describe.skipIf`）。

## 需要的文件

| 文件 | 用途 | 获取方式 |
|---|---|---|
| `keshav-2007-how-to-read-a-paper.pdf` | 3 页、无 outline、经典排版 | Keshav, S. (2007). How to Read a Paper. ACM SIGCOMM CCR 37(3):83–84. DOI 10.1145/1273445.1273458；镜像 `web.stanford.edu/class/ee384m/Handouts/HowtoReadPaper.pdf` |
| `arxiv-1706-03762-attention.pdf` | 15 页、双栏、多图、有版面复杂度 | arXiv:1706.03762（Attention Is All You Need） |

## 重新生成

```powershell
# 需要代理（本机直连 arXiv 可能失败）
$env:HTTPS_PROXY='http://127.0.0.1:7993'
node --use-env-proxy -e "fetch('https://arxiv.org/pdf/1706.03762').then(async r=>require('fs').writeFileSync('packages/research-desk/tests/fixtures/arxiv-1706-03762-attention.pdf', Buffer.from(await r.arrayBuffer())))"
```

> 生产代码不依赖这些文件；它们只用于 `npm run test` 的本地验证。
