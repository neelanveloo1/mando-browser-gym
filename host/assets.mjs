import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Explicit manifests for the public site and private browser VM.
// Only these files may cross a deployment boundary.
export const uiModules = [
  'app.js', 'composer.js', 'connections.js', 'detail.js', 'device.js', 'display.js', 'dom.js',
  'archive.js', 'history.js', 'ledger.js', 'library.js', 'player.js', 'review.js', 'runs.js', 'store.js',
]
export const runnerFiles = [
  'server.mjs', 'gym.mjs', 'reset.mjs', 'records.mjs', 'rollback.ts', 'restoration.ts', 'session.mjs', 'agents.mjs', 'browser.mjs',
  'meter.mjs', 'package.json', 'package-lock.json', 'workday.mjs', 'workday-schema.json.gz',
]

// Hash the files used by the session, including uncommitted changes. The hosted
// bundle already contains workday-schema.mjs. No credentials enter this manifest.
export function runnerSource(dir, local = false) {
  const paths = local ? [...runnerFiles, 'workday-schema.mjs'] : runnerFiles
  const files = paths.map(path => ({ path, content: readFileSync(join(dir, path)) }))
  const hash = createHash('sha256')
  for (const { path, content } of files) hash.update(JSON.stringify([path, content.length])).update(content)
  return { files, sha256: hash.digest('hex') }
}
