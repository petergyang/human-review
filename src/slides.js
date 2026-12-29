/**
 * Slide decks: which slide is on screen, and which ones only look absent.
 *
 * A deck keeps every slide in the page and shows one. Without knowing which,
 * a comment gets filed under whatever the DOM says is nearest, or worse, under
 * an invisible slide stacked on top that caught the click.
 */

const SLIDE_TAGS = /^(section|article|div|li|figure)$/i;
const NOT_SLIDES = /^(tabpanel|dialog|alertdialog|menu)$/;
/** Changes to these are how a deck turns its slides on and off. */
const SWITCHES = ["class", "style", "hidden", "inert", "aria-hidden", "aria-current"];

const flat = (text) => String(text || "").replace(/\s+/g, " ").trim();

/** An element's words as written, with a gap where a <br> or a new block starts. */
function wordsOf(el) {
  let out = "";
  for (const node of el.childNodes) {
    if (node.nodeType === 3) out += node.nodeValue;
    else if (node.nodeType === 1 && !/^(script|style)$/i.test(node.tagName)) {
      const inline = node.tagName !== "BR" && getComputedStyle(node).display === "inline";
      out += inline ? wordsOf(node) : ` ${wordsOf(node)} `;
    }
  }
  return out;
}
const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text);

/** Laid out, so it can catch a click even when it is fully see-through. */
function isLaidOut(el) {
  const css = getComputedStyle(el);
  return css.display !== "none" && css.visibility !== "hidden";
}

const isRendered = (el) => isLaidOut(el) && Number(getComputedStyle(el).opacity || 1) > 0.05;

/** Rendered, and not marked as out of play by the deck itself. */
const isOn = (el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true" && isRendered(el);

/** How much of the window an element covers, 0 to 1. */
function coverage(el) {
  const r = el.getBoundingClientRect();
  const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
  return w > 0 && h > 0 ? (w * h) / (window.innerWidth * window.innerHeight) : 0;
}

const samePlace = (a, b) => {
  const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
  return Math.abs(p.left - q.left) < 4 && Math.abs(p.top - q.top) < 4;
};

const beside = (el) => {
  const r = el.getBoundingClientRect();
  return r.right <= 1 || r.left >= window.innerWidth - 1;
};

function snaps(el) {
  for (let node = el; node; node = node.parentElement) {
    const type = getComputedStyle(node).scrollSnapType;
    if (type && type !== "none") return true;
  }
  return false;
}

/** Three or more same-tag children that share a class, or are sections. */
function slidesIn(parent) {
  const groups = new Map();
  for (const child of parent.children) {
    if (!SLIDE_TAGS.test(child.tagName) || NOT_SLIDES.test(child.getAttribute("role") || "")) continue;
    if (!groups.has(child.tagName)) groups.set(child.tagName, []);
    groups.get(child.tagName).push(child);
  }
  for (const [tag, kids] of groups) {
    if (kids.length < 3) continue;
    if (/^(section|article)$/i.test(tag)) return kids;
    const shared = [...kids[0].classList].some((name) => kids.every((kid) => kid.classList.contains(name)));
    if (shared) return kids;
  }
  return null;
}

/**
 * The slide showing in a group, or null when the group is not a deck. An
 * ordinary page of sections stacked down the page is not one: every section is
 * on, and the others are simply further down.
 */
function showing(kids) {
  const on = kids.filter(isOn);
  const big = on.map((el) => ({ el, area: coverage(el) })).filter((s) => s.area >= 0.4);
  if (!big.length) return null;
  big.sort((a, b) => b.area - a.area);
  let el = big[0].el;
  // Several in the same spot, none marked: the one on top is the one seen.
  const stack = big.filter((s) => samePlace(s.el, el)).map((s) => s.el);
  if (stack.length > 1) {
    const hit = document.elementFromPoint?.(window.innerWidth / 2, window.innerHeight / 2);
    el = stack.find((s) => s.contains(hit)) || stack[stack.length - 1];
  }
  const rest = on.filter((s) => s !== el);
  if (rest.every((s) => samePlace(s, el) || beside(s)) || snaps(kids[0].parentElement)) return el;
  return null;
}

function findDeck(isOurs) {
  for (const parent of [document.body, ...document.body.querySelectorAll("*")]) {
    if (parent.children.length < 3 || isOurs(parent)) continue;
    const kids = slidesIn(parent);
    if (kids && showing(kids)) return { parent, tag: kids[0].tagName };
  }
  return null;
}

/** The words a person would call this slide by. */
function titleOf(slide) {
  const headings = [...slide.querySelectorAll("h1,h2,h3,h4,h5,h6")];
  // The biggest heading names a slide; a small one above it is often a kicker.
  headings.sort((a, b) => a.tagName.localeCompare(b.tagName));
  for (const heading of headings) {
    const text = flat(wordsOf(heading));
    if (text && isRendered(heading)) return clip(text, 80);
  }
  return clip(flat(wordsOf(slide)), 60);
}

/** A button that only moves between slides. */
const MOVES = /(^|[^a-z])(prev|previous|next|back|forward)([^a-z]|$)/i;
const ARROW = /^[\s←→‹›«»<>❮❯◀▶➜]+$/;
function movesSlides(button) {
  if (button.closest("form")) return false;
  const text = flat(button.textContent);
  if (text) return ARROW.test(text) || /^\W*(prev|previous|next|back)( (slide|card|page))?\W*$/i.test(text);
  return MOVES.test([button.id, button.className, button.getAttribute("aria-label"), button.title].join(" "));
}

/**
 * Follow the deck on this page, if there is one. `onChange` gets the slide on
 * screen as `{ number, total, title, selector }`, or null.
 */
export function watchSlides({ isOurs, cssPath, onChange }) {
  let deck = null;
  let current = null;
  let last = "null";
  let scannedAt = 0;
  let queued = 0;
  let unsure = 0;

  const cover = document.createElement("style");
  cover.setAttribute("data-eh-sdk", "");
  document.head.appendChild(cover);

  const observer = new MutationObserver(() => schedule());

  const describe = (slide) => {
    const kids = slidesIn(deck.parent) || [];
    // Cards the deck hides from readers, such as chapter wipes, are not slides.
    const extra = (el) => el !== slide && el.getAttribute("aria-hidden") === "true" && !el.hasAttribute("inert") && isRendered(el);
    const counted = kids.filter((el) => !extra(el));
    return { number: counted.indexOf(slide) + 1, total: counted.length, title: titleOf(slide), selector: cssPath(slide) };
  };

  /**
   * A see-through slide lying over the current one takes its clicks, so the
   * reviewer would comment on, or type into, a slide they cannot see.
   */
  function uncover(kids) {
    const over = current ? kids.filter((el) => el !== current && isLaidOut(el) && samePlace(el, current)) : [];
    const paths = over.map(cssPath);
    const css = paths.length ? `${paths.flatMap((p) => [p, `${p} *`]).join(",")}{pointer-events:none!important}` : "";
    if (cover.textContent !== css) cover.textContent = css;
  }

  function refresh() {
    clearTimeout(queued);
    queued = 0;
    // Judge the page's own stacking, not the one our rule makes.
    if (cover.sheet) cover.sheet.disabled = true;
    try {
      let kids = deck && deck.parent.isConnected ? slidesIn(deck.parent) : null;
      let shown = kids && showing(kids);
      if (shown) unsure = 0;
      else if (kids && current?.isConnected && unsure < 6) {
        // Mid-move, a deck shows both slides or neither. Keep the last one and look again.
        unsure += 1;
        shown = current;
        schedule(250);
      } else if (Date.now() - scannedAt <= 1000) {
        schedule(1000);
      } else {
        scannedAt = Date.now();
        unsure = 0;
        deck = findDeck(isOurs);
        observer.disconnect();
        if (deck) {
          observer.observe(deck.parent, { subtree: true, childList: true, attributes: true, attributeFilter: SWITCHES });
          kids = slidesIn(deck.parent);
          shown = showing(kids);
        }
      }
      current = shown || null;
      uncover(kids || []);
    } finally {
      if (cover.sheet) cover.sheet.disabled = false;
    }
    const slide = current ? describe(current) : null;
    const now = JSON.stringify(slide);
    if (now !== last) {
      last = now;
      onChange(slide);
    }
    return slide;
  }

  function schedule(ms = 60) {
    if (!queued) queued = setTimeout(refresh, ms);
  }

  for (const type of ["click", "keyup", "transitionend", "animationend", "scroll"]) {
    document.addEventListener(type, () => schedule(type === "scroll" ? 150 : 60), { capture: true, passive: true });
  }
  window.addEventListener("hashchange", () => schedule());
  window.addEventListener("resize", () => schedule(150));
  window.addEventListener("load", () => schedule());

  const slideAround = (node) => {
    if (!deck || !node) return null;
    let el = node.nodeType === 1 ? node : node.parentElement;
    while (el && el.parentElement !== deck.parent) el = el.parentElement;
    return el && (slidesIn(deck.parent) || []).includes(el) ? el : null;
  };

  refresh();
  return {
    refresh,
    /** The slide element holding a node, or null. */
    slideAround,
    /** The slide a comment on this node is about: its own, else the one on screen. */
    slideFor: (node) => {
      const own = slideAround(node);
      if (own) return describe(own);
      return current ? describe(current) : null;
    },
    title: titleOf,
    /** What to call a slide clicked as a whole, or "" for anything smaller. */
    nameFor: (el) => {
      if (!deck || el.parentElement !== deck.parent || slideAround(el) !== el) return "";
      const { number, title } = describe(el);
      return `Slide ${number}${title ? ` · ${title}` : ""}`;
    },
    /** True when this block wraps the whole deck, so naming it says nothing. */
    wraps: (el) => !!deck && el !== current && el.contains(deck.parent),
    current: () => current,
    isMover: (target) => {
      const button = current && target?.closest?.("button, [role='button']");
      return !!button && !slideAround(button) && movesSlides(button);
    },
  };
}
