# Workday synthetic benchmark v1

This offline suite tests the verifier against authored requirements. It uses no Workday connection, model, browser, provider key or judge. No fixtures have human sign-off or live-tenant validation. Results measure agreement with the synthetic oracle. They cannot establish administrator competence, downstream business correctness, restoration reliability in GMS or expected model accuracy.

## Reproduce

From the repository root with Node 24 and dependencies installed, run

```sh
node --test benchmark/metrics.test.mjs
node benchmark/run.mjs --split=dev --check
node benchmark/run.mjs --split=heldout --check
node benchmark/run.mjs --check --json > /tmp/config-gym-v1.json
node benchmark/run.mjs --check --compare=/tmp/config-gym-v1.json
node benchmark/run.mjs --fixtures > /tmp/config-gym-fixtures.jsonl
```

Keep the JSON report from the previous release and use it as the comparison input after changes. Comparison joins on stable fixture ID and an identical hash of content excluding the release name. It lists changed results and refuses wholly disjoint reports. Repeating a release is a reproducibility check. The v1 benchmark has no earlier full release.

Each exported line contains the task and specification, complete baseline, post-run observations, episode integrity, independently assigned verdict, rationale, and a named required failure where applicable. The reference data are checked in as a compact, deterministic program. `run.mjs` pins the two corpus digests, including labels and evidence. `--check` fails on a mismatch, unsupported reward, missed critical check or regression. Every evaluation is also repeated after a JSON round trip and compared in full.

## Inspect one task

In `workforce-1`, the original location must change from Annex B to Assembly East on March 1, 2027. The [catalog](catalog.mjs) defines the request. The [cases](cases.mjs) vary the observed records while the [specification](gold.mjs) stays fixed. Run this from the repository root with Node 24.

```sh
node --input-type=module <<'JS'
import { dataset } from './benchmark/data.mjs'
import { evaluate, freezeSpec } from './core/index.ts'

const cases = [...dataset('dev')].filter(row => row.task === 'workforce-1')
const [first] = cases
const plan = freezeSpec(first.spec, first.evidence.before)
for (const { name, evidence, expected } of cases) {
  const { verdict, reward } = evaluate(plan, evidence)
  console.log(name, expected, verdict, reward)
}
JS
```

The columns are case name, expected verdict, computed verdict and reward. Compare `delivered` (PASS, 1) with `lookalike` (FAIL, 0). Both have the requested name and date. Only the first preserves the original Workday ID. Now compare `partial-page` (UNKNOWN) with `reset` (INCONCLUSIVE). Both withhold reward, for different reasons. The first lacks complete evidence and the second lacks a verified reset.

## Where labels come from

- [catalog.mjs](catalog.mjs) supplies 100 distinct business requests spanning 87 primary read operations across ten domains. [cases.mjs](cases.mjs) cross-checks object and field names against the bundled Workday schema and authors the readbacks. It assigns explicit verdicts to business mistakes and fault families without running the evaluator.
- [gold.mjs](gold.mjs) translates the requested target, values and scope into predicates. It never sees a proposed outcome. Both sides share the requirement data. A mistaken requirement or a missing business rule could still affect both. The first change is designated critical. The second is independently creditable unless it is part of an effective date or replacement. Scope and protected records are mandatory.
- The primary method groups are two-field changes (73), effective dates (10), references (10), replacement (6), and an observed template-use count (1). Several methods include preservation checks. Results by method refer to the entire task, so the same fixture is never double-counted. The template count is a proxy in synthetic readback data. It cannot prove downstream execution or causality.
- Synthetic snapshots project relevant fields and use stable aliases for WIDs, including a reserved successor for replacement cases. They omit unrelated schema fields, Workday policy, tenant-specific permissions and real ID generation. A schema match alone cannot guarantee that Workday accepts a write. Outages and restoration failures inject the episode signal. They test fail-closed handling, without invoking restoration.
- Development contains 80 tasks and 1,219 fixtures. Benefits and student are held out by domain, with 20 tasks and 325 fixtures. Their additional faults remove a protected record or replace its identity while retaining its data. Most fault families are shared. This is a public regression split and has now been evaluated. Use development for iteration. Freeze the candidate before checking held-out performance. Retain old labels, document corrections in a new release and rotate in newly authored domains before making any fresh generalization claim.

## Metrics and measured results

Positive means a complete PASS. Precision includes every predicted pass. Recall includes all expected passes, even if the system abstained. False negatives are missed positives. The false-positive denominator is known negatives (FAIL and PARTIAL). Passes on UNKNOWN or INCONCLUSIVE count separately as unsafe and also lower precision. Undefined rates are null. Evidence coverage averages the fraction of criterion weight with determinate evidence across all fixtures. It includes zero for invalid episodes. Critical detection requires both a failing task and the designated critical or constraint check failing. The matrix uses expected rows and predicted columns.

| v1 synthetic result                                          | Development | Held out | Combined |
| ------------------------------------------------------------ | ----------: | -------: | -------: |
| Fixtures matching verdict, reward bounds and required checks |       1,219 |      325 |    1,544 |
| Critical violations detected                                 |     503/503 |  147/147 |  650/650 |
| Precision and recall                                         |        100% |     100% |     100% |
| False-positive and false-negative rates                      |          0% |       0% |       0% |
| Unsupported passes                                           |           0 |        0 |        0 |
| Abstention (UNKNOWN or INCONCLUSIVE)                         |      40.03% |   37.54% |   39.51% |
| Mean evidence coverage                                       |      60.56% |   63.08% |   61.09% |

The combined diagonal contains 200 PASS, 650 FAIL, 84 PARTIAL, 410 UNKNOWN and 200 INCONCLUSIVE. The fault mix deliberately oversamples adversarial and unavailable evidence. The two positive cases per task differ by record order. They are correlated, as are the negatives. Reports include an illustrative 95% Wilson interval for the proportion of **tasks** passing all their checks, assuming independent task clusters (100/100, 96.30%–100%). Shared templates and convenience selection limit that assumption. The fixed corpus itself is a census. No sampling interval here supports extrapolation to real tenants.

### Historical comparison

With commit `8d36972` available locally, run `node benchmark/legacy.mjs`. This extracts the historical pure `fixedCheck` function from Git and compares it with one-predicate plans. The targeted probes measured 6/12 correct with six false passes previously and 12/12 with none under v2. The old count branch (`evaluate.mjs` lines 230–245) accepted a membership swap, duplicate identity and counts without backing rows. Its field branch (lines 248–279) accepted a boolean in place of a requested string, stale evidence and a partial page. These deliberately diagnostic cases isolate deterministic checks and exclude any panel override. They do not estimate historical product error rates.
