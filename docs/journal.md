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

## 2026-10-20（第 4 段）
- 做了什么：实现 M3/M4 后端纯逻辑：LLM 端口（JSON 提取/重试）、5C 预填（绑定器回验、未绑定丢弃）、PHM 术语包（27 条）、分层查词（四级降级）、划词翻译服务（术语一致性重试、切块、缓存键）；测试 78→112 全绿
- 对齐需求：FR-READ-03、FR-EVID-02/03、FR-LOOK-02/03/05、FR-TRANS-02/03/04、FR-DOM-01；M3 T3.3 与 M4 T4.1/T4.4 后端完成
- 明天第一步：把 fivec/translate/lookup 接到 Host RPC（需 llm 服务注入验证）——前提仍是重启 DSH 后先验 RPC 主线

## 2026-10-20（第 5 段）
- 做了什么：实现 DSH LLM 生产适配器（按 `llm.stream` 真实契约：GenerateOptions/StreamChunk）、精读笔记落盘服务（5C 正文 + claims.json + 人写门禁 + 状态推进），修复 frontmatter 更新覆盖笔记正文的真实缺陷；测试 112→122
- 对齐需求：FR-READ-03、FR-NOTE-01/03/04、FR-EVID-04；M3 T3.3/T3.7 后端完成
- 明天第一步：若已重启则验证 RPC 并接 fivec/note/translate/lookup 端点；否则继续做 M2 批量扫描与分类覆盖后端

## 2026-10-20（第 6 段）
- 做了什么：通过 `set_plugin` 开关强制重新 import，暴露真实错误 `Dynamic require of "process"`；把 zod/yaml 外置（Host bundle 1MB→40KB）；按 mnemon 姿势改为运行时注入 `['connection','webServer']` + `extend({webServer})` 注册；加诊断日志定位；**最终通道 405→401，页面显示「插件桥接正常」**，M1 全部完成
- 对齐需求：M1 T1.4；ADR-0006 重写（无需重启、注入姿势、bundle 规则）
- 明天第一步：做 M2 的导入入口与库列表 UI，用真实 PDF 验证 `library.import` 端到端

## 2026-10-20（第 7 段）
- 做了什么：页面加「论文库」区块（PDF 路径输入/导入/刷新/列表）并真实点击验证：Keshav PDF 全链路导入成功（解析 high、3 页、PDF 复制入库、列表刷新）；两轮发现并修掉 Crossref 标题误匹配（同主题不同论文），最终标题正确、DOI/年份不再编造；125 个测试全绿
- 对齐需求：FR-LIB-01/02/03/04/05/06、FR-ARCH-02；M2 T2.3/T2.4 联网验证，T2.5/T2.6 基础版完成
- 明天第一步：M2 分类覆盖/批量改类 + 文件夹批量导入；随后接 5C/翻译/查词 RPC 与阅读器前端

## 2026-10-20（第 8 段）
- 做了什么：实现 PaperService（缓存解析、open/prefill/notes/translate/lookup/updateMeta）+ 7 个新 RPC 端点 + 页面阅读区块；**真机跑通精读首遍闭环**：打开 PDF → 真实 DeepSeek 预填 5C（8 条引用全部回验通过）→ 人写三项 → 保存后 paper.md/claims.json/状态机全部正确
- 对齐需求：FR-READ-01/03、FR-EVID-01/02/03、FR-NOTE-01/02/03/04；M3 T3.3/T3.7 完成
- 明天第一步：修客户端 category/stats 落盘；接划词翻译与查词 UI；补 M2 分类覆盖

## 2026-10-20（第 9 段）
- 做了什么：阅读器接划词交互（选区→操作条）；**真机验证划词翻译**（"to Read a Paper"→「如何阅读论文」）；接查术语（四级词典+模型兜底）；note.save 增加 pass 记录并修复 category/stats/promptVersion 未落盘；125 测试全绿
- 对齐需求：FR-TRANS-01/02/03、FR-LOOK-01/02/03/05、FR-EVID-04；M4 T4.1/T4.2/T4.4 基础完成
- 明天第一步：证据点击回原文（页码→滚动高亮）、M2 分类覆盖、段中英对照

## 2026-10-20（第 10 段，真实使用反馈）
- 反馈：不能翻页；选中词语没有实时翻译
- 修复：① 阅读器加翻页（1/N 页）+ PDF 分块拉取（修 10MB 大文件打开无响应）；② 选中 250ms 自动翻译；③ pdf.js detached buffer 崩溃（chunk 内传副本）；④ 打开失败改为可见 + Host `rpc-error` 日志
- 自查：用导师给的 5 篇真实论文（Elsevier/IEEE/中文核心/中文期刊）做语料检查——解析全部 high、DOI 5/5；发现并修掉垃圾元数据（Microsoft Word/Administrator）、中文标题/作者识别、年份缺失三个问题，新增 2 条回归测试
- 新功能：导入文件夹（批量入库），实测 5 篇 → 新增 4、重复 1、失败 0；库内共 6 篇
- 真机验证：14 页英文论文翻页正常；选中段落自动译成通顺中文
- 已知待办：5C 引用行点击跳页高亮待接通验证；分类覆盖/元数据编辑 UI；第二遍段落对照

<!-- 模板：
## YYYY-MM-DD
- 做了什么：
- 对齐需求（FR ID）：
- 明天第一步：
-->
