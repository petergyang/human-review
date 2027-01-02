import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-security-"));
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
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, raw }));
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("the local server refuses strangers", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());

  const file = path.join(tmp, "page.html");
  fs.writeFileSync(file, "<!doctype html><html><body><p>Hi</p></body></html>");

  await t.test("api calls without the token are rejected", async () => {
    const res = await request(port, { method: "POST", route: "/api/session", body: { file } });
    assert.equal(res.status, 401);
  });

  await t.test("api calls with the token succeed", async () => {
    const res = await request(port, {
      method: "POST",
      route: "/api/session",
      headers: { "x-human-review-token": token },
      body: { file },
    });
    assert.equal(res.status, 200);
  });

  await t.test("browser modules imported by the review client are served", async () => {
    const res = await request(port, { route: "/chrome-session.js" });
    assert.equal(res.status, 200);
    assert.match(res.raw, /export function replacePage/);
    // sdk.js imports this at boot; if the route vanishes the editor never loads.
    const editing = await request(port, { route: "/editing.js" });
    assert.equal(editing.status, 200);
    assert.match(editing.raw, /export function listCommandFor/);
  });

  await t.test("a DNS-rebound host header is rejected everywhere", async () => {
    const res = await request(port, { route: "/health", headers: { host: "evil.example.com" } });
    assert.equal(res.status, 403);
  });

  await t.test("status reports idle before any feedback is sent", async () => {
    const res = await request(port, {
      route: `/api/status?file=${encodeURIComponent(file)}`,
      headers: { "x-human-review-token": token },
    });
    assert.equal(res.status, 200);
    const body = JSON.parse(res.raw);
    assert.equal(body.status, "idle");
    assert.equal(body.feedback_waiting, false);
    assert.equal(body.server_running, true);
  });

  await t.test("the raw route hands back the on-disk html", async () => {
    const opened = await request(port, {
      method: "POST",
      route: "/api/session",
      headers: { "x-human-review-token": token },
      body: { file },
    });
    const { key } = JSON.parse(opened.raw);
    const res = await request(port, {
      route: `/api/page/${key}/raw`,
      headers: { "x-human-review-token": token },
    });
    assert.equal(res.status, 200);
    assert.match(JSON.parse(res.raw).html, /<p>Hi<\/p>/);
  });

  await t.test("the server record keeps its token private", () => {
    const record = path.join(process.env.HUMAN_REVIEW_STATE_DIR, "server.json");
    const saved = JSON.parse(fs.readFileSync(record, "utf8"));
    assert.equal(saved.token, token);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(record).mode & 0o777, 0o600);
    }
  });
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("a reviewed page cannot reach the API token through the start screen", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());
  const auth = { "x-human-review-token": token };
  const file = path.join(tmp, "start.html");
  fs.writeFileSync(file, "<!doctype html><html><body><p>Hi</p></body></html>");

  const opened = JSON.parse((await request(port, { method: "POST", route: "/api/session", headers: auth, body: { file } })).raw);
  const { path: startPath } = JSON.parse((await request(port, { method: "POST", route: "/api/start", headers: auth })).raw);

  const screen = await request(port, { route: startPath });
  assert.equal(screen.status, 200);
  assert.ok(screen.raw.includes(token));

  const guessed = await request(port, { route: `/start/${opened.artifactToken}` });
  assert.equal(guessed.status, 404, "the secret in a reviewed page's address does not open it");
  assert.ok(!guessed.raw.includes(token));

  const otherHost = await request(port, { route: startPath, headers: { host: `localhost:${port}` } });
  assert.equal(otherHost.status, 404, "it is not served where reviewed apps run");
});

test("the localhost proxy stays on the app's own origin", async (t) => {
  const serve = async (name) => {
    const app = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><body>${name} ${req.url}</body></html>`);
    });
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    t.after(() => app.close());
    return `127.0.0.1:${app.address().port}`;
  };
  const app = await serve("reviewed");
  const other = await serve("elsewhere");

  const { port, token, dispose } = await start();
  t.after(() => dispose());
  const opened = JSON.parse(
    (await request(port, { method: "POST", route: "/api/session", headers: { "x-human-review-token": token }, body: { target: `http://${app}/` } })).raw
  );
  const base = `/artifact/${opened.artifactToken}/${opened.key}`;
  assert.equal((await request(port, { route: `${base}/index.html` })).status, 200);

  const plain = await request(port, { route: `${base}/assets/a.css?v=1` });
  assert.match(plain.raw, /reviewed \/assets\/a\.css\?v=1/);

  for (const route of [`${base}/http://${other}/x`, `${base}//${other}/x`, `/.//${other}/x`]) {
    const res = await request(port, { route });
    assert.match(res.raw, /reviewed/, route);
    assert.doesNotMatch(res.raw, /elsewhere/, route);
  }
});
