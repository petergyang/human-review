import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-photo-"));
process.env.HUMAN_REVIEW_STATE_DIR = path.join(tmp, "state");

const { start } = await import("../src/server.js");

// Minimal 1x1 PNG bytes
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex"
);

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

test("photo stage: folder contact sheet, symlink safety, triage, and (x,y) pins", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());

  const photosDir = path.join(tmp, "roll");
  fs.mkdirSync(photosDir, { recursive: true });
  fs.writeFileSync(path.join(photosDir, "shot-10.png"), PNG);
  fs.writeFileSync(path.join(photosDir, "shot-2.png"), PNG);
  fs.writeFileSync(path.join(photosDir, "notes.txt"), "not an image");
  fs.writeFileSync(path.join(photosDir, ".hidden.png"), PNG);

  // Plant a secret file outside the folder and a symlink inside the folder pointing out
  const outsideSecret = path.join(tmp, "secret.png");
  fs.writeFileSync(outsideSecret, PNG);
  fs.symlinkSync(outsideSecret, path.join(photosDir, "escape.png"));

  const opened = await request(port, {
    method: "POST",
    route: "/api/session",
    headers: { "x-human-review-token": token },
    body: { target: photosDir },
  });
  assert.equal(opened.status, 200);
  const { sessionId, key, mode, path: sessionPath, artifactToken } = JSON.parse(opened.raw);
  assert.equal(mode, "photo");

  // Shell renders photo-stage.html
  const shell = await request(port, { route: sessionPath });
  assert.equal(shell.status, 200);
  assert.match(shell.raw, /photo-stage\.js/);

  // Session page state lists naturally sorted valid images only (excludes hidden, txt, escaping symlink)
  const boot = await request(port, {
    route: `/api/session/${sessionId}/page`,
    headers: { "x-human-review-token": token },
  });
  assert.equal(boot.status, 200);
  const { page } = JSON.parse(boot.raw);
  assert.deepEqual(
    page.items.map((i) => i.name),
    ["shot-2.png", "shot-10.png"]
  );

  // Media route serves valid photo and refuses escaping symlink and traversal
  const okImg = await request(port, { route: `/media/${artifactToken}/${key}/shot-2.png` });
  assert.equal(okImg.status, 200);
  assert.equal(okImg.headers["content-type"], "image/png");

  const escapeAttempt = await request(port, { route: `/media/${artifactToken}/${key}/escape.png` });
  assert.equal(escapeAttempt.status, 403);

  const traversalAttempt = await request(port, { route: `/media/${artifactToken}/${key}/..%2Fsecret.png` });
  assert.equal(traversalAttempt.status, 403);

  // Triage decisions
  const t1 = await request(port, {
    method: "POST",
    route: `/api/page/${key}/triage`,
    headers: { "x-human-review-token": token },
    body: { file: "shot-2.png", decision: "keep" },
  });
  assert.equal(t1.status, 200);
  const t2 = await request(port, {
    method: "POST",
    route: `/api/page/${key}/triage`,
    headers: { "x-human-review-token": token },
    body: { file: "shot-10.png", decision: "reject" },
  });
  assert.equal(t2.status, 200);

  // Drop (x, y) coordinate pin comment (with out-of-range test clamped cleanly to 0..1)
  const pin = await request(port, {
    method: "POST",
    route: `/api/page/${key}/comment`,
    headers: { "x-human-review-token": token },
    body: { kind: "pin", file: "shot-2.png", x: 0.425, y: 1.5, feedback: "Crop out the microphone stand" },
  });
  assert.equal(pin.status, 200);
  const pinComment = JSON.parse(pin.raw).comment;
  assert.equal(pinComment.x, 0.425);
  assert.equal(pinComment.y, 1);

  // Send & poll structured photo batch
  const sent = await request(port, {
    method: "POST",
    route: `/api/page/${key}/send`,
    headers: { "x-human-review-token": token },
    body: { sessionId, note: "Use shot-2 for the cover" },
  });
  assert.equal(sent.status, 200);

  const polled = await request(port, {
    route: `/api/poll?target=${encodeURIComponent(photosDir)}`,
    headers: { "x-human-review-token": token },
  });
  assert.equal(polled.status, 200);
  const batch = JSON.parse(polled.raw);
  assert.equal(batch.status, "feedback");
  assert.equal(batch.mode, "photo");
  assert.deepEqual(batch.summary, { total: 2, keep: 1, reject: 1, unmarked: 0 });
  assert.deepEqual(batch.triage, { keep: ["shot-2.png"], reject: ["shot-10.png"], unmarked: [] });
  assert.equal(batch.comments.length, 1);
  assert.equal(batch.comments[0].file, "shot-2.png");
  assert.equal(batch.comments[0].x, 0.425);
  assert.equal(batch.comments[0].y, 1);

  // Ack keeps visible triage picks while clearing unsent status
  const acked = await request(port, {
    method: "POST",
    route: "/api/ack",
    headers: { "x-human-review-token": token },
    body: { target: photosDir },
  });
  assert.equal(acked.status, 200);
  const after = await request(port, {
    route: `/api/page/${key}?session=${sessionId}`,
    headers: { "x-human-review-token": token },
  });
  const afterPage = JSON.parse(after.raw);
  assert.equal(afterPage.triage["shot-2.png"], "keep");
  assert.equal(afterPage.triageUnsent, false);
  assert.equal(afterPage.comments.length, 0);
});

test("photo stage: mixed camera-roll folder (photos + videos), dimensions, range streaming, and session switcher metadata", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());

  const mixedDir = path.join(tmp, "japan-trip");
  fs.mkdirSync(mixedDir, { recursive: true });
  fs.writeFileSync(path.join(mixedDir, "IMG_001.png"), PNG);
  const clipPayload = Buffer.from("0123456789abcdefVIDEO_CLIP_BYTES");
  fs.writeFileSync(path.join(mixedDir, "IMG_002.mov"), clipPayload);
  fs.writeFileSync(path.join(mixedDir, "readme.txt"), "ignore me");

  const docFile = path.join(tmp, "notes.md");
  fs.writeFileSync(docFile, "# Trip Notes\n\nKyoto was great.\n");

  const openedPhoto = await request(port, {
    method: "POST",
    route: "/api/session",
    headers: { "x-human-review-token": token },
    body: { target: mixedDir },
  });
  assert.equal(openedPhoto.status, 200);
  const photoSession = JSON.parse(openedPhoto.raw);
  assert.equal(photoSession.mode, "photo");

  const openedDoc = await request(port, {
    method: "POST",
    route: "/api/session",
    headers: { "x-human-review-token": token },
    body: { target: docFile },
  });
  assert.equal(openedDoc.status, 200);

  // Page state includes both image (with parsed 1x1 dimensions) and video clip
  const boot = await request(port, {
    route: `/api/session/${photoSession.sessionId}/page`,
    headers: { "x-human-review-token": token },
  });
  assert.equal(boot.status, 200);
  const { page } = JSON.parse(boot.raw);
  assert.equal(page.isDirectory, true);
  assert.equal(page.folder, "japan-trip");
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].name, "IMG_001.png");
  assert.equal(page.items[0].kind, "image");
  assert.equal(page.items[0].width, 1);
  assert.equal(page.items[0].height, 1);
  assert.equal(page.items[0].ext, "PNG");
  assert.equal(page.items[1].name, "IMG_002.mov");
  assert.equal(page.items[1].kind, "video");
  assert.equal(page.items[1].ext, "MOV");

  // Video clip inside mixed folder supports HTTP Range streaming
  const clipRange = await request(port, {
    route: `/media/${photoSession.artifactToken}/${photoSession.key}/IMG_002.mov`,
    headers: { range: "bytes=16-25" },
  });
  assert.equal(clipRange.status, 206);
  assert.equal(clipRange.headers["content-type"], "video/quicktime");
  assert.equal(clipRange.raw, "VIDEO_CLIP");

  // Timestamped comment on a video clip inside a mixed folder round-trips cleanly
  const clipComment = await request(port, {
    method: "POST",
    route: `/api/page/${photoSession.key}/comment`,
    headers: { "x-human-review-token": token },
    body: { kind: "pin", file: "IMG_002.mov", t: 4.5, feedback: "Trim shaky ending" },
  });
  assert.equal(clipComment.status, 200);
  const savedComment = JSON.parse(clipComment.raw).comment;
  assert.equal(savedComment.file, "IMG_002.mov");
  assert.equal(savedComment.t, 4.5);
  assert.equal(savedComment.timecode, "0:04.50");

  // GET /api/sessions returns both active stages with switcher paths & filenames
  const sessionsRes = await request(port, {
    route: "/api/sessions",
    headers: { "x-human-review-token": token },
  });
  assert.equal(sessionsRes.status, 200);
  const { sessions } = JSON.parse(sessionsRes.raw);
  const modes = sessions.map((s) => s.mode).sort();
  assert.equal(modes.includes("docs"), true);
  assert.equal(modes.includes("photo"), true);
  const photoEntry = sessions.find((s) => s.key === photoSession.key);
  assert.equal(photoEntry.filename, "japan-trip");
  assert.equal(photoEntry.path, photoSession.path);

  // Shared topbar module is served
  const topbarRes = await request(port, { route: "/topbar.js" });
  assert.equal(topbarRes.status, 200);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("photo stage: suggestions are accepted or commented on, and finished ones clear on ack", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());
  const dir = path.join(tmp, "suggested");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ["a.png", "b.png", "c.png"]) fs.writeFileSync(path.join(dir, name), PNG);
  const call = async (method, route, body) => {
    const res = await request(port, { method, route, headers: { "x-human-review-token": token }, body });
    return { status: res.status, body: JSON.parse(res.raw) };
  };

  const { sessionId, key } = (
    await call("POST", "/api/session", {
      target: dir,
      checks: [
        { label: "Keep one, remove 1", keep: ["a.png"], remove: ["b.png"] },
        { label: "Tighten the crop", files: ["c.png"], crop: { x: 0.2, y: 0, w: 2, h: 0.5 } },
        { label: "Brighten", files: ["a.png"], crop: { x: 0.2, y: 0 } },
        { label: "No photo and no time" },
      ],
    })
  ).body;
  const { checks } = (await call("GET", `/api/page/${key}?session=${sessionId}`)).body.meta;
  assert.deepEqual(checks.map((c) => c.files), [["a.png", "b.png"], ["c.png"], ["a.png"]]);
  assert.deepEqual(checks.map((c) => c.crop), [undefined, { x: 0.2, y: 0, w: 0.8, h: 0.5 }, undefined]);

  assert.equal((await call("POST", `/api/page/${key}/check`, { id: "nope", decision: "ok" })).status, 404);
  const accepted = await call("POST", `/api/page/${key}/check`, { id: checks[0].id, decision: "ok" });
  assert.equal(accepted.body.page.checksUnsent, true);
  // The reviewer keeps the other photo instead of the recommended one.
  await call("POST", `/api/page/${key}/triage`, { file: "a.png", decision: "reject" });
  await call("POST", `/api/page/${key}/triage`, { file: "b.png", decision: "keep" });
  // The reviewer drags the crop. On its own that is a draft, and only crops can be dragged.
  const nudged = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
  assert.equal((await call("POST", `/api/page/${key}/check`, { id: checks[2].id, crop: nudged })).status, 400);
  assert.equal((await call("POST", `/api/page/${key}/check`, { id: checks[1].id, crop: { x: 2 } })).status, 400);
  const dragged = await call("POST", `/api/page/${key}/check`, { id: checks[1].id, crop: nudged });
  assert.deepEqual(dragged.body.page.checkCrops, { [checks[1].id]: nudged });
  await call("POST", `/api/page/${key}/comment`, { kind: "pin", file: "c.png", check: checks[1].id, feedback: "Less tight" });
  await call("POST", `/api/page/${key}/comment`, { kind: "overall", feedback: "Warmer overall" });
  assert.equal((await call("POST", `/api/page/${key}/send`, { sessionId, note: "" })).status, 200);

  const batch = (await call("GET", `/api/poll?target=${encodeURIComponent(dir)}`)).body;
  assert.equal(batch.approved, false);
  assert.deepEqual(batch.checks.map((c) => c.status), ["approved", "commented", "unreviewed"]);
  assert.deepEqual([batch.checks[0].keep, batch.checks[0].remove], [["b.png"], ["a.png"]]);
  assert.deepEqual(batch.checks[1].crop, nudged);
  assert.equal(batch.comments.length, 1);
  assert.equal(batch.comments[0].suggestion, "Tighten the crop");
  assert.equal(batch.overall_note, "Warmer overall");

  await call("POST", "/api/ack", { target: dir });
  const after = (await call("GET", `/api/page/${key}?session=${sessionId}`)).body;
  assert.deepEqual(after.meta.checks.map((c) => c.label), ["Brighten"]);
  assert.equal(after.checksUnsent, false);
  assert.deepEqual(after.checkCrops, {});
  assert.equal(after.comments.length, 0);
});
