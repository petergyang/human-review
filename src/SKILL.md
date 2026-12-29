---
name: human-review
description: Open an HTML/Markdown file, localhost page, video (.mp4/.mov/.webm), or image in the browser so the user can edit it, talk through comments with you, and have every change made at once. Use when the user asks to review, edit, or comment on a file, page, video, or image in the browser.
---

# human-review

The user reviews your HTML, Markdown, localhost page, video, or image in a real browser,
talks each comment through with you, then has you make every change at once. Stage detection is automatic:
- **Docs stage:** `.html`, `.md`, or `http://localhost:...` (inline edits, block moves/deletes, anchored comments)
- **Video stage:** `.mp4`, `.mov`, `.webm`, `.m4v` (frame-accurate scrub bar, scene bands, spots to check, timestamped notes)
- **Photo stage:** `.png`, `.jpg`, `.webp`, `.gif`, `.avif` or a folder of images (comments pinned to a spot, and picks between options)

If the `human-review` MCP server is connected, you can use `open_review`, `get_review_feedback`,
`reply_to_comments`, `ack_review_feedback`, and `list_review_sessions` directly instead of shell polling.

Markdown files open rendered. Their quotes and edits reference the rendered text,
and the file itself is never touched — apply every change to the Markdown source,
keeping its formatting syntax.

## The loop

1. Write or update the HTML or Markdown file, or start the local page being reviewed.
2. Open it for the user:

   ```sh
   npx -y human-review path/to/file.html
   ```

   For a page served by a local development server, open the real route instead
   of recreating it as a separate HTML file:

   ```sh
   npx -y human-review http://localhost:3000/wiki
   ```

3. Wait for feedback. **Edit nothing while you wait.** The user is still reviewing, and
   you have no changes to make until `status: "feedback"` arrives. This command waits
   until the user sends you something from the browser, then prints it and exits:

   ```sh
   npx -y human-review poll path/to/file.html
   ```

   The command exits when the user presses the send button (Send feedback on a
   doc or photo, Make changes on a video), asks you about a comment, or ends the review.
   On a doc, comments and direct edits stay in the browser until then.
   There is nothing to re-run, no interval to poll on, and no `--timeout` to
   add. It survives the local server restarting, and feedback is saved even
   if the poll dies, so nothing is ever lost. How you wait depends on your
   harness:

   - **Claude Code:** run it with `run_in_background: true` and end your turn.
     Claude Code wakes you with the output the moment the command exits.
   - **Codex, Cursor, and everything else:** run it in the **foreground**,
     inside your active turn, and stay on it until it prints `message`,
     `feedback` or `closed`. Do not detach it or start it as a background session: nothing
     wakes you when a detached command finishes. While the review is active:
     - If the user sends a message, answer it as commentary and immediately
       resume the foreground poll in the same turn. Do not send a final
       response until the poll returns `closed` — a final
       response ends the turn and kills the wait.
     - If your shell tool caps command duration, pass `--timeout` a little
       under the cap and run bounded polls back to back in the same active
       turn until one returns something else.

     Know the limit: this is reliable only while your turn stays active. A
     turn that has already ended is not woken when the user writes; the
     user has to message you, and you then run `status` and `poll` to pick
     the batch up. There is no integration that resumes an ended task when
     the poll exits.

   If it prints `{"status":"closed"}`, the review is over: the user ended it,
   closed the tab a good while ago, or never had one open (`reason` says which). Stop and do
   not start another poll. `unsent` counts feedback they left behind; if it is
   not zero, tell the user in one line that it is saved and comes back
   when they open the page again. `{"status":"superseded"}` means a newer poll of
   yours owns the wait — stop this one silently. `{"status":"timeout"}` only
   appears after 12 hours; run `status` and start the wait again if the
   review is still open.

4. **`status: "message"`: talk, don't edit.** The user wants your answer to a
   comment before deciding: on a doc they pressed Ask agent, on a video they wrote
   a comment. Do not touch the file or its source, even if they ask for a change. Answer every message under its comment, then start the
   poll again without `--ack`:

   ```sh
   npx -y human-review reply path/to/file.html c_1 "I'll cut the second sentence." c_2 "Two options: 1. ... 2. ..."
   ```

   If they ask for a change, say in a sentence or two what you will do. If
   they ask a question or want ideas, look at the exact spot first, then offer
   two or three short numbered options. `thread` holds what was said so far;
   answer its last entry.

5. **`status: "feedback"`: make the changes.** The user pressed the send button.
   Apply everything in the batch, doing what each comment's `thread` settled
   on. Then reply under each comment with what you did, one short line each,
   and start the next poll with `--ack`, which marks this batch done:

   ```sh
   npx -y human-review poll path/to/file.html --ack
   ```

To make clicking a comment jump to its fix, add where the fix is to the id:
`c_1@14.2` for seconds into the new cut of a video, or
`c_1@"a few words of the new text"` in a doc. Put `--open` right after the reply to a comment
you left alone because it still needs the user's answer.

Repeat 3–5 until the user says they are done.

Not sure whether feedback is already waiting — say, at the start of a new turn
with no poll running? This answers instantly without blocking:

```sh
npx -y human-review status path/to/file.html
```

It prints `{"status": "feedback-waiting"}` or `{"status": "message-waiting"}`
when something is ready for a poll,
plus counts of unsent comments and edits still in the browser.

## What you get

One batch covers every page the user visited, grouped by file or localhost URL.

```json
{
  "status": "feedback",
  "pages": [
    {
      "file": "/abs/path/to/page.html",
      "edits_saved": true,
      "comments": [
        { "id": "c_1", "kind": "selection", "quote": "the exact text they selected",
          "anchor": { "prefix": "...", "quote": "...", "suffix": "..." },
          "feedback": "what they want changed" }
      ],
      "edits": [
        { "label": "Problem body", "kind": "edited",
          "before": "the original wording",
          "after": "their exact new wording",
          "after_html": "their exact new wording with <strong>formatting</strong>" }
      ]
    }
  ],
  "overall_note": "feedback not tied to any one spot",
  "overall_comments": [
    { "id": "c_2", "file": "/Users/you/plan.html", "feedback": "the same feedback, with an id to reply to", "thread": [] }
  ]
}
```

## Rules

- **`edits` are changes the user already made.** `after` is their exact wording —
  carry it across verbatim and never revert it. If the HTML was generated from
  something else (MDX, Markdown, a template), apply `after` to the **source** too,
  or their fix disappears on the next build.
- **`edits_saved: true` means those edits are already in the file on disk.**
  Plain HTML files autosave as the user types, so your copy of the file is
  stale. Those rows need no action: do not re-apply them. Re-read the file
  before touching it, work on the comments, and leave every edited block
  exactly as it is on disk; never regenerate it from what you wrote earlier,
  or their work disappears. `edits_saved: false` (Markdown, localhost pages,
  self-rendering HTML) means the edits exist only in this batch: apply them
  to the source yourself.
- An edit with `kind: "deleted"` means the user removed that whole block:
  delete it from the source too, without asking why.
- An edit marked `truncated: true` had its text cut at 200k characters; read
  the block from the page itself rather than from `after_html`.
- When `before_html`/`after_html` are present, the user changed formatting
  (bold, italic, underline, links) as well as or instead of words. Use the
  HTML version to carry the formatting into the source, translated to its
  syntax (for example, `<strong>` to `**` in Markdown/MDX).
  `formatting_only: true` means the words did not change: apply `after_html`
  and never write `after` back as plain text, or you strip the formatting.
- A page with `kind: "url"` was edited directly in the review UI. Its `file`
  and `url` fields name the localhost route, not a writable file. Find the
  matching project source (such as MDX, TSX, or a template), apply every edit
  and deletion there, then acknowledge so the route reloads. Never write the
  rendered HTTP response back into the app.
- When an edit's `after_html` contains `<img src="assets/...">`, the user pasted
  an image: the file already exists in an `assets/` folder next to the reviewed
  file. Keep that relative path — in Markdown, reference it as
  `![](assets/...)`. Never regenerate or inline the image.
- On a localhost page, a pasted image arrives under `staged_assets`. Copy its
  local `path` into the app's appropriate asset folder, replace the temporary
  preview URL in `after_html`, and preserve the image at the user's insertion
  point. Never leave the temporary preview URL in source.
- An edit with `kind: "moved"` means the user relocated that whole block.
  Reposition it in the source without rewriting its content: it now sits right
  after the block whose text starts with `moved_after`, and right before the
  block whose text starts with `moved_before` (both are clipped to 90
  characters and may end in `…`). An empty `moved_after` means it is now the
  first block in its container.
- An edit with `kind: "inserted"` is a new block the user added, for example
  a bullet typed after pressing Enter. Add `after` (or `after_html`) to the
  source as its own block, right after the block whose text starts with
  `inserted_after` and right before the one starting with `inserted_before`.
  Leave its neighbors as they are; they get their own rows if they changed.
- Find each comment by its `quote`. It is the **rendered** text the user
  selected, so in Markdown or templated HTML it may span formatting syntax or
  tags; `anchor.prefix` and `anchor.suffix` give the surrounding text to
  disambiguate.
- `kind: "element"` points at a whole block, so `quote` is its label, not body text.
- `slide` means the page is a slide deck: `{ number, total, title }` is the slide the
  user was looking at, counting the cover as 1. Work on that slide. Go by `title`
  if the deck has been reordered since.
- Copy any `staged_assets` files before you ack: `--ack` deletes them.
- A batch with only an `overall_note` has an empty `pages` array.
- Fix every page in `pages`, not just the first.
- **Reply under the comments, not only in chat.** The user is looking at the
  review. A doc reloads on its own the moment you save the file. A new cut of a
  video waits for the user's click, so render it once per batch.
- In a video, `t_end` means the comment covers the stretch from `t` to `t_end`.

## Better edit labels (optional)

Name the sections you author and the user's edit list uses your names instead of
guessing from the DOM:

```html
<p data-block="Problem body">…</p>
<div data-container="Metrics callout">…</div>
```

`data-block` names a region for the edit list. `data-container` also makes the block
clickable as a comment target.
