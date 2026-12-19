# CONFIG Gym engineering audit

**Decision**  Suitable for offline evaluation research and consultant walkthroughs with synthetic records. Production reward use still requires independent administrator validation, trusted evidence storage and validation on isolated Workday tenants. This pass made no live tenant changes, external model calls or deployments.

## Reproduced failures and repairs

The baseline is Git revision `8d36972`. The first column uses original line numbers. [Adversarial cases](adversarial.md) include the failing inputs. The prior code passed its complete test suite.

| Original location | Observed risk | Current control |
| --- | --- | --- |
| evaluate.mjs 230–245 | A replacement at the same count earned preservation credit. Totals alone could stand in for evidence | core/predicates.ts 50 and evaluate.mjs 258 bind distinct checks to validated record sets. Legacy zero deltas compare the whole collection |
| evaluate.mjs 248–279 | Incomplete snapshots and coerced values could match | core/spec.ts 206 and core/predicates.ts 50 require unique WIDs, complete projections and exact types |
| evaluate.mjs 147–162 | A self-consistent hash could conceal contradictory or ungrounded goals | core/spec.ts 75, 161 and 235 check typed predicates, quote coverage, dependency order and incompatible assertions. Generated specifications remain advisory |
| server.mjs 223–226 and reset.mjs 495–507 | Reconstructed requests could supply proof of the end state | evaluate.mjs 322 and 442 keep reconstructed checks unverified. research.mjs 61 validates gold packets independently |
| gym.mjs 394–408 | Results were available before release, including after failed restoration | gym.mjs 438–469 captures observations before cleanup. research.mjs 86 waits for final integrity before credit |
| public/history.js 120–145 | Interrupted frame storage could inherit the complete run's grade | Partial archives clear the result, research packet, evaluation, regrade, integrity and review |
| workday.mjs 172–248 | Coerced counts, ambiguous references, truncated XML, page mismatches and trimming obscured differences | workday.mjs 180–276 validates XML, counts, response page, IDs and exact field text |
| reset.mjs 35–71, 273–315 and 331–438 | Shared mutable reads, target-only comparisons, repeated cleanup and order-dependent rollback | reset.mjs 35, 167, 382 and 432 validate detached snapshots, fence writes and compare readbacks. restoration.ts orders inverses. core/journal.ts checks the digest chain |
| reset.mjs 202–210 and site/worker/index.js 139–180 | Stale owners and partial verification could clear unresolved work | site/worker/index.js 139–208 binds reservations to attempts and clears matching pins atomically. Interrupted comparisons require recovery across tasks |

Independent engineering, restoration, benchmark and adversarial reviews also surfaced reserved field collisions, partial credit for unchanged guardrails, repeated checks, tampered restoration metadata and untracked side effects. Regression cases cover these before acceptance. A link requires its actual target to exist. The test suite caught and corrected an intermediate change that incorrectly classified a missing target as unrelated contamination.

## Measurements

Fresh directories, separate root and host lockfile installs, Node 24.10.0. Local Chromium used installed Chrome with fixture pages, simulated SOAP and provider responses. The build and in-memory hosted Worker session tests passed. GitHub-hosted Actions and deployed D1 were not exercised.

| Measure | Baseline | Current |
| --- | ---: | ---: |
| Application tests | 116/116 | 215/215 |
| Same targeted verifier probes | 6/12 | 12/12 |
| False passes on those probes | 6 | 0 |
| Synthetic execution fixtures | No equivalent suite | 1,544/1,544 matched |
| Critical violations detected | Unmeasured | 650/650 |
| Unsafe passes on incomplete or invalid evidence | Unmeasured | 0 |
| Repeated full evaluation trace matches | Unmeasured | 1,544/1,544 |
| Deterministic core branch coverage | Unmeasured | 98.57% |
| Core predicate mutants detected | Unmeasured | 139/139 |

The 12 historical probes target known hazards. They do not estimate general accuracy. Four existing evaluator fixtures now provide complete WID-bearing records in place of unsupported counts or incomplete projections. Chrome checks now expect scoped restoration language and an unverified regrade from reconstructed edits. The test also exercises the same gold file shipped in the guide and verifies its downloaded packet after reload.

The [benchmark](../benchmark/README.md) covers 100 synthetic tasks across ten domains. It contains 200 complete successes, 650 failures, 84 partial outcomes, 410 unknowns and 200 inconclusive episodes. Precision and recall were 100%, with 0% false positives and false negatives. **Abstention was 39.51% and mean evidence coverage was 61.09%.** Three additional metric tests passed. All 325 public held-out fixtures matched. They are now exposed. A rerun compared 1,544 unchanged cases with zero regressions. There is no historical full benchmark to compare. Task overlap, templated errors and synthetic labels preclude enterprise accuracy claims.

### Reproduce the gates

```sh
npm ci --ignore-scripts
npm ci --prefix host --ignore-scripts
npm run check
GYM_SEED=123456 npm run property
npm run browser
npm run test:e2e
npm run mutation
node benchmark/legacy.mjs
node benchmark/run.mjs --check --json > /tmp/gym-report.json
node benchmark/run.mjs --check --compare=/tmp/gym-report.json
```

The historical probe needs the baseline commit locally. The default property seed is 283256. All 28 property cases passed again with 123456. The independent replay CLI reproduced a two-check synthetic PASS with reward 1. The CI workflow uses the lockfiles, runs a build through the application suite, verifies the Worker, runs browser tests and retains a synthetic report. Mutation testing runs on the weekly schedule and manual dispatch. No production secrets are needed.

The coverage gate measures all files in `core/*.ts`, including specification validation and receipt verification. The predicate and scoring files each recorded 100% branch coverage. The first mutation run detected 112/139 faults. Additional independent presence, type, absence and transition assertions caught the survivors. The [mutation harness](../scripts/mutation.mjs) replaces comparison and logical operators, changes subtraction, removes negations, toggles booleans and forces both branches of each if statement in `core/predicates.ts`. It checks the unmodified control, isolates every mutant, fails on harness failures and requires at least 90%. No generated mutants were discarded. This score excludes other files, string substitutions, arbitrary replacement algorithms and operators outside that defined set. It measures one set of fault models.

## Release boundaries

- [Gold mode](evaluation.md) is the path for deterministic offline replay. Prior recordings and model advice do not gain training labels through migration. Gold import assumes a trusted author. Quotes and schemas cannot determine whether the human specified the right business rule. Validate downstream scenarios, alternate implementations and weights against independently adjudicated Workday tasks.
- Verification covers captured records visible to the chosen account. Workday may omit fields, apply asynchronous changes or trigger irreversible processes. Another client can write between reads. Use disposable tenants and inspect process history for tasks requiring stronger guarantees. Browser-only restoration stays manual.
- The local database is transient. Hosted recovery requires [migration 0005](../site/drizzle/0005_restore_fencing.sql), fresh compatible runners and a staging exercise of crash recovery and concurrent writers. No hosting state was changed.
- Treat exported evidence as sensitive. Use a trusted capture and retention system before consuming external packets. A checksum cannot authenticate someone else's archive. Reconcile estimates with provider invoices separately. No live model ranking or billing inference follows from these tests.
