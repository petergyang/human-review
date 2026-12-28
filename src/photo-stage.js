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
  agentPrompt,
  connectEvents,
  makeDraft,
  openTarget,
  renderSend,
  renderTargetCrumb,
  renderTopAgentState,
  clearIcon,
  setIcon,
  showEnded,
  toast,
  toastEdit,
} from "./topbar.js";
import { nextOpen, renderAdd, renderSuggestions } from "./suggestions.js";

const sessionId = document.body.dataset.session;
const token = document.body.dataset.token;
const api = makeApi(token);
const $ = (id) => document.getElementById(id);

const stage = $("photoStage");
const heroStage = $("heroStage");
const pinSurface = $("pinSurface");
const heroImg = $("heroImg");
const clipVideo = $("clipVideo");
const clipScrub = $("clipScrub");
const gridView = $("gridView");
const filmstrip = $("filmstrip");
const composeText = $("composeText");
const composeAdd = $("composeAdd");
const sendBtn = $("send");

let page = null;
let pageKey = "";
let agentState = "idle";
let sending = false;
let view = "inspect"; // "inspect" | "grid"
let activeFile = "";
let activeCommentId = "";
// What the comment box is about: the open suggestion, else the whole set, else
// a photo and maybe a spot on it. The label in the box always says which.
let openCheck = -1;
let whole = false;
let spot = null; // { x, y } on a photo or { t } in a clip
let heldFile = ""; // the photo a half-written comment stays with
let group = null; // the photos one suggestion is about, shown together
let zoom = 0; // 0 = fit, otherwise image pixels per CSS pixel
const undoStack = []; // { files: [{ file, from }], check }[]
const measuredDims = new Map(); // filename -> { width, height }
const measuredDurations = new Map(); // filename -> seconds

initTheme("dark");

// ------------------------------------------------------------------ format

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// -------------------------------------------------------------------- data

const itemsList = () => page?.items || [];
const itemByName = (name) => itemsList().find((i) => i.name === name) || null;
const triageOf = (name) => page?.triage?.[name] || "";
const mediaUrl = (name) => `${page.mediaBase}/${encodeURIComponent(name)}`;
/** A nudge past zero makes browsers paint a clip's first frame as its poster. */
const posterUrl = (name) => `${mediaUrl(name)}#t=0.1`;
const isOverall = (c) => c.kind === "overall";
const commentsOn = (name) => (page?.comments || []).filter((c) => c.file === name && !c.check);
/** Suggestions about photos that are still here. */
const checks = () => (page?.meta?.checks || []).filter((k) => k.files?.some(itemByName));
const commentsOnCheck = (check) => (page?.comments || []).filter((c) => c.check === check.id);
const checkStatus = (check) => (commentsOnCheck(check).length ? "said" : page?.checkMarks?.[check.id] || "");

function dimsOf(item) {
  if (!item) return null;
  // The browser's own measurement wins: it accounts for EXIF rotation.
  return measuredDims.get(item.name) || (item.width && item.height ? { width: item.width, height: item.height } : null);
}

function specsOf(item) {
  if (!item) return "";
  const dims = dimsOf(item);
  return [dims && `${dims.width} × ${dims.height}`, item.size && formatBytes(item.size), item.ext].filter(Boolean).join("  ·  ");
}

function ensureSelection() {
  if (!itemByName(activeFile)) activeFile = itemsList()[0]?.name || "";
}

// ------------------------------------------------------------------ triage

let pending = 0;
let saves = Promise.resolve();
/** The server's page, except for marks it has not heard about yet. */
const adopt = (next) => {
  page = pending ? { ...next, triage: page.triage, checkMarks: page.checkMarks, checkCrops: page.checkCrops } : next;
};

/** Marks land on screen at once and reach the server in order behind it. */
function saveInOrder(route, body) {
  pending += 1;
  saves = saves.then(async () => {
    try {
      const res = await api(`/api/page/${pageKey}/${route}`, { method: "POST", body });
      pending -= 1;
      if (!pending) page = res.page;
    } catch (err) {
      pending -= 1;
      toast(err.message);
      await refreshPage().catch(() => {});
    }
    renderAll();
  });
}

function setTriage(changes) {
  const real = changes.map((c) => ({ ...c, from: triageOf(c.file) })).filter((c) => itemByName(c.file) && c.from !== c.to);
  page.triage = { ...page.triage };
  for (const { file, to } of real) {
    if (to) page.triage[file] = to;
    else delete page.triage[file];
    saveInOrder("triage", { file, decision: to });
  }
  return real.map(({ file, from }) => ({ file, from }));
}

function markCheck(check, decision) {
  page.checkMarks = { ...page.checkMarks, [check.id]: decision };
  saveInOrder("check", { id: check.id, decision });
}

/** The crop as the reviewer left it, or as the agent suggested it. */
const cropOf = (check) => page.checkCrops?.[check.id] || check.crop;

function setCrop(id, crop) {
  page.checkCrops = { ...page.checkCrops, [id]: crop };
  saveInOrder("check", { id, crop });
}

function toggleTriage(file, decision) {
  if (!file) return;
  undoStack.push({ files: setTriage([{ file, to: triageOf(file) === decision ? "" : decision }]) });
  renderAll();
}

function undo() {
  const last = undoStack.pop();
  if (!last) return;
  if (last.crop) {
    setCrop(last.crop.id, last.crop.from);
    return openPoint(checks().findIndex((k) => k.id === last.crop.id));
  }
  setTriage(last.files.map(({ file, from }) => ({ file, to: from })));
  if (last.check) {
    markCheck(last.check, "");
    openPoint(checks().findIndex((k) => k.id === last.check.id));
  } else select(last.files[0]?.file);
  renderAll();
}

// ------------------------------------------------------------- suggestions

/** Show the photos a suggestion is about, with the comment box pointed at it. */
function openPoint(i) {
  const check = checks()[i];
  if (!check) return;
  if (editing) finishEdit();
  topbar.openPanel();
  const files = check.files.filter(itemByName);
  openCheck = i;
  whole = false;
  spot = null;
  heldFile = "";
  activeCommentId = "";
  zoom = 0;
  activeFile = files[0];
  group = files.length > 1 ? files : null;
  view = group ? "grid" : "inspect";
  clipVideo.pause();
  renderAll();
  document.querySelector(".check.open")?.scrollIntoView({ block: "nearest" });
}

function closePoint() {
  if (editing) finishEdit();
  openCheck = -1;
  if (group) {
    group = null;
    view = "inspect";
  }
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

function openNext(from) {
  const next = nextOpen(checks(), checkStatus, from);
  if (next >= 0) return openPoint(next);
  closePoint();
  // All answered: show what sending will do.
  if (from >= 0) setView("grid");
}

// Some suggestions choose between similar photos. The agent's choice is already
// ticked. Clicking a photo picks just that one; its tick keeps or drops it too.
const picks = new Map(); // suggestion id -> Set of photos to keep
const choices = (check) => [...(check.keep || []), ...(check.remove || [])].filter(itemByName);
function keptIn(check) {
  const files = choices(check);
  if (checkStatus(check) && files.some(triageOf)) return new Set(files.filter((f) => triageOf(f) === "keep"));
  return picks.get(check.id) || new Set(check.keep || []);
}
const planOf = (check) => {
  const kept = keptIn(check);
  return choices(check).map((file) => ({ file, to: kept.has(file) ? "keep" : "reject" }));
};
const ownPick = (check) => planOf(check).some(({ file, to }) => (to === "keep") !== !!check.keep?.includes(file));

function pick(check, file, { also = false } = {}) {
  const kept = new Set(also ? keptIn(check) : []);
  if (!kept.delete(file)) kept.add(file);
  picks.set(check.id, kept);
  if (checkStatus(check)) undoStack.push({ files: setTriage(choices(check).map((f) => ({ file: f, to: kept.has(f) ? "keep" : "reject" }))) });
  renderAll();
}

const marks = new Map(); // kept between renders so the thumbnails do not reload
/** A suggestion's photo, or the top of its stack, so it is clear what it means. */
function markFor(check, state) {
  if (!marks.has(check.id)) {
    const files = check.files.filter(itemByName);
    const el = document.createElement("span");
    el.append(thumb(itemByName(files[0]), () => {}));
    const badge = document.createElement("i");
    el.append(badge);
    marks.set(check.id, { el, badge, count: files.length });
  }
  const { el, badge, count } = marks.get(check.id);
  el.className = `check-thumb ${state}${count > 1 ? " stack" : ""}`;
  badge.hidden = !state && count < 2;
  if (state === "ok") setIcon(badge, "check");
  else if (state) setIcon(badge, "chat");
  else clearIcon(badge, String(count));
  return el;
}

/** Accept a suggestion. Photos it chooses between are marked to match. */
function acceptCheck(check) {
  undoStack.push({ files: setTriage(planOf(check)), check });
  markCheck(check, "ok");
}

function approvePoint(i) {
  const check = checks()[i];
  if (!checkStatus(check)) acceptCheck(check);
  openNext(i);
}

/** A comment replaces an earlier yes, so the marks that came with it go too. */
function takeBack(check) {
  if (page.checkMarks?.[check.id] !== "ok") return;
  const at = undoStack.findLastIndex((u) => u.check?.id === check.id);
  if (at >= 0) setTriage(undoStack.splice(at, 1)[0].files.map(({ file, from }) => ({ file, to: from })));
}

// -------------------------------------------------------------- navigation

function select(name) {
  if (!name) return;
  if (name !== activeFile) {
    // A half-written comment stays with the photo it was started on.
    if (!composeText.value.trim()) spot = null;
    zoom = 0;
    activeFile = name;
  }
  renderAll();
}

function step(delta) {
  const items = itemsList();
  if (items.length < 2) return;
  const idx = Math.max(0, items.findIndex((i) => i.name === activeFile));
  select(items[(idx + delta + items.length) % items.length].name);
}

function setView(next) {
  if (next === "grid" && itemsList().length < 2) return;
  view = next;
  group = null;
  if (view === "grid") clipVideo.pause();
  renderAll();
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else stage.requestFullscreen?.().catch(() => {});
}

// ------------------------------------------------------------ media layout

/**
 * Size a surface to the exact rectangle its media fills. Percent-based CSS
 * cannot do this for a box that also carries pins and badges.
 */
function layoutMedia(viewer, surface, dims, scale) {
  if (!dims) return;
  viewer.classList.toggle("zoomed", scale > 0);
  const css = getComputedStyle(viewer);
  const w = viewer.clientWidth - parseFloat(css.paddingLeft) * 2;
  const h = viewer.clientHeight - parseFloat(css.paddingTop) * 2;
  if (w <= 0 || h <= 0) return;
  // Fit fills the stage, but stops at 2x so small images do not turn to mush.
  const k = scale || Math.min(w / dims.width, h / dims.height, 2);
  surface.style.width = `${Math.round(dims.width * k)}px`;
  surface.style.height = `${Math.round(dims.height * k)}px`;
}

function layoutHero() {
  if (view === "inspect") layoutMedia(heroStage, pinSurface, dimsOf(itemByName(activeFile)), zoom);
}

/** Zoom while keeping one point of the photo (0..1 on each axis) mid-stage. */
function setZoom(next, focus = lastPointer) {
  const item = itemByName(activeFile);
  if (!item || item.kind !== "image") return;
  zoom = next;
  layoutHero();
  renderDock();
  if (!zoom) return;
  const at = focus || { x: 0.5, y: 0.5 };
  heroStage.scrollLeft = at.x * pinSurface.offsetWidth - heroStage.clientWidth / 2;
  heroStage.scrollTop = at.y * pinSurface.offsetHeight - heroStage.clientHeight / 2;
}

function toggleZoom() {
  if (view === "inspect") setZoom(zoom ? 0 : 1);
}

let lastPointer = null;
function pointOn(el, e) {
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const clamp = (n) => Math.max(0, Math.min(1, n));
  return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
}
pinSurface.addEventListener("pointermove", (e) => {
  lastPointer = pointOn(pinSurface, e);
});
pinSurface.addEventListener("pointerleave", () => {
  lastPointer = null;
});

/** Drag to pan a zoomed viewer. Returns whether the last press was a drag. */
function bindPan(viewer) {
  let from = null;
  let moved = false;
  viewer.addEventListener("pointerdown", (e) => {
    moved = false;
    if (!viewer.classList.contains("zoomed") || e.target.closest(".pin, video")) return;
    from = { x: e.clientX, y: e.clientY, left: viewer.scrollLeft, top: viewer.scrollTop };
  });
  window.addEventListener("pointermove", (e) => {
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    viewer.classList.add("panning");
    viewer.scrollLeft = from.left - dx;
    viewer.scrollTop = from.top - dy;
  });
  window.addEventListener("pointerup", () => {
    from = null;
    viewer.classList.remove("panning");
  });
  return () => moved;
}
const heroWasDragged = bindPan(heroStage);

// -------------------------------------------------------------- one photo

function setVerdict(el, decision) {
  el.hidden = !decision;
  el.className = `verdict ${decision}`;
  if (decision) setIcon(el, decision === "keep" ? "check" : "cross");
}

function renderHero() {
  heroStage.hidden = view !== "inspect";
  const item = view === "inspect" ? itemByName(activeFile) : null;
  const isVideo = item?.kind === "video";
  $("clipControls").hidden = !isVideo;
  if (view !== "inspect") return;

  pinSurface.hidden = !item;
  if (!isVideo) clipVideo.pause();
  if (!item) return;

  heroImg.hidden = isVideo;
  clipVideo.hidden = !isVideo;
  const src = mediaUrl(item.name);
  if (isVideo) {
    if (clipVideo.dataset.file !== item.name) {
      clipVideo.dataset.file = item.name;
      clipVideo.src = src;
    }
    renderClip();
  } else if (heroImg.getAttribute("src") !== src) {
    heroImg.src = src;
    heroImg.alt = item.name;
  }
  setVerdict($("heroMark"), triageOf(item.name));
  renderCrop(item);
  layoutHero();
  renderPins(item);
}

/** A crop suggestion drawn on its photo: what stays is bright, the rest is dark. */
const cropBox = $("cropView").firstElementChild;
let cropDrag = null; // { check, edges, box, x, y, now } while the frame moves

function renderCrop(item) {
  const check = checks()[openCheck];
  const crop = check?.files.includes(item.name) && check.crop ? cropDrag?.now || cropOf(check) : null;
  $("cropView").hidden = !crop;
  if (!crop) return;
  const { style } = cropBox;
  [style.left, style.top, style.width, style.height] = [crop.x, crop.y, crop.w, crop.h].map((v) => `${v * 100}%`);
}

/** Which sides a grab at this point moves. None means the whole frame moves. */
function cropEdges(e) {
  const r = cropBox.getBoundingClientRect();
  const reach = (size) => Math.min(e.pointerType === "touch" ? 28 : 14, size / 3);
  const side = (at, lo, hi) => (at - lo < reach(hi - lo) ? -1 : hi - at < reach(hi - lo) ? 1 : 0);
  return { x: side(e.clientX, r.left, r.right), y: side(e.clientY, r.top, r.bottom) };
}

function dragCrop({ edges, box, x, y }, e) {
  const view = pinSurface.getBoundingClientRect();
  const along = (edge, start, size, by) => {
    if (!edge) return [start, size];
    const end = start + size;
    const least = Math.min(size, 0.08);
    if (edge < 0) {
      const at = Math.min(end - least, Math.max(0, start + by));
      return [at, end - at];
    }
    return [start, Math.max(least, Math.min(1 - start, size + by))];
  };
  const [dx, dy] = [(e.clientX - x) / view.width, (e.clientY - y) / view.height];
  if (!edges.x && !edges.y) {
    return { ...box, x: Math.min(1 - box.w, Math.max(0, box.x + dx)), y: Math.min(1 - box.h, Math.max(0, box.y + dy)) };
  }
  const [nx, w] = along(edges.x, box.x, box.w, dx);
  const [ny, h] = along(edges.y, box.y, box.h, dy);
  return { x: nx, y: ny, w, h };
}

cropBox.addEventListener("pointerdown", (e) => {
  if (e.button) return;
  e.stopPropagation(); // the photo underneath pans when zoomed
  const check = checks()[openCheck];
  cropDrag = { check, edges: cropEdges(e), box: cropOf(check), x: e.clientX, y: e.clientY, now: null };
  cropBox.setPointerCapture(e.pointerId);
});
cropBox.addEventListener("pointermove", (e) => {
  if (cropDrag) {
    cropDrag.now = dragCrop(cropDrag, e);
    return renderCrop(itemByName(activeFile));
  }
  const { x, y } = cropEdges(e);
  cropBox.style.cursor = x && y ? (x === y ? "nwse-resize" : "nesw-resize") : x ? "ew-resize" : y ? "ns-resize" : "move";
});
cropBox.addEventListener("lostpointercapture", () => {
  const done = cropDrag;
  cropDrag = null;
  if (!done?.now) return;
  undoStack.push({ files: [], crop: { id: done.check.id, from: page.checkCrops?.[done.check.id] || null } });
  setCrop(done.check.id, done.now);
  renderAll();
});

function renderPins(item) {
  pinSurface.querySelectorAll(".pin").forEach((n) => n.remove());
  const add = (x, y, label, className) => {
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = `pin ${className}`;
    pin.style.left = `${x * 100}%`;
    pin.style.top = `${y * 100}%`;
    pin.textContent = label;
    pinSurface.append(pin);
    return pin;
  };
  const notes = commentsOn(item.name);
  notes.forEach((c, idx) => {
    if (typeof c.x !== "number") return;
    const pin = add(c.x, c.y, String(idx + 1), `${c.sent ? "sent" : ""} ${activeCommentId === c.id ? "active" : ""}`);
    pin.title = c.feedback;
    pin.addEventListener("click", (e) => {
      e.stopPropagation();
      editComment(c.id);
    });
  });
  if (typeof spot?.x === "number" && targetFile() === item.name) add(spot.x, spot.y, String(notes.length + 1), "active");
}

pinSurface.addEventListener("click", (e) => {
  if (heroWasDragged() || e.target.closest(".pin, .crop")) return;
  const item = itemByName(activeFile);
  if (item?.kind === "video") return togglePlay();
  const at = pointOn(pinSurface, e);
  if (at) openComposer({ x: Number(at.x.toFixed(4)), y: Number(at.y.toFixed(4)) });
});

heroImg.addEventListener("load", () => {
  const item = itemsList().find((i) => mediaUrl(i.name) === heroImg.getAttribute("src"));
  if (!item || !heroImg.naturalWidth) return;
  measuredDims.set(item.name, { width: heroImg.naturalWidth, height: heroImg.naturalHeight });
  layoutHero();
  renderDock();
});

new ResizeObserver(layoutHero).observe(heroStage);

// -------------------------------------------------------- clips in the roll

function togglePlay() {
  if (clipVideo.paused || clipVideo.ended) clipVideo.play().catch(() => {});
  else clipVideo.pause();
}

function renderClip() {
  const cur = clipVideo.currentTime || 0;
  const dur = Number.isFinite(clipVideo.duration) ? clipVideo.duration : 0;
  $("clipTc").textContent = `${formatDuration(cur)} / ${formatDuration(dur)}`;
  $("clipScrubFill").style.width = `${dur ? Math.min(100, (cur / dur) * 100) : 0}%`;
  clipScrub.setAttribute("aria-valuemax", dur.toFixed(1));
  clipScrub.setAttribute("aria-valuenow", cur.toFixed(1));
  setIcon($("clipPlay"), clipVideo.paused || clipVideo.ended ? "play" : "pause");
  setIcon($("clipMute"), clipVideo.muted ? "muted" : "sound");
}

function toggleMute() {
  clipVideo.muted = !clipVideo.muted;
}

$("clipPlay").onclick = togglePlay;
$("clipMute").onclick = toggleMute;
let scrubbing = false;
const scrubTo = (e) => {
  const at = pointOn(clipScrub, e);
  if (at && Number.isFinite(clipVideo.duration)) clipVideo.currentTime = at.x * clipVideo.duration;
};
clipScrub.addEventListener("pointerdown", (e) => {
  scrubbing = true;
  clipScrub.setPointerCapture(e.pointerId);
  scrubTo(e);
});
clipScrub.addEventListener("pointermove", (e) => scrubbing && scrubTo(e));
clipScrub.addEventListener("lostpointercapture", () => {
  scrubbing = false;
});
clipVideo.addEventListener("loadedmetadata", () => {
  const name = clipVideo.dataset.file;
  if (clipVideo.videoWidth) measuredDims.set(name, { width: clipVideo.videoWidth, height: clipVideo.videoHeight });
  if (Number.isFinite(clipVideo.duration)) measuredDurations.set(name, clipVideo.duration);
  layoutHero();
  renderDock();
  renderClip();
});
for (const type of ["timeupdate", "seeked", "play", "pause", "volumechange"]) {
  clipVideo.addEventListener(type, () => {
    renderClip();
    renderTarget();
  });
}

// --------------------------------------------------- thumbnails: strip, grid

function thumb(item, onDuration) {
  if (item.kind !== "video") {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.src = mediaUrl(item.name);
    img.alt = item.name;
    img.draggable = false;
    return img;
  }
  const vid = document.createElement("video");
  vid.src = posterUrl(item.name);
  vid.muted = true;
  vid.preload = "metadata";
  vid.addEventListener("loadedmetadata", () => {
    if (!Number.isFinite(vid.duration)) return;
    measuredDurations.set(item.name, vid.duration);
    onDuration(formatDuration(vid.duration));
  });
  return vid;
}

/**
 * Tiles are built once and then only restyled. Rebuilding would reload every
 * thumbnail in the roll on each key press.
 */
const tiles = new Map();
function tileFor(item) {
  if (tiles.has(item.name)) return tiles.get(item.name);
  const el = document.createElement("button");
  el.type = "button";
  el.title = item.name;
  el.setAttribute("aria-label", item.name);
  const dur = document.createElement("span");
  dur.className = "film-dur";
  dur.hidden = true;
  const mini = document.createElement("i");
  mini.className = "mini";
  const dot = document.createElement("span");
  dot.className = "film-note";
  el.append(
    thumb(item, (text) => {
      dur.hidden = false;
      dur.textContent = text;
    }),
    dur,
    mini,
    dot
  );
  el.addEventListener("click", () => select(item.name));
  const tile = { el, mini, dot };
  tiles.set(item.name, tile);
  return tile;
}

let stripOrder = "";
let stripActive = "";
let stripMoved = 0;
function centerStrip() {
  const el = tiles.get(activeFile)?.el;
  if (el?.isConnected) filmstrip.scrollLeft = el.offsetLeft - filmstrip.offsetLeft - (filmstrip.clientWidth - el.offsetWidth) / 2;
}
// Tiles take their photo's shape once it loads, which can push the current one
// out of view. Only right after a move, so this never fights a manual scroll.
filmstrip.addEventListener("load", () => performance.now() - stripMoved < 1500 && centerStrip(), true);
function renderFilmstrip() {
  filmstrip.hidden = view === "grid" || itemsList().length < 2;
  if (filmstrip.hidden) return;
  const items = itemsList();
  for (const item of items) {
    const { el, mini, dot } = tileFor(item);
    const decision = triageOf(item.name);
    const active = item.name === activeFile;
    el.className = `film-tile ${decision}${active ? " active" : ""}`;
    el.setAttribute("aria-current", String(active));
    mini.hidden = !decision;
    if (decision) setIcon(mini, decision === "keep" ? "check" : "cross");
    dot.hidden = !commentsOn(item.name).length;
  }
  const order = items.map((i) => i.name).join("\n");
  if (order !== stripOrder) {
    stripOrder = order;
    filmstrip.replaceChildren(...items.map((i) => tileFor(i).el));
    stripActive = "";
  }
  if (stripActive !== activeFile) {
    stripActive = activeFile;
    stripMoved = performance.now();
    centerStrip();
  }
}

let choicesShown = "";
/** Similar photos side by side. Built once, then only re-ticked. */
function renderChoices(check, items, kept) {
  if (choicesShown !== check.id || !gridView.querySelector(".choice")) {
    choicesShown = check.id;
    gridView.replaceChildren(
      ...items.map((item) => {
        const el = document.createElement("div");
        el.className = "contact-item choice";
        const button = (className, title, also) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = className;
          b.title = title;
          b.setAttribute("aria-label", `${title}: ${item.name}`);
          b.onclick = (e) => {
            if (e.detail) b.blur(); // Enter then accepts the pick instead of clicking again
            pick(check, item.name, { also });
          };
          return b;
        };
        const frame = button("contact-frame", "Pick this one", false);
        const box = document.createElement("span");
        box.append(thumb(item, () => {}));
        frame.append(box);
        if (check.keep?.includes(item.name)) {
          const tag = document.createElement("span");
          tag.className = "choice-tag";
          tag.textContent = "Recommended";
          frame.append(tag);
        }
        el.append(frame, button("choice-tick", "Pick this one too", true));
        return el;
      })
    );
  }
  [...gridView.children].forEach((el, i) => {
    const on = kept.has(items[i].name);
    const tick = el.querySelector(".choice-tick");
    el.classList.toggle("on", on);
    tick.setAttribute("aria-pressed", String(on));
    if (on) setIcon(tick, "check");
    else clearIcon(tick);
  });
}

let gridShown = "";
function renderGrid() {
  gridView.hidden = view !== "grid";
  if (view !== "grid") {
    gridShown = "";
    return;
  }
  const items = group ? group.map(itemByName).filter(Boolean) : itemsList();
  gridView.classList.toggle("group", !!group);
  const check = group ? checks()[openCheck] : null;
  const picking = check && choices(check).length > 1;
  const kept = picking ? keptIn(check) : null;
  gridView.classList.toggle("picking", !!picking);
  if (picking) {
    gridShown = "";
    return renderChoices(check, items, kept);
  }

  // The overview: what sending this will do to each photo.
  const planned = items.map((item) => ({ item, ...outcomeOf(item) }));
  const signature = JSON.stringify([check?.id, activeFile, planned.map((x) => [x.item.name, x.to, x.why])]);
  if (signature === gridShown) return;
  gridShown = signature;
  const nodes = [];
  const quiet = group || planned.every((x) => x.to === "Keeping");
  for (const to of ["Removing", "Changing", "Keeping"]) {
    const some = planned.filter((x) => x.to === to);
    if (!some.length) continue;
    if (!quiet) {
      const head = document.createElement("h2");
      head.className = "grid-head";
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = String(some.length);
      head.append(to, num);
      nodes.push(head);
    }
    nodes.push(...some.map((x) => gridItem(x)));
  }
  gridView.replaceChildren(...nodes);
}

/** What happens to a photo on Send, and the words that asked for it. */
function outcomeOf(item) {
  const said = commentsOn(item.name).map((c) => c.feedback);
  for (const check of checks()) {
    if (!check.files.includes(item.name) || choices(check).length) continue;
    const state = checkStatus(check);
    if (state === "ok") said.push(check.label);
    else if (state) said.push(...commentsOnCheck(check).map((c) => c.feedback));
  }
  const why = said.join(". ");
  return { to: triageOf(item.name) === "reject" ? "Removing" : why ? "Changing" : "Keeping", why };
}

function gridItem({ item, to, why }) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = `contact-item${to === "Removing" ? " reject" : ""}${item.name === activeFile && !group ? " active" : ""}`;
  el.title = `${item.name}\n${specsOf(item)}`;
  const frame = document.createElement("div");
  frame.className = "contact-frame";
  const box = document.createElement("span");
  box.append(thumb(item, () => {}));
  frame.append(box);
  el.append(frame);
  if (why) {
    const foot = document.createElement("div");
    foot.className = "contact-foot";
    const text = document.createElement("span");
    text.className = "contact-why";
    text.textContent = why;
    foot.append(text);
    el.append(foot);
  }
  el.addEventListener("click", () => {
    view = "inspect";
    select(item.name);
  });
  return el;
}

// -------------------------------------------------------- dock, rail, crumb

function renderDock() {
  const items = itemsList();
  const multi = items.length > 1;
  const item = itemByName(activeFile);
  const decision = triageOf(activeFile);
  const inspect = view === "inspect";
  const count = (d) => items.filter((i) => triageOf(i.name) === d).length;

  $("dockNav").hidden = !multi || !inspect;
  $("indexReadout").textContent = `${items.indexOf(item) + 1} / ${items.length}`;
  // A suggestion asks its own question, so the general marks step aside.
  const free = inspect && openCheck < 0;
  $("triageTools").hidden = !free;
  $("markKeep").setAttribute("aria-pressed", String(decision === "keep"));
  $("markReject").setAttribute("aria-pressed", String(decision === "reject"));
  const [keep, reject] = [count("keep"), count("reject")];
  $("picks").textContent = multi && free && (keep || reject) ? `${keep} to keep, ${reject} to remove` : "";
  $("picks").title = "Nothing is deleted. Your agent gets the list.";

  // A clip has nothing to zoom, but the row must not shift as you step past one.
  $("zoomBtn").style.visibility = inspect && item?.kind === "image" ? "" : "hidden";
  $("zoomBtn").classList.toggle("on", zoom > 0);
  $("gridBtn").hidden = !multi;
  $("gridBtn").classList.toggle("on", !inspect && !group);
}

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
  clearComposer();
  if (!keep || !c || !feedback || feedback === c.feedback) return;
  try {
    const res = await api(`/api/page/${pageKey}/comment/${encodeURIComponent(c.id)}`, { method: "PATCH", body: { feedback } });
    adopt(res.page);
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
  const check = c.check ? checks().findIndex((k) => k.id === c.check) : -1;
  if (check >= 0) openPoint(check);
  else if (openCheck >= 0) closePoint();
  activeCommentId = c.id;
  if (check >= 0 || isOverall(c)) return renderAll();
  group = null;
  if (c.file && c.file !== activeFile) {
    view = "inspect";
    select(c.file);
  } else setView("inspect");
  if (typeof c.t === "number") {
    clipVideo.pause();
    const seek = () => {
      clipVideo.currentTime = c.t;
    };
    if (clipVideo.readyState) seek();
    else clipVideo.addEventListener("loadedmetadata", seek, { once: true });
  }
}

function noteFor(c, number) {
  const kind = c.check || isOverall(c) ? "general" : typeof c.x === "number" ? "pin" : typeof c.t === "number" ? "time" : "general";
  return buildNote({
    kind,
    marker: kind === "time" ? formatDuration(c.t) : String(number),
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

function renderNotes() {
  updateSend();
  const comments = (page.comments || []).filter((c) => !checks().some((k) => k.id === c.check));
  $("yours").hidden = !comments.length;
  $("count").textContent = String(comments.length);
  $("empty").hidden = comments.length > 0 || checks().length > 0 || !!spot || view !== "inspect";
  $("empty").textContent = itemByName(activeFile)?.kind === "video" ? "Your comment lands on the moment you paused at." : "Click a spot on the photo to pin your comment there.";

  renderSuggestions({
    checks: checks(),
    open: openCheck,
    status: checkStatus,
    mark: markFor,
    notes: (check) => commentsOnCheck(check).map((c) => noteFor(c, "")),
    onOpen: openPoint,
    onClose: closePoint,
  });

  const multi = itemsList().length > 1;
  const groups = [];
  const add = (title, notes) => {
    if (!notes.length) return;
    if (multi) {
      const head = document.createElement("div");
      head.className = "note-group";
      head.textContent = title;
      groups.push(head);
    }
    groups.push(...notes.map((c, i) => noteFor(c, i + 1)));
  };
  add("All photos", comments.filter(isOverall));
  for (const item of itemsList()) add(item.name, comments.filter((c) => c.file === item.name));
  $("cards").replaceChildren(...groups);
}

/** Nothing said and nothing picked: the button accepts what is on offer. */
const nothingNew = () => !page?.unsent?.comments && !typedIsNew() && !page?.triageUnsent && !page?.checksUnsent && !pending;

function updateSend() {
  const notes = (page?.unsent?.comments || 0) + (typedIsNew() ? 1 : 0);
  const picks = page?.triageUnsent || pending ? Object.keys(page.triage || {}).length : 0;
  const yes = page?.checksUnsent || pending ? checks().filter((k) => checkStatus(k) === "ok" && !k.keep && !k.remove).length : 0;
  const waiting = checks().some((k) => !checkStatus(k));
  const sent = nothingNew() && isSent(agentState);
  sendBtn.disabled = sending || sent;
  renderSend(!nothingNew() ? "Send feedback" : sent ? "Sent" : waiting ? "Approve all" : "Approve", notes + picks + yes, waiting);
}

function renderAgentState() {
  if (!$("handoff")) return; // the review has ended
  renderTopAgentState(agentState);
  if (page) updateSend();
  $("handoff").hidden = agentState !== "stranded";
  $("handoffCmd").textContent = agentPrompt(page?.pollCommand);
}

function renderAll() {
  if (!page || !$("handoff")) return;
  ensureSelection();
  const folder = page.copy ? "Copy" : page.isDirectory ? page.folder || page.filename : "";
  const file = view === "grid" && folder ? "" : activeFile || page.filename;
  renderTargetCrumb({ folder, file });
  document.title = `${file || folder} · Human Review`;
  // Rows below the viewer come and go, so settle them before measuring it.
  renderDock();
  renderFilmstrip();
  renderHero();
  renderGrid();
  renderTarget();
  renderNotes();
  renderAgentState();
}

// ---------------------------------------------------------------- composer

const targetFile = () => heldFile || activeFile;

function renderTarget() {
  const c = edited();
  if (!c) editing = "";
  const check = c ? checks().find((k) => k.id === c.check) : checks()[openCheck];
  const name = c?.file || targetFile();
  const item = itemByName(name);
  const items = itemsList();
  const multi = items.length > 1;
  const all = !check && multi && (c ? isOverall(c) : whole || (view === "grid" && !heldFile));
  const isClip = item?.kind === "video";
  const parts = [multi ? `${isClip ? "Clip" : "Photo"} ${items.indexOf(item) + 1}` : isClip ? "This clip" : "This photo"];
  if (isClip) parts.push(formatDuration(c?.t ?? spot?.t ?? clipVideo.currentTime));
  else if (typeof c?.x === "number") parts.push(`pin ${commentsOn(name).indexOf(c) + 1}`);
  else if (spot) parts.push(`pin ${commentsOn(name).length + 1}`);
  $("target").textContent = (c ? "Editing  " : "") + (check ? check.label : all ? "All photos" : parts.join(", "));
  $("targetClear").title = c ? "Stop editing" : "Comment on all photos instead";
  $("targetClear").setAttribute("aria-label", $("targetClear").title);
  $("targetClear").hidden = !c && (all || (!multi && !spot));
  composeText.placeholder = !check ? "Add a comment…" : checkStatus(check) ? "Add another comment…" : choices(check).length > 1 ? "Press Enter to keep your pick, or add a comment" : check.crop ? "Drag the frame to adjust it. Press Enter if it looks good, or add a comment" : "Add a comment, or press Enter if it looks good";
  syncAdd();
}

function openComposer(at = null) {
  if (at) {
    if (editing) finishEdit();
    openCheck = -1;
    group = null;
    whole = false;
    view = "inspect";
    spot = at;
    heldFile = composeText.value.trim() ? activeFile : "";
  }
  clipVideo.pause();
  topbar.openPanel();
  renderAll();
  // A phone would throw its keyboard over the photo on every tap.
  if (!at || !matchMedia("(pointer: coarse)").matches) composeText.focus();
}

$("targetClear").onclick = () => {
  if (editing) {
    finishEdit({ keep: false });
    return closePoint();
  }
  spot = null;
  heldFile = "";
  whole = itemsList().length > 1;
  if (openCheck >= 0) closePoint();
  else renderAll();
  composeText.focus();
};

function clearComposer() {
  composeText.value = "";
  spot = null;
  heldFile = "";
  whole = false;
}

async function post(body) {
  try {
    const res = await api(`/api/page/${pageKey}/comment`, { method: "POST", body });
    adopt(res.page);
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

async function commentOnCheck(check, feedback) {
  if (ownPick(check)) setTriage(planOf(check)); // "keep this one, and brighten it"
  else takeBack(check);
  await saves;
  return post({ kind: "pin", file: check.files.find(itemByName), check: check.id, feedback });
}

let saving = false;
const draft = makeDraft(api);
const syncAdd = () => {
  if (!editing) draft.save(composeText.value, { check: checks()[openCheck]?.id, whole, file: targetFile(), spot });
  renderAdd(composeAdd, { text: composeText.value, canApprove: openCheck >= 0 && !checkStatus(checks()[openCheck]), saving, editing: !!editing });
};

/** Enter: save what is typed, or accept the open suggestion if nothing is. */
async function submit() {
  if (editing) {
    if (!composeText.value.trim()) return;
    const from = openCheck;
    await finishEdit();
    if (editing) return; // it did not save
    return from >= 0 ? openNext(from) : closePoint();
  }
  if (!composeText.value.trim()) return openCheck >= 0 ? approvePoint(openCheck) : undefined;
  dictation.stop();
  const feedback = composeText.value.trim();
  if (!feedback || saving) return;
  saving = true;
  syncAdd();
  const at = openCheck;
  const all = whole || (view === "grid" && !group && !heldFile && itemsList().length > 1);
  const saved = at >= 0 ? await commentOnCheck(checks()[at], feedback) : all ? await post({ kind: "overall", feedback }) : await post({ kind: "pin", file: targetFile(), ...spot, feedback });
  saving = false;
  if (!saved) return renderAll();
  clearComposer();
  if (at >= 0) openNext(at);
  else {
    composeText.blur();
    renderAll();
  }
}

composeText.addEventListener("input", () => {
  if (!composeText.value.trim()) heldFile = "";
  else if (!editing && openCheck < 0 && !whole && !heldFile && view === "inspect") {
    heldFile = activeFile;
    if (itemByName(activeFile)?.kind === "video" && !spot) {
      clipVideo.pause();
      spot = { t: Number((clipVideo.currentTime || 0).toFixed(3)) };
    }
  }
  renderTarget();
  updateSend();
});
composeText.addEventListener("keydown", (e) => {
  if (isSubmitEnter(e) && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    if (!e.repeat) submit();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    dictation.stop();
    if (editing) {
      finishEdit({ keep: false });
      return closePoint();
    }
    clearComposer();
    composeText.blur();
    renderAll();
  }
});
composeAdd.onclick = submit;

const dictation = initDictation({ button: $("dictate"), field: composeText, status: $("dictateStatus") });
$("dictate").addEventListener("click", () => dictation.active() && clipVideo.pause());
clipVideo.addEventListener("play", () => dictation.stop());

// ---------------------------------------------------------------- controls

$("prevPhoto").onclick = () => step(-1);
$("nextPhoto").onclick = () => step(1);
$("markKeep").onclick = () => toggleTriage(activeFile, "keep");
$("markReject").onclick = () => toggleTriage(activeFile, "reject");
$("zoomBtn").onclick = () => setZoom(zoom ? 0 : 1, null);
$("gridBtn").onclick = () => setView(view === "grid" ? "inspect" : "grid");
$("fullBtn").onclick = toggleFullscreen;

async function handleSend() {
  if (composeText.value.trim()) await submit();
  if (composeText.value.trim()) return; // it did not save, and a toast says why
  // A photo picked or a crop dragged is an answer, even without Enter.
  checks().filter((k) => !checkStatus(k) && (picks.has(k.id) || page.checkCrops?.[k.id])).forEach(acceptCheck);
  if (nothingNew()) checks().filter((k) => !checkStatus(k)).forEach(acceptCheck);
  await saves;
  const approve = nothingNew();
  sending = true;
  updateSend();
  try {
    page = (await api(`/api/page/${pageKey}/send`, { method: "POST", body: { sessionId, note: "", approve } })).page;
    if (openCheck >= 0) closePoint();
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
    $("handoffCmd").parentElement.hidden = false;
    toast("Couldn't copy. Select the prompt instead.");
  }
};

const reviewed = () => ({ target: page.file, mode: "photo" });
const reopen = () => openTarget(api, reviewed());

async function endReview() {
  try {
    await api(`/api/session/${sessionId}/end`, { method: "POST" });
    showEnded("Review ended", "Your comments are saved.", reopen);
  } catch (err) {
    toast(err.message);
  }
}

const KEYS = {
  ArrowLeft: () => step(-1),
  ArrowRight: () => step(1),
  ArrowUp: () => stepCheck(-1),
  ArrowDown: () => stepCheck(1),
  k: () => openCheck < 0 && toggleTriage(activeFile, "keep"),
  x: () => openCheck < 0 && toggleTriage(activeFile, "reject"),
  0: () => openCheck < 0 && triageOf(activeFile) && toggleTriage(activeFile, triageOf(activeFile)),
  u: undo,
  c: () => openComposer(),
  z: toggleZoom,
  g: () => setView(view === "grid" ? "inspect" : "grid"),
  f: toggleFullscreen,
  m: toggleMute,
  Escape: () => (zoom && view === "inspect" ? setZoom(0) : view !== "inspect" && setView("inspect")),
};

for (let n = 1; n <= 9; n += 1) {
  KEYS[n] = () => {
    const check = group && checks()[openCheck];
    if (check && choices(check).length > 1 && group[n - 1]) pick(check, group[n - 1]);
  };
}

addEventListener("keydown", (e) => {
  const meta = e.metaKey || e.ctrlKey;
  if (meta && e.key === "Enter") {
    e.preventDefault();
    if (!sendBtn.disabled) handleSend();
    return;
  }
  // An empty comment box still lets you move between photos.
  const parked = e.target === composeText && !composeText.value && /^Arrow(Left|Right|Up|Down)$/.test(e.key);
  if (!page || (isTyping(e) && !parked)) return;
  if (meta && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undo();
    return;
  }
  if (meta || e.altKey) return;
  if (e.code === "Space" && view === "inspect" && itemByName(activeFile)?.kind === "video") {
    e.preventDefault();
    togglePlay();
    return;
  }
  if (e.key === "Enter" && openCheck >= 0 && !e.target.closest?.("button, a")) {
    e.preventDefault();
    if (!e.repeat) submit();
    return;
  }
  const run = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!run) return;
  e.preventDefault();
  run();
});

// -------------------------------------------------------------- boot & SSE

const topbar = initTopbar({
  sessionId,
  token,
  mode: "photo",
  onSend: handleSend,
  onEnd: endReview,
  shortcuts: [
    ["Previous, next", "←", "→"],
    ["Keep", "K"],
    ["Remove", "X"],
    ["Looks good, next", "↵"],
    ["Previous, next suggestion", "↑", "↓"],
    ["Pick one of the photos", "1", "–", "9"],
    ["Undo", "U"],
    ["Clear mark", "0"],
    ["Comment", "C"],
    ["Zoom to 100%", "Z"],
    ["Overview", "G"],
    ["Full screen", "F"],
    ["Play or pause clip", "Space"],
    ["Send", "⌘", "↵"],
  ],
});

async function refreshPage() {
  page = await api(`/api/page/${pageKey}?session=${encodeURIComponent(sessionId)}`);
  renderAll();
}

async function boot() {
  const data = await api(`/api/session/${sessionId}/page`);
  pageKey = data.key;
  page = data.page;
  activeFile = itemsList()[0]?.name || "";
  renderAll();
  // Half-typed text comes back on the photo it was about.
  const held = page.draft;
  if (held) {
    const { check, file, spot: at } = held.about || {};
    if (itemByName(file)) select(file);
    const i = checks().findIndex((k) => k.id === check);
    if (i >= 0) openPoint(i);
    composeText.value = held.text;
    whole = !!held.about?.whole;
    spot = at || null;
    heldFile = whole || i >= 0 || !itemByName(file) ? "" : file;
    renderAll();
  } else if (nextOpen(checks(), checkStatus) >= 0) openNext(-1);
  draft.follow(pageKey, held);

  connectEvents({
    sessionId,
    api,
    target: reviewed,
    on: {
      agent: (data) => {
        agentState = data.state || "idle";
        renderAgentState();
      },
      sessions: () => topbar.refreshSessions(),
      refresh: () => {
        if (!pending) refreshPage().catch(() => {});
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
