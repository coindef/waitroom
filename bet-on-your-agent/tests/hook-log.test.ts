/**
 * The opt-in hook log: which env values turn it on, and which fields a
 * line may carry. Requires `claude plugin test`.
 */

import { expect, test } from 'claude-code/testing'

import {
  hookLogLine,
  hookLogPathOf,
  HOOK_LOG_MAX_BYTES,
  isHookLogOff,
  utf8Bytes,
} from '../hooks/hook-log'

test('unset, empty, 0, false, off, and no (any case, trimmed) turn the hook log off', () => {
  expect(hookLogPathOf(undefined)).toBeUndefined()
  for (const value of ['', '  ', '0', ' false ', 'FALSE', 'off', 'Off', 'NO', 'no']) {
    expect(isHookLogOff(value)).toBe(true)
    expect(hookLogPathOf(value)).toBeUndefined()
  }
})

test('only an absolute path enables the hook log; a relative path stays off', () => {
  expect(hookLogPathOf('/tmp/hook-events.jsonl')).toBe('/tmp/hook-events.jsonl')
  expect(hookLogPathOf('  /tmp/hook-events.jsonl  ')).toBe('/tmp/hook-events.jsonl')
  expect(hookLogPathOf('hook-events.jsonl')).toBeUndefined()
  expect(hookLogPathOf('./hook-events.jsonl')).toBeUndefined()
  expect(hookLogPathOf('tmp/hook-events.jsonl')).toBeUndefined()
  expect(isHookLogOff('/tmp/hook-events.jsonl')).toBe(false)
})

test('a log line keeps only the whitelist, even when the payload has more', () => {
  const line = hookLogLine('turn.complete', '2026-12-07T04:14:23.597Z', {
    reason: 'error',
    isAborted: false,
    durationMs: 0,
    turnId: 'turn-1',
    answer: 'secret answer text',
    transcript_path: '/tmp/transcript.jsonl',
    cwd: '/repo',
    last_assistant_message: "You've hit your 5-hour limit",
    error: 'rate_limit',
    apiError: 'usage_limit_reached',
    apiErrorStatus: 429,
    apiErrorParams: { plan_limit_line: 'secret' },
  })
  expect(line).toEqual({
    event: 'turn.complete',
    timestamp: '2026-12-07T04:14:23.597Z',
    reason: 'error',
    isAborted: false,
    durationMs: 0,
    error: 'rate_limit',
    apiError: 'usage_limit_reached',
    apiErrorStatus: 429,
    keys: [
      'answer',
      'apiError',
      'apiErrorParams',
      'apiErrorStatus',
      'cwd',
      'durationMs',
      'error',
      'isAborted',
      'last_assistant_message',
      'reason',
      'transcript_path',
      'turnId',
    ].sort(),
  })
  expect(line).not.toHaveProperty('answer')
  expect(line).not.toHaveProperty('transcript_path')
  expect(line).not.toHaveProperty('cwd')
  expect(line).not.toHaveProperty('last_assistant_message')
  expect(line).not.toHaveProperty('turnId')
  expect(line).not.toHaveProperty('apiErrorParams')
})

test('error-type strings are truncated to 64 characters, and details stay out', () => {
  const long = 'e'.repeat(80)
  const line = hookLogLine('classic.StopFailure', '1970-01-01T00:00:00.000Z', {
    hook_event_name: 'StopFailure',
    error: long,
    error_details: 'do not copy this',
    last_assistant_message: 'secret',
    cwd: '/repo',
    transcript_path: '/tmp/t.jsonl',
  })
  expect(line.event).toBe('classic.StopFailure')
  expect(line.error).toBe('e'.repeat(64))
  expect((line.error as string).length).toBe(64)
  expect(line).not.toHaveProperty('error_details')
  expect(line).not.toHaveProperty('last_assistant_message')
  expect(line).not.toHaveProperty('cwd')
  expect(line).not.toHaveProperty('transcript_path')
  expect(line.keys).toEqual(
    ['cwd', 'error', 'error_details', 'hook_event_name', 'last_assistant_message', 'transcript_path'].sort(),
  )
})

test('the append cap is 256 KiB of UTF-8', () => {
  expect(HOOK_LOG_MAX_BYTES).toBe(256 * 1024)
  expect(utf8Bytes('a'.repeat(HOOK_LOG_MAX_BYTES))).toBe(HOOK_LOG_MAX_BYTES)
  expect(utf8Bytes('é')).toBe(2)
})
