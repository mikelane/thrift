import { readFileSync } from 'node:fs'

// Adversarial QA (issue #230, run 2). The advisor's unknown answer is min(current, max): a current below `min`
// stays below it. The README's argument table must not tell a coordinator that `min` floors an unknown reading,
// and the handoff "To see whether it helped" note must stay with the handoff log table, not under "Advise records".
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const lines = readme.split('\n')
const minRow = lines.find(line => line.startsWith('| `min` |')) ?? ''
const failures: string[] = []

// A missing anchor would let both checks below pass on nothing, so each one must be found.
if (minRow === '') failures.push('README: no `| `min` |` row in the $.thrift.advise argument table')

// The row may say an unknown answer keeps `current`; it may not say min is what an unknown reading leaves or floors it at.
if (/unknown reading leaves|floors? (an )?unknown|unknown[^.|]*\b(floor|at least)\b/i.test(minRow)) {
  failures.push(`README \`min\` row says an unknown reading is floored at min, but unknown answers min(current, max): ${minRow}`)
}

const adviseHeading = readme.indexOf('#### Advise records')
const helpedNote = readme.indexOf('To see whether it helped, compare `cache_read_tokens`')
if (adviseHeading === -1) failures.push('README: no "#### Advise records" heading')
if (helpedNote === -1) failures.push('README: no "To see whether it helped, compare `cache_read_tokens`" note')
if (adviseHeading !== -1 && helpedNote > adviseHeading) {
  failures.push('README: the handoff "To see whether it helped" note sits under "#### Advise records"; it belongs with the handoff log table')
}

for (const failure of failures) console.error(failure)
process.exit(failures.length === 0 ? 0 : 1)
