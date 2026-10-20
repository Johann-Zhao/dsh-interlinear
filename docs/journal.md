# 开发日志（每日 3 行）

> 规则：每天结束时写 3 行；每周日做一次 15 分钟复盘（见 `00-总规划.md` §7）。

## 2026-10-20
- 做了什么：完成 M0 立项基线文档（总规划/需求/架构/复用矩阵/流程/WBS/测试计划/ADR）；补齐用户新增的划词翻译/一扫即查/归档分类需求（需求基线 v1.1）；搭好插件脚手架并通过 typecheck/lint/12 个单测；插件已安装进 DSH，侧栏「科研工作台」可见、Host 行 active
- 对齐需求：FR-LIB/ARCH/READ/TRANS/LOOK/EVID/NOTE（基线 v1.1）；M1 T1.1–T1.4
- 明天第一步：T1.5 PDF 渲染 spike（pdfjs-dist 6.4 + client chunk 懒加载）

## 2026-10-20（第 2 段）
- 做了什么：实现 PDF 解析器（页码/行/段落/outline，真实论文验证）与引用绑定器（三级匹配、丢弃未绑定、页码校验，35 个测试全绿）；客户端 pdf.js chunk（内联 worker + 文本层）；页面上真实渲染 Keshav 论文并成功拖选标题；定位 Host RPC 405 根因（缺静态 inject）并写 ADR-0006
- 对齐需求：FR-READ-01/02、FR-EVID-02/03、FR-LIB-05；M1 T1.5/T1.7 完成、T1.6 部分、T1.4 待重启复验
- 明天第一步：重启 DSH 后复验 `/research-desk/ping`（预期 200/401→页面显示正常），随后清理 spike 调试端点、进入 M2 存储与入库

## 2026-10-20（第 3 段）
- 做了什么：实现 M2 核心：LibraryStore（frontmatter/zod/原子写/去重/命名）、入库流水线（解析→DOI→Crossref→分类→落盘）、Crossref 元数据模块、PHM 受控词表分类、Host RPC 三个库端点；补宿主插件注册测试；测试数 35→78 全绿；发现并修复 pdf.js 转移 ArrayBuffer 导致入库复用失效的问题
- 对齐需求：FR-LIB-02/03/04/05、FR-ARCH-01/02、FR-NOTE-02/03；M2 T2.1/T2.2/T2.3/T2.4 完成，T2.9 关键词版完成
- 明天第一步：待用户重启 DSH 后验证 RPC；随后补 M2 的导入入口与库列表 UI（T2.5/T2.6）

<!-- 模板：
## YYYY-MM-DD
- 做了什么：
- 对齐需求（FR ID）：
- 明天第一步：
-->
