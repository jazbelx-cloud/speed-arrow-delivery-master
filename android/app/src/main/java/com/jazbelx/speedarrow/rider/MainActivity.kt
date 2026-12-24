package com.jazbelx.speedarrow.rider

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.*
import java.net.HttpURLConnection
import java.net.URL
import android.widget.Toast
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private var fileChooser: ValueCallback<Array<Uri>>? = null
    private var startLocationAfterPermission = false
    private var registerPushAfterPermission = false
    private var requestLocationForAvailability = false
    private val portalHost = "appassets.androidplatform.net"
    private val portalUrl = "https://appassets.androidplatform.net/assets/rider.html"
    private val assetLoader by lazy {
        WebViewAssetLoader.Builder()
            .setDomain(portalHost)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
    }
    private fun isTrustedPortalOrigin(uri: Uri): Boolean =
        uri.scheme == "https" && uri.host == portalHost

    private fun isTrustedPortal(uri: Uri): Boolean =
        isTrustedPortalOrigin(uri) && (uri.path ?: "").startsWith("/assets/")
    private fun isAuthCallback(uri: Uri?): Boolean =
        uri?.scheme == "speedarrow" && uri.host == "auth" && uri.path == "/callback"
    private fun openLocalPortalFromIntent(intent: Intent?): Boolean {
        val callback = intent?.data
        if (!isAuthCallback(callback)) return false
        val fragment = callback?.encodedFragment.orEmpty()
        webView.loadUrl(if (fragment.isNotBlank()) "$portalUrl#$fragment" else portalUrl)
        return true
    }

    inner class RiderBridge {
        @JavascriptInterface
        fun syncSession(accessToken: String, refreshToken: String, expiresAt: Double) {
            if (accessToken.length < 30) return
            val session = JSONObject()
                .put("access_token", accessToken)
                .put("refresh_token", refreshToken)
                .put("expires_at", expiresAt)
            SecureSessionStore.save(applicationContext, session)
        }

        @JavascriptInterface
        fun clearSession() {
            // Stop location updates before clearing the account-bound offline queue.
            stopService(Intent(applicationContext, RiderLocationService::class.java))
            SecureSessionStore.clear(applicationContext)
        }

        @JavascriptInterface
        fun refreshSession(callbackId: String, expectedRefreshToken: String) {
            if (!callbackId.matches(Regex("^[A-Za-z0-9_]{1,80}$"))) return
            if (expectedRefreshToken.length !in 20..4096) return
            runOnUiThread {
                val page = try { Uri.parse(webView.url ?: "") } catch (_: Exception) { return@runOnUiThread }
                if (!isTrustedPortal(page)) return@runOnUiThread
                Thread {
                    val payload = try {
                        RiderApi(applicationContext).refreshStoredSession(expectedRefreshToken).toString()
                    } catch (error: Exception) {
                        JSONObject().put("error", error.message ?: "No se pudo renovar la sesión.").toString()
                    }
                    runOnUiThread {
                        val current = try { Uri.parse(webView.url ?: "") } catch (_: Exception) { return@runOnUiThread }
                        if (!isTrustedPortal(current) || !::webView.isInitialized) return@runOnUiThread
                        webView.evaluateJavascript(
                            "window.__saNativeSessionRefreshResult && window.__saNativeSessionRefreshResult(${JSONObject.quote(callbackId)}, ${JSONObject.quote(payload)})",
                            null
                        )
                    }
                }.start()
            }
        }

        // Called only after the portal confirms the availability change with Supabase.
        @JavascriptInterface
        fun setAvailability(available: Boolean) {
            runOnUiThread {
                if (available) {
                    val granted = ContextCompat.checkSelfPermission(
                        this@MainActivity, Manifest.permission.ACCESS_FINE_LOCATION
                    ) == PackageManager.PERMISSION_GRANTED ||
                        ContextCompat.checkSelfPermission(
                            this@MainActivity, Manifest.permission.ACCESS_COARSE_LOCATION
                        ) == PackageManager.PERMISSION_GRANTED
                    if (!granted) {
                        startLocationAfterPermission = true
                        Toast.makeText(this@MainActivity, "Permite la ubicación para compartir tu ruta.", Toast.LENGTH_LONG).show()
                        requestRuntimePermissions()
                        return@runOnUiThread
                    }
                    startLocationAfterPermission = false
                    startRiderLocationService()
                } else {
                    startLocationAfterPermission = false
                    stopService(Intent(this@MainActivity, RiderLocationService::class.java))
                }
            }
        }

        @JavascriptInterface
        fun getMapToken(): String = BuildConfig.MAPBOX_PUBLIC_TOKEN

        @JavascriptInterface
        fun ensureLocation() {
            runOnUiThread {
                if (hasLocationPermission()) {
                    webView.evaluateJavascript("window.__saNativeLocationReady && window.__saNativeLocationReady(true)", null)
                } else {
                    requestLocationForAvailability = true
                    requestRuntimePermissions()
                }
            }
        }
        @JavascriptInterface
        fun ensurePush() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    registerPushAfterPermission = true
                    ActivityCompat.requestPermissions(this@MainActivity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), PUSH_PERMISSION_REQUEST)
                    return@runOnUiThread
                }
                registerPushToken()
            }
        }

        fun registerPushToken() {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                val token = if (task.isSuccessful) task.result else null
                Thread {
                    var failure = if (token.isNullOrBlank()) {
                        task.exception?.message ?: "Firebase no devolvió un token FCM."
                    } else null
                    val ok = if (!token.isNullOrBlank()) {
                        try {
                            RiderApi(applicationContext).registerToken(token)
                            true
                        } catch (error: Exception) {
                            failure = error.message ?: "No se pudo guardar el token FCM en el servidor."
                            false
                        }
                    } else false
                    runOnUiThread {
                        if (::webView.isInitialized) {
                            val callback = if (ok) {
                                "window.__saNativePushReady && window.__saNativePushReady(true)"
                            } else {
                                "window.__saNativePushReady && window.__saNativePushReady(false, ${JSONObject.quote(failure ?: "Error desconocido al registrar FCM.")})"
                            }
                            webView.evaluateJavascript(callback, null)
                        }
                    }
                }.start()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(5, 18, 38)
        window.navigationBarColor = android.graphics.Color.rgb(5, 18, 38)
        window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        webView = WebView(this)
        webView.setBackgroundColor(android.graphics.Color.rgb(5, 18, 38))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            loadsImagesAutomatically = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(true)
            cacheMode = WebSettings.LOAD_DEFAULT
            if (Build.VERSION.SDK_INT >= 26) safeBrowsingEnabled = true
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false)
        webView.addJavascriptInterface(RiderBridge(), "AndroidRider")
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                val page = try { Uri.parse(url) } catch (_: Exception) { return }
                if (!isTrustedPortal(page)) return
                val payload = try { SecureSessionStore.read(applicationContext)?.toString() ?: "" } catch (_: Exception) { "" }
                // The portal script is an ES module and may finish loading after onPageFinished.
                // Retry the bridge callback instead of silently losing the native session restore.
                val quotedPayload = JSONObject.quote(payload)
                val restoreScript = """
                    (function retryNativeRestore(attempt) {
                      if (typeof window.__saRestoreNativeSession === 'function') {
                        window.__saRestoreNativeSession($quotedPayload);
                        return;
                      }
                      if (attempt < 80) setTimeout(function() { retryNativeRestore(attempt + 1); }, 100);
                    })(0);
                """.trimIndent()
                view.evaluateJavascript(restoreScript, null)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (isTrustedPortal(uri)) return false
                if (uri.scheme == "https" || uri.scheme == "http" || uri.scheme == "tel" || uri.scheme == "mailto") {
                    try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (_: Exception) {}
                }
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                super.onReceivedError(view, request, error)
                if (request.isForMainFrame) Toast.makeText(this@MainActivity, "No se pudo cargar el portal. Revisa tu conexión e inténtalo de nuevo.", Toast.LENGTH_LONG).show()
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
                // WebView reports only the origin here (no /assets/ path).
                val trusted = try { isTrustedPortalOrigin(Uri.parse(origin)) } catch (_: Exception) { false }
                val granted = ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                callback.invoke(origin, trusted && granted, false)
                if (trusted && !granted) requestRuntimePermissions()
            }

            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                fileChooser?.onReceiveValue(null)
                fileChooser = callback
                val intent = try { params.createIntent() } catch (_: Exception) { Intent(Intent.ACTION_GET_CONTENT).apply { type = "image/*" } }
                return try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST)
                    true
                } catch (_: Exception) {
                    fileChooser = null
                    false
                }
            }
        }
        setContentView(webView)
        if (!openLocalPortalFromIntent(intent)) webView.loadUrl(portalUrl)
        syncExistingSession()
        checkForRiderUpdate()
    }

    private fun checkForRiderUpdate() {
        Thread {
            try {
                val connection = (URL("https://raw.githubusercontent.com/jazbelx-cloud/speed-arrow-delivery-master/main/rider-version.json").openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 7000
                    readTimeout = 7000
                    setRequestProperty("Cache-Control", "no-cache")
                }
                val manifest = try {
                    if (connection.responseCode !in 200..299) return@Thread
                    JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                } finally { connection.disconnect() }
                val latestCode = manifest.optInt("latestVersionCode", 0)
                val minimumCode = manifest.optInt("minimumSupportedVersionCode", 0)
                val latestName = manifest.optString("latestVersionName", "")
                val downloadUrl = manifest.optString("downloadUrl", "")
                if (latestCode <= BuildConfig.VERSION_CODE || latestCode <= 0 || !downloadUrl.startsWith("https://")) return@Thread
                val mandatory = minimumCode > BuildConfig.VERSION_CODE
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val builder = AlertDialog.Builder(this)
                        .setTitle(if (mandatory) "Actualización obligatoria" else "Nueva versión disponible")
                        .setMessage(
                            manifest.optString("message", "Hay una nueva versión de SPEED ARROW disponible.") +
                                if (latestName.isNotBlank()) "\\n\\nVersión $latestName" else ""
                        )
                        .setPositiveButton("Actualizar ahora") { _, _ ->
                            try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(downloadUrl))) }
                            catch (_: Exception) { Toast.makeText(this, "No se pudo abrir la descarga. Inténtalo desde el navegador.", Toast.LENGTH_LONG).show() }
                        }
                    if (!mandatory) builder.setNegativeButton("Más tarde", null).setCancelable(true)
                    else builder.setCancelable(false)
                    builder.show()
                }
            } catch (_: Exception) {
                // Offline or unavailable update service must never block rider sign-in or delivery.
            }
        }.start()
    }

    private fun syncExistingSession() {
        // The trusted portal restores the encrypted native session through RiderBridge
        // when its JavaScript initializes. Tokens are never injected into external pages.
        val session = SecureSessionStore.read(this) ?: return
        if (session.optString("access_token").length < 30) SecureSessionStore.clear(this)
    }

    private fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun startRiderLocationService() {
        if (!hasLocationPermission()) return
        try {
            ContextCompat.startForegroundService(
                this, Intent(this, RiderLocationService::class.java)
            )
        } catch (error: Exception) {
            Toast.makeText(this, "No se pudo iniciar el GPS en segundo plano: ${error.message}", Toast.LENGTH_LONG).show()
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PERMISSION_REQUEST && requestLocationForAvailability) {
            requestLocationForAvailability = false
            val granted = hasLocationPermission()
            if (::webView.isInitialized) webView.evaluateJavascript("window.__saNativeLocationReady && window.__saNativeLocationReady($granted)", null)
            if (!granted) return
        }
        if (requestCode == PUSH_PERMISSION_REQUEST && registerPushAfterPermission) {
            registerPushAfterPermission = false
            val granted = Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            if (granted) RiderBridge().registerPushToken()
            else if (::webView.isInitialized) webView.evaluateJavascript("window.__saNativePushReady && window.__saNativePushReady(false)", null)
            return
        }
        if (requestCode != PERMISSION_REQUEST || !startLocationAfterPermission) return
        if (hasLocationPermission()) {
            startLocationAfterPermission = false
            startRiderLocationService()
        } else {
            startLocationAfterPermission = false
            Toast.makeText(this, "La ubicación sigue desactivada. Actívala para compartir tu ruta.", Toast.LENGTH_LONG).show()
        }
    }

    private fun requestRuntimePermissions() {
        val permissions = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED)
            permissions.add(Manifest.permission.ACCESS_FINE_LOCATION)
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED)
            permissions.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (permissions.isNotEmpty()) ActivityCompat.requestPermissions(this, permissions.toTypedArray(), PERMISSION_REQUEST)
    }

    @Deprecated("Deprecated in Android API; retained for WebView file chooser compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == FILE_CHOOSER_REQUEST) {
            val result = if (resultCode == RESULT_OK) {
                data?.data?.let { arrayOf(it) } ?: WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            } else null
            fileChooser?.onReceiveValue(result)
            fileChooser = null
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!::webView.isInitialized) return
        if (openLocalPortalFromIntent(intent)) return
        val offerId = intent.getStringExtra("offer_id")?.takeIf { it.isNotBlank() }
        val orderId = intent.getStringExtra("order_id")?.takeIf { it.isNotBlank() }
        val target = Uri.parse(portalUrl).buildUpon().apply {
            offerId?.let { appendQueryParameter("offer", it) }
            orderId?.let { appendQueryParameter("order", it) }
        }.build()
        if (offerId != null || orderId != null) {
            webView.loadUrl(target.toString())
        } else {
            webView.reload()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        webView.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    @Deprecated("Deprecated in Android API")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("AndroidRider")
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    companion object {
        private const val PERMISSION_REQUEST = 44
        private const val FILE_CHOOSER_REQUEST = 45
        private const val PUSH_PERMISSION_REQUEST = 46
    }
}
