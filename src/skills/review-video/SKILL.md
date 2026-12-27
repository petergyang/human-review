---
name: review-video
description: Open a local video file (.mp4, .mov, .webm) in the browser for frame-accurate review with timestamped comments, optional scene bands, and points for review, then send all notes back to your agent. Use when the user wants to review a video cut, draft, intro, or clip.
---

# review-video

Open any local video in the browser using `human-review`'s Video Stage so the user can scrub frame by frame, click any moment to comment on it, click the picture to pin a comment to a spot, step through the points you suggest they check (`checks`), or approve the cut — and send the whole batch back to your agent.

## Using MCP (preferred when configured)

If the `human-review` MCP server is connected:
1. `open_review({ target: "<path/to/video.mp4>", mode: "video", title?, scenes?, checks? })`
2. `get_review_feedback({ target, wait_seconds: 120 })` until `status: "feedback"` or `status: "closed"`.
3. Apply the notes, render the next cut to the same file path (the browser reloads automatically), then call `ack_review_feedback({ target })`.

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
3. Apply the timestamped notes, render the updated file, then acknowledge:
   ```sh
   npx -y human-review poll path/to/draft.mp4 --ack
   ```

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
  "overall_note": "Music feels a touch loud in the intro"
}
```

## Rules

- `x` and `y` appear when the user clicked the picture. They mark that spot on the frame at `t`, from 0 to 1 starting at the top-left. Look at that frame before you change anything.
- `overall_note` is about the whole video and may be dictated. Treat numbered items in it as separate notes, read past transcription slips, and match any moments it describes to the cut.
- `checks` appear to the user as **Review**, one at a time: `[{ "t": 12.4, "label": "Train crossing", "note": "Should we hold this longer?" }]`. The user presses Enter for "Looks good" or types a comment. The batch returns each with a `status`: work on `commented` points, and leave `approved` and `unreviewed` ones as they are. Do not ask about them again.
- `approved: true` with no comments or overall note means the user clicked **Approve** — acknowledge and confirm you are done.
- Keep the output path stable across drafts so the open browser tab reloads the new cut automatically.
- Stop polling on `{"status": "closed"}`.
