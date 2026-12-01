package com.nas.naswebdav

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.TimeUnit

class SmartNetworkReachabilityTest {
    @Test
    fun `expected WebDAV challenge avoids requesting the slow API probe`() {
        MockWebServer().use { apiServer ->
            MockWebServer().use { webDavServer ->
                apiServer.enqueue(MockResponse().setHeadersDelay(2, TimeUnit.SECONDS).setResponseCode(503))
                webDavServer.enqueue(MockResponse().setResponseCode(401)
                    .addHeader("WWW-Authenticate", "Basic realm=\"OpenMediaVault WebDAV\""))

                assertTrue(isApiOrWebDavReachable(
                    OkHttpClient(), apiServer.url("/api/ping").toString(),
                    webDavServer.url("/webdav/").toString()
                ))

                val request = webDavServer.takeRequest()
                assertEquals("PROPFIND", request.method)
                assertEquals("0", request.getHeader("Depth"))
                assertNull(request.getHeader("Authorization"))
                assertEquals(0, apiServer.requestCount)
            }
        }
    }

    @Test
    fun `API health remains fallback when WebDAV probe fails`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503))
            server.enqueue(MockResponse().setResponseCode(401).addHeader("WWW-Authenticate", "Basic realm=\"NAS\""))

            assertTrue(isApiOrWebDavReachable(
                OkHttpClient(), server.url("/api/ping").toString(),
                server.url("/webdav/").toString()
            ))

            assertEquals("PROPFIND", server.takeRequest().method)
            val request = server.takeRequest()
            assertEquals("HEAD", request.method)
            assertNull(request.getHeader("Authorization"))
        }
    }

    @Test
    fun `WebDAV auth failure is not treated as reachable`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(401)
                .addHeader("WWW-Authenticate", "Basic realm=\"Other WebDAV\""))
            server.enqueue(MockResponse().setResponseCode(401))

            assertFalse(isApiOrWebDavReachable(
                OkHttpClient(), server.url("/api/ping").toString(),
                server.url("/webdav/").toString()
            ))
            assertEquals("PROPFIND", server.takeRequest().method)
            assertEquals("HEAD", server.takeRequest().method)
        }
    }

    @Test
    fun `redirect is not treated as a successful health check`() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/login"))
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/login"))

            val client = OkHttpClient.Builder().followRedirects(false).build()
            assertFalse(isApiOrWebDavReachable(
                client, server.url("/api/ping").toString(),
                server.url("/webdav/").toString()
            ))
            assertEquals("PROPFIND", server.takeRequest().method)
            assertEquals("HEAD", server.takeRequest().method)
        }
    }

    @Test
    fun `WebDAV remains reachable when API connection fails`() {
        val apiServer = MockWebServer()
        apiServer.start()
        val apiUrl = apiServer.url("/api/ping").toString()
        apiServer.shutdown()

        MockWebServer().use { webDavServer ->
            webDavServer.enqueue(MockResponse().setResponseCode(207))

            assertTrue(isApiOrWebDavReachable(
                OkHttpClient(), apiUrl, webDavServer.url("/webdav/").toString()
            ))
        }
    }

    @Test
    fun `healthy LAN returns before touching a slow Tailscale candidate`() = runBlocking {
        val lanUrl = "https://nas.lan:8822/webdav/"
        val tailscaleUrl = "http://100.90.135.102:8822/webdav/"
        val visited = mutableListOf<String>()

        val selected = withTimeoutOrNull(2_000) {
            selectFirstReachableConnectionUrl(listOf(tailscaleUrl, lanUrl)) { candidate ->
                visited += candidate
                if (candidate == tailscaleUrl) awaitCancellation()
                candidate == lanUrl
            }
        }

        assertEquals(lanUrl, selected)
        assertEquals(listOf(lanUrl), visited)
    }

    @Test
    fun `failed LAN falls back to Tailscale and retains exact URL`() = runBlocking {
        val lanUrl = "https://nas.lan:8822/webdav/"
        val tailscaleUrl = "http://100.90.135.102:8822/webdav/"
        val visited = mutableListOf<String>()

        val selected = selectFirstReachableConnectionUrl(listOf(tailscaleUrl, lanUrl)) { candidate ->
            visited += candidate
            candidate == tailscaleUrl
        }

        assertEquals(tailscaleUrl, selected)
        assertEquals(listOf(lanUrl, tailscaleUrl), visited)
    }

    @Test
    fun `unreachable routes return null after checking LAN then Tailscale`() = runBlocking {
        val lanUrl = "http://nas.lan:8822/webdav/"
        val tailscaleUrl = "http://100.90.135.102:8822/webdav/"
        val visited = mutableListOf<String>()

        val selected = selectFirstReachableConnectionUrl(listOf(tailscaleUrl, lanUrl)) { candidate ->
            visited += candidate
            false
        }

        assertNull(selected)
        assertEquals(listOf(lanUrl, tailscaleUrl), visited)
    }
    @Test fun `verified LAN route is reprobed ahead of a stale saved alias`() = runBlocking {
        val stale="https://nas.lan:8822/webdav/"
        val good="http://nas.lan:8822/webdav/"
        val visited=mutableListOf<String>()
        val selected=selectFirstReachableConnectionUrl(listOf(stale,good),good) {
            visited += it
            it == good
        }
        assertEquals(good,selected)
        assertEquals(listOf(good),visited)
    }

    @Test fun `preferred Tailscale never precedes LAN and unsaved preference is ignored`() {
        val lan="http://nas.lan/webdav/"
        val tail="http://100.90.135.102/webdav/"
        assertEquals(listOf(lan,tail),prioritizeConnectionUrls(listOf(tail,lan),tail))
        assertEquals(listOf(lan,tail),prioritizeConnectionUrls(listOf(tail,lan),"http://unsaved/"))
    }

}
