package com.nas.naswebdav.ui.html5

import com.nas.naswebdav.buildWebDavRestoreTargetUrl
import com.nas.naswebdav.buildWebDavTrashTargetUrl
import com.nas.naswebdav.buildWebDavTrashUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class Html5FileOpenAndTrashTest {

    @Test
    fun `zip and other non-media files never classify as image or video`() {
        for (name in listOf("backup.zip", "ARCHIVE.ZIP", "notes.txt", "doc.pdf", "app.apk", "bundle.tar.gz", "data.7z")) {
            assertEquals(
                "Expected OTHER for $name",
                Html5FileOpenAction.OTHER,
                classifyHtml5FileOpenAction(name)
            )
            assertNotEquals(Html5FileOpenAction.IMAGE, classifyHtml5FileOpenAction(name))
        }
        assertEquals(Html5FileOpenAction.IMAGE, classifyHtml5FileOpenAction("pic.HEIF"))
        assertEquals(Html5FileOpenAction.IMAGE, classifyHtml5FileOpenAction("pic.jpg?v=123"))
        assertEquals(Html5FileOpenAction.VIDEO, classifyHtml5FileOpenAction("stream.mp4"))
    }

    @Test
    fun `root level file trash URL targets webdav root dot-trash instead of filename slash dot-trash`() {
        val base = "http://100.90.135.102:8822/webdav"
        val src = "http://100.90.135.102:8822/webdav/naswebdav-search-start.png"

        val batchTarget = buildWebDavTrashTargetUrl(base, src, "naswebdav-search-start.png", false)
        assertEquals("http://100.90.135.102:8822/webdav/.trash/naswebdav-search-start.png", batchTarget)

        val singleTarget = buildWebDavTrashUrl(base, src)
        assertEquals("http://100.90.135.102:8822/webdav/.trash/naswebdav-search-start__0.png", singleTarget)

        val restoreTarget = buildWebDavRestoreTargetUrl(base, batchTarget, "naswebdav-search-start.png", false)
        assertEquals("http://100.90.135.102:8822/webdav/naswebdav-search-start.png", restoreTarget)
    }

    @Test
    fun `nested file trash URL keeps per-drive dot-trash folder`() {
        val base = "http://100.90.135.102:8822/webdav"
        val src = "http://100.90.135.102:8822/webdav/Album%201/archive.zip"

        val batchTarget = buildWebDavTrashTargetUrl(base, src, "archive.zip", false)
        assertEquals("http://100.90.135.102:8822/webdav/Album%201/.trash/archive.zip", batchTarget)

        val singleTarget = buildWebDavTrashUrl(base, src)
        requireNotNull(singleTarget)
        assert(singleTarget.startsWith("http://100.90.135.102:8822/webdav/Album%201/.trash/archive__"))
        assert(singleTarget.endsWith(".zip"))
    }
}
