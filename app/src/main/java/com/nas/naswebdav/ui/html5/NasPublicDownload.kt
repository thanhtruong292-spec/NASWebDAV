package com.nas.naswebdav.ui.html5

import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.nas.naswebdav.NasApplication
import com.nas.naswebdav.WebDavManager
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.ResponseBody

private const val DOWNLOAD_FOLDER = "NASWebDAV"

@Composable
internal fun rememberNasDownloadAction(onFeedback: (String, String) -> Unit): (List<String>) -> Unit {
    val context = LocalContext.current
    val notify by rememberUpdatedState(onFeedback)
    val uiScope = rememberCoroutineScope()
    var downloadJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    var pendingDownload by remember { mutableStateOf<Pair<List<String>, WebDavManager.AuthState>?>(null) }

    fun startDownloads(paths: List<String>, auth: WebDavManager.AuthState) {
        if (auth != WebDavManager.captureAuthSession()) {
            notify("Phiên NAS đã thay đổi. Hãy tải lại từ danh sách tệp.", "error")
            return
        }
        notify("Đang tải ${paths.size} tệp về Downloads/NASWebDAV…", "info")
        downloadJob = uiScope.launch {
            val saved = withContext(Dispatchers.IO) {
                val client = NasApplication.instance.fastApiClient.newBuilder()
                    .followRedirects(false)
                    .build()
                val base = auth.baseUrl.trimEnd('/')
                var completed = 0
                for (path in paths) {
                    if (!isActive || auth != WebDavManager.captureAuthSession()) break
                    try {
                        val rawUrl = if (path.startsWith("http://", true) || path.startsWith("https://", true)) {
                            path
                        } else {
                            "$base/${path.trimStart('/')}"
                        }
                        val url = rawUrl.toHttpUrlOrNull() ?: continue
                        if (!isSameNasTargetUrl(url.toString(), auth.baseUrl)) continue
                        val name = url.pathSegments.last().replace(Regex("[/\\\\\\p{Cntrl}]"), "_")
                            .takeIf { it.isNotBlank() && it != "." && it != ".." } ?: continue
                        val request = okhttp3.Request.Builder().url(url)
                            .tag(WebDavManager.AuthState::class.java, auth)
                            .build()
                        client.newCall(request).execute().use { response ->
                            val body = response.body ?: return@use
                            if (response.code != 200) return@use
                            if (classifyHtml5FileOpenAction(name) == Html5FileOpenAction.IMAGE &&
                                body.contentType()?.let { it.type == "text" || it.subtype == "json" } == true
                            ) return@use
                            saveNasDownload(context, name, body)
                            completed++
                        }
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // Continue with the rest of the batch and report the failed count.
                    }
                }
                completed
            }
            when (saved) {
                0 -> notify("Không tải được ${paths.size} tệp. Kiểm tra kết nối NAS và dung lượng máy.", "error")
                paths.size -> notify("Đã lưu $saved tệp vào Downloads/NASWebDAV", "success")
                else -> notify("Đã lưu $saved/${paths.size} tệp vào Downloads/NASWebDAV. ${paths.size - saved} tệp tải lỗi.", "warning")
            }
        }
    }

    val downloadPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val request = pendingDownload
        pendingDownload = null
        if (request != null) {
            if (granted) startDownloads(request.first, request.second)
            else notify("Cần quyền ghi bộ nhớ để lưu tệp vào Downloads.", "error")
        }
    }

    return { paths ->
        val auth = WebDavManager.captureAuthSession()
        if (downloadJob?.isActive == true || pendingDownload != null) {
            notify("Đang có lượt tải. Vui lòng đợi hoàn tất.", "warning")
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q &&
            context.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
        ) {
            pendingDownload = paths to auth
            downloadPermission.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
        } else {
            startDownloads(paths, auth)
        }
    }
}

private suspend fun saveNasDownload(context: Context, name: String, body: ResponseBody) {
    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase(Locale.ROOT))
        ?: body.contentType()?.toString()
        ?: "application/octet-stream"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/$DOWNLOAD_FOLDER")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("Could not create public download")
        var published = false
        try {
            val output = resolver.openOutputStream(uri) ?: throw IOException("Could not open download")
            output.use { writeDownload(body, it) }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            if (resolver.update(uri, values, null, null) != 1) throw IOException("Could not publish download")
            published = true
        } finally {
            if (!published) runCatching { resolver.delete(uri, null, null) }
        }
    } else {
        val folder = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_FOLDER)
        if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException("Could not create Downloads folder")
        val temp = File.createTempFile(".nas-", ".part", folder)
        try {
            temp.outputStream().use { writeDownload(body, it) }
            val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
            var target = File(folder, name)
            var number = 1
            while (!target.createNewFile()) {
                target = File(folder, "${name.substring(0, dot)} (${number++})${name.substring(dot)}")
            }
            if (!temp.renameTo(target)) {
                target.delete()
                throw IOException("Could not publish download")
            }
            MediaScannerConnection.scanFile(context, arrayOf(target.path), arrayOf(mime), null)
        } finally {
            temp.delete()
        }
    }
}

private suspend fun writeDownload(body: ResponseBody, output: OutputStream) {
    val coroutine = currentCoroutineContext()
    val input = body.byteStream()
    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
    var length = 0L
    while (true) {
        coroutine.ensureActive()
        val count = input.read(buffer)
        if (count < 0) break
        output.write(buffer, 0, count)
        length += count
    }
    coroutine.ensureActive()
    val expected = body.contentLength()
    if (expected >= 0 && expected != length) throw IOException("Incomplete download")
}
