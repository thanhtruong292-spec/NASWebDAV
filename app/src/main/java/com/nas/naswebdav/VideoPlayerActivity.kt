package com.nas.naswebdav

import android.app.PictureInPictureUiState
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.view.Gravity
import android.view.WindowManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.nas.naswebdav.browser.FileBrowserViewModel
import com.nas.naswebdav.ui.dialogs.AppStatusDialog
import com.nas.naswebdav.ui.screens.NasTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.ExperimentalMaterial3Api
import com.nas.naswebdav.ui.screens.LibVlcPlayerScreen
import android.util.Rational
import androidx.lifecycle.Lifecycle
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

class VideoPlayerActivity : ComponentActivity() {

    companion object {
        private var owner: VideoPlayerActivity? = null

        internal fun open(context: Context, url: String, positionMs: Long = 0, pip: Boolean = false) {
            context.startActivity(Intent(context, VideoPlayerActivity::class.java)
                .putExtra("url", url)
                .putExtra("positionMs", positionMs.coerceAtLeast(0L))
                .putExtra("pictureInPicture", pip))
        }
    }

    internal var floating by mutableStateOf(false)
        private set
    private var floatingX: Int? = null
    private var floatingY: Int? = null
    private var dragOriginX = 0
    private var dragOriginY = 0

    internal fun setFloatingMode(enabled: Boolean) {
        if (!canPlay || isInPictureInPictureMode || floating == enabled) return
        floating = enabled
        applyPlayerWindow()
    }

    internal fun beginFloatingDrag() {
        dragOriginX = floatingX ?: return
        dragOriginY = floatingY ?: return
    }

    internal fun moveFloatingBy(x: Double, y: Double) {
        if (!floating || !canPlay || isInPictureInPictureMode) return
        val density = resources.displayMetrics.density
        floatingX = dragOriginX + (x.coerceIn(-10_000.0, 10_000.0) * density).roundToInt()
        floatingY = dragOriginY + (y.coerceIn(-10_000.0, 10_000.0) * density).roundToInt()
        applyPlayerWindow()
    }

    private fun applyPlayerWindow() {
        if (isInPictureInPictureMode) return
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        val params = window.attributes
        if (floating) {
            controller.show(WindowInsetsCompat.Type.systemBars())
            val density = resources.displayMetrics.density
            val configuration = resources.configuration
            val availableWidth = (configuration.screenWidthDp * density).roundToInt().coerceAtLeast(1)
            val availableHeight = (configuration.screenHeightDp * density).roundToInt().coerceAtLeast(1)
            val margin = (12 * density).roundToInt()
            params.width = (288 * density).roundToInt().coerceAtMost((availableWidth - margin * 2).coerceAtLeast(1))
            params.height = (params.width * 0.78f).roundToInt().coerceAtMost((availableHeight - margin * 2).coerceAtLeast(1))
            val maxX = (availableWidth - params.width - margin).coerceAtLeast(0)
            val maxY = (availableHeight - params.height - margin).coerceAtLeast(0)
            val x = (floatingX ?: maxX).coerceIn(0, maxX)
            val y = (floatingY ?: maxY).coerceIn(0, maxY)
            floatingX = x
            floatingY = y
            params.gravity = Gravity.TOP or Gravity.LEFT
            params.x = x
            params.y = y
            params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
        } else {
            params.width = WindowManager.LayoutParams.MATCH_PARENT
            params.height = WindowManager.LayoutParams.MATCH_PARENT
            params.gravity = Gravity.CENTER
            params.x = 0
            params.y = 0
            params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL.inv()
            controller.systemBarsBehavior = androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        }
        window.attributes = params
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (floating && !isInPictureInPictureMode) applyPlayerWindow()
    }

    internal var stopPlayback: (() -> Unit)? = null
    internal val canPlay: Boolean
        get() = owner === this && !isFinishing && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    private fun endPlayback() {
        if (owner === this) owner = null
        val stop = stopPlayback
        stopPlayback = null
        stop?.invoke()
    }

    override fun finish() {
        endPlayback()
        super.finish()
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) finish()
    }

    override fun onDestroy() {
        endPlayback()
        super.onDestroy()
    }


    var videoAspectRatio = Rational(16, 9)
    var isPlayingVideo = false
    internal var requestPlayerPip: (() -> Unit)? = null
    private var pendingPictureInPicture = false
    private val fileBrowser by viewModels<FileBrowserViewModel> {
        viewModelFactory {
            initializer { FileBrowserViewModel(WebDavRepository(WebDavManager, NasApplication.instance.database)) }
        }
    }
    private val globalUi by viewModels<GlobalUiViewModel> {
        viewModelFactory { initializer { GlobalUiViewModel(registerActive = false) } }
    }

    internal fun consumePictureInPictureRequest(): Boolean {
        val requested = pendingPictureInPicture
        pendingPictureInPicture = false
        return requested
    }

    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent.getStringExtra("url") ?: return finish()
        owner?.finish()
        owner = this
        pendingPictureInPicture = savedInstanceState == null && intent.getBooleanExtra("pictureInPicture", false)

        // FIX B2: Đọc credentials từ SecurePrefsHelper thay vì Intent extras.
        // Intent extras có thể bị logcat ghi lại hoặc bị app thứ ba đọc qua ActivityManager.
        // URL vẫn nhận qua Intent vì nó không chứa thông tin xác thực nhạy cảm.
        val authData = SecurePrefsHelper.readEncrypted(this)
        val user: String
        val pass: String
        if (authData is SecurePrefsHelper.AuthData.Valid) {
            user = String(authData.user)
            pass = String(authData.pass)
            authData.clear()
        } else {
            user = ""
            pass = ""
        }

        applyPlayerWindow()
        addOnPictureInPictureModeChangedListener { info ->
            if (!info.isInPictureInPictureMode) window.decorView.post { applyPlayerWindow() }
        }

        setContent {
            NasTheme {
                // FIX A1b: Xóa LocalRippleTheme deprecated (Material 3 không còn hỗ trợ).
                // NoRippleIndication vẫn giữ để tắt ripple effect toàn bộ VideoPlayer.
                CompositionLocalProvider(
                    androidx.compose.foundation.LocalIndication provides com.nas.naswebdav.ui.theme.NoRippleIndication,
                    LocalFileBrowserVM provides fileBrowser,
                    LocalGlobalUiVM provides globalUi
                ) {
                    Surface {
                        LibVlcPlayerScreen(
                            activity = this@VideoPlayerActivity,
                            url = url,
                            user = user,
                            pass = pass,
                            initialPositionMs = intent.getLongExtra("positionMs", 0L),
                            onBack = { finish() }
                        )
                        if (globalUi.showCommonDialog) {
                            AppStatusDialog(
                                type = globalUi.commonDialogType,
                                message = globalUi.commonDialogMessage,
                                onDismiss = globalUi::dismiss
                            )
                        }
                    }
                }
            }
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.S)
    override fun onPictureInPictureUiStateChanged(pipState: PictureInPictureUiState) {
        super.onPictureInPictureUiStateChanged(pipState)
        if (pipState.isStashed) finish()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        requestPlayerPip?.invoke()
    }
}
