#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureServer, openBrowser, pollOnce, readStatus, request } from "./client.js";
import { runMcpServer } from "./mcp.js";
import { canonicalTarget } from "./paths.js";
import { installSkills, mcpConfigSnippet, shellQuote } from "./setup.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));

const HELP = `human-review ${pkg.version}

  human-review                        Open the start screen, to pick or drop in a file
  human-review <target> [options]     Open a doc, localhost URL, video, image, or photo folder for review
      --mode <docs|video|photo>    Override automatic stage detection
      --title <text>               Display title for the review header
      --scenes <file.json>         Video scene bands JSON file
      --checks <file.json>         Suggestions to review, for a video or photos
      --no-open                    Start the session and print the URL without opening a browser
  human-review poll <target>          Wait for the user: prints a message to answer or a batch of changes, as JSON
      --ack                        Acknowledge the last batch, then wait for the next
      --timeout <secs>             Give up with {"status":"timeout"} after this long (default: keep waiting)
  human-review reply <target> <id> "<text>" [<id> "<text>" ...]
                                      Answer comments; the user sees it under each one
      --open                       After a reply: leave that comment open, because it needs an answer
      <id>@<seconds>               Say where the fix is in the new cut of a video
      <id>@"new words"             Say where the fix is in a doc
  human-review status <target>        Report whether feedback is waiting, without blocking
  human-review ack <target>           Acknowledge the latest feedback batch without blocking
  human-review mcp                    Run the stdio MCP server (for Claude, Codex, Antigravity, Cursor)
  human-review setup [options]        Install skills for Claude Code, Codex, and shared agents
      --global, -g                 Install globally instead of only in this project
      --only <list>                Pick modular skills: docs, video, photo, human-review, or all
      --mcp                        Print the ready-to-paste MCP server config JSON

Everything runs locally. No account, no cloud, no database.
`;

// ------------------------------------------------------------------ helpers

function readJsonFlag(filePath, label) {
  let raw;
  try {
    raw = fs.readFileSync(path.resolve(filePath), "utf8");
  } catch (err) {
    throw new Error(`Could not read ${label} file ${filePath}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in ${label} file ${filePath}`);
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed[label])) return parsed[label];
  throw new Error(`${label} file must contain a JSON array or {"${label}": [...]}`);
}

function parseOpenArgs(args) {
  const parsed = { target: "", mode: "", title: "", scenesFile: "", checksFile: "", fps: 0, openBrowser: true };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--mode") parsed.mode = String(args[(i += 1)] || "");
    else if (arg.startsWith("--mode=")) parsed.mode = arg.slice("--mode=".length);
    else if (arg === "--title") parsed.title = String(args[(i += 1)] || "");
    else if (arg.startsWith("--title=")) parsed.title = arg.slice("--title=".length);
    else if (arg === "--scenes") parsed.scenesFile = String(args[(i += 1)] || "");
    else if (arg.startsWith("--scenes=")) parsed.scenesFile = arg.slice("--scenes=".length);
    else if (arg === "--checks") parsed.checksFile = String(args[(i += 1)] || "");
    else if (arg.startsWith("--checks=")) parsed.checksFile = arg.slice("--checks=".length);
    else if (arg === "--fps") parsed.fps = Number(args[(i += 1)]);
    else if (arg.startsWith("--fps=")) parsed.fps = Number(arg.slice("--fps=".length));
    else if (arg === "--no-open") parsed.openBrowser = false;
    else if (!arg.startsWith("-") && !parsed.target) parsed.target = arg;
  }
  return parsed;
}

function parsePollArgs(rest) {
  const parsed = { file: "", ack: false, timeoutSecs: 0 };
  let sawTimeout = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--ack") parsed.ack = true;
    else if (arg === "--timeout") {
      sawTimeout = true;
      parsed.timeoutSecs = Number(rest[(i += 1)]);
    } else if (arg.startsWith("--timeout=")) {
      sawTimeout = true;
      parsed.timeoutSecs = Number(arg.slice("--timeout=".length));
    } else if (!arg.startsWith("-") && !parsed.file) parsed.file = arg;
  }
  if (sawTimeout && (!Number.isFinite(parsed.timeoutSecs) || parsed.timeoutSecs <= 0)) {
    throw new Error("--timeout wants a number of seconds, e.g. --timeout 300");
  }
  return parsed;
}

function parseSetupArgs(rest) {
  const parsed = { global: false, only: null, mcp: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--global" || arg === "-g") parsed.global = true;
    else if (arg === "--mcp") parsed.mcp = true;
    else if (arg === "--only" || arg === "--skills") parsed.only = String(rest[(i += 1)] || "");
    else if (arg.startsWith("--only=")) parsed.only = arg.slice("--only=".length);
    else if (arg.startsWith("--skills=")) parsed.only = arg.slice("--skills=".length);
  }
  return parsed;
}

// ------------------------------------------------------------------ commands

async function openCommand(args) {
  const opts = parseOpenArgs(args);
  if (!opts.target) throw new Error("Usage: human-review <file-folder-or-localhost-url> [--mode docs|video|photo]");
  const target = canonicalTarget(opts.target);
  if (target.kind === "file" && !fs.existsSync(target.value)) {
    console.error(`File not found: ${target.value}`);
    process.exit(1);
  }
  const payload = {
    target: target.value,
    ...(opts.mode ? { mode: opts.mode } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.scenesFile ? { scenes: readJsonFlag(opts.scenesFile, "scenes") } : {}),
    ...(opts.checksFile ? { checks: readJsonFlag(opts.checksFile, "checks") } : {}),
    ...(Number.isFinite(opts.fps) && opts.fps > 0 ? { fps: opts.fps } : {}),
  };
  const server = await ensureServer();
  const res = await request(server, { method: "POST", path: "/api/session", headers: { "content-type": "application/json" } }, payload);
  const body = JSON.parse(res.raw);
  if (res.status !== 200) {
    console.error(body.error || "Could not open that target.");
    process.exit(1);
  }
  const url = `http://127.0.0.1:${server.port}${body.path}`;
  if (opts.openBrowser) openBrowser(url);
  const label = target.kind === "url" ? target.value : path.basename(target.value);
  console.log(`Reviewing ${label}${body.mode && body.mode !== "docs" ? ` (${body.mode})` : ""}`);
  console.log(url);
  console.log(`\nWaiting for feedback? Run this in the background; it exits when the user writes to you:\n  human-review poll ${shellQuote(target.value)}`);
}

function writeStdout(text) {
  return new Promise((resolve) => process.stdout.write(text, resolve));
}

const MAX_OPEN_WAIT_MS = 12 * 60 * 60 * 1000;

function printTimeout(waitedSecs, { capped = false } = {}) {
  const payload = {
    status: "timeout",
    waited_seconds: waitedSecs,
    next_step: capped
      ? "Nothing arrived in 12 hours. Run `human-review status <target>`: if the review is still open, start the same background poll again; otherwise stop."
      : "No feedback yet. Run the same poll command again to keep waiting, or `human-review status <target>` to check without blocking.",
  };
  return writeStdout(`${JSON.stringify(payload, null, 2)}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollCommand(input, { ack = false, timeoutSecs = 0 } = {}) {
  const target = canonicalTarget(input).value;
  let server = await ensureServer();

  const label = /^https?:\/\//i.test(target) ? target : path.basename(target);
  process.stderr.write(`Waiting for feedback on ${label} — comment in the browser.\n`);

  const bounded = timeoutSecs > 0;
  const started = Date.now();
  const deadline = bounded ? started + timeoutSecs * 1000 : started + MAX_OPEN_WAIT_MS;
  const timedOut = () => printTimeout(bounded ? timeoutSecs : Math.round((Date.now() - started) / 1000), { capped: !bounded });
  let ackPending = ack;
  let failures = 0;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return timedOut();
    let result;
    try {
      result = await pollOnce(server, target, ackPending, remaining);
    } catch (err) {
      failures += 1;
      if (bounded && failures >= 3) break;
      process.stderr.write(`Lost the connection (${err.message}); reconnecting.\n`);
      await sleep(Math.min(3000 * failures, 10000));
      server = await ensureServer();
      continue;
    }
    ackPending = false;
    if (result.kind === "timeout") return timedOut();
    if (result.raw) {
      try {
        const batch = JSON.parse(result.raw);
        await writeStdout(`${JSON.stringify(batch, null, 2)}\n`);
        return;
      } catch {
        process.stderr.write("Unexpected response from the human-review server; retrying.\n");
      }
    }
    failures += 1;
    if (bounded && failures >= 3) break;
    await sleep(500);
  }
  process.stderr.write("Gave up waiting for feedback.\n");
  process.exit(1);
}

async function statusCommand(input) {
  const target = canonicalTarget(input).value;
  const payload = await readStatus(target);
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

async function replyCommand(args) {
  // --open belongs to the comment it follows, so one call can finish some and leave others.
  const [input, ...rest] = args.filter((a) => a !== "--open");
  const opened = new Set();
  let seen = 0;
  for (const arg of args) {
    if (arg === "--open") opened.add(Math.max(0, Math.ceil((seen - 1) / 2) - 1));
    else seen += 1;
  }
  if (!input || !rest.length || rest.length % 2) throw new Error('Usage: human-review reply <target> <id> "<text>" [--open] [<id> "<text>" [--open] ...]');
  const replies = [];
  for (let i = 0; i < rest.length; i += 2) {
    // "c_1@14.2" or "c_1@new words": where the fix is.
    const [, id, , at] = /^([^@]+)(@([\s\S]+))?$/.exec(rest[i]) || [];
    const where = !at ? {} : Number.isFinite(Number(at)) ? { t: Number(at) } : { quote: at };
    replies.push({ id: id || rest[i], text: rest[i + 1], ...where, ...(opened.has(i / 2) ? { open: true } : {}) });
  }
  const server = await ensureServer();
  const res = await request(
    server,
    { method: "POST", path: "/api/reply", headers: { "content-type": "application/json" } },
    { target: canonicalTarget(input).value, replies }
  );
  const body = JSON.parse(res.raw || "{}");
  if (res.status !== 200) throw new Error(body.error || "Could not save the reply.");
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
}

/** No file yet: let the person pick one. */
async function startCommand() {
  const server = await ensureServer();
  const res = await request(server, { method: "POST", path: "/api/start" });
  const url = `http://127.0.0.1:${server.port}${JSON.parse(res.raw).path}`;
  openBrowser(url);
  console.log(`Pick a file to review:\n${url}\n\nRun human-review --help for every command.`);
}

async function ackCommand(input) {
  const target = canonicalTarget(input).value;
  const server = await ensureServer();
  const res = await request(
    server,
    { method: "POST", path: "/api/ack", headers: { "content-type": "application/json" } },
    { target }
  );
  const body = JSON.parse(res.raw || "{}");
  if (res.status !== 200) throw new Error(body.error || "Could not acknowledge batch.");
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
}

// ---------------------------------------------------------------------- main

const argv = process.argv.slice(2);

if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
  console.log(HELP);
  process.exit(0);
}

if (argv[0] === "--version" || argv[0] === "-v") {
  console.log(pkg.version);
  process.exit(0);
}

if (argv[0] === "mcp") {
  await runMcpServer();
  process.exit(0);
}

process.on("SIGINT", () => {
  process.stderr.write("\nStopped waiting. Your feedback is safe — run the same command again to pick it up.\n");
  process.exit(130);
});

try {
  if (argv.length === 0) {
    await startCommand();
  } else if (argv[0] === "reply") {
    await replyCommand(argv.slice(1));
  } else if (argv[0] === "poll") {
    const { file, ack, timeoutSecs } = parsePollArgs(argv.slice(1));
    if (!file) throw new Error("Usage: human-review poll <target> [--ack] [--timeout <secs>]");
    await pollCommand(file, { ack, timeoutSecs });
  } else if (argv[0] === "status") {
    const file = argv.find((a, i) => i > 0 && !a.startsWith("-"));
    if (!file) throw new Error("Usage: human-review status <target>");
    await statusCommand(file);
  } else if (argv[0] === "ack") {
    const file = argv.find((a, i) => i > 0 && !a.startsWith("-"));
    if (!file) throw new Error("Usage: human-review ack <target>");
    await ackCommand(file);
  } else if (argv[0] === "setup") {
    const opts = parseSetupArgs(argv.slice(1));
    if (opts.mcp && !opts.global && !opts.only) {
      console.log(mcpConfigSnippet());
    } else {
      installSkills(process.cwd(), { global: opts.global, only: opts.only, mcp: opts.mcp }).forEach((line) => console.log(line));
    }
  } else {
    await openCommand(argv);
  }
} catch (err) {
  console.error(err.message || String(err));
  process.exit(1);
}

process.exit(0);
