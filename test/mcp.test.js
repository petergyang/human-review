import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, "..", "src", "cli.js");

function httpJson(port, { method = "GET", route = "/", token = "", body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        agent: false, host: "127.0.0.1",
        port,
        method,
        path: route,
        headers: {
          ...(token ? { "x-human-review-token": token } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} }));
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("mcp server works end-to-end over stdio JSON-RPC 2.0", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-mcp-"));
  const stateDir = path.join(tmp, "state");
  const docFile = path.join(tmp, "plan.md");
  fs.writeFileSync(docFile, "# Launch Plan\n\nShip modular stages.\n");

  const child = spawn(process.execPath, [cliPath, "mcp"], {
    env: { ...process.env, HUMAN_REVIEW_STATE_DIR: stateDir },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const waiters = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    const resolve = waiters.get(msg.id);
    if (resolve) {
      waiters.delete(msg.id);
      resolve(msg);
    }
  });

  t.after(() => {
    rl.close();
    child.kill();
    try {
      const serverInfo = JSON.parse(fs.readFileSync(path.join(stateDir, "server.json"), "utf8"));
      if (serverInfo.pid) process.kill(serverInfo.pid, "SIGTERM");
    } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for MCP response ${method}`)), 10000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  // 1. Initialize & list tools
  const init = await rpc(1, "initialize", { protocolVersion: "2024-11-05" });
  assert.equal(init.result.serverInfo.name, "human-review");
  assert.ok(init.result.capabilities.tools);

  // Notification gets no response
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  const ping = await rpc(2, "ping");
  assert.deepEqual(ping.result, {});

  const listed = await rpc(3, "tools/list");
  const toolNames = listed.result.tools.map((tool) => tool.name);
  assert.deepEqual(toolNames, ["open_review", "get_review_feedback", "reply_to_comments", "ack_review_feedback", "list_review_sessions"]);

  // 2. open_review without spawning a browser
  const opened = await rpc(4, "tools/call", {
    name: "open_review",
    arguments: { target: docFile, open_browser: false },
  });
  assert.equal(opened.result.isError, undefined);
  const openData = opened.result.structuredContent;
  assert.equal(openData.mode, "docs");
  assert.match(openData.url, /^http:\/\/127\.0\.0\.1:\d+\/s\//);

  // 3. list_review_sessions sees our active session
  const sessionsRes = await rpc(5, "tools/call", { name: "list_review_sessions", arguments: {} });
  const sessionsData = sessionsRes.result.structuredContent;
  assert.equal(sessionsData.sessions.length, 1);
  assert.equal(sessionsData.sessions[0].mode, "docs");
  assert.equal(sessionsData.sessions[0].review_open, true);

  // 4. Simulate human leaving a comment and clicking Send in the browser
  const serverInfo = JSON.parse(fs.readFileSync(path.join(stateDir, "server.json"), "utf8"));
  await httpJson(serverInfo.port, {
    method: "POST",
    route: `/api/page/${openData.key}/comment`,
    token: serverInfo.token,
    body: { kind: "selection", quote: "Ship modular stages.", feedback: "Mention MCP too." },
  });
  await httpJson(serverInfo.port, {
    method: "POST",
    route: `/api/page/${openData.key}/send`,
    token: serverInfo.token,
    body: { sessionId: openData.sessionId, note: "Looks close" },
  });

  // 5. get_review_feedback (instant wait_seconds: 0) picks up the waiting batch
  const feedbackRes = await rpc(6, "tools/call", {
    name: "get_review_feedback",
    arguments: { target: docFile, wait_seconds: 0 },
  });
  const feedbackData = feedbackRes.result.structuredContent;
  assert.equal(feedbackData.status, "feedback");
  assert.equal(feedbackData.overall_note, "Looks close");
  assert.equal(feedbackData.pages[0].comments[0].feedback, "Mention MCP too.");

  // 6. ack_review_feedback clears the batch cleanly
  const ackRes = await rpc(7, "tools/call", {
    name: "ack_review_feedback",
    arguments: { target: docFile },
  });
  assert.equal(ackRes.result.structuredContent.acknowledged, true);

  // 7. Subsequent instant check reports idle
  const idleRes = await rpc(8, "tools/call", {
    name: "get_review_feedback",
    arguments: { target: docFile, wait_seconds: 0 },
  });
  assert.equal(idleRes.result.structuredContent.status, "idle");
  assert.equal(idleRes.result.structuredContent.feedback_waiting, false);
});
