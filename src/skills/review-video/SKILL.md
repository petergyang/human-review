---
name: review-video
description: Open a local video file (.mp4, .mov, .webm) in the browser for frame-accurate review with timestamped comments, optional scene bands, and points for review, talk each one through with their agent, and have all the changes made at once. Use when the user wants to review a video cut, draft, intro, or clip.
---

# review-video

Open any local video in the browser using `human-review`'s Video Stage so the user can scrub frame by frame, click any moment to comment on it, click the picture to pin a comment to a spot, step through the points you suggest they check (`checks`), or approve the cut, and drag across the film to comment on a stretch. You answer under each comment, then make every change at once.

## Using MCP (preferred when configured)

If the `human-review` MCP server is connected:
1. `open_review({ target: "<path/to/video.mp4>", mode: "video", title?, scenes?, checks? })`
2. Call `get_review_feedback({ target, wait_seconds: 120 })` again and again until `status: "closed"`.
3. On `status: "message"`, answer with `reply_to_comments({ target, replies: [{ id, text }] })`. Edit nothing yet.
4. On `status: "feedback"`, make the changes, render the next cut to the same file path, call `reply_to_comments` with what you did (add `t` if the spot moved), then `ack_review_feedback({ target })`.

## Using the CLI

1. Open the video (optionally pass `--scenes` and `--checks` JSON files):
   ```sh
   npx -y human-review path/to/draft.mp4 --mode video
   ```
   Optional flags: `--title "Intro cut v2" --scenes scenes.json --checks checks.json --fps 30`.
2. Wait for feedback:
   ```sh
   npx -y human-review poll path/to/draft.mp4
   ```
3. Answer messages as they come (below). On `status: "feedback"`, make the changes, render the updated file, reply to each comment, then acknowledge:
   ```sh
   npx -y human-review poll path/to/draft.mp4 --ack
   ```

## Talking it through first

The user's comments reach you as they write them, as `status: "message"`. **Edit nothing yet.** Answer every message, then poll again without `--ack`:

```sh
npx -y human-review reply <target> c_1 "I'll cut the pause to half a second." c_2 "Two options: 1. ... 2. ..."
```

- They ask for a change: say in a sentence or two what you will do.
- They ask a question or want ideas: look at the exact spot, then offer two or three short numbered options.
- `thread` holds what was said so far. Answer the last entry.

`status: "feedback"` means the user pressed **Make changes**. Do what each comment's `thread` settled on, then reply under each comment with what you did, then acknowledge. If a spot sits at another time in the new cut, write `c_1@14.2` so clicking the comment jumps there. Put `--open` right after the reply to a comment you left alone because it still needs an answer.

## Batch shape

```json
{
  "status": "feedback",
  "mode": "video",
  "target": "/abs/path/to/draft.mp4",
  "approved": false,
  "comments": [
    { "id": "c_1", "t": 12.4, "timecode": "0:12.40", "scene": "s2", "feedback": "Tighten the pause before this cut" },
    { "id": "c_2", "t": 18.2, "timecode": "0:18.20", "x": 0.82, "y": 0.11, "feedback": "Move this logo down a bit" }
  ],
  "overall_note": "Music feels a touch loud in the intro",
  "overall_comments": [{ "id": "c_3", "feedback": "Music feels a touch loud in the intro" }]
}
```

## Rules

- `t_end` appears when the comment covers a stretch, from `t` to `t_end`. "Cut this" on one means exactly those seconds.
- `x` and `y` appear when the user clicked the picture. They mark that spot on the frame at `t`, from 0 to 1 starting at the top-left. Look at that frame before you change anything.
- `overall_note` is about the whole video and may be dictated. `overall_comments` holds the same notes with ids, so you can reply to each. Treat numbered items in it as separate notes, read past transcription slips, and match any moments it describes to the cut.
- `checks` appear to the user as **Review**, one at a time: `[{ "t": 12.4, "label": "Train crossing", "note": "Should we hold this longer?" }]`. The user presses Enter for "Looks good" or types a comment. The batch returns each with a `status`: work on `commented` points, and leave `approved` and `unreviewed` ones as they are. Do not ask about them again.
- `approved: true` with no comments or overall note means the user clicked **Approve** — acknowledge and confirm you are done.
- Keep the output path stable across drafts so the open tab can offer the new cut. The user keeps watching the old one until they click.
- Stop polling on `{"status": "closed"}`.
