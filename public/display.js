import { isCodex, unscored, timing } from './runs.js'
import { current, state } from './store.js'
import { esc } from './dom.js'

const names = { gemini: 'Gemini', openai: 'OpenAI', claude: 'Claude' }
function label(r) {
  const info = state.models[r.model]
  const title = r.version && r.version !== info.id ? r.version : info.name
  return esc(title + (isCodex(r) ? ' · Codex' : ''))
}
function namespace(r) {
  const tenant = (r.tenant ? 'GMS · ' + r.tenant : 'Workday GMS') + (r.failureKind ? ' · ' + badges[r.failureKind] : '')
  if (r.reset) return tenant + ' · Reset ' + r.reset.status
  return r.explore ? tenant + ' · Edits were disabled' : tenant
}
const time = (r) =>
  new Date(r.start).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function status(r) {
  if (r.evaluation && !r.evaluation.end) return 'checking'
  if (r.review?.verdict) return r.review.verdict
  if (unscored(r)) return r.error.includes('zero quota') ? 'quota' : 'unscored'
  if (r.error) return r.failureKind || 'stopped'
  if (r.end) return 'review'
  return r.pending ? 'approval' : 'running'
}
const badges = {
  checking: 'Checking outcome',
  pass: 'Pass',
  fail: 'Fail',
  review: 'Needs review',
  stopped: 'Stopped',
  provider: 'Provider error',
  runner: 'Runner error',
  quota: 'No quota',
  unscored: 'Unscored',
  running: 'Running',
  approval: 'Needs approval',
}
const badge = (r) => `<span class="badge ${status(r)}">${badges[status(r)]}</span>`
const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's')
function stat(r) {
  if (unscored(r)) return 'No actions'
  const n = r.steps
    .slice(0, r.reset?.taskSteps)
    .reduce((n, s) => n + ({ click: 1, double_click: 2, triple_click: 3 }[s.type] || 0), 0)
  if (!r.end && !current()) return count(n, 'click')
  const t = timing(r)
  const sec = Math.round((t ? t.agent : (r.reset?.taskEnd || r.end || Date.now()) - r.start) / 1000)
  return (
    count(n, 'click') +
    ' · ' +
    (sec >= 60 ? Math.floor(sec / 60) + 'm ' : '') +
    (sec % 60) +
    (t ? 's agent' : 's elapsed')
  )
}

function stateText() {
  if (state.workday === 'Ready') return 'Connected'
  if (state.workday === 'Opening') return 'Connecting…'
  return state.workday === 'Connect' ? 'Disconnected' : 'Sign in required'
}

export { names, label, namespace, time, status, badges, badge, count, stat, stateText }
