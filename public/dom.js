// The UI renders run and provider text only after escaping it.
const $ = (id) => document.getElementById(id)
const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const icon = (name) => '<img alt="" src="/icons/' + name + '.svg">'
const logo = (id) => '<i class="logo ' + id + '" style="mask-image:url(/' + id + '.svg)"></i>'
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const scrollToElement = (el) => el.scrollIntoView({ behavior: reduced() ? 'instant' : 'smooth', block: 'start' })
function html(el, markup) {
  if (el.rendered !== markup) {
    el.innerHTML = markup
    el.rendered = markup
  }
}

let timer
function notice(text) {
  const box = $('notice')
  box.textContent = text
  const parent = document.querySelector('dialog[open]') || document.body
  if (parent !== box.parentNode) parent.append(box)
  box.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => {
    box.hidden = true
  }, 3900)
}

export function enter(el, duration) {
  if (reduced()) return
  el.animate({ opacity: [0, 1], transform: ['translateY(5px)', 'none'] }, { duration, easing: 'ease-out' })
}

export let busy = false
export function setBusy(button, pending) {
  busy = button.disabled = pending
  if (pending) button.setAttribute('aria-busy', 'true')
  else button.removeAttribute('aria-busy')
}

export { $, esc, icon, logo, html, reduced, scrollToElement, notice }
