import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

import {
  INSTALL_LIST_UNREADABLE,
  INSTALL_READ_TIMEOUT_MS,
  USAGE,
  VERSION_UNREADABLE,
  installedPluginsPath,
} from '../hooks/doctor'
import { FIRST_SESSION_TIP, TIP_SHOWN_KEY } from '../hooks/tip'

/**
 * Stands in for the engine beneath the mod, and keeps the store and the
 * transcript lines the mod writes so a test can read both back.
 */
const engineBottom = (on: On, saved = new Map<string, unknown>()) => {
  const logged: string[] = []
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('store.get', ($, e) => ({ value: saved.get(e.key) }))
  on('store.set', ($, e) => {
    saved.set(e.key, e.value)

    return { value: undefined }
  })
  on('ui.log', ($, e) => {
    logged.push(e.text)

    return { value: undefined }
  })

  return { logged, saved }
}

const start = ($: Engine, isInteractive: boolean) =>
  $.session.start({ cwd: '/work', surface: 'terminal', isInteractive })

const CURRENT: Record<string, string> = {
  waitroom: '0.1.4',
  'bet-on-your-agent': '0.6.7',
  'wait-ship': '0.1.8',
  'wait-breathe': '0.2.3',
  'wait-ping': '0.1.2',
  'wait-scope': '0.1.3',
  'wait-secret': '0.1.3',
  'wait-notify': '0.1.1',
  'wait-anchor': '0.1.2',
  'wait-cards': '0.1.1',
  'wait-focus': '0.1.1',
  'wait-chore': '0.1.0',
}

const ROOM_NAMES = Object.keys(CURRENT)

const installDir = (name: string): string => `/iso/plugins/cache/waitroom/${name}/${CURRENT[name]}`

const installJson = (versions: Partial<Record<string, string>> = {}): string =>
  JSON.stringify({
    version: 2,
    plugins: Object.fromEntries(
      ROOM_NAMES.map(name => [
        `${name}@waitroom`,
        [{ version: versions[name] ?? CURRENT[name], scope: 'user', installPath: installDir(name) }],
      ]),
    ),
  })

const allEnabled = (): Record<string, boolean> =>
  Object.fromEntries(ROOM_NAMES.map(name => [`${name}@waitroom`, true]))

type DoctorHost = {
  installText?: string | 'missing' | 'unreadable'
  /** What `fs.stat` says the installed-plugins path is; `file` by default. */
  installKind?: 'file' | 'dir' | 'other'
  /** An `fs.read` of the list that never answers, as a FIFO with no writer. */
  installReadHangs?: boolean
  claude?: { version: string; base?: string } | 'unreadable'
  enabledPlugins?: unknown | 'unreadable'
  /** Install folders `fs.stat` reports missing. */
  goneDirs?: string[]
}

/**
 * A host for `/waitroom doctor`. The tip is already recorded so session
 * start does not write the store. Any store or filesystem write is noted
 * and refused.
 */
const doctorBottom = (on: On, host: DoctorHost = {}) => {
  const storeWrites: string[] = []
  const fileWrites: string[] = []
  const envWrites: string[] = []
  const reads: string[] = []
  const sleeps: number[] = []
  const env = { CLAUDE_CONFIG_DIR: '/iso' }
  const installPath = installedPluginsPath(env)
  const saved = new Map<string, unknown>([[TIP_SHOWN_KEY, true]])
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('store.get', ($, e) => ({ value: saved.get(e.key) }))
  on('store.set', ($, e) => {
    storeWrites.push(e.key)
    throw new Error(`doctor writes no store key: ${e.key}`)
  })
  on('fs.write', ($, e) => {
    fileWrites.push(e.path)
    throw new Error(`doctor writes no file: ${e.path}`)
  })
  on('env.set', ($, e) => {
    envWrites.push(e.name)
    throw new Error(`doctor writes no env: ${e.name}`)
  })
  on('env.get', ($, e) => {
    if (e.name === 'CLAUDE_CONFIG_DIR') return { value: env.CLAUDE_CONFIG_DIR }

    return { value: undefined }
  })
  on('session.version', () => {
    if (host.claude === 'unreadable') throw new Error('version failed')

    return { value: host.claude ?? { version: '2.1.319', base: '2.1.319' } }
  })
  on('settings.read', () => {
    if (host.enabledPlugins === 'unreadable') throw new Error('settings failed')
    const enabledPlugins = Object.hasOwn(host, 'enabledPlugins') ? host.enabledPlugins : allEnabled()

    return { value: { enabledPlugins } } as never
  })
  // The read timeout fires only when the read is meant to hang, so a
  // normal read never races a timer that already went off.
  on('clock.sleep', ($, e) => {
    sleeps.push(e.ms)
    if (host.installReadHangs === true) return { value: undefined }

    return new Promise<never>(() => {})
  })
  on('fs.stat', ($, e) => {
    if (e.path === installPath) {
      if (host.installText === 'missing') throw new Error(`ENOENT: ${e.path}`)

      return { value: { kind: host.installKind ?? 'file', size: 10, mtimeMs: 0, isLink: false } }
    }
    if (e.path.startsWith('/iso/plugins/cache/')) {
      return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    }
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('fs.exists', ($, e) => ({
    value: e.path === installPath || (e.path.startsWith('/iso/plugins/cache/') && !(host.goneDirs ?? []).includes(e.path)),
  }))
  on('fs.read', ($, e) => {
    reads.push(e.path)
    if (e.path !== installPath) throw new Error(`ENOENT: ${e.path}`)
    if (host.installText === 'missing') throw new Error(`ENOENT: ${e.path}`)
    if (host.installText === 'unreadable') throw new Error(`EACCES: ${e.path}`)
    if (host.installReadHangs === true) return new Promise<never>(() => {})

    return { value: host.installText ?? installJson() }
  })

  return { storeWrites, fileWrites, envWrites, reads, sleeps }
}

const runDoctor = ($: Engine, args = 'doctor') =>
  $.command.run({ command: 'waitroom', args } as never)

test('the first interactive session logs the tip once and records it', async ($, on) => {
  const { logged, saved } = engineBottom(on)

  await start($, true)

  expect(logged).toEqual([...FIRST_SESSION_TIP])
  expect(saved.get(TIP_SHOWN_KEY)).toBe(true)

  // The same session firing start again — a reload — does not repeat it.
  await start($, true)
  expect(logged).toEqual([...FIRST_SESSION_TIP])
})

test('a later session, store already set, logs nothing', async ($, on) => {
  const saved = new Map<string, unknown>([[TIP_SHOWN_KEY, true]])
  const { logged } = engineBottom(on, saved)

  await start($, true)

  expect(logged).toEqual([])
  expect(saved.get(TIP_SHOWN_KEY)).toBe(true)
})

test('a non-interactive start stays quiet and leaves the tip for a later interactive session', async ($, on) => {
  const { logged, saved } = engineBottom(on)

  await start($, false)

  expect(logged).toEqual([])
  expect(saved.has(TIP_SHOWN_KEY)).toBe(false)

  await start($, true)

  expect(logged).toEqual([...FIRST_SESSION_TIP])
  expect(saved.get(TIP_SHOWN_KEY)).toBe(true)

  await start($, true)
  expect(logged).toEqual([...FIRST_SESSION_TIP])
})

test('/waitroom doctor prints one healthy line and writes nothing', async ($, on) => {
  const writes = doctorBottom(on)

  await start($, false)
  const result = await runDoctor($)

  expect(result.text).toBe('all 11 rooms ok · claude 2.1.319')
  expect(writes.storeWrites).toEqual([])
  expect(writes.fileWrites).toEqual([])
  expect(writes.envWrites).toEqual([])
})

test('/waitroom doctor prints one ⚠️ line per outdated yield room and writes nothing', async ($, on) => {
  const writes = doctorBottom(on, {
    installText: installJson({ 'bet-on-your-agent': '0.6.5', 'wait-ship': '0.1.6' }),
    claude: { version: '2.1.325', base: '2.1.325' },
  })

  await start($, false)
  const result = await runDoctor($)

  expect(result.text).toBe(
    [
      '⚠️ bet-on-your-agent 0.6.5 stacks the status row on 2.1.323 and later · claude plugin update bet-on-your-agent@waitroom',
      '⚠️ wait-ship 0.1.6 stacks the status row on 2.1.323 and later · claude plugin update wait-ship@waitroom',
    ].join('\n'),
  )
  expect(writes.storeWrites).toEqual([])
  expect(writes.fileWrites).toEqual([])
  expect(writes.envWrites).toEqual([])
})

test('/waitroom without doctor prints the usage line', async ($, on) => {
  doctorBottom(on)

  await start($, false)
  expect((await runDoctor($, '')).text).toBe(USAGE)
  expect((await runDoctor($, 'status')).text).toBe(USAGE)
})

test('/waitroom doctor says so when the install list or the Claude Code version cannot be read', async ($, on) => {
  doctorBottom(on, { installText: 'missing' })
  await start($, false)
  expect((await runDoctor($)).text).toBe(INSTALL_LIST_UNREADABLE)
})

test('/waitroom doctor says so when the Claude Code version cannot be read', async ($, on) => {
  doctorBottom(on, { claude: 'unreadable' })
  await start($, false)
  expect((await runDoctor($)).text).toBe(VERSION_UNREADABLE)
})

test('/waitroom doctor counts only enabled rooms whose install folder is on disk', async ($, on) => {
  const enabledPlugins = allEnabled()
  enabledPlugins['wait-ping@waitroom'] = false
  doctorBottom(on, { enabledPlugins, goneDirs: [installDir('wait-chore')] })
  await start($, false)
  expect((await runDoctor($)).text).toBe('all 9 rooms ok · claude 2.1.319')
})

test('/waitroom doctor counts installed rooms when the settings cannot be read', async ($, on) => {
  doctorBottom(on, { enabledPlugins: 'unreadable' })
  await start($, false)
  expect((await runDoctor($)).text).toBe('all 11 rooms ok · claude 2.1.319')
})

test('/waitroom doctor does not read an installed-plugins path that is not a regular file, such as a FIFO', async ($, on) => {
  const host = doctorBottom(on, { installKind: 'other' })
  await start($, false)
  expect((await runDoctor($)).text).toBe(INSTALL_LIST_UNREADABLE)
  expect(host.reads).toEqual([])
})

test('/waitroom doctor gives up on a read that never answers and says the list could not be read', async ($, on) => {
  const host = doctorBottom(on, { installReadHangs: true })
  await start($, false)
  expect((await runDoctor($)).text).toBe(INSTALL_LIST_UNREADABLE)
  expect(host.sleeps).toEqual([INSTALL_READ_TIMEOUT_MS])
})

test('/waitroom doctor on an unparseable Claude Code version still flags an old yield room', async ($, on) => {
  doctorBottom(on, {
    installText: installJson({ 'bet-on-your-agent': '0.6.5' }),
    claude: { version: 'nightly' },
  })
  await start($, false)
  expect((await runDoctor($)).text).toBe(
    '⚠️ bet-on-your-agent 0.6.5 stacks the status row on 2.1.323 and later · claude plugin update bet-on-your-agent@waitroom',
  )
})
