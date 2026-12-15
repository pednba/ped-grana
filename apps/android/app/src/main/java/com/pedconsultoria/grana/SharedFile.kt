package com.pedconsultoria.grana

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.IntentCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Arquivos recebidos pelo "Compartilhar" ou pelo "Abrir com" do Android (marco 2.5): faturas (.xlsx) ou extratos (.ofx) para
 * importar, um ou vários de uma vez (o Nubank gera um OFX por mês). Ficam só na memória do processo até a
 * página buscá-los (uma vez) e nunca vão para disco nem log.
 */
object SharedFile {
    private const val MAX_BYTES = 10 * 1024 * 1024
    /** Teto do lote inteiro (vai em base64 pela ponte com a página). */
    private const val MAX_TOTAL = 24 * 1024 * 1024
    const val MAX_FILES = 24
    private val NAME = Regex("(?i).+\\.(xlsx|ofx)$")

    private val pending = mutableListOf<JSONObject>()

    /** URIs recebidos neste intent (um no SEND e no VIEW, vários no SEND_MULTIPLE). */
    fun urisOf(intent: Intent?): List<Uri> =
        when (intent?.action) {
            Intent.ACTION_SEND ->
                listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE ->
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            // "Abrir com": o arquivo vem no próprio intent.
            Intent.ACTION_VIEW -> listOfNotNull(intent.data?.takeIf { it.scheme == "content" })
            else -> emptyList()
        }

    enum class Result { OK, TOO_BIG, UNSUPPORTED, FAILED }

    /** Lê os arquivos (fora da thread principal), troca o lote que esperava a página e diz como foi cada um. */
    fun receiveAll(context: Context, uris: List<Uri>): List<Result> {
        val batch = mutableListOf<JSONObject>()
        var total = 0L
        val results = uris.take(MAX_FILES).map { uri ->
            val (r, item) = read(context, uri)
            if (item == null) return@map r
            val size = item.getString("data").length.toLong()
            if (total + size > MAX_TOTAL * 4L / 3) return@map Result.TOO_BIG
            total += size
            batch.add(item)
            r
        }
        synchronized(pending) {
            pending.clear()
            pending.addAll(batch)
        }
        return results + List(maxOf(0, uris.size - MAX_FILES)) { Result.TOO_BIG }
    }

    private fun read(context: Context, uri: Uri): Pair<Result, JSONObject?> =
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
                !NAME.matches(name) -> Result.UNSUPPORTED to null
                size > MAX_BYTES -> Result.TOO_BIG to null
                else -> {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { it.readNBytesCompat(MAX_BYTES + 1) }
                    when {
                        bytes == null || bytes.isEmpty() -> Result.FAILED to null
                        bytes.size > MAX_BYTES -> Result.TOO_BIG to null
                        else ->
                            Result.OK to JSONObject()
                                .put("name", name.take(200))
                                .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    }
                }
            }
        } catch (_: Exception) {
            Result.FAILED to null
        }

    /** Página antiga: entrega um arquivo por vez (JSON com nome e base64) ou "" se não houver. */
    fun take(): String = synchronized(pending) { if (pending.isEmpty()) "" else pending.removeAt(0).toString() }

    /** Entrega o lote inteiro uma única vez (JSON array de {name, data}) ou "" se não houver. */
    fun takeAll(): String =
        synchronized(pending) {
            if (pending.isEmpty()) return ""
            val out = JSONArray(pending.toList())
            pending.clear()
            out.toString()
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
