package com.hqbot.android.work

import java.time.Duration
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class BoardFactoryTest {
    private val now = Instant.ofEpochSecond(1_800_000_000)
    private val day = 86_400L
    private fun ago(seconds: Long) = now.epochSecond - seconds
    private fun card(id: String, status: String, vararg more: Pair<String, Any?>): JSONObject =
        obj("id" to id, "status" to status, "assignee" to "ivy").apply { more.forEach { (key, value) -> put(key, value) } }
    private fun ids(rows: List<JSONObject>?) = rows.orEmpty().map { it.id }

    @Test fun everyCardHasOnePlaceAndOnlyPeoplesCardsNeedYou() {
        val cards = listOf(card("idea", "triage"), card("later", "todo"), card("timed", "scheduled"),
            card("next", "ready"), card("active", "running"), card("proof", "review"),
            card("ask", "blocked", "block_kind" to "needs_input"), card("unsaid", "blocked"),
            card("waits", "blocked", "block_kind" to "dependency"), card("retry", "blocked", "block_kind" to "transient"),
            card("nobody", "ready", "assignee" to ""), card("new", "some_new_stage"))
        val factory = FactoryBoard(cards, true, now)
        assertEquals(listOf("ask", "unsaid", "nobody", "new"), ids(factory.groups["needs_you"]))
        assertEquals(listOf("idea", "later", "timed", "waits"), ids(factory.groups["find"]))
        assertEquals(listOf("active", "next", "retry"), ids(factory.groups["build"]))
        assertEquals(listOf("proof"), ids(factory.groups["check"]))
        assertEquals(cards.size, factory.groups.values.sumOf { it.size })
        assertEquals(1, factory.working)
        assertEquals("build", factoryStage(card("nobody", "ready", "assignee" to ""), false))
    }

    @Test fun finishedWorkCoversSevenDaysAndNeverGuessesATime() {
        val factory = FactoryBoard(listOf(
            card("old", "done", "created_at" to ago(9 * day), "completed_at" to ago(8 * day)),
            card("slow", "done", "created_at" to ago(3 * day), "completed_at" to ago(day)),
            card("quick", "done", "created_at" to ago(4 * 3600), "completed_at" to ago(2 * 3600)),
            card("unknown", "done")), false, now)
        assertEquals(listOf("quick", "slow"), ids(factory.groups["ship"]))
        assertEquals(listOf(2, 1, 2), listOf(factory.finished, factory.before, factory.earlier))
        assertEquals(Duration.ofHours(25), factory.pace)
        assertNull(FactoryBoard(listOf(card("unknown", "done")), false, now).pace)
    }

    @Test fun aCardShowsAQuietWorkerFailuresAndItsPullRequestWithoutClaimingAMerge() {
        fun said(status: String, vararg more: Pair<String, Any?>) = factoryLines(card("a", status, *more), false, now).map { it.text }
        val pull = "completion_contract" to "https://github.com/sample/print/pull/42"
        assertEquals(listOf("Running 1 hr"), said("running", "started_at" to ago(3600), "last_heartbeat_at" to ago(60)))
        assertEquals(listOf("Running 1 hr", "No activity for 20 min", "Last 2 runs failed"),
            said("running", "started_at" to ago(3600), "last_heartbeat_at" to ago(1200), "consecutive_failures" to 2))
        val limit = "last_failure_error" to "pid 7 exited rate-limited (quota wall) — requeued without counting a failure"
        assertEquals(listOf("Model credits or limit reached"), said("ready", limit))
        assertEquals(listOf("Running"), said("running", limit))
        assertEquals(listOf("Pull request #42"), said("review", pull))
        assertEquals(listOf("Pull request #42 · Checks passed"), said("done", pull, "last_heartbeat_at" to ago(day)))
        for (other in listOf("local-only", "sample/print", "https://example.com/sample/print/pull/42",
            "https://github.com/sample/print/pull/42/files", JSONObject.NULL))
            assertEquals(emptyList<String>(), said("review", "completion_contract" to other))
    }
}
