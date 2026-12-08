# Plan: System logs #074

1. Add a scoped stylesheet and top-bar bell dropdown; remove the duplicate dashboard card and full log modal.
2. Route all existing log entry points to the dropdown and adapt the renderer to show severity-aware rows from `state.logs`.
3. Preserve filters and refresh/clear actions; animate only real new entries; support Escape, outside click, keyboard and reduced motion.
4. Verify JavaScript syntax, whitespace, APK build, and an on-device screenshot if ADB is available.
5. Present the existing panel as a modal dialog with a blurred backdrop. Size the expanded panel to the WebView and hide native app navigation while open.
6. On the phone, compare the two header controls and verify expand, shrink, filtering, dismiss and Android Back. Capture both panel sizes.
