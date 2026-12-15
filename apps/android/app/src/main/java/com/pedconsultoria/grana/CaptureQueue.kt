package com.pedconsultoria.grana

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Fila das notificações capturadas até o servidor confirmar o recebimento. Um arquivo por item em
 * `noBackupFilesDir/captures`, cifrado com AES-256-GCM; a chave fica no Android Keystore e não exige
 * biometria, porque o envio roda em segundo plano com a tela bloqueada. Nada do conteúdo vai para o log.
 */
class CaptureQueue(context: Context) {
    private val dir = File(context.noBackupFilesDir, "captures").apply { mkdirs() }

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

    private fun files() = dir.listFiles { f -> f.name.endsWith(EXT) }.orEmpty().sortedBy { it.name }

    val size: Int get() = files().size

    /** Guarda o item; false se a fila está cheia (o servidor ficou muito tempo fora). */
    @Synchronized
    fun add(item: CaptureItem): Boolean {
        if (size >= MAX) return false
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val ct = cipher.doFinal(item.toJson().toString().toByteArray(Charsets.UTF_8))
        val tmp = File(dir, "${item.id}.tmp")
        tmp.writeBytes(cipher.iv + ct)
        return tmp.renameTo(File(dir, item.id + EXT))
    }

    /** Os mais antigos primeiro. Arquivo ilegível (chave perdida) é descartado. */
    fun peek(limit: Int): List<CaptureItem> = files().take(limit).mapNotNull { f ->
        runCatching {
            val bytes = f.readBytes()
            val cipher = Cipher.getInstance(TRANSFORMATION)
                .apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV)) }
            CaptureItem.fromJson(JSONObject(String(cipher.doFinal(bytes, IV, bytes.size - IV), Charsets.UTF_8)))
        }.getOrElse {
            f.delete()
            null
        }
    }

    fun remove(ids: Collection<String>) {
        ids.forEach { File(dir, it + EXT).delete() }
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "ped_capture_queue"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val EXT = ".bin"
        const val IV = 12
        const val MAX = 5000
    }
}
