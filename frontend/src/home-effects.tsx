// The homepage's one effect: the model showcase. The page itself is plain HTML (public/home/index.html); home-effects-boot.ts loads this
// module only when an element marked data-home-effect is about to be seen.
//
// The showcase (a stage pinned while the page scrolls) is loaded as a chunk of its own, so GSAP is fetched only here and not in the
// first paint. If it cannot load, the plain list the build wrote into the page stays, and the state says so (the space reserved for
// the stage is released).
function mountOrbitShowcase(element: HTMLElement) {
  element.dataset.homeEffectState = "loading";
  import("./orbit-showcase-island")
    .then((island) => island.mountOrbitShowcase(element))
    .catch((error) => {
      element.dataset.homeEffectState = "failed";
      console.error("The model showcase failed to load", error);
    });
}

export function mountHomeEffect(element: HTMLElement) {
  if (element.dataset.homeEffectState) return;
  if (element.dataset.homeEffect === "orbit-showcase") mountOrbitShowcase(element);
}
