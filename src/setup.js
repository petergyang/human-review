import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const AVAILABLE_SKILLS = ["human-review", "review-docs", "review-video", "review-photo"];

const SKILL_ALIASES = {
  "human-review": "human-review",
  full: "human-review",
  "review-docs": "review-docs",
  docs: "review-docs",
  doc: "review-docs",
  "review-video": "review-video",
  video: "review-video",
  "review-photo": "review-photo",
  photo: "review-photo",
  photos: "review-photo",
};

/**
 * Teach agents the command that will actually work here. A global install or
 * `npm link` puts `human-review` on PATH; otherwise fall back to npx, which only
 * resolves once the package is published.
 */
export function invocation(run = spawnSync) {
  const probe = process.platform === "win32" ? "where" : "which";
  const found = run(probe, ["human-review"], { encoding: "utf8", windowsHide: true });
  const resolved = found.status === 0 ? found.stdout.trim().split(/\r?\n/)[0].trim() : "";
  return resolved && !isTransientBin(resolved) ? "human-review" : "npx -y human-review";
}

export function isTransientBin(binPath) {
  const segments = binPath.split(/[\\/]/);
  return segments.includes("_npx") || segments.includes("node_modules");
}

export function shellQuote(arg) {
  const text = String(arg);
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `"${text.replaceAll('"', '\\"')}"`;
}

/** Resolve a comma-separated --only value into canonical skill folder names. */
export function resolveSkillSelection(only) {
  if (!only) return ["human-review"];
  const tokens = Array.isArray(only)
    ? only.flatMap((v) => String(v).split(","))
    : String(only).split(",");
  const cleaned = tokens.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!cleaned.length) return ["human-review"];
  if (cleaned.includes("all")) return [...AVAILABLE_SKILLS];

  const out = [];
  for (const token of cleaned) {
    const mapped = SKILL_ALIASES[token];
    if (!mapped) {
      throw new Error(`Unknown skill "${token}". Choose from: docs, video, photo, human-review, or all.`);
    }
    if (!out.includes(mapped)) out.push(mapped);
  }
  return out;
}

/** Read the full human-review skill or one of the modular review-* skills. */
export function readSkill(name = "human-review") {
  if (name === "human-review") return fs.readFileSync(path.join(here, "SKILL.md"), "utf8");
  return fs.readFileSync(path.join(here, "skills", name, "SKILL.md"), "utf8");
}

export const skillFor = (cmd, name = "human-review") => readSkill(name).replaceAll("npx -y human-review", cmd);

/** Ready-to-paste MCP server config for Claude Code, Codex, Antigravity, and Cursor. */
export function mcpConfigSnippet(cmd = invocation()) {
  const isNpx = cmd.startsWith("npx ");
  const entry = isNpx ? { command: "npx", args: ["-y", "human-review", "mcp"] } : { command: "human-review", args: ["mcp"] };
  return JSON.stringify({ mcpServers: { "human-review": entry } }, null, 2);
}

const CODEX_BLOCK = `
## Reviewing files, media, and localhost pages with human-review

Open an HTML/Markdown file, localhost URL, video (.mp4/.mov/.webm), image, or photo folder for review with
\`npx -y human-review <target>\` (stage auto-detects; pass \`--mode docs|video|photo\` to override).
If the \`human-review\` MCP server is connected, prefer \`open_review\`, \`get_review_feedback\`, and \`ack_review_feedback\`.
Otherwise run \`npx -y human-review poll <target>\` in the foreground, inside your active
turn, and stay on it until it prints \`{"status":"feedback"}\` or
\`{"status":"closed"}\`. Do not detach it or start it as a background
session: nothing wakes you when a detached command finishes. While the review
is active, answer any incoming user message as commentary and immediately
resume the foreground poll in the same turn; do not send a final response
until the poll returns feedback or closed, because a final response ends the
turn and kills the wait. If your shell tool caps command duration, pass
\`--timeout\` a little under the cap and run bounded polls back to back in
the same active turn. Apply the batch, then run the poll again with
\`--ack\`. This is reliable only while the turn stays active: a turn that
already ended is not woken by Send, and the user has to message you, after
which \`status\` and \`poll\` pick the batch up.
\`{"status":"closed"}\` means the review is over (ended, tab closed, or none
open); do not poll again, and if its \`unsent\` counts are not zero, tell the user
in one line. \`{"status":"superseded"}\` means a newer poll of yours owns the
wait; stop this one silently. \`npx -y human-review status <target>\` reports
instantly whether feedback is already waiting, without blocking.

For docs and localhost pages, the batch groups feedback by page under \`pages\`. Items
under \`edits\` are changes the user already made: \`after\` is their exact wording,
so carry it across verbatim and never revert it — and if the HTML was generated
from MDX or Markdown, apply it to the source too. Markdown files open rendered
and are never written by human-review: apply their comments and edits to the
Markdown source, keeping its syntax. For a localhost page, direct edits and deletions
arrive with \`kind: "url"\`; find and update the matching MDX, TSX, template, or
component source. A page with \`edits_saved: true\` already has those edits on disk:
re-read the file and make targeted changes only for comments. Honor \`kind: "inserted"\`,
\`"moved"\`, \`"deleted"\`, \`formatting_only: true\` (apply \`after_html\`), and pasted images
(\`assets/\` or \`staged_assets\` before \`--ack\`). For videos, batches include timestamped
\`comments\` (\`t\`, \`timecode\`, \`scene\`) and \`approved\`. For photos, batches include
\`triage\` (\`keep\`, \`reject\`, \`unmarked\`) and normalized \`(x, y)\` pinned \`comments\`.
`;

const BLOCK_START = "<!-- human-review:start -->";
const BLOCK_END = "<!-- human-review:end -->";
/** The heading an older setup wrote, before the block carried markers. */
const LEGACY_HEADING = "## Reviewing files and localhost pages with human-review";

export function mergeAgentsBlock(existing, block) {
  const marked = `${BLOCK_START}\n${block.trim()}\n${BLOCK_END}\n`;
  if (!existing) return { text: marked, action: "created" };
  const start = existing.indexOf(BLOCK_START);
  const end = existing.indexOf(BLOCK_END, start === -1 ? 0 : start);
  if (start !== -1 && end !== -1) {
    const tail = existing.slice(end + BLOCK_END.length).replace(/^\n/, "");
    const text = `${existing.slice(0, start)}${marked}${tail}`;
    return { text, action: text === existing ? "current" : "updated" };
  }
  const head = existing.indexOf(LEGACY_HEADING);
  if (head !== -1) {
    const next = existing.indexOf("\n## ", head + LEGACY_HEADING.length);
    const stop = next === -1 ? existing.length : next + 1;
    return { text: `${existing.slice(0, head)}${marked}${existing.slice(stop)}`, action: "updated" };
  }
  if (existing.includes("human-review")) return { text: existing, action: "custom" };
  return { text: `${existing.trimEnd()}\n\n${marked}`, action: "updated" };
}

export function installSkills(cwd, { global: isGlobal = false, home = os.homedir(), only = null, mcp = false } = {}) {
  const done = [];
  const cmd = invocation();
  const selected = resolveSkillSelection(only);

  const skillRoots = isGlobal
    ? [
        ["Claude Code", path.join(home, ".claude")],
        ["Codex", path.join(home, ".codex")],
        ["Shared agents", path.join(home, ".agents")],
      ]
    : [["Claude Code", path.join(cwd, ".claude")]];

  for (const skillName of selected) {
    const content = skillFor(cmd, skillName);
    for (const [agent, base] of skillRoots) {
      const skillFile = path.join(base, "skills", skillName, "SKILL.md");
      fs.mkdirSync(path.dirname(skillFile), { recursive: true });
      fs.writeFileSync(skillFile, content);
      done.push(`${agent} skill  ${skillFile}${isGlobal ? "   (all projects)" : ""}`);
    }
  }

  if (!isGlobal) {
    const agents = path.join(cwd, "AGENTS.md");
    const existing = fs.existsSync(agents) ? fs.readFileSync(agents, "utf8") : "";
    const { text, action } = mergeAgentsBlock(existing, CODEX_BLOCK.replaceAll("npx -y human-review", cmd));
    if (action === "custom") done.push("AGENTS.md mentions human-review in its own words — left it alone");
    else if (action === "current") done.push("AGENTS.md already current   (Codex)");
    else {
      fs.writeFileSync(agents, text);
      done.push(`${action === "created" ? "Created" : "Updated"} AGENTS.md   (Codex)`);
    }
  }

  done.push("", `Agents will be told to run: ${cmd}`);
  done.push("Modular install: run with --only docs,video,photo or --only all.");
  done.push("MCP server: run `human-review setup --mcp` for Claude, Codex, Antigravity, and Cursor config.");

  if (mcp) {
    done.push("", "MCP config (paste into your client's MCP settings):", mcpConfigSnippet(cmd));
  }
  return done;
}
