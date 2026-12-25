import { $, html, icon, logo, esc, enter } from './dom.js'
import { apiTotals, coverage, sameTask, timing, unscored } from './runs.js'
import { ids, state } from './store.js'
import { badge, badges, count, label, names, namespace, stat, status, time } from './display.js'
import { charge, checkpoint, settlement, usage } from './ledger.js'
import { controls, following, liveView, resetPlayer, screenImage, seek, wanted } from './player.js'
import { review, reviewState } from './review.js'

let mounted
export function expandPrompt(b) {
  const expanded = $('prompt').classList.toggle('expanded')
  b.textContent = expanded ? 'Show less' : 'Show more'
  b.setAttribute('aria-expanded', expanded)
}

function mount(r) {
  html($('retry'), 'Reuse task' + icon('arrow-up-right'))
  $('prompt').textContent = r.task
  $('prompt').classList.remove('expanded')
  $('expand').setAttribute('aria-expanded', 'false')
  $('expand').textContent = 'Show more'
  fitPrompt()
  $('steps').replaceChildren()
  $('reports').hidden = true
  $('reports').replaceChildren()
  for (const animation of $('detail').getAnimations()) animation.cancel()
  enter($('detail'), 260)
}
function fitPrompt() {
  const p = $('prompt')
  if (!p.classList.contains('expanded')) $('expand').hidden = p.scrollHeight <= p.clientHeight + 1
}
window.addEventListener('resize', fitPrompt)

function renderTabs(r, attempts) {
  const tabs = ids().flatMap((id) => {
    const runs = attempts.filter((t) => t.model === id)
    if (!runs.length)
      return `<button name="retry" value="${id}" title="Try with ${esc(state.models[id].name)}">${logo(id)}${names[id]}${icon('plus')}</button>`
    return [...new Set(runs.map((t) => t.version))].map((version) => {
      const t = id === r.model && version === r.version ? r : runs.find((t) => t.version === version)
      return `<button name="openRun" value="${t.id}" title="${label(t)} · ${badges[status(t)]}" aria-pressed="${t.id === r.id}">${logo(id)}<span>${label(t)}</span>${badge(t)}</button>`
    })
  })
  html($('tabs'), tabs.join(''))
  const prev = attempts.filter((t) => t.model === r.model && t.version === r.version)
  $('attempt').hidden = prev.length < 2
  const options = prev.map((t, i) => {
    const when = t.id === r.id ? '' : ' · ' + time(t)
    return `<option value="${t.id}">Run ${prev.length - i} · ${badges[status(t)]}${when}</option>`
  })
  html($('attempt'), options.join(''))
  $('attempt').value = r.id

  return prev
}

function renderFailure(r, prev) {
  const prior = prev.find((t) => t.id !== r.id && (t.stepCount ?? t.steps.length))
  const stopped = r.error === 'Stopped by reviewer.'
  const quota = status(r) === 'quota'
  const title = stopped ? 'Run stopped' : label(r) + (quota ? ' has no available quota' : ' couldn’t start')
  const connected = state.workday === 'Ready' && r.tenant === state.tenant
  if (r.reset?.status === 'blocked' && !r.reset.taskEnd) {
    html(
      $('terminal'),
      '<h2>Comparison paused</h2><p>The model didn’t start. Check the starting records before retrying.</p><div class="row"><button name="retry">Reuse task</button></div>',
    )
    return
  }
  const message = stopped
    ? 'Stopped before the first action.'
    : quota && connected
      ? 'Google declined the first request. Workday is still connected. Use a key from a project with quota or try the same task with another model.'
      : r.error
  let recovery = prior ? `<button name="openRun" value="${prior.id}">View previous replay</button>` : ''
  recovery += `<button id="replaceKey" name="retry">Change ${esc(state.models[r.model].company)} key</button>`
  for (const id of ids())
    if (id !== r.model) recovery += `<button name="retry" value="${id}">${logo(id)}Try ${names[id]}</button>`
  html(
    $('terminal'),
    `${icon('circle-alert')}<h2>${title}</h2><p>${esc(message)}</p><small>No actions taken · Unscored · ${esc(charge(r))}</small>
      <div class="row">${recovery}</div>`,
  )
}

function renderSteps(r) {
  const steps = $('steps')
  for (let i = Math.max(0, steps.children.length - 2); i <= r.steps.length; i++) {
    const s = r.steps[i - 1]
    let b = steps.children[i]
    if (!b) {
      b = document.createElement('button')
      b.name = 'step'
      b.value = i
      b.tabIndex = -1
      b.classList.toggle('quiet', ['observe', 'screenshot', 'wait', 'move'].includes(s?.type))
      b.classList.toggle('skipped', s?.type === 'blocked')
      b.toggleAttribute('data-code', s?.type === 'code')
      steps.append(b)
    }
    b.disabled = !Number.isInteger(r.frame) || i > r.frame
    const title = (s?.action || 'Starting screen') + (s?.uncertain ? (r.end ? ' · Unverified' : ' …') : '')
    b.title = title + (s ? ' · ' + checkpoint(r, i) : '')
    html(b, `<small>${String(i).padStart(2, '0')}</small><span>${esc(title)}</span>`)
  }
}

export function renderDetail(r) {
  if (mounted !== r?.id) {
    mounted = r?.id
    resetPlayer()
    if (r) mount(r)
  }
  if (!r) return liveView()
  const history = state.runs.filter((t) => sameTask(r, t))
  const attempts = history.filter((t) => t.runnerSHA256 === r.runnerSHA256)
  const info = $('resetStatus'),
    reset = r.reset
  const warning = [
    r.saveError && 'Replay could not be saved. Download the trace before ending this session.',
    r.incompleteFrames && 'Some screens could not be saved. Use the recorded steps to review this run.',
    coverage(attempts),
    history.length !== attempts.length && 'Runs from other or unknown builds are separate. Find them in Past runs.',
  ]
    .filter(Boolean)
    .join(' ')
  info.hidden = !reset && !r.reservationError && !warning
  info.dataset.status = reset?.status || ''
  $('meta').textContent =
    namespace(r) + '   /   ' + time(r) + (r.runnerSHA256 ? ' · Build ' + r.runnerSHA256.slice(0, 10) : '')
  if (!info.hidden) {
    const scope =
      reset?.resources?.map((name) => name.split('.').at(-1).replace(/^Get_/, '').replaceAll('_', ' ')).join(', ') ||
      'Reset'
    const cost =
      reset?.assisted && reset.taskUsd != null && r.meter
        ? 'Task $' + reset.taskUsd.toFixed(2) + ' · Cleanup $' + (r.meter.usd - reset.taskUsd).toFixed(2) + ' est.'
        : ''
    info.textContent = [
      reset && scope + ' · ' + reset.message,
      reset?.fingerprint && 'Baseline ' + reset.fingerprint.slice(0, 12),
      warning,
      reset?.taskSteps != null && 'Task ended at step ' + reset.taskSteps,
      cost,
      ...(!r.end || !r.diff || reset?.status === 'blocked' ? reset?.changes || [] : []),
      r.reservationError,
    ]
      .filter(Boolean)
      .join('\n')
  }
  const prev = renderTabs(r, attempts)
  const times = timing(r)
  $('timing').hidden = !times
  if (times)
    $('timing').textContent = Object.entries(times)
      .map(
        ([k, ms]) =>
          ({ setup: 'Setup', agent: 'Agent', wait: 'Reviewer wait', check: 'Outcome check', cleanup: 'Cleanup' })[k] +
          ' ' +
          (ms / 1000).toFixed(1) +
          's',
      )
      .join(' · ')
  const none = !!r.end && (!Number.isInteger(r.frame) || unscored(r))
  $('terminal').hidden = !none
  $('viewer').hidden = none
  $('grade').hidden = !r.end || none
  $('watch').hidden = !r.end || none || !r.frame
  $('stop').hidden = !!r.end || !!r.saving
  $('runCost').title = usage(r) || settlement(r)?.source || 'View run costs'

  if (none) {
    liveView()
    return renderFailure(r, prev)
  }
  $('grade').textContent = r.review ? 'View grade' : 'Grade run'
  html($('status'), badge(r))
  $('count').textContent = r.saving
    ? 'Saving replay…'
    : r.querying
      ? 'Running JavaScript…'
      : !r.end && !r.steps.length
        ? 'Starting agent…'
        : count(r.reset?.taskSteps ?? r.steps.length, 'step')
  const { calls, writes, confirmed, rejected, unverified } = apiTotals(r.steps.slice(0, r.reset?.taskSteps))
  $('metrics').textContent = [
    calls && count(calls, 'API call'),
    writes && count(writes, 'write attempt'),
    writes && confirmed + ' confirmed',
    rejected && rejected + ' rejected',
    unverified && unverified + ' unverified',
    stat(r),
  ]
    .filter(Boolean)
    .join(' · ')
  renderSteps(r)
  const steps = $('steps')
  if (r.end && !$('reports').children.length) {
    $('reports').innerHTML = review(r)
    $('reports').hidden = false
    for (const b of $('reports').querySelectorAll('[name="compareFrame"]'))
      screenImage(r, +b.value)
        .then((img) => b.prepend(img))
        .catch(() => b.append(' · Unavailable'))
  }
  if (r.end) {
    if ($('saveState')) reviewState(r)
    const wrong = steps.children[r.review?.wrong]
    if (wrong !== steps.querySelector('.wrong')) {
      steps.querySelector('.wrong')?.classList.remove('wrong')
      wrong?.classList.add('wrong')
    }
  }
  if (following && Number.isInteger(r.frame) && wanted !== r.frame) return seek(r.frame, true)
  controls()
}
