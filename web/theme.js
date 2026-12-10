(() => {
  const preferenceKey = "splitledger-theme";
  const root = document.documentElement;
  let dark = false;
  try {
    dark = localStorage.getItem(preferenceKey) === "dark";
  } catch {
    // Theme switching remains available when storage is blocked.
  }
  root.dataset.theme = dark ? "dark" : "light";

  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.querySelector(".theme-toggle");
    if (!toggle) return;
    function updateToggle() {
      toggle.setAttribute("aria-pressed", String(dark));
      toggle.title = dark ? "Switch to light theme" : "Switch to dark theme";
    }
    updateToggle();
    toggle.hidden = false;
    toggle.addEventListener("click", () => {
      dark = !dark;
      root.dataset.theme = dark ? "dark" : "light";
      updateToggle();
      try {
        localStorage.setItem(preferenceKey, root.dataset.theme);
      } catch {
        // The current page still reflects the selected theme.
      }
    });
  });
})();
