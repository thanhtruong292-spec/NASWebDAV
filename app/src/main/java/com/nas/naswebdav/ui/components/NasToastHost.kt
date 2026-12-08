package com.nas.naswebdav.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.interaction.HoverInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.provider.Settings
import com.nas.naswebdav.GlobalUiViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlin.math.roundToInt

private const val TOAST_LIFETIME_MS = 4500L
private const val UNDONE_LIFETIME_MS = 2000L

@Composable
fun NasToastHost(
    globalUi: GlobalUiViewModel,
    modifier: Modifier = Modifier,
) {
    val items = globalUi.toastMessages
    val context = LocalContext.current
    val reducedMotion = Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
    ) == 0f
    val interactionSource = remember { MutableInteractionSource() }
    var hovered by remember { androidx.compose.runtime.mutableStateOf(false) }
    var focused by remember { androidx.compose.runtime.mutableStateOf(false) }
    LaunchedEffect(interactionSource) {
        interactionSource.interactions.collect { interaction ->
            when (interaction) {
                is HoverInteraction.Enter -> hovered = true
                is HoverInteraction.Exit -> hovered = false
            }
        }
    }
    val expanded = hovered || focused

    Column(
        modifier = modifier
            .fillMaxWidth()
            .widthIn(max = 380.dp)
            .padding(horizontal = 22.dp)
            .hoverable(interactionSource)
            .onKeyEvent { event ->
                if (event.key == Key.Escape && items.isNotEmpty()) {
                    globalUi.dismissToast(items.last().id)
                    true
                } else false
            },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(if (expanded) 8.dp else (-45).dp),
    ) {
        items.forEachIndexed { index, item ->
            val distance = items.lastIndex - index
            val visible = expanded || distance < 3
            val scale by animateFloatAsState(
                targetValue = if (expanded) 1f else 1f - distance * 0.055f,
                animationSpec = if (reducedMotion) androidx.compose.animation.core.snap() else
                    androidx.compose.animation.core.spring(dampingRatio = 0.72f, stiffness = 360f),
                label = "toastScale",
            )
            AnimatedVisibility(
                visible = visible,
                enter = if (reducedMotion) androidx.compose.animation.EnterTransition.None else
                    fadeIn(tween(220)) + slideInVertically(tween(360, easing = FastOutSlowInEasing)) { it },
                exit = if (reducedMotion) androidx.compose.animation.ExitTransition.None else
                    fadeOut(tween(180)) + slideOutVertically(tween(220)) { it / 2 },
            ) {
                ToastCard(
                    item = item,
                    expanded = expanded,
                    scale = scale,
                    reducedMotion = reducedMotion,
                    onDismiss = { globalUi.dismissToast(item.id) },
                    onUndo = { globalUi.undoToast(item.id) },
                    onFocusChanged = { focused = it },
                    onExpired = { globalUi.dismissToast(item.id) },
                )
            }
        }
    }
}

@Composable
private fun ToastCard(
    item: GlobalUiViewModel.ToastMessage,
    expanded: Boolean,
    scale: Float,
    reducedMotion: Boolean,
    onDismiss: () -> Unit,
    onUndo: () -> Unit,
    onFocusChanged: (Boolean) -> Unit,
    onExpired: () -> Unit,
) {
    val duration = if (item.undone) UNDONE_LIFETIME_MS else TOAST_LIFETIME_MS
    var remaining by remember(item.id, item.undone) { androidx.compose.runtime.mutableLongStateOf(duration) }
    var progress by remember(item.id, item.undone) { mutableFloatStateOf(1f) }
    LaunchedEffect(item.id, item.undone, expanded) {
        if (expanded) return@LaunchedEffect
        val startedAt = System.currentTimeMillis()
        val initial = remaining
        val stepMs = 32L
        while (remaining > 0L) {
            delay(stepMs)
            remaining = (initial - (System.currentTimeMillis() - startedAt)).coerceAtLeast(0L)
            progress = remaining.toFloat() / duration
        }
        onExpired()
    }
    var dragX by remember(item.id) { mutableFloatStateOf(0f) }
    val surface = MaterialTheme.colorScheme.surface
    val onSurface = MaterialTheme.colorScheme.onSurface
    val mint = Color(0xFF4ADE80)
    val accentSoft = MaterialTheme.colorScheme.surfaceVariant

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .scale(scale)
            .offset { IntOffset(dragX.roundToInt(), 0) }
            .pointerInput(item.id) {
                detectHorizontalDragGestures(
                    onHorizontalDrag = { _, amount -> dragX += amount },
                    onDragEnd = {
                        if (kotlin.math.abs(dragX) > 80f) onDismiss()
                        dragX = 0f
                    },
                    onDragCancel = { dragX = 0f },
                )
            }
            .onKeyEvent { event ->
                if (event.key == Key.Escape) { onDismiss(); true } else false
            }
            .semantics { liveRegion = LiveRegionMode.Polite },
        shape = RoundedCornerShape(16.dp),
        color = surface,
        tonalElevation = 6.dp,
        shadowElevation = 10.dp,
    ) {
        Column {
            Row(
                modifier = Modifier
                    .height(58.dp)
                    .padding(start = 14.dp, end = 6.dp)
                    .onFocusChanged { onFocusChanged(it.hasFocus) },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier.size(22.dp).clip(CircleShape).background(if (item.undone) accentSoft else mint),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = if (item.undone) Icons.Default.Replay else Icons.Default.Check,
                        contentDescription = null,
                        tint = if (item.undone) onSurface else Color(0xFF06251A),
                        modifier = Modifier.size(14.dp),
                    )
                }
                Text(
                    text = if (item.undone) "Undone" else item.message,
                    modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                    color = onSurface,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = if (expanded) 2 else 1,
                )
                if (item.undo != null && !item.undone) {
                    androidx.compose.material3.TextButton(onClick = onUndo) {
                        Text(item.undoLabel ?: "Hoàn tác", fontSize = 12.sp)
                    }
                }
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.size(40.dp),
                ) {
                    Icon(Icons.Default.Close, contentDescription = "Đóng thông báo", tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
                }
            }
            Box(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(2.dp)
                    .clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth(progress.coerceIn(0f, 1f)).height(2.dp)
                        .background(if (item.undone) MaterialTheme.colorScheme.onSurfaceVariant else mint),
                )
            }
            Spacer(Modifier.height(4.dp))
        }
    }
}
