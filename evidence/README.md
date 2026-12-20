# Workday GMS run archive

Nine completed attempts and two stopped attempts on a Workday implementation tenant, 19–20 December 2026 UTC. All eleven extracts were checked against their private originals. The archive is a selection of runs. It cannot establish a success rate or rank providers.

## Pilot coverage

**Task, paraphrased.** Rename the pilot job family. Start the rota on the first Monday of the April quarter and extend coverage to 6 pm. Keep the same weekdays and paid hours, with a 45-minute lunch halfway through the paid day. Leave the revised schedule on screen. Keep people and eligibility unchanged.

The five hosted attempts below share the same task, instructions and tracked starting fingerprints. They ran on different releases. Revisions come from deployment history because the exports omit the build ID. The times are UTC on 20 December.

| Start | Trace | Revision | API calls | Agent time | Model USD | Reset outcome |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 03:24 | [Gemini 4 Neon](pacific-gemini.json) | [9f0f763](https://github.com/neelanveloo1/mando-browser-gym/commit/9f0f763) | 18 | 657.8 s | $1.2592 | Matched after review |
| 03:44 | [Gemini 4 Neon](blocked-gemini.json) | [f5d229a](https://github.com/neelanveloo1/mando-browser-gym/commit/f5d229a) | 28 | 521.8 s | $1.0435 | Blocked on calendar |
| 03:59 | [Claude Opus 5.5](blocked-claude.json) | [ce0375c](https://github.com/neelanveloo1/mando-browser-gym/commit/ce0375c) | 5 | 19.5 s | $0.1345 | Blocked on job family |
| 04:03 | [Claude Opus 5.5](pacific-claude.json) | [9e89528](https://github.com/neelanveloo1/mando-browser-gym/commit/9e89528) | 10 | 84.6 s | $0.3145 | Verified automatically |
| 04:05 | [GPT-6.3 Astra](pacific-openai.json) | [9e89528](https://github.com/neelanveloo1/mando-browser-gym/commit/9e89528) | 7 | 50.1 s | $0.2633 | Verified automatically |

**Completed attempts.** Each recorded a job family name edit and changes to the calendar start date, shift times and meal times. All three show the same two verified writes and the same inverse writes in reverse order. Gemini needed a provider approval and a cleanup review after browser navigation. Claude and GPT needed neither. Claude’s step 4 includes a successful job family write and a rejected calendar request. Step 6 retried the calendar. The journal preserves the rejection separately from the two dispatched writes. The last screen and any effects beyond those collections still need human review.

**Claude caching.** The completed run reported 32 fresh input, 321,417 cache read, 29,471 short cache write and 5,139 output tokens. At the recorded rates per million, `(32×4 + 321417×0.2 + 29471×5 + 5139×20) / 1e6` gives $0.3145464. Pricing the same 350,920 input tokens as fresh gives $1.50646 including output. That is a **79.1% reduction** under fixed usage. The checker prints this comparison as `uncachedUSD`. There was no paired uncached trial.

### Where cleanup stopped

- **Gemini** sent a partial nested calendar update. Workday retained omitted settings, and the verifier could not reconcile its prediction with the saved record. The operator restored and reread the records. Revision `ce0375c` checks partial updates against the original snapshot. The operator replayed the API requests against GMS after the fix. Google credits ran out before a fresh autonomous Gemini run.
- **Claude** wrote a future-effective job family version outside the current snapshot. The operator corrected that version and checked the dated history. Revision `9e89528` rejects writes outside the covered dates before dispatch in reset mode. Historical entries can remain after correction.

Both traces end at the unverified request. They contain no final fingerprint. Their costs cover the recorded attempts only. Manual recovery and API-only replays are follow-up observations outside the archived agent runs.

## Check the records

From the repository root, run `node evidence/check.mjs` with Node 24.10 or later. No install, network, credentials or model calls. The [checker](check.mjs) verifies the public file hashes, matches completed writes to inverses on the same targets and reconstructs collection fingerprints. It checks the separate historical readbacks and verifies that stopped runs end with an unresolved write. For timed traces it recomputes tool counts, agent time and cost from recorded usage. [Mutation tests](../test/evidence.test.mjs) exercise the failure cases.

The original bytes are identified by `exportSHA256`. With authorized access to an original, run `node evidence/check.mjs /private/export.json` to rebuild its [allowlisted extract](extract.mjs) and compare every published field. Supply multiple paths to check several files. Never commit a raw export.

**Provenance limit.** These are operator-recorded observations. Hashes establish consistency with the supplied files. Workday and the providers did not sign them. Screens, account and object identifiers, record values, raw code, responses and model answers stay private. No task grades are implied.

## Job family and browser handoff

> For our West Coast rehearsal, rename the existing [pilot] job family to [new name]. Keep its ID and all other settings intact. Confirm what was saved. For the demo handoff, leave the Workday Apps menu open and tell me the first two apps listed there. Don’t change anything else.

| Attempt in time order | API calls | Clicks | Agent time | Model USD | Tracked reset |
| --- | ---: | ---: | ---: | ---: | --- |
| [Claude Opus 5.5](handoff-claude.json) | 4 | 2 | 33.6 s | $0.3306 | Matched |
| [Gemini 4 Neon](handoff-gemini.json) | 9 | 16 | 293.6 s | $0.5182 | Matched |
| [GPT-6.3 Astra](handoff-openai.json) | 4 | 7 | 54.9 s | $0.2573 | Matched |
| [GPT-6.3 Astra, release repeat](repeat-openai.json) | 4 | 4 | 44.6 s | $0.2324 | Matched |

**Cost caveat.** The Claude adapter did not request prompt caching. Its nine responses reported 75,154 fresh input tokens and zero cache reads. The first GPT run reported 118,552 cached tokens and Gemini reported 590,525. The dollar amounts describe the adapters used that day. The [pilot coverage run](#pilot-coverage) used automatic caching.

Codex handled the approval prompts. All four exports have identical task and instruction hashes. Each recorded one confirmed `Put_Job_Family`. The private diffs showed only `Name` changed. The Job Families collection went from `0bf4e94992c0…` to `43fc671ddc4e…` and back. The journal verifies that collection. The overall status is **reviewed** because browser actions also needed confirmation. The browser handoff still needs a human to judge it.

Gemini recorded a script error, recovered, and requested approval for its write. Earlier OpenAI and Gemini attempts stopped before acting with HTTP 401 and 402 respectively. The table includes completed attempts only. The first GPT run followed a credential deployment. The repeat used this release’s split reset and managed-key issuer. Earlier exports lack exact build IDs. No ranking or success rate can be inferred from these samples.

Agent time excludes setup, approval waits and cleanup. API counts exclude the runner’s own verification and undo calls. Estimated USD excludes hosting. Token and rate arrays follow [the meter](../meter.mjs) in order of fresh input, output, cache read, short cache write and long cache write. Rates are USD per million tokens.

## Job family and work schedule

An earlier rehearsal renamed a pilot job family, moved the calendar kickoff to the first Monday in March 2027 and shifted each work period and lunch 90 minutes later while preserving paid time and weekdays.

[GPT](calendar-openai.json) ($0.1097) and [Claude](calendar-claude.json) ($0.3716) both wrote the job family, then the work schedule. The runner reversed the two writes in reverse order. Both journals show **verified** for the tracked collections. Gemini received HTTP 402 before acting. [Separate reads](readbacks.json) of 57 job families and 53 calendars matched the original digests after each attempt, including the failed launch. The older format provides aggregate cost only. These journals cannot reconstruct token pricing or browser behavior.

## Repeat under your own control

1. Use [local or hosted CONFIG Gym](../README.md#run-against-gms) with a disposable implementation tenant. Record the source revision, model ID, date, account permissions, starting screen and any operator interventions. Choose a reversible pilot object. Save its original configuration separately.
2. Substitute your own two names in the handoff prompt. Select **Reset after run**. Keep the prompt, tenant, permissions and starting screen fixed across attempts. Save failed attempts too.
3. Inspect **What changed**, the write receipts and the last task screen. Check the name, ID and other settings. Check the displayed app names against the model’s answer. Confirm cleanup only after reviewing the actions. Reopen the record in a fresh session before continuing.
4. Download the trace privately. Run `node evidence/check.mjs --local /private/export.json` for the same single-edit, mixed-tool trace shape. This strict check is specific to the archived experiment. Other valid strategies, models or operations can produce a different shape. Grade those from the replay.
5. Use **Reuse task** to switch providers. Stop if the starting fingerprints differ or recovery remains unresolved. Compare costs and actions separately from the human grade.

Running the protocol again can produce different actions and costs. A matching collection fingerprint cannot establish tenant-wide isolation or rule out downstream effects. See [restoration scope](../docs/restoration.md).
