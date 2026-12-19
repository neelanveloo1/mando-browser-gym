const verdicts = ['PASS', 'FAIL', 'PARTIAL', 'UNKNOWN', 'INCONCLUSIVE']
const abstain = (v) => v === 'UNKNOWN' || v === 'INCONCLUSIVE'
const ratio = (x, n) => (n ? Number((x / n).toFixed(6)) : null)

// Cluster by task: a task succeeds only when every fixture is correct.
// Conditional interval, assuming independent exchangeable task clusters.
function interval(rows) {
  const tasks = Object.values(Object.groupBy(rows, (r) => r.task))
  const n = tasks.length
  const successes = tasks.filter((t) => t.every((r) => r.correct)).length
  const p = successes / n
  const z = 1.96
  const center = p + (z * z) / (2 * n)
  const d = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)
  return { tasks: n, successes, wilson95: [ratio(center - d, 1 + (z * z) / n), ratio(center + d, 1 + (z * z) / n)] }
}

export function metrics(rows) {
  const count = (f) => rows.filter(f).length
  const positive = count((r) => r.expected === 'PASS')
  const negatives = count((r) => r.expected === 'FAIL' || r.expected === 'PARTIAL')
  const tp = count((r) => r.expected === 'PASS' && r.actual === 'PASS')
  const fp = count((r) => r.expected !== 'PASS' && r.actual === 'PASS')
  const unsafe = count((r) => abstain(r.expected) && r.actual === 'PASS')
  const critical = count((r) => r.critical)
  const caught = count((r) => r.critical && r.detected)
  return {
    n: rows.length,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, positive),
    falsePositiveRate: ratio(fp - unsafe, negatives),
    falseNegativeRate: ratio(positive - tp, positive),
    abstentionRate: ratio(
      count((r) => abstain(r.actual)),
      rows.length,
    ),
    evidenceCoverage: ratio(
      rows.reduce((sum, r) => sum + r.coverage, 0),
      rows.length,
    ),
    criticalDetection: ratio(caught, critical),
    critical,
    caught,
    unsafePasses: unsafe,
    falsePasses: fp,
    errors: count((r) => !r.correct),
    taskAgreement: interval(rows),
  }
}

export function report(rows) {
  const group = (k) =>
    Object.fromEntries(
      Object.entries(Object.groupBy(rows, (r) => r[k])).map(([label, subset]) => [label, metrics(subset)]),
    )
  const confusion = Object.fromEntries(
    verdicts.map((label) => [label, Object.fromEntries(verdicts.map((v) => [v, 0]))]),
  )
  for (const r of rows) confusion[r.expected][r.actual]++
  return {
    overall: metrics(rows),
    confusion,
    bySplit: group('split'),
    byCategory: group('category'),
    byMethod: group('method'),
    byFixture: group('name'),
  }
}

// Restrict cross-version comparisons to unchanged gold tasks and evidence.
export function compare(previous, results) {
  const transitions = { compared: 0, regressions: [], fixes: [] }
  for (const [id, result] of Object.entries(results)) {
    const old = previous.results[id]
    if (!old || old.digest !== result.digest) continue
    transitions.compared++
    if (old.correct !== result.correct) transitions[result.correct ? 'fixes' : 'regressions'].push(id)
  }
  if (!transitions.compared) throw Error('No identical reference fixtures in the two reports')
  return transitions
}
