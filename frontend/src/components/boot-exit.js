// The loading screen leaving: a still copy of it lies over the app and wipes upward, with a band of blue a step behind, so the
// app is revealed by one sweep. The copy takes no clicks, is hidden from assistive technology and removes itself. Under reduced motion there
// is no sweep: the app simply appears.
const LONGEST_MS = 1200;

export function wipeAway(screen) {
  if (document.documentElement.dataset.motion === "reduce") return;
  const layer = document.createElement("div");
  layer.className = "boot-exit";
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  const band = document.createElement("div");
  band.className = "boot-exit__band";
  const face = document.createElement("div");
  face.className = "boot boot-exit__face";
  face.append(...screen.childNodes);
  face.querySelector("[role=status]")?.removeAttribute("role");
  layer.append(band, face);
  document.body.append(layer);
  const remove = () => layer.remove();
  // The band finishes last. The timer covers a tab that is not painting, where no animation event arrives.
  band.addEventListener("animationend", remove);
  window.setTimeout(remove, LONGEST_MS);
}
