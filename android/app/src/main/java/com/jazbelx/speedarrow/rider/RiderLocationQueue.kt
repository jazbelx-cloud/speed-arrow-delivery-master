package com.jazbelx.speedarrow.rider

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Private, bounded retry queue for location samples.
 * Data stays in the app's private SharedPreferences and is never exported.
 */
internal class RiderLocationQueue(context: Context) {
    private val prefs = context.getSharedPreferences("rider_location_queue", Context.MODE_PRIVATE)

    @Synchronized
    fun add(point: JSONObject) {
        val items = readAll()
        items.put(point.put("queued_at", System.currentTimeMillis()))
        while (items.length() > MAX_ITEMS) items.remove(0)
        prefs.edit().putString(KEY, items.toString()).apply()
    }

    @Synchronized
    fun peekBatch(limit: Int = BATCH_SIZE): List<JSONObject> {
        val items = readAll()
        return (0 until minOf(items.length(), limit)).mapNotNull { index ->
            items.optJSONObject(index)?.let { JSONObject(it.toString()) }
        }
    }

    @Synchronized
    fun removeFirst(expectedQueuedAt: Long): Boolean {
        val items = readAll()
        if (items.length() == 0) return false
        val first = items.optJSONObject(0) ?: return false
        if (first.optLong("queued_at") != expectedQueuedAt) return false
        items.remove(0)
        prefs.edit().putString(KEY, items.toString()).apply()
        return true
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY).apply()
    }

    @Synchronized
    fun size(): Int = readAll().length()

    private fun readAll(): JSONArray = try {
        JSONArray(prefs.getString(KEY, "[]") ?: "[]")
    } catch (_: Exception) {
        JSONArray()
    }

    private companion object {
        const val KEY = "pending_samples"
        const val MAX_ITEMS = 100
        const val BATCH_SIZE = 20
    }
}
