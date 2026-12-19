import { $, esc, icon, notice, scrollToElement } from './dom.js'
import { needsReview } from './runs.js'
import { current, saveReview, state, archive } from './store.js'
import { label, stat, names } from './display.js'
import { checkpoint, charge } from './ledger.js'
import { frame, pause } from './player.js'

const drafts = new Map()
export function discardDraft(id) {
  drafts.delete(id)
}
// Only render known formatting after escaping every character of provider text.
function formatReport(text) {
  const inline = (s) =>
    esc(s)
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
      .replace(/\x60([^\x60\n]+)\x60/g, '<code>$1</code>')
  const lines = String(text || '').split(/\r?\n/)
  function row(line, tag) {
    const cells = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
    return '<tr>' + cells.map((s) => `<${tag}>${inline(s.trim())}</${tag}>`).join('') + '</tr>'
  }
  let html = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (line.startsWith('|') && /^\s*\|[\s|:-]+\|\s*$/.test(lines[i + 1])) {
      html += '<div class="reportGrid"><table><thead>' + row(line, 'th') + '</thead><tbody>'
      i++
      while (lines[i + 1]?.trim().startsWith('|')) html += row(lines[++i], 'td')
      html += '</tbody></table></div>'
    } else if (/^#{1,5} /.test(line)) html += '<h3>' + inline(line.replace(/^#+ /, '')) + '</h3>'
    else html += '<p>' + inline(line.replace(/^[-*] /, '• ')) + '</p>'
  }
  return html
}
function assessment(v, title = 'Outcome check') {
  if (!v) return ''
  const verdict = { pass: 'Satisfied', fail: 'Contradicted', unknown: 'Unverified', partial: 'Partially complete' }
  const percent = (n) => Math.round(100 * n) + '%'
  if (v.plan) {
    const { plan, judges, checks = [] } = v
    const metrics = [
      ['Confirmed', v.confirmed == null ? '—' : percent(v.confirmed)],
      ['Evidence coverage', v.coverage == null ? '—' : percent(v.coverage)],
      ['Judge agreement', v.compared ? v.agreed + ' / ' + v.compared : '—'],
    ]
    const disputes = checks.filter((c) => c.disputed).length
    const missing = v.panel
      ? Object.keys(names)
          .filter((id) => !judges.some((j) => j.model === id && !j.error))
          .map((id) => names[id])
      : []
    return `<div class="assessment benchmark"><h3>${title} · ${verdict[v.verdict]}</h3>
    <small>${v.panel ? 'Panel' : 'Single judge'} · ${v.completed || 0} completed · ${esc(charge(v))} · Separate from your grade</small>
    <div class="scores">${metrics.map(([key, n]) => `<div><b>${n}</b><small>${key}</small></div>`).join('')}</div>
    ${missing.length ? `<p>Incomplete panel · ${missing.join(', ')} unavailable. Review manually.</p>` : ''}
    ${disputes ? `<p>${disputes} disputed · See individual findings below.</p>` : ''}
    ${v.error ? `<p>${esc(v.error)}</p>` : ''}
    <small>${checks.filter((c) => c.verdict === 'pass').length} satisfied · ${checks.filter((c) => c.verdict === 'fail').length} contradicted · ${checks.filter((c) => c.verdict === 'unknown').length} unverified. Confirmed and coverage use outcome weights. Agreement excludes automated checks and unanimous abstentions.</small>
    <details><summary>Frozen rubric · ${esc(plan.id.slice(0, 12))} · ${plan.criteria.length} checks</summary>
    <p>Prepared by ${esc(plan.version)} · ${esc(new Date(plan.created).toLocaleString())}. Each outcome has equal weight, shared across its checks.</p>
    <small>Evidence ${esc(v.fingerprint?.slice(0, 12) || 'unavailable')}</small>
    <ol>${plan.criteria.map((c) => `<li><b>${esc(c.group)}</b> · ${esc(c.criterion)}<small>${esc(c.resources.join(', '))}</small></li>`).join('')}</ol></details>
    ${checks
      .map(
        (
          c,
          i,
        ) => `<details${c.disputed ? ' open' : ''}><summary><strong class="${c.verdict}">${c.disputed ? 'Disputed' : verdict[c.verdict]}</strong> · ${esc(c.criterion)}</summary>
      <small>${esc(c.group)} · ${(100 * c.weight).toFixed(1)}% · ${c.fixed ? 'Computed from records' : 'Judge assessment'}</small>
      ${
        c.fixed
          ? finding(c)
          : judges
              .filter((j) => !j.error)
              .map((j) => `<p><b>${names[j.model]} · ${verdict[j.checks[i].verdict]}</b></p>${finding(j.checks[i])}`)
              .join('') || esc(c.reason)
      }
    </details>`,
      )
      .join('')}
    ${judges.map((j) => `<details><summary>${label(j)} · ${esc(j.error || verdict[j.verdict])} · ${esc(charge(j))}</summary>${assessment(j, 'Judge')}</details>`).join('')}
    ${v.charges.map((j) => `<details><summary>Rubric setup · ${label(j)} · ${esc(charge(j))}</summary>${scriptsFor(j)}</details>`).join('')}</div>`
  }
  function finding(c) {
    return `<p>${esc(c.reason)}</p>${c.excerpt ? `<small>Answer · “${esc(c.excerpt)}”</small>` : ''}${c.source ? `<small>${c.step ? 'Check ' + Number(c.step) + ' · ' : ''}${esc(c.source)} · “${esc(c.quote)}”</small>` : ''}`
  }
  const tally = ['pass', 'fail', 'unknown']
    .map((k) => [k, (v.checks || []).filter((c) => c.verdict === k).length])
    .filter(([, n]) => n)
    .map(([k, n]) => n + ' ' + verdict[k].toLowerCase())
    .join(' · ')
  const rows = (items) =>
    items.map((c) => `<li><b>${esc(c.criterion)}</b> · ${verdict[c.verdict]}${finding(c)}</li>`).join('')
  const claims = v.claims?.length ? `<h3>Answer claims</h3><ul>${rows(v.claims)}</ul>` : ''
  function scriptsFor(v) {
    return v.steps
      .map(
        (s, i) =>
          `<details><summary>Check ${i + 1} · ${esc(s.calls.join(', ') || 'JavaScript')}</summary><pre>${esc(s.code)}</pre></details>`,
      )
      .join('')
  }
  return `<div class="assessment"><h3>${title} · ${verdict[v.verdict] || 'Incomplete'}</h3><small>${tally}</small><small>${label(v)} · ${esc(charge(v))} · Separate from your grade</small>${v.error ? `<p>${esc(v.error)}</p>` : ''}<ul>${rows(v.checks || [])}</ul>${claims}${scriptsFor(v)}</div>`
}
function checks(r) {
  let original = assessment(r.evaluation)
  if (r.regrade)
    original =
      assessment(r.regrade, 'Replay regrade') +
      (r.regrade.previous || [])
        .map(
          (v, i) => `<details><summary>Earlier regrade ${i + 1}</summary>${assessment(v, 'Replay regrade')}</details>`,
        )
        .join('') +
      '<small>Reconstructed from confirmed edits and a matching restored baseline.</small><details><summary>Original check</summary>' +
      original +
      '</details>'
  if (r.reset?.status !== 'verified' || !r.reset.fingerprint || !r.steps.some((s) => s.confirmed)) return original
  return (
    original +
    `<div class="recheck"><button id="panelGrade" name="regrade" value="panel">Regrade with panel</button>
    <button id="regrade" value="${esc(r.evaluation?.model || r.evaluation?.judges?.[0]?.model || r.model)}">Regrade with ${names[r.evaluation?.model || r.evaluation?.judges?.[0]?.model || r.model]}</button></div>
    <small>Metered · Shares the task, anonymized answer and reconstructed records with the selected judge or all saved and connected providers for a panel. No edits.</small>`
  )
}
function review(r) {
  const { wrong, note } = drafts.get(r.id) || r.review || {}
  const options = r.steps
    .slice(0, r.reset?.taskSteps)
    .map(
      (s, i) =>
        `<option value="${i + 1}" ${wrong === i + 1 ? 'selected' : ''}>Step ${i + 1} · ${esc(s.action.slice(0, 55))}</option>`,
    )
    .join('')
  return `<article><div class="bar"><h2>${r.error ? 'Run stopped' : 'Agent report'}</h2><button class="link" id="replay">Back to replay ${icon('arrow-up')}</button></div>
      <small>${label(r)} · ${stat(r)}</small>${formatReport(r.error || r.result)}
      <div id="checks">${checks(r)}</div><small>Verify the result in Workday before grading.</small></article>
    <section class="review"><div class="bar"><h2 tabindex="-1" id="reviewTitle">Your review</h2><div id="saveState" role="status"></div></div>
      <div class="row grades"><button id="pass">${icon('check')}Pass</button><button id="fail">${icon('x')}Fail</button></div>
      <div id="failure"><select id="wrong" aria-label="First wrong step"><option value="">First wrong step (optional)</option>${options}</select>
      <button class="link" id="flag">Use current step</button><small id="wrongMeta"></small></div>
      <textarea rows="3" id="note" aria-label="Review notes" maxlength="2000" placeholder="Add a note (optional)…">${esc(note)}</textarea>
      <button id="save" class="primary">Save review</button><div id="afterGrade" class="bar" hidden><button class="link" id="toRuns">All runs</button><button class="link" id="reviewNext">Next review ${icon('arrow-right')}</button></div></section>`
}
function editReview(verdict) {
  const r = current()
  const prev = drafts.get(r.id) || r.review
  drafts.set(r.id, {
    verdict: verdict || prev?.verdict,
    note: $('note').value,
    wrong: Number($('wrong').value) || null,
  })
  reviewState(r)
}
function reviewState(r) {
  const d = drafts.get(r.id) || r.review
  const dirty =
    (d?.note || '') !== (r.review?.note || '') ||
    d?.verdict !== r.review?.verdict ||
    (d?.verdict === 'fail' && (d.wrong || null) !== (r.review?.wrong || null))
  for (const id of ['pass', 'fail']) $(id).setAttribute('aria-pressed', d?.verdict === id)
  $('saveState').textContent = dirty ? 'Unsaved' : r.review ? 'Saved' : ''
  $('save').textContent = r.review ? 'Update review' : 'Save review'
  $('save').disabled = !dirty || !d?.verdict
  $('afterGrade').hidden = dirty || !r.review
  $('reviewNext').hidden = !state.runs.some((item) => item.id !== r.id && needsReview(item))
  $('failure').hidden = d?.verdict !== 'fail'
  $('wrongMeta').textContent = d?.wrong ? 'First error at ' + checkpoint(r, d.wrong) : ''
}

document.addEventListener('input', (e) => {
  if (['note', 'wrong'].includes(e.target.id)) editReview()
})

export async function submitReview(render) {
  const r = current()
  const draft = drafts.get(r.id)
  await saveReview(r, draft)
  if (drafts.get(r.id) === draft) drafts.delete(r.id)
  render()
  if (current()?.id === r.id) $('reviewTitle').focus({ preventScroll: true })
  return notice(!archive ? 'Grade saved for this session' : 'Grade saved locally')
}

export const grading = {
  grade() {
    pause()
    $('reviewTitle').focus({ preventScroll: true })
    return scrollToElement($('reports'))
  },
  replay() {
    $('play').focus({ preventScroll: true })
    return scrollToElement($('viewer'))
  },
  flag() {
    if (!frame) return notice('Select a recorded action first.')
    $('wrong').value = frame
    return editReview()
  },
  pass: () => editReview('pass'),
  fail: () => editReview('fail'),
}

export { review, reviewState, checks }
