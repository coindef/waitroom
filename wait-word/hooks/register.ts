import type { EngineInterface, Register } from 'claude-code'

import {
  alreadyLine,
  candidatesFrom,
  GIT_TIMEOUT_MS,
  GREP_PATTERNS,
  guessLine,
  listedPaths,
  MAX_FILES,
  NO_WORD,
  parseGrepZ,
  parseGuess,
  pickAnswer,
  revealLine,
  sampleFiles,
  score,
  START_LINE,
  TRIES,
  USAGE,
  type Candidate,
} from './word'

type Run = { exitCode: number; stdout: string; isStdoutTruncated?: boolean }

type Game = { answer: Candidate; guesses: string[]; state: 'playing' | 'solved' | 'out' }

type Memory = { game: Game | undefined; last: string | undefined }

// --literal-pathspecs: a tracked file named `:(exclude)x` is a file name, not pathspec magic.
const runGit = async ($: EngineInterface, argv: readonly string[], cwd: string): Promise<Run | undefined> =>
  $.process
    .run(['git', '-c', 'core.quotePath=false', '--literal-pathspecs', ...argv], { cwd, timeoutMs: GIT_TIMEOUT_MS })
    .catch(() => undefined)

/** The words in up to MAX_FILES tracked files picked by the seed, or undefined when git could not read them. */
const readWords = async ($: EngineInterface, root: string, seed: string): Promise<Candidate[] | undefined> => {
  const inside = await runGit($, ['rev-parse', '--is-inside-work-tree'], root)
  if (inside === undefined || inside.exitCode !== 0 || inside.stdout.trim() !== 'true') return undefined
  const listed = await runGit($, ['ls-files', '-z'], root)
  if (listed === undefined || listed.exitCode !== 0) return undefined
  const files = sampleFiles(listedPaths(listed.stdout, listed.isStdoutTruncated === true), seed, MAX_FILES)
  if (files.length === 0) return []
  const patterns = GREP_PATTERNS.flatMap(pattern => ['-e', pattern])
  const found = await runGit($, ['grep', '-z', '-n', '-I', '-i', '--no-color', '-E', ...patterns, '--', ...files], root)
  if (found === undefined || found.exitCode > 1) return undefined
  if (found.exitCode === 1) return []

  return candidatesFrom(parseGrepZ(found.stdout, found.isStdoutTruncated === true))
}

/** A main-loop turn started: pick this turn's word and say how to guess it. */
const pick = async ($: EngineInterface, memory: Memory, turnId: string): Promise<void> => {
  memory.game = undefined
  const root = await $.session.root().catch(() => undefined)
  const words = typeof root === 'string' && root.trim() !== '' ? await readWords($, root, turnId) : undefined
  const answer = words === undefined ? undefined : pickAnswer(words, turnId, memory.last)
  if (answer === undefined) {
    $.ui.status(undefined)

    return
  }
  memory.last = answer.word
  memory.game = { answer, guesses: [], state: 'playing' }
  $.ui.status(START_LINE)
}

/** The turn ended: clear the line, and log the word if it is still unsolved. */
const reveal = ($: EngineInterface, memory: Memory): void => {
  const game = memory.game
  memory.game = undefined
  $.ui.status(undefined)
  if (game?.state === 'playing') $.ui.log(revealLine(game.answer))
}

/** One `/word <guess>`: the reply, with the status line moved along when the guess counts. */
const guess = ($: EngineInterface, memory: Memory, args: unknown): string => {
  const game = memory.game
  const word = parseGuess(args)
  // Between turns too, an empty or malformed guess gets the usage line.
  if (game === undefined) return word === undefined ? USAGE : NO_WORD
  if (game.state === 'solved') return `solved · ${revealLine(game.answer)}`
  if (game.state === 'out') return `out of tries · ${revealLine(game.answer)}`
  if (word === undefined) return USAGE
  if (game.guesses.includes(word)) return alreadyLine(word)
  game.guesses.push(word)
  const line = guessLine(word, score(word, game.answer.word), game.guesses.length)
  if (word === game.answer.word) {
    game.state = 'solved'
    $.ui.status(line)

    return line
  }
  if (game.guesses.length >= TRIES) {
    game.state = 'out'
    $.ui.status(`out of tries · the word was ${game.answer.word}`)

    return `${line} · ${revealLine(game.answer)}`
  }
  $.ui.status(line)

  return line
}

export const register: Register = on => {
  const memory: Memory = { game: undefined, last: undefined }

  on('session.start', async ($, e, next) => {
    try {
      // immediate: a guess typed while Claude works is answered then, not after the turn.
      await $.command.register({
        name: 'word',
        description: 'Guess the 5-letter word from your repo',
        argumentHint: '<guess>',
        immediate: true,
      })
    } catch {
      // The word can still be picked. The command is registered again on the next start.
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      try {
        await pick($, memory, e.turnId)
      } catch {
        memory.game = undefined
        $.ui.status(undefined)
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined) return done
    try {
      reveal($, memory)
    } catch {
      memory.game = undefined
    }

    return done
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'word' }, async ($, e) => ({ text: guess($, memory, e.args) }))
}
