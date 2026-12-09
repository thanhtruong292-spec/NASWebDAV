package com.nas.naswebdav.ui.screens

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp

/**
 * Icon size tokens. Visual glyph uses these sizes; interactive containers
 * should still be at least 48.dp to satisfy Material touch-target minimum.
 */
internal object AppIconSize {
    val Small = 18.dp
    val Medium = 24.dp
    val Large = 32.dp
    val Empty = 48.dp
    val Hero = 120.dp
}

/**
 * Semantic tint tokens for icons. Use these instead of raw Color() so
 * icons stay consistent across screens and theme variants.
 */
internal object IconTint {
    val Primary = TextPrimary
    val Secondary = TextSecondary
    val Muted = TextTertiary
    val Info = AccentCyan
    val Success = AccentGreen
    val Warning = AccentOrange
    val Error = AccentRed
}

/**
 * File-type color coding. Apply via FileTypeColors.image / .video / etc.
 */
internal object FileTypeColors {
    val Folder = AccentBlue
    val Document = AccentOrange
    val Image = AccentPurple
    val Video = AccentPink
    val Archive = TextTertiary
    val Code = AccentCyan
    val Generic = TextSecondary
}

/**
 * Single source of truth for icon choices. Screens should import from
 * here rather than writing AppIcons.File directly. Splitting between
 * Filled (primary / status / active) and Outlined (file rows / secondary)
 * enforces a consistent visual hierarchy.
 */
internal object AppIcons {
    // Navigation
    val Home = PhosphorIcons.Home
    val Menu = PhosphorIcons.Menu
    val Dashboard = PhosphorIcons.Dashboard
    val Back = PhosphorIcons.ArrowBack
    val Close = PhosphorIcons.Close
    val More = PhosphorIcons.MoreVert
    val ExpandMore = PhosphorIcons.ExpandMore
    val ExpandLess = PhosphorIcons.ExpandLess
    val Launch = PhosphorIcons.Launch
    val OpenInNew = PhosphorIcons.OpenInNew

    // File / folder
    val Folder = PhosphorIcons.Folder
    val FolderOpen = PhosphorIcons.FolderOpen
    val File = PhosphorIcons.InsertDriveFile
    val FileDocument = PhosphorIcons.Description
    val FileImage = PhosphorIcons.Image
    val FileVideo = PhosphorIcons.VideoLibrary
    val FileArchive = PhosphorIcons.Archive
    val FileCode = PhosphorIcons.Code
    val FileFilled = PhosphorIcons.Description
    val ImageFilled = PhosphorIcons.Image
    val VideoFilled = PhosphorIcons.VideoLibrary

    // Action
    val Add = PhosphorIcons.Add
    val Edit = PhosphorIcons.Edit
    val Delete = PhosphorIcons.Delete
    val Search = PhosphorIcons.Search
    val SearchOff = PhosphorIcons.SearchOff
    val Sort = PhosphorIcons.Sort
    val Refresh = PhosphorIcons.Refresh
    val Copy = PhosphorIcons.ContentCopy
    val Move = PhosphorIcons.DriveFileMove
    val Restore = PhosphorIcons.Restore
    val Save = PhosphorIcons.Save
    val Download = PhosphorIcons.Download
    val Upload = PhosphorIcons.CloudUpload
    val DownloadCloud = PhosphorIcons.CloudDownload
    val CreateFolder = PhosphorIcons.CreateNewFolder

    // Status / feedback
    val Success = PhosphorIcons.CheckCircle
    val Check = PhosphorIcons.Check
    val Done = PhosphorIcons.Done
    val Clear = PhosphorIcons.Clear
    val Warning = PhosphorIcons.Warning
    val Error = PhosphorIcons.Error
    val Info = PhosphorIcons.Info
    val Sync = PhosphorIcons.Sync
    val SyncDone = PhosphorIcons.CloudDone
    val CloudOff = PhosphorIcons.CloudOff
    val Cloud = PhosphorIcons.Cloud

    // Media control
    val Play = PhosphorIcons.PlayArrow
    val Pause = PhosphorIcons.Pause
    val Stop = PhosphorIcons.Stop

    // System / device
    val Storage = PhosphorIcons.Storage
    val Memory = PhosphorIcons.Memory
    val Network = PhosphorIcons.NetworkWifi
    val Wifi = PhosphorIcons.Wifi
    val Speed = PhosphorIcons.Speed
    val Usb = PhosphorIcons.Usb
    val Lock = PhosphorIcons.Lock
    val Fingerprint = PhosphorIcons.Fingerprint
    val History = PhosphorIcons.History
    val Settings = PhosphorIcons.Settings
    val Build = PhosphorIcons.Build
    val Help = PhosphorIcons.Help
    val Person = PhosphorIcons.Person
    val Account = PhosphorIcons.AccountCircle
    val ArrowUp = PhosphorIcons.ArrowUpward
    val ArrowDown = PhosphorIcons.ArrowDownward
}

/**
 * Decide a file-row icon based on extension. Returns an ImageVector only —
 * callers pair with FileTypeColors and apply tint themselves.
 */
internal fun fileRowIcon(name: String, isDirectory: Boolean): ImageVector = when {
    isDirectory -> AppIcons.FolderOpen
    name.endsWith(".jpg", true) || name.endsWith(".jpeg", true) ||
        name.endsWith(".png", true) || name.endsWith(".webp", true) ||
        name.endsWith(".heic", true) || name.endsWith(".gif", true) ||
        name.endsWith(".bmp", true) -> AppIcons.FileImage
    name.endsWith(".mp4", true) || name.endsWith(".mkv", true) ||
        name.endsWith(".mov", true) || name.endsWith(".avi", true) ||
        name.endsWith(".webm", true) -> AppIcons.FileVideo
    name.endsWith(".zip", true) || name.endsWith(".tar", true) ||
        name.endsWith(".gz", true) || name.endsWith(".7z", true) ||
        name.endsWith(".rar", true) -> AppIcons.FileArchive
    name.endsWith(".kt", true) || name.endsWith(".java", true) ||
        name.endsWith(".py", true) || name.endsWith(".js", true) ||
        name.endsWith(".ts", true) || name.endsWith(".json", true) ||
        name.endsWith(".xml", true) || name.endsWith(".log", true) ||
        name.endsWith(".md", true) || name.endsWith(".txt", true) -> AppIcons.FileCode
    name.endsWith(".pdf", true) || name.endsWith(".doc", true) ||
        name.endsWith(".docx", true) || name.endsWith(".xls", true) ||
        name.endsWith(".xlsx", true) -> AppIcons.FileDocument
    else -> AppIcons.File
}

internal fun fileRowTint(name: String, isDirectory: Boolean): Color = when {
    isDirectory -> FileTypeColors.Folder
    name.endsWith(".jpg", true) || name.endsWith(".jpeg", true) ||
        name.endsWith(".png", true) || name.endsWith(".webp", true) ||
        name.endsWith(".heic", true) || name.endsWith(".gif", true) ||
        name.endsWith(".bmp", true) -> FileTypeColors.Image
    name.endsWith(".mp4", true) || name.endsWith(".mkv", true) ||
        name.endsWith(".mov", true) || name.endsWith(".avi", true) ||
        name.endsWith(".webm", true) -> FileTypeColors.Video
    name.endsWith(".zip", true) || name.endsWith(".tar", true) ||
        name.endsWith(".gz", true) || name.endsWith(".7z", true) ||
        name.endsWith(".rar", true) -> FileTypeColors.Archive
    name.endsWith(".kt", true) || name.endsWith(".java", true) ||
        name.endsWith(".py", true) || name.endsWith(".js", true) ||
        name.endsWith(".ts", true) || name.endsWith(".json", true) ||
        name.endsWith(".xml", true) || name.endsWith(".log", true) ||
        name.endsWith(".md", true) || name.endsWith(".txt", true) -> FileTypeColors.Code
    name.endsWith(".pdf", true) || name.endsWith(".doc", true) ||
        name.endsWith(".docx", true) || name.endsWith(".xls", true) ||
        name.endsWith(".xlsx", true) -> FileTypeColors.Document
    else -> FileTypeColors.Generic
}