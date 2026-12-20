# Mando CONFIG Gym

Give Claude, GPT, or Gemini a configuration task in a Workday implementation tenant. Each agent decides when to use the browser and when to call Workday APIs from JavaScript. Review the changes, check the cost, and grade the run.

[Open CONFIG Gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Agent loop](docs/agents.md) · [Reset guarantees](docs/restoration.md) · [CI](https://github.com/neelanveloo1/mando-browser-gym/actions/workflows/ci.yml)

## Development runs

We used the [pilot task](evidence/README.md#pilot-coverage) to debug resets. Two of five runs required manual cleanup. The fixes landed between attempts, so the later runs show how those fixes behaved on a known task. **We have no held-out results yet.**

[![Claude updated a job family and a work schedule in six code steps, then used the browser for 30 steps. The gym restored both records.](docs/walkthrough.svg)](evidence/pacific-claude.json)

[All 11 redacted GMS runs](evidence/README.md) are development examples. Run `node evidence/check.mjs` with Node 24.10+ to check the journals and recompute costs where token counts are available. [CI](.github/workflows/ci.yml) runs these checks offline and uses simulated services for regression tests.

## Run against GMS

Use a dedicated implementation tenant with test data, a direct Workday login, and a provider API key with available credits. **Agents can save real changes.** The provider receives the task, screenshots and tool results. Keep production data out of the session.

1. Type or dictate what you want changed in Workday and which settings to leave alone.
2. Choose a model, select **Reset after run** and click **Run task**.
3. Enter your tenant ID or login URL, sign in and connect the selected provider.
4. Watch the browser and inspect **Code** for API requests and results. Keep the tab open through cleanup.
5. Review the before-and-after values under **What changed**, select **Pass** or **Fail**, and save your review.

**Keep changes** is the default. A verified reset covers only the records the gym tracked. Check changes made in the browser, records first captured after an edit, and any business processes the run may have triggered.

## Compare runs

**Past runs → Reuse task** repeats a prompt with another model. The comparison tabs separate runner builds. Older runs without a build ID remain available in Past runs. Check the starting screen, tracked records, and any manual approvals.

For an independent test, [pin the runner before choosing the tasks](docs/restoration.md#test-on-unseen-tasks). The offline comparison check works with any task and any combination of browser and API actions.

**Download trace JSON** exports the instructions, actions, code, tool results, observed changes, timing, estimated model cost, reset status and saved human grade. Screens stay in the local replay. Treat traces as private tenant data.

## Run locally

Use Node 24.10+ and npm. The local runner needs no cloud deployment.

```sh
git clone https://github.com/neelanveloo1/mando-browser-gym.git
cd mando-browser-gym
npm ci --ignore-scripts
npm run browser
npm start
```

Open [mando-gym.localhost:4317](http://mando-gym.localhost:4317) in Chrome. For the full offline suite, install launcher dependencies with `npm ci --prefix host --ignore-scripts`, then run `npm run check` and `npm run test:e2e`.

[Trace format and tools](docs/agents.md) · [Setup and troubleshooting](docs/setup.md) · [Self-hosting](host/README.md)

[MIT](LICENSE) covers the original code and documentation. Third-party packages, Workday schema material and brand assets retain their own terms.
