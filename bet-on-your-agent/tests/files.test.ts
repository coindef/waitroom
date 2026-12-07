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
  editLanded,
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

/**
 * Terminal columns as the test counts them, apart from the module's own count:
 * `●`, `✓` and `✗` draw two columns wide in many terminals, everything else here one.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('●✓✗'.includes(char) ? 2 : 1), 0)

test('the lead is 22 columns: its ● is two wide', () => {
  expect(cols(LOG_LEAD)).toBe(22)
})

test('past 80 columns the reveal lists only the misses', () => {
  const bet = { said: [long('auth'), long('users'), long('billing')], hit: [long('auth'), long('users')] }
  const line = revealLine(bet)
  expect(line).toBe(`files hit 2/3 · ${long('billing')} ✗`)
  expect(cols(LOG_LEAD + line) <= LINE_COLUMNS).toBe(true)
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
  expect(cols(LOG_LEAD + line) <= LINE_COLUMNS).toBe(true)
  expect(cols(LOG_LEAD + line) >= LINE_COLUMNS - 1).toBe(true)
})

/** One path bet and hit, sized so the line with its lead is `total` columns. */
const oneHitAt = (total: number) => {
  const path = 'x'.repeat(total - cols(LOG_LEAD) - cols('files hit 1/1 · ') - cols(' ✓'))

  return { path, line: revealLine({ said: [path], hit: [path] }) }
}

test('a full reveal at 79 columns, ● and ✓ counted two wide, is left whole', () => {
  const { path, line } = oneHitAt(79)
  expect(line).toBe(`files hit 1/1 · ${path} ✓`)
  expect(cols(LOG_LEAD + line)).toBe(79)
})

test('a full reveal at exactly 80 columns is left whole', () => {
  const { path, line } = oneHitAt(80)
  expect(line).toBe(`files hit 1/1 · ${path} ✓`)
  expect(cols(LOG_LEAD + line)).toBe(80)
})

test('a full reveal at 81 columns drops to the count and the misses', () => {
  expect(oneHitAt(81).line).toBe('files hit 1/1')
})

test('a miss at the 80-column edge: 80 kept whole, 81 cut', () => {
  const at = (total: number) => 'y'.repeat(total - cols(LOG_LEAD) - cols('files hit 0/1 · ') - cols(' ✗'))
  const fits = at(80)
  expect(revealLine({ said: [fits], hit: [] })).toBe(`files hit 0/1 · ${fits} ✗`)
  const over = revealLine({ said: [at(81)], hit: [] })
  expect(over.endsWith('…')).toBe(true)
  expect(cols(LOG_LEAD + over) <= LINE_COLUMNS).toBe(true)
})

test('a short-path reveal that counts 78 by characters but 82 by columns lists only the miss', () => {
  // Three marks and the lead's ● add four columns past the character count,
  // so `src/miss.ts ✗` would have wrapped onto a second row.
  const bet = { said: ['src/a.ts', 'lib/b/c.ts', 'src/miss.ts'], hit: ['src/a.ts', 'lib/b/c.ts'] }
  const whole = 'files hit 2/3 · src/a.ts ✓ · lib/b/c.ts ✓ · src/miss.ts ✗'
  expect([...(LOG_LEAD + whole)].length).toBe(78)
  expect(cols(LOG_LEAD + whole)).toBe(82)
  expect(revealLine(bet)).toBe('files hit 2/3 · src/miss.ts ✗')
})

test("the issue's own example still fits whole", () => {
  const line = revealLine({ said: ['src/a.ts', 'src/b.ts', 'lib/c.ts'], hit: ['src/a.ts', 'src/b.ts'] })
  expect(line).toBe('files hit 2/3 · src/a.ts ✓ · src/b.ts ✓ · lib/c.ts ✗')
  expect(cols(LOG_LEAD + line)).toBe(77)
})

test('an edit counts only when it landed: no deny, empty reason included, and no error', () => {
  expect(editLanded({ result: {} })).toBe(true)
  expect(editLanded({ deny: 'refused' })).toBe(false)
  expect(editLanded({ deny: '' })).toBe(false)
  expect(editLanded({ isError: true, result: 'old_string not found' })).toBe(false)
})
