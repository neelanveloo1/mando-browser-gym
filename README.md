# Mando CONFIG Gym

Give Claude, GPT or Gemini a Workday GMS configuration task. Watch the browser and inspect the JavaScript the model uses to read or change Workday. Replay the attempt, check the result in GMS and grade it against the time and estimated model spend.

[Open the hosted gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Run locally](#run-locally) · [Validate an install](#validate-an-install) · [Run against GMS](#run-against-gms) · [Host your own](host/README.md)

[Evaluation guide](docs/evaluation.md) · [Engineering audit](docs/audit.md) · [Synthetic benchmark](benchmark/README.md) · [Recovery](docs/restoration.md)

## Run locally

Use **Node.js 24** with npm and a desktop Chromium browser. The local app needs no cloud account, database server or `.env` file. The minimum Node version is 22.14 for local development and 22.19 for the optional hosted launcher.

```sh
git clone https://github.com/neelanveloo1/mando-browser-gym.git
cd mando-browser-gym
npm ci --ignore-scripts
npm run browser
npm start
```

Open **[http://mando-gym.localhost:4317](http://mando-gym.localhost:4317)** in Chrome. You should see a task field, a model picker and **Run task**. Use the printed hostname so the browser can keep the gym's session cookies separate from other localhost apps. The server binds to IPv4 loopback only. Keep it local. Ctrl+C stops the server and its runners.

- `npm run browser` installs the pinned Chromium build for the agent. Run it again after upgrading Playwright. If you already have Chrome, you can skip this download by exporting `GYM_CHROME` as the absolute path to its executable before starting or testing.
- On a minimal Linux host, install Chromium's OS dependencies with `./node_modules/.bin/playwright-core install-deps chromium` if needed. This can require administrator privileges.
- Use `PORT=4318 npm start` if the port is busy. Stick with one port for your history. Restart after editing source files to rebuild the UI. Node may print an experimental SQLite warning.

## Validate an install

Run these commands from the repository root. After installation they need no GMS account, provider key or billable sandbox.

```sh
npm run check
npm run test:e2e
npm run mutation
```

`npm run check` runs strict TypeScript, formatting and lint checks, the application tests, the synthetic benchmark, and coverage for the deterministic core. `npm run mutation` exercises generated predicate faults in separate processes. Both use offline fixtures.

`npm test` tests all three provider adapters, browser controls, the MCP read and write boundary, cost accounting and replay state. It builds the Worker and runner, then tests the generated app, session cookies, credential reuse and launch limits against the real SQL schema in memory.

`npm run test:e2e` starts a temporary server on a free port and drives the UI in Chromium. It uses [synthetic Workday pages, SOAP data and model responses](test/offline.mjs) only in the test process. The [test](test/local.e2e.mjs) checks a saved edit after reload, the API write receipt, an estimated **$0.18** from fixture token counts, Pass and Fail grades, reconnecting across sessions, two saved attempts and deletion across tabs. Both commands should exit with zero failures. This verifies the integration path without testing a live account's permissions or model access.

## Run against GMS

Use a disposable **implementation tenant with synthetic data**, a direct Workday username and password, and one funded API key with access to the selected model and its computer-use tools. External SSO and interactive MFA flows are unsupported. The configured model IDs are in [agents.mjs](agents.mjs). Access depends on your provider account.

> **Agents can save real changes using your account's permissions.** Restrict the account to the test scope. The selected provider receives your task, authenticated screenshots and tool results. Never include secrets in a task. Set a provider spending limit before testing long workflows.

1. For a first connection check, enter *Which tenant theme is active? Report its name and leave it unchanged.* This is an instruction to the model. Account permissions enforce any required restrictions.
2. Choose a model and click **Run task**. Enter your GMS tenant ID or a link like `https://impl.workday.com/wday/authgwy/<tenant>/login.htmld`. The gym constructs the sign-in URL from the validated ID.
3. Sign in. Once Workday Home loads, enter the selected provider's key and click **Run with …**. Leave **Remember on this device** unchecked on shared machines. Keys are checked by the provider on the first request.
4. Watch the live browser. If the model runs JavaScript, select **Code** to inspect the script, each API operation and its result. A browser-only attempt is valid. Check approval requests against the current screen. Keep the tab open while it records.
5. Review **What changed**, choose **Pass** or **Fail**, optionally mark the first wrong step and add a note, then **Save review**. Use **Past runs** to compare attempts and **Needs review** to find outstanding grades. Only your decision sets the grade.

### What changed

For supported Workday writes, the runner pairs a write with a read by schema and compares records by Workday ID. The replay saves changed field paths and before/after values, including creations and removals. It omits unchanged fields from the comparison. Treat these as observed differences. Another editor or a downstream workflow can also change a record.

**Reset after run** captures the result before cleanup. **Keep changes** makes best-effort reads before the first supported write to a collection and at task end. “First observed” means tracking started after earlier actions. The comparison cannot establish earlier values in that case.

For browser activity, use the checkpoint or starting screen and the last recorded task screen to jump into the replay. Screens show what was visible. Verify persistence and downstream effects independently. Unreadable collections, unsupported APIs and older recordings may have no field comparison. Replay data, including changed values, stays in this browser profile after the session ends. Use synthetic data.

### Gold specification

For a reviewed, executable test on synthetic data, choose **Review → Gold specification** and select a [specification file](docs/example.json). This selects **Reset after run**. The file must match the task and tenant. The actor never receives the file. Open the resulting checks to see expected and observed values. **Download evidence JSON** includes the full tracked snapshots. Keep the file private. Use `npm run replay -- /path/to/evidence.json` to reproduce the result offline. [Review the scope and scoring rules](docs/evaluation.md) before treating any run as training data.

### Independent outcome checks

**Human only** is the default. You can record, reset, compare and grade runs without paying for judges. Select **Reset after run** independently of grading. For optional automated checks, connect the providers you authorize under **Connections** and choose a single judge or **Independent panel**. The panel sends the task, configuration evidence, final screen when available and anonymized report to all saved and connected providers. It requires at least two keys. Each call is metered.

1. **Freeze the test.** Before the actor starts, [the evaluator](evaluate.mjs) drafts criteria from the task alone. The author rotates deterministically by task across available providers. A separate context maps the goals to permitted Workday reads. The browser commits the rubric to IndexedDB under the rubric schema, exact trimmed task and tenant. A Web Lock serializes competing tabs. Future trials and regrades in that browser profile reuse it across runner restarts and deployments. A different profile or cleared storage starts a separate comparison. The ID detects mismatches, not malicious local edits.
2. **Read once.** Before cleanup the runner captures the tracked changes and record sets. It takes a supplemental read for each mapped collection outside the tracked baseline. A supplemental read may only cover one page. All judges use the same frozen data in separate read-only code workspaces. No judge receives actor metadata, cost or action history.
3. **Verify facts.** Code compares full-list counts and, for uniquely named existing records with a captured baseline, exact scalar fields, linked IDs and preservation by Workday ID. Absent or ambiguous evidence is unverified. Subjective findings require a matching field citation. Judges then see the anonymized final answer in fresh conversations to check its claims against those records. Writing style can still suggest authorship.
4. **Read the evidence.** Under `records-v1`, only computed checks earn credit. Each outcome has equal weight, shared among its checks. Verified by code shows the weight proven true. Record coverage includes both proven and contradicted checks. A computed contradiction blocks success regardless of weight. Judge agreement is advisory. A valid citation proves a field exists, but its relevance can still require human review. “Record checks met” applies only to the frozen criteria. A reviewer must still check omitted requirements and downstream behavior. Older scores included judge votes and remain labeled separately.
5. **Calibrate.** Save your independent human grade. In **Past runs → Judge calibration**, each visible graded attempt contributes once per judge using its latest assessment. Compare false passes, false failures and abstentions for each actor/judge pair, including same-provider pairs. Small samples and judges sharing an imperfect rubric can produce misleading agreement.

**Regrade with panel** checks an archived answer without resubmitting writes. The runner verifies the original baseline fingerprint, then reconstructs confirmed updates to existing records in memory. Reconstructed checks stay unverified. This cannot prove later use, downstream side effects or original screen visibility. Browser edits, creations, incomplete receipts or a changed baseline require manual review. Legacy runs acquire a frozen rubric on the first new regrade. Earlier checks, costs and the human verdict remain available.

### Consultant walkthrough

Ask a consultant to supply a new task and privately record their own acceptance criteria first. Use a disposable GMS implementation tenant. Compare the same task through **Reuse task** with the same providers, rubric ID and verified starting fingerprint. Inspect the disputed checks, the before/after records and the actual answer. Compare agent time and agent cost separately from rubric setup, judge calls and cleanup. Treat incomplete coverage and unverified restores as limitations. Do not infer a general ranking from one task.

### Try a configuration change

In an isolated tenant, record the active theme and original values first. Decide the grading criteria before giving the model a task. For example, use the following prompt unchanged for each provider.

> Figure out the current tenant branding, then change the branding to blue.

Pass only if the intended theme changed, the color persists after reopening the setting and unrelated settings are intact. Record the first wrong step if it fails. With **Keep changes**, restore those values yourself before reusing the task. Browser Back and replay scrubbing only change what you see.

### Compare runs with automatic reset

Use a dedicated tenant with synthetic data and no other editors. The gym checks the target before dispatch and compares the saved record with the requested fields and original values before recording an inverse. Unexpected changes block automatic restoration. This is optimistic verification. It cannot prevent a concurrent write between the last read and the save.

Attempts stay grouped by prompt, tenant and reset mode. Check the coverage warning when tracked records or starting values differ. Task metrics exclude cleanup steps. Agent time includes tools and excludes setup, reviewer waits and cleanup. Write attempts split into confirmed, rejected and unverified. Costs are token estimates. Historical provider billing is displayed separately.

Select **Reset after run** for any task in a test tenant. Leave the session open through cleanup. **Reuse task** carries the setting to the next provider. The replay preserves the original answer, final task step and model cost before cleanup.

1. The gym reserves the tenant against other runs in this gym, opens a clean browser context and checks saved baselines for the same task and any unfinished resets. The first run starts from the current tenant, including earlier changes.
2. For API edits, [schema discovery](workday-schema.mjs) matches a write to a read by service, reference type and data fields. The [runner](reset.mjs) snapshots all visible pages before the first write to that set. It validates the inverse request for an existing record, checks the returned Workday ID and reads the saved state. It restores attributable edits in dependency order and reads the records again. A mismatch, missing ID, incomplete snapshot or uncertain save prevents automatic verification.
3. Before a browser edit, the model calls `workday.checkpoint({before, restore})` to capture the original screen and a recovery note. It can add `workday.checkpoint({read: "Get_..."})` for API readback. An API operation without an inferred inverse requires a dedicated checkpoint naming the operation, a browser recovery plan and approval of that specific request. Stop if you cannot verify reversibility.
4. Browser changes and new records can require a second, metered pass by the same model in a fresh conversation. The reviewer approves cleanup inputs and checks the original and final screens. Decline by stopping the run. Check any remaining changes directly in Workday.

**Verified** covers the tracked API records. Compare the baseline IDs shown in each replay. Each recognized browser save consumes its own checkpoint. If the gym first discovers a collection after a possible edit, it uses the snapshot for undo only. Check it against an independent original before confirming. The next attempt reads that collection before the model starts. **Reviewed** includes manual checks for browser or late-tracked changes. **Blocked** means the gym could not establish restoration. Resolve differences before comparing models. Closing a session can interrupt cleanup.

A browser can save changes without a recognizable submit button. Workday can also trigger workflows, audit entries or side effects outside the visible data. Use separate provisioned test tenants when you need complete isolation. The hosted coordinator stores public operation names and digests. Full snapshots stay in runner memory unless you choose Gold specification, which saves them with the replay. Screens, recovery notes and model tool results can appear in the replay. Local baseline tracking lasts until the local server restarts.

## How the experiment works

```text
Browser UI ── same-origin Worker ── private runner ── selected model API
     │                │                  ├── Playwright → GMS in Chromium
     └── IndexedDB    └── session index  └── MCP → QuickJS → Workday Web Services
```

| Component | Where to look | Responsibility |
| --- | --- | --- |
| Browser | [app.js](public/app.js), [history.js](public/history.js), [review.js](public/review.js) | Task entry, live frames, local replay and human grading |
| Session routing | [Worker](site/worker/index.js), [local.mjs](local.mjs) | Validate origin and cookie, allocate a private runner and proxy its scoped requests |
| Workday | [server.mjs](server.mjs), [session.mjs](session.mjs), [browser.mjs](browser.mjs) | Hold a single session's keys, sign in and drive a 1280 × 800 Chromium page |
| Agent loop | [agents.mjs](agents.mjs), [gym.mjs](gym.mjs) | Shared prompt, provider tool translation, approvals, actions and recording |
| Data and cost | [workday.mjs](workday.mjs), [meter.mjs](meter.mjs) | Run isolated JavaScript, sign Workday requests and price reported token usage |

Locally, the Worker uses in-memory SQLite and forks a Node process per session. Hosted deployments use D1 and a Vercel Sandbox per session. The local process runs with your OS user's permissions. Use a trusted workstation and a private browser profile. The local process lacks the hosted VM's network policy.

### How models choose tools

All three adapters receive the same task, instructions, starting screen and optional `workday_code` tool. The model chooses when to inspect Chrome, call Workday or combine both. A model can complete an edit entirely in code. The gym prescribes no first step or fallback order. Provider tool formats, safety checks and history handling differ.

The [MCP tool](workday.mjs) runs an async JavaScript function body in QuickJS. Discover operations locally with `return workday.searchOperations('job family')` or inspect a schema with `return workday.describe('Get_Job_Families')`. Neither makes a network request. For example, to find active job families matching a name across two pages, use this function body.

```js
const matches = []
for (let page = 1; page <= 2; page++) {
  const { records, pages } = await workday.call('Get_Job_Families', {
    page, count: 50, criteria: { Include_InActive_Job_Families: false }
  })
  for (const { name, ids } of records) {
    if (/engineering/i.test(name)) matches.push({ name, ids })
  }
  if (page >= pages) break
}
return matches
```

A paged read returns `{ records: [{ name, ids, data }], page, pages, total }`. Pass `refs: [{ type: 'WID', id }]` to look up IDs, `asOf` for an effective date, or `include` for response flags. Supply a list of flag names or a map of flag names to booleans. A reference criterion takes `{ type, id }`. Use exact names from `describe`. The replay counts actual API requests, including failed requests, separately from scripts. Workday's page size defaults to 100 and accepts 1–999. A script may fetch additional pages.

### Writing through Workday APIs

`workday.searchOperations('training type')` finds reads and writes. Inspect `workday.describe('Put_Training_Type')` and `workday.describe('Put_Training_Type', 'Training_Type_Data')` for nested fields. Use `Service.Operation` to select a specific service if several expose the same name. A question mark denotes optional fields, brackets denote repeated values and `@` marks XML attributes.

This example **creates a real training type** if the account has permission. Use only in a disposable implementation tenant.

```js
return workday.call('Put_Training_Type', {
  body: {
    '@Add_Only': true,
    Training_Type_Data: { Training_Type_Name: 'Example orientation' }
  }
})
```

For updates, read the existing record, supply its reference and preserve unrelated fields. Inspect **Code** for each request and the filtered Workday response. A confirmed receipt means Workday acknowledged the call. Check the resulting state separately, especially for asynchronous processes. The write count includes failed attempts. If a write is unverified, the gym stops the run. Check the tenant before retrying. Replays never resubmit a request and the gym does not automatically roll back changes.

The [schema client](workday-schema.mjs) uses a pinned v47.1 snapshot of the [Workday Web Services directory](https://community.workday.com/sites/default/files/file-hosting/productionapi/index.html). Run `node host/schema.mjs` to regenerate it from public service definitions. The snapshot indexes 3,124 distinct operation names in 53 tenant services. Availability depends on Workday permissions, required fields and business rules. The host checks field names, encodes SOAP and authenticates to the current implementation tenant. Sensitive requests and mutations other than `Put_*` require one-time review. Credential, security, file and external delivery operations are restricted. Web Services permissions can differ from browser permissions.

The guest has no credentials, filesystem or direct network access. A script runs in an isolated 64 MiB QuickJS context with a 200 ms execution watchdog that excludes network waits. The XML parser checks the available host memory before expanding response pages.

### Additional Workday connections

Each call requires reviewer consent. Check paths, fields and report definitions before allowing access. Use synthetic configuration data. Filters cannot recognize every custom field.

- `await workday.report(owner, name, prompts)` runs a [published custom report](https://developer.workday.com/documentation/hto1529968349582/ConceptReportsasaServiceRaaS) using the connected login, if the tenant permits Basic authentication. Provide the report owner and URL name. Report discovery is not automatic.
- In **Connections → Workday REST & WQL**, add a scoped Workday OAuth access token for this session. The gym never mints a token or sends it to a model. Test access with an authorized resource using `await workday.rest("service/v1/resource",{query:{limit:5}})`. Supply a service-relative path without the host or tenant. POST, PUT and PATCH take a JSON body and require review. Reset mode requires a matching checkpoint and manual restoration for REST writes.
- `await workday.wql(query)` runs a [WQL query](https://doc.workday.com/admin-guide/en-us/reporting-and-analytics/custom-reports-and-analytics/workday-query-language-wql-/srr1614364076622.html) with the same OAuth connection. Check `workday.hasOAuth` for token presence. Successful JSON calls return a `response` field.

### What persists during a run

Use `await workday.save("plan", value)`, `await workday.load("plan")`, `await workday.keys()` and `await workday.forget("plan")` for JSON notes and intermediate data across scripts. This workspace is in memory, bounded by the sandbox memory allowance and discarded before evaluation. Code and returned values are recorded in replays. Never include secrets.

The gym keeps the task, model actions and tool results together for the entire attempt. OpenAI's runner replays the input history, Claude receives the message history, and Gemini continues the previous interaction. Each attempt starts a new conversation. Previous runs and grades are for human reviewers only. JavaScript variables are local to a script.

Results over 12,000 characters return a preview to the model. Use `(await workday.result(step)).value` to filter the saved output in the same run or `await workday.result(step, offset)` to read JSON text pages until `nextOffset` is null. Neither repeats the API call. Reviewers can skip sensitive reads. Individual employee review and interview feedback endpoints require consent and expose counts only. Use synthetic data even with these filters. Browser screenshots and other endpoints can contain personal information.

There is no gym quota for Workday calls, turns, steps, script length or result length. Each model can use either tool, both or neither. Workday permissions, the provider's context and output limits, browser safety checks and the [hosting limits](host/README.md) still apply. Active hosted browsers renew automatically while included hosting credit is available. Vercel Pro allows up to 24 hours per browser. Runs execute one at a time and the reviewer can stop them. For comparisons, start with the same task and tenant state and review each replay before grading.

[Model rates](meter.mjs) are a versioned estimate in USD based on the usage returned by each provider. Missing usage produces partial or unpriced runs. Hosting costs are excluded. The gym has no dollar cap and the provider invoice is authoritative.

## Storage and troubleshooting

- The runner keeps credentials in memory for the session and stages frames in a private temporary directory. Sign-in previews are excluded from replays. **End session** closes the runner. A forced process or machine crash can leave temporary files.
- **Remember on this device** saves encrypted credentials in IndexedDB with the key in an HttpOnly cookie for up to a year. Anyone using that browser profile can reuse the connections. **Connections → Forget this device** removes saved connections and ends the session.
- Replays include post-login screenshots, the task, code, results, costs and grades. They stay in that browser profile and origin. A replay link alone cannot transfer them. Delete individual replays in **Past runs**. Clearing site data can erase all history and connections.

| Symptom | Check |
| --- | --- |
| Session immediately expires | Use the exact printed `mando-gym.localhost` URL in Chrome and allow first-party cookies. |
| Chromium fails to launch | Rerun `npm run browser` or verify `GYM_CHROME`. The private `node server.mjs` entry point requires a session. Start the UI with `npm start`. |
| Workday never reaches Home | The gym retries a timed-out public login page once. It never automatically repeats a password submission. Check the tenant URL directly if the gateway remains unavailable. |
| Workday API unavailable | Check Web Services access to the requested operation and region. Inspect the error in **Code**. |
| Provider rejection or quota limit | Check the selected model ID, API project access, billing and quota with the provider. |
| OpenAI stops after an action | Check the failure category and inspect the last frame before retrying. The runner retries transient provider requests once. It never replays a browser action to recover. |
| A browser limit is reached | Reuse an open session or try again when capacity returns. For a paused credit check, see [host setup](host/README.md#4-verify-included-credit-access). |

When filing an issue, include the commit, Node version, OS, failing test and a redacted error. Keep credentials, session cookies, Workday data and replay images out of Git and public issues.
