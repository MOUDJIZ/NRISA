package app.nrisa.nrisa_mobile

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class MainActivity : FlutterFragmentActivity() {
    private data class OpenPdfHandle(
        val renderer: PdfRenderer,
        val descriptor: ParcelFileDescriptor,
        val lock: Any = Any(),
    )

    private val openDocuments = ConcurrentHashMap<String, OpenPdfHandle>()
    private val pdfExecutor = Executors.newSingleThreadExecutor()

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
        for (handle in openDocuments.keys.toList()) {
            closeHandle(handle)
        }
        pdfExecutor.shutdown()
        super.onDestroy()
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
