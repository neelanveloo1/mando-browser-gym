import { costsFor, isCodex, priced } from './runs.js'
import { current, ids, state } from './store.js'
import { names, count, label, stat, time } from './display.js'
import { $, html, icon, logo, esc } from './dom.js'

const money = (n) => (n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2))
const settlement = (r) => state.settlements?.find((group) => group.ids.includes(r.id))
function charge(r) {
  if ((r.evaluation || r.regrade || r.setupFees) && !isCodex(r)) return totalFor([r, ...costsFor([r]).checks])
  if (priced(r)) return money(r.meter.usd) + (r.meter.missing || r.error ? ' partial' : ' est.')
  if (!r.end) return 'Awaiting usage'
  const group = settlement(r)
  if (group) return group.cents === 0 ? '$0.00' : 'In daily total'
  return !Number.isInteger(r.frame) || !(r.stepCount ?? r.steps.length) ? 'No usage returned' : 'Not tracked'
}
function usage(r) {
  if (!priced(r)) return ''
  const { input, output, responses } = r.meter
  return `${input.toLocaleString()} in · ${output.toLocaleString()} out · ${count(responses, 'response')}`
}
const sum = (runs) => runs.reduce((v, r) => v + r.meter.usd, 0)
const billed = (groups) => groups.reduce((v, group) => v + group.cents, 0) / 100
function totalFor(runs) {
  const known = runs.filter(priced)
  if (!known.length) return runs.length ? 'Unpriced' : '—'
  const partial = known.length !== runs.length || known.some((r) => r.meter.missing || r.error)
  return money(sum(known)) + (partial ? ' partial est.' : ' est.')
}
function breakdown(r) {
  const task = r.reset?.taskUsd
  const parts = []
  if (r.reset?.assisted && Number.isFinite(task) && priced(r))
    parts.push('Task ' + money(task), 'Cleanup ' + money(Math.max(0, r.meter.usd - task)))
  return parts.join(' · ')
}
function costs() {
  const runs = state.runs
  const { api, codex, checks } = costsFor(runs, settlement)
  const groups = state.settlements || []
  const total = totalFor([...api, ...checks])
  html($('costs'), icon('wallet') + (total === '—' ? 'Costs' : esc(total)))
  $('costs').title = 'Run costs · ' + total
  if (!$('ledger').open) return
  const selected = current()
  const rows = ids().map((id) => {
    const rs = runs.filter((r) => r.model === id && !isCodex(r))
    const prior = checks.filter((r) => r.model === id)
    const amount = totalFor([...api.filter((r) => r.model === id), ...prior])
    const variants = new Set(rs.map((r) => r.version))
    const detail =
      variants.size < 2
        ? ''
        : [...variants]
            .map((version) => {
              const group = rs.filter((r) => r.version === version)
              const cost = totalFor(group.filter((r) => !settlement(r)))
              return `<div class="bar subtotal"><span>${label(group[0])}</span><small>${count(group.length, 'attempt')}</small><span>${esc(cost)}</span></div>`
            })
            .join('')
    return (
      `<div class="bar"><b>${logo(id)} ${names[id]}</b><small>${count(rs.length, 'attempt')}</small><span>${esc(amount)}</span></div>` +
      detail
    )
  })
  const missing = api.filter((r) => !priced(r)).length
  const detail = []
  if (checks.length) detail.push('Prior review charges · ' + totalFor(checks))
  if (groups.length) detail.push(money(billed(groups)) + ' historical billing (separate)')
  if (missing > 0) detail.push(count(missing, 'attempt') + ' unpriced')
  if (codex.length)
    rows.push(
      `<div class="bar codexLine"><b>Codex</b><small>API equivalent</small><span>${esc(money(sum(codex)))} est.</span></div><small>Codex uses a subscription. Its estimate is excluded from API spend.</small>`,
    )
  if (groups.length)
    rows.push(`<details id="sources" ${$('sources')?.open ? 'open' : ''}><summary>Historical billing sources</summary>
    ${groups.map((g) => `<p>${esc(g.day)} UTC · ${esc(g.source)} · <strong>${esc(money(g.cents / 100))}</strong></p>`).join('')}
    <p>Daily totals cover the listed keys. The gym did not record individual charges on those runs. Each total is counted once.</p></details>`)
  const summary = esc(detail.join(' · ') || 'API spend in USD')
  html($('totals'), `<div class="costTotal">${esc(total)} <small>${summary}</small></div>` + rows.join(''))
  const charges = runs.map(
    (r) =>
      `<button aria-current="${r === selected}" name="openRun" value="${r.id}" title="${esc(r.task)}">${logo(r.model)}<span>${label(r)} · ${time(r)}<small>${esc(usage(r) || stat(r))}</small><small>${esc(breakdown(r))}</small></span><span>${esc(charge(r))}</span></button>`,
  )
  html($('charges'), charges.join('') || '<p>Start a model run to track usage.</p>')
}

function checkpoint(r, step) {
  const s = r.steps[step - 1]
  if (!s) return ''
  const seconds = Math.max(0, Math.floor((s.at - r.start) / 1000))
  const when = Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
  return when + (Number.isFinite(s.spend) ? ' · ' + money(s.spend) + (s.partial ? ' partial' : ' est.') : '')
}
function spendAt(r, n) {
  if ($('runCost').hidden) return
  const group = settlement(r)
  const through = r.steps[n - 1]?.spend
  const notes = []
  if (r.reset?.assisted) notes.push(breakdown(r))
  if (isCodex(r)) notes.push('Codex · API equivalent')
  if (n > 0 && n < r.frame && Number.isFinite(through)) notes.push(`Through step ${n} · ${money(through)}`)
  if (group?.cents) notes.push(money(group.cents / 100) + ' across ' + count(group.ids.length, 'run'))
  const title = (priced(r) ? 'Total · ' : '') + charge(r)
  const detail = notes.map((line) => `<small>${esc(line)}</small>`).join('')
  html($('runCost'), `${icon('wallet')}<span>${esc(title)}${detail}</span>${icon('chevron-right')}`)
}

export function openLedger() {
  $('ledger').showModal()
  costs()
  const at = $('charges').querySelector('[aria-current=true]')
  if (at) at.scrollIntoView({ block: 'nearest' })
  else $('charges').scrollTop = 0
}

export { charge, costs, settlement, usage, spendAt, checkpoint }
