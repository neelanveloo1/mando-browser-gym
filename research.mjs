// Only the runner supplies evidence. Nothing here calls the actor or a judge.
import {
  evaluate,
  execute,
  freezeSpec,
  hash,
  index,
  resources,
  reviewSpec,
  validateSpec,
  versions,
} from './core/index.ts'
import { verifiedJournal } from './core/journal.ts'
import pkg from './package.json' with { type: 'json' }
export * from './core/index.ts'

export function experiment(r, scope, spec) {
  const { dependencies, devDependencies } = pkg
  const dependenciesUsed = Object.fromEntries(
    ['playwright-core', 'openai', 'zod', 'fast-xml-parser', 'quickjs-emscripten-core', '@modelcontextprotocol/sdk'].map(
      (k) => [k, dependencies[k] ?? devDependencies[k]],
    ),
  )
  return {
    versions,
    model: r.version,
    runtime: process.version,
    dependencies: dependenciesUsed,
    config: { scope, judge: r.judge, mode: spec ? 'gold' : r.judge ? 'advisory' : 'human' },
    interventions: 0,
    ...(spec && { review: reviewSpec(spec) }),
  }
}

export function goldSpec(raw, task, tenant) {
  const spec = validateSpec(raw)
  if (spec.criteria.every((c) => c.post.op === 'only')) throw Error('Permission boundaries alone cannot verify a task')
  for (const c of spec.criteria) if (c.post.op === 'collection') c.constraint = true
  if (
    spec.requirements.length &&
    reviewSpec(spec).some((x) => x.startsWith('Unmapped') || x.startsWith('No supporting'))
  )
    throw Error('Incomplete coverage')
  if (spec.origin !== 'gold' || spec.task !== task || spec.tenant !== tenant) throw Error('Task or tenant mismatch')
  for (const source of resources(spec)) {
    if (!spec.criteria.some((c) => c.post.source === source && ['only', 'collection'].includes(c.post.op)))
      throw Error('Missing permission boundary for ' + source)
  }
  return spec
}

export function bind(spec, comparison) {
  const before = comparison.baseline()
  const plan = freezeSpec(spec, before)
  const start = index(before)
  for (const c of plan.criteria)
    for (const p of c.pre) if (execute(p, start, start).verdict !== 'PASS') throw Error('Unmet precondition ' + c.id)
  return { plan, before }
}

export function replay(packet) {
  const { digest, ...body } = packet
  if (!digest || hash(body) !== digest) throw Error('Evidence checksum mismatch')
  const { plan, episode, metadata } = body,
    pin = metadata?.restoration
  const consistent =
    metadata?.integrity === episode.integrity &&
    metadata?.rubric === plan.id &&
    metadata.baseline === plan.baseline &&
    hash(metadata.versions) === hash(versions) &&
    metadata.config?.mode === 'gold' &&
    metadata.config.scope === 'auto' &&
    plan.origin === 'gold' &&
    metadata.model &&
    metadata.run &&
    pin?.status === 'verified' &&
    pin.scope === 'tracked' &&
    !!pin.before &&
    pin.before === pin.after &&
    pin.before === plan.baseline &&
    verifiedJournal(episode.before, episode.after, metadata.journal)
  return evaluate(plan, consistent ? episode : { ...episode, integrity: 'error' })
}

// Do this synchronously after release so no caller can observe provisional points.
export function finalize(r, bound, after) {
  const x = r.experiment,
    pin = r.reset?.integrity
  const verified =
    !r.error &&
    !r.reservationError &&
    !r.partialDiff &&
    !r.reset?.late &&
    pin?.status === 'verified' &&
    r.reset.status === 'verified' &&
    !!pin.before &&
    pin.before === pin.after
  x.integrity = verified
    ? 'verified'
    : r.error || r.reservationError
      ? 'error'
      : r.reset?.status === 'blocked'
        ? 'contaminated'
        : 'unverified'
  x.baseline = bound?.plan.baseline ?? pin?.before ?? null
  x.rubric = bound?.plan.id ?? r.evaluation?.plan.id ?? null
  x.elapsedMs = r.end - r.start
  x.meter = r.meter ?? null
  if (x.config.mode === 'gold') {
    if (!bound || !after)
      x.result = {
        verdict: 'INCONCLUSIVE',
        reason: 'Capture incomplete',
        reward: null,
        checks: [],
        confirmed: 0,
        coverage: 0,
      }
    else {
      const { plan, before } = bound
      if (pin?.before !== plan.baseline && x.integrity === 'verified') x.integrity = 'unverified'
      const episode = { before, after, integrity: x.integrity }
      const body = { plan, episode, metadata: { ...x, run: r.id, restoration: pin, journal: r.reset.journal } }
      x.packet = { ...body, digest: hash(body) }
      x.result = replay(x.packet)
      if (x.result.verdict === 'INCONCLUSIVE' && x.integrity === 'verified') x.integrity = 'unverified'
    }
  }
  return verified
}
