# Tasks: UI Tool Sheet Consistency

- [x] T001 Add shared compact sheet content sizing and header helpers.
- [x] T002 Convert duplicate scan setup and duplicate results from AlertDialog to the shared sheet.
- [x] T003 Convert Social Extractor route presentation to the shared sheet while preserving its workflow lifecycle.
- [x] T004 Apply the shared sheet content/header helpers to Auto Backup, USB Import, NAS Config Backup, Livestream, and the other long NAS tool panels.
- [x] T005 Normalize warning severity aliases in HTML and native log views; preserve filter/color/icon semantics.
- [x] T006 Review the focused changes and compile the Android app with build/cache paths on E.
- [x] T007 Confirm ADB/platform-tools and Galaxy availability; device `R5CR61F6L3V` is connected.

## Verification

- `node --test tests/system-log-severity.test.cjs`: 2 passed.
- `:app:compileDebugKotlin`: BUILD SUCCESSFUL; Gradle cache, project cache, and temp directory are under `NASWebDAV-build-flat` on E:.
- `git diff --check` on the UI and log-severity paths: passed (Git printed only LF/CRLF conversion notices).
- Galaxy visual inspection was unavailable because the SDK at `NASWebDAV-build-flat/sdk` does not contain `platform-tools`, `adb` is not installed/discoverable, and Windows currently enumerates no Samsung/Android device.

## Phase 1: Convergence

- [ ] T008 Inspect sheet sizing, scrolling, touch targets, and the WARN row on a connected Galaxy; confirm the phone-sized acceptance scenarios. The latest app launch showed a blank gradient, then Android Photo Picker became the top activity, so the target screens were not reached.

## Phase 2: Icon and panel convergence

- [x] T009 Add a regression test for mixed-severity logs from one module, then group by normalized module/severity and use one native severity-icon resolver.
- [x] T010 Audit Phosphor Thin aliases used by UI actions/statuses; fix confirmed semantic mismatches and verify HTML severity glyphs.
- [x] T011 Convert remaining long-running NAS operation panels to the shared bottom-sheet frame; keep brief confirmation prompts as AlertDialogs.
- [x] T012 Rebuild the latest APK and install it on the connected Galaxy without clearing app data.
- [ ] T013 Visually inspect the changed sheets and system-log icons on the Galaxy after reaching the target app screens.
- [x] T014 Recheck unique native log group keys when multiple severity groups share a module and timestamp.
- [ ] T015 Install the follow-up APK containing collision-proof log keys after the Galaxy reconnects to ADB.

## Phase 2 Verification

- `node --test tests/system-log-severity.test.cjs`: 2 passed.
- `:app:testDebugUnitTest --tests com.nas.naswebdav.ui.dialogs.SystemLogGroupingTest`: BUILD SUCCESSFUL; mixed INFO/WARN records remain in separate groups.
- `:app:assembleDebug`: BUILD SUCCESSFUL; all Gradle caches and temporary build paths remained on E:.
- `adb install -r app/build/outputs/apk/debug/app-debug.apk`: Success; installed `1.3.227 (nogit)`, versionCode 227, with existing app data retained.
- Focused `git diff --check`: passed; Git emitted only line-ending conversion notices.
- Device visual inspection remains incomplete: the launch capture showed only the gradient background, and the Android Photo Picker became the top activity before the target screens could be opened.
- A follow-up review found that module + severity + timestamp was not a collision-proof LazyColumn key. The group key now includes the database ID of its first log, and a repeated-timestamp INFO/WARN/INFO regression case is covered.
- Follow-up verification: `:app:testDebugUnitTest --tests com.nas.naswebdav.ui.dialogs.SystemLogGroupingTest :app:assembleDebug` BUILD SUCCESSFUL; 2 Kotlin regression tests passed and the updated APK was generated on E:. The Galaxy was not present in `adb devices`, so this follow-up APK is not yet installed.
