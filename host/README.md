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

[image.mjs](image.mjs) creates a clean VM, installs Chromium, checks it launches and prints a snapshot ID. Record the ID and expiration. The image has a 14-day expiration. Rebuild before expiry and after changing Chromium or runtime dependencies. Refresh the local OIDC token if it expires.

Set these values in the production project settings, then [deploy](https://vercel.com/docs/cli/deploy) from **host/** using `vercel deploy --prod`.

| Setting | Value |
| --- | --- |
| `CHROME_SNAPSHOT` | Snapshot ID from the same Vercel project |
| `GYM_BROKER` | A fresh random secret generated with a password manager and shared only with the Worker |

The Worker must be able to POST to the resulting HTTPS `/api/session` endpoint without an interactive deployment login. The launcher requires the broker secret and only receives a session digest and a lifecycle operation. An unauthenticated POST should return **403**. Never put the broker secret in client code.

## 3. Configure the Worker

Use your own [D1 database and binding](https://developers.cloudflare.com/d1/get-started/). Apply [0000_browser.sql](../site/drizzle/0000_browser.sql) once to an empty database. Deploy `site/dist/server/index.js` as an ES module Worker with these bindings.

| Binding | Value |
| --- | --- |
| `DB` | D1 database binding with the session schema |
| `LAUNCHER` | Full HTTPS URL ending in `/api/session` |
| `GYM_BROKER` | [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/) matching the launcher |
| `BROWSER_UNTIL` | Future Unix timestamp in **milliseconds**. For a 24-hour pilot, compute it with `node -p "Date.now() + 86400000"`. |

When using a Sites project, set its own `SITE_PROJECT_ID` before `npm run build` to populate the generated hosting manifest. Keep a stable HTTPS origin for history and connections.

## 4. Verify before sharing

1. Open the Worker URL in a fresh browser profile. Inspect the response to the UI's same-origin `POST /state`. Expect `enabled: true`, `workday: "Connect"` and empty runs. If disabled, verify bindings and the expiry timestamp.
2. Follow the [GMS walkthrough](../README.md#run-against-gms) with synthetic tenant data. An authenticated session should show live frames, code and API results when used, and a priced replay when provider usage is available.
3. End the session. Confirm that the sandbox stopped and the saved replay still opens in the original profile. A 503 on launch can indicate expired snapshot, broker mismatch or deployment protection. Inspect the launcher phase without logging request bodies, cookies or headers.

The [Worker](../site/worker/index.js) caps allocation at two concurrent browsers, six qualifying starts per hour and 24 reservations total per database, including failed reservations. The total persists across deployments. Each session is limited to 4,800 routed requests and 25 minutes. The [runner](../server.mjs) allows 300 MiB of transfers per session. During a run it switches from live previews to recorded frames for the final 60 MiB. Tabs must send a frame cursor map to receive incremental replays. After a transfer failure, check the saved steps and the actual tenant state before retrying. Review access controls, retention and capacity before widening access. Visitors provide their own GMS credentials and model keys. They should never be deployment variables.
