package com.nas.naswebdav

import java.io.IOException
import java.net.ConnectException
import java.net.UnknownHostException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LongRunningApiWorkerTest {
    @Test
    fun `transient network errors retry before third attempt`() {
        assertTrue(LongRunningApiWorker.shouldRetry(IOException("connection reset"), 0))
        assertTrue(LongRunningApiWorker.shouldRetry(ConnectException("refused"), 1))
        assertTrue(LongRunningApiWorker.shouldRetry(SocketTimeoutException("timeout"), 2))
        assertFalse(LongRunningApiWorker.shouldRetry(UnknownHostException("offline"), 3))
    }

    @Test
    fun `non transient errors never retry`() {
        assertFalse(LongRunningApiWorker.shouldRetry(IllegalStateException("bad payload"), 0))
        assertFalse(LongRunningApiWorker.shouldRetry(IllegalArgumentException("bad request"), 1))
    }

    @Test
    fun `archive tasks use six hour timeout and never auto retry`() {
        val baseClient = OkHttpClient.Builder()
            .readTimeout(10, TimeUnit.MINUTES)
            .retryOnConnectionFailure(true)
            .build()

        val zipClient = LongRunningApiWorker.clientForTask(baseClient, "ZIP")
        val unzipClient = LongRunningApiWorker.clientForTask(baseClient, "UNZIP")
        val organizeClient = LongRunningApiWorker.clientForTask(baseClient, "ORGANIZE")

        assertEquals(TimeUnit.HOURS.toMillis(6).toInt(), zipClient.readTimeoutMillis)
        assertFalse(zipClient.retryOnConnectionFailure)
        assertEquals(TimeUnit.HOURS.toMillis(6).toInt(), unzipClient.readTimeoutMillis)
        assertFalse(unzipClient.retryOnConnectionFailure)
        assertEquals(TimeUnit.MINUTES.toMillis(10).toInt(), organizeClient.readTimeoutMillis)
        assertTrue(organizeClient.retryOnConnectionFailure)

        assertFalse(LongRunningApiWorker.shouldRetry(SocketTimeoutException("timeout"), 0, "ZIP"))
        assertFalse(LongRunningApiWorker.shouldRetry(IOException("reset"), 0, "UNZIP"))
        assertTrue(LongRunningApiWorker.shouldRetry(SocketTimeoutException("timeout"), 0, "ORGANIZE"))
    }
}
