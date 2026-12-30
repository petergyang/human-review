/**
 * Shared chrome for the Docs, Video, and Photo stages: icons, theme, the
 * breadcrumb, agent status, the menu, and the few pieces of rail
 * UI (notes, drafts, toasts) that the media stages have in common.
 */

// -------------------------------------------------------------------- icons

const PATHS = {
  chevron: "M6 9l6 6 6-6",
  sun: "M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M19 5l-1.4 1.4M6.4 17.6L5 19M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0",
  moon: "M20.5 14.5A8.8 8.8 0 0 1 9.5 3.5a8.8 8.8 0 1 0 11 11Z",
  panel: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM15 4v16",
  check: "M5 12.5l4.5 4.5L19 7",
  cross: "M6 6l12 12M18 6L6 18",
  left: "M20 12H4M10 6l-6 6 6 6",
  right: "M4 12h16M14 6l6 6-6 6",
  undo: "M8 4L3.5 8.5 8 13M4 8.5h10a6 6 0 0 1 0 12h-4",
  compare: "M12 3l9 5-9 5-9-5 9-5ZM3.5 12.5L12 17.2l8.5-4.7M3.5 16.8L12 21.5l8.5-4.7",
  zoom: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15.5 15.5L21 21",
  full: "M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  single: "M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM8.5 20h7M12 16v4",
  link: "M9.5 14.5l5-5M8 11l-3 3a3.9 3.9 0 0 0 5.5 5.5l3-3M16 13l3-3a3.9 3.9 0 0 0-5.5-5.5l-3 3",
  swap: "M7 4L3.5 7.5 7 11M4 7.5h16M17 13l3.5 3.5L17 20M20 16.5H4",
  both: "M8 4h11a1 1 0 0 1 1 1v11M4 8h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8Z",
  chat: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  send: "M21.5 2.5L2.5 10l8 3.5 3.5 8 7.5-19ZM10.5 13.5l4-4",
  sound: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11",
  muted: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM16 9.5l5 5M21 9.5l-5 5",
  mic: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7",
  back: "M15 6l-6 6 6 6",
  forward: "M9 6l6 6-6 6",
  docs: "M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM14 3v5h5M9 13h6M9 17h6",
  video: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM10 9v6l5-3z",
  photo: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM3 16l5-5 5 5 3-3 5 5M16.5 9.2h.01",
};
const SOLID = { stop: "M7 7h10v10H7z", play: "M7 4.5v15l12.5-7.5Z", pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" };
const LOGO =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="7" height="20" rx="2" fill="#8f86f5"/><rect x="15" y="2" width="7" height="20" rx="2" fill="#aaa3ff"/><path d="M2 12 22 5v7L2 19Z" fill="#bcb6ff"/></svg>';

export function icon(name) {
  if (name === "logo") return LOGO;
  if (SOLID[name]) return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="${SOLID[name]}"/></svg>`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${PATHS[name] || ""}"/></svg>`;
}

/** Swap an element's icon only when it changes, so hover and focus survive. */
export function setIcon(el, name) {
  if (!el || el.dataset.shown === name) return;
  el.dataset.shown = name;
  el.innerHTML = icon(name);
}

/** Back to plain text, or nothing, where an icon was. */
export function clearIcon(el, text = "") {
  delete el.dataset.shown;
  el.textContent = text;
}

/** Fill every `<i data-icon="…">` placeholder in the page's markup. */
export function hydrateIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((el) => setIcon(el, el.dataset.icon));
}

// ------------------------------------------------------------------ helpers

export function makeApi(token) {
  return async (path, options = {}) => {
    const init = { ...options, headers: { "x-human-review-token": token, "x-human-review-session": document.body.dataset.session || "", ...(options.headers || {}) } };
    if (init.rawBody) init.body = init.rawBody; // a file, sent as it is
    else if (init.body && typeof init.body !== "string") {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(init.body);
    }
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  };
}

export function toast(message) {
  let el = document.querySelector(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = message;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.remove(), Math.max(2400, message.length * 70));
}

/** Enter submits, but not when it is only confirming an IME composition. */
export function isSubmitEnter(e) {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}

/** True while a key press belongs to a field or an open dialog, not the stage. */
export function isTyping(e) {
  return !!e.target?.closest?.("textarea, input, select, [contenteditable]") || !!document.querySelector("dialog[open]");
}

/** The review is over. `reopen` brings it back, comments and all. */
export function showEnded(title, subtitle, reopen) {
  const box = document.createElement("div");
  box.className = "ended";
  const h = document.createElement("h2");
  h.textContent = title;
  const p = document.createElement("p");
  p.textContent = subtitle;
  box.append(h, p);
  if (reopen) {
    const again = document.createElement("button");
    again.type = "button";
    again.className = "btn-primary";
    again.textContent = "Reopen";
    again.onclick = () => reopen().catch(() => (p.textContent = "Couldn't reopen it. Ask your agent to open this file again."));
    box.append(again);
  }
  document.body.replaceChildren(box);
}

// ------------------------------------------------- staying connected, drafts

/** Open the page again in a new window of its own, wherever the review stands. */
export async function openTarget(api, body) {
  const opened = await api("/api/session", { method: "POST", body });
  switchingSession = true;
  location.replace(opened.path);
}

/**
 * Live events for a media stage. A lost connection comes back by itself; when
 * the server no longer knows this window, the same page opens in a new one.
 */
export function connectEvents({ sessionId, api, target, on }) {
  let lost = false;
  const es = new EventSource(`/events/${sessionId}`);
  for (const [type, run] of Object.entries(on)) {
    es.addEventListener(type, (ev) => {
      let data = {};
      try {
        data = JSON.parse(ev.data);
      } catch {}
      if (type === "ended") es.close();
      run(data);
    });
  }
  es.onopen = () => {
    if (lost) on.refresh?.({});
    lost = false;
  };
  es.onerror = () => {
    if (switchingSession) return;
    lost = true;
    renderTopAgentState("lost");
    if (es.readyState !== EventSource.CLOSED) return;
    const retry = () => openTarget(api, target()).catch(() => setTimeout(retry, 2000));
    setTimeout(retry, 500);
  };
}

/**
 * Keeps what is typed but not sent on the server, so closing the tab loses
 * nothing. `about` says what the text was for, to point the box there again.
 */
export function makeDraft(api) {
  let key = "";
  let saved = "";
  let next = null;
  let timer = 0;
  const flush = () => {
    clearTimeout(timer);
    if (!next || !key) return;
    const { body } = next;
    next = null;
    api(`/api/page/${key}/draft`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
  };
  addEventListener("pagehide", flush);
  return {
    flush,
    /** Start following a page, whose stored draft is `draft`. */
    follow(pageKey, draft) {
      flush();
      key = pageKey;
      saved = JSON.stringify({ text: draft?.text || "", about: draft?.about || null });
    },
    save(text, about) {
      if (!key) return;
      const body = text.trim() ? { text, about } : { text: "", about: null };
      const now = JSON.stringify(body);
      if (now === saved) return;
      saved = now;
      next = { body };
      clearTimeout(timer);
      timer = setTimeout(flush, 400);
    },
  };
}

/** What to paste into an agent so it joins the review. */
export const agentPrompt = (pollCommand) =>
  pollCommand
    ? `I'm reviewing a file with Human Review and want you to answer my comments and make the changes. Run \`${pollCommand}\` in the background and follow the next_step in what it prints. Keep doing that until the review ends.`
    : "";

// -------------------------------------------------------------------- notes

const expandedNotes = new Set(); // long comments the reviewer opened, by text
/** Cut a long comment to three lines. Returns its "Show more" button. */
export function clampNote(body) {
  const text = body.textContent;
  const more = document.createElement("button");
  more.type = "button";
  more.className = "note-more";
  const show = () => {
    const open = expandedNotes.has(text);
    body.classList.toggle("clamped", !open);
    more.textContent = open ? "Show less" : "Show more";
    more.setAttribute("aria-expanded", String(open));
    more.hidden = !open && body.scrollHeight <= body.clientHeight + 1;
  };
  more.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!expandedNotes.delete(text)) expandedNotes.add(text);
    show();
  });
  show();
  new ResizeObserver(show).observe(body); // only measurable once it is on the page
  return more;
}

const NOTE_STATES = {
  sent: "Saved",
  replying: "Agent is replying…",
  working: "Making this change…",
  held: "Not sent yet",
  done: "Done",
};
/** True when the agent has not read a comment yet, so it can still be reworded. */
export const isUnread = (c) => !c.sent && !c.thread?.length && (!c.state || c.state === "new" || c.state === "sent");

/** The conversation under a comment. Once it is done, only what came of it, until it is opened. */
export function buildThread(comment, open = false) {
  if (!comment.thread?.length) return null;
  const lines = comment.state === "done" && !open ? comment.thread.slice(-1) : comment.thread;
  const box = document.createElement("div");
  box.className = "talk";
  for (const { from, text } of lines) {
    const line = document.createElement("div");
    line.className = `said-by ${from === "agent" ? "agent" : "you"}`;
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = from === "agent" ? "Agent" : "You";
    const words = document.createElement("p");
    words.textContent = text;
    line.append(who, words);
    box.append(line);
  }
  return box;
}

/** True when the agent asked something: a question, or options to pick from. */
export const wantsAnswer = (c) => {
  const last = c?.state === "open" && c.thread?.at(-1);
  return !!last && last.from === "agent" && (/\?/.test(last.text) || /^\s*[12][.)]\s/m.test(last.text));
};

/** Where a comment stands, or what you can do next. Null when there is nothing to say. */
export function buildState(comment) {
  const label = NOTE_STATES[comment.state] || (comment.state === "open" && comment.thread?.length ? "Reply" : "");
  if (!label) return null;
  const tag = document.createElement("span");
  tag.className = `sent-tag ${label === "Reply" ? "reply" : comment.state}`;
  if (comment.state === "done" || comment.state === "sent") setIcon(tag, "check");
  tag.append(label);
  return tag;
}

/**
 * One comment in a media stage's rail: a marker (pin number or timecode), the
 * text with any replies under it, and a delete button. Clicking it points the
 * comment box at it: to reword it, or to write back once the agent has read it.
 */
export function buildNote({ marker, kind = "pin", text, sent = false, active = false, comment = null, onEdit, onDelete }) {
  const act = !comment || isUnread(comment) ? "edit" : "reply";
  const note = document.createElement("div");
  note.className = `note-item${active ? " active" : ""}${sent ? " sent" : ""}`;
  if (comment?.state) note.classList.add(`is-${comment.state}`);
  if (comment?.t_end && marker.includes(" to ")) note.classList.add("stretch");
  note.title = `Click to ${act}`;
  note.addEventListener("click", onEdit);

  const mark = document.createElement("button");
  mark.type = "button";
  mark.className = `note-mark ${kind}`;
  mark.setAttribute("aria-label", `${act === "edit" ? "Edit" : "Reply to"} comment ${marker}`);
  if (kind === "general") setIcon(mark, "chat");
  else mark.textContent = marker;

  const body = document.createElement("p");
  body.className = "note-text";
  body.textContent = text;

  const del = document.createElement("button");
  del.type = "button";
  del.className = "remove";
  del.title = "Delete comment";
  del.setAttribute("aria-label", "Delete comment");
  setIcon(del, "cross");
  del.addEventListener("click", (e) => {
    e.stopPropagation();
    onDelete();
  });

  const foot = document.createElement("div");
  foot.className = "note-foot";
  foot.append(clampNote(body));
  const talk = comment && buildThread(comment, active);
  const state = comment && buildState(comment);
  if (state) foot.append(state);
  else if (sent) {
    const tag = document.createElement("span");
    tag.className = "sent-tag";
    setIcon(tag, "check");
    tag.append("Sent");
    foot.append(tag);
  }
  note.append(mark, body, del, ...(talk ? [talk] : []), foot);
  return note;
}

/** Put a saved comment in the box, ready to reword from the end. */
export function fillBox(field, text) {
  field.value = text;
  field.focus();
  field.setSelectionRange(text.length, text.length);
  field.scrollTop = field.scrollHeight;
}

/** Say what became of an edit when the agent already had the comment. */
export function toastEdit(delivery) {
  if (delivery === "updated-pending") toast("Updated the feedback waiting for your agent");
  else if (delivery === "resend") toast("The agent already has the old wording, so this goes with the next changes");
}

/**
 * Dictate into a textarea with the browser's own speech recognition. It runs
 * on this computer when the browser can do that; otherwise `status` says the
 * audio goes to the browser's speech service. Setup never holds up listening:
 * a slow language pack is left to download for next time. `onStop` runs after a dictation
 * that heard something. Returns { stop, active }.
 */
export function initDictation({ button, field, status, hint = () => "", onStop }) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  button.hidden = !Recognition;
  let run = null; // the live dictation; null when the mic is off

  const say = (text) => {
    status.textContent = text;
    status.hidden = !text;
  };

  function stop(message = "") {
    const was = run;
    run = null;
    was?.rec?.abort();
    button.classList.remove("live");
    button.setAttribute("aria-pressed", "false");
    button.title = "Dictate";
    button.setAttribute("aria-label", "Dictate");
    setIcon(button, "mic");
    say(message);
    if (was?.heard) onStop?.();
  }

  /** The promise's value, or undefined if it fails or takes too long. */
  const within = (ms, promise) =>
    Promise.race([promise.catch(() => undefined), new Promise((done) => setTimeout(done, ms))]);

  /**
   * On-device needs a language pack. The browser can report one it already has
   * as "downloadable" until install() is called, so give install() a moment,
   * but a real download can take minutes or stall and must not block the mic.
   */
  async function canRunHere(lang) {
    if (!Recognition.available || !("processLocally" in Recognition.prototype)) return false;
    const options = { langs: [lang], processLocally: true };
    try {
      const state = await within(1000, Recognition.available(options));
      if (state === "available") return true;
      if (!state || state === "unavailable") return false;
      return (await within(1500, Recognition.install(options))) === true;
    } catch {
      return false;
    }
  }

  const listening = (me) =>
    say(["Listening…", hint(), me.local ? "" : "Your browser may send audio to its speech service."].filter(Boolean).join(" "));

  function listen(me) {
    const rec = new Recognition();
    me.rec = rec;
    me.startedAt = Date.now();
    me.base = field.value;
    me.from = 0; // results before this one are already part of base
    me.seen = 0;
    rec.lang = me.lang;
    rec.continuous = true;
    rec.interimResults = true;
    if (me.local) rec.processLocally = true;
    // Fires once the browser has permission to use the mic.
    rec.onstart = () => {
      if (run !== me || me.rec !== rec || me.started) return;
      me.started = true;
      listening(me);
    };
    rec.onresult = (e) => {
      if (run !== me || me.rec !== rec) return;
      me.seen = e.results.length;
      const heard = [...e.results].slice(me.from).map((r) => r[0].transcript.trim()).filter(Boolean).join(" ");
      if (!heard) return;
      me.heard = true;
      if (me.quiet) {
        me.quiet = false;
        listening(me);
      }
      field.value = me.base + (me.base && !/\s$/.test(me.base) ? " " : "") + heard;
      field.scrollTop = field.scrollHeight;
      me.writing = true;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      me.writing = false;
    };
    rec.onerror = (e) => {
      if (run !== me || me.rec !== rec || e.error === "aborted") return;
      if (e.error === "no-speech") {
        if (me.heard) return; // just a pause
        me.quiet = true;
        return say("Can't hear anything yet. Check which microphone your browser is using.");
      }
      if (me.local && (e.error === "service-not-allowed" || e.error === "language-not-supported")) {
        // The language pack is not usable after all, so use the browser's service.
        me.local = false;
        me.started = false;
        return listen(me);
      }
      const blocked = e.error === "not-allowed" || e.error === "service-not-allowed";
      stop(
        blocked ? "Microphone is blocked. Allow it in the address bar, then try again."
        : e.error === "audio-capture" ? "No microphone found."
        : e.error === "network" ? "Could not reach the speech service. Check your connection."
        : "Dictation stopped. Try again.",
      );
    };
    // Browsers end a session after a pause, so carry on until told to stop.
    rec.onend = () => {
      if (run !== me || me.rec !== rec) return;
      if (Date.now() - me.startedAt < 500) return stop("Dictation stopped. Try again.");
      listen(me);
    };
    try {
      rec.start();
    } catch {
      stop("Dictation stopped. Try again.");
    }
  }

  async function start() {
    const me = (run = { lang: navigator.language || "en-US" });
    button.classList.add("live");
    button.setAttribute("aria-pressed", "true");
    button.title = "Stop dictating";
    button.setAttribute("aria-label", "Stop dictating");
    setIcon(button, "stop");
    say("Starting the microphone. If your browser asks, allow it.");
    me.local = await canRunHere(me.lang);
    if (run !== me) return; // stopped while setting up
    listen(me);
  }

  // Typing while the mic is on keeps the typed text and adds to it.
  field.addEventListener("input", () => {
    if (!run?.rec || run.writing) return;
    run.base = field.value;
    run.from = run.seen;
  });

  button.onclick = () => (run ? stop() : start());
  stop();
  return { stop, active: () => !!run };
}

// -------------------------------------------------------------------- theme

export function initTheme(defaultTheme = "dark") {
  const btn = document.getElementById("theme");

  function apply(mode, persist = true) {
    const dark = mode === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    if (btn) {
      setIcon(btn, dark ? "sun" : "moon");
      btn.title = dark ? "Switch to light" : "Switch to dark";
      btn.setAttribute("aria-label", btn.title);
    }
    if (!persist) return;
    try {
      localStorage.setItem("human-review:theme", dark ? "dark" : "light");
    } catch {}
  }

  let saved = "";
  try {
    saved = localStorage.getItem("human-review:theme") || "";
  } catch {}
  // A stage's default is only a default: storing it would force it on the others.
  apply(saved === "light" || saved === "dark" ? saved : defaultTheme, false);
  if (btn) btn.addEventListener("click", () => apply(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
  return { apply };
}

// ------------------------------------------------------------------ top bar

export function renderTopAgentState(state) {
  const pill = document.getElementById("topAgentPill");
  const dot = document.getElementById("topAgentDot");
  const text = document.getElementById("topAgentText");
  if (!pill || !dot || !text) return;
  const labels = {
    listening: "Agent listening",
    replying: "Agent replying",
    working: "Making changes",
    queued: "Queued for agent",
    stranded: "No agent listening",
    lost: "Reconnecting…",
  };
  pill.hidden = !labels[state];
  pill.classList.toggle("stranded", state === "stranded");
  dot.className = `agent-dot ${state || ""}`;
  text.textContent = labels[state] || "";
}

/** The one place a file name appears: the real folder and file, never a display title. */
export function renderTargetCrumb({ folder = "", file = "" } = {}) {
  const el = document.getElementById("targetCrumb");
  if (!el) return;
  el.textContent = "";
  const showFolder = folder && file && folder !== file;
  el.title = showFolder ? `${folder}/${file}` : file || folder;
  if (showFolder) {
    const f = document.createElement("span");
    f.className = "crumb-folder";
    f.textContent = folder;
    const sep = document.createElement("span");
    sep.className = "crumb-sep";
    sep.textContent = "/";
    el.append(f, sep);
  }
  const name = document.createElement("span");
  name.className = "crumb-file";
  name.textContent = file || folder;
  el.append(name);
}

/** Feedback is with the agent, or waiting for one, so there is nothing to approve yet. */
export const isSent = (agentState) => ["working", "queued", "stranded"].includes(agentState);

/** The top-right button: a steady label, plus how many items it will ship. */
export function renderSend(label, count = 0, quiet = false) {
  const btn = document.getElementById("send");
  if (!btn) return;
  btn.classList.toggle("quiet", quiet);
  // Phones show just the first word.
  const [first, ...rest] = label.split(" ");
  const text = document.createElement("span");
  text.textContent = first;
  btn.replaceChildren(text);
  if (rest.length) {
    const more = document.createElement("span");
    more.className = "send-more";
    more.textContent = ` ${rest.join(" ")}`;
    text.append(more);
  }
  btn.title = `${label} (⌘⏎)`;
  if (count > 0) {
    const n = document.createElement("span");
    n.className = "send-count";
    n.textContent = String(count);
    btn.append(n);
  }
}

const COLLAPSED_KEY = "human-review:collapsed";

function initPanelToggle(mode) {
  const btn = document.getElementById("handle");
  if (!btn) return;
  const apply = (collapsed) => {
    document.body.classList.toggle("collapsed", collapsed);
    btn.setAttribute("aria-pressed", String(!collapsed));
    btn.title = collapsed ? "Show feedback panel" : "Hide feedback panel";
    btn.setAttribute("aria-label", btn.title);
  };
  // On a phone the photo gets the screen until you ask for the panel.
  let saved = mode === "photo" && matchMedia("(max-width: 760px)").matches;
  try {
    const choice = localStorage.getItem(COLLAPSED_KEY);
    if (choice) saved = choice === "1";
  } catch {}
  apply(saved);
  const set = (collapsed) => {
    apply(collapsed);
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {}
  };
  btn.addEventListener("click", () => set(!document.body.classList.contains("collapsed")));
  return { open: () => set(false) };
}

let switchingSession = false;
export function isSwitchingSession() {
  return switchingSession;
}

const WIDTH_KEY = "human-review:rail-width";

/** Drag the side panel's edge to resize it; double-click for the usual width. */
function initPanelResize() {
  const rail = document.getElementById("rail");
  if (!rail) return;
  const grip = document.createElement("div");
  grip.className = "rail-grip";
  grip.title = "Drag to resize";
  rail.prepend(grip);
  const root = document.documentElement;
  let width = 0;
  const apply = (px) => {
    width = Math.round(Math.max(280, px));
    root.style.setProperty("--rail-w", `min(${width}px, 60vw)`);
  };
  const store = () => {
    try {
      if (width) localStorage.setItem(WIDTH_KEY, String(width));
      else localStorage.removeItem(WIDTH_KEY);
    } catch {}
  };
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved > 0) apply(saved);
  } catch {}

  let from = null;
  grip.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault(); // keeps the cursor in the comment box
    from = { x: e.clientX, width: rail.offsetWidth };
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
  });
  grip.addEventListener("pointermove", (e) => {
    if (from && e.clientX !== from.x) apply(Math.min(innerWidth * 0.6, from.width + from.x - e.clientX));
  });
  grip.addEventListener("lostpointercapture", () => {
    from = null;
    document.body.classList.remove("resizing");
    store();
  });
  grip.addEventListener("dblclick", () => {
    width = 0;
    root.style.removeProperty("--rail-w");
    store();
  });
}

export function initTopbar({ sessionId, token, mode, onSend, onEnd, shortcuts = [] }) {
  const button = document.getElementById("menuButton");
  const menu = document.getElementById("sessionMenu");
  const api = makeApi(token);
  let sessions = [];

  hydrateIcons();
  const panel = initPanelToggle(mode);
  initPanelResize();

  const isCurrent = (entry) => Array.isArray(entry.session_ids) && entry.session_ids.includes(sessionId);

  function statusOf(entry) {
    const u = entry.unsent || {};
    const unsent = (u.comments || 0) + (u.edits || 0) + (u.triage ? 1 : 0);
    if (unsent) return `${unsent} unsent`;
    if (entry.feedback_waiting) return "Sent";
    return "";
  }

  function goTo(entry) {
    switchingSession = true;
    location.assign(entry.path);
  }

  function closeMenu() {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }

  function menuButton(className, label, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function sessionRow(entry) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "session-row";
    row.title = entry.target;
    const glyph = document.createElement("i");
    setIcon(glyph, entry.mode);
    const name = document.createElement("span");
    name.className = "session-name";
    name.textContent = entry.filename.split("/").filter(Boolean).pop() || entry.target;
    const status = document.createElement("span");
    status.className = "session-status";
    status.textContent = statusOf(entry);
    row.append(glyph, name, status);
    row.addEventListener("click", () => goTo(entry));
    return row;
  }

  function renderMenu() {
    menu.textContent = "";
    const others = sessions.filter((s) => s.review_open && !isCurrent(s));
    if (others.length) {
      const head = document.createElement("div");
      head.className = "session-head";
      head.textContent = "Switch to";
      menu.append(head, ...others.map(sessionRow));
    }
    const foot = document.createElement("div");
    foot.className = "session-foot";
    foot.append(
      menuButton("menu-item", "Open another file…", async () => {
        try {
          location.assign((await api("/api/start", { method: "POST" })).path);
        } catch (err) {
          toast(err.message);
        }
      })
    );
    if (shortcuts.length) foot.append(menuButton("menu-item", "Keyboard shortcuts", showShortcuts));
    if (onEnd) {
      foot.append(
        menuButton("menu-item", "End review", () => {
          closeMenu();
          onEnd();
        })
      );
    }
    if (foot.childElementCount) menu.append(foot);
  }

  function showShortcuts() {
    closeMenu();
    const dialog = document.createElement("dialog");
    dialog.className = "keys";
    const title = document.createElement("h3");
    title.textContent = "Keyboard shortcuts";
    const list = document.createElement("dl");
    for (const [label, ...keys] of shortcuts) {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      for (const key of keys) {
        const kbd = document.createElement("kbd");
        kbd.textContent = key;
        dd.append(kbd);
      }
      list.append(dt, dd);
    }
    dialog.append(title, list);
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  }

  async function refreshSessions() {
    try {
      const data = await api("/api/sessions");
      sessions = Array.isArray(data.sessions) ? data.sessions : [];
    } catch {
      return;
    }
    if (menu && !menu.hidden) renderMenu();
  }

  if (button && menu) {
    button.addEventListener("click", async () => {
      if (!menu.hidden) return closeMenu();
      await refreshSessions();
      renderMenu();
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
    });
    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest("#menuButton, #sessionMenu")) closeMenu();
    });
    // The docs stage is an iframe: a click in there only shows up here as a blur.
    window.addEventListener("blur", closeMenu);
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || menu.hidden) return;
        e.stopPropagation();
        closeMenu();
        button.focus();
      },
      true
    );
  }

  if (onSend) document.getElementById("send")?.addEventListener("click", onSend);
  if (shortcuts.length) {
    document.addEventListener("keydown", (e) => {
      if (e.key === "?" && !isTyping(e)) showShortcuts();
    });
  }

  refreshSessions();
  return { refreshSessions, closeMenu, openPanel: () => panel && document.body.classList.contains("collapsed") && panel.open() };
}
