# Krill M7: AI Assistant — Task List

Goal: an optional OpenRouter-powered assistant that helps navigate and organise the library. **It can never change files without the user approving a change plan.** Read PROJECT.md 6.12 and CLAUDE.md rules 11 and 12 first.

Prerequisites: M6 complete. No real OpenRouter calls in CI; use a mock server.

## T7.1 Settings and key storage
- Enter, test, replace and delete an OpenRouter API key.
- Encrypted at rest using `APP_SECRET_KEY`; never returned to clients (show last four characters); never logged.
- Model picker from OpenRouter's models API, filtered to models supporting tool calling, showing context length and price.
- Privacy notice; option to include file paths (off by default); setting to let the assistant change playlists and saved filters without asking (off by default).

**Acceptance:** Tests prove the key never appears in any API response or log output.

## T7.2 OpenRouter client and loop
- Chat Completions with tool calling; server-side loop with a maximum number of steps; timeouts; error handling.
- Streams replies to the client (server-sent events).
- Records tokens and estimated cost per conversation.

**Acceptance:** Loop tested against the mock, including errors and step limits.

## T7.3 Tools
- Read: search, filter, track/album/playlist details, statistics, health reports, MusicBrainz lookup.
- Navigate: open view, apply filter or sort, select tracks, show track.
- Play: play, queue, play next.
- Results paged and size-capped; tool results marked as untrusted data in the prompt.

**Acceptance:** Each tool has schema and unit tests; large results are capped.

## T7.4 Proposals
- Propose tools (tag edits, ratings in files, renames and moves, art) create change plans (M4) with source "assistant". They never apply anything.
- Approval only through the user's own client session; the model has no approve tool and approval attempts from the loop are rejected.
- Playlist and saved-filter changes also become plans unless the user has allowed them.

**Acceptance:** Security tests: the model cannot approve or apply; a prompt-injection fixture (a tag containing instructions) cannot cause any write; read-only mode blocks approval.

## T7.5 UI
- Assistant (AI) tab in the context panel and in Ctrl+K: streaming chat, tool activity shown, proposal cards with Review / Approve / Reject (reusing the M4 review dialog), pending badge, conversation list and delete, cost display.

**Acceptance:** Owner can ask "which albums are missing a year?" and "standardise these genres", review the proposal, and approve or reject it.

## Out of scope
Android assistant sheet (M11).
