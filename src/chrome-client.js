/**
 * human-review chrome. Owns the rail UI and every call to the local server.
 * It never touches the artifact DOM directly — the SDK does that, over
 * postMessage, because the artifact iframe lives on the other loopback
 * hostname: a separate origin that can never reach this page or its token.
 */
import { tidy } from "./anchor-text.js";
import { pageUrl, replacePage } from "./chrome-session.js";
import { normalizeHref, wordDiff } from "./editing.js";
import { framePolicy } from "./frame-policy.js";
import { agentPrompt, buildState, buildThread, clampNote, fillBox, initDictation, initTheme, initTopbar, isSwitchingSession, isUnread, makeApi, makeDraft, openTarget, renderSend, renderTargetCrumb, renderTopAgentState, setIcon, toastEdit, wantsAnswer } from "./topbar.js";

/**
 * True when an "Enter" keydown is really an IME confirming its composition
 * (e.g. finalizing kanji conversion), not the user asking to submit.
 */
function isImeCommitEnter(event) {
  return Boolean(event.isComposing || event.keyCode === 229);
}

const $ = (id) => document.getElementById(id);
const frame = $("frame");

const state = {
  sessionId: document.body.dataset.session,
  token: document.body.dataset.token,
  key: null,
  page: null,
  compose: null,
  slide: null, // the slide on screen, when the page is a deck
  wholePage: false, // the next comment is about the whole deck, not that slide
  active: null,
  agent: "idle",
  save: "idle",
  savedAt: "",
  sent: false,
  orphans: new Set(),
  pollCommand: "",
  others: [],
  scroll: { x: 0, y: 0 },
  reloading: false,
  dynamic: false,
  framePolicy: null,
  artifactToken: "",
};

// ------------------------------------------------------------------- server

async function api(path, options) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", "x-human-review-token": state.token, ...(options && options.headers) },
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    const error = new Error(detail.error || `Request failed (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

const draft = makeDraft(makeApi(state.token));

/** Everything on the page: what is open, and what the last changes settled. */
const allComments = () => [...(state.page?.comments || []), ...(state.page?.done || [])];
/** Until the agent reads a comment it can be reworded. After that you write back. */
const replying = (c) => !!c && !isUnread(c);

// Keep the reviewed app on a different loopback origin from the review shell.
// This gives route-aware frameworks a real origin without exposing the parent UI.
const ARTIFACT_HOST = location.hostname === "127.0.0.1" ? "localhost" : "127.0.0.1";
const ARTIFACT_ORIGIN = `${location.protocol}//${ARTIFACT_HOST}:${location.port}`;

// URL reviews keep a real origin. File reviews use an opaque sandbox origin,
// so postMessage requires "*" while the source-window check remains exact.
const toFrame = (message) =>
  frame.contentWindow && frame.contentWindow.postMessage(message, state.framePolicy?.targetOrigin || ARTIFACT_ORIGIN);

/**
 * Point the frame at a page without adding a history entry of its own.
 * Setting `src` records each artifact load in the window's history, so Back
 * would step through frame loads instead of review pages.
 */
function showInFrame(url) {
  try {
    if (frame.contentWindow) {
      frame.contentWindow.location.replace(url);
      return;
    }
  } catch {}
  frame.src = url;
}

function artifactUrl(key, bust = false) {
  const query = bust ? `?t=${Date.now()}` : "";
  return `${ARTIFACT_ORIGIN}/artifact/${state.artifactToken}/${key}/index.html${query}`;
}

/**
 * The server forgot this session — it restarted, or the tab was away longer
 * than the session lives. Open a fresh session on the same target so the
 * page keeps working instead of turning into a dead tab that looks alive.
 */
async function rebootstrap() {
  const target = state.page ? state.page.url || state.page.file : "";
  if (!target) return false;
  try {
    const fresh = await api("/api/session", { method: "POST", body: JSON.stringify({ target }) });
    state.sessionId = fresh.sessionId;
    state.artifactToken = fresh.artifactToken || state.artifactToken;
    history.replaceState({ key: state.key }, "", `${fresh.path}?key=${encodeURIComponent(state.key)}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ask the SDK to ship anything still sitting in its debounce windows, and
 * wait until it has. Navigating away without this drops the last moments of
 * typing. The timeout covers a torn-down or never-booted frame.
 */
let flushWaiter = null;
function flushFrame() {
  return new Promise((resolve) => {
    const settle = () => {
      if (flushWaiter !== settle) return;
      flushWaiter = null;
      resolve();
    };
    flushWaiter = settle;
    toFrame({ type: "eh:flush" });
    setTimeout(settle, 400);
  });
}

async function loadPage(key, { reload = true } = {}) {
  const returning = state.page;
  const moved = state.key !== key;
  state.key = key;
  replacePage(state, await api(pageUrl(key, state.sessionId)));
  state.framePolicy = framePolicy(state.page, ARTIFACT_ORIGIN);
  frame.setAttribute("sandbox", state.framePolicy.sandbox);
  state.orphans = new Set();
  state.slide = null;
  if (moved) {
    state.wholePage = false;
    // What was typed stays with the page it was typed on.
    const held = state.page.draft;
    draft.follow(key, held);
    $("composeText").value = held?.text || "";
    state.compose = held?.about?.compose || null;
    state.editing = state.active = held?.about?.comment || null;
  } else {
    state.compose = null;
    state.wholePage = false;
    if (state.editing) $("composeText").value = "";
    state.editing = null;
    state.active = null;
  }
  state.sent = false;
  state.dynamic = false;
  state.baseHash = null;
  clearTimeout(retryTimer);
  if (reload) {
    state.reloading = true;
    showInFrame(artifactUrl(key));
  }
  render();
  // Coming back to a dev-server page shows the app's own copy again, without
  // the direct edits — which reads as data loss unless we say what happened.
  const edits = state.page.edits ? state.page.edits.length : 0;
  if (returning && state.page.feedbackOnly && edits > 0) {
    toast(`This page renders from your dev server — ${edits} ${edits === 1 ? "edit is" : "edits are"} queued for the agent`);
  }
}

// ------------------------------------------------------------------ history

/**
 * Each page shown in this window is a history entry, so Back returns to the
 * previous page of the review instead of leaving it. The server's idea of
 * the active page follows along, so a reload lands on the same page.
 */
function pushHistory(key) {
  try {
    history.pushState({ key }, "", `/s/${state.sessionId}?key=${encodeURIComponent(key)}`);
  } catch {}
}

window.addEventListener("popstate", async (event) => {
  const key = event.state && event.state.key;
  if (!key || key === state.key || document.querySelector(".ended")) return;
  await flushFrame();
  try {
    await api(`/api/session/${state.sessionId}/goto`, { method: "POST", body: JSON.stringify({ key }) });
  } catch (err) {
    toast(err.message);
    return;
  }
  state.scroll = { x: 0, y: 0 };
  await loadPage(key);
});

// -------------------------------------------------------------------- clock

const clock = () => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

// -------------------------------------------------------------------- render

function render() {
  const page = state.page;
  if (!page) return;
  const label = page.filename || "Human Review";
  document.title = `${label} · Human Review`;
  renderTargetCrumb({ folder: page.copy ? "Copy" : "", file: label });
  renderTopAgentState(state.agent);

  const comments = allComments();
  const edits = page.edits || [];

  $("count").textContent = String(comments.length + edits.length);
  $("yours").hidden = !comments.length && !edits.length;

  // --- compose
  const box = $("composeText");
  const editing = comments.find((c) => c.id === state.editing);
  if (!editing) state.editing = null;
  const about = editing ? (editing.kind === "overall" ? null : editing) : subject();
  const back = replying(editing);
  $("target").textContent = (back ? "Reply  " : editing ? "Editing  " : "") + (about ? tidy(placeOf(about), 140) : "Whole page");
  $("targetClear").hidden = !about && !editing;
  $("targetClear").title = back ? "Stop replying" : editing ? "Stop editing" : "Comment on the whole page instead";
  $("targetClear").setAttribute("aria-label", $("targetClear").title);
  box.placeholder = back ? (editing.state === "done" ? "Still not right? Say what to change" : "Write back…") : state.compose ? "Add a comment…" : "Type on the page to edit it, or add a comment here";
  $("composeAdd").disabled = !box.value.trim();
  if (!editing || back) draft.save(box.value, editing ? { comment: editing.id } : { compose: state.compose });

  // --- comment cards
  const list = $("cards");
  const cards = new Map();
  for (const comment of comments) {
    const card = document.createElement("div");
    card.className = `note-item doc-note${state.active === comment.id ? " active" : ""} is-${comment.state}`;
    card.dataset.id = comment.id;

    const quote = document.createElement("button");
    quote.type = "button";
    quote.className = "doc-quote";
    quote.textContent = comment.kind === "overall" ? "Whole page" : tidy(placeOf(comment), 140);

    const body = document.createElement("p");
    body.className = "note-text";
    body.textContent = comment.feedback;

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.title = "Delete comment";
    remove.setAttribute("aria-label", "Delete comment");
    setIcon(remove, "cross");
    remove.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (state.editing === comment.id) cancelCompose();
      toFrame({ type: "eh:remove", id: comment.id });
      state.page = (await api(`/api/page/${state.key}/comment/${comment.id}`, { method: "DELETE" })).page;
      render();
    });

    const lost = state.orphans.has(comment.id);
    const tag = document.createElement("span");
    tag.className = "sent-tag";
    tag.textContent = lost && comment.state !== "done" ? "Text is gone" : "";
    if (lost) tag.title = "The text this comment was on is no longer on the page";

    card.append(quote, tag, remove, body, clampNote(body));
    const talk = buildThread(comment, state.active === comment.id);
    if (talk) card.append(talk);
    const stands = buildState(comment);
    if (stands) card.append(stands);
    if (comment.state === "new" || comment.state === "held") card.append(askButton(comment));
    card.title = replying(comment) ? "Click to reply" : "Click to edit";
    card.addEventListener("click", () => editComment(comment.id));
    cards.set(comment.id, card);
  }

  // --- your edits, as cards among the comments, in the order you made them
  $("revert").hidden = !edits.length;
  const open = comments.filter((c) => c.state !== "done").map((c) => ({ at: c.createdAt || 0, el: cards.get(c.id) }));
  const typed = edits.map((e) => ({ at: e.at || 0, el: buildEdit(e) }));
  const inOrder = [...open, ...typed].sort((x, y) => x.at - y.at).map((x) => x.el);
  list.replaceChildren(...inOrder, ...comments.filter((c) => c.state === "done").map((c) => cards.get(c.id)));
  renderSave();

  // --- pages you left feedback on but are not looking at
  const others = state.others || [];
  const othersBox = $("othersBox");
  othersBox.hidden = others.length === 0;
  if (others.length) {
    $("othersCount").textContent = String(others.length);
    const list = $("othersList");
    list.textContent = "";
    for (const other of others) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "edit-row other-row";
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = other.filename;
      const count = document.createElement("span");
      count.className = "kind";
      count.textContent = String(other.count);
      row.append(label, count);
      row.addEventListener("click", async () => {
        await flushFrame();
        await api(`/api/session/${state.sessionId}/goto`, {
          method: "POST",
          body: JSON.stringify({ key: other.key }),
        });
        state.scroll = { x: 0, y: 0 };
        pushHistory(other.key);
        await loadPage(other.key);
      });
      list.append(row);
    }
  }

  // --- send: only what the agent does not have yet counts. Items from a
  // batch that is delivered or queued stay listed until the ack, marked sent.
  const otherTotal = others.reduce((sum, o) => sum + o.count, 0);
  const unsent = page.unsent || { comments: page.comments.length, edits: edits.length };
  const total = unsent.comments + unsent.edits + otherTotal;
  // An overall note is sendable on its own — the server already accepts
  // note-only batches; the button must not stay dead while one is typed.
  const hasNote = !!box.value.trim() && (!editing || editing.sent || editing.state === "done");
  const send = $("send");
  const delivered = state.agent === "working";
  const queued = state.agent === "queued";
  const stranded = state.agent === "stranded";
  // While the agent works, anything new can still be sent: it queues behind
  // the batch in flight and ships with the agent's next poll.
  const nothingNew = total === 0 && !hasNote;
  const busy = state.sent || (queued && nothingNew);
  send.disabled = nothingNew || busy;
  const settled = state.sent || (nothingNew && (delivered || queued || stranded));
  // The agent pill beside the button says what happens to it from here.
  renderSend(settled ? "Sent" : "Send feedback", settled ? 0 : total, comments.some(wantsAnswer));
  send.hidden = nothingNew && !settled;

  // If nothing is polling, the loop would otherwise dead-end silently, so hand
  // over the exact command to run. Server-authoritative, so it survives a browser refresh.
  $("handoff").hidden = !stranded;
  if (stranded) $("handoffCmd").textContent = agentPrompt(state.pollCommand || page.pollCommand);
}

/** The agent sees nothing until Send feedback, unless you want its answer to one comment first. */
function askButton(comment) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ask-agent";
  button.textContent = "Ask agent";
  button.title = "Get an answer to this one now. Nothing is changed until you send feedback.";
  button.addEventListener("click", async (event) => {
    event.stopPropagation();
    try {
      // Words still in the box are part of what you are asking.
      if (state.editing === comment.id && $("composeText").value.trim()) await saveEdit();
      if (state.editing === comment.id && $("composeText").value.trim()) return; // it did not save
      const body = JSON.stringify({ ask: true, sessionId: state.sessionId });
      state.page = (await api(`/api/page/${state.key}/comment/${comment.id}`, { method: "POST", body })).page;
      if (state.editing === comment.id) cancelCompose();
      asked = comment.id;
      render();
    } catch (err) {
      toast(err.message);
    }
  });
  return button;
}

const editKey = (edit) => `${edit.label}\u0000${edit.kind}`;

/** Something you changed on the page itself: what it said, and what it says now. */
function buildEdit(edit) {
  const card = document.createElement("div");
  card.className = `note-item doc-note edit-note${state.activeEdit === editKey(edit) ? " active" : ""}`;
  card.dataset.edit = editKey(edit);

  const label = document.createElement("span");
  label.className = "doc-quote";
  label.textContent = edit.label.replace(BLOCK_SUFFIX, "");
  const kind = document.createElement("span");
  kind.className = "sent-tag";
  kind.textContent = edit.sent ? "Sent" : { deleted: "You deleted", moved: "You moved", inserted: "You added" }[edit.kind] || "You edited";
  card.append(label, kind);

  if (!edit.sent) {
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "row-undo";
    undo.textContent = "Undo";
    undo.title = edit.kind === "moved" ? "Put this block back where it was" : edit.kind === "deleted" ? "Restore this block" : edit.kind === "inserted" ? "Remove this block" : "Put the original wording back";
    undo.addEventListener("click", (event) => {
      event.stopPropagation();
      undoBlock(edit);
    });
    card.append(undo);
  }

  const body = document.createElement("p");
  body.className = "note-text diff";
  const before = tidy(edit.before || "");
  const after = tidy(edit.after || "");
  if (edit.kind === "moved" || (edit.kind === "edited" && before === after)) {
    body.textContent = edit.kind === "moved" ? after : `Formatting: ${after || "image"}`;
  } else {
    // Without the original there is nothing to compare, so show what it says now.
    const parts = edit.kind === "edited" && !before ? [{ op: "same", text: after }] : wordDiff(before, after);
    parts.forEach(({ op, text }, i) => {
      const part = document.createElement(op === "same" ? "span" : op);
      part.textContent = text;
      body.append(...(i ? [" "] : []), part);
    });
  }
  if (body.textContent) card.append(body, clampNote(body));

  if (edit.kind !== "deleted") {
    card.title = "Click to see it on the page";
    card.addEventListener("click", () => {
      state.activeEdit = editKey(edit);
      toFrame({ type: "eh:showEdit", label: edit.label, after: edit.after });
      render();
    });
  }
  return card;
}

function renderSave() {
  const line = $("saveLine");
  // Only a plain HTML file is saved as you type. Everywhere else the agent
  // applies the edits after Send feedback, so there is no save to report.
  const page = state.page;
  line.hidden = !page?.edits?.length || page.kind === "url" || page.markdown || state.dynamic;
  if (line.hidden) return;
  line.className = `save-line ${state.save === "saving" ? "saving" : state.save === "failed" ? "failed" : ""}`;
  const name = state.page ? state.page.filename : "";
  if (state.save === "saving") $("saveText").textContent = `Saving to ${name}…`;
  else if (state.save === "failed") $("saveText").textContent = "Couldn't save — retrying…";
  else $("saveText").textContent = state.savedAt ? `Saved to ${name} · ${state.savedAt}` : `Saved to ${name}`;
}

/** Clicking a comment points the box at it: to reword it, or to write back. */
async function editComment(id) {
  if (state.editing === id) return $("composeText").focus();
  if ($("composeText").value.trim()) await commitCompose();
  if ($("composeText").value.trim()) return; // it did not save
  const comment = allComments().find((c) => c.id === id);
  if (!comment) return;
  if (state.compose) toFrame({ type: "eh:cancel" });
  state.compose = null;
  state.editing = id;
  $("composeText").value = replying(comment) ? "" : comment.feedback;
  setActive(id, true);
  if (replying(comment)) $("composeText").focus();
  else fillBox($("composeText"), comment.feedback);
}

async function saveEdit() {
  const comment = allComments().find((c) => c.id === state.editing);
  const feedback = $("composeText").value.trim();
  if (replying(comment)) {
    try {
      const body = JSON.stringify({ reply: feedback, sessionId: state.sessionId, ask: false });
      state.page = (await api(`/api/page/${state.key}/comment/${comment.id}`, { method: "POST", body })).page;
      state.sent = false;
    } catch (err) {
      return toast(err.message);
    }
  } else if (comment && feedback !== comment.feedback) {
    try {
      const result = await api(`/api/page/${state.key}/comment/${comment.id}`, { method: "PATCH", body: JSON.stringify({ feedback }) });
      state.page = result.page;
      toastEdit(result.delivery);
      if (result.delivery !== "updated-pending") state.sent = false;
      if (result.delivery === "resend") {
        // The retired id no longer marks anything; the new one takes over.
        toFrame({ type: "eh:remove", id: comment.id });
        toFrame({ type: "eh:anchors", comments: anchored() });
      }
    } catch (err) {
      return toast(err.message);
    }
  }
  $("composeText").value = "";
  state.editing = null;
  state.active = null;
  render();
}

function toast(message, { action = "", onAction = null, ms = 3200 } = {}) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  if (action && onAction) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toast-action";
    button.textContent = action;
    button.addEventListener("click", () => {
      el.remove();
      onAction();
    });
    el.append(button);
  }
  document.body.append(el);
  setTimeout(() => el.remove(), ms);
}

/**
 * Edit rows post asynchronously; an undo must land after the row it reverses,
 * or the DELETE clears nothing and the row ships anyway.
 */
let editChain = Promise.resolve();

/** Ask the editor to put the block back; the row is dropped once it confirms (eh:undone). */
function undoBlock({ label, kind }) {
  const row = (state.page?.edits || []).find((e) => e.label === label && e.kind === kind);
  toFrame({ type: "eh:undo", label, kind, before_html: row?.before_html, after: row?.after });
}

function dropEditRow(label, kind) {
  editChain = editChain.then(async () => {
    try {
      state.page = (await api(`/api/page/${state.key}/edit`, { method: "DELETE", body: JSON.stringify({ label, kind }) })).page;
      render();
    } catch (err) {
      toast(err.message);
    }
  });
}

function setActive(id, scroll) {
  state.active = id;
  state.activeEdit = "";
  toFrame({ type: "eh:activate", id, scroll: !!scroll });
  render();
}

// ------------------------------------------------------------------ compose

/**
 * The card deliberately does not steal focus. The selection stays live in the
 * document so you can type over it or delete it; click the card when you want
 * to comment on it instead.
 */
async function openCompose(detail) {
  if ($("composeText").value.trim()) await commitCompose();
  if (state.editing && $("composeText").value.trim()) return; // it did not save
  state.editing = null;
  state.compose = detail;
  render();
  toFrame({ type: "eh:composeOpen" });
  $("composeText").value = "";
}

/** The page moved to another slide. With nothing typed, the box moves with it. */
function showSlide(slide) {
  const moved = slide?.selector !== state.slide?.selector;
  state.slide = slide;
  if (moved && !state.editing && !$("composeText").value.trim()) cancelCompose();
  else render();
}

/** A comment on a whole block is named by the block's first words. */
const nameOf = (item) => item.fixed_quote || item.anchor?.text || item.quote;
/** In a deck, the slide comes first. A comment on a whole slide is already named by it. */
const placeOf = (item) => {
  const name = nameOf(item);
  return item.slide && !name.startsWith(slideName(item.slide)) ? `Slide ${item.slide.number} · ${name}` : name;
};
const slideName = (slide) => `Slide ${slide.number}${slide.title ? ` · ${slide.title}` : ""}`;

/** What a comment typed now is about: the spot clicked, else the slide on screen, else the whole page. */
function subject() {
  if (state.compose) return state.compose;
  const slide = state.wholePage ? null : state.slide;
  if (!slide) return null;
  const name = slideName(slide);
  return { kind: "element", quote: name, anchor: { selector: slide.selector, label: name, text: name }, slide };
}

/** "Before we left · p 3" is exact for the agent. People only need the heading. */
const BLOCK_SUFFIX = / · (new )?(p|li|ul|ol|dl|dt|dd|div|section|article|figure|figcaption|blockquote|pre|table|t[rdh]|img|svg|video|h[1-6])( \d+)?( \(\d+\))?$/;

/** Comments tied to a spot on the page, which is all the page can mark. A finished one marks its fix. */
const anchored = () =>
  allComments()
    .filter((c) => c.kind !== "overall")
    .map((c) => (c.state === "done" && c.fixed_quote ? { ...c, kind: "selection", anchor: { quote: c.fixed_quote } } : c));

function cancelCompose() {
  $("composeText").value = "";
  state.wholePage = false;
  if (state.compose) toFrame({ type: "eh:cancel" });
  state.compose = null;
  if (state.editing) state.active = null;
  state.editing = null;
  render();
}

/** The last comment you asked the agent about. If the agent asks back, the box turns to it, unless you moved on. */
let asked = "";
function answerNext() {
  const c = allComments().find((x) => x.id === asked);
  const idle = !state.editing && !state.compose && !$("composeText").value.trim();
  const here = document.activeElement === $("composeText") || document.activeElement === document.body;
  if (idle && here && wantsAnswer(c)) editComment(c.id);
}

/** Enter keeps the comment here with your edits. The agent gets it all on Send feedback. */
async function commitCompose() {
  dictation.stop();
  const compose = subject();
  const feedback = $("composeText").value.trim();
  if (!feedback) return;
  if (state.editing) return saveEdit();
  const about = compose ? { kind: compose.kind, quote: compose.quote, anchor: compose.anchor, slide: compose.slide } : { kind: "overall" };
  let result;
  try {
    result = await api(`/api/page/${state.key}/comment`, {
      method: "POST",
      body: JSON.stringify({ ...about, feedback, sessionId: state.sessionId, ask: false }),
    });
  } catch (err) {
    return toast(err.message);
  }
  if (compose) toFrame({ type: "eh:commit", id: result.comment.id });
  $("composeText").value = "";
  state.compose = null;
  state.wholePage = false;
  state.page = result.page;
  state.active = result.comment.id;
  state.activeEdit = "";
  state.sent = false;
  // A comment picked up from an earlier window has no live highlight to keep.
  if (compose) toFrame({ type: "eh:anchors", comments: anchored() });
  render();
}

// -------------------------------------------------------------------- saving

let retryTimer = null;
let saveAttempts = 0;

/** A fresh serialization from the SDK always starts a fresh attempt budget. */
function saveNow(html) {
  saveAttempts = 0;
  return saveHtml(html, state.key);
}

async function saveHtml(html, key) {
  clearTimeout(retryTimer);
  // A retry that outlived a page switch must never write into the new page.
  if (key !== state.key) return;
  if (!state.baseHash) {
    // The on-disk baseline hasn't arrived yet; wait for it rather than write blind.
    saveAttempts += 1;
    if (saveAttempts <= 20) retryTimer = setTimeout(() => saveHtml(html, key), 500);
    else {
      state.save = "failed";
      renderSave();
    }
    return;
  }
  try {
    const result = await api(`/api/page/${key}/save`, { method: "POST", body: JSON.stringify({ html, baseHash: state.baseHash }) });
    state.baseHash = result.hash || null;
    state.save = "saved";
    state.savedAt = clock();
    saveAttempts = 0;
  } catch (err) {
    if (err.status === 409) {
      // Someone else — usually the agent — wrote the file first. Their version
      // arrives via the reload event; this save is abandoned, not retried.
      state.baseHash = null;
      state.save = "idle";
      saveAttempts = 0;
      renderSave();
      return;
    }
    saveAttempts += 1;
    state.save = "failed";
    if (saveAttempts < 5) retryTimer = setTimeout(() => saveHtml(html, key), 2000);
    else toast("Couldn't save — your edits still reach the agent as feedback");
  }
  renderSave();
}

// ------------------------------------------------------------ frame messages

window.addEventListener("message", async (event) => {
  if (!frame.contentWindow || event.source !== frame.contentWindow) return;
  if (!state.framePolicy || event.origin !== state.framePolicy.incomingOrigin) return;
  const msg = event.data || {};

  switch (msg.type) {
    case "eh:ready": {
      showSlide(msg.slide || null);
      if (state.reloading) {
        toFrame({ type: "eh:restoreScroll", x: state.scroll.x, y: state.scroll.y });
        state.reloading = false;
      }
      if (state.page && (state.page.markdown || state.page.feedbackOnly)) {
        // Rendered sources are editable here but never serialized over their source.
        toFrame({ type: "eh:feedbackOnly" });
      }
      // Before the highlights: a Markdown page gets your edits put back in first.
      toFrame({ type: "eh:edits", rows: state.page?.edits || [], apply: !!state.page?.markdown });
      toFrame({ type: "eh:anchors", comments: anchored() });
      if (state.page && !state.page.markdown && !state.page.feedbackOnly) {
        // Hand the SDK the on-disk HTML so it can spot self-rendering pages.
        api(`/api/page/${state.key}/raw`)
          .then((raw) => {
            state.baseHash = raw.hash || null;
            toFrame({ type: "eh:raw", html: raw.html });
          })
          .catch(() => {});
      }
      break;
    }
    case "eh:compose":
      await openCompose({ kind: msg.kind, quote: msg.quote, anchor: msg.anchor, slide: msg.slide || null });
      break;
    case "eh:slide":
      showSlide(msg.slide || null);
      break;
    case "eh:dismiss":
      if (!$("composeText").value.trim()) cancelCompose();
      break;
    case "eh:activate":
      setActive(msg.id, false);
      break;
    case "eh:anchorStatus":
      state.orphans = new Set(msg.orphaned || []);
      render();
      break;
    case "eh:notInView":
      toast(msg.slide ? `That comment is on slide ${msg.slide.number}` : "That comment is not visible in this view");
      break;
    case "eh:edit":
      editChain = editChain.then(async () => {
        state.page = (await api(`/api/page/${state.key}/edit`, {
          method: "POST",
          body: JSON.stringify({
            label: msg.label,
            kind: msg.kind,
            before: msg.before,
            after: msg.after,
            before_html: msg.before_html,
            after_html: msg.after_html,
            moved_after: msg.moved_after,
            moved_before: msg.moved_before,
            inserted_after: msg.inserted_after,
            inserted_before: msg.inserted_before,
            staged_assets: msg.staged_assets,
          }),
        })).page;
        state.sent = false;
        state.activeEdit = editKey(msg);
        state.active = null;
        render();
        [...$("cards").children].find((el) => el.dataset.edit === state.activeEdit)?.scrollIntoView({ block: "nearest" });
      });
      await editChain.catch((err) => toast(err.message));
      break;
    case "eh:undoable":
      toast(msg.kind === "moved" ? `Moved “${tidy(msg.label, 40)}” — ⌘Z or Undo to put it back` : `Deleted “${tidy(msg.label, 40)}” — ⌘Z or Undo to restore`, {
        action: "Undo",
        ms: 8000,
        onAction: () => undoBlock(msg),
      });
      break;
    case "eh:undone":
      document.querySelectorAll(".toast").forEach((el) => el.remove());
      dropEditRow(String(msg.label || ""), String(msg.kind || ""));
      // Putting a block back drops the highlights inside it.
      toFrame({ type: "eh:anchors", comments: anchored() });
      break;
    case "eh:unedited":
      dropEditRow(String(msg.label || ""), String(msg.kind || ""));
      break;
    case "eh:undoFailed":
      toast(
        msg.kind === "moved" ? "Can't put that one back after a reload — drag it where you want it"
        : msg.kind === "deleted" ? "Can't restore that one after a reload"
        : "Can't undo that one here. Change it on the page instead"
      );
      break;
    case "eh:asset":
      try {
        const saved = await fetch(`/api/page/${state.key}/asset?type=${encodeURIComponent(msg.assetType || "")}`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", "x-human-review-token": state.token },
          body: msg.bytes,
        });
        const data = await saved.json();
        if (!saved.ok) throw new Error(data.error || "could not save the pasted image");
        toFrame({ type: "eh:assetSaved", id: msg.id, src: data.src, stagedId: data.stagedId });
      } catch (err) {
        toast(err.message);
        toFrame({ type: "eh:assetFailed", id: msg.id });
      }
      break;
    case "eh:saving":
      state.save = "saving";
      renderSave();
      break;
    case "eh:html":
      await saveNow(msg.html);
      break;
    case "eh:clean":
      // Serialization matched what is already on disk; nothing to write.
      state.save = state.savedAt ? "saved" : "idle";
      renderSave();
      break;
    case "eh:dynamic":
      if (!state.dynamic) {
        state.dynamic = true;
        // The batch says whether edits are on disk; a self-rendering page's are not.
        api(`/api/page/${state.key}/mode`, { method: "POST", body: JSON.stringify({ dynamic: true }) }).catch(() => {});
      }
      renderSave();
      break;
    case "eh:flushed":
      if (flushWaiter) flushWaiter();
      break;
    case "eh:scroll":
      state.scroll = { x: msg.x, y: msg.y };
      break;
    case "eh:external": {
      // This side is what actually calls window.open, so it re-checks the
      // scheme rather than trusting the frame: a javascript: or data: URL
      // arriving here would run on this origin, next to the token.
      const external = normalizeHref(msg.href);
      if (external) window.open(external, "_blank", "noopener");
      break;
    }
    case "eh:navigate":
      try {
        const result = await api(`/api/session/${state.sessionId}/navigate`, {
          method: "POST",
          body: JSON.stringify({ href: msg.href }),
        });
        state.scroll = { x: 0, y: 0 };
        pushHistory(result.key);
        await loadPage(result.key);
      } catch (err) {
        toast(err.message);
      }
      break;
    default:
      break;
  }
});

// ---------------------------------------------------------------- rail wiring

$("composeAdd").addEventListener("click", commitCompose);
$("targetClear").addEventListener("click", () => {
  if (state.editing) return cancelCompose();
  toFrame({ type: "eh:cancel" });
  state.compose = null;
  state.wholePage = true;
  render();
  $("composeText").focus();
});

$("composeText").addEventListener("input", () => {
  // Words belong to the slide they were started on, even if you flip ahead.
  if (!state.editing && $("composeText").value.trim()) state.compose = subject();
  render(); // an unsaved comment can be sent too
});
$("composeText").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    if (isImeCommitEnter(event)) return;
    event.preventDefault();
    commitCompose();
  }
  if (event.key === "Escape") {
    event.preventDefault();
    cancelCompose();
  }
});

$("send").addEventListener("click", async () => {
  if ($("composeText").value.trim()) await commitCompose();
  if ($("composeText").value.trim()) return; // it did not save, and a toast says why
  try {
    await api(`/api/page/${state.key}/send`, {
      method: "POST",
      body: JSON.stringify({ sessionId: state.sessionId, note: "" }),
    });
    state.sent = true;
    render();
  } catch (err) {
    toast(err.message);
  }
});

$("revert").addEventListener("click", async () => {
  const count = state.page.edits.length;
  if (!window.confirm(`Discard all ${count} of your edits?`)) return;
  // Stop the SDK's debounced save and our own retries first, so a queued save
  // can't land after the revert and write the edits straight back.
  toFrame({ type: "eh:abortSave" });
  clearTimeout(retryTimer);
  state.baseHash = null;
  try {
    state.page = (await api(`/api/page/${state.key}/revert`, { method: "POST" })).page;
    state.save = "idle";
    state.savedAt = "";
    render();
  } catch (err) {
    toast(err.message);
  }
});

/** Once the review is over or the tab is leaving, nothing may open a new session. */
let finished = false;

/** The session is over: freeze the page and say so. Feedback is already safe. */
function showEnded(message) {
  finished = true;
  if (document.querySelector(".ended")) return;
  if (events) events.close();
  clearTimeout(retryTimer);
  const overlay = document.createElement("div");
  overlay.className = "ended";
  const title = document.createElement("h2");
  title.textContent = "Review ended";
  const line = document.createElement("p");
  line.textContent = message || "Your comments are saved.";
  const again = document.createElement("button");
  again.type = "button";
  again.className = "btn-primary";
  again.textContent = "Reopen";
  again.onclick = () =>
    openTarget(makeApi(state.token), { target: state.page.url || state.page.file }).catch(() => {
      line.textContent = "Couldn't reopen it. Ask your agent to open this page again.";
    });
  overlay.append(title, line, ...(state.page ? [again] : []));
  document.body.append(overlay);
}

// A closing tab says so. The review stays open for when it comes back.
// keepalive lets the request outlive the page; sendBeacon cannot
// carry the token header.
window.addEventListener("pagehide", () => {
  if (isSwitchingSession()) return;
  finished = true;
  if (events) events.close();
  try {
    fetch(`/api/session/${state.sessionId}/away`, {
      method: "POST",
      keepalive: true,
      headers: { "x-human-review-token": state.token },
    }).catch(() => {});
  } catch {}
});

async function endReview() {
  const page = state.page;
  const otherTotal = (state.others || []).reduce((sum, o) => sum + o.count, 0);
  const unsent = page ? (page.comments || []).length + (page.edits || []).length + otherTotal : 0;
  const message = unsent
    ? `End this review? ${unsent} ${unsent === 1 ? "item stays" : "items stay"} saved for next time.`
    : "End this review? The waiting agent will be told to stop polling.";
  if (!window.confirm(message)) return;
  // Ship anything still sitting in the SDK's debounce windows first.
  await flushFrame();
  try {
    await api(`/api/session/${state.sessionId}/end`, { method: "POST" });
    showEnded();
  } catch (err) {
    toast(err.message);
  }
}

$("handoffCopy").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText($("handoffCmd").textContent);
    button.textContent = "Copied";
    setTimeout(() => {
      button.textContent = "Copy prompt";
    }, 1600);
  } catch {
    $("handoffCmd").parentElement.hidden = false;
    toast("Couldn't copy. Select the prompt instead.");
  }
});

const dictation = initDictation({ button: $("dictate"), field: $("composeText"), status: $("dictateStatus") });

const topbar = initTopbar({
  sessionId: state.sessionId,
  token: state.token,
  mode: "docs",
  onEnd: endReview,
  shortcuts: [
    ["Add comment", "↵"],
    ["Dismiss comment", "Esc"],
    ["Undo a delete or move", "⌘", "Z"],
    ["Send feedback", "⌘", "↵"],
  ],
});
initTheme("light");

document.addEventListener("keydown", (event) => {
  const meta = event.metaKey || event.ctrlKey;
  if (meta && event.key === "Enter") {
    if (isImeCommitEnter(event)) return;
    event.preventDefault();
    if (!$("send").disabled) $("send").click();
    return;
  }
  // ⌘S is reassurance only: flush pending keystrokes, never a state change.
  if (meta && event.key.toLowerCase() === "s") {
    event.preventDefault();
    toFrame({ type: "eh:flush" });
    renderSave();
    return;
  }
  if (event.key === "Escape" && state.compose) cancelCompose();
});

// ------------------------------------------------------------------ events

let events = null;

function connect() {
  const source = new EventSource(`/events/${state.sessionId}`);
  events = source;
  // Another window on this session hit End review, or the server gave up on
  // a tab that never came back.
  source.addEventListener("ended", (event) => {
    let reason = "ended";
    try {
      reason = JSON.parse(event.data).reason || reason;
    } catch {}
    showEnded(reason === "window_closed" ? "This tab was away for a while. Your comments are saved." : undefined);
  });
  source.addEventListener("reload", () => {
    const hadEdits = state.page ? state.page.edits.length : 0;
    state.reloading = true;
    state.dynamic = false;
    // The file on disk changed: queued saves are based on the old version.
    state.baseHash = null;
    clearTimeout(retryTimer);
    showInFrame(artifactUrl(state.key, true));
    api(pageUrl(state.key, state.sessionId)).then((page) => {
      replacePage(state, page);
      state.save = "idle";
      state.savedAt = "";
      render();
      // The agent's version wins, so say so rather than losing the rows silently.
      if (hadEdits && page.edits.length === 0) {
        toast(`Agent rewrote ${hadEdits} ${hadEdits === 1 ? "block" : "blocks"} you had edited`);
      }
    });
  });
  source.addEventListener("agent", (event) => {
    const was = state.agent;
    state.agent = JSON.parse(event.data).state;
    render();
    if (state.agent === "working" && was !== "working") refresh().catch(() => {});
  });
  source.addEventListener("sessions", () => {
    topbar.refreshSessions();
  });
  const refresh = async () => {
    replacePage(state, await api(pageUrl(state.key, state.sessionId)));
    state.sent = false;
    render();
    toFrame({ type: "eh:anchors", comments: anchored() });
  };
  source.addEventListener("refresh", async (event) => {
    await refresh().catch(() => {});
    if (!JSON.parse(event.data || "{}").reply || state.agent === "working") return;
    answerNext();
    if (document.body.classList.contains("collapsed")) toast("Your agent replied");
  });
  let lost = false;
  source.onopen = () => {
    if (lost) refresh().catch(() => {});
    lost = false;
  };
  source.onerror = () => {
    lost = true;
    if (!finished) renderTopAgentState("lost");
    // A dropped connection reconnects on its own. A refused one (the server
    // forgot this session) never will, so open a fresh session instead.
    if (source.readyState !== EventSource.CLOSED || finished) return;
    source.close();
    // A reload closes the connection too, a moment before the page goes.
    setTimeout(async () => {
      if (finished) return;
      if (await rebootstrap()) connect();
      else setTimeout(connect, 2000);
    }, 800);
  };
}

// -------------------------------------------------------------------- start

(async function start() {
  const bootstrap = await api(`/api/session/${state.sessionId}/page`).catch(() => null);
  if (!bootstrap) {
    // Another window took this one's place. Its address leads to the new one.
    location.replace(`/s/${state.sessionId}`);
    return;
  }
  if (bootstrap.page) state.pollCommand = bootstrap.page.pollCommand;
  state.artifactToken = bootstrap.artifactToken || "";
  try {
    history.replaceState({ key: bootstrap.key }, "", `/s/${state.sessionId}?key=${encodeURIComponent(bootstrap.key)}`);
  } catch {}
  await loadPage(bootstrap.key);
  // Ready to type, except on a phone, where it would throw up the keyboard.
  if (!matchMedia("(pointer: coarse)").matches) $("composeText").focus();
  connect();
})();
