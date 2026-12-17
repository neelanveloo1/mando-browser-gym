// Explicit manifests for the public site and private browser VM.
// Do not discover files by scanning the project. It also contains private runs.
export const uiModules = [
  'app.js', 'composer.js', 'connections.js', 'detail.js', 'device.js', 'display.js', 'dom.js',
  'history.js', 'ledger.js', 'library.js', 'player.js', 'review.js', 'runs.js', 'store.js',
]
export const runnerFiles = [
  'server.mjs', 'gym.mjs', 'session.mjs', 'agents.mjs', 'browser.mjs',
  'meter.mjs', 'package.json', 'package-lock.json',
]
