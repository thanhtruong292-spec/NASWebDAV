# Feature Specification: UI Tool Sheet Consistency

**Feature Branch**: `ui-tool-sheet-consistency`
**Created**: 2026-12-09
**Status**: Implemented; device visual acceptance pending
**Input**: User request to audit UI consistency, make similar tool screens use the NAS Toolbox bottom-sheet style, fix the warning icon in system logs, and compact uneven layouts.

## User Scenarios & Testing

### User Story 1 - Open tools in a consistent sheet (Priority: P1)

Users open duplicate cleanup, social video download, auto backup, USB import, and livestream tools from the app and see the same compact bottom-sheet frame, title hierarchy, safe-area behavior, and scrolling pattern.

**Why this priority**: These are operational tools with similar entry points and currently mix full-screen, AlertDialog, and modal sheet presentation.

**Independent Test**: Open each tool on a phone-sized display; confirm it opens as a dismissible sheet, remains within the visible viewport, and keeps its existing actions usable.

**Acceptance Scenarios**:
1. **Given** a user opens a tool from NAS Toolbox, **When** its panel appears, **Then** its handle, header, horizontal insets, and vertical rhythm match the shared sheet pattern.
2. **Given** a tool contains more content than fits, **When** the user scrolls, **Then** the sheet remains within the viewport and every control can be reached.

### User Story 2 - Read log severity correctly (Priority: P1)

Users can distinguish warnings from informational events in both the HTML notification panel and native system-log sheet.

**Why this priority**: Mislabelled warning severity hides important NAS events.

**Independent Test**: Feed INFO, WARN, WARNING, ERROR, CRASH, and SUCCESS values through each severity presentation path and inspect label, color, filter, and icon.

**Acceptance Scenarios**:
1. **Given** a log type of `WARN` or `WARNING`, **When** it is rendered, **Then** it is presented as a warning and uses the warning icon.
2. **Given** an INFO log, **When** it is rendered, **Then** it keeps the information icon and does not appear in the warning filter.

## Edge Cases

- Tool content is taller than the available height or the keyboard is open.
- A log type is lowercase, padded with whitespace, or uses the common `WARN` alias.
- Dismissing a sheet while an operation is running must preserve the existing operation lifecycle.

## Requirements

### Functional Requirements

- **FR-001**: Operational tool panels with equivalent workflows MUST use the shared NAS modal bottom-sheet presentation.
- **FR-002**: Shared tool sheets MUST use consistent title, icon, content inset, maximum height, and scroll behavior.
- **FR-003**: Existing tool actions, state ownership, and operation lifecycles MUST remain unchanged.
- **FR-004**: Log severity parsing MUST normalize common warning aliases before choosing filter, color, and icon.
- **FR-005**: Native and HTML log surfaces MUST apply the same severity semantics.
- **FR-006**: Long sheet content MUST remain reachable within the device viewport and respect navigation/IME insets.
- **FR-007**: Status icons MUST match their meaning in every log presentation: INFO uses the information glyph, WARN/WARNING uses the warning glyph, ERROR/CRASH/FATAL uses the error glyph, and SUCCESS uses the success glyph.
- **FR-008**: Consecutive log rows MUST NOT be summarized under an icon for a different severity; severity aliases are normalized before grouping and rendering.
- **FR-009**: Icon aliases used by the UI MUST point to a Phosphor Thin glyph that matches the action or status label; equivalent operational tools MUST share the NAS Toolbox sheet frame.

### Key Entities

- **System log**: A timestamped event with type, module, and message; type is shown consistently across native and HTML UI.
- **Tool sheet**: A modal surface that presents one existing operational workflow and its current state/actions.

## Success Criteria

### Measurable Outcomes

- **SC-001**: The duplicate scan/configuration, duplicate results, social downloader, auto-backup, USB import, NAS config backup, and livestream tools all use the shared modal bottom-sheet component.
- **SC-002**: On a 360dp-wide phone, each targeted sheet stays within the available screen height and has no horizontal overflow.
- **SC-003**: `WARN` and `WARNING` produce warning severity and warning icon in both log surfaces; INFO remains informational.
- **SC-004**: Existing tool actions and dismiss/back behavior continue to work after presentation changes.
- **SC-005**: Consecutive INFO and WARN rows from the same module remain in separate groups, and both native and HTML rendering use a warning glyph for the warning row and an error glyph for error rows.
- **SC-006**: No equivalent long-running NAS tool remains in a differently sized AlertDialog or full-screen route; short confirmations may remain AlertDialogs.
- **SC-007**: The icon mapping audit finds no UI Material icon fallback or obvious action/status glyph mismatch.

## Assumptions

- The NAS Toolbox modal sheet is the canonical visual reference; current app colors and Phosphor Thin icon family remain in use.
- The project is a Jetpack Compose Android app with some HTML5 notification UI.
- `.specify` in this checkout is a legacy/custom layout without the current Spec Kit resolver scripts or constitution; the official default spec template is used and the project layout is preserved.
