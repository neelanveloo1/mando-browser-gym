import { $, html, notice, busy, enter, esc } from './dom.js'
import { state, archive, running, api, exitSession, provision, providerFor } from './store.js'
import { canSave, savedTenant, saved, remember, readDevice, candidates, linkDevice } from './device.js'
import { names } from './display.js'
import { task, stopDictation, renderComposer, modelOptions } from './composer.js'
import { liveView } from './player.js'

const dialog = $('connections')
const panel = $('setupPanel')
let fromTask, replacing, stage

export function connections(run = false, replaceKey = false) {
  if (state.enabled === false && (run || (!saved.size && !candidates.length)))
    return notice(state.paused || 'Hosted browsers are offline. Saved runs are still available.')
  stopDictation()
  fromTask = run
  replacing = replaceKey ? task.model : null
  stage = null
  $('taskSummaryBox').hidden = !run
  $('taskSummaryBox').open = false
  $('taskSummary').textContent = $('taskSummaryBox').querySelector('p').textContent = $('task').value.trim()
  $('wdTenant').value = state.tenant || savedTenant() || ''
  $('remember').checked = false
  if (state.account) {
    $('rememberTitle').textContent = 'Save to my account'
    $('rememberHelp').textContent = 'Encrypted for reuse on any device signed in to this account.'
  }
  $('archiveHint').hidden = archive
  dialog.showModal()
  updateConnections()
}

export function updateConnections() {
  const locked = !!running() || busy || state.workday === 'Opening'
  for (const el of panel.querySelectorAll('input,button,select')) el.disabled = locked
  const version = stage ? $('hostModel').value : task.version
  html($('hostModel'), modelOptions())
  $('hostModel').value = version
  const who = providerFor(version)
  const { company } = state.models[who]
  const ready = state.workday === 'Ready'
  const hasKey = state.connected.includes(who)
  const needsKey = (!hasKey && !saved.has(who)) || replacing === who
  const savedLogin = savedTenant() && $('wdTenant').value.trim() === savedTenant()
  const signingIn = state.workday === 'Sign in' || (state.workday === 'Opening' && stage === 'signIn')
  const restoring = fromTask && busy && !replacing && canResume()
  const previous = stage
  stage = ready ? 'model' : signingIn ? 'signIn' : 'tenant'
  const steps = {
    tenant: ['Tenant', 'Connect your tenant', savedLogin ? 'Sign in to ' + savedTenant() : 'Open Workday', 'wdTenant'],
    signIn: ['Sign in', 'Sign in to Workday', 'Sign in', 'wdUser'],
    model: [
      'Model',
      fromTask ? 'Run your task' : 'Your session',
      fromTask ? 'Run with ' + names[who] : needsKey ? 'Connect key' : 'Done',
      needsKey ? 'hostKey' : 'continue',
    ],
  }
  const order = fromTask || ready ? Object.keys(steps) : ['tenant', 'signIn']
  const progress = order.map((name, i) => {
    const complete = i < order.indexOf(stage)
    const style = complete ? 'complete' : name === stage ? 'now' : ''
    return `<span class="${style}">${complete ? '✓' : '0' + (i + 1)} ${steps[name][0]}</span>`
  })
  html($('progress'), progress.join(''))
  for (const name in steps) $(name + 'Step').hidden = restoring || name !== stage
  const [, title, action, focus] = steps[stage]
  $('connectTitle').textContent = restoring ? 'Reconnecting…' : title
  $('continue').textContent = action
  $('preview').hidden = $('disconnect').hidden = stage === 'tenant'
  dialog.classList.toggle('wide', !$('preview').hidden)
  $('tenantAddress').textContent = 'Workday GMS · ' + state.tenant
  $('hostKeyLabel').hidden = !needsKey
  $('hostKeyLabel').querySelector('span').textContent = company + ' API key'
  $('removeKey').textContent = state.account && saved.has(who) ? 'Replace key' : 'Remove key'
  $('removeKey').title = $('removeKey').textContent + ' for all ' + company + ' models'
  $('keySaved').hidden = needsKey
  $('oauthButton').textContent = state.oauth ? 'Disconnect token' : 'Connect token'
  $('oauthToken').parentElement.hidden = !!state.oauth
  $('keySaved').querySelector('small').textContent =
    company +
    (saved.has(who)
      ? state.account
        ? ' key saved to your account'
        : ' key saved on this device'
      : ' key for this session')
  $('rememberRow').hidden = restoring || !canSave() || !(stage === 'signIn' || (stage === 'model' && needsKey))
  const label = (r) => (r.id === 'login' ? 'Workday · ' + r.tenant : names[r.id])
  $('linkPanel').hidden = restoring || !candidates.length || !canSave()
  if (!$('linkPanel').hidden)
    $('linkInfo').textContent =
      'Transfer saved connections from this browser to ' +
      (state.email || 'your account') +
      '? ' +
      candidates.map(label).join(', ')
  $('savedPanel').hidden = restoring || !state.account || !saved.size
  if (!$('savedPanel').hidden)
    html(
      $('savedList'),
      [...saved.values()]
        .map(
          (r) =>
            `<div class="bar"><span>${esc(label(r))}</span><button class="link" name="removeSaved" value="${esc(r.id)}">Remove</button></div>`,
        )
        .join(''),
    )
  $('forgetDevice').hidden = !!state.account || restoring || !saved.size
  $('done').hidden = !fromTask && stage === 'model' && !needsKey
  $('providerTerms').textContent =
    company +
    ' receives your task, screenshots and code results. Long runs can be expensive.' +
    (version === 'claude-opus-5-6'
      ? ' Opus 5.6 requires 30-day retention unless your organization qualifies for zero retention.'
      : '')
  $('hostEnd').hidden = restoring || !state.expires
  if (restoring) $('hostStatus').textContent = 'Using your saved connection…'
  if (!busy)
    $('hostStatus').textContent = running()
      ? 'Stop the run to edit connections.'
      : state.expires
        ? state.ending || (ready ? 'Signed in to Workday' : 'Private browser connected')
        : state.hosted
          ? 'Private Chrome on Vercel'
          : 'Local Chromium'
  if (state.paused) $('hostStatus').textContent = state.paused
  $('continue').disabled = locked || state.enabled === false
  if (stage !== previous) {
    if (previous) clearFields()
    if (state.account || stage !== 'model') $('remember').checked = false
    $('accounts').scrollTop = 0
    enter(panel, 230)
    const next = $(focus)
    requestAnimationFrame(() => next.focus({ preventScroll: true }))
  }
  liveView()
}

// Restore only the selected tenant and provider, only after a user action.
export function canResume() {
  if (state.workday !== 'Ready') {
    const tenant = savedTenant()
    return (
      !!tenant && (!state.tenant || state.tenant === tenant) && (!task.sourceTenant || task.sourceTenant === tenant)
    )
  }
  return saved.has(task.model)
}

export async function submit(id, scope, input) {
  const path = id === 'login' ? 'signin' : 'key'
  if (!input && !state.account) await readDevice()
  const stored = !input && saved.get(id)
  if (!input && (!stored || scope.tenant !== stored.tenant))
    throw Error('Saved connection changed. Check it and try again.')
  const keep = canSave() && $('remember').checked
  let result
  try {
    const auth = stored
      ? stored.account
        ? { vault: 'use' }
        : { sealed: stored.sealed }
      : { ...input, ...(state.account ? (keep ? { vault: 'save' } : {}) : { remember: keep }) }
    result = await api(path, { ...scope, ...auth })
  } catch (error) {
    if (stored && !stored.account && /unlock|rejected the login/i.test(error.message)) await remember(id)
    throw error
  }
  if (stored) return
  if (state.account) {
    if (result.saved === false) notice('Connected for this session only. Could not save to your account.')
    if (result.saved) await readDevice()
    return
  }
  if (result.sealed) await remember(id, { sealed: result.sealed, tenant: scope.tenant })
  else if (saved.has(id) && (id !== 'login' || scope.tenant === savedTenant())) await remember(id)
}

export async function connect({ refresh, show, launch, schedulePoll }, auto = false) {
  const version = $('hostModel').value
  const who = providerFor(version)
  const thenRun = fromTask
  if (!who) return notice('Select an available model.')
  let target = state.tenant
  updateConnections()
  async function prepare() {
    if (state.expires) return
    $('hostStatus').textContent = 'Starting your private browser…'
    await provision()
    schedulePoll(12000)
  }
  if (stage === 'tenant') {
    const tenant = $('wdTenant').value.trim()
    if (!tenant) return notice('Paste a Workday sign-in URL or tenant ID.')
    if (
      !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(tenant) &&
      !/^https:\/\/(?:wd\d+-)?impl(?:-identity)?\.workday\.com\/wday\/authgwy\/[a-z0-9_-]+\/(?:login\.htmld|upc\/login)(?:[?#].*)?$/i.test(
        tenant,
      )
    )
      return notice('Use a Workday implementation URL or a tenant ID.')
    await prepare()
    if (!dialog.open) return
    $('hostStatus').textContent = 'Opening your Workday tenant…'
    await api('connect', { tenant })
    await refresh()
    schedulePoll(1500)
    if (!dialog.open || stage !== 'signIn' || state.tenant !== savedTenant()) return
    target = state.tenant
    auto = true
  }
  if (stage === 'signIn') {
    const tenant = state.tenant
    const stored = auto && savedTenant() === tenant
    const user = $('wdUser').value.trim()
    const password = $('wdPass').value
    if (!stored && (!user || !password)) return notice('Enter your Workday username and password.')
    $('wdPass').value = ''
    $('hostStatus').textContent = 'Signing in and checking for Workday Home…'
    await submit('login', { tenant }, stored ? null : { user, password })
    await refresh()
    if (!dialog.open || state.workday !== 'Ready' || tenant !== state.tenant) return
    if (!thenRun) {
      dialog.close()
      show($('task').value.trim() ? 'new' : 'runs')
      return notice('Connected to ' + state.tenant)
    }
    auto = true
  }
  if (stage !== 'model') return
  if (!state.connected.includes(who) || replacing === who) {
    const stored = saved.has(who) && replacing !== who
    if (auto && !stored) return
    const key = $('hostKey').value.trim()
    if (!stored && !/^[!-~]{12,1024}$/.test(key)) return notice('Enter a valid API key for this model.')
    $('hostKey').value = ''
    await prepare()
    if (!dialog.open) return
    await submit(who, { model: who }, stored ? null : { key })
    await refresh()
  }
  if (!dialog.open) return
  dialog.close()
  if (thenRun) {
    task.model = who
    task.version = version
    renderComposer()
    return launch(false, target)
  }
  $('task').focus()
}

export async function transfer() {
  await linkDevice()
  if (!state.tenant) $('wdTenant').value = savedTenant() || ''
  $('savedPanel').open = true
  notice('Connections saved to your account.')
}
export async function removeSaved(b) {
  if (!b.dataset.confirm) {
    b.dataset.confirm = 'yes'
    b.textContent = 'Confirm removal'
    return
  }
  await remember(b.value)
  if (b.value === 'login' && !state.tenant) $('wdTenant').value = ''
  notice('Removed from your account.')
}
export async function forgetDevice(b) {
  if (!b.value) {
    b.value = 'confirm'
    b.textContent = 'Forget and end session'
    return
  }
  await remember()
  await api('forget')
  return exitSession(!!state.expires)
}

export async function removeKey(refresh) {
  const model = providerFor($('hostModel').value)
  if (state.account && saved.has(model)) {
    replacing = model
    $('remember').checked = true
    return
  }
  if (state.connected.includes(model)) await api('key', { model, key: '' })
  if (!state.account) await remember(model)
  await refresh()
}

export function endSession(b) {
  if (b.value) return exitSession(true)
  b.value = 'confirm'
  b.textContent = 'End this session?'
}
$('signInStep').onsubmit = (e) => {
  e.preventDefault()
  $('continue').click()
}
$('wdTenant').oninput = updateConnections
$('hostModel').onchange = () => {
  replacing = null
  $('hostKey').value = ''
  $('remember').checked = false
  updateConnections()
}
function clearFields() {
  for (const field of panel.querySelectorAll('input:not([type=checkbox])')) field.value = ''
}
dialog.onclose = () => {
  $('oauthPanel').open = $('savedPanel').open = false
  $('savedList').rendered = undefined
  clearFields()
  $('forgetDevice').value = ''
  $('forgetDevice').textContent = 'Forget this device'
  $('endSession').value = ''
  $('endSession').textContent = 'End session'
  $('taskSummary').textContent = $('taskSummaryBox').querySelector('p').textContent = ''
  dialog.classList.remove('wide')
  liveView()
}
dialog.onkeydown = (e) => {
  if (e.key === 'Enter' && e.target.matches('input')) {
    e.preventDefault()
    $(e.target.id === 'oauthToken' ? 'oauthButton' : 'continue').click()
  }
}
