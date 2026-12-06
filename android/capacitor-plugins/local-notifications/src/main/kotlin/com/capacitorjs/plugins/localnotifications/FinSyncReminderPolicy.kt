package com.capacitorjs.plugins.localnotifications

import android.content.Context
import org.json.JSONObject
import kotlin.math.abs

internal object FinSyncReminderPolicy {
    private const val PAYMENT_OWNER = "finsync.payment-reminder.v3"
    private const val ALERT_OWNER = "finsync.alert.v3"

    fun isManaged(extra: Any?): Boolean {
        val owner = (extra as? JSONObject)?.optString("owner")
        return owner == PAYMENT_OWNER || owner == ALERT_OWNER
    }

    fun isPayment(extra: Any?): Boolean = (extra as? JSONObject)?.optString("owner") == PAYMENT_OWNER

    fun isLegacy(notification: LocalNotification): Boolean {
        val extra = notification.extra as? JSONObject ?: return false
        val title = notification.title ?: return false
        val id = notification.id ?: return false
        val type = extra.optString("type")
        val action = extra.optString("actionType")
        if (id == 1001) return type == "daily_expense" && action == "add_expense" && title.startsWith("Daily Expense Check-in")
        if (id == 1002) return type == "portfolio_daily" && action == "view_portfolio" && title.startsWith("FinSync Portfolio Morning Brief")
        if (id == 1003) return type == "portfolio_weekly" && action == "view_portfolio" && title.startsWith("FinSync Weekly Portfolio Wrap")
        val entityId = extra.opt("id") as? String ?: return false
        fun matches(prefix: String, offset: Int, heading: String): Boolean {
            val hash = abs((prefix + entityId).hashCode().toLong()) % 2147483640 + 1
            return title.startsWith(heading) && id.toLong() == offset + hash % 100000
        }
        return when {
            type == "pending_debt" && action == "view_debts" -> matches("debt_due_", 50000, "Debt Due Reminder:")
            type == "recurring_sip" && action == "view_loans" -> matches("loan_", 40000, "Loan EMI Reminder:")
            type == "recurring_sip" && action == "view_recurring" -> matches("rec_", 20000, "Upcoming Payment:") ||
                matches("sip_", 30000, "Upcoming SIP:")
            else -> false
        }
    }

    fun expired(extra: Any?, now: Long): Boolean =
        isPayment(extra) && (extra as JSONObject).optLong("expiresAt", 0) <= now

    /** Alarm delivery can outlive the WebView. Claim the occurrence before posting. */
    fun claimPayment(context: Context, extra: JSONObject, now: Long): Boolean {
        val key = extra.optString("key")
        if (key.isBlank() || expired(extra, now)) return false
        val prefs = context.getSharedPreferences("FinSyncPaymentReminderClaims", Context.MODE_PRIVATE)
        if (prefs.getLong(key, 0) > now) return false
        val editor = prefs.edit()
        for ((oldKey, expiry) in prefs.all) {
            if (expiry is Long && expiry <= now) editor.remove(oldKey)
        }
        return editor.putLong(key, extra.optLong("expiresAt")).commit()
    }
}
