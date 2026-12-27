/**
 * The start screen: open a file without an agent. Choosing one reviews the
 * file itself; a dropped one is a copy, because browsers hide where it is.
 */
import { hydrateIcons, initTheme, makeApi, setIcon } from "./topbar.js";

const token = document.body.dataset.token;
const api = makeApi(token);
const $ = (id) => document.getElementById(id);
const drop = $("drop");
let busy = false;

hydrateIcons();
initTheme("light");

function say(text) {
  $("status").textContent = text;
  $("status").hidden = !text;
}

/** One thing at a time, with any problem said on the page. */
async function run(message, work) {
  if (busy) return;
  busy = true;
  say(message);
  try {
    await work();
  } catch (err) {
    say(err.message);
  } finally {
    busy = false;
  }
}

async function openReview(target) {
  const opened = await api("/api/session", { method: "POST", body: { target, own: true } });
  location.assign(opened.path);
}

$("pick").onclick = () =>
  run("Choose a file in the window that just opened.", async () => {
    const { target } = await api("/api/pick", { method: "POST" });
    say("");
    if (target) await openReview(target);
  });

$("byPath").onsubmit = (e) => {
  e.preventDefault();
  // A path copied from a terminal may come quoted.
  const target = $("path").value.trim().replace(/^(['"])(.*)\1$/, "$2");
  if (target) run("Opening…", () => openReview(target));
};

const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  drop.classList.add("over");
});
addEventListener("dragleave", (e) => !e.relatedTarget && drop.classList.remove("over"));
addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  drop.classList.remove("over");
  const [file] = e.dataTransfer.files;
  if (!file) return;
  run(`Copying ${file.name}…`, async () => {
    const copy = await api(`/api/copy?name=${encodeURIComponent(file.name)}`, { method: "POST", rawBody: file });
    await openReview(copy.target);
  });
});

(async function start() {
  const { recent, picker } = await api("/api/recent");
  $("pick").hidden = !picker;
  $("recentBox").hidden = !recent.length;
  $("recent").replaceChildren(
    ...recent.map((entry) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "session-row";
      row.title = entry.target;
      const glyph = document.createElement("i");
      setIcon(glyph, entry.mode);
      const name = document.createElement("span");
      name.className = "session-name";
      name.textContent = entry.name;
      const note = document.createElement("span");
      note.className = "session-status";
      note.textContent = entry.comments ? `${entry.comments} ${entry.comments === 1 ? "comment" : "comments"}` : entry.copy ? "Copy" : entry.folder;
      row.append(glyph, name, note);
      row.onclick = () => run("Opening…", () => openReview(entry.target));
      return row;
    })
  );
})().catch((err) => say(err.message));
