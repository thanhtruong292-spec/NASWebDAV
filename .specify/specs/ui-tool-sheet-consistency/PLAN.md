# Implementation Plan: UI Tool Sheet Consistency

## Goal

Align the named operational tools to one compact bottom-sheet content system and make warning severity consistent in native and HTML logs without changing feature behavior.

## Design Guidance

- Use the existing `NasModalBottomSheet` as the presentation surface and retain the app's AMOLED colors and Phosphor icon family.
- UI UX Pro Max recommends dense internal-tool layouts; its Jetpack Compose database had no matching row after two targeted searches, so apply its native mobile rules and the existing project pattern as the fallback.
- Keep icons vector-based, semantically correct, and controls accessible; respect navigation and IME insets.

## Proposed Changes

1. Add reusable sheet content sizing and a compact shared header in `ui/components/NasDialogs.kt`.
2. Move duplicate scan setup/results from `AlertDialog` into the standard sheet.
3. Present the social downloader route inside the standard sheet while preserving its current state and WebView lifecycle.
4. Apply the shared content frame/header to Auto Backup, USB Import, NAS Config Backup, and Livestream sheets; preserve their existing feature state and actions.
5. Normalize `WARN`/`WARNING` severity in HTML logs and native log presentation; keep INFO, ERROR, CRASH, and SUCCESS semantics intact.
6. Review the focused diff and compile the Android app using project-local build/cache paths on E.
7. Audit Phosphor Thin aliases against their actual UI labels, ensure status severities render distinct icons, and group adjacent log entries by normalized severity as well as module.
8. Convert any remaining long-running NAS tool panel to the shared bottom sheet while retaining short confirmation AlertDialogs.
9. Rebuild, install, and inspect the changed surfaces on the connected Galaxy.

## Risks and Mitigations

- A social downloader sheet can host a hidden WebView and active download status; keep the route lifecycle intact and only change its presentation shell.
- Nested list scrolling in duplicate results could conflict with outer sheet scrolling; retain a bounded list viewport and inspect on a phone layout.
- Existing checkout contains unrelated WIP; restrict edits and build outputs to this feature and E drive.

## Verification

- Run a deterministic severity reproduction for `WARN` before and after the change.
- Compile the Android app with Gradle caches/project build paths located on E.
- If the Galaxy ADB device is connected, inspect targeted sheet surfaces and warning rows; otherwise report that device verification was unavailable.
