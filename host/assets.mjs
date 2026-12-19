// Explicit manifests for the public site and private browser VM.
// Only these files may cross a deployment boundary.
export const uiModules = [
  'app.js', 'composer.js', 'connections.js', 'detail.js', 'device.js', 'display.js', 'dom.js',
  'history.js', 'ledger.js', 'library.js', 'player.js', 'review.js', 'runs.js', 'store.js',
]
export const runnerFiles = [
  'server.mjs', 'gym.mjs', 'evaluate.mjs', 'reset.mjs', 'research.mjs', 'restoration.ts', 'session.mjs', 'agents.mjs', 'browser.mjs',
  'meter.mjs', 'package.json', 'package-lock.json', 'workday.mjs', 'workday-schema.json.gz',
]
