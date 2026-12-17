package com.jazbelx.speedarrow.rider
import android.Manifest
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.*
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors
class RiderLocationService:Service(),LocationListener{
 private lateinit var lm:LocationManager
 private val pool=Executors.newSingleThreadExecutor()
 override fun onCreate(){super.onCreate()
  val nm=getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  if(Build.VERSION.SDK_INT>=26)nm.createNotificationChannel(NotificationChannel("rider_location","Ubicación SPEED ARROW",NotificationManager.IMPORTANCE_LOW))
  startForeground(902,NotificationCompat.Builder(this,"rider_location").setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle("SPEED ARROW activo").setContentText("Compartiendo ubicación mientras estás conectado.").setOngoing(true).build())
  if(ContextCompat.checkSelfPermission(this,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED&&ContextCompat.checkSelfPermission(this,Manifest.permission.ACCESS_COARSE_LOCATION)!=PackageManager.PERMISSION_GRANTED){stopSelf();return}
  lm=getSystemService(Context.LOCATION_SERVICE) as LocationManager
  try{if(ContextCompat.checkSelfPermission(this,Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED)lm.requestLocationUpdates(LocationManager.GPS_PROVIDER,10000,10f,this);lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER,15000,25f,this)}catch(_:SecurityException){stopSelf()}
 }
 override fun onLocationChanged(l:Location){pool.execute{try{RiderApi(applicationContext).location(l.latitude,l.longitude,l.accuracy,if(l.hasBearing())l.bearing else null,if(l.hasSpeed())l.speed else null)}catch(_:Exception){}}}
 override fun onBind(i:Intent?):IBinder?=null
 override fun onStartCommand(i:Intent?,f:Int,id:Int)=START_STICKY
 override fun onDestroy(){if(::lm.isInitialized){try{lm.removeUpdates(this)}catch(_:Exception){}};pool.shutdown();super.onDestroy()}
}
