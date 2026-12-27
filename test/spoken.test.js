import assert from "node:assert/strict";
import test from "node:test";
import { splitSpokenPoints } from "../src/spoken.js";

const pts = (s) => splitSpokenPoints(s).points.map((p) => `${p.n}:${p.text}`);

test("numbered speech becomes separate points", () => {
  assert.deepEqual(pts("1. do this and 2. do that and 3. blah"), ["1:Do this", "2:Do that", "3:Blah"]);
  assert.deepEqual(pts("1 hold this longer and 2 cut the title and then 3 fade out"), ["1:Hold this longer", "2:Cut the title", "3:Fade out"]);
  assert.deepEqual(pts("one hold this longer, two cut the title"), ["1:Hold this longer", "2:Cut the title"]);
  assert.deepEqual(pts("number one looks slow number three is too dark"), ["1:Looks slow", "3:Is too dark"]);
});

test("points can be skipped, and a single named point counts", () => {
  assert.deepEqual(pts("2 is too fast and 3 needs music"), ["2:Is too fast", "3:Needs music"]);
  assert.deepEqual(pts("point two is too fast"), ["2:Is too fast"]);
});

test("amounts and times stay inside the sentence", () => {
  assert.deepEqual(pts("1 hold for 2 seconds and 2 cut 3 frames at 1:02 and 3 make it 1.5 times slower"), ["1:Hold for 2 seconds", "2:Cut 3 frames at 1:02", "3:Make it 1.5 times slower"]);
  assert.deepEqual(pts("make this one longer and trim 2 seconds"), []);
  assert.deepEqual(pts("the middle drags"), []);
});

test("words before the first number are kept", () => {
  const { intro, points } = splitSpokenPoints("Love the music. 1 hold longer, 2 cut this");
  assert.equal(intro, "Love the music.");
  assert.equal(points.length, 2);
  assert.equal(splitSpokenPoints("Okay, 1 hold longer, 2 cut this").intro, "");
});
