# Mando CONFIG Gym

Give Claude, GPT and Gemini the same Workday configuration task. Each agent can drive Chromium, call Workday APIs from JavaScript, or combine both. Compare saved changes, action traces, runtime and estimated model cost.

[Open the gym](https://mando-browser-gym.opalescentmanatee3.chatgpt.site/) · [Run locally](#run-locally) · [Offline benchmark](#test-the-evaluator) · [CI](https://github.com/neelanveloo1/mando-browser-gym/actions/workflows/ci.yml)

## Run against GMS

Use a disposable Workday implementation tenant with synthetic data, a direct Workday login and a funded model API key. **Agents can save real changes.** The provider receives the task, screenshots and tool results.

1. Describe a task in plain language. Include what must stay unchanged.
2. Choose a model, select **Reset after run** and click **Run task**.
3. Enter the tenant ID or login URL, sign in and connect the selected provider’s API key.
4. Watch the browser or open **Code** to inspect API calls. Keep the tab open through cleanup.
5. Review **What changed**, choose **Pass** or **Fail** and click **Save review**.

Open an attempt in **Past runs** and select **Reuse task** to try another model. Compare runs with matching tracked collections and baseline fingerprints. [Reset verification](docs/restoration.md) covers those records only. Check browser edits and downstream effects separately.

## Run locally

Use Node.js 24 and npm. No cloud deployment or `.env` file is required.

```sh
git clone https://github.com/neelanveloo1/mando-browser-gym.git
cd mando-browser-gym
npm ci --ignore-scripts
npm run browser
npm start
```

Open [mando-gym.localhost:4317](http://mando-gym.localhost:4317) in Chrome. Replays and grades stay in that browser profile.

## Test the evaluator

After installing dependencies, run `npm run benchmark` to check the verifier against [1,544 synthetic outcomes across 100 tasks](benchmark/README.md). No tenant or API key is required. To test the full browser workflow with fixtures, run [`npm run test:e2e`](test/local.e2e.mjs) after installing Chromium.

| [Example](benchmark/README.md#inspect-one-task) · Rename an existing location effective March 1, 2027 | Verdict |
| --- | --- |
| Original Workday ID, correct name and date | `PASS` |
| Correct values on a replacement record | `FAIL` |
| Incomplete readback | `UNKNOWN` |
| Restoration could not be verified | `INCONCLUSIVE` |

For live evaluation, choose **Review → Gold specification** and supply [executable checks](docs/evaluation.md). The runner hides them from the agent and captures the saved state before cleanup. Your grade stays separate.

Use **Download evidence JSON** to replay the verdict offline with `npm run replay -- /path/to/evidence.json`. Keep the export private. It contains full tracked records.

## Engineering guide

[Agent loop and tools](docs/agents.md) · [Setup and troubleshooting](docs/setup.md) · [Self-hosting](host/README.md) · [Adversarial tests](docs/adversarial.md) · [Engineering audit](docs/audit.md)
