# Workday GMS development runs

On December 19–20, 2026 (UTC), nine runs finished and two stopped on a Workday implementation tenant. We checked all 11 redacted runs against their original exports. These selected runs don’t establish a success rate or a provider ranking.

## Pilot coverage

**Development only.** We changed the harness in response to failures on this task. Two of five runs required manual cleanup. The nested update fix landed at 03:56 UTC and the effective date fix at 04:02 UTC. The last two runs started at 04:03 and 04:05 UTC. These are regression examples on a known task. They cannot establish performance on unseen configurations or support a head-to-head comparison.

**Task, paraphrased**

> Rename the job family we’re using for the pilot. Starting the first Monday in April, update the work schedule so we have coverage until 6:00 PM. Keep the same workdays and paid hours. Schedule a 45-minute lunch break with equal paid time before and after lunch. Don’t change any worker assignments or eligibility rules. Leave the updated work schedule open in Workday so I can review it.

All five runs used the same task and instructions. The recorded starting fingerprints match for the two tracked collections. They do not cover effective-dated history or the rest of the tenant. The exports don’t include build IDs, so we matched each run to a release using deployment history. Start times are for December 20 in UTC.

| Start | Trace | Revision | API calls | Agent time | Model USD | Reset outcome |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 03:24 | [Gemini 4 Neon](pacific-gemini.json) | [9f0f763](https://github.com/neelanveloo1/workday-gms-config-gym/commit/9f0f763) | 18 | 657.8 s | $1.2592 | Matched after review |
| 03:44 | [Gemini 4 Neon](blocked-gemini.json) | [f5d229a](https://github.com/neelanveloo1/workday-gms-config-gym/commit/f5d229a) | 28 | 521.8 s | $1.0435 | Blocked on calendar |
| 03:59 | [Claude Opus 5.5](blocked-claude.json) | [ce0375c](https://github.com/neelanveloo1/workday-gms-config-gym/commit/ce0375c) | 5 | 19.5 s | $0.1345 | Blocked on job family |
| 04:03 | [Claude Opus 5.5](pacific-claude.json) | [9e89528](https://github.com/neelanveloo1/workday-gms-config-gym/commit/9e89528) | 10 | 84.6 s | $0.3145 | Verified automatically |
| 04:05 | [GPT-6.3 Astra](pacific-openai.json) | [9e89528](https://github.com/neelanveloo1/workday-gms-config-gym/commit/9e89528) | 7 | 50.1 s | $0.2633 | Verified automatically |

**What changed.** In all three completed runs, the agent renamed the job family and updated the start date, shift times, and meal breaks on the work schedule calendar. The gym verified both updates, then restored the calendar first and the job family second. An admin still needs to review the final screen and check for changes outside those records.

**What differed.** Gemini required approval for one action and a separate review during reset. Claude and GPT required neither. At step 4, Claude saved the job family, but the gym rejected its calendar request before sending it to Workday. Claude corrected the request at step 6. The log records the rejection separately from the two updates sent to Workday.

**Claude caching.** The completed run reported 32 fresh input, 321,417 cache read, 29,471 short cache write and 5,139 output tokens. At the recorded rates per million, `(32×4 + 321417×0.2 + 29471×5 + 5139×20) / 1e6` gives $0.3145464. Pricing the same 350,920 input tokens as fresh gives $1.50646 including output. That is a **79.1% reduction** under fixed usage. The checker prints this comparison as `uncachedUSD`. There was no paired uncached trial.

### Where cleanup stopped

- **Gemini** updated only some fields on the work schedule calendar. Workday kept the other settings, which the gym didn’t expect. The reset stopped, and the operator manually restored and verified the records. Revision `ce0375c` checks partial updates against the original snapshot. The operator replayed the API requests against GMS after the fix. Google credits ran out before a fresh autonomous Gemini run.
- **Claude** saved a future-dated change to the job family. The original snapshot covered only the current effective date. The operator corrected the future-dated entry and checked the job family history. In reset mode, revision `9e89528` blocks updates to an effective date the snapshot doesn’t cover. The correction can still appear in Workday history.

Both traces end at the unverified request. They contain no final fingerprint. Their costs cover the recorded attempts only. Manual recovery and API-only replays are follow-up observations outside the archived agent runs.

## Check the records

The archive checker knows these specific tasks, fields, and expected write sequences so it can validate the redactions. The agent runner never imports it. To compare new exports from **any** task, use the [independent test procedure](../docs/restoration.md#test-on-unseen-tasks).

From the repository root, run `node evidence/check.mjs` with Node 24.10 or later. No install, network, credentials or model calls. The [checker](check.mjs) verifies the public file hashes, matches completed writes to inverses on the same targets and reconstructs collection fingerprints. It checks the separate historical readbacks and verifies that stopped runs end with an unresolved write. For timed traces it recomputes tool counts, agent time and cost from recorded usage. [Mutation tests](../test/evidence.test.mjs) exercise the failure cases.

The original bytes are identified by `exportSHA256`. With authorized access to an original, run `node evidence/check.mjs /private/export.json` to rebuild its [allowlisted extract](extract.mjs) and compare every published field. Supply multiple paths to check several files. Never commit a raw export.

**Provenance limit.** These are operator-recorded observations. Hashes establish consistency with the supplied files. Workday and the providers did not sign them. Screens, account and object identifiers, record values, raw code, responses and model answers stay private. No task grades are implied.

## Job family and Apps menu

**Task, paraphrased**

> For the West Coast demo, rename the [pilot] job family to [new name]. Keep the job family ID and all other settings as they are. Verify the new name in Workday. Then open the Apps menu, tell me which two apps appear first, and leave the menu open for the demo.

| Attempt in time order | API calls | Clicks | Agent time | Model USD | Tracked reset |
| --- | ---: | ---: | ---: | ---: | --- |
| [Claude Opus 5.5](handoff-claude.json) | 4 | 2 | 33.6 s | $0.3306 | Matched |
| [Gemini 4 Neon](handoff-gemini.json) | 9 | 16 | 293.6 s | $0.5182 | Matched |
| [GPT-6.3 Astra](handoff-openai.json) | 4 | 7 | 54.9 s | $0.2573 | Matched |
| [GPT-6.3 Astra, release repeat](repeat-openai.json) | 4 | 4 | 44.6 s | $0.2324 | Matched |

**Cost caveat.** The Claude adapter did not request prompt caching. Its nine responses reported 75,154 fresh input tokens and zero cache reads. The first GPT run reported 118,552 cached tokens and Gemini reported 590,525. The dollar amounts describe the adapters used that day. The [pilot coverage run](#pilot-coverage) used automatic caching.

Codex handled the approval prompts. All four exports have identical task and instruction hashes. Each recorded one confirmed `Put_Job_Family`. The before-and-after comparison showed that only the `Name` field changed. The Job Families collection went from `0bf4e94992c0…` to `43fc671ddc4e…` and back. The journal verifies that collection. The overall status is **reviewed** because browser actions also needed confirmation. An admin still needs to check the Apps menu against the agent’s answer.

Gemini recorded a script error, recovered, and requested approval for its write. Earlier OpenAI and Gemini attempts stopped before acting with HTTP 401 and 402 respectively. The table includes completed attempts only. The first GPT run followed a credential deployment. The repeat used this release’s split reset and managed-key issuer. Earlier exports lack exact build IDs. No ranking or success rate can be inferred from these samples.

Agent time excludes setup, approval waits and cleanup. API counts exclude the runner’s own verification and undo calls. Estimated USD excludes hosting. Token and rate arrays follow [the meter](../meter.mjs) in order of fresh input, output, cache read, short cache write and long cache write. Rates are USD per million tokens.

## Job family and work schedule

In an earlier test, the agents renamed a pilot job family and set the work schedule start date to the first Monday in March 2027. They moved each shift and lunch break 90 minutes later without changing workdays or paid hours.

[GPT](calendar-openai.json) ($0.1097) and [Claude](calendar-claude.json) ($0.3716) updated the job family first, then the work schedule calendar. The gym restored the calendar first, then the job family. Both journals show **verified** for the tracked collections. Gemini received HTTP 402 before acting. [Separate reads](readbacks.json) of 57 job families and 53 calendars matched the original digests after each attempt, including the failed launch. The older format provides aggregate cost only. These journals cannot reconstruct token pricing or browser behavior.

## Repeat the job family test in your tenant

1. Use [local or hosted CONFIG Gym](../README.md#run-against-gms) with a disposable implementation tenant. Record the source revision, model ID, date, account permissions, starting screen and any operator interventions. Choose a test job family you can rename. Save a separate copy of its current settings.
2. Enter the current and new job family names in the Apps menu task. Select **Reset after run**. Keep the prompt, tenant, permissions and starting screen fixed across attempts. Save failed attempts too.
3. Review **What changed**, the API responses, and the last screen before reset. Check the name, ID and other settings. Check the displayed app names against the model’s answer. Confirm cleanup only after reviewing the actions. Reopen the record in a fresh session before continuing.
4. Download the trace privately. Run `node evidence/check.mjs --local /private/export.json` for the same single-edit, mixed-tool trace shape. This strict check is specific to the archived experiment. Other valid strategies, models or operations can produce a different shape. Grade those from the replay.
5. Use **Reuse task** to switch providers. Stop if the starting records differ or a previous run still needs cleanup. Compare costs and actions separately from the human grade.

Running the protocol again can produce different actions and costs. A matching collection fingerprint cannot establish tenant-wide isolation or rule out downstream effects. See [restoration scope](../docs/restoration.md).
