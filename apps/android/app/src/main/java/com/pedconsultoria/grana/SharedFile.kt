package com.pedconsultoria.grana

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.IntentCompat
import org.json.JSONObject

/**
 * Arquivo recebido pelo "Compartilhar" do Android (marco 2.5): fatura (.xlsx) ou extrato (.ofx) para
 * importar. Fica só na memória do processo até a página buscá-lo (uma vez) e nunca vai para disco nem log.
 */
object SharedFile {
    private const val MAX_BYTES = 10 * 1024 * 1024
    private val NAME = Regex("(?i).+\\.(xlsx|ofx)$")

    @Volatile private var pending: JSONObject? = null

    /** URI compartilhado neste intent, se houver. */
    fun uriOf(intent: Intent?): Uri? =
        if (intent?.action == Intent.ACTION_SEND) {
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            null
        }

    enum class Result { OK, TOO_BIG, UNSUPPORTED, FAILED }

    /** Lê o arquivo (fora da thread principal) e o deixa esperando a página. */
    fun receive(context: Context, uri: Uri): Result =
        try {
            var name = "arquivo"
            var size = -1L
            context.contentResolver.query(uri, null, null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = c.getString(it) ?: name }
                    c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
                }
            }
            when {
                !NAME.matches(name) -> Result.UNSUPPORTED
                size > MAX_BYTES -> Result.TOO_BIG
                else -> {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readNBytesCompat(MAX_BYTES + 1) }
                    when {
                        bytes == null || bytes.isEmpty() -> Result.FAILED
                        bytes.size > MAX_BYTES -> Result.TOO_BIG
                        else -> {
                            pending = JSONObject()
                                .put("name", name.take(200))
                                .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
                            Result.OK
                        }
                    }
                }
            }
        } catch (_: Exception) {
            Result.FAILED
        }

    /** Entrega o arquivo à página uma única vez (JSON com nome e base64) ou "" se não houver. */
    fun take(): String {
        val p = pending ?: return ""
        pending = null
        return p.toString()
    }

    private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        while (out.size() < limit) {
            val n = read(buf, 0, minOf(buf.size, limit - out.size()))
            if (n < 0) break
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }
}
