/**
 * wait-word copies wait-secret's key rules (hooks/secret-rules.ts). Every
 * block of that copy, after its header comment, must still appear word for
 * word in wait-secret/hooks/secret.ts. Outside `claude plugin test`, which
 * cannot read a file outside this plugin's folder.
 *
 * Run: node wait-word/tests/same-rules.mjs
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const copy = readFileSync(join(here, '../hooks/secret-rules.ts'), 'utf8')
const source = readFileSync(join(here, '../../wait-secret/hooks/secret.ts'), 'utf8')

const body = copy.slice(copy.indexOf('*/\n') + 3)
const blocks = body.split(/\n\n+/).map(block => block.trim()).filter(block => block !== '')
const missing = blocks.filter(block => !source.includes(block))

if (blocks.length < 10) {
  console.error(`only ${blocks.length} blocks found in secret-rules.ts`)
  process.exit(1)
}
for (const block of missing) console.error(`not in wait-secret/hooks/secret.ts:\n${block}\n`)
console.log(`${blocks.length - missing.length} of ${blocks.length} blocks match wait-secret\t${missing.length === 0 ? 'PASS' : 'FAIL'}`)
process.exit(missing.length === 0 ? 0 : 1)
