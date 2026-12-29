import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-conversation-"));
process.env.HUMAN_REVIEW_STATE_DIR = path.join(tmp, "state");
// Short graces so the suite stays fast; the real values are seconds.
process.env.HUMAN_REVIEW_CLOSE_GRACE_MS = "150";
process.env.HUMAN_REVIEW_NO_REVIEW_GRACE_MS = "300";

const { start } = await import("../src/server.js");

function request(port, token, { method = "GET", route = "/", body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        agent: false, host: "127.0.0.1",
        port,
        method,
        path: route,
        // Node's client only chunks bodies on POST/PUT/PATCH; a DELETE body
        // needs an explicit length or it trails the request as garbage.
        headers: {
          ...(token ? { "x-human-review-token": token } : {}),
          ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(JSON.stringify(body))) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, raw, headers: res.headers }));
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

const j = (res) => JSON.parse(res.raw);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A long-poll as the CLI issues it. `.settled` says whether the server answered yet. */
function poll(port, token, target, { ack = false } = {}) {
  const state = { settled: false, req: null };
  state.promise = new Promise((resolve, reject) => {
    const req = http.request(
      { agent: false, host: "127.0.0.1", port, path: `/api/poll?target=${encodeURIComponent(target)}${ack ? "&ack=1" : ""}`, headers: { "x-human-review-token": token } },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          state.settled = true;
          resolve(raw.trim() ? JSON.parse(raw) : null);
        });
      }
    );
    req.on("error", (err) => (state.settled ? null : reject(err)));
    req.end();
    state.req = req;
  });
  return state;
}

/** Hold an SSE connection open like a browser tab does. */
function tab(port, sessionId) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: `/events/${sessionId}` }, (res) => {
      res.on("data", () => {});
      resolve({ close: () => req.destroy() });
    });
  });
}

async function open(port, token, target) {
  return j(await request(port, token, { method: "POST", route: "/api/session", body: { target } }));
}

async function comment(port, token, key, quote, feedback) {
  return j(await request(port, token, { method: "POST", route: `/api/page/${key}/comment`, body: { kind: "selection", quote, feedback } }));
}


async function send(port, token, key, sessionId, note = "") {
  return request(port, token, { method: "POST", route: `/api/page/${key}/send`, body: { sessionId, note } });
}

const htmlFile = (name, body = "<p>Alpha</p><p>Beta</p>") => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `<!DOCTYPE html>\n<html><head></head><body>${body}</body></html>\n`);
  return file;
};

const reply = (port, token, target, replies, extra = {}) => request(port, token, { method: "POST", route: "/api/reply", body: { target, replies, ...extra } });
const ask = (port, token, opened, body) =>
  request(port, token, { method: "POST", route: `/api/page/${opened.key}/comment`, body: { ask: true, sessionId: opened.sessionId, ...body } }).then(j);
const page = (port, token, opened) => request(port, token, { route: `/api/page/${opened.key}?session=${opened.sessionId}` }).then(j);

test("an asked comment reaches the agent at once, gets an answer, and is only changed on Send", async (t) => {
  const file = htmlFile("talk.html");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const waiting = poll(port, token, file);
  await sleep(30);

  const { comment } = await ask(port, token, opened, { kind: "selection", quote: "Alpha", feedback: "Not sure about this" });
  const asked = await waiting.promise;
  assert.equal(asked.status, "message");
  assert.match(asked.next_step, /Do NOT edit anything yet/);
  assert.deepEqual(asked.messages.map((m) => [m.id, m.quote, m.feedback]), [[comment.id, "Alpha", "Not sure about this"]]);
  assert.equal((await page(port, token, opened)).comments[0].state, "replying");

  assert.equal((await reply(port, token, file, [{ id: comment.id, text: "1. Cut it 2. Keep it" }])).status, 200);
  const answered = (await page(port, token, opened)).comments[0];
  assert.equal(answered.state, "open");
  assert.deepEqual(answered.thread.map((m) => [m.from, m.text]), [["agent", "1. Cut it 2. Keep it"]]);

  // The reviewer picks one; the whole thread comes along.
  const again = poll(port, token, file);
  await sleep(30);
  await request(port, token, { method: "POST", route: `/api/page/${opened.key}/comment/${comment.id}`, body: { reply: "2", ask: true, sessionId: opened.sessionId } });
  const second = await again.promise;
  assert.deepEqual(second.messages[0].thread.map((m) => m.text), ["1. Cut it 2. Keep it", "2"]);
  await reply(port, token, file, [{ id: comment.id, text: "Keeping it." }]);

  const changes = poll(port, token, file);
  await sleep(30);
  await send(port, token, opened.key, opened.sessionId);
  const batch = await changes.promise;
  assert.equal(batch.status, "feedback");
  assert.equal(batch.pages[0].comments[0].thread.length, 3);
  assert.equal((await page(port, token, opened)).comments[0].state, "working");

  await reply(port, token, file, [{ id: comment.id, text: "Kept.", quote: "Alpha stays" }]);
  const next = poll(port, token, file, { ack: true });
  await sleep(50);
  const after = await page(port, token, opened);
  assert.deepEqual(after.comments, []);
  assert.equal(after.done[0].fixed_quote, "Alpha stays");
  assert.equal(after.done[0].thread.at(-1).text, "Kept.");

  // Writing back under a finished comment reopens it.
  await request(port, token, { method: "POST", route: `/api/page/${opened.key}/comment/${comment.id}`, body: { reply: "Still off", ask: true, sessionId: opened.sessionId } });
  assert.equal((await next.promise).status, "message");
  const reopened = await page(port, token, opened);
  assert.equal(reopened.comments.length, 1);
  assert.deepEqual(reopened.done, []);
});

test("an open question outlives the batch, and a message never answered is handed over twice at most", async (t) => {
  const file = htmlFile("open.html");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const { comment } = await ask(port, token, opened, { kind: "overall", feedback: "Which tone?" });
  assert.equal((await poll(port, token, file).promise).status, "message");
  assert.equal((await poll(port, token, file).promise).status, "message");
  const third = poll(port, token, file);
  await sleep(60);
  assert.equal(third.settled, false, "an agent that never answers is not stuck in a loop");

  await send(port, token, opened.key, opened.sessionId);
  assert.equal((await third.promise).status, "feedback");
  await reply(port, token, file, [{ id: comment.id, text: "Warm or dry?" }], { open: true });
  const next = poll(port, token, file, { ack: true });
  await sleep(50);
  const state = await page(port, token, opened);
  assert.equal(state.comments[0].state, "open");
  assert.deepEqual(state.done, []);
  next.req.destroy();

  const missing = await reply(port, token, file, [{ id: "c_nope", text: "Hi" }]);
  assert.equal(missing.status, 400);
  assert.match(missing.raw, /c_nope/);
});

test("a restarted server keeps its address, its open windows, and half-typed text", async (t) => {
  const file = htmlFile("restart-window.html");
  let server = await start(0);
  const { port, token } = server;
  const opened = await open(port, token, file);
  await comment(port, token, opened.key, "Alpha", "Keep me");
  const about = { compose: { kind: "selection", quote: "Beta" } };
  await request(port, token, { method: "POST", route: `/api/page/${opened.key}/draft`, body: { text: "half a tho", about } });
  await sleep(300);
  server.server.closeAllConnections();
  server.dispose();
  await sleep(50);

  server = await start(0);
  t.after(() => server.dispose());
  assert.equal(server.port, port);
  assert.equal(server.token, token);
  const back = await page(port, token, opened);
  assert.equal(back.comments[0].feedback, "Keep me");
  assert.deepEqual(back.draft, { text: "half a tho", about });

  // Even an ended review's address leads back into it.
  await request(port, token, { method: "POST", route: `/api/session/${opened.sessionId}/end` });
  const old = await fetch(`http://127.0.0.1:${port}/s/${opened.sessionId}`, { redirect: "manual" });
  assert.equal(old.status, 302);
  assert.match(old.headers.get("location"), /^\/s\/s_/);
});

test("a dropped file is reviewed as a copy, and only kinds that can be reviewed are taken", async (t) => {
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const drop = (name, body) => fetch(`http://127.0.0.1:${port}/api/copy?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "x-human-review-token": token }, body });
  assert.equal((await drop("run.sh", "echo")).status, 400);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/copy?name=a.md`, { method: "POST", body: "x" })).status, 401);
  const { target } = await (await drop("../../My notes.md", "# Hi")).json();
  assert.equal(path.basename(target), "My notes.md");
  assert.ok(target.includes(`${path.sep}copies${path.sep}`));
  assert.equal(fs.readFileSync(target, "utf8"), "# Hi");
  const opened = await open(port, token, target);
  assert.equal((await page(port, token, opened)).copy, true);
  const { recent } = j(await request(port, token, { route: "/api/recent" }));
  assert.equal(recent.find((r) => r.name === "My notes.md").copy, true);
});

test("a new cut waits: the window keeps the old one until it asks, and a stretch reaches the agent", async (t) => {
  const file = path.join(tmp, "cut.mp4");
  fs.writeFileSync(file, "old cut");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const before = await page(port, token, opened);
  const { comment } = await ask(port, token, opened, { kind: "timestamp", t: 12, t_end: 18, feedback: "Cut this" });
  const asked = await poll(port, token, file).promise;
  assert.equal(asked.messages[0].t_end, 18);
  assert.equal(asked.messages[0].timecode_end, "0:18.00");

  await sleep(20);
  fs.writeFileSync(file, "a new, longer cut");
  const waiting = await page(port, token, opened);
  assert.equal(waiting.newVersion, true);
  const get = async (state) => (await fetch(`http://127.0.0.1:${port}${state.mediaUrl}?v=${state.mediaVersion}`)).text();
  // Where the disk cannot clone a file, the window moves to the new cut instead.
  assert.equal(await get(before), waiting.held ? "old cut" : "a new, longer cut");
  const { page: loaded } = j(await request(port, token, { method: "POST", route: `/api/page/${opened.key}/load`, body: { sessionId: opened.sessionId } }));
  assert.equal(loaded.newVersion, false);
  assert.equal(await get(loaded), "a new, longer cut");

  await reply(port, token, file, [{ id: comment.id, text: "Cut it.", t: 11.5 }]);
  assert.equal((await page(port, token, opened)).comments[0].fixed_t, 11.5);
});

test("a comment on the whole page keeps its id and conversation in the batch", async (t) => {
  const file = htmlFile("whole.html");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const { comment } = await ask(port, token, opened, { kind: "overall", feedback: "Title feels flat" });
  await poll(port, token, file).promise;
  await reply(port, token, file, [{ id: comment.id, text: "1. Bolder 2. Shorter" }]);
  await send(port, token, opened.key, opened.sessionId);
  const batch = await poll(port, token, file).promise;
  assert.equal(batch.overall_note, "Title feels flat");
  assert.equal(batch.overall_comments[0].id, comment.id);
  assert.equal(batch.overall_comments[0].thread.at(-1).text, "1. Bolder 2. Shorter");
});

test("writing back on a finished comment is about the fix, not the old spot", async (t) => {
  const file = htmlFile("fixed.html");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const { comment } = await ask(port, token, opened, { kind: "selection", quote: "Alpha", feedback: "Too formal" });
  await poll(port, token, file).promise;
  await send(port, token, opened.key, opened.sessionId);
  await poll(port, token, file).promise;
  await reply(port, token, file, [{ id: comment.id, text: "Rewrote it.", quote: "Beta" }]);
  await request(port, token, { method: "POST", route: "/api/ack", body: { target: file } });
  assert.equal((await page(port, token, opened)).done[0].id, comment.id);
  await request(port, token, { method: "POST", route: `/api/page/${opened.key}/comment/${comment.id}`, body: { reply: "Still stiff", ask: true, sessionId: opened.sessionId } });
  const [message] = (await poll(port, token, file).promise).messages;
  assert.equal(message.quote, "Beta");
});

test("a comment in a deck reaches the agent with its slide, in the conversation and in the batch", async (t) => {
  const file = htmlFile("deck.html");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const waiting = poll(port, token, file);
  await sleep(30);
  const slide = { number: 6, total: 16, title: "Four moments", selector: "#deck > section:nth-of-type(6)" };
  const { comment } = await ask(port, token, opened, { kind: "element", quote: "Slide 6 · Four moments", slide, feedback: "Move this up" });
  const expected = { number: 6, total: 16, title: "Four moments" };
  assert.deepEqual((await waiting.promise).messages[0].slide, expected);
  await reply(port, token, file, [{ id: comment.id, text: "Will do." }]);

  // Nonsense from the page is dropped, and a note on the whole deck has no slide.
  const { comment: odd } = await ask(port, token, opened, { kind: "selection", quote: "Alpha", slide: { number: "x" }, feedback: "Hm" });
  const { comment: all } = await ask(port, token, opened, { kind: "overall", slide, feedback: "Shorter overall" });
  assert.equal(odd.slide, undefined);
  assert.equal(all.slide, undefined);

  await send(port, token, opened.key, opened.sessionId);
  const batch = await poll(port, token, file).promise;
  assert.deepEqual(batch.pages[0].comments.map((c) => c.slide), [expected, undefined]);
});

test("comments and edits on a doc stay in the browser until Send, unless one is asked about", async (t) => {
  const file = htmlFile("held.html");
  const { port, token, dispose } = await start(0);
  t.after(() => dispose());
  const opened = await open(port, token, file);
  const post = (route, body) => request(port, token, { method: "POST", route: `/api/page/${opened.key}/${route}`, body: { sessionId: opened.sessionId, ...body } });
  let waiting = poll(port, token, file);
  await sleep(30);

  await post("edit", { label: "p 1", kind: "edited", before: "Alpha", after: "Alpha two" });
  const { comment: first } = j(await post("comment", { kind: "selection", quote: "Alpha", feedback: "Cut this", ask: false }));
  const { comment: second } = j(await post("comment", { kind: "selection", quote: "Beta", feedback: "Which is better?", ask: false }));
  await sleep(60);
  assert.equal(waiting.settled, false, "nothing reaches the agent");

  // Ask agent hands over that one comment, as it stands.
  await post(`comment/${second.id}`, { ask: true });
  const asked = await waiting.promise;
  assert.equal(asked.status, "message");
  assert.deepEqual(asked.messages.map((m) => m.id), [second.id]);
  assert.match(asked.next_step, /presses Send feedback/);
  await reply(port, token, file, [{ id: second.id, text: "1. This 2. That" }]);

  // Writing back is held too.
  waiting = poll(port, token, file);
  await sleep(30);
  await post(`comment/${second.id}`, { reply: "2", ask: false });
  await sleep(60);
  assert.equal(waiting.settled, false);
  assert.equal((await page(port, token, opened)).comments.find((c) => c.id === second.id).state, "held");

  await send(port, token, opened.key, opened.sessionId);
  const batch = await waiting.promise;
  assert.equal(batch.pages[0].edits.length, 1);
  assert.deepEqual(batch.pages[0].comments.map((c) => c.id), [first.id, second.id]);
  assert.equal(batch.pages[0].comments[1].thread.at(-1).text, "2");

  // Said while the agent was already working: the ack must not close it.
  await post(`comment/${first.id}`, { reply: "Keep half of it", ask: false });
  assert.equal((await page(port, token, opened)).unsent.comments, 1);
  await request(port, token, { method: "POST", route: "/api/ack", body: { target: file } });
  const after = await page(port, token, opened);
  assert.deepEqual(after.comments.map((c) => [c.id, c.state]), [[first.id, "held"]]);
  assert.deepEqual(after.done.map((c) => c.id), [second.id]);
});
