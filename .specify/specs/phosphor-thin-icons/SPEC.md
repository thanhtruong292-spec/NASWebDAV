# Phosphor Thin SVG icons

## Goal

Replace the app's existing iconography with the Phosphor Thin SVG variants from the linked All SVG Icons Phosphor pack. Keep icons as vector source; do not use raster images or network-loaded icons at runtime.

## Requirements

- All interactive and decorative UI icons in native Compose, the HTML5 dashboard and video player use a mapped Phosphor Thin SVG icon.
- Icon names are mapped by meaning and documented in one registry so repeated controls stay consistent across screens.
- The exact upstream SVG code is retained locally in the app as text/vector markup and renders with the surrounding UI tint and size.
- Native Compose and HTML5 use the same icon names and visually consistent geometry.
- Accessibility labels and click behavior stay unchanged when icons are replaced.
- Launcher branding and platform-provided system chrome are documented separately if they cannot be represented as in-app Phosphor SVG controls.
- No external icon font, raster export, or runtime network request is introduced.

## Acceptance

- No Material icon glyphs or icon emoji remain in app-owned UI code/assets after the migration, except explicitly documented non-icon text.
- Every registered icon maps to a local SVG with the `-thin.svg` suffix and source/license provenance.
- A debug build succeeds and an on-device screen inspection confirms that Compose screens and the HTML5 video controls render the new SVG vectors.
