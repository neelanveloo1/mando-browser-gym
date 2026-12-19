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
  const tally = ['pass', 'fail', 'unknown']
    .map((k) => [k, (v.checks || []).filter((c) => c.verdict === k).length])
    .filter(([, n]) => n)
    .map(([k, n]) => n + ' ' + verdict[k].toLowerCase())
    .join(' · ')
  const rows = (items) =>
    items
      .map(
        (c) =>
          `<li><b>${esc(c.criterion)}</b> · ${verdict[c.verdict]}<p>${esc(c.reason)}</p>${c.excerpt ? `<small>Answer · “${esc(c.excerpt)}”</small>` : ''}${c.source ? `<small>Check ${Number(c.step)} · ${esc(c.source)} · “${esc(c.quote)}”</small>` : ''}</li>`,
      )
      .join('')
  const claims = v.claims?.length ? `<h3>Answer claims</h3><ul>${rows(v.claims)}</ul>` : ''
  const scripts = v.steps.map(
    (s, i) =>
      `<details><summary>Check ${i + 1} · ${esc(s.calls.join(', ') || 'JavaScript')}</summary><pre>${esc(s.code)}</pre></details>`,
  )
  return `<div class="assessment"><h3>${title} · ${verdict[v.verdict] || 'Incomplete'}</h3><small>${tally}</small><small>${label(v)} · ${esc(charge(v))} · Separate from your grade</small>${v.error ? `<p>${esc(v.error)}</p>` : ''}<ul>${rows(v.checks || [])}</ul>${claims}${scripts.join('')}</div>`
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
  if (
    r.regrade?.claims ||
    (r.regrade && !r.result) ||
    !r.evaluation ||
    r.reset?.status !== 'verified' ||
    !r.reset.fingerprint ||
    !r.steps.some((s) => s.confirmed)
  )
    return original
  return (
    original +
    `<button id="regrade">Regrade with ${names[r.evaluation.model]} · metered</button>
    <small>Shares the task, anonymized answer and reconstructed records with the evaluator. No edits.</small>`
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
