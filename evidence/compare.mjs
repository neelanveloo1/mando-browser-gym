// Check private exports against a runner pinned before the task was chosen.
// The historical archive and its operation allowlist play no part in this check.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runnerSource } from '../host/assets.mjs'
import { coverage, sameTask } from '../public/runs.js'

export function compare(build, runs) {
  if (!/^[a-f0-9]{64}$/.test(build) || runs.length < 2)
    throw Error('Supply a pinned runner hash and at least two exports.')
  if (runs.some((r) => r?.runnerSHA256 !== build)) throw Error('Missing or different runner build.')
  if (
    runs.some(
      (r) =>
        r?.format !== 'config-gym/1' ||
        !r.end ||
        !r.task ||
        !r.tenant ||
        !r.id ||
        !r.version ||
        !r.model ||
        typeof r.oauth !== 'boolean' ||
        !Array.isArray(r.approvals) ||
        !Array.isArray(r.steps),
    )
  )
    throw Error('Expected finished CONFIG Gym exports.')
  if (new Set(runs.map((r) => r.id)).size !== runs.length) throw Error('Duplicate run.')
  if (!runs.every((r) => sameTask(r, runs[0]))) throw Error('Task, tenant or reset mode differs.')
  for (const { reset } of runs) {
    if (reset?.status !== 'verified') continue
    const proof = reset.integrity
    if (
      !Array.isArray(reset.preflight) ||
      !reset.resources?.length ||
      proof?.status !== 'verified' ||
      proof.scope !== 'tracked' ||
      !/^[a-f0-9]{64}$/.test(reset.fingerprint) ||
      proof.before !== reset.fingerprint ||
      proof.after !== proof.before
    )
      throw Error('Missing or inconsistent tracked reset evidence.')
  }
  return coverage(runs)
}

if (import.meta.main) {
  const [build, ...paths] = process.argv.slice(2)
  if ((build === 'local' || build === 'hosted') && !paths.length) {
    const local = build === 'local'
    console.log(runnerSource(join(import.meta.dirname, local ? '..' : '../host/runner'), local).sha256)
  } else {
    let runs
    try {
      runs = paths.map((path) => JSON.parse(readFileSync(path)))
      const warning = compare(build, runs)
      console.log(warning || 'Recorded conditions match. Review permissions, starting screens and outcomes manually.')
      if (warning) process.exitCode = 1
    } catch (error) {
      console.error(runs ? error.message : 'Could not read a private export.')
      process.exitCode = 1
    }
  }
}
