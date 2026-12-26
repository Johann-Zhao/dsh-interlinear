# Wave 9 独立复核：T03/T07 benchmark polish（brief cache snapshot + outcome narrowing + dead service removal）

- 对象：当前 `HEAD=f38c44a` 未提交 R9（audit-translation），只读审查 `host/translate/brief.ts`、`host/index.ts`、删除的 `host/services/paper-service.ts`、`tests/unit/translation-hot-cache.test.ts`。
- 只写本报告与 `.tmp/review-wave9brief/`；未改主树产品/测试/docs。
- **最终结论（含 follow-up）：未发现 must-fix；先前 should-fix 1/2 已修复并验证 resolved。** 快照 now `lstat` 拒 symlink/非普通/空/超 1MiB，读不一致/异常返回 discriminated `capture-failed`，缺失返回 `not-backed-by-disk`；gateway 仅 `status==='ok'` 才保存 ready outcome，其他状态走正常磁盘/热缓存/准备。篡改 fallback 风险与 lstat/read TOCTOU 小窗口已明确写入代码注释/测试口径“非防恶意重算 digest、仅本地缓存非恶意”；这是明确的残余/威胁模型边界，不是未声明的 must-fix。下文“应修”1/2 为修复前记录，现已解决；最终验证见文末 Follow-up。

## 一、实跑结果

- `tests/unit/translation-hot-cache.test.ts`：**28 passed**（`.tmp/review-wave9brief/hot-cache-test.log`；23 旧 + 5 新）。
- 定向相关回归（8 文件）：**82 passed / 0 failed**（`.tmp/review-wave9brief/targeted.log`）
  - translation-brief(6)、brief-fast-cache(4)、brief-status(4)、brief-signal(7)、diagnostics-pipeline(11)、translation-staged(21)、translation-hot-cache(28)、legacy-exit(1)。
- `npm run typecheck -w @local/research-desk`：**exit 0**（`.tmp/review-wave9brief/typecheck.log`）。
- 未重新执行作者所述完整 125 文件/1267 条与 build；依赖源码构建入口、git grep、typecheck 与 legacy-exit 独立核对 deleted service。

## 二、快照实现（brief.ts:107-170）逐条核对

### 2.1 已正确/安全的点

- **路径来源**：`snapshotPaperBriefCache` 不接收 snapshot.file/path；签名是 `(vaultRoot, context, model, contentKey)`，内部调用同一文件的私有 `briefFile(vaultRoot, context.id, model, contentKey)`，并 `path.resolve`。`briefFile` 的文件名由 `digest(id).slice(0,32)`、`digest(model).slice(0,12)`、`digest('brief\0'+contentKey).slice(0,16)` 组成，全部 SHA-256 hex，不含原始 id/model/contentKey 路径片段；因此**从 RPC/paper id/model/contentKey 不能注入 `../`/绝对路径/分隔符做路径穿越**，缓存目录固定在 `<vault>/Research/.research-desk/translations/paper-quality-v1/briefs`（或仓库约定缓存目录）。`context.id` 未直接做路径；`context.title` 未进 snapshot 路径。
- **仅读 brief JSON，不读 PDF/全文/整库**：`snapshotPaperBriefCache` 只 `statSync/readFileSync` 该缓存文件并 SHA-256；不调用 reader/identify/prepare、不遍历 vault、不含 PDF/full text。缓存 brief 结构受 `MAX_TERMS=24`、字段长度/`BRIEF_SOURCE_CHARS` 约束，正常写入只有 KB 级 JSON。首 phase 之外的无 PDF 读取符合 E02/T07 要求。
- **哈希/篡改检测**：`createHash('sha256').update(raw).digest('hex')` 对整文件字节计算；`isPaperBriefCacheSnapshotCurrent` 先 `statSync` 验证 `isFile && size===snapshot.size`，再读 raw 验证 `raw.length===snapshot.size`，最后比对 SHA-256；不依赖 mtime。故同 size/同 mtime 内容改写（含 Windows 粗粒度 mtime）只要字节变化即返回 false；改大/改小/删除/目录/不可读（catch）均返回 false。`snapshotPaperBriefCache` 在 stat.size<=0、非普通文件、读 length 不一致、read 异常时返回 undefined，不抛到 Host。
- **原子写**：既有 `writeBrief` 写同目录 `file.<uuid>.tmp` 后 `renameSync`；快照读方看到的是旧完整文件或新完整文件（同卷 rename 原子），不会自行写入/截断缓存；外部非原子部分写只会导致 size/长度/JSON 校验不匹配而返回 undefined/false，gateway 可走正常重验/重建。
- **不泄漏到外部结果/日志**：`PaperBriefCacheSnapshot {file,size,sha256}` 只挂在私有 `inlineBriefOutcomes` 的 `InlineBriefOutcome.cacheSnapshot`；`takeInlineBriefOutcome` 只内部读取，`waitingResult()` 固定 `{page,units:[],missingIds,cached,rejected,waitingPhase}` 不含 snapshot；最终 `translateInlineAttempt` 参数只取 `{brief: resolved.brief, briefStatus: resolved.briefStatus}`，未展开 outcome，不返回 file/path/hash；无诊断/日志打印 snapshot；map key 原有 root/id/contentKey/model/title 不变。测试也未把 snapshot 暴露给 UI。`snapshot.file` 是内存中的绝对路径，外部 API 不可见。
- **不写入磁盘/不新增缓存文件**：snapshot 是纯读操作；无 mkdir/write/rename/temp，不修改 mtime（readFileSync 可能 atime，与安全无关）；不改变失败冷却（helper 只读 map）。
- **性能**：成功 ack brief ready 时一次同步 stat+read+hash；first-batch 复用前再一次；正常 brief 数 KB，两次 SHA-256 为微秒~亚毫秒级，相对模型调用可接受；无全文/PDF hash，不重复加载全文。失败/瞬态路径不 snapshot；ready 无 disk cache 时 undefined。若每次 first-batch 都因缓存失效 fallback，最多增加一次读取尝试，不会循环加锁；TTL 30s/上限 8 的 outcome map 有界。

### 2.2 应修（健壮性/威胁模型边界）

1. **snapshot 读取无显式大小上限，且跟随符号链接**（`brief.ts:133-154`、`:157-170`）：
   - `snapshotPaperBriefCache` 仅检查 `stat.size > 0`，随后 `readFileSync(file)` **一次性读入并 hash 整个文件**，没有 max bytes；`isPaperBriefCacheSnapshotCurrent` 同样只按 snapshot.size 读取，若 snapshot 本身捕获了巨大文件则重验再次全读。`statSync` 跟随 symlink；vault 内缓存路径若被替换为指向大文件/PDF/其他可读文件的 symlink，或缓存文件被同步成巨大文件，`ready` 路径可能在同步调用栈里占大量内存/阻塞事件循环。
   - 该问题不是 RPC 路径穿越（路径由 hash helper 固定），也不把文件内容发回客户端/日志；只是本地/同步缓存危害。既有 `readCachedBrief/readFastCachedBrief` 也无上限读缓存，snapshot 增加了对已读缓存的一次重新全读（尾部竞态可读新大文件）。从“恶意/不可信 vault 缓存文件”威胁模型看这是可被放大的 DoS；应使用 `lstatSync` 拒绝 symlink/非普通文件（或校验 realpath 位于预期 brief 目录），并设明确 max（如 256KiB/1MiB，按正常 brief 最坏 JSON 估算），超限直接视为不可用走 fallback。当前无此上限，不能仅凭注释“small brief”声称 bounded。
2. **snapshot 捕获失败与“in-memory-only ready”未区分，读失败时不保守丢弃 outcome**（`index.ts:1996-2007`，`takeInlineBriefOutcome`:732-741）：
   - `snapshotPaperBriefCache` 对不存在/部分写/读异常/空文件一律返回 `undefined`；gateway 对 `resolved.briefStatus==='ready' && resolved.brief!==undefined` 仍 `rememberInlineBriefOutcome({brief,briefStatus:'ready'})`，无 snapshot 时 `take` 直接返回 outcome（只检查 `outcome.brief!==undefined`）。在默认 gateway，`resolveInlinePaper` 使用真实 `createVaultReader`，ready 正常来自磁盘缓存或刚写入缓存；“纯内存无稳定路径 custom reader”实际不是 gateway 可区分的情形。因此若 ack brief 后缓存被删除、部分写或 snapshot 读异常，first-batch 仍复用内存 brief，不重新 load/resolve，也不触发重试写回。
   - **数据安全上尚可**：该内存 brief 在 resolve 时已通过 `readFastCachedBrief` 的 contentKey/titleHash/briefDigest 校验或经 prepare/sanitize 验证；复用旧已验证值不会把未验证内容带入，最坏是 30s 内使用已删除磁盘缓存对应的旧有效 brief、缓存未修复/未重建（性能/一致性问题）。但不符合“快照不可用应保守重验”的严格口径，也与注释声称的“in-memory-only”不一致；建议把 snapshot 结果区分为 `captured`/`not-backed-by-disk`/`capture-failed`，默认 gateway 仅对 captured 记 ready outcome，失败则让 first-batch 走正常 load/prepare；若保留内存 fallback，应显式标记且不声称磁盘校验。
3. **snapshot 不一致后 fallback 仍接受可重算 digest 的篡改缓存**（`tests/unit/translation-hot-cache.test.ts:1241+` 的修改/mtime 测试实际断言了这一行为）：
   - 该测试改写缓存 `focus`、重算 `briefDigest`、保持 size/mtime；`take` 正确因 SHA 不同丢弃 outcome，但随后正常 `loadInlineCachedBrief` 的 `readFastCachedBrief` 只检查版本/model/contentKey/titleHash/可重算 `briefDigest`，**不再次核验 sourceHash 对应的真实全文/来源**，于是 `loadSpy` 第二次返回被改后的 brief，测试最后明确断言 inline model 的 user 含被改后的“实验方案”。所以 R9 的“篡改检测”只保证不复用旧 outcome，不能保证被改缓存不被当作新合法缓存使用。
   - 若威胁模型把 vault/cache 文件视为可被外部篡改的不可信输入，这会在 ack brief→first-batch 窗口内把原本会复用旧已验证 brief 的请求切换成使用篡改后的 prompt；属于安全/正确性缺口（应升级 must-fix）。若沿用既有 T07 设计边界“local cache write 为可信/非恶意，digest 只防损坏不防主动重算”，则这是既有快路径信任边界，R9 未扩大长期风险，但至少应作为 should-fix：检测到 snapshot 变化时强制 full-text/sourceHash 验证或重建（不要走 fast cache），或在文档/验收口径明确“只防非恶意改写，不防能写缓存并重算 digest 的攻击者”。测试名“discards”只能理解为 discard outcome，不是拒绝改后内容，需避免对外宣称缓存防篡改。
4. **snapshot 捕获与实际返回 brief 不是同一文件版本的原子快照**（`index.ts:1995-2007` 与 `brief.ts:133-154`）：
   - `resolved.brief` 在 await resolve 后已确定；随后同步 `snapshotPaperBriefCache` 重新读取当前路径。若其他进程/线程在该极短窗口把缓存原子替换为另一份文件，snapshot 记录的是新文件 hash，而 outcome 存的是旧 `resolved.brief`；之后 `isCurrent` 看到新文件与 snapshot 一致，便复用旧 brief。反过来若文件在 snapshot 前删除/读失败，得到上面第 2 项的无快照复用。
   - 该 race 不会返回攻击者新内容（outcome 只含旧已验证 brief），最坏至 30s TTL 内显示旧有效 brief/错过另一次合法更新；属“性能/新鲜度 fallback”而非新错误数据。若要求 snapshot 真正证明磁盘内容等于 outcome，应让 snapshot 返回原始字节 digest 并与 `resolved.brief` 的 canonical briefDigest/序列化比较，不匹配则不绑定 snapshot 或强制重载。另：`isCurrent` 本身 stat→read 有 TOCTOU，但最终用整文件 SHA-256 与固定 snapshot.sha256 比较，且长度检查，正常文件下正确；无锁无法完全消除外部并发替换，但不会误把不同内容判为相同（哈希碰撞除外）。

### 2.3 文件状态/返回语义表（实现事实）

- 不存在：`snapshotPaperBriefCache` → undefined；`isPaperBriefCacheSnapshotCurrent` → false（catch）。
- 空文件/目录/非普通文件：snapshot 检查 `!isFile || size<=0` → undefined；isCurrent size/非普通 → false。
- 部分写（size 与 read 字节不等，或 JSON 被正常 loader 拒绝）：snapshot 第一层 length 不一致 → undefined；若恰好完整可读但无效 JSON，则 snapshot 只做字节 hash 仍返回 snapshot，后续 phase 只做 hash 而不 parse；但该文件在 ack brief 的 resolve 阶段已通过/未通过正常 loader（若未通过则不会 ready，故通常不会到 snapshot）。外部在 snapshot 后替换成无效内容但 hash 不同 → isCurrent false。外部在 snapshot 前替换为无效内容且 resolve 已拿旧 brief → snapshot 可能捕获无效内容并返回 hash；outcome 仍旧有效 brief，isCurrent 随后匹配该无效文件，见 2.2.4。
- 读失败/权限错误：snapshot catch → undefined（不抛）；isCurrent catch → false。false 是保守丢弃 outcome，undefined 在 gateway 会落入无快照复用（见 2.2.2）。
- 大小/内容变化（即使 mtime 相同）：stat.size 或 SHA-256 不同 → isCurrent false；不存在/读失败也 false。
- **结论**：`isPaperBriefCacheSnapshotCurrent` 的失败语义是保守 false；`snapshotPaperBriefCache` 的 undefined 被上层当作“允许 ready 无快照”，不是保守重验。若只以数据正确性衡量，undefined 时复用的仍是已验证 brief，故不构成 must-fix 数据错误；若以严格“缓存变化/不可读不得复用”口径衡量，应修。

## 三、outcome 收窄 / 冷却（index.ts:675-758, 1920-2030）

### 3.1 核对通过

- **accepted-only 记忆**：ack brief 分支只在 `resolved.briefStatus==='ready' && resolved.brief!==undefined` 时 snapshot+remember；failed 仅在 `paperBriefFailureCoolingDown(paper.root,id,translationModel,paper.document.contentKey)` 为 true 时 remember `{brief:undefined,briefStatus:'failed'}`；`missing` 与未冷却瞬态 failed 不记。abort 在 snapshot/remember 之前 `options.signal?.aborted===true` 抛错退出，不会保存；existing abort 回归在 28 条内通过。
- **冷却 key 对齐**：`paperBriefFailureCoolingDown`（brief.ts:118-126）用 `${path.resolve(vaultRoot)}\0${id}\0${model}\0${contentKey ?? ''}`；`preparePaperBrief` 评分设置 `failedBriefScopeUntil` 的 scopeKey（brief.ts:632）为 `${path.resolve(vaultRoot)}\0${context.id}\0${model}\0${deps.expectedContentKey ?? contentKey ?? ''}`。gateway 调 `preparePaperBrief` 始终传 `expectedContentKey: paper.document.contentKey`（resolveInlineBrief/selected path均如此），helper 传同 `paper.document.contentKey`、同 `translationModel`、同 `paper.root`/id；故 scope 一致。失败 key `failedBriefUntil` 使用更细 file/model/sourceHash，helper 不读它，但同 contentKey 下 file/model/sourceHash 对应；scope key 已涵盖 root/model/contentKey/id，足以否决跨 root/model/PDF 复用。不同 title 只进 outcome key 不进 cooldown scope；失败冷却语义为同 paper/model/contentKey，title 改名不另开新模型窗口，和既有设计一致。
- **不延长/不绕过冷却**：helper 仅 `failedBriefScopeUntil.get(scopeKey) ??0 > Date.now()`，不写 map。failed outcome 的 TTL 30s < 5min，且每次 take 再次 helper 检查；5min 到期后即使 30s outcome 尚未过期也返回 undefined，first-batch fallback 正常 resolve，可重新准备。新测试推进 290s（冷却仍活）不再调用模型/不延长；再推进 10s 过原 5min 到期，validBrief=true 后 first-batch 正常 prepare 成功，`prepareSpy` 3 次、model `['brief','inline','brief','inline']`，核对通过。
- **瞬态恢复**：ack brief 时 `preparePaperBrief` stub 暂返 undefined 且未设置 cooldown → `paperBriefFailureCoolingDown` false → 不 remember；first-batch 重新走 resolve/prepare，第二次成功并出译文；测试 prepare 2 次/model brief+inline 一次，通过。**missing 后挂载 LLM**：无 cached brief 且 activeLlm undefined → resolveInlineBrief 返回 `{failed?}` 实际 `{brief:undefined,briefStatus:'missing'}`，ack brief 不 remember；首-batch 时 `getLlm()/get` 重新取到新挂载 service，正常 prepare/inline 成功；测试通过。这里 `paperBriefFailureCoolingDown` 未被调用来记 missing，符合收窄。
- **failed 复用路径**：cooldown active 时 ack brief 的 `resolveInlineBrief` 被 `preparePaperBrief` 现有的失败短路（不调 LLM）返回 failed；branch 检查 helper 后 remember failed；first-batch take 再次 helper 后复用 `{brief:undefined,briefStatus:'failed'}`，不重复 load/prepare/冷却；随后 translateInlineAttempt 带 activeLlm 做无 brief 的 inline 翻译，仍是原有降级策略，没有把 failed outcome 变成 ready。模型 calls 验证只增 inline 一次，通过。
- **TTL/上限/清旧/cooldown/abort**：remember 仍清理过期、按 `INLINE_BRIEF_OUTCOME_LIMIT=8` 淘汰最旧；TTL 仍 30s。`clearInlineBriefOutcome` 在 ack `cache`/`brief` 仍调用；first-batch take 先 delete 再校验，一次性语义保留。`remember` 新 outcome 覆盖同 key；没有新增全局 map 泄漏（只多一个 optional snapshot 对象，单个小内存）。已有 hot-cache 旧用例（waiting phases/TTL/cross PDF/title/abort/上限等）28 全通过。
- **诊断未变**：R9 没有改 waiting 诊断/complete 事件；snapshot 失败/成功不产生诊断日志；不把 path/hash 写入日志。struct `cacheSnapshot` 不在 result/waiting/rejected 对象中，未观察到通过 outcome 泄漏到客户端。
- **ready 无快照边界**：如实存在（见 2.2.2/2.2.4），既有行为从“所有 ready 都复用”收窄为“有快照则校验，无快照仍复用”；对于真实 gateway ready 已经验证，满足“不回退错误数据”但不满足“无快照不复用/重验”的严格说法，应在验收说明明确。

### 3.2 额外 should-fix

- 建议补测试：
  1. `snapshotPaperBriefCache` 返回 undefined 时（stub 或删除文件）gateway 仍记住 ready outcome 并 first-batch 复用，明确这是预期 fallback 还是应丢弃；若按“保守重验”应改为丢弃并测试 fallback load。
  2. 巨大文件（超过拟定 max）与 symlink/目录/权限拒绝路径（Windows 上 symlink 可用 junction/hardlink 酌情）的 snapshot/isCurrent 行为。
  3. 真正的外部并发替换 + snapshot race（可 stub read/rename）与 read 失败/部分写返回语义表。
  4. 现有 5 条新测试有效且真实通过：瞬态 non-cooldown 恢复、missing 后挂载 LLM、cooldown 不延长且到期恢复、同 size/mtime + 重算 digest 改写导致 discard outcome/fallback、删除后 fallback 重准备；但同 mtime 测试只断言 result 仍 ready 且 inline prompt 用被改内容，未直接断言 `isPaperBriefCacheSnapshotCurrent` false，也没有验证改后内容不进入译文（见 2.2.3）。

## 四、删除 paper-service.ts（242 行）安全性

- 工作树 `git grep -n -E 'paper-service|services/paper-service|PaperService|paperService'`（排除 docs/.tmp）结果仅 `tests/unit/legacy-exit.test.ts:34` 注释“without PaperService or its store”；无 import、无动态 `import()`/require/字符串路径、无 barrel/re-export、无 scripts 引用。`docs/`/CHANGELOG 的历史引用不是可执行引用。
- `packages/research-desk/package.json`：`"private": true`，`exports` 只有 `.`→`./lib/index.js`、`./client`、locale/icon/package.json；**没有 `./host/services/paper-service` 子路径**，外部包无法合法按 exports 导入；`files` 只发布 `lib`/配置/locale/icon，不发布 src。该文件也不是 build 入口。
- `scripts/build.mjs` 明确入口仅 `src/host/index.ts` → `lib/index.js`、`src/client/index.tsx` → `lib/client.js`、`src/client/pdf/entry.ts` → chunk；esbuild bundle 从入口可达图生成，未被 import 的 paper-service 不会进入产物。`tsconfig` 仅 noEmit 类型检查，删除后 typecheck exit0（当前树）与 legacy-exit 测试通过；`src/host/index.ts` 没有 import/re-export PaperService（diff 只加三条 brief import，无 service 引用）。目录内无桶文件/其它同路径需要保留。删除安全，无外部包导出断裂风险。
- 备注：`src/host/services` 是否留空目录不影响；历史 docs 提到旧 `paper-service.translate` 是历史残留记录，建议后续文档更新，不是代码 must-fix。

## 五、验收建议与残余

- **T03/T07 R9：在当前项目既有“本地缓存文件可信、digest 防损坏不防恶意重算”的威胁模型下，可自动验收通过，无 must-fix。** 28 条 hot-cache + 82 条相关回归 + typecheck 0；snapshot 路径 hash 安全、无 PDF/全文重读、无结果/日志泄漏；冷却 key/时长/不延长/不绕过、transient/missing 恢复、abort/TTL/上限均符合；paper-service 删除无引用/入口/exports 风险。
- **若验收口径把本地缓存视为可被攻击者篡改，或要求 snapshot “bounded”具有硬上限**：建议至少把 2.2.1（无大小/symlink 校验）与 2.2.3（改后缓存 fallback 被信任）列为 must-fix 后再关闭；2.2.2（undefined 复用）至少 should-fix。这不是要求重新做 PDF/全文 E02，只是在 snapshot 读取层加 lstat/max/失败区分与必要时强制 full validation。
- 残余（非阻塞）：snapshot 捕获与 resolve 之间极短非原子 race 仍可能绑定文件新版本/旧有效 brief，最坏 30s 陈旧但内容已验证；执行两次同步小文件 SHA；TTL 30s/上限 8 与 cooldown 5min 的实际 wall-clock 跳变依赖 Date.now；真实 provider/桌面等待与性能仍为原有残余；完整 1254/1267 测试/完整 build 由 author 侧执行，本轮未重复。

## 六、Follow-up 复核（should-fix 1/2 resolved）

- **should-fix 1 resolved**：`brief.ts` 新增 `MAX_PAPER_BRIEF_CACHE_BYTES=1MiB`；`snapshotPaperBriefCache` 先 `lstatSync`，`isSymbolicLink || !isFile || size<=0 || size>max` 即 `capture-failed`；读后再次校验 `raw.length===stat.size && <=max`；`isPaperBriefCacheSnapshotCurrent` 对 snapshot size 上限、`lstat` symlink/非普通/size 变化、raw length/hash 均返回 false。lstat 阶段 ENOENT → `{status:'not-backed-by-disk'}`，其他错误/读不一致/异常 → `{status:'capture-failed'}`，不抛异常。仍为单小 brief JSON、不读 PDF/全文、不写盘、不泄漏。
- **should-fix 2 resolved**：`snapshotPaperBriefCache` 返回 discriminated union；`index.ts` ack brief ready 分支仅 `captured.status==='ok'` 才 `rememberInlineBriefOutcome({brief,briefStatus:'ready',cacheSnapshot})`；`not-backed-by-disk`/`capture-failed` 不保存 ready outcome，first-batch 自然走正常磁盘/热缓存/准备。`takeInlineBriefOutcome` 对 ready 若缺 `brief` 或 `cacheSnapshot` 均返回 undefined（保守丢弃）。failed 仍仅在原冷却有效时 remember；cooldown/TTL/上限/abort 逻辑未变。
- **新测试**：
  - `tests/unit/translation-brief-snapshot.test.ts` **6 条**：不存在→not-backed；小正常文件→ok/current true/删除后 false 且 not-backed；symlink（无权限时 mock lstat 分支）→capture-failed/旧 snapshot false；超 1MiB→capture-failed/旧 false；read EIO→capture-failed/false 不抛；目录→capture-failed/旧 false。
  - `translation-hot-cache.test.ts` **30 条**（新增 2 条）：分别对 mock snapshot 返回 `not-backed-by-disk` 与 `capture-failed` 验证 ready outcome 不保存，first-batch 重新 `loadCachedPaperBrief` 走正常路径（load 2 次、prepare 1 次、正常出译文）；原 5 条收窄/冷却/篡改/删除仍通过。
- **本轮实跑**：`translation-brief-snapshot.test.ts + translation-hot-cache.test.ts + translation-brief-fast-cache.test.ts + legacy-exit.test.ts` → **4 files / 41 passed**（`.tmp/review-wave9brief/followup-tests.log`）；`npm run typecheck -w @local/research-desk` → **exit 0**。
- **残余/无新 must-fix**：
  - 篡改后 fallback 仍按正常 brief cache 规则接受“文件完整且重算 digest 自洽”的记录；新测试注释已明确“freshness/outcome-staleness，不是防篡改”，威胁模型为本地缓存非恶意。若项目改成不信任本地写者，这是独立于本轮快照的既有缓存信任边界，需对 normal cache/readFast 做认证或强制全文验证；当前不作为 must-fix。
  - lstat→read / isCurrent lstat→read 之间仍有 TOCTOU 小窗口；read 后仍校验长度/上限/SHA-256，非恶意本地写为可接受边界，代码注释已明确“not an authenticity check”；若要防御同用户并发恶意替换，需用 no-follow open/句柄 fstat 读取，本轮不强求。
  - snapshot 路径仍由 hash helper 固定；`isPaperBriefCacheSnapshotCurrent` 导出仍假设收到内部可信 snapshot 对象（不再由外部 RPC 输入）；非阻塞。
- **更新验收建议：可自动验收通过，无 must-fix；先前 should-fix 1/2 resolved。**
