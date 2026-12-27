/**
 * The agent's suggestions, stepped through one at a time in the side panel.
 * Shared by Video and Photos so both read and behave the same way.
 */
import { setIcon } from "./topbar.js";

/** The next suggestion still waiting for an answer after `from`, or -1. */
export function nextOpen(checks, status, from = -1) {
  for (let step = 1; step <= checks.length; step += 1) {
    const i = (from + step) % checks.length;
    if (!status(checks[i])) return i;
  }
  return -1;
}

/** The box's button: a check while an empty box means "looks good", else send. */
export function renderAdd(button, { text, canApprove, saving, editing = false, replying = false }) {
  const ok = !text.trim() && canApprove;
  button.disabled = saving || (!text.trim() && !ok);
  const label = ok ? "Looks good, go to the next one (Enter)" : replying ? "Reply (Enter)" : editing ? "Save changes (Enter)" : "Add comment (Enter)";
  if (button.title === label) return;
  button.title = label;
  button.setAttribute("aria-label", label);
  setIcon(button, ok ? "check" : "send");
}

/**
 * @param {object} view
 *   checks, open (index or -1), status(check) -> "ok" | "said" | "",
 *   mark(check, state) -> element shown first in the row instead of a number,
 *   lead(check) -> short text before the label, notes(check) -> elements,
 *   onOpen(i), onClose()
 */
export function renderSuggestions({ checks, open, status, mark, lead = () => "", notes, onOpen, onClose }) {
  const $ = (id) => document.getElementById(id);
  $("suggested").hidden = !checks.length;
  const done = checks.filter((c) => status(c)).length;
  $("checksCount").textContent = open >= 0 ? `${open + 1} of ${checks.length}` : `${done} of ${checks.length} answered`;
  $("prevCheck").disabled = open <= 0;
  $("nextCheck").disabled = open === checks.length - 1;
  $("checkList").replaceChildren(
    ...checks.map((check, i) => {
      const isOpen = open === i;
      const state = status(check);
      const el = document.createElement("div");
      el.className = `check${isOpen ? " open" : ""}`;

      const row = document.createElement("button");
      row.type = "button";
      row.className = "check-row";
      row.setAttribute("aria-expanded", String(isOpen));
      if (mark) row.append(mark(check, state));
      else {
        const no = document.createElement("span");
        no.className = `step-no ${state}`;
        if (state) setIcon(no, state === "ok" ? "check" : "chat");
        else no.textContent = String(i + 1);
        row.append(no);
      }
      if (lead(check)) {
        const at = document.createElement("span");
        at.className = "check-time";
        at.textContent = lead(check);
        row.append(at);
      }
      const label = document.createElement("span");
      label.className = "check-label";
      label.textContent = check.label;
      row.append(label);
      row.onclick = () => (isOpen ? onClose() : onOpen(i));
      el.append(row);

      if (isOpen && check.note) {
        const body = document.createElement("p");
        body.className = "check-body";
        body.textContent = check.note;
        el.append(body);
      }
      const said = notes(check);
      if (said.length) {
        const box = document.createElement("div");
        box.className = "check-notes";
        box.append(...said);
        el.append(box);
      }
      return el;
    })
  );
}
