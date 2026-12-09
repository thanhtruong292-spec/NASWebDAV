# Quickstart: UI Tool Sheet Consistency

## Preconditions

- Worktree at `E:\Android\NASWebDAV`.
- Android SDK/JDK available; keep Gradle user home and project cache under `E:\Android\NASWebDAV\NASWebDAV-build-flat`.

## Checks

1. Run the Node severity fixture for `WARN`, `WARNING`, `INFO`, `ERROR`, and `CRASH`; expect warning, warning, info, error, error respectively.
2. Compile the debug Kotlin app and confirm the APK output stays under `app\build\outputs\apk\debug` on E.
3. On Galaxy, open NAS Toolbox and inspect Duplicate Scan, Auto Backup, USB Import, NAS Config Backup, Livestream, Social Downloader, LAN Whitelist, Bandwidth, Sleep Schedule, and biometric settings. Confirm consistent sheet handle/header/insets, scroll to the end, and use Android Back to dismiss.
4. Open the HTML notifications and native System Log; confirm WARN/WARNING use the warning icon/color and INFO stays informational.
