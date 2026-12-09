package com.nas.naswebdav.ui.screens

import android.content.Context
import android.graphics.Color
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

internal class VideoControlsWebView(context: Context) : WebView(context) {
    var onCommand: (String, Double) -> Unit = { _, _ -> }
    var onDragStart: () -> Unit = {}
    var onDrag: (Double, Double) -> Unit = { _, _ -> }
    private var ready = false
    private var disposed = false
    private var snapshot = "{}"
    private var viewportWidthPx = 0
    private var viewportHeightPx = 0

    init {
        setBackgroundColor(Color.TRANSPARENT)
        overScrollMode = OVER_SCROLL_NEVER
        settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
        }
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
        }
        addJavascriptInterface(Bridge(), "Player")
        val directory = "html5/video-player/"
        fun asset(name: String) = context.assets.open(directory + name).bufferedReader().use { it.readText() }.trimStart('\uFEFF')
        val document = asset("index.html")
            .replace("/* PLAYER_CSS */", asset("player.css"))
            .replace("/* PLAYER_JS */", asset("player.js"))
        loadDataWithBaseURL("https://naswebdav-player.invalid/", document, "text/html", "UTF-8", null)
    }

    fun showState(json: String) {
        if (snapshot == json) return
        snapshot = json
        if (ready) sendState()
    }

    fun showPanel(kind: String, items: org.json.JSONArray) {
        if (ready && !disposed) {
            evaluateJavascript("window.showPlayerPanel(" + org.json.JSONObject.quote(kind) + "," + items + ")", null)
        }
    }

    fun dispose() {
        disposed = true
        ready = false
        onCommand = { _, _ -> }
        onDragStart = {}
        onDrag = { _, _ -> }
        removeJavascriptInterface("Player")
        stopLoading()
        destroy()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        viewportWidthPx = w
        viewportHeightPx = h
        if (ready) sendViewport()
    }

    private fun sendState() {
        if (!disposed) evaluateJavascript("window.syncPlayer($snapshot)", null)
    }

    private fun sendViewport() {
        if (disposed || viewportWidthPx <= 0 || viewportHeightPx <= 0) return
        val density = resources.displayMetrics.density
        val width = viewportWidthPx / density
        val height = viewportHeightPx / density
        evaluateJavascript("window.syncNativeViewport($width,$height)", null)
    }

    private inner class Bridge {
        @JavascriptInterface fun ready() {
            post {
                if (!disposed) {
                    ready = true
                    sendViewport()
                    sendState()
                }
            }
        }

        @JavascriptInterface fun command(name: String, value: Double) {
            if (value.isFinite()) post { if (!disposed) onCommand(name, value) }
        }

        @JavascriptInterface fun startDrag() { post { if (!disposed) onDragStart() } }

        @JavascriptInterface fun drag(x: Double, y: Double) {
            if (x.isFinite() && y.isFinite()) post { if (!disposed) onDrag(x, y) }
        }
    }
}
