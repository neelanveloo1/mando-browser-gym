import { $, html, icon, logo, esc } from './dom.js'
import { needsReview, calibration } from './runs.js'
import { archive, findRun, recordingProblem, running, state } from './store.js'
import { badge, count, names, namespace, stat, time } from './display.js'
import { charge } from './ledger.js'
import { savedTenant } from './device.js'

let gradeFilter = 'all'
const grades = { all: 'All runs', review: 'Needs review', pass: 'Passed', fail: 'Failed' }
const matching = (r, key) => key === 'all' || (key === 'review' ? needsReview(r) : r.review?.verdict === key)

function row(r) {
  const changed = r.diff?.reduce((sum, set) => sum + set.rows.length, 0)
  const meta = [time(r), changed != null && count(changed, 'tracked change'), namespace(r)].filter(Boolean).join(' · ')
  const remove = archive
    ? `<button class="icon forget" name="removeReplay" value="${r.id}" title="Delete replay" aria-label="Delete replay from ${esc(time(r))}">${icon('trash-2')}</button>`
    : ''
  return `<div class="attemptRow"><button class="openRun" name="openRun" value="${r.id}" title="${esc(r.task)}">
      <span class="rowTask"><b>${esc(r.task)}</b><small>${esc(meta)}</small></span>
      <span class="rowModel">${logo(r.model)}${names[r.model]}</span>
      <span class="rowSteps">${count(r.reset?.taskSteps ?? r.steps.length, 'step')}<small>${stat(r)}</small></span>
      <span class="rowCost">${esc(charge(r))}</span>
      ${badge(r)}${icon('chevron-right')}</button>${remove}</div>`
}
function workspaceStatus(composing) {
  if (recordingProblem) return 'Storage unavailable · Replays may be incomplete'
  if (composing) return 'The agent can make changes in Chrome or through Workday APIs.'
  if (state.workday === 'Ready') return 'Connected to ' + state.tenant
  if (savedTenant()) return savedTenant() + ' · Signs in when you run a task'
  return 'Saved in this browser · Sign in to run tasks'
}
export function renderLibrary() {
  const attempts = state.runs.filter((r) => r.end)
  const live = running()
  $('activeRun').hidden = !live
  if (live)
    html(
      $('activeRun'),
      badge(live) + '<b>' + esc(live.task) + '</b><span>' + esc(charge(live)) + '</span>' + icon('arrow-up-right'),
    )
  const composing = location.hash === '#new'
  $('pageTitle').textContent = composing ? 'New task' : 'Past runs'
  $('runCount').textContent = attempts.length || ''
  $('runCount').hidden = composing
  $('stackTitle').hidden = !composing || !attempts.length
  $('libraryTools').hidden = !attempts.length
  $('workspaceStatus').textContent = workspaceStatus(composing)
  $('newTask').disabled = !!live
  const filters = Object.entries(grades).map(([key, title]) => {
    const n = attempts.filter((r) => matching(r, key)).length
    return `<button name="filterGrade" value="${key}" aria-pressed="${gradeFilter === key}">${title}${key === 'all' ? '' : '<span>' + n + '</span>'}</button>`
  })
  html($('runFilters'), filters.join(''))
  const query = $('findTask').value.trim().toLowerCase()
  const who = $('findModel').value
  const visible = attempts.filter(
    (r) =>
      matching(r, gradeFilter) &&
      (!who || r.model === who) &&
      (!query || [r.task, namespace(r), names[r.model], r.version].join(' ').toLowerCase().includes(query)),
  )
  $('storageNote').textContent = recordingProblem
    ? 'Storage unavailable or full. Some screens may be missing.'
    : 'Replays and grades stay in this browser profile. Clearing site data removes them.'

  $('runList').hidden = (!!live || composing) && !attempts.length
  const stats = calibration(visible)
  $('calibration').hidden = composing || !visible.some((r) => (r.regrade || r.evaluation)?.judges)
  html(
    $('calibration'),
    `<summary>Judge calibration · human grades</summary>${
      stats.length
        ? stats
            .map(
              (s) => `<p><b>${esc(s.judge)}</b> judging ${esc(s.actor)}${s.self ? ' · same provider' : ''}</p>
    <small>${s.match} agreed · ${s.falsePass} false passes · ${s.falseFail} false failures · ${s.unknown} inconclusive</small>`,
            )
            .join('')
        : '<p>Grade a run to start comparing judges with human decisions.</p>'
    }
    <p>Latest assessment per visible run. A recorded contradiction counts as a failure. Missing evidence alone is inconclusive. Small samples cannot establish bias.</p>`,
  )
  if (visible.length) {
    const headings =
      '<div class="runColumns mono"><span>Task</span><span>Model</span><span>Steps</span><span>Cost</span><span>Grade</span></div>'
    return html($('runList'), headings + visible.map(row).join(''))
  }
  const caughtUp = gradeFilter === 'review' && !who && !query
  const empty = attempts.length
    ? `<h2>${caughtUp ? 'All caught up' : 'No matching runs'}</h2><button id="clearFilters" class="link">${caughtUp ? 'Show all runs' : 'Clear filters'}</button>`
    : `<h2>No past runs yet</h2><p>Run a task to save its steps, cost and result here.</p>`
  html($('runList'), `<div class="blankSlate">${empty}</div>`)
}
$('findModel').onchange = $('findTask').oninput = renderLibrary

export function filterGrade(grade) {
  gradeFilter = grade
  renderLibrary()
  $('runFilters').querySelector('[aria-pressed=true]').focus({ preventScroll: true })
}
export function clearFilters(render = true) {
  gradeFilter = 'all'
  $('findTask').value = $('findModel').value = ''
  if (render) renderLibrary()
}
export function confirmRemoval(id) {
  const run = findRun(id)
  $('deleteTask').textContent = names[run.model] + ' · ' + time(run) + ' · ' + count(run.steps.length, 'step')
  $('deleteRun').value = id
  $('deleteDialog').showModal()
}
