package com.hqbot.android.groups

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.InvalidKeyException
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** Device only. No drafts, member bindings, prompt signatures or read marks enter ui_meta.
 * Demo never constructs this storage. No file or alias includes a room or account name. */
internal class GroupFiles(context: Context, account: String) : GroupStorage {
    private val accountId = account
    private val accountHash = sha(account)
    private val root = File(context.noBackupFilesDir, "hq-groups/$accountHash")
    private val alias = "hq.groups.v1.$accountHash"

    fun forget() = synchronized(fileLock) {
        check(!root.exists() || root.deleteRecursively())
        keyCache.remove(alias)
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(alias)) store.deleteEntry(alias)
        localWriteVersions.keys.removeAll { it.startsWith("$accountHash:") }
        com.hqbot.android.invalidateGatewayRooms(accountId)
    }

    private fun key(fresh: Boolean = false): SecretKey {
        if (!fresh) keyCache[alias]?.let { return it }
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let {
            keyCache[alias] = it
            return it
        }
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec)
            generateKey()
        }.also { keyCache[alias] = it }
    }

    private fun decrypt(bytes: ByteArray, id: String, freshKey: Boolean): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(freshKey), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(id.toByteArray())
        return cipher.doFinal(bytes, 12, bytes.size - 12)
    }

    private fun encrypt(plain: ByteArray, id: String, freshKey: Boolean): Pair<ByteArray, ByteArray> {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(freshKey))
        cipher.updateAAD(id.toByteArray())
        val payload = cipher.doFinal(plain)
        return cipher.iv to payload
    }

    override suspend fun read(id: String): RoomBook? = withContext(Dispatchers.IO) {
        synchronized(fileLock) {
            val file = AtomicFile(File(root, sha(id)))
            val bytes = try {
                file.readFully()
            } catch (_: java.io.FileNotFoundException) {
                if (file.baseFile.exists()) refuse(STORAGE_ERROR)
                return@synchronized null
            }
            requireGroup(bytes.size > 28, STORAGE_ERROR)
            val data = try {
                decrypt(bytes, id, freshKey = false)
            } catch (_: InvalidKeyException) {
                keyCache.remove(alias)
                decrypt(bytes, id, freshKey = true)
            }
            RoomBook.read(JSONObject(String(data, Charsets.UTF_8)))
        }
    }

    override suspend fun write(id: String, value: RoomBook) {
        withContext(Dispatchers.IO) {
            synchronized(fileLock) {
                requireGroup(root.isDirectory || root.mkdirs(), STORAGE_ERROR)
                val plain = value.stored().toString().toByteArray()
                val (iv, payload) = try {
                    encrypt(plain, id, freshKey = false)
                } catch (_: InvalidKeyException) {
                    keyCache.remove(alias)
                    encrypt(plain, id, freshKey = true)
                }
                requireGroup(iv.size == 12, STORAGE_ERROR)
                val file = AtomicFile(File(root, sha(id)))
                val output = file.startWrite()
                try {
                    output.write(iv)
                    output.write(payload)
                    file.finishWrite(output)
                } catch (e: Exception) {
                    file.failWrite(output)
                    throw e
                }
                localWriteVersions.computeIfAbsent("$accountHash:$id") { AtomicLong(0L) }.incrementAndGet()
            }
            com.hqbot.android.invalidateGatewayRooms(accountId)
        }
    }

    companion object {
        private val fileLock = Any()
        private val keyCache = HashMap<String, SecretKey>()
        private val localWriteVersions = ConcurrentHashMap<String, AtomicLong>()

        internal fun writeVersion(account: String, id: String): Long =
            localWriteVersions["${sha(account)}:$id"]?.get() ?: 0L
    }
}

internal const val STORAGE_ERROR = "HQ couldn’t open the protected group history on this device. Refresh before sending."
