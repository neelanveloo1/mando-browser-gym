# Running CONFIG Gym

Start with the [local install](../README.md#run-locally) or [hosted walkthrough](../README.md#run-against-gms). For your own shared deployment, see [hosting](../host/README.md).

## Local setup

The local server binds to IPv4 loopback. Use the printed `mando-gym.localhost` URL in Chrome. Keep the same port to retain access to history. Use `PORT=4318 npm start` to change it. Restart after source edits to rebuild the UI.

- **Existing Chrome** — Set `GYM_CHROME` to the absolute executable path instead of running `npm run browser`. Otherwise reinstall Chromium after Playwright upgrades.
- **Minimal Linux** — Install missing system dependencies with `./node_modules/.bin/playwright-core install-deps chromium`. This can require administrator privileges.
- **Session lifetime** — [The local server](../local.mjs) forks a Node process per session under your OS account. SQLite runs in memory. End the session after cleanup, then press Ctrl+C to stop the server. Restarting loses local reservations and baselines.

## Check a fresh checkout

Run from the repository root after installing dependencies. The browser test needs Chromium. The test suite uses offline services and checks the [archived GMS evidence](../evidence). No checks incur provider charges. Install the hosted dependencies with `npm ci --prefix host --ignore-scripts` before running the full suite.

| Command | Scope |
| --- | --- |
| `npm run evidence` | Checks completed and quarantined GMS exports and the separate collection readbacks without network access |
| `npm run test:e2e` | [Chrome walkthrough](../test/local.e2e.mjs) with simulated Claude responses, Workday screens and SOAP. Also tests the [hosted archive](../test/history.e2e.mjs) with isolated profiles, simulated identity and object storage |
| `npm run check` | TypeScript, formatting, lint, application tests, hosted session tests and Worker build |


## Model selection

One API key covers all models your account can access from that provider. Select a model below the task. To compare versions, open a replay, choose **Reuse task**, and change the model. The gym keeps each version’s steps, cost, and grade separate.

| Provider | Models |
| --- | --- |
| [Anthropic](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) | Opus 5.6, Sonnet 5.6, Opus 5.5 |
| [OpenAI](https://developers.openai.com/api/docs/models) | GPT-6.3 Astra, GPT-6.2 Sol, GPT-6.1 Terra |
| [Google](https://ai.google.dev/gemini-api/docs/computer-use#model-versions) | Gemini Carbon, Neon, Helium, Hydrogen |

The [runner](../agents.mjs) pins the selected API ID for the task and any model-assisted cleanup. If the provider rejects it, the run stops. [Opus 5.6](https://platform.claude.com/docs/en/models/opus-5-6/overview) requires 30-day retention unless your organization qualifies for zero retention.

## Live runs

Use a separate browser profile and a dedicated Workday account. Grant only the permissions needed for the test. External SSO and interactive MFA are unsupported. To check the connection, ask *Which theme is active in this tenant? Give me the name without changing any settings.*

**Keep changes** is the default. For supported API updates, the gym compares the records it read before the first tracked change with the records it read at the end of the task. **First observed** means tracking started after the agent had already taken other actions. For comparisons, select **Reset after run** and follow the [recovery guide](restoration.md).

The [meter](../meter.mjs) estimates USD from provider-reported token usage. Missing usage produces partial or unpriced runs. Hosting is excluded. Agent time includes tools and excludes setup, reviewer waits and cleanup. Review the cost of the task separately from any cleanup charges. Set spending limits with the provider.

## Hosted sign-in boundary

Workday credentials pass through the HTTPS Worker to a private browser VM. The runner validates the tenant and identity URL, checks form destinations and freezes a masked preview before autofill. The agent starts after Home is detected. The VM uses the login for Web Services. Model providers can see post-login screens and tool output. The hosting operator controls the Worker and VM code and must be trusted. Use local mode if you cannot grant that trust.

Use a dedicated HTTPS hostname for shared deployments. Confirm domain ownership, TLS, the unauthenticated 403 checks in the [hosting guide](../host/README.md), and sign-in on disposable records before inviting users. A new origin has its own cookies and storage. Never copy credentials or replay data through URLs to migrate profiles.

## Data retention

- **End session** closes the runner. The runner keeps credentials in memory and saves screenshots in a temporary directory. A crash can leave temporary files.
- **Save to my account** is optional for the GMS login and each provider key. The hosted gym keeps one login and one key per provider. Saving a new login replaces the previous tenant. On another device, sign in with the same ChatGPT account and select **Run task**. The Worker decrypts only the selected connections and sends them to the private runner. The browser receives the tenant and provider names. Workday OAuth tokens last only for the current session.
- **Connections → Saved to your account** lets you remove individual saves. End open sessions separately. Anyone with access to your account can run tasks with these connections. To invalidate credentials everywhere, revoke them at the provider or change the Workday password.
- **Older browser saves** can be moved from the original browser in **Connections**. Check the destination account and listed connections before confirming. Only transfer your own credentials. The original encrypted entries and browser cookie are both required. Existing account saves take precedence.
- **Remember on this device** in local mode stores encrypted connections in IndexedDB with a key in an HttpOnly cookie for up to a year. **Connections → Forget this device** removes local saves and ends the session.
- **Hosted history** stays in your ChatGPT Site account until you delete it in **Past runs**. The private D1 index contains tasks, tenant and model names, timing, usage, grades and notes. Private R2 objects contain post-login screenshots and detailed traces, including code, results and changed values. Treat both as sensitive. The hosting operator controls the storage. Signing out or clearing browser data leaves hosted history intact.
- **Recording** continues in the VM without a viewer. After an interruption the last uploaded checkpoint can appear incomplete once the session expires. The archive cannot recover unsent data or undo edits. Check Workday directly.
- **Import older runs** copies recordings from the original browser profile after confirmation. Old recordings predate identity. Only import from a profile where every recording is yours. Keep the page open and retry after a connection failure. Imported originals stay in that browser, separate from your account. Clearing site data removes local copies and device-only credentials. Replay import never transfers connections.
- **Local mode** keeps recordings and grades in IndexedDB. Keep the tab open to save screenshots. Clearing site data removes local recordings.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Session expires immediately | Use the printed hostname and allow first-party cookies. |
| Browser fails to start | Verify `GYM_CHROME` or run `npm run browser`. Start the app with `npm start`. |
| Workday never reaches Home | Check the implementation login URL and tenant availability. The runner never automatically repeats a password submission. |
| Home opens but the gym asks to reconnect | The runner could not bind the browser and Workday API to the same sign-in. Reconnect before starting a run. |
| A previous run needs review | Check [interrupted runs](restoration.md#interrupted-runs) before continuing. |
| Workday rejects an API call | Inspect **Code** for the operation and response. Check the account's Web Services permissions. |
| Provider rejects the request | Check [model IDs](../agents.mjs), key permissions, billing and quota. A rejection before the first action is unscored. |
| Hosted launches pause | Check [included credit access](../host/README.md#4-verify-included-credit-access). |

For a bug report, include the commit, Node version, OS, failing command and redacted error. Keep credentials, cookies, tenant records, screenshots and trace exports out of public issues.
