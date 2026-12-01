/**
 * bet-files' own rules, without the engine: which `/files` arguments make a
 * bet, how an edited path becomes a repo path, how a bet is scored, and the
 * line printed when the turn stops.
 */

import { expect, test } from 'claude-code/testing'

import {
  acceptedLine,
  changedPaths,
  CLOSED_LINE,
  LINE_COLUMNS,
  LOG_LEAD,
  MAX_PATHS,
  NO_EDITS_LINE,
  normalizeBetPath,
  parseFilesBet,
  repoPathOf,
  revealLine,
  scoreFilesBet,
  USAGE,
} from '../hooks/files'

test('the screen lines are the ones issue #128 locked', () => {
  expect(USAGE).toBe('/files <path> [path] [path] · up to 3 repo paths')
  expect(CLOSED_LINE).toBe('bets closed · Claude already started editing')
  expect(NO_EDITS_LINE).toBe('Claude changed no files · no score')
  expect(acceptedLine(3)).toBe('3 files on the line · revealed when Claude stops')
  expect(acceptedLine(2)).toBe('2 files on the line · revealed when Claude stops')
  expect(acceptedLine(1)).toBe('1 file on the line · revealed when Claude stops')
  expect(MAX_PATHS).toBe(3)
  expect(LINE_COLUMNS).toBe(80)
  expect(LOG_LEAD).toBe('● bet-on-your-agent: ')
})

test('a repo path is normalized: ./, doubled and trailing slashes, and inner .. go', () => {
  expect(normalizeBetPath('src/a.ts')).toBe('src/a.ts')
  expect(normalizeBetPath('./src/a.ts')).toBe('src/a.ts')
  expect(normalizeBetPath('src//a.ts')).toBe('src/a.ts')
  expect(normalizeBetPath('src/./a.ts')).toBe('src/a.ts')
  expect(normalizeBetPath('src/lib/../a.ts')).toBe('src/a.ts')
  expect(normalizeBetPath('src/')).toBe('src')
  expect(normalizeBetPath('README.md')).toBe('README.md')
})

test('case is kept as typed: git paths are case-sensitive', () => {
  expect(normalizeBetPath('Src/A.ts')).toBe('Src/A.ts')
})

test('absolute, home, drive and outside-the-repo paths are not repo paths', () => {
  expect(normalizeBetPath('/etc/passwd')).toBeUndefined()
  expect(normalizeBetPath('/repo/src/a.ts')).toBeUndefined()
  expect(normalizeBetPath('~/notes.md')).toBeUndefined()
  expect(normalizeBetPath('C:\\src\\a.ts')).toBeUndefined()
  expect(normalizeBetPath('C:/src/a.ts')).toBeUndefined()
  expect(normalizeBetPath('\\\\server\\share')).toBeUndefined()
  expect(normalizeBetPath('../other/a.ts')).toBeUndefined()
  expect(normalizeBetPath('src/../../a.ts')).toBeUndefined()
  expect(normalizeBetPath('..')).toBeUndefined()
})

test('the repo root itself is not a file to bet on', () => {
  expect(normalizeBetPath('.')).toBeUndefined()
  expect(normalizeBetPath('./')).toBeUndefined()
  expect(normalizeBetPath('src/..')).toBeUndefined()
  expect(normalizeBetPath('')).toBeUndefined()
})

test('/files takes one to three paths, and nothing else', () => {
  expect(parseFilesBet('src/a.ts')).toEqual(['src/a.ts'])
  expect(parseFilesBet('  src/a.ts   lib/b.ts\tlib/c.ts  ')).toEqual(['src/a.ts', 'lib/b.ts', 'lib/c.ts'])
  expect(parseFilesBet('')).toBeUndefined()
  expect(parseFilesBet('   ')).toBeUndefined()
  expect(parseFilesBet(undefined)).toBeUndefined()
  expect(parseFilesBet(['src/a.ts'])).toBeUndefined()
  expect(parseFilesBet('a.ts b.ts c.ts d.ts')).toBeUndefined()
})

test('one bad path makes the whole /files invalid', () => {
  expect(parseFilesBet('src/a.ts /etc/passwd')).toBeUndefined()
  expect(parseFilesBet('src/a.ts ../b.ts')).toBeUndefined()
  expect(parseFilesBet('src/a.ts .')).toBeUndefined()
})

test('the same path twice is one path on the line', () => {
  expect(parseFilesBet('src/a.ts ./src/a.ts src/a.ts/')).toEqual(['src/a.ts'])
  expect(parseFilesBet('b.ts a.ts b.ts')).toEqual(['b.ts', 'a.ts'])
  // Four arguments is over the cap even when they name fewer paths.
  expect(parseFilesBet('a.ts a.ts a.ts a.ts')).toBeUndefined()
})

test('an edited path is read relative to the repo root', () => {
  expect(repoPathOf('/repo/src/a.ts', '/repo')).toBe('src/a.ts')
  expect(repoPathOf('/repo/src/../lib/b.ts', '/repo')).toBe('lib/b.ts')
  expect(repoPathOf('/repo//src/a.ts', '/repo')).toBe('src/a.ts')
  expect(repoPathOf('/repo/src/a.ts', '/repo/')).toBe('src/a.ts')
  // A relative path is taken as already relative to the root.
  expect(repoPathOf('./src/a.ts', '/repo')).toBe('src/a.ts')
})

test('an edit outside the repo, or of the root, has no repo path', () => {
  expect(repoPathOf('/elsewhere/a.ts', '/repo')).toBeUndefined()
  expect(repoPathOf('/repo-other/a.ts', '/repo')).toBeUndefined()
  expect(repoPathOf('/repo', '/repo')).toBeUndefined()
  expect(repoPathOf('/repo/../x.ts', '/repo')).toBeUndefined()
  expect(repoPathOf('', '/repo')).toBeUndefined()
  expect(repoPathOf('/repo/a.ts', undefined)).toBeUndefined()
})

test('the changed set is distinct repo paths, in the order first edited', () => {
  expect(
    changedPaths(['/repo/src/a.ts', '/repo/lib/b.ts', '/repo/src/a.ts', '/tmp/x.ts', '/repo/./lib/b.ts'], '/repo'),
  ).toEqual(['src/a.ts', 'lib/b.ts'])
  expect(changedPaths([], '/repo')).toEqual([])
})

test('a bet is scored against the changed set', () => {
  expect(scoreFilesBet(['src/a.ts', 'src/b.ts', 'lib/c.ts'], ['src/b.ts', 'src/a.ts', 'x.ts'])).toEqual({
    said: ['src/a.ts', 'src/b.ts', 'lib/c.ts'],
    hit: ['src/a.ts', 'src/b.ts'],
  })
  expect(scoreFilesBet(['a.ts'], ['a.ts'])).toEqual({ said: ['a.ts'], hit: ['a.ts'] })
  expect(scoreFilesBet(['a.ts'], ['b.ts'])).toEqual({ said: ['a.ts'], hit: [] })
})

test('a turn that changed no files keeps the bet and scores nothing', () => {
  expect(scoreFilesBet(['a.ts', 'b.ts'], [])).toEqual({ said: ['a.ts', 'b.ts'], hit: [], isUnscored: true })
})

test('the reveal names every path with its mark', () => {
  expect(revealLine({ said: ['src/a.ts', 'src/b.ts', 'lib/c.ts'], hit: ['src/a.ts', 'src/b.ts'] })).toBe(
    'files hit 2/3 · src/a.ts ✓ · src/b.ts ✓ · lib/c.ts ✗',
  )
  expect(revealLine({ said: ['a.ts'], hit: ['a.ts'] })).toBe('files hit 1/1 · a.ts ✓')
  expect(revealLine({ said: ['a.ts', 'b.ts'], hit: [] })).toBe('files hit 0/2 · a.ts ✗ · b.ts ✗')
  expect(revealLine({ said: ['a.ts'], hit: [], isUnscored: true })).toBe(NO_EDITS_LINE)
})

const long = (name: string) => `src/handlers/${name}.ts`

test('past 80 columns the reveal lists only the misses', () => {
  const bet = { said: [long('auth'), long('users'), long('billing')], hit: [long('auth'), long('users')] }
  const line = revealLine(bet)
  expect(line).toBe(`files hit 2/3 · ${long('billing')} ✗`)
  expect([...(LOG_LEAD + line)].length <= LINE_COLUMNS).toBe(true)
})

test('a long full hit is the count alone', () => {
  const bet = { said: [long('auth'), long('users'), long('billing')], hit: [long('auth'), long('users'), long('billing')] }
  expect(revealLine(bet)).toBe('files hit 3/3')
})

test('misses that still do not fit are cut to the width with an ellipsis', () => {
  const bet = { said: [long('auth'), long('users'), long('billing')], hit: [] }
  const line = revealLine(bet)
  expect(line.startsWith('files hit 0/3 · src/handlers/auth.ts ✗ · ')).toBe(true)
  expect(line.endsWith('…')).toBe(true)
  expect([...(LOG_LEAD + line)].length).toBe(LINE_COLUMNS)
})

test('a line that fits at 80 columns, lead included, is left whole', () => {
  // 21 columns of lead plus 59 of text is exactly 80.
  const path = 'x'.repeat(59 - 'files hit 1/1 · '.length - ' ✓'.length)
  const line = revealLine({ said: [path], hit: [path] })
  expect([...(LOG_LEAD + line)].length).toBe(LINE_COLUMNS)
  expect(line).toBe(`files hit 1/1 · ${path} ✓`)
})

test('one column past 80, lead included, drops to the misses', () => {
  const path = 'x'.repeat(59 - 'files hit 1/1 · '.length - ' ✓'.length + 1)
  expect(revealLine({ said: [path], hit: [path] })).toBe('files hit 1/1')
  expect(revealLine({ said: [path], hit: [] })).toBe(`files hit 0/1 · ${path.slice(0, 59 - 'files hit 0/1 · '.length - 1)}…`)
})
