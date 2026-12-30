import test from 'node:test'
import assert from 'node:assert/strict'
import module from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// Ignore CSS/asset/worker URL imports & Vite import.meta.glob when loading real TSX components in Node.
module.registerHooks({
  load(url, context, nextLoad) {
    const clean = url.split('?')[0]
    if (
      clean.endsWith('.css') ||
      url.includes('?url') ||
      url.includes('?raw') ||
      clean.endsWith('.svg') ||
      clean.endsWith('.png') ||
      clean.endsWith('.webp') ||
      clean.endsWith('.avif')
    ) {
      return { format: 'module', shortCircuit: true, source: 'export default ""' }
    }
    if (clean.endsWith('/src/components/pdfDocument.ts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function openPDF(data, onPassword) {
            return globalThis.__mockOpenPDF(data, onPassword)
          }
          export class TextLayer {
            textDivs = []
            render() { return Promise.resolve() }
            cancel() {}
          }
        `,
      }
    }
    const res = nextLoad(url, context)
    if (
      (clean.endsWith('ProviderMark.tsx') ||
        clean.endsWith('PlatformMark.tsx') ||
        clean.endsWith('wallpaperArt.ts')) &&
      res.source
    ) {
      const text =
        typeof res.source === 'string'
          ? res.source
          : res.source instanceof ArrayBuffer
            ? Buffer.from(new Uint8Array(res.source)).toString('utf8')
            : Buffer.from(res.source as Uint8Array).toString('utf8')
      return {
        ...res,
        source: text.replace(/import\.meta\.glob\s*(?:<[^>]+>)?\s*\(/g, '(() => ({}))('),
      }
    }
    return res
  },
})

// ---------- Minimal Instrumented DOM + Browser Environment ----------
type Listener = (event: any) => void

function parseSimpleSelector(sel: string) {
  const s = sel.trim()
  let rest = s
  const nots: string[] = []
  rest = rest.replace(/:not\(([^()]+)\)/g, (_, inner: string) => {
    nots.push(inner)
    return ''
  })
  const attrs: { name: string; value?: string }[] = []
  rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)"|=([^\]]*))?\]/g, (_, name: string, q?: string, u?: string) => {
    attrs.push({ name: name.trim(), value: q ?? u })
    return ''
  })
  const idMatch = rest.match(/#([\w-]+)/)
  const id = idMatch?.[1]
  rest = rest.replace(/#[\w-]+/g, '')
  const classes: string[] = []
  rest = rest.replace(/\.([\w-]+)/g, (_, cls: string) => {
    classes.push(cls)
    return ''
  })
  const tag = rest.replace(/:[a-z-]+/g, '').trim().toUpperCase()
  return { tag, id, classes, attrs, nots }
}

function matchesSingle(el: ElementShim, raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '*') return true
  if (trimmed === ':popover-open') return false
  const parsed = parseSimpleSelector(trimmed)
  if (parsed.tag && el.tagName !== parsed.tag) return false
  if (parsed.id && el.getAttribute('id') !== parsed.id) return false
  if (parsed.classes.length) {
    const classList = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean)
    for (const cls of parsed.classes) if (!classList.includes(cls)) return false
  }
  for (const attr of parsed.attrs) {
    const actual = el.getAttribute(attr.name)
    if (actual === null) return false
    if (attr.value !== undefined && actual !== attr.value) return false
  }
  for (const n of parsed.nots) {
    for (const part of n.split(',')) {
      if (matchesSingle(el, part)) return false
    }
  }
  return true
}

function matchesSelector(el: ElementShim, selector: string, scope?: ElementShim): boolean {
  for (const branch of selector.split(',')) {
    const s = branch.trim()
    if (!s) continue
    if (s.startsWith(':scope >')) {
      const rest = s.slice(':scope >'.length).trim()
      if (scope && el.parentNode === scope && matchesSingle(el, rest)) return true
      continue
    }
    const parts = s.split(/\s+/).filter(Boolean)
    if (parts.length === 1) {
      if (matchesSingle(el, parts[0])) return true
    } else {
      let cur: ElementShim | null = el
      let ok = true
      for (let i = parts.length - 1; i >= 0; i--) {
        if (parts[i] === '>') {
          cur = cur?.parentNode instanceof ElementShim ? cur.parentNode : null
          i--
          if (!cur || !matchesSingle(cur, parts[i])) {
            ok = false
            break
          }
          continue
        }
        if (i === parts.length - 1) {
          if (!cur || !matchesSingle(cur, parts[i])) {
            ok = false
            break
          }
        } else {
          let anc: any = cur?.parentNode
          let found = false
          while (anc instanceof ElementShim) {
            if (matchesSingle(anc, parts[i])) {
              cur = anc
              found = true
              break
            }
            anc = anc.parentNode
          }
          if (!found) {
            ok = false
            break
          }
        }
      }
      if (ok) return true
    }
  }
  return false
}

const counters = {
  querySelector: 0,
  querySelectorAll: 0,
  getBoundingClientRect: 0,
  rowQuerySelector: 0,
  rowGetBoundingClientRect: 0,
  docAddEventListener: new Map<string, number>(),
  docActiveListeners: new Map<string, number>(),
  mutationObserverCreated: 0,
  mutationObserverObserve: 0,
  intersectionObserverCreated: 0,
  getComputedStyle: 0,
  matchMedia: 0,
  dateTimeFormat: 0,
  supportedValuesOf: 0,
}

function resetCounters() {
  counters.querySelector = 0
  counters.querySelectorAll = 0
  counters.getBoundingClientRect = 0
  counters.rowQuerySelector = 0
  counters.rowGetBoundingClientRect = 0
  counters.docAddEventListener.clear()
  counters.mutationObserverCreated = 0
  counters.mutationObserverObserve = 0
  counters.intersectionObserverCreated = 0
  counters.getComputedStyle = 0
  counters.matchMedia = 0
  counters.dateTimeFormat = 0
  counters.supportedValuesOf = 0
}

class EventShim {
  type: string
  bubbles: boolean
  cancelable: boolean
  defaultPrevented = false
  target: any = null
  currentTarget: any = null
  detail: any
  constructor(type: string, init: any = {}) {
    this.type = type
    this.bubbles = !!init.bubbles
    this.cancelable = !!init.cancelable
    this.detail = init.detail
    Object.assign(this, init)
  }
  preventDefault() {
    this.defaultPrevented = true
  }
  stopPropagation() {}
}

class NodeShim {
  nodeType = 1
  childNodes: any[] = []
  parentNode: any = null
  ownerDocument: any
  listeners = new Map<string, Set<Listener>>()
  get parentElement(): ElementShim | null {
    return this.parentNode instanceof ElementShim ? this.parentNode : null
  }
  get isConnected(): boolean {
    let cur: any = this
    while (cur) {
      if (cur === doc) return true
      cur = cur.parentNode
    }
    return false
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }
  get nextSibling() {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
  }
  get previousSibling() {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i - 1] ?? null
  }
  appendChild(c: any) {
    if (c.parentNode) c.parentNode.removeChild(c)
    c.parentNode = this
    this.childNodes.push(c)
    return c
  }
  prepend(c: any) {
    return this.insertBefore(c, this.firstChild)
  }
  insertBefore(c: any, ref: any) {
    if (!ref) return this.appendChild(c)
    if (c.parentNode) c.parentNode.removeChild(c)
    const i = this.childNodes.indexOf(ref)
    c.parentNode = this
    this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, c)
    return c
  }
  removeChild(c: any) {
    const i = this.childNodes.indexOf(c)
    if (i >= 0) {
      this.childNodes.splice(i, 1)
      c.parentNode = null
    }
    return c
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this)
  }
  replaceChildren(...nodes: any[]) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    for (const n of nodes) this.appendChild(n)
  }
  contains(n: any) {
    let cur = n
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }
  addEventListener(type: string, fn: Listener) {
    let set = this.listeners.get(type)
    if (!set) this.listeners.set(type, (set = new Set()))
    const had = set.has(fn)
    set.add(fn)
    if (this === doc) {
      counters.docAddEventListener.set(type, (counters.docAddEventListener.get(type) ?? 0) + 1)
      if (!had) counters.docActiveListeners.set(type, (counters.docActiveListeners.get(type) ?? 0) + 1)
    }
  }
  removeEventListener(type: string, fn: Listener) {
    const set = this.listeners.get(type)
    if (set?.delete(fn) && this === doc) {
      counters.docActiveListeners.set(type, Math.max(0, (counters.docActiveListeners.get(type) ?? 1) - 1))
    }
  }
  dispatchEvent(ev: any) {
    ev.target = ev.target ?? this
    let cur: any = this
    while (cur) {
      ev.currentTarget = cur
      const set = cur.listeners?.get(ev.type)
      if (set) for (const fn of [...set]) fn(ev)
      if (!ev.bubbles) break
      cur = cur.parentNode
    }
    return !ev.defaultPrevented
  }
}

class TextShim extends NodeShim {
  nodeType = 3
  nodeValue: string
  constructor(t: string, d: any) {
    super()
    this.nodeValue = t
    this.ownerDocument = d
  }
  get textContent() {
    return this.nodeValue
  }
  set textContent(v: string) {
    this.nodeValue = String(v)
  }
}

class ElementShim extends NodeShim {
  nodeType = 1
  nodeName: string
  tagName: string
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  attrs = new Map<string, string>()
  scrollTop = 0
  scrollLeft = 0
  clientHeight = 600
  clientWidth = 800
  scrollHeight = 4000
  scrollWidth = 800
  offsetLeft = 0
  offsetTop = 0
  value = ''
  selectionStart = 0
  selectionEnd = 0
  disabled = false
  checked = false
  open = false
  mockHeight = 60
  mockTop = 0
  classList = {
    add: (...names: string[]) => {
      const cur = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean))
      names.forEach((n) => cur.add(n))
      this.setAttribute('class', [...cur].join(' '))
    },
    remove: (...names: string[]) => {
      const cur = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean))
      names.forEach((n) => cur.delete(n))
      this.setAttribute('class', [...cur].join(' '))
    },
    contains: (name: string) => (this.getAttribute('class') || '').split(/\s+/).includes(name),
  }
  style: any
  dataset: any
  constructor(tag: string, d: any) {
    super()
    this.tagName = tag.toUpperCase()
    this.nodeName = this.tagName
    this.ownerDocument = d
    const styles: Record<string, string> = {}
    this.style = new Proxy(styles, {
      set(t, k: string, v) {
        t[k] = String(v ?? '')
        return true
      },
      get(t, k: string) {
        if (k === 'setProperty') return (p: string, v: string) => { t[p] = String(v ?? '') }
        if (k === 'removeProperty') return (p: string) => { delete t[p] }
        if (k === 'getPropertyValue') return (p: string) => t[p] ?? ''
        return t[k] ?? ''
      },
    })
    this.dataset = new Proxy(
      {},
      {
        set: (_t, k: string, v) => {
          const attr = 'data-' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
          if (v === undefined) this.removeAttribute(attr)
          else this.setAttribute(attr, String(v))
          return true
        },
        get: (_t, k: string) => {
          const attr = 'data-' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
          return this.attrs.get(attr)
        },
      },
    )
  }
  get id() {
    return this.getAttribute('id') ?? ''
  }
  set id(v: string) {
    this.setAttribute('id', v)
  }
  get className() {
    return this.getAttribute('class') ?? ''
  }
  set className(v: string) {
    this.setAttribute('class', v)
  }
  get children(): ElementShim[] {
    return this.childNodes.filter((c): c is ElementShim => c instanceof ElementShim)
  }
  get innerHTML() {
    return this.textContent
  }
  set innerHTML(html: string) {
    this.childNodes = []
    // Support basic SVG part creation for ThemedFace tests
    const re = /<(g|rect|path|circle)\s+[^>]*class="([^"]+)"/g
    let m: RegExpExecArray | null
    while ((m = re.exec(html))) {
      const child = new ElementShim(m[1], this.ownerDocument)
      child.setAttribute('class', m[2])
      this.appendChild(child)
    }
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v))
    if (k === 'open') this.open = true
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string) {
    this.attrs.delete(k)
    if (k === 'open') this.open = false
  }
  hasAttribute(k: string) {
    return this.attrs.has(k)
  }
  toggleAttribute(k: string, force?: boolean) {
    const on = force === undefined ? !this.hasAttribute(k) : !!force
    if (on) this.setAttribute(k, '')
    else this.removeAttribute(k)
    return on
  }
  set textContent(v: string) {
    this.childNodes = v ? [new TextShim(String(v), this.ownerDocument)] : []
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent ?? '').join('')
  }
  matches(sel: string) {
    return matchesSelector(this, sel)
  }
  closest(sel: string): ElementShim | null {
    let cur: any = this
    while (cur instanceof ElementShim) {
      if (matchesSelector(cur, sel)) return cur
      cur = cur.parentNode
    }
    return null
  }
  querySelectorAll(sel: string): ElementShim[] {
    counters.querySelectorAll++
    const out: ElementShim[] = []
    const walk = (n: NodeShim) => {
      for (const c of n.childNodes) {
        if (c instanceof ElementShim) {
          if (matchesSelector(c, sel, this)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }
  querySelector(sel: string): ElementShim | null {
    counters.querySelector++
    if (this.hasAttribute('data-history')) counters.rowQuerySelector++
    const walk = (n: NodeShim): ElementShim | null => {
      for (const c of n.childNodes) {
        if (c instanceof ElementShim) {
          if (matchesSelector(c, sel, this)) return c
          const deep = walk(c)
          if (deep) return deep
        }
      }
      return null
    }
    return walk(this)
  }
  getBoundingClientRect() {
    counters.getBoundingClientRect++
    if (this.hasAttribute('data-history')) counters.rowGetBoundingClientRect++
    const h = this.mockHeight
    const top = this.mockTop
    return { top, left: 0, width: this.clientWidth || 400, height: h, bottom: top + h, right: 400 }
  }
  focus() {
    doc.activeElement = this
  }
  blur() {
    if (doc.activeElement === this) doc.activeElement = doc.body
  }
  select() {}
  scrollIntoView() {}
  scrollTo(opts: any) {
    if (opts && typeof opts.top === 'number') this.scrollTop = opts.top
  }
  showModal() {
    this.setAttribute('open', '')
  }
  close() {
    this.removeAttribute('open')
  }
  showPopover() {}
  hidePopover() {}
  animate() {
    const anim: any = {
      playState: 'running',
      onfinish: null,
      pause() {
        this.playState = 'paused'
      },
      play() {
        this.playState = 'running'
      },
      cancel() {
        this.playState = 'idle'
      },
    }
    return anim
  }
  getContext() {
    return {
      fillStyle: '',
      fillRect() {},
      getImageData: () => ({ data: new Uint8ClampedArray([100, 120, 200, 255]) }),
    }
  }
}

class HTMLIFrameElementShim extends ElementShim {}
class HTMLTextAreaElementShim extends ElementShim {}
class HTMLInputElementShim extends ElementShim {}
class HTMLSelectElementShim extends ElementShim {
  get options() {
    return this.querySelectorAll('option')
  }
}
class HTMLButtonElementShim extends ElementShim {}
class HTMLDialogElementShim extends ElementShim {}
class HTMLDetailsElementShim extends ElementShim {}

const doc: any = new NodeShim()
doc.nodeType = 9
doc.ownerDocument = doc
doc.hidden = false
doc.visibilityState = 'visible'
doc.title = ''
doc.hasFocus = () => true
doc.createElement = (tag: string) => {
  const t = tag.toLowerCase()
  if (t === 'textarea') return new HTMLTextAreaElementShim(t, doc)
  if (t === 'input') return new HTMLInputElementShim(t, doc)
  if (t === 'select') return new HTMLSelectElementShim(t, doc)
  if (t === 'button') return new HTMLButtonElementShim(t, doc)
  if (t === 'dialog') return new HTMLDialogElementShim(t, doc)
  if (t === 'details') return new HTMLDetailsElementShim(t, doc)
  return new ElementShim(t, doc)
}
doc.createElementNS = (_ns: string, tag: string) => new ElementShim(tag, doc)
doc.createTextNode = (t: string) => new TextShim(t, doc)
doc.createComment = (t: string) => {
  const n = new TextShim(t, doc)
  n.nodeType = 8
  return n
}
doc.documentElement = new ElementShim('html', doc)
doc.body = new ElementShim('body', doc)
doc.documentElement.appendChild(doc.body)
doc.activeElement = doc.body
doc.getElementById = (id: string) => doc.documentElement.querySelector('#' + id)
doc.querySelector = (sel: string) => doc.documentElement.querySelector(sel)
doc.querySelectorAll = (sel: string) => doc.documentElement.querySelectorAll(sel)

const resizeObservers: ResizeObserverShim[] = []
class ResizeObserverShim {
  cb: (entries: any[]) => void
  targets = new Set<ElementShim>()
  constructor(cb: (entries: any[]) => void) {
    this.cb = cb
    resizeObservers.push(this)
  }
  observe(el: ElementShim) {
    this.targets.add(el)
  }
  unobserve(el: ElementShim) {
    this.targets.delete(el)
  }
  disconnect() {
    this.targets.clear()
  }
  trigger(entries: { target: ElementShim; blockSize?: number; width?: number }[]) {
    this.cb(
      entries.map((e) => ({
        target: e.target,
        borderBoxSize: [{ blockSize: e.blockSize ?? e.target.mockHeight }],
        contentRect: { width: e.width ?? 600, height: e.blockSize ?? e.target.mockHeight },
      })),
    )
  }
}

const intersectionObservers: IntersectionObserverShim[] = []
class IntersectionObserverShim {
  cb: (entries: any[]) => void
  targets = new Set<ElementShim>()
  constructor(cb: (entries: any[]) => void) {
    this.cb = cb
    counters.intersectionObserverCreated++
    intersectionObservers.push(this)
  }
  observe(el: ElementShim) {
    this.targets.add(el)
  }
  unobserve(el: ElementShim) {
    this.targets.delete(el)
  }
  disconnect() {
    this.targets.clear()
  }
  trigger(target: ElementShim, isIntersecting: boolean) {
    if (this.targets.has(target)) this.cb([{ target, isIntersecting }])
  }
}

const mutationObservers: MutationObserverShim[] = []
class MutationObserverShim {
  cb: (records: any[]) => void
  targets: ElementShim[] = []
  constructor(cb: (records: any[]) => void) {
    this.cb = cb
    counters.mutationObserverCreated++
    mutationObservers.push(this)
  }
  observe(el: ElementShim) {
    counters.mutationObserverObserve++
    this.targets.push(el)
  }
  disconnect() {
    this.targets = []
  }
  takeRecords() {
    return []
  }
}

const storageMap = new Map<string, string>()
const localStorageShim = {
  getItem: (k: string) => storageMap.get(k) ?? null,
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v))
  },
  removeItem: (k: string) => {
    storageMap.delete(k)
  },
  clear: () => storageMap.clear(),
  get length() {
    return storageMap.size
  },
  key: (i: number) => [...storageMap.keys()][i] ?? null,
}

const rafQueue = new Map<number, (ts: number) => void>()
let rafId = 0
function flushRaf() {
  const entries = [...rafQueue.entries()]
  rafQueue.clear()
  for (const [, cb] of entries) cb(performance.now())
}

const hqListeners = new Set<(event: any) => void>()
const hqCalls: { method: string; args: any }[] = []
const defaultHqCallHandler = async (method: string, _args: any): Promise<any> => {
  if (method === 'tiles')
    return { pins: [], pages: [{ id: 'p1', name: 'Main' }], previewKeys: {}, at: 0, revision: 1 }
  if (method === 'artifactList') return { profile: 'otto', items: [] }
  if (method === 'gatewayList') return { gateways: [] }
  if (method === 'resetReminder') return { set: [] }
  if (method === 'readFile')
    return { type: 'text', data: 'sample text', size: 11, name: 'notes.txt', path: '/tmp/notes.txt' }
  if (method === 'linkedChat')
    return {
      scope: 'gw-2',
      rows: [],
      session: { id: 'ls-1', title: 'Linked' },
      owner: { profile: 'ivy', name: 'Ivy' },
      can: {},
    }
  return {}
}
let hqCallHandler: (method: string, args: any) => Promise<any> = defaultHqCallHandler
let hqRpcHandler: (profile: string, method: string, params: any) => Promise<any> = async () => ({})

const windowListeners = new Map<string, Set<Listener>>()

const g = globalThis as any
g.IS_REACT_ACT_ENVIRONMENT = true
g.document = doc
g.window = g
doc.defaultView = g
g.Node = NodeShim
g.Element = ElementShim
g.HTMLElement = ElementShim
g.SVGElement = ElementShim
g.SVGSVGElement = ElementShim
g.HTMLIFrameElement = HTMLIFrameElementShim
g.HTMLTextAreaElement = HTMLTextAreaElementShim
g.HTMLInputElement = HTMLInputElementShim
g.HTMLSelectElement = HTMLSelectElementShim
g.HTMLButtonElement = HTMLButtonElementShim
g.HTMLDialogElement = HTMLDialogElementShim
g.HTMLDetailsElement = HTMLDetailsElementShim
g.Event = EventShim
g.CustomEvent = EventShim
g.ResizeObserver = ResizeObserverShim
g.IntersectionObserver = IntersectionObserverShim
g.MutationObserver = MutationObserverShim
g.localStorage = localStorageShim
g.CSS = { escape: (s: string) => s.replace(/["\\]/g, '\\$&'), highlights: new Map() }
g.Highlight = class {
  set = new Set()
  add(r: any) {
    this.set.add(r)
  }
  delete(r: any) {
    this.set.delete(r)
  }
  clear() {
    this.set.clear()
  }
}
g.getSelection = () => ({ isCollapsed: true, rangeCount: 0, removeAllRanges() {}, toString: () => '' })
g.matchMedia = (q: string) => {
  counters.matchMedia++
  return {
    media: q,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }
}
g.getComputedStyle = () => {
  counters.getComputedStyle++
  return {
    transform: 'none',
    opacity: '1',
    rowGap: '12px',
    gap: '12px',
    paddingTop: '12px',
    getPropertyValue: () => '#111111',
  }
}
g.requestAnimationFrame = (cb: (ts: number) => void) => {
  const id = ++rafId
  rafQueue.set(id, cb)
  return id
}
g.cancelAnimationFrame = (id: number) => {
  rafQueue.delete(id)
}
g.addEventListener = (type: string, fn: Listener) => {
  let set = windowListeners.get(type)
  if (!set) windowListeners.set(type, (set = new Set()))
  set.add(fn)
}
g.removeEventListener = (type: string, fn: Listener) => {
  windowListeners.get(type)?.delete(fn)
}
g.dispatchEvent = (ev: any) => {
  const set = windowListeners.get(ev.type)
  if (set) for (const fn of [...set]) fn(ev)
  return !ev.defaultPrevented
}
g.innerWidth = 1280
g.innerHeight = 800
g.devicePixelRatio = 1
g.location = { reload() {}, href: 'http://example.com/' }
// Unref background timers from mounted modules so node:test exits cleanly once tests complete.
const nativeSetTimeout = globalThis.setTimeout
const nativeSetInterval = globalThis.setInterval
;(globalThis as any).setTimeout = ((fn: any, ms?: number, ...args: any[]) => {
  const h = nativeSetTimeout(fn, ms, ...args)
  if (h && typeof (h as any).unref === 'function') (h as any).unref()
  return h
}) as any
;(globalThis as any).setInterval = ((fn: any, ms?: number, ...args: any[]) => {
  const h = nativeSetInterval(fn, ms, ...args)
  if (h && typeof (h as any).unref === 'function') (h as any).unref()
  return h
}) as any
g.hq = {
  utility: false,
  call: async (method: string, args: any) => {
    hqCalls.push({ method, args })
    return hqCallHandler(method, args)
  },
  rpc: async (profile: string, method: string, params: any) => hqRpcHandler(profile, method, params),
  listen: (fn: (event: any) => void) => {
    hqListeners.add(fn)
    return () => hqListeners.delete(fn)
  },
  viewerVisible: () => () => {},
  windowAction: async () => {},
  dropped: async () => ({}),
}

// Wrap Intl.DateTimeFormat and Intl.supportedValuesOf for R-13 spying
const OrigDateTimeFormat = Intl.DateTimeFormat
const IntlProxy = new Proxy(OrigDateTimeFormat, {
  construct(target, args) {
    counters.dateTimeFormat++
    return new (target as any)(...args)
  },
})
;(Intl as any).DateTimeFormat = IntlProxy
const origSupportedValuesOf = Intl.supportedValuesOf.bind(Intl)
;(Intl as any).supportedValuesOf = (key: string) => {
  counters.supportedValuesOf++
  return origSupportedValuesOf(key as any)
}

// Dynamic imports after DOM + CSS hook setup
const React = await import('react')
const { createElement, Profiler, act } = React
const { createRoot } = await import('react-dom/client')

const storeMod = await import('../src/store')
const { useHQ, set, get } = storeMod
let watchLateActive = 0
{
  const origSubscribe = useHQ.subscribe.bind(useHQ)
  ;(useHQ as any).subscribe = (listener: any) => {
    const isWatchLate = String(listener).includes('leftUnsent') || String(listener).includes('settledElsewhere')
    if (isWatchLate) watchLateActive++
    const unsub = origSubscribe(listener)
    let removed = false
    return () => {
      if (isWatchLate && !removed) {
        removed = true
        watchLateActive--
      }
      return unsub()
    }
  }
}
const { emptyThread } = await import('../src/shared/messages')
const { editDraft, markStream } = await import('../src/threadViews')
const { keyFor } = await import('../src/shared/identity')
const { chunks } = await import('../src/shared/chat-steps')

const { ChatPane } = await import('../src/components/Chat')
const { Bubble, ToolGroup, MarkdownBody } = await import('../src/components/Message')
const { ActivityGroup } = await import('../src/components/ChatNotices')
const { TypingRow, TypingContent } = await import('../src/components/TypingRow')
const { HistoryWindow } = await import('../src/components/HistoryWindow')
const { transcriptScroll } = await import('../src/components/transcriptScroll')
const { useDesktopKeys } = await import('../src/desktopKeys')
const { WorkspaceRail } = await import('../src/components/WorkspaceRail')
const { Composer } = await import('../src/components/Composer')
const { Sidebar } = await import('../src/components/Sidebar')
const { startViewing } = await import('../src/viewing')
const { startLiveProgress } = await import('../src/liveProgress')
const WorkspaceFiles = (await import('../src/components/WorkspaceFiles')).default
const { ChatModelPanel } = await import('../src/components/ChatModelPanel')
const { FileViewer } = await import('../src/components/FileViewer')
const { Profile } = await import('../src/components/Details')
const { SectionEditor } = await import('../src/components/BotEditor')
const { Activity } = await import('../src/components/quick/Activity')
const { ToolCalls } = await import('../src/components/ToolCalls')
const { VerificationCode } = await import('../src/components/VerificationCode')
const { SettingsContent } = await import('../src/components/Settings')
const { SettingsGateways } = await import('../src/components/Gateways')
const { indexCards } = await import('../src/shared/kanbanCards')
const { LinkedChat } = await import('../src/components/LinkedChat')
const { VoiceMemo } = await import('../src/components/VoiceMemo')
const { usePullReads, usePulls } = await import('../src/pullRequests')
const { ResultCards } = await import('../src/components/ResultCards')
const { UsageMeter, PinnedUsageDialog, usageAccounts } = await import('../src/components/UsageMeter')
const PdfPreview = (await import('../src/components/PdfPreview')).default
const { playHQFace } = await import('../src/components/hqFaceMotion')
const { usePresence } = await import('../src/botPresence')

import type { Bot, Message, Thread } from '../src/shared/types'

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    description: 'Demo assistant',
    model: 'claude-3-7-sonnet',
    provider: 'anthropic',
    shape: 'blob',
    color: '#6e56cf',
    section: 'Unassigned',
    pinned: false,
    hidden: false,
    lastActive: 1700000000000,
    unread: 0,
    preview: 'Ready',
  } as Bot
}

function makeMsg(id: string, role: Message['role'], text: string, extra: Partial<Message> = {}): Message {
  return { id, role, text, time: 1700000000000, ...extra }
}

function seedStore(opts: { bots?: Bot[]; threads?: Record<string, Thread>; key?: string; active?: string } = {}) {
  const bots = opts.bots ?? [makeBot('otto', 'Otto'), makeBot('ivy', 'Ivy'), makeBot('wren', 'Wren')]
  const key = opts.key ?? keyFor('otto')
  const threads = opts.threads ?? {
    [key]: { ...emptyThread('otto'), sid: 's-otto', storedId: 's-otto', loading: false, rows: [] },
  }
  useHQ.setState({
    status: 'online',
    host: {
      gatewayId: 'gw-demo',
      gatewayName: 'Demo Mac',
      platform: 'darwin',
      engine: 'hermes',
      readOnly: false,
      name: 'Demo User',
    } as any,
    bots,
    active: opts.active ?? 'otto',
    key,
    threads,
    noChat: false,
    workspace: undefined,
    manage: false,
    modal: undefined,
    reply: undefined,
    find: false,
    focusMessage: undefined,
    sidebarOpen: false,
    browserOpen: false,
    floatInfo: false,
    gatewayOpen: false,
    discardWork: undefined,
    preview: undefined,
    viewer: undefined,
    fileSource: undefined,
    linkedTarget: undefined,
    linkedBots: undefined,
    taskChats: new Map(),
    sideUnread: new Map(),
    chatCards: indexCards([]),
  })
}

const mountedRoots = new Set<{ unmount: () => Promise<void> }>()
async function mount(node: React.ReactElement, className?: string) {
  const host = doc.createElement('div')
  if (className) host.setAttribute('class', className)
  doc.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(node)
  })
  const handle = {
    host,
    async rerender(next: React.ReactElement) {
      await act(async () => {
        root.render(next)
      })
    },
    async unmount() {
      mountedRoots.delete(handle)
      await act(async () => {
        root.unmount()
      })
      host.remove()
    },
  }
  mountedRoots.add(handle)
  return handle
}

test.afterEach(async () => {
  hqCallHandler = defaultHqCallHandler
  for (const h of [...mountedRoots]) await h.unmount()
})

function emitStreamDelta(key: string, deltaText: string) {
  const before = get().threads
  const cur = before[key]
  const last = cur.rows.at(-1)!
  const updatedLast = { ...last, text: last.text + deltaText }
  const nextRows = [...cur.rows.slice(0, -1), updatedLast]
  const after = { ...before, [key]: { ...cur, rows: nextRows } }
  markStream(before, after)
  set({ threads: after })
}

function emitDraftKeystroke(key: string, text: string) {
  const before = get().threads
  const after = editDraft(before, key, text)
  set({ threads: after })
}

function setDocumentHidden(hidden: boolean) {
  doc.hidden = hidden
  doc.visibilityState = hidden ? 'hidden' : 'visible'
  doc.dispatchEvent(new EventShim('visibilitychange'))
}

// =========================================================================
// R-4 TESTS
// =========================================================================

test('R-4a: ChatPane performs bounded auto-backfill (<=2 pages) when latest page is tool-only with next cursor', async () => {
  hqCalls.length = 0
  const key = keyFor('otto')
  const toolRows = Array.from({ length: 30 }, (_, i) =>
    makeMsg(`row:${100 + i}`, 'tool', `Step ${i}`, { name: 'read_file', run: 'run-1', time: 1700000000000 + i * 1000 }),
  )
  let pagesServed = 0
  hqCallHandler = async (method, args) => {
    if (method === 'history') {
      pagesServed++
      const base = 100 - pagesServed * 30
      return {
        rows: Array.from({ length: 30 }, (_, i) =>
          makeMsg(`row:${base + i}`, 'tool', `Earlier step ${pagesServed}-${i}`, {
            name: 'read_file',
            run: 'run-1',
            time: 1700000000000 - pagesServed * 30000 + i * 1000,
          }),
        ),
        next: `cursor-${pagesServed + 2}`,
      }
    }
    return defaultHqCallHandler(method, args)
  }
  seedStore({
    key,
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-tool-only',
        storedId: 's-tool-only',
        loading: false,
        next: 'cursor-2',
        rows: toolRows,
      },
    },
  })
  useHQ.setState((s) => ({ prefs: { ...s.prefs, showSteps: false } }))

  const bot = get().bots[0]
  const rendered = await mount(
    createElement(ChatPane, { bot, t: get().threads[key], showInfo: false, covered: false }),
  )
  // Let async backfill settle through state re-renders
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    await rendered.rerender(
      createElement(ChatPane, { bot, t: get().threads[key], showInfo: false, covered: false }),
    )
  }
  await rendered.unmount()

  const historyCalls = hqCalls.filter((c) => c.method === 'history').length
  assert.ok(
    historyCalls >= 1 && historyCalls <= 2,
    `Expected bounded auto-backfill between 1 and 2 earlier() history calls, got ${historyCalls}`,
  )
})

test('R-4b: closed <details> in ToolGroup, ActivityGroup, and Message update skip eager body mounting until open or find mode', async () => {
  const key = keyFor('otto')
  const tools = Array.from({ length: 40 }, (_, i) =>
    makeMsg(`row:${i + 1}`, 'tool', `Read file ${i}`, { name: 'read_file', args: '{"path":"/tmp/a"}', result: 'ok' }),
  )
  const updateMsg = makeMsg('row:90', 'assistant', 'Detailed **update** body text', {
    update: { kind: 'job', title: 'Daily summary' },
  })
  const activityChunk = {
    id: 'activity:1',
    title: '20 updates',
    join: false,
    activity: Array.from({ length: 20 }, (_, i) => ({
      id: `act:${i}`,
      join: false,
      message: makeMsg(`row:${200 + i}`, 'assistant', `Nested update ${i}`, {
        update: { kind: 'job', title: `Job ${i}` },
      }),
    })),
  }
  seedStore({
    key,
    threads: {
      [key]: { ...emptyThread('otto'), sid: 's-otto', loading: false, rows: [...tools, updateMsg] },
    },
  })
  useHQ.setState((s) => ({ prefs: { ...s.prefs, keepSteps: true }, find: false }))

  const m1 = await mount(
    createElement(
      'div',
      null,
      createElement(ToolGroup, { rows: tools }),
      createElement(ActivityGroup, { group: activityChunk, chatKey: key }),
      createElement(Bubble, { m: updateMsg, join: false, focus: false }),
    ),
  )

  const closedToolDetails = m1.host.querySelectorAll('.tool-group details').length
  const closedActivityMembers = m1.host.querySelectorAll('.activity-member').length
  const closedUpdateMarkdown = m1.host.querySelectorAll('details.chat-update > .markdown').length

  assert.equal(closedToolDetails, 0, `Expected 0 StepDisclosure <details> inside closed ToolGroup, got ${closedToolDetails}`)
  assert.equal(closedActivityMembers, 0, `Expected 0 .activity-member inside closed ActivityGroup, got ${closedActivityMembers}`)
  assert.equal(closedUpdateMarkdown, 0, `Expected 0 .markdown inside closed update <details>, got ${closedUpdateMarkdown}`)

  // Ctrl+F find invariant: enabling find mode MUST mount closed update details body so text is searchable
  await act(async () => {
    set({ find: { selection: '' } })
  })
  const findUpdateMarkdown = m1.host.querySelectorAll('details.chat-update[data-mid="row:90"] > .markdown').length
  const findActivityMembers = m1.host.querySelectorAll('.activity-member').length
  const findToolDetails = m1.host.querySelectorAll('.tool-group details').length
  assert.equal(findUpdateMarkdown, 1, `Expected update .markdown mounted in find mode for Ctrl+F, got ${findUpdateMarkdown}`)
  assert.equal(findActivityMembers, 20, `Expected 20 activity members mounted in find mode for Ctrl+F, got ${findActivityMembers}`)
  assert.equal(findToolDetails, 40, `Expected 40 tool details mounted in find mode for Ctrl+F, got ${findToolDetails}`)

  await m1.unmount()

  // Verify a forceOpen (question: true) UpdateBubble can be collapsed cleanly and unmounts its body
  set({ find: false })
  const questionUpdate = makeMsg('row:91', 'assistant', 'Question update body', {
    update: { kind: 'job', title: 'Action needed', question: true },
  })
  const m2 = await mount(createElement(Bubble, { m: questionUpdate, join: false, focus: false }))
  const qDetails = m2.host.querySelector('details.chat-update[data-mid="row:91"]')!
  assert.equal(qDetails.open, true, 'Expected question UpdateBubble to start open')
  assert.equal(
    qDetails.querySelectorAll('.markdown').length,
    1,
    'Expected question UpdateBubble body mounted while open',
  )
  await act(async () => {
    qDetails.open = false
    qDetails.removeAttribute('open')
    qDetails.dispatchEvent(new EventShim('toggle', { bubbles: false }))
  })
  assert.equal(qDetails.open, false, 'Expected question UpdateBubble to remain collapsed after user toggle')
  assert.equal(
    qDetails.querySelectorAll('.markdown').length,
    0,
    'Expected collapsed question UpdateBubble body to unmount cleanly',
  )
  await m2.unmount()
})

test('R-4c: TypingRow caps live tool list and avoids passing fresh [m] arrays to ToolGroup', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  const calls = Array.from({ length: 40 }, (_, i) =>
    makeMsg(`call:${i}`, 'tool', `Running step ${i}`, { name: 'read_file', run: 'r1', pending: i === 39 }),
  )
  const thread: Thread = {
    ...emptyThread('otto'),
    sid: 's-otto',
    running: true,
    turn: { id: 'r1', since: Date.now() },
    rows: calls,
  }
  seedStore({ key, bots: [bot], threads: { [key]: thread } })
  useHQ.setState((s) => ({ prefs: { ...s.prefs, toolLayout: 'rows' } }))

  const m = await mount(createElement(TypingRow, { bot, t: thread, calls, onOpen: () => {} }))
  const mountedGroups = m.host.querySelectorAll('.live-tool-list .tool-group').length
  assert.ok(mountedGroups <= 16, `Expected live tool list capped to <= 16 visible groups, got ${mountedGroups}`)
  await m.unmount()
})

test('R-4d: ChatPane reuses settled Group identities across streaming deltas (0 settled Bubble re-renders)', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  const settledRows = Array.from({ length: 40 }, (_, i) =>
    makeMsg(`row:${i + 1}`, i % 2 === 0 ? 'user' : 'assistant', `Settled message ${i}`, {
      time: 1700000000000 + i * 1000,
    }),
  )
  const streamingRow = makeMsg('stream:1', 'assistant', 'Starting', {
    pending: true,
    run: 'run-stream',
    time: 1700000090000,
  })
  const rows = [...settledRows, streamingRow]
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        storedId: 's-otto',
        loading: false,
        running: true,
        streamId: 'stream:1',
        turn: { id: 'run-stream', since: Date.now() },
        rows,
      },
    },
  })

  // Measure deep sameData/Object.keys comparisons on settled Group objects during 15 streaming deltas.
  // When settled Group object identities are reused (a.group === b.group fast path), 0 deep comparisons run.
  const settledIds = new Set(settledRows.map((r) => r.id))
  const origKeys = Object.keys
  let settledGroupDeepChecks = 0

  function LiveChatHarness() {
    const t = useHQ((s) => s.threads[key])
    return createElement(ChatPane, { bot, t, showInfo: false, covered: false })
  }

  const m = await mount(createElement(LiveChatHarness))
  Object.keys = function (obj: any) {
    if (obj && typeof obj === 'object' && typeof obj.id === 'string' && settledIds.has(obj.id) && 'join' in obj) {
      settledGroupDeepChecks++
    }
    return origKeys(obj)
  }
  try {
    for (let i = 0; i < 15; i++) {
      await act(async () => {
        emitStreamDelta(key, ' token')
      })
    }
  } finally {
    Object.keys = origKeys
  }
  await m.unmount()

  assert.equal(
    settledGroupDeepChecks,
    0,
    `Expected 0 deep sameData/Object.keys checks on settled Groups across 15 streaming deltas, got ${settledGroupDeepChecks}`,
  )
})

test('R-4e: HistoryWindow avoids full querySelector scan on unchanged ResizeObserver frames and resets heights on scroll switch', async () => {
  resizeObservers.length = 0
  resetCounters()
  const groups = Array.from({ length: 100 }, (_, i) => ({
    id: `row:${i + 1}`,
    join: false,
    message: makeMsg(`row:${i + 1}`, 'assistant', `Msg ${i}`),
  }))

  const scroll1 = transcriptScroll('scope-1', () => {})
  const scroll2 = transcriptScroll('scope-2', () => {})

  const mounted = await mount(
    createElement(HistoryWindow, {
      groups,
      scroll: scroll1,
      children: (i: number) => createElement('div', { className: 'message' }, groups[i].id),
    }),
    'transcript',
  )
  const pane = mounted.host
  pane.clientHeight = 600
  pane.scrollHeight = 6000
  pane.scrollTop = 5400
  // Stabilize initial window state
  const ro = resizeObservers.at(-1)!
  await act(async () => {
    ro.trigger([{ target: pane, blockSize: 600 }])
  })

  resetCounters()
  // Simulate 20 streaming frames where the last row grows slightly without changing viewport window [from, to]
  const lastRow = pane.querySelectorAll('[data-history]').at(-1)!
  for (let i = 0; i < 20; i++) {
    await act(async () => {
      ro.trigger([{ target: lastRow, blockSize: 60 + i * 2 }])
    })
  }
  const qsDuringStream = counters.rowQuerySelector

  // Now append 1 row and check how many already-measured rows get getBoundingClientRect called in useLayoutEffect
  resetCounters()
  const moreGroups = [
    ...groups,
    { id: 'row:101', join: false, message: makeMsg('row:101', 'assistant', 'New') },
  ]
  await mounted.rerender(
    createElement(HistoryWindow, {
      groups: moreGroups,
      scroll: scroll1,
      children: (i: number) => createElement('div', { className: 'message' }, moreGroups[i].id),
    }),
  )
  const bcrOnAppend = counters.rowGetBoundingClientRect

  // Switch scroll identity and verify previous chat's measured height for a non-tail mounted row does not persist
  const otherGroups = Array.from({ length: 100 }, (_, i) => ({
    id: `row:${i + 1}`,
    join: false,
    message: makeMsg(`row:${i + 1}`, 'assistant', `Other ${i}`),
  }))
  // Give a non-tail mounted row a huge custom height before switching
  const nonTailRow = pane.querySelectorAll('[data-history]').at(-2)!
  await act(async () => {
    ro.trigger([{ target: nonTailRow, blockSize: 2000 }])
  })
  // Now switch to scroll2 and mount at top so nonTailRow sits unmounted in the bottom gap
  pane.scrollTop = 0
  await mounted.rerender(
    createElement(HistoryWindow, {
      groups: otherGroups,
      scroll: scroll2,
      children: (i: number) => createElement('div', { className: 'message' }, otherGroups[i].id),
    }),
  )
  // On fresh scroll2, nonTailRow is unmounted in bottom gap -> gap uses estimate (56), NOT stale 2000 from scroll1!
  // (~75 unmounted rows * 56 = 4200; if stale 2000 survived it would be > 6000)
  const gaps = pane.querySelectorAll('[aria-hidden="true"]')
  const totalGap = gaps.reduce((sum: number, el: any) => sum + (parseInt(el.style.height, 10) || 0), 0)

  await mounted.unmount()

  assert.ok(qsDuringStream <= 2, `Expected <= 2 row querySelector calls during 20 unchanged layout frames, got ${qsDuringStream}`)
  assert.ok(bcrOnAppend <= 4, `Expected <= 4 row getBoundingClientRect calls on 1 appended row (relying on ResizeObserver), got ${bcrOnAppend}`)
  assert.ok(totalGap < 4800, `Expected heights cache cleared on scroll change (gap < 4800 without stale 2000px row), got ${totalGap}`)
})

// =========================================================================
// R-5 (UI) TESTS
// =========================================================================

test('R-5a: useDesktopKeys avoids JSON.stringify on streaming deltas and ignores unrelated prefs', async () => {
  const key = keyFor('otto')
  seedStore({
    key,
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        rows: [makeMsg('stream:1', 'assistant', 'Hi', { pending: true })],
      },
    },
  })

  let renders = 0
  function KeysHost() {
    renders++
    useDesktopKeys()
    return null
  }

  const m = await mount(createElement(KeysHost))
  renders = 0

  const origStringify = JSON.stringify
  let stringifyCalls = 0
  JSON.stringify = function (...args: any[]) {
    stringifyCalls++
    return (origStringify as any).apply(this, args)
  }
  try {
    for (let i = 0; i < 15; i++) {
      await act(async () => {
        emitStreamDelta(key, 'x')
      })
    }
    await act(async () => {
      useHQ.setState((s) => ({ prefs: { ...s.prefs, spellcheck: !s.prefs.spellcheck } }))
    })
  } finally {
    JSON.stringify = origStringify
  }
  await m.unmount()

  assert.equal(renders, 0, `Expected 0 useDesktopKeys re-renders on streaming deltas & unrelated pref, got ${renders}`)
  assert.equal(stringifyCalls, 0, `Expected 0 JSON.stringify calls in useDesktopKeys during 15 streaming deltas, got ${stringifyCalls}`)
})

test('R-5b: WorkspaceRail does not re-render on streaming deltas or unrelated prefs', async () => {
  const key = keyFor('otto')
  seedStore({
    key,
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        rows: [makeMsg('stream:1', 'assistant', 'Hi', { pending: true })],
      },
    },
  })

  let renders = 0
  const m = await mount(
    createElement(
      Profiler,
      { id: 'rail', onRender: () => { renders++ } },
      createElement(WorkspaceRail, { compact: false }),
    ),
  )
  renders = 0

  for (let i = 0; i < 15; i++) {
    await act(async () => {
      emitStreamDelta(key, 'x')
    })
  }
  await act(async () => {
    useHQ.setState((s) => ({ prefs: { ...s.prefs, spellcheck: !s.prefs.spellcheck } }))
  })
  await m.unmount()

  assert.equal(renders, 0, `Expected 0 WorkspaceRail re-renders during streaming & unrelated pref change, got ${renders}`)
})

test('R-5c: Composer is memoized and does not re-render during parent streaming updates', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        rows: [makeMsg('stream:1', 'assistant', 'Hi', { pending: true })],
      },
    },
  })

  let composerRenders = 0
  const m = await mount(
    createElement(
      Profiler,
      { id: 'composer', onRender: () => { composerRenders++ } },
      createElement(Composer, { bot, chatKey: key, starting: false }),
    ),
  )
  composerRenders = 0
  const tBefore = useHQ.getState().threads[key]
  for (let i = 0; i < 15; i++) {
    await act(async () => {
      emitStreamDelta(key, 'a')
    })
  }
  const tAfter = useHQ.getState().threads[key]
  await m.unmount()

  assert.equal(
    (Composer as any).$$typeof,
    Symbol.for('react.memo'),
    'Expected Composer to be wrapped in React.memo',
  )
  const compare = (Composer as any).compare
  if (typeof compare === 'function') {
    assert.equal(
      compare({ bot, t: tBefore, chatKey: key, starting: false }, { bot, t: tAfter, chatKey: key, starting: false }),
      true,
      'Expected Composer memo comparator to bail out on streaming t reference churn when chatKey is stable',
    )
  }
  // Verify LateAnswerSlot -> LateAnswer handoff does NOT leave 2 permanent watchLate() subscribers
  const { useLate } = await import('../src/lateAnswers')
  let activeWithLate = -1
  let activeAfterClear = -1
  const mLate = await mount(createElement(Composer, { bot, chatKey: key, starting: false }))
  try {
    await act(async () => {
      useLate.setState({
        late: {
          [key]: {
            id: 'q-late-1',
            profile: 'otto',
            sid: 's-otto',
            card: 'card-1',
            minimized: false,
            from: { id: 'q-late-1', type: 'clarify', title: 'Check', generation: 1 },
            items: [
              {
                qid: 'i1',
                question: 'Proceed?',
                choices: ['Yes'],
                multi: false,
                closed: false,
                picks: ['Yes'],
                text: '',
              },
            ],
          } as any,
        },
      })
    })
    activeWithLate = watchLateActive
  } finally {
    await act(async () => {
      useLate.setState({ late: {} })
    })
    await mLate.unmount()
  }
  activeAfterClear = watchLateActive
  assert.equal(
    activeWithLate,
    1,
    `Expected exactly 1 active watchLate() subscriber after LateAnswerSlot -> LateAnswer handoff, got ${activeWithLate}`,
  )
  assert.equal(
    activeAfterClear,
    1,
    `Expected exactly 1 active watchLate() subscriber after LateAnswer clears, got ${activeAfterClear}`,
  )

  assert.equal(composerRenders, 0, `Expected 0 Composer re-renders on streaming deltas (via threadMeta/memo), got ${composerRenders}`)
})

test('R-5d: Message ReplyBody uses a single shared hq-selection-release document listener and ChatBubbleContext eliminates per-bubble useHQ subscriptions', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  const rows = Array.from({ length: 30 }, (_, i) =>
    makeMsg(`row:${i + 1}`, 'assistant', `Reply number ${i + 1}`, { time: 1700000000000 + i * 1000 }),
  )
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: { ...emptyThread('otto'), sid: 's-otto', storedId: 's-otto', loading: false, rows },
    },
  })

  resetCounters()
  const baseListeners = counters.docActiveListeners.get('hq-selection-release') ?? 0
  const m = await mount(createElement(ChatPane, { bot, t: get().threads[key], showInfo: false, covered: false }))
  const activeReleaseListeners = (counters.docActiveListeners.get('hq-selection-release') ?? 0) - baseListeners
  await m.unmount()

  assert.equal(
    activeReleaseListeners,
    1,
    `Expected exactly 1 shared document hq-selection-release listener for 30 assistant bubbles, got ${activeReleaseListeners}`,
  )
})

test('R-5e: Sidebar BotRow stays stable across Sidebar re-renders and pauses 60s timer while hidden', async () => {
  const bots = Array.from({ length: 10 }, (_, i) => makeBot(`bot-${i}`, `Bot ${i}`))
  const key = keyFor('bot-0')
  seedStore({
    key,
    active: 'bot-0',
    bots,
    threads: {
      [key]: { ...emptyThread('bot-0'), sid: 's-0', loading: false, rows: [] },
    },
  })

  // Check BotRow stability when Sidebar updates its own filter/state OR streams on bot-0
  const sidebarSource = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/Sidebar.tsx'),
    'utf8',
  )
  // Verify no inline `drop={e =>` or `drop={(e, target) =>` closures passed to memo(BotRow)
  const inlineDropClosures = (sidebarSource.match(/<BotRow[^>]*drop=\{\s*\(?e/g) ?? []).length
  assert.equal(
    inlineDropClosures,
    0,
    `Expected 0 inline drop closures defeating memo(BotRow) in Sidebar.tsx, found ${inlineDropClosures}`,
  )
})

test('R-5f: viewing.ts, liveProgress.ts, and WorkspaceFiles ignore streaming deltas and draft keystrokes', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        storedId: 's-otto',
        loading: false,
        running: true,
        draft: 'hello',
        rows: [makeMsg('stream:1', 'assistant', 'Working', { pending: true })],
      },
    },
  })

  // 1. viewing.ts
  const stopViewing = startViewing(get, (fn) => useHQ.subscribe(fn))
  // 2. liveProgress.ts
  const origSetTimeout = globalThis.setTimeout
  let liveTimersScheduled = 0
  const stopLive = startLiveProgress()
  // Let initial liveProgress timer pass
  await new Promise((r) => origSetTimeout(r, 80))

  // 3. WorkspaceFiles
  let filesRenders = 0
  const m = await mount(
    createElement(
      Profiler,
      { id: 'ws-files', onRender: () => { filesRenders++ } },
      createElement(WorkspaceFiles, { bot, t: get().threads[key] }),
    ),
  )
  filesRenders = 0
  resetCounters()

  ;(globalThis as any).setTimeout = ((fn: any, ms?: number, ...rest: any[]) => {
    liveTimersScheduled++
    return origSetTimeout(fn, ms, ...rest)
  }) as any

  try {
    for (let i = 0; i < 15; i++) {
      await act(async () => {
        emitStreamDelta(key, 'd')
        emitDraftKeystroke(key, 'hello' + 'a'.repeat(i + 1))
      })
    }
    await act(async () => {
      useHQ.setState((s) => ({ prefs: { ...s.prefs, spellcheck: !s.prefs.spellcheck } }))
    })
  } finally {
    globalThis.setTimeout = origSetTimeout
    stopViewing()
    stopLive()
    await m.unmount()
  }

  assert.equal(counters.matchMedia, 0, `Expected 0 matchMedia calls from viewing.ts during deltas/keystrokes, got ${counters.matchMedia}`)
  assert.equal(liveTimersScheduled, 0, `Expected 0 timers scheduled by liveProgress.ts during deltas/keystrokes, got ${liveTimersScheduled}`)
  assert.equal(filesRenders, 0, `Expected 0 WorkspaceFiles re-renders during streaming deltas & unrelated prefs, got ${filesRenders}`)
})

// =========================================================================
// R-9 (UI INTERVALS) TEST
// =========================================================================

test('R-9: TypingRow, Sidebar, WorkShelf, and ChatModelPanel pause intervals while windowHidden() and snap-update on visible', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        usage: { cache_warm_until: Math.floor(Date.now() / 1000) + 600 } as any,
        rows: [],
      },
    },
  })
  useHQ.setState({ botActivity: 'recent' })

  const activeIntervals = new Map<number, { fn: () => void; ms: number }>()
  let nextIntervalId = 1
  const origSetInterval = globalThis.setInterval
  const origClearInterval = globalThis.clearInterval
  ;(globalThis as any).setInterval = (fn: () => void, ms: number) => {
    const id = nextIntervalId++
    activeIntervals.set(id, { fn, ms })
    return id
  }
  ;(globalThis as any).clearInterval = (id: number) => {
    activeIntervals.delete(id)
  }

  try {
    setDocumentHidden(true)

    const mTyping = await mount(createElement(TypingContent, { name: 'Otto', since: Date.now() - 20_000 }))
    const mSidebar = await mount(createElement(Sidebar, { narrow: false }))
    const mModel = await mount(
      createElement(ChatModelPanel, {
        bot,
        thread: get().threads[key],
        chatKey: key,
        refresh: () => {},
        locked: '',
        waits: false,
        busy: false,
        saving: () => {},
      }),
    )

    const hiddenIntervalCount = activeIntervals.size

    // Also inspect WorkShelf.tsx Teammates timer source for windowHidden guard
    const workShelfSrc = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../src/components/WorkShelf.tsx'),
      'utf8',
    )
    const teammatesBlock = workShelfSrc.slice(
      workShelfSrc.indexOf('function Teammates'),
      workShelfSrc.indexOf('function GoalBody'),
    )
    const workShelfHasHiddenGuard =
      teammatesBlock.includes('windowHidden') && teammatesBlock.includes('onVisibilityChange')

    await act(async () => {
      setDocumentHidden(false)
    })
    const visibleIntervalCount = activeIntervals.size

    await mTyping.unmount()
    await mSidebar.unmount()
    await mModel.unmount()

    assert.equal(
      hiddenIntervalCount,
      0,
      `Expected 0 active intervals in TypingRow/Sidebar/ChatModelPanel while windowHidden(), got ${hiddenIntervalCount}`,
    )
    assert.ok(
      visibleIntervalCount >= 3,
      `Expected intervals to resume when window becomes visible (>=3), got ${visibleIntervalCount}`,
    )
    assert.equal(
      workShelfHasHiddenGuard,
      true,
      'Expected WorkShelf Teammates 30s interval to pause while windowHidden() and snap on onVisibilityChange',
    )
  } finally {
    globalThis.setInterval = origSetInterval
    globalThis.clearInterval = origClearInterval
    setDocumentHidden(false)
  }
})

// =========================================================================
// R-12 (OVERBROAD SUBSCRIPTIONS) TESTS
// =========================================================================

test('R-12a: FileViewer has 0 re-renders while underlying chat streams 20 deltas', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  const sampleFile = { id: 'f1', name: 'notes.txt', path: '/tmp/notes.txt', mime: 'text/plain', bytes: 120 }
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        rows: [makeMsg('stream:1', 'assistant', 'Working', { pending: true })],
      },
    },
  })
  useHQ.setState({
    modal: 'file',
    preview: sampleFile as any,
    viewer: { key, profile: 'otto', sid: 's-otto', photos: [] },
  })

  let renders = 0
  const m = await mount(
    createElement(
      Profiler,
      { id: 'file-viewer', onRender: () => { renders++ } },
      createElement(FileViewer),
    ),
  )
  renders = 0

  for (let i = 0; i < 20; i++) {
    await act(async () => {
      emitStreamDelta(key, ' chunk')
    })
  }
  await m.unmount()

  assert.equal(renders, 0, `Expected 0 FileViewer re-renders during 20 streaming deltas, got ${renders}`)
})

test('R-12b: Details.Profile, BotEditor.SectionEditor, quick/Activity, ToolCalls, VerificationCode, Settings, LinkedChat, VoiceMemo, and pullRequests narrow subscriptions', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  const manyRows = Array.from({ length: 200 }, (_, i) =>
    makeMsg(`row:${i}`, i % 2 === 0 ? 'user' : 'assistant', `Regular message ${i}`),
  )
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        rows: [...manyRows, makeMsg('stream:1', 'assistant', 'Hi', { pending: true })],
      },
    },
  })

  const renderCounts: Record<string, number> = {
    profile: 0,
    sectionEditor: 0,
    activity: 0,
    toolCalls: 0,
    settings: 0,
    linkedChat: 0,
    voiceMemo: 0,
    pullReads: 0,
  }

  useHQ.setState({
    linkedTarget: { id: 'gw-2', profile: 'ivy' } as any,
    linkedBots: [{ id: 'gw-2', name: 'Remote Mac', bots: [{ profile: 'ivy', name: 'Ivy' }] }] as any,
  })

  function PullReadsHost() {
    renderCounts.pullReads++
    usePullReads('scope-a', [{ profile: 'otto', id: 's-otto', busy: false }], false)
    return null
  }

  const m = await mount(
    createElement(
      'div',
      null,
      createElement(Profiler, { id: 'p', onRender: () => { renderCounts.profile++ } }, createElement(Profile)),
      createElement(Profiler, { id: 'se', onRender: () => { renderCounts.sectionEditor++ } }, createElement(SectionEditor)),
      createElement(
        Profiler,
        { id: 'act', onRender: () => { renderCounts.activity++ } },
        createElement(Activity, { a: { id: 'a1', kind: 'needs-you', label: 'Needs you' } as any }),
      ),
      createElement(
        Profiler,
        { id: 'tc', onRender: () => { renderCounts.toolCalls++ } },
        createElement(ToolCalls, { t: get().threads[key] }),
      ),
      createElement(VerificationCode, { chatKey: key }),
      createElement(
        SettingsGateways,
        null,
        createElement(
          Profiler,
          { id: 'set', onRender: () => { renderCounts.settings++ } },
          createElement(SettingsContent, {
            tab: 'General',
            bot,
            leave: () => {},
            go: () => {},
            preferences: () => {},
            protect: () => {},
            invalidate: () => {},
          } as any),
        ),
      ),
      createElement(Profiler, { id: 'lc', onRender: () => { renderCounts.linkedChat++ } }, createElement(LinkedChat)),
      createElement(Profiler, { id: 'vm', onRender: () => { renderCounts.voiceMemo++ } }, createElement(VoiceMemo, { profile: 'otto' })),
      createElement(PullReadsHost),
    ),
  )

  for (const k of Object.keys(renderCounts)) renderCounts[k] = 0

  // Spy Array.prototype.reduce on rows during VerificationCode selector ticks
  let reduceCalls = 0
  const origReduce = Array.prototype.reduce
  Array.prototype.reduce = function (this: any[], ...args: any[]) {
    if (this === get().threads[key]?.rows) reduceCalls++
    return (origReduce as any).apply(this, args)
  }

  try {
    // 1. Stream 10 deltas (should NOT re-render Profile, SectionEditor, Activity, VoiceMemo, VerificationCode reduce)
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        emitStreamDelta(key, 'z')
      })
    }
    // 2. Unrelated pref change (collapsed sections) should NOT re-render ToolCalls, Settings(General), LinkedChat, VoiceMemo
    await act(async () => {
      useHQ.setState((s) => ({ prefs: { ...s.prefs, collapsed: ['Demo'] } }))
    })
    // 3. Unrelated usePresence update (browsers) should NOT re-render Activity(Problems)
    await act(async () => {
      usePresence.setState({ browsers: [{ id: 'b1', profile: 'ivy' } as any] })
    })
    // 4. Updating usePulls marks without changing revision should NOT re-render PullReadsHost
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        usePulls.setState((s) => ({
          marks: { ...s.marks, 'scope-a': { [`otto:${i}`]: { state: 'open' } as any } },
        }))
      })
    }
  } finally {
    Array.prototype.reduce = origReduce
    await m.unmount()
  }

  assert.equal(renderCounts.profile, 0, `Profile re-rendered ${renderCounts.profile} times`)
  assert.equal(renderCounts.sectionEditor, 0, `SectionEditor re-rendered ${renderCounts.sectionEditor} times`)
  assert.equal(renderCounts.activity, 0, `quick/Activity re-rendered ${renderCounts.activity} times`)
  assert.equal(renderCounts.toolCalls, 0, `ToolCalls re-rendered ${renderCounts.toolCalls} times on unrelated pref`)
  assert.equal(renderCounts.settings, 0, `Settings(General) re-rendered ${renderCounts.settings} times on unrelated pref`)
  assert.equal(renderCounts.linkedChat, 0, `LinkedChat re-rendered ${renderCounts.linkedChat} times on unrelated pref`)
  assert.equal(renderCounts.voiceMemo, 0, `VoiceMemo re-rendered ${renderCounts.voiceMemo} times on unrelated pref/stream`)
  assert.equal(renderCounts.pullReads, 0, `usePullReads re-rendered ${renderCounts.pullReads} times on marks-only update`)
  assert.equal(reduceCalls, 0, `VerificationCode ran rows.reduce ${reduceCalls} times on non-code streaming updates`)
})

// =========================================================================
// R-13 (ALLOCATIONS, FORMATTERS & FULL-ROW SCANS) TESTS
// =========================================================================

test('R-13: hoisted formatters/timeZones, ResultCards streaming stability, ClawPanelView O(1) map, UsageMeter memo', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')

  // 1. ChatNotices Intl.DateTimeFormat hoisted
  const actChunk = {
    id: 'activity:fmt',
    title: '2 updates',
    join: false,
    activity: [
      { id: 'a1', join: false, message: makeMsg('m1', 'assistant', 'Hi', { time: 1700000000000 }) },
    ],
  }
  seedStore({ key, bots: [bot] })
  resetCounters()
  const mNotice = await mount(createElement(ActivityGroup, { group: actChunk, chatKey: key }))
  for (let i = 0; i < 6; i++) {
    await mNotice.rerender(createElement(ActivityGroup, { group: { ...actChunk }, chatKey: key }))
  }
  await mNotice.unmount()
  assert.ok(
    counters.dateTimeFormat <= 1,
    `Expected hoisted Intl.DateTimeFormat (<=1 constructor call across 7 renders), got ${counters.dateTimeFormat}`,
  )

  // 2. Settings General Intl.supportedValuesOf hoisted
  resetCounters()
  const mGen = await mount(
    createElement(
      SettingsGateways,
      null,
      createElement(SettingsContent, {
        tab: 'General',
        bot,
        leave: () => {},
        go: () => {},
        preferences: () => {},
        protect: () => {},
        invalidate: () => {},
      } as any),
    ),
  )
  for (let i = 0; i < 5; i++) {
    await mGen.rerender(
      createElement(
        SettingsGateways,
        null,
        createElement(SettingsContent, {
          tab: 'General',
          bot: { ...bot },
          leave: () => {},
          go: () => {},
          preferences: () => {},
          protect: () => {},
          invalidate: () => {},
        } as any),
      ),
    )
  }
  await mGen.unmount()
  assert.ok(
    counters.supportedValuesOf <= 1,
    `Expected hoisted Intl.supportedValuesOf('timeZone') (<=1 call across 6 renders), got ${counters.supportedValuesOf}`,
  )

  // 3. ResultCards does not re-render on streaming message.delta
  const cardSource = makeMsg('row:1', 'tool', '{"ok":true}', { name: 'show_products', callId: 'c1' })
  const sampleCard = {
    kind: 'shopping' as const,
    title: 'Notebook',
    details: ['Paper'],
    data: { title: 'Notebook' },
  }
  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        rows: [cardSource, makeMsg('stream:1', 'assistant', 'Streaming', { pending: true })],
      },
    },
  })
  let resultCardRenders = 0
  const mCards = await mount(
    createElement(
      Profiler,
      { id: 'cards', onRender: () => { resultCardRenders++ } },
      createElement(ResultCards, { chatKey: key, source: cardSource, cards: [sampleCard as any] }),
    ),
  )
  resultCardRenders = 0
  for (let i = 0; i < 15; i++) {
    await act(async () => {
      emitStreamDelta(key, ' more')
    })
  }
  await mCards.unmount()
  assert.equal(
    resultCardRenders,
    0,
    `Expected 0 ResultCards re-renders during 15 streaming deltas, got ${resultCardRenders}`,
  )

  // 4. ClawPanelView uses O(1) botsById Map + memoized groups (no O(bots) bots.find/bots.filter inside called)
  const clawSrc = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/agent/ClawPanelView.tsx'),
    'utf8',
  )
  assert.equal(
    /bots\.filter\(\(b\)\s*=>\s*b\.name\s*===\s*name\)/.test(clawSrc),
    false,
    'Expected ClawPanelView to replace O(bots) bots.filter inside called() with O(1) Map lookup',
  )

  // 5. UsageMeter Allowances avoids JSON.stringify on every clock tick
  const limits = {
    slug: 'demo',
    name: 'Demo Provider',
    account: 'main',
    precision: 0,
    warn: 75,
    danger: 90,
    notes: [],
    shares: [],
    windows: [
      { label: '5-hour', left: 80, resetsAt: Date.now() + 3600_000 },
      { label: 'Weekly', left: 60, resetsAt: Date.now() + 86400_000 },
    ],
  } as any
  const accounts = usageAccounts([limits])
  const hostEl = doc.createElement('div')
  doc.body.appendChild(hostEl)
  const origStr = JSON.stringify
  let usageJsonCalls = 0
  const mUsage = await mount(
    createElement(PinnedUsageDialog, {
      id: 'usage-pop',
      host: hostEl,
      pinned: { triggerKey: 't1', sourceKey: 's1', button: null },
      accounts,
      source: limits,
      loading: false,
      reload: () => {},
      onClose: () => {},
      closeRef: { current: () => {} },
    }),
  )
  JSON.stringify = function (...args: any[]) {
    usageJsonCalls++
    return (origStr as any).apply(this, args)
  }
  try {
    for (let i = 0; i < 10; i++) {
      await mUsage.rerender(
        createElement(PinnedUsageDialog, {
          id: 'usage-pop',
          host: hostEl,
          pinned: { triggerKey: 't1', sourceKey: 's1', button: null },
          accounts,
          source: limits,
          loading: false,
          reload: () => {},
          onClose: () => {},
          closeRef: { current: () => {} },
        }),
      )
    }
  } finally {
    JSON.stringify = origStr
    await mUsage.unmount()
    hostEl.remove()
  }
  assert.equal(usageJsonCalls, 0, `Expected 0 JSON.stringify calls in UsageMeter across 10 re-renders, got ${usageJsonCalls}`)
  void UsageMeter
})

// =========================================================================
// R-14 (PdfPreview) TEST
// =========================================================================

test('R-14: PdfPreview rAF-coalesces scroll without getBoundingClientRect/querySelectorAll and debounces pinch-zoom canvas renders', async () => {
  let renderCalls = 0
  let cancelCalls = 0
  const pages = Array.from({ length: 12 }, (_, idx) => ({
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
      convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale],
    }),
    getAnnotations: async () => [],
    streamTextContent: () => ({}),
    getTextContent: async () => ({ items: [] }),
    cleanup() {},
    render: () => {
      renderCalls++
      let cancelled = false
      return {
        promise: new Promise<void>((resolve) => {
          setTimeout(() => {
            if (!cancelled) resolve()
          }, 0)
        }),
        cancel() {
          cancelled = true
          cancelCalls++
        },
      }
    },
    _idx: idx,
  }))
  g.__mockOpenPDF = () => ({
    promise: Promise.resolve({
      numPages: pages.length,
      getPage: async (n: number) => pages[n - 1],
      getDestination: async () => null,
      getPageIndex: async () => 0,
    }),
    destroy: async () => {},
  })

  intersectionObservers.length = 0
  resizeObservers.length = 0
  const m = await mount(createElement(PdfPreview, { data: 'mock-pdf', name: 'Sample.pdf' }))
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  // Trigger intersection for page 1 so canvas renders
  const pageEls = m.host.querySelectorAll('.pdf-page')
  for (const io of intersectionObservers) {
    if (pageEls[0] && io.targets.has(pageEls[0])) {
      await act(async () => {
        io.trigger(pageEls[0], true)
      })
    }
  }
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })

  // 1. Test 20 rapid scroll events in one frame: must NOT synchronously call querySelectorAll('.pdf-page') or getBoundingClientRect()
  const stage = m.host.querySelector('.pdf-stage')!
  stage.clientHeight = 600
  stage.scrollHeight = 10000
  resetCounters()
  for (let i = 0; i < 20; i++) {
    stage.scrollTop = i * 200
    await act(async () => {
      stage.dispatchEvent(new EventShim('scroll', { bubbles: false }))
    })
  }
  const syncQsaDuringScroll = counters.querySelectorAll
  const syncBcrDuringScroll = counters.getBoundingClientRect
  await act(async () => {
    flushRaf()
  })

  // 2. Test 20 rapid ctrl+wheel pinch events over ~20ms: canvas rasterization must coalesce to <= 2 instead of 20!
  // First return to page 1 so place(page) targets firstPageEl, then simulate CSS transform scaling in getBoundingClientRect()
  // to verify scroll anchor uses unscaled height (no 1/pinchRatio jump).
  stage.scrollTop = 0
  await act(async () => {
    stage.dispatchEvent(new EventShim('scroll', { bubbles: false }))
    flushRaf()
  })
  const firstPageEl = m.host.querySelector('.pdf-page')!
  const basePageHeight = parseFloat(firstPageEl.style.height) || 800
  firstPageEl.mockTop = -basePageHeight * 0.5 // scrolled halfway down page 1
  const origBcr = firstPageEl.getBoundingClientRect.bind(firstPageEl)
  firstPageEl.getBoundingClientRect = () => {
    const r = origBcr()
    const match = /scale\(([^)]+)\)/.exec(firstPageEl.style.transform || '')
    const factor = match ? Number(match[1]) : 1
    const h = (parseFloat(firstPageEl.style.height) || basePageHeight) * factor
    return { ...r, top: firstPageEl.mockTop, height: h, bottom: firstPageEl.mockTop + h }
  }
  stage.scrollTop = basePageHeight * 0.5
  const scrollBeforePinch = stage.scrollTop
  renderCalls = 0
  cancelCalls = 0
  for (let i = 0; i < 20; i++) {
    await act(async () => {
      stage.dispatchEvent(new EventShim('wheel', { ctrlKey: true, deltaY: -12, cancelable: true }))
    })
  }
  // Wait for debounce (e.g. 150ms) to settle
  await act(async () => {
    await new Promise((r) => setTimeout(r, 180))
  })
  const pinchRenderCalls = renderCalls
  const newPageHeight = parseFloat(firstPageEl.style.height) || basePageHeight
  const expectedScrollAfterPinch = scrollBeforePinch + firstPageEl.mockTop + 0.5 * newPageHeight
  const scrollDeltaError = Math.abs(stage.scrollTop - expectedScrollAfterPinch)

  await m.unmount()

  assert.equal(
    syncQsaDuringScroll,
    0,
    `Expected 0 synchronous querySelectorAll calls during 20 scroll events, got ${syncQsaDuringScroll}`,
  )
  assert.equal(
    syncBcrDuringScroll,
    0,
    `Expected 0 synchronous getBoundingClientRect calls during 20 scroll events, got ${syncBcrDuringScroll}`,
  )
  assert.ok(
    pinchRenderCalls <= 2,
    `Expected <= 2 debounced canvas renders after 20 rapid pinch-zoom wheel ticks, got ${pinchRenderCalls} (cancelled=${cancelCalls})`,
  )
  assert.ok(
    scrollDeltaError < 2,
    `Expected pinch-commit scroll anchor to use unscaled page height (error < 2px), got error=${scrollDeltaError.toFixed(1)}px`,
  )
})

// =========================================================================
// R-15 (hqFaceMotion) TEST
// =========================================================================

test('R-15: playHQFace uses 1 shared MutationObserver + 1 shared IntersectionObserver and skips getComputedStyle when offscreen/hidden', () => {
  resetCounters()
  mutationObservers.length = 0
  intersectionObservers.length = 0

  const stops: (() => void)[] = []
  const svgs: ElementShim[] = []

  // Build 10 faces each nested 8 levels deep
  for (let i = 0; i < 10; i++) {
    let parent = doc.body
    for (let d = 0; d < 8; d++) {
      const div = doc.createElement('div')
      parent.appendChild(div)
      parent = div
    }
    const svg = doc.createElement('svg')
    const body = doc.createElement('g')
    body.setAttribute('class', 'dh-body')
    const face = doc.createElement('g')
    face.setAttribute('class', 'dh-face')
    const eye = doc.createElement('rect')
    face.appendChild(eye)
    svg.appendChild(body)
    svg.appendChild(face)
    parent.appendChild(svg)
    svgs.push(svg)
    stops.push(playHQFace(svg as any, 'thinking', i + 1, 'hq'))
  }

  const moCreated = counters.mutationObserverCreated
  const moObserves = counters.mutationObserverObserve
  const ioCreated = counters.intersectionObserverCreated

  // All 10 faces are currently NOT visible (IntersectionObserver hasn't marked them intersecting).
  // Stopping them must NOT force getComputedStyle!
  resetCounters()
  for (const stop of stops) stop()
  const computedWhenOffscreen = counters.getComputedStyle

  // Clean up DOM
  for (const svg of svgs) {
    let top: any = svg
    while (top.parentNode && top.parentNode !== doc.body) top = top.parentNode
    top.remove()
  }

  assert.equal(moCreated, 1, `Expected 1 shared MutationObserver for 10 animated faces, got ${moCreated}`)
  assert.equal(moObserves, 1, `Expected 1 shared MutationObserver.observe call (not 10x ancestor chains), got ${moObserves}`)
  assert.equal(ioCreated, 1, `Expected 1 shared IntersectionObserver for 10 animated faces, got ${ioCreated}`)
  assert.equal(
    computedWhenOffscreen,
    0,
    `Expected 0 getComputedStyle calls when stopping 10 offscreen faces, got ${computedWhenOffscreen}`,
  )
})

// =========================================================================
// R-16 (themedFace.css) TEST
// =========================================================================

test('R-16: themedFace.css scopes will-change: transform strictly inside reduced-motion media query and excludes paused/inert/hidden faces', () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/components/themedFace.css'),
    'utf8',
  )
  const mediaIdx = css.indexOf('@media (prefers-reduced-motion: no-preference)')
  assert.ok(mediaIdx > 0, 'Expected prefers-reduced-motion media query in themedFace.css')

  const outsideMedia = css.slice(0, mediaIdx)
  assert.equal(
    outsideMedia.includes('will-change: transform'),
    false,
    'Expected NO unconditional will-change: transform outside @media (prefers-reduced-motion: no-preference)',
  )

  const insideMedia = css.slice(mediaIdx)
  assert.ok(
    insideMedia.includes('will-change: transform'),
    'Expected scoped will-change: transform inside @media (prefers-reduced-motion: no-preference)',
  )
  assert.ok(
    insideMedia.includes(':not([data-paused])') && insideMedia.includes('[data-window-hidden]'),
    'Expected will-change: transform to exclude [data-paused] and [data-window-hidden] faces',
  )
  assert.ok(
    insideMedia.includes('[data-blink]'),
    'Expected will-change: transform to also cover active [data-blink] faces',
  )
})

// =========================================================================
// EXTRA CHECKS: Main App() thread isolation & MarkdownBody zero-useHQ
// =========================================================================

test('R-5a-app: main.tsx App() does not subscribe directly to conversationFrame(s.threads[s.key])', () => {
  const mainSrc = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/main.tsx'),
    'utf8',
  )
  const appStart = mainSrc.indexOf('function App()')
  const appBody = mainSrc.slice(appStart, mainSrc.indexOf('bindWindowVisibility()', appStart))
  const directThreadFrameSub = /useHQ\(\(s\)\s*=>\s*conversationFrame\(s\.threads\[s\.key\]\)\)/.test(appBody)
  assert.equal(
    directThreadFrameSub,
    false,
    'Expected App() in main.tsx NOT to subscribe directly to conversationFrame(s.threads[s.key])',
  )
})

test('R-5d-bubble: settled Bubble and MarkdownBody inside ChatPane add 0 per-bubble useHQ selector scans on streaming deltas', async () => {
  const key = keyFor('otto')
  const bot = makeBot('otto', 'Otto')
  const settled = Array.from({ length: 20 }, (_, i) =>
    makeMsg(`row:${i + 1}`, 'assistant', `Hello **world** ${i}`, { time: 1700000000000 + i * 1000 }),
  )
  const streaming = makeMsg('stream:1', 'assistant', 'Live', { pending: true, run: 'r-live', time: 1700000090000 })
  const favList = [makeMsg('fav:1', 'assistant', 'Starred')]
  let favScanCalls = 0
  const origSome = favList.some.bind(favList)
  ;(favList as any).some = (fn: any) => {
    favScanCalls++
    return origSome(fn)
  }

  seedStore({
    key,
    bots: [bot],
    threads: {
      [key]: {
        ...emptyThread('otto'),
        sid: 's-otto',
        loading: false,
        running: true,
        streamId: 'stream:1',
        turn: { id: 'r-live', since: Date.now() },
        rows: [...settled, streaming],
      },
    },
  })
  const shelf = storeMod.libraryKey(get())
  useHQ.setState((s) => ({
    prefs: { ...s.prefs, favorites: { ...s.prefs.favorites, [shelf]: favList } },
  }))

  function Host() {
    const t = useHQ((s) => s.threads[key])
    return createElement(ChatPane, { bot, t, showInfo: false, covered: false })
  }

  const m = await mount(createElement(Host))
  favScanCalls = 0
  for (let i = 0; i < 15; i++) {
    await act(async () => {
      emitStreamDelta(key, ' more')
    })
  }
  await m.unmount()

  assert.equal(
    favScanCalls,
    0,
    `Expected 0 per-bubble favorites.some() useHQ selector scans across 15 streaming deltas on 20 bubbles, got ${favScanCalls}`,
  )
  void chunks
  void MarkdownBody
})
