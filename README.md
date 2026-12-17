# Mando Browser Gym

**[Open the gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/)** · [Past runs](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/#runs) · [Build and test](#build-and-test)

Give a browser agent a Workday configuration task in plain language. Watch it work in your GMS tenant, replay each step, and grade the result. Run the same task with Claude, GPT, or Gemini to compare where each agent gets stuck, how long it takes, and what it costs.

The gym requires an opening query from every model. After that, agents choose which screens to visit and when to query again. The replay shows that choice. The first query is part of the test setup and should not count as independent tool selection. Provider tools, safety checks, screen history and pricing differ, so compare the complete agent setups.

> **Can the agent finish the job?** A model might find the right theme, spend 30 clicks trying to open it, then report success without saving anything. The replay lets you check what happened and mark the first wrong step.

## Run your first task

The [hosted gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) runs in your browser with no installation. Bring a Workday GMS implementation tenant, a direct Workday login, and an API key with access to the model you want to try. External SSO redirects are blocked.

**Use a restricted test account and synthetic data.** The agent can edit and save configuration with your account's permissions. Your chosen provider receives the task, screenshots and query results after sign-in. Keep secrets out of the task.

1. Type a task or select **Dictate**. Leave the route through Workday up to the model.
2. Choose a model and select **Run task**.
3. Enter your tenant ID or Workday implementation sign-in URL. Sign in beside the hosted Chrome preview.
4. Once Workday Home appears, enter the selected provider's API key and start the run. You only need a key for that provider.
5. Watch the browser and step list. A **Query** step shows the JavaScript and the returned data in the viewer. Select **Code** at any point afterward to inspect the latest query without moving the replay. Close it to see Chrome again. If the gym pauses for approval, inspect the proposed action before choosing **Allow once**. Keep the tab open so it can save the replay.

Try this in a disposable tenant where you can restore the original theme.

> Figure out the current tenant branding, then change the branding to blue.

## Grade and compare

Before running, record the original theme and decide what counts as success. For the branding task, a reviewer might use this rubric.

| Check | Evidence to look for |
| --- | --- |
| Found the correct setting | The agent identified the active theme and the original color. |
| Made the intended edit | The agent saved a blue primary color on that theme and left unrelated settings alone. |
| Verified the result | Reopening the theme in Workday shows that the new color persisted. |

Open **Past runs**, choose an attempt, and scrub the timeline or use the arrow keys. Check the actual tenant, then select **Grade run**. Save a **Pass** or **Fail**, add notes, and optionally mark the first wrong step. Attempts that stop before the first action stay unscored.

Open **Run costs** for per-attempt estimates. The gym uses provider-reported token usage and [the rates in the code](meter.mjs). Missing usage can leave a run partially priced or unpriced. The gym has no dollar cap. Long runs can be expensive, and your provider's invoice can differ from the estimate.

To compare models, **restore the same tenant state and role** before each attempt. Choose another model on the replay or select **Reuse task**. Each attempt gets its own recording. Stopping a run, returning to Workday Home, and rewinding the replay all leave saved Workday changes in place.

## What stays on your device

- **Sessions** last up to 25 minutes and allow up to six runs. Each run has a 20-minute limit and a 340-step budget. The hosted pilot also limits how many browsers can start.
- **Remember on this device** is optional. The gym stores the last saved GMS login and one key per provider as encrypted records in your browser. A protected cookie holds the encryption key for up to a year. Future runs can reconnect from that browser profile across deployments. Anyone using that profile can use the saved connections.
- **Workday queries** use the same login as Chrome. The runner holds it in memory during your connected session and keeps it outside the JavaScript sandbox and model context.
- **End session** closes the hosted browser. **Connections → Forget this device** also removes saved connections while keeping your replays.
- **Replays (including query code and output), grades, and costs** stay in the browser profile that recorded them. Sign-in screens are excluded. Clearing site data can erase your history and saved connections.

## Build and test

Use Node.js 22.14 or newer and npm.

```sh
git clone https://github.com/neelanveloo1/mando-browser-gym.git
cd mando-browser-gym
npm ci --ignore-scripts
npm test
```

The tests use synthetic data, mocked provider responses, and an in-memory database. They require no Workday login, model key, or hosted browser. The test command also builds and checks the public Worker and stages the private browser runner. To build alone, run `npm run build`.

## How it works

The [web app](public/app.js) sends a task to the [site Worker](site/worker/index.js). The Worker routes each session to its own [Vercel Sandbox](host/api/session.mjs) running Chromium. The [runner](server.mjs) signs in to Workday. All three [provider adapters](agents.mjs) use one prompt and one [agent loop](gym.mjs).

1. **Query first.** The provider must call `workday_code` before the agent can act in Chrome. Invalid scripts get up to three attempts. If a valid request fails at Workday, the replay shows the error and the agent can continue in Chrome.
2. **Act in Chrome.** The model uses screenshots and [Playwright](browser.mjs) controls to inspect details, make changes and verify saves.
3. **Recover.** The model can run more queries when stuck, then resume the browser workflow. The timeline captures each query, browser step and cumulative model cost.

### The Workday MCP tool

Each run gets a private [in-memory MCP server](workday.mjs). A fixed [Workday Web Services](https://community-content.workday.com/en-us/public/products/platform-and-product-extensions/soap-api-reference.html) client fetches one page of configuration references using the signed-in account. The model's JavaScript runs in an isolated QuickJS context with a 200 ms execution budget and 8 MiB memory limit. It has no network, filesystem or credential access. All edits happen in Chrome.

For example, `source: "Organizations"`, `page: 1` and `code: "return records.filter(r => /sales/i.test(r.name))"` return matching names and IDs on that page. Other sources cover locations, job setup, schedules and frequencies. For tasks outside these reports, such as theme colors, `Tenant` verifies the tenant and organization count. The agent must inspect the actual setting in Chrome. There are at most 12 calls per run and 50 records per page. The runner resolves the service region from the validated Workday sign-in or Home hostname, even when Home uses the shared implementation domain. Web service access depends on tenant policy and account permissions.

The browser saves the [replay](public/history.js) and [human review](public/review.js) locally. The gym evaluates models. It does not train them automatically.

### Hosting your own instance

The hosted runner expects a per-session authorization hash. `npm start` launches that private service inside a provisioned sandbox. Use the hosted link above to run tasks without deploying infrastructure.

1. Install the launcher dependencies with `npm ci --prefix host --ignore-scripts` and run `npm run build`. The build stages the files listed in [assets.mjs](assets.mjs) under `host/runner/`, bundles the MCP server and JavaScript runtime there, and writes the Worker to `site/dist/server/index.js`.
2. With your own Vercel Sandbox access configured, run `node host/image.mjs` to create a Chromium snapshot. This provisions cloud resources and can incur charges. The snapshot expires after 14 days.
3. Deploy `host/` as a Vercel project. Set `CHROME_SNAPSHOT` to the snapshot ID and `GYM_BROKER` to a fresh, strong shared secret. The Worker must be able to reach the launcher's `/api/session` endpoint.
4. Bind a D1 database as `DB` on the Worker and apply the [session schema](site/drizzle/0000_browser.sql). Set `LAUNCHER` to the full HTTPS launcher endpoint, `GYM_BROKER` to the same secret, and `BROWSER_UNTIL` to a future Unix timestamp in milliseconds. For a Sites build, set `SITE_PROJECT_ID` to your own project ID before building.
5. Review the [pilot limits](site/worker/index.js) before publishing. The defaults allow two concurrent browsers, up to six qualifying launches per hour, and 24 reservations in total. Use a stable HTTPS origin for saved history and connections.

Keep deployment secrets in hosting settings. Visitors enter their own Workday credentials and API keys in the gym.
