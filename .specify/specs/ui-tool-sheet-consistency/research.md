# Research: UI Tool Sheet Consistency

## Decisions

- Reuse `NasModalBottomSheet`; it already supplies the app's dark elevated surface, scrim, and shared drag handle.
- Add one compact sheet content frame and header for operational tools. The frame caps content at 90% of the current screen height, applies navigation/IME insets, and scrolls content.
- Keep list surfaces with bounded `LazyColumn` height in a fixed-height sheet rather than wrapping a weighted list in an outer scrolling column.
- Normalize `WARN` to `WARNING`, and `CRASH`/`FATAL` to error for visual severity; preserve stored log values.
- Preserve current colors and Phosphor icon tokens. Do not apply the generated color palette because this work is a consistency pass against the existing NAS Toolbox, not a product rebrand.

## Evidence and Alternatives

- The Jetpack Compose stack database returned no relevant row for two focused searches. The mobile pre-delivery rules and the existing `NasModalBottomSheet` are the verified guidance used instead.
- The committed HTML log severity function returned `info` for a `WARN` fixture; `WARNING` returned warning.
- Alternatives considered: leave each tool's custom padding/height (continues drift); make every feature a full-height route (does not match the requested Toolbox pattern); apply a global scroll wrapper to every sheet (unsafe for weighted lazy lists).
