/**
 * Opt-in debug log of hook-event metadata, never of the raw payload.
 *
 * `BET_ON_YOUR_AGENT_HOOK_LOG` must be an absolute path. Unset, empty, `0`,
 * `false`, `off`, and `no` (any case, trimmed) leave it off, as does a
 * relative path, so a value like `false` is never used as a file name.
 * Each line is a whitelist: event name, ISO timestamp, reason, isAborted,
 * durationMs, short error-type fields, and the payload's top-level key
 * names. Answers, transcript paths, cwd, and message content stay out.
 */

/** Stop appending once the file is this size or larger. */
export const HOOK_LOG_MAX_BYTES = 256 * 1024

/** Error-type fields copied when they are a short string or a finite number. */
export const HOOK_LOG_ERROR_KEYS = [
  'error',
  'error_code',
  'errorCode',
  'error_type',
  'errorType',
  'apiError',
  'apiErrorType',
  'apiErrorStatus',
] as const

const HOOK_LOG_OFF = new Set(['', '0', 'false', 'off', 'no'])

/** `0`, `false`, `off`, `no`, or empty, ignoring case and surrounding spaces. */
export const isHookLogOff = (value: string): boolean => HOOK_LOG_OFF.has(value.trim().toLowerCase())

/**
 * The file to write, or `undefined` when the log is off. Only an absolute
 * path (after trim) enables it.
 */
export const hookLogPathOf = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined
  const path = value.trim()
  if (isHookLogOff(path)) return undefined
  if (!path.startsWith('/')) return undefined

  return path
}

const shortErrorValue = (value: unknown): string | number | undefined => {
  if (typeof value === 'string') return value.slice(0, 64)
  if (typeof value === 'number' && Number.isFinite(value)) return value

  return undefined
}

/** One JSON line's fields. `payload` is read, never copied through. */
export const hookLogLine = (
  event: 'turn.complete' | 'classic.StopFailure',
  timestamp: string,
  payload: unknown,
): Record<string, unknown> => {
  const rec =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const line: Record<string, unknown> = {
    event,
    timestamp,
    keys: Object.keys(rec).sort(),
  }
  if (typeof rec.reason === 'string') line.reason = rec.reason.slice(0, 64)
  if (typeof rec.isAborted === 'boolean') line.isAborted = rec.isAborted
  if (typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs)) line.durationMs = rec.durationMs
  for (const key of HOOK_LOG_ERROR_KEYS) {
    const value = shortErrorValue(rec[key])
    if (value !== undefined) line[key] = value
  }

  return line
}

export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength
