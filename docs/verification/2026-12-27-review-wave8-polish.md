# Wave 8 T03/T07 polish 独立复核（audit-library，非作者）

- 对象：当前工作树 R8 T03/T07 polish。复核开始 `git rev-parse --short HEAD` 显示 `98a14c3`（lead 消息写 a2d7a40，可能期间提交），未提交 R8 实际作者改动仅 `src/host/index.ts`、`tests/unit/translation-hot-cache.test.ts`（+3 条）、`tests/unit/diagnostics-pipeline.test.ts`（+1 条）；`host/rpc.ts`、`shared/*`、`host/services/paper-service.ts` 均未在本轮 diff 中。
- 写域：本报告 + `.tmp/review-wave8polish/`（包复本、unit.log/probe.log、复本内 appended probe）。主树产品/测试/docs 未改、未提交。
- **结论：未发现 must-fix；可接受 T03/T07 polish 自动验收。** 需保留 should-fix 语义说明（missing outcome、非冷却异常、30s 内存成功结果对缓存文件外部变化的窗口）及残余。

## 1. 代码路径与关键语义

### Outcome 缓存（`host/index.ts:668-720`）
- key=`JSON.stringify([path.resolve(root), id, document.contentKey, translationModel, title])`；root/id/doc contentKey/model/title 均参与，`resolveInlinePaper` 在**每个 ack 请求**重新 `identifyWith(reader,id)` 及 `reader.info`，不是复用旧 DocumentRef/旧 title。translationModel 是 gateway closure 固定配置；不同 vault/模型/文档 bytes/标题不会命中旧 outcome。
- 值 `{brief: TranslationBrief|undefined, briefStatus}` 是纯结果对象；仅 `ack brief` 在 `resolveInlineBrief` 完成后、abort 检查通过后 `remember`。TTL 30s wall-clock `Date.now`；`take` 同 key 先删除（one-shot），过期则丢弃并 fallback normal path；`remember` 先清所有 expired，再按 Map 插入顺序淘汰最老，上限 8。没有定时器、不会保留 Promise/控制器/reader/DocumentRef；Map 有界小对象。
- 新 `ack cache` 或 `ack brief` 在 resolve paper 后 `clearInlineBriefOutcome(paper,id)`；`ack first-batch` 才 `take`。abort：`options.signal.aborted===true` 时在 remember 前抛 `ERR_MODEL_TIMEOUT`；prepare 的取消不写 outcome/不落缓存、不置 5 分钟 cooldown。已有 outcome 在 abort first-batch 时 take 已单次消费，重试走正常路径；成功 brief 已落磁盘缓存、失败仍在 5 分钟 cooldown。
- 标准序列：initial/no-ack 只发 waiting cache 不 resolve；ack cache 读一次 cache+hot probe，无 brief且 activeLlm 存在→waiting brief；ack brief 跳过 cache/hot probe，prepare 一次后暂存 outcome→waiting first-batch；ack first-batch 复用暂存 outcome，跳过 loadCachedPaperBrief/hot probe/prepare/cooldown 再判断及重复 brief 诊断，直接以该 brief/status（包括 failed/missing）执行 inline。浅层查看 cache 命中已有 brief 时 ack cache 直接 first-batch，不经 ack brief，这属原 warm路径（不在“ack brief 后复用”承诺内）。

### 关于“失败 outcome 30s 固定复用 / 成功跨请求陈旧”
- 显式 brief 失败：`preparePaperBrief` 在非 abort 的模型失败/异常时设置 `failedBriefUntil/failedBriefScopeUntil` **5 分钟 cooldown**（brief.ts:598-615）。新 outcome 把失败结果记住30s仅用于紧邻 first-batch，避免旧实现 ack brief 与 first-batch 各 prepare 一次；first-batch 复用 failed 后直接 briefless 翻译，不再触模型。独立探针确认即使 30s outcome 过期后再次 first-batch，fallback 的正常 prepare 仍受 5min cooldown 限制，不新增 brief 模型调用。因此 **未绕过 5 分钟冷却，也没有把一次失败延长成超过既有 cooldown 的固定失败；30s 内不重试与 cooldown 的既有语义一致**。
- 但两处语义边界（should-fix）：
  1. `resolveInlineBrief` 返回 undefined 包含非模型 transient/早退（如 reader readText 抛错、pages 空等未设置 cooldown 的路径），代码不区分“显式模型失败/已冷却失败”与瞬态异常，一概记成 `failed` outcome 供紧邻 first-batch 复用一次。旧协议下 first-batch 会再次调用 resolve（可能重试恢复）；新协议该 first-batch 直接 briefless failed，直到后续新请求才重试。翻译仍安全降级、无数据损坏，但若要求“异常不沉淀/可立刻重试”需只缓存明确失败或 cooldown-backed 结果（当前 result 无此标志）。
  2. 若 ack brief 时 `activeLlm===undefined`，`resolveInlineBrief` 返回 `missing`，新代码仍 remember；紧随 first-batch 若 lazily 获得可用 LLM，会复用 missing 跳过准备。标准客户端在无 LLM 时 ack cache 不会进入 waiting brief（line1941 要求 activeLlm 存在）而是直接返回最终失败，因此正常协议不易触发；仅直接/非规范 ack brief 或服务动态变化可达。建议 missing 不 remember 或 force 重新检查 activeLlm。
- 成功 outcome：PDF bytes/文档 contentKey 改变、note title 改变会在下一 first-batch 重算 key miss，writer/cache 按新文档/标题重新 prepare。独立探针真实改 PDF/改 note title 均触发第二次 brief 模型调用+新 inline，未复用旧 brief。缓存 brief 文件若在紧邻两请求之间被外部删除/改写而 PDF/title/model 未变，30s 内存对象仍会用于该一次 first-batch；它不是新文档，只是跳过磁盘缓存重验。缓存文件外部变化/TTL 边界应记录为短窗口残余（30s 对紧邻握手很宽松；可取更短/一次性即删策略，但不是正确性必须）。
- outcome 失败/成功都不是半成品：remember 只在 resolved+非 abort 后同步写；写入值不可变对象，first-batch 用 fresh paper.activeLlm/reader/document 执行 inline。失败与 missing 的磁盘/冷却不变。

## 2. `waiting` 诊断与状态契约

- `runPageAttempt` 对 `result.waitingPhase === cache|brief|first-batch` 不再发 `stage:'complete',status:'waiting-*'`，改发 `stage:'waiting',status:<phase>,attempt:1,blocks,missingBlocks,translatedBlocks:0`，**无 `durationMs`**，然后直接返回 synthetic 结果；真正 final（或真实失败/cancel catch）才发唯一 `complete`。
- shared diagnostics：stage/status 只校验 slug；`waiting` 与 `cache/brief/first-batch` 均短 slug 合法，无需白名单扩展；numeric/boolean 字段仍全部既有允许键。外层 emitter 仍附随机 requestId/`elapsedMs`；resolve/brief 自身 duration 仍保留，真正 complete 有最终 blocks/translated/missing/cacheHit。必要统计未丢，只把 synthetic progress 从完成统计剥离，合理。
- 新测试真实 RPC 四阶段断言：waiting statuses=[cache,brief,first-batch]，每个 durationMs undefined；brief stage statuses=[missing,ready]；恰1条 complete status ok blocks1 translated1 missing0；无任何 complete status startsWith waiting-。它未削弱旧断言（diff 仅追加新 describe，旧测试未改）；本副本 diagnostics-pipeline 11/11 通过。搜索 tests/src：无其他测试依赖旧 `complete waiting-*`；历史文档 docs/verification/2026-12-27-review-wave7-t03.md 曾记录该口径建议，现已落实。外部日志消费者若按旧形态统计 complete 需适配，这是有意改善而非回归。
- 新 hot-cache 3 条有效、非弱化：成功复用 spy prepare/load 调用数不增且模型仅 brief+inline；显式失败复用 failed 且不额外 prepare/load；abort 服务 hang 后真实 `ERR_MODEL_TIMEOUT`，重试重新 prepare（总2次），模型 brief,brief,inline，未缓存 aborted。没有只测常量/私有函数；均经 gateway RPC 方法路径。
- legacy `paper-service.ts` 未改；`rg createPaperService` 仅其定义自身，无生产 import/接线；`translateSelection` 生产调用在 host/index.ts 的 production selectionDeps，paper-service.translate 仍旧无 scope（死代码残余），本轮不扩大也不关闭它。

## 3. 实测与独立探针

- 复本定向：`translation-hot-cache`(23)、`diagnostics-pipeline`(11)、`translation-toolbar-status`(33)、`page-translation-session`(38)、`translation-t07-inflight`(17)、`translation-brief-fast-cache`(4) = **6 文件 126/126 PASS**（约2.06s，`.tmp/review-wave8polish/unit.log`）。
- 复本 appended 独立探针（把 hot-cache 原fixtures复制为 `review-wave8-probe.test.ts` 追加3条，不改主测试）**3/3 PASS**（连同原23 total26）：
  1. 改 PDF bytes→first-batch 新文档缓存未命中、模型 pattern `['brief','brief','inline']`；改 note title→再次 miss、后续 pattern `['brief','inline']`；未串文/标题。
  2. `Date.now` 前移30,001ms→outcome 过期，first-batch fallback 增加 loadCachedPaperBrief 调用、仍 ready、模型仅 brief+inline；显式失败范式首 first-batch 复用 failed 无额外 brief 模型；消费后 fallback 在 cooldown 内也不新增 brief 模型调用（fallback 因既有 hot probe 可能返回另一非 ready 状态，不是本轮 outcome 缓存复用）。
  3. 9 个 paper outcomes：最老第1个被 cap8 淘汰，first-batch 重新 load 磁盘 cache（load 计数+1）仍 ready；第9个 newest仍命中不再 load；同 paper 新 ack cache 清除旧 outcome，first-batch 重新 load（计数增加），均不串。
- 探针只验证行为，不替代主测试；未修改主 run/entry。

## 4. Should-fix / 残余 / 验收建议

**Should-fix（不阻塞）**
1. 区分 `resolveInlineBrief` 的 cooldown-backed显式失败与瞬态读/解析异常：后者当前也作为 failed outcome 提供给紧邻 first-batch 一次，建议不 remember 或仅 remember 带 `briefCooldown` 的明确失败。
2. 不 remember `missing`（activeLlm 变更窗口），或 first-batch 对 missing outcome 重新检查 active LLM；正常协议低风险。
3. 30s TTL 对缓存文件外部编辑未重验的窗口写入验收边界；若团队要求缓存操作即时生效可缩短 TTL/只跨紧邻请求一次；PDF/title/model/root/id 隔离已验证。
4. 诊断口径变化需同步文档/统计消费者：waiting 事件从 complete 改 waiting stage；历史验证文档仅作历史，不再描述当前日志。

**残余（不阻止本轮核心验收）**
- outcome map 仅本 gateway 进程内存、非持久/非跨进程；TTL 30s 足够紧邻握手；Map 最多8，惰性清过期无定时器。并发两个 first-batch 只一个 take，另一个走正常 cache/hot/prepare（模型 in-flight 合流仍由 T07 负责），无性能 SLA/并发压测。
- 无真实 provider/浏览器长时测试；本轮是 unit+diagnostics+RPC 真实 console sink。
- legacy paper-service 仍死代码未修；非本轮目标。

**建议：接受 T03/T07 polish 自动验收**。核心准备一次（成功/显式失败/取消）、隔离键/TTL/上限/清旧、诊断 waiting/complete 语义均成立，显式失败复用不绕过5min冷却；上面仅要求补充语义边界说明与后续稳妥 should-fix，无需阻断本轮合入。
