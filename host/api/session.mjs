// The public site sends a session digest only. GMS and provider secrets never pass through this launcher.
import { ticket } from './connection.mjs'
import { Sandbox } from '@vercel/sandbox'
import { checkCredits, slice, maxDuration } from '../credits.mjs'
import { readFileSync } from 'node:fs'
import { runnerFiles } from '../assets.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
const port = 4242
const allow = [
  '*.workday.com',
  '*.workdaycdn.com',
  '*.myworkdaycdn.com',
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
]

export default async function session(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  if (
    req.method !== 'POST' ||
    !process.env.GYM_BROKER ||
    req.headers.authorization !== 'Bearer ' + process.env.GYM_BROKER
  )
    return res.status(403).end()
  const { hash, end, renew, intervals, origin, check } = req.body || {}
  if (check) {
    try {
      return res.status((await checkCredits(intervals)) ? 200 : 402).json({ phase: 'credits' })
    } catch {
      return res.status(503).json({ phase: 'credits' })
    }
  }
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return res.status(400).end()
  const name = 'gym-' + hash.slice(0, 28)
  let box,
    phase = 'capacity'
  try {
    if (end) {
      const running = await Sandbox.get({ name })
      if (running.tags?.gym !== hash) return res.status(403).end()
      if (running.status === 'running') await running.stop()
      return res.json({ ended: true })
    }
    // Reserve short compute intervals. An ambiguous retry must not extend twice.
    phase = 'credits'
    if (renew) {
      const running = await Sandbox.get({ name })
      if (running.tags?.gym !== hash || running.status !== 'running') return res.status(410).end()
      const expires = running.expiresAt.getTime()
      if (expires > renew + 1000) return res.json({ expires })
      const duration = Math.min(slice, maxDuration - running.timeout)
      if (duration <= 0) return res.status(409).json({ phase: 'duration' })
      if (!(await checkCredits(intervals, duration, expires))) return res.status(402).json({ phase })
      phase = 'extend'
      await running.extendTimeout(duration)
      return res.json({ expires: running.expiresAt.getTime() })
    }
    if (!(await checkCredits(intervals, slice))) return res.status(402).json({ phase })
    phase = 'capacity'
    const site = new URL(origin)
    if (site.origin !== origin || site.protocol !== 'https:') return res.status(400).end()
    const snapshotId = process.env.CHROME_SNAPSHOT
    if (!snapshotId) throw Error('Browser image required')
    const issuer = process.env.GYM_CONNECTION_WRAP && process.env.VERCEL_PROJECT_PRODUCTION_URL
    box = await Sandbox.create({
      name,
      persistent: false,
      ports: [port],
      tags: { gym: hash },
      source: { type: 'snapshot', snapshotId },
      networkPolicy: { allow: [...allow, site.hostname, ...(issuer ? [issuer] : [])] },
      resources: { vcpus: 1 },
      timeout: slice,
      region: 'iad1',
    })
    phase = 'source'
    const dir = process.cwd() + '/runner'
    await box.writeFiles(runnerFiles.map((path) => ({ path, content: readFileSync(dir + '/' + path) })))
    phase = 'browser'
    const check = await box.runCommand({
      cmd: 'node',
      args: [
        '--input-type=module',
        '-e',
        "import {chromium} from 'playwright-core';const browser=await chromium.launch();await browser.close()",
      ],
    })
    if (check.exitCode) throw Error()
    phase = 'startup'
    const expires = box.expiresAt.getTime()
    await box.runCommand({
      cmd: 'node',
      args: ['server.mjs'],
      env: {
        GYM_SESSION_HASH: hash,
        ...(issuer && {
          GYM_CONNECTION_URL: 'https://' + issuer + '/api/connection',
          GYM_CONNECTION_TICKET: ticket(hash, process.env.GYM_BROKER),
        }),
        GYM_RUNNER: req.body.runner || '',
        GYM_RENEW_URL: origin + '/renew',
        GYM_EXPIRES: String(expires),
      },
      detached: true,
    })
    const endpoint = box.domain(port)
    for (let attempt = 0; attempt < 15; attempt++) {
      await sleep(400)
      const r = await fetch(endpoint + '/state', {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(4000),
      }).catch(() => null)
      if (r?.status === 403) return res.json({ endpoint, expires })
    }
    throw Error()
  } catch (e) {
    if (box) await box.stop().catch(() => {})
    console.warn('Browser unavailable', phase, e?.status ?? '')
    return res.status(503).json({ phase })
  }
}
