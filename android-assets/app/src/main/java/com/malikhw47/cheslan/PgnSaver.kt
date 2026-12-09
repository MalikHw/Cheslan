package com.malikhw47.cheslan

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.provider.MediaStore
import android.webkit.JavascriptInterface

// lets the webview drop a .pgn into the public Downloads folder (exposed to JS as `CheslanFiles`).
class PgnSaver(private val ctx: Context) {
    @JavascriptInterface
    fun savePgn(name: String, text: String): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ""
        return try {
            val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(90).ifEmpty { "cheslan-game.pgn" }
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safe)
                put(MediaStore.Downloads.MIME_TYPE, "application/x-chess-pgn")
                put(MediaStore.Downloads.RELATIVE_PATH, "Download/")
            }
            val uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return ""
            ctx.contentResolver.openOutputStream(uri)?.use { it.write(text.toByteArray(Charsets.UTF_8)) } ?: return ""
            "Downloads/$safe"
        } catch (e: Exception) {
            ""
        }
    }
}