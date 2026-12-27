import {
  buildNote,
  initDictation,
  initTheme,
  initTopbar,
  fillBox,
  isSent,
  isSubmitEnter,
  isSwitchingSession,
  isTyping,
  makeApi,
  offerLeftover,
  renderSend,
  renderTargetCrumb,
  renderTopAgentState,
  setIcon,
  showEnded,
  toast,
  toastEdit,
} from "./topbar.js";
import { splitSpokenPoints } from "./spoken.js";
import { nextOpen, renderAdd, renderSuggestions } from "./suggestions.js";

const sessionId = document.body.dataset.session;
const token = document.body.dataset.token;
const api = makeApi(token);
const $ = (id) => document.getElementById(id);

const video = $("video");
const canvas = $("canvas");
const viewer = $("playerWrap");
const surface = $("playerSurface");
const speedEl = $("speed");
const scrub = $("scrub");
const filmEl = $("film");
const composeText = $("composeText");
const composeAdd = $("composeAdd");
const sendBtn = $("send");

let page = null;
let pageKey = "";
let agentState = "idle";
let sending = false;
// What the comment box is about: the open suggestion, else the whole video,
// else a moment. The label in the box always says which.
let whole = false;
let pinnedTime = null; // the moment the box is held at; null follows the playhead
let spot = null; // { x, y, t }: the place on the picture the box is about
let fps = 30;
let openCheck = -1;
let activeCommentId = "";
let sceneShown = "";

initTheme("dark");

const checks = () => page?.meta?.checks || [];
const scenes = () => page?.meta?.scenes || [];
const durationOf = () => (Number.isFinite(video.duration) ? video.duration : 0);

/** 72.5 -> "01:12", for reading. */
function clock(seconds) {
  const s = Math.max(0, Math.floor((Number(seconds) || 0) + 1e-6));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** 72.5 -> "1:12.50", the exact timecode the agent gets. */
function timecode(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
}

function sceneAt(t) {
  const list = scenes();
  return list.find((s) => t >= s.start && t < s.end) || (list.length && t >= list[list.length - 1].end ? list[list.length - 1] : null);
}

// ------------------------------------------------------------------ player

const ctx = canvas.getContext("2d");

function layoutPlayer() {
  if (!video.videoWidth) return;
  const k = Math.min(viewer.clientWidth / video.videoWidth, viewer.clientHeight / video.videoHeight);
  if (!(k > 0)) return;
  surface.style.width = `${Math.round(video.videoWidth * k)}px`;
  surface.style.height = `${Math.round(video.videoHeight * k)}px`;
}

function paintFrame() {
  if (!ctx || !video.videoWidth || video.readyState < 2) return;
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  try {
    ctx.drawImage(video, 0, 0);
    surface.classList.add("ready");
  } catch {
    surface.classList.remove("ready");
  }
}

function renderTime() {
  const t = video.currentTime || 0;
  const dur = durationOf();
  $("tcNow").textContent = clock(t);
  // Hundredths matter for a paused frame and are only noise while it plays.
  $("tcFrac").textContent = `.${String(Math.floor(((t + 1e-6) % 1) * 100)).padStart(2, "0")}`;
  $("tcEnd").textContent = clock(dur);
  renderTarget();
  renderPins();
  $("scrubHead").style.left = `${dur ? Math.min(100, (t / dur) * 100) : 0}%`;
  scrub.setAttribute("aria-valuemax", dur.toFixed(2));
  scrub.setAttribute("aria-valuenow", t.toFixed(2));
  scrub.setAttribute("aria-valuetext", clock(t));

  const now = sceneAt(t)?.id || "";
  if (now !== sceneShown) {
    sceneShown = now;
    document.querySelectorAll("[data-scene]").forEach((el) => el.classList.toggle("now", el.dataset.scene === now));
  }
}

let raf = 0;
function tick() {
  paintFrame();
  renderTime();
  raf = video.paused || video.ended ? 0 : requestAnimationFrame(tick);
}

function seek(t) {
  const dur = durationOf();
  if (!dur) return;
  video.currentTime = Math.max(0, Math.min(dur, t));
  renderTime();
}

function pauseAt(t) {
  video.pause();
  seek(t);
}

/** Moving by hand takes an empty composer along; a half-written comment stays put. */
function stepTo(t) {
  if (!composeText.value.trim()) pinnedTime = spot = null;
  pauseAt(t);
}

const play = () => video.play().catch(() => {});
const togglePlay = () => (video.paused || video.ended ? play() : video.pause());

function stepSpeed(delta) {
  const options = [...speedEl.options];
  const next = options[Math.max(0, Math.min(options.length - 1, speedEl.selectedIndex + delta))];
  speedEl.value = next.value;
  video.playbackRate = Number(next.value);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else viewer.requestFullscreen?.().catch(() => {});
}

video.addEventListener("loadedmetadata", () => {
  $("mediaStatus").hidden = true;
  surface.hidden = false;
  video.playbackRate = Number(speedEl.value) || 1;
  layoutPlayer();
  renderTime();
  renderTimeline();
  buildFilm();
});
for (const type of ["loadeddata", "seeked"]) {
  video.addEventListener(type, () => {
    paintFrame();
    renderTime();
  });
}
video.addEventListener("play", () => {
  if (!composeText.value.trim()) pinnedTime = spot = null;
  setIcon($("play"), "pause");
  if (!raf) raf = requestAnimationFrame(tick);
});
video.addEventListener("pause", () => setIcon($("play"), "play"));
video.addEventListener("volumechange", () => setIcon($("mute"), video.muted ? "muted" : "sound"));
video.addEventListener("error", () => {
  surface.hidden = true;
  $("mediaStatus").hidden = false;
  $("mediaStatus").textContent = "This browser can't play that video's format.";
});

$("play").onclick = togglePlay;
surface.onclick = (e) => {
  // Full screen has no comment box, so there a click still plays and pauses.
  if (document.fullscreenElement) return togglePlay();
  const rect = surface.getBoundingClientRect();
  const at = (n, size) => Math.max(0, Math.min(1, n / Math.max(1, size)));
  pinAt(at(e.clientX - rect.left, rect.width), at(e.clientY - rect.top, rect.height));
};
$("prevFrame").onclick = () => stepTo(video.currentTime - 1 / fps);
$("nextFrame").onclick = () => stepTo(video.currentTime + 1 / fps);
$("mute").onclick = () => {
  video.muted = !video.muted;
};
$("full").onclick = toggleFullscreen;
speedEl.onchange = () => {
  video.playbackRate = Number(speedEl.value) || 1;
  speedEl.blur(); // hand the keyboard back to the player
};

new ResizeObserver(layoutPlayer).observe(viewer);
let filmTimer = 0;
let filmWidth = 0;
new ResizeObserver(() => {
  if (Math.abs(scrub.clientWidth - filmWidth) < 2 || !durationOf()) return;
  renderTimeline();
  clearTimeout(filmTimer);
  filmTimer = setTimeout(buildFilm, 250);
}).observe(scrub);

// ---------------------------------------------------------------- timeline

let dragging = false;
const scrubTo = (e) => {
  const rect = scrub.getBoundingClientRect();
  seek(((e.clientX - rect.left) / Math.max(1, rect.width)) * durationOf());
};
scrub.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".mark")) return;
  dragging = true;
  scrub.setPointerCapture(e.pointerId);
  scrubTo(e);
});
scrub.addEventListener("pointermove", (e) => dragging && scrubTo(e));
scrub.addEventListener("lostpointercapture", () => {
  if (dragging) composeAt(video.currentTime);
  dragging = false;
});

function renderTimeline() {
  const dur = durationOf();
  if (!dur || !page) return;
  const pct = (t) => `${Math.min(100, (t / dur) * 100)}%`;

  // Scene names, each over its own stretch of film
  const row = $("sceneRow");
  row.hidden = !scenes().length;
  row.replaceChildren(
    ...scenes().map((s, i) => {
      const el = document.createElement("button");
      el.type = "button";
      el.dataset.scene = s.id;
      el.style.left = pct(s.start);
      el.style.width = pct(Math.max(0, Math.min(s.end, dur) - s.start));
      el.title = `${clock(s.start)}  ${s.label || s.id}`;
      el.append(sceneNumber(i), s.label || s.id);
      el.onclick = () => seek(s.start);
      return el;
    })
  );

  // Evenly spaced times, as many as fit
  const room = Math.max(2, Math.floor(scrub.clientWidth / 84));
  const gap = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => dur / s <= room) || 7200;
  const times = [];
  for (let t = 0; t < dur - gap * 0.55; t += gap) times.push(t);
  $("ticks").replaceChildren(
    ...[...times, dur].map((t, i, all) => {
      const el = document.createElement("span");
      el.textContent = clock(t);
      el.style.left = pct(t);
      if (i === all.length - 1) el.className = "end";
      return el;
    })
  );

  const mark = (t, className, label, onClick) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `mark ${className}`;
    el.style.left = pct(t);
    el.title = label;
    el.setAttribute("aria-label", label);
    el.onclick = onClick;
    return el;
  };
  const spots = checks().map((check, i) => {
    const status = checkStatus(check);
    const el = mark(check.t, `${status}${openCheck === i ? " active" : ""}`, `${clock(check.t)}  ${check.label}`, () => openPoint(i));
    if (status && openCheck !== i) setIcon(el, status === "ok" ? "check" : "chat");
    else el.textContent = String(i + 1);
    return el;
  });
  const onSpot = (c) => !!checkOf(c);
  const loose = (page.comments || [])
    .filter((c) => !onSpot(c) && !isOverall(c))
    .map((c) => mark(Number(c.t) || 0, "said-at", `${clock(c.t)}  ${c.feedback}`, () => editComment(c.id)));
  $("marks").replaceChildren(...loose, ...spots);

  sceneShown = "";
  renderTime();
}

function sceneNumber(i) {
  const el = document.createElement("span");
  el.className = "scene-no";
  el.textContent = String(i + 1).padStart(2, "0");
  return el;
}

// --- real frames, pulled from a second, hidden copy of the video

const grabber = document.createElement("video");
grabber.muted = true;
grabber.preload = "auto";
let filmRun = 0;

function grabAt(t) {
  return new Promise((resolve, reject) => {
    const settle = (fn, value) => {
      clearTimeout(timer);
      grabber.removeEventListener("seeked", ok);
      grabber.removeEventListener("error", bad);
      fn(value);
    };
    const ok = () => settle(resolve);
    const bad = () => settle(reject, new Error("no frame"));
    const timer = setTimeout(bad, 8000);
    grabber.addEventListener("seeked", ok);
    grabber.addEventListener("error", bad);
    grabber.currentTime = t;
  });
}

function sizeCanvas(el) {
  const dpr = window.devicePixelRatio || 1;
  el.width = Math.round(el.clientWidth * dpr);
  el.height = Math.round(el.clientHeight * dpr);
  return dpr;
}

async function buildFilm() {
  const run = ++filmRun;
  const dur = durationOf();
  if (!dur || !video.videoWidth) return;
  try {
    if (grabber.src !== video.src) {
      grabber.src = video.src;
      await new Promise((resolve, reject) => {
        grabber.addEventListener("loadeddata", resolve, { once: true });
        grabber.addEventListener("error", reject, { once: true });
      });
    }
    if (run !== filmRun) return;
    filmWidth = scrub.clientWidth;
    const dpr = sizeCanvas(filmEl);
    const aspect = video.videoWidth / video.videoHeight;
    const ideal = filmEl.height * Math.max(0.6, aspect);
    const film = filmEl.getContext("2d");
    // Break the strip where the scenes break, so each name sits on its own footage.
    const cuts = [0, ...scenes().map((s) => s.start).filter((t) => t > 0 && t < dur).sort((a, b) => a - b), dur];
    for (let c = 0; c < cuts.length - 1; c += 1) {
      const [from, to] = [cuts[c], cuts[c + 1]];
      const left = (from / dur) * filmEl.width;
      const width = ((to - from) / dur) * filmEl.width;
      if (width < 1) continue;
      const count = Math.max(1, Math.round(width / ideal));
      for (let i = 0; i < count; i += 1) {
        await grabAt(from + ((i + 0.5) / count) * (to - from));
        if (run !== filmRun) return;
        const x = Math.round(left + (i * width) / count);
        const end = Math.round(left + ((i + 1) * width) / count);
        drawCover(film, x, Math.max(1, end - x - (end < filmEl.width ? dpr : 0)), filmEl.height);
      }
    }
  } catch {
    // The strip is a convenience: without frames it stays a plain track.
  }
}

function drawCover(to, x, w, h) {
  const k = Math.max(w / grabber.videoWidth, h / grabber.videoHeight);
  const sw = w / k;
  const sh = h / k;
  to.drawImage(grabber, (grabber.videoWidth - sw) / 2, (grabber.videoHeight - sh) / 2, sw, sh, x, 0, w, h);
}

// ------------------------------------------------------------ for review

const isOverall = (c) => c.kind === "overall";
const checkOf = (c) =>
  isOverall(c) ? undefined : checks().find((k) => (c.check ? c.check === k.id : Math.abs((Number(c.t) || 0) - k.t) < 0.06));
const commentsOnCheck = (check) => (page?.comments || []).filter((c) => checkOf(c) === check);
const checkStatus = (check) => (commentsOnCheck(check).length ? "said" : page?.checkMarks?.[check.id] || "");

const LEAD_IN = 5; // seconds shown before a suggestion, so it is seen in context
const leadIn = (check) => Math.max(0, check.t - LEAD_IN);

/** Play up to and through a suggestion, with the comment box pointed at it. */
function openPoint(i, { autoplay = true } = {}) {
  if (editing) finishEdit();
  topbar.openPanel();
  openCheck = i;
  whole = false;
  pinnedTime = spot = null;
  activeCommentId = "";
  pauseAt(leadIn(checks()[i]));
  renderAll();
  document.querySelector(".check.open")?.scrollIntoView({ block: "nearest" });
  focusBox();
  if (autoplay) play();
}

function closePoint() {
  if (editing) finishEdit();
  openCheck = -1;
  spot = null;
  composeText.blur();
  renderAll();
}

/** Look at the one before or after without answering. Typed text is saved first. */
async function stepCheck(delta) {
  const next = openCheck + delta;
  if (!checks()[next]) return;
  if (composeText.value.trim()) {
    await submit();
    if (composeText.value.trim()) return;
  }
  openPoint(next);
}
for (const [id, delta] of [["prevCheck", -1], ["nextCheck", 1]]) {
  $(id).onclick = (e) => {
    if (e.detail) e.currentTarget.blur(); // after a mouse click, Enter means "looks good" again
    stepCheck(delta);
  };
}

/** On to the next suggestion without an answer, or done. */
function openNext(from) {
  const next = nextOpen(checks(), checkStatus, from);
  if (next >= 0) return openPoint(next);
  video.pause();
  closePoint();
}

async function approvePoint(i) {
  const check = checks()[i];
  if (!checkStatus(check)) {
    page.checkMarks = { ...page.checkMarks, [check.id]: "ok" };
    api(`/api/page/${pageKey}/check`, { method: "POST", body: { id: check.id, decision: "ok" } }).catch((err) => {
      toast(err.message);
      refreshPage().catch(() => {});
    });
  }
  openNext(i);
}

function renderChecks() {
  renderSuggestions({
    checks: checks(),
    open: openCheck,
    status: checkStatus,
    lead: (check) => clock(check.t),
    notes: (check) => commentsOnCheck(check).map((c) => noteFor(c, "general")),
    onOpen: openPoint,
    onClose: closePoint,
  });
}

// ---------------------------------------------------------------- comments

let editing = ""; // the saved comment being reworded in the box
const edited = () => (page?.comments || []).find((c) => c.id === editing);

/** Clicking a comment brings it back to the box, pointed at what it is about. */
async function editComment(id) {
  if (editing === id) return composeText.focus();
  if (editing) finishEdit();
  else if (composeText.value.trim()) {
    await submit();
    if (composeText.value.trim()) return;
  }
  const c = (page.comments || []).find((x) => x.id === id);
  if (!c) return;
  topbar.openPanel();
  openComment(c);
  editing = id;
  fillBox(composeText, c.feedback);
  renderAll();
}

/** Empty the box at once, then save the new wording unless it is unchanged. */
async function finishEdit({ keep = true } = {}) {
  dictation.stop();
  const c = edited();
  const feedback = composeText.value.trim();
  editing = "";
  activeCommentId = "";
  composeText.value = "";
  pinnedTime = spot = null;
  whole = false;
  if (!keep || !c || !feedback || feedback === c.feedback) return;
  try {
    const res = await api(`/api/page/${pageKey}/comment/${encodeURIComponent(c.id)}`, { method: "PATCH", body: { feedback } });
    page = res.page;
    toastEdit(res.delivery);
  } catch (err) {
    toast(err.message);
    if (!editing && !composeText.value) {
      editing = c.id;
      composeText.value = feedback;
    }
  }
  renderAll();
}

/** Typed text that sending would add to what is already waiting. */
function typedIsNew() {
  const text = composeText.value.trim();
  const c = edited();
  return !!text && (!c || (c.sent && text !== c.feedback));
}

function openComment(c) {
  activeCommentId = c.id;
  openCheck = checks().indexOf(checkOf(c));
  if (!composeText.value.trim()) pinnedTime = null;
  spot = null;
  if (isOverall(c)) renderAll();
  else {
    pauseAt(Number(c.t) || 0);
    renderAll();
  }
}

function noteFor(c, kind = isOverall(c) ? "general" : "time") {
  return buildNote({
    kind,
    marker: clock(c.t),
    text: c.feedback,
    sent: c.sent,
    active: activeCommentId === c.id,
    onEdit: () => editComment(c.id),
    onDelete: async () => {
      if (editing === c.id) finishEdit({ keep: false });
      page = (await api(`/api/page/${pageKey}/comment/${encodeURIComponent(c.id)}`, { method: "DELETE" })).page;
      renderAll();
    },
  });
}

function renderComments() {
  const comments = (page.comments || []).filter((c) => !checkOf(c)).sort((a, b) => (Number(a.t) || 0) - (Number(b.t) || 0));
  $("yours").hidden = !comments.length;
  $("count").textContent = String(comments.length);
  $("cards").replaceChildren(...comments.map((c) => noteFor(c)));
}

function updateSend() {
  const count = (page?.unsent?.comments || 0) + (typedIsNew() ? 1 : 0);
  const sent = !count && isSent(agentState);
  sendBtn.disabled = sending || sent;
  const waiting = checks().some((k) => !checkStatus(k));
  renderSend(count ? "Send feedback" : sent ? "Sent" : waiting ? "Approve all" : "Approve", count, waiting);
}

async function post(body) {
  try {
    page = (await api(`/api/page/${pageKey}/comment`, { method: "POST", body })).page;
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

function postAt(t, feedback, check, pin) {
  const scene = sceneAt(t);
  return post({
    kind: "timestamp",
    t: Number(t.toFixed(3)),
    timecode: timecode(t),
    ...(scene ? { scene: scene.id } : {}),
    ...(check ? { check: check.id } : {}),
    ...(pin ? { x: pin.x, y: pin.y } : {}),
    feedback,
  });
}

// --------------------------------------------------------- the comment box

const composeTime = () => spot?.t ?? pinnedTime ?? (video.currentTime || 0);

function renderTarget() {
  const c = edited();
  if (!c) editing = "";
  const check = c ? checkOf(c) : checks()[openCheck];
  const about = c ? isOverall(c) : whole;
  const time = c ? Number(c.t) || 0 : composeTime();
  const text = (c ? "Editing  " : "") + (check ? `${clock(spot ? spot.t : check.t)}  ${check.label}` : about ? "Whole video" : clock(time)) + (spot ? "  Pinned" : "");
  if ($("target").textContent !== text) $("target").textContent = text;
  $("targetClear").hidden = whole && !c;
  $("targetClear").title = c ? "Stop editing" : spot ? "Remove the pin" : "Comment on the whole video instead";
  $("targetClear").setAttribute("aria-label", $("targetClear").title);
  const ask = spot ? "What should change here?" : !check ? "Add a comment, or click the video to pin one" : checkStatus(check) ? "Add another comment…" : "Add a comment, or press Enter if it looks good";
  if (composeText.placeholder !== ask) composeText.placeholder = ask;
  syncAdd();
}

/** Click the picture: stop there and point the box at that spot. */
function pinAt(x, y) {
  if (editing) finishEdit();
  topbar.openPanel();
  activeCommentId = "";
  whole = false;
  video.pause();
  pinnedTime = null;
  spot = { x, y, t: video.currentTime || 0 };
  renderAll();
  updateSend();
  focusBox();
}

/** Pins show on the frame they were left on, never over a moving picture. */
let pinsShown = "";
function renderPins() {
  const now = video.currentTime || 0;
  const here = (p) => video.paused && typeof p?.x === "number" && Math.abs(p.t - now) < 0.06;
  const pins = (page?.comments || []).filter(here).map((c) => ({ ...c, active: c.id === activeCommentId }));
  if (here(spot)) pins.push({ ...spot, active: true });
  const key = JSON.stringify([surface.offsetHeight, pins.map((p) => [p.id, p.x, p.y, p.active, p.sent, p.feedback])]);
  if (key === pinsShown) return;
  pinsShown = key;
  surface.querySelectorAll(".pin").forEach((el) => el.remove());
  for (const p of pins) {
    const el = document.createElement("button");
    el.type = "button";
    // Too close to the top edge, the head hangs below the spot instead.
    el.className = `pin${p.active ? " active" : ""}${p.sent ? " sent" : ""}${p.y * surface.offsetHeight < 38 ? " under" : ""}`;
    el.style.left = `${p.x * 100}%`;
    el.style.top = `${p.y * 100}%`;
    el.title = p.feedback || "Your comment goes here";
    el.setAttribute("aria-label", el.title);
    setIcon(el, "chat");
    el.onclick = (e) => {
      e.stopPropagation();
      if (p.id) editComment(p.id);
      else focusBox();
    };
    surface.append(el);
  }
}

/** A phone would throw its keyboard over the video on every tap. */
function focusBox() {
  if (!matchMedia("(pointer: coarse)").matches) composeText.focus();
}

/** Point the box at one moment and get ready to type. */
function composeAt(t) {
  if (editing) finishEdit();
  spot = null;
  pinnedTime = t;
  whole = false;
  openCheck = -1;
  pauseAt(t);
  renderAll();
  focusBox();
}

function openComposer() {
  topbar.openPanel();
  composeAt(video.currentTime || 0);
  composeText.focus();
}

$("targetClear").onclick = () => {
  if (editing) {
    finishEdit({ keep: false });
    return closePoint();
  }
  if (spot) {
    if (composeText.value.trim()) pinnedTime = spot.t;
    spot = null;
    renderAll();
    return focusBox();
  }
  whole = true;
  openCheck = -1;
  renderAll();
  composeText.focus();
};

let saving = false;
const syncAdd = () => renderAdd(composeAdd, { text: composeText.value, canApprove: !spot && openCheck >= 0 && !checkStatus(checks()[openCheck]), saving, editing: !!editing });

/** Enter: save what is typed, or accept the open suggestion if nothing is. */
async function submit() {
  if (editing) {
    if (!composeText.value.trim()) return;
    const from = openCheck;
    await finishEdit();
    if (editing) return; // it did not save
    return from >= 0 ? openNext(from) : closePoint();
  }
  const typed = composeText.value.trim();
  if (!typed) return openCheck >= 0 && !spot ? approvePoint(openCheck) : undefined;
  dictation.stop();
  await filing;
  const feedback = composeText.value.trim();
  if (!feedback || saving) return;
  saving = true;
  syncAdd();
  const at = openCheck;
  const pin = spot;
  const saved = at >= 0 ? await postAt(pin?.t ?? checks()[at].t, feedback, checks()[at], pin) : whole ? await post({ kind: "overall", feedback }) : await postAt(composeTime(), feedback, null, pin);
  saving = false;
  if (!saved) return syncAdd();
  composeText.value = "";
  pinnedTime = spot = null;
  whole = false;
  if (at >= 0) openNext(at);
  else closePoint();
}

composeText.addEventListener("input", () => {
  const empty = !composeText.value.trim();
  if (!empty && pinnedTime === null) pinnedTime = video.currentTime || 0;
  if (!empty) video.pause();
  renderTarget();
  updateSend();
});
composeText.addEventListener("keydown", (e) => {
  if (isSubmitEnter(e) && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    if (!e.repeat) submit();
  } else if (e.key === "Escape") {
    e.preventDefault();
    dictation.stop();
    if (editing) {
      finishEdit({ keep: false });
      return closePoint();
    }
    const had = composeText.value || spot;
    composeText.value = "";
    pinnedTime = spot = null;
    if (had && openCheck >= 0) renderAll();
    else closePoint();
  }
});
composeAdd.onclick = submit;

let filing = null; // spoken points still being saved
const dictation = initDictation({
  button: $("dictate"),
  field: composeText,
  status: $("dictateStatus"),
  hint: () => (checks().length ? "Say “1”, “2” and so on to answer several suggestions at once." : ""),
  onStop: () => (filing = fileSpokenPoints()),
});

/** "1 hold longer and 2 cut this" becomes a comment on each suggestion. */
async function fileSpokenPoints() {
  if (editing) return;
  const { intro, points } = splitSpokenPoints(composeText.value);
  const matched = points.filter((p) => checks()[p.n - 1]);
  if (!matched.length) return;
  const left = new Set(points);
  for (const p of matched) {
    const check = checks()[p.n - 1];
    if (await postAt(check.t, p.text, check)) left.delete(p);
  }
  composeText.value = [intro, ...[...left].map((p) => `${p.n}. ${p.text}`)].filter(Boolean).join("\n");
  const added = points.length - left.size;
  if (added) toast(added === 1 ? "Added 1 comment" : `Added ${added} comments`);
  if (composeText.value) {
    // What is left over was not about one suggestion.
    openCheck = -1;
    whole = true;
    renderAll();
  } else openNext(openCheck);
}

// The film's own sound would end up in the comment.
$("dictate").addEventListener("click", () => dictation.active() && video.pause());
video.addEventListener("play", () => dictation.stop());

// ---------------------------------------------------------- send, end, keys

function renderAgentState() {
  renderTopAgentState(agentState);
  if (page) updateSend();
  $("handoff").hidden = agentState !== "stranded";
  if (page?.pollCommand) $("handoffCmd").textContent = page.pollCommand;
}

async function handleSend() {
  if (composeText.value.trim()) await submit();
  await filing;
  if (composeText.value.trim()) return renderAll(); // it did not save, and a toast says why
  const approve = !page?.unsent?.comments;
  sending = true;
  updateSend();
  try {
    page = (await api(`/api/page/${pageKey}/send`, { method: "POST", body: { sessionId, note: "", approve } })).page;
    renderAll();
    toast(approve ? "Approved" : "Feedback sent");
  } catch (err) {
    toast(err.message);
  } finally {
    sending = false;
    updateSend();
  }
}

$("handoffCopy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("handoffCmd").textContent);
    toast("Copied");
  } catch {
    toast("Couldn't copy. Select the command instead.");
  }
};

async function endReview() {
  try {
    await api(`/api/session/${sessionId}/end`, { method: "POST" });
    showEnded("Review ended", "You can close this tab.");
  } catch (err) {
    toast(err.message);
  }
}

addEventListener("keydown", (e) => {
  const meta = e.metaKey || e.ctrlKey;
  if (meta && e.key === "Enter") {
    e.preventDefault();
    if (!sendBtn.disabled) handleSend();
    return;
  }
  // An empty box still lets you play and step to the exact frame.
  const parked = e.target === composeText && !composeText.value && /^( |Arrow(Left|Right|Up|Down))$/.test(e.key);
  if (!page || meta || e.altKey || (isTyping(e) && !parked)) return;
  if (e.key === "Enter" && openCheck >= 0 && !e.repeat && !e.target.closest?.("button, a, select")) {
    e.preventDefault();
    submit();
    return;
  }
  // With suggestions, all four arrows step through them; Shift still moves the film.
  if (/^Arrow/.test(e.key) && checks().length && !(e.shiftKey && /Left|Right/.test(e.key))) {
    e.preventDefault();
    stepCheck(/Up|Left/.test(e.key) ? -1 : 1);
    return;
  }
  const jump = e.shiftKey ? 1 : 1 / fps;
  const keys = {
    " ": togglePlay,
    ArrowLeft: () => stepTo(video.currentTime - jump),
    ArrowRight: () => stepTo(video.currentTime + jump),
    c: openComposer,
    m: () => $("mute").click(),
    f: toggleFullscreen,
    ",": () => stepSpeed(-1),
    "<": () => stepSpeed(-1),
    ".": () => stepSpeed(1),
    ">": () => stepSpeed(1),
  };
  const run = keys[e.key.length === 1 ? e.key.toLowerCase() : e.key] || (/^[1-9]$/.test(e.key) && checks()[e.key - 1] ? () => openPoint(e.key - 1) : null);
  if (!run) return;
  e.preventDefault();
  run();
});

// -------------------------------------------------------------- boot & SSE

const topbar = initTopbar({
  sessionId,
  token,
  mode: "video",
  onSend: handleSend,
  onEnd: endReview,
  shortcuts: [
    ["Play or pause", "Space"],
    ["Previous, next suggestion", "←", "→"],
    ["One frame, without suggestions", "←", "→"],
    ["Jump one second", "⇧", "←", "→"],
    ["Slower, faster", "<", ">"],
    ["Comment here", "C"],
    ["Pin a comment to a spot", "Click"],
    ["Looks good, next", "↵"],
    ["Open a suggestion", "1", "–", "9"],
    ["Mute", "M"],
    ["Full screen", "F"],
    ["Send", "⌘", "↵"],
  ],
});

function renderAll() {
  if (!page) return;
  const filename = page.filename || "Video";
  renderTargetCrumb({ folder: page.folder || "", file: filename });
  document.title = `${filename} · Human Review`;
  fps = page.meta?.fps || 30;
  renderChecks();
  renderComments();
  renderTimeline();
  renderTarget();
  renderAgentState();
  updateSend();
}

async function refreshPage() {
  page = await api(`/api/page/${pageKey}?session=${encodeURIComponent(sessionId)}`);
  renderAll();
}

async function boot() {
  const data = await api(`/api/session/${sessionId}/page`);
  pageKey = data.key;
  page = data.page;
  offerLeftover(data.leftover, async () => {
    page = (await api(`/api/page/${pageKey}/discard`, { method: "POST" })).page;
    renderAll();
  });
  video.src = `${page.mediaUrl}?v=${page.mediaVersion || Date.now()}`;
  // Ready to type before the video has loaded; the frame catches up after.
  video.addEventListener("loadedmetadata", () => openCheck >= 0 && seek(leadIn(checks()[openCheck])), { once: true });
  renderAll();
  const first = nextOpen(checks(), checkStatus);
  if (first >= 0) openPoint(first, { autoplay: false });
  else focusBox();

  const es = new EventSource(`/events/${sessionId}`);
  es.addEventListener("agent", (ev) => {
    try {
      agentState = JSON.parse(ev.data).state || "idle";
      renderAgentState();
    } catch {}
  });
  es.addEventListener("sessions", () => topbar.refreshSessions());
  es.addEventListener("refresh", () => refreshPage().catch(() => {}));
  es.addEventListener("reload", (ev) => {
    let version = Date.now();
    try {
      version = JSON.parse(ev.data).version || version;
    } catch {}
    const wasAt = video.currentTime || 0;
    video.src = `${page.mediaUrl}?v=${version}`;
    video.addEventListener(
      "loadedmetadata",
      () => {
        seek(wasAt);
        toast("Loaded the new cut");
      },
      { once: true }
    );
    refreshPage().catch(() => {});
  });
  es.addEventListener("ended", () => {
    es.close();
    showEnded("Review ended", "You can close this tab.");
  });

  window.addEventListener("pagehide", () => {
    if (isSwitchingSession()) return;
    fetch(`/api/session/${sessionId}/away`, { method: "POST", keepalive: true, headers: { "x-human-review-token": token } }).catch(() => {});
  });
}

boot().catch((err) => showEnded("Could not load review", err.message));
