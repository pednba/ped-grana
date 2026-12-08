package com.pedconsultoria.grana

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Token do aparelho, cifrado com AES-256-GCM. A chave nasce e fica no Android Keystore (não sai do
 * hardware seguro); no SharedPreferences só ficam o IV e o texto cifrado. A chave não exige biometria
 * porque o envio em segundo plano (marco 2.2) precisa dela com a tela bloqueada.
 */
class TokenStore(context: Context) {
    private val prefs = context.getSharedPreferences("device", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    val deviceId: String get() = prefs.getString(K_ID, "") ?: ""

    fun save(deviceId: String, token: String) {
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val ct = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        prefs.edit()
            .putString(K_ID, deviceId)
            .putString(K_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString(K_TOKEN, Base64.encodeToString(ct, Base64.NO_WRAP))
            .apply()
    }

    /** Token em claro, só na memória de quem chama; null se não pareado ou se a chave sumiu. */
    fun token(): String? = runCatching {
        val iv = Base64.decode(prefs.getString(K_IV, null) ?: return null, Base64.NO_WRAP)
        val ct = Base64.decode(prefs.getString(K_TOKEN, null) ?: return null, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        String(cipher.doFinal(ct), Charsets.UTF_8)
    }.getOrNull()

    fun clear() {
        prefs.edit().clear().apply()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "ped_device_token"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val K_ID = "device_id"
        const val K_IV = "token_iv"
        const val K_TOKEN = "token_ct"
    }
}
