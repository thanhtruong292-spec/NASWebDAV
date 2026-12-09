@file:Suppress("DEPRECATION")
package com.nas.naswebdav.ui.dialogs

import com.nas.naswebdav.ui.screens.PhosphorIcons

import com.nas.naswebdav.R
import com.nas.naswebdav.*
import androidx.compose.ui.res.stringResource
import com.nas.naswebdav.ui.components.NasModalBottomSheet
import com.nas.naswebdav.ui.components.NasBottomSheetColumn
import com.nas.naswebdav.ui.components.NasBottomSheetHeader
import com.nas.naswebdav.ui.components.NasBottomSheetHandle
import com.nas.naswebdav.ui.components.NasGradientButton
import com.nas.naswebdav.ui.components.NasAlertDialog
import com.nas.naswebdav.ui.components.NasLoadingSpinner
import com.nas.naswebdav.ui.screens.*
import com.nas.naswebdav.ui.screens.WebDavCachedThumbnail
import okhttp3.MediaType.Companion.toMediaTypeOrNull

import android.content.Context
import android.widget.Toast
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.items as lazyItems
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.rotate
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.core.content.edit

// ============ Misc dialogs: folder picker, status, biometric lock, notification, IP/LAN, create/delete (tách từ Dialogs.kt) ============

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FolderPickerDialog(
    startingUrl: String,
    onDismiss: () -> Unit,
    onFolderSelected: (String) -> Unit
) {
    var currentUrl by remember { mutableStateOf(startingUrl) }
    var folderList by remember { mutableStateOf<List<NasFile>>(emptyList()) }
    var isLoading by remember { mutableStateOf(true) }

    LaunchedEffect(currentUrl) {
        isLoading = true
        try {
            val items = WebDavManager.listFiles(currentUrl)
            folderList = items.filter { it.isDirectory }.sortedBy { it.name.lowercase() }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            folderList = emptyList()
        }
        isLoading = false
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Column {
                Text(stringResource(R.string.folder_picker_title), fontWeight = FontWeight.Bold, fontSize = 18.sp)
                val decoded = try { java.net.URLDecoder.decode(currentUrl, "UTF-8") } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { currentUrl }
                val relativePath = decoded.removePrefix(WebDavManager.currentBaseUrl)
                Text(
                    text = if (relativePath.isEmpty()) stringResource(R.string.folder_picker_root) else relativePath,
                    fontSize = 12.sp, color = TextTertiary, maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
        },
        text = {
            Box(modifier = Modifier.fillMaxWidth().heightIn(min = 200.dp, max = 400.dp)) {
                if (isLoading) {
                    NasLoadingSpinner(size = 28.dp, color = AccentCyan, strokeWidth = 3.dp)
                } else {
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        if (currentUrl.trimEnd('/') != WebDavManager.currentBaseUrl.trimEnd('/')) {
                            item {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            val parentUrl = currentUrl.trimEnd('/').substringBeforeLast('/') + "/"
                                            currentUrl = if (parentUrl.length < WebDavManager.currentBaseUrl.length)
                                                WebDavManager.currentBaseUrl else parentUrl
                                        }
                                        .padding(vertical = 12.dp, horizontal = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(PhosphorIcons.ArrowBack, contentDescription = stringResource(R.string.a11y_back), tint = MaterialTheme.colorScheme.primary)
                                    Spacer(Modifier.width(16.dp))
                                    Text(stringResource(R.string.folder_picker_parent), fontWeight = FontWeight.Medium)
                                }
                                HorizontalDivider(color = TextTertiary.copy(alpha = 0.2f))
                            }
                        }

                        if (folderList.isEmpty()) {
                            item {
                                Text(
                                    text = stringResource(R.string.folder_picker_empty),
                                    color = TextTertiary,
                                    modifier = Modifier.padding(16.dp).fillMaxWidth().wrapContentWidth(Alignment.CenterHorizontally)
                                )
                            }
                        } else {
                            lazyItems(folderList) { folder ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { currentUrl = folder.path }
                                        .padding(vertical = 12.dp, horizontal = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(PhosphorIcons.Folder, contentDescription = stringResource(R.string.folder_picker_folder_cd), tint = AccentOrange)
                                    Spacer(Modifier.width(16.dp))
                                    Text(folder.name, fontWeight = FontWeight.Medium)
                                }
                                HorizontalDivider(color = TextTertiary.copy(alpha = 0.2f))
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            NasGradientButton(
                onClick = { onFolderSelected(currentUrl) },
                text = stringResource(R.string.folder_picker_select_here),
                gradientColors = listOf(AccentGreen, AccentGreen.copy(alpha = 0.8f), AccentCyan),
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.action_cancel), color = TextTertiary)
            }
        },
        shape = RoundedCornerShape(16.dp)
    )
}


// ════════════════════════════════════════════════════════════════════════════
// AppStatusDialog + DialogType enum (từ ui.components.AppStatusDialog)
// ════════════════════════════════════════════════════════════════════════════

enum class DialogType { SUCCESS, ERROR, WARNING, CONFIRM }

@Composable
fun AppStatusDialog(type: DialogType, message: String, onConfirm: (() -> Unit)? = null, onDismiss: () -> Unit) {
    if (message.isBlank()) return

    val (icon, color, title) = when (type) {
        DialogType.SUCCESS -> Triple(PhosphorIcons.Check, AccentGreen, stringResource(R.string.dialog_status_success))
        DialogType.ERROR -> Triple(PhosphorIcons.Close, AccentRed, stringResource(R.string.dialog_status_error))
        DialogType.WARNING -> Triple(PhosphorIcons.Warning, AccentOrange, stringResource(R.string.dialog_status_warning))
        DialogType.CONFIRM -> Triple(PhosphorIcons.HelpOutline, AccentBlue, stringResource(R.string.dialog_status_confirm))
    }
    val isDark = isSystemInDarkTheme()
    val dialogBg = if (isDark) DarkElevated else TextPrimary
    val textColor = if (isDark) TextPrimary else TextSecondary
    Dialog(onDismissRequest = onDismiss) {
        Box(modifier = Modifier.fillMaxWidth().background(dialogBg, shape = RoundedCornerShape(14.dp)).border(1.dp, TextPrimary.copy(alpha = 0.3f), RoundedCornerShape(14.dp)).padding(18.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Box(modifier = Modifier.size(56.dp).background(color.copy(0.1f), CircleShape).border(2.dp, color.copy(0.2f), CircleShape), contentAlignment = Alignment.Center) {
                    Icon(imageVector = icon, contentDescription = title, tint = color, modifier = Modifier.size(28.dp))
                }
                Spacer(modifier = Modifier.height(12.dp))
                Text(text = title, fontSize = 20.sp, fontWeight = FontWeight.Bold, color = color)
                Spacer(modifier = Modifier.height(12.dp))
                Text(text = message, fontSize = 16.sp, color = textColor, textAlign = TextAlign.Center)
                Spacer(modifier = Modifier.height(18.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = onDismiss, colors = ButtonDefaults.buttonColors(containerColor = color), shape = RoundedCornerShape(8.dp), modifier = Modifier.weight(1f).height(44.dp)) { Text(stringResource(R.string.dialog_close_button), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp) }
                    if (onConfirm != null) { Button(onClick = onConfirm, colors = ButtonDefaults.buttonColors(containerColor = AccentRed), shape = RoundedCornerShape(8.dp), modifier = Modifier.weight(1f).height(44.dp)) { Text(stringResource(R.string.dialog_confirm_button), color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp) } }
                }
            }
        }
    }
}

// ════════════════════════════════════════════════════════════════════════════
// SharedComponents — BiometricLockScreen + NotificationDialog
// ════════════════════════════════════════════════════════════════════════════

internal class NasBiometricAuthController(
    private val activity: androidx.fragment.app.FragmentActivity,
    private val onAuthenticated: () -> Unit,
    private val onErrorChanged: (String) -> Unit,
    private val onFallbackToLogin: () -> Unit,
) {
    private val executor = androidx.core.content.ContextCompat.getMainExecutor(activity)
    private var failCount = 0
    private var authInFlight = false
    private var activePrompt: androidx.biometric.BiometricPrompt? = null

    fun cancel() {
        activePrompt?.cancelAuthentication()
        activePrompt = null
        authInFlight = false
    }

    fun reset() {
        cancel()
        failCount = 0
        onErrorChanged("")
    }

    fun authenticate() {
        if (authInFlight) return
        authInFlight = true
        try {
            val promptInfo = androidx.biometric.BiometricPrompt.PromptInfo.Builder()
                .setTitle(activity.getString(R.string.biometric_prompt_title))
                .setSubtitle(activity.getString(R.string.biometric_prompt_subtitle))
                .setConfirmationRequired(false)
                .setAllowedAuthenticators(
                    androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG or
                        androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
                ).build()
            val prompt = androidx.biometric.BiometricPrompt(
                activity,
                executor,
                object : androidx.biometric.BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: androidx.biometric.BiometricPrompt.AuthenticationResult) {
                        super.onAuthenticationSucceeded(result)
                        reset()
                        onAuthenticated()
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        super.onAuthenticationError(errorCode, errString)
                        activePrompt = null
                        authInFlight = false
                        if (errorCode == androidx.biometric.BiometricPrompt.ERROR_USER_CANCELED ||
                            errorCode == androidx.biometric.BiometricPrompt.ERROR_NEGATIVE_BUTTON
                        ) {
                            onFallbackToLogin()
                        } else {
                            failCount++
                            onErrorChanged(
                                activity.getString(
                                    R.string.biometric_error_with_count,
                                    errString.toString(),
                                    failCount
                                )
                            )
                            if (failCount >= 3) onFallbackToLogin()
                        }
                    }

                    override fun onAuthenticationFailed() {
                        super.onAuthenticationFailed()
                        failCount++
                        onErrorChanged(activity.getString(R.string.biometric_finger_mismatch, failCount))
                        if (failCount >= 3) {
                            reset()
                            onFallbackToLogin()
                        }
                    }
                }
            )
            activePrompt = prompt
            prompt.authenticate(promptInfo)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            activePrompt = null
            authInFlight = false
            onErrorChanged(
                activity.getString(
                    R.string.biometric_error_with_count,
                    e.message ?: activity.getString(R.string.biometric_open_fingerprint_failed),
                    failCount
                )
            )
        }
    }
}

@Composable
fun BiometricLockScreen(activity: androidx.fragment.app.FragmentActivity, onAuthenticated: () -> Unit, onFallbackToLogin: () -> Unit) {
    val currentOnAuthenticated by rememberUpdatedState(onAuthenticated)
    val currentOnFallbackToLogin by rememberUpdatedState(onFallbackToLogin)
    var authError by remember { mutableStateOf("") }
    val controller = remember(activity) {
        NasBiometricAuthController(
            activity = activity,
            onAuthenticated = { currentOnAuthenticated() },
            onErrorChanged = { authError = it },
            onFallbackToLogin = { currentOnFallbackToLogin() },
        )
    }
    val authenticate = { controller.authenticate() }
    DisposableEffect(controller) {
        onDispose { controller.cancel() }
    }
    var hasStartedAuth by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { if (!hasStartedAuth) { hasStartedAuth = true; authenticate() } }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF080D1A))
            .pointerInput(Unit) { detectTapGestures { authenticate() } },
        contentAlignment = Alignment.Center
    ) {
        Card(
            colors = CardDefaults.cardColors(containerColor = Color(0xFF10192B)),
            shape = RoundedCornerShape(22.dp),
            border = BorderStroke(1.dp, Color(0xFF22D3EE).copy(alpha = 0.25f)),
            modifier = Modifier
                .padding(horizontal = 28.dp)
                .widthIn(max = 360.dp)
        ) {
            Column(
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 28.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Box(
                    modifier = Modifier
                        .size(88.dp)
                        .clip(CircleShape)
                        .background(
                            Brush.radialGradient(
                                listOf(Color(0xFF22D3EE).copy(alpha = 0.22f), Color(0xFF0E7490).copy(alpha = 0.06f))
                            )
                        )
                        .border(1.dp, Color(0xFF22D3EE).copy(alpha = 0.35f), CircleShape)
                        .clickable(onClick = authenticate),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        PhosphorIcons.Fingerprint,
                        contentDescription = stringResource(R.string.biometric_finger_cd),
                        modifier = Modifier.size(48.dp),
                        tint = AccentCyan
                    )
                }
                Spacer(Modifier.height(16.dp))
                Text(
                    "KHÓA BẢO MẬT NAS",
                    color = TextPrimary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 0.8.sp
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    "Chạm biểu tượng vân tay để xác thực phiên làm việc",
                    color = TextTertiary,
                    fontSize = 12.5.sp,
                    textAlign = TextAlign.Center
                )
                if (authError.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp))
                    Text(authError, color = AccentRed, fontSize = 12.5.sp, textAlign = TextAlign.Center)
                }
                Spacer(Modifier.height(16.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedButton(
                        onClick = onFallbackToLogin,
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, TextTertiary.copy(alpha = 0.3f))
                    ) {
                        Text("Đăng nhập lại", color = TextSecondary, fontSize = 12.5.sp)
                    }
                    Button(
                        onClick = authenticate,
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF0891B2))
                    ) {
                        Text("Mở khóa", color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@Composable
fun NotificationDialog(title: String, message: String, icon: ImageVector, iconColor: Color, onDismiss: () -> Unit) {
    LaunchedEffect(key1 = title, key2 = message) { kotlinx.coroutines.delay(3000); onDismiss() }
    val type = when {
        title.contains("Lỗi", true) || title.contains("Thất bại", true) -> DialogType.ERROR
        title.contains("Cảnh báo", true) -> DialogType.WARNING
        else -> DialogType.SUCCESS
    }
    AppStatusDialog(
        type = type,
        message = message,
        onDismiss = onDismiss
    )
}

// ════════════════════════════════════════════════════════════════════════════
// IpApprovalDialog — Cảnh báo bảo mật IP lạ
// ════════════════════════════════════════════════════════════════════════════

@Composable
fun IpApprovalDialog(onDismiss: () -> Unit) {
    val deviceVM = LocalDeviceManagementVM.current
    val ip = deviceVM.pendingIpAddress; val message = deviceVM.approvalMessage; val countryCode = deviceVM.pendingCountryCode
    // CC-005 P1: tự đóng sau 60s nếu không duyệt (countdown hiển thị trong text).
    val deadlineMs = deviceVM.approvalDeadlineMs
    var secondsLeft by remember(deadlineMs) {
        mutableStateOf(((deadlineMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(0L).toInt())
    }
    LaunchedEffect(deadlineMs) {
        if (deadlineMs <= 0L) return@LaunchedEffect
        while (System.currentTimeMillis() < deadlineMs) {
            delay(1000L)
            secondsLeft = ((deadlineMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(0L).toInt()
        }
        deviceVM.dismissIpApproval()
        onDismiss()
    }
    // Pending list — hiển thị số IP đang chờ nếu >1.
    val pendingCount = deviceVM.pendingApprovals.size
    val infiniteTransition = rememberInfiniteTransition(label = "shield_pulse")
    val pulseScale by infiniteTransition.animateFloat(1f, 1.15f, infiniteRepeatable(tween(800, easing = EaseInOut), RepeatMode.Reverse), label = "pulse")
    val pulseAlpha by infiniteTransition.animateFloat(0.7f, 1f, infiniteRepeatable(tween(800, easing = EaseInOut), RepeatMode.Reverse), label = "alpha")
    val isLocal = ip.startsWith("192.168.") || ip.startsWith("10.") || ip.startsWith("172.")
    val riskColor = if (isLocal) AccentOrange else AccentRed
    val riskLabel = if (isLocal) "Mạng nội bộ" else "IP ngoài ($countryCode)"
    AlertDialog(onDismissRequest = {}, containerColor = DarkElevated, shape = RoundedCornerShape(24.dp),
        title = {
            Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(modifier = Modifier.size(64.dp).scale(pulseScale).clip(CircleShape).background(Brush.radialGradient(listOf(riskColor.copy(alpha = pulseAlpha * 0.3f), riskColor.copy(alpha = 0.05f)))), contentAlignment = Alignment.Center) {
                    Icon(PhosphorIcons.Shield, null, tint = riskColor.copy(alpha = pulseAlpha), modifier = Modifier.size(28.dp))
                }
                Spacer(Modifier.height(12.dp))
                Text("CẢNH BÁO BẢO MẬT", fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, color = riskColor, textAlign = TextAlign.Center)
                Spacer(Modifier.height(4.dp))
                Text("Phát hiện thiết bị lạ kết nối", fontSize = 13.sp, color = TextTertiary, textAlign = TextAlign.Center)
                // CC-005 P1: countdown 60s + pending list.
                if (deadlineMs > 0L) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Tự đóng sau ${secondsLeft}s" + if (pendingCount > 1) " • còn $pendingCount IP chờ" else "",
                        fontSize = 12.sp, color = TextTertiary, textAlign = TextAlign.Center
                    )
                }
            }
        },
        text = {
            Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                Card(colors = CardDefaults.cardColors(containerColor = DarkCard), shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("ĐỊA CHỈ IP", fontSize = 12.sp, color = TextTertiary, fontWeight = FontWeight.Bold, letterSpacing = 1.5.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(ip.ifEmpty { "Không xác định" }, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = TextPrimary, textAlign = TextAlign.Center)
                        Spacer(Modifier.height(8.dp))
                        Surface(color = riskColor.copy(alpha = 0.15f), shape = RoundedCornerShape(50)) { Text(riskLabel, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp), fontSize = 12.sp, fontWeight = FontWeight.Bold, color = riskColor) }
                    }
                }
                Spacer(Modifier.height(12.dp))
                if (message.isNotBlank()) { Text(message, fontSize = 13.sp, color = TextSecondary, textAlign = TextAlign.Center, lineHeight = 18.sp); Spacer(Modifier.height(12.dp)) }
                Card(colors = CardDefaults.cardColors(containerColor = DarkElevated.copy(alpha = 0.5f)), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) { Icon(PhosphorIcons.CheckCircle, null, tint = AccentGreen, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(8.dp)); Text("Cho phép: Thêm vào whitelist, cho truy cập NAS", fontSize = 12.sp, color = TextSecondary) }
                        Spacer(Modifier.height(6.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) { Icon(PhosphorIcons.Block, null, tint = AccentRed, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(8.dp)); Text("Chặn thiết bị theo MAC bằng iptables", fontSize = 12.sp, color = TextSecondary) }
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { deviceVM.approveDeviceIp(ip) }, colors = ButtonDefaults.buttonColors(containerColor = Color.Transparent), contentPadding = PaddingValues(),
                modifier = Modifier.background(Brush.linearGradient(listOf(AccentCyan, AccentCyan, AccentGreen)), RoundedCornerShape(24.dp))) {
                Row(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) { Icon(PhosphorIcons.CheckCircle, null, tint = TextPrimary, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Cho phép", color = TextPrimary, fontWeight = FontWeight.Bold) }
            }
        },
        dismissButton = {
            Button(onClick = { deviceVM.denyDeviceIp(ip) }, colors = ButtonDefaults.buttonColors(containerColor = Color.Transparent), contentPadding = PaddingValues(),
                modifier = Modifier.background(Brush.linearGradient(listOf(AccentRed, AccentRed)), RoundedCornerShape(24.dp))) {
                    Row(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) { Icon(PhosphorIcons.Block, null, tint = TextPrimary, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(6.dp)); Text("Chặn thiết bị", color = TextPrimary, fontWeight = FontWeight.Bold) }
            }
        }
    )
}

// ════════════════════════════════════════════════════════════════════════════
// LanWhitelistDialog — Quản lý danh sách IP/MAC/Subnet được truy cập nội bộ
// ════════════════════════════════════════════════════════════════════════════

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun LanWhitelistDialog(
    onDismiss: () -> Unit
) {
    val deviceVM = LocalDeviceManagementVM.current
    val ipList = deviceVM.lanWhitelistIps
    val subnetList = deviceVM.lanWhitelistSubnets
    val isLoading = deviceVM.lanWhitelistLoading
    val errorMessage = deviceVM.lanWhitelistError
    val statusMessage = deviceVM.lanWhitelistStatus

    var newEntry by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { deviceVM.loadLanWhitelist() }

    NasModalBottomSheet(
        onDismissRequest = onDismiss,
    ) {
        NasBottomSheetColumn {
            NasBottomSheetHeader(
                title = "Danh sách cho phép LAN",
                subtitle = "IP, MAC hoặc subnet được phép truy cập",
                icon = PhosphorIcons.Wifi,
                iconTint = AccentGreen,
            )

            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                com.nas.naswebdav.ui.components.CompactTextField(
                    value = newEntry,
                    onValueChange = { newEntry = it },
                    placeholder = "IP MAC hoặc subnet (IP MAC)",
                    accentColor = AccentGreen,
                    shape = RoundedCornerShape(12.dp),
                    textStyle = androidx.compose.ui.text.TextStyle(fontSize = 13.sp),
                    modifier = Modifier.weight(1f)
                )
                Spacer(Modifier.width(8.dp))
                IconButton(
                    onClick = {
                        if (newEntry.isNotBlank()) {
                            val parts = newEntry.trim().split(Regex("\\s+"))
                            if (parts.size == 2 && !parts[0].contains("/")) {
                                deviceVM.addLanWhitelistDevice(parts[0], parts[1])
                            } else {
                                deviceVM.addLanWhitelistEntry(newEntry.trim())
                            }
                            newEntry = ""
                        }
                    },
                    modifier = Modifier.size(40.dp).background(AccentGreen.copy(alpha = 0.15f), RoundedCornerShape(12.dp))
                ) { Icon(PhosphorIcons.Add, "Thêm dải IP", tint = AccentGreen, modifier = Modifier.size(18.dp)) }
            }

            if (statusMessage.isNotBlank()) {
                Spacer(Modifier.height(8.dp))
                Text(statusMessage, fontSize = 12.sp, color = if (statusMessage.startsWith("Đã thêm") || statusMessage.startsWith("Đã xóa")) AccentGreen else if (statusMessage.startsWith("Lỗi")) AccentRed else TextTertiary)
            }

            Spacer(Modifier.height(16.dp))

            if (isLoading) {
                Box(Modifier.fillMaxWidth().padding(20.dp), contentAlignment = Alignment.Center) {
                    NasLoadingSpinner(size = 28.dp, color = AccentGreen, strokeWidth = 3.dp)
                }
            } else if (errorMessage.isNotBlank()) {
                Text(errorMessage, color = AccentRed, fontSize = 13.sp, modifier = Modifier.padding(8.dp))
            } else if (subnetList.isEmpty() && ipList.isEmpty()) {
                Box(Modifier.fillMaxWidth().weight(1f, fill = false), contentAlignment = Alignment.Center) {
                    Text("Chưa có IP/subnet nào. Thêm để cho phép truy cập LAN.", color = TextTertiary, fontSize = 13.sp, modifier = Modifier.padding(16.dp))
                }
            } else {
                Column(modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    if (subnetList.isNotEmpty()) {
                        Text("SUBNET", fontSize = 12.sp, color = TextTertiary, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
                        Spacer(Modifier.height(4.dp))
                        subnetList.forEach { subnet ->
                            key("subnet-$subnet") {
                                com.nas.naswebdav.ui.components.SwipeDeleteRow(
                                    onDelete = { deviceVM.removeLanWhitelistEntry(subnet, true) },
                                    shape = RoundedCornerShape(6.dp),
                                    backgroundPaddingHorizontal = 8.dp,
                                    iconSize = 18.dp
                                ) {
                                    Row(Modifier.fillMaxWidth().background(DarkSurface, RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                                        Icon(PhosphorIcons.Hub, null, tint = AccentGreen, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text(subnet, color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                                    }
                                }
                                Spacer(Modifier.height(3.dp))
                            }
                        }
                    }
                    if (ipList.isNotEmpty()) {
                        if (subnetList.isNotEmpty()) Spacer(Modifier.height(12.dp))
                        Text("IP", fontSize = 12.sp, color = TextTertiary, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
                        Spacer(Modifier.height(4.dp))
                        ipList.forEach { ip ->
                            key("ip-$ip") {
                                com.nas.naswebdav.ui.components.SwipeDeleteRow(
                                    onDelete = { deviceVM.removeLanWhitelistEntry(ip, false) },
                                    shape = RoundedCornerShape(6.dp),
                                    backgroundPaddingHorizontal = 8.dp,
                                    iconSize = 18.dp
                                ) {
                                    Row(Modifier.fillMaxWidth().background(DarkSurface, RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                                        Icon(PhosphorIcons.Computer, null, tint = AccentCyan, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text(ip + (deviceVM.lanWhitelistDevices[ip]?.let { " · $it" } ?: ""), color = TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                                    }
                                }
                                Spacer(Modifier.height(3.dp))
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            Button(
                onClick = onDismiss,
                modifier = Modifier.fillMaxWidth().height(48.dp),
                colors = ButtonDefaults.buttonColors(containerColor = DarkElevated),
                shape = RoundedCornerShape(12.dp)
            ) {
                Text("ĐÓNG", color = AccentGreen, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}

// (Đã xoá SmartSyncDialog theo yêu cầu)
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrganizeLegacyDialog(onDismiss: () -> Unit) {
    val smartVM = LocalSmartToolsVM.current
    val isRunning = smartVM.organizingLegacyRunning
    val sheetState = rememberModalBottomSheetState(
        skipPartiallyExpanded = true,
        confirmValueChange = { target -> !isRunning || target != SheetValue.Hidden },
    )
    NasModalBottomSheet(
        onDismissRequest = { if (!isRunning) onDismiss() },
        sheetState = sheetState,
    ) {
        NasBottomSheetColumn {
            NasBottomSheetHeader(
                title = "Phân loại video cũ",
                subtitle = "Quét và chuyển định dạng video trên NAS",
                icon = PhosphorIcons.VideoLibrary,
                iconTint = MaterialTheme.colorScheme.primary,
            )
            when {
                isRunning -> {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                        color = AccentCyan,
                        trackColor = Color.Transparent,
                    )
                    Text("Đang ra lệnh cho NAS dọn dẹp nội bộ...", color = MaterialTheme.colorScheme.onSurface)
                }
                smartVM.organizingLegacyResult != null -> {
                    Text(smartVM.organizingLegacyResult!!, color = MaterialTheme.colorScheme.onSurface)
                }
                else -> {
                    Text(
                        "Bạn có chắc chắn muốn NAS quét và di chuyển toàn bộ video không phải MP4 (như mpg, flv, mkv, avi...) vào thư mục 'Other Video' không? Thao tác này được xử lý trực tiếp trên NAS.",
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when {
                    isRunning -> NasLoadingSpinner(size = 24.dp, color = AccentCyan, strokeWidth = 2.dp)
                    smartVM.organizingLegacyResult != null -> TextButton(onClick = { smartVM.resetOrganizingLegacy(); onDismiss() }) {
                        Text("Đóng", color = MaterialTheme.colorScheme.primary)
                    }
                    else -> {
                        TextButton(onClick = onDismiss) { Text("Hủy", color = MaterialTheme.colorScheme.outline) }
                        Spacer(Modifier.width(8.dp))
                        Button(onClick = { smartVM.organizeLegacyVideos() }) { Text("Chạy NAS") }
                    }
                }
            }
        }
    }
}

// ====================================================================
// DIALOG TẠO THƯ MỤC MỚI
// ====================================================================
@Composable
fun CreateFolderDialog(
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var folderName by remember { mutableStateOf("") }
    NasAlertDialog(
        onDismissRequest = onDismiss,
        title = "Thư mục mới",
        content = {
            com.nas.naswebdav.ui.components.CompactTextField(
                value = folderName,
                onValueChange = { folderName = it },
                placeholder = "Nhập tên thư mục",
                modifier = Modifier.fillMaxWidth()
            )
        },
        confirmText = "Tạo",
        dismissText = "Hủy",
        onConfirm = { onConfirm(folderName) },
    )
}

// ====================================================================
// DIALOG XÓA NHIỀU TỆP CÙNG LÚC
// ====================================================================
@Composable
fun MultiDeleteDialog(
    selectedCount: Int,
    isTrash: Boolean,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit
) {
    AppStatusDialog(
        type = DialogType.WARNING,
        message = if (isTrash) "Bạn có chắc chắn muốn xóa vĩnh viễn $selectedCount tệp này không? Hành động này không thể hoàn tác." else "Bạn có chắc chắn muốn đưa $selectedCount tệp này vào Thùng rác?",
        onConfirm = onConfirm,
        onDismiss = onDismiss
    )
}


// ============ Quy tắc cảnh báo (Rules engine #6) ============
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RulesSettingsDialog(onDismiss: () -> Unit) {
    var enabled by remember { mutableStateOf(true) }
    var pause by remember { mutableStateOf(false) }
    var disk by remember { mutableStateOf("90") }
    var cpuTemp by remember { mutableStateOf("80") }
    var hddTemp by remember { mutableStateOf("55") }
    var ram by remember { mutableStateOf("96") }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        val rules = com.nas.naswebdav.utils.PreferencesRepository
            .get(NasApplication.instance.applicationContext).getAlertRules()
        enabled = rules.enabled
        pause = rules.pauseOnDiskLow
        disk = rules.ramThreshold.toString()
        cpuTemp = rules.cpuThreshold.toString()
        loading = false
    }
    val numKb = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number)

    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    NasModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        NasBottomSheetColumn {
            NasBottomSheetHeader(
                title = "Quy tắc cảnh báo",
                subtitle = "Ngưỡng giám sát hệ thống NAS",
                icon = PhosphorIcons.Tune,
                iconTint = AccentOrange,
            )
            Text("NAS tự kiểm tra mỗi 60s và cảnh báo (Telegram + nhật ký) khi vượt ngưỡng.",
                fontSize = 12.sp, color = TextTertiary, lineHeight = 17.sp)
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Bật quy tắc", fontSize = 14.sp, color = TextPrimary, modifier = Modifier.weight(1f))
                Switch(checked = enabled, onCheckedChange = { enabled = it }, enabled = !loading && !busy)
            }
            Spacer(Modifier.height(4.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Ổ đầy → tạm dừng ghi mới", fontSize = 14.sp, color = TextPrimary)
                    Text("Bản đang ghi vẫn tiếp tục", fontSize = 12.sp, color = TextTertiary)
                }
                Switch(checked = pause, onCheckedChange = { pause = it }, enabled = !loading && !busy)
            }
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(value = disk, onValueChange = { disk = it.filter(Char::isDigit) },
                label = { Text("Ngưỡng ổ cứng (%)") }, singleLine = true, keyboardOptions = numKb, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(value = cpuTemp, onValueChange = { cpuTemp = it.filter(Char::isDigit) },
                label = { Text("Ngưỡng nhiệt CPU (°C)") }, singleLine = true, keyboardOptions = numKb, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(value = hddTemp, onValueChange = { hddTemp = it.filter(Char::isDigit) },
                label = { Text("Ngưỡng nhiệt HDD (°C)") }, singleLine = true, keyboardOptions = numKb, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(value = ram, onValueChange = { ram = it.filter(Char::isDigit) },
                label = { Text("Ngưỡng RAM (%)") }, singleLine = true, keyboardOptions = numKb, modifier = Modifier.fillMaxWidth())
            if (msg.isNotBlank()) {
                Spacer(Modifier.height(8.dp))
                Text(msg, fontSize = 12.sp, color = if (msg.startsWith("Đã lưu")) AccentGreen else AccentOrange)
            }
            Spacer(Modifier.height(14.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel), color = TextTertiary) }
                Spacer(Modifier.width(8.dp))
                Button(enabled = !loading && !busy, onClick = {
                    busy = true; msg = "Đang lưu..."
                    com.nas.naswebdav.utils.PreferencesRepository
                        .get(NasApplication.instance.applicationContext)
                        .setAlertRules(
                            com.nas.naswebdav.utils.PreferencesRepository.AlertRules(
                                enabled = enabled,
                                pauseOnDiskLow = pause,
                                cpuThreshold = cpuTemp.toIntOrNull() ?: 90,
                                ramThreshold = ram.toIntOrNull() ?: 85
                            )
                        )
                    busy = false; msg = "Đã lưu quy tắc cảnh báo"
                    onDismiss()
                }) { Text("Lưu") }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}


// ====================================================================
// REMOTE CRASH REPORTING — Sentry self-hosted opt-in (hiển thị trong SystemLogDialog)
// ====================================================================
@Composable
fun CrashReportingSection() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val dsnNeedMsg = stringResource(R.string.crash_dsn_need)
    val dsnSavedMsg = stringResource(R.string.crash_dsn_saved)
    var enabled by androidx.compose.runtime.remember {
        androidx.compose.runtime.mutableStateOf(
            com.nas.naswebdav.utils.CrashReporter.isEnabled(context)
        )
    }
    var dsn by androidx.compose.runtime.remember {
        androidx.compose.runtime.mutableStateOf(
            com.nas.naswebdav.utils.CrashReporter.getDsn(context)
        )
    }
    var expanded by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }

    androidx.compose.material3.Card(
        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = DarkCard),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(8.dp),
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.weight(1f)) {
                    Text(
                        stringResource(R.string.crash_remote_title),
                        fontSize = 13.sp, fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Text(
                        stringResource(R.string.crash_remote_desc),
                        fontSize = 12.sp, color = MaterialTheme.colorScheme.outline
                    )
                }
                androidx.compose.material3.Switch(
                    checked = enabled,
                    onCheckedChange = { want ->
                        if (want && dsn.isBlank()) {
                            Toast.makeText(context, dsnNeedMsg, Toast.LENGTH_SHORT).show()
                            expanded = true
                        } else {
                            com.nas.naswebdav.utils.CrashReporter.setEnabled(context, want, dsn)
                            enabled = want
                            Toast.makeText(context, dsnSavedMsg, Toast.LENGTH_SHORT).show()
                        }
                    }
                )
            }
            if (enabled || expanded) {
                var dsnVisible by remember { mutableStateOf(false) }
                Spacer(Modifier.height(6.dp))
                androidx.compose.material3.OutlinedTextField(
                    value = dsn,
                    onValueChange = { dsn = it.trim() },
                    label = { Text(stringResource(R.string.crash_dsn_label), fontSize = 12.sp) },
                    placeholder = { Text(stringResource(R.string.crash_dsn_hint), fontSize = 12.sp) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    visualTransformation = if (dsnVisible) androidx.compose.ui.text.input.VisualTransformation.None else androidx.compose.ui.text.input.PasswordVisualTransformation(),
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                        keyboardType = androidx.compose.ui.text.input.KeyboardType.Password,
                        autoCorrect = false
                    ),
                    trailingIcon = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton(
                                onClick = { dsnVisible = !dsnVisible },
                                modifier = Modifier.minimumInteractiveComponentSize()
                            ) {
                                Icon(
                                    if (dsnVisible) PhosphorIcons.VisibilityOff else PhosphorIcons.Visibility,
                                    contentDescription = if (dsnVisible) "Ẩn DSN" else "Hiện DSN",
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                            TextButton(onClick = {
                                com.nas.naswebdav.utils.CrashReporter.setEnabled(context, enabled, dsn)
                                Toast.makeText(context, dsnSavedMsg, Toast.LENGTH_SHORT).show()
                            }) { Text(stringResource(R.string.action_save), fontSize = 12.sp) }
                        }
                    }
                )
            }
        }
    }
}
