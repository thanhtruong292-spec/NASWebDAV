package com.nas.naswebdav.ui.navigation

import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import com.nas.naswebdav.DomainViewModelProvider
import com.nas.naswebdav.WebDavManager
import com.nas.naswebdav.buildWebDavTrashTargetUrl
import com.nas.naswebdav.ui.components.BOTTOM_NAV_ROUTES
import com.nas.naswebdav.ui.components.NasNavigationBar
import com.nas.naswebdav.ui.components.NasTab
import com.nas.naswebdav.ui.screens.*
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch

/**
 * Centralized navigation graph — single source of truth for all routes.
 *
 * Routes:
 *   login              → LoginScreen (no bottom nav)
 *   dashboard          → MainMenuScreen (bottom nav)
 *   apps               → AppsSectionScreen (bottom nav)
 *   files              → BrowserScreen (bottom nav)
 *   system             → SystemStatusScreen (bottom nav)
 *   more               → MoreSectionScreen (bottom nav)
 *   performance        → PerformanceScreen (full-screen, no bottom nav)
 *   video              → ExoPlayerScreen (full-screen, no bottom nav)
 *   image              → ImageViewerScreen (full-screen, no bottom nav)
 *   guest_pass         → GuestPassScreen (full-screen, no bottom nav)
 *   social_extractor   → SocialExtractorScreen (full-screen, no bottom nav)
 *   smart_organizer    → SmartOrganizerScreen (full-screen, no bottom nav)
 *
 * Bottom nav is only shown when currentRoute ∈ BOTTOM_NAV_ROUTES.
 */
object NasRoutes {
    const val LOGIN = "login"
    const val DASHBOARD = "dashboard"
    const val APPS = "apps"
    const val FILES = "files"
    const val SYSTEM = "system"
    const val MORE = "more"
    const val PERFORMANCE = "performance"
    const val VIDEO = "video"
    const val IMAGE = "image"
    const val GUEST_PASS = "guest_pass"
    const val SOCIAL_EXTRACTOR = "social_extractor"
    const val SMART_ORGANIZER = "smart_organizer"
}

/**
 * CC-005 P1: reset phiên tập trung khi logout — dùng chung cho mọi onLogout.
 * Giữ disconnect/reset hiện có + thêm clear ViewModel (cancel login, reset browser mode).
 */
private fun performLogout(domainProvider: DomainViewModelProvider) {
    try { domainProvider.systemMonitor.stopDashboardMonitoring() } catch (_: Exception) { }
    try { domainProvider.authSession.cancelLogin() } catch (_: Exception) { }
    try { com.nas.naswebdav.WebDavManager.disconnect() } catch (_: Exception) { }
    try { com.nas.naswebdav.shared.SharedStateHolder.reset() } catch (_: Exception) { }
    try { domainProvider.fileBrowser.resetToDefaultMode() } catch (_: Exception) { }
}

/**
 * Main navigation host with bottom nav visibility logic.
 *
 * @param domainProvider  DI container for all 8 domain VMs
 * @param navController   NavController from rememberNavController()
 * @param mediaUrl        Shared state for video/image playback
 * @param onSetMediaUrl   Callback to update mediaUrl
 * @param onStartScreenRecord Callback for screen record permission
 */
@Composable
fun NasNavHost(
    domainProvider: DomainViewModelProvider,
    navController: NavHostController,
    mediaUrl: String,
    onSetMediaUrl: (String) -> Unit,
    onStartScreenRecord: () -> Unit = {},
    // CC-005 P1: splash conditional start — đã login -> dashboard, chưa -> login.
    startDestination: String = NasRoutes.LOGIN,
) {
    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = navBackStackEntry?.destination?.route

    val openSystemLogs = remember { mutableStateMapOf<NavBackStackEntry, Unit>() }
    fun setSystemLogOpen(entry: NavBackStackEntry, open: Boolean) {
        if (open) openSystemLogs[entry] = Unit else openSystemLogs.remove(entry)
    }
    val systemLogOpen = navBackStackEntry?.let(openSystemLogs::containsKey) == true
    var activeSpaTab by remember { mutableStateOf("dashboard") }
    LaunchedEffect(activeSpaTab) {
        domainProvider.globalUi.activeHtmlTab = activeSpaTab
    }
    val accountContext = androidx.compose.ui.platform.LocalContext.current
    val onAccountAction: (String) -> Unit = { action ->
        when (action) {
            "appSettings" -> runCatching {
                val intent = android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = android.net.Uri.fromParts("package", accountContext.packageName, null)
                    addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                accountContext.startActivity(intent)
            }
            "logout" -> {
                domainProvider.livestream.viewModelScope.launch {
                    domainProvider.repository.addSystemLog(
                        "INFO", "Network", "Người dùng '${WebDavManager.currentUser}' đã chủ động Đăng xuất."
                    )
                }
                performLogout(domainProvider)
                activeSpaTab = "dashboard"
                navController.navigate(NasRoutes.LOGIN) { popUpTo(0) }
            }
        }
        Unit
    }

    Scaffold(
        containerColor = DarkSurface,
    ) { innerPadding ->
        val mContext = androidx.compose.ui.platform.LocalContext.current
        val htmlActionHandler: (String, String?) -> Unit = { act, arg ->
            when (act) {
                "screenRecord" -> onStartScreenRecord()
                "openVideo" -> if (!arg.isNullOrBlank()) {
                    val auth = WebDavManager.currentAuthState()
                    openExternalVideoPlayer(
                        context = mContext,
                        url = arg,
                        user = auth.user,
                        pass = auth.pass,
                        onError = {
                            onSetMediaUrl(arg)
                            navController.navigate(NasRoutes.VIDEO)
                        }
                    )
                }
                "files" -> {
                    domainProvider.fileBrowser.resetToDefaultMode()
                    activeSpaTab = "files"
                }
                "photos" -> {
                    domainProvider.fileBrowser.showLatestPhotos()
                    activeSpaTab = "files"
                }
                "videos" -> {
                    domainProvider.fileBrowser.showRecentVideos()
                    activeSpaTab = "files"
                }
                "trash" -> {
                    val trashUrl = buildWebDavTrashTargetUrl(
                        WebDavManager.currentBaseUrl,
                        domainProvider.fileBrowser.currentUrl.ifBlank { WebDavManager.currentBaseUrl },
                        "",
                        false
                    )
                    domainProvider.fileBrowser.openSpecificUrl(trashUrl, "Thùng rác")
                    activeSpaTab = "files"
                }
                "search" -> if (!arg.isNullOrBlank()) {
                    domainProvider.fileBrowser.searchGlobal(arg)
                    activeSpaTab = "files"
                }
                "backToMenu" -> {
                    domainProvider.fileBrowser.resetToDefaultMode()
                    activeSpaTab = "dashboard"
                }
            }
        }

        NavHost(
            navController = navController,
            startDestination = startDestination,
            modifier = Modifier.fillMaxSize().padding(innerPadding),
            enterTransition = {
                fadeIn(animationSpec = tween(220))
            },
            exitTransition = {
                fadeOut(animationSpec = tween(180))
            },
            popEnterTransition = {
                fadeIn(animationSpec = tween(220))
            },
            popExitTransition = {
                fadeOut(animationSpec = tween(180))
            },
        ) {
            // ── LOGIN (100% HTML5 Clean Slate Glass) ───────────────────
            composable(NasRoutes.LOGIN) {
                com.nas.naswebdav.ui.html5.NasHtmlLoginScreen {
                    activeSpaTab = "dashboard"
                    navController.navigate(NasRoutes.DASHBOARD) {
                        popUpTo(NasRoutes.LOGIN) { inclusive = true }
                    }
                }
            }

            // ── UNIFIED 5-TAB HTML5 SPA (1 WebView duy nhất) ───────────
            composable(NasRoutes.DASHBOARD) { entry ->
                com.nas.naswebdav.ui.html5.NasHtmlDashboardScreen(
                    viewName = activeSpaTab,
                    onAccountAction = onAccountAction,
                    onSystemLogVisibilityChanged = { open -> setSystemLogOpen(entry, open) },
                    onAction = htmlActionHandler,
                )
            }

            // ── Route aliases chuyển thẳng vào cùng 1 SPA WebView ──────
            for (tabRoute in listOf(NasRoutes.APPS, NasRoutes.FILES, NasRoutes.SYSTEM, NasRoutes.MORE)) {
                composable(tabRoute) {
                    LaunchedEffect(tabRoute) {
                        if (tabRoute == NasRoutes.FILES && domainProvider.fileBrowser.currentUrl.isBlank()) {
                            domainProvider.fileBrowser.resetToDefaultMode()
                        }
                        activeSpaTab = tabRoute
                        navController.navigate(NasRoutes.DASHBOARD) {
                            popUpTo(navController.graph.findStartDestination().id) {
                                saveState = true
                            }
                            launchSingleTop = true
                            restoreState = true
                        }
                    }
                }
            }

            // ── FULL-SCREEN VIDEO PLAYER (ExoPlayer Native dự phòng) ───
            composable(NasRoutes.VIDEO) {
                val auth = remember { WebDavManager.currentAuthState() }
                ExoPlayerScreen(
                    url = mediaUrl,
                    user = auth.user,
                    pass = auth.pass,
                    onBack = { navController.popBackStack() },
                )
            }

            composable(NasRoutes.PERFORMANCE) {
                PerformanceScreen(onBack = { navController.popBackStack() })
            }

            composable(NasRoutes.IMAGE) {
                ImageViewerScreen(
                    initialUrl = mediaUrl,
                    user = WebDavManager.currentUser,
                    pass = WebDavManager.currentPass,
                    onBack = { navController.popBackStack() },
                )
            }

            composable(NasRoutes.GUEST_PASS) {
                GuestPassScreen(onBack = { navController.popBackStack() })
            }

            composable(NasRoutes.SOCIAL_EXTRACTOR) {
                SocialExtractorScreen(onBack = { navController.popBackStack() })
            }

            composable(NasRoutes.SMART_ORGANIZER) {
                SmartOrganizerScreen(onBack = { navController.popBackStack() })
            }

            // ── CC-005 P1: alias route cũ ──────────────────────────────
            composable("main_menu") {
                androidx.compose.runtime.LaunchedEffect(Unit) {
                    activeSpaTab = "dashboard"
                    navController.navigate(NasRoutes.DASHBOARD) {
                        popUpTo(navController.graph.findStartDestination().id) {
                            saveState = true
                        }
                        launchSingleTop = true
                        restoreState = true
                    }
                }
            }
            composable("browser") {
                androidx.compose.runtime.LaunchedEffect(Unit) {
                    domainProvider.fileBrowser.resetToDefaultMode()
                    activeSpaTab = "files"
                    navController.navigate(NasRoutes.DASHBOARD) {
                        popUpTo(navController.graph.findStartDestination().id) {
                            saveState = true
                        }
                        launchSingleTop = true
                        restoreState = true
                    }
                }
            }
        }
    }
}
