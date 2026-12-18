# Optional hosted deployment

[Run locally](../README.md#run-locally) for a single workstation. A shared deployment needs an HTTPS Worker with a D1 database, a Vercel project with Sandbox access and a Chromium snapshot. Provisioning and runtime can incur costs. Use a dedicated test project and set spending limits before exposing it.

## 1. Build from a fresh clone

Use Node 24, npm, an authenticated Vercel CLI and your own infrastructure. Start in the repository root.

```sh
npm ci --ignore-scripts
npm ci --prefix host --ignore-scripts
npm test
```

The build stages an explicit [file list](assets.mjs) under `host/runner/` and bundles the MCP and QuickJS dependencies into `runner/workday.mjs`. Keep the checked-in `workday-schema.json.gz` beside that module in the runner. The hosted browser uses it for both reads and writes. Deploy the launcher before updating the UI. Older sessions must be ended before starting a run with the new tools. The public Worker at `site/dist/server/index.js` contains its own UI assets. Both outputs are ignored by Git. Rebuild before deploying either component. Do not deploy the repository root as a static site.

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
| `GYM_BROKER` | A fresh random secret generated with a password manager and shared only with the Worker |

The Worker must be able to POST to the resulting HTTPS `/api/session` endpoint without an interactive deployment login. The launcher requires the broker secret and only receives a session digest and a lifecycle operation. An unauthenticated POST should return **403**. Never put the broker secret in client code.

## 3. Configure the Worker

Use your own [D1 database and binding](https://developers.cloudflare.com/d1/get-started/). Apply the [SQL migrations](../site/drizzle) once in numeric order. Existing installations with `browser_session` only need `0001_credit.sql`. Sites applies new migrations on deployment. Deploy `site/dist/server/index.js` as an ES module Worker with these bindings.

| Binding | Value |
| --- | --- |
| `DB` | D1 database binding with the session schema |
| `LAUNCHER` | Full HTTPS URL ending in `/api/session` |
| `GYM_BROKER` | [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/) matching the launcher |
| `GYM_CREDIT_KEY` | Base64-encoded P-256 public key for verifying signed launch decisions |

When using a Sites project, set its own `SITE_PROJECT_ID` before `npm run build` to populate the generated hosting manifest. Keep a stable HTTPS origin for history and connections.

## 4. Connect included credit checks

Run [credits.mjs](credits.mjs) every 10 minutes on a trusted scheduler with Node, the Vercel CLI authenticated to the hosting team and a private signing key. Use a machine that stays online. A sleeping laptop or expired CLI login can pause new sessions. This is independent of the local gym.

Generate the key once outside the repository. Put **only the second command's public output** into `GYM_CREDIT_KEY` and deploy the Worker.

```sh
(umask 077 && openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$HOME/gym-credit.pem")
openssl pkey -in "$HOME/gym-credit.pem" -pubout -outform DER | openssl base64 -A
```

Run this once after deployment and then on the scheduler. Replace the HTTPS origin and team ID. The team ID must match `orgId` in `host/.vercel/project.json`.

```sh
node host/credits.mjs https://your-site.example team_YOUR_ID "$HOME/gym-credit.pem"
```

The reporter reads the same included USD ledger as `vercel usage` through the CLI. The ledger endpoint is an implementation detail of the CLI and can change. Only a signed decision and timestamp reach the Worker. It rejects unsigned, expired and replayed updates. A missing or stale check pauses new launches after one hour. A fresh positive check restores access. Active sessions can complete and replays stay available.

The reporter requires $1.60 of included credit and at least one hour left in the current cycle. This allows $1 for delayed billing updates and $0.10 per possible launch in an hour. At [iad1 Sandbox rates](https://vercel.com/docs/sandbox/pricing), a 25-minute 1-vCPU, 2 GB session at full CPU costs about $0.071 for compute. Review rates, other team spend and [Vercel spend management](https://vercel.com/docs/spend-management) before hosting. Reporting delays and shared credits mean spending can exceed the estimate. Model charges are separate.

## 5. Verify before sharing

1. Open the Worker URL in a fresh browser profile. Inspect the response to the UI's same-origin `POST /state`. Expect `enabled: true`, `workday: "Connect"` and empty runs. If disabled, verify the bindings. An enabled site still needs a recent signed decision to start a browser.
2. Follow the [GMS walkthrough](../README.md#run-against-gms) with synthetic tenant data. An authenticated session should show live frames, code and API results when used, and a priced replay when provider usage is available.
3. End the session. Confirm that the sandbox stopped and the saved replay still opens in the original profile. A 503 on launch can indicate expired snapshot, broker mismatch or deployment protection. Inspect the launcher phase without logging request bodies, cookies or headers.

The [Worker](../site/worker/index.js) allows two concurrent browsers and six reservations per rolling hour, including failed launches. There is no lifetime counter. The next signed update removes expired routing records older than an hour. Each session is limited to 4,800 routed requests and 25 minutes. The [runner](../server.mjs) allows 300 MiB of transfers per session. During a run it switches from live previews to recorded frames for the final 60 MiB. Tabs must send a frame cursor map to receive incremental replays. After a transfer failure, check the saved steps and the actual tenant state before retrying. Review access controls, retention and capacity before widening access. Visitors provide their own GMS credentials and model keys. They should never be deployment variables.
