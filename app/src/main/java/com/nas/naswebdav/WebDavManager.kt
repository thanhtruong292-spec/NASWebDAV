package com.nas.naswebdav



import android.util.Xml

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

import kotlinx.coroutines.withContext

import okhttp3.*

import okhttp3.MediaType.Companion.toMediaTypeOrNull

import okhttp3.RequestBody.Companion.toRequestBody

import org.xmlpull.v1.XmlPullParser

import com.nas.naswebdav.utils.SystemLogger

import java.io.InputStream

import java.net.URL

import java.util.concurrent.TimeUnit

import java.util.concurrent.ConcurrentHashMap

import okio.BufferedSink

import okio.buffer

import okio.source

import androidx.room.withTransaction

import androidx.paging.Pager

import androidx.paging.PagingConfig

import androidx.paging.PagingData

import androidx.paging.map

import kotlinx.coroutines.flow.Flow

import kotlinx.coroutines.flow.map

import kotlinx.coroutines.sync.Mutex

import kotlinx.coroutines.sync.withLock



data class TarBatchServerItem(
    val path: String,
    val size: Long,
    val sha256: String
)

data class TarBatchUploadResult(
    val ok: Boolean,
    val filesExtracted: Long,
    val bytesExtracted: Long,
    val items: List<TarBatchServerItem> = emptyList(),
    val error: String? = null
)

// @Immutable: toàn val immutable — Compose skip recomposition khi equals không đổi.
@androidx.compose.runtime.Immutable
data class NasFile(

    val name: String,

    val path: String,

    val isDirectory: Boolean,

    val contentType: String?,

    val contentLength: Long,

    val lastModified: Long = 0L,

    val partialHash: String? = null

)



// Động cơ WebDAV hiệu suất cao - Không sử dụng Sardine

private fun decodeWebDavSegment(segment: String): String {
    return runCatching { java.net.URLDecoder.decode(segment, "UTF-8") }.getOrDefault(segment)
}

internal fun encodeWebDavSegment(segment: String): String {
    return java.net.URLEncoder.encode(decodeWebDavSegment(segment), "UTF-8").replace("+", "%20")
}

internal fun toValidUrl(rawUrl: String): String {
    if (rawUrl.isBlank()) return rawUrl
    // CODEX P1: giu nguyen trailing slash goc — ban cu ep them "/" lam file
    // "readme.txt" thanh "readme.txt/" gay sai GET truc tiep qua WebDAV.
    // Caller truyen dir phai tu them "/" truoc (listFiles/search BFS da lam).
    val safe = rawUrl
    // CC-004 P1-2: fast-path cu bypass double-decode — URL chua %2520 (double
    // encode tu CC-002) giu nguyen -> 404. Phat hien '%25' thi roi vao nham
    // manual encode (decode-then-encode theo segment) de chuan hoa ve %20.
    // CC-005 P0: dung URI parse thay vi substring "/webdav" — substringAfter
    // match path co "/webdav" trung ten folder (vd /WebDavBackup/webdav...) sai host.
    return runCatching {
        val uri = java.net.URI(safe)
        if (uri.isAbsolute && uri.host != null && !safe.contains(" ") && !safe.contains("%25")) {
            uri.toASCIIString()
        } else throw IllegalArgumentException("Need manual encode")
    }.getOrElse {
        try {
            val uri = runCatching { java.net.URI(safe) }.getOrNull()
            val schemeAndHost = if (uri != null && uri.isAbsolute && uri.host != null) {
                val portPart = if (uri.port != -1) ":${uri.port}" else ""
                "${uri.scheme}://${uri.host}$portPart"
            } else if (safe.contains("://")) {
                // Lay scheme://host tu phan dau cua URL, khong dung substring "/webdav" thô
                // (tranh match nham folder ten chua "webdav").
                val schemeEnd = safe.indexOf("://")
                val afterScheme = safe.substring(schemeEnd + 3)
                val slashIdx = afterScheme.indexOf('/')
                val hostPart = if (slashIdx >= 0) afterScheme.substring(0, slashIdx) else afterScheme
                "${safe.substring(0, schemeEnd)}://$hostPart"
            } else ""
            val rawPath = if (schemeAndHost.isNotEmpty() && safe.startsWith(schemeAndHost)) {
                safe.substring(schemeAndHost.length)
            } else if (schemeAndHost.isNotEmpty()) {
                // CC-005 P0: host khong khop prefix (URL la gan dung webdav) ->
                // giu nguyen de caller fail ro thay vi ghep sai host.
                return@getOrElse safe.replace(" ", "%20")
            } else safe
            val webdavPrefix = if (rawPath.startsWith("/webdav")) "/webdav" else ""
            val relativePath = if (webdavPrefix.isNotEmpty()) rawPath.substring(webdavPrefix.length) else rawPath
            val encodedPath = relativePath.split("/").joinToString("/") { segment ->
                if (segment.isEmpty()) "" else encodeWebDavSegment(segment)
            }
            if (schemeAndHost.isNotEmpty()) "$schemeAndHost$webdavPrefix$encodedPath" else encodedPath
        } catch (_: Exception) {
            safe.replace(" ", "%20")
        }
    }
}

internal fun buildWebDavTrashTargetUrl(baseUrl: String, sourcePath: String, fileName: String, isDirectory: Boolean): String {
    val normalizedBase = baseUrl.trimEnd('/')
    val relativePath = sourcePath.removePrefix(baseUrl).removePrefix(normalizedBase).trimStart('/')
    val cleanRel = relativePath.trimEnd('/')
    val encodedName = encodeWebDavSegment(fileName)
    var targetUrl = if ('/' !in cleanRel) {
        "$normalizedBase/.trash/$encodedName"
    } else {
        val driveName = cleanRel.substringBefore('/')
        val encodedDriveName = encodeWebDavSegment(driveName)
        "$normalizedBase/$encodedDriveName/.trash/$encodedName"
    }
    if (isDirectory && !targetUrl.endsWith("/")) targetUrl += "/"
    return targetUrl
}

internal fun buildWebDavTrashUrl(baseUrl: String, sourcePath: String): String? {
    val normalizedBase = baseUrl.trimEnd('/')
    val relativePath = sourcePath.removePrefix(baseUrl).removePrefix(normalizedBase).trimStart('/')
    val cleanRel = relativePath.trimEnd('/')
    if (cleanRel.isBlank()) return null
    val hasParentFolder = '/' in cleanRel
    val fileName = cleanRel.substringAfterLast('/')
    val parentPath = if (hasParentFolder) cleanRel.substringBeforeLast('/', "") else ""
    val parentHash = parentPath.hashCode().toUInt().toString(36)
    val dot = fileName.lastIndexOf('.')
    val uniqueName = if (dot > 0) {
        fileName.substring(0, dot) + "__" + parentHash + fileName.substring(dot)
    } else {
        fileName + "__" + parentHash
    }
    val safeName = uniqueName.replace('/', '_').take(200)
    return if (!hasParentFolder) {
        "$normalizedBase/.trash/${encodeWebDavSegment(safeName)}"
    } else {
        val driveName = cleanRel.substringBefore('/')
        if (driveName.isBlank()) null
        else "$normalizedBase/${encodeWebDavSegment(driveName)}/.trash/${encodeWebDavSegment(safeName)}"
    }
}

internal fun buildWebDavRestoreTargetUrl(baseUrl: String, sourcePath: String, fileName: String, isDirectory: Boolean): String {
    val normalizedBase = baseUrl.trimEnd('/')
    val relativePath = sourcePath.removePrefix(baseUrl).removePrefix(normalizedBase).trimStart('/')
    val cleanRel = relativePath.trimEnd('/')
    val encodedName = encodeWebDavSegment(fileName)
    var targetUrl = if (cleanRel.startsWith(".trash/")) {
        "$normalizedBase/$encodedName"
    } else {
        val driveName = cleanRel.substringBefore('/')
        val encodedDriveName = encodeWebDavSegment(driveName)
        "$normalizedBase/$encodedDriveName/$encodedName"
    }
    if (isDirectory && !targetUrl.endsWith("/")) targetUrl += "/"
    return targetUrl
}

/**
 * P2-8 (lop 2): dinh danh phien cho files_cache (user@host:port/root).
 * Top-level de ca WebDavManager (object) va WebDavRepository (class) deu dung.
 */
internal fun currentAccountKey(a: WebDavManager.AuthState = WebDavManager.currentAuthState()): String {
    if (a.baseUrl.isBlank()) return ""
    val host = runCatching { java.net.URL(a.baseUrl).host ?: a.baseUrl }.getOrDefault(a.baseUrl)
    val port = runCatching { java.net.URL(a.baseUrl).port.takeIf { it > 0 } ?: java.net.URL(a.baseUrl).defaultPort }.getOrDefault(-1)
    val root = runCatching {
        val p = java.net.URL(a.baseUrl).path.trimEnd('/')
        if (p.isEmpty()) "/" else p
    }.getOrDefault("/")
    return "${a.user}@$host:$port$root"
}

object WebDavManager {

    data class AuthState(
        val baseUrl: String = "",
        val user: String = "",
        val pass: String = ""
    ) {
        val authHeader: String
            // FIX C5: OkHttp Credentials.basic() dùng ISO-8859-1, không hỗ trợ Unicode
            // (password chứa dấu tiếng Việt sẽ bị corrupt → NAS reject 401).
            // Encode thủ công bằng UTF-8 Base64 để đảm bảo đúng.
            get() = "Basic " + android.util.Base64.encodeToString(
                "$user:$pass".toByteArray(java.nio.charset.StandardCharsets.UTF_8),
                android.util.Base64.NO_WRAP
            )
    }

    val threadLocalAuth = ThreadLocal<AuthState>()

    @Volatile
    private var authState = AuthState()

    // P2-8: flag xoa cache khi doi phien. Duoc drain dong bo o dau moi lan
    // doc/ghi files_cache (da o IO context) — khong launch coroutine le.
    private val pendingCacheClear = java.util.concurrent.atomic.AtomicBoolean(false)

    /** Drain flag doi-phien: xoa sach files_cache neu phien da doi. Goi o dau moi DB access (IO). */
    internal fun drainPendingCacheClear() {
        if (pendingCacheClear.compareAndSet(true, false)) {
            try {
                NasApplication.instance.database.fileDao().clearAllFiles()
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (_: Exception) {
                // Xoa that bai -> dat lai flag de lan sau thu lai (khong de lo).
                pendingCacheClear.set(true)
            }
        }
    }

    val currentBaseUrl: String
        get() = (threadLocalAuth.get() ?: authState).baseUrl

    val currentUser: String
        get() = (threadLocalAuth.get() ?: authState).user

    val currentPass: String
        get() = (threadLocalAuth.get() ?: authState).pass

    fun currentAuthHeader(): String = (threadLocalAuth.get() ?: authState).authHeader

    fun currentAuthState(): AuthState = threadLocalAuth.get() ?: authState

    private const val LOGIN_CALL_GROUP = "login"
    const val CALL_GROUP_LOGIN = "login"
    const val CALL_GROUP_BROWSER = "browser"
    const val CALL_GROUP_TRANSFER = "transfer"

    // OOM guard: giới hạn kích thước body đọc vào RAM cho PROPFIND/error/JSON nhỏ.
    // Nâng lên 16MB / 30.000 entries / 2 triệu bước parse để hỗ trợ mượt mà các thư mục khổng lồ (vd. sao lưu Facebook).
    const val MAX_PROPFIND_BYTES = 16L * 1024 * 1024
    const val MAX_PROPFIND_ENTRIES = 30_000
    const val MAX_PROPFIND_PARSE_STEPS = 2_000_000
    const val MAX_ERROR_BODY_BYTES = 8 * 1024
    const val MAX_JSON_BODY_BYTES = 256 * 1024

    /**
     * Đọc response body tối đa [maxBytes], tự đóng stream.
     * Trả null khi body rỗng hoặc vượt cap (tránh OOM thư viện lớn).
     */
    fun readCappedBody(response: okhttp3.Response, maxBytes: Int): String? {
        val body = response.body ?: return null
        body.byteStream().use { stream ->
            val out = java.io.ByteArrayOutputStream(minOf(maxBytes, 8192))
            val buffer = ByteArray(8192)
            var total = 0
            while (true) {
                val read = stream.read(buffer)
                if (read <= 0) break
                total += read
                if (total > maxBytes) return null
                out.write(buffer, 0, read)
            }
            return out.toString("UTF-8")
        }
    }

    private fun Request.Builder.withAuth(auth: AuthState): Request.Builder {
        val effectiveAuth = threadLocalAuth.get() ?: auth
        return tag(AuthState::class.java, effectiveAuth)
    }

    private fun Request.Builder.withCallGroup(group: String): Request.Builder {
        return tag(String::class.java, group)
    }

    fun tagCurrentAuth(builder: Request.Builder): Request.Builder {
        val currentAuth = threadLocalAuth.get() ?: authState
        return builder.tag(AuthState::class.java, currentAuth)
    }

    fun Request.Builder.withCurrentAuth(): Request.Builder {
        val currentAuth = threadLocalAuth.get() ?: authState
        return this.tag(AuthState::class.java, currentAuth)
    }

    // Kế thừa kết nối (Connection Pooling) & Keep-Alive

    internal val optimizedClient: OkHttpClient by lazy {

        val dispatcher = Dispatcher().apply {

            maxRequests = 32       // OPTIMIZE: cho phép HTTP/2 multiplexing trên LAN

            maxRequestsPerHost = 5  // Match the NAS WebDAV PHP-FPM pool.

        }

        NasApplication.instance.sharedHttpClient.newBuilder()

            .followRedirects(false) // FIX LỖI P0 CAO CẤP: Không cho phép tự ý chuyển PROPFIND thành GET khi NAS (ngu ngốc) trả về HTTP 301 Redirect.

            .followSslRedirects(false)

            .writeTimeout(30, TimeUnit.MINUTES) // FIX C2: giới hạn 30 phút thay vì 0 (vô hạn) — nếu NAS ngừng ACK giữa chừng, không treo vĩnh viễn

            .dispatcher(dispatcher)

            .addInterceptor { chain ->

                val auth = chain.request().tag(AuthState::class.java) ?: threadLocalAuth.get() ?: authState
                val credential = auth.authHeader

                val request = chain.request().newBuilder()
                    .header("Authorization", credential) // Bơm thẳng Preemptive Auth, cực hiệu quả chống NAS Server treo khi thiếu Auth

                    .build()

                chain.proceed(request)

            }

            .apply {

                if (AppConfig.ENABLE_CERT_PINNING) {

                    certificatePinner(

                        CertificatePinner.Builder()

                            .add(AppConfig.CERT_PINNING_HOST, AppConfig.CERT_PINNING_HASH)

                            .build()

                    )

                }

            }

            .build()

    }



    // MÁY CHỦ SARDINE ĐỘC LẬP (PHÍM 15): Không chia sẻ Client với hệ thống Upload/Download

    // Nhằm giải phóng Sardine khỏi Cấm Redirect và Chèn Header BasicAuth sai lệch

    private val sardineClient: OkHttpClient by lazy {

        NasApplication.instance.sharedHttpClient.newBuilder()

            .followRedirects(true) // Sardine RẤT CẦN TÍNH NĂNG NÀY (Để bắt 301 chuyển hướng thư mục WebDAV)

            .followSslRedirects(true)

            .retryOnConnectionFailure(true)

            .connectTimeout(15, java.util.concurrent.TimeUnit.SECONDS)

            .readTimeout(30, java.util.concurrent.TimeUnit.SECONDS)

            .addInterceptor { chain ->

                // PHASE 17 TỐI QUAN TRỌNG: Preemptive Authentication (Xác thực vượt cấp)

                // NAS KHÔNG trả về 401 để kích hoạt Sardine Authenticator, mà nó trả về thư mục TRỐNG nếu không có mật khẩu ngay từ đầu!

                val auth = chain.request().tag(AuthState::class.java) ?: threadLocalAuth.get() ?: authState
                val credential = auth.authHeader

                val request = chain.request().newBuilder()
                    .header("Authorization", credential)
                    .build()

                chain.proceed(request)

            }
            .apply {

                if (AppConfig.ENABLE_CERT_PINNING) {

                    certificatePinner(

                        CertificatePinner.Builder()

                            .add(AppConfig.CERT_PINNING_HOST, AppConfig.CERT_PINNING_HASH)

                            .build()

                    )

                }

                // Khi không bật Cert Pinning → sử dụng hệ thống Trust Manager mặc định (Android CA Store)

                // KHÔNG bypass SSL verification để tránh tấn công Man-in-the-Middle

            }

            .build()

    }



    // Each immutable auth instance identifies one session, including logout/relogin.
    internal fun captureAuthSession(): AuthState = authState

    @Synchronized
    fun connect(url: String, user: String, pass: String) {

        val safeUrl = if (url.isNotEmpty() && !url.endsWith("/")) "$url/" else url

        // P2-8 (lop 1): doi phien (NAS/user khac) -> xoa cache file cu + reset
        // QueryCache de phien sau khong thay ten/path cua phien truoc (lo metadata).
        // Xoa async (khong block login); insert sau cua phien moi se nap lai.
        val prev = authState
        val identityChanged = prev.baseUrl.isNotEmpty() &&
            (prev.baseUrl != safeUrl || prev.user != user)
        // F7: lan connect DAU TIEN cua process (prev rong) cung drain — row
        // legacy key rong tu DB cu khong ro chu, khong de doc chung. Cache
        // rebuild sau vai giay duyet.
        val firstConnect = prev.baseUrl.isEmpty()
        authState = AuthState(safeUrl, user, pass)
        if (identityChanged || firstConnect) {
            QueryCache.clear()
            // P2-8: danh dau dirty thay vi launch coroutine xoa DB (coroutine le
            // gay race voi Robolectric SQLite trong unit test + kho kiem soat
            // thread). Lan doc/ghi DB tiep theo (da o IO) se xoa dong bo truoc.
            pendingCacheClear.set(true)
        }

    }

    /** CC-004 P1-4: ngat phien — xoa auth RAM + threadLocal + cache, de logout
     * khong ban request voi cred cu (polling tiep tuc sau navigate login). */
    @Synchronized
    fun disconnect() {
        authState = AuthState("", "", "")
        try { threadLocalAuth.remove() } catch (e: Exception) { SystemLogger.log("WARNING", "WebDavManager", "threadLocalAuth.remove failed: ${e.message}") }
        try { QueryCache.clear() } catch (e: Exception) { SystemLogger.log("WARNING", "WebDavManager", "QueryCache.clear failed: ${e.message}") }
        try { pendingCacheClear.set(false) } catch (e: Exception) { SystemLogger.log("WARNING", "WebDavManager", "pendingCacheClear.set failed: ${e.message}") }
    }

    /**
     * Cancel calls thuộc [group] (CALL_GROUP_*). Không default param —
     * caller phải chỉ định explicit để tránh cancel nhầm scope.
     */
    fun cancelLoginCalls() = cancelActiveCalls(CALL_GROUP_LOGIN)
    fun cancelBrowserCalls() = cancelActiveCalls(CALL_GROUP_BROWSER)
    fun cancelTransferCalls() = cancelActiveCalls(CALL_GROUP_TRANSFER)
    fun cancelActiveCalls(group: String) {
        fun cancelMatching(calls: List<okhttp3.Call>) {
            calls.filter { it.request().tag(String::class.java) == group }
                .forEach { it.cancel() }
        }
        cancelMatching(optimizedClient.dispatcher.queuedCalls())
        cancelMatching(optimizedClient.dispatcher.runningCalls())
        cancelMatching(sardineClient.dispatcher.queuedCalls())
        cancelMatching(sardineClient.dispatcher.runningCalls())
        cancelMatching(NasApplication.instance.sharedHttpClient.dispatcher.queuedCalls())
        cancelMatching(NasApplication.instance.sharedHttpClient.dispatcher.runningCalls())
    }



    // TÍNH NĂNG 4.H: Đo lường Sức Khoẻ Mạng bằng HTTP OPTIONS cực nhẹ

    suspend fun checkPingServer(): Long? = withContext(Dispatchers.IO) {

        val auth = authState

        if (auth.baseUrl.isEmpty()) return@withContext null

        try {

            val isTailscale = isTailscaleUrl(auth.baseUrl)
            val timeoutMs = if (isTailscale) 2500L else 800L
            val pingClient = optimizedClient.newBuilder()
                .connectTimeout(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS)
                .readTimeout(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS)
                .callTimeout(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS)
                .build()

            var best = Long.MAX_VALUE
            repeat(if (isTailscale) 1 else 3) {
                val requestBuilder = Request.Builder().withAuth(auth)
                    .withCallGroup(LOGIN_CALL_GROUP)
                    .url("${auth.baseUrl.toApiBaseUrl()}/api/ping")
                    .head()
                if (auth.user.isNotEmpty() || auth.pass.isNotEmpty()) {
                    requestBuilder.header("Authorization", auth.authHeader)
                }
                if (auth.user.isNotEmpty() || auth.pass.isNotEmpty()) {
                    requestBuilder.header("Authorization", auth.authHeader)
                }
                val start = android.os.SystemClock.elapsedRealtime()
                pingClient.newCall(requestBuilder.build()).execute().use { response ->
                    if (response.isSuccessful) {
                        best = minOf(best, android.os.SystemClock.elapsedRealtime() - start)
                    }
                }
            }

            return@withContext if (best == Long.MAX_VALUE) -1L else best

        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {

            return@withContext -1L // Chết mạng hoặc bị chặn

        }

    }

    /**
     * Tải lên một lô nhiều tệp media bằng luồng TAR uncompressed (POSIX ustar)
     * qua endpoint `/api/backup/batch_stream` của NAS Rust.
     */
    suspend fun uploadBatchTarStream(
        targetFolder: String,
        requestBody: RequestBody
    ): TarBatchUploadResult? = withContext(Dispatchers.IO) {
        val auth = currentAuthState()
        if (auth.baseUrl.isEmpty()) return@withContext null
        val apiBase = auth.baseUrl.toApiBaseUrl()
        val relFolder = relativeDuplicatePath(auth.baseUrl, targetFolder)
            ?: targetFolder.removePrefix(auth.baseUrl).trim('/')
        val encodedDest = java.net.URLEncoder.encode("/$relFolder", "UTF-8").replace("+", "%20")
        val url = "$apiBase/api/backup/batch_stream?dest=$encodedDest"

        val request = Request.Builder()
            .url(url)
            .post(requestBody)
            .withAuth(auth)
            .header("Authorization", auth.authHeader)
            .header("Content-Type", "application/x-tar")
            .build()

        try {
            optimizedClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    val errBody = response.body?.string().orEmpty()
                    android.util.Log.w("WebDavManager", "uploadBatchTarStream failed: ${response.code} $errBody")
                    return@withContext null
                }
                val jsonStr = response.body?.string() ?: return@withContext null
                val obj = org.json.JSONObject(jsonStr)
                val ok = obj.optBoolean("ok", false)
                if (!ok) {
                    return@withContext TarBatchUploadResult(
                        ok = false,
                        filesExtracted = 0,
                        bytesExtracted = 0,
                        error = obj.optString("error", "Batch extraction failed")
                    )
                }
                val filesExtracted = obj.optLong("files_extracted", 0L)
                val bytesExtracted = obj.optLong("bytes_extracted", 0L)
                val itemsArr = obj.optJSONArray("items")
                val itemsList = mutableListOf<TarBatchServerItem>()
                if (itemsArr != null) {
                    for (i in 0 until itemsArr.length()) {
                        val itObj = itemsArr.getJSONObject(i)
                        itemsList.add(
                            TarBatchServerItem(
                                path = itObj.optString("path"),
                                size = itObj.optLong("size"),
                                sha256 = itObj.optString("sha256")
                            )
                        )
                    }
                }
                TarBatchUploadResult(
                    ok = true,
                    filesExtracted = filesExtracted,
                    bytesExtracted = bytesExtracted,
                    items = itemsList
                )
            }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            android.util.Log.w("WebDavManager", "uploadBatchTarStream exception: ${e.message}")
            null
        }
    }

    /**
     * Tải lên tệp lớn (> 512MB / > 1GB) theo từng khối 16MB có khả năng nối lại chính xác (resumable)
     * qua `/api/backup/resumable/{status,chunk,finish}`. Nếu rớt mạng ở 80%, lần sau tiếp tục từ 80%.
     * Trả về URL đích đã xác minh SHA-256 trên NAS, hoặc null nếu server không hỗ trợ / cần fallback.
     */
    suspend fun uploadLargeFileResumable(
        context: android.content.Context,
        uri: android.net.Uri,
        targetFolder: String,
        decodedFileName: String,
        totalSize: Long,
        expectedSha256: String,
        onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit,
        isCancelled: () -> Boolean,
        waitForStableNetwork: (suspend (String) -> Unit)? = null
    ): String? = withContext(Dispatchers.IO) {
        val auth = currentAuthState()
        if (auth.baseUrl.isEmpty() || expectedSha256.length != 64 || totalSize <= 0L) return@withContext null
        val apiBase = auth.baseUrl.toApiBaseUrl()
        val relFolder = relativeDuplicatePath(auth.baseUrl, targetFolder)
            ?: targetFolder.removePrefix(auth.baseUrl).trim('/')
        val destRel = "/$relFolder"
        val uploadId = expectedSha256.lowercase()
        val chunkSize = 16L * 1024 * 1024 // 16MB mỗi chunk

        // 1. Truy vấn offset hiện có trên NAS
        suspend fun queryOffset(): Long? {
            val req = Request.Builder()
                .url("$apiBase/api/backup/resumable/status?upload_id=$uploadId")
                .get()
                .withAuth(auth)
                .header("Authorization", auth.authHeader)
                .build()
            return optimizedClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                val json = org.json.JSONObject(resp.body?.string() ?: "{}")
                if (!json.optBoolean("ok", false)) null else json.optLong("offset", 0L)
            }
        }

        var offset = queryOffset() ?: return@withContext null
        if (offset > totalSize) offset = 0L
        if (offset > 0L) {
            android.util.Log.i("AutoBackup", "Resumable upload tiếp tục $decodedFileName từ $offset / $totalSize bytes (${(offset * 100 / totalSize)}%)")
            onProgress(offset, totalSize)
        }

        // 2. Gửi từng chunk 16MB bằng FileChannel/InputStream seek chính xác, tự retry mỗi chunk tối đa 3 lần
        val pfd = context.contentResolver.openFileDescriptor(uri, "r") ?: return@withContext null
        pfd.use { fd ->
            java.io.FileInputStream(fd.fileDescriptor).use { fis ->
                val channel = fis.channel
                while (offset < totalSize) {
                    if (isCancelled()) throw kotlinx.coroutines.CancellationException("Resumable upload cancelled")
                    val toSend = minOf(chunkSize, totalSize - offset)
                    var chunkOk = false
                    var lastErr: Exception? = null

                    for (attempt in 1..3) {
                        if (isCancelled()) throw kotlinx.coroutines.CancellationException("Resumable upload cancelled")
                        val chunkStartOffset = offset
                        try {
                            channel.position(chunkStartOffset)
                            val chunkBody = object : RequestBody() {
                                override fun contentType() = "application/octet-stream".toMediaTypeOrNull()
                                override fun contentLength() = toSend
                                override fun writeTo(sink: BufferedSink) {
                                    val buf = ByteArray(262144)
                                    var sentInChunk = 0L
                                    var remaining = toSend
                                    while (remaining > 0L) {
                                        if (isCancelled()) throw kotlinx.coroutines.CancellationException("Resumable upload cancelled")
                                        val readLen = minOf(buf.size.toLong(), remaining).toInt()
                                        val n = fis.read(buf, 0, readLen)
                                        if (n <= 0) throw java.io.EOFException("Unexpected EOF at ${chunkStartOffset + sentInChunk}")
                                        sink.write(buf, 0, n)
                                        sink.emit()
                                        sentInChunk += n
                                        remaining -= n
                                        onProgress(chunkStartOffset + sentInChunk, totalSize)
                                    }
                                }
                            }
                            val chunkReq = Request.Builder()
                                .url("$apiBase/api/backup/resumable/chunk?upload_id=$uploadId&offset=$chunkStartOffset")
                                .post(chunkBody)
                                .withAuth(auth)
                                .header("Authorization", auth.authHeader)
                                .withCallGroup(CALL_GROUP_TRANSFER)
                                .build()
                            optimizedClient.newCall(chunkReq).execute().use { resp ->
                                val bodyStr = resp.body?.string().orEmpty()
                                val json = runCatching { org.json.JSONObject(bodyStr) }.getOrNull()
                                if (resp.isSuccessful && json?.optBoolean("ok", false) == true) {
                                    offset = json.optLong("offset", chunkStartOffset + toSend)
                                    chunkOk = true
                                } else if (resp.code == 409 && json != null && json.has("expected_offset")) {
                                    // Đồng bộ lại offset thực tế trên NAS rồi tiếp tục
                                    offset = json.optLong("expected_offset", 0L)
                                    chunkOk = true
                                } else {
                                    throw java.io.IOException("Chunk upload HTTP ${resp.code}: $bodyStr")
                                }
                            }
                            if (chunkOk) break
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            lastErr = e
                            val isNetErr = e is java.net.SocketTimeoutException ||
                                e is java.net.ConnectException ||
                                e is java.net.UnknownHostException ||
                                e is java.net.SocketException ||
                                e is java.io.EOFException
                            android.util.Log.w("AutoBackup", "Resumable chunk attempt $attempt failed at offset $chunkStartOffset: ${e.message}")
                            if (isNetErr && waitForStableNetwork != null) {
                                waitForStableNetwork(e.message ?: e.javaClass.simpleName)
                            } else {
                                kotlinx.coroutines.delay(attempt * 2000L)
                            }
                            runCatching { queryOffset() }.getOrNull()?.let { srvOff ->
                                if (srvOff in 0L..totalSize) offset = srvOff
                            }
                        }
                    }
                    if (!chunkOk) throw (lastErr ?: java.io.IOException("Resumable chunk failed at offset $offset"))
                }
            }
        }

        // 3. Gọi /finish để NAS tính SHA-256 phần cứng (Rust ARM NEON) và move sang đích
        val finishPayload = org.json.JSONObject().apply {
            put("upload_id", uploadId)
            put("dest", destRel)
            put("filename", decodedFileName)
            put("size", totalSize)
            put("sha256", expectedSha256)
        }
        val finishReq = Request.Builder()
            .url("$apiBase/api/backup/resumable/finish")
            .post(finishPayload.toString().toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull()))
            .withAuth(auth)
            .header("Authorization", auth.authHeader)
            .build()
        val finishClient = optimizedClient.newBuilder()
            .readTimeout(10, TimeUnit.MINUTES)
            .build()
        finishClient.newCall(finishReq).execute().use { resp ->
            val bodyStr = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                throw java.io.IOException("Resumable finish HTTP ${resp.code}: $bodyStr")
            }
            val json = org.json.JSONObject(bodyStr)
            if (!json.optBoolean("ok", false)) {
                throw java.io.IOException("Resumable finish failed: ${json.optString("error")}")
            }
            val finalRelPath = json.optString("path", "").trimStart('/')
            if (finalRelPath.isBlank()) return@withContext null
            val encodedFinal = finalRelPath.split('/').joinToString("/") { encodeWebDavSegment(it) }
            auth.baseUrl.trimEnd('/') + "/" + encodedFinal
        }
    }



    // KIẾN TRÚC DOANH NGHIỆP: Truy vấn thông số tệp (Kích thước, ETag) an toàn, ĐÓNG kết nối ngay để tránh sập Connection Pool của OkHttp

    /** ETag hiện tại của file trên NAS (null nếu chưa tồn tại/lỗi) — dùng cho If-Match khi upload. */
    suspend fun getFileETag(url: String): String? =
        headFileHeaders(url)?.get("ETag")?.trim()?.takeIf { it.isNotEmpty() }

    /** Kiểm tra xem tệp có tồn tại trên NAS hay không qua HTTP HEAD. */
    suspend fun fileExists(url: String): Boolean =
        headFileHeaders(url) != null

    suspend fun headFileHeaders(url: String): okhttp3.Headers? = withContext(Dispatchers.IO) {

        try {

            val request = Request.Builder().withAuth(authState)

                .url(url)

                .head() // Lệnh HTTP HEAD nhanh chóng

                .build()

            optimizedClient.newCall(request).execute().use { response ->

                if (response.isSuccessful) {

                    return@withContext response.headers

                }

                return@withContext null

            }

        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {

            return@withContext null

        }

    }



    // PHASE 18: KHAI TỬ SARDINE NATIVE.

    // Thư viện Sardine-Android quá cũ (0.8) và khắt khe với WebDAV XML Namespace, khiến NAS trả về XML hợp lệ nhưng Sardine lại ngậm miệng lờ đi, tạo ra Thư mục Trống!

    // Trở lại Trình phân tích XML tuỳ chỉnh siêu cấp (Custom PullParser) gắn vào sardineClient.

    suspend fun listFiles(url: String, callGroup: String = CALL_GROUP_BROWSER): List<NasFile> = withContext(Dispatchers.IO) {

        val safeUrl = toValidUrl(if (url.endsWith("/")) url else "$url/")

        

        // 1. Dùng sardineClient (đã gắn sẵn Basic Auth)

                // FIX H5: Gửi body PROPFIND explicit thay vì body rỗng.
        // RFC 4918 §9.1 nói empty body = "all properties" nhưng một số firmware NAS
        // (Synology older, router mini-NAS) trả về propstat rỗng khi body trống.
        val propfindBody = """<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:"><D:prop>
  <D:getcontentlength/><D:getlastmodified/><D:getcontenttype/>
  <D:resourcetype/><D:getetag/>
</D:prop></D:propfind>""".toRequestBody("application/xml; charset=utf-8".toMediaTypeOrNull())
        val request = okhttp3.Request.Builder().withAuth(authState)
            .url(safeUrl)
            .method("PROPFIND", propfindBody)
            .header("Depth", "1")
            .withCallGroup(callGroup)
            .build()

            

        val result = mutableListOf<NasFile>()

        sardineClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errorBody = readCappedBody(response, MAX_ERROR_BODY_BYTES)?.take(200) ?: ""
                throw Exception("Mã lỗi NAS: ${response.code} - $errorBody")
            }

            // OOM guard: Nếu Content-Length lớn, nạp streaming tối đa MAX_PROPFIND_BYTES thay vì vứt bỏ toàn bộ
            val declaredLength = response.header("Content-Length")?.toLongOrNull() ?: -1L
            if (declaredLength > MAX_PROPFIND_BYTES) {
                android.util.Log.w("WebDavManager", "Thư mục lớn (${declaredLength / 1024 / 1024}MB), sẽ nạp streaming tối đa ${MAX_PROPFIND_BYTES / 1024 / 1024}MB.")
            }

            val rawStream = response.body?.byteStream() ?: throw Exception("NAS trả về dữ liệu rỗng")
            // Chặn đọc quá giới hạn dung lượng: nếu đạt cap thì kết thúc stream (EOF) thay vì crash
            var bytesRead = 0L
            val byteStream = object : java.io.FilterInputStream(rawStream) {
                override fun read(): Int {
                    if (bytesRead >= MAX_PROPFIND_BYTES) return -1
                    val b = super.read()
                    if (b >= 0) bytesRead++
                    return b
                }
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    if (bytesRead >= MAX_PROPFIND_BYTES) return -1
                    val toRead = minOf(len.toLong(), MAX_PROPFIND_BYTES - bytesRead).toInt()
                    val n = super.read(b, off, toRead)
                    if (n > 0) bytesRead += n
                    return n
                }
            }

            // 2. Phân tích XML bằng luồng trực tiếp (Streaming XmlPullParser)
            try {
                val factory = org.xmlpull.v1.XmlPullParserFactory.newInstance()
                factory.isNamespaceAware = true
                val parser = factory.newPullParser()
                parser.setInput(byteStream, "UTF-8")

                var eventType = parser.eventType
                var currentHref = ""
                var isDir = false
                var currentType = ""
                var currentLength = 0L
                var currentModTime = 0L
                var insideResponse = false
                var textBuffer = ""
                var parseSteps = 0

                while (eventType != org.xmlpull.v1.XmlPullParser.END_DOCUMENT) {
                    if (++parseSteps > MAX_PROPFIND_PARSE_STEPS) {
                        android.util.Log.w("WebDavManager", "Đạt giới hạn bước parse XML ($MAX_PROPFIND_PARSE_STEPS), dừng nạp tiếp để bảo toàn ${result.size} tệp đã đọc.")
                        break
                    }
                    val tagName = runCatching { parser.name?.lowercase()?.substringAfter(':') ?: "" }.getOrDefault("")
                    when (eventType) {
                        org.xmlpull.v1.XmlPullParser.START_TAG -> {
                            val name = tagName
                            if (name == "response") {
                                insideResponse = true
                                currentHref = ""
                                isDir = false
                                currentType = ""
                                currentLength = 0L
                                currentModTime = 0L
                                textBuffer = "" // FIX Bug 5: reset to prevent stale data from previous response
                            } else if (name == "collection") {
                                isDir = true
                            }
                        }
                        org.xmlpull.v1.XmlPullParser.TEXT -> {
                            // OOM guard: text node đơn (vd. href dài bất thường) không tràn RAM.
                            val text = parser.text ?: ""
                            textBuffer = if (text.length > 8192) text.take(8192) else text
                        }
                        org.xmlpull.v1.XmlPullParser.END_TAG -> {
                            val name = tagName
                            if (insideResponse) {
                                when (name) {
                                    "href" -> currentHref = textBuffer.trim()
                                    "getcontenttype" -> currentType = textBuffer.trim()
                                    "getcontentlength" -> currentLength = textBuffer.toLongOrNull() ?: 0L
                                    "getlastmodified" -> {
                                        try {
                                            val format = java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss z", java.util.Locale.US)
                                            format.timeZone = java.util.TimeZone.getTimeZone("GMT")
                                            currentModTime = format.parse(textBuffer.trim())?.time ?: 0L
                                        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { currentModTime = 0L }
                                    }
                                    "response" -> {
                                        if (currentHref.isNotEmpty()) {
                                            val rawUri = if (currentHref.startsWith("http", ignoreCase = true)) {
                                                currentHref
                                            } else {
                                                runCatching {
                                                    val baseUri = java.net.URI(safeUrl)
                                                    val hrefUri = java.net.URI(currentHref.replace(" ", "%20"))
                                                    baseUri.resolve(hrefUri).toString()
                                                }.getOrElse {
                                                    if (currentHref.startsWith("/")) {
                                                        val schemeHost = safeUrl.substringBefore("://") + "://" + safeUrl.substringAfter("://").substringBefore("/")
                                                        schemeHost + currentHref
                                                    } else {
                                                        safeUrl.trimEnd('/') + "/" + currentHref
                                                    }
                                                }
                                            }
                                            val fullUri = runCatching { java.net.URI(rawUri).toASCIIString() }
                                                .getOrDefault(rawUri)

                                            if (fullUri.trimEnd('/') != safeUrl.trimEnd('/')) {
                                                var extractedName = ""
                                                try {
                                                    val decoded = java.net.URLDecoder.decode(fullUri.trimEnd('/'), "UTF-8")
                                                    extractedName = decoded.substringAfterLast('/')
                                                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                                                    extractedName = fullUri.trimEnd('/').substringAfterLast('/')
                                                }
                                                val dirPath = if (isDir && !fullUri.endsWith("/")) "$fullUri/" else fullUri
                                                result.add(NasFile(extractedName, dirPath, isDir, currentType, currentLength, currentModTime))
                                                if (result.size >= MAX_PROPFIND_ENTRIES) {
                                                    android.util.Log.w("WebDavManager", "Đạt giới hạn $MAX_PROPFIND_ENTRIES tệp trong 1 thư mục, dừng parse để hiển thị danh sách đã nạp.")
                                                    break
                                                }
                                            }
                                        }
                                        insideResponse = false
                                    }
                                }
                            }
                        }
                    }
                    eventType = runCatching { parser.next() }.getOrElse {
                        // XML stream kết thúc hoặc bị ngắt -> kết thúc vòng lặp an toàn
                        org.xmlpull.v1.XmlPullParser.END_DOCUMENT
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) { 
                throw e 
            } catch (e: Exception) {
                android.util.Log.e("NAS_XML", "Lỗi phân tích XML thủ công", e)
                if (result.isEmpty()) {
                    throw Exception("Không thể đọc danh sách tệp từ NAS: ${e.message}")
                }
            }
        }

        

        result

    }



    // Tải lên trực tiếp luồng (Streaming Upload), không nạp file vào RAM

    suspend fun uploadStreamWithProgress(

        fileUrl: String, inputStream: InputStream, totalContentLength: Long,

        contentType: String, onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit,

        currentETag: String? = null,
        createOnly: Boolean = false

    ) = withContext(Dispatchers.IO) {

        val uploadStartMs = System.currentTimeMillis()
        val requestBody = object : RequestBody() {

            override fun contentType() = contentType.toMediaTypeOrNull()

            override fun contentLength() = totalContentLength

            override fun writeTo(sink: BufferedSink) {

                inputStream.source().use { source ->

                    // OPTIMIZE: 512KB buffer cho LAN throughput (1Gbps = ~125MB/s)
                    // Giữ 8KB khi speed-limit đang active để throttle math chính xác hơn.
                    val speedLimit = AppConfig.UPLOAD_SPEED_LIMIT_BYTES_PER_SEC
                    val bufferSize = if (speedLimit == 0L) 524288L else 8192L

                    var totalBytesRead = 0L
                    var readCount = 0L

                    // Throttle timing chỉ cần thiết khi speed-limit > 0
                    val throttleStartTime = if (speedLimit > 0) System.currentTimeMillis() else 0L

                    while (source.read(sink.buffer, bufferSize).also { readCount = it } != -1L) {

                        sink.emit()

                        totalBytesRead += readCount
                        onProgress(totalBytesRead, totalContentLength)

                        // Throttle: nếu đang vượt tốc, chờ cho kịp
                        if (speedLimit > 0) {

                            val elapsedMs = System.currentTimeMillis() - throttleStartTime

                            val expectedMs = (totalBytesRead * 1000L) / speedLimit

                            val delayMs = expectedMs - elapsedMs

                            if (delayMs > 10) {
                                // Thread.sleep trong writeTo callback (non-suspend) — giữ nguyên
                                Thread.sleep(delayMs.coerceAtMost(2000))
                            }

                        }

                    }

                }

            }

        }



        val requestBuilder = Request.Builder().withAuth(authState).url(fileUrl).put(requestBody)
        currentETag?.let { requestBuilder.header("If-Match", it) }
        if (createOnly) requestBuilder.header("If-None-Match", "*")
        requestBuilder.withCallGroup(CALL_GROUP_TRANSFER)
        val request = requestBuilder.build()

        // OPTIMIZE: dùng thẳng optimizedClient — không tạo builder mới mỗi lần upload
        // để tái sử dụng Connection Pool, Dispatcher, Interceptors, HTTP/2 streams.
        // writeTimeout = 30 phút (FIX C2) — nếu NAS ngừng ACK, upload timeout thay vì treo vĩnh viễn.
        optimizedClient.newCall(request).execute().use { response ->

            if (createOnly && response.code == 412) throw java.nio.file.FileAlreadyExistsException(fileUrl)
            if (!response.isSuccessful) throw Exception("NAS từ chối tệp: ${response.code}")

        }

    }



    // TÍNH NĂNG MỚI 3.A: GZIP Streaming Upload (Nén luồng thời gian thực)

    // Tự động bóp méo luồng dữ liệu thành định dạng GZIP thu nhỏ đến 80% dung lượng mạng trước khi lên sóng.

    suspend fun uploadCompressedStream(

        fileUrl: String, inputStream: InputStream, totalUncompressedLength: Long,

        contentType: String, onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit

    ) = withContext(Dispatchers.IO) {

        val requestBody = object : RequestBody() {

            override fun contentType() = contentType.toMediaTypeOrNull()

            // Chunked transfer encoding vì độ dài GZIP bị thay đổi liên tục, không thể biết trước khối lượng cuối cùng

            override fun contentLength() = -1L

            

            override fun writeTo(sink: BufferedSink) {
                val gzipSink = okio.GzipSink(sink)
                val bufferedGzip = gzipSink.buffer()
                try {
                    inputStream.source().use { source ->
                        var totalBytesRead = 0L
                        var readCount = 0L
                        val bufferSize = 8192L
                        while (source.read(bufferedGzip.buffer, bufferSize).also { readCount = it } != -1L) {
                            bufferedGzip.emit()
                            totalBytesRead += readCount
                            // Cập nhật thẻ Progress theo mốc dung lượng gốc (Uncompressed)
                            onProgress(totalBytesRead, totalUncompressedLength)
                        }
                        bufferedGzip.flush()
                    }
                } finally {
                    // FIX C4: flush + close trong finally để gzip footer (CRC32+ISIZE)
                    // luôn được ghi — nếu source.read throw, server sẽ nhận truncated gzip
                    // mà không có footer → decompression fail thay vì silent corruption.
                    try { bufferedGzip.close() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
                }
            }

        }



        val request = Request.Builder().withAuth(authState)

            .url(fileUrl)

            .put(requestBody)

            .header("Content-Encoding", "gzip") // Kích hoạt vòi xả GZIP phía Server NGINX / NAS

            .build()



        // FIX C3: optimizedClient đã có writeTimeout 30 phút (xem C2 fix).
        // Dùng trực tiếp newCall() để giữ connection pool / dispatcher singleton.
        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw Exception("NAS từ chối tệp nén GZIP: ${response.code}")
        }

    }

    suspend fun resumeUploadStreamWithProgress(

        fileUrl: String, inputStream: InputStream, totalContentLength: Long,

        uploadedBytes: Long, contentType: String, onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit

    ) = withContext(Dispatchers.IO) {

        var remainingToSkip = uploadedBytes
        val skipBuffer = ByteArray(8192)
        while (remainingToSkip > 0) {
            var step = inputStream.skip(remainingToSkip)
            if (step <= 0L) {
                // Some streams transiently return 0; retry once before falling back.
                step = inputStream.skip(remainingToSkip)
            }
            if (step > 0L) {
                remainingToSkip -= step
            } else {
                val toRead = minOf(remainingToSkip, skipBuffer.size.toLong()).toInt()
                val read = inputStream.read(skipBuffer, 0, toRead)
                if (read <= 0) break
                remainingToSkip -= read
            }
        }

        val remainingBytes = totalContentLength - uploadedBytes



        val requestBody = object : RequestBody() {

            override fun contentType() = contentType.toMediaTypeOrNull()

            override fun contentLength() = remainingBytes

            override fun writeTo(sink: BufferedSink) {

                inputStream.source().use { source ->

                    var currentTotalRead = uploadedBytes

                    var readCount = 0L

                    val bufferSize = 8192L

                    var lastUpdate = 0L

                    while (source.read(sink.buffer, bufferSize).also { readCount = it } != -1L) {

                        sink.emit()

                        currentTotalRead += readCount

                        val now = System.currentTimeMillis()

                        if (now - lastUpdate > 200) {

                            onProgress(currentTotalRead, totalContentLength)

                            lastUpdate = now

                        }

                    }

                    onProgress(currentTotalRead, totalContentLength)

                }

            }

        }



        val request = Request.Builder().withAuth(authState)

            .url(fileUrl)

            .header("Content-Range", "bytes $uploadedBytes-${totalContentLength - 1}/$totalContentLength")

            .put(requestBody)

            .build()



        // FIX C3: optimizedClient đã có writeTimeout 30 phút (xem C2 fix).
        // Dùng trực tiếp newCall() để giữ connection pool / dispatcher singleton.
        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful && response.code != 206) {
                throw Exception("NAS từ chối Resume: ${response.code}")
            }
        }

    }



    suspend fun getPartialHashStream(url: String): String? = withContext(Dispatchers.IO) {

        try {

            val request = Request.Builder().withAuth(authState)

                .url(url)

                .header("Range", "bytes=0-1048575")

                .withCallGroup(CALL_GROUP_TRANSFER)

                .build()

            optimizedClient.newCall(request).execute().use { response ->

                if (!response.isSuccessful && response.code != 206) return@withContext null

                val byteStream = response.body?.byteStream() ?: return@withContext null
                val md = java.security.MessageDigest.getInstance("MD5")
                val buffer = ByteArray(8192)
                var bytesRead: Int
                while (byteStream.read(buffer).also { bytesRead = it } != -1) {
                    md.update(buffer, 0, bytesRead)
                }
                md.digest().joinToString("") { "%02x".format(it) }

            }

        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }

    }

    /**
     * SHA-256 phone-side: download first 1MB then compute SHA-256 on phone CPU.
     * Cheaper than full-file hash for duplicate detection, while still using phone CPU.
     */
    suspend fun getSha256PhoneStream(url: String): String? = withContext(Dispatchers.IO) {
        try {
            // Timeout 30s — tránh block hash stage vô hạn khi NAS không phản hồi
            kotlinx.coroutines.withTimeout(30_000L) {
                val request = Request.Builder().withAuth(authState)
                    .url(url)
                    .header("Range", "bytes=0-1048575")
                    .withCallGroup(CALL_GROUP_TRANSFER)
                    .build()
                optimizedClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful && response.code != 206) return@withTimeout null
                    val stream = response.body?.byteStream() ?: return@withTimeout null
                    stream.use { com.nas.naswebdav.utils.HashUtils.computeSha256Partial(it, 1048576L) }
                        .takeIf { it.isNotEmpty() }
                }
            }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            android.util.Log.w("WebDavManager", "getSha256PhoneStream timeout 30s: $url")
            null
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }
    }

    /**
     * Full-content SHA-256 on phone. Streams the entire file via WebDAV GET and hashes
     * locally — pushes work OFF the NAS CPU. Use only for files small enough to download.
     *
     * P1-2: nghiem ngat ve so byte va status. Ban cu chap nhan moi 2xx (ke ca
     * 206 Partial) va khong dem byte -> noi dung thieu van cho ra hash "full".
     * Quy tac moi: chi HTTP 200; so byte doc duoc phai DUNG totalSize
     * (thieu/thua -> null); loi server -> null. Khong gui Range.
     */
    // P1-2: GET truc tiep + siet byte/status (khong precondition). Dung cho
    // verify sau MOVE (da co If-Match o buoc MOVE) va test. Ban co precondition
    // ETag day du la getFullSha256WithEtag ben duoi.
    suspend fun getFullSha256PhoneStream(url: String, totalSize: Long): String? = withContext(Dispatchers.IO) {
        try {
            val request = Request.Builder().withAuth(authState).url(url).build()
            optimizedClient.newCall(request).execute().use { response ->
                hashCompleteResponse(response, totalSize)
            }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { null }
    }

    /**
     * F3: full-hash GAN VOI ETAG. Quy trinh: HEAD lay ETag (+ size) TRUOC ->
     * GET toan bo voi If-Match ETag do -> HEAD lai, ETag doi -> null.
     * Hash tra ve chi co nghia voi dung phien ban ETag kem theo; caller dung
     * CHINH ETag nay cho MOVE If-Match. Thieu/yeu ETag -> null (bo qua).
     *
     * @return Pair(hash, etag) hoac null khi khong du bang chung phien ban.
     */
    suspend fun getFullSha256WithEtag(url: String, totalSize: Long): Pair<String, String>? = withContext(Dispatchers.IO) {
        try {
            val head1 = try { headFileHeaders(url) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
                ?: return@withContext null
            val remoteLen = head1["Content-Length"]?.toLongOrNull() ?: return@withContext null
            if (remoteLen != totalSize) return@withContext null
            val etag = head1["ETag"]?.trim()?.takeIf { it.isNotEmpty() } ?: return@withContext null
            if (etag.startsWith("W/")) return@withContext null
            val request = Request.Builder().withAuth(authState).url(url)
                .header("If-Match", etag)
                .build()
            val hash = optimizedClient.newCall(request).execute().use { response ->
                // P1-2: tu choi 206 Partial — hash chi co nghia khi la toan bo noi dung.
                if (response.code != 200) return@withContext null
                val stream = response.body?.byteStream() ?: return@withContext null
                val digest = java.security.MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(65536)
                var totalRead = 0L
                stream.use {
                    while (true) {
                        val n = it.read(buffer)
                        if (n == -1) break
                        totalRead += n
                        if (totalRead > totalSize) return@withContext null // thua byte
                        digest.update(buffer, 0, n)
                    }
                }
                if (totalRead != totalSize) return@withContext null // thieu byte
                digest.digest().joinToString("") { "%02x".format(it) }
                    .takeIf { it.isNotEmpty() }
            } ?: return@withContext null
            // ETag phai giu nguyen sau download — doi giua chung -> bo.
            val head2 = try { headFileHeaders(url) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
                ?: return@withContext null
            val etag2 = head2["ETag"]?.trim() ?: return@withContext null
            if (etag2 != etag) return@withContext null
            Pair(hash, etag)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
    }

    /**
     * P1-1: xac minh TOAN BO noi dung backup truoc khi cho phep xoa nguon.
     *
     * Quy trinh (fail-closed, khong fallback metadata):
     * 1) HEAD lay size + ETag. Size khac expectedSize -> false. ETag yeu
     *    (W/...) hoac trong -> false (khong du bang chung phien ban).
     * 2) GET toan bo voi `If-Match: <etag>` (conditional download, KHONG Range).
     *    412/that bai -> false (phien ban da doi hoac khong doc duoc).
     * 3) Stream so sanh byte-by-byte voi source (khong load het RAM).
     *    Source null/throw (trừ Cancellation) -> false. So byte phai dung
     *    expectedSize. CancellationException LUON propagate (khong bien thanh false).
     * 4) HEAD lai sau download: ETag phai giu nguyen -> chong thay doi giua chung.
     *
     * @param sourceProvider mo InputStream cua file nguon moi lan goi. Co the
     * tra null hoac throw khi khong doc duoc -> verify that bai (false).
     * @return true chi khi toan bo noi dung khop + phien ban on dinh.
     */
    suspend fun verifyBackupContent(
        url: String,
        expectedSize: Long,
        sourceProvider: () -> java.io.InputStream?,
    ): Boolean = withContext(Dispatchers.IO) {
        // 1) HEAD: size + strong ETag.
        val head1 = try { headFileHeaders(url) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
            ?: return@withContext false
        val remoteLen = head1["Content-Length"]?.toLongOrNull() ?: return@withContext false
        if (remoteLen != expectedSize) return@withContext false
        val etag = head1["ETag"]?.trim()?.takeIf { it.isNotEmpty() } ?: return@withContext false
        if (etag.startsWith("W/")) return@withContext false // ETag yeu: khong du bang chung phien ban

        // 2) GET conditional toan bo (khong Range): stream hash remote, dem byte.
        // P1-1: hash streaming (khong nap het file vao RAM) de file lon khong OOM.
        val request = Request.Builder().withAuth(authState).url(url)
            .header("If-Match", etag)
            .build()
        val remoteDigest: String = try {
            optimizedClient.newCall(request).execute().use { response ->
                if (response.code != 200) return@withContext false // 412 = phien ban doi
                val body = response.body ?: return@withContext false
                val digest = java.security.MessageDigest.getInstance("SHA-256")
                val buf = ByteArray(65536)
                var total = 0L
                body.byteStream().use { ins ->
                    while (true) {
                        val n = ins.read(buf)
                        if (n == -1) break
                        total += n
                        if (total > expectedSize) return@withContext false
                        digest.update(buf, 0, n)
                    }
                }
                if (total != expectedSize) return@withContext false
                digest.digest().joinToString("") { "%02x".format(it) }
            }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { return@withContext false }

        // 3) Hash source (stream). Source null/throw -> false. Count phai dung.
        // CancellationException LUON propagate (khong bien thanh false).
        val sourceDigest: String = try {
            val src = try { sourceProvider() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
                ?: return@withContext false
            val digest = java.security.MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(65536)
            var total = 0L
            src.use {
                while (true) {
                    val n = it.read(buf)
                    if (n == -1) break
                    total += n
                    if (total > expectedSize) return@withContext false
                    digest.update(buf, 0, n)
                }
            }
            if (total != expectedSize) return@withContext false
            digest.digest().joinToString("") { "%02x".format(it) }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { return@withContext false }
        if (sourceDigest != remoteDigest) return@withContext false

        // 4) HEAD lai: ETag phai giu nguyen sau download (chong thay doi giua chung).
        val head2 = try { headFileHeaders(url) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
            ?: return@withContext false
        val etag2 = head2["ETag"]?.trim() ?: return@withContext false
        etag2 == etag
    }



    // TÍNH NĂNG 7.M: Đọc lướt nội dung File Text giới hạn dòng (Tránh lag RAM)

    suspend fun readFileText(url: String, maxLines: Int = 100): String? = withContext(Dispatchers.IO) {

        try {

            val request = Request.Builder().withAuth(authState).url(url).build()

            optimizedClient.newCall(request).execute().use { response ->

                if (!response.isSuccessful) return@withContext null

                val body = response.body ?: return@withContext null

                body.source().use { source ->

                    val sb = StringBuilder()

                    var linesRead = 0

                    while (linesRead < maxLines) {

                        val line = source.readUtf8Line() ?: break

                        sb.append(line).append("\n")

                        linesRead++

                    }

                    if (!source.exhausted()) sb.append("\n... (Đã Cắt Bớt Nội Dung Vì Quá Dài)")

                    return@withContext sb.toString()

                }

            }

        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {

            return@withContext null

        }

    }



    suspend fun createFolder(url: String) = withContext(Dispatchers.IO) {

        val safeUrl = if (url.endsWith("/")) url else "$url/"

        val request = Request.Builder().withAuth(authState).url(safeUrl).method("MKCOL", null).build()

        // Fail fast so callers can detect folder-create errors.
        optimizedClient.newCall(request).execute().use { response ->

            response.body?.close()
            if (!response.isSuccessful) {
                throw java.io.IOException("MKCOL failed: ${response.code}")
            }
        }

    }

    suspend fun deleteFile(url: String, isDirectory: Boolean = false) = withContext(Dispatchers.IO) {
        val actualIsDir = isDirectory || url.endsWith("/")
        val normUrl = if (actualIsDir && !url.endsWith("/")) "$url/" else url
        val builder = Request.Builder().withAuth(authState).url(normUrl).method("DELETE", null)
        if (actualIsDir) {
            builder.header("Depth", "Infinity")
        }
        val request = builder.build()

        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errorBody = readCappedBody(response, MAX_ERROR_BODY_BYTES)?.take(200)?.trim().orEmpty()
                val suffix = if (errorBody.isNotBlank()) " - $errorBody" else ""
                android.util.Log.w("WebDAV", "DELETE failed: ${response.code}$suffix")
                throw java.io.IOException("DELETE failed: ${response.code}$suffix")
            }
        }
    }

    // P1-4: MOVE mac dinh KHONG ghi de (Overwrite: F). Ban cu khong dat
    // header -> server WebDAV ghi de am tham file dich cung ten. Tat ca caller
    // (rename/move/restore/trash) deu khong muon ghi de am tham; dich ton tai
    // -> 412 de caller giai quyet xung dot (doi ten duy nhat).
    suspend fun renameFile(oldUrl: String, newUrl: String) = withContext(Dispatchers.IO) {

        val request = Request.Builder().withAuth(authState).url(oldUrl).method("MOVE", null)
            .header("Destination", newUrl).header("Overwrite", "F").build()

        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errorBody = readCappedBody(response, MAX_ERROR_BODY_BYTES)?.take(200)?.trim().orEmpty()
                val suffix = if (errorBody.isNotBlank()) " - $errorBody" else ""
                android.util.Log.w("WebDAV", "MOVE failed: ${response.code}$suffix")
                throw java.io.IOException("MOVE failed: ${response.code}$suffix")
            }
        }
    }

    // FIX-REVIEW-24/09-#5: MOVE khong ghi de (Overwrite: F) — dung cho luan
    // temp+MOVE create-only cua backup: dich da ton tai -> 412, giu nguyen ban
    // co san thay vi ghi de mat du lieu nguoi dung.
    suspend fun moveFileNoOverwrite(oldUrl: String, newUrl: String) = withContext(Dispatchers.IO) {

        val request = Request.Builder().withAuth(authState).url(oldUrl).method("MOVE", null)
            .header("Destination", newUrl).header("Overwrite", "F").build()

        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errorBody = readCappedBody(response, MAX_ERROR_BODY_BYTES)?.take(200)?.trim().orEmpty()
                val suffix = if (errorBody.isNotBlank()) " - $errorBody" else ""
                throw java.io.IOException("MOVE failed: ${response.code}$suffix")
            }
        }
    }

    // FIX-REVIEW-24/09-#5: PUT create-only (If-None-Match: *) — dich da ton tai
    // -> 412 Precondition Failed, khong ghi de. Dung de danh dich truoc khi MOVE.
    suspend fun uploadStreamIfAbsent(
        fileUrl: String, inputStream: InputStream, totalContentLength: Long,
        contentType: String, onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit
    ) = withContext(Dispatchers.IO) {
        val requestBody = object : RequestBody() {
            override fun contentType() = contentType.toMediaTypeOrNull()
            override fun contentLength() = totalContentLength
            override fun writeTo(sink: BufferedSink) {
                inputStream.source().use { source ->
                    var totalBytesRead = 0L
                    var readCount = 0L
                    while (source.read(sink.buffer, 262144L).also { readCount = it } != -1L) {
                        sink.emit()
                        totalBytesRead += readCount
                        onProgress(totalBytesRead, totalContentLength)
                    }
                }
            }
        }
        val request = Request.Builder().withAuth(authState).url(fileUrl).put(requestBody)
            .header("If-None-Match", "*")
            .withCallGroup(CALL_GROUP_TRANSFER)
            .build()
        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw Exception("NAS từ chối tệp: ${response.code}")
        }
    }

    // P1-4: COPY mac dinh KHONG ghi de (Overwrite: F). Ly do nhu renameFile.
    suspend fun copyFile(oldUrl: String, newUrl: String) = withContext(Dispatchers.IO) {

        val request = Request.Builder().withAuth(authState).url(oldUrl).method("COPY", null)
            .header("Destination", newUrl).header("Overwrite", "F").build()

        optimizedClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errorBody = readCappedBody(response, MAX_ERROR_BODY_BYTES)?.take(200)?.trim().orEmpty()
                val suffix = if (errorBody.isNotBlank()) " - $errorBody" else ""
                android.util.Log.w("WebDAV", "COPY failed: ${response.code}$suffix")
                throw java.io.IOException("COPY failed: ${response.code}$suffix")
            }
        }
    }

    suspend fun uploadFile(fileUrl: String, file: java.io.File, contentType: String) = withContext(Dispatchers.IO) {


        java.io.FileInputStream(file).use { inputStream ->

            uploadStreamWithProgress(fileUrl, inputStream, file.length(), contentType, { _, _ -> })

        }

    }



    suspend fun downloadFile(url: String, destFile: java.io.File) = withContext(Dispatchers.IO) {

        val request = Request.Builder().withAuth(authState).url(url)
            .withCallGroup(CALL_GROUP_TRANSFER).build()

        optimizedClient.newCall(request).execute().use { response ->

            if (!response.isSuccessful) throw Exception("Lỗi tải xuống: ${response.code}")

            val body = response.body ?: throw Exception("Empty body")

            java.io.FileOutputStream(destFile).use { fos ->

                body.byteStream().copyTo(fos)

            }

        }

    }

    suspend fun createEmptyFile(url: String) = withContext(Dispatchers.IO) {

        val requestBody = ByteArray(0).toRequestBody(null, 0, 0)

        val request = Request.Builder().withAuth(authState).url(url).put(requestBody).build()

        optimizedClient.newCall(request).execute().use { response ->

            if (!response.isSuccessful) throw Exception("Lỗi tạo file: ${response.code}")

        }

    }

    fun extractApiError(response: okhttp3.Response): String? {
        return extractApiErrorStructured(response)?.message
    }

    data class StructuredApiError(
        val message: String,
        val code: String = "",
        val reason: String = "",
        val cap: Int = -1,
        val active: Int = -1,
        val retryAfterS: Long = 0L
    )

    fun extractApiErrorStructured(response: okhttp3.Response): StructuredApiError? {
        return runCatching {
            val bodyStr = readCappedBody(response, MAX_JSON_BODY_BYTES) ?: ""
            if (bodyStr.isBlank()) return@runCatching null
            val json = runCatching { org.json.JSONObject(bodyStr) }.getOrNull()
            if (json != null) {
                val err = json.optString("error", "")
                if (err.isBlank()) return@runCatching null
                return@runCatching StructuredApiError(
                    message = err,
                    code = json.optString("code", ""),
                    reason = json.optString("reason", ""),
                    cap = json.optInt("cap", -1),
                    active = json.optInt("active", -1),
                    retryAfterS = json.optLong("retry_after_s", 0L)
                )
            }
            val match = Regex("\"error\"\\s*:\\s*\"([^\"]+)\"").find(bodyStr)
            val msg = match?.groupValues?.get(1)?.ifBlank { null } ?: return@runCatching null
            StructuredApiError(message = msg)
        }.getOrNull()
    }

}



// ════════════════════════════════════════════════════════════════════════════

// WebDavRepository — Truy vấn dữ liệu qua WebDAV + Room Cache

// ════════════════════════════════════════════════════════════════════════════



class WebDavRepository(

    private val webDavManager: WebDavManager,

    private val database: AppDatabase

) {

    suspend fun getCachedFiles(url: String): List<CachedFile> = withContext(Dispatchers.IO) {

        WebDavManager.drainPendingCacheClear()
        database.fileDao().getFiles(url, currentAccountKey())

    }



    fun getFilesStream(url: String): Flow<PagingData<NasFile>> {

        val key = currentAccountKey()
        return Pager(

            config = PagingConfig(pageSize = 50, enablePlaceholders = false, prefetchDistance = 20, initialLoadSize = 150),

            pagingSourceFactory = { database.fileDao().getFilesPaged(url, key) }

        ).flow.map { pagingData ->

            pagingData.map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified) }

        }

    }



    /** Reconcile a complete directory response without discarding hashes for unchanged files. */
    internal suspend fun cacheDirectoryListing(
        url: String, files: List<NasFile>, auth: WebDavManager.AuthState, showHidden: Boolean
    ) = withContext(Dispatchers.IO) {
        database.withTransaction {
            if (auth != WebDavManager.currentAuthState()) return@withTransaction
            val key = currentAccountKey(auth)
            WebDavManager.drainPendingCacheClear()
            val dao = database.fileDao()
            val previous = dao.getFiles(url, key).associateBy { it.path }.toMutableMap()
            val changed = mutableListOf<CachedFile>()
            for (file in files) {
                val old = previous.remove(file.path)
                if (old != null && old.contentLength == file.contentLength &&
                    old.lastModified == file.lastModified && old.isDirectory == file.isDirectory
                ) {
                    if (old.name != file.name || old.contentType != file.contentType || old.accountKey != key) {
                        changed.add(old.copy(name = file.name, contentType = file.contentType, accountKey = key))
                    }
                } else {
                    changed.add(CachedFile(file.path, file.name, file.isDirectory, file.contentType,
                        url, file.contentLength, file.lastModified, accountKey = key))
                }
            }
            changed.chunked(500).forEach { dao.insertFiles(it) }
            previous.values.forEach {
                if (showHidden || (!it.name.startsWith(".") && it.name != "@eaDir" && it.name != "#recycle")) {
                    dao.deleteFileByPath(it.path)
                }
            }
        }
    }

    suspend fun getRemoteFilesAndCache(url: String): List<NasFile> = withContext(Dispatchers.IO) {

        // F7: chup key TRUOC request — doi phien giua chung thi du lieu van gan
        // key phien da gui request (khong luu nham sang phien moi). Neu key doi
        // giua chung, ket qua van nhat quan voi phien cu.
        val key = currentAccountKey()
        val remoteFiles = kotlinx.coroutines.withTimeout(120000L) { webDavManager.listFiles(url) }

        // P2-8: ghi kem accountKey cua phien hien tai; xoa cu cung scope.
        kotlinx.coroutines.withTimeout(45000L) {

            database.withTransaction {

                WebDavManager.drainPendingCacheClear()
                database.fileDao().deleteByParentPath(url, key)

                remoteFiles.chunked(500).forEach { batch ->

                    database.fileDao().insertFiles(batch.map {

                        CachedFile(path = it.path, name = it.name, isDirectory = it.isDirectory, contentType = it.contentType, parentPath = url, contentLength = it.contentLength, lastModified = it.lastModified, accountKey = key)

                    })

                }

            }

        }

        remoteFiles

    }



    suspend fun getDuplicateFiles(): List<NasFile> = withContext(Dispatchers.IO) {

        QueryCache.cached("duplicates") {

            database.fileDao().getVerifiedDuplicateFiles(currentAccountKey()).distinctBy { java.net.URI(it.path).rawPath }.groupBy { it.fullHash to it.contentLength }.values.filter { it.size > 1 }.flatten().map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified, it.fullHash) }

        }

    }



    suspend fun getLatestPhotos(): List<NasFile> = withContext(Dispatchers.IO) {

        database.fileDao().getLatestPhotos(currentAccountKey()).map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified) }

    }



    suspend fun getRecentVideos(): List<NasFile> = withContext(Dispatchers.IO) {

        database.fileDao().getRecentVideos(currentAccountKey()).map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified) }

    }



    suspend fun searchGlobal(keyword: String): List<NasFile> = withContext(Dispatchers.IO) {
        database.fileDao().searchFiles(keyword, currentAccountKey()).map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified) }
    }

    // Tìm kiếm cache giới hạn trong root — thay full-table scan 25k rows.
    suspend fun searchCacheUnder(rootPrefix: String, keyword: String): List<NasFile> = withContext(Dispatchers.IO) {
        database.fileDao().searchFilesUnder(rootPrefix, keyword, currentAccountKey()).map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified) }
    }

    @Deprecated("Dùng searchCacheUnder() — full-table scan gây OOM thư viện lớn")
    suspend fun getAllFilesForMap(): List<NasFile> = withContext(Dispatchers.IO) {
        database.fileDao().getAllFilesForMap().map { NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified) }
    }

    suspend fun saveDiscoveredFiles(files: List<NasFile>, parentUrl: String) = withContext(Dispatchers.IO) {
        if (files.isEmpty()) return@withContext
        // P2-8: ghi kem accountKey phien hien tai.
        val key = currentAccountKey()
        try {
            database.fileDao().insertFiles(files.map {
                CachedFile(path = it.path, name = it.name, isDirectory = it.isDirectory, contentType = it.contentType, parentPath = parentUrl, contentLength = it.contentLength, lastModified = it.lastModified, accountKey = key)
            })
        } catch (_: Exception) {}
    }



    suspend fun getSystemLogs(): List<SystemLog> = withContext(Dispatchers.IO) { database.logDao().getRecentLogs() }

    suspend fun addSystemLog(type: String, module: String, message: String) = withContext(Dispatchers.IO) {

        database.logDao().insertLog(SystemLog(type = type, module = module, message = message))

    }

    suspend fun clearSystemLogs() = withContext(Dispatchers.IO) { database.logDao().clearAllLogs() }

    suspend fun removeDuplicateFromDb(path: String) = withContext(Dispatchers.IO) { database.fileDao().deleteFileByPath(path) }

}



object QueryCache {
    fun invalidate(key: String) { cache.remove(key) }

    private val cache = ConcurrentHashMap<String, Pair<Long, Any>>()

    private const val CACHE_DURATION_MS = 5000L

    // FIX #9: Dung Mutex de ngan check-then-act race condition.
    // Khi hai coroutine dong thoi thay cache miss -> deu goi loader() -> duplicate work.
    // ConcurrentHashMap chi an toan cho single operations, khong cho compound check-then-put.
    private val mutex = kotlinx.coroutines.sync.Mutex()

    /** P2-8: xoa toan bo cache (goi khi doi phien dang nhap). */
    fun clear() {
        cache.clear()
    }

    suspend fun <T> cached(key: String, loader: suspend () -> T): T {

        // Fast-path: kiem tra ngoai lock de tranh overhead Mutex khi cache hit
        val entry = cache[key]

        if (entry != null && System.currentTimeMillis() - entry.first < CACHE_DURATION_MS) {

            @Suppress("UNCHECKED_CAST") return entry.second as T

        }

        // Slow-path: serialize bang Mutex de chi 1 coroutine goi loader()
        return mutex.withLock {

            // Double-check sau khi lay lock (coroutine khac co the da load xong)
            val entryNow = cache[key]

            if (entryNow != null && System.currentTimeMillis() - entryNow.first < CACHE_DURATION_MS) {

                @Suppress("UNCHECKED_CAST") return@withLock entryNow.second as T

            }

            val value = loader()

            cache[key] = Pair(System.currentTimeMillis(), value as Any)

            value

        }

    }

}
