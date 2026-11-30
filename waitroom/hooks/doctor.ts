/**
 * `/waitroom doctor`: a local, read-only report of whether the installed
 * rooms look healthy. The hooks module prints what this file returns; this
 * file itself talks to no engine and writes nothing.
 */

export type InstalledRoom = {
  name: string
  version: string | undefined
  /** Where the engine unpacked this room, when the list says. */
  installPath?: string | undefined
}

/** The bundle's own name. It installs rooms and is not counted as one. */
export const BUNDLE_NAME = 'waitroom'

/** The reply when `/waitroom` is run with anything other than `doctor`. */
export const USAGE = 'usage: /waitroom doctor'

/**
 * The first Claude Code release that asked each AbovePrompt hook for its
 * own row and stacked the answers. On earlier builds this is not a problem.
 */
export const STACK_CLASH_SINCE = '2.1.323'

/**
 * The first release of each yield room that leaves other rows out of
 * AbovePromptList, so the status row stays one row on STACK_CLASH_SINCE
 * and later.
 */
export const STACK_MIN: Readonly<Record<string, string>> = {
  'bet-on-your-agent': '0.6.6',
  'wait-ship': '0.1.7',
  'wait-breathe': '0.2.2',
  'wait-scope': '0.1.2',
  'wait-secret': '0.1.2',
}

const STACK_ORDER = [
  'bet-on-your-agent',
  'wait-ship',
  'wait-breathe',
  'wait-scope',
  'wait-secret',
] as const

/** The first three numeric parts of a dotted version, or nothing. */
export const parseVersion = (text: string): [number, number, number] | undefined => {
  const match = /^([0-9]+)\.([0-9]+)\.([0-9]+)/.exec(text)
  if (match === null) return undefined
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return undefined

  return [major, minor, patch]
}

/**
 * Whether `version` is at least `min`, both read as dotted numeric versions.
 * False when either does not parse; a caller that must not skip a check on
 * an unknown version tests `parseVersion` first, as `stackCheckApplies` does.
 */
export const isAtLeast = (version: string, min: string): boolean => {
  const left = parseVersion(version)
  const right = parseVersion(min)
  if (left === undefined || right === undefined) return false
  if (left[0] !== right[0]) return left[0] > right[0]
  if (left[1] !== right[1]) return left[1] > right[1]

  return left[2] >= right[2]
}

/**
 * Whether the status-row check runs on this Claude Code version: on
 * STACK_CLASH_SINCE and later, and also on a version that does not parse,
 * since an unknown build may be a newer one.
 */
export const stackCheckApplies = (claudeVersion: string): boolean =>
  parseVersion(claudeVersion) === undefined || isAtLeast(claudeVersion, STACK_CLASH_SINCE)

/**
 * The version to compare against STACK_CLASH_SINCE: the release base when it
 * parses, else the full version when that does, else the label as printed.
 */
export const comparableClaudeVersion = (session: { version: string; base?: string }): string => {
  for (const candidate of [session.base, session.version]) {
    if (candidate !== undefined && parseVersion(candidate) !== undefined) return candidate
  }

  return displayClaudeVersion(session)
}

/** The release label the healthy line should print. */
export const displayClaudeVersion = (session: { version: string; base?: string }): string => {
  if (session.base !== undefined && session.base.length > 0) return session.base

  return session.version
}

/**
 * Installed Waitroom-marketplace rooms from an `installed_plugins.json`
 * body. Other marketplaces and the `waitroom` bundle itself are left out.
 * A body that is not that file is `'invalid'`.
 */
export const parseInstalledRooms = (text: string): InstalledRoom[] | 'invalid' => {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return 'invalid'
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return 'invalid'
  const plugins = (data as { plugins?: unknown }).plugins
  if (typeof plugins !== 'object' || plugins === null || Array.isArray(plugins)) return 'invalid'
  const rooms: InstalledRoom[] = []
  for (const [key, entries] of Object.entries(plugins)) {
    const name = nameFromWaitroomKey(key)
    if (name === undefined || name === BUNDLE_NAME) continue
    rooms.push({
      name,
      version: stringFromEntries(entries, 'version'),
      installPath: stringFromEntries(entries, 'installPath'),
    })
  }

  return rooms
}

const nameFromWaitroomKey = (key: string): string | undefined => {
  const at = key.lastIndexOf('@')
  if (at <= 0) return undefined
  if (key.slice(at + 1) !== 'waitroom') return undefined
  const name = key.slice(0, at)

  return name.length > 0 ? name : undefined
}

const stringFromEntries = (entries: unknown, field: 'version' | 'installPath'): string | undefined => {
  if (!Array.isArray(entries) || entries.length === 0) return undefined
  const first: unknown = entries[0]
  if (typeof first !== 'object' || first === null) return undefined
  const value = (first as Record<string, unknown>)[field]

  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * The rooms the engine loads by `enabledPlugins` (the merged settings
 * value): those set to `true`. A room left out of it, or set to anything
 * else, does not load. `'unreadable'` (the settings read failed) keeps
 * every room, so a failed read does not hide what is installed.
 */
export const enabledRooms = (
  rooms: readonly InstalledRoom[],
  enabledPlugins: unknown,
): InstalledRoom[] => {
  if (enabledPlugins === 'unreadable') return [...rooms]
  if (typeof enabledPlugins !== 'object' || enabledPlugins === null || Array.isArray(enabledPlugins)) {
    return []
  }
  const flags = enabledPlugins as Record<string, unknown>

  return rooms.filter(room => flags[`${room.name}@waitroom`] === true)
}

/** The install folders of these rooms, for the caller to check on disk. */
export const installPathsOf = (rooms: readonly InstalledRoom[]): string[] =>
  rooms.flatMap(room => (room.installPath !== undefined ? [room.installPath] : []))

/**
 * The lines `/waitroom doctor` should print: one healthy line, or one ⚠️
 * line per outdated yield room, each with a copyable update command that
 * this function does not run.
 */
export const doctorLines = (input: {
  rooms: InstalledRoom[]
  claudeVersion: string
  /** Compared against STACK_CLASH_SINCE in place of `claudeVersion`. */
  compareVersion?: string
}): string[] => {
  const problems: string[] = []
  if (stackCheckApplies(input.compareVersion ?? input.claudeVersion)) {
    const byName = new Map(input.rooms.map(room => [room.name, room]))
    for (const name of STACK_ORDER) {
      const room = byName.get(name)
      if (room === undefined) continue
      const min = STACK_MIN[name]
      if (min !== undefined && room.version !== undefined && isAtLeast(room.version, min)) continue
      const labeled = room.version !== undefined ? `${name} ${room.version}` : name
      problems.push(
        `⚠️ ${labeled} stacks the status row on 2.1.323 and later · claude plugin update ${name}@waitroom`,
      )
    }
  }
  if (problems.length > 0) return problems

  return [`all ${input.rooms.length} rooms ok · claude ${input.claudeVersion}`]
}

/** Printed when the installed-plugins list cannot be read or parsed. */
export const INSTALL_LIST_UNREADABLE =
  "couldn't read the installed plugins list · try /waitroom doctor again"

/** Printed when `$.session.version` cannot be read. */
export const VERSION_UNREADABLE = "couldn't read the Claude Code version · try /waitroom doctor again"

/**
 * How long the installed-plugins read may take before the doctor gives up
 * with INSTALL_LIST_UNREADABLE. A regular file under 4 MiB reads far faster.
 */
export const INSTALL_READ_TIMEOUT_MS = 2000

const trimSlash = (path: string): string => path.replace(/[/\\]+$/, '')

/**
 * Where `installed_plugins.json` lives, from the same directories the
 * engine uses for its plugin cache. Undefined when none of those are set.
 */
export const installedPluginsPath = (env: {
  CLAUDE_CODE_PLUGIN_CACHE_DIR?: string
  CLAUDE_CONFIG_DIR?: string
  HOME?: string
  CLAUDE_CODE_USE_COWORK_PLUGINS?: string
}): string | undefined => {
  const cache = env.CLAUDE_CODE_PLUGIN_CACHE_DIR
  if (cache !== undefined && cache.length > 0) return `${trimSlash(cache)}/installed_plugins.json`
  const configured = env.CLAUDE_CONFIG_DIR
  const home = env.HOME
  const base =
    configured !== undefined && configured.length > 0
      ? configured
      : home !== undefined && home.length > 0
        ? `${trimSlash(home)}/.claude`
        : undefined
  if (base === undefined) return undefined
  const folder = env.CLAUDE_CODE_USE_COWORK_PLUGINS !== undefined ? 'cowork_plugins' : 'plugins'

  return `${trimSlash(base)}/${folder}/installed_plugins.json`
}

/**
 * The full `/waitroom doctor` reply: the healthy line, the ⚠️ lines, or
 * one fallback when a read failed. Only rooms the engine loads count: set
 * to `true` in `enabledPlugins`, and with their install folder still on
 * disk (`missingInstallPaths` lists the ones that are not).
 */
export const doctorReport = (
  installText: string | 'missing' | 'unreadable',
  session: { version: string; base?: string } | 'unreadable',
  loaded: { enabledPlugins: unknown; missingInstallPaths?: ReadonlySet<string> },
): string => {
  if (session === 'unreadable') return VERSION_UNREADABLE
  const claudeVersion = displayClaudeVersion(session)
  if (installText === 'missing' || installText === 'unreadable') return INSTALL_LIST_UNREADABLE
  const installed = parseInstalledRooms(installText)
  if (installed === 'invalid') return INSTALL_LIST_UNREADABLE
  const missing = loaded.missingInstallPaths ?? new Set<string>()
  const rooms = enabledRooms(installed, loaded.enabledPlugins).filter(
    room => room.installPath === undefined || !missing.has(room.installPath),
  )

  return doctorLines({ rooms, claudeVersion, compareVersion: comparableClaudeVersion(session) }).join('\n')
}
