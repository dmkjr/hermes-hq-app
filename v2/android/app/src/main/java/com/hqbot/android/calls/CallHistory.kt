package com.hqbot.android.calls

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.nio.charset.StandardCharsets.UTF_8
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal data class CallRecord(
    val id: String,
    val time: Long,
    val seconds: Long,
    val turns: Int,
    val replies: Int,
    val interrupted: Boolean,
    val lines: List<CallLine>
) {
    val outcome: String get() = when {
        interrupted -> "Interrupted"
        replies < turns -> "Check Chat for a reply"
        turns == 0 -> "Ended without messages"
        else -> "Ended"
    }

    companion object {
        fun from(turn: CallTurn, time: Long, seconds: Long, interrupted: Boolean) = CallRecord(
            UUID.randomUUID().toString(), time, seconds.coerceAtLeast(0), turn.sent, turn.replies, interrupted,
            if (!turn.options.keepTranscript) emptyList() else turn.lines.takeLast(
                (turn.sent + turn.replies - turn.transcriptStart).coerceIn(0, 50)
            ).map {
                val text = if (containsPrivateText(it.text)) "Private text omitted" else it.text
                it.copy(text = if (text.length <= 1600) text else text.take(1599).trimEnd { c -> c.isHighSurrogate() } + "…")
            }
        )
    }
}

internal fun durationLabel(seconds: Long): String {
    val value = seconds.coerceAtLeast(0)
    val hours = if (value < 3600) "" else (value / 3600).toString() + ":"
    return hours + (value / 60 % 60).toString().padStart(if (hours.isEmpty()) 1 else 2, '0') +
        ":" + (value % 60).toString().padStart(2, '0')
}

// The per-chat file name contains no account, profile or conversation text. Bind the same
// identifiers to the ciphertext so a file cannot be reopened in a different conversation.
internal fun CallOwner.historyKey(): ByteArray {
    val identity = JSONArray().put(account).put(profile).put(session).put(demo).toString()
    return MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(UTF_8))
}

internal fun historyBytes(records: List<CallRecord>): ByteArray {
    val array = JSONArray()
    var budget = 200_000
    records.distinctBy { it.id }.take(50).forEach { record ->
        val lines = JSONArray()
        if (record.lines.sumOf { it.text.length } <= budget) record.lines.forEach {
            budget -= it.text.length
            lines.put(JSONArray().put(it.mine).put(it.text))
        }
        array.put(JSONObject().put("id", record.id).put("time", record.time).put("seconds", record.seconds)
            .put("turns", record.turns).put("replies", record.replies).put("interrupted", record.interrupted)
            .put("lines", lines))
    }
    return array.toString().toByteArray(UTF_8)
}

internal fun historyRecords(bytes: ByteArray): List<CallRecord> {
    val array = JSONArray(String(bytes, UTF_8))
    require(array.length() <= 50)
    return List(array.length()) { index ->
        val item = array.getJSONObject(index)
        val lines = item.getJSONArray("lines")
        require(lines.length() <= 50)
        CallRecord(item.getString("id"), item.getLong("time"), item.getLong("seconds"),
            item.getInt("turns"), item.getInt("replies"), item.getBoolean("interrupted"),
            List(lines.length()) { i ->
                val line = lines.getJSONArray(i)
                CallLine(line.getBoolean(0), line.getString(1))
            })
    }
}

internal fun protectHistory(data: ByteArray, key: SecretKey, owner: CallOwner): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    cipher.updateAAD(owner.historyKey())
    require(cipher.iv.size == 12)
    return cipher.iv + cipher.doFinal(data)
}

internal fun readHistory(data: ByteArray, key: SecretKey, owner: CallOwner): ByteArray {
    require(data.size in 28..2_000_000)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, data, 0, 12))
    cipher.updateAAD(owner.historyKey())
    return cipher.doFinal(data, 12, data.size - 12)
}

/** Only bounded, encrypted summaries and optional text. No recordings, pending sends or
 * approvals. Serialize the final write with re-opening history after the screen closes. */
internal class CallHistory(context: Context, private val owner: CallOwner) {
    private val app = context.applicationContext

    private fun file(): AtomicFile {
        val name = owner.historyKey().joinToString("") { "%02x".format(it) }
        return AtomicFile(File(accountDir(app, owner.account), name))
    }

    private fun secret(fresh: Boolean = false): SecretKey = synchronized(keyLock) {
        val alias = HISTORY_KEY_ALIAS
        if (!fresh) keyCache[alias]?.let { return it }
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let {
            keyCache[alias] = it
            return it
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        generator.generateKey().also { keyCache[alias] = it }
    }

    private fun load(): List<CallRecord> {
        if (owner.demo) return demo[owner].orEmpty()
        val target = file()
        val data = try {
            target.openRead().use { input ->
                require(input.channel.size() in 28..2_000_000)
                input.readBytes()
            }
        } catch (_: java.io.FileNotFoundException) {
            return emptyList()
        }
        val plain = try {
            readHistory(data, secret(fresh = false), owner)
        } catch (_: InvalidKeyException) {
            synchronized(keyLock) { keyCache.remove(HISTORY_KEY_ALIAS) }
            readHistory(data, secret(fresh = true), owner)
        }
        return historyRecords(plain)
    }

    private fun save(items: List<CallRecord>) {
        if (owner.demo) {
            demo[owner] = items.take(50)
            return
        }
        val target = file()
        if (items.isEmpty()) {
            target.delete()
            check(!target.baseFile.exists())
            return
        }
        val encoded = historyBytes(items)
        val data = try {
            protectHistory(encoded, secret(fresh = false), owner)
        } catch (_: InvalidKeyException) {
            synchronized(keyLock) { keyCache.remove(HISTORY_KEY_ALIAS) }
            protectHistory(encoded, secret(fresh = true), owner)
        }
        val stream = target.startWrite()
        try {
            stream.write(data)
            target.finishWrite(stream)
        } catch (error: Exception) {
            target.failWrite(stream)
            throw error
        }
    }

    fun ended(record: CallRecord) {
        // The call page is disposed immediately by onClose. Scoped per account so sign-out/forget cancels queued writes.
        val accountScope = scopeFor(owner.account)
        accountScope.launch {
            try {
                save(listOf(record) + load())
                failed.remove(owner)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                failed.add(owner) // Fail closed. No plaintext fallback.
            }
        }
    }

    suspend fun records(): Pair<List<CallRecord>, Boolean> = withContext(serial) {
        load() to (owner in failed)
    }

    suspend fun remove(id: String?): List<CallRecord> = withContext(serial) {
        val remaining = if (id == null) emptyList() else load().filterNot { it.id == id }
        save(remaining)
        if (id == null) failed.remove(owner)
        remaining
    }

    internal companion object {
        private const val HISTORY_KEY_ALIAS = "com.hqbot.android.calls.history.v1"
        private val serial = Dispatchers.IO.limitedParallelism(1)
        private val keyLock = Any()
        private val keyCache = HashMap<String, SecretKey>()
        private val scopeLock = Any()
        private val accountScopes = HashMap<String, CoroutineScope>()
        private val failed = mutableSetOf<CallOwner>()
        private val demo = mutableMapOf<CallOwner, List<CallRecord>>()

        private fun scopeFor(account: String): CoroutineScope = synchronized(scopeLock) {
            accountScopes.getOrPut(account) { CoroutineScope(SupervisorJob() + serial) }
        }

        internal fun cancelAccount(account: String) {
            val active = synchronized(scopeLock) { accountScopes.remove(account) }
            active?.cancel()
        }

        private fun accountDir(app: Context, account: String): File {
            val folder = MessageDigest.getInstance("SHA-256").digest(account.toByteArray(UTF_8))
                .joinToString("") { "%02x".format(it) }
            return File(app.noBackupFilesDir, "call-history-v1/$folder")
        }

        suspend fun forget(app: Context, account: String) {
            cancelAccount(account)
            withContext(serial) {
                failed.removeAll { it.account == account }
                demo.keys.removeAll { it.account == account }
                val folder = accountDir(app, account)
                check(!folder.exists() || folder.deleteRecursively())
            }
        }
    }
}
