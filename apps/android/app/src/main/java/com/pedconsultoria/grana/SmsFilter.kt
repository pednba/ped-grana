package com.pedconsultoria.grana

/**
 * SMS chegam pela notificação do app de mensagens (sem a permissão de ler SMS). Desse app só passa o que é
 * aviso de banco: remetente com número curto (ex.: 29040) e texto que começa pelo nome do banco ("Itau:",
 * "Nubank:"). Códigos de verificação ficam no aparelho mesmo assim. O resto (conversas pessoais) nem entra
 * na fila.
 */
object SmsFilter {
    val MESSAGING_PACKAGES = setOf(
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
    )
    private val SHORT_CODE = Regex("^\\d{3,7}$")
    private val BANK_PREFIX = Regex("^(ita[uú]|nubank|nu pagamentos)[^:\\n]{0,30}:", RegexOption.IGNORE_CASE)
    private val CODE = Regex("c[oó]digo|senha|token|\\botp\\b|n[aã]o (compartilhe|informe)", RegexOption.IGNORE_CASE)

    fun isMessaging(pkg: String) = pkg in MESSAGING_PACKAGES

    fun allow(sender: CharSequence?, body: CharSequence?): Boolean {
        val s = sender?.toString()?.replace(Regex("[\\s-]"), "").orEmpty()
        val b = body?.toString()?.trim().orEmpty()
        return SHORT_CODE.matches(s) && BANK_PREFIX.containsMatchIn(b) && !CODE.containsMatchIn(b)
    }
}
