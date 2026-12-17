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
class SpeedArrowMessagingService:FirebaseMessagingService(){
 private val pool=Executors.newSingleThreadExecutor()
 override fun onNewToken(token:String){super.onNewToken(token);pool.execute{try{RiderApi(applicationContext).registerToken(token)}catch(_:Exception){}}}
 override fun onMessageReceived(m:RemoteMessage){super.onMessageReceived(m)
  val nm=getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  if(Build.VERSION.SDK_INT>=26)nm.createNotificationChannel(NotificationChannel("delivery_offers","Ofertas de entrega",NotificationManager.IMPORTANCE_HIGH))
  val i=Intent(this,MainActivity::class.java).apply{flags=Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP;putExtra("offer_id",m.data["offer_id"])}
  val pi=PendingIntent.getActivity(this,10,i,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  nm.notify((System.currentTimeMillis()%Int.MAX_VALUE).toInt(),NotificationCompat.Builder(this,"delivery_offers").setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(m.notification?.title?:"Nueva oferta SPEED ARROW").setContentText(m.notification?.body?:"Tienes una nueva oferta.").setAutoCancel(true).setContentIntent(pi).build())
 }
 override fun onDestroy(){pool.shutdown();super.onDestroy()}
}
