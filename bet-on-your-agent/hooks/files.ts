/**
 * bet-files: bet on which files Claude changes this turn (#128).
 *
 * The rules alone, with no engine: which `/files` arguments make a bet, how
 * an edited path becomes a repo path, how a bet is scored, and the line the
 * turn's end prints. register.tsx wires them to the command, the edit tools
 * and the turn's record.
 */

import type { FilesBet } from '../types'

/** A bet names one to this many repo paths. */
export const MAX_PATHS = 3

/** Assumed terminal width when the hook has not seen one. */
export const DEFAULT_COLUMNS = 80

/**
 * Columns Claude Code keeps off the right edge of a transcript line.
 * A reveal that used the full width wrapped until the window was 84
 * columns, 4 past 80; at 82 and 83 only the last mark spilled.
 */
export const WIDTH_MARGIN = 4

/** The width the reveal is fitted to when the terminal is 80 columns. */
export const LINE_COLUMNS = DEFAULT_COLUMNS - WIDTH_MARGIN

/** Usable columns for a reveal: the terminal width minus WIDTH_MARGIN. */
export const lineBudget = (columns: number = DEFAULT_COLUMNS): number =>
  Math.max(1, columns - WIDTH_MARGIN)

/** What the terminal draws ahead of a line this plugin logs. */
export const LOG_LEAD = '● bet-on-your-agent: '

export const USAGE = `/files <path> [path] [path] · up to ${MAX_PATHS} repo paths`

export const CLOSED_LINE = 'bets closed · Claude already started editing'

export const NO_EDITS_LINE = 'Claude changed no files · no score'

export const acceptedLine = (count: number): string =>
  `${count} ${count === 1 ? 'file' : 'files'} on the line · revealed when Claude stops`

/** `.` and `..` resolved, empty segments dropped; undefined when `..` climbs out. */
const segmentsOf = (path: string): string[] | undefined => {
  const kept: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (kept.length === 0) return undefined
      kept.pop()
      continue
    }
    kept.push(part)
  }

  return kept
}

/**
 * A path as typed after `/files`, as a repo-relative path.
 *
 * Undefined for an absolute path (`/x`, `~/x`, `C:\x`, `\\host`), one that
 * climbs out of the repo, and the repo root itself. The path does not have
 * to exist: Claude may create it. Case is kept, as git keeps it.
 */
export const normalizeBetPath = (raw: string): string | undefined => {
  if (raw === '' || raw.startsWith('/') || raw.startsWith('~') || raw.startsWith('\\')) return undefined
  if (/^[A-Za-z]:[\\/]/.test(raw)) return undefined
  const kept = segmentsOf(raw)
  if (kept === undefined || kept.length === 0) return undefined

  return kept.join('/')
}

/**
 * The paths a `/files` names, distinct and in the order typed, or undefined
 * for the usage line: none, more than three arguments, or any one that is
 * not a repo path.
 */
export const parseFilesBet = (args: unknown): string[] | undefined => {
  if (typeof args !== 'string') return undefined
  const typed = args.trim().split(/\s+/).filter(one => one !== '')
  if (typed.length === 0 || typed.length > MAX_PATHS) return undefined
  const paths: string[] = []
  for (const one of typed) {
    const path = normalizeBetPath(one)
    if (path === undefined) return undefined
    if (!paths.includes(path)) paths.push(path)
  }

  return paths
}

/**
 * A path an edit tool wrote, relative to the repo root.
 *
 * Undefined outside the root, for the root itself, and with no root to read
 * against. A relative path is taken as relative to the root already.
 */
export const repoPathOf = (edited: string, root: string | undefined): string | undefined => {
  if (edited === '' || root === undefined) return undefined
  if (!edited.startsWith('/')) return normalizeBetPath(edited)
  const full = segmentsOf(edited)
  const base = segmentsOf(root)
  if (full === undefined || base === undefined || full.length <= base.length) return undefined
  if (base.some((part, at) => full[at] !== part)) return undefined

  return full.slice(base.length).join('/')
}

/** Distinct repo paths among the edits, in the order first edited. */
export const changedPaths = (edited: readonly string[], root: string | undefined): string[] => {
  const changed: string[] = []
  for (const one of edited) {
    const path = repoPathOf(one, root)
    if (path !== undefined && !changed.includes(path)) changed.push(path)
  }

  return changed
}

/**
 * Whether an edit tool's call landed: not denied, an empty reason included,
 * and not reported as an error. Only then is its path a change, and only then
 * does it close `/files`.
 */
export const editLanded = (ran: { deny?: string; isError?: true; result?: unknown }): boolean =>
  ran.deny === undefined && ran.isError !== true

/** The bet against what changed. A turn that changed nothing keeps the bet, unscored. */
export const scoreFilesBet = (said: readonly string[], changed: readonly string[]): FilesBet => {
  if (changed.length === 0) return { said: [...said], hit: [], isUnscored: true }

  return { said: [...said], hit: said.filter(path => changed.includes(path)) }
}

/**
 * Claude Code's transcript draws these two columns wide, even though a
 * typical POSIX wcwidth (and a raw tmux pane) draws them one wide. A live
 * 80-column session wrapped as if the lead's `●` and each `✓` / `✗` were
 * two columns, and at 82 and 83 only the last mark spilled. The ellipsis
 * the cut uses is two wide in the same transcript: counting it as one
 * left the `…` line one column over and still wrapped.
 */
const WIDE_MARKS = new Set(['●', '✓', '✗', '…'])

/** Terminal columns: wide characters, and the marks as Claude Code draws them. */
export const columnsOf = (text: string): number => {
  let columns = 0
  for (const char of text) columns += WIDE_MARKS.has(char) || (char.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1

  return columns
}

/** Cut to `room` columns, the last one an ellipsis. */
export const cutTo = (text: string, room: number): string => {
  let kept = ''
  for (const char of text) {
    if (columnsOf(`${kept}${char}…`) > room) break
    kept += char
  }

  return `${kept.replace(/ +$/, '')}…`
}

/**
 * The line printed when the turn stops.
 *
 * Every path with its mark. Fitted to `lineBudget(columns)` (the terminal
 * width minus 4, or 76 when the width is unknown). When the line is too
 * long, lead included, only the misses follow `files hit N/M`, and misses
 * that still do not fit are cut with an ellipsis.
 */
export const revealLine = (bet: FilesBet, columns: number = DEFAULT_COLUMNS): string => {
  if (bet.isUnscored === true) return NO_EDITS_LINE
  const head = `files hit ${bet.hit.length}/${bet.said.length}`
  const room = lineBudget(columns) - columnsOf(LOG_LEAD)
  const full = [head, ...bet.said.map(path => `${path} ${bet.hit.includes(path) ? '✓' : '✗'}`)].join(' · ')
  if (columnsOf(full) <= room) return full
  const misses = [head, ...bet.said.filter(path => !bet.hit.includes(path)).map(path => `${path} ✗`)].join(' · ')

  // A line packed to the last usable column still soft-wraps at a ` · `
  // when the last word, `…` included, fills the remainder exactly. A
  // 76-column `…` line wrapped at 80 and sat on one row at 81. Leave
  // one column free so the cut fits in a real 80-column pane.
  return columnsOf(misses) <= room ? misses : cutTo(misses, Math.max(1, room - 1))
}
