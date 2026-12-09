package com.nas.naswebdav.ui.screens

import android.app.PictureInPictureParams
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.net.Uri
import android.util.Rational
import androidx.compose.foundation.background
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import com.nas.naswebdav.LocalVideoProxy
import com.nas.naswebdav.VideoPlayerActivity
import com.nas.naswebdav.toFastMediaUrl
import com.nas.naswebdav.ui.html5.isSameNasTargetUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun LibVlcPlayerScreen(
    activity: VideoPlayerActivity,
    url: String,
    user: String,
    pass: String,
    onBack: () -> Unit,
    initialPositionMs: Long = 0L
) {
    val context = LocalContext.current
    val lib = remember(url) { LibVLC(context.applicationContext, arrayListOf("--network-caching=1000")) }
    val player = remember(lib) { MediaPlayer(lib) }
    val proxy = remember(url, user, pass) {
        if (isSameNasTargetUrl(url)) LocalVideoProxy(user, pass, managedByPlayer = true) else null
    }
    val supportsPip = remember {
        context.packageManager.hasSystemFeature("android.software.picture_in_picture")
    }
    var inPip by remember { mutableStateOf(activity.isInPictureInPictureMode) }
    var playing by remember { mutableStateOf(false) }
    var muted by remember { mutableStateOf(false) }
    var previousVolume by remember { mutableIntStateOf(100) }
    var buffering by remember { mutableStateOf(true) }
    var failed by remember { mutableStateOf(false) }
    var ended by remember { mutableStateOf(false) }
    var seekable by remember { mutableStateOf(false) }
    var duration by remember { mutableLongStateOf(0) }
    var position by rememberSaveable(url) { mutableLongStateOf(initialPositionMs.coerceAtLeast(0)) }
    var rate by remember { mutableFloatStateOf(1f) }
    var playbackUrl by remember { mutableStateOf<String?>(null) }
    var software by remember { mutableStateOf(false) }
    var pendingPosition by remember { mutableLongStateOf(position) }
    var fill by remember { mutableStateOf(false) }
    var pendingSeek by remember { mutableStateOf<Long?>(null) }
    var repeatVideo by remember { mutableStateOf(false) }
    var loopA by remember { mutableStateOf<Long?>(null) }
    var loopB by remember { mutableStateOf<Long?>(null) }
    var restartAt by remember { mutableStateOf<Long?>(null) }
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE

    val canSeek = seekable && duration > 0

    fun seekTo(time: Long) {
        if (!activity.canPlay || !seekable || duration <= 0L) return
        val first = loopA ?: 0L
        val last = loopB?.minus(1L) ?: duration
        val target = if (loopB != null && last >= first) time.coerceIn(first, last)
            else time.coerceIn(0L, duration)
        pendingSeek = target
        if (player.setTime(target, false) < 0) pendingSeek = null
    }

    fun seekBy(delta: Long) {
        if (!activity.canPlay || !seekable) return
        seekTo((pendingSeek ?: player.time.coerceAtLeast(0L)) + delta)
    }

    fun load(source: String) {
        if (!activity.canPlay) return
        pendingSeek = null
        ended = false
        failed = false
        buffering = true
        val media = Media(lib, Uri.parse(source))
        try {
            media.setHWDecoderEnabled(!software, false)
            player.setMedia(media)
        } finally {
            media.release()
        }
        player.play()
    }

    fun retryWithSoftware() {
        val source = playbackUrl ?: return
        pendingPosition = position
        software = true
        player.stop()
        load(source)
    }

    fun togglePlayback() {
        if (!activity.canPlay) return
        when {
            player.isPlaying -> player.pause()
            ended || failed -> playbackUrl?.let {
                pendingPosition = if (ended) 0L else position
                load(it)
            }
            else -> player.play()
        }
    }

    fun pipParams(): PictureInPictureParams {
        return PictureInPictureParams.Builder()
            .setAspectRatio(Rational(16, 10))
            .setActions(emptyList())
            .build()
    }

    fun enterPip() {
        if (!supportsPip || activity.isInPictureInPictureMode) return
        if (activity.floating) activity.setFloatingMode(false)
        runCatching { activity.enterPictureInPictureMode(pipParams()) }
    }

    DisposableEffect(player) {
        val pipListener = androidx.core.util.Consumer<androidx.core.app.PictureInPictureModeChangedInfo> {
            inPip = it.isInPictureInPictureMode
        }
        activity.addOnPictureInPictureModeChangedListener(pipListener)
        fun stopSession() {
            player.setEventListener(null)
            proxy?.stop()
            player.stop()
        }
        activity.stopPlayback = ::stopSession
        activity.requestPlayerPip = { if (activity.canPlay && player.isPlaying) enterPip() }
        player.setEventListener { event ->
            when (event.type) {
                MediaPlayer.Event.Playing -> {
                    if (!activity.canPlay) {
                        stopSession()
                        return@setEventListener
                    }
                    playing = true
                    buffering = false
                    if (rate != 1f) player.setRate(rate)
                    if (muted) player.setVolume(0)
                    if (activity.consumePictureInPictureRequest()) enterPip()
                }
                MediaPlayer.Event.Paused, MediaPlayer.Event.Stopped -> playing = false
                MediaPlayer.Event.EndReached -> {
                    ended = true
                    playing = false
                    buffering = false
                    if (loopB != null) restartAt = loopA
                    else if (repeatVideo) restartAt = 0L
                }
                MediaPlayer.Event.TimeChanged -> {
                    val actual = event.timeChanged.coerceAtLeast(0)
                    if (pendingPosition == 0L) position = actual
                    val end = loopB
                    pendingSeek?.let { target ->
                        if ((end == null || actual < end) && kotlin.math.abs(actual - target) <= 1_000L) {
                            pendingSeek = null
                            if (inPip) android.util.Log.d("LibVlcPlayer", "PiP seek reached ${actual}ms (target ${target}ms)")
                        }
                    }
                    val start = loopA
                    if (playing && start != null && end != null && actual >= end && pendingSeek == null) {
                        seekTo(start)
                    }
                }
                MediaPlayer.Event.LengthChanged -> duration = event.lengthChanged.coerceAtLeast(0)
                MediaPlayer.Event.SeekableChanged -> {
                    seekable = player.isSeekable
                    if (seekable && pendingPosition > 0) {
                        player.setTime(pendingPosition, true)
                        pendingPosition = 0
                    }
                }
                MediaPlayer.Event.Buffering -> buffering = event.buffering < 100
                MediaPlayer.Event.EncounteredError -> {
                    playing = false
                    val source = playbackUrl
                    if (!software && source != null) {
                        retryWithSoftware()
                    } else {
                        failed = true
                        buffering = false
                        }
                }
            }
        }
        onDispose {
            activity.requestPlayerPip = null
            activity.stopPlayback = null
            activity.removeOnPictureInPictureModeChangedListener(pipListener)
            stopSession()
            player.detachViews()
            player.release()
            lib.release()
        }
    }

    LaunchedEffect(player) {
        try {
            val source = withContext(Dispatchers.IO) {
                val fastUrl = url.takeIf {
                    val uri = Uri.parse(it)
                    val path = uri.path.orEmpty()
                    uri.query == null && path.startsWith("/webdav/") && '%' !in path
                }
                    ?.toFastMediaUrl()?.takeIf { it != url && isSameNasTargetUrl(it) }
                proxy?.start(url, preferredUrl = fastUrl) ?: url
            }
            if (activity.canPlay) {
                playbackUrl = source
                load(source)
            } else {
                proxy?.stop()
            }
        } catch (e: CancellationException) {
            proxy?.stop()
            throw e
        } catch (e: Exception) {
            buffering = false
            failed = true
        }
    }

    LaunchedEffect(playing, software) {
        if (playing && !software && position < 1_000L) {
            // Some Android codecs report Playing before delivering any frames.
            delay(5_000)
            if (player.isPlaying && !buffering && position < 1_000L && player.time < 1_000L && duration > 0) {
                retryWithSoftware()
            }
        }
    }

    LaunchedEffect(restartAt) {
        val start = restartAt ?: return@LaunchedEffect
        restartAt = null
        val source = playbackUrl ?: return@LaunchedEffect
        if (activity.canPlay && (repeatVideo || loopB != null)) {
            pendingPosition = start
            position = start
            player.stop()
            load(source)
        }
    }

    LaunchedEffect(pendingSeek) {
        val target = pendingSeek ?: return@LaunchedEffect
        delay(4_000)
        if (pendingSeek == target) pendingSeek = null
    }

    LaunchedEffect(playing, inPip, canSeek) {
        if (supportsPip && inPip) runCatching { activity.setPictureInPictureParams(pipParams()) }
    }

    fun showRepeatPanel(view: VideoControlsWebView, hint: String = "") {
        val start = loopA
        val end = loopB
        val aLabel = if (inPip) "A" else start?.let { "Đặt lại A · ${formatLoopTime(it)}" } ?: "Đặt mốc A"
        val bLabel = if (inPip) "B" else end?.let { "Đặt lại B · ${formatLoopTime(it)}" } ?: "Đặt mốc B"
        val items = JSONArray()
            .put(panelItem("repeat-video", if (inPip) "↻" else "Lặp cả video", active = repeatVideo, keepOpen = true))
            .put(panelItem("repeat-a", aLabel, keepOpen = true, disabled = !seekable))
            .put(panelItem("repeat-b", bLabel, active = end != null, keepOpen = true, disabled = !seekable || start == null))
        if (start != null) items.put(panelItem("repeat-clear", if (inPip) "×" else "Xóa mốc A–B", keepOpen = true))
        if (hint.isNotEmpty() && !inPip) items.put(panelItem("", hint, disabled = true))
        view.showPanel("repeat", items)
    }

    val title = remember(url) { Uri.parse(url).lastPathSegment.orEmpty() }
    val floating = activity.floating
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView(
            factory = { VLCVideoLayout(it).also { layout -> player.attachViews(layout, null, true, false) } },
            modifier = Modifier.fillMaxSize()
        )
        if (activity.canPlay) {
            AndroidView(
                factory = ::VideoControlsWebView,
                onReset = null,
                onRelease = { it.dispose() },
                modifier = Modifier.fillMaxSize().then(if (floating) Modifier else Modifier.displayCutoutPadding()),
                update = { view ->
                    view.onDragStart = activity::beginFloatingDrag
                    view.onDrag = activity::moveFloatingBy
                    view.onCommand = { command, value ->
                        if (activity.canPlay) {
                            when (command) {
                                "close" -> onBack()
                                "size" -> activity.setFloatingMode(!activity.floating)
                                "pip" -> enterPip()
                                "toggle" -> togglePlayback()
                                "mute" -> {
                                    if (!muted) {
                                        val actualVolume = player.getVolume()
                                        if (actualVolume > 0) previousVolume = actualVolume
                                    }
                                    if (player.setVolume(if (muted) previousVolume else 0) >= 0) {
                                        muted = !muted
                                    }
                                }
                                "repeat" -> showRepeatPanel(view)
                                "repeat-video" -> {
                                    repeatVideo = !repeatVideo
                                    if (repeatVideo) {
                                        loopA = null
                                        loopB = null
                                    }
                                    showRepeatPanel(view)
                                }
                                "repeat-a" -> {
                                    loopA = player.time.coerceIn(0L, duration)
                                    loopB = null
                                    showRepeatPanel(view)
                                }
                                "repeat-b" -> {
                                    val start = loopA
                                    val end = player.time.coerceIn(0L, duration)
                                    if (start == null || end - start < 1_000L) {
                                        showRepeatPanel(view, "B phải sau A ít nhất 1 giây")
                                    } else {
                                        loopB = end
                                        repeatVideo = false
                                        seekTo(start)
                                        showRepeatPanel(view)
                                    }
                                }
                                "repeat-clear" -> {
                                    loopA = null
                                    loopB = null
                                    showRepeatPanel(view)
                                }
                                "back" -> seekBy(-10_000)
                                "forward" -> seekBy(10_000)
                                "seek" -> seekTo((duration * value.coerceIn(0.0, 1000.0) / 1000.0).toLong())
                                "audio" -> player.setAudioTrack(value.toInt())
                                "subtitle" -> player.setSpuTrack(value.toInt())
                                "rate" -> {
                                    rate = value.coerceIn(.75, 2.0).toFloat()
                                    player.setRate(rate)
                                }
                                "fit" -> {
                                    fill = !fill
                                    player.setVideoScale(
                                        if (fill) MediaPlayer.ScaleType.SURFACE_FIT_SCREEN
                                        else MediaPlayer.ScaleType.SURFACE_BEST_FIT
                                    )
                                }
                                "rotate" -> runCatching {
                                    activity.requestedOrientation = if (landscape) {
                                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                                    } else {
                                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                                    }
                                }
                                "tracks" -> {
                                    val items = JSONArray()
                                    player.audioTracks.orEmpty().forEach { track ->
                                        items.put(panelItem("audio", track.name, track.id, "Âm thanh", track.id == player.audioTrack))
                                    }
                                    player.spuTracks.orEmpty().forEach { track ->
                                        items.put(panelItem("subtitle", track.name, track.id, "Phụ đề", track.id == player.spuTrack))
                                    }
                                    view.showPanel(command, items)
                                }
                                "options" -> {
                                    if (inPip) {
                                        showRepeatPanel(view)
                                    } else {
                                        val items = JSONArray().put(
                                            panelItem("repeat", "Lặp video / A–B", keepOpen = true)
                                        )
                                        listOf(.75f, 1f, 1.25f, 1.5f, 2f).forEach { speed ->
                                            items.put(panelItem("rate", "$speed×", speed, "Tốc độ", speed == rate))
                                        }
                                        items.put(panelItem("fit", if (fill) "Vừa khung hình" else "Lấp đầy khung hình"))
                                        items.put(panelItem("rotate", if (landscape) "Xoay dọc" else "Xoay ngang"))
                                        view.showPanel(command, items)
                                    }
                                }
                            }
                        }
                    }
                    view.showState(JSONObject()
                        .put("title", title)
                        .put("floating", floating)
                        .put("pip", supportsPip)
                        .put("inPip", inPip)
                        .put("playing", playing)
                        .put("muted", muted)
                        .put("loopActive", repeatVideo || loopB != null)
                        .put("buffering", buffering)
                        .put("failed", failed)
                        .put("seekable", canSeek)
                        .put("duration", duration)
                        .put("position", position)
                        .toString())
                }
            )
        }
    }
}

private fun panelItem(
    action: String,
    label: String?,
    value: Number = 0,
    group: String = "",
    active: Boolean = false,
    keepOpen: Boolean = false,
    disabled: Boolean = false
): JSONObject = JSONObject()
    .put("action", action)
    .put("label", label.orEmpty())
    .put("value", value)
    .put("group", group)
    .put("active", active)
    .put("keepOpen", keepOpen)
    .put("disabled", disabled)

private fun formatLoopTime(ms: Long): String {
    val seconds = ms / 1_000
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}

