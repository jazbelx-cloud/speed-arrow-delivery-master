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
import android.os.PowerManager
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
    private var cpuWakeLock: PowerManager.WakeLock? = null

    override fun onCreate() {
        super.onCreate()
        val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
        cpuWakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SPEED_ARROW:RiderLocation").apply {
            setReferenceCounted(false)
            acquire()
        }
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
        var providerRegistered = false
        val fineGranted = ContextCompat.checkSelfPermission(
            this, Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val coarseGranted = ContextCompat.checkSelfPermission(
            this, Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED

        // Register providers independently. A missing/disabled NETWORK_PROVIDER must
        // never tear down a working GPS provider (and vice versa).
        if (fineGranted && runCatching { locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) }.getOrDefault(false)) {
            try {
                locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 10_000L, 0f, this)
                providerRegistered = true
            } catch (_: SecurityException) {
                // Permission may have been revoked while the service was starting.
            } catch (_: Exception) {
                // Keep trying the independent network provider.
            }
        }
        if ((fineGranted || coarseGranted) &&
            runCatching { locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER) }.getOrDefault(false)) {
            try {
                locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 15_000L, 0f, this)
                providerRegistered = true
            } catch (_: SecurityException) {
                // GPS may still be registered; do not stop it.
            } catch (_: Exception) {
                // Network location is optional on devices without this provider.
            }
        }

        watchNetwork()
        worker.execute { flushQueue() }
        if (!providerRegistered) {
            stopSelf()
            return
        }
    }

    override fun onLocationChanged(location: Location) {
        val sample = JSONObject()
            .put("latitude", location.latitude)
            .put("longitude", location.longitude)
            .put("accuracyMeters", location.accuracy.toDouble())
            .put("headingDegrees", if (location.hasBearing()) location.bearing.toDouble() else JSONObject.NULL)
            .put("speedMetersPerSecond", if (location.hasSpeed()) location.speed.toDouble() else JSONObject.NULL)

        // Persist first; a temporary network/API failure must not discard this sample.
        queue.add(sample)
        worker.execute { flushQueue() }
    }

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
        if (::locationManager.isInitialized) {
            try { locationManager.removeUpdates(this) } catch (_: Exception) {}
        }
        try {
            networkCallback?.let { connectivityManager.unregisterNetworkCallback(it) }
        } catch (_: Exception) {}
        worker.shutdown()
        try { if (cpuWakeLock?.isHeld == true) cpuWakeLock?.release() } catch (_: Exception) {}
        cpuWakeLock = null
        super.onDestroy()
    }

    private companion object {
        const val MAX_LOCATION_AGE_MS = 120_000L
    }
}
