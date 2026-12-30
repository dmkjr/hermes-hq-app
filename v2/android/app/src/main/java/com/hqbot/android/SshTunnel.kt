package com.hqbot.android

import com.jcraft.jsch.ChannelDirectTCPIP
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Protocol
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.util.OpenSSHPrivateKeyUtil
import org.bouncycastle.crypto.util.OpenSSHPublicKeyUtil
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.SocketFactory

internal const val SSH_VIRTUAL_HOST = "hq-ssh.invalid"
private val localEndpoint = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))

/** The virtual URL is never sent to DNS. A private OkHttp pool opens SSH channels directly, without a listener. */
internal data class SshTarget(val host: String, val port: Int, val user: String, val dashboard: Int) {
    val label get() = (if (':' in host) "[$host]" else host) + if (port == 22) "" else ":$port"
    val address get() = "ssh://$user@$label/$dashboard"
    val base get() = "http://" + SSH_VIRTUAL_HOST + if (dashboard == 80) "" else ":$dashboard"
    fun json() = obj("host" to host, "port" to port, "user" to user, "dashboard" to dashboard)
    companion object {
        fun parse(data: JSONObject) = checked(data.text("host"), data.optInt("port"), data.text("user"), data.optInt("dashboard"))
        fun checked(raw: String, port: Int, login: String, dashboard: Int): SshTarget {
            val host = raw.trim().removeSurrounding("[", "]").lowercase()
            val user = login.trim()
            if (host.length !in 1..253 || host == SSH_VIRTUAL_HOST || host.startsWith("-") ||
                (if (':' in host) !host.matches(Regex("[0-9a-f:]{2,45}")) ||
                    runCatching { InetAddress.getByName(host) }.getOrNull() !is java.net.Inet6Address
                else host.split('.').any { it.length !in 1..63 || !it.matches(Regex("[a-z0-9][a-z0-9_-]*")) || it.endsWith("-") }))
                throw GatewayError("Enter a computer name or IP address, without a URL or port.")
            if (port !in 1..65535 || dashboard !in 1..65535 || dashboard == port)
                throw GatewayError("Enter different, valid SSH and dashboard ports.")
            if (!user.matches(Regex("[A-Za-z0-9_][A-Za-z0-9._-]{0,127}")))
                throw GatewayError("Enter the SSH account name from your computer.")
            return SshTarget(host, port, user, dashboard)
        }
    }
}

internal class DeviceKey private constructor(val publicLine: String, val pem: String) {
    companion object {
        fun generate(): DeviceKey {
            val privateKey = Ed25519PrivateKeyParameters(SecureRandom())
            val publicKey = Base64.getEncoder().encodeToString(OpenSSHPublicKeyUtil.encodePublicKey(privateKey.generatePublicKey()))
            val encoded = OpenSSHPrivateKeyUtil.encodePrivateKey(privateKey)
            val block = try { Base64.getEncoder().encodeToString(encoded).chunked(70).joinToString("\n") }
                finally { encoded.fill(0) }
            return DeviceKey("ssh-ed25519 $publicKey HQ-Android",
                "-----BEGIN OPENSSH PRIVATE KEY-----\n$block\n-----END OPENSSH PRIVATE KEY-----\n") // leak-check: ok — PEM template for the key generated above.
        }
    }
}

internal fun sshFingerprint(key: ByteArray) =
    "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(key))

/** An unknown key fails before authentication. A later connection must match the fingerprint reviewed by the user. */
private class PinnedHost(private val expected: String, defaults: HostKeyRepository) : HostKeyRepository by defaults {
    var observed = ""
        private set
    override fun check(host: String, key: ByteArray): Int {
        observed = sshFingerprint(key)
        return if (expected.isNotEmpty() && observed == expected) HostKeyRepository.OK else HostKeyRepository.NOT_INCLUDED
    }
}

private fun Session.configure(preferred: String) {
    setConfig("StrictHostKeyChecking", "yes")
    setConfig("PreferredAuthentications", preferred)
    setConfig("MaxAuthTries", "1")
    setConfig("compression.s2c", "none")
    setConfig("compression.c2s", "none")
    serverAliveInterval = 25_000
    serverAliveCountMax = 3
    setDaemonThread(true)
}

internal suspend fun inspectSshHost(target: SshTarget): String = withContext(Dispatchers.IO) {
    val ssh = JSch()
    val check = PinnedHost("", ssh.hostKeyRepository)
    ssh.hostKeyRepository = check
    val session = ssh.getSession(target.user, target.host, target.port)
    try {
        session.configure("none")
        session.connect(12_000)
    } catch (_: Exception) {
        if (check.observed.isBlank()) throw GatewayError("Couldn’t reach SSH on this computer. Check its address and port.")
    } finally { session.disconnect() }
    check.observed.takeIf { it.isNotBlank() } ?: throw GatewayError("This computer didn’t present a host key.")
}

internal class SshSignIn(
    val target: SshTarget, val fingerprint: String, private val key: String, private val password: String
) {
    init {
        if (!fingerprint.matches(Regex("""SHA256:[A-Za-z0-9+/]{43}""")) ||
            key.isBlank() == password.isEmpty() || key.length > 64_000 || password.length > 8192)
            throw GatewayError("Review the computer’s host key and use one SSH sign-in method.")
    }
    fun json(): JSONObject = target.json().put("pin", fingerprint).put("identity", key).put("loginPassword", password)

    fun open(): Session {
        val ssh = JSch()
        val check = PinnedHost(fingerprint, ssh.hostKeyRepository)
        ssh.hostKeyRepository = check
        val session = ssh.getSession(target.user, target.host, target.port)
        try {
            if (key.isNotBlank()) {
                val bytes = key.toByteArray()
                try { ssh.addIdentity("HQ on Android", bytes, null, null) } finally { bytes.fill(0) }
                session.configure("publickey")
            } else {
                session.setPassword(password.toByteArray())
                session.configure("password")
            }
            session.connect(20_000)
            return session
        } catch (_: Exception) {
            session.disconnect()
            if (check.observed != "" && check.observed != fingerprint)
                throw GatewayError("The computer’s host key changed. Check it with the owner before signing in again.", 401)
            if (check.observed == fingerprint)
                throw GatewayError("SSH didn’t accept this sign-in. Check the username and authorized key or password.", 401)
            throw GatewayError("Couldn’t open the SSH connection. Check that the computer is reachable.")
        } finally { runCatching { ssh.removeAllIdentity() } }
    }
    companion object {
        fun parse(data: JSONObject) = SshSignIn(SshTarget.parse(data), data.text("pin"), data.optString("identity"), data.optString("loginPassword"))
    }
}

internal class SshTunnel(private val signIn: SshSignIn) : SocketFactory(), Closeable {
    val target = signIn.target
    private val retired = AtomicBoolean(false)
    @Volatile private var link: Session? = null
    val client: OkHttpClient = networkClient.newBuilder()
        .proxy(Proxy.NO_PROXY)
        .connectionPool(ConnectionPool(0, 1, java.util.concurrent.TimeUnit.SECONDS)).dispatcher(Dispatcher())
        .protocols(listOf(Protocol.HTTP_1_1))
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                if (hostname != SSH_VIRTUAL_HOST) throw UnknownHostException("Invalid SSH destination")
                return listOf(localEndpoint)
            }
        })
        .socketFactory(this)
        .addInterceptor { call ->
            val request = call.request()
            if (retired.get() || request.url.host != SSH_VIRTUAL_HOST ||
                request.url.port != target.dashboard || request.url.scheme != "http")
                throw IOException("The saved gateway changed.")
            call.proceed(request.newBuilder().header("Host", "127.0.0.1:" + target.dashboard).build())
        }.build()

    @Synchronized private fun session(): Session {
        if (retired.get()) throw IOException("Gateway closed.")
        link?.takeIf { it.isConnected }?.let { return it }
        val current = signIn.open()
        link = current
        if (retired.get()) {
            current.disconnect()
            throw IOException("Gateway closed.")
        }
        return current
    }
    private fun channel(timeout: Int): ChannelDirectTCPIP = loopback(session(), target.dashboard, timeout)

    private fun loopback(open: Session, port: Int, timeout: Int): ChannelDirectTCPIP {
        val channel = try { open.openChannel("direct-tcpip") as ChannelDirectTCPIP }
            catch (_: Exception) { throw GatewayError("Couldn’t open the dashboard through SSH.") }
        channel.setHost("127.0.0.1")
        channel.setPort(port)
        channel.setOrgIPAddress("127.0.0.1")
        channel.setOrgPort(0)
        try { channel.connect(timeout.coerceIn(1_000, 20_000)) }
        catch (_: Exception) {
            channel.disconnect()
            throw GatewayError("SSH connected. Check that Hermes is running on the selected dashboard port and forwarding is allowed.")
        }
        return channel
    }
    /** A reviewed development site can only use this already authenticated session. No listener,
     * default routing, credential reuse, dashboard access or reconnect from a preview request. */
    fun development(port: Int): DevelopmentReader {
        require(port in 1024..65535 && port != target.dashboard && port != target.port)
        val original = link?.takeIf { it.isConnected && !retired.get() } ?: throw IOException("Reconnect to this gateway.")
        fun active() = !retired.get() && link === original && original.isConnected
        val sockets = object : SocketFactory() {
            override fun createSocket(): Socket = DashboardSocket(port) { timeout ->
                if (!active()) throw SocketException("The preview session ended.")
                val channel = loopback(original, port, timeout)
                if (!active()) {
                    channel.disconnect()
                    throw SocketException("The preview session ended.")
                }
                channel
            }
            override fun createSocket(host: String, port: Int): Socket = throw SocketException("Unsupported preview address.")
            override fun createSocket(host: String, port: Int, local: InetAddress, localPort: Int) = createSocket(host, port)
            override fun createSocket(host: InetAddress, port: Int) = createSocket("", port)
            override fun createSocket(host: InetAddress, port: Int, local: InetAddress, localPort: Int) = createSocket("", port)
        }
        val isolated = networkClient.newBuilder().proxy(Proxy.NO_PROXY).dns(client.dns).socketFactory(sockets)
            .connectionPool(ConnectionPool(0, 1, java.util.concurrent.TimeUnit.SECONDS))
            .protocols(listOf(Protocol.HTTP_1_1)).dispatcher(Dispatcher())
            .callTimeout(12, java.util.concurrent.TimeUnit.SECONDS).build()
        return DevelopmentReader(port, isolated, ::active)
    }

    override fun createSocket(): Socket = DashboardSocket(target.dashboard, ::channel)
    override fun createSocket(host: String, port: Int): Socket = throw SocketException("Only HQ’s dashboard channel is available.")
    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int) = createSocket(host, port)
    override fun createSocket(host: InetAddress, port: Int) = createSocket("", port)
    override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int) = createSocket("", port)
    override fun close() {
        if (!retired.compareAndSet(false, true)) return
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
        link?.disconnect()
        link = null
    }
}

/** OkHttp talks exclusively to the stream for the chosen dashboard. It cannot dial a fallback address. */
private class DashboardSocket(
    private val portNumber: Int, private val open: (Int) -> ChannelDirectTCPIP
) : Socket() {
    @Volatile private var pipe: ChannelDirectTCPIP? = null
    private val done = AtomicBoolean(false)
    private var source: InputStream? = null
    private var sink: OutputStream? = null
    private var readMillis = 0
    override fun connect(endpoint: SocketAddress) = connect(endpoint, 15_000)
    override fun connect(endpoint: SocketAddress, timeout: Int) {
        if (done.get() || pipe != null || endpoint !is InetSocketAddress ||
            endpoint.address != localEndpoint || endpoint.port != portNumber) throw SocketException("Invalid SSH target.")
        val channel = open(timeout)
        pipe = channel
        try {
            if (done.get()) throw SocketException("Closed")
            source = channel.inputStream
            sink = channel.outputStream
        } catch (failure: Exception) {
            channel.disconnect()
            throw SocketException("Couldn’t open the dashboard streams.")
        }
    }
    override fun getInputStream() = source ?: throw SocketException("Not connected.")
    override fun getOutputStream() = sink ?: throw SocketException("Not connected.")
    override fun setSoTimeout(timeout: Int) { readMillis = timeout }
    override fun getSoTimeout() = readMillis
    override fun isConnected() = !done.get() && pipe?.isConnected == true
    override fun isClosed() = done.get() || pipe?.isClosed == true
    override fun isInputShutdown() = isClosed
    override fun isOutputShutdown() = isClosed
    override fun getPort() = portNumber
    override fun getInetAddress(): InetAddress = localEndpoint
    override fun getRemoteSocketAddress(): SocketAddress = InetSocketAddress(localEndpoint, portNumber)
    override fun close() {
        if (!done.compareAndSet(false, true)) return
        pipe?.disconnect()
        runCatching { source?.close() }
        super.close()
    }
}
