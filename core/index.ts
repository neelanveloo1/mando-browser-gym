import { canonical, freezeSpec, index, required, type Plan, type Criterion } from './spec.ts'
import { execute } from './predicates.ts'
export * from './spec.ts'
export * from './predicates.ts'

export type Episode = {
  before: unknown
  after: unknown
  integrity: 'verified' | 'unverified' | 'error' | 'contaminated'
}
type Verdict = 'PASS' | 'FAIL' | 'PARTIAL' | 'UNKNOWN' | 'INCONCLUSIVE'
type Finding = ReturnType<typeof execute> & Criterion & { sources: string[]; points: number; share: number }
function invalid(reason: string) {
  return { verdict: 'INCONCLUSIVE' as const, reason, reward: null, coverage: 0, confirmed: 0, checks: [] as Finding[] }
}

export function evaluate(plan: Plan, episode: Episode) {
  try {
    const { before, after, integrity } = episode
    if (integrity !== 'verified') return invalid('Episode integrity is not verified')
    const { id, baseline, versions, ...spec } = plan
    const bound = freezeSpec(spec, before)
    if (canonical(bound) !== canonical(plan)) return invalid('Specification, version or baseline mismatch')
    const a = index(before),
      b = index(after)
    if (after && typeof after === 'object' && Object.keys(after).some((k) => !a.has(k)))
      return invalid('Unbound evidence source')
    const scoped = new Set(bound.criteria.flatMap((c) => required(c.post)))
    for (const source of a.keys())
      if (!scoped.has(source) && execute({ op: 'collection', source }, a, b).verdict !== 'PASS')
        return invalid('Unverified or changed outside specification · ' + source)
    const checks: Finding[] = []
    for (const c of bound.criteria) {
      if (c.pre.some((p) => execute(p, a, a).verdict !== 'PASS')) return invalid('Unmet precondition for ' + c.id)
      const finding = execute(c.post, a, b)
      if (
        finding.verdict === 'PASS' &&
        c.dependsOn.some((d) => !checks.some((x) => x.id === d && x.verdict === 'PASS'))
      ) {
        finding.verdict = 'UNKNOWN'
        finding.reason = 'Prerequisite not verified'
      }
      checks.push({ ...c, ...finding, sources: required(c.post), points: 0, share: 0 })
    }
    const result = score(checks)
    if (bound.origin === 'generated')
      return { ...result, verdict: 'UNKNOWN' as const, reward: null, reason: 'Draft requires human validation' }
    return result
  } catch (error) {
    return invalid(error instanceof Error ? 'Invalid specification or evidence' : 'Evaluation interrupted')
  }
}

function score(checks: Finding[]) {
  const groups = new Map<string, Map<string, number>>()
  const key = (c: Finding) => canonical([c.post, c.dependsOn, c.pre])
  let total = 0
  for (const c of checks) {
    if (!groups.has(c.group)) total += c.weight
    const parts = groups.get(c.group) ?? new Map<string, number>()
    parts.set(key(c), (parts.get(key(c)) ?? 0) + 1)
    groups.set(c.group, parts)
  }
  let confirmed = 0,
    coverage = 0
  for (const c of checks) {
    const parts = groups.get(c.group)!
    c.share = c.weight / total / parts.size / parts.get(key(c))!
    if (c.verdict === 'PASS') c.points = c.share
    confirmed += c.points
    if (c.verdict !== 'UNKNOWN') coverage += c.share
  }
  const failed = checks.filter((c) => c.verdict === 'FAIL')
  const fatal = failed.some((c) => c.critical || c.constraint)
  const gaps = checks.some((c) => c.verdict === 'UNKNOWN')
  const goals = checks.filter((c) => !c.constraint)
  const goalShare = goals.reduce((sum, c) => sum + c.share, 0)
  const progress = goalShare ? goals.reduce((sum, c) => sum + c.points, 0) / goalShare : confirmed
  const verdict: Verdict = fatal
    ? 'FAIL'
    : failed.length
      ? progress > 0
        ? 'PARTIAL'
        : 'FAIL'
      : gaps
        ? 'UNKNOWN'
        : 'PASS'
  confirmed = verdict === 'PASS' ? 1 : Math.min(1 - Number.EPSILON, confirmed)
  const reward = fatal ? 0 : gaps ? null : verdict === 'PASS' ? 1 : Math.min(1 - Number.EPSILON, progress)
  const constraints = checks.filter((c) => c.constraint)
  const compliance = !constraints.length
    ? null
    : constraints.some((c) => c.verdict === 'FAIL')
      ? 'FAIL'
      : constraints.some((c) => c.verdict === 'UNKNOWN')
        ? 'UNKNOWN'
        : 'PASS'
  return {
    verdict,
    checks,
    confirmed,
    progress,
    coverage: gaps ? Math.min(1 - Number.EPSILON, coverage) : 1,
    reward,
    compliance,
  }
}
