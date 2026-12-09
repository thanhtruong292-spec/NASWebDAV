package com.nas.naswebdav

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.nas.naswebdav.utils.SystemLogger

/**
 * LongRunningApiWorker — Foreground Worker cho các tác vụ API gọi NAS kéo dài (Unzip, Organize...).
 *
 * Những API này có thể mất 1-10 phút để NAS xử lý xong.
 * Nếu chạy trên viewModelScope, App bị tắt → mất kết quả + user không biết xong chưa.
 * Worker này giữ notification "Đang giải nén..." và bắn kết quả khi xong.
 *
 * Input Data:
 *   - "taskType"  : "UNZIP" | "ORGANIZE"
 *   - "apiUrl"    : URL API đầy đủ (ví dụ: http://192.168.100.114:5050/api/file/unzip)
 *   - "jsonBody"  : JSON payload gửi kèm POST (optional)
 *   - "taskLabel" : Tên hiển thị trên notification (ví dụ: "Giải nén file.zip")
 */
class LongRunningApiWorker(
    appContext: Context,
    workerParams: WorkerParameters,
    private val httpClientProvider: () -> OkHttpClient
) : CoroutineWorker(appContext, workerParams) {

    /** Constructor used by WorkManager's reflection-based worker factory. */
    constructor(appContext: Context, workerParams: WorkerParameters) : this(
        appContext,
        workerParams,
        { NasApplication.instance.longRunningApiClient }
    )

    companion object {
        const val CHANNEL_ID = "long_running_api_channel"
        const val NOTIFICATION_ID = 9011
        private const val TAG = "LongRunAPI"

        internal fun isNonIdempotentArchiveTask(taskType: String?): Boolean =
            taskType == "UNZIP" || taskType == "ZIP"

        internal fun clientForTask(sharedClient: OkHttpClient, taskType: String?): OkHttpClient =
            if (isNonIdempotentArchiveTask(taskType)) {
                sharedClient.newBuilder()
                    .readTimeout(6, java.util.concurrent.TimeUnit.HOURS)
                    .retryOnConnectionFailure(false)
                    .build()
            } else sharedClient

        // CC-005 P0: mo rong retry cho timeout/rate-limit (408/429/5xx via exception message) + bound attempt<3
        internal fun shouldRetry(error: Throwable, attempt: Int, taskType: String? = null): Boolean =
            !isNonIdempotentArchiveTask(taskType) &&
                attempt < 3 && (error is java.net.SocketTimeoutException ||
                    error is java.net.ConnectException ||
                    error is java.net.UnknownHostException ||
                    error is java.net.ProtocolException ||
                    error is java.io.IOException)

        fun createChannel(context: Context) {
            val channel = NotificationChannel(
                CHANNEL_ID, context.getString(R.string.long_api_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = context.getString(R.string.long_api_channel_description)
                setShowBadge(false)
            }
            (context.getSystemService(NotificationManager::class.java))
                ?.createNotificationChannel(channel)
        }
    }

    private fun safeDataText(value: String, maxChars: Int = 512): String {
        return if (value.length <= maxChars) value else value.take(maxChars) + "..."
    }

    @android.annotation.SuppressLint("MissingPermission")
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val taskType = inputData.getString("taskType") ?: return@withContext Result.failure()
        val apiUrl = inputData.getString("apiUrl") ?: return@withContext Result.failure()
        val jsonBody = inputData.getString("jsonBody") ?: ""
        // CC-005 P0: chan SSRF via inputData apiUrl (caller co the ep POST kem creds toi host la)
        val savedBaseForCheck = SmartNetworkManager.getActiveBaseUrl(applicationContext).ifEmpty { SecurePrefsHelper.getUrl(applicationContext) }
        val reqHostLR = runCatching { java.net.URI(apiUrl).host.orEmpty().lowercase() }.getOrDefault("")
        val savedHostLR = runCatching { java.net.URI(savedBaseForCheck).host.orEmpty().lowercase() }.getOrDefault("")
        if (reqHostLR.isNotEmpty() && savedHostLR.isNotEmpty() && reqHostLR != savedHostLR) return@withContext Result.failure()
        // CC-005 P0: cap jsonBody 64KB (inputData lon OOM + POST nang treo NAS)
        if (jsonBody.length > 65536) return@withContext Result.failure()
        val taskLabel = inputData.getString("taskLabel")
            ?: applicationContext.getString(R.string.long_api_default_task_label)
        SystemLogger.log("INFO", "LongRunningApi", "Bắt đầu tác vụ API dài hạn: $taskLabel")

        // Kết nối xác thực
        val user = SecurePrefsHelper.getUser(applicationContext)
        val pass = SecurePrefsHelper.getPass(applicationContext)
        if (user.isEmpty() || pass.isEmpty()) return@withContext Result.failure()

        // Tạo Foreground Notification (indeterminate progress)
        createChannel(applicationContext)
        val notificationBuilder = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.phosphor_thin_stat_sys_upload)
            .setContentTitle(taskLabel)
            .setContentText(applicationContext.getString(R.string.long_api_waiting))
            .setProgress(0, 0, true) // Indeterminate (vòng xoay)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)

        try {
            // Từ Android 10 (Q) trở lên bắt buộc khai báo foregroundServiceType
            // khớp manifest, nếu không sẽ ném MissingForegroundServiceTypeException.
            setForeground(
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                    ForegroundInfo(
                        NOTIFICATION_ID, notificationBuilder.build(),
                        android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                    )
                } else {
                    ForegroundInfo(NOTIFICATION_ID, notificationBuilder.build())
                }
            )
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            val exName = e.javaClass.name
            val isBgRestriction = android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S
                && exName.contains("ForegroundServiceStartNotAllowed")
            val isMissingType = android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                && (exName.contains("MissingForegroundServiceType") || exName.contains("ForegroundServiceType"))
            when {
                isBgRestriction -> {
                    android.util.Log.w(TAG, "Background restriction: skip foreground (worker continues)", e)
                    try {
                        androidx.core.app.NotificationManagerCompat.from(applicationContext)
                            .notify(NOTIFICATION_ID, notificationBuilder.build())
                    } catch (e: Exception) {
                        SystemLogger.log("WARNING", "LongRunningApi", "notify background restriction: ${e.message}")
                    }
                }
                isMissingType -> {
                    android.util.Log.e(TAG, "setForeground failed: missing foregroundServiceType", e)
                    return@withContext Result.failure()
                }
                else -> {
                    android.util.Log.w(TAG, "setForeground non-fatal: ${e.javaClass.simpleName}", e)
                    try {
                        androidx.core.app.NotificationManagerCompat.from(applicationContext)
                            .notify(NOTIFICATION_ID, notificationBuilder.build())
                    } catch (e: Exception) {
                        SystemLogger.log("WARNING", "LongRunningApi", "notify else branch: ${e.message}")
                    }
                }
            }
        }

        // Báo trạng thái cho UI
        setProgress(workDataOf("status" to "processing", "taskType" to taskType))

        try {
            // Xây dựng request
            val requestBody = if (jsonBody.isNotEmpty()) {
                jsonBody.toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull())
            } else {
                ByteArray(0).toRequestBody(null, 0, 0)
            }

            val request = okhttp3.Request.Builder()
                .url(apiUrl)
                .post(requestBody)
                .header("Authorization", WebDavManager.AuthState(user = user, pass = pass).authHeader)
                .build()

            // Client với timeout cực lớn cho tác vụ NAS nặng, Fix Bug #41: dùng singleton client
            val sharedClient = httpClientProvider()
            val longClient = clientForTask(sharedClient, taskType)

            longClient.newCall(request).execute().use { response ->
                // OOM guard: task JSON nhỏ, từ chối body vượt cap thay vì đọc hết RAM.
                val body = WebDavManager.readCappedBody(response, WebDavManager.MAX_JSON_BODY_BYTES) ?: ""
                val isSuccess = response.isSuccessful && (!isNonIdempotentArchiveTask(taskType) ||
                    runCatching { org.json.JSONObject(body).optString("result") == "ok" }.getOrDefault(false))

                // Phân tích kết quả
                val resultMessage = try {
                    val json = org.json.JSONObject(body)
                    val serverErr = if (json.isNull("error")) "" else json.optString("error")
                    when (taskType) {
                        "UNZIP" -> {
                            if (isSuccess) {
                                applicationContext.getString(R.string.long_api_unzip_success)
                            } else {
                                applicationContext.getString(
                                    R.string.long_api_unzip_failure,
                                    serverErr.ifBlank { response.code.toString() }
                                )
                            }
                        }
                        "ORGANIZE" -> {
                            val count = json.optInt("moved_count", 0)
                            if (isSuccess) {
                                applicationContext.getString(R.string.long_api_organize_success, count)
                            } else {
                                applicationContext.getString(
                                    R.string.long_api_organize_failure,
                                    serverErr.ifBlank { response.code.toString() }
                                )
                            }
                        }
                        else -> if (isSuccess) {
                            applicationContext.getString(R.string.long_api_success)
                        } else {
                            if (serverErr.isNotBlank()) {
                                applicationContext.getString(R.string.long_api_error_short, serverErr)
                            } else {
                                applicationContext.getString(R.string.long_api_failure_code, response.code)
                            }
                        }
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {
                    if (isSuccess) {
                        applicationContext.getString(R.string.long_api_success)
                    } else {
                        applicationContext.getString(R.string.long_api_failure_code, response.code)
                    }
                }

                // Báo cáo kết quả cho UI
                setProgress(workDataOf(
                    "status" to if (isSuccess) "success" else "error",
                    "taskType" to taskType,
                    "message" to safeDataText(resultMessage),
                    "responseBody" to safeDataText(body),
                    "responseCode" to response.code
                ))

                // Ghi log hệ thống
                try {
                    val db = NasApplication.instance.database
                    db.logDao().insertLog(SystemLog(
                        type = if (isSuccess) "SUCCESS" else "ERROR",
                        module = "NAS API",
                        message = resultMessage
                    ))
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                    SystemLogger.log("WARNING", "LongRunningApi", "insertLog success path: ${e.message}")
                }

                // Notification hoàn tất
                val doneNotification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
                    .setSmallIcon(
                        if (isSuccess) R.drawable.phosphor_thin_stat_sys_upload_done
                        else R.drawable.phosphor_thin_stat_notify_error
                    )
                    .setContentTitle(resultMessage)
                    .setOngoing(false)
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                try {
                    NotificationManagerCompat.from(applicationContext)
                        .notify(NOTIFICATION_ID, doneNotification.build())
                } catch (e: SecurityException) {
                    SystemLogger.log("WARNING", "LongRunningApi", "doneNotification.notify SecurityException: ${e.message}")
                }

                // CC-005 P0: retry transient HTTP (5xx/429/408), bound 3 lan
                if (!isNonIdempotentArchiveTask(taskType) && !isSuccess && (response.code in 500..599 || response.code == 429 || response.code == 408) && runAttemptCount < 3) { SystemLogger.log("WARNING", "LongRunningApi", "Tác vụ API $taskLabel gặp lỗi tạm thời — retry"); return@withContext Result.retry() }
                SystemLogger.log("INFO", "LongRunningApi", "Hoàn tất tác vụ API $taskLabel (status=$isSuccess)")
                val output = workDataOf("message" to safeDataText(resultMessage))
                return@withContext if (isSuccess) Result.success(output) else Result.failure(output)
            }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            if (isStopped && !isNonIdempotentArchiveTask(taskType)) {
                SystemLogger.log("WARNING", "LongRunningApi", "Hệ thống dừng worker tác vụ API $taskLabel — sẽ retry theo backoff")
                return@withContext Result.retry()
            }
            android.util.Log.e(TAG, "Lỗi API tác vụ dài: ${e.message}", e)

            if (!isStopped) {
                setProgress(workDataOf(
                    "status" to "error",
                    "taskType" to taskType,
                    "message" to safeDataText(
                        applicationContext.getString(
                            R.string.long_api_connection_error,
                            e.message.orEmpty()
                        )
                    )
                ))
            }

            // Notification lỗi
            val errorNotification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
                .setSmallIcon(R.drawable.phosphor_thin_stat_notify_error)
                .setContentTitle(applicationContext.getString(R.string.long_api_failed_title, taskLabel))
                .setContentText(
                    applicationContext.getString(
                        R.string.long_api_error_short,
                        e.message?.take(100).orEmpty()
                    )
                )
                .setOngoing(false)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            try {
                NotificationManagerCompat.from(applicationContext)
                    .notify(NOTIFICATION_ID, errorNotification.build())
            } catch (e: SecurityException) {
                SystemLogger.log("WARNING", "LongRunningApi", "errorNotification.notify SecurityException: ${e.message}")
            }

            // Ghi log
            if (!isStopped) {
                try {
                    NasApplication.instance.database.logDao().insertLog(SystemLog(
                        type = "ERROR", module = "NAS API",
                        message = applicationContext.getString(
                            R.string.long_api_failed_log,
                            taskLabel,
                            e.message?.take(100).orEmpty()
                        )
                    ))
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                    SystemLogger.log("WARNING", "LongRunningApi", "insertLog error path: ${e.message}")
                }
            }

            if (shouldRetry(e, runAttemptCount, taskType)) {
                android.util.Log.w(TAG, "Transient error in LongRunningApiWorker (attempt $runAttemptCount), retrying: ${e.message}")
                SystemLogger.log("WARNING", "LongRunningApi", "Tác vụ API $taskLabel lỗi tạm thời — retry (attempt=$runAttemptCount)")
                return@withContext Result.retry()
            }
            SystemLogger.log("ERROR", "LongRunningApi", "Tác vụ API $taskLabel thất bại: ${e.message?.take(100)}")
            return@withContext Result.failure(workDataOf("message" to safeDataText(
                applicationContext.getString(R.string.long_api_connection_error, e.message.orEmpty())
            )))
        }
    }
}
