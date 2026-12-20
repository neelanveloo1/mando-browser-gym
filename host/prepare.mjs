// Only the runner enters the disposable browser VM.
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runnerFiles } from './assets.mjs'
import { build } from 'esbuild'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
mkdirSync('runner', { recursive: true })
// Discard retired bundles when upgrading an existing checkout.
for (const name of ['evaluate.mjs', 'research.mjs', 'rollback.mjs']) rmSync('runner/' + name, { force: true })
for (const entry of readdirSync('runner', { withFileTypes: true })) {
  if (!entry.isFile() || !runnerFiles.includes(entry.name))
    throw Error('Unexpected file in host/runner. Check the staging directory before rebuilding.')
}
for (const file of runnerFiles) {
  if (file !== 'workday.mjs') copyFileSync('../' + file, 'runner/' + file)
}

// Ship the interpreter with the runner so an existing Chrome snapshot still works.
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ['../workday.mjs'],
  outdir: 'runner',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  minify: true,
  banner: { js: "import {createRequire} from 'node:module';const require = createRequire(import.meta.url);" },
})
