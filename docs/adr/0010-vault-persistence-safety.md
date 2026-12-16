# ADR-0010：Vault 持久化安全（坏 YAML 拒写、写前备份、原子发布与单源方向）

- 日期：2026-12-16
- 状态：已接受（Accepted）
- 相关：`00-总规划.md` §3、`docs/11-论文库与导入重设计.md`、`docs/16-可信AI与数据安全改进.md`
- 承接：ADR-0007（Obsidian vault 作为数据层/真相源）
- 源码：`packages/research-desk/src/host/vault/note.ts`、`publish.ts`、`highlight.ts`、`summary.ts`、`reader.ts`、`context.ts`、`config.ts`、`host/index.ts`、`host/rpc.ts`、`shared/errors.ts`
- 测试：`tests/unit/vault-note.test.ts`、`vault-publish.test.ts`、`vault-highlight.test.ts`、`vault-reader.test.ts`、`vault-safety.test.ts`、`tests/unit/rpc.test.ts`

## 背景

Obsidian vault 是用户长期保存的 Markdown + PDF，插件只是共同编辑者之一（用户、Obsidian、其他同步工具都可能同时改同一笔记）。2026-12-16 审查在旧实现中发现以下数据安全缺口：

1. **坏 YAML 被静默「修好」成空对象**：旧 `parseNote` 对损坏/缺失 frontmatter 返回 `{}`，`applyNotePatch` 以此重建 frontmatter，只写本次 patch；翻页静默写 `last_page`、保存标签状态、高亮、摘要都会触发，导致 `id/title/authors/...` 丢失，库列表里论文直接消失。
2. **无写前备份与并发覆盖**：笔记被全量重写但无备份；`addHighlight/removeHighlight` 在 `updateNoteFile` 外先读旧列表再写回，并发新增或用户手改 `## 高亮` 会被旧列表覆盖；重试路径 mtime 校验不严；没有系统的恢复材料。
3. **发布非原子且失败不可恢复**：旧发布先 `existsSync` 再 `writeFileSync`，PDF 复制也可能半途失败；`ingestAndPublish` 在发布抛错时只写 diag 仍返回 `created`；重试时 sha1/DOI 命中 duplicate 直接 return 不再补发布，库列表只读 vault，论文可能永久「消失」；已有 note 时跳过却可能报 created 或不补缺失 PDF。
4. **路径信任过宽**：RPC 只校验 `id` 是非空字符串，`id` 直拼路径；`resolveVaultPdf` 信任 frontmatter `pdf_path` 的绝对/`../` 路径，`pdfChunk` 可据此读任意文件；路径穿越可能读写/泄露 vault 外内容（利用取决于 RPC 鉴权，但应在本地边界杜绝）。
5. **单源方向未完成**：库列表/笔记/高亮/摘要/阅读都以 vault 为准，但入库仍先写旧 `LibraryStore`（元数据、去重、id 分配、上传/笔记历史服务等），存在「旧库有、vault 无」的双真相风险。本轮不一次性推翻存量，而是先让 vault 发布可靠、可修复、可恢复，并明确迁移方向。

## 决策

### 1. 坏或缺失 frontmatter 一律拒写（fail-closed）

- `parseNote(content)` 保留宽容读取（用户手改的坏笔记不应让工具崩溃），但区分三种状态：健康 mapping / `missingFrontmatter`（文件不以 YAML frontmatter 块开头，或开了围栏却没有独立闭合行）/ `invalidFrontmatter`（YAML 解析失败、未闭合、或解析结果不是普通对象映射，如数组/标量/空值）。空 YAML 解析为 null 等非 mapping 视为损坏。
- `applyNotePatch(content, patch)` 在修改任何内容之前检查：若 `missingFrontmatter` 或 `invalidFrontmatter === true`，抛出结构化 `appError('ERR_NOTE_CORRUPT', ..., hint)`；提示用户修复笔记开头的 YAML 或从 `Research/.research-desk/backups/notes/` 恢复。**原文件字节不动**：不写临时文件、不产生备份、不创建备份目录。
- `writeNoteAtomic`/`updateNoteFile` 的所有写路径（翻页 `last_page`、`note.meta.set`、高亮增删、摘要保存、标签/状态）都经过 `applyNotePatch`，因此统一受保护；只读路径（扫描库、读摘要、`vaultReader`）仍容忍坏 YAML，扫描跳过损坏/无 frontmatter 的笔记而不是把它当作有效条目或抛错。
- 合并策略不变：`applyNotePatch` 保留现有所有 frontmatter 字段（含用户自定义键）与正文所有非约定区块，只用 `patch.frontmatter` 中显式且非 `undefined` 的键覆盖；`## 摘要`、`## 高亮`、`## AI 摘录` 三个约定区块由 `replaceSection` 替换/追加，其他内容原样保留。

### 2. 写前自动备份 + 有界保留

- 每个会真正改写已有文件的 `writeNoteAtomic`（以及由它承载的 `updateNoteFile`）在替换前把**旧文件的精确字节**复制到备份目录：
  - 契约路径 `<vault>/Research/Papers/<id>/<id>.md` → `<vault>/Research/.research-desk/backups/notes/<id>/<timestamp>-<randomHex>.md`（`noteBackupDir` 依据路径结构判断；测试/旧路径等非契约位置退回 `<noteDir>/.research-desk/backups/notes/<id>/`）；
  - 文件名使用严格递增的时间戳 + 随机后缀，`flag: 'wx'` 独占写入，旧字节写入失败时该次覆盖不会发生（备份失败即拒绝写）；
  - 每篇笔记保留最近 `NOTE_BACKUP_RETENTION = 10` 份备份，超出按时间戳新→旧裁剪，裁剪失败尽力而为，不影响已落盘的新备份与本次保存。
- 新建文件不备份；内容无变化的幂等保存（相同 patch 或函数 patch 返回 `null`）不写文件、不产生备份；`updateNoteFile` 重试时若尚未真正覆盖不会重复备份。`last_page` 这类高频字段每次实际变化也会备份并在 10 份上限内轮换，因此自动备份是**短周期恢复点**，不能替代 `npm run backup:vault` 的整库手动快照。
- 恢复方式：从备份目录找对应时间戳文件（或从整库备份的 `Research/`）复制回原 `.md`，再在 Obsidian 确认；当前没有自动恢复 UI/命令。

### 3. 原子写、最新内容合并与并发保护

- `writeNoteAtomic(file, content, options)`：先校验可选 `expectedContent`（比较磁盘当前原文与预期快照， 不一致抛内部冲突信号），已有文件先写备份并再次核验 `expectedContent`；然后在同目录写唯一临时文件 `*.tmp-<pid>-<time>-<rand>`，用 `renameSync` 覆盖目标；Windows 上对 `EPERM/EACCES/EBUSY` 短暂锁最多尝试 5 次（递增等待）；失败清理临时文件并抛出，绝不覆盖目标。重命名成功才视为写入完成。
- `updateNoteFile(file, patchOrResolver)`：最多 `NOTE_UPDATE_MAX_ATTEMPTS = 5` 轮。每轮读 `statSignature`（mtime/ctime/size/ino）与完整原文并确认读取期间未变化；若 patch 是函数（`NotePatchResolver`），**基于每次最新读到的 content 重新计算**，计算后再校验原文/stat 未变；`applyNotePatch` 生成 next；写前再次确认；`next === content` 直接返回不写；用 `writeNoteAtomic(..., { expectedContent: content })` 做最终 CAS，冲突则下一轮重读。持续被外部修改时放弃并抛结构化 `ERR_INTERNAL`，提示本次未写入任何内容，不覆盖别人的修改。
- 高亮写路径统一改为函数 patch：`addHighlight`/`removeHighlight` 在 `updateNoteFile` 的回调里**从最新内容重新解析 `## 高亮`**、判断是否同选区已存在/是否实际有变化，再渲染新列表；不再用 `updateNoteFile` 之外的旧列表计算；返回最新条目列表。幂等添加/删除不存在 ID 返回 `null`（无写、无备份）。摘要、标签/状态同理走 `updateNoteFile`。
- 相关缓存安全（同轮加固）：`prepareContext` 对同一 `(vaultRoot, id)` 的并发预读做 in-flight 合并（`prepareTasks`），缓存键同时要求 `pdfMtimeMs + parserVersion + title + authors` 一致，失效后重解析；上下文 JSON 缓存改为同目录临时文件 + rename，失败清理临时文件，避免写坏半截缓存。翻译页缓存等其余路径不在本轮改造范围。

### 4. 发布契约：vault 成功才算成功，失败可重试补发

- `publishImportedPaper(vaultRoot, record, sourcePdfPath)` 的安全契约写入模块注释与实现：
  1. **必须有真实源 PDF**：`sourcePdfPath` 或作为兜底的 `record.pdfPath` 必须是当前存在的**绝对路径普通文件**（`existingAbsoluteFile` 用 `statSync().isFile()`）；相对路径不再按进程 cwd 解析。都不可用则抛 `ERR_FILE_MISSING`，不写笔记、不写半成品 PDF。先 `ensureVaultLayout` 仅保证目录存在。
  2. **PDF 原子复制**：`syncVaultPdf` 检查目标；同大小目标视为已就绪跳过；不同大小则 `atomicCopyFile` 在同目录写 `.…tmp-…` 再 `renameReplacing` 覆盖，失败 `finally` 清理临时文件，目标从不被写成截断文件；目标被目录等非文件占用时报 `ERR_VAULT_PUBLISH`。
  3. **已有笔记永不覆盖**：目标 note 存在（且是普通文件）时不再写 note；若 PDF 缺失/大小不同则补齐 PDF，返回 `{created: false, message: '笔记已存在，已补齐 PDF' | '笔记已存在，跳过'}`；目标被非文件占用时报错。
  4. **新笔记原子写**：先确保 PDF 落盘，再用 `writeNoteAtomic` 写渲染后的 schema 2 笔记；PDF 已落盘但 note 写失败时抛错，重试同一 PDF 会发现 PDF 同大小跳过复制、只补缺失的 note，从而恢复。
  5. 成功返回保证 note 与 PDF 均已在磁盘（`created: true` 表示新建了 note；`created: false` 表示已有 note 未被覆盖）。I/O 异常包装为 `ERR_VAULT_PUBLISH`（保留已有结构化 AppError 如 `ERR_FILE_MISSING`/`ERR_VALIDATION`），诊断中记录 `vault-publish` / `vault-publish-failed`。
- `host/index.ts` 的 `ingestAndPublish`：
  - 入库与发布串行化（`importChain` promise 链，前一任务失败也继续下一任务），避免同 PDF 并发上传竞争同 id/覆盖。
  - 仅当 `publishImportedPaper` 成功返回后才对外报告 `created`；发布失败时不再写 diag 后返回 `created`，而是抛出结构化错误（优先保留 AppError；否则 `ERR_VAULT_PUBLISH`，消息说明论文已入库但发布到 Obsidian 失败）。用户重试导入同一文件即可补发布（入库去重返回 duplicate 后仍调用发布）。
  - `duplicate` 记录也执行发布：若这次补写成功创建了原本缺失的 note，则以 `status: 'created'` 返回（对用户而言论文首次出现在库中；旧记录已在库时返回 duplicate）；若 note 已存在但补了缺失 PDF，返回 duplicate（`created:false`）并保留修复结果。由此修复旧版本「发布失败 → 重试命中 duplicate 直接 return → 论文永久不可见」的死结。
  - 上传导入 `uploadFinish` 在 ingest+publish 尝试结束后清理临时上传文件；`importFolder` 按文件名排序逐个处理，单文件发布失败记为该文件 `status:'error'` 与错误信息，不中断其余文件。
- 自愈 `ensureVaultPdf` 同样要求绝对存在的候选源，目标通过 `pdfFilePath` 校验 id 后限定在 `<vault>/Research/Papers/<id>/<id>.pdf`；采用原子复制，目标已存在直接返回，无候选返回 undefined，不创建半成品；该路径用于旧数据缺 PDF 时自动补齐（打开/预读/问 AI/摘要前）。

### 5. 路径边界：id 白名单与 `pdf_path` 限于 Research 内

- `host/vault/config.ts`：`isSafePaperId` / `assertSafePaperId` 要求 ASCII 字母数字开头，后续仅 ASCII 字母数字、`_`、`-`、`.`，长度 ≤160，从不含 `..`/路径分隔符/盘符/空格/控制字符；`noteFilePath`/`pdfFilePath` 在拼路径前调用它，非法 id 抛结构化 `ERR_VALIDATION` 且不访问文件。`vaultReader.has/info` 对非法 id 在只读探针中返回 `false/undefined`，`open/page/pdfChunk` 抛 `ERR_VALIDATION`。
- `host/rpc.ts`：全局在任何 `switch` 之前检查字符串 `id` 是否满足 `SAFE_PAPER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/`，并新增 `requirePaperId`（`chat.ask`/`chat.start` 等使用），路径穿越形态的 id 在到达 gateway 之前即被拒绝；`highlight.add`/`translate.page` 等继续要求正整数页码/合法 span。`vault.set` 仍是用户显式配置任意目录的入口（写入的是 settings，不是论文 id）。
- `host/vault/reader.ts` 的 `resolveVaultPdf` 把 frontmatter `pdf_path` 当作不可信用户数据：
  - `pdf_path` 非字符串/空/含 NUL 忽略，回退约定路径；
  - 相对路径按 vaultRoot 解析、绝对路径直接规范化，结果必须严格位于 `<vault>/Research/` 之下（`path.relative` 不为空、不以 `..` 开头、非绝对；防止 `ResearchEvil` 这类同前缀目录混过）；
  - 再以 `realpathSync` 解析真实路径，要求真实路径同样严格位于真实 `Research/` 根内（防符号链接逃逸）、目标是普通文件；任一失败/不存在/损坏 YAML 都回退到约定 `<vault>/Research/Papers/<id>/<id>.pdf`；
  - `open`/`page`/`pdfChunk`/`loadParsed` 只从解析后的 PDF 读取；但约定 PDF 缺失时明确报 `ERR_FILE_MISSING`，而不是尝试读取外部路径。
- 注意：仓库内没有 RPC 鉴权层（依赖 DSH 宿主通道边界）；本 ADR 的 id/pdf_path 约束是纵深防御，不把「能访问本机 localhost RPC」的威胁模型当作已认证。

### 6. 单源方向（未完成，明确下一步）

- **目标不变**：Obsidian vault 是用户可见数据的唯一真相源；库列表、笔记、高亮、摘要、阅读与问答均以 vault 为准；旧 `Documents/ResearchDesk` 只作为历史兼容与迁移来源。
- **本轮做到**：对外 `created` 以 vault 发布成功为准；duplicate 可补发布；旧库记录缺 vault note/PDF 时经重试导入或 `ensureVaultPdf` 自愈；vault 写入可恢复（备份 + 原子 + 拒写坏 YAML）；读路径只认 `Research/` 内 PDF。
- **尚未迁移**：`ingestPdfFile` 仍先写旧 `LibraryStore`（DOI/sha1 去重、id 分配、元数据抓取与复制 PDF），`paper.updateMeta`、部分 `library.*`/笔记服务仍读旧库，上传临时区与旧库 fallback 仍存在于 `dataRoot`；去重与 `uniqueId` 不扫 vault。因此「完全单源」尚未达成，本轮不删除旧库，避免破坏存量；下一步把去重/id 分配/元数据处理收回 vault 投影或显式迁移管线，再下线旧写路径。

## 备选方案与否决理由

| 方案 | 否决理由 |
|---|---|
| 坏 YAML 时尽力保留可解析的部分字段或自动重写 frontmatter | 自动猜测会静默改写用户内容，且无法知道丢失的标题/ID 是什么；fail-closed + 明确错误 + 备份恢复更安全 |
| 只在应用层限制并发，不用 CAS/stat 校验 | Obsidian 与同步盘是外部写者，插件无法持锁；必须逐次重读、CAS 与显式冲突放弃 |
| 直接整文件原子 rename 覆盖，不备份 | Windows/Obsidian 占用时可能失败或覆盖用户手改；备份成本低且保留 10 份，收益明确 |
| 发布失败返回 created，稍后人工处理 | 库只读 vault，用户看不到论文也收不到重试提示；失败必须让调用方知道并可重试补发 |
| 已有 note 时所有重复导入直接跳过 | 旧版本失败留下的「有 note 无 PDF」或「有记录无 note」必须能修复；补 PDF/补 note 是幂等自愈 |
| 把 `pdf_path` 限制为只能约定路径、不允许用户自定义 | 设计允许用户外置/自定义 PDF 位置；在 `Research/` 内允许合法自定义并做 realpath 校验兼顾灵活性与安全 |
| 本轮直接删除 `LibraryStore` 实现 vault 单源 | 旧库还承担入库去重、元数据抓取与迁移来源；一次性推翻回归面大且可能丢存量，先收紧合同再逐步迁移 |

## 后果

**正面**

- 坏/缺 frontmatter 的笔记不会被翻页、保存标签、高亮或摘要悄悄写坏；错误有稳定错误码 `ERR_NOTE_CORRUPT` 和可操作提示。
- 每次实际覆盖都有最近 10 份旧字节可回退；写入失败（备份失败、临时文件失败、持续外部修改）不会破坏原文件；并发手改 `## 高亮` 不再被陈旧列表覆盖。
- 发布失败不再假装成功；重试/重复导入能补齐缺失 note 或 PDF；PDF/笔记都不会以半成品形态出现在 Obsidian 中；导入串行化消除同文件并发竞争。
- 恶意/错误的 `id` 与 `pdf_path` 无法让插件读写出 `Research/`；符号链接逃逸被 realpath 校验挡住；已有坏 YAML 的论文仍可只读列出/打开（不写）。

**负面 / 风险**

- 自动备份按每次实际写入生成，翻页等高频操作会让备份目录持续轮换；只保留最近 10 份，长期恢复点仍需定期 `npm run backup:vault`；备份不含 PDF/翻译缓存；没有自动恢复 UI/演练，恢复需手动复制文件。
- 写入在 Windows 上遇到持续占用（杀毒/同步/Obsidian 持锁）会在重试后失败；`ERR_NOTE_CORRUPT` 需要用户手修 YAML 或找备份，对不熟悉 YAML 的用户有门槛。
- 发布仍是「旧库入库 + vault 发布」两段，若旧库入库成功而 vault 永久不可写，库视图（vault）看不到记录但旧库有记录；可重试但尚未实现后台自动重试队列/失败列表。
- 同大小 PDF 被视为已就绪可能漏掉内容不同但字节数相同的替换；完整单源迁移、上传失败清理、旧库下线等仍是后续工作。
- 并发冲突最坏情况会放弃本次保存并报 `ERR_INTERNAL`，需要用户重试；不会合并两个同时进行的语义改动（仍以最后成功 CAS 者为准，不自动三方合并）。

## 验收与测试证据

以最终的 `npm run check` / `npm test` 结果为准（详见 `docs/16-可信AI与数据安全改进.md` 证据表）。本轮新增/更新的离线失败注入用例包括：

- `vault-note.test.ts`：缺失/损坏 YAML 拒写且字节不变、不建备份/临时文件；翻页式 patch 不重写坏笔记；写前备份精确旧字节与幂等；仅保留最近 10 份；备份不可写时不覆盖笔记；`writeNoteAtomic` 备份既有文件、不备份新文件；函数 patch 在外部并发修改后重取最新内容不丢改动；持续被改时抛结构化错误不覆盖；无变化函数 patch 不写不备份。
- `vault-publish.test.ts`：源 PDF 缺失抛 `ERR_FILE_MISSING` 且不留半发布；相对源路径拒绝（即使 cwd 有同名文件）；绝对 `record.pdfPath` 兜底；已有 note 不覆盖但补缺失 PDF 并报 `created:false`；不同大小 PDF 原子替换/同大小跳过；PDF 已落盘但 note 未写时重试恢复；note 或 PDF 目标被目录占用时干净失败可恢复；`ensureVaultPdf` 原子幂等、无候选不创建、拒绝相对候选、非法 id 拒绝不越界。
- `vault-highlight.test.ts`：高亮写入基于最新磁盘内容并保留手写条目；并发外部保存时合并到最新内容；幂等 add/无效 remove 不写不备份；删除旧高亮前有备份并返回最新列表。
- `vault-reader.test.ts`：`pdf_path` 的 `../`/绝对越界/同前缀兄弟目录/符号链接逃逸均被忽略并回退约定 PDF；`Research/` 内合法相对/绝对路径可用；非法 id 的 `has/info/open/page/pdfChunk` 行为；坏 YAML 只读路径容忍并回退。
- `vault-safety.test.ts`：id 白名单（合法项目形态、路径穿越/盘符/控制字符/超长等非法形态）；`noteFilePath/pdfFilePath` 只落在 `Papers/<id>/`；损坏/缺 frontmatter 的笔记在只读扫描中被跳过不抛错；损坏笔记写回抛 `ERR_NOTE_CORRUPT` 且字节保持。
- `rpc.test.ts`：路径形态 `id` 在进入 gateway 前被拒绝；`parseChatQuestion`/`chat.start` 透传；导入恢复相关（若由其他测试文件覆盖，见最终结果）。
- `import-recovery.test.ts`（1 条，`a38dfc4`）：网关层全链路——发布失败报错不返回 created → 重试同一 PDF 补发布成功 → 再次导入为重复不覆盖。
- 最终汇总（2026-12-16，`b4b8453` 之后）：`npm run check` 全通过（typecheck + biome + vitest），Vitest 44 个测试文件通过 / 1 个跳过，462 通过 / 2 跳过；`npm run build` 通过。按文件的相关用例数见 docs/16 §4.2。
- 未在本轮自动测试中覆盖：真实 Windows 下 Obsidian 持锁时 rename 的用户级恢复演练、由 `npm run backup:vault` 产物完整还原的演练、多进程同时写同一笔记的压力测试；这些属于后续手工验收/加固项。
