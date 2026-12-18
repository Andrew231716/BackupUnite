(function () {
  "use strict";
  var choice = "auto";
  try {
    var stored = localStorage.getItem("backup-unite-theme-v1");
    if (stored === "auto" || stored === "light" || stored === "dark") choice = stored;
  } catch (error) {}
  var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  var resolved = choice === "dark" || (choice === "auto" && prefersDark) ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", resolved);
  document.documentElement.setAttribute("data-theme-choice", choice);
})();
