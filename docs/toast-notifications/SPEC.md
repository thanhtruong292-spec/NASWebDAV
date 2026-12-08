# Shared app toast notifications

## Goal
Provide a reusable Compose toast host for transient in-app feedback, based on the supplied toast reference and the app's existing AMOLED theme.

## Behavior
- Show up to three recent notifications in a bottom stack, with a timed progress indicator.
- Expand and pause timers while the stack is hovered or focused; support dismiss by swipe, Escape, or a labeled dismiss button.
- Offer Undo only when the caller supplies a real undo callback; show an Undone state after it succeeds.
- Respect reduced motion and Material theme colors.
- Expose notifications through the Activity-scoped `GlobalUiViewModel` and render above the app navigation.

## Scope
This adds a shared host and API. Existing Android system toasts outside migrated call sites keep their current behavior.
