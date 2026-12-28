import {
  agentPrompt,
  buildNote,
  connectEvents,
  initDictation,
  initTheme,
  initTopbar,
  fillBox,
  isSent,
  isSubmitEnter,
  isSwitchingSession,
  isUnread,
  wantsAnswer,
  isTyping,
  makeApi,
  makeDraft,
  openTarget,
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
let range = null; // { from, to }: the stretch of the timeline the box is about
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
    const i = scenes().findIndex((s) => s.id === now);
    if (i >= 0) $("chapterName").textContent = chapterName(i);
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

/** Let the box follow the playhead again. */
function clearAim() {
  if (range) showRanges(null);
  pinnedTime = spot = range = null;
}

/** Moving by hand takes an empty composer along; a half-written comment stays put. */
function stepTo(t) {
  if (!composeText.value.trim()) clearAim();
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
  if (!composeText.value.trim()) clearAim();
  setIcon($("play"), "pause");
  if (!raf) raf = requestAnimationFrame(tick);
});
video.addEventListener("pause", () => setIcon($("play"), "play"));
video.addEventListener("volumechange", () => setIcon($("mute"), video.muted ? "muted" : "sound"));
video.addEventListener("error", () => {
  if (!surface.isConnected) return; // the review has ended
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

// Drag along the times to scrub, or across the film to mark a stretch of it.
let dragging = null; // { x, t, film }
const MIN_DRAG = 6; // pixels, so a shaky click is still a click
const scrubTo = (e) => {
  const rect = scrub.getBoundingClientRect();
  seek(((e.clientX - rect.left) / Math.max(1, rect.width)) * durationOf());
};
const dragged = (e) => {
  if (!dragging.film || (!dragging.wide && Math.abs(e.clientX - dragging.x) < MIN_DRAG)) return null;
  dragging.wide = true;
  const [from, to] = [dragging.t, video.currentTime].sort((a, b) => a - b);
  return { from, to };
};
scrub.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".mark")) return;
  scrub.setPointerCapture(e.pointerId);
  scrubTo(e);
  dragging = { x: e.clientX, t: video.currentTime, film: !!e.target.closest("#film, #ranges") };
});
scrub.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  video.pause();
  scrubTo(e);
  showRanges(dragged(e));
});
scrub.addEventListener("lostpointercapture", (e) => {
  if (!dragging) return;
  const stretch = dragged(e);
  dragging = null;
  composeAt(video.currentTime, stretch && stretch.to - stretch.from >= 0.1 ? stretch : null);
});

/** Light up the stretches of film that comments cover, and the one being marked. */
function showRanges(live = range) {
  const dur = durationOf();
  if (!dur) return;
  const saved = (page?.comments || []).filter((c) => c.t_end).map((c) => ({ from: Number(c.t), to: c.t_end, id: c.id }));
  $("ranges").replaceChildren(
    ...[...saved, ...(live ? [{ ...live, live: true }] : [])].map((r) => {
      const el = document.createElement("span");
      el.className = `tl-range${r.live || r.id === activeCommentId ? " live" : ""}`;
      el.style.left = `${(r.from / dur) * 100}%`;
      el.style.width = `${((Math.min(r.to, dur) - r.from) / dur) * 100}%`;
      return el;
    })
  );
}

function renderTimeline() {
  if (!surface.isConnected) return;
  const dur = durationOf();
  if (!dur || !page) return;
  const pct = (t) => `${Math.min(100, (t / dur) * 100)}%`;

  renderChapters();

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
    .map((c) => mark(Number(c.t) || 0, "said-at", `${spanOf(c)}  ${c.feedback}`, () => editComment(c.id)));
  $("marks").replaceChildren(...loose, ...spots);

  showRanges();
  sceneShown = "";
  renderTime();
}

// --- chapters: one name by the clock, all of them in a list, any on hover

const chapterBtn = $("chapter");
const chapterList = $("chapterList");
const chapterName = (i) => scenes()[i].label || `Chapter ${i + 1}`;

function renderChapters() {
  chapterBtn.hidden = !scenes().length;
  if (chapterBtn.hidden) return showChapters(false);
  if (!$("chapterName").textContent) $("chapterName").textContent = chapterName(0);
  const focused = chapterList.contains(document.activeElement) && document.activeElement.dataset.scene;
  chapterList.replaceChildren(
    ...scenes().map((s, i) => {
      const row = document.createElement("button");
      row.type = "button";
      row.dataset.scene = s.id;
      const at = document.createElement("span");
      at.className = "check-time";
      at.textContent = clock(s.start);
      const name = document.createElement("span");
      name.textContent = chapterName(i);
      row.append(at, name);
      row.onclick = () => {
        seek(s.start);
        showChapters(false);
        focusBox();
      };
      if (s.id === focused) setTimeout(() => row.focus());
      return row;
    })
  );
}

function showChapters(open) {
  chapterList.hidden = !open;
  chapterBtn.setAttribute("aria-expanded", String(open));
  if (!open) return;
  chapterList.style.left = `${chapterBtn.offsetLeft}px`;
  chapterList.style.maxHeight = `${Math.max(160, viewer.clientHeight - 12)}px`;
  (chapterList.querySelector(".now") || chapterList.firstElementChild).focus();
}

chapterBtn.onclick = () => showChapters(chapterList.hidden);
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#chapter, #chapterList")) showChapters(false);
});
chapterList.addEventListener("keydown", (e) => {
  e.stopPropagation(); // the player's own keys rest while the list is open
  if (e.key === "Escape") {
    showChapters(false);
    chapterBtn.focus();
  }
  const move = { ArrowUp: "previousElementSibling", ArrowDown: "nextElementSibling" }[e.key];
  if (!move) return;
  e.preventDefault();
  document.activeElement[move]?.focus();
});

scrub.addEventListener("pointermove", (e) => {
  const el = $("hoverName");
  const box = scrub.getBoundingClientRect();
  const x = e.clientX - box.left;
  const scene = sceneAt((x / Math.max(1, box.width)) * durationOf());
  el.hidden = !scene || !!dragging;
  if (el.hidden) return;
  el.textContent = `${clock(scene.start)}  ${chapterName(scenes().indexOf(scene))}`;
  el.style.left = `${Math.max(0, Math.min(box.width - el.offsetWidth, x - el.offsetWidth / 2))}px`;
});
scrub.addEventListener("pointerleave", () => {
  $("hoverName").hidden = true;
});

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
    // Leave a gap in the strip wherever a chapter starts.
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
        const gap = end >= filmEl.width ? 0 : i === count - 1 ? 3 * dpr : dpr;
        drawCover(film, x, Math.max(1, end - x - gap), filmEl.height);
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
/** Everything on the page: what is open, and what the last changes settled. */
const allComments = () => [...(page?.comments || []), ...(page?.done || [])];
/** Where a comment points now: at its fix, once there is one. */
const isMoved = (c) => c.fixed_t !== undefined && !page.newVersion;
const momentOf = (c) => (isMoved(c) ? clock(c.fixed_t) : spanOf(c));
/** "00:12", or "00:12 to 00:18" for a comment on a stretch. */
const spanOf = (c) => (c.t_end ? `${clock(c.t)} to ${clock(c.t_end)}` : clock(c.t));
const commentsOnCheck = (check) => allComments().filter((c) => checkOf(c) === check);
const checkStatus = (check) => (commentsOnCheck(check).length ? "said" : page?.checkMarks?.[check.id] || "");

const LEAD_IN = 5; // seconds shown before a suggestion, so it is seen in context
const leadIn = (check) => Math.max(0, check.t - LEAD_IN);

/** Play up to and through a suggestion, with the comment box pointed at it. */
function openPoint(i, { autoplay = true } = {}) {
  if (editing) finishEdit();
  topbar.openPanel();
  openCheck = i;
  whole = false;
  clearAim();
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
  range = null;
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

let editing = ""; // the saved comment the box is about
const edited = () => allComments().find((c) => c.id === editing);
/** Until the agent reads a comment it can be reworded. After that you write back. */
const replying = (c = edited()) => !!c && !isUnread(c);

/** Clicking a comment points the box at it, and shows what it is about. */
async function editComment(id) {
  if (editing === id) return composeText.focus();
  if (editing) finishEdit();
  else if (composeText.value.trim()) {
    await submit();
    if (composeText.value.trim()) return;
  }
  if (allComments().find((x) => x.id === id)?.state === "done" && page.newVersion) await loadCut();
  const c = allComments().find((x) => x.id === id);
  if (!c) return;
  topbar.openPanel();
  openComment(c);
  editing = id;
  if (replying(c)) focusBox();
  else fillBox(composeText, c.feedback);
  renderAll();
}

/** Empty the box at once, then save the new wording unless it is unchanged. */
async function finishEdit({ keep = true } = {}) {
  dictation.stop();
  const c = edited();
  const feedback = composeText.value.trim();
  const back = replying(c);
  editing = "";
  activeCommentId = "";
  composeText.value = "";
  clearAim();
  whole = false;
  if (!keep || !c || !feedback || (!back && feedback === c.feedback)) return;
  try {
    const path = `/api/page/${pageKey}/comment/${encodeURIComponent(c.id)}`;
    const res = back
      ? await api(path, { method: "POST", body: { reply: feedback, sessionId, ask: !shipping } })
      : await api(path, { method: "PATCH", body: { feedback } });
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

/** Typed text that would add to what is already counted. */
function typedIsNew() {
  const c = edited();
  return !!composeText.value.trim() && (!c || c.sent || c.state === "done");
}

function openComment(c) {
  activeCommentId = c.id;
  openCheck = checks().indexOf(checkOf(c));
  if (!composeText.value.trim()) pinnedTime = null;
  spot = range = null;
  if (isOverall(c) && c.fixed_t === undefined) renderAll();
  else {
    // A finished comment opens on its fix, which may have moved in the new cut.
    pauseAt(Number(c.fixed_t ?? c.t) || 0);
    renderAll();
  }
}

function noteFor(c, kind = isOverall(c) ? "general" : "time") {
  return buildNote({
    kind,
    marker: momentOf(c),
    text: c.feedback,
    comment: c,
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
  const comments = allComments().filter((c) => !checkOf(c)).sort((a, b) => (Number(a.t) || 0) - (Number(b.t) || 0));
  $("yours").hidden = !comments.length;
  $("count").textContent = String(comments.length);
  $("cards").replaceChildren(...comments.map((c) => noteFor(c)));
}

function updateSend() {
  const count = (page?.unsent?.comments || 0) + (typedIsNew() ? 1 : 0);
  const sent = !count && isSent(agentState);
  sendBtn.disabled = sending || sent;
  const waiting = checks().some((k) => !checkStatus(k));
  // Nothing to approve until the new version is on screen, or before anything was reviewed.
  if (!count && page?.newVersion) sendBtn.disabled = true;
  const early = !checks().length && !page?.done?.length;
  const quiet = count ? allComments().some(wantsAnswer) : waiting || early;
  renderSend(count ? "Make changes" : sent ? "Sent" : waiting ? "Approve all" : "Approve", page?.unsent?.comments || 0, quiet);
}

async function post(body) {
  try {
    page = (await api(`/api/page/${pageKey}/comment`, { method: "POST", body: { ...body, sessionId, ask: !shipping } })).page;
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

function postAt(t, feedback, check, pin, stretch) {
  const scene = sceneAt(t);
  return post({
    kind: "timestamp",
    t: Number(t.toFixed(3)),
    timecode: timecode(t),
    ...(stretch ? { t_end: Number(stretch.to.toFixed(3)) } : {}),
    ...(scene ? { scene: scene.id } : {}),
    ...(check ? { check: check.id } : {}),
    ...(pin ? { x: pin.x, y: pin.y } : {}),
    feedback,
  });
}

// --------------------------------------------------------- the comment box

const composeTime = () => spot?.t ?? range?.from ?? pinnedTime ?? (video.currentTime || 0);

function renderTarget() {
  const c = edited();
  if (!c) editing = "";
  const check = c ? checkOf(c) : checks()[openCheck];
  const about = c ? isOverall(c) : whole;
  const time = c ? Number(c.t) || 0 : composeTime();
  const back = replying(c);
  const moment = c ? momentOf(c) : range ? `${clock(range.from)} to ${clock(range.to)}` : clock(time);
  const text = (back ? "Reply  " : c ? "Editing  " : "") + (check ? `${clock(spot ? spot.t : check.t)}  ${check.label}` : about ? "Whole video" : moment) + (spot ? "  Pinned" : "");
  if ($("target").textContent !== text) $("target").textContent = text;
  $("targetClear").hidden = whole && !c;
  $("targetClear").title = back ? "Stop replying" : c ? "Stop editing" : spot ? "Remove the pin" : range ? "Clear the stretch" : "Comment on the whole video instead";
  $("targetClear").setAttribute("aria-label", $("targetClear").title);
  const ask = back ? (c.state === "done" ? "Still not right? Say what to change" : "Write back to your agent…") : spot || range ? "What should change here?" : !check ? "Add a comment, or click the video to pin one" : checkStatus(check) ? "Add another comment…" : "Add a comment, or press Enter if it looks good";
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
  clearAim();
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

/** Point the box at one moment, or a stretch, and get ready to type. */
function composeAt(t, stretch = null) {
  if (editing) finishEdit();
  if (stretch) topbar.openPanel();
  spot = null;
  range = stretch;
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
  if (range) {
    if (composeText.value.trim()) pinnedTime = range.from;
    range = null;
    renderAll();
    return focusBox();
  }
  whole = true;
  openCheck = -1;
  renderAll();
  composeText.focus();
};

let saving = false;
let shipping = false; // Make changes was pressed, so nothing needs an answer first
const draft = makeDraft(api);
const syncAdd = () => {
  const c = edited();
  if (!c || replying(c)) draft.save(composeText.value, c ? { comment: c.id } : { check: checks()[openCheck]?.id, whole, t: composeTime(), spot, range });
  renderAdd(composeAdd, { text: composeText.value, canApprove: !spot && openCheck >= 0 && !checkStatus(checks()[openCheck]), saving, editing: !!c && !replying(c), replying: replying(c) });
};

/** Enter: save what is typed, or accept the open suggestion if nothing is. */
/** The last comment sent. If the agent asks back, the box turns to it, unless you moved on. */
let asked = "";
function answerNext() {
  const c = allComments().find((x) => x.id === asked);
  if (!wantsAnswer(c) || editing || openCheck >= 0 || composeText.value.trim() || !video.paused) return;
  const at = video.currentTime || 0;
  if (isOverall(c) || [c.t, c.t_end].some((t) => Math.abs(Number(t) - at) < 0.2)) editComment(c.id);
}

async function submit() {
  if (editing) {
    if (!composeText.value.trim()) return;
    const from = replying() ? -1 : openCheck; // a reply stays with its conversation
    if (from < 0) asked = editing;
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
  const saved = at >= 0 ? await postAt(pin?.t ?? checks()[at].t, feedback, checks()[at], pin) : whole ? await post({ kind: "overall", feedback }) : await postAt(composeTime(), feedback, null, pin, range);
  saving = false;
  if (!saved) return syncAdd();
  asked = page.comments.at(-1)?.id || "";
  composeText.value = "";
  clearAim();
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
    clearAim();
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
  if (!$("handoff")) return; // the review has ended
  renderTopAgentState(agentState);
  if (page) updateSend();
  $("handoff").hidden = agentState !== "stranded";
  $("handoffCmd").textContent = agentPrompt(page?.pollCommand);
}

async function handleSend() {
  shipping = true;
  if (composeText.value.trim()) await submit();
  shipping = false;
  await filing;
  if (composeText.value.trim()) return renderAll(); // it did not save, and a toast says why
  const approve = !page?.unsent?.comments;
  sending = true;
  updateSend();
  try {
    page = (await api(`/api/page/${pageKey}/send`, { method: "POST", body: { sessionId, note: "", approve } })).page;
    renderAll();
    if (approve) toast("Approved");
    else if (agentState === "stranded") toast("Saved for your agent");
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
    $("handoffCmd").parentElement.hidden = false;
    toast("Couldn't copy. Select the prompt instead.");
  }
};

const reviewed = () => ({ target: page.file, mode: "video", ...page.meta });
const reopen = () => openTarget(api, reviewed());

async function endReview() {
  try {
    await api(`/api/session/${sessionId}/end`, { method: "POST" });
    showEnded("Review ended", "Your comments are saved.", reopen);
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
    ["Comment on a stretch", "Drag the film"],
    ["Looks good, next", "↵"],
    ["Open a suggestion", "1", "–", "9"],
    ["Mute", "M"],
    ["Full screen", "F"],
    ["Make changes", "⌘", "↵"],
  ],
});

function renderAll() {
  if (!page || !$("handoff")) return;
  const filename = page.filename || "Video";
  renderTargetCrumb({ folder: page.copy ? "Copy" : page.folder || "", file: filename });
  document.title = `${filename} · Human Review`;
  fps = page.meta?.fps || 30;
  renderChecks();
  renderComments();
  renderTimeline();
  renderTarget();
  renderAgentState();
  updateSend();
  $("newCut").hidden = !page.newVersion;
  $("newCut").textContent = "New version ready. Watch it";
}

/** Swap in the newest cut, at the same spot. */
/** The new cut starts from the top, unless a comment is half typed about this moment. */
async function loadCut() {
  const typing = !!composeText.value.trim();
  const wasAt = video.currentTime || 0;
  page = (await api(`/api/page/${pageKey}/load`, { method: "POST", body: { sessionId } })).page;
  const ready = new Promise((resolve) => {
    video.addEventListener("loadedmetadata", resolve, { once: true });
    video.addEventListener("error", resolve, { once: true });
  });
  video.src = `${page.mediaUrl}?v=${page.mediaVersion}`;
  await ready;
  if (!typing) clearAim();
  seek(typing ? wasAt : 0);
  renderAll();
}
$("newCut").onclick = () => loadCut().catch((err) => toast(err.message));

async function refreshPage() {
  page = await api(`/api/page/${pageKey}?session=${encodeURIComponent(sessionId)}`);
  renderAll();
}

/** Half-typed text comes back, pointed at what it was about. */
function pickUp({ text, about }) {
  const a = about || {};
  openCheck = checks().findIndex((k) => k.id === a.check);
  whole = !!a.whole;
  spot = a.spot || null;
  range = a.range || null;
  const c = allComments().find((x) => x.id === a.comment);
  if (c) {
    editing = activeCommentId = c.id;
    openCheck = checks().indexOf(checkOf(c));
  }
  const t = Number(c ? c.t : a.t) || 0;
  if (!whole) pinnedTime = t;
  video.addEventListener("loadedmetadata", () => pauseAt(t), { once: true });
  composeText.value = text;
  renderAll();
  focusBox();
}

async function boot() {
  const data = await api(`/api/session/${sessionId}/page`);
  pageKey = data.key;
  page = data.page;
  video.src = `${page.mediaUrl}?v=${page.mediaVersion || Date.now()}`;
  // Ready to type before the video has loaded; the frame catches up after.
  video.addEventListener("loadedmetadata", () => openCheck >= 0 && seek(leadIn(checks()[openCheck])), { once: true });
  renderAll();
  const held = page.draft;
  const first = nextOpen(checks(), checkStatus);
  if (held) pickUp(held);
  else if (first >= 0) openPoint(first, { autoplay: false });
  else focusBox();

  draft.follow(pageKey, held);

  connectEvents({
    sessionId,
    api,
    target: reviewed,
    on: {
      agent: (data) => {
        const was = agentState;
        agentState = data.state || "idle";
        renderAgentState();
        if (agentState === "working" && was !== "working") refreshPage().catch(() => {});
      },
      sessions: () => topbar.refreshSessions(),
      refresh: async (data) => {
        await refreshPage().catch(() => {});
        if (!data.reply || agentState === "working") return;
        answerNext();
        if (document.body.classList.contains("collapsed")) toast("Your agent replied");
      },
      // A new cut waits for a click, so it never cuts into what is playing.
      reload: async () => {
        await refreshPage().catch(() => {});
        if (page.newVersion && !page.held) await loadCut();
      },
      ended: () => showEnded("Review ended", "Your comments are saved.", reopen),
    },
  });

  window.addEventListener("pagehide", () => {
    if (isSwitchingSession()) return;
    fetch(`/api/session/${sessionId}/away`, { method: "POST", keepalive: true, headers: { "x-human-review-token": token } }).catch(() => {});
  });
}

boot().catch((err) => {
  // Another window took this one's place. Its address leads to the new one.
  if (err.message === "unknown session") location.replace(`/s/${sessionId}`);
  else showEnded("Could not load review", err.message);
});
