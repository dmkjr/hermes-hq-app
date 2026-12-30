package com.hqbot.android

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.io.Closeable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

internal data class GatewayEvent(val name: String, val session: String, val payload: JSONObject,
                                 val sequence: Long = 0, val rpcId: Any? = null, val replayed: Boolean = false,
                                 val sampleWork: List<com.hqbot.android.offers.ReplyOffer> = emptyList(),
                                 val sampleDecision: com.hqbot.android.communications.CommunicationSample? = null)

private val envelopeFields = arrayOf(
    "execution_generation", "authority_epoch", "replay_epoch",
    "admission_id", "subscription_id", "input_id", "run_id"
)

/** Authority epochs and admission IDs live in the event envelope on current gateways. */
internal fun gatewayFrame(params: JSONObject): GatewayEvent? {
    val name = params.text("type")
    if (name.isBlank()) return null
    val rawPayload = params.optJSONObject("payload")
    val sid = params.text("session_id").ifEmpty { rawPayload?.text("session_id").orEmpty() }
    if (rawPayload != null && rawPayload.text("session_id").let { it.isNotEmpty() && it != sid }) return null
    val data = rawPayload?.shallowCopyObject() ?: JSONObject()
    for (field in envelopeFields) {
        if (params.isNull(field)) continue
        if (!data.isNull(field) && data.text(field) != params.text(field)) return null
        data.put(field, params.get(field))
    }
    return GatewayEvent(name, sid, data, params.optLong("seq"),
        replayed = params.optBoolean("replayed") || data.optBoolean("replayed"))
}

/** A ticket and request table belong to exactly one socket. A later connection cannot
 * answer a server request, acknowledge an input or resolve a coroutine from this one.
 */
internal class HermesSocket(
    private val http: GatewayHttp,
    val profile: String,
    private val emit: (GatewayEvent) -> Unit,
    private val disconnected: (String) -> Unit
) : WebSocketListener(), Closeable {
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private val pending = ConcurrentHashMap<Long, CompletableDeferred<JSONObject>>()
    private val counter = AtomicLong(1)
    @Volatile private var canDecline = false
    private val ready = CompletableDeferred<JSONObject>()
    private val stopped = AtomicBoolean(false)
    @Volatile private var socket: WebSocket? = null
    @Volatile var hello = JSONObject()
        private set
    @Volatile var contract = JSONObject()
        private set
    val authority get() = hello.optBoolean("session_authority")

    suspend fun connect() {
        val request = http.socketRequest(profile)
        if (stopped.get()) throw GatewayError("The gateway changed.")
        socket = http.client.newWebSocket(request, this)
        if (stopped.get()) socket?.cancel()
        try {
            hello = withTimeout(20_000) { ready.await() }
            if (hello.optBoolean("heartbeat")) scope.launch {
                while (isActive) {
                    delay(20_000)
                    try { rpc("gateway.ping", JSONObject(), 15_000) }
                    catch (error: Exception) {
                        if (isActive && (error as? GatewayError)?.code != -32601) end("Connection interrupted.")
                        break
                    }
                }
            }
            if (authority) {
                try { contract = rpc("runtime.describe", JSONObject(), 10_000) }
                catch (error: GatewayError) { if (error.code !in listOf(-32601, 4000, 4004)) throw error }
            }
        } catch (e: Exception) {
            close()
            throw e
        }
    }

    override fun onOpen(webSocket: WebSocket, response: Response) {
        if (stopped.get()) { webSocket.cancel(); return }
        webSocket.send(obj("jsonrpc" to "2.0", "method" to "client.capabilities", "id" to 1,
            "params" to obj("server_requests" to true)).toString())
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) = onMessage(webSocket, bytes.utf8())
    override fun onMessage(webSocket: WebSocket, text: String) {
        if (stopped.get()) return
        if (text.length > 16 * 1024 * 1024) return end("The gateway sent too much data.")
        val envelope = try { JSONObject(text) } catch (_: Exception) { return }
        val method = envelope.text("method")
        val params = envelope.child("params")
        when {
            method == "event" -> {
                val name = params.text("type")
                val payload = params.child("payload")
                if (name == "gateway.ready") ready.complete(payload)
                else gatewayFrame(params)?.let(emit)
            }
            method.isNotBlank() && !envelope.isNull("id") -> {
                val rpcId = envelope.get("id")
                val kind = method.removeSuffix(".request")
                if (method in setOf("preview.read", "preview.act") && params.text("session_id").isNotBlank() &&
                    (rpcId is String || rpcId is Number) && text.length <= 32_768) {
                    emit(GatewayEvent(method, params.text("session_id"), params, rpcId = rpcId))
                } else if (kind in setOf("approval", "clarify", "secret", "sudo") && params.text("session_id").isNotEmpty()) {
                    emit(GatewayEvent("$kind.request", params.text("session_id"), params, rpcId = rpcId))
                } else {
                    webSocket.send(obj("jsonrpc" to "2.0", "id" to rpcId, "error" to
                        obj("code" to -32601, "message" to "Unsupported request")).toString())
                }
            }
            method.isEmpty() -> {
                if (envelope.optLong("id", -1) == 1L) {
                    canDecline = envelope.child("result").opt("declines_not_shown") == true
                    return
                }
                val response = pending.remove(envelope.optLong("id", -1)) ?: return
                if (envelope.has("error") && !envelope.isNull("error"))
                    response.completeExceptionally(statusError(envelope.child("error").optInt("code")))
                else response.complete(envelope.optJSONObject("result") ?: obj("items" to envelope.opt("result")))
            }
        }
    }

    suspend fun rpc(method: String, params: JSONObject, timeout: Long = 30_000): JSONObject {
        if (stopped.get() || !ready.isCompleted) throw GatewayError("Reconnect to the gateway first.")
        val requestId = counter.incrementAndGet()
        val reply = CompletableDeferred<JSONObject>()
        pending[requestId] = reply
        try {
            val data = scopedParams(profile, method, params)
            if (http.readOnly && !GatewayReads.permits(method, data)) readOnlyError()
            val frame = obj("jsonrpc" to "2.0", "id" to requestId, "method" to method, "params" to data)
            if (stopped.get() || socket?.send(frame.toString()) != true)
                throw GatewayError("The connection closed. Review the chat before trying again.")
            return withTimeout(timeout) { reply.await() }
        } finally {
            pending.remove(requestId)
        }
    }

    fun respondToPage(requestId: Any, result: JSONObject?) {
        if (stopped.get()) return
        if (result != null && !http.readOnly) respond(requestId, result)
        else if (canDecline) socket?.send(obj("jsonrpc" to "2.0", "id" to requestId, "error" to
            obj("code" to 4404, "message" to "This window is not showing the session.")).toString())
    }

    fun respond(requestId: Any, result: JSONObject) {
        if (http.readOnly) readOnlyError()
        if (stopped.get() || socket?.send(obj("jsonrpc" to "2.0", "id" to requestId, "result" to result).toString()) != true)
            throw GatewayError("Reconnect and review the request again.")
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = end(t.notice())
    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = end("The gateway closed the connection.")
    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = end("The gateway closed the connection.")
    private fun end(reason: String, deliberate: Boolean = false) {
        if (!stopped.compareAndSet(false, true)) return
        scope.cancel()
        if (deliberate) socket?.close(1000, "Leaving") else socket?.cancel()
        val error = GatewayError(reason)
        val started = ready.isCompleted
        ready.completeExceptionally(error)
        pending.values.forEach { it.completeExceptionally(error) }
        pending.clear()
        if (started && !deliberate) disconnected(reason)
    }
    override fun close() = end("The connection changed.", true)
}

internal fun scopedParams(profile: String, method: String, params: JSONObject): JSONObject {
    if (profile == "default" || method.substringBefore('.') in setOf("runtime", "client", "gateway", "profiles", "groups") ||
        method in setOf("reload.mcp", "learning.frames", "learning.edit", "learning.delete", "learning.detail", "prompt.cancel", "prompt.receipt",
            "session.mutate", "prompt.recheck_detached_hold", "prompt.resolve_unknown", "plugins.list", "ping", "model.save_key", "model.disconnect")) return params
    if (params.has("profile") && params.text("profile") != profile) throw GatewayError("The selected Bot changed.")
    return params.shallowCopyObject().put("profile", profile)
}
