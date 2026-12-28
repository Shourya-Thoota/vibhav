// Sets the sky before the panel is first drawn: Daybreak unless the person chose Deep Space.
try {
  document.documentElement.dataset.theme = localStorage.getItem("vibhavgpt.theme") === "dark" ? "dark" : "light";
} catch {
  document.documentElement.dataset.theme = "light";
}
