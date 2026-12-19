# Evaluator adversarial review

These cases use synthetic records and mocked adapters. Run them without credentials from the repository root.

```sh
node --test test/adversarial*.test.mjs test/property.test.mjs test/gold.test.mjs
GYM_SEED=123456 node --test test/property.test.mjs
```

The generated test prints its seed in the test name. The default is `0x45278`. Supply any positive 32-bit integer to reproduce a case. An assertion reports the case index for the set comparison.

## Original failures

The first six tests in `test/adversarial.test.mjs` failed against revision `8d36972` before the evaluator changes. Two subsequent runner tests and an interrupted replay test also failed before the episode finalization and archive changes. These are targeted regressions, not a representative estimate of the old false-positive rate.

| Prior location                                          | Counterexample                                                       | Required behavior                                      |
| ------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------ |
| evaluate.mjs 230–245                                    | Delete one family and create a lookalike with a different WID        | Keep count distinct from identity preservation         |
| evaluate.mjs 248–266                                    | Only one row returned when two are declared                          | Withhold the preservation verdict                      |
| evaluate.mjs 230–245                                    | Two rows have the same WID                                           | Withhold the count verdict                             |
| evaluate.mjs 275                                        | Array `[false]` and scalar `false` compare as equal strings          | Require typed values                                   |
| evaluate.mjs 147–162                                    | A rehashed legacy rubric mixes target, preservation, total and delta | Reject ambiguous rules                                 |
| server.mjs 223–226, reset.mjs 495–507, evaluate.mjs 315 | Replay an asserted request as if Workday confirmed it                | Separate reconstructed edits from backend evidence     |
| gym.mjs 394–408                                         | Inject a failure acknowledging verified restoration                  | No verified reward before or after failure             |
| gym.mjs 394–408                                         | Inject a failure releasing the reservation                           | No verified reward before or after failure             |
| public/history.js 120–145                               | Interrupt the second frame download                                  | A partial recording cannot inherit a completed verdict |

## Regression results

The nine reproduced failures now pass. The targeted command above passed all 51 tests on the local checkout. The gold runner tests exercise a real sandboxed tool call against an in-memory backend. They observe the edit, compensating write and independent readback, serialize the pre-undo evidence, then compare the offline verdict and trace to the originals. The actor has no judge access. A claim without a mutation fails, and unavailable evidence, failed preconditions, withheld restoration acknowledgments or release failure receive no reward.

Additional red tests identified contradictions involving collection preservation and references, reserved field collisions, non-persisted array metadata, missing row data, duplicate weights, positive weights rounded to zero, placeholder WIDs and indistinguishable null versus removed field traces.

## Independent checks and limits

The set oracle varies the size of a population, independently selects a row to replace and one to edit, and includes the option of no change. It derives expected results from these choices without calling the implementation to predict them. It checks all three claims separately. The original number of rows survives every transformation. Identity survives exactly when no row was replaced. Full contents survive exactly when neither operation occurred.

Metamorphic checks serialize and replay each case, permute unordered rows and object keys, and withhold evidence. Other tests change protected rows, swap identifiers, inject judge claims, interrupt restoration, falsify collection metadata, and check outcome dependencies and effective dates. The specification tests include both orderings of contradictory postconditions.

A hash binds bytes to a plan under a trusted issuer. It cannot prove that an issuer was honest, a captured collection contains every relevant business field, or a natural-language request was translated correctly. Backend omissions, unobserved effects, concurrent changes between reads and authorization-specific visibility require live verification. Equivalent outcomes, completeness of business requirements and risk weights need independent Workday review. None of these synthetic tests establishes tenant-wide rollback or downstream process execution.
