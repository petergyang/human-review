---
name: review-docs
description: Open an HTML file, Markdown file, or localhost page in the browser so the user can edit text directly and leave anchored comments, then send the batch back to your agent. Use when the user asks to review, edit, or comment on a doc, HTML page, Markdown file, or localhost app.
---

# review-docs

Open an HTML file, Markdown file, or localhost web page in the browser using `human-review` so the user can edit text inline, rearrange blocks, paste images, and leave anchored comments — then send everything back in one structured batch.

## Using MCP (preferred when configured)

If the `human-review` MCP server is connected, use its tools directly:
1. `open_review({ target: "<file-or-localhost-url>", mode: "docs" })`
2. `get_review_feedback({ target, wait_seconds: 120 })` (repeat if `status: "timeout"` until `status: "feedback"` or `status: "closed"`)
3. Apply every edit and comment, then call `ack_review_feedback({ target })`.

## Using the CLI

1. Open the file or localhost route:
   ```sh
   npx -y human-review <path-or-localhost-url> --mode docs
   ```
2. Wait for feedback (Claude Code: `run_in_background: true`; Codex/Cursor/others: foreground in active turn):
   ```sh
   npx -y human-review poll <path-or-localhost-url>
   ```
3. Apply the batch, then acknowledge and wait for the next pass:
   ```sh
   npx -y human-review poll <path-or-localhost-url> --ack
   ```
   Use `npx -y human-review status <target>` to check without blocking.

## Rules

- **`edits` are changes the user already made.** Carry `after` verbatim and never revert it.
- **`edits_saved: true`** means plain HTML edits are already saved on disk: re-read the file and make targeted changes only for comments.
- **`edits_saved: false`** (Markdown, localhost pages, self-rendering HTML) means you must apply every edit (`edited`, `deleted`, `moved`, `inserted`, and `after_html` formatting) to the source files yourself.
- Copy any `staged_assets` into the project's asset folder before acknowledging (`--ack` removes staged copies).
- Stop polling when you receive `{"status": "closed"}`.
