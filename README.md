# CONFIG Gym for Workday GMS

Give Claude, GPT, or Gemini a configuration task in a Workday implementation tenant. Watch the agent switch between the browser and Workday APIs, inspect the changes, and grade the run.

[Open CONFIG Gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Run locally](#run-locally) · [Agent loop](docs/agents.md) · [Reset guarantees](docs/restoration.md) · [CI](https://github.com/neelanveloo1/workday-gms-config-gym/actions/workflows/ci.yml)

![One task goes to a model that can use Chromium or QuickJS to work in the same GMS tenant.](docs/execution.svg)

The model chooses its next action at every turn. It can read a record through the API, edit it in Chrome and query it again to check its work. The [runner](gym.mjs) returns screens and tool results to the same conversation.

## Run against GMS

Use a dedicated implementation tenant with test data, a direct Workday login, and a provider API key with available credits. **Agents can save real changes.** The provider receives the task, screenshots and tool results. Keep production data out of the session.

1. Type or dictate what you want changed in Workday and which settings to leave alone.
2. Choose a [model](docs/setup.md#model-selection), select **Reset after run** and click **Run task**.
3. Enter your tenant ID or login URL, sign in and connect the selected provider.
4. Watch the browser and inspect **Code** for API requests and results. Keep the tab open through cleanup.
5. Review the before-and-after values under **What changed**, select **Pass** or **Fail**, and save your review.

**Keep changes** is the default. A verified reset covers only the records the gym tracked. Check changes made in the browser, records first captured after an edit, and any business processes the run may have triggered.

## Where the run lives

The [site coordinator](site/worker/index.js) routes each session to a [private runner](server.mjs). The runner signs in before the model starts. JavaScript runs in a fresh QuickJS context with no direct network access. Calls to `workday.call()` go through the [authenticated Workday client](workday.mjs).

![The browser stores replay data, the coordinator keeps reservations and recovery markers, and a private VM runs Chromium and QuickJS.](docs/session.svg)

If the VM stops after a possible edit, the coordinator retains a [recovery marker](docs/restoration.md#interrupted-runs). An admin checks Workday before the next run. The browser saves the [replay](public/history.js) as it arrives and flags missing screens.

## Inside a GMS run

In [one pilot run](evidence/pacific-claude.json), Claude renamed a job family and changed a work schedule. The gym rejected the first schedule request before sending it to Workday. Claude corrected it, then used Chrome to find the updated schedule.

[![Six code steps, 30 browser steps and two restores. Both tracked collection hashes returned to their starting values. Agent time was 84.6 seconds and estimated model cost was $0.3145.](docs/walkthrough.svg)](evidence/pacific-claude.json)

Each icon shows one recorded step. The highlighted fourth step includes the rejected request. The [write journal](evidence/pacific-claude.json) shows the schedule restored first, followed by the job family. The hashes compare the two tracked collections. A human grades whether the edits met the request.

Two of five pilot attempts needed manual cleanup. We changed the harness between attempts to fix those failures. [All 11 redacted GMS traces](evidence/README.md) come from development tasks. **We have no held-out results yet.**

Run `node evidence/check.mjs` with Node 24.10+ to check the journals and recompute costs where token counts are available. [CI](.github/workflows/ci.yml) runs these checks offline and uses simulated services for regression tests.

## Compare runs

**Past runs → Reuse task** repeats a prompt with another model. The comparison tabs separate runner builds. Older runs without a build ID remain available in Past runs. Check the starting screen, tracked records, and any manual approvals.

For an independent test, [pin the runner before choosing the tasks](docs/restoration.md#test-on-unseen-tasks). The offline comparison check works with any task and any combination of browser and API actions.

**Download trace JSON** exports the instructions, actions, code, tool results, observed changes, timing, estimated model cost, reset status and saved human grade. Screens stay in the local replay. Treat traces as private tenant data.

## Run locally

Use Node 24.10+ and npm. The local runner needs no cloud deployment.

```sh
git clone https://github.com/neelanveloo1/workday-gms-config-gym.git
cd workday-gms-config-gym
npm ci --ignore-scripts
npm run browser
npm start
```

Open [mando-gym.localhost:4317](http://mando-gym.localhost:4317) in Chrome. For the full offline suite, install launcher dependencies with `npm ci --prefix host --ignore-scripts`, then run `npm run check` and `npm run test:e2e`.

[Trace format and tools](docs/agents.md) · [Setup and troubleshooting](docs/setup.md) · [Self-hosting](host/README.md)

[MIT](LICENSE) covers the original code and documentation. Third-party packages, Workday schema material and brand assets retain their own terms.
