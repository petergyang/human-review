---
name: review-photo
description: Open an image or folder of photos/screenshots in the browser as a contact sheet and lightbox so the user can mark Keep/Reject picks and drop (x, y) pin comments, then send the batch back to your agent. Use when reviewing thumbnails, screenshots, generated images, or a camera-roll folder.
---

# review-photo

Open an image or a folder in `human-review`'s Photo Stage. Look at the photos first and suggest what to do with them (`checks`). The user steps through your suggestions, accepting or commenting on each. They can also mark any photo Keep or Reject and click a spot to pin a comment.

## Using MCP (preferred when configured)

If the `human-review` MCP server is connected:
1. `open_review({ target: "<image-or-folder-path>", mode: "photo", title?, checks? })`
2. `get_review_feedback({ target, wait_seconds: 120 })` until `status: "feedback"` or `status: "closed"`.
3. Act on `checks`, `triage.keep`, `triage.reject`, and `comments` (with normalized `x`, `y` coordinates from `0..1` top-left), then call `ack_review_feedback({ target })`.

## Using the CLI

1. Open an image or folder:
   ```sh
   npx -y human-review path/to/photos/ --mode photo --checks checks.json
   ```
2. Wait for feedback:
   ```sh
   npx -y human-review poll path/to/photos/
   ```
3. Act on the picks and pinned notes, then acknowledge:
   ```sh
   npx -y human-review poll path/to/photos/ --ack
   ```

## Suggestions

```json
[
  { "label": "Pick one of 3 portraits", "note": "I would keep the first. It has the sharpest eyes.", "keep": ["a.jpg"], "remove": ["b.jpg", "c.jpg"] },
  { "label": "Tighten the crop on the bicycle", "note": "Cuts the empty street on the right.", "files": ["d.jpg"], "crop": { "x": 0, "y": 0.3, "w": 0.55, "h": 0.7 } }
]
```

Use file names from the folder. `keep` is your recommendation: the user sees every photo in `keep` and `remove` side by side and can pick differently. For any crop, always give `crop`, the part to keep as fractions of the photo's width and height from the top left, so the user sees it drawn on the photo and can drag it. The batch returns `crop` as the user left it: use that one, not yours. Name the subject in the label and put the reason in `note`.

## Batch shape

```json
{
  "status": "feedback",
  "mode": "photo",
  "target": "/abs/path/to/photos",
  "approved": false,
  "summary": { "total": 6, "keep": 2, "reject": 1, "unmarked": 3 },
  "triage": { "keep": ["hero-2.png", "hero-5.png"], "reject": ["hero-1.png"], "unmarked": ["hero-3.png", "hero-4.png", "hero-6.png"] },
  "checks": [
    { "id": "k_1", "label": "Tighten the crop", "files": ["hero-5.png"], "status": "approved" }
  ],
  "comments": [
    { "id": "c_1", "file": "hero-2.png", "x": 0.482, "y": 0.215, "feedback": "Tighten the crop above the headline" }
  ],
  "overall_note": "Ship hero-2 as the thumbnail"
}
```

## Rules

- Coordinates `x` and `y` are normalized `0..1` from top-left (`0.5, 0.5` is dead center).
- `checks`: carry out `approved` ones, using the `keep` and `remove` lists in the batch, which are the user's picks and may differ from yours, change `commented` ones as the comment with the matching `suggestion` says, and leave `unreviewed` ones alone. For an approved `remove`, move the files to the Trash.
- Never move or delete any other rejected file unless the user explicitly asks you to delete or move them.
- Stop polling on `{"status": "closed"}`.
