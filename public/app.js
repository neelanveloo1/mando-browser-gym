// Entry point. Keep routing, polling and the transitions between screens here.
import { $, html, icon, notice, setBusy, busy } from './dom.js'
import {
  state,
  current,
  findRun,
  running,
  ids,
  api,
  known,
  select,
  loadState,
  removeRun,
  provision,
  saveRegrade,
} from './store.js'
import { workspace, needsReview } from './runs.js'
import { frozenRubric } from './history.js'
import { badges, status, names, stateText, count } from './display.js'
import { costs, openLedger } from './ledger.js'
import * as library from './library.js'
import * as composer from './composer.js'
import { saved, savedTenant, readDevice } from './device.js'
import {
  connect,
  connections,
  updateConnections,
  endSession,
  canResume,
  forgetDevice,
  removeKey,
  submit,
} from './connections.js'
import { renderDetail, expandPrompt } from './detail.js'
import { playback, jump, leaveTheater, followLive, liveView } from './player.js'
import { grading, reviewState, discardDraft, submitReview, checks } from './review.js'

const { task, stopDictation } = composer
let focusReturn,
  homeScroll = 0
const inWorkspace = () => workspace(state, known, location.hash)

async function refresh() {
  const first = await loadState()
  if (first === undefined) return
  $('loading').hidden = true
  $('offline').hidden = !state.ending
  if (state.ending) $('offline').textContent = state.ending
  if (!first) {
    if (state.workday === 'Ready' && !location.hash && !$('lobby').hidden && $('task').value.trim())
      history.replaceState(null, '', '#new')
    return render()
  }
  if (!state.connected.includes(task.model))
    task.model = state.connected[0] || ids().find((id) => saved.has(id)) || task.model
  const setup = /^#connect(?:\/(gemini|openai|claude))?$/.exec(location.hash)
  if (setup?.[1]) task.model = setup[1]
  if (setup) history.replaceState(null, '', location.pathname)
  restoreRoute(!setup && !location.hash && running()?.id)
  if (setup) connections()
  else if (!inWorkspace() && matchMedia('(pointer: fine)').matches) $('task').focus({ preventScroll: true })
}

function restoreRoute(fallback) {
  const hash = location.hash
  const id = hash.replace(/^#(?:run\/)?/, '') || fallback
  show(id, true)
}
window.addEventListener('popstate', () => $('loading').hidden && state && restoreRoute())

function show(id, restore = false) {
  leaveTheater()
  stopDictation()
  const run = id && findRun(id)
  if (id && !run && id !== 'runs' && id !== 'new') {
    id = 'runs'
    restore = true
    notice('This run isn’t saved in this browser.')
  }
  if (run && !current() && !$('library').hidden) {
    focusReturn = document.activeElement
    homeScroll = window.scrollY
  }
  const route = run ? '#run/' + id : id ? '#' + id : ''
  if (location.hash !== route) history[restore ? 'replaceState' : 'pushState'](null, '', route || location.pathname)
  select(run?.id)
  render()
  if (restore && !id) return
  const back = id === 'runs'
  window.scrollTo(0, back ? homeScroll : 0)
  const target = back && focusReturn?.isConnected ? focusReturn : $('libraryTitle')
  const focus = run ? $('prompt') : $('lobby').hidden ? target : $('task')
  focus.focus({ preventScroll: true })
}

function render() {
  costs()
  const r = current(),
    live = running()
  const workspaceOpen = inWorkspace()
  const composing = location.hash === '#new'
  document.body.classList.toggle('workspace', workspaceOpen)
  $('past').hidden = workspaceOpen || !!r
  $('workspaceTop').hidden = $('library').hidden = !!r || !workspaceOpen
  $('lobby').hidden = !!r || (workspaceOpen && !composing)
  $('intro').hidden = workspaceOpen
  $('newTask').hidden = composing
  $('cancelTask').hidden = !composing
  $('detail').hidden = !r
  $('active').hidden = !live || live === r || !r
  if (live)
    html($('active'), icon('circle-play') + '<span>' + badges[status(live)] + ' · ' + names[live.model] + '</span>')
  $('settings').hidden = state.enabled === false && !state.expires && !saved.size
  $('costs').hidden = !state.expires && !state.runs.length
  $('sessionClock').hidden = !state.expires
  $('sessionClock').textContent = state.ending ? 'Ending soon' : 'Connected'
  const ready = state.workday === 'Ready'
  const text = ready ? state.tenant : state.expires || saved.size ? 'Connections' : 'Sign in to GMS'
  $('sessionLabel').textContent = text
  $('settings').setAttribute('aria-label', ready ? 'Connections · ' + text : text)
  $('connectionDot').classList.toggle('on', ready)
  $('settings').title = 'Workday GMS · ' + stateText() + ' · ' + count(state.connected.length, 'key')
  if ($('connections').open) updateConnections()

  renderDetail(r)
  if (r) return
  if (!$('lobby').hidden) composer.renderComposer()
  if (workspaceOpen) library.renderLibrary()
}

const flow = { refresh, show, launch, schedulePoll }
async function benchmark(tenant, task, judge) {
  if (judge === 'gold') {
    if (state.goldVersion !== 2) throw Error('Reconnect to a runner with gold specification support.')
    if (!$('resetScope').value) throw Error('Select Reset after run for verified checks.')
    const [file] = $('gold').files
    const raw = file ? await file.text() : $('goldText').value.trim()
    if (!raw) throw Error('Choose a reviewed specification or paste its JSON.')
    let gold
    try { gold = JSON.parse(raw) } catch { throw Error('The specification must be valid JSON.') }
    if (gold?.tenant !== tenant || gold.task !== task || file !== $('gold').files[0])
      throw Error('Check the specification, task and tenant before running.')
    return { gold, judge: '' }
  }
  if (!judge) return { judge: '' }
  await readDevice()
  const providers = judge === 'panel' ? ids().filter((id) => state.connected.includes(id) || saved.has(id)) : [judge]
  if (judge === 'panel' && providers.length < 2)
    throw Error('Connect at least two providers for a panel, or choose a single judge.')
  for (const model of providers) {
    if (state.connected.includes(model)) continue
    if (!saved.has(model)) throw Error('Connect ' + names[model] + ' in Connections first.')
    await submit(model, { model })
  }
  const plan = await frozenRubric(tenant, task, () => api('rubric', { tenant, task, judge, providers }))
  return { judge, providers, plan }
}
async function launch(baseline = false, tenant = state.tenant || savedTenant()) {
  if (state.ending && !running()) return notice(state.ending)
  if (running()) return show(running().id)
  stopDictation()
  const text = $('task').value.trim()
  if (!text) {
    $('task').focus()
    return notice('Type or dictate a task first.')
  }
  if (state.expires && Date.now() >= state.expires) await refresh()
  if (!composer.readyToRun()) await readDevice()
  if (tenant && tenant !== (state.tenant || savedTenant())) {
    render()
    return notice('The connected tenant changed. Check it before running this task.')
  }
  if (!composer.readyToRun()) {
    if (state.workday === 'Opening') return notice('Wait for Workday to finish connecting.')
    connections(true)
    if ($('connections').open && canResume()) await connect(flow, true)
    return
  }
  const { model, sourceTenant } = task
  const scope = $('resetScope').value
  if (scope && !state.autoReset)
    return notice('End the older browser in Connections and start a new session to use reset.')
  const different = sourceTenant && state.tenant && sourceTenant !== state.tenant
  const attempts = state.runs.filter((r) => r.tenant === tenant && r.task === text)
  const untracked =
    scope &&
    attempts.some((r) => r.reset?.scope !== scope && r.steps.length) &&
    !attempts.some((r) => r.reset?.scope === scope && r.reset.fingerprint)
  if (!baseline && (different || untracked || (!scope && state.needsBaseline))) {
    $('checkText').textContent = untracked
      ? 'This task ran earlier without a snapshot. Check for leftover changes first. The gym will use the current records as its starting point.'
      : 'Start each model on the same screen. Returning Home leaves earlier edits in place, so restore any changed settings before comparing results.'
    $('tenantWarning').hidden = !different
    $('tenantWarning').textContent =
      `You’re reusing a task from ${sourceTenant} in ${state.tenant}. Confirm this is the intended tenant.`
    $('confirmed').value = tenant
    $('confirmed').textContent = different ? 'Run in ' + state.tenant : 'I checked · Run task'
    $('baseline').showModal()
    return liveView()
  }
  if (state.runnerVersion !== 9)
    return notice('End the older browser in Connections and start a new session to run this task.')
  const mode = $('judge').value
  if (mode) $('judgeHint').textContent = 'Locking the rubric before the agent starts…'
  let config
  try {
    config = await benchmark(tenant, text, mode)
  } finally {
    composer.judge($('judge').value)
  }
  if (
    text !== $('task').value.trim() ||
    model !== task.model ||
    scope !== $('resetScope').value ||
    mode !== $('judge').value
  )
    throw Error('The task changed. Review and run again.')
  const { id } = await api('start', { task: text, model, ...config, scope, baseline, tenant, apiWrites: true })
  $('baseline').close()
  composer.clearTask()
  await refresh()
  show(id)
  schedulePoll(350)
}

function retry(b) {
  const run = current()
  composer.reuse(run, b.value || run.model)
  homeScroll = 0
  show('new')
  if (!running() && b.id === 'replaceKey') connections(true, true)
}

const buttons = {
  async regrade(b) {
    const r = current()
    const { tenant, task, reset } = r
    const judge = b.value
    if (running()) return notice('Finish the current run first.')
    const edits = r.steps
      .slice(0, reset.taskSteps)
      .filter((s) => s.confirmed)
      .flatMap((s) => {
        const writes = JSON.parse(s.output).calls.filter((c) => c.kind === 'write' && c.status === 'confirmed')
        if (writes.length !== s.confirmed) throw Error('Incomplete saved receipts.')
        return writes.map((c) => ({
          operation: c.service + '.' + c.operation,
          body: c.request.body ?? c.request,
          wid: Object.values(c.response).find((x) => x?.ids?.WID)?.ids.WID,
        }))
      })
    const title = b.textContent
    try {
      b.textContent = 'Checking the original tenant…'
      await readDevice()
      if (state.workday !== 'Ready') {
        if (savedTenant() !== tenant) throw Error('Connect the original tenant in Connections.')
        if (!state.expires) await provision()
        await api('connect', { tenant })
        await submit('login', { tenant })
        await refresh()
      }
      if (state.tenant !== tenant) throw Error('Switch to the original tenant in Connections.')
      if (state.runnerVersion !== 9) throw Error('End the older browser in Connections and retry.')
      b.textContent = 'Locking rubric…'
      const config = await benchmark(tenant, task, judge)
      b.textContent = 'Regrading saved edits…'
      const { evaluation } = await api('regrade', {
        tenant,
        task,
        result: r.result || '',
        ...config,
        edits,
        resources: reset.resources,
        fingerprint: reset.fingerprint,
      })
      await saveRegrade(r, evaluation)
      if (current()?.id === r.id) html($('checks'), checks(current()))
      render()
    } finally {
      b.textContent = title
    }
  },
  async oauthButton() {
    const token = state.oauth ? '' : $('oauthToken').value.trim()
    if (!state.oauth && !token) return notice('Enter a Workday access token.')
    $('oauthToken').value = ''
    await api('oauth', { tenant: state.tenant, token })
    await refresh()
    notice(token ? 'Token added to this session.' : 'Token disconnected.')
  },
  settings: () => connections(),
  continue: () => connect(flow),
  forgetDevice,
  endSession,
  disconnect: async () => {
    await api('disconnect')
    await refresh()
  },
  removeKey: () => removeKey(refresh),
  ...playback,
  ...grading,
  home() {
    homeScroll = 0
    show()
  },
  past: () => show('runs'),
  toRuns() {
    library.clearFilters(false)
    show('runs')
  },
  active: () => show(running().id),
  compose() {
    composer.clearTask()
    show('new')
  },
  openRun(b) {
    $('ledger').close()
    show(b.value)
  },
  step: (b) => jump(+b.value),
  removeReplay: (b) => library.confirmRemoval(b.value),
  filterGrade: (b) => library.filterGrade(b.value),
  run: () => launch(),
  confirmed: (button) => launch(true, button.value),
  close: (b) => b.closest('dialog').close(),
  async returnHome() {
    $('confirmed').disabled = true
    try {
      await api('home')
      await refresh()
      notice('Workday Home opened. Check the starting screen.')
    } finally {
      $('confirmed').disabled = false
    }
  },
  mic: composer.dictate,
  retry,
  expand: expandPrompt,
  async decision(b) {
    await api('decision', { id: current().id, stop: b.id === 'stop', decline: b.id === 'decline', token: b.value })
    followLive()
    await refresh()
  },
  costs: openLedger,
  clearFilters: library.clearFilters,
  async deleteRun(b) {
    await removeRun(b.value)
    discardDraft(b.value)
    $('deleteDialog').close()
    await refresh()
    notice('Replay removed from this browser.')
  },
  save: () => submitReview(render),
  reviewNext() {
    const selected = current()
    const next = state.runs.find((item) => item !== selected && needsReview(item))
    show(next?.id || 'runs')
  },
}

$('attempt').onchange = (e) => {
  show(e.target.value)
  $('attempt').focus()
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return
  if (e.target.matches('#note,#task')) {
    e.preventDefault()
    $(e.target.id === 'note' ? 'save' : 'run').click()
  }
})
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button')
  if (!b) return
  const action = b.name || b.id
  if (!Object.hasOwn(buttons, action)) return
  const lock = (b.closest('dialog') && action !== 'close') || ['run', 'decision', 'save', 'regrade'].includes(action)
  if (busy && (lock || action === 'settings' || action === 'retry')) return
  if (lock) setBusy(b, true)
  try {
    await buttons[action](b)
  } catch (err) {
    notice(err.message || 'Unable to complete this action.')
  } finally {
    if (lock) {
      setBusy(b, false)
      if ($('connections').open) updateConnections()
      if (b.id === 'save' && current()?.end && $('save')) reviewState(current())
    }
  }
})

let pollTimer
function schedulePoll(delay) {
  clearTimeout(pollTimer)
  pollTimer = setTimeout(poll, delay)
}
async function poll() {
  try {
    await refresh()
  } catch {
    $('offline').textContent = 'Connection lost. Reconnecting to the browser…'
    $('offline').hidden = false
  }
  if (running()) return schedulePoll(document.hidden ? 5000 : 850)
  if ($('connections').open && !$('signInStep').hidden) return schedulePoll(1700)
  schedulePoll(!state ? 2500 : state.expires ? 12000 : 60000)
}
poll()
