import type { Control, Move } from './controls'

type Step = { action: 'inspect'; prefix: string } | { action: 'scroll'; down: boolean } |
  { action: 'preview' | 'act'; move: Move } | { action: 'clear' }

/** This closed function runs only in a numbered isolated world. The page never receives an IPC bridge.
 * Keep the raw label, destination and element identity here. Only fixed vocabulary can cross back to HQ. */
function operate(step: Step, origin: string, epoch: string) {
  if (location.origin !== origin || window.top !== window) return false
  type Target = { node: HTMLElement; control: Control; identity: string }
  const world = globalThis as unknown as { hqControls?: {
    epoch: string; targets: Map<string, Target>; marked?: { node: HTMLElement; outline: string }
  } }
  const state: NonNullable<typeof world.hqControls> = world.hqControls ??= { epoch, targets: new Map<string, Target>() }
  if (state.marked) {
    const { node, outline } = state.marked
    node.style.outline = outline
    state.marked = undefined
  }
  if (step.action === 'clear') { state.targets.clear(); return true }
  if (step.action === 'scroll') {
    state.targets.clear()
    window.scrollBy({ top: (step.down ? 1 : -1) * innerHeight * 0.8, behavior: 'instant' })
    return true
  }
  const words = new Set([
    'add', 'add to cart', 'apply', 'attach', 'back', 'cancel', 'cart', 'checkout', 'choose file', 'clear', 'close',
    'compose', 'confirm', 'continue', 'copy', 'create', 'delete', 'details', 'done', 'download', 'edit', 'filter',
    'find', 'help', 'home', 'inbox', 'learn more', 'load more', 'menu', 'message', 'more', 'new', 'new message',
    'next', 'no', 'ok', 'open', 'order', 'post', 'previous', 'publish', 'remove', 'reply', 'save', 'search',
    'select', 'send', 'settings', 'share', 'show more', 'sort', 'subject', 'submit', 'title', 'update', 'upload',
    'view', 'yes', '下一页', '下一頁', '上传', '上傳', '发送', '傳送', '搜索', '搜尋', '保存', '儲存', '取消', '确认', '確認',
  ])
  const secret = 'input[type=password],[autocomplete*="password" i],[autocomplete*="one-time" i],[autocomplete*="cc-" i],' +
    '[autocomplete*="webauthn" i],[data-private],[data-sensitive]'
  const describe = (node: HTMLElement, ref: string): Target | undefined => {
    if (!node.isConnected || !node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
      node.closest(secret + ',[inert],[hidden],[aria-hidden=true],[aria-disabled=true],[contenteditable],label') ||
      node.matches(':disabled') || node.querySelector(secret + ',input,textarea,[contenteditable]')) return
    const form = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLButtonElement
      ? node.form : node.closest('form')
    if (form && (form.querySelector(secret) || new URL(form.action || location.href, location.href).origin !== origin)) return
    const box = node.getBoundingClientRect()
    const x = box.left + box.width / 2, y = box.top + box.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || !node.contains(document.elementFromPoint(x, y))) return
    let kind: Control['kind']
    if (node instanceof HTMLInputElement) {
      if (node.readOnly || node.multiple || node.webkitdirectory || node.hasAttribute('capture')) return
      if (node.type === 'file' || node.type === 'checkbox' || node.type === 'search' || node.type === 'text') kind = node.type
      else return
    } else if (node instanceof HTMLTextAreaElement && !node.readOnly) kind = 'text'
    else if (node instanceof HTMLAnchorElement && node.protocol === 'https:' && node.origin === origin &&
      !node.username && !node.password && !node.hasAttribute('download') && !node.hasAttribute('target')) kind = 'link'
    else if (node instanceof HTMLButtonElement && !node.hasAttribute('formaction') && !node.hasAttribute('formtarget')) kind = 'button'
    else return
    const raw = (node.getAttribute('aria-label') || node.getAttribute('placeholder') ||
      (kind === 'link' || kind === 'button' ? node.innerText : '')).trim()
    const name = raw.toLowerCase()
    const hints = [name, node.id, node.getAttribute('name'), node.getAttribute('autocomplete'), node.getAttribute('inputmode')].join(' ')
    if (/pass(word|code|wd)?|log.?in|sign.?in|auth|token|secret|pin\b|otp|code\b|verif|card|credit|cvv|cvc|account|username|numeric|密码|密碼|驗證|验证|登录|登入/i.test(hints)) return
    const control = { ref, kind, label: words.has(name) ? name : '' }
    return { node, control, identity: JSON.stringify([location.href, kind, raw, node.id, node.getAttribute('name'), node.getAttribute('type'),
      (kind === 'button' || kind === 'link') && node.innerText,
      node instanceof HTMLAnchorElement && node.href, form?.action, form?.method, Math.round(x), Math.round(y)]) }
  }
  if (step.action === 'inspect') {
    state.epoch = epoch
    state.targets.clear()
    for (const node of document.querySelectorAll<HTMLElement>('button,a[href],input,textarea')) {
      const ref = step.prefix + '-' + (state.targets.size + 1)
      const target = describe(node, ref)
      if (target) state.targets.set(ref, target)
      if (state.targets.size >= 60) break
    }
    return Array.from(state.targets.values(), entry => entry.control)
  }
  const { move } = step
  const found = state.targets.get(move.ref)
  if (state.epoch !== epoch || !found) return false
  const { node, control } = found
  if (describe(node, move.ref)?.identity !== found.identity) return false
  if (step.action === 'preview') {
    state.marked = { node, outline: node.style.outline }
    node.style.outline = '3px solid Highlight'
    return control
  }
  state.targets.clear()
  if (move.action === 'upload' && node instanceof HTMLInputElement && node.type === 'file') {
    // Chromium owns the picker. The Bot cannot supply a path or learn the selection.
    return new Promise<boolean | 'cancelled'>(resolve => {
      node.addEventListener('change', () => resolve(true), { once: true })
      node.addEventListener('cancel', () => resolve('cancelled'), { once: true })
      node.showPicker()
    })
  }
  if (move.action === 'click' && ['button', 'link', 'checkbox'].includes(control.kind)) {
    node.click()
    return true
  }
  if (move.action === 'type' && move.text && (node instanceof HTMLTextAreaElement ||
    node instanceof HTMLInputElement && (node.type === 'text' || node.type === 'search'))) {
    node.value = move.text
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  }
  return false
}

export function controlScript(step: Step, origin: string, epoch: string) {
  return '(' + operate.toString() + ')(' + [step, origin, epoch].map(value => JSON.stringify(value)).join(',') + ')'
}
