package com.pedconsultoria.grana

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

/**
 * Esvazia a fila em `POST /api/captures`, em lotes de até 100. Só apaga o que o servidor confirmou (ack).
 * Servidor trancado (503) ou fora do ar: tenta de novo mais tarde (o WorkManager espera rede e aumenta o
 * intervalo, que chega a horas; por isso há também uma tentativa periódica a cada 15 min). Token recusado
 * (401): o aparelho foi revogado; para até parear de novo.
 */
class CaptureSender(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        val settings = CaptureSettings(ctx)
        val queue = CaptureQueue(ctx)
        val token = TokenStore(ctx).token() ?: return Result.success()
        if (settings.revoked) return Result.success()
        repeat(MAX_BATCHES) {
            val items = queue.peek(BATCH)
            if (items.isEmpty()) return Result.success()
            when (val r = post(token, items)) {
                is Outcome.Acked -> {
                    queue.remove(r.ids)
                    settings.lastSentAt = System.currentTimeMillis()
                    if (r.ids.isEmpty()) return Result.retry()
                }
                Outcome.Revoked -> {
                    settings.revoked = true
                    return Result.success()
                }
                Outcome.Invalid -> {
                    // Lote recusado pela validação: manda um a um e descarta só o que o servidor não aceita.
                    if (items.size == 1) queue.remove(listOf(items[0].id))
                    else for (item in items) {
                        when (val one = post(token, listOf(item))) {
                            is Outcome.Acked -> queue.remove(one.ids)
                            Outcome.Invalid -> queue.remove(listOf(item.id))
                            Outcome.Revoked -> {
                                settings.revoked = true
                                return Result.success()
                            }
                            Outcome.Later -> return Result.retry()
                        }
                    }
                }
                Outcome.Later -> return Result.retry()
            }
        }
        return if (queue.size > 0) Result.retry() else Result.success()
    }

    private sealed interface Outcome {
        data class Acked(val ids: List<String>) : Outcome
        data object Revoked : Outcome
        data object Invalid : Outcome
        data object Later : Outcome
    }

    private fun post(token: String, items: List<CaptureItem>): Outcome = runCatching {
        val body = JSONObject().put("items", JSONArray().apply { items.forEach { put(it.toJson()) } })
        val c = URL(BuildConfig.SERVER_URL.trimEnd('/') + "/api/captures").openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 15_000
            c.readTimeout = 30_000
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("Authorization", "Bearer $token")
            c.setRequestProperty("x-ped-request", "1")
            c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            when (c.responseCode) {
                200 -> {
                    val acked = JSONObject(c.inputStream.bufferedReader().use { it.readText() }).getJSONArray("acked")
                    Outcome.Acked(List(acked.length()) { acked.getString(it) })
                }
                401 -> Outcome.Revoked
                400 -> Outcome.Invalid
                else -> Outcome.Later
            }
        } finally {
            c.disconnect()
        }
    }.getOrDefault(Outcome.Later)

    companion object {
        private const val WORK = "ped-captures"
        private const val WORK_PERIODIC = "ped-captures-periodic"
        private const val BATCH = 100
        private const val MAX_BATCHES = 20

        /** `now`: cancela a espera de uma tentativa anterior (o intervalo dobra a cada falha) e tenta já. */
        fun schedule(context: Context, now: Boolean = false) {
            ensurePeriodic(context)
            val req = OneTimeWorkRequestBuilder<CaptureSender>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                WORK,
                if (now) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.APPEND_OR_REPLACE,
                req,
            )
        }

        /**
         * Rede de segurança: a cada 15 min (o mínimo do Android) esvazia a fila, se houver algo. O intervalo da
         * tentativa normal dobra a cada 503 (servidor trancado) e chega a horas; este não. Já agendado, não muda.
         */
        private fun ensurePeriodic(context: Context) {
            val req = PeriodicWorkRequestBuilder<CaptureSender>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(WORK_PERIODIC, ExistingPeriodicWorkPolicy.KEEP, req)
        }
    }
}
