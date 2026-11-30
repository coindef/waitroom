import type { EngineInterface, Register } from 'claude-code'

import {
  doctorReport,
  enabledRooms,
  INSTALL_LIST_UNREADABLE,
  INSTALL_READ_TIMEOUT_MS,
  installedPluginsPath,
  installPathsOf,
  parseInstalledRooms,
  USAGE,
} from './doctor'
import { FIRST_SESSION_TIP, shouldShowTip, TIP_SHOWN_KEY } from './tip'

const asText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

const readInstallText = async ($: EngineInterface): Promise<string | 'missing' | 'unreadable'> => {
  const path = installedPluginsPath({
    CLAUDE_CODE_PLUGIN_CACHE_DIR: asText(
      await $.env.get('CLAUDE_CODE_PLUGIN_CACHE_DIR').catch(() => undefined),
    ),
    CLAUDE_CONFIG_DIR: asText(await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)),
    HOME: asText(await $.env.get('HOME').catch(() => undefined)),
    CLAUDE_CODE_USE_COWORK_PLUGINS: asText(
      await $.env.get('CLAUDE_CODE_USE_COWORK_PLUGINS').catch(() => undefined),
    ),
  })
  if (path === undefined) return 'missing'
  try {
    // Only a regular file is read: a FIFO or a device there would hold the
    // read open. A stat a hook refuses falls through to the timed read.
    const kind = await $.fs.stat(path).then(
      stat => stat.kind,
      (error: unknown) => (isMissing(error) ? 'missing' : undefined),
    )
    if (kind === 'missing') return 'missing'
    if (kind !== undefined && kind !== 'file') return 'unreadable'
    const text = await readWithTimeout($, path, INSTALL_READ_TIMEOUT_MS)

    return typeof text === 'string' ? text : 'unreadable'
  } catch (error) {
    return isMissing(error) ? 'missing' : 'unreadable'
  }
}

const isMissing = (error: unknown): boolean =>
  (error instanceof Error ? error.message : String(error)).includes('ENOENT')

/**
 * The file's text, or `'timeout'` once `ms` have passed. A refused sleep
 * leaves the race to the read alone rather than failing it.
 */
const readWithTimeout = ($: EngineInterface, path: string, ms: number): Promise<unknown> =>
  Promise.race([
    $.fs.read(path),
    $.clock.sleep(ms).then(
      () => 'timeout' as const,
      () => new Promise<never>(() => {}),
    ),
  ])

/** The merged `enabledPlugins` value, or `'unreadable'`. */
const readEnabledPlugins = async ($: EngineInterface): Promise<unknown> => {
  try {
    return await $.settings.read({ key: 'enabledPlugins' })
  } catch {
    return 'unreadable'
  }
}

/**
 * The install folders that are no longer a folder on disk: `fs.exists`
 * says no, or `fs.stat` says it is something else. A check that fails
 * leaves the room counted.
 */
const readMissingInstallPaths = async (
  $: EngineInterface,
  paths: readonly string[],
): Promise<Set<string>> => {
  const missing = new Set<string>()
  for (const path of paths) {
    const there = await $.fs.exists(path).catch(() => true)
    const gone =
      !there ||
      (await $.fs.stat(path).then(
        stat => stat.kind !== 'dir',
        () => false,
      ))
    if (gone) missing.add(path)
  }

  return missing
}

const readClaudeVersion = async (
  $: EngineInterface,
): Promise<{ version: string; base?: string } | 'unreadable'> => {
  try {
    const session = await $.session.version()
    if (typeof session.version !== 'string' || session.version.length === 0) return 'unreadable'
    if (session.base !== undefined && typeof session.base !== 'string') {
      return { version: session.version }
    }

    return session
  } catch {
    return 'unreadable'
  }
}

export const register: Register = on => {
  /**
   * One quiet block in the transcript, the first interactive session only.
   *
   * The store is what makes "once" survive a new session and a reload:
   * `session.start` fires again when this module reloads, and `$.state` would
   * not. A non-interactive start neither logs nor spends the flag. There is
   * no pane and no row for the tip — the flag is set as the lines are
   * written, so the block does not return. `/waitroom doctor` is registered
   * here so it is listed by the first prompt.
   */
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'waitroom',
        description: 'Check that the installed rooms look healthy',
        argumentHint: 'doctor',
      })
    } catch {
      // The command is registered again on the next start.
    }

    const seen = await $.store.get(TIP_SHOWN_KEY).catch(() => undefined)
    if (shouldShowTip(e.isInteractive === true, seen)) {
      await $.store.set(TIP_SHOWN_KEY, true)
      for (const line of FIRST_SESSION_TIP) $.ui.log(line)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  /**
   * `/waitroom doctor` answers here and does not start a turn. The text it
   * returns is the reply. It only reads the installed-plugins list, the
   * merged `enabledPlugins` setting, whether each room's install folder is
   * there, and the Claude Code version. It never writes the store, the
   * settings or a file, and never runs the update command it prints.
   */
  on('command.run', { command: 'waitroom' }, async ($, e) => {
    const args = typeof e.args === 'string' ? e.args.trim() : ''
    if (args !== 'doctor') return { text: USAGE }
    try {
      const installText = await readInstallText($)
      const session = await readClaudeVersion($)
      const enabledPlugins = await readEnabledPlugins($)
      const installed =
        installText === 'missing' || installText === 'unreadable' ? 'invalid' : parseInstalledRooms(installText)
      const paths = installed === 'invalid' ? [] : installPathsOf(enabledRooms(installed, enabledPlugins))
      const missingInstallPaths = await readMissingInstallPaths($, paths)

      return { text: doctorReport(installText, session, { enabledPlugins, missingInstallPaths }) }
    } catch {
      return { text: INSTALL_LIST_UNREADABLE }
    }
  })
}
