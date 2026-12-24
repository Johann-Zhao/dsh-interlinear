# 科研工作台体验与稳定性整改记录（进行中）

基线：`feat/professional-translation`，2026-12-24。范围对应 [docs/30](../30-科研工作台体验审查与改进清单.md) 与已批准实施计划。本文件只记录已经落盘并有自动证据的部分；未列出的条目仍待实现或验收，不代表审查清单已全部完成。

## 已落盘并有自动证据

- **基线与发布卫生**：新增版本库内 Playwright 浏览器层、自有源码生成的 2 页 PDF（4730 字节，确定性构建）与真实 React/PDF.js 回放；`npm run test:browser` 初始 4 项通过。生产构建不再读取或内嵌本机 Keshav 样本，构建产物扫描不到样本标记。
- **写入与异步归属**：库多选绑定查询作用域，筛选变化清空并说明；摘要手动草稿按论文绑定；阅读页标签改字段增量；问答按打开代次隔离并可停止，Host 任务可取消、孤儿超时清理、AI 摘录验证完成答案；搜索保留用户结果，引文只作临时高亮并可返回。
- **翻译信任链**：Host 新增 `translate.attempt` / `translate.repair`，首轮通过块即持久化和返回，失败项单独一次返修；客户端页翻译会话脱离 React 生命周期，离页被动停批但在途结果保留，重挂不重发已接受块；送译等真实媒体边界，按最终显示清单，优先当前可见正文；简报缓存按模型隔离、失败冷却先于整篇读取。
- **阅读体验**：阅读锚点覆盖 AI/对照/缩略图/专注切换，用户输入接管后取消回写；吸顶主工具条；按实测容器宽度决定侧栏固定或浮层；浮层按真实阅读边界翻转限高；高亮列表按钮化；缩略图围绕当前页优先级加载并有界淘汰；页码尺寸 O(1) 索引。
- **导入与输入法**：上传按 `File.slice` 分片；逐文件互斥结果和汇总计数，失败/未处理不报成功，刷新失败单独提示；搜索、库搜索、问答共用 IME 安全 Enter，组合中不提交。
- **E02**：全文文本快照按真实文件身份与进程内 LRU 缓存，上下文只取一次全文；文件替换和解析器版本变化失效，结构一致。

## 已实际运行

- `npm run check`（D04 `257e7da` 后）：类型检查通过、Biome 0 error（88 历史 warning / 135 info）、全量单测 **85 文件通过 / 2 manual 跳过，820 条通过 / 3 跳过**。
- `npm run test:browser`：5 项真实浏览器回放通过（论文库首查、真实 PDF.js 打开、渐进分批、失败只补缺、离页完成保留再回不重发）。
- `npm run build`：三包构建通过（Host 383.2 KB / Client 922.8 KB / PDF chunk 2762.0 KB）；产物扫描不到历史样本标记。

## 尚未完成或尚未验证

- 35 项中仍有未完成项：D04 全链路身份接入、E01 端到端分段计时、E03 增量索引、E05 核心测试去本机样本与干净检出脚本、E06 结构性拆分与文档收口，以及多项 UI/性能项的桌面验收。
- 未运行真实付费模型质量/费用对照，也未在真实 DSH 桌面完成侧栏开合、输入法、长文滚动和 Obsidian 并发写入验收；自动化结论不能替代这些证据。
- 当前新增的启发式（首页角色、表题/表区、弹出层定位）只由合成单测和自有 PDF 组件回放验证，遇到未知版式仍可能误判，需要保持保守回退。

## 续作接续（2026-12-24 晚）

本节记录接续上次中断改动后的实际落盘结果，数字取代上节的中间快照。

### 已提交并通过自动门禁

| 提交 | 条目 | 已实现 | 自动证据 |
| --- | --- | --- | --- |
| `836fa35` | T07 热缓存先返回 | `loadCachedPaperBrief` 只读探热简报；整页与带论文 ID 的划词先查译文；可选 `briefStatus`；失败冷却在读取全文前短路；仅降级时显示小字状态 | `translation-hot-cache`、`translation-brief-status`、`translation-brief` 等 54 条定向测试；全量 831 条 |
| `c9f31e9` | L03 返回论文库 | 会话级属性草稿注册表、`reconcilePropertyForm`；首屏快照比较与补页规划；返回先恢复多页/滚动/选中/草稿，再后台校验首屏与详情；外部修改不覆盖草稿 | 13 条纯逻辑测试 + 真实 React/无服务器 mock RPC 浏览器回放（100 篇分页、返回、外部改名）通过 |
| `9d662f2` | E03 增量索引 | 单篇笔记写入（进度/属性/高亮/摘录）后只重载该篇、重写快照与持久索引/指纹；成员或项目变化回退全量扫描 | 4 条测试：500 篇库单次进度保存、连续多类保存、高亮增删与外部修改检出、冷索引恢复 |
| `cee317f` | T03 翻译阶段与停止 | `inlineToolbarModel` 按真实阶段给出标签/控件；显示在途与核对段数；停止按钮经 `cancelToken` 调 `session.cancel()`；停止保留已接受段、补译只发缺失；重译失败保留旧稿与初次失败区分；不再让已完成但有错误的页面永远显示忙碌 | 15 条工具栏模型测试、会话取消测试、真实 Workbench 浏览器回放（到离页批次停止、晚到回包不发布、补译完成）通过 |
| `b41a960` | L04 导入指纹复用 | 每根复用原生导入器；SHA-256 缓存绑定文件 stat 签名（size/mtimeNs/ctimeNs/ino），外部替换重算；统一走同一去重与同 DOI 冲突检查 | 1 条 500 篇库 10 文件批次测试：哈希调用 500 次（先算后复用，不再每文件重算全库），同 DOI 不同字节拒绝，同名不同内容各自建档，外部替换后旧字节作为新论文 |

### 最终自动验证（本轮工作区）

- `npm run check`：类型检查通过、Biome 0 error（保留既有 warning/info）；**91 个测试文件通过 / 3 skipped**，**863 条通过 / 10 skipped**（`e03-incremental-index.test.ts` 显式超时 30s，`l04-import-hash-cache.test.ts` 显式超时 90s）。
- `npm run test:browser`：**7/7 通过**。新增第 6 项 T03 真实 `Workbench` + `BilingualMirrorPage` 回放；第 7 项 L03 独立 `LibraryWorkspace` 套件使用 120 篇 mock 库、真实组件卸载/重挂。
- `npm run build`：三包构建通过，Host **393.9 KB** / Client **944.1 KB** / PDF chunk **2762.0 KB**。

### 仍未验证与已知边界

- **未做真实模型/真实 DSH 桌面验收**：本轮全部翻译与写入均为确定性 mock RPC 与合成 PDF，不能证明真实首段延迟、费用、译文质量，或真实 Obsidian 并发写冲突。桌面验收仍需在已登录 DSH 中重载插件后逐项确认。
- **T03 没有服务端逐阶段回传**：`正在准备翻译` 合并了 Host 侧的简报、缓存与首批请求等待；`正在翻译`/`正在核对` 由真实在途请求与返修阶段驱动；更细的简报/缓存/模型首增量计时仍需 E01 诊断。
- **L03 后台校验只比较首个页面**：已加载多页且首屏不变时保留原列表与旧游标；反复返回超过服务端快照保留量后“加载更多”可能提示刷新。未见异常时不重置滚动和草稿。
- **L04 仅减少既有 PDF 的重复哈希读取**：每次导入仍会调用 `scanWorkspace` 重建导入前列表，未实现批次级工作区索引复用；`hashFile` 是测试注入点，修改后的可信度由 stat 签名和同 DOI 检查兜底。
- **仍未完成的功能项**（不声称完成）：E01 全链路分段计时、E05 干净检出全流程、E06 结构性拆分、R03 窄窗对照单页切换、R02 状态与窄窗菜单统一，以及部分桌面/浏览器验收。`docs/30` 为只读审查清单，保持未跟踪、未修改。

## 阅读器补完（R03/R02，2026-12-24 夜）

- **`5364adb` R03**：`planInlineReadingView` 用实测阅读宽度决定单/双栏（阈值 960px；未测量时不切换）。窄窗对照只渲染所选侧（隐藏原文或卸载译文列），普通阅读的「原文 / 中文」在吸顶栏、专注阅读在粘性对照栏；选择跨宽窄保持，宽屏自动回到双栏。新增 2 条规划单测与 900↔1440 宽的真实 Workbench 回放。
- **`439d7aa` R02**：单条 `data-rd-reader-topbar` 吸顶栏合并返回、页码、缩放 −/百分比/+/适配/滑块、专注、对照、窄窗切换、AI、笔记与摘要；对照进行中把 `inlineToolbar`（状态、停止、补译、重读旧稿）并入同一吸顶栏，搜索/抓手仅留在次要行。修复了滚动后两条 sticky 重叠遮住入口的问题。
- **同提交附带 R01 修复**：`restoreReadingAnchor` 原来把页内 offset 从滚动量中减去，导致布局切换后尝试滚到页顶；改为 `restoreAnchorScrollTop`（scrollTop + pageTop − paneTop + offset×pageHeight）并新增 3 条单测。R02 浏览器回放验证了滚动 900px 后进入对照仍保留原段落（实际 scrollTop 随单/双栏高度变为约 573px），并在同一吸顶栏看到「正在翻译 1 段」、停止及退出对照入口。
- **最终自动门禁**：`npm run check` → 92 测试文件通过 / 3 skipped，868 条通过 / 10 skipped，typecheck 通过、Biome 0 error；`npm run test:browser` → **9/9**（R02 吸顶回放同时验证真实滚动容器为 `data-rd-scroll-root="page"`，测试 harness 改为固定视口高度以匹配真实宿主面板）；`npm run build` → Host 393.9 KB / Client 947.7 KB / PDF 2762.0 KB。
- **仍未完成**：E01 全链路分段计时、E05 干净检出全流程、E06 结构性拆分；真实模型质量/费用抽检与真实 DSH 桌面验收未做。R02 聚焦普通阅读；专注模式的退出与粘性对照栏保留，但未在真实桌面做 125% 缩放复测。

## E05 干净检出复审（2026-12-24 深夜）

- `git archive HEAD` 导出到 `.tmp/clean-export`（不含 `node_modules`、`.tmp`、未跟踪的 `docs/30` 与任何本机论文），Unicode 路径用 Python tarfile 解包；执行 `npm ci --prefer-offline` 成功（292 包）。
- 首次干净导出 `npm run check` 失败：Windows `core.autocrlf=true` 使 197 个文本文件带 CRLF，Biome formatter 报 197 error；构建仍通过。仓库原先没有 `.gitattributes`，所以“全新检出可检查”此前并不成立。
- 修复：新增 `.gitattributes`（`* text=auto eol=lf`，PDF/PNG/JPG/GIF/ICO/WOFF 标 binary），提交 `fe23798`；主干工作区不受影响。
- 重新导出并复测：`crlf=0`、`npm ci` 0、`npm run check` 0（197 files checked，92 test files passed / 3 skipped，868 tests passed / 10 skipped）、`npm run build` 0（Host 393.9 KB / Client 947.7 KB / PDF chunk 2762.0 KB），与有本地样本环境的主工作区一致。核心测试不依赖本机论文；人工/真实论文测试需显式提供样本，缺失不算通过。

## E01 全链路分段计时（2026-12-24 深夜，`ef3725d`）

- 默认关闭的 Host 诊断升级为跨端阶段计时：页面翻译会话/划词各自生成随机 UUID，Host 记录 request/resolve、brief 状态、cache 命中/部分/未命中/强制、queue、model-start、first-delta、model-complete、check、repair、complete 及状态（成功/部分/失败/取消/超时）；客户端记录 request-start、layout-ready、queue-start、repair-sent、first-paint、page-end，划词记录 click/first-paint/selection-end，离线词典命中也在 lookup-attempt 中区分。
- 开启状态只在挂载时经 ping 发现；关闭时客户端不增加 RPC、翻译 payload 不带 requestId。启用后客户端经单一 `diagnostics.record` 批量上报，按单请求 24 条/页面加载 300 条限额；Host 单批最多 32 条，每次配置最多 5000 条或约 1 MB，写满丢弃且挂起写入最多 200。
- 隐私：仅接受白名单字段；requestId 只接受 UUIDv4，stage/status/errorCode 为短枚举样式字符串，标题、论文 ID、路径、选区、提示、回答和错误原文均不入日志。
- 独立复验 `npm run -w @local/research-desk check` 通过：201 files checked、Biome 0 error，94 测试文件通过 / 3 skipped，885 条通过 / 10 skipped；同提交的 `test:browser` 为 10/10，新增真实 React 镜像页阶段回放（关闭静默 / 开启按同 requestId 关联）。
- 残余边界：first-paint 是首个非标题译文块提交 DOM 的时间，不是严格视口可见时间；未进入终态就卸载/暂停的页面不补发 page-end；重挂载已完成页面可能没有新的 first-paint；开关运行中切换需重载；没有真实付费模型或桌面延迟基线。

## E06 工具栏抽离（2026-12-24 深夜，`be450c9`）

- 从 `index.tsx` 抽出 `readerZoomControls` / `inlineReadingSwitch` 到 `src/client/reader-toolbar-controls.ts`（223 行，含类型与道具），调用方显式传入当前状态、颜色和回调；`index.tsx` 净减约 144 行。控件顺序、文案、`data-rd-*`、aria、样式与原有行为一致，未增删任何入口。
- 新增 `tests/unit/reader-toolbar-controls.test.ts`（7 条）覆盖顺序/属性/aria/样式、实时缩放回调与 slider 数值、切换显示与回调；全量独立复验 `npm run check` 通过（203 files checked，95 测试文件通过 / 3 skipped，892 条通过 / 10 skipped）；同提交 browser 10/10。
- **E06 未整项完成**：Workbench 与 library-workspace 仍有其他职责（查询/草稿/聊天任务等）待逐项拆分；文档已同步最新基线。

## E06 对照状态栏抽离（2026-12-24 深夜，`15f4b96`）

- 新增 `inline-status-bar.ts`（176 行）：把状态标签、停止、参考文献开关、补译/重译与专注态切换整块移至显式 props 的 `inlineStatusBar`，`index.tsx` 净减约 120 行；`inlineToolbarModel` 与普通阅读的 `inlineReadingSwitch` 仍保留原调用关系，无重复控件。
- 行为等价：新增 `inline-status-bar.test.ts` 7 条；子代理用临时差分工具对 1344 组状态/模式矩阵比较旧新输出（元素类型/顺序、样式、aria、文案、2208 个处理器副作用完全一致）。独立 `npm run check` 通过：205 files checked、Biome 0 error、96 测试文件通过 / 3 skipped、899 条通过 / 10 skipped；同提交 browser 10/10。
- E06 仍**未整项完成**：Workbench 约 6.6k 行与 library-workspace 等文件仍有查询、草稿与聊天任务待拆；本轮只做行为等价抽离，未删任何旧入口。

## E06 论文库剪贴板抽离与验收收口（2026-12-24 深夜，`49e1295`）

- 将 `library-workspace.ts` 的私有 `copyTextToClipboard` 原样移到 `src/client/library/clipboard.ts`（字节级一致），仅加一行 import；4 个调用点保留，公共导出面不变，未改 JSX/CSS/state。新增 `library-clipboard.test.ts` 9 条，覆盖 Clipboard API 优先与无 navigator/无 writeText/拒绝/execCommand 失败等降级路径和 textarea 清理。
- 独立复验 `npm run -w @local/research-desk check` 通过：207 files checked、Biome 95 warnings / 137 infos（与基线相同，无新增）、97 测试文件通过 / 3 skipped、908 条通过 / 10 skipped；同提交 browser 10/10。
- **E06 验收收口**：结合此前 `page-session`、`property-drafts`、`revalidate`、`toolbar-status`、`diagnostics`、`reader-toolbar-controls`、`inline-status-bar` 的逐次行为等价提取，验收条件（每次提取行为等价回放、警告不新增、文档/测试基线与当前一致）已满足并记录。Workbench/library-workspace 主体仍较大，后续可按同一方式继续渐进拆分，不再作为本轮阻塞项。
- **真实桌面/模型验收仍未完成**：没有在已登录真实 DSH 桌面或付费模型上抽检；E05 干净检出与 E01 诊断关闭时零额外请求已在自动/合成环境验证，不能替代真实验收。
