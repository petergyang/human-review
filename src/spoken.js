/**
 * Splits dictated feedback such as "1 hold this longer and 2 cut the title"
 * into numbered points. Pure text in, plain data out, so it can be tested in
 * Node and shared by any stage.
 */

const WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const MAX = 20;

// "hold for 2 seconds" and "at 12" are amounts, not the start of a point.
const UNIT = /^\s*(?:-|:\d|%|(?:more |or \d+ )?(?:s|x|sec|secs|seconds?|minutes?|mins?|frames?|beats?|times|percent|pixels?|px|points?|shots?|scenes?|clips?|of|or|to)\b)/i;
const AMOUNT = /\b(?:at|to|by|for|from|until|till|about|around|under|over|last|first|next|another|than|least|most|only|just|the|these|those|with|add|scene|shot|clip|version|take|minute|second)\s+$/i;

const tidy = (s) => {
  const t = s
    .replace(/^[\s.,:;)\-–]+/, "")
    .replace(/(?:[\s,;]+(?:and|then|and then|also|number|point))*[\s,;]*$/i, "")
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** @returns {{ intro: string, points: { n: number, text: string }[] }} */
export function splitSpokenPoints(text) {
  const marks = [];
  const finder = /\b(number |point )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;
  for (const m of text.matchAll(finder)) {
    const named = !!m[1];
    const digits = /^\d/.test(m[2]);
    const n = digits ? Number(m[2]) : WORDS.indexOf(m[2].toLowerCase());
    if (n < 1 || n > MAX || n <= (marks.at(-1)?.n || 0)) continue;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    if (/[\d:.]$/.test(before) && !/\D\.$/.test(before)) continue; // inside 1:02 or 1.5
    if (/^[.:]\d/.test(after)) continue;
    if (!named) {
      if (UNIT.test(after) || AMOUNT.test(before)) continue;
      // "this one" is not a point; "and two", or "two" after a pause, is.
      if (!digits && !/(?:^|[.,;:!?]\s*|\b(?:and|then)\s+)$/i.test(before)) continue;
    }
    marks.push({ n, named, start: m.index, end: m.index + m[0].length });
  }
  // A lone bare number is more likely part of a sentence.
  if (!marks.length || (marks.length === 1 && !marks[0].named)) return { intro: text.trim(), points: [] };
  const points = marks
    .map((m, i) => ({ n: m.n, text: tidy(text.slice(m.end, marks[i + 1]?.start ?? text.length)) }))
    .filter((p) => p.text);
  const intro = text.slice(0, marks[0].start).trim();
  return { intro: /^(?:and|then|so|ok|okay|um|uh)?[\s,.]*$/i.test(intro) ? "" : intro, points };
}
