# Human Review

Review AI-generated **HTML/Markdown docs**, **localhost apps**, **videos**, and **images** in your browser — talk each comment through with your agent, and have every change made at once.

[Read the full launch post](https://creatoreconomy.so/p/use-my-human-review-skill-to-edit-html-markdown-visually)

https://github.com/user-attachments/assets/7cab09c9-eaa0-4e8b-984d-2925e810b5c2

## Problem

Giving AI feedback on files in chat is painful.

Sometimes you want to change one sentence yourself. Instead, you end up typing:

> In the third paragraph, change X to Y. Cut the third card because it repeats the first one. Also rewrite the CTA.

Then the agent changes the file and you have to check whether it understood every instruction. This gets even harder when you’re reviewing a long plan, Markdown document, landing page, or multi-page website.

## How to install /human-review

The easiest way to install the skill is to paste this into ChatGPT, Claude Code, Codex, or your favorite coding agent:

```text
Install the /human-review skill globally from https://github.com/petergyang/human-review
```

You can also install it with `npx`:

```sh
# Full auto-detecting tool (/human-review)
npx -y human-review setup --global

# Or install only the modular skills you want (/review-docs, /review-video)
npx -y human-review setup --global --only docs
npx -y human-review setup --global --only video
npx -y human-review setup --global --only all

# Print ready-to-paste MCP server config (Claude, Codex, Antigravity, Cursor)
npx -y human-review setup --mcp
```

## How to use /human-review

![Human Review visual editor](assets/human-review.png)

Open an HTML or Markdown file:

```text
/human-review (your file)
```

Review a page running on localhost:

```text
/human-review (localhost URL)
```

Review a video. Step through what your agent wants you to check, or click any moment on the timeline or any spot on the picture to comment on it. Drag across the film to comment on a stretch:

```sh
npx -y human-review path/to/draft.mp4
```

Review an image. Click a spot to comment on it:

```sh
npx -y human-review path/to/image.png
```

Run as a local MCP server in Claude Code, Codex, Antigravity, or Cursor:

```json
{
  "mcpServers": {
    "human-review": {
      "command": "npx",
      "args": ["-y", "human-review", "mcp"]
    }
  }
}
```

Human Review opens the file in your browser. On a doc, type on the page to change the copy yourself. Each edit shows up on the right as a card with the old and new wording, next to your comments. Your agent sees nothing until you click **Send feedback**. Then it makes every change in one go and says what it did under each comment. Want its take on a comment first? Click **Ask agent** on that comment, and it answers without changing anything.

On a video, your agent answers each comment as you press Enter, and changes nothing until you click **Make changes**.

In Claude Code, the agent waits in the background and picks up your feedback the moment you send it. In Codex and other agents, it waits during its turn; if the turn already ended, send a message and it picks the feedback up. Closing the tab doesn't end the review. Open the page again and everything is where you left it, including a half-typed comment. End review in the menu releases the agent.

To open a file yourself, run `npx -y human-review` on its own. Choose a file or drag one in, and paste the prompt it shows you into your agent when you want answers.

Note: For HTML files, direct edits and resizes save automatically, so closing the tab doesn't undo them. Revert edits puts the file back. For Markdown and localhost pages, click Send feedback so your agent can apply them to the source.

## What this skill lets you do

- **Edit text directly and tweak basic formatting** (e.g., bold, italic). Every edit gets a card with the old and new wording, and its own Undo.
- **Make bulleted and numbered lists** — type `- ` or `1. ` at the start of a line, or press ⌘⇧8 / ⌘⇧7. Tab and Shift+Tab indent and outdent.
- **Add links** — select text and press ⌘K. ⌘K inside an existing link edits or removes it.
- **Resize images** by dragging their corner, and **move images** by dragging them to a new spot.
- **Rearrange the page** — hover any block and drag the handle on its left edge to move the whole block somewhere else.
- **Paste images** from your clipboard — file reviews save them beside the document; localhost reviews stage them for the agent to place in the app source.
- **Select a phrase and leave a comment** anchored to the exact text.
- **Comment on an image, chart, or section** by clicking the element.
- **Remove elements** without explaining the deletion in chat. Deletes and moves come with an Undo.
- **Talk a comment through.** Ask for ideas, pick one, or say it another way, all under the comment.
- **Command-click links** to review multiple pages without losing your feedback.
- **Make every change at once** instead of writing a long chat message, and click a finished comment to see its fix.

I use Human Review to edit AI-generated plans, update landing pages, review localhost apps, and remove the extra copy AI likes to add to UX.

## What’s inside

- [`cli.js`](src/cli.js) contains the `human-review`, `poll`, `reply`, `status`, and `setup` commands.
- [`server.js`](src/server.js) runs the local review session.
- [`sdk.js`](src/sdk.js) handles editing, comments, highlights, and feedback.
- [`chrome-client.js`](src/chrome-client.js) contains the visual review interface for docs.
- [`video-stage.js`](src/video-stage.js) contains the video review interface.
- [`mcp.js`](src/mcp.js) runs Human Review as an MCP server, so agents can call it as a tool.
- [`markdown.js`](src/markdown.js) renders Markdown files for review.
- [`SKILL.md`](src/SKILL.md) teaches Claude Code, Codex, and other agents how to use Human Review.

Everything runs on your computer. Human Review doesn’t require an account, cloud service, database, or API key.

## Want more great AI skills?

Check out [Behind the Craft](https://behindthecraft.com), my personal AI system with over a dozen other quality skills and courses.

Subscribe to my [YouTube channel](https://www.youtube.com/@PeterYangYT?sub_confirmation=1) and [newsletter](https://creatoreconomy.so) for practical AI tutorials and interviews.

## License

MIT
