---
name: review-docs
description: Open an HTML file, Markdown file, or localhost page in the browser so the user can edit text directly and leave anchored comments, talk each one through with their agent, and have all the changes made at once. Use when the user asks to review, edit, or comment on a doc, HTML page, Markdown file, or localhost app.
---

# review-docs

Open an HTML file, Markdown file, or localhost web page in the browser using `human-review` so the user can edit text inline, rearrange blocks, paste images, and leave anchored comments. Everything stays in the browser until the user presses **Send feedback**. **Edit nothing before that.**

## Using MCP (preferred when configured)

If the `human-review` MCP server is connected, use its tools directly:
1. `open_review({ target: "<file-or-localhost-url>", mode: "docs" })`
2. `get_review_feedback({ target, wait_seconds: 120 })` (repeat until `status: "closed"`)
3. On `status: "message"`, answer with `reply_to_comments({ target, replies: [{ id, text }] })`. Edit nothing yet.
4. On `status: "feedback"`, apply every edit and comment, call `reply_to_comments` with what you did, then `ack_review_feedback({ target })`.

## Using the CLI

1. Open the file or localhost route:
   ```sh
   npx -y human-review <path-or-localhost-url> --mode docs
   ```
2. Wait for feedback (Claude Code: `run_in_background: true`; Codex/Cursor/others: foreground in active turn):
   ```sh
   npx -y human-review poll <path-or-localhost-url>
   ```
3. Edit nothing while you wait. Answer messages if any come (below). On `status: "feedback"`, apply the batch, reply to each comment, then acknowledge and wait for the next pass:
   ```sh
   npx -y human-review poll <path-or-localhost-url> --ack
   ```
   Use `npx -y human-review status <target>` to check without blocking.

## If the user asks you first

The user can press **Ask agent** on one comment to get your answer before sending. It arrives as `status: "message"`. **Do not touch the file or its source, even if the comment asks for a change.** Answer every message, then poll again without `--ack`:

```sh
npx -y human-review reply <target> c_1 "I'll cut the pause to half a second." c_2 "Two options: 1. ... 2. ..."
```

- They ask for a change: say in a sentence or two what you will do.
- They ask a question or want ideas: look at the exact spot, then offer two or three short numbered options.
- `thread` holds what was said so far. Answer the last entry.

`status: "feedback"` means the user pressed **Send feedback**. Do what each comment's `thread` settled on, then reply under each comment with what you did, then acknowledge. Write `c_1@"a few words of the new text"` so clicking the comment jumps to the fix. Put `--open` right after the reply to a comment you left alone because it still needs an answer.

## Rules

- **`edits` are changes the user already made.** Carry `after` verbatim and never revert it.
- **`edits_saved: true`** means plain HTML edits are already saved on disk: re-read the file and make targeted changes only for comments.
- **`edits_saved: false`** (Markdown, localhost pages, self-rendering HTML) means you must apply every edit (`edited`, `deleted`, `moved`, `inserted`, and `after_html` formatting) to the source files yourself.
- **`slide`** on a comment names the slide it is on in a deck, as `{ number, total, title }`, counting the cover as 1. Go by `title` if slides have moved.
- Copy any `staged_assets` into the project's asset folder before acknowledging (`--ack` removes staged copies).
- Stop polling when you receive `{"status": "closed"}`.
