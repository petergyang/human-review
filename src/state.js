import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalTarget, ensureStateDir, pageKey, realFile, stateDir, statePath, targetKey } from "./paths.js";

/**
 * The agent's copy of each page is the revert target. It is whole documents,
 * so it lives in its own file per page rather than inside state.json, which
 * every edit flush rewrites in full.
 */
const pristineDir = () => path.join(stateDir(), "pristine");
const pristinePath = (key) => path.join(pristineDir(), `${key}.html`);
export const copiesDir = () => path.join(stateDir(), "copies");
const digest = (text) => crypto.createHash("sha1").update(text).digest("hex");

function readPristine(key) {
  try {
    return fs.readFileSync(pristinePath(key), "utf8");
  } catch {
    return "";
  }
}

function dropPristine(key) {
  try {
    fs.unlinkSync(pristinePath(key));
  } catch {}
}

/** A dropped file is reviewed as a copy of ours, which goes when its review does. */
function dropCopy(page) {
  if (!page.copy || !page.file || path.dirname(path.dirname(page.file)) !== realFile(copiesDir())) return;
  try {
    fs.rmSync(path.dirname(page.file), { recursive: true, force: true });
  } catch {}
}

/** Anything untouched this long is review debris, not work in progress. */
const PRUNE_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const fresh = (entry, now) => !!entry && now - (entry.updatedAt || 0) < PRUNE_AGE_MS;

/**
 * Windows lets a virus scanner or indexer hold a brief handle on a file the
 * moment it is created, and a rename against that handle fails with EPERM,
 * EACCES or EBUSY. The handle is gone within a few milliseconds, so the write
 * is not really lost -- it just has to be asked for again. Measured on a box
 * running McAfee real-time protection, ~4% of renames failed on the first try
 * and none survived a short backoff.
 */
const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_TRIES = 5;

/** Sleep without going async: atomicWrite is synchronous by contract. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Drop the temp file after a failed write. The handle that blocked the rename
 * blocks the unlink for exactly as long, so a single attempt would strand the
 * file in the state directory -- and nothing else ever sweeps it. Give up
 * quietly once the retries are spent: the caller is already throwing the error
 * that matters, and a leftover temp file must not mask it.
 */
function discardTmp(tmp, unlink, sleep) {
  try {
    for (let attempt = 0; attempt < RENAME_TRIES; attempt++) {
      try {
        unlink(tmp);
        return;
      } catch (err) {
        if (err.code === "ENOENT" || !RETRYABLE_RENAME.has(err.code)) return;
        // Nothing waits on the last attempt: no attempt follows it.
        if (attempt === RENAME_TRIES - 1) return;
        sleep(2 ** attempt);
      }
    }
  } catch {
    // Best effort by definition. Whatever failed in here -- including the
    // sleep -- must never escape and replace the write error the caller is
    // already throwing.
  }
}

/**
 * Atomic write via a unique sibling tmp file. The name is unguessable and the
 * create is exclusive, so a pre-planted symlink can never redirect the write,
 * and a failed rename never leaves a predictable orphan behind.
 */
export function atomicWrite(file, data) {
  return writeThroughTmp(file, data, REAL);
}

/**
 * The real calls, looked up at call time rather than captured here, so a test
 * can drive the exported atomicWrite through its retry by patching fs.
 */
const REAL = {
  rename: (from, to) => fs.renameSync(from, to),
  unlink: (target) => fs.unlinkSync(target),
  sleep: (ms) => sleepSync(ms),
};

/**
 * atomicWrite's body. Private: nothing outside this module may hand it a
 * rename that quietly does nothing and reports a successful write. Tests
 * reach the retry by patching fs, which REAL looks up at call time.
 */
function writeThroughTmp(file, data, overrides) {
  // Merged per key, so a test can replace one call and still exercise the
  // real implementations of the others.
  const { rename, unlink, sleep } = { ...REAL, ...overrides };
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.human-review.tmp`;
  fs.writeFileSync(tmp, data, { flag: "wx" });
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        rename(tmp, file);
        return;
      } catch (err) {
        if (attempt >= RENAME_TRIES - 1 || !RETRYABLE_RENAME.has(err.code)) throw err;
        try {
          sleep(2 ** attempt);
        } catch {
          // A broken sleeper is not the failure worth reporting.
          throw err;
        }
      }
    }
  } catch (err) {
    discardTmp(tmp, unlink, sleep);
    throw err;
  }
}

/**
 * All durable state lives in one JSON file. No database, no network.
 *
 * Shape:
 *   {
 *     pages:   { <key>: { key, file, pristine, dynamic, comments[], edits[], updatedAt } },
 *     batches: { <entryKey>: { batch, cleanup, delivered, priorCleanup, updatedAt } },
 *   }
 *
 * Pages are fully independent: no page ever references another. Batches are
 * feedback the user sent that no agent has acknowledged yet; persisting them
 * means "your feedback is safe" stays true across server restarts.
 */
export class Store {
  constructor() {
    this.data = { pages: {}, batches: {} };
    /** Batches this process acked; save() must not resurrect them from disk. */
    this.clearedBatches = new Set();
    /** Digest of the pristine copy already on disk per page; unchanged copies are not rewritten. */
    this.pristineWritten = new Map();
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(statePath(), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.pages) {
        this.data = { pages: parsed.pages, batches: parsed.batches || {} };
      }
    } catch {
      // Missing or unreadable state is not an error; start empty.
    }
    for (const [key, page] of Object.entries(this.data.pages)) {
      // A state file from before pristine copies moved out still embeds
      // them; that copy is kept and lands in its own file on the next save.
      if (typeof page.pristine === "string") continue;
      page.pristine = readPristine(key);
      if (page.pristine) this.pristineWritten.set(key, digest(page.pristine));
    }
    this.prune();
    return this.data;
  }

  /** Drop pages whose file is gone or that nobody has touched in a month. */
  prune() {
    const now = Date.now();
    for (const [key, page] of Object.entries(this.data.pages)) {
      const missingFile = page.kind !== "url" && !fs.existsSync(page.file);
      if (!fresh(page, now) || missingFile) {
        delete this.data.pages[key];
        delete this.data.batches[key];
        dropPristine(key);
        dropCopy(page);
      }
    }
    for (const [key, batch] of Object.entries(this.data.batches)) {
      if (!fresh(batch, now)) delete this.data.batches[key];
    }
  }

  /**
   * Merge over whatever is on disk rather than overwriting it. If a second
   * server is ever running, a blind write would silently drop the pages and
   * comments it owns.
   */
  save() {
    ensureStateDir();
    const target = statePath();
    let onDisk = { pages: {}, batches: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
      if (parsed && parsed.pages) onDisk = { pages: parsed.pages, batches: parsed.batches || {} };
    } catch {
      // No readable state yet; ours becomes the file.
    }
    const stripped = {};
    for (const [key, page] of Object.entries(this.data.pages)) {
      const { pristine, ...rest } = page;
      stripped[key] = rest;
      if (typeof pristine !== "string" || !pristine) continue;
      const hash = digest(pristine);
      if (this.pristineWritten.get(key) === hash) continue;
      fs.mkdirSync(pristineDir(), { recursive: true });
      atomicWrite(pristinePath(key), pristine);
      this.pristineWritten.set(key, hash);
    }
    const merged = {
      pages: { ...onDisk.pages, ...stripped },
      batches: { ...onDisk.batches, ...this.data.batches },
    };
    for (const key of this.clearedBatches) delete merged.batches[key];
    // Age-prune the merged result too, so the file cannot grow without bound.
    const now = Date.now();
    for (const [key, page] of Object.entries(merged.pages)) {
      if (!fresh(page, now)) {
        delete merged.pages[key];
        dropPristine(key);
        dropCopy(page);
      }
    }
    for (const [key, batch] of Object.entries(merged.batches)) {
      if (!fresh(batch, now)) delete merged.batches[key];
    }
    atomicWrite(target, JSON.stringify(merged, null, 2));
  }

  /** Register a file as a reviewable page, capturing the agent's version. */
  openPage(file, pristine) {
    const key = pageKey(file);
    const existing = this.data.pages[key];
    const page = existing || {
      key,
      kind: "file",
      file: realFile(file),
      pristine: "",
      comments: [],
      edits: [],
      updatedAt: 0,
    };
    page.kind = "file";
    page.file = realFile(file);
    delete page.url;
    if (!existing || typeof pristine === "string") {
      page.pristine = typeof pristine === "string" ? pristine : page.pristine;
    }
    page.updatedAt = Date.now();
    this.data.pages[key] = page;
    this.save();
    return page;
  }

  /** Register a media target (video file, image file, or folder of images). */
  openMedia(file, mode, meta = {}) {
    const key = pageKey(file);
    const existing = this.data.pages[key];
    const page = existing || {
      key,
      kind: mode,
      mode,
      file: realFile(file),
      pristine: "",
      meta: {},
      triage: {},
      comments: [],
      edits: [],
      updatedAt: 0,
    };
    page.kind = mode;
    page.mode = mode;
    page.file = realFile(file);
    delete page.url;
    if (!page.triage || typeof page.triage !== "object") page.triage = {};
    const prevMeta = page.meta && typeof page.meta === "object" ? page.meta : {};
    page.meta = { ...prevMeta, ...meta };
    page.updatedAt = Date.now();
    this.data.pages[key] = page;
    this.save();
    return page;
  }

  /** Set or clear a photo triage decision ("keep" | "reject" | ""). */
  setTriage(key, filename, decision) {
    return this.update(key, (page) => {
      if (!page.triage || typeof page.triage !== "object") page.triage = {};
      if (decision === "keep" || decision === "reject") {
        page.triage[filename] = decision;
      } else {
        delete page.triage[filename];
      }
      page.triageUpdatedAt = Date.now();
    });
  }

  /** The reviewer accepted a suggestion ("ok"), or took that back (""). */
  setCheck(key, id, decision) {
    return this.update(key, (page) => {
      const marks = { ...page.checkMarks };
      if (!decision && !marks[id]) return;
      if (decision) marks[id] = decision;
      else delete marks[id];
      page.checkMarks = marks;
      page.checksUpdatedAt = Date.now();
    });
  }

  /** Where the reviewer dragged a suggested crop, or null for the original. */
  setCrop(key, id, crop) {
    return this.update(key, (page) => {
      page.checkCrops = { ...page.checkCrops };
      if (crop) page.checkCrops[id] = crop;
      else delete page.checkCrops[id];
      // On its own a drag is a draft. It is news once the suggestion is answered.
      if (page.checkMarks?.[id] || page.comments.some((c) => c.check === id)) page.checksUpdatedAt = Date.now();
    });
  }

  /** Register a rendered localhost route. Browser edits are never written to it. */
  openUrl(url) {
    const target = canonicalTarget(url);
    if (target.kind !== "url") throw new Error("Expected a localhost URL.");
    const key = targetKey(target.value);
    const existing = this.data.pages[key];
    const page = existing || {
      key,
      kind: "url",
      url: target.value,
      pristine: "",
      comments: [],
      edits: [],
      updatedAt: 0,
    };
    page.kind = "url";
    page.url = target.value;
    delete page.file;
    page.updatedAt = Date.now();
    this.data.pages[key] = page;
    this.save();
    return page;
  }

  page(key) {
    return this.data.pages[key] || null;
  }

  pageForFile(file) {
    return this.page(pageKey(file));
  }

  pageForTarget(target) {
    return this.page(targetKey(target));
  }

  update(key, mutate) {
    const page = this.page(key);
    if (!page) return null;
    mutate(page);
    page.updatedAt = Date.now();
    this.save();
    return page;
  }

  addComment(key, comment) {
    return this.update(key, (page) => {
      page.comments.push(comment);
    });
  }

  removeComment(key, id) {
    return this.update(key, (page) => {
      page.comments = page.comments.filter((c) => c.id !== id);
      if (page.done) page.done = page.done.filter((c) => c.id !== id);
    });
  }

  /** A comment by id, open or done, with the page it is on. */
  findComment(id) {
    for (const page of Object.values(this.data.pages)) {
      const comment = page.comments.find((c) => c.id === id) || (page.done || []).find((c) => c.id === id);
      if (comment) return { key: page.key, comment };
    }
    return null;
  }

  /** Comments whose last message the agent has not answered. */
  waitingOn(entryKey) {
    return Object.values(this.data.pages).flatMap((page) => page.comments.filter((c) => c.waiting && (c.entry || page.key) === entryKey));
  }

  /**
   * One more message under a comment. Writing back on a finished one reopens it.
   * With `ask` false the reviewer's words are held for the next Send.
   */
  addMessage(key, id, from, text, { ask = true } = {}) {
    let found = null;
    this.update(key, (page) => {
      const done = (page.done || []).find((c) => c.id === id);
      if (done && from === "user") {
        page.done = page.done.filter((c) => c !== done);
        page.comments.push(done);
        // The old spot is gone with the old version, so it is about the fix now.
        if (done.fixed_t !== undefined) {
          done.t = done.fixed_t;
          for (const old of ["fixed_t", "t_end", "timecode", "scene", "x", "y"]) delete done[old];
        }
        if (done.fixed_quote) {
          Object.assign(done, { kind: "selection", quote: done.fixed_quote, anchor: { quote: done.fixed_quote } });
          delete done.fixed_quote;
        }
      }
      found = page.comments.find((c) => c.id === id) || done || null;
      if (!found) return;
      found.thread = [...(found.thread || []), { from, text, at: Date.now() }];
      delete found.keepOpen;
      if (from === "agent") delete found.waiting;
      else if (ask) this.markAsked(found);
      else {
        delete found.waiting;
        found.held = true;
      }
    });
    return found;
  }

  /** The reviewer wants an answer to this comment now, before anything is changed. */
  markAsked(comment) {
    delete comment.held;
    return Object.assign(comment, { waiting: true, tries: 0 });
  }

  /** What the reviewer has typed but not sent, so a closed tab loses nothing. */
  setDraft(key, draft) {
    const page = this.page(key);
    if (!page) return;
    if (draft) page.draft = draft;
    else if (page.draft) delete page.draft;
    else return;
    this.save();
  }

  /**
   * Reword feedback. A comment the agent already received keeps the old id in
   * that batch's cleanup, so the reworded one takes a fresh id (`newId`) and
   * survives the ack to ship with the next Send. Returns null for an unknown id.
   */
  updateComment(key, id, feedback, { newId = "" } = {}) {
    let found = false;
    const page = this.update(key, (p) => {
      const comment = p.comments.find((c) => c.id === id);
      if (comment) {
        comment.feedback = feedback;
        comment.updatedAt = Date.now();
        if (newId) comment.id = newId;
        found = true;
      }
    });
    return found ? page : null;
  }

  /** What human-review itself last wrote to the file, so a later open can tell the user's autosave from someone else's write. */
  setSavedHash(key, savedHash) {
    const page = this.page(key);
    if (!page || page.savedHash === savedHash) return page;
    return this.update(key, (p) => {
      p.savedHash = savedHash;
    });
  }

  /** Undo of a delete or move: the row for that block no longer describes anything. */
  removeEdit(key, label, kind) {
    return this.update(key, (page) => {
      page.edits = page.edits.filter((e) => !(e.label === label && e.kind === kind));
    });
  }

  /** The user abandoned leftover feedback from an earlier review of this page. */
  discardFeedback(key) {
    return this.update(key, (page) => {
      page.comments = [];
      page.edits = [];
      delete page.done;
      delete page.draft;
      if (page.triage) page.triage = {};
      delete page.triageUpdatedAt;
      delete page.triageAckedAt;
      delete page.checkMarks;
      delete page.checkCrops;
      delete page.checksUpdatedAt;
      delete page.checksAckedAt;
    });
  }

  /**
   * A self-rendering HTML file: its scripts rewrite the DOM, so browser edits
   * are feedback only and never on disk. Remembered so the batch can say so.
   */
  setDynamic(key, dynamic) {
    const page = this.page(key);
    if (!page || !!page.dynamic === !!dynamic) return page;
    return this.update(key, (p) => {
      if (dynamic) p.dynamic = true;
      else delete p.dynamic;
    });
  }

  /**
   * Edits are deduped by label+kind so retyping one block stays one row, but
   * the text is refreshed every time so `after` is always the latest wording.
   */
  addEdit(key, label, kind, before, after, beforeHtml, afterHtml, extra) {
    return this.update(key, (page) => {
      const row = page.edits.find((e) => e.label === label && e.kind === kind);
      if (row) {
        if (after !== undefined) row.after = after;
        if (afterHtml !== undefined) row.after_html = afterHtml;
        // A re-move of the same block replaces its landing spot.
        if (extra) {
          if (extra.staged_assets) {
            const assets = [...(row.staged_assets || []), ...extra.staged_assets];
            extra = { ...extra, staged_assets: [...new Map(assets.map((asset) => [asset.path, asset])).values()] };
          }
          Object.assign(row, extra);
        }
        row.updatedAt = Date.now();
        return;
      }
      page.edits.push({ label, kind, before, after, before_html: beforeHtml, after_html: afterHtml, ...(extra || {}), at: Date.now(), updatedAt: Date.now() });
    });
  }

  clearEdits(key) {
    return this.update(key, (page) => {
      page.edits = [];
    });
  }

  /**
   * After the agent writes, its version becomes the new revert target. Edit
   * rows are dropped only when they were already written into the file: on a
   * Markdown or self-rendering page they are unsent feedback, and an external
   * write (an editor autosave, a formatter) must not throw them away.
   */
  setPristine(key, html, { keepEdits = false } = {}) {
    return this.update(key, (page) => {
      page.pristine = html;
      if (!keepEdits) page.edits = [];
    });
  }

  /**
   * Drop exactly what the acknowledged batch carried. Comments made after
   * Send have unknown ids; edits made (or retyped) after Send have a newer
   * timestamp than the batch. Both must survive for the next batch.
   */
  clearSent(key, ids, sentAt, checks = []) {
    return this.update(key, (page) => {
      const drop = new Set(ids);
      // Still being talked about: it stays open, and the next batch carries it again.
      const finished = page.comments.filter((c) => drop.has(c.id) && !c.waiting && !c.keepOpen && !c.held);
      page.comments = page.comments.filter((c) => !finished.includes(c));
      // The last round stays on screen as done, so the reviewer can see each fix.
      if (finished.length) page.done = finished;
      // >= not >: an edit stamped the same millisecond as the send may not
      // have shipped — resending it is harmless, dropping it loses work.
      page.edits = typeof sentAt === "number" ? page.edits.filter((e) => (e.updatedAt || e.at || 0) >= sentAt) : [];
      if (typeof sentAt === "number" && page.triageUpdatedAt && page.triageUpdatedAt < sentAt) {
        page.triageAckedAt = sentAt;
      }
      if (typeof sentAt === "number" && page.checksUpdatedAt && page.checksUpdatedAt < sentAt) {
        page.checksAckedAt = sentAt;
      }
      if (checks.length && page.meta?.checks) {
        page.meta.checks = page.meta.checks.filter((c) => !checks.includes(c.id));
        for (const id of checks) {
          delete page.checkMarks?.[id];
          delete page.checkCrops?.[id];
        }
      }
    });
  }

  // Sent-but-unacked feedback, keyed by the entry page the agent polls.

  batch(entryKey) {
    return this.data.batches[entryKey] || null;
  }

  allBatches() {
    return this.data.batches;
  }

  setBatch(entryKey, { batch, cleanup, delivered = false, priorCleanup = null }) {
    this.clearedBatches.delete(entryKey);
    this.data.batches[entryKey] = {
      batch,
      cleanup,
      delivered: !!delivered,
      ...(priorCleanup && priorCleanup.length ? { priorCleanup } : {}),
      updatedAt: Date.now(),
    };
    this.save();
  }

  /**
   * Delivery is durable: a server replaced between handing a batch out and
   * the agent's --ack must still honor that ack, not ship the batch twice.
   */
  markDelivered(entryKey) {
    const record = this.data.batches[entryKey];
    if (!record || record.delivered) return;
    record.delivered = true;
    record.updatedAt = Date.now();
    this.save();
  }

  /**
   * A batch another server process wrote (two servers briefly overlapping)
   * lives only on disk. Read it fresh so a poll here can still deliver it.
   */
  batchFromDisk(entryKey) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath(), "utf8"));
      const record = parsed && parsed.batches ? parsed.batches[entryKey] : null;
      if (!record || this.clearedBatches.has(entryKey)) return null;
      this.data.batches[entryKey] = record;
      return record;
    } catch {
      return null;
    }
  }

  clearBatch(entryKey) {
    delete this.data.batches[entryKey];
    this.clearedBatches.add(entryKey);
    this.save();
  }
}

/** Resolve a sibling asset request without escaping the artifact's directory. */
export function resolveAsset(pageFile, relative) {
  let decoded;
  try {
    decoded = decodeURIComponent(relative);
  } catch {
    return null;
  }
  const base = path.dirname(pageFile);
  const target = path.resolve(base, decoded);
  const contained = (candidate, root) => {
    const rel = path.relative(root, candidate);
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  if (!contained(target, base)) return null;
  // The lexical check alone would follow a symlink out of the directory, so
  // the resolved filesystem path must land inside it too.
  let real;
  try {
    real = fs.realpathSync(target);
  } catch {
    // Nothing readable at that path — anything a symlink could point to would
    // have resolved. The caller's read fails with a plain 404.
    return target;
  }
  let realBase = base;
  try {
    realBase = fs.realpathSync(base);
  } catch {}
  if (!contained(real, realBase)) return null;
  return real;
}
