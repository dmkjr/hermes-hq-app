package com.hqbot.android

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.hqbot.android.work.PlanSnapshot
import com.hqbot.android.work.TASKS
import com.hqbot.android.work.checked
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*

/** Hermes's own event, and the push add-on's (0.9.110+): the shared list changed on some device or by a Bot. */
internal val TASKS_CHANGED = setOf("tasks.changed", "plugin.hermes-hq-push.tasks.changed")
private const val REMINDER_ALARM = "com.hqbot.android.CHECK_TASKS"
private fun storage(owner: String) = "$owner/task-reminders"

/** At most one wakeup for a gateway, containing only an opaque random ticket.
 * Both connected refreshes and a cold alarm must obtain the current list before notifying. */
internal class TaskReminders(private val context: Context, private val store: LocalStore) {
    private val alarms get() = context.getSystemService(AlarmManager::class.java)
    private val manager get() = context.getSystemService(NotificationManager::class.java)

    private fun intent(batch: ReminderBatch, create: Boolean): PendingIntent? {
        val intent = Intent(context, TaskReminderReceiver::class.java).setAction(REMINDER_ALARM)
            .setData(Uri.parse("hq-local://deadline/" + batch.ticket))
        val flags = if (create) PendingIntent.FLAG_UPDATE_CURRENT else PendingIntent.FLAG_NO_CREATE
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or flags)
    }

    private fun unschedule(batch: ReminderBatch?) {
        if (batch != null) intent(batch, false)?.let { alarms.cancel(it); it.cancel() }
    }

    private fun schedule(batch: ReminderBatch, earliest: Long = timeNow()) {
        val at = batch.next(ZoneId.systemDefault()) ?: return
        val alarm = intent(batch, true) ?: return
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, maxOf(at, earliest), alarm)
    }

    private fun cancel(target: AlertTarget) = manager.cancel(target.accountKey, target.systemId)
    fun remove(owner: String) {
        val batch = ReminderBatch.restore(store.read(storage(owner)))
        TaskReminderReceiver.cancelWake(batch?.ticket)
        unschedule(batch)
        store.remove(storage(owner))
        store.dismissAlerts(owner) { it.kind == AlertKind.TASK }.forEach(::cancel)
    }

    /** Only the serial local storage dispatcher calls this. Retiring or replacing a ticket and
     * committing the one-time notification routes cannot interleave with an account change. */
    fun sync(owner: String, plan: PlanSnapshot, ticket: String? = null, now: Long = timeNow()): Long? {
        val prefs = store.read("$owner/prefs") ?: return null
        val key = storage(owner)
        val previous = ReminderBatch.restore(store.read(key))
        if (ticket != null && previous?.ticket != ticket) return null
        if (!prefs.taskRemindersEnabled() || !manager.areNotificationsEnabled() || !plan.enabled) {
            remove(owner)
            return null
        }
        val zone = ZoneId.systemDefault()
        val decisions = TaskReminderPlan.create(plan, previous, now, zone)
        store.dismissAlerts(owner, now, decisions::withdraw).forEach(::cancel)
        for (due in decisions.ring) {
            val row = plan.task(due.source.task) ?: continue
            val ref = ThreadRef("default", due.source.task, row.text("title").ifBlank { "Tasks" })
            val event = AlertSignal(AlertKind.TASK, due.identity, proof = due.time.toString(), deadline = due.time + 86400_000L)
            val target = store.claimAlert(owner, ref, event, now, ::cancel) ?: continue
            showAlert(context, ref, target, prefs.optBoolean("previews"))
        }
        val next = decisions.upcoming
        if (previous != next) {
            unschedule(previous)
            if (next == null) store.remove(key) else store.write(key, next.json())
        }
        if (next != null && (previous != next || ticket != null || intent(next, false) == null)) schedule(next, now)
        return next?.next(zone)
    }

    private fun accounts() = store.read("directory")?.rows("accounts").orEmpty()
        .mapNotNull { runCatching { Account.parse(it) }.getOrNull() }.filter { it.engine == Engine.HERMES }

    /** Reboot and timezone changes only re-arm existing opt-ins. They never open a network session. */
    fun rearm() {
        for (owner in accounts()) {
            val batch = ReminderBatch.restore(store.read(storage(owner.key))) ?: continue
            if (store.read(owner.key + "/prefs")?.taskRemindersEnabled() == true && manager.areNotificationsEnabled()) schedule(batch)
            else remove(owner.key)
        }
    }

    private fun owner(ticket: String) = accounts().singleOrNull {
        store.read(storage(it.key))?.text("ticket") == ticket &&
            store.read(it.key + "/prefs")?.taskRemindersEnabled() == true
    }

    private fun retry(account: Account, ticket: String) {
        val batch = ReminderBatch.restore(store.read(storage(account.key))) ?: return
        if (batch.ticket != ticket || owner(ticket) != account) return
        val now = timeNow()
        val zone = ZoneId.systemDefault()
        val waiting = batch.pending.filter { (it.at(zone) ?: 0) >= now - 3600_000L }
        if (waiting.isEmpty()) {
            unschedule(batch)
            store.remove(storage(account.key))
        } else {
            val next = batch.copy(pending = waiting)
            store.write(storage(account.key), next.json())
            schedule(next, now + 300_000L)
        }
    }

    /** A suspended app can check the saved HTTPS gateway once. Never rotate a sign-in, create
     * a tunnel or connect an unrelated gateway in response to a clock event. */
    suspend fun wake(ticket: String) {
        val (account, login) = withContext(storeDispatcher) {
            val current = owner(ticket) ?: return@withContext null
            if (!manager.areNotificationsEnabled()) { remove(current.key); return@withContext null }
            current to (store.read(current.key + "/login") ?: return@withContext null)
        } ?: return
        val fresh = runCatching {
            check(!login.has("ssh") && gatewayAddress(account.base) == account.base)
            val expires = login.optLong("expires")
            check(expires <= 0 || expires > timeNow() / 1000 + 90)
            val client = networkClient.newBuilder().callTimeout(5, TimeUnit.SECONDS).build()
            val auth = login.copyObject().apply { remove("refresh") }
            val source = GatewayHttp(account.base, auth, client) { /* Never persist a rotated session from a wakeup. */ }
            try {
                val data = source.request(TASKS, profile = "default").checked()
                PlanSnapshot(data)
            } finally { source.retire() }
        }.getOrNull()
        withContext(storeDispatcher) {
            if (owner(ticket) != account) return@withContext
            if (fresh == null || !sameJson(store.read(account.key + "/login"), login)) retry(account, ticket)
            else sync(account.key, fresh, ticket)
        }
    }
}

class TaskReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val clock = intent.action in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED)
        val ticket = if (intent.action == REMINDER_ALARM) intent.data?.takeIf {
            it.scheme == "hq-local" && it.host == "deadline" && it.pathSegments.size == 1
        }?.lastPathSegment?.takeIf { it.matches(Regex("[0-9a-f-]{36}")) } else null
        if (!clock && ticket == null) return
        val pending = goAsync()
        val app = context.applicationContext
        val key = ticket ?: "rearm"
        val scope = activeScope()
        activeJobs.remove(key)?.cancel()
        val job = scope.launch {
            try {
                withTimeoutOrNull(9_000L) {
                    val reminders = TaskReminders(app, Vault(app))
                    if (ticket != null) reminders.wake(ticket) else withContext(storeDispatcher) { reminders.rearm() }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) { /* A connected refresh will reconcile the list. */ }
            finally {
                activeJobs.remove(key, coroutineContext[Job])
                pending.finish()
            }
        }
        activeJobs[key] = job
    }

    companion object {
        private val scopeLock = Any()
        private var wakeScope: CoroutineScope? = null
        private val activeJobs = ConcurrentHashMap<String, Job>()

        private fun activeScope(): CoroutineScope = synchronized(scopeLock) {
            val current = wakeScope
            if (current != null && current.isActive) current
            else CoroutineScope(SupervisorJob() + Dispatchers.IO).also { wakeScope = it }
        }

        internal fun cancelWake(ticket: String?) {
            if (ticket != null) activeJobs.remove(ticket)?.cancel()
        }

        internal fun cancelAll() {
            val scope = synchronized(scopeLock) {
                wakeScope.also { wakeScope = null }
            }
            activeJobs.values.forEach { it.cancel() }
            activeJobs.clear()
            scope?.cancel()
        }
    }
}
