package com.nas.naswebdav.ui.dialogs

import com.nas.naswebdav.SystemLog
import org.junit.Assert.assertEquals
import org.junit.Test

class SystemLogGroupingTest {
    @Test
    fun warningAndInfoFromSameModuleUseSeparateSeverityGroups() {
        val groups = groupConsecutiveLogs(
            listOf(
                SystemLog(timestamp = 2L, type = "INFO", module = "Sync", message = "Started"),
                SystemLog(timestamp = 2L, type = "WARN", module = "Sync", message = "Retrying")
            )
        )

        assertEquals(listOf("INFO", "WARN"), groups.map { it.lastType })
        assertEquals(listOf("Started", "Retrying"), groups.map { it.logs.single().message })
        assertEquals(2, groups.map(::systemLogGroupKey).distinct().size)
    }
}
