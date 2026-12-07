/**
 * bet-files through the engine: `/files` placed while a turn runs, closed by
 * Claude's first edit, revealed in one log line when the turn stops, and
 * kept on the turn's bet record. Git and the store are answered by the test.
 * Nothing is fetched or sent to a model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { readBetRecord } from '../hooks/record'
import { CLOSED_LINE, NO_EDITS_LINE, USAGE } from '../hooks/files'

const ROOT = '/repo'

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

type Options = {
  /** `git rev-parse --show-toplevel` fails, as outside a repository. */
  notRepo?: boolean
  /** Every git call throws, as when git is missing. */
  noGit?: boolean
  entries?: Record<string, unknown>
  /** What `$.session.root()` answers; the repo root when left out. */
  sessionRoot?: string
}

const engineBottom = (on: On, options: Options = {}) => {
  mock.clock(on)
  const data: Record<string, unknown> = { extrasFrom: '1900-01-01', ...options.entries }
  const state = { failReads: false, failWrites: false }
  const logged: string[] = []
  const registered: unknown[] = []
  const writes: string[] = []
  // No store file here: a repair must not go looking at the real store files.
  on('env.get', ($, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? '/tmp/bet-files-flow' : undefined }))
  on('fs.exists', () => ({ value: false }))
  on('session.root', () => ({ value: options.sessionRoot ?? ROOT }))
  on('store.get', ($, e) => {
    if (state.failReads) throw new Error('EIO: store unreadable for a moment')

    return { value: data[e.key] }
  })
  on('store.set', ($, e) => {
    if (state.failWrites) throw new Error('EROFS: store will not take the write')
    writes.push(e.key)
    data[e.key] = e.value

    return { value: undefined }
  })
  on('ui.log', ($, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => {
    registered.push(e)

    return { value: { command: e.name } }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('process.run', ($, e) => {
    if (options.noGit) throw new Error('git missing')
    const argv = e.argv.join(' ')
    if (argv.includes('--show-toplevel')) return options.notRepo ? ran('', 128) : ran(`${ROOT}\n`)
    if (argv.includes('status')) return ran('')

    return ran('')
  })
  /** How Edit, Write and NotebookEdit each answer a path, by its file name. */
  const answerEdit = (path: string) => {
    if (/\/denied\.\w+$/.test(path)) return { deny: 'denied for test' }
    // A deny whose reason is empty is still a deny.
    if (/\/blank-deny\.\w+$/.test(path)) return { deny: '' }
    // The tool ran and reported an error, as core marks it.
    if (/\/failed\.\w+$/.test(path)) return { isError: true, result: 'old_string not found' } as never

    return { result: {} as never }
  }
  on('tool.call', { tool: 'Edit' }, ($, e) => answerEdit(e.file_path))
  on('tool.call', { tool: 'Write' }, ($, e) => answerEdit(e.file_path))
  on('tool.call', { tool: 'NotebookEdit' }, ($, e) => answerEdit(e.notebook_path))
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)

  /** The bet-files lines logged so far: the rest of the plugin's log is not under test here. */
  const filesLines = () => logged.filter(line => line.startsWith('files hit ') || line === NO_EDITS_LINE)

  return { data, logged, registered, writes, state, filesLines }
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

const begin = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.start({ text: 'fix the build', turnId, ...(agentId === undefined ? {} : { agentId }) } as never)

const finish = (
  $: Engine,
  turnId: string,
  extra: { agentId?: string; isAborted?: boolean; reason?: 'answer' | 'aborted' | 'error' | 'refusal' } = {},
) =>
  $.turn.complete({
    turnId,
    answer: 'done',
    durationMs: 1000,
    isAborted: extra.isAborted ?? false,
    // Existing interrupt tests pass only isAborted and keep reason 'answer',
    // as they did before: /files does not key off reason.
    reason: extra.reason ?? 'answer',
    ...(extra.agentId === undefined ? {} : { agentId: extra.agentId }),
  } as never)

const files = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({ command: 'files', args, text: `/files ${args}` } as never)

  return typeof result === 'object' && result !== null && 'text' in result ? String(result.text) : String(result)
}

const edit = ($: Engine, path: string) =>
  $.tool.call({ tool: 'Edit', file_path: path, old_string: 'x', new_string: 'y' })

const lastFilesBet = async (data: Record<string, unknown>) => {
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })

  return record.calls.at(-1)?.files
}

test('/files is registered to run while a turn is in flight', async ($, on) => {
  const { registered } = engineBottom(on)
  await start($)
  expect(registered).toContainEqual({
    name: 'files',
    description: 'Bet on which files Claude changes this turn',
    argumentHint: '<path> [path] [path]',
    immediate: true,
  })
})

test('no bet: nothing is printed and the record has no files entry', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([])
  expect(await lastFilesBet(data)).toBeUndefined()
  expect((data.turns as unknown[]).length).toBe(1)
})

test('a bet and no edits: the turn says so and scores nothing', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  expect(await files($, 'src/a.ts lib/b.ts')).toBe('2 files on the line · revealed when Claude stops')
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([NO_EDITS_LINE])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/a.ts', 'lib/b.ts'], hit: [], isUnscored: true })
})

test('a partial hit: each path marked, the count first, saved to the record', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  expect(await files($, 'src/a.ts src/b.ts lib/c.ts')).toBe(
    '3 files on the line · revealed when Claude stops',
  )
  await edit($, `${ROOT}/src/a.ts`)
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/b.ts`, content: 'hi' })
  await edit($, `${ROOT}/src/other.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 2/3 · lib/c.ts ✗'])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/a.ts', 'src/b.ts', 'lib/c.ts'], hit: ['src/a.ts', 'src/b.ts'] })
})

test('a full hit, with a notebook edit counted', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts nb/x.ipynb')
  await edit($, `${ROOT}/src/a.ts`)
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: `${ROOT}/nb/x.ipynb`, new_source: 'print(1)' })
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 2/2 · src/a.ts ✓ · nb/x.ipynb ✓'])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/a.ts', 'nb/x.ipynb'], hit: ['src/a.ts', 'nb/x.ipynb'] })
})

test('a late bet after the first edit is refused and the earlier bet stands', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/b.ts`)
  expect(await files($, 'src/b.ts')).toBe(CLOSED_LINE)
  // Closed whatever is typed: an invalid /files gets the same line.
  expect(await files($, '')).toBe(CLOSED_LINE)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 0/1 · src/a.ts ✗'])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/a.ts'], hit: [] })
})

test('a late first bet after an edit is refused and nothing is revealed', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/b.ts`, content: 'hi' })
  expect(await files($, 'src/b.ts')).toBe(CLOSED_LINE)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([])
  expect(await lastFilesBet(data)).toBeUndefined()
})

test('the lock lasts one turn: the next turn takes bets again', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await edit($, `${ROOT}/src/a.ts`)
  expect(await files($, 'src/a.ts')).toBe(CLOSED_LINE)
  await finish($, 'turn-1')
  await begin($, 'turn-2')
  expect(await files($, 'src/a.ts')).toBe('1 file on the line · revealed when Claude stops')
  await finish($, 'turn-2')
  expect(filesLines()).toEqual([NO_EDITS_LINE])
})

test('a denied edit neither closes bets nor counts as a change', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/denied.ts')
  await edit($, `${ROOT}/src/denied.ts`)
  expect(await files($, 'src/denied.ts src/a.ts')).toBe('2 files on the line · revealed when Claude stops')
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([NO_EDITS_LINE])
})

test('an edit that failed, or was denied with an empty reason, is not a change and does not close bets', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/failed.ts')
  await edit($, `${ROOT}/src/failed.ts`)
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/src/failed.ts`, content: 'hi' })
  await edit($, `${ROOT}/src/blank-deny.ts`)
  // Still open: none of those edits landed.
  expect(await files($, 'src/failed.ts src/blank-deny.ts')).toBe('2 files on the line · revealed when Claude stops')
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([NO_EDITS_LINE])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/failed.ts', 'src/blank-deny.ts'], hit: [], isUnscored: true })
})

test("an edit that did not land is not in the turn's file count, from Edit, Write or NotebookEdit", async ($, on) => {
  const { data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  for (const name of ['denied', 'blank-deny', 'failed']) {
    await edit($, `${ROOT}/src/${name}.ts`)
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/lib/${name}.ts`, content: 'hi' })
    await $.tool.call({ tool: 'NotebookEdit', notebook_path: `${ROOT}/nb/${name}.ipynb`, new_source: 'print(1)' })
  }
  // Bets are still open, so none of the nine closed them as an edit would.
  expect(await files($, 'src/a.ts')).toBe('1 file on the line · revealed when Claude stops')
  await finish($, 'turn-1')
  // Only noteFile adds to this count. A call to it outside editLanded counts these nine.
  const stored = () => data.turns as Record<string, unknown>[]
  expect(stored()[0]?.files).toBe(0)
  expect(stored()[0]?.filesBucket).toBe('0')

  // The same three tools, landed, are each counted once.
  await begin($, 'turn-2')
  await edit($, `${ROOT}/src/a.ts`)
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/lib/b.ts`, content: 'hi' })
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: `${ROOT}/nb/c.ipynb`, new_source: 'print(1)' })
  await finish($, 'turn-2')
  expect(stored()[1]?.files).toBe(3)
  expect(stored()[1]?.filesBucket).toBe('2-3')
})

test('a failed edit beside one that landed: only the landed one is a hit', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/failed.ts src/a.ts')
  await edit($, `${ROOT}/src/failed.ts`)
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/2 · src/failed.ts ✗ · src/a.ts ✓'])
})

test('a new /files before the first edit replaces the old bet', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts src/b.ts')
  expect(await files($, 'lib/c.ts')).toBe('1 file on the line · revealed when Claude stops')
  await edit($, `${ROOT}/lib/c.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · lib/c.ts ✓'])
  expect(await lastFilesBet(data)).toEqual({ said: ['lib/c.ts'], hit: ['lib/c.ts'] })
})

test('an invalid /files keeps the bet already placed', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  expect(await files($, '/etc/passwd')).toBe(USAGE)
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · src/a.ts ✓'])
})

test('./src/a.ts matches an edit of src/a.ts, and the line shows the repo path', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, './src/a.ts ./lib//b.ts lib/')
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/3 · src/a.ts ✓ · lib/b.ts ✗ · lib ✗'])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/a.ts', 'lib/b.ts', 'lib'], hit: ['src/a.ts'] })
})

test('empty, more than three, absolute and outside-the-repo bets get the usage line', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  for (const args of ['', '   ', 'a.ts b.ts c.ts d.ts', '/repo/src/a.ts', '../x.ts', 'src/../../x.ts', '~/x.ts', '.']) {
    expect(await files($, args)).toBe(USAGE)
  }
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([])
  expect(await lastFilesBet(data)).toBeUndefined()
})

test('the same path typed twice is one file on the line', async ($, on) => {
  engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  expect(await files($, 'src/a.ts ./src/a.ts')).toBe('1 file on the line · revealed when Claude stops')
})

test('shell writes do not count in v1, and do not close bets', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await $.tool.call({ tool: 'Bash', command: 'echo hi > src/a.ts' } as never)
  expect(await files($, 'src/a.ts lib/b.ts')).toBe('2 files on the line · revealed when Claude stops')
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([NO_EDITS_LINE])
})

test('an edit outside the repo closes bets and is not in the changed set', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'a.ts')
  await edit($, '/tmp/a.ts')
  expect(await files($, 'b.ts')).toBe(CLOSED_LINE)
  await finish($, 'turn-1')
  // The changed set is repo paths only, so this turn changed none.
  expect(filesLines()).toEqual([NO_EDITS_LINE])
})

test("a subagent's edit closes bets and counts; its own turn end reveals nothing", async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await begin($, 'sub-1', 'agent-1')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y', agentId: 'agent-1' } as never)
  await finish($, 'sub-1', { agentId: 'agent-1' })
  expect(filesLines()).toEqual([])
  expect(await files($, 'src/b.ts')).toBe(CLOSED_LINE)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · src/a.ts ✓'])
})

test('a bet placed between turns rides on the next turn', async ($, on) => {
  const { filesLines } = engineBottom(on)
  await start($)
  expect(await files($, 'src/a.ts')).toBe('1 file on the line · revealed when Claude stops')
  await begin($, 'turn-1')
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · src/a.ts ✓'])
  // Used once: the turn after has no bet.
  await begin($, 'turn-2')
  await finish($, 'turn-2')
  expect(filesLines()).toHaveLength(1)
})

test('outside a git repo, paths are read from the session root', async ($, on) => {
  const { filesLines } = engineBottom(on, { notRepo: true })
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · src/a.ts ✓'])
})

test('paths are repo paths from the git top level, not the folder Claude started in', async ($, on) => {
  const { filesLines } = engineBottom(on, { sessionRoot: `${ROOT}/packages/app` })
  await start($)
  await begin($, 'turn-1')
  await files($, 'packages/app/src/a.ts src/a.ts')
  await edit($, `${ROOT}/packages/app/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/2 · packages/app/src/a.ts ✓ · src/a.ts ✗'])
})

test('a turn end that is not the bet\'s turn reveals nothing and keeps nothing', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-other')
  expect(filesLines()).toEqual([])
  expect(await lastFilesBet(data)).toBeUndefined()
})

test('git missing altogether still reveals the bet', async ($, on) => {
  const { filesLines } = engineBottom(on, { noGit: true })
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/a.ts`)
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · src/a.ts ✓'])
})

test('a store that will not take the write still reveals the bet and ends the turn', async ($, on) => {
  const { state, filesLines, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/a.ts`)
  state.failWrites = true
  await finish($, 'turn-1')
  expect(filesLines()).toEqual(['files hit 1/1 · src/a.ts ✓'])
  expect(logged).toContain("couldn't save that turn")
})

test('a store that cannot be read still reveals the bet and writes nothing over it', async ($, on) => {
  const { data, state, filesLines, writes } = engineBottom(on, {
    entries: { turns: [{ turnId: 'old', at: 1, durationMs: 1, files: 0, filesBucket: '0', toolCalls: 0, isAborted: false }] },
  })
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  state.failReads = true
  const before = writes.length
  await finish($, 'turn-1')
  expect(filesLines()).toEqual([NO_EDITS_LINE])
  expect(writes.length).toBe(before)
  expect((data.turns as unknown[]).length).toBe(1)
})

test('the bet is added to the history another window already wrote, under the turns key only', async ($, on) => {
  const other = { turnId: 'w2', at: 1, durationMs: 1, files: 0, filesBucket: '0', toolCalls: 0, isAborted: false }
  const { data, writes } = engineBottom(on, { entries: { turns: [other] } })
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/a.ts`)
  const before = writes.length
  await finish($, 'turn-1')
  // The turn's record and today's challenge, as on any turn: no key of its own.
  expect(writes.slice(before).filter(key => key !== 'dailyChallenges')).toEqual(['turns'])
  expect(Object.keys(data).sort()).toEqual(['dailyChallenges', 'extrasFrom', 'turns'])
  const turns = data.turns as { turnId: string }[]
  expect(turns.map(one => one.turnId)).toEqual(['w2', 'turn-1'])
  expect(await lastFilesBet(data)).toEqual({ said: ['src/a.ts'], hit: ['src/a.ts'] })
})

test('a /files bet leaves the core bet questions and the file count as they were', async ($, on) => {
  const { data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts')
  await edit($, `${ROOT}/src/a.ts`)
  await edit($, `${ROOT}/src/b.ts`)
  await finish($, 'turn-1')
  const turn = (data.turns as Record<string, unknown>[])[0]
  expect(turn?.files).toBe(2)
  expect(turn?.filesBucket).toBe('2-3')
  expect(turn?.saidConfidence).toBeUndefined()
})

test('an interrupted turn still reveals its bet, on a record kept as interrupted', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts src/b.ts')
  await edit($, `${ROOT}/src/b.ts`)
  await finish($, 'turn-1', { isAborted: true })
  expect(filesLines()).toEqual(['files hit 1/2 · src/a.ts ✗ · src/b.ts ✓'])
  const turn = (data.turns as Record<string, unknown>[])[0]
  expect(turn?.isAborted).toBe(true)
  expect(turn?.filesBet).toEqual({ said: ['src/a.ts', 'src/b.ts'], hit: ['src/b.ts'] })
})

test('a turn that ends on an API error still reveals its bet, the same line as before', async ($, on) => {
  const { data, filesLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await files($, 'src/a.ts src/b.ts')
  await edit($, `${ROOT}/src/b.ts`)
  await finish($, 'turn-1', { reason: 'error', isAborted: false })
  expect(filesLines()).toEqual(['files hit 1/2 · src/a.ts ✗ · src/b.ts ✓'])
  const turn = (data.turns as Record<string, unknown>[])[0]
  expect(turn?.isAborted).toBe(false)
  expect(turn?.filesBet).toEqual({ said: ['src/a.ts', 'src/b.ts'], hit: ['src/b.ts'] })
})
