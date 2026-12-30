package com.hqbot.android

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.IOException
import java.net.URLEncoder
import java.util.UUID

/** Each instance is bound to one gateway and Bot. Switching either retires the old API. */
interface HqApi {
    val accountId: String
    val profile: String
    val profiles: List<String>
    val demo: Boolean
    val readOnly: Boolean get() = false
    suspend fun request(path: String, method: String = "GET", body: JSONObject? = null, profile: String = this.profile): JSONObject
    suspend fun rpc(method: String, params: JSONObject = JSONObject()): JSONObject
    suspend fun download(path: String, profile: String = this.profile): ByteArray
    suspend fun downloadBounded(path: String, profile: String, limit: Int): ByteArray =
        download(path, profile).also { if (it.size > limit) throw DownloadTooLarge() }
    suspend fun upload(path: String, name: String, bytes: ByteArray, profile: String = this.profile): JSONObject
}

internal class DownloadTooLarge : IOException("The selected file is too large.")

internal fun obj(vararg fields: Pair<String, Any?>): JSONObject = JSONObject().apply {
    fields.forEach { (key, value) -> if (value != null) put(key, value) }
}
internal fun JSONObject.text(vararg keys: String): String =
    keys.firstNotNullOfOrNull { key -> if (isNull(key)) null else optString(key).trim().ifEmpty { null } }.orEmpty()
internal fun JSONObject.child(key: String) = optJSONObject(key) ?: JSONObject()
internal fun JSONObject.rows(key: String): List<JSONObject> = optJSONArray(key)?.objects().orEmpty()
internal fun JSONArray.objects() = (0 until length()).mapNotNull(::optJSONObject)
internal fun JSONArray.strings() = (0 until length()).mapNotNull { opt(it) as? String }
internal fun JSONObject.namesOf(key: String) = optJSONArray(key)?.strings().orEmpty()
internal fun JSONObject.copyObject() = JSONObject(toString())
internal fun JSONObject.shallowCopyObject(): JSONObject {
    val out = JSONObject()
    val keys = keys()
    while (keys.hasNext()) {
        val key = keys.next()
        out.put(key, opt(key))
    }
    return out
}
internal fun id() = UUID.randomUUID().toString()
internal fun encode(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
internal fun parseObject(raw: String): JSONObject = try {
    when (val element = JSONTokener(raw).nextValue()) {
        is JSONObject -> element
        is JSONArray -> obj("items" to element)
        else -> throw GatewayError()
    }
} catch (_: Exception) { throw GatewayError("The gateway returned an unreadable response.") }

class GatewayError(message: String = "The gateway couldn’t complete this request.", val code: Int = 0,
    val maintenanceRefused: Boolean = false, val accessAddress: String? = null) : IOException(message)
internal fun Throwable.notice(): String = when (this) {
    is GatewayError, is com.hqbot.android.claw.ClawException -> message.orEmpty()
    is java.net.SocketTimeoutException, is kotlinx.coroutines.TimeoutCancellationException -> "The gateway took too long to respond. Try again."
    is javax.net.ssl.SSLException -> "The certificate could not be verified. Check the gateway address."
    else -> "Couldn’t reach the gateway. Check the connection and try again."
}
internal fun statusError(code: Int) = GatewayError(when (code) {
    400, 422 -> "The gateway rejected this request. Check the fields and try again."
    401 -> "This sign-in expired. Sign in to the gateway again."
    403 -> "This account cannot access that service."
    404, 405, -32601 -> "This gateway doesn’t offer that feature."
    407 -> "Your network needs a proxy sign-in. Connect to the network and try again."
    409, 412 -> "This item changed. Refresh and review before saving."
    413 -> "This file is too large for this gateway."
    429 -> "Too many requests. Wait a moment and try again."
    4001, 4007 -> "This chat is unavailable. Reopen it from Sessions."
    4064 -> "This Bot has changed. Refresh the Bot list."
    -32602, 4000 -> "This gateway doesn’t support the requested options."
    in 300..399 -> "The gateway redirected the request. Check the address and sign-in settings."
    else -> "The gateway couldn’t complete this request."
}, code)
