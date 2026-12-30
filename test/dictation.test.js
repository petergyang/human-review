import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { JSDOM } from "jsdom";

let dom, recs, installs, button, field, status, dictation;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** A browser whose speech recognition does what each test needs. */
async function setup({ available, install } = {}) {
  recs = [];
  installs = [];
  class Recognition {
    constructor() { recs.push(this); }
    get processLocally() { return !!this.local; }
    set processLocally(value) { this.local = value; }
    start() { this.running = true; }
    abort() { this.running = false; }
    hear(text) { this.onresult({ results: [[{ transcript: text }]] }); }
  }
  if (available) Recognition.available = available;
  Recognition.install = (options) => (installs.push(options), install());
  dom.window.SpeechRecognition = Recognition;
  const { initDictation } = await import("../src/topbar.js");
  dictation = initDictation({ button, field, status });
}

beforeEach(() => {
  dom = new JSDOM(`<button id="b"></button><textarea id="f"></textarea><p id="s"></p>`, { url: "http://127.0.0.1/" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Event = dom.window.Event;
  // Node 20 has no navigator, and later versions make it read-only.
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  [button, field, status] = ["b", "f", "s"].map((id) => document.getElementById(id));
});
afterEach(() => dictation.stop());

test("a stalled speech download does not stop the mic from listening", async () => {
  await setup({ available: async () => "downloading", install: () => new Promise(() => {}) });
  button.click();
  assert.match(status.textContent, /Starting the microphone/);
  await wait(1800);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].running, true);
  assert.equal(recs[0].processLocally, false);
  assert.deepEqual(installs[0].processLocally, true);
  recs[0].onstart();
  assert.match(status.textContent, /Listening.*speech service/);
  recs[0].hear("hold this longer");
  assert.equal(field.value, "hold this longer");
});

test("a browser that never answers about on-device speech still listens", async () => {
  await setup({ available: () => new Promise(() => {}) });
  button.click();
  await wait(1200);
  assert.equal(recs[0].running, true);
});

test("speech stays on this computer when the language pack is ready", async () => {
  await setup({ available: async () => "downloadable", install: async () => true });
  button.click();
  await wait(20);
  assert.equal(recs[0].processLocally, true);
  recs[0].onstart();
  assert.doesNotMatch(status.textContent, /speech service/);
});

test("an unusable language pack falls back to the browser's service", async () => {
  await setup({ available: async () => "available" });
  button.click();
  await wait(20);
  recs[0].onerror({ error: "language-not-supported" });
  recs[0].onend();
  assert.equal(recs.length, 2);
  assert.equal(recs[1].processLocally, false);
  recs[1].onstart();
  assert.match(status.textContent, /speech service/);
  assert.equal(dictation.active(), true);
});

test("silence says so, and hearing speech clears it", async () => {
  await setup();
  button.click();
  await wait(20);
  recs[0].onstart();
  recs[0].onerror({ error: "no-speech" });
  assert.match(status.textContent, /Can't hear anything/);
  recs[0].hear("hello");
  assert.match(status.textContent, /Listening/);
});

test("stopping during setup leaves the mic off", async () => {
  await setup({ available: async () => "downloading", install: () => new Promise(() => {}) });
  button.click();
  button.click();
  await wait(1700);
  assert.equal(recs.length, 0);
  assert.equal(button.classList.contains("live"), false);
});
