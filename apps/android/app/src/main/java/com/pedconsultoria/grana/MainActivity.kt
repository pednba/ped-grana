package com.pedconsultoria.grana

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * Casca do PED Grana (Fase 2, marco 2.1): a mesma UI do servidor numa WebView presa à origem dele,
 * atrás do bloqueio do aparelho (digital, rosto ou PIN) ao abrir e ao voltar depois de [RELOCK_MS].
 * A senha do app é pedida pelo próprio servidor; com a entrada por biometria ativa (UnlockStore), a digital
 * do bloqueio também abre a sessão no servidor, sem digitar a senha.
 */
class MainActivity : AppCompatActivity(), BiometricHost {
    private val tokenStore by lazy { TokenStore(this) }
    private val unlockStore by lazy { UnlockStore(this) }
    private val io = Executors.newSingleThreadExecutor()
    private val server = BuildConfig.SERVER_URL
    private lateinit var web: WebView
    private lateinit var lock: LinearLayout
    private lateinit var lockText: TextView
    private lateinit var offline: LinearLayout
    private lateinit var offlineText: TextView
    private var unlocked = false
    private var loaded = false
    private var backgroundAt = 0L
    private var rendererGone = false
    private val main = Handler(Looper.getMainLooper())
    private val slowLoad = Runnable { showError(getString(R.string.slow)) }

    /** URL da página aberta (atualizada na thread principal, lida pela ponte JS). */
    @Volatile private var currentUrl: String? = null

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
        fileCallback = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Captura de tela liberada (pedido do usuário). A miniatura nos apps recentes continua escondida
        // (Android 13+), para os valores não aparecerem ao alternar entre apps.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(false)

        web = buildWebView()
        lock = panel().also { p ->
            lockText = text(getString(R.string.unlock_subtitle))
            p.addView(text(getString(R.string.app_name), 24f))
            p.addView(lockText)
            p.addView(button(getString(R.string.unlock_button)) { unlock() })
        }
        offline = panel().also { p ->
            offlineText = text(getString(R.string.offline))
            p.addView(offlineText)
            p.addView(button(getString(R.string.retry)) {
                offline.visibility = View.GONE
                when {
                    rendererGone -> recreate()
                    web.url == null -> load()
                    else -> web.reload()
                }
            })
            p.visibility = View.GONE
        }
        setContentView(FrameLayout(this).apply {
            addView(web)
            addView(offline)
            addView(lock)
        })

        if (savedInstanceState == null) receiveShare(intent)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // O app web fecha a folha aberta ou volta ao Início (`window.pedBack()`); sem nada a
                // fechar, segue o histórico do WebView e, por fim, sai.
                web.evaluateJavascript("(window.pedBack && window.pedBack()) === true") { handled ->
                    if (handled == "true") return@evaluateJavascript
                    if (web.canGoBack()) web.goBack() else finish()
                }
            }
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receiveShare(intent)
    }

    /** Faturas ou extratos compartilhados por outro app (2.5): lê e avisa a página, que abre a importação. */
    private fun receiveShare(intent: Intent?) {
        val uris = SharedFile.urisOf(intent)
        if (uris.isEmpty()) return
        io.execute {
            val results = SharedFile.receiveAll(applicationContext, uris)
            runOnUiThread {
                val ok = results.count { it == SharedFile.Result.OK }
                if (ok > 0 && loaded && Origin.same(currentUrl, server)) {
                    web.evaluateJavascript("window.dispatchEvent(new Event('ped-share'))", null)
                }
                val skipped = results.size - ok
                when {
                    skipped == 0 -> Unit
                    results.size > 1 ->
                        Toast.makeText(
                            this,
                            resources.getQuantityString(R.plurals.share_skipped, skipped, skipped),
                            Toast.LENGTH_LONG,
                        ).show()
                    results[0] == SharedFile.Result.TOO_BIG -> toast(R.string.share_too_big)
                    results[0] == SharedFile.Result.UNSUPPORTED -> toast(R.string.share_unsupported)
                    else -> toast(R.string.share_failed)
                }
            }
        }
    }

    private fun toast(id: Int) = Toast.makeText(this, getString(id), Toast.LENGTH_LONG).show()

    override fun onStart() {
        super.onStart()
        if (!unlocked || (backgroundAt > 0 && SystemClock.elapsedRealtime() - backgroundAt > RELOCK_MS)) {
            unlocked = false
            lock.visibility = View.VISIBLE
            unlock()
        }
    }

    override fun onStop() {
        super.onStop()
        backgroundAt = SystemClock.elapsedRealtime()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        main.removeCallbacks(slowLoad)
        io.shutdownNow()
        web.destroy()
        super.onDestroy()
    }

    // ---- Bloqueio ----

    private fun unlock() {
        val bio = unlockStore.enabled && unlockStore.deviceId == tokenStore.deviceId && biometricAvailable()
        if (bio) cryptoPrompt(fromGate = true) else plainGate()
    }

    private fun gateOpened() {
        unlocked = true
        backgroundAt = 0
        lock.visibility = View.GONE
    }

    private fun loadOnce() {
        if (!loaded) {
            loaded = true
            load()
        }
    }

    private fun plainGate() {
        val authenticators = BIOMETRIC_WEAK or DEVICE_CREDENTIAL
        if (BiometricManager.from(this).canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            // Sem bloqueio de tela não há como proteger o app: não abre.
            lockText.text = getString(R.string.no_lock)
            return
        }
        lockText.text = getString(R.string.unlock_subtitle)
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                gateOpened()
                loadOnce()
            }
        })
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle(getString(R.string.unlock_title))
                .setSubtitle(getString(R.string.unlock_subtitle))
                .setAllowedAuthenticators(authenticators)
                .build(),
        )
    }

    // ---- Entrada por biometria ----

    override fun biometricAvailable() =
        BiometricManager.from(this).canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS

    /**
     * Digital que abre o segredo e entra no servidor. Vinda do bloqueio ([fromGate]), também destrava a tela,
     * e "usar PIN ou padrão" volta ao bloqueio comum (aí o servidor pede a senha).
     */
    private fun cryptoPrompt(fromGate: Boolean) {
        val cipher = unlockStore.decryptCipher()
        if (cipher == null) {
            notifyJs("unlock", false, "invalidated")
            if (fromGate) plainGate()
            return
        }
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                if (fromGate) gateOpened()
                val secret = result.cryptoObject?.cipher?.let { unlockStore.open(it) }
                if (secret == null) {
                    unlockStore.clear()
                    afterDeviceUnlock(false, "invalidated")
                    return
                }
                postDeviceUnlock(unlockStore.deviceId, secret)
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                if (fromGate && errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON) plainGate()
                else if (!fromGate) notifyJs("unlock", false, "canceled")
            }
        })
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle(getString(R.string.unlock_title))
                .setSubtitle(getString(R.string.bio_unlock_subtitle))
                .setAllowedAuthenticators(BIOMETRIC_STRONG)
                .setNegativeButtonText(getString(if (fromGate) R.string.use_device_lock else R.string.cancel))
                .build(),
            BiometricPrompt.CryptoObject(cipher),
        )
    }

    /** POST /api/auth/device-unlock fora da WebView; o cookie de sessão volta para o CookieManager dela. */
    private fun postDeviceUnlock(deviceId: String, secret: String) {
        val url = server.trimEnd('/') + "/api/auth/device-unlock"
        io.execute {
            var cookies: List<String> = emptyList()
            val code = runCatching {
                val c = URL(url).openConnection() as HttpURLConnection
                try {
                    c.requestMethod = "POST"
                    c.connectTimeout = 10_000
                    c.readTimeout = 15_000
                    c.doOutput = true
                    c.setRequestProperty("Content-Type", "application/json")
                    c.setRequestProperty("x-ped-request", "1")
                    c.outputStream.use {
                        it.write(JSONObject().put("deviceId", deviceId).put("secret", secret).toString().toByteArray())
                    }
                    val status = c.responseCode
                    cookies = c.headerFields.entries
                        .filter { it.key.equals("Set-Cookie", ignoreCase = true) }
                        .flatMap { it.value }
                    status
                } finally {
                    c.disconnect()
                }
            }.getOrDefault(-1)
            main.post {
                when (code) {
                    200 -> {
                        val cm = CookieManager.getInstance()
                        cookies.forEach { cm.setCookie(server, it) }
                        cm.flush()
                        afterDeviceUnlock(true, null)
                    }
                    401 -> {
                        // Aparelho revogado, backup restaurado ou envelope apagado: a senha volta a ser o caminho.
                        unlockStore.clear()
                        Toast.makeText(this, getString(R.string.bio_revoked), Toast.LENGTH_LONG).show()
                        afterDeviceUnlock(false, "revoked")
                    }
                    else -> afterDeviceUnlock(false, if (code == -1) "network" else "http_$code")
                }
            }
        }
    }

    private fun afterDeviceUnlock(ok: Boolean, reason: String?) {
        if (!loaded) loadOnce() else notifyJs("unlock", ok, reason)
    }

    override fun enrollBiometric(deviceId: String, secret: String) = runOnUiThread {
        val cipher = runCatching { unlockStore.encryptCipher() }.getOrNull()
        if (cipher == null) {
            notifyJs("enable", false, "keystore")
            return@runOnUiThread
        }
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                val c = result.cryptoObject?.cipher
                val ok = c != null && runCatching { unlockStore.save(c, deviceId, secret) }.isSuccess
                if (!ok) unlockStore.clear()
                notifyJs("enable", ok, if (ok) null else "keystore")
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                unlockStore.clear()
                notifyJs("enable", false, "canceled")
            }
        })
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle(getString(R.string.bio_enable_title))
                .setSubtitle(getString(R.string.bio_enable_subtitle))
                .setAllowedAuthenticators(BIOMETRIC_STRONG)
                .setNegativeButtonText(getString(R.string.cancel))
                .build(),
            BiometricPrompt.CryptoObject(cipher),
        )
    }

    override fun biometricUnlock() = runOnUiThread { cryptoPrompt(fromGate = false) }

    /** Resultado para a página (evento `ped-biometric`), só se ela for a do servidor. */
    private fun notifyJs(action: String, ok: Boolean, reason: String?) {
        if (!Origin.same(currentUrl, server)) return
        val detail = JSONObject().put("action", action).put("ok", ok).put("reason", reason ?: JSONObject.NULL)
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('ped-biometric',{detail:$detail}))", null)
    }

    // ---- WebView ----

    /** Carrega o servidor; se nada terminar de carregar em [SLOW_MS], explica em vez de ficar em branco. */
    private fun load() {
        main.removeCallbacks(slowLoad)
        main.postDelayed(slowLoad, SLOW_MS)
        web.loadUrl(server)
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun buildWebView() = WebView(this).apply {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            userAgentString = "$userAgentString PedGranaAndroid/${BuildConfig.VERSION_NAME}" +
                (if (BuildConfig.DISTRIBUTION == "play") " PedGranaStore/play" else "")
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
        addJavascriptInterface(
            PedBridge(context, tokenStore, unlockStore, this@MainActivity) { Origin.same(currentUrl, server) },
            "PedAndroid",
        )

        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (Origin.same(url, server)) return false
                // Fora do servidor (ex.: autorização do Google Drive): abre no navegador, nunca aqui dentro.
                if (request.isForMainFrame && (url.startsWith("https://") || url.startsWith("mailto:"))) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
                    } catch (_: ActivityNotFoundException) {
                    }
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                currentUrl = url
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                currentUrl = url
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    showError(getString(R.string.offline) + "\n(" + error.errorCode + ": " + error.description + ")")
                }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) showError(getString(R.string.http_error, response.statusCode))
            }

            // Certificado recusado: nunca prossegue; mostra o motivo em vez de deixar a tela em branco.
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                val issuer = error.certificate?.issuedBy?.cName.orEmpty()
                showError(getString(R.string.ssl_error, "${error.primaryError}${if (issuer.isNotEmpty()) ", ${getString(R.string.ssl_issuer, issuer)}" else ""}"))
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                rendererGone = true
                showError(getString(R.string.renderer_gone))
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                main.removeCallbacks(slowLoad)
                currentUrl = url
            }
        }

        webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    // Sem tipo pedido (importação): qualquer arquivo. O .ofx costuma vir como "BIN" e o
                    // filtro padrão do WebView o deixava cinza.
                    val any = params.acceptTypes.all { it.isBlank() }
                    pickFile.launch(
                        if (any) {
                            Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        } else {
                            params.createIntent()
                        },
                    )
                    true
                } catch (_: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }
        }

        // Downloads do servidor (backups, exportação, APK novo) com o cookie da sessão, pelo DownloadManager.
        setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (!Origin.same(url, server)) return@setDownloadListener
            val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val req = DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                .addRequestHeader("User-Agent", userAgent)
                .setMimeType(mimeType)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            getSystemService(DownloadManager::class.java).enqueue(req)
            Toast.makeText(this@MainActivity, getString(R.string.downloading), Toast.LENGTH_LONG).show()
        }
    }

    // ---- Telas simples (bloqueio, sem conexão) ----

    private fun showError(message: String) {
        main.removeCallbacks(slowLoad)
        offlineText.text = "$message\n\nv${BuildConfig.VERSION_NAME}"
        offline.visibility = View.VISIBLE
    }

    private fun panel() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        setPadding(dp(32), dp(32), dp(32), dp(32))
        setBackgroundColor(ContextCompat.getColor(context, R.color.bg))
        isClickable = true // não deixa o toque passar para a WebView
        layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    }

    private fun text(s: String, size: Float = 16f) = TextView(this).apply {
        text = s
        textSize = size
        gravity = Gravity.CENTER
        setTextColor(ContextCompat.getColor(context, R.color.brand))
        setPadding(0, 0, 0, dp(16))
    }

    private fun button(s: String, onClick: () -> Unit) = Button(this).apply {
        text = s
        setOnClickListener { onClick() }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private companion object {
        const val RELOCK_MS = 3 * 60 * 1000L
        const val SLOW_MS = 20 * 1000L
    }
}
