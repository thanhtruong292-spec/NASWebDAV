# Search autocomplete #429

## Goal
Apply the supplied autocomplete interaction and visual style to every app search field while preserving each field's current search behavior.

## Existing insertion points
- Dashboard global NAS search: `searchInput` and `searchBtn` in `app/src/main/assets/html5/index.html`; Enter and button submit through the existing `search` bridge in `app.js`.
- Files search/filter: `fileSearchInput` in the same HTML file; input filters/loads the current file page and Enter submits a global NAS search through existing `app.js` handlers.
- No additional text-entry search fields were found in the Compose UI; other search icons are actions or filter chips.

## Behavior
- Both fields use one scoped autocomplete style and keyboard interaction: up/down selection, Enter to choose a suggestion, Escape to close, and Ctrl+K to focus global search.
- Suggestions come from real NAS file names already rendered in the current file listing; if none match, offer the exact query as a global-search action. No sample data or additional NAS request is introduced.
- Selecting a suggestion fills the original field and leaves the existing submit/filter flow in control.
- Keep Vietnamese labels, input IDs, handlers, aria labels, and existing file filters intact. Respect reduced motion and narrow screens.

## Constraints
- Keep #408 and #436 work in `index.html` and `app.js` intact. Prefer isolated `search-429.css` and `search-429.js` assets.
- Do not add global CSS or change NAS search semantics.
- Show the focus state on the rounded search wrapper; do not add a square outline around the inner input.
