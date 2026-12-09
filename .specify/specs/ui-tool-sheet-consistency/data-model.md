# Data Model: UI Tool Sheet Consistency

This change does not alter persisted data.

- **SystemLog**: Existing local/remote record with `type`, `module`, `message`, and timestamp. UI derives a canonical display severity from `type`; it does not rewrite the stored value.
- **Tool sheet**: Presentation of an existing workflow and its state/actions. No new entity or state transition is introduced.
