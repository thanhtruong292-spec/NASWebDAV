package com.nas.naswebdav

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GlobalUiToastTest {

    @Test
    fun postToastKeepsAtMostThreeRecentMessagesAndIgnoresBlank() {
        val vm = GlobalUiViewModel()
        vm.postToast("   ")
        assertTrue(vm.toastMessages.isEmpty())

        vm.postToast("Thông báo 1")
        vm.postToast("Thông báo 2")
        vm.postToast("Thông báo 3")
        vm.postToast("Thông báo 4")

        assertEquals(listOf("Thông báo 2", "Thông báo 3", "Thông báo 4"), vm.toastMessages.map { it.message })
    }

    @Test
    fun undoToastExecutesCallbackAtMostOnceAndMarksUndone() {
        val vm = GlobalUiViewModel()
        var undoCalls = 0
        vm.postToast("Đã xóa mục", undoLabel = "Hoàn tác") { undoCalls++ }

        val id = vm.toastMessages.single().id
        vm.undoToast(id)
        vm.undoToast(id)

        assertEquals(1, undoCalls)
        val updated = vm.toastMessages.single()
        assertTrue(updated.undone)
        assertNull(updated.undo)
    }

    @Test
    fun dismissToastRemovesMatchingEntryOnly() {
        val vm = GlobalUiViewModel()
        vm.postToast("Một", undoLabel = "Bỏ qua", undo = null)
        vm.postToast("Hai")

        val first = vm.toastMessages.first()
        assertNull(first.undoLabel)
        vm.dismissToast(first.id)

        assertEquals(listOf("Hai"), vm.toastMessages.map { it.message })
        assertFalse(vm.toastMessages.single().undone)
    }
}
