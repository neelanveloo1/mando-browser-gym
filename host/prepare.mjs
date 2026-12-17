// Only the runner enters the disposable browser VM.
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runnerFiles } from '../assets.mjs'
import { build } from 'esbuild'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
mkdirSync('runner', { recursive: true })
for (const file of runnerFiles) copyFileSync('../' + file, 'runner/' + file)

// Ship the interpreter with the runner so an existing Chrome snapshot still works.
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ['../workday.mjs'],
  outfile: 'runner/workday.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  minify: true,
  banner: { js: "import {createRequire} from 'node:module';const require = createRequire(import.meta.url);" },
})
