import WS from 'ws'
import { noteUploadChunkProgress } from '../vendor/hermes/json-rpc-channel'
import type { GatewayConnection } from '../vendor/hermes/node/gateway-client'
import type { SentBytes } from './stagedUpload'

// A photo is part of a gateway request, so it can only travel over the socket. One that is worth a count goes in
// pieces, each sent when the connection has taken the one before. The gateway receives the same single message.
const piece = 64 * 1024
export const measuredFrom = 256 * 1024
const tail = 64
const watched = new Set<{ end: string; progress: SentBytes }>()

/** Counts the next request that ends with this payload. Call the result when the request is over. */
export function countSend(payload: string, progress: SentBytes) {
  if (payload.length < measuredFrom) return () => {}
  const row = { end: payload.slice(-tail), progress }
  watched.add(row)
  return () => {
    watched.delete(row)
  }
}
const watcher = (data: unknown) => {
  if (!watched.size || typeof data !== 'string' || data.length < measuredFrom) return
  const end = data.slice(-4096)
  return [...watched].find((row) => end.includes(row.end))
}

const URGENT_FRAME_RE = /"method"\s*:\s*"(?:gateway\.ping|session\.interrupt|approval\.respond|clarify\.respond|prompt\.submit|session\.steer|session\.redirect)"/
const isUrgentFrame = (data: unknown) => typeof data === 'string' && data.length < 16_384 && URGENT_FRAME_RE.test(data)
const isPingFrame = (data: unknown) => typeof data === 'string' && data.length < 512 && /"method"\s*:\s*"gateway\.ping"/.test(data)

type Send = Parameters<WS['send']>
export class MeasuredSocket extends WS {
  private pieces?: Send[]
  private urgentPieces?: Send[]
  private _lastChunkAt = 0

  get isDraining() {
    return this.pieces !== undefined
  }

  get lastChunkAt() {
    return this._lastChunkAt
  }

  override send(...args: unknown[]) {
    const [data] = args
    // No other data frame may come between the fragments of one message (RFC 6455).
    if (this.pieces) {
      if (isUrgentFrame(data)) {
        ;(this.urgentPieces ??= []).push(args as Send)
        // RFC 6455 §5.4 permits control ping frames inside a fragmented message to verify peer liveness.
        if (isPingFrame(data) && this.readyState === WS.OPEN) {
          try {
            super.ping()
          } catch {
            // Ignore control-ping races on closing sockets.
          }
        }
      } else {
        this.pieces.push(args as Send)
      }
      return
    }
    const row = this.readyState === WS.OPEN ? watcher(data) : undefined
    if (!row) return super.send(...(args as Send))
    const text = data as string
    const frameTail = text.slice(-tail)
    const body = Buffer.from(text)
    const waiting: Send[] = (this.pieces = [])
    this.urgentPieces = undefined
    this._lastChunkAt = Date.now()
    noteUploadChunkProgress(frameTail)
    const onPong = () => {
      this._lastChunkAt = Date.now()
      noteUploadChunkProgress(frameTail)
    }
    this.on('pong', onPong)
    let at = 0
    const next = (error?: Error | null) => {
      if (at && !error) {
        this._lastChunkAt = Date.now()
        noteUploadChunkProgress(frameTail)
        row.progress(at, body.length)
      }
      if (error || at >= body.length || this.readyState !== WS.OPEN) {
        this.off('pong', onPong)
        const urgent = this.urgentPieces
        this.pieces = undefined
        this.urgentPieces = undefined
        const done = args.findLast((arg) => typeof arg === 'function') as
          ((error?: Error) => void) | undefined
        done?.(error ?? (at < body.length ? Error('The connection closed.') : undefined))
        if (urgent) for (const message of urgent) this.send(...message)
        for (const message of waiting) this.send(...message)
        return
      }
      const part = body.subarray(at, at + piece)
      at += part.length
      super.send(part, { binary: false, compress: false, fin: at >= body.length }, next)
    }
    next()
  }
}

const builtIn = globalThis.WebSocket
/** A gateway on another computer gets a socket that can count. One with a socket of its own keeps it, and so does a
 * process whose WebSocket was replaced. */
export function countedConnection(grant: GatewayConnection): GatewayConnection {
  return grant.dashboardSocket || globalThis.WebSocket !== builtIn
    ? grant
    : {
        ...grant,
        dashboardSocket: () => {
          const socket = new MeasuredSocket(grant.url, grant.protocols, {
            followRedirects: false,
            handshakeTimeout: 20_000,
          })
          // The client listens for the first error only. A later one must not end the app.
          socket.on('error', () => {})
          return socket as unknown as WebSocket
        },
      }
}
