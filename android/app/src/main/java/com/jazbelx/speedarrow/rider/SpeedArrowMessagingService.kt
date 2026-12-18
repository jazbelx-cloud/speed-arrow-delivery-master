package com.jazbelx.speedarrow.rider

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.Executors

class SpeedArrowMessagingService : FirebaseMessagingService() {
    private val pool = Executors.newSingleThreadExecutor()

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        pool.execute {
            try {
                RiderApi(applicationContext).registerToken(token)
            } catch (_: Exception) {
                // The next explicit push registration retries token persistence.
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)

        val data = message.data
        // The backend has emitted both camelCase and snake_case payloads over
        // its lifetime. Normalize both so tapping a push opens the exact offer.
        val offerId = data["offerId"] ?: data["offer_id"]
        val orderId = data["orderId"] ?: data["order_id"]
        val title = message.notification?.title
            ?: data["title"]
            ?: "Nueva oferta SPEED ARROW"
        val body = message.notification?.body
            ?: data["body"]
            ?: "Tienes una nueva oferta de entrega. Toca para verla y responder."

        val notificationManager =
            getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            notificationManager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "Ofertas de entrega",
                    NotificationManager.IMPORTANCE_HIGH
                )
            )
        }

        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            offerId?.takeIf { it.isNotBlank() }?.let { putExtra("offer_id", it) }
            orderId?.takeIf { it.isNotBlank() }?.let { putExtra("order_id", it) }
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            (offerId ?: orderId)?.hashCode() ?: NOTIFICATION_REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        notificationManager.notify(
            (offerId ?: orderId)?.hashCode() ?: (System.currentTimeMillis() % Int.MAX_VALUE).toInt(),
            notification
        )
    }

    override fun onDestroy() {
        pool.shutdown()
        super.onDestroy()
    }

    private companion object {
        const val CHANNEL_ID = "delivery_offers"
        const val NOTIFICATION_REQUEST_CODE = 10
    }
}
