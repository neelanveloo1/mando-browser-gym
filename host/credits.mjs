// Only the signed launch decision and freshness timestamp leave this machine.
// $1 for reporting lag + ten cents per launch in the rolling hour.
// One 25-minute browser at full CPU and 2 GB in iad1 is about 7.1 cents.
const minimumUSD = 1 + 6 * 0.1
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { sign } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export function allowance({ creditLedgers }, now) {
  const ledger = creditLedgers.find(
    (l) =>
      l.currency === 'USD' &&
      l.title === 'Included Allocation (USD)' &&
      Date.parse(l.periodStart) <= now &&
      now < Date.parse(l.periodEnd),
  )
  if (
    !ledger ||
    !Number.isFinite(ledger.total) ||
    !Number.isFinite(ledger.remaining) ||
    ledger.remaining > ledger.total
  )
    throw Error('Included credits unavailable')
  return { checked: now, allowed: ledger.remaining >= minimumUSD && Date.parse(ledger.periodEnd) >= now + 3600000 }
}

export function signedUpdate(grant, key) {
  const body = JSON.stringify({ checked: grant.checked, allowed: grant.allowed })
  const signature = sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' })
  return {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Gym-Signature': signature.toString('base64') },
    body,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [site, team, pem] = process.argv.slice(2)
  const url = new URL('/credits', site)
  if (url.protocol !== 'https:' || !/^team_[a-zA-Z0-9]+$/.test(team)) throw Error('Expected HTTPS origin and team ID')
  const now = Date.now()
  const raw = execFileSync('vercel', ['api', '/v1/invoices/pre-commitment-usage?teamId=' + team, '--raw'], {
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const grant = allowance(JSON.parse(raw), now)
  const r = await fetch(url, { ...signedUpdate(grant, readFileSync(pem)), signal: AbortSignal.timeout(12000) })
  if (!r.ok || (await r.json()).checked !== now) throw Error('Credit update failed')
  console.log('Included credits checked', new Date(now).toISOString())
}
