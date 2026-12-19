# Evaluate a run

A business task, an observed configuration, and an administrator's judgment are separate records. Human grading remains the default. A reviewer can disagree with the code or a panel without overwriting the evidence or changing the computed reward.

## Choose the evidence standard

| Mode | What is saved | How to interpret it |
| --- | --- | --- |
| Human only | Replay, observed differences, costs, restoration status and your decision | Consultant adjudication |
| Optional model or panel | The preceding data plus a generated rubric, record checks, citations and votes | Advice. No training reward |
| Gold specification | A reviewed specification, the tracked records before and after the actor, journal, restoration fingerprints and computed trace | Deterministic checks over the declared scope. Review the specification and provenance before using a reward |

For an offline walkthrough, run `npm run test:e2e`. The test uses the [example specification](example.json), changes a fixture training type, restores the record, reloads the history, downloads the evidence and compares the replayed result. The example is synthetic. Its WID and tenant are placeholders.

For a provisioned test tenant, have an independent Workday administrator specify acceptance criteria, objectives, risk and mutation boundaries before execution. Fill in the exact task, tenant, service-qualified reads, WIDs and paths from that tenant. Use synthetic data. Select **Review → Gold specification** and upload a file or paste its JSON. Confirm **Reset after run**. Only comparison-supported read operations can be predeclared. Gold mode rejects missing boundaries, an incorrect tenant or prompt, and failed preconditions. These checks do not authorize writes or bypass an approval.

In the finished run, inspect **What changed**, the agent report, each gold check, and **Run details**. Compare the last task screen and the persisted values. The second snapshot is taken before cleanup. The restoration fingerprint is measured after cleanup. Save your own Pass or Fail decision independently. Supply the same reviewed JSON again for a retry. Use the same version and baseline.

## Compare models

Write down the acceptance criteria before the first attempt. Use **Reuse task** and change only the model. Check the task, rubric ID, tracked collections and starting fingerprint in both replays. Report setup, agent work, reviewer waits and cleanup separately. A provider rejection before the first action is unscored.

For AI review, select one provider or **Independent panel**. The panel uses all saved and connected providers and requires at least two. Each receives the task, configuration evidence, the final screen when available and the anonymized answer. Each call is metered.

- The [evaluator](../evaluate.mjs) selects a rubric author deterministically from the task and available providers. A second context maps criteria to Workday reads. The [browser](../public/history.js) caches the rubric by version, tenant and trimmed prompt.
- Judges inspect the same captured records in separate read-only contexts. They receive no actor ID, cost or action history. Answer style can reveal authorship. A valid quotation establishes that a value exists. A reviewer must still decide whether it supports the claim.
- Under `records-v1`, computed checks determine record credit. Votes stay advisory. **Past runs → Judge calibration** compares the latest assessment per judge with saved human grades. Count abstentions separately from false passes and false failures.
- **Regrade with panel** checks the starting fingerprint and reconstructs supported edits in memory. It never resubmits the writes. Reconstructed results remain unverified.

## What is frozen

[The contract](../core/spec.ts) parses strict JSON, rejects unexpected fields, orders dependencies and fingerprints the specification, task, tenant, normalized baseline and versions. The record order and object key order are irrelevant. Arrays inside a record retain order. The schema assumes complete records visible to the chosen integration account. A field hidden without any omission indicator cannot be independently detected.

- Each criterion supplies `id`, `group`, `objective` and `post`. Optional `pre` predicates must hold on the original records. `dependsOn` lists earlier logical outcomes. This proves the joint postconditions, not the chronological order of clicks.
- `weight` defaults to one per group. Set `critical` for an indispensable outcome, and `constraint` for a business invariant. Both default to false. A gold runner requires a collection protection policy for every source. Permission checks are always constraints.
- Add `requirements` with exact task quotes and map each criterion using `covers`. Missing references, uncovered requirements, duplicate IDs, inconsistent weights, contradictory assertions, forbidden mutations and cycles are rejected. When an inventory is supplied, gold import also checks for unaccounted text and unsupported mappings. Omitted inventories produce a warning. These checks cannot establish semantic completeness. Require an administrator to review the quote mappings and any assumptions.
- The method is the executable `op`. Its source, WID, paths and reference target specify the required evidence. Each required collection needs a complete, non-stale snapshot with one record per WID, consistent totals and usable data. The inventory and focus of analysis are frozen before any actor call.
- The optional AI author works from the task. A separate read-only context proposes evidence locations. The runner binds supported checks to stable identities before action. Unresolvable checks remain explicit gaps. Every generated plan stays advisory. The versioned local rubric cache starts a new series for v2. Legacy zero-delta preservation checks require whole-collection equality. Reconstructed edits never establish verified outcomes.

### Predicate reference

Paths are arrays relative to `data`. Scalar types matter. Workday SOAP values often arrive as strings. Gold criteria should match the actual projection.

| Operation | Evidence required |
| --- | --- |
| `equals` | Existing WID and exact typed value at the selected path |
| `changedTo` | An observed prior value that differs and an exact final value |
| `created`, `deleted` | A specific WID crossing the existence boundary. An optional creation value requires exact data. A newly assigned unpredictable WID needs another form of evidence or human review |
| `absent` | Missing WID, or absent property on a present parent when a path is supplied |
| `unchanged` | Same original WID and entire captured record, including IDs and label |
| `membership`, `collection` | Identical WID sets, or identical sets and records respectively |
| `count`, `delta` | Absolute number or net change. Zero delta additionally requires identical membership. Neither establishes preserved field values |
| `unique` | Distinct observed scalar keys. Supply the exact business key and a separate existence check if required |
| `link` | Scalar reference equals the requested WID and the target collection contains it |
| `only` | All differences must match the allowed WID and exact path. Unlisted mutations are forbidden. Use `["$name"]` for the display label, `["$ids","Some_ID"]` for a named identifier, and `["*"]` only to allow the whole named row including addition or removal |
| `outcome` | A separate observed transition. Select an independently meaningful downstream record. A proxy field never establishes causality |
| `unknown` | An explicit gap. No points |

An optional `date` and `datePath` together check an exact visible ISO calendar date on a field or link predicate. Historical effective-dated timelines and pending business processes require independent observations. For a delayed outcome, leave the result unknown until that evidence exists.

## Scoring and replay

[Scoring](../core/index.ts) divides each group's weight among distinct checks and divides repeated checks' share among their copies. Evidence coverage counts conclusive checks over all weight. Confirmed weight includes satisfied constraints. Task progress uses objective weight separately when objectives exist. Coverage, constraint compliance, intervention count, runtime, tokens and estimated spend are separate dimensions. Missing billing data stays missing. No efficiency term enters the reward.

| Result | Meaning | Reward |
| --- | --- | --- |
| PASS | All checks verified | 1 |
| FAIL | A critical or constraint failure, or failure without any achieved objective | 0 for a fatal failure or fully observed failure |
| PARTIAL | Achieved objectives and nonfatal failures | Fraction of objective weight completed if fully observed |
| UNKNOWN | Open evidence gaps without a decisive failure, or a generated draft | null |
| INCONCLUSIVE | Bad binding, infrastructure error, unverified integrity, failed precondition or failed release | null |

Any open check withholds a positive reward. A decisive critical violation still scores zero. A dependent check cannot earn credit through an unverified prerequisite. Failure to restore or independently verify tracked records invalidates the episode. Browser-only changes require review. See [recovery](restoration.md).

Use **Download evidence JSON** on a gold run. In the matching code checkout run `npm run --silent replay -- /private/path/evidence.json`. This checks packet integrity and replays the deterministic evaluation without network access. The trace includes expected predicates, observations, reasons, sources, dependencies and weight. Reconstructed v1 regrades remain separate from this path. Never submit a replay packet to Workday.

The evidence file and the local browser archive contain full tracked records in gold mode. Keep them private. Delete test histories and exports under your retention policy. Checksums detect corruption and mismatches. Anyone who can rewrite a packet can recompute checksums. Keep trusted originals, independent attestation and access controls outside the actor's reach before accepting externally supplied training data.
