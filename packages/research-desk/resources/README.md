# 内置资源

## dict.json

- 来源：[ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可），英文词条 + 中英释义
- 构建脚本：`node scripts/build-dict.mjs [ecdict.csv 路径]`
  - 默认读取 `%TEMP%/ecdict.csv`（首次需从上面仓库下载，约 63MB）
  - 过滤规则：有中文释义、属于常见考试词表或词频排名前 8 万
  - 取词频最高的 4 万词条，释义取前 3 条义项，输出 `[word, translation]` 数组
- 产物约 **2.09MB**，构建时复制到 `lib/resources/dict.json`，Host 在首次查词时惰性载入内存
- 用途：**单词/短语选中时直接命中词典，不调用大模型**；整句翻译仍走模型（`translate.selection`）
- 更新方式：下载新版 CSV 后重跑构建脚本即可，词典文件随插件发布
