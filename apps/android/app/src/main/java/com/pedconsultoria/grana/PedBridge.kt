package com.pedconsultoria.grana

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/** O que a ponte pede à tela (biometria e rede rodam na thread principal da Activity). */
interface BiometricHost {
    fun biometricAvailable(): Boolean
    fun enrollBiometric(deviceId: String, secret: String)
    fun biometricUnlock()
}

/**
 * `window.PedAndroid` (ver apps/web/src/screens/Devices.tsx). Mínima: nome do aparelho, ID pareado,
 * receber o token e a entrada por biometria. Só responde enquanto a página aberta é a do servidor
 * (`trusted`); o token e o segredo da biometria nunca voltam para o JavaScript.
 */
class PedBridge(
    private val context: Context,
    private val store: TokenStore,
    private val unlock: UnlockStore,
    private val host: BiometricHost,
    private val trusted: () -> Boolean,
) {
    @JavascriptInterface
    fun deviceName(): String {
        val name = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
        return (name?.takeIf { it.isNotBlank() } ?: "${Build.MANUFACTURER} ${Build.MODEL}").take(60)
    }

    @JavascriptInterface
    fun pairedDeviceId(): String = if (trusted()) store.deviceId else ""

    @JavascriptInterface
    fun pair(deviceId: String, token: String) {
        if (!trusted() || !Pairing.valid(deviceId, token)) return
        store.save(deviceId, token)
        captureSettings.revoked = false
        CaptureSender.schedule(context)
    }

    // Leitura de notificações (marco 2.2). Nada do conteúdo passa pela ponte: só a configuração e contagens.
    private val captureSettings by lazy { CaptureSettings(context) }

    /**
     * JSON com o estado da captura: acesso às notificações ligado, apps marcados, apps vistos recentemente
     * (pacote, nome e hora), itens na fila, último envio, revogado e se o app está fora da economia de bateria.
     */
    @JavascriptInterface
    fun captureStatus(): String {
        if (!trusted()) return "{}"
        // Cada parte isolada: uma falha (ex.: API de bateria do fabricante) não esconde o resto.
        // Em "errors" vai só o tipo da exceção, nunca conteúdo de notificação.
        val errors = JSONArray()
        fun <T> part(name: String, default: T, f: () -> T): T = runCatching(f).getOrElse {
            errors.put("$name: ${it.javaClass.simpleName}")
            default
        }
        val pm = context.packageManager
        val label = { pkg: String ->
            runCatching { pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() }.getOrNull()
        }
        val seen = part("seen", JSONArray()) {
            JSONArray().apply {
                captureSettings.seen.entries.sortedByDescending { it.value }.forEach { (pkg, at) ->
                    put(JSONObject().put("packageName", pkg).put("label", label(pkg) ?: pkg).put("lastSeenAt", at))
                }
            }
        }
        val o = JSONObject()
        o.put("listenerEnabled", part("listener", false) {
            NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
        })
        o.put("selected", part("selected", JSONArray()) { JSONArray(captureSettings.selected.sorted()) })
        o.put("seen", seen)
        o.put("queued", part("queue", 0) { CaptureQueue(context).size })
        o.put("lastSentAt", part("lastSent", 0L) { captureSettings.lastSentAt }.takeIf { it > 0 } ?: JSONObject.NULL)
        o.put("revoked", part("revoked", false) { captureSettings.revoked })
        o.put("batteryUnrestricted", part("battery", true) {
            context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
        })
        o.put("restrictedSettings", Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
        o.put("errors", errors)
        return o.toString()
    }

    /** Lista (JSON) dos pacotes cujas notificações serão capturadas. */
    @JavascriptInterface
    fun setCaptureApps(json: String) {
        if (!trusted()) return
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return
        captureSettings.selected = (0 until arr.length()).map { arr.optString(it) }.filter { it.isNotEmpty() }.take(50).toSet()
    }

    /** Abre a tela do Android onde o usuário liga o acesso às notificações para o PED Grana. */
    @JavascriptInterface
    fun openNotificationAccess() {
        if (!trusted()) return
        val detail = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                ComponentName(context, CaptureListener::class.java).flattenToString(),
            )
        } else null
        open(detail, Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
    }

    /** Informações do app: no Android 13+, o menu ⋮ tem "Permitir configurações restritas". */
    @JavascriptInterface
    fun openAppInfo() {
        if (!trusted()) return
        open(openAppInfoIntent())
    }

    /** Lista de otimização de bateria (sem pedir a permissão de isenção direta, restrita pela Google Play). */
    @JavascriptInterface
    fun openBatterySettings() {
        if (!trusted()) return
        open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), openAppInfoIntent())
    }

    /** Tenta mandar agora o que está na fila. */
    @JavascriptInterface
    fun sendCapturesNow() {
        if (!trusted() || store.deviceId.isEmpty()) return
        captureSettings.revoked = false
        CaptureSender.schedule(context, now = true)
    }

    private fun openAppInfoIntent() =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.packageName))

    private fun open(vararg intents: Intent?) {
        for (i in intents.filterNotNull()) {
            if (runCatching { context.startActivity(i) }.isSuccess) return
        }
    }

    /** Há biometria forte cadastrada no aparelho. */
    @JavascriptInterface
    fun biometricAvailable(): Boolean = trusted() && host.biometricAvailable()

    /** A entrada por biometria está ativa para o aparelho pareado agora. */
    @JavascriptInterface
    fun biometricEnabled(): Boolean =
        trusted() && unlock.enabled && unlock.deviceId.isNotEmpty() && unlock.deviceId == store.deviceId

    /** Recebe o segredo (uma vez) e o guarda atrás da biometria; o resultado chega no evento `ped-biometric`. */
    @JavascriptInterface
    fun enableBiometric(secret: String) {
        val id = store.deviceId
        if (!trusted() || id.isEmpty() || !Pairing.SECRET.matches(secret)) return
        host.enrollBiometric(id, secret)
    }

    @JavascriptInterface
    fun disableBiometric() {
        if (trusted()) unlock.clear()
    }

    /** Arquivo recebido pelo "Compartilhar" (JSON com nome e base64), entregue uma vez; "" se não houver. */
    @JavascriptInterface
    fun takeSharedFile(): String = if (trusted()) SharedFile.take() else ""

    /** Todos os arquivos recebidos de uma vez (JSON array de {name, data}), entregues uma vez; "" se não houver. */
    @JavascriptInterface
    fun takeSharedFiles(): String = if (trusted()) SharedFile.takeAll() else ""

    /** Pede a biometria e entra no servidor; o resultado chega no evento `ped-biometric`. */
    @JavascriptInterface
    fun biometricUnlock() {
        if (biometricEnabled()) host.biometricUnlock()
    }
}

object Pairing {
    private val ID = Regex("^[0-9A-HJKMNP-TV-Z]{26}$")
    private val TOKEN = Regex("^[A-Za-z0-9_-]{20,200}$")
    val SECRET = Regex("^[A-Za-z0-9_-]{43}$")
    fun valid(deviceId: String, token: String) = ID.matches(deviceId) && TOKEN.matches(token)
}
