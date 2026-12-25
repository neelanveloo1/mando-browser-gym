import { $, html, icon, esc, reduced } from './dom.js'
import * as recordings from './history.js'
import * as cloud from './archive.js'
import { current, state } from './store.js'
import { spendAt } from './ledger.js'

let codeOpen,
  wanted,
  playing,
  speed = 1
export let frame,
  following = true
export function resetPlayer() {
  stopPlayback()
  frame = wanted = codeOpen = undefined
  following = true
  if (!current()) return
  emptyScreen('Waiting for the first screen…')
  $('codeStep').hidden = true
  $('queryName').textContent = ''
  $('actions').checked = false
  $('steps').classList.remove('actionsOnly')
}

function emptyScreen(message) {
  $('image').replaceChildren()
  $('marker').hidden = $('access').hidden = true
  $('wait').hidden = false
  $('wait').textContent = message
}
// Display the query in the viewer. Opening it manually never seeks or pauses a live run.
function queryPanel(r) {
  const pending = following && typeof r.querying === 'object' && r.querying
  const index = pending ? r.steps.length : r.steps.findLastIndex((s, i) => i < frame && s.type === 'code')
  const query = pending || r.steps[index]
  const panel = $('codeStep'),
    button = $('toggleCode')
  const auto = !!pending || index === frame - 1
  if (!auto && codeOpen === false) codeOpen = undefined
  button.hidden = !query
  panel.hidden = !query || !!r.pending || !(codeOpen ?? auto)
  button.setAttribute('aria-pressed', String(!panel.hidden))
  if (panel.hidden) return
  const title = 'Step ' + (index + 1) + ' · ' + query.action
  if ($('queryName').textContent === title) return
  $('queryName').textContent = title
  $('sourceCode').textContent = query.code
  let output = query.output || 'Running code…'
  if (query.output) {
    try {
      output = JSON.stringify(JSON.parse(output), null, 2)
    } catch {}
  }
  $('codeValue').textContent = output
  $('sourceCode').parentNode.scrollTop = 0
}
function toggleCode() {
  codeOpen = $('codeStep').hidden
  controls()
  if (codeOpen) $('player').scrollIntoView({ block: 'nearest', behavior: reduced() ? 'instant' : 'smooth' })
  else $('toggleCode').focus({ preventScroll: true })
}
function controls() {
  const r = current()
  if (!r) return
  const n = wanted ?? 0,
    max = r.frame ?? 0
  spendAt(r, frame)
  queryPanel(r)
  $('play').disabled = $('seek').disabled = !max
  $('seek').max = max
  $('seek').value = n
  $('seek').style.setProperty('--position', (100 * n) / (max || 1) + '%')
  $('counter').textContent = n + ' / ' + max
  $('prev').disabled = !n
  $('next').disabled = n >= max
  $('zoom').disabled = frame === undefined
  const playText = playing ? 'Pause' : n === max ? 'Replay' : 'Play'
  html(
    $('watch'),
    icon(playing ? 'pause' : 'play') + (playing ? 'Pause' : n === max ? 'Watch replay' : n ? 'Resume' : 'Play'),
  )
  $('play').title = playText + ' (Space)'
  $('play').setAttribute('aria-label', playText)
  html($('play'), icon(playing ? 'pause' : n === max ? 'rotate-ccw' : 'play'))
  $('latest').disabled = following && frame === max
  html($('latest'), (r.end ? 'Last step' : following ? 'Live' : 'Go live') + icon('arrow-down-to-line'))
  $('access').hidden = !r.pending
  if (r.pending) {
    const permit = frame === r.frame && wanted === frame && !playing && following
    const action = permit
      ? (r.pending.canSkip
          ? `<button id="decline" name="decision" value="${r.pending.token}">Skip read</button>`
          : '') +
        `<button id="approve" name="decision" class="primary" value="${r.pending.token}">${esc(r.pending.confirm || 'Allow once')}</button>`
      : '<button name="latest">Show current screen</button>'
    html(
      $('access'),
      `<div><b>${r.pending.refreshed ? 'Screen changed. Review again.' : r.pending.confirm ? 'Verify the reset' : 'Allow this action?'}</b><p>${esc(r.pending.action)}</p></div>${action}`,
    )
  }
  marker(r)
  liveView()
}
function marker(r) {
  const point = frame === r.frame && r.pending ? r.pending.where : r.steps[frame]?.where
  const m = $('marker')
  m.hidden = !point
  if (!point) return
  m.style.left = point[0] / 12.8 + '%'
  m.style.top = point[1] / 8 + '%'
  m.title = r.pending && frame === r.frame ? 'Proposed action' : 'Target for step ' + (frame + 1)
}
function centerStep(i) {
  const list = $('steps'),
    b = list.children[i]
  if (!b) return
  const top = b.offsetTop
  if (top < list.scrollTop + 2 || top + b.offsetHeight > list.scrollTop + list.clientHeight - 2)
    list.scrollTo({ top: top - list.clientHeight * 0.45, behavior: reduced() || playing ? 'instant' : 'smooth' })
}
export async function screenImage(r, i) {
  const img = new Image()
  img.alt = 'Screen after step ' + i
  let url
  try {
    if (recordings.available || (r.archived && state.account)) {
      url = URL.createObjectURL(
        state.account ? await cloud.frame(state.account, r.id, i) : await recordings.frame(r, i),
      )
      img.src = url
    } else img.src = '/' + r.id + '-' + i + '.png'
    await img.decode()
    return img
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}
async function seek(i, live = false) {
  const r = current()
  if (!r || !Number.isInteger(i) || !Number.isInteger(r.frame) || i < 0 || i > r.frame) return
  wanted = i
  following = live
  controls()
  const stillWanted = () => current()?.id === r.id && wanted === i
  let img
  try {
    img = await screenImage(r, i)
  } catch {
    if (stillWanted()) {
      frame = undefined
      pause()
      emptyScreen('Screen unavailable. Choose another step.')
    }
    return
  }
  if (!stillWanted()) return
  frame = i
  $('image').replaceChildren(img)
  $('wait').hidden = true
  const list = $('steps')
  const last = list.querySelector('[aria-current]')
  if (last) {
    last.removeAttribute('aria-current')
    last.tabIndex = -1
  }
  list.children[i].tabIndex = 0
  if (list.contains(document.activeElement)) list.children[i].focus({ preventScroll: true })
  list.children[i].setAttribute('aria-current', 'step')
  centerStep(i)
  controls()
  if (!$('marker').hidden && !reduced())
    $('marker').animate(
      { transform: ['scale(1.7)', 'scale(1)'], opacity: [0, 1] },
      { duration: 260, easing: 'ease-out' },
    )
}
function stopPlayback() {
  clearTimeout(playing?.timer)
  playing = null
}
function pause() {
  stopPlayback()
  controls()
}
function jump(i, live = false) {
  codeOpen = undefined
  pause()
  seek(i, live)
}
function advance(dir) {
  const steps = $('steps').children
  let i = wanted + dir
  while (steps[i] && $('actions').checked && steps[i].classList.contains('quiet') && i !== current().frame) i += dir
  return i
}
function play() {
  if (playing) return pause()
  if (!current()?.frame) return
  // A seek can finish after the reviewer has already started a different replay.
  const session = {}
  playing = session
  const tick = async () => {
    const i = wanted === current().frame ? 0 : advance(1)
    await seek(i)
    if (playing !== session) return
    if (!current() || i >= current().frame) return pause()
    session.timer = setTimeout(tick, 1100 / speed)
  }
  tick()
}

// Live frames are for the visitor only. Seeking, approval and grading use the exact recorded PNG.
let stream
function liveView() {
  const run = current()
  const preview = $('connections').open && !$('preview').hidden
  const watching = run && !run.end && !run.pending && following && !playing
  const visible = state?.expires && !document.hidden
  const target =
    visible &&
    ($('baseline').open ? $('startingScreen') : preview ? $('previewImage') : watching ? $('liveImage') : null)
  if (stream?.target === target) return
  clearTimeout(stream?.timer)
  stream?.target?.replaceChildren()
  if (!target) {
    stream = undefined
    return
  }
  const session = { target }
  stream = session
  const tick = async () => {
    const img = new Image()
    img.alt = 'Live Workday browser'
    img.src = '/live.jpg?t=' + Date.now()
    await img.decode().catch(() => {})
    if (stream !== session) return
    if (img.naturalWidth) target.replaceChildren(img)
    else target.replaceChildren()
    if (preview) $('liveStatus').textContent = img.naturalWidth ? 'Live' : 'Connecting…'
    session.timer = setTimeout(tick, 750)
  }
  tick()
}
$('baseline').addEventListener('close', liveView)
document.addEventListener('visibilitychange', liveView)

$('seek').oninput = (e) => jump(+e.target.value)
function holdScroll() {
  if (following && current() && !current().end) {
    following = false
    controls()
  }
}
$('steps').addEventListener('wheel', holdScroll, { passive: true })
$('steps').addEventListener('touchmove', holdScroll, { passive: true })
window.addEventListener('resize', () => centerStep(frame))
$('actions').onchange = (e) => {
  $('steps').classList.toggle('actionsOnly', e.target.checked)
  centerStep(frame)
}

function theater(expanded) {
  $('viewer').style.minHeight = expanded ? $('viewer').offsetHeight + 'px' : ''
  $('player').classList.toggle('theater', expanded)
  document.querySelectorAll('header,#detail > :not(#viewer),aside').forEach((node) => {
    node.inert = expanded
  })
  zoomState()
}
function zoomState() {
  const full = !!document.fullscreenElement || $('player').classList.contains('theater')
  html($('zoom'), icon(full ? 'minimize-2' : 'maximize-2'))
  $('zoom').title = full ? 'Exit full screen' : 'Full screen'
  $('zoom').setAttribute('aria-label', $('zoom').title)
  $('zoom').focus({ preventScroll: true })
  if (!full) centerStep(frame)
}
document.addEventListener('fullscreenchange', zoomState)

export function leaveTheater() {
  if ($('player').classList.contains('theater')) theater(false)
}
async function zoom() {
  if (document.fullscreenElement) return document.exitFullscreen()
  if ($('player').classList.contains('theater')) return theater(false)
  // Embedded browsers can restrict native fullscreen.
  const player = $('player')
  if (!document.fullscreenEnabled) return theater(true)
  return player.requestFullscreen().catch(() => theater(true))
}
document.addEventListener('keydown', (e) => {
  const el = e.target
  if (e.key === 'Escape' && current() && !$('codeStep').hidden && !document.querySelector('dialog[open]'))
    return toggleCode()
  if (e.key === 'Escape') return leaveTheater()
  if (!current() || $('viewer').hidden || e.altKey || e.metaKey || e.ctrlKey) return
  if (document.querySelector('dialog[open]') || el.closest('input,select,textarea,[contenteditable]')) return
  const keys = { ArrowLeft: playback.prev, ArrowRight: playback.next }
  if (el.closest('#steps'))
    Object.assign(keys, {
      ArrowUp: playback.prev,
      ArrowDown: playback.next,
      Home: () => jump(0),
      End: () => jump(current().frame),
    })
  if (!el.closest('button,summary')) keys[' '] = play
  if (!Object.hasOwn(keys, e.key)) return
  e.preventDefault()
  keys[e.key]()
})

export const playback = {
  toggleCode,
  prev: () => jump(advance(-1)),
  next: () => jump(advance(1)),
  speed(b) {
    speed = speed === 1 ? 2 : speed === 2 ? 4 : 1
    b.textContent = speed + '×'
  },
  play,
  latest: () => jump(current().frame, true),
  zoom,
}

export { controls, jump, seek, pause, play, liveView, wanted }

export function followLive() {
  following = true
}
