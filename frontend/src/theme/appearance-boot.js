/* Runs inline in the <head> of every HTML entry, before first paint (the
   Vite plugin in vite.config.js injects it). It sets the sky (data-theme)
   and the universe (data-accent) from what the reader last chose, so a
   Daybreak or Nebula reader never sees a flash of Deep Space cyan while the
   app boots. useAppearance in App.jsx keeps both attributes in step after
   that. Plain ES5 and no dependencies: it runs before anything else loads.

   Daybreak is the default. Deep Space and "Match system" are honoured only
   when the reader picked them (vibhavgpt-theme-chosen): older builds saved
   "system" or "dark" for everyone who never touched the setting, and those
   readers now get the light sky like every new one. Keep in step with
   savedTheme in theme-surfaces.js and the script in index.html. */
(function () {
  var root = document.documentElement;
  function applySavedAppearance() {
    try {
      // Study has its own sky (vibhavgpt-theme-study); everything else uses Chat's (vibhavgpt-theme). Until Study's has been set, it is Chat's.
      var saved = localStorage.getItem("vibhavgpt-theme");
      if (/^\/app\/study(\/|$)/.test((typeof location !== "undefined" && location.pathname) || "")) {
        var study = localStorage.getItem("vibhavgpt-theme-study");
        if (study === "system" || study === "light" || study === "dark") saved = study;
      }
      var chosen = localStorage.getItem("vibhavgpt-theme-chosen") === "1";
      var sky = "light";
      if (chosen && saved === "dark") sky = "dark";
      else if (chosen && saved === "system") sky = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
      root.setAttribute("data-theme", sky);
      var accent = localStorage.getItem("vibhavgpt-accent");
      // Until 2026-12-26 the default was ember and every browser saved it unasked, so it counts only once it has been picked.
      if (accent === "ember" && localStorage.getItem("vibhavgpt-accent-chosen") !== "1") accent = "cerulean";
      if (/^(cerulean|nebula|ember|pine|amber)$/.test(accent || "")) root.setAttribute("data-accent", accent);
      // "Solid surfaces" replaces the glass material with opaque panels.
      if (localStorage.getItem("vibhavgpt-effects") === "solid") root.setAttribute("data-effects", "solid");
      else if (root.removeAttribute) root.removeAttribute("data-effects");
    } catch (error) {
      // Storage blocked (private mode, site data off): Daybreak, the default sky.
      root.setAttribute("data-theme", "light");
    }
  }
  applySavedAppearance();
  // Standalone pages have no React appearance hook. Re-read on bfcache
  // return, another tab's selection, and a system-theme change.
  window.addEventListener("pageshow", applySavedAppearance);
  window.addEventListener("storage", function (event) {
    if (!event.key || /^(vibhavgpt-theme|vibhavgpt-theme-study|vibhavgpt-theme-chosen|vibhavgpt-accent|vibhavgpt-effects)$/.test(event.key)) applySavedAppearance();
  });
  var media = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)");
  if (media && media.addEventListener) media.addEventListener("change", applySavedAppearance);
})();
