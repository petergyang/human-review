import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-video-"));
process.env.HUMAN_REVIEW_STATE_DIR = path.join(tmp, "state");

const { start } = await import("../src/server.js");

function request(port, { method = "GET", route = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        agent: false, host: "127.0.0.1",
        port,
        method,
        path: route,
        headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, buf, raw: buf.toString("utf8") });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("video stage: range streaming, metadata, timestamped comments, and approval", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());

  const videoFile = path.join(tmp, "cut-v1.mp4");
  const payload = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ");
  fs.writeFileSync(videoFile, payload);

  const opened = await request(port, {
    method: "POST",
    route: "/api/session",
    headers: { "x-human-review-token": token },
    body: {
      target: videoFile,
      title: "Intro cut v1",
      fps: 24,
      scenes: [
        { id: "s1", start: 0, end: 5, label: "Hook" },
        { id: "s2", start: 5, end: 15, label: "Demo" },
      ],
      checks: [{ t: 7.5, label: "Check audio ducking" }],
    },
  });
  assert.equal(opened.status, 200);
  const { sessionId, key, mode, path: sessionPath, artifactToken } = JSON.parse(opened.raw);
  assert.equal(mode, "video");

  // Shell page serves video stage HTML + static assets
  const shell = await request(port, { route: sessionPath });
  assert.equal(shell.status, 200);
  assert.match(shell.raw, /video-stage\.js/);
  assert.match(shell.raw, /stages\.css/);

  const stageJs = await request(port, { route: "/video-stage.js" });
  assert.equal(stageJs.status, 200);

  // Media route enforces viewToken and supports HTTP Range 206 + 416
  const denied = await request(port, { route: `/media/wrongtoken/${key}` });
  assert.equal(denied.status, 404);

  const full = await request(port, { route: `/media/${artifactToken}/${key}` });
  assert.equal(full.status, 200);
  assert.equal(full.headers["accept-ranges"], "bytes");
  assert.equal(full.headers["content-type"], "video/mp4");
  assert.equal(full.buf.equals(payload), true);

  const partial = await request(port, {
    route: `/media/${artifactToken}/${key}`,
    headers: { range: "bytes=10-19" },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers["content-range"], `bytes 10-19/${payload.length}`);
  assert.equal(partial.raw, "abcdefghij");

  const suffix = await request(port, {
    route: `/media/${artifactToken}/${key}`,
    headers: { range: "bytes=-6" },
  });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.raw, "UVWXYZ");

  const invalidRange = await request(port, {
    route: `/media/${artifactToken}/${key}`,
    headers: { range: "bytes=9999-10000" },
  });
  assert.equal(invalidRange.status, 416);

  // Add timestamped comments, send, and poll
  const c1 = await request(port, {
    method: "POST",
    route: `/api/page/${key}/comment`,
    headers: { "x-human-review-token": token },
    body: { kind: "timestamp", t: 7.5, scene: "s2", x: 0.82345, y: 1.4, feedback: "Tighten cut here" },
  });
  assert.equal(c1.status, 200);
  const { comment } = JSON.parse(c1.raw);
  assert.equal(comment.timecode, "0:07.50");
  assert.equal(comment.scene, "s2");
  assert.deepEqual([comment.x, comment.y], [0.8235, 1]);

  const sent = await request(port, {
    method: "POST",
    route: `/api/page/${key}/send`,
    headers: { "x-human-review-token": token },
    body: { sessionId, note: "Great pacing overall" },
  });
  assert.equal(sent.status, 200);

  const polled = await request(port, {
    route: `/api/poll?target=${encodeURIComponent(videoFile)}`,
    headers: { "x-human-review-token": token },
  });
  assert.equal(polled.status, 200);
  const batch = JSON.parse(polled.raw);
  assert.equal(batch.status, "feedback");
  assert.equal(batch.mode, "video");
  assert.equal(batch.approved, false);
  assert.equal(batch.comments.length, 1);
  assert.equal(batch.comments[0].timecode, "0:07.50");
  assert.deepEqual([batch.comments[0].x, batch.comments[0].y], [0.8235, 1]);
  assert.equal(batch.comments[0].feedback, "Tighten cut here");
  assert.equal(batch.overall_note, "Great pacing overall");
  assert.equal(batch.checks[0].status, "commented");
  assert.equal(batch.comments[0].suggestion, "Check audio ducking");

  // Ack via /api/ack, then test approval with no notes
  const acked = await request(port, {
    method: "POST",
    route: "/api/ack",
    headers: { "x-human-review-token": token },
    body: { target: videoFile },
  });
  assert.equal(acked.status, 200);
  assert.equal(JSON.parse(acked.raw).acknowledged, true);

  const approveSend = await request(port, {
    method: "POST",
    route: `/api/page/${key}/send`,
    headers: { "x-human-review-token": token },
    body: { sessionId, note: "", approve: true },
  });
  assert.equal(approveSend.status, 200);

  const approvePoll = await request(port, {
    route: `/api/poll?target=${encodeURIComponent(videoFile)}`,
    headers: { "x-human-review-token": token },
  });
  const approveBatch = JSON.parse(approvePoll.raw);
  assert.equal(approveBatch.approved, true);
  assert.equal(approveBatch.comments.length, 0);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
