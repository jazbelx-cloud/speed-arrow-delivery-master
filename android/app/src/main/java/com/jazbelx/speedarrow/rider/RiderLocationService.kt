package com.jazbelx.speedarrow.rider

import android.Manifest
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.*
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.concurrent.Executors

class RiderLocationService : Service(), LocationListener {
    private lateinit var locationManager: LocationManager
    private lateinit var connectivityManager: ConnectivityManager
    private lateinit var queue: RiderLocationQueue
    private val worker = Executors.newSingleThreadExecutor()
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private val heartbeatHandler = Handler(Looper.getMainLooper())
    private val heartbeat = object : Runnable {
        override fun run() {
            if (!hasLocationPermission()) return
            try {
                val now = System.currentTimeMillis()
                val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
                val fresh = providers.mapNotNull { provider ->
                    try { locationManager.getLastKnownLocation(provider) } catch (_: Exception) { null }
                }.filter { it.time > 0L && now >= it.time && now - it.time <= MAX_HEARTBEAT_FIX_AGE_MS && it.accuracy <= 1000f }
                    .maxByOrNull { it.time }
                if (fresh != null) {
                    queue.add(locationSample(fresh))
                    worker.execute { flushQueue() }
                } else {
                    // Ask Android for a new fix; never refresh server presence with stale coordinates.
                    for (provider in providers) {
                        try { locationManager.requestSingleUpdate(provider, this@RiderLocationService, Looper.getMainLooper()) }
                        catch (_: Exception) {}
                    }
                }
            } catch (_: SecurityException) {
                // Permission was revoked while the service was running.
            } finally {
                heartbeatHandler.postDelayed(this, HEARTBEAT_INTERVAL_MS)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        queue = RiderLocationQueue(applicationContext)
        connectivityManager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

        val notifications = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(
                NotificationChannel("rider_location", "Ubicación SPEED ARROW", NotificationManager.IMPORTANCE_LOW)
            )
        }
        startForeground(
            902,
            NotificationCompat.Builder(this, "rider_location")
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("SPEED ARROW activo")
                .setContentText("Compartiendo ubicación mientras estás conectado.")
                .setOngoing(true)
                .build()
        )

        if (!hasLocationPermission()) {
            stopSelf()
            return
        }

        locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        try {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 10_000L, 0f, this)
            }
            locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 15_000L, 0f, this)
            watchNetwork()
            worker.execute { flushQueue() }
            heartbeatHandler.postDelayed(heartbeat, HEARTBEAT_INTERVAL_MS)
        } catch (_: SecurityException) {
            stopSelf()
        } catch (_: Exception) {
            stopSelf()
        }
    }

    override fun onLocationChanged(location: Location) {
        // Persist first; a temporary network/API failure must not discard this sample.
        queue.add(locationSample(location))
        worker.execute { flushQueue() }
    }

    private fun locationSample(location: Location): JSONObject = JSONObject()
        .put("latitude", location.latitude)
        .put("longitude", location.longitude)
        .put("accuracyMeters", location.accuracy.toDouble())
        .put("headingDegrees", if (location.hasBearing()) location.bearing.toDouble() else JSONObject.NULL)
        .put("speedMetersPerSecond", if (location.hasSpeed()) location.speed.toDouble() else JSONObject.NULL)

    private fun flushQueue() {
        while (true) {
            val batch = queue.peekBatch()
            if (batch.isEmpty()) return
            for (sample in batch) {
                val queuedAt = sample.optLong("queued_at", 0L)
                // Do not replay an old offline fix as if it were the rider's live position.
                // The API timestamps accepted samples on receipt, so stale points must be
                // discarded locally before they can appear fresh in the operations map.
                val now = System.currentTimeMillis()
                if (queuedAt <= 0L || queuedAt > now || now - queuedAt > MAX_LOCATION_AGE_MS) {
                    if (!queue.removeFirst(queuedAt)) return
                    continue
                }
                try {
                    RiderApi(applicationContext).location(
                        sample.getDouble("latitude"),
                        sample.getDouble("longitude"),
                        sample.getDouble("accuracyMeters").toFloat(),
                        if (sample.isNull("headingDegrees")) null else sample.getDouble("headingDegrees").toFloat(),
                        if (sample.isNull("speedMetersPerSecond")) null else sample.getDouble("speedMetersPerSecond").toFloat()
                    )
                    if (!queue.removeFirst(queuedAt)) return
                } catch (_: Exception) {
                    // Preserve this and later samples. Retry on the next location or network recovery.
                    return
                }
            }
        }
    }

    private fun watchNetwork() {
        try {
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    worker.execute { flushQueue() }
                }

                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                    if (capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                        worker.execute { flushQueue() }
                    }
                }
            }
            networkCallback = callback
            connectivityManager.registerDefaultNetworkCallback(callback)
        } catch (_: Exception) {
            // Location callbacks still trigger queue retries if network callbacks are unavailable.
        }
    }

    private fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        heartbeatHandler.removeCallbacks(heartbeat)
        if (::locationManager.isInitialized) {
            try { locationManager.removeUpdates(this) } catch (_: Exception) {}
        }
        try {
            networkCallback?.let { connectivityManager.unregisterNetworkCallback(it) }
        } catch (_: Exception) {}
        worker.shutdown()
        super.onDestroy()
    }

    private companion object {
        const val MAX_LOCATION_AGE_MS = 120_000L
        const val MAX_HEARTBEAT_FIX_AGE_MS = 90_000L
        const val HEARTBEAT_INTERVAL_MS = 60_000L
    }
}
