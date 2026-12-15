package com.pedconsultoria.grana

import android.content.Context
import org.json.JSONObject

/**
 * O que capturar: só os apps marcados pelo usuário. Também guarda quais apps postaram notificações
 * recentemente (só o nome do pacote e a hora, nunca o conteúdo), para sugerir na lista de escolha.
 */
class CaptureSettings(context: Context) {
    private val prefs = context.getSharedPreferences("capture", Context.MODE_PRIVATE)

    var selected: Set<String>
        get() = prefs.getStringSet(K_SELECTED, emptySet())!!.toSet()
        set(v) {
            prefs.edit().putStringSet(K_SELECTED, v.filter(CaptureItem::validPackage).toSet()).apply()
        }

    /** Pacote → última vez que postou (ms). Os mais recentes, até [SEEN_MAX]. */
    val seen: Map<String, Long>
        get() = runCatching {
            val o = JSONObject(prefs.getString(K_SEEN, "{}")!!)
            o.keys().asSequence().associateWith { o.getLong(it) }
        }.getOrDefault(emptyMap())

    fun markSeen(pkg: String, at: Long) {
        val m = seen.toMutableMap()
        m[pkg] = at
        val keep = m.entries.sortedByDescending { it.value }.take(SEEN_MAX)
        prefs.edit().putString(K_SEEN, JSONObject().apply { keep.forEach { put(it.key, it.value) } }.toString()).apply()
    }

    /** O servidor recusou o token (aparelho revogado): o envio para até parear de novo. */
    var revoked: Boolean
        get() = prefs.getBoolean(K_REVOKED, false)
        set(v) {
            prefs.edit().putBoolean(K_REVOKED, v).apply()
        }

    var lastSentAt: Long
        get() = prefs.getLong(K_LAST_SENT, 0)
        set(v) {
            prefs.edit().putLong(K_LAST_SENT, v).apply()
        }

    private companion object {
        const val K_SELECTED = "selected"
        const val K_SEEN = "seen"
        const val K_REVOKED = "revoked"
        const val K_LAST_SENT = "last_sent"
        const val SEEN_MAX = 30
    }
}
