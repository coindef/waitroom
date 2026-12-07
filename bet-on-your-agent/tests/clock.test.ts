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
  HIT_FLOOR_SECONDS,
  HIT_SHARE,
  hitWindowSeconds,
  INTERRUPTED_LINE,
  isClockOpen,
  isClockVoided,
  MAX_CLOCK_MS,
  MIN_CLOCK_MS,
  parseClockBet,
  scoreClockBet,
  secondsOf,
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

test('minutes then seconds takes 1s to 59s past a minute or more', () => {
  expect(parseClockBet('1m1s')).toBe(61 * SECOND)
  expect(parseClockBet('1m59s')).toBe(119 * SECOND)
  expect(parseClockBet('59m59s')).toBe(60 * MINUTE - SECOND)
})

test('2m60s is no bet: sixty seconds is the next minute, written 3m', () => {
  expect(parseClockBet('2m60s')).toBeUndefined()
  expect(parseClockBet('1m60s')).toBeUndefined()
  expect(parseClockBet('3m')).toBe(3 * MINUTE)
})

test('1m90s is no bet: the seconds stop at 59, so it is written 2m30s', () => {
  expect(parseClockBet('1m90s')).toBeUndefined()
  expect(parseClockBet('2m30s')).toBe(150 * SECOND)
})

test('2m0s is no bet: on the minute it is written 2m', () => {
  expect(parseClockBet('2m0s')).toBeUndefined()
  expect(parseClockBet('2m00s')).toBeUndefined()
  expect(parseClockBet('60m0s')).toBeUndefined()
  expect(parseClockBet('2m')).toBe(2 * MINUTE)
})

test('0m5s is no bet: with no minutes it is written 5s', () => {
  expect(parseClockBet('0m5s')).toBeUndefined()
  expect(parseClockBet('0m45s')).toBeUndefined()
  expect(parseClockBet('5s')).toBe(5 * SECOND)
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
  expect(hitWindowSeconds(120)).toBe(30)
  expect(scoreClockBet(90 * SECOND, 2 * MINUTE)).toEqual({ saidMs: 90 * SECOND, tookMs: 2 * MINUTE, hit: true })
  expect(scoreClockBet(150 * SECOND, 2 * MINUTE)).toEqual({ saidMs: 150 * SECOND, tookMs: 2 * MINUTE, hit: true })
  expect(scoreClockBet(2 * MINUTE, 2 * MINUTE).hit).toBe(true)
})

test('one second past a quarter of the actual time is a miss, and one millisecond is not', () => {
  // 89.999s reads 1m 30s and 150.001s reads 2m 30s: right on the edge, as the line shows them.
  expect(scoreClockBet(89_999, 2 * MINUTE)).toEqual({ saidMs: 89_999, tookMs: 2 * MINUTE, hit: true })
  expect(scoreClockBet(150_001, 2 * MINUTE).hit).toBe(true)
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
  expect(HIT_FLOOR_SECONDS).toBe(10)
  expect(hitWindowSeconds(20)).toBe(10)
  expect(scoreClockBet(30 * SECOND, 20 * SECOND)).toEqual({ saidMs: 30 * SECOND, tookMs: 20 * SECOND, hit: true })
  expect(scoreClockBet(10 * SECOND, 20 * SECOND).hit).toBe(true)
  // Off by 6s: past a quarter of 20s (5s), inside the 10s floor.
  expect(scoreClockBet(26 * SECOND, 20 * SECOND).hit).toBe(true)
  expect(scoreClockBet(14 * SECOND, 20 * SECOND).hit).toBe(true)
})

test('one second past the 10s floor is a miss, and one millisecond is not', () => {
  // 30.001s reads 30s and 9.999s reads 10s: right on the floor, as the line shows them.
  expect(scoreClockBet(30_001, 20 * SECOND)).toEqual({ saidMs: 30_001, tookMs: 20 * SECOND, hit: true })
  expect(scoreClockBet(9_999, 20 * SECOND).hit).toBe(true)
  expect(scoreClockBet(31 * SECOND, 20 * SECOND).hit).toBe(false)
  expect(scoreClockBet(9 * SECOND, 20 * SECOND).hit).toBe(false)
})

test('the floor holds up to 40s, where a quarter takes over', () => {
  expect(hitWindowSeconds(0)).toBe(10)
  expect(hitWindowSeconds(39)).toBe(10)
  expect(hitWindowSeconds(40)).toBe(10)
  expect(hitWindowSeconds(41)).toBe(10.25)
  expect(hitWindowSeconds(44)).toBe(11)
  expect(hitWindowSeconds(60 * 60)).toBe(15 * 60)
})

test('a bet is scored on the whole seconds the stop line shows: took 34.999s reads 35s, 10s off a 45s bet', () => {
  expect(secondsOf(34_999)).toBe(35)
  const bet = scoreClockBet(45 * SECOND, 34_999)
  // By the milliseconds it was 10.001s off, past the floor. The record keeps them as they were.
  expect(bet).toEqual({ saidMs: 45 * SECOND, tookMs: 34_999, hit: true })
  expect(clockRevealLine(bet)).toBe('clock hit · said 45s · took 35s')
})

test('said 30s at the 10s floor: took 20.499s or 19.5s reads 20s and hits, 19.499s reads 19s and misses', () => {
  // To the nearest second: x.499s rounds down, x.5s up.
  expect(secondsOf(20_499)).toBe(20)
  expect(secondsOf(19_500)).toBe(20)
  expect(secondsOf(19_499)).toBe(19)
  expect(secondsOf(20_500)).toBe(21)
  expect(clockRevealLine(scoreClockBet(30 * SECOND, 20_499))).toBe('clock hit · said 30s · took 20s')
  expect(clockRevealLine(scoreClockBet(30 * SECOND, 19_500))).toBe('clock hit · said 30s · took 20s')
  expect(clockRevealLine(scoreClockBet(30 * SECOND, 19_499))).toBe('clock miss · said 30s · took 19s')
  // 20.5s reads 21s: 9s off.
  expect(clockRevealLine(scoreClockBet(30 * SECOND, 20_500))).toBe('clock hit · said 30s · took 21s')
})

test('said under the time taken, the floor rounds the same way: said 10s, took 20.499s hits and 20.5s misses', () => {
  expect(clockRevealLine(scoreClockBet(10 * SECOND, 20_499))).toBe('clock hit · said 10s · took 20s')
  expect(clockRevealLine(scoreClockBet(10 * SECOND, 20_500))).toBe('clock miss · said 10s · took 21s')
  expect(clockRevealLine(scoreClockBet(10 * SECOND, 19_499))).toBe('clock hit · said 10s · took 19s')
  // The shortest bet: took 15.499s reads 15s, 10s off. 15.5s reads 16s, 11s off.
  expect(clockRevealLine(scoreClockBet(5 * SECOND, 15_499))).toBe('clock hit · said 5s · took 15s')
  expect(clockRevealLine(scoreClockBet(5 * SECOND, 15_500))).toBe('clock miss · said 5s · took 16s')
})

test('past 40s the band is a quarter of the seconds shown, not of the milliseconds', () => {
  // Took 119.5s reads 2m. A quarter is 30s, and 2m 30s is 30s off: on the edge.
  // By the milliseconds it was 30.5s off, past a quarter of 119.5s (29.875s).
  expect(clockRevealLine(scoreClockBet(150 * SECOND, 119_500))).toBe('clock hit · said 2m 30s · took 2m')
  // Took 119.499s reads 1m 59s. A quarter is 29.75s, and 2m 30s is 31s off.
  expect(clockRevealLine(scoreClockBet(150 * SECOND, 119_499))).toBe('clock miss · said 2m 30s · took 1m 59s')
  // Said under it: took 120.499s reads 2m, and 1m 30s is 30s off, a quarter of 2m.
  // By the milliseconds it was 30.499s off, past a quarter of 120.499s (about 30.12s).
  expect(clockRevealLine(scoreClockBet(90 * SECOND, 120_499))).toBe('clock hit · said 1m 30s · took 2m')
  // Took 120.5s reads 2m 1s. A quarter is 30.25s, and 1m 30s is 31s off.
  expect(clockRevealLine(scoreClockBet(90 * SECOND, 120_500))).toBe('clock miss · said 1m 30s · took 2m 1s')
})

test('the verdict always agrees with the times on the stop line, whatever the milliseconds under them', () => {
  // Read back off the line, in whole seconds: a quarter of the time taken, never under 10s, the edge a hit.
  const secondsIn = (time = ''): number => {
    const [, minutes = '0', seconds = '0'] = /^(?:(\d+)m)? ?(?:(\d+)s)?$/.exec(time) ?? []

    return Number(minutes) * 60 + Number(seconds)
  }
  for (const saidMs of [5 * SECOND, 30 * SECOND, 45 * SECOND, 90 * SECOND, 2 * MINUTE, 150 * SECOND]) {
    for (let second = 0; second <= 4 * 60; second++) {
      for (const tookMs of [0, 1, 499, 500, 501, 999].map(ms => second * SECOND + ms)) {
        const line = clockRevealLine(scoreClockBet(saidMs, tookMs))
        const [, verdict, said, took] = /^clock (hit|miss) · said (.+) · took (.+)$/.exec(line) ?? []
        const off = Math.abs(secondsIn(said) - secondsIn(took))
        expect(verdict).toBe(off <= Math.max(secondsIn(took) / 4, 10) ? 'hit' : 'miss')
      }
    }
  }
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

test('a user interrupt or an API error voids the clock bet; a 0s answered turn does not', () => {
  expect(isClockVoided({ isAborted: true, reason: 'aborted' })).toBe(true)
  expect(isClockVoided({ isAborted: false, reason: 'error' })).toBe(true)
  expect(isClockVoided({ isAborted: false, reason: 'answer' })).toBe(false)
  expect(isClockVoided({ isAborted: false, reason: 'refusal' })).toBe(false)
})
