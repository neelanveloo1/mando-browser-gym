# Mando CONFIG Gym

Watch Claude, GPT or Gemini configure a real Workday implementation tenant. Each agent gets the same task, a Chromium session and JavaScript access to Workday APIs. The model chooses when to switch tools. A human reviews the changes.

[Open CONFIG Gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Agent loop](docs/agents.md) · [Reset guarantees](docs/restoration.md) · [CI](https://github.com/neelanveloo1/mando-browser-gym/actions/workflows/ci.yml)

[![Claude used six code steps and thirty browser steps. Two tracked changes were reversed before human review.](docs/walkthrough.svg)](evidence/pacific-claude.json)

## Inspect a real run

[Eleven redacted GMS attempts](evidence/README.md) include two where cleanup stopped. In the [latest experiment](evidence/README.md#pilot-coverage), the agents renamed a job family and changed its work schedule. [Claude](evidence/pacific-claude.json) and [GPT](evidence/pacific-openai.json) finished with unattended resets. [Gemini](evidence/pacific-gemini.json) needed review on an earlier build. A reset verifies the tracked records. A person still has to judge the work.

Run `node evidence/check.mjs` with Node 24.10+ in a clone. It checks the write journals and recomputes costs where token counts are available. The archive contains operator recordings without independent attestation. [CI](.github/workflows/ci.yml) checks them offline and uses simulated services for regression tests.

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

[MIT](LICENSE) covers the original code and documentation. Third-party packages, Workday schema material and brand assets retain their own terms.
