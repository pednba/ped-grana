package com.pedconsultoria.grana

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Segredo da entrada por biometria (ver packages/api/src/device-keys.ts), cifrado com uma chave do Android
 * Keystore que só funciona depois de uma biometria forte, a cada uso, e que o Android invalida quando uma
 * digital ou rosto novo é cadastrado. No SharedPreferences ficam só o IV e o texto cifrado.
 */
class UnlockStore(context: Context) {
    private val prefs = context.getSharedPreferences("unlock", Context.MODE_PRIVATE)

    val enabled: Boolean get() = prefs.contains(K_CT)
    val deviceId: String get() = prefs.getString(K_ID, "") ?: ""

    private fun keyStore() = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    /** Cifra para guardar um segredo novo: recria a chave (a anterior deixa de valer). */
    fun encryptCipher(): Cipher {
        keyStore().deleteEntry(ALIAS)
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        } else {
            @Suppress("DEPRECATION")
            spec.setUserAuthenticationValidityDurationSeconds(-1)
        }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(spec.build())
        val key = gen.generateKey()
        return Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key) }
    }

    /** Cifra para abrir o segredo; null (e tudo apagado) se a chave sumiu ou foi invalidada. */
    fun decryptCipher(): Cipher? {
        val iv = prefs.getString(K_IV, null) ?: return null
        return try {
            val key = (keyStore().getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey as SecretKey?
                ?: throw KeyPermanentlyInvalidatedException()
            Cipher.getInstance(TRANSFORMATION).apply {
                init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
            }
        } catch (_: Exception) {
            clear()
            null
        }
    }

    /** Guarda o segredo com a cifra já liberada pela biometria. */
    fun save(cipher: Cipher, deviceId: String, secret: String) {
        val ct = cipher.doFinal(secret.toByteArray(Charsets.UTF_8))
        prefs.edit()
            .putString(K_ID, deviceId)
            .putString(K_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString(K_CT, Base64.encodeToString(ct, Base64.NO_WRAP))
            .apply()
    }

    /** Segredo em claro, só na memória de quem chama. */
    fun open(cipher: Cipher): String? = runCatching {
        val ct = Base64.decode(prefs.getString(K_CT, null) ?: return null, Base64.NO_WRAP)
        String(cipher.doFinal(ct), Charsets.UTF_8)
    }.getOrNull()

    fun clear() {
        prefs.edit().clear().apply()
        runCatching { keyStore().deleteEntry(ALIAS) }
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "ped_unlock"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val K_ID = "device_id"
        const val K_IV = "iv"
        const val K_CT = "ct"
    }
}
