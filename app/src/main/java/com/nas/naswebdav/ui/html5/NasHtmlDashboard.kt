package com.nas.naswebdav.ui.html5

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.provider.OpenableColumns
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import com.nas.naswebdav.*
import com.nas.naswebdav.shared.SharedStateHolder
import com.nas.naswebdav.ui.screens.dashboardDiskMetric
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * HTML5 WebView Dashboard Bridge (Dark Slate + Glassmorphism + Cyan/Green/Yellow/Red).
 * Dung chung cho 4 tab: dashboard, apps, system, more.
 * Giu nguyen Native cho FileBrowser, MediaViewer, Login va AutoBackup Worker.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun NasHtmlDashboardScreen(
    viewName: String,
    onAction: (String, String?) -> Unit,
    onAccountAction: (String) -> Unit,
    onSystemLogVisibilityChanged: (Boolean) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val sysMonitorVM = LocalSystemMonitorVM.current
    val deviceVM = LocalDeviceManagementVM.current
    val smartToolsVM = LocalSmartToolsVM.current
    val autoBackupVM = LocalAutoBackupVM.current
    val fileBrowserVM = LocalFileBrowserVM.current
    val liveVM = LocalLivestreamVM.current
    val authVM = LocalAuthSessionVM.current
    val globalUiVM = LocalGlobalUiVM.current
    val connStatus by SharedStateHolder.connectionStatus.collectAsState()
    val thumbAudit by smartToolsVM.thumbnailAudit.collectAsState()
    val session = WebDavManager.currentAuthState()

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var pageLoaded by remember { mutableStateOf(false) }
    var activeHtmlTab by remember { mutableStateOf(viewName) }
    var htmlModalOpen by remember { mutableStateOf(false) }
    var systemLogOpen by remember { mutableStateOf(false) }
    var lastRootBackMs by remember { mutableLongStateOf(0L) }
    var timelineFilesCache by remember { mutableStateOf<List<NasFile>>(emptyList()) }

    fun postHtmlToast(message: String, kind: String = "info") {
        if (message.isBlank()) return
        val wv = webViewRef
        if (pageLoaded && wv != null) {
            wv.post {
                wv.evaluateJavascript(
                    "window.NasUI && window.NasUI.notifyToast(${JSONObject.quote(message)}, ${JSONObject.quote(kind)});",
                    null
                )
            }
        } else {
            globalUiVM.postToast(message)
        }
    }

    DisposableEffect(pageLoaded) {
        globalUiVM.html5ToastSinkActive = pageLoaded
        onDispose { globalUiVM.html5ToastSinkActive = false }
    }

    LaunchedEffect(pageLoaded, globalUiVM.toastMessages) {
        if (!pageLoaded || webViewRef == null) return@LaunchedEffect
        val pending = globalUiVM.toastMessages
        if (pending.isEmpty()) return@LaunchedEffect
        pending.forEach { item ->
            webViewRef?.evaluateJavascript(
                "window.NasUI && window.NasUI.notifyToast(${JSONObject.quote(item.message)}, \"info\");",
                null
            )
            globalUiVM.dismissToast(item.id)
        }
    }

    LaunchedEffect(pageLoaded, globalUiVM.showCommonDialog, globalUiVM.commonDialogMessage) {
        if (!pageLoaded || webViewRef == null || !globalUiVM.showCommonDialog) return@LaunchedEffect
        val msg = globalUiVM.commonDialogMessage
        val kind = when (globalUiVM.commonDialogType) {
            com.nas.naswebdav.ui.dialogs.DialogType.SUCCESS -> "success"
            com.nas.naswebdav.ui.dialogs.DialogType.ERROR -> "error"
            com.nas.naswebdav.ui.dialogs.DialogType.WARNING -> "warning"
            com.nas.naswebdav.ui.dialogs.DialogType.CONFIRM -> "info"
        }
        globalUiVM.dismiss()
        if (msg.isNotBlank()) {
            webViewRef?.evaluateJavascript(
                "window.NasUI && window.NasUI.notifyFeedback(${JSONObject.quote(kind)}, ${JSONObject.quote(msg)});",
                null
            )
        }
    }

    LaunchedEffect(pageLoaded, smartToolsVM.shouldAutoOpenDuplicates) {
        if (pageLoaded && smartToolsVM.shouldAutoOpenDuplicates && webViewRef != null) {
            smartToolsVM.shouldAutoOpenDuplicates = false
            webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.openAction('duplicate');", null)
        }
    }

    if (systemLogOpen) {
        DisposableEffect(Unit) {
            onSystemLogVisibilityChanged(true)
            onDispose { onSystemLogVisibilityChanged(false) }
        }
    }
    LaunchedEffect(fileBrowserVM.textPreviewSeq, pageLoaded, webViewRef) {
        if (!pageLoaded || webViewRef == null || fileBrowserVM.textPreviewSeq == 0) return@LaunchedEffect
        val payload = JSONObject().apply {
            val err = fileBrowserVM.textPreviewError
            if (!err.isNullOrBlank()) {
                put("error", err)
            } else {
                put("text", fileBrowserVM.textPreviewContent ?: "")
            }
        }.toString()
        webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.onTextPreviewLoaded($payload);", null)
    }

    LaunchedEffect(fileBrowserVM.errorMessage, pageLoaded, webViewRef) {
        val err = fileBrowserVM.errorMessage
        if (!pageLoaded || webViewRef == null || err.isNullOrBlank()) return@LaunchedEffect
        fileBrowserVM.clearErrorMessage()
        postHtmlToast(err, "error")
    }

    var filePageRequest by remember { mutableStateOf(Html5FilePageRequest()) }
    BackHandler(enabled = pageLoaded && webViewRef != null) {
        val wv = webViewRef ?: return@BackHandler
        wv.evaluateJavascript("window.NasUI && window.NasUI.handleBack()") { raw ->
            val res = raw?.trim()?.trim('"') ?: "root"
            when (res) {
                "bio_locked", "handled" -> Unit
                "files_back" -> {
                    if (!fileBrowserVM.goBack()) {
                        fileBrowserVM.resetToDefaultMode()
                        activeHtmlTab = "dashboard"
                        wv.evaluateJavascript("window.NasUI && window.NasUI.setView('dashboard');", null)
                    }
                }
                else -> {
                    if (htmlModalOpen) {
                        wv.evaluateJavascript("window.NasUI && window.NasUI.closeTopModal();", null)
                    } else {
                        val now = System.currentTimeMillis()
                        if (now - lastRootBackMs < 2000L) {
                            (context as? android.app.Activity)?.finish()
                        } else {
                            lastRootBackMs = now
                            postHtmlToast("Nhấn Back lần nữa để thoát")
                        }
                    }
                }
            }
        }
    }
    val uiScope = rememberCoroutineScope()
    val downloadFiles = rememberNasDownloadAction(::postHtmlToast)

    val torrentPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            uploadTorrentFileToNas(uiScope, context, uri)
            postHtmlToast("Đang gửi file .torrent lên NAS...")
        }
    }

    data class UploadSelection(val id: String, val uri: android.net.Uri, val folder: String, val auth: WebDavManager.AuthState)
    val failedSelections = remember { mutableMapOf<String, UploadSelection>() }
    var uploadBusy by remember { mutableStateOf(false) }

    fun publishUpload(id: String, status: String, progress: Int = 0, name: String? = null) {
        val payload = JSONObject().put("id", id).put("status", status).put("progress", progress)
        if (name != null) payload.put("name", name)
        webViewRef?.evaluateJavascript("window.NasUpload032 && window.NasUpload032.update($payload);", null)
    }

    fun uploadSelections(selections: List<UploadSelection>) {
        if (uploadBusy || selections.isEmpty()) return
        uploadBusy = true
        uiScope.launch {
            var changed = false
            try {
                selections.forEach { publishUpload(it.id, "waiting") }
                for (selection in selections) {
                    val (id, uri, folder, auth) = selection
                    failedSelections.remove(id)
                    val view = webViewRef
                    val outcome = withContext(Dispatchers.IO) {
                        if (WebDavManager.currentAuthState() != auth) return@withContext "unavailable"
                        WebDavManager.threadLocalAuth.set(auth)
                        var tempFile: java.io.File? = null
                        try {
                            val rawName = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                                if (cursor.moveToFirst()) cursor.getString(0) else null
                            } ?: throw java.io.IOException("Missing filename")
                            view?.post { publishUpload(id, "uploading", name = rawName) }
                            val safeName = rawName.replace('/', '_').replace('\\', '_').replace("..", "_").take(180)
                            val encoded = java.net.URLEncoder.encode(safeName, "UTF-8").replace("+", "%20")
                            val destUrl = "$folder/$encoded"
                            if (WebDavManager.fileExists(destUrl)) return@withContext "skipped"
                            val temp = java.io.File.createTempFile("webdav-upload-", ".part", context.cacheDir)
                            tempFile = temp
                            val input = context.contentResolver.openInputStream(uri) ?: throw java.io.IOException("Cannot open source")
                            input.use { source -> temp.outputStream().use { source.copyTo(it) } }
                            val mime = context.contentResolver.getType(uri) ?: "application/octet-stream"
                            var lastPercent = 0
                            temp.inputStream().use { source ->
                                WebDavManager.uploadStreamWithProgress(destUrl, source, temp.length(), mime, { written, total ->
                                    val percent = if (total > 0) (written.toDouble() / total * 100).toInt().coerceIn(0, 99) else 0
                                    if (percent > lastPercent) {
                                        lastPercent = percent
                                        view?.post { publishUpload(id, "uploading", percent) }
                                    }
                                }, createOnly = true)
                            }
                            FileMutationSync.notifyOrEnqueue(context.applicationContext, auth.baseUrl, auth.authHeader, "upload", destUrl, destUrl)
                            "done"
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (_: java.nio.file.FileAlreadyExistsException) {
                            "skipped"
                        } catch (_: Exception) {
                            "failed"
                        } finally {
                            tempFile?.delete()
                            WebDavManager.threadLocalAuth.remove()
                        }
                    }
                    if (outcome == "failed") failedSelections[id] = selection
                    if (outcome == "done") changed = true
                    publishUpload(id, outcome, if (outcome == "done") 100 else 0)
                }
            } finally {
                uploadBusy = false
                webViewRef?.evaluateJavascript("window.NasUpload032 && window.NasUpload032.finish();", null)
                if (changed) fileBrowserVM.refresh()
            }
        }
    }

    val uploadPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        val auth = WebDavManager.currentAuthState()
        val targetFolder = fileBrowserVM.currentUrl.ifBlank { auth.baseUrl }.trimEnd('/')
        if (uris.isEmpty()) {
            webViewRef?.evaluateJavascript("window.NasUpload032 && window.NasUpload032.finish();", null)
        } else {
            uploadSelections(uris.map { UploadSelection(java.util.UUID.randomUUID().toString(), it, targetFolder, auth) })
        }
    }

    // Initial data fetch on screen mount
    LaunchedEffect(Unit) {
        try { authVM.ensureSmartNetwork(context) } catch (_: Exception) {}
        withContext(Dispatchers.IO) { sysMonitorVM.fetchStatusNow() }
        sysMonitorVM.fetchStorageSummary()
        sysMonitorVM.fetchMetricsHistory(sysMonitorVM.metricsHours)
        deviceVM.fetchSmartData()
        deviceVM.loadSystemLogs()
        smartToolsVM.fetchThumbnailAudit()
        sysMonitorVM.fetchSystemProcesses(context)
    }

    LaunchedEffect(viewName, pageLoaded) {
        if (!pageLoaded) return@LaunchedEffect
        activeHtmlTab = viewName
        globalUiVM.activeHtmlTab = viewName
        if (viewName == "files" && fileBrowserVM.currentUrl.isBlank() && !fileBrowserVM.isSpecialMode) {
            fileBrowserVM.resetToDefaultMode()
        }
        webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.setView(${JSONObject.quote(viewName)});", null)
    }

    LaunchedEffect(deviceVM.showLogDialog, pageLoaded, webViewRef) {
        if (deviceVM.showLogDialog && pageLoaded && webViewRef != null) {
            webViewRef?.evaluateJavascript("window.NasSystemLogNotifications && window.NasSystemLogNotifications.open();", null)
            deviceVM.showLogDialog = false
        }
    }

    // Periodic refresh while HTML5 SPA UI is active
    LaunchedEffect(pageLoaded) {
        if (!pageLoaded) return@LaunchedEffect
        smartToolsVM.fetchThumbStatus()
        liveVM.refreshLivestreamState(context)
        deviceVM.fetchUsbImportStatus(compact = true, minIntervalMs = 5_000L)
        var tick = 0
        while (isActive) {
            if (!com.nas.naswebdav.AppConfig.IS_APP_FOREGROUND) {
                delay(4000L)
                continue
            }
            if (tick % 2 == 0) {
                withContext(Dispatchers.IO) { sysMonitorVM.fetchStatusNow() }
            }
            val fastThumbPoll = (activeHtmlTab == "system" || thumbAudit.running)
            val willFetchAudit = (tick % (if (fastThumbPoll) 2 else 15) == 0)
            if (!willFetchAudit && (smartToolsVM.thumbRunning || smartToolsVM.thumbPaused || tick % 5 == 0)) {
                smartToolsVM.fetchThumbStatus()
            }
            if ((liveVM.activeLivestreams.isNotEmpty() && tick % 2 == 0) || tick % 5 == 0) {
                liveVM.fetchLivestreamStatusOnly(context)
            }
            if (tick % 3 == 0 && (smartToolsVM.nasCleanupActive || smartToolsVM.isScanningDuplicates || smartToolsVM.isWorkerRunning)) {
                smartToolsVM.fetchDuplicateSchedule()
            }
            val usbStatus = deviceVM.usbImportState.status
            if (usbStatus == "copying" || usbStatus == "cancelling" || tick % 5 == 0) {
                deviceVM.fetchUsbImportStatus(compact = true, minIntervalMs = 2_000L)
            }
            if (tick % 10 == 0) {
                deviceVM.loadSystemLogs()
            }
            if (tick % 2 == 0) {
                autoBackupVM.fetchNasBackupSessions()
            }
            if (willFetchAudit) {
                smartToolsVM.fetchThumbnailAudit()
            }
            if (tick % 15 == 0) {
                sysMonitorVM.fetchMetricsHistory(sysMonitorVM.metricsHours)
            }
            val payload = withContext(Dispatchers.Default) {
                buildHtml5StateJson(
                    context = context,
                    authVM = authVM,
                    sysMonitorVM = sysMonitorVM,
                    deviceVM = deviceVM,
                    autoBackupVM = autoBackupVM,
                    liveVM = liveVM,
                    smartToolsVM = smartToolsVM,
                    thumbAudit = thumbAudit,
                    connStatus = connStatus.message,
                    globalUiVM = globalUiVM
                )
            }
            webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.updateState($payload);", null)
            tick++
            delay(2000L)
        }
    }

    // Immediate push when key ViewModel snapshots change
    LaunchedEffect(
        pageLoaded,
        sysMonitorVM.systemStatus,
        sysMonitorVM.storageSummary,
        sysMonitorVM.metricsHistory.size,
        sysMonitorVM.lastHistoryRefreshAt,
        sysMonitorVM.metricsHours,
        sysMonitorVM.isLoadingMetrics,
        deviceVM.systemLogs.size,
        deviceVM.dockerContainers,
        deviceVM.dockerLoadError,
        deviceVM.isFetchingDocker,
        deviceVM.usbImportState,
        deviceVM.usbImportMessage,
        deviceVM.isUsbImportLoading,
        smartToolsVM.dupServerStatus,
        deviceVM.smartInfo,
        session,
        sysMonitorVM.systemProcesses,
        thumbAudit,
        connStatus,
        liveVM.activeLivestreams.size,
        liveVM.livestreamMessage,
        liveVM.isStartingLivestream,
        liveVM.tiktokLiveWatchUsers,
        autoBackupVM.isAutoBackupRunning,
        autoBackupVM.autoBackupOutcome,
        deviceVM.isTestingSpeed,
        deviceVM.speedTestResult,
        autoBackupVM.autoBackupProcessedCount,
        autoBackupVM.autoBackupCurrentFile,
        autoBackupVM.autoBackupProgress,
        autoBackupVM.autoBackupIsPaused,
        autoBackupVM.autoBackupImageProcessedCount,
        autoBackupVM.autoBackupImageSpeedBps,
        autoBackupVM.autoBackupVideoProcessedCount,
        autoBackupVM.autoBackupVideoSpeedBps,
        autoBackupVM.autoBackupVideoFileProgress,
        autoBackupVM.autoBackupVideoBytesWritten,
        autoBackupVM.autoBackupMode,
        autoBackupVM.phoneStorageFreeBytes,
        autoBackupVM.storageFreedSessionBytes,
        autoBackupVM.storageFreedTotalBytes,
        autoBackupVM.nasQueuePosition,
        autoBackupVM.nasBackupSessions,
        smartToolsVM.duplicateFilesList.size,
        smartToolsVM.isScanningDuplicates,
        smartToolsVM.isDeletingDuplicates,
        smartToolsVM.dupDeleteProcessed,
        smartToolsVM.dupDeleteDone,
        smartToolsVM.dupDeleteCurrentFile,
        smartToolsVM.dupSchedEnabled,
        smartToolsVM.dupSchedHour,
        smartToolsVM.dupSchedIntervalDays,
        smartToolsVM.dupSchedLastRunAt,
        smartToolsVM.organizerScanning,
        smartToolsVM.organizerExecuting,
        smartToolsVM.organizerScanResult,
        smartToolsVM.organizerResult,
        smartToolsVM.organizerError,
        smartToolsVM.unzipProgress,
        deviceVM.showApprovalDialog,
        deviceVM.pendingIpAddress,
        deviceVM.approvalDeadlineMs,
        ScreenRecordService.isRecordingState.value,
        ScreenRecordService.elapsedSecondsState.value,
        ScreenRecordService.segmentIndexState.value,
        ScreenRecordService.uploadedSegmentsState.value,
        ScreenRecordService.pendingSegmentsState.value,
        globalUiVM.biometricLockVisible,
        globalUiVM.biometricLockError
    ) {
        if (!pageLoaded || !com.nas.naswebdav.AppConfig.IS_APP_FOREGROUND) return@LaunchedEffect
        val payload = withContext(Dispatchers.Default) {
            buildHtml5StateJson(
                context = context,
                authVM = authVM,
                sysMonitorVM = sysMonitorVM,
                deviceVM = deviceVM,
                autoBackupVM = autoBackupVM,
                liveVM = liveVM,
                smartToolsVM = smartToolsVM,
                thumbAudit = thumbAudit,
                connStatus = connStatus.message,
                globalUiVM = globalUiVM
            )
        }
        webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.updateState($payload);", null)
    }

    if (pageLoaded && activeHtmlTab == "files") {
        val searchQuery = fileBrowserVM.activeSearchQuery
        val searching = searchQuery.isNotEmpty()
        val searchResults by fileBrowserVM.searchResults.collectAsState()
        val searchLoading by fileBrowserVM.isSearchActive.collectAsState()
        val files = if (searching) searchResults else fileBrowserVM.fileList
        val folder = fileBrowserVM.currentUrl
        val title = if (searching) "Tìm kiếm: $searchQuery" else
            fileBrowserVM.specialTitle.takeIf { fileBrowserVM.isSpecialMode }.orEmpty()
        val loading = if (searching) searchLoading else fileBrowserVM.isLoading
        val sort = fileBrowserVM.fileSort.collectAsState().value
        val request = filePageRequest
        val page = request.page.takeIf { request.folder == folder && request.baseUrl == session.baseUrl &&
            request.user == session.user } ?: 0
        LaunchedEffect(webViewRef, session, files, folder, title, loading, sort, request) {
            val payload = withContext(Dispatchers.Default) {
                buildHtml5FilesJson(files, sort, folder, title, loading, session,
                    if (searching) request.copy(query = "") else request, page, fileBrowserVM::matchesQuery)
            }
            if (session == WebDavManager.currentAuthState() && folder == fileBrowserVM.currentUrl &&
                searchQuery == fileBrowserVM.activeSearchQuery &&
                files === (if (searching) fileBrowserVM.searchResults.value else fileBrowserVM.fileList) &&
                request == filePageRequest) {
                webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.updateFiles($payload);", null)
            }
        }
    }

    AndroidView(
        modifier = modifier.fillMaxSize().imePadding(),
        factory = { ctx ->
            if (com.nas.naswebdav.BuildConfig.DEBUG) {
                WebView.setWebContentsDebuggingEnabled(true)
            }
            WebView(ctx).apply {
                setBackgroundColor(AndroidColor.parseColor("#0B1120"))
                overScrollMode = WebView.OVER_SCROLL_NEVER
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    setSupportZoom(false)
                    builtInZoomControls = false
                    displayZoomControls = false
                    allowFileAccess = false
                    allowFileAccessFromFileURLs = false
                    allowUniversalAccessFromFileURLs = false
                    mediaPlaybackRequiresUserGesture = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                    cacheMode = WebSettings.LOAD_DEFAULT
                }
                addJavascriptInterface(object {
                    @JavascriptInterface
                    fun onModalVisibilityChanged(open: Boolean) {
                        post { htmlModalOpen = open }
                    }

                    @JavascriptInterface
                    fun onSystemLogVisibilityChanged(open: Boolean) {
                        post { systemLogOpen = open }
                    }

                    @JavascriptInterface
                    fun action(name: String) {
                        post {
                            when (name) {
                                "appSettings", "logout" -> onAccountAction(name)
                                else -> onAction(name, null)
                            }
                        }
                    }

                    @JavascriptInterface
                    fun onTabChanged(tab: String) {
                        post {
                            val clean = tab.trim().ifBlank { "dashboard" }
                            activeHtmlTab = clean
                            globalUiVM.activeHtmlTab = clean
                            if (clean == "files" && fileBrowserVM.currentUrl.isBlank() && !fileBrowserVM.isSpecialMode) {
                                fileBrowserVM.resetToDefaultMode()
                            } else if (clean == "system" || clean == "dashboard") {
                                sysMonitorVM.fetchSystemProcesses(context)
                            }
                        }
                    }

                    @JavascriptInterface
                    fun openFilesMode(mode: String) {
                        post {
                            filePageRequest = Html5FilePageRequest()
                            activeHtmlTab = "files"
                            when (mode.trim()) {
                                "photos" -> fileBrowserVM.showLatestPhotos()
                                "videos" -> fileBrowserVM.showRecentVideos()
                                "trash" -> {
                                    val trashUrl = buildWebDavTrashTargetUrl(
                                        WebDavManager.currentBaseUrl,
                                        fileBrowserVM.currentUrl.ifBlank { WebDavManager.currentBaseUrl },
                                        "",
                                        false
                                    )
                                    fileBrowserVM.openSpecificUrl(trashUrl, "Thùng rác")
                                }
                                else -> fileBrowserVM.resetToDefaultMode()
                            }
                        }
                    }

                    @JavascriptInterface
                    fun search(query: String) {
                        post {
                            val clean = query.trim()
                            if (clean.isNotEmpty()) {
                                filePageRequest = Html5FilePageRequest()
                                activeHtmlTab = "files"
                                fileBrowserVM.searchGlobal(clean)
                                webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.setView('files');", null)
                            }
                        }
                    }

                    @JavascriptInterface
                    fun refreshStorage() {
                        post { sysMonitorVM.fetchStorageSummary(force = true) }
                    }

                    @JavascriptInterface
                    fun fetchTreemapFolder(relPath: String) {
                        val auth = WebDavManager.currentAuthState()
                        val cleanRel = relPath.trim().trim('/')
                        val segments = cleanRel.split('/').filter { it.isNotEmpty() }
                        if (segments.any { it == "." || it == ".." || '\\' in it }) return
                        val encoded = segments.joinToString("/") { android.net.Uri.encode(it) }
                        val base = auth.baseUrl.trimEnd('/')
                        val targetUrl = if (encoded.isEmpty()) base else "$base/$encoded"
                        uiScope.launch(Dispatchers.IO) {
                            WebDavManager.threadLocalAuth.set(auth)
                            try {
                                val listed = runCatching { WebDavManager.listFiles(targetUrl) }.getOrDefault(emptyList())
                                val largestHint = sysMonitorVM.storageSummary.largest
                                val itemsArr = JSONArray()
                                listed.forEach { f ->
                                    val childRel = if (cleanRel.isEmpty()) f.name else "$cleanRel/${f.name}"
                                    val hintBytes = if (f.isDirectory && f.contentLength <= 0L) {
                                        largestHint.filter { it.path.trimStart('/').startsWith("$childRel/") }
                                            .sumOf { it.bytes }
                                    } else 0L
                                    val effBytes = maxOf(f.contentLength, hintBytes, if (f.isDirectory) 1024L else 1L)
                                    itemsArr.put(JSONObject().apply {
                                        put("name", f.name)
                                        put("relPath", childRel)
                                        put("isDir", f.isDirectory)
                                        put("bytes", effBytes)
                                    })
                                }
                                val payload = JSONObject().put("relPath", cleanRel).put("items", itemsArr).toString()
                                withContext(Dispatchers.Main) {
                                    webViewRef?.evaluateJavascript("window.NasTreemap152 && window.NasTreemap152.onFolderData($payload);", null)
                                }
                            } finally {
                                WebDavManager.threadLocalAuth.remove()
                            }
                        }
                    }

                    @JavascriptInterface
                    fun openTreemapFolder(relPath: String) {
                        post {
                            val auth = WebDavManager.currentAuthState()
                            val cleanRel = relPath.trim().trim('/')
                            val segments = cleanRel.split('/').filter { it.isNotEmpty() }
                            if (segments.any { it == "." || it == ".." || '\\' in it }) return@post
                            val encoded = segments.joinToString("/") { android.net.Uri.encode(it) }
                            val base = auth.baseUrl.trimEnd('/')
                            val targetUrl = if (encoded.isEmpty()) base else "$base/$encoded"
                            filePageRequest = Html5FilePageRequest()
                            activeHtmlTab = "files"
                            fileBrowserVM.navigateToUrl(targetUrl)
                            webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.setView('files');", null)
                        }
                    }

                    @JavascriptInterface
                    fun refreshDashboard() {
                        post {
                            uiScope.launch(Dispatchers.IO) { sysMonitorVM.fetchStatusNow() }
                            sysMonitorVM.fetchStorageSummary(force = true)
                        }
                    }

                    @JavascriptInterface
                    fun setFanMode(mode: String) {
                        post {
                            deviceVM.setFanMode(mode) {
                                uiScope.launch(Dispatchers.IO) { sysMonitorVM.fetchStatusNow() }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun setFanCustom(onTemp: Double, offTemp: Double) {
                        post {
                            deviceVM.setFanMode("custom", onTemp.toFloat(), offTemp.toFloat()) {
                                uiScope.launch(Dispatchers.IO) { sysMonitorVM.fetchStatusNow() }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun setMetricsRange(hours: Int) {
                        post {
                            sysMonitorVM.selectMetricsHours(hours)
                        }
                    }

                    @JavascriptInterface
                    fun thumbControl(act: String) {
                        post {
                            when (act.trim().lowercase()) {
                                "scan", "rescan" -> smartToolsVM.controlThumbnailDaemon("scan")
                                "pause" -> smartToolsVM.controlThumbnailDaemon("pause")
                                "resume" -> smartToolsVM.controlThumbnailDaemon("resume")
                                else -> smartToolsVM.fetchThumbnailAudit()
                            }
                        }
                    }

                    private fun visibleFiles(): List<NasFile> =
                        if (fileBrowserVM.activeSearchQuery.isNotEmpty()) fileBrowserVM.searchResults.value
                        else fileBrowserVM.fileList

                    private fun findFileByPath(path: String): NasFile? =
                        visibleFiles().firstOrNull { it.path == path }
                            ?: timelineFilesCache.firstOrNull { it.path == path }

                    private fun resolveFilesByPaths(pathSet: Set<String>): List<NasFile> {
                        val combined = linkedMapOf<String, NasFile>()
                        visibleFiles().forEach { if (it.path in pathSet) combined[it.path] = it }
                        timelineFilesCache.forEach { if (it.path in pathSet && it.path !in combined) combined[it.path] = it }
                        return combined.values.toList()
                    }

                    private fun resolveNasUrl(rawPath: String): String {
                        val trimmed = rawPath.trim()
                        return if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) {
                            trimmed
                        } else {
                            "${WebDavManager.currentBaseUrl.trimEnd('/')}/${trimmed.trimStart('/')}"
                        }
                    }

                    private fun openOtherFileExternally(targetUrl: String, displayName: String) {
                        if (!isSameNasTargetUrl(targetUrl)) {
                            postHtmlToast("Từ chối tải tệp ngoài máy chủ NAS", "error")
                            return
                        }
                        uiScope.launch(Dispatchers.IO) {
                            val cleanName = displayName.substringBefore('?').substringBefore('#').ifBlank {
                                targetUrl.substringAfterLast('/').substringBefore('?').ifBlank { "nas_${System.currentTimeMillis()}" }
                            }
                            val decodedName = runCatching { java.net.URLDecoder.decode(cleanName, "UTF-8") }.getOrDefault(cleanName)
                            val safeName = java.io.File(decodedName).name
                                .replace('/', '_')
                                .replace('\\', '_')
                                .takeIf { it.isNotBlank() && it != "." && it != ".." }
                                ?: "nas_${System.currentTimeMillis()}"
                            val cacheDir = java.io.File(context.cacheDir, "open_cache").apply { mkdirs() }
                            val canonicalCache = cacheDir.canonicalFile
                            cacheDir.listFiles()?.forEach { old ->
                                if (System.currentTimeMillis() - old.lastModified() > 3600_000L) old.delete()
                            }
                            val targetFile = java.io.File(cacheDir, safeName).canonicalFile
                            if (targetFile.parentFile?.canonicalFile?.equals(canonicalCache) != true) return@launch

                            val authUrl = com.nas.naswebdav.toValidUrl(targetUrl)
                            val ok = runCatching {
                                val req = okhttp3.Request.Builder().url(authUrl).let(WebDavManager::tagCurrentAuth).build()
                                NasApplication.instance.fastApiClient.newCall(req).execute().use { resp ->
                                    if (!resp.isSuccessful) return@use false
                                    val body = resp.body ?: return@use false
                                    val tmpFile = java.io.File(cacheDir, "$safeName.part")
                                    body.byteStream().use { inp ->
                                        tmpFile.outputStream().use { out -> inp.copyTo(out) }
                                    }
                                    if (targetFile.exists()) targetFile.delete()
                                    tmpFile.renameTo(targetFile)
                                }
                            }.getOrDefault(false)

                            withContext(Dispatchers.Main) {
                                if (!ok || !targetFile.exists()) {
                                    postHtmlToast("Không thể tải tệp: $safeName")
                                    return@withContext
                                }
                                val mime = com.nas.naswebdav.utils.MediaUtils.mimeForAnyFile(safeName)
                                val uri = androidx.core.content.FileProvider.getUriForFile(
                                    context,
                                    "${context.packageName}.fileprovider",
                                    targetFile
                                )
                                val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                                    setDataAndType(uri, mime)
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                val chooser = Intent.createChooser(viewIntent, "Mở $safeName").apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                try {
                                    context.startActivity(chooser)
                                } catch (_: Exception) {
                                    postHtmlToast("Không có ứng dụng mở định dạng này. Hãy dùng Giải nén hoặc Tải về.")
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun openFile(path: String) {
                        post {
                            val item = visibleFiles().firstOrNull { it.path == path } ?: return@post
                            if (item.isDirectory) {
                                filePageRequest = Html5FilePageRequest()
                                webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.resetFileSearch();", null)
                                fileBrowserVM.openFolder(item)
                            } else {
                                when (classifyHtml5FileOpenAction(item.name)) {
                                    Html5FileOpenAction.VIDEO -> onAction("openVideo", item.path)
                                    Html5FileOpenAction.IMAGE -> onAction("openImage", item.path)
                                    Html5FileOpenAction.OTHER -> openOtherFileExternally(item.path, item.name)
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun openFileExternal(path: String) {
                        post {
                            if (path.isBlank()) return@post
                            val item = findFileByPath(path)
                            val displayName = item?.name ?: path.substringAfterLast('/').toNasDisplayName()
                            openOtherFileExternally(resolveNasUrl(item?.path ?: path), displayName)
                        }
                    }

                    @JavascriptInterface
                    fun fetchPhotoExif(path: String) {
                        if (path.isBlank()) return
                        uiScope.launch(Dispatchers.IO) {
                            try {
                                val base = WebDavManager.currentBaseUrl.ifBlank { SecurePrefsHelper.getUrl(context) }
                                val apiBase = base.toApiBaseUrl()
                                val rel = runCatching {
                                    val rawPath = if (path.startsWith("http://", true) || path.startsWith("https://", true)) {
                                        java.net.URI(path).rawPath ?: path
                                    } else path
                                    val decoded = java.net.URLDecoder.decode(rawPath.replace("+", "%2B"), "UTF-8")
                                    val idx = decoded.indexOf("/webdav/")
                                    (if (idx >= 0) decoded.substring(idx + 8) else decoded).trimStart('/')
                                }.getOrDefault(path.trimStart('/'))
                                val req = okhttp3.Request.Builder()
                                    .url("$apiBase/api/media/exif?path=${android.net.Uri.encode(rel)}")
                                    .let(WebDavManager::tagCurrentAuth)
                                    .build()
                                NasApplication.instance.fastApiClient.newCall(req).execute().use { resp ->
                                    val body = if (resp.isSuccessful) (resp.body?.string() ?: "{}") else "{}"
                                    val safeObj = runCatching { JSONObject(body) }.getOrDefault(JSONObject()).toString()
                                    withContext(Dispatchers.Main) {
                                        webViewRef?.evaluateJavascript(
                                            "window.NasUI && window.NasUI.onPhotoExifLoaded($safeObj);",
                                            null
                                        )
                                    }
                                }
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                withContext(Dispatchers.Main) {
                                    webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.onPhotoExifLoaded({});", null)
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun minimizeArchiveProgress() {
                        post { smartToolsVM.minimizeArchiveProgress() }
                    }

                    @JavascriptInterface
                    fun restoreArchiveProgress() {
                        post { smartToolsVM.restoreArchiveProgress() }
                    }

                    @JavascriptInterface
                    fun dismissArchiveProgress() {
                        post { smartToolsVM.dismissUnzipProgress() }
                    }

                    @JavascriptInterface
                    fun approvePendingIp(ip: String) {
                        post { if (ip.isNotBlank()) deviceVM.approveDeviceIp(ip) }
                    }

                    @JavascriptInterface
                    fun denyPendingIp(ip: String) {
                        post { if (ip.isNotBlank()) deviceVM.denyDeviceIp(ip) }
                    }

                    @JavascriptInterface
                    fun unzipFile(path: String) {
                        post {
                            val item = findFileByPath(path)
                            val targetPath = item?.path ?: path
                            if (targetPath.isNotBlank()) smartToolsVM.unzipFile(targetPath)
                        }
                    }

                    @JavascriptInterface
                    fun zipFolder(path: String) {
                        post {
                            val item = findFileByPath(path)
                            val targetPath = item?.path ?: path
                            if (targetPath.isNotBlank()) smartToolsVM.zipFolder(targetPath)
                        }
                    }

                    @JavascriptInterface
                    fun fileBack() {
                        post {
                            if (!fileBrowserVM.goBack()) {
                                fileBrowserVM.resetToDefaultMode()
                                activeHtmlTab = "dashboard"
                                webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.setView('dashboard');", null)
                            }
                        }
                    }

                    @JavascriptInterface
                    fun openFileAncestor(index: Int, expectedFolder: String) {
                        post {
                            if (fileBrowserVM.isSpecialMode || expectedFolder != fileBrowserVM.currentUrl) return@post
                            val crumbs = html5FileBreadcrumbs(WebDavManager.currentAuthState().baseUrl, expectedFolder)
                            if (index !in 0 until crumbs.lastIndex) return@post
                            fileBrowserVM.urlStack.clear()
                            fileBrowserVM.urlStack.addAll(crumbs.take(index).map { it.second })
                            fileBrowserVM.navigateToUrl(crumbs[index].second)
                        }
                    }

                    @JavascriptInterface
                    fun filePage(page: Int, query: String, filter: String, requestId: Int) {
                        post {
                            val currentSession = WebDavManager.currentAuthState()
                            val keyword = query.take(512).trim()
                            if (page == 0 && keyword != filePageRequest.query) {
                                if (keyword.isEmpty()) fileBrowserVM.clearSearch()
                                else if (keyword != fileBrowserVM.activeSearchQuery) fileBrowserVM.searchGlobal(keyword)
                            }
                            filePageRequest = Html5FilePageRequest(
                                page.coerceAtLeast(0), keyword, filter, requestId,
                                fileBrowserVM.currentUrl, currentSession.baseUrl, currentSession.user
                            )
                        }
                    }

                    @JavascriptInterface
                    fun fileRefresh() {
                        post { fileBrowserVM.refresh() }
                    }

                    @JavascriptInterface
                    fun fileSort(mode: String) {
                        post { fileBrowserVM.setFileSort(mode) }
                    }

                    @JavascriptInterface
                    fun fileDelete(path: String) {
                        post {
                            val item = findFileByPath(path) ?: return@post
                            if (item.path.contains("/.trash/", ignoreCase = true)) {
                                fileBrowserVM.deletePermanently(context, item)
                            } else {
                                fileBrowserVM.deleteFile(context, item)
                            }
                        }
                    }

                    @JavascriptInterface
                    fun fileRename(jsonStr: String) {
                        post {
                            val obj = runCatching { JSONObject(jsonStr) }.getOrNull() ?: return@post
                            val path = obj.optString("path", "")
                            val newName = obj.optString("name", "").trim()
                            if (path.isBlank() || !isSafeSingleFileName(newName)) return@post
                            val item = findFileByPath(path) ?: return@post
                            fileBrowserVM.renameFile(context, item, newName)
                        }
                    }

                    @JavascriptInterface
                    fun createFolder(name: String) {
                        post {
                            val clean = name.trim()
                            if (!isSafeSingleFileName(clean) || clean.length > 255) {
                                postHtmlToast("Tên thư mục không hợp lệ", "error")
                                return@post
                            }
                            fileBrowserVM.createFolder(context, clean)
                        }
                    }

                    @JavascriptInterface
                    fun fileRestore(path: String) {
                        post {
                            if (path.isBlank()) return@post
                            val resolvedPath = resolveNasUrl(path)
                            val item = findFileByPath(path) ?: NasFile(
                                name = resolvedPath.toNasDisplayName(),
                                path = resolvedPath,
                                isDirectory = resolvedPath.endsWith("/"),
                                contentType = null,
                                contentLength = 0L,
                                lastModified = 0L
                            )
                            fileBrowserVM.restoreFile(context, item)
                            postHtmlToast("Đang khôi phục: ${item.name}")
                        }
                    }

                    @JavascriptInterface
                    fun fileRestoreBatch(pathsJson: String) {
                        post {
                            val arr = runCatching { JSONArray(pathsJson) }.getOrNull() ?: return@post
                            val pathSet = linkedSetOf<String>()
                            for (i in 0 until arr.length()) {
                                arr.optString(i).takeIf { it.isNotBlank() }?.let(pathSet::add)
                            }
                            if (pathSet.isEmpty()) return@post
                            val resolvedMap = resolveFilesByPaths(pathSet).associateBy { it.path }
                            val items = pathSet.map { p ->
                                resolvedMap[p] ?: resolveNasUrl(p).let { resolved ->
                                    NasFile(
                                        name = resolved.toNasDisplayName(),
                                        path = resolved,
                                        isDirectory = resolved.endsWith("/"),
                                        contentType = null,
                                        contentLength = 0L,
                                        lastModified = 0L
                                    )
                                }
                            }
                            fileBrowserVM.restoreMultipleFiles(context, items)
                            postHtmlToast("Đang khôi phục ${items.size} mục từ Thùng rác")
                        }
                    }

                    @JavascriptInterface
                    fun emptyTrash() {
                        post {
                            deviceVM.cleanTrashOnDemand(context, 0)
                            uiScope.launch {
                                delay(900L)
                                if (fileBrowserVM.currentUrl.contains("/.trash/", ignoreCase = true) ||
                                    fileBrowserVM.specialTitle.contains("Thùng rác", ignoreCase = true)
                                ) {
                                    fileBrowserVM.refresh()
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun controlTorrent(act: String, hash: String) {
                        post {
                            val cleanAct = act.trim().lowercase()
                            val cleanHash = hash.trim()
                            if (cleanAct !in setOf("pause", "resume", "delete", "recheck") || cleanHash.isBlank()) {
                                return@post
                            }
                            deviceVM.controlTorrent(cleanAct, cleanHash)
                        }
                    }

                    @JavascriptInterface
                    fun fetchTextPreview(path: String) {
                        post {
                            if (path.isBlank()) return@post
                            val item = findFileByPath(path)
                            fileBrowserVM.fetchTextPreview(resolveNasUrl(item?.path ?: path))
                        }
                    }

                    @JavascriptInterface
                    fun playVideoInApp(path: String, positionMs: Long, pictureInPicture: Boolean) {
                        post {
                            val url = resolveNasUrl(path)
                            if (path.isBlank() || !isSameNasTargetUrl(url)) {
                                postHtmlToast("Không mở được đường dẫn video trên NAS", "error")
                                return@post
                            }
                            VideoPlayerActivity.open(context, url, positionMs, pictureInPicture)
                        }
                    }

                    @JavascriptInterface
                    fun openVideoExternal(path: String) {
                        post {
                            if (path.isBlank()) return@post
                            val item = findFileByPath(path)
                            val targetUrl = resolveNasUrl(item?.path ?: path)
                            if (!isSameNasTargetUrl(targetUrl)) {
                                postHtmlToast("Từ chối mở video ngoài máy chủ NAS", "error")
                                return@post
                            }
                            onAction("openVideoExternal", targetUrl)
                        }
                    }

                    @JavascriptInterface
                    fun stopScreenRecording() {
                        post {
                            runCatching {
                                context.startService(
                                    Intent(context, com.nas.naswebdav.ScreenRecordService::class.java)
                                        .setAction(com.nas.naswebdav.ScreenRecordService.ACTION_STOP)
                                )
                            }.onFailure {
                                postHtmlToast("Không thể dừng quay màn hình", "error")
                            }
                        }
                    }

                    @JavascriptInterface
                    fun unlockBiometric() {
                        post { globalUiVM.onBiometricUnlockRequest?.invoke() }
                    }

                    @JavascriptInterface
                    fun fallbackBiometricToLogin() {
                        post { globalUiVM.onBiometricFallbackRequest?.invoke() }
                    }

                    @JavascriptInterface
                    fun fetchProcesses() {
                        post { sysMonitorVM.fetchSystemProcesses(context) }
                    }

                    @JavascriptInterface
                    fun killProcess(pid: Int) {
                        post { sysMonitorVM.killSystemProcess(context, pid) }
                    }

                    @JavascriptInterface
                    fun pickUploadFiles() {
                        post { if (!uploadBusy) uploadPickerLauncher.launch(arrayOf("*/*")) }
                    }

                    @JavascriptInterface
                    fun retryUploadFile(id: String) {
                        post { failedSelections[id]?.let { uploadSelections(listOf(it)) } }
                    }

                    @JavascriptInterface
                    fun fetchTimeline(offset: Int) {
                        uiScope.launch(Dispatchers.IO) {
                            try {
                                val base = WebDavManager.currentBaseUrl.ifBlank { SecurePrefsHelper.getUrl(context) }
                                val apiBase = base.toApiBaseUrl()
                                val req = okhttp3.Request.Builder()
                                    .url("$apiBase/api/photos/timeline?limit=120&offset=$offset")
                                    .let(WebDavManager::tagCurrentAuth)
                                    .build()
                                NasApplication.instance.fastApiClient.newCall(req).execute().use { resp ->
                                    val body = resp.body?.string() ?: "{}"
                                    val rawJson = JSONObject(body)
                                    val rawItems = rawJson.optJSONArray("items") ?: JSONArray()
                                    val outItems = JSONArray()
                                    val timelineModels = mutableListOf<NasFile>()
                                    val rootBase = WebDavManager.currentBaseUrl.trimEnd('/')
                                    for (i in 0 until rawItems.length()) {
                                        val it = rawItems.getJSONObject(i)
                                        val p = it.optString("path", "")
                                        val rel = if (p.startsWith("/")) "/webdav$p" else "/webdav/$p"
                                        val cleanRel = rel.replace("//", "/")
                                        val fullUrl = rootBase + "/" + p.trimStart('/')
                                        val itemName = p.substringAfterLast('/')
                                        val itemMtimeSec = it.optLong("mtime", 0L)
                                        val itemSize = it.optLong("size", 0L)
                                        timelineModels.add(
                                            NasFile(
                                                name = itemName,
                                                path = fullUrl,
                                                isDirectory = false,
                                                contentType = com.nas.naswebdav.utils.MediaUtils.mimeForAnyFile(itemName),
                                                contentLength = itemSize,
                                                lastModified = itemMtimeSec * 1000L
                                            )
                                        )
                                        outItems.put(JSONObject().apply {
                                            put("name", itemName)
                                            put("path", fullUrl)
                                            put("relPath", cleanRel)
                                            put("mtime", itemMtimeSec)
                                            put("size", itemSize)
                                        })
                                    }
                                    val result = JSONObject().apply {
                                        put("total", rawJson.optInt("total", outItems.length()))
                                        put("offset", offset)
                                        put("items", outItems)
                                    }.toString()
                                    withContext(Dispatchers.Main) {
                                        timelineFilesCache = timelineModels
                                        webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.onTimelineLoaded($result);", null)
                                    }
                                }
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                withContext(Dispatchers.Main) {
                                    webViewRef?.evaluateJavascript("window.NasUI && window.NasUI.onTimelineLoaded({total:0,offset:0,items:[]});", null)
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun fileDeleteBatch(pathsJson: String) {
                        post {
                            val arr = runCatching { JSONArray(pathsJson) }.getOrNull() ?: return@post
                            val pathSet = mutableSetOf<String>()
                            for (i in 0 until arr.length()) pathSet.add(arr.optString(i))
                            val items = resolveFilesByPaths(pathSet)
                            if (items.isNotEmpty()) fileBrowserVM.deleteMultipleFiles(context, items)
                        }
                    }

                    @JavascriptInterface
                    fun fileDownloadBatch(pathsJson: String) {
                        val arr = runCatching { JSONArray(pathsJson) }.getOrNull() ?: return
                        val paths = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf(String::isNotBlank) }.distinct()
                        if (paths.isEmpty()) return
                        val auth = WebDavManager.captureAuthSession()
                        post {
                            if (auth == WebDavManager.captureAuthSession()) downloadFiles(paths)
                            else postHtmlToast("Phiên NAS đã thay đổi. Hãy tải lại từ danh sách tệp.", "error")
                        }
                    }

                    @JavascriptInterface
                    fun requestShareLink(relPath: String, hours: Int) {
                        val safeHours = hours.coerceIn(1, 168)
                        uiScope.launch(Dispatchers.IO) {
                            try {
                                val base = WebDavManager.currentBaseUrl.ifBlank { SecurePrefsHelper.getUrl(context) }
                                val apiBase = base.toApiBaseUrl()
                                val body = JSONObject().put("path", relPath).put("hours", safeHours).toString()
                                val req = okhttp3.Request.Builder()
                                    .url("$apiBase/api/share/create")
                                    .post(body.toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull()))
                                    .let(WebDavManager::tagCurrentAuth)
                                    .build()
                                NasApplication.instance.fastApiClient.newCall(req).execute().use { resp ->
                                    val txt = resp.body?.string() ?: "{}"
                                    val j = JSONObject(txt)
                                    val relUrl = j.optString("url", "")
                                    if (!resp.isSuccessful || relUrl.isBlank()) {
                                        val errPayload = JSONObject().put("ok", false).put("error", j.optString("error", "Không thể tạo link chia sẻ")).toString()
                                        withContext(Dispatchers.Main) {
                                            webViewRef?.evaluateJavascript("window.NasShareQr && window.NasShareQr.onShareCreated($errPayload);", null)
                                        }
                                        return@use
                                    }
                                    val fullLink = "$apiBase$relUrl"
                                    val okPayload = JSONObject().put("ok", true).put("url", fullLink).put("hours", safeHours).toString()
                                    withContext(Dispatchers.Main) {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                        cm?.setPrimaryClip(ClipData.newPlainText("NAS Share Link", fullLink))
                                        webViewRef?.evaluateJavascript("window.NasShareQr && window.NasShareQr.onShareCreated($okPayload);", null)
                                    }
                                }
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                val errPayload = JSONObject().put("ok", false).put("error", "Lỗi tạo link: ${e.message}").toString()
                                withContext(Dispatchers.Main) {
                                    webViewRef?.evaluateJavascript("window.NasShareQr && window.NasShareQr.onShareCreated($errPayload);", null)
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun nativeShareText(text: String) {
                        if (text.isBlank()) return
                        post {
                            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, text)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            context.startActivity(Intent.createChooser(shareIntent, "Chia sẻ liên kết tệp NAS"))
                        }
                    }

                    @JavascriptInterface
                    fun createShareLink(relPath: String) {
                        uiScope.launch(Dispatchers.IO) {
                            try {
                                val base = WebDavManager.currentBaseUrl.ifBlank { SecurePrefsHelper.getUrl(context) }
                                val apiBase = base.toApiBaseUrl()
                                val body = JSONObject().put("path", relPath).put("hours", 24).toString()
                                val req = okhttp3.Request.Builder()
                                    .url("$apiBase/api/share/create")
                                    .post(body.toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull()))
                                    .let(WebDavManager::tagCurrentAuth)
                                    .build()
                                NasApplication.instance.fastApiClient.newCall(req).execute().use { resp ->
                                    val txt = resp.body?.string() ?: "{}"
                                    val j = JSONObject(txt)
                                    val relUrl = j.optString("url", "")
                                    if (!resp.isSuccessful || relUrl.isBlank()) {
                                        withContext(Dispatchers.Main) {
                                            postHtmlToast(j.optString("error", "Không thể tạo link chia sẻ"), "error")
                                        }
                                        return@use
                                    }
                                    val fullLink = "$apiBase$relUrl"
                                    withContext(Dispatchers.Main) {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                        cm?.setPrimaryClip(ClipData.newPlainText("NAS Share Link", fullLink))
                                        postHtmlToast("Đã sao chép link chia sẻ (hiệu lực 24h)")
                                        val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                            type = "text/plain"
                                            putExtra(Intent.EXTRA_TEXT, fullLink)
                                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        }
                                        context.startActivity(Intent.createChooser(shareIntent, "Chia sẻ liên kết tệp NAS"))
                                    }
                                }
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                withContext(Dispatchers.Main) {
                                    postHtmlToast("Lỗi tạo link: ${e.message}", "error")
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun saveAlertRules(jsonStr: String) {
                        post {
                            val obj = runCatching { JSONObject(jsonStr) }.getOrNull() ?: return@post
                            val repo = com.nas.naswebdav.utils.PreferencesRepository.get(context)
                            val cur = repo.getAlertRules()
                            repo.setAlertRules(
                                cur.copy(
                                    enabled = obj.optBoolean("enabled", cur.enabled),
                                    hddTempThreshold = obj.optInt("hddTemp", cur.hddTempThreshold).coerceIn(35, 75),
                                    cpuThreshold = obj.optInt("cpuTemp", cur.cpuThreshold).coerceIn(50, 99),
                                    diskThreshold = obj.optInt("diskPct", cur.diskThreshold).coerceIn(60, 99),
                                    smartAlert = obj.optBoolean("smart", cur.smartAlert)
                                )
                            )
                            scheduleNasAlertWorker(context)
                        }
                    }

                    @JavascriptInterface
                    fun setBiometric(enabled: Boolean) {
                        post {
                            com.nas.naswebdav.utils.PreferencesRepository.get(context).setBiometricEnabled(enabled)
                        }
                    }

                    @JavascriptInterface
                    fun saveAutoBackup(enabled: Boolean, deleteAfter: Boolean, backupMode: String = "both") {
                        post {
                            val prefs = com.nas.naswebdav.utils.PreferencesRepository.get(context)
                            prefs.setBackupMode(backupMode)
                            prefs.setDeleteAfterBackup(deleteAfter)
                            com.nas.naswebdav.AutoBackupState.deleteAfter.value = deleteAfter
                            autoBackupVM.setBackupModeImmediate(backupMode)
                            autoBackupVM.refreshPhoneStorage()
                            if (enabled) {
                                if (!com.nas.naswebdav.utils.MediaPermissionHelper.canRunPeriodicBackup(context)) {
                                    postHtmlToast("Chưa cấp quyền toàn bộ Ảnh/Video trong Cài đặt Android!", "warning")
                                    runCatching {
                                        context.startActivity(
                                            Intent(
                                                android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                                android.net.Uri.fromParts("package", context.packageName, null)
                                            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        )
                                    }
                                    return@post
                                }
                                prefs.setAutoBackupFlag(true)
                                val constraints = androidx.work.Constraints.Builder()
                                    .setRequiredNetworkType(androidx.work.NetworkType.UNMETERED)
                                    .setRequiresCharging(true)
                                    .build()
                                val req = androidx.work.PeriodicWorkRequestBuilder<AutoBackupWorker>(12, java.util.concurrent.TimeUnit.HOURS)
                                    .setConstraints(constraints)
                                    .setInputData(
                                        androidx.work.workDataOf(
                                            "delete_after_backup" to deleteAfter,
                                            "backup_mode" to prefs.getBackupMode()
                                        )
                                    )
                                    .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30L, java.util.concurrent.TimeUnit.SECONDS)
                                    .addTag("com.nas.naswebdav.AutoBackupWorker")
                                    .build()
                                androidx.work.WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                                    "AutoBackupWork",
                                    androidx.work.ExistingPeriodicWorkPolicy.REPLACE,
                                    req
                                )
                                postHtmlToast("Đã lưu cấu hình Auto-Backup!")
                            } else {
                                prefs.setAutoBackupFlag(false)
                                androidx.work.WorkManager.getInstance(context).cancelUniqueWork("AutoBackupWork")
                                postHtmlToast("Đã tắt lịch Auto-Backup")
                            }
                        }
                    }

                    @JavascriptInterface
                    fun setBackupMode(mode: String) {
                        post {
                            val prefs = com.nas.naswebdav.utils.PreferencesRepository.get(context)
                            prefs.setBackupMode(mode)
                            autoBackupVM.setBackupModeImmediate(prefs.getBackupMode())
                        }
                    }

                    @JavascriptInterface
                    fun setDeleteAfterBackup(deleteAfter: Boolean) {
                        post {
                            com.nas.naswebdav.utils.PreferencesRepository.get(context).setDeleteAfterBackup(deleteAfter)
                            com.nas.naswebdav.AutoBackupState.deleteAfter.value = deleteAfter
                            if (deleteAfter && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R && !android.os.Environment.isExternalStorageManager()) {
                                postHtmlToast("Hãy bật 'Truy cập tất cả tệp' để ứng dụng xóa được ảnh/video sau khi sao lưu!", "warning")
                                runCatching {
                                    context.startActivity(
                                        Intent(
                                            android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                            android.net.Uri.parse("package:${context.packageName}")
                                        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    )
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun requestAllFilesAccess() {
                        post {
                            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
                                runCatching {
                                    context.startActivity(
                                        Intent(
                                            android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                            android.net.Uri.parse("package:${context.packageName}")
                                        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    )
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun refreshBackupInfo() {
                        post {
                            autoBackupVM.refreshPhoneStorage()
                            autoBackupVM.fetchNasBackupSessions()
                        }
                    }

                    @JavascriptInterface
                    fun triggerAutoBackup() {
                        post {
                            autoBackupVM.triggerManualBackup(context) { msg ->
                                postHtmlToast(msg)
                            }
                        }
                    }

                    @JavascriptInterface
                    fun cancelAutoBackup() {
                        post {
                            autoBackupVM.cancelAutoBackup(context)
                            postHtmlToast("Đã gửi lệnh hủy đồng bộ")
                        }
                    }

                    @JavascriptInterface
                    fun fetchSmb() {
                        post { deviceVM.fetchSmbStatus() }
                    }

                    @JavascriptInterface
                    fun toggleSmb(enabled: Boolean) {
                        post { deviceVM.toggleSmb(context, enabled) }
                    }

                    @JavascriptInterface
                    fun fetchDocker() {
                        post { deviceVM.loadDockerContainers() }
                    }

                    @JavascriptInterface
                    fun controlDocker(act: String, name: String) {
                        post { deviceVM.controlDockerContainer(act, name) }
                    }

                    @JavascriptInterface
                    fun fetchLogs() {
                        post { deviceVM.loadSystemLogs(minIntervalMs = 0L) }
                    }

                    @JavascriptInterface
                    fun clearLogs() {
                        post { deviceVM.clearSystemLogs() }
                    }

                    @JavascriptInterface
                    fun exportCrashLogs() {
                        post {
                            uiScope.launch {
                                val path = withContext(Dispatchers.IO) {
                                    com.nas.naswebdav.utils.CrashLogExporter.exportToFile(
                                        context,
                                        com.nas.naswebdav.NasApplication.instance.database
                                    )
                                }
                                val opened = path != null && runCatching {
                                    val file = java.io.File(path)
                                    val uri = androidx.core.content.FileProvider.getUriForFile(
                                        context,
                                        context.packageName + ".fileprovider",
                                        file
                                    )
                                    val sendIntent = Intent(Intent.ACTION_SEND).apply {
                                        type = "text/plain"
                                        putExtra(Intent.EXTRA_STREAM, uri)
                                        putExtra(Intent.EXTRA_SUBJECT, "NAS WebDAV crash log")
                                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    }
                                    val chooser = Intent.createChooser(sendIntent, "Chia sẻ log lỗi").apply {
                                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    }
                                    context.startActivity(chooser)
                                }.isSuccess
                                if (!opened) {
                                    postHtmlToast("Không thể chia sẻ log lỗi", "error")
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun refreshLivestream() {
                        post {
                            liveVM.refreshLivestreamState(context)
                            liveVM.fetchTikTokLiveWatch(context)
                        }
                    }

                    @JavascriptInterface
                    fun clearLivestreamMessage() {
                        post { liveVM.clearLivestreamMessage() }
                    }

                    @JavascriptInterface
                    fun startLivestream(rawUrl: String, quality: String) {
                        post {
                            val clean = rawUrl.trim()
                            if (clean.isBlank()) return@post
                            val lower = clean.lowercase()
                            val isVod = clean.contains("/video/") || clean.contains("watch?v=") ||
                                (clean.contains("youtu.be") && !lower.contains("/live")) ||
                                lower.contains("/reel") || lower.contains("/shorts/")
                            if (isVod) {
                                liveVM.requestSocialDownload(clean, AppConfig.LIVESTREAM_FOLDER)
                                postHtmlToast("Đã chuyển video sang tải xuống vào Livestream/")
                            } else {
                                liveVM.startLivestreamRecord(clean, quality.ifBlank { "best" })
                            }
                        }
                    }

                    @JavascriptInterface
                    fun stopLivestream(jobId: String) {
                        post { liveVM.stopLivestreamRecord(jobId) }
                    }

                    @JavascriptInterface
                    fun enqueueLivestream(url: String, quality: String, watchUser: String) {
                        post { liveVM.enqueueLivestreamQueue(url.trim(), quality.ifBlank { "best" }, watchUser) }
                    }

                    @JavascriptInterface
                    fun cancelLivestreamQueue(queueId: String) {
                        post { liveVM.cancelLivestreamQueue(queueId) }
                    }

                    @JavascriptInterface
                    fun addTikTokWatch(username: String) {
                        val clean = username.trim().removePrefix("@")
                        if (clean.isNotBlank()) post { liveVM.addTikTokLiveWatchUser(clean) }
                    }

                    @JavascriptInterface
                    fun removeTikTokWatch(username: String) {
                        post { liveVM.removeTikTokLiveWatchUser(username) }
                    }

                    @JavascriptInterface
                    fun saveTikTokWatchSchedule(enabled: Boolean, start: String, end: String) {
                        post { liveVM.updateTikTokLiveWatchSettings(enabled, start, end) }
                    }

                    @JavascriptInterface
                    fun getClipboardText(): String {
                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                        return cm?.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
                    }

                    @JavascriptInterface
                    fun createGuestPass(minutes: Int) {
                        post { authVM.createGuestPass(minutes) }
                    }

                    @JavascriptInterface
                    fun revokeGuestPass() {
                        post {
                            authVM.revokeGuestPass(
                                onSuccess = { msg -> postHtmlToast(msg) },
                                onWarning = { msg -> postHtmlToast(msg, "warning") }
                            )
                        }
                    }

                    @JavascriptInterface
                    fun downloadSocialVideo(url: String, folder: String) {
                        val clean = url.trim()
                        if (clean.isNotBlank()) {
                            post { liveVM.requestSocialDownload(clean, folder.ifBlank { "Downloads" }) }
                        }
                    }

                    @JavascriptInterface
                    fun runSpeedTest() {
                        post { deviceVM.runSpeedTest() }
                    }

                    @JavascriptInterface
                    fun fetchLanWhitelist() {
                        post { deviceVM.loadLanWhitelist() }
                    }

                    @JavascriptInterface
                    fun addLanWhitelist(entry: String) {
                        val clean = entry.trim()
                        if (clean.isNotBlank()) post { deviceVM.addLanWhitelistEntry(clean) }
                    }

                    @JavascriptInterface
                    fun removeLanWhitelist(entry: String, isSubnet: Boolean) {
                        post { deviceVM.removeLanWhitelistEntry(entry, isSubnet) }
                    }

                    @JavascriptInterface
                    fun setBandwidthLimit(bps: Long) {
                        post {
                            com.nas.naswebdav.utils.PreferencesRepository.get(context).setUploadSpeedLimit(bps)
                            postHtmlToast(if (bps <= 0L) "Đã bỏ giới hạn băng thông" else "Đã đặt giới hạn: ${bps / (1024 * 1024)} MB/s")
                        }
                    }

                    @JavascriptInterface
                    fun fetchNasBackups() {
                        post { sysMonitorVM.fetchNasConfigBackups() }
                    }

                    @JavascriptInterface
                    fun createNasBackup() {
                        post { sysMonitorVM.createNasConfigBackup() }
                    }

                    @JavascriptInterface
                    fun restoreNasBackup(filename: String) {
                        post {
                            val clean = filename.trim()
                            if (!isSafeSingleFileName(clean)) return@post
                            sysMonitorVM.restoreNasConfigBackup(clean)
                        }
                    }

                    @JavascriptInterface
                    fun deleteNasBackup(filename: String) {
                        post {
                            val clean = filename.trim()
                            if (!isSafeSingleFileName(clean)) return@post
                            sysMonitorVM.deleteNasConfigBackup(clean)
                        }
                    }

                    @JavascriptInterface
                    fun fetchFailedUploads() {
                        post { deviceVM.loadFailedUploads(context) }
                    }

                    @JavascriptInterface
                    fun retryFailedUpload(id: Int) {
                        post { deviceVM.retryFailedUpload(context, id) }
                    }

                    @JavascriptInterface
                    fun retryAllFailedUploads() {
                        post { deviceVM.retryAllFailedUploads(context) }
                    }

                    @JavascriptInterface
                    fun fetchUsbImport() {
                        post { deviceVM.fetchUsbImportStatus() }
                    }

                    @JavascriptInterface
                    fun fetchSleepSchedule() {
                        post { autoBackupVM.fetchSleepSchedule() }
                    }

                    @JavascriptInterface
                    fun saveSleepSchedule(enabled: Boolean, mode: String, startHour: Int, endHour: Int, idleOnly: Boolean) {
                        post {
                            autoBackupVM.saveSleepSchedule(
                                SleepSchedule(
                                    enabled = enabled,
                                    mode = mode.ifBlank { "spindown" },
                                    startHour = startHour.coerceIn(0, 23),
                                    endHour = endHour.coerceIn(0, 23),
                                    idleOnly = idleOnly
                                )
                            )
                        }
                    }

                    @JavascriptInterface
                    fun sendDownloadLink(url: String) {
                        val clean = url.trim()
                        if (clean.isNotBlank()) {
                            post {
                                sendDownloadLinkToQbittorrent(uiScope, clean)
                                postHtmlToast("Đã gửi link tải xuống tới qBittorrent")
                            }
                        }
                    }

                    @JavascriptInterface
                    fun pickTorrentFile() {
                        post { torrentPickerLauncher.launch(arrayOf("application/x-bittorrent", "application/octet-stream", "*/*")) }
                    }

                    @JavascriptInterface
                    fun startDuplicateScan(forceRestart: Boolean, lightningMode: Boolean) {
                        post {
                            smartToolsVM.startBackgroundDuplicateScan(context, forceRestart = forceRestart, lightningMode = lightningMode)
                        }
                    }

                    @JavascriptInterface
                    fun refreshDuplicateSchedule() {
                        post { smartToolsVM.fetchDuplicateSchedule(forceReload = true) }
                    }

                    @JavascriptInterface
                    fun saveDuplicateSchedule(enabled: Boolean, hour: Int, intervalDays: Int, autoClean: Boolean = false) {
                        post { smartToolsVM.saveDuplicateSchedule(enabled, hour, intervalDays, autoClean, context) }
                    }

                    @JavascriptInterface
                    fun autoCleanAllDuplicates(filter: String) {
                        post { smartToolsVM.autoCleanAllDuplicates(filter) }
                    }

                    @JavascriptInterface
                    fun deleteDuplicateFiles(pathsJson: String) {
                        post {
                            runCatching {
                                val arr = JSONArray(pathsJson)
                                val targets = mutableSetOf<String>()
                                for (i in 0 until arr.length()) {
                                    val p = arr.optString(i)
                                    if (p.isNotBlank()) targets.add(p)
                                }
                                val toDelete = smartToolsVM.duplicateFilesList.filter { it.path in targets }
                                if (toDelete.isNotEmpty()) {
                                    smartToolsVM.deleteSelectedDuplicates(toDelete)
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun cancelDuplicateDeletion() {
                        post { smartToolsVM.cancelDuplicateDeletion() }
                    }

                    @JavascriptInterface
                    fun openDuplicateMedia(path: String) {
                        post {
                            runCatching {
                                val auth = WebDavManager.currentAuthState()
                                val fileName = path.substringBefore('?').substringAfterLast('/')
                                val url = if (path.startsWith("http://") || path.startsWith("https://")) path else {
                                    val cleanPath = path.trimStart('/')
                                    val base = WebDavManager.currentBaseUrl.trimEnd('/')
                                    "$base/$cleanPath"
                                }
                                if (!isSameNasTargetUrl(url)) {
                                    postHtmlToast("Từ chối mở tệp ngoài máy chủ NAS", "error")
                                    return@post
                                }
                                when (classifyHtml5FileOpenAction(fileName)) {
                                    Html5FileOpenAction.VIDEO -> onAction("openVideo", url)
                                    Html5FileOpenAction.IMAGE -> onAction("openImage", url)
                                    Html5FileOpenAction.OTHER -> openOtherFileExternally(url, fileName)
                                }
                            }
                        }
                    }

                    @JavascriptInterface
                    fun smartOrganizeScan(filter: String, path: String) {
                        post {
                            val f = when (filter.lowercase()) {
                                "image" -> OrganizerFilter.IMAGE
                                "video" -> OrganizerFilter.VIDEO
                                else -> OrganizerFilter.ALL
                            }
                            smartToolsVM.smartOrganizeScan(f, path.trim())
                        }
                    }

                    @JavascriptInterface
                    fun smartOrganizeExecute(filter: String, path: String) {
                        post {
                            val f = when (filter.lowercase()) {
                                "image" -> OrganizerFilter.IMAGE
                                "video" -> OrganizerFilter.VIDEO
                                else -> OrganizerFilter.ALL
                            }
                            smartToolsVM.smartOrganizeExecute(f, path.trim())
                        }
                    }

                    @JavascriptInterface
                    fun toggleThumbPause() {
                        post { smartToolsVM.toggleThumbPause() }
                    }

                    @JavascriptInterface
                    fun refreshThumbStatus() {
                        post { smartToolsVM.fetchThumbStatus() }
                    }

                    @JavascriptInterface
                    fun togglePauseDuplicateScan() {
                        post { smartToolsVM.togglePauseDuplicateScan() }
                    }

                    @JavascriptInterface
                    fun cancelDuplicateScan() {
                        post { smartToolsVM.cancelDuplicateScan(context) }
                    }

                    @JavascriptInterface
                    fun startUsbImport() {
                        post { deviceVM.startUsbImportNow() }
                    }

                    @JavascriptInterface
                    fun cancelUsbImport() {
                        post { deviceVM.cancelUsbImport() }
                    }

                    @JavascriptInterface
                    fun toggleAutoBackupPause() {
                        post {
                            com.nas.naswebdav.AutoBackupState.isPaused.value =
                                !com.nas.naswebdav.AutoBackupState.isPaused.value
                        }
                    }
                }, "NasBridge")
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): Boolean {
                        val url = request?.url?.toString().orEmpty()
                        return !url.startsWith("file:///android_asset/html5/")
                    }

                    override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                        pageLoaded = false
                        htmlModalOpen = false
                        systemLogOpen = false
                    }

                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): WebResourceResponse? {
                        return request?.let(DashboardMediaLoader::intercept)
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        pageLoaded = true
                    }
                }
                loadUrl("file:///android_asset/html5/index.html")
                webViewRef = this
            }
        }
    )
}

private fun html5FileBreadcrumbs(baseUrl: String, folderUrl: String): List<Pair<String, String>> = runCatching {
    val base = java.net.URI(baseUrl)
    val folder = java.net.URI(folderUrl.ifBlank { baseUrl })
    if (!base.isAbsolute || base.host == null || !base.scheme.equals(folder.scheme, true) ||
        !base.rawAuthority.equals(folder.rawAuthority, true) || folder.rawQuery != null || folder.rawFragment != null
    ) return@runCatching emptyList()
    val root = base.rawPath.trimEnd('/') + "/"
    val path = folder.rawPath.trimEnd('/') + "/"
    if (!path.startsWith(root)) return@runCatching emptyList()
    val rootUrl = baseUrl.trimEnd('/') + "/"
    var currentUrl = rootUrl
    val result = mutableListOf("WebDAV" to rootUrl)
    for (segment in path.removePrefix(root).split('/').filter { it.isNotEmpty() }) {
        val name = java.net.URI("/$segment").path.substring(1)
        if (name == "." || name == ".." || '/' in name || '\\' in name) return@runCatching emptyList()
        currentUrl += "$segment/"
        result.add(name to currentUrl)
    }
    result
}.getOrDefault(emptyList())

private data class Html5FilePageRequest(
    val page: Int = 0,
    val query: String = "",
    val filter: String = "all",
    val id: Int = 0,
    val folder: String = "",
    val baseUrl: String = "",
    val user: String = ""
)

private fun buildHtml5FilesJson(
    files: List<NasFile>,
    sort: String,
    folder: String,
    specialTitle: String,
    loading: Boolean,
    session: WebDavManager.AuthState,
    request: Html5FilePageRequest,
    requestedPage: Int,
    matchesQuery: (String, String) -> Boolean
): String {
    val directoriesFirst = compareByDescending<NasFile> { it.isDirectory }
    val order = when (sort) {
        "date" -> directoriesFirst.thenByDescending { it.lastModified }
        "size" -> directoriesFirst.thenByDescending { it.contentLength }
        else -> directoriesFirst.thenBy { it.name.lowercase() }
    }
    val matches = files.filter { file ->
        matchesQuery(file.name, request.query) && when (request.filter) {
            "dir" -> file.isDirectory
            "image" -> !file.isDirectory &&
                (com.nas.naswebdav.utils.MediaUtils.isImage(file.name) || file.name.endsWith(".heif", ignoreCase = true))
            "video" -> !file.isDirectory && com.nas.naswebdav.utils.MediaUtils.isVideo(file.name)
            else -> true
        }
    }
    val pageSize = com.nas.naswebdav.browser.DIRECTORY_PREVIEW_SIZE
    val directoryMatches = matches.count { it.isDirectory }
    val page = requestedPage.coerceIn(0, (matches.size - 1).coerceAtLeast(0) / pageSize)
    val items = JSONArray()
    for (file in matches.sortedWith(order).drop(page * pageSize).take(pageSize)) {
        val relPath = runCatching {
            val path = java.net.URI(file.path).path ?: file.path
            val index = path.indexOf("/webdav/")
            if (index >= 0) path.substring(index) else path
        }.getOrDefault(file.path)
        items.put(JSONObject().apply {
            put("name", file.name)
            put("path", file.path)
            put("relPath", relPath)
            put("isDir", file.isDirectory)
            put("size", file.contentLength.coerceAtLeast(0L))
            put("mtime", file.lastModified / 1000.0)
        })
    }
    val title = specialTitle.ifBlank {
        runCatching { java.net.URI(folder).path ?: "/webdav/" }.getOrDefault("/webdav/")
    }
    val crumbs = if (specialTitle.isBlank()) html5FileBreadcrumbs(session.baseUrl, folder) else emptyList()
    return JSONObject().put("baseUrl", session.baseUrl).put("user", session.user)
        .put("breadcrumbs", JSONArray(crumbs.map { it.first })).put("folder", folder)
        .put("title", title).put("loading", loading).put("items", items)
        .put("totalMatches", matches.size).put("offset", page * pageSize)
        .put("directoryMatches", directoryMatches)
        .put("page", page).put("pageSize", pageSize).put("sort", sort)
        .put("requestId", request.id).toString()
}

private data class CachedDupGroupsSnapshot(
    val sourceRef: List<com.nas.naswebdav.NasFile>,
    val totalGroups: Int,
    val redundantFiles: Int,
    val originalFiles: Int,
    val redundantImgFiles: Int,
    val redundantVidFiles: Int,
    val totalDupWastedBytes: Long,
    val imgGroupsCount: Int,
    val imgFilesCount: Int,
    val imgWastedBytes: Long,
    val vidGroupsCount: Int,
    val vidFilesCount: Int,
    val vidWastedBytes: Long,
    val otherGroupsCount: Int,
    val otherFilesCount: Int,
    val otherWastedBytes: Long,
    val groupsArr: JSONArray,
)

@Volatile
private var cachedDupGroupsSnapshot: CachedDupGroupsSnapshot? = null

private fun buildHtml5StateJson(
    context: android.content.Context,
    authVM: com.nas.naswebdav.auth.AuthSessionViewModel,
    sysMonitorVM: com.nas.naswebdav.monitor.SystemMonitorViewModel,
    deviceVM: com.nas.naswebdav.device.DeviceManagementViewModel,
    autoBackupVM: com.nas.naswebdav.backup.AutoBackupViewModel,
    liveVM: com.nas.naswebdav.livestream.LivestreamViewModel,
    smartToolsVM: com.nas.naswebdav.smarttools.SmartToolsViewModel,
    thumbAudit: ThumbnailAuditData,
    connStatus: String,
    globalUiVM: com.nas.naswebdav.GlobalUiViewModel
): String {
    val root = JSONObject()
    val apiBase = WebDavManager.currentBaseUrl.toApiBaseUrl()
    root.put("apiBase", apiBase)
    val connOk = connStatus.contains("Đã kết nối", ignoreCase = true) ||
        connStatus.contains("LAN", ignoreCase = true) ||
        connStatus.contains("Tailscale", ignoreCase = true)
    root.put("connOk", connOk)
    root.put("connLabel", when {
        connStatus.contains("LAN", ignoreCase = true) -> "LAN"
        connStatus.contains("Tailscale", ignoreCase = true) -> "Tailscale"
        else -> connStatus.ifBlank { "NAS" }
    })
    root.put("user", WebDavManager.currentUser)
    root.put("baseUrl", WebDavManager.currentBaseUrl)
    root.put("versionName", com.nas.naswebdav.BuildConfig.VERSION_NAME)

    // Storage Summary
    val s = sysMonitorVM.storageSummary
    val stJson = JSONObject().apply {
        put("totalFiles", s.totalFiles)
        put("totalDirs", s.totalDirs)
        put("totalBytes", s.totalBytes)
        put("partial", s.partial)
        put("updatedAtMs", s.updatedAt)
        put("byType", JSONObject().apply {
            put("image", JSONObject().put("files", s.imageFiles).put("bytes", s.imageBytes))
            put("video", JSONObject().put("files", s.videoFiles).put("bytes", s.videoBytes))
            put("doc", JSONObject().put("files", s.docFiles).put("bytes", s.docBytes))
            put("audio", JSONObject().put("files", s.audioFiles).put("bytes", s.audioBytes))
            put("archive", JSONObject().put("files", s.archiveFiles).put("bytes", s.archiveBytes))
            put("other", JSONObject().put("files", s.otherFiles).put("bytes", s.otherBytes))
        })
        val arr = JSONArray()
        s.largest.take(40).forEach { f ->
            arr.put(JSONObject().put("path", f.path).put("bytes", f.bytes))
        }
        put("largest", arr)
    }
    root.put("storage", stJson)

    // System Status
    val sys = sysMonitorVM.systemStatus
    val diskMetric = sys.dashboardDiskMetric()
    val cpuPct = Regex("(\\d+(?:\\.\\d+)?)").find(sys.cpu)?.groupValues?.getOrNull(1)?.toDoubleOrNull() ?: 0.0
    val cpuTemp = Regex("(\\d+(?:\\.\\d+)?)").find(sys.cpuTemp)?.groupValues?.getOrNull(1)?.toDoubleOrNull() ?: 0.0
    val ramPct = sys.ramPercent.toDoubleOrNull() ?: 0.0
    val sysJson = JSONObject().apply {
        put("cpuPercent", cpuPct)
        put("cpuTemp", cpuTemp)
        put("ram", sys.ram)
        put("ramPercent", ramPct)
        put("diskCap", diskMetric?.capacity ?: sys.diskCapacity.ifBlank { "--" })
        put("diskPercent", (diskMetric?.percent ?: 0f).toDouble())
        put("smartStatus", deviceVM.smartInfo.status.ifBlank { "UNKNOWN" })
        put("hddTemp", sys.temp.takeUnless { it.startsWith("--") } ?: deviceVM.smartInfo.temperature)
        put("smartRaw", deviceVM.smartInfo.rawLog)
        put("fanStatus", sys.fanStatus)
        put("fanMode", sys.fanMode)
        put("fanOnTemp", sys.fanOnTemp.toDouble())
        put("fanOffTemp", sys.fanOffTemp.toDouble())
        put("omvInfo", "OpenMediaVault • ${sys.uptime}")
    }
    root.put("system", sysJson)

    // Thumbnail status
    root.put("thumb", JSONObject().apply {
        put("scanProgress", thumbAudit.scanProgress)
        put("scanTotal", thumbAudit.scanTotal)
        put("thumbnailed", thumbAudit.thumbnailed)
        put("totalMedia", thumbAudit.total)
        put("missing", thumbAudit.missing)
        put("errors", thumbAudit.errors)
        put("running", thumbAudit.running)
        put("paused", thumbAudit.paused)
        put("actualStatus", thumbAudit.actualStatus)
        put("workState", thumbAudit.workState)
        put("lastFile", thumbAudit.lastFile)
        put("etaFmt", thumbAudit.etaFmt)
        val reasonsArr = JSONArray()
        thumbAudit.blockReasons.forEach { reasonsArr.put(it) }
        put("blockReasons", reasonsArr)
    })

    // Auto Backup summary
    root.put("backupSub", if (autoBackupVM.autoBackupCurrentFile.isNotBlank()) {
        "Đang sao lưu: ${autoBackupVM.autoBackupCurrentFile}"
    } else "Sao lưu tự động chạy nền")

    // Metrics history
    val mArr = JSONArray()
    sysMonitorVM.metricsHistory.forEach { m ->
        mArr.put(JSONObject().apply {
            put("ts", m.timestamp)
            put("cpuPct", m.cpuPercent.toDouble())
            put("ramPct", m.ramPercent.toDouble())
            put("cpuTemp", m.cpuTemp.toDouble())
            put("hddTemp", m.hddTemp.toDouble())
            put("netRx", m.netRxKbps.toDouble())
            put("netTx", m.netTxKbps.toDouble())
        })
    }
    root.put("fanEvents", JSONArray(sysMonitorVM.fanEvents))
    root.put("metrics", mArr)
    root.put("metricsHours", sysMonitorVM.metricsHours)
    root.put("metricsLoading", sysMonitorVM.isLoadingMetrics)
    root.put("metricsError", sysMonitorVM.metricsError ?: "")

    // Alert rules snapshot + live evaluation
    val alertRules = com.nas.naswebdav.utils.PreferencesRepository.get(context).getAlertRules()
    root.put("alerts", JSONObject().apply {
        put("enabled", alertRules.enabled)
        put("hddTemp", alertRules.hddTempThreshold)
        put("cpuTemp", alertRules.cpuThreshold)
        put("diskPct", alertRules.diskThreshold)
        put("smart", alertRules.smartAlert)
    })
    NasAlertEvaluator.evaluateAndNotify(
        context = context,
        cpuPct = cpuPct,
        hddTempC = sys.temp.replace(Regex("[^0-9.]"), "").toDoubleOrNull() ?: 0.0,
        diskPct = (diskMetric?.percent ?: 0f).toDouble(),
        smartStatus = deviceVM.smartInfo.status
    )

    val pArr = JSONArray()
    sysMonitorVM.systemProcesses.forEach { p ->
        pArr.put(JSONObject().apply {
            put("pid", p.pid)
            put("name", p.name)
            put("user", p.user)
            put("cpu", p.cpu.toDouble())
            put("mem", p.mem.toDouble())
            put("isSystem", p.isSystem)
        })
    }
    root.put("processes", pArr)

    val prefs = com.nas.naswebdav.utils.PreferencesRepository.get(context)
    val hasAllFilesAccess = android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R ||
        runCatching { android.os.Environment.isExternalStorageManager() }.getOrDefault(false)
    root.put("toolbox", JSONObject().apply {
        put("biometric", prefs.isBiometricEnabled())
        put("autoBackup", prefs.isAutoBackupFlag())
        put("deleteAfter", prefs.isDeleteAfterBackup())
        put("hasAllFilesAccess", hasAllFilesAccess)
        put("backupMode", prefs.getBackupMode())
        put("deviceId", autoBackupVM.phoneDeviceId.ifEmpty { prefs.getDeviceId(context) })
        put("deviceName", autoBackupVM.phoneDeviceName)
        put("phoneFreeBytes", autoBackupVM.phoneStorageFreeBytes)
        put("phoneTotalBytes", autoBackupVM.phoneStorageTotalBytes)
        put("freedSessionBytes", autoBackupVM.storageFreedSessionBytes)
        put("freedTotalBytes", autoBackupVM.storageFreedTotalBytes)
        put("autoBackupRunning", autoBackupVM.isAutoBackupRunning)
        put("autoBackupFile", autoBackupVM.autoBackupCurrentFile)
        put("smbEnabled", deviceVM.isSmbEnabled)
        put("smbLoading", deviceVM.isLoadingSmb)
    })

    val dArr = JSONArray()
    deviceVM.dockerContainers.forEach { d ->
        dArr.put(JSONObject().apply {
            put("id", d.id)
            put("name", d.name)
            put("status", d.status)
        })
    }
    root.put("docker", dArr)
    root.put("dockerLoading", deviceVM.isFetchingDocker)
    root.put("dockerLoadError", deviceVM.dockerLoadError)

    val lArr = JSONArray()
    val timeFmt = java.text.SimpleDateFormat("HH:mm dd/MM", java.util.Locale.getDefault())
    deviceVM.systemLogs.take(60).forEach { l ->
        lArr.put(JSONObject().apply {
            put("type", l.type)
            put("module", l.module)
            put("message", l.message)
            put("time", timeFmt.format(java.util.Date(l.timestamp)))
        })
    }
    root.put("logs", lArr)

    val activeJobs = JSONArray()
    liveVM.activeLivestreams.forEach { job ->
        activeJobs.put(JSONObject().apply {
            put("jobId", job.jobId)
            put("platform", job.platform)
            put("watchUsername", job.watchUsername)
            put("duration", job.durationSeconds)
            put("startedTs", job.startedTs)
            put("speed", job.speed)
            put("fileSize", job.fileSize)
            put("outputFile", job.outputFile)
        })
    }
    val queueArr = JSONArray()
    liveVM.livestreamQueue.forEach { q ->
        queueArr.put(JSONObject().apply {
            put("queueId", q.queueId)
            put("position", q.position)
            put("url", q.url)
        })
    }
    val watchArr = JSONArray()
    liveVM.tiktokLiveWatchUsers.forEach { u ->
        watchArr.put(JSONObject().apply {
            put("username", u.username)
            put("status", u.status)
            put("lastCheck", u.lastCheck)
            put("lastLive", u.lastLive)
            put("lastError", u.lastError)
        })
    }
    root.put("livestream", JSONObject().apply {
        put("starting", liveVM.isStartingLivestream)
        put("message", liveVM.livestreamMessage)
        put("isError", liveVM.isLivestreamError)
        put("errorCode", liveVM.livestreamErrorCode)
        put("activeCount", liveVM.serverLivestreamActive)
        put("jobs", activeJobs)
        put("queue", queueArr)
        put("watchUsers", watchArr)
        put("daemonRunning", liveVM.tiktokWatchDaemonRunning)
        put("daemonSummary", liveVM.tiktokWatchDaemonSummary)
        put("excludeEnabled", liveVM.tiktokExcludeEnabled)
        put("excludeStart", liveVM.tiktokExcludeStart)
        put("excludeEnd", liveVM.tiktokExcludeEnd)
        put("cookiesStatus", liveVM.tiktokCookiesStatus)
    })

    // Sub-UI state snapshots (Guest, Social, Perf, Whitelist, Bandwidth, NasBackup, FailedUploads, USB)
    val guest = authVM.activeGuestPass
    val guestTimeFmt = java.text.SimpleDateFormat("HH:mm dd/MM", java.util.Locale.getDefault())
    root.put("guest", JSONObject().apply {
        put("loading", authVM.isGuestPassLoading)
        put("error", authVM.guestPassError ?: "")
        if (guest != null) {
            put("username", guest.username)
            put("password", guest.password)
            val expMs = if (guest.expiresAt < 10_000_000_000L) guest.expiresAt * 1000L else guest.expiresAt
            put("expiresAt", guestTimeFmt.format(java.util.Date(expMs)))
        }
    })
    val socialHist = JSONArray()
    liveVM.socialDownloadHistory.take(15).forEach { sItem ->
        socialHist.put(JSONObject().apply {
            put("title", sItem.url)
            put("status", if (sItem.isSuccess) "Thành công" else "Thất bại")
            put("folder", sItem.platform)
        })
    }
    root.put("social", JSONObject().apply {
        put("extracting", liveVM.isSocialExtracting)
        put("status", liveVM.socialExtractStatus)
        put("history", socialHist)
    })
    root.put("perf", JSONObject().apply {
        put("testing", deviceVM.isTestingSpeed)
        put("dl", deviceVM.speedTestResult.readSpeed)
        put("ul", deviceVM.speedTestResult.writeSpeed)
        put("latencyMs", sysMonitorVM.apiLatencyMs)
        put("bandwidthLimit", prefs.getUploadSpeedLimit())
    })
    val wlIps = JSONArray(deviceVM.lanWhitelistIps)
    val wlSubs = JSONArray(deviceVM.lanWhitelistSubnets)
    root.put("whitelist", JSONObject().apply {
        put("ips", wlIps)
        put("subnets", wlSubs)
        put("loading", deviceVM.lanWhitelistLoading)
        put("status", deviceVM.lanWhitelistStatus)
        put("error", deviceVM.lanWhitelistError)
    })
    val nbArr = JSONArray()
    sysMonitorVM.nasConfigBackups.forEach { b ->
        nbArr.put(JSONObject().apply {
            put("filename", b.filename)
            put("size", b.sizeHuman)
            put("date", b.createdAt)
        })
    }
    root.put("nasBackup", JSONObject().apply {
        put("items", nbArr)
        put("creating", sysMonitorVM.isCreatingNasConfigBackup)
        put("restoring", sysMonitorVM.isRestoringNasConfigBackup)
        put("message", sysMonitorVM.nasConfigBackupMessage)
    })
    val fuArr = JSONArray()
    deviceVM.failedUploads.forEach { f ->
        fuArr.put(JSONObject().apply {
            put("id", f.id)
            put("name", f.sourcePath.substringAfterLast('/'))
            put("error", f.status)
        })
    }
    root.put("failedUploads", fuArr)
    val usbSt = deviceVM.usbImportState
    val usbRunning = usbSt.status.equals("copying", ignoreCase = true) || usbSt.status.equals("cancelling", ignoreCase = true)
    root.put("usb", JSONObject().apply {
        put("loading", deviceVM.isUsbImportLoading)
        put("message", deviceVM.usbImportMessage.ifBlank { usbSt.message })
        put("running", usbRunning)
        put("phase", usbSt.status)
        put("device", usbSt.detectedDevicesInfo.ifBlank { usbSt.activeDevice })
        put("currentFile", usbSt.currentFile)
        put("filesDone", usbSt.filesDone)
        put("filesTotal", usbSt.filesTotal)
        put("bytesProcessed", usbSt.bytesProcessed)
        put("bytesTotal", usbSt.bytesTotal)
        put("speedBps", usbSt.copySpeedBps)
        put("etaSeconds", usbSt.etaSeconds)
    })
    val sl = autoBackupVM.sleepSchedule
    root.put("sleep", JSONObject().apply {
        put("enabled", sl.enabled)
        put("mode", sl.mode)
        put("startHour", sl.startHour)
        put("endHour", sl.endHour)
        put("idleOnly", sl.idleOnly)
        put("hddState", sl.currentHddState)
        put("inWindow", sl.inWindowNow)
        put("message", autoBackupVM.sleepScheduleMessage)
    })
    val dupStage = DuplicateProgressState.stage.value
    val dupPercent = DuplicateProgressState.percent.value
    val dupPaused = DuplicateProgressState.isPaused.value
    val dupRunning = dupStage != "Khởi động..." && dupStage != "Hoàn tất" && (dupPercent < 1f && dupPercent > 0f || dupStage.contains("Đang phân tích"))
    val dupActive = dupRunning || dupPaused || dupStage == "Đang tổng hợp kết quả..." || smartToolsVM.duplicateFilesList.isNotEmpty()
    val thumbActive = (smartToolsVM.thumbRunning || smartToolsVM.thumbPaused) && smartToolsVM.thumbGenerated < smartToolsVM.thumbTotal && smartToolsVM.thumbTotal > 0
    val imgExts = setOf("jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif")
    val vidExts = setOf("mp4", "mkv", "avi", "mov", "mpg", "mpeg", "wmv", "flv", "ts", "m4v", "webm", "3gp")
    val dupSourceList = smartToolsVM.duplicateFilesList
    val dupSnap = cachedDupGroupsSnapshot?.takeIf { it.sourceRef === dupSourceList } ?: run {
        val dupGroupsArr = JSONArray()
        val allDupGroups = dupSourceList
            .filter { f -> f.partialHash?.length == 64 }
            .groupBy { f -> f.partialHash!! }
            .values
            .filter { it.size > 1 }
            .sortedByDescending { (it.firstOrNull()?.contentLength ?: 0L) * (it.size - 1) }

        var imgGroupsCount = 0
        var imgFilesCount = 0
        var imgWastedBytes = 0L

        var vidGroupsCount = 0
        var vidFilesCount = 0
        var vidWastedBytes = 0L

        var otherGroupsCount = 0
        var otherFilesCount = 0
        var otherWastedBytes = 0L

        allDupGroups.forEach { grp ->
            val ext = grp.firstOrNull()?.name?.substringAfterLast('.', "")?.lowercase().orEmpty()
            val wasted = (grp.firstOrNull()?.contentLength ?: 0L) * (grp.size - 1).coerceAtLeast(0)
            when {
                ext in imgExts -> {
                    imgGroupsCount++
                    imgFilesCount += grp.size
                    imgWastedBytes += wasted
                }
                ext in vidExts -> {
                    vidGroupsCount++
                    vidFilesCount += grp.size
                    vidWastedBytes += wasted
                }
                else -> {
                    otherGroupsCount++
                    otherFilesCount += grp.size
                    otherWastedBytes += wasted
                }
            }
        }

        val totalDupWastedBytes = imgWastedBytes + vidWastedBytes + otherWastedBytes
        val redundantFiles = allDupGroups.sumOf { (it.size - 1).coerceAtLeast(0) }
        val originalFiles = allDupGroups.size
        val redundantImgFiles = allDupGroups.filter { grp ->
            grp.firstOrNull()?.name?.substringAfterLast('.', "")?.lowercase().orEmpty() in imgExts
        }.sumOf { (it.size - 1).coerceAtLeast(0) }
        val redundantVidFiles = allDupGroups.filter { grp ->
            grp.firstOrNull()?.name?.substringAfterLast('.', "")?.lowercase().orEmpty() in vidExts
        }.sumOf { (it.size - 1).coerceAtLeast(0) }
        allDupGroups.forEach { grp ->
            val ext = grp.first().name.substringAfterLast('.', "").lowercase()
            val grpType = when {
                ext in imgExts -> "image"
                ext in vidExts -> "video"
                else -> "other"
            }
            val filesArr = JSONArray()
            grp.forEach { f ->
                val fExt = f.name.substringAfterLast('.', "").lowercase()
                val rel = f.path.toNasRelativePath()
                filesArr.put(JSONObject().apply {
                    put("name", f.name)
                    put("path", f.path)
                    put("relPath", rel)
                    put("size", f.contentLength)
                    put("mtime", f.lastModified)
                    put("folder", rel.substringBeforeLast('/', "/"))
                    put("isImage", fExt in imgExts)
                    put("isVideo", fExt in vidExts)
                    put("type", when { fExt in imgExts -> "image"; fExt in vidExts -> "video"; else -> "other" })
                })
            }
            dupGroupsArr.put(JSONObject().apply {
                put("size", grp.first().contentLength)
                put("count", grp.size)
                put("wastedBytes", (grp.first().contentLength) * (grp.size - 1))
                put("type", grpType)
                put("files", filesArr)
            })
        }
        CachedDupGroupsSnapshot(
            sourceRef = dupSourceList,
            totalGroups = allDupGroups.size,
            redundantFiles = redundantFiles,
            originalFiles = originalFiles,
            redundantImgFiles = redundantImgFiles,
            redundantVidFiles = redundantVidFiles,
            totalDupWastedBytes = totalDupWastedBytes,
            imgGroupsCount = imgGroupsCount,
            imgFilesCount = imgFilesCount,
            imgWastedBytes = imgWastedBytes,
            vidGroupsCount = vidGroupsCount,
            vidFilesCount = vidFilesCount,
            vidWastedBytes = vidWastedBytes,
            otherGroupsCount = otherGroupsCount,
            otherFilesCount = otherFilesCount,
            otherWastedBytes = otherWastedBytes,
            groupsArr = dupGroupsArr,
        ).also { cachedDupGroupsSnapshot = it }
    }
    root.put("duplicate", JSONObject().apply {
        put("scanning", smartToolsVM.isScanningDuplicates || smartToolsVM.isWorkerRunning || dupRunning)
        put("paused", dupPaused)
        put("stage", dupStage)
        put("stageDesc", DuplicateProgressState.stageDescription.value)
        put("percent", (dupPercent * 100f).toDouble())
        put("scanned", DuplicateProgressState.scannedCount.value)
        put("found", DuplicateProgressState.foundCount.value)
        put("elapsedMs", DuplicateProgressState.elapsedTime.value)
        put("etaMs", DuplicateProgressState.estimatedTimeRemaining.value)
        put("currentFolder", DuplicateProgressState.currentFolder.value.ifBlank { smartToolsVM.scanDuplicatesCurrentFolderUrl })
        put("currentFile", DuplicateProgressState.itemName.value.ifBlank { smartToolsVM.scanDuplicatesCurrentItemName })
        put("count", dupSourceList.size)
        put("totalGroups", dupSnap.totalGroups)
        put("redundantFiles", dupSnap.redundantFiles)
        put("originalFiles", dupSnap.originalFiles)
        put("redundantImgFiles", dupSnap.redundantImgFiles)
        put("redundantVidFiles", dupSnap.redundantVidFiles)
        put("nasCleanupActive", smartToolsVM.nasCleanupActive)
        put("serverStatus", smartToolsVM.dupServerStatus)
        put("sessionDeletedCount", smartToolsVM.dupSessionDeletedCount)
        put("sessionFreedBytes", smartToolsVM.dupSessionFreedBytes)
        put("wastedBytes", dupSnap.totalDupWastedBytes)
        put("imageGroups", dupSnap.imgGroupsCount)
        put("imageFiles", dupSnap.imgFilesCount)
        put("imageWasted", dupSnap.imgWastedBytes)
        put("videoGroups", dupSnap.vidGroupsCount)
        put("videoFiles", dupSnap.vidFilesCount)
        put("videoWasted", dupSnap.vidWastedBytes)
        put("otherGroups", dupSnap.otherGroupsCount)
        put("otherFiles", dupSnap.otherFilesCount)
        put("otherWasted", dupSnap.otherWastedBytes)
        put("deleting", smartToolsVM.isDeletingDuplicates)
        put("delTotal", smartToolsVM.dupDeleteTotal)
        put("delDone", smartToolsVM.dupDeleteDone)
        put("delProcessed", smartToolsVM.dupDeleteProcessed)
        put("delRemaining", (smartToolsVM.dupDeleteTotal - smartToolsVM.dupDeleteProcessed).coerceAtLeast(0))
        put("delSkipped", smartToolsVM.dupDeleteSkipped)
        put("delBytesFreed", smartToolsVM.dupDeleteBytesFreed)
        put("delCurrentFile", smartToolsVM.dupDeleteCurrentFile)
        put("groups", dupSnap.groupsArr)
        put("schedule", JSONObject().apply {
            put("enabled", smartToolsVM.dupSchedEnabled)
            put("hour", smartToolsVM.dupSchedHour)
            put("intervalDays", smartToolsVM.dupSchedIntervalDays)
            put("autoClean", smartToolsVM.dupSchedAutoClean)
            put("lastRunAt", smartToolsVM.dupSchedLastRunAt)
            put("lastGroups", smartToolsVM.dupSchedLastGroups)
        })
    })
    val orgGroupsArr = JSONArray()
    (smartToolsVM.organizerScanResult ?: emptyList()).forEach { g ->
        orgGroupsArr.put(JSONObject().apply {
            put("label", g.label)
            put("count", g.count)
            put("size", g.size)
            put("samples", JSONArray(g.sampleFiles.take(5)))
        })
    }
    root.put("organizer", JSONObject().apply {
        put("scanning", smartToolsVM.organizerScanning)
        put("executing", smartToolsVM.organizerExecuting)
        put("totalFiles", smartToolsVM.organizerTotalFiles)
        put("result", smartToolsVM.organizerResult ?: "")
        put("error", smartToolsVM.organizerError ?: "")
        put("groups", orgGroupsArr)
    })
    root.put("bgTasks", JSONObject().apply {
        put("thumb", JSONObject().apply {
            put("active", thumbActive)
            put("running", smartToolsVM.thumbRunning)
            put("paused", smartToolsVM.thumbPaused)
            put("generated", smartToolsVM.thumbGenerated)
            put("total", smartToolsVM.thumbTotal)
            put("lastFile", smartToolsVM.thumbLastFile.substringAfterLast('/'))
        })
        put("dup", JSONObject().apply {
            put("active", dupActive)
            put("running", dupRunning)
            put("paused", dupPaused)
            put("stage", dupStage)
            put("stageDesc", DuplicateProgressState.stageDescription.value)
            put("percent", dupPercent.toDouble())
            put("scanned", DuplicateProgressState.scannedCount.value)
            put("found", DuplicateProgressState.foundCount.value)
            put("stageNum", DuplicateProgressState.stageNumber.value)
            put("totalStages", DuplicateProgressState.totalStages.value)
            put("elapsedMs", DuplicateProgressState.elapsedTime.value)
            put("etaMs", DuplicateProgressState.estimatedTimeRemaining.value)
            put("resultCount", smartToolsVM.duplicateFilesList.size)
        })
        put("backup", JSONObject().apply {
            put("active", autoBackupVM.isAutoBackupRunning)
            put("outcome", autoBackupVM.autoBackupOutcome)
            put("currentFile", autoBackupVM.autoBackupCurrentFile)
            put("sourcePath", autoBackupVM.autoBackupSourcePath)
            put("destPath", autoBackupVM.autoBackupDestPath)
            put("progress", autoBackupVM.autoBackupProgress.toDouble())
            put("processed", autoBackupVM.autoBackupProcessedCount)
            put("total", autoBackupVM.autoBackupTotalCount)
            put("speedBps", autoBackupVM.autoBackupUploadSpeedBps)
            put("bytesWritten", autoBackupVM.autoBackupFileBytesWritten)
            put("bytesTotal", autoBackupVM.autoBackupFileBytesTotal)
            put("bytesRemaining", autoBackupVM.autoBackupFileBytesRemaining)
            put("etaSeconds", autoBackupVM.autoBackupEtaSeconds)
            put("isPaused", autoBackupVM.autoBackupIsPaused)
            put("backupMode", autoBackupVM.autoBackupMode)
            put("deviceId", autoBackupVM.phoneDeviceId)
            put("deviceName", autoBackupVM.phoneDeviceName)
            put("phoneFreeBytes", autoBackupVM.phoneStorageFreeBytes)
            put("phoneTotalBytes", autoBackupVM.phoneStorageTotalBytes)
            put("freedSessionBytes", autoBackupVM.storageFreedSessionBytes)
            put("freedTotalBytes", autoBackupVM.storageFreedTotalBytes)
            put("queuePosition", autoBackupVM.nasQueuePosition)
            put("sessions", JSONArray().apply {
                autoBackupVM.nasBackupSessions.forEach { s ->
                    put(JSONObject().apply {
                        put("deviceId", s.deviceId)
                        put("deviceName", s.deviceName)
                        put("backupMode", s.backupMode)
                        put("status", s.status)
                        put("processed", s.processed)
                        put("total", s.total)
                        put("speedBps", s.speedBps)
                        put("currentFile", s.currentFile)
                        put("freedBytes", s.freedBytes)
                        put("phoneFreeBytes", s.phoneFreeBytes)
                        put("phoneTotalBytes", s.phoneTotalBytes)
                        put("slotGranted", s.slotGranted)
                        put("queuePosition", s.queuePosition)
                    })
                }
            })
            put("images", JSONObject().apply {
                put("currentFile", autoBackupVM.autoBackupImageCurrentFile)
                put("progress", autoBackupVM.autoBackupImageProgress.toDouble())
                put("processed", autoBackupVM.autoBackupImageProcessedCount)
                put("total", autoBackupVM.autoBackupImageTotalCount)
                put("speedBps", autoBackupVM.autoBackupImageSpeedBps)
                put("bytesUploaded", autoBackupVM.autoBackupImageBytesUploaded)
                put("bytesTotal", autoBackupVM.autoBackupImageBytesTotal)
                put("bytesRemaining", autoBackupVM.autoBackupImageBytesRemaining)
                put("etaSeconds", autoBackupVM.autoBackupImageEtaSeconds)
            })
            put("videos", JSONObject().apply {
                put("currentFile", autoBackupVM.autoBackupVideoCurrentFile)
                put("progress", autoBackupVM.autoBackupVideoProgress.toDouble())
                put("fileProgress", autoBackupVM.autoBackupVideoFileProgress.toDouble())
                put("bytesWritten", autoBackupVM.autoBackupVideoBytesWritten)
                put("bytesTotal", autoBackupVM.autoBackupVideoBytesTotal)
                put("processed", autoBackupVM.autoBackupVideoProcessedCount)
                put("total", autoBackupVM.autoBackupVideoTotalCount)
                put("speedBps", autoBackupVM.autoBackupVideoSpeedBps)
                put("bytesUploaded", autoBackupVM.autoBackupVideoBytesUploaded)
                put("bytesTotalPending", autoBackupVM.autoBackupVideoBytesTotalPending)
                put("bytesRemaining", autoBackupVM.autoBackupVideoBytesRemaining)
                put("etaSeconds", autoBackupVM.autoBackupVideoEtaSeconds)
            })
        })
    })

    root.put("archive", smartToolsVM.unzipProgress?.let { arc ->
        JSONObject().apply {
            put("kind", arc.kind)
            put("fileName", arc.fileName)
            put("written", arc.written)
            put("total", arc.total)
            put("speedBps", arc.speedBps)
            put("startedAtMs", arc.startedAtMs)
            put("message", arc.message)
            put("finished", arc.finished)
            put("succeeded", arc.succeeded)
            put("minimized", arc.minimized)
        }
    } ?: JSONObject.NULL)

    root.put("ipApproval", JSONObject().apply {
        put("visible", deviceVM.showApprovalDialog && deviceVM.pendingIpAddress.isNotBlank())
        put("ip", deviceVM.pendingIpAddress)
        put("country", deviceVM.pendingCountryCode)
        put("message", deviceVM.approvalMessage)
        put("deadlineMs", deviceVM.approvalDeadlineMs)
        put("pendingCount", deviceVM.pendingApprovals.size)
    })

    root.put("torrents", JSONArray().apply {
        sys.torrents.forEach { t ->
            put(JSONObject().apply {
                put("hash", t.hash)
                put("name", t.name)
                put("progress", t.progress.toDouble())
                put("speed", t.speed)
                put("state", t.state)
                put("savePath", t.savePath)
            })
        }
    })

    root.put("screenRec", JSONObject().apply {
        put("active", ScreenRecordService.isRecordingState.value)
        put("elapsedSec", ScreenRecordService.elapsedSecondsState.value)
        put("segmentIdx", ScreenRecordService.segmentIndexState.value)
        put("uploaded", ScreenRecordService.uploadedSegmentsState.value)
        put("pending", ScreenRecordService.pendingSegmentsState.value)
        put("networkMode", ScreenRecordService.networkModeState.value)
    })

    root.put("biometricLock", JSONObject().apply {
        put("locked", globalUiVM.biometricLockVisible)
        put("error", globalUiVM.biometricLockError)
    })

    return root.toString()
}

private fun isSafeSingleFileName(name: String): Boolean =
    name.isNotBlank() && name != "." && name != ".." && '/' !in name && '\\' !in name

private fun normalizedPort(uri: java.net.URI): Int = when {
    uri.port >= 0 -> uri.port
    uri.scheme.equals("https", ignoreCase = true) -> 443
    uri.scheme.equals("http", ignoreCase = true) -> 80
    else -> -1
}

internal fun isSameNasTargetUrl(rawUrl: String, baseUrl: String = WebDavManager.currentBaseUrl): Boolean {
    val target = runCatching { java.net.URI(com.nas.naswebdav.toValidUrl(rawUrl)) }.getOrNull() ?: return false
    if (!target.isAbsolute || target.host.isNullOrBlank()) return false
    val webdavBase = runCatching { java.net.URI(baseUrl) }.getOrNull()
    val apiBase = runCatching { java.net.URI(baseUrl.toApiBaseUrl()) }.getOrNull()
    return listOfNotNull(webdavBase, apiBase).any { base ->
        base.isAbsolute &&
            base.scheme.equals(target.scheme, ignoreCase = true) &&
            base.host.equals(target.host, ignoreCase = true) &&
            normalizedPort(base) == normalizedPort(target)
    }
}

internal enum class Html5FileOpenAction { VIDEO, IMAGE, OTHER }

internal fun classifyHtml5FileOpenAction(fileName: String): Html5FileOpenAction {
    val clean = fileName.substringBefore('?').substringBefore('#')
    return when {
        com.nas.naswebdav.utils.MediaUtils.isVideo(clean) -> Html5FileOpenAction.VIDEO
        com.nas.naswebdav.utils.MediaUtils.isImage(clean) -> Html5FileOpenAction.IMAGE
        else -> Html5FileOpenAction.OTHER
    }
}
