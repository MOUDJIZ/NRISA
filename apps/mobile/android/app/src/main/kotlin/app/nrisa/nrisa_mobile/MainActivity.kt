package app.nrisa.nrisa_mobile

import android.annotation.SuppressLint
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : FlutterFragmentActivity() {
    private data class OpenPdfHandle(
        val renderer: PdfRenderer,
        val descriptor: ParcelFileDescriptor,
        val lock: Any = Any(),
    )

    private val openDocuments = ConcurrentHashMap<String, OpenPdfHandle>()
    private val pdfExecutor = Executors.newSingleThreadExecutor()
    private var activeTurnstileDialog: Dialog? = null
    private var activeTurnstileWebView: WebView? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger

        MethodChannel(
            messenger,
            "app.nrisa.mobile/integrity",
        ).setMethodCallHandler { call, result ->
            if (call.method == "checkIntegrity") {
                val reasons = detectRootIndicators()
                result.success(
                    mapOf(
                        "platform" to "android",
                        "provider" to "play_integrity",
                        "compromisedDetected" to reasons.isNotEmpty(),
                        "compromiseReasons" to reasons,
                    ),
                )
            } else {
                result.notImplemented()
            }
        }

        MethodChannel(
            messenger,
            "app.nrisa.mobile/screen_security",
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "enableSecureScreen" -> {
                    runOnUiThread {
                        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                        result.success(true)
                    }
                }
                "disableSecureScreen" -> {
                    runOnUiThread {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                        result.success(true)
                    }
                }
                "isScreenCaptured" -> {
                    result.success(false)
                }
                else -> result.notImplemented()
            }
        }

        MethodChannel(
            messenger,
            "app.nrisa.mobile/pdf_renderer",
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "openDocument" -> {
                    val bytes = call.argument<ByteArray>("bytes")
                    if (bytes == null || bytes.isEmpty()) {
                        result.error("INVALID_PDF", "Contenu PDF vide.", null)
                        return@setMethodCallHandler
                    }
                    pdfExecutor.execute {
                        try {
                            val tempFile = File.createTempFile("nrisa_rd_", ".pdf", cacheDir)
                            tempFile.outputStream().use { it.write(bytes) }
                            val descriptor = ParcelFileDescriptor.open(
                                tempFile,
                                ParcelFileDescriptor.MODE_READ_ONLY,
                            )
                            // Suppression immédiate du lien fichier : aucun PDF ne persiste sur le disque
                            tempFile.delete()
                            val renderer = PdfRenderer(descriptor)
                            val handle = UUID.randomUUID().toString()
                            openDocuments[handle] = OpenPdfHandle(renderer, descriptor)
                            val pageCount = renderer.pageCount
                            runOnUiThread {
                                result.success(
                                    mapOf(
                                        "handle" to handle,
                                        "pageCount" to pageCount,
                                    ),
                                )
                            }
                        } catch (e: Exception) {
                            runOnUiThread {
                                result.error("PDF_OPEN_FAILED", e.message ?: "Impossible d'ouvrir le PDF.", null)
                            }
                        }
                    }
                }
                "renderPage" -> {
                    val handle = call.argument<String>("handle")
                    val pageIndex = call.argument<Int>("pageIndex") ?: 0
                    val targetWidth = (call.argument<Int>("targetWidth") ?: 1080).coerceIn(320, 2400)
                    val entry = if (handle != null) openDocuments[handle] else null
                    if (entry == null) {
                        result.error("PDF_CLOSED", "Document PDF non ouvert.", null)
                        return@setMethodCallHandler
                    }
                    pdfExecutor.execute {
                        try {
                            synchronized(entry.lock) {
                                if (pageIndex < 0 || pageIndex >= entry.renderer.pageCount) {
                                    throw IllegalArgumentException("Index de page invalide : $pageIndex")
                                }
                                entry.renderer.openPage(pageIndex).use { page ->
                                    val scale = targetWidth.toFloat() / page.width.coerceAtLeast(1).toFloat()
                                    val width = (page.width * scale).toInt().coerceAtLeast(1)
                                    val height = (page.height * scale).toInt().coerceAtLeast(1)
                                    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                                    try {
                                        val canvas = Canvas(bitmap)
                                        canvas.drawColor(Color.WHITE)
                                        page.render(
                                            bitmap,
                                            null,
                                            null,
                                            PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY,
                                        )
                                        val out = ByteArrayOutputStream()
                                        bitmap.compress(Bitmap.CompressFormat.PNG, 92, out)
                                        val pngBytes = out.toByteArray()
                                        runOnUiThread {
                                            result.success(
                                                mapOf(
                                                    "width" to width,
                                                    "height" to height,
                                                    "pngBytes" to pngBytes,
                                                ),
                                            )
                                        }
                                    } finally {
                                        bitmap.recycle()
                                    }
                                }
                            }
                        } catch (e: Exception) {
                            runOnUiThread {
                                result.error("PDF_RENDER_FAILED", e.message ?: "Échec du rendu de la page.", null)
                            }
                        }
                    }
                }
                "closeDocument" -> {
                    val handle = call.argument<String>("handle")
                    if (handle != null) {
                        pdfExecutor.execute {
                            closeHandle(handle)
                            runOnUiThread { result.success(true) }
                        }
                    } else {
                        result.success(true)
                    }
                }
                else -> result.notImplemented()
            }
        }

        MethodChannel(
            messenger,
            "app.nrisa.mobile/turnstile",
        ).setMethodCallHandler { call, result ->
            if (call.method == "getToken") {
                val siteKey = call.argument<String>("siteKey")?.trim().orEmpty()
                val action = call.argument<String>("action")?.trim().orEmpty().ifEmpty { "auth" }
                val requestedBaseUrl = call.argument<String>("baseUrl")?.trim().orEmpty()
                val safeBaseUrl = resolveSafeTurnstileBaseUrl(requestedBaseUrl)
                if (!TURNSTILE_SITE_KEY_REGEX.matches(siteKey) || !TURNSTILE_ACTION_REGEX.matches(action)) {
                    result.error("INVALID_TURNSTILE_ARGS", "Paramètres Turnstile invalides.", null)
                    return@setMethodCallHandler
                }
                runOnUiThread {
                    launchTurnstileChallenge(siteKey, action, safeBaseUrl, result)
                }
            } else {
                result.notImplemented()
            }
        }
    }

    private class TurnstileJsBridge(
        private val onTokenReceived: (String?) -> Unit,
    ) {
        @JavascriptInterface
        fun onToken(token: String?) {
            val clean = token?.trim()
            onTokenReceived(if (clean.isNullOrEmpty()) null else clean)
        }

        @JavascriptInterface
        fun onError(code: String?) {
            // Laisse Turnstile réessayer automatiquement ou l'utilisateur fermer la boîte de dialogue
        }
    }

    private fun resolveSafeTurnstileBaseUrl(rawUrl: String): String {
        val fallback = "https://nrisa-prod.pages.dev/"
        if (rawUrl.isEmpty()) return fallback
        return try {
            val parsed = Uri.parse(rawUrl)
            val scheme = parsed.scheme?.lowercase().orEmpty()
            val host = parsed.host?.lowercase().orEmpty()
            val allowed = scheme == "https" && (
                host == "nrisa-prod.pages.dev" ||
                    host == "nrisa.pages.dev" ||
                    host == "nrisa.app" ||
                    host.endsWith(".nrisa.app")
                )
            if (allowed) "https://$host/" else fallback
        } catch (_: Exception) {
            fallback
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun launchTurnstileChallenge(
        siteKey: String,
        action: String,
        baseUrl: String,
        result: MethodChannel.Result,
    ) {
        dismissActiveTurnstile()
        val settled = AtomicBoolean(false)

        fun finishWith(token: String?) {
            if (!settled.compareAndSet(false, true)) return
            runOnUiThread {
                dismissActiveTurnstile()
                result.success(token)
            }
        }

        val webView = WebView(this)
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
            ): Boolean {
                val host = request?.url?.host?.lowercase().orEmpty()
                val scheme = request?.url?.scheme?.lowercase().orEmpty()
                val allowed = scheme == "https" && (
                    host == "challenges.cloudflare.com" ||
                        host == "nrisa-prod.pages.dev" ||
                        host == "nrisa.pages.dev" ||
                        host == "nrisa.app" ||
                        host.endsWith(".nrisa.app")
                    )
                return !allowed
            }
        }

        webView.addJavascriptInterface(
            TurnstileJsBridge { token -> finishWith(token) },
            "NrisaTurnstile",
        )

        val dialog = Dialog(this)
        dialog.setTitle("Vérification de sécurité")
        dialog.setCancelable(true)
        dialog.setOnCancelListener { finishWith(null) }
        dialog.setContentView(
            webView,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (resources.displayMetrics.density * 260).toInt(),
            ),
        )

        activeTurnstileDialog = dialog
        activeTurnstileWebView = webView

        val html = """
            <!DOCTYPE html>
            <html lang="fr">
            <head>
              <meta charset="utf-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=nrisaRenderTurnstile&render=explicit" async defer></script>
              <style>
                body { margin: 0; padding: 20px 12px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 12px; background: #ffffff; font-family: sans-serif; color: #334155; }
                #ts-status { font-size: 13px; text-align: center; }
              </style>
            </head>
            <body>
              <div id="ts-root"></div>
              <div id="ts-status">Chargement de la vérification de sécurité…</div>
              <script>
                function setStatus(msg) {
                  var el = document.getElementById('ts-status');
                  if (el) el.textContent = msg;
                }
                function nrisaRenderTurnstile() {
                  if (!window.turnstile) {
                    setStatus('Vérification indisponible. Vérifiez votre connexion.');
                    return;
                  }
                  setStatus('');
                  window.turnstile.render('#ts-root', {
                    sitekey: '$siteKey',
                    action: '$action',
                    retry: 'auto',
                    'retry-interval': 3000,
                    'refresh-expired': 'auto',
                    callback: function(token) {
                      setStatus('Vérification réussie…');
                      NrisaTurnstile.onToken(token);
                    },
                    'error-callback': function(code) {
                      setStatus('Échec vérification (code ' + (code || 'réseau') + '). Nouvel essai…');
                      NrisaTurnstile.onError(String(code || ''));
                    },
                    'expired-callback': function() {
                      setStatus('Session expirée, renouvellement…');
                    }
                  });
                }
              </script>
            </body>
            </html>
        """.trimIndent()

        dialog.show()
        webView.loadDataWithBaseURL(
            baseUrl,
            html,
            "text/html",
            "UTF-8",
            null,
        )
    }

    private fun dismissActiveTurnstile() {
        try {
            activeTurnstileWebView?.let { wv ->
                wv.removeJavascriptInterface("NrisaTurnstile")
                wv.stopLoading()
                wv.loadUrl("about:blank")
                wv.destroy()
            }
        } catch (_: Exception) {
        }
        activeTurnstileWebView = null
        try {
            activeTurnstileDialog?.dismiss()
        } catch (_: Exception) {
        }
        activeTurnstileDialog = null
    }

    private fun closeHandle(handle: String) {
        val entry = openDocuments.remove(handle) ?: return
        synchronized(entry.lock) {
            try {
                entry.renderer.close()
            } catch (_: Exception) {
            }
            try {
                entry.descriptor.close()
            } catch (_: Exception) {
            }
        }
    }

    override fun onDestroy() {
        dismissActiveTurnstile()
        for (handle in openDocuments.keys.toList()) {
            closeHandle(handle)
        }
        pdfExecutor.shutdown()
        super.onDestroy()
    }

    companion object {
        private val TURNSTILE_SITE_KEY_REGEX = Regex("^[A-Za-z0-9_-]{8,128}$")
        private val TURNSTILE_ACTION_REGEX = Regex("^[A-Za-z0-9_-]{1,64}$")
    }

    private fun detectRootIndicators(): List<String> {
        val reasons = mutableListOf<String>()
        val tags = Build.TAGS
        if (tags != null && tags.contains("test-keys")) {
            reasons.add("test_keys")
        }
        val suPaths = listOf(
            "/system/bin/su",
            "/system/xbin/su",
            "/sbin/su",
            "/system/app/Superuser.apk",
            "/data/local/bin/su",
        )
        if (suPaths.any { File(it).exists() }) {
            reasons.add("su_binary_present")
        }
        return reasons
    }
}
