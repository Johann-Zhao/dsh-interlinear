/** Structured error codes shared by the Host and Client halves. */
export const ERROR_CODES = [
  'ERR_NOT_FOUND',
  'ERR_NO_TEXT_LAYER',
  'ERR_PARSE_FAILED',
  'ERR_DUPLICATE',
  'ERR_FILE_MISSING',
  'ERR_DOCUMENT_CHANGED',
  'ERR_WRITE_CONFLICT',
  'ERR_SELECTION_STALE',
  'ERR_SELECTION_INVALID',
  'ERR_LEGACY_RPC_DISABLED',
  'ERR_VAULT_PUBLISH',
  'ERR_NOTE_CORRUPT',
  'ERR_MODEL_TIMEOUT',
  'ERR_MODEL_RESPONSE_INVALID',
  'ERR_MODEL_UNAVAILABLE',
  'ERR_MODEL_AUTH',
  'ERR_MODEL_CONFIG',
  'ERR_CLAIM_UNBOUND',
  'ERR_TEXT_TOO_LONG',
  'ERR_VALIDATION',
  'ERR_INTERNAL',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export interface AppError {
  code: ErrorCode
  message: string
  /** What the user should do next; shown in the UI next to the message. */
  hint: string
}

/** Chinese, action-oriented hints (NFR-UX-01: the UI explains the next step). */
export const ERROR_HINTS: Record<ErrorCode, string> = {
  ERR_NOT_FOUND: '找不到对应内容，可能已被移动或删除。',
  ERR_NO_TEXT_LAYER: '这是扫描版或图片型 PDF，暂不支持；请换带文字层的版本。',
  ERR_PARSE_FAILED: '解析失败：已保留元数据，可以先手动阅读 PDF，稍后重试解析。',
  ERR_DUPLICATE: '这篇论文已经在库里了，直接打开已有条目即可。',
  ERR_FILE_MISSING: 'PDF 文件不在此路径，请重新定位文件。',
  ERR_DOCUMENT_CHANGED: '原始 PDF 已变化或与当前阅读版本不一致，请从论文库重新打开该篇后再继续。',
  ERR_WRITE_CONFLICT: '要保存的进度或状态已被其他程序修改，本次没有写入；请先查看最新内容再决定。',
  ERR_SELECTION_STALE: '筛选范围已变化，请刷新论文列表后重新选择。',
  ERR_SELECTION_INVALID: '当前选择已不属于该筛选范围，请刷新后重新选择。',
  ERR_LEGACY_RPC_DISABLED: '旧的全量覆盖入口已停用；请改用按字段增量更新，保留其他程序的修改。',
  ERR_VAULT_PUBLISH: '笔记发布到 Obsidian 失败；重试导入同一文件会补发布，不会丢失已入库的 PDF。',
  ERR_NOTE_CORRUPT:
    '笔记的 YAML frontmatter 损坏，已拒绝自动写入以免覆盖你的内容；请先修复或恢复备份。',
  ERR_MODEL_TIMEOUT: '模型响应超时，请重试；已生成的部分不会重复计费。',
  ERR_MODEL_RESPONSE_INVALID: '模型返回格式不合法，已自动重试一次；仍失败可换个模型再试。',
  ERR_MODEL_UNAVAILABLE: '翻译模型尚不可用；原文保持可读，稍后重试即可。',
  ERR_MODEL_AUTH:
    '模型鉴权失败：请在 Interlinear 顶部填入或更换 DeepSeek API 密钥；密钥仅保存在本机。',
  ERR_MODEL_CONFIG: '模型配置有误；请检查模型、provider 或接口配置后重试。',
  ERR_CLAIM_UNBOUND: '这条结论无法定位到原文，已按规则隐藏。',
  ERR_TEXT_TOO_LONG: '选中内容太长，已按句切分处理。',
  ERR_VALIDATION: '有必填内容未填写或不合法，请检查后重试。',
  ERR_INTERNAL: '内部错误，请重试；若持续出现请把时间点记下来反馈。',
}

export function appError(code: ErrorCode, message: string, hint?: string): AppError {
  return { code, message, hint: hint ?? ERROR_HINTS[code] }
}

export interface RpcFailure {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

/** Normalize any thrown value into the RPC failure envelope. */
export function toFailure(error: unknown): RpcFailure {
  if (isAppError(error)) {
    return {
      ok: false,
      error: { code: error.code, message: error.message, details: { hint: error.hint } },
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code: 'ERR_INTERNAL', message, details: {} } }
}

export function isAppError(value: unknown): value is AppError {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<AppError>
  return (
    typeof candidate.code === 'string' &&
    typeof candidate.message === 'string' &&
    typeof candidate.hint === 'string'
  )
}
