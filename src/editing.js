/**
 * Pure editing helpers, shared by the in-page SDK and Node tests.
 *
 * Everything here is deliberately DOM-free: the SDK feeds in strings and
 * computed-style snapshots, and gets back decisions it can apply.
 */

/**
 * The list command for a marker typed at the start of a line, or null.
 * `lead` is everything between the start of the block and the caret, so a
 * marker typed mid-sentence never converts.
 */
export function listCommandFor(lead) {
  const marker = String(lead || "").replace(/\u00a0/g, " ").trim();
  if (/^[-*]$/.test(marker)) return "insertUnorderedList";
  if (/^\d{1,3}[.)]$/.test(marker)) return "insertOrderedList";
  return null;
}

/**
 * What changed between two versions of a block, word by word: a list of
 * { op: "same" | "del" | "ins", text }. Long unchanged stretches keep only the
 * words next to a change, so one new word in a long paragraph stays easy to spot.
 */
export function wordDiff(before, after, { context = 6 } = {}) {
  const words = (s) => String(s || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const a = words(before);
  const b = words(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);

  const ops = [];
  const push = (op, list) => {
    if (!list.length) return;
    const last = ops.at(-1);
    if (last?.op === op) last.words.push(...list);
    else ops.push({ op, words: [...list] });
  };
  push("same", a.slice(0, head));
  if (midA.length * midB.length > 250000) {
    // Too much rewritten to line up word by word.
    push("del", midA);
    push("ins", midB);
  } else {
    // Longest common subsequence, filled from the end so it reads forward.
    const lcs = Array.from({ length: midA.length + 1 }, () => new Uint32Array(midB.length + 1));
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      for (let k = midB.length - 1; k >= 0; k -= 1) {
        lcs[i][k] = midA[i] === midB[k] ? lcs[i + 1][k + 1] + 1 : Math.max(lcs[i + 1][k], lcs[i][k + 1]);
      }
    }
    let i = 0;
    let k = 0;
    while (i < midA.length || k < midB.length) {
      if (i < midA.length && k < midB.length && midA[i] === midB[k]) {
        push("same", [midA[i]]);
        i += 1;
        k += 1;
      } else if (i < midA.length && (k === midB.length || lcs[i + 1][k] >= lcs[i][k + 1])) push("del", [midA[i++]]);
      else push("ins", [midB[k++]]);
    }
  }
  push("same", a.slice(a.length - tail));

  return ops.map(({ op, words: list }, n) => {
    if (op !== "same" || ops.length === 1) return { op, text: list.join(" ") };
    const first = n === 0;
    const last = n === ops.length - 1;
    const keep = first || last ? context : context * 2;
    if (list.length <= keep + 1) return { op, text: list.join(" ") };
    const start = first ? [] : list.slice(0, context);
    const end = last ? [] : list.slice(-context);
    return { op, text: [...start, "…", ...end].join(" ") };
  });
}

/**
 * Style properties a fresh list needs when the page's CSS reset hides it.
 * Tailwind preflight and similar resets set `list-style: none` and zero the
 * indent, so a just-created list looks like nothing happened. Returns only
 * the properties that are actually broken, so styled pages stay untouched.
 */
export function listStyleFixup(tagName, computed) {
  const patch = {};
  if (computed.listStyleType === "none") {
    patch.listStyleType = /^ol$/i.test(tagName) ? "decimal" : "disc";
  }
  const inset = (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.marginLeft) || 0);
  if (inset < 16) patch.paddingLeft = "1.5em";
  return patch;
}

/**
 * Style a fresh link needs when the page can't distinguish it from prose.
 * Reset stylesheets (`a { color: inherit; text-decoration: inherit }`) make a
 * just-created link invisible; underline it only when neither color nor
 * decoration sets it apart.
 */
export function linkStyleFixup(anchorComputed, parentComputed) {
  const decorated = String(anchorComputed.textDecorationLine || "").includes("underline");
  const recolored = !!parentComputed && anchorComputed.color !== parentComputed.color;
  return decorated || recolored ? {} : { textDecoration: "underline" };
}

/**
 * A typed link, made openable and safe. Bare domains get https://, in-page
 * and relative references pass through, and anything with an executable or
 * unknown scheme (javascript:, data:, …) is rejected outright.
 */
export function normalizeHref(raw) {
  const href = String(raw || "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!href) return "";
  let candidate = href;
  if (!/^(https?:|mailto:|tel:|#|\/|\.)/i.test(href)) {
    const head = href.split(/[/?#]/)[0];
    if (/^([\w-]+\.)+[\w-]+(:\d+)?$/.test(head) || /^localhost(:\d+)?$/i.test(head)) {
      // A bare domain — "example.com", "localhost:3000/wiki" — gets a scheme.
      candidate = `https://${href}`;
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      return "";
    }
  }
  try {
    const parsed = new URL(candidate, "https://relative.invalid");
    if (!/^(https?:|mailto:|tel:)$/i.test(parsed.protocol)) return "";
  } catch {
    return "";
  }
  return candidate;
}
