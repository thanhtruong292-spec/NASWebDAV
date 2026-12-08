package com.nas.naswebdav

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import com.nas.naswebdav.ui.dialogs.DialogType

/**
 * GlobalUiViewModel — Phase 7d.3
 *
 * Thin VM holding shared UI dialog state that was previously on WebDavViewModel.
 * Used by ~12 UI files for showing common dialog/toast messages.
 *
 * Properties:
 *   - showCommonDialog: whether the dialog is visible
 *   - commonDialogType: SUCCESS / ERROR / WARNING
 *   - commonDialogMessage: the message content
 */
class GlobalUiViewModel @JvmOverloads constructor(
    registerActive: Boolean = true
) : ViewModel() {

    init {
        if (registerActive) {
            activeInstance = this
        }
    }

    companion object {
        @Volatile
        var activeInstance: GlobalUiViewModel? = null
            private set

        fun emitToast(message: String) {
            activeInstance?.postToast(message)
        }
    }

    data class ToastMessage(
        val id: Long,
        val message: String,
        val undoLabel: String? = null,
        val undo: (() -> Unit)? = null,
        val undone: Boolean = false,
    )

    private val nextToastId = java.util.concurrent.atomic.AtomicLong(0L)

    var html5ToastSinkActive by mutableStateOf(false)
        internal set

    var activeHtmlTab by mutableStateOf("dashboard")
        internal set

    var biometricLockVisible by mutableStateOf(false)
        internal set

    var biometricLockError by mutableStateOf("")
        internal set

    var onBiometricUnlockRequest by mutableStateOf<(() -> Unit)?>(null)
        internal set

    var onBiometricFallbackRequest by mutableStateOf<(() -> Unit)?>(null)
        internal set

    var toastMessages by mutableStateOf<List<ToastMessage>>(emptyList())
        private set

    fun postToast(message: String, undoLabel: String? = null, undo: (() -> Unit)? = null) {
        if (message.isBlank()) return
        val item = ToastMessage(
            id = nextToastId.incrementAndGet(),
            message = message,
            undoLabel = undoLabel?.takeIf { undo != null },
            undo = undo,
        )
        toastMessages = (toastMessages + item).takeLast(3)
    }

    fun dismissToast(id: Long) {
        toastMessages = toastMessages.filterNot { it.id == id }
    }

    fun undoToast(id: Long) {
        val item = toastMessages.firstOrNull { it.id == id } ?: return
        if (item.undone) return
        val action = item.undo ?: return
        toastMessages = toastMessages.map {
            if (it.id == id) it.copy(undo = null, undone = true) else it
        }
        runCatching(action).onFailure { err ->
            toastMessages = toastMessages.map {
                if (it.id == id) it.copy(undo = action, undone = false) else it
            }
            throw err
        }
    }

    var showCommonDialog by mutableStateOf(false)
        private set

    var commonDialogType by mutableStateOf(DialogType.SUCCESS)
        private set

    var commonDialogMessage by mutableStateOf("")
        private set

    fun show(type: DialogType, message: String) {
        commonDialogType = type
        commonDialogMessage = message
        showCommonDialog = true
    }

    fun dismiss() {
        showCommonDialog = false
        commonDialogMessage = ""
    }

    // CC-005 P1: Snackbar consume-once — thay Toast rời rạc. post() tăng
    // snackbarNonce để UI LaunchedEffect(nonce) show 1 lần rồi consume.
    // Dùng GlobalUiVM đã có (single dialog host ở MainActivity) — không tạo
    // SnackbarHostState thứ hai.
    var snackbarNonce by mutableStateOf(0L)
        private set

    var snackbarMessage by mutableStateOf("")
        private set

    var snackbarActionLabel by mutableStateOf<String?>(null)
        private set

    fun postSnackbar(message: String, actionLabel: String? = null) {
        if (message.isBlank()) return
        snackbarMessage = message
        snackbarActionLabel = actionLabel
        snackbarNonce = System.currentTimeMillis()
    }

    fun consumeSnackbar() {
        snackbarNonce = 0L
        snackbarMessage = ""
        snackbarActionLabel = null
    }
}
