import { $, esc, html, icon, logo, notice } from './dom.js'
import { state, ids, running, providerFor, versions } from './store.js'
import { saved, savedTenant } from './device.js'

export const task = { model: 'claude', version: '', sourceTenant: '' }

export function modelOptions() {
  return ids()
    .map((id) => {
      const key = state.connected.includes(id) ? 'Connected' : saved.has(id) ? 'Key saved' : 'Connect key'
      const options = Object.entries(versions(id)).map(
        ([version, name]) => `<option value="${esc(version)}">${esc(name)}</option>`,
      )
      return `<optgroup label="${esc(state.models[id].company)} · ${key}">${options.join('')}</optgroup>`
    })
    .join('')
}
let recording
export function renderComposer() {
  const { model, version } = task
  const ready = state.workday === 'Ready'
  const tenant = ready ? state.tenant : savedTenant() || 'Workday GMS'
  html($('tenant'), `<span class="dot ${ready ? 'on' : ''}"></span><span>${esc(tenant)}</span>`)
  document.querySelector('.intro p').textContent =
    state.enabled === false
      ? state.paused || 'Live sessions are offline. Your saved runs are still available.'
      : 'Watch Claude, GPT, or Gemini configure your tenant. Replay clicks and API calls, then compare costs.'
  html($('modelChoice'), logo(model) + '<span>' + esc(versions(model)[version]) + '</span>' + icon('chevron-down'))
  html($('models'), modelOptions())
  $('models').value = version
  $('run').querySelector('span').textContent = running() ? 'View run' : 'Run task'
}

function stopDictation() {
  if (!recording) return
  recording.stop()
  mic(null)
}
function mic(rec) {
  recording = rec
  const on = !!rec
  $('mic').title = on ? 'Stop dictation' : 'Dictate a task'
  $('mic').setAttribute('aria-label', $('mic').title)
  $('mic').setAttribute('aria-pressed', String(on))
  $('mic').classList.toggle('recording', on)
  $('mic').innerHTML = on ? '<i></i><i></i><i></i><span>Stop</span>' : icon('mic') + '<span>Dictate</span>'
}
function dictate() {
  if (recording) return stopDictation()
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Speech) return notice('Try Chrome or use system dictation to speak your task.')
  const rec = new Speech(),
    start = $('task').value.trim()
  rec.lang = 'en-US'
  rec.interimResults = rec.continuous = true
  rec.onresult = (e) => {
    if (rec === recording)
      $('task').value = [start, ...Array.from(e.results, (x) => x[0].transcript)].join(' ').trim().slice(0, 2000)
  }
  rec.onend = rec.onerror = (e) => {
    if (recording !== rec) return
    mic(null)
    if (!e.error) return
    notice(
      e.error === 'no-speech'
        ? 'No speech detected. Try dictating again.'
        : 'Dictation unavailable. Check microphone access or use system dictation.',
    )
  }
  try {
    rec.start()
  } catch {
    return notice('Could not start dictation. Check microphone access.')
  }
  mic(rec)
}

function resetScope(scope) {
  $('resetScope').value = scope
  $('resetHint').hidden = !scope
}
$('resetScope').onchange = (e) => resetScope(e.target.value)
export function clearTask() {
  stopDictation()
  resetScope('')
  $('task').value = ''
  task.sourceTenant = ''
}
export function reuse(r, who) {
  stopDictation()
  resetScope(r.reset ? 'auto' : '')
  $('task').value = r.task
  $('task').setSelectionRange(0, 0)
  $('task').scrollTop = 0
  task.sourceTenant = r.tenant || ''
  task.model = who
  task.version = who === r.model && providerFor(r.version) === who ? r.version : state.models[who].id
  if (who === r.model && r.version && task.version !== r.version)
    notice('The recorded model is unavailable. Check the model before running.')
}
export function readyToRun() {
  return !!state.expires && state.connected.includes(task.model) && state.workday === 'Ready'
}
$('models').onchange = () => {
  task.version = $('models').value
  task.model = providerFor(task.version)
  renderComposer()
}
export { dictate, stopDictation }
