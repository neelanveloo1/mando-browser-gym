# Optional hosted deployment

[Run locally](../README.md#run-locally) for a single workstation. A shared deployment needs an HTTPS Worker with D1, private R2 storage and trusted sign-in, a Vercel project with Sandbox access and a Chromium snapshot. Provisioning and runtime can incur costs. Use a dedicated test project and set spending limits before exposing it.

## 1. Build from a fresh clone

Use Node 24.10+, npm, an authenticated Vercel CLI and your own infrastructure. Start in the repository root.

```sh
npm ci --ignore-scripts
npm ci --prefix host --ignore-scripts
npm test
```

The build stages an explicit [file list](assets.mjs) under `host/runner/` and bundles QuickJS and the Workday client into `runner/workday.mjs`. Use Node 24.10+ for native TypeScript support. Keep the checked-in `workday-schema.json.gz` beside that module in the runner. The hosted browser uses it for both reads and writes. Deploy the launcher before updating the UI. Older sessions must be ended before starting a run with the new tools. The public Worker at `site/dist/server/index.js` contains its own UI assets. Both outputs are ignored by Git. Rebuild before deploying either component. Do not deploy the repository root as a static site.

## 2. Create the Chrome image and launcher

Link **host/** to your Vercel project and load its [Sandbox authentication](https://vercel.com/docs/sandbox) locally. Use a project with development OIDC enabled. Run the following from the repository root on first setup.

```sh
cd host
vercel link
vercel env pull .env.local
node --env-file=.env.local image.mjs
```

[image.mjs](image.mjs) creates a clean VM, installs Chromium, checks it launches and prints a snapshot ID. Record the ID and expiration. The image [expires 14 days after its last use](https://vercel.com/changelog/vercel-sandbox-snapshots-now-allow-custom-retention-periods). Rebuild after a long idle period or after changing Chromium or runtime dependencies. Refresh the local OIDC token if it expires.

Set these values in the production project settings, then [deploy](https://vercel.com/docs/cli/deploy) from **host/** using `vercel deploy --prod`.

| Setting | Value |
| --- | --- |
| `CHROME_SNAPSHOT` | Snapshot ID from the same Vercel project |
| `GYM_TEAM_ID` | Hosting team ID from `host/.vercel/project.json` (`orgId`) |
| `GYM_CREDIT_READER` | Production-only Vercel Secret that can read this team's included USD allocation. See the scope and risk notes below. |
| `GYM_BROKER` | A fresh random secret generated with a password manager and shared only with the Worker |
| `GYM_CONNECTION_WRAP` | Optional. A separate random 32-byte key encoded as base64url. Use a production Secret only if provisioning sealed connections. |

The Worker must be able to POST to the resulting HTTPS `/api/session` endpoint without an interactive deployment login. The session endpoint requires the broker secret and receives session identifiers, the Worker origin and lifecycle parameters. An unauthenticated POST should return **403**. Never put the broker secret in client code.

### Sealed connections

Visitors can still enter their own provider keys directly. For a managed handoff, the runner also accepts `gym1.` followed by base64url of a 12-byte random IV, AES-256-GCM ciphertext and 16-byte tag. Encrypt UTF-8 JSON `{key, expires}` with an expiry in Unix milliseconds. Authenticate `JSON.stringify([tenant, user, model])` as additional data using the tenant ID, trimmed login and provider ID. See [the round-trip test](connection.test.mjs).

Treat the sealed value as a credential. The [issuer](api/connection.mjs) needs the production alias in `VERCEL_PROJECT_PRODUCTION_URL` and a reachable HTTPS `/api/connection` route. An unauthenticated request must return 403. Keep the wrapping key in the Vercel project. Rotating it invalidates previous envelopes.

The launcher gives each VM a ticket scoped to its session. For a managed key, the runner sends that ticket, the sealed value, tenant, username and provider to the issuer after login and again at task start. The issuer checks the ticket, running VM, binding and expiration before returning the key to the runner. It trusts the runner to attest the Workday login. A compromised runner with a stolen envelope and its matching account details could still redeem it. Ordinary provider keys and Workday passwords never go to this endpoint.

## 3. Configure the Worker

Use your own [D1 database and binding](https://developers.cloudflare.com/d1/get-started/). Apply the [SQL migrations](../site/drizzle) once in numeric order. Upgrade existing installations by applying only missing migrations through `0008_connections.sql`. Sites applies new migrations on deployment. Upgrade the launcher and Worker together and start fresh sessions. The private runner needs access to the Worker’s `/checkpoint`, `/record/*` and `/renew` routes. Deploy `site/dist/server/index.js` as an ES module Worker with these bindings.

| Binding | Value |
| --- | --- |
| `DB` | D1 binding for sessions and the private run index |
| `BUCKET` | Private R2 binding for screenshots and trace JSON. Keep public access disabled. |
| `LAUNCHER` | Full HTTPS URL ending in `/api/session` |
| `GYM_VAULT_KEY` | Separate Worker secret for account saves. Generate 32 random bytes as 64 lowercase hex characters with `openssl rand -hex 32`. Keep it stable across deploys. Losing or replacing it makes saved credentials unreadable. |
| `GYM_BROKER` | [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/) matching the launcher |

When using a Sites project, set its own `SITE_PROJECT_ID` before `npm run build` to populate the generated hosting manifest. Sites supplies a stable, site-specific visitor ID. All hosted reads, writes, reviews and deletions require that identity. The session cookie alone cannot open history. Outside Sites the Worker fails closed. Only enable the boolean `TRUSTED_IDENTITY` behind a gateway that strips inbound identity headers, authenticates visitors, sets `oai-authenticated-user-id` and provides the sign-in and sign-out routes. Block direct access to the Worker.

## Troubleshooting a session

The runner emits a `gym.run` event on completion with the model, outcome, reset status, review flag, step and approval counts, and elapsed milliseconds. Monitor `reviewRequired`, `gym.renew.failed` and the Worker’s `gym.route.failed` events. A dead VM may never emit a completion event. [Recovery](../docs/restoration.md#interrupted-runs) uses the coordinator database independently of these logs.

Workday requests time out after two minutes and model requests after ten minutes per request. These deadlines exclude human review. A missing write receipt stops the run for verification. Never replay a write to diagnose a timeout.

## 4. Verify included credit access

The [launcher](api/session.mjs) reads Vercel's current included USD ledger before each allocation and extension. The [credit client](credits.mjs) uses the same endpoint as `vercel usage`. It is a CLI implementation detail and can change. The built-in project identity may be denied. Use a dedicated credential with the smallest working scope and rotate it before expiry. A team token can carry administrative permissions on other projects. Keep it in the launcher's **Production** environment as a **Secret**. Never give it to the frontend, Worker, model, browser VM, logs, or preview deployments. Restrict who can change and deploy the launcher. A dedicated hosting team reduces exposure.

Vercel bills Sandbox [active CPU and provisioned memory](https://vercel.com/docs/sandbox/pricing). At full CPU, a five-minute interval in iad1 with 1 vCPU and 2 GB is about $0.0142. We reserve two cents per interval, counting simultaneous reservations and retaining recent ones for 15 minutes to cover delayed reporting. Prices, concurrent use of the same team credit and metering delays can cause overages. Review [spend controls](https://vercel.com/docs/spend-management) before opening access. Hosting is separate from the visitor's model charges.

New launches pause if credit is insufficient, the ledger is unavailable, or the next interval would cross a billing boundary. Running browsers retry renewal while their existing allocation lasts. The anonymous availability message can lag a minute. Existing replays and the End session action do not require a new allocation. There is no local scheduler or Mac dependency.

## 5. Verify before sharing

1. Open the Worker URL in a fresh browser profile. Inspect the response to the UI's same-origin `POST /state`. Expect `enabled: true`, `workday: "Connect"` and empty runs. If disabled, check the `paused` message and verify the bindings and launcher logs. A 403 on the credit lookup can mean the billing credential lacks permission.
2. Follow the [GMS walkthrough](../README.md#run-against-gms) with non-sensitive test records. An authenticated session should show live frames, code and API results when used, and a priced replay when provider usage is available.
3. If you enabled account saves, confirm that a fresh browser profile for the same account can start a task without reentering credentials. Check that another account sees no saved connections.
4. End the session. Confirm that the sandbox stopped and the saved replay opens on a second device with the same account. Another signed-in account must have an empty history and receive a 404 for that replay. A 503 on launch can indicate expired snapshot, broker mismatch or deployment protection. Inspect the launcher phase without logging request bodies, cookies or headers.

There is no lifetime, hourly, request-count or transfer quota in the gym. A running task can continue after its viewer disconnects. The runner renews in five-minute intervals while working or recently in use. Idle, unattended browsers expire when their current interval ends. Vercel [limits a Pro sandbox to 24 hours](https://vercel.com/kb/guide/vercel-sandbox-duration-and-persistence). The runner sends replays directly to the archive. Keep the tab open for approval requests. Vercel capacity, provider limits and Workday sign-in expiration can still interrupt work. Visitors provide their own Workday credentials and model keys.
