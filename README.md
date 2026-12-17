# Mando Browser Gym

Give Claude, GPT or Gemini a Workday GMS configuration task. Watch the browser and inspect the JavaScript the model uses to query Workday. Replay the attempt, check the result in GMS and grade it against the time and estimated model spend.

[Open the hosted gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Run locally](#run-locally) · [Validate an install](#validate-an-install) · [Run against GMS](#run-against-gms) · [Host your own](host/README.md)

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
npm test
npm run test:e2e
```

`npm test` tests all three provider adapters, browser controls, the MCP query boundary, cost accounting and replay state. It builds the Worker and runner, then tests the generated app, session cookies, credential reuse and launch limits against the real SQL schema in memory.

`npm run test:e2e` starts a temporary server on a free port and drives the UI in Chromium. It uses [synthetic Workday pages, SOAP data and Anthropic responses](test/offline.mjs) only in the test process. The [test](test/local.e2e.mjs) checks a saved edit after reload, the query output, an estimated **$0.18** from fixture token counts, Pass and Fail grades, reconnecting across sessions, two saved attempts and deletion across tabs. Both commands should exit with zero failures. This verifies the integration path without testing a live account's permissions or model access.

## Run against GMS

Use a disposable **implementation tenant with synthetic data**, a direct Workday username and password, and one funded API key with access to the selected model and its computer-use tools. External SSO and interactive MFA flows are unsupported. The configured model IDs are in [agents.mjs](agents.mjs). Access depends on your provider account.

> **Agents can save real changes using your account's permissions.** Restrict the account to the test scope. The selected provider receives your task, authenticated screenshots and tool results. Never include secrets in a task. Set a provider spending limit before testing long workflows.

1. For a first connection check, enter *Which tenant theme is active? Report its name and leave it unchanged.* This is an instruction to the model. Account permissions enforce any required restrictions.
2. Choose a model and click **Run task**. Enter your GMS tenant ID or a link like `https://impl.workday.com/wday/authgwy/<tenant>/login.htmld`. The gym constructs the sign-in URL from the validated ID.
3. Sign in. Once Workday Home loads, enter the selected provider's key and click **Run with …**. Leave **Remember on this device** unchecked on shared machines. Keys are checked by the provider on the first request.
4. Look for a **Query** step. Select **Code** to inspect the JavaScript and returned data. Watch the subsequent frames and any fallback queries. For an approval prompt, compare the action with the current screen before allowing it. Keep the tab open while it records.
5. Check the result directly in Workday. Open **Review**, choose **Pass** or **Fail**, optionally mark the first wrong step and add a note, then **Save review**. Use **Past runs** to replay the steps and **Costs** to compare attempts.

### Try a configuration change

In an isolated tenant, record the active theme and original values first. Decide the grading criteria before giving the model a task. For example, use the following prompt unchanged for each provider.

> Figure out the current tenant branding, then change the branding to blue.

Pass only if the intended theme changed, the color persists after reopening the setting and unrelated settings are intact. Record the first wrong step if it fails. Restore the original values and starting screen yourself before selecting **Reuse task** and switching models. **Stop run**, **End session**, browser Back and replay scrubbing do not undo changes.

## How the experiment works

```text
Browser UI ── same-origin Worker ── private runner ── selected model API
     │                │                  ├── Playwright → GMS in Chromium
     └── IndexedDB    └── session index  └── MCP → Workday Web Services → QuickJS
```

| Component | Where to look | Responsibility |
| --- | --- | --- |
| Browser | [app.js](public/app.js), [history.js](public/history.js), [review.js](public/review.js) | Task entry, live frames, local replay and human grading |
| Session routing | [Worker](site/worker/index.js), [local.mjs](local.mjs) | Validate origin and cookie, allocate a private runner and proxy its scoped requests |
| Workday | [server.mjs](server.mjs), [session.mjs](session.mjs), [browser.mjs](browser.mjs) | Hold a single session's keys, sign in and drive a 1280 × 800 Chromium page |
| Agent loop | [agents.mjs](agents.mjs), [gym.mjs](gym.mjs) | Shared prompt, provider tool translation, approvals, actions and recording |
| Data and cost | [workday.mjs](workday.mjs), [meter.mjs](meter.mjs) | Query supported reports, evaluate model code and price reported token usage |

Locally, the Worker uses in-memory SQLite and forks a Node process per session. Hosted deployments use D1 and a Vercel Sandbox per session. The local process runs with your OS user's permissions. Use a trusted workstation and a private browser profile. The local process lacks the hosted VM's network policy.

### What is controlled

Every model must attempt `workday_code` before a browser action. An invalid query can be corrected up to three times. A valid request that Workday cannot serve is recorded as unavailable and the model can continue in Chrome. After the opening query, the model chooses its own route and can query again. Exclude that first required query when measuring voluntary tool use. Provider-specific tool formats, safety checks and history handling still differ.

The [in-memory MCP tool](workday.mjs) accepts a report name, page and JavaScript function body. For example, this call filters a single page of organization references.

```json
{"source":"Organizations","page":1,"code":"return records.filter(r => /sales/i.test(r.name))"}
```

The runner fetches a page using a fixed Workday Human Resources SOAP client and passes projected data to QuickJS. Code has access to `records`, `page`, `pages` and `total`. The `Tenant` source also exposes `tenant` and the organization count. The guest has no credentials, filesystem or network API. Up to 50 records per page, 12 queries per run, 200 ms and 8 MiB per evaluation. Web service permissions can differ from UI permissions. Theme settings, for example, require inspecting Chrome. All writes go through the UI.

A session lasts up to 25 minutes and allows six runs, one at a time. Each run has a 20-minute limit and a 340-step budget. The session may expire first. [Model rates](meter.mjs) are a versioned estimate in USD based on the usage returned by each provider. Missing usage produces partial or unpriced runs. Hosting costs are excluded. The gym has no dollar cap and the provider invoice is authoritative.

## Storage and troubleshooting

- The runner keeps credentials in memory for the session and stages frames in a private temporary directory. Sign-in previews are excluded from replays. **End session** closes the runner. A forced process or machine crash can leave temporary files.
- **Remember on this device** saves encrypted credentials in IndexedDB with the key in an HttpOnly cookie for up to a year. Anyone using that browser profile can reuse the connections. **Connections → Forget this device** removes saved connections and ends the session.
- Replays include post-login screenshots, the task, code, results, costs and grades. They stay in that browser profile and origin. A replay link alone cannot transfer them. Delete individual replays in **Past runs**. Clearing site data can erase all history and connections.

| Symptom | Check |
| --- | --- |
| Session immediately expires | Use the exact printed `mando-gym.localhost` URL in Chrome and allow first-party cookies. |
| Chromium fails to launch | Rerun `npm run browser` or verify `GYM_CHROME`. The private `node server.mjs` entry point requires a session. Start the UI with `npm start`. |
| Workday never reaches Home | Verify the implementation ID, direct login and test account. After three sign-in attempts start a fresh session. |
| Query unavailable | Check Web Services access to the requested report and region. Inspect the error in **Code**. |
| Provider rejection or quota limit | Check the selected model ID, API project access, billing and quota with the provider. |
| A browser limit is reached | End unused sessions. See [hosting limits](host/README.md) for the hosted pilot. |

When filing an issue, include the commit, Node version, OS, failing test and a redacted error. Keep credentials, session cookies, Workday data and replay images out of Git and public issues.
