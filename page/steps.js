// One step at a time: tabs at the top, Back / Next at the bottom, arrow keys, and #step-N in the address.
// Without JavaScript every step is simply shown in order.
(function () {
"use strict";
const steps = Array.from(document.querySelectorAll(".step")), nav = document.getElementById("steps");
const prev = document.getElementById("prev"), next = document.getElementById("next");
if (!steps.length) return;
document.documentElement.classList.add("js");
const tabs = steps.map((s, i) => {
  const li = document.createElement("li"), b = document.createElement("button"), n = document.createElement("b");
  n.textContent = i + 1; b.append(n, " " + s.dataset.name); b.type = "button";
  b.addEventListener("click", () => show(i, true)); li.append(b); nav.append(li); return b;
});
let at = 0;
function show(i, focus) {
  at = Math.max(0, Math.min(steps.length - 1, i));
  steps.forEach((s, k) => { s.hidden = k !== at; });
  tabs.forEach((t, k) => { if (k === at) t.setAttribute("aria-current", "step"); else t.removeAttribute("aria-current"); });
  prev.disabled = at === 0; next.disabled = at === steps.length - 1;
  prev.textContent = at ? "← " + steps[at - 1].dataset.name.replace("&amp;", "&") : "← Back";
  next.textContent = at < steps.length - 1 ? steps[at + 1].dataset.name + " →" : "Next →";
  if (location.hash !== "#step-" + (at + 1)) history.replaceState(null, "", "#step-" + (at + 1));
  if (focus) { steps[at].querySelector("h2").setAttribute("tabindex", "-1"); steps[at].querySelector("h2").focus({ preventScroll: true }); nav.scrollIntoView({ block: "start", behavior: "smooth" }); }
}
prev.addEventListener("click", () => show(at - 1, true));
next.addEventListener("click", () => show(at + 1, true));
document.addEventListener("keydown", e => {
  if (e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
  if (e.key === "ArrowRight") show(at + 1, true);
  if (e.key === "ArrowLeft") show(at - 1, true);
});
const fromHash = () => { const m = /^#step-([1-9])$/.exec(location.hash); return m ? +m[1] - 1 : 0; };
window.addEventListener("hashchange", () => show(fromHash(), false));
show(fromHash(), false);
})();
