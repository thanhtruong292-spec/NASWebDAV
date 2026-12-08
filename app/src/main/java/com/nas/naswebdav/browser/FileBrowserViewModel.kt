package com.nas.naswebdav.browser

import com.nas.naswebdav.buildWebDavTrashUrl

import com.nas.naswebdav.R
import android.content.Context
import android.util.JsonReader
import android.util.JsonToken
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.paging.PagingData
import androidx.paging.cachedIn
import com.nas.naswebdav.NasApplication
import com.nas.naswebdav.NasFile
import com.nas.naswebdav.WebDavManager
import com.nas.naswebdav.toApiBaseUrl
import com.nas.naswebdav.WebDavRepository
import com.nas.naswebdav.encodeWebDavSegment
import com.nas.naswebdav.buildWebDavRestoreTargetUrl
import com.nas.naswebdav.ThumbnailAuditData
import com.nas.naswebdav.toNasDisplayName
import com.nas.naswebdav.toNasRelativePath
import com.nas.naswebdav.utils.SystemLogger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import java.util.Stack
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal fun rebaseWebDavUrl(url: String, oldBaseUrl: String, newBaseUrl: String): String? {
    val oldBase = oldBaseUrl.trimEnd('/') + "/"
    if (!url.startsWith(oldBase)) return null
    return newBaseUrl.trimEnd('/') + "/" + url.removePrefix(oldBase)
}

internal fun relativeWebDavSearchRoot(baseUrl: String, folderUrl: String): String? = runCatching {
    val base = java.net.URI(baseUrl)
    val folder = java.net.URI(folderUrl)
    if (!base.scheme.equals(folder.scheme, ignoreCase = true) ||
        !base.rawAuthority.equals(folder.rawAuthority, ignoreCase = true)) return@runCatching null
    val prefix = base.path.trimEnd('/') + "/"
    val path = folder.path.trimEnd('/') + "/"
    if (!path.startsWith(prefix)) null else path.removePrefix(prefix).trim('/')
}.getOrNull()

private suspend fun okhttp3.Call.awaitResponseBody(rejectAuthFailure: Boolean = false): String? =
    awaitParsedBody(rejectAuthFailure) { it.string() }

private suspend fun <T> okhttp3.Call.awaitParsedBody(
    rejectAuthFailure: Boolean, parse: (okhttp3.ResponseBody) -> T
): T? = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(object : okhttp3.Callback {
        override fun onFailure(call: okhttp3.Call, error: java.io.IOException) {
            if (continuation.isActive) continuation.resumeWithException(error)
        }

        override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
            try {
                val body = response.use {
                    if (rejectAuthFailure && it.code in listOf(401, 403)) throw SecurityException("NAS từ chối truy cập.")
                    if (it.isSuccessful) it.body?.let(parse) else null
                }
                if (continuation.isActive) continuation.resume(body)
            } catch (error: Exception) {
                if (continuation.isActive) continuation.resumeWithException(error)
            }
        }
    })
}

internal const val DIRECTORY_PREVIEW_SIZE = 300

private fun JsonReader.readDirectoryEntry(parent: String): NasFile {
    var name: String? = null
    var directory: Boolean? = null
    var size: Long? = null
    var mtime: Long? = null
    var mime: String? = null
    beginObject()
    while (hasNext()) {
        when (nextName()) {
            "name" -> name = nextString()
            "is_dir" -> directory = nextBoolean()
            "size" -> size = nextLong()
            "mtime" -> mtime = nextLong()
            "mime" -> if (peek() == JsonToken.NULL) nextNull() else mime = nextString().ifBlank { null }
            else -> skipValue()
        }
    }
    endObject()
    val child = requireNotNull(name)
    require(child.isNotEmpty() && child != "." && child != ".." && '/' !in child)
    val isDir = requireNotNull(directory)
    val segment = java.net.URLEncoder.encode(child, "UTF-8").replace("+", "%20")
    val url = parent + segment + if (isDir) "/" else ""
    return NasFile(child, url, isDir, mime, requireNotNull(size), requireNotNull(mtime))
}

private fun readDirectoryListing(
    reader: JsonReader, folder: String, onPreview: ((List<NasFile>) -> Unit)?
): List<NasFile>? = with(reader) {
    val parent = folder.trimEnd('/') + "/"
    var rows: ArrayList<NasFile>? = null
    var ok: Boolean? = null
    var total: Int? = null
    beginObject()
    while (hasNext()) {
        when (nextName()) {
            "items" -> {
                require(rows == null)
                val entries = ArrayList<NasFile>()
                beginArray()
                while (hasNext()) {
                    entries.add(readDirectoryEntry(parent))
                    if (entries.size == DIRECTORY_PREVIEW_SIZE && ok != false) onPreview?.invoke(entries.toList())
                }
                endArray()
                rows = entries
            }
            "ok" -> ok = nextBoolean()
            "total" -> total = nextInt()
            else -> skipValue()
        }
    }
    endObject()
    rows?.takeIf { ok == true && (total == null || it.size == total) && peek() == JsonToken.END_DOCUMENT }
}

/**
 * FileBrowserViewModel — Primary owner of file-browser state.
 *
 * Quản lý: Navigation (currentUrl, urlStack), file list (fileList, pagedFilesFlow),
 *          Loading state (isLoading, loadGeneration), pending deletes,
 *          batch operations, image viewer counter, text preview.
 *
 * Phase 7a.1: State migrated from WebDavViewModel facade. Facade since deleted
 * (Phase 7d.7). UI now reads state directly from this VM.
 */
class FileBrowserViewModel(
    private val repository: WebDavRepository,
    private val appContext: Context = NasApplication.instance.applicationContext
) : ViewModel() {

    // UI prefs reactive — survive rotation (VM scoped), thay đọc prefs trong composable.
    private val prefsRepo = com.nas.naswebdav.utils.PreferencesRepository.get(appContext)
    val fileSort: StateFlow<String> = prefsRepo.fileSort
    val viewModeName: StateFlow<String> = prefsRepo.viewMode
    fun setFileSort(mode: String) {
        prefsRepo.setFileSort(mode)
        if (!isNameSort()) clearDirectoryPreview()
    }
    private fun isNameSort() = fileSort.value == "name" || fileSort.value == "name_asc"
    fun setViewModeName(mode: String) = prefsRepo.setViewMode(mode)
    fun markFilesViewed(paths: Collection<String>) = prefsRepo.markViewed(paths)

    // ═══ NAVIGATION STATE (Phase 7a.1 — moved from facade) ═══

    var currentUrl by androidx.compose.runtime.mutableStateOf("")
        private set
    internal val urlStack: Stack<String> = Stack()
    var errorMessage by androidx.compose.runtime.mutableStateOf<String?>(null)
        private set
    var isSpecialMode by androidx.compose.runtime.mutableStateOf(false)
        private set
    var specialTitle by androidx.compose.runtime.mutableStateOf("")
        private set

    // ═══ FILE LIST STATE ═══

    var fileList by androidx.compose.runtime.mutableStateOf<List<NasFile>>(emptyList())
        private set

    /** Set tracks file paths pending deletion — prevents files from reappearing after refresh. */
    internal val pendingDeletes: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /** Guards against stale coroutines overwriting newer UI state when loadCurrentUrl() is invoked again. */
    private var directoryJob: Job? = null
    private var loadGeneration = 0
    private var showingDirectoryPreview = false
    private fun clearDirectoryPreview() {
        if (showingDirectoryPreview) {
            fileList = emptyList()
            showingDirectoryPreview = false
        }
    }

    private val _pagedFilesFlow = MutableStateFlow<Flow<PagingData<NasFile>>>(emptyFlow())
    val pagedFilesFlow = _pagedFilesFlow.asStateFlow()

    private val _thumbnailAudit = MutableStateFlow<ThumbnailAuditData?>(null)
    val thumbnailAudit = _thumbnailAudit.asStateFlow()
    internal fun updateThumbnailAudit(value: ThumbnailAuditData?) { _thumbnailAudit.value = value }
    internal fun updatePagedFilesFlow(value: Flow<PagingData<NasFile>>) { _pagedFilesFlow.value = value }
    internal fun incrementLoadGeneration(): Int {
        clearDirectoryPreview()
        return ++loadGeneration
    }

    // ═══ LOADING / ERROR STATE ═══

    var isLoading by androidx.compose.runtime.mutableStateOf(false)
        private set

    // ═══ BATCH OPERATION STATE ═══

    var isBatchProcessing by androidx.compose.runtime.mutableStateOf(false)
        private set
    var batchProcessType by androidx.compose.runtime.mutableStateOf("")
        private set
    var batchProcessProgress by androidx.compose.runtime.mutableFloatStateOf(0f)
        private set
    var batchProcessCurrentFile by androidx.compose.runtime.mutableStateOf("")
        private set

    // ═══ IMAGE VIEWER COUNTER ═══

    var totalImagesInFolder by androidx.compose.runtime.mutableIntStateOf(0)
        private set
    var loadedImagesCount by androidx.compose.runtime.mutableIntStateOf(0)
        private set

    // ═══ TEXT PREVIEW ═══

    var textPreviewContent by androidx.compose.runtime.mutableStateOf<String?>(null)
        internal set
    var textPreviewSeq by androidx.compose.runtime.mutableIntStateOf(0)
        private set
    var textPreviewError by androidx.compose.runtime.mutableStateOf<String?>(null)
        private set
    var textPreviewName by androidx.compose.runtime.mutableStateOf("")
        private set

    // ═══ PLACEHOLDER METHODS — implement Phase 5b ═══

    /** Group 1 — Navigation. */
    fun openFolder(file: NasFile) {
        urlStack.push(currentUrl)
        currentUrl = if (file.path.endsWith("/")) file.path else "${file.path}/"
        fileList = emptyList()
        isLoading = true
        loadCurrentUrl()
    }

    fun openSpecificUrl(url: String, title: String) {
        viewModelScope.launch(Dispatchers.IO) {
            withContext(Dispatchers.Main) {
                urlStack.clear()
                isSpecialMode = true
                specialTitle = title
                val targetUrl = if (url.endsWith("/")) url else "$url/"
                currentUrl = targetUrl
                fileList = emptyList()
                isLoading = true
            }
            val targetUrl = if (url.endsWith("/")) url else "$url/"
            if (title == "Thùng rác") {
                try {
                    WebDavManager.createFolder(targetUrl)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    android.util.Log.w("FileBrowser", "createFolder trash: ${e.message}")
                }
            }
            withContext(Dispatchers.Main) { loadCurrentUrl() }
        }
    }

    fun refresh() {
        if (isSpecialMode) {
            when (specialTitle) {
                "Ảnh mới nhất" -> showLatestPhotos()
                "Video gần đây" -> showRecentVideos()
                else -> loadCurrentUrl(forceRefresh = true) // Cho Thùng rác
            }
        } else {
            loadCurrentUrl(forceRefresh = true)
        }
    }

    fun refreshAfterConnectionCheck(oldBaseUrl: String, activeBaseUrl: String) {
        if (activeBaseUrl.isBlank()) return
        if (currentUrl.isBlank()) {
            resetToDefaultMode()
            return
        }
        if (oldBaseUrl != activeBaseUrl) {
            currentUrl = rebaseWebDavUrl(currentUrl, oldBaseUrl, activeBaseUrl) ?: activeBaseUrl
            for (index in 0 until urlStack.size) {
                urlStack[index] = rebaseWebDavUrl(urlStack[index], oldBaseUrl, activeBaseUrl) ?: activeBaseUrl
            }
        }
        refresh()
    }

    fun resetToDefaultMode() {
        isSpecialMode = false
        specialTitle = ""
        urlStack.clear()
        currentUrl = WebDavManager.currentBaseUrl
        fileList = emptyList()
        isLoading = true
        loadCurrentUrl()
    }

    fun navigateToUrl(url: String) {
        currentUrl = url
        fileList = emptyList()
        isLoading = true
        loadCurrentUrl()
    }

    fun goBack(): Boolean {
        if (urlStack.isNotEmpty()) {
            currentUrl = urlStack.pop()
            fileList = emptyList()
            isLoading = true
            loadCurrentUrl()
            return true
        }
        return false
    }

    /**
     * Windows-Explorer-style search: finds files matching [keyword] in any
     * subdirectory under the current browser root (not just the root itself).
     *
     * Strategy:
     * 1. Instant Room-cache results (files already browsed)
     * 2. BFS PROPFIND from root: list root → enqueue all subfolders →
     *    list each subfolder → match files → enqueue deeper folders
     *    Limits: depth ≤ 8, folders ≤ 1000, results ≤ 500 (prevents OOM)
     */
    fun searchGlobal(keyword: String) {
        val normalizedQuery = keyword.trim()
        if (normalizedQuery.isBlank()) {
            clearSearch()
            return
        }
        val searchToken = ++searchGeneration
        searchJob?.cancel()
        searchCallGroup?.let(WebDavManager::cancelActiveCalls)
        val searchRootUrl = WebDavManager.currentBaseUrl
        if (searchRootUrl.isBlank()) {
            clearSearch()
            return
        }
        searchCatalogueIncomplete = false
        _isSearchActive.value = true
        activeSearchQuery = normalizedQuery
        _searchResults.value = emptyList()
        // Token chong job cu (bi cancel cham) de ket qua cu len sau khi job
        // moi da xong — moi pass kiem tra token truoc khi post Main.
        val callGroup = "$searchCallGroupPrefix:$searchToken"
        searchCallGroup = callGroup
        searchJob = viewModelScope.launch(Dispatchers.IO) {
            // Debounce 300ms: go "anh" lien tuc chi cham 1 lan BFS thay vi
            // 3 lan (moi lan 3 luong PROPFIND khap NAS).
            delay(300)
            if (!isActive) return@launch

            val results = ConcurrentHashMap<String, NasFile>()
            val normalizedSearchRoot = if (searchRootUrl.endsWith("/")) searchRootUrl else "$searchRootUrl/"
            val relativeRoot = relativeWebDavSearchRoot(WebDavManager.currentBaseUrl, searchRootUrl)

            // Cached scoped results are visible while the NAS index request runs.
            try {
                repository.searchCacheUnder(normalizedSearchRoot, normalizedQuery).forEach { file ->
                    results[file.path] = file
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                SystemLogger.log("WARNING", "FileBrowser", "Room cache search failed silently")
            }
            if (results.isNotEmpty() && searchToken == searchGeneration) {
                val cachedList = results.values.toList()
                withContext(Dispatchers.Main) {
                    if (searchToken == searchGeneration) _searchResults.value = cachedList
                }
            }

            // Pass 0: Gọi Server API /api/search quét siêu tốc trực tiếp trong phạm vi thư mục hiện tại
            try {
                val apiBaseUrl = WebDavManager.currentBaseUrl.toApiBaseUrl()
                if (apiBaseUrl.isNotBlank() && relativeRoot != null) {
                    val encodedQ = java.net.URLEncoder.encode(normalizedQuery, "UTF-8")
                    val encodedRoot = java.net.URLEncoder.encode(relativeRoot, "UTF-8")
                    val searchApiUrl = "$apiBaseUrl/api/search?q=$encodedQ&root=$encodedRoot"
                    val request = okhttp3.Request.Builder()
                        .url(searchApiUrl)
                        .header("Authorization", WebDavManager.currentAuthHeader())
                        .get()
                        .build()
                    val jsonStr = NasApplication.instance.fastApiClient.newCall(request).awaitResponseBody()
                    if (!jsonStr.isNullOrEmpty()) {
                        var jsonObj = org.json.JSONObject(jsonStr)
                        repeat(4) {
                            if (!jsonObj.optBoolean("index_ready") && jsonObj.optString("index_incomplete_reason") == "scan_in_progress") {
                                delay(250)
                                val updated = NasApplication.instance.fastApiClient.newCall(request).awaitResponseBody()
                                if (!updated.isNullOrEmpty()) jsonObj = org.json.JSONObject(updated)
                            }
                        }
                        if (jsonObj.optBoolean("success", false)) {
                            val arr = jsonObj.optJSONArray("results")
                            val indexed = jsonObj.has("index_ready")
                            if (arr != null && (arr.length() > 0 || indexed)) {
                                val authoritative = if (jsonObj.has("index_ready")) {
                                    jsonObj.optBoolean("index_ready", false)
                                } else arr.length() > 0
                                val apiFiles = mutableListOf<NasFile>()
                                if (authoritative) results.clear()
                                for (i in 0 until arr.length()) {
                                    val obj = arr.getJSONObject(i)
                                    // FIX-SEARCH-ENCODE: backend cu tra path RAW (space/dau/#?&
                                    // giu nguyen) gay hong Intent VLC + ExoPlayer. Chuan hoa qua
                                    // toValidUrl (encode theo segment, giu '/') de khop PROPFIND
                                    // va de toFastMediaUrl khong double-encode.
                                    val rawPath = obj.getString("path")
                                    // CODEX P1: toValidUrl giu slash goc — dir tu backend khong co "/"
                                    // thi tu them theo isDirectory, file giu nguyen de GET truc tiep dung.
                                    val isDir = obj.getBoolean("isDirectory")
                                    val dirFixed = if (isDir && !rawPath.endsWith("/")) "$rawPath/" else rawPath
                                    val normPath = com.nas.naswebdav.toValidUrl(dirFixed)
                                    val file = NasFile(
                                        name = obj.getString("name"),
                                        path = normPath,
                                        isDirectory = isDir,
                                        contentType = obj.optString("contentType", ""),
                                        contentLength = obj.optLong("contentLength", 0L),
                                        lastModified = obj.optLong("lastModified", 0L)
                                    )
                                    results[file.path] = file
                                    apiFiles.add(file)
                                }
                                for ((parent, files) in apiFiles.groupBy {
                                    it.path.trimEnd('/').substringBeforeLast('/') + "/"
                                }) {
                                    repository.saveDiscoveredFiles(files, parent)
                                }
                                val apiList = results.values.toList()
                                if (searchToken != searchGeneration) return@launch // query moi da chay
                                withContext(Dispatchers.Main) {
                                    if (searchToken != searchGeneration) return@withContext
                                    _searchResults.value = apiList
                                    searchCatalogueIncomplete = indexed && !authoritative
                                    _isSearchActive.value = false
                                }
                                return@launch
                            }
                        }
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                SystemLogger.log("WARNING", "FileBrowser", "API search pass failed silently")
            }

            // Pass 2: Quét đa luồng nhẹ nhàng (3 workers + delay 35ms) để không gây treo hay hao phí tài nguyên NAS
            val queue = ConcurrentLinkedQueue<Pair<String, Int>>()
            val visited = ConcurrentHashMap.newKeySet<String>()
            val root = com.nas.naswebdav.toValidUrl(if (searchRootUrl.endsWith("/")) searchRootUrl else "$searchRootUrl/")
            queue.add(root to 0)

            val activeWorkers = java.util.concurrent.atomic.AtomicInteger(0)
            val foldersVisited = java.util.concurrent.atomic.AtomicInteger(0)
            val maxDepth = 6
            val maxFolders = 400
            val maxResults = 300
            val workerCount = 3 // 3 luồng vừa phải tránh gây áp lực CPU NAS

            val updateMutex = Mutex()
            // CC-004 P1-8b: buffer gom file de batch-insert SQLite (200 file/lan).
            val pendingBatch = java.util.Collections.synchronizedList(mutableListOf<Pair<NasFile, String>>())

            coroutineScope {
                repeat(workerCount) {
                    launch(Dispatchers.IO) {
                        while (isActive && foldersVisited.get() < maxFolders && results.size < maxResults) {
                            val item = queue.poll()
                            if (item == null) {
                                if (activeWorkers.get() == 0 && queue.isEmpty()) break
                                delay(15)
                                continue
                            }

                            val (folderUrl, depth) = item
                            val normalizedFolder = folderUrl.trimEnd('/').lowercase()

                            // Bỏ qua tuyệt đối các thư mục rác / hệ thống / cache để không phí tài nguyên
                            if (normalizedFolder.contains("/.trash") ||
                                normalizedFolder.contains("/@eadir") ||
                                normalizedFolder.contains("/#recycle") ||
                                normalizedFolder.contains("/.thumbnails") ||
                                normalizedFolder.contains("/.git") ||
                                normalizedFolder.contains("/.cache") ||
                                normalizedFolder.contains("/\$recycle.bin") ||
                                normalizedFolder.contains("/system volume information") ||
                                normalizedFolder.contains("/android/data") ||
                                normalizedFolder.contains("/android/obb")
                            ) continue

                            if (!visited.add(normalizedFolder) || depth > maxDepth) continue

                            activeWorkers.incrementAndGet()
                            foldersVisited.incrementAndGet()

                            try {
                                delay(35) // Tạm dừng 35ms giữa mỗi folder để duy trì CPU NAS < 5%
                                // CC-004 P1-8: timeout tung PROPFIND 15s — 1 folder treo
                                // (HDD spin-up) khong kep ca search 400 folders.
                                val children = try {
                                    withTimeout(15_000) { WebDavManager.listFiles(folderUrl, callGroup) }
                                } catch (_: kotlinx.coroutines.TimeoutCancellationException) { emptyList() }
                                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                                catch (_: Exception) { emptyList() }
                                // CC-004 P1-8b: batch DB — gom 10 folders roi ghi 1 lan,
                                // thay vi moi folder 1 transaction SQLite (cham + lock).
                                pendingBatch.addAll(children.map { it to folderUrl })
                                if (pendingBatch.size >= 200 || queue.isEmpty()) {
                                    try {
                                        val grouped = pendingBatch.groupBy({ it.second }, { it.first })
                                        for ((parent, files) in grouped) {
                                            repository.saveDiscoveredFiles(files, parent)
                                        }
                                    } catch (_: Exception) {
                                        SystemLogger.log("WARNING", "FileBrowser", "Batch DB insert failed silently")
                                    }
                                    pendingBatch.clear()
                                }
                                var hasNewMatch = false
                                for (file in children) {
                                    if (matchesQuery(file.name, normalizedQuery) && results.size < maxResults) {
                                        results[file.path] = file
                                        hasNewMatch = true
                                    }
                                    if (file.isDirectory && depth < maxDepth && !file.name.startsWith(".")) {
                                        val dirPath = com.nas.naswebdav.toValidUrl(if (file.path.endsWith("/")) file.path else "${file.path}/")
                                        queue.add(dirPath to depth + 1)
                                    }
                                }

                                if (hasNewMatch && isActive && searchToken == searchGeneration) {
                                    val currentMatches = results.values.toList()
                                    updateMutex.withLock {
                                        withContext(Dispatchers.Main) {
                                            if (searchToken == searchGeneration) _searchResults.value = currentMatches
                                        }
                                    }
                                }
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                SystemLogger.log("WARNING", "FileBrowser", "Worker iteration failed silently")
                            } finally {
                                activeWorkers.decrementAndGet()
                            }
                        }
                    }
                }
            }

            // CC-004 P1-8b: flush phan con lai trong buffer batch-insert.
            if (pendingBatch.isNotEmpty()) {
                try {
                    val grouped = pendingBatch.groupBy({ it.second }, { it.first })
                    for ((parent, files) in grouped) {
                        repository.saveDiscoveredFiles(files, parent)
                    }
                } catch (_: Exception) {
                    SystemLogger.log("WARNING", "FileBrowser", "Final batch DB insert failed silently")
                }
                pendingBatch.clear()
            }

            withContext(Dispatchers.Main) {
                if (searchToken != searchGeneration) return@withContext // query moi da chay
                _searchResults.value = results.values.toList()
                _isSearchActive.value = false
            }
        }
    }

    fun searchFiles(query: String) {
        searchGlobal(query)
    }

    fun matchesQuery(name: String, query: String): Boolean {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return true
        val n = name.lowercase()

        // 1. Chuỗi con trực tiếp (có phân biệt/không phân biệt chữ hoa thường)
        if (n.contains(q)) return true

        // 2. Chuỗi con tiếng Việt không dấu
        val normName = removeDiacritics(n)
        val normQuery = removeDiacritics(q)
        if (normName.contains(normQuery)) return true

        // 3. Khớp đa từ (Tất cả từ trong câu truy vấn phải xuất hiện trong tên)
        val tokens = normQuery.split(Regex("\\s+")).filter { it.isNotBlank() }
        if (tokens.size > 1 && tokens.all { normName.contains(it) }) return true

        // 4. Khớp chữ cái đầu từng từ (Acronym/Word-boundary match)
        val words = normName.split(Regex("[\\s._\\-]+")).filter { it.isNotBlank() }
        if (words.size >= q.length) {
            val acronym = words.mapNotNull { it.firstOrNull() }.joinToString("")
            if (acronym.contains(q)) return true
        }

        return false
    }

    fun calculateRelevanceScore(name: String, query: String): Int {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return 0
        val n = name.lowercase()
        val normName = removeDiacritics(n)
        val normQuery = removeDiacritics(q)

        var score = 0
        if (n == q || normName == normQuery) score += 1000
        else if (n.startsWith(q) || normName.startsWith(normQuery)) score += 500
        else if (n.contains(q) || normName.contains(normQuery)) score += 200
        else {
            val tokens = normQuery.split(Regex("\\s+")).filter { it.isNotBlank() }
            if (tokens.size > 1 && tokens.all { normName.contains(it) }) score += 100
            else score += 50
        }
        return score
    }

    private fun removeDiacritics(str: String): String {
        val nfdNormalized = java.text.Normalizer.normalize(str, java.text.Normalizer.Form.NFD)
        val diacriticalRegex = Regex("\\p{InCombiningDiacriticalMarks}+")
        return diacriticalRegex.replace(nfdNormalized, "")
            .replace('đ', 'd').replace('Đ', 'd')
    }

    // ═══ RECURSIVE SEARCH STATE ═══

    var activeSearchQuery by androidx.compose.runtime.mutableStateOf("")
        private set

    private val _searchResults = MutableStateFlow<List<NasFile>>(emptyList())
    val searchResults: StateFlow<List<NasFile>> = _searchResults.asStateFlow()

    var searchCatalogueIncomplete by androidx.compose.runtime.mutableStateOf(false)
        private set

    private val _isSearchActive = MutableStateFlow(false)
    val isSearchActive: StateFlow<Boolean> = _isSearchActive.asStateFlow()

    private var searchJob: Job? = null
    // Tang moi lan searchGlobal() chay — job cu (cancel cham) khong duoc de
    // ket qua cu len sau khi job moi da co ket qua.
    @Volatile private var searchGeneration = 0
    private val searchCallGroupPrefix = "file-search:${java.util.UUID.randomUUID()}"
    private var searchCallGroup: String? = null

    /** Clear recursive search state and cancel any in-progress search. */
    fun clearSearch() {
        searchGeneration++
        searchJob?.cancel()
        searchCallGroup?.let(WebDavManager::cancelActiveCalls)
        searchCallGroup = null
        activeSearchQuery = ""
        searchCatalogueIncomplete = false
        _isSearchActive.value = false
        _searchResults.value = emptyList()
    }

    fun showLatestPhotos() = showRecentMedia("image", "Ảnh mới nhất")

    fun showRecentVideos() = showRecentMedia("video", "Video gần đây")

    private fun showRecentMedia(kind: String, title: String) {
        directoryJob?.cancel()
        viewModelScope.launch {
            val generation = incrementLoadGeneration()
            val auth = WebDavManager.currentAuthState()
            isLoading = true
            isSpecialMode = true
            specialTitle = title
            fileList = emptyList()
            errorMessage = null
            try {
                val base = auth.baseUrl
                val basePath = java.net.URI(base).path.trimEnd('/')
                val root = basePath.removePrefix("/webdav").trim('/')
                val queryRoot = java.net.URLEncoder.encode(root, "UTF-8")
                val request = okhttp3.Request.Builder()
                    .url("${base.toApiBaseUrl()}/api/media/recent?kind=$kind&root=$queryRoot")
                    .tag(WebDavManager.AuthState::class.java, auth)
                    .header("Authorization", auth.authHeader)
                    .build()
                val body = try {
                    NasApplication.instance.fastApiClient.newCall(request).awaitResponseBody(rejectAuthFailure = true)
                } catch (_: java.io.IOException) {
                    null
                }
                val response = body?.let { org.json.JSONObject(it) }
                val files = if (response?.optString("source") == "file_index") {
                    val rows = response.getJSONArray("items")
                    List(rows.length()) { index ->
                        val row = rows.getJSONObject(index)
                        NasFile(row.getString("name"), com.nas.naswebdav.catalogueFileUrl(base, row.getString("path")),
                            false, row.optString("mime"), row.getLong("size"), row.getLong("mtime"))
                    }
                } else {
                    if (kind == "image") repository.getLatestPhotos() else repository.getRecentVideos()
                }
                if (generation == loadGeneration && auth == WebDavManager.currentAuthState()) {
                    fileList = files
                    errorMessage = when {
                        response?.optString("source") != "file_index" -> "Chỉ hiển thị dữ liệu đã lưu trên điện thoại."
                        !response.optBoolean("index_ready") -> "Danh mục NAS đang cập nhật. Danh sách có thể chưa đầy đủ."
                        else -> null
                    }
                }
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                if (generation == loadGeneration && auth == WebDavManager.currentAuthState()) {
                    errorMessage = appContext.getString(R.string.browser_error_prefix, error.message.orEmpty())
                }
            } finally {
                if (generation == loadGeneration) isLoading = false
            }
        }
    }

    private suspend fun fetchDirectoryViaRustApi(
        dirUrl: String, auth: WebDavManager.AuthState, showHidden: Boolean,
        onPreview: ((List<NasFile>) -> Unit)?
    ): List<NasFile>? {
        if (auth.baseUrl.isBlank() || relativeWebDavSearchRoot(auth.baseUrl, dirUrl) == null) return null
        val relPath = com.nas.naswebdav.FileMutationSync.toRelativePath(dirUrl)
        val encodedPath = java.net.URLEncoder.encode(relPath, "UTF-8")
        val hiddenFlag = if (showHidden) "1" else "0"
        val request = okhttp3.Request.Builder()
            .url("${auth.baseUrl.toApiBaseUrl()}/api/files/list?path=$encodedPath&show_hidden=$hiddenFlag")
            .tag(WebDavManager.AuthState::class.java, auth)
            .header("Authorization", auth.authHeader)
            .build()
        return try {
            NasApplication.instance.fastApiClient.newCall(request).awaitParsedBody(rejectAuthFailure = true) { body ->
                try {
                    JsonReader(body.charStream()).use { readDirectoryListing(it, dirUrl, onPreview) }
                } catch (_: IllegalStateException) {
                    null // JSON token has the wrong type.
                } catch (_: IllegalArgumentException) {
                    null // Missing or invalid directory entry.
                }
            }
        } catch (_: java.io.IOException) {
            null
        }
    }

    private fun notifyServerFileMutation(context: Context, action: String, oldUrl: String, newUrl: String? = null) {
        viewModelScope.launch(Dispatchers.IO) {
            com.nas.naswebdav.FileMutationSync.notifyOrEnqueue(
                context = context.applicationContext,
                baseUrl = WebDavManager.currentBaseUrl,
                authHeader = WebDavManager.currentAuthHeader(),
                action = action,
                oldUrl = oldUrl,
                newUrl = newUrl
            )
        }
    }

    private fun loadCurrentUrl(forceRefresh: Boolean = false) {
        clearSearch()
        directoryJob?.cancel()
        val gen = incrementLoadGeneration()
        val folder = currentUrl
        val showHidden = isSpecialMode
        val auth = WebDavManager.currentAuthState()
        fun isCurrent() = gen == loadGeneration && auth == WebDavManager.currentAuthState()
        fun visible(file: NasFile) = file.path !in pendingDeletes && (showHidden || !file.name.startsWith("."))
        directoryJob = viewModelScope.launch {
            errorMessage = null
            updatePagedFilesFlow(repository.getFilesStream(folder).cachedIn(viewModelScope))
            try {
                val cached = withContext(Dispatchers.IO) {
                    repository.getCachedFiles(folder).map {
                        NasFile(it.name, it.path, it.isDirectory, it.contentType, it.contentLength, it.lastModified)
                    }.filter(::visible)
                }
                if (!isCurrent()) return@launch
                fileList = cached
                isLoading = forceRefresh || cached.isEmpty()

                var reading = true
                val onPreview: ((List<NasFile>) -> Unit)? = if (cached.isEmpty() && isNameSort()) {
                    { rows ->
                        launch(Dispatchers.Main.immediate) {
                            if (reading && isCurrent() && isNameSort()) {
                                showingDirectoryPreview = true
                                fileList = rows.filter(::visible)
                            }
                        }
                        Unit
                    }
                } else null
                val listing = try {
                    fetchDirectoryViaRustApi(folder, auth, showHidden, onPreview)
                } finally {
                    reading = false
                }
                if (!isCurrent()) return@launch
                if (listing == null) clearDirectoryPreview()
                val fresh = listing ?: repository.getRemoteFilesAndCache(folder)
                val filtered = withContext(Dispatchers.Default) { fresh.filter(::visible) }
                if (!isCurrent()) return@launch
                showingDirectoryPreview = false
                fileList = filtered
                isLoading = false
                if (listing != null) repository.cacheDirectoryListing(folder, listing, auth, showHidden)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isCurrent()) {
                    isLoading = false
                    if (fileList.isEmpty() || forceRefresh) {
                        errorMessage = appContext.getString(R.string.browser_error_prefix, e.message.orEmpty())
                    }
                }
            } finally {
                if (gen == loadGeneration) clearDirectoryPreview()
            }
        }
    }

    fun deleteFile(context: Context, file: NasFile) {
        viewModelScope.launch(Dispatchers.IO) {
            // Đánh dấu pendingDeletes và cập nhật UI ngay lập tức
            pendingDeletes.add(file.path)
            withContext(Dispatchers.Main) {
                fileList = fileList.filter { it.path != file.path }
            }
            var deletedSuccessfully = false
            var lastError: Exception? = null

            // 1. Thử chuyển file vào Thùng rác (.trash/) qua WebDAV MOVE
            var trashUrl = file.path.toTrashUrl()
            if (trashUrl != null) {
                try {
                    val trashParentUrl = trashUrl.substringBeforeLast('/')
                    try { WebDavManager.createFolder(trashParentUrl) } catch (ce: kotlinx.coroutines.CancellationException) { throw ce } catch (_: Exception) {}
                    WebDavManager.renameFile(file.path, trashUrl)
                    deletedSuccessfully = true
                    notifyServerFileMutation(context, "trash", file.path, trashUrl)
                    try {
                        NasApplication.instance.database.trashMetaDao().insert(
                            com.nas.naswebdav.TrashMeta(trashPath = trashUrl, originalPath = file.path)
                        )
                    } catch (dbEx: kotlinx.coroutines.CancellationException) { throw dbEx } catch (dbEx: Exception) {
                        android.util.Log.w("FileBrowser", "DB sync failed after single delete to trash", dbEx)
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
                    // F8: dich trash trung ten (412 — xoa A/photo.jpg, tao lai,
                    // xoa nua -> cung ten trash) -> doi ten duy nhat + timestamp
                    // nhu batch, giu originalPath dung. Loi khac -> GIU FILE (P1-3).
                    if ((e.message ?: "").contains("412")) {
                        try {
                            trashUrl = file.path.toTrashUrlUnique()
                            if (trashUrl != null) {
                                WebDavManager.renameFile(file.path, trashUrl)
                                deletedSuccessfully = true
                                notifyServerFileMutation(context, "trash", file.path, trashUrl)
                                try {
                                    NasApplication.instance.database.trashMetaDao().insert(
                                        com.nas.naswebdav.TrashMeta(trashPath = trashUrl, originalPath = file.path)
                                    )
                                } catch (dbEx: kotlinx.coroutines.CancellationException) { throw dbEx } catch (dbEx: Exception) {
                                    android.util.Log.w("FileBrowser", "DB sync failed after single delete to trash (unique)", dbEx)
                                }
                                android.util.Log.w("FileBrowser", "Trash dich ton tai, doi ten duy nhat: ${file.name}")
                            } else {
                                lastError = e
                            }
                        } catch (e2: kotlinx.coroutines.CancellationException) { throw e2 } catch (e2: Exception) {
                            android.util.Log.w("FileBrowser", "WebDAV MOVE to .trash (unique) failed, giu file: ${e2.message}")
                            com.nas.naswebdav.utils.SystemLogger.log("WARNING", "FileBrowser",
                                "MOVE trash that bai (${file.path}) — giu file, khong xoa vinh vien: ${e2.message}")
                            lastError = e2
                        }
                    } else {
                        // P1-3: MOVE trash that bai -> GIU FILE + bao loi, KHONG
                        // fallback DELETE vinh vien.
                        android.util.Log.w("FileBrowser", "WebDAV MOVE to .trash failed, giu file: ${e.message}")
                        com.nas.naswebdav.utils.SystemLogger.log("WARNING", "FileBrowser",
                            "MOVE trash that bai (${file.path}) — giu file, khong xoa vinh vien: ${e.message}")
                        lastError = e
                    }
                }
            }

            // P1-3: KHONG con fallback DELETE vinh vien khi MOVE trash that bai.
            // Chi DELETE truc tiep khi KHONG tinh duoc trashUrl (drive goc,
            // khong co vi tri trash hop le) — day la truong hop cau truc,
            // khong phai loi runtime, va da bao loi ro cho user.
            if (!deletedSuccessfully && trashUrl == null) {
                try {
                    WebDavManager.deleteFile(file.path, file.isDirectory)
                    deletedSuccessfully = true
                    notifyServerFileMutation(context, "delete", file.path)
                } catch (e: Exception) {
                    android.util.Log.e("FileBrowser", "WebDAV DELETE failed: ${e.message}", e)
                    lastError = e
                }
            }

            if (deletedSuccessfully) {
                // Xóa khỏi Room Cache DB để khi refresh ứng dụng không bị khôi phục lại từ SQLite
                repository.removeDuplicateFromDb(file.path)
            } else {
                pendingDeletes.remove(file.path)
            }

            withContext(Dispatchers.Main) {
                if (deletedSuccessfully) {
                    com.nas.naswebdav.GlobalUiViewModel.emitToast(context.getString(R.string.browser_delete_success, file.name))
                } else {
                    val errText = lastError?.message ?: context.getString(R.string.browser_webdav_system_error)
                    com.nas.naswebdav.GlobalUiViewModel.emitToast(context.getString(R.string.browser_delete_failure, file.name, errText))
                    fileList = fileList + file
                }
            }
        }
    }

    /**
     * R4: xoa VINH VIEN file DANG O TRONG TRASH (da duoc user xac nhan o UI).
     * Tach khoi deleteFile() — ham do dung cho file thuong (MOVE vao trash).
     * Goi deleteFile() cho file trong trash se dung lai trash URL -> MOVE ve
     * chinh no -> that bai (hoi quy P1-3). Ham nay DELETE truc tiep + xoa meta.
     */
    fun deletePermanently(context: Context, file: NasFile) {
        viewModelScope.launch(Dispatchers.IO) {
            pendingDeletes.add(file.path)
            withContext(Dispatchers.Main) {
                fileList = fileList.filter { it.path != file.path }
            }
            try {
                WebDavManager.deleteFile(file.path, file.isDirectory)
                notifyServerFileMutation(context, "delete", file.path)
                try {
                    NasApplication.instance.database.trashMetaDao().deleteByTrashPath(file.path)
                } catch (dbEx: kotlinx.coroutines.CancellationException) { throw dbEx } catch (dbEx: Exception) {
                    android.util.Log.w("FileBrowser", "DB sync failed after permanent delete", dbEx)
                }
                repository.removeDuplicateFromDb(file.path)
                withContext(Dispatchers.Main) {
                    com.nas.naswebdav.GlobalUiViewModel.emitToast(context.getString(R.string.browser_delete_success, file.name))
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                pendingDeletes.remove(file.path)
                com.nas.naswebdav.utils.SystemLogger.log("ERROR", "FileBrowser",
                    "Xóa vĩnh viễn thất bại (${file.path}): ${e.message}")
                withContext(Dispatchers.Main) {
                    errorMessage = context.getString(R.string.browser_delete_failure, file.name, e.message.orEmpty())
                    fileList = fileList + file
                }
            }
        }
    }

    // R5: ten trash DUY NHAT theo nguon. A/photo.jpg va B/photo.jpg khac
    // parent -> ten trash khac nhau (them hash parent), khong dung do 412.
    // TrashMeta luu originalPath day du de restore + hien thi ten goc.
    private fun String.toTrashUrl(): String? =
        buildWebDavTrashUrl(WebDavManager.currentBaseUrl, this)

    // F8: ten trash duy nhat cho lan xoa LAP LAI cung duong dan (xoa -> tao lai
    // -> xoa nua: cung parent hash -> trung ten). Them timestamp de phan biet.
    private fun String.toTrashUrlUnique(): String? {
        val base = toTrashUrl() ?: return null
        val ts = System.currentTimeMillis()
        val dot = base.lastIndexOf('.')
        val slash = base.lastIndexOf('/')
        return if (dot > slash) {
            base.substring(0, dot) + "__" + ts + base.substring(dot)
        } else {
            base + "__" + ts
        }
    }

    fun deleteMultipleFiles(context: Context, filesToDelete: List<NasFile>) {
        if (filesToDelete.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            enqueueBatchOperation(context, "DELETE", filesToDelete, "")
        }
    }

    fun batchCopyFiles(context: Context, filesToCopy: List<NasFile>, destUrl: String) {
        if (filesToCopy.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            enqueueBatchOperation(context, "COPY", filesToCopy, destUrl)
        }
    }

    fun batchMoveFiles(context: Context, filesToMove: List<NasFile>, destUrl: String) {
        if (filesToMove.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            enqueueBatchOperation(context, "MOVE", filesToMove, destUrl)
        }
    }

    private suspend fun enqueueBatchOperation(context: Context, operation: String, files: List<NasFile>, destUrl: String) {
        withContext(Dispatchers.Main) {
            isBatchProcessing = true
            batchProcessType = operation
            batchProcessProgress = 0f
        }

        val payloadFile = withContext(Dispatchers.IO) {
            try {
                val payloadDir = java.io.File(context.cacheDir, "batch_payloads").apply { mkdirs() }
                val file = java.io.File(payloadDir, "batch_${operation}_${System.currentTimeMillis()}.json")
                val payloadItems = org.json.JSONArray()
                files.forEach { item ->
                    payloadItems.put(org.json.JSONObject().apply {
                        put("path", item.path)
                        put("name", item.name)
                    })
                }
                file.writeText(
                    org.json.JSONObject().put("files", payloadItems).toString(),
                    Charsets.UTF_8
                )
                file
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    isBatchProcessing = false
                    errorMessage = context.getString(R.string.browser_batch_prepare_error, e.message.orEmpty())
                }
                return@withContext null
            }
        } ?: return

        val inputData = androidx.work.Data.Builder()
            .putString("operation", operation)
            .putString("payloadFile", payloadFile.absolutePath)
            .putString("destUrl", destUrl)
            .putString("baseUrl", WebDavManager.currentBaseUrl)
            .build()

        val workRequest = androidx.work.OneTimeWorkRequestBuilder<com.nas.naswebdav.BatchOperationWorker>()
            .setInputData(inputData)
            .addTag("BATCH_OPERATION")
            .build()

        withContext(Dispatchers.IO) {
            androidx.work.WorkManager.getInstance(context)
                .enqueueUniqueWork("BatchOperation_$operation", androidx.work.ExistingWorkPolicy.APPEND_OR_REPLACE, workRequest)
        }

        viewModelScope.launch(Dispatchers.Main) {
            androidx.work.WorkManager.getInstance(context)
                .getWorkInfoByIdFlow(workRequest.id)
                .collect { workInfo ->
                    if (workInfo != null) {
                        val completed = workInfo.progress.getInt("completed", 0)
                        val total = workInfo.progress.getInt("total", files.size)
                        batchProcessProgress = if (total > 0) completed.toFloat() / total else 0f

                        if (workInfo.state == androidx.work.WorkInfo.State.SUCCEEDED ||
                            workInfo.state == androidx.work.WorkInfo.State.FAILED) {
                            batchProcessProgress = 1f
                            isBatchProcessing = false
                            val failCount = workInfo.progress.getInt("failCount", 0)
                            val shouldRefresh = when (operation) {
                                "COPY", "DELETE", "RESTORE" -> true
                                "MOVE" -> destUrl.startsWith(currentUrl) || failCount > 0
                                else -> false
                            }
                            if (shouldRefresh) {
                                refresh()
                            }
                            throw kotlinx.coroutines.CancellationException("Batch WorkInfo collector finished")
                        }
                    }
                }
        }
    }

    fun renameFile(context: Context, file: NasFile, newName: String) {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val newUrl = file.path.substringBeforeLast('/') + "/" + encodeWebDavSegment(newName)
                WebDavManager.renameFile(file.path, newUrl)
                notifyServerFileMutation(context, "rename", file.path, newUrl)
                refresh()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.w("FileBrowser", "renameFile: ${e.message}")
                withContext(Dispatchers.Main) {
                    errorMessage = context.getString(R.string.browser_rename_failure, e.message.orEmpty())
                }
            }
        }
    }

    fun createFolder(context: Context, folderName: String) {
        // P2-5: chup snapshot thu muc DANG DUYET (currentUrl) truoc khi launch —
        // ban cu dung WebDavManager.currentBaseUrl (root) nen tao nham o root
        // khi dang o thu muc con. Refresh sau thanh cong de hien thu muc moi.
        val destDir = currentUrl.ifBlank { WebDavManager.currentBaseUrl }
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val sep = if (destDir.endsWith("/")) "" else "/"
                val encodedName = encodeWebDavSegment(folderName)
                val targetUrl = destDir + sep + encodedName + "/"
                WebDavManager.createFolder(targetUrl)
                notifyServerFileMutation(context, "create", targetUrl, targetUrl)
                refresh()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.w("FileBrowser", "createFolder: ${e.message}")
                withContext(Dispatchers.Main) {
                    errorMessage = context.getString(R.string.browser_create_folder_failure, e.message.orEmpty())
                }
            }
        }
    }

    fun restoreFile(context: Context, file: NasFile) {
        viewModelScope.launch(Dispatchers.IO) {
            val trashMetaDao = NasApplication.instance.database.trashMetaDao()
            val meta = runCatching { trashMetaDao.findByTrashPath(file.path) }.getOrNull()
            // P2-6: thieu metadata -> dung ham restore chung (tach drive + ten,
            // khong phai removePrefix). Neu dich trung nguon (URL tuyet doi,
            // khong xac dinh duoc goc) -> BAO LOI ro, khong MOVE ve chinh no.
            val targetUrl = meta?.originalPath
                ?: buildWebDavRestoreTargetUrl(
                    WebDavManager.currentBaseUrl, file.path, file.name, file.isDirectory)
            if (targetUrl == file.path) {
                com.nas.naswebdav.utils.SystemLogger.log("ERROR", "FileBrowser",
                    "Khôi phục thất bại (${file.path}): thiếu metadata gốc, không xác định được đích.")
                withContext(Dispatchers.Main) {
                    errorMessage = context.getString(R.string.browser_restore_failure, "thiếu thông tin gốc")
                }
                return@launch
            }
            try {
                WebDavManager.renameFile(file.path, targetUrl)
                notifyServerFileMutation(context, "restore", file.path, targetUrl)
                trashMetaDao.deleteByTrashPath(file.path)
                refresh()
            } catch (e: Exception) {
                errorMessage = context.getString(R.string.browser_restore_failure, e.message.orEmpty())
            }
        }
    }

    fun restoreMultipleFiles(context: Context, filesToRestore: List<NasFile>) {
        if (filesToRestore.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            enqueueBatchOperation(context, "RESTORE", filesToRestore, "")
        }
    }

    fun unzipFile(context: Context, filePath: String) {
        try {
            val relativePath = filePath.toNasRelativePath()
            val apiBase = WebDavManager.currentBaseUrl.toApiBaseUrl()
            if (apiBase.isBlank() || relativePath.isBlank()) return
            val fileName = filePath.toNasDisplayName()
            val jsonBody = org.json.JSONObject().apply {
                put("file_path", "/webdav/$relativePath")
                put("path", "/webdav/$relativePath")
            }.toString()
            
            com.nas.naswebdav.GlobalUiViewModel.emitToast("Tác vụ giải nén ($fileName) đang chạy trên NAS")

            val inputData = androidx.work.Data.Builder()
                .putString("taskType", "UNZIP")
                .putString("apiUrl", "$apiBase/api/file/unzip")
                .putString("jsonBody", jsonBody)
                .putString("taskLabel", "Giai nen $fileName")
                .build()

            val workRequest = androidx.work.OneTimeWorkRequestBuilder<com.nas.naswebdav.LongRunningApiWorker>()
                .setInputData(inputData)
                .addTag("LONG_RUNNING_API")
                .build()

            androidx.work.WorkManager.getInstance(context)
                .enqueueUniqueWork("Unzip_$relativePath", androidx.work.ExistingWorkPolicy.KEEP, workRequest)
        } catch (e: Exception) {
            errorMessage = "Giải nén thất bại: ${e.message}"
        }
    }

    var selectedMediaExif by androidx.compose.runtime.mutableStateOf<Map<String, String>>(emptyMap())
        private set

    /** Nén thư mục thành file ZIP bằng Rust trên NAS (POST /api/zip). */
    fun zipFolder(context: Context, folderPath: String) {
        try {
            val relativePath = folderPath.toNasRelativePath()
            val apiBase = WebDavManager.currentBaseUrl.toApiBaseUrl()
            if (apiBase.isBlank() || relativePath.isBlank()) return
            val folderName = folderPath.toNasDisplayName()
            val jsonBody = org.json.JSONObject().apply {
                put("path", "/webdav/$relativePath")
            }.toString()

            com.nas.naswebdav.GlobalUiViewModel.emitToast("Tác vụ nén ZIP ($folderName) đang chạy trên NAS")

            val inputData = androidx.work.Data.Builder()
                .putString("taskType", "ZIP")
                .putString("apiUrl", "$apiBase/api/zip")
                .putString("jsonBody", jsonBody)
                .putString("taskLabel", "Nen ZIP $folderName")
                .build()

            val workRequest = androidx.work.OneTimeWorkRequestBuilder<com.nas.naswebdav.LongRunningApiWorker>()
                .setInputData(inputData)
                .addTag("LONG_RUNNING_API")
                .build()

            androidx.work.WorkManager.getInstance(context)
                .enqueueUniqueWork("Zip_$relativePath", androidx.work.ExistingWorkPolicy.KEEP, workRequest)
        } catch (e: Exception) {
            errorMessage = "Nén ZIP thất bại: ${e.message}"
        }
    }

    /** Đọc siêu dữ liệu EXIF (ngày chụp, máy ảnh, GPS) siêu tốc từ NAS Rust (GET /api/media/exif). */
    fun fetchMediaExif(filePath: String) {
        val baseUrl = WebDavManager.currentBaseUrl
        if (baseUrl.isBlank() || filePath.isBlank()) return
        viewModelScope.launch(Dispatchers.IO) {
            val result = linkedMapOf<String, String>()
            try {
                val rel = filePath.toNasRelativePath()
                val encoded = java.net.URLEncoder.encode("/webdav/$rel", "UTF-8")
                val apiUrl = "${baseUrl.toApiBaseUrl()}/api/media/exif?path=$encoded"
                val req = okhttp3.Request.Builder()
                    .url(apiUrl)
                    .header("Authorization", WebDavManager.currentAuthHeader())
                    .get()
                    .build()
                NasApplication.instance.fastApiClient.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val json = org.json.JSONObject(resp.body?.string().orEmpty())
                        val exif = json.optJSONObject("exif") ?: json
                        val dateTaken = exif.optString("date_taken", "")
                        val make = exif.optString("camera_make", "")
                        val model = exif.optString("camera_model", "")
                        if (dateTaken.isNotEmpty() && dateTaken != "null") result["Ngày chụp"] = dateTaken
                        val cam = listOf(make, model).filter { it.isNotEmpty() && it != "null" }.joinToString(" ")
                        if (cam.isNotEmpty()) result["Máy ảnh"] = cam
                        if (!exif.isNull("latitude") && !exif.isNull("longitude")) {
                            result["GPS"] = String.format("%.5f, %.5f", exif.optDouble("latitude"), exif.optDouble("longitude"))
                        }
                    }
                }
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                com.nas.naswebdav.utils.SystemLogger.log("WARNING", "MediaExif", "Không đọc được EXIF ($filePath): ${e.message}")
            } finally {
                withContext(Dispatchers.Main) {
                    selectedMediaExif = result
                }
            }
        }
    }

    fun clearErrorMessage() {
        errorMessage = null
    }

    fun fetchTextPreview(path: String) {
        textPreviewContent = null
        textPreviewError = null
        viewModelScope.launch(Dispatchers.IO) {
            try {
                // CC-004 P1-3: chuan hoa URL truoc khi GET — path raw co space/dau/#?&%
                // se gay IllegalArgumentException / 404 trong OkHttp.
                val safePath = com.nas.naswebdav.toValidUrl(path)
                val targetUri = java.net.URI(safePath)
                val baseUri = runCatching { java.net.URI(WebDavManager.currentBaseUrl) }.getOrNull()
                if (baseUri == null ||
                    !targetUri.scheme.equals(baseUri.scheme, true) ||
                    !targetUri.host.equals(baseUri.host, true)
                ) {
                    withContext(Dispatchers.Main) {
                        textPreviewError = "Không thể mở xem trước ngoài máy chủ NAS hiện tại."
                        textPreviewSeq++
                    }
                    return@launch
                }
                val request = okhttp3.Request.Builder()
                    .url(safePath)
                    .let(WebDavManager::tagCurrentAuth)
                    .get()
                    .build()
                NasApplication.instance.fastApiClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) {
                        withContext(Dispatchers.Main) {
                            textPreviewError = "Không thể đọc tệp (HTTP ${response.code})."
                            textPreviewSeq++
                        }
                        return@launch
                    }
                    val text = response.body?.byteStream()?.bufferedReader(Charsets.UTF_8)?.use { reader ->
                        val maxChars = 128 * 1024
                        val buf = CharArray(8192)
                        val sb = StringBuilder()
                        while (sb.length < maxChars) {
                            val n = reader.read(buf, 0, minOf(buf.size, maxChars - sb.length))
                            if (n <= 0) break
                            sb.appendRange(buf, 0, n)
                        }
                        if (reader.read() != -1) {
                            sb.append("\n\n... [Đã cắt bớt để bảo vệ bộ nhớ, tối đa 128 KB]")
                        }
                        sb.toString()
                    } ?: ""
                    withContext(Dispatchers.Main) {
                        textPreviewContent = text
                        textPreviewError = null
                        textPreviewSeq++
                    }
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.w("FileBrowser", "fetchTextPreview: ${e.message}")
                withContext(Dispatchers.Main) {
                    textPreviewError = "Không thể đọc tệp: ${e.message ?: "Lỗi kết nối"}"
                    textPreviewSeq++
                }
            }
        }
    }
}
