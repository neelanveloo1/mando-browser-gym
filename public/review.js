import { $, esc, icon, notice, scrollToElement } from './dom.js'
import { needsReview, snapshot, traceStats } from './runs.js'
import { current, saveReview, state, archive } from './store.js'
import { count, label, stat } from './display.js'
import { checkpoint, charge } from './ledger.js'
import { frame, jump, pause, play } from './player.js'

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
function changes(r) {
  const value = (x) =>
    x === undefined ? '<em>Absent</em>' : esc(typeof x === 'string' && x.trim() ? x : JSON.stringify(x))
  const last = Math.min(r.reset?.taskSteps ?? r.frame, r.frame)
  const first = Math.min(r.beforeFrame ?? 0, last)
  const screen = (i, label) => `<button name="compareFrame" value="${i}">${label} · Step ${i}</button>`
  const entries = (r.diff || [])
    .map(({ source, late, rows }) => {
      const records = rows
        .map(
          ({ kind, id, name, fields }) => `<div class="change">
      <b>${esc(kind)} · ${esc(name)}</b><small>Workday ID · ${esc(id)}</small>
      ${fields
        .map(
          (
            f,
          ) => `<div class="field"><b title="${esc(f.path.join('.'))}">${esc(f.path.join(' › ').replaceAll('_', ' '))}</b>
        <div><small>${late ? 'First observed' : 'Before'}</small>${value(f.before)}</div><div><small>After</small>${value(f.after)}</div></div>`,
        )
        .join('')}
    </div>`,
        )
        .join('')
      const title = source.split('.').at(-1).replace(/^Get_/, '').replaceAll('_', ' ')
      return `<small title="${esc(source)}">${esc(title)}${late ? ' · Tracking started after earlier actions' : ''}</small>${records || '<p>No changes to these records.</p>'}`
    })
    .join('')
  const screens = !entries || r.browserInput
  return `<div class="changes">${entries || '<p>No before-and-after values are available. Review the screens and API calls.</p>'}
    ${r.partialDiff || r.reset?.status === 'blocked' ? '<p>Some records could not be checked. Verify the result in Workday.</p>' : ''}
    ${screens ? `<div class="pair">${screen(first, first ? 'Checkpoint' : 'Start')}${screen(last, 'Last task screen')}</div>` : ''}
    <small>${r.reset ? 'Values shown are from before cleanup. ' : ''}Check browser edits and any related business process events in Workday.</small></div>`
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
  const stats = traceStats(r)
  return `<article><div class="bar"><h2>What changed</h2><button class="link" id="replay">View replay</button></div>
      <small>${label(r)} · ${stat(r)} · ${esc(charge(r))}</small>${changes(r)}
      <h3>${r.error ? 'Run stopped' : 'Agent report'}</h3>${formatReport(r.error || r.result)}
      <div class="trace"><details><summary>Run details</summary>
      <p>${count(stats.browserActions, 'browser action')} · ${count(stats.scripts, 'script')} · ${stats.switches} tool ${stats.switches === 1 ? 'switch' : 'switches'}</p>
      <pre>${esc(JSON.stringify({ model: r.version, runnerSHA256: r.runnerSHA256, oauth: r.oauth, preflight: r.reset?.preflight, instructions: r.instructions, approvals: r.approvals, usage: r.meter, restoration: r.reset?.integrity }, null, 2))}</pre></details>
      <button id="downloadTrace">Download trace JSON</button><small>This file includes the task, code, and tenant data. Keep it private.</small></div>
    </article><section class="review"><div class="bar"><h2 tabindex="-1" id="reviewTitle">Your grade</h2><div id="saveState" role="status"></div></div>
      <div class="row grades"><button id="pass">${icon('check')}Pass</button><button id="fail">${icon('x')}Fail</button></div>
      <div id="failure"><select id="wrong" aria-label="First wrong step"><option value="">First wrong step (optional)</option>${options}</select>
      <button class="link" id="flag">Use current step</button><small id="wrongMeta"></small></div>
      <textarea rows="3" id="note" aria-label="Review notes" maxlength="2000" placeholder="Add a note (optional)…">${esc(note)}</textarea>
      <button id="save" class="primary">Save review</button><div id="afterGrade" class="bar" hidden><button class="link" id="toRuns">All runs</button><button class="link" id="reviewNext">Next review</button></div></section>`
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
  if (!drafts.has(r.id) && r.review && $('saveState').dataset.at !== String(r.review.at)) {
    $('saveState').dataset.at = String(r.review.at)
    $('note').value = r.review.note || ''
    $('wrong').value = r.review.wrong || ''
  }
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
  return notice(
    !archive ? 'Grade saved for this session' : state.account ? 'Grade saved to your account' : 'Grade saved locally',
  )
}

export const grading = {
  downloadTrace() {
    const r = current()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ format: 'config-gym/1', ...snapshot(r), metrics: traceStats(r) }, null, 2)], {
        type: 'application/json',
      }),
    )
    a.download = 'config-gym-' + r.id + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  },
  watch() {
    grading.replay()
    play()
  },
  compareFrame(b) {
    jump(+b.value)
    grading.replay()
  },
  grade() {
    pause()
    $('reviewTitle').focus({ preventScroll: true })
    return scrollToElement($('reviewTitle').closest('section'))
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

export { review, reviewState }
