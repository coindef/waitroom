/**
 * bet-clock: bet on how long Claude takes this turn (#131).
 *
 * The rules alone, with no engine: which `/clock` arguments make a bet, how
 * a time reads, when bets close, how a bet is scored, and the line the turn's
 * end prints. register.tsx wires them to the command and the turn's record.
 */

import type { ClockBet } from '../types'
import { columnsOf, cutTo, DEFAULT_COLUMNS, lineBudget, LOG_LEAD } from './files'

/** The shortest time a bet names. */
export const MIN_CLOCK_MS = 5 * 1000

/** The longest time a bet names. */
export const MAX_CLOCK_MS = 60 * 60 * 1000

/** How long into a turn, from its start, `/clock` takes a bet. */
export const CLOCK_WINDOW_MS = 20 * 1000

/** A hit is within this share of the time the turn took... */
export const HIT_SHARE = 0.25

/** ...or within this much, when that is wider. */
export const HIT_FLOOR_MS = 10 * 1000

/** `45s`, `1m 41s`, or `12m` on the minute: rounded to whole seconds, never a decimal. */
export const asClockTime = (ms: number): string => {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60

  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`
}

export const CLOCK_USAGE = `/clock <time> · like 45s, 2m or 1m30s · ${asClockTime(MIN_CLOCK_MS)} to ${asClockTime(MAX_CLOCK_MS)}`

export const CLOCK_CLOSED_LINE = `bets closed · ${asClockTime(CLOCK_WINDOW_MS)} into the turn`

export const INTERRUPTED_LINE = 'turn interrupted · no score'

export const clockAcceptedLine = (saidMs: number): string =>
  `clock set · ${asClockTime(saidMs)} · revealed when Claude stops`

/** One time, either case: `45s`, `2m` or `1m30s`. */
const TIME = /^(?:(\d+)m)?(?:(\d+)s)?$/i

/**
 * The time a `/clock` names, in milliseconds, or undefined for the usage
 * line: anything but one whole number of seconds, of minutes, or minutes
 * then seconds, from 5s to 60m.
 */
export const parseClockBet = (args: unknown): number | undefined => {
  if (typeof args !== 'string') return undefined
  const [, minutes, seconds] = TIME.exec(args.trim()) ?? []
  if (minutes === undefined && seconds === undefined) return undefined
  const ms = (Number(minutes ?? 0) * 60 + Number(seconds ?? 0)) * 1000

  return ms >= MIN_CLOCK_MS && ms <= MAX_CLOCK_MS ? ms : undefined
}

/**
 * Whether `/clock` still takes a bet at `now`, in a turn that started at
 * `startedAt`: the first 20s only. 19.999s in is in time and 20s in is late,
 * the same edge as the duration bonus, where a turn of 30s is not `<30s`.
 * A turn whose start was never noted takes none.
 */
export const isClockOpen = (startedAt: number | undefined, now: number): boolean =>
  startedAt !== undefined && now - startedAt < CLOCK_WINDOW_MS

/** How far off a bet can be and still hit: a quarter of the time the turn took, never under 10s. */
export const hitWindowMs = (tookMs: number): number => Math.max(HIT_SHARE * tookMs, HIT_FLOOR_MS)

/** The bet against the time the turn took. Right on the edge of the band is a hit. */
export const scoreClockBet = (saidMs: number, tookMs: number): ClockBet => ({
  saidMs,
  tookMs,
  hit: Math.abs(saidMs - tookMs) <= hitWindowMs(tookMs),
})

/**
 * The line printed when the turn stops, fitted to `lineBudget(columns)` with
 * its lead, as the `/files` reveal is. At 80 columns it fits whole for any
 * time. A narrower terminal cuts it with an ellipsis, one column to spare.
 */
export const clockRevealLine = (bet: ClockBet, columns: number = DEFAULT_COLUMNS): string => {
  const line = `clock ${bet.hit ? 'hit' : 'miss'} · said ${asClockTime(bet.saidMs)} · took ${asClockTime(bet.tookMs)}`
  const room = lineBudget(columns) - columnsOf(LOG_LEAD)

  return columnsOf(line) <= room ? line : cutTo(line, Math.max(1, room - 1))
}
