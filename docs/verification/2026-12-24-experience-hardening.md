# 科研工作台体验与稳定性整改记录（2026-12-24 过程记录；2026-12-25 审计更正）

> **当前状态（2026-12-25 审计更正 + 后续整改）**：本文件保留 2026-12-24 整改过程记录，不再作为当前状态口径。逐项审计与缺口见 [35 项闭环状态矩阵](2026-12-25-closure-matrix.md)；审计后的实际修复、提交与残余见 [2026-12-25 整改实施记录](2026-12-25-implementation.md)。当前口径：基线 `34747a4` 判定 4 完成 / 29 部分 / 2 未开始，整改后 **9 项自动验收完成 / 24 项部分 / 2 项未开始（T10/L05）**；自动基线为 `npm run check` 100 测试文件通过 / 3 skipped、1011 条通过 / 10 skipped，Biome 211 files 0 error / 95 warnings / 137 infos，`npm run test:browser` 29/29，`npm run build` Host 435.1 KB / Client 1014.5 KB / PDF chunk 2762.0 KB；**真实 DSH 桌面与真实模型验收仍未执行**。下文旧数字与“完成/收口/同步”等表述只是当时过程记录，已由就地“更正（2026-12-25）”撤回或降级。

基线：`feat/professional-translation`，2026-12-24。范围对应 [docs/30](../30-科研工作台体验审查与改进清单.md) 与已批准实施计划。本文件只记录已经落盘并有自动证据的部分；未列出的条目仍待实现或验收，不代表审查清单已全部完成。

## 已落盘并有自动证据（当时阶段清单；不等于验收通过，见就地更正）

- **基线与发布卫生**：新增版本库内 Playwright 浏览器层、自有源码生成的 2 页 PDF（4730 字节，确定性构建）与真实 React/PDF.js 回放；`npm run test:browser` 初始 4 项通过。生产构建不再读取或内嵌本机 Keshav 样本，构建产物扫描不到样本标记。
- **写入与异步归属**：库多选绑定查询作用域，筛选变化清空并说明；摘要手动草稿按论文绑定；阅读页标签改字段增量；问答按打开代次隔离并可停止，Host 任务可取消、孤儿超时清理、AI 摘录验证完成答案；搜索保留用户结果，引文只作临时高亮并可返回。
- **翻译信任链**：Host 新增 `translate.attempt` / `translate.repair`，首轮通过块即持久化和返回，失败项单独一次返修；客户端页翻译会话脱离 React 生命周期，离页被动停批但在途结果保留，重挂不重发已接受块；送译等真实媒体边界，按最终显示清单，优先当前可见正文；简报缓存按模型隔离、失败冷却先于整篇读取。
  **更正（2026-12-25）**：首轮通过块先保存/只返修失败项、返页只补缺成立；但“离页被动停批”不完整：已触发的返修在离页后仍会自动发起下一轮模型调用（T09 探针），停止只阻止客户端后续批次、并不真正取消 Host 在途生成。T07 部分命中会丢弃已可用块等待简报/缺失块；T03/T07/T09 均按部分完成，见矩阵。
- **阅读体验**：阅读锚点覆盖 AI/对照/缩略图/专注切换，用户输入接管后取消回写；吸顶主工具条；按实测容器宽度决定侧栏固定或浮层；浮层按真实阅读边界翻转限高；高亮列表按钮化；缩略图围绕当前页优先级加载并有界淘汰；页码尺寸 O(1) 索引。
  **更正（2026-12-25）**：R01–R06 均为部分完成：R01 仍有旧恢复路径并存、窗口缩放/外层侧栏/Esc 关缩略图/右页异步增高未统一；R02 专注状态条在 overflow 的 pane 内不相对外层吸顶，进度/按钮变化及面板打开会挤动/遮挡正文；R03 入参仍是 pane 外框宽度、dock 320 与面板 minWidth 340 冲突，125% 未验；R04 仅页码尺寸 O(1)，滚动仍全量测量、聊天输入仍驱动整树重渲染；R05 超过 24 页时“保留集”被当已加载集导致无限重渲染；R06 浮层 bounds 为硬编码、无焦点归还、中文高亮失配静默。详见矩阵逐项行。
- **导入与输入法**：上传按 `File.slice` 分片；逐文件互斥结果和汇总计数，失败/未处理不报成功，刷新失败单独提示；搜索、库搜索、问答共用 IME 安全 Enter，组合中不提交。
  **更正（2026-12-25）**：分片读、逐文件互斥结果、IME 纯函数守卫确已落盘；但 L02 的“仅失败项可重试”只有文案无实现、非 PDF 静默丢弃/`notProcessed` 死分支；L04 `UploadStore.abort()` 无调用，上传失败/取消会留临时 PDF 与会话；A01 仅有模拟事件单测、真实输入法桌面未验收，搜索 Enter 无长按防重复。均按部分完成。
- **E02**：全文文本快照按真实文件身份与进程内 LRU 缓存，上下文只取一次全文；文件替换和解析器版本变化失效，结构一致。
  **更正（2026-12-25）**：E02 的缓存与“一次解析/只读一次全文”有 7 条自动测试，但验收要求的“单独记录真实首次阅读时长”未实现；E02 按部分完成。

## 已实际运行

- `npm run check`（D04 `257e7da` 后）：类型检查通过、Biome 0 error（88 历史 warning / 135 info）、全量单测 **85 文件通过 / 2 manual 跳过，820 条通过 / 3 跳过**。
- `npm run test:browser`：5 项真实浏览器回放通过（论文库首查、真实 PDF.js 打开、渐进分批、失败只补缺、离页完成保留再回不重发）。
- `npm run build`：三包构建通过（Host 383.2 KB / Client 922.8 KB / PDF chunk 2762.0 KB）；产物扫描不到历史样本标记。

## 尚未完成或尚未验证

> **状态说明（2026-12-25）**：以下为 2026-12-24 初始阶段快照；哪些条目后来有进展及当前判定均以顶部矩阵为准，旧“未完成”列表不再代表 HEAD。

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

> **更正（2026-12-25）**：表中 `9d662f2`（E03）的“外部修改检出”不成立。只读探针（`.tmp/audit/e03-external-overlap.probe.test.ts`）复现：外部修改 B 后内部保存 A，旧快照其它笔记沿用旧内容却按当前磁盘重算整个指纹，外部修改被固化，换新查询实例仍读到旧 B，并持续写冲突（E03 为含 P1 正确性缺陷的部分完成）。T07 的“部分命中先返回可用块”也未实现（探针：A 已缓存、B 缺失且简报挂起时 500 ms 无返回）；T03/L04 的浏览器/单测通过只覆盖各自有限场景，不能视为整项验收。详见 [状态矩阵](2026-12-25-closure-matrix.md)。

### 最终自动验证（2026-12-24 当时基线，历史；已被 HEAD 取代）

- `npm run check`：类型检查通过、Biome 0 error（保留既有 warning/info）；**91 个测试文件通过 / 3 skipped**，**863 条通过 / 10 skipped**（`e03-incremental-index.test.ts` 显式超时 30s，`l04-import-hash-cache.test.ts` 显式超时 90s）。
- `npm run test:browser`：**7/7 通过**。新增第 6 项 T03 真实 `Workbench` + `BilingualMirrorPage` 回放；第 7 项 L03 独立 `LibraryWorkspace` 套件使用 120 篇 mock 库、真实组件卸载/重挂。
- `npm run build`：三包构建通过，Host **393.9 KB** / Client **944.1 KB** / PDF chunk **2762.0 KB**。
  **更正（2026-12-25）**：以上 91/3、863/10、7/7、393.9/944.1 KB 均为 2026-12-24 时点历史；当前 HEAD 已是 97/3、908/10、10/10、416.6/961.1 KB，详见文首与矩阵。T03、L03、L04、E03 的相对状态以矩阵为准（均为部分完成）。

### 仍未验证与已知边界

- **未做真实模型/真实 DSH 桌面验收**：本轮全部翻译与写入均为确定性 mock RPC 与合成 PDF，不能证明真实首段延迟、费用、译文质量，或真实 Obsidian 并发写冲突。桌面验收仍需在已登录 DSH 中重载插件后逐项确认。
- **T03 没有服务端逐阶段回传**：`正在准备翻译` 合并了 Host 侧的简报、缓存与首批请求等待；`正在翻译`/`正在核对` 由真实在途请求与返修阶段驱动；更细的简报/缓存/模型首增量计时仍需 E01 诊断。
- **L03 后台校验只比较首个页面**：已加载多页且首屏不变时保留原列表与旧游标；反复返回超过服务端快照保留量后“加载更多”可能提示刷新。未见异常时不重置滚动和草稿。
- **L04 仅减少既有 PDF 的重复哈希读取**：每次导入仍会调用 `scanWorkspace` 重建导入前列表，未实现批次级工作区索引复用；`hashFile` 是测试注入点，修改后的可信度由 stat 签名和同 DOI 检查兜底。
- **仍未完成的功能项**（不声称完成）：E01 全链路分段计时、E05 干净检出全流程、E06 结构性拆分、R03 窄窗对照单页切换、R02 状态与窄窗菜单统一，以及部分桌面/浏览器验收。`docs/30` 为只读审查清单，保持未跟踪、未修改。

## 阅读器补完（R03/R02，2026-12-24 夜历史记录）

- **`5364adb` R03**：`planInlineReadingView` 用实测阅读宽度决定单/双栏（阈值 960px；未测量时不切换）。窄窗对照只渲染所选侧（隐藏原文或卸载译文列），普通阅读的「原文 / 中文」在吸顶栏、专注阅读在粘性对照栏；选择跨宽窄保持，宽屏自动回到双栏。新增 2 条规划单测与 900↔1440 宽的真实 Workbench 回放。
- **`439d7aa` R02**：单条 `data-rd-reader-topbar` 吸顶栏合并返回、页码、缩放 −/百分比/+/适配/滑块、专注、对照、窄窗切换、AI、笔记与摘要；对照进行中把 `inlineToolbar`（状态、停止、补译、重读旧稿）并入同一吸顶栏，搜索/抓手仅留在次要行。修复了滚动后两条 sticky 重叠遮住入口的问题。
- **同提交附带 R01 修复**：`restoreReadingAnchor` 原来把页内 offset 从滚动量中减去，导致布局切换后尝试滚到页顶；改为 `restoreAnchorScrollTop`（scrollTop + pageTop − paneTop + offset×pageHeight）并新增 3 条单测。R02 浏览器回放验证了滚动 900px 后进入对照仍保留原段落（实际 scrollTop 随单/双栏高度变为约 573px），并在同一吸顶栏看到「正在翻译 1 段」、停止及退出对照入口。
- **当时自动门禁（2026-12-24 时点历史，已被 HEAD 取代）**：`npm run check` → 92 测试文件通过 / 3 skipped，868 条通过 / 10 skipped，typecheck 通过、Biome 0 error；`npm run test:browser` → **9/9**（R02 吸顶回放同时验证真实滚动容器为 `data-rd-scroll-root="page"`，测试 harness 改为固定视口高度以匹配真实宿主面板）；`npm run build` → Host 393.9 KB / Client 947.7 KB / PDF 2762.0 KB。**更正（2026-12-25）**：R02/R03 仍为部分完成，见矩阵 R02/R03。
- **仍未完成**：E01 全链路分段计时、E05 干净检出全流程、E06 结构性拆分；真实模型质量/费用抽检与真实 DSH 桌面验收未做。R02 聚焦普通阅读；专注模式的退出与粘性对照栏保留，但未在真实桌面做 125% 缩放复测。

## E05 干净检出复审（2026-12-24 深夜旧记录；已被 2026-12-25 HEAD 复跑取代）

- `git archive HEAD` 导出到 `.tmp/clean-export`（不含 `node_modules`、`.tmp`、未跟踪的 `docs/30` 与任何本机论文），Unicode 路径用 Python tarfile 解包；执行 `npm ci --prefer-offline` 成功（292 包）。
- 首次干净导出 `npm run check` 失败：Windows `core.autocrlf=true` 使 197 个文本文件带 CRLF，Biome formatter 报 197 error；构建仍通过。仓库原先没有 `.gitattributes`，所以“全新检出可检查”此前并不成立。
- 修复：新增 `.gitattributes`（`* text=auto eol=lf`，PDF/PNG/JPG/GIF/ICO/WOFF 标 binary），提交 `fe23798`；主干工作区不受影响。
- 重新导出并复测：`crlf=0`、`npm ci` 0、`npm run check` 0（197 files checked，92 test files passed / 3 skipped，868 tests passed / 10 skipped）、`npm run build` 0（Host 393.9 KB / Client 947.7 KB / PDF chunk 2762.0 KB），与有本地样本环境的主工作区一致。核心测试不依赖本机论文；人工/真实论文测试需显式提供样本，缺失不算通过。
  **更正（2026-12-25）**：该 92/868、197 files、9/9 为旧提交时点，已过时。HEAD `34747a4` 重新干净导出已通过：`npm ci`/`check`/`build`/`test:browser` 全部 exit 0，97/3 文件、908/10 条、207 files 95w/137i、Host 416.6 / Client 961.1 / PDF 2762.0 KB、browser 10/10，307 跟踪文件齐全、287 文本 0 CRLF、fixtures 仅 README、lib 与主工作区哈希一致；`RD_REAL_PAPERS=1` 无样本时明确失败（1 failed/6 skipped），本机仅有 Keshav+Attention 时 3 passed/4 skipped（Fast-RUA 缺失）。E05 仍有“无自动化干净导出脚本、主工作区忽略的旧 `sample-pdf.js` 含本地样本 Base64、旧 `sample-pdf.d.ts`/浏览器 stub 未清、旧记录未入库”等未收口，故矩阵记部分完成，不能沿用本旧节作当前证据。

## E01 全链路分段计时（2026-12-24 深夜，`ef3725d`）

- 默认关闭的 Host 诊断升级为跨端阶段计时：页面翻译会话/划词各自生成随机 UUID，Host 记录 request/resolve、brief 状态、cache 命中/部分/未命中/强制、queue、model-start、first-delta、model-complete、check、repair、complete 及状态（成功/部分/失败/取消/超时）；客户端记录 request-start、layout-ready、queue-start、repair-sent、first-paint、page-end，划词记录 click/first-paint/selection-end，离线词典命中也在 lookup-attempt 中区分。
- 开启状态只在挂载时经 ping 发现；关闭时客户端不增加 RPC、翻译 payload 不带 requestId。启用后客户端经单一 `diagnostics.record` 批量上报，按单请求 24 条/页面加载 300 条限额；Host 单批最多 32 条，每次配置最多 5000 条或约 1 MB，写满丢弃且挂起写入最多 200。
- 隐私：仅接受白名单字段；requestId 只接受 UUIDv4，stage/status/errorCode 为短枚举样式字符串，标题、论文 ID、路径、选区、提示、回答和错误原文均不入日志。
- 独立复验 `npm run -w @local/research-desk check` 通过：201 files checked、Biome 0 error，94 测试文件通过 / 3 skipped，885 条通过 / 10 skipped；同提交的 `test:browser` 为 10/10，新增真实 React 镜像页阶段回放（关闭静默 / 开启按同 requestId 关联）。
- 残余边界：first-paint 是首个非标题译文块提交 DOM 的时间，不是严格视口可见时间；未进入终态就卸载/暂停的页面不补发 page-end；重挂载已完成页面可能没有新的 first-paint；开关运行中切换需重载；没有真实付费模型或桌面延迟基线。
  **更正（2026-12-25）**：E01 仍为部分完成：first-paint 不是“进入视口”的可见时间；缺 click/extract-start/媒体等待事件；已有旧稿/部分缓存时不上报首段；客户端选句事件无自动回放；关闭成立的是零额外 RPC/零字段/零诊断日志，不是零 CPU（仍生成 UUID、延迟 effect 条件判断、每次 attempt 查询 DOM）。详见矩阵 E01 与 translation 审计。

## E06 工具栏抽离（2026-12-24 深夜，`be450c9`）

- 从 `index.tsx` 抽出 `readerZoomControls` / `inlineReadingSwitch` 到 `src/client/reader-toolbar-controls.ts`（223 行，含类型与道具），调用方显式传入当前状态、颜色和回调；`index.tsx` 净减约 144 行。控件顺序、文案、`data-rd-*`、aria、样式与原有行为一致，未增删任何入口。
- 新增 `tests/unit/reader-toolbar-controls.test.ts`（7 条）覆盖顺序/属性/aria/样式、实时缩放回调与 slider 数值、切换显示与回调；全量独立复验 `npm run check` 通过（203 files checked，95 测试文件通过 / 3 skipped，892 条通过 / 10 skipped）；同提交 browser 10/10。
- **E06 未整项完成**：Workbench 与 library-workspace 仍有其他职责（查询/草稿/聊天任务等）待逐项拆分；~~文档已同步最新基线~~ **更正（2026-12-25）：2026-12-24 当时文档并未同步，README/手册/更新日志/验证记录存在多处现行矛盾；后于 2026-12-25 做文档纠偏，仍需复核，且不改变 E06 部分完成结论。**

## E06 对照状态栏抽离（2026-12-24 深夜，`15f4b96`）

- 新增 `inline-status-bar.ts`（176 行）：把状态标签、停止、参考文献开关、补译/重译与专注态切换整块移至显式 props 的 `inlineStatusBar`，`index.tsx` 净减约 120 行；`inlineToolbarModel` 与普通阅读的 `inlineReadingSwitch` 仍保留原调用关系，无重复控件。
- 行为等价：新增 `inline-status-bar.test.ts` 7 条；子代理用临时差分工具对 1344 组状态/模式矩阵比较旧新输出（元素类型/顺序、样式、aria、文案、2208 个处理器副作用完全一致）。独立 `npm run check` 通过：205 files checked、Biome 0 error、96 测试文件通过 / 3 skipped、899 条通过 / 10 skipped；同提交 browser 10/10。
- E06 仍**未整项完成**：Workbench 约 6.6k 行与 library-workspace 等文件仍有查询、草稿与聊天任务待拆；本轮只做行为等价抽离，未删任何旧入口。

## E06 论文库剪贴板抽离（2026-12-24 深夜，`49e1295`；原标题“与验收收口”已撤回）

- 将 `library-workspace.ts` 的私有 `copyTextToClipboard` 原样移到 `src/client/library/clipboard.ts`（字节级一致），仅加一行 import；4 个调用点保留，公共导出面不变，未改 JSX/CSS/state。新增 `library-clipboard.test.ts` 9 条，覆盖 Clipboard API 优先与无 navigator/无 writeText/拒绝/execCommand 失败等降级路径和 textarea 清理。
- 独立复验 `npm run -w @local/research-desk check` 通过：207 files checked、Biome 95 warnings / 137 infos（与基线相同，无新增）、97 测试文件通过 / 3 skipped、908 条通过 / 10 skipped；同提交 browser 10/10。
- ~~**E06 验收收口**：结合此前 `page-session`、`property-drafts`、`revalidate`、`toolbar-status`、`diagnostics`、`reader-toolbar-controls`、`inline-status-bar` 的逐次行为等价提取，验收条件（每次提取行为等价回放、警告不新增、文档/测试基线与当前一致）已满足并记录。Workbench/library-workspace 主体仍较大，后续可按同一方式继续渐进拆分，不再作为本轮阻塞项。~~ **更正（2026-12-25）：撤回“验收收口”。** 仅 `be450c9`/`15f4b96`/`49e1295` 三笔是纯行为等价抽离（源码 diff 等价、23 条新单测 HEAD 通过、Biome 95w/137i 未增）；`page-session`(4b53f34)、`property-drafts`/`revalidate`(c9f31e9)、`toolbar-status`(cee317f)、`client-diagnostics`(ef3725d) 来自带新行为的功能/修复提交，不是纯提取。验收句要求 README/手册/更新日志与实际菜单/缓存版本一致，当时未满足；组织原则/结构拆分仍远未完成（当前 6601/5742 行、原职责仍在），E06 为**部分完成**（详见矩阵 E06）。
- **真实桌面/模型验收仍未完成**：本轮未做隔离后的真实 DSH 桌面 UI 验收，也未调用真实模型；桌面虽在运行、linked 插件 active、磁盘 lib 最新且账号凭据库有 `deepseek-account` grant 记录，但运行进程早于最新重建、未验证账户/模型目录/额度、无现成隔离配置，真实质量/费用/延迟均未验收。此前 E05 合成环境与 E01 关闭诊断证据不能替代真实验收；详见矩阵与 `.tmp/audit/release.md`。
