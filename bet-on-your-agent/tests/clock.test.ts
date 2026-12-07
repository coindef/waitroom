/**
 * bet-clock's own rules, without the engine: which `/clock` arguments make a
 * bet, how a time reads, when bets close, how a bet is scored, and the line
 * printed when the turn stops.
 */

import { expect, test } from 'claude-code/testing'

import {
  asClockTime,
  CLOCK_CLOSED_LINE,
  CLOCK_USAGE,
  CLOCK_WINDOW_MS,
  clockAcceptedLine,
  clockRevealLine,
  HIT_FLOOR_MS,
  HIT_SHARE,
  hitWindowMs,
  INTERRUPTED_LINE,
  isClockOpen,
  MAX_CLOCK_MS,
  MIN_CLOCK_MS,
  parseClockBet,
  scoreClockBet,
} from '../hooks/clock'
import { LOG_LEAD, lineBudget } from '../hooks/files'

const SECOND = 1000
const MINUTE = 60 * SECOND

/**
 * Terminal columns as the test counts them, apart from the module's own count:
 * `●`, `✓`, `✗` and `…` as Claude Code draws them (two wide), everything else here one.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('●✓✗…'.includes(char) ? 2 : 1), 0)

test('the screen lines are the ones issue #131 locked', () => {
  expect(CLOCK_USAGE).toBe('/clock <time> · like 45s, 2m or 1m30s · 5s to 60m')
  expect(clockAcceptedLine(2 * MINUTE)).toBe('clock set · 2m · revealed when Claude stops')
  expect(CLOCK_CLOSED_LINE).toBe('bets closed · 20s into the turn')
  expect(INTERRUPTED_LINE).toBe('turn interrupted · no score')
  expect(clockRevealLine({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true })).toBe(
    'clock hit · said 2m · took 1m 41s',
  )
  expect(clockRevealLine({ saidMs: 2 * MINUTE, tookMs: 252 * SECOND, hit: false })).toBe(
    'clock miss · said 2m · took 4m 12s',
  )
})

test('the accepted line names the time as it reads everywhere else', () => {
  expect(clockAcceptedLine(45 * SECOND)).toBe('clock set · 45s · revealed when Claude stops')
  expect(clockAcceptedLine(90 * SECOND)).toBe('clock set · 1m 30s · revealed when Claude stops')
  expect(clockAcceptedLine(60 * MINUTE)).toBe('clock set · 60m · revealed when Claude stops')
})

test('/clock takes one time: seconds, minutes, or minutes and seconds', () => {
  expect(parseClockBet('45s')).toBe(45 * SECOND)
  expect(parseClockBet('2m')).toBe(2 * MINUTE)
  expect(parseClockBet('1m30s')).toBe(90 * SECOND)
  expect(parseClockBet('90s')).toBe(90 * SECOND)
  expect(parseClockBet('3600s')).toBe(60 * MINUTE)
})

test('5s and 60m are the bounds, and both are bets', () => {
  expect(MIN_CLOCK_MS).toBe(5 * SECOND)
  expect(MAX_CLOCK_MS).toBe(60 * MINUTE)
  expect(parseClockBet('5s')).toBe(5 * SECOND)
  expect(parseClockBet('60m')).toBe(60 * MINUTE)
  expect(parseClockBet('59m59s')).toBe(60 * MINUTE - SECOND)
})

test('case does not matter, and spaces around the one time are dropped', () => {
  expect(parseClockBet('45S')).toBe(45 * SECOND)
  expect(parseClockBet('2M')).toBe(2 * MINUTE)
  expect(parseClockBet('1M30S')).toBe(90 * SECOND)
  expect(parseClockBet('  2m\t')).toBe(2 * MINUTE)
})

test('out of range is no bet: 0s, 4s, 61m and 3601s', () => {
  for (const typed of ['0s', '4s', '61m', '3601s', '0m', '0m4s', '60m1s']) expect(parseClockBet(typed)).toBeUndefined()
})

test('a decimal, two tokens, a bare number, extra args or nothing at all is no bet', () => {
  for (const typed of ['1.5m', '', '   ', '1m 30s', '45', '45s 2m', '2m please', '45 s']) {
    expect(parseClockBet(typed)).toBeUndefined()
  }
})

test('any other shape of time is no bet either', () => {
  for (const typed of ['m', 's', 'ms', '1s30m', '1h', '45sec', '2min', '-45s', '+45s', '1,5m', '²m', '45s.', 'm45s']) {
    expect(parseClockBet(typed)).toBeUndefined()
  }
  expect(parseClockBet(undefined)).toBeUndefined()
  expect(parseClockBet(45)).toBeUndefined()
  expect(parseClockBet(['45s'])).toBeUndefined()
})

test('a time reads as 45s, 1m 41s or 12m: whole seconds, never a decimal', () => {
  expect(asClockTime(45 * SECOND)).toBe('45s')
  expect(asClockTime(101 * SECOND)).toBe('1m 41s')
  expect(asClockTime(12 * MINUTE)).toBe('12m')
  expect(asClockTime(5 * SECOND)).toBe('5s')
  expect(asClockTime(59 * SECOND)).toBe('59s')
  expect(asClockTime(0)).toBe('0s')
})

test('exact minutes have no seconds part', () => {
  expect(asClockTime(MINUTE)).toBe('1m')
  expect(asClockTime(2 * MINUTE)).toBe('2m')
  expect(asClockTime(60 * MINUTE)).toBe('60m')
  expect(asClockTime(61 * MINUTE + SECOND)).toBe('61m 1s')
})

test('a time is rounded to the nearest second, so just short of a minute reads as one', () => {
  expect(asClockTime(100_600)).toBe('1m 41s')
  expect(asClockTime(45_400.25)).toBe('45s')
  expect(asClockTime(59_400)).toBe('59s')
  expect(asClockTime(59_600)).toBe('1m')
  expect(asClockTime(119_500)).toBe('2m')
  for (let ms = 0; ms < 2 * 60 * MINUTE; ms += 777.7) expect(asClockTime(ms)).toMatch(/^(\d+s|\d+m|\d+m \d+s)$/)
})

test('bets are open for the first 20s of a turn: at 0s and 19.999s, not at 20s', () => {
  const startedAt = 1_800_000_000_000
  expect(CLOCK_WINDOW_MS).toBe(20 * SECOND)
  expect(isClockOpen(startedAt, startedAt)).toBe(true)
  expect(isClockOpen(startedAt, startedAt + 19_999)).toBe(true)
  expect(isClockOpen(startedAt, startedAt + 20_000)).toBe(false)
  expect(isClockOpen(startedAt, startedAt + 20 * MINUTE)).toBe(false)
  // The window is measured from the turn's own start, at any time of day.
  expect(isClockOpen(0, 19_999)).toBe(true)
  expect(isClockOpen(0, 20_000)).toBe(false)
})

test('a turn whose start was never noted takes no bet once it runs', () => {
  expect(isClockOpen(undefined, 0)).toBe(false)
})

test('a hit is within a quarter of the actual time: took 2m, said 1m 30s to 2m 30s', () => {
  expect(HIT_SHARE).toBe(0.25)
  expect(hitWindowMs(2 * MINUTE)).toBe(30 * SECOND)
  expect(scoreClockBet(90 * SECOND, 2 * MINUTE)).toEqual({ saidMs: 90 * SECOND, tookMs: 2 * MINUTE, hit: true })
  expect(scoreClockBet(150 * SECOND, 2 * MINUTE)).toEqual({ saidMs: 150 * SECOND, tookMs: 2 * MINUTE, hit: true })
  expect(scoreClockBet(2 * MINUTE, 2 * MINUTE).hit).toBe(true)
})

test('one millisecond past a quarter of the actual time is a miss', () => {
  expect(scoreClockBet(89_999, 2 * MINUTE)).toEqual({ saidMs: 89_999, tookMs: 2 * MINUTE, hit: false })
  expect(scoreClockBet(150_001, 2 * MINUTE).hit).toBe(false)
  expect(scoreClockBet(89 * SECOND, 2 * MINUTE).hit).toBe(false)
  expect(scoreClockBet(151 * SECOND, 2 * MINUTE).hit).toBe(false)
})

test('the band is a quarter of the actual time, not of the guess', () => {
  // Said 2m, took 2m 40s: off by 40s, a quarter of 2m 40s. A quarter of the guess is 30s.
  expect(scoreClockBet(2 * MINUTE, 160 * SECOND).hit).toBe(true)
  // Said 2m, took 1m 35s: off by 25s. A quarter of the guess would allow 30s; of 1m 35s, 23.75s.
  expect(scoreClockBet(2 * MINUTE, 95 * SECOND).hit).toBe(false)
})

test('the band is never tighter than 10s: took 20s, said 10s to 30s', () => {
  expect(HIT_FLOOR_MS).toBe(10 * SECOND)
  expect(hitWindowMs(20 * SECOND)).toBe(10 * SECOND)
  expect(scoreClockBet(30 * SECOND, 20 * SECOND)).toEqual({ saidMs: 30 * SECOND, tookMs: 20 * SECOND, hit: true })
  expect(scoreClockBet(10 * SECOND, 20 * SECOND).hit).toBe(true)
  // Off by 6s: past a quarter of 20s (5s), inside the 10s floor.
  expect(scoreClockBet(26 * SECOND, 20 * SECOND).hit).toBe(true)
  expect(scoreClockBet(14 * SECOND, 20 * SECOND).hit).toBe(true)
})

test('one millisecond past the 10s floor is a miss', () => {
  expect(scoreClockBet(30_001, 20 * SECOND)).toEqual({ saidMs: 30_001, tookMs: 20 * SECOND, hit: false })
  expect(scoreClockBet(9_999, 20 * SECOND).hit).toBe(false)
  expect(scoreClockBet(31 * SECOND, 20 * SECOND).hit).toBe(false)
  expect(scoreClockBet(9 * SECOND, 20 * SECOND).hit).toBe(false)
})

test('the floor holds up to 40s, where a quarter takes over', () => {
  expect(hitWindowMs(0)).toBe(10 * SECOND)
  expect(hitWindowMs(39_999)).toBe(10 * SECOND)
  expect(hitWindowMs(40 * SECOND)).toBe(10 * SECOND)
  expect(hitWindowMs(40_004)).toBe(10_001)
  expect(hitWindowMs(44 * SECOND)).toBe(11 * SECOND)
  expect(hitWindowMs(60 * MINUTE)).toBe(15 * MINUTE)
})

test('the stop line fits 80 columns with its lead, for short times and long ones', () => {
  const lines = [
    clockRevealLine({ saidMs: 5 * SECOND, tookMs: 0, hit: false }, 80),
    clockRevealLine({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true }, 80),
    clockRevealLine({ saidMs: 60 * MINUTE, tookMs: 60 * MINUTE, hit: true }, 80),
    clockRevealLine({ saidMs: 60 * MINUTE - SECOND, tookMs: 10 * 60 * MINUTE + 59 * SECOND, hit: false }, 80),
    // Far past any real turn, and still whole minutes and seconds on one line.
    clockRevealLine({ saidMs: 60 * MINUTE - SECOND, tookMs: Number.MAX_SAFE_INTEGER, hit: false }, 80),
  ]
  expect(lines).toEqual([
    'clock miss · said 5s · took 0s',
    'clock hit · said 2m · took 1m 41s',
    'clock hit · said 60m · took 60m',
    'clock miss · said 59m 59s · took 600m 59s',
    'clock miss · said 59m 59s · took 150119987579m 1s',
  ])
  for (const line of lines) expect(cols(LOG_LEAD + line) <= lineBudget(80)).toBe(true)
})

test('the stop line fits the width when none was seen: 76 columns, lead included', () => {
  const line = clockRevealLine({ saidMs: 60 * MINUTE - SECOND, tookMs: Number.MAX_SAFE_INTEGER, hit: false })
  expect(line).toBe('clock miss · said 59m 59s · took 150119987579m 1s')
  expect(cols(LOG_LEAD + line) <= lineBudget()).toBe(true)
})

test('in a narrow terminal the stop line is cut to the width, an ellipsis last', () => {
  // 48 columns: 44 usable, 22 of them the lead. The cut keeps one column spare.
  const line = clockRevealLine({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true }, 48)
  expect(line).toBe('clock hit · said 2m…')
  expect(cols(LOG_LEAD + line)).toBe(lineBudget(48) - 1)
  for (let columns = 30; columns < 80; columns++) {
    const cut = clockRevealLine({ saidMs: 59 * MINUTE + 59 * SECOND, tookMs: 252 * SECOND, hit: false }, columns)
    expect(cols(LOG_LEAD + cut) <= lineBudget(columns)).toBe(true)
    expect(cut.startsWith('c')).toBe(true)
    expect(cut.includes(' …')).toBe(false)
  }
})
