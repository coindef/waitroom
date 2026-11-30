/**
 * The loop through the engine: a word is picked from the repo when a
 * main-loop turn starts, `/word <guess>` marks the letters while it runs, and
 * the word is logged when the turn ends unsolved. Git is answered by the
 * test. Nothing is written to the repo or the store, fetched, or sent to a
 * model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { MAX_FILES, NO_WORD, START_LINE, USAGE } from '../hooks/word'

const ROOT = '/repo'

const finish = (turnId: string, agentId?: string) =>
  ({
    turnId,
    answer: 'done',
    durationMs: 1000,
    isAborted: false,
    reason: 'answer',
    ...(agentId === undefined ? {} : { agentId }),
  }) as const

const begin = (turnId: string, agentId?: string) =>
  ({ text: 'fix the build', turnId, ...(agentId === undefined ? {} : { agentId }) }) as never

/** One file whose only word seen twice is `store`, so every turn's word is `store`. */
const ONE_WORD: Readonly<Record<string, readonly string[]>> = {
  'src/store.ts': ['export const storeValue = 1', 'export function readStore() {}'],
}

type Git = {
  notRepo?: boolean
  files?: Readonly<Record<string, readonly string[]>>
  listFail?: boolean
  grepFail?: boolean
  throwGit?: boolean
}

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const engineBottom = (on: On, git: Git = {}) => {
  const files = git.files ?? ONE_WORD
  const said: (string | undefined)[] = []
  const logged: string[] = []
  const argvs: string[][] = []
  const cwds: (string | undefined)[] = []
  const timeouts: (number | undefined)[] = []
  const registered: unknown[] = []
  const touched: string[] = []
  mock.clock(on, { now: Date.UTC(2026, 10, 30, 16, 0, 0) })
  for (const op of ['store.get', 'store.set', 'store.delete', 'fs.write', 'http.fetch', 'model.complete'] as const) {
    on(op, () => {
      touched.push(op)
      throw new Error(`wait-word does not call ${op}`)
    })
  }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: ROOT }))
  on('command.register', ($, e) => {
    registered.push(e)

    return { value: { command: e.name } }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('ui.status', ($, e) => {
    said.push(e.text)

    return { value: undefined }
  })
  on('ui.log', ($, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('process.run', ($, e) => {
    argvs.push([...e.argv])
    cwds.push(e.init?.cwd)
    timeouts.push(e.init?.timeoutMs)
    if (git.throwGit) throw new Error('git missing')
    const args = e.argv.slice(e.argv.indexOf('--literal-pathspecs') + 1)
    const cmd = args[0]
    if (cmd === 'rev-parse') return git.notRepo ? ran('false\n', 128) : ran('true\n')
    if (cmd === 'ls-files') return git.listFail ? ran('', 128) : ran(Object.keys(files).map(path => `${path}\0`).join(''))
    if (cmd === 'grep') {
      if (git.grepFail) return ran('', 2)
      const end = args.indexOf('--')
      const asked = args.slice(end + 1)
      // The patterns git was asked for (each `-e`, or the one before `--`), as git would match them:
      // case-insensitive only when `-i` was passed.
      const given = args.slice(0, end).filter((_, at) => args[at - 1] === '-e')
      const patterns = (given.length > 0 ? given : [args[end - 1] ?? '']).map(
        pattern => new RegExp(pattern, args.includes('-i') ? 'i' : ''),
      )
      const out = asked
        .flatMap(path => (files[path] ?? []).map((text, at) => ({ path, line: at + 1, text })))
        .filter(row => patterns.some(pattern => pattern.test(row.text)))
        .map(row => `${row.path}\0${row.line}\0${row.text}\n`)
        .join('')

      return ran(out, out === '' ? 1 : 0)
    }

    throw new Error(`unexpected git: ${e.argv.join(' ')}`)
  })

  return { said, logged, argvs, cwds, timeouts, registered, touched }
}

const start = ($: Engine) => $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })

const word = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({ command: 'word', args, text: `/word ${args}` } as never)

  return typeof result === 'object' && result !== null && 'text' in result ? String(result.text) : String(result)
}

const READ_ONLY = new Set(['rev-parse', 'ls-files', 'grep'])

test('a word from the repo is in play while a turn runs, and is logged when the turn ends unsolved', async ($, on) => {
  const { said, logged, argvs, cwds, timeouts, touched } = engineBottom(on)
  await start($)
  await $.turn.start(begin('turn-1'))
  expect(said.at(-1)).toBe(START_LINE)
  expect(logged).toEqual([])

  await $.turn.complete(finish('turn-1'))
  expect(said.at(-1)).toBeUndefined()
  expect(logged).toEqual(['the word was store · src/store.ts:1'])
  expect(touched).toEqual([])
  expect(argvs.every(argv => argv[0] === 'git' && READ_ONLY.has(argv[argv.indexOf('--literal-pathspecs') + 1] ?? ''))).toBe(true)
  expect(cwds.every(cwd => cwd === ROOT)).toBe(true)
  expect(timeouts.every(ms => ms === 3000)).toBe(true)
})

test('/word is registered to run while a turn is in flight', async ($, on) => {
  const { registered } = engineBottom(on)
  await start($)
  expect(registered).toEqual([
    { name: 'word', description: 'Guess the 5-letter word from your repo', argumentHint: '<guess>', immediate: true },
  ])
})

test('a guess marks its letters on the status line and in the reply', async ($, on) => {
  const { said, logged } = engineBottom(on)
  await start($)
  await $.turn.start(begin('turn-1'))
  expect(await word($, 'stare')).toBe('stare 🟩🟩⬛🟩🟩 · 5 tries left')
  expect(said.at(-1)).toBe('stare 🟩🟩⬛🟩🟩 · 5 tries left')
  expect(await word($, 'STORE')).toBe('store 🟩🟩🟩🟩🟩 · solved in 2')
  expect(said.at(-1)).toBe('store 🟩🟩🟩🟩🟩 · solved in 2')
  expect(await word($, 'crane')).toBe('solved · the word was store · src/store.ts:1')

  await $.turn.complete(finish('turn-1'))
  expect(said.at(-1)).toBeUndefined()
  expect(logged).toEqual([])
})

test('six misses end the game with the word; later guesses are refused', async ($, on) => {
  const { said, logged } = engineBottom(on)
  await start($)
  await $.turn.start(begin('turn-1'))
  for (const guess of ['plumb', 'crane', 'fight', 'dowdy', 'jazzy']) await word($, guess)
  expect(said.at(-1)).toBe('jazzy ⬛⬛⬛⬛⬛ · 1 try left')
  expect(await word($, 'vivid')).toBe('vivid ⬛⬛⬛⬛⬛ · out of tries · the word was store · src/store.ts:1')
  expect(said.at(-1)).toBe('out of tries · the word was store')
  expect(await word($, 'store')).toBe('out of tries · the word was store · src/store.ts:1')

  await $.turn.complete(finish('turn-1'))
  expect(said.at(-1)).toBeUndefined()
  expect(logged).toEqual([])
})

test('a guess that is not five letters, or was tried already, is not counted', async ($, on) => {
  const { said } = engineBottom(on)
  await start($)
  await $.turn.start(begin('turn-1'))
  expect(await word($, 'cat')).toBe(USAGE)
  expect(await word($, '')).toBe(USAGE)
  expect(await word($, 'cr4ne')).toBe(USAGE)
  expect(said.at(-1)).toBe(START_LINE)
  expect(await word($, 'crane')).toBe('crane ⬛🟨⬛⬛🟩 · 5 tries left')
  expect(await word($, 'crane')).toBe('crane was tried already · not counted')
  expect(await word($, 'plumb')).toBe('plumb ⬛⬛⬛⬛⬛ · 4 tries left')
})

test('with no word in play, /word says when one is picked', async ($, on) => {
  engineBottom(on)
  await start($)
  expect(await word($, 'crane')).toBe(NO_WORD)
  await $.turn.start(begin('turn-1'))
  await $.turn.complete(finish('turn-1'))
  expect(await word($, 'store')).toBe(NO_WORD)
})

test('with no word in play, an empty or malformed /word gets the usage line', async ($, on) => {
  const { said } = engineBottom(on)
  await start($)
  expect(await word($, '')).toBe(USAGE)
  expect(await word($, 'cat')).toBe(USAGE)
  await $.turn.start(begin('turn-1'))
  await $.turn.complete(finish('turn-1'))
  expect(await word($, '')).toBe(USAGE)
  expect(await word($, '   ')).toBe(USAGE)
  expect(await word($, 'cr4ne')).toBe(USAGE)
  expect(await word($, 'cranes')).toBe(USAGE)
  expect(await word($, 'Crane')).toBe(NO_WORD)
  expect(said.at(-1)).toBeUndefined()
})

test("a subagent's turn neither starts a word nor ends one", async ($, on) => {
  const { said, logged, argvs } = engineBottom(on)
  await start($)
  await $.turn.start(begin('sub-1', 'agent-1'))
  expect(argvs).toEqual([])
  await $.turn.start(begin('turn-1'))
  await $.turn.complete(finish('sub-1', 'agent-1'))
  expect(said.at(-1)).toBe(START_LINE)
  expect(logged).toEqual([])
  expect(await word($, 'store')).toBe('store 🟩🟩🟩🟩🟩 · solved in 1')
})

for (const [name, git] of [
  ['outside a git work tree', { notRepo: true }],
  ['when git ls-files fails', { listFail: true }],
  ['when git grep fails', { grepFail: true }],
  ['when git cannot run', { throwGit: true }],
  ['when no word shows up twice', { files: { 'src/a.ts': ['const parseValue = 1'] } }],
] as const) {
  test(`${name}, the line stays clear and nothing is logged`, async ($, on) => {
    const { said, logged } = engineBottom(on, git)
    await start($)
    await $.turn.start(begin('turn-1'))
    expect(said.filter(line => line !== undefined)).toEqual([])
    expect(await word($, 'store')).toBe(NO_WORD)
    await $.turn.complete(finish('turn-1'))
    expect(logged).toEqual([])
  })
}

test('vendor and generated paths are never read, and at most MAX_FILES files are', async ($, on) => {
  const files: Record<string, string[]> = { 'node_modules/x/index.js': ['pixel pixel'], 'dist/app.js': ['pixel pixel'] }
  for (let at = 0; at < 100; at++) files[`src/f${at}.ts`] = ['const storeValue = 1', 'readStore()']
  const { argvs } = engineBottom(on, { files })
  await start($)
  await $.turn.start(begin('turn-1'))
  const grep = argvs.find(argv => argv.includes('grep')) ?? []
  const asked = grep.slice(grep.indexOf('--') + 1)
  expect(asked.length).toBe(MAX_FILES)
  expect(asked.some(path => path.startsWith('node_modules/') || path.startsWith('dist/'))).toBe(false)
})

test('a word only seen on a line that looks like a key is never the answer', async ($, on) => {
  const files = {
    'src/keys.ts': ['const pixelToken = "sk-ant-api03-abcdefghijklmnopQRSTUVWX1234"', 'const pixelKey = "AKIAABCDEFGHIJKLMNOP"'],
    'src/store.ts': ['export const storeValue = 1', 'export function readStore() {}'],
  }
  const { logged } = engineBottom(on, { files })
  await start($)
  for (let at = 0; at < 8; at++) {
    await $.turn.start(begin(`turn-${at}`))
    await $.turn.complete(finish(`turn-${at}`))
  }
  expect(logged).toEqual(Array.from({ length: 8 }, () => 'the word was store · src/store.ts:1'))
})

test('a file whose only generated mark is a `// DO NOT EDIT` line gives no word', async ($, on) => {
  const files = {
    'src/g.ts': ['// DO NOT EDIT', 'export const storeValue = 1', 'export function readStore() {}'],
    'src/a.ts': ['const pixelGrid = 1', 'drawPixel()'],
  }
  const { logged } = engineBottom(on, { files })
  await start($)
  for (let at = 0; at < 8; at++) {
    await $.turn.start(begin(`turn-${at}`))
    await $.turn.complete(finish(`turn-${at}`))
  }
  expect(logged).toEqual(Array.from({ length: 8 }, () => 'the word was pixel · src/a.ts:1'))
})

test('a lowercase `// do not edit` header marks the file generated too', async ($, on) => {
  const files = {
    'src/g.ts': ['// do not edit', 'export const storeValue = 1', 'export function readStore() {}'],
    'src/a.ts': ['const pixelGrid = 1', 'drawPixel()'],
  }
  const { logged } = engineBottom(on, { files })
  await start($)
  for (let at = 0; at < 8; at++) {
    await $.turn.start(begin(`turn-${at}`))
    await $.turn.complete(finish(`turn-${at}`))
  }
  expect(logged).toEqual(Array.from({ length: 8 }, () => 'the word was pixel · src/a.ts:1'))
})

test('the next turn gets another word when the repo has one', async ($, on) => {
  const files = { 'src/a.ts': ['const storeValue = 1', 'readStore()', 'const pixelGrid = 1', 'drawPixel()'] }
  const { logged } = engineBottom(on, { files })
  await start($)
  for (const turnId of ['turn-1', 'turn-1', 'turn-2']) {
    await $.turn.start(begin(turnId))
    await $.turn.complete(finish(turnId))
  }
  const words = logged.map(line => line.split(' ')[3])
  expect(words.length).toBe(3)
  expect(new Set(words)).toEqual(new Set(['store', 'pixel']))
  expect(words[1]).not.toBe(words[0])
  expect(words[2]).not.toBe(words[1])
})
