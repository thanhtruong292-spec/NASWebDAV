package com.nas.naswebdav.ui.html5

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class Html5BridgeContractTest {

    private fun readProjectFile(relativePath: String): String {
        val candidates = listOf(
            File(relativePath),
            File("..", relativePath)
        )
        val file = candidates.firstOrNull { it.exists() }
            ?: error("Cannot find $relativePath from ${File(".").absolutePath}")
        return file.readText(Charsets.UTF_8)
    }

    @Test
    fun allJsCallBridgeMethodsExistInKotlinJavascriptInterface() {
        val js = readProjectFile("app/src/main/assets/html5/app.js")
        val kt = readProjectFile("app/src/main/java/com/nas/naswebdav/ui/html5/NasHtmlDashboard.kt")

        val jsCalls = Regex("""callBridge\(\s*["']([a-zA-Z0-9_]+)["']""")
            .findAll(js)
            .map { it.groupValues[1] }
            .toSet()

        val ktMethods = Regex("""@JavascriptInterface\s+fun\s+([a-zA-Z0-9_]+)\s*\(""")
            .findAll(kt)
            .map { it.groupValues[1] }
            .toSet()

        val missing = jsCalls - ktMethods
        assertTrue(
            "JS callBridge() methods missing @JavascriptInterface in NasHtmlDashboard.kt: $missing",
            missing.isEmpty()
        )
    }

    @Test
    fun allHtmlDataActionsAndToolboxActionsAreHandled() {
        val html = readProjectFile("app/src/main/assets/html5/index.html")
        val js = readProjectFile("app/src/main/assets/html5/app.js")
        val nav = readProjectFile("app/src/main/java/com/nas/naswebdav/ui/navigation/NasNavGraph.kt")

        val htmlActions = Regex("""data-(?:action|tbact)="([^"]+)"""")
            .findAll(html)
            .map { it.groupValues[1] }
            .toSet()

        val unhandled = htmlActions.filter { act ->
            val inJs = js.contains("\"$act\"")
            val inNav = nav.contains("\"$act\"")
            !inJs && !inNav
        }
        assertTrue("Unhandled HTML data-action/data-tbact: $unhandled", unhandled.isEmpty())
    }

    @Test
    fun dashboardContainsBackgroundTasksPanelAndFocusGuard() {
        val html = readProjectFile("app/src/main/assets/html5/index.html")
        val js = readProjectFile("app/src/main/assets/html5/app.js")

        assertTrue("index.html must include #bgTasksCard on dashboard", html.contains("id=\"bgTasksCard\""))
        assertTrue("index.html must include #abProgressBox in AutoBackup modal", html.contains("id=\"abProgressBox\""))
        assertTrue("app.js must define renderBgTasks()", js.contains("function renderBgTasks()"))
        assertTrue(
            "renderBgTasks must read s.livestream.jobs (matching NasHtmlDashboard JSON schema)",
            js.contains("s.livestream && s.livestream.jobs")
        )
        assertTrue(
            "renderSubUiModal must guard focused inputs during auto-refresh",
            js.contains("document.activeElement") && js.contains("bodyEl.contains(ae)")
        )
    }

    @Test
    fun nonMediaFilesOpenActionModalAndBridgeSupportsUnzip() {
        val html = readProjectFile("app/src/main/assets/html5/index.html")
        val js = readProjectFile("app/src/main/assets/html5/app.js")
        val kt = readProjectFile("app/src/main/java/com/nas/naswebdav/ui/html5/NasHtmlDashboard.kt")

        assertTrue("index.html must include #fActUnzipRow for .zip files", html.contains("id=\"fActUnzipRow\""))
        assertTrue("app.js must route non-media files to openFileModal instead of openImage", js.contains("isImgFile(item.name)") && js.contains("openFileModal(item)"))
        assertTrue("NasHtmlDashboard.kt must not route else branch to openImage", !kt.contains("else -> onAction(\"openImage\""))
    }

    @Test
    fun unifiedHtml5SpaOwnsArchiveProgressBottomNavAndPhotoViewer() {
        val html = readProjectFile("app/src/main/assets/html5/index.html")
        val js = readProjectFile("app/src/main/assets/html5/app.js")
        val mainActivity = readProjectFile("app/src/main/java/com/nas/naswebdav/MainActivity.kt")

        assertTrue("index.html must include #archiveProgressModal", html.contains("id=\"archiveProgressModal\""))
        assertTrue("index.html must include #nasBottomNav", html.contains("id=\"nasBottomNav\""))
        assertTrue("index.html must include #photoViewerModal", html.contains("id=\"photoViewerModal\""))
        assertTrue("index.html must include #ipApprovalModal", html.contains("id=\"ipApprovalModal\""))
        assertTrue("app.js must define renderArchiveProgressModal()", js.contains("function renderArchiveProgressModal()"))
        assertTrue("app.js must define openPhotoViewer()", js.contains("function openPhotoViewer("))
        assertTrue("MainActivity.kt must not render legacy Compose unzip AlertDialog", !mainActivity.contains("Giải nén tại NAS"))
    }

    @Test
    fun html5CoverageWebViewSecurityAndGlobalUiWiringHold() {
        val html = readProjectFile("app/src/main/assets/html5/index.html")
        val js = readProjectFile("app/src/main/assets/html5/app.js")
        val dashKt = readProjectFile("app/src/main/java/com/nas/naswebdav/ui/html5/NasHtmlDashboard.kt")
        val loginKt = readProjectFile("app/src/main/java/com/nas/naswebdav/ui/html5/NasHtmlLoginScreen.kt")
        val mainActivity = readProjectFile("app/src/main/java/com/nas/naswebdav/MainActivity.kt")

        for (id in listOf(
            "videoViewerModal",
            "textViewerModal",
            "createFolderModal",
            "biometricLockModal",
            "screenRecBanner",
            "trashBanner",
            "filesSortBar",
            "emptyTrashBtn",
            "batchRestoreBtn",
            "fActRestoreRow",
            "smbPathsBox"
        )) {
            assertTrue("index.html missing HTML5 UI element #$id", html.contains("id=\"$id\""))
        }

        assertTrue("app.js must define escHtml()", js.contains("function escHtml("))
        assertTrue("app.js must define openVideoViewer()", js.contains("function openVideoViewer("))
        assertTrue("app.js must define openTextViewer()", js.contains("function openTextViewer("))
        assertTrue("app.js must define renderScreenRecBanner()", js.contains("function renderScreenRecBanner()"))
        assertTrue("app.js must define renderBiometricLockModal()", js.contains("function renderBiometricLockModal()"))

        assertTrue("NasHtmlDashboard.kt must disable allowUniversalAccessFromFileURLs", dashKt.contains("allowUniversalAccessFromFileURLs = false"))
        assertTrue("NasHtmlDashboard.kt must disable allowFileAccess", dashKt.contains("allowFileAccess = false"))
        assertTrue("NasHtmlLoginScreen.kt must disable allowUniversalAccessFromFileURLs", loginKt.contains("allowUniversalAccessFromFileURLs = false"))
        assertTrue("NasHtmlLoginScreen.kt must disable allowFileAccess", loginKt.contains("allowFileAccess = false"))
        assertTrue("MainActivity.kt must attach SmartToolsViewModel to globalUiVM", mainActivity.contains("attachGlobalUi(globalUiVM)"))
        assertTrue("Bottom navbar must exclude 'more' tab per user UX spec", !html.contains("data-nav-tab=\"more\""))
        assertTrue("Bottom navbar must use floating top-glow indicator", html.contains("class=\"nas-bnav-glow\""))
    }
}
