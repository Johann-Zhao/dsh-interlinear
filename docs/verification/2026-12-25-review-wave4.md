# 第 4 波独立只读复核：R03 / R06 / D02 should-fix 与门禁

时间：2026-12-25 21:20（Asia/Shanghai）。范围：当前未提交工作树（D02 含 should-fix、9 条 D02 回放与 G1/G2 适配；audit-reader 的 R03/R06：`src/client/index.tsx`、`reader-layout-plan.ts`、新 `reader-overlay.ts`、`bilingual/zh-text.ts`、`mirror-page.tsx`、浏览器 fixture/回放）。主工作区仅只读；副本为 `.tmp/review-wave4/work`。**未修改主工作区产品/测试/docs，未提交。**

## 0. 结论速览

| 范围 | 结论 | 一句话 |
|---|---|---|
| **must-fix（新增阻塞）** | **未发现** | 定向代码审阅 + 复本 99 条相关单测 + 复本 R03/R06 5 条、D02/D03 10 条浏览器回放未发现安全零写、焦点逃逸、布局振荡或数据错写。 |
| **R03** | **可按自动验收完成计（限测试矩阵/已知残余）** | 规划入参改为反馈稳定的 `pane + reservedRight`；dock 单源 340/420，互斥逻辑与 effect 处理 resize；topbar z68 高于 drawers；实测 840/1024/1366/1600、1093/1280/1536、左栏 240/200 共 9 组 × 9 状态全部 `blocked=0`、dock 宽一致、可见正文≥420、无双抽屉压正文。残余：仅 CSS 宽度等价 125%、侧栏用 `#root margin-left` 模拟、未测真实 DSH 右缘/DPR 栅格；动态 resize 中双开/focus+thumbs 未直接回放（代码路径合理）。 |
| **R06** | **可按自动验收完成计（焦点/选区/高亮报告渲染），保留 should-fix** | 模态焦点移入/陷阱/×/Esc/内部 Esc/归还触发按钮与 inert/aria-hidden 清理实测通过；菜单 840 夹取、选区工具栏/翻译卡跟随与隐藏关闭实测通过（popover 实测从 258.8 跟随到 178.8，而非提前关闭）；中文高亮 valid/ambiguous/stale 的 Range、计数、live region 均实测符合。Should-fix：模态未实现点背景/失焦关闭；live region z72 高于模态 wrapper z30，跨状态打开模态时可能视觉压住模态头部；zhhl 测试为 fixture 模拟非真实重译。 |
| **D02 should-fix / G1-G2 / 9 回放** | **全部 resolved；可按自动验收完成计** | 旧批 catch 按 active controller+epoch 守卫；`cancelActiveBatch`/`loadFirstPage`/`applySelection`/unmount 清理 batchReport；`selectionLabels/Baselines` 改 Map；`loadFirstPage` 默认取消在途，`preserveBatchReport` 保住服务端 aborted:'scope-changed' 的逐项报告。D02-8/9 真实回放通过；G1 仅拆出 scopeViewId 校验后其余 payload 原样精确断言，G2 仍断言 2 legacy +1 batch、itemDeltas 逐项、p116 unchanged 不写，覆盖未削弱。 |

---

## 1. R03 布局复核

### 1.1 无阻塞项的证据
- **宽度反馈环（`reader-layout-plan.ts:24-64`、`index.tsx:1294-1332`）**：`readerBaseWidth = readerPaneWidth(>0) + reservedRightRef.current`；测量 pane 已是扣当前 reserve 后的内容宽，加回旧 reserve 得到稳定“未预留内容宽”，不会把已缩小的 pane 再喂给规划形成“打开→缩窄→误判→关闭”振荡。ResizeObserver 回调只在新宽变化时 setState；`readerLayout` 依赖 `readerBaseWidth`，`reservedRightRef` 渲染中同步为本次 plan 值。首测前 fallback `focusRect.width−98`（正常模式 28×2+20×2+1×2）正确；focus 模式 CSS chrome 是 48，fallback 首帧低估 50px 但 observer 立即用实测 pane 校正，稳定后无影响（见残余）。
- **Dock 单源**：`READER_CHAT_DOCK_MIN_WIDTH=340/MAX=420`；CSS 移除 `minWidth:340`、`maxWidth:45vw`，`width: readerLayout.chatDockWidth`（`index.tsx:7773+`）。实测 840/1024 dock340、1093 357、1126 369、1366/1600 420、1280 420、1536 420，全部与 `dockFor(base)` 精确一致。
- **顶栏/抽屉不互盖**：非 focus 顶栏 `zIndex:68`，AI overlay z65、缩略图 z66，选区工具 z76/popover z74，自测80；AI overlay/缩略图 top 使用 `readerTopbarDockTop = focusRect.top + (focus?10:40) + max(readerTopbarHeight,42)+4`。该偏移吻合 normal 的 pageRoot padding24+section padding16=40，以及 focus 的 padding-top10。复本 R03 输出全部状态 `controls=... blocked=0`；顶栏可点。In-flow 场景 dock 位于 reserve 列、topbar/内容不含该列；focus+AI 1024 因 inline min760 判为 overlay、从 bar 下方开始，不盖顶栏。
- **互斥与状态**：`sidePanelsFitTogether` 用同一 baseWidth+inlineMode 同时试开两 panel；`toggleChatOpen/toggleThumbsOpen` 打开另一方前若不可双 in-flow 则关闭旧 drawer；resize effect 在双开且不再 fit 时 `captureLayoutTransition` 后关缩略图。`thumbsInFlow` 依赖 `chatInFlow` 后的剩余宽；`overlayReaderCover` 仅扣 overlay drawer，`planInlineReadingView(inline, pane−overlayCover)` 避免在 AI 上盖出双栏。实测 1366 inline+AI 由双栏切单栏（pane848/page838）；1093/1126 侧栏 inline+AI 单栏；840/1024/1093 等 overlay AI 时缩略图打开会关闭 AI，无双抽屉压正文；1600/1536 可双 in-flow（pane866/802、无覆盖）。
- **R01/R05 护栏**：既有 60 条全量主代理已跑 60/60；本复本独立只跑 R03/R06 5/5，输出没有 blocked control、无 `docOverX/bodyOverX/pageRootOverX/paneOverX`；R03 状态切换后 pane/page 宽与 reserved 一致，未触及锚点/缩略图调度原语。R03 对 `data-rd-page-jump`、`data-rd-thumbs-close`、问 AI/关闭 AI 的原按钮仍工作。

### 1.2 残余 / should-fix（不阻塞本批）
1. **真实宿主边界**：125% 仅用 CSS 视口 1093/1280/1536（DPR 未在回放中设 1.25），不能证明真实 Windows 125% 栅格/DPR；侧栏用 `#root {margin-left; width:calc(100%-inset)}` 模拟，面板右缘仍贴视口；AI/缩略图 fixed `right:0/16` 依赖“阅读面板右缘=视口右缘”。若真实 DSH 右侧还有 sidebar/iframe padding，fixed 抽屉可能偏移，需真实宿主复核。审计报告已披露该假设，属残余。
2. **动态 resize**：R03 用例对每个视口重新 goto，覆盖了 9 组静态状态，但未在“1600 双开→缩到 1100”或“打开 AI 后窗口连续 resize”过程中实时采样；静态逻辑和 effect 看起来可收敛（关闭 thumbs + anchored transition），建议后续加一条 resize 连续态回归。focus+AI 已测，**focus+thumbs / focus 双开**未列入矩阵；从代码 `toggleThumbsOpen` 走同一 `sidePanelsFitTogether` 与 `thumbsInFlow`，未发现必然错误，记为测试缺口。
3. **首测前 focus fallback 高估 reserve 50px**：focus 模式初始 `readerPaneWidth=0` 时用 98 而非 48，可能首帧选择不同 plan；observer 后修正，无用户可见错误，属低风险瞬态。
4. R03 验证器把“无重叠”推断为 in-flow；对当前布局足够，但不是直接读取组件内部 `chatInFlow/thumbsInFlow`；若将来 overlay 放在不覆盖 page 的空白区，可能误判。当前各视口均有真实重叠关系，断言有效。

---

## 2. R06 焦点/浮层/高亮复核

### 2.1 无阻塞项的证据
- **模态打开/关闭与焦点**：`toolsVisible = toolsOpen && !(focusReading && opened)`；打开 effect（`index.tsx:4282-4332`）将焦点放入 `[data-rd-tools-close]`，对 `readerSectionRef` 的直接子元素（除 `panel.parentElement` wrapper 和 `[data-rd-live-region="1"]`）及 `[data-rd-chat]`/`[data-rd-thumbs]` 设 `inert`+`aria-hidden=true`，cleanup 逐项移除两属性。关闭由 × (`:6356` setToolsOpen false) 或全局 Esc (`:5269`) 触发，`toolsVisible` false 后恢复焦点到 `readerMenuTriggerRef`（`index.tsx:4333-4340`）。复本 R06 模态回放：840×900、scroll 420px，打开后 `role=dialog/aria-modal=true/aria-label`、焦点入 dialog、topbar/pane inert+aria-hidden、Tab/Shift+Tab 共 `focusables+4`/`+3` 次均在 dialog 内；首控件 Shift+Tab 回绕末控件、末控件 Tab 回绕首控件；textarea 可输入且 selectionStart/End 可设；viewport 缩到 560 高后 dialog 仍 overflowY auto、滚轮可滚（scrollTop 0→68）且焦点仍在内；Esc（从 dialog 内控件）、×、再次 Esc 三条路径均焦点回 trigger、bar/pane inert=false、菜单关闭、scrollTop 保持。A04 适配仅在这三条导航/查看前增加关闭模态或重开以读取 panel 文本，断言未削弱、无替代断言。
- **焦点陷阱边界**：监听器在 dialog 的 React onKeyDown，Tab 在首/末或 active 不在 panel 时 preventDefault 并聚焦首/末；正常键盘从 dialog 内不会到地址栏/背景（首尾回绕）；浏览器 F6/Ctrl+L 等 chrome 级操作不可由页面阻止，属正常边界。背景 inert 保证鼠标/AT 不能进入；live region 被排除 inert 保持可被 AT 通告。未发现把 dialog 内必要控件误设 inert（dialog 是 wrapper 内 panel，跳过 wrapper/panel）。
- **菜单夹取**：`placeReaderMenu`（`reader-overlay.ts:22-52`）按 `right−width` 对齐但 clamp `[8, viewportW−8−width]`，支持 belowTop=bar.bottom+4；上方不足翻上并 clamp top。实测 840×900 菜单 rect `left=8,right=196.7,top=103,bottom=181`，bar bottom99，完全在视口且整条在顶栏下；菜单打开后 Tab 到首项 Enter 开模态、Esc 关闭回 trigger 正常。
- **选区工具栏/翻译卡**：`selectionBounds` 用实测 pane/bar 与可见 overlay dock 左缘避让；`selectionAnchorVisible` 要求与阅读区四边有≥2px 交集；`clampToolbarWithinBounds`  clamp 固定尺寸 224×44；`autoTranslate` 首次/词典/翻译中/结果更新均保留 `anchor`，滚动/缩放/布局变化经 layoutEffect + document scroll capture/rAF + window resize reposition，隐藏时关闭；cleanup cancelAnimationFrame/remove listeners。实测 1366 scroll180 选中文：工具栏 top422.7 高于 bar bottom106；滚+70 后 top352.7 跟随且仍在 bar 下；再滚+520 后菜单关闭。PDF 选区工具栏 top301.8 高于 bar；翻译卡初始 top258.8，滚+80 后 top178.8 跟随，滚+1300 后关闭。无 rAF 泄漏（cleanup 路径明确）；滚动中未观察到提前误关（`moved=178.8` 非 closed）。
- **中文高亮/可访问通告**：`resolveZhHighlight` 保持 offsets 权威：合法 offsets 与引文完全一致才画；无 offsets 兼容 `indexOf` 首个匹配，重复引文额外给 `ambiguous-quote`；空引文/缺 blockId/block 缺失/offset+引文不匹配/quote 不存在分别给出原因。`paintZhHighlights` 仅在 range 有效时 publish Range、写 dataset matched/total/issues 并回调；cleanup 撤销 Range/计数并回调 undefined。`BilingualMirrorPage` 只在翻译 settled（pending0、translated>0）时上报，避免未译时误报；父层 `reportZhHighlights` 按页存报告、JSON 相同 bail、卸载/清空清理；live region `role=status aria-live=polite aria-atomic=true` 固定在 bar 下方顶栏外（z72），滚动深度仍可见，短暂 `highlightStatus` 8s 自动消失，中文高亮问题持续保留。实测 valid offsets `startOffset=4,endOffset=22`、nativeRanges 文本正确、无 notice；ambiguous legacy `Re` 命中首处 `10..12` 并显示“文本重复·暂按第一处”；stale 4 条 matched0/issues4、无错误染色，逐条解释四种原因，滚深仍可见；跨块选区只显示 live 提示“暂不支持跨段”，不弹浮动菜单。
- **高亮跳转/重译边界**：`reveal` 优先限定 `[data-rd-mirror-page="${page}"] [data-rd-zh="1"][data-rd-block]`，避免跳到未译英文或跨页同 id；模态打开时跳过对 inert 目标 `focus`，保留跳转按钮焦点，避免焦点被 inert 吞掉；outline 临时恢复。未改有效 offsets 绘制逻辑。

### 2.2 Should-fix / 残余（不阻塞）
1. **模态无点击背景/失焦关闭路径**：当前只有 × 与 Esc（含内部控件 Esc）能关闭并归还 trigger；没有全屏 backdrop 或 document pointerdown outside 处理；背景 inert 后点击空白不会关闭，也没有 blur 自动关闭。若验收期望“点击背景关闭”需补 handler；当前测试与 R06 主目标（焦点陷阱/归还）未要求该路径，记 should-fix/行为边界。
2. **live region 可能视觉压住模态头部（未纳入现有回放）**：live region `zIndex:72`（`index.tsx:6062`），tools panel wrapper `zIndex:30`（`:6290`）；两者同为 section 子级。若已有高亮状态/持续 stale 高亮提示时打开笔记模态，live 提示固定于 bar 下方（实测 top129..179 在 1024），与模态顶部区域（bar 下方）重叠且层级更高；`pointerEvents:'none'` 所以不妨碍关闭/编辑点击，但可读性受影响。建议模态打开时把 modal wrapper 提到 toast 之上或把 toast 集成到模态/限宽避让。属体验 should-fix（非焦点/数据安全）。
3. **zhhl 回放是合成 fixture，不是真实重译**：`entry-workbench.tsx:156-207` 仅按 `?zhhl=valid|ambiguous|stale` 在 `highlight.list` mock 返回手工构造条目（合法 offsets、无 offsets 重复 `Re`、shifted offset、过期引文、缺块、缺块 id）；没有运行真实翻译重排版→保存高亮→再次重译产生漂移的完整链路。它真实验证了 MirrorPage/paintZhHighlights/Range/live region 的解析与通告逻辑，但不能证明真实重译上游保存的 offsets/zhBlockId 更新不会产生其他漂移。应写入残余说明，不夸大成“真实重译验收”。
4. **ambiguous 检测不含重叠重复**：`resolveZhHighlight` 用 `text.indexOf(quote, end)` 判断后续重复；若引文可在自身内部重叠（如 `aaa` 中 `aa` 出现于 0 与 1），`index=0,end=2` 后从 2 起找不到，不会标 ambiguous。低概率边界，可改从 `index+1` 查找；非阻塞。
5. **A04 适配合理性**：两处 A04 测试仅加 `closeNotesOverlay` / 重开模态以绕过 inert topbar 与读取隐藏 panel 文本，原对迟到 A1/A2 摘要、tags、高亮列表的断言未删除/放宽；60/60 主日志与代码 diff 一致。

---

## 3. D02 should-fix、G1/G2 与 9 条回放复核

- **旧 batch 取消晚到 reject 身份守卫（resolved）**：`runBatch` catch 先取 `isActiveController = batchAbortRef.current === controller`，仅 active 时清 ref；`isCurrentRun = isActiveController && runId === batchEpochRef.current`；仅在 isCurrentRun 才可能把 busy 置 false、显示 error；旧 controller 晚到 reject 不会清 batch2 busy/报旧错。`D02-9` 用 mock `rejectNextBatch(650)`、batchDelay1000，真实 UI 在新 batch 在途时断言按钮仍 disabled、无旧错误、新 batch 最终写两篇且无 errors → PASS。
- **batchReport 清理（resolved）**：`cancelActiveBatch` 即使无 controller 也会在 busy/报告存在时清 `batchBusy:false,batchReport:null`；`loadFirstPage` 默认取消、`applySelection` 变更清报告、unmount 清 batch refs/报告。`D02-8` 真实回放覆盖 scope 变更、刷新、取消选择、普通选择变化、unchanged batch 已有报告等全部清空 → PASS。
- **Map/原型键（resolved）**：`D02SessionState.selectionLabels/selectionBaselines` 均 `Map<string,...>`，读写 `.set/.get/.has`；不再受 `constructor/toString/__proto__` 等合法 id 原型污染。typecheck/单测通过。
- **loadFirstPage 取消在途（resolved）**：默认入口取消在途 batch 与清报告；仅 `runBatch` 处理服务端 `aborted:'scope-changed'` 时传 `preserveBatchReport:true` 保住本次逐项报告并刷新列表。检查调用点：import refresh/错误重试/commitQuery/refresh 均合理取消；runBatch 在 success/error 路径调用前均已清/移 controller，不会误 abort 自己；`preserveBatchReport` 只影响报告，不跳过 scope null/query tracker。D02-6 quick status/reset 仍走单篇 legacy，未因 loadFirstPage 取消逻辑丢失；`D03 library` 回归通过。
- **G1**：主 `run.mjs:463-474` 现解构 `scopeViewId` 校验 `/^[A-Za-z0-9_-]{8,128}$/`，其余 exact payload `{sort,order,limit}` 仍 deepEqual；只适配新增协议字段。
- **G2**：旧 D03 library 用例更新为 `updateCalls===2`（quick/reset 单篇），批量改查 `paper.properties.batch` 的 `selection.ids=['p118','p117','p116']`、无共享 `delta`、`itemDeltas` 三项各自 expectedStatus/expectedLastPage、p116 已读 unchanged 不写、p118/p117 saved；覆盖强度高于旧“5 条 update”。
- 新 **D02-8/9** 与原有 D02-1–7 共 9 条真实 LibraryWorkspace 回放；复本 `RD_BROWSER_FILTER='D02-|D03: library'` 独立运行 **10/10 PASS**。D02 已知边界仍如 `.tmp/audit/review-d02.md`：旧单条 update 兼容豁免、批中每项间外部成员变化在本项写入前不完全重读、token 为 30m/32 上限的 bearer 能力；不在本回复审变更范围。

---

## 4. 测试真实性 / 新 14 条浏览器回放评审

- 复本定向单测 9 文件 **99/99 passed**（`reader-overlay` 7、`reader-layout-plan` 7、`workspace-selection-scope` 9、`library-workspace-{selection,query,properties}` 17/20/20、`workspace` 10、`workspace-rpc` 2、`d01-d03` 7）。
- 复本浏览器 `RD_BROWSER_FILTER='R03|R06'` **5/5 passed**（耗时约 2×47s + 58s + 5s+9s+6s；与主日志 `b4-browser-full-1.log` 结果一致）；`RD_BROWSER_FILTER='D02-|D03: library'` **10/10 passed**。全量 60 条本复审未重复全跑，主代理 `b4-browser-full-1.log` 显示 60 passed/0 failed/60 total；主 `npm run check` 日志 `b4-check-1.log` 声明 109 文件通过/3 skipped、1096 tests passed/10 skipped、Biome 0 error（未经本复审逐项重跑全量，只读参考并已独立跑受影响集）。
- R03 回放不是 mock 几何：真实 Workbench DOM/CSS canvas，读取实际 `getBoundingClientRect/clientWidth/scrollWidth/elementFromPoint`，逐状态等渲染/转场稳定时间后断言顶栏每个控件的命中与视口内、dock 宽、reserve 差、可见正文下界、双抽屉不重叠、inline 列数/列宽。覆盖 R03 原审计全部 9 组宽度×多状态，真实性足够；缺口是 §1.2 的 resize 连续态/focus+thumbs/真实 DSH。
- R06 模态/选区/高亮回放均走真实组件 React/DOM（R06 模态在 `?hl=1&d01=1` 真实工作台；选区用真实 MirrorPage 与 PDF textLayer/Native Selection；高亮用真实 MirrorPage + CSS Custom Highlight API）。zhhl 属半合成 fixture（见 §2.2#3），已在残余注明；不是仅用 mock 断言数据。
- 新增 12 条（5 R03/R06 + 9 D02）主日志均 PASS；R06 A04 适配只增关闭/重开步骤未减弱原断言；D02-8/9 新增真实断言防止 should-fix 回归。无发现被改成无条件通过/删除关键断言的旧用例。

---

## 5. 最终建议

- **must-fix：无新增阻塞项。**
- **R03：可记自动验收完成（限定已测 9 组 CSS 视口/左栏模拟与所列状态）**；把真实 DSH 右缘/真实 DPR1.25/动态 resize 与 focus+thumbs 连续态作为残余补测，不阻塞本批。
- **R06：可记自动验收完成（模态焦点陷阱与关闭归还、菜单夹取、选区层跟随/隐藏、中文高亮报告与 live region 渲染）**；建议随后修 §2.2 的 live region z-index/模态叠层与按需补点击背景关闭，并把 zhhl 仅 fixture 模拟、真实重译链路未测写入验收说明。
- **D02：should-fix 四项全部 resolved，G1/G2 适配正确，9 条回放真实；可记自动验收完成**，沿用已知兼容/逐项外部竞态/bearer TTL 残余说明。
- 本报告写域仅 `.tmp/audit/review-wave4.md`、`.tmp/review-wave4/`；未改主树任何产品/测试/docs。
