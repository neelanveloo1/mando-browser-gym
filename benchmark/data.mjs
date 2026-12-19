import { createHash } from 'node:crypto'
import { scenarios, cases } from './cases.mjs'
import { gold } from './gold.mjs'

export const benchmark = 'workday-synthetic-1'
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Serializing one line per case preserves inputs for independent audit.
export function* dataset(split) {
  for (const s of scenarios(split)) {
    const spec = gold(s.task, s.requirements)
    for (const fixture of cases(s)) {
      yield { benchmark, split: s.split, task: s.id, category: s.category, method: s.kind, spec, ...fixture }
    }
  }
}
