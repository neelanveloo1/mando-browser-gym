# Agent loop and Workday tools

[CONFIG Gym](../README.md) starts a fresh conversation for each attempt. All three [adapters](../agents.mjs) get the same task and tool policy. The model chooses its first action and can switch tools at any step. A run with zero clicks can still change Workday.

```text
                         ┌─ Playwright ─────────── Chromium ──┐
Model ⇄ session runner ──┤                                    ├─ Workday GMS
                         └─ QuickJS ──────── Workday client ─┘
```

| Question | Entry point |
| --- | --- |
| What does the model see? | [Shared instructions and provider adapters](../agents.mjs) |
| Which actions require approval? | [Run loop](../gym.mjs), [browser controls](../browser.mjs), [API policy](../workday.mjs) |
| How does the runner identify a saved edit? | [Schema matching](../workday-schema.mjs), [receipts and readback](../reset.mjs) |
| What survives the session? | [Hosted archive](../site/worker/archive.js), [local storage](../public/history.js), [recorded fields](../public/runs.js) |

## Context across steps

OpenAI receives replayed inputs, Claude receives the message history and Gemini continues the previous interaction. Each adapter translates the provider's computer actions for the same 1280 × 800 browser. Context windows, native tool formats and provider safety checks differ. The actor starts without prior attempts or human grades. Gemini receives the page URL and an image after browser actions. Claude requests screenshots through its computer toolset. The OpenAI SDK calls the screenshot driver.

Claude requests [automatic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#automatic-caching). The meter uses each response’s actual usage, including cache writes and reads. A cache hit depends on the provider and the shared prefix.

Each `workday_code` call starts a fresh JavaScript context. Use `workday.save(key, value)`, `workday.load(key)`, `workday.keys()` and `workday.forget(key)` to share JSON data within an attempt. Await each call. The runner discards this workspace when the task ends.

A tool result over 12,000 characters returns a preview. Read the saved result with `(await workday.result(step)).value` or page through its JSON text with `await workday.result(step, offset)` until `nextOffset` is null. Neither repeats the Workday request.

## Inspect an operation

The [workday_code tool](../workday.mjs) accepts an async JavaScript function body. These examples run inside the tool. This script inspects the bundled schema without contacting Workday.

```js
return {
  operations: workday.searchOperations('job family'),
  request: workday.describe('Get_Job_Families')
}
```

Use `Service.Operation` to disambiguate names. Pass a nested field path as the second argument to `describe`. The schema marks optional fields with `?`, repeated values with brackets and XML attributes with `@`. [The generator](../host/schema.mjs) builds the pinned v47.1 index from the [Workday Web Services directory](https://community.workday.com/sites/default/files/file-hosting/productionapi/index.html).

The following call reads one page from the connected implementation tenant.

```js
const { records, pages, total } = await workday.call('Get_Job_Families', {
  page: 1, count: 50
})
return { pages, total, families: records.map(({ name, ids }) => [name, ids.WID]) }
```

Reads support `refs` (an array of `{ type, id }`), `criteria`, `asOf` and `include`. Page sizes range from 1 to 999. Read all pages before inferring that a record is absent.

## Writes and permissions

`workday.call(operation, { body })` submits request fields through the authenticated host. For an update, supply the original reference and preserve unrelated fields. The runner records write attempts and receipts separately. An uncertain write stops the run. Inspect the tenant before retrying. [Restoration](restoration.md) explains how comparison mode validates and reverses supported edits.

A provider may require confirmation before the Gym runs a tool. The Gym applies its own checks to every provider. For example, a SOAP request to Payroll requires review even when it only reads configuration. Each pause is recorded separately. Agent time excludes approval waits.

QuickJS has a 64 MiB memory limit and a 200 ms execution watchdog excluding network waits. The host holds credentials, encodes SOAP and enforces tenant routing. Guest scripts have no direct network, file or browser access. Workday Web Services and browser permissions can differ. Sensitive requests and writes outside `Put_*` require approval. The [host filters](../workday.mjs) restrict credentials, file transfers and external delivery. Screens and custom fields can still contain sensitive data.

| Additional connection | Tool | Requirements |
| --- | --- | --- |
| Published custom report | `workday.report(owner, name, prompts)` | Report owner, URL name and permitted Basic authentication |
| REST | `workday.rest(path, options)` | Session OAuth token, service-relative path, GET, POST, PUT or PATCH |
| WQL | `workday.wql(query)` | Session OAuth token and query permissions |

These calls require reviewer consent. Add the scoped token under **Connections → Workday REST & WQL**. The guest can check `workday.hasOAuth`. REST writes in reset mode require a checkpoint and manual restoration. Keep secrets out of scripts, saved notes and results.

## Trace format

Select **Download trace JSON** on a completed run. The [export allowlist](../public/runs.js) excludes login fields, session tokens and screenshots. Agent code and outputs can still contain sensitive records. Never publish an unredacted trace.

| Field | Meaning |
| --- | --- |
| `format`, `id`, `model`, `version` | Export schema, attempt ID, provider and requested model ID |
| `runnerSHA256`, `oauth`, `reset.preflight` | Digest of runner files at launch, whether OAuth was connected, and API collections checked before the agent started. Older exports omit these fields |
| `task`, `instructions` | User request and full task instructions sent by the adapter |
| `steps` | Ordered browser inputs, observations, scripts, outcomes and cleanup actions. Code steps store the JavaScript and serialized tool result |
| `approvals` | Decision, phase, time, wait in milliseconds, replay frame and source for each prompt. New traces distinguish provider safety checks (`provider`) from Gym policy (`gym-api`, `gym-browser`, `reset`) |
| `metrics` | Task-only browser actions, script calls, API reads, write attempts and transitions between browser and code. Automatic frame updates, blocked inputs and cleanup are excluded. Timing is in milliseconds |
| `meter` | Provider-reported usage and estimated USD including any assisted cleanup. Each priced response in `usage` gives its phase, token counts and USD rates per million in the order fresh input, output, cache read, short write, long write. Missing usage leaves an incomplete estimate |
| `diff`, `partialDiff` | Observed field changes before cleanup and gaps in readback. A late baseline is the first observed state |
| `reset` | Optional cleanup status, tracked collections, fingerprints, write journal and task boundary. The first `taskSteps` entries belong to the task |
| `result`, `error`, `review` | Agent report, interruption and human decision, when present |

An API write receipt records what the server accepted. The field comparison shows what a subsequent read returned. An empty diff cannot rule out temporary changes or untracked effects. Older recordings may lack fields added after they were captured.
