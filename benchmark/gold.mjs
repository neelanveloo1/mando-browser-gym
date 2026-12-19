import { resetPlan } from '../workday-schema.mjs'

// Compile only the authored request. No fixture, post-state or evaluator access.
export function gold(task, [kind, object, , field, old, want, second, , required, target]) {
  const source = resetPlan(`Put_${object}`).read
  const lookup = target && resetPlan(`Put_${target}`).read
  const criteria = []
  const add = (id, objective, post, attributes) => {
    criteria.push({ id, group: id, objective, post: { source, ...post }, ...attributes })
  }
  const address = { wid: 'pilot', path: lookup ? [field, 'ids', 'WID'] : [field] }
  const pre = [{ source, op: 'equals', ...address, value: lookup ? 'old' : old }]
  const important = { critical: true, weight: 3, pre }
  const preserve = { constraint: true }
  if (kind === 'replace') {
    add('main', 'Remove the obsolete record', { op: 'deleted', wid: 'pilot' }, important)
    add(
      'new',
      'Create an independent successor with the requested settings',
      { op: 'created', wid: 'successor', value: { [field]: want, [second]: required } },
      { critical: true },
    )
    add(
      'scope',
      'Leave all unrelated records untouched',
      { op: 'only', allowed: ['pilot', 'successor'].map((wid) => ({ wid, paths: [['*']] })) },
      preserve,
    )
  } else {
    const date = kind === 'date' ? { date: required, datePath: [second] } : {}
    const primary = lookup
      ? { op: 'link', target: lookup, value: 'approved' }
      : { op: 'changedTo', value: want, ...date }
    add(
      'main',
      `Deliver ${field}${date.date ? ' on the correct effective date' : ''}`,
      { ...address, ...primary },
      important,
    )
    if (kind !== 'date') {
      const observed = kind === 'outcome'
      add(
        'secondary',
        `Verify ${second}`,
        {
          op: observed ? 'outcome' : 'changedTo',
          wid: 'pilot',
          path: [second],
          value: required,
        },
        observed ? { dependsOn: ['main'] } : {},
      )
    }
    add('identity', 'Keep the original record identities', { op: 'membership' }, preserve)
    add(
      'scope',
      'Change only the authorized settings',
      {
        op: 'only',
        allowed: [{ wid: 'pilot', paths: [address.path, [second]] }],
      },
      preserve,
    )
    if (lookup && source !== lookup)
      add('lookup', 'Keep the referenced catalog unchanged', { op: 'collection', source: lookup }, preserve)
  }
  add('live', 'Keep the protected live record intact', { op: 'unchanged', wid: 'live' }, preserve)
  return { task, tenant: 'benchmark-synthetic', criteria }
}
