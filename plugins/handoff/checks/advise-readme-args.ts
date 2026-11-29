import { readFileSync } from 'node:fs'

// Adversarial QA (issue #230, run 4). 038851f renamed the advise argument `ceiling` to `ceilingPercent`, and the advisor
// now ignores a `ceiling` key. The README argument table is what a coordinator copies its call from, so each row must name
// a key of ThriftAdviseArgs in types/index.d.ts, and every key must have a row. A stale `ceiling` row would have a
// coordinator pass a key that is silently dropped, so its ceiling stays at the default 80.
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const types = readFileSync(new URL('../types/index.d.ts', import.meta.url), 'utf8')
const failures: string[] = []

const argsBlock = /export type ThriftAdviseArgs = \{([^}]*)\}/.exec(types)?.[1] ?? ''
const typeKeys = [...argsBlock.matchAll(/^\s*(\w+)\??:/gm)].map(match => match[1])
if (typeKeys.length === 0) failures.push('types/index.d.ts: no keys found in ThriftAdviseArgs')

const lines = readme.split('\n')
const header = lines.indexOf('| Argument | Default | Meaning |')
if (header === -1) failures.push('README: no "| Argument | Default | Meaning |" table for $.thrift.advise')
const tableRows = header === -1 ? [] : lines.slice(header + 2)
const endOfTable = tableRows.findIndex(line => !line.startsWith('|'))
const rows = endOfTable === -1 ? tableRows : tableRows.slice(0, endOfTable)
const readmeKeys = rows.map(row => /^\| `(\w+)` \|/.exec(row)?.[1] ?? row)

for (const key of readmeKeys) {
  if (!typeKeys.includes(key)) failures.push(`README argument table names \`${key}\`, which is not a key of ThriftAdviseArgs (${typeKeys.join(', ')})`)
}
for (const key of typeKeys) {
  if (!readmeKeys.includes(key)) failures.push(`README argument table has no row for \`${key}\``)
}

for (const failure of failures) console.error(failure)
process.exit(failures.length === 0 ? 0 : 1)
