// Only the runner enters the disposable browser VM.
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runnerFiles } from '../assets.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
mkdirSync('runner', { recursive: true })
for (const file of runnerFiles) copyFileSync('../' + file, 'runner/' + file)
