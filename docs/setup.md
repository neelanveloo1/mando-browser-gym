# Running CONFIG Gym

Start with the [local install](../README.md#run-locally) or [hosted walkthrough](../README.md#run-against-gms). For your own shared deployment, see [hosting](../host/README.md).

## Local setup

The local server binds to IPv4 loopback. Use the printed `mando-gym.localhost` URL in Chrome. Keep the same port to retain access to history. Use `PORT=4318 npm start` to change it. Restart after source edits to rebuild the UI.

- **Existing Chrome** — Set `GYM_CHROME` to the absolute executable path instead of running `npm run browser`. Otherwise reinstall Chromium after Playwright upgrades.
- **Minimal Linux** — Install missing system dependencies with `./node_modules/.bin/playwright-core install-deps chromium`. This can require administrator privileges.
- **Session lifetime** — [The local server](../local.mjs) forks a Node process per session under your OS account. SQLite runs in memory. End the session after cleanup, then press Ctrl+C to stop the server. Restarting loses local reservations and baselines.

## Check a fresh checkout

Run from the repository root after installing dependencies. The browser test needs Chromium. All checks use fixtures and incur no provider charges.

| Command | Scope |
| --- | --- |
| `npm run benchmark` | [Synthetic evaluator cases](../benchmark/README.md) and metric tests |
| `npm run test:e2e` | [Chrome walkthrough](../test/local.e2e.mjs) with simulated model responses, Workday screens and SOAP. Includes shutdown, history and evidence replay |
| `npm run check` | TypeScript, formatting, lint, application tests, hosted session tests, benchmark and core branch coverage |
| `npm run mutation` | Inject faults into the predicates and check that tests detect them |

The [CI workflow](../.github/workflows/ci.yml) also installs the hosted dependencies and saves a machine-readable benchmark report. See the [audit](audit.md) for historical measurements.

## Live runs

Use a private browser profile and a dedicated implementation account with only the permissions needed for the test. External SSO and interactive MFA are unsupported. For a connection check, ask *Which tenant theme is active? Report its name and leave it unchanged.* Account permissions determine what the agent can change.

**Keep changes** is the default. For supported writes the runner reads the collection before its first tracked write and again at task end. **First observed** means earlier actions preceded tracking. For comparisons, select **Reset after run** and follow the [recovery guide](restoration.md).

The [meter](../meter.mjs) estimates USD from provider-reported token usage. Missing usage produces partial or unpriced runs. Hosting is excluded. Agent time includes tools and excludes setup, reviewer waits and cleanup. Compare actor costs separately from metered evaluation and assisted recovery. Set spending limits with the provider.

## Data retention

- **End session** closes the runner. Credentials live in memory and frames stage in a temporary directory. A crash can leave temporary files.
- **Remember on this device** stores encrypted connections in IndexedDB with a key in an HttpOnly cookie for up to a year. Anyone using the profile can reuse them. **Connections → Forget this device** removes saved connections and ends the session.
- **Past runs** stores tasks, post-login screens, code, tool outputs, costs and grades in the browser profile. Gold runs also store full tracked records. A replay link opens the local recording only in that profile and origin. Delete individual runs in **Past runs**. Clearing site data removes local history and connections.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Session expires immediately | Use the printed hostname and allow first-party cookies. |
| Browser fails to start | Verify `GYM_CHROME` or run `npm run browser`. Start the app with `npm start`. |
| Workday never reaches Home | Check the implementation login URL and tenant availability. The runner never automatically repeats a password submission. |
| Workday rejects an API call | Inspect **Code** for the operation and response. Check the account's Web Services permissions. |
| Provider rejects the request | Check [model IDs](../agents.mjs), key permissions, billing and quota. A rejection before the first action is unscored. |
| Hosted launches pause | Check [included credit access](../host/README.md#4-verify-included-credit-access). |

For a bug report, include the commit, Node version, OS, failing command and redacted error. Keep credentials, cookies, tenant records, screenshots and evidence exports out of public issues.
