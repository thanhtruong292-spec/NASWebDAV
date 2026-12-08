# System log notification center #074

## Goal
Consolidate every HTML5 system-log surface into one notification bell dropdown in the top bar, using the supplied #074 visual language and keeping real NAS log data and actions intact.

## Insertion points
- `#dashLogsCard` in `app/src/main/assets/html5/index.html`, used on the Dashboard and rendered from `state.logs`.
- `#logsModal` in the same HTML file, opened from Dashboard “Xem thêm” and the Nhật ký NAS app entry.
- All log entry points will open the one top-bar bell dropdown; the dashboard card and modal will be removed.
- `style.css` provides the existing dark theme tokens. Component styles will live in an isolated #074 stylesheet.

## Requirements
- Use a rounded dropdown, compact severity marks, a count badge, pill filters and the reference motion for real new log arrivals.
- Preserve the real log fields (`type`, `module`, `time`, `message`), newest-first ordering, severity filters, refresh and clear actions.
- Route the Dashboard “Xem thêm” and Nhật ký NAS app entry to the same bell dropdown; do not leave duplicate log panels on other screens.
- Use severity to distinguish rows; do not invent unread/read state, sample notifications or fake events.
- Keep style selectors inside `.u074`, use existing theme tokens, remain usable on narrow screens and disable nonessential motion with `prefers-reduced-motion`.
- Preserve accessible button behavior and labels. The bell opens/closes by keyboard, Escape closes it and restores focus, and outside click dismisses it. The log list is read-only.
- Opening the log blurs and dims the surrounding app, blocks background input and hides the Android app navigation. Dismissing the log restores the previous screen.
- The same panel can expand to fill the app viewport and shrink again while preserving the selected filter and scroll position. Back or Escape shrinks an expanded panel first. A visible close button dismisses either mode.
- Match the visible bell disc and touch target to the adjacent account control at all widths.

## Acceptance checks
- Only one HTML5 system-log interface remains: the top-bar notification dropdown.
- It renders real log rows with severity and time visible; app entry points open the same dropdown.
- A newly received log animates into the top of an open list and triggers the bell/badge motion; initial rendering does not pretend a log is new.
- Reduced motion removes the entry, bell and badge animations.
- `:root` theme variables are reused. This project currently provides a dark palette only; no separate light theme is introduced.
