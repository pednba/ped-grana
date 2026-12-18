package com.pedconsultoria.grana

import org.json.JSONObject
import java.security.SecureRandom
import java.time.Instant

/** ULID (26 caracteres, Crockford base32): 48 bits de tempo + 80 aleatórios. Ordena pela hora. */
object Ulid {
    private const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    private val random = SecureRandom()

    fun next(now: Long = System.currentTimeMillis()): String {
        val rnd = ByteArray(10).also { random.nextBytes(it) }
        val sb = StringBuilder(26)
        for (i in 9 downTo 0) sb.append(ALPHABET[((now ushr (i * 5)) and 31L).toInt()])
        // 80 bits aleatórios = 16 caracteres de 5 bits.
        var acc = 0L
        var bits = 0
        for (b in rnd) {
            acc = (acc shl 8) or (b.toLong() and 0xFF)
            bits += 8
            while (bits >= 5) {
                bits -= 5
                sb.append(ALPHABET[((acc ushr bits) and 31L).toInt()])
            }
        }
        return sb.toString()
    }
}

/** Uma notificação capturada, no formato de `POST /api/captures` (ver packages/shared/src/capture.ts). */
data class CaptureItem(
    val id: String,
    val packageName: String,
    val postedAt: Long,
    val title: String,
    val text: String,
    val bigText: String?,
    val subText: String?,
    /** Horário original da notificação (`Notification.when`): não muda quando o app a republica. */
    val `when`: Long? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("packageName", packageName)
        .put("postedAt", Instant.ofEpochMilli(postedAt).toString())
        .put("title", title)
        .put("text", text)
        .apply {
            bigText?.let { put("bigText", it) }
            subText?.let { put("subText", it) }
            `when`?.let { put("when", it) }
        }

    companion object {
        private val PACKAGE = Regex("^[A-Za-z0-9_.]{1,200}$")

        fun validPackage(p: String) = PACKAGE.matches(p)

        /**
         * Monta o item a partir dos textos da notificação, com os limites do servidor. Null quando não há
         * texto (nada a interpretar) ou o pacote tem nome inválido.
         */
        fun of(
            packageName: String,
            postedAt: Long,
            title: CharSequence?,
            text: CharSequence?,
            bigText: CharSequence?,
            subText: CharSequence?,
            `when`: Long? = null,
            id: String = Ulid.next(postedAt),
        ): CaptureItem? {
            if (!validPackage(packageName)) return null
            val t = title?.toString()?.trim().orEmpty().take(500)
            val x = text?.toString()?.trim().orEmpty().take(4000)
            val big = bigText?.toString()?.trim()?.take(4000)?.takeIf { it.isNotEmpty() && it != x }
            val sub = subText?.toString()?.trim()?.take(500)?.takeIf { it.isNotEmpty() }
            if (t.isEmpty() && x.isEmpty() && big == null) return null
            return CaptureItem(id, packageName, postedAt, t, x, big, sub, `when`?.takeIf { it > 0 })
        }

        fun fromJson(o: JSONObject) = CaptureItem(
            id = o.getString("id"),
            packageName = o.getString("packageName"),
            postedAt = Instant.parse(o.getString("postedAt")).toEpochMilli(),
            title = o.optString("title"),
            text = o.optString("text"),
            bigText = if (o.has("bigText")) o.getString("bigText") else null,
            subText = if (o.has("subText")) o.getString("subText") else null,
            `when` = if (o.has("when")) o.getLong("when") else null,
        )
    }
}
