import { $, esc, html, icon, logo, notice } from './dom.js'
import { state, ids, running } from './store.js'
import { saved, savedTenant } from './device.js'

export const task = { model: 'claude', sourceTenant: '' }
let recording
export function renderComposer() {
  const { model } = task
  const ready = state.workday === 'Ready'
  const tenant = ready ? state.tenant : savedTenant() || 'Workday GMS'
  html($('tenant'), `<span class="dot ${ready ? 'on' : ''}"></span><span>${esc(tenant)}</span>`)
  document.querySelector('.intro p').textContent =
    state.enabled === false
      ? state.paused || 'Live sessions are offline. Your saved runs are still available.'
      : 'Claude, GPT and Gemini can configure Workday through Chrome or APIs. Compare their decisions, results and cost.'
  const down = icon('chevron-down')
  html($('modelChoice'), logo(model) + '<span>' + esc(state.models[model].name) + '</span>' + down)
  const options = ids().map((id) => {
    const { company, name } = state.models[id]
    const key = state.connected.includes(id) ? 'Key set' : saved.has(id) ? 'Key saved' : 'Connect key'
    return `<option value="${id}">${esc(name)} · ${esc(company)} · ${key}</option>`
  })
  html($('models'), options.join(''))
  $('models').value = model
  html($('run'), (running() ? 'View run' : 'Run task') + icon('arrow-up-right'))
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
export function judge(value) {
  $('judge').value = value
  $('specFile').hidden = value !== 'gold'
  if (value === 'gold') {
    resetScope('auto')
    $('judgeHint').textContent = 'Reset required. Only use test data. Full tracked records will be saved in this browser for offline replay.'
    return
  }
  $('gold').value = $('goldText').value = ''
  $('judgeHint').textContent = value
    ? 'Metered · shares task, answer, screen and reads with ' +
      (value === 'panel' ? 'all saved and connected model providers.' : 'the selected judge.')
    : 'You grade the result. AI review is optional.'
}
$('gold').onchange = () => { $('goldText').value = '' }
$('goldText').oninput = () => { $('gold').value = '' }
$('judge').onchange = (e) => judge(e.target.value)
export function clearTask() {
  stopDictation()
  resetScope('')
  judge('')
  $('task').value = ''
  task.sourceTenant = ''
}
export function reuse(r, who) {
  stopDictation()
  resetScope(r.reset ? 'auto' : '')
  judge(r.experiment?.config?.mode === 'gold' ? 'gold' : r.judge === 'same' ? '' : (r.judge ?? ''))
  $('task').value = r.task
  $('task').setSelectionRange(0, 0)
  $('task').scrollTop = 0
  task.sourceTenant = r.tenant || ''
  task.model = who
}
export function readyToRun() {
  return !!state.expires && state.connected.includes(task.model) && state.workday === 'Ready'
}
$('models').onchange = () => {
  task.model = $('models').value
  renderComposer()
}
export { dictate, stopDictation }
