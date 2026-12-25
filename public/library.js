import { $, html, icon, logo, esc } from './dom.js'
import { needsReview } from './runs.js'
import { archive, findRun, recordingProblem, running, state } from './store.js'
import { badge, count, label, modelName, names, namespace, stat, time } from './display.js'
import { charge } from './ledger.js'
import { importCount } from './archive.js'
import { savedTenant } from './device.js'

let gradeFilter = 'all'
const grades = { all: 'All runs', review: 'Needs review', pass: 'Passed', fail: 'Failed' }
const matching = (r, key) => key === 'all' || (key === 'review' ? needsReview(r) : r.review?.verdict === key)

function row(r) {
  const changed = r.changed ?? r.diff?.reduce((sum, set) => sum + set.rows.length, 0)
  const meta = [time(r), changed != null && count(changed, 'tracked change'), namespace(r)].filter(Boolean).join(' · ')
  const remove = archive
    ? `<button class="icon forget" name="removeReplay" value="${r.id}" title="Delete replay" aria-label="Delete replay from ${esc(time(r))}">${icon('trash-2')}</button>`
    : ''
  return `<div class="attemptRow"><button class="openRun" name="openRun" value="${r.id}" title="${esc(r.task)}">
      <span class="rowTask"><b>${esc(r.task)}</b><small>${esc(meta)}</small></span>
      <span class="rowModel">${logo(r.model)}${label(r)}</span>
      <span class="rowSteps">${count(r.reset?.taskSteps ?? r.stepCount ?? r.steps.length, 'step')}<small>${stat(r)}</small></span>
      <span class="rowCost">${esc(charge(r))}</span>
      ${badge(r)}${icon('chevron-right')}</button>${remove}</div>`
}
function workspaceStatus(composing) {
  if (recordingProblem) return 'Storage unavailable · Replays may be incomplete'
  if (composing) return 'The agent can make changes in Chrome or through Workday APIs.'
  if (state.workday === 'Ready') return 'Connected to ' + state.tenant
  if (savedTenant()) return savedTenant() + ' · Signs in when you run a task'
  if (state.account) return 'Private history · ' + (state.email || 'Signed in')
  if (state.account === null) return 'Sign in to see your private history'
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
  const filter = $('findModel')
  const selected = filter.value
  const versions = new Map(attempts.filter((r) => r.version).map((r) => [r.version, modelName(r)]))
  html(
    filter,
    '<option value="">All models</option>' +
      Object.entries(names)
        .map(([id, name]) => `<option value="${id}">All ${name}</option>`)
        .join('') +
      [...versions].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join(''),
  )
  filter.value = selected
  if (filter.selectedIndex < 0) filter.value = ''
  const who = filter.value
  const visible = attempts.filter(
    (r) =>
      matching(r, gradeFilter) &&
      (!who || r.model === who || r.version === who) &&
      (!query ||
        [r.task, namespace(r), names[r.model], modelName(r), r.version, r.review?.note, r.review?.verdict, time(r)]
          .join(' ')
          .toLowerCase()
          .includes(query)),
  )
  $('importRuns').hidden = !importCount
  $('signOut').hidden = !state.account
  $('storageNote').textContent = state.account
    ? 'Replays and grades sync across your devices. Only you can open them.'
    : state.account === null
      ? ''
      : recordingProblem
        ? 'Storage unavailable or full. Some screens may be missing.'
        : 'Replays and grades stay in this browser profile. Clearing site data removes them.'

  $('runList').hidden = (!!live || composing) && !attempts.length
  if (visible.length) {
    const headings =
      '<div class="runColumns mono"><span>Task</span><span>Model</span><span>Steps</span><span>Cost</span><span>Grade</span></div>'
    return html($('runList'), headings + visible.map(row).join(''))
  }
  const caughtUp = gradeFilter === 'review' && !who && !query
  const empty =
    state.account === null
      ? '<h2>Your runs, on any device</h2><p>Sign in to search your tasks, watch replays and review costs.</p><a target="_top" class="auth" href="/signin-with-chatgpt?return_to=%2F%23runs">Sign in with ChatGPT</a>'
      : attempts.length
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
  $('deleteTask').textContent =
    modelName(run) + ' · ' + time(run) + ' · ' + count(run.stepCount ?? run.steps.length, 'step')
  $('deleteScope').textContent = state.account ? 'from your account on all devices' : 'from this browser'
  $('deleteRun').value = id
  $('deleteDialog').showModal()
}
