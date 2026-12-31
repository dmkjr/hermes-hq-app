import { request as plain } from 'node:http'
import { request as secure } from 'node:https'
import { Readable } from 'node:stream'

/**
 * A `fetch` that waits as long as its signal lets it. Node's own gives up after five minutes without a first byte, and a
 * large model on this computer can take longer to load. It follows no redirect and takes text bodies only.
 */
export const patientFetch: typeof fetch = (input, init = {}) =>
  new Promise((resolve, reject) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const call = (url.protocol === 'https:' ? secure : plain)(url, {
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers)),
      // A kept connection can be closed by the server just as it is used again.
      agent: false,
      ...(init.signal ? { signal: init.signal } : {}),
    })
    call.on('error', reject)
    call.on('response', (answer) => {
      const status = answer.statusCode ?? 502
      const headers = new Headers()
      for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined) headers.set(name, String(value))
      if (status >= 300 && status < 400) {
        answer.destroy()
        return reject(new TypeError('unexpected redirect'))
      }
      const empty = status === 204 || status === 205
      if (empty) answer.resume()
      resolve(new Response(empty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>), { status, headers }))
    })
    call.end(typeof init.body === 'string' ? init.body : undefined)
  })
