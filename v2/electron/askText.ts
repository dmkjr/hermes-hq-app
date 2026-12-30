import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { PartitionPool } from './tileWindow'

const askPool = new PartitionPool('ask-')

const origin = 'hq-plugin://ask'
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const send = (body: string, type: string) =>
  new Response(body, {
    headers: {
      'Content-Type': type + '; charset=utf-8',
      'Content-Security-Policy': policy,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
const script = `const form = document.querySelector('form'), input = document.querySelector('#answer')
input.select()
const answer = (value) => fetch('/answer', { method: 'POST', body: JSON.stringify({ value, stop: !!document.querySelector('[type=checkbox]')?.checked }) })
form.addEventListener('submit', (e) => { e.preventDefault(); void answer(input.value) })
document.querySelector('[type=button]').addEventListener('click', () => void answer(null))
addEventListener('keydown', (e) => { if (e.key === 'Escape') void answer(null) })`
const styles = `body{margin:0;padding:20px;background:var(--pane);color:var(--text);font:var(--type-body)/1.45 var(--font);-webkit-user-select:none}
h1{margin:0 0 6px;font-size:var(--type-heading);font-weight:550}
label{display:block;max-height:96px;overflow:auto;color:var(--muted);font-size:var(--type-control);white-space:pre-wrap;overflow-wrap:anywhere}
p{display:flex;align-items:center;gap:var(--gap-compact);margin:0 0 14px}p label{color:inherit}
input[type=checkbox]{margin:0}
#answer{box-sizing:border-box;width:100%;margin:12px 0 16px;padding:8px 10px;border:1px solid var(--line);border-radius:var(--radius-field);background:var(--soft);color:inherit;font:inherit}
div{display:flex;justify-content:flex-end;gap:var(--gap-compact)}
button{min-height:var(--action-height);padding:0 16px;border:1px solid var(--line);border-radius:var(--radius-pill);background:var(--soft);color:inherit;font:inherit;font-size:var(--type-control)}
button[type=submit]{border-color:transparent;background:var(--primary);color:var(--inverse)}
:is(button,input):focus-visible{outline:2px solid var(--blue);outline-offset:1px}`

/** The system has no text question. This one is its own window with its own storage, so the page that asked can't reach it. */
export async function askText(
  parent: BrowserWindow,
  q: {
    title: string
    message: string
    value: string
    cancel: string
    ok: string
    more?: string
    dark: boolean
    css: string
  },
): Promise<{ value: string | null; stop: boolean }> {
  const tokens = await readFile(join(__dirname, 'dashboard-tokens.css'), 'utf8')
  if (parent.isDestroyed()) return { value: null, stop: false }
  const { session: own, release } = await askPool.acquire()
  if (parent.isDestroyed()) {
    release()
    return { value: null, stop: false }
  }
  own.setPermissionRequestHandler((_c, _p, done) => done(false))
  own.setPermissionCheckHandler(() => false)
  const w = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    title: q.title,
    width: 420,
    height: q.more ? 238 : 206,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: q.dark ? '#121212' : '#ffffff',
    webPreferences: {
      session: own,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: false,
      devTools: false,
      disableDialogs: true,
      spellcheck: false,
    },
  })
  return new Promise((resolve) => {
    let result: string | null = null,
      stop = false
    own.protocol.handle('hq-plugin', async (r) => {
      const { host, pathname } = new URL(r.url)
      if (host !== 'ask') return new Response(null, { status: 403 })
      if (pathname === '/tokens.css') return send(tokens, 'text/css')
      if (pathname === '/ask.js') return send(script, 'text/javascript')
      if (pathname === '/answer' && r.method === 'POST') {
        const { value, stop: enough } = (await r.json().catch(() => ({}))) as {
          value?: unknown
          stop?: unknown
        }
        stop = enough === true
        result = typeof value === 'string' ? value.slice(0, 10_000) : null
        setImmediate(() => {
          if (!w.isDestroyed()) w.close()
        })
        return new Response(null, { status: 204 })
      }
      return send(
        `<!doctype html><html lang="en" data-theme="${q.dark ? 'dark' : 'light'}"><head><meta charset="utf-8"><title>${escape(q.title)}</title>
<link rel="stylesheet" href="/tokens.css"><style>${q.css}${styles}</style><script defer src="/ask.js"></script></head>
<body><form><h1>${escape(q.title)}</h1><label for="answer">${escape(q.message)}</label><input id="answer" autofocus value="${escape(q.value)}">
${q.more ? `<p><input type="checkbox" id="more"> <label for="more">${escape(q.more)}</label></p>` : ''}
<div><button type="button">${escape(q.cancel)}</button><button type="submit">${escape(q.ok)}</button></div></form></body></html>`,
        'text/html',
      )
    })
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    const gone = () => {
      if (!w.isDestroyed()) w.destroy()
    }
    parent.once('closed', gone)
    w.once('closed', () => {
      parent.removeListener('closed', gone)
      own.protocol.unhandle('hq-plugin')
      release()
      resolve({ value: result, stop })
    })
    w.loadURL(origin + '/').then(() => {
      if (!w.isDestroyed()) w.show()
    }, gone)
  })
}
