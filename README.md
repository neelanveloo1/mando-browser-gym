# Mando CONFIG Gym

Watch Claude, GPT or Gemini configure a real Workday implementation tenant. Each agent gets the same task, a Chromium session and JavaScript access to Workday APIs. The model chooses when to switch tools. A human reviews the changes.

[Open CONFIG Gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Agent loop](docs/agents.md) · [Reset guarantees](docs/restoration.md) · [CI](https://github.com/neelanveloo1/mando-browser-gym/actions/workflows/ci.yml)

## Recorded runs

[Six redacted GMS runs](evidence/README.md) cover two tasks. Codex handled the approval prompts. The files let you check the operator’s records for consistency. They carry no independent attestation from Workday or the providers.

[Claude](evidence/handoff-claude.json), [GPT](evidence/handoff-openai.json) and [Gemini](evidence/handoff-gemini.json) each renamed a pilot job family through Workday APIs and used the browser for the handoff. The tracked records returned to their starting fingerprints. The [second task](evidence/README.md#2-job-family-and-work-schedule) also changed a work schedule. The [historical costs](evidence/README.md#1-job-family-and-browser-handoff) predate Claude prompt caching in the Gym.

Run `node evidence/check.mjs` in a clone with Node 24.10+. It checks the archived transitions and recomputes costs for the mixed-tool runs without credentials. [CI](.github/workflows/ci.yml) checks those records offline and uses simulated services for regression tests. A live run needs your own tenant.

## Run against GMS

Use a disposable test tenant, a direct Workday login and a funded provider API key. **Agents can save real changes.** The provider receives the task, screenshots and tool results. Keep production data out of the session.

1. Type or dictate a task. State what must stay unchanged.
2. Choose a model, select **Reset after run** and click **Run task**.
3. Enter your tenant ID or login URL, sign in and connect the selected provider.
4. Watch the browser and inspect **Code** for API requests and results. Keep the tab open through cleanup.
5. Inspect **What changed**, mark **Pass** or **Fail** and save your review.

**Keep changes** is the default. A verified reset covers only tracked records. Review browser edits, late discoveries and downstream effects separately.

## Inspect an attempt

**Past runs → Reuse task** repeats a prompt with another model. Compare the starting screen, tracked collections, baseline fingerprints and human interventions. The [provider adapters](agents.mjs) use different native screenshot and history protocols.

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
