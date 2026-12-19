# Agent loop and Workday tools

[CONFIG Gym](../README.md) starts a fresh conversation for each attempt. All three [adapters](../agents.mjs) get the same task and tool policy. The model chooses its first action and can switch tools at any step. A run with zero clicks can still change Workday.

```text
                         ┌─ Playwright ─────────── Chromium ──┐
Model ⇄ session runner ──┤                                    ├─ Workday GMS
                         └─ MCP ── QuickJS ── Workday client ─┘
```

| Question | Entry point |
| --- | --- |
| What does the model see? | [Shared instructions and provider adapters](../agents.mjs) |
| Which actions require approval? | [Run loop](../gym.mjs), [browser controls](../browser.mjs), [API policy](../workday.mjs) |
| How does the runner identify a saved edit? | [Schema matching](../workday-schema.mjs), [receipts and readback](../reset.mjs) |
| What survives the session? | [Replay storage](../public/history.js), [recorded fields](../public/runs.js) |
| How is a result computed? | [Evidence binding](../research.mjs), [predicates](../core/predicates.ts), [scoring](../core/index.ts) |

## Context across steps

OpenAI receives replayed inputs, Claude receives the message history and Gemini continues the previous interaction. Each adapter translates the provider's computer actions for the same 1280 × 800 browser. Context windows, native tool formats and provider safety checks differ. The actor has no access to prior attempts, human grades or a gold specification.

Each `workday_code` call starts a fresh JavaScript context. Use `workday.save(key, value)`, `workday.load(key)`, `workday.keys()` and `workday.forget(key)` to share JSON data within an attempt. Await each call. The runner discards this workspace before evaluation.

A tool result over 12,000 characters returns a preview. Read the saved result with `(await workday.result(step)).value` or page through its JSON text with `await workday.result(step, offset)` until `nextOffset` is null. Neither repeats the Workday request.

## Inspect an operation

The [MCP tool](../workday.mjs) accepts an async JavaScript function body. These examples run inside the tool. This script inspects the bundled schema without contacting Workday.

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

QuickJS has a 64 MiB memory limit and a 200 ms execution watchdog excluding network waits. The host holds credentials, encodes SOAP and enforces tenant routing. Guest scripts have no direct network, file or browser access. Workday Web Services and browser permissions can differ. Sensitive requests and writes outside `Put_*` require approval. The [host filters](../workday.mjs) restrict credentials, file transfers and external delivery. Screens and custom fields can still contain sensitive data.

| Additional connection | Tool | Requirements |
| --- | --- | --- |
| Published custom report | `workday.report(owner, name, prompts)` | Report owner, URL name and permitted Basic authentication |
| REST | `workday.rest(path, options)` | Session OAuth token, service-relative path, GET, POST, PUT or PATCH |
| WQL | `workday.wql(query)` | Session OAuth token and query permissions |

These calls require reviewer consent. Add the scoped token under **Connections → Workday REST & WQL**. The guest can check `workday.hasOAuth`. REST writes in reset mode require a checkpoint and manual restoration. Keep secrets out of scripts, saved notes and results.
