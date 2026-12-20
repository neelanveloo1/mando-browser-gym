// Only the launcher can see the team's credit ledger. The Worker gets a decision.
export const slice = 5 * 60_000
export const maxDuration = 24 * 60 * 60_000

// One full 5-minute interval in iad1 (1 vCPU + 2 GB) plus launcher overhead,
// rounded up to a cent. Account for concurrent and recently issued intervals.
const intervalUSD = Math.ceil((100 * (0.128 + 2 * 0.0212) * slice) / 3600000) / 100

export function funded({ creditLedgers }, now, intervals, duration = slice, expires = now) {
  const ledger = creditLedgers.find(
    (l) =>
      l.currency === 'USD' &&
      l.title === 'Included Allocation (USD)' &&
      Date.parse(l.periodStart) <= now &&
      now < Date.parse(l.periodEnd),
  )
  if (
    !ledger ||
    !Number.isFinite(ledger.remaining) ||
    !Number.isFinite(ledger.total) ||
    ledger.remaining > ledger.total ||
    !Number.isSafeInteger(intervals) ||
    intervals < 1
  )
    throw Error('Invalid usage information')
  return (
    ledger.remaining >= intervals * intervalUSD && Date.parse(ledger.periodEnd) >= Math.max(now, expires) + duration
  )
}

export async function checkCredits(intervals, duration, expires) {
  const { GYM_CREDIT_READER: token, GYM_TEAM_ID: team } = process.env
  if (!token || !team) throw Error('Credit reader unavailable')
  const url = new URL('https://api.vercel.com/v1/invoices/pre-commitment-usage')
  url.searchParams.set('teamId', team)
  const r = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(7000),
  })
  if (!r.ok) {
    const { error } = await r.json().catch(() => ({}))
    console.warn(
      'Credit lookup failed',
      r.status,
      /expired|invalid token|token has been|not active|revoked/i.test(error?.message)
        ? 'invalid credential'
        : 'permission',
    )
    throw Error('Credit lookup failed')
  }
  return funded(await r.json(), Date.now(), intervals, duration, expires)
}
