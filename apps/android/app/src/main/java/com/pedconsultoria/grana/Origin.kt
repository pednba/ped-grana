package com.pedconsultoria.grana

import java.net.URI

/** Origem (esquema + host + porta) de uma URL; a WebView só navega dentro da origem do servidor. */
object Origin {
    fun of(url: String?): String? = runCatching {
        val u = URI(url ?: return null)
        val scheme = u.scheme?.lowercase() ?: return null
        val host = u.host?.lowercase() ?: return null
        val port = if (u.port != -1) u.port else when (scheme) {
            "https" -> 443
            "http" -> 80
            else -> return null
        }
        "$scheme://$host:$port"
    }.getOrNull()

    fun same(url: String?, base: String): Boolean = of(url)?.let { it == of(base) } ?: false
}
