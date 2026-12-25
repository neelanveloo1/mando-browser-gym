// Entry point. Keep routing, polling and the transitions between screens here.
import { $, html, icon, notice, setBusy, busy } from './dom.js'
import { state, current, findRun, running, ids, api, known, select, loadState, removeRun } from './store.js'
import { workspace, needsReview } from './runs.js'
import { badges, status, label, stateText, count } from './display.js'
import { costs, openLedger } from './ledger.js'
import * as cloud from './archive.js'
import * as library from './library.js'
import * as composer from './composer.js'
import { saved, savedTenant, readDevice, candidates } from './device.js'
import {
  connect,
  connections,
  updateConnections,
  endSession,
  canResume,
  forgetDevice,
  transfer,
  removeSaved,
  removeKey,
} from './connections.js'
import { renderDetail, expandPrompt } from './detail.js'
import { playback, jump, leaveTheater, followLive, liveView } from './player.js'
import { grading, reviewState, discardDraft, submitReview } from './review.js'

const { task, stopDictation } = composer
let focusReturn,
  homeScroll = 0
const inWorkspace = () => workspace(state, known, location.hash)

async function refresh() {
  const first = await loadState()
  if (first === undefined) return
  if (first) $('loading').hidden = true
  const warning =
    state.ending ||
    (state.expires &&
      state.runnerVersion !== 13 &&
      !running() &&
      'End the older session in Connections to enable private history.')
  $('offline').hidden = !warning
  if (warning) $('offline').textContent = warning
  if (!first) {
    if (!$('detail').hidden && !current() && $('loading').hidden) return show('runs', true)
    if (state.workday === 'Ready' && !location.hash && !$('lobby').hidden && $('task').value.trim())
      history.replaceState(null, '', '#new')
    return render()
  }
  if (state.account && sessionStorage.getItem('gym.draft')) {
    const draft = JSON.parse(sessionStorage.getItem('gym.draft'))
    sessionStorage.removeItem('gym.draft')
    composer.reuse(draft)
    history.replaceState(null, '', '#new')
    show('new', true)
    if (draft.connect) connections(true)
    return
  }
  if (!state.connected.includes(task.model))
    task.model = state.connected[0] || ids().find((id) => saved.has(id)) || task.model
  const setup = /^#connect(?:\/(gemini|openai|claude))?$/.exec(location.hash)
  if (setup?.[1]) task.model = setup[1]
  task.version = state.models[task.model].id
  if (setup) history.replaceState(null, '', location.pathname)
  restoreRoute(!setup && !location.hash && running()?.id)
  if (setup) state.account === null ? signIn(false) : connections()
  else if (!inWorkspace() && matchMedia('(pointer: fine)').matches) $('task').focus({ preventScroll: true })
}

function restoreRoute(fallback) {
  const hash = location.hash
  const id = hash.replace(/^#(?:run\/)?/, '') || fallback
  show(id, true)
}
window.addEventListener('popstate', () => {
  if (!state || !$('loading').hidden) return
  const id = location.hash.split('#run/')[1]
  if (state.account && id && !findRun(id)) return location.reload()
  restoreRoute()
})

let navigation = 0
function show(id, restore = false) {
  const seq = ++navigation
  if (state.account === null && id && id !== 'new' && id !== 'runs') {
    render()
    return signIn(false)
  }
  const summary = id && findRun(id)
  if (summary && !summary.steps) {
    $('loading').hidden = false
    cloud
      .detail(state.account, id)
      .then((run) => {
        if (seq !== navigation) return
        Object.assign(findRun(id), run)
        show(id, restore)
      })
      .catch(() => {
        if (seq !== navigation) return
        show('runs', true)
        notice('Could not open this replay. Refresh your history and try again.')
      })
      .finally(() => {
        $('loading').hidden = true
      })
    return
  }
  leaveTheater()
  stopDictation()
  const run = id && findRun(id)
  if (id && !run && id !== 'runs' && id !== 'new') {
    id = 'runs'
    restore = true
    notice('This replay isn’t in your history.')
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
  if (live) html($('active'), icon('circle-play') + '<span>' + badges[status(live)] + ' · ' + label(live) + '</span>')
  $('settings').hidden = state.enabled === false && !state.expires && !state.account && !saved.size
  $('costs').hidden = !state.expires && !state.runs.length
  $('sessionClock').hidden = !state.expires
  $('sessionClock').textContent = state.ending ? 'Ending soon' : 'Connected'
  const ready = state.workday === 'Ready'
  const text = ready
    ? state.tenant
    : state.expires || saved.size || candidates.length
      ? 'Connections'
      : 'Sign in to GMS'
  $('sessionLabel').textContent = state.account === null ? 'Sign in' : text
  $('settings').setAttribute('aria-label', ready ? 'Connections · ' + text : $('sessionLabel').textContent)
  $('connectionDot').classList.toggle('on', ready)
  $('settings').title =
    state.account === null
      ? 'Sign in with ChatGPT'
      : 'Workday GMS · ' + stateText() + ' · ' + count(state.connected.length, 'key')
  if ($('connections').open) updateConnections()

  renderDetail(r)
  if (r) return
  if (!$('lobby').hidden) composer.renderComposer()
  if (workspaceOpen) library.renderLibrary()
}

function signIn(connect) {
  const url = location.hash.startsWith('#run/') ? '/' + location.hash : '/'
  $('signIn').href = '/signin-with-chatgpt?return_to=' + encodeURIComponent(url)
  $('signIn').onclick = () => {
    if ($('task').value.trim())
      sessionStorage.setItem(
        'gym.draft',
        JSON.stringify({ ...task, task: $('task').value, reset: $('resetScope').value === 'auto', connect }),
      )
  }
  $('signInDialog').showModal()
}
const flow = { refresh, show, launch, schedulePoll }
async function launch(baseline = false, tenant = state.tenant || savedTenant()) {
  if (state.ending && !running()) return notice(state.ending)
  if (running()) return show(running().id)
  stopDictation()
  const text = $('task').value.trim()
  if (!text) {
    $('task').focus()
    return notice('Type or dictate a task first.')
  }
  if (state.account === null) return signIn(true)
  if (state.expires && Date.now() >= state.expires) await refresh()
  if (state.expires && state.runnerVersion !== 13)
    return notice('End the older browser in Connections and start a new session to run this task.')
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
  const { model, version, sourceTenant } = task
  const scope = $('resetScope').value
  if (scope && !state.autoReset)
    return notice('End the older browser in Connections and start a new session to use reset.')
  const different = sourceTenant && state.tenant && sourceTenant !== state.tenant
  const attempts = state.runs.filter((r) => r.tenant === tenant && r.task === text)
  const untracked =
    scope &&
    attempts.some((r) => r.reset?.scope !== scope && (r.stepCount ?? r.steps.length)) &&
    !attempts.some((r) => r.reset?.scope === scope && r.reset.fingerprint)
  if (!baseline && (different || untracked || (!scope && state.needsBaseline))) {
    $('checkText').textContent = untracked
      ? 'The previous run didn’t save the original settings. Check Workday for changes before you start. This run will use the current settings as its baseline.'
      : 'Start each model on the same Workday screen. Returning to Workday Home won’t undo earlier changes. Restore the original settings before you compare runs.'
    $('tenantWarning').hidden = !different
    $('tenantWarning').textContent =
      `You’re reusing a task from ${sourceTenant} in ${state.tenant}. Confirm you’re in the right tenant.`
    $('confirmed').value = tenant
    $('confirmed').textContent = different ? 'Run in ' + state.tenant : 'I checked · Run task'
    $('baseline').showModal()
    return liveView()
  }
  const { id } = await api('start', { task: text, model, version, scope, baseline, tenant, apiWrites: true })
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
  async oauthButton() {
    const token = state.oauth ? '' : $('oauthToken').value.trim()
    if (!state.oauth && !token) return notice('Enter a Workday access token.')
    $('oauthToken').value = ''
    await api('oauth', { tenant: state.tenant, token })
    await refresh()
    notice(token ? 'Token added to this session.' : 'Token disconnected.')
  },
  async settings() {
    if (state.account === null) return signIn(false)
    if (state.account) await readDevice()
    connections()
  },
  importRuns() {
    $('importInfo').textContent =
      'Copy ' +
      count(cloud.importCount, 'recording') +
      ' from this browser to ' +
      (state.email || 'your signed-in account') +
      '?'
    $('importDialog').showModal()
  },
  async confirmImport() {
    try {
      await cloud.migrate(state.account, (n, total) => {
        $('importInfo').textContent = 'Importing run ' + n + ' of ' + total + '…'
      })
      $('importDialog').close()
      notice('Older runs imported.')
    } finally {
      await refresh()
    }
  },
  continue: () => connect(flow),
  forgetDevice,
  async linkDevice() {
    await transfer()
    render()
  },
  async removeSaved(button) {
    await removeSaved(button)
    render()
  },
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
    notice(state.account ? 'Replay removed from your account.' : 'Replay removed from this browser.')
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
  const lock = (b.closest('dialog') && action !== 'close') || ['run', 'decision', 'save'].includes(action)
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

window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})
window.addEventListener('focus', () => {
  if (state?.account !== undefined) {
    cloud.invalidate()
    schedulePoll(50)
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
  schedulePoll(!state ? 2500 : state.expires ? 12000 : state.account ? 30000 : 60000)
}
poll()
