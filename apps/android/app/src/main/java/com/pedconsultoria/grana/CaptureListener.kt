package com.pedconsultoria.grana

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Lê as notificações dos apps que o usuário marcou (Samsung Wallet, bancos) e põe na fila cifrada.
 * O sistema só entrega notificações depois que o usuário liga o acesso nas configurações do Android.
 * Dos outros apps, guarda só o nome do pacote (para sugerir na lista); o conteúdo é ignorado.
 * Do app de mensagens, só avisos de banco ([SmsFilter]). Nada do conteúdo vai para o log.
 */
class CaptureListener : NotificationListenerService() {
    private val settings by lazy { CaptureSettings(this) }
    private val queue by lazy { CaptureQueue(this) }
    private val tokens by lazy { TokenStore(this) }

    override fun onListenerConnected() {
        // Ao religar (reinício do aparelho, atualização do app), manda o que ficou pendente.
        if (queue.size > 0) CaptureSender.schedule(this)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return
        settings.markSeen(pkg, sbn.postTime)
        if (pkg !in settings.selected) return
        if (tokens.deviceId.isEmpty() || settings.revoked) return
        val n = sbn.notification ?: return
        // Resumo de grupo e notificação fixa (progresso, "conectado") não são compras.
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        if (sbn.isOngoing) return
        val e = n.extras ?: return
        if (SmsFilter.isMessaging(pkg) &&
            !SmsFilter.allow(
                e.getCharSequence(Notification.EXTRA_TITLE),
                e.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: e.getCharSequence(Notification.EXTRA_TEXT),
            )
        ) return
        val item = CaptureItem.of(
            packageName = pkg,
            postedAt = sbn.postTime,
            title = e.getCharSequence(Notification.EXTRA_TITLE),
            text = e.getCharSequence(Notification.EXTRA_TEXT),
            bigText = e.getCharSequence(Notification.EXTRA_BIG_TEXT),
            subText = e.getCharSequence(Notification.EXTRA_SUB_TEXT),
            `when` = n.`when`,
        ) ?: return
        if (runCatching { queue.add(item) }.getOrDefault(false)) CaptureSender.schedule(this)
    }
}
