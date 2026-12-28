package app.nrisa.nrisa_mobile

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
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

    private data class PendingPickerRequest(
        val maxFinalBytes: Int,
        val maxRawBytes: Int,
        val allowedMimes: Set<String>,
        val allowImageCompression: Boolean,
        val defaultBaseName: String,
        val result: MethodChannel.Result,
    )

    private val openDocuments = ConcurrentHashMap<String, OpenPdfHandle>()
    private val pdfExecutor = Executors.newSingleThreadExecutor()
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var activeTurnstileDialog: Dialog? = null
    private var activeTurnstileWebView: WebView? = null
    private var pendingPickerRequest: PendingPickerRequest? = null

    private val documentPickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { activityResult ->
            val pending = pendingPickerRequest
            pendingPickerRequest = null
            if (pending == null) return@registerForActivityResult

            val uri = if (activityResult.resultCode == Activity.RESULT_OK) {
                activityResult.data?.data
            } else {
                null
            }
            if (uri == null) {
                pending.result.success(null)
                return@registerForActivityResult
            }

            ioExecutor.execute {
                handlePickedUri(uri, pending)
            }
        }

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

        MethodChannel(
            messenger,
            "app.nrisa.mobile/image_picker",
        ).setMethodCallHandler { call, result ->
            if (call.method == "pickCoverImage") {
                launchSystemDocumentPicker(
                    mimeTypes = arrayOf("image/jpeg", "image/png", "image/webp"),
                    pending = PendingPickerRequest(
                        maxFinalBytes = 3 * 1024 * 1024,
                        maxRawBytes = 15 * 1024 * 1024,
                        allowedMimes = setOf("image/jpeg", "image/png", "image/webp"),
                        allowImageCompression = true,
                        defaultBaseName = "couverture",
                        result = result,
                    ),
                )
            } else {
                result.notImplemented()
            }
        }

        MethodChannel(
            messenger,
            "app.nrisa.mobile/pdf_picker",
        ).setMethodCallHandler { call, result ->
            if (call.method == "pickPdfFile") {
                launchSystemDocumentPicker(
                    mimeTypes = arrayOf("application/pdf"),
                    pending = PendingPickerRequest(
                        maxFinalBytes = 50 * 1024 * 1024,
                        maxRawBytes = 50 * 1024 * 1024,
                        allowedMimes = setOf("application/pdf"),
                        allowImageCompression = false,
                        defaultBaseName = "document",
                        result = result,
                    ),
                )
            } else {
                result.notImplemented()
            }
        }

        MethodChannel(
            messenger,
            "app.nrisa.mobile/file_picker",
        ).setMethodCallHandler { call, result ->
            if (call.method == "pickDocument") {
                launchSystemDocumentPicker(
                    mimeTypes = arrayOf("image/jpeg", "image/png", "image/webp", "application/pdf"),
                    pending = PendingPickerRequest(
                        maxFinalBytes = 5 * 1024 * 1024,
                        maxRawBytes = 15 * 1024 * 1024,
                        allowedMimes = setOf("image/jpeg", "image/png", "image/webp", "application/pdf"),
                        allowImageCompression = true,
                        defaultBaseName = "piece_justificative",
                        result = result,
                    ),
                )
            } else {
                result.notImplemented()
            }
        }
    }

    private fun launchSystemDocumentPicker(
        mimeTypes: Array<String>,
        pending: PendingPickerRequest,
    ) {
        runOnUiThread {
            pendingPickerRequest?.let { previous ->
                try {
                    previous.result.success(null)
                } catch (_: Exception) {
                }
            }
            pendingPickerRequest = pending
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (mimeTypes.size == 1) mimeTypes[0] else "*/*"
                    if (mimeTypes.size > 1) {
                        putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
                    }
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                documentPickerLauncher.launch(intent)
            } catch (e: Exception) {
                pendingPickerRequest = null
                pending.result.error(
                    "PICKER_LAUNCH_FAILED",
                    "Impossible d'ouvrir le sélecteur de fichiers système.",
                    e.message,
                )
            }
        }
    }

    private fun handlePickedUri(uri: Uri, pending: PendingPickerRequest) {
        try {
            val rawName = queryDisplayName(uri) ?: pending.defaultBaseName
            val rawBytes = readUriBytesBounded(uri, pending.maxRawBytes)
                ?: run {
                    runOnUiThread {
                        pending.result.error(
                            "FILE_TOO_LARGE",
                            "Le fichier sélectionné dépasse la taille maximale autorisée.",
                            null,
                        )
                    }
                    return
                }

            if (rawBytes.isEmpty()) {
                runOnUiThread {
                    pending.result.error("FILE_EMPTY", "Le fichier sélectionné est vide.", null)
                }
                return
            }

            var finalBytes = rawBytes
            var detectedMime = detectMimeFromMagicBytes(rawBytes)
                ?: contentResolver.getType(uri)?.lowercase()
            if (detectedMime == "image/jpg") {
                detectedMime = "image/jpeg"
            }

            if (detectedMime == null || detectedMime !in pending.allowedMimes) {
                runOnUiThread {
                    pending.result.error(
                        "UNSUPPORTED_FILE_TYPE",
                        "Format de fichier non pris en charge. Sélectionnez un fichier valide.",
                        null,
                    )
                }
                return
            }

            if (finalBytes.size > pending.maxFinalBytes) {
                if (pending.allowImageCompression && detectedMime.startsWith("image/")) {
                    val compressed = compressImageToFit(finalBytes, pending.maxFinalBytes)
                    if (compressed != null && compressed.size <= pending.maxFinalBytes) {
                        finalBytes = compressed
                        detectedMime = "image/jpeg"
                    } else {
                        runOnUiThread {
                            pending.result.error(
                                "FILE_TOO_LARGE",
                                "L'image dépasse la taille maximale autorisée même après compression.",
                                null,
                            )
                        }
                        return
                    }
                } else {
                    runOnUiThread {
                        pending.result.error(
                            "FILE_TOO_LARGE",
                            "Le fichier dépasse la taille maximale autorisée.",
                            null,
                        )
                    }
                    return
                }
            }

            val safeName = sanitizePickedFileName(rawName, detectedMime, pending.defaultBaseName)
            runOnUiThread {
                pending.result.success(
                    mapOf(
                        "fileName" to safeName,
                        "mimeType" to detectedMime,
                        "bytes" to finalBytes,
                    ),
                )
            }
        } catch (e: Exception) {
            runOnUiThread {
                pending.result.error(
                    "FILE_READ_FAILED",
                    "Impossible de lire le fichier sélectionné.",
                    e.message,
                )
            }
        }
    }

    private fun queryDisplayName(uri: Uri): String? {
        return try {
            contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) cursor.getString(idx) else null
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun readUriBytesBounded(uri: Uri, maxBytes: Int): ByteArray? {
        contentResolver.openInputStream(uri)?.use { input ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                total += read
                if (total > maxBytes) {
                    return null
                }
                out.write(buffer, 0, read)
            }
            return out.toByteArray()
        }
        return ByteArray(0)
    }

    private fun detectMimeFromMagicBytes(bytes: ByteArray): String? {
        if (bytes.size >= 8 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte() &&
            bytes[4] == 0x0D.toByte() &&
            bytes[5] == 0x0A.toByte() &&
            bytes[6] == 0x1A.toByte() &&
            bytes[7] == 0x0A.toByte()
        ) {
            return "image/png"
        }
        if (bytes.size >= 3 &&
            bytes[0] == 0xFF.toByte() &&
            bytes[1] == 0xD8.toByte() &&
            bytes[2] == 0xFF.toByte()
        ) {
            return "image/jpeg"
        }
        if (bytes.size >= 12 &&
            bytes[0] == 0x52.toByte() &&
            bytes[1] == 0x49.toByte() &&
            bytes[2] == 0x46.toByte() &&
            bytes[3] == 0x46.toByte() &&
            bytes[8] == 0x57.toByte() &&
            bytes[9] == 0x45.toByte() &&
            bytes[10] == 0x42.toByte() &&
            bytes[11] == 0x50.toByte()
        ) {
            return "image/webp"
        }
        if (bytes.size >= 5 &&
            bytes[0] == 0x25.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x44.toByte() &&
            bytes[3] == 0x46.toByte() &&
            bytes[4] == 0x2D.toByte()
        ) {
            return "application/pdf"
        }
        return null
    }

    private fun compressImageToFit(rawBytes: ByteArray, maxBytes: Int): ByteArray? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sampleSize = 1
        while ((bounds.outWidth / sampleSize) > 1600 || (bounds.outHeight / sampleSize) > 1600) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        val bitmap = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, decodeOpts)
            ?: return null
        try {
            for (quality in intArrayOf(86, 76, 65, 52)) {
                val out = ByteArrayOutputStream()
                bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
                val result = out.toByteArray()
                if (result.size <= maxBytes) {
                    return result
                }
            }
            return null
        } finally {
            bitmap.recycle()
        }
    }

    private fun sanitizePickedFileName(raw: String, mimeType: String, fallbackBase: String): String {
        val baseOnly = raw.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
            .trim('_')
            .take(80)
            .ifEmpty { fallbackBase }
        val expectedExt = when (mimeType) {
            "image/png" -> ".png"
            "image/webp" -> ".webp"
            "application/pdf" -> ".pdf"
            else -> ".jpg"
        }
        val lower = baseOnly.lowercase()
        val hasMatchingExt = when (mimeType) {
            "image/jpeg" -> lower.endsWith(".jpg") || lower.endsWith(".jpeg")
            "image/png" -> lower.endsWith(".png")
            "image/webp" -> lower.endsWith(".webp")
            "application/pdf" -> lower.endsWith(".pdf")
            else -> false
        }
        return if (hasMatchingExt) {
            baseOnly
        } else {
            val stem = baseOnly.substringBeforeLast('.').ifEmpty { fallbackBase }
            "$stem$expectedExt"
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
        pendingPickerRequest?.let { pending ->
            try {
                pending.result.success(null)
            } catch (_: Exception) {
            }
        }
        pendingPickerRequest = null
        for (handle in openDocuments.keys.toList()) {
            closeHandle(handle)
        }
        pdfExecutor.shutdown()
        ioExecutor.shutdown()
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
