/**
 * wait-secret's key and token rules, copied as they are from
 * wait-secret/hooks/secret.ts. A plugin is installed on its own and cannot
 * import another plugin's folder, so the rules are copied, not shared.
 * `node wait-word/tests/same-rules.mjs` fails when a block here no longer
 * matches wait-secret's. Edit them there first, then copy them here.
 */

/** The most added lines one turn reads, and the most of one line: a minified bundle is not a config. */
const MAX_LINES = 20_000
const MAX_LINE_CHARS = 2_000

/** A line carrying this, after `#` or `//`, is never flagged. */
export const IGNORE_MARK = /(?:#|\/\/)\s*wait-secret:\s*ignore\b/

/** A value as the card shows it: the prefix it was matched by, an ellipsis, and its last four characters. */
export const mask = (prefix: string, value: string): string => `${prefix}…${value.slice(-4)}`

/** Shannon entropy in bits per character. */
export const entropyOf = (text: string): number => {
  if (text === '') return 0
  const counts = new Map<string, number>()
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const share = count / text.length
    bits -= share * Math.log2(share)
  }

  return bits
}

/** Words that make a value a placeholder, not a key: `your-api-key-here`, `changeme`, `<token>`. */
const PLACEHOLDER = /your|example|sample|placeholder|changeme|dummy|redacted|xxxx|\*\*\*\*|<|>|\$\{|\{\{|process\.env|os\.environ/i

/**
 * Whether a free-form value (one no known prefix vouches for) reads like a
 * secret: long enough, letters and digits mixed, varied enough, and not a
 * placeholder, a reference to an environment variable, or a path.
 */
export const looksRandom = (value: string): boolean => {
  if (value.length < 16 || PLACEHOLDER.test(value) || value.startsWith('$')) return false
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return false
  if (/^[\w.-]*\/[\w./-]*$/.test(value) && !/[+=]/.test(value)) return false

  return entropyOf(value) >= 3.5
}

/** A value with a known prefix still has to vary: `sk-xxxxxxxxxxxxxxxxxxxx` is a placeholder. */
const varied = (body: string): boolean => new Set(body).size >= 6 && !PLACEHOLDER.test(body)

// ---------------------------------------------------------------------------
// The rules: eight of them, first match on a line wins
// ---------------------------------------------------------------------------

type Found = { masked: string; kind: string }

type Rule = { name: string; find: (text: string, isEnvFile: boolean) => Found | undefined }

/** A rule for a token with a known prefix: the prefix shown, the rest masked to its last four. */
const prefixed = (name: string, kind: string, pattern: RegExp, shown: (match: string) => string): Rule => ({
  name,
  find: text => {
    for (const match of text.matchAll(pattern)) {
      const value = match[0]
      const prefix = shown(value)
      if (varied(value.slice(prefix.length))) return { masked: mask(prefix, value), kind }
    }

    return undefined
  },
})

const ASSIGNMENT =
  /([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|passw(?:or)?d|credential|auth[_-]?key)[A-Za-z0-9_]*)["']?\s*(?::=|=>|[:=])\s*["'`]?([A-Za-z0-9_\-+/=.~]{16,})/gi

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']?([^\s"'#]+)/

export const RULES: readonly Rule[] = [
  prefixed('anthropic', 'Anthropic key?', /\bsk-ant-[A-Za-z0-9_-]{20,}/g, () => 'sk-ant-'),
  prefixed('openai', 'OpenAI key?', /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}/g, () => 'sk-'),
  prefixed('aws', 'AWS key?', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, value => value.slice(0, 4)),
  prefixed('github', 'GitHub token?', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g, value =>
    value.startsWith('github_pat_') ? 'github_pat_' : value.slice(0, 4),
  ),
  prefixed('slack', 'Slack token?', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, value => value.slice(0, 5)),
  {
    name: 'private-key',
    find: text =>
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(text)
        ? { masked: '-----BEGIN … PRIVATE KEY-----', kind: 'private key?' }
        : undefined,
  },
  {
    name: 'env',
    find: (text, isEnvFile) => {
      if (!isEnvFile) return undefined
      const match = ENV_LINE.exec(text)
      const [, name = '', value = ''] = match ?? []

      return match !== null && looksRandom(value) ? { masked: mask(`${name}=`, value), kind: 'env value?' } : undefined
    },
  },
  {
    name: 'assignment',
    find: text => {
      for (const match of text.matchAll(ASSIGNMENT)) {
        const [, name = '', value = ''] = match
        if (looksRandom(value)) return { masked: mask(`${name}=`, value), kind: 'API key?' }
      }

      return undefined
    },
  },
]

/** `.env`, `.env.local`, `prod.env`: a file whose every line is `KEY=value`. `.env.example` is a template. */
export const isEnvFile = (path: string): boolean => {
  const name = path.split('/').at(-1) ?? ''
  if (/\.(?:example|sample|template|dist)$/i.test(name)) return false

  return /^\.env(?:\..+)?$/i.test(name) || /\.env$/i.test(name)
}

/** What one added line looks like, or undefined: ignored, or no rule matches. */
export const scanLine = (text: string, envFile = false): Found | undefined => {
  const line = text.slice(0, MAX_LINE_CHARS)
  if (IGNORE_MARK.test(line)) return undefined
  for (const rule of RULES) {
    const found = rule.find(line, envFile)
    if (found !== undefined) return found
  }

  return undefined
}

/**
 * Splits `git ls-files -z` output into paths. NUL is the only separator and
 * nothing is trimmed: a name may begin or end with a space.
 */
export const splitNul = (output: string): string[] => output.split('\0').filter(path => path !== '')
