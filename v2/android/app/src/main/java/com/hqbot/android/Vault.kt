package com.hqbot.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun digest(value: String) = MessageDigest.getInstance("SHA-256")
    .digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

internal interface LocalStore {
    fun read(key: String): JSONObject?
    fun write(key: String, data: JSONObject)
    fun remove(key: String)
    fun hasAttachmentPart(key: String): Boolean = readBinary(key) != null
    fun readBinary(key: String): ByteArray? =
        read(key)?.getString("bytes")?.let { java.util.Base64.getDecoder().decode(it) }
    fun writeBinary(key: String, data: ByteArray) {
        write(key, obj("bytes" to java.util.Base64.getEncoder().encodeToString(data)))
    }
    fun removeHistory(account: String, legacy: Collection<String> = emptyList())
    fun removeAccount(account: String)
}

/** Never store a token, prompt, draft, host name or file name in cleartext preferences.
 * Independent atomic records allow large histories to be evicted without touching account keys.
 */
internal class Vault(context: Context) : LocalStore {
    private val root = File(context.noBackupFilesDir, "hq")
    private val secret: SecretKey by lazy {
        val alias = "hq.local.v1"
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey(alias, null) as? SecretKey) ?: KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore"
        ).apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    private fun folder(account: String) = File(root, digest(account))
    private fun record(name: String): AtomicFile {
        val base = folder(name.substringBefore('/'))
        val store = if (name.substringAfter('/', "").startsWith("history/")) File(base, "recent") else base
        return AtomicFile(File(store, digest(name)))
    }

    @Synchronized override fun removeHistory(account: String, legacy: Collection<String>) {
        require(account.isNotBlank() && '/' !in account)
        val base = folder(account)
        check(File(base, "recent").deleteRecursively())
        legacy.forEach { AtomicFile(File(base, digest("$account/history/$it"))).delete() }
    }

    override fun read(key: String) = readBinary(key)?.let { JSONObject(it.toString(Charsets.UTF_8)) }
    /** Check for missing chunks without decrypting a potentially large attachment in the composer. */
    @Synchronized override fun hasAttachmentPart(key: String): Boolean = try {
        record(key).openRead().use { it.channel.size() > 28L }
    } catch (_: FileNotFoundException) { false }

    @Synchronized override fun readBinary(key: String): ByteArray? {
        val bytes = try { record(key).readFully() } catch (_: FileNotFoundException) {
            if (!key.substringAfter('/', "").startsWith("history/")) return null
            try { AtomicFile(File(folder(key.substringBefore('/')), digest(key))).readFully() }
            catch (_: FileNotFoundException) { return null }
        }
        require(bytes.size >= 28)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(key.toByteArray())
        return cipher.doFinal(bytes, 12, bytes.size - 12)
    }

    override fun write(key: String, data: JSONObject) = writeBinary(key, data.toString().toByteArray())
    @Synchronized override fun writeBinary(key: String, data: ByteArray) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secret)
        cipher.updateAAD(key.toByteArray())
        val encrypted = cipher.doFinal(data)
        check(cipher.iv.size == 12)
        val target = record(key)
        val stream = target.startWrite()
        try {
            stream.write(cipher.iv)
            stream.write(encrypted)
            target.finishWrite(stream)
        } catch (e: Exception) {
            target.failWrite(stream)
            throw e
        }
    }
    @Synchronized override fun remove(key: String) {
        record(key).delete()
        if (key.substringAfter('/', "").startsWith("history/"))
            AtomicFile(File(folder(key.substringBefore('/')), digest(key))).delete()
    }
    @Synchronized override fun removeAccount(account: String) {
        require(account != "directory" && '/' !in account && account.isNotBlank())
        File(root, digest(account)).deleteRecursively()
    }
}

/** Coalesces redundant pending writes per key on the ordered store dispatcher while building JSON
 * off the main thread and honoring explicit delete / account-removal barriers. */
internal class CoalescedStoreWriter(
    private val scope: CoroutineScope,
    private val disk: LocalStore,
    private val onError: (String, Exception) -> Unit = { _, _ -> },
) {
    private class Entry(var build: () -> JSONObject?, var cancelled: Boolean = false)

    private val lock = Any()
    private val pending = LinkedHashMap<String, Entry>()

    fun enqueue(key: String, build: () -> JSONObject?) {
        val launched = synchronized(lock) {
            val existing = pending[key]
            if (existing != null) {
                existing.build = build
                null
            } else {
                Entry(build).also { pending[key] = it }
            }
        }
        if (launched != null) {
            scope.launch { drain(key, launched) }
        }
    }

    /** Cancel any pending queued write for [key] before a direct full-overwrite write on `storeDispatcher`. */
    fun drop(key: String) {
        synchronized(lock) {
            pending.remove(key)?.cancelled = true
        }
    }

    /** Stop coalescing future writes into an existing queued write before a direct read-modify-write on `storeDispatcher`. */
    fun barrier(key: String) {
        synchronized(lock) {
            pending.remove(key)
        }
    }

    fun dropPrefix(prefix: String) {
        synchronized(lock) {
            val it = pending.entries.iterator()
            while (it.hasNext()) {
                val entry = it.next()
                if (entry.key.startsWith(prefix)) {
                    entry.value.cancelled = true
                    it.remove()
                }
            }
        }
    }

    private fun drain(key: String, entry: Entry) {
        val build = synchronized(lock) {
            if (entry.cancelled) return
            if (pending[key] === entry) pending.remove(key)
            entry.build
        }
        try {
            disk.saveChatRecord(key, build())
        } catch (e: Exception) {
            onError(key, e)
        }
    }
}
