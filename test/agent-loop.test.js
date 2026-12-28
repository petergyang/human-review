import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { SERVER_PROTOCOL } from "../src/paths.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-loop-"));
process.env.HUMAN_REVIEW_STATE_DIR = path.join(tmp, "state");
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, HUMAN_REVIEW_STATE_DIR: process.env.HUMAN_REVIEW_STATE_DIR };

function request(server, method, route, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        agent: false, host: "127.0.0.1",
        port: server.port,
        method,
        path: route,
        headers: {
          "x-human-review-token": server.token || "",
          ...(body ? { "content-type": "application/json" } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function collect(child) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

const cli = (...args) => spawn(process.execPath, ["src/cli.js", ...args], { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] });

function spawnServer() {
  return spawn(process.execPath, ["src/server-entry.js"], { cwd: project, env, stdio: "ignore" });
}

async function waitForServer(notPid) {
  const record = path.join(process.env.HUMAN_REVIEW_STATE_DIR, "server.json");
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      const saved = JSON.parse(fs.readFileSync(record, "utf8"));
      if (notPid && saved.pid === notPid) throw new Error("stale record");
      const health = await request(saved, "GET", "/health");
      // A restarted server reuses the last port and answers a moment before it
      // announces itself, so the record can still be the previous server's.
      if (health.status === 200 && health.body.pid === saved.pid) return saved;
    } catch {
      // Not announced yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("review server did not start");
}

async function stop(child) {
  // A child killed by a signal exits with a null code and a signalCode; on
  // Windows a second stop() would then wait forever for an exit it already saw.
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  await Promise.race([once(child, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
}

// Flat, sequential top-level tests (no nested subtests): the nested form
// trips node:test's parent-cancellation accounting on Windows even when
// every subtest passes. Module-scope state carries between them; node runs
// a file's top-level tests in order.
const file = path.join(tmp, "review.html");
fs.writeFileSync(file, "<p>Original</p>");
const first = spawnServer();
let server;

test("poll --timeout exits cleanly with a timeout status", async () => {
  server = await waitForServer();
  assert.equal(server.protocol, SERVER_PROTOCOL);
  const result = await collect(cli("poll", file, "--timeout", "1"));
  assert.equal(result.code, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.status, "timeout");
  assert.equal(out.waited_seconds, 1);
});

test("status is idle before feedback, waiting after", async () => {
  const before = await collect(cli("status", file));
  assert.equal(before.code, 0, before.stderr);
  assert.equal(JSON.parse(before.stdout).status, "idle");

  const opened = await request(server, "POST", "/api/session", { file });
  await request(server, "POST", `/api/page/${opened.body.key}/comment`, {
    kind: "selection",
    quote: "Original",
    feedback: "Sharper, please.",
  });
  await request(server, "POST", `/api/page/${opened.body.key}/send`, { sessionId: opened.body.sessionId, note: "" });

  const after = await collect(cli("status", file));
  assert.equal(after.code, 0, after.stderr);
  const parsed = JSON.parse(after.stdout);
  assert.equal(parsed.status, "feedback-waiting");
  assert.equal(parsed.feedback_waiting, true);
});

test("a restarted server still delivers the sent batch", async () => {
  await stop(first);
  // Clear the dead server's record so nothing races against a stale port.
  fs.rmSync(path.join(process.env.HUMAN_REVIEW_STATE_DIR, "server.json"), { force: true });

  const second = spawnServer();
  try {
    await waitForServer(server.pid);
    const result = await collect(cli("poll", file, "--timeout", "10"));
    assert.equal(result.code, 0, result.stderr);
    const batch = JSON.parse(result.stdout);
    assert.equal(batch.status, "feedback");
    assert.equal(batch.pages[0].comments[0].feedback, "Sharper, please.");
  } finally {
    // Kill the server before cleanup deletes its state dir — Windows cannot
    // remove files a live process still holds open.
    await stop(second);
  }
});

test("an open-ended poll reconnects when the server is replaced underneath it", async () => {
  const third = spawnServer();
  let fourth = null;
  try {
    const thirdRecord = await waitForServer(server.pid);
    // The previous test's batch is still pending (delivered, never acked).
    // Take it once so the CLI's --ack below clears it and the poll blocks;
    // a plain poll with nothing pending would wait forever, so check first.
    const status = await request(thirdRecord, "GET", `/api/status?target=${encodeURIComponent(file)}`);
    if (status.body.feedback_waiting) await request(thirdRecord, "GET", `/api/poll?target=${encodeURIComponent(file)}`);
    // No --timeout: this is the wait an agent parks in the background.
    const poll = cli("poll", file, "--ack");
    let stderr = "";
    poll.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    for (let i = 0; i < 200 && !stderr.includes("Waiting for feedback"); i += 1) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 300));

    await stop(third);
    fs.rmSync(path.join(process.env.HUMAN_REVIEW_STATE_DIR, "server.json"), { force: true });
    fourth = spawnServer();
    const record = await waitForServer(thirdRecord.pid);
    assert.equal(poll.exitCode, null, `poll exited early: ${stderr}`);

    const opened = await request(record, "POST", "/api/session", { file });
    await request(record, "POST", `/api/page/${opened.body.key}/comment`, {
      kind: "selection",
      quote: "Original",
      feedback: "Still here after the restart.",
    });
    await request(record, "POST", `/api/page/${opened.body.key}/send`, { sessionId: opened.body.sessionId, note: "" });

    // A poll that attached to the wrong server would wait forever; fail
    // loudly instead of stalling the whole suite.
    const result = await Promise.race([
      collect(poll),
      new Promise((_, reject) =>
        setTimeout(() => {
          poll.kill();
          reject(new Error(`the reconnected poll never received the batch: ${stderr}`));
        }, 30000)
      ),
    ]);
    assert.equal(result.code, 0, result.stderr);
    const batch = JSON.parse(result.stdout);
    assert.equal(batch.status, "feedback");
    assert.equal(batch.pages[0].comments[0].feedback, "Still here after the restart.");
    assert.match(stderr + result.stderr, /reconnecting/);
  } finally {
    await stop(third);
    if (fourth) await stop(fourth);
  }
});

test("an older server still running after an update is replaced", async () => {
  const old = spawnServer();
  let next = null;
  try {
    const running = await waitForServer(server.pid);
    // Same process, but announced the way the previous release would have.
    fs.writeFileSync(
      path.join(process.env.HUMAN_REVIEW_STATE_DIR, "server.json"),
      JSON.stringify({ ...running, protocol: SERVER_PROTOCOL - 1 })
    );
    next = spawnServer();
    const record = await waitForServer(running.pid);
    assert.equal(record.pid, next.pid);
    assert.equal(record.protocol, SERVER_PROTOCOL);
  } finally {
    await stop(old);
    if (next) await stop(next);
  }
});

test.after(async () => {
  await stop(first);
  fs.rmSync(tmp, { recursive: true, force: true });
});
